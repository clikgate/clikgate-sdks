package clikgate

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// testKey is the suite's invented test key.
const testKey = "cg_test_conformance0000000000"

// testLog captures what a test client logs.
type testLog struct {
	mu       sync.Mutex
	lines    []string
	warnings []any
}

func (l *testLog) logger() *slog.Logger {
	return slog.New(captureHandler{mu: &l.mu, lines: &l.lines, warnings: &l.warnings})
}

func (l *testLog) has(code string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, w := range l.warnings {
		if w == code {
			return true
		}
	}
	return false
}

func (l *testLog) contains(s string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return strings.Contains(strings.Join(l.lines, "\n"), s)
}

// seen is one request a test server received.
type seen struct {
	method, path, idempotencyKey string
	query                        string
	body                         map[string]any
}

// testServer records requests and answers with answer(n, request), n counting from 0.
type testServer struct {
	mu     sync.Mutex
	reqs   []seen
	answer func(n int, s seen) (int, string)
}

func (ts *testServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(r.Body)
	s := seen{method: r.Method, path: r.URL.Path, idempotencyKey: r.Header.Get("Idempotency-Key"), query: r.URL.RawQuery}
	_ = json.Unmarshal(raw, &s.body)
	ts.mu.Lock()
	n := len(ts.reqs)
	ts.reqs = append(ts.reqs, s)
	ts.mu.Unlock()
	status, body := 200, `{}`
	if ts.answer != nil {
		status, body = ts.answer(n, s)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body)
}

func (ts *testServer) requests() []seen {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	return append([]seen(nil), ts.reqs...)
}

// failures collects what OnError receives.
type failures struct {
	mu   sync.Mutex
	list []*SendFailure
}

func (f *failures) add(err error) {
	if sf, ok := err.(*SendFailure); ok {
		f.mu.Lock()
		f.list = append(f.list, sf)
		f.mu.Unlock()
	}
}

func (f *failures) all() []*SendFailure {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]*SendFailure(nil), f.list...)
}

// newTestClient makes a client that talks to ts, with a fake clock, no retries, private mode off and a captured
// log. The client and server close when the test ends.
func newTestClient(t *testing.T, ts *testServer, opts ...Option) (*Client, *testLog, *failures) {
	t.Helper()
	t.Setenv("CLIKGATE_API_KEY", "")
	t.Setenv("CLIKGATE_BASE_URL", "")
	if ts == nil {
		ts = &testServer{}
	}
	srv := httptest.NewServer(ts)
	log, fails := &testLog{}, &failures{}
	base := []Option{WithAPIKey(testKey), WithBaseURL(srv.URL), WithClock(&fakeClock{now: time.UnixMilli(1793016000000)}),
		WithMaxRetries(0), WithPrivateMode(PrivateOff), WithLogger(log.logger()), WithOnError(fails.add)}
	c, err := New(append(base, opts...)...)
	if err != nil {
		t.Fatalf("New failed: %v", err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = c.Close(ctx)
		srv.Close()
	})
	return c, log, fails
}

// eventCount is the number of goals in a batch request body.
func eventCount(s seen) int {
	list, _ := s.body["events"].([]any)
	return len(list)
}
