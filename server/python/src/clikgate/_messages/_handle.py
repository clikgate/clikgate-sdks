"""What happens to one send request (SPEC section 40.5), whichever way it came in. Nothing here writes a customer ID, a
contact, a value, content or an application's error message anywhere: a line has the request's ID, its channel and a code.

The steps are one generator for both clients. It yields what it needs done (a function called, a check run, the start sent)
and gets the result back; the client does that its own way."""

from __future__ import annotations

import contextlib
import re
import secrets
import threading
from collections import OrderedDict
from typing import Any, Callable, Dict, Generator, List, NamedTuple, Optional, Set, Tuple, Union

from clikgate._config import LoggerLike
from clikgate._errors import ClikgateError
from clikgate._http import Clock

from ._calls import Called
from ._content import refused_content
from ._fill import Filler
from ._note import note_of
from ._outcomes import SendOutcome, as_outcome, wire_outcome
from ._request import SendRequest, filled_content, read_request, request_id, to_message
from ._types import ContactRequest, ValuesRequest

#: How long ``on_contact`` may take, in seconds.
CONTACT_TIMEOUT = 10.0
#: How many started requests a process remembers.
MAX_STARTED = 10_000
_SHOWN_ID = re.compile("[A-Za-z0-9_-]{1,64}")


class Handled(NamedTuple):
    """The answer to a request. ``outcome`` is None when there is none to give."""

    outcome: Optional[Dict[str, Any]] = None
    start_refused: bool = False


class Call(NamedTuple):
    """Call a function of the application; gives a :class:`Called`."""

    fn: Callable[..., Any]
    args: Tuple[Any, ...]
    limit: float


class Run(NamedTuple):
    """Run a check of the SDK's own that can take a while; gives what it returns."""

    fn: Callable[[], Any]


class Start(NamedTuple):
    """Say that the message is about to be sent; gives None, or the error."""

    id: str
    lease_id: str
    attempt_id: str


Step = Union[Call, Run, Start]
Steps = Generator[Step, Any, Handled]

NOTHING = Handled()
_INTERNAL = Handled({"status": "failed", "code": "internal"})
_AGAIN = Handled({"status": "retry", "code": "internal"})
_NOT_CONFIGURED = Handled({"status": "failed", "code": "not_configured"})


def shown_id(value: str) -> str:
    """A request's ID as it may be logged: an ID, or nothing."""
    return value if _SHOWN_ID.fullmatch(value) else "(unreadable)"


def log(logger: LoggerLike, level: str, code: str, text: str) -> None:
    """One line. A broken logger must not break a send."""
    with contextlib.suppress(Exception):
        getattr(logger, level)(f"Clikgate messages: {text}", extra={"clikgate_code": code})


class RequestHandler:
    """The functions the application set, and the requests this process has dealt with."""

    def __init__(
        self,
        *,
        livemode: bool,
        clock: Clock,
        logger: LoggerLike,
        values_timeout: float,
        send_timeout: float,
        rules: Callable[[], Any],
    ) -> None:
        self.values: Optional[Callable[[ValuesRequest], Any]] = None
        self.contact: Optional[Callable[[ContactRequest], Any]] = None
        self.senders: Dict[str, Callable[[Any], Any]] = {}
        self._livemode = livemode
        self._clock = clock
        self._logger = logger
        self._values_timeout = values_timeout
        self._send_timeout = send_timeout
        #: The text rules in use; None when signing is off or automatic. Raises when they can't be read now
        self._rules = rules
        self.after_fork()
        #: The newest requests this process started, oldest first
        self._started: OrderedDict[str, None] = OrderedDict()

    def after_fork(self) -> None:
        """A child has none of its parent's requests in hand."""
        self._lock = threading.Lock()
        self._in_hand: Set[str] = set()

    def _log(self, level: str, code: str, text: str, request: SendRequest) -> None:
        log(self._logger, level, code, f"{text} ({request.channel})")

    def _outcome(self, value: SendOutcome, request: SendRequest) -> Handled:
        """The wire form of what a function returned; a code that isn't one is ``failed``, ``internal``."""
        wire = wire_outcome(value)
        if wire is not None:
            return Handled(wire)
        text = f"an outcome of {shown_id(request.id)} has a code that isn't one of its status; it is sent as failed, internal"
        self._log("warning", "messages_invalid_outcome", text, request)
        return _INTERNAL

    def _expired(self, request: SendRequest) -> bool:
        return self._clock.now() >= request.expires

    def handle(self, lease_id: str, value: Any) -> Steps:
        """The steps of one request. Each handling is an attempt of its own, and its answer says which: only the attempt that
        started a request may give it back."""
        attempt_id = secrets.token_hex(16)
        handled = yield from self._handle(lease_id, attempt_id, value)
        return handled if handled.outcome is None else Handled({**handled.outcome, "attempt_id": attempt_id})

    def _handle(self, lease_id: str, attempt_id: str, value: Any) -> Steps:
        found = request_id(value)
        if found is None:
            return NOTHING
        request = read_request(value)
        if request is None:
            return _INTERNAL
        if request.livemode != self._livemode:
            return _NOT_CONFIGURED
        if self._expired(request):
            return NOTHING
        with self._lock:
            if found in self._in_hand or found in self._started:
                return NOTHING
            self._in_hand.add(found)
        try:
            return (yield from self._send(lease_id, attempt_id, request))
        except Exception:
            # Nothing in there raises; should it, it was before the send function (which is guarded by itself)
            self._log("error", "messages_send_failed", f"{shown_id(found)} could not be handled", request)
            return _INTERNAL
        finally:
            with self._lock:
                self._in_hand.discard(found)

    def _send(self, lease_id: str, attempt_id: str, request: SendRequest) -> Steps:
        channel, shown = request.channel, shown_id(request.id)
        send = self.senders.get(channel)
        if send is None:
            return _NOT_CONFIGURED

        try:
            rules = self._rules()
        except Exception:
            return _AGAIN
        if rules is not None:
            texts, html, deep_link = request.parts()
            refused = yield Run(lambda: refused_content(rules, texts, html, deep_link, request.variables, request.style))
            if refused is not None:
                return Handled({"status": "failed", "code": refused})

        needed = [item.name for item in request.variables if item.source == "server"]
        values: Any = None
        failed = False
        if needed and self.values is not None:
            asked = ValuesRequest(customer_id=request.customer_id, needed=list(needed), channel=channel)
            called: Called = yield Call(self.values, (asked,), self._values_timeout)
            if called.ok:
                values = called.value
            else:
                failed = True
                self._log("warning", "messages_values_failed", f"on_values {called.why} for {shown}; fallbacks are used", request)
        filler = Filler(request.variables, values, request.style)
        content = filled_content(request, filler)
        missing: List[str] = filler.missing
        if missing:
            if failed and any(name in needed for name in missing):
                return Handled({"status": "retry", "code": "values_unavailable"})
            return Handled({"status": "skipped", "code": "missing_variable"})

        contact: Any = None
        if self.contact is not None:
            called = yield Call(self.contact, (ContactRequest(customer_id=request.customer_id, channel=channel),), CONTACT_TIMEOUT)
            if not called.ok:
                self._log("warning", "messages_contact_failed", f"on_contact {called.why} for {shown}", request)
                return _AGAIN
            contact = called.value
            if contact is None or (isinstance(contact, (str, list, tuple, set, frozenset)) and not contact):
                return Handled({"status": "skipped", "code": "no_contact"})
            given = as_outcome(contact)
            if given is not None:
                return self._outcome(given, request)

        if self._expired(request):
            return NOTHING
        error: Optional[BaseException] = yield Start(request.id, lease_id, attempt_id)
        if error is not None:
            status = error.http_status if isinstance(error, ClikgateError) else None
            if status == 409:
                return NOTHING
            # Whether Clikgate took it isn't known: nothing is sent, and it is offered again
            if status is None or status == 429 or status >= 500:
                return _AGAIN
            code = error.code if isinstance(error, ClikgateError) else "error"
            self._log("error", "messages_start_failed", f"Clikgate refused the start of {shown} ({code}); it was not sent", request)
            return Handled(start_refused=True)
        with self._lock:
            self._started[request.id] = None
            if len(self._started) > MAX_STARTED:
                self._started.popitem(last=False)

        called = yield Call(send, (to_message(request, contact, content),), self._send_timeout)
        if not called.ok:
            # The provider may have taken it: never a second try
            self._log("error", "messages_send_failed", f"the {channel} send function {called.why} for {shown}", request)
            return _INTERNAL
        if called.value is False:
            # What many mail functions return when they couldn't send
            self._log("error", "messages_send_failed", f"the {channel} send function returned False for {shown}", request)
            return _INTERNAL
        given = as_outcome(called.value)
        handled = Handled({"status": "accepted"}) if given is None else self._outcome(given, request)
        note = note_of(called.value)
        if note is not None and handled.outcome is not None and handled.outcome["status"] != "accepted":
            # A connector's note: the provider's status and code, never its text
            became = ", ".join(str(handled.outcome[name]) for name in ("status", "code") if name in handled.outcome)
            self._log("warning", "messages_provider_answer", f"{shown} is {became} ({note})", request)
        if handled.outcome is not None and handled.outcome["status"] == "retry":
            with self._lock:
                self._started.pop(request.id, None)
        return handled
