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
	if d.httpClient != nil {
		options = append(options, clikgate.WithHTTPClient(d.httpClient))
	}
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
		server = &http.Server{Handler: localHandler(client), ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 30 * time.Second}
		go func() { _ = server.Serve(listener) }()
		logger.Info("Clikgate Signing Service " + Version + " is running: outgoing connection to Clikgate, and /healthz on " + listener.Addr().String())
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

// localHandler answers on the optional local address: GET /healthz, and the review page (/approvals) when approval
// links are set up in the rules file. It never answers signing requests: those arrive over the outgoing
// connection only.
func localHandler(client *clikgate.Client) http.Handler {
	mux := http.NewServeMux()
	approvals := client.Signing.ApprovalsHandler()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "method_not_allowed", "message": "Use GET"}})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok", "version": Version})
	})
	mux.Handle("/approvals", approvals)
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNotFound)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "not_found", "message": "Not found"}})
	})
	return mux
}
