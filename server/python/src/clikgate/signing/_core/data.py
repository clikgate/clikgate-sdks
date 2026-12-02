"""The fixed tables of the text and address rules, loaded from ``data.json`` and ``fold.json``: unchanged copies of
the shared tables (``server/conformance/vectors/signing`` in the SDK repository; a test fails when they differ).
Nothing that decides asks Python's own Unicode data, so a text gets the same answer in every Clikgate SDK and on
every runtime. Ranges are inclusive pairs of code points, sorted and not overlapping."""

from __future__ import annotations

import bisect
import json
from pathlib import Path
from typing import Any, Dict, FrozenSet, Iterable, List, Sequence

_HERE = Path(__file__).parent
TABLES: Dict[str, Any] = json.loads((_HERE / "data.json").read_text(encoding="utf-8"))
FOLD_TABLE: Dict[str, Any] = json.loads((_HERE / "fold.json").read_text(encoding="utf-8"))

UNICODE_VERSION: str = TABLES["unicode_version"]
TABLE_VERSION: int = TABLES["table_version"]


class Ranges:
    """Sorted, non-overlapping inclusive ranges of code points, searched by bisection."""

    __slots__ = ("highs", "lows", "pairs")

    def __init__(self, pairs: Iterable[Sequence[int]]) -> None:
        self.pairs = [(int(low), int(high)) for low, high in pairs]
        self.lows = [low for low, _ in self.pairs]
        self.highs = [high for _, high in self.pairs]

    def __contains__(self, code_point: int) -> bool:
        index = bisect.bisect_right(self.lows, code_point) - 1
        return index >= 0 and code_point <= self.highs[index]


def in_ranges(code_point: int, ranges: Ranges) -> bool:
    return code_point in ranges


def _chars(name: str) -> str:
    return "".join(TABLES[name])


# FOLDING

#: Code points dropped by folding: invisible characters, direction marks, variation selectors, tags.
FOLD_REMOVE = Ranges(FOLD_TABLE["remove"])
#: What every other code point is read as. A code point that isn't here stays as it is.
FOLD_MAP: Dict[int, str] = {
    int(source, 16): "".join(chr(int(item, 16)) for item in target.split(" ")) for source, target in FOLD_TABLE["map"].items()
}
#: Accents, tone marks and enclosing marks: kept in a folded text, set aside when a word is compared.
MARKS = Ranges(TABLES["marks"])
#: Characters from U+0080 up that end a word. Below U+0080 everything but the letters and digits does.
SEPARATORS = Ranges(TABLES["separators"])
#: Letters of scripts written from right to left.
RIGHT_TO_LEFT = Ranges(TABLES["right_to_left"])
#: How a screen sets every other code point from U+0080 up, by its bidirectional class: from the left (L), as a
#: digit (EN), or with the character it stands on (NSM). Anything else that isn't right-to-left is neutral.
LEFT_TO_RIGHT = Ranges(TABLES["left_to_right"])
EUROPEAN_NUMBERS = Ranges(TABLES["european_numbers"])
NONSPACING_MARKS = Ranges(TABLES["nonspacing_marks"])
#: Capitals and small letters from U+0080 up, of every script that has the two.
CAPITALS = Ranges(TABLES["capitals"])
SMALL_LETTERS = Ranges(TABLES["small_letters"])
#: Characters that part a line or a paragraph on some screens and not on others.
LINE_CONTROLS: FrozenSet[int] = frozenset(TABLES["line_controls"])
DIRECTION_OVERRIDES: FrozenSet[int] = frozenset(TABLES["direction_overrides"])
DIRECTION_MARKS: FrozenSet[int] = frozenset(TABLES["direction_marks"])
#: The direction marks that are set from the right, and the one set from the left.
RIGHT_TO_LEFT_MARKS: FrozenSet[int] = frozenset(TABLES["right_to_left_marks"])
LEFT_TO_RIGHT_MARK: int = TABLES["left_to_right_mark"]
#: What ends a line on a screen: each line is set by itself.
LINE_ENDS = _chars("line_ends")
#: A sign that belongs to a number when a digit stands directly on both sides of it.
NUMBER_JOINERS = _chars("number_joiners")
#: The most signs that may stand between two groups of one number, and the letters drawn as a dash or a dot that
#: count as a sign there.
NUMBER_SIGNS: int = TABLES["number_signs"]
NUMBER_DASHES = _chars("number_dashes")

# WORDS

SKELETON: Dict[str, str] = dict(TABLES["skeleton"])
INNER_SIGNS = _chars("inner_signs")
#: The most characters the middle one of three words may have for the three to be read as one.
JOINED_MIDDLE: int = TABLES["joined_middle"]
UNSPACED_SCRIPTS = Ranges(TABLES["unspaced_scripts"])
CLAUSE_ENDS = _chars("clause_ends")
#: Pauses: a hyphen, the dashes, the bullets. Inside a line they end nothing; first on a line they start an item.
PAUSES = _chars("pauses")
#: Quotation marks: for the excuses they part nothing.
QUOTES = _chars("quotes")
#: Signs that part nothing with a word character directly on both sides (a colon, a slash, the hyphens).
WORD_JOINERS = _chars("word_joiners")
#: Words that never end a sentence: a clause end right after one ends nothing.
OPEN_WORDS: List[str] = list(TABLES["open_words"])
QUESTION_MARKS = _chars("question_marks")
COMMAS = _chars("commas")
LINE_BREAKS = _chars("line_breaks")
SPACES = _chars("spaces")
OTHER_SPACES = Ranges(TABLES["other_spaces"])
REQUEST_REACH: int = TABLES["request_reach"]
REQUEST_GAP: int = TABLES["request_gap"]
REPORT_REACH: int = TABLES["report_reach"]
NEGATION_REACH: int = TABLES["negation_reach"]
CONDITION_REACH: int = TABLES["condition_reach"]
WARNING_REACH: int = TABLES["warning_reach"]
SECRET_WORDS: Dict[str, List[str]] = TABLES["secret_words"]
#: By language: ``requests``, ``after``, ``negations``, ``bridges``, ``voidBefore``, ``conditions``, ``ask``,
#: ``objects``, ``to``, ``hostile``, ``neutral``, ``warnings``, ``voidAfter``, ``firstPerson``.
REQUEST_WORDS: Dict[str, Dict[str, List[str]]] = TABLES["request_words"]
REQUEST_LANGUAGES: List[str] = list(TABLES["request_languages"])

# CONTACT DETAILS

CURRENCY_SIGNS = _chars("currency_signs")
CURRENCY_WORDS: List[str] = list(TABLES["currency_words"])
CURRENCY_PREFIXES: List[str] = list(TABLES["currency_prefixes"])
DIGIT_LETTERS: Dict[str, str] = dict(TABLES["digit_letters"])
TOP_LEVEL_DOMAINS: List[str] = list(TABLES["top_level_domains"])
UNICODE_TOP_LEVEL_DOMAINS: List[str] = list(TABLES["unicode_top_level_domains"])

# MESSAGES

PLACEHOLDERS: List[str] = list(TABLES["placeholders"])
#: What a signer takes a filled-in value for: ``words`` (any few words) and the most ``digits`` it can bring.
PLACEHOLDER_VALUES: Dict[str, Dict[str, Any]] = TABLES["placeholder_values"]
#: Signs that join a placeholder to what stands on their other side; the soft ones only before a word character.
PLACEHOLDER_SIGNS = _chars("placeholder_signs")
PLACEHOLDER_SOFT_SIGNS = _chars("placeholder_soft_signs")
#: The most code points the forms of one text as a phone shows it may hold together.
MAX_SHOWN_TEXT_CODE_POINTS: int = TABLES["max_shown_text_code_points"]
UTM_PARAMETERS: List[str] = list(TABLES["utm_parameters"])
SCHEMA_VERSIONS: List[int] = list(TABLES["schema_versions"])
CLIKGATE_LINK_DOMAINS: List[str] = list(TABLES["clikgate_link_domains"])
SHARED_SUFFIXES: List[str] = list(TABLES["shared_suffixes"])
SHARED_SECOND_LEVELS: List[str] = list(TABLES["shared_second_levels"])
UNSAFE_SCHEMES: List[str] = list(TABLES["unsafe_schemes"])
LANGUAGE_NAMES: Dict[str, str] = dict(TABLES["language_names"])
MAX_TEXT_CODE_POINTS: int = TABLES["max_text_code_points"]
MAX_DOCUMENT_TEXT_CODE_POINTS: int = TABLES["max_document_text_code_points"]
MAX_TEXTS: int = TABLES["max_texts"]
MAX_ACTIONS: int = TABLES["max_actions"]

# VALUES FILLED IN ON THE PHONE

VALUE_SHAPES: Dict[str, Dict[str, Any]] = TABLES["value_shapes"]
VALUE_MARKS = Ranges(TABLES["value_marks"])
VALUE_MAX_MARKS: int = TABLES["value_max_marks"]
VALUE_SECRET_WORDS: List[str] = list(TABLES["value_secret_words"])
VALUE_REQUEST_WORDS: List[str] = list(TABLES["value_request_words"])
VALUE_CONTACT_WORDS: List[str] = list(TABLES["value_contact_words"])
#: Words an app's tables don't hold yet: left out of what a phone compares a value with.
VALUE_HELD_WORDS: List[str] = list(TABLES["value_held_words"])
VALUE_YEARS: List[int] = list(TABLES["value_years"])
VALUE_ABBREVIATIONS: List[str] = list(TABLES["value_abbreviations"])


class ValueScript:
    """The letters a value may hold in one script, the marks that script may carry besides ``value_marks``, and
    what each letter reads as when a value is searched for secret words (``.`` for no Latin reading)."""

    __slots__ = ("bases", "marks", "name", "ranges")

    def __init__(self, item: Dict[str, Any]) -> None:
        self.name: str = item["script"]
        self.marks = Ranges(item["marks"])
        self.ranges = Ranges((entry["from"], entry["to"]) for entry in item["ranges"])
        self.bases: Dict[int, str] = {}
        for entry in item["ranges"]:
            for offset, base in enumerate(entry.get("bases") or []):
                self.bases[entry["from"] + offset] = base


VALUE_SCRIPTS: List[ValueScript] = [ValueScript(item) for item in TABLES["value_letters"]]
