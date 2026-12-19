package clikgate

// The outgoing connection for messages (SPEC 40.6). The leased-request loop (internal/lease) paces it; here is what one
// turn asks, and that each request is handed out as soon as it is here: a slow provider holds up its own request only.

import (
	"context"
	"encoding/json"
	"errors"
	"sync/atomic"
	"time"

	"github.com/clikgate/clikgate-go/api"
	"github.com/clikgate/clikgate-go/internal/lease"
	"github.com/clikgate/clikgate-go/internal/sendmsg"
)

const (
	leaseWaitSeconds = 25
	// leaseTimeout is the deadline of a whole lease call: what it asks Clikgate to wait, and 10 seconds.
	leaseTimeout = (leaseWaitSeconds + 10) * time.Second
	// maxLeaseAnswer is the most a lease answer may hold, in bytes.
	maxLeaseAnswer = 8_388_608
	// declareEvery is how often the server says again what it has.
	declareEvery = 12 * time.Hour
	// maxHung is how many functions left running make the connection take nothing new.
	maxHung         = 50
	flowsSendingOff = "flows_sending_off"
)

// messagesConnection is the Kind of the messages loop. Only one goroutine, the loop's, calls Lease, Handle and Refused.
type messagesConnection struct {
	s *MessagesService
	// declareDue: the next turn declares first.
	declareDue atomic.Bool
	declaredAt time.Time
	// opened: the connection worked once, and said so.
	opened bool
	// refusal is the code of the last refusal logged; "" since the connection worked.
	refusal string
}

// Name is the kind's name.
func (k *messagesConnection) Name() string { return "messages" }

// Notices are the loop's lines on this connection. A refused key is said by Refused.
func (k *messagesConnection) Notices() lease.Notices {
	return lease.Notices{
		Unreachable:     "Clikgate messages: Clikgate can't be reached. No messages come in; trying again",
		UnreachableCode: messagesUnreachable,
	}
}

// Refused says why the connection waits: once, until it worked again.
func (k *messagesConnection) Refused(err *lease.StatusError) {
	code := messagesRefused
	if err.Code == flowsSendingOff {
		code = messagesSendingOff
	}
	if k.refusal == code {
		return
	}
	k.refusal = code
	if code == messagesSendingOff {
		k.s.c.log.Warn(code, "Clikgate messages: sending by flows is switched off for this organisation. The connection waits and asks again once a minute")
		return
	}
	k.s.c.log.Error("Clikgate messages: Clikgate refused the API key for the messages connection. It needs the scope messages:send. The connection waits until the key works", codeAttr(code))
}

// statusError is an error as the loop reads it: an answer of Clikgate's with its status and code, next to the error
// itself.
func statusError(err error) error {
	var e *Error
	if errors.As(err, &e) && e.HTTPStatus != 0 {
		return errors.Join(&lease.StatusError{Status: e.HTTPStatus, Code: e.Code}, e)
	}
	return err
}

// Lease is one turn: declare when it is due, wait until a place is free, and ask for as many requests as there are free
// places, so a leased request never waits here for another one.
func (k *messagesConnection) Lease(ctx context.Context) ([]lease.Item, error) {
	s := k.s
	if k.declareDue.Load() || s.c.clock.Now().Sub(k.declaredAt) >= declareEvery {
		if err := k.declare(ctx); err != nil {
			return nil, statusError(err)
		}
	}
	if s.counts.now().hung >= maxHung {
		s.c.log.Error("Clikgate messages: 50 of your functions passed their time limit and are still running. No new messages are taken in until some of them end: pass their context to what they call, or give them a time limit of their own", codeAttr(messagesFunctionsHang))
	}
	counts, err := s.counts.wait(ctx, func(c tallyCounts) bool { return c.places < s.concurrency && c.hung < maxHung })
	if err != nil {
		return nil, err
	}
	free := s.concurrency - counts.places
	noRetries := 0
	answer, err := s.c.req.Do(ctx, &api.Call{
		Method: "POST", Path: sendRequestsPath + "lease", MaxRetries: &noRetries, Timeout: leaseTimeout, LongPoll: true, MaxResponseBytes: maxLeaseAnswer,
		Body: map[string]any{"protocol": sendmsg.Protocol, "worker_id": s.workerID, "wait_seconds": leaseWaitSeconds, "max_requests": free, "channels": s.handler.channels()},
	})
	if err != nil {
		return nil, statusError(err)
	}
	leased, ok := sendmsg.ReadLease(answer.Body, free)
	if !ok {
		return nil, &Error{Kind: KindServer, Code: "invalid_response", Message: "The answer from Clikgate could not be read."}
	}
	k.refusal = ""
	if !k.opened {
		k.opened = true
		s.c.log.Info("Clikgate messages: connected; send requests come in over the outgoing connection", codeAttr(messagesOn))
	}
	items := make([]lease.Item, len(leased))
	for i, one := range leased {
		items[i] = lease.Item{LeaseID: one.LeaseID, Payload: one.Request}
	}
	return items, nil
}

// declare says what this server has. A network error, 401, 403, 429 and 5xx fail the turn. With any other refusal the
// server still sends, and tries again when the next declaring is due.
func (k *messagesConnection) declare(ctx context.Context) error {
	// Before the call: what changes while it runs is declared by the next turn
	k.declareDue.Store(false)
	if _, err := k.s.Declare(ctx, WithRequestMaxRetries(0)); err != nil {
		e := asError(err)
		status := e.HTTPStatus
		if status == 0 || status == 401 || status == 403 || status == 429 || status >= 500 {
			k.declareDue.Store(true)
			return err
		}
		k.s.c.log.Warn(messagesDeclareFailed, "Clikgate messages: Clikgate didn't take this server's variables ("+shownCode(e.Code)+"). Messages are still sent; it is tried again in 12 hours")
	}
	k.declaredAt = k.s.c.clock.Now()
	return nil
}

// Handle hands a request out and returns at once: it goes on in a goroutine of its own, on a place of the connection,
// until it is answered. Close waits for it.
func (k *messagesConnection) Handle(_ context.Context, item lease.Item) {
	request, ok := item.Payload.(json.RawMessage)
	if !ok {
		return
	}
	done := k.s.track(true)
	go func() {
		defer done()
		// Not the loop's context: what was started is finished
		ctx := context.Background()
		if handled := k.s.handler.handle(ctx, item.LeaseID, request); handled.kind == handledOutcome {
			k.s.handler.result(ctx, sendmsg.RequestID(request), item.LeaseID, handled.outcome)
		}
	}()
}
