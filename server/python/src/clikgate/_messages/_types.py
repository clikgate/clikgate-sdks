"""What ``clikgate.messages`` takes and gives."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Literal, Mapping, Optional, TypedDict, Union

from clikgate._installations import TimeLike

#: Where a message goes.
MessageChannel = Literal["email", "sms", "push"]
#: How a variable is written in the content your server gets.
VariableStyle = Literal["{{ }}", "{ }", "*| |*", "% %"]
#: ``html`` escapes the values; ``text`` and ``line`` (one line: a subject, a name) don't.
FillFormat = Literal["html", "text", "line"]
#: A value of a variable: a text or a whole number. Anything else counts as missing.
MessageValue = Union[str, int, None]

CHANNELS = ("email", "sms", "push")


class _MessageVariableBase(TypedDict):
    name: str


class MessageVariable(_MessageVariableBase, total=False):
    """A variable your server fills: its name and what it is. Never a value."""

    description: Optional[str]


class FillVariable(_MessageVariableBase, total=False):
    """A variable of ``fill()``. ``source``: ``server`` (default; the value comes from ``values``) or ``clikgate`` (from
    ``value``). ``kind``: ``text`` (default) or ``link``. ``fallback``: used when the value is missing; None (default)
    means the content can't be filled without one."""

    source: Literal["server", "clikgate"]
    kind: Literal["text", "link"]
    fallback: Optional[str]
    value: MessageValue


class MessagesOptions(TypedDict, total=False):
    """The ``messages`` option of the client."""

    #: How variables are written in the content your server gets. Default ``{{ }}``.
    variable_style: VariableStyle
    #: How long ``on_values`` may take, in seconds (default 2, at most 30).
    values_timeout: float
    #: How long a send function may take, in seconds (default 60, at most 600).
    send_timeout: float
    #: How many requests are handled at the same time on the connection, 1 to 20 (default 5).
    concurrency: int


class _OptOutItemBase(TypedDict):
    customer_id: str
    channel: MessageChannel


class OptOutItem(_OptOutItemBase, total=False):
    """One opt-out (``opted_out: False``: an opt-in) of ``report_opt_outs``. ``at``: when the person chose."""

    opted_out: bool
    at: Optional[TimeLike]


class _DeliveryReportBase(TypedDict):
    id: str
    status: str


class DeliveryReport(_DeliveryReportBase, total=False):
    """Delivery news: the message's ``id`` (``srq_…``) and ``sent``, ``delivered``, ``opened``, ``clicked``, ``bounced``,
    ``failed`` or ``unsubscribed``."""

    at: Optional[TimeLike]


class ReportRejection(TypedDict):
    index: int
    code: str


class ReportResult(TypedDict):
    """What Clikgate took of a list, and what it refused, by position."""

    accepted: int
    rejected: List[ReportRejection]


class OptOutStatus(TypedDict):
    """The opt-outs of one customer: True where the person opted out."""

    object: Literal["message_opt_out_status"]
    email: bool
    sms: bool
    push: bool


class SendServer(TypedDict):
    """The answer of ``declare()``."""

    object: Literal["send_server"]
    variable_style: str
    variables: Dict[str, Any]


class SendRequestState(TypedDict):
    """The answer of ``result()``."""

    id: str
    status: str


class StartedRequest(SendRequestState):
    """The answer of ``start()``. ``attempt_id`` is the attempt that has the message: give it to ``result()``."""

    attempt_id: str


@dataclass(frozen=True)
class ValuesRequest:
    """What ``on_values`` gets: whose values, and which names the message uses."""

    customer_id: str = field(repr=False)
    needed: List[str]
    channel: MessageChannel


@dataclass(frozen=True)
class ContactRequest:
    """What ``on_contact`` gets."""

    customer_id: str = field(repr=False)
    channel: MessageChannel


# The printed form of a message and of its parts shows no content, no contact and no customer ID: a message stands in
# tracebacks and error reports


@dataclass(frozen=True)
class EmailContent:
    """The filled content of an email."""

    subject: str = field(repr=False)
    #: The sender's name your team wrote; the address is your own.
    from_name: Optional[str] = field(repr=False)
    #: The filled HTML, its values escaped.
    html: Optional[str] = field(repr=False)
    text: Optional[str] = field(repr=False)
    #: The ID of a template at your provider, instead of ``html``.
    provider_template_id: Optional[str] = field(repr=False)
    #: With a ``provider_template_id``: every variable by name, for the template. Else None.
    template_data: Optional[Mapping[str, str]] = field(repr=False)
    #: Headers to set on the email: ``List-Unsubscribe``, when the message has an unsubscribe link.
    headers: Mapping[str, str] = field(repr=False)


@dataclass(frozen=True)
class SmsContent:
    text: str = field(repr=False)


@dataclass(frozen=True)
class RichPush:
    """The rich push design of a push, for the app's rich push add-on to draw. Its ``values`` are the person's own: don't
    log them. ``clikgate.rich_push_data(message)`` gives what the push carries for it."""

    #: The design's ID (``iam_…``).
    design_id: str = field(repr=False)
    #: The design's version, 1 or more.
    version: int = field(repr=False)
    #: The A/B version this person gets (``a`` to ``e``), None without an A/B test.
    variant: Optional[str] = field(repr=False)
    #: The push's identity for a later clean-up (``pug_…``): the notification tag and the APNs collapse ID.
    group: str = field(repr=False)
    #: ``big_image``, ``countdown``, ``progress`` or ``carousel``.
    template: str = field(repr=False)
    #: True when every Android device of the person can draw it: then Android gets a data message.
    android_data: bool = field(repr=False)
    #: The values the design shows, filled and shaped: ``ends_at`` and ``progress`` are int, the others str.
    values: Mapping[str, Union[int, str]] = field(repr=False)
    #: When the phone no longer shows the design, in Unix seconds; None without one.
    expires_at: Optional[int] = field(repr=False)


@dataclass(frozen=True)
class PushContent:
    app_id: Optional[str] = field(repr=False)
    title: str = field(repr=False)
    body: str = field(repr=False)
    image_url: Optional[str] = field(repr=False)
    deep_link: Optional[str] = field(repr=False)
    #: The rich push design, for the app's rich push add-on; None for a plain push. ``title`` and ``body`` stay the
    #: plain push.
    rich: Optional[RichPush] = field(default=None, repr=False)


@dataclass(frozen=True)
class MessageBase:
    """What every message has. Printed, it shows its ``id`` and ``channel`` only."""

    #: The request's ID (``srq_…``). It never changes for one message: give it to a provider that takes an idempotency key.
    id: str
    channel: MessageChannel
    customer_id: str = field(repr=False)
    #: False for a Test request.
    livemode: bool = field(repr=False)
    flow_id: Optional[str] = field(repr=False)
    step_id: Optional[str] = field(repr=False)
    #: ``marketing`` or ``service``.
    purpose: Optional[str] = field(repr=False)
    expires_at: str = field(repr=False)
    #: What ``on_contact`` returned; None without one.
    contact: Any = field(repr=False)


@dataclass(frozen=True)
class EmailMessage(MessageBase):
    email: EmailContent = field(repr=False)


@dataclass(frozen=True)
class SmsMessage(MessageBase):
    sms: SmsContent = field(repr=False)


@dataclass(frozen=True)
class PushMessage(MessageBase):
    push: PushContent = field(repr=False)


#: What a send function gets.
Message = Union[EmailMessage, SmsMessage, PushMessage]
