"""The text rules on a message's content, before it is filled: with message signing on, a message that asks for a secret
or leads to a web address that isn't the organisation's isn't sent, whoever wrote it. The rules and their settings are the
signer's own."""

from __future__ import annotations

import re
from typing import Any, List, Optional, Sequence, Set, Tuple

from clikgate.signing._core.address import domain_allowed, is_clikgate_link_host, under_domain
from clikgate.signing._core.text import blocked_words, contact_allowances, contact_details, fold, prepare_text, secret_requests

from ._fill import STYLES, Variable

# What stands for a variable while the content is read: a `text` variable's number between two of the first mark, or the
# second one for a `link` variable. Both are controls that the content itself is rid of first
_TEXT_MARK = "\x01"
_LINK_MARK = "\x02"
_MARKS = re.compile("[\x01\x02]")
_MARKED_TEXT = re.compile("\x01([0-9]+)\x01")
_ADDRESS = re.compile(r"https://([A-Za-z0-9.-]+)(?:[/?#][^\x00-\x20\x7f\\]*)?", re.IGNORECASE | re.ASCII)
_CONTACT = re.compile(r"(?:mailto|tel|sms):", re.IGNORECASE | re.ASCII)
_WEB = re.compile(r"https?:", re.IGNORECASE | re.ASCII)
#: A variable in a run without spaces after "://"
_IN_ADDRESS = re.compile("://[^ \t\r\n\xa0\u2028\u2029]*")
_AFTER_HOST = re.compile("[/?#].*|[.,;:!?)\\]}'\"\xbb\u201d\u2019]*", re.DOTALL)
_FOUND = re.compile(r"(?:(.*?)://)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(.*)", re.DOTALL)
_WORD = re.compile("[^ \t\r\n]+")
_NOT_ASCII = re.compile("[^\x00-\x7f]")
_EVERY_ADDRESS = contact_allowances([], [])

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
_BLANK = " \t\n\f\r"
_TAG_NAME = re.compile("[^ \t\n\f\r/>]*")
_BETWEEN = re.compile("[ \t\n\f\r/]*")
#: A "=" in the first place belongs to the name
_ATTRIBUTE = re.compile("[^>][^ \t\n\f\r/>=]*")
_SPACES = re.compile("[ \t\n\f\r]*")
_UNQUOTED = re.compile("[^ \t\n\f\r>]*")
_COMMENT_END = re.compile("--!?>")
_RAW_END = {name: re.compile(f"</{name}(?=[ \t\n\f\r/>])", re.IGNORECASE | re.ASCII) for name in ("style", "script")}
_ASCII_LOWER = {upper: upper + 32 for upper in range(0x41, 0x5B)}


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


def _attributes(html: str, at: int) -> Tuple[List[Tuple[str, str]], int]:
    """The attributes of a tag whose name ends at ``at``, the first of each name, and where the tag ends."""
    found: List[Tuple[str, str]] = []
    seen: Set[str] = set()
    length = len(html)
    while True:
        at = _BETWEEN.match(html, at).end()  # type: ignore[union-attr]
        if at >= length or html[at] == ">":
            return found, at
        match = _ATTRIBUTE.match(html, at)
        assert match is not None
        name = match[0].translate(_ASCII_LOWER)
        at = _SPACES.match(html, match.end()).end()  # type: ignore[union-attr]
        value = ""
        if html.startswith("=", at):
            at = _SPACES.match(html, at + 1).end()  # type: ignore[union-attr]
            quote = html[at : at + 1]
            if quote in ('"', "'"):
                end = html.find(quote, at + 1)
                end = length if end < 0 else end
                value, at = html[at + 1 : end], end + 1
            else:
                unquoted = _UNQUOTED.match(html, at)
                assert unquoted is not None
                value, at = unquoted[0], unquoted.end()
        if name not in seen:
            seen.add(name)
            found.append((name, value))


def _read_html(html: str) -> Tuple[List[str], List[str]]:
    """The texts and the ``href``s of an HTML document, the way a browser splits it into tags and text."""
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
            continue
        closing = html.startswith("/", start + 1)
        named = _is_letter(html[start + 1 + closing : start + 2 + closing])
        if html[start + 1 : start + 2] in ("!", "?") or (closing and not named):
            end = html.find(">", start + 1)
            at = length if end < 0 else end + 1
            continue
        if not named:
            body.append("<")
            at = start + 1
            continue
        tag = _TAG_NAME.match(html, start + 1 + closing)
        assert tag is not None
        name = tag[0].translate(_ASCII_LOWER)
        attributes, end = _attributes(html, tag.end())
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
            at = length if raw_end is None else raw_end.start()
    texts.append("".join(body))
    return texts, hrefs


def _hosts_in(text: Any) -> List[Optional[str]]:
    """The hosts of the web addresses in a text; None stands for one that can't be read as ``https`` on a plain host."""
    out: List[Optional[str]] = []
    for found in contact_details(text, _EVERY_ADDRESS):
        if found["kind"] != "web_address":
            continue
        match = _FOUND.fullmatch(found["value"])
        good = match is not None and match[1] in (None, "https") and _AFTER_HOST.fullmatch(match[3]) is not None
        out.append(match[2] if good and match is not None else None)
    return out


def _has_look_alike_host(text: str) -> bool:
    """True for a text with a host that only reads as it does because look-alike letters were taken for Latin ones: it
    looks like the organisation's host and is another one."""
    for word in _WORD.findall(text):
        if word.isascii() or "." not in fold(word):
            continue
        written = set(_hosts_in(_NOT_ASCII.sub(" ", word)))
        if any(host not in written for host in _hosts_in(word)):
            return True
    return False


def refused_content(
    rules: Any,
    texts: Sequence[Optional[str]],
    html: Optional[str],
    deep_link: Optional[str],
    variables: Sequence[Variable],
    style: str,
) -> Optional[str]:
    """``content_refused``, ``link_not_allowed``, or None when the rules have nothing against it."""
    index = {item.name: number for number, item in enumerate(variables)}

    def one(match: re.Match[str]) -> str:
        number = index.get(match[1])
        if number is None:
            return match[0]
        return _LINK_MARK if variables[number].kind == "link" else f"{_TEXT_MARK}{number}{_TEXT_MARK}"

    def marked(content: str) -> str:
        return STYLES[style].sub(one, _MARKS.sub("", content))

    def host_allowed(host: str) -> bool:
        name = host.translate(_ASCII_LOWER)
        if domain_allowed(name, rules.web_domains) or is_clikgate_link_host(name):
            return True
        return any(under_domain(name, item["host"]) for item in rules.web_link_domains)

    def address_allowed(value: str) -> bool:
        address = value.strip(_BLANK)
        if address == _LINK_MARK:
            return True
        if _TEXT_MARK in address or _LINK_MARK in address:
            return False
        if address.startswith("#") or _CONTACT.match(address):
            return True
        match = _ADDRESS.fullmatch(address)
        return match is not None and host_allowed(match[1])

    def in_place(match: re.Match[str]) -> str:
        item = variables[int(match[1])]
        value = item.value if item.source == "clikgate" and item.value is not None else item.fallback
        return " " if value is None else str(value)

    read = [marked(item) for item in texts if item]
    hrefs: List[str] = []
    if html:
        more, hrefs = _read_html(marked(html))
        read.extend(more)
    if deep_link is not None and _WEB.match(deep_link):
        hrefs.append(marked(deep_link))
    bad_link = any(not address_allowed(item) for item in hrefs)

    readings: List[str] = []
    for text in read:
        if any(_TEXT_MARK in run or _LINK_MARK in run for run in _IN_ADDRESS.findall(text)):
            bad_link = True
        readings.append(_MARKED_TEXT.sub(" ", text).replace(_LINK_MARK, " "))
        if _TEXT_MARK in text:
            readings.append(_MARKED_TEXT.sub(in_place, text.replace(_LINK_MARK, " ")))
    for reading in dict.fromkeys(readings):
        prepared = prepare_text(reading)
        if (
            prepared.direction == "refused"
            or secret_requests(prepared, rules.text_requests, rules.text_words)
            or blocked_words(prepared, rules.text_words)
        ):
            return "content_refused"
        if not bad_link:
            bad_link = any(host is None or not host_allowed(host) for host in _hosts_in(prepared)) or _has_look_alike_host(reading)
    return "link_not_allowed" if bad_link else None
