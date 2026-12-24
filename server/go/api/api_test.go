package api

import (
	"context"
	"encoding/json"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fakeRequester records the calls it gets and answers with a fixed result.
type fakeRequester struct {
	calls  []*Call
	status int
	body   string
	err    error
}

func (f *fakeRequester) Do(_ context.Context, call *Call) (*Result, error) {
	f.calls = append(f.calls, call)
	if f.err != nil {
		return nil, f.err
	}
	status := f.status
	if status == 0 {
		status = http.StatusOK
	}
	return &Result{Status: status, Header: http.Header{"Content-Type": {"application/json"}}, Body: []byte(f.body)}, nil
}

// last is the one call the test made.
func (f *fakeRequester) last(t *testing.T) *Call {
	t.Helper()
	if len(f.calls) != 1 {
		t.Fatalf("expected 1 call, got %d", len(f.calls))
	}
	return f.calls[0]
}

// bodyJSON is the JSON a call's body is sent as (the requester encodes Body with encoding/json).
func bodyJSON(t *testing.T, call *Call) string {
	t.Helper()
	data, err := encode(call.Body)
	if err != nil {
		t.Fatalf("body doesn't encode: %v", err)
	}
	return string(data)
}

func TestPathParametersArePercentEncoded(t *testing.T) {
	f := &fakeRequester{body: `{"id":"lnk_1"}`}
	c := NewClient(f)
	if _, err := c.Links.FetchLink(context.Background(), "lnk a/b?c=d&é~._-"); err != nil {
		t.Fatal(err)
	}
	call := f.last(t)
	if call.Method != "GET" {
		t.Errorf("method %q", call.Method)
	}
	if want := "/v1/links/lnk%20a%2Fb%3Fc%3Dd%26%C3%A9~._-"; call.Path != want {
		t.Errorf("path %q, want %q", call.Path, want)
	}
	if call.RawQuery != "" || call.Body != nil {
		t.Error("a GET without params sends no query and no body")
	}
}

func TestQueryEncoding(t *testing.T) {
	f := &fakeRequester{body: `{"object":"list","data":[],"has_more":false}`}
	c := NewClient(f)
	params := &ListLinksParams{
		Status:      "active",
		Tag:         "summer sale",
		CreatedFrom: time.Date(2026, 10, 23, 10, 12, 0, 250_000_000, time.FixedZone("WAT", 3600)),
		OpensInApp:  Bool(false),
		Limit:       Int64(25),
		Metadata:    map[string]string{"seller_id": "sel_ada", "a&b": "x y"},
	}
	if _, err := c.Links.ListLinks(context.Background(), params); err != nil {
		t.Fatal(err)
	}
	want := "status=active&tag=summer%20sale&created_from=2026-10-23T09%3A12%3A00.250Z&opens_in_app=false&limit=25" +
		"&metadata%5Ba%26b%5D=x%20y&metadata%5Bseller_id%5D=sel_ada"
	if got := f.last(t).RawQuery; got != want {
		t.Errorf("query\n got %s\nwant %s", got, want)
	}
}

func TestQueryLeavesUnsetParametersOut(t *testing.T) {
	f := &fakeRequester{body: `{"object":"list","data":[],"has_more":false}`}
	c := NewClient(f)
	if _, err := c.Links.ListLinks(context.Background(), &ListLinksParams{}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Links.ListLinks(context.Background(), nil); err != nil {
		t.Fatal(err)
	}
	for i, call := range f.calls {
		if call.RawQuery != "" {
			t.Errorf("call %d sent a query for unset parameters", i)
		}
	}
}

func TestQueryHelpers(t *testing.T) {
	var q query
	q.addStrings("tag", []string{"a", "b c"})
	q.addString("empty", "", false)
	q.addString("required", "", true)
	q.addTime("since", time.Time{}, false)
	q.addTime("at", time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC), true)
	q.addBool("yes", Bool(true))
	q.addInt("zero", Int64(0))
	q.addInt("unset", nil)
	want := "tag=a&tag=b%20c&required=&at=2026-01-02T03%3A04%3A05Z&yes=true&zero=0"
	if got := q.encode(); got != want {
		t.Errorf("query\n got %s\nwant %s", got, want)
	}
}

func TestPostCarriesBodyAndOptionsToTheRequester(t *testing.T) {
	f := &fakeRequester{status: http.StatusCreated, body: `{"id":"lnk_1","short_url":"https://ciz.to/x","attribution_window_days":30,"tags":["a"],"metadata":{"n":1.5},"brand_new_field":{"x":1}}`}
	c := NewClient(f)
	body := &AddLinkSchema{DestinationURL: String("https://example.com/p?a=1&b=<2>")}
	link, err := c.Links.CreateLink(context.Background(), body, WithIdempotencyKey("create-1"), WithRequestMaxRetries(0))
	if err != nil {
		t.Fatal(err)
	}
	call := f.last(t)
	if call.Method != "POST" || call.Path != "/v1/links" {
		t.Errorf("call %s %s", call.Method, call.Path)
	}
	if call.IdempotencyKey != "create-1" || call.MaxRetries == nil || *call.MaxRetries != 0 {
		t.Error("request options didn't reach the call")
	}
	if got, want := bodyJSON(t, call), `{"destination_url":"https://example.com/p?a=1&b=<2>"}`; got != want {
		t.Errorf("body\n got %s\nwant %s", got, want)
	}
	// The answer: typed fields, unknown fields ignored, numbers inside maps as json.Number.
	if link.ID != "lnk_1" || link.AttributionWindowDays != 30 || len(link.Tags) != 1 {
		t.Error("typed fields weren't read")
	}
	if n, ok := link.Metadata["n"].(json.Number); !ok || n.String() != "1.5" {
		t.Errorf("a number in a map is %T, want json.Number", link.Metadata["n"])
	}
}

func TestSendNullSendsExplicitNulls(t *testing.T) {
	f := &fakeRequester{body: `{"id":"lnk_1"}`}
	c := NewClient(f)
	body := &UpdateLinkSchema{Title: String("New"), SendNull: []string{"expires_at"}}
	if _, err := c.Links.UpdateLink(context.Background(), "lnk_1", body); err != nil {
		t.Fatal(err)
	}
	if got, want := bodyJSON(t, f.last(t)), `{"expires_at":null,"title":"New"}`; got != want {
		t.Errorf("body\n got %s\nwant %s", got, want)
	}
	// Without SendNull the struct encodes as plain encoding/json would (field order kept).
	data, err := json.Marshal(UpdateLinkSchema{Tags: []string{"a"}, Title: String("T")})
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"title":"T","tags":["a"]}`; string(data) != want {
		t.Errorf("body\n got %s\nwant %s", data, want)
	}
}

func TestStatusDependentAnswers(t *testing.T) {
	f := &fakeRequester{status: http.StatusAccepted, body: `{"id":"lcr_1"}`}
	c := NewClient(f)
	res, err := c.Links.UpdateLink(context.Background(), "lnk_1", &UpdateLinkSchema{})
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != 202 || res.Accepted == nil || res.OK != nil {
		t.Fatal("a 202 answer should fill Accepted only")
	}
	f = &fakeRequester{body: `{"id":"lnk_1"}`}
	res, err = NewClient(f).Links.UpdateLink(context.Background(), "lnk_1", nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.OK == nil || res.OK.ID != "lnk_1" || res.Accepted != nil {
		t.Fatal("a 200 answer should fill OK only")
	}
	if f.last(t).Body != nil {
		t.Error("a nil body must not be sent (not even as null)")
	}
}

func TestEndingAnInAppMessageKeepsItsArgumentsAndTakesTheFlowsConfirmation(t *testing.T) {
	yes := true
	f := &fakeRequester{body: `{"id":"iam_1","status":"ended"}`}
	c := NewClient(f)
	// the call written before the confirmation existed still compiles and sends no query
	if _, err := c.InAppMessages.EndInAppMessage(context.Background(), "iam_1", WithIdempotencyKey("key-1")); err != nil {
		t.Fatal(err)
	}
	if _, err := c.InAppMessages.EndInAppMessageWithParams(context.Background(), "iam_1", &EndInAppMessageParams{ConfirmUsedInFlows: &yes}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.InAppMessages.ArchiveInAppMessageWithParams(context.Background(), "iam_1", &ArchiveInAppMessageParams{ConfirmUsedInFlows: &yes}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.InAppMessages.ArchiveInAppMessage(context.Background(), "iam_1"); err != nil {
		t.Fatal(err)
	}
	if len(f.calls) != 4 {
		t.Fatalf("expected 4 calls, got %d", len(f.calls))
	}
	want := []struct{ method, path, query string }{
		{"POST", "/v1/in-app-messages/iam_1/end", ""},
		{"POST", "/v1/in-app-messages/iam_1/end", "confirm_used_in_flows=true"},
		{"DELETE", "/v1/in-app-messages/iam_1", "confirm_used_in_flows=true"},
		{"DELETE", "/v1/in-app-messages/iam_1", ""},
	}
	for i, w := range want {
		if got := f.calls[i]; got.Method != w.method || got.Path != w.path || got.RawQuery != w.query {
			t.Errorf("call %d: %s %s?%s, want %s %s?%s", i, got.Method, got.Path, got.RawQuery, w.method, w.path, w.query)
		}
	}
	if f.calls[0].IdempotencyKey != "key-1" {
		t.Errorf("the request option was lost: %q", f.calls[0].IdempotencyKey)
	}
}

func TestFetchInAppMessageWithdrawal(t *testing.T) {
	f := &fakeRequester{body: `{"object":"inapp_message_withdrawal","message_id":"iam_1","state":"a_newer_state","through_version":3,"a_newer_field":1}`}
	c := NewClient(f)
	state, err := c.InAppMessages.FetchInAppMessageWithdrawal(context.Background(), "iam_1")
	if err != nil {
		t.Fatal(err)
	}
	if call := f.last(t); call.Method != "GET" || call.Path != "/v1/in-app-messages/iam_1/withdrawal" {
		t.Errorf("%s %s", call.Method, call.Path)
	}
	if state.State != "a_newer_state" {
		t.Errorf("a state this release doesn't list must be kept as sent, got %q", state.State)
	}
}

func TestErrorsPassThrough(t *testing.T) {
	sentinel := errors.New("boom")
	c := NewClient(&fakeRequester{err: sentinel})
	if _, err := c.Links.FetchLink(context.Background(), "lnk_1"); !errors.Is(err, sentinel) {
		t.Errorf("got %v", err)
	}
}

func TestBadAnswerDoesNotRepeatTheBody(t *testing.T) {
	c := NewClient(&fakeRequester{body: `{"id": 12345678}`})
	_, err := c.Links.FetchLink(context.Background(), "lnk_1")
	if err == nil || strings.Contains(err.Error(), "12345678") {
		t.Fatal("a wrong-typed answer must fail without repeating the value")
	}
	c = NewClient(&fakeRequester{body: `not json secret-value`})
	_, err = c.Links.FetchLink(context.Background(), "lnk_1")
	if !errors.Is(err, errBadAnswer) || strings.Contains(err.Error(), "secret") {
		t.Fatal("broken JSON must fail without repeating the body")
	}
}

func TestEmptyAnswerIsZero(t *testing.T) {
	c := NewClient(&fakeRequester{status: http.StatusNoContent})
	link, err := c.Links.FetchLink(context.Background(), "lnk_1")
	if err != nil || link != nil {
		t.Fatal("an empty answer should give nil and no error")
	}
}

// No generated type may use float32 or float64: money and counts must never lose precision.
func TestNoFloatTypes(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	fset := token.NewFileSet()
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(f, func(n ast.Node) bool {
			if id, ok := n.(*ast.Ident); ok && (id.Name == "float32" || id.Name == "float64") {
				t.Errorf("%s uses %s", fset.Position(id.Pos()), id.Name)
			}
			return true
		})
	}
}
