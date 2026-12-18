// Package api is the generated API layer of the Clikgate Go SDK: one method for every operation an API key may
// call, made from Clikgate's public OpenAPI document. It is the "advanced" part of the SDK. The hand-written
// methods on clikgate.Client (goals, links, referrals, customers, …) are what the docs teach.
//
// You don't build this package's client yourself: every clikgate.Client has one, as client.API. Every call it
// makes goes through the same request function as the hand-written methods, so the User-Agent, retries,
// idempotency keys, typed errors and logging are the same (there is one HTTP stack).
//
// This file declares what one call looks like (Call) and what sends it (Requester). The clikgate package
// implements Requester; the generated files only describe calls.
package api

import (
	"context"
	"net/http"
	"time"
)

// Call is one API call as a method describes it, before it is sent.
type Call struct {
	// Method is the HTTP method: GET, POST, PATCH, PUT or DELETE.
	Method string
	// Path is the path below the base URL, starting with "/v1/". Path parameters are already percent-encoded.
	Path string
	// RawQuery is the encoded query string without the leading "?", or "".
	RawQuery string
	// Body is the JSON body, or nil for none. It is encoded with encoding/json; a json.RawMessage is sent as is.
	Body any
	// IdempotencyKey overrides the random Idempotency-Key of a POST or PATCH. "" means a new random key.
	IdempotencyKey string
	// NoIdempotencyKey, when true, sends no Idempotency-Key at all. The signing connection's calls are never
	// retried and their routes must not store answers, so they send none, as in the other SDKs.
	NoIdempotencyKey bool
	// LongPoll, when true, marks a call that may wait longer than the Timeout of an *http.Client given with
	// WithHTTPClient (the signing connection's long poll waits 25 seconds). It is sent without that client
	// Timeout and bounded by its own Timeout below instead.
	LongPoll bool
	// Timeout overrides the client's per-attempt timeout. 0 means the client's.
	Timeout time.Duration
	// MaxRetries overrides the client's retry count. nil means the client's.
	MaxRetries *int
	// MaxResponseBytes, when above 0, ends the call as soon as the answer is larger than this.
	MaxResponseBytes int64
	// AnyStatus, when true, returns every answer the server gave, whatever its status, instead of turning
	// statuses other than 2xx into errors. Retries still apply to network failures. Used by the signing
	// connection, which reads the statuses itself.
	AnyStatus bool
}

// Result is the answer to a call.
type Result struct {
	// Status is the HTTP status code.
	Status int
	// Header holds the response headers.
	Header http.Header
	// Body is the response body; empty for an empty answer.
	Body []byte
}

// Requester sends a Call: the clikgate package's request function implements it. Errors are the clikgate
// package's typed errors (use errors.As with *clikgate.Error).
type Requester interface {
	Do(ctx context.Context, call *Call) (*Result, error)
}

// RequestOption changes one call: its idempotency key, timeout or retries.
type RequestOption func(*Call)

// WithIdempotencyKey sets the Idempotency-Key of a POST or PATCH, instead of a new random one.
func WithIdempotencyKey(key string) RequestOption {
	return func(c *Call) { c.IdempotencyKey = key }
}

// WithRequestTimeout sets the per-attempt timeout of this call.
func WithRequestTimeout(d time.Duration) RequestOption {
	return func(c *Call) { c.Timeout = d }
}

// WithRequestMaxRetries sets how many times this call is retried (0 to 10).
func WithRequestMaxRetries(n int) RequestOption {
	return func(c *Call) { c.MaxRetries = &n }
}

// Apply runs the options on a call. It is used by the generated methods and the clikgate package.
func Apply(c *Call, opts []RequestOption) {
	for _, o := range opts {
		if o != nil {
			o(c)
		}
	}
}
