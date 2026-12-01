"""What an app does with a signed message, written out as a reference check (Clikgate's delivery and the mobile
SDKs are held to the same vectors). Nothing here signs."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Sequence

from ._util import ascii_lower, utf8
from .canonical import MAX_CANONICAL_BYTES
from .data import (
    CURRENCY_PREFIXES,
    CURRENCY_SIGNS,
    CURRENCY_WORDS,
    SKELETON,
    VALUE_MARKS,
    VALUE_MAX_MARKS,
    VALUE_SCRIPTS,
    VALUE_SHAPES,
    ValueScript,
)
from .document import read_message_document, read_revocation_notice
from .keys import KeyTextError, PublicKey, parse_public_key
from .signature import verify_document
from .text import fold, value_secret_words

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


def verify_manifest(
    manifest: Dict[str, Any], trust: AppTrust, state: AppState, now_seconds: int, paired: bool = False, preview_id: Optional[str] = None
) -> List[Dict[str, Any]]:
    """One manifest: the revocations first, then every message, in order."""
    for notice in manifest.get("revocations") or []:
        accept_revocation(notice, trust, state)
    return [verify_message(entry, trust, state, now_seconds, paired, preview_id) for entry in manifest["messages"]]


def may_show_now(document: Dict[str, Any], trust: AppTrust, now_seconds: int, paired: bool = False) -> bool:
    """Whether an app may show a verified message at this moment: not before its start, by the app's own clock. A
    paired test phone may be shown a Test message outside its window; a preview follows its window."""
    if trust.mode == "test" and paired is True and document["preview"] is False:
        return True
    return document["not_before"] is None or now_seconds >= document["not_before"]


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
_VALUE_SPACES = (0x20, 0xA0, 0x202F)
_LONG_NUMBER_DIGITS = 7
_ADDRESS_DOT = re.compile(r"\.[a-z]{2}")
_ADDRESS_DOT_DIGITS = re.compile(r"[a-z]\.[a-z013457]{2}")


def _ascii_digit(code_point: Optional[int]) -> bool:
    return code_point is not None and 0x30 <= code_point <= 0x39


def _same_or_plural(unit: str, word: str) -> bool:
    return unit in (word, f"{word}s", f"{word}es")


def _holds_secret(units: List[str]) -> bool:
    """True when the words of a value, as a phone reads them, hold one of the built-in secret words."""
    for i, unit in enumerate(units):
        pair = unit + units[i + 1] if i + 1 < len(units) else None
        # A run of single characters reads as one word: "P I N", "O.T.P"
        run = ""
        if len(unit) == 1 and (i == 0 or len(units[i - 1]) != 1):
            j = i
            while j < len(units) and len(units[j]) == 1:
                run += units[j]
                j += 1
        for secret in _VALUE_SECRETS:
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
    letters = digits = marks = 0
    words = 1
    previous = "start"
    plain: List[str] = []
    # For the secret words: the value's words as a phone reads them. A word also ends where its case changes
    words_read = _Units()

    for point in points:
        char = chr(point)
        if point == 0x20:
            if previous in ("start", "space"):
                return False
            words += 1
            plain.append(" ")
            words_read.end()
            previous = "space"
        elif _ascii_digit(point):
            digits += 1
            plain.append(char)
            words_read.unit += SKELETON.get(char, char)
            words_read.capitals = 0
            words_read.last_case = "none"
            previous = "digit"
        elif char in punctuation:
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
            previous = "letter"
    words_read.end()
    units = words_read.units
    if previous == "space" or letters < 1 or digits > shape["max_digits"] or words > shape["max_words"]:
        return False
    # How a web address is written: "www." in any case; a "." with two letters straight after it; or a "." between
    # a letter and two characters that read as letters ("help.c0m", "help.1o")
    written = "".join(plain)
    if "www." in written or _ADDRESS_DOT.search(written) is not None or _ADDRESS_DOT_DIGITS.search(written) is not None:
        return False
    return not _holds_secret(units)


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
