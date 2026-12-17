package clikgate

import (
	"context"
	"errors"
	"testing"
)

// Fields where an explicit "" differs from "not given" are pointers. These tests check both sides.

func TestIdentifyLabelEmptyClears(t *testing.T) {
	ts := &testServer{answer: func(int, seen) (int, string) { return 200, `{"object":"person_identified"}` }}
	c, _, _ := newTestClient(t, ts)
	ctx := context.Background()
	if _, err := c.IdentifyUser(ctx, IdentifyOptions{ClickID: "clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6", Label: String("")}); err != nil {
		t.Fatalf("identify with an empty label failed")
	}
	if _, err := c.IdentifyUser(ctx, IdentifyOptions{ClickID: "clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6"}); err != nil {
		t.Fatalf("identify without a label failed")
	}
	reqs := ts.requests()
	if len(reqs) != 2 {
		t.Fatalf("expected 2 requests, got %d", len(reqs))
	}
	if v, ok := reqs[0].body["label"]; !ok || v != "" {
		t.Errorf("an empty label must be sent as \"\"")
	}
	if _, ok := reqs[1].body["label"]; ok {
		t.Errorf("a nil label must not be sent")
	}
}

func TestGoalProviderPointer(t *testing.T) {
	ts := &testServer{answer: func(int, seen) (int, string) { return 201, `{"object":"goal_event"}` }}
	c, _, _ := newTestClient(t, ts)
	ctx := context.Background()
	_, err := c.Goals.Send(ctx, "order_paid", GoalOptions{Reference: "T-1", Provider: Ptr(Provider(""))})
	var e *Error
	if !errors.As(err, &e) || e.Code != "invalid_provider" || e.Param != "provider" {
		t.Fatalf("an explicit empty provider must be refused locally")
	}
	if _, err := c.Goals.Send(ctx, "order_paid", GoalOptions{Reference: "T-2", Provider: Ptr(Provider("paystack"))}); err != nil {
		t.Fatalf("send with a provider failed")
	}
	reqs := ts.requests()
	if len(reqs) != 1 || reqs[0].body["provider"] != "paystack" {
		t.Errorf("the provider must be sent once, as given")
	}
}

func TestReferrerAppIDPointer(t *testing.T) {
	ts := &testServer{answer: func(int, seen) (int, string) { return 201, `{"object":"referrer"}` }}
	c, _, _ := newTestClient(t, ts)
	ctx := context.Background()
	_, err := c.Referrals.GetOrCreateDefaultReferrer(ctx, GetOrCreateReferrerParams{CustomerID: "user-42", AppID: String("")})
	var e *Error
	if !errors.As(err, &e) || e.Code != "invalid_argument" || e.Param != "app_id" {
		t.Fatalf("an explicit empty app_id must be refused locally")
	}
	if len(ts.requests()) != 0 {
		t.Errorf("a refused call must not send a request")
	}
}
