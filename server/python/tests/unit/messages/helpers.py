"""A stand-in for Clikgate behind the client's own HTTP client, and the requests it offers."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import re
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

import httpx

from clikgate import AsyncClikgate, Clikgate

API_KEY = "cg_test_messagesunit00"
SECRET = "whsec_unit"
PERSONAL = ("user_8841", "ada@shop.example", "Ada", "lease_1", "secret detail")


def sms(id: str, **extra: Any) -> Dict[str, Any]:
    return {
        "object": "send_request",
        "id": id,
        "protocol": 1,
        "livemode": False,
        "channel": "sms",
        "customer_id": "user_8841",
        "flow_id": "flw_1",
        "step_id": "stp_1",
        "purpose": "service",
        "created_at": "2026-10-26T11:59:00Z",
        "expires_at": "2099-01-01T00:00:00Z",
        "variable_style": "{{ }}",
        "variables": [{"name": "first_name", "source": "server", "kind": "text", "fallback": "there"}],
        "sms": {"text": "Hi {{first_name}}"},
        **extra,
    }


def answered(body: Any) -> Any:
    """The JSON of a webhook answer without its ``attempt_id``, which every one has."""
    answer = json.loads(body)
    if "status" in answer:
        assert re.fullmatch("[0-9a-f]{32}", answer.pop("attempt_id"))
    assert "attempt_id" not in answer
    return answer


def event(id: str, **extra: Any) -> Dict[str, Any]:
    return {"type": "send_request.created", "data": {"object": {**sms(id, **extra), "lease_id": "lease_1"}}}


def leased(*ids: str) -> httpx.Response:
    return httpx.Response(
        200, json={"requests": [{"lease_id": f"lease_{i + 1}", "lease_seconds": 60, "request": sms(id)} for i, id in enumerate(ids)]}
    )


def signed(object: Dict[str, Any], secret: str = SECRET) -> Tuple[bytes, Dict[str, str]]:
    body = json.dumps({"id": "evt_1", "object": "event", "type": "send_request.created", "livemode": False, "data": {"object": object}})
    at = int(time.time())
    mac = hmac.new(secret.encode(), f"{at}.{body}".encode(), hashlib.sha256).hexdigest()
    return body.encode(), {"Content-Type": "application/json", "Clikgate-Signature": f"t={at},v1={mac}"}


#: A lease answer that doesn't come before the test ends
NEVER: Any = object()
Lease = Callable[[Dict[str, Any], int], Any]


class Api:
    """``lease(body, n)`` answers the n-th long poll: a response, or NEVER."""

    def __init__(self, lease: Optional[Lease] = None, other: Optional[Callable[[str], Optional[httpx.Response]]] = None) -> None:
        self.lease = lease or (lambda _body, _poll: NEVER)
        self.other = other
        self.seen: List[Tuple[str, Dict[str, Any]]] = []
        self.polls = 0
        self.over = threading.Event()
        self._lock = threading.Lock()

    def _answer(self, request: httpx.Request) -> Any:
        path, body = request.url.path, json.loads(request.content or b"{}")
        with self._lock:
            self.seen.append((path, body))
            given = self.other(path) if self.other is not None else None
            if given is not None:
                return given
            if path.endswith("/lease"):
                poll, self.polls = self.polls, self.polls + 1
                return self.lease(body, poll) if "send-requests" in path else NEVER
        if path.endswith("/server"):
            return httpx.Response(
                200, json={"object": "send_server", "variable_style": "{{ }}", "variables": {"accepted": 0, "refused": []}}
            )
        return httpx.Response(200, json={"id": "srq", "status": "ok"})

    def sync(self, request: httpx.Request) -> httpx.Response:
        answer = self._answer(request)
        if answer is NEVER:
            self.over.wait(30)
            return httpx.Response(200, json={"requests": []})
        return answer  # type: ignore[no-any-return]

    async def asynchronous(self, request: httpx.Request) -> httpx.Response:
        answer = self._answer(request)
        if answer is NEVER:
            await asyncio.sleep(30)
            return httpx.Response(200, json={"requests": []})
        return answer  # type: ignore[no-any-return]

    def of(self, end: str) -> List[Dict[str, Any]]:
        return [body for path, body in list(self.seen) if path.endswith(end)]

    def client(self, **options: Any) -> Clikgate:
        http = httpx.Client(transport=httpx.MockTransport(self.sync))
        return Clikgate(API_KEY, **{"http_client": http, "private_mode": False, "shutdown_hooks": False, **options})

    def async_client(self, **options: Any) -> AsyncClikgate:
        http = httpx.AsyncClient(transport=httpx.MockTransport(self.asynchronous))
        return AsyncClikgate(API_KEY, **{"http_client": http, "private_mode": False, "shutdown_hooks": False, **options})


class Lines(logging.Handler):
    """Everything that is logged, whole."""

    def __init__(self) -> None:
        super().__init__(logging.DEBUG)
        self.codes: List[str] = []
        self.text = ""

    def emit(self, record: logging.LogRecord) -> None:
        self.codes.append(str(getattr(record, "clikgate_code", "")))
        self.text += f"{record.getMessage()} {record.exc_info} {record.exc_text}\n"

    def logger(self) -> logging.Logger:
        logger = logging.getLogger(f"clikgate.test.{id(self)}")
        logger.handlers, logger.propagate = [self], False
        logger.setLevel(logging.DEBUG)
        return logger


def until(what: Callable[[], bool], seconds: float = 5.0) -> None:
    end = time.monotonic() + seconds
    while not what():
        assert time.monotonic() < end, "not in time"
        time.sleep(0.005)


async def until_async(what: Callable[[], bool], seconds: float = 5.0) -> None:
    end = time.monotonic() + seconds
    while not what():
        assert time.monotonic() < end, "not in time"
        await asyncio.sleep(0.005)
