"""A stand-in for Clikgate's signing API over real HTTP: it leases each request to one worker at a time, lets a lease
run out, keeps the first valid answer and checks every signature against the registered public keys."""

from __future__ import annotations

import json
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional, Set

from clikgate.signing._core.canonical import canonicalize
from clikgate.signing._core.keys import PublicKey
from clikgate.signing._core.signature import verify_document

ORG = "org_01JE0000000000000000000000"


def ends_at() -> int:
    """The end of a test message: 30 days from today, the same all day, inside the 90 days a signature may last."""
    return (int(time.time()) // 86_400 + 30) * 86_400


def message_document(request_id: str, mode: str = "live", message: Optional[Dict[str, Any]] = None) -> str:
    return canonicalize(
        {
            "v": 1,
            "type": "inapp_message",
            "org": ORG,
            "mode": mode,
            "apps": "all",
            "message_id": f"iam_{request_id}",
            "version": 1,
            "variant": None,
            "preview": False,
            "not_before": None,
            "not_after": ends_at(),
            "message": message or {"schema_version": 1},
        }
    )


def signing_request(request_id: str, mode: str = "live", documents: Optional[List[str]] = None) -> Dict[str, Any]:
    now = int(time.time())
    return {
        "protocol": 1,
        "id": request_id,
        "purpose": "publish",
        "organization_id": ORG,
        "mode": mode,
        "created_at": now,
        "expires_at": now + 900,
        "publisher": {"type": "user", "email": "ada@payease.com", "role": "marketing"},
        "approver": None,
        "documents": documents or [message_document(request_id, mode)],
    }


class Queued:
    def __init__(self, request: Dict[str, Any]) -> None:
        self.request = request
        self.lease_id: Optional[str] = None
        self.leased_until = 0.0
        self.leases: List[Dict[str, str]] = []
        self.results: List[Any] = []
        self.done = False


class FakeClikgate:
    def __init__(self, public_keys: List[PublicKey]) -> None:
        self.public_keys = public_keys
        self.queue: Dict[str, Queued] = {}
        self.polls: List[Dict[str, Any]] = []
        self.revocations: List[Any] = []
        self.result_calls: List[Dict[str, Any]] = []
        self.revoked_key_ids: List[str] = []
        self.refused: Set[str] = set()
        self.lease_ms = 30_000
        self.hold_ms = 200
        self.hang = False
        self.lock = threading.Lock()
        self.arrived = threading.Condition(self.lock)
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args: Any) -> None:
                pass

            def answer(self, status: int, value: Any) -> None:
                data = json.dumps(value).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self) -> None:
                if self.path.split("?")[0] == "/v1/server-sdk/config":
                    return self.answer(200, {"organization_id": ORG, "private_mode": False})
                return self.answer(404, {"error": {"code": "not_found"}})

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length) or b"{}")
                auth = self.headers.get("Authorization", "")
                path = self.path.split("?")[0]
                if path == "/v1/signing/requests/lease":
                    with fake.lock:
                        fake.polls.append({"auth": auth, "body": body, "user_agent": self.headers.get("User-Agent", "")})
                if auth.replace("Bearer ", "") in fake.refused:
                    return self.answer(401, {"error": {"code": "invalid_api_key"}})
                if path == "/v1/signing/requests/lease":
                    if fake.hang:
                        time.sleep(30)
                        return None
                    leased = fake.lease(body)
                    if not leased and body.get("wait_seconds", 0) > 0:
                        with fake.arrived:
                            fake.arrived.wait(fake.hold_ms / 1000)
                        leased = fake.lease(body)
                    return self.answer(200, {"requests": leased, "revoked_key_ids": fake.revoked_key_ids})
                if path.startswith("/v1/signing/requests/") and path.endswith("/result"):
                    request_id = path[len("/v1/signing/requests/") : -len("/result")]
                    status, value = fake.result(request_id, body)
                    with fake.lock:
                        fake.result_calls.append({"id": request_id, "status": status})
                    return self.answer(status, value)
                if path == "/v1/signing/revocations":
                    with fake.lock:
                        fake.revocations.append(body)
                    return self.answer(200, {"status": "accepted"})
                return self.answer(404, {"error": {"code": "not_found"}})

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        # A held poll (the hang mode) must not hold up the end of a test
        self.server.block_on_close = False
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_address[1]}"

    def add(self, request_id: str, mode: str = "live", documents: Optional[List[str]] = None) -> None:
        with self.arrived:
            self.queue[request_id] = Queued(signing_request(request_id, mode, documents))
            self.arrived.notify_all()

    def lease(self, body: Dict[str, Any]) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        with self.lock:
            for item in self.queue.values():
                if len(out) >= int(body["max_requests"]):
                    break
                if (
                    item.done
                    or item.request["mode"] not in body["modes"]
                    or (item.lease_id is not None and item.leased_until > time.time())
                ):
                    continue
                item.lease_id = f"lse_{secrets.token_hex(6)}"
                item.leased_until = time.time() + self.lease_ms / 1000
                item.leases.append({"worker": body["worker_id"], "lease": item.lease_id})
                out.append({"lease_id": item.lease_id, "lease_seconds": max(1, self.lease_ms // 1000), "request": item.request})
        return out

    def result(self, request_id: str, body: Dict[str, Any]) -> Any:
        with self.lock:
            item = self.queue.get(request_id)
            if item is None:
                return 404, {"error": {"code": "not_found"}}
            if item.done:
                return 409, {"error": {"code": "already_completed"}}
            if item.lease_id != body.get("lease_id") or item.leased_until <= time.time():
                return 409, {"error": {"code": "lease_expired"}}
            response = body["response"]
            if response["status"] == "signed":
                for index, signatures in enumerate(response["signatures"]):
                    for signature in signatures:
                        if signature["kid"] in self.revoked_key_ids:
                            return 409, {"error": {"code": "key_revoked"}}
                        found = next((key for key in self.public_keys if key.key_id == signature["kid"]), None)
                        if found is None or not verify_document(
                            found, "inapp-message", item.request["documents"][index].encode("utf-8"), signature
                        ):
                            return 422, {"error": {"code": "signature_rejected"}}
            item.done = True
            item.results.append(response)
            return 200, {"status": "accepted"}

    def settled(self, timeout: float = 10.0) -> None:
        until = time.time() + timeout
        while any(not item.done for item in self.queue.values()):
            if time.time() > until:
                raise AssertionError("the stand-in never got every answer")
            time.sleep(0.02)

    def stop(self) -> None:
        # Answer at once from now on, and give the polls of closed clients time to come back: a poll sent as the
        # server stops would otherwise wait for its whole timeout
        self.hold_ms = 0
        self.hang = False
        with self.arrived:
            self.arrived.notify_all()
        time.sleep(0.3)
        self.server.shutdown()
        self.server.server_close()
