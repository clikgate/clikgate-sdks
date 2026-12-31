"""Reading a send request, and making the message a send function gets out of it."""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, NamedTuple, Optional, Tuple, Union

from clikgate.signing._core.request import is_unicode_json

from ._fill import Filler, Variable, is_style
from ._rich import read_rich
from ._types import CHANNELS, EmailContent, EmailMessage, Message, PushContent, PushMessage, SmsContent, SmsMessage

_PROTOCOL = 1
#: It goes into a path, a log and a provider's fields
_ID = re.compile("[A-Za-z0-9_-]{1,64}")
_TIME = re.compile(r"([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})(\.[0-9]+)?(?:Z|([+-])([0-9]{2}):([0-9]{2}))")
#: The content fields of each channel; True for one that must be a text.
_FIELDS: Dict[str, Dict[str, bool]] = {
    "email": {"subject": True, "from_name": False, "html": False, "text": False, "provider_template_id": False},
    "sms": {"text": True},
    "push": {"app_id": False, "title": True, "body": True, "image_url": False, "deep_link": False},
}


class SendRequest(NamedTuple):
    id: str
    channel: Any
    customer_id: str
    livemode: bool
    flow_id: Optional[str]
    step_id: Optional[str]
    purpose: Optional[str]
    expires_at: str
    expires: float
    style: str
    variables: List[Variable]
    content: Dict[str, Optional[str]]
    #: A push's ``rich`` as it was sent; None without one
    rich: Any = None

    def parts(self) -> Tuple[List[Optional[str]], Optional[str], Optional[str]]:
        """What the text rules look at: the texts, the HTML and the address a push opens."""
        c = self.content
        if self.channel == "email":
            return [c["subject"], c["from_name"], c["text"]], c["html"], None
        if self.channel == "sms":
            return [c["text"]], None, None
        return [c["title"], c["body"]], None, c["deep_link"]


def _seconds(value: Any) -> Optional[float]:
    """An RFC 3339 time in seconds since 1970, or None."""
    match = _TIME.fullmatch(value) if isinstance(value, str) else None
    if match is None:
        return None
    try:
        moment = datetime.strptime(match[1], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
        if match[3] is not None:
            offset = timedelta(hours=int(match[4]), minutes=int(match[5]))
            moment = moment - offset if match[3] == "+" else moment + offset
        return moment.timestamp() + float(match[2] or 0)
    except (ValueError, OverflowError):
        return None


def _text_or_none(value: Any) -> Optional[str]:
    return value if isinstance(value, str) else None


def request_id(value: Any) -> Optional[str]:
    """The ID of a request, however unreadable the rest is."""
    found = value.get("id") if isinstance(value, dict) else None
    return found if isinstance(found, str) and _ID.fullmatch(found) else None


def _variables(value: Any) -> Optional[List[Variable]]:
    if not isinstance(value, list):
        return None
    out: List[Variable] = []
    for item in value:
        if not isinstance(item, dict) or not isinstance(item.get("name"), str):
            return None
        source, kind, fallback, given = item.get("source"), item.get("kind"), item.get("fallback"), item.get("value")
        if source not in ("server", "clikgate") or kind not in ("text", "link") or not (fallback is None or isinstance(fallback, str)):
            return None
        usable = isinstance(given, str) or (isinstance(given, int) and not isinstance(given, bool))
        out.append(Variable(item["name"], source, kind, fallback, given if source == "clikgate" and usable else None))
    return out


def read_request(value: Any) -> Optional[SendRequest]:
    """Reads a request of this protocol; None when something it needs is missing or unknown."""
    found = request_id(value)
    if found is None or value.get("protocol") != _PROTOCOL or isinstance(value["protocol"], bool) or not is_unicode_json(value):
        return None
    channel, style, customer_id, livemode = (value.get(name) for name in ("channel", "variable_style", "customer_id", "livemode"))
    if not isinstance(channel, str) or channel not in CHANNELS or not is_style(style) or not isinstance(livemode, bool):
        return None
    expires, variables, part = _seconds(value.get("expires_at")), _variables(value.get("variables")), value.get(channel)
    if not isinstance(customer_id, str) or not customer_id or expires is None or variables is None or not isinstance(part, dict):
        return None
    content: Dict[str, Optional[str]] = {}
    for name, needed in _FIELDS[channel].items():
        given = part.get(name)
        if (given is None and needed) or not (given is None or isinstance(given, str)):
            return None
        content[name] = given
    return SendRequest(
        id=found,
        channel=channel,
        customer_id=customer_id,
        livemode=livemode,
        flow_id=_text_or_none(value.get("flow_id")),
        step_id=_text_or_none(value.get("step_id")),
        purpose=_text_or_none(value.get("purpose")),
        expires_at=value["expires_at"],
        expires=expires,
        style=style,
        variables=variables,
        content=content,
        rich=part.get("rich") if channel == "push" else None,
    )


def filled_content(request: SendRequest, filler: Filler) -> Union[EmailContent, SmsContent, PushContent]:
    """The channel's content with its variables filled; the filler notes what is missing."""
    c = request.content

    def text(name: str, format: str) -> str:
        return filler.fill(c[name] or "", format)

    def optional(name: str, format: str) -> Optional[str]:
        return None if c[name] is None else text(name, format)

    if request.channel == "sms":
        return SmsContent(text=text("text", "text"))
    if request.channel == "push":
        return PushContent(
            app_id=c["app_id"],
            title=text("title", "line"),
            body=text("body", "text"),
            image_url=c["image_url"],
            deep_link=c["deep_link"],
            rich=read_rich(request.rich, lambda template: filler.fill(template, "line")),
        )
    subject, from_name = text("subject", "line"), optional("from_name", "line")
    html, plain_text = optional("html", "html"), optional("text", "text")
    has_stop = any(item.name == "unsubscribe_url" and item.kind == "link" for item in request.variables)
    stop = filler.value("unsubscribe_url") if has_stop else ""
    return EmailContent(
        subject=subject,
        from_name=from_name,
        html=html,
        text=plain_text,
        provider_template_id=c["provider_template_id"],
        template_data=None if c["provider_template_id"] is None else filler.all(),
        headers={"List-Unsubscribe": f"<{stop}>"} if stop else {},
    )


def to_message(request: SendRequest, contact: Any, content: Union[EmailContent, SmsContent, PushContent]) -> Message:
    """What the send function gets."""
    base: Dict[str, Any] = {
        "id": request.id,
        "channel": request.channel,
        "customer_id": request.customer_id,
        "livemode": request.livemode,
        "flow_id": request.flow_id,
        "step_id": request.step_id,
        "purpose": request.purpose,
        "expires_at": request.expires_at,
        "contact": contact,
    }
    if isinstance(content, EmailContent):
        return EmailMessage(**base, email=content)
    if isinstance(content, SmsContent):
        return SmsMessage(**base, sms=content)
    return PushMessage(**base, push=content)
