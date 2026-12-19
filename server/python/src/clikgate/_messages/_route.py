"""The webhook route (SPEC section 40.7): for backends that can't keep a connection open. Clikgate posts the event
``send_request.created``, signed with the endpoint's secret, and the answer's body is what became of the message."""

from __future__ import annotations

import json
import os
from http import HTTPStatus
from typing import Any, Awaitable, Callable, Dict, List, Mapping, NamedTuple, Optional, Sequence, Union

from clikgate import webhooks
from clikgate._errors import ClikgateError
from clikgate.signing._core._util import ascii_lower, trim_spaces
from clikgate.signing._core.handler import BASE_HEADERS, header

MAX_BODY_BYTES = 4_194_304


class RouteAnswer(NamedTuple):
    """What to answer Clikgate with."""

    status: int
    headers: Dict[str, str]
    body: str


def refuse(status: int, code: str, message: str, extra: Optional[Mapping[str, str]] = None) -> RouteAnswer:
    body = json.dumps({"error": {"code": code, "message": message}}, separators=(",", ":"))
    return RouteAnswer(status, {**BASE_HEADERS, **(extra or {})}, body)


def empty(status: int) -> RouteAnswer:
    return RouteAnswer(status, {"Cache-Control": "no-store"}, "")


def answer_json(value: Any) -> RouteAnswer:
    return RouteAnswer(200, dict(BASE_HEADERS), json.dumps(value, separators=(",", ":")))


def _too_large() -> RouteAnswer:
    return refuse(413, "request_too_large", "The request is too large")


def broken() -> RouteAnswer:
    return refuse(500, "internal_error", "The messages route could not answer")


class _HandlerBase:
    __slots__ = ("_now", "_secret")

    def __init__(self, secret: Union[str, Sequence[str], None], now: Callable[[], float]) -> None:
        self._secret = secret
        self._now = now

    def _secrets(self) -> List[str]:
        given: Any = self._secret if self._secret is not None else os.environ.get("CLIKGATE_WEBHOOK_SECRET")
        return [item for item in ([given] if isinstance(given, str) else given or []) if isinstance(item, str) and item]

    def before_body(self, method: str, headers: Mapping[str, Any]) -> Optional[RouteAnswer]:
        """The answer that can be given before the body is read (the method, no secret, no signature, a length over
        4 MiB), or None to read the body and go on. Call it first, so that nobody makes your server read for nothing."""
        if ascii_lower(str(method)) != "post":
            return refuse(405, "method_not_allowed", "Use POST", {"Allow": "POST"})
        if not self._secrets():
            return refuse(503, "secret_not_set", "No webhook secret is set on this server")
        if not trim_spaces(header(headers, "clikgate-signature") or ""):
            return refuse(401, "missing_signature", "The request is not signed by Clikgate")
        length = trim_spaces(header(headers, "content-length") or "")
        return _too_large() if length.isascii() and length.isdigit() and (len(length) > 18 or int(length) > MAX_BODY_BYTES) else None

    def _read(self, method: str, headers: Mapping[str, Any], body: bytes) -> Any:
        """The verified event, or the refusal."""
        early = self.before_body(method, headers)
        if early is not None:
            return early
        if len(body) > MAX_BODY_BYTES:
            return _too_large()
        signature = trim_spaces(header(headers, "clikgate-signature") or "")
        try:
            return webhooks.verify_any(bytes(body), signature, self._secrets(), now=self._now())
        except ClikgateError as error:
            if error.code == "invalid_payload":
                return refuse(400, error.code, "The body is not an event")
            return refuse(401, error.code, "The request is not signed by Clikgate")

    def __repr__(self) -> str:
        return f"{type(self).__name__}()"


class MessagesHandler(_HandlerBase):
    """The webhook route of :class:`clikgate.Clikgate`: ``handler(method, headers, body)`` returns
    ``(status, headers, body)``. ``handler.wsgi`` is the same as a WSGI application."""

    __slots__ = ("_handle",)

    def __init__(
        self, secret: Union[str, Sequence[str], None], now: Callable[[], float], handle: Callable[[Mapping[str, Any]], RouteAnswer]
    ) -> None:
        super().__init__(secret, now)
        self._handle = handle

    def __call__(self, method: str, headers: Mapping[str, Any], body: bytes) -> RouteAnswer:
        try:
            event = self._read(method, headers, body)
            return event if isinstance(event, RouteAnswer) else self._handle(event)
        except Exception:
            return broken()

    def wsgi(self, environ: Dict[str, Any], start_response: Callable[..., Any]) -> List[bytes]:
        """A WSGI application, to mount under any path."""
        method = str(environ.get("REQUEST_METHOD") or "")
        headers = {ascii_lower(key[5:].replace("_", "-")): str(value) for key, value in environ.items() if key.startswith("HTTP_")}
        length = str(environ.get("CONTENT_LENGTH") or "0")
        headers["content-length"] = length
        answer = self.before_body(method, headers)
        if answer is None:
            size = int(length) if length.isascii() and length.isdigit() else 0
            answer = self(method, headers, environ["wsgi.input"].read(size) if size > 0 else b"")
        start_response(f"{answer.status} {HTTPStatus(answer.status).phrase}", list(answer.headers.items()))
        return [answer.body.encode("utf-8")]


class AsyncMessagesHandler(_HandlerBase):
    """The webhook route of :class:`clikgate.AsyncClikgate`: ``await handler(method, headers, body)`` returns
    ``(status, headers, body)``."""

    __slots__ = ("_handle",)

    def __init__(
        self,
        secret: Union[str, Sequence[str], None],
        now: Callable[[], float],
        handle: Callable[[Mapping[str, Any]], Awaitable[RouteAnswer]],
    ) -> None:
        super().__init__(secret, now)
        self._handle = handle

    async def __call__(self, method: str, headers: Mapping[str, Any], body: bytes) -> RouteAnswer:
        try:
            event = self._read(method, headers, body)
            return event if isinstance(event, RouteAnswer) else await self._handle(event)
        except Exception:
            return broken()
