"""The text rules: folding a text so look-alikes, case and digits of any script compare as one thing, then finding
requests for secrets, blocked words and contact details in it. Every step follows the reference and uses the
fixed tables of ``data.json``, so every SDK gives the same answer for the same text."""

from __future__ import annotations

import re
import unicodedata
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

from ._util import get, js_trim
from .data import (
    CLAUSE_ENDS,
    COMMAS,
    CURRENCY_SIGNS,
    CURRENCY_WORDS,
    IGNORABLE,
    LEET,
    LOOKALIKES,
    LOWERCASE,
    MARKS,
    QUESTION_MARKS,
    REPORT_REACH,
    REQUEST_GAP,
    REQUEST_REACH,
    REQUEST_WORDS,
    SECRET_WORDS,
    SEPARATORS,
    TOP_LEVEL_DOMAINS,
    UNSPACED_SCRIPTS,
    WORD_LIKE_DOMAINS,
    digit_value,
    in_ranges,
)

# FOLDING


def _lookalikes(text: str) -> str:
    return "".join(LOOKALIKES.get(char, char) for char in text)


def fold(text: str) -> str:
    """Look-alikes to Latin letters, NFKD, look-alikes again, invisible characters out, lowercase one code point at
    a time inside the ``lowercase`` blocks, decimal digits of any script to 0-9."""
    decomposed = _lookalikes(unicodedata.normalize("NFKD", _lookalikes(text)))
    out: List[str] = []
    for char in decomposed:
        code = ord(char)
        if in_ranges(code, IGNORABLE):
            continue
        digit = digit_value(code)
        if digit >= 0:
            out.append(str(digit))
            continue
        if in_ranges(code, LOWERCASE):
            lower = char.lower()
            out.append(lower if len(lower) == 1 else char)
            continue
        out.append(char)
    return "".join(out)


def _ascii_word(char: Optional[str]) -> bool:
    return char is not None and ("a" <= char <= "z" or "0" <= char <= "9")


def _digit(char: Optional[str]) -> bool:
    return char is not None and "0" <= char <= "9"


def _letter(char: Optional[str]) -> bool:
    return char is not None and "a" <= char <= "z"


def _word_char(char: str) -> bool:
    code = ord(char)
    if code < 0x80:
        return _ascii_word(char)
    return not in_ranges(code, SEPARATORS)


def _strip_marks(text: str) -> str:
    return "".join(char for char in text if not in_ranges(ord(char), MARKS))


# WORDS


class _Token:
    __slots__ = ("break_before", "comma_before", "first", "last", "question", "text")

    def __init__(self, text: str, first: int, last: int, break_before: bool, comma_before: bool, question: bool) -> None:
        self.text = text
        #: the first and one past the last index of the plain words this word covers
        self.first = first
        self.last = last
        self.break_before = break_before
        self.comma_before = comma_before
        self.question = question


class _TokenState:
    __slots__ = ("clause", "comma", "current", "pending_break")

    def __init__(self) -> None:
        self.current = ""
        self.pending_break = False
        self.comma = False
        self.clause = 0


def _tokens(folded: str) -> List[_Token]:
    chars = list(folded)
    out: List[_Token] = []
    state = _TokenState()

    def flush() -> None:
        if state.current == "":
            return
        if state.pending_break:
            state.clause = len(out)
        out.append(_Token(state.current, len(out), len(out) + 1, state.pending_break, state.comma, False))
        state.current = ""
        state.pending_break = False
        state.comma = False

    i = 0
    while i < len(chars):
        char = chars[i]
        if _word_char(char):
            state.current += char
            i += 1
            continue
        if char in ("@", "$") and _ascii_word(get(chars, i - 1)):
            end = i
            while get(chars, end) in ("@", "$"):
                end += 1
            if _ascii_word(get(chars, end)):
                state.current += "".join(chars[i:end])
                i = end
                continue
        flush()
        if char in CLAUSE_ENDS or (char == "." and not (_digit(get(chars, i - 1)) and _digit(get(chars, i + 1)))):
            state.pending_break = True
            if char in QUESTION_MARKS:
                for j in range(state.clause, len(out)):
                    out[j].question = True
        elif char in COMMAS:
            state.comma = True
        i += 1
    flush()
    return out


def _joined(plain: List[_Token]) -> List[_Token]:
    """The same words with every run of single-character words joined into one (``p i n``, ``o.t.p``)."""
    out: List[_Token] = []
    run: List[_Token] = []

    def flush() -> None:
        if len(run) >= 2:
            first = run[0]
            out.append(
                _Token(
                    "".join(token.text for token in run), first.first, run[-1].last, first.break_before, first.comma_before, first.question
                )
            )
        else:
            out.extend(run)
        run.clear()

    for token in plain:
        if len(token.text) == 1 and _ascii_word(token.text):
            run.append(token)
        else:
            flush()
            out.append(token)
    flush()
    return out


def _leet(word: str) -> str:
    return "".join(LEET.get(char, char) for char in word)


_PLAIN = re.compile(r"[a-z0-9]+")


class _Entry:
    __slots__ = ("kind", "run", "words", "written")

    def __init__(self, written: str, kind: str, words: List[str], run: str) -> None:
        self.written = written
        self.kind = kind
        self.words = words
        self.run = run


def _entry(written: str) -> Optional[_Entry]:
    exact = written.startswith("=")
    shown = written[1:] if exact else written
    folded = fold(shown)
    words = [token.text for token in _tokens(folded)]
    if not words:
        return None
    if exact:
        return _Entry(shown, "exact", words, "")
    if any(in_ranges(ord(char), UNSPACED_SCRIPTS) for char in folded):
        return _Entry(shown, "unspaced", words, "".join(words))
    if all(_PLAIN.fullmatch(word) for word in words):
        return _Entry(shown, "plain", words, "")
    return _Entry(shown, "loose", [_strip_marks(word) for word in words], "")


def _entries(items: Iterable[str]) -> List[_Entry]:
    seen = set()
    out: List[_Entry] = []
    for item in items:
        prepared = _entry(item)
        if prepared is None:
            continue
        key = f"{prepared.kind}:{' '.join(prepared.words)}"
        if key not in seen:
            seen.add(key)
            out.append(prepared)
    return out


def _same_word(kind: str, text_word: str, entry_word: str) -> bool:
    if kind == "loose":
        return _strip_marks(text_word) == entry_word
    if kind == "exact":
        return text_word == entry_word
    return text_word == entry_word or _leet(text_word) == entry_word


def _words_at(stream: List[_Token], kind: str, words: Sequence[str], at: int) -> bool:
    if at < 0 or at + len(words) > len(stream):
        return False
    for j, word in enumerate(words):
        token = stream[at + j]
        if (j > 0 and token.break_before) or not _same_word(kind, token.text, word):
            return False
    return True


def _occurrences(stream: List[_Token], kind: str, words: Sequence[str]) -> List[Tuple[int, int]]:
    found: List[Tuple[int, int]] = []
    for i in range(len(stream) - len(words) + 1):
        if _words_at(stream, kind, words, i):
            found.append((stream[i].first, stream[i + len(words) - 1].last))
    return found


class WordList:
    """A prepared word list: built once from the rules, used for every text."""

    __slots__ = ("allowed", "blocked")

    def __init__(self, blocked: List[_Entry], allowed: List[_Entry]) -> None:
        self.blocked = blocked
        self.allowed = allowed


def word_list(blocked: Sequence[str], allowed_phrases: Sequence[str]) -> WordList:
    allowed = [
        item if item.kind == "unspaced" else _Entry(item.written, "loose", [_strip_marks(word) for word in item.words], item.run)
        for item in _entries(allowed_phrases)
    ]
    return WordList(_entries(blocked), allowed)


def _allowed_ranges(streams: List[List[_Token]], words: WordList) -> List[Tuple[int, int]]:
    covered: List[Tuple[int, int]] = []
    for phrase in words.allowed:
        if phrase.kind == "unspaced":
            continue
        for stream in streams:
            covered.extend(_occurrences(stream, "loose", phrase.words))
    return covered


def _inside(span: Tuple[int, int], covered: List[Tuple[int, int]]) -> bool:
    return any(span[0] >= low and span[1] <= high for low, high in covered)


def blocked_words(text: str, words: WordList) -> List[str]:
    """The blocked words in a text, as written in the list, in the list's order. An occurrence inside an allowed
    phrase doesn't count."""
    if not words.blocked:
        return []
    plain = _tokens(fold(text))
    streams = [plain, _joined(plain)]
    covered = _allowed_ranges(streams, words)
    run = "".join(token.text for token in plain)
    for phrase in words.allowed:
        if phrase.kind == "unspaced":
            run = " ".join(run.split(phrase.run))
    out: List[str] = []
    for item in words.blocked:
        hit = False
        if item.kind == "unspaced":
            hit = item.run in run
        else:
            for stream in streams:
                if any(not _inside(span, covered) for span in _occurrences(stream, item.kind, item.words)):
                    hit = True
                    break
        if hit:
            out.append(item.written)
    return out


# REQUESTS FOR SECRETS


class _Pattern:
    __slots__ = ("kind", "parts", "written")

    def __init__(self, written: str, kind: str, parts: List[List[str]]) -> None:
        self.written = written
        self.kind = kind
        self.parts = parts


def _pattern(written: str) -> Optional[_Pattern]:
    exact = written.startswith("=")
    body = written[1:] if exact else written
    pieces = [_entry(("=" if exact else "") + js_trim(piece)) for piece in body.split("...")]
    if not pieces or any(piece is None or piece.kind == "unspaced" for piece in pieces):
        return None
    parts = [piece for piece in pieces if piece is not None]
    kind = "exact" if exact else ("plain" if all(piece.kind == "plain" for piece in parts) else "loose")
    return _Pattern(body, kind, [[_strip_marks(word) for word in piece.words] if kind == "loose" else list(piece.words) for piece in parts])


def _pattern_end(stream: List[_Token], item: _Pattern, at: int) -> int:
    end = at
    for index, words in enumerate(item.parts):
        found = -1
        for gap in range(1 if index == 0 else REQUEST_GAP + 1):
            start = end + gap
            token = get(stream, start)
            if index > 0 and (token is None or token.break_before):
                break
            if _words_at(stream, item.kind, words, start):
                found = start + len(words)
                break
        if found < 0:
            return -1
        end = found
    return end


class _Group:
    __slots__ = (
        "after",
        "ask",
        "bridges",
        "first_person",
        "negations",
        "objects",
        "request_words",
        "requests",
        "third_party",
        "to",
        "void_before",
    )

    def __init__(self, words: Dict[str, List[str]], extra_requests: Sequence[str]) -> None:
        self.requests = [item for item in (_pattern(text) for text in [*words["requests"], *extra_requests]) if item is not None]
        self.request_words = [(item.kind, word) for item in self.requests for part in item.parts for word in part]
        self.after = _entries(words["after"])
        self.negations = _entries(words["negations"])
        self.bridges = _entries(words["bridges"])
        self.void_before = _entries(words["voidBefore"])
        self.ask = _entries(words["ask"])
        self.objects = _entries(words["objects"])
        self.to = _entries(words["to"])
        self.third_party = _entries(words["thirdParty"])
        self.first_person = _entries(words["firstPerson"])


class SecretRequestRules:
    """The prepared rule against requests for secrets: built once from the settings."""

    __slots__ = ("groups", "secrets")

    def __init__(self, groups: List[_Group], secrets: List[_Entry]) -> None:
        self.groups = groups
        self.secrets = secrets


def secret_request_rules(
    languages: Sequence[str], extra_secrets: Sequence[str] = (), extra_requests: Sequence[str] = ()
) -> SecretRequestRules:
    """``languages`` choose the built-in lists; ``extra_secrets`` and ``extra_requests`` are the organisation's own.
    No language: the rule is off."""
    groups: List[_Group] = []
    secret_words: List[str] = list(SECRET_WORDS.get("all", []))
    for language in languages:
        words = REQUEST_WORDS.get(language)
        if words is None:
            continue
        secret_words.extend(SECRET_WORDS.get(language, []))
        groups.append(_Group(words, extra_requests))
    secrets = [] if not groups else [item for item in _entries([*secret_words, *extra_secrets]) if item.kind != "unspaced"]
    return SecretRequestRules(groups, secrets)


def _is_one(entries: List[_Entry], token: Optional[_Token]) -> bool:
    return token is not None and any(len(item.words) == 1 and _same_word(item.kind, token.text, item.words[0]) for item in entries)


def _is_request_word(group: _Group, token: _Token) -> bool:
    return any(_same_word(kind, token.text, word) for kind, word in group.request_words)


def _negated(group: _Group, stream: List[_Token], at: int) -> bool:
    for i in range(at - 1, -1, -1):
        following = stream[i + 1]
        current = stream[i]
        if following.break_before:
            return False
        if following.comma_before and not _is_request_word(group, current):
            return False
        for negation in group.negations:
            start = i - len(negation.words) + 1
            if not _words_at(stream, negation.kind, negation.words, start):
                continue
            voided = start > 0 and not stream[start].break_before and _is_one(group.void_before, stream[start - 1])
            if not voided:
                return True
        if not _is_one(group.bridges, current) and not _is_request_word(group, current):
            return False
    return False


def _reported(group: _Group, stream: List[_Token], at: int) -> bool:
    if not group.to or at < 2 or stream[at].break_before or not _is_one(group.to, get(stream, at - 1)):
        return False
    i = at - 2

    def skippable(token: Optional[_Token]) -> bool:
        return _is_one(group.objects, token) or _is_one(group.bridges, token)

    while i >= 0 and not stream[i + 1].break_before and not _is_one(group.ask, stream[i]) and skippable(stream[i]):
        i -= 1
    if i < 0 or stream[i + 1].break_before or not _is_one(group.ask, stream[i]):
        return False
    for j in range(i + 1, at):
        if _is_one(group.first_person, stream[j]):
            return False
    j = i - 1
    while j >= 0 and j >= i - REPORT_REACH:
        if stream[j + 1].break_before or _is_one(group.first_person, stream[j]):
            return False
        if _is_one(group.third_party, stream[j]):
            return True
        j -= 1
    return False


def secret_requests(text: str, rules: SecretRequestRules, words: WordList) -> List[str]:
    """The requests for secrets in a text, each once, as ``<request word> … <secret word>`` in the lists' own
    spelling. Plain mentions of a secret are not requests."""
    if not rules.groups:
        return []
    plain = _tokens(fold(text))
    streams = [plain, _joined(plain)]
    covered = _allowed_ranges(streams, words)
    found: Dict[str, List[object]] = {}

    def note(key: str, value: str, excused: bool) -> None:
        earlier = found.get(key)
        if earlier is None:
            found[key] = [value, excused]
        elif excused:
            earlier[1] = True

    for index, stream in enumerate(streams):
        secrets_at: Dict[int, Tuple[int, str]] = {}
        for secret in rules.secrets:
            for i in range(len(stream) - len(secret.words) + 1):
                if i not in secrets_at and _words_at(stream, secret.kind, secret.words, i):
                    secrets_at[i] = (i + len(secret.words), secret.written)
        if not secrets_at:
            continue

        def excused(group: _Group, at: int, start: int, end: int, stream: List[_Token] = stream) -> bool:
            return (
                _inside((stream[start].first, stream[end - 1].last), covered)
                or (not stream[at].question and _negated(group, stream, at))
                or _reported(group, stream, at)
            )

        for group in rules.groups:
            for request in group.requests:
                for at in range(len(stream)):
                    end = _pattern_end(stream, request, at)
                    if end < 0:
                        continue
                    start = end
                    while start <= end + REQUEST_REACH and start < len(stream):
                        if stream[start].break_before:
                            break
                        secret_at = secrets_at.get(start)
                        if secret_at is None:
                            start += 1
                            continue
                        note(f"{index}:{at}:{request.written}", f"{request.written} … {secret_at[1]}", excused(group, at, at, secret_at[0]))
                        break
            for word in group.after:
                for start, (secret_end, secret_written) in secrets_at.items():
                    at = secret_end
                    while at <= secret_end + REQUEST_GAP and at < len(stream):
                        if stream[at].break_before:
                            break
                        if not _words_at(stream, word.kind, word.words, at):
                            at += 1
                            continue
                        note(
                            f"{index}:{start}:{word.written}:after",
                            f"{secret_written} … {word.written}",
                            excused(group, start, start, at + len(word.words)),
                        )
                        break
    out: List[str] = []
    for value, was_excused in found.values():
        if not was_excused and value not in out:
            out.append(str(value))
    return out


# CONTACT DETAILS


class ContactAllowances:
    """What the organisation allows in text: contact details (folded) and its web domains."""

    __slots__ = ("domains", "entries")

    def __init__(self, entries: List[str], domains: List[str]) -> None:
        self.entries = entries
        self.domains = domains


def contact_allowances(contact_details: Sequence[str], domains: Sequence[str]) -> ContactAllowances:
    return ContactAllowances([js_trim(fold(item)) for item in contact_details], [item.lower() for item in domains])


def _digits_of(text: str) -> str:
    return "".join(char for char in text if "0" <= char <= "9")


_HOST_ENTRY = re.compile(r"[a-z0-9-]+(\.[a-z0-9-]+)+")


def _host_allowed(host: str, allow: ContactAllowances) -> bool:
    for pattern in allow.domains:
        if host.endswith(pattern[1:]) if pattern.startswith("*.") else host == pattern:
            return True
    return any(_HOST_ENTRY.fullmatch(item) is not None and (host == item or host.endswith(f".{item}")) for item in allow.entries)


def _in_range(value: str, low: int, high: int) -> bool:
    return low <= int(value) <= high


def _is_date(groups: List[str]) -> bool:
    def year(value: str) -> bool:
        return len(value) == 4 and _in_range(value, 1900, 2100)

    def short(value: str) -> bool:
        return len(value) <= 2

    if len(groups) == 2:
        return year(groups[0]) and year(groups[1])
    if len(groups) != 3:
        return False
    a, b, c = groups
    if short(a) and short(b) and year(c):
        return (_in_range(a, 1, 31) and _in_range(b, 1, 12)) or (_in_range(a, 1, 12) and _in_range(b, 1, 31))
    return year(a) and short(b) and short(c) and _in_range(b, 1, 12) and _in_range(c, 1, 31)


_NUMBER_SEPARATORS = " -.()"
_SPACES = "\t\n\x0b\x0c\r \x85\u1680\u2028\u2029"


def _is_amount(chars: List[str], start: int, stop: int) -> bool:
    before = start - 1
    if get(chars, before) == " ":
        before -= 1
    sign = get(chars, before)
    if sign is not None and sign in CURRENCY_SIGNS:
        return True
    if _letter(sign):
        first = before
        while _letter(get(chars, first - 1)):
            first -= 1
        if not _digit(get(chars, first - 1)) and "".join(chars[first : before + 1]) in CURRENCY_WORDS:
            return True
    after = stop
    if get(chars, after) == " ":
        after += 1
    following = get(chars, after)
    if following is not None and following in CURRENCY_SIGNS:
        return True
    if _letter(following):
        end = after
        while _letter(get(chars, end)):
            end += 1
        if not _digit(get(chars, end)) and "".join(chars[after:end]) in CURRENCY_WORDS:
            return True
    return False


def contact_details(text: str, allow: ContactAllowances) -> List[Dict[str, str]]:
    """The contact details in a text, in the order found, each kind and value once: ``{"kind", "value"}``."""
    chars = list(fold(text))
    length = len(chars)
    found: List[Dict[str, str]] = []

    def add(kind: str, value: str) -> None:
        if not any(item["kind"] == kind and item["value"] == value for item in found):
            found.append({"kind": kind, "value": value})

    def piece(start: int, stop: int) -> str:
        return "".join(chars[max(start, 0) : stop])

    def allowed_text(value: str) -> bool:
        return value in allow.entries

    taken = [False] * length

    def take(start: int, stop: int) -> None:
        for i in range(max(start, 0), min(stop, length)):
            taken[i] = True

    def is_local(char: Optional[str]) -> bool:
        return _ascii_word(char) or (char is not None and char in "._%+-")

    def is_label(char: Optional[str]) -> bool:
        return _ascii_word(char) or char == "-"

    def host(start: int) -> Tuple[int, List[str]]:
        labels: List[str] = []
        at = start
        while True:
            first = at
            while is_label(get(chars, at)):
                at += 1
            if at == first:
                break
            labels.append(piece(first, at))
            if get(chars, at) == "." and is_label(get(chars, at + 1)):
                at += 1
            else:
                break
        return at, labels

    def until_space(start: int) -> int:
        at = start
        while at < length and at - start < 200 and chars[at] not in _SPACES:
            at += 1
        return at

    # Email addresses
    for i in range(length):
        if chars[i] != "@":
            continue
        start = i
        while is_local(get(chars, start - 1)):
            start -= 1
        end, labels = host(i + 1)
        last = labels[-1] if labels else None
        if start == i or len(labels) < 2 or last is None or re.fullmatch(r"[a-z]{2,}", last) is None:
            continue
        value = piece(start, end)
        take(start, end)
        if not allowed_text(value):
            add("email_address", value)

    # Web addresses: a scheme, "www.", or a host that ends in a known top-level domain
    i = 0
    while i < length:
        if taken[i]:
            i += 1
            continue
        before = get(chars, i - 1)
        if chars[i] == ":" and get(chars, i + 1) == "/" and get(chars, i + 2) == "/" and _letter(before):
            start = i
            while _ascii_word(get(chars, start - 1)) or get(chars, start - 1) in ("+", ".", "-"):
                start -= 1
            end = until_space(i + 3)
            _target_end, target_labels = host(i + 3)
            take(start, end)
            if not (piece(start, i) == "https" and len(target_labels) >= 2 and _host_allowed(".".join(target_labels), allow)):
                add("web_address", piece(start, end))
            i = end + 1
            continue
        if not is_label(chars[i]) or is_label(before) or before in (".", "@"):
            i += 1
            continue
        target_end, labels = host(i)
        last = labels[-1]
        name = ".".join(labels)
        path = get(chars, target_end) == "/"
        second = labels[-2] if len(labels) >= 2 else None
        is_address = (
            len(labels) >= 2
            and second is not None
            and re.search(r"[a-z]", second) is not None
            and not is_label(get(chars, target_end))
            and ((labels[0] == "www" and len(labels) >= 2) or last in TOP_LEVEL_DOMAINS or (path and last in WORD_LIKE_DOMAINS))
        )
        if is_address:
            end = until_space(target_end) if path else target_end
            take(i, end)
            if not _host_allowed(name, allow):
                add("web_address", piece(i, end))
        i = max(i, target_end - 1) + 1

    # Handles: "@name" that isn't the middle of an email address
    for i in range(length):
        if chars[i] != "@" or taken[i] or _ascii_word(get(chars, i - 1)):
            continue
        end = i + 1
        while _ascii_word(get(chars, end)) or get(chars, end) in ("_", "."):
            end += 1
        while end > i + 1 and chars[end - 1] == ".":
            end -= 1
        if end - i - 1 < 3:
            continue
        value = piece(i, end)
        if not allowed_text(value):
            add("social_handle", value)

    # USSD codes: *123#, *123*4*5#
    i = 0
    while i < length:
        if chars[i] != "*" or not _digit(get(chars, i + 1)):
            i += 1
            continue
        at = i
        while get(chars, at) == "*" and _digit(get(chars, at + 1)):
            at += 1
            while _digit(get(chars, at)):
                at += 1
        if get(chars, at) != "#":
            i += 1
            continue
        value = piece(i, at + 1)
        take(i, at + 1)
        if not allowed_text(value):
            add("ussd_code", value)
        i = at + 1

    # Phone and account numbers: 7 or more digits, alone or in groups with up to three separators between them
    i = 0
    while i < length:
        if not _digit(chars[i]) or _digit(get(chars, i - 1)):
            i += 1
            continue
        plus = get(chars, i - 1) == "+"
        groups: List[str] = []
        at = i
        end = i
        brackets = False
        while True:
            start = at
            while _digit(get(chars, at)):
                at += 1
            groups.append(piece(start, at))
            end = at
            following = at
            while following - at < 3 and get(chars, following) is not None and str(get(chars, following)) in _NUMBER_SEPARATORS:
                following += 1
            if following == at or not _digit(get(chars, following)):
                break
            between = piece(at, following)
            if "(" in between or ")" in between:
                brackets = True
            at = following
        digits = "".join(groups)
        first = i - 1 if plus else i
        value = piece(first, end)
        was_taken = any(taken[max(first, 0) : end])
        i = end
        if len(digits) < 7 or was_taken:
            continue
        if not plus and not brackets and _is_date(groups):
            continue
        if not plus and not brackets and _is_amount(chars, first, end):
            continue
        if any(len(_digits_of(item)) >= 7 and _digits_of(item) == digits for item in allow.entries):
            continue
        add("phone_or_account_number", value)
    return found


_PLACEHOLDER = re.compile(r"\{([^{}]*)\}")


def placeholders_in(text: str) -> List[str]:
    """The ``{name}`` tokens of a text: what it asks the phone to fill in."""
    out: List[str] = []
    for match in _PLACEHOLDER.finditer(text):
        if match.group(1) not in out:
            out.append(match.group(1))
    return out
