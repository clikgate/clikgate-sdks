"""Addresses: one strict reader for web addresses, app paths and app links, and the patterns the settings list.
Anything outside the narrow, unambiguous form is refused, never repaired."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple

from .data import CLIKGATE_LINK_DOMAINS, SHARED_SECOND_LEVELS, SHARED_SUFFIXES

MAX_ADDRESS_LENGTH = 2000

#: ``(value, None)`` when it reads, ``(None, problem)`` when it doesn't.
Read = Tuple[Optional[Dict[str, Any]], Optional[str]]

_UNRESERVED = re.compile(r"[A-Za-z0-9._~-]+")
_PLACEHOLDER = re.compile(r"\{[a-z_]{1,40}\}")
_LABEL = re.compile(r"[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?")
_LAST_LABEL = re.compile(r"[a-z]([a-z0-9-]{0,61}[a-z0-9])?")
_PRINTABLE = re.compile(r"[\x21-\x7e]*")
_NAME = re.compile(r"[A-Za-z0-9._~-]{1,100}")
_WEB_PATH_CHAR = re.compile(r"[A-Za-z0-9._~!$&'()*+,;=:@/-]")
_WEB_VALUE_CHAR = re.compile(r"[A-Za-z0-9._~!$'()*+,;:@/?-]")
_APP_VALUE_CHAR = re.compile(r"[A-Za-z0-9._~+-]")
_HEX2 = re.compile(r"[0-9A-Fa-f]{2}")
_SCHEME = re.compile(r"([a-z][a-z0-9+.-]{0,31}):\/\/")
CUSTOM_ACTION_KEY = re.compile(r"[a-z][a-z0-9_]{0,59}")


def _fail(problem: str) -> Read:
    return None, problem


def is_host(host: str) -> bool:
    """Lowercase ASCII labels joined by dots, at least two, the last one not a number. No IP addresses."""
    if len(host) < 1 or len(host) > 253:
        return False
    labels = host.split(".")
    if len(labels) < 2:
        return False
    return all((_LAST_LABEL if index == len(labels) - 1 else _LABEL).fullmatch(label) is not None for index, label in enumerate(labels))


def _component(text: str, plain: re.Pattern[str], placeholders: bool, not_escaped: str) -> bool:
    data = bytearray()
    i = 0
    while i < len(text):
        char = text[i]
        if char == "%":
            hex_digits = text[i + 1 : i + 3]
            if _HEX2.fullmatch(hex_digits) is None:
                return False
            byte = int(hex_digits, 16)
            if byte < 0x20 or byte == 0x7F or (byte < 0x80 and chr(byte) in not_escaped):
                return False
            data.append(byte)
            i += 3
        elif char == "{" and placeholders:
            match = _PLACEHOLDER.match(text, i)
            if match is None:
                return False
            data.append(0x78)
            i = match.end()
        elif plain.fullmatch(char) is not None:
            data.append(ord(char))
            i += 1
        else:
            return False
    try:
        bytes(data).decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


def _parameters(query: str, plain_value: re.Pattern[str], not_escaped: str) -> Optional[List[Dict[str, str]]]:
    """``name=value&name=value``: each name once. ``not_escaped`` are the characters an escape in a value may not
    stand for."""
    if query == "":
        return None
    out: List[Dict[str, str]] = []
    for pair in query.split("&"):
        equals = pair.find("=")
        name = pair if equals < 0 else pair[:equals]
        value = "" if equals < 0 else pair[equals + 1 :]
        if _NAME.fullmatch(name) is None or any(item["name"] == name for item in out):
            return None
        if not _component(value, plain_value, True, not_escaped):
            return None
        out.append({"name": name, "value": value})
    return out


def _printable(text: str) -> bool:
    return _PRINTABLE.fullmatch(text) is not None


def read_web_address(text: str) -> Read:
    """``https://`` + a host + optional ``/path``, ``?name=value&\u2026`` and ``#fragment``; refused otherwise."""
    # The characters are checked before the length, so the length is always of ASCII characters
    if not _printable(text) or "\\" in text:
        return _fail("characters")
    if len(text) > MAX_ADDRESS_LENGTH:
        return _fail("too_long")
    if not text.startswith("https://"):
        return _fail("not_https")
    rest = text[8:]
    found = re.search(r"[/?#]", rest)
    host_end = -1 if found is None else found.start()
    authority = rest if host_end < 0 else rest[:host_end]
    if "@" in authority:
        return _fail("user")
    if ":" in authority:
        return _fail("port")
    if not is_host(authority):
        return _fail("host")
    tail = "" if host_end < 0 else rest[host_end:]
    fragment: Optional[str] = None
    hash_at = tail.find("#")
    if hash_at >= 0:
        fragment = tail[hash_at + 1 :]
        tail = tail[:hash_at]
        if fragment != "" and _UNRESERVED.fullmatch(fragment) is None:
            return _fail("fragment")
    parameters: List[Dict[str, str]] = []
    question = tail.find("?")
    if question >= 0:
        parsed = _parameters(tail[question + 1 :], _WEB_VALUE_CHAR, "")
        if parsed is None:
            return _fail("parameters")
        parameters = parsed
        tail = tail[:question]
    if tail != "":
        if not _component(tail, _WEB_PATH_CHAR, False, "/\\."):
            return _fail("path")
        segments = tail.split("/")
        # No empty segment but a last one: "//host" at the start of a path is how an open redirect is written
        if any(segment in (".", "..") or (segment == "" and index not in (0, len(segments) - 1)) for index, segment in enumerate(segments)):
            return _fail("path")
    return {"host": authority, "path": tail, "parameters": parameters, "fragment": fragment}, None


def _path_and_query(text: str) -> Read:
    question = text.find("?")
    path = text if question < 0 else text[:question]
    parameters: List[Dict[str, str]] = []
    if question >= 0:
        # An app that decodes a value before it splits the query must not find a second parameter in it
        parsed = _parameters(text[question + 1 :], _APP_VALUE_CHAR, "&=#?/%")
        if parsed is None:
            return _fail("parameters")
        parameters = parsed
    if not path.startswith("/"):
        return _fail("path")
    segments = [] if path == "/" else path[1:].split("/")
    if any(_UNRESERVED.fullmatch(segment) is None or segment in (".", "..") for segment in segments):
        return _fail("path")
    return {"segments": segments, "parameters": parameters}, None


def read_app_path(text: str) -> Read:
    """``/segment/segment?name=value&\u2026``: no empty segment, no ``.`` or ``..``, no fragment, no repeated name."""
    if not _printable(text) or "\\" in text or "#" in text:
        return _fail("characters")
    if len(text) > MAX_ADDRESS_LENGTH:
        return _fail("too_long")
    return _path_and_query(text)


def scheme_of(text: str) -> Optional[str]:
    """The scheme of ``scheme://\u2026``, or None."""
    match = _SCHEME.match(text)
    return None if match is None else match.group(1)


def read_app_link(text: str) -> Read:
    """``scheme://a/b?x=1`` read as the app path ``/a/b?x=1``. The caller checks the scheme."""
    if not _printable(text) or "\\" in text or "#" in text:
        return _fail("characters")
    if len(text) > MAX_ADDRESS_LENGTH:
        return _fail("too_long")
    scheme = scheme_of(text)
    if scheme is None:
        return _fail("scheme")
    rest = text[len(scheme) + 3 :]
    if rest == "" or rest.startswith("/") or rest.startswith("?"):
        return _fail("path")
    return _path_and_query(f"/{rest}")


def read_https_app_link(text: str) -> Read:
    """Reads an app link in its web form, ``https://host/a/b?x=1``: a page of the app, named by the path and
    parameters of the address. What the app is handed is ``path``: the address after its host, ``/`` when nothing
    stands there, and ``/`` before the parameters when only parameters do. That path must read as an app path. The
    host plays no part in what is opened."""
    web, problem = read_web_address(text)
    if web is None:
        return None, problem
    if web["fragment"] is not None:
        return _fail("fragment")
    rest = text[len("https://") + len(web["host"]) :]
    path = "/" if rest == "" else f"/{rest}" if rest.startswith("?") else rest
    app, problem = read_app_path(path)
    if app is None:
        return None, problem
    return {"host": web["host"], "path": path, "app": app}, None


def read_domain_pattern(text: str) -> Optional[Dict[str, Any]]:
    """``payease.com`` (that host only) or ``*.payease.com`` (every host under it)."""
    subdomains = text.startswith("*.")
    host = text[2:] if subdomains else text
    return {"host": host, "subdomains": subdomains} if is_host(host) else None


def domain_allowed(host: str, patterns: List[Dict[str, Any]]) -> bool:
    return any(host.endswith(f".{pattern['host']}") if pattern["subdomains"] else host == pattern["host"] for pattern in patterns)


def under_domain(host: str, domain: str) -> bool:
    """True when ``host`` is ``domain`` or a host under it."""
    return host == domain or host.endswith(f".{domain}")


def is_shared_suffix(host: str) -> bool:
    """True for a name under which anybody can get a host of their own: a hosting service's domain, or a second
    level that a country hands out (``co.uk``, ``com.ng``). A wildcard over one would allow every site there."""
    if host in SHARED_SUFFIXES:
        return True
    labels = host.split(".")
    return len(labels) == 2 and len(labels[1]) == 2 and labels[0] in SHARED_SECOND_LEVELS


def is_clikgate_link_host(host: str) -> bool:
    """True for a host on one of the domains Clikgate itself serves links on."""
    return any(under_domain(host, domain) for domain in CLIKGATE_LINK_DOMAINS)


_SERVICE = re.compile("(https://[^/?#:]*)(?::([0-9]{1,5}))?([/?#][^\n\r\u2028\u2029]*)?")


def read_service_address(text: str) -> Read:
    """The address of a service the settings name (an approval webhook, the review page): ``https://``, a host, an
    optional port from 1 to 65535, then a path and parameters as in a web address. No user name, no fragment."""
    match = _SERVICE.fullmatch(text)
    if match is None:
        whole, problem = read_web_address(text)
        return _fail("host") if whole is not None else (None, problem)
    digits = match.group(2)
    port = None if digits is None else int(digits)
    if port is not None and (port < 1 or port > 65535 or digits.startswith("0")):
        return _fail("port")
    read, problem = read_web_address(match.group(1) + (match.group(3) or ""))
    if read is None:
        return None, problem
    if read["fragment"] is not None:
        return _fail("fragment")
    return {**read, "port": port}, None


def _read_names(text: str) -> Optional[List[str]]:
    if text == "*":
        return ["*"]
    names: List[str] = []
    for part in text.split("&"):
        name = part[:-1] if part.endswith("=") else part
        if _NAME.fullmatch(name) is None or name in names:
            return None
        names.append(name)
    return names


def read_path_pattern(text: str) -> Optional[Dict[str, Any]]:
    """``/wallet/fund?amount=&source=``: ``*`` is one segment, a last ``**`` one or more; ``?*`` any name."""
    question = text.find("?")
    path = text if question < 0 else text[:question]
    names = [] if question < 0 else _read_names(text[question + 1 :])
    if names is None or not path.startswith("/"):
        return None
    segments = [] if path == "/" else path[1:].split("/")
    for index, segment in enumerate(segments):
        if segment == "**":
            if index != len(segments) - 1:
                return None
        elif segment != "*" and (_UNRESERVED.fullmatch(segment) is None or segment in (".", "..")):
            return None
    return {"segments": segments, "parameters": names}


def _path_matches(segments: List[str], pattern: Dict[str, Any]) -> bool:
    expected_all: List[str] = pattern["segments"]
    last = expected_all[-1] if expected_all else None
    if last == "**":
        if len(segments) < len(expected_all):
            return False
    elif len(segments) != len(expected_all):
        return False
    for i, expected in enumerate(expected_all):
        if expected == "**":
            return True
        if expected != "*" and (i >= len(segments) or expected != segments[i]):
            return False
    return True


def path_parameters(segments: List[str], patterns: List[Dict[str, Any]]) -> Optional[List[str]]:
    """The names a path may carry, from every pattern it matches; None when it matches none."""
    names: Optional[List[str]] = None
    for pattern in patterns:
        if not _path_matches(segments, pattern):
            continue
        names = names if names is not None else []
        for name in pattern["parameters"]:
            if name not in names:
                names.append(name)
    return names


def read_action_pattern(text: str) -> Optional[Dict[str, Any]]:
    """``open_kyc``, or ``open_offer?offer_id=`` with the value names it may carry."""
    question = text.find("?")
    key = text if question < 0 else text[:question]
    values = [] if question < 0 else _read_names(text[question + 1 :])
    if values is None or CUSTOM_ACTION_KEY.fullmatch(key) is None:
        return None
    return {"key": key, "values": values}


def digit_count(text: str) -> int:
    """The number of digits in a text. Seven or more in a path look like a phone or account number."""
    return sum(1 for char in text if "0" <= char <= "9")
