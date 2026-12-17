package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"sync"
)

// RecordedRequest is one request the fake received.
type RecordedRequest struct {
	Method        string
	Path          string
	Authorization string
	Body          map[string]any
}

// FakeClikgate is a local stand-in for the Clikgate API, so the test never calls the real one. It answers the calls
// this backend makes with the API's response shapes, and records every request for the test to check.
type FakeClikgate struct {
	mu                   sync.Mutex
	requests             []RecordedRequest
	referrersByCustomer  map[string]map[string]any
	server               *httptest.Server
	referrersPathPattern *regexp.Regexp
}

// StartFakeClikgate starts the fake on 127.0.0.1 and returns it; URL() is its address.
func StartFakeClikgate() *FakeClikgate {
	f := &FakeClikgate{
		referrersByCustomer:  map[string]map[string]any{},
		referrersPathPattern: regexp.MustCompile(`^/v1/referral-programs/[^/]+/referrers$`),
	}
	f.server = httptest.NewServer(http.HandlerFunc(f.handle))
	return f
}

// URL is the fake's address, for CLIKGATE_BASE_URL.
func (f *FakeClikgate) URL() string { return f.server.URL }

// Stop stops the fake.
func (f *FakeClikgate) Stop() { f.server.Close() }

// Requests are every request so far.
func (f *FakeClikgate) Requests() []RecordedRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]RecordedRequest(nil), f.requests...)
}

// RequestsTo are the requests to one path.
func (f *FakeClikgate) RequestsTo(path string) []RecordedRequest {
	var out []RecordedRequest
	for _, r := range f.Requests() {
		if r.Path == path {
			out = append(out, r)
		}
	}
	return out
}

func (f *FakeClikgate) handle(w http.ResponseWriter, r *http.Request) {
	text, _ := io.ReadAll(r.Body)
	body := map[string]any{}
	if len(text) > 0 {
		_ = json.Unmarshal(text, &body)
	}
	path := r.URL.Path
	f.mu.Lock()
	f.requests = append(f.requests, RecordedRequest{Method: r.Method, Path: path, Authorization: r.Header.Get("Authorization"), Body: body})
	f.mu.Unlock()

	switch {
	case path == "/v1/server-sdk/config":
		reply(w, 200, map[string]any{"mode": "test", "private_mode": false, "goals": []any{map[string]any{"key": "account_opened"}, map[string]any{"key": "order_paid"}}})
	case path == "/v1/people/identify":
		reply(w, 200, map[string]any{"object": "person_identified", "person_id": "per_fake"})
	case path == "/v1/goals/events":
		reply(w, 201, map[string]any{"object": "goal_event", "id": "cnv_fake", "status": "counted"})
	case path == "/v1/goals/events/batch":
		events, _ := body["events"].([]any)
		data := make([]any, len(events))
		for i := range events {
			data[i] = map[string]any{"index": i, "ok": true, "status": 201, "goal_event": map[string]any{"object": "goal_event", "status": "counted"}}
		}
		reply(w, 200, map[string]any{"object": "list", "data": data})
	case path == "/v1/payments/confirmations":
		answer := map[string]any{}
		for k, v := range body {
			answer[k] = v
		}
		answer["object"], answer["id"], answer["match_status"], answer["duplicate"] = "payment_confirmation", "pcf_fake", "matched", false
		reply(w, 201, answer)
	case f.referrersPathPattern.MatchString(path):
		programID, _ := url.PathUnescape(strings.Split(path, "/")[3])
		customerUserID, _ := body["customer_user_id"].(string)
		f.referrer(w, programID, customerUserID)
	default:
		reply(w, 404, map[string]any{"error": map[string]any{"code": "not_found", "message": "Not in the fake."}})
	}
}

// referrer answers for the same customer with the same referrer and code: 201 the first time, 200 after that, like
// the API.
func (f *FakeClikgate) referrer(w http.ResponseWriter, programID, customerUserID string) {
	f.mu.Lock()
	existing, found := f.referrersByCustomer[customerUserID]
	if !found {
		existing = referrerObject(len(f.referrersByCustomer)+1, programID, customerUserID)
		f.referrersByCustomer[customerUserID] = existing
	}
	f.mu.Unlock()
	status := 200
	if !found {
		status = 201
	}
	reply(w, status, existing)
}

const programName = "Invite friends"

// referrerObject is a referrer as the API returns it (POST /v1/referral-programs/{id}/referrers).
func referrerObject(n int, programID, customerUserID string) map[string]any {
	code := fmt.Sprintf("TANGO%d", n)
	return map[string]any{
		"id":                  fmt.Sprintf("rfr_01JCK8Z9V7Q4M2N6P8R0S2T4R%d", n),
		"object":              "referrer",
		"program_id":          programID,
		"customer_user_id":    customerUserID,
		"display_name":        nil,
		"code":                code,
		"external_code":       nil,
		"link_id":             "lnk_01JCK8Z9V7Q4M2N6P8R0S2T4AA",
		"url":                 "https://go.example.com/r/" + code,
		"short_url":           "https://go.example.com/" + strings.ToLower(code),
		"status":              "active",
		"blocked_reason":      nil,
		"blocked_at":          nil,
		"stats":               map[string]any{"clicks": 0, "installs": 0, "signups": 0, "in_progress": 0, "qualified": 0, "disqualified": 0, "rejected": 0, "referee_uninstall_rate_7d": nil},
		"attributes":          map[string]any{},
		"leaderboard_opt_out": false,
		"quality_score":       nil,
		"quality_band":        nil,
		"last_activity_at":    nil,
		"created_at":          "2026-11-02T09:30:00Z",
		"updated_at":          "2026-11-02T09:30:00Z",
		"livemode":            false,
	}
}

// referralEvent is a referral.qualified or referral.disqualified webhook event as Clikgate sends it: the envelope,
// and the referral in data.object.
func referralEvent(eventID, eventType, referralID, programID, referrerUserID string) map[string]any {
	qualified := eventType == "referral.qualified"
	pick := func(ifQualified, otherwise any) any {
		if qualified {
			return ifQualified
		}
		return otherwise
	}
	steps := []any{map[string]any{"index": 0, "identify": true, "completed_at": "2026-11-02T10:00:00Z", "source_id": "identify:user_friend"}}
	if qualified {
		steps = append(steps, map[string]any{"index": 1, "goal": "order_paid", "completed_at": "2026-11-03T09:59:00Z", "source_id": "goal:cnv_01JCK8Z9V7Q4M2N6P8R0S2T4GE"})
	}
	referral := map[string]any{
		"id":               referralID,
		"object":           "referral",
		"program_id":       programID,
		"referrer_id":      "rfr_01JCK8Z9V7Q4M2N6P8R0S2T4RR",
		"status":           pick("qualified", "disqualified"),
		"source":           "link",
		"match_type":       "deterministic",
		"current_step":     pick(2, 1),
		"steps_completed":  steps,
		"step_deadline_at": nil,
		"hold_until":       nil,
		"qualified_at":     pick("2026-11-03T10:00:00Z", nil),
		"disqualified_at":  pick(nil, "2026-11-03T10:00:00Z"),
		"rejected_at":      nil,
		"reason":           pick(nil, "step_timeout"),
		"reason_detail":    nil,
		"reason_message":   nil,
		"fraud_flags":      []any{},
		"program":          map[string]any{"id": programID, "name": programName},
		"referrer":         map[string]any{"id": "rfr_01JCK8Z9V7Q4M2N6P8R0S2T4RR", "customer_user_id": referrerUserID, "code": "TANGO1"},
		"referee":          map[string]any{"install_id": "ins_01JCK8Z9V7Q4M2N6P8R0S2T4IN", "installation_id": "6a1f0c2e-0000-4000-8000-000000000002", "customer_user_id": "user_friend"},
		"link":             map[string]any{"id": "lnk_01JCK8Z9V7Q4M2N6P8R0S2T4AA"},
		"click_id":         "clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6",
		"created_at":       "2026-11-02T09:45:00Z",
		"updated_at":       "2026-11-03T10:00:00Z",
		"livemode":         false,
		"referee_uninstalled_after_qualification": false,
	}
	if qualified {
		referral["reward_snapshot"] = map[string]any{"referrer": map[string]any{"amount_minor": 100000, "currency": "NGN"}, "note": "Paid by the app"}
	}
	return map[string]any{
		"id":              eventID,
		"object":          "event",
		"type":            eventType,
		"api_version":     "2026-10-01",
		"created_at":      "2026-11-03T10:00:00Z",
		"organization_id": "org_01JCK8Z9V7Q4M2N6P8R0S2T4OR",
		"livemode":        false,
		"data":            map[string]any{"previous_attributes": nil, "object": referral},
	}
}

func reply(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
