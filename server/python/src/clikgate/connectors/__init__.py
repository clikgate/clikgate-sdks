"""Ready-made send functions for ``clikgate.messages.on_send``: your server sends through your own account at a provider.
Clikgate never gets the credentials, the recipient or what the provider said. ``on_contact`` finds the address, number or
device tokens. They work with ``Clikgate`` and ``AsyncClikgate``.

Example::

    from clikgate import Clikgate, connectors

    clikgate = Clikgate()
    clikgate.messages.on_contact(lambda request: customers.email(request.customer_id))
    clikgate.messages.on_send("email", connectors.sendgrid(api_key=os.environ["SENDGRID_API_KEY"], from_email="hello@shop.example"))
    clikgate.messages.connect()

``fcm`` and ``apns`` are for push from your own server, when you don't want Clikgate to hold your push keys. They need
``pip install "clikgate[push]"``.
"""

from __future__ import annotations

from importlib.util import find_spec
from typing import TYPE_CHECKING, Any, Callable, Literal, Mapping, Optional, TypedDict, Union

from ._common import Seams
from ._email import EmailSender, make_brevo, make_sendgrid, make_ses
from ._http import http2_exchange, http_exchange
from ._push import InvalidToken, PushSender, make_apns, make_fcm, needs
from ._sms import SmsSender, make_africas_talking, make_infobip, make_termii, make_twilio
from ._smtp import make_smtp

if TYPE_CHECKING:
    from typing_extensions import Unpack

__all__ = [
    "EmailSender",
    "InvalidToken",
    "PushSender",
    "SmsSender",
    "africas_talking",
    "apns",
    "brevo",
    "fcm",
    "infobip",
    "sendgrid",
    "ses",
    "smtp",
    "termii",
    "twilio",
]


class _Timeout(TypedDict, total=False):
    #: The longest one call may take, in seconds: 10, at most 15.
    timeout: float


class _EmailRequired(TypedDict):
    #: The address your emails come from. Your provider must know it.
    from_email: str


class _Email(_EmailRequired, _Timeout, total=False):
    #: The name next to it, unless your team wrote one in the message.
    from_name: Optional[str]
    #: Where answers go.
    reply_to: Optional[str]


class _ApiKey(TypedDict):
    api_key: str


class SendGridOptions(_ApiKey, _Email, total=False):
    """Options of :func:`sendgrid`."""

    region: Literal["global", "eu"]


class BrevoOptions(_ApiKey, _Email):
    """Options of :func:`brevo`."""


class _SesRequired(TypedDict):
    region: str


class SesOptions(_SesRequired, _Email, total=False):
    """Options of :func:`ses`."""

    credentials: Union[Mapping[str, str], Callable[[], Mapping[str, str]], None]
    configuration_set: Optional[str]


class _SmtpRequired(TypedDict):
    host: str


class SmtpOptions(_SmtpRequired, _Email, total=False):
    """Options of :func:`smtp`."""

    port: Optional[int]
    security: Literal["starttls", "tls", "none"]
    username: Optional[str]
    password: Optional[str]


class _SmsAccount(_ApiKey, _Timeout):
    sender: str
    base_url: str


class TermiiOptions(_SmsAccount, total=False):
    """Options of :func:`termii`."""

    channel: Literal["generic", "dnd"]


class InfobipOptions(_SmsAccount):
    """Options of :func:`infobip`."""


class _AfricasTalkingRequired(_ApiKey):
    username: str


class AfricasTalkingOptions(_AfricasTalkingRequired, _Timeout, total=False):
    """Options of :func:`africas_talking`."""

    sender: Optional[str]


class _TwilioRequired(TypedDict):
    account_sid: str


class TwilioOptions(_TwilioRequired, _Timeout, total=False):
    """Options of :func:`twilio`."""

    auth_token: Optional[str]
    api_key: Optional[str]
    api_key_secret: Optional[str]
    sender: Optional[str]
    messaging_service_sid: Optional[str]


class _Push(_Timeout, total=False):
    on_invalid_token: Optional[Callable[[InvalidToken], Any]]


class _FcmRequired(TypedDict):
    service_account: Union[str, Mapping[str, Any]]


class FcmOptions(_FcmRequired, _Push):
    """Options of :func:`fcm`."""


class _ApnsRequired(TypedDict):
    key_id: str
    team_id: str
    p8: str
    topic: str


class ApnsOptions(_ApnsRequired, _Push, total=False):
    """Options of :func:`apns`."""

    environment: Literal["production", "sandbox"]


def sendgrid(**options: Unpack[SendGridOptions]) -> EmailSender:
    """Email through SendGrid: ``api_key``, ``from_email``; ``from_name``, ``reply_to``, ``region`` (``"eu"``), ``timeout``.
    A provider template of your team's is a dynamic template (``d-…``)."""
    return make_sendgrid(options, Seams(http_exchange()))


def brevo(**options: Unpack[BrevoOptions]) -> EmailSender:
    """Email through Brevo: ``api_key``, ``from_email``; ``from_name``, ``reply_to``, ``timeout``. A provider template of your
    team's is the template's number."""
    return make_brevo(options, Seams(http_exchange()))


def ses(**options: Unpack[SesOptions]) -> EmailSender:
    """Email through Amazon SES: ``region``, ``from_email``; ``from_name``, ``reply_to``, ``configuration_set``, ``timeout`` and
    ``credentials`` (``access_key_id``, ``secret_access_key``, ``session_token``, or a function that returns them; default: those of
    the place your server runs in). A provider template of your team's is the template's name."""
    return make_ses(options, Seams(http_exchange()))


def smtp(**options: Unpack[SmtpOptions]) -> EmailSender:
    """Email through any mail server: ``host``, ``from_email``; ``port``, ``security`` (``"starttls"``, ``"tls"`` or ``"none"``),
    ``username``, ``password``, ``from_name``, ``reply_to``, ``timeout``."""
    return make_smtp(options)


def termii(**options: Unpack[TermiiOptions]) -> SmsSender:
    """SMS through Termii: ``api_key``, ``sender``, ``base_url`` (from your Termii dashboard); ``channel`` (``"dnd"`` also reaches
    numbers on the do-not-disturb list), ``timeout``."""
    return make_termii(options, Seams(http_exchange()))


def infobip(**options: Unpack[InfobipOptions]) -> SmsSender:
    """SMS through Infobip: ``api_key``, ``sender``, ``base_url`` (your account's own); ``timeout``."""
    return make_infobip(options, Seams(http_exchange()))


def africas_talking(**options: Unpack[AfricasTalkingOptions]) -> SmsSender:
    """SMS through Africa's Talking: ``api_key``, ``username`` (``"sandbox"`` sends to the simulator); ``sender``, ``timeout``."""
    return make_africas_talking(options, Seams(http_exchange()))


def twilio(**options: Unpack[TwilioOptions]) -> SmsSender:
    """SMS through Twilio: ``account_sid``, ``auth_token`` (or ``api_key`` and ``api_key_secret``), ``sender`` or
    ``messaging_service_sid``; ``timeout``. A person who answered STOP is recorded as opted out."""
    return make_twilio(options, Seams(http_exchange()))


def fcm(**options: Unpack[FcmOptions]) -> PushSender:
    """Push through Firebase Cloud Messaging: ``service_account`` (Google's JSON file, its text or parsed); ``on_invalid_token``
    (called with an :class:`InvalidToken` to delete), ``timeout``."""
    return make_fcm(options, Seams(http_exchange()))


def apns(**options: Unpack[ApnsOptions]) -> PushSender:
    """Push straight to Apple: ``key_id``, ``team_id``, ``p8`` (the key file's text), ``topic`` (your app's bundle ID);
    ``environment`` (``"sandbox"``), ``on_invalid_token``, ``timeout``."""
    if find_spec("h2") is None:
        needs("h2")
    return make_apns(options, Seams(http2_exchange()))
