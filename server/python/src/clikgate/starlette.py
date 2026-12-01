"""Starlette / FastAPI add-on (SPEC section 17): ``app.add_middleware(ClikgateMiddleware)``, ``Depends(click_id)`` and
``Depends(installation)`` (the app's ``Clikgate-Installation`` header).

A pure ASGI middleware: it stores the click ID in ``request.state.clikgate_click_id`` and adds the
first-party ``_cg_<param>`` cookie to the response when the ID came in the query string.

Example (FastAPI)::

    from fastapi import Depends, FastAPI
    from clikgate import AsyncClikgate
    from clikgate.fastapi import ClikgateMiddleware, click_id

    clikgate = AsyncClikgate()
    app = FastAPI()
    app.add_middleware(ClikgateMiddleware, client=clikgate)

    @app.post("/applications")
    async def create_application(cid: str | None = Depends(click_id)):
        ...

The ``/cg/keep`` route (the web script's ``data-server-endpoint="/cg/keep"``)::

    from clikgate.fastapi import keep_endpoint
    app.add_api_route("/cg/keep", keep_endpoint(client=clikgate), methods=["POST"])
    # Starlette: Route("/cg/keep", keep_endpoint(client=clikgate), methods=["POST"])

Needs ``pip install "clikgate[fastapi]"`` (or ``[starlette]``).
"""

from __future__ import annotations

from typing import Any, Awaitable, Callable, List, MutableMapping, Optional

from starlette.requests import Request
from starlette.responses import Response

from ._addon import capture, helpers_for, warm_config
from ._click_ids import KeepRoute, kept_marker_header
from ._installation import Installation, installation_from_request

__all__ = ["ClikgateMiddleware", "approvals_endpoint", "click_id", "installation", "keep_endpoint", "signing_endpoint"]

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]
_STATE_KEY = "clikgate_click_id"


class ClikgateMiddleware:
    """Pure ASGI middleware. Options: ``client`` (``Clikgate`` or ``AsyncClikgate``; without it the parameter is
    ``cgid``), ``persist`` (default True), ``days`` (30) and ``domain``.

    Example::

        app.add_middleware(ClikgateMiddleware, client=clikgate, days=30)
    """

    def __init__(self, app: ASGIApp, client: Any = None, *, persist: bool = True, days: float = 30, domain: Optional[str] = None) -> None:
        self.app = app
        self.client = client
        self.helpers = helpers_for(client)
        self.persist = persist
        self.days = days
        self.domain = domain

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        warm_config(self.client)
        cid, from_query = capture(self.helpers, scope)
        scope.setdefault("state", {})[_STATE_KEY] = cid
        if not (cid and from_query and self.persist):
            await self.app(scope, receive, send)
            return
        secure = _scope_secure(scope)
        cookie = self.helpers.cookie_header(cid, days=self.days, secure=secure, domain=self.domain).encode("latin-1")
        marker = kept_marker_header(days=self.days, secure=secure, domain=self.domain).encode("latin-1")

        async def send_with_cookie(message: Message) -> None:
            if message.get("type") == "http.response.start":
                message["headers"] = [*list(message.get("headers") or []), (b"set-cookie", cookie), (b"set-cookie", marker)]
            await send(message)

        await self.app(scope, receive, send_with_cookie)


def _scope_secure(scope: Scope) -> bool:
    for k, v in scope.get("headers") or []:
        if k.lower() == b"x-forwarded-proto":
            return bool(v.decode("latin-1").split(",")[0].strip().lower() == "https")
    scheme = scope.get("scheme")
    return scheme != "http" if isinstance(scheme, str) else True


def click_id(request: Request) -> Optional[str]:
    """FastAPI dependency: the click ID the middleware found (or, without the middleware, from the request).

    Example::

        @app.get("/")
        async def home(cid: Optional[str] = Depends(click_id)): ...
    """
    state = request.scope.get("state") or {}
    if _STATE_KEY in state:
        value = state[_STATE_KEY]
        return value if isinstance(value, str) else None
    return helpers_for(None).from_request(request)


def installation(request: Request) -> Optional[Installation]:
    """FastAPI dependency: the app's ``Clikgate-Installation`` header as an ``Installation``, or ``None`` when it is
    missing or invalid (never an error). Works with or without the middleware.

    Example::

        @app.post("/login")
        async def login(body: Login, inst: Optional[Installation] = Depends(installation)):
            user = await sign_in(body)                     # your own sign-in check first
            if inst:
                await clikgate.identify_user(installation=inst, customer_id=user.id)
    """
    return installation_from_request(request)


def keep_endpoint(
    route: Optional[KeepRoute] = None, *, client: Any = None, days: float = 30, secure: bool = True, domain: Optional[str] = None
) -> Callable[[Request], Awaitable[Response]]:
    """The ``/cg/keep`` endpoint (SPEC 13.1) for Starlette and FastAPI. ``client`` (``Clikgate`` or ``AsyncClikgate``)
    gives the click-ID parameter; without it, ``cgid``.

    Example::

        app.add_api_route("/cg/keep", keep_endpoint(client=clikgate, days=90), methods=["POST"])
    """
    r = route if route is not None else helpers_for(client).keep_route(days=days, secure=secure, domain=domain)

    async def endpoint(request: Request) -> Response:
        body = b""
        if request.method.upper() == "POST":
            chunks: List[bytes] = []
            size = 0
            async for chunk in request.stream():
                chunks.append(chunk)
                size += len(chunk)
                if size > r.max_body:
                    break
            body = b"".join(chunks)
        out = r.handle_keep(request.method, request.headers, body)
        response = Response(status_code=out.status)
        for name, value in out.headers:
            response.headers.append(name, value)
        return response

    return endpoint


_MAX_SIGNING_BODY = 4_194_304


def _signing_answer(kind: str, client: Any) -> Callable[[Request], Awaitable[Response]]:
    from starlette.concurrency import run_in_threadpool

    async def endpoint(request: Request) -> Response:
        handler = client.signing.handler() if kind == "route" else client.signing.approvals_handler()
        remote = request.client.host if request.client is not None else None
        # Everything that can be said without the body is said before a byte of it is read
        early = handler.before_body(request.method, dict(request.headers), remote)
        if early is not None:
            return Response(early[2], status_code=early[0], headers=early[1])
        chunks: List[bytes] = []
        size = 0
        async for chunk in request.stream():
            chunks.append(chunk)
            size += len(chunk)
            if size > _MAX_SIGNING_BODY:
                break
        url = request.url.path + (f"?{request.url.query}" if request.url.query else "")
        # Signing can wait on a key vault or an approval webhook: never on the event loop
        status, headers, text = await run_in_threadpool(handler, request.method, dict(request.headers), b"".join(chunks), remote, url)
        return Response(text, status_code=status, headers=headers)

    return endpoint


def signing_endpoint(client: Any) -> Callable[[Request], Awaitable[Response]]:
    """The signing route for Starlette and FastAPI, for backends without a long-lived process (serverless).
    ``client`` is a ``Clikgate`` or ``AsyncClikgate``.

    Example::

        app.add_api_route("/clikgate/sign", signing_endpoint(clikgate), methods=["POST"])
    """
    return _signing_answer("route", client)


def approvals_endpoint(client: Any) -> Callable[[Request], Awaitable[Response]]:
    """The review page for approval links, at the address in ``approval.links.base_url`` of your signing settings."""
    return _signing_answer("approvals", client)
