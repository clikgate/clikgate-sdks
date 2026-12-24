"""Starlette / FastAPI add-on (SPEC section 17): ``app.add_middleware(ClikgateMiddleware)``, ``Depends(click_id)`` and
``Depends(installation)`` (the app's ``Clikgate-Installation`` header).

A pure ASGI middleware: it stores the click ID in ``request.state.clikgate_click_id`` and adds the
first-party ``_cg_<param>`` cookie to the response when the ID came in the query string.

Consent before the click-ID cookie: the cookie is read and written only when the visitor allowed attribution. Without
``consent`` the middleware follows the edge rule: the web script's ``_cg_ok=1`` marker, else a country (from your
CDN's header) that is unknown or outside the EEA, the UK and Switzerland. Pass ``consent=`` (True/False, or a function
of the ``Request``) when your site asks for consent elsewhere too. A click ID in the query string or the
``Clikgate-Click-Id`` header is still exposed.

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

import inspect
from typing import Any, Awaitable, Callable, Dict, List, MutableMapping, Optional, Sequence, Union

from starlette.requests import Request
from starlette.responses import Response

from ._addon import Consent, capture, consent_for, helpers_for, warm_config
from ._click_ids import KeepRoute, consent_marker_header, kept_marker_header
from ._installation import Installation, installation_from_request

__all__ = [
    "ClikgateMiddleware",
    "approvals_endpoint",
    "click_id",
    "click_id_with",
    "installation",
    "keep_endpoint",
    "messages_endpoint",
    "signing_endpoint",
]

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]
_STATE_KEY = "clikgate_click_id"


class ClikgateMiddleware:
    """Pure ASGI middleware. Options: ``client`` (``Clikgate`` or ``AsyncClikgate``; without it the parameter is
    ``cgid``), ``persist`` (default True), ``days`` (30), ``domain`` and ``consent`` (True/False, or a function of
    the ``Request``; without it, the edge rule).

    Example::

        app.add_middleware(ClikgateMiddleware, client=clikgate, days=30)
    """

    def __init__(
        self,
        app: ASGIApp,
        client: Any = None,
        *,
        persist: bool = True,
        days: float = 30,
        domain: Optional[str] = None,
        consent: Consent = None,
    ) -> None:
        self.app = app
        self.consent = consent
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
        consent = consent_for(self.consent, Request(scope)) if callable(self.consent) else self.consent
        cid, from_query = capture(self.helpers, scope, consent)
        scope.setdefault("state", {})[_STATE_KEY] = cid
        if not (cid and from_query and self.persist):
            await self.app(scope, receive, send)
            return
        secure = _scope_secure(scope)
        cookies = [
            self.helpers.cookie_header(cid, days=self.days, secure=secure, domain=self.domain),
            kept_marker_header(days=self.days, secure=secure, domain=self.domain),
        ]
        if consent:
            cookies.append(consent_marker_header(days=self.days, secure=secure, domain=self.domain))
        extra = [(b"set-cookie", c.encode("latin-1")) for c in cookies]

        async def send_with_cookie(message: Message) -> None:
            if message.get("type") == "http.response.start":
                message["headers"] = [*list(message.get("headers") or []), *extra]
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


def click_id_with(consent: Consent = None, *, client: Any = None) -> Callable[[Request], Optional[str]]:
    """A FastAPI dependency like :func:`click_id`, with a ``consent`` option (True/False, or a function of the
    ``Request``) for the cookie when the middleware isn't used. With the middleware, its answer is used.

    Example::

        cid_dep = click_id_with(lambda request: request.cookies.get("analytics") == "yes", client=clikgate)

        @app.post("/applications")
        async def create(cid: Optional[str] = Depends(cid_dep)): ...
    """

    def dependency(request: Request) -> Optional[str]:
        state = request.scope.get("state") or {}
        if _STATE_KEY in state:
            value = state[_STATE_KEY]
            return value if isinstance(value, str) else None
        return helpers_for(client).from_request(request, consent=consent_for(consent, request))

    return dependency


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


async def _bounded_body(request: Request) -> bytes:
    """The body, or a little more than the most that is read: the route refuses that."""
    chunks: List[bytes] = []
    size = 0
    async for chunk in request.stream():
        chunks.append(chunk)
        size += len(chunk)
        if size > _MAX_SIGNING_BODY:
            break
    return b"".join(chunks)


def _joined_headers(request: Request) -> Dict[str, str]:
    """The request's headers, with a header sent on several lines joined by ``, `` in the order received. A plain
    ``dict(request.headers)`` keeps the first line only, which would let a caller choose what a proxy's own
    ``X-Forwarded-For`` line is read as."""
    joined: Dict[str, str] = {}
    for name, value in request.headers.items():
        joined[name] = f"{joined[name]}, {value}" if name in joined else value
    return joined


def _signing_answer(kind: str, client: Any) -> Callable[[Request], Awaitable[Response]]:
    from starlette.concurrency import run_in_threadpool

    async def endpoint(request: Request) -> Response:
        handler = client.signing.handler() if kind == "route" else client.signing.approvals_handler()
        remote = request.client.host if request.client is not None else None
        # Everything that can be said without the body is said before a byte of it is read
        early = handler.before_body(request.method, _joined_headers(request), remote)
        if early is not None:
            return Response(early[2], status_code=early[0], headers=early[1])
        body = await _bounded_body(request)
        url = request.url.path + (f"?{request.url.query}" if request.url.query else "")
        # Signing can wait on a key vault or an approval webhook: never on the event loop
        status, headers, text = await run_in_threadpool(handler, request.method, _joined_headers(request), body, remote, url)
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


def messages_endpoint(client: Any, *, secret: Union[str, Sequence[str], None] = None) -> Callable[[Request], Awaitable[Response]]:
    """The messages route (``clikgate.messages.handler()``) for Starlette and FastAPI, for backends without a long-lived
    process (serverless). ``client`` is an ``AsyncClikgate`` or a ``Clikgate``. Its secret is ``secret``, else
    ``CLIKGATE_WEBHOOK_SECRET``.

    Example::

        app.add_api_route("/clikgate/messages", messages_endpoint(clikgate), methods=["POST"])
    """
    from starlette.concurrency import run_in_threadpool

    async def endpoint(request: Request) -> Response:
        handler, headers = client.messages.handler(secret), _joined_headers(request)
        # Everything that can be said without the body is said before a byte of it is read
        answer = handler.before_body(request.method, headers)
        if answer is None:
            body = await _bounded_body(request)
            if inspect.iscoroutinefunction(type(handler).__call__):
                answer = await handler(request.method, headers, body)
            else:
                # The sync client waits for your functions: never on the event loop
                answer = await run_in_threadpool(handler, request.method, headers, body)
        return Response(answer.body, status_code=answer.status, headers=answer.headers)

    return endpoint
