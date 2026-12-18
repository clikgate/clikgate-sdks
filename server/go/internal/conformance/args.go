package main

// Reading step arguments into Go values. The argument encodings (README, "Argument encodings") map to Go as:
// {"$decimal": s} is the string (clikgate.Money), {"$bigint": s} a *big.Int, {"$datetime": s} a time.Time passed
// as clikgate.Time(t), {"$bytes_base64": s} a []byte. Go has no float money input, so {"$float": …} cases are not
// listed for Go. An argument the runner can't express is an error, so the case fails instead of being skipped.

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"time"

	clikgate "github.com/clikgate/clikgate-go"
)

// errArg is the error for an argument the Go runner can't turn into a Go value.
func errArg(name string) error {
	return fmt.Errorf("runner: the argument %q has a form the Go runner can't express", name)
}

// str reads a string argument ("" when absent, null or not a string).
func str(a map[string]any, k string) string {
	s, _ := a[k].(string)
	return s
}

// optString reads an optional string argument: nil when absent or null, else a pointer (even to "").
func optString(a map[string]any, k string) *string {
	s, ok := a[k].(string)
	if !ok {
		return nil
	}
	return &s
}

// exportColumns reads export columns (nil when absent).
func exportColumns(v any) []clikgate.ExportColumn {
	list := stringList(v)
	if list == nil {
		return nil
	}
	out := make([]clikgate.ExportColumn, len(list))
	for i, c := range list {
		out[i] = clikgate.ExportColumn(c)
	}
	return out
}

// stringList reads a list of strings (nil when absent, null or not a list).
func stringList(v any) []string {
	list, ok := v.([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(list))
	for _, item := range list {
		s, _ := item.(string)
		out = append(out, s)
	}
	return out
}

// intArg reads an integer argument (0 when absent).
func intArg(a map[string]any, k string) int {
	return int(intOf(a[k]))
}

// has reports whether the key is present, even with a null value.
func has(a map[string]any, k string) bool {
	_, ok := a[k]
	return ok
}

// encoded reads a single-key encoding object ({"$decimal": "1.5"}) and returns its key and text.
func encoded(v any) (key, text string, ok bool) {
	m, isMap := v.(map[string]any)
	if !isMap || len(m) != 1 {
		return "", "", false
	}
	for k, val := range m {
		if strings.HasPrefix(k, "$") {
			text, isText := val.(string)
			return k, text, isText
		}
	}
	return "", "", false
}

// parseDateTime reads the text of a {"$datetime": …} encoding.
func parseDateTime(s string) (time.Time, error) {
	return time.Parse(time.RFC3339Nano, s)
}

// dateArg reads a date-time argument: a plain string or {"$datetime": …}.
func dateArg(name string, v any) (clikgate.DateTime, error) {
	switch t := v.(type) {
	case nil:
		return "", nil
	case string:
		return clikgate.DateTime(t), nil
	}
	if key, text, ok := encoded(v); ok && key == "$datetime" {
		parsed, err := parseDateTime(text)
		if err != nil {
			return "", errArg(name)
		}
		return clikgate.Time(parsed), nil
	}
	return "", errArg(name)
}

// moneyArg reads a money argument: a string, a JSON integer, {"$decimal": …} or {"$bigint": …}.
func moneyArg(name string, v any) (clikgate.Money, error) {
	switch x := v.(type) {
	case nil:
		return "", nil
	case string:
		return clikgate.Money(x), nil
	case json.Number:
		n, err := x.Int64()
		if err != nil {
			return "", errArg(name)
		}
		return clikgate.MoneyInt(n), nil
	}
	if key, text, ok := encoded(v); ok {
		switch key {
		case "$decimal":
			return clikgate.Money(text), nil
		case "$bigint":
			n, ok := new(big.Int).SetString(text, 10)
			if !ok {
				return "", errArg(name)
			}
			return clikgate.MoneyBig(n), nil
		}
	}
	return "", errArg(name)
}

// nativeValue turns an argument into the Go value FormatValue and Params take: a JSON integer is an int64,
// {"$decimal": …} a clikgate.Money, {"$bigint": …} a *big.Int, {"$datetime": …} a clikgate.DateTime; lists and
// objects are converted inside.
func nativeValue(name string, v any) (any, error) {
	switch x := v.(type) {
	case json.Number:
		n, err := x.Int64()
		if err != nil {
			return nil, errArg(name)
		}
		return n, nil
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			conv, err := nativeValue(name, item)
			if err != nil {
				return nil, err
			}
			out[i] = conv
		}
		return out, nil
	case map[string]any:
		if key, text, ok := encoded(x); ok {
			switch key {
			case "$decimal":
				return clikgate.Money(text), nil
			case "$bigint":
				n, ok := new(big.Int).SetString(text, 10)
				if !ok {
					return nil, errArg(name)
				}
				return n, nil
			case "$datetime":
				parsed, err := parseDateTime(text)
				if err != nil {
					return nil, errArg(name)
				}
				return clikgate.Time(parsed), nil
			}
			return nil, errArg(name)
		}
		out := make(map[string]any, len(x))
		for k, item := range x {
			conv, err := nativeValue(name, item)
			if err != nil {
				return nil, err
			}
			out[k] = conv
		}
		return out, nil
	}
	return v, nil
}

// paramsArg reads a raw wire params object (links, conversions) with its encodings turned into Go values. A
// null value stays nil, which clikgate sends as JSON null.
func paramsArg(name string, v any) (clikgate.Params, error) {
	m, ok := v.(map[string]any)
	if !ok {
		return nil, nil
	}
	conv, err := nativeValue(name, m)
	if err != nil {
		return nil, err
	}
	return clikgate.Params(conv.(map[string]any)), nil
}

// bytesArg reads a body: a string or {"$bytes_base64": …}.
func bytesArg(name string, v any) ([]byte, error) {
	if s, ok := v.(string); ok {
		return []byte(s), nil
	}
	if key, text, ok := encoded(v); ok && key == "$bytes_base64" {
		data, err := base64.StdEncoding.DecodeString(text)
		if err != nil {
			return nil, errArg(name)
		}
		return data, nil
	}
	return nil, errArg(name)
}

// stringField checks that the named arguments, when present and not null, are strings: Go's string fields can't
// hold another JSON type.
func stringFields(a map[string]any, names ...string) error {
	for _, k := range names {
		if v, ok := a[k]; ok && v != nil {
			if _, isText := v.(string); !isText {
				return errArg(k)
			}
		}
	}
	return nil
}

// goalOptionsArg reads goal options from step arguments.
func goalOptionsArg(a map[string]any) (clikgate.GoalOptions, error) {
	var o clikgate.GoalOptions
	if err := stringFields(a, "key", "goal", "reference", "click_id", "code", "currency", "provider", "label",
		"kept_by", "browser_engine", "platform", "hashed_email", "hashed_phone_e164", "hashed_phone_digits"); err != nil {
		return o, err
	}
	o.Reference = str(a, "reference")
	o.ClickID = str(a, "click_id")
	o.Code = str(a, "code")
	o.Currency = str(a, "currency")
	if p := optString(a, "provider"); p != nil {
		o.Provider = clikgate.Ptr(clikgate.Provider(*p))
	}
	o.Label = str(a, "label")
	o.KeptBy = str(a, "kept_by")
	o.BrowserEngine = str(a, "browser_engine")
	o.Platform = str(a, "platform")
	o.HashedEmail = str(a, "hashed_email")
	o.HashedPhoneE164 = str(a, "hashed_phone_e164")
	o.HashedPhoneDigits = str(a, "hashed_phone_digits")
	if v, ok := a["is_first"]; ok && v != nil {
		b, isBool := v.(bool)
		if !isBool {
			return o, errArg("is_first")
		}
		o.IsFirst = &b
	}
	var err error
	if o.OccurredAt, err = dateArg("occurred_at", a["occurred_at"]); err != nil {
		return o, err
	}
	if o.Value, err = moneyArg("value", a["value"]); err != nil {
		return o, err
	}
	for _, k := range []string{"metadata", "consent", "extra"} {
		v, ok := a[k]
		if !ok || v == nil {
			continue
		}
		m, isMap := v.(map[string]any)
		if !isMap {
			return o, errArg(k)
		}
		switch k {
		case "metadata":
			o.Metadata = m
		case "consent":
			o.Consent = m
		case "extra":
			extra, err := paramsArg(k, m)
			if err != nil {
				return o, err
			}
			o.Extra = extra
		}
	}
	return o, nil
}

// cookieOptionsArg reads days, secure and domain.
func cookieOptionsArg(a map[string]any) clikgate.CookieOptions {
	var o clikgate.CookieOptions
	o.Days = intArg(a, "days")
	if s, ok := a["secure"].(bool); ok {
		o.Secure = &s
	}
	o.Domain = str(a, "domain")
	return o
}

// requestArg builds an *http.Request from the suite's {method, url, headers, body}. url may be a path; header
// names are in any case, and a Host header sets the request's host.
func requestArg(v any) *http.Request {
	m, _ := v.(map[string]any)
	method := str(m, "method")
	if method == "" {
		method = http.MethodGet
	}
	req := httptest.NewRequest(method, str(m, "url"), strings.NewReader(str(m, "body")))
	headers, _ := m["headers"].(map[string]any)
	for name, val := range headers {
		var values []string
		switch x := val.(type) {
		case string:
			values = append(values, x)
		case []any:
			for _, s := range x {
				values = append(values, fmt.Sprint(s))
			}
		}
		for _, s := range values {
			if strings.EqualFold(name, "host") {
				req.Host = s
				continue
			}
			req.Header.Add(name, s)
		}
	}
	return req
}
