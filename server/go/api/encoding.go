package api

// The small helpers the generated methods share: path and query encoding, reading answers, and writing bodies
// with explicit nulls. They are hand-written (not generated) so they can be read and tested on their own.

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Ptr returns a pointer to a copy of v, for optional fields of any type.
//
//	params := &api.ListLinksParams{Limit: api.Ptr(int64(25))}
func Ptr[T any](v T) *T { return &v }

// String returns a pointer to s, for optional text fields.
//
//	body := &api.UpdateLinkSchema{Title: api.String("Summer sale")}
func String(s string) *string { return &s }

// Int64 returns a pointer to n, for optional whole-number fields.
//
//	params := &api.ListLinksParams{Limit: api.Int64(25)}
func Int64(n int64) *int64 { return &n }

// Bool returns a pointer to b, for optional true/false fields (where false is different from "not set").
//
//	params := &api.ListLinksParams{OpensInApp: api.Bool(false)}
func Bool(b bool) *bool { return &b }

// pathSegment percent-encodes one path parameter: every byte except the RFC 3986 unreserved characters
// (A-Z, a-z, 0-9, "-", "_", ".", "~") becomes %XX, so "a/b c" is sent as "a%2Fb%20c".
func pathSegment(s string) string {
	const hexDigits = "0123456789ABCDEF"
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
			continue
		}
		b.WriteByte('%')
		b.WriteByte(hexDigits[c>>4])
		b.WriteByte(hexDigits[c&0x0f])
	}
	return b.String()
}

// queryPair is one query parameter.
type queryPair struct {
	key, value string
}

// query collects query parameters in the order they are added. A parameter that is not set is never added.
type query []queryPair

// addString adds a text value. An empty value is left out unless the parameter is required.
func (q *query) addString(key, value string, required bool) {
	if value == "" && !required {
		return
	}
	*q = append(*q, queryPair{key, value})
}

// addInt adds a whole number; nil is left out.
func (q *query) addInt(key string, value *int64) {
	if value != nil {
		*q = append(*q, queryPair{key, strconv.FormatInt(*value, 10)})
	}
}

// addBool adds true or false; nil is left out.
func (q *query) addBool(key string, value *bool) {
	if value != nil {
		*q = append(*q, queryPair{key, strconv.FormatBool(*value)})
	}
}

// addTime adds a time as RFC 3339 in UTC (milliseconds only when they aren't zero). The zero time is left out
// unless the parameter is required.
func (q *query) addTime(key string, value time.Time, required bool) {
	if value.IsZero() && !required {
		return
	}
	t := value.UTC().Truncate(time.Millisecond)
	layout := "2006-01-02T15:04:05Z"
	if t.Nanosecond() != 0 {
		layout = "2006-01-02T15:04:05.000Z"
	}
	*q = append(*q, queryPair{key, t.Format(layout)})
}

// addStrings adds a list by repeating the key: tag=a&tag=b.
func (q *query) addStrings(key string, values []string) {
	for _, v := range values {
		*q = append(*q, queryPair{key, v})
	}
}

// addMap adds a map as key[name]=value, one parameter per entry, in key order (so the query is the same every
// time): metadata[seller_id]=sel_ada.
func (q *query) addMap(key string, values map[string]string) {
	names := make([]string, 0, len(values))
	for name := range values {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		*q = append(*q, queryPair{key + "[" + name + "]", values[name]})
	}
}

// encode writes the query as key=value&… with keys and values percent-encoded (a space becomes %20).
func (q query) encode() string {
	parts := make([]string, 0, len(q))
	for _, p := range q {
		parts = append(parts, escapeQuery(p.key)+"="+escapeQuery(p.value))
	}
	return strings.Join(parts, "&")
}

// escapeQuery percent-encodes one key or value of a query.
func escapeQuery(s string) string {
	return strings.ReplaceAll(url.QueryEscape(s), "+", "%20")
}

// errBadAnswer is returned when a successful answer isn't the JSON the operation documents. It never repeats
// the answer itself (it may hold personal data).
var errBadAnswer = errors.New("clikgate: the API's answer couldn't be read as the documented JSON")

// decodeAs reads a JSON answer into a T. Numbers are read with UseNumber, so a number inside an `any` value
// becomes a json.Number (never a float64). Fields this SDK release doesn't know are ignored. An empty answer
// gives T's zero value.
func decodeAs[T any](res *Result) (T, error) {
	var out T
	if res == nil || len(bytes.TrimSpace(res.Body)) == 0 {
		return out, nil
	}
	dec := json.NewDecoder(bytes.NewReader(res.Body))
	dec.UseNumber()
	if err := dec.Decode(&out); err != nil {
		var zero T
		var typeErr *json.UnmarshalTypeError
		if errors.As(err, &typeErr) {
			// The type error names the field and the Go type, never the value.
			return zero, errors.New(errBadAnswer.Error() + " (field " + typeErr.Field + ")")
		}
		return zero, errBadAnswer
	}
	return out, nil
}

// marshalWithNulls writes v as a JSON object and then sets every name in nulls to null. Request bodies use it
// for SendNull: a field that is nil is left out (unchanged on the server), a field named in SendNull is sent
// as null (cleared on the server).
func marshalWithNulls(v any, nulls []string) ([]byte, error) {
	data, err := encode(v)
	if err != nil || len(nulls) == 0 {
		return data, err
	}
	fields := map[string]json.RawMessage{}
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, err
	}
	for _, name := range nulls {
		fields[name] = json.RawMessage("null")
	}
	return encode(fields)
}

// encode writes compact JSON without HTML escaping (so "<" stays "<", as the rest of the SDK sends it).
func encode(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}
