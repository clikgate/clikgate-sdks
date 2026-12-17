package clikgate

import (
	"context"
	"regexp"
	"strings"

	"github.com/clikgate/clikgate-go/api"
)

// GoalOptions describes one goal event. Only Reference is required. A field left at its zero value ("" or nil) is
// not sent.
//
// Value is Money, a string type, so it can't be given a float64 by mistake (a float can't hold every amount
// exactly): write the amount as a decimal string ("1500.50") or use clikgate.MoneyInt.
//
//	clikgate.GoalOptions{
//		Reference: "APP-55231",
//		ClickID:   clickID,
//		Value:     "2000000", // ₦2,000,000 in normal units
//		Currency:  "NGN",
//	}
type GoalOptions struct {
	// Reference is your own unique ID for this event (application number, order ID, payment reference), 1 to 128
	// characters. Required. Clikgate counts a goal once per goal and reference, however often it is sent.
	Reference string
	// ClickID is the Clikgate click ID you kept (clk_…), e.g. from client.ClickIDs.FromRequest(r).
	ClickID string
	// Code is an offline or creator code, instead of a click ID (never both).
	Code string
	// Value is the amount in normal units ("2000000" for ₦2,000,000), as a decimal string.
	Value Money
	// Currency is an ISO 4217 code ("NGN"); without it the goal's default currency is used.
	Currency string
	// Provider is the payment gateway of a Payment goal, with Reference = the payment reference. nil means not
	// given; use clikgate.Ptr(clikgate.ProviderPaystack), or clikgate.Ptr(clikgate.Provider("newgateway")) for a
	// gateway added after this SDK release. A pointer to "" is refused (invalid_provider).
	Provider *Provider
	// IsFirst is your statement that this is the customer's first such event (from your server, this is what
	// counts a new customer). nil means not given; use clikgate.Bool(true).
	IsFirst *bool
	// OccurredAt is when it happened: clikgate.Time(t) or RFC 3339 text. Default: now, on the server.
	OccurredAt DateTime
	// Metadata is up to 8 KB of your own data. Refused in private mode.
	Metadata map[string]any
	// Consent holds the consent signals (analytics, attribution, ad_user_data, ad_personalization). Allowed in
	// private mode.
	Consent map[string]any
	// Label is the person's label your team sees instead of the click ID (1 to 80 characters; Growth plan and
	// up). "" sends nothing; to clear a label, use client.People or Extra: clikgate.Params{"label": ""}.
	Label string
	// KeptBy is how the click ID was kept: server_cookie, script_cookie, form, payment_metadata or unknown.
	// client.ClickIDs.Context(r) sets it.
	KeptBy string
	// BrowserEngine is the visitor's browser engine: webkit_ios, safari_mac, chromium, gecko or other.
	BrowserEngine string
	// Platform is the visitor's platform: ios, android, macos, windows, linux or other.
	Platform string
	// HashedEmail is your own SHA-256 of the customer's email, trimmed and lowercased, as 64 lowercase hex
	// characters, for ad network matching. Make it with clikgate.HashForAds. In private mode, hash on your own
	// server: Clikgate never hashes for you there.
	HashedEmail string
	// HashedPhoneE164 is the SHA-256 of the phone in E.164 with the + (clikgate.HashForAds).
	HashedPhoneE164 string
	// HashedPhoneDigits is the SHA-256 of the phone digits with the country code, no + (clikgate.HashForAds).
	HashedPhoneDigits string
	// Extra holds more wire fields, sent as they are (for fields added after this SDK release). They are merged
	// last and checked by the private-mode guard. Keys with a nil value are not sent.
	Extra Params
}

// BatchEvent is one event of Goals.SendBatch: the goal key plus its options.
//
//	clikgate.BatchEvent{Goal: "order_paid", GoalOptions: clikgate.GoalOptions{Reference: "ORD-1001", Value: "1500.50"}}
type BatchEvent struct {
	// Goal is the goal key, e.g. "order_paid".
	Goal string
	GoalOptions
}

// ReverseOptions are the options of Goals.Reverse.
type ReverseOptions struct {
	// Value is the amount reversed, for a partial reversal. "" reverses the whole event.
	Value Money
	// Reason says why, in free text. Refused in private mode.
	Reason string
}

var (
	goalKeyPattern   = regexp.MustCompile(`^[a-z][a-z0-9_]{1,39}$`)
	providerPattern  = regexp.MustCompile(`^[a-z][a-z0-9_]{1,29}$`)
	sha256HexPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// The allowed values of the visitor context fields (SPEC 9.1, 13.1).
var (
	keptByValues        = []string{"server_cookie", "script_cookie", "form", "payment_metadata", "unknown"}
	browserEngineValues = []string{"webkit_ios", "safari_mac", "chromium", "gecko", "other"}
	platformValues      = []string{"ios", "android", "macos", "windows", "linux", "other"}
)

// hashedFields are the wire names of the ad-matching hashes.
var hashedFields = []string{"hashed_email", "hashed_phone_e164", "hashed_phone_digits"}

// checkGoalKey refuses a key that isn't snake_case, 2 to 40 characters, starting with a letter.
func checkGoalKey(key string) error {
	if !goalKeyPattern.MatchString(key) {
		return localError("invalid_goal_key", `Goal keys are snake_case, 2-40 characters, starting with a letter (e.g. "account_opened").`, "goal")
	}
	return nil
}

// checkReference refuses a reference that is empty or longer than 128 characters.
func checkReference(reference string) error {
	if n := utf16Length(reference); n < 1 || n > 128 {
		return localError("invalid_reference", "reference is required: your own unique ID for this event, 1-128 characters.", "reference")
	}
	return nil
}

// utf16Length counts characters as JavaScript does (characters outside the Basic Multilingual Plane count as
// two), so a reference the API accepts is accepted here too.
func utf16Length(s string) int {
	n := 0
	for _, r := range s {
		if r >= 0x10000 {
			n += 2
		} else {
			n++
		}
	}
	return n
}

// checkOneOf refuses a value that isn't in the list ("" means not given).
func checkOneOf(field, value string, allowed []string) error {
	if value == "" {
		return nil
	}
	for _, a := range allowed {
		if a == value {
			return nil
		}
	}
	return localError("invalid_argument", field+" must be one of "+strings.Join(allowed, ", ")+".", field)
}

// checkHashedFields refuses a hashed identifier that isn't 64 lowercase hex characters. The value is never echoed.
func checkHashedFields(wire map[string]any) error {
	for _, field := range hashedFields {
		v, ok := wire[field]
		if !ok || v == nil {
			continue
		}
		s, isString := v.(string)
		if !isString || !sha256HexPattern.MatchString(s) {
			return localError("invalid_hashed_identifier", field+" must be a SHA-256 hash as 64 lowercase hex characters (use clikgate.HashForAds).", field)
		}
	}
	return nil
}

// buildGoalWire checks a goal's options and builds its wire object (SPEC 9.1, step 1: local validation). Only
// fields that are set are put in the object.
func buildGoalWire(key string, o GoalOptions) (map[string]any, error) {
	if err := checkGoalKey(key); err != nil {
		return nil, err
	}
	if err := checkReference(o.Reference); err != nil {
		return nil, err
	}
	if o.ClickID != "" && o.Code != "" {
		return nil, localError("click_id_and_code", "Send either ClickID or Code, not both.", "code")
	}
	if o.Provider != nil && !providerPattern.MatchString(string(*o.Provider)) {
		return nil, localError("invalid_provider", `provider must be a provider key such as "paystack" or "stripe" (lower case; see Provider).`, "provider")
	}
	if err := checkOneOf("kept_by", o.KeptBy, keptByValues); err != nil {
		return nil, err
	}
	if err := checkOneOf("browser_engine", o.BrowserEngine, browserEngineValues); err != nil {
		return nil, err
	}
	if err := checkOneOf("platform", o.Platform, platformValues); err != nil {
		return nil, err
	}
	value, hasValue, err := formatMoney(o.Value, "value")
	if err != nil {
		return nil, err
	}

	wire := map[string]any{"goal": key, "reference": o.Reference}
	setString := func(name, v string) {
		if v != "" {
			wire[name] = v
		}
	}
	setString("click_id", o.ClickID)
	setString("code", o.Code)
	if hasValue {
		wire["value"] = value
	}
	setString("currency", o.Currency)
	if o.Provider != nil {
		wire["provider"] = string(*o.Provider)
	}
	if o.IsFirst != nil {
		wire["is_first"] = *o.IsFirst
	}
	setString("label", o.Label)
	setString("kept_by", o.KeptBy)
	setString("browser_engine", o.BrowserEngine)
	setString("platform", o.Platform)
	setString("hashed_email", o.HashedEmail)
	setString("hashed_phone_e164", o.HashedPhoneE164)
	setString("hashed_phone_digits", o.HashedPhoneDigits)
	setString("occurred_at", string(o.OccurredAt))
	if o.Metadata != nil {
		wire["metadata"] = o.Metadata
	}
	if o.Consent != nil {
		wire["consent"] = o.Consent
	}
	for k, v := range o.Extra {
		if v == nil {
			delete(wire, k)
			continue
		}
		wire[k] = v
	}
	if err := checkHashedFields(wire); err != nil {
		return nil, err
	}
	return wire, nil
}

// wireString reads a string field of a wire object ("" when absent).
func wireString(wire map[string]any, key string) string {
	s, _ := wire[key].(string)
	return s
}

// goalWarnings logs the config-based warnings of SPEC 12.3 (warn only; the event is still sent): an unknown goal,
// a value the goal doesn't take, a missing value it needs. Each (code, goal) pair is warned once per client.
func (c *Client) goalWarnings(state guardState, wire map[string]any) {
	if state.config == nil || c.privateMode != PrivateAuto {
		return
	}
	key := wireString(wire, "goal")
	_, hasValue := wire["value"]
	for _, g := range state.config.Goals {
		if g.Key != key {
			continue
		}
		if g.ValueMode == "none" && hasValue {
			c.log.WarnOnce(WarnValueNotAllowed, key, `The goal "`+key+`" takes no value.`)
		}
		if g.ValueMode == "required" && !hasValue {
			c.log.WarnOnce(WarnValueRequired, key, `The goal "`+key+`" needs a value.`)
		}
		return
	}
	c.log.WarnOnce(WarnUnknownGoal, key, `The goal "`+key+`" isn't defined for your organisation (it will be sent; the API decides).`)
}

// checkBeforeSend runs steps 2 and 3 of SPEC 9.1 on one wire event: the config warnings, then the private-mode
// guard (a PrivateModeFieldRejectedError when it refuses a field).
func (c *Client) checkBeforeSend(state guardState, wire map[string]any) error {
	c.goalWarnings(state, wire)
	if state.guard {
		return guardPayload(guardGoal, wire)
	}
	return nil
}

// withIndex sets the event's position on an InvalidRequestError (or a PrivateModeFieldRejectedError) of a batch.
func withIndex(err error, index int) error {
	e := asError(err)
	if e.Kind != KindInvalidRequest && e.Kind != KindPrivateModeFieldRejected {
		return err
	}
	copied := *e
	copied.Index = &index
	return &copied
}

// Goal records a goal and never blocks on the network in the default Background mode: the event is checked, queued
// and sent in batches by one goroutine. In Sync mode it sends the event at once and waits (honouring ctx).
//
// Failures are passed to OnError (WithOnError) as a *SendFailure and logged; Goal returns the same *SendFailure,
// so you may ignore the result or look at it. When the background queue is full the oldest queued goal is dropped
// to make room: the event you gave is queued, and Goal returns a failure for the dropped one
// (errors.Is(err, clikgate.ErrQueueFull)). After Close, Goal returns a client_closed failure
// (errors.Is(err, clikgate.ErrClientClosed)).
//
// In a short-lived process (a serverless function), call Flush before returning.
//
//	err := client.Goal(ctx, "account_opened", clikgate.GoalOptions{
//		Reference: "APP-55231",
//		ClickID:   clickID,
//		Value:     "2000000",
//		Currency:  "NGN",
//	})
func (c *Client) Goal(ctx context.Context, key string, opts GoalOptions) error {
	if ctx == nil {
		ctx = context.Background()
	}
	shown := []EventRef{c.eventRef(key, opts.Reference)}
	if c.queue.isClosed() {
		return c.report(localError("client_closed", "This Clikgate client is closed.", ""), OperationGoal, shown, true)
	}
	wire, err := buildGoalWire(key, opts)
	if err != nil {
		return c.report(asError(err), OperationGoal, shown, true)
	}
	if c.sendMode == Sync {
		return c.sendGoalNow(ctx, wire, shown)
	}
	return c.queue.enqueue(wire)
}

// sendGoalNow is Goal in Sync mode: one POST /v1/goals/events, waiting for the answer.
func (c *Client) sendGoalNow(ctx context.Context, wire map[string]any, shown []EventRef) error {
	c.queue.syncSends.add()
	defer c.queue.syncSends.done()
	state := c.guardState(ctx)
	if err := c.checkBeforeSend(state, wire); err != nil {
		return c.report(asError(err), OperationGoal, shown, true)
	}
	_, err := c.req.Do(ctx, &api.Call{Method: "POST", Path: "/v1/goals/events", Body: wire})
	if err != nil {
		e := asError(err)
		c.noteRefusedGoal(wireString(wire, "goal"), e.Code)
		return c.report(e, OperationGoal, shown, true)
	}
	return nil
}

// Send sends one goal event and waits for the result. Each call has a random Idempotency-Key, reused across its
// retries; the API itself ignores a second event with the same goal and reference, so a resend never counts
// twice.
//
// The answer's Status is counted, waiting, refused or received: waiting and refused are results, not errors.
// Errors are *Error values: a local check (InvalidRequestError, HTTPStatus 0), the private-mode guard
// (PrivateModeFieldRejectedError), or the API's answer.
//
//	event, err := client.Goals.Send(ctx, "account_opened", clikgate.GoalOptions{
//		Reference: "APP-55231",
//		ClickID:   clickID,
//		Value:     "2000000",
//		Currency:  "NGN",
//	})
//	if err == nil && event.Status == GoalStatusCounted {
//		log.Print("counted")
//	}
func (s *GoalsService) Send(ctx context.Context, key string, opts GoalOptions, reqOpts ...RequestOption) (*GoalEvent, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	c := s.c
	wire, err := buildGoalWire(key, opts)
	if err != nil {
		return nil, err
	}
	if err := c.checkBeforeSend(c.guardState(ctx), wire); err != nil {
		return nil, err
	}
	call := &api.Call{Method: "POST", Path: "/v1/goals/events", Body: wire}
	api.Apply(call, reqOpts)
	res, err := c.req.Do(ctx, call)
	if err != nil {
		c.noteRefusedGoal(key, asError(err).Code)
		return nil, err
	}
	event, err := decodeResult[GoalEvent](res)
	if err != nil {
		return nil, err
	}
	if event != nil {
		c.noteRefusedGoal(key, event.Reason)
	}
	return event, nil
}

// SendBatch sends up to 500 goal events in one request. Every event is checked (and guarded in private mode)
// before anything is sent: the first one that fails is returned as an error with its Index set, and nothing is
// sent. Per-event failures in the answer are not errors: look at each item's OK.
//
//	result, err := client.Goals.SendBatch(ctx, []clikgate.BatchEvent{
//		{Goal: "order_paid", GoalOptions: clikgate.GoalOptions{Reference: "ORD-1001", Value: "1500.50", Currency: "NGN"}},
//		{Goal: "order_paid", GoalOptions: clikgate.GoalOptions{Reference: "ORD-1002", Value: "99.90"}},
//	})
//	if err == nil {
//		for _, item := range result.Data {
//			if !item.OK {
//				log.Printf("event %d failed", item.Index)
//			}
//		}
//	}
func (s *GoalsService) SendBatch(ctx context.Context, events []BatchEvent, reqOpts ...RequestOption) (*GoalBatchResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	c := s.c
	if len(events) == 0 {
		return nil, localError("batch_empty", "Send at least one event.", "events")
	}
	if len(events) > 500 {
		return nil, localError("batch_too_large", "A batch takes at most 500 events.", "events")
	}
	wires := make([]map[string]any, len(events))
	for i, e := range events {
		wire, err := buildGoalWire(e.Goal, e.GoalOptions)
		if err != nil {
			return nil, withIndex(err, i)
		}
		wires[i] = wire
	}
	state := c.guardState(ctx)
	for i, wire := range wires {
		if err := c.checkBeforeSend(state, wire); err != nil {
			return nil, withIndex(err, i)
		}
	}
	call := &api.Call{Method: "POST", Path: "/v1/goals/events/batch", Body: map[string]any{"events": wires}}
	api.Apply(call, reqOpts)
	res, err := c.req.Do(ctx, call)
	if err != nil {
		return nil, err
	}
	result, err := decodeResult[GoalBatchResult](res)
	if err != nil || result == nil {
		return result, err
	}
	for _, item := range result.Data {
		if item.Index < 0 || item.Index >= len(events) {
			continue
		}
		if item.OK {
			if item.GoalEvent != nil {
				c.noteRefusedGoal(events[item.Index].Goal, item.GoalEvent.Reason)
			}
			continue
		}
		code, _ := item.Error["code"].(string)
		c.noteRefusedGoal(events[item.Index].Goal, code)
	}
	return result, nil
}

// Reverse reverses a goal event, fully (no Value) or partly (a refund, a cancelled loan, a chargeback). The goal
// still counts; its reported value drops by the reversed amount. Each call has a random Idempotency-Key, because
// two identical partial refunds are legitimate.
//
//	client.Goals.Reverse(ctx, "loan_disbursed", "LN-2201", clikgate.ReverseOptions{})              // full
//	client.Goals.Reverse(ctx, "order_paid", "ORD-1001", clikgate.ReverseOptions{Value: "500"})    // partial
func (s *GoalsService) Reverse(ctx context.Context, key, reference string, opts ReverseOptions, reqOpts ...RequestOption) (*GoalEvent, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	c := s.c
	if err := checkGoalKey(key); err != nil {
		return nil, err
	}
	if err := checkReference(reference); err != nil {
		return nil, err
	}
	wire := map[string]any{"goal": key, "reference": reference}
	value, hasValue, err := formatMoney(opts.Value, "value")
	if err != nil {
		return nil, err
	}
	if hasValue {
		wire["value"] = value
	}
	if opts.Reason != "" {
		wire["reason"] = opts.Reason
	}
	if c.guardState(ctx).guard {
		if err := guardPayload(guardReversal, wire); err != nil {
			return nil, err
		}
	}
	call := &api.Call{Method: "POST", Path: "/v1/goals/events/reverse", Body: wire}
	api.Apply(call, reqOpts)
	res, err := c.req.Do(ctx, call)
	if err != nil {
		return nil, err
	}
	return decodeResult[GoalEvent](res)
}

// decodeResult reads a JSON answer into a model; an empty answer gives nil.
func decodeResult[T any](res *api.Result) (*T, error) {
	if res == nil || len(strings.TrimSpace(string(res.Body))) == 0 {
		return nil, nil
	}
	var v T
	if err := decodeJSON(res.Body, &v); err != nil {
		return nil, &Error{Kind: KindServer, Code: "invalid_response", Message: "The answer from Clikgate isn't the JSON this SDK expected.", HTTPStatus: res.Status, RequestID: res.Header.Get("X-Request-Id")}
	}
	return &v, nil
}
