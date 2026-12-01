"""Small pieces the signing core shares: encodings, hashes, ASCII-only text helpers and a holder that hides secrets.
Lengths are counted in code points, which is what a Python string counts."""

from __future__ import annotations

import base64
import hashlib
import hmac
import math
import re
from typing import Any, Callable, Optional, Sequence, TypeVar

T = TypeVar("T")

_BASE32 = "abcdefghijklmnopqrstuvwxyz234567"
_BASE32_VALUE = {char: index for index, char in enumerate(_BASE32)}


def base32_encode(data: bytes) -> str:
    """RFC 4648 base32, lowercase, no padding."""
    return base64.b32encode(data).decode("ascii").lower().rstrip("=")


def base32_decode(text: str) -> Optional[bytes]:
    """Strict: lowercase alphabet, no padding, a length an encoder produces, unused bits zero. None otherwise."""
    if len(text) % 8 in (1, 3, 6):
        return None
    out = bytearray()
    buffer = 0
    bits = 0
    for char in text:
        value = _BASE32_VALUE.get(char)
        if value is None:
            return None
        buffer = (buffer << 5) | value
        bits += 5
        if bits >= 8:
            bits -= 8
            out.append((buffer >> bits) & 255)
            buffer &= (1 << bits) - 1
    if buffer != 0:
        return None
    return bytes(out)


def base64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


_B64URL = re.compile(r"[A-Za-z0-9_-]*")


def base64url_decode(text: str) -> Optional[bytes]:
    """Strict base64url: the URL alphabet, no padding, canonical trailing bits. None otherwise."""
    if not isinstance(text, str) or _B64URL.fullmatch(text) is None or len(text) % 4 == 1:
        return None
    try:
        data = base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    except ValueError:
        return None
    return data if base64url_encode(data) == text else None


def sha256(*parts: bytes) -> bytes:
    digest = hashlib.sha256()
    for part in parts:
        digest.update(part)
    return digest.digest()


def hmac_sha256(key: bytes, message: bytes) -> bytes:
    return hmac.new(key, message, hashlib.sha256).digest()


def constant_time_equal(a: bytes, b: bytes) -> bool:
    return hmac.compare_digest(a, b)


def utf8(text: str) -> bytes:
    """UTF-8 bytes; a lone surrogate becomes U+FFFD, as in the reference (it is refused before it matters)."""
    return text.encode("utf-8", "replace") if _has_surrogate(text) else text.encode("utf-8")


def _has_surrogate(text: str) -> bool:
    return any(0xD800 <= ord(char) <= 0xDFFF for char in text)


def is_well_formed(text: str) -> bool:
    """No lone surrogate: the text has exactly one UTF-8 form."""
    return not _has_surrogate(text)


def trim_spaces(text: str) -> str:
    """Without the spaces (U+0020) and tabs (U+0009) at its ends: only these two."""
    return text.strip(" \t")


def ascii_lower(text: str) -> str:
    """``A`` to ``Z`` as ``a`` to ``z``, and nothing else: never the runtime's own case mapping."""
    return "".join(chr(ord(char) + 0x20) if "A" <= char <= "Z" else char for char in text)


def first_code_points(text: str, count: int) -> str:
    """The first ``count`` code points of a text."""
    return text[:count]


def get(items: Sequence[T], index: int) -> Optional[T]:
    """items[index], or None outside the sequence (never counting from the end)."""
    return items[index] if 0 <= index < len(items) else None


def is_number(value: Any) -> bool:
    """A JSON number, as the reference sees one: never a boolean."""
    from decimal import Decimal

    return not isinstance(value, bool) and isinstance(value, (int, float, Decimal))


def is_integer(value: Any) -> bool:
    """A JSON number with no fraction (``1`` and ``1.0`` alike, as in the reference)."""
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return True
    if isinstance(value, float):
        return math.isfinite(value) and value.is_integer()
    return False


class Secret:
    """Holds a secret (a key's bytes, the request key, credentials, an environment) out of sight: no repr, no
    ``vars()``, no pickling, no copying, no JSON. ``reveal()`` hands it to the code that uses it."""

    __slots__ = ("_reveal",)
    _reveal: Callable[[], Any]

    def __init__(self, value: Any) -> None:
        def reveal() -> Any:
            return value

        object.__setattr__(self, "_reveal", reveal)

    def reveal(self) -> Any:
        return self._reveal()

    def __setattr__(self, name: str, value: Any) -> None:
        raise AttributeError("a secret can't be changed")

    def __repr__(self) -> str:
        return "<hidden>"

    __str__ = __repr__

    def __reduce__(self) -> Any:
        raise TypeError("a secret is never pickled")

    def __copy__(self) -> Secret:
        raise TypeError("a secret is never copied")

    def __deepcopy__(self, memo: Any) -> Secret:
        raise TypeError("a secret is never copied")


def refuse_copy(name: str) -> Callable[..., Any]:
    """For ``__reduce__``, ``__copy__`` and ``__deepcopy__`` of objects that hold a secret."""

    def refuse(*_args: Any) -> Any:
        raise TypeError(f"{name} holds a secret and is never copied or pickled")

    return refuse
