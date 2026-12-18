package transport

// Port of server/signing/test/worker.test.ts: the outgoing connection against a stand-in for Clikgate that leases
// requests the way Clikgate does: one worker at a time, a lease that runs out, one stored result.

import (
	"context"
	"errors"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go/internal/lease"
	"github.com/clikgate/clikgate-go/signing/internal/engine"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

type queued struct {
	request  map[string]any
	state    string // pending, leased or done
	leaseID  string
	leasedTo string
	leases   int
	results  []*engine.Response
}

// hub is a stand-in for Clikgate's signing queue.
type hub struct {
	mu      sync.Mutex
	order   []string
	queue   map[string]*queued
	polls   []LeaseBody
	revoked []string
	fail    []any // an int status, or "network"
	counter int
}

func newHub() *hub { return &hub{queue: map[string]*queued{}} }

func (h *hub) add(t *testing.T, id string, mode sigcore.Mode) {
	t.Helper()
	text, err := sigcore.Canonicalize(map[string]any{"v": 1, "type": "inapp_message", "org": testOrg, "mode": string(mode), "apps": "all", "message_id": "iam_" + id, "version": 1, "variant": nil, "preview": false, "not_before": nil, "not_after": testNow + 86400, "message": map[string]any{"schema_version": 1}})
	if err != nil {
		t.Fatal("the document can't be written")
	}
	request := readJSON(t, `{"protocol":1,"id":"`+id+`","purpose":"publish","organization_id":"`+testOrg+`","mode":"`+string(mode)+`","created_at":`+strconv.Itoa(testNow)+`,"expires_at":`+strconv.Itoa(testNow+900)+`,"publisher":{"type":"user","email":"ada@payease.com","role":"marketing"},"approver":null,"documents":[]}`).(map[string]any)
	request["documents"] = []any{text}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.order = append(h.order, id)
	h.queue[id] = &queued{request: request, state: "pending"}
}

// expire is a lease that ran out: the request can be given to someone else.
func (h *hub) expire(id string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if item := h.queue[id]; item != nil && item.state == "leased" {
		item.state = "pending"
	}
}

func (h *hub) item(id string) queued {
	h.mu.Lock()
	defer h.mu.Unlock()
	return *h.queue[id]
}

func (h *hub) api(mode sigcore.Mode) API {
	return &fakeAPI{
		mode: mode,
		lease: func(body LeaseBody) (*LeaseAnswer, error) {
			h.mu.Lock()
			h.polls = append(h.polls, body)
			var failure any
			if len(h.fail) > 0 {
				failure, h.fail = h.fail[0], h.fail[1:]
			}
			h.mu.Unlock()
			if failure == "network" {
				return nil, errors.New("socket hang up")
			}
			if status, ok := failure.(int); ok {
				return nil, &lease.StatusError{Status: status, Code: "http_error"}
			}
			h.mu.Lock()
			defer h.mu.Unlock()
			answer := &LeaseAnswer{RevokedKeyIDs: append([]string{}, h.revoked...)}
			for _, id := range h.order {
				if len(answer.Requests) >= body.MaxRequests {
					break
				}
				item := h.queue[id]
				itemMode := sigcore.Mode(item.request["mode"].(string))
				if item.state != "pending" || !modeIn(body.Modes, itemMode) || (mode == sigcore.ModeTest && itemMode == sigcore.ModeLive) {
					continue
				}
				h.counter++
				item.state = "leased"
				item.leaseID = "lse_" + strconv.Itoa(h.counter)
				item.leasedTo = body.WorkerID
				item.leases++
				answer.Requests = append(answer.Requests, LeasedRequest{LeaseID: item.leaseID, LeaseSeconds: 30, Request: item.request, HasRequest: true})
			}
			return answer, nil
		},
		result: func(id, leaseID string, response *engine.Response) (ResultAnswer, error) {
			h.mu.Lock()
			defer h.mu.Unlock()
			item := h.queue[id]
			switch {
			case item == nil:
				return "", &lease.StatusError{Status: 404, Code: "not_found"}
			case item.state == "done":
				return ResultAlreadyCompleted, nil
			case item.leaseID != leaseID:
				return ResultLeaseExpired, nil
			}
			if response.Status == engine.StatusSigned {
				for _, list := range response.Signatures {
					for _, signature := range list {
						for _, revoked := range h.revoked {
							if signature.KID == revoked {
								return ResultKeyRevoked, nil
							}
						}
					}
				}
			}
			item.state = "done"
			item.results = append(item.results, response)
			return ResultAccepted, nil
		},
		getRequest: func(id string) (any, error) {
			h.mu.Lock()
			defer h.mu.Unlock()
			if item := h.queue[id]; item != nil {
				return item.request, nil
			}
			return nil, nil
		},
	}
}

func modeIn(modes []sigcore.Mode, mode sigcore.Mode) bool {
	for _, item := range modes {
		if item == mode {
			return true
		}
	}
	return false
}

// decisions collects the request IDs a signer decided.
type decisions struct {
	mu  sync.Mutex
	ids []string
}

func (d *decisions) add(record engine.DecisionRecord) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.ids = append(d.ids, record.RequestID)
}

func (d *decisions) list() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]string{}, d.ids...)
}

func signerWith(t *testing.T, decided *decisions, logger engine.Logger) *engine.Signer {
	t.Helper()
	return newSigner(t, engine.Options{
		Key:        []engine.KeyInput{engine.KeyText(key(t, "ed25519 live key 1").secretText)},
		BackupKey:  []engine.KeyInput{engine.KeyText(key(t, "ed25519 backup key 1").secretText)},
		TestKey:    []engine.KeyInput{engine.KeyText(key(t, "ed25519 test key 1").secretText)},
		Now:        fixedNow,
		Logger:     logger,
		OnDecision: decided.add,
	})
}

func TestEachRequestIsSignedExactlyOnceWithSeveralServers(t *testing.T) {
	h := newHub()
	for i := 0; i < 30; i++ {
		h.add(t, "sgr_"+strconv.Itoa(i), sigcore.ModeLive)
	}
	decided := &decisions{}
	workers := []*Worker{}
	for i := 0; i < 3; i++ {
		workers = append(workers, NewWorker(signerWith(t, decided, nil), h.api(sigcore.ModeLive), WorkerOptions{MaxRequests: 4}))
	}
	// All three poll at the same time, round after round, until the queue is empty
	for round := 0; round < 10; round++ {
		var group sync.WaitGroup
		for _, worker := range workers {
			group.Add(1)
			go func(worker *Worker) {
				defer group.Done()
				_, _ = worker.PollOnce(context.Background())
			}(worker)
		}
		group.Wait()
	}
	ids := decided.list()
	unique := map[string]bool{}
	for _, id := range ids {
		unique[id] = true
	}
	if len(ids) != 30 || len(unique) != 30 {
		t.Fatalf("%d decisions for %d requests, want each of 30 decided once", len(ids), len(unique))
	}
	live := key(t, "ed25519 live key 1").public
	leasedTo := map[string]bool{}
	for _, id := range h.order {
		item := h.item(id)
		if item.state != "done" || item.leases != 1 || len(item.results) != 1 || item.results[0].Status != engine.StatusSigned {
			t.Fatalf("request %s: not signed exactly once", id)
		}
		document := item.request["documents"].([]any)[0].(string)
		if !sigcore.VerifyDocument(live, sigcore.PurposeInAppMessage, []byte(document), item.results[0].Signatures[0][0]) {
			t.Errorf("request %s: the signature doesn't verify", id)
		}
		leasedTo[item.leasedTo] = true
	}
	ids3 := map[string]bool{}
	for _, worker := range workers {
		ids3[worker.WorkerID] = true
	}
	if len(ids3) != 3 {
		t.Errorf("the workers share an ID")
	}
	if len(leasedTo) < 2 {
		t.Errorf("the work was not shared")
	}
}

// gate holds the first server's answer until it is let go.
type gate struct{ release chan struct{} }

func TestALeaseThatRanOutGoesToAnotherServerAndOnlyOneResultIsStored(t *testing.T) {
	h := newHub()
	h.add(t, "sgr_slow", sigcore.ModeLive)
	decided := &decisions{}
	logger := &memoryLogger{}
	slowSigner := signerWith(t, decided, logger)
	fastSigner := signerWith(t, decided, nil)
	// The first server takes the request but answers only after its lease has run out and the second has answered
	g := gate{release: make(chan struct{})}
	slowAPI := h.api(sigcore.ModeLive).(*fakeAPI)
	innerResult := slowAPI.result
	slowAPI.result = func(id, leaseID string, response *engine.Response) (ResultAnswer, error) {
		<-g.release
		return innerResult(id, leaseID, response)
	}
	first := make(chan struct{})
	go func() {
		defer close(first)
		_, _ = NewWorker(slowSigner, slowAPI, WorkerOptions{}).PollOnce(context.Background())
	}()
	deadline := time.Now().Add(5 * time.Second)
	for h.item("sgr_slow").leases != 1 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if h.item("sgr_slow").leases != 1 {
		t.Fatal("the first server never held the lease")
	}
	h.expire("sgr_slow")
	if _, err := NewWorker(fastSigner, h.api(sigcore.ModeLive), WorkerOptions{}).PollOnce(context.Background()); err != nil {
		t.Fatal("the second poll failed")
	}
	close(g.release)
	<-first
	item := h.item("sgr_slow")
	if item.leases != 2 || len(item.results) != 1 {
		t.Errorf("leases %d, results %d: the late answer must not be stored", item.leases, len(item.results))
	}
	if !logger.has("debug", "signing_result_not_needed") {
		t.Errorf("the late answer was not noted")
	}
}

func TestATestAPIKeyIsOfferedTestRequestsOnly(t *testing.T) {
	h := newHub()
	h.add(t, "sgr_live", sigcore.ModeLive)
	h.add(t, "sgr_test", sigcore.ModeTest)
	decided := &decisions{}
	signer := signerWith(t, decided, nil)
	tester := NewWorker(signer, h.api(sigcore.ModeTest), WorkerOptions{})
	if got := tester.Modes(); len(got) != 1 || got[0] != sigcore.ModeTest {
		t.Errorf("a test API key covers %v", got)
	}
	if !tester.HoldsLiveKeyWithTestAPIKey() {
		t.Errorf("a live key next to a test API key is not noticed")
	}
	_, _ = tester.PollOnce(context.Background())
	if got := decided.list(); len(got) != 1 || got[0] != "sgr_test" {
		t.Errorf("decided %v", got)
	}
	production := NewWorker(signer, h.api(sigcore.ModeLive), WorkerOptions{})
	if got := production.Modes(); len(got) != 2 {
		t.Errorf("a live API key covers %v", got)
	}
	_, _ = production.PollOnce(context.Background())
	if got := decided.list(); len(got) != 2 || got[1] != "sgr_live" {
		t.Errorf("decided %v", got)
	}
	// A signer with only a live key and a test API key has nothing it may do: it doesn't even poll
	onlyLive := newSigner(t, engine.Options{Key: []engine.KeyInput{engine.KeyText(key(t, "ed25519 live key 1").secretText)}})
	idle := NewWorker(onlyLive, h.api(sigcore.ModeTest), WorkerOptions{})
	if given, err := idle.PollOnce(context.Background()); given != 0 || err != nil {
		t.Errorf("an idle worker was given requests")
	}
	if _, err := idle.Lease(context.Background()); err != lease.ErrIdle {
		t.Errorf("an idle worker's Lease is not ErrIdle")
	}
	for _, poll := range h.polls {
		if poll.WorkerID == idle.WorkerID {
			t.Errorf("an idle worker polled")
		}
	}
}

func TestToldItsMainKeyIsRevokedAServerSignsWithTheBackupKey(t *testing.T) {
	h := newHub()
	h.revoked = []string{key(t, "ed25519 live key 1").public.KeyID}
	h.add(t, "sgr_a", sigcore.ModeLive)
	_, _ = NewWorker(signerWith(t, &decisions{}, nil), h.api(sigcore.ModeLive), WorkerOptions{}).PollOnce(context.Background())
	a := h.item("sgr_a").results
	if len(a) != 1 || a[0].Status != engine.StatusSigned || len(a[0].Signatures[0]) != 1 || a[0].Signatures[0][0].KID != key(t, "ed25519 backup key 1").public.KeyID {
		t.Errorf("not signed with the backup key alone")
	}
	h.add(t, "sgr_b", sigcore.ModeLive)
	logger := &memoryLogger{}
	noBackup := newSigner(t, engine.Options{Key: []engine.KeyInput{engine.KeyText(key(t, "ed25519 live key 1").secretText)}, Now: fixedNow, Logger: logger})
	_, _ = NewWorker(noBackup, h.api(sigcore.ModeLive), WorkerOptions{}).PollOnce(context.Background())
	b := h.item("sgr_b").results
	if len(b) != 1 || b[0].Status != engine.StatusRefused || b[0].Reasons[0].Code != "signing_key_revoked" {
		t.Errorf("without a backup key the request is not refused as signing_key_revoked")
	}
	if !logger.has("warn", "signing_key_revoked") {
		t.Errorf("the revocation was not logged")
	}
}

// stepClock is a clock for the lease loop that returns at once from every wait and records it.
type stepClock struct {
	mu     sync.Mutex
	sleeps []time.Duration
	hook   func()
}

func (c *stepClock) Now() time.Time { return fixedNow() }

func (c *stepClock) Sleep(ctx context.Context, d time.Duration) error {
	c.mu.Lock()
	c.sleeps = append(c.sleeps, d)
	hook := c.hook
	c.mu.Unlock()
	if hook != nil {
		hook()
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	// Give the stop a moment to arrive, without a real wait
	time.Sleep(time.Millisecond)
	return ctx.Err()
}

func TestTheLoopBacksOffWaitsAMinuteWhenRefusedAndStops(t *testing.T) {
	h := newHub()
	h.fail = []any{"network", 503, 401, "network"}
	h.add(t, "sgr_1", sigcore.ModeLive)
	decided := &decisions{}
	logger := &memoryLogger{}
	zero := 0
	worker := NewWorker(signerWith(t, decided, logger), h.api(sigcore.ModeLive), WorkerOptions{WaitSeconds: &zero})
	clock := &stepClock{}
	signed := make(chan struct{})
	var once sync.Once
	clock.hook = func() {
		if len(decided.list()) > 0 {
			once.Do(func() { close(signed) })
		}
	}
	var lines logLines
	loop := lease.New(lease.Options{Logger: lines.logger(), Clock: clock, Random: func() float64 { return 0.5 }})
	if err := loop.Register(worker); err != nil {
		t.Fatal(err)
	}
	loop.Start()
	select {
	case <-signed:
	case <-time.After(5 * time.Second):
		t.Fatal("the request was never signed")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := loop.Stop(ctx); err != nil {
		t.Fatal("the loop did not stop")
	}
	clock.mu.Lock()
	sleeps := append([]time.Duration{}, clock.sleeps...)
	clock.mu.Unlock()
	want := []time.Duration{500 * time.Millisecond, time.Second, time.Minute, 2 * time.Second}
	for i, d := range want {
		if i >= len(sleeps) || sleeps[i] != d {
			t.Fatalf("waits %v, want them to start with %v", sleeps, want)
		}
	}
	if got := decided.list(); len(got) != 1 || got[0] != "sgr_1" {
		t.Errorf("decided %v", got)
	}
	if !lines.has("ERROR", "signing_connection_refused") || !lines.has("WARN", "signing_connection_failed") {
		t.Errorf("the refused key or the failures were not logged")
	}
	if h.polls[0].WaitSeconds != 0 {
		t.Errorf("the poll asked to wait")
	}
}
