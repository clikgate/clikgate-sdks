"""SMS through Termii, Infobip, Africa's Talking and Twilio."""

from __future__ import annotations

import base64
import re
from typing import Any, Callable, Dict, Mapping
from urllib.parse import urlencode

from clikgate._messages._outcomes import SendOutcome, outcome
from clikgate._messages._types import SmsMessage

from ._common import (
    Options,
    Result,
    Seams,
    as_json,
    at,
    body_of,
    by_status,
    call,
    phone_digits,
    result,
    retry_after,
    taken,
    told,
    unreadable,
)
from ._http import Answer, Ask

SmsSender = Callable[[SmsMessage], SendOutcome]
_JSON = {"content-type": "application/json", "accept": "application/json"}
_FORM = {"content-type": "application/x-www-form-urlencoded", "accept": "application/json"}


def _connector(name: str, seams: Seams, ask: Callable[[str, SmsMessage], Ask], read: Callable[[Answer], Result]) -> SmsSender:
    def send(message: SmsMessage) -> SendOutcome:
        if not isinstance(message.contact, str):
            return told(name, result(outcome.failed("not_configured"), "contact_missing"))
        digits = phone_digits(message.contact)
        if digits is None:
            return told(name, result(outcome.skipped("no_contact"), "contact_unusable"))
        return told(name, call(seams.exchange, ask(digits, message), read))

    send.__name__ = send.__qualname__ = name
    return send


def _form(fields: Mapping[str, str]) -> bytes:
    return urlencode(fields).encode("ascii")


_GSM = frozenset(
    "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
    "\f^{}\\[~]|€"
)


def make_termii(given: Mapping[str, Any], seams: Seams) -> SmsSender:
    options = Options("termii", given)
    api_key, sender = options.text("api_key"), options.text("sender")
    url = f"{options.base_url('base_url')}/api/sms/send"
    channel = options.one_of("channel", "generic", "dnd")
    timeout = options.timeout()
    options.done()

    def ask(digits: str, message: SmsMessage) -> Ask:
        text = message.sms.text
        kind = "plain" if _GSM.issuperset(text) else "unicode"
        body = {"api_key": api_key, "to": digits, "from": sender, "sms": text, "type": kind, "channel": channel}
        return Ask(url, _JSON, as_json(body), timeout)

    def read(answer: Answer) -> Result:
        body = body_of(answer)
        code, message_id = at(body, "code"), at(body, "message_id")
        if not taken(answer):
            return by_status(answer, code)
        if (isinstance(message_id, str) and message_id) or code == "ok":
            return result(outcome.accepted(), answer.status)
        return unreadable()

    return _connector("termii", seams, ask, read)


_INFOBIP_ACCOUNT = (6, 11, 12, 13, 17, 18, 19)


def make_infobip(given: Mapping[str, Any], seams: Seams) -> SmsSender:
    options = Options("infobip", given)
    headers = {**_JSON, "authorization": f"App {options.text('api_key')}"}
    sender = options.text("sender")
    url = f"{options.base_url('base_url')}/sms/3/messages"
    timeout = options.timeout()
    options.done()

    def ask(digits: str, message: SmsMessage) -> Ask:
        one = {"sender": sender, "destinations": [{"to": digits, "messageId": message.id}], "content": {"text": message.sms.text}}
        return Ask(url, headers, as_json({"messages": [one]}), timeout)

    def read(answer: Answer) -> Result:
        body = body_of(answer)
        if not taken(answer):
            return by_status(answer, at(body, "errorCode") or at(body, "requestError", "serviceException", "messageId"))
        status = at(body, "messages", 0, "status")
        group, code = at(status, "groupId"), at(status, "id")
        if type(group) is not int or type(code) is not int:
            return unreadable()
        if code == 23:  # it has this message already
            return result(outcome.accepted(), answer.status)
        if code == 21:
            return result(outcome.retry("provider_unavailable"), answer.status, code)
        if code in _INFOBIP_ACCOUNT:
            return result(outcome.failed("not_configured"), answer.status, code)
        return result(outcome.accepted() if group in (1, 3) else outcome.failed("provider_rejected"), answer.status, code)

    return _connector("infobip", seams, ask, read)


def make_africas_talking(given: Mapping[str, Any], seams: Seams) -> SmsSender:
    options = Options("africas_talking", given)
    headers = {**_FORM, "apikey": options.text("api_key")}
    username = options.text("username")
    sender = options.optional("sender")
    timeout = options.timeout()
    options.done()
    url = f"https://api.{'sandbox.' if username == 'sandbox' else ''}africastalking.com/version1/messaging"

    def ask(digits: str, message: SmsMessage) -> Ask:
        fields: Dict[str, str] = {"username": username, "to": f"+{digits}", "message": message.sms.text, "bulkSMSMode": "1"}
        if sender is not None:
            fields["from"] = sender
        return Ask(url, headers, _form(fields), timeout)

    def read(answer: Answer) -> Result:
        if not taken(answer):
            return by_status(answer)
        data = at(body_of(answer), "SMSMessageData")
        code = at(data, "Recipients", 0, "statusCode")
        if type(code) is not int:
            said = at(data, "Message")
            if not isinstance(said, str) or at(data, "Recipients") != []:
                return unreadable()
            return result(
                outcome.failed("not_configured" if said == "InvalidSenderId" else "provider_rejected"), answer.status, "no_recipient"
            )
        if 100 <= code <= 102:
            return result(outcome.accepted(), answer.status)
        if code in (402, 405):
            return result(outcome.failed("not_configured"), answer.status, code)
        return result(outcome.failed("internal" if code in (500, 501) else "provider_rejected"), answer.status, code)

    return _connector("africas_talking", seams, ask, read)


_TWILIO_ACCOUNT = (21212, 21408, 21603, 21606, 21608, 21659, 21703, 21705)
_SID = re.compile("[A-Za-z0-9]{1,64}")


def make_twilio(given: Mapping[str, Any], seams: Seams) -> SmsSender:
    options = Options("twilio", given)
    account_sid = options.text("account_sid", _SID)
    auth_token = options.optional("auth_token")
    api_key, api_key_secret = options.optional("api_key"), options.optional("api_key_secret")
    sender, service = options.optional("sender"), options.optional("messaging_service_sid", _SID)
    timeout = options.timeout()
    options.done()
    if auth_token is not None and (api_key is not None or api_key_secret is not None):
        options.refuse("auth_token", "give auth_token, or api_key and api_key_secret, not both.")
    if api_key is not None and api_key_secret is None:
        options.refuse("api_key_secret", "api_key_secret is missing.")
    if api_key is None and api_key_secret is not None:
        options.refuse("api_key", "api_key is missing.")
    if auth_token is None and api_key is None:
        options.refuse("auth_token", "give auth_token, or api_key and api_key_secret.")
    if sender is not None and service is not None:
        options.refuse("messaging_service_sid", "give sender or messaging_service_sid, not both.")
    if sender is None and service is None:
        options.refuse("sender", "give sender or messaging_service_sid.")
    pair = f"{account_sid}:{auth_token}" if auth_token is not None else f"{api_key}:{api_key_secret}"
    headers = {**_FORM, "authorization": f"Basic {base64.b64encode(pair.encode('utf-8')).decode('ascii')}"}
    origin = {"MessagingServiceSid": service} if service is not None else {"From": str(sender)}
    url = f"https://api.twilio.com/2010-04-01/Accounts/{account_sid}/Messages.json"

    def ask(digits: str, message: SmsMessage) -> Ask:
        return Ask(url, headers, _form({"To": f"+{digits}", **origin, "Body": message.sms.text}), timeout)

    def read(answer: Answer) -> Result:
        if taken(answer):
            return by_status(answer)
        code = at(body_of(answer), "code")
        if code == 21610:
            return result(outcome.skipped("opted_out"), answer.status, code)
        if code in (20429, 21611):
            return result(outcome.retry("rate_limited", retry_after(answer)), answer.status, code)
        if code in _TWILIO_ACCOUNT:
            return result(outcome.failed("not_configured"), answer.status, code)
        return by_status(answer, code)

    return _connector("twilio", seams, ask, read)
