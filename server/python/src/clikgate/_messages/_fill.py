"""Filling a message's variables (``messages.fill``). A pure function with one job that must not go wrong: a customer's
text stays text wherever it is put. No error here holds the content or a value."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Mapping, NamedTuple, Optional, Sequence

from clikgate._errors import MissingVariablesError, local_error

_NAME = "[A-Za-z][A-Za-z0-9_]{0,39}"
STYLES: Dict[str, re.Pattern[str]] = {
    "{{ }}": re.compile(r"\{\{[ \t]*(" + _NAME + r")[ \t]*\}\}"),
    "{ }": re.compile(r"\{[ \t]*(" + _NAME + r")[ \t]*\}"),
    "*| |*": re.compile(r"\*\|[ \t]*(" + _NAME + r")[ \t]*\|\*"),
    "% %": re.compile("%(" + _NAME + ")%"),
}
VARIABLE_NAME = re.compile(_NAME)
_FORMATS = ("html", "text", "line")
_ENDS = " \t\r\n"
_MAX_TEXT = 1000
_MAX_LINK = 2048
#: More digits than any text may have characters. Checked first: Python refuses to write very long numbers
_MAX_NUMBER = 10**_MAX_TEXT
_LINK = re.compile(r"https://[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::[0-9]{1,5})?(?:[/?#][!-~]*)?")
_LINK_REFUSED = re.compile(r"[\"'<>\\`{}|^]")
_HOLDS_LINK = re.compile(r"://|www\.", re.IGNORECASE | re.ASCII)

_DIRECTIONS = re.compile("[\u202a-\u202e\u2066-\u2069]")
_CONTROLS = re.compile("[\x00-\x1f\x7f-\x9f\u2028\u2029]+")
_CONTROLS_BUT_TAB_AND_LF = re.compile("[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]")


class Variable(NamedTuple):
    """A variable of a content, as it was read."""

    name: str
    source: str
    kind: str
    fallback: Optional[str]
    value: Any


def plain(value: Any) -> Optional[str]:
    """The plain text of a string. A subclass (an "already safe" HTML text) can change what ``replace`` does, so its
    text is taken first. None when it isn't a string."""
    return str.__str__(value) if isinstance(value, str) else None


def is_style(value: Any) -> bool:
    return isinstance(value, str) and value in STYLES


def _written(value: str, format: str) -> str:
    """A value or fallback as it is written in ``format``."""
    text = _DIRECTIONS.sub("", value)
    if format == "line":
        return _CONTROLS.sub(" ", text).strip(_ENDS)
    text = _CONTROLS_BUT_TAB_AND_LF.sub("", text.replace("\r\n", "\n").replace("\r", "\n"))
    if format == "text":
        return text
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;").replace("'", "&#39;")


def _usable(value: Any, kind: str) -> Optional[str]:
    """A value that can be used, trimmed; None when it counts as missing."""
    text = plain(value)
    if text is not None:
        text = text.strip(_ENDS)
    elif isinstance(value, int) and not isinstance(value, bool) and -_MAX_NUMBER < value < _MAX_NUMBER:
        text = int.__repr__(value)
    if not text:
        return None
    if kind == "link":
        return text if len(text) <= _MAX_LINK and _LINK.fullmatch(text) and not _LINK_REFUSED.search(text) else None
    if len(text) > _MAX_TEXT or _HOLDS_LINK.search(text):
        return None
    # What the cleaning takes away must not have hidden a link ("www", a direction mark, ".")
    if _HOLDS_LINK.search(_CONTROLS.sub("", _DIRECTIONS.sub("", text))):
        return None
    return text if _written(text, "line") else None


class Filler:
    """One set of variables and values, for one or several contents. Each value is read and judged once."""

    __slots__ = ("_missing", "_pattern", "_resolved", "_values", "_variables")

    def __init__(self, variables: Sequence[Variable], values: Optional[Mapping[str, Any]], style: str) -> None:
        self._pattern = STYLES[style]
        self._variables = {item.name: item for item in variables}
        self._values: Mapping[str, Any] = values if isinstance(values, Mapping) else {}
        self._resolved: Dict[str, Optional[str]] = {}
        self._missing: Dict[str, None] = {}

    def _value(self, name: str) -> Optional[str]:
        if name not in self._resolved:
            variable = self._variables[name]
            found = _usable(self._values.get(name) if variable.source == "server" else variable.value, variable.kind)
            if found is None and variable.kind != "link":
                found = variable.fallback
            self._resolved[name] = found
        return self._resolved[name]

    def value(self, name: str, format: str = "line") -> str:
        """One variable. What is missing is noted, and left empty."""
        found = self._value(name)
        if found is None:
            self._missing[name] = None
            return ""
        return _written(found, format)

    def fill(self, content: str, format: str) -> str:
        """The content with its variables filled."""
        # A function as the replacement: nothing in a value is read as a pattern, and nothing filled in is read again
        return self._pattern.sub(lambda m: self.value(m[1], format) if m[1] in self._variables else m[0], content)

    def all(self) -> Dict[str, str]:
        """Every variable by name, each as one line."""
        return {name: self.value(name) for name in self._variables}

    @property
    def missing(self) -> List[str]:
        """The names whose value is missing, in order of first use."""
        return list(self._missing)


def _read_variables(variables: Any) -> List[Variable]:
    if isinstance(variables, (str, bytes, Mapping)) or not isinstance(variables, Sequence):
        raise local_error("invalid_argument", "variables must be a list.", "variables")
    out: List[Variable] = []
    for item in variables:
        given: Mapping[str, Any] = item if isinstance(item, Mapping) else {}
        name, fallback = given.get("name"), given.get("fallback")
        kind, source = given.get("kind") or "text", given.get("source") or "server"
        if (
            not isinstance(name, str)
            or kind not in ("text", "link")
            or source not in ("server", "clikgate")
            or not (fallback is None or isinstance(fallback, str))
        ):
            raise local_error("invalid_argument", "Each variable needs a name, and a known source, kind and fallback.", "variables")
        out.append(Variable(name, source, kind, plain(fallback), given.get("value")))
    return out


def fill(content: Any, values: Any, variables: Any, style: Any, format: Any) -> str:
    """``messages.fill`` with everything given."""
    text = plain(content)
    if text is None:
        raise local_error("invalid_argument", "The content must be a string.", "content")
    if format not in _FORMATS:
        raise local_error("invalid_argument", "Say where the content goes: format 'html', 'text' or 'line'.", "format")
    if not is_style(style):
        raise local_error("invalid_argument", "The style must be '{{ }}', '{ }', '*| |*' or '% %'.", "style")
    filler = Filler(_read_variables(variables), values, style)
    out = filler.fill(text, format)
    if filler.missing:
        raise MissingVariablesError(filler.missing)
    return out
