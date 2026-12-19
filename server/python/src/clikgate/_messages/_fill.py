"""Filling a message's variables (``messages.fill``). A pure function with one job that must not go wrong: a customer's
text stays text wherever it is put. No error here holds the content or a value."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Mapping, NamedTuple, Optional, Sequence, Set

from clikgate._errors import MissingVariablesError, local_error
from clikgate.signing._core.data import MARKS as _ACCENTS
from clikgate.signing._core.text import DisplayOrders, contact_allowances, contact_details, fold, prepare_text

from ._html import HtmlRest, read_html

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
_SCHEME_OR_WWW = re.compile(r"://|www\.", re.IGNORECASE | re.ASCII)
_OCTET = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])"
#: ``192.0.2.7``, also with a port or a path. Not ``2.5``, ``1.250.000.000``, ``v1.2.3.4`` or five groups. Read in a folded text
_IPV4 = re.compile(rf"(?<![0-9a-z])(?<![0-9a-z]\.){_OCTET}(?:\.{_OCTET}){{3}}(?![0-9a-z]|\.[0-9])")
#: What an HTML content begins right before a variable: a tag ("<", "</") or a character reference ("&", "&#4")
_TAG_BEGUN = re.compile(r"<(/?)\Z")
_REFERENCE_BEGUN = re.compile(r"&([#0-9A-Za-z]*)\Z")

_DIRECTIONS = re.compile("[\u202a-\u202e\u2066-\u2069]")
_CONTROLS = re.compile("[\x00-\x1f\x7f-\x9f\u2028\u2029]+")
_CONTROLS_BUT_TAB_AND_LF = re.compile("[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]")
#: What stands around a variable's name while a content is judged. The content itself is rid of it first
_MARK = "\x01"
#: A value that could end the comment it stands in, alone or with what is next to it: "-->", "--!>", "<!-->" or "<!--->"
_ENDS_COMMENT = re.compile(r"\A[-!]|--|-\Z")
_NAMES = re.compile("\x01([^\x01]*)\x01")
#: What a reader sees between two spaces
_PIECE = re.compile("[^ \t\r\n\xa0\u2028\u2029]+")
_NOTHING_ALLOWED = contact_allowances([], [])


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
    return None if len(text) > _MAX_TEXT or _holds_link(text) or not _written(text, "line") else text


def _has_web_address(text: str) -> bool:
    """True when a mail or phone program would make a link of a part of it, also with look-alike letters or another full
    stop."""
    if "." not in text and text.isascii():
        return False
    # Many programs end a link where another script begins: "bad.com" in "bad.comж"
    latin = _only_ascii(text)
    return bool(_IPV4.search(latin)) or _finds_web_address(text) or (latin != text and _finds_web_address(latin))


def _finds_web_address(text: str) -> bool:
    prepared = prepare_text(text)
    # Only the text as it stands: not the orders a screen shows a right-to-left text in
    prepared.orders = DisplayOrders([], [])
    return any(found["kind"] == "web_address" for found in contact_details(prepared, _NOTHING_ALLOWED))


def _only_ascii(text: str) -> str:
    """The text folded, without its accents, and with a space for every character that still isn't ASCII."""
    return "".join(char if char.isascii() else " " for char in fold(text) if char.isascii() or ord(char) not in _ACCENTS)


def _shut(html: str) -> str:
    """The content's HTML right before a variable, so that the value can't finish what it began."""
    return _REFERENCE_BEGUN.sub(r"&amp;\1", _TAG_BEGUN.sub(r"&lt;\1", html))


def _holds_link(text: str) -> bool:
    """A link, as it is or once what the cleaning takes away is gone ("www", a direction mark, ".")."""
    if _SCHEME_OR_WWW.search(text) or _SCHEME_OR_WWW.search(_CONTROLS.sub("", _DIRECTIONS.sub("", text))) or _has_web_address(text):
        return True
    cleaned = _written(text, "text")
    return cleaned != text and _has_web_address(cleaned)


class _Resolved(NamedTuple):
    """What stands for a variable: its value, else its fallback (``given`` is then False), else None."""

    text: Optional[str]
    given: bool


#: How often the pieces of a content are read before its values are given up
_MAX_PASSES = 20


class Filler:
    """One set of variables and values, for one or several contents. Each value is read and judged once."""

    __slots__ = ("_missing", "_pattern", "_resolved", "_values", "_variables")

    def __init__(self, variables: Sequence[Variable], values: Optional[Mapping[str, Any]], style: str) -> None:
        self._pattern = STYLES[style]
        self._variables = {item.name: item for item in variables}
        self._values: Mapping[str, Any] = values if isinstance(values, Mapping) else {}
        self._resolved: Dict[str, _Resolved] = {}
        self._missing: Dict[str, None] = {}

    def _value(self, name: str) -> _Resolved:
        if name not in self._resolved:
            variable = self._variables[name]
            found = _usable(self._values.get(name) if variable.source == "server" else variable.value, variable.kind)
            self._resolved[name] = self._fallback(name) if found is None else _Resolved(found, True)
        return self._resolved[name]

    def _fallback(self, name: str) -> _Resolved:
        variable = self._variables[name]
        return _Resolved(None if variable.kind == "link" else variable.fallback, False)

    def value(self, name: str) -> str:
        """One variable, as one line. What is missing is noted, and left empty."""
        return self._put(name, "line", False)

    def _put(self, name: str, format: str, refused: bool) -> str:
        text = (self._fallback(name) if refused else self._value(name)).text
        if text is None:
            self._missing[name] = None
            return ""
        return _written(text, format)

    def fill(self, content: str, format: str) -> str:
        """The content with its variables filled."""
        # Text and names by turns: the names are the odd ones. What is filled in is never read again
        parts: List[str] = []
        start = 0
        for match in self._pattern.finditer(content):
            if match[1] not in self._variables:
                continue
            before = content[start : match.start()]
            parts += [_shut(before) if format == "html" else before, match[1]]
            start = match.end()
        parts.append(content[start:])
        refused = self._refused(parts, format)
        return "".join(self._put(part, format, part in refused) if i % 2 else part for i, part in enumerate(parts))

    def _refused(self, parts: List[str], format: str) -> Set[str]:
        """The names whose values can't be used in this content: those that make a link, together or with the text next to
        them ("bad" and ".com" in ``{{a}}{{b}}``), and in HTML those that don't stand in text or a quoted ``alt`` or
        ``title``, or could end a comment. Their fallbacks take their place in all of it."""
        refused: Set[str] = set()

        def is_given(name: str) -> bool:
            return name not in refused and self._variables[name].kind == "text" and self._value(name).given

        names = parts[1::2]
        if not any(is_given(name) for name in names):
            return refused
        marked = "".join(f"{_MARK}{part}{_MARK}" if i % 2 else part.replace(_MARK, "") for i, part in enumerate(parts))
        if format == "html":
            # `alt` and `title` come first and are left out: each value was judged by itself
            rest = HtmlRest([], [])
            marked = read_html(marked, rest)[0][-1]
            refused |= {name for text in rest.elsewhere for name in _NAMES.findall(text) if is_given(name)}
            commented = {name for text in rest.comments for name in _NAMES.findall(text) if is_given(name)}
            refused |= {name for name in commented if _ENDS_COMMENT.search(_written(self._value(name).text or "", "text"))}

        pieces = [found.split(_MARK) for found in dict.fromkeys(_PIECE.findall(marked)) if _MARK in found]
        holding: Dict[str, Set[int]] = {}
        for at, piece in enumerate(pieces):
            for name in piece[1::2]:
                holding.setdefault(name, set()).add(at)
        # In order, then again from the first, until a pass changes nothing; a piece is read again only when a value in it changed
        due = [True] * len(pieces)
        for _ in range(_MAX_PASSES):
            changed = False
            for at, piece in enumerate(pieces):
                if not due[at]:
                    continue
                due[at] = False
                given = {name for name in piece[1::2] if is_given(name)}
                if not given or not _holds_link("".join(self._shown(p, p in refused) if i % 2 else p for i, p in enumerate(piece))):
                    continue
                refused |= given
                for name in given:
                    for place in holding[name]:
                        due[place] = True
                changed = True
            if not changed:
                return refused
        # A chain this long is nobody's message: no value of the content is used, in an `alt` either
        return {name for name in names if self._variables[name].kind == "text"}

    def _shown(self, name: str, refused: bool) -> str:
        """A variable as a reader sees it."""
        if self._variables[name].kind == "link":
            return "https://"
        return _written((self._fallback(name) if refused else self._value(name)).text or "", "text")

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
