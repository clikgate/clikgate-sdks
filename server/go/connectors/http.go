package connectors

// One call to a provider, on a connection of its own: a kept one may be closed by the other side just as a message is
// written to it, and then nobody can tell whether it was sent.

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"strings"
	"sync/atomic"
	"time"
)

// maxAnswer is the most of an answer that is read, in bytes.
const maxAnswer = 1_048_576

// ask is a POST to a provider.
type ask struct {
	url     string
	header  map[string]string
	body    string
	timeout time.Duration
}

type answer struct {
	status int
	header http.Header
	body   []byte
}

// failure is why there is no answer; "" when there is one. It never holds a cause: that can name a host or a token.
type failure string

const (
	// notConnected: nothing can have been sent.
	notConnected failure = "not_connected"
	// lost and timedOut: the connection was made, so the provider may have the message.
	lost     failure = "lost"
	timedOut failure = "timeout"
)

// postFunc makes one call. The tests have their own: nothing is ever sent there.
type postFunc func(ctx context.Context, request *ask) (*answer, failure)

// seams are what a connector needs from the world around it.
type seams struct {
	post postFunc
	now  func() time.Time
}

func live() seams {
	return seams{post: func(ctx context.Context, request *ask) (*answer, failure) { return exchange(ctx, oneCall, request) }, now: time.Now}
}

// oneCall gives each request a connection of its own, HTTP/1.1 and closed after the answer.
var oneCall = &http.Transport{
	Proxy:                  http.ProxyFromEnvironment,
	DialContext:            (&net.Dialer{Timeout: maxTimeout}).DialContext,
	TLSHandshakeTimeout:    maxTimeout,
	TLSNextProto:           map[string]func(string, *tls.Conn) http.RoundTripper{},
	DisableKeepAlives:      true,
	DisableCompression:     true,
	MaxResponseHeaderBytes: 65_536,
}

// exchange makes the call, once. It speaks to the transport itself: an http.Client would follow redirects.
func exchange(ctx context.Context, transport http.RoundTripper, request *ask) (*answer, failure) {
	ctx, cancel := context.WithTimeout(ctx, request.timeout)
	defer cancel()
	var connected atomic.Bool
	failed := func() (*answer, failure) {
		switch {
		case !connected.Load():
			return nil, notConnected
		case ctx.Err() != nil:
			return nil, timedOut
		}
		return nil, lost
	}
	// The connection is there, TLS and a proxy's tunnel included, and nothing of the request is written yet
	ctx = httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{GotConn: func(httptrace.GotConnInfo) { connected.Store(true) }})
	made, err := http.NewRequestWithContext(ctx, http.MethodPost, request.url, strings.NewReader(request.body))
	if err != nil {
		return failed()
	}
	// net/http writes a request again by itself when a kept connection is lost and the body can be had again. This one
	// can't be: a call that may have been sent is never sent twice
	made.GetBody = nil
	for name, value := range request.header {
		made.Header.Set(name, value)
	}
	response, err := transport.RoundTrip(made)
	if err != nil {
		if neverWorkedOn(err) {
			return nil, notConnected
		}
		return failed()
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, maxAnswer+1))
	if err != nil || len(body) > maxAnswer {
		return failed()
	}
	return &answer{status: response.StatusCode, header: response.Header, body: body}, ""
}

// neverWorkedOn reports what HTTP/2 says about a stream the other side never looked at: refused, or above the last
// stream of a GOAWAY. net/http has no type for either, only these words; should they ever change, such a call counts as
// one that may have been sent.
func neverWorkedOn(err error) bool {
	var operation *net.OpError
	if errors.As(err, &operation) {
		return false
	}
	text := err.Error()
	if strings.HasPrefix(text, "http2: Transport received GOAWAY from server ErrCode:") {
		return true
	}
	return strings.HasPrefix(text, "http2: Transport: cannot retry err [") && (strings.Contains(text, "; REFUSED_STREAM") || strings.Contains(text, "graceful shutdown GOAWAY"))
}
