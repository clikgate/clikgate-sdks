"""Email through SendGrid, Brevo and Amazon SES."""

from __future__ import annotations

import json
import os
import re
from typing import Any, Callable, Dict, List, Mapping, NamedTuple, Optional, Union

import httpx

from clikgate._messages._outcomes import SendOutcome, outcome
from clikgate._messages._types import EmailMessage
from clikgate.signing._core.http import httpx_fetch
from clikgate.signing._core.vault.aws import aws_credentials, sign_aws_request
from clikgate.signing._core.vault.shared import VaultSeams

from ._common import Options, Result, Seams, as_json, at, body_of, by_status, call, email_address, result, retry_after, told, uuid_of
from ._http import Answer, Ask
from ._mime import mailbox

EmailSender = Callable[[EmailMessage], SendOutcome]
_JSON = {"content-type": "application/json", "accept": "application/json"}


class Sender(NamedTuple):
    email: str
    name: Optional[str]
    reply_to: Optional[str]


def read_sender(options: Options) -> Sender:
    def address(name: str, given: Optional[str]) -> Optional[str]:
        found = None if given is None else email_address(given)
        if given is not None and found is None:
            options.refuse(name, f"{name} must be one email address, without a name.")
        return found

    email = address("from_email", options.text("from_email"))
    return Sender(str(email), options.optional("from_name"), address("reply_to", options.optional("reply_to")))


class Letter(NamedTuple):
    id: str
    to: str
    from_name: Optional[str]
    subject: str
    text: Optional[str]
    html: Optional[str]
    template: Optional[str]
    data: Dict[str, str]
    headers: Dict[str, str]


def letter_of(message: EmailMessage, sender: Sender) -> Union[Letter, Result]:
    """What is to be sent and to whom, or why it can't be."""
    if not isinstance(message.contact, str):
        return result(outcome.failed("not_configured"), "contact_missing")
    to = email_address(message.contact)
    if to is None:
        return result(outcome.skipped("no_contact"), "contact_unusable")
    email = message.email
    if not email.text and not email.html and email.provider_template_id is None:
        return result(outcome.failed("not_configured"), "content_empty")
    return Letter(
        message.id,
        to,
        email.from_name if email.from_name is not None else sender.name,
        email.subject,
        email.text or None,
        email.html or None,
        email.provider_template_id,
        dict(email.template_data or {}),
        dict(email.headers),
    )


def _connector(
    name: str, sender: Sender, seams: Seams, ask: Callable[[Letter], Union[Ask, Result]], read: Callable[[Answer], Result]
) -> EmailSender:
    def send(message: EmailMessage) -> SendOutcome:
        letter = letter_of(message, sender)
        if isinstance(letter, Result):
            return told(name, letter)
        request = ask(letter)
        return told(name, request if isinstance(request, Result) else call(seams.exchange, request, read))

    send.__name__ = send.__qualname__ = name
    return send


def _named(email: str, name: Optional[str]) -> Dict[str, str]:
    return {"email": email, "name": name} if name else {"email": email}


def make_sendgrid(given: Mapping[str, Any], seams: Seams) -> EmailSender:
    options = Options("sendgrid", given)
    headers = {**_JSON, "authorization": f"Bearer {options.text('api_key')}"}
    sender = read_sender(options)
    host = "api.eu.sendgrid.com" if options.one_of("region", "global", "eu") == "eu" else "api.sendgrid.com"
    timeout = options.timeout()
    options.done()

    def ask(letter: Letter) -> Ask:
        person: Dict[str, Any] = {"to": [{"email": letter.to}], "custom_args": {"clikgate_message_id": letter.id}}
        body: Dict[str, Any] = {"personalizations": [person], "from": _named(sender.email, letter.from_name), "subject": letter.subject}
        if sender.reply_to is not None:
            body["reply_to"] = {"email": sender.reply_to}
        if letter.template is None:
            parts = (("text/plain", letter.text), ("text/html", letter.html))
            body["content"] = [{"type": kind, "value": value} for kind, value in parts if value is not None]
        else:
            person["dynamic_template_data"] = letter.data
            body["template_id"] = letter.template
        if letter.headers:
            body["headers"] = letter.headers
        return Ask(f"https://{host}/v3/mail/send", headers, as_json(body), timeout)

    return _connector("sendgrid", sender, seams, ask, by_status)


def _no_tags(text: str) -> str:
    """Brevo reads its template language in every content, also without a template: "{{", "{%" and "{#" lose their meaning
    with a space."""
    return re.sub(r"\{(?=[{%#])", "{ ", text)


def make_brevo(given: Mapping[str, Any], seams: Seams) -> EmailSender:
    options = Options("brevo", given)
    headers = {**_JSON, "api-key": options.text("api_key")}
    sender = read_sender(options)
    timeout = options.timeout()
    options.done()

    def ask(letter: Letter) -> Union[Ask, Result]:
        body: Dict[str, Any] = {
            "sender": _named(sender.email, _no_tags(letter.from_name or "")),
            "to": [{"email": letter.to}],
            "subject": _no_tags(letter.subject),
        }
        if sender.reply_to is not None:
            body["replyTo"] = {"email": sender.reply_to}
        if letter.template is not None:
            # Brevo numbers its templates
            if not re.fullmatch("[1-9][0-9]{0,14}", letter.template):
                return result(outcome.failed("not_configured"), "template")
            body["templateId"] = int(letter.template)
            if letter.data:
                body["params"] = letter.data
        else:
            texts = (("textContent", letter.text), ("htmlContent", letter.html))
            body.update({name: _no_tags(value) for name, value in texts if value is not None})
        body["headers"] = {**letter.headers, "idempotencyKey": uuid_of(letter.id), "X-Mailin-custom": letter.id}
        return Ask("https://api.brevo.com/v3/smtp/email", headers, as_json(body), timeout)

    def read(answer: Answer) -> Result:
        code = at(body_of(answer), "code")
        if answer.status == 400 and code == "duplicate_parameter":
            return result(outcome.accepted(), 400)  # it has an email with this key already: this one
        return by_status(answer, code)

    return _connector("brevo", sender, seams, ask, read)


_SES_LIMITED = ("Throttling", "TooManyRequests")
_SES_ACCOUNT = ("AccountSuspended", "SendingPaused", "MailFromDomainNotVerified", "LimitExceeded")


def _credentials_of(value: Any) -> Optional[Dict[str, str]]:
    given: Mapping[str, Any] = value if isinstance(value, Mapping) else {}
    key, secret, session = given.get("access_key_id"), given.get("secret_access_key"), given.get("session_token")
    if not isinstance(key, str) or not key or not isinstance(secret, str) or not secret:
        return None
    return {"accessKeyId": key, "secretAccessKey": secret, **({"sessionToken": session} if isinstance(session, str) and session else {})}


def _platform_credentials(region: str, seams: Seams) -> Callable[[], Optional[Dict[str, str]]]:
    """As the key vaults of message signing find them: the environment, then what the platform gives."""

    def fetch(*args: Any, **kwargs: Any) -> Any:
        with httpx.Client(trust_env=False) as client:
            return httpx_fetch(client)(*args, **kwargs)

    def read_file(path: str) -> str:
        with open(path, encoding="utf-8") as file:
            return file.read()

    return aws_credentials(VaultSeams(fetch, os.environ, lambda: int(seams.now() * 1000), read_file), region)


def make_ses(given: Mapping[str, Any], seams: Seams) -> EmailSender:
    options = Options("ses", given)
    region = options.text("region", re.compile("[a-z]{2}(?:-[a-z]+)+-[0-9]{1,2}"))
    sender = read_sender(options)
    configuration_set = options.optional("configuration_set", re.compile("[A-Za-z0-9_-]{1,64}"))
    credentials = options.raw("credentials")
    timeout = options.timeout()
    options.done()
    find: Callable[[], Optional[Dict[str, str]]]
    if credentials is None:
        find = _platform_credentials(region, seams)
    elif callable(credentials):
        find = lambda: _credentials_of(credentials())  # noqa: E731
    else:
        kept = _credentials_of(credentials)
        if kept is None:
            options.refuse("credentials", "credentials need access_key_id and secret_access_key.")
        find = lambda: kept  # noqa: E731
    url = f"https://email.{region}.amazonaws.com{'.cn' if region.startswith('cn-') else ''}/v2/email/outbound-emails"

    def utf8(text: str) -> Dict[str, str]:
        return {"Data": text, "Charset": "UTF-8"}

    def ask(letter: Letter) -> Union[Ask, Result]:
        try:
            found = find()
        except Exception:
            return result(outcome.retry("provider_unavailable"), "credentials")
        if found is None:
            return result(outcome.failed("not_configured"), "credentials")
        content: Dict[str, Any]
        if letter.template is None:
            parts = (("Text", letter.text), ("Html", letter.html))
            content = {"Subject": utf8(letter.subject), "Body": {name: utf8(value) for name, value in parts if value is not None}}
        else:
            content = {"TemplateName": letter.template, "TemplateData": json.dumps(letter.data)}
        if letter.headers:
            headers: List[Dict[str, str]] = [{"Name": name, "Value": value} for name, value in letter.headers.items()]
            content["Headers"] = headers
        body: Dict[str, Any] = {
            "FromEmailAddress": mailbox(letter.from_name, sender.email),
            "Destination": {"ToAddresses": [letter.to]},
            "Content": {"Simple" if letter.template is None else "Template": content},
            "EmailTags": [{"Name": "clikgate_message_id", "Value": letter.id}],
        }
        if sender.reply_to is not None:
            body["ReplyToAddresses"] = [sender.reply_to]
        if configuration_set is not None:
            body["ConfigurationSetName"] = configuration_set
        data = as_json(body)
        signed = sign_aws_request(
            "POST", url, {"content-type": "application/json"}, data.decode("ascii"), region, "ses", found, int(seams.now() * 1000)
        )
        return Ask(url, signed, data, timeout)

    def read(answer: Answer) -> Result:
        kind = answer.headers.get("x-amzn-errortype") or at(body_of(answer), "__type")
        name = re.sub("Exception$", "", kind.rsplit("#", 1)[-1].split(":", 1)[0]) if isinstance(kind, str) else None
        if answer.status >= 400 and name in _SES_LIMITED:
            return result(outcome.retry("rate_limited", retry_after(answer)), answer.status, name)
        if answer.status >= 400 and name in _SES_ACCOUNT:
            return result(outcome.failed("not_configured"), answer.status, name)
        return by_status(answer, name)

    return _connector("ses", sender, seams, ask, read)
