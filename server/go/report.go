package clikgate

import (
	"fmt"
	"strconv"
)

// The operations a SendFailure can name (SPEC 9.5).
const (
	// OperationGoal is one goal: it failed a local check, the private-mode guard, or the API refused it.
	OperationGoal = "goal"
	// OperationGoalsBatch is a whole background batch request that failed.
	OperationGoalsBatch = "goals.batch"
	// OperationConfig is loading the server SDK config.
	OperationConfig = "config"
)

// EventRef names one goal event in a SendFailure: its goal key and reference. While private mode is (or may be)
// on, Reference is "[redacted]".
type EventRef struct {
	Goal      string `json:"goal"`
	Reference string `json:"reference"`
}

// SendFailure is what OnError receives (and what Client.Goal returns) when goals couldn't be sent. Read it with
// errors.As. It never holds values, metadata, consent or hashed identifiers.
//
//	clikgate.WithOnError(func(err error) {
//		var f *clikgate.SendFailure
//		if errors.As(err, &f) && f.Dropped {
//			log.Printf("clikgate dropped %d goal(s): %s", len(f.Events), f.Err.Code)
//		}
//	})
type SendFailure struct {
	// Err is the error: its Kind, Code, HTTPStatus, RequestID, …
	Err *Error
	// Operation is OperationGoal, OperationGoalsBatch or OperationConfig.
	Operation string
	// Events are the goals concerned.
	Events []EventRef
	// Dropped is true when the goals won't be tried again.
	Dropped bool
}

// Error describes the failure (the class, code and the number of goals; never a value).
func (f *SendFailure) Error() string {
	what := "dropped"
	if !f.Dropped {
		what = "will be retried"
	}
	return fmt.Sprintf("clikgate: %s failed for %d goal(s), %s: %v", f.Operation, len(f.Events), what, f.Err)
}

// Unwrap gives the *Error, so errors.Is(err, clikgate.ErrQueueFull) and errors.As(err, &e) work.
func (f *SendFailure) Unwrap() error { return f.Err }

// eventRef names a goal for a SendFailure, redacting the reference while private mode may be on.
func (c *Client) eventRef(goal, reference string) EventRef {
	return EventRef{Goal: goal, Reference: c.shownReference(reference)}
}

// report handles a failure that can't simply be returned (SPEC 9.5): it logs it at error level (class, code,
// request ID, operation and the number of goals: never a reference, value or body), calls OnError, and returns the
// SendFailure so Goal can return it too. A panic inside OnError is caught and logged.
func (c *Client) report(err *Error, operation string, events []EventRef, dropped bool) *SendFailure {
	f := &SendFailure{Err: err, Operation: operation, Events: events, Dropped: dropped}
	attrs := []any{"code", err.Code, "class", string(err.Kind), "operation", operation, "events", len(events), "dropped", dropped}
	if err.RequestID != "" {
		attrs = append(attrs, "request_id", err.RequestID)
	}
	msg := "Clikgate " + operation + " failed (" + string(err.Kind) + " " + err.Code
	if err.RequestID != "" {
		msg += ", request " + err.RequestID
	}
	msg += ") for " + strconv.Itoa(len(events)) + " goal(s)"
	if dropped {
		msg += "; dropped"
	}
	c.log.Error(msg+".", attrs...)
	if c.onError != nil {
		c.callOnError(f)
	}
	return f
}

// callOnError runs OnError, turning a panic into a log line.
func (c *Client) callOnError(f *SendFailure) {
	defer func() {
		if p := recover(); p != nil {
			c.log.Error("The OnError function panicked; the SDK carried on.", "panic_type", fmt.Sprintf("%T", p))
		}
	}()
	c.onError(f)
}

// unknownGoal is the API's reason (and error code) for a goal name that isn't set up, when the organisation
// accepts only goals it has set up.
const unknownGoal = "unknown_goal"

// noteRefusedGoal logs one debug line when the API refused a goal because its name isn't set up (SPEC 15, 23.2):
// the goal name only, never the reference, customer ID, values or labels. The SDK never checks names itself and
// never remembers the refusal.
func (c *Client) noteRefusedGoal(goal, codeOrReason string) {
	if codeOrReason != unknownGoal {
		return
	}
	c.log.Debug("Goal `"+goal+"` isn't set up in Clikgate", "code", unknownGoal)
}
