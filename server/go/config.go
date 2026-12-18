package clikgate

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/clikgate/clikgate-go/api"
)

// The config cache's timings (SPEC 12.1).
const (
	configTTL        = 10 * time.Minute
	configRetryAfter = 60 * time.Second
	configTimeoutCap = 5 * time.Second
)

// ServerSDKConfig is your organisation's server SDK settings (GET /v1/server-sdk/config): whether private mode is
// on, the click ID parameter, and the goals that are set up.
type ServerSDKConfig struct {
	rawObject
	Mode               string            `json:"mode"`
	OrganizationID     string            `json:"organization_id"`
	PrivateMode        bool              `json:"private_mode"`
	ClickIDParam       string            `json:"click_id_param"`
	Goals              []ConfigGoal      `json:"goals"`
	MinimumSDKVersions map[string]string `json:"minimum_sdk_versions"`
}

// ConfigGoal is one goal in the config: its key, whether it takes a value (none, optional or required) and its
// default currency.
type ConfigGoal struct {
	Key             string `json:"key"`
	ValueMode       string `json:"value_mode"`
	DefaultCurrency string `json:"default_currency"`
}

// UnmarshalJSON reads the config and keeps the JSON as it was sent.
func (c *ServerSDKConfig) UnmarshalJSON(b []byte) error {
	type plain ServerSDKConfig
	if err := decodeJSON(b, (*plain)(c)); err != nil {
		return err
	}
	c.keep(b)
	return nil
}

// MarshalJSON gives the config back as the API sent it.
func (c ServerSDKConfig) MarshalJSON() ([]byte, error) {
	if c.raw != nil {
		return c.raw, nil
	}
	type plain ServerSDKConfig
	return encodeJSON(plain(c))
}

// semverLess compares two versions by their first three numbers (anything after - or + is ignored).
func semverLess(a, b string) bool {
	parse := func(v string) [3]int {
		if i := strings.IndexAny(v, "-+"); i >= 0 {
			v = v[:i]
		}
		var out [3]int
		for i, part := range strings.SplitN(v, ".", 3) {
			n, _ := strconv.Atoi(leadingDigits(part))
			out[i] = n
		}
		return out
	}
	x, y := parse(a), parse(b)
	for i := 0; i < 3; i++ {
		if x[i] != y[i] {
			return x[i] < y[i]
		}
	}
	return false
}

func leadingDigits(s string) string {
	i := 0
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	return s[:i]
}

// configCache loads GET /v1/server-sdk/config once, keeps it 10 minutes, and after a failure waits 60 s before
// asking again. Several goroutines asking at once share one request. It never retries: one attempt, at most 5 s.
type configCache struct {
	req     *requester
	clock   Clock
	log     *logger
	timeout time.Duration

	mu            sync.Mutex
	value         *ServerSDKConfig
	fetchedAt     time.Time
	failedAt      time.Time
	failed        bool
	inflight      chan struct{}
	versionWarned bool
}

// peek is the cached config without asking (nil when none is loaded).
func (c *configCache) peek() *ServerSDKConfig {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.value
}

// get is the config, loading it when there is none or it is old; nil when it can't be loaded.
func (c *configCache) get(ctx context.Context) *ServerSDKConfig {
	for {
		c.mu.Lock()
		now := c.clock.Now()
		if c.value != nil && now.Sub(c.fetchedAt) < configTTL {
			v := c.value
			c.mu.Unlock()
			return v
		}
		if c.failed && now.Sub(c.failedAt) < configRetryAfter {
			c.mu.Unlock()
			return nil
		}
		if c.inflight != nil {
			wait := c.inflight
			c.mu.Unlock()
			select {
			case <-wait:
				continue
			case <-ctx.Done():
				return c.peek()
			}
		}
		done := make(chan struct{})
		c.inflight = done
		c.mu.Unlock()

		v := c.fetch(ctx)

		c.mu.Lock()
		c.inflight = nil
		close(done)
		c.mu.Unlock()
		return v
	}
}

// fetch makes the one request and records the result.
func (c *configCache) fetch(ctx context.Context) *ServerSDKConfig {
	zero := 0
	timeout := c.timeout
	if timeout > configTimeoutCap {
		timeout = configTimeoutCap
	}
	res, err := c.req.Do(ctx, &api.Call{Method: "GET", Path: "/v1/server-sdk/config", MaxRetries: &zero, Timeout: timeout})
	var cfg *ServerSDKConfig
	why := "error"
	if err != nil {
		why = asError(err).Code
	} else {
		cfg, err = parseConfig(res.Body)
		if err != nil {
			why = "unexpected_body"
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if cfg == nil {
		c.value = nil
		c.failed = true
		c.failedAt = c.clock.Now()
		c.log.Warn(WarnConfigUnavailable, "Could not load the server SDK config ("+why+"); the private-mode guard stays on until it loads.")
		return nil
	}
	c.value = cfg
	c.fetchedAt = c.clock.Now()
	c.failed = false
	if min := cfg.MinimumSDKVersions["go"]; min != "" && !c.versionWarned && semverLess(Version, min) {
		c.versionWarned = true
		c.log.Warn(WarnSDKBelowMinimumVersion, "clikgate-go "+Version+" is below the minimum version "+min+" for your organisation. Please upgrade.")
	}
	return cfg
}

// parseConfig reads the config body; private_mode must be a boolean.
func parseConfig(body []byte) (*ServerSDKConfig, error) {
	var probe map[string]any
	if err := decodeJSON(body, &probe); err != nil {
		return nil, err
	}
	if _, ok := probe["private_mode"].(bool); !ok {
		return nil, errUnexpectedConfig
	}
	var cfg ServerSDKConfig
	if err := json.Unmarshal(body, &cfg); err != nil {
		return nil, err
	}
	return &cfg, nil
}

var errUnexpectedConfig = &Error{Kind: KindClikgate, Code: "unexpected_body", Message: "unexpected config body"}

// guardState says whether the private-mode guard applies now, loading the config in auto mode.
type guardState struct {
	guard  bool
	config *ServerSDKConfig
}

// guardState resolves the guard: on in PrivateOn, off in PrivateOff, and in PrivateAuto on when the config says so
// or can't be loaded (fail closed).
func (c *Client) guardState(ctx context.Context) guardState {
	switch c.privateMode {
	case PrivateOn:
		return guardState{guard: true}
	case PrivateOff:
		return guardState{guard: false}
	}
	cfg := c.config.get(ctx)
	return guardState{guard: cfg == nil || cfg.PrivateMode, config: cfg}
}

// mayBePrivate says, without asking Clikgate, whether the guard is or may be on: then references are redacted.
func (c *Client) mayBePrivate() bool {
	switch c.privateMode {
	case PrivateOn:
		return true
	case PrivateOff:
		return false
	}
	cfg := c.config.peek()
	return cfg == nil || cfg.PrivateMode
}

// shownReference is a reference as it may appear in a log line or OnError: "[redacted]" while private mode may be
// on.
func (c *Client) shownReference(reference string) string {
	if c.mayBePrivate() {
		return redacted
	}
	return reference
}

// Config is your organisation's server SDK config (private mode, click ID parameter, goals), loaded from Clikgate
// and kept for 10 minutes. It is nil when it can't be loaded.
//
//	if cfg := client.Config(ctx); cfg != nil && cfg.PrivateMode {
//		log.Print("private mode is on")
//	}
func (c *Client) Config(ctx context.Context) *ServerSDKConfig {
	return c.config.get(ctx)
}

// clickIDParam is the click ID parameter: the option, else the loaded config's, else "cgid".
func (c *Client) clickIDParam() string {
	if c.explicitClickIDParam != "" {
		return c.explicitClickIDParam
	}
	if cfg := c.config.peek(); cfg != nil && cfg.ClickIDParam != "" {
		return cfg.ClickIDParam
	}
	return "cgid"
}
