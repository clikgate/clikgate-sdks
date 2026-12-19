package clikgate

// Counting what is in hand, and calling the application's functions with a time limit.

import (
	"context"
	"fmt"
	"regexp"
	"sync"
	"time"
)

// tally counts the requests in hand and the functions left running, and lets others wait for a change.
type tally struct {
	mu      sync.Mutex
	counts  tallyCounts
	changed chan struct{} // closed and replaced at each change
}

type tallyCounts struct {
	// inHand are the requests being handled, whichever way they came in.
	inHand int
	// places are those of the connection.
	places int
	// hung are functions of the application that passed their time limit and are still running.
	hung int
}

func (t *tally) change(update func(*tallyCounts)) {
	t.mu.Lock()
	defer t.mu.Unlock()
	update(&t.counts)
	if t.changed != nil {
		close(t.changed)
		t.changed = nil
	}
}

func (t *tally) now() tallyCounts {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.counts
}

// wait returns the counts once they are as wanted, or ctx.Err() when ctx ends first.
func (t *tally) wait(ctx context.Context, wanted func(tallyCounts) bool) (tallyCounts, error) {
	for {
		t.mu.Lock()
		counts := t.counts
		if t.changed == nil {
			t.changed = make(chan struct{})
		}
		changed := t.changed
		t.mu.Unlock()
		if wanted(counts) {
			return counts, nil
		}
		select {
		case <-changed:
		case <-ctx.Done():
			return counts, ctx.Err()
		}
	}
}

// How an application's function ended.
const (
	endedWell = iota
	endedWithError
	endedLate
)

// called is what came of calling a function of the application.
type called[T any] struct {
	value T
	end   int
	// why says how it ended when not well, for a log line: the type of an error or a panic, never its text.
	why string
}

var shownTypePattern = regexp.MustCompile(`^[A-Za-z0-9_.*/\[\]-]{1,120}$`)

// typeName is the type of a value as it may be logged. The value itself can hold an address.
func typeName(value any) string {
	name := fmt.Sprintf("%T", value)
	if shownTypePattern.MatchString(name) {
		return name
	}
	return "error"
}

// callApp runs a function of the application for at most limit, in a goroutine of its own: Go can't stop a function
// that doesn't look at its context, so one that doesn't return is left running, counted, and what it returns later is
// not used. Its context ends with limit and not with ctx: a webhook request whose caller hung up, or a Close, doesn't
// cut off a send half way. A panic, or runtime.Goexit, is an error.
func callApp[T any](ctx context.Context, functions *tally, limit time.Duration, fn func(ctx context.Context) (T, error)) called[T] {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), limit)
	defer cancel()
	late := called[T]{end: endedLate, why: "took longer than " + limit.String()}
	done := make(chan called[T], 1)
	var mu sync.Mutex
	returned, leftRunning := false, false
	go func() {
		out := called[T]{end: endedWithError, why: "ended its goroutine"}
		defer func() {
			if value := recover(); value != nil {
				out = called[T]{end: endedWithError, why: "panicked (" + typeName(value) + ")"}
			}
			mu.Lock()
			returned = true
			counted := leftRunning
			mu.Unlock()
			if counted {
				functions.change(func(c *tallyCounts) { c.hung-- })
			}
			done <- out
		}()
		value, err := fn(ctx)
		switch {
		case ctx.Err() != nil:
			// A function that gives up because its time is over doesn't know what became of its last call
			out = late
		case err != nil:
			out = called[T]{value: value, end: endedWithError, why: "returned an error (" + typeName(err) + ")"}
		default:
			out = called[T]{value: value}
		}
	}()
	timer := time.NewTimer(limit)
	defer timer.Stop()
	select {
	case out := <-done:
		return out
	case <-timer.C:
	}
	mu.Lock()
	if returned {
		mu.Unlock()
		return <-done
	}
	defer mu.Unlock()
	leftRunning = true
	functions.change(func(c *tallyCounts) { c.hung++ })
	return late
}
