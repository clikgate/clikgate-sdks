package clikgate

import (
	"context"
	"regexp"

	"github.com/clikgate/clikgate-go/api"
)

// Payments confirmed by your server (SPEC section 22). Your website or app reports a payment by sending a Payment
// goal (provider and reference, never an amount). Your server confirms it, right after its own verification with
// the gateway, with Payments.Confirm or one of the helpers (FromPaystack, FromFlutterwave, FromMonnify,
// FromStripe). Clikgate counts the goal with the confirmed amount when the two match. These methods only talk to
// Clikgate: never pass them a gateway key, and never data that came from a browser or an app.

// PaymentStatus is a payment's status as the gateway verified it, in Clikgate's words.
type PaymentStatus string

// The payment statuses Payments.Confirm takes.
const (
	PaymentStatusSuccess  PaymentStatus = "success"
	PaymentStatusPartial  PaymentStatus = "partial"
	PaymentStatusPending  PaymentStatus = "pending"
	PaymentStatusFailed   PaymentStatus = "failed"
	PaymentStatusRefunded PaymentStatus = "refunded"
	PaymentStatusReversed PaymentStatus = "reversed"
)

// PaymentConfirmParams is a payment your server has verified with the gateway. Provider, Reference and Status are
// required; a field left at its zero value ("" or nil) is not sent.
//
//	clikgate.PaymentConfirmParams{
//		Provider:  clikgate.Provider("paystack"),
//		Reference: "T_ref_001",
//		Status:    clikgate.PaymentStatusSuccess,
//		Amount:    "7500.00",
//		Currency:  "NGN",
//	}
type PaymentConfirmParams struct {
	// Provider is the payment gateway (clikgate.ProviderPaystack, …). Provider("newgateway") names a gateway added
	// after this SDK release; the API checks it.
	Provider Provider
	// Reference is the gateway's payment reference, 1 to 128 characters.
	Reference string
	// Status is the gateway's verified status (PaymentStatusSuccess, …). For a refund use PaymentStatusRefunded and
	// the refunded amount.
	Status PaymentStatus
	// Amount is in normal units ("7500.00" is ₦7,500), as a decimal string. Not together with AmountMinor.
	Amount Money
	// AmountMinor is the amount in ISO 4217 minor units (kobo, cents), instead of Amount.
	AmountMinor *int64
	// Currency is an ISO 4217 code ("NGN", "usd").
	Currency string
	// OccurredAt is when the payment happened: clikgate.Time(t) or RFC 3339 text. Default: now, on the server.
	OccurredAt DateTime
	// Aliases are up to 5 other references of the same payment (a Stripe cs_…, a Flutterwave transaction ID).
	Aliases []string
	// ClickID is the click ID you stored in the gateway metadata (cg_click_id), used when no report arrives.
	ClickID string
	// Goal is a Payment goal key; else the report's goal, else your default payment goal.
	Goal string
	// Test is true for a gateway test payment; it must match the API key's mode. nil: not sent.
	Test *bool
	// CustomerID is your customer ID for the customer who paid (as sent to IdentifyUser), so repeat payments from
	// the same customer are recognised. Refused in private mode.
	CustomerID string
	// Extra holds more wire fields, merged last (for fields added after this SDK release). Keys with a nil value
	// are not sent. Refused in private mode, except refund_id and source_plugin.
	Extra Params
}

// PaymentHelperOptions are the options of the gateway helpers. All are optional.
type PaymentHelperOptions struct {
	// Goal is a Payment goal key.
	Goal string
	// ClickID is a click ID you have yourself; it wins over the cg_click_id in the gateway metadata.
	ClickID string
	// CustomerID is your customer ID for the customer who paid. Refused in private mode.
	CustomerID string
}

// PaymentConfirmation is the API's payment_confirmation: how the confirmation was stored and matched. Duplicate is
// true when the same confirmation was already sent (that is a success, not an error).
type PaymentConfirmation struct {
	rawObject
	Object    string `json:"object"`
	ID        string `json:"id"`
	Provider  string `json:"provider"`
	Reference string `json:"reference"`
	Status    string `json:"status"`
	// Amount is in normal units as a decimal string, or nil.
	Amount *string `json:"amount"`
	// AmountMinor is the amount in minor units, or nil.
	AmountMinor *int64 `json:"amount_minor"`
	Currency    string `json:"currency"`
	OccurredAt  string `json:"occurred_at"`
	Route       string `json:"route"`
	// MatchStatus says whether a report from your website or app matched (matched, waiting, …).
	MatchStatus  string `json:"match_status"`
	ReportID     string `json:"report_id"`
	GoalEventID  string `json:"goal_event_id"`
	ConnectionID string `json:"connection_id"`
	SourcePlugin string `json:"source_plugin"`
	OrderID      string `json:"order_id"`
	Test         *bool  `json:"test"`
	ReceivedAt   string `json:"received_at"`
	Duplicate    *bool  `json:"duplicate"`
	Livemode     bool   `json:"livemode"`
}

// UnmarshalJSON reads the confirmation and keeps its JSON as it was sent.
func (m *PaymentConfirmation) UnmarshalJSON(b []byte) error {
	type plain PaymentConfirmation
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the confirmation back as the API sent it.
func (m PaymentConfirmation) MarshalJSON() ([]byte, error) {
	type plain PaymentConfirmation
	return writeModel(m.rawObject, plain(m))
}

var (
	currencyPattern = regexp.MustCompile(`^[A-Za-z]{3}$`)
	paymentStatuses = map[PaymentStatus]bool{
		PaymentStatusSuccess: true, PaymentStatusPartial: true, PaymentStatusPending: true,
		PaymentStatusFailed: true, PaymentStatusRefunded: true, PaymentStatusReversed: true,
	}
)

// buildConfirmWire checks Confirm's params in the order of SPEC 22.2 and builds the wire body. Only fields that are
// set are in it.
func buildConfirmWire(p PaymentConfirmParams) (map[string]any, error) {
	if !providerPattern.MatchString(string(p.Provider)) {
		return nil, localError("invalid_provider", `provider must be a provider key such as "paystack" or "stripe" (lower case).`, "provider")
	}
	if n := utf16Length(p.Reference); n < 1 || n > 128 {
		return nil, localError("invalid_reference", "reference is required: the gateway's payment reference, 1-128 characters.", "reference")
	}
	if !paymentStatuses[p.Status] {
		return nil, localError("invalid_status", "status must be success, partial, pending, failed, refunded or reversed.", "status")
	}
	if p.Amount != "" && p.AmountMinor != nil {
		return nil, localError("amount_and_amount_minor", "Send either Amount or AmountMinor, not both.", "amount")
	}
	var amount string
	if p.Amount != "" {
		s, err := FormatValue(string(p.Amount))
		if err != nil {
			return nil, localError("invalid_amount", "amount must be a non-negative decimal in normal units, like '7500.00'.", "amount")
		}
		amount = s
	}
	if p.AmountMinor != nil && *p.AmountMinor < 0 {
		return nil, localError("invalid_amount", "AmountMinor must be a non-negative integer (ISO 4217 minor units).", "amount_minor")
	}
	if p.Currency != "" && !currencyPattern.MatchString(p.Currency) {
		return nil, localError("invalid_currency", "currency must be an ISO 4217 code such as NGN or USD.", "currency")
	}
	if len(p.Aliases) > 5 {
		return nil, localError("invalid_aliases", "aliases must be a list of at most 5 strings.", "aliases")
	}
	if p.Goal != "" && !goalKeyPattern.MatchString(p.Goal) {
		return nil, localError("invalid_goal_key", "goal must be a goal key: snake_case, 2-40 characters.", "goal")
	}

	wire := map[string]any{"provider": string(p.Provider), "reference": p.Reference, "status": string(p.Status)}
	set := func(name, v string) {
		if v != "" {
			wire[name] = v
		}
	}
	set("amount", amount)
	if p.AmountMinor != nil {
		wire["amount_minor"] = *p.AmountMinor
	}
	set("currency", p.Currency)
	set("occurred_at", string(p.OccurredAt))
	if len(p.Aliases) > 0 {
		wire["aliases"] = p.Aliases
	}
	set("click_id", p.ClickID)
	set("goal", p.Goal)
	if p.Test != nil {
		wire["test"] = *p.Test
	}
	set("customer_id", p.CustomerID)
	for k, v := range p.Extra {
		if v == nil {
			delete(wire, k)
			continue
		}
		wire[k] = v
	}
	return wire, nil
}

// Confirm confirms a payment your server has verified with the gateway (POST /v1/payments/confirmations). Call
// it right after your own verification, never with data from a browser or an app. Also for refunds (Status
// PaymentStatusRefunded, Amount = the refunded amount).
//
// The params are checked first (an InvalidRequestError with HTTPStatus 0, nothing sent); in private mode only
// the allowed fields may be sent (a PrivateModeFieldRejectedError otherwise). Sending the same confirmation again
// is a success with Duplicate true.
//
//	conf, err := client.Payments.Confirm(ctx, clikgate.PaymentConfirmParams{
//		Provider:  clikgate.Provider("paystack"),
//		Reference: "T_ref_001",
//		Status:    clikgate.PaymentStatusSuccess,
//		Amount:    "7500.00",
//		Currency:  "NGN",
//	})
func (s *PaymentsService) Confirm(ctx context.Context, params PaymentConfirmParams, reqOpts ...RequestOption) (*PaymentConfirmation, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	wire, err := buildConfirmWire(params)
	if err != nil {
		return nil, err
	}
	if s.c.guardState(ctx).guard {
		if err := guardPayload(guardPaymentConfirmation, wire); err != nil {
			return nil, err
		}
	}
	return callModel[PaymentConfirmation](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/payments/confirmations", Body: wire}, reqOpts)
}

// sendHelper confirms what a helper read, or warns and returns nil, nil when there was nothing to send.
func (s *PaymentsService) sendHelper(ctx context.Context, body *helperBody, gateway string, quiet bool, opts PaymentHelperOptions, reqOpts []RequestOption) (*PaymentConfirmation, error) {
	if body == nil {
		if !quiet {
			s.c.log.Warn(WarnUnrecognisedPaymentResponse, "The "+gateway+" response has no reference or no status the helper knows; nothing was sent to Clikgate.")
		}
		return nil, nil
	}
	return s.Confirm(ctx, body.withOptions(opts).confirmParams(), reqOpts...)
}

// FromPaystack confirms a Paystack verify response, right after your own GET /transaction/verify/{reference}
// call. response is the response's JSON text ([]byte or string) or the decoded value. Only the reference, status,
// amount (÷ 100), currency, time, test flag and metadata.cg_click_id are sent. It returns nil, nil (and logs the
// unrecognised_payment_response warning) when there is nothing to send.
//
//	body, _ := io.ReadAll(paystackResponse.Body) // your own verify call, with your Paystack key
//	conf, err := client.Payments.FromPaystack(ctx, body, clikgate.PaymentHelperOptions{Goal: "order_paid"})
func (s *PaymentsService) FromPaystack(ctx context.Context, response any, opts PaymentHelperOptions, reqOpts ...RequestOption) (*PaymentConfirmation, error) {
	return s.sendHelper(ctx, buildPaystack(response), "Paystack", false, opts, reqOpts)
}

// FromFlutterwave confirms a Flutterwave v3 verify response, right after your own GET
// /v3/transactions/{id}/verify call. It returns nil, nil when there is nothing to send.
//
//	conf, err := client.Payments.FromFlutterwave(ctx, verifyBody, clikgate.PaymentHelperOptions{})
func (s *PaymentsService) FromFlutterwave(ctx context.Context, response any, opts PaymentHelperOptions, reqOpts ...RequestOption) (*PaymentConfirmation, error) {
	return s.sendHelper(ctx, buildFlutterwave(response), "Flutterwave", false, opts, reqOpts)
}

// FromMonnify confirms a Monnify transaction status response, right after your own GET
// /api/v2/transactions/{transactionReference} call (a webhook's eventData works too). It returns nil, nil when
// there is nothing to send.
//
//	conf, err := client.Payments.FromMonnify(ctx, statusBody, clikgate.PaymentHelperOptions{})
func (s *PaymentsService) FromMonnify(ctx context.Context, response any, opts PaymentHelperOptions, reqOpts ...RequestOption) (*PaymentConfirmation, error) {
	return s.sendHelper(ctx, buildMonnify(response), "Monnify", false, opts, reqOpts)
}

// FromStripe confirms a Stripe PaymentIntent or Checkout Session you retrieved, or received in a webhook you
// verified. object may be JSON text or a value (a stripe-go struct is written as JSON first). A session with
// payment_status no_payment_required sends nothing and returns nil, nil without a warning.
//
//	conf, err := client.Payments.FromStripe(ctx, paymentIntent, clikgate.PaymentHelperOptions{Goal: "order_paid"})
func (s *PaymentsService) FromStripe(ctx context.Context, object any, opts PaymentHelperOptions, reqOpts ...RequestOption) (*PaymentConfirmation, error) {
	quiet := stripeNoPaymentRequired(gatewayObject(object))
	return s.sendHelper(ctx, buildStripe(object), "Stripe", quiet, opts, reqOpts)
}

// wireOrNil is the helper's wire body with the options added, or nil.
func wireOrNil(b *helperBody, opts PaymentHelperOptions) Params {
	if b == nil {
		return nil
	}
	return b.withOptions(opts).wire()
}

// BuildFromPaystack is the body FromPaystack would send, without sending it (no request, no config, no guard):
// handy to look at or log in your own tests. It returns nil when there is nothing to send.
//
//	body := client.Payments.BuildFromPaystack(verifyBody, clikgate.PaymentHelperOptions{})
//	// body: {"provider": "paystack", "reference": "T_ref_001", "status": "success", "amount": "7500", …}
func (s *PaymentsService) BuildFromPaystack(response any, opts PaymentHelperOptions) Params {
	return wireOrNil(buildPaystack(response), opts)
}

// BuildFromFlutterwave is the body FromFlutterwave would send, without sending it, or nil.
//
//	body := client.Payments.BuildFromFlutterwave(verifyBody, clikgate.PaymentHelperOptions{})
func (s *PaymentsService) BuildFromFlutterwave(response any, opts PaymentHelperOptions) Params {
	return wireOrNil(buildFlutterwave(response), opts)
}

// BuildFromMonnify is the body FromMonnify would send, without sending it, or nil.
//
//	body := client.Payments.BuildFromMonnify(statusBody, clikgate.PaymentHelperOptions{})
func (s *PaymentsService) BuildFromMonnify(response any, opts PaymentHelperOptions) Params {
	return wireOrNil(buildMonnify(response), opts)
}

// BuildFromStripe is the body FromStripe would send, without sending it, or nil.
//
//	body := client.Payments.BuildFromStripe(paymentIntent, clikgate.PaymentHelperOptions{})
func (s *PaymentsService) BuildFromStripe(object any, opts PaymentHelperOptions) Params {
	return wireOrNil(buildStripe(object), opts)
}
