package connectors

// The connection to Apple: HTTP/2, one that is kept, as Apple asks. After five minutes without use a new one is made, so
// that a message isn't written to a connection that is long gone.

import (
	"context"
	"crypto/tls"
	"net"
	"net/http"
	"sync"
	"time"
)

const keptFor = 5 * time.Minute

// keptConnection makes calls on one HTTP/2 connection.
type keptConnection struct {
	// trust is for a test's own server; nil: the system's certificates.
	trust *tls.Config
	idle  time.Duration

	mu        sync.Mutex
	transport *http.Transport
}

func (k *keptConnection) current() *http.Transport {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.transport == nil {
		k.transport = &http.Transport{
			DialContext:            (&net.Dialer{Timeout: maxTimeout, KeepAlive: 30 * time.Second}).DialContext,
			TLSHandshakeTimeout:    maxTimeout,
			TLSClientConfig:        k.trust.Clone(),
			ForceAttemptHTTP2:      true,
			IdleConnTimeout:        k.idle,
			DisableCompression:     true,
			MaxResponseHeaderBytes: 65_536,
		}
	}
	return k.transport
}

// drop has the next call make a new connection. Calls on this one go on.
func (k *keptConnection) drop(transport *http.Transport) {
	k.mu.Lock()
	if k.transport == transport {
		k.transport = nil
	}
	k.mu.Unlock()
	transport.CloseIdleConnections()
}

func (k *keptConnection) post(ctx context.Context, request *ask) (*answer, failure) {
	transport := k.current()
	got, why := exchange(ctx, transport, request)
	if why == lost || why == timedOut {
		k.drop(transport)
	}
	return got, why
}
