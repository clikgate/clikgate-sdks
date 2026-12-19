"""What a person reads in an HTML document, and where its links go. Not a sanitiser."""

from __future__ import annotations

import re
from typing import List, NamedTuple, Optional, Set, Tuple

_NAMED = {
    "amp": "&",
    "lt": "<",
    "gt": ">",
    "quot": '"',
    "apos": "'",
    "nbsp": "\xa0",
    "shy": "\xad",
    "zwnj": "\u200c",
    "zwj": "\u200d",
}
_REFERENCE = re.compile(r"&(?:#([0-9]{1,8});?|#[xX]([0-9A-Fa-f]{1,7});?|(amp|lt|gt|quot|apos|nbsp|shy|zwnj|zwj);)")
#: Tags that join what is around them; every other one is a line break
_INLINE = re.compile("a|abbr|b|bdi|bdo|big|code|em|font|i|mark|s|small|span|strong|sub|sup|tt|u|wbr")
BLANK = " \t\n\f\r"
_TAG_NAME = re.compile("[^ \t\n\f\r/>]*")
_BETWEEN = re.compile("[ \t\n\f\r/]*")
#: A "=" in the first place belongs to the name
_ATTRIBUTE = re.compile("[^>][^ \t\n\f\r/>=]*")
_SPACES = re.compile("[ \t\n\f\r]*")
_UNQUOTED = re.compile("[^ \t\n\f\r>]*")
_COMMENT_END = re.compile("--!?>")
_RAW_END = {name: re.compile(f"</{name}(?=[ \t\n\f\r/>])", re.IGNORECASE | re.ASCII) for name in ("style", "script")}
ASCII_LOWER = {upper: upper + 32 for upper in range(0x41, 0x5B)}


class HtmlRest(NamedTuple):
    """What a reader doesn't see."""

    #: Every tag without its quoted ``alt`` and ``title`` (a closing tag whole), and what stands in a ``style`` or ``script``
    elsewhere: List[str]
    comments: List[str]


def _read_references(text: str) -> str:
    def one(match: re.Match[str]) -> str:
        if match[3] is not None:
            return _NAMED[match[3]]
        point = int(match[1]) if match[1] is not None else int(match[2], 16)
        if point in (9, 10, 13):
            return chr(point)
        return "\ufffd" if point < 0x20 or point > 0x10FFFF or 0xD800 <= point <= 0xDFFF else chr(point)

    return _REFERENCE.sub(one, text) if "&" in text else text


def _is_letter(char: str) -> bool:
    return char.isascii() and char.isalpha()


def _attributes(html: str, start: int, at: int, closing: bool, rest: Optional[HtmlRest]) -> Tuple[List[Tuple[str, str]], int]:
    """The attributes of a tag that begins at ``start`` and whose name ends at ``at``, the first of each name, and where
    the tag ends. ``rest`` gets the tag without its quoted ``alt`` and ``title``, a closing
    tag whole."""
    found: List[Tuple[str, str]] = []
    seen: Set[str] = set()
    length = len(html)
    while True:
        at = _BETWEEN.match(html, at).end()  # type: ignore[union-attr]
        if at >= length or html[at] == ">":
            if rest is not None:
                rest.elsewhere.append(html[start:at])
            return found, at
        match = _ATTRIBUTE.match(html, at)
        assert match is not None
        name = match[0].translate(ASCII_LOWER)
        at = _SPACES.match(html, match.end()).end()  # type: ignore[union-attr]
        value = ""
        if html.startswith("=", at):
            at = _SPACES.match(html, at + 1).end()  # type: ignore[union-attr]
            quote = html[at : at + 1]
            if quote in ('"', "'"):
                end = html.find(quote, at + 1)
                end = length if end < 0 else end
                if rest is not None and not closing and name in ("alt", "title"):
                    rest.elsewhere.append(html[start:at])
                    start = end
                value, at = html[at + 1 : end], end + 1
            else:
                unquoted = _UNQUOTED.match(html, at)
                assert unquoted is not None
                value, at = unquoted[0], unquoted.end()
        if name not in seen:
            seen.add(name)
            found.append((name, value))


def read_html(html: str, rest: Optional[HtmlRest] = None) -> Tuple[List[str], List[str]]:
    """The texts and the ``href``s of an HTML document, the way a browser splits it into tags and text: each ``alt`` and
    ``title``, then the text between the tags as the last one (there always is one). ``rest`` gets the rest."""
    texts: List[str] = []
    hrefs: List[str] = []
    body: List[str] = []
    length = len(html)
    at = 0
    while at < length:
        start = html.find("<", at)
        start = length if start < 0 else start
        if start > at:
            body.append(_read_references(html[at:start]))
        if start >= length:
            break
        if html.startswith("<!--", start):
            # "<!-->" and "<!--->" are whole comments, and "--!>" ends one too
            if html.startswith(">", start + 4):
                at = start + 5
            elif html.startswith("->", start + 4):
                at = start + 6
            else:
                ended = _COMMENT_END.search(html, start + 4)
                at = length if ended is None else ended.end()
                if rest is not None:
                    rest.comments.append(html[start:at])
            continue
        closing = html.startswith("/", start + 1)
        named = _is_letter(html[start + 1 + closing : start + 2 + closing])
        if html[start + 1 : start + 2] in ("!", "?") or (closing and not named):
            end = html.find(">", start + 1)
            at = length if end < 0 else end + 1
            if rest is not None:
                rest.elsewhere.append(html[start:at])
            continue
        if not named:
            body.append("<")
            at = start + 1
            continue
        tag = _TAG_NAME.match(html, start + 1 + closing)
        assert tag is not None
        name = tag[0].translate(ASCII_LOWER)
        attributes, end = _attributes(html, start, tag.end(), closing, rest)
        for attribute, value in [] if closing else attributes:
            if attribute == "href":
                hrefs.append(_read_references(value))
            elif attribute in ("alt", "title"):
                texts.append(_read_references(value))
        at = end + 1
        if not _INLINE.fullmatch(name):
            body.append("\n")
        if not closing and name in _RAW_END:
            raw_end = _RAW_END[name].search(html, at)
            raw = at
            at = length if raw_end is None else raw_end.start()
            if rest is not None:
                rest.elsewhere.append(html[raw:at])
    texts.append("".join(body))
    return texts, hrefs
