package clikgate

// The webhook route for messages (SPEC 40.7): for a backend that can't keep a connection open. Clikgate posts the event
// send_request.created, signed with the endpoint's secret, and the answer's body is what became of the message.

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/clikgate/clikgate-go/internal/sendmsg"
)

const (
	// maxEventBody is the most the body of a webhook may hold, in bytes.
	maxEventBody = 4_194_304
	// lateAnswer: Clikgate waits 10 seconds for the route, so an answer that took longer than this is also sent
	// through the API.
	lateAnswer         = 8 * time.Second
	sendRequestCreated = "send_request.created"
)

// MessagesAnswer is what to answer Clikgate's webhook with. It is an http.Handler that writes itself.
type MessagesAnswer struct {
	// Status is the HTTP status.
	Status int
	// Header holds the headers.
	Header http.Header
	// Body is the body, empty when there is none.
	Body []byte
}

// ServeHTTP writes the answer.
//
//	client.Messages.HandleEvent(r.Context(), event).ServeHTTP(w, r)
func (a MessagesAnswer) ServeHTTP(w http.ResponseWriter, _ *http.Request) {
	for name, values := range a.Header {
		w.Header()[http.CanonicalHeaderKey(name)] = values
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(a.Body)))
	w.WriteHeader(a.Status)
	_, _ = w.Write(a.Body)
}

func emptyAnswer(status int) MessagesAnswer {
	return MessagesAnswer{Status: status, Header: http.Header{"Cache-Control": {"no-store"}}}
}

func jsonAnswer(status int, value any) MessagesAnswer {
	body, _ := json.Marshal(value)
	return MessagesAnswer{Status: status, Header: http.Header{"Cache-Control": {"no-store"}, "Content-Type": {"application/json; charset=utf-8"}}, Body: body}
}

func refuseEvent(status int, code, message string) MessagesAnswer {
	return jsonAnswer(status, map[string]any{"error": map[string]string{"code": code, "message": message}})
}

func eventTooLarge() MessagesAnswer {
	return refuseEvent(413, "request_too_large", "The request is too large")
}

const rawBodyNeeded = "The messages route needs the raw request body: don't read it before this handler"

// Handler is the webhook route, for a backend that can't keep a connection open (serverless). In the dashboard, add a
// webhook endpoint for send_request.created with this address. secrets are its secret (whsec_…), or two while you
// rotate it; with none given, it is CLIKGATE_WEBHOOK_SECRET. Clikgate waits 10 seconds for the answer.
//
// The route needs the raw body: mount it before anything that reads it. It checks the signature itself.
//
//	http.Handle("POST /clikgate/messages", client.Messages.Handler())
func (s *MessagesService) Handler(secrets ...string) http.Handler {
	given := append([]string(nil), secrets...)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		candidates := given
		if len(candidates) == 0 {
			candidates = []string{os.Getenv("CLIKGATE_WEBHOOK_SECRET")}
		}
		usable := []string{}
		for _, secret := range candidates {
			if secret != "" {
				usable = append(usable, secret)
			}
		}
		answer, read := s.route(r, usable)
		if !read {
			// A request answered without its whole body being read can't share its connection with the next one
			w.Header().Set("Connection", "close")
		}
		answer.ServeHTTP(w, r)
	})
}

// headerValue is a header whatever case its name is written in: an adapter may have filled the map by hand.
func headerValue(header http.Header, name string) string {
	for key, values := range header {
		if strings.EqualFold(key, name) {
			return strings.TrimSpace(strings.Join(values, ", "))
		}
	}
	return ""
}

// route answers a request. read is false when the body was not read to its end.
func (s *MessagesService) route(r *http.Request, secrets []string) (answer MessagesAnswer, read bool) {
	defer func() {
		if recover() != nil {
			answer, read = refuseEvent(500, "internal_error", "The messages route could not answer"), false
		}
	}()
	// Everything that can be said without the body, before a byte of it is read
	if strings.ToUpper(r.Method) != http.MethodPost {
		answer = refuseEvent(405, "method_not_allowed", "Use POST")
		answer.Header.Set("Allow", http.MethodPost)
		return answer, false
	}
	if len(secrets) == 0 {
		return refuseEvent(503, "secret_not_set", "No webhook secret is set on this server"), false
	}
	const notSigned = "The request is not signed by Clikgate"
	signature := headerValue(r.Header, SignatureHeader)
	if signature == "" {
		return refuseEvent(401, "missing_signature", notSigned), false
	}
	if r.ContentLength > maxEventBody {
		return eventTooLarge(), false
	}
	body, failure := readEvent(r)
	if failure != nil {
		return *failure, false
	}
	if err := checkSignature(body, signature, secrets, VerifyOptions{Now: s.c.clock.Now()}); err != nil {
		return refuseEvent(401, err.Code, notSigned), true
	}
	return s.answerEvent(r.Context(), body), true
}

// readEvent reads the body, never more than maxEventBody of it; or the answer when it can't be had.
func readEvent(r *http.Request) ([]byte, *MessagesAnswer) {
	failed := func(answer MessagesAnswer) ([]byte, *MessagesAnswer) { return nil, &answer }
	if r.Body == nil {
		r.Body = http.NoBody
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxEventBody+1))
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge) || len(body) > maxEventBody:
		return failed(eventTooLarge())
	case errors.Is(err, http.ErrBodyReadAfterClose) || (err == nil && len(body) == 0 && r.ContentLength > 0):
		// Something before this handler read it
		return failed(refuseEvent(400, "raw_body_required", rawBodyNeeded))
	case err != nil:
		return failed(refuseEvent(400, "invalid_payload", "The body could not be read"))
	}
	return body, nil
}

// HandleEvent handles a send_request.created event that your own webhook route has already verified (VerifyWebhook,
// client.Webhooks.Verify), and returns what to answer Clikgate with. Never give it an event you didn't verify.
//
//	event, err := client.Webhooks.Verify(body, r.Header.Get(clikgate.SignatureHeader), secret)
//	if err == nil && event.Type == "send_request.created" {
//		client.Messages.HandleEvent(r.Context(), event).ServeHTTP(w, r)
//	}
func (s *MessagesService) HandleEvent(ctx context.Context, event *WebhookEvent) MessagesAnswer {
	if ctx == nil {
		ctx = context.Background()
	}
	if event == nil {
		return s.answerEvent(ctx, nil)
	}
	raw, _ := event.MarshalJSON()
	return s.answerEvent(ctx, raw)
}

// answerEvent handles a verified event, read from its JSON.
func (s *MessagesService) answerEvent(ctx context.Context, body []byte) MessagesAnswer {
	const notOne = "The body is not a send request"
	event := sendmsg.Object(body)
	if event == nil {
		return refuseEvent(400, "invalid_payload", "The body is not an event")
	}
	kind, ok := sendmsg.Text(event["type"])
	if !ok {
		return refuseEvent(400, "invalid_payload", notOne)
	}
	if kind != sendRequestCreated {
		s.warnOtherEvent()
		return emptyAnswer(200)
	}
	request := sendmsg.Object(event["data"])["object"]
	leaseID, _ := sendmsg.Text(sendmsg.Object(request)["lease_id"])
	if leaseID == "" {
		return refuseEvent(400, "invalid_payload", notOne)
	}

	defer s.track(false)()
	started := s.c.clock.Now()
	handled := s.handler.handle(ctx, leaseID, request)
	switch handled.kind {
	case handledNothing:
		return emptyAnswer(202)
	case handledStartRefused:
		return refuseEvent(503, "start_refused", "The message could not be started")
	}
	if s.c.clock.Now().Sub(started) > lateAnswer {
		// Clikgate may have stopped waiting: a message that was sent is recorded all the same
		s.handler.result(ctx, sendmsg.RequestID(request), leaseID, handled)
	}
	return jsonAnswer(200, struct {
		wireOutcome
		AttemptID string `json:"attempt_id,omitempty"`
	}{handled.outcome, handled.attemptID})
}
