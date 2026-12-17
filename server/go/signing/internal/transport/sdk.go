package transport

// What the SDK hands the signer from the client (the part of server/node/src/signing/index.ts that connects the
// core to the client): the client's logger, with the start-up line on the logger that shows it by default; HTTP
// calls over the client's own *http.Client; and the start-up line once per process.

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net/http"
	"sort"
	"sync"

	"github.com/clikgate/clikgate-go/signing/internal/engine"
)

// slogLogger writes the signer's lines to the client's slog loggers: the start-up line (the only info line) to
// startup, which the SDK's default logger shows, and everything else to main.
type slogLogger struct {
	main    *slog.Logger
	startup *slog.Logger
}

// NewLogger makes the signer's logger from the client's two slog loggers (slog.Default() for a nil one).
//
//	logger := NewLogger(clientLogger, startupLogger)
func NewLogger(main, startup *slog.Logger) engine.Logger {
	if main == nil {
		main = slog.Default()
	}
	if startup == nil {
		startup = main
	}
	return &slogLogger{main: main, startup: startup}
}

func (l *slogLogger) write(to *slog.Logger, level slog.Level, message string, fields engine.Fields) {
	// A logger that panics must never break signing
	defer func() { _ = recover() }()
	keys := make([]string, 0, len(fields))
	for key := range fields {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	attrs := make([]slog.Attr, 0, len(keys))
	for _, key := range keys {
		attrs = append(attrs, slog.Any(key, fields[key]))
	}
	to.LogAttrs(context.Background(), level, message, attrs...)
}

func (l *slogLogger) Info(message string, fields engine.Fields) {
	l.write(l.startup, slog.LevelInfo, message, fields)
}
func (l *slogLogger) Warn(message string, fields engine.Fields) {
	l.write(l.main, slog.LevelWarn, message, fields)
}
func (l *slogLogger) Error(message string, fields engine.Fields) {
	l.write(l.main, slog.LevelError, message, fields)
}
func (l *slogLogger) Debug(message string, fields engine.Fields) {
	l.write(l.main, slog.LevelDebug, message, fields)
}

// clientFetcher makes the signer's HTTP calls (approval webhooks, chat messages, the review page's pictures) over
// the client's own *http.Client, so they go through the same proxy and transport. Redirects are never followed.
type clientFetcher struct {
	client *http.Client
}

// NewFetcher makes the signer's Fetcher over an *http.Client (a copy of it that never follows a redirect).
//
//	fetcher := NewFetcher(httpClient)
func NewFetcher(client *http.Client) engine.Fetcher {
	if client == nil {
		return engine.NewStandardFetcher()
	}
	copied := *client
	copied.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &clientFetcher{client: &copied}
}

// errTooLarge is the error for an answer over MaxBytes.
type errTooLarge struct{}

func (errTooLarge) Error() string { return "the answer is larger than allowed" }

func (f *clientFetcher) Fetch(ctx context.Context, request engine.FetchRequest) (engine.FetchResponse, error) {
	if request.Timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, request.Timeout)
		defer cancel()
	}
	var body io.Reader
	if request.Body != nil {
		body = bytes.NewReader(request.Body)
	}
	httpRequest, err := http.NewRequestWithContext(ctx, request.Method, request.URL, body)
	if err != nil {
		return engine.FetchResponse{}, err
	}
	for name, value := range request.Headers {
		httpRequest.Header.Set(name, value)
	}
	answer, err := f.client.Do(httpRequest)
	if err != nil {
		return engine.FetchResponse{}, err
	}
	defer answer.Body.Close()
	reader := io.Reader(answer.Body)
	if request.MaxBytes > 0 {
		// One byte more than allowed tells a long answer from one exactly as long as allowed
		reader = io.LimitReader(answer.Body, request.MaxBytes+1)
	}
	data, err := io.ReadAll(reader)
	if err != nil {
		return engine.FetchResponse{}, err
	}
	if request.MaxBytes > 0 && int64(len(data)) > request.MaxBytes {
		return engine.FetchResponse{}, errTooLarge{}
	}
	headers := map[string]string{}
	for name, values := range answer.Header {
		if len(values) > 0 {
			headers[name] = values[0]
		}
	}
	return engine.FetchResponse{Status: answer.StatusCode, Headers: headers, Body: data}, nil
}

// The start-up line is logged once per process, when the process first starts taking requests.
var announced struct {
	sync.Mutex
	done bool
}

// AnnounceOnce logs the signer's start-up line and its warnings, the first time it is called in this process.
//
//	AnnounceOnce(signer, "outgoing connection")
func AnnounceOnce(signer *engine.Signer, transport string) {
	announced.Lock()
	first := !announced.done
	announced.done = true
	announced.Unlock()
	if first {
		signer.Announce(transport)
	}
}

// ResetAnnounced lets the next signer of this process log the start-up line again. Tests only.
//
//	ResetAnnounced()
func ResetAnnounced() {
	announced.Lock()
	announced.done = false
	announced.Unlock()
}
