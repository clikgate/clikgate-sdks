"""The outgoing connection: the signer asks Clikgate for work with a long poll, decides each request it is given,
and sends the answer back. Several servers can run this at once; Clikgate gives each request to one of them.

The loop (:mod:`.lease`) runs on a daemon thread, so it never keeps a process alive."""

from __future__ import annotations

import secrets
from typing import Any, Callable, Dict, List, Optional, Protocol

from .api import ApiError
from .engine import VERSION, Signer, SigningLogger
from .lease import AUTH_BACKOFF_MS, MAX_BACKOFF_MS, MIN_POLL_INTERVAL_MS, LeaseLoop, backoff_ms

__all__ = ["AUTH_BACKOFF_MS", "MAX_BACKOFF_MS", "MIN_POLL_INTERVAL_MS", "LeaseApi", "SigningWorker", "backoff_ms"]


class LeaseApi(Protocol):
    mode: str

    def lease(self, body: Dict[str, Any]) -> Dict[str, Any]: ...

    def result(self, request_id: str, lease_id: str, response: Dict[str, Any]) -> str: ...


class SigningWorker:
    """Polls Clikgate for signing requests and answers them."""

    def __init__(
        self,
        signer: Signer,
        api: LeaseApi,
        wait_seconds: int = 25,
        max_requests: int = 4,
        reporter: Optional[SigningLogger] = None,
        sdk: Optional[str] = None,
        sleep: Optional[Callable[[float], None]] = None,
        random: Optional[Callable[[], float]] = None,
        on_exit: Optional[Callable[[], None]] = None,
    ) -> None:
        #: A random name for this process, so Clikgate can tell servers apart. Not a secret.
        self.worker_id = secrets.token_hex(16)
        self.signer = signer
        self.api = api
        self.wait_seconds = max(0, min(25, wait_seconds))
        self.max_requests = max(1, min(10, max_requests))
        self.reporter = reporter
        self.sdk = sdk
        self._loop = LeaseLoop(self, "clikgate-signing", sleep=sleep, random=random, on_exit=on_exit)

    def __repr__(self) -> str:
        return f"SigningWorker(worker_id={self.worker_id!r})"

    def modes(self) -> List[str]:
        """The modes this worker signs for: those it has keys for, and with a test API key only Test."""
        out: List[str] = []
        if self.api.mode == "live" and self.signer.signing_keys("live"):
            out.append("live")
        if self.signer.signing_keys("test"):
            out.append("test")
        return out

    def _answer(self, leased: Dict[str, Any]) -> None:
        # Only the modes this server's API key covers: Clikgate is told which they are, and isn't taken at its word
        response = self.signer.handle(leased.get("request"), modes=["live", "test"] if self.api.mode == "live" else ["test"])
        taken = self.api.result(response["id"], leased["lease_id"], response)
        if taken == "signature_rejected" and self.reporter is not None:
            self.reporter.error(
                "Clikgate signing: Clikgate didn't accept this server's signature. The public keys in Settings \u203a Signing don't match the keys loaded here",
                "signing_signature_rejected",
            )
        elif taken == "key_revoked" and self.reporter is not None:
            self.reporter.error(
                "Clikgate signing: this server signed with a revoked key. Put the backup key in CLIKGATE_SIGNING_KEY (or signing.key) here",
                "signing_key_revoked",
            )
        elif taken != "accepted" and self.reporter is not None:
            self.reporter.debug(f"Clikgate signing: request {response['id']} was already answered ({taken})", "signing_result_not_needed")

    def poll_once(self) -> int:
        """One poll: asks for requests, decides each and sends the answers. Returns how many it was given. Raises
        when Clikgate can't be reached or refuses the call."""
        modes = self.modes()
        if not modes:
            return 0
        status = self.signer.status()
        lease = self.api.lease(
            {
                "protocol": 1,
                "worker_id": self.worker_id,
                "wait_seconds": self.wait_seconds,
                "max_requests": self.max_requests,
                "modes": modes,
                "keys": [{"kid": key["key_id"], "role": key["role"]} for key in status["keys"] if not key["revoked"]],
                "signer": {
                    "core": VERSION,
                    "sdk": self.sdk or f"clikgate-signing/{VERSION}",
                    "mode": status["mode"],
                    "rules": status["rules_digest"],
                    "tables": status["tables"],
                },
            }
        )
        self.signer.note_revoked(lease["revoked_key_ids"])
        # At most what was asked for, one after another: a poll never costs more than its requests
        requests = lease["requests"][: self.max_requests]
        for leased in requests:
            try:
                self._answer(leased)
            except Exception:
                if self.reporter is not None:
                    self.reporter.warn(
                        "Clikgate signing: an answer couldn't be sent; Clikgate will offer the request again", "signing_result_failed"
                    )
        return len(requests)

    # What the loop asks for (LeaseTurns)

    def turn(self) -> int:
        return self.poll_once()

    def idle(self) -> bool:
        return not self.modes()

    def status_of(self, error: BaseException) -> Optional[int]:
        return error.status if isinstance(error, ApiError) else None

    def refused(self, error: BaseException, first: bool) -> None:
        if first and self.reporter is not None:
            self.reporter.error(
                "Clikgate signing: Clikgate refused the API key for the signing connection. Signing waits until the key works",
                "signing_connection_refused",
            )

    def unreachable(self) -> None:
        if self.reporter is not None:
            self.reporter.warn("Clikgate signing: Clikgate can't be reached. Publishing waits; trying again", "signing_connection_failed")

    def run(self) -> None:
        """The loop, until :meth:`stop`. Never raises."""
        self._loop.run()

    def start(self) -> None:
        """Starts polling on a daemon thread: it never keeps the process alive."""
        if self._loop.started:
            return
        if self.api.mode == "test" and self.signer.signing_keys("live") and self.reporter is not None:
            self.reporter.warn(
                "Clikgate signing: this server holds a live signing key but is connected with a test API key. It takes Test requests only; a Live request is refused here",
                "signing_test_api_key",
            )
        self._loop.start()

    def stop(self, timeout: float = 0.1) -> None:
        """Stops polling. A poll that is waiting ends by itself; its answer is no longer used."""
        self._loop.stop(timeout)
