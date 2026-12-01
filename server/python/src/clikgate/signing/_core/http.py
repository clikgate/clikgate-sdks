"""The one HTTP call the core needs. The SDK passes its own client in; nothing here opens a connection itself."""

from __future__ import annotations

import json
import time
from typing import Any, Dict, Optional, Protocol

#: The most bytes an answer may hold when the caller names no limit.
DEFAULT_MAX_RESPONSE_BYTES = 1_048_576


class ResponseTooLarge(RuntimeError):
    """An answer was larger than the call allowed. It is never kept."""


class HttpResponse:
    __slots__ = ("body", "headers", "status")

    def __init__(self, status: int, headers: Optional[Dict[str, str]] = None, body: bytes = b"") -> None:
        self.status = status
        self.headers = headers or {}
        self.body = body

    def text(self) -> str:
        return self.body.decode("utf-8", "replace")

    def json(self) -> Any:
        return json.loads(self.text())


class Fetch(Protocol):
    """``fetch(url, method, headers, body, timeout, max_bytes=…)``: one request, no redirects, ``timeout`` in
    seconds for the whole call, and an answer of at most ``max_bytes`` (1 MiB when not given): a larger one ends the
    call without being kept. Raises on a network error."""

    def __call__(
        self,
        url: str,
        method: str,
        headers: Dict[str, str],
        body: Optional[bytes] = None,
        timeout: float = 10.0,
        *,
        max_bytes: Optional[int] = None,
    ) -> HttpResponse: ...


def httpx_fetch(client: Any) -> Fetch:
    """A :class:`Fetch` over an ``httpx.Client``: its proxy settings, TLS and connection pool. The answer is read
    as it arrives, so the size limit and the deadline hold however the server sends it."""

    def fetch(
        url: str,
        method: str,
        headers: Dict[str, str],
        body: Optional[bytes] = None,
        timeout: float = 10.0,
        *,
        max_bytes: Optional[int] = None,
    ) -> HttpResponse:
        import httpx

        limit = DEFAULT_MAX_RESPONSE_BYTES if max_bytes is None else max_bytes
        deadline = time.monotonic() + timeout
        with client.stream(method, url, headers=headers, content=body, timeout=httpx.Timeout(timeout), follow_redirects=False) as response:
            chunks = []
            size = 0
            for chunk in response.iter_bytes():
                size += len(chunk)
                if size > limit:
                    raise ResponseTooLarge("response too large")
                # One deadline for the whole call: a server that sends a byte now and then can't hold it open
                if time.monotonic() > deadline:
                    raise TimeoutError("timeout")
                chunks.append(chunk)
            found: Dict[str, str] = {}
            for name, value in response.headers.multi_items():
                key = name.lower()
                found[key] = f"{found[key]}, {value}" if key in found else value
            return HttpResponse(response.status_code, found, b"".join(chunks))

    return fetch
