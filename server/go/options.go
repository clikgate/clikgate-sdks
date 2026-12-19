package clikgate

import (
	"log/slog"
	"net/http"
	"time"

	"github.com/clikgate/clikgate-go/signing"
)

// SendMode says how Client.Goal sends goals.
type SendMode string

const (
	// Background queues goals in memory and sends them in batches from one goroutine (the default). Call
	// Flush before a serverless function returns, and Close when the program stops.
	Background SendMode = "background"
	// Sync sends each goal at once and waits for the answer.
	Sync SendMode = "sync"
)

// PrivateMode says whether the SDK checks payloads against the private-mode rules before sending them.
type PrivateMode string

const (
	// PrivateAuto follows your organisation's setting, read from Clikgate (the default). While the setting can't
	// be read, the SDK assumes private mode is on.
	PrivateAuto PrivateMode = "auto"
	// PrivateOn always checks.
	PrivateOn PrivateMode = "on"
	// PrivateOff never checks locally (Clikgate still enforces your organisation's setting).
	PrivateOff PrivateMode = "off"
)

// Option sets one client option. Pass any number to New.
type Option func(*settings)

// settings are the client's options after the Option functions ran, before they are checked.
type settings struct {
	apiKey          *string
	baseURL         *string
	timeout         time.Duration
	timeoutSet      bool
	maxRetries      int
	maxRetriesSet   bool
	sendMode        SendMode
	privateMode     PrivateMode
	clickIDParam    *string
	logger          *slog.Logger
	onError         func(error)
	httpClient      *http.Client
	proxy           *string
	noProxy         bool
	batchSize       int
	flushInterval   time.Duration
	maxQueueSize    int
	identitySecret  *string
	identitySecrets map[string]string
	clock           Clock
	random          func() float64
	extra           []func(*Client) error
	signing         *signing.Options
	messages        MessagesOptions
}

// WithAPIKey sets the API key (cg_live_… or cg_test_…). The default is the CLIKGATE_API_KEY environment variable.
// Never write a key in your code: read it from the environment or your secret store.
func WithAPIKey(key string) Option { return func(s *settings) { s.apiKey = &key } }

// WithBaseURL sets the API address. The default is CLIKGATE_BASE_URL, else https://api.clikgate.com. It must use
// https://, except http://localhost, http://127.0.0.1 and http://[::1] for local development.
func WithBaseURL(u string) Option { return func(s *settings) { s.baseURL = &u } }

// WithTimeout sets the time one attempt of a call may take, from connecting to the last byte (default 10 s).
func WithTimeout(d time.Duration) Option {
	return func(s *settings) { s.timeout, s.timeoutSet = d, true }
}

// WithMaxRetries sets how many times a failed call is tried again (0 to 10, default 3). Only network failures,
// timeouts and HTTP 429, 500, 502, 503 and 504 are tried again.
func WithMaxRetries(n int) Option {
	return func(s *settings) { s.maxRetries, s.maxRetriesSet = n, true }
}

// WithSendMode sets how Goal sends goals: Background (the default) or Sync.
func WithSendMode(m SendMode) Option { return func(s *settings) { s.sendMode = m } }

// WithPrivateMode sets the private-mode check: PrivateAuto (the default), PrivateOn or PrivateOff.
func WithPrivateMode(m PrivateMode) Option { return func(s *settings) { s.privateMode = m } }

// WithClickIDParam sets the click ID's query parameter (1 to 32 letters, digits or underscores). The default is
// your organisation's setting, else "cgid".
func WithClickIDParam(name string) Option { return func(s *settings) { s.clickIDParam = &name } }

// WithLogger sets the logger. The SDK logs warnings and errors, a debug line or two, and one info line when
// message signing starts (and one when the messages connection opens). Without this option it uses slog.Default() and shows warnings and above.
func WithLogger(l *slog.Logger) Option { return func(s *settings) { s.logger = l } }

// WithOnError sets a function called for failures that can't be returned: goals sent in the background. It
// receives a *SendFailure (use errors.As) that says which goals failed and whether they were dropped. It is
// called from the SDK's goroutine: keep it quick, and don't call Flush or Close from it.
func WithOnError(f func(err error)) Option { return func(s *settings) { s.onError = f } }

// WithHTTPClient sends every call through your own *http.Client (for mTLS, a bank network's proxy or tracing).
// The SDK never follows redirects, so it uses a copy of your client with redirects turned off; your client is
// not changed. The per-attempt timeout still applies. Your client's Timeout applies to every call but one: the
// long poll of the signing and the messages connection, which waits up to 25 seconds for work, is sent without it and
// ends at its own deadline (35 seconds), so a Timeout of 10 seconds doesn't cut every poll. A timeout inside your transport is
// another matter: an http.Transport ResponseHeaderTimeout (or a timeout in your own RoundTripper) under 35 seconds
// cuts every such poll, and the SDK can't lift it; leave it out, or above 35 seconds, when signing is on or your server
// sends messages.
func WithHTTPClient(c *http.Client) Option { return func(s *settings) { s.httpClient = c } }

// WithProxy sends calls through this proxy (http://host:port or http://user:password@host:port; HTTPS calls are
// tunnelled with CONNECT). Without it the SDK uses HTTPS_PROXY, HTTP_PROXY and NO_PROXY from the environment.
// The credentials are sent as Proxy-Authorization and never logged.
func WithProxy(proxyURL string) Option { return func(s *settings) { s.proxy = &proxyURL } }

// WithoutProxy ignores the proxy settings of the environment.
func WithoutProxy() Option { return func(s *settings) { s.noProxy = true } }

// WithBatchSize sets how many goals one background request carries (1 to 500, default 100).
func WithBatchSize(n int) Option { return func(s *settings) { s.batchSize = n } }

// WithFlushInterval sets how often queued goals are sent in the background (default 1 s).
func WithFlushInterval(d time.Duration) Option { return func(s *settings) { s.flushInterval = d } }

// WithMaxQueueSize sets how many goals the background queue holds (default 10,000, as in the other SDKs). When it
// is full, the oldest goal is dropped to make room: Goal returns ErrQueueFull, the SDK logs a warning, and OnError
// is told which goal was dropped. Nothing is ever dropped silently. The queue lives in memory: a bigger queue
// means more goals are at risk if the server crashes before they're sent (Close sends them on a normal stop).
func WithMaxQueueSize(n int) Option { return func(s *settings) { s.maxQueueSize = n } }

// WithIdentitySecret sets the identity secret for CreateIdentityToken. The default is CLIKGATE_IDENTITY_SECRET.
func WithIdentitySecret(secret string) Option {
	return func(s *settings) { s.identitySecret = &secret }
}

// WithIdentitySecrets sets several apps' identity secrets, by app ID. The default is CLIKGATE_IDENTITY_SECRETS
// (a JSON object).
func WithIdentitySecrets(byApp map[string]string) Option {
	return func(s *settings) {
		s.identitySecrets = make(map[string]string, len(byApp))
		for k, v := range byApp {
			s.identitySecrets[k] = v
		}
	}
}

// WithClock replaces the clock (advanced, for tests): retry waits and the config cache then use it.
func WithClock(c Clock) Option { return func(s *settings) { s.clock = c } }

// WithRandom replaces the random numbers of retry jitter (advanced, for tests). f returns numbers in [0, 1).
// Idempotency keys never use it: they always come from crypto/rand.
func WithRandom(f func() float64) Option { return func(s *settings) { s.random = f } }

// WithSigning sets the message signing options (keys, rules, the signing route, approval). Without it, signing
// still turns on by itself when CLIKGATE_SIGNING_KEY, CLIKGATE_SIGNING_BACKUP_KEY or CLIKGATE_SIGNING_TEST_KEY is
// set. See client.Signing.
//
//	client, err := clikgate.New(clikgate.WithSigning(signing.Options{Rules: "./clikgate-signing.yaml"}))
func WithSigning(opts signing.Options) Option {
	return func(s *settings) { s.signing = &opts }
}

// WithMessages sets the options of client.Messages, the messages your own server sends for a flow. All are optional.
//
//	client, err := clikgate.New(clikgate.WithMessages(clikgate.MessagesOptions{SendTimeout: 30 * time.Second}))
func WithMessages(opts MessagesOptions) Option {
	return func(s *settings) { s.messages = opts }
}
