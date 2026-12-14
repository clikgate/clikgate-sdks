package engine

// Port of signing/src/rules-file.ts (redact, redactKeys): taking anything that could be a key out of a message
// before it is raised or logged (SPEC 9, "No key in an error").

import (
	"regexp"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

var (
	// A secret key or a request key, whole or in part: the prefix and the run of A-Z a-z 0-9 _ after it.
	keyPrefixed = regexp.MustCompile(`cg(sk|rk)_[A-Za-z0-9_]*`)
	// The body of a key that was parted from its prefix: 40 or more of the characters a key is written in.
	keyBody = regexp.MustCompile(`[a-z2-7]{40,}`)
	// Any unbroken run of more than 60 characters (code points: Go's regexp works on UTF-8 runes). A run ends at
	// a space, a tab, a line break or a quote mark.
	longRun = regexp.MustCompile("[^ \t\r\n\"'`]{61,}")
)

// Redact takes anything that could be a key out of a message: a secret key or a request key, whole or in part;
// the body of a key that was parted from its prefix (a run of 40 or more of `a` to `z` and `2` to `7`, cut to its
// first 4 characters and `…`); and any unbroken run of more than 60 characters (cut to its first 12 characters
// and `…`). Every configuration error goes through this, so a key put into the wrong setting or variable is never
// repeated in an error, a log line or a crash report.
//
// TypeScript: redact.
//
//	Redact("bad key cgsk_live_abc…") // "bad key cgsk_…"
func Redact(message string) string {
	out := RedactKeys(message)
	out = keyBody.ReplaceAllStringFunc(out, func(run string) string { return run[:4] + "…" })
	return longRun.ReplaceAllStringFunc(out, func(run string) string { return sigcore.FirstCodePoints(run, 12) + "…" })
}

// RedactKeys is the first step of Redact only: every `cgsk_` or `cgrk_` with the run of A-Z a-z 0-9 _ after it
// becomes that prefix and `…`. It is for a text known not to be a key, such as the path of a settings file that
// was read: a path is not a secret, and is shown whole however long it is.
//
// TypeScript: redactKeys.
//
//	RedactKeys("/etc/cgsk_abc/x.yaml") // "/etc/cgsk_…/x.yaml"
func RedactKeys(text string) string {
	return keyPrefixed.ReplaceAllString(text, "cg${1}_…")
}
