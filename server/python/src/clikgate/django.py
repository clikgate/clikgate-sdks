"""Django add-on: ``clikgate.django.ClikgateMiddleware`` (SPEC section 17).

Add it to ``MIDDLEWARE``; it sets ``request.clikgate_click_id`` (``None`` when there is none) and keeps a
click ID that arrives in the query string in the first-party ``_cg_<param>`` cookie (last click wins). It also sets
``request.clikgate_installation``: the app's ``Clikgate-Installation`` header as an ``Installation``, or ``None`` when
it is missing or invalid (for ``identify_user``, after your own sign-in check).

Settings (all optional)::

    CLIKGATE = {
        "api_key": env("CLIKGATE_API_KEY"),   # default: the CLIKGATE_API_KEY environment variable
        "persist": True,                      # write the cookie for ?cgid=… (default True)
        "cookie_days": 30,
        "cookie_domain": None,
        "consent": None,                      # True/False, or a function of the request (see below)
        # any other Clikgate(...) option: "send_mode", "private_mode", "click_id_param", …
    }

Consent before the click-ID cookie: the middleware reads and writes the ``_cg_<param>`` cookie only when the visitor
allowed attribution. Without ``consent`` it follows the edge rule: the web script's ``_cg_ok=1`` marker, else a
country (from your CDN's header) that is unknown or outside the EEA, the UK and Switzerland. Pass a function of the
request (for example reading your consent banner's cookie) when your site asks for consent elsewhere too. A click ID
in the query string or the ``Clikgate-Click-Id`` header is still set on ``request.clikgate_click_id``.

Then, anywhere::

    from clikgate.django import get_client
    get_client().goal("account_opened", click_id=application.click_id, reference=application.reference)

The ``/cg/keep`` route (the web script's ``data-server-endpoint="/cg/keep"``)::

    # urls.py
    from clikgate.django import keep_view
    urlpatterns = [path("cg/keep", keep_view()), …]

Works with sync and async (ASGI) Django. Needs ``pip install "clikgate[django]"``.
"""

from __future__ import annotations

import contextlib
import inspect
import threading
from typing import Any, Callable, Dict, Optional, Sequence, Union

from ._addon import Consent, capture, consent_for, helpers_for, warm_config
from ._click_ids import KeepRoute, click_ids
from ._client import Clikgate
from ._errors import ConfigurationError
from ._installation import installation_from_request

__all__ = ["ClikgateMiddleware", "approvals_view", "get_client", "keep_view", "messages_view", "signing_view"]

_ADDON_KEYS = ("persist", "cookie_days", "cookie_domain", "consent")
_client: Optional[Clikgate] = None
_lock = threading.Lock()


def _settings() -> Dict[str, Any]:
    from django.conf import settings

    value = getattr(settings, "CLIKGATE", None) or {}
    return dict(value)


def get_client() -> Clikgate:
    """The process-wide client, built once from ``settings.CLIKGATE`` (create one client and reuse it).

    Example::

        from clikgate.django import get_client
        get_client().goal("account_opened", click_id=app.click_id, reference=app.reference)
    """
    global _client
    with _lock:
        if _client is None:
            options = {k: v for k, v in _settings().items() if k not in _ADDON_KEYS}
            _client = Clikgate(**options)
        return _client


class ClikgateMiddleware:
    """Sets ``request.clikgate_click_id`` and ``request.clikgate_installation``, and persists a click ID from the
    query string.

    Example (``settings.py``)::

        MIDDLEWARE = [
            # …
            "clikgate.django.ClikgateMiddleware",
        ]
    """

    sync_capable = True
    async_capable = True

    def __init__(self, get_response: Callable[[Any], Any]) -> None:
        self.get_response = get_response
        settings = _settings()
        self.persist = settings.get("persist", True)
        self.days = settings.get("cookie_days", 30)
        self.domain = settings.get("cookie_domain")
        self.consent: Consent = settings.get("consent")
        try:
            self.client: Optional[Clikgate] = get_client()
        except ConfigurationError:
            self.client = None  # no API key: still capture with the default parameter (cgid)
        self.helpers = helpers_for(self.client)
        self.is_async = inspect.iscoroutinefunction(get_response)
        if self.is_async:
            from asgiref.sync import markcoroutinefunction

            markcoroutinefunction(self)

    def _before(self, request: Any) -> tuple[Optional[str], bool, Optional[bool]]:
        warm_config(self.client)
        consent = consent_for(self.consent, request)
        click_id, from_query = capture(self.helpers, request, consent)
        request.clikgate_click_id = click_id
        request.clikgate_installation = installation_from_request(request)
        return click_id, from_query, consent

    def _after(self, request: Any, response: Any, click_id: Optional[str], from_query: bool, consent: Optional[bool]) -> Any:
        if click_id and from_query and self.persist:
            self.helpers.persist(response, click_id, days=self.days, domain=self.domain, request=request, consent=True if consent else None)
        return response

    def __call__(self, request: Any) -> Any:
        if self.is_async:
            return self.__acall__(request)
        click_id, from_query, consent = self._before(request)
        return self._after(request, self.get_response(request), click_id, from_query, consent)

    async def __acall__(self, request: Any) -> Any:
        click_id, from_query, consent = self._before(request)
        response = await self.get_response(request)
        return self._after(request, response, click_id, from_query, consent)


def keep_view(
    route: Optional[KeepRoute] = None, *, days: float = 30, secure: bool = True, domain: Optional[str] = None
) -> Callable[[Any], Any]:
    """The ``/cg/keep`` view (SPEC 13.1). It is CSRF-exempt on purpose: the route checks that the request comes from
    your own site (``Sec-Fetch-Site``, else ``Origin`` against ``Host``) and only sets the click-ID cookie.

    Without ``route`` it uses the ``settings.CLIKGATE`` client's click-ID parameter (else ``cgid``).

    Example::

        # urls.py
        from clikgate.django import keep_view
        urlpatterns = [path("cg/keep", keep_view(days=90))]
    """
    fixed = route if route is not None else click_ids.keep_route(days=days, secure=secure, domain=domain)  # validates days

    def current() -> KeepRoute:
        if route is not None:
            return route
        try:
            helpers = get_client().click_ids
        except ConfigurationError:
            return fixed
        return helpers.keep_route(days=days, secure=secure, domain=domain)

    def view(request: Any) -> Any:
        from django.http import HttpResponse

        r = current()
        body = b""
        if str(request.method).upper() == "POST":
            try:
                body = request.read(r.max_body + 1)
            except Exception:  # the body was already read (RawPostDataException): use it
                body = request.body
        out = r.handle_keep(request.method, request.headers, body)
        response = HttpResponse(status=out.status)
        for name, value in out.headers:
            if name == "Set-Cookie":
                cookie_name, _, rest = value.partition("=")
                response.set_cookie(
                    cookie_name,
                    rest.split(";", 1)[0],
                    max_age=round(r.days * 86400),
                    path="/",
                    domain=r.domain or None,
                    secure=r.secure,
                    httponly=False,
                    samesite="Lax",
                )
            else:
                response[name] = value
        if out.status == 204:
            with contextlib.suppress(KeyError):
                del response["Content-Type"]
        return response

    view.csrf_exempt = True  # type: ignore[attr-defined]
    return view


_MAX_SIGNING_BODY = 4_194_304


def _signing_answer(kind: str, client: Optional[Clikgate]) -> Callable[[Any], Any]:
    def view(request: Any) -> Any:
        from django.http import HttpResponse

        signing = (client if client is not None else get_client()).signing
        handler = signing.handler() if kind == "route" else signing.approvals_handler()
        # Everything that can be said without the body is said before a byte of it is read
        early = handler.before_body(request.method, request.headers, request.META.get("REMOTE_ADDR"))
        if early is not None:
            response = HttpResponse(early[2].encode("utf-8"), status=early[0])
            for name, value in early[1].items():
                response[name] = value
            return response
        try:
            body = request.read(_MAX_SIGNING_BODY + 1)
        except Exception:  # the body was already read: use it
            body = request.body
        status, headers, text = handler(request.method, request.headers, body, request.META.get("REMOTE_ADDR"), request.get_full_path())
        response = HttpResponse(text.encode("utf-8"), status=status)
        for name, value in headers.items():
            response[name] = value
        return response

    view.csrf_exempt = True  # type: ignore[attr-defined]
    return view


def signing_view(client: Optional[Clikgate] = None) -> Callable[[Any], Any]:
    """The signing route, for backends without a long-lived process (serverless). Clikgate posts each signing
    request with your request key's signature (``CLIKGATE_SIGNING_REQUEST_KEY``). CSRF-exempt on purpose: the
    request key's signature is checked instead. Without ``client`` it uses the ``settings.CLIKGATE`` client.

    Example::

        # urls.py
        from clikgate.django import signing_view
        urlpatterns = [path("clikgate/sign", signing_view())]
    """
    return _signing_answer("route", client)


def approvals_view(client: Optional[Clikgate] = None) -> Callable[[Any], Any]:
    """The review page for approval links, at the address in ``approval.links.base_url`` of your signing settings."""
    return _signing_answer("approvals", client)


def messages_view(client: Optional[Clikgate] = None, *, secret: Union[str, Sequence[str], None] = None) -> Callable[[Any], Any]:
    """The messages route (``clikgate.messages.handler()``), for backends without a long-lived process (serverless).
    CSRF-exempt on purpose: the webhook signature is checked instead. Its secret is ``secret``, else
    ``CLIKGATE_WEBHOOK_SECRET``. Without ``client`` it uses the ``settings.CLIKGATE`` client.

    Example::

        # urls.py
        from clikgate.django import messages_view
        urlpatterns = [path("clikgate/messages", messages_view())]
    """

    def view(request: Any) -> Any:
        from django.http import HttpResponse

        handler = (client if client is not None else get_client()).messages.handler(secret)
        # Everything that can be said without the body is said before a byte of it is read
        answer = handler.before_body(request.method, request.headers)
        if answer is None:
            try:
                body = request.read(_MAX_SIGNING_BODY + 1)
            except Exception:  # the body was already read: use it
                body = request.body
            answer = handler(request.method, request.headers, body)
        response = HttpResponse(answer.body.encode("utf-8"), status=answer.status)
        for name, value in answer.headers.items():
            response[name] = value
        return response

    view.csrf_exempt = True  # type: ignore[attr-defined]
    return view
