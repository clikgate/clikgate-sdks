"""An email as it goes over SMTP: 7-bit, CRLF, and no header that a value brought with it."""

from __future__ import annotations

import base64
import re
from datetime import datetime, timezone
from email.utils import format_datetime
from typing import List, Mapping, NamedTuple, Optional

_MAX_WORD_BYTES = 45
_CONTROLS = re.compile("[\x00-\x1f\x7f]+")
_PLAIN = re.compile("[ -~]*")
_HEADER_NAME = re.compile("[A-Za-z][A-Za-z0-9-]{0,75}")


def _line(value: str) -> str:
    return _CONTROLS.sub(" ", value).strip()


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _encoded_words(value: str) -> List[str]:
    """RFC 2047: the text in words of at most 45 bytes of UTF-8, none of which ends inside a character."""
    words: List[bytes] = [b""]
    for char in value:
        data = char.encode("utf-8", "replace")
        if len(words[-1]) + len(data) > _MAX_WORD_BYTES:
            words.append(b"")
        words[-1] += data
    return [f"=?UTF-8?B?{_b64(word)}?=" for word in words]


def mailbox(name: Optional[str], address: str) -> str:
    """``"Shop" <hello@shop.example>``, or the address alone."""
    shown = _line(name or "")
    if not shown:
        return address
    if _PLAIN.fullmatch(shown):
        quoted = re.sub(r'(["\\])', r"\\\1", shown)
        return f'"{quoted}" <{address}>'
    return f"{' '.join(_encoded_words(shown))} <{address}>"


def _header(name: str, parts: List[str]) -> str:
    """A header; a long one is folded where it has a space."""
    out = f"{name}:"
    length = len(out)
    for part in parts:
        if length + 1 + len(part) > 76 and length > len(name) + 1:
            out += "\r\n"
            length = 0
        out += f" {part}"
        length += 1 + len(part)
    return out


def _text_header(name: str, value: str) -> str:
    shown = _line(value)
    # What looks like an encoded word, or is too long for one line, is encoded as well
    plain = _PLAIN.fullmatch(shown) and "=?" not in shown and len(shown) < 900
    return _header(name, shown.split(" ") if plain else _encoded_words(shown))


def _own_header(name: str, value: str) -> str:
    """A header of the message. Whole, never folded: mail programs read the address in List-Unsubscribe as it stands."""
    return f"{name}: {value}" if _PLAIN.fullmatch(value) else _header(name, _encoded_words(value))


def _part(kind: str, content: str) -> List[str]:
    body = _b64(re.sub("\r\n?|\n", "\r\n", content).encode("utf-8", "replace"))
    lines = [body[i : i + 76] for i in range(0, len(body), 76)] or [""]
    return [f"Content-Type: text/{kind}; charset=utf-8", "Content-Transfer-Encoding: base64", "", *lines]


class Mail(NamedTuple):
    from_name: Optional[str]
    from_email: str
    to: str
    reply_to: Optional[str]
    subject: str
    message_id: str
    now: float
    headers: Mapping[str, str]
    text: Optional[str]
    html: Optional[str]


def mime(mail: Mail) -> bytes:
    """The whole email, with CRLF line ends and one at its end."""
    boundary = f"=_clikgate_{re.sub('[^A-Za-z0-9]', '', mail.message_id)[:40]}"
    parts = [_part(kind, content) for kind, content in (("plain", mail.text), ("html", mail.html)) if content is not None]
    lines = [_header("From", [mailbox(mail.from_name, mail.from_email)]), f"To: {mail.to}"]
    if mail.reply_to is not None:
        lines.append(f"Reply-To: {mail.reply_to}")
    lines += [
        _text_header("Subject", mail.subject),
        f"Date: {format_datetime(datetime.fromtimestamp(int(mail.now), timezone.utc))}",
        f"Message-ID: <{mail.message_id}>",
        "MIME-Version: 1.0",
    ]
    lines += [_own_header(name, _line(value)) for name, value in mail.headers.items() if _HEADER_NAME.fullmatch(name)]
    if len(parts) == 1:
        lines += parts[0]
    else:
        lines += [f'Content-Type: multipart/alternative; boundary="{boundary}"', ""]
        for part in parts:
            lines += [f"--{boundary}", *part]
        lines.append(f"--{boundary}--")
    return ("\r\n".join(lines) + "\r\n").encode("ascii", "replace")
