"""Cart events from your server: ``clikgate.carts`` (SPEC section 38), sync and async.

They go to the same place as the website's cart events: the customer's Customer Trail, their cart and the flows that
start on cart events. Cart events are never goals, never charged and never on a meter. The customer ID is sent in the
request body only, and the SDK never logs it.
"""

from __future__ import annotations

from typing import Any, Callable, Dict, Mapping, Optional, Sequence, cast

from ._core import AsyncCore, Core
from ._errors import local_error
from ._http import ApiRequest, RequestOptions
from ._installations import at_index, defined, wire_time
from ._models import CartEventsResult

__all__ = ["AsyncCarts", "Carts"]


def _report(
    customer_id: Optional[str], click_id: Optional[str], consent: Optional[Mapping[str, Any]], events: Any, now: float
) -> ApiRequest:
    if isinstance(events, (str, bytes, Mapping)) or not isinstance(events, Sequence) or len(events) == 0:
        raise local_error("invalid_argument", "Send at least one cart event.", "events")

    def one(event: Any) -> Callable[[], Dict[str, Any]]:
        def build() -> Dict[str, Any]:
            if not isinstance(event, Mapping):
                raise local_error("invalid_argument", "Each cart event must be a dict.", "events")
            return defined(
                event_id=event.get("event_id"),
                type=event.get("type"),
                product_id=event.get("product_id"),
                quantity=event.get("quantity"),
                unit_amount_minor=event.get("unit_amount_minor"),
                currency=event.get("currency"),
                occurred_at=wire_time(event.get("occurred_at"), now, "occurred_at"),
            )

        return build

    wires = [at_index(i, one(e)) for i, e in enumerate(events)]
    body = defined(customer_id=customer_id, click_id=click_id, consent=None if consent is None else dict(consent), events=wires)
    return ApiRequest("POST", "/v1/carts/events", body=body)


class Carts:
    """Cart events from your server (scope ``conversions:write``). An event is ``{event_id, type, product_id?,
    quantity?, unit_amount_minor?, currency?, occurred_at?}``; ``type`` is ``add_to_cart``, ``remove_from_cart``,
    ``cart_viewed`` or ``checkout_started``."""

    def __init__(self, core: Core) -> None:
        self._core = core

    def report_events(
        self,
        *,
        events: Sequence[Mapping[str, Any]],
        customer_id: Optional[str] = None,
        click_id: Optional[str] = None,
        consent: Optional[Mapping[str, Any]] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CartEventsResult:
        """Send up to 50 cart events for one customer: ``customer_id`` (the signed-in customer, as sent to
        ``identify_user``) or ``click_id``. In private mode the API refuses ``customer_id``: send ``click_id`` there.
        ``event_id`` (8 to 64 letters, digits, ``-`` or ``_``) makes a resend safe; ``occurred_at`` (a timezone-aware
        ``datetime`` or an RFC 3339 string) defaults to now, and events older than 7 days are dropped.

        Example::

            result = clikgate.carts.report_events(
                customer_id=user.id,
                events=[{"event_id": event_id, "type": "add_to_cart", "product_id": "sku_123", "quantity": 2,
                         "unit_amount_minor": 450000, "currency": "NGN"}],
            )
            print(result["accepted"], result["not_stored"])
        """
        req = _report(customer_id, click_id, consent, events, self._core.requester.s.clock.now())
        return cast(CartEventsResult, self._core.requester.request(req.with_options(request_options))[1])


class AsyncCarts:
    """Cart events from your server (async). See :class:`Carts`."""

    def __init__(self, core: AsyncCore) -> None:
        self._core = core

    async def report_events(
        self,
        *,
        events: Sequence[Mapping[str, Any]],
        customer_id: Optional[str] = None,
        click_id: Optional[str] = None,
        consent: Optional[Mapping[str, Any]] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CartEventsResult:
        """Send up to 50 cart events for one customer. See :meth:`Carts.report_events`.

        Example::

            await clikgate.carts.report_events(customer_id=user.id, events=[{"event_id": event_id, "type": "cart_viewed"}])
        """
        req = _report(customer_id, click_id, consent, events, self._core.requester.s.clock.now())
        return cast(CartEventsResult, (await self._core.requester.request(req.with_options(request_options)))[1])
