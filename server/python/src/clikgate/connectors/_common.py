"""What every connector shares: its options, who gets the message, and what a provider's answer means (SPEC 41)."""

from __future__ import annotations

import hashlib
import json
import math
import re
import time
import uuid
from typing import Any, Callable, Dict, List, Mapping, NamedTuple, NoReturn, Optional, Pattern, Sequence
from urllib.parse import urlsplit

from clikgate._errors import ConfigurationError
from clikgate._messages._note import with_note
from clikgate._messages._outcomes import SendOutcome, outcome

from ._http import Answer, Ask, Exchange, NoAnswer

_MAX_TIMEOUT = 15.0
_CONTROL = re.compile("[\x00-\x1f\x7f]")
_LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")


class Seams(NamedTuple):
    """The network and the clock (seconds), replaceable in tests."""

    exchange: Exchange
    now: Callable[[], float] = time.time


class Options:
    """The options of one connector, taken out by name; ``done`` refuses what is left. What is wrong is said by the
    option's name, never with its value."""

    def __init__(self, connector: str, given: Mapping[str, Any]) -> None:
        self._connector = connector
        self._given = given
        self._known: Dict[str, None] = {}

    def refuse(self, param: str, message: str) -> NoReturn:
        raise ConfigurationError(f"connectors.{self._connector}: {message}", code="invalid_option", param=param)

    def raw(self, name: str) -> Any:
        self._known[name] = None
        return self._given.get(name)

    def optional(self, name: str, pattern: Optional[Pattern[str]] = None) -> Optional[str]:
        value = self.raw(name)
        if value is None:
            return None
        if not isinstance(value, str) or not value.strip() or _CONTROL.search(value):
            self.refuse(name, f"{name} must be a text that isn't empty.")
        if pattern is not None and not pattern.fullmatch(value):
            self.refuse(name, f"{name} doesn't look right.")
        return str.__str__(value)

    def text(self, name: str, pattern: Optional[Pattern[str]] = None) -> str:
        value = self.optional(name, pattern)
        return self.refuse(name, f"{name} is missing.") if value is None else value

    def one_of(self, name: str, *values: str) -> str:
        value = self.raw(name)
        if value is None:
            return values[0]
        if value not in values:
            self.refuse(name, f"{name} must be {' or '.join(repr(item) for item in values)}.")
        return str(value)

    def function(self, name: str) -> Optional[Callable[..., Any]]:
        value = self.raw(name)
        if value is not None and not callable(value):
            self.refuse(name, f"{name} must be a function.")
        return value  # type: ignore[no-any-return]

    def timeout(self) -> float:
        value = self.raw("timeout")
        if value is None:
            return 10.0
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 < value <= _MAX_TIMEOUT:
            self.refuse("timeout", f"timeout must be more than 0 and at most {_MAX_TIMEOUT:g} seconds.")
        return float(value)

    def base_url(self, name: str) -> str:
        """The address of an account's own API: https, a host, and nothing else."""
        value = self.text(name)
        if "://" not in value:
            value = f"https://{value}"
        try:
            url = urlsplit(value)
            host, port = url.hostname, url.port
        except ValueError:
            self.refuse(name, f"{name} must be an https address.")
        secure = url.scheme == "https" or (url.scheme == "http" and host in _LOCAL_HOSTS)
        plain = re.fullmatch(r"[A-Za-z0-9.-]+|[0-9a-f:]+", host or "") and "@" not in url.netloc
        if not secure or not plain or url.path not in ("", "/") or "?" in value or "#" in value:
            self.refuse(name, f"{name} must be an https address with a host and nothing after it.")
        shown = f"[{host}]" if ":" in str(host) else host
        return f"{url.scheme}://{shown}{'' if port is None else f':{port}'}"

    def done(self) -> None:
        for name in self._given:
            if name not in self._known:
                shown = name if re.fullmatch("[A-Za-z0-9_]{1,40}", name) else "of that name"
                self.refuse(name, f"there is no option {shown}. Known: {', '.join(self._known)}.")


# WHO GETS IT

_LOCAL = re.compile(r"[!#-'*+\-./0-9=?A-Z^-~]{1,64}")
_DOMAIN = re.compile("[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?")
_MAX_TOKENS = 20


def email_address(value: str) -> Optional[str]:
    """One email address, plain: nothing in it can end a header or an SMTP command. None when it isn't one."""
    address = value.strip()
    local, at, domain = address.partition("@")
    good = at and len(address) <= 254 and _LOCAL.fullmatch(local) and _DOMAIN.fullmatch(domain)
    return address if good else None


def phone_digits(value: str) -> Optional[str]:
    """The digits of a number with its country code. None when it isn't one: a local number is never guessed."""
    bare = re.sub(r"[ \-.()]", "", value)
    digits = bare[1:] if bare.startswith("+") else bare[2:] if bare.startswith("00") else bare
    return digits if re.fullmatch("[1-9][0-9]{7,14}", digits) else None


def device_tokens(value: Any, pattern: Pattern[str]) -> Optional[List[str]]:
    """The usable tokens, each once. None when the contact isn't a token or a list of up to 20."""
    given: Sequence[Any]
    if isinstance(value, str):
        given = [value]
    elif isinstance(value, (list, tuple)):
        given = value
    else:
        return None
    if len(given) > _MAX_TOKENS:
        return None
    return list(dict.fromkeys(item for item in given if isinstance(item, str) and pattern.fullmatch(item)))


def uuid_of(text: str) -> str:
    """A UUID that is always the same for the same text."""
    return str(uuid.UUID(bytes=hashlib.sha256(text.encode("utf-8")).digest()[:16], version=4))


# WHAT AN ANSWER MEANS. `retry` is for one thing: it is certain that nothing was sent


class Result(NamedTuple):
    """What became of one call, and what this server's log says about it: a status and a code, never a text."""

    outcome: SendOutcome
    note: str
    #: Push: this device's token is dead
    gone: bool = False
    #: Push: nothing can be sent to the devices after this one either
    last: bool = False


_CODE = re.compile("[A-Za-z0-9_.-]{1,60}")


def result(value: SendOutcome, status: Any, code: Any = None, gone: bool = False) -> Result:
    shown = str(code) if isinstance(code, int) and not isinstance(code, bool) else code
    return Result(value, f"{status} {shown}" if isinstance(shown, str) and _CODE.fullmatch(shown) else str(status), gone)


def told(connector: str, found: Result) -> SendOutcome:
    """The outcome a connector gives back, with its note for the log."""
    return found.outcome if found.outcome.status == "accepted" else with_note(found.outcome, f"{connector}: {found.note}")


def retry_after(answer: Answer) -> Optional[int]:
    """``Retry-After``, when it is a whole number of seconds."""
    value = answer.headers.get("retry-after", "")
    return int(value) if re.fullmatch("[0-9]{1,9}", value) else None


def body_of(answer: Answer) -> Any:
    """An answer's body as JSON; None when it isn't."""
    try:
        return json.loads(answer.text)
    except (ValueError, RecursionError):
        return None


def at(value: Any, *path: Any) -> Any:
    """``value[a][b]…`` where each step is there, else None."""
    for step in path:
        if isinstance(step, int):
            if not isinstance(value, list) or len(value) <= step:
                return None
            value = value[step]
        elif isinstance(value, dict):
            value = value.get(step)
        else:
            return None
    return value


def taken(answer: Answer) -> bool:
    return 200 <= answer.status < 300


def by_status(answer: Answer, code: Any = None) -> Result:
    """The table for an answer no rule of the provider's own applies to."""
    status = answer.status
    if taken(answer):
        return result(outcome.accepted(), status)
    if status == 429:
        return result(outcome.retry("rate_limited", retry_after(answer)), status, code)
    if 300 <= status < 400 or status in (401, 402, 403, 404):
        return result(outcome.failed("not_configured"), status, code)
    if 400 <= status < 500 and status != 408:
        return result(outcome.failed("provider_rejected"), status, code)
    return result(outcome.failed("internal"), status, code)


def unreadable() -> Result:
    """There was a 2xx, and whether it was taken can't be read from it."""
    return result(outcome.failed("internal"), "unreadable")


def call(exchange: Exchange, ask: Ask, read: Callable[[Answer], Result]) -> Result:
    """One call that can send: made once, never again."""
    try:
        answer = exchange(ask)
    except NoAnswer as error:
        if error.kind == "not_connected":
            return result(outcome.retry("provider_unavailable"), error.kind)
        return result(outcome.failed("internal"), error.kind)
    return read(answer)


def as_json(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=True, separators=(",", ":")).encode("ascii")


def seconds_until(expires_at: str, now: float) -> int:
    """Whole seconds until then, as Firebase takes them: 0 to 28 days."""
    return min(2_419_200, max(0, math.floor(epoch(expires_at) - now)))


def epoch(text: str) -> int:
    from datetime import datetime

    # Python before 3.11 doesn't read "Z", or a fraction that isn't 3 or 6 digits long
    whole = re.sub(r"\.[0-9]+", "", text).replace("Z", "+00:00").replace("z", "+00:00")
    return math.floor(datetime.fromisoformat(whole).timestamp())
