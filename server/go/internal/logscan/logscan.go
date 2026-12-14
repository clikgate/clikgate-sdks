// Package logscan finds secrets and personal data in text the SDK or its tests wrote: log lines, error
// messages, the OnError reports and test output. The SDK must never write API keys, webhook secrets, signing or
// request keys, identity secrets or tokens, click IDs, hashed identifiers or customer IDs, so any of them in that
// text is a bug.
//
// A finding names the rule and where it is, never the value itself, so the report can't leak what it found.
package logscan

import (
	"regexp"
	"strings"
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
	// An API key: cg_live_… or cg_test_… followed by key characters.
	{"api_key", regexp.MustCompile(`cg_(?:live|test)_[A-Za-z0-9]{6,}`)},
	// A webhook signing secret.
	{"webhook_secret", regexp.MustCompile(`whsec_[A-Za-z0-9+/=_-]{6,}`)},
	// Message signing keys and request keys.
	{"signing_key", regexp.MustCompile(`cgsk_[A-Za-z0-9_-]{6,}`)},
	{"request_key", regexp.MustCompile(`cgrk_[A-Za-z0-9_-]{6,}`)},
	// An identity secret.
	{"identity_secret", regexp.MustCompile(`cgis_[A-Za-z0-9_-]{6,}`)},
	// A click ID: clk_ and a 26-character ULID.
	{"click_id", regexp.MustCompile(`clk_[0-9A-Za-z]{26}`)},
	// A hashed identifier (hashed email or phone): 64 hexadecimal characters on their own.
	{"hashed_identifier", regexp.MustCompile(`(?i)(?:^|[^0-9a-f])[0-9a-f]{64}(?:$|[^0-9a-f])`)},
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
