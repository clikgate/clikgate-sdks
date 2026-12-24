package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"
)

const (
	webhookSecret = "whsec_test_sample_only"
	installation  = "app_01JAB3C4D5E6F7G8H9JKMNPQRS:6a1f0c2e-4b7d-4c1a-9e2f-0d3b5a7c9e11"
	programID     = "rpg_test_sample"
)

func TestFlowAgainstAFakeClikgate(t *testing.T) {
	clikgateAPI := StartFakeClikgate()
	defer clikgateAPI.Stop()
	app, err := NewApp(Config{
		APIKey:            "cg_test_sample_only",
		BaseURL:           clikgateAPI.URL(),
		IdentitySecret:    "test-identity-secret-sample-only",
		WebhookSecret:     webhookSecret,
		ReferralProgramID: programID,
	})
	if err != nil {
		t.Fatal(err)
	}
	backend := httptest.NewServer(app.Handler)
	defer backend.Close()
	defer app.Clikgate.Close(context.Background())
	c := &caller{t: t, baseURL: backend.URL}

	// 1. Sign-up: the token carries the account date, and Path B identifies the installation from the header.
	status, session := c.call("POST", "/auth/sign-up", map[string]string{"email": "ada@example.com", "password": "correct horse"}, "")
	if status != 201 {
		t.Fatalf("sign-up: %d", status)
	}
	user := session["user"].(map[string]any)
	userID := user["id"].(string)
	createdAtTime, err := time.Parse(time.RFC3339Nano, user["createdAt"].(string))
	if err != nil {
		t.Fatal(err)
	}
	createdAt := createdAtTime.Unix()
	assertTokenHasAccountDate(t, session["clikgateIdentityToken"], createdAt)

	identifies := clikgateAPI.RequestsTo("/v1/people/identify")
	if len(identifies) == 0 {
		t.Fatal("no identify request")
	}
	identify := identifies[0].Body
	equal(t, identify["installation_id"], "6a1f0c2e-4b7d-4c1a-9e2f-0d3b5a7c9e11")
	equal(t, identify["app_id"], "app_01JAB3C4D5E6F7G8H9JKMNPQRS")
	equal(t, identify["customer_id"], userID)
	if s, _ := identify["customer_since"].(string); s == "" {
		t.Error("identify has no customer_since")
	}

	// 2. Sign-in: wrong password refused, right password gets a fresh token.
	if status, _ := c.call("POST", "/auth/sign-in", map[string]string{"email": "ada@example.com", "password": "nope"}, ""); status != 401 {
		t.Errorf("wrong password: %d", status)
	}
	_, signIn := c.call("POST", "/auth/sign-in", map[string]string{"email": "ada@example.com", "password": "correct horse"}, "")
	assertTokenHasAccountDate(t, signIn["clikgateIdentityToken"], createdAt)

	// 3. /me needs the session, and returns a token too.
	if status, _ := c.call("GET", "/me", nil, ""); status != 401 {
		t.Errorf("/me without a session: %d", status)
	}
	accessToken := session["accessToken"].(string)
	_, me := c.call("GET", "/me", nil, accessToken)
	assertTokenHasAccountDate(t, me["clikgateIdentityToken"], createdAt)

	// 4. The server goal from sign-up was queued; flushing sends it.
	if err := app.Clikgate.Flush(context.Background()); err != nil {
		t.Fatalf("flush: %v", err)
	}
	goalSent := false
	for _, r := range clikgateAPI.Requests() {
		text, _ := json.Marshal(r.Body)
		if strings.HasPrefix(r.Path, "/v1/goals/events") && bytes.Contains(text, []byte("account_opened")) && bytes.Contains(text, []byte(userID)) {
			goalSent = true
		}
	}
	if !goalSent {
		t.Error("the account_opened goal was not sent")
	}

	// 5. Payment: confirmed from the (stubbed) gateway's answer, in normal units.
	if status, _ := c.call("POST", "/payments/paystack/confirm", map[string]string{"reference": "T123456"}, accessToken); status != 200 {
		t.Errorf("payment: %d", status)
	}
	confirmations := clikgateAPI.RequestsTo("/v1/payments/confirmations")
	if len(confirmations) == 0 {
		t.Fatal("no payment confirmation")
	}
	confirmation := confirmations[0].Body
	got := []any{confirmation["provider"], confirmation["reference"], confirmation["amount"], confirmation["currency"], confirmation["goal"]}
	equal(t, fmt.Sprint(got), fmt.Sprint([]any{"paystack", "T123456", "7500", "NGN", "order_paid"}))

	// The same reference again from the same user is answered the same; from another user it is refused.
	if status, _ := c.call("POST", "/payments/paystack/confirm", map[string]string{"reference": "T123456"}, accessToken); status != 200 {
		t.Errorf("payment, again: %d", status)
	}
	_, other := c.call("POST", "/auth/sign-up", map[string]string{"email": "grace@example.com", "password": "another horse"}, "")
	status, refused := c.call("POST", "/payments/paystack/confirm", map[string]string{"reference": "T123456"}, other["accessToken"].(string))
	if status != 403 || refused["error"] != "not_your_payment" {
		t.Errorf("another user's reference: %d %v", status, refused)
	}
	equal(t, fmt.Sprint(len(clikgateAPI.RequestsTo("/v1/payments/confirmations"))), "2")

	// 6. Referral code: the same code on every call.
	_, first := c.call("GET", "/me/referral", nil, accessToken)
	_, second := c.call("GET", "/me/referral", nil, accessToken)
	if code, _ := first["code"].(string); code == "" {
		t.Error("no referral code")
	}
	equal(t, first["code"], second["code"])
	if link, _ := first["link"].(string); !regexp.MustCompile(`^https://`).MatchString(link) {
		t.Errorf("link %q", link)
	}
	referrerCalls := clikgateAPI.RequestsTo("/v1/referral-programs/" + programID + "/referrers")
	equal(t, len(referrerCalls), 2)
	equal(t, referrerCalls[0].Body["customer_user_id"], userID)

	// Every call to the API used the server key.
	for _, r := range clikgateAPI.Requests() {
		if r.Authorization != "Bearer cg_test_sample_only" {
			t.Errorf("%s %s without the server key", r.Method, r.Path)
		}
	}

	// 7. Webhooks: verified, deduplicated, and the reward is paid once.
	equal(t, c.webhook("evt_1", "referral.qualified", "ref_1", userID, webhookSecret), 200)
	equal(t, c.webhook("evt_1", "referral.qualified", "ref_1", userID, webhookSecret), 200) // redelivery
	equal(t, c.webhook("evt_2", "referral.qualified", "ref_1", userID, webhookSecret), 200) // same referral
	equal(t, app.Rewards.PaidCount(), 1)
	reward, _ := app.Rewards.Find("ref_1")
	equal(t, reward.ReferrerUserID, userID)
	equal(t, reward.RefereeUserID, "user_friend")

	equal(t, c.webhook("evt_3", "referral.disqualified", "ref_2", userID, webhookSecret), 200)
	disqualified, _ := app.Rewards.Find("ref_2")
	equal(t, disqualified.Status, "disqualified")
	equal(t, c.webhook("evt_4", "referral.qualified", "ref_3", userID, "whsec_wrong"), 400)
	if _, found := app.Rewards.Find("ref_3"); found {
		t.Error("a webhook with a bad signature was handled")
	}
	equal(t, app.Rewards.PaidCount(), 1)
}

// assertTokenHasAccountDate checks a version 2 token, which ends with the account date in Unix seconds:
// <signature>.<issued at>.<customer since>
func assertTokenHasAccountDate(t *testing.T, token any, createdAtSeconds int64) {
	t.Helper()
	text, _ := token.(string)
	parts := strings.Split(text, ".")
	if len(parts) != 3 || parts[2] != strconv.FormatInt(createdAtSeconds, 10) {
		t.Errorf("the identity token doesn't end with the account date (%d parts)", len(parts))
	}
}

func equal(t *testing.T, got, want any) {
	t.Helper()
	if got != want {
		t.Errorf("got %v, want %v", got, want)
	}
}

type caller struct {
	t       *testing.T
	baseURL string
}

// call sends a request as the app does, with the Clikgate-Installation header, and returns the status and JSON body.
func (c *caller) call(method, path string, body any, accessToken string) (int, map[string]any) {
	c.t.Helper()
	var reader *bytes.Reader
	if body != nil {
		data, _ := json.Marshal(body)
		reader = bytes.NewReader(data)
	} else {
		reader = bytes.NewReader(nil)
	}
	req, _ := http.NewRequest(method, c.baseURL+path, reader)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Clikgate-Installation", installation)
	if accessToken != "" {
		req.Header.Set("Authorization", "Bearer "+accessToken)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer res.Body.Close()
	answer := map[string]any{}
	_ = json.NewDecoder(res.Body).Decode(&answer)
	return res.StatusCode, answer
}

// webhook sends a signed referral event and returns the status.
func (c *caller) webhook(eventID, eventType, referralID, referrerUserID, secret string) int {
	c.t.Helper()
	body, _ := json.Marshal(referralEvent(eventID, eventType, referralID, programID, referrerUserID))
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(ts + "." + string(body)))
	req, _ := http.NewRequest("POST", c.baseURL+"/webhooks/clikgate", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Clikgate-Signature", "t="+ts+",v1="+hex.EncodeToString(mac.Sum(nil)))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	res.Body.Close()
	return res.StatusCode
}
