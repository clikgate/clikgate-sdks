"""Flask add-on: ``Clikgate(app)`` (SPEC section 17).

It sets ``g.clikgate_click_id`` and ``g.clikgate_installation`` (the app's ``Clikgate-Installation`` header, or
``None`` when it is missing or invalid) before each request, keeps a click ID that arrives in the query string in
the first-party ``_cg_<param>`` cookie, and exposes the client as ``app.extensions["clikgate"].client``.

Example::

    from flask import Flask, g
    from clikgate.flask import Clikgate

    app = Flask(__name__)
    clikgate = Clikgate(app)              # reads CLIKGATE_API_KEY (or app.config["CLIKGATE_API_KEY"])

    @app.post("/applications")
    def create_application():
        save(click_id=g.clikgate_click_id)

    clikgate.client.goal("account_opened", click_id=application.click_id, reference=application.id)

Config keys: ``CLIKGATE_API_KEY``, ``CLIKGATE_PERSIST`` (default True), ``CLIKGATE_COOKIE_DAYS`` (30),
``CLIKGATE_COOKIE_DOMAIN``, ``CLIKGATE_CONSENT`` (or ``Clikgate(app, consent=…)``: True/False, or a function of the
request) and ``CLIKGATE_OPTIONS`` (a dict of other client options).

Consent before the click-ID cookie: the extension reads and writes the ``_cg_<param>`` cookie only when the visitor
allowed attribution. Without ``consent`` it follows the edge rule: the web script's ``_cg_ok=1`` marker, else a
country (from your CDN's header) that is unknown or outside the EEA, the UK and Switzerland. A click ID in the query
string or the ``Clikgate-Click-Id`` header is still set on ``g.clikgate_click_id``.
The ``/cg/keep`` route (the web script's ``data-server-endpoint="/cg/keep"``)::

    from clikgate.flask import keep_view
    app.add_url_rule("/cg/keep", "clikgate_keep", keep_view(), methods=["POST"])

Needs ``pip install "clikgate[flask]"``.
"""

from __future__ import annotations

from typing import Any, Callable, Optional, Sequence, Union

from ._addon import Consent, capture, consent_for, helpers_for, warm_config
from ._click_ids import ClickIds, KeepRoute, click_ids
from ._client import Clikgate as _Client
from ._errors import ConfigurationError
from ._installation import installation_from_request

__all__ = ["Clikgate", "approvals_view", "keep_view", "messages_view", "signing_view"]


class Clikgate:
    """The Flask extension. ``Clikgate(app)``, or ``Clikgate()`` then ``init_app(app)`` for app factories.

    Example::

        ext = Clikgate()
        def create_app():
            app = Flask(__name__)
            ext.init_app(app)
            return app
    """

    def __init__(self, app: Any = None, *, client: Optional[_Client] = None, consent: Consent = None) -> None:
        self._client = client
        self._consent = consent
        if app is not None:
            self.init_app(app)

    @property
    def client(self) -> _Client:
        """The core client (create one and reuse it)."""
        if self._client is None:
            from flask import current_app

            cfg = current_app.config
            self._client = _Client(cfg.get("CLIKGATE_API_KEY"), **(cfg.get("CLIKGATE_OPTIONS") or {}))
        return self._client

    def _helpers(self) -> ClickIds:
        try:
            client = self.client
        except ConfigurationError:
            return helpers_for(None)
        warm_config(client)
        return helpers_for(client)

    def init_app(self, app: Any) -> None:
        """Register the request hooks on ``app``.

        Example::

            Clikgate().init_app(app)
        """
        from flask import g, request

        app.extensions["clikgate"] = self

        @app.before_request
        def _clikgate_before() -> None:
            configured = self._consent if self._consent is not None else app.config.get("CLIKGATE_CONSENT")
            consent = consent_for(configured, request)
            click_id, from_query = capture(self._helpers(), request, consent)
            g.clikgate_click_id = click_id
            g.clikgate_installation = installation_from_request(request)
            g._clikgate_from_query = from_query
            g._clikgate_consent = consent

        @app.after_request
        def _clikgate_after(response: Any) -> Any:
            click_id = g.get("clikgate_click_id")
            if click_id and g.get("_clikgate_from_query") and app.config.get("CLIKGATE_PERSIST", True):
                self._helpers().persist(
                    response,
                    click_id,
                    days=app.config.get("CLIKGATE_COOKIE_DAYS", 30),
                    domain=app.config.get("CLIKGATE_COOKIE_DOMAIN"),
                    request=request,
                    consent=True if g.get("_clikgate_consent") else None,
                )
            return response


def keep_view(
    route: Optional[KeepRoute] = None, *, days: float = 30, secure: bool = True, domain: Optional[str] = None
) -> Callable[[], Any]:
    """The ``/cg/keep`` view (SPEC 13.1). Without ``route`` it uses the ``Clikgate(app)`` extension's click-ID
    parameter when there is one (else ``cgid``).

    Example::

        app.add_url_rule("/cg/keep", "clikgate_keep", keep_view(days=90), methods=["POST"])
    """
    fixed = route if route is not None else click_ids.keep_route(days=days, secure=secure, domain=domain)  # validates days

    def view() -> Any:
        from flask import Response, current_app, request

        r = fixed
        ext = current_app.extensions.get("clikgate")
        if route is None and isinstance(ext, Clikgate):
            r = ext._helpers().keep_route(days=days, secure=secure, domain=domain)
        body = request.stream.read(r.max_body + 1) if request.method.upper() == "POST" else b""
        out = r.handle_keep(request.method, request.headers, body)
        response = Response(b"", status=out.status, headers=out.headers)
        if out.status == 204:
            response.headers.pop("Content-Type", None)
        return response

    return view


_MAX_SIGNING_BODY = 4_194_304


def _client_of(client: Optional[_Client], view: str) -> _Client:
    from flask import current_app

    if client is not None:
        return client
    ext = current_app.extensions.get("clikgate")
    if not isinstance(ext, Clikgate):
        raise ConfigurationError(f"Pass the client: {view}(client), or set up Clikgate(app) first.", code="missing_client")
    return ext.client


def _signing_answer(kind: str, client: Optional[_Client]) -> Callable[[], Any]:
    def view() -> Any:
        from flask import Response, request

        found = _client_of(client, "signing_view")
        handler = found.signing.handler() if kind == "route" else found.signing.approvals_handler()
        # Everything that can be said without the body is said before a byte of it is read
        early = handler.before_body(request.method, request.headers, request.remote_addr)
        if early is not None:
            return Response(early[2], status=early[0], headers=early[1])
        body = request.stream.read(_MAX_SIGNING_BODY + 1)
        status, headers, text = handler(request.method, request.headers, body, request.remote_addr, request.full_path.rstrip("?"))
        return Response(text, status=status, headers=headers)

    return view


def signing_view(client: Optional[_Client] = None) -> Callable[[], Any]:
    """The signing route, for backends without a long-lived process (serverless). Without ``client`` it uses the
    ``Clikgate(app)`` extension's client.

    Example::

        app.add_url_rule("/clikgate/sign", "clikgate_sign", signing_view(), methods=["POST"])
    """
    return _signing_answer("route", client)


def approvals_view(client: Optional[_Client] = None) -> Callable[[], Any]:
    """The review page for approval links, at the address in ``approval.links.base_url`` of your signing settings."""
    return _signing_answer("approvals", client)


def messages_view(client: Optional[_Client] = None, *, secret: Union[str, Sequence[str], None] = None) -> Callable[[], Any]:
    """The messages route (``clikgate.messages.handler()``), for backends without a long-lived process (serverless).
    Its secret is ``secret``, else ``CLIKGATE_WEBHOOK_SECRET``. Without ``client`` it uses the ``Clikgate(app)``
    extension's client.

    Example::

        app.add_url_rule("/clikgate/messages", "clikgate_messages", messages_view(), methods=["POST"])
    """

    def view() -> Any:
        from flask import Response, request

        handler, sent = _client_of(client, "messages_view").messages.handler(secret), dict(request.headers)
        # Everything that can be said without the body is said before a byte of it is read
        answer = handler.before_body(request.method, sent)
        if answer is None:
            answer = handler(request.method, sent, request.stream.read(_MAX_SIGNING_BODY + 1))
        return Response(answer.body, status=answer.status, headers=answer.headers)

    return view
