package clikgate

import (
	"context"
	"sync"
	"time"

	"github.com/clikgate/clikgate-go/api"
)

// This file is the background sender of Client.Goal (SPEC 9.3).
//
// Goal puts each checked event at the back of a queue (first in, first out) and returns. One goroutine, started
// by the first queued goal, sends them with POST /v1/goals/events/batch:
//
//   - when the queue holds a full batch (batch size),
//   - when the flush timer ticks (flush interval),
//   - when Flush or Close asks.
//
// Because there is only one goroutine, at most one batch request is in flight, so requests leave in queue order.
// A whole batch that fails with an error worth retrying (network, timeout, 429, 5xx) goes back to the front of the
// queue; after 3 failed rounds an event is dropped. Everything dropped is reported to OnError: nothing is ever
// dropped silently.

// maxFailedRounds is how many failed batch rounds an event gets before it is dropped.
const maxFailedRounds = 3

// queuedGoal is one goal waiting in the queue.
type queuedGoal struct {
	wire   map[string]any
	rounds int // failed rounds so far
}

func (q *queuedGoal) goal() string      { return wireString(q.wire, "goal") }
func (q *queuedGoal) reference() string { return wireString(q.wire, "reference") }

// goalQueue holds the queued goals and runs the sender goroutine.
type goalQueue struct {
	c         *Client
	batchSize int
	maxSize   int
	interval  time.Duration

	mu      sync.Mutex
	items   []*queuedGoal
	started bool // the goroutine was started (or can no longer start, after Close)
	closed  bool

	wake    chan struct{}      // "a full batch is waiting" (holds at most one signal)
	flushes chan chan struct{} // Flush requests; the goroutine closes the channel it receives when done
	closing chan struct{}      // closed by Close
	done    chan struct{}      // closed when the goroutine has ended

	// runCtx is the context of the goroutine's requests; Close cancels it when its own deadline passes.
	runCtx context.Context
	cancel context.CancelFunc

	// syncSends counts Sync-mode sends in progress, so Flush and Close can wait for them.
	syncSends inflight
}

func newGoalQueue(c *Client) *goalQueue {
	ctx, cancel := context.WithCancel(context.Background())
	return &goalQueue{
		c:         c,
		batchSize: c.batchSize,
		maxSize:   c.maxQueueSize,
		interval:  c.flushInterval,
		wake:      make(chan struct{}, 1),
		flushes:   make(chan chan struct{}),
		closing:   make(chan struct{}),
		done:      make(chan struct{}),
		runCtx:    ctx,
		cancel:    cancel,
	}
}

// isClosed is true after Close.
func (q *goalQueue) isClosed() bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.closed
}

// enqueue adds a checked goal at the back of the queue. When the queue is full, the oldest goal is dropped to make
// room: it is reported (warning queue_full_dropped, OnError with queue_full) and its failure returned.
func (q *goalQueue) enqueue(wire map[string]any) error {
	q.mu.Lock()
	if q.closed {
		q.mu.Unlock()
		return q.c.report(localError("client_closed", "This Clikgate client is closed.", ""), OperationGoal,
			[]EventRef{q.c.eventRef(wireString(wire, "goal"), wireString(wire, "reference"))}, true)
	}
	var dropped *queuedGoal
	if len(q.items) >= q.maxSize {
		dropped = q.items[0]
		q.items[0] = nil // let the garbage collector take it
		q.items = q.items[1:]
	}
	q.items = append(q.items, &queuedGoal{wire: wire})
	full := len(q.items) >= q.batchSize
	if !q.started {
		q.started = true
		go q.run()
	}
	q.mu.Unlock()

	if full {
		select {
		case q.wake <- struct{}{}:
		default: // a signal is already waiting
		}
	}
	if dropped == nil {
		return nil
	}
	q.c.log.Warn(WarnQueueFullDropped, "The Clikgate goal queue is full; the oldest goal was dropped.", "max_queue_size", q.maxSize)
	return q.c.report(localError("queue_full", "The background queue was full: the oldest queued goal was dropped to make room. The goal you passed was queued; don't send it again.", ""), OperationGoal,
		[]EventRef{q.c.eventRef(dropped.goal(), dropped.reference())}, true)
}

// run is the sender goroutine. It ends after Close.
func (q *goalQueue) run() {
	defer close(q.done)
	ticker := time.NewTicker(q.interval)
	defer ticker.Stop()
	for {
		select {
		case <-q.closing:
			ticker.Stop()
			q.drain(true)
			return
		case <-ticker.C:
			if q.size() > 0 {
				q.drain(false)
			}
		case <-q.wake:
			q.sendFullBatches()
		case reply := <-q.flushes:
			q.drain(false)
			close(reply)
		}
	}
}

func (q *goalQueue) size() int {
	q.mu.Lock()
	defer q.mu.Unlock()
	return len(q.items)
}

// take removes up to n goals from the front of the queue.
func (q *goalQueue) take(n int) []*queuedGoal {
	q.mu.Lock()
	defer q.mu.Unlock()
	if n > len(q.items) {
		n = len(q.items)
	}
	batch := make([]*queuedGoal, n)
	copy(batch, q.items[:n])
	for i := 0; i < n; i++ {
		q.items[i] = nil
	}
	q.items = q.items[n:]
	return batch
}

// pushFront puts goals back at the front of the queue, in their order.
func (q *goalQueue) pushFront(goals []*queuedGoal) {
	if len(goals) == 0 {
		return
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	q.items = append(append([]*queuedGoal(nil), goals...), q.items...)
}

// sendFullBatches sends full batches while there are any; it stops after a batch that had to be put back.
func (q *goalQueue) sendFullBatches() {
	for {
		q.mu.Lock()
		full := len(q.items) >= q.batchSize
		q.mu.Unlock()
		if !full {
			return
		}
		if requeue := q.sendBatch(q.take(q.batchSize), false); len(requeue) > 0 {
			q.pushFront(requeue)
			return
		}
	}
}

// drain tries every goal queued now once, in batches. Goals that failed with a retryable error go back to the
// front. On the final drain (Close) nothing goes back: what can't be sent is reported as dropped.
func (q *goalQueue) drain(final bool) {
	remaining := q.size()
	var requeue []*queuedGoal
	for remaining > 0 {
		if q.runCtx.Err() != nil {
			// Close ran out of time: report what is left instead of sending it.
			q.dropAll(append(requeue, q.take(remaining)...))
			return
		}
		n := q.batchSize
		if n > remaining {
			n = remaining
		}
		batch := q.take(n)
		if len(batch) == 0 {
			break
		}
		remaining -= len(batch)
		requeue = append(requeue, q.sendBatch(batch, final)...)
	}
	q.pushFront(requeue)
}

// dropAll reports goals that the closing client could not send.
func (q *goalQueue) dropAll(goals []*queuedGoal) {
	if len(goals) == 0 {
		return
	}
	q.c.report(localError("client_closed", "The client closed before these goals could be sent.", ""), OperationGoalsBatch, q.refs(goals), true)
}

func (q *goalQueue) refs(goals []*queuedGoal) []EventRef {
	out := make([]EventRef, len(goals))
	for i, g := range goals {
		out[i] = q.c.eventRef(g.goal(), g.reference())
	}
	return out
}

// sendBatch checks and sends one batch, and returns the goals to put back in the queue.
func (q *goalQueue) sendBatch(batch []*queuedGoal, final bool) []*queuedGoal {
	c := q.c
	// Steps 2 and 3 of SPEC 9.1 run here, so private mode "auto" can load the config without blocking Goal.
	state := c.guardState(q.runCtx)
	sendable := make([]*queuedGoal, 0, len(batch))
	for _, g := range batch {
		if err := c.checkBeforeSend(state, g.wire); err != nil {
			c.report(asError(err), OperationGoal, q.refs([]*queuedGoal{g}), true)
			continue
		}
		sendable = append(sendable, g)
	}
	if len(sendable) == 0 {
		return nil
	}
	events := make([]map[string]any, len(sendable))
	for i, g := range sendable {
		events[i] = g.wire
	}
	res, err := c.req.Do(q.runCtx, &api.Call{Method: "POST", Path: "/v1/goals/events/batch", Body: map[string]any{"events": events}})
	if err == nil {
		q.readBatchAnswer(sendable, res)
		return nil
	}

	e := asError(err)
	for _, g := range sendable {
		c.noteRefusedGoal(g.goal(), e.Code)
	}
	if !isRetryable(e) || final {
		c.report(e, OperationGoalsBatch, q.refs(sendable), true)
		return nil
	}
	var keep, drop []*queuedGoal
	for _, g := range sendable {
		g.rounds++
		if g.rounds >= maxFailedRounds {
			drop = append(drop, g)
		} else {
			keep = append(keep, g)
		}
	}
	if len(drop) > 0 {
		c.report(e, OperationGoalsBatch, q.refs(drop), true)
	}
	return keep
}

// readBatchAnswer passes each failed item of a batch answer to OnError. Items are never retried on their own;
// a 200 duplicate is a success.
func (q *goalQueue) readBatchAnswer(sent []*queuedGoal, res *api.Result) {
	c := q.c
	result, err := decodeResult[GoalBatchResult](res)
	if err != nil || result == nil {
		return
	}
	for _, item := range result.Data {
		if item.Index < 0 || item.Index >= len(sent) {
			continue
		}
		g := sent[item.Index]
		if item.OK {
			if item.GoalEvent != nil {
				c.noteRefusedGoal(g.goal(), item.GoalEvent.Reason)
			}
			continue
		}
		var itemError any
		if item.Error != nil {
			itemError = item.Error
		}
		e := errorFromBatchItem(item.Status, itemError)
		c.noteRefusedGoal(g.goal(), e.Code)
		c.report(e, OperationGoal, q.refs([]*queuedGoal{g}), true)
	}
}

// flush asks the goroutine to try everything queued now, and waits for it (or for ctx).
func (q *goalQueue) flush(ctx context.Context) error {
	q.mu.Lock()
	started := q.started
	q.mu.Unlock()
	if !started {
		return nil
	}
	reply := make(chan struct{})
	select {
	case q.flushes <- reply:
	case <-q.done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
	select {
	case <-reply:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// close stops new goals and tells the goroutine to send what is queued and end.
func (q *goalQueue) close() {
	q.mu.Lock()
	if q.closed {
		q.mu.Unlock()
		return
	}
	q.closed = true
	wasStarted := q.started
	q.started = true // no goroutine may start from now on
	q.mu.Unlock()
	if wasStarted {
		close(q.closing)
	} else {
		close(q.done)
		q.cancel()
	}
}

// Flush sends everything queued (and waits for Sync-mode sends in flight): it returns when everything that was
// queued or in flight when it was called has been attempted (sent, failed or put back after a failure worth
// retrying). It returns ctx.Err() when the context ends first; the goals stay queued and are sent later.
//
// Call it before a serverless function returns.
//
//	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
//	defer cancel()
//	if err := client.Flush(ctx); err != nil {
//		log.Print("some goals were not sent yet")
//	}
func (c *Client) Flush(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := c.queue.flush(ctx); err != nil {
		return err
	}
	return c.queue.syncSends.wait(ctx)
}

// Close stops the background goroutine and its timer, sends what is still queued, stops the signing and the messages
// connection (a request in hand is still answered, a message in hand is still sent and its result reported), and
// waits for all of it, or for ctx. All of it happens at once, within the one deadline of ctx. Later Goal calls fail with client_closed. When ctx ends first, Close cancels the requests still
// running and returns ctx.Err(); the goals that could not be sent are passed to OnError, never dropped silently.
// Calling Close again is safe.
//
// nil means everything stopped: nothing more will be sent, and no goroutine of the client is left. When a signing
// callback of yours (Approve, OnDecision) is still running at the deadline, Close returns ctx.Err(), and a later
// Close (or one without a deadline, after its 5-second limit for signing) returns an error matching
// ErrStillRunning until that callback returns. Nothing more is sent for that request either way. A messages function of
// yours that passed its own time limit and still runs is such a callback too. Messages in hand are waited for as long
// as ctx allows, at most their own time limits (MessagesOptions.SendTimeout); they go on when ctx ends first, so give
// Close the time your provider needs.
//
//	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
//	defer cancel()
//	client.Close(ctx)
func (c *Client) Close(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	c.closeOnce.Do(func() {
		// The connections stop while the queue drains, under the same deadline
		c.closersDone = make(chan struct{})
		closeCtx := ctx
		go func() {
			defer close(c.closersDone)
			// At the same time, so each has the whole deadline
			var closers sync.WaitGroup
			for _, f := range c.closers {
				closers.Add(1)
				go func() {
					defer closers.Done()
					f(closeCtx)
				}()
			}
			closers.Wait()
		}()
	})
	q := c.queue
	q.close()
	select {
	case <-q.done:
	case <-ctx.Done():
		q.cancel()
		return ctx.Err()
	}
	q.cancel()
	if err := q.syncSends.wait(ctx); err != nil {
		return err
	}
	select {
	case <-c.closersDone:
	case <-ctx.Done():
		return ctx.Err()
	}
	if c.stillRunning != nil && c.stillRunning() {
		return &Error{Kind: KindClikgate, Code: "still_running", Message: "Close returned while a function of yours was still running past its deadline: a signing callback (approval or decision; nothing more is sent to Clikgate for that request) or a messages function."}
	}
	return nil
}

// inflight counts work in progress and lets callers wait until there is none.
type inflight struct {
	mu   sync.Mutex
	n    int
	zero chan struct{} // closed when n drops back to 0
}

func (f *inflight) add() {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.n == 0 {
		f.zero = make(chan struct{})
	}
	f.n++
}

func (f *inflight) done() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.n--
	if f.n == 0 {
		close(f.zero)
	}
}

// wait returns when nothing is in progress, or ctx.Err() when ctx ends first.
func (f *inflight) wait(ctx context.Context) error {
	f.mu.Lock()
	if f.n == 0 {
		f.mu.Unlock()
		return nil
	}
	zero := f.zero
	f.mu.Unlock()
	select {
	case <-zero:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
