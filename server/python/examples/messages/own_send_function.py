"""Messages your own server sends, through any provider: here an SMS gateway with a small JSON API.

CLIKGATE_API_KEY=cg_test_… SMS_URL=https://sms.example/send SMS_KEY=… python own_send_function.py

The API key needs the scope messages:send. With a test key only Test messages come in.
"""

from __future__ import annotations

import os
import signal
import sys
from typing import Any, Dict, Optional

import customers
import httpx

from clikgate import Clikgate, ContactRequest, SendOutcome, SmsMessage, ValuesRequest, outcome

clikgate = Clikgate()
gateway = httpx.Client(timeout=15, headers={"Authorization": f"Bearer {os.environ.get('SMS_KEY', '')}"})

# 1. The variables your team can use in messages: names only, never a value
clikgate.messages.set_variables([{"name": "first_name", "description": "The customer's first name"}])


# 2. Their values, read here and filled in here (at most 2 seconds)
@clikgate.messages.on_values
def values(request: ValuesRequest) -> Dict[str, Any]:
    customer = customers.find(request.customer_id)
    return {"first_name": customer.first_name} if customer else {}


# 3. Where the message goes. None: the customer has no phone number, and the message is skipped
@clikgate.messages.on_contact
def contact(request: ContactRequest) -> Optional[str]:
    customer = customers.find(request.customer_id)
    return customer.phone if customer else None


# 4. Your own send function: returning None means the provider took it
@clikgate.messages.on_send("sms")
def send_sms(message: SmsMessage) -> Optional[SendOutcome]:
    try:
        # The ID never changes for one message: a provider that takes such a key sends it once
        answer = gateway.post(
            os.environ["SMS_URL"], json={"to": message.contact, "text": message.sms.text}, headers={"Idempotency-Key": message.id}
        )
    except httpx.ConnectError:
        # Certain that nothing was sent: the connection was never made. Anything else is raised: "failed", never sent twice
        return outcome.retry("provider_unavailable")
    if answer.status_code == 429:
        return outcome.retry("rate_limited", 120)
    return None if answer.is_success else outcome.failed("provider_rejected")


# Serverless instead of 5: the webhook route (an endpoint for send_request.created, its secret in CLIKGATE_WEBHOOK_SECRET)
#   from clikgate.django import messages_view
#   urlpatterns = [path("clikgate/messages", messages_view(clikgate))]

if __name__ == "__main__":
    # 5. Ask Clikgate for messages to send. In a web application, call this where the application starts
    clikgate.messages.connect()
    # Told to end, Python exits normally, and the messages in hand are sent and answered first
    signal.signal(signal.SIGTERM, lambda *_args: sys.exit(0))
    signal.pause()
