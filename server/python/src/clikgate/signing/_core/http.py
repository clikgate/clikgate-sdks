"""The one HTTP call the core needs. The SDK passes its own client in; nothing here opens a connection itself."""

from __future__ import annotations

import json
from typing import Any, Dict, Optional, Protocol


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
    """``fetch(url, method, headers, body, timeout)``: one request, no redirects, ``timeout`` in seconds for the
    whole call. Raises on a network error."""

    def __call__(
        self, url: str, method: str, headers: Dict[str, str], body: Optional[bytes] = None, timeout: float = 10.0
    ) -> HttpResponse: ...


def httpx_fetch(client: Any) -> Fetch:
    """A :class:`Fetch` over an ``httpx.Client``: its proxy settings, TLS and connection pool."""

    def fetch(url: str, method: str, headers: Dict[str, str], body: Optional[bytes] = None, timeout: float = 10.0) -> HttpResponse:
        import httpx

        response = client.request(method, url, headers=headers, content=body, timeout=httpx.Timeout(timeout), follow_redirects=False)
        found: Dict[str, str] = {}
        for name, value in response.headers.multi_items():
            key = name.lower()
            found[key] = f"{found[key]}, {value}" if key in found else value
        return HttpResponse(response.status_code, found, response.content)

    return fetch
