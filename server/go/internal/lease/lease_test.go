package lease

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeClock moves time on by itself: Sleep records the wait, adds it to the time and returns at once (or with the
// context's error once the loop is stopped).
type fakeClock struct {
	mu     sync.Mutex
	now    time.Time
	sleeps []time.Duration
	// onSleep, when set, runs after each recorded wait
	onSleep func(count int)
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Sleep(ctx context.Context, d time.Duration) error {
	c.mu.Lock()
	c.sleeps = append(c.sleeps, d)
	c.now = c.now.Add(d)
	count := len(c.sleeps)
	hook := c.onSleep
	c.mu.Unlock()
	if hook != nil {
		hook(count)
	}
	return ctx.Err()
}

func (c *fakeClock) waits() []time.Duration {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]time.Duration{}, c.sleeps...)
}

// scriptedKind answers its asks from a script, one entry per ask, then empty answers.
type scriptedKind struct {
	name    string
	mu      sync.Mutex
	script  []func() ([]Item, error)
	asks    int
	handled []string
	// handle, when set, is called for each item
	handle func(item Item)
}

func (k *scriptedKind) Name() string { return k.name }

func (k *scriptedKind) Lease(ctx context.Context) ([]Item, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.asks++
	if len(k.script) == 0 {
		return nil, nil
	}
	next := k.script[0]
	k.script = k.script[1:]
	return next()
}

func (k *scriptedKind) Handle(ctx context.Context, item Item) {
	if k.handle != nil {
		k.handle(item)
	}
	k.mu.Lock()
	k.handled = append(k.handled, item.Kind+":"+item.LeaseID)
	k.mu.Unlock()
}

func (k *scriptedKind) Notices() Notices {
	return Notices{Refused: "refused", RefusedCode: "test_refused", Unreachable: "unreachable", UnreachableCode: "test_unreachable", TimedOut: "timed_out", TimedOutCode: "test_timed_out"}
}

func (k *scriptedKind) handledItems() []string {
	k.mu.Lock()
	defer k.mu.Unlock()
	return append([]string{}, k.handled...)
}

// logBuffer collects log lines as text.
type logBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *logBuffer) Write(p []byte) (int, error) {
	_, _ = collected.Write(p)
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *logBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func newLogger(buffer *logBuffer) *slog.Logger {
	return slog.New(slog.NewTextHandler(buffer, &slog.HandlerOptions{Level: slog.LevelDebug}))
}

func items(names ...string) func() ([]Item, error) {
	return func() ([]Item, error) {
		out := []Item{}
		for _, name := range names {
			out = append(out, Item{LeaseID: name})
		}
		return out, nil
	}
}

func fail(err error) func() ([]Item, error) {
	return func() ([]Item, error) { return nil, err }
}

func TestBackoffIsFullJitterCappedAt30Seconds(t *testing.T) {
	cases := []struct {
		failures int
		random   float64
		want     time.Duration
	}{
		{1, 0.5, 500 * time.Millisecond},
		{2, 0.5, time.Second},
		{3, 0.5, 2 * time.Second},
		{6, 0.5, 15 * time.Second},
		{20, 0.999, 29970 * time.Millisecond},
		{1, 0, 0},
	}
	for _, c := range cases {
		if got := Backoff(c.failures, c.random); got != c.want {
			t.Errorf("Backoff(%d, %v) = %v, want %v", c.failures, c.random, got, c.want)
		}
	}
}

// runUntil starts a loop and stops it once done() is true (or after many waits), then checks it ended.
func runUntil(t *testing.T, loop *Loop, clock *fakeClock, done func() bool) {
	t.Helper()
	stopped := make(chan struct{})
	var once sync.Once
	clock.onSleep = func(count int) {
		if done() || count > 100_000 {
			once.Do(func() { close(stopped) })
		}
	}
	loop.Start()
	select {
	case <-stopped:
	case <-time.After(5 * time.Second):
		t.Fatal("the loop never reached the expected state")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := loop.Stop(ctx); err != nil {
		t.Fatal("the loop did not stop")
	}
}

func TestTheLoopBacksOffWaitsAMinuteWhenRefusedAndWarnsAfterThreeFailures(t *testing.T) {
	// The reference's worker test: a network failure, a 503, a 401 and a network failure, then the request
	network := errors.New("socket hang up")
	kind := &scriptedKind{name: "signing", script: []func() ([]Item, error){
		fail(network),
		fail(&StatusError{Status: 503, Code: "http_error"}),
		fail(&StatusError{Status: 401, Code: "http_error"}),
		fail(network),
		items("lse_1"),
	}}
	clock := &fakeClock{now: time.Unix(1_796_083_260, 0)}
	var logs logBuffer
	loop := New(Options{Logger: newLogger(&logs), Clock: clock, Random: func() float64 { return 0.5 }})
	if err := loop.Register(kind); err != nil {
		t.Fatal(err)
	}
	runUntil(t, loop, clock, func() bool { return len(kind.handledItems()) > 0 })
	waits := clock.waits()
	want := []time.Duration{500 * time.Millisecond, time.Second, time.Minute, 2 * time.Second}
	if len(waits) < 4 || !equalDurations(waits[:4], want) {
		t.Errorf("waits = %v, want them to start with %v", waits, want)
	}
	if got := kind.handledItems(); len(got) != 1 || got[0] != "signing:lse_1" {
		t.Errorf("handled = %v", got)
	}
	text := logs.String()
	if !strings.Contains(text, "level=ERROR msg=refused code=test_refused") {
		t.Errorf("the refused API key was not logged as an error")
	}
	if !strings.Contains(text, "level=WARN msg=unreachable code=test_unreachable") {
		t.Errorf("the third failure in a row was not logged as a warning")
	}
}

func equalDurations(a, b []time.Duration) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestARefusedKeyIsLoggedOnceAndAskedAgainEveryMinute(t *testing.T) {
	refusedErr := &StatusError{Status: 403, Code: "forbidden"}
	kind := &scriptedKind{name: "signing", script: []func() ([]Item, error){fail(refusedErr), fail(refusedErr), fail(refusedErr)}}
	clock := &fakeClock{now: time.Unix(0, 0)}
	var logs logBuffer
	loop := New(Options{Logger: newLogger(&logs), Clock: clock, Random: func() float64 { return 0.5 }})
	_ = loop.Register(kind)
	runUntil(t, loop, clock, func() bool { return len(clock.waits()) >= 3 })
	waits := clock.waits()
	if !equalDurations(waits[:3], []time.Duration{time.Minute, time.Minute, time.Minute}) {
		t.Errorf("waits = %v", waits)
	}
	if n := strings.Count(logs.String(), "code=test_refused"); n != 1 {
		t.Errorf("the refusal was logged %d times, want once", n)
	}
	if strings.Contains(logs.String(), "test_unreachable") {
		t.Errorf("a refused key is not a failure to reach Clikgate")
	}
}

func TestAnEmptyAnswerAtOnceWaitsASecondAndALongPollDoesNot(t *testing.T) {
	clock := &fakeClock{now: time.Unix(0, 0)}
	kind := &scriptedKind{name: "signing", script: []func() ([]Item, error){
		// Came back at once with nothing: wait a second
		items(),
		// A long poll that waited 25 seconds and brought nothing: ask again at once
		func() ([]Item, error) {
			clock.mu.Lock()
			clock.now = clock.now.Add(25 * time.Second)
			clock.mu.Unlock()
			return nil, nil
		},
		// Requests: ask again at once
		items("lse_1"),
		items(),
	}}
	loop := New(Options{Logger: newLogger(&logBuffer{}), Clock: clock})
	_ = loop.Register(kind)
	runUntil(t, loop, clock, func() bool { return len(clock.waits()) >= 2 })
	waits := clock.waits()
	if !equalDurations(waits[:2], []time.Duration{time.Second, time.Second}) {
		t.Errorf("waits = %v", waits)
	}
	kind.mu.Lock()
	asks := kind.asks
	kind.mu.Unlock()
	if asks < 4 {
		t.Errorf("asked %d times before the second wait, want 4", asks)
	}
}

func TestNothingToAskForWaitsAMinute(t *testing.T) {
	kind := &scriptedKind{name: "signing", script: []func() ([]Item, error){fail(ErrIdle), fail(ErrIdle)}}
	clock := &fakeClock{now: time.Unix(0, 0)}
	var logs logBuffer
	loop := New(Options{Logger: newLogger(&logs), Clock: clock})
	_ = loop.Register(kind)
	runUntil(t, loop, clock, func() bool { return len(clock.waits()) >= 2 })
	if waits := clock.waits(); !equalDurations(waits[:2], []time.Duration{time.Minute, time.Minute}) {
		t.Errorf("waits = %v", waits)
	}
	if logs.String() != "" {
		t.Errorf("nothing to ask for is not worth a log line")
	}
}

func TestRequestsGoToTheHandlerOfTheirKindOneAfterAnother(t *testing.T) {
	var running, most int
	var mu sync.Mutex
	track := func(Item) {
		mu.Lock()
		running++
		if running > most {
			most = running
		}
		mu.Unlock()
		time.Sleep(2 * time.Millisecond)
		mu.Lock()
		running--
		mu.Unlock()
	}
	// The first kind's ask brings a request of its own, one of the second kind and one of no kind registered
	first := &scriptedKind{name: "first", handle: track, script: []func() ([]Item, error){
		func() ([]Item, error) {
			return []Item{{LeaseID: "a"}, {Kind: "second", LeaseID: "b"}, {Kind: "unknown", LeaseID: "c"}, {LeaseID: "d"}}, nil
		},
	}}
	second := &scriptedKind{name: "second", handle: track, script: []func() ([]Item, error){items("e", "f")}}
	clock := &fakeClock{now: time.Unix(0, 0)}
	loop := New(Options{Logger: newLogger(&logBuffer{}), Clock: clock})
	if err := loop.Register(first); err != nil {
		t.Fatal(err)
	}
	if err := loop.Register(second); err != nil {
		t.Fatal(err)
	}
	if err := loop.Register(&scriptedKind{name: "first"}); err == nil {
		t.Errorf("a second kind with a taken name was accepted")
	}
	runUntil(t, loop, clock, func() bool { return len(first.handledItems())+len(second.handledItems()) >= 5 })
	if got := first.handledItems(); strings.Join(got, ",") != "first:a,first:d" {
		t.Errorf("first handled %v", got)
	}
	got := second.handledItems()
	if len(got) != 3 || !containsAll(got, "second:b", "second:e", "second:f") {
		t.Errorf("second handled %v", got)
	}
	if most != 1 {
		t.Errorf("%d requests were handled at once, want one at a time", most)
	}
	if err := loop.Register(&scriptedKind{name: "late"}); err == nil {
		t.Errorf("a kind was registered after Start")
	}
}

func containsAll(list []string, want ...string) bool {
	for _, item := range want {
		found := false
		for _, have := range list {
			found = found || have == item
		}
		if !found {
			return false
		}
	}
	return true
}

func TestAHandlerThatPanicsIsLoggedAndTheLoopGoesOn(t *testing.T) {
	kind := &scriptedKind{name: "signing", script: []func() ([]Item, error){items("boom", "fine")}}
	kind.handle = func(item Item) {
		if item.LeaseID == "boom" {
			panic("a fault")
		}
	}
	clock := &fakeClock{now: time.Unix(0, 0)}
	var logs logBuffer
	loop := New(Options{Logger: newLogger(&logs), Clock: clock})
	_ = loop.Register(kind)
	runUntil(t, loop, clock, func() bool { return len(kind.handledItems()) >= 1 })
	if got := kind.handledItems(); len(got) != 1 || got[0] != "signing:fine" {
		t.Errorf("handled %v", got)
	}
	if !strings.Contains(logs.String(), "code=lease_handler_failed") {
		t.Errorf("the panic was not logged")
	}
}

// blockingKind waits in Lease until its context ends, as a long poll does.
type blockingKind struct {
	scriptedKind
	entered chan struct{}
}

func (k *blockingKind) Lease(ctx context.Context) ([]Item, error) {
	select {
	case k.entered <- struct{}{}:
	default:
	}
	<-ctx.Done()
	return nil, ctx.Err()
}

func TestStopCancelsAWaitingPollAndWaitsForTheGoroutine(t *testing.T) {
	kind := &blockingKind{scriptedKind: scriptedKind{name: "signing"}, entered: make(chan struct{}, 1)}
	loop := New(Options{Logger: newLogger(&logBuffer{})})
	_ = loop.Register(kind)
	loop.Start()
	loop.Start() // a second Start does nothing
	select {
	case <-kind.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("the loop never asked")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := loop.Stop(ctx); err != nil {
		t.Fatal("Stop did not end the loop")
	}
	// Stopped for good
	loop.Start()
	if err := loop.Stop(ctx); err != nil {
		t.Fatal("a second Stop failed")
	}
}

func TestStatusErrorSaysOnlyTheStatusAndTheCode(t *testing.T) {
	err := &StatusError{Status: 401, Code: "unauthorized"}
	if err.Error() != "Clikgate answered 401 unauthorized" || !refused(err) || refused(&StatusError{Status: 500}) || refused(errors.New("x")) {
		t.Errorf("StatusError is read wrongly")
	}
}

// handingKind answers its first ask with two requests and blocks in Handle until released or until its ctx ends.
type handingKind struct {
	blockingKind
	once     sync.Once
	inHand   chan struct{}
	release  chan struct{}
	mu       sync.Mutex
	handled  []string
	ctxEnded bool
}

func (k *handingKind) Lease(ctx context.Context) ([]Item, error) {
	first := false
	k.once.Do(func() { first = true })
	if first {
		return []Item{{LeaseID: "lse_1"}, {LeaseID: "lse_2"}}, nil
	}
	return k.blockingKind.Lease(ctx)
}

func (k *handingKind) Handle(ctx context.Context, item Item) {
	close(k.inHand)
	select {
	case <-k.release:
	case <-ctx.Done():
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	k.handled = append(k.handled, item.LeaseID)
	k.ctxEnded = ctx.Err() != nil
}

func newHandingKind() *handingKind {
	return &handingKind{blockingKind: blockingKind{scriptedKind: scriptedKind{name: "signing"}, entered: make(chan struct{}, 1)},
		inHand: make(chan struct{}), release: make(chan struct{})}
}

func TestStopLetsTheRequestInHandFinishAndLeavesTheRest(t *testing.T) {
	kind := newHandingKind()
	loop := New(Options{Logger: newLogger(&logBuffer{})})
	_ = loop.Register(kind)
	loop.Start()
	<-kind.inHand
	stopped := make(chan error, 1)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		stopped <- loop.Stop(ctx)
	}()
	time.Sleep(50 * time.Millisecond) // Stop has cancelled the asking; the request is still in hand
	close(kind.release)
	if err := <-stopped; err != nil {
		t.Fatalf("Stop: %v", err)
	}
	kind.mu.Lock()
	defer kind.mu.Unlock()
	if kind.ctxEnded {
		t.Errorf("the request in hand saw its ctx end although Stop had time left")
	}
	if len(kind.handled) != 1 || kind.handled[0] != "lse_1" {
		t.Errorf("handled = %v, want only the request in hand", kind.handled)
	}
}

func TestStopEndsTheRequestInHandAtItsDeadline(t *testing.T) {
	kind := newHandingKind()
	loop := New(Options{Logger: newLogger(&logBuffer{})})
	_ = loop.Register(kind)
	loop.Start()
	<-kind.inHand
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if err := loop.Stop(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Stop = %v, want its deadline", err)
	}
	for i := 0; i < 200; i++ {
		kind.mu.Lock()
		done := len(kind.handled) == 1 && kind.ctxEnded
		kind.mu.Unlock()
		if done {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Errorf("the request in hand never saw its ctx end")
}

// timeoutError is a failed ask that timed out, as the client's *clikgate.Error and net.Error say it.
type timeoutError struct{}

func (timeoutError) Error() string { return "timed out" }
func (timeoutError) Timeout() bool { return true }

func TestFailedAsksThatTimedOutAreNotBlamedOnTheConnection(t *testing.T) {
	kind := &scriptedKind{name: "signing", script: []func() ([]Item, error){
		fail(timeoutError{}), fail(timeoutError{}), fail(timeoutError{}), items("lse_1"),
	}}
	clock := &fakeClock{now: time.Unix(1_796_083_260, 0)}
	var logs logBuffer
	loop := New(Options{Logger: newLogger(&logs), Clock: clock, Random: func() float64 { return 0.5 }})
	_ = loop.Register(kind)
	runUntil(t, loop, clock, func() bool { return len(kind.handledItems()) > 0 })
	text := logs.String()
	if !strings.Contains(text, "code=test_timed_out") || strings.Contains(text, "test_unreachable") {
		t.Errorf("timed-out asks were logged as unreachable: %s", text)
	}
}

func TestALeaseThatPanicsCountsAsAFailedAsk(t *testing.T) {
	kind := &scriptedKind{name: "signing", script: []func() ([]Item, error){
		func() ([]Item, error) { panic("a bug in reading an answer") },
		items("lse_1"),
	}}
	clock := &fakeClock{now: time.Unix(1_796_083_260, 0)}
	loop := New(Options{Logger: newLogger(&logBuffer{}), Clock: clock, Random: func() float64 { return 0.5 }})
	_ = loop.Register(kind)
	runUntil(t, loop, clock, func() bool { return len(kind.handledItems()) > 0 })
	if waits := clock.waits(); len(waits) == 0 || waits[0] != 500*time.Millisecond {
		t.Errorf("the panic was not counted as a failed ask: waits %v", waits)
	}
}

func TestALeasePanicIsLoggedAsAnInternalErrorWithItsType(t *testing.T) {
	boom := func() ([]Item, error) { panic("a bug in reading an answer") }
	kind := &scriptedKind{name: "signing", script: []func() ([]Item, error){boom, boom, boom, boom, items("lse_1")}}
	clock := &fakeClock{now: time.Unix(1_796_083_260, 0)}
	var logs logBuffer
	loop := New(Options{Logger: newLogger(&logs), Clock: clock, Random: func() float64 { return 0.5 }})
	_ = loop.Register(kind)
	runUntil(t, loop, clock, func() bool { return len(kind.handledItems()) > 0 })
	text := logs.String()
	if strings.Count(text, "level=ERROR") != 1 || !strings.Contains(text, "code=lease_ask_failed panic_type=string") {
		t.Errorf("the panic was not logged once as lease_ask_failed with its type: %s", text)
	}
	if strings.Contains(text, "test_unreachable") || strings.Contains(text, "a bug in reading") {
		t.Errorf("the panic was blamed on the network, or its value was logged")
	}
}

// refuser tells refusals apart by itself.
type refuser struct {
	scriptedKind
	refused []string
}

func (k *refuser) Refused(err *StatusError) {
	k.mu.Lock()
	k.refused = append(k.refused, err.Code)
	k.mu.Unlock()
	panic("a logger that panics")
}

func TestAKindThatLogsItsOwnRefusalsIsToldOfEachAndTheLoopSaysNothing(t *testing.T) {
	kind := &refuser{scriptedKind: scriptedKind{name: "messages", script: []func() ([]Item, error){
		fail(&StatusError{Status: 403, Code: "sending_off"}), fail(fmt.Errorf("a turn: %w", &StatusError{Status: 401, Code: "unauthorized"}))}}}
	clock := &fakeClock{now: time.Unix(0, 0)}
	var logs logBuffer
	loop := New(Options{Logger: newLogger(&logs), Clock: clock, Random: func() float64 { return 0.5 }})
	_ = loop.Register(kind)
	runUntil(t, loop, clock, func() bool { return len(clock.waits()) >= 2 })
	if waits := clock.waits(); waits[0] != time.Minute || waits[1] != time.Minute {
		t.Errorf("waits = %v", waits)
	}
	kind.mu.Lock()
	defer kind.mu.Unlock()
	if strings.Join(kind.refused, ",") != "sending_off,unauthorized" || logs.String() != "" {
		t.Errorf("told of %v, logged %q", kind.refused, logs.String())
	}
}
