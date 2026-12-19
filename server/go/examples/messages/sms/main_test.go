package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go"
)

func TestSend(t *testing.T) {
	status := 200
	drop := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Idempotency-Key") != "srq_1" {
			t.Error("no idempotency key")
		}
		if drop {
			panic(http.ErrAbortHandler) // the connection ends without an answer
		}
		w.WriteHeader(status)
	}))
	g := gateway{url: server.URL, http: &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}}
	message := &clikgate.Message{ID: "srq_1", Contact: "+2348030000000", SMS: &clikgate.SMSContent{Text: "Hi"}}
	for answer, want := range map[int]clikgate.SendOutcome{200: clikgate.OutcomeAccepted(), 429: clikgate.OutcomeRetry("rate_limited", 2*time.Minute), 400: clikgate.OutcomeFailed("provider_rejected")} {
		status = answer
		if got, err := g.send(context.Background(), message); err != nil || got != want {
			t.Errorf("%d: %+v %v", answer, got, err)
		}
	}
	drop = true
	if got, err := g.send(context.Background(), message); err == nil || got.Status == clikgate.OutcomeStatusRetry {
		t.Errorf("an answer that never came: %+v %v", got, err)
	}
	server.Close()
	if got, err := g.send(context.Background(), message); err != nil || got != clikgate.OutcomeRetry("provider_unavailable", 0) {
		t.Errorf("no connection: %+v %v", got, err)
	}
}
