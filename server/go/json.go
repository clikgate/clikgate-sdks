package clikgate

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
)

// Params is a set of wire fields with their wire (snake_case) names, for the calls that take raw fields
// (conversions, links, the "extra" of a goal). A nil value is sent as JSON null: PATCH uses it to clear a field.
// Leave a key out to leave the field unset.
//
//	client.Links.Update(ctx, "lnk_…", clikgate.Params{"destination_url": "https://example.com", "expires_at": nil})
type Params map[string]any

// decodeJSON reads JSON into v. Numbers that land in an `any` become json.Number, never float64, so amounts and
// large integers keep every digit.
func decodeJSON(data []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	if err := dec.Decode(v); err != nil {
		return err
	}
	// Nothing but white space may follow the value.
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return errors.New("clikgate: extra data after the JSON value")
	}
	return nil
}

// decodeAny reads any JSON value (objects become map[string]any, numbers json.Number).
func decodeAny(data []byte) (any, error) {
	var v any
	if err := decodeJSON(data, &v); err != nil {
		return nil, err
	}
	return v, nil
}

// encodeJSON writes v as compact JSON without HTML escaping (so "<" stays "<").
func encodeJSON(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}

// rawObject is embedded in every model: it keeps the JSON the API sent, so fields this SDK version doesn't know
// are never lost (forward compatibility), and MarshalJSON can give the wire object back unchanged.
type rawObject struct {
	raw json.RawMessage
}

// RawJSON is the object exactly as the API sent it, including fields this SDK version doesn't know.
func (r rawObject) RawJSON() json.RawMessage { return r.raw }

// keep stores a copy of the JSON the model was read from.
func (r *rawObject) keep(data []byte) {
	r.raw = append(json.RawMessage(nil), data...)
}

// String is a helper for optional string fields: clikgate.String("Ada").
func String(v string) *string { return &v }

// Bool is a helper for optional boolean fields: clikgate.Bool(true).
func Bool(v bool) *bool { return &v }

// Int is a helper for optional integer fields: clikgate.Int(50).
func Int(v int) *int { return &v }

// Int64 is a helper for optional 64-bit integer fields: clikgate.Int64(150000).
func Int64(v int64) *int64 { return &v }

// Ptr returns a pointer to a copy of v, for optional fields of any type where "not given" (nil) differs from
// the zero value:
//
//	opts := clikgate.GoalOptions{Reference: "T123456", Provider: clikgate.Ptr(clikgate.ProviderPaystack)}
func Ptr[T any](v T) *T { return &v }

// readModel is the body of every model's UnmarshalJSON: it reads the fields into p (the model seen as a plain
// struct, so this function isn't called again) and keeps the JSON in r.
func readModel[P any](data []byte, p *P, r *rawObject) error {
	if err := decodeJSON(data, p); err != nil {
		return err
	}
	r.keep(data)
	return nil
}

// writeModel is the body of every model's MarshalJSON: the JSON the API sent when there is one, else the fields.
func writeModel[P any](r rawObject, p P) ([]byte, error) {
	if r.raw != nil {
		return r.raw, nil
	}
	return encodeJSON(p)
}
