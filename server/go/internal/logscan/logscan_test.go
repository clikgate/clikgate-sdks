package logscan

import "testing"

func TestScanFindsEachRule(t *testing.T) {
	cases := map[string]string{
		"api_key":           "key cg_test_conformance0000000000 here",
		"webhook_secret":    "whsec_abcdefghijklmnop",
		"signing_key":       "cgsk_abcdefgh123",
		"request_key":       "cgrk_abcdefgh123",
		"identity_secret":   "cgis_abcdefgh123",
		"click_id":          "clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6",
		"hashed_identifier": "h=" + "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		"identity_token":    "token AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE.1793016000",
	}
	for rule, text := range cases {
		found := Scan("t", text, nil)
		ok := false
		for _, f := range found {
			if f.Rule == rule {
				ok = true
			}
		}
		if !ok {
			t.Errorf("rule %s found nothing in its sample", rule)
		}
	}
}

func TestScanValuesAndCleanText(t *testing.T) {
	if got := Scan("t", "sent goal for user_42", []string{"user_42"}); len(got) != 1 || got[0].Rule != "value" {
		t.Errorf("a listed value must be found")
	}
	clean := "goal order_paid failed: RateLimitError rate_limit_exceeded (HTTP 429, request req_01JCK8Z9V7Q4M2N6P8R0S2T4RQ)"
	if got := Scan("t", clean, []string{"ab"}); len(got) != 0 {
		t.Errorf("clean text must give no findings, got %d", len(got))
	}
	if got := Scan("t", "line one\nclk_01JCK8Z9V7Q4M2N6P8R0S2T4W6", nil); len(got) != 1 || got[0].Line != 2 {
		t.Errorf("a finding must name its line")
	}
}
