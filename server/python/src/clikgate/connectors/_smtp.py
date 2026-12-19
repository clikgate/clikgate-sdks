"""Email over SMTP: one connection for one email. Until the first byte of the email is written, nothing can have been sent."""

from __future__ import annotations

import base64
import contextlib
import re
import socket
import ssl
import time
from typing import Any, Callable, List, Mapping, NamedTuple, Tuple

from clikgate._messages._outcomes import SendOutcome, outcome
from clikgate._messages._types import EmailMessage

from ._common import Options, Result, result, told
from ._email import EmailSender, letter_of, read_sender
from ._http import NoAnswer
from ._mime import Mail, mime

_PORTS = {"tls": 465, "starttls": 587, "none": 25}
_LOCAL = ("localhost", "127.0.0.1", "::1")
_MAX_REPLY = 65_536
_REPLY = re.compile(rb"([2-5][0-9]{2})(?:([ -])(.*))?")


class _Reply(NamedTuple):
    code: int
    lines: List[str]


class _Conversation:
    def __init__(self, host: str, port: int, secure: bool, timeout: float) -> None:
        self._timeout = timeout
        self._buffer = b""
        try:
            self._socket = socket.create_connection((host, port), timeout)
        except OSError:
            raise NoAnswer("not_connected") from None
        if secure:
            self.secure(host)

    def secure(self, host: str) -> None:
        # Nothing that was said before the connection was secure counts after it
        self._buffer = b""
        try:
            self._socket = ssl.create_default_context().wrap_socket(self._socket, server_hostname=host)
        except (OSError, ValueError):
            self.close()
            raise NoAnswer("not_connected") from None

    def _line(self, deadline: float) -> bytes:
        while b"\n" not in self._buffer:
            left = deadline - time.monotonic()
            kind = "lost"
            try:
                if left <= 0:
                    raise socket.timeout
                self._socket.settimeout(left)
                data = self._socket.recv(8192)
            except socket.timeout:
                data, kind = b"", "timeout"
            except OSError:
                data = b""
            if not data or len(self._buffer) > _MAX_REPLY:
                raise NoAnswer(kind)
            self._buffer += data
        line, _, self._buffer = self._buffer.partition(b"\n")
        return line.rstrip(b"\r")

    def reply(self) -> _Reply:
        deadline = time.monotonic() + self._timeout
        lines: List[str] = []
        while len(lines) < 1000:
            match = _REPLY.fullmatch(self._line(deadline))
            if match is None:
                break
            lines.append((match[3] or b"").decode("latin-1"))
            if match[2] != b"-":
                return _Reply(int(match[1]), lines)
        raise NoAnswer("lost")

    def write(self, data: bytes) -> None:
        kind = "lost"
        try:
            self._socket.settimeout(self._timeout)
            self._socket.sendall(data)
            return
        except socket.timeout:
            kind = "timeout"
        except OSError:
            pass
        raise NoAnswer(kind)

    def say(self, line: str) -> _Reply:
        # What came before it was asked for is an answer to nothing
        self._buffer = b""
        self.write(f"{line}\r\n".encode())
        return self.reply()

    def close(self) -> None:
        with contextlib.suppress(OSError):
            self._socket.close()


class _Refused(Exception):
    """The server said no at one step."""

    def __init__(self, code: int, step: str) -> None:
        super().__init__(f"{code} {step}")
        self.code = code
        self.step = step


class _Missing(Exception):
    """The server can't do what is needed: a word for the log."""


def _ok(reply: _Reply, step: str, wanted: Tuple[int, ...] = ()) -> _Reply:
    if reply.code in wanted if wanted else 200 <= reply.code < 300:
        return reply
    raise _Refused(reply.code, step)


def _refusal(error: _Refused) -> Result:
    code, step = error.code, error.step
    if code in (530, 535) or (step == "auth" and code >= 500):
        return result(outcome.failed("not_configured"), code, step)
    if 400 <= code < 500:
        return result(outcome.retry("provider_unavailable"), code, step)
    # An answer out of turn (a 250 where 354 was due) is no better than a refusal
    return result(outcome.failed("provider_rejected"), code, step)


def _sign_in(talk: _Conversation, ehlo: _Reply, username: str, password: str) -> None:
    ways = {way for line in ehlo.lines if re.match("AUTH[ =]", line, re.IGNORECASE) for way in re.split("[ =]+", line[5:].upper())}

    def b64(text: str) -> str:
        return base64.b64encode(text.encode("utf-8")).decode("ascii")

    if "PLAIN" in ways:
        _ok(talk.say(f"AUTH PLAIN {b64(chr(0) + username + chr(0) + password)}"), "auth")
    elif "LOGIN" in ways:
        _ok(talk.say("AUTH LOGIN"), "auth", (334,))
        _ok(talk.say(b64(username)), "auth", (334,))
        _ok(talk.say(b64(password)), "auth")
    else:
        raise _Missing("auth_missing")


def make_smtp(given: Mapping[str, Any], now: Callable[[], float] = time.time) -> EmailSender:
    options = Options("smtp", given)
    host = options.text("host", re.compile("[A-Za-z0-9._:-]{1,253}"))
    security = options.one_of("security", "starttls", "tls", "none")
    port = options.raw("port")
    port = _PORTS[security] if port is None else port
    if type(port) is not int or not 1 <= port <= 65_535:
        options.refuse("port", "port must be a whole number from 1 to 65535.")
    username, password = options.optional("username"), options.optional("password")
    sender = read_sender(options)
    timeout = options.timeout()
    options.done()
    if username is not None and password is None:
        options.refuse("password", "password is missing.")
    if username is None and password is not None:
        options.refuse("username", "username is missing.")
    if username is not None and security == "none" and host not in _LOCAL:
        options.refuse("security", "a password never goes over the network unprotected: use security 'starttls' or 'tls'.")
    domain = sender.email.partition("@")[2]
    me = socket.gethostname()
    me = me if re.fullmatch("[A-Za-z0-9.-]+", me) else "localhost"

    def deliver(talk: _Conversation, to: str, mail: bytes, written: List[bool]) -> Result:
        _ok(talk.reply(), "greeting")
        ehlo = _ok(talk.say(f"EHLO {me}"), "ehlo")
        if security == "starttls":
            if not any(line.strip().upper() == "STARTTLS" for line in ehlo.lines):
                raise _Missing("starttls_missing")
            _ok(talk.say("STARTTLS"), "starttls")
            talk.secure(host)
            ehlo = _ok(talk.say(f"EHLO {me}"), "ehlo")
        if username is not None:
            _sign_in(talk, ehlo, username, str(password))
        _ok(talk.say(f"MAIL FROM:<{sender.email}>"), "mail")
        _ok(talk.say(f"RCPT TO:<{to}>"), "rcpt")
        _ok(talk.say("DATA"), "data", (354,))
        # From here on the server may have the email, whatever happens
        written.append(True)
        talk.write(re.sub(rb"(?m)^\.", b"..", mail) + b".\r\n")
        return result(outcome.accepted(), _ok(talk.reply(), "body").code)

    def smtp(message: EmailMessage) -> SendOutcome:
        letter = letter_of(message, sender)
        if isinstance(letter, Result):
            return told("smtp", letter)
        if letter.template is not None:
            return told("smtp", result(outcome.failed("not_configured"), "template"))
        message_id = f"{letter.id}@{domain}"
        mail = mime(
            Mail(
                letter.from_name,
                sender.email,
                letter.to,
                sender.reply_to,
                letter.subject,
                message_id,
                now(),
                letter.headers,
                letter.text,
                letter.html,
            )
        )
        written: List[bool] = []
        talk = None
        try:
            talk = _Conversation(host, port, security == "tls", timeout)
            sent = deliver(talk, letter.to, mail, written)
        except _Refused as error:
            sent = _refusal(error)
        except _Missing as missing:
            sent = result(outcome.failed("not_configured"), str(missing))
        except NoAnswer as error:
            sent = result(outcome.failed("internal") if written else outcome.retry("provider_unavailable"), error.kind)
        if talk is not None:
            # Said goodbye to, but not waited for: the message's outcome is known
            with contextlib.suppress(NoAnswer):
                talk.write(b"QUIT\r\n")
            talk.close()
        return told("smtp", sent)

    return smtp
