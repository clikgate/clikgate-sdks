"""What an app does with a signed message, written out as a reference check (Clikgate's delivery and the mobile
SDKs are held to the same vectors). Nothing here signs."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Sequence

from ._util import ascii_lower, utf8
from .address import read_app_link, read_app_path, read_https_app_link, scheme_of
from .canonical import MAX_CANONICAL_BYTES
from .data import (
    CURRENCY_PREFIXES,
    CURRENCY_SIGNS,
    CURRENCY_WORDS,
    INNER_SIGNS,
    SKELETON,
    UNSAFE_SCHEMES,
    VALUE_ABBREVIATIONS,
    VALUE_MARKS,
    VALUE_MAX_MARKS,
    VALUE_SCRIPTS,
    VALUE_SHAPES,
    VALUE_YEARS,
    ValueScript,
)
from .document import (
    MAX_OVERLAYS_PER_SESSION,
    MAX_PER_DAY,
    MAX_PER_WEEK,
    read_message_document,
    read_revocation_notice,
    read_settings_document,
    read_withdrawal_notice,
)
from .keys import KeyTextError, PublicKey, parse_public_key
from .signature import verify_document
from .text import fold, value_contact_words, value_request_words, value_secret_words

MAX_SIGNATURES = 8
MAX_TRUSTED_KEYS = 8

#: The name the version of the signed settings is remembered under. No message ID can be this.
SETTINGS_NAME = "~settings"

#: The limits of an app that holds no settings it can trust.
FLOOR_LIMITS: Dict[str, int] = {"per_day": 1, "per_week": 3, "overlays_per_session": 1}


class AppState:
    """What an app remembers between runs, all of it kept for good: the revoked key IDs (never cleared); the
    lowest version of each message the app still accepts (the highest one it has seen, or one above the version
    a withdrawal covers), with the version of the signed settings under :data:`SETTINGS_NAME`; and the last signed
    settings that passed every check, as they arrived."""

    def __init__(self) -> None:
        self.revoked: List[str] = []
        self.versions: Dict[str, int] = {}
        #: ``{"signed", "signatures"}``, replaced only by newer ones
        self.settings: Optional[Dict[str, Any]] = None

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


def _same(a: Any, b: Any) -> bool:
    """Equal as JSON values are: a flag is never a number."""
    return a == b and isinstance(a, bool) == isinstance(b, bool)


def verify_message(
    entry: Any, trust: AppTrust, state: AppState, now_seconds: int, paired: bool = False, preview_id: Optional[str] = None
) -> Dict[str, Any]:
    """Checks one message of a manifest in the order every app follows. ``{"ok": True, "document", "key_id"}`` or
    ``{"ok": False, "failure"}``. ``paired``: asked for by a paired test phone ("Show now"); ``preview_id``: this
    phone's own preview ID, when it is paired as a preview phone. Never raises."""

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
        # A signature that was tried and failed outranks the reasons for not trying the others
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
        not _same(document["message_id"], entry.get("id"))
        or not _same(document["version"], entry.get("version"))
        or not _same(document["variant"], entry.get("variant"))
    ):
        return fail("malformed")
    preview = document["preview"]
    # A preview is for one phone: the one whose preview ID it names
    if preview is not False and (not isinstance(preview_id, str) or preview_id != preview["device"]):
        return fail("wrong_device")
    # A paired test phone may be shown a Test message outside its window ("Show now"); a preview, and anything in a
    # Live app, never
    outside_window_allowed = trust.mode == "test" and paired is True and preview is False
    if not outside_window_allowed and document["not_after"] is not None and now_seconds >= document["not_after"]:
        return fail("expired")
    if preview is False:
        seen = state.versions.get(document["message_id"])
        if seen is not None and document["version"] < seen:
            return fail("older_version")
        state.versions[document["message_id"]] = document["version"]
    return {"ok": True, "document": document, "key_id": key_id}


def _signer_of(notice: Any, purpose: str, trust: AppTrust, state: AppState) -> Dict[str, Any]:
    """The key that signed ``notice`` for ``purpose``: the first of up to eight signatures made by a trusted key
    that isn't revoked and fits the app's mode. The same search as for a message."""

    def fail(failure: str) -> Dict[str, Any]:
        return {"ok": False, "failure": failure}

    if not isinstance(notice, dict) or not isinstance(notice.get("signed"), str) or not isinstance(notice.get("signatures"), list):
        return fail("malformed")
    data = utf8(notice["signed"])
    if len(data) > MAX_CANONICAL_BYTES:
        return fail("malformed")
    saw_known = saw_revoked = saw_other_mode = tried = False
    for signature in notice["signatures"][:MAX_SIGNATURES]:
        key = _find(trust, signature)
        if key is None:
            continue
        saw_known = True
        if key.key_id in state.revoked:
            saw_revoked = True
        elif not _fits_mode(key, trust.mode):
            saw_other_mode = True
        elif verify_document(key, purpose, data, signature):
            return {"ok": True, "key_id": key.key_id}
        else:
            tried = True
    if not saw_known:
        return fail("unknown_key")
    # A signature that was tried and failed outranks the reasons for not trying the others
    if tried:
        return fail("bad_signature")
    return fail("key_revoked" if saw_revoked else "wrong_mode" if saw_other_mode else "bad_signature")


def accept_withdrawal(notice: Any, trust: AppTrust, state: AppState) -> Optional[Dict[str, Any]]:
    """Takes in one withdrawal notice. It counts only when a key the app trusts for its mode signed it, for the
    purpose ``withdrawal``, and the notice is for the app's mode. From then on no version of that message up to
    ``through_version`` is shown: the app remembers the next version as the lowest it accepts, for good. A later
    version, signed after the notice, is shown as usual. Returns ``{"message_id", "through_version"}``, or None
    when the notice has no effect (and it is then simply ignored). Previews are not affected."""
    if not _signer_of(notice, "withdrawal", trust, state)["ok"]:
        return None
    document, _ = read_withdrawal_notice(notice["signed"])
    if document is None or document["mode"] != trust.mode:
        return None
    message_id: str = document["message_id"]
    through_version: int = document["through_version"]
    seen = state.versions.get(message_id)
    if seen is None or seen <= through_version:
        state.versions[message_id] = through_version + 1
    return {"message_id": message_id, "through_version": through_version}


def _check_settings(notice: Any, trust: AppTrust, state: AppState, now_seconds: int) -> Dict[str, Any]:
    """Checks signed settings without remembering anything: signature, shape, mode, end and version."""
    signer = _signer_of(notice, "inapp-settings", trust, state)
    if not signer["ok"]:
        return signer
    document, _ = read_settings_document(notice["signed"])
    if document is None:
        return {"ok": False, "failure": "malformed"}
    if document["mode"] != trust.mode:
        return {"ok": False, "failure": "wrong_mode"}
    if now_seconds >= document["not_after"]:
        return {"ok": False, "failure": "expired"}
    seen = state.versions.get(SETTINGS_NAME)
    if seen is not None and document["version"] < seen:
        return {"ok": False, "failure": "older_version"}
    return {"ok": True, "document": document, "key_id": signer["key_id"]}


def accept_settings(notice: Any, trust: AppTrust, state: AppState, now_seconds: int) -> Dict[str, Any]:
    """Takes in the signed settings of a manifest: ``{"ok": True, "document", "key_id"}`` or ``{"ok": False,
    "failure"}``. When they pass every check the app remembers their version and keeps them, in place of the ones
    it held. When they don't, nothing changes: what the app held stays. Never raises."""
    result = _check_settings(notice, trust, state, now_seconds)
    if result["ok"]:
        state.versions[SETTINGS_NAME] = result["document"]["version"]
        state.settings = {"signed": notice["signed"], "signatures": list(notice["signatures"][:MAX_SIGNATURES])}
    return result


def _capped(value: Any, most: int) -> int:
    return min(value, most) if type(value) is int and value >= 1 else 1


def settings_in_force(unsigned: Dict[str, Any], trust: AppTrust, state: AppState, now_seconds: int) -> Dict[str, Any]:
    """The settings in force after a manifest was taken in. ``unsigned`` is what the manifest carries without a
    signature: ``limits`` (or None), ``quiet_screens``, ``quiet_words`` and ``web_domains`` (or None). The answer
    has ``source``, ``limits``, ``quiet_defaults``, ``quiet_screens``, ``quiet_words`` and ``web_domains``:

    1. ``signed``: signed settings the app holds that still pass every check are used whole, and nothing unsigned is;
    2. ``floor``: otherwise, when the app has held signed settings before, the built-in quiet words, the lowest
       limits, and the unsigned web domains only where they narrow the last signed ones;
    3. ``unsigned``: otherwise the unsigned settings, with the built-in quiet words always on and the limits capped.
    """
    held = None if state.settings is None else read_settings_document(state.settings["signed"])[0]
    if state.settings is not None and held is not None and _check_settings(state.settings, trust, state, now_seconds)["ok"]:
        s = held["settings"]
        return {
            "source": "signed",
            "limits": dict(s["limits"]),
            "quiet_defaults": s["quiet"]["defaults"],
            "quiet_screens": list(s["quiet"]["screens"]),
            "quiet_words": list(s["quiet"]["words"]),
            "web_domains": None if s["web_domains"] is None else list(s["web_domains"]),
        }
    given: Optional[List[str]] = unsigned["web_domains"]
    if SETTINGS_NAME in state.versions:
        # The last signed list still narrows, though its other settings ended with it
        last: Optional[List[str]] = None if held is None else held["settings"]["web_domains"]
        domains = given if last is None else last if given is None else [host for host in given if host in last]
        return {
            "source": "floor",
            "limits": dict(FLOOR_LIMITS),
            "quiet_defaults": True,
            "quiet_screens": list(unsigned["quiet_screens"]),
            "quiet_words": list(unsigned["quiet_words"]),
            "web_domains": None if domains is None else list(domains),
        }
    own = unsigned["limits"]
    limits = (
        dict(FLOOR_LIMITS)
        if own is None
        else {
            "per_day": _capped(own["per_day"], MAX_PER_DAY),
            "per_week": _capped(own["per_week"], MAX_PER_WEEK),
            "overlays_per_session": _capped(own["overlays_per_session"], MAX_OVERLAYS_PER_SESSION),
        }
    )
    return {
        "source": "unsigned",
        "limits": limits,
        "quiet_defaults": True,
        "quiet_screens": list(unsigned["quiet_screens"]),
        "quiet_words": list(unsigned["quiet_words"]),
        "web_domains": None if given is None else list(given),
    }


def message_limit(own: Any, organisation: int) -> int:
    """A limit a message carries for itself only ever narrows the organisation's: the lower of the two counts."""
    return organisation if type(own) is not int or own < 1 else min(own, organisation)


def verify_manifest(
    manifest: Dict[str, Any], trust: AppTrust, state: AppState, now_seconds: int, paired: bool = False, preview_id: Optional[str] = None
) -> List[Dict[str, Any]]:
    """One manifest: the revocations first, then the withdrawals, then the signed settings, then every message,
    in order."""
    for notice in manifest.get("revocations") or []:
        accept_revocation(notice, trust, state)
    for notice in manifest.get("withdrawals") or []:
        accept_withdrawal(notice, trust, state)
    if manifest.get("signed_settings") is not None:
        accept_settings(manifest["signed_settings"], trust, state, now_seconds)
    return [verify_message(entry, trust, state, now_seconds, paired, preview_id) for entry in manifest["messages"]]


def may_show_now(document: Dict[str, Any], trust: AppTrust, now_seconds: int, paired: bool = False) -> bool:
    """Whether an app may show a verified message at this moment: not before its start, by the app's own clock. A
    paired test phone may be shown a Test message outside its window; a preview follows its window."""
    if trust.mode == "test" and paired is True and document["preview"] is False:
        return True
    return document["not_before"] is None or now_seconds >= document["not_before"]


# OPENING A DEEP LINK


def deep_link_target(path: Any, app_schemes: Sequence[str]) -> Optional[Dict[str, str]]:
    """What a phone opens for the ``path`` of a ``deep_link`` action or of its fallback: ``{"kind": "page", "path"}``
    (a page of the app, handed to its own path handler) or ``{"kind": "app_link", "address"}`` (a link on the app's
    own scheme), or None when it opens nothing and goes on to the fallback. An app link in its web form is opened as
    the page it names; its host is compared with nothing and nothing is asked of it."""
    if not isinstance(path, str):
        return None
    if path.startswith("/"):
        return {"kind": "page", "path": path} if read_app_path(path)[0] is not None else None
    if path.startswith("https://"):
        link, _ = read_https_app_link(path)
        return None if link is None else {"kind": "page", "path": link["path"]}
    scheme = scheme_of(path)
    if scheme is None or scheme in UNSAFE_SCHEMES or scheme not in app_schemes or read_app_link(path)[0] is None:
        return None
    return {"kind": "app_link", "address": path}


# VALUES FILLED IN ON THE PHONE


def _script_of(code_point: int) -> Optional[ValueScript]:
    for script in VALUE_SCRIPTS:
        if code_point in script.ranges:
            return script
    return None


def value_letter_base(code_point: int) -> str:
    """What a letter of a value is read as when the value is searched for secret words: its Latin letter or
    letters, or ``.`` for a letter with no Latin reading. The ``value_letters`` table of data.json is made with this."""
    letters = [char for char in fold(chr(code_point)) if "a" <= char <= "z"]
    return "".join(letters) if letters else "."


_VALUE_SECRETS: List[List[str]] = [item.split(" ") for item in value_secret_words()]
#: What a name of several words may not hold: the request words of one word and the contact words.
_VALUE_PHRASE_WORDS: List[List[str]] = [[item] for item in [*value_request_words(), *value_contact_words()]]
_VALUE_SPACES = (0x20, 0xA0, 0x202F)
_LONG_NUMBER_DIGITS = 7
_ADDRESS_DOT = re.compile(r"\.[a-z]{2}")
_ADDRESS_DOT_DIGITS = re.compile(r"[a-z]\.[a-z013457]{2}")


def _ascii_digit(code_point: Optional[int]) -> bool:
    return code_point is not None and 0x30 <= code_point <= 0x39


def _same_or_plural(unit: str, word: str) -> bool:
    return unit in (word, f"{word}s", f"{word}es")


def _holds_word(units: List[str], words: List[List[str]]) -> bool:
    """True when the words of a value, as a phone reads them, hold one of ``words`` (each one or more words)."""
    for i, unit in enumerate(units):
        pair = unit + units[i + 1] if i + 1 < len(units) else None
        # A run of single characters reads as one word: "P I N", "O.T.P"
        run = ""
        if len(unit) == 1 and (i == 0 or len(units[i - 1]) != 1):
            j = i
            while j < len(units) and len(units[j]) == 1:
                run += units[j]
                j += 1
        for secret in words:
            if len(secret) == 1:
                word = secret[0]
                if (
                    _same_or_plural(unit, word)
                    or (pair is not None and _same_or_plural(pair, word))
                    or (len(run) >= 2 and _same_or_plural(run, word))
                ):
                    return True
            elif i + len(secret) <= len(units) and all(_same_or_plural(units[i + index], word) for index, word in enumerate(secret)):
                return True
    return False


class _Units:
    """The words of a value as a phone reads them, with how many capitals the current one ends with and the case
    of its last letter (ASCII letters only)."""

    __slots__ = ("capitals", "last_case", "unit", "units")

    def __init__(self) -> None:
        self.units: List[str] = []
        self.unit = ""
        self.capitals = 0
        self.last_case = "none"

    def end(self) -> None:
        if self.unit != "":
            self.units.append(self.unit)
        self.unit = ""
        self.capitals = 0
        self.last_case = "none"


def _accept_name(value: str, shape: Dict[str, Any]) -> bool:
    """A name: letters of one script with their marks, spaces between words, and the punctuation its kind allows."""
    points = [ord(char) for char in value]
    if len(points) < 1 or len(points) > shape["max_characters"]:
        return False
    punctuation = "".join(shape["punctuation"])
    script: Optional[ValueScript] = None
    letters = marks = 0
    words = 1
    # The runs of digits, for the limit on digits and the one year
    runs: List[str] = []
    previous = "start"
    plain: List[str] = []
    # For the secret words: the value's words as a phone reads them. A word also ends where its case changes
    words_read = _Units()
    # The letters since the last character that wasn't a letter or a mark: how many, and what they are read as
    run = 0
    run_base = ""

    def letter_or_digit(index: int) -> bool:
        return 0 <= index < len(points) and (_ascii_digit(points[index]) or _script_of(points[index]) is not None)

    i = 0
    while i < len(points):
        point = points[i]
        char = chr(point)
        if point == 0x20:
            if previous in ("start", "space"):
                return False
            words += 1
            plain.append(" ")
            words_read.end()
            previous = "space"
        elif _ascii_digit(point):
            if previous == "digit":
                runs[-1] += char
            else:
                runs.append(char)
            plain.append(char)
            words_read.unit += SKELETON.get(char, char)
            words_read.capitals = 0
            words_read.last_case = "none"
            previous = "digit"
        elif char in punctuation:
            # A sign between two letters or digits is read as the letter it is drawn as: "P!N", "passw()rd"
            end = i
            while end < len(points) and chr(points[end]) in INNER_SIGNS and chr(points[end]) in punctuation:
                end += 1
            if end > i and previous in ("letter", "mark", "digit") and letter_or_digit(end):
                for j in range(i, end):
                    sign = chr(points[j])
                    words_read.unit += SKELETON.get(sign, "")
                    plain.append(sign)
                words_read.capitals = 0
                words_read.last_case = "none"
                previous = "punctuation"
                i = end
                continue
            # A full stop ends an abbreviation or stands inside a number: after one letter ("J."), after a listed
            # abbreviation ("Ltd."), or between two digits ("2.5")
            if char == ".":
                decimal = previous == "digit" and i + 1 < len(points) and _ascii_digit(points[i + 1])
                short = previous in ("letter", "mark") and (run == 1 or run_base in VALUE_ABBREVIATIONS)
                if not decimal and not short:
                    return False
            plain.append(char)
            words_read.end()
            previous = "punctuation"
        elif point in VALUE_MARKS or (script is not None and point in script.marks):
            # A mark stands on a letter, and a letter carries only a few
            if previous not in ("letter", "mark"):
                return False
            marks += 1
            if marks > VALUE_MAX_MARKS:
                return False
            previous = "mark"
        else:
            own = _script_of(point)
            # Every letter of a value is of one script: a look-alike from another script has no place in it
            if own is None or (script is not None and own is not script):
                return False
            script = own
            letters += 1
            marks = 0
            base = value_letter_base(point)
            letter_case = "upper" if 0x41 <= point <= 0x5A else "lower" if 0x61 <= point <= 0x7A else "none"
            if words_read.last_case == "lower" and letter_case == "upper":
                # A capital after a small letter starts a word: "EnterPIN" is "Enter", "PIN"
                words_read.end()
            elif letter_case == "lower" and words_read.capitals >= 2:
                # After a run of capitals, the last capital may end that word or start the next, so it stands alone:
                # "PINcode" is "PI", "N", "code". Neighbours are also read together
                last = words_read.unit[-1:]
                words_read.unit = words_read.unit[:-1]
                words_read.end()
                words_read.units.append(last)
            words_read.unit += "".join(SKELETON.get(item, item) for item in base)
            words_read.capitals = words_read.capitals + 1 if letter_case == "upper" else 0
            words_read.last_case = letter_case
            plain.append("x" if base == "." else base[0])
            if previous not in ("letter", "mark"):
                run = 0
                run_base = ""
            run += 1
            run_base += base
            previous = "letter"
        i += 1
    words_read.end()
    units = words_read.units
    if previous == "space" or letters < 1 or words > shape["max_words"]:
        return False
    # Digits: a few, or one year and nothing else
    digits = len("".join(runs))
    year = shape["year"] and len(runs) == 1 and digits == 4 and VALUE_YEARS[0] <= int(runs[0]) <= VALUE_YEARS[1]
    if digits > shape["max_digits"] and not year:
        return False
    # How a web address is written: "www." in any case; a "." with two letters straight after it; or a "." between
    # a letter and two characters that read as letters ("help.c0m", "help.1o")
    written = "".join(plain)
    if "www." in written or _ADDRESS_DOT.search(written) is not None or _ADDRESS_DOT_DIGITS.search(written) is not None:
        return False
    if _holds_word(units, _VALUE_SECRETS):
        return False
    # A name of several words may not tell the reader to do something, or how to reach somebody
    return not (shape["phrase"] and _holds_word(units, _VALUE_PHRASE_WORDS))


def _currency_word(word: str) -> bool:
    return ascii_lower(word) in CURRENCY_WORDS


def _accept_amount(value: str) -> bool:
    """An amount: a number, with a currency before it, after it or both. No leading zero, at most nine digits before
    the decimal mark, thousands in threes when grouped, at most two decimals. Seven or more digits are an amount
    only next to a currency or with their thousands grouped by commas."""
    points = [ord(char) for char in value]
    if len(points) < 1 or len(points) > 24:
        return False

    def at_(index: int) -> Optional[int]:
        return points[index] if 0 <= index < len(points) else None

    def is_letter(point: Optional[int]) -> bool:
        return point is not None and (0x41 <= point <= 0x5A or 0x61 <= point <= 0x7A)

    position = [0]

    def sign() -> bool:
        point = at_(position[0])
        if point is not None and chr(point) in CURRENCY_SIGNS:
            position[0] += 1
            return True
        return False

    def word() -> str:
        end = position[0]
        while is_letter(at_(end)):
            end += 1
        text = "".join(chr(point) for point in points[position[0] : end])
        position[0] = end
        return text

    def space() -> bool:
        point = at_(position[0])
        if point is not None and point in _VALUE_SPACES:
            position[0] += 1
            return True
        return False

    # Before the number: a sign, a currency word, or a prefix letter straight before the digits ("N5,000")
    currency = False
    if sign():
        space()
        currency = True
    elif is_letter(at_(position[0])):
        text = word()
        spaced = space()
        if not (_currency_word(text) or (not spaced and ascii_lower(text) in CURRENCY_PREFIXES)):
            return False
        currency = True
    # The number
    digits_from = position[0]
    while _ascii_digit(at_(position[0])):
        position[0] += 1
    whole = position[0] - digits_from
    if whole < 1:
        return False
    first = whole
    if at_(digits_from) == 0x30 and first > 1:
        return False

    def three(start: int) -> bool:
        return (
            _ascii_digit(at_(start)) and _ascii_digit(at_(start + 1)) and _ascii_digit(at_(start + 2)) and not _ascii_digit(at_(start + 3))
        )

    separator = at_(position[0])
    grouped = False
    if first <= 3 and at_(digits_from) != 0x30 and separator is not None and separator in (0x2C, 0x2E, 0x20, 0xA0, 0x202F):
        while at_(position[0]) == separator and three(position[0] + 1):
            position[0] += 4
            whole += 3
            grouped = True
    if whole > 9:
        return False
    # The decimal part: a mark that isn't the grouping separator, then one or two digits
    mark = at_(position[0])
    if mark in (0x2E, 0x2C) and not (grouped and mark == separator) and _ascii_digit(at_(position[0] + 1)):
        decimals = 2 if _ascii_digit(at_(position[0] + 2)) else 1
        if _ascii_digit(at_(position[0] + 1 + decimals)):
            return False
        position[0] += 1 + decimals
    # After the number: nothing, or a currency with at most one space before it
    spaced = space()
    if sign():
        currency = True
    elif is_letter(at_(position[0])):
        if not _currency_word(word()):
            return False
        currency = True
    elif spaced:
        return False
    if position[0] != len(points):
        return False
    # A long number is an amount only when something says so: a currency next to it, or commas between its thousands
    return whole < _LONG_NUMBER_DIGITS or currency or (grouped and separator == 0x2C)


def accept_placeholder_value(name: str, value: Any) -> bool:
    """Whether an app may put a value it got from Clikgate at delivery into a signed text. Such values aren't signed,
    so only narrow shapes are let through. ``goal_progress`` is made by the app itself and never accepted from
    outside. Everything here is decided by the tables of data.json."""
    if not isinstance(value, str):
        return False
    if name == "reward_amount":
        return _accept_amount(value)
    if name in ("first_name_of_referrer", "campaign_name", "partner_display_name"):
        return _accept_name(value, VALUE_SHAPES[name])
    return False
