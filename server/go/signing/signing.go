package signing

// Port of server/node/src/signing/index.ts: message signing in the SDK (server SPEC 33). It connects the signing
// core (signing/internal/engine) to the client: the options and the environment, the outgoing connection over the
// client's own request function and API key, the signing route, the review page, revocation and the start-up line.
// It depends on nothing else in the SDK but the request function, the logger and the clock.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sync"

	"github.com/clikgate/clikgate-go/api"
	"github.com/clikgate/clikgate-go/internal/lease"
	"github.com/clikgate/clikgate-go/internal/secret"
	"github.com/clikgate/clikgate-go/internal/sendmsg"
	"github.com/clikgate/clikgate-go/internal/textrules"
	"github.com/clikgate/clikgate-go/signing/internal/engine"
	"github.com/clikgate/clikgate-go/signing/internal/msgrules"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
	"github.com/clikgate/clikgate-go/signing/internal/transport"
	"github.com/clikgate/clikgate-go/signing/internal/vault"
)

// The codes of a ConfigError (server SPEC 33.3).
const (
	CodeKeyInvalid        = engine.CodeKeyInvalid
	CodeKeyWrongSlot      = engine.CodeKeyWrongSlot
	CodeKeyNotListed      = engine.CodeKeyNotListed
	CodeRulesInvalid      = engine.CodeRulesInvalid
	CodeApprovalNotSetUp  = engine.CodeApprovalNotSetUp
	CodeRequestKeyInvalid = engine.CodeRequestKeyInvalid
	CodeAllowedIPsInvalid = engine.CodeAllowedIPsInvalid
	CodeVaultUnavailable  = engine.CodeVaultUnavailable
	CodeUnavailable       = "signing_unavailable"
	CodeNoKeys            = engine.CodeNoKeys
	CodeInvalidOption     = "invalid_option"
)

// ConfigError is a problem with how signing is set up, when signing is used without the client. The client turns
// every one into a *clikgate.Error of kind ConfigurationError with the same code; its message never holds a key.
type ConfigError struct {
	Code    string
	Message string
}

// Error gives the message.
//
//	err.Error() // "signing.key holds a test key. It takes live or backup keys"
func (e *ConfigError) Error() string { return e.Message }

// Connection is what the client hands to signing: its request function, API key mode, loggers, clock and HTTP
// client. The client makes it; you don't need to.
type Connection struct {
	// Requester is the client's request function. Every call to Clikgate goes through it.
	Requester api.Requester
	// APIMode is "live" or "test": what the client's API key covers.
	APIMode string
	// Logger is the client's logger; StartupLogger the one that shows the start-up line (info) by default.
	Logger, StartupLogger *slog.Logger
	// Clock is the client's clock: Now, and Sleep for the waits of the outgoing connection.
	Clock lease.Clock
	// Random gives numbers in [0, 1) for the waits after failed polls.
	Random func() float64
	// HTTPClient makes the calls signing makes elsewhere: key vaults, approval webhooks, the review page's
	// pictures.
	HTTPClient *http.Client
	// SDK names the SDK for the answers' signer.sdk ("clikgate-go/1.0.0").
	SDK string
	// Organization gives the organisation of the API key as Clikgate reports it, for Revoke.
	Organization func(ctx context.Context) (string, error)
	// ConfigError turns a configuration problem into the client's error type. nil: *ConfigError.
	ConfigError func(code, message string) error
}

// Revocation is a revocation notice, as Revoke returns it.
type Revocation struct {
	Signed     string      `json:"signed"`
	Signatures []Signature `json:"signatures"`
	RevokedKID string      `json:"revoked_kid"`
	// Sent is false when the notice couldn't be sent to Clikgate: send it again with SubmitRevocation.
	Sent bool `json:"sent"`
}

// Signing is message signing: client.Signing. It is on by itself when signing keys are set (CLIKGATE_SIGNING_KEY,
// CLIKGATE_SIGNING_BACKUP_KEY, CLIKGATE_SIGNING_TEST_KEY, or WithSigning): the client then connects out to
// Clikgate with its API key, receives signing requests, applies your rules, signs here and sends the signatures
// back. No route, no open port. Off without keys. It is safe for use by several goroutines.
//
// It never shows a key: what it prints, logs or writes as JSON is its status (key IDs).
//
//	client, _ := clikgate.New()
//	http.Handle("/clikgate/sign", client.Signing.Handler()) // serverless: the signing route instead
//	notice, err := client.Signing.Revoke(ctx, "live", "")   // the main key is lost or exposed
type Signing struct {
	on         bool
	signer     *engine.Signer
	conn       Connection
	approver   func(*http.Request) string
	api        transport.API
	logger     engine.Logger
	worker     *transport.Worker
	loop       *lease.Loop // the loop Start made; nil when the client's loop runs signing
	joined     bool        // signing is in a loop, or stopped: Join refuses
	mu         sync.Mutex
	startOnce  sync.Once
	configured func(code, message string) error
}

// Off is signing turned off: Enabled is false and the route answers 503 signing_off.
//
//	s := signing.Off()
func Off() *Signing {
	return &Signing{configured: defaultConfigError}
}

func defaultConfigError(code, message string) error {
	return &ConfigError{Code: code, Message: message}
}

// New sets signing up: it checks the options, reads the settings and the keys (a key in a key vault is read from
// the vault now), and returns signing ready to Start. Without keys signing is off: no goroutine, no connection,
// and no log line above debug level. A set-up that can't work is a configuration error, never later.
//
// The client calls New; you don't need to.
//
//	s, err := signing.New(ctx, signing.Options{}, connection)
func New(ctx context.Context, options Options, conn Connection) (*Signing, error) {
	s := Off()
	s.conn = conn
	if conn.ConfigError != nil {
		s.configured = conn.ConfigError
	}
	if options.Enabled != nil && !*options.Enabled {
		return s, nil
	}
	if options.TrustedProxies != nil && (*options.TrustedProxies < 0 || *options.TrustedProxies > 9) {
		return nil, s.configured(CodeInvalidOption, "signing.TrustedProxies must be a whole number from 0 to 9.")
	}
	s.logger = transport.NewLogger(conn.Logger, conn.StartupLogger)
	core := s.coreOptions(options)
	// Everything that can be wrong without the network is found first
	on, err := engine.CheckOptions(core)
	if err != nil {
		return nil, s.mapError(err)
	}
	if !on {
		return s, nil
	}
	signer, err := engine.NewSigner(ctx, core)
	if err != nil {
		return nil, s.mapError(err)
	}
	if signer == nil {
		return s, nil
	}
	s.on = true
	s.signer = signer
	s.approver = options.Approver
	s.api = transport.NewAPI(conn.Requester, sigcore.Mode(conn.APIMode))
	return s, nil
}

// coreOptions are the signing core's options from the SDK's options and the client's connection.
func (s *Signing) coreOptions(options Options) engine.Options {
	inputs := func(key Secret, list []KeyInput) []KeyInput {
		out := []KeyInput{}
		if text := secret.Reveal(key); text != "" {
			out = append(out, engine.KeyText(text))
		}
		return append(out, list...)
	}
	core := engine.Options{
		Key:            inputs(options.Key, options.KeyList),
		BackupKey:      inputs(options.BackupKey, options.BackupKeyList),
		TestKey:        inputs(options.TestKey, options.TestKeyList),
		RulesSettings:  options.RulesSettings,
		RulesPath:      options.Rules,
		Approve:        options.Approve,
		OnDecision:     options.OnDecision,
		AllowedIPs:     options.AllowedIPs,
		TrustedProxies: options.TrustedProxies,
		SDK:            s.conn.SDK,
		Env:            options.Env,
		Logger:         s.logger,
		Fetch:          transport.NewFetcher(s.conn.HTTPClient),
	}
	if s.conn.Clock != nil {
		core.Now = s.conn.Clock.Now
	}
	if text := secret.Reveal(options.RequestKey); text != "" {
		core.RequestKey = engine.NewSecret(text)
	}
	vaultOptions := vault.Options{LookupEnv: options.Env}
	if s.conn.HTTPClient != nil {
		vaultOptions.HTTP = s.conn.HTTPClient
	}
	if s.conn.Clock != nil {
		vaultOptions.Now = s.conn.Clock.Now
	}
	resolver := vault.NewResolver(vaultOptions)
	core.Vault = engine.VaultLoaderFunc(resolver.Load)
	return core
}

// mapError turns the core's configuration errors into the client's; anything else is signing_unavailable.
func (s *Signing) mapError(err error) error {
	var problem *engine.ConfigError
	if errors.As(err, &problem) {
		return s.configured(problem.Code, problem.Message)
	}
	return s.configured(CodeUnavailable, "Clikgate signing could not start.")
}

// Start starts the outgoing connection when signing is used without the client: it makes a leased-request loop of
// its own, joins it (Join) and starts it. It does nothing when signing is off, the second time, or after Join. The
// client doesn't call it: the client owns one loop for every kind of leased work and calls Join instead.
//
//	s.Start()
func (s *Signing) Start() {
	if !s.on {
		return
	}
	s.startOnce.Do(func() {
		loop := lease.New(lease.Options{Logger: s.conn.Logger, Clock: s.conn.Clock, Random: s.conn.Random})
		if s.join(loop) != nil {
			return
		}
		s.mu.Lock()
		s.loop = loop
		s.mu.Unlock()
		loop.Start()
	})
}

// Join registers signing as one kind of work of a leased-request loop that someone else owns, starts and stops:
// the client's. It logs the start-up line (once per process) and makes the worker that leases signing requests.
// It does nothing when signing is off. Signing joins one loop at most: a second Join, or a Join after Start or
// Stop, is an error. Code outside this module can't make a loop, so only the client calls it.
//
//	if err := s.Join(loop); err != nil { … }
func (s *Signing) Join(loop *lease.Loop) error {
	if !s.on {
		return nil
	}
	// After a Join, Start makes no loop of its own; after a Start (or Stop), s.joined is set and Join refuses
	s.startOnce.Do(func() {})
	return s.join(loop)
}

// join is Join without the Start guard: Start calls it from inside startOnce.
func (s *Signing) join(loop *lease.Loop) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.joined {
		return errors.New("signing: already part of a leased-request loop")
	}
	worker := transport.NewWorker(s.signer, s.api, transport.WorkerOptions{SDK: s.conn.SDK})
	if err := loop.Register(worker); err != nil {
		return err
	}
	s.joined = true
	s.worker = worker
	// The start-up line only once signing is part of a loop that will poll
	transportName := "outgoing connection"
	if s.signer.HasRequestKey() {
		transportName = "outgoing connection and signing route"
	}
	transport.AnnounceOnce(s.signer, transportName)
	if worker.HoldsLiveKeyWithTestAPIKey() {
		s.logger.Warn("Clikgate signing: this server holds a live signing key but is connected with a test API key. It takes Test requests only; a Live request is refused here", engine.Fields{"code": "signing_test_api_key"})
	}
	return nil
}

// Stop ends the loop Start made and waits for its goroutine, or until ctx is done. A loop signing joined with Join
// belongs to whoever made it: the client's Close stops that one. You don't need to call Stop with a client. Calling
// it again waits again: it returns nil only once the loop has stopped.
//
//	err := s.Stop(ctx)
func (s *Signing) Stop(ctx context.Context) error {
	// Nothing starts after a stop
	s.startOnce.Do(func() {})
	s.mu.Lock()
	loop := s.loop
	s.joined = true // and joins nothing after a stop
	s.mu.Unlock()
	if loop == nil {
		return nil
	}
	return loop.Stop(ctx)
}

// Enabled reports whether signing is on: keys are set, and Enabled isn't false.
//
//	if client.Signing.Enabled() { … }
func (s *Signing) Enabled() bool { return s.on }

// Ready returns once the keys are loaded. Keys (key vault keys too) are loaded when the client is made, and a key
// that can't be used is an error of clikgate.New, so Ready has nothing to wait for: it returns nil, or ctx's error.
//
//	if err := client.Signing.Ready(ctx); err != nil { … }
func (s *Signing) Ready(ctx context.Context) error {
	if ctx == nil {
		return nil
	}
	return ctx.Err()
}

// Status is what is loaded: key IDs (never a key), where the keys came from, the mode and the rules. nil when
// signing is off.
//
//	if status := client.Signing.Status(); status != nil { fmt.Println(status.KeysFrom) }
func (s *Signing) Status() *Status {
	if !s.on {
		return nil
	}
	status := s.signer.Status()
	return &status
}

// RefusedContent looks with the signing rules at the content of a message your own server is about to send
// (client.Messages): "content_refused", "link_not_allowed", or "" when the rules have nothing against it, signing is
// off, or its mode is automatic. Code outside this module can't make a content, so only the client calls it.
//
//	code := s.RefusedContent(request.Content())
func (s *Signing) RefusedContent(content *sendmsg.Content) string {
	if !s.on || s.signer.Rules().Mode == engine.ModeAutomatic {
		return ""
	}
	return msgrules.Refused(s.signer.Rules(), content)
}

// maxLinkRules is how many of each list of domains a server declares.
const maxLinkRules = 200

// LinkRules gives the domains your settings allow in the links of a message (web.domains and web.link_domains, as they
// are written there, the first 200 of each), or false when the rules don't apply to messages: signing is off, or its
// mode is automatic. The client declares them to Clikgate, so that a flow with another link isn't published.
//
//	domains, linkDomains, ok := client.Signing.LinkRules()
func (s *Signing) LinkRules() (domains, linkDomains []string, ok bool) {
	if !s.on || s.signer.Rules().Mode == engine.ModeAutomatic {
		return nil, nil, false
	}
	written := func(items []textrules.DomainPattern) []string {
		out := []string{}
		for _, item := range items[:min(len(items), maxLinkRules)] {
			if item.Subdomains {
				out = append(out, "*."+item.Host)
			} else {
				out = append(out, item.Host)
			}
		}
		return out
	}
	web := s.signer.Rules().Web
	return written(web.Domains), written(web.LinkDomains), true
}

// Handler is the signing route, for backends that can't keep a connection open (serverless). Clikgate posts each
// request with your request key's signature (SPEC 15). It reads the raw body itself, so mount it before anything
// that reads the body. With signing off it still answers: 503 signing_off.
//
//	http.Handle("/clikgate/sign", client.Signing.Handler())
func (s *Signing) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		transport.ServeRoute(w, r, s.signer)
	})
}

// ApprovalsHandler is the review page for approval links (approval.links in the settings), for the address in
// approval.links.base_url. Serve it behind your own sign-in and set Options.Approver. Without approval links set
// up it answers 503 signing_unavailable.
//
//	http.Handle("/clikgate/approvals", requireSignIn(client.Signing.ApprovalsHandler()))
func (s *Signing) ApprovalsHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.on || s.signer.Rules().Approval.Links == nil {
			transport.Write(w, transport.Refuse(503, "signing_unavailable", "Approval links are not set up on this server", nil))
			return
		}
		transport.ServePage(w, r, s.signer, s.api, s.approver)
	})
}

// Revoke revokes the main key ("live" is the only value): it makes the revocation notice, signed with the backup
// key (which must be loaded here), switches this process to the backup key, and sends the notice to Clikgate. It
// can't be undone. Put the backup key in CLIKGATE_SIGNING_KEY on your other signing servers. organization "" takes
// the settings' "organization", else the organisation of the client's API key. When sending fails, the error is
// logged and Sent is false: send it again with SubmitRevocation.
//
//	notice, err := client.Signing.Revoke(ctx, "live", "")
//	if err == nil && !notice.Sent { err = client.Signing.SubmitRevocation(ctx, notice) }
func (s *Signing) Revoke(ctx context.Context, which string, organization string) (*Revocation, error) {
	if !s.on {
		return nil, s.configured(CodeNoKeys, "Message signing is off: set CLIKGATE_SIGNING_KEY and CLIKGATE_SIGNING_BACKUP_KEY, or pass the keys in the signing options.")
	}
	// The organisation: the one given, else the settings', else the one Clikgate reports for this API key
	org := organization
	if org == "" {
		org = s.signer.Rules().Organization
	}
	if org == "" && s.conn.Organization != nil {
		org, _ = s.conn.Organization(ctx)
	}
	made, err := s.signer.Revoke(ctx, which, org)
	if err != nil {
		var problem *engine.ConfigError
		if errors.As(err, &problem) {
			return nil, s.configured(problem.Code, problem.Message)
		}
		return nil, err
	}
	notice := &Revocation{Signed: made.Signed, Signatures: made.Signatures, RevokedKID: made.RevokedKID}
	if err := s.SubmitRevocation(ctx, notice); err != nil {
		s.logger.Error("Clikgate signing: the revocation notice could not be sent to Clikgate. Send it again with client.Signing.SubmitRevocation(ctx, notice)", engine.Fields{"code": "signing_revocation_not_sent"})
		return notice, nil
	}
	notice.Sent = true
	return notice, nil
}

// SubmitRevocation sends a revocation notice to Clikgate (POST /v1/signing/revocations). Revoke does this itself;
// call it again when Revoke returned Sent false.
//
//	err := client.Signing.SubmitRevocation(ctx, notice)
func (s *Signing) SubmitRevocation(ctx context.Context, notice *Revocation) error {
	if notice == nil {
		return s.configured(CodeInvalidOption, "SubmitRevocation needs the notice Revoke returned.")
	}
	signingAPI := s.api
	if signingAPI == nil {
		signingAPI = transport.NewAPI(s.conn.Requester, sigcore.Mode(s.conn.APIMode))
	}
	if s.conn.Requester == nil {
		return s.configured(CodeUnavailable, "Signing has no connection to Clikgate.")
	}
	return signingAPI.SubmitRevocation(ctx, transport.Notice{Signed: notice.Signed, Signatures: notice.Signatures})
}

// shown is what Signing shows of itself: its status, or that it is off.
func (s *Signing) shown() any {
	if !s.on {
		return map[string]bool{"enabled": false}
	}
	return s.signer.Status()
}

// String shows the status (key IDs, never a key), or that signing is off.
//
//	fmt.Println(client.Signing) // Signing({"keys":[{"key_id":"…",…}],…})
func (s *Signing) String() string {
	data, _ := json.Marshal(s.shown())
	return "Signing(" + string(data) + ")"
}

// GoString is String, for %#v.
//
//	fmt.Sprintf("%#v", client.Signing)
func (s *Signing) GoString() string { return s.String() }

// Format makes every fmt verb print String.
//
//	fmt.Sprintf("%+v", client.Signing)
func (s *Signing) Format(state fmt.State, _ rune) { _, _ = state.Write([]byte(s.String())) }

// MarshalJSON writes the status (key IDs, never a key), or {"enabled":false}.
//
//	json.Marshal(client.Signing)
func (s *Signing) MarshalJSON() ([]byte, error) { return json.Marshal(s.shown()) }

// LogValue is what log/slog shows: String.
//
//	slog.Info("signing", "state", client.Signing)
func (s *Signing) LogValue() slog.Value { return slog.StringValue(s.String()) }
