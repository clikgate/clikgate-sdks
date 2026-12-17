package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go"
)

// TestFlow runs the example end to end against a fake Clikgate API: capture, save, goal, webhook.
func TestFlow(t *testing.T) {
	var mu sync.Mutex
	var batches []map[string]any
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/server-sdk/config":
			_, _ = io.WriteString(w, `{"mode":"test","organization_id":"org_1","private_mode":false,"click_id_param":"cgid","goals":[{"key":"account_opened","value_mode":"optional","default_currency":"NGN"}],"minimum_sdk_versions":{}}`)
		case "/v1/goals/events/batch":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			batches = append(batches, body)
			mu.Unlock()
			_, _ = io.WriteString(w, `{"object":"list","data":[{"index":0,"ok":true,"status":201,"goal_event":{"object":"goal_event","status":"counted"}}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer api.Close()

	client, err := clikgate.New(clikgate.WithAPIKey("cg_test_example0000000000"), clikgate.WithBaseURL(api.URL))
	if err != nil {
		t.Fatal(err)
	}
	secret := "whsec_example_only"
	handler, err := newHandler(client, secret)
	if err != nil {
		t.Fatal(err)
	}
	clickID := "clk_01JCK8Z9V7Q4M2N6P8R0S2T4AP"

	// 1 and 2: a visitor arrives from a link and applies.
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/applications?cgid="+clickID, nil))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create: status %d", rec.Code)
	}
	if !strings.Contains(strings.Join(rec.Header().Values("Set-Cookie"), ";"), "_cg_cgid=") {
		t.Fatal("the click ID cookie was not set")
	}
	var app application
	_ = json.Unmarshal(rec.Body.Bytes(), &app)

	// 3: the application is approved; the goal is queued and sent by Close.
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/applications/approve?id="+app.ID, nil))
	if rec.Code != http.StatusNoContent {
		t.Fatalf("approve: status %d", rec.Code)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := client.Close(ctx); err != nil {
		t.Fatalf("close: %v", err)
	}
	mu.Lock()
	if len(batches) != 1 {
		t.Fatalf("want one batch, got %d", len(batches))
	}
	event := batches[0]["events"].([]any)[0].(map[string]any)
	if event["goal"] != "account_opened" || event["click_id"] != clickID || event["value"] != "2000000" {
		t.Fatal("the goal event is not what the example sends")
	}
	mu.Unlock()

	// 4: a signed webhook is accepted, a changed one refused.
	body := `{"id":"evt_1","object":"event","type":"goal.completed","api_version":"2026-10-01","created_at":"2026-10-23T09:12:00Z","organization_id":"org_1","livemode":false,"data":{"object":{"object":"goal_event","goal":"account_opened"}}}`
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(ts + "." + body))
	header := "t=" + ts + ",v1=" + hex.EncodeToString(mac.Sum(nil))
	for _, tc := range []struct {
		body string
		want int
	}{{body, http.StatusOK}, {body + " ", http.StatusBadRequest}} {
		req := httptest.NewRequest(http.MethodPost, "/webhooks/clikgate", strings.NewReader(tc.body))
		req.Header.Set(clikgate.SignatureHeader, header)
		rec = httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Fatalf("webhook: status %d, want %d", rec.Code, tc.want)
		}
	}
}
