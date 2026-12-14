package clikgate

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

func background(batch, maxQueue int) []Option {
	return []Option{WithSendMode(Background), WithBatchSize(batch), WithMaxQueueSize(maxQueue), WithFlushInterval(time.Hour)}
}

func TestQueueFullDropsOldest(t *testing.T) {
	ts := &testServer{}
	c, log, fails := newTestClient(t, ts, background(100, 2)...)
	ctx := context.Background()
	for _, ref := range []string{"A-1", "A-2"} {
		if err := c.Goal(ctx, "signup", GoalOptions{Reference: ref}); err != nil {
			t.Fatalf("Goal failed: %v", err)
		}
	}
	err := c.Goal(ctx, "signup", GoalOptions{Reference: "A-3"})
	if !errors.Is(err, ErrQueueFull) {
		t.Fatalf("want ErrQueueFull, got %v", err)
	}
	var e *Error
	if !errors.As(err, &e) || e.Kind != KindInvalidRequest || e.Code != "queue_full" {
		t.Fatal("want an InvalidRequestError queue_full")
	}
	if !log.has(WarnQueueFullDropped) {
		t.Error("want the queue_full_dropped warning")
	}
	// Goal's return value is the same failure OnError gets: about the oldest goal; the goal passed was queued
	var returned *SendFailure
	if !errors.As(err, &returned) || !returned.Dropped || len(returned.Events) != 1 || returned.Events[0].Reference != "A-1" {
		t.Fatal("Goal must return the failure of the dropped oldest goal, not of the goal it was given")
	}
	got := fails.all()
	if len(got) != 1 || !got[0].Dropped || len(got[0].Events) != 1 || got[0].Events[0].Reference != "A-1" {
		t.Fatal("OnError must name the oldest goal, dropped")
	}
	if err := c.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	reqs := ts.requests()
	if len(reqs) != 1 || reqs[0].path != "/v1/goals/events/batch" || eventCount(reqs[0]) != 2 {
		t.Fatal("want one batch with the two newest goals")
	}
	first := reqs[0].body["events"].([]any)[0].(map[string]any)
	if first["reference"] != "A-2" {
		t.Error("the batch must keep the queue order")
	}

	// An accidental retry of the goal that was passed (the caller ignored "don't retry Goal on queue_full") is
	// sent, and Clikgate's duplicate answer for the same goal and reference is a success, never an error:
	// a goal counts once per organisation, goal and reference (conformance case goals.send.duplicate_200).
	ts.mu.Lock()
	ts.answer = func(_ int, s seen) (int, string) {
		if s.path == "/v1/goals/events" {
			return 200, `{"object":"goal_event","id":"cnv_1","goal":"signup","reference":"A-3","status":"refused","reason":"already_counted_for_click","counted":false}`
		}
		return 200, `{"object":"list","data":[{"index":0,"ok":true,"status":200,"goal_event":{"object":"goal_event","id":"cnv_1","goal":"signup","reference":"A-3","status":"refused","reason":"already_counted_for_click","counted":false}}]}`
	}
	ts.mu.Unlock()
	if err := c.Goal(ctx, "signup", GoalOptions{Reference: "A-3"}); err != nil {
		t.Fatalf("a retried Goal must be queued: %v", err)
	}
	if err := c.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	reqs = ts.requests()
	if len(reqs) != 2 || eventCount(reqs[1]) != 1 || reqs[1].body["events"].([]any)[0].(map[string]any)["reference"] != "A-3" {
		t.Fatal("the retried goal must be sent with the same reference")
	}
	event, err := c.Goals.Send(ctx, "signup", GoalOptions{Reference: "A-3"})
	if err != nil || event == nil || event.Reference != "A-3" || event.Counted {
		t.Fatalf("a duplicate 200 must be a result, not an error: %v", err)
	}
	if n := len(fails.all()); n != 1 {
		t.Fatalf("the duplicate must not reach OnError: %d reports", n)
	}
}

func TestQueueRetriesThenDrops(t *testing.T) {
	ts := &testServer{answer: func(int, seen) (int, string) {
		return 503, `{"error":{"type":"server","code":"unavailable","message":"down"}}`
	}}
	c, _, fails := newTestClient(t, ts, background(100, 10)...)
	ctx := context.Background()
	if err := c.Goal(ctx, "signup", GoalOptions{Reference: "R-1"}); err != nil {
		t.Fatal(err)
	}
	for round := 1; round <= maxFailedRounds; round++ {
		if err := c.Flush(ctx); err != nil {
			t.Fatal(err)
		}
		if n := len(fails.all()); (round < maxFailedRounds && n != 0) || (round == maxFailedRounds && n != 1) {
			t.Fatalf("round %d: %d OnError calls", round, n)
		}
		if c.queue.size() != map[bool]int{true: 0, false: 1}[round == maxFailedRounds] {
			t.Fatalf("round %d: wrong queue size", round)
		}
	}
	if len(ts.requests()) != maxFailedRounds {
		t.Error("want one request per round")
	}
	if f := fails.all()[0]; !f.Dropped || f.Operation != OperationGoalsBatch || f.Err.HTTPStatus != 503 {
		t.Error("want a dropped goals.batch failure with the API's status")
	}
}

func TestQueueNonRetryableDroppedAtOnce(t *testing.T) {
	ts := &testServer{answer: func(int, seen) (int, string) {
		return 400, `{"error":{"type":"invalid_request","code":"invalid_goal","message":"bad"}}`
	}}
	c, _, fails := newTestClient(t, ts, background(100, 10)...)
	_ = c.Goal(context.Background(), "signup", GoalOptions{Reference: "R-1"})
	if err := c.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	if f := fails.all(); len(f) != 1 || !f[0].Dropped || c.queue.size() != 0 {
		t.Fatal("a 400 must be dropped and reported at once")
	}
}

func TestQueueBatchItemFailuresReported(t *testing.T) {
	ts := &testServer{answer: func(int, seen) (int, string) {
		return 200, `{"object":"list","data":[{"index":0,"ok":true,"status":201,"goal_event":{"object":"goal_event","status":"counted"}},` +
			`{"index":1,"ok":false,"status":422,"error":{"type":"invalid_request","code":"unknown_goal","message":"x"}}]}`
	}}
	c, log, fails := newTestClient(t, ts, background(2, 10)...)
	_ = c.Goal(context.Background(), "signup", GoalOptions{Reference: "R-1"})
	_ = c.Goal(context.Background(), "made_up", GoalOptions{Reference: "R-2"})
	if err := c.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	f := fails.all()
	if len(f) != 1 || f[0].Events[0].Goal != "made_up" || f[0].Err.Code != "unknown_goal" || f[0].Operation != OperationGoal {
		t.Fatal("the failed item must be reported on its own")
	}
	if !log.contains("Goal `made_up` isn't set up in Clikgate") {
		t.Error("want the unknown_goal debug line")
	}
}

func TestQueueFullBatchSendsWithoutFlush(t *testing.T) {
	done := make(chan struct{})
	var once sync.Once
	ts := &testServer{answer: func(int, seen) (int, string) {
		once.Do(func() { close(done) })
		return 200, `{"object":"list","data":[]}`
	}}
	c, _, _ := newTestClient(t, ts, background(3, 10)...)
	for i := 0; i < 3; i++ {
		_ = c.Goal(context.Background(), "signup", GoalOptions{Reference: fmt.Sprint("R-", i)})
	}
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("a full batch must be sent at once")
	}
}

func TestCloseEndsGoroutineAndRefusesGoals(t *testing.T) {
	ts := &testServer{}
	c, _, _ := newTestClient(t, ts, background(100, 10)...)
	_ = c.Goal(context.Background(), "signup", GoalOptions{Reference: "R-1"})
	if err := c.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	select {
	case <-c.queue.done:
	default:
		t.Fatal("the goroutine must have ended")
	}
	if len(ts.requests()) != 1 {
		t.Error("Close must send what was queued")
	}
	err := c.Goal(context.Background(), "signup", GoalOptions{Reference: "R-2"})
	if !errors.Is(err, ErrClientClosed) {
		t.Fatal("want ErrClientClosed after Close")
	}
	if err := c.Close(context.Background()); err != nil {
		t.Error("a second Close must be safe")
	}
}

func TestCloseWithoutGoals(t *testing.T) {
	c, _, _ := newTestClient(t, nil, background(100, 10)...)
	if err := c.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	select {
	case <-c.queue.done:
	default:
		t.Fatal("done must be closed")
	}
}

func TestFlushAndCloseRespectDeadline(t *testing.T) {
	release := make(chan struct{})
	ts := &testServer{answer: func(int, seen) (int, string) {
		<-release
		return 200, `{"object":"list","data":[]}`
	}}
	c, _, fails := newTestClient(t, ts, append(background(100, 10), WithTimeout(5*time.Second))...)
	defer close(release)
	_ = c.Goal(context.Background(), "signup", GoalOptions{Reference: "R-1"})
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	if err := c.Flush(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("Flush must return the context's error")
	}
	ctx2, cancel2 := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel2()
	if err := c.Close(ctx2); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("Close must return the context's error")
	}
	// Close cancelled the request: the goroutine ends and the goal is reported, never dropped silently.
	select {
	case <-c.queue.done:
	case <-time.After(2 * time.Second):
		t.Fatal("the goroutine must end after Close's deadline")
	}
	if len(fails.all()) != 1 || !fails.all()[0].Dropped {
		t.Fatal("the unsent goal must reach OnError")
	}
}

func TestQueueManyGoroutines(t *testing.T) {
	var mu sync.Mutex
	total := 0
	ts := &testServer{answer: func(_ int, s seen) (int, string) {
		mu.Lock()
		total += eventCount(s)
		mu.Unlock()
		return 200, `{"object":"list","data":[]}`
	}}
	c, _, fails := newTestClient(t, ts, background(7, 10000)...)
	var wg sync.WaitGroup
	for g := 0; g < 16; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < 25; i++ {
				_ = c.Goal(context.Background(), "signup", GoalOptions{Reference: fmt.Sprintf("G%d-%d", g, i)})
				if i%10 == 0 {
					_ = c.Flush(context.Background())
				}
			}
		}(g)
	}
	wg.Wait()
	if err := c.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if total != 400 || len(fails.all()) != 0 {
		t.Fatalf("want 400 goals sent and no failures, got %d", total)
	}
}

func TestOnErrorPanicRecovered(t *testing.T) {
	log := &testLog{}
	c, err := New(WithAPIKey(testKey), WithBaseURL("http://127.0.0.1:1"), WithLogger(log.logger()),
		WithOnError(func(error) { panic("boom") }))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close(context.Background())
	err = c.Goal(context.Background(), "", GoalOptions{Reference: "R-1"}) // invalid: reported locally
	if err == nil {
		t.Fatal("want the validation error back")
	}
	if !log.contains("The OnError function panicked") {
		t.Error("the panic must be logged")
	}
}

func TestSyncGoalReturnsAndReports(t *testing.T) {
	ts := &testServer{answer: func(int, seen) (int, string) {
		return 409, `{"error":{"type":"conflict","code":"private_mode_conflict","message":"x"}}`
	}}
	c, log, fails := newTestClient(t, ts, WithSendMode(Sync))
	err := c.Goal(context.Background(), "signup", GoalOptions{Reference: "SECRET-REF-1"})
	var e *Error
	if !errors.As(err, &e) || e.HTTPStatus != 409 {
		t.Fatal("Sync mode must return the API error")
	}
	reqs := ts.requests()
	if len(reqs) != 1 || reqs[0].path != "/v1/goals/events" || reqs[0].method != "POST" {
		t.Fatal("want one POST /v1/goals/events")
	}
	if len(fails.all()) != 1 {
		t.Fatal("the failure must also reach OnError")
	}
	if log.contains("SECRET-REF-1") {
		t.Error("error logs must not hold the reference")
	}
}

func TestSendFailureMessage(t *testing.T) {
	f := &SendFailure{Err: localError("queue_full", "x", ""), Operation: OperationGoal, Events: []EventRef{{Goal: "g", Reference: "SECRET"}}, Dropped: true}
	if msg := f.Error(); msg == "" || strings.Contains(msg, "SECRET") {
		t.Error("the message must not hold the reference")
	}
	if !errors.Is(f, ErrQueueFull) {
		t.Error("Unwrap must reach the *Error")
	}
}

// The default queue holds 10,000 goals, the max_queue_size of SPEC section 3, as in the other SDKs.
func TestTheDefaultQueueHoldsTenThousandGoals(t *testing.T) {
	c, err := New(WithAPIKey("cg_test_conformance0000000000"), WithBaseURL("http://localhost:1"))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close(context.Background())
	if c.maxQueueSize != 10_000 {
		t.Errorf("the default queue holds %d goals, want 10,000", c.maxQueueSize)
	}
}
