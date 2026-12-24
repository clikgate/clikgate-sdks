package clikgate

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/clikgate/clikgate-go/api"
)

// The retry rules (SPEC section 6).
const (
	backoffBase      = 500 * time.Millisecond
	backoffCap       = 20 * time.Second
	maxRetryAfter    = 60 * time.Second
	defaultTimeout   = 10 * time.Second
	defaultRetries   = 3
	defaultBaseURL   = "https://api.clikgate.com"
	errTooLargeCode  = "response_too_large"
	errNetworkCode   = "network_error"
	errTimeoutCode   = "timeout"
	errCancelledCode = "cancelled"
)

// isRetryableStatus is true for the statuses worth trying again: 429, 500, 502, 503 and 504. Nothing else.
func isRetryableStatus(status int) bool {
	switch status {
	case 429, 500, 502, 503, 504:
		return true
	}
	return false
}

// isRetryable is true when a whole background batch should be put back in the queue and tried again later.
func isRetryable(err error) bool {
	var e *Error
	if !errors.As(err, &e) {
		return false
	}
	switch e.Kind {
	case KindNetwork, KindTimeout, KindRateLimit:
		return e.Code != errCancelledCode
	case KindServer:
		return isRetryableStatus(e.HTTPStatus)
	}
	return false
}

// requester is the one HTTP pipeline every call goes through: the hand-written methods, the generated api
// package and the signing connection. It adds the headers, retries with backoff, and maps errors.
type requester struct {
	// apiKey returns the API key. A func, so no way of printing a requester (or a Client value) can show it
	apiKey     func() string
	baseURL    string
	timeout    time.Duration
	maxRetries int
	userAgent  string
	http       *http.Client
	// longPoll is http without its Timeout, for calls marked LongPoll; each attempt still has its own deadline
	longPoll *http.Client
	clock    Clock
	random   func() float64
}

// newIdempotencyKey is a random UUID version 4 from crypto/rand (never from the test seam).
func newIdempotencyKey() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		// crypto/rand doesn't fail on supported systems; a time-based fallback keeps the call going.
		binary := strconv.FormatInt(time.Now().UnixNano(), 16)
		copy(b[:], binary)
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	h := hex.EncodeToString(b[:])
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32]
}

// backoff is the wait before retry n (n = 0 for the first retry): full jitter, a random part of
// min(20 s, 500 ms × 2^n).
func (r *requester) backoff(n int) time.Duration {
	if n > 16 {
		n = 16
	}
	ceiling := math.Min(float64(backoffCap), float64(backoffBase)*math.Pow(2, float64(n)))
	ms := math.Floor(r.random() * ceiling / float64(time.Millisecond))
	return time.Duration(ms) * time.Millisecond
}

// Do sends a call: it implements api.Requester.
func (r *requester) Do(ctx context.Context, call *api.Call) (*api.Result, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := checkPath(call.Path); err != nil {
		return nil, err
	}
	if err := checkIdempotencyKey(call.IdempotencyKey); err != nil {
		return nil, err
	}
	target := r.baseURL + call.Path
	if call.RawQuery != "" {
		target += "?" + call.RawQuery
	}
	var body []byte
	if call.Body != nil {
		var err error
		switch b := call.Body.(type) {
		case json.RawMessage:
			body = b
		default:
			body, err = encodeJSON(call.Body)
		}
		if err != nil {
			return nil, localError("invalid_argument", "The request body can't be written as JSON.", "")
		}
	}
	header := http.Header{}
	header.Set("Authorization", "Bearer "+r.apiKey())
	header.Set("User-Agent", r.userAgent)
	header.Set("Accept", "application/json")
	if body != nil {
		header.Set("Content-Type", "application/json")
	}
	if (call.Method == http.MethodPost || call.Method == http.MethodPatch) && !call.NoIdempotencyKey {
		key := call.IdempotencyKey
		if key == "" {
			key = newIdempotencyKey()
		}
		header.Set("Idempotency-Key", key)
	}
	maxRetries := r.maxRetries
	if call.MaxRetries != nil {
		maxRetries = *call.MaxRetries
	}
	timeout := r.timeout
	if call.Timeout > 0 {
		timeout = call.Timeout
	}

	for attempt := 0; ; attempt++ {
		res, err := r.attempt(ctx, r.httpFor(call), call.Method, target, header, body, timeout, call.MaxResponseBytes)
		if err != nil {
			e := asError(err)
			if attempt >= maxRetries || ctx.Err() != nil || e.Code == errTooLargeCode {
				return nil, e
			}
			if serr := r.clock.Sleep(ctx, r.backoff(attempt)); serr != nil {
				return nil, contextError(serr)
			}
			continue
		}
		if call.AnyStatus || (res.Status >= 200 && res.Status < 300) {
			return res, nil
		}
		e := errorFromResponse(res.Status, res.Header, res.Body, r.clock.Now())
		if !isRetryableStatus(res.Status) {
			return nil, e
		}
		delay := r.backoff(attempt)
		if res.Status == 429 || res.Status == 503 {
			if wait, ok := retryAfter(res.Header, r.clock.Now()); ok {
				if wait > maxRetryAfter {
					return nil, e
				}
				delay = wait
			}
		}
		if attempt >= maxRetries {
			return nil, e
		}
		if serr := r.clock.Sleep(ctx, delay); serr != nil {
			return nil, contextError(serr)
		}
	}
}

// contextError is the error of a call whose context ended: the caller's deadline is a TimeoutError, a
// cancellation a NetworkError with code "cancelled". errors.Is(err, context.Canceled) still works.
func contextError(err error) *Error {
	if errors.Is(err, context.DeadlineExceeded) {
		return &Error{Kind: KindTimeout, Code: errTimeoutCode, Message: "The call's deadline passed.", cause: err}
	}
	return &Error{Kind: KindNetwork, Code: errCancelledCode, Message: "The call was cancelled.", cause: err}
}

// httpFor is the HTTP client of a call: the long-poll copy (no client Timeout) for a call marked LongPoll.
func (r *requester) httpFor(call *api.Call) *http.Client {
	if call.LongPoll && r.longPoll != nil {
		return r.longPoll
	}
	return r.http
}

// attempt sends one HTTP request with its own deadline.
func (r *requester) attempt(parent context.Context, client *http.Client, method, target string, header http.Header, body []byte, timeout time.Duration, maxBytes int64) (*api.Result, error) {
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, target, reader)
	if err != nil {
		return nil, &Error{Kind: KindNetwork, Code: errNetworkCode, Message: "The request couldn't be made."}
	}
	req.Header = header.Clone()
	resp, err := client.Do(req)
	if err != nil {
		return nil, transportError(parent, ctx, err, timeout)
	}
	defer resp.Body.Close()
	var data []byte
	if maxBytes > 0 {
		data, err = io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
		if err == nil && int64(len(data)) > maxBytes {
			return nil, &Error{Kind: KindNetwork, Code: errTooLargeCode, Message: "The answer was larger than this call accepts."}
		}
	} else {
		data, err = io.ReadAll(resp.Body)
	}
	if err != nil {
		return nil, transportError(parent, ctx, err, timeout)
	}
	return &api.Result{Status: resp.StatusCode, Header: resp.Header, Body: data}, nil
}

// transportError maps a failed attempt: the attempt's own deadline is a TimeoutError, the caller's context ending
// is a context error, anything else a NetworkError. The message never repeats the underlying error's text (which
// can hold a proxy's address or credentials).
func transportError(parent, attemptCtx context.Context, err error, timeout time.Duration) *Error {
	if parent.Err() != nil {
		return contextError(parent.Err())
	}
	if errors.Is(attemptCtx.Err(), context.DeadlineExceeded) {
		return &Error{Kind: KindTimeout, Code: errTimeoutCode, Message: "The request timed out after " + timeout.String() + "."}
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return &Error{Kind: KindTimeout, Code: errTimeoutCode, Message: "The request timed out after " + timeout.String() + "."}
	}
	why := "connection failed"
	var dnsErr *net.DNSError
	var opErr *net.OpError
	switch {
	case errors.As(err, &dnsErr):
		why = "the address couldn't be looked up"
	case strings.Contains(err.Error(), "tls:") || strings.Contains(err.Error(), "x509:"):
		why = "the secure connection failed"
	case errors.As(err, &opErr):
		why = "the connection was refused or reset"
	}
	return &Error{Kind: KindNetwork, Code: errNetworkCode, Message: "Could not reach the Clikgate API: " + why + "."}
}

// Paths and queries (SPEC section 4) --------------------------------------------------------------------------

// checkPath refuses a path with a "." or ".." segment before anything is sent: an HTTP client or a proxy would
// resolve it to another endpoint. Percent-encoding keeps a dot, so an ID that is only dots gets here unchanged.
func checkPath(path string) error {
	for _, segment := range strings.Split(path, "/") {
		if segment == "." || segment == ".." {
			return localError("invalid_argument", `A path ID can't be "." or "..".`, "")
		}
	}
	return nil
}

// checkIdempotencyKey refuses a key the caller gave that isn't 1 to 255 visible ASCII characters (SPEC section
// 7): no space, no line break, no other control character. An empty key means none was given.
func checkIdempotencyKey(key string) error {
	if key == "" {
		return nil
	}
	ok := len(key) <= 255
	for i := 0; ok && i < len(key); i++ {
		ok = key[i] >= 0x21 && key[i] <= 0x7E
	}
	if !ok {
		return localError("invalid_argument", "The idempotency key must be 1 to 255 visible ASCII characters, with no spaces or line breaks.", "idempotency_key")
	}
	return nil
}

// pathSegment percent-encodes one path parameter (RFC 3986 unreserved characters kept).
func pathSegment(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
		} else {
			b.WriteString("%" + strings.ToUpper(hex.EncodeToString([]byte{c})))
		}
	}
	return b.String()
}

// queryValue is one query parameter in order.
type queryValue struct {
	key, value string
}

// query builds a query string in the order the values were added.
type query []queryValue

// add appends a value: nil and empty pointers are skipped, booleans become true/false, times RFC 3339 UTC,
// lists repeat the key, and maps become key[sub]=value (SPEC section 21).
func (q *query) add(key string, v any) {
	switch x := v.(type) {
	case nil:
		return
	case string:
		*q = append(*q, queryValue{key, x})
	case *string:
		if x != nil {
			*q = append(*q, queryValue{key, *x})
		}
	case bool:
		*q = append(*q, queryValue{key, strconv.FormatBool(x)})
	case *bool:
		if x != nil {
			q.add(key, *x)
		}
	case int:
		*q = append(*q, queryValue{key, strconv.Itoa(x)})
	case *int:
		if x != nil {
			q.add(key, *x)
		}
	case int64:
		*q = append(*q, queryValue{key, strconv.FormatInt(x, 10)})
	case json.Number:
		*q = append(*q, queryValue{key, x.String()})
	case time.Time:
		*q = append(*q, queryValue{key, formatTime(x)})
	case DateTime:
		if x != "" {
			*q = append(*q, queryValue{key, string(x)})
		}
	case []string:
		for _, s := range x {
			q.add(key, s)
		}
	case []any:
		for _, s := range x {
			q.add(key, s)
		}
	case map[string]string:
		for _, k := range sortedKeys(x) {
			q.add(key+"["+k+"]", x[k])
		}
	case map[string]any:
		for _, k := range sortedKeys(x) {
			q.add(key+"["+k+"]", x[k])
		}
	case Params:
		q.add(key, map[string]any(x))
	default:
		*q = append(*q, queryValue{key, toText(x)})
	}
}

// encode writes the query as key=value&… with keys and values percent-encoded.
func (q query) encode() string {
	parts := make([]string, 0, len(q))
	for _, kv := range q {
		parts = append(parts, url.QueryEscape(kv.key)+"="+url.QueryEscape(kv.value))
	}
	return strings.ReplaceAll(strings.Join(parts, "&"), "+", "%20")
}

// sortedKeys is a map's keys in order, so queries come out the same every time.
func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// toText writes a scalar as text.
func toText(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	s := string(b)
	if unq, err := strconv.Unquote(s); err == nil {
		return unq
	}
	return s
}

// DateTime is a date and time as the API takes it: an RFC 3339 string. Make one from a time.Time with
// clikgate.Time(t), or write the text yourself ("2026-10-23T09:12:00Z"): text is sent unchanged. The empty string
// means "not given".
type DateTime string

// Time formats t for the API: RFC 3339 in UTC, with milliseconds only when they aren't zero
// (2026-10-23T09:12:00Z, 2026-10-23T09:12:00.250Z).
func Time(t time.Time) DateTime { return DateTime(formatTime(t)) }

// formatTime is RFC 3339 UTC with milliseconds only when they aren't zero; finer digits are dropped.
func formatTime(t time.Time) string {
	t = t.UTC().Truncate(time.Millisecond)
	if t.Nanosecond() == 0 {
		return t.Format("2006-01-02T15:04:05Z")
	}
	return t.Format("2006-01-02T15:04:05.000Z")
}
