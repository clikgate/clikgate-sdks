"""The text rules: folding a text so that case, accents, look-alike letters and digits of any script compare as one
thing, then finding requests for secrets, blocked words and contact details in it. Every step uses only the fixed
tables of ``data.json`` and ``fold.json``: nothing here asks Python about Unicode (no normalisation, no case
mapping, no character classes), so every Clikgate SDK gives the same answer for the same text."""

from __future__ import annotations

import re
from typing import Dict, Iterable, List, Optional, Sequence, Set, Tuple, Union

from ._util import trim_spaces
from .data import (
    CLAUSE_ENDS,
    COMMAS,
    CONDITION_REACH,
    CURRENCY_PREFIXES,
    CURRENCY_SIGNS,
    CURRENCY_WORDS,
    DIGIT_LETTERS,
    DIRECTION_MARKS,
    DIRECTION_OVERRIDES,
    FOLD_MAP,
    FOLD_REMOVE,
    INNER_SIGNS,
    LINE_BREAKS,
    MARKS,
    NEGATION_REACH,
    NUMBER_SEPARATORS,
    QUESTION_MARKS,
    REPORT_REACH,
    REQUEST_GAP,
    REQUEST_REACH,
    REQUEST_WORDS,
    RIGHT_TO_LEFT,
    SECRET_WORDS,
    SEPARATORS,
    SKELETON,
    SPACES,
    TOP_LEVEL_DOMAINS,
    UNICODE_TOP_LEVEL_DOMAINS,
    UNSPACED_SCRIPTS,
    WARNING_REACH,
)

# FOLDING


def _is_mark(code_point: int) -> bool:
    return code_point >= 0x300 and code_point in MARKS


def fold(value: str) -> str:
    """Folds a text for matching, one code point at a time, with the folding table and nothing else: a code point of
    the table's ``remove`` ranges is dropped; a Hangul syllable comes apart into its letters by arithmetic; any other
    code point is replaced by what the table's ``map`` gives for it (A to Z by arithmetic), or kept. Then every run
    of marks is put in ascending order."""
    out: List[int] = []
    for char in value:
        code_point = ord(char)
        if code_point < 0x80:
            out.append(code_point + 0x20 if 0x41 <= code_point <= 0x5A else code_point)
        elif code_point in FOLD_REMOVE:
            continue
        elif 0xAC00 <= code_point <= 0xD7A3:
            index = code_point - 0xAC00
            out.append(0x1100 + index // 588)
            out.append(0x1161 + (index % 588) // 28)
            if index % 28 != 0:
                out.append(0x11A7 + index % 28)
        else:
            mapped = FOLD_MAP.get(code_point)
            if mapped is None:
                out.append(code_point)
            else:
                out.extend(ord(item) for item in mapped)
    i = 0
    while i < len(out):
        if not _is_mark(out[i]):
            i += 1
            continue
        end = i
        while end < len(out) and _is_mark(out[end]):
            end += 1
        if end - i > 1:
            out[i:end] = sorted(out[i:end])
        i = end
    return "".join(chr(item) for item in out)


def _without_marks(folded: str) -> str:
    """A folded text without its marks."""
    return "".join(char for char in folded if not _is_mark(ord(char)))


def _skeleton(bare: str) -> str:
    """A word with look-alike signs and digits read as letters (``p1n``, ``pln``, ``p!n`` are all ``pin``)."""
    return "".join(SKELETON.get(char, char) for char in bare)


def text_direction(value: str) -> str:
    """What a text does with the order it is read in: ``refused`` when it holds a direction override, or a direction
    mark and no right-to-left letter; ``mixed`` when it holds direction marks next to right-to-left letters (its
    words are then also read in reverse); ``plain`` otherwise."""
    marks = False
    right_to_left = False
    for char in value:
        code_point = ord(char)
        if code_point < 0x590:
            continue
        if code_point in DIRECTION_OVERRIDES:
            return "refused"
        if code_point in DIRECTION_MARKS:
            marks = True
        elif code_point in RIGHT_TO_LEFT:
            right_to_left = True
    if not marks:
        return "plain"
    return "mixed" if right_to_left else "refused"


# WORDS


def _ascii_word(char: Optional[str]) -> bool:
    return char is not None and ("a" <= char <= "z" or "0" <= char <= "9")


def _digit(char: Optional[str]) -> bool:
    return char is not None and "0" <= char <= "9"


def _letter(char: Optional[str]) -> bool:
    return char is not None and "a" <= char <= "z"


def _word_char(char: Optional[str]) -> bool:
    if char is None:
        return False
    code_point = ord(char)
    if code_point < 0x80:
        return _ascii_word(char)
    return code_point not in SEPARATORS


def _get(items: Sequence[str], index: int) -> Optional[str]:
    return items[index] if 0 <= index < len(items) else None


class _Token:
    __slots__ = ("bare", "break_before", "comma_before", "key", "question", "raw", "single")

    def __init__(self, raw: str, bare: str, key: str, single: bool, break_before: bool, comma_before: bool) -> None:
        #: the word as folded, marks included
        self.raw = raw
        #: the word without its marks
        self.bare = bare
        #: ``bare`` with look-alike signs and digits read as letters
        self.key = key
        #: one ASCII letter or digit
        self.single = single
        #: a sentence part ended between the word before and this one
        self.break_before = break_before
        #: a comma stands between the word before and this one
        self.comma_before = comma_before
        #: the sentence part this word is in ends with a question mark
        self.question = False

    def copy(self) -> _Token:
        made = _Token(self.raw, self.bare, self.key, self.single, self.break_before, self.comma_before)
        made.question = self.question
        return made


class _Pending:
    __slots__ = ("brk", "clause_start", "comma")

    def __init__(self) -> None:
        self.brk = False
        self.comma = False
        self.clause_start = 0


def _tokens(folded: str, keep_signs: bool) -> List[_Token]:
    """The words of a folded text, with what stands between them. A word is a run of ASCII letters and digits and
    of characters from U+0080 that aren't separators; with ``keep_signs``, a run of ``@ $ ! |`` between ASCII
    letters or digits is part of it. A sentence part ends at a clause end that doesn't have a word character
    directly on both sides, and at a blank line. One line break is a space."""
    chars = list(folded)
    out: List[_Token] = []
    current: List[str] = []
    pending = _Pending()
    line_breaks = 0

    def flush() -> None:
        if not current:
            return
        raw = "".join(current)
        bare = _without_marks(raw)
        if bare != "":
            if pending.brk:
                pending.clause_start = len(out)
            out.append(
                _Token(
                    raw,
                    bare,
                    _skeleton(bare),
                    len(bare) == 1 and _ascii_word(bare),
                    pending.brk and len(out) > 0,
                    pending.comma and len(out) > 0,
                )
            )
            pending.brk = False
            pending.comma = False
        current.clear()

    i = 0
    while i < len(chars):
        char = chars[i]
        if _word_char(char):
            current.append(char)
            line_breaks = 0
            i += 1
            continue
        if keep_signs and char in INNER_SIGNS and _ascii_word(_get(chars, i - 1)):
            end = i
            while end < len(chars) and chars[end] in INNER_SIGNS:
                end += 1
            if _ascii_word(_get(chars, end)):
                current.extend(chars[i:end])
                i = end
                continue
        flush()
        if char in LINE_BREAKS:
            # A carriage return and its line feed are one line break
            if not (char == "\n" and _get(chars, i - 1) == "\r"):
                line_breaks += 1
            if line_breaks >= 2:
                pending.brk = True
            i += 1
            continue
        if char in SPACES:
            i += 1
            continue
        line_breaks = 0
        if char in CLAUSE_ENDS and not (_word_char(_get(chars, i - 1)) and _word_char(_get(chars, i + 1))):
            pending.brk = True
            if char in QUESTION_MARKS:
                for j in range(pending.clause_start, len(out)):
                    out[j].question = True
        elif char in COMMAS:
            pending.comma = True
        i += 1
    flush()
    return out


def _joined_singles(plain: List[_Token]) -> Optional[List[_Token]]:
    """The same words with every run of two or more single-character words joined into one (``p i n``, ``o.t.p``)."""
    out: List[_Token] = []
    run: List[_Token] = []
    joined = False

    def flush() -> bool:
        if len(run) >= 2:
            first = run[0].copy()
            bare = "".join(token.bare for token in run)
            first.raw = "".join(token.raw for token in run)
            first.bare = bare
            first.key = _skeleton(bare)
            first.single = False
            out.append(first)
            run.clear()
            return True
        out.extend(run)
        run.clear()
        return False

    for token in plain:
        if token.single:
            run.append(token)
        else:
            joined = flush() or joined
            out.append(token)
    joined = flush() or joined
    return out if joined else None


def _reversed(stream: List[_Token]) -> List[_Token]:
    """The same words in reverse order: how a line set from right to left shows them."""
    out: List[_Token] = []
    last = len(stream) - 1
    for i in range(last, -1, -1):
        token = stream[i].copy()
        token.break_before = i < last and stream[i + 1].break_before
        token.comma_before = i < last and stream[i + 1].comma_before
        out.append(token)
    return out


class PreparedText:
    """A text folded once, for the three rules that look at it."""

    __slots__ = ("direction", "folded", "folded_length", "streams", "value")

    def __init__(self, value: str) -> None:
        self.value = value
        self.folded = fold(value)
        self.direction = text_direction(value)
        #: the number of code points of the folded text
        self.folded_length = len(self.folded)
        self.streams: Optional[List[List[_Token]]] = None


def prepare_text(value: str) -> PreparedText:
    return PreparedText(value)


def _prepared(value: Union[str, PreparedText]) -> PreparedText:
    return PreparedText(value) if isinstance(value, str) else value


def _streams_of(prepared: PreparedText) -> List[List[_Token]]:
    """Every way a text's words are read: as they are; with ``@ $ ! |`` between letters as separators instead of
    letters, when that differs; each of those with runs of single characters joined, when there are any; and, for a
    text that mixes directions, all of these in reverse."""
    if prepared.streams is not None:
        return prepared.streams
    kept = _tokens(prepared.folded, True)
    base = [kept]
    if any(sign in token.raw for token in kept for sign in INNER_SIGNS):
        base.append(_tokens(prepared.folded, False))
    streams: List[List[_Token]] = []
    for stream in base:
        streams.append(stream)
        joined = _joined_singles(stream)
        if joined is not None:
            streams.append(joined)
    if prepared.direction == "mixed":
        streams.extend([_reversed(stream) for stream in list(streams)])
    prepared.streams = streams
    return streams


# LIST ENTRIES


class _Entry:
    __slots__ = ("bares", "keys", "kind", "raws", "run", "written")

    def __init__(self, written: str, kind: str, raws: List[str], bares: List[str], keys: List[str], run: str) -> None:
        #: the entry as written (reported in refusals), without a leading ``=``
        self.written = written
        #: ``loose``, ``exact`` or ``unspaced``
        self.kind = kind
        #: the entry's words as folded, marks included (what an exact entry is compared by)
        self.raws = raws
        #: the same without marks (what an excuse word is compared by)
        self.bares = bares
        #: the same with look-alikes read as letters (what a request, secret or blocked word is compared by)
        self.keys = keys
        #: for ``unspaced`` entries: the words run together, without marks
        self.run = run


def _entry(written: str) -> Optional[_Entry]:
    """A list entry. With a leading ``=`` it is ``exact``; in a script written without spaces, ``unspaced``;
    otherwise ``loose``."""
    exact = written.startswith("=")
    shown = written[1:] if exact else written
    folded = fold(shown)
    words = _tokens(folded, True)
    if not words:
        return None
    raws = [token.raw for token in words]
    bares = [token.bare for token in words]
    keys = [token.key for token in words]
    if exact:
        return _Entry(shown, "exact", raws, bares, keys, "")
    if any(ord(char) in UNSPACED_SCRIPTS for char in folded):
        return _Entry(shown, "unspaced", raws, bares, keys, "".join(bares))
    return _Entry(shown, "loose", raws, bares, keys, "")


def _entries(items: Iterable[str]) -> List[_Entry]:
    seen: Set[str] = set()
    out: List[_Entry] = []
    for item in items:
        prepared = _entry(item)
        if prepared is None:
            continue
        key = prepared.kind + ":" + " ".join(prepared.raws if prepared.kind == "exact" else prepared.keys)
        if key not in seen:
            seen.add(key)
            out.append(prepared)
    return out


def _plural(key: str, want: str) -> bool:
    return key in (want + "s", want + "es")


def _words_end(stream: List[_Token], at: int, item: _Entry, noun: bool, index: int = 0) -> int:
    """One past the last word when the words of an entry stand at ``at``, inside one sentence part; else -1. A loose
    word matches a text word with the same letters once marks are set aside and look-alikes are read as letters; it
    may also be two neighbouring text words run together. With ``noun``, a final ``s`` or ``es`` is allowed. An
    exact word matches only itself, marks included."""
    if index == len(item.keys):
        return at
    if at < 0 or at >= len(stream):
        return -1
    token = stream[at]
    if index > 0 and token.break_before:
        return -1
    if item.kind == "exact":
        return _words_end(stream, at + 1, item, noun, index + 1) if token.raw == item.raws[index] else -1
    want = item.keys[index]
    if token.key == want or (noun and _plural(token.key, want)):
        end = _words_end(stream, at + 1, item, noun, index + 1)
        if end >= 0:
            return end
    if at + 1 < len(stream):
        following = stream[at + 1]
        if not following.break_before and not following.comma_before:
            key = token.key + following.key
            if key == want or (noun and _plural(key, want)):
                return _words_end(stream, at + 2, item, noun, index + 1)
    return -1


class _Index:
    """Entries by their first word, so a text is walked once whatever the length of the list."""

    def __init__(self, items: Sequence[_Entry]) -> None:
        self.size = len(items)
        self.loose: Dict[str, List[_Entry]] = {}
        self.exact: Dict[str, List[_Entry]] = {}
        self.order: Dict[int, int] = {}
        for item in items:
            self.order[id(item)] = len(self.order)
            table = self.exact if item.kind == "exact" else self.loose
            first = item.raws[0] if item.kind == "exact" else item.keys[0]
            table.setdefault(first, []).append(item)

    def candidates(self, stream: List[_Token], at: int, noun: bool) -> List[_Entry]:
        """The entries that could start at ``at``, in the order of the list."""
        token = stream[at]
        out: List[_Entry] = []
        ids: Set[int] = set()

        def add(items: Optional[List[_Entry]]) -> None:
            for item in items or []:
                if id(item) not in ids:
                    ids.add(id(item))
                    out.append(item)

        add(self.exact.get(token.raw))
        keys = [token.key]
        if at + 1 < len(stream):
            following = stream[at + 1]
            if not following.break_before and not following.comma_before:
                keys.append(token.key + following.key)
        for key in keys:
            add(self.loose.get(key))
            if noun and key.endswith("s"):
                add(self.loose.get(key[:-1]))
                if key.endswith("es"):
                    add(self.loose.get(key[:-2]))
        if len(out) >= 2:
            out.sort(key=lambda item: self.order[id(item)])
        return out


class _WordSet:
    """Single words compared strictly: a plain entry by the word without its marks, an exact one marks and all."""

    def __init__(self, items: Iterable[str]) -> None:
        self.bares: Set[str] = set()
        self.raws: Set[str] = set()
        for item in _entries(items):
            if item.kind == "unspaced" or len(item.bares) != 1:
                continue
            if item.kind == "exact":
                self.raws.add(item.raws[0])
            else:
                self.bares.add(item.bares[0])

    def has(self, token: Optional[_Token]) -> bool:
        return token is not None and (token.bare in self.bares or token.raw in self.raws)


def _at(stream: List[_Token], index: int) -> Optional[_Token]:
    return stream[index] if 0 <= index < len(stream) else None


def _strict_at(stream: List[_Token], at: int, item: _Entry) -> bool:
    """True when the words of a strictly compared entry stand at ``at``, inside one sentence part."""
    if at < 0 or at + len(item.bares) > len(stream):
        return False
    for j in range(len(item.bares)):
        token = stream[at + j]
        if j > 0 and token.break_before:
            return False
        if (token.raw != item.raws[j]) if item.kind == "exact" else (token.bare != item.bares[j]):
            return False
    return True


# BLOCKED WORDS AND ALLOWED PHRASES


class WordList:
    """A prepared word list: built once from the rules, used for every text."""

    def __init__(self, blocked: Sequence[str], allowed_phrases: Sequence[str]) -> None:
        listed = _entries(blocked)
        self.blocked = _Index([item for item in listed if item.kind != "unspaced"])
        self.blocked_order = listed
        #: allowed phrases are compared strictly: with or without accents, never through look-alikes
        self.allowed = _entries(allowed_phrases)

    def __repr__(self) -> str:
        return f"WordList(blocked={len(self.blocked_order)}, allowed={len(self.allowed)})"


def word_list(blocked: Sequence[str], allowed_phrases: Sequence[str]) -> WordList:
    return WordList(blocked, allowed_phrases)


def _allowed_ranges(stream: List[_Token], words: WordList) -> List[Tuple[int, int]]:
    """The ranges of words that stand inside an allowed phrase."""
    covered: List[Tuple[int, int]] = []
    for phrase in words.allowed:
        if phrase.kind == "unspaced":
            continue
        for i in range(len(stream) - len(phrase.bares) + 1):
            if _strict_at(stream, i, phrase):
                covered.append((i, i + len(phrase.bares)))
    return covered


def _inside(start: int, end: int, covered: List[Tuple[int, int]]) -> bool:
    return any(start >= low and end <= high for low, high in covered)


def blocked_words(value: Union[str, PreparedText], words: WordList) -> List[str]:
    """The blocked words in a text, as they are written in the list, in the list's order. An occurrence inside an
    allowed phrase doesn't count; any other occurrence of the same word still does."""
    if not words.blocked_order:
        return []
    streams = _streams_of(_prepared(value))
    hit: Set[int] = set()
    for stream in streams:
        covered = _allowed_ranges(stream, words)
        for at in range(len(stream)):
            for item in words.blocked.candidates(stream, at, True):
                if id(item) in hit:
                    continue
                end = _words_end(stream, at, item, True)
                if end >= 0 and not _inside(at, end, covered):
                    hit.add(id(item))
    # For scripts written without spaces: the text's words run together, with allowed phrases cut out of it
    unspaced = [item for item in words.blocked_order if item.kind == "unspaced"]
    if unspaced:
        run = "".join(token.bare for token in streams[0])
        for phrase in words.allowed:
            if phrase.kind == "unspaced" and phrase.run != "":
                run = " ".join(run.split(phrase.run))
        for item in unspaced:
            if item.run in run:
                hit.add(id(item))
    return [item.written for item in words.blocked_order if id(item) in hit]


# REQUESTS FOR SECRETS


class _Pattern(_Entry):
    """A request entry: one or more runs of words; ``...`` between runs stands for up to ``REQUEST_GAP`` words."""

    __slots__ = ("parts", "words")

    def __init__(self, written: str, first: _Entry, parts: List[_Entry]) -> None:
        super().__init__(written, first.kind, first.raws, first.bares, first.keys, "")
        self.parts = parts
        #: the number of words, for choosing the longest entry that starts at a word
        self.words = sum(len(part.keys) for part in parts)


def _pattern(written: str) -> Optional[_Pattern]:
    exact = written.startswith("=")
    body = written[1:] if exact else written
    parts: List[_Entry] = []
    for piece in body.split("..."):
        made = _entry(("=" if exact else "") + trim_spaces(piece))
        if made is None or made.kind == "unspaced":
            return None
        parts.append(made)
    return _Pattern(body, parts[0], parts)


def _pattern_end(stream: List[_Token], item: _Pattern, at: int) -> int:
    """One past the last word of ``item`` when it stands at ``at``, else -1."""
    end = at
    for index, part in enumerate(item.parts):
        found = -1
        for gap in range((0 if index == 0 else REQUEST_GAP) + 1):
            start = end + gap
            if index > 0:
                token = _at(stream, start)
                if token is None or token.break_before:
                    break
            part_end = _words_end(stream, start, part, False)
            if part_end >= 0:
                found = part_end
                break
        if found < 0:
            return -1
        end = found
    return end


class _Group:
    """The request words of one language, prepared."""

    def __init__(self, words: Dict[str, List[str]], extra_requests: Sequence[str]) -> None:
        requests = [made for made in (_pattern(item) for item in [*words["requests"], *extra_requests]) if made is not None]
        self.patterns = requests
        self.request_keys: Set[str] = set()
        self.request_raws: Set[str] = set()
        for item in requests:
            for part in item.parts:
                for i in range(len(part.keys)):
                    if part.kind == "exact":
                        self.request_raws.add(part.raws[i])
                    else:
                        self.request_keys.add(part.keys[i])
        # This language's own words that are written with a mark and would otherwise read as a secret word without
        # it (Yoruba "pín", "share"): after one of this language's request words such a word is itself
        self.own_marked: Set[str] = set()
        for name in ("requests", "after", "negations", "bridges", "conditions"):
            for entry in _entries(words[name]):
                if entry.kind == "exact" and len(entry.raws) == 1 and entry.raws[0] != entry.bares[0]:
                    self.own_marked.add(entry.raws[0])
        self.requests = _Index(requests)
        self.after = _Index([item for item in _entries(words["after"]) if item.kind != "unspaced"])
        self.negations = [item for item in _entries(words["negations"]) if item.kind != "unspaced"]
        self.bridges = _WordSet(words["bridges"])
        self.void_before = _WordSet(words["voidBefore"])
        self.conditions = [item for item in _entries(words["conditions"]) if item.kind != "unspaced"]
        self.ask = _WordSet(words["ask"])
        self.objects = _WordSet(words["objects"])
        self.to = _WordSet(words["to"])
        self.hostile = _WordSet(words["hostile"])
        self.neutral = _WordSet(words["neutral"])
        self.warnings = _WordSet(words["warnings"])
        self.void_after = _WordSet(words["voidAfter"])
        self.first_person = _WordSet(words["firstPerson"])


class SecretRequestRules:
    """The prepared rule against requests for secrets: built once from the settings, used for every text."""

    def __init__(self, groups: List[_Group], secrets: _Index) -> None:
        self.groups = groups
        self.secrets = secrets

    def __repr__(self) -> str:
        return f"SecretRequestRules(languages={len(self.groups)})"


def secret_request_rules(
    languages: Sequence[str], extra_secrets: Sequence[str] = (), extra_requests: Sequence[str] = ()
) -> SecretRequestRules:
    """Prepares the rule. ``languages`` choose the built-in lists; ``extra_secrets`` and ``extra_requests`` are the
    organisation's own additions (request words are added to every chosen language). No language: the rule is off."""
    groups: List[_Group] = []
    secret_words: List[str] = list(SECRET_WORDS.get("all", []))
    for language in languages:
        words = REQUEST_WORDS.get(language)
        if words is None:
            continue
        secret_words.extend(SECRET_WORDS.get(language, []))
        groups.append(_Group(words, extra_requests))
    secrets = _Index([] if not groups else [item for item in _entries([*secret_words, *extra_secrets]) if item.kind != "unspaced"])
    return SecretRequestRules(groups, secrets)


def _is_request_word(group: _Group, token: _Token) -> bool:
    return token.key in group.request_keys or token.raw in group.request_raws


def _negation_before(group: _Group, stream: List[_Token], at: int) -> int:
    """Where a negation that reaches the word at ``at`` starts, or -1."""
    i = at - 1
    steps = 0
    while i >= 0 and steps < NEGATION_REACH:
        following = stream[i + 1]
        current = stream[i]
        if following.break_before:
            return -1
        if following.comma_before and not _is_request_word(group, current):
            return -1
        for negation in group.negations:
            start = i - len(negation.bares) + 1
            if not _strict_at(stream, start, negation):
                continue
            # "why not", "why don't you": a suggestion, not a negation
            voided = start > 0 and not stream[start].break_before and group.void_before.has(stream[start - 1])
            if not voided:
                return start
        if not group.bridges.has(current) and not _is_request_word(group, current):
            return -1
        i -= 1
        steps += 1
    return -1


def _condition_before(group: _Group, stream: List[_Token], before: int) -> bool:
    """True when a condition word stands left of the word at ``before``, in its sentence part, with no comma between."""
    i = before - 1
    steps = 0
    while i >= 0 and steps < CONDITION_REACH:
        following = stream[i + 1]
        if following.break_before or following.comma_before:
            return False
        for condition in group.conditions:
            if _strict_at(stream, i - len(condition.bares) + 1, condition):
                return True
        i -= 1
        steps += 1
    return False


def _negated(group: _Group, stream: List[_Token], at: int) -> bool:
    """True when the word at ``at`` is negated, and the negation isn't part of a threat ("if you don't …")."""
    start = _negation_before(group, stream, at)
    return start >= 0 and not _condition_before(group, stream, start)


def _negation_ending_at(group: _Group, stream: List[_Token], end: int) -> bool:
    return any(_strict_at(stream, end - len(negation.bares) + 1, negation) for negation in group.negations)


def _warning_in(group: _Group, stream: List[_Token], start: int, end: int) -> bool:
    """True when a warning stands in the words ``start`` up to ``end``: a warning word that isn't negated, or a
    negation that isn't followed by a word of ``voidAfter``."""
    i = max(0, start)
    while i < end and i < len(stream):
        token = stream[i]
        if group.warnings.has(token):
            before = i > 0 and not token.break_before and _negation_ending_at(group, stream, i - 1)
            if not before:
                return True
        for negation in group.negations:
            if not _strict_at(stream, i, negation):
                continue
            after = i + len(negation.bares)
            one = _at(stream, after)
            two = _at(stream, after + 1)
            voided = (one is not None and not one.break_before and group.void_after.has(one)) or (
                one is not None and two is not None and not one.break_before and not two.break_before and group.void_after.has(two)
            )
            if not voided:
                return True
        i += 1
    return False


def _reported(group: _Group, stream: List[_Token], at: int, secret_end: int) -> bool:
    """True when the request at ``at`` is someone else's, reported in a warning ("if anyone asks you to share your
    PIN, report it"): the ``to`` word, who is asked and the asking word left of it, and within ``REPORT_REACH``
    words before that who asks, with no first-person word in between."""
    if at < 2 or stream[at].break_before or not group.to.has(stream[at - 1]):
        return False
    i = at - 2
    while (
        i >= 0
        and not stream[i + 1].break_before
        and not group.ask.has(stream[i])
        and (group.objects.has(stream[i]) or group.bridges.has(stream[i]))
    ):
        i -= 1
    if i < 0 or stream[i + 1].break_before or not group.ask.has(stream[i]):
        return False
    if any(group.first_person.has(stream[j]) for j in range(i + 1, at)):
        return False
    j = i - 1
    while j >= 0 and j >= i - REPORT_REACH:
        if stream[j + 1].break_before or group.first_person.has(stream[j]):
            return False
        if group.hostile.has(stream[j]):
            return True
        if not group.neutral.has(stream[j]):
            j -= 1
            continue
        # The start of the sentence part the subject is in
        part_start = j
        while part_start > 0 and not stream[part_start].break_before:
            part_start -= 1
        if _warning_in(group, stream, max(part_start, j - WARNING_REACH), j):
            return True
        part_end = secret_end
        while part_end < len(stream) and not stream[part_end].break_before:
            part_end += 1
        return _condition_before(group, stream, j) and _warning_in(group, stream, secret_end, min(part_end, secret_end + WARNING_REACH))
    return False


class _Found:
    __slots__ = ("excused", "value")

    def __init__(self, value: str, excused: bool) -> None:
        self.value = value
        self.excused = excused


def _excused(group: _Group, stream: List[_Token], covered: List[Tuple[int, int]], at: int, start: int, end: int) -> bool:
    return _inside(start, end, covered) or (not stream[at].question and _negated(group, stream, at)) or _reported(group, stream, at, end)


def secret_requests(value: Union[str, PreparedText], rules: SecretRequestRules, words: WordList) -> List[str]:
    """The requests for secrets in a text: a request word followed, within ``REQUEST_REACH`` words and inside one
    sentence part, by a secret word; unless the request is negated, is someone else's reported in a warning, or
    stands inside an allowed phrase. Each is returned once, as ``<request word> … <secret word>``."""
    if not rules.groups:
        return []
    streams = _streams_of(_prepared(value))
    # Each request found, by where it stands; it is excused when any language that has this request word excuses it
    found: Dict[str, _Found] = {}

    def note(key: str, written: str, is_excused: bool) -> None:
        earlier = found.get(key)
        if earlier is None:
            found[key] = _Found(written, is_excused)
        elif is_excused:
            earlier.excused = True

    for index, stream in enumerate(streams):
        # Where each secret word starts: its end, its spelling and, for a single word with marks, that word
        secrets_at: Dict[int, Tuple[int, str, Optional[str]]] = {}
        for at in range(len(stream)):
            for secret in rules.secrets.candidates(stream, at, True):
                end = _words_end(stream, at, secret, True)
                if end < 0:
                    continue
                token = stream[at]
                secrets_at[at] = (end, secret.written, token.raw if end == at + 1 and token.raw != token.bare else None)
                break
        if not secrets_at:
            continue
        covered = _allowed_ranges(stream, words)
        for group in rules.groups:
            for at in range(len(stream)):
                # The longest request entry that starts here
                best: Optional[_Entry] = None
                best_words = -1
                best_end = -1
                for request in group.requests.candidates(stream, at, False):
                    if not isinstance(request, _Pattern):
                        continue
                    end = _pattern_end(stream, request, at)
                    if end >= 0 and (best is None or request.words > best_words):
                        best = request
                        best_words = request.words
                        best_end = end
                if best is None:
                    continue
                start = best_end
                while start <= best_end + REQUEST_REACH and start < len(stream):
                    if start > at and stream[start].break_before:
                        break
                    held = secrets_at.get(start)
                    if held is None or (held[2] is not None and held[2] in group.own_marked):
                        start += 1
                        continue
                    note(f"{index}:{at}", f"{best.written} \u2026 {held[1]}", _excused(group, stream, covered, at, at, held[0]))
                    break
            if group.after.size == 0:
                continue
            for start, held in secrets_at.items():
                if held[2] is not None and held[2] in group.own_marked:
                    continue
                at = held[0]
                while at <= held[0] + REQUEST_GAP and at < len(stream):
                    if stream[at].break_before:
                        break
                    matched: Optional[_Entry] = None
                    end = -1
                    for word in group.after.candidates(stream, at, False):
                        end = _words_end(stream, at, word, False)
                        if end >= 0:
                            matched = word
                            break
                    if matched is None:
                        at += 1
                        continue
                    note(
                        f"{index}:{start}:after", f"{held[1]} \u2026 {matched.written}", _excused(group, stream, covered, start, start, end)
                    )
                    break
    out: List[str] = []
    for item in found.values():
        if not item.excused and item.value not in out:
            out.append(item.value)
    return out


# CONTACT DETAILS


class ContactAllowances:
    """What the organisation allows in text: contact details as written in the rules (folded, without marks), and
    its web domains (``payease.com`` or ``*.payease.com``)."""

    def __init__(self, entries: List[str], domains: List[str]) -> None:
        self.entries = entries
        self.domains = domains

    def __repr__(self) -> str:
        return f"ContactAllowances(entries={len(self.entries)}, domains={len(self.domains)})"


def contact_allowances(contact_details: Sequence[str], domains: Sequence[str]) -> ContactAllowances:
    # An entry is compared as a text is: folded, without marks, and without the spaces and tabs at its ends
    return ContactAllowances([trim_spaces(_without_marks(fold(item))) for item in contact_details], list(domains))


def _digits_of(value: str) -> str:
    return "".join(char for char in value if "0" <= char <= "9")


_HOST_ENTRY = re.compile(r"[a-z0-9-]+(\.[a-z0-9-]+)+")
_TLD_LETTERS = re.compile(r"[a-z]{2,}")
_NOT_DIGITS = re.compile(r"[^0-9-]")


def _host_allowed(host: str, allow: ContactAllowances) -> bool:
    for item in allow.domains:
        if host.endswith(item[1:]) if item.startswith("*.") else host == item:
            return True
    return any(_HOST_ENTRY.fullmatch(item) is not None and (host == item or host.endswith(f".{item}")) for item in allow.entries)


_TLDS: Set[str] = set(TOP_LEVEL_DOMAINS)
# The domains of other scripts are looked for as a text would hold them once folded
_TLDS.update(_without_marks(fold(item)) for item in UNICODE_TOP_LEVEL_DOMAINS)


def _in_range(value: str, low: int, high: int) -> bool:
    return low <= int(value) <= high


def _is_date(groups: List[str]) -> bool:
    """``25-12-2026``, ``12.25.2026``, ``25/12/2026``, ``2026-12-25`` and ``2026-2027``: not phone numbers."""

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


def _whole_part(groups: List[str], separators: List[str]) -> Tuple[List[str], List[str]]:
    """The groups without a decimal part: ``1,500.50`` is ``1``, ``500``; ``1500,5`` is ``1500``."""
    last = separators[-1] if separators else None
    if len(groups) >= 2 and last in (".", ",") and len(groups[-1]) <= 2 and (len(groups) == 2 or last != separators[0]):
        return groups[:-1], separators[:-1]
    return list(groups), list(separators)


def _grouped(groups: List[str], separators: List[str], by: Sequence[str]) -> bool:
    """Thousands written in threes after a first group of one to three digits, all with the same separator."""
    first = groups[0]
    if len(groups) < 2 or len(first) > 3 or first.startswith("0"):
        return False
    if separators[0] not in by or any(item != separators[0] for item in separators):
        return False
    return all(len(group) == 3 for group in groups[1:])


def _comma_grouped(groups: List[str], separators: List[str]) -> bool:
    """``5,000,000``: a count written with commas, never a phone number."""
    whole_groups, whole_separators = _whole_part(groups, separators)
    return _grouped(whole_groups, whole_separators, [","])


def _looks_like_amount(groups: List[str], separators: List[str]) -> bool:
    """No leading zero, and either at most nine digits in one group or thousands in threes."""
    whole_groups, whole_separators = _whole_part(groups, separators)
    first = whole_groups[0]
    if len(whole_groups) == 1:
        return len(first) <= 9 and (first == "0" or not first.startswith("0"))
    return _grouped(whole_groups, whole_separators, [",", ".", " "])


def _is_amount(chars: List[str], start: int, stop: int) -> bool:
    """True when the number from ``start`` to ``stop`` stands right after or right before a currency sign or word,
    with at most one space between. A word of ``CURRENCY_PREFIXES`` counts only straight before the digits."""
    before = start - 1
    spaced = _get(chars, before) == " "
    if spaced:
        before -= 1
    sign = _get(chars, before)
    if sign is not None and sign in CURRENCY_SIGNS:
        return True
    if _letter(sign):
        begin = before
        while _letter(_get(chars, begin - 1)):
            begin -= 1
        if not _digit(_get(chars, begin - 1)):
            word = "".join(chars[begin : before + 1])
            if word in CURRENCY_WORDS or (not spaced and word in CURRENCY_PREFIXES):
                return True
    after = stop
    if _get(chars, after) == " ":
        after += 1
    following = _get(chars, after)
    if following is not None and following in CURRENCY_SIGNS:
        return True
    if _letter(following):
        end = after
        while _letter(_get(chars, end)):
            end += 1
        if not _digit(_get(chars, end)) and "".join(chars[after:end]) in CURRENCY_WORDS:
            return True
    return False


class _Contacts:
    """One walk of a folded text for contact details."""

    def __init__(self, chars: List[str], allow: ContactAllowances) -> None:
        self.chars = chars
        self.length = len(chars)
        self.allow = allow
        self.found: List[Dict[str, str]] = []
        self.seen: Set[Tuple[str, str]] = set()
        #: positions already explained as part of an email, a web address or a dial code
        self.taken = [False] * len(chars)
        self.digits = list(chars)

    def get(self, index: int) -> Optional[str]:
        return self.chars[index] if 0 <= index < self.length else None

    def add(self, kind: str, item: str) -> None:
        if (kind, item) not in self.seen:
            self.seen.add((kind, item))
            self.found.append({"kind": kind, "value": item})

    def piece(self, start: int, end: int) -> str:
        return "".join(self.chars[max(0, start) : end])

    def take(self, start: int, end: int) -> None:
        for index in range(max(0, start), min(end, self.length)):
            self.taken[index] = True

    def is_local(self, char: Optional[str]) -> bool:
        return _ascii_word(char) or (char is not None and char in "._%+-")

    def is_label(self, char: Optional[str]) -> bool:
        # A label of a host: ASCII letters, digits and hyphens, or letters of another script
        return _ascii_word(char) or char == "-" or (char is not None and ord(char) >= 0x80 and _word_char(char))

    def host(self, start: int) -> Tuple[int, List[str]]:
        """A host starting at ``start``: labels joined by dots. Its end and its labels."""
        labels: List[str] = []
        at = start
        while True:
            begin = at
            while self.is_label(self.get(at)):
                at += 1
            if at == begin:
                break
            labels.append(self.piece(begin, at))
            if self.get(at) == "." and self.is_label(self.get(at + 1)):
                at += 1
            else:
                break
        return at, labels

    def until_space(self, start: int) -> int:
        at = start
        while at < self.length and at - start < 200:
            char = self.chars[at]
            if char in SPACES or char in LINE_BREAKS or char == "\u2029":
                break
            at += 1
        return at

    def emails(self) -> None:
        for i in range(self.length):
            if self.chars[i] != "@":
                continue
            start = i
            while self.is_local(self.get(start - 1)):
                start -= 1
            domain_end, labels = self.host(i + 1)
            last = labels[-1] if labels else None
            if start == i or len(labels) < 2 or last is None or not (_TLD_LETTERS.fullmatch(last) is not None or last in _TLDS):
                continue
            item = self.piece(start, domain_end)
            self.take(start, domain_end)
            if item not in self.allow.entries:
                self.add("email_address", item)

    def web_addresses(self) -> None:
        # A scheme, "www.", or a host that ends in a top-level domain
        i = 0
        while i < self.length:
            if self.taken[i]:
                i += 1
                continue
            before = self.get(i - 1)
            if self.chars[i] == ":" and self.get(i + 1) == "/" and self.get(i + 2) == "/" and _letter(before):
                start = i
                while _ascii_word(self.get(start - 1)) or self.get(start - 1) in ("+", ".", "-"):
                    start -= 1
                end = self.until_space(i + 3)
                _, target = self.host(i + 3)
                self.take(start, end)
                if not (self.piece(start, i) == "https" and len(target) >= 2 and _host_allowed(".".join(target), self.allow)):
                    self.add("web_address", self.piece(start, end))
                i = end + 1
                continue
            if not self.is_label(self.chars[i]) or self.is_label(before) or before in (".", "@"):
                i += 1
                continue
            target_end, labels = self.host(i)
            second = labels[-2] if len(labels) >= 2 else None
            is_address = (
                second is not None
                and _NOT_DIGITS.search(second) is not None
                and not self.is_label(self.get(target_end))
                and (labels[0] == "www" or labels[-1] in _TLDS)
            )
            if is_address:
                end = self.until_space(target_end) if self.get(target_end) == "/" else target_end
                self.take(i, end)
                if not _host_allowed(".".join(labels), self.allow):
                    self.add("web_address", self.piece(i, end))
            i = max(i, target_end - 1) + 1

    def handles(self) -> None:
        # "@name" that isn't the middle of an email address
        for i in range(self.length):
            if self.chars[i] != "@" or self.taken[i] or _ascii_word(self.get(i - 1)):
                continue
            end = i + 1
            while _ascii_word(self.get(end)) or self.get(end) in ("_", "."):
                end += 1
            while end > i + 1 and self.chars[end - 1] == ".":
                end -= 1
            if end - i - 1 < 3:
                continue
            item = self.piece(i, end)
            if item not in self.allow.entries:
                self.add("social_handle", item)

    def dial_codes(self) -> None:
        # *123#, *123*4*5#, #123#
        i = 0
        while i < self.length:
            if self.chars[i] not in ("*", "#") or not _digit(self.get(i + 1)):
                i += 1
                continue
            at = i
            while self.get(at) in ("*", "#") and _digit(self.get(at + 1)):
                at += 1
                while _digit(self.get(at)):
                    at += 1
            if self.get(at) != "#":
                i += 1
                continue
            item = self.piece(i, at + 1)
            self.take(i, at + 1)
            if item not in self.allow.entries:
                self.add("ussd_code", item)
            i = at + 1

    def letters_for_digits(self) -> None:
        # Letters written for digits inside a run of digits: "O8O3 l23 4567"
        chars = self.chars
        i = 0
        while i < self.length:
            if not _digit(chars[i]) and chars[i] not in DIGIT_LETTERS:
                i += 1
                continue
            end = i
            real = 0
            while end < self.length and (_digit(chars[end]) or chars[end] in DIGIT_LETTERS):
                if _digit(chars[end]):
                    real += 1
                end += 1
            if end - i >= 3 and 1 <= real < end - i and not _ascii_word(self.get(i - 1)) and not _ascii_word(self.get(end)):
                for j in range(i, end):
                    self.digits[j] = DIGIT_LETTERS.get(chars[j], chars[j])
            i = end

    def digit_at(self, index: int) -> bool:
        return 0 <= index < self.length and _digit(self.digits[index])

    def report(self, start: int, end: int, groups: List[str], separators: List[str], plus: bool, brackets: bool) -> None:
        everything = "".join(groups)
        if len(everything) < 7:
            return
        if any(self.taken[j] for j in range(max(0, start), end)):
            return
        if not plus and not brackets:
            if _comma_grouped(groups, separators) or _is_date(groups):
                return
            if _looks_like_amount(groups, separators) and _is_amount(self.chars, start, end):
                return
        if any(len(_digits_of(item)) >= 7 and _digits_of(item) == everything for item in self.allow.entries):
            return
        self.add("phone_or_account_number", self.piece(start, end))

    def numbers(self) -> None:
        # Phone and account numbers: 7 or more digits, alone or in groups
        chars = self.chars
        i = 0
        while i < self.length:
            if not self.digit_at(i) or self.digit_at(i - 1):
                i += 1
                continue
            plus = self.get(i - 1) == "+"
            groups: List[str] = []
            starts: List[int] = []
            ends: List[int] = []
            separators: List[str] = []
            line_break_after: List[bool] = []
            at = i
            brackets = False
            while True:
                begin = at
                while self.digit_at(at):
                    at += 1
                groups.append("".join(self.digits[begin:at]))
                starts.append(begin)
                ends.append(at)
                # Between two groups: any run of spaces, at most one line break and at most three other separators
                following = at
                others = 0
                breaks = 0
                while following < self.length:
                    char = chars[following]
                    if char in SPACES:
                        following += 1
                        continue
                    if char in LINE_BREAKS:
                        if not (char == "\n" and self.get(following - 1) == "\r"):
                            breaks += 1
                        if breaks > 1:
                            break
                        following += 1
                        continue
                    if char not in NUMBER_SEPARATORS or others == 3:
                        break
                    others += 1
                    following += 1
                if following == at or breaks > 1 or not self.digit_at(following):
                    break
                between = self.piece(at, following)
                if "(" in between or ")" in between:
                    brackets = True
                # One separator character is itself; a run of spaces and line breaks is a space; anything else is kept whole
                if len(between) == 1 and between not in LINE_BREAKS:
                    separators.append(between)
                elif all(item in SPACES or item in LINE_BREAKS for item in between):
                    separators.append(" ")
                else:
                    separators.append(between)
                line_break_after.append(breaks > 0)
                at = following
            start = i - 1 if plus else i
            end = ends[-1]
            i = end
            if len("".join(groups)) >= 10 or True not in line_break_after:
                self.report(start, end, groups, separators, plus, brackets)
                continue
            # A number of fewer than ten digits doesn't run over a line break: each line's part is looked at by itself
            first = 0
            for j in range(len(separators) + 1):
                if j < len(separators) and not line_break_after[j]:
                    continue
                self.report(
                    start if first == 0 else starts[first],
                    ends[j],
                    groups[first : j + 1],
                    separators[first:j],
                    plus and first == 0,
                    brackets,
                )
                first = j + 1


def contact_details(value: Union[str, PreparedText], allow: ContactAllowances) -> List[Dict[str, str]]:
    """The contact details in a text, in the order found, each kind and value once: ``{"kind", "value"}``. The text
    is folded first and its marks are set aside, so digits of any script, full-width forms and accents count."""
    walk = _Contacts(list(_without_marks(_prepared(value).folded)), allow)
    walk.emails()
    walk.web_addresses()
    walk.handles()
    walk.dial_codes()
    walk.letters_for_digits()
    walk.numbers()
    return walk.found


_PLACEHOLDER = re.compile(r"\{([^{}]*)\}")


def placeholders_in(value: str) -> List[str]:
    """The ``{name}`` tokens of a text: what it asks the phone to fill in."""
    out: List[str] = []
    for match in _PLACEHOLDER.finditer(value):
        if match.group(1) not in out:
            out.append(match.group(1))
    return out


_PLAIN_WORDS = re.compile(r"[a-z0-9 ]+")


def value_secret_words() -> List[str]:
    """The built-in secret words as a phone compares them: folded, without marks, look-alikes read as letters."""
    out: List[str] = []
    for items in SECRET_WORDS.values():
        for item in _entries(items):
            words = " ".join(item.keys)
            if item.kind != "unspaced" and _PLAIN_WORDS.fullmatch(words) is not None and words not in out:
                out.append(words)
    return out
