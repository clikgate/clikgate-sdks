package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"math/big"
	"os"
	"strings"
	"testing"

	clikgate "github.com/clikgate/clikgate-go"
)

// TestConformance runs the whole suite against the mock server. It needs Node on the PATH, so it runs only when
// CLIKGATE_CONFORMANCE=1 (CI runs `go run ./internal/conformance` directly as well).
func TestConformance(t *testing.T) {
	if os.Getenv("CLIKGATE_CONFORMANCE") != "1" {
		t.Skip("set CLIKGATE_CONFORMANCE=1 to run the conformance suite (needs Node 18+)")
	}
	var out bytes.Buffer
	code := run(nil, &out)
	// The runner's output holds case IDs and the judge's messages; print only the summary lines here.
	for _, line := range strings.Split(out.String(), "\n") {
		if strings.HasPrefix(line, "conformance (go):") || strings.HasPrefix(line, "log scan (go):") || strings.HasPrefix(line, "FAIL ") {
			t.Log(line)
		}
	}
	if code != 0 {
		t.Fatalf("the conformance run failed (exit %d)", code)
	}
}

func TestArgumentEncodings(t *testing.T) {
	v, err := nativeValue("value", map[string]any{"$bigint": "9007199254740993"})
	if b, ok := v.(*big.Int); err != nil || !ok || b.String() != "9007199254740993" {
		t.Errorf("$bigint must become a *big.Int")
	}
	v, err = nativeValue("value", map[string]any{"$decimal": "1500.50"})
	if m, ok := v.(clikgate.Money); err != nil || !ok || m != "1500.50" {
		t.Errorf("$decimal must become the string")
	}
	v, err = nativeValue("value", json.Number("2000000"))
	if n, ok := v.(int64); err != nil || !ok || n != 2000000 {
		t.Errorf("a JSON integer must become an int64")
	}
	if _, err = nativeValue("value", map[string]any{"$float": json.Number("0.1")}); err == nil {
		t.Errorf("$float has no Go form and must be an error, not a silent skip")
	}
	d, err := dateArg("occurred_at", map[string]any{"$datetime": "2026-10-23T09:12:00Z"})
	if err != nil || d != "2026-10-23T09:12:00Z" {
		t.Errorf("$datetime must pass through clikgate.Time")
	}
	b, err := bytesArg("raw_body", map[string]any{"$bytes_base64": "aGk="})
	if err != nil || string(b) != "hi" {
		t.Errorf("$bytes_base64 must become the bytes")
	}
	if p := optString(map[string]any{"label": ""}, "label"); p == nil || *p != "" {
		t.Errorf("an explicit empty string must stay distinct from a missing one")
	}
	if p := optString(map[string]any{"label": nil}, "label"); p != nil {
		t.Errorf("null must read as not given")
	}
}

func TestErrorOutcome(t *testing.T) {
	out := errorOutcome(errors.New("plain"))
	if out["class"] != "Error" || out["code"] != nil {
		t.Errorf("a plain error must be reported with the class Error")
	}
	retry := 7
	e := &clikgate.Error{Kind: clikgate.KindRateLimit, Code: "rate_limit_exceeded", HTTPStatus: 429, RetryAfter: &retry}
	out = errorOutcome(e)
	if out["class"] != "RateLimitError" || out["http_status"] != 429 || out["retry_after"] != 7 || out["param"] != nil {
		t.Errorf("a clikgate error must map to the ErrorOutcome fields")
	}
}

func TestPersonalValues(t *testing.T) {
	c := runnerCase{Steps: []runnerStep{{Call: "x", Args: map[string]any{
		"customer_id": "user-42",
		"rows":        []any{map[string]any{"customer_id": "user-43"}},
		"reference":   "ORD-1",
	}}}}
	got := strings.Join(personalValues(c), ",")
	if got != "user-42,user-43" {
		t.Errorf("personal values: got %d values", len(personalValues(c)))
	}
}
