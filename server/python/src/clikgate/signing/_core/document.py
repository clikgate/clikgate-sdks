"""The documents that get signed: a message, a revocation notice and a setup check, read from canonical text."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple, Union

from ._util import sha256, utf8
from .canonical import CanonicalError, canonicalize, parse_canonical

MAX_APPS = 50
MAX_TIME = 253_402_300_799
MAX_VERSION = 2_147_483_647

_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
_IDENTIFIER = re.compile(r"[A-Za-z0-9._-]{1,255}")
_VARIANT = re.compile(r"[a-z0-9_]{1,20}")
_KEY_ID = re.compile(r"[a-z2-7]{16}")
_NONCE = re.compile(r"[A-Za-z0-9_-]{16,64}")
#: A paired phone's preview ID.
_PREVIEW_DEVICE = re.compile(r"[A-Za-z0-9_-]{16,64}")
#: How long a preview lasts after it is signed, in seconds. A signer sets a preview's end itself, when it signs.
PREVIEW_SECONDS = 1800
#: What a signer allows for clocks that differ, in seconds, when it holds a window to its limits.
CLOCK_SECONDS = 300

_MESSAGE_KEYS = {"apps", "message", "message_id", "mode", "not_after", "not_before", "org", "preview", "type", "v", "variant", "version"}
_REVOCATION_KEYS = {"issued_at", "org", "revoked_kid", "type", "v"}
_SETUP_CHECK_KEYS = {"mode", "nonce", "org", "type", "v"}
_APP_KEYS = {"id", "identifier", "platform"}

Problem = Dict[str, str]
#: ``(document, None)`` when it reads, ``(None, problem)`` when it doesn't.
ReadResult = Tuple[Optional[Dict[str, Any]], Optional[Problem]]


def _bad(path: str) -> ReadResult:
    return None, {"code": "invalid_document", "path": path}


def _text(value: Any, pattern: re.Pattern[str]) -> bool:
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _integer(value: Any, low: int, high: int) -> bool:
    return type(value) is int and low <= value <= high


def _parse(text: Union[str, bytes]) -> ReadResult:
    try:
        value = parse_canonical(text)
    except CanonicalError as error:
        return None, {"code": "not_canonical", "detail": error.code}
    if not isinstance(value, dict):
        return _bad("")
    return value, None


def _header(document: Dict[str, Any], kind: str) -> Optional[Problem]:
    v = document.get("v")
    if not (type(v) is int and v == 1) or document.get("type") != kind:
        return {"code": "unsupported_document", "path": "/v" if not (type(v) is int and v == 1) else "/type"}
    return None


def document_type(text: Union[str, bytes]) -> Optional[str]:
    document, _ = _parse(text)
    kind = None if document is None else document.get("type")
    return kind if isinstance(kind, str) else None


def read_message_document(text: Union[str, bytes], form: str = "signed") -> ReadResult:
    """A message document: exactly the twelve keys, each of the right type; ``message`` an object with an integer
    ``schema_version``. The first problem is reported, with a JSON pointer. ``form``: ``signed`` (what an app
    reads) or ``request`` (as a signer is asked for it: a preview has no end yet)."""
    d, problem = _parse(text)
    if d is None:
        return None, problem
    unsupported = _header(d, "inapp_message")
    if unsupported is not None:
        return None, unsupported
    if set(d) != _MESSAGE_KEYS:
        return _bad("")
    if not _text(d["org"], _ID):
        return _bad("/org")
    if d["mode"] not in ("live", "test"):
        return _bad("/mode")
    apps = d["apps"]
    if apps != "all":
        if not isinstance(apps, list) or not 1 <= len(apps) <= MAX_APPS:
            return _bad("/apps")
        for index, app in enumerate(apps):
            if not isinstance(app, dict) or set(app) != _APP_KEYS:
                return _bad(f"/apps/{index}")
            if not _text(app["id"], _ID):
                return _bad(f"/apps/{index}/id")
            if app["platform"] not in ("android", "ios"):
                return _bad(f"/apps/{index}/platform")
            if not _text(app["identifier"], _IDENTIFIER):
                return _bad(f"/apps/{index}/identifier")
    if not _text(d["message_id"], _ID):
        return _bad("/message_id")
    if not _integer(d["version"], 1, MAX_VERSION):
        return _bad("/version")
    if d["variant"] is not None and not _text(d["variant"], _VARIANT):
        return _bad("/variant")
    # false, or the one phone a preview is for
    preview = d["preview"]
    if preview is not False:
        if not isinstance(preview, dict) or set(preview) != {"device"}:
            return _bad("/preview")
        if not _text(preview["device"], _PREVIEW_DEVICE):
            return _bad("/preview/device")
    if d["not_before"] is not None and not _integer(d["not_before"], 0, MAX_TIME):
        return _bad("/not_before")
    if d["not_after"] is not None and not _integer(d["not_after"], 0, MAX_TIME):
        return _bad("/not_after")
    if d["not_before"] is not None and d["not_after"] is not None and d["not_before"] >= d["not_after"]:
        return _bad("/not_after")
    # A preview is shown at once and always ends: it has no start, and it has an end
    if preview is not False and d["not_before"] is not None:
        return _bad("/not_before")
    # Once it is signed a preview has an end. In a request it has none yet: the signer writes it when it signs
    if preview is not False and (d["not_after"] is None) != (form == "request"):
        return _bad("/not_after")
    if not isinstance(d["message"], dict):
        return _bad("/message")
    if not _integer(d["message"].get("schema_version"), 1, MAX_VERSION):
        return _bad("/message/schema_version")
    return d, None


def preview_with_end(text: str, not_after: int) -> str:
    """A preview as it is signed: the document a signer was asked for, with its end written in. The answer carries
    this text, because it is the one the signatures are for."""
    value = parse_canonical(text)
    if not isinstance(value, dict):
        raise ValueError("not a document")
    signed = canonicalize({**value, "not_after": not_after})
    if read_message_document(signed)[0] is None:
        raise ValueError("not a valid preview")
    return signed


def read_revocation_notice(text: Union[str, bytes]) -> ReadResult:
    d, problem = _parse(text)
    if d is None:
        return None, problem
    unsupported = _header(d, "revocation")
    if unsupported is not None:
        return None, unsupported
    if set(d) != _REVOCATION_KEYS:
        return _bad("")
    if not _text(d["org"], _ID):
        return _bad("/org")
    if not _text(d["revoked_kid"], _KEY_ID):
        return _bad("/revoked_kid")
    if not _integer(d["issued_at"], 0, MAX_TIME):
        return _bad("/issued_at")
    return d, None


def write_revocation_notice(org: str, revoked_key_id: str, issued_at: int) -> str:
    text = canonicalize({"v": 1, "type": "revocation", "org": org, "revoked_kid": revoked_key_id, "issued_at": issued_at})
    if read_revocation_notice(text)[0] is None:
        raise ValueError("not a valid revocation notice")
    return text


def read_setup_check(text: Union[str, bytes]) -> ReadResult:
    d, problem = _parse(text)
    if d is None:
        return None, problem
    unsupported = _header(d, "setup_check")
    if unsupported is not None:
        return None, unsupported
    if set(d) != _SETUP_CHECK_KEYS:
        return _bad("")
    if not _text(d["org"], _ID):
        return _bad("/org")
    if d["mode"] not in ("live", "test"):
        return _bad("/mode")
    if not _text(d["nonce"], _NONCE):
        return _bad("/nonce")
    return d, None


def documents_digest(documents: List[str]) -> str:
    """SHA-256 over the SHA-256 of each document, in order."""
    return sha256(*(sha256(utf8(text)) for text in documents)).hex()


def pointer(path: str, key: Union[str, int]) -> str:
    """One step of a JSON pointer (RFC 6901)."""
    return f"{path}/{str(key).replace('~', '~0').replace('/', '~1')}"
