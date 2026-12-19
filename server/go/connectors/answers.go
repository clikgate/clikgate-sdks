package connectors

// What a provider's answer means (SPEC 41.3). "retry" is for one thing: it is certain that nothing was sent.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strconv"
	"time"

	"github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/internal/seam"
)

// result is what became of one call, and what this server's log says about it: a status and a code, never a text.
type result struct {
	outcome clikgate.SendOutcome
	note    string
	// gone: the device's token is dead.
	gone bool
	// last: no other device is tried after this.
	last bool
}

var codeShape = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,60}$`)

// noted is an outcome with its note. code is a JSON text or number; anything else is left out.
func noted(outcome clikgate.SendOutcome, status string, code any) result {
	if shown := codeText(code); codeShape.MatchString(shown) {
		status += " " + shown
	}
	return result{outcome: outcome, note: status}
}

func codeText(code any) string {
	switch v := code.(type) {
	case string:
		return v
	case json.Number:
		return string(v)
	}
	return ""
}

// tell gives the outcome back, and its note to the log of the client that asked.
func (r result) tell(ctx context.Context, connector string) (clikgate.SendOutcome, error) {
	if r.outcome.Status != clikgate.OutcomeStatusAccepted {
		seam.Note(ctx, r.outcome, connector+": "+r.note)
	}
	return r.outcome, nil
}

var (
	accepted      = clikgate.OutcomeAccepted()
	noContact     = clikgate.OutcomeSkipped(clikgate.OutcomeNoContact)
	internalError = clikgate.OutcomeFailed(clikgate.OutcomeInternal)
	notConfigured = clikgate.OutcomeFailed(clikgate.OutcomeNotConfigured)
	rejected      = clikgate.OutcomeFailed(clikgate.OutcomeProviderRejected)
	unavailable   = clikgate.OutcomeRetry(clikgate.OutcomeProviderUnavailable, 0)
)

func limited(after time.Duration) clikgate.SendOutcome {
	return clikgate.OutcomeRetry(clikgate.OutcomeRateLimited, after)
}

func (a *answer) code() string { return strconv.Itoa(a.status) }

func (a *answer) taken() bool { return a.status >= 200 && a.status < 300 }

var secondsShape = regexp.MustCompile(`^[0-9]{1,9}$`)

// retryAfter is Retry-After when it is a whole number of seconds, else 0.
func (a *answer) retryAfter() time.Duration {
	value := a.header.Get("Retry-After")
	if !secondsShape.MatchString(value) {
		return 0
	}
	seconds, _ := strconv.Atoi(value)
	// "At once" is a time too: the shortest there is
	return max(time.Duration(seconds)*time.Second, 1)
}

// json is the body as JSON, its numbers as json.Number; nil when it isn't.
func (a *answer) json() any {
	decoder := json.NewDecoder(bytes.NewReader(a.body))
	decoder.UseNumber()
	var value any
	if decoder.Decode(&value) != nil {
		return nil
	}
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		return nil
	}
	return value
}

// at is value[a][b]… where each step (a name or a place) is there, else nil.
func at(value any, path ...any) any {
	for _, step := range path {
		switch key := step.(type) {
		case string:
			object, _ := value.(map[string]any)
			value = object[key]
		case int:
			list, _ := value.([]any)
			if key >= len(list) {
				return nil
			}
			value = list[key]
		}
	}
	return value
}

// number is a JSON number that is whole.
func number(value any) (int, bool) {
	given, ok := value.(json.Number)
	if !ok {
		return 0, false
	}
	found, err := strconv.Atoi(string(given))
	return found, err == nil
}

// byStatus is the table for an answer that no rule of the provider's own applies to.
func byStatus(a *answer, code any) result {
	switch {
	case a.taken():
		return noted(accepted, a.code(), nil)
	case a.status == 429:
		return noted(limited(a.retryAfter()), a.code(), code)
	case a.status >= 300 && a.status < 400, a.status >= 401 && a.status <= 404:
		return noted(notConfigured, a.code(), code)
	case a.status >= 400 && a.status < 500 && a.status != 408:
		return noted(rejected, a.code(), code)
	}
	return noted(internalError, a.code(), code)
}

// unreadable: there was a 2xx, and whether the message was taken can't be read from it.
func unreadable() result { return noted(internalError, "unreadable", nil) }

// call makes one call that can send: once, never again.
func call(ctx context.Context, post postFunc, request *ask, read func(*answer) result) result {
	got, failure := post(ctx, request)
	switch failure {
	case "":
		return read(got)
	case notConnected:
		return noted(unavailable, string(failure), nil)
	}
	return noted(internalError, string(failure), nil)
}
