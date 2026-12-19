// Package lease is the SDK's leased-request loop: a background loop that asks Clikgate for work ("leases" it),
// hands each piece of work to the handler registered for its kind, and owns the pacing between two asks.
//
// What a lease is: the SDK asks Clikgate "is there work for me?" with a long poll. Clikgate answers with up to a
// few requests, each lent ("leased") to this process for a short time. The process decides each request and sends
// the result back. If it doesn't answer in time, the lease runs out and Clikgate offers the request to another
// process. Nothing is ever opened for Clikgate to call in: every connection goes out from this process.
//
// The loop knows nothing about what the work is. Each kind of work is a Kind, registered by name:
//
//   - Lease asks Clikgate for work of that kind (one call) and returns the leased requests;
//   - Handle decides one leased request and sends its result.
//
// Message signing is one kind, the messages your own server sends are another. Kinds registered with one loop are
// handled one request at a time. Kinds that must not wait for each other get a loop each: signing has one, messages
// another, because a slow email provider must not hold up a signature (and messages hand their requests out at
// once, see messages_connection.go in the client).
//
// The pacing rules belong to the loop, the same for every kind (they are those of the signing specification,
// "The outgoing connection"):
//
//   - an answer with requests: each request is handled, one after another, and the loop asks again at once;
//   - an empty answer that came back in under a second: wait a second before asking again (no busy loop);
//   - a failed ask: wait floor(random × min(30000, 500 × 2^failures)) milliseconds ("full jitter") and ask again,
//     for ever; after the third failure in a row a warning is logged;
//   - Clikgate refused the API key (401 or 403): log an error once and ask again once a minute;
//   - nothing to ask for (ErrIdle): ask again in a minute.
//
// The loop runs in goroutines, which never keep a Go program alive: when main returns, the program ends. Stop ends
// the loop and waits for it.
package lease

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"runtime/debug"
	"sync"
	"sync/atomic"
	"time"
)

// The pacing of the loop.
const (
	// MinPollInterval is the shortest time between two asks that brought nothing.
	MinPollInterval = time.Second
	// MaxBackoff is the longest wait after a failed ask.
	MaxBackoff = 30 * time.Second
	// RefusedWait is the wait after Clikgate refused the API key, and after an ask that had nothing to ask for.
	RefusedWait = time.Minute
	// failuresBeforeWarning is how many failed asks in a row are logged as a warning (once).
	failuresBeforeWarning = 3
)

// ErrIdle is what a Kind's Lease returns when it has nothing to ask for right now (for signing: no key for any
// mode the API key covers). The loop then waits RefusedWait and asks the Kind again.
var ErrIdle = errors.New("lease: nothing to ask for")

// StatusError is an answer from Clikgate that isn't a success: its HTTP status and the error code it gave. A
// Kind's Lease returns it so the loop can tell a refused API key (401, 403) from any other failure.
type StatusError struct {
	// Status is the HTTP status code (a 2xx status for an answer nobody could read).
	Status int
	// Code is the error code of the answer ("lease_expired", "invalid_response", "http_502", …).
	Code string
}

// Error says what happened, with the status and the code only.
//
//	err := &StatusError{Status: 401, Code: "unauthorized"}
//	err.Error() // "Clikgate answered 401 unauthorized"
func (e *StatusError) Error() string {
	return "Clikgate answered " + itoa(e.Status) + " " + e.Code
}

// refused reports whether an error says that Clikgate refused the API key.
func refused(err error) bool {
	var status *StatusError
	return errors.As(err, &status) && (status.Status == 401 || status.Status == 403)
}

// Item is one leased request.
type Item struct {
	// Kind names the handler for this request. "" means the kind whose Lease returned it.
	Kind string
	// LeaseID is the lease Clikgate gave; the result is sent with it.
	LeaseID string
	// Payload is the request itself, as the kind read it.
	Payload any
}

// Notices are the log lines of a kind's connection: what to say when Clikgate refuses the API key, and when it
// can't be reached. Each line has a message for people and a stable code.
type Notices struct {
	Refused         string
	RefusedCode     string
	Unreachable     string
	UnreachableCode string
	// TimedOut is said instead of Unreachable when the failed asks timed out: Clikgate was reached, or may have
	// been, and the answer didn't come in time. "" means Unreachable is said.
	TimedOut     string
	TimedOutCode string
}

// timedOut reports whether a failed ask timed out: an error with a Timeout method that says so (the client's
// *clikgate.Error and net.Error have one), or a deadline.
func timedOut(err error) bool {
	var timeout interface{ Timeout() bool }
	return errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &timeout) && timeout.Timeout())
}

// Kind is one kind of leased work.
type Kind interface {
	// Name is the kind's name ("signing"). Items with this Kind go to this kind's Handle.
	Name() string
	// Lease asks Clikgate for work of this kind, once. It returns the leased requests (none when there is no
	// work), ErrIdle when there is nothing to ask for, a *StatusError for an answer that isn't a success, or any
	// other error for a call that failed. ctx ends when the loop stops.
	Lease(ctx context.Context) ([]Item, error)
	// Handle decides one leased request and sends its result. It logs its own problems: the loop goes on with
	// the next request whatever happens. ctx ends when the loop stops.
	Handle(ctx context.Context, item Item)
	// Notices are the lines the loop logs about this kind's connection.
	Notices() Notices
}

// Refuser is a Kind that tells Clikgate's refusals of the API key apart, and logs them itself instead of the loop.
// Refused is called for every refused ask in a row, so it remembers what it already said.
type Refuser interface {
	Refused(err *StatusError)
}

// Clock tells the time and waits. The client's clock is one.
type Clock interface {
	Now() time.Time
	// Sleep waits for d, or until ctx is done (it then returns ctx.Err()).
	Sleep(ctx context.Context, d time.Duration) error
}

// Options are what a loop needs.
type Options struct {
	// Logger is where the loop writes (slog.Default() when nil).
	Logger *slog.Logger
	// Clock is the clock (the real one when nil).
	Clock Clock
	// Random gives numbers in [0, 1) for the waits after failures (math/rand when nil).
	Random func() float64
}

// Loop asks for work and hands it out. Make it with New, Register its kinds, then Start it; Stop ends it. It is safe
// for use by several goroutines.
type Loop struct {
	logger *slog.Logger
	clock  Clock
	random func() float64

	mu      sync.Mutex
	kinds   []Kind
	byName  map[string]Kind
	started bool
	stopped bool
	cancel  context.CancelFunc
	// endHandling ends the context of requests being handled. Stop doesn't call it at once, so a request already
	// in hand is decided and its result sent; it is called when Stop's own ctx ends, or every goroutine returned.
	endHandling context.CancelFunc
	running     sync.WaitGroup
	active      atomic.Int32 // goroutines still running, for Busy

	// handling makes requests of every kind run one after another, never at once
	handling sync.Mutex
}

// New makes a loop that doesn't run yet.
//
//	loop := lease.New(lease.Options{Logger: logger})
//	_ = loop.Register(signingKind)
//	loop.Start()
//	defer loop.Stop(context.Background())
func New(opts Options) *Loop {
	l := &Loop{logger: opts.Logger, clock: opts.Clock, random: opts.Random, byName: map[string]Kind{}}
	if l.logger == nil {
		l.logger = slog.Default()
	}
	if l.clock == nil {
		l.clock = realClock{}
	}
	if l.random == nil {
		l.random = randomFloat
	}
	return l
}

// Register adds a kind of work. It must be called before Start, once per name.
//
//	if err := loop.Register(kind); err != nil { … } // the name is taken, or the loop already started
func (l *Loop) Register(kind Kind) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.started {
		return errors.New("lease: register kinds before Start")
	}
	if _, taken := l.byName[kind.Name()]; taken {
		return errors.New("lease: a kind with this name is already registered")
	}
	l.kinds = append(l.kinds, kind)
	l.byName[kind.Name()] = kind
	return nil
}

// Start starts asking for work: one goroutine per registered kind. Calling it again does nothing, and so does
// calling it after Stop.
//
//	loop.Start()
func (l *Loop) Start() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.started || l.stopped {
		return
	}
	l.started = true
	ctx, cancel := context.WithCancel(context.Background())
	l.cancel = cancel
	handling, endHandling := context.WithCancel(context.Background())
	l.endHandling = endHandling
	for _, kind := range l.kinds {
		l.running.Add(1)
		l.active.Add(1)
		go func(kind Kind) {
			defer l.running.Done()
			defer l.active.Add(-1)
			l.run(ctx, handling, kind)
		}(kind)
	}
}

// Busy reports whether a goroutine of the loop is still running: after a Stop that ran out of time, a handler
// (an application's callback) that hasn't returned.
//
//	if loop.Busy() { … }
func (l *Loop) Busy() bool { return l.active.Load() > 0 }

// Stop ends the loop in two steps. First the asking stops: an ask that is waiting is cancelled, as is any wait,
// and requests of the last answer not yet started are left (Clikgate offers them again when their lease runs out).
// A request already being handled goes on, so a decided result is still sent. Stop waits until every goroutine of
// the loop has returned; when ctx ends first, the request in hand sees its own ctx end too, and Stop returns
// ctx.Err(). A stopped loop can't be started again.
//
//	err := loop.Stop(ctx)
func (l *Loop) Stop(ctx context.Context) error {
	l.mu.Lock()
	l.stopped = true
	if l.cancel != nil {
		l.cancel()
	}
	endHandling := l.endHandling
	l.mu.Unlock()
	if endHandling == nil {
		return nil // never started
	}
	done := make(chan struct{})
	go func() {
		l.running.Wait()
		close(done)
	}()
	select {
	case <-done:
		endHandling()
		return nil
	case <-ctx.Done():
		endHandling()
		return ctx.Err()
	}
}

// Backoff is the wait after failures failed asks in a row, for a random number in [0, 1): a random part ("full
// jitter") of 500 ms doubled for each failure, at most 30 s.
//
//	lease.Backoff(1, 0.5) // 500 ms
//	lease.Backoff(20, 0.999) // 29.97 s
func Backoff(failures int, random float64) time.Duration {
	if failures > 16 {
		failures = 16
	}
	ceiling := math.Min(float64(MaxBackoff/time.Millisecond), 500*math.Pow(2, float64(failures)))
	return time.Duration(math.Floor(random*ceiling)) * time.Millisecond
}

// run is the loop of one kind: ask, handle, wait, ask again, until ctx ends. Requests are handled with handling,
// which outlives ctx (see Stop).
func (l *Loop) run(ctx, handling context.Context, kind Kind) {
	failures := 0
	refusedLogged, panicLogged := false, false
	for ctx.Err() == nil {
		started := l.clock.Now()
		items, err := l.ask(ctx, kind)
		if ctx.Err() != nil {
			return
		}
		var wait time.Duration
		switch {
		case errors.Is(err, ErrIdle):
			failures, refusedLogged = 0, false
			wait = RefusedWait
		case refused(err):
			// Not counted as a failure: the API key is wrong, and asking more often won't fix it
			if refuser, ok := kind.(Refuser); ok {
				var status *StatusError
				errors.As(err, &status)
				l.tell(refuser, status)
			} else if !refusedLogged {
				notices := kind.Notices()
				l.log(slog.LevelError, notices.Refused, notices.RefusedCode)
				refusedLogged = true
			}
			wait = RefusedWait
		case isPanic(err):
			// A bug, not the network: said at once, under its own code, once per run of failures
			failures++
			if !panicLogged {
				var p *panicked
				errors.As(err, &p)
				l.log(slog.LevelError, "Clikgate: asking for "+kind.Name()+" work failed because of an internal error", "lease_ask_failed", slog.String("panic_type", p.kind))
				l.log(slog.LevelDebug, "Clikgate: where asking for work failed", "lease_ask_failed", slog.String("stack", string(p.stack)))
				panicLogged = true
			}
			wait = Backoff(failures, l.random())
		case err != nil:
			failures++
			if failures == failuresBeforeWarning {
				notices := kind.Notices()
				if timedOut(err) && notices.TimedOut != "" {
					l.log(slog.LevelWarn, notices.TimedOut, notices.TimedOutCode)
				} else {
					l.log(slog.LevelWarn, notices.Unreachable, notices.UnreachableCode)
				}
			}
			wait = Backoff(failures, l.random())
		default:
			failures, refusedLogged, panicLogged = 0, false, false
			for _, item := range items {
				if ctx.Err() != nil {
					return
				}
				l.dispatch(handling, kind, item)
			}
			// A long poll paces the loop by itself. An empty answer that came back at once (no waiting asked
			// for, or a server that didn't wait) must not turn into a busy loop
			if len(items) == 0 && l.clock.Now().Sub(started) < MinPollInterval {
				wait = MinPollInterval
			}
		}
		if wait > 0 && l.clock.Sleep(ctx, wait) != nil {
			return
		}
	}
}

// panicked is the failure of an ask whose Lease panicked: counted as a failed ask, and logged as an internal
// error with the panic's type (its value isn't logged at error level: it could hold part of an answer).
type panicked struct {
	kind  string
	stack []byte
}

func (p *panicked) Error() string {
	return "lease: the ask failed because of an internal error (" + p.kind + ")"
}

func isPanic(err error) bool {
	var p *panicked
	return errors.As(err, &p)
}

// panicType names a recovered value's type ("runtime.boundsError", "string").
func panicType(value any) string { return fmt.Sprintf("%T", value) }

// ask is kind.Lease, with a panic turned into a failed ask: a bug in reading an answer must not end the program
// from a background goroutine.
func (l *Loop) ask(ctx context.Context, kind Kind) (items []Item, err error) {
	defer func() {
		if value := recover(); value != nil {
			items, err = nil, &panicked{kind: panicType(value), stack: debug.Stack()}
		}
	}()
	return kind.Lease(ctx)
}

// tell calls a kind's Refused; a panic there (a logger of the application's) must not end the program.
func (l *Loop) tell(refuser Refuser, err *StatusError) {
	defer func() { _ = recover() }()
	refuser.Refused(err)
}

// log writes one line with its code. A logger handler of the application's that panics is ignored, so it can't
// end the program from the loop's goroutine.
func (l *Loop) log(level slog.Level, message, code string, attrs ...any) {
	defer func() { _ = recover() }()
	l.logger.Log(context.Background(), level, message, append([]any{slog.String("code", code)}, attrs...)...)
}

// dispatch hands one request to the handler of its kind, one request at a time across every kind. A handler that
// panics is logged, and the loop goes on.
func (l *Loop) dispatch(ctx context.Context, from Kind, item Item) {
	name := item.Kind
	if name == "" {
		name = from.Name()
	}
	l.mu.Lock()
	handler := l.byName[name]
	l.mu.Unlock()
	if handler == nil {
		l.log(slog.LevelDebug, "Clikgate: a leased request of a kind this SDK doesn't handle was passed over", "lease_unknown_kind")
		return
	}
	l.handling.Lock()
	defer l.handling.Unlock()
	defer func() {
		if value := recover(); value != nil {
			l.log(slog.LevelError, "Clikgate: a leased request could not be handled because of an internal error", "lease_handler_failed", slog.String("panic_type", panicType(value)))
			l.log(slog.LevelDebug, "Clikgate: where handling a leased request failed", "lease_handler_failed", slog.String("stack", string(debug.Stack())))
		}
	}()
	item.Kind = name
	handler.Handle(ctx, item)
}
