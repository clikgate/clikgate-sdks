package engine

// Port of signing/src/engine.ts (SigningLogger and the default logger): where a signer writes its start-up line,
// its warnings and its debug lines. Fields carry a "code" for each line; never a key, a secret or message text.

import (
	"context"
	"log/slog"
	"sort"
)

// Fields are the structured parts of a log line: always a "code", sometimes a request ID or a decision record.
type Fields map[string]any

// Logger is where a signer writes. Every method must be safe to call from several goroutines.
type Logger interface {
	Info(message string, fields Fields)
	Warn(message string, fields Fields)
	Error(message string, fields Fields)
	Debug(message string, fields Fields)
}

// slogLogger writes to a log/slog logger. Debug lines are passed at debug level, which slog's default handler
// drops: as in the reference, the default logger shows no debug line.
type slogLogger struct {
	logger *slog.Logger
}

// NewSlogLogger makes a Logger that writes to a log/slog logger (slog.Default() when nil).
//
//	logger := NewSlogLogger(nil)
func NewSlogLogger(logger *slog.Logger) Logger {
	if logger == nil {
		logger = slog.Default()
	}
	return &slogLogger{logger: logger}
}

func (l *slogLogger) log(level slog.Level, message string, fields Fields) {
	keys := make([]string, 0, len(fields))
	for key := range fields {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	attrs := make([]slog.Attr, 0, len(keys))
	for _, key := range keys {
		attrs = append(attrs, slog.Any(key, fields[key]))
	}
	l.logger.LogAttrs(context.Background(), level, message, attrs...)
}

func (l *slogLogger) Info(message string, fields Fields)  { l.log(slog.LevelInfo, message, fields) }
func (l *slogLogger) Warn(message string, fields Fields)  { l.log(slog.LevelWarn, message, fields) }
func (l *slogLogger) Error(message string, fields Fields) { l.log(slog.LevelError, message, fields) }
func (l *slogLogger) Debug(message string, fields Fields) { l.log(slog.LevelDebug, message, fields) }
