package main

// What the service reads from the environment. Secrets (the API key, signing keys, key vault credentials) are never
// copied into a value here: the API key is read where it is handed to the client, and the signing keys are read by
// the signing code itself, through signingEnv. Nothing here prints or logs a value of a variable; messages name
// variables only.

import (
	"errors"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
)

// The variables of the signing route. This service connects out and opens no signing route, so they are not used,
// and the signing code is not shown them: a request key that sits unused in the environment is a secret for
// nothing, and the start-up line must not claim a route that doesn't exist.
var routeOnly = []string{"CLIKGATE_SIGNING_REQUEST_KEY", "CLIKGATE_SIGNING_ALLOWED_IPS"}

// apiKeyShape is a server API key, as the client accepts it.
var apiKeyShape = regexp.MustCompile(`^cg_(live|test)_[A-Za-z0-9_]+$`)

// listenShape is a host and port to listen on: 127.0.0.1:8080, [::1]:8080, 0.0.0.0:8080 or :8080.
var listenShape = regexp.MustCompile(`^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]*):[0-9]{1,5}$`)

// config is what the service reads from the environment, without any secret.
type config struct {
	// apiMode is "live" or "test" (from the API key's prefix), or "" when no API key is set.
	apiMode string
	// apiKeyUnreadable is true when CLIKGATE_API_KEY is set but isn't a server API key.
	apiKeyUnreadable bool
	baseURL          string
	listen           string
	logFormat        string
	approverHeader   string
	trustedProxies   int
	// ignored are the route variables that are set (names only).
	ignored []string
}

func value(env func(string) (string, bool), name string) string {
	v, _ := env(name)
	return strings.TrimSpace(v)
}

// readConfig reads the environment. It fails only on a value that can't work.
func readConfig(env func(string) (string, bool)) (config, error) {
	c := config{
		baseURL:        value(env, "CLIKGATE_BASE_URL"),
		listen:         value(env, "CLIKGATE_SIGNING_LISTEN"),
		logFormat:      strings.ToLower(value(env, "CLIKGATE_LOG_FORMAT")),
		approverHeader: value(env, "CLIKGATE_SIGNING_APPROVER_HEADER"),
	}
	if key := value(env, "CLIKGATE_API_KEY"); key != "" {
		if m := apiKeyShape.FindStringSubmatch(key); m != nil {
			c.apiMode = m[1]
		} else {
			c.apiKeyUnreadable = true
		}
	}
	if proxies := value(env, "CLIKGATE_SIGNING_TRUSTED_PROXIES"); len(proxies) == 1 && proxies[0] >= '0' && proxies[0] <= '9' {
		c.trustedProxies = int(proxies[0] - '0')
	}
	for _, name := range routeOnly {
		if value(env, name) != "" {
			c.ignored = append(c.ignored, name)
		}
	}
	if c.listen != "" && !listenShape.MatchString(c.listen) {
		return c, errors.New("CLIKGATE_SIGNING_LISTEN must be a host and port, for example 127.0.0.1:8080.")
	}
	if c.logFormat != "" && c.logFormat != "text" && c.logFormat != "json" {
		return c, errors.New("CLIKGATE_LOG_FORMAT must be text or json.")
	}
	return c, nil
}

// signingEnv is the environment as the signing code sees it: everything but the route variables.
func signingEnv(env func(string) (string, bool)) func(string) (string, bool) {
	return func(name string) (string, bool) {
		for _, hidden := range routeOnly {
			if name == hidden {
				return "", false
			}
		}
		return env(name)
	}
}

// approver is, for the review page, who the organisation's own sign-in proxy says is signed in: the header named in
// CLIKGATE_SIGNING_APPROVER_HEADER, believed only behind at least one proxy of its own
// (CLIKGATE_SIGNING_TRUSTED_PROXIES). nil: the page asks for a name.
func (c config) approver() func(*http.Request) string {
	if c.approverHeader == "" || c.trustedProxies < 1 {
		return nil
	}
	header := c.approverHeader
	return func(r *http.Request) string { return strings.TrimSpace(r.Header.Get(header)) }
}

// newLogger writes to w at info level, as text or JSON lines.
func newLogger(w io.Writer, format string) *slog.Logger {
	options := &slog.HandlerOptions{Level: slog.LevelInfo}
	if format == "json" {
		return slog.New(slog.NewJSONHandler(w, options))
	}
	return slog.New(slog.NewTextHandler(w, options))
}

// warnIgnored says, once at start, which route variables are set and not used (names, never values).
func (c config) warnIgnored(logger *slog.Logger) {
	for _, name := range c.ignored {
		logger.Warn("Clikgate Signing Service: " + name + " is set but not used. This service connects out to Clikgate and opens no signing route; remove the variable.")
	}
}
