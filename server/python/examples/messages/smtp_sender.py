"""Emails your own server sends over SMTP, with an unsubscribe page that tells Clikgate.

CLIKGATE_API_KEY=cg_test_… SMTP_HOST=mail.example SMTP_USER=… SMTP_PASSWORD=… LINK_SECRET=$(openssl rand -hex 32) \
    python smtp_sender.py

Keep one LINK_SECRET: with a new one, the links in the emails you already sent stop working.
"""

from __future__ import annotations

import contextlib
import hashlib
import hmac
import os
import signal
import smtplib
import ssl
import sys
from email.headerregistry import Address
from email.message import EmailMessage as Mail
from email.policy import SMTP
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, Optional
from urllib.parse import parse_qs, urlencode, urlsplit

import customers

from clikgate import Clikgate, ClikgateError, ContactRequest, EmailMessage, SendOutcome, ValuesRequest, outcome

# Whoever can guess it can stop the emails of any customer
LINK_SECRET = os.environ.get("LINK_SECRET", "")
if len(LINK_SECRET) < 32:
    sys.exit("Set LINK_SECRET to a random text of at least 32 characters.")

clikgate = Clikgate()
SITE = os.environ.get("SITE", "https://shop.example")


# The address where a person can stop these emails. Signed, so nobody can stop them for someone else
def seal(customer_id: str) -> str:
    return hmac.new(LINK_SECRET.encode(), customer_id.encode(), hashlib.sha256).hexdigest()


def stop_link(customer_id: str) -> str:
    return f"{SITE}/stop?{urlencode({'u': customer_id, 's': seal(customer_id)})}"


clikgate.messages.set_variables([{"name": "first_name", "description": "The customer's first name"}])


@clikgate.messages.on_values
def values(request: ValuesRequest) -> Dict[str, Any]:
    customer = customers.find(request.customer_id)
    return {"first_name": customer.first_name if customer else None, "unsubscribe_url": stop_link(request.customer_id)}


@clikgate.messages.on_contact
def contact(request: ContactRequest) -> Optional[str]:
    customer = customers.find(request.customer_id)
    return customer.email if customer else None


@clikgate.messages.on_send("email")
def send_email(message: EmailMessage) -> Optional[SendOutcome]:
    # Long header lines stay whole: a folded List-Unsubscribe is encoded, and mail programs can't read it
    mail = Mail(policy=SMTP.clone(max_line_length=998))
    mail["From"] = Address(message.email.from_name or "Shop", addr_spec="hello@shop.example")
    mail["To"] = message.contact
    mail["Subject"] = message.email.subject
    mail["Message-ID"] = f"<{message.id}@shop.example>"
    for name, value in message.email.headers.items():  # List-Unsubscribe
        mail[name] = value
    if message.email.text:
        mail.set_content(message.email.text)
    if message.email.html and message.email.text:
        mail.add_alternative(message.email.html, subtype="html")
    elif message.email.html:
        mail.set_content(message.email.html, subtype="html")

    try:
        # Without a context of your own, smtplib doesn't check whose certificate it gets
        smtp = smtplib.SMTP_SSL(os.environ["SMTP_HOST"], timeout=20, context=ssl.create_default_context())
    except (OSError, smtplib.SMTPException):
        return outcome.retry("provider_unavailable")  # nothing was sent: there is no connection
    try:
        smtp.login(os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"])
        smtp.send_message(mail)
    except smtplib.SMTPAuthenticationError:
        return outcome.failed("not_configured")
    except smtplib.SMTPRecipientsRefused as refused:
        return refusal(min(code for code, _text in refused.recipients.values()))
    except smtplib.SMTPResponseException as refused:
        return refusal(refused.smtp_code)
    finally:
        # Anything else is raised: the email may have been taken, so it is "failed" and never sent twice
        with contextlib.suppress(OSError, smtplib.SMTPException):
            smtp.quit()
    return None


def refusal(code: int) -> SendOutcome:
    """The mail server's own answer says that it didn't take the email."""
    return outcome.retry("provider_unavailable") if code < 500 else outcome.failed("provider_rejected")


class StopPage(BaseHTTPRequestHandler):
    """The unsubscribe page. A link in an email is also opened by scanners, so opening it changes nothing: the button does."""

    def customer_id(self) -> Optional[str]:
        url = urlsplit(self.path)
        query = parse_qs(url.query)
        customer_id, given = query.get("u", [""])[0], query.get("s", [""])[0]
        right = url.path == "/stop" and hmac.compare_digest(given.encode(), seal(customer_id).encode())
        return customer_id if right else None

    def answer(self, status: int, html: str) -> None:
        body = html.encode()
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.customer_id() is None:
            return self.answer(404, "Not found")
        return self.answer(200, '<form method="post"><button>Stop these emails</button></form>')

    def do_POST(self) -> None:
        customer_id = self.customer_id()
        if customer_id is None:
            return self.answer(404, "Not found")
        try:
            clikgate.messages.opt_out(customer_id, "email")
        except ClikgateError:
            return self.answer(503, "Please try again in a minute.")
        return self.answer(200, "You will get no more of these emails.")


if __name__ == "__main__":
    clikgate.messages.connect()
    # Told to end, Python exits normally, and the messages in hand are sent and answered first
    signal.signal(signal.SIGTERM, lambda *_args: sys.exit(0))
    ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("PORT", "3000"))), StopPage).serve_forever()
