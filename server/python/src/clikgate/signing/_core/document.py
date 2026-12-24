"""The documents that get signed: a message, the delivery settings, a revocation notice, a withdrawal notice and a
setup check, read from canonical text."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple, Union

from ._util import sha256, utf8
from .address import is_host
from .canonical import CanonicalError, canonicalize, parse_canonical

MAX_APPS = 50
MAX_TIME = 253_402_300_799
MAX_VERSION = 2_147_483_647
#: The highest version of signed settings, and the highest version a withdrawal covers: one below ``MAX_VERSION``,
#: because a phone remembers the next one up.
MAX_SIGNED_VERSION = MAX_VERSION - 1
#: The highest value of each delivery limit.
MAX_PER_DAY = 50
MAX_PER_WEEK = 200
MAX_OVERLAYS_PER_SESSION = 5
MAX_QUIET_SCREENS = 200
MAX_QUIET_SCREEN_LENGTH = 100
MAX_QUIET_WORDS = 50
MAX_QUIET_WORD_LENGTH = 40
MAX_WEB_DOMAINS = 200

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
_SETTINGS_KEYS = {"mode", "not_after", "org", "settings", "type", "v", "version"}
_SETTINGS_PARTS = {"limits", "quiet", "web_domains"}
_LIMIT_KEYS = {"overlays_per_session", "per_day", "per_week"}
_QUIET_KEYS = {"defaults", "screens", "words"}
_WITHDRAWAL_KEYS = {"issued_at", "message_id", "mode", "org", "through_version", "type", "v"}
#: A control character, and a capital letter of the basic Latin alphabet.
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_CAPITAL = re.compile(r"[A-Z]")

Problem = Dict[str, str]
#: ``(document, None)`` when it reads, ``(None, problem)`` when it doesn't.
ReadResult = Tuple[Optional[Dict[str, Any]], Optional[Problem]]


def _bad(path: str) -> ReadResult:
    return None, {"code": "invalid_document", "path": path}


def _text(value: Any, pattern: re.Pattern[str]) -> bool:
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _integer(value: Any, low: int, high: int) -> bool:
    return type(value) is int and low <= value <= high


def _name(value: Any, most: int) -> bool:
    """True for a text of 1 to ``most`` characters (code points) without control characters."""
    return isinstance(value, str) and 1 <= len(value) <= most and _CONTROL.search(value) is None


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


def read_settings_document(text: Union[str, bytes]) -> ReadResult:
    """Signed settings: exactly ``mode``, ``not_after``, ``org``, ``settings``, ``type``, ``v``, ``version``, and
    inside ``settings`` exactly ``limits``, ``quiet``, ``web_domains``. The first problem is reported, with a JSON
    pointer."""
    d, problem = _parse(text)
    if d is None:
        return None, problem
    unsupported = _header(d, "inapp_settings")
    if unsupported is not None:
        return None, unsupported
    if set(d) != _SETTINGS_KEYS:
        return _bad("")
    if not _text(d["org"], _ID):
        return _bad("/org")
    if d["mode"] not in ("live", "test"):
        return _bad("/mode")
    if not _integer(d["version"], 1, MAX_SIGNED_VERSION):
        return _bad("/version")
    if not _integer(d["not_after"], 0, MAX_TIME):
        return _bad("/not_after")
    settings = d["settings"]
    if not isinstance(settings, dict) or set(settings) != _SETTINGS_PARTS:
        return _bad("/settings")
    limits = settings["limits"]
    if not isinstance(limits, dict) or set(limits) != _LIMIT_KEYS:
        return _bad("/settings/limits")
    if not _integer(limits["per_day"], 1, MAX_PER_DAY):
        return _bad("/settings/limits/per_day")
    if not _integer(limits["per_week"], 1, MAX_PER_WEEK):
        return _bad("/settings/limits/per_week")
    if not _integer(limits["overlays_per_session"], 1, MAX_OVERLAYS_PER_SESSION):
        return _bad("/settings/limits/overlays_per_session")
    quiet = settings["quiet"]
    if not isinstance(quiet, dict) or set(quiet) != _QUIET_KEYS:
        return _bad("/settings/quiet")
    if not isinstance(quiet["defaults"], bool):
        return _bad("/settings/quiet/defaults")
    screens = quiet["screens"]
    if not isinstance(screens, list) or len(screens) > MAX_QUIET_SCREENS:
        return _bad("/settings/quiet/screens")
    for index, screen in enumerate(screens):
        if not _name(screen, MAX_QUIET_SCREEN_LENGTH):
            return _bad(f"/settings/quiet/screens/{index}")
    words = quiet["words"]
    if not isinstance(words, list) or len(words) > MAX_QUIET_WORDS:
        return _bad("/settings/quiet/words")
    for index, word in enumerate(words):
        if not _name(word, MAX_QUIET_WORD_LENGTH) or _CAPITAL.search(word) is not None:
            return _bad(f"/settings/quiet/words/{index}")
    domains = settings["web_domains"]
    if domains is not None:
        if not isinstance(domains, list) or len(domains) > MAX_WEB_DOMAINS:
            return _bad("/settings/web_domains")
        for index, host in enumerate(domains):
            if not isinstance(host, str) or not is_host(host):
                return _bad(f"/settings/web_domains/{index}")
    return d, None


def read_withdrawal_notice(text: Union[str, bytes]) -> ReadResult:
    """A withdrawal notice: exactly ``issued_at``, ``message_id``, ``mode``, ``org``, ``through_version``,
    ``type``, ``v``."""
    d, problem = _parse(text)
    if d is None:
        return None, problem
    unsupported = _header(d, "withdrawal")
    if unsupported is not None:
        return None, unsupported
    if set(d) != _WITHDRAWAL_KEYS:
        return _bad("")
    if not _text(d["org"], _ID):
        return _bad("/org")
    if d["mode"] not in ("live", "test"):
        return _bad("/mode")
    if not _text(d["message_id"], _ID):
        return _bad("/message_id")
    if not _integer(d["through_version"], 1, MAX_SIGNED_VERSION):
        return _bad("/through_version")
    if not _integer(d["issued_at"], 0, MAX_TIME):
        return _bad("/issued_at")
    return d, None


def write_withdrawal_notice(org: str, mode: str, message_id: str, through_version: int, issued_at: int) -> str:
    """The canonical text of a withdrawal notice."""
    text = canonicalize(
        {
            "v": 1,
            "type": "withdrawal",
            "org": org,
            "mode": mode,
            "message_id": message_id,
            "through_version": through_version,
            "issued_at": issued_at,
        }
    )
    if read_withdrawal_notice(text)[0] is None:
        raise ValueError("not a valid withdrawal notice")
    return text


def documents_digest(documents: List[str]) -> str:
    """SHA-256 over the SHA-256 of each document, in order."""
    return sha256(*(sha256(utf8(text)) for text in documents)).hex()


def pointer(path: str, key: Union[str, int]) -> str:
    """One step of a JSON pointer (RFC 6901)."""
    return f"{path}/{str(key).replace('~', '~0').replace('/', '~1')}"
