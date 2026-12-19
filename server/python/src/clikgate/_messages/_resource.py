"""``clikgate.messages``: messages your own server sends for a flow. The SDK takes a send request in, fills your variables
here, finds the contact here, calls your send function and answers with a fixed word. An address, a phone number, a name or
a filled value never goes to Clikgate."""

from __future__ import annotations

import asyncio
import contextlib
import math
import os
import re
import secrets
import threading
import time
import weakref
from typing import Any, Callable, Dict, List, Literal, Mapping, Optional, Sequence, Set, Tuple, TypeVar, Union, cast, overload

from clikgate._config import LoggerLike
from clikgate._core import AsyncCore, Core
from clikgate._errors import ClikgateError, ConfigurationError, InvalidRequestError, local_error
from clikgate._http import ApiRequest, AsyncRequester, Clock, Requester, RequestOptions, encode_path_segment, require_id
from clikgate._installations import TimeLike, at_index, defined, wire_time
from clikgate._version import VERSION

from ._calls import Caller, Hung, call_async, check_function, keep
from ._connection import AsyncMessagesConnection, MessagesConnection
from ._fill import STYLES, VARIABLE_NAME, is_style
from ._fill import fill as fill_content
from ._handle import Call, Handled, RequestHandler, Run, Steps, log, shown_id
from ._outcomes import SendOutcome, as_outcome, wire_outcome
from ._route import AsyncMessagesHandler, MessagesHandler, RouteAnswer, answer_json, empty, refuse
from ._types import (
    CHANNELS,
    ContactRequest,
    DeliveryReport,
    EmailMessage,
    FillFormat,
    FillVariable,
    MessageChannel,
    MessagesOptions,
    MessageVariable,
    OptOutItem,
    OptOutStatus,
    PushMessage,
    ReportResult,
    SendRequestState,
    SendServer,
    SmsMessage,
    StartedRequest,
    ValuesRequest,
    VariableStyle,
)

_MAX_VARIABLES = 200
_MAX_ITEMS = 500
_MAX_LINK_RULES = 200
_MAX_NAME = 41
_MAX_DESCRIPTION = 120
#: Clikgate waits 10 seconds for the webhook route: an answer that took longer than this is also sent through the API
_LATE_ANSWER = 8.0
_OPTION_NAMES = ("variable_style", "values_timeout", "send_timeout", "concurrency")
_CODE = re.compile("[a-z0-9_]{1,60}")
_ATTEMPT_ID = re.compile("[0-9a-f]{32}")

_ValuesFn = TypeVar("_ValuesFn", bound=Callable[[ValuesRequest], object])
_ContactFn = TypeVar("_ContactFn", bound=Callable[[ContactRequest], object])
_EmailFn = TypeVar("_EmailFn", bound=Callable[[EmailMessage], object])
_SmsFn = TypeVar("_SmsFn", bound=Callable[[SmsMessage], object])
_PushFn = TypeVar("_PushFn", bound=Callable[[PushMessage], object])


def _invalid(message: str) -> ConfigurationError:
    return ConfigurationError(message, code="invalid_option", param="messages")


def _number(options: Mapping[str, Any], name: str, default: float, most: float) -> float:
    value = options.get(name)
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, (int, float)) or math.isnan(value) or not 0 < value <= most:
        raise _invalid(f"messages.{name} must be more than 0 and at most {most:g} seconds.")
    return float(value)


def _concurrency(options: Mapping[str, Any]) -> int:
    value = options.get("concurrency")
    if value is None:
        return 5
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 20:
        raise _invalid("messages.concurrency must be a whole number from 1 to 20.")
    return value


def _code(value: Any) -> str:
    return value if isinstance(value, str) and _CODE.fullmatch(value) else "refused"


def _require_channel(channel: Any) -> str:
    if not isinstance(channel, str) or channel not in CHANNELS:
        raise local_error("invalid_channel", "The channel must be 'email', 'sms' or 'push'.", "channel")
    return channel


def _patterns(items: Sequence[Mapping[str, Any]]) -> List[str]:
    """Domains of the signing settings as they are written there, the first 200."""
    return [f"*.{item['host']}" if item["subdomains"] else str(item["host"]) for item in items[:_MAX_LINK_RULES]]


def _items(given: Any, param: str) -> List[Any]:
    if isinstance(given, (str, bytes, Mapping)) or not isinstance(given, Sequence) or not given:
        raise local_error("batch_empty", "Send at least one item.", param)
    if len(given) > _MAX_ITEMS:
        raise local_error("batch_too_large", f"Send at most {_MAX_ITEMS} items at a time.", param)
    return list(given)


def _opt_out_wire(item: Any, now: float) -> Dict[str, Any]:
    """One choice as it is sent. It always says when it was made: a retry that arrives late must not undo a newer one."""
    given: Mapping[str, Any] = item if isinstance(item, Mapping) else {}
    opted_out = given.get("opted_out")
    opted_out = True if opted_out is None else opted_out
    if not isinstance(opted_out, bool):
        raise local_error("invalid_argument", "opted_out must be True or False.", "opted_out")
    return {
        "customer_id": require_id(given.get("customer_id"), "customer_id"),
        "channel": _require_channel(given.get("channel")),
        "opted_out": opted_out,
        "at": wire_time(given.get("at"), now, "at"),
    }


def _report_wire(item: Any) -> Dict[str, Any]:
    given: Mapping[str, Any] = item if isinstance(item, Mapping) else {}
    out: Dict[str, Any] = {"id": require_id(given.get("id")), "status": require_id(given.get("status"), "status")}
    if given.get("at") is not None:
        out["at"] = wire_time(given["at"], 0, "at")
    return out


def _read_attempt_id(value: Any) -> Optional[str]:
    """The ``attempt_id`` an application gives, or None."""
    if value is None or (isinstance(value, str) and _ATTEMPT_ID.fullmatch(value)):
        return value
    raise local_error("invalid_argument", "attempt_id must be 32 lower-case hex digits.", "attempt_id")


class _MessagesBase:
    """What the sync and the async form share: your functions, your variables, and every body that is sent."""

    _async = False

    def __init__(self, options: Any, *, livemode: bool, clock: Clock, logger: LoggerLike, rules: Callable[[], Any]) -> None:
        given: Any = {} if options is None else options
        if not isinstance(given, Mapping):
            raise _invalid("messages must be a dict of options.")
        for name in given:
            if name not in _OPTION_NAMES:
                raise _invalid(f"Unknown messages option {name!r}. Known: {', '.join(_OPTION_NAMES)}.")
        style = given.get("variable_style")
        style = "{{ }}" if style is None else style
        if not is_style(style):
            raise _invalid(f"messages.variable_style must be {', '.join(repr(item) for item in STYLES)}.")
        self._style: str = style
        self._concurrency = _concurrency(given)
        self._clock = clock
        self._logger = logger
        self._rules = rules
        self._handler = RequestHandler(
            livemode=livemode,
            clock=clock,
            logger=logger,
            values_timeout=_number(given, "values_timeout", 2.0, 30.0),
            send_timeout=_number(given, "send_timeout", 60.0, 600.0),
            rules=rules,
        )
        self._variables: List[Dict[str, str]] = []
        self._worker_id: Optional[str] = None
        self._closed = False
        self._connection: Any = None
        #: Functions that were too slow and still run
        self._hung = Hung()

    def __repr__(self) -> str:
        names = [item["name"] for item in self._variables]
        return f"{type(self).__name__}(connected={self._connected}, channels={self._channels()!r}, variables={names!r})"

    @property
    def _connected(self) -> bool:
        return self._connection is not None and not self._closed

    # YOUR FUNCTIONS

    def set_variables(self, variables: Sequence[MessageVariable]) -> None:
        """The variables this server fills, so your team can use them in messages: names and what they are, never a
        value. ``connect()`` tells Clikgate; with the webhook route alone, call ``declare()`` once per deployment.

        Example::

            clikgate.messages.set_variables([{"name": "first_name", "description": "The customer's first name"}])
        """
        if isinstance(variables, (str, bytes, Mapping)) or not isinstance(variables, Sequence) or len(variables) > _MAX_VARIABLES:
            raise local_error("invalid_argument", f"Give a list of at most {_MAX_VARIABLES} variables.", "variables")
        read: List[Dict[str, str]] = []
        for item in variables:
            name = item.get("name") if isinstance(item, Mapping) else None
            about = item.get("description") if isinstance(item, Mapping) else None
            if not isinstance(name, str) or not name or not (about is None or isinstance(about, str)):
                raise local_error("invalid_argument", "Each variable needs a name; its description is a text.", "variables")
            # Nothing but the two: a value next to them must never leave this server
            read.append({"name": name[:_MAX_NAME], **({"description": about[:_MAX_DESCRIPTION]} if about else {})})
        self._variables = read
        self._changed()

    def on_values(self, fn: _ValuesFn) -> _ValuesFn:
        """Gives the values of the variables a message needs, by name (a dict). It may take 2 seconds
        (``values_timeout``). A name that is missing takes the fallback your team wrote; without one, the message isn't
        sent. Use it as a decorator, or give it a function.

        Example::

            @clikgate.messages.on_values
            def values(request):
                user = User.objects.get(pk=request.customer_id)
                return {"first_name": user.first_name, "unsubscribe_url": stop_link(user)}
        """
        check_function(fn, self._async)
        self._handler.values = fn
        return fn

    def on_contact(self, fn: _ContactFn) -> _ContactFn:
        """Finds where the message goes: what it returns is ``message.contact`` in your send function. Optional: your
        send function can look it up itself with ``message.customer_id``.

        Example::

            @clikgate.messages.on_contact
            def contact(request):
                user = User.objects.get(pk=request.customer_id)
                return user.email if request.channel == "email" else user.phone
        """
        check_function(fn, self._async)
        self._handler.contact = fn
        return fn

    @overload
    def on_send(self, channel: Literal["email"]) -> Callable[[_EmailFn], _EmailFn]: ...
    @overload
    def on_send(self, channel: Literal["email"], fn: _EmailFn) -> _EmailFn: ...
    @overload
    def on_send(self, channel: Literal["sms"]) -> Callable[[_SmsFn], _SmsFn]: ...
    @overload
    def on_send(self, channel: Literal["sms"], fn: _SmsFn) -> _SmsFn: ...
    @overload
    def on_send(self, channel: Literal["push"]) -> Callable[[_PushFn], _PushFn]: ...
    @overload
    def on_send(self, channel: Literal["push"], fn: _PushFn) -> _PushFn: ...

    def on_send(self, channel: str, fn: Any = None) -> Any:
        """Your send function for a channel: it sends one message through your provider, and returns an ``outcome``, or
        nothing for ``accepted``. Return ``outcome.retry(…)`` only when it is certain that nothing was sent. Returning
        False or raising means ``failed``.

        Example::

            @clikgate.messages.on_send("sms")
            def send_sms(message):
                sms.send(message.contact, message.sms.text)
        """
        _require_channel(channel)

        def register(given: Any) -> Any:
            check_function(given, self._async)
            is_new = channel not in self._handler.senders
            self._handler.senders[channel] = given
            if is_new:
                self._changed()
            return given

        return register if fn is None else register(fn)

    def _changed(self) -> None:
        if self._connection is not None:
            self._connection.changed()

    def _channels(self) -> List[str]:
        return [channel for channel in CHANNELS if channel in self._handler.senders]

    def _check_connect(self) -> None:
        if self._closed:
            raise local_error("client_closed", "This Clikgate client is closed.")
        if not self._handler.senders:
            raise ConfigurationError(
                "Nothing to send with: set a send function first, with clikgate.messages.on_send('email').",
                code="messages_no_sender",
                param="messages",
            )

    # WHAT IS SENT TO CLIKGATE

    def _declare_request(self, worker_id: Optional[str], options: Optional[RequestOptions]) -> ApiRequest:
        if worker_id is None:
            if self._worker_id is None:
                self._worker_id = secrets.token_hex(16)
            worker_id = self._connection.worker_id if self._connection is not None else self._worker_id
        # When the settings can't be read now, nothing is declared: half of a declaration would clear the other half
        rules = self._rules()
        body: Dict[str, Any] = {
            "protocol": 1,
            "worker_id": worker_id,
            "sdk": {"name": "python", "version": VERSION},
            "variable_style": self._style,
            "channels": self._channels(),
            "variables": self._variables,
        }
        if rules is not None:
            # The hosts this server sends links to, so that Clikgate refuses others when the flow is published
            body["link_rules"] = {"domains": _patterns(rules.web_domains), "link_domains": _patterns(rules.web_link_domains)}
        return ApiRequest("POST", "/v1/send-requests/server", body=body).with_options(options)

    def _declared(self, data: Any) -> SendServer:
        variables = data.get("variables") if isinstance(data, dict) else None
        refused = variables.get("refused") if isinstance(variables, dict) else None
        if isinstance(refused, list) and refused:
            shown = []
            for item in refused[:20]:
                name = item.get("name") if isinstance(item, dict) else None
                # A name that isn't one can be anything, an address included
                known = isinstance(name, str) and VARIABLE_NAME.fullmatch(name)
                shown.append(f"{name if known else '(not a name)'}: {_code(item.get('code') if isinstance(item, dict) else None)}")
            text = f"{len(refused)} of the variables weren't taken ({', '.join(shown)})"
            log(self._logger, "warning", "messages_variable_refused", text)
        return cast(SendServer, data)

    @staticmethod
    def _opt_out_request(items: List[Dict[str, Any]], options: Optional[RequestOptions]) -> ApiRequest:
        return ApiRequest("POST", "/v1/message-opt-outs", body={"opt_outs": items}).with_options(options)

    @staticmethod
    def _one_taken(data: Any, what: str) -> None:
        rejected = data.get("rejected") if isinstance(data, dict) else None
        if not isinstance(rejected, list) or not rejected:
            return
        code = _code(rejected[0].get("code") if isinstance(rejected[0], dict) else None)
        raise InvalidRequestError(f"Clikgate refused the {what} ({code}).", code=code)

    def _opt_outs_request(self, opt_outs: Any, options: Optional[RequestOptions]) -> ApiRequest:
        items, now = _items(opt_outs, "opt_outs"), self._clock.now()
        wires = [at_index(i, lambda item=item: _opt_out_wire(item, now)) for i, item in enumerate(items)]  # type: ignore[misc]
        return self._opt_out_request(wires, options)

    @staticmethod
    def _lookup_request(customer_id: Any, options: Optional[RequestOptions]) -> ApiRequest:
        body = {"customer_id": require_id(customer_id, "customer_id")}
        return ApiRequest("POST", "/v1/message-opt-outs/lookup", body=body).with_options(options)

    @staticmethod
    def _reports_request(reports: Any, options: Optional[RequestOptions]) -> ApiRequest:
        items = _items(reports, "reports")
        wires = [at_index(i, lambda item=item: _report_wire(item)) for i, item in enumerate(items)]  # type: ignore[misc]
        return ApiRequest("POST", "/v1/send-requests/reports", body={"reports": wires}).with_options(options)

    @staticmethod
    def _step_request(request_id: Any, step: str, lease_id: Any, outcome: Mapping[str, Any], options: Any = None) -> ApiRequest:
        path = f"/v1/send-requests/{encode_path_segment(require_id(request_id))}/{step}"
        return ApiRequest("POST", path, body={"lease_id": require_id(lease_id, "lease_id"), **outcome}).with_options(options)

    def _start_request(self, request_id: Any, lease_id: Any, attempt_id: Any, options: Any = None) -> ApiRequest:
        """One call of ``start``. Its retries send the same body, so the same attempt; another call is another attempt: a
        lease is started by one of them only."""
        attempt = _read_attempt_id(attempt_id) or secrets.token_hex(16)
        return self._step_request(request_id, "start", lease_id, {"attempt_id": attempt}, options)

    @staticmethod
    def _started(request: ApiRequest, answer: Any) -> StartedRequest:
        """The API's answer, and the attempt that has the message."""
        body = cast(Dict[str, Any], request.body)
        return cast(StartedRequest, {**(answer if isinstance(answer, dict) else {}), "attempt_id": body["attempt_id"]})

    def _result_request(
        self, request_id: Any, lease_id: Any, outcome: Any, attempt_id: Any, options: Optional[RequestOptions]
    ) -> ApiRequest:
        attempt = _read_attempt_id(attempt_id)
        given = as_outcome(outcome)
        wire = None if given is None else wire_outcome(given)
        request = self._step_request(request_id, "result", lease_id, {**defined(attempt_id=attempt), **(wire or {})}, options)
        if wire is None:
            text = (
                "The outcome's status or code isn't one Clikgate knows. Make it with outcome.accepted(), outcome.skipped(…), "
                "outcome.failed(…) or outcome.retry(…)."
            )
            raise local_error("invalid_code", text, "code")
        return request

    def _result_failed(self, request_id: str, outcome: Mapping[str, Any], error: Exception) -> None:
        shown = shown_id(request_id)
        code = error.code if isinstance(error, ClikgateError) else "error"
        if isinstance(error, ClikgateError) and error.http_status == 409:
            log(self._logger, "debug", "messages_result_not_needed", f"the result of {shown} wasn't needed ({code})")
        else:
            text = f"the result of {shown} ({outcome['status']}) could not be sent ({code})"
            log(self._logger, "error", "messages_result_failed", text)

    # THE WEBHOOK EVENT

    def _read_event(self, event: Any) -> Union[RouteAnswer, Tuple[str, Dict[str, Any]]]:
        """The lease and the request of an event, or what to answer when there is nothing to handle."""
        given: Mapping[str, Any] = event if isinstance(event, Mapping) else {}
        kind = given.get("type")
        if isinstance(kind, str) and kind != "send_request.created":
            text = (
                "the messages route got an event of another type, and did nothing with it. Give the endpoint `send_request.created` "
                "only, or verify the event yourself and call handle_event for that type"
            )
            log(self._logger, "warning", "messages_other_event", text)
            return empty(200)
        data = given.get("data")
        request = data.get("object") if isinstance(data, Mapping) else None
        lease_id = request.get("lease_id") if isinstance(request, dict) else None
        if not isinstance(kind, str) or not isinstance(request, dict) or not isinstance(lease_id, str) or not lease_id:
            return refuse(400, "invalid_payload", "The body is not a send request")
        return lease_id, request

    def _is_late(self, handled: Handled, started: float) -> bool:
        # Clikgate may have stopped waiting: a message that was sent is recorded all the same
        return handled.outcome is not None and self._clock.now() - started > _LATE_ANSWER

    @staticmethod
    def _event_answer(handled: Handled) -> RouteAnswer:
        if handled.start_refused:
            return refuse(503, "start_refused", "The message could not be started")
        return empty(202) if handled.outcome is None else answer_json(handled.outcome)

    # FILL

    def fill(
        self,
        content: str,
        values: Optional[Mapping[str, Any]],
        *,
        format: FillFormat,
        variables: Optional[Sequence[FillVariable]] = None,
        style: Optional[VariableStyle] = None,
    ) -> str:
        """Fills the variables of a content: a pure function, the same one messages are filled with. ``format`` says
        where the content goes: ``html`` escapes every value, ``text`` and ``line`` don't. Raises
        :class:`clikgate.MissingVariablesError` with every name that has neither a value nor a fallback. On both clients
        a plain method.

        Example::

            clikgate.messages.fill("Hi {{first_name}}", {"first_name": "Ada"}, format="text")   # "Hi Ada"
        """
        listed: Any = variables
        if listed is None:
            listed = [*({"name": item["name"]} for item in self._variables), {"name": "unsubscribe_url", "kind": "link"}]
        return fill_content(content, values, listed, self._style if style is None else style, format)


_live: weakref.WeakSet[Messages] = weakref.WeakSet()


def _after_fork() -> None:
    # A thread doesn't survive a fork (a pre-forking server): each child connects by itself
    for messages in list(_live):
        with contextlib.suppress(Exception):
            messages._restart_after_fork()


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_after_fork)


class Messages(_MessagesBase):
    """Messages your own server sends for a flow: ``clikgate.messages`` (scope ``messages:send``).

    Example::

        from clikgate import Clikgate, outcome
        clikgate = Clikgate()
        clikgate.messages.set_variables([{"name": "first_name", "description": "The customer's first name"}])

        @clikgate.messages.on_values
        def values(request):
            return {"first_name": customers[request.customer_id].first_name}

        @clikgate.messages.on_contact
        def contact(request):
            return customers[request.customer_id].email

        @clikgate.messages.on_send("email")
        def send_email(message):
            answer = mailer.send(message.contact, message.email.subject, message.email.html, message.email.headers)
            if answer.status_code == 429:
                return outcome.retry("rate_limited")

        clikgate.messages.connect()
    """

    def __init__(
        self,
        options: Optional[MessagesOptions],
        core: Core,
        *,
        livemode: bool,
        rules: Callable[[], Any],
        connection_requester: Requester,
        release: Callable[[], None],
    ) -> None:
        super().__init__(options, livemode=livemode, clock=core.requester.s.clock, logger=core.logger, rules=rules)
        self._core = core
        #: The connection's own way to Clikgate: a request pool is never shared with a forked child
        self._connection_requester = connection_requester
        self._release = release
        self._new_locks()
        _live.add(self)

    def _new_locks(self) -> None:
        self._lock = threading.Lock()
        self._idle = threading.Condition()
        self._in_hand = 0

    def _restart_after_fork(self) -> None:
        self._new_locks()
        self._handler.after_fork()
        self._hung = Hung()
        self._worker_id = None
        was, self._connection = self._connection, None
        if was is not None and not self._closed:
            self._connection = self._connect()
            self._connection.start()

    # THE CONNECTION

    def connect(self) -> None:
        """Opens the outgoing connection: this server asks Clikgate for messages to send. No route and no open port.
        Several servers can connect; each message goes to one of them. It runs on daemon threads, so it doesn't keep a
        process alive by itself, and your functions are called from threads of their own. Calling it again does nothing."""
        with self._lock:
            if self._connected:
                return
            self._check_connect()
            self._connection = self._connect()
            self._connection.start()

    def _connect(self) -> MessagesConnection:
        requester = self._connection_requester

        def declare(worker_id: str) -> None:
            self._declared(requester.request(self._declare_request(worker_id, {"max_retries": 0}))[1])

        return MessagesConnection(
            requester=requester,
            declare=declare,
            handle=self._take,
            released=self._release,
            clock=self._clock,
            logger=self._logger,
            concurrency=self._concurrency,
            channels=self._channels,
            hung=self._hung,
        )

    def _take(self, lease_id: str, request: Any) -> Callable[[], None]:
        """Takes a leased request in hand; what it returns does the work."""
        caller = Caller(self._hung)
        self._hand(1)
        # The thread for your functions is there from the start: at the end of a process no new one can be made
        with contextlib.suppress(RuntimeError):
            caller.ready()

        def work() -> None:
            try:
                handled = self._drive(self._handler.handle(lease_id, request), self._connection_requester, caller)
                if handled.outcome is not None:
                    self._send_result(self._connection_requester, request["id"], lease_id, handled.outcome)
            finally:
                self._hand(-1)

        return work

    def _hand(self, change: int) -> None:
        with self._idle:
            self._in_hand += change
            self._idle.notify_all()

    def _drive(self, steps: Steps, requester: Requester, caller: Caller) -> Handled:
        answer: Any = None
        try:
            while True:
                step = steps.send(answer)
                if isinstance(step, Call):
                    answer = caller.call(step.fn, step.args, step.limit)
                elif isinstance(step, Run):
                    answer = step.fn()
                else:
                    try:
                        caller.ready()
                        # The answer's status is all that counts here, so a body nobody can read doesn't undo a start
                        requester.send(self._start_request(step.id, step.lease_id, step.attempt_id))
                        answer = None
                    except Exception as error:
                        answer = error
        except StopIteration as stop:
            return cast(Handled, stop.value)
        finally:
            steps.close()
            caller.close()

    def _send_result(self, requester: Requester, request_id: str, lease_id: str, outcome: Dict[str, Any]) -> None:
        """Sends what became of a request. Never raises."""
        try:
            requester.send(self._step_request(request_id, "result", lease_id, outcome))
        except Exception as error:
            self._result_failed(request_id, outcome, error)

    def _poll_once(self) -> int:
        """One turn of the connection, and the requests it brought handled (tests)."""
        if self._connection is None:
            self._connection = self._connect()
        given = cast(int, self._connection.turn())
        self._drain(None)
        return given

    def declare(self, *, request_options: Optional[RequestOptions] = None) -> SendServer:
        """Tells Clikgate which variables this server fills, how they are written and which channels it sends.
        ``connect()`` does this by itself."""
        return self._declared(self._core.requester.request(self._declare_request(None, request_options))[1])

    # THE WEBHOOK ROUTE

    def handler(self, secret: Union[str, Sequence[str], None] = None) -> MessagesHandler:
        """The webhook route, for backends that can't keep a connection open (serverless). Add a webhook endpoint for
        ``send_request.created`` with this address; its secret is ``secret`` (or a list of two while you rotate it), else
        ``CLIKGATE_WEBHOOK_SECRET``. ``clikgate.django.messages_view``, ``clikgate.flask.messages_view`` and
        ``clikgate.starlette.messages_endpoint`` are the same route for a framework. Clikgate waits 10 seconds for the
        answer.

        Example::

            status, headers, body = clikgate.messages.handler()(request.method, request.headers, request.body)
        """
        return MessagesHandler(secret, self._clock.now, self.handle_event)

    def handle_event(self, event: Mapping[str, Any]) -> RouteAnswer:
        """Handles a ``send_request.created`` event your own webhook route has **already verified**
        (``clikgate.webhooks.verify``), and returns what to answer Clikgate with: ``(status, headers, body)``. Never give
        it an event you didn't verify.

        Example::

            event = clikgate.webhooks.verify(raw_body, signature, secret)
            if event.type == "send_request.created":
                status, headers, body = clikgate.messages.handle_event(event)
        """
        read = self._read_event(event)
        if isinstance(read, RouteAnswer):
            return read
        lease_id, request = read
        started = self._clock.now()
        self._hand(1)
        try:
            requester = self._core.requester
            handled = self._drive(self._handler.handle(lease_id, request), requester, Caller(self._hung))
            if handled.outcome is not None and self._is_late(handled, started):
                self._send_result(requester, request["id"], lease_id, handled.outcome)
            return self._event_answer(handled)
        finally:
            self._hand(-1)

    # OPT-OUTS AND REPORTS

    def opt_out(
        self, customer_id: str, channel: MessageChannel, *, at: Optional[TimeLike] = None, request_options: Optional[RequestOptions] = None
    ) -> None:
        """The customer opted out of a channel (your unsubscribe page, a "STOP" text): flows stop sending to them there.
        Raises when Clikgate refuses it, so an opt-out is never lost without a word.

        Example::

            clikgate.messages.opt_out(str(user.id), "email")
        """
        item = _opt_out_wire({"customer_id": customer_id, "channel": channel, "opted_out": True, "at": at}, self._clock.now())
        self._one_taken(self._core.requester.request(self._opt_out_request([item], request_options))[1], "opt-out")

    def opt_in(
        self, customer_id: str, channel: MessageChannel, *, at: Optional[TimeLike] = None, request_options: Optional[RequestOptions] = None
    ) -> None:
        """The customer wants messages on a channel again."""
        item = _opt_out_wire({"customer_id": customer_id, "channel": channel, "opted_out": False, "at": at}, self._clock.now())
        self._one_taken(self._core.requester.request(self._opt_out_request([item], request_options))[1], "opt-in")

    def report_opt_outs(self, opt_outs: Sequence[OptOutItem], *, request_options: Optional[RequestOptions] = None) -> ReportResult:
        """Reports up to 500 opt-outs and opt-ins at a time, e.g. those you had before. The answer says which were refused,
        by position.

        Example::

            clikgate.messages.report_opt_outs([{"customer_id": "user_42", "channel": "sms"}])
        """
        return cast(ReportResult, self._core.requester.request(self._opt_outs_request(opt_outs, request_options))[1])

    def get_opt_outs(self, customer_id: str, *, request_options: Optional[RequestOptions] = None) -> OptOutStatus:
        """Which channels a customer opted out of."""
        return cast(OptOutStatus, self._core.requester.request(self._lookup_request(customer_id, request_options))[1])

    def report_delivery(self, reports: Sequence[DeliveryReport], *, request_options: Optional[RequestOptions] = None) -> ReportResult:
        """Reports what your provider said later (delivered, opened, bounced…), by the message's ``id``. At most 500 at a
        time.

        Example::

            clikgate.messages.report_delivery([{"id": message_id, "status": "delivered", "at": datetime.now(timezone.utc)}])
        """
        return cast(ReportResult, self._core.requester.request(self._reports_request(reports, request_options))[1])

    # BY HAND

    def start(
        self, id: str, lease_id: str, attempt_id: Optional[str] = None, *, request_options: Optional[RequestOptions] = None
    ) -> StartedRequest:
        """Says that a message is about to be sent. Only for an application that takes send requests in without this SDK's
        connection or route: send nothing when this raises. A ``ConflictError`` means someone else has it.

        Each call is an attempt of its own, and a lease is started by one attempt only (``already_started``). To ask again
        after an answer that never came, give both calls the same ``attempt_id``: 32 lower-case hex digits you made at random, with
        ``secrets.token_hex(16)`` for example. The answer has the ``attempt_id``; give it to ``result()``."""
        request = self._start_request(id, lease_id, attempt_id, request_options)
        return self._started(request, self._core.requester.request(request)[1])

    def result(
        self,
        id: str,
        lease_id: str,
        outcome: SendOutcome,
        attempt_id: Optional[str] = None,
        *,
        request_options: Optional[RequestOptions] = None,
    ) -> SendRequestState:
        """Says what became of a message; the counterpart of ``start()``. Give it the ``attempt_id`` of ``start()``'s answer:
        without it Clikgate refuses a ``retry`` of a message that was started. A ``ConflictError`` is final: don't call it
        again."""
        request = self._result_request(id, lease_id, outcome, attempt_id, request_options)
        return cast(SendRequestState, self._core.requester.request(request)[1])

    # CLOSING

    @property
    def _busy(self) -> bool:
        return self._in_hand > 0

    def _stop(self) -> None:
        """Stops asking for messages. Those in hand go on."""
        with self._lock:
            self._closed = True
            connection = self._connection
        _live.discard(self)
        if connection is not None:
            connection.stop()

    def _drain(self, timeout: Optional[float]) -> bool:
        """Waits until the messages in hand are answered. True when they are."""
        with self._idle:
            return self._idle.wait_for(lambda: self._in_hand == 0, None if timeout is None else max(0.0, timeout))


class AsyncMessages(_MessagesBase):
    """Messages your own server sends for a flow: ``clikgate.messages`` of :class:`clikgate.AsyncClikgate`. Your functions
    can be async, or plain ones, which are called on a thread so that they don't hold the event loop up.

    Example::

        @clikgate.messages.on_send("email")
        async def send_email(message):
            await mailer.send(message.contact, message.email.subject, message.email.html, message.email.headers)

        @contextlib.asynccontextmanager
        async def lifespan(app):
            clikgate.messages.connect()
            yield
            await clikgate.close()
    """

    _async = True

    def __init__(self, options: Optional[MessagesOptions], core: AsyncCore, *, livemode: bool, rules: Callable[[], Any]) -> None:
        super().__init__(options, livemode=livemode, clock=core.requester.s.clock, logger=core.logger, rules=rules)
        self._core = core
        self._tasks: Set[asyncio.Task[Any]] = set()

    # THE CONNECTION

    def connect(self) -> None:
        """Opens the outgoing connection: this server asks Clikgate for messages to send. No route and no open port.
        Several servers can connect; each message goes to one of them. A plain method, called while the event loop runs (in
        your application's start-up, for example): it runs as tasks of that loop, until ``await clikgate.close()``.
        Calling it again does nothing."""
        if self._connected:
            return
        self._check_connect()
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            raise local_error(
                "no_running_loop", "Call messages.connect() while the event loop runs, in your application's start-up for example."
            ) from None
        self._connection = self._connect()
        self._connection.start()

    def _connect(self) -> AsyncMessagesConnection:
        requester: AsyncRequester = self._core.requester

        async def declare(worker_id: str) -> None:
            self._declared((await requester.request(self._declare_request(worker_id, {"max_retries": 0})))[1])

        return AsyncMessagesConnection(
            requester=requester,
            declare=declare,
            handle=lambda lease_id, request: self._track(self._handle_leased(lease_id, request)),
            random=requester.s.random,
            clock=self._clock,
            logger=self._logger,
            concurrency=self._concurrency,
            channels=self._channels,
            hung=self._hung,
        )

    def _track(self, work: Any) -> asyncio.Task[Any]:
        task = asyncio.ensure_future(work)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        keep(task)
        return cast("asyncio.Task[Any]", task)

    async def _handle_leased(self, lease_id: str, request: Any) -> None:
        handled = await self._drive(self._handler.handle(lease_id, request))
        if handled.outcome is not None:
            await self._send_result(request["id"], lease_id, handled.outcome)

    async def _drive(self, steps: Steps) -> Handled:
        caller = Caller(self._hung)
        answer: Any = None
        try:
            while True:
                step = steps.send(answer)
                if isinstance(step, Call):
                    answer = await call_async(caller, step.fn, step.args, step.limit)
                elif isinstance(step, Run):
                    answer = await asyncio.to_thread(step.fn)
                else:
                    try:
                        await self._core.requester.send(self._start_request(step.id, step.lease_id, step.attempt_id))
                        answer = None
                    except Exception as error:
                        answer = error
        except StopIteration as stop:
            return cast(Handled, stop.value)
        finally:
            steps.close()
            caller.close()

    async def _send_result(self, request_id: str, lease_id: str, outcome: Dict[str, Any]) -> None:
        """Sends what became of a request. Never raises."""
        try:
            await self._core.requester.send(self._step_request(request_id, "result", lease_id, outcome))
        except Exception as error:
            self._result_failed(request_id, outcome, error)

    async def _poll_once(self) -> int:
        """One turn of the connection, and the requests it brought handled (tests)."""
        if self._connection is None:
            self._connection = self._connect()
        given = cast(int, await self._connection.turn())
        await self._drain(None)
        return given

    async def declare(self, *, request_options: Optional[RequestOptions] = None) -> SendServer:
        """Tells Clikgate which variables this server fills, how they are written and which channels it sends.
        ``connect()`` does this by itself."""
        return self._declared((await self._core.requester.request(self._declare_request(None, request_options)))[1])

    # THE WEBHOOK ROUTE

    def handler(self, secret: Union[str, Sequence[str], None] = None) -> AsyncMessagesHandler:
        """The webhook route, for backends that can't keep a connection open (serverless). Add a webhook endpoint for
        ``send_request.created`` with this address; its secret is ``secret`` (or a list of two while you rotate it), else
        ``CLIKGATE_WEBHOOK_SECRET``. ``clikgate.starlette.messages_endpoint`` is the same route for Starlette and FastAPI.
        Clikgate waits 10 seconds for the answer.

        Example::

            status, headers, body = await clikgate.messages.handler()(request.method, request.headers, await request.body())
        """
        return AsyncMessagesHandler(secret, self._clock.now, self.handle_event)

    async def handle_event(self, event: Mapping[str, Any]) -> RouteAnswer:
        """Handles a ``send_request.created`` event your own webhook route has **already verified**
        (``clikgate.webhooks.verify``), and returns what to answer Clikgate with: ``(status, headers, body)``. Never give
        it an event you didn't verify."""
        read = self._read_event(event)
        if isinstance(read, RouteAnswer):
            return read
        # Once a message is being sent it goes on, also when the caller of the route has gone
        return cast(RouteAnswer, await asyncio.shield(self._track(self._answer_event(*read))))

    async def _answer_event(self, lease_id: str, request: Dict[str, Any]) -> RouteAnswer:
        started = self._clock.now()
        handled = await self._drive(self._handler.handle(lease_id, request))
        if handled.outcome is not None and self._is_late(handled, started):
            await self._send_result(request["id"], lease_id, handled.outcome)
        return self._event_answer(handled)

    # OPT-OUTS AND REPORTS

    async def opt_out(
        self, customer_id: str, channel: MessageChannel, *, at: Optional[TimeLike] = None, request_options: Optional[RequestOptions] = None
    ) -> None:
        """The customer opted out of a channel (your unsubscribe page, a "STOP" text): flows stop sending to them there.
        Raises when Clikgate refuses it, so an opt-out is never lost without a word."""
        item = _opt_out_wire({"customer_id": customer_id, "channel": channel, "opted_out": True, "at": at}, self._clock.now())
        self._one_taken((await self._core.requester.request(self._opt_out_request([item], request_options)))[1], "opt-out")

    async def opt_in(
        self, customer_id: str, channel: MessageChannel, *, at: Optional[TimeLike] = None, request_options: Optional[RequestOptions] = None
    ) -> None:
        """The customer wants messages on a channel again."""
        item = _opt_out_wire({"customer_id": customer_id, "channel": channel, "opted_out": False, "at": at}, self._clock.now())
        self._one_taken((await self._core.requester.request(self._opt_out_request([item], request_options)))[1], "opt-in")

    async def report_opt_outs(self, opt_outs: Sequence[OptOutItem], *, request_options: Optional[RequestOptions] = None) -> ReportResult:
        """Reports up to 500 opt-outs and opt-ins at a time, e.g. those you had before. The answer says which were refused,
        by position."""
        return cast(ReportResult, (await self._core.requester.request(self._opt_outs_request(opt_outs, request_options)))[1])

    async def get_opt_outs(self, customer_id: str, *, request_options: Optional[RequestOptions] = None) -> OptOutStatus:
        """Which channels a customer opted out of."""
        return cast(OptOutStatus, (await self._core.requester.request(self._lookup_request(customer_id, request_options)))[1])

    async def report_delivery(self, reports: Sequence[DeliveryReport], *, request_options: Optional[RequestOptions] = None) -> ReportResult:
        """Reports what your provider said later (delivered, opened, bounced…), by the message's ``id``. At most 500 at a
        time."""
        return cast(ReportResult, (await self._core.requester.request(self._reports_request(reports, request_options)))[1])

    # BY HAND

    async def start(
        self, id: str, lease_id: str, attempt_id: Optional[str] = None, *, request_options: Optional[RequestOptions] = None
    ) -> StartedRequest:
        """Says that a message is about to be sent. Only for an application that takes send requests in without this SDK's
        connection or route: send nothing when this raises. A ``ConflictError`` means someone else has it.

        Each call is an attempt of its own, and a lease is started by one attempt only (``already_started``). To ask again
        after an answer that never came, give both calls the same ``attempt_id``: 32 lower-case hex digits you made at random, with
        ``secrets.token_hex(16)`` for example. The answer has the ``attempt_id``; give it to ``result()``."""
        request = self._start_request(id, lease_id, attempt_id, request_options)
        return self._started(request, (await self._core.requester.request(request))[1])

    async def result(
        self,
        id: str,
        lease_id: str,
        outcome: SendOutcome,
        attempt_id: Optional[str] = None,
        *,
        request_options: Optional[RequestOptions] = None,
    ) -> SendRequestState:
        """Says what became of a message; the counterpart of ``start()``. Give it the ``attempt_id`` of ``start()``'s answer:
        without it Clikgate refuses a ``retry`` of a message that was started. A ``ConflictError`` is final: don't call it
        again."""
        request = self._result_request(id, lease_id, outcome, attempt_id, request_options)
        return cast(SendRequestState, (await self._core.requester.request(request))[1])

    # CLOSING

    @property
    def _busy(self) -> bool:
        return bool(self._tasks)

    def _stop(self) -> None:
        """Stops asking for messages. Those in hand go on."""
        self._closed = True
        if self._connection is not None:
            self._connection.stop()

    async def _drain(self, timeout: Optional[float]) -> bool:
        """Waits until the messages in hand are answered. True when they are."""
        until = None if timeout is None else time.monotonic() + timeout
        while self._tasks:
            left = None if until is None else until - time.monotonic()
            if left is not None and left <= 0:
                return False
            await asyncio.wait(set(self._tasks), timeout=left)
            # A finished task leaves the set in the loop's next round
            await asyncio.sleep(0)
        return True
