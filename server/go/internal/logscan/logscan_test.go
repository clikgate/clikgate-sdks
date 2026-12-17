package logscan

import (
	"strings"
	"testing"
)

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
		"client_key":        "cg_sdk_abcdef123 cg_site_x",
		"key_body":          "body agtu4odsredx3bo54ljijntclfrhie7h5q3lvve7o2vstaiavdfxyjkogipq",
		"vault_credential":  "AKIAABCDEFGHIJKLMNOP",
		"bearer_token":      "Authorization: Bearer abc.def.ghi123",
		"secret_setting":    `client_secret="abcd1234efgh"`,
		"customer_id":       "level=WARN customer_id=u_10482",
		"email":             "sent to ada@payease.com",
	}
	// An API key with _ right after the prefix
	if got := Scan("t", "cg_live_ab_cdefgh123", nil); len(got) == 0 || got[0].Rule != "api_key" {
		t.Errorf("an API key with _ near the start was not found")
	}
	for _, sample := range []string{
		"Authorization: Basic dXNlcjpwYXNzd29yZA==", "proxy http://ada:hunter22@127.0.0.1:3128", "http://ada:hunter22@localhost",
		"SecretAccessKey:wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY", "aws_secret_access_key", "token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.x",
		"password=hunter22", `"token": "abcdef123456"`, "vault_token=s.abcdefgh", "cg_site_abcdef1", "cg_cli_abcdef12", "hvs.abcdefghijklmnopqrstuvwx", "-----BEGIN EC PRIVATE KEY-----", `"customer_user_id":"user-42"`} {
		if len(Scan("t", sample, nil)) == 0 {
			t.Errorf("nothing found in a sample")
		}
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

func TestMainFailsPassingTestsWhenTheLogsHoldASecret(t *testing.T) {
	var collected Collector
	collected.Add("level=INFO msg=ok code=fine")
	var out strings.Builder
	if Main(func() int { return 0 }, &collected, "t", []string{"our-own-secret"}, &out) != 0 {
		t.Errorf("clean logs failed the run")
	}
	_, _ = collected.Write([]byte("level=WARN msg=\"approval with our-own-secret\"\n"))
	if Main(func() int { return 0 }, &collected, "t", []string{"our-own-secret"}, &out) != 1 {
		t.Errorf("a value in the logs passed")
	}
	if strings.Contains(out.String(), "our-own-secret") {
		t.Errorf("the report shows the value")
	}
	if Main(func() int { return 3 }, &collected, "t", nil, &out) != 3 {
		t.Errorf("the tests' own exit code was lost")
	}
}
