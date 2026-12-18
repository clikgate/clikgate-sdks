package transport

// Port of signing/src/api.ts: the calls the signer makes to Clikgate (SPEC 14, "The outgoing connection"). They go
// out through the SDK's own request function (api.Requester), so there is one HTTP stack: the client's API key,
// base URL, proxy and User-Agent. Every call has a deadline for the whole call and a bound on its answer, and is
// never retried here (the loop decides when to ask again). Nothing is ever opened for Clikgate to call in.

import (
	"bytes"
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"time"

	"github.com/clikgate/clikgate-go/api"
	"github.com/clikgate/clikgate-go/internal/lease"
	"github.com/clikgate/clikgate-go/signing/internal/engine"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// The bounds of SPEC 14.
const (
	// DefaultMaxResponseBytes is the most bytes any answer may hold, unless a call says otherwise.
	DefaultMaxResponseBytes = 1_048_576
	// MaxLeasedRequestBytes is the largest signing request: the same limit the signing route has.
	MaxLeasedRequestBytes = 4_194_304
	// callTimeout is the deadline of every call but the lease call.
	callTimeout = 10 * time.Second
)

// LeaseKey is one key in a lease call: its key ID and role.
type LeaseKey struct {
	KID  string `json:"kid"`
	Role string `json:"role"`
}

// LeaseBody is what a lease call sends (SPEC 14).
type LeaseBody struct {
	Protocol    int               `json:"protocol"`
	WorkerID    string            `json:"worker_id"`
	WaitSeconds int               `json:"wait_seconds"`
	MaxRequests int               `json:"max_requests"`
	Modes       []sigcore.Mode    `json:"modes"`
	Keys        []LeaseKey        `json:"keys"`
	Signer      engine.SignerInfo `json:"signer"`
}

// LeasedRequest is one request Clikgate lent this process.
type LeasedRequest struct {
	LeaseID string
	// LeaseSeconds is how long the lease lasts; 0 when Clikgate didn't say.
	LeaseSeconds float64
	// Request is the signing request as Clikgate sent it, read by sigcore.ParseJSON; nil when it sent none
	// (HasRequest is then false).
	Request    any
	HasRequest bool
}

// LeaseAnswer is what a lease call brought back.
type LeaseAnswer struct {
	Requests      []LeasedRequest
	RevokedKeyIDs []string
}

// ResultAnswer is what Clikgate said about a result: taken, or why not.
type ResultAnswer string

// The answers to a result (transport.json, result_answers).
const (
	ResultAccepted          ResultAnswer = "accepted"
	ResultLeaseExpired      ResultAnswer = "lease_expired"
	ResultAlreadyCompleted  ResultAnswer = "already_completed"
	ResultSignatureRejected ResultAnswer = "signature_rejected"
	ResultKeyRevoked        ResultAnswer = "key_revoked"
)

// Notice is a revocation notice as it is sent to Clikgate.
type Notice struct {
	Signed     string              `json:"signed"`
	Signatures []sigcore.Signature `json:"signatures"`
}

// API is the signing calls of Clikgate's API. NewAPI makes the real one; tests stand in for it.
type API interface {
	// Mode is live or test: what the API key covers.
	Mode() sigcore.Mode
	// Lease asks for requests. An answer that isn't 2xx, or can't be read, is a *lease.StatusError.
	Lease(ctx context.Context, body LeaseBody) (*LeaseAnswer, error)
	// Result sends the answer to a leased request.
	Result(ctx context.Context, requestID string, leaseID string, response *engine.Response) (ResultAnswer, error)
	// GetRequest reads one request, for the review page; the value is as sigcore.ParseJSON reads it.
	GetRequest(ctx context.Context, requestID string) (any, error)
	// SubmitApproval hands in a decision token from the review page.
	SubmitApproval(ctx context.Context, requestID string, token string) error
	// SubmitRevocation sends a revocation notice.
	SubmitRevocation(ctx context.Context, notice Notice) error
}

// requesterAPI is the API over the SDK's request function.
type requesterAPI struct {
	requester api.Requester
	mode      sigcore.Mode
}

// NewAPI makes the API over the SDK's request function. mode is the API key's mode ("live" or "test").
//
//	signingAPI := NewAPI(client.requester, sigcore.ModeLive)
func NewAPI(requester api.Requester, mode sigcore.Mode) API {
	return &requesterAPI{requester: requester, mode: mode}
}

func (a *requesterAPI) Mode() sigcore.Mode { return a.mode }

// call sends one call: never retried, one deadline for the whole call, a bound on the answer. With anyStatus
// every answer comes back whatever its status; without it, an answer that isn't 2xx is the SDK's typed error.
//
// No call sends an Idempotency-Key: none is retried, and the signing routes must not store answers (a lease
// answer holds message documents). The other SDKs send none either.
func (a *requesterAPI) call(ctx context.Context, method, path string, body any, timeout time.Duration, maxBytes int64, anyStatus bool) (*api.Result, error) {
	return a.send(ctx, method, path, body, timeout, maxBytes, anyStatus, false)
}

// send is call, with longPoll for the lease call: it waits longer than the Timeout an application's own
// *http.Client may have, so it is sent without that Timeout and bounded by timeout instead.
func (a *requesterAPI) send(ctx context.Context, method, path string, body any, timeout time.Duration, maxBytes int64, anyStatus, longPoll bool) (*api.Result, error) {
	noRetries := 0
	call := &api.Call{Method: method, Path: path, Timeout: timeout, MaxRetries: &noRetries, MaxResponseBytes: maxBytes, AnyStatus: anyStatus, NoIdempotencyKey: true, LongPoll: longPoll}
	if body != nil {
		data, err := marshalJSON(body)
		if err != nil {
			return nil, err
		}
		call.Body = json.RawMessage(data)
	}
	return a.requester.Do(ctx, call)
}

// errorCode is the error code of an answer (`{"error": {"code": …}}`), else `http_<status>`.
func errorCode(body []byte, status int) string {
	var answer struct {
		Error struct {
			Code any `json:"code"`
		} `json:"error"`
	}
	if json.Unmarshal(body, &answer) == nil {
		if code, ok := answer.Error.Code.(string); ok {
			return code
		}
	}
	return "http_" + strconv.Itoa(status)
}

// marshalJSON writes a value as JSON the way JSON.stringify does for these values: without escaping <, > and &.
func marshalJSON(value any) ([]byte, error) {
	var out bytes.Buffer
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(out.Bytes(), []byte("\n")), nil
}

// pathSegment percent-encodes a path parameter as encodeURIComponent does: every byte but A-Z, a-z, 0-9 and
// - _ . ! ~ * ' ( ) is written as %XX.
func pathSegment(text string) string {
	const hex = "0123456789ABCDEF"
	var out strings.Builder
	for i := 0; i < len(text); i++ {
		c := text[i]
		if c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || strings.IndexByte("-_.!~*'()", c) >= 0 {
			out.WriteByte(c)
			continue
		}
		out.WriteByte('%')
		out.WriteByte(hex[c>>4])
		out.WriteByte(hex[c&15])
	}
	return out.String()
}

func success(status int) bool { return status >= 200 && status < 300 }

func (a *requesterAPI) Lease(ctx context.Context, body LeaseBody) (*LeaseAnswer, error) {
	// The call may wait as long as it asked to, and a little more for the network. Its answer holds at most the
	// requests that were asked for, each at most as large as a request may be
	timeout := time.Duration(body.WaitSeconds+10) * time.Second
	limit := int64(MaxLeasedRequestBytes)*int64(body.MaxRequests) + 65_536
	result, err := a.send(ctx, "POST", "/v1/signing/requests/lease", body, timeout, limit, true, true)
	if err != nil {
		return nil, err
	}
	if !success(result.Status) {
		return nil, &lease.StatusError{Status: result.Status, Code: errorCode(result.Body, result.Status)}
	}
	// An answer nobody can read is a failed poll, not an empty one: the loop waits longer before it asks again
	read, ok := ReadLeaseAnswer(result.Body, body.MaxRequests)
	if !ok {
		return nil, &lease.StatusError{Status: result.Status, Code: "invalid_response"}
	}
	return read, nil
}

// resultProblems are the answers to a result that aren't failures of the call.
var resultProblems = []ResultAnswer{ResultLeaseExpired, ResultAlreadyCompleted, ResultSignatureRejected, ResultKeyRevoked}

func (a *requesterAPI) Result(ctx context.Context, requestID string, leaseID string, response *engine.Response) (ResultAnswer, error) {
	body := map[string]any{"lease_id": leaseID, "response": response}
	result, err := a.call(ctx, "POST", "/v1/signing/requests/"+pathSegment(requestID)+"/result", body, callTimeout, DefaultMaxResponseBytes, true)
	if err != nil {
		return "", err
	}
	if success(result.Status) {
		return ResultAccepted, nil
	}
	code := errorCode(result.Body, result.Status)
	for _, problem := range resultProblems {
		if string(problem) == code {
			return problem, nil
		}
	}
	return "", &lease.StatusError{Status: result.Status, Code: code}
}

func (a *requesterAPI) GetRequest(ctx context.Context, requestID string) (any, error) {
	result, err := a.call(ctx, "GET", "/v1/signing/requests/"+pathSegment(requestID), nil, callTimeout, MaxLeasedRequestBytes+65_536, true)
	if err != nil {
		return nil, err
	}
	if !success(result.Status) {
		return nil, &lease.StatusError{Status: result.Status, Code: errorCode(result.Body, result.Status)}
	}
	// A body that isn't JSON is no request: the review page then says it can't be read
	value, err := sigcore.ParseJSON(result.Body)
	if err != nil {
		return nil, nil
	}
	return value, nil
}

func (a *requesterAPI) SubmitApproval(ctx context.Context, requestID string, token string) error {
	_, err := a.call(ctx, "POST", "/v1/signing/requests/"+pathSegment(requestID)+"/approval", map[string]string{"token": token}, callTimeout, DefaultMaxResponseBytes, false)
	return err
}

func (a *requesterAPI) SubmitRevocation(ctx context.Context, notice Notice) error {
	_, err := a.call(ctx, "POST", "/v1/signing/revocations", notice, callTimeout, DefaultMaxResponseBytes, false)
	return err
}

// ReadLeaseAnswer reads the body of a 2xx lease answer (SPEC 14, "Reading a lease answer"). false when it isn't a
// JSON object that every JSON reader accepts (not JSON, not an object, a byte order mark, NaN, an escape for half
// of a pair anywhere in it): the poll then counts as failed. Requests are the entries that are objects with a text
// lease_id, at most maxRequests of them; revoked key IDs are the texts. Anything else in either list is passed
// over, and a missing list is an empty one.
//
// TypeScript: readLeaseAnswer (null there is false here).
//
//	answer, ok := ReadLeaseAnswer([]byte(`{"requests":[],"revoked_key_ids":[]}`), 4)
func ReadLeaseAnswer(body []byte, maxRequests int) (*LeaseAnswer, bool) {
	value, err := sigcore.ParseJSON(body)
	if err != nil {
		return nil, false
	}
	object, ok := value.(map[string]any)
	if !ok || !engine.IsUnicodeJSON(object) {
		return nil, false
	}
	answer := &LeaseAnswer{Requests: []LeasedRequest{}, RevokedKeyIDs: []string{}}
	list, _ := object["requests"].([]any)
	for _, item := range list {
		if len(answer.Requests) == maxRequests {
			break
		}
		entry, ok := item.(map[string]any)
		if !ok {
			continue
		}
		leaseID, ok := entry["lease_id"].(string)
		if !ok {
			continue
		}
		seconds, _ := entry["lease_seconds"].(float64)
		request, has := entry["request"]
		answer.Requests = append(answer.Requests, LeasedRequest{LeaseID: leaseID, LeaseSeconds: seconds, Request: request, HasRequest: has})
	}
	revoked, _ := object["revoked_key_ids"].([]any)
	for _, item := range revoked {
		if id, ok := item.(string); ok {
			answer.RevokedKeyIDs = append(answer.RevokedKeyIDs, id)
		}
	}
	return answer, true
}
