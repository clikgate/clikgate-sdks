"""Message signing: ``clikgate.signing``. Your own server signs every in-app message before it can be published,
and your app shows only messages your server signed.

Signing turns on by itself when the signing keys are set (``CLIKGATE_SIGNING_KEY``, ``CLIKGATE_SIGNING_BACKUP_KEY``,
``CLIKGATE_SIGNING_TEST_KEY``, or ``signing={"key": …}``): the client then connects out to Clikgate with its API key
on a background thread, receives signing requests, applies your rules, signs here and sends the signatures back.
No route, no open port. Without keys it stays off.

Example::

    clikgate = Clikgate(signing={"rules": "clikgate-signing.yaml"})      # keys from the environment
    notice = clikgate.signing.revoke("live")                             # the main key is lost or exposed

Serverless backends use the signing route instead (``clikgate.django.signing_view``, ``clikgate.flask.signing_view``,
``clikgate.starlette.signing_endpoint``, or ``clikgate.signing.handler()`` for anything else). The route can be
mounted whether or not keys are set: with signing off it answers ``503 signing_off``.

In approval mode, ``signing={"approve": callback}`` is asked about each request; answer with
``request.approve(stored_hash)`` or ``request.refuse(stored_hash)``, where ``stored_hash`` is the
``documents_sha256`` your own tool kept when a person decided, or with ``"pending"``.

Needs ``pip install "clikgate[signing]"`` (the ``cryptography`` package).
"""

from __future__ import annotations

import os
import sys
import threading
import weakref
from typing import Any, Callable, Dict, List, Mapping, Optional, Tuple
from urllib.parse import quote

from clikgate._errors import ConfigurationError

from ._core._util import Secret, ascii_lower, refuse_copy
from ._core.api import ClikgateApi
from ._core.approval import ApprovalRequest
from ._core.approval_page import approval_page
from ._core.engine import (
    AUTOMATIC_WARNING,
    OPEN_PATHS_WARNING,
    WILDCARD_WARNING,
    Signer,
    SigningConfigurationError,
    SigningLogger,
    check_signer_options,
    create_signer,
)
from ._core.handler import before_body, refuse, route_handler
from ._core.http import Fetch
from ._core.keys import MissingCryptoError, PublicKey, SigningKey, parse_public_key, signing_key_of
from ._core.signature import verify_document
from ._core.worker import SigningWorker

__all__ = [
    "AUTOMATIC_WARNING",
    "OPEN_PATHS_WARNING",
    "WILDCARD_WARNING",
    "ApprovalRequest",
    "ClikgateSigning",
    "PublicKey",
    "SigningHandler",
    "SigningKey",
    "parse_public_key",
    "signing_key_of",
    "verify_document",
]

OPTION_NAMES = (
    "key",
    "backup_key",
    "test_key",
    "rules",
    "enabled",
    "approve",
    "on_decision",
    "request_key",
    "allowed_ips",
    "trusted_proxies",
    "vault",
    "env",
)
RouteAnswer = Tuple[int, Dict[str, str], str]


def hold_options(options: Any) -> Secret:
    """The ``signing`` option, out of sight from the first moment (no repr, dump or traceback shows a key)."""
    if isinstance(options, Secret):
        return options
    return Secret(options)


def _invalid(message: str, code: str = "invalid_option") -> ConfigurationError:
    return ConfigurationError(message, code=code, param="signing")


class _Logger(SigningLogger):
    """The client's logger, for the core. The start-up line is shown even by the default logger, which otherwise
    shows warnings and up."""

    __slots__ = ("_default", "_logger")

    def __init__(self, logger: Any, default: bool) -> None:
        self._reporter = logger
        self._default = default

    def info(self, message: str, code: str) -> None:
        if code == "signing_on" and self._default and not self._reporter.hasHandlers():
            sys.stderr.write(f"[clikgate] {message}\n")
            return
        self._reporter.info(message, extra={"clikgate_code": code})

    def warn(self, message: str, code: str) -> None:
        self._reporter.warning(message, extra={"clikgate_code": code})

    def error(self, message: str, code: str) -> None:
        self._reporter.error(message, extra={"clikgate_code": code})

    def debug(self, message: str, code: str, fields: Optional[Dict[str, Any]] = None) -> None:
        self._reporter.debug(message, extra={"clikgate_code": code})


_Answer = Callable[[str, Mapping[str, Any], bytes, Optional[str], str, Optional[str]], RouteAnswer]


class SigningHandler:
    """The signing route (or the review page): ``handler(method, headers, body, remote_address=None, url="/")``
    returns ``(status, headers, body)``. ``handler.wsgi`` is the same as a WSGI application. For the review page,
    pass ``approver``: who your own sign-in says is deciding."""

    __slots__ = ("_answer", "_early")

    def __init__(
        self, answer: _Answer, early: Optional[Callable[[str, Mapping[str, Any], Optional[str]], Optional[RouteAnswer]]] = None
    ) -> None:
        self._answer = answer
        self._early = early

    def before_body(self, method: str, headers: Mapping[str, Any], remote_address: Optional[str] = None) -> Optional[RouteAnswer]:
        """The answer that can be given before the body is read (the method, signing off, no request key, the
        address list, no signature, a declared length over 4 MiB), or None to read the body and go on. A framework
        calls this first, so that nobody without the key can make it read four megabytes."""
        return None if self._early is None else self._early(method, headers, remote_address)

    def __call__(
        self,
        method: str,
        headers: Mapping[str, Any],
        body: bytes,
        remote_address: Optional[str] = None,
        url: str = "/",
        approver: Optional[str] = None,
    ) -> RouteAnswer:
        return self._answer(method, headers, bytes(body), remote_address, url, approver)

    def wsgi(self, environ: Dict[str, Any], start_response: Callable[..., Any]) -> List[bytes]:
        """A WSGI application: ``app.wsgi_app`` style, or mounted under any path."""
        from ._core.request import MAX_REQUEST_BYTES

        headers = {ascii_lower(key[5:].replace("_", "-")): str(value) for key, value in environ.items() if key.startswith("HTTP_")}
        if environ.get("CONTENT_TYPE"):
            headers["content-type"] = str(environ["CONTENT_TYPE"])
        try:
            length = int(environ.get("CONTENT_LENGTH") or 0)
        except ValueError:
            length = 0
        early = self.before_body(str(environ.get("REQUEST_METHOD") or ""), headers, environ.get("REMOTE_ADDR"))
        if early is not None:
            status, out, text = early
        elif length > MAX_REQUEST_BYTES:
            status, out, text = refuse(413, "request_too_large", "The request is too large")
        else:
            body = environ["wsgi.input"].read(length) if length > 0 else b""
            query = environ.get("QUERY_STRING") or ""
            url = quote(str(environ.get("PATH_INFO") or "/"), safe="/") + (f"?{query}" if query else "")
            status, out, text = self(str(environ.get("REQUEST_METHOD") or ""), headers, body, environ.get("REMOTE_ADDR"), url)
        from http import HTTPStatus

        start_response(f"{status} {HTTPStatus(status).phrase}", list(out.items()))
        return [text.encode("utf-8")]

    def __repr__(self) -> str:
        return "SigningHandler()"


_live: weakref.WeakSet[ClikgateSigning] = weakref.WeakSet()


def _after_fork() -> None:
    # A worker thread doesn't survive a fork (a pre-forking server): each child starts its own
    for signing in list(_live):
        signing._restart_after_fork()


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_after_fork)


def _prepare(held: Secret, sdk: str, now_ms: Callable[[], int], fetch: Fetch) -> Tuple[Optional[str], Optional[Secret]]:
    """Checks the option names and types, and builds the core's options. Never raises: the caller raises, so no
    frame that held the options is part of the error."""
    given = held.reveal()
    if given is None:
        given = {}
    if not isinstance(given, Mapping):
        return "signing must be a dict of signing options.", None
    for name in given:
        if name not in OPTION_NAMES:
            return f"Unknown signing option {name!r}. See https://clikgate.com/docs/sdks/python#message-signing.", None
    for name in ("approve", "on_decision", "vault"):
        if given.get(name) is not None and not callable(given[name]):
            return f"signing.{name} must be callable.", None
    proxies = given.get("trusted_proxies")
    if proxies is not None and (isinstance(proxies, bool) or not isinstance(proxies, int) or not 0 <= proxies <= 9):
        return "signing.trusted_proxies must be a whole number from 0 to 9.", None
    # Without the option the core reads CLIKGATE_SIGNING_TRUSTED_PROXIES (one digit; anything else is 0)
    return None, Secret({**given, "sdk": sdk, "now": now_ms, "fetch": fetch})


class ClikgateSigning:
    """``clikgate.signing``: on when signing keys are set. Made by the client."""

    __slots__ = ("__weakref__", "_api", "_deps", "_fetch", "_lock", "_release", "_reporter", "_sdk", "_signer", "_worker")

    def __init__(
        self,
        options: Any,
        *,
        api_key: str,
        base_url: str,
        fetch: Fetch,
        user_agent: str,
        logger: Any,
        default_logger: bool,
        now_ms: Callable[[], int],
        sdk: str,
        release: Optional[Callable[[], None]] = None,
    ) -> None:
        self._signer: Optional[Signer] = None
        self._worker: Optional[SigningWorker] = None
        #: closes the HTTP client of the outgoing connection once its last poll has come back
        self._release = release
        held = hold_options(options)
        del options
        problem, core = _prepare(held, sdk, now_ms, fetch)
        if problem is not None:
            raise _invalid(problem)
        assert core is not None
        self._reporter = _Logger(logger, default_logger)
        self._fetch = fetch
        self._sdk = sdk
        self._lock = threading.Lock()
        self._api: Optional[ClikgateApi] = None
        core.reveal()["logger"] = self._reporter
        self._deps = Secret({"api_key": api_key, "base_url": base_url, "user_agent": user_agent})
        del api_key
        failure: Optional[Tuple[str, str]] = None
        try:
            # Everything is checked here, while the client is made: key text, slots, settings, the route's settings
            self._signer = create_signer(core) if check_signer_options(core) else None
        except SigningConfigurationError as error:
            failure = (error.code, str(error))
        except MissingCryptoError as error:
            failure = ("signing_unavailable", str(error))
        if failure is not None:
            # Raised outside the handler, so the error carries no trace of the frames that held the keys
            self._signer = None
            raise ConfigurationError(failure[1], code=failure[0], param="signing")
        if self._signer is not None:
            # The start-up line, once, as the process starts to poll
            self._signer.announce("outgoing connection and signing route" if self._signer.has_request_key else "outgoing connection")
            self._start()
            _live.add(self)

    def _start(self) -> None:
        if self._signer is None:
            return
        self._worker = SigningWorker(self._signer, self.api(), reporter=self._reporter, sdk=self._sdk, on_exit=self._release)
        self._worker.start()

    def _restart_after_fork(self) -> None:
        self._lock = threading.Lock()
        if self._worker is not None:
            self._start()

    def __repr__(self) -> str:
        return f"ClikgateSigning({self.status() if getattr(self, '_signer', None) is not None else 'off'})"

    __reduce__ = __reduce_ex__ = refuse_copy("ClikgateSigning")
    __copy__ = __deepcopy__ = refuse_copy("ClikgateSigning")

    @property
    def enabled(self) -> bool:
        """True when signing keys are set (and ``enabled`` isn't False)."""
        return self._signer is not None

    @property
    def signer(self) -> Optional[Signer]:
        """The signing core itself (advanced), or None when signing is off."""
        return self._signer

    def status(self) -> Optional[Dict[str, Any]]:
        """What is loaded: key IDs (never a key), where they came from, the mode and the rules. None when off."""
        return None if self._signer is None else self._signer.status()

    def api(self) -> ClikgateApi:
        """The calls to Clikgate's signing API, with this client's API key and HTTP client."""
        with self._lock:
            if self._api is None:
                deps: Dict[str, str] = self._deps.reveal()
                self._api = ClikgateApi(deps["api_key"], deps["base_url"], self._fetch, deps["user_agent"])
            return self._api

    def handler(self) -> SigningHandler:
        """The signing route, for backends that can't keep a connection open (serverless): Clikgate posts each
        request with your request key's signature. It can be mounted whether or not keys are set: while signing is
        off it answers every POST ``503 signing_off``."""
        signer = self._signer
        route = route_handler(signer)

        def answer(
            method: str, headers: Mapping[str, Any], body: bytes, remote_address: Optional[str], _url: str, _approver: Optional[str]
        ) -> RouteAnswer:
            return route(method, headers, body, remote_address)

        def early(method: str, headers: Mapping[str, Any], remote_address: Optional[str]) -> Optional[RouteAnswer]:
            return before_body(signer, method, headers, remote_address)

        return SigningHandler(answer, early)

    def approvals_handler(self) -> SigningHandler:
        """The review page for approval links (``approval.links`` in the settings), at ``approval.links.base_url``.
        Serve it behind your own sign-in and pass who is signed in as ``approver``."""

        def answer(
            method: str, _headers: Mapping[str, Any], body: bytes, _remote: Optional[str], url: str, approver: Optional[str]
        ) -> RouteAnswer:
            if self._signer is None:
                return refuse(503, "signing_off", "Signing is off on this server: no signing keys are set")
            if self._signer.rules.approval_links is None:
                return refuse(404, "approval_links_not_set_up", "Approval links are not set up in the signing settings")
            return approval_page(self._signer, self.api(), self._fetch)(method, url, body, approver)

        return SigningHandler(answer)

    def revoke(self, which: str = "live", organization: Optional[str] = None) -> Dict[str, Any]:
        """Revokes the main key: makes the revocation notice, signed with the backup key (which must be loaded
        here), switches this process to the backup key and sends the notice to Clikgate. It can't be undone. Put
        the backup key in ``CLIKGATE_SIGNING_KEY`` on your other signing servers.

        The organisation is ``organization``, else ``organization`` of the signing settings, else the one this API
        key belongs to (``GET /v1/server-sdk/config``). Returns the notice (``signed``, ``signatures``,
        ``revoked_kid``) and ``sent``: False when it couldn't be sent (send it again with :meth:`submit_revocation`)."""
        if self._signer is None:
            raise _invalid(
                "Message signing is off: set CLIKGATE_SIGNING_KEY and CLIKGATE_SIGNING_BACKUP_KEY, or pass the keys in the signing option.",
                "signing_no_keys",
            )
        if organization is None and self._signer.rules.organization is None:
            organization = self._organization_of_api_key()
        problem: Optional[Tuple[str, str]] = None
        notice: Dict[str, Any] = {}
        try:
            notice = self._signer.revoke(which, organization)
        except SigningConfigurationError as error:
            problem = (error.code, str(error))
        if problem is not None:
            raise _invalid(problem[1], problem[0])
        try:
            self.submit_revocation(notice)
            return {**notice, "sent": True}
        except Exception:
            self._reporter.error(
                "Clikgate signing: the revocation notice could not be sent to Clikgate. "
                "Send it again with clikgate.signing.submit_revocation(notice)",
                "signing_revocation_not_sent",
            )
            return {**notice, "sent": False}

    def _organization_of_api_key(self) -> Optional[str]:
        """``organization_id`` of ``GET /v1/server-sdk/config``, or None when it can't be had."""
        try:
            found = self.api().server_config().get("organization_id")
        except Exception:
            return None
        return found if isinstance(found, str) and found != "" else None

    def submit_revocation(self, notice: Mapping[str, Any]) -> None:
        """Sends a revocation notice to Clikgate (``revoke()`` does this itself)."""
        self.api().submit_revocation(dict(notice))

    def close(self) -> None:
        """Stops the outgoing connection. Called by ``clikgate.close()``."""
        _live.discard(self)
        if self._worker is not None:
            self._worker.stop()
