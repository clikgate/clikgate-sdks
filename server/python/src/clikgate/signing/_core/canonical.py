"""Canonical JSON: the one byte form of every signed document.

Whoever makes a document writes it with :func:`canonicalize`; the signer reads it with :func:`parse_canonical`, which
accepts exactly the text the writer produces and nothing else. Integers come back as ``int``, decimals as
``decimal.Decimal``; a float is never printed by guesswork."""

from __future__ import annotations

import math
import re
from decimal import Decimal
from typing import Any, Dict, List, Optional, Union

from ._util import is_well_formed

MAX_CANONICAL_BYTES = 1_048_576
MAX_CANONICAL_DEPTH = 32
MAX_CANONICAL_INTEGER = 9_007_199_254_740_991

CanonicalValue = Any


class CanonicalError(ValueError):
    """Not canonical JSON. ``code`` is one of the reader's or writer's codes."""

    def __init__(self, code: str, offset: int = -1) -> None:
        super().__init__(f"not canonical JSON: {code} at {offset}" if offset >= 0 else f"not canonical JSON: {code}")
        self.code = code
        self.offset = offset


_NUMBER = re.compile(r"-?(0|[1-9][0-9]*)(\.[0-9]*[1-9])?")


def is_canonical_number(literal: str) -> bool:
    """An integer from -(2^53 - 1) to 2^53 - 1, or a decimal with at most 15 significant digits and a size of at
    least 0.000001."""
    if _NUMBER.fullmatch(literal) is None:
        return False
    unsigned = literal[1:] if literal.startswith("-") else literal
    point = unsigned.find(".")
    if point < 0:
        if unsigned == "0":
            return not literal.startswith("-")
        if len(unsigned) > 16:
            return False
        return len(unsigned) < 16 or unsigned <= str(MAX_CANONICAL_INTEGER)
    whole = unsigned[:point]
    fraction = unsigned[point + 1 :]
    if whole == "0":
        zeros = len(fraction) - len(fraction.lstrip("0"))
        if zeros > 5:
            return False
        return len(fraction) - zeros <= 15
    return len(whole) + len(fraction) <= 15


def canonical_number(value: Union[int, float, Decimal]) -> Optional[str]:
    """The canonical text of a number, or None when it has none."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        text = str(value)
    else:
        if isinstance(value, float):
            if not math.isfinite(value):
                return None
            number = Decimal(repr(value))
        else:
            number = value
        if not number.is_finite() or (number.is_zero() and number.is_signed()):
            return None
        text = format(number, "f")
        if "." in text:
            text = text.rstrip("0").rstrip(".")
        if text == "-0":
            return None
    return text if is_canonical_number(text) else None


def _write_string(text: str, key: bool) -> str:
    out = ['"']
    for char in text:
        code = ord(char)
        if key and code > 0xD7FF:
            raise CanonicalError("invalid_key")
        if char == '"':
            out.append('\\"')
        elif char == "\\":
            out.append("\\\\")
        elif char == "\n":
            out.append("\\n")
        elif char == "\r":
            out.append("\\r")
        elif char == "\t":
            out.append("\\t")
        elif code < 0x20:
            raise CanonicalError("invalid_string")
        else:
            out.append(char)
    out.append('"')
    return "".join(out)


def _write(value: Any, depth: int) -> str:
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, str):
        if not is_well_formed(value):
            raise CanonicalError("invalid_unicode")
        return _write_string(value, False)
    if isinstance(value, (int, float, Decimal)):
        literal = canonical_number(value)
        if literal is None:
            raise CanonicalError("invalid_number")
        return literal
    if not isinstance(value, (list, dict)):
        raise CanonicalError("unsupported_value")
    if depth >= MAX_CANONICAL_DEPTH:
        raise CanonicalError("too_deep")
    if isinstance(value, list):
        return "[" + ",".join(_write(item, depth + 1) for item in value) + "]"
    if any(not isinstance(key, str) for key in value):
        raise CanonicalError("unsupported_value")
    # Keys hold nothing above U+D7FF, so code point order is the profile's order
    parts = []
    for key in sorted(value):
        if not is_well_formed(key):
            raise CanonicalError("invalid_unicode")
        parts.append(f"{_write_string(key, True)}:{_write(value[key], depth + 1)}")
    return "{" + ",".join(parts) + "}"


def canonicalize(value: Any) -> str:
    """The canonical text of a JSON value (``None``, bools, ``int``, ``Decimal``, ``str``, lists, dicts with text
    keys). Raises :class:`CanonicalError` for anything that has no canonical form."""
    text = _write(value, 0)
    if len(text.encode("utf-8")) > MAX_CANONICAL_BYTES:
        raise CanonicalError("too_large")
    return text


def canonical_bytes(value: Any) -> bytes:
    return canonicalize(value).encode("utf-8")


_ESCAPES = {'"': '"', "\\": "\\", "n": "\n", "r": "\r", "t": "\t"}
_NUMBER_CHARS = frozenset("0123456789+-.eE")


class _Parser:
    def __init__(self, text: str) -> None:
        self.text = text
        self.at = 0
        self.length = len(text)

    def peek(self) -> Optional[str]:
        return self.text[self.at] if self.at < self.length else None

    def parse(self) -> Any:
        value = self.value(1)
        if self.at != self.length:
            raise CanonicalError("unexpected_character", self.at)
        return value

    def value(self, depth: int) -> Any:
        char = self.peek()
        if char is None:
            raise CanonicalError("unexpected_end", self.at)
        if char == "{":
            return self.object(depth)
        if char == "[":
            return self.array(depth)
        if char == '"':
            return self.string(False)
        if char == "t":
            return self.literal("true", True)
        if char == "f":
            return self.literal("false", False)
        if char == "n":
            return self.literal("null", None)
        if char == "-" or "0" <= char <= "9":
            return self.number()
        raise CanonicalError("unexpected_character", self.at)

    def literal(self, word: str, value: Any) -> Any:
        for index, expected in enumerate(word):
            if self.at + index >= self.length:
                raise CanonicalError("unexpected_end", self.at + index)
            if self.text[self.at + index] != expected:
                raise CanonicalError("unexpected_character", self.at + index)
        self.at += len(word)
        return value

    def number(self) -> Union[int, Decimal]:
        start = self.at
        while self.at < self.length and self.text[self.at] in _NUMBER_CHARS:
            self.at += 1
        literal = self.text[start : self.at]
        if not is_canonical_number(literal):
            raise CanonicalError("invalid_number", start)
        return Decimal(literal) if "." in literal else int(literal)

    def string(self, key: bool) -> str:
        start = self.at
        self.at += 1
        out: List[str] = []
        begin = self.at
        while True:
            if self.at >= self.length:
                raise CanonicalError("unexpected_end", self.at)
            char = self.text[self.at]
            if char == '"':
                break
            code = ord(char)
            if key and code > 0xD7FF:
                raise CanonicalError("invalid_key", start)
            if code < 0x20:
                raise CanonicalError("invalid_string", self.at)
            if char == "\\":
                out.append(self.text[begin : self.at])
                if self.at + 1 >= self.length:
                    raise CanonicalError("unexpected_end", self.at + 1)
                escape = _ESCAPES.get(self.text[self.at + 1])
                if escape is None:
                    raise CanonicalError("invalid_string", self.at)
                out.append(escape)
                self.at += 2
                begin = self.at
            else:
                self.at += 1
        out.append(self.text[begin : self.at])
        self.at += 1
        return "".join(out)

    def array(self, depth: int) -> List[Any]:
        if depth > MAX_CANONICAL_DEPTH:
            raise CanonicalError("too_deep", self.at)
        self.at += 1
        out: List[Any] = []
        if self.peek() == "]":
            self.at += 1
            return out
        while True:
            out.append(self.value(depth + 1))
            char = self.peek()
            if char == ",":
                self.at += 1
            elif char == "]":
                self.at += 1
                return out
            else:
                raise CanonicalError("unexpected_end" if char is None else "unexpected_character", self.at)

    def object(self, depth: int) -> Dict[str, Any]:
        if depth > MAX_CANONICAL_DEPTH:
            raise CanonicalError("too_deep", self.at)
        self.at += 1
        out: Dict[str, Any] = {}
        if self.peek() == "}":
            self.at += 1
            return out
        previous: Optional[str] = None
        while True:
            key_at = self.at
            quote = self.peek()
            if quote is None:
                raise CanonicalError("unexpected_end", self.at)
            if quote != '"':
                raise CanonicalError("unexpected_character", self.at)
            key = self.string(True)
            if previous is not None:
                if key == previous:
                    raise CanonicalError("duplicate_key", key_at)
                if key < previous:
                    raise CanonicalError("unsorted_keys", key_at)
            previous = key
            colon = self.peek()
            if colon is None:
                raise CanonicalError("unexpected_end", self.at)
            if colon != ":":
                raise CanonicalError("unexpected_character", self.at)
            self.at += 1
            out[key] = self.value(depth + 1)
            char = self.peek()
            if char == ",":
                self.at += 1
            elif char == "}":
                self.at += 1
                return out
            else:
                raise CanonicalError("unexpected_end" if char is None else "unexpected_character", self.at)


def parse_canonical(data: Union[str, bytes]) -> Any:
    """Reads canonical JSON strictly: returns the value only when ``data`` is exactly what :func:`canonicalize`
    writes for it. Bytes are strict UTF-8; a byte order mark is not accepted."""
    if isinstance(data, str):
        if len(data.encode("utf-8", "surrogatepass")) > MAX_CANONICAL_BYTES:
            raise CanonicalError("too_large")
        if not is_well_formed(data):
            raise CanonicalError("invalid_unicode")
        text = data
    else:
        if len(data) > MAX_CANONICAL_BYTES:
            raise CanonicalError("too_large")
        try:
            text = bytes(data).decode("utf-8")
        except UnicodeDecodeError:
            raise CanonicalError("invalid_unicode") from None
    return _Parser(text).parse()


def is_canonical_object(value: Any) -> bool:
    return isinstance(value, dict)
