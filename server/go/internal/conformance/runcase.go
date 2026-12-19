package main

// One case: build the client with the test seams, run the steps, and build the Outcome the mock judges.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	clikgate "github.com/clikgate/clikgate-go"
)

// fakeClock starts at the case's now_ms. Sleep records the wait in milliseconds and returns at once.
type fakeClock struct {
	mu     sync.Mutex
	now    time.Time
	sleeps []int64
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Sleep(ctx context.Context, d time.Duration) error {
	c.mu.Lock()
	c.sleeps = append(c.sleeps, d.Milliseconds())
	c.mu.Unlock()
	return ctx.Err()
}

func (c *fakeClock) advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

func (c *fakeClock) slept() []int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]int64{}, c.sleeps...)
}

// capture is what the client logged and reported during one case.
type capture struct {
	mu       sync.Mutex
	lines    []string
	warnings []string
	onError  []map[string]any
}

// captureHandler is a slog.Handler that keeps every line as text ("message key=value …") and the "code"
// attribute of every warning.
type captureHandler struct {
	into  *capture
	attrs []slog.Attr
}

func (h captureHandler) Enabled(context.Context, slog.Level) bool { return true }

func (h captureHandler) Handle(_ context.Context, r slog.Record) error {
	var b strings.Builder
	b.WriteString(r.Level.String() + " " + r.Message)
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
	h.into.mu.Lock()
	defer h.into.mu.Unlock()
	h.into.lines = append(h.into.lines, b.String())
	if r.Level == slog.LevelWarn && code != "" {
		h.into.warnings = append(h.into.warnings, code)
	}
	return nil
}

func (h captureHandler) WithAttrs(a []slog.Attr) slog.Handler {
	h.attrs = append(append([]slog.Attr(nil), h.attrs...), a...)
	return h
}

func (h captureHandler) WithGroup(string) slog.Handler { return h }

// caseRun is the state of one case: its client, seams and what was captured.
type caseRun struct {
	c      runnerCase
	client *clikgate.Client
	// opts made client; a new_process step makes another one from them. older are the clients before it.
	opts     []clikgate.Option
	older    []*clikgate.Client
	clock    *fakeClock
	captured *capture
	outcome  map[string]any
	// stepErrors are the messages of the errors the steps returned, kept for the secret scan.
	stepErrors []string
}

// runCase builds the client and runs every step. The returned run holds the Outcome for /finish; close it after
// finish.
func runCase(c runnerCase) *caseRun {
	r := &caseRun{c: c, captured: &capture{}}
	nowMS, err := c.NowMS.Int64()
	if err != nil {
		nowMS = 1793016000000
	}
	r.clock = &fakeClock{now: time.UnixMilli(nowMS)}

	r.opts = r.options()
	client, err := clikgate.New(r.opts...)
	if err != nil {
		r.outcome = r.newOutcome(errorOutcome(err), []any{})
		return r
	}
	r.client = client

	steps := make([]any, 0, len(c.Steps))
	for _, s := range c.Steps {
		result, err := r.step(s)
		if err != nil {
			r.stepErrors = append(r.stepErrors, errorTexts(err)...)
			steps = append(steps, map[string]any{"error": errorOutcome(err)})
			continue
		}
		steps = append(steps, map[string]any{"result": result})
	}
	r.outcome = r.newOutcome(nil, steps)
	return r
}

// options turns the case's client object into clikgate options, plus the seams.
func (r *caseRun) options() []clikgate.Option {
	cl := r.c.Client
	opts := []clikgate.Option{
		clikgate.WithBaseURL(fmt.Sprint(cl["base_url"])),
		clikgate.WithClock(r.clock),
		clikgate.WithRandom(r.random()),
		clikgate.WithLogger(slog.New(captureHandler{into: r.captured})),
		clikgate.WithOnError(r.onError),
		clikgate.WithTimeout(time.Duration(intOf(cl["timeout_ms"])) * time.Millisecond),
		clikgate.WithMaxRetries(int(intOf(cl["max_retries"]))),
		clikgate.WithBatchSize(int(intOf(cl["batch_size"]))),
		clikgate.WithFlushInterval(time.Duration(intOf(cl["flush_interval_ms"])) * time.Millisecond),
		clikgate.WithMaxQueueSize(int(intOf(cl["max_queue_size"]))),
	}
	if m, ok := cl["send_mode"].(string); ok {
		opts = append(opts, clikgate.WithSendMode(clikgate.SendMode(m)))
	}
	// api_key null means "not given": the client must then fail with missing_api_key.
	if k, ok := cl["api_key"].(string); ok {
		opts = append(opts, clikgate.WithAPIKey(k))
	}
	switch v := cl["private_mode"].(type) {
	case bool:
		if v {
			opts = append(opts, clikgate.WithPrivateMode(clikgate.PrivateOn))
		} else {
			opts = append(opts, clikgate.WithPrivateMode(clikgate.PrivateOff))
		}
	case string:
		opts = append(opts, clikgate.WithPrivateMode(clikgate.PrivateMode(v)))
	}
	if p, ok := cl["click_id_param"].(string); ok {
		opts = append(opts, clikgate.WithClickIDParam(p))
	}
	if strings.HasPrefix(r.c.ID, "messages.") {
		// A connection for each call: on one that is used again and lost, net/http itself sends a call with an
		// Idempotency-Key once more, with the same bytes, and the suite counts the waits of the SDK's own retries
		opts = append(opts, clikgate.WithHTTPClient(&http.Client{Transport: &http.Transport{DisableKeepAlives: true}}))
	}
	if m, ok := cl["messages"]; ok {
		opts = append(opts, clikgate.WithMessages(messagesOptions(m)))
	}
	return opts
}

// random returns random[i % len] for the i-th draw.
func (r *caseRun) random() func() float64 {
	values := r.c.Random
	if len(values) == 0 {
		values = []json.Number{"0.5"}
	}
	var mu sync.Mutex
	draws := 0
	return func() float64 {
		mu.Lock()
		defer mu.Unlock()
		f, _ := values[draws%len(values)].Float64()
		draws++
		return f
	}
}

// onError records an OnError call as an ErrorOutcome plus the events, dropped and operation.
func (r *caseRun) onError(err error) {
	out := errorOutcome(err)
	var f *clikgate.SendFailure
	if errors.As(err, &f) {
		events := make([]any, len(f.Events))
		for i, e := range f.Events {
			events[i] = map[string]any{"goal": e.Goal, "reference": e.Reference}
		}
		out["events"], out["dropped"], out["operation"] = events, f.Dropped, f.Operation
	}
	r.captured.mu.Lock()
	r.captured.onError = append(r.captured.onError, out)
	r.captured.mu.Unlock()
}

// newOutcome is the Outcome for /finish.
func (r *caseRun) newOutcome(constructErr map[string]any, steps []any) map[string]any {
	r.captured.mu.Lock()
	defer r.captured.mu.Unlock()
	var construct any
	if constructErr != nil {
		construct = constructErr
	}
	return map[string]any{
		"case_id":         r.c.ID,
		"language":        "go",
		"construct_error": construct,
		"steps":           steps,
		"sleeps_ms":       r.clock.slept(),
		"warnings":        append([]string{}, r.captured.warnings...),
		"logs":            append([]string{}, r.captured.lines...),
		"on_error":        append([]map[string]any{}, r.captured.onError...),
	}
}

// errorTexts are the texts of an error for the secret scan. The class and code come apart from the message: joined by
// Error's ": ", a code such as invalid_customer_id would read like a customer_id written with its value.
func errorTexts(err error) []string {
	var e *clikgate.Error
	if !errors.As(err, &e) {
		return []string{err.Error()}
	}
	return []string{string(e.Kind) + " " + e.Code, e.Message}
}

// newProcess goes on with another client, as another server process of the same application would be.
func (r *caseRun) newProcess() error {
	client, err := clikgate.New(r.opts...)
	if err != nil {
		return err
	}
	r.older, r.client = append(r.older, r.client), client
	return nil
}

// close closes the clients with a flush timeout of one second (after finish, as the protocol says).
func (r *caseRun) close() {
	if r.client == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	for _, client := range append(r.older, r.client) {
		_ = client.Close(ctx)
	}
}

// errorOutcome is an error in the suite's ErrorOutcome shape. Fields an error doesn't have are null. An error
// that isn't a *clikgate.Error has the class "Error".
func errorOutcome(err error) map[string]any {
	var e *clikgate.Error
	if !errors.As(err, &e) {
		return map[string]any{"class": "Error", "code": nil, "message": err.Error()}
	}
	text := func(s string) any {
		if s == "" {
			return nil
		}
		return s
	}
	out := map[string]any{
		"class": string(e.Kind), "code": e.Code, "message": e.Message, "param": text(e.Param),
		"request_id": text(e.RequestID), "type": text(e.Type), "field": text(e.Field),
		"http_status": nil, "retry_after": nil, "index": nil, "allowed": nil,
		"doc_url": text(e.DocURL()), "required_plan": text(e.RequiredPlan()), "limit": nil,
	}
	if e.HTTPStatus != 0 {
		out["http_status"] = e.HTTPStatus
	}
	if e.RetryAfter != nil {
		out["retry_after"] = *e.RetryAfter
	}
	if e.Index != nil {
		out["index"] = *e.Index
	}
	if l := e.Limit(); l != nil {
		out["limit"] = *l
	}
	if e.Names != nil {
		out["names"] = e.Names
	}
	if a := e.Allowed(); a != nil {
		out["allowed"] = a
	}
	return out
}

// intOf reads a JSON integer (0 when it isn't one).
func intOf(v any) int64 {
	n, ok := v.(json.Number)
	if !ok {
		return 0
	}
	i, _ := n.Int64()
	return i
}
