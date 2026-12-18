// Package logscan finds secrets and personal data in text the SDK or its tests wrote: log lines, error
// messages, the OnError reports and test output. The SDK must never write API keys, webhook secrets, signing or
// request keys, identity secrets or tokens, click IDs, hashed identifiers or customer IDs, so any of them in that
// text is a bug.
//
// A finding names the rule and where it is, never the value itself, so the report can't leak what it found.
package logscan

import (
	"fmt"
	"io"
	"regexp"
	"strings"
	"sync"
)

// Rule is one kind of secret, found by a regular expression.
type Rule struct {
	// ID names the rule in reports ("api_key", "click_id", …).
	ID string
	// Pattern matches the secret.
	Pattern *regexp.Regexp
}

// Rules are the secrets every scan looks for.
var Rules = []Rule{
	// An API key: cg_live_… or cg_test_… followed by key characters (a key may hold _ anywhere).
	{"api_key", regexp.MustCompile(`cg_(?:live|test)_[A-Za-z0-9_]{6,}`)},
	// A mobile SDK key, a web script site key or a setup command token.
	{"client_key", regexp.MustCompile(`cg_(?:sdk|site|cli)_[A-Za-z0-9_]{6,}`)},
	// A webhook signing secret.
	{"webhook_secret", regexp.MustCompile(`whsec_[A-Za-z0-9+/=_-]{6,}`)},
	// Message signing keys and request keys.
	{"signing_key", regexp.MustCompile(`cgsk_[A-Za-z0-9_-]{6,}`)},
	{"request_key", regexp.MustCompile(`cgrk_[A-Za-z0-9_-]{6,}`)},
	// The body of a signing or request key parted from its prefix: 40 or more of the characters a key is written
	// in (the rule signing's own redaction uses).
	{"key_body", regexp.MustCompile(`[a-z2-7]{40,}`)},
	// An identity secret.
	{"identity_secret", regexp.MustCompile(`cgis_[A-Za-z0-9_-]{6,}`)},
	// A click ID: clk_ and a 26-character ULID.
	{"click_id", regexp.MustCompile(`clk_[0-9A-Za-z]{26}`)},
	// A hashed identifier (hashed email or phone): 64 hexadecimal characters on their own.
	{"hashed_identifier", regexp.MustCompile(`(?i)(?:^|[^0-9a-f])[0-9a-f]{64}(?:$|[^0-9a-f])`)},
	// Key vault credentials: an AWS access key ID, a HashiCorp Vault token, an Azure client secret, a PEM private
	// key, a bearer token or an Authorization header, and the names of secret settings followed by a value.
	{"vault_credential", regexp.MustCompile(`(?:A(?:KIA|SIA)[0-9A-Z]{16}|hv[sbr]\.[A-Za-z0-9_-]{20,}|[A-Za-z0-9_~.-]{3}8Q~[A-Za-z0-9_~.-]{31,34}|-----BEGIN [A-Z ]*PRIVATE KEY-----)`)},
	{"bearer_token", regexp.MustCompile(`(?i)(?:bearer\s+[A-Za-z0-9._~+/-]{8,}|authorization["']?\s*[:=]\s*["']?(?:[A-Za-z]+\s+)?\S{8,})`)},
	{"secret_setting", regexp.MustCompile(`(?i)(?:client_secret|secret_?access_?key|aws_secret|session_?token|x-vault-token|vault_token|private_key|password|passwd|token|secret)["']?\s*[:=]\s*["']?[A-Za-z0-9/+=_~.-]{6,}`)},
	// An AWS secret access key named in any spelling (SecretAccessKey: as Go prints a struct, secret_access_key=).
	{"aws_secret_name", regexp.MustCompile(`(?i)secret_?access_?key`)},
	// A URL with a password in it (a proxy, a vault address): scheme://user:password@host.
	{"url_password", regexp.MustCompile(`://[^/\s:@]+:[^/\s@]+@`)},
	// A JSON Web Token or an access token in that form, with or without "Bearer".
	{"jwt", regexp.MustCompile(`eyJ[A-Za-z0-9_-]{10,}\.`)},
	// A customer ID written as a field: customer_id=… or "customer_id":"…" (also customer_user_id).
	{"customer_id", regexp.MustCompile(`(?i)customer_(?:user_)?id["']?\s*[:=]\s*["']?[^\s"',}\]<>]+`)},
	// An email address.
	{"email", regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}`)},
	// An identity token: a base64url HMAC, a dot, and the Unix time it was issued (version 2 adds a date).
	{"identity_token", regexp.MustCompile(`[A-Za-z0-9_-]{43}\.[0-9]{9,11}(?:\.[0-9]+)?`)},
}

// Finding is one secret found. It holds where it is and which rule matched, never the secret.
type Finding struct {
	// Source names the text the secret was in (a case ID, a file name, …).
	Source string
	// Line is the 1-based line within that text.
	Line int
	// Rule is the rule's ID, or "value" for one of the values given to Scan.
	Rule string
}

// Scan looks for the Rules in text, and for each of values (exact text, such as the customer IDs a test used).
// Values shorter than 4 characters are ignored, because they would match ordinary words.
//
//	findings := logscan.Scan("case goals.send.ok", strings.Join(lines, "\n"), []string{"user_42"})
//	if len(findings) > 0 {
//		// a secret was written
//	}
func Scan(source, text string, values []string) []Finding {
	var out []Finding
	for i, line := range strings.Split(text, "\n") {
		for _, r := range Rules {
			if r.Pattern.MatchString(line) {
				out = append(out, Finding{Source: source, Line: i + 1, Rule: r.ID})
			}
		}
		for _, v := range values {
			if len(v) >= 4 && strings.Contains(line, v) {
				out = append(out, Finding{Source: source, Line: i + 1, Rule: "value"})
				break
			}
		}
	}
	return out
}

// Collector keeps what the loggers of a package's tests wrote, so the package's TestMain can scan all of it after
// the tests ran (see Main). It is an io.Writer: a test logger writes its lines to it as well.
type Collector struct {
	mu   sync.Mutex
	text strings.Builder
}

// Write keeps p. It never fails.
//
//	logger := slog.New(slog.NewTextHandler(io.MultiWriter(&buffer, &collected), nil))
func (c *Collector) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.text.Write(p)
	return len(p), nil
}

// Add keeps one line.
//
//	collected.Add("warn " + message)
func (c *Collector) Add(line string) {
	_, _ = c.Write([]byte(strings.TrimRight(line, "\n") + "\n"))
}

// Text is everything kept so far.
func (c *Collector) Text() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.text.String()
}

// Main runs a package's tests, then scans what its loggers wrote for the Rules and for values (the secrets and
// personal data the tests used). Each finding is written to out without its value. It returns the tests' exit
// code, or 1 when the tests passed and something was found.
//
//	func TestMain(m *testing.M) { os.Exit(logscan.Main(m.Run, &collected, "lease tests", nil, os.Stderr)) }
func Main(run func() int, c *Collector, source string, values []string, out io.Writer) int {
	code := run()
	findings := Scan(source, c.Text(), values)
	for _, f := range findings {
		fmt.Fprintf(out, "SECRET in the logs of %s, line %d: %s (the value is not shown)\n", f.Source, f.Line, f.Rule)
	}
	if code == 0 && len(findings) > 0 {
		return 1
	}
	return code
}
