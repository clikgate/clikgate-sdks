package clikgate

import (
	"context"

	"github.com/clikgate/clikgate-go/api"
)

// Cart events from your server (SPEC section 38). They go to the same place as the website's cart events: the
// customer's Customer Trail, their cart and the flows that start on cart events. Cart events are never goals,
// never charged and never on a meter. Customer IDs go in the request body only and are never logged.

// The cart event types (CartEvent.Type). A type added to the API later can be sent as a plain string.
const (
	CartEventAddToCart       = "add_to_cart"
	CartEventRemoveFromCart  = "remove_from_cart"
	CartEventCartViewed      = "cart_viewed"
	CartEventCheckoutStarted = "checkout_started"
)

// CartEvent is one cart event of ReportEvents.
type CartEvent struct {
	// EventID is your own ID for the event (8 to 64 letters, digits, - or _): an event sent again is applied once.
	EventID string
	// Type is add_to_cart, remove_from_cart, cart_viewed or checkout_started (the CartEvent… constants).
	Type string
	// ProductID is needed for add_to_cart and remove_from_cart ("": not sent).
	ProductID string
	// Quantity (nil: not sent) is 1 for add_to_cart and all of the product for remove_from_cart.
	Quantity *int
	// UnitAmountMinor is the price of one unit in minor units, with Currency (nil: not sent).
	UnitAmountMinor *int64
	// Currency is the ISO 4217 code ("": not sent).
	Currency string
	// OccurredAt is clikgate.Time(t) or RFC 3339 text; "" is the client clock's now. Events older than 7 days are
	// dropped.
	OccurredAt DateTime
}

// ReportCartEventsParams are the fields of ReportEvents: who (CustomerID or ClickID), Consent and the events.
type ReportCartEventsParams struct {
	// CustomerID is your customer ID for the signed-in customer (the one IdentifyUser sends). In private mode the
	// API refuses it: send ClickID there.
	CustomerID string
	// ClickID is the click ID (clk_…), when there is no customer ID.
	ClickID string
	// Consent is the four-purpose consent object (analytics, attribution, ad_user_data, ad_personalization), as
	// on goals (nil: not sent).
	Consent map[string]any
	// Events are 1 to 50 cart events.
	Events []CartEvent
}

// CartEventsResult is what Clikgate did with the cart events.
type CartEventsResult struct {
	rawObject
	Object     string `json:"object"`
	Accepted   int    `json:"accepted"`
	Duplicates int    `json:"duplicates"`
	// Dropped counts events too old, or missing what their type needs.
	Dropped int `json:"dropped"`
	// NotStored is "" or why nothing was stored: cart_signals_off, no_person, unknown_person or consent_denied (a
	// string: new values may be added).
	NotStored string `json:"not_stored"`
	Livemode  bool   `json:"livemode"`
}

// UnmarshalJSON reads the result and keeps its JSON as it was sent.
func (m *CartEventsResult) UnmarshalJSON(b []byte) error {
	type plain CartEventsResult
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the result back as the API sent it.
func (m CartEventsResult) MarshalJSON() ([]byte, error) {
	type plain CartEventsResult
	return writeModel(m.rawObject, plain(m))
}

// wire is the event as the API takes it.
func (e CartEvent) wire(c *Client) map[string]any {
	ev := map[string]any{"event_id": e.EventID, "type": e.Type}
	setString(ev, "product_id", e.ProductID)
	if e.Quantity != nil {
		ev["quantity"] = *e.Quantity
	}
	if e.UnitAmountMinor != nil {
		ev["unit_amount_minor"] = *e.UnitAmountMinor
	}
	setString(ev, "currency", e.Currency)
	ev["occurred_at"] = c.wireDateTime(e.OccurredAt)
	return ev
}

// ReportEvents sends cart events from your server (POST /v1/carts/events). Only "no events" is checked locally;
// the API checks the rest (422). Needs the conversions:write scope.
//
//	res, err := client.Carts.ReportEvents(ctx, clikgate.ReportCartEventsParams{
//		CustomerID: user.ID,
//		Events: []clikgate.CartEvent{{
//			EventID: eventID, Type: clikgate.CartEventAddToCart, ProductID: "sku_123",
//			Quantity: clikgate.Int(2), UnitAmountMinor: clikgate.Int64(450000), Currency: "NGN",
//		}},
//	})
func (s *CartsService) ReportEvents(ctx context.Context, p ReportCartEventsParams, reqOpts ...RequestOption) (*CartEventsResult, error) {
	if len(p.Events) == 0 {
		return nil, localError("invalid_argument", "events must be a non-empty list of cart events.", "events")
	}
	events := make([]map[string]any, len(p.Events))
	for i, e := range p.Events {
		events[i] = e.wire(s.c)
	}
	body := map[string]any{"events": events}
	setString(body, "customer_id", p.CustomerID)
	setString(body, "click_id", p.ClickID)
	if p.Consent != nil {
		body["consent"] = p.Consent
	}
	return callModel[CartEventsResult](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/carts/events", Body: body}, reqOpts)
}
