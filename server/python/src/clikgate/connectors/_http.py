"""One call to a provider. A connection of its own for each: a kept one may be closed by the other side just as a message is
written to it, and then nobody can tell whether it was sent. (Apple's is kept, as Apple asks.)"""

from __future__ import annotations

import threading
import time
from typing import Any, Callable, Dict, NamedTuple, Optional

import httpx

MAX_ANSWER_BYTES = 1_048_576
#: After this long without use, Apple's connection is made anew
_IDLE_SECONDS = 300.0
#: HTTP/2: "this stream was never worked on"
_REFUSED_STREAM = 7


class Ask(NamedTuple):
    url: str
    headers: Dict[str, str]
    body: bytes
    timeout: float


class Answer(NamedTuple):
    """Header names are lowercase."""

    status: int
    headers: Dict[str, str]
    text: str


class NoAnswer(Exception):
    """Why there is no answer. ``not_connected``: nothing can have been sent. ``lost`` and ``timeout``: the connection was
    made, so the provider may have the message. It never holds a cause: that can name a host with a password in it."""

    def __init__(self, kind: str) -> None:
        super().__init__(f"No answer: {kind}")
        self.kind = kind


Exchange = Callable[[Ask], Answer]


def _never_read(error: Optional[BaseException]) -> bool:
    """Apple said itself that it never looked at this message."""
    cause = error.__cause__ if error is not None else None
    event = cause.args[0] if cause is not None and cause.args else None
    return getattr(event, "error_code", None) == _REFUSED_STREAM and getattr(event, "stream_id", None) is not None


def _kind(error: Exception) -> str:
    if isinstance(error, (httpx.ConnectError, httpx.ConnectTimeout, httpx.ProxyError, httpx.PoolTimeout, httpx.UnsupportedProtocol)):
        return "not_connected"
    if isinstance(error, httpx.TimeoutException):
        return "timeout"
    return "not_connected" if _never_read(error) else "lost"


def _call(client: httpx.Client, ask: Ask) -> Answer:
    deadline = time.monotonic() + ask.timeout
    with client.stream("POST", ask.url, headers=ask.headers, content=ask.body, timeout=ask.timeout, follow_redirects=False) as response:
        chunks = []
        size = 0
        for chunk in response.iter_bytes():
            size += len(chunk)
            if size > MAX_ANSWER_BYTES:
                raise NoAnswer("lost")
            if time.monotonic() > deadline:
                raise NoAnswer("timeout")
            chunks.append(chunk)
        headers = {name.lower(): value for name, value in response.headers.items()}
        return Answer(response.status_code, headers, b"".join(chunks).decode("utf-8", "replace"))


class _Client:
    """An ``httpx.Client`` made when first needed, and again in the child of a fork."""

    def __init__(self, **options: Any) -> None:
        self._options = options
        self._lock = threading.Lock()
        self._client: Optional[httpx.Client] = None
        self._pid = 0

    def get(self) -> httpx.Client:
        import os

        with self._lock:
            if self._client is None or self._pid != os.getpid():
                self._client = httpx.Client(**self._options)
                self._pid = os.getpid()
            return self._client


def _exchange_over(client: _Client) -> Exchange:
    def exchange(ask: Ask) -> Answer:
        kind = "lost"
        try:
            return _call(client.get(), ask)
        except NoAnswer as error:
            kind = error.kind
        except Exception as error:
            kind = _kind(error)
        # Outside of the handlers: the new error holds nothing of the old one
        raise NoAnswer(kind)

    return exchange


def http_exchange() -> Exchange:
    return _exchange_over(_Client(limits=httpx.Limits(max_keepalive_connections=0)))


def http2_exchange() -> Exchange:
    return _exchange_over(_Client(http2=True, http1=False, trust_env=False, limits=httpx.Limits(keepalive_expiry=_IDLE_SECONDS)))
