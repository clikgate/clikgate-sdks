// Command sms sends a flow's messages through your own server and any provider: here an SMS gateway with a small JSON
// API. Clikgate says who (your customer ID), what and when; the phone number and the name never leave this server.
//
//	CLIKGATE_API_KEY=cg_test_… SMS_URL=https://sms.example/send SMS_KEY=… go run ./examples/messages/sms
//
// The API key needs the scope messages:send. With a test key only Test messages come in.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/clikgate/clikgate-go"
)

// customer is a row of your own database. Clikgate knows its ID only.
type customer struct{ FirstName, Phone string }

var customers = map[string]customer{"user_8841": {"Ada", "+2348030000000"}}

// gateway is your provider's client.
type gateway struct {
	url, key string
	http     *http.Client
}

// newHTTP is the gateway's HTTP client. It follows no redirect: the key and the phone number go to this address only.
func newHTTP() *http.Client {
	return &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

// send is your own send function.
func (g gateway) send(ctx context.Context, message *clikgate.Message) (clikgate.SendOutcome, error) {
	body, err := json.Marshal(map[string]any{"to": message.Contact, "text": message.SMS.Text})
	if err != nil {
		return clikgate.SendOutcome{}, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, g.url, bytes.NewReader(body))
	if err != nil {
		return clikgate.OutcomeFailed(clikgate.OutcomeNotConfigured), err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+g.key)
	// The ID never changes for one message: a provider that takes such a key sends it once
	request.Header.Set("Idempotency-Key", message.ID)
	// With such a key net/http would send a request again by itself when a kept connection is lost. Not a message: the
	// provider may have it already
	request.GetBody = nil
	answer, err := g.http.Do(request)
	if err != nil {
		var dial *net.OpError
		if errors.As(err, &dial) && dial.Op == "dial" {
			// Certain that nothing was sent: the connection was never made
			return clikgate.OutcomeRetry(clikgate.OutcomeProviderUnavailable, 0), nil
		}
		// Anything else may have been sent. An error is "failed", and never sent twice
		return clikgate.SendOutcome{}, err
	}
	defer answer.Body.Close()
	switch {
	case answer.StatusCode == http.StatusTooManyRequests:
		return clikgate.OutcomeRetry(clikgate.OutcomeRateLimited, 2*time.Minute), nil
	case answer.StatusCode >= 300:
		return clikgate.OutcomeFailed(clikgate.OutcomeProviderRejected), nil
	}
	return clikgate.OutcomeAccepted(), nil
}

// setUp tells client.Messages what this server knows and does.
func setUp(client *clikgate.Client, g gateway) error {
	m := client.Messages
	// The variables your team can use in messages: names only, never a value
	if err := m.SetVariables([]clikgate.MessageVariable{{Name: "first_name", Description: "The customer's first name"}}); err != nil {
		return err
	}
	// Their values, read here and filled in here (at most 2 seconds)
	m.OnValues(func(_ context.Context, r clikgate.ValuesRequest) (map[string]any, error) {
		if c, ok := customers[r.CustomerID]; ok {
			return map[string]any{"first_name": c.FirstName}, nil
		}
		return nil, nil
	})
	// Where the message goes. "": the customer has no phone number, and the message is skipped
	m.OnContact(func(_ context.Context, r clikgate.ContactRequest) (any, error) {
		return customers[r.CustomerID].Phone, nil
	})
	return m.OnSend(clikgate.ChannelSMS, g.send)
}

func main() {
	client, err := clikgate.New() // reads CLIKGATE_API_KEY
	if err != nil {
		log.Fatal(err)
	}
	if err := setUp(client, gateway{url: os.Getenv("SMS_URL"), key: os.Getenv("SMS_KEY"), http: newHTTP()}); err != nil {
		log.Fatal(err)
	}
	// Ask Clikgate for messages to send: no route, no open port. In a web server, call it where the server starts.
	// Serverless instead: http.Handle("POST /clikgate/messages", client.Messages.Handler()), with the secret of a
	// webhook endpoint for send_request.created in CLIKGATE_WEBHOOK_SECRET
	if err := client.Messages.Connect(); err != nil {
		log.Fatal(err)
	}
	stop, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	<-stop.Done()
	// The messages in hand are sent and answered first
	ctx, done := context.WithTimeout(context.Background(), 20*time.Second)
	defer done()
	if err := client.Close(ctx); err != nil {
		log.Print(err)
	}
}
