package clikgate

import (
	"strconv"
	"testing"
	"time"
)

func TestWebhookToleranceIsNeverNegativeAndRoundsUp(t *testing.T) {
	const secret = "whsec_edgesedgesedgesedges"
	now := time.Unix(1_800_000_000, 0)
	body := []byte(`{"id":"evt_1","type":"x"}`)
	sign := func(at int64) string {
		ts := strconv.FormatInt(at, 10)
		return "t=" + ts + ",v1=" + expectedSignature(secret, ts, body)
	}
	half, negative := 500*time.Millisecond, -time.Second
	if _, err := VerifyWebhookWithOptions(body, sign(now.Unix()-1), []string{secret}, VerifyOptions{Now: now, Tolerance: &half}); err != nil {
		t.Errorf("a 500 ms tolerance refused a signature 1 s old: %v", err)
	}
	if _, err := VerifyWebhookWithOptions(body, sign(now.Unix()-2), []string{secret}, VerifyOptions{Now: now, Tolerance: &half}); err == nil {
		t.Errorf("a 500 ms tolerance passed a signature 2 s old")
	}
	_, err := VerifyWebhookWithOptions(body, sign(now.Unix()-999_999), []string{secret}, VerifyOptions{Now: now, Tolerance: &negative})
	if err == nil || asError(err).Code != "invalid_argument" {
		t.Errorf("a negative tolerance turned the time check off: %v", err)
	}
}
