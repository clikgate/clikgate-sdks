package clikgate

// Unit tests for payments: Confirm's request and local checks, every payment helper vector
// (server/conformance/vectors/payment-helper-vectors.json), and the helpers' "nothing to send" rules.

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

type paymentVectors struct {
	Amounts []struct {
		Provider    string      `json:"provider"`
		InputAmount any         `json:"input_amount"`
		Currency    string      `json:"currency"`
		Amount      string      `json:"amount"`
		AmountMinor json.Number `json:"amount_minor"`
	} `json:"amounts"`
	Helpers []struct {
		Helper   string         `json:"helper"`
		Input    any            `json:"input"`
		Expected map[string]any `json:"expected"`
	} `json:"helpers"`
}

// vectorBody is what a helper must build for a vector: the expected fields without nulls and empty lists, plus
// test from Paystack's domain or Stripe's livemode (the same rule the case builder uses).
func vectorBody(helper string, input any, expected map[string]any) map[string]any {
	body := map[string]any{}
	for k, v := range expected {
		if v == nil {
			continue
		}
		if list, ok := v.([]any); ok && len(list) == 0 {
			continue
		}
		body[k] = v
	}
	in, _ := input.(map[string]any)
	d := in
	if data, ok := in["data"].(map[string]any); ok {
		d = data
	}
	if domain, ok := d["domain"].(string); helper == "fromPaystack" && ok {
		body["test"] = domain == "test"
	}
	if live, ok := in["livemode"].(bool); helper == "fromStripe" && ok {
		body["test"] = !live
	}
	return body
}

func buildFor(p *PaymentsService, helper string, input any, o PaymentHelperOptions) Params {
	switch helper {
	case "fromPaystack", "paystack":
		return p.BuildFromPaystack(input, o)
	case "fromFlutterwave", "flutterwave":
		return p.BuildFromFlutterwave(input, o)
	case "fromMonnify", "monnify":
		return p.BuildFromMonnify(input, o)
	}
	return p.BuildFromStripe(input, o)
}

func TestPaymentHelperVectors(t *testing.T) {
	var v paymentVectors
	readVectors(t, "payment-helper-vectors.json", &v)
	if len(v.Helpers) == 0 || len(v.Amounts) == 0 {
		t.Fatal("no payment vectors")
	}
	c, _, _ := newRecorded(t)
	for i, h := range v.Helpers {
		got := normalise(buildFor(c.Payments, h.Helper, h.Input, PaymentHelperOptions{}))
		for _, f := range match(vectorBody(h.Helper, h.Input, h.Expected), got, true, "body") {
			t.Errorf("helper vector %d (%s): %s", i, h.Helper, f)
		}
	}
	for i, a := range v.Amounts {
		refs := map[string]string{"paystack": "T_amt", "flutterwave": "F_amt", "monnify": "M_amt", "stripe": "pi_amt"}
		var input map[string]any
		switch a.Provider {
		case "paystack":
			input = map[string]any{"status": true, "data": map[string]any{"reference": "T_amt", "status": "success", "amount": a.InputAmount, "currency": a.Currency}}
		case "flutterwave":
			input = map[string]any{"status": "success", "data": map[string]any{"tx_ref": "F_amt", "status": "successful", "amount": a.InputAmount, "currency": a.Currency}}
		case "monnify":
			input = map[string]any{"requestSuccessful": true, "responseBody": map[string]any{"paymentReference": "M_amt", "paymentStatus": "PAID", "amountPaid": a.InputAmount, "currency": a.Currency}}
		default:
			input = map[string]any{"id": "pi_amt", "object": "payment_intent", "status": "succeeded", "amount": a.InputAmount, "amount_received": a.InputAmount, "currency": a.Currency}
		}
		want := map[string]any{"provider": a.Provider, "reference": refs[a.Provider], "status": "success", "amount": a.Amount,
			"currency": strings.ToUpper(a.Currency)}
		got := normalise(buildFor(c.Payments, a.Provider, input, PaymentHelperOptions{}))
		for _, f := range match(want, got, true, "body") {
			t.Errorf("amount vector %d (%s): %s", i, a.Provider, f)
		}
	}
}

func TestPaymentHelperNumberInputs(t *testing.T) {
	c, _, _ := newRecorded(t)
	// A float64 (from encoding/json without UseNumber) is read through its shortest text, so 1500.25 stays exact.
	var decoded any
	_ = json.Unmarshal([]byte(`{"status":"success","data":{"tx_ref":"F_1","status":"successful","amount":1500.25,"currency":"NGN"}}`), &decoded)
	body := c.Payments.BuildFromFlutterwave(decoded, PaymentHelperOptions{})
	if body == nil || body["amount"] != "1500.25" {
		t.Errorf("a float64 amount must keep its shortest exact text")
	}
	// Raw JSON text and bytes are read with every digit kept.
	text := `{"status":true,"data":{"reference":"T_1","status":"success","amount":12345678901234567,"currency":"NGN"}}`
	for name, in := range map[string]any{"string": text, "bytes": []byte(text), "raw": json.RawMessage(text)} {
		b := c.Payments.BuildFromPaystack(in, PaymentHelperOptions{})
		if b == nil || b["amount"] != "123456789012345.67" {
			t.Errorf("%s input must keep every digit", name)
		}
	}
	// Options are added to the body.
	b := c.Payments.BuildFromPaystack(text, PaymentHelperOptions{Goal: "order_paid", ClickID: "clk_1", CustomerID: "u_1"})
	if b["goal"] != "order_paid" || b["click_id"] != "clk_1" || b["customer_id"] != "u_1" {
		t.Errorf("helper options must be added to the body")
	}
}

func TestPaymentHelpersNothingToSend(t *testing.T) {
	ctx := context.Background()
	c, rc, log := newRecorded(t)
	conf, err := c.Payments.FromPaystack(ctx, map[string]any{"unexpected": true}, PaymentHelperOptions{})
	if conf != nil || err != nil {
		t.Errorf("an unrecognised response must give nil, nil")
	}
	if !log.has(WarnUnrecognisedPaymentResponse) {
		t.Errorf("an unrecognised response must warn")
	}
	if c.Payments.BuildFromMonnify("not json", PaymentHelperOptions{}) != nil {
		t.Errorf("an unreadable response must build nothing")
	}

	c2, rc2, log2 := newRecorded(t)
	session := map[string]any{"id": "cs_1", "object": "checkout.session", "amount_total": 0, "currency": "usd",
		"payment_status": "no_payment_required", "status": "complete", "payment_intent": "pi_1"}
	conf, err = c2.Payments.FromStripe(ctx, session, PaymentHelperOptions{})
	if conf != nil || err != nil {
		t.Errorf("a session with no payment required must give nil, nil")
	}
	if log2.has(WarnUnrecognisedPaymentResponse) {
		t.Errorf("no payment required is not an unrecognised response")
	}
	if len(rc.all()) != 0 || len(rc2.all()) != 0 {
		t.Errorf("nothing must be sent")
	}
}

func TestPaymentsConfirm(t *testing.T) {
	ctx := context.Background()
	c, rc, _ := newRecorded(t, answer{status: 201, body: `{"object":"payment_confirmation","id":"pcf_1","provider":"paystack","reference":"T_1","status":"verified"}`})
	test := true
	conf, err := c.Payments.Confirm(ctx, PaymentConfirmParams{Provider: "paystack", Reference: "T_1", Status: PaymentStatusSuccess,
		Amount: "7500.00", Currency: "NGN", Aliases: []string{"A_1"}, Test: &test, Goal: "order_paid"}, WithIdempotencyKey("pay-T_1"))
	if err != nil || conf == nil || conf.ID != "pcf_1" {
		t.Fatalf("confirm failed")
	}
	got := rc.all()
	checkRequests(t, "confirm", got, want{method: "POST", path: "/v1/payments/confirmations", key: true,
		body: `{"provider":"paystack","reference":"T_1","status":"success","amount":"7500.00","currency":"NGN","aliases":["A_1"],"test":true,"goal":"order_paid"}`})
	if len(got) == 1 && got[0].idempotencyKey != "pay-T_1" {
		t.Errorf("confirm must send the caller's key")
	}

	minor := int64(5000)
	negative := int64(-1)
	cases := map[string]struct {
		p    PaymentConfirmParams
		code string
	}{
		"missing provider": {PaymentConfirmParams{Reference: "T", Status: "success"}, "invalid_provider"},
		"provider format":  {PaymentConfirmParams{Provider: "Paystack", Reference: "T", Status: "success"}, "invalid_provider"},
		"empty reference":  {PaymentConfirmParams{Provider: "paystack", Status: "success"}, "invalid_reference"},
		"long reference":   {PaymentConfirmParams{Provider: "paystack", Reference: strings.Repeat("R", 129), Status: "success"}, "invalid_reference"},
		"unknown status":   {PaymentConfirmParams{Provider: "paystack", Reference: "T", Status: "paid"}, "invalid_status"},
		"both amounts":     {PaymentConfirmParams{Provider: "paystack", Reference: "T", Status: "success", Amount: "50", AmountMinor: &minor, Currency: "NGN"}, "amount_and_amount_minor"},
		"amount format":    {PaymentConfirmParams{Provider: "paystack", Reference: "T", Status: "success", Amount: "1,500", Currency: "NGN"}, "invalid_amount"},
		"negative minor":   {PaymentConfirmParams{Provider: "paystack", Reference: "T", Status: "success", AmountMinor: &negative, Currency: "NGN"}, "invalid_amount"},
		"currency format":  {PaymentConfirmParams{Provider: "paystack", Reference: "T", Status: "success", Amount: "50", Currency: "NAIRA"}, "invalid_currency"},
		"too many aliases": {PaymentConfirmParams{Provider: "paystack", Reference: "T", Status: "success", Aliases: []string{"1", "2", "3", "4", "5", "6"}}, "invalid_aliases"},
		"goal format":      {PaymentConfirmParams{Provider: "paystack", Reference: "T", Status: "success", Goal: "Order Paid"}, "invalid_goal_key"},
	}
	for name, tc := range cases {
		_, err := c.Payments.Confirm(ctx, tc.p)
		wantCode(t, name, err, tc.code, "")
	}
	if len(rc.all()) != 1 {
		t.Errorf("local checks must not send requests")
	}
}

func TestPaymentsConfirmPrivateMode(t *testing.T) {
	ctx := context.Background()
	t.Setenv("CLIKGATE_API_KEY", "")
	t.Setenv("CLIKGATE_BASE_URL", "")
	private, err := New(WithAPIKey(testKey), WithBaseURL("http://127.0.0.1:1"), WithPrivateMode(PrivateOn), WithMaxRetries(0))
	if err != nil {
		t.Fatal("New failed")
	}
	defer func() { _ = private.Close(ctx) }()
	_, err = private.Payments.Confirm(ctx, PaymentConfirmParams{Provider: "paystack", Reference: "T_1", Status: "success",
		Amount: "50", Currency: "NGN", Extra: Params{"email": "someone@example.com"}})
	if !errors.Is(err, ErrPrivateModeFieldRejected) {
		t.Errorf("private mode must refuse personal data in extra")
	}
}
