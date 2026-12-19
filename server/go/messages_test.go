package clikgate

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go/signing"
)

// messagesHub is a stand-in for Clikgate: it lends the requests put in queue, holds an ask while there are none, and
// records what it was sent.
type messagesHub struct {
	queue   chan string
	stop    chan struct{}
	mu      sync.Mutex
	calls   []hubCall
	answers map[string][]hubAnswer // by the last part of the path: used up one by one, then 200
	changed chan struct{}
}

type hubCall struct {
	path string // the last part: server, lease, start, result
	id   string
	body map[string]any
}

type hubAnswer struct {
	status int
	body   string
}

func (h *messagesHub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	data, _ := io.ReadAll(r.Body)
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/v1/send-requests/"), "/")
	call := hubCall{path: parts[len(parts)-1]}
	if len(parts) > 1 {
		call.id = parts[0]
	}
	_ = json.Unmarshal(data, &call.body)
	h.mu.Lock()
	h.calls = append(h.calls, call)
	close(h.changed)
	h.changed = make(chan struct{})
	var answer *hubAnswer
	if list := h.answers[call.path]; len(list) > 0 {
		answer, h.answers[call.path] = &list[0], list[1:]
	}
	h.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	if answer != nil {
		w.WriteHeader(answer.status)
		_, _ = io.WriteString(w, answer.body)
		return
	}
	if call.path != "lease" {
		_, _ = io.WriteString(w, `{"id":"x","status":"ok","variables":{"accepted":0,"refused":[]}}`)
		return
	}
	requests := []string{}
	most, _ := call.body["max_requests"].(float64)
	select {
	case one := <-h.queue:
		requests = append(requests, one)
	case <-r.Context().Done():
		return
	case <-h.stop:
		return
	}
	for more := true; more && len(requests) < int(most); {
		select {
		case one := <-h.queue:
			requests = append(requests, one)
		default:
			more = false
		}
	}
	_, _ = io.WriteString(w, `{"requests":[`+strings.Join(requests, ",")+`]}`)
}

func (h *messagesHub) seen(path string) []hubCall {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := []hubCall{}
	for _, call := range h.calls {
		if call.path == path {
			out = append(out, call)
		}
	}
	return out
}

// waitFor waits until count calls of path came in.
func (h *messagesHub) waitFor(t *testing.T, path string, count int) []hubCall {
	t.Helper()
	deadline := time.After(10 * time.Second)
	for {
		h.mu.Lock()
		changed := h.changed
		h.mu.Unlock()
		if calls := h.seen(path); len(calls) >= count {
			return calls
		}
		select {
		case <-changed:
		case <-deadline:
			t.Fatalf("%d calls of %s, want %d", len(h.seen(path)), path, count)
		}
	}
}

// result waits for the result of a request: "failed internal".
func (h *messagesHub) result(t *testing.T, id string) string {
	t.Helper()
	for count := 1; ; count++ {
		for _, call := range h.waitFor(t, "result", count) {
			if call.id == id {
				if call.body["lease_id"] != "lse_message" {
					t.Errorf("the result of %s has another lease", id)
				}
				return strings.TrimSpace(fmt.Sprint(call.body["status"], " ", orBlank(call.body["code"])))
			}
		}
	}
}

func orBlank(v any) string { s, _ := v.(string); return s }

// emailRequest is a send request of a Test email.
func emailRequest(id string) string {
	return `{"object":"send_request","id":"` + id + `","protocol":1,"livemode":false,"channel":"email","customer_id":"user_8841","flow_id":"flw_1","step_id":"stp_1","purpose":"marketing","expires_at":"2100-01-01T00:00:00Z","variable_style":"{{ }}",` +
		`"variables":[{"name":"first_name","source":"server","kind":"text","fallback":"there"},{"name":"unsubscribe_url","source":"server","kind":"link","fallback":null}],` +
		`"email":{"subject":"Hi {{first_name}}","from_name":null,"html":"<p>{{first_name}}: Your order is on its way</p><a href=\"{{unsubscribe_url}}\">Stop</a>","text":null,"provider_template_id":null}}`
}

func leasedEmail(id string) string {
	return `{"lease_id":"lse_message","lease_seconds":60,"request":` + emailRequest(id) + `}`
}

// messagesClient is a client that talks to a hub. Its clock waits a millisecond for every wait.
func messagesClient(t *testing.T, options MessagesOptions, more ...Option) (*Client, *messagesHub, *signingLogs) {
	t.Helper()
	signingTestKey(t)
	t.Setenv("CLIKGATE_WEBHOOK_SECRET", "")
	hub := &messagesHub{queue: make(chan string, 200), stop: make(chan struct{}), answers: map[string][]hubAnswer{}, changed: make(chan struct{})}
	server := httptest.NewServer(hub)
	logs := &signingLogs{}
	client, err := New(append([]Option{WithAPIKey("cg_test_conformance0000000000"), WithBaseURL(server.URL), WithClock(signingClock{}), WithMessages(options),
		WithLogger(slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug})))}, more...)...)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = client.Close(ctx)
		close(hub.stop)
		server.Close()
	})
	client.Messages.OnValues(func(context.Context, ValuesRequest) (map[string]any, error) {
		return map[string]any{"first_name": "Ada Lovelace", "unsubscribe_url": "https://shop.example/stop?u=1"}, nil
	})
	client.Messages.OnContact(func(context.Context, ContactRequest) (any, error) { return "ada@example.com", nil })
	return client, hub, logs
}

func onEmail(t *testing.T, client *Client, fn SendFunc) {
	t.Helper()
	if err := client.Messages.OnSend(ChannelEmail, fn); err != nil {
		t.Fatal(err)
	}
}

func accept(context.Context, *Message) (SendOutcome, error) { return OutcomeAccepted(), nil }

func connect(t *testing.T, client *Client) {
	t.Helper()
	if err := client.Messages.Connect(); err != nil {
		t.Fatal(err)
	}
}

func hasLine(logs *signingLogs, code string) bool { return count(logs, code) > 0 }

func count(logs *signingLogs, code string) int {
	return strings.Count(logs.String()+"\n", "code="+code+" ") + strings.Count(logs.String()+"\n", "code="+code+"\n")
}

// until waits for something that has no call to wait for.
func until(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for i := 0; i < 2000; i++ {
		if ok() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("never happened: " + what)
}

func TestAMessageIsFilledHereSentHereAndOnlyItsOutcomeLeaves(t *testing.T) {
	client, hub, logs := messagesClient(t, MessagesOptions{})
	if err := client.Messages.SetVariables([]MessageVariable{{Name: "first_name", Description: strings.Repeat("é", 130)}}); err != nil {
		t.Fatal(err)
	}
	got := make(chan Message, 1)
	onEmail(t, client, func(_ context.Context, m *Message) (SendOutcome, error) { got <- *m; return SendOutcome{}, nil })
	connect(t, client)
	connect(t, client) // again: nothing
	hub.queue <- leasedEmail("srq_1")
	if result := hub.result(t, "srq_1"); result != "accepted" {
		t.Errorf("result %q", result)
	}
	m := <-got
	want := EmailContent{Subject: "Hi Ada Lovelace", HTML: `<p>Ada Lovelace: Your order is on its way</p><a href="https://shop.example/stop?u=1">Stop</a>`, Headers: map[string]string{"List-Unsubscribe": "<https://shop.example/stop?u=1>"}}
	if !reflect.DeepEqual(*m.Email, want) || m.Contact != "ada@example.com" || m.ID != "srq_1" || m.CustomerID != "user_8841" || m.FlowID != "flw_1" || m.StepID != "stp_1" || m.Purpose != "marketing" || m.SMS != nil || m.Push != nil {
		t.Errorf("the send function got something else: %q %q", m.Email.Subject, m.Email.HTML)
	}
	declared := hub.seen("server")
	if len(declared) != 1 {
		t.Fatalf("declared %d times", len(declared))
	}
	variable := declared[0].body["variables"].([]any)[0].(map[string]any)
	if len([]rune(variable["description"].(string))) != 120 || fmt.Sprint(declared[0].body["channels"]) != "[email]" || declared[0].body["sdk"].(map[string]any)["name"] != "go" {
		t.Error("the declaration is wrong")
	}
	started := hub.seen("start")[0].body
	if !attemptPattern.MatchString(orBlank(started["attempt_id"])) || len(started) != 2 {
		t.Errorf("start was sent %d fields", len(started))
	}
	hub.mu.Lock()
	sent := fmt.Sprint(hub.calls)
	hub.mu.Unlock()
	for _, secret := range []string{"Ada", "ada@", "user_8841", "shop.example"} {
		if strings.Contains(sent, secret) {
			t.Errorf("%q went to Clikgate", secret)
		}
	}
	if count(logs, "messages_on") != 1 {
		t.Error("the connection didn't say once that it opened")
	}
}

// What ends a message after start, for every way a send function can end.
func TestHowASendFunctionEnds(t *testing.T) {
	boom := errors.New("ada@example.com password=1234")
	for name, test := range map[string]struct {
		send SendFunc
		want string
		line string
	}{
		"nothing":             {func(context.Context, *Message) (SendOutcome, error) { return SendOutcome{}, nil }, "accepted", ""},
		"an error":            {func(context.Context, *Message) (SendOutcome, error) { return SendOutcome{}, boom }, "failed internal", "messages_send_failed"},
		"accepted + an error": {func(context.Context, *Message) (SendOutcome, error) { return OutcomeAccepted(), boom }, "accepted", "messages_send_failed"},
		"retry + an error":    {func(context.Context, *Message) (SendOutcome, error) { return OutcomeRetry(OutcomeRateLimited, 0), boom }, "retry rate_limited", "messages_send_failed"},
		"failed + an error": {func(context.Context, *Message) (SendOutcome, error) {
			return OutcomeFailed(OutcomeProviderRejected), boom
		}, "failed provider_rejected", "messages_send_failed"},
		"a panic":        {func(context.Context, *Message) (SendOutcome, error) { panic(boom) }, "failed internal", "messages_send_failed"},
		"runtime.Goexit": {func(context.Context, *Message) (SendOutcome, error) { runtime.Goexit(); return OutcomeAccepted(), nil }, "failed internal", "messages_send_failed"},
		"a code of another": {func(context.Context, *Message) (SendOutcome, error) {
			return OutcomeRetry(OutcomeProviderRejected, 0), nil
		}, "failed internal", "messages_invalid_outcome"},
		"no such status":       {func(context.Context, *Message) (SendOutcome, error) { return SendOutcome{Status: "sent"}, nil }, "failed internal", "messages_invalid_outcome"},
		"a code and no status": {func(context.Context, *Message) (SendOutcome, error) { return SendOutcome{Code: "internal"}, nil }, "failed internal", "messages_invalid_outcome"},
		"gives up too late, with a retry": {func(ctx context.Context, _ *Message) (SendOutcome, error) {
			<-ctx.Done()
			return OutcomeRetry(OutcomeProviderUnavailable, 0), ctx.Err()
		}, "failed internal", "messages_send_failed"},
	} {
		t.Run(name, func(t *testing.T) {
			client, hub, logs := messagesClient(t, MessagesOptions{SendTimeout: 300 * time.Millisecond})
			onEmail(t, client, test.send)
			connect(t, client)
			hub.queue <- leasedEmail("srq_1")
			if result := hub.result(t, "srq_1"); result != test.want {
				t.Errorf("result %q, want %q", result, test.want)
			}
			if test.line != "" && !hasLine(logs, test.line) {
				t.Errorf("no line %s", test.line)
			}
			if test.line == "" && strings.Contains(logs.String(), "level=ERROR") {
				t.Error("an error was logged")
			}
		})
	}
}

func TestAContactIsAnythingAndNothingIsNoContact(t *testing.T) {
	type phone struct{ Number string }
	var nobody *phone
	blank := ""
	for name, test := range map[string]struct {
		contact any
		err     error
		want    string
	}{
		"a struct": {phone{"0801"}, nil, "accepted"}, "a list": {[]string{"token"}, nil, "accepted"},
		"nil": {nil, nil, "skipped no_contact"}, "empty": {"", nil, "skipped no_contact"}, "an empty list": {[]string{}, nil, "skipped no_contact"},
		"a nil pointer": {nobody, nil, "skipped no_contact"}, "a pointer to an empty text": {&blank, nil, "skipped no_contact"}, "the zero outcome": {SendOutcome{}, nil, "skipped no_contact"},
		"an outcome": {OutcomeSkipped(OutcomeOptedOut), nil, "skipped opted_out"}, "a wrong outcome": {OutcomeSkipped("bored"), nil, "failed internal"},
		"an error": {"ada@example.com", errors.New("ada@example.com"), "retry internal"},
	} {
		t.Run(name, func(t *testing.T) {
			client, hub, _ := messagesClient(t, MessagesOptions{})
			client.Messages.OnContact(func(context.Context, ContactRequest) (any, error) { return test.contact, test.err })
			onEmail(t, client, func(_ context.Context, m *Message) (SendOutcome, error) {
				if !reflect.DeepEqual(m.Contact, test.contact) {
					t.Error("the contact is another one")
				}
				return OutcomeAccepted(), nil
			})
			connect(t, client)
			hub.queue <- leasedEmail("srq_1")
			if result := hub.result(t, "srq_1"); result != test.want {
				t.Errorf("result %q, want %q", result, test.want)
			}
			if started := len(hub.seen("start")); (started == 1) != (test.want == "accepted") {
				t.Errorf("started %d times", started)
			}
		})
	}
}

// A slow provider holds up its own message only, and no more is asked for than there are free places.
func TestASlowSendHoldsUpNothingElse(t *testing.T) {
	client, hub, _ := messagesClient(t, MessagesOptions{Concurrency: 2})
	release := make(chan struct{})
	onEmail(t, client, func(_ context.Context, m *Message) (SendOutcome, error) {
		if strings.HasPrefix(m.ID, "srq_slow") {
			<-release
		}
		return OutcomeAccepted(), nil
	})
	hub.queue <- leasedEmail("srq_slow1")
	connect(t, client)
	hub.waitFor(t, "start", 1)
	for i := 0; i < 5; i++ {
		id := "srq_" + strconv.Itoa(i)
		hub.queue <- leasedEmail(id)
		hub.result(t, id)
	}
	hub.queue <- leasedEmail("srq_slow2")
	hub.waitFor(t, "start", 7)
	asked := len(hub.seen("lease"))
	time.Sleep(50 * time.Millisecond)
	if now := len(hub.seen("lease")); now != asked {
		t.Error("it asks with no free place")
	}
	for i, call := range hub.seen("lease") {
		if want := map[bool]float64{true: 2, false: 1}[i == 0]; call.body["max_requests"] != want {
			t.Errorf("ask %d: max_requests %v, want %v", i, call.body["max_requests"], want)
		}
	}
	close(release)
	hub.result(t, "srq_slow1")
	hub.result(t, "srq_slow2")
}

func TestARequestIsSentOncePerProcessUnlessItMayBeTriedAgain(t *testing.T) {
	client, hub, _ := messagesClient(t, MessagesOptions{})
	var mu sync.Mutex
	sends := map[string]int{}
	onEmail(t, client, func(_ context.Context, m *Message) (SendOutcome, error) {
		mu.Lock()
		defer mu.Unlock()
		sends[m.ID]++
		if m.ID == "srq_again" && sends[m.ID] == 1 {
			return OutcomeRetry(OutcomeRateLimited, time.Second), nil
		}
		return OutcomeAccepted(), nil
	})
	connect(t, client)
	for _, id := range []string{"srq_once", "srq_again", "srq_once", "srq_again", "srq_again"} {
		before := len(hub.seen("lease"))
		hub.queue <- leasedEmail(id)
		hub.waitFor(t, "lease", before+1)
		until(t, "nothing in hand", func() bool { return len(hub.queue) == 0 && client.Messages.counts.now().inHand == 0 })
	}
	hub.waitFor(t, "result", 3)
	mu.Lock()
	defer mu.Unlock()
	if sends["srq_once"] != 1 || sends["srq_again"] != 2 {
		t.Errorf("sent %v", sends)
	}
	starts := hub.seen("start")
	attempts := map[any]bool{}
	for _, call := range starts {
		attempts[call.body["attempt_id"]] = true
	}
	if len(attempts) != 3 {
		t.Errorf("%d attempt IDs for 3 handlings", len(attempts))
	}
	for _, call := range hub.seen("result") {
		if call.body["status"] == "retry" && call.body["retry_after_seconds"] != 30.0 {
			t.Errorf("retry after %v", call.body["retry_after_seconds"])
		}
	}
}

func TestTheNewestTenThousandAreRemembered(t *testing.T) {
	client, _, _ := messagesClient(t, MessagesOptions{})
	h := client.Messages.handler
	for i := 0; i < maxStarted+1; i++ {
		h.remember(strconv.Itoa(i))
	}
	if len(h.started) != maxStarted || h.order.Len() != maxStarted || !h.take("0") || h.take("1") || h.take(strconv.Itoa(maxStarted)) {
		t.Errorf("%d are remembered", len(h.started))
	}
}

// Functions that never return don't pile up without end.
func TestTheConnectionStopsTakingMessagesWhileFiftyFunctionsHang(t *testing.T) {
	client, hub, logs := messagesClient(t, MessagesOptions{Concurrency: 20, SendTimeout: 20 * time.Millisecond})
	release := make(chan struct{})
	onEmail(t, client, func(_ context.Context, m *Message) (SendOutcome, error) {
		if m.ID != "srq_last" {
			<-release
		}
		return OutcomeRetry(OutcomeInternal, 0), nil // too late: not used
	})
	connect(t, client)
	for i := 0; i < maxHung; i++ {
		hub.queue <- leasedEmail("srq_" + strconv.Itoa(i))
	}
	for _, call := range hub.waitFor(t, "result", maxHung) {
		if call.body["status"] != "failed" {
			t.Errorf("a function that took too long is %v", call.body["status"])
		}
	}
	hub.queue <- leasedEmail("srq_last") // ends the ask that was already waiting
	hub.result(t, "srq_last")
	until(t, "the line", func() bool { return hasLine(logs, "messages_functions_hang") })
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	client.Messages.close(ctx)
	if !client.Messages.busy() {
		t.Error("messages don't say that functions still run")
	}
	close(release)
	until(t, "every function returned", func() bool { return client.Messages.counts.now().hung == 0 })
	if count(logs, "messages_functions_hang") != 1 {
		t.Error("the line was logged more than once")
	}
}

func TestTheConnectionGoesOnOnceFunctionsEnd(t *testing.T) {
	client, hub, _ := messagesClient(t, MessagesOptions{})
	client.Messages.counts.change(func(c *tallyCounts) { c.hung = maxHung })
	onEmail(t, client, accept)
	connect(t, client)
	hub.waitFor(t, "server", 1)
	time.Sleep(30 * time.Millisecond)
	if len(hub.seen("lease")) != 0 {
		t.Fatal("it asked for more")
	}
	client.Messages.counts.change(func(c *tallyCounts) { c.hung-- })
	hub.queue <- leasedEmail("srq_1")
	hub.result(t, "srq_1")
	client.Messages.counts.change(func(c *tallyCounts) { c.hung = 0 })
}

func TestRefusalsAreSaidOnceEachAndTheConnectionGoesOn(t *testing.T) {
	client, hub, logs := messagesClient(t, MessagesOptions{})
	refused := hubAnswer{403, `{"error":{"type":"permission","code":"insufficient_scope","message":"no"}}`}
	off := hubAnswer{403, `{"error":{"type":"permission","code":"flows_sending_off","message":"off"}}`}
	down := hubAnswer{503, `{}`}
	hub.answers["server"] = []hubAnswer{refused, refused}
	hub.answers["lease"] = []hubAnswer{refused, off, off, off, down, down, down, down, {200, "<html>"}}
	onEmail(t, client, accept)
	connect(t, client)
	hub.queue <- leasedEmail("srq_1")
	hub.result(t, "srq_1")
	for code, want := range map[string]int{"messages_connection_refused": 1, "messages_sending_off": 1, "messages_connection_failed": 1, "messages_on": 1} {
		if got := count(logs, code); got != want {
			t.Errorf("%s: %d lines, want %d", code, got, want)
		}
	}
	if declared := len(hub.seen("server")); declared != 3 {
		t.Errorf("declared %d times: twice refused, then once", declared)
	}
}

func TestWhatThisServerHasIsSaidAgainWhenItChanges(t *testing.T) {
	client, hub, logs := messagesClient(t, MessagesOptions{})
	hub.answers["server"] = []hubAnswer{{422, `{"error":{"code":"invalid_variables","message":"user_8841"}}`},
		{200, `{"variables":{"accepted":0,"refused":[{"name":"first name ada@example.com","code":"invalid_name"},{"name":"last_name","code":"NOT A CODE"}]}}`}}
	onEmail(t, client, accept)
	connect(t, client)
	hub.queue <- leasedEmail("srq_1") // a refused declaration doesn't stop the sending
	hub.result(t, "srq_1")
	if !hasLine(logs, "messages_declare_failed") {
		t.Error("the refused declaration wasn't logged")
	}
	if err := client.Messages.SetVariables([]MessageVariable{{Name: strings.Repeat("n", 60)}}); err != nil {
		t.Fatal(err)
	}
	hub.queue <- leasedEmail("srq_2")
	again := hub.waitFor(t, "server", 2)[1]
	if name := again.body["variables"].([]any)[0].(map[string]any)["name"].(string); len(name) != 41 {
		t.Errorf("a name of %d", len(name))
	}
	until(t, "the line on refused variables", func() bool { return hasLine(logs, "messages_variable_refused") })
	if text := logs.String(); !strings.Contains(text, "(not a name): invalid_name, last_name: refused") {
		t.Error("the refused variables aren't named as they may be")
	}
	_ = client.Messages.OnSend(ChannelSMS, accept)
	hub.queue <- leasedEmail("srq_3")
	if channels := fmt.Sprint(hub.waitFor(t, "server", 3)[2].body["channels"]); channels != "[email sms]" {
		t.Errorf("channels %s", channels)
	}
}

func TestCloseSendsWhatIsInHandAndAnswersIt(t *testing.T) {
	client, hub, _ := messagesClient(t, MessagesOptions{})
	sending, release := make(chan struct{}), make(chan struct{})
	onEmail(t, client, func(ctx context.Context, _ *Message) (SendOutcome, error) {
		close(sending)
		<-release
		return OutcomeAccepted(), ctx.Err()
	})
	connect(t, client)
	hub.queue <- leasedEmail("srq_1")
	<-sending
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	if err := client.Close(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("a Close out of time returned %v", err)
	}
	closed := make(chan error, 1)
	go func() { closed <- client.Close(context.Background()) }()
	time.Sleep(20 * time.Millisecond)
	close(release)
	if result := hub.result(t, "srq_1"); result != "accepted" {
		t.Errorf("result %q", result)
	}
	<-closed
	until(t, "nothing runs", func() bool { return client.Close(context.Background()) == nil })
	if err := client.Messages.Connect(); !errors.Is(err, ErrClientClosed) {
		t.Errorf("Connect after Close: %v", err)
	}
	asked := len(hub.seen("lease"))
	time.Sleep(20 * time.Millisecond)
	if len(hub.seen("lease")) != asked {
		t.Error("it still asks after Close")
	}
}

func TestCloseWithTimeWaitsForTheResult(t *testing.T) {
	before := runtime.NumGoroutine()
	client, hub, _ := messagesClient(t, MessagesOptions{})
	sending := make(chan struct{})
	onEmail(t, client, func(context.Context, *Message) (SendOutcome, error) {
		close(sending)
		time.Sleep(50 * time.Millisecond)
		return OutcomeAccepted(), nil
	})
	connect(t, client)
	hub.queue <- leasedEmail("srq_1")
	<-sending
	if err := client.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(hub.seen("result")) != 1 {
		t.Error("Close returned before the result was sent")
	}
	client.req.http.CloseIdleConnections()
	if left := settleGoroutines(before + 6); left > before+6 { // the test server's own
		t.Errorf("%d goroutines are left, %d before", left, before)
	}
}

// Signing and messages don't wait for each other.
func TestASlowSendDoesNotHoldUpASignatureNorTheOtherWayRound(t *testing.T) {
	key := signingTestKey(t)
	signed := &signingHub{body: signingRequestBody(t)}
	messages := &messagesHub{queue: make(chan string, 1), stop: make(chan struct{}), answers: map[string][]hubAnswer{}, changed: make(chan struct{})}
	signer := signed.handler(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/v1/send-requests/") {
			messages.ServeHTTP(w, r)
		} else {
			signer.ServeHTTP(w, r)
		}
	}))
	defer server.Close()
	defer close(messages.stop)
	sending, release, decided, finish := make(chan struct{}), make(chan struct{}), make(chan struct{}), make(chan struct{})
	client, err := New(WithAPIKey("cg_test_conformance0000000000"), WithBaseURL(server.URL), WithClock(signingClock{}), WithLogger(slog.New(slog.NewTextHandler(&signingLogs{}, nil))),
		WithSigning(signing.Options{TestKey: signing.SecretText(key), OnDecision: func(signing.DecisionRecord) {
			<-sending // it is decided while the message is being sent
			close(decided)
			<-finish
		}}))
	if err != nil {
		t.Fatal(err)
	}
	onEmail(t, client, func(context.Context, *Message) (SendOutcome, error) {
		close(sending)
		<-release
		return OutcomeAccepted(), nil
	})
	messages.queue <- strings.Replace(leasedEmail("srq_1"), `"fallback":null`, `"fallback":null`, 1)
	client.Messages.OnValues(func(context.Context, ValuesRequest) (map[string]any, error) {
		return map[string]any{"unsubscribe_url": "https://shop.example/"}, nil
	})
	connect(t, client)
	<-decided
	close(release)
	messages.result(t, "srq_1") // while the signing callback still runs
	close(finish)
	until(t, "the signature", func() bool { _, results := signed.seen(); return len(results) == 1 })
	if err := client.Close(context.Background()); err != nil {
		t.Error(err)
	}
}

func TestTheTextRulesOfSigningAreAppliedBeforeAnythingElse(t *testing.T) {
	key := signingTestKey(t)
	client, hub, _ := messagesClient(t, MessagesOptions{}, WithSigning(signing.Options{TestKey: signing.SecretText(key)}))
	asked := false
	client.Messages.OnValues(func(context.Context, ValuesRequest) (map[string]any, error) { asked = true; return nil, nil })
	onEmail(t, client, accept)
	for text, want := range map[string]string{"Reply with your PIN": "failed content_refused", "Go to https://bad.example/now": "failed link_not_allowed"} {
		id := "srq_" + strconv.Itoa(len(text))
		request := strings.Replace(emailRequest(id), `"text":null`, `"text":"`+text+`"`, 1)
		handled := client.Messages.handler.handle(context.Background(), "lse_message", json.RawMessage(request))
		if got := handled.outcome.Status + " " + handled.outcome.Code; got != want {
			t.Errorf("%q: %s, want %s", text, got, want)
		}
	}
	if asked || len(hub.seen("start")) != 0 {
		t.Error("values were asked for, or a start was sent")
	}
}

// The webhook route --------------------------------------------------------------------------------------------

const routeSecret = "whsec_messages_test"

func eventBody(id string) string {
	request := strings.Replace(emailRequest(id), `{"object"`, `{"lease_id":"lse_message","object"`, 1)
	return `{"id":"evt_1","object":"event","type":"send_request.created","data":{"object":` + request + `}}`
}

// acceptedAnswer is the whole body of an answer: the outcome and the attempt, nothing else.
var acceptedAnswer = regexp.MustCompile(`^{"status":"accepted","attempt_id":"[0-9a-f]{32}"}$`)

func signedEvent(body, secret string) *http.Request {
	r := httptest.NewRequest("POST", "/clikgate/messages", strings.NewReader(body))
	stamp := strconv.Itoa(signingTestNow)
	r.Header.Set(SignatureHeader, "t="+stamp+",v1="+expectedSignature(secret, stamp, []byte(body)))
	return r
}

func TestTheWebhookRoute(t *testing.T) {
	client, hub, logs := messagesClient(t, MessagesOptions{})
	onEmail(t, client, accept)
	handler := client.Messages.Handler(routeSecret, "whsec_old")
	body := eventBody("srq_1")
	change := func(r *http.Request, f func(*http.Request)) *http.Request { f(r); return r }
	for _, test := range []struct {
		name    string
		handler http.Handler
		request *http.Request
		status  int
		code    string
	}{
		{"another method", handler, httptest.NewRequest("GET", "/", nil), 405, "method_not_allowed"},
		{"no secret", client.Messages.Handler(), signedEvent(body, routeSecret), 503, "secret_not_set"},
		{"empty secrets", client.Messages.Handler("", ""), signedEvent(body, ""), 503, "secret_not_set"},
		{"no signature", handler, httptest.NewRequest("POST", "/", strings.NewReader(body)), 401, "missing_signature"},
		{"a signature of spaces", handler, change(signedEvent(body, routeSecret), func(r *http.Request) { r.Header.Set(SignatureHeader, "  ") }), 401, "missing_signature"},
		{"nonsense", handler, change(signedEvent(body, routeSecret), func(r *http.Request) { r.Header.Set(SignatureHeader, "x") }), 401, "malformed_signature"},
		{"another secret", handler, signedEvent(body, "whsec_other"), 401, "no_matching_signature"},
		{"too large", handler, signedEvent(strings.Repeat(" ", maxEventBody+1), routeSecret), 413, "request_too_large"},
		{"too large, length not said", handler, change(signedEvent(strings.Repeat(" ", maxEventBody+1), routeSecret), func(r *http.Request) { r.ContentLength = -1 }), 413, "request_too_large"},
		{"a limit before this route", handler, change(signedEvent(body, routeSecret), func(r *http.Request) { r.Body = http.MaxBytesReader(nil, r.Body, 10) }), 413, "request_too_large"},
		{"a body read before", handler, change(signedEvent(body, routeSecret), func(r *http.Request) { _, _ = io.ReadAll(r.Body) }), 400, "raw_body_required"},
		{"a body that breaks off", handler, change(signedEvent(body, routeSecret), func(r *http.Request) { r.Body = io.NopCloser(brokenReader{}) }), 400, "invalid_payload"},
		{"a body that panics", handler, change(signedEvent(body, routeSecret), func(r *http.Request) { r.Body = nil; r.Body = io.NopCloser(nil) }), 500, "internal_error"},
		{"not JSON", handler, signedEvent("x", routeSecret), 400, "invalid_payload"},
		{"a list", handler, signedEvent("[]", routeSecret), 400, "invalid_payload"},
		{"no type", handler, signedEvent(`{"Type":"send_request.created"}`, routeSecret), 400, "invalid_payload"},
		{"no lease", handler, signedEvent(`{"type":"send_request.created","data":{"object":{"id":"srq_1"}}}`, routeSecret), 400, "invalid_payload"},
		{"another event", handler, signedEvent(`{"type":"goal.completed"}`, routeSecret), 200, ""},
		{"a message", handler, signedEvent(body, routeSecret), 200, ""},
		{"the same again", handler, signedEvent(body, routeSecret), 202, ""},
		{"the old secret, in lower case", handler, change(signedEvent(eventBody("srq_2"), "whsec_old"), func(r *http.Request) {
			r.Method = "post"
			r.Header = http.Header{"clikgate-signature": r.Header[SignatureHeader]}
		}), 200, ""},
	} {
		w := httptest.NewRecorder()
		test.handler.ServeHTTP(w, test.request)
		var answer struct {
			Status string
			Error  struct{ Code string }
		}
		_ = json.Unmarshal(w.Body.Bytes(), &answer)
		if w.Code != test.status || answer.Error.Code != test.code || w.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s: %d %q", test.name, w.Code, w.Body.String())
		}
		if test.name == "a message" && !acceptedAnswer.MatchString(strings.TrimSpace(w.Body.String())) {
			t.Errorf("a message: %s", w.Body.String())
		}
		if (test.status == 202 || test.name == "another event") && w.Body.Len() != 0 {
			t.Errorf("%s: a body", test.name)
		}
		if test.status == 405 && w.Header().Get("Allow") != "POST" {
			t.Error("no Allow")
		}
	}
	if len(hub.seen("start")) != 2 || len(hub.seen("result")) != 0 {
		t.Errorf("%d starts, %d results", len(hub.seen("start")), len(hub.seen("result")))
	}
	if count(logs, "messages_other_event") != 1 {
		t.Error("the other event wasn't logged once")
	}
	t.Setenv("CLIKGATE_WEBHOOK_SECRET", routeSecret)
	w := httptest.NewRecorder()
	client.Messages.Handler().ServeHTTP(w, signedEvent(eventBody("srq_3"), routeSecret))
	if w.Code != 200 {
		t.Errorf("the secret of the environment: %d", w.Code)
	}
}

type brokenReader struct{}

func (brokenReader) Read([]byte) (int, error) { return 0, errors.New("connection reset") }

// The caller hanging up doesn't cut a send off, and an answer that may be too late is sent through the API as well.
func TestALateAnswerIsSentThroughTheAPIToo(t *testing.T) {
	clock := &steppingClock{now: time.Unix(signingTestNow, 0)}
	client, hub, _ := messagesClient(t, MessagesOptions{}, WithClock(clock))
	ctx, hangUp := context.WithCancel(context.Background())
	onEmail(t, client, func(ctx context.Context, _ *Message) (SendOutcome, error) {
		hangUp()
		clock.step(9 * time.Second)
		return OutcomeAccepted(), ctx.Err()
	})
	event, err := client.Webhooks.Verify([]byte(eventBody("srq_1")), signedEvent(eventBody("srq_1"), routeSecret).Header.Get(SignatureHeader), routeSecret)
	if err != nil {
		t.Fatal(err)
	}
	if answer := client.Messages.HandleEvent(ctx, event); answer.Status != 200 || !acceptedAnswer.Match(answer.Body) {
		t.Errorf("%d %s", answer.Status, answer.Body)
	}
	if result := hub.result(t, "srq_1"); result != "accepted" {
		t.Errorf("result %q", result)
	}
	if answer := client.Messages.HandleEvent(context.Background(), nil); answer.Status != 400 {
		t.Errorf("no event: %d", answer.Status)
	}
}

type steppingClock struct {
	signingClock
	mu  sync.Mutex
	now time.Time
}

func (c *steppingClock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.now }
func (c *steppingClock) step(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

// Small things ------------------------------------------------------------------------------------------------

func TestMessagesOptionsAndArgumentsAreChecked(t *testing.T) {
	signingTestKey(t)
	for _, options := range []MessagesOptions{{VariableStyle: "<< >>"}, {ValuesTimeout: -1}, {ValuesTimeout: 31 * time.Second}, {SendTimeout: 11 * time.Minute}, {SendTimeout: -1}, {Concurrency: 21}, {Concurrency: -1}} {
		_, err := New(WithAPIKey("cg_test_conformance0000000000"), WithMessages(options))
		var e *Error
		if !errors.As(err, &e) || e.Kind != KindConfiguration || e.Code != "invalid_option" || e.Param != "messages" {
			t.Errorf("%+v: %v", options, err)
		}
	}
	client, hub, _ := messagesClient(t, MessagesOptions{})
	ctx := context.Background()
	if err := client.Messages.Connect(); !errors.Is(err, ErrNoSender) || !errors.Is(err, ErrConfiguration) {
		t.Errorf("Connect without a sender: %v", err)
	}
	_, badAttempt := client.Messages.Start(ctx, "srq_1", "l", StartParams{AttemptID: strings.Repeat("A", 32)})
	_, badOutcome := client.Messages.Result(ctx, "srq_1", "l", SendOutcome{}, ResultParams{})
	_, badItem := client.Messages.ReportOptOuts(ctx, []OptOutItem{{CustomerID: "user_8841", Channel: ChannelSMS}, {CustomerID: "user_8841", Channel: "fax"}})
	_, badFormat := client.Messages.Fill("x", nil, FillOptions{})
	_, badKind := client.Messages.Fill("x", nil, FillOptions{Format: FormatText, Variables: []FillVariable{{Name: "a", Kind: "url"}}})
	for name, test := range map[string]struct {
		err         error
		code, param string
	}{
		"channel": {client.Messages.OnSend("fax", accept), "invalid_channel", "channel"}, "no function": {client.Messages.OnSend(ChannelSMS, nil), "invalid_argument", "fn"},
		"attempt": {badAttempt, "invalid_argument", "attempt_id"}, "outcome": {badOutcome, "invalid_code", "code"}, "item": {badItem, "invalid_channel", "channel"},
		"format": {badFormat, "invalid_argument", "format"}, "kind": {badKind, "invalid_argument", "variables"},
		"variables": {client.Messages.SetVariables(make([]MessageVariable, 201)), "invalid_argument", "variables"}, "customer": {client.Messages.OptOut(ctx, "", ChannelSMS, OptOutParams{}), "invalid_argument", "customer_id"},
	} {
		var e *Error
		if !errors.As(test.err, &e) || e.Code != test.code || e.Param != test.param || e.Kind != KindInvalidRequest || strings.Contains(e.Error(), "user_8841") {
			t.Errorf("%s: %v", name, test.err)
		}
		if name == "item" && (e.Index == nil || *e.Index != 1) {
			t.Error("the item's index is missing")
		}
	}
	if hub.mu.Lock(); len(hub.calls) != 0 {
		t.Error("something was sent")
	}
	hub.mu.Unlock()
}

func TestFillEscapesSafeTypesAndNamesWhatIsMissing(t *testing.T) {
	client, _, _ := messagesClient(t, MessagesOptions{VariableStyle: StyleBraces})
	if err := client.Messages.SetVariables([]MessageVariable{{Name: "name"}, {Name: "city"}}); err != nil {
		t.Fatal(err)
	}
	if got, err := client.Messages.Fill("{name}{other}", map[string]any{"name": template.HTML("<i>")}, FillOptions{Format: FormatHTML}); err != nil || got != "&lt;i&gt;{other}" {
		t.Errorf("%q %v", got, err)
	}
	_, err := client.Messages.Fill("{city} {unsubscribe_url} {name} {city}", map[string]any{"name": "Ada Lovelace", "unsubscribe_url": "http://plain.example"}, FillOptions{Format: FormatText})
	var e *Error
	if !errors.Is(err, ErrMissingVariables) || !errors.As(err, &e) || !reflect.DeepEqual(e.Names, []string{"city", "unsubscribe_url"}) || strings.Contains(e.Error(), "plain") {
		t.Errorf("%v", err)
	}
}

func TestAPrintedMessageShowsItsIDAndChannelOnly(t *testing.T) {
	message := Message{ID: "srq_1", Channel: ChannelEmail, CustomerID: "user_8841", Contact: "ada@example.com", Email: &EmailContent{Subject: "Hi Ada"}, SMS: &SMSContent{Text: "Hi Ada"}, Push: &PushContent{Title: "Hi Ada"}}
	for name, value := range map[string]any{
		"message": message, "pointer": &message, "email": *message.Email, "email pointer": message.Email, "sms": message.SMS, "push": message.Push, "list": []Message{message}, "inside": struct{ M Message }{message},
		"values": ValuesRequest{CustomerID: "user_8841"}, "contact": &ContactRequest{CustomerID: "user_8841"},
	} {
		for form, shown := range shownForms(name, value) {
			for _, secret := range []string{"user_8841", "Ada", "ada@", fmt.Sprintf("%x", "user_8841"), fmt.Sprintf("%X", "Ada")} {
				if strings.Contains(shown, secret) {
					t.Errorf("%s shows %q", form, secret)
				}
			}
			if name == "message" && !bytes.Contains([]byte(shown), []byte("srq_1")) {
				t.Errorf("%s doesn't show the ID", form)
			}
		}
	}
	if shown := (Message{ID: "ada@example.com"}).String(); strings.Contains(shown, "ada@") {
		t.Error("an ID that isn't one is shown")
	}
}

func TestTheWireFormOfAnOutcome(t *testing.T) {
	for _, test := range []struct {
		outcome SendOutcome
		want    string
	}{
		{OutcomeRetry(OutcomeRateLimited, 0), `{"status":"retry","code":"rate_limited"}`},
		{OutcomeRetry(OutcomeRateLimited, 90500*time.Millisecond), `{"status":"retry","code":"rate_limited","retry_after_seconds":91}`},
		{OutcomeRetry(OutcomeRateLimited, time.Millisecond), `{"status":"retry","code":"rate_limited","retry_after_seconds":30}`},
		{OutcomeRetry(OutcomeRateLimited, 1<<62), `{"status":"retry","code":"rate_limited","retry_after_seconds":21600}`},
		{SendOutcome{Status: "accepted", Code: "x"}, `{"status":"accepted"}`},
		{SendOutcome{Status: "failed", Code: "internal", RetryAfter: time.Hour}, `{"status":"failed","code":"internal"}`},
	} {
		wire, ok := test.outcome.wire()
		if data, _ := json.Marshal(wire); !ok || string(data) != test.want {
			t.Errorf("%s, want %s", data, test.want)
		}
	}
}

// The link rules of each case go out with the declaration, or none.
func TestTheDeclarationHasTheDomainsOfTheSigningSettings(t *testing.T) {
	data, err := os.ReadFile("../conformance/vectors/message-link-rules-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Cases []struct {
			ID        string         `json:"id"`
			Settings  map[string]any `json:"settings"`
			LinkRules any            `json:"link_rules"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(data, &file); err != nil || len(file.Cases) < 8 {
		t.Fatalf("%d cases, %v", len(file.Cases), err)
	}
	for _, item := range file.Cases {
		t.Run(item.ID, func(t *testing.T) {
			options := signing.Options{}
			if item.Settings != nil {
				options = signing.Options{TestKey: signing.SecretText(signingTestKey(t)), RulesSettings: item.Settings}
				if item.Settings["mode"] == "approval" {
					options.Approve = func(context.Context, signing.ApprovalView) (signing.ApprovalAnswer, error) {
						return signing.ApprovalAnswer{}, nil
					}
				}
			}
			client, hub, _ := messagesClient(t, MessagesOptions{}, WithSigning(options))
			if _, err := client.Messages.Declare(context.Background()); err != nil {
				t.Fatal(err)
			}
			got, given := hub.seen("server")[0].body["link_rules"]
			if !reflect.DeepEqual(got, item.LinkRules) || given != (item.LinkRules != nil) {
				t.Errorf("got %v, want %v", got, item.LinkRules)
			}
		})
	}
}

// One attempt starts a message and answers for it, and so does one that never started anything.
func TestEveryAnswerNamesItsAttempt(t *testing.T) {
	client, hub, _ := messagesClient(t, MessagesOptions{})
	onEmail(t, client, accept)
	connect(t, client)
	hub.queue <- leasedEmail("srq_1")
	hub.result(t, "srq_1")
	hub.queue <- strings.Replace(leasedEmail("srq_2"), `"livemode":false`, `"livemode":true`, 1)
	hub.result(t, "srq_2")
	start, results := hub.seen("start")[0].body, hub.seen("result")
	if len(results) != 2 || orBlank(start["attempt_id"]) == "" || results[0].body["attempt_id"] != start["attempt_id"] {
		t.Error("the result has another attempt than the start")
	}
	if other := results[1].body["attempt_id"]; !attemptPattern.MatchString(orBlank(other)) || other == start["attempt_id"] {
		t.Error("a message that never started has no attempt of its own")
	}
	state, err := client.Messages.Start(context.Background(), "srq_3", "lse_message", StartParams{})
	if err != nil {
		t.Fatal(err)
	}
	if sent := hub.seen("start")[1].body["attempt_id"]; state.AttemptID == "" || state.AttemptID != sent {
		t.Error("Start doesn't say which attempt it was")
	}
	if text, _ := json.Marshal(state); !strings.Contains(string(text), state.AttemptID) || !strings.Contains(string(text), `"status":"ok"`) {
		t.Errorf("the answer as JSON: %s", text)
	}
}
