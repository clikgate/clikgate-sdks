"""Messages your own server sends: ``clikgate.messages`` (SPEC section 40)."""

from __future__ import annotations

from ._outcomes import FailedCode, RetryCode, SendOutcome, SkippedCode, outcome
from ._resource import AsyncMessages, Messages
from ._route import AsyncMessagesHandler, MessagesHandler, RouteAnswer
from ._types import (
    ContactRequest,
    DeliveryReport,
    EmailContent,
    EmailMessage,
    FillFormat,
    FillVariable,
    MessageChannel,
    MessagesOptions,
    MessageVariable,
    OptOutItem,
    OptOutStatus,
    PushContent,
    PushMessage,
    ReportResult,
    SendRequestState,
    SendServer,
    SmsContent,
    SmsMessage,
    StartedRequest,
    ValuesRequest,
    VariableStyle,
)

__all__ = [
    "AsyncMessages",
    "AsyncMessagesHandler",
    "ContactRequest",
    "DeliveryReport",
    "EmailContent",
    "EmailMessage",
    "FailedCode",
    "FillFormat",
    "FillVariable",
    "MessageChannel",
    "MessageVariable",
    "Messages",
    "MessagesHandler",
    "MessagesOptions",
    "OptOutItem",
    "OptOutStatus",
    "PushContent",
    "PushMessage",
    "ReportResult",
    "RetryCode",
    "RouteAnswer",
    "SendOutcome",
    "SendRequestState",
    "StartedRequest",
    "SendServer",
    "SkippedCode",
    "SmsContent",
    "SmsMessage",
    "ValuesRequest",
    "VariableStyle",
    "outcome",
]
