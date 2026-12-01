"""The fixed tables of the text and address rules, loaded from ``data.json``: an unchanged copy of the shared
tables (``server/conformance/vectors/signing/data.json`` in the SDK repository; a test fails when they differ), so a
text gets the same answer in every Clikgate SDK. Ranges are inclusive pairs of code points."""

from __future__ import annotations

import bisect
import json
from pathlib import Path
from typing import Any, Dict, List, Sequence, Tuple

TABLES: Dict[str, Any] = json.loads((Path(__file__).with_name("data.json")).read_text(encoding="utf-8"))

Range = Tuple[int, int]


def _ranges(name: str) -> List[Range]:
    return [(int(low), int(high)) for low, high in TABLES[name]]


IGNORABLE = _ranges("ignorable")
MARKS = _ranges("marks")
LOWERCASE = _ranges("lowercase")
SEPARATORS = _ranges("separators")
UNSPACED_SCRIPTS = _ranges("unspaced_scripts")
DIGIT_ZEROS: List[int] = [int(item) for item in TABLES["digit_zeros"]]
LOOKALIKES: Dict[str, str] = dict(TABLES["lookalikes"])
LEET: Dict[str, str] = dict(TABLES["leet"])
CLAUSE_ENDS = "".join(TABLES["clause_ends"])
QUESTION_MARKS = "".join(TABLES["question_marks"])
COMMAS = "".join(TABLES["commas"])
REQUEST_REACH: int = TABLES["request_reach"]
REQUEST_GAP: int = TABLES["request_gap"]
REPORT_REACH: int = TABLES["report_reach"]
SECRET_WORDS: Dict[str, List[str]] = TABLES["secret_words"]
REQUEST_WORDS: Dict[str, Dict[str, List[str]]] = TABLES["request_words"]
REQUEST_LANGUAGES: List[str] = list(TABLES["request_languages"])
CURRENCY_SIGNS = "".join(TABLES["currency_signs"])
CURRENCY_WORDS: List[str] = list(TABLES["currency_words"])
TOP_LEVEL_DOMAINS: List[str] = list(TABLES["top_level_domains"])
WORD_LIKE_DOMAINS: List[str] = list(TABLES["word_like_domains"])
PLACEHOLDERS: List[str] = list(TABLES["placeholders"])
UTM_PARAMETERS: List[str] = list(TABLES["utm_parameters"])
SCHEMA_VERSIONS: List[int] = list(TABLES["schema_versions"])
LANGUAGE_NAMES: Dict[str, str] = dict(TABLES["language_names"])


def in_ranges(code_point: int, ranges: Sequence[Range]) -> bool:
    return any(low <= code_point <= high for low, high in ranges)


def digit_value(code_point: int) -> int:
    """The value of a decimal digit of any script (its distance from the zero of its run), or -1."""
    index = bisect.bisect_right(DIGIT_ZEROS, code_point) - 1
    if index >= 0 and code_point <= DIGIT_ZEROS[index] + 9:
        return code_point - DIGIT_ZEROS[index]
    return -1
