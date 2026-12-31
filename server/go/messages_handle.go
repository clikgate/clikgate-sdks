package clikgate

// What happens to one send request (SPEC 40.5), whichever way it came in. Nothing here writes a customer ID, a
// contact, a value, content or the text of an application's error anywhere: a line has the request's ID, its channel
// and a code.

import (
	"container/list"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"reflect"
	"regexp"
	"sync"
	"time"

	"github.com/clikgate/clikgate-go/api"
	"github.com/clikgate/clikgate-go/internal/seam"
	"github.com/clikgate/clikgate-go/internal/sendmsg"
)

// The codes of the messages log lines (SPEC 40.8).
const (
	messagesOn              = "messages_on"
	messagesRefused         = "messages_connection_refused"
	messagesSendingOff      = "messages_sending_off"
	messagesUnreachable     = "messages_connection_failed"
	messagesDeclareFailed   = "messages_declare_failed"
	messagesVariableRefused = "messages_variable_refused"
	messagesInvalidOutcome  = "messages_invalid_outcome"
	messagesOtherEvent      = "messages_other_event"
	messagesValuesFailed    = "messages_values_failed"
	messagesContactFailed   = "messages_contact_failed"
	messagesSendFailed      = "messages_send_failed"
	messagesStartFailed     = "messages_start_failed"
	messagesResultFailed    = "messages_result_failed"
	messagesFunctionsHang   = "messages_functions_hang"
	messagesResultNotNeeded = "messages_result_not_needed"
	messagesProviderAnswer  = "messages_provider_answer"
)

const (
	// contactTimeout is how long an OnContact function may take.
	contactTimeout = 10 * time.Second
	// maxStarted is how many started requests a process remembers.
	maxStarted       = 10_000
	sendRequestsPath = "/v1/send-requests/"
)

var (
	shownIDPattern   = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	shownCodePattern = regexp.MustCompile(`^[a-z0-9_]{1,60}$`)
	attemptPattern   = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

// shownID is a request's ID as it may be logged: an ID, or nothing of it.
func shownID(id string) string {
	if shownIDPattern.MatchString(id) {
		return id
	}
	return "(unreadable)"
}

// shownCode is an error code as it may be shown: a code, or "refused".
func shownCode(code string) string {
	if shownCodePattern.MatchString(code) {
		return code
	}
	return "refused"
}

// newAttemptID is 32 lower-case hex digits from the system's secure random source.
func newAttemptID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(b[:]), nil
}

// The kinds of a handledRequest.
const (
	handledOutcome = iota
	handledNothing
	handledStartRefused
)

// handledRequest is the answer to a request: an outcome, nothing, or a start Clikgate refused.
type handledRequest struct {
	kind    int
	outcome wireOutcome
	// attemptID names this handling, in its start and in its answer, whichever way that goes.
	attemptID string
}

func answerWith(status, code string) handledRequest {
	return handledRequest{kind: handledOutcome, outcome: wireOutcome{Status: status, Code: code}}
}

var nothingToAnswer = handledRequest{kind: handledNothing}

// messageHandler has the functions the application set, and the requests this process has dealt with.
type messageHandler struct {
	c              *Client
	counts         *tally
	valuesTimeout  time.Duration
	contactTimeout time.Duration
	sendTimeout    time.Duration

	mu      sync.Mutex
	values  ValuesFunc
	contact ContactFunc
	senders map[MessageChannel]SendFunc
	inHand  map[string]bool
	// started are the newest requests this process started: order has their IDs, oldest first.
	started map[string]*list.Element
	order   *list.List
}

// channels are those with a send function, in their fixed order.
func (h *messageHandler) channels() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := []string{}
	for _, channel := range sendmsg.Channels {
		if h.senders[MessageChannel(channel)] != nil {
			out = append(out, channel)
		}
	}
	return out
}

// about are the attributes of a line on a request.
func about(request *sendmsg.Request) []any {
	return []any{slog.String("request_id", shownID(request.ID)), slog.String("channel", request.Channel)}
}

func (h *messageHandler) warn(code, text string, request *sendmsg.Request) {
	h.c.log.Warn(code, "Clikgate messages: "+text, about(request)...)
}

func (h *messageHandler) fail(code, text string, request *sendmsg.Request) {
	h.c.log.Error("Clikgate messages: "+text, append([]any{codeAttr(code)}, about(request)...)...)
}

// take marks a request as in hand; false when it is already, or was started by this process.
func (h *messageHandler) take(id string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.inHand[id] || h.started[id] != nil {
		return false
	}
	h.inHand[id] = true
	return true
}

func (h *messageHandler) letGo(id string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.inHand, id)
}

// remember notes a request as started.
func (h *messageHandler) remember(id string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.started[id] = h.order.PushBack(id)
	if h.order.Len() > maxStarted {
		h.drop(h.order.Front())
	}
}

// forget lets a request come again: nothing of it was sent.
func (h *messageHandler) forget(id string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if element := h.started[id]; element != nil {
		h.drop(element)
	}
}

func (h *messageHandler) drop(element *list.Element) {
	id, _ := h.order.Remove(element).(string)
	delete(h.started, id)
}

func (h *messageHandler) expired(request *sendmsg.Request) bool {
	return !h.c.clock.Now().Before(request.Expires)
}

// outcome is the wire form of what a function returned; one Clikgate doesn't know is failed, internal.
func (h *messageHandler) outcome(given SendOutcome, request *sendmsg.Request) wireOutcome {
	if out, ok := given.wire(); ok {
		return out
	}
	h.warn(messagesInvalidOutcome, "an outcome of "+shownID(request.ID)+" has a status or code that isn't one; it is sent as failed, internal", request)
	return failedInternal
}

// handle handles one request, the steps of SPEC 40.5 in order. It never panics.
func (h *messageHandler) handle(ctx context.Context, leaseID string, data json.RawMessage) (out handledRequest) {
	id := sendmsg.RequestID(data)
	if id == "" {
		return nothingToAnswer
	}
	// Every answer has it, also one that never reached start: a process that lost the race must not open the request
	// again for the one that won
	attemptID, err := newAttemptID()
	if err != nil {
		return handledRequest{outcome: retryInternal}
	}
	defer func() { out.attemptID = attemptID }()
	request := sendmsg.ReadRequest(data)
	if request == nil {
		return handledRequest{outcome: failedInternal}
	}
	if request.Livemode != (h.c.mode == "live") {
		return answerWith(OutcomeStatusFailed, OutcomeNotConfigured)
	}
	if h.expired(request) || !h.take(id) {
		return nothingToAnswer
	}
	defer h.letGo(id)
	defer func() {
		if value := recover(); value != nil {
			h.fail(messagesSendFailed, shownID(id)+" could not be handled because of an internal error ("+typeName(value)+")", request)
			out = handledRequest{outcome: failedInternal}
		}
	}()
	return h.send(ctx, leaseID, request, attemptID)
}

func (h *messageHandler) send(ctx context.Context, leaseID string, request *sendmsg.Request, attemptID string) handledRequest {
	channel := MessageChannel(request.Channel)
	h.mu.Lock()
	send, onValues, onContact := h.senders[channel], h.values, h.contact
	h.mu.Unlock()
	if send == nil {
		return answerWith(OutcomeStatusFailed, OutcomeNotConfigured)
	}
	if code := h.c.Signing.RefusedContent(request.Content()); code != "" {
		return answerWith(OutcomeStatusFailed, code)
	}

	needed := request.Needed()
	var values map[string]any
	valuesFailed := false
	if len(needed) > 0 && onValues != nil {
		given := callApp(ctx, h.counts, h.valuesTimeout, func(ctx context.Context) (map[string]any, error) {
			return onValues(ctx, ValuesRequest{CustomerID: request.CustomerID, Needed: append([]string(nil), needed...), Channel: channel})
		})
		if given.end == endedWell {
			values = given.value
		} else {
			valuesFailed = true
			h.warn(messagesValuesFailed, "the OnValues function "+given.why+" for "+shownID(request.ID)+"; fallbacks are used", request)
		}
	}
	filler := sendmsg.NewFiller(request.Variables, values, request.Style)
	message := newMessage(request, filler)
	if missing := filler.Missing(); len(missing) > 0 {
		if valuesFailed && anyIn(missing, needed) {
			return answerWith(OutcomeStatusRetry, OutcomeValuesUnavailable)
		}
		return answerWith(OutcomeStatusSkipped, OutcomeMissingVariable)
	}

	if onContact != nil {
		given := callApp(ctx, h.counts, h.contactTimeout, func(ctx context.Context) (any, error) {
			return onContact(ctx, ContactRequest{CustomerID: request.CustomerID, Channel: channel})
		})
		if given.end != endedWell {
			h.warn(messagesContactFailed, "the OnContact function "+given.why+" for "+shownID(request.ID), request)
			return handledRequest{outcome: retryInternal}
		}
		contact := given.value
		if outcome, ok := contact.(*SendOutcome); ok && outcome != nil {
			contact = *outcome
		}
		if noContact(contact) {
			return answerWith(OutcomeStatusSkipped, OutcomeNoContact)
		}
		if outcome, ok := contact.(SendOutcome); ok {
			return handledRequest{outcome: h.outcome(outcome, request)}
		}
		message.Contact = contact
	}

	if h.expired(request) {
		return nothingToAnswer
	}
	if answer, ok := h.start(ctx, leaseID, request, attemptID); !ok {
		return answer
	}
	h.remember(request.ID)

	ctx, notes := seam.WithNotes(ctx)
	given := callApp(ctx, h.counts, h.sendTimeout, func(ctx context.Context) (SendOutcome, error) { return send(ctx, message) })
	if given.end != endedWell {
		h.fail(messagesSendFailed, "the "+request.Channel+" send function "+given.why+" for "+shownID(request.ID), request)
		// The provider may have taken it: never a second try. An outcome the function gave in time, next to its error,
		// counts: the application knows best what its provider said
		if given.end == endedLate || given.value == (SendOutcome{}) {
			return handledRequest{outcome: failedInternal}
		}
	}
	if given.value == (SendOutcome{}) {
		return handledRequest{outcome: wireOutcome{Status: OutcomeStatusAccepted}}
	}
	outcome := h.outcome(given.value, request)
	// A connector's note: the provider's status and code, never its text
	if note := notes.Of(given.value); note != "" && outcome.Status != OutcomeStatusAccepted {
		h.warn(messagesProviderAnswer, shownID(request.ID)+" is "+outcome.Status+", "+outcome.Code+" ("+note+")", request)
	}
	if outcome.Status == OutcomeStatusRetry {
		h.forget(request.ID)
	}
	return handledRequest{outcome: outcome}
}

// start tells Clikgate that the message is about to be sent. Only when it says yes (true) may anything be sent.
//
// Each handling has an attempt ID of its own, and the retries inside this one call send the same: a lease is started
// by one attempt only, so one delivery that reaches two processes is sent once. The result names the attempt too.
func (h *messageHandler) start(ctx context.Context, leaseID string, request *sendmsg.Request, attemptID string) (handledRequest, bool) {
	// The answer's status is all that counts, so a body nobody can read doesn't undo a start
	_, err := h.c.req.Do(context.WithoutCancel(ctx), startCall(request.ID, leaseID, attemptID))
	if err == nil {
		return handledRequest{}, true
	}
	e := asError(err)
	switch status := e.HTTPStatus; {
	case status == 409:
		return nothingToAnswer, false
	case status == 0 || status == 429 || status >= 500:
		// Whether Clikgate took it isn't known: nothing is sent, and it is offered again
		return handledRequest{outcome: retryInternal}, false
	}
	h.fail(messagesStartFailed, "Clikgate refused the start of "+shownID(request.ID)+" ("+shownCode(e.Code)+"); it was not sent", request)
	return handledRequest{kind: handledStartRefused}, false
}

func startCall(id, leaseID, attemptID string) *api.Call {
	return &api.Call{Method: "POST", Path: sendRequestsPath + pathSegment(id) + "/start", Body: map[string]any{"lease_id": leaseID, "attempt_id": attemptID}}
}

func resultCall(id, leaseID, attemptID string, outcome wireOutcome) *api.Call {
	body := struct {
		LeaseID   string `json:"lease_id"`
		AttemptID string `json:"attempt_id,omitempty"`
		wireOutcome
	}{leaseID, attemptID, outcome}
	return &api.Call{Method: "POST", Path: sendRequestsPath + pathSegment(id) + "/result", Body: body}
}

// result sends what became of a request. Its problems are logged.
func (h *messageHandler) result(ctx context.Context, id, leaseID string, handled handledRequest) {
	outcome := handled.outcome
	_, err := h.c.req.Do(context.WithoutCancel(ctx), resultCall(id, leaseID, handled.attemptID, outcome))
	if err == nil {
		return
	}
	var e *Error
	if errors.As(err, &e) && e.HTTPStatus == 409 {
		h.c.log.Debug("Clikgate messages: the result of "+shownID(id)+" wasn't needed ("+shownCode(e.Code)+")", codeAttr(messagesResultNotNeeded), slog.String("request_id", shownID(id)))
		return
	}
	h.c.log.Error("Clikgate messages: the result of "+shownID(id)+" ("+outcome.Status+") could not be sent ("+shownCode(asError(err).Code)+")", codeAttr(messagesResultFailed), slog.String("request_id", shownID(id)))
}

func anyIn(names, of []string) bool {
	for _, name := range names {
		for _, other := range of {
			if name == other {
				return true
			}
		}
	}
	return false
}

// noContact reports a contact that is none: nil, a nil pointer, an empty text or list, or the zero SendOutcome.
func noContact(contact any) bool {
	if contact == nil || contact == any(SendOutcome{}) {
		return true
	}
	value := reflect.ValueOf(contact)
	switch value.Kind() {
	case reflect.String, reflect.Slice, reflect.Array, reflect.Map:
		return value.Len() == 0
	case reflect.Pointer:
		return value.IsNil() || value.Elem().Kind() == reflect.String && value.Elem().Len() == 0
	}
	return false
}

// newMessage is the message a send function gets, its content filled. What is missing is noted in the filler.
func newMessage(request *sendmsg.Request, filler *sendmsg.Filler) *Message {
	m := &Message{ID: request.ID, Channel: MessageChannel(request.Channel), CustomerID: request.CustomerID, Livemode: request.Livemode,
		FlowID: request.FlowID, StepID: request.StepID, Purpose: request.Purpose, ExpiresAt: request.ExpiresAt}
	fill := func(name, format string) string { return filler.Fill(request.Given(name), format) }
	switch m.Channel {
	case ChannelEmail:
		m.Email = &EmailContent{Subject: fill("subject", sendmsg.FormatLine), FromName: fill("from_name", sendmsg.FormatLine),
			HTML: fill("html", sendmsg.FormatHTML), Text: fill("text", sendmsg.FormatText), ProviderTemplateID: request.Given("provider_template_id")}
		if m.Email.ProviderTemplateID != "" {
			m.Email.TemplateData = filler.All()
		}
		m.Email.Headers = request.Headers(filler)
	case ChannelSMS:
		m.SMS = &SMSContent{Text: fill("text", sendmsg.FormatText)}
	case ChannelPush:
		m.Push = &PushContent{AppID: request.Given("app_id"), Title: fill("title", sendmsg.FormatLine), Body: fill("body", sendmsg.FormatText),
			ImageURL: request.Given("image_url"), DeepLink: request.Given("deep_link"), Rich: richPush(request, filler)}
	}
	return m
}

// richPush is the rich part of a push, its values filled; nil when the request has none or it can't be read (the plain
// push is sent then, as by an SDK that doesn't know it).
func richPush(request *sendmsg.Request, filler *sendmsg.Filler) *RichPush {
	part := sendmsg.ReadRich(request.Rich)
	if part == nil {
		return nil
	}
	values := part.RichValues(func(template string) string { return filler.Fill(template, sendmsg.FormatLine) })
	return &RichPush{DesignID: part.DesignID, Version: part.Version, Variant: part.Variant, Group: part.Group, Template: part.Template,
		AndroidData: part.AndroidData, Values: values, ExpiresAt: part.ExpiresAt}
}
