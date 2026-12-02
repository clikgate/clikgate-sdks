"""The text rules: folding a text so that case, accents, look-alike letters and digits of any script compare as one
thing, then finding requests for secrets, blocked words and contact details in it, in every order a screen shows
it. Every step uses only the fixed tables of ``data.json`` and ``fold.json``: nothing here asks Python about
Unicode (no normalisation, no case mapping, no character classes), so every Clikgate SDK gives the same answer for
the same text."""

from __future__ import annotations

import re
from typing import Callable, Dict, Iterable, List, Mapping, Optional, Sequence, Set, Tuple, Union

from ._util import trim_spaces
from .data import (
    CAPITALS,
    CLAUSE_ENDS,
    COMMAS,
    CONDITION_REACH,
    CURRENCY_PREFIXES,
    CURRENCY_SIGNS,
    CURRENCY_WORDS,
    DIGIT_LETTERS,
    DIRECTION_MARKS,
    DIRECTION_OVERRIDES,
    EUROPEAN_NUMBERS,
    FOLD_MAP,
    FOLD_REMOVE,
    INNER_SIGNS,
    JOINED_MIDDLE,
    LEFT_TO_RIGHT,
    LEFT_TO_RIGHT_MARK,
    LINE_BREAKS,
    LINE_CONTROLS,
    LINE_ENDS,
    MARKS,
    NEGATION_REACH,
    NONSPACING_MARKS,
    NUMBER_DASHES,
    NUMBER_JOINERS,
    NUMBER_SIGNS,
    OPEN_WORDS,
    PAUSES,
    PLACEHOLDER_SIGNS,
    PLACEHOLDER_SOFT_SIGNS,
    PLACEHOLDER_VALUES,
    PLACEHOLDERS,
    QUESTION_MARKS,
    QUOTES,
    REPORT_REACH,
    REQUEST_GAP,
    REQUEST_LANGUAGES,
    REQUEST_REACH,
    REQUEST_WORDS,
    RIGHT_TO_LEFT,
    RIGHT_TO_LEFT_MARKS,
    SECRET_WORDS,
    SEPARATORS,
    SKELETON,
    SMALL_LETTERS,
    SPACES,
    TOP_LEVEL_DOMAINS,
    UNICODE_TOP_LEVEL_DOMAINS,
    UNSPACED_SCRIPTS,
    VALUE_CONTACT_WORDS,
    VALUE_HELD_WORDS,
    WARNING_REACH,
    WORD_JOINERS,
)

# FOLDING


def _is_mark(code_point: int) -> bool:
    return code_point >= 0x300 and code_point in MARKS


def fold(value: str, apart: bool = False) -> str:
    """Folds a text for matching, one code point at a time, with the folding table and nothing else: a code point of
    the table's ``remove`` ranges, or U+007F, is dropped; a Hangul syllable comes apart into its letters by
    arithmetic; any other code point is replaced by what the table's ``map`` gives for it (A to Z by arithmetic), or
    kept. Then every run of marks is put in ascending order. With ``apart``, a dropped code point that follows a word
    character leaves a space."""
    out: List[int] = []
    for char in value:
        code_point = ord(char)
        if code_point < 0x7F:
            out.append(code_point + 0x20 if 0x41 <= code_point <= 0x5A else code_point)
        elif code_point == 0x7F or code_point in FOLD_REMOVE:
            if apart and out and _is_word_point(out[-1]):
                out.append(0x20)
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


def _is_word_point(code_point: int) -> bool:
    """True for a code point that is part of a word in a folded text."""
    if code_point < 0x80:
        return 0x61 <= code_point <= 0x7A or 0x30 <= code_point <= 0x39
    return code_point not in SEPARATORS


def capitals_apart(value: str) -> str:
    """A text with its glued words set apart, before it is folded: a space where a small letter is followed by a
    capital ("EnterYourPIN"), and on both sides of the last capital of a run of capitals that a small letter follows
    ("PINcode"). Capitals and small letters are what the tables say, in every script and style of letter."""
    chars = list(value)

    def upper(index: int) -> bool:
        if not 0 <= index < len(chars):
            return False
        code_point = ord(chars[index])
        return 0x41 <= code_point <= 0x5A if code_point < 0x80 else code_point in CAPITALS

    def lower(index: int) -> bool:
        if not 0 <= index < len(chars):
            return False
        code_point = ord(chars[index])
        return 0x61 <= code_point <= 0x7A if code_point < 0x80 else code_point in SMALL_LETTERS

    out: List[str] = []
    for i, char in enumerate(chars):
        last = upper(i) and upper(i - 1) and lower(i + 1)
        if upper(i) and (lower(i - 1) or last):
            out.append(" ")
        out.append(char)
        if last:
            out.append(" ")
    return "".join(out)


def _without_marks(folded: str) -> str:
    """A folded text without its marks."""
    return "".join(char for char in folded if not _is_mark(ord(char)))


def _skeleton(bare: str) -> str:
    """A word with look-alike signs and digits read as letters (``p1n``, ``pln``, ``p!n`` are all ``pin``)."""
    return "".join(SKELETON.get(char, char) for char in bare)


def text_direction(value: str) -> str:
    """What a text does with the order it is shown in: ``refused`` when it holds an embedding, an override or an
    isolate, or a direction mark and no right-to-left character; ``mixed`` when it holds a right-to-left character
    (it is then also read in the orders a screen shows it in); ``plain`` otherwise."""
    marks = False
    right_to_left = False
    controls = False
    points = [ord(char) for char in value]
    for i, code_point in enumerate(points):
        # A carriage return is a line end only with its line feed: by itself screens differ on it
        if (code_point == 0x0D and (i + 1 >= len(points) or points[i + 1] != 0x0A)) or (code_point != 0x0D and code_point in LINE_CONTROLS):
            controls = True
        if code_point < 0x590:
            continue
        if code_point in DIRECTION_OVERRIDES:
            return "refused"
        if code_point in DIRECTION_MARKS:
            marks = True
        elif code_point in RIGHT_TO_LEFT:
            right_to_left = True
    if right_to_left:
        return "refused" if controls else "mixed"
    return "refused" if marks else "plain"


# THE ORDER A SCREEN SHOWS

_NEUTRAL = 0
_LEFT = 1
_RIGHT = 2
_DIGIT = 3

_kinds: Dict[int, int] = {}
_digit_likes: Dict[int, bool] = {}


def _digit_like(code_point: int) -> bool:
    """True when the code point is read as digits and nothing else (``7``, a digit of any script, a circled digit)."""
    if code_point < 0x80:
        return 0x30 <= code_point <= 0x39
    known = _digit_likes.get(code_point)
    if known is not None:
        return known
    folded = fold(chr(code_point))
    digits = folded != "" and all("0" <= char <= "9" for char in folded)
    _digit_likes[code_point] = digits
    return digits


def _kind_of(code_point: int) -> int:
    """How a screen sets one code point: from the left (a letter, or anything read as one), from the right, as a
    digit (which follows what stands before it), or with whatever stands around it."""
    if code_point < 0x80:
        if 0x41 <= code_point <= 0x5A or 0x61 <= code_point <= 0x7A:
            return _LEFT
        return _DIGIT if 0x30 <= code_point <= 0x39 else _NEUTRAL
    known = _kinds.get(code_point)
    if known is not None:
        return known
    # By its bidirectional class and by nothing else: what a character is read as says nothing about where a screen
    # puts it
    kind = _NEUTRAL
    if code_point in RIGHT_TO_LEFT_MARKS or code_point in RIGHT_TO_LEFT:
        kind = _RIGHT
    elif code_point == LEFT_TO_RIGHT_MARK or code_point in LEFT_TO_RIGHT:
        kind = _LEFT
    elif code_point in EUROPEAN_NUMBERS:
        kind = _DIGIT
    _kinds[code_point] = kind
    return kind


class _Segment:
    __slots__ = ("end", "side", "start")

    def __init__(self, start: int, end: int, side: int) -> None:
        self.start = start
        self.end = end
        #: ``_LEFT`` or ``_RIGHT`` for a part, ``_NEUTRAL`` for what stands between two parts or at an end
        self.side = side


def _segments_of(line: List[int], spans: Sequence[int], offset: int) -> Tuple[List[_Segment], int, int]:
    """One line cut into its parts: its segments, the side of its first strong character, and how many parts."""
    sides = [0] * len(line)
    first = _NEUTRAL
    for i, point in enumerate(line):
        # A placeholder takes no side: a phone puts something there as a piece of its own
        kind = _NEUTRAL if spans[offset + i] != 0 else _kind_of(point)
        sides[i] = kind
        if first == _NEUTRAL and kind in (_LEFT, _RIGHT):
            first = kind
    last = _LEFT if first == _NEUTRAL else first
    for i, point in enumerate(line):
        if i > 0 and point >= 0x300 and point in NONSPACING_MARKS:
            sides[i] = sides[i - 1]
        elif sides[i] == _DIGIT:
            sides[i] = last
        elif sides[i] != _NEUTRAL:
            last = sides[i]
    segments: List[_Segment] = []
    parts = 0
    at = 0
    while at < len(line):
        if sides[at] == _NEUTRAL:
            end = at
            while end < len(line) and sides[end] == _NEUTRAL:
                end += 1
            segments.append(_Segment(at, end, _NEUTRAL))
            at = end
            continue
        side = sides[at]
        end = at + 1
        for following in range(end, len(line)):
            if sides[following] == _NEUTRAL:
                continue
            if sides[following] != side:
                break
            end = following + 1
        segments.append(_Segment(at, end, side))
        parts += 1
        at = end
    return segments, first, parts


def _units_of(stretch: List[int], spans: Sequence[int]) -> List[Tuple[List[int], bool]]:
    """A stretch of a line cut into units: a placeholder whole, and every other character with the marks and the
    invisible characters that follow it. ``spans`` marks the placeholders (1 for a ``{``, 2 for what follows it)."""
    units: List[Tuple[List[int], bool]] = []
    for i, point in enumerate(stretch):
        if spans[i] == 1:
            units.append(([point], True))
        elif units and (spans[i] == 2 or (point >= 0x80 and (_is_mark(point) or point in FOLD_REMOVE))):
            units[-1][0].append(point)
        else:
            units.append(([point], False))
    return units


def _mirrored(part: List[int], spans: Sequence[int]) -> List[int]:
    """A right-to-left part as a screen sets it, read from the left: its units in reverse, with every number kept as
    it is. A number is a run of digits, with any one of the number joiners that has a digit directly on both sides."""
    units = [
        (points, not placeholder and _digit_like(points[0]), not placeholder and points[0] < 0x80 and chr(points[0]) in NUMBER_JOINERS)
        for points, placeholder in _units_of(part, spans)
    ]
    atoms: List[List[int]] = []
    for i, (points, digit, joiner) in enumerate(units):
        before = units[i - 1] if i >= 1 else None
        two_before = units[i - 2] if i >= 2 else None
        after = units[i + 1] if i + 1 < len(units) else None
        joins = (digit and before is not None and (before[1] or (before[2] and two_before is not None and two_before[1]))) or (
            joiner and before is not None and before[1] and after is not None and after[1]
        )
        if joins and atoms:
            atoms[-1].extend(points)
        else:
            atoms.append(list(points))
    out: List[int] = []
    for atom in reversed(atoms):
        out.extend(atom)
    return out


def _turned_gap(gap: List[int], spans: Sequence[int]) -> List[int]:
    """What stands between two parts of a line that is set from the other side: it runs the other way too, so its
    units stand in reverse order."""
    out: List[int] = []
    for points, _placeholder in reversed(_units_of(gap, spans)):
        out.extend(points)
    return out


class DisplayOrders:
    """The orders a text with right-to-left characters is read in besides the one it was sent in: as an eye reads it
    from the left (``from_left``) and from the right (``from_right``)."""

    __slots__ = ("from_left", "from_right")

    def __init__(self, from_left: List[str], from_right: List[str]) -> None:
        self.from_left = from_left
        self.from_right = from_right


def display_orders(value: str) -> DisplayOrders:
    """The orders a screen shows a text in. A screen sets every line by itself. What stands between the parts of a
    turned line runs the other way with them. A placeholder takes no side and stays whole: a phone puts something
    there as a piece of its own."""
    chars = list(value)
    points = [ord(char) for char in chars]
    # For each character: 0, or 1 for the `{` of a placeholder and 2 for the rest of it
    spans = [0] * len(points)
    k = 0
    while k < len(chars):
        found = _placeholder_at(chars, k) if chars[k] == "{" else None
        if found is None:
            k += 1
            continue
        spans[k] = 1
        for m in range(k + 1, found[0]):
            spans[m] = 2
        k = found[0]
    # 0: from the left, each line from its first strong character; 1: every line from the left; 2: every line
    # from the right; 3: from the right, each line from its first strong character; 4: from the right, every line
    # from the left
    out: List[List[int]] = [[], [], [], [], []]
    start = 0
    for at in range(len(points) + 1):
        if at < len(points) and chr(points[at]) not in LINE_ENDS:
            continue
        line = points[start:at]
        segments, first, parts = _segments_of(line, spans, start)

        def piece(segment: _Segment, turn: bool, mirror: bool, line: List[int] = line, start: int = start) -> List[int]:
            stretch = line[segment.start : segment.end]
            marked = spans[start + segment.start : start + segment.end]
            if segment.side == _NEUTRAL:
                return _turned_gap(stretch, marked) if turn else stretch
            return _mirrored(stretch, marked) if mirror and segment.side == _RIGHT else stretch

        # A line of one part has nothing to put in another order but what stands around the part. A screen sets a
        # line whose one part runs from the right from the right
        alone = parts == 1 and any(segment.side == _RIGHT for segment in segments)

        def write(
            target: List[int], turn: bool, mirror: bool, segments: List[_Segment] = segments, parts: int = parts, alone: bool = alone
        ) -> None:
            if turn and (parts >= 2 or (mirror and alone)):
                for segment in reversed(segments):
                    target.extend(piece(segment, True, mirror))
            else:
                for segment in segments:
                    target.extend(piece(segment, False, mirror))

        write(out[0], first == _RIGHT, True)
        write(out[1], False, True)
        write(out[2], True, True)
        write(out[3], first == _LEFT, False)
        write(out[4], True, False)
        if at < len(points):
            for target in out:
                target.append(points[at])
        start = at + 1
    texts = ["".join(chr(point) for point in item) for item in out]
    from_left: List[str] = []
    for item in texts[:3]:
        if item not in from_left:
            from_left.append(item)
    from_right: List[str] = []
    for item in texts[3:]:
        if item != value and item not in from_right:
            from_right.append(item)
    return DisplayOrders(from_left, from_right)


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


def _is_foreign(char: str) -> bool:
    """A word character from U+0080 that isn't a mark: a letter or a digit that folding left in its own script."""
    code_point = ord(char)
    return code_point >= 0x80 and code_point not in SEPARATORS and not _is_mark(code_point)


def _get(items: Sequence[str], index: int) -> Optional[str]:
    return items[index] if 0 <= index < len(items) else None


class _Token:
    __slots__ = (
        "bare",
        "break_before",
        "comma_before",
        "cut",
        "ends",
        "key",
        "offset",
        "pause_before",
        "placeholder",
        "question",
        "raw",
        "single",
        "size",
    )

    def __init__(
        self,
        raw: str,
        bare: str,
        key: str,
        single: bool,
        break_before: bool,
        comma_before: bool,
        placeholder: Optional[str] = None,
        offset: int = 0,
        size: int = 0,
    ) -> None:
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
        #: the name of the placeholder this word is: a place a phone fills in, and no word of the text
        self.placeholder = placeholder
        #: how many word characters of the text stand before this word (a placeholder counts as one): where a word
        #: stands whatever the cut of a reading
        self.offset = offset
        #: how many word characters the word has (a placeholder: one)
        self.size = size
        #: the first reading of the same order has no word that starts here with as many characters: this reading
        #: made the word, and it is no word of a strictly compared list
        self.cut = False
        #: something that parts what is said stands between the word before and this one, and is no comma and no
        #: sentence end (a dash, a colon, an ellipsis, a word left out): a request is found across it, an excuse
        #: reads it as a comma
        self.pause_before = False
        #: what ends a sentence part between the word before and this one (the ``_ENDS_…`` bits), kept so that a
        #: reading that joins single letters into a word can ask again which ends hold
        self.ends = 0

    def copy(self) -> _Token:
        made = _Token(
            self.raw, self.bare, self.key, self.single, self.break_before, self.comma_before, self.placeholder, self.offset, self.size
        )
        made.question = self.question
        made.cut = self.cut
        made.pause_before = self.pause_before
        made.ends = self.ends
        return made


# What ends a sentence part between two words: directly after the word before (nothing but spaces and line breaks
# between), or after something else; and whether a question mark is among it
_ENDS_DIRECT = 1
_ENDS_DIRECT_QUESTION = 2
_ENDS_OTHER = 4
_ENDS_OTHER_QUESTION = 8


class _Stream(List[_Token]):
    """The words of one reading, with what ends a sentence part after the last of them (``tail``)."""

    tail = 0


def _is_open_word(token: Optional[_Token]) -> bool:
    return token is not None and token.placeholder is None and token.bare in OPEN_WORDS


def _placeholder_at(chars: Sequence[str], at: int) -> Optional[Tuple[int, str]]:
    """One past the ``}`` of the placeholder that starts at ``at``, with its name; else None."""
    if _get(chars, at) != "{":
        return None
    for name in PLACEHOLDERS:
        if _get(chars, at + len(name) + 1) != "}":
            continue
        if all(_get(chars, at + 1 + i) == name[i] for i in range(len(name))):
            return at + len(name) + 2, name
    return None


class _Pending:
    __slots__ = ("after_word", "brk", "clause_start", "comma", "digit", "ends", "foreign", "pause", "seen", "word_start")

    def __init__(self) -> None:
        self.brk = False
        self.comma = False
        self.pause = False
        self.ends = 0
        self.clause_start = 0
        self.foreign = False
        #: whether the last character of the word being read that is no mark was a digit
        self.digit: Optional[bool] = None
        #: true while nothing but spaces has been met since the last word
        self.after_word = False
        #: the word characters met so far, and how many stood before the word being read
        self.seen = 0
        self.word_start = 0


def _tokens(folded: str, keep_signs: bool, latin: bool = False, digits: bool = False) -> _Stream:
    """The words of a folded text, with what stands between them. A word is a run of ASCII letters and digits and of
    characters from U+0080 that aren't separators; with ``keep_signs``, a run of inner signs between ASCII letters or
    digits is part of it. A sentence part ends at a clause end that doesn't have a word character directly on both
    sides, and at a blank line. With ``latin``, a word also ends where an ASCII letter or digit meets a letter of
    another script, and a word of one such letter is no word. A placeholder is one word, which matches no entry.
    With ``digits``, a word also ends where a letter and a digit meet. A pause ends a sentence part only as the first
    character of its line, a full stop next to another is a pause, and nothing ends a sentence part directly after a
    word of ``OPEN_WORDS``."""
    chars = list(folded)
    out = _Stream()
    current: List[str] = []
    pending = _Pending()
    line_breaks = 0
    # True until the first character of a line that is no space
    line_start = True

    def push(token: _Token) -> None:
        if pending.brk:
            pending.clause_start = len(out)
        token.break_before = pending.brk and len(out) > 0
        token.comma_before = pending.comma and len(out) > 0
        token.pause_before = pending.pause and len(out) > 0
        token.ends = pending.ends if len(out) > 0 else 0
        out.append(token)
        pending.brk = False
        pending.comma = False
        pending.pause = False
        pending.ends = 0

    def flush() -> None:
        if not current:
            return
        raw = "".join(current)
        bare = _without_marks(raw)
        if bare != "" and not (latin and pending.foreign and len(bare) == 1):
            push(
                _Token(
                    raw,
                    bare,
                    _skeleton(bare),
                    len(bare) == 1 and _ascii_word(bare),
                    False,
                    False,
                    None,
                    pending.word_start,
                    pending.seen - pending.word_start,
                )
            )
            pending.after_word = True
        else:
            # A word that is left out stands between its neighbours like a sign
            pending.after_word = False
            pending.pause = True
        current.clear()
        pending.digit = None

    i = 0
    while i < len(chars):
        char = chars[i]
        filled = _placeholder_at(chars, i) if char == "{" else None
        if filled is not None:
            flush()
            word = "{" + filled[1] + "}"
            push(_Token(word, word, word, False, False, False, filled[1], pending.seen, 1))
            pending.seen += 1
            line_breaks = 0
            line_start = False
            pending.after_word = False
            i = filled[0]
            continue
        if _word_char(char):
            if latin and not _is_mark(ord(char)):
                other = _is_foreign(char)
                if current and other != pending.foreign:
                    flush()
                pending.foreign = other
            if digits and not _is_mark(ord(char)):
                # A letter after a digit, or a digit after a letter, starts a new word
                now = _digit(char)
                if current and pending.digit is not None and pending.digit != now:
                    flush()
                pending.digit = now
            if not current:
                pending.word_start = pending.seen
            pending.seen += 1
            current.append(char)
            line_breaks = 0
            line_start = False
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
        # The last word is one that never ends a sentence, and nothing but spaces and line breaks came after it
        direct = pending.after_word
        open_word = direct and _is_open_word(out[-1])
        end_kind = _ENDS_DIRECT if direct else _ENDS_OTHER
        if char in LINE_BREAKS:
            # A carriage return and its line feed are one line break
            if not (char == "\n" and _get(chars, i - 1) == "\r"):
                line_breaks += 1
            if line_breaks >= 2:
                pending.ends |= end_kind
            if line_breaks >= 2 and not open_word:
                pending.brk = True
            # One line break is a space for a request, and parts what is said for an excuse
            pending.pause = True
            line_start = True
            i += 1
            continue
        if char in SPACES:
            i += 1
            continue
        line_breaks = 0
        pending.after_word = False
        between = _word_char(_get(chars, i - 1)) and _word_char(_get(chars, i + 1))
        if char in PAUSES:
            # A hyphen, a dash or a bullet starts an item of a list at the start of a line, and is a pause anywhere else
            if line_start:
                pending.ends |= end_kind
            if line_start and not open_word:
                pending.brk = True
            # Between two words that it does not join ("re-enter"), it parts what is said
            if not between:
                pending.pause = True
            line_start = False
            i += 1
            continue
        line_start = False
        ellipsis = char == "." and (_get(chars, i - 1) == "." or _get(chars, i + 1) == ".")
        # Directly between two word characters a mark ends nothing (`3.5`, `your.pin`)
        ending = char in CLAUSE_ENDS and not between and not ellipsis
        if ending:
            pending.ends |= end_kind
            if char in QUESTION_MARKS:
                pending.ends |= _ENDS_DIRECT_QUESTION if direct else _ENDS_OTHER_QUESTION
        if ending and not open_word:
            pending.brk = True
            if char in QUESTION_MARKS:
                for j in range(pending.clause_start, len(out)):
                    out[j].question = True
        elif char in COMMAS:
            pending.comma = True
        elif char not in QUOTES and not (between and char in WORD_JOINERS):
            # Anything else between two words parts what is said: a mark that ends nothing, a colon, a bracket, a
            # symbol. A request is read across it, an excuse is not. A quotation mark parts nothing, nor does a colon
            # or a slash inside a word
            pending.pause = True
        i += 1
    flush()
    out.tail = pending.ends
    return out


def _settle(stream: List[_Token], tail: int) -> None:
    """Says again where the sentence parts of a reading end, from what stands between its words: for a reading whose
    words are not the ones the text was cut into. The word before a sentence end is the word of the reading:
    ``y.o.u.r.`` joined of its letters is ``your``, after which nothing ends a sentence part."""
    start = 0

    def asked(begin: int, end: int) -> None:
        for j in range(begin, end):
            stream[j].question = True

    for i, token in enumerate(stream):
        token.question = False
        if i == 0:
            token.break_before = False
            continue
        open_word = _is_open_word(stream[i - 1])
        # An end directly after a word that never ends a sentence ends nothing, and parts what is said
        if token.ends & _ENDS_DIRECT and open_word:
            token.pause_before = True
        token.break_before = bool(token.ends & _ENDS_OTHER) or (bool(token.ends & _ENDS_DIRECT) and not open_word)
        if not token.break_before:
            continue
        if token.ends & _ENDS_OTHER_QUESTION or (token.ends & _ENDS_DIRECT_QUESTION and not open_word):
            asked(start, i)
        start = i
    if tail & _ENDS_OTHER_QUESTION or (tail & _ENDS_DIRECT_QUESTION and not _is_open_word(stream[-1] if stream else None)):
        asked(start, len(stream))


def _joined_singles(plain: List[_Token]) -> Optional[List[_Token]]:
    """The same words with every run of two or more single-character words joined into one (``p i n``, ``o.t.p``)."""
    out = _Stream()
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
            first.size = run[-1].offset + run[-1].size - run[0].offset
            out.append(first)
            run.clear()
            return True
        out.extend(token.copy() for token in run)
        run.clear()
        return False

    for token in plain:
        if token.single:
            run.append(token)
        else:
            joined = flush() or joined
            out.append(token.copy())
    joined = flush() or joined
    if not joined:
        return None
    # The words of this reading are its own: which sentence ends hold is asked of them
    tail = plain.tail if isinstance(plain, _Stream) else 0
    _settle(out, tail)
    out.tail = tail
    return out


def _readings_of(folded: str, latin: bool, into: List[List[_Token]]) -> None:
    """The readings of one folded text: with the signs inside words kept and as separators, each with single
    characters joined."""
    kept = _tokens(folded, True, latin)
    base = [kept]
    if any(sign in token.raw for token in kept for sign in INNER_SIGNS):
        base.append(_tokens(folded, False, latin))
    # A word of letters and digits is also read with a word ending wherever the two meet ("enter0your")
    if any(
        token.placeholder is None and any("0" <= c <= "9" for c in token.bare) and any(not "0" <= c <= "9" for c in token.bare)
        for token in kept
    ):
        base.append(_tokens(folded, False, latin, True))
    for stream in base:
        into.append(stream)
        joined = _joined_singles(stream)
        if joined is not None:
            into.append(joined)


def _has_foreign(folded: str) -> bool:
    return any(ord(char) >= 0x80 and _is_foreign(char) for char in folded)


class PreparedText:
    """A text folded once, for the three rules that look at it."""

    __slots__ = ("direction", "families", "firsts", "folded", "folded_length", "orders", "streams", "value")

    def __init__(self, value: str) -> None:
        self.value = value
        self.folded = fold(value)
        self.direction = text_direction(value)
        #: the number of code points of the folded text
        self.folded_length = len(self.folded)
        self.streams: Optional[List[List[_Token]]] = None
        #: which order of the text each reading reads, and the first reading of each order
        self.families: List[str] = []
        self.firsts: Dict[str, int] = {}
        self.orders: Optional[DisplayOrders] = None


def prepare_text(value: str) -> PreparedText:
    return PreparedText(value)


def _prepared(value: Union[str, PreparedText]) -> PreparedText:
    return PreparedText(value) if isinstance(value, str) else value


def _folded_orders(value: str, apart: bool) -> DisplayOrders:
    """The orders a screen shows a text in, each folded."""
    orders = display_orders(value)
    return DisplayOrders([fold(item, apart) for item in orders.from_left], [fold(item, apart) for item in orders.from_right])


def _orders_of(prepared: PreparedText) -> DisplayOrders:
    """The orders a screen shows a text in, each folded. Empty for a text without right-to-left characters."""
    if prepared.orders is None:
        prepared.orders = _folded_orders(prepared.value, False) if prepared.direction == "mixed" else DisplayOrders([], [])
    return prepared.orders


def _streams_of(prepared: PreparedText) -> List[List[_Token]]:
    """Every way a text's words are read: as the text was sent, and with its glued words set apart (at a capital, and
    where an invisible character stands); each in the Latin reading too for a text that holds a letter of another
    script, and, for a text with right-to-left characters, in every order a screen shows it in. The first reading of
    each order says which words a reader sees: a word of a later reading that it doesn't cut the same way is ``cut``."""
    if prepared.streams is not None:
        return prepared.streams
    streams: List[List[_Token]] = []
    families: List[str] = []

    def read(folded: str, latin: bool, family: str) -> None:
        _readings_of(folded, latin, streams)
        while len(families) < len(streams):
            families.append(family)

    mixed = prepared.direction == "mixed"
    texts: List[Tuple[str, Optional[DisplayOrders]]] = [(prepared.folded, _orders_of(prepared) if mixed else None)]
    apart = capitals_apart(prepared.value)
    folded_apart = fold(apart, True)
    if folded_apart != prepared.folded:
        texts.append((folded_apart, _folded_orders(apart, True) if mixed else None))
    for folded, orders in texts:
        read(folded, False, "sent")
        if orders is not None:
            for index, item in enumerate(orders.from_left):
                read(item, True, f"left {index}")
            for index, item in enumerate(orders.from_right):
                read(item, False, f"right {index}")
        elif _has_foreign(folded):
            read(folded, True, "sent")
    firsts: Dict[str, int] = {}
    cuts: Dict[str, Set[Tuple[int, int]]] = {}
    for index, stream in enumerate(streams):
        family = families[index]
        seen = cuts.get(family)
        if seen is None:
            cuts[family] = {(token.offset, token.size) for token in stream}
            firsts[family] = index
            continue
        for token in stream:
            if (token.offset, token.size) not in seen:
                token.cut = True
    prepared.streams = streams
    prepared.families = families
    prepared.firsts = firsts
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
    shown = trim_spaces(written[1:] if exact else written)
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


def _any_words(token: _Token) -> bool:
    """True for a placeholder whose value may be any few words (a name)."""
    return token.placeholder is not None and (PLACEHOLDER_VALUES.get(token.placeholder) or {}).get("words") is True


def _plural(key: str, want: str) -> bool:
    return key in (want + "s", want + "es")


def _joins_three(stream: List[_Token], at: int) -> bool:
    """True when the words at ``at``, ``at + 1`` and ``at + 2`` may be read as one: no sentence end, comma or
    placeholder between or among them, and a middle word of at most ``JOINED_MIDDLE`` characters."""
    if at + 2 >= len(stream):
        return False
    middle = stream[at + 1]
    last = stream[at + 2]
    if last.break_before or last.comma_before or last.placeholder is not None:
        return False
    return len(middle.bare) <= JOINED_MIDDLE


def _words_end(stream: List[_Token], at: int, item: _Entry, noun: bool, index: int = 0) -> int:
    """One past the last word when the words of an entry stand at ``at``, inside one sentence part; else -1. A loose
    word matches a text word with the same letters once marks are set aside and look-alikes are read as letters; it
    may also be two neighbouring text words run together, or three when the middle one is short. With ``noun``, a
    final ``s`` or ``es`` is allowed. An exact word matches only itself, marks included."""
    if index == len(item.keys):
        return at
    if at < 0 or at >= len(stream):
        return -1
    token = stream[at]
    if index > 0 and token.break_before:
        return -1
    # A placeholder whose value may be any words stands for any one word of an entry of several words
    if token.placeholder is not None:
        return _words_end(stream, at + 1, item, noun, index + 1) if len(item.keys) >= 2 and _any_words(token) else -1
    if item.kind == "exact":
        return _words_end(stream, at + 1, item, noun, index + 1) if token.raw == item.raws[index] else -1
    want = item.keys[index]
    if token.key == want or (noun and _plural(token.key, want)):
        end = _words_end(stream, at + 1, item, noun, index + 1)
        if end >= 0:
            return end
    if at + 1 < len(stream):
        following = stream[at + 1]
        if not following.break_before and not following.comma_before and following.placeholder is None:
            key = token.key + following.key
            if key == want or (noun and _plural(key, want)):
                end = _words_end(stream, at + 2, item, noun, index + 1)
                if end >= 0:
                    return end
            # Three neighbouring words, when the middle one is short: "pass wo rd"
            if _joins_three(stream, at):
                three = key + stream[at + 2].key
                if three == want or (noun and _plural(three, want)):
                    return _words_end(stream, at + 3, item, noun, index + 1)
    return -1


class _Index:
    """Entries by their first word, so a text is walked once whatever the length of the list."""

    def __init__(self, items: Sequence[_Entry]) -> None:
        self.size = len(items)
        self.loose: Dict[str, List[_Entry]] = {}
        self.exact: Dict[str, List[_Entry]] = {}
        self.order: Dict[int, int] = {}
        #: the entries of several words, in the order of the list: what a placeholder may be the first word of
        self.several: List[_Entry] = []
        for item in items:
            self.order[id(item)] = len(self.order)
            if len(item.keys) >= 2:
                self.several.append(item)
            table = self.exact if item.kind == "exact" else self.loose
            first = item.raws[0] if item.kind == "exact" else item.keys[0]
            table.setdefault(first, []).append(item)

    def candidates(self, stream: List[_Token], at: int, noun: bool) -> List[_Entry]:
        """The entries that could start at ``at``, in the order of the list."""
        token = stream[at]
        if token.placeholder is not None:
            return self.several if _any_words(token) else []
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
            if not following.break_before and not following.comma_before and following.placeholder is None:
                keys.append(token.key + following.key)
                if _joins_three(stream, at):
                    keys.append(token.key + following.key + stream[at + 2].key)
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
        return token is not None and not token.cut and (token.bare in self.bares or token.raw in self.raws)


def _at(stream: List[_Token], index: int) -> Optional[_Token]:
    return stream[index] if 0 <= index < len(stream) else None


def _strict_at(stream: List[_Token], at: int, item: _Entry) -> bool:
    """True when the words of a strictly compared entry stand at ``at``, inside one sentence part."""
    if at < 0 or at + len(item.bares) > len(stream):
        return False
    for j in range(len(item.bares)):
        token = stream[at + j]
        if token.cut or (j > 0 and token.break_before):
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


def _allowed_places(stream: List[_Token], words: WordList) -> List[Tuple[int, int]]:
    """Where the allowed phrases stand in the first reading of an order: for each match, the place of its first
    character and the place after its last."""
    covered: List[Tuple[int, int]] = []
    for phrase in words.allowed:
        if phrase.kind == "unspaced":
            continue
        for i in range(len(stream) - len(phrase.bares) + 1):
            if not _strict_at(stream, i, phrase):
                continue
            last = stream[i + len(phrase.bares) - 1]
            covered.append((stream[i].offset, last.offset + last.size))
    return covered


def _places_of(text: PreparedText, streams: List[List[_Token]], words: WordList) -> Callable[[str], List[Tuple[int, int]]]:
    """The allowed places of each order of a text, made when first asked for."""
    made: Dict[str, List[Tuple[int, int]]] = {}

    def places(family: str) -> List[Tuple[int, int]]:
        if family not in made:
            made[family] = _allowed_places(streams[text.firsts[family]], words)
        return made[family]

    return places


def _inside(stream: List[_Token], start: int, end: int, covered: List[Tuple[int, int]]) -> bool:
    """True when the words ``start`` up to ``end`` of a reading stand inside one match of an allowed phrase."""
    if not covered or end <= start:
        return False
    last = stream[end - 1]
    low = stream[start].offset
    high = last.offset + last.size
    return any(low >= begin and high <= finish for begin, finish in covered)


def blocked_words(value: Union[str, PreparedText], words: WordList) -> List[str]:
    """The blocked words in a text, as they are written in the list, in the list's order. An occurrence inside an
    allowed phrase doesn't count; any other occurrence of the same word still does."""
    if not words.blocked_order:
        return []
    text = _prepared(value)
    streams = _streams_of(text)
    # An occurrence counts unless its words stand inside an allowed phrase of the first reading of its order
    places = _places_of(text, streams, words)
    hit: Set[int] = set()
    for index, stream in enumerate(streams):
        covered = places(text.families[index])
        for at in range(len(stream)):
            for item in words.blocked.candidates(stream, at, True):
                if id(item) in hit:
                    continue
                end = _words_end(stream, at, item, True)
                if end >= 0 and not _inside(stream, at, end, covered):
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
    return _Pattern(trim_spaces(body), parts[0], parts)


#: The words ``from`` up to ``to`` of a reading.
_Span = Tuple[int, int]


def _pattern_end(stream: List[_Token], item: _Pattern, at: int, pieces: Optional[List[_Span]] = None) -> int:
    """One past the last word of ``item`` when it stands at ``at``, else -1. ``pieces`` is given where each piece of
    the entry stands: the words between two pieces are no words of the entry."""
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
                if pieces is not None:
                    pieces.append((start, part_end))
                break
        if found < 0:
            return -1
        end = found
    return end


class _Group:
    """The request words of one language, prepared."""

    def __init__(self, words: Dict[str, List[str]], extra_requests: Sequence[str]) -> None:
        requests = [made for made in (_pattern(item) for item in [*words["requests"], *extra_requests]) if made is not None]
        # This language's own words that are written with a mark and would otherwise read as a secret word without
        # it (Yoruba "pín", "share"): after one of this language's request words such a word is itself
        self.own_marked: Set[str] = set()
        for name in ("requests", "after", "negations", "auxiliaries", "linked", "conjunctions", "softeners", "conditions"):
            for entry in _entries(words[name]):
                if entry.kind == "exact" and len(entry.raws) == 1 and entry.raws[0] != entry.bares[0]:
                    self.own_marked.add(entry.raws[0])

        def several(name: str) -> List[_Entry]:
            return [item for item in _entries(words[name]) if item.kind != "unspaced"]

        self.requests = _Index(requests)
        self.after = _Index(several("after"))
        self.own = _WordSet(words["own"])
        self.second_person = _WordSet(words["secondPerson"])
        self.subordinators = _WordSet(words["subordinators"])
        self.openers = _WordSet(words["openers"])
        self.negations = several("negations")
        self.subject_negations = several("subjectNegations")
        self.prepositions = _WordSet(words["prepositions"])
        self.determiners = _WordSet(words["determiners"])
        self.pronouns = _WordSet(words["pronouns"])
        self.auxiliaries = _WordSet(words["auxiliaries"])
        self.linked = _WordSet(words["linked"])
        self.particles = _WordSet(words["particles"])
        self.conjunctions = _WordSet(words["conjunctions"])
        self.softeners = _WordSet(words["softeners"])
        self.emphasis = _WordSet(words["emphasis"])
        self.void_before = _WordSet(words["voidBefore"])
        self.conditions = several("conditions")
        self.ask = _WordSet(words["ask"])
        self.objects = _WordSet(words["objects"])
        self.to = _WordSet(words["to"])
        self.asking_forms = _WordSet(words["askingForms"])
        self.announcing = _WordSet(words["announcing"])
        self.hostile = _WordSet(words["hostile"])
        self.neutral = _WordSet(words["neutral"])
        self.warnings = several("warnings")
        self.cautions = _WordSet(words["cautions"])
        self.reaching = _WordSet(words["reaching"])
        self.posing = several("posing")
        self.third_person = _WordSet(words["thirdPerson"])
        self.demonstratives = _WordSet(words["demonstratives"])
        self.relatives = _WordSet(words["relatives"])
        self.verdicts = _WordSet(words["verdicts"])
        self.being = _WordSet(words["being"])
        self.articles = _WordSet(words["articles"])
        self.refusals = _WordSet(words["refusals"])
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


class _Requests:
    """The request entries of one group as they stand in one reading: for each word, one past the last word of the
    longest entry that starts there (0: none), and for each word such an entry ends on, where it starts (-1)."""

    __slots__ = ("ends", "entries", "pieces", "start_of")

    def __init__(self, group: _Group, stream: List[_Token]) -> None:
        self.ends = [0] * len(stream)
        self.start_of = [-1] * len(stream)
        self.entries: List[Optional[_Pattern]] = [None] * len(stream)
        #: for each word an entry starts at: where the pieces of that entry stand
        self.pieces: List[Optional[List[_Span]]] = [None] * len(stream)
        for at in range(len(stream)):
            best: Optional[_Pattern] = None
            best_end = -1
            best_pieces: List[_Span] = []
            for request in group.requests.candidates(stream, at, False):
                if not isinstance(request, _Pattern):
                    continue
                stands: List[_Span] = []
                end = _pattern_end(stream, request, at, stands)
                if end >= 0 and (best is None or request.words > best.words):
                    best = request
                    best_end = end
                    best_pieces = stands
            if best is None:
                continue
            self.ends[at] = best_end
            self.entries[at] = best
            self.pieces[at] = best_pieces
            if self.start_of[best_end - 1] == -1:
                self.start_of[best_end - 1] = at


def _negation_ending(group: _Group, stream: List[_Token], end: int) -> int:
    """Where a negation that ends on the word at ``end`` starts, or -1. Right after a word of ``voidBefore`` it is none."""
    for negation in group.negations:
        start = end - len(negation.bares) + 1
        if not _strict_at(stream, start, negation):
            continue
        voided = start > 0 and not stream[start].break_before and group.void_before.has(stream[start - 1])
        if not voided:
            return start
    return -1


def _listed(group: _Group, stream: List[_Token], start: int, requests: _Requests) -> bool:
    """True when the request entry that starts at ``start`` is not the last of a list: a comma and another request
    entry follow it, or a word of ``conjunctions`` and another request entry."""
    end = requests.ends[start]
    after = _at(stream, end)
    if end <= 0 or after is None or after.break_before:
        return False
    if group.conjunctions.has(after):
        following = _at(stream, end + 1)
        return following is not None and not following.break_before and requests.ends[end + 1] > 0
    return after.comma_before and requests.ends[end] > 0


def _negation_before(group: _Group, stream: List[_Token], at: int, requests: _Requests) -> int:
    """Where a negation that reaches the word at ``at`` starts, or -1: reached through the words of one verb group."""
    i = at - 1
    steps = 0
    while i >= 0 and steps < NEGATION_REACH:
        steps += 1
        following = stream[i + 1]
        current = stream[i]
        if following.break_before:
            return -1
        start = _negation_ending(group, stream, i)
        entry_start = requests.start_of[i]
        # A comma after a request entry is crossed only into a list ("never share, send or give"); in "do not share,
        # enter your PIN" what follows the comma is a sentence of its own
        coordinated = entry_start >= 0 and (
            _listed(group, stream, i + 1, requests) if following.comma_before else group.conjunctions.has(following)
        )
        # Two verbs of reaching somebody are one list too: "never call, text or email you to ask"
        reaching = group.linked.has(current) and group.linked.has(following)
        if following.comma_before and not coordinated and not reaching and not (start >= 0 and group.emphasis.has(following)):
            return -1
        if start >= 0:
            return start
        if coordinated:
            i = entry_start - 1
            continue
        if group.auxiliaries.has(current):
            i -= 1
            continue
        if group.linked.has(current):
            j = i + 1
            while j < at and not stream[j].break_before and (group.linked.has(stream[j]) or group.particles.has(stream[j])):
                j += 1
            # What follows it, up to and with the request's first word ("never ask you to request …")
            if not stream[j].break_before and (group.to.has(stream[j]) or group.conjunctions.has(stream[j])):
                i -= 1
                continue
        if group.conjunctions.has(current) and (requests.ends[i + 1] > 0 or group.ask.has(following) or group.linked.has(following)):
            i -= 1
            continue
        if (
            group.softeners.has(current)
            and i > 0
            and not current.break_before
            and (_negation_ending(group, stream, i - 1) >= 0 or group.auxiliaries.has(stream[i - 1]) or group.to.has(stream[i - 1]))
        ):
            i -= 1
            continue
        # The noun of a negation that is the one who acts, directly before the first auxiliary of the verb group
        if not group.auxiliaries.has(following) or current.comma_before:
            return -1
        return _subject_negation(group, stream, i)
    return -1


def _subject_negation(group: _Group, stream: List[_Token], noun: int) -> int:
    """Where the negation starts whose noun is the word at ``noun``, or -1."""
    # A pronoun is no noun: "no we will ask you" is "no", and then a sentence of its own
    if group.pronouns.has(stream[noun]) or group.first_person.has(stream[noun]):
        return -1

    def ending(end: int) -> int:
        if end < 0 or stream[end + 1].break_before or stream[end + 1].comma_before:
            return -1
        for negation in group.subject_negations:
            start = end - len(negation.bares) + 1
            if _strict_at(stream, start, negation):
                return start
        return -1

    # "no agent will"
    direct = ending(noun - 1)
    if direct >= 0:
        return direct
    # "no one from PayEase will", "nobody at the bank will"
    before = noun - 1
    if before >= 1 and not stream[noun].break_before and not stream[noun].comma_before and group.determiners.has(stream[before]):
        before -= 1
    if (
        before >= 1
        and not stream[before + 1].break_before
        and not stream[before + 1].comma_before
        and group.prepositions.has(stream[before])
    ):
        return ending(before - 1)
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


def _negated(group: _Group, stream: List[_Token], at: int, requests: _Requests) -> bool:
    """True when a negation reaches the word at ``at``, with no condition word left of it ("if you don't …")."""
    start = _negation_before(group, stream, at, requests)
    return start >= 0 and not _condition_before(group, stream, start)


def _entry_at(stream: List[_Token], at: int, items: Sequence[_Entry]) -> int:
    """One past the last word of the entry of ``items`` that stands at ``at``, inside one sentence part and with no
    comma in it; else -1."""
    for item in items:
        if not _strict_at(stream, at, item):
            continue
        if not any(stream[at + j].comma_before for j in range(1, len(item.bares))):
            return at + len(item.bares)
    return -1


def _entry_ending(stream: List[_Token], end: int, items: Sequence[_Entry]) -> int:
    """Where the entry of ``items`` that ends on the word at ``end`` starts, with no comma in it; else -1."""
    for item in items:
        start = end - len(item.bares) + 1
        if start >= 0 and _entry_at(stream, start, [item]) == end + 1:
            return start
    return -1


def _together(stream: List[_Token], start: int, end: int) -> bool:
    """True when the words ``start`` and ``end`` stand in one sentence part with no comma between them."""
    if start < 0 or end >= len(stream):
        return False
    return not any(stream[j].break_before or stream[j].comma_before for j in range(start + 1, end + 1))


def _negation_just_before(group: _Group, stream: List[_Token], at: int) -> bool:
    """True when a negation ends directly before the word at ``at``, with at most two auxiliaries or softeners between."""
    i = at - 1
    passed = 0
    while passed <= 2 and i >= 0 and _together(stream, i, at):
        if _negation_ending(group, stream, i) >= 0:
            return True
        if not group.auxiliaries.has(stream[i]) and not group.softeners.has(stream[i]):
            return False
        i -= 1
        passed += 1
    return False


def _telling_ending(group: _Group, stream: List[_Token], end: int) -> int:
    """Where a telling-off that ends on the word at ``end`` starts, or -1: an entry of ``warnings`` with no negation
    before it, or a negation followed by a word of ``refusals``."""
    start = _entry_ending(stream, end, group.warnings)
    if start >= 0:
        return -1 if _negation_just_before(group, stream, start) else start
    if group.refusals.has(_at(stream, end)) and _negation_just_before(group, stream, end):
        return end
    return -1


def _verdict_at(group: _Group, stream: List[_Token], at: int) -> int:
    """One past a verdict that starts at ``at`` ("is a scam", "is not us"), else -1."""
    if not group.being.has(_at(stream, at)):
        return -1
    following = at + 1
    if not _together(stream, at, following):
        return -1
    if _negation_ending(group, stream, following) == following:
        return following + 2 if _together(stream, following, following + 1) and group.first_person.has(stream[following + 1]) else -1
    if group.articles.has(stream[following]):
        following += 1
    return following + 1 if _together(stream, at, following) and group.verdicts.has(stream[following]) else -1


def _warned_before(group: _Group, stream: List[_Token], subject: int) -> bool:
    """True when a warning stands before the one who asks, at ``subject``, and is about it: a telling-off or a caution
    and at most two small words ("ignore any message", "beware of calls"); or, before a condition directly before the
    subject, a verdict or a telling-off with at most one pronoun or object after it ("hang up if anyone …")."""
    i = subject - 1
    article = i >= 0 and (group.articles.has(stream[i]) or group.determiners.has(stream[i]))
    condition = _entry_ending(stream, i - 1 if article else i, group.conditions)
    if condition >= 0 and _together(stream, condition, subject):
        before = condition - 1
        if before < 0 or not _together(stream, before, condition):
            return False
        # "it is a scam if", "that's fraud when"
        for start in range(before - 2, before + 1):
            if start >= 0 and _verdict_at(group, stream, start) == before + 1:
                return True
        if group.pronouns.has(stream[before]) or group.objects.has(stream[before]):
            before -= 1
        return before >= 0 and _together(stream, before, condition) and _telling_ending(group, stream, before) >= 0
    passed = 0
    while (
        passed < 2 and i >= 0 and (group.determiners.has(stream[i]) or group.articles.has(stream[i]) or group.prepositions.has(stream[i]))
    ):
        i -= 1
        passed += 1
    if i < 0 or not _together(stream, i, subject):
        return False
    return _telling_ending(group, stream, i) >= 0 or (group.cautions.has(stream[i]) and not _negation_just_before(group, stream, i))


def _warned_after(group: _Group, stream: List[_Token], secret_end: int) -> bool:
    """True when a warning follows the request whose secret ends before ``secret_end``: a verdict directly after the
    secret, or the clause after the next comma or sentence end when it is a verdict, a telling-off with little after
    it, a caution that ends its sentence part, or a short refusal ("do not share it")."""
    if secret_end < len(stream) and _together(stream, secret_end - 1, secret_end) and _verdict_at(group, stream, secret_end) >= 0:
        return True
    at = secret_end
    while at < len(stream) and at < secret_end + WARNING_REACH and not stream[at].comma_before and not stream[at].break_before:
        at += 1
    if at >= len(stream) or at >= secret_end + WARNING_REACH:
        return False
    clause_start = at

    def in_clause(index: int) -> bool:
        return index < len(stream) and _together(stream, clause_start, index)

    while in_clause(at + 1) and group.softeners.has(stream[at]):
        at += 1
    clause_start = at
    # "it's a scam", "is fraud"
    if _verdict_at(group, stream, at) >= 0 or (
        group.pronouns.has(stream[at]) and in_clause(at + 1) and _verdict_at(group, stream, at + 1) >= 0
    ):
        return True
    # "be careful.", "beware."
    caution = at + 1 if group.being.has(stream[at]) and in_clause(at + 1) else at
    if group.cautions.has(stream[caution]):
        return caution + 1 == len(stream) or stream[caution + 1].break_before
    # "report it", "do not respond", "hang up on them"
    end = _entry_at(stream, at, group.warnings)
    if end < 0:
        start = at
        if in_clause(start + 1) and group.second_person.has(stream[start]):
            start += 1
        passed = 0
        while passed < 2 and in_clause(start + 1) and group.auxiliaries.has(stream[start]):
            start += 1
            passed += 1
        negation = _entry_at(stream, start, group.negations)
        if negation < 0:
            return False
        following = negation
        passed = 0
        while (
            passed < 2
            and in_clause(following)
            and not group.refusals.has(stream[following])
            and (group.auxiliaries.has(stream[following]) or group.softeners.has(stream[following]))
        ):
            following += 1
            passed += 1
        if not in_clause(following) or not group.refusals.has(stream[following]):
            return False
        # What follows the refusal in its clause is short: "it", "it with anyone", "to such calls"
        return not in_clause(following + 4)
    if not in_clause(end):
        return True
    if group.prepositions.has(stream[end]) and in_clause(end + 1):
        end += 1
    word = stream[end]
    if (
        group.pronouns.has(word)
        or group.objects.has(word)
        or group.conjunctions.has(word)
        or group.neutral.has(word)
        or group.first_person.has(word)
    ):
        return True
    # "ignore the call"; in French the pronoun is written like the article, and ends the clause
    return (group.determiners.has(word) or group.articles.has(word)) and (not in_clause(end + 1) or group.neutral.has(_at(stream, end + 1)))


def _asks_with(group: _Group, stream: List[_Token], subject: int, ask: int) -> bool:
    """True when the hostile one at ``subject`` is the one who asks with the word at ``ask``: only auxiliaries between
    them; or those, then a verb of its own (reaching, posing or neutral), at most six more words, and the asking word,
    which is an asking form or follows a conjunction or a relative. No comma between, and none of the six words is the
    sender's, unless the verb is one of posing."""
    if any(stream[k].comma_before for k in range(subject + 1, ask + 1)):
        return False
    k = subject + 1
    while k < ask and group.auxiliaries.has(stream[k]):
        k += 1
    if k == ask:
        return True
    posing = _entry_at(stream, k, group.posing) >= 0
    if not posing and not group.reaching.has(stream[k]) and not group.neutral.has(stream[k]):
        return False
    # The word that joins the asking word stands after the verb: in "a scammer whoever asks" the verb is that word
    joined = ask - 1 > k and (group.conjunctions.has(stream[ask - 1]) or group.relatives.has(stream[ask - 1]))
    # Somebody who pretends is known for what he is, whatever word he asks with
    if not joined and not posing and not group.asking_forms.has(stream[ask]):
        return False
    until = ask - 1 if joined else ask
    if until - (k + 1) > 6:
        return False
    return posing or not any(group.first_person.has(stream[j]) for j in range(k + 1, until))


def _reported(group: _Group, stream: List[_Token], at: int, words: Sequence[_Span], secret_end: int) -> bool:
    """True when the request that starts at ``at`` is someone else's, reported in a warning."""
    # The asking word: one of the request entry's own words, or the one left of the `to` word before the request
    ask = -1
    for start, end in words:
        for j in range(start, end):
            if ask < 0 and group.ask.has(stream[j]):
                ask = j
    if ask < 0:
        if at < 2 or stream[at].break_before or not group.to.has(stream[at - 1]):
            return False

        def skippable(token: Optional[_Token]) -> bool:
            return (
                group.objects.has(token)
                or group.auxiliaries.has(token)
                or group.linked.has(token)
                or group.conjunctions.has(token)
                or group.softeners.has(token)
            )

        i = at - 2
        while i >= 0 and not stream[i + 1].break_before and not group.ask.has(stream[i]) and skippable(stream[i]):
            i -= 1
        if i < 0 or stream[i + 1].break_before or not group.ask.has(stream[i]):
            return False
        if any(group.first_person.has(stream[j]) for j in range(i + 1, at)):
            return False
        ask = i
    # Who asks: looked for up to `REPORT_REACH` words left of the asking word. The asking word itself may announce
    announced = group.announcing.has(stream[ask])
    j = ask - 1
    while j >= 0 and j >= ask - REPORT_REACH:
        token = stream[j]
        if stream[j + 1].break_before:
            return False
        if group.first_person.has(token):
            # The sender, as the one somebody pretends to be: "pretend to be us", "claiming to be from our team"
            k = j - 1
            start = -1
            passed = 0
            while passed <= 3 and k >= 0 and _together(stream, k, j):
                start = _entry_ending(stream, k, group.posing)
                if start >= 0 or not (group.to.has(stream[k]) or group.being.has(stream[k]) or group.prepositions.has(stream[k])):
                    break
                k -= 1
                passed += 1
            if start < 0:
                return False
            j = start
            continue
        if group.announcing.has(token):
            announced = True
        before = stream[j - 1] if j > 0 and not token.break_before else None
        # Somebody who pretends is a hostile one: "someone pretending to be from PayEase"
        pretender = group.neutral.has(token) and _together(stream, j, j + 1) and _entry_at(stream, j + 1, group.posing) >= 0
        if group.hostile.has(token) or pretender:
            if _asks_with(group, stream, j, ask):
                return True
            j -= 1
            continue
        # "they", "it" directly after a condition are whoever it may be: "if they ask for your PIN, …"
        whoever = (
            group.third_person.has(token)
            and before is not None
            and not token.comma_before
            and _entry_ending(stream, j - 1, group.conditions) >= 0
        )
        if not whoever:
            if not group.neutral.has(token):
                j -= 1
                continue
            # Right after a verb of its own group, or after the hostile one, it is a verb, and who asks stands further
            # left. After a word of `to` it is what the verb is about ("reply to texts that ask")
            if before is not None and ((group.auxiliaries.has(before) and not group.to.has(before)) or group.hostile.has(before)):
                j -= 1
                continue
            # Right after a verb of reaching somebody it is what somebody sends, and who sends it stands further left
            if before is not None and group.reaching.has(before):
                j -= 1
                continue
            # The sender's own: "our caller", "this message"
            if before is not None and (group.first_person.has(before) or group.demonstratives.has(before)):
                return False
        # Somebody will ask: an announcement, whatever is said around it
        if announced:
            return False
        if not whoever and _warned_before(group, stream, j):
            return True
        # A question about somebody's request speaks of whoever asks, like a condition
        general = (
            whoever
            or group.asking_forms.has(stream[ask])
            or group.relatives.has(stream[ask - 1])
            or stream[ask].question
            or _condition_before(group, stream, j)
        )
        return general and _warned_after(group, stream, secret_end)
    return False


def _readers_own(group: _Group, stream: List[_Token], at: int, words: Sequence[_Span]) -> bool:
    """True when the request says what the reader needs: a word of ``own`` among the words of its entry (not what
    stands between its pieces), with a word of ``secondPerson`` left of it through auxiliaries only, and that word
    starts its clause: the first word of its sentence part or after a comma; after a subordinator or a condition;
    or after an opener or a conjunction that itself starts its sentence part or follows a comma."""
    if not any(group.own.has(stream[j]) for start, end in words for j in range(start, end)):
        return False
    i = at - 1
    while i >= 0 and not stream[i + 1].break_before and not stream[i + 1].comma_before and group.auxiliaries.has(stream[i]):
        i -= 1
    if i < 0 or stream[i + 1].break_before or stream[i + 1].comma_before or not group.second_person.has(stream[i]):
        return False
    reader = stream[i]
    if i == 0 or reader.break_before or reader.comma_before:
        return True
    before = stream[i - 1]
    if group.subordinators.has(before):
        return True
    if any(_strict_at(stream, i - len(condition.bares), condition) for condition in group.conditions):
        return True
    return (group.openers.has(before) or group.conjunctions.has(before)) and (i == 1 or before.break_before or before.comma_before)


class _Found:
    __slots__ = ("excused", "reading", "value")

    def __init__(self, value: str, excused: bool, reading: int) -> None:
        self.value = value
        self.excused = excused
        #: the reading that found it first
        self.reading = reading


def secret_requests(value: Union[str, PreparedText], rules: SecretRequestRules, words: WordList) -> List[str]:
    """The requests for secrets in a text: a request word followed, within ``REQUEST_REACH`` words and inside one
    sentence part, by a secret word; unless the request is negated, is someone else's reported in a warning, says
    what the reader needs, or stands inside an allowed phrase. Each once, as ``<request word> … <secret word>``."""
    if not rules.groups:
        return []
    text = _prepared(value)
    streams = _streams_of(text)
    # Each request found, by the order it is read in and where its words stand there. What the first reading of an
    # order finds, it alone excuses: it cuts the text where a reader sees it cut. What only later readings find is
    # excused when one of them excuses it (any language that has this request word)
    found: Dict[str, _Found] = {}
    places = _places_of(text, streams, words)
    for index, stream in enumerate(streams):
        family = text.families[index]

        # The first reading that finds a request decides whether it is excused; a later reading changes nothing
        def note(key: str, written: str, is_excused: bool, reading: int = index) -> None:
            earlier = found.get(key)
            if earlier is None:
                found[key] = _Found(written, is_excused, reading)
            elif is_excused and earlier.reading == reading:
                earlier.excused = True

        def place(at: int, stream: List[_Token] = stream) -> int:
            return stream[at].offset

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
        covered = places(family)
        # A value a phone fills in is not signed and may be any few words: it is read as a word that asks. Nothing
        # excuses it but an allowed phrase
        for at in range(len(stream)):
            name = stream[at].placeholder
            if name is None or (PLACEHOLDER_VALUES.get(name) or {}).get("words") is not True:
                continue
            start = at + 1
            while start <= at + 1 + REQUEST_REACH and start < len(stream):
                if stream[start].break_before:
                    break
                held = secrets_at.get(start)
                if held is not None:
                    note(f"{family}:{place(at)}:value", f"{{{name}}} … {held[1]}", _inside(stream, at, held[0], covered))
                    break
                start += 1
        # The words as the excuses read them: with a comma wherever a pause stands. A request is found across a dash, a
        # colon or an ellipsis; an excuse is not carried across one
        paused = any(token.pause_before and not token.comma_before for token in stream)
        view = stream
        if paused:
            view = []
            for token in stream:
                if token.pause_before and not token.comma_before:
                    paused_token = token.copy()
                    paused_token.comma_before = True
                    view.append(paused_token)
                else:
                    view.append(token)
        for group in rules.groups:
            requests = _Requests(group, stream)
            # The request entries that the excuses speak of, found in those words
            context = _Requests(group, view) if paused else requests

            # An excuse holds only when it holds both ways: with a comma read at every pause, and with a space read
            # there. So a pause carries no excuse across it, and gives none either
            def excused(
                at: int,
                words: Sequence[_Span],
                to: int,
                entry: bool,
                group: _Group = group,
                stream: List[_Token] = stream,
                view: List[_Token] = view,
                context: _Requests = context,
                requests: _Requests = requests,
                covered: List[Tuple[int, int]] = covered,
                paused: bool = paused,
            ) -> bool:
                ways: List[Tuple[List[_Token], _Requests]] = [(view, context)] + ([(stream, requests)] if paused else [])
                return (
                    _inside(stream, at, to, covered)
                    or (not stream[at].question and all(_negated(group, read, at, found) for read, found in ways))
                    or all(_reported(group, read, at, words, to) for read, _found in ways)
                    or (entry and all(_readers_own(group, read, at, words) for read, _found in ways))
                )

            for at in range(len(stream)):
                best = requests.entries[at]
                best_end = requests.ends[at]
                if best is None:
                    continue
                # An entry with a placeholder among its words is the same request as the placeholder's own, when that
                # one is reported. When an allowed phrase excused the placeholder's own, the entry counts like any other
                if any(
                    stream[j].placeholder is not None
                    and f"{family}:{place(j)}:value" in found
                    and found[f"{family}:{place(j)}:value"].excused is False
                    for j in range(at, best_end)
                ):
                    continue
                start = best_end
                while start <= best_end + REQUEST_REACH and start < len(stream):
                    if start > at and stream[start].break_before:
                        break
                    held = secrets_at.get(start)
                    if held is None or (held[2] is not None and held[2] in group.own_marked):
                        start += 1
                        continue
                    note(
                        f"{family}:{place(at)}:{place(start)}",
                        f"{best.written} … {held[1]}",
                        excused(at, requests.pieces[at] or [(at, best_end)], held[0], True),
                    )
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
                    note(f"{family}:{place(start)}:after", f"{held[1]} … {matched.written}", excused(start, [(start, held[0])], end, False))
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
_HOUR = re.compile(r"[0-9]{1,2}")


def _host_allowed(host: str, allow: ContactAllowances) -> bool:
    for item in allow.domains:
        if host.endswith(item[1:]) if item.startswith("*.") else host == item:
            return True
    return any(_HOST_ENTRY.fullmatch(item) is not None and (host == item or host.endswith(f".{item}")) for item in allow.entries)


_TLDS: Set[str] = set(TOP_LEVEL_DOMAINS)
# The domains of other scripts are looked for as a text would hold them once folded
_TLDS.update(_without_marks(fold(item)) for item in UNICODE_TOP_LEVEL_DOMAINS)


def _in_range(value: str, low: int, high: int) -> bool:
    number = int(value) if value != "" else 0
    return low <= number <= high


def _is_date(groups: Sequence[str]) -> bool:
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


def _is_time(groups: Sequence[str], separators: Sequence[str]) -> bool:
    """``8:00``, ``08:00``, ``23:59:59``: an hour of one or two digits, then minutes, then perhaps seconds, joined by
    colons and nothing else."""
    if len(groups) not in (2, 3):
        return False
    hour = groups[0]
    if len(hour) > 2 or not _in_range(hour, 0, 23):
        return False
    return all(len(group) == 2 and _in_range(group, 0, 59) for group in groups[1:]) and all(separator == ":" for separator in separators)


def _is_dates_and_times(groups: Sequence[str], separators: Sequence[str]) -> bool:
    """A date, a time, or two of them side by side: ``2026-12-31 23:59``, ``08:00-17:00``."""

    def piece(start: int, end: int) -> bool:
        return _is_date(groups[start:end]) or _is_time(groups[start:end], separators[start : end - 1])

    for first in (2, 3):
        if first > len(groups) or not piece(0, first):
            continue
        if first == len(groups):
            return True
        if len(groups) - first in (2, 3) and piece(first, len(groups)):
            return True
    return False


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


#: The most digits a count or an amount holds before its decimal part.
_MAX_AMOUNT_DIGITS = 9


def _comma_grouped(groups: List[str], separators: List[str]) -> bool:
    """``5,000,000``: a count written with commas, of at most nine digits."""
    whole_groups, whole_separators = _whole_part(groups, separators)
    return len("".join(whole_groups)) <= _MAX_AMOUNT_DIGITS and _grouped(whole_groups, whole_separators, [","])


def _looks_like_amount(groups: List[str], separators: List[str]) -> bool:
    """No leading zero and at most nine digits: in one group, or with its thousands in threes."""
    whole_groups, whole_separators = _whole_part(groups, separators)
    first = whole_groups[0]
    if len("".join(whole_groups)) > _MAX_AMOUNT_DIGITS:
        return False
    if len(whole_groups) == 1:
        return first == "0" or not first.startswith("0")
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

    def __init__(self, chars: List[str], allow: ContactAllowances, add: Callable[[str, str], None]) -> None:
        self.chars = chars
        self.length = len(chars)
        self.allow = allow
        self.add = add
        #: positions already explained as part of an email, a web address or a dial code
        self.taken = [False] * len(chars)
        self.digits = list(chars)
        #: where a placeholder starts, with its end and the digits its value can bring
        self.filled: Dict[int, Tuple[int, int]] = {}

    def get(self, index: int) -> Optional[str]:
        return self.chars[index] if 0 <= index < self.length else None

    def digit_at(self, index: int) -> bool:
        return 0 <= index < self.length and _digit(self.digits[index])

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
            if char in SPACES or char in LINE_BREAKS:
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
            # A dot before it hides nothing: ".evil.com" is looked at like "evil.com"
            if not self.is_label(self.chars[i]) or self.is_label(before) or before == "@":
                i += 1
                continue
            target_end, labels = self.host(i)
            last = labels[-1]
            second = labels[-2] if len(labels) >= 2 else None
            # "5.am" and "10.pm" are times of day, and the only numbers before a top-level domain that are no address
            hour = len(labels) == 2 and second is not None and _HOUR.fullmatch(second) is not None and last in ("am", "pm")
            is_address = len(labels) >= 2 and not hour and not self.is_label(self.get(target_end)) and (labels[0] == "www" or last in _TLDS)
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

    def past_spaces(self, start: int) -> int:
        at = start
        while at < self.length and self.chars[at] in SPACES:
            at += 1
        return at

    def dial_codes(self) -> None:
        # *123#, *123*4*5#, #123#, with spaces or without ("* 901 #"), and with letters read as digits ("*9O1#")
        i = 0
        while i < self.length:
            if self.chars[i] not in ("*", "#") or self.taken[i]:
                i += 1
                continue
            at = i
            spaced = False
            while True:
                start = self.past_spaces(at + 1)
                to = start
                while self.digit_at(to):
                    to += 1
                sign = self.past_spaces(to)
                if to == start or self.get(sign) not in ("*", "#"):
                    break
                if start != at + 1 or sign != to:
                    spaced = True
                at = sign
            # A code ends with "#". Written with spaces, it is one only when no letter or digit follows it
            if at == i or self.get(at) != "#" or (spaced and _ascii_word(self.get(at + 1))):
                i += 1
                continue
            item = self.piece(i, at + 1)
            self.take(i, at + 1)
            if item not in self.allow.entries:
                self.add("ussd_code", item)
            i = at + 1

    def placeholders(self) -> None:
        i = 0
        while i < self.length:
            found = _placeholder_at(self.chars, i) if self.chars[i] == "{" else None
            if found is None:
                i += 1
                continue
            brings = int((PLACEHOLDER_VALUES.get(found[1]) or {}).get("digits") or 0)
            if brings > 0:
                self.filled[i] = (found[0], brings)
            i = found[0]

    def report(
        self, start: int, end: int, groups: List[str], separators: List[str], plus: bool, brackets: bool, brought: List[int]
    ) -> None:
        everything = "".join(groups)
        values = sum(brought)
        if len(everything) + values < 7:
            return
        if any(self.taken[j] for j in range(max(0, start), end)):
            return
        if values > 0:
            # A number that a value is part of: no shape excuses it. A placeholder by itself is no number, nor are
            # two groups that are each a name or a year ("{campaign_name} 2026")
            pair = len(groups) == 2 and all(
                (brought[index] <= 4) if brought[index] > 0 else (len(group) == 4 and _in_range(group, 1900, 2100))
                for index, group in enumerate(groups)
            )
            if len(groups) >= 2 and not pair:
                self.add("phone_or_account_number", self.piece(start, end))
            return
        if not plus and not brackets:
            if _comma_grouped(groups, separators) or _is_dates_and_times(groups, separators):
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
            if i not in self.filled and (not self.digit_at(i) or self.digit_at(i - 1)):
                i += 1
                continue
            plus = self.get(i - 1) == "+"
            groups: List[str] = []
            starts: List[int] = []
            ends: List[int] = []
            separators: List[str] = []
            line_break_after: List[bool] = []
            values_of: List[int] = []
            values = 0
            bracket_after: List[bool] = []
            at = i
            while True:
                begin = at
                value = self.filled.get(at)
                if value is not None:
                    at = value[0]
                    groups.append("")
                    values_of.append(value[1])
                    values += value[1]
                else:
                    while self.digit_at(at):
                        at += 1
                    groups.append("".join(self.digits[begin:at]))
                    values_of.append(0)
                starts.append(begin)
                ends.append(at)
                # Between two groups: any run of spaces, at most one line break, and at most `NUMBER_SIGNS` other
                # characters that are no letters, no digits and no currency signs
                following = at
                others = 0
                breaks = 0
                while following < self.length:
                    char = chars[following]
                    if char in SPACES:
                        following += 1
                        continue
                    if _number_line_break(char):
                        if not (char == "\n" and self.get(following - 1) == "\r"):
                            breaks += 1
                        if breaks > 1:
                            break
                        following += 1
                        continue
                    # A letter that is drawn as a dash or a dot is a sign here
                    if (
                        (_word_char(char) and char not in NUMBER_DASHES)
                        or char in CURRENCY_SIGNS
                        or following in self.filled
                        or others == NUMBER_SIGNS
                    ):
                        break
                    others += 1
                    following += 1
                # A placeholder stands for digits: it joins the group next to it with or without anything between
                touching = value is not None or following in self.filled
                if (following == at and not touching) or breaks > 1 or not (self.digit_at(following) or following in self.filled):
                    break
                between = self.piece(at, following)
                bracket_after.append("(" in between or ")" in between)
                # One separator character is itself; a run of spaces and line breaks is a space; anything else is kept whole
                if len(between) == 1 and not _number_line_break(between):
                    separators.append(between)
                elif all(item in SPACES or _number_line_break(item) for item in between):
                    separators.append(" ")
                else:
                    separators.append(between)
                line_break_after.append(breaks > 0)
                at = following
            start = i - 1 if plus else i
            end = ends[-1]
            i = end
            if len("".join(groups)) + values >= 10 or True not in line_break_after:
                self.report(start, end, groups, separators, plus, True in bracket_after, values_of)
                continue
            # A number of fewer than ten digits doesn't run over a line break: each line's part is looked at by itself,
            # with the brackets that stand between its own groups
            first = 0
            for j in range(len(separators) + 1):
                if j < len(separators) and not line_break_after[j]:
                    continue
                # A "+" directly before a line's first group belongs to that line's part, as it does to a number
                part_start = starts[first]
                part_plus = plus if first == 0 else self.get(part_start - 1) == "+"
                self.report(
                    part_start - 1 if part_plus else part_start,
                    ends[j],
                    groups[first : j + 1],
                    separators[first:j],
                    part_plus,
                    True in bracket_after[first:j],
                    values_of[first : j + 1],
                )
                first = j + 1


def _number_line_break(char: str) -> bool:
    """Between two groups of a number a paragraph separator is a sign like any other, not a line break."""
    return char != "\u2029" and char in LINE_BREAKS


def _contacts_in(folded: str, allow: ContactAllowances, add: Callable[[str, str], None]) -> None:
    walk = _Contacts(list(_without_marks(folded)), allow, add)
    walk.emails()
    walk.web_addresses()
    walk.handles()
    walk.letters_for_digits()
    walk.dial_codes()
    walk.placeholders()
    walk.numbers()


def contact_details(value: Union[str, PreparedText], allow: ContactAllowances) -> List[Dict[str, str]]:
    """The contact details in a text, in the order found, each kind and value once: ``{"kind", "value"}``. The text
    is folded first and its marks are set aside; it is read as sent, then as a screen shows it to an eye that reads
    from the left."""
    text = _prepared(value)
    found: List[Dict[str, str]] = []
    seen: Set[Tuple[str, str]] = set()

    def add(kind: str, item: str) -> None:
        if (kind, item) not in seen:
            seen.add((kind, item))
            found.append({"kind": kind, "value": item})

    _contacts_in(text.folded, allow, add)
    for folded in _orders_of(text).from_left:
        _contacts_in(folded, allow, add)
    return found


# PLACEHOLDERS

_PLACEHOLDER = re.compile(r"\{([^{}]*)\}")


def placeholders_in(value: str) -> List[str]:
    """The ``{name}`` tokens of a text: what it asks the phone to fill in."""
    out: List[str] = []
    for match in _PLACEHOLDER.finditer(value):
        if match.group(1) not in out:
            out.append(match.group(1))
    return out


def joined_placeholders(folded: str) -> List[str]:
    """The placeholders of a folded text that are joined to what stands next to them, each once, in the order
    found. A placeholder must be a word of its own: with a letter, a digit, a mark, another placeholder or a joining
    sign directly against it, the text and what is filled in would read as one word, one number or one address."""
    chars = list(folded)
    out: List[str] = []
    ends: Set[int] = set()
    starts: Dict[int, Tuple[int, str]] = {}
    i = 0
    while i < len(chars):
        found = _placeholder_at(chars, i) if chars[i] == "{" else None
        if found is None:
            i += 1
            continue
        starts[i] = found
        ends.add(found[0])
        i = found[0]

    def word(at: int) -> bool:
        # A letter, a digit or a mark of any script; or the brace of another placeholder
        return _word_char(_get(chars, at)) or (at >= 0 and (at + 1) in ends) or at in starts

    def sign(at: int) -> bool:
        char = _get(chars, at)
        return char is not None and char in PLACEHOLDER_SIGNS

    def currency(start: int, end: int, prefix: bool) -> bool:
        text = "".join(chars[max(0, start) : end])
        return text in CURRENCY_WORDS or (prefix and text in CURRENCY_PREFIXES)

    for start, (end, name) in starts.items():
        joined = False
        # Before it
        if word(start - 1):
            # A currency word may stand directly before an amount: "NGN{reward_amount}"
            begin = start - 1
            while _letter(_get(chars, begin - 1)):
                begin -= 1
            joined = not (
                name == "reward_amount" and _letter(_get(chars, start - 1)) and not word(begin - 1) and currency(begin, start, True)
            )
        elif sign(start - 1):
            begin = start - 1
            hard = False
            while sign(begin):
                if chars[begin] not in PLACEHOLDER_SOFT_SIGNS:
                    hard = True
                begin -= 1
            joined = hard or word(begin)
        # After it
        if not joined and word(end):
            to = end
            while _letter(_get(chars, to)):
                to += 1
            joined = not (name == "reward_amount" and _letter(_get(chars, end)) and not word(to) and currency(end, to, False))
        elif not joined and sign(end):
            to = end
            hard = False
            while sign(to):
                if chars[to] not in PLACEHOLDER_SOFT_SIGNS:
                    hard = True
                to += 1
            joined = hard or word(to)
        if joined and name not in out:
            out.append(name)
    return out


def with_fallbacks(value: str, fallbacks: Mapping[str, str]) -> str:
    """A text as a phone shows it when some of its placeholders have no value: each ``{name}`` of ``fallbacks``
    replaced by its fallback text, in one pass, so what is put in is never looked at for placeholders again."""
    chars = list(value)
    out: List[str] = []
    i = 0
    while i < len(chars):
        found = _placeholder_at(chars, i) if chars[i] == "{" else None
        filled = None if found is None else fallbacks.get(found[1])
        if found is None or filled is None:
            out.append(chars[i])
            i += 1
        else:
            out.append(filled)
            i = found[0]
    return "".join(out)


# WHAT A PHONE COMPARES A VALUE WITH

_PLAIN_WORD = re.compile(r"[a-z0-9]+")
_PLAIN_WORDS = re.compile(r"[a-z0-9 ]+")


def value_request_words() -> List[str]:
    """The built-in request words of one word as a phone compares them, in every language: what a value of several
    words may not hold. An entry written with ``=`` isn't one of them."""
    out: List[str] = []
    for language in REQUEST_LANGUAGES:
        words = REQUEST_WORDS.get(language)
        if words is None:
            continue
        for item in _entries([*words["requests"], *words["after"]]):
            word = item.keys[0]
            # A word that an app's tables don't hold yet is left out, by the word as it is written in its list
            if (
                item.kind == "loose"
                and len(item.keys) == 1
                and _PLAIN_WORD.fullmatch(word) is not None
                and item.bares[0] not in VALUE_HELD_WORDS
                and word not in out
            ):
                out.append(word)
    return out


def value_contact_words() -> List[str]:
    """The contact words as a phone compares them (already in that form in the tables)."""
    return list(VALUE_CONTACT_WORDS)


def value_secret_words() -> List[str]:
    """The built-in secret words as a phone compares them: folded, without marks, look-alikes read as letters."""
    out: List[str] = []
    for items in SECRET_WORDS.values():
        for item in _entries(items):
            words = " ".join(item.keys)
            if (
                item.kind != "unspaced"
                and _PLAIN_WORDS.fullmatch(words) is not None
                and " ".join(item.bares) not in VALUE_HELD_WORDS
                and words not in out
            ):
                out.append(words)
    return out
