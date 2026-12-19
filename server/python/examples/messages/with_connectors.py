"""Messages through ready-made connectors: SMS with Termii, push with Firebase. No send function of your own to write.

pip install "clikgate[push]"
CLIKGATE_API_KEY=cg_test_… TERMII_API_KEY=… TERMII_BASE_URL=… \\
  FIREBASE_SERVICE_ACCOUNT="$(cat service-account.json)" python with_connectors.py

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
    """A phone number with its country code, or the tokens of the customer's devices. None: the message is skipped."""
    customer = customers.find(request.customer_id)
    if customer is None:
        return None
    return customer.device_tokens if request.channel == "push" else customer.phone


def forget(gone: connectors.InvalidToken) -> None:
    """The app was removed from that device: don't try it again."""
    customers.forget_device(gone.customer_id, gone.token)


# Wrong options raise here, when your server starts, and not with the first message
sms = connectors.termii(api_key=os.environ["TERMII_API_KEY"], sender="Shop", base_url=os.environ["TERMII_BASE_URL"])
push = connectors.fcm(service_account=os.environ["FIREBASE_SERVICE_ACCOUNT"], on_invalid_token=forget)
clikgate.messages.on_send("sms", sms)
clikgate.messages.on_send("push", push)

# Email works the same: connectors.sendgrid(api_key=…, from_email=…), with an unsubscribe_url from on_values (smtp_sender.py)

if __name__ == "__main__":
    # In a web application, call this where the application starts
    clikgate.messages.connect()
    # Told to end, Python exits normally, and the messages in hand are sent and answered first
    signal.signal(signal.SIGTERM, lambda *_args: sys.exit(0))
    signal.pause()
