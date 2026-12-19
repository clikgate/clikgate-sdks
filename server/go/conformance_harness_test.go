package clikgate

// A small, in-package runner for the shared conformance cases (server/conformance/cases/*.json). It serves each
// case's scripted responses from an httptest server, drives the client through the case's steps, and checks the
// expectations the same way the suite's judge does (server/conformance/mock-server/judge.mjs). It only runs the
// cases whose every step is a call this file knows; the full runner (all suites, against the real mock) is
// separate.
//
// Failure messages name the case and the path that differs, never the values: case data holds secrets on purpose.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go/internal/logscan"
)

// harnessCalls are the step calls this runner knows.
var harnessCalls = map[string]bool{
	"goal": true, "goals.send": true, "goals.send_batch": true, "goals.reverse": true, "flush": true, "close": true,
	"advance_clock": true, "config.get": true, "conversions.create": true, "conversions.reverse": true,
	"client.mode": true, "click_ids.is_valid": true, "click_ids.from_request": true, "click_ids.cookie_header": true,
	"click_ids.persist": true, "click_ids.from_payment_metadata": true, "click_ids.context": true,
	"click_ids.keep": true, "hash_for_ads": true, "identify_user": true, "installations.parse_header": true,
	"installations.from_request": true, "webhooks.verify": true, "webhooks.verify_any": true,
}

// errUnsupported marks a step this Go runner can't express (a float argument, a parsed body, …).
var errUnsupported = errors.New("unsupported in the Go runner")

type harnessCase struct {
	ID        string           `json:"id"`
	Languages []string         `json:"languages"`
	Client    map[string]any   `json:"client"`
	Random    []json.Number    `json:"random"`
	NowMS     *json.Number     `json:"now_ms"`
	Steps     []harnessStep    `json:"steps"`
	Responses []map[string]any `json:"responses"`
	Expect    map[string]any   `json:"expect"`
}

type harnessStep struct {
	Call   string         `json:"call"`
	Args   map[string]any `json:"args"`
	Expect map[string]any `json:"expect"`
}

// recordedRequest is one request the fake API received.
type recordedRequest struct {
	method, path string
	query        map[string]any
	headers      map[string]string
	body         []byte
}

// fakeAPI answers with the case's scripted responses, in order, and records the requests.
type fakeAPI struct {
	mu        sync.Mutex
	responses []map[string]any
	recorded  []recordedRequest
}

func (f *fakeAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	headers := map[string]string{}
	for k, v := range r.Header {
		headers[strings.ToLower(k)] = strings.Join(v, ", ")
	}
	query := map[string]any{}
	for k, v := range r.URL.Query() {
		if len(v) == 1 {
			query[k] = v[0]
		} else {
			list := make([]any, len(v))
			for i, s := range v {
				list[i] = s
			}
			query[k] = list
		}
	}
	f.mu.Lock()
	f.recorded = append(f.recorded, recordedRequest{method: r.Method, path: r.URL.EscapedPath(), query: query, headers: headers, body: body})
	var resp map[string]any
	if len(f.responses) > 0 {
		resp = f.responses[0]
		f.responses = f.responses[1:]
	}
	f.mu.Unlock()
	if resp == nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(500)
		_, _ = w.Write([]byte(`{"error":{"type":"server","code":"mock_unexpected_request","message":"no scripted response","request_id":"req_mock"}}`))
		return
	}
	if resp["action"] == "reset" {
		if hj, ok := w.(http.Hijacker); ok {
			if conn, _, err := hj.Hijack(); err == nil {
				_ = conn.Close()
			}
		}
		return
	}
	if d, ok := resp["delay_ms"].(json.Number); ok {
		ms, _ := d.Int64()
		select {
		case <-time.After(time.Duration(ms) * time.Millisecond):
		case <-r.Context().Done():
			return
		}
	}
	var payload []byte
	if h, ok := resp["headers"].(map[string]any); ok {
		for k, v := range h {
			w.Header().Set(k, fmt.Sprint(v))
		}
	}
	switch {
	case resp["json"] != nil || hasKey(resp, "json"):
		payload, _ = json.Marshal(resp["json"])
		if w.Header().Get("Content-Type") == "" {
			w.Header().Set("Content-Type", "application/json")
		}
	case resp["body_text"] != nil:
		payload = []byte(resp["body_text"].(string))
	case resp["body_base64"] != nil:
		payload, _ = base64.StdEncoding.DecodeString(resp["body_base64"].(string))
	}
	status := 200
	if s, ok := resp["status"].(json.Number); ok {
		n, _ := s.Int64()
		status = int(n)
	}
	w.WriteHeader(status)
	_, _ = w.Write(payload)
}

func hasKey(m map[string]any, k string) bool { _, ok := m[k]; return ok }

// fakeClock starts at the case's now_ms; Sleep records the wait and returns at once.
type fakeClock struct {
	mu     sync.Mutex
	now    time.Time
	sleeps []any
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Sleep(ctx context.Context, d time.Duration) error {
	c.mu.Lock()
	c.sleeps = append(c.sleeps, json.Number(fmt.Sprint(d.Milliseconds())))
	c.mu.Unlock()
	return ctx.Err()
}

func (c *fakeClock) advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

// captureHandler records every log line as text, and the code of every warning.
type captureHandler struct {
	mu       *sync.Mutex
	lines    *[]string
	warnings *[]any
	attrs    []slog.Attr
}

func (h captureHandler) Enabled(context.Context, slog.Level) bool { return true }
func (h captureHandler) Handle(_ context.Context, r slog.Record) error {
	var b strings.Builder
	b.WriteString(r.Message)
	code := ""
	visit := func(a slog.Attr) bool {
		b.WriteString(" " + a.Key + "=" + a.Value.String())
		if a.Key == "code" {
			code = a.Value.String()
		}
		return true
	}
	for _, a := range h.attrs {
		visit(a)
	}
	r.Attrs(visit)
	h.mu.Lock()
	defer h.mu.Unlock()
	*h.lines = append(*h.lines, b.String())
	if r.Level == slog.LevelWarn && code != "" {
		*h.warnings = append(*h.warnings, code)
	}
	return nil
}
func (h captureHandler) WithAttrs(a []slog.Attr) slog.Handler {
	h.attrs = append(append([]slog.Attr(nil), h.attrs...), a...)
	return h
}
func (h captureHandler) WithGroup(string) slog.Handler { return h }

// run is the state of one case run.
type run struct {
	c        harnessCase
	client   *Client
	api      *fakeAPI
	clock    *fakeClock
	mu       sync.Mutex
	lines    []string
	warnings []any
	onError  []any
}

func TestConformanceCases(t *testing.T) {
	t.Setenv("CLIKGATE_API_KEY", "")
	t.Setenv("CLIKGATE_BASE_URL", "")
	files, err := filepath.Glob(filepath.Join("..", "conformance", "cases", "*.json"))
	if err != nil || len(files) == 0 {
		t.Fatal("no case files")
	}
	ran, skipped := 0, 0
	// CLIKGATE_CONFORMANCE_FILTER runs only the cases whose ID contains it (a quick local check).
	filter := os.Getenv("CLIKGATE_CONFORMANCE_FILTER")
	for _, file := range files {
		data, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		var doc struct {
			Cases []harnessCase `json:"cases"`
		}
		if err := decodeJSON(data, &doc); err != nil {
			t.Fatalf("parse %s", file)
		}
		for _, c := range doc.Cases {
			if filter != "" && !strings.Contains(c.ID, filter) {
				continue
			}
			if !runnable(c) {
				skipped++
				continue
			}
			failures, err := runCase(c)
			if errors.Is(err, errUnsupported) {
				skipped++
				continue
			}
			ran++
			if err != nil {
				t.Errorf("case %s: %v", c.ID, err)
			}
			for _, f := range failures {
				t.Errorf("case %s: %s", c.ID, f)
			}
		}
	}
	if filter == "" && ran < 250 {
		t.Errorf("only %d cases ran", ran)
	}
	t.Logf("conformance cases run in-package: %d (skipped: %d, other areas or not expressible in Go)", ran, skipped)
}

func runnable(c harnessCase) bool {
	if len(c.Languages) > 0 {
		return false
	}
	for _, s := range c.Steps {
		if !harnessCalls[s.Call] {
			return false
		}
	}
	return true
}

// clientSetting reads the merged client option (case value over the suite's defaults).
func (r *run) setting(key string) any {
	defaults := map[string]any{
		"api_key": "cg_test_conformance0000000000", "timeout_ms": json.Number("2000"), "max_retries": json.Number("3"),
		"send_mode": "sync", "private_mode": false, "click_id_param": nil, "batch_size": json.Number("100"),
		"flush_interval_ms": json.Number("3600000"), "max_queue_size": json.Number("10000"),
	}
	if v, ok := r.c.Client[key]; ok {
		return v
	}
	return defaults[key]
}

func num(v any) int64 {
	n, _ := v.(json.Number).Int64()
	return n
}

func runCase(c harnessCase) ([]string, error) {
	r := &run{c: c, api: &fakeAPI{responses: append([]map[string]any(nil), c.Responses...)}}
	server := httptest.NewServer(r.api)
	defer server.Close()

	nowMS := int64(1793016000000)
	if c.NowMS != nil {
		nowMS, _ = c.NowMS.Int64()
	}
	r.clock = &fakeClock{now: time.UnixMilli(nowMS)}
	randoms := c.Random
	if len(randoms) == 0 {
		randoms = []json.Number{"0.5"}
	}
	var draws int
	var drawMu sync.Mutex
	random := func() float64 {
		drawMu.Lock()
		defer drawMu.Unlock()
		f, _ := randoms[draws%len(randoms)].Float64()
		draws++
		return f
	}
	logger := slog.New(captureHandler{mu: &r.mu, lines: &r.lines, warnings: &r.warnings})

	opts := []Option{WithBaseURL(baseURLFor(r.setting("base_url"), server.URL)), WithClock(r.clock), WithRandom(random), WithLogger(logger),
		WithTimeout(time.Duration(num(r.setting("timeout_ms"))) * time.Millisecond),
		WithMaxRetries(int(num(r.setting("max_retries")))),
		WithBatchSize(int(num(r.setting("batch_size")))),
		WithFlushInterval(time.Duration(num(r.setting("flush_interval_ms"))) * time.Millisecond),
		WithMaxQueueSize(int(num(r.setting("max_queue_size")))),
		WithSendMode(SendMode(r.setting("send_mode").(string))),
		WithOnError(func(err error) {
			var f *SendFailure
			if !errors.As(err, &f) {
				return
			}
			out := errorOutcome(f.Err)
			events := make([]any, len(f.Events))
			for i, e := range f.Events {
				events[i] = map[string]any{"goal": e.Goal, "reference": e.Reference}
			}
			out["events"], out["dropped"], out["operation"] = events, f.Dropped, f.Operation
			r.mu.Lock()
			r.onError = append(r.onError, out)
			r.mu.Unlock()
		}),
	}
	if k, ok := r.setting("api_key").(string); ok {
		opts = append(opts, WithAPIKey(k))
	}
	switch v := r.setting("private_mode").(type) {
	case bool:
		if v {
			opts = append(opts, WithPrivateMode(PrivateOn))
		} else {
			opts = append(opts, WithPrivateMode(PrivateOff))
		}
	case string:
		opts = append(opts, WithPrivateMode(PrivateMode(v)))
	}
	if p, ok := r.setting("click_id_param").(string); ok {
		opts = append(opts, WithClickIDParam(p))
	}
	if m, ok := r.setting("messages").(map[string]any); ok {
		style, _ := m["variable_style"].(string)
		opts = append(opts, WithMessages(MessagesOptions{VariableStyle: VariableStyle(style)}))
	}

	var failures []string
	client, err := New(opts...)
	expectConstruct, _ := c.Expect["construct_error"].(map[string]any)
	if err != nil {
		if expectConstruct == nil {
			return []string{"the client constructor failed unexpectedly"}, nil
		}
		return checkError(expectConstruct, errorOutcome(asError(err)), "construct_error"), nil
	}
	if expectConstruct != nil {
		return []string{"expected the client constructor to fail"}, nil
	}
	r.client = client

	for i, step := range c.Steps {
		result, err := r.step(step)
		if errors.Is(err, errUnsupported) {
			_ = client.Close(context.Background())
			return nil, errUnsupported
		}
		p := fmt.Sprintf("step[%d] %s", i, step.Call)
		e := step.Expect
		var got map[string]any
		if err != nil {
			got = errorOutcome(asError(err))
		}
		switch {
		case e["error"] != nil:
			failures = append(failures, checkError(e["error"].(map[string]any), got, p+".error")...)
		case got != nil:
			failures = append(failures, p+": unexpected error "+fmt.Sprint(got["class"], " ", got["code"]))
		case hasKey(e, "result"):
			exact, _ := e["exact"].(bool)
			failures = append(failures, match(e["result"], normalise(result), exact, p+".result")...)
		}
	}

	if hasDelays(c) {
		time.Sleep(20 * time.Millisecond)
	}
	r.api.mu.Lock()
	recorded := append([]recordedRequest(nil), r.api.recorded...)
	unused := len(r.api.responses)
	r.api.mu.Unlock()
	failures = append(failures, r.judge(recorded)...)
	failures = append(failures, r.scanForSecrets()...)
	if unused > 0 {
		failures = append(failures, fmt.Sprintf("%d scripted responses were never requested", unused))
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	_ = client.Close(ctx)
	return failures, nil
}

func baseURLFor(v any, mock string) string {
	if s, ok := v.(string); ok {
		return strings.ReplaceAll(s, "{mock}", mock)
	}
	return mock
}

func hasDelays(c harnessCase) bool {
	for _, r := range c.Responses {
		if r["delay_ms"] != nil {
			return true
		}
	}
	return false
}

// judge checks the requests and the case-level expectations.
func (r *run) judge(recorded []recordedRequest) []string {
	var f []string
	exp := r.c.Expect
	wantRequests, _ := exp["requests"].([]any)
	if len(recorded) != len(wantRequests) {
		f = append(f, fmt.Sprintf("expected %d HTTP requests, got %d", len(wantRequests), len(recorded)))
	}
	apiKey, _ := r.setting("api_key").(string)
	for i, req := range recorded {
		p := fmt.Sprintf("request[%d]", i)
		if req.headers["authorization"] != "Bearer "+apiKey {
			f = append(f, p+": wrong authorization")
		}
		if req.headers["accept"] != "application/json" {
			f = append(f, p+": wrong accept")
		}
		if len(req.body) > 0 && !strings.HasPrefix(req.headers["content-type"], "application/json") {
			f = append(f, p+": wrong content-type")
		}
		_, hasKeyHeader := req.headers["idempotency-key"]
		if (req.method == "POST" || req.method == "PATCH") != hasKeyHeader {
			f = append(f, p+": idempotency-key presence")
		}
		if i >= len(wantRequests) {
			continue
		}
		want := wantRequests[i].(map[string]any)
		if m, ok := want["method"].(string); ok && m != req.method {
			f = append(f, p+": method")
		}
		if path, ok := want["path"].(string); ok && path != req.path {
			f = append(f, p+": path")
		}
		if q, ok := want["query"]; ok {
			f = append(f, match(q, req.query, true, p+".query")...)
		}
		if h, ok := want["headers"].(map[string]any); ok {
			for name, e := range h {
				var actual any = missing{}
				if v, ok := req.headers[strings.ToLower(name)]; ok {
					actual = v
				}
				f = append(f, match(e, actual, false, p+".headers."+name)...)
			}
		}
		if absent, ok := want["absent_headers"].([]any); ok {
			for _, name := range absent {
				if _, ok := req.headers[strings.ToLower(name.(string))]; ok {
					f = append(f, p+": header must be absent")
				}
			}
		}
		if n, ok := want["idempotency_key_same_as"].(json.Number); ok {
			j, _ := n.Int64()
			if int(j) >= len(recorded) || recorded[j].headers["idempotency-key"] != req.headers["idempotency-key"] {
				f = append(f, p+": idempotency key must equal an earlier one")
			}
		}
		if n, ok := want["idempotency_key_differs_from"].(json.Number); ok {
			j, _ := n.Int64()
			if int(j) < len(recorded) && recorded[j].headers["idempotency-key"] == req.headers["idempotency-key"] {
				f = append(f, p+": idempotency key must differ")
			}
		}
		_, wantJSON := want["json"]
		_, wantSubset := want["json_subset"]
		if wantJSON || wantSubset {
			parsed, err := decodeAny(req.body)
			if err != nil {
				f = append(f, p+": body is not JSON")
			} else {
				if wantJSON {
					f = append(f, match(want["json"], parsed, true, p+".json")...)
				}
				if wantSubset {
					f = append(f, match(want["json_subset"], parsed, false, p+".json")...)
				}
			}
		}
		if nb, _ := want["no_body"].(bool); nb && len(req.body) > 0 {
			f = append(f, p+": expected no body")
		}
	}
	r.clock.mu.Lock()
	sleeps := append([]any{}, r.clock.sleeps...)
	r.clock.mu.Unlock()
	if s, ok := exp["sleeps_ms"]; ok {
		f = append(f, match(s, sleeps, false, "sleeps_ms")...)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if w, ok := exp["warnings"].([]any); ok {
		got := sortedStrings(r.warnings)
		want := sortedStrings(w)
		if strings.Join(got, ",") != strings.Join(want, ",") {
			f = append(f, fmt.Sprintf("warnings: got %v want %v", got, want))
		}
	}
	if w, ok := exp["on_error"].([]any); ok {
		if len(w) != len(r.onError) {
			f = append(f, fmt.Sprintf("expected %d on_error calls, got %d", len(w), len(r.onError)))
		}
		for i, e := range w {
			if i < len(r.onError) {
				f = append(f, checkError(e.(map[string]any), r.onError[i].(map[string]any), fmt.Sprintf("on_error[%d]", i))...)
			}
		}
	}
	if excl, ok := exp["logs_exclude"].([]any); ok {
		onErr, _ := json.Marshal(r.onError)
		hay := strings.Join(r.lines, "\n") + "\n" + string(onErr)
		for i, s := range excl {
			if strings.Contains(hay, s.(string)) {
				f = append(f, fmt.Sprintf("logs or on_error contain logs_exclude[%d]", i))
			}
		}
	}
	return f
}

// scanForSecrets checks what the client logged and reported (OnError) for secrets: API keys, webhook secrets,
// click IDs, hashed identifiers, identity tokens, … (internal/logscan). Findings name the rule, never the value.
func (r *run) scanForSecrets() []string {
	r.mu.Lock()
	onErr, _ := json.Marshal(r.onError)
	text := strings.Join(r.lines, "\n") + "\n" + string(onErr)
	r.mu.Unlock()
	var f []string
	for _, finding := range logscan.Scan("logs", text, nil) {
		f = append(f, fmt.Sprintf("log scan: %s in the logs or on_error (line %d)", finding.Rule, finding.Line))
	}
	return f
}

func sortedStrings(list []any) []string {
	out := make([]string, len(list))
	for i, v := range list {
		out[i] = fmt.Sprint(v)
	}
	sort.Strings(out)
	return out
}

// errorOutcome is an *Error in the suite's ErrorOutcome shape.
func errorOutcome(e *Error) map[string]any {
	str := func(s string) any {
		if s == "" {
			return nil
		}
		return s
	}
	out := map[string]any{
		"class": string(e.Kind), "code": e.Code, "message": e.Message, "param": str(e.Param),
		"request_id": str(e.RequestID), "type": str(e.Type), "field": str(e.Field),
		"http_status": nil, "retry_after": nil, "index": nil,
		"allowed": nil, "doc_url": str(e.DocURL()), "required_plan": str(e.RequiredPlan()), "limit": nil,
	}
	if e.HTTPStatus != 0 {
		out["http_status"] = json.Number(fmt.Sprint(e.HTTPStatus))
	}
	if e.RetryAfter != nil {
		out["retry_after"] = json.Number(fmt.Sprint(*e.RetryAfter))
	}
	if e.Index != nil {
		out["index"] = json.Number(fmt.Sprint(*e.Index))
	}
	if l := e.Limit(); l != nil {
		out["limit"] = json.Number(fmt.Sprint(*l))
	}
	if a := e.Allowed(); a != nil {
		list := make([]any, len(a))
		for i, s := range a {
			list[i] = s
		}
		out["allowed"] = list
	}
	return out
}

func checkError(want map[string]any, got map[string]any, path string) []string {
	if got == nil {
		return []string{path + ": expected an error, got a result"}
	}
	var f []string
	for k, v := range want {
		switch k {
		case "message_excludes":
			msg, _ := got["message"].(string)
			for i, s := range v.([]any) {
				if strings.Contains(msg, s.(string)) {
					f = append(f, fmt.Sprintf("%s.message contains message_excludes[%d]", path, i))
				}
			}
		default:
			actual, ok := got[k]
			if !ok {
				actual = nil
			}
			f = append(f, match(v, actual, false, path+"."+k)...)
		}
	}
	return f
}

// missing stands for "no such key" (JavaScript's undefined) in match.
type missing struct{}

var uuid4Pattern = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

// match compares like the judge: objects are subsets unless exact, arrays need the same length, and $any,
// $absent, $regex, $uuid4, $one_of and $len are matchers. Messages hold paths only.
func match(want, got any, exact bool, path string) []string {
	if m, ok := want.(map[string]any); ok && isMatcher(m) {
		_, isMissing := got.(missing)
		switch {
		case hasKey(m, "$any"):
			if isMissing {
				return []string{path + ": expected a value"}
			}
		case hasKey(m, "$absent"):
			if !isMissing {
				return []string{path + ": expected absent"}
			}
		case hasKey(m, "$regex"):
			s, ok := got.(string)
			if !ok || !regexp.MustCompile(m["$regex"].(string)).MatchString(s) {
				return []string{path + ": regex mismatch"}
			}
		case hasKey(m, "$uuid4"):
			s, ok := got.(string)
			if !ok || !uuid4Pattern.MatchString(s) {
				return []string{path + ": expected a UUID v4"}
			}
		case hasKey(m, "$one_of"):
			for _, option := range m["$one_of"].([]any) {
				if len(match(option, got, exact, path)) == 0 {
					return nil
				}
			}
			return []string{path + ": matches none of $one_of"}
		case hasKey(m, "$len"):
			n := -1
			switch g := got.(type) {
			case []any:
				n = len(g)
			case string:
				n = utf16Length(g)
			}
			if fmt.Sprint(n) != fmt.Sprint(m["$len"]) {
				return []string{path + ": length mismatch"}
			}
		default:
			return []string{path + ": unknown matcher"}
		}
		return nil
	}
	switch w := want.(type) {
	case []any:
		g, ok := got.([]any)
		if !ok {
			return []string{path + ": expected an array"}
		}
		if len(w) != len(g) {
			return []string{fmt.Sprintf("%s: expected %d items, got %d", path, len(w), len(g))}
		}
		var f []string
		for i := range w {
			f = append(f, match(w[i], g[i], exact, fmt.Sprintf("%s[%d]", path, i))...)
		}
		return f
	case map[string]any:
		g, ok := got.(map[string]any)
		if !ok {
			return []string{path + ": expected an object"}
		}
		var f []string
		for k, e := range w {
			var actual any = missing{}
			if v, ok := g[k]; ok {
				actual = v
			}
			f = append(f, match(e, actual, exact, path+"."+k)...)
		}
		if exact {
			for k := range g {
				if _, ok := w[k]; !ok {
					f = append(f, path+"."+k+": unexpected key")
				}
			}
		}
		return f
	case json.Number:
		g, ok := got.(json.Number)
		if !ok {
			return []string{path + ": expected a number"}
		}
		a, okA := new(big.Rat).SetString(w.String())
		b, okB := new(big.Rat).SetString(g.String())
		if !okA || !okB || a.Cmp(b) != 0 {
			return []string{path + ": number mismatch"}
		}
		return nil
	}
	if _, isMissing := got.(missing); isMissing || want != got {
		return []string{path + ": value mismatch"}
	}
	return nil
}

func isMatcher(m map[string]any) bool {
	if len(m) == 0 {
		return false
	}
	for k := range m {
		if !strings.HasPrefix(k, "$") {
			return false
		}
	}
	return true
}

// normalise turns a step result into plain JSON values (maps, lists, json.Number).
func normalise(v any) any {
	if v == nil {
		return nil
	}
	data, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	out, err := decodeAny(data)
	if err != nil {
		return nil
	}
	return out
}

// step runs one step and returns its result (any JSON-encodable value).
func (r *run) step(s harnessStep) (any, error) {
	c := r.client
	a := s.Args
	ctx := context.Background()
	switch s.Call {
	case "client.mode":
		return map[string]any{"value": c.Mode()}, nil
	case "advance_clock":
		r.clock.advance(time.Duration(num(a["ms"])) * time.Millisecond)
		return nil, nil
	case "config.get":
		cfg := c.Config(ctx)
		if cfg == nil {
			return nil, nil
		}
		return cfg, nil
	case "flush", "close":
		ms := int64(10000)
		if v, ok := a["timeout_ms"].(json.Number); ok {
			ms, _ = v.Int64()
		}
		tctx, cancel := context.WithTimeout(ctx, time.Duration(ms)*time.Millisecond)
		defer cancel()
		var err error
		if s.Call == "flush" {
			err = c.Flush(tctx)
		} else {
			err = c.Close(tctx)
		}
		return map[string]any{"value": err == nil}, nil
	case "goal":
		key, _ := a["key"].(string)
		o, err := goalOptionsFrom(a)
		if err != nil {
			return nil, err
		}
		_ = c.Goal(ctx, key, o) // goal never "throws" in the suite's terms: failures go to OnError
		return nil, nil
	case "goals.send":
		key, _ := a["key"].(string)
		o, err := goalOptionsFrom(a)
		if err != nil {
			return nil, err
		}
		var opts []RequestOption
		if k, ok := a["idempotency_key"].(string); ok {
			opts = append(opts, WithIdempotencyKey(k))
		}
		return nilIfEmpty(c.Goals.Send(ctx, key, o, opts...))
	case "goals.send_batch":
		list, _ := a["events"].([]any)
		events := make([]BatchEvent, len(list))
		for i, item := range list {
			m, _ := item.(map[string]any)
			o, err := goalOptionsFrom(m)
			if err != nil {
				return nil, err
			}
			g, _ := m["goal"].(string)
			events[i] = BatchEvent{Goal: g, GoalOptions: o}
		}
		return nilIfEmpty(c.Goals.SendBatch(ctx, events))
	case "goals.reverse":
		key, _ := a["key"].(string)
		ref, _ := a["reference"].(string)
		value, err := moneyFrom(a["value"])
		if err != nil {
			return nil, err
		}
		reason, _ := a["reason"].(string)
		return nilIfEmpty(c.Goals.Reverse(ctx, key, ref, ReverseOptions{Value: value, Reason: reason}))
	case "conversions.create", "conversions.reverse":
		params := Params{}
		if p, ok := a["params"].(map[string]any); ok {
			for k, v := range p {
				conv, err := plainArg(v)
				if err != nil {
					return nil, err
				}
				params[k] = conv
			}
		}
		var opts []RequestOption
		if k, ok := a["idempotency_key"].(string); ok {
			opts = append(opts, WithIdempotencyKey(k))
		}
		if s.Call == "conversions.create" {
			return nilIfEmpty(c.Conversions.Create(ctx, params, opts...))
		}
		id, _ := a["id"].(string)
		return nilIfEmpty(c.Conversions.Reverse(ctx, id, params, opts...))
	case "click_ids.is_valid":
		return map[string]any{"value": c.ClickIDs.IsValid(a["id"])}, nil
	case "click_ids.from_request":
		if consent, ok := a["consent"].(bool); ok {
			return map[string]any{"value": orNull(c.ClickIDs.FromRequestWithConsent(requestFrom(a["request"]), &consent))}, nil
		}
		return map[string]any{"value": orNull(c.ClickIDs.FromRequest(requestFrom(a["request"])))}, nil
	case "click_ids.context":
		v := c.ClickIDs.Context(requestFrom(a["request"]))
		if consent, ok := a["consent"].(bool); ok {
			v = c.ClickIDs.ContextWithConsent(requestFrom(a["request"]), &consent)
		}
		return map[string]any{"click_id": orNull(v.ClickID), "kept_by": orNull(v.KeptBy), "browser_engine": v.BrowserEngine, "platform": v.Platform}, nil
	case "click_ids.cookie_header":
		id, _ := a["id"].(string)
		line, err := c.ClickIDs.CookieHeader(id, cookieOptionsFrom(a))
		if err != nil {
			return nil, err
		}
		return map[string]any{"value": line}, nil
	case "click_ids.persist":
		w := httptest.NewRecorder()
		if list, ok := a["existing_set_cookie"].([]any); ok {
			for _, v := range list {
				w.Header().Add("Set-Cookie", v.(string))
			}
		}
		id, _ := a["id"].(string)
		if consent, ok := a["consent"].(bool); ok {
			if _, err := c.ClickIDs.PersistWithConsent(w, nil, id, cookieOptionsFrom(a), &consent); err != nil {
				return nil, err
			}
		} else if err := c.ClickIDs.Persist(w, nil, id, cookieOptionsFrom(a)); err != nil {
			return nil, err
		}
		return map[string]any{"set_cookie": stringsToAny(w.Header().Values("Set-Cookie"))}, nil
	case "click_ids.from_payment_metadata":
		return map[string]any{"value": orNull(c.ClickIDs.FromPaymentMetadata(a["payload"]))}, nil
	case "click_ids.keep":
		co := cookieOptionsFrom(a)
		h, err := c.ClickIDs.KeepHandler(KeepOptions(co))
		if err != nil {
			return nil, err
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, requestFrom(a["request"]))
		out := map[string]any{
			"status": w.Code, "cache_control": w.Header().Get("Cache-Control"),
			"set_cookie": stringsToAny(w.Header().Values("Set-Cookie")), "body": w.Body.String(), "location": nil,
		}
		if allow := w.Header().Get("Allow"); allow != "" {
			out["allow"] = allow
		}
		return out, nil
	case "hash_for_ads":
		email, _ := a["email"].(string)
		phone, _ := a["phone"].(string)
		h, err := HashForAds(email, phone)
		if err != nil {
			return nil, err
		}
		return h, nil
	case "installations.parse_header":
		v, ok := a["value"].(string)
		if !ok {
			return map[string]any{"value": nil}, nil
		}
		return map[string]any{"value": installationOrNull(ParseInstallationHeader(v))}, nil
	case "installations.from_request":
		return map[string]any{"value": installationOrNull(InstallationFromRequest(requestFrom(a["request"])))}, nil
	case "identify_user":
		o := IdentifyOptions{}
		o.ClickID, _ = a["click_id"].(string)
		o.AppID, _ = a["app_id"].(string)
		o.InstallationID, _ = a["installation_id"].(string)
		o.CustomerID, _ = a["customer_id"].(string)
		o.Label = optString(a, "label")
		switch inst := a["installation"].(type) {
		case string:
			o.InstallationHeader = inst
		case map[string]any:
			app, _ := inst["app_id"].(string)
			id, _ := inst["installation_id"].(string)
			o.Installation = &Installation{AppID: app, InstallationID: id}
		}
		return nilIfEmpty(c.IdentifyUser(ctx, o))
	case "webhooks.verify", "webhooks.verify_any":
		var body []byte
		switch b := a["raw_body"].(type) {
		case string:
			body = []byte(b)
		case map[string]any:
			enc, ok := b["$bytes_base64"].(string)
			if !ok {
				return nil, errUnsupported // a parsed object: Go's []byte argument can't express it
			}
			body, _ = base64.StdEncoding.DecodeString(enc)
		default:
			return nil, errUnsupported
		}
		header, _ := a["header"].(string)
		vo := VerifyOptions{}
		if n, ok := a["tolerance"].(json.Number); ok {
			secs, _ := n.Int64()
			d := time.Duration(secs) * time.Second
			vo.Tolerance = &d
		}
		if n, ok := a["now"].(json.Number); ok {
			secs, _ := n.Int64()
			vo.Now = time.Unix(secs, 0)
		}
		var secrets []string
		if s.Call == "webhooks.verify" {
			secret, _ := a["secret"].(string)
			if secret == "" {
				_, err := VerifyWebhook(body, header, secret)
				return nil, err
			}
			secrets = []string{secret}
		} else {
			list, _ := a["secrets"].([]any)
			for _, v := range list {
				secrets = append(secrets, fmt.Sprint(v))
			}
		}
		event, err := VerifyWebhookWithOptions(body, header, secrets, vo)
		if err != nil {
			return nil, err
		}
		return event, nil
	}
	if result, err, handled := r.resourceStep(ctx, s); handled {
		return result, err
	}
	return nil, errUnsupported
}

// nilIfEmpty passes a model on, turning a typed nil into a plain nil (JSON null).
func nilIfEmpty[T any](v *T, err error) (any, error) {
	if err != nil {
		return nil, err
	}
	if v == nil {
		return nil, nil
	}
	return v, nil
}

func orNull(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func stringsToAny(list []string) []any {
	out := make([]any, len(list))
	for i, s := range list {
		out[i] = s
	}
	return out
}

func installationOrNull(i *Installation) any {
	if i == nil {
		return nil
	}
	return i
}

func cookieOptionsFrom(a map[string]any) CookieOptions {
	var o CookieOptions
	if d, ok := a["days"].(json.Number); ok {
		n, _ := d.Int64()
		o.Days = int(n)
	}
	if s, ok := a["secure"].(bool); ok {
		o.Secure = &s
	}
	o.Domain, _ = a["domain"].(string)
	return o
}

// requestFrom builds an *http.Request from the suite's {method, url, headers, body}.
func requestFrom(v any) *http.Request {
	m, _ := v.(map[string]any)
	method, _ := m["method"].(string)
	if method == "" {
		method = "GET"
	}
	target, _ := m["url"].(string)
	body, _ := m["body"].(string)
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	if h, ok := m["headers"].(map[string]any); ok {
		for k, val := range h {
			values := []string{}
			switch x := val.(type) {
			case string:
				values = append(values, x)
			case []any:
				for _, s := range x {
					values = append(values, fmt.Sprint(s))
				}
			}
			for _, s := range values {
				if strings.EqualFold(k, "host") {
					req.Host = s
					continue
				}
				req.Header.Add(k, s)
			}
		}
	}
	return req
}

// moneyFrom reads a money argument: a string, {"$decimal": …}, a JSON integer or {"$bigint": …}.
func moneyFrom(v any) (Money, error) {
	switch x := v.(type) {
	case nil:
		return "", nil
	case string:
		return Money(x), nil
	case json.Number:
		if _, err := x.Int64(); err != nil {
			return "", errUnsupported
		}
		return Money(x.String()), nil
	case map[string]any:
		if d, ok := x["$decimal"].(string); ok {
			return Money(d), nil
		}
		if b, ok := x["$bigint"].(string); ok {
			return Money(b), nil
		}
	}
	return "", errUnsupported
}

// plainArg turns encoded arguments ({"$decimal": …}, …) into Go values for Params.
func plainArg(v any) (any, error) {
	if m, ok := v.(map[string]any); ok && isMatcher(m) {
		if d, ok := m["$decimal"].(string); ok {
			return Money(d), nil
		}
		if d, ok := m["$datetime"].(string); ok {
			return d, nil
		}
		return nil, errUnsupported
	}
	if n, ok := v.(json.Number); ok {
		if i, err := n.Int64(); err == nil {
			return i, nil
		}
		return nil, errUnsupported
	}
	return v, nil
}

// goalOptionsFrom reads goal options from step arguments.
func goalOptionsFrom(a map[string]any) (GoalOptions, error) {
	var o GoalOptions
	str := func(k string) string { s, _ := a[k].(string); return s }
	o.Reference = str("reference")
	o.ClickID = str("click_id")
	o.Code = str("code")
	o.Currency = str("currency")
	if p, ok := a["provider"].(string); ok {
		o.Provider = Ptr(Provider(p))
	}
	o.Label = str("label")
	o.KeptBy = str("kept_by")
	o.BrowserEngine = str("browser_engine")
	o.Platform = str("platform")
	o.HashedEmail = str("hashed_email")
	o.HashedPhoneE164 = str("hashed_phone_e164")
	o.HashedPhoneDigits = str("hashed_phone_digits")
	if b, ok := a["is_first"].(bool); ok {
		o.IsFirst = &b
	}
	switch t := a["occurred_at"].(type) {
	case string:
		o.OccurredAt = DateTime(t)
	case map[string]any:
		s, _ := t["$datetime"].(string)
		parsed, err := time.Parse(time.RFC3339Nano, s)
		if err != nil {
			return o, errUnsupported
		}
		o.OccurredAt = Time(parsed)
	}
	value, err := moneyFrom(a["value"])
	if err != nil {
		return o, err
	}
	o.Value = value
	if m, ok := a["metadata"].(map[string]any); ok {
		o.Metadata = m
	}
	if m, ok := a["consent"].(map[string]any); ok {
		o.Consent = m
	}
	if m, ok := a["extra"].(map[string]any); ok {
		o.Extra = Params(m)
	}
	for k, v := range a {
		if isNonString(k, v) {
			return o, errUnsupported
		}
	}
	return o, nil
}

// isNonString finds string options given another JSON type on purpose (a case testing a wrong type, which Go's
// types rule out).
func isNonString(k string, v any) bool {
	switch k {
	case "reference", "click_id", "code", "currency", "provider", "label", "kept_by", "browser_engine", "platform",
		"hashed_email", "hashed_phone_e164", "hashed_phone_digits", "key", "goal":
		if v == nil {
			return false
		}
		_, ok := v.(string)
		return !ok
	}
	return false
}
