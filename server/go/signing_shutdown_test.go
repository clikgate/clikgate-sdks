package clikgate

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go/signing"
)

// signingTestKey clears the signing environment and returns a test signing key.
func signingTestKey(t *testing.T) string {
	t.Helper()
	key, _ := signingVectorKey(t, "ed25519 test key 1")
	for _, name := range []string{"CLIKGATE_SIGNING_KEY", "CLIKGATE_SIGNING_BACKUP_KEY", "CLIKGATE_SIGNING_TEST_KEY", "CLIKGATE_SIGNING_RULES", "CLIKGATE_SIGNING_REQUEST_KEY"} {
		t.Setenv(name, "")
	}
	return key
}

// Close while a request is decided but its result not yet sent: the result is still sent, exactly once.
func TestCloseSendsTheResultOfARequestInHand(t *testing.T) {
	key := signingTestKey(t)
	hub := &signingHub{body: signingRequestBody(t)}
	server := httptest.NewServer(hub.handler(t))
	defer server.Close()
	decided := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	client, err := New(WithAPIKey("cg_test_conformance0000000000"), WithBaseURL(server.URL), WithClock(signingClock{}),
		WithLogger(slog.New(slog.NewTextHandler(&signingLogs{}, nil))),
		WithSigning(signing.Options{TestKey: signing.SecretText(key), OnDecision: func(signing.DecisionRecord) {
			once.Do(func() { close(decided) })
			<-release
		}}))
	if err != nil {
		t.Fatal(err)
	}
	<-decided
	closed := make(chan error, 1)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		closed <- client.Close(ctx)
	}()
	time.Sleep(100 * time.Millisecond) // Close has begun; the request is still in hand
	close(release)
	if err := <-closed; err != nil {
		t.Fatalf("Close: %v", err)
	}
	if _, results := hub.seen(); len(results) != 1 {
		t.Fatalf("results sent: %d, want 1", len(results))
	}
}

// Close with a short deadline while a callback of the application's own doesn't return: the queued goal is still
// sent, and Close returns at its deadline, not after the signing connection's own limit.
func TestCloseKeepsOneDeadlineAndSendsQueuedGoals(t *testing.T) {
	key := signingTestKey(t)
	hub := &signingHub{body: signingRequestBody(t)}
	inner := hub.handler(t)
	var batches int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/goals/events/batch" {
			atomic.AddInt32(&batches, 1)
			_, _ = io.ReadAll(r.Body)
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"data":[]}`)
			return
		}
		inner.ServeHTTP(w, r)
	}))
	defer server.Close()
	decided := make(chan struct{})
	release := make(chan struct{}, 1)
	var once sync.Once
	var logs signingLogs
	client, err := New(WithAPIKey("cg_test_conformance0000000000"), WithBaseURL(server.URL), WithClock(signingClock{}),
		WithPrivateMode(PrivateOff), WithFlushInterval(time.Hour),
		WithLogger(slog.New(slog.NewTextHandler(&logs, nil))),
		WithSigning(signing.Options{TestKey: signing.SecretText(key), OnDecision: func(signing.DecisionRecord) {
			once.Do(func() { close(decided) })
			<-release // a callback of the application's own that doesn't return
		}}))
	if err != nil {
		t.Fatal(err)
	}
	<-decided
	_ = client.Goal(context.Background(), "account_opened", GoalOptions{Reference: "APP-1"})
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	start := time.Now()
	err = client.Close(ctx)
	took := time.Since(start)
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("Close returned %v, want its deadline", err)
	}
	if took > 2*time.Second {
		t.Errorf("Close took %v with a 1 s deadline", took)
	}
	if atomic.LoadInt32(&batches) != 1 {
		t.Errorf("the queued goal was not sent before Close returned (%d batches)", atomic.LoadInt32(&batches))
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && !strings.Contains(logs.String(), WarnLeaseStopTimeout) {
		time.Sleep(5 * time.Millisecond)
	}
	if !strings.Contains(logs.String(), WarnLeaseStopTimeout) {
		t.Errorf("a signing connection that didn't stop in time was not logged")
	}
	// The callback is still running: a later Close says so instead of nil
	if err := client.Close(context.Background()); !errors.Is(err, ErrStillRunning) {
		t.Errorf("a second Close returned %v while the callback still runs, want ErrStillRunning", err)
	}
	release <- struct{}{} // the callback returns
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && client.Close(context.Background()) != nil {
		time.Sleep(5 * time.Millisecond)
	}
	if err := client.Close(context.Background()); err != nil {
		t.Errorf("Close after the callback returned: %v", err)
	}
}

// An application's http.Client with a Timeout shorter than the long poll doesn't cut the poll, and the signing
// calls carry no Idempotency-Key.
func TestTheLongPollOutlivesTheHTTPClientTimeout(t *testing.T) {
	key := signingTestKey(t)
	var leases, cut, idempotent int32
	var closing atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		if r.URL.Path != "/v1/signing/requests/lease" {
			w.WriteHeader(404)
			return
		}
		atomic.AddInt32(&leases, 1)
		if r.Header.Get("Idempotency-Key") != "" {
			atomic.AddInt32(&idempotent, 1)
		}
		select {
		case <-time.After(400 * time.Millisecond): // stands for the 25 s long poll
		case <-r.Context().Done():
			if !closing.Load() {
				atomic.AddInt32(&cut, 1)
			}
			return
		}
		_, _ = io.WriteString(w, `{"requests":[],"revoked_key_ids":[]}`)
	}))
	defer server.Close()
	var logs signingLogs
	client, err := New(WithAPIKey("cg_test_conformance0000000000"), WithBaseURL(server.URL), WithClock(signingClock{}),
		WithHTTPClient(&http.Client{Timeout: 100 * time.Millisecond}), // stands for the usual 10 s
		WithLogger(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))),
		WithSigning(signing.Options{TestKey: signing.SecretText(key)}))
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(1200 * time.Millisecond)
	closing.Store(true)
	_ = client.Close(context.Background())
	if atomic.LoadInt32(&leases) < 2 {
		t.Errorf("lease calls: %d", atomic.LoadInt32(&leases))
	}
	if n := atomic.LoadInt32(&cut); n != 0 {
		t.Errorf("%d long polls were cut by the HTTP client's Timeout", n)
	}
	if n := atomic.LoadInt32(&idempotent); n != 0 {
		t.Errorf("%d lease calls carried an Idempotency-Key", n)
	}
	if strings.Contains(logs.String(), "signing_connection_failed") {
		t.Errorf("the log blames the connection: %s", logs.String())
	}
}

// No signing call (lease, result) carries an Idempotency-Key, as in the other SDKs; other POSTs still do.
func TestSigningCallsSendNoIdempotencyKey(t *testing.T) {
	key := signingTestKey(t)
	hub := &signingHub{body: signingRequestBody(t)}
	server := httptest.NewServer(hub.handler(t))
	defer server.Close()
	client, err := New(WithAPIKey("cg_test_conformance0000000000"), WithBaseURL(server.URL), WithClock(signingClock{}),
		WithLogger(slog.New(slog.NewTextHandler(&signingLogs{}, nil))), WithSigning(signing.Options{TestKey: signing.SecretText(key)}))
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if _, results := hub.seen(); len(results) == 1 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	_ = client.Close(context.Background())
	calls, results := hub.seen()
	if len(results) != 1 {
		t.Fatalf("no result was sent: %v", calls)
	}
	hub.mu.Lock()
	defer hub.mu.Unlock()
	if hub.idempotent != 0 {
		t.Errorf("%d signing calls carried an Idempotency-Key", hub.idempotent)
	}
}
