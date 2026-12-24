"""Signing requests and answers, and the two checks the signing route makes before it reads one: the request
key's signature and, optionally, where the request came from."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

from . import reasons
from ._util import constant_time_equal, hmac_sha256, is_integer, is_number, is_well_formed, trim_spaces, utf8
from .data import FOLD_REMOVE, OTHER_SPACES, in_ranges
from .document import MAX_TIME

PROTOCOL = 1
MAX_REQUEST_BYTES = 4_194_304
MAX_DOCUMENTS = 10
#: How old or how far ahead the timestamp of a request to the signing route may be, in seconds.
ROUTE_TOLERANCE_SECONDS = 300
#: The most code points an approval token or a state token holds.
_MAX_TOKEN_LENGTH = 4096
#: The most code points an email address holds.
_MAX_EMAIL_LENGTH = 254
#: The most link domains a request may name under ``info.link_domains``.
MAX_LINK_DOMAINS = 50
#: The most signatures of one renewed document a signer looks at.
MAX_RENEWED_SIGNATURES = 8

_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
_ROLE = re.compile(r"[a-z][a-z0-9_]{0,39}")
_PREFIX = re.compile(r"[A-Za-z0-9_]{1,40}")


def _is_time(value: Any) -> bool:
    return is_integer(value) and 0 <= value <= MAX_TIME


def is_email(value: str) -> bool:
    """An email address as a request may carry it: 3 to 254 code points, one ``@`` with something on both sides,
    and no character that a log, a chat message or a page can't show as it is: nothing below U+0021, nothing from
    U+007F to U+009F, no other kind of space and no invisible character. The tables decide."""
    if not is_well_formed(value):
        return False
    at = -1
    for index, char in enumerate(value):
        code_point = ord(char)
        if code_point < 0x21 or 0x7F <= code_point <= 0x9F:
            return False
        if code_point >= 0x80 and (in_ranges(code_point, OTHER_SPACES) or in_ranges(code_point, FOLD_REMOVE)):
            return False
        if code_point == 0x40:
            if at >= 0:
                return False
            at = index
    return len(value) <= _MAX_EMAIL_LENGTH and 0 < at < len(value) - 1


def is_unicode_json(value: Any, depth: int = 0) -> bool:
    """True when every text in a parsed JSON value is valid Unicode. A lone surrogate can only come from an escape
    (``"\\ud800"``), which some JSON readers accept and others refuse: a request that holds one is refused by all."""
    if isinstance(value, str):
        return is_well_formed(value)
    if isinstance(value, list):
        return depth <= 64 and all(is_unicode_json(item, depth + 1) for item in value)
    if isinstance(value, dict):
        return depth <= 64 and all(
            isinstance(key, str) and is_well_formed(key) and is_unicode_json(item, depth + 1) for key, item in value.items()
        )
    return True


def _person(value: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(value, dict):
        return None
    if value.get("type") not in ("user", "api_key"):
        return None
    person: Dict[str, Any] = {"type": value["type"]}
    if "id" in value:
        if not isinstance(value["id"], str) or _ID.fullmatch(value["id"]) is None:
            return None
        person["id"] = value["id"]
    if person["type"] == "user":
        email = value.get("email")
        # Printable characters only: an email goes into logs, chat messages and pages
        if not isinstance(email, str) or not is_email(email):
            return None
        role = value.get("role")
        if not isinstance(role, str) or _ROLE.fullmatch(role) is None:
            return None
        person["email"] = email
        person["role"] = role
    else:
        prefix = value.get("api_key_prefix")
        if not isinstance(prefix, str) or _PREFIX.fullmatch(prefix) is None:
            return None
        person["api_key_prefix"] = prefix
    return person


def read_renews(value: Any, count: int) -> Optional[Dict[str, Any]]:
    """Reads ``renews`` of a request with ``count`` documents: ``{"documents": [text, …], "signatures": [[{"kid",
    "sig"}, …], …]}``, both as long as the request's documents. Anything but that shape is ``None``: what a renewal
    brings is never a reason to refuse it, and a request without it is an ordinary one."""
    if not isinstance(value, dict):
        return None
    documents = value.get("documents")
    signatures = value.get("signatures")
    if not isinstance(documents, list) or not isinstance(signatures, list) or len(documents) != count or len(signatures) != count:
        return None
    out: Dict[str, Any] = {"documents": [], "signatures": []}
    for text, entries in zip(documents, signatures):
        if not isinstance(text, str) or not isinstance(entries, list) or not 1 <= len(entries) <= MAX_RENEWED_SIGNATURES:
            return None
        read: List[Dict[str, str]] = []
        for item in entries:
            if not isinstance(item, dict) or not isinstance(item.get("kid"), str) or not isinstance(item.get("sig"), str):
                return None
            read.append({"kid": item["kid"], "sig": item["sig"]})
        out["documents"].append(text)
        out["signatures"].append(read)
    return out


def read_request(value: Any) -> Tuple[Optional[Dict[str, Any]], str, Optional[Dict[str, Any]]]:
    """Reads a signing request from parsed JSON: ``(request, id, None)`` or ``(None, id, reason)``."""
    request_id = (
        value["id"] if isinstance(value, dict) and isinstance(value.get("id"), str) and _ID.fullmatch(value["id"]) is not None else ""
    )
    invalid = (None, request_id, reasons.invalid_request())
    if not isinstance(value, dict) or request_id == "" or not is_unicode_json(value):
        return invalid
    protocol = value.get("protocol")
    if not (is_number(protocol) and protocol == PROTOCOL):
        if is_integer(protocol) and protocol is not None and int(protocol) > PROTOCOL:
            return None, request_id, reasons.unsupported_protocol()
        return invalid
    if value.get("purpose") not in ("publish", "preview", "setup_check", "settings", "withdraw"):
        return invalid
    organization = value.get("organization_id")
    if not isinstance(organization, str) or _ID.fullmatch(organization) is None:
        return invalid
    if value.get("mode") not in ("live", "test"):
        return invalid
    if not _is_time(value.get("created_at")) or not _is_time(value.get("expires_at")) or value["created_at"] > value["expires_at"]:
        return invalid
    publisher = _person(value.get("publisher"))
    if publisher is None:
        return invalid
    approver = None if value.get("approver") is None else _person(value["approver"])
    if value.get("approver") is not None and approver is None:
        return invalid
    documents = value.get("documents")
    if not isinstance(documents, list) or not 1 <= len(documents) <= MAX_DOCUMENTS:
        return invalid
    for text in documents:
        # Only the type matters here: a text that is too long is refused as a document that isn't canonical
        if not isinstance(text, str):
            return invalid
    if "info" in value and not isinstance(value["info"], dict):
        return invalid
    # What Clikgate reports about the organisation's link domains is a short list of texts, or nothing
    link_domains = value["info"].get("link_domains") if isinstance(value.get("info"), dict) else None
    if link_domains is not None and (not isinstance(link_domains, list) or len(link_domains) > MAX_LINK_DOMAINS):
        return invalid
    approvals = value.get("approvals")
    if approvals is None:
        approvals = []
    if (
        not isinstance(approvals, list)
        or len(approvals) > 5
        or any(not isinstance(token, str) or len(token) > _MAX_TOKEN_LENGTH for token in approvals)
    ):
        return invalid
    state = value.get("signer_state")
    if state is not None and (not isinstance(state, str) or len(state) > _MAX_TOKEN_LENGTH):
        return invalid
    return (
        {
            "protocol": PROTOCOL,
            "id": request_id,
            "purpose": value["purpose"],
            "organization_id": organization,
            "mode": value["mode"],
            "created_at": int(value["created_at"]),
            "expires_at": int(value["expires_at"]),
            "publisher": publisher,
            "approver": approver,
            "documents": list(documents),
            "info": value.get("info") if isinstance(value.get("info"), dict) else {},
            "approvals": list(approvals),
            "signer_state": state,
            "renews": read_renews(value.get("renews"), len(documents)),
            # For a withdrawal: the message it takes away, as it was signed, and its signatures (one document)
            "withdraws": read_renews(value.get("withdraws"), 1) if value["purpose"] == "withdraw" else None,
        },
        request_id,
        None,
    )


# THE ROUTE'S OWN CHECKS


def request_signature(body: bytes, request_key: str, timestamp: int) -> str:
    """``t=<unix seconds>,v1=<hex HMAC-SHA256(request key, "<t>." + body)>``"""
    mac = hmac_sha256(utf8(request_key), utf8(f"{timestamp}.") + bytes(body))
    return f"t={timestamp},v1={mac.hex()}"


def check_request_signature(body: bytes, header: Optional[str], request_key: str, now_seconds: int) -> Optional[str]:
    """None when the ``Clikgate-Signature`` header is the request key's signature of the body, else why not. The
    timestamp may be five minutes off either way, always."""
    # Spaces and tabs only: what may stand around a part of a header never depends on the runtime
    if header is None or trim_spaces(header) == "":
        return "missing_signature"
    timestamp: Optional[str] = None
    candidates: List[str] = []
    for part in header.split(","):
        trimmed = trim_spaces(part)
        equals = trimmed.find("=")
        if equals < 0:
            continue
        name = trimmed[:equals]
        value = trimmed[equals + 1 :]
        if name == "t":
            timestamp = value
        elif name == "v1":
            candidates.append(value)
    if timestamp is None or re.fullmatch(r"[0-9]{1,12}", timestamp) is None or not candidates:
        return "malformed_signature"
    if abs(now_seconds - int(timestamp)) > ROUTE_TOLERANCE_SECONDS:
        return "timestamp_outside_tolerance"
    expected = hmac_sha256(utf8(request_key), utf8(f"{timestamp}.") + bytes(body)).hex().encode("ascii")
    match = False
    for candidate in candidates:
        if constant_time_equal(expected, utf8(candidate)):
            match = True
    return None if match else "no_matching_signature"


_V4 = re.compile(r"([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})")
_V6_CHARS = re.compile(r"[0-9A-Fa-f:.]{2,45}")
_GROUP = re.compile(r"[0-9A-Fa-f]{1,4}")


def read_ip_address(text: str) -> Optional[bytes]:
    """An IP address as bytes: 4 for IPv4, 16 for IPv6. An IPv6 address that wraps an IPv4 one comes back as IPv4."""
    v4 = _V4.fullmatch(text)
    if v4 is not None:
        parts = v4.groups()
        if any(int(part) > 255 or (len(part) > 1 and part.startswith("0")) for part in parts):
            return None
        return bytes(int(part) for part in parts)
    address = text
    if address.startswith("[") and address.endswith("]"):
        address = address[1:-1]
    zone = address.find("%")
    if zone >= 0:
        address = address[:zone]
    if _V6_CHARS.fullmatch(address) is None:
        return None
    tail: List[int] = []
    last_colon = address.rfind(":")
    if "." in address:
        if last_colon < 0:
            return None
        embedded = read_ip_address(address[last_colon + 1 :])
        if embedded is None or len(embedded) != 4:
            return None
        tail = [(embedded[0] << 8) | embedded[1], (embedded[2] << 8) | embedded[3]]
        address = address[: last_colon + 1]
        if not address.endswith("::"):
            address = address[:-1]
    halves = address.split("::")
    if len(halves) > 2:
        return None

    def groups(part: str) -> Optional[List[int]]:
        if part == "":
            return []
        out = []
        for group in part.split(":"):
            if _GROUP.fullmatch(group) is None:
                return None
            out.append(int(group, 16))
        return out

    head = groups(halves[0])
    rest = groups(halves[1]) if len(halves) == 2 else []
    if head is None or rest is None:
        return None
    total = len(head) + len(rest) + len(tail)
    if (total > 7) if len(halves) == 2 else (total != 8):
        return None
    every = [*head, *([0] * (8 - total)), *rest, *tail]
    data = bytearray()
    for group in every:
        data.append(group >> 8)
        data.append(group & 255)
    if all(byte == 0 for byte in data[:10]) and data[10] == 255 and data[11] == 255:
        return bytes(data[12:])
    return bytes(data)


AddressRange = Tuple[bytes, int]


def read_address_range(text: str) -> Optional[AddressRange]:
    """``203.0.113.0/24``, ``2001:db8::/32``, or a single address. None when it isn't one."""
    slash = text.find("/")
    address = read_ip_address(text if slash < 0 else text[:slash])
    if address is None:
        return None
    size = len(address) * 8
    bits = size if slash < 0 else int(text[slash + 1 :]) if re.fullmatch(r"[0-9]{1,3}", text[slash + 1 :]) is not None else -1
    if bits < 0 or bits > size:
        return None
    return address, bits


def address_in_range(address: bytes, entry: AddressRange) -> bool:
    network, bits = entry
    if len(address) != len(network):
        return False
    bit = 0
    while bit < bits:
        width = min(8, bits - bit)
        mask = (0xFF << (8 - width)) & 0xFF
        if (address[bit >> 3] & mask) != (network[bit >> 3] & mask):
            return False
        bit += 8
    return True


def client_address(remote_address: Optional[str], forwarded_for: Optional[str], trusted_proxies: int) -> Optional[str]:
    """The caller's address: the connection's, or with ``n`` proxies of your own, the n-th entry from the right of
    ``X-Forwarded-For`` (none when there aren't that many)."""
    if trusted_proxies <= 0:
        return remote_address
    entries = [trim_spaces(item) for item in (forwarded_for or "").split(",")]
    entries = [item for item in entries if item != ""]
    index = len(entries) - trusted_proxies
    return entries[index] if 0 <= index < len(entries) else None


def address_allowed(address: Optional[str], ranges: Sequence[AddressRange]) -> bool:
    if address is None:
        return False
    data = read_ip_address(address)
    return data is not None and any(address_in_range(data, entry) for entry in ranges)
