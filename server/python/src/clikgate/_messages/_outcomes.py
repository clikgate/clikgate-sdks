"""What became of one message: a fixed word and a fixed code. Nothing else ever goes to Clikgate."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Dict, Literal, Mapping, Optional, Tuple

#: Why a message was skipped.
SkippedCode = Literal["customer_not_found", "no_contact", "opted_out", "missing_variable"]
#: Why a message can't be sent.
FailedCode = Literal["content_refused", "link_not_allowed", "provider_rejected", "not_configured", "internal"]
#: Why a message should be offered again: only when it is certain that nothing was sent.
RetryCode = Literal["rate_limited", "provider_unavailable", "values_unavailable", "internal"]

CODES: Dict[str, Tuple[str, ...]] = {
    "accepted": (),
    "skipped": ("customer_not_found", "no_contact", "opted_out", "missing_variable"),
    "failed": ("content_refused", "link_not_allowed", "provider_rejected", "not_configured", "internal"),
    "retry": ("rate_limited", "provider_unavailable", "values_unavailable", "internal"),
}
_MIN_RETRY_AFTER = 30
_MAX_RETRY_AFTER = 21_600


@dataclass(frozen=True)
class SendOutcome:
    """An outcome, made with :data:`outcome`."""

    status: Literal["accepted", "skipped", "failed", "retry"]
    code: Optional[str] = None
    retry_after_seconds: Optional[float] = None


class _Outcomes:
    """The outcomes a send function (or ``on_contact``) can return.

    Example::

        from clikgate import outcome
        if response.status_code == 429:
            return outcome.retry("rate_limited", 120)
    """

    __slots__ = ()

    @staticmethod
    def accepted() -> SendOutcome:
        """The provider took the message."""
        return SendOutcome("accepted")

    @staticmethod
    def skipped(code: SkippedCode) -> SendOutcome:
        """This customer doesn't get the message. ``opted_out`` also records the opt-out."""
        return SendOutcome("skipped", code)

    @staticmethod
    def failed(code: FailedCode) -> SendOutcome:
        """It can't be sent, and another try won't help."""
        return SendOutcome("failed", code)

    @staticmethod
    def retry(code: RetryCode, retry_after_seconds: Optional[float] = None) -> SendOutcome:
        """Nothing was sent, for certain: Clikgate offers it again, after ``retry_after_seconds`` (30 to 21,600) when
        given."""
        return SendOutcome("retry", code, retry_after_seconds)


outcome = _Outcomes()


def as_outcome(value: Any) -> Optional[SendOutcome]:
    """The outcome a function returned: a :class:`SendOutcome`, or a mapping whose ``status`` is one of the four words.
    None for anything else (a provider's answer, for example)."""
    if isinstance(value, SendOutcome):
        status, code, after = value.status, value.code, value.retry_after_seconds
    elif isinstance(value, Mapping):
        status, code, after = value.get("status"), value.get("code"), value.get("retry_after_seconds")  # type: ignore[assignment]
    else:
        return None
    return SendOutcome(status, code, after) if isinstance(status, str) and status in CODES else None


def wire_outcome(value: SendOutcome) -> Optional[Dict[str, Any]]:
    """The wire form: only a known word and a code of its row pass. None when the code isn't one."""
    if not isinstance(value.status, str) or value.status not in CODES:
        return None
    if value.status == "accepted":
        return {"status": "accepted"}
    if not isinstance(value.code, str) or value.code not in CODES[value.status]:
        return None
    out: Dict[str, Any] = {"status": value.status, "code": value.code}
    after = value.retry_after_seconds
    if value.status == "retry" and isinstance(after, (int, float)) and not isinstance(after, bool) and not math.isnan(after):
        out["retry_after_seconds"] = math.ceil(min(_MAX_RETRY_AFTER, max(_MIN_RETRY_AFTER, after)))
    return out
