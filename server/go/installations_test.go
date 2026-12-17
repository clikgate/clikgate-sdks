package clikgate

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

const (
	testInstallationID = "6a1f0c2e-0000-4000-8000-0000000000aa"
	testAppID          = "app_01JCK8Z9V7Q4M2N6P8R0S2T4AP"
)

func TestInstallationsReportSingle(t *testing.T) {
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		return 200, `{"object":"push_results","results":[{"index":0,"installation_id":"` + testInstallationID + `","outcome":"applied","note":"new"}],"livemode":false}`
	}}
	c, log, _ := newTestClient(t, ts)
	ctx := context.Background()

	out, err := c.Installations.ReportUninstalled(ctx, testInstallationID, ReportPushResultParams{AppID: testAppID, Provider: PushProviderAPNs,
		ObservedAt: Time(time.Date(2026, 10, 26, 12, 58, 0, 0, time.FixedZone("WAT", 3600)))})
	if err != nil || out.Outcome != "applied" || out.Index != 0 || out.InstallationID != testInstallationID {
		t.Fatalf("ReportUninstalled: %v %+v", err, out)
	}
	if b, _ := json.Marshal(out); !strings.Contains(string(b), `"note":"new"`) {
		t.Error("the outcome must keep fields this SDK doesn't know")
	}
	if _, err := c.Installations.ReportStillInstalled(ctx, testInstallationID, ReportPushResultParams{AppID: testAppID, Provider: PushProviderFCM, CheckRequestID: "ucr_1"}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Installations.ReportNoPushToken(ctx, testInstallationID, ReportPushResultParams{AppID: testAppID, Provider: PushProviderFCM, ObservedAt: Time(time.Date(2026, 10, 26, 11, 0, 0, 250e6, time.UTC))}); err != nil {
		t.Fatal(err)
	}
	reqs := ts.requests()
	if len(reqs) != 3 {
		t.Fatalf("expected 3 requests, got %d", len(reqs))
	}
	want := []map[string]any{
		{"app_id": testAppID, "installation_id": testInstallationID, "result": "unregistered", "observed_at": "2026-10-26T11:58:00Z", "provider": "apns"},
		{"app_id": testAppID, "installation_id": testInstallationID, "result": "still_installed", "observed_at": "2026-10-26T12:00:00Z", "provider": "fcm", "check_request_id": "ucr_1"},
		{"app_id": testAppID, "installation_id": testInstallationID, "result": "no_push_token", "observed_at": "2026-10-26T11:00:00.250Z"},
	}
	for i, r := range reqs {
		if r.method != "POST" || r.path != "/v1/installations/push-results" || r.idempotencyKey == "" {
			t.Errorf("request %d: %s %s key %q", i, r.method, r.path, r.idempotencyKey)
		}
		results, _ := r.body["results"].([]any)
		if len(results) != 1 {
			t.Fatalf("request %d: expected one item", i)
		}
		got, _ := json.Marshal(results[0])
		exp, _ := json.Marshal(want[i])
		if string(got) != string(exp) {
			t.Errorf("request %d: got %s, want %s", i, got, exp)
		}
	}
	if reqs[0].idempotencyKey == reqs[1].idempotencyKey {
		t.Error("every call needs its own idempotency key")
	}
	if log.contains(testInstallationID) {
		t.Error("installation IDs must never be logged")
	}
}

func TestInstallationsLocalChecks(t *testing.T) {
	ts := &testServer{}
	c, _, _ := newTestClient(t, ts)
	ctx := context.Background()
	var e *Error

	_, err := c.Installations.ReportUninstalled(ctx, "", ReportPushResultParams{AppID: testAppID})
	if !errors.As(err, &e) || e.Kind != KindInvalidRequest || e.Code != "invalid_argument" || e.Param != "installation_id" || e.HTTPStatus != 0 {
		t.Fatalf("empty installation ID: %v", err)
	}
	_, err = c.Installations.ReportStillInstalled(ctx, testInstallationID, ReportPushResultParams{})
	if !errors.As(err, &e) || e.Param != "app_id" || strings.Contains(e.Message, testInstallationID) {
		t.Fatalf("empty app ID: %v", err)
	}
	_, err = c.Installations.ReportPushResults(ctx, nil)
	if !errors.As(err, &e) || e.Code != "invalid_argument" || e.Param != "items" {
		t.Fatalf("no items: %v", err)
	}
	items := make([]PushResultItem, 501)
	for i := range items {
		items[i] = PushResultItem{AppID: testAppID, InstallationID: testInstallationID, Result: PushReportUnregistered}
	}
	_, err = c.Installations.ReportPushResults(ctx, items)
	if !errors.Is(err, ErrTooManyItems) || !errors.As(err, &e) || e.Param != "items" || e.Kind != KindInvalidRequest {
		t.Fatalf("501 items: %v", err)
	}
	_, err = c.Installations.ReportPushResults(ctx, []PushResultItem{items[0], {AppID: testAppID, Result: PushReportUnregistered}})
	if !errors.As(err, &e) || e.Param != "installation_id" || e.Index == nil || *e.Index != 1 || strings.Contains(e.Message, testInstallationID) {
		t.Fatalf("item without installation ID: %v", err)
	}
	_, err = c.Installations.GetCheckRequest(ctx, "")
	if !errors.As(err, &e) || e.Param != "request_id" {
		t.Fatalf("empty request ID: %v", err)
	}
	if n := len(ts.requests()); n != 0 {
		t.Errorf("local checks must send nothing, sent %d", n)
	}
}

func TestInstallationsBatchAndCheckRequest(t *testing.T) {
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		if n == 0 {
			return 200, `{"object":"push_results","results":[{"index":0,"installation_id":"a","outcome":"applied"},{"index":1,"installation_id":"b","outcome":"queued_for_review"}],"livemode":true}`
		}
		return 200, `{"object":"uninstall_check_request","id":"ucr_1","app_id":"app_1","platform":"ios","status":"partly_answered","reason":"schedule","sent_at":"2026-10-26T10:00:00Z","respond_by":"2026-10-27T10:00:00Z","installations_count":2,"answered_count":1,"installations":[{"installation_id":"a","answered":true,"result":"unregistered"},{"installation_id":"b","answered":false,"result":null}],"livemode":false}`
	}}
	c, _, _ := newTestClient(t, ts)
	ctx := context.Background()
	res, err := c.Installations.ReportPushResults(ctx, []PushResultItem{
		{AppID: "app_1", InstallationID: "a", Result: PushReportUnregistered, Provider: PushProviderAPNs},
		{AppID: "app_1", InstallationID: "b", Result: "a_result_added_later"},
	})
	if err != nil || len(res.Results) != 2 || res.Results[1].Outcome != "queued_for_review" || !res.Livemode {
		t.Fatalf("ReportPushResults: %v %+v", err, res)
	}
	sent, _ := ts.requests()[0].body["results"].([]any)
	if second, _ := sent[1].(map[string]any); second["result"] != "a_result_added_later" || second["observed_at"] != "2026-10-26T12:00:00Z" {
		t.Errorf("items must be sent as given, with now for a missing observed_at: %v", second)
	}
	req, err := c.Installations.GetCheckRequest(ctx, "ucr_1")
	if err != nil || req.Status != "partly_answered" || req.AnsweredCount != 1 || len(req.Installations) != 2 ||
		!req.Installations[0].Answered || req.Installations[1].Result != "" {
		t.Fatalf("GetCheckRequest: %v %+v", err, req)
	}
	if r := ts.requests()[1]; r.method != "GET" || r.path != "/v1/uninstall-check-requests/ucr_1" || r.idempotencyKey != "" {
		t.Errorf("GetCheckRequest request: %+v", r)
	}
}

func TestInstallationsErrorsKeepIDsOut(t *testing.T) {
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		return 422, `{"error":{"type":"invalid_request","code":"unknown_field","message":"This field is not accepted.","param":"results.0.token"}}`
	}}
	c, log, _ := newTestClient(t, ts)
	_, err := c.Installations.ReportUninstalled(context.Background(), testInstallationID, ReportPushResultParams{AppID: testAppID})
	var e *Error
	if !errors.As(err, &e) || e.Kind != KindInvalidRequest || !errors.Is(err, ErrUnknownField) || strings.Contains(err.Error(), testInstallationID) {
		t.Fatalf("422: %v", err)
	}
	if log.contains(testInstallationID) {
		t.Error("installation IDs must never be logged")
	}
}

func TestPushResultHelpers(t *testing.T) {
	apns := []struct {
		status int
		body   any
		want   string
	}{
		{200, nil, PushResultDelivered},
		{410, `{"reason":"Unregistered","timestamp":1}`, PushResultUnregistered},
		{410, []byte(`{"reason":"Unregistered"}`), PushResultUnregistered},
		{410, json.RawMessage(`{"reason":"Unregistered"}`), PushResultUnregistered},
		{410, map[string]any{"reason": "Unregistered"}, PushResultUnregistered},
		{410, map[string]string{"reason": "Unregistered"}, PushResultUnregistered},
		{410, `{"reason":"ExpiredToken"}`, PushResultOther},
		{410, "Unregistered", PushResultOther},
		{410, nil, PushResultOther},
		{400, `{"reason":"BadDeviceToken"}`, PushResultOther},
		{400, `{"reason":"DeviceTokenNotForTopic"}`, PushResultOther},
		{500, `{"reason":"InternalServerError"}`, PushResultOther},
	}
	for i, tc := range apns {
		if got := PushResultFromAPNs(tc.status, tc.body); got != tc.want {
			t.Errorf("APNs case %d: got %s, want %s", i, got, tc.want)
		}
	}
	empty := ""
	code := "NOT_FOUND"
	fcm := []struct {
		err  any
		want string
	}{
		{nil, PushResultDelivered},
		{"", PushResultDelivered},
		{&empty, PushResultDelivered},
		{(*string)(nil), PushResultDelivered},
		{"UNREGISTERED", PushResultUnregistered},
		{"not_found", PushResultUnregistered},
		{&code, PushResultUnregistered},
		{"messaging/registration-token-not-registered", PushResultUnregistered},
		{"registration-token-not-registered", PushResultUnregistered},
		{"INVALID_ARGUMENT", PushResultOther},
		{"QUOTA_EXCEEDED", PushResultOther},
		{"UNAVAILABLE", PushResultOther},
		{"SENDER_ID_MISMATCH", PushResultOther},
		{map[string]any{"error": map[string]any{"status": "NOT_FOUND", "details": []any{map[string]any{"errorCode": "UNREGISTERED"}}}}, PushResultUnregistered},
		{map[string]any{"error": map[string]any{"status": "NOT_FOUND"}}, PushResultUnregistered},
		{map[string]any{"error": map[string]any{"status": "RESOURCE_EXHAUSTED", "details": []any{map[string]any{"errorCode": "QUOTA_EXCEEDED"}}}}, PushResultOther},
		{map[string]any{"error": map[string]any{"code": 500}}, PushResultOther},
		{[]byte(`{"error":{"status":"NOT_FOUND"}}`), PushResultUnregistered},
		{42, PushResultOther},
	}
	for i, tc := range fcm {
		if got := PushResultFromFCM(tc.err); got != tc.want {
			t.Errorf("FCM case %d: got %s, want %s", i, got, tc.want)
		}
	}
}

func TestAsUninstallCheckRequest(t *testing.T) {
	ev := eventFrom(t, EventTypeInstallationUninstallCheckRequested, `{"object":"uninstall_check_request","id":"ucr_1","app_id":"app_1","platform":"android","respond_by":"2026-10-27T12:00:00Z","installations":[{"installation_id":"a"},{"installation_id":"b"}],"brand_new":1}`)
	r := ev.AsUninstallCheckRequest()
	if r == nil || r.ID != "ucr_1" || r.Platform != "android" || len(r.Installations) != 2 || r.Installations[1].InstallationID != "b" || r.Status != "" {
		t.Fatalf("AsUninstallCheckRequest: %+v", r)
	}
	if b, _ := json.Marshal(r); !strings.Contains(string(b), `"brand_new":1`) {
		t.Error("the request must marshal back to the JSON it was read from")
	}
	if ev.AsInstall() != nil {
		t.Error("AsInstall must give nil on installation.uninstall_check_requested")
	}
	un := eventFrom(t, EventTypeInstallUninstalled, `{"object":"install","id":"ins_1","uninstall_status":"uninstalled","uninstall_source":"server_report"}`)
	if un.AsUninstallCheckRequest() != nil {
		t.Error("AsUninstallCheckRequest must match only installation.uninstall_check_requested")
	}
	if in := un.AsInstall(); in == nil || in.UninstallSource != "server_report" {
		t.Fatalf("AsInstall must read uninstall_source: %+v", in)
	}
}

func TestCartsReportEvents(t *testing.T) {
	const customerID = "CUS-CART-secret"
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		if n == 0 {
			return 200, `{"object":"cart_events","accepted":1,"duplicates":1,"dropped":0,"not_stored":null,"livemode":false}`
		}
		return 422, `{"error":{"type":"invalid_request","code":"invalid_value","message":"customer_id is not accepted.","param":"customer_id"}}`
	}}
	c, log, _ := newTestClient(t, ts)
	ctx := context.Background()

	_, err := c.Carts.ReportEvents(ctx, ReportCartEventsParams{CustomerID: customerID})
	var e *Error
	if !errors.As(err, &e) || e.Code != "invalid_argument" || e.Param != "events" || strings.Contains(e.Message, customerID) {
		t.Fatalf("no events: %v", err)
	}
	if len(ts.requests()) != 0 {
		t.Fatal("no events must send nothing")
	}
	res, err := c.Carts.ReportEvents(ctx, ReportCartEventsParams{
		CustomerID: customerID,
		Consent:    map[string]any{"analytics": "granted"},
		Events: []CartEvent{
			{EventID: "cart-0001", Type: CartEventAddToCart, ProductID: "sku_1", Quantity: Int(2), UnitAmountMinor: Int64(0), Currency: "NGN", OccurredAt: "2026-10-26T11:30:00Z"},
			{EventID: "cart-0002", Type: CartEventCheckoutStarted},
		},
	})
	if err != nil || res.Accepted != 1 || res.Duplicates != 1 || res.NotStored != "" {
		t.Fatalf("ReportEvents: %v %+v", err, res)
	}
	r := ts.requests()[0]
	got, _ := json.Marshal(r.body)
	want := `{"consent":{"analytics":"granted"},"customer_id":"CUS-CART-secret","events":[{"currency":"NGN","event_id":"cart-0001","occurred_at":"2026-10-26T11:30:00Z","product_id":"sku_1","quantity":2,"type":"add_to_cart","unit_amount_minor":0},{"event_id":"cart-0002","occurred_at":"2026-10-26T12:00:00Z","type":"checkout_started"}]}`
	if r.method != "POST" || r.path != "/v1/carts/events" || r.idempotencyKey == "" || string(got) != want {
		t.Errorf("ReportEvents request: %s %s %s", r.method, r.path, got)
	}
	if _, err := c.Carts.ReportEvents(ctx, ReportCartEventsParams{ClickID: "clk_1", Events: []CartEvent{{EventID: "cart-0003", Type: CartEventCartViewed}}}); !errors.As(err, &e) || e.HTTPStatus != 422 || strings.Contains(err.Error(), customerID) {
		t.Fatalf("422: %v", err)
	}
	if body := ts.requests()[1].body; body["customer_id"] != nil || body["click_id"] != "clk_1" || body["consent"] != nil {
		t.Errorf("unset fields must be omitted: %v", body)
	}
	if log.contains(customerID) {
		t.Error("customer IDs must never be logged")
	}
}
