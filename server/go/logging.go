package clikgate

import (
	"context"
	"log/slog"
	"sync"
)

// Warning codes the SDK logs at warn level, each with the attribute "code" (SPEC section 15).
const (
	WarnInexactNumber               = "inexact_number"
	WarnUnknownGoal                 = "unknown_goal"
	WarnValueNotAllowed             = "value_not_allowed"
	WarnValueRequired               = "value_required"
	WarnConfigUnavailable           = "config_unavailable"
	WarnSDKBelowMinimumVersion      = "sdk_below_minimum_version"
	WarnQueueFullDropped            = "queue_full_dropped"
	WarnUnrecognisedPaymentResponse = "unrecognised_payment_response"
	WarnLeaseStopTimeout            = "lease_stop_timeout"
)

// minLevelHandler passes on records at or above a level. The SDK wraps slog.Default() with it when no logger is
// given, so by default only warnings and errors are shown.
type minLevelHandler struct {
	min   slog.Level
	inner slog.Handler
}

func (h minLevelHandler) Enabled(ctx context.Context, l slog.Level) bool {
	return l >= h.min && h.inner.Enabled(ctx, l)
}
func (h minLevelHandler) Handle(ctx context.Context, r slog.Record) error {
	return h.inner.Handle(ctx, r)
}
func (h minLevelHandler) WithAttrs(a []slog.Attr) slog.Handler {
	return minLevelHandler{min: h.min, inner: h.inner.WithAttrs(a)}
}
func (h minLevelHandler) WithGroup(n string) slog.Handler {
	return minLevelHandler{min: h.min, inner: h.inner.WithGroup(n)}
}

// logger is what the SDK writes through. Every line is plain words plus a few safe attributes (a code, a request
// ID); it never carries an API key, a secret, a body, a value, metadata, a customer ID or a click ID.
type logger struct {
	// l is the logger for every line.
	l *slog.Logger
	// startup is the logger for the one signing start-up line, which the default logger shows even though it
	// otherwise shows warnings and above only.
	startup *slog.Logger

	mu     sync.Mutex
	warned map[string]bool
}

// newLogger uses the caller's logger as it is (its handler decides the levels), or slog.Default() with warnings
// and above.
func newLogger(given *slog.Logger) *logger {
	if given != nil {
		return &logger{l: given, startup: given, warned: map[string]bool{}}
	}
	def := slog.Default()
	return &logger{l: slog.New(minLevelHandler{min: slog.LevelWarn, inner: def.Handler()}), startup: def, warned: map[string]bool{}}
}

// safely runs a log call; a logger that panics must never break the caller.
func safely(f func()) {
	defer func() { _ = recover() }()
	f()
}

// Warn logs a warning with its stable code.
func (lg *logger) Warn(code, message string, attrs ...any) {
	safely(func() { lg.l.Warn(message, append([]any{slog.String("code", code)}, attrs...)...) })
}

// WarnOnce logs a warning at most once per client for (code, key).
func (lg *logger) WarnOnce(code, key, message string) {
	lg.mu.Lock()
	k := code + ":" + key
	seen := lg.warned[k]
	lg.warned[k] = true
	lg.mu.Unlock()
	if !seen {
		lg.Warn(code, message)
	}
}

// Error logs an error line.
func (lg *logger) Error(message string, attrs ...any) {
	safely(func() { lg.l.Error(message, attrs...) })
}

// Info logs an info line (shown only when the caller's logger shows info).
func (lg *logger) Info(message string, attrs ...any) {
	safely(func() { lg.l.Info(message, attrs...) })
}

// Debug logs a debug line (shown only when the caller's logger shows debug).
func (lg *logger) Debug(message string, attrs ...any) {
	safely(func() { lg.l.Debug(message, attrs...) })
}

// Slog is the client's logger as an *slog.Logger, at the client's level (warnings and up by default), for the
// packages the client hands it to (signing, the leased-request loop).
func (lg *logger) Slog() *slog.Logger { return lg.l }

// StartupSlog is the logger for the signing start-up line.
func (lg *logger) StartupSlog() *slog.Logger { return lg.startup }
