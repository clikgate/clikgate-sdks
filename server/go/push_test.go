package clikgate

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

const (
	testP8          = "-----BEGIN PRIVATE KEY-----\nTESTP8SECRETKEYTEXT\n-----END PRIVATE KEY-----"
	testAccountKey  = "TESTSERVICEACCOUNTSECRET"
	testDeviceToken = "test-device-token-Qw7Zp2"
)

func TestPushLocalChecks(t *testing.T) {
	ts := &testServer{}
	c, _, _ := newTestClient(t, ts)
	ctx := context.Background()
	var e *Error
	check := func(name, param string, err error) {
		t.Helper()
		if !errors.As(err, &e) || e.Kind != KindInvalidRequest || e.Code != "invalid_argument" || e.Param != param || e.HTTPStatus != 0 {
			t.Errorf("%s: want invalid_argument %s, got %v", name, param, err)
			return
		}
		for _, secret := range []string{"TESTP8SECRETKEYTEXT", testAccountKey, testDeviceToken} {
			if strings.Contains(e.Error(), secret) {
				t.Errorf("%s: the error must never hold a secret", name)
			}
		}
	}
	apns := APNsCredentialsParams{KeyID: "ABC123DEFG", TeamID: "DEF123GHIJ", Topic: "com.shop.app", P8: testP8}

	_, err := c.Push.GetSendingStatus(ctx, "")
	check("status, no app", "app_id", err)
	_, err = c.Push.UpdateSending(ctx, testAppID, UpdatePushSendingParams{})
	check("no setting", "settings", err)
	_, err = c.Push.UpdateSending(ctx, "", UpdatePushSendingParams{ClikgateSends: Bool(true)})
	check("update, no app", "app_id", err)
	for _, tc := range []struct {
		param string
		edit  func(p *APNsCredentialsParams)
	}{
		{"key_id", func(p *APNsCredentialsParams) { p.KeyID = "" }},
		{"team_id", func(p *APNsCredentialsParams) { p.TeamID = "" }},
		{"topic", func(p *APNsCredentialsParams) { p.Topic = "" }},
		{"p8", func(p *APNsCredentialsParams) { p.P8 = "" }},
	} {
		p := apns
		tc.edit(&p)
		_, err = c.Push.SetAPNsCredentials(ctx, testAppID, p)
		check("apns", tc.param, err)
	}
	_, err = c.Push.SetFCMCredentials(ctx, testAppID, FCMCredentialsParams{ServiceAccountJSON: `{"private_key":"` + testAccountKey + `"}`})
	check("fcm, no project", "project_id", err)
	for _, account := range []any{nil, "", []byte{}, map[string]any{}} {
		_, err = c.Push.SetFCMCredentials(ctx, testAppID, FCMCredentialsParams{ProjectID: "shop-prod", ServiceAccountJSON: account})
		check("fcm, empty account", "service_account_json", err)
	}
	_, err = c.Push.ListCredentials(ctx, "")
	check("list, no app", "app_id", err)
	err = c.Push.DeleteCredentials(ctx, testAppID, "")
	check("delete, no provider", "provider", err)
	_, err = c.Push.TestCredentials(ctx, testAppID, TestPushCredentialsParams{Token: testDeviceToken})
	check("test, no provider", "provider", err)
	_, err = c.Push.TestCredentials(ctx, testAppID, TestPushCredentialsParams{Provider: PushProviderFCM})
	check("test, no token", "token", err)
	_, err = c.Flows.PushResults(ctx, "", FlowPushResultsParams{})
	check("flow results, no flow", "flow_id", err)
	if n := len(ts.requests()); n != 0 {
		t.Errorf("local checks must send nothing, sent %d", n)
	}
}

func TestPushRequests(t *testing.T) {
	credential := `{"id":"pcr_1","object":"push_credential","app_id":"` + testAppID + `","provider":"apns","status":"untested","apns_key_id":"ABC123DEFG","apns_environment":"production","fcm_project_id":null,"livemode":false,"rotation":"soon"}`
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		switch {
		case s.method == "PATCH":
			return 200, `{"id":"` + testAppID + `","sdk_settings":{"push_sending":{"clikgate_sends":true,"daily_cap":200000}}}`
		case s.method == "DELETE":
			return 204, ``
		case strings.HasSuffix(s.path, "/test"):
			return 200, `{"object":"push_test_result","provider":"fcm","result":"accepted","http_status":200,"provider_reason":null,"latency_ms":182,"livemode":false}`
		case strings.HasSuffix(s.path, "/push-results"):
			return 200, `{"object":"list","flow_id":"flw_1","data":[{"step_id":"stp_1","delivered":9,"failed":2,"pending":0,"opened":3,"failed_by_reason":{"unregistered":2}}]}`
		}
		return 200, credential
	}}
	c, log, _ := newTestClient(t, ts)
	ctx := context.Background()

	settings, err := c.Push.UpdateSending(ctx, testAppID, UpdatePushSendingParams{ClikgateSends: Bool(true)})
	if err != nil || !settings.ClikgateSends || !strings.Contains(string(settings.RawJSON()), "daily_cap") {
		t.Fatalf("UpdateSending: %v %+v", err, settings)
	}
	cred, err := c.Push.SetAPNsCredentials(ctx, testAppID, APNsCredentialsParams{KeyID: "ABC123DEFG", TeamID: "DEF123GHIJ", Topic: "com.shop.app", P8: testP8})
	if err != nil || cred.Provider != PushProviderAPNs || cred.APNsKeyID != "ABC123DEFG" || cred.FCMProjectID != "" {
		t.Fatalf("SetAPNsCredentials: %v %+v", err, cred)
	}
	if b, _ := json.Marshal(cred); !strings.Contains(string(b), `"rotation":"soon"`) {
		t.Error("the credential must keep fields this SDK doesn't know")
	}
	if _, err = c.Push.SetAPNsCredentials(ctx, testAppID, APNsCredentialsParams{KeyID: "ABC123DEFG", TeamID: "DEF123GHIJ", Topic: "com.shop.app", P8: testP8, Environment: APNsEnvironmentSandbox}); err != nil {
		t.Fatal(err)
	}
	account := map[string]any{"type": "service_account", "private_key": testAccountKey}
	if _, err = c.Push.SetFCMCredentials(ctx, testAppID, FCMCredentialsParams{ProjectID: "shop-prod", ServiceAccountJSON: account}); err != nil {
		t.Fatal(err)
	}
	text := `{"type":"service_account","private_key":"` + testAccountKey + `"}`
	if _, err = c.Push.SetFCMCredentials(ctx, testAppID, FCMCredentialsParams{ProjectID: "shop-prod", ServiceAccountJSON: []byte(text)}); err != nil {
		t.Fatal(err)
	}
	if err = c.Push.DeleteCredentials(ctx, testAppID, PushProviderFCM); err != nil {
		t.Fatal(err)
	}
	res, err := c.Push.TestCredentials(ctx, testAppID, TestPushCredentialsParams{Provider: PushProviderFCM, Token: testDeviceToken, ValidateOnly: Bool(true)})
	if err != nil || res.Result != "accepted" || res.HTTPStatus == nil || *res.HTTPStatus != 200 || res.ProviderReason != "" || res.LatencyMs != 182 {
		t.Fatalf("TestCredentials: %v %+v", err, res)
	}
	if _, err = c.Push.ListCredentials(ctx, testAppID); err != nil {
		t.Fatal(err)
	}
	flow, err := c.Flows.PushResults(ctx, "flw_1", FlowPushResultsParams{StepID: "stp_1"})
	if err != nil || len(flow.Data) != 1 || flow.Data[0].FailedByReason["unregistered"] != 2 || flow.Data[0].Opened != 3 {
		t.Fatalf("PushResults: %v %+v", err, flow)
	}
	if _, err = c.Flows.PushResults(ctx, "flw_1", FlowPushResultsParams{}); err != nil {
		t.Fatal(err)
	}
	if _, err = c.Push.TestCredentials(ctx, testAppID, TestPushCredentialsParams{Provider: PushProviderAPNs, Token: testDeviceToken}, WithIdempotencyKey("my-key")); err != nil {
		t.Fatal(err)
	}

	reqs := ts.requests()
	if len(reqs) != 11 {
		t.Fatalf("expected 11 requests, got %d", len(reqs))
	}
	type want struct {
		method, path, query, body string
		keyed                     bool
	}
	base := "/v1/apps/" + testAppID
	apnsBody := `{"key_id":"ABC123DEFG","p8":` + jsonText(testP8) + `,"team_id":"DEF123GHIJ","topic":"com.shop.app"}`
	wants := []want{
		{"PATCH", base + "/sdk-settings", "", `{"push_sending":{"clikgate_sends":true}}`, true},
		{"PUT", base + "/push-credentials/apns", "", apnsBody, false},
		{"PUT", base + "/push-credentials/apns", "", `{"environment":"sandbox","key_id":"ABC123DEFG","p8":` + jsonText(testP8) + `,"team_id":"DEF123GHIJ","topic":"com.shop.app"}`, false},
		{"PUT", base + "/push-credentials/fcm", "", `{"project_id":"shop-prod","service_account_json":{"private_key":"` + testAccountKey + `","type":"service_account"}}`, false},
		{"PUT", base + "/push-credentials/fcm", "", `{"project_id":"shop-prod","service_account_json":` + jsonText(text) + `}`, false},
		{"DELETE", base + "/push-credentials/fcm", "", `null`, false},
		{"POST", base + "/push-credentials/test", "", `{"provider":"fcm","token":"` + testDeviceToken + `","validate_only":true}`, true},
		{"GET", base + "/push-credentials", "", `null`, false},
		{"GET", "/v1/flows/flw_1/push-results", "step_id=stp_1", `null`, false},
		{"GET", "/v1/flows/flw_1/push-results", "", `null`, false},
		{"POST", base + "/push-credentials/test", "", `{"provider":"apns","token":"` + testDeviceToken + `"}`, true},
	}
	keys := map[string]bool{}
	for i, w := range wants {
		r := reqs[i]
		body, _ := json.Marshal(r.body)
		if r.method != w.method || r.path != w.path || r.query != w.query || string(body) != w.body {
			t.Errorf("request %d: got %s %s?%s %s, want %s %s?%s %s", i, r.method, r.path, r.query, body, w.method, w.path, w.query, w.body)
		}
		if w.keyed != (r.idempotencyKey != "") {
			t.Errorf("request %d (%s %s): idempotency key %q", i, r.method, r.path, r.idempotencyKey)
		}
		if r.idempotencyKey != "" {
			if keys[r.idempotencyKey] {
				t.Errorf("request %d: every write needs its own idempotency key", i)
			}
			keys[r.idempotencyKey] = true
		}
	}
	if reqs[10].idempotencyKey != "my-key" {
		t.Errorf("WithIdempotencyKey must override the random key, got %q", reqs[10].idempotencyKey)
	}
	for _, secret := range []string{"TESTP8SECRETKEYTEXT", testAccountKey, testDeviceToken} {
		if log.contains(secret) {
			t.Errorf("the p8 key, the service account and device tokens must never be logged")
		}
	}
}

func TestPushRetryReusesKey(t *testing.T) {
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		if n == 0 {
			return 503, `{"error":{"type":"api_error","code":"unavailable","message":"try again"}}`
		}
		return 200, `{"object":"push_test_result","provider":"apns","result":"accepted"}`
	}}
	c, _, _ := newTestClient(t, ts, WithMaxRetries(1))
	if _, err := c.Push.TestCredentials(context.Background(), testAppID, TestPushCredentialsParams{Provider: PushProviderAPNs, Token: testDeviceToken}); err != nil {
		t.Fatal(err)
	}
	reqs := ts.requests()
	if len(reqs) != 2 || reqs[0].idempotencyKey == "" || reqs[0].idempotencyKey != reqs[1].idempotencyKey {
		t.Fatalf("a retry must reuse the write's idempotency key: %+v", reqs)
	}
}

func TestPushModels(t *testing.T) {
	var status PushSendingStatus
	raw := `{"object":"push_sending_status","app_id":"app_1","clikgate_sends":false,"uninstall_checks":true,"credentials":[{"provider":"apns","status":"invalid"}],"can_turn_on":false,"devices_with_token":12,"tokens_delete_at":"2026-11-25T12:00:00Z","last_7_days":{"delivered":1,"failed":2,"pending":3,"opened":4},"livemode":true,"daily_cap":5}`
	if err := json.Unmarshal([]byte(raw), &status); err != nil {
		t.Fatal(err)
	}
	if status.ClikgateSends || !status.UninstallChecks || len(status.Credentials) != 1 || status.Credentials[0].Status != "invalid" ||
		status.DevicesWithToken != 12 || status.TokensDeleteAt != "2026-11-25T12:00:00Z" || status.Last7Days.Opened != 4 || !status.Livemode {
		t.Errorf("status: %+v", status)
	}
	if b, _ := json.Marshal(status); !strings.Contains(string(b), `"daily_cap":5`) {
		t.Error("the status must keep fields this SDK doesn't know")
	}
}

func TestAsPushCredential(t *testing.T) {
	event := &WebhookEvent{}
	raw := `{"id":"evt_1","object":"event","type":"app.push_credentials_invalid","data":{"object":{"object":"push_credential","id":"pcr_1","provider":"fcm","status":"invalid","last_error":"SENDER_ID_MISMATCH"},"provider_reason":"SENDER_ID_MISMATCH","http_status":403}}`
	if err := json.Unmarshal([]byte(raw), event); err != nil {
		t.Fatal(err)
	}
	cred := event.AsPushCredential()
	if cred == nil || cred.ID != "pcr_1" || cred.Status != "invalid" || cred.LastError != "SENDER_ID_MISMATCH" {
		t.Fatalf("AsPushCredential: %+v", cred)
	}
	event.Type = EventTypeAppReengaged
	if event.AsPushCredential() != nil {
		t.Error("AsPushCredential must match only app.push_credentials_invalid")
	}
	var none *WebhookEvent
	if none.AsPushCredential() != nil {
		t.Error("a nil event gives nil")
	}
}

// jsonText is s as a JSON string.
func jsonText(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}
