"""The text rules on a message's content, before it is filled: with message signing on, a message that asks for a secret
or leads to a web address that isn't the organisation's isn't sent, whoever wrote it. The rules and their settings are the
signer's own."""

from __future__ import annotations

import re
from typing import Any, List, Optional, Sequence

from clikgate.signing._core.address import domain_allowed, is_clikgate_link_host, under_domain
from clikgate.signing._core.text import blocked_words, contact_allowances, contact_details, fold, prepare_text, secret_requests

from ._fill import STYLES, Variable
from ._html import ASCII_LOWER, BLANK, read_html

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
        name = host.translate(ASCII_LOWER)
        if domain_allowed(name, rules.web_domains) or is_clikgate_link_host(name):
            return True
        return any(under_domain(name, item["host"]) for item in rules.web_link_domains)

    def address_allowed(value: str) -> bool:
        address = value.strip(BLANK)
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
        more, hrefs = read_html(marked(html))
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
