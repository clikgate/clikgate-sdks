"""What a connector adds to its outcome for this server's own log: ``twilio: 400 21610``. It isn't in the outcome's printed
form, and never goes to Clikgate."""

from __future__ import annotations

import re
from typing import Any, Optional

from ._outcomes import SendOutcome

_ALLOWED = re.compile(r"[a-z_]{1,20}: [A-Za-z0-9_. -]{1,100}")
_NAME = "_clikgate_note"


def with_note(outcome: SendOutcome, note: str) -> SendOutcome:
    if _ALLOWED.fullmatch(note):
        object.__setattr__(outcome, _NAME, note)
    return outcome


def note_of(value: Any) -> Optional[str]:
    note = getattr(value, _NAME, None) if isinstance(value, SendOutcome) else None
    return note if isinstance(note, str) and _ALLOWED.fullmatch(note) else None
