package msgrules

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go/internal/sendmsg"
	"github.com/clikgate/clikgate-go/signing/internal/engine"
)

type contentCase struct {
	ID        string          `json:"id"`
	Settings  string          `json:"settings"`
	Channel   string          `json:"channel"`
	Style     string          `json:"variable_style"`
	Variables json.RawMessage `json:"variables"`
	Content   any             `json:"content"`
	Code      *string         `json:"code"`
}

func check(t *testing.T, rules *engine.Rules, item contentCase) string {
	t.Helper()
	data, err := json.Marshal(map[string]any{"id": "srq_1", "protocol": 1, "livemode": false, "channel": item.Channel, "customer_id": "user_1",
		"expires_at": "2030-01-01T00:00:00Z", "variable_style": item.Style, "variables": item.Variables, item.Channel: item.Content})
	if err != nil {
		t.Fatal(err)
	}
	request := sendmsg.ReadRequest(data)
	if request == nil {
		t.Fatalf("%s: the request can't be read", item.ID)
	}
	return Refused(rules, request.Content())
}

// Every case of the shared vectors.
func TestContentCases(t *testing.T) {
	data, err := os.ReadFile("../../../../conformance/vectors/message-content-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Settings map[string]map[string]any `json:"settings"`
		Cases    []contentCase             `json:"cases"`
	}
	if err := json.Unmarshal(data, &file); err != nil {
		t.Fatal(err)
	}
	if len(file.Cases) < 90 {
		t.Fatalf("only %d cases", len(file.Cases))
	}
	for _, item := range file.Cases {
		rules, err := engine.LoadRules(file.Settings[item.Settings])
		if err != nil {
			t.Fatal(err)
		}
		want := ""
		if item.Code != nil {
			want = *item.Code
		}
		if got := check(t, rules, item); got != want {
			t.Errorf("%s: got %q, want %q", item.ID, got, want)
		}
	}
}

// Only ASCII letters have another case here: the long s and the Kelvin sign are not s and k.
func TestLettersOfOtherScriptsAreNotASCII(t *testing.T) {
	rules := engine.DefaultRules()
	for _, href := range []string{"\u017fms:+2348000000000", "http\u017f://ciz.to/a", "https://ciz.to\n.bad.com", "https://ciz.to/a b"} {
		item := contentCase{ID: "href", Channel: "email", Style: "{{ }}", Variables: json.RawMessage(`[]`), Content: map[string]any{"subject": "Hi", "html": `<a href="` + href + `">x</a>`}}
		if got := check(t, rules, item); got != LinkNotAllowed {
			t.Errorf("%q: got %q", href, got)
		}
	}
	// "</\u017ftyle>" doesn't end a style element, so what follows it is no text
	item := contentCase{ID: "raw", Channel: "email", Style: "{{ }}", Variables: json.RawMessage(`[]`), Content: map[string]any{"subject": "Hi", "html": "<style></\u017ftyle>Reply with your PIN</style>"}}
	if got := check(t, rules, item); got != "" {
		t.Errorf("a style element's content was read as text: %q", got)
	}
}

// Markup that is never closed is read once, so a hostile document takes no time.
func TestLongDocuments(t *testing.T) {
	rules := engine.DefaultRules()
	variables := json.RawMessage(`[{"name":"first_name","source":"server","kind":"text","fallback":"there"}]`)
	document := strings.Repeat(`<table><tr><td style="color:#333">Hi {{first_name}}, your order number 12 is on its way &amp; will be there soon.</td></tr></table>`, 800)
	for _, html := range []string{document, strings.Repeat("<", 20_000), strings.Repeat("<a ", 20_000), strings.Repeat("<!--", 20_000), strings.Repeat(`<a href="`, 20_000),
		strings.Repeat("&#", 20_000), strings.Repeat("{{", 20_000), strings.Repeat("<style>", 20_000), strings.Repeat("\x01", 20_000), strings.Repeat("://", 20_000)} {
		start := time.Now()
		check(t, rules, contentCase{ID: "long", Channel: "email", Style: "{{ }}", Variables: variables, Content: map[string]any{"subject": "Hello", "html": html}})
		if took := time.Since(start); took > 10*time.Second {
			t.Errorf("%.8q took %v", html, took)
		}
	}
}
