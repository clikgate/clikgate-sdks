package main

// run: the service itself. It makes a Go SDK client with signing on; the client connects out to Clikgate with the
// server API key (a long poll over HTTPS), and its signing code decides, signs and answers each request. While
// Clikgate can't be reached, the client keeps asking with growing waits and never stops: nothing is signed then, so
// Clikgate keeps new messages waiting, and messages already live keep their signatures. A port is opened only when
// CLIKGATE_SIGNING_LISTEN asks for one.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/signing"
)

// stopTimeout bounds how long stopping waits for a request in hand (an approval webhook) to finish.
const stopTimeout = 10 * time.Second

type listenFunc func(network, address string) (net.Listener, error)

func run(ctx context.Context, d deps) int {
	c, err := readConfig(d.env)
	if err != nil {
		fmt.Fprintln(d.stderr, err.Error())
		return exitError
	}
	logger := newLogger(d.stderr, c.logFormat)
	switch {
	case c.apiKeyUnreadable:
		logger.Error("Clikgate Signing Service: CLIKGATE_API_KEY is not a server API key. Use a cg_live_… or cg_test_… key from Developers › API keys & clients.")
		return exitError
	case c.apiMode == "":
		logger.Error("Clikgate Signing Service: CLIKGATE_API_KEY is not set. The service connects out to Clikgate with your server API key (cg_live_… or cg_test_…) from Developers › API keys & clients.")
		return exitError
	}
	c.warnIgnored(logger)
	c.warnListen(logger)
	polls := &pollRecorder{clock: d.clock}

	options := []clikgate.Option{
		clikgate.WithAPIKey(value(d.env, "CLIKGATE_API_KEY")),
		clikgate.WithLogger(logger),
		clikgate.WithSigning(signing.Options{Env: signingEnv(d.env), Approver: c.approver()}),
	}
	if c.baseURL != "" {
		options = append(options, clikgate.WithBaseURL(c.baseURL))
	}
	if d.clock != nil {
		options = append(options, clikgate.WithClock(d.clock))
	}
	options = append(options, clikgate.WithHTTPClient(polls.client(d.httpClient)))
	client, err := clikgate.New(options...)
	if err != nil {
		// The SDK's configuration errors never hold a key
		logger.Error("Clikgate Signing Service could not start: " + err.Error())
		return exitError
	}
	defer stop(client, logger)
	if !client.Signing.Enabled() {
		logger.Error("Clikgate Signing Service: no signing keys are set. Set CLIKGATE_SIGNING_KEY (and CLIKGATE_SIGNING_BACKUP_KEY, CLIKGATE_SIGNING_TEST_KEY), or list key vault references under \"keys\" in your rules file.")
		return exitError
	}

	var server *http.Server
	if c.listen != "" {
		listen := d.listen
		if listen == nil {
			listen = net.Listen
		}
		listener, err := listen("tcp", c.listen)
		if err != nil {
			logger.Error("Clikgate Signing Service: CLIKGATE_SIGNING_LISTEN could not be opened: " + err.Error())
			return exitError
		}
		server = &http.Server{Handler: localHandler(client, c, polls), ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 30 * time.Second}
		go func() { _ = server.Serve(listener) }()
		logger.Info("Clikgate Signing Service " + Version + " is running: outgoing connection to Clikgate, and /healthz, /readyz and the approval review page /approvals on " + listener.Addr().String())
	} else {
		logger.Info("Clikgate Signing Service " + Version + " is running: outgoing connection to Clikgate only, no port open")
	}
	if d.started != nil {
		d.started(client)
	}

	<-ctx.Done()
	logger.Info("Clikgate Signing Service is stopping")
	if server != nil {
		shutdown, cancel := context.WithTimeout(context.Background(), stopTimeout)
		_ = server.Shutdown(shutdown)
		cancel()
	}
	return exitOK
}

// stop closes the client: the outgoing connection ends, and a request in hand is answered first (at most
// stopTimeout).
func stop(client *clikgate.Client, logger *slog.Logger) {
	ctx, cancel := context.WithTimeout(context.Background(), stopTimeout)
	defer cancel()
	if err := client.Close(ctx); err != nil && !errors.Is(err, context.DeadlineExceeded) {
		logger.Warn("Clikgate Signing Service: stopping took too long")
	}
}

// readyWithin is how recent the last answered poll must be for /readyz: a poll waits up to about 30 seconds for
// work, so three of them.
const readyWithin = 90 * time.Second

// pollRecorder notes when Clikgate last answered a poll for signing work (any 2xx answer to the lease call), for
// /healthz and /readyz. It sees only the request's method, path and the answer's status code, never a body or a
// header.
type pollRecorder struct {
	clock clikgate.Clock
	next  http.RoundTripper
	last  atomic.Int64 // Unix nanoseconds; 0: never
}

// client is the HTTP client the SDK client uses: the caller's (tests), or one like the SDK's own (proxy settings
// from the environment), with the recorder in front of its transport.
func (p *pollRecorder) client(base *http.Client) *http.Client {
	var c http.Client
	if base != nil {
		c = *base
	}
	p.next = c.Transport
	if p.next == nil {
		p.next = http.DefaultTransport
	}
	c.Transport = p
	return &c
}

func (p *pollRecorder) RoundTrip(r *http.Request) (*http.Response, error) {
	response, err := p.next.RoundTrip(r)
	if err == nil && r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/v1/signing/requests/lease") && response.StatusCode >= 200 && response.StatusCode < 300 {
		p.last.Store(p.now().UnixNano())
	}
	return response, err
}

func (p *pollRecorder) now() time.Time {
	if p.clock != nil {
		return p.clock.Now()
	}
	return time.Now()
}

// status is what /healthz and /readyz say: the version, when Clikgate last answered a poll, and whether that was
// within readyWithin.
func (p *pollRecorder) status() (map[string]any, bool) {
	body := map[string]any{"status": "ok", "version": Version, "last_poll_at": nil, "connected": false}
	last := p.last.Load()
	if last == 0 {
		return body, false
	}
	at := time.Unix(0, last).UTC()
	connected := p.now().Sub(at) <= readyWithin
	body["last_poll_at"] = at.Format(time.RFC3339)
	body["connected"] = connected
	return body, connected
}

// localHandler answers on the optional local address: GET /healthz (the process is running: always 200), GET
// /readyz (Clikgate answered a poll in the last 90 seconds: 200, else 503), and the review page (/approvals) when
// approval links are set up in the rules file. It never answers signing requests: those arrive over the outgoing
// connection only.
func localHandler(client *clikgate.Client, c config, polls *pollRecorder) http.Handler {
	mux := http.NewServeMux()
	approvals := c.requireApprover(client.Signing.ApprovalsHandler())
	health := func(ready bool) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			if r.Method != http.MethodGet {
				w.Header().Set("Allow", "GET")
				w.WriteHeader(http.StatusMethodNotAllowed)
				_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "method_not_allowed", "message": "Use GET"}})
				return
			}
			body, connected := polls.status()
			if ready && !connected {
				body["status"] = "not_connected"
				w.WriteHeader(http.StatusServiceUnavailable)
			}
			_ = json.NewEncoder(w).Encode(body)
		}
	}
	mux.HandleFunc("/healthz", health(false))
	mux.HandleFunc("/readyz", health(true))
	mux.Handle("/approvals", approvals)
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNotFound)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "not_found", "message": "Not found"}})
	})
	return mux
}
