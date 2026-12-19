"""Messages through ready-made connectors: email with SendGrid, SMS with Termii. No send function of your own to write.

CLIKGATE_API_KEY=cg_test_… SENDGRID_API_KEY=… TERMII_API_KEY=… TERMII_BASE_URL=… python with_connectors.py

Push can go through your server too, with pip install "clikgate[push]" and FIREBASE_SERVICE_ACCOUNT="$(cat service-account.json)":
for when you don't want Clikgate to hold your push keys. Otherwise upload them to Clikgate, and it sends your push messages itself.

The API key needs the scope messages:send. The provider keys stay on this server: Clikgate never gets them.
"""

from __future__ import annotations

import os
import signal
import sys
from typing import Any, Dict, List, Union

import customers

from clikgate import Clikgate, ContactRequest, ValuesRequest, connectors

clikgate = Clikgate()
clikgate.messages.set_variables([{"name": "first_name", "description": "The customer's first name"}])


@clikgate.messages.on_values
def values(request: ValuesRequest) -> Dict[str, Any]:
    customer = customers.find(request.customer_id)
    return {"first_name": customer.first_name} if customer else {}


@clikgate.messages.on_contact
def contact(request: ContactRequest) -> Union[str, List[str], None]:
    """An email address, a phone number with its country code, or the tokens of the customer's devices. None: the message is
    skipped."""
    customer = customers.find(request.customer_id)
    if customer is None:
        return None
    if request.channel == "push":
        return customer.device_tokens
    return customer.email if request.channel == "email" else customer.phone


def forget(gone: connectors.InvalidToken) -> None:
    """The app was removed from that device: don't try it again."""
    customers.forget_device(gone.customer_id, gone.token)


# Wrong options raise here, when your server starts, and not with the first message
email = connectors.sendgrid(api_key=os.environ["SENDGRID_API_KEY"], from_email="hello@shop.example", from_name="Shop")
sms = connectors.termii(api_key=os.environ["TERMII_API_KEY"], sender="Shop", base_url=os.environ["TERMII_BASE_URL"])
clikgate.messages.on_send("email", email)
clikgate.messages.on_send("sms", sms)
if "FIREBASE_SERVICE_ACCOUNT" in os.environ:
    push = connectors.fcm(service_account=os.environ["FIREBASE_SERVICE_ACCOUNT"], on_invalid_token=forget)
    clikgate.messages.on_send("push", push)

# A marketing email also needs an unsubscribe_url from on_values: smtp_sender.py has one, with its page

if __name__ == "__main__":
    # In a web application, call this where the application starts
    clikgate.messages.connect()
    # Told to end, Python exits normally, and the messages in hand are sent and answered first
    signal.signal(signal.SIGTERM, lambda *_args: sys.exit(0))
    signal.pause()
