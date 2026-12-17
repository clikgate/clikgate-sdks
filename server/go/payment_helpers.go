package clikgate

import (
	"encoding/json"
	"math"
	"math/big"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The gateway helpers (SPEC 22.3) read a few fields of a payment gateway's verified response and build the body
// of a payment confirmation. They read only the reference, status, amount, currency, time, test flag and the
// cg_click_id in the metadata: never the customer's email, phone, card or address, and never the whole response.
//
// Amounts are exact decimals: an amount is read as text (an integer, a decimal string, or a float through its
// shortest round-trip text) and divided by 100 by moving the decimal point. Floating-point arithmetic is never
// used.

// stripeZeroDecimal lists the currencies Stripe counts in whole units (no ÷ 100).
var stripeZeroDecimal = map[string]bool{
	"BIF": true, "CLP": true, "DJF": true, "GNF": true, "JPY": true, "KMF": true, "KRW": true, "MGA": true,
	"PYG": true, "RWF": true, "VND": true, "VUV": true, "XAF": true, "XOF": true, "XPF": true,
}

var paystackStatus = map[string]PaymentStatus{
	"success": PaymentStatusSuccess, "failed": PaymentStatusFailed, "abandoned": PaymentStatusFailed,
	"reversed": PaymentStatusReversed, "ongoing": PaymentStatusPending, "pending": PaymentStatusPending,
	"processing": PaymentStatusPending, "queued": PaymentStatusPending,
}

var monnifyStatus = map[string]PaymentStatus{
	"PAID": PaymentStatusSuccess, "OVERPAID": PaymentStatusSuccess, "PARTIALLY_PAID": PaymentStatusPartial,
	"FAILED": PaymentStatusFailed, "CANCELLED": PaymentStatusFailed, "ABANDONED": PaymentStatusFailed,
	"EXPIRED": PaymentStatusFailed, "PENDING": PaymentStatusPending, "REVERSED": PaymentStatusReversed,
}

var stripeIntentStatus = map[string]PaymentStatus{
	"succeeded": PaymentStatusSuccess, "canceled": PaymentStatusFailed, "processing": PaymentStatusPending,
}

// helperBody is what a helper read from a gateway response, before the caller's options are added.
type helperBody struct {
	provider   Provider
	reference  string
	status     PaymentStatus
	aliases    []string
	amount     string
	currency   string
	occurredAt string
	test       *bool
	clickID    string
	goal       string
	customerID string
}

// withOptions adds the caller's options: a click ID they give wins over the one in the gateway metadata.
func (b *helperBody) withOptions(o PaymentHelperOptions) *helperBody {
	if o.ClickID != "" {
		b.clickID = o.ClickID
	}
	if o.Goal != "" {
		b.goal = o.Goal
	}
	if o.CustomerID != "" {
		b.customerID = o.CustomerID
	}
	return b
}

// wire is the body as the API takes it, with only the fields that are set.
func (b *helperBody) wire() Params {
	out := Params{"provider": string(b.provider), "reference": b.reference, "status": string(b.status)}
	set := func(k, v string) {
		if v != "" {
			out[k] = v
		}
	}
	if len(b.aliases) > 0 {
		out["aliases"] = b.aliases
	}
	set("amount", b.amount)
	set("currency", b.currency)
	set("occurred_at", b.occurredAt)
	if b.test != nil {
		out["test"] = *b.test
	}
	set("click_id", b.clickID)
	set("goal", b.goal)
	set("customer_id", b.customerID)
	return out
}

// confirmParams is the body as Payments.Confirm params, so it goes through the same checks.
func (b *helperBody) confirmParams() PaymentConfirmParams {
	return PaymentConfirmParams{
		Provider: b.provider, Reference: b.reference, Status: b.status, Amount: Money(b.amount),
		Currency: b.currency, OccurredAt: DateTime(b.occurredAt), Aliases: b.aliases, ClickID: b.clickID,
		Goal: b.goal, Test: b.test, CustomerID: b.customerID,
	}
}

// gatewayObject reads a gateway response as a JSON object: JSON text (a string or bytes) is parsed with exact
// numbers; a map is used as it is; any other value (a struct from a gateway library) is written as JSON and read
// back. Anything that isn't an object gives nil.
func gatewayObject(v any) map[string]any {
	switch x := v.(type) {
	case nil:
		return nil
	case map[string]any:
		return x
	case Params:
		return map[string]any(x)
	case string:
		return objectFromJSON([]byte(x))
	case []byte:
		return objectFromJSON(x)
	case json.RawMessage:
		return objectFromJSON(x)
	}
	data, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	return objectFromJSON(data)
}

// objectFromJSON parses JSON text that holds an object (numbers as json.Number), else nil.
func objectFromJSON(data []byte) map[string]any {
	parsed, err := decodeAny(data)
	if err != nil {
		return nil
	}
	m, _ := parsed.(map[string]any)
	return m
}

// unwrap is root[key] when it is an object, else root.
func unwrap(root map[string]any, key string) map[string]any {
	if inner, ok := root[key].(map[string]any); ok {
		return inner
	}
	return root
}

// numberText is the text of a number value: the JSON text of a json.Number, the shortest round-trip text of a
// float (never arithmetic), the digits of an integer. ok is false for anything else (and for NaN or infinity).
func numberText(v any) (string, bool) {
	switch n := v.(type) {
	case json.Number:
		return n.String(), true
	case float64:
		if math.IsNaN(n) || math.IsInf(n, 0) {
			return "", false
		}
		return strconv.FormatFloat(n, 'g', -1, 64), true
	case float32:
		f := float64(n)
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return "", false
		}
		return strconv.FormatFloat(f, 'g', -1, 32), true
	case int:
		return strconv.Itoa(n), true
	case int8, int16, int32, int64, uint, uint8, uint16, uint32, uint64:
		return toText(n), true
	case *big.Int:
		if n == nil {
			return "", false
		}
		return n.String(), true
	}
	return "", false
}

// textOf reads a string field: strings are trimmed, numbers become their digits (a non-integer its shortest
// decimal), and an empty string or anything else is "" (absent).
func textOf(v any) string {
	if s, ok := v.(string); ok {
		return strings.TrimSpace(s)
	}
	text, ok := numberText(v)
	if !ok {
		return ""
	}
	negative := strings.HasPrefix(text, "-")
	d, ok := parseDecimal(strings.TrimPrefix(text, "-"))
	if !ok {
		return ""
	}
	out := d.format(0)
	if negative && out != "0" {
		out = "-" + out
	}
	return out
}

// firstPresent is the first value that is neither absent (nil) nor an empty string.
func firstPresent(vs ...any) any {
	for _, v := range vs {
		if v == nil {
			continue
		}
		if s, ok := v.(string); ok && s == "" {
			continue
		}
		return v
	}
	return nil
}

// decimal is an exact non-negative number: digits × 10^-scale (so digits "75025", scale 2 is 750.25).
type decimal struct {
	digits string
	scale  int
}

// decimalPattern is a plain or exponent decimal: an optional sign, digits with an optional point, an optional
// exponent.
var decimalPattern = regexp.MustCompile(`^([+-]?)(\d+\.?\d*|\.\d+)(?:[eE]([+-]?\d+))?$`)

// maxExponent keeps a silly exponent (1e999999) from making a huge string.
const maxExponent = 400

// parseDecimal reads decimal text exactly. ok is false when the text isn't a number or is negative.
func parseDecimal(text string) (decimal, bool) {
	m := decimalPattern.FindStringSubmatch(text)
	if m == nil {
		return decimal{}, false
	}
	intPart, fracPart, _ := strings.Cut(m[2], ".")
	exp := 0
	if m[3] != "" {
		e, err := strconv.Atoi(m[3])
		if err != nil || e > maxExponent || e < -maxExponent {
			return decimal{}, false
		}
		exp = e
	}
	digits := strings.TrimLeft(intPart+fracPart, "0")
	scale := len(fracPart) - exp
	if digits == "" {
		return decimal{digits: "0"}, true // zero, whatever its sign
	}
	if m[1] == "-" {
		return decimal{}, false
	}
	if scale < 0 {
		digits += strings.Repeat("0", -scale)
		scale = 0
	}
	return decimal{digits: digits, scale: scale}, true
}

// format writes the shortest exact decimal text after dividing by 10^shift: no exponent, no trailing fractional
// zeros, no trailing point ("100.00" is "100", "10.70" is "10.7").
func (d decimal) format(shift int) string {
	digits := d.digits
	scale := d.scale + shift
	for scale > 0 && strings.HasSuffix(digits, "0") {
		digits = digits[:len(digits)-1]
		scale--
	}
	if strings.Trim(digits, "0") == "" {
		return "0"
	}
	if scale == 0 {
		return digits
	}
	for len(digits) < scale+1 {
		digits = "0" + digits
	}
	return digits[:len(digits)-scale] + "." + digits[len(digits)-scale:]
}

// readDecimal reads an amount value: a decimal string, an integer, or a float through its shortest round-trip
// text. ok is false when it is absent, unparsable or negative.
func readDecimal(v any) (decimal, bool) {
	if s, isString := v.(string); isString {
		return parseDecimal(strings.TrimSpace(s))
	}
	text, ok := numberText(v)
	if !ok {
		return decimal{}, false
	}
	return parseDecimal(text)
}

// amountText is an amount divided by 10^shift as the shortest exact decimal, or "" when it can't be read.
func amountText(v any, shift int) string {
	d, ok := readDecimal(v)
	if !ok {
		return ""
	}
	return d.format(shift)
}

// currencyText is a currency code trimmed and upper-cased, or "".
func currencyText(v any) string {
	return strings.ToUpper(textOf(v))
}

// isoTime is ISO 8601: a date, "T" or a space, a time with optional seconds and fraction, an optional zone.
var isoTime = regexp.MustCompile(`(?i)^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?$`)

// timeText reads a gateway time: a number is Unix seconds (milliseconds above 10^11), a string must be ISO 8601
// (no zone means UTC). The result is RFC 3339 UTC as for goals, or "" when it can't be read (Monnify's
// "dd/MM/yyyy hh:mm:ss a" is omitted).
func timeText(v any) string {
	if _, isString := v.(string); !isString {
		return unixTimeText(v)
	}
	m := isoTime.FindStringSubmatch(strings.TrimSpace(v.(string)))
	if m == nil {
		return ""
	}
	n := func(s string) int { i, _ := strconv.Atoi(s); return i }
	year, month, day, hour, minute := n(m[1]), n(m[2]), n(m[3]), n(m[4]), n(m[5])
	second := 0
	if m[6] != "" {
		second = n(m[6])
	}
	if month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59 {
		return ""
	}
	// Milliseconds: the first three fraction digits; finer digits are dropped.
	fraction := m[7]
	if len(fraction) > 3 {
		fraction = fraction[:3]
	}
	for len(fraction) < 3 {
		fraction += "0"
	}
	millis := n(fraction)
	offsetMinutes := 0
	if zone := m[8]; zone != "" && !strings.EqualFold(zone, "Z") {
		z := strings.ReplaceAll(zone, ":", "")
		offsetMinutes = n(z[1:3])*60 + n(z[3:5])
		if z[0] == '-' {
			offsetMinutes = -offsetMinutes
		}
	}
	// JavaScript's Date.UTC reads years 0-99 as 1900-1999; the other SDKs follow it.
	if year <= 99 {
		year += 1900
	}
	t := time.Date(year, time.Month(month), day, hour, minute, second, millis*int(time.Millisecond), time.UTC)
	return formatGatewayTime(t.Add(-time.Duration(offsetMinutes) * time.Minute))
}

// unixTimeText reads a number of Unix seconds, or milliseconds when it is above 10^11, exactly (no float
// arithmetic), dropping anything below a millisecond.
func unixTimeText(v any) string {
	text, ok := numberText(v)
	if !ok {
		return ""
	}
	r, ok := new(big.Rat).SetString(text)
	if !ok {
		return ""
	}
	if r.Cmp(big.NewRat(100_000_000_000, 1)) <= 0 {
		r.Mul(r, big.NewRat(1000, 1))
	}
	ms := new(big.Int).Quo(r.Num(), r.Denom()) // truncates toward zero, like Math.trunc
	if !ms.IsInt64() {
		return ""
	}
	return formatGatewayTime(time.UnixMilli(ms.Int64()))
}

// formatGatewayTime formats a time for the API, or "" for a year the format can't hold.
func formatGatewayTime(t time.Time) string {
	if y := t.UTC().Year(); y < 0 || y > 9999 {
		return ""
	}
	return formatTime(t)
}

// metadataClickID is the cg_click_id of a gateway's metadata (an object or JSON text of one), only when it is a
// valid click ID.
func metadataClickID(meta any) string {
	m := gatewayObject(meta)
	if m == nil {
		return ""
	}
	if id, ok := m["cg_click_id"].(string); ok && IsValidClickID(id) {
		return id
	}
	return ""
}

// aliasList keeps the other references of a payment: trimmed, empty ones dropped, duplicates and the reference
// itself removed, at most 5.
func aliasList(reference string, values ...any) []string {
	var out []string
	for _, v := range values {
		a := textOf(v)
		if a == "" || a == reference || containsString(out, a) {
			continue
		}
		out = append(out, a)
	}
	if len(out) > 5 {
		out = out[:5]
	}
	return out
}

func containsString(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// lowerStatus is a string status trimmed and lower-cased, or "" for anything else.
func lowerStatus(v any) string {
	s, _ := v.(string)
	return strings.ToLower(strings.TrimSpace(s))
}

// buildPaystack reads a Paystack verify response (GET /transaction/verify/{reference}) or its data.
func buildPaystack(response any) *helperBody {
	root := gatewayObject(response)
	if root == nil {
		return nil
	}
	d := unwrap(root, "data")
	reference := textOf(d["reference"])
	_, isString := d["status"].(string)
	status, known := paystackStatus[lowerStatus(d["status"])]
	if reference == "" || !isString || !known {
		return nil
	}
	b := &helperBody{
		provider:   Provider("paystack"),
		reference:  reference,
		status:     status,
		amount:     amountText(d["amount"], 2),
		currency:   currencyText(d["currency"]),
		occurredAt: timeText(firstPresent(d["paid_at"], d["paidAt"], d["created_at"])),
		clickID:    metadataClickID(d["metadata"]),
	}
	if domain := textOf(d["domain"]); domain != "" {
		test := strings.ToLower(domain) == "test"
		b.test = &test
	}
	return b
}

// buildFlutterwave reads a Flutterwave v3 verify response or its data.
func buildFlutterwave(response any) *helperBody {
	root := gatewayObject(response)
	if root == nil {
		return nil
	}
	d := unwrap(root, "data")
	reference := textOf(d["tx_ref"])
	if reference == "" {
		reference = textOf(d["reference"])
	}
	if reference == "" {
		return nil
	}
	status := PaymentStatusPending
	switch lowerStatus(d["status"]) {
	case "successful", "succeeded":
		status = PaymentStatusSuccess
	case "failed", "voided":
		status = PaymentStatusFailed
	}
	clickID := metadataClickID(d["meta"])
	if clickID == "" {
		clickID = metadataClickID(d["meta_data"])
	}
	return &helperBody{
		provider:   Provider("flutterwave"),
		reference:  reference,
		aliases:    aliasList(reference, d["id"], d["flw_ref"]),
		status:     status,
		amount:     amountText(d["amount"], 0),
		currency:   currencyText(d["currency"]),
		occurredAt: timeText(firstPresent(d["created_at"], d["created_datetime"])),
		clickID:    clickID,
	}
}

// buildMonnify reads a Monnify transaction status response, its responseBody, or a webhook's eventData.
func buildMonnify(response any) *helperBody {
	root := gatewayObject(response)
	if root == nil {
		return nil
	}
	d := unwrap(unwrap(root, "responseBody"), "eventData")
	reference := textOf(d["paymentReference"])
	raw, isString := d["paymentStatus"].(string)
	status, known := monnifyStatus[strings.ToUpper(strings.TrimSpace(raw))]
	if reference == "" || !isString || !known {
		return nil
	}
	return &helperBody{
		provider:   Provider("monnify"),
		reference:  reference,
		aliases:    aliasList(reference, d["transactionReference"]),
		status:     status,
		amount:     amountText(d["amountPaid"], 0),
		currency:   currencyText(firstPresent(d["currency"], d["currencyCode"])),
		occurredAt: timeText(d["paidOn"]),
		clickID:    metadataClickID(d["metaData"]),
	}
}

// stripeNoPaymentRequired is true for a Checkout Session that needed no payment: nothing to send, and no warning.
func stripeNoPaymentRequired(o map[string]any) bool {
	return o != nil && o["object"] == "checkout.session" && lowerStatus(o["payment_status"]) == "no_payment_required"
}

// buildStripe reads a Stripe PaymentIntent (pi_…) or Checkout Session (cs_…).
func buildStripe(object any) *helperBody {
	o := gatewayObject(object)
	if o == nil {
		return nil
	}
	currency := currencyText(o["currency"])
	shift := 2
	if currency != "" && stripeZeroDecimal[currency] {
		shift = 0
	}
	b := &helperBody{
		provider:   Provider("stripe"),
		currency:   currency,
		occurredAt: timeText(o["created"]),
		clickID:    metadataClickID(o["metadata"]),
	}
	if live, ok := o["livemode"].(bool); ok {
		test := !live
		b.test = &test
	}
	switch o["object"] {
	case "payment_intent":
		raw := lowerStatus(o["status"])
		status, known := stripeIntentStatus[raw]
		if !known && strings.HasPrefix(raw, "requires_") {
			status, known = PaymentStatusPending, true
		}
		b.reference = textOf(o["id"])
		if !known || b.reference == "" {
			return nil
		}
		b.status = status
		amount := o["amount"]
		if received, ok := readDecimal(o["amount_received"]); ok && received.digits != "0" {
			amount = o["amount_received"]
		}
		b.amount = amountText(amount, shift)
		return b
	case "checkout.session":
		paymentStatus := lowerStatus(o["payment_status"])
		if paymentStatus == "no_payment_required" {
			return nil
		}
		switch {
		case paymentStatus == "paid":
			b.status = PaymentStatusSuccess
		case o["status"] == "expired":
			b.status = PaymentStatusFailed
		default:
			b.status = PaymentStatusPending
		}
		sessionID := textOf(o["id"])
		intent := o["payment_intent"]
		if expanded, ok := intent.(map[string]any); ok {
			intent = expanded["id"]
		}
		b.reference = textOf(intent)
		if b.reference == "" {
			b.reference = sessionID
		}
		if b.reference == "" {
			return nil
		}
		b.aliases = aliasList(b.reference, sessionID, o["client_reference_id"])
		b.amount = amountText(o["amount_total"], shift)
		return b
	}
	return nil
}
