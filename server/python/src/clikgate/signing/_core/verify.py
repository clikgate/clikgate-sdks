"""What an app does with a signed message, written out as a reference check (Clikgate's delivery and the mobile
SDKs are held to the same vectors). Nothing here signs."""

from __future__ import annotations

import re
import unicodedata
from typing import Any, Dict, List, Optional, Sequence

from ._util import utf8
from .canonical import MAX_CANONICAL_BYTES
from .document import read_message_document, read_revocation_notice
from .keys import KeyTextError, PublicKey, parse_public_key
from .signature import verify_document

MAX_SIGNATURES = 8
MAX_TRUSTED_KEYS = 8


class AppState:
    """What an app remembers between runs: the revoked key IDs (never cleared) and the version memory."""

    def __init__(self) -> None:
        self.revoked: List[str] = []
        self.versions: Dict[str, int] = {}

    def revoke(self, key_id: str) -> None:
        if key_id not in self.revoked:
            self.revoked.append(key_id)


class AppTrust:
    """What the app is and what it trusts: its built-in public keys, its mode, platform and identifier."""

    def __init__(self, keys: List[PublicKey], mode: str, platform: str, identifier: str) -> None:
        self.keys = keys
        self.mode = mode
        self.platform = platform
        self.identifier = identifier


def new_app_state() -> AppState:
    return AppState()


def trusted_keys(texts: Sequence[str]) -> List[PublicKey]:
    """The keys given at setup. A text that isn't a public key is left out; at most eight are kept."""
    out: List[PublicKey] = []
    for text in texts:
        try:
            key = parse_public_key(text)
        except KeyTextError:
            continue
        if not any(item.key_id == key.key_id for item in out) and len(out) < MAX_TRUSTED_KEYS:
            out.append(key)
    return out


def _fits_mode(key: PublicKey, mode: str) -> bool:
    return key.role in ("live", "backup") if mode == "live" else key.role == "test"


def _find(trust: AppTrust, signature: Any) -> Optional[PublicKey]:
    kid = signature.get("kid") if isinstance(signature, dict) else None
    return next((item for item in trust.keys if item.key_id == kid), None)


def accept_revocation(notice: Any, trust: AppTrust, state: AppState) -> Optional[str]:
    """Takes in one revocation notice. Returns the revoked key ID, or None when the notice has no effect."""
    if not isinstance(notice, dict) or not isinstance(notice.get("signed"), str) or not isinstance(notice.get("signatures"), list):
        return None
    data = utf8(notice["signed"])
    if len(data) > MAX_CANONICAL_BYTES:
        return None
    signed_by_backup = False
    for signature in notice["signatures"][:MAX_SIGNATURES]:
        key = _find(trust, signature)
        if key is not None and key.role == "backup" and verify_document(key, "revocation", data, signature):
            signed_by_backup = True
            break
    if not signed_by_backup:
        return None
    document, _ = read_revocation_notice(notice["signed"])
    if document is None:
        return None
    target = next((item for item in trust.keys if item.key_id == document["revoked_kid"]), None)
    if target is None or target.role != "live":
        return None
    state.revoke(target.key_id)
    return target.key_id


def verify_message(entry: Any, trust: AppTrust, state: AppState, now_seconds: int, paired: bool = False) -> Dict[str, Any]:
    """Checks one message of a manifest in the order every app follows. ``{"ok": True, "document", "key_id"}`` or
    ``{"ok": False, "failure"}``. Never raises."""

    def fail(failure: str) -> Dict[str, Any]:
        return {"ok": False, "failure": failure}

    if not isinstance(entry, dict) or not isinstance(entry.get("signed"), str) or not isinstance(entry.get("signatures"), list):
        return fail("malformed")
    data = utf8(entry["signed"])
    if len(data) > MAX_CANONICAL_BYTES:
        return fail("malformed")
    signatures = entry["signatures"][:MAX_SIGNATURES]
    key_id: Optional[str] = None
    saw_known = saw_revoked = saw_other_mode = False
    for signature in signatures:
        key = _find(trust, signature)
        if key is None:
            continue
        saw_known = True
        if key.key_id in state.revoked:
            saw_revoked = True
            continue
        if not _fits_mode(key, trust.mode):
            saw_other_mode = True
            continue
        if verify_document(key, "inapp-message", data, signature):
            key_id = key.key_id
            break
    if key_id is None:
        if not saw_known:
            return fail("unknown_key")
        tried = False
        for signature in signatures:
            key = _find(trust, signature)
            if key is not None and key.key_id not in state.revoked and _fits_mode(key, trust.mode):
                tried = True
        if tried:
            return fail("bad_signature")
        return fail("key_revoked" if saw_revoked else "wrong_mode" if saw_other_mode else "bad_signature")
    document, _ = read_message_document(entry["signed"])
    if document is None:
        return fail("malformed")
    if document["mode"] != trust.mode:
        return fail("wrong_mode")
    if document["apps"] != "all" and not any(
        app["platform"] == trust.platform and app["identifier"] == trust.identifier for app in document["apps"]
    ):
        return fail("wrong_app")
    if (
        document["message_id"] != entry.get("id")
        or document["version"] != entry.get("version")
        or document["variant"] != entry.get("variant")
    ):
        return fail("malformed")
    if document["preview"] and (trust.mode != "test" or not paired):
        return fail("malformed")
    outside_window_allowed = trust.mode == "test" and paired
    if not outside_window_allowed and document["not_after"] is not None and now_seconds >= document["not_after"]:
        return fail("expired")
    if not document["preview"]:
        seen = state.versions.get(document["message_id"])
        if seen is not None and document["version"] < seen:
            return fail("older_version")
        state.versions[document["message_id"]] = document["version"]
    return {"ok": True, "document": document, "key_id": key_id}


def verify_manifest(manifest: Dict[str, Any], trust: AppTrust, state: AppState, now_seconds: int) -> List[Dict[str, Any]]:
    """One manifest: the revocations first, then every message, in order."""
    for notice in manifest.get("revocations") or []:
        accept_revocation(notice, trust, state)
    return [verify_message(entry, trust, state, now_seconds) for entry in manifest["messages"]]


def _letter(char: str) -> bool:
    return unicodedata.category(char).startswith("L")


def _mark(char: str) -> bool:
    return unicodedata.category(char).startswith("M")


def _currency(char: str) -> bool:
    return unicodedata.category(char) == "Sc"


def _ascii_digit(char: str) -> bool:
    return "0" <= char <= "9"


def _address_like(value: str) -> bool:
    """A dot with two letters straight after it: how every web address ends."""
    return any(value[i] == "." and _letter(value[i + 1]) and _letter(value[i + 2]) for i in range(len(value) - 2))


_WWW = re.compile(r"www\.", re.IGNORECASE | re.ASCII)


def accept_placeholder_value(name: str, value: Any) -> bool:
    """Whether an app may put a value it got at delivery into a signed text. Lengths count code points."""
    if not isinstance(value, str):
        return False
    length = len(value)
    digits = sum(1 for char in value if _ascii_digit(char))
    if name == "first_name_of_referrer":
        return 1 <= length <= 40 and all(_letter(c) or _mark(c) or c in " '\u2019-" for c in value) and any(_letter(c) for c in value)
    if name in ("campaign_name", "partner_display_name"):
        return (
            1 <= length <= 60
            and all(_letter(c) or _mark(c) or _ascii_digit(c) or c in " '\u2019.,&()/+!%#-" for c in value)
            and any(_letter(c) or _ascii_digit(c) for c in value)
            and digits < 7
            and _WWW.search(value) is None
            and not _address_like(value)
        )
    if name == "reward_amount":
        others = sum(1 for c in value if _letter(c) or _currency(c))
        return (
            1 <= length <= 24
            and all(_letter(c) or _currency(c) or _ascii_digit(c) or c in "., \u00a0\u202f" for c in value)
            and digits >= 1
            and others <= 4
            and not _address_like(value)
        )
    return False
