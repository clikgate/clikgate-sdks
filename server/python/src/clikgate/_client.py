"""The ``Clikgate`` (sync) and ``AsyncClikgate`` clients (SPEC section 3)."""

from __future__ import annotations

import atexit
import contextlib
import logging
import os
import random as _random
import re
import threading
import time
import weakref
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from typing import Any, Callable, Dict, Literal, Mapping, Optional, Sequence, TypedDict, Union, cast
from urllib.parse import urlsplit

import httpx

from . import webhooks as _webhooks
from ._carts import AsyncCarts, Carts
from ._click_ids import ClickIds
from ._config import AsyncConfigCache, ConfigCache, LoggerLike
from ._core import AsyncCore, Core, ErrorContext, OnError, PrivateMode, _CoreBase
from ._creator_programme import AsyncCreatorProgramme, CreatorProgramme
from ._customers import AsyncCustomers, AsyncQuestionAnswers, AsyncSegments, Customers, QuestionAnswers, Segments
from ._enums import Provider
from ._errors import ConfigurationError, as_clikgate_error, local_error
from ._flows import (
    AsyncCustomerImports,
    AsyncDiscountCodeLists,
    AsyncFlows,
    AsyncWebsiteMessages,
    CustomerImports,
    DiscountCodeLists,
    Flows,
    WebsiteMessages,
)
from ._goals import AsyncGoals, AsyncSender, Goals, SyncSender, build_goal_wire, check_before_send, send_request
from ._guard import guard_payload
from ._http import ApiRequest, AsyncRequester, Clock, Hidden, Requester, RequestOptions, Settings
from ._identity import CustomerSince
from ._identity import _create as _create_identity_token
from ._installation import Installation, to_installation
from ._installations import AsyncInstallations, Installations
from ._known_customers import AsyncKnownCustomers, KnownCustomers
from ._lookups import AsyncCodes, AsyncInstalls, AsyncPeople, AsyncPrivacy, Codes, Installs, People, Privacy
from ._messages import AsyncMessages, Messages, MessagesOptions
from ._money import MoneyInput
from ._payments import AsyncPayments, Payments
from ._push import AsyncPush, Push
from ._referral_codes import AsyncReferralCodes, ReferralCodes
from ._referrals import AsyncReferrals, Referrals
from ._resources import AsyncClicks, AsyncConversions, AsyncLinks, Clicks, Conversions, Links
from ._types import ServerSdkConfig, WebhookEvent
from ._user_agent import user_agent
from .api import ApiClient, AsyncApiClient

__all__ = ["AsyncClikgate", "Clikgate"]

_KEY = re.compile(r"cg_(live|test)_[A-Za-z0-9_]+")
_PARAM = re.compile(r"[A-Za-z0-9_]{1,32}")
_LOCAL = {"localhost", "127.0.0.1", "::1"}
SendMode = Literal["background", "sync"]


def _key_type(k: str) -> str:
    if k.startswith("cg_sdk_"):
        return "a mobile SDK key (cg_sdk_…)"
    if k.startswith("cg_site_"):
        return "a web script site key (cg_site_…)"
    if k.startswith("cg_cli_"):
        return "a setup command token (cg_cli_…)"
    return "not a Clikgate server API key"


def _invalid(name: str, message: str) -> ConfigurationError:
    return ConfigurationError(message, code="invalid_option", param=name)


def _number(name: str, v: Any, lo: float, hi: float, integer: bool) -> Any:
    ok = isinstance(v, int) if integer else isinstance(v, (int, float))
    if isinstance(v, bool) or not ok or not (lo <= v <= hi) or (not integer and v <= 0):
        raise _invalid(name, f"{name} must be a number from {lo:g} to {hi:g}.")
    return v


@dataclass
class _Resolved:
    api_key: str = field(repr=False)
    mode: Literal["live", "test"]
    base_url: str
    timeout: float
    max_retries: int
    send_mode: SendMode
    private_mode: PrivateMode
    click_id_param: Optional[str]
    batch_size: int
    flush_interval: float
    max_queue_size: int
    logger: LoggerLike
    clock: Clock
    random: Callable[[], float]
    proxy: Union[str, Literal[False], None]


def _resolve(
    api_key: Optional[str],
    base_url: Optional[str],
    timeout: float,
    max_retries: int,
    send_mode: str,
    private_mode: Any,
    click_id_param: Optional[str],
    batch_size: int,
    flush_interval: float,
    max_queue_size: int,
    logger: Optional[LoggerLike],
    clock: Optional[Clock],
    random: Optional[Callable[[], float]],
    proxy: Any,
    unknown: Mapping[str, Any],
) -> _Resolved:
    if unknown:
        name = sorted(unknown)[0]
        raise _invalid(name, f"Unknown option {name!r}. See https://clikgate.com/docs/sdks/python#options.")
    key = api_key if api_key is not None else os.environ.get("CLIKGATE_API_KEY")
    if not key:
        raise ConfigurationError(
            "No API key: pass api_key=… or set CLIKGATE_API_KEY (cg_live_… or cg_test_…).", code="missing_api_key", param="api_key"
        )
    m = _KEY.fullmatch(key) if isinstance(key, str) else None
    if m is None:
        raise ConfigurationError(
            f"The API key is {_key_type(key if isinstance(key, str) else '')}. "
            "Server SDKs need a cg_live_… or cg_test_… API key from Developers \u203a API keys & clients.",
            code="invalid_api_key",
            param="api_key",
        )
    url = (base_url if base_url is not None else os.environ.get("CLIKGATE_BASE_URL") or "https://api.clikgate.com").rstrip("/")
    try:
        parts = urlsplit(url)
        host = parts.hostname or ""
        _ = parts.port
    except ValueError:
        raise _invalid("base_url", "base_url is not a URL.") from None
    if not host or not (parts.scheme == "https" or (parts.scheme == "http" and host in _LOCAL)):
        raise _invalid("base_url", "base_url must use https:// (http:// only for localhost).")
    if send_mode not in ("background", "sync"):
        raise _invalid("send_mode", "send_mode must be 'background' or 'sync'.")
    if private_mode not in ("auto", True, False) or (private_mode in (0, 1) and not isinstance(private_mode, bool)):
        raise _invalid("private_mode", "private_mode must be 'auto', True or False.")
    if click_id_param is not None and (not isinstance(click_id_param, str) or not _PARAM.fullmatch(click_id_param)):
        raise _invalid("click_id_param", "click_id_param must be 1-32 letters, digits or underscores.")
    if proxy is not None and proxy is not False and (not isinstance(proxy, str) or urlsplit(proxy).scheme not in ("http", "https")):
        raise _invalid("proxy", "proxy must be an http:// or https:// URL, or False.")
    return _Resolved(
        api_key=key,
        mode="live" if m.group(1) == "live" else "test",
        base_url=url,
        timeout=float(_number("timeout", timeout, 0.001, 600, integer=False)),
        max_retries=_number("max_retries", max_retries, 0, 10, integer=True),
        send_mode="sync" if send_mode == "sync" else "background",
        private_mode=private_mode,
        click_id_param=click_id_param,
        batch_size=_number("batch_size", batch_size, 1, 500, integer=True),
        flush_interval=float(_number("flush_interval", flush_interval, 0.001, 3600, integer=False)),
        max_queue_size=_number("max_queue_size", max_queue_size, 1, 1_000_000, integer=True),
        logger=logger if logger is not None else logging.getLogger("clikgate"),
        clock=clock if clock is not None else Clock(),
        random=random if random is not None else _random.random,
        proxy=proxy,
    )


def _settings(r: _Resolved) -> Settings:
    return Settings(
        api_key=Hidden(r.api_key),
        base_url=r.base_url,
        timeout=r.timeout,
        max_retries=r.max_retries,
        user_agent=user_agent(),
        clock=r.clock,
        random=r.random,
    )


def _httpx_kwargs(r: _Resolved) -> dict[str, Any]:
    kw: dict[str, Any] = {"follow_redirects": False, "timeout": r.timeout, "trust_env": r.proxy is not False}
    if isinstance(r.proxy, str):
        kw["proxy"] = r.proxy
    return kw


def _hold_signing(options: Any) -> Any:
    if options is None:
        return None
    from .signing import hold_options

    return hold_options(options)


def _httpx_fetch(client: httpx.Client) -> Any:
    from .signing._core.http import httpx_fetch

    return httpx_fetch(client)


class _LazyHttp:
    """An ``httpx.Client`` with the client's settings, made when first needed, and one for each process: after a fork (a
    pre-forking server that made a call before it forked), a connection of the parent is never used by a child, where
    the two would read each other's answers. The client itself has one, and so do the threads of an outgoing connection
    (signing, messages), which close theirs once the last poll has come back (closing it under a waiting poll would
    strand the poll)."""

    def __init__(self, r: _Resolved) -> None:
        self._kwargs = _httpx_kwargs(r)
        #: By process ID. No lock: one that another thread holds during the fork would never be free in the child
        self._clients: Dict[int, httpx.Client] = {}

    def client(self) -> httpx.Client:
        pid = os.getpid()
        return self._clients.get(pid) or self._clients.setdefault(pid, httpx.Client(**self._kwargs))

    # As much of ``httpx.Client`` as a requester uses

    def request(self, *args: Any, **kwargs: Any) -> httpx.Response:
        return self.client().request(*args, **kwargs)

    def stream(self, *args: Any, **kwargs: Any) -> Any:
        return self.client().stream(*args, **kwargs)

    def fetch(
        self,
        url: str,
        method: str,
        headers: Dict[str, str],
        body: Optional[bytes] = None,
        timeout: float = 10.0,
        *,
        max_bytes: Optional[int] = None,
    ) -> Any:
        return _httpx_fetch(self.client())(url, method, headers, body, timeout, max_bytes=max_bytes)

    def close(self) -> None:
        # Only this process's own: the parent still uses its connections
        own = self._clients.get(os.getpid())
        if own is not None:
            with contextlib.suppress(Exception):
                own.close()


def _make_signing(options: Any, r: _Resolved, default_logger: bool, fetch: Any, release: Optional[Callable[[], None]] = None) -> Any:
    """``clikgate.signing``, with this client's API key, base URL, HTTP client, logger and clock."""
    from ._version import VERSION
    from .signing import ClikgateSigning

    clock = r.clock
    return ClikgateSigning(
        options,
        api_key=r.api_key,
        base_url=r.base_url,
        fetch=fetch,
        user_agent=user_agent(),
        logger=r.logger,
        default_logger=default_logger,
        now_ms=lambda: int(clock.now() * 1000),
        sdk=f"clikgate-python/{VERSION}",
        release=release,
    )


def _content_rules(signing: Any) -> Callable[[], Any]:
    """The text rules of message signing, for the content of messages; None when it is off or in automatic mode."""

    def rules() -> Any:
        signer = signing.signer
        return None if signer is None or signer.rules.mode == "automatic" else signer.rules

    return rules


class _Webhooks:
    """Webhook verification using the client's clock (also available as the module ``clikgate.webhooks``)."""

    def __init__(self, clock: Clock) -> None:
        self._clock = clock

    def verify(
        self,
        raw_body: _webhooks.RawBody,
        signature_header: Optional[str],
        secret: str,
        *,
        tolerance: int = 300,
        now: Optional[float] = None,
    ) -> WebhookEvent:
        """See :func:`clikgate.webhooks.verify`.

        Example::

            event = clikgate.webhooks.verify(body, request.headers.get("Clikgate-Signature"), secret)
        """
        return _webhooks.verify(raw_body, signature_header, secret, tolerance=tolerance, now=self._clock.now() if now is None else now)

    def verify_any(
        self,
        raw_body: _webhooks.RawBody,
        signature_header: Optional[str],
        secrets: Sequence[str],
        *,
        tolerance: int = 300,
        now: Optional[float] = None,
    ) -> WebhookEvent:
        """See :func:`clikgate.webhooks.verify_any`.

        Example::

            event = clikgate.webhooks.verify_any(body, header, [new_secret, old_secret])
        """
        return _webhooks.verify_any(raw_body, signature_header, secrets, tolerance=tolerance, now=self._clock.now() if now is None else now)


# One atexit hook for every client (SPEC 9.4)
_clients: weakref.WeakSet[Any] = weakref.WeakSet()
_hook_lock = threading.Lock()
_hook_installed = False
_SHUTDOWN_FLUSH_S = 5.0


def _at_exit() -> None:
    for c in list(_clients):
        with contextlib.suppress(Exception):
            c._at_exit()


def _register(client: Any) -> None:
    global _hook_installed
    with _hook_lock:
        _clients.add(client)
        if not _hook_installed:
            atexit.register(_at_exit)
            _hook_installed = True


def _shown(core: _CoreBase, key: Any, reference: Any) -> dict[str, str]:
    return {"goal": str(key), "reference": core.shown_reference(reference)}


class _PersonIdentifiedBase(TypedDict):
    object: str
    person_id: str
    label_ignored: Optional[str]


class PersonIdentified(_PersonIdentifiedBase, total=False):
    """The answer of ``identify_user``. ``label_ignored``: ``"plan"`` (below Growth the label isn't stored) or
    ``"lower_rank"`` (a label your team set was kept). ``customer_since_ignored``: ``"unverified"`` or
    ``"invalid"``. ``customer_id_warning``: ``looks_like_email``, ``looks_like_phone`` or
    ``looks_like_national_id``: use your own user ID."""

    customer_since_ignored: Optional[str]
    customer_id_warning: Optional[str]


_SINCE = re.compile(r"\d{4}-\d{2}-\d{2}(T.+)?")
_SINCE_MESSAGE = "customer_since must be 'YYYY-MM-DD', an ISO 8601 date-time, a date, a datetime or Unix seconds."


def _since_wire(value: Union[str, date, datetime, int]) -> str:
    """identify_user's customer_since on the wire: ``YYYY-MM-DD`` or an ISO 8601 date-time with offset."""
    if isinstance(value, str):
        if not _SINCE.fullmatch(value):
            raise local_error("invalid_argument", _SINCE_MESSAGE, "customer_since")
        return value
    if isinstance(value, datetime):
        moment = value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)
        return moment.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, bool) or not isinstance(value, int):
        raise local_error("invalid_argument", _SINCE_MESSAGE, "customer_since")
    return datetime.fromtimestamp(value, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def _identify_body(
    click_id: Optional[str],
    app_id: Optional[str],
    installation_id: Optional[str],
    customer_id: Optional[str],
    label: Optional[str],
    customer_since: Union[str, date, datetime, int, None] = None,
    customer_since_replace: Optional[bool] = None,
    installation: Union[str, Installation, None] = None,
) -> Dict[str, Any]:
    if installation_id is None and installation is not None:
        # The raw Clikgate-Installation header or a parsed Installation: ignored (never sent) when missing or invalid
        from_header = to_installation(installation)
        if from_header is not None:
            app_id = app_id if app_id is not None else from_header.app_id
            installation_id = from_header.installation_id
    if app_id is not None and installation_id is None:
        raise local_error("invalid_request", "Send installation_id with app_id.", "installation_id")
    if click_id is None and installation_id is None and customer_id is None:
        raise local_error(
            "invalid_request", "Send click_id, an installation (installation or installation_id), or customer_id.", "click_id"
        )
    body: Dict[str, Any] = {
        "click_id": click_id,
        "app_id": app_id,
        "installation_id": installation_id,
        "customer_id": customer_id,
        "label": label,
    }
    if customer_since is not None:
        if customer_id is None:
            raise local_error("invalid_request", "customer_since needs customer_id.", "customer_since")
        body["customer_since"] = _since_wire(customer_since)
    if customer_since_replace is True:
        body["customer_since_replace"] = True
    return {k: v for k, v in body.items() if v is not None}


class Clikgate:
    """The Clikgate client. Create one and reuse it: it is thread-safe.

    Every option is keyword-only and optional; the API key defaults to ``CLIKGATE_API_KEY``.

    Example::

        from clikgate import Clikgate
        clikgate = Clikgate()                      # reads CLIKGATE_API_KEY
        clikgate.goal("account_opened", click_id=click_id, reference="APP-55231", value=Decimal("2000000"))

    Args:
        api_key: ``cg_live_…`` or ``cg_test_…``. The mode comes from the prefix (``client.mode``).
        base_url: default ``CLIKGATE_BASE_URL``, else ``https://api.clikgate.com``.
        timeout: per-attempt timeout in seconds (default 10).
        max_retries: retries for network errors, timeouts and HTTP 429, 500, 502, 503 and 504 (default 3, at most 10).
        send_mode: ``background`` (default: ``goal()`` queues and batches) or ``sync`` (``goal()`` sends each event at once).
        private_mode: ``"auto"`` (default: follow the organisation's setting), ``True`` (always guard) or ``False``.
        click_id_param: the click-ID query parameter (default: from config, else ``cgid``).
        logger: a :class:`logging.Logger` (default ``logging.getLogger("clikgate")``; warnings use ``extra={"clikgate_code": …}``).
        on_error: called with ``(error, context)`` for failures that can't be raised (background sends, ``goal()``).
        http_client: an ``httpx.Client`` to send with (proxies, mTLS, corporate networks). Default: a built-in one.
        proxy: an ``http(s)://user:pass@host:port`` proxy URL, or ``False`` to ignore ``HTTPS_PROXY``. Default: the environment.
        batch_size: background batch size, 1-500 (default 100).
        flush_interval: background flush interval in seconds (default 1).
        max_queue_size: background queue bound (default 10,000); when full, the oldest event is dropped.
        shutdown_hooks: flush at interpreter exit (``atexit``; default True).
        messages: options of ``clikgate.messages``: ``variable_style``, ``values_timeout``, ``send_timeout``, ``concurrency``.
        clock: advanced (tests): a :class:`Clock` replacing time and sleep.
        random: advanced (tests): the random source for backoff jitter, in [0, 1).
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        *,
        base_url: Optional[str] = None,
        timeout: float = 10.0,
        max_retries: int = 3,
        send_mode: SendMode = "background",
        private_mode: PrivateMode = "auto",
        click_id_param: Optional[str] = None,
        logger: Optional[LoggerLike] = None,
        on_error: Optional[OnError] = None,
        http_client: Optional[httpx.Client] = None,
        proxy: Union[str, Literal[False], None] = None,
        batch_size: int = 100,
        flush_interval: float = 1.0,
        max_queue_size: int = 10_000,
        shutdown_hooks: bool = True,
        identity_secret: Optional[str] = None,
        identity_secrets: Optional[Mapping[str, str]] = None,
        signing: Optional[Mapping[str, Any]] = None,
        messages: Optional[MessagesOptions] = None,
        clock: Optional[Clock] = None,
        random: Optional[Callable[[], float]] = None,
        **unknown: Any,
    ) -> None:
        # The signing option holds keys: out of sight from here on, also in tracebacks
        signing_options = _hold_signing(signing)
        del signing
        r = _resolve(
            api_key,
            base_url,
            timeout,
            max_retries,
            send_mode,
            private_mode,
            click_id_param,
            batch_size,
            flush_interval,
            max_queue_size,
            logger,
            clock,
            random,
            proxy,
            unknown,
        )
        if http_client is not None and not isinstance(http_client, httpx.Client):
            raise _invalid("http_client", "http_client must be an httpx.Client (use AsyncClikgate for httpx.AsyncClient).")
        #: ``live`` or ``test``, from the API key prefix.
        self.mode: Literal["live", "test"] = r.mode
        self._own_http = _LazyHttp(r) if http_client is None else None
        if self._own_http is not None:
            self._own_http.client()  # a wrong proxy is refused now, not at the first call
        sends_with = http_client if http_client is not None else cast(httpx.Client, self._own_http)
        requester = Requester(_settings(r), sends_with)
        config = ConfigCache(requester, r.logger, r.timeout)
        self._core = Core(requester, config, r.logger, r.private_mode, on_error)
        self._send_mode = r.send_mode
        # Held out of sight: no repr, vars() or pickle of the client shows an identity secret
        self._identity_secret = Hidden(identity_secret)
        self._identity_secrets = Hidden(dict(identity_secrets) if identity_secrets is not None else None)
        self._sender = SyncSender(self._core, r.batch_size, r.max_queue_size, r.flush_interval)
        self._closed = False
        #: Goal events.
        self.goals = Goals(self._core)
        #: Conversions (older API).
        self.conversions = Conversions(self._core)
        #: Payments your server has verified: ``confirm``, ``from_paystack``, ``from_flutterwave``, ``from_monnify``, ``from_stripe``.
        self.payments = Payments(self._core)
        #: Links.
        self.links = Links(self._core)
        #: Clicks.
        self.clicks = Clicks(self._core)
        #: Existing customers from before you added Clikgate: ``import_customers`` and ``remove``.
        self.known_customers = KnownCustomers(self._core)
        #: Referrals: referrers (``get_or_create_referrer``, ``find_referrer``), referrals, overrides, steps and imports.
        self.referrals = Referrals(self._core)
        #: Custom referral codes: ``create``, ``list``, ``list_page``, ``get``, ``update``, ``disable``, ``enable``,
        #: ``check``, ``suggest``.
        self.referral_codes = ReferralCodes(self._core)
        #: The creator programme: earnings and creators, decisions, reward delivery, user links and statement adjustments.
        self.creator_programme = CreatorProgramme(self._core)
        #: Privacy requests: ``create_request``, ``get_request``.
        self.privacy = Privacy(self._core)
        #: People: ``get``, ``search``, ``set_label``.
        self.people = People(self._core)
        #: Installs: ``get_by_customer``, ``get_by_installation``.
        self.installs = Installs(self._core)
        #: Offline and referral codes: ``redeem``.
        self.codes = Codes(self._core)
        #: The Customer Trail, by your customer ID: ``get``, ``list``, ``timeline``, ``set_attributes``, ``set_tags``,
        #: ``export``, ``delete``.
        self.customers = Customers(self._core)
        #: Segments and manual groups: ``list``, ``get``, ``create``, ``update``, ``delete``, ``members``,
        #: ``add_members``, ``remove_members``, ``summary``.
        self.segments = Segments(self._core)
        #: Answers to the question blocks of in-app messages: ``list``, ``list_page``, ``lookup``, ``summary``, ``export``.
        self.question_answers = QuestionAnswers(self._core)
        #: Flows: ``list``, ``get``, ``create``, ``update``, ``publish``, ``add_people``, ``results``, ``export`` and more.
        self.flows = Flows(self._core)
        #: Website messages: ``list``, ``get``, ``create``, ``update``, ``publish``, ``results`` and more.
        self.website_messages = WebsiteMessages(self._core)
        #: Discount code lists for flow steps: ``list``, ``get``, ``create``, ``update``, ``delete``, ``add_codes``.
        self.discount_code_lists = DiscountCodeLists(self._core)
        #: Your existing customers and their past payments: ``import_rows``, ``list``, ``get``.
        self.customer_imports = CustomerImports(self._core)
        #: Uninstalls reported by your server: ``report_uninstalled``, ``report_still_installed``,
        #: ``report_no_push_token``, ``report_push_results``, ``get_check_request``, and the helpers
        #: ``push_result_from_apns``, ``push_result_from_fcm``.
        self.installations = Installations(self._core)
        #: Cart events from your server: ``report_events``.
        self.carts = Carts(self._core)
        #: Push sent by Clikgate: ``get_sending_status``, ``update_sending``, ``set_apns_credentials``,
        #: ``set_fcm_credentials``, ``list_credentials``, ``delete_credentials``, ``test_credentials``.
        self.push = Push(self._core)
        explicit = r.click_id_param
        #: Click-ID helpers using this client's ``click_id_param`` (or the organisation's, from config).
        self.click_ids = ClickIds(lambda: explicit or (config.peek() or {}).get("click_id_param") or "cgid")
        #: Every API-key operation, generated from openapi.json ("advanced").
        self.api = ApiClient(requester)
        #: Webhook verification (also available without a client: ``from clikgate import webhooks``).
        #: Message signing: on when the signing keys are set (``CLIKGATE_SIGNING_KEY``, … or ``signing=``). Its
        #: outgoing connection (a long poll on a background thread) uses your ``http_client`` when you pass one, else
        #: an ``httpx.Client`` of its own with the same settings, closed when the connection stops.
        if http_client is not None:
            self.signing = _make_signing(signing_options, r, logger is None, _httpx_fetch(http_client))
        else:
            signing_http = _LazyHttp(r)
            self.signing = _make_signing(signing_options, r, logger is None, signing_http.fetch, signing_http.close)
        messages_http = None if http_client is not None else _LazyHttp(r)
        #: Messages your own server sends for a flow: ``set_variables``, ``on_values``, ``on_contact``, ``on_send``,
        #: ``connect``, ``handler``, ``fill``, ``opt_out``, ``opt_in``, ``get_opt_outs``, ``report_delivery`` and more.
        self.messages = Messages(
            messages,
            self._core,
            livemode=r.mode == "live",
            rules=_content_rules(self.signing),
            connection_requester=Requester(_settings(r), sends_with if messages_http is None else cast(httpx.Client, messages_http)),
            release=(lambda: None) if messages_http is None else messages_http.close,
        )
        self.webhooks = _Webhooks(r.clock)
        if shutdown_hooks:
            _register(self)

    def goal(
        self,
        key: str,
        *,
        reference: str,
        click_id: Optional[str] = None,
        code: Optional[str] = None,
        value: Optional[MoneyInput] = None,
        currency: Optional[str] = None,
        is_first: Optional[bool] = None,
        occurred_at: Union[datetime, str, None] = None,
        metadata: Optional[Mapping[str, Any]] = None,
        consent: Optional[Mapping[str, Any]] = None,
        extra: Optional[Mapping[str, Any]] = None,
        provider: Union[Provider, str, None] = None,
        label: Optional[str] = None,
        kept_by: Optional[str] = None,
        browser_engine: Optional[str] = None,
        platform: Optional[str] = None,
        hashed_email: Optional[str] = None,
        hashed_phone_e164: Optional[str] = None,
        hashed_phone_digits: Optional[str] = None,
    ) -> None:
        """Record a goal without waiting. **Never raises**: failures go to ``logger`` and ``on_error``.

        In background mode the event is queued and sent in batches from a daemon thread; call
        ``clikgate.flush()`` before a short-lived process (a serverless function, a CLI command) exits.

        ``hashed_email``, ``hashed_phone_e164`` and ``hashed_phone_digits`` are your own SHA-256 hashes for
        ad network matching, used when the business has turned on matching by hashed email or phone for a destination:
        make them with :func:`clikgate.hash_for_ads` (``**hash_for_ads(email=..., phone=...)``). In private mode, hash
        on your own server: Clikgate never hashes for you there.

        Example::

            clikgate.goal("account_opened", click_id=application.click_id, reference="APP-55231", value=Decimal("2000000"), currency="NGN")
        """
        core = self._core
        try:
            if self._closed:
                core.report(
                    local_error("client_closed", "This Clikgate client is closed."),
                    ErrorContext("goal", [_shown(core, key, reference)], True),
                )
                return
            try:
                wire = build_goal_wire(
                    key,
                    reference,
                    click_id,
                    code,
                    value,
                    currency,
                    is_first,
                    occurred_at,
                    metadata,
                    consent,
                    extra,
                    provider,
                    label,
                    kept_by=kept_by,
                    browser_engine=browser_engine,
                    platform=platform,
                    hashed_email=hashed_email,
                    hashed_phone_e164=hashed_phone_e164,
                    hashed_phone_digits=hashed_phone_digits,
                )
            except Exception as err:
                core.report(as_clikgate_error(err), ErrorContext("goal", [_shown(core, key, reference)], True))
                return
            if self._send_mode == "background":
                self._sender.enqueue(wire)
                return

            def job() -> None:
                try:
                    check_before_send(core, core.guard_state(), wire)
                    _s, data, _h = core.requester.request(send_request(wire, None))
                    core.note_refused_goal(key, data.get("reason") if isinstance(data, dict) else None)
                except Exception as err:
                    error = as_clikgate_error(err)
                    core.note_refused_goal(key, error.code)
                    core.report(error, ErrorContext("goal", [_shown(core, key, reference)], True))

            self._sender.post(job)
        except Exception:  # goal() never raises, whatever happens
            pass

    def create_identity_token(
        self,
        customer_id: str,
        *,
        app_id: Optional[str] = None,
        issued_at: Optional[int] = None,
        customer_since: Optional[CustomerSince] = None,
    ) -> str:
        """Create an identity token for the signed-in user (path A of
        https://clikgate.com/docs/identify-users). Uses ``identity_secret`` / ``identity_secrets`` from the options,
        else ``CLIKGATE_IDENTITY_SECRET`` / ``CLIKGATE_IDENTITY_SECRETS``. No network call (also on
        :class:`AsyncClikgate`, where it is a plain method). See :func:`clikgate.create_identity_token`.

        Example::

            return {"user": user, "clikgate_identity_token": clikgate.create_identity_token(str(user.id))}
        """
        return _create_identity_token(
            customer_id,
            app_id=app_id,
            secret=None,
            issued_at=issued_at,
            customer_since=customer_since,
            own_secret=self._identity_secret.reveal(),
            own_secrets=self._identity_secrets.reveal(),
        )

    def identify_user(
        self,
        *,
        click_id: Optional[str] = None,
        installation: Union[str, Installation, None] = None,
        app_id: Optional[str] = None,
        installation_id: Optional[str] = None,
        customer_id: Optional[str] = None,
        label: Optional[str] = None,
        customer_since: Union[str, date, datetime, int, None] = None,
        customer_since_replace: Optional[bool] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> PersonIdentified:
        """Tell Clikgate who a person is (``POST /v1/people/identify``): a click, an app installation (``installation``,
        or ``installation_id`` with an optional ``app_id``) or your ``customer_id``, at least one. With a click or
        installation, ``customer_id`` links it to that customer. ``label`` is what your team sees instead of the click
        ID (1-80 characters, ``""`` clears it; Growth and up). Always verified (your server), so it also satisfies a referral program's
        ``require_identity_token``. In private mode ``customer_id`` is refused locally and ``label`` needs "Allow
        labels in private mode". ``customer_since`` is when they became your customer (``"YYYY-MM-DD"``,
        an ISO 8601 date-time, a ``date``, ``datetime`` or Unix seconds; needs ``customer_id``), so existing customers
        are never counted as referrals or new customers; Clikgate keeps the earliest date unless
        ``customer_since_replace=True``. Refused in private mode.

        Path B of https://clikgate.com/docs/identify-users (no identity secret or token): the app sends the
        ``Clikgate-Installation`` header (from the mobile SDK) to your server. After your own sign-in check succeeds,
        and at every signed-in app open, pass the header (or the parsed ``Installation`` from the framework helpers:
        ``request.clikgate_installation``, ``g.clikgate_installation``, ``Depends(installation)``) as ``installation`` with
        your signed-in user's ID as
        ``customer_id`` (never a customer ID read from the request). A missing or invalid header is ignored: skip the
        call. ``installation_id`` given explicitly wins over the header. ``app_id`` is optional: Clikgate finds the
        app; if the installation ID is in several of your apps, the API answers ``409 installation_in_several_apps``
        (a ``ConflictError``, param ``app_id``): send ``app_id`` too. Clikgate accepts installations active in the
        last 7 days.

        Example::

            clikgate.identify_user(click_id=order.click_id, customer_id="user_42", label="Ada (VIP)")
            # after your sign-in check: the header from the app, your user's ID
            header = request.headers.get("Clikgate-Installation")
            clikgate.identify_user(installation=header, customer_id=str(user.id))
            # or the parsed installation from the Django middleware
            clikgate.identify_user(installation=request.clikgate_installation, customer_id=str(user.id))
        """
        body = _identify_body(click_id, app_id, installation_id, customer_id, label, customer_since, customer_since_replace, installation)
        if self._core.guard_state().guard:
            guard_payload("identify", body)
        _s, data, _h = self._core.requester.request(ApiRequest("POST", "/v1/people/identify", body=body).with_options(request_options))
        return data  # type: ignore[no-any-return]

    def config(self) -> Optional[ServerSdkConfig]:
        """The organisation's server SDK config (private mode, click-ID parameter, goals), cached for 10 minutes.
        ``None`` when it can't be loaded.

        Example::

            config = clikgate.config()
            if config and config["private_mode"]:
                print("private mode is on")
        """
        return self._core.config.get()

    def flush(self, timeout: float = 10.0) -> bool:
        """Send everything queued (and wait for sends in flight). Returns True when done within ``timeout`` seconds.
        Never raises.

        Example::

            def handler(event, context):        # AWS Lambda
                clikgate.goal("order_paid", reference=event["order_id"], value=event["amount"])
                clikgate.flush()
        """
        try:
            return self._sender.flush(timeout)
        except Exception:
            return False

    def close(self, timeout: float = 10.0) -> bool:
        """Flush, wait for the messages your server is sending, then stop the sender thread and release connections.
        Later ``goal()`` calls go to ``on_error`` (``client_closed``). Returns whether it was all done within
        ``timeout`` seconds.

        Example::

            clikgate.close()
        """
        if self._closed:
            return self.flush(timeout)
        self._closed = True
        _clients.discard(self)
        until = time.monotonic() + timeout
        self.messages._stop()
        flushed = self.flush(timeout)
        done = self.messages._drain(until - time.monotonic()) and flushed
        self._sender.stop()
        self.signing.close()
        if self._own_http is not None and done:
            self._own_http.close()
        return done

    def __enter__(self) -> Clikgate:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def _at_exit(self) -> None:
        until = time.monotonic() + _SHUTDOWN_FLUSH_S
        self.messages._stop()
        if self._sender.busy:
            self.flush(_SHUTDOWN_FLUSH_S)
        if self.messages._busy:
            self.messages._drain(until - time.monotonic())


class AsyncClikgate:
    """The asyncio client, with the same options as :class:`Clikgate` (``http_client`` is an ``httpx.AsyncClient``).

    ``goal()`` is a plain (non-async) method that never raises; it must be called while an event loop runs.
    In background mode a task on the running loop batches the events; ``await clikgate.close()`` on shutdown
    (the FastAPI/Starlette lifespan, for example) so nothing queued is lost.

    Example::

        from clikgate import AsyncClikgate
        clikgate = AsyncClikgate()
        event = await clikgate.goals.send("account_opened", click_id=click_id, reference="APP-55231", value="2000000")
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        *,
        base_url: Optional[str] = None,
        timeout: float = 10.0,
        max_retries: int = 3,
        send_mode: SendMode = "background",
        private_mode: PrivateMode = "auto",
        click_id_param: Optional[str] = None,
        logger: Optional[LoggerLike] = None,
        on_error: Optional[OnError] = None,
        http_client: Optional[httpx.AsyncClient] = None,
        proxy: Union[str, Literal[False], None] = None,
        batch_size: int = 100,
        flush_interval: float = 1.0,
        max_queue_size: int = 10_000,
        shutdown_hooks: bool = True,
        identity_secret: Optional[str] = None,
        identity_secrets: Optional[Mapping[str, str]] = None,
        signing: Optional[Mapping[str, Any]] = None,
        messages: Optional[MessagesOptions] = None,
        clock: Optional[Clock] = None,
        random: Optional[Callable[[], float]] = None,
        **unknown: Any,
    ) -> None:
        # The signing option holds keys: out of sight from here on, also in tracebacks
        signing_options = _hold_signing(signing)
        del signing
        r = _resolve(
            api_key,
            base_url,
            timeout,
            max_retries,
            send_mode,
            private_mode,
            click_id_param,
            batch_size,
            flush_interval,
            max_queue_size,
            logger,
            clock,
            random,
            proxy,
            unknown,
        )
        if http_client is not None and not isinstance(http_client, httpx.AsyncClient):
            raise _invalid("http_client", "http_client must be an httpx.AsyncClient (use Clikgate for httpx.Client).")
        #: ``live`` or ``test``, from the API key prefix.
        self.mode: Literal["live", "test"] = r.mode
        self._owns_http = http_client is None
        self._http = http_client if http_client is not None else httpx.AsyncClient(**_httpx_kwargs(r))
        requester = AsyncRequester(_settings(r), self._http)
        config = AsyncConfigCache(requester, r.logger, r.timeout)
        self._core = AsyncCore(requester, config, r.logger, r.private_mode, on_error)
        self._send_mode = r.send_mode
        # Held out of sight: no repr, vars() or pickle of the client shows an identity secret
        self._identity_secret = Hidden(identity_secret)
        self._identity_secrets = Hidden(dict(identity_secrets) if identity_secrets is not None else None)
        self._sender = AsyncSender(self._core, r.batch_size, r.max_queue_size, r.flush_interval)
        self._closed = False
        self.goals = AsyncGoals(self._core)
        self.conversions = AsyncConversions(self._core)
        self.payments = AsyncPayments(self._core)
        self.links = AsyncLinks(self._core)
        self.clicks = AsyncClicks(self._core)
        #: Existing customers from before you added Clikgate: ``import_customers`` and ``remove``.
        self.known_customers = AsyncKnownCustomers(self._core)
        #: Referrals (async). See :class:`Clikgate`.
        self.referrals = AsyncReferrals(self._core)
        #: Custom referral codes (async). See :class:`Clikgate`.
        self.referral_codes = AsyncReferralCodes(self._core)
        #: The creator programme (async). See :class:`Clikgate`.
        self.creator_programme = AsyncCreatorProgramme(self._core)
        self.privacy = AsyncPrivacy(self._core)
        self.people = AsyncPeople(self._core)
        self.installs = AsyncInstalls(self._core)
        self.codes = AsyncCodes(self._core)
        self.customers = AsyncCustomers(self._core)
        self.segments = AsyncSegments(self._core)
        self.question_answers = AsyncQuestionAnswers(self._core)
        self.flows = AsyncFlows(self._core)
        self.website_messages = AsyncWebsiteMessages(self._core)
        self.discount_code_lists = AsyncDiscountCodeLists(self._core)
        self.customer_imports = AsyncCustomerImports(self._core)
        self.installations = AsyncInstallations(self._core)
        self.carts = AsyncCarts(self._core)
        self.push = AsyncPush(self._core)
        explicit = r.click_id_param
        self.click_ids = ClickIds(lambda: explicit or (config.peek() or {}).get("click_id_param") or "cgid")
        self.api = AsyncApiClient(requester)
        #: Message signing: on when the signing keys are set. Its outgoing connection runs on a thread with its
        #: own ``httpx.Client``, made with the same proxy settings.
        self._signing_http = _LazyHttp(r)
        self.signing = _make_signing(signing_options, r, logger is None, self._signing_http.fetch, self._signing_http.close)
        #: Messages your own server sends for a flow (async). See :class:`Clikgate`.
        self.messages = AsyncMessages(messages, self._core, livemode=r.mode == "live", rules=_content_rules(self.signing))
        self.webhooks = _Webhooks(r.clock)
        if shutdown_hooks:
            _register(self)

    def goal(
        self,
        key: str,
        *,
        reference: str,
        click_id: Optional[str] = None,
        code: Optional[str] = None,
        value: Optional[MoneyInput] = None,
        currency: Optional[str] = None,
        is_first: Optional[bool] = None,
        occurred_at: Union[datetime, str, None] = None,
        metadata: Optional[Mapping[str, Any]] = None,
        consent: Optional[Mapping[str, Any]] = None,
        extra: Optional[Mapping[str, Any]] = None,
        provider: Union[Provider, str, None] = None,
        label: Optional[str] = None,
        kept_by: Optional[str] = None,
        browser_engine: Optional[str] = None,
        platform: Optional[str] = None,
        hashed_email: Optional[str] = None,
        hashed_phone_e164: Optional[str] = None,
        hashed_phone_digits: Optional[str] = None,
    ) -> None:
        """Record a goal without waiting (call it from async code). **Never raises.**

        Example::

            clikgate.goal("account_opened", click_id=click_id, reference="APP-55231", value="2000000")
        """
        core = self._core
        try:
            if self._closed:
                core.report(
                    local_error("client_closed", "This Clikgate client is closed."),
                    ErrorContext("goal", [_shown(core, key, reference)], True),
                )
                return
            try:
                wire = build_goal_wire(
                    key,
                    reference,
                    click_id,
                    code,
                    value,
                    currency,
                    is_first,
                    occurred_at,
                    metadata,
                    consent,
                    extra,
                    provider,
                    label,
                    kept_by=kept_by,
                    browser_engine=browser_engine,
                    platform=platform,
                    hashed_email=hashed_email,
                    hashed_phone_e164=hashed_phone_e164,
                    hashed_phone_digits=hashed_phone_digits,
                )
            except Exception as err:
                core.report(as_clikgate_error(err), ErrorContext("goal", [_shown(core, key, reference)], True))
                return
            try:
                if self._send_mode == "background":
                    self._sender.enqueue(wire)
                    return

                async def job() -> None:
                    try:
                        check_before_send(core, await core.guard_state(), wire)
                        _s, data, _h = await core.requester.request(send_request(wire, None))
                        core.note_refused_goal(key, data.get("reason") if isinstance(data, dict) else None)
                    except Exception as err:
                        error = as_clikgate_error(err)
                        core.note_refused_goal(key, error.code)
                        core.report(error, ErrorContext("goal", [_shown(core, key, reference)], True))

                self._sender.post(job)
            except RuntimeError:
                core.report(
                    local_error("no_running_loop", "AsyncClikgate.goal() needs a running event loop; use Clikgate in sync code."),
                    ErrorContext("goal", [_shown(core, key, reference)], True),
                )
        except Exception:
            pass

    def create_identity_token(
        self,
        customer_id: str,
        *,
        app_id: Optional[str] = None,
        issued_at: Optional[int] = None,
        customer_since: Optional[CustomerSince] = None,
    ) -> str:
        """Create an identity token for the signed-in user (path A of
        https://clikgate.com/docs/identify-users). Uses ``identity_secret`` / ``identity_secrets`` from the options,
        else ``CLIKGATE_IDENTITY_SECRET`` / ``CLIKGATE_IDENTITY_SECRETS``. No network call (also on
        :class:`AsyncClikgate`, where it is a plain method). See :func:`clikgate.create_identity_token`.

        Example::

            return {"user": user, "clikgate_identity_token": clikgate.create_identity_token(str(user.id))}
        """
        return _create_identity_token(
            customer_id,
            app_id=app_id,
            secret=None,
            issued_at=issued_at,
            customer_since=customer_since,
            own_secret=self._identity_secret.reveal(),
            own_secrets=self._identity_secrets.reveal(),
        )

    async def identify_user(
        self,
        *,
        click_id: Optional[str] = None,
        installation: Union[str, Installation, None] = None,
        app_id: Optional[str] = None,
        installation_id: Optional[str] = None,
        customer_id: Optional[str] = None,
        label: Optional[str] = None,
        customer_since: Union[str, date, datetime, int, None] = None,
        customer_since_replace: Optional[bool] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> PersonIdentified:
        """Tell Clikgate who a person is (``POST /v1/people/identify``): a click, an app installation (``installation``,
        or ``installation_id`` with an optional ``app_id``) or your ``customer_id``, at least one. With a click or
        installation, ``customer_id`` links it to that customer. ``label`` is what your team sees instead of the click
        ID (1-80 characters, ``""`` clears it; Growth and up). Always verified (your server), so it also satisfies a referral program's
        ``require_identity_token``. In private mode ``customer_id`` is refused locally and ``label`` needs "Allow
        labels in private mode". ``customer_since`` is when they became your customer (``"YYYY-MM-DD"``,
        an ISO 8601 date-time, a ``date``, ``datetime`` or Unix seconds; needs ``customer_id``), so existing customers
        are never counted as referrals or new customers; Clikgate keeps the earliest date unless
        ``customer_since_replace=True``. Refused in private mode.

        Path B of https://clikgate.com/docs/identify-users (no identity secret or token): the app sends the
        ``Clikgate-Installation`` header (from the mobile SDK) to your server. After your own sign-in check succeeds,
        and at every signed-in app open, pass the header (or the parsed ``Installation`` from the framework helpers:
        ``request.clikgate_installation``, ``g.clikgate_installation``, ``Depends(installation)``) as ``installation`` with
        your signed-in user's ID as
        ``customer_id`` (never a customer ID read from the request). A missing or invalid header is ignored: skip the
        call. ``installation_id`` given explicitly wins over the header. ``app_id`` is optional: Clikgate finds the
        app; if the installation ID is in several of your apps, the API answers ``409 installation_in_several_apps``
        (a ``ConflictError``, param ``app_id``): send ``app_id`` too. Clikgate accepts installations active in the
        last 7 days.

        Example::

            await clikgate.identify_user(click_id=order.click_id, customer_id="user_42", label="Ada (VIP)")
            # after your sign-in check: the header from the app, your user's ID
            header = request.headers.get("Clikgate-Installation")
            await clikgate.identify_user(installation=header, customer_id=str(user.id))
        """
        body = _identify_body(click_id, app_id, installation_id, customer_id, label, customer_since, customer_since_replace, installation)
        if (await self._core.guard_state()).guard:
            guard_payload("identify", body)
        _s, data, _h = await self._core.requester.request(
            ApiRequest("POST", "/v1/people/identify", body=body).with_options(request_options)
        )
        return data  # type: ignore[no-any-return]

    async def config(self) -> Optional[ServerSdkConfig]:
        """The organisation's server SDK config, cached for 10 minutes (``None`` when unavailable).

        Example::

            config = await clikgate.config()
        """
        return await self._core.config.get()

    async def flush(self, timeout: float = 10.0) -> bool:
        """Send everything queued (and wait for sends in flight). Never raises.

        Example::

            await clikgate.flush()
        """
        try:
            return await self._sender.flush(timeout)
        except Exception:
            return False

    async def close(self, timeout: float = 10.0) -> bool:
        """Flush, wait for the messages your server is sending, stop the sender task and release connections.

        Example::

            await clikgate.close()
        """
        if self._closed:
            return await self.flush(timeout)
        self._closed = True
        _clients.discard(self)
        until = time.monotonic() + timeout
        self.messages._stop()
        flushed = await self.flush(timeout)
        done = await self.messages._drain(until - time.monotonic()) and flushed
        self._sender.stop()
        self.signing.close()
        if self._owns_http and done:
            with contextlib.suppress(Exception):
                await self._http.aclose()
        return done

    async def __aenter__(self) -> AsyncClikgate:
        return self

    async def __aexit__(self, *_exc: object) -> None:
        await self.close()

    def _at_exit(self) -> None:
        if self._sender.busy:
            self._core.logger.error(
                f"AsyncClikgate exited with {len(self._sender.logic)} queued goal event(s) not sent: "
                "await clikgate.close() before the event loop stops."
            )
        if self.messages._busy:
            self._core.logger.error(
                "AsyncClikgate exited while messages were being sent: await clikgate.close() before the event loop stops."
            )
