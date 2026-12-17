package clikgate

import (
	"context"

	"github.com/clikgate/clikgate-go/api"
)

// conversionBody copies the caller's params into a request body and formats "value" as money (SPEC 8). A key
// whose value is nil is sent as JSON null, as for every Params.
func conversionBody(params Params) (map[string]any, error) {
	body := make(map[string]any, len(params))
	for k, v := range params {
		body[k] = v
	}
	if v, ok := body["value"]; ok && v != nil {
		s, err := FormatValue(v)
		if err != nil {
			return nil, err
		}
		body["value"] = s
	}
	return body, nil
}

// Create reports a conversion (POST /v1/conversions), the older API: new integrations use goals. Params uses
// the API's field names (external_id, click_id, goal, value, currency, …); "value" is money (a decimal string,
// Money or an integer; never a float).
//
// In private mode only external_id, goal, click_id, code, reference, value, currency, provider, is_first,
// occurred_at, consent, kept_by, browser_engine, platform and the hashed identifiers are allowed.
//
// With "goal" set to a Payment goal this is a trusted payment confirmation: send "provider" and the payment
// reference ("external_id"). The answer is then a goal event: Conversion.IsGoalEvent tells, and
// Conversion.AsGoalEvent reads it.
//
//	conv, err := client.Conversions.Create(ctx, clikgate.Params{
//		"external_id": "ORD-1001",
//		"click_id":    clickID,
//		"goal":        "order_paid",
//		"value":       "1500.50",
//		"currency":    "NGN",
//	})
func (s *ConversionsService) Create(ctx context.Context, params Params, reqOpts ...RequestOption) (*Conversion, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	body, err := conversionBody(params)
	if err != nil {
		return nil, err
	}
	if err := checkHashedFields(body); err != nil {
		return nil, err
	}
	if s.c.guardState(ctx).guard {
		if err := guardPayload(guardConversion, body); err != nil {
			return nil, err
		}
	}
	call := &api.Call{Method: "POST", Path: "/v1/conversions", Body: body}
	api.Apply(call, reqOpts)
	res, err := s.c.req.Do(ctx, call)
	if err != nil {
		return nil, err
	}
	return decodeResult[Conversion](res)
}

// Reverse reverses a conversion, fully or partly (amount_minor). Params may hold amount_minor, reason (refused
// in private mode) and external_id; nil sends an empty body.
//
//	conv, err := client.Conversions.Reverse(ctx, "cnv_…", clikgate.Params{"amount_minor": 200000, "reason": "partial refund"})
func (s *ConversionsService) Reverse(ctx context.Context, id string, params Params, reqOpts ...RequestOption) (*Conversion, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	body, err := conversionBody(params)
	if err != nil {
		return nil, err
	}
	if s.c.guardState(ctx).guard {
		if err := guardPayload(guardReversal, body); err != nil {
			return nil, err
		}
	}
	if id == "" {
		return nil, localError("invalid_argument", "id must be a non-empty string.", "id")
	}
	call := &api.Call{Method: "POST", Path: "/v1/conversions/" + pathSegment(id) + "/reverse", Body: body}
	api.Apply(call, reqOpts)
	res, err := s.c.req.Do(ctx, call)
	if err != nil {
		return nil, err
	}
	return decodeResult[Conversion](res)
}
