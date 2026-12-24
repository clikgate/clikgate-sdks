package engine

// Port of signing/src/engine.ts: the signer (SPEC 13, "The signer"): keys, rules and the one decision every
// request goes through, whichever way it arrived (the outgoing connection, the signing route, the standalone
// service).
//
// A Signer holds nothing that could be printed by mistake: its keys, its request key, its callbacks and its
// environment live in unexported fields (behind pointers or functions), and what it shows of itself (as JSON,
// with fmt, in a log) is its status: key IDs.

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"strconv"
	"sync"
	"time"

	"github.com/clikgate/clikgate-go/internal/textrules"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// CoreVersion is the version of the signing core this package ports. It is the answer's `signer.core`.
const CoreVersion = "1.0.0"

// The three warnings of a start (SPEC 13), each logged once after the start-up line.
const (
	// AutomaticWarning: every start in automatic mode carries it, and no other.
	AutomaticWarning = "Clikgate signing is in automatic mode: every request from Clikgate is signed without being checked. That protects you from attacks on the network, not from misuse of a Clikgate account or of Clikgate itself."
	// OpenPathsWarning: while any app page may be opened and none is listed.
	OpenPathsWarning = `Clikgate signing: your signing settings list no app pages, so a message may open any page of your app, with whatever its path holds. If a page of your app takes a value from its path (a recipient, an amount), list your pages under "app.paths" and set "app.other_paths: refuse".`
	// WildcardWarning: while a wildcard is an allowed web domain and no link domain is listed.
	WildcardWarning = `Clikgate signing: "web.domains" allows every host under a domain, and "web.link_domains" lists none. If Clikgate serves links on a host of yours (go.example.com), list it under "web.link_domains": where such a link leads is decided when it is opened, and a web button on it would not be signed with its destination.`
)

// Where the keys came from, for the start-up line and the status.
const (
	KeysFromCode         = "code"
	KeysFromSettingsFile = "the settings file"
	KeysFromEnvironment  = "the environment"
)

// The environment variables a signer reads (SPEC 13).
const (
	EnvKey            = "CLIKGATE_SIGNING_KEY"
	EnvBackupKey      = "CLIKGATE_SIGNING_BACKUP_KEY"
	EnvTestKey        = "CLIKGATE_SIGNING_TEST_KEY"
	EnvRules          = "CLIKGATE_SIGNING_RULES"
	EnvRequestKey     = "CLIKGATE_SIGNING_REQUEST_KEY"
	EnvAllowedIPs     = "CLIKGATE_SIGNING_ALLOWED_IPS"
	EnvTrustedProxies = "CLIKGATE_SIGNING_TRUSTED_PROXIES"
)

// maxNotified is how many requests a process remembers having sent an approval link for.
const maxNotified = 10_000

// tables names the tables the text rules use: `<unicode_version>-<table_version>`.
func tables() string {
	return textrules.UnicodeVersion + "-" + strconv.Itoa(textrules.TableVersion)
}

// Options are how a signer is set up. Every field is optional. Keys come from one place only, the first that has
// any: Key/BackupKey/TestKey, the settings file's `keys`, the environment.
type Options struct {
	// Key takes live keys (and the backup key after a revocation); BackupKey backup keys; TestKey test keys.
	Key, BackupKey, TestKey []KeyInput
	// Rules: settings already read. RulesSettings: settings given in code, the shape of the file. RulesPath: the
	// path of the settings file. The first that is set counts; with none, CLIKGATE_SIGNING_RULES is the path, and
	// without that the built-in rules apply.
	Rules         *Rules
	RulesSettings map[string]any
	RulesPath     string
	// Disabled keeps signing off whatever keys are set.
	Disabled bool
	// Approve is, for approval mode, the organisation's own answer for a request.
	Approve ApprovalCallback
	// OnDecision is called with every decision. A panic inside it is logged and ignored.
	OnDecision func(DecisionRecord)
	// RequestKey is, for the signing route, the request key from the dashboard (`cgrk_…`). Not given: the
	// environment's CLIKGATE_SIGNING_REQUEST_KEY.
	RequestKey Secret
	// AllowedIPs are, for the signing route, the only addresses requests may come from (`203.0.113.0/24`). nil:
	// the environment's CLIKGATE_SIGNING_ALLOWED_IPS.
	AllowedIPs []string
	// TrustedProxies is, for the signing route, how many proxies of the organisation's own stand in front (for
	// X-Forwarded-For). nil: the environment's CLIKGATE_SIGNING_TRUSTED_PROXIES.
	TrustedProxies *int
	// SDK names the SDK this signer runs in, for the answer's `signer.sdk`.
	SDK string

	// Seams, for tests and for the SDK that wraps the signer.

	// Env reads an environment variable (default os.LookupEnv). Secrets are read through it by name when they
	// are needed, and are never kept in the signer.
	Env func(name string) (string, bool)
	// Logger is where the signer writes (default: log/slog's default logger).
	Logger Logger
	// Now is the clock (default time.Now).
	Now func() time.Time
	// ReadFile reads the settings file (default os.ReadFile).
	ReadFile func(path string) ([]byte, error)
	// Vault loads the keys of key vault references.
	Vault VaultLoader
	// Fetch makes the HTTP calls of approval (default NewStandardFetcher()).
	Fetch Fetcher
}

func (o *Options) env(name string) string {
	read := o.Env
	if read == nil {
		read = os.LookupEnv
	}
	value, _ := read(name)
	return value
}

// HandleOptions narrow a decision for one caller.
type HandleOptions struct {
	// Modes are the modes this caller takes requests for; nil for both. The outgoing connection passes what its
	// API key covers: a server connected with a test API key never signs a Live request, whatever Clikgate hands it.
	Modes []sigcore.Mode
}

// DecisionRecord is what the signer decided about one request, for the organisation's own audit log. It never
// holds message text.
type DecisionRecord struct {
	RequestID string `json:"request_id"`
	// Status is signed, refused or held.
	Status         string `json:"status"`
	Purpose        string `json:"purpose"`
	Mode           string `json:"mode"`
	OrganizationID string `json:"organization_id"`
	// Publisher is the publisher's email, or `api_key:` and the key's prefix; "" when the request couldn't be read.
	Publisher   string   `json:"publisher"`
	ReasonCodes []string `json:"reason_codes"`
	KeyIDs      []string `json:"key_ids"`
	Documents   int      `json:"documents"`
}

// KeyStatus is one loaded key, as a status shows it.
type KeyStatus struct {
	KeyID     string `json:"key_id"`
	Role      string `json:"role"`
	Algorithm string `json:"algorithm"`
	Source    string `json:"source"`
	Revoked   bool   `json:"revoked"`
}

// Status is what a signer shows of itself: key IDs, the mode and the rules. Never a key.
type Status struct {
	Keys []KeyStatus `json:"keys"`
	// KeysFrom is code, the settings file or the environment.
	KeysFrom string `json:"keys_from"`
	Mode     string `json:"mode"`
	// Rules is `built-in`, the settings file's path, or `code`.
	Rules       string `json:"rules"`
	RulesDigest string `json:"rules_digest"`
	// Tables are the Unicode version and the version of the tables the text rules use.
	Tables string `json:"tables"`
}

// Revocation is a revocation notice made by Revoke: the text, its signature by the backup key, and the key it
// revokes.
type Revocation struct {
	Signed     string              `json:"signed"`
	Signatures []sigcore.Signature `json:"signatures"`
	RevokedKID string              `json:"revoked_kid"`
}

// timedMemory remembers keys with the second each was first added, in the order they were added (as a
// JavaScript Map does: setting a key again keeps its place).
type timedMemory struct {
	order []string
	at    map[string]int64
}

func newTimedMemory() *timedMemory { return &timedMemory{at: map[string]int64{}} }

func (m *timedMemory) get(key string) (int64, bool) {
	at, ok := m.at[key]
	return at, ok
}

func (m *timedMemory) set(key string, at int64) {
	if _, ok := m.at[key]; !ok {
		m.order = append(m.order, key)
	}
	m.at[key] = at
}

func (m *timedMemory) size() int { return len(m.order) }

// keep keeps only the entries for which keep returns true, in their order.
func (m *timedMemory) keep(keep func(key string, at int64) bool) {
	kept := m.order[:0]
	for _, key := range m.order {
		if keep(key, m.at[key]) {
			kept = append(kept, key)
		} else {
			delete(m.at, key)
		}
	}
	m.order = kept
}

// forget makes room: what is older than an hour goes first, then the oldest entries. What happened in the last
// hour is never forgotten for the sake of room, so an hourly count stays right.
func (m *timedMemory) forget(nowSeconds int64) {
	if m.size() < maxNotified {
		return
	}
	m.keep(func(_ string, at int64) bool { return at > nowSeconds-3600 })
	for m.size() >= maxNotified {
		delete(m.at, m.order[0])
		m.order = m.order[1:]
	}
}

// Signer is the one decision-maker. Make it with NewSigner. It is safe for use by several goroutines.
type Signer struct {
	rules          *Rules
	allowedRanges  []AddressRange
	trustedProxies int
	slots          map[sigcore.KeyRole][]sigcore.SigningKey
	keysFrom       string
	rulesName      string
	requestKey     Secret
	logger         Logger
	now            func() time.Time
	sdk            string
	approve        ApprovalCallback
	onDecision     func(DecisionRecord)
	fetch          Fetcher
	env            func(name string) (string, bool)

	// mu guards the four memories below.
	mu      sync.Mutex
	revoked map[string]bool
	// recent: requests counted against the hourly limit, each by its ID and its documents.
	recent *timedMemory
	// recentWithdrawals: the withdrawals counted in the last hour, kept apart from the requests.
	recentWithdrawals *timedMemory
	// notified: requests an approval link was sent for, by this process.
	notified *timedMemory
	// waitingForLink: requests that were told they wait for their link, with the second each was last told.
	waitingForLink *timedMemory
}

// Rules gives the settings in use.
//
//	signer.Rules().Mode // "rules"
func (s *Signer) Rules() *Rules { return s.rules }

// AllowedRanges gives the address ranges the signing route accepts, or nil for any.
//
//	ranges := signer.AllowedRanges()
func (s *Signer) AllowedRanges() []AddressRange { return s.allowedRanges }

// TrustedProxies gives how many proxies of the organisation's own stand in front of the signing route.
//
//	n := signer.TrustedProxies()
func (s *Signer) TrustedProxies() int { return s.trustedProxies }

// Logger gives the logger the signer was given, for the transports that run it.
//
//	signer.Logger().Warn("…", Fields{"code": "…"})
func (s *Signer) Logger() Logger { return s.logger }

// Fetcher gives the HTTP caller the signer was given, for the review page.
//
//	response, err := signer.Fetcher().Fetch(ctx, request)
func (s *Signer) Fetcher() Fetcher { return s.fetch }

// NowSeconds gives the Unix time in seconds, from the clock the signer was given.
//
//	now := signer.NowSeconds()
func (s *Signer) NowSeconds() int64 { return s.now().Unix() }

// HasRequestKey reports whether a request key is set, which turns the signing route on.
//
//	if signer.HasRequestKey() { … }
func (s *Signer) HasRequestKey() bool { return s.requestKey.text() != "" }

// RouteSignatureProblem checks the Clikgate-Signature header of a request to the signing route against this
// signer's request key ("" when it is good; see CheckRequestSignature). The key itself never leaves the signer.
//
//	if problem := signer.RouteSignatureProblem(body, r.Header.Get("Clikgate-Signature")); problem != "" { … }
func (s *Signer) RouteSignatureProblem(body []byte, header string) string {
	if !s.HasRequestKey() {
		return SignatureNoMatch
	}
	return CheckRequestSignature(body, header, s.requestKey.text(), s.NowSeconds())
}

// PublicKeys gives every key loaded, each once, with its role.
//
//	keys := signer.PublicKeys()
func (s *Signer) PublicKeys() []sigcore.PublicKey {
	seen := map[string]bool{}
	out := []sigcore.PublicKey{}
	for _, role := range slotRoles {
		for _, key := range s.slots[role] {
			public := key.PublicKey()
			if !seen[public.KeyID] {
				seen[public.KeyID] = true
				out = append(out, public)
			}
		}
	}
	return out
}

// SigningKeys gives the keys a document of this mode is signed with: every main key that isn't revoked, in the
// order given, then the backup key if loaded. A Test document: the test keys.
//
//	keys := signer.SigningKeys(sigcore.ModeLive)
func (s *Signer) SigningKeys(mode sigcore.Mode) []sigcore.SigningKey {
	if mode == sigcore.ModeTest {
		return append([]sigcore.SigningKey{}, s.slots[sigcore.KeyRoleTest]...)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []sigcore.SigningKey{}
	seen := map[string]bool{}
	for _, list := range [][]sigcore.SigningKey{s.slots[sigcore.KeyRoleLive], s.slots[sigcore.KeyRoleBackup]} {
		for _, key := range list {
			id := key.PublicKey().KeyID
			if !s.revoked[id] && !seen[id] {
				seen[id] = true
				out = append(out, key)
			}
		}
	}
	return out
}

// NoteRevoked notes key IDs Clikgate says are revoked. Only this signer's own main keys are affected: it stops
// signing with them and uses the backup key if it has one. A backup key is never switched off this way.
//
//	signer.NoteRevoked(lease.RevokedKeyIDs)
func (s *Signer) NoteRevoked(keyIDs []string) {
	for _, id := range keyIDs {
		mine := false
		for _, key := range s.slots[sigcore.KeyRoleLive] {
			if public := key.PublicKey(); public.KeyID == id && public.Role == sigcore.KeyRoleLive {
				mine = true
			}
		}
		s.mu.Lock()
		fresh := mine && !s.revoked[id]
		if fresh {
			s.revoked[id] = true
		}
		s.mu.Unlock()
		if !fresh {
			continue
		}
		if len(s.SigningKeys(sigcore.ModeLive)) > 0 {
			s.logger.Warn("Clikgate signing: key "+id+" is revoked; Live messages are now signed with the backup key", Fields{"code": "signing_key_revoked"})
		} else {
			s.logger.Warn("Clikgate signing: key "+id+" is revoked and no other live key is loaded. Put the backup key in CLIKGATE_SIGNING_KEY (or signing.key) on this server", Fields{"code": "signing_key_revoked"})
		}
	}
}

func (s *Signer) isRevoked(keyID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.revoked[keyID]
}

// Status gives what the signer shows of itself: key IDs, the mode and the rules. Never a key.
//
//	status := signer.Status()
//	status.KeysFrom // "the environment"
func (s *Signer) Status() Status {
	keys := []KeyStatus{}
	for _, role := range slotRoles {
		for _, key := range s.slots[role] {
			public := key.PublicKey()
			keys = append(keys, KeyStatus{KeyID: public.KeyID, Role: string(public.Role), Algorithm: string(public.Algorithm), Source: key.Source(), Revoked: s.isRevoked(public.KeyID)})
		}
	}
	return Status{Keys: keys, KeysFrom: s.keysFrom, Mode: string(s.rules.Mode), Rules: s.rulesName, RulesDigest: s.rules.Source, Tables: tables()}
}

// MarshalJSON writes the status: key IDs, never a key.
//
//	json.Marshal(signer) // {"keys":[{"key_id":"…",…}],…}
func (s *Signer) MarshalJSON() ([]byte, error) { return json.Marshal(s.Status()) }

// String gives "Signer(<status as JSON>)".
//
//	fmt.Sprint(signer) // Signer({"keys":[…],…})
func (s *Signer) String() string {
	status, _ := json.Marshal(s.Status())
	return "Signer(" + string(status) + ")"
}

// GoString is String, for %#v.
//
//	fmt.Sprintf("%#v", signer)
func (s *Signer) GoString() string { return s.String() }

// Format makes every fmt verb print String.
//
//	fmt.Sprintf("%+v", signer)
func (s *Signer) Format(state fmt.State, _ rune) { _, _ = state.Write([]byte(s.String())) }

// StartupLine gives the start-up line: signing is on, which keys (by key ID, never the key) and which rules.
// transport says how requests arrive: `outgoing connection`, `signing route`, or `outgoing connection and signing
// route`; "" leaves it out.
//
//	signer.StartupLine("outgoing connection")
//	// "Clikgate signing is on: live key njqw… (secret key), no backup key, no test key; keys from code; …"
func (s *Signer) StartupLine(transport string) string {
	part := func(role sigcore.KeyRole) string {
		keys := s.slots[role]
		if len(keys) == 0 {
			return "no " + string(role) + " key"
		}
		out := ""
		for i, key := range keys {
			if i > 0 {
				out += ", "
			}
			out += string(role) + " key " + key.PublicKey().KeyID + " (" + key.Source() + ")"
		}
		return out
	}
	line := "Clikgate signing is on: " + part(sigcore.KeyRoleLive) + ", " + part(sigcore.KeyRoleBackup) + ", " + part(sigcore.KeyRoleTest) +
		"; keys from " + s.keysFrom + "; rules " + s.rulesName + "; mode " + string(s.rules.Mode)
	if transport == "" {
		return line
	}
	return line + "; " + transport
}

// Announce logs the start-up line, and the warnings a set-up carries: automatic mode, app pages left open, a
// wildcard without link domains. Whatever starts the signer calls it once per process, when the first way for
// requests to arrive starts.
//
//	signer.Announce("outgoing connection")
func (s *Signer) Announce(transport string) {
	s.logger.Info(s.StartupLine(transport), Fields{"code": "signing_on"})
	if s.rules.Mode == ModeAutomatic {
		s.logger.Warn(AutomaticWarning, Fields{"code": "signing_automatic_mode"})
		return
	}
	if len(s.rules.App.Paths) == 0 && s.rules.App.OtherPaths == "allow" {
		s.logger.Warn(OpenPathsWarning, Fields{"code": "signing_app_paths_open"})
	}
	wildcard := false
	for _, domain := range s.rules.Web.Domains {
		if domain.Subdomains {
			wildcard = true
		}
	}
	if len(s.rules.Web.LinkDomains) == 0 && wildcard {
		s.logger.Warn(WildcardWarning, Fields{"code": "signing_wildcard_without_link_domains"})
	}
}

func (s *Signer) info() SignerInfo {
	return SignerInfo{Core: CoreVersion, SDK: s.sdk, Mode: s.rules.Mode, Rules: s.rules.Source, Tables: tables()}
}

func (s *Signer) refused(id string, found []textrules.Reason) *Response {
	if len(found) > textrules.MaxReasons {
		found = found[:textrules.MaxReasons]
	}
	return &Response{Protocol: Protocol, ID: id, Status: StatusRefused, Reasons: found, Signer: s.info()}
}

func refuse(s *Signer, id string, reason textrules.Reason) *Response {
	return s.refused(id, []textrules.Reason{reason})
}

func (s *Signer) record(request *Request, response *Response) {
	record := DecisionRecord{RequestID: response.ID, Status: response.Status, ReasonCodes: []string{}, KeyIDs: []string{}}
	publisherID := ""
	if request != nil {
		record.Purpose, record.Mode, record.OrganizationID = request.Purpose, string(request.Mode), request.OrganizationID
		record.Publisher = request.Publisher.Email
		if record.Publisher == "" {
			record.Publisher = "api_key:" + request.Publisher.APIKeyPrefix
		}
		record.Documents = len(request.Documents)
		publisherID = request.Publisher.ID
	}
	for _, reason := range response.Reasons {
		record.ReasonCodes = append(record.ReasonCodes, string(reason.Code))
	}
	for _, list := range response.Signatures {
		for _, signature := range list {
			if !contains(record.KeyIDs, signature.KID) {
				record.KeyIDs = append(record.KeyIDs, signature.KID)
			}
		}
	}
	// A log line carries internal IDs only: the publisher's email goes to OnDecision, not to the log
	s.logger.Debug("Clikgate signing: request "+record.RequestID+" "+record.Status, Fields{
		"request_id": record.RequestID, "status": record.Status, "purpose": record.Purpose, "mode": record.Mode,
		"organization_id": record.OrganizationID, "publisher": publisherID, "reason_codes": record.ReasonCodes,
		"key_ids": record.KeyIDs, "documents": record.Documents,
	})
	if s.onDecision != nil {
		s.callOnDecision(record)
	}
}

func (s *Signer) callOnDecision(record DecisionRecord) {
	defer func() {
		if recover() != nil {
			s.logger.Error("Clikgate signing: the onDecision callback threw", Fields{"code": "signing_on_decision_failed"})
		}
	}()
	s.onDecision(record)
}

// publisherAllowed applies `publishers`: roles names the roles that may publish, and the word api_key for API
// keys; email_domains names the email domains of the users who may. As soon as either is set, an API key
// publishes only when roles lists api_key.
func (s *Signer) publisherAllowed(request *Request) bool {
	roles, domains := s.rules.Publishers.Roles, s.rules.Publishers.EmailDomains
	publisher := request.Publisher
	if publisher.Type == "api_key" {
		if roles == nil {
			return domains == nil
		}
		return contains(roles, "api_key")
	}
	// The word api_key in the list stands for API keys: a user whose role has that name is not let in by it
	if roles != nil && (publisher.Role == "api_key" || !contains(roles, publisher.Role)) {
		return false
	}
	if domains != nil {
		// The part after the "@", with A to Z as a to z and nothing else changed: never Go's case mapping
		email := sigcore.ASCIILower(publisher.Email)
		at := -1
		for i := len(email) - 1; i >= 0; i-- {
			if email[i] == '@' {
				at = i
				break
			}
		}
		return contains(domains, email[at+1:])
	}
	return true
}

// withinLimit applies the hourly limit. It counts requests, not offers: a request that was counted, or that comes
// back with this signer's own state token because it is waiting for approval, is never counted again. A request
// is its ID together with its documents: whoever sends the requests chooses the ID.
//
// Withdrawals that would be signed have a count of their own, beside the count of all requests.
func (s *Signer) withinLimit(request *Request, digest string, nowSeconds int64, waiting, withdrawal bool) bool {
	limit, recent := s.rules.Limits.RequestsPerHour, s.recent
	if withdrawal {
		limit, recent = s.rules.Limits.WithdrawalsPerHour, s.recentWithdrawals
	}
	if limit == 0 {
		return true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	// The oldest first: drop what was first seen an hour ago or more, up to the first that wasn't
	stillCounting := false
	recent.keep(func(_ string, seen int64) bool {
		if seen > nowSeconds-3600 {
			stillCounting = true
		}
		return stillCounting
	})
	key := request.ID + ":" + digest
	if _, counted := recent.get(key); waiting || counted {
		return true
	}
	if recent.size() >= limit {
		return false
	}
	recent.set(key, nowSeconds)
	return true
}

func problemReason(problem *sigcore.DocumentProblem, index int) textrules.Reason {
	where := textrules.Where{Document: &index, Path: problem.Path}
	switch problem.Code {
	case sigcore.ProblemNotCanonical:
		return textrules.Reasons.NotCanonical(where)
	case sigcore.ProblemUnsupportedDocument:
		return textrules.Reasons.UnsupportedDocument(where)
	}
	return textrules.Reasons.InvalidDocument(where)
}

// Handle decides one signing request, as sigcore.ParseJSON read it: checks it, applies the rules and, in approval
// mode, the approval; then signs every document with every key for its mode, or says why not. Every problem with
// the request is an answer (refused); the error is only an *UnavailableError, when a key couldn't sign, and then
// nothing is answered and Clikgate offers the request again.
//
// TypeScript: Signer.handle.
//
//	value, err := sigcore.ParseJSON(body)
//	response, err := signer.Handle(ctx, value, HandleOptions{})
func (s *Signer) Handle(ctx context.Context, value any, options HandleOptions) (*Response, error) {
	read := ReadRequest(value)
	if !read.OK {
		response := refuse(s, read.ID, read.Reason)
		s.record(nil, response)
		return response, nil
	}
	response, err := s.decide(ctx, read.Request, options)
	if err != nil {
		return nil, err
	}
	s.record(read.Request, response)
	return response, nil
}

func modeIn(modes []sigcore.Mode, mode sigcore.Mode) bool {
	for _, item := range modes {
		if item == mode {
			return true
		}
	}
	return false
}

// checkDocuments runs step 7 of SPEC 8 for every document, until there are 20 reasons.
func (s *Signer) checkDocuments(request *Request, now int64, enforce bool) ([]textrules.Reason, *Response) {
	found := []textrules.Reason{}
	if request.Purpose == PurposeSettings {
		// One settings document for the organisation and mode
		if len(request.Documents) != 1 {
			return nil, refuse(s, request.ID, textrules.Reasons.InvalidRequest())
		}
		d, problem := sigcore.ReadSettingsDocument(request.Documents[0])
		zero := 0
		at := func(path string) textrules.Where { return textrules.Where{Document: &zero, Path: &path} }
		most := s.rules.Delivery
		switch {
		case problem != nil:
			found = append(found, problemReason(problem, 0))
		case d.Org != request.OrganizationID:
			found = append(found, textrules.Reasons.OrganizationMismatch(at("/org")))
		case d.Mode != request.Mode:
			found = append(found, textrules.Reasons.ModeMismatch(at("/mode")))
		case d.NotAfter <= now:
			found = append(found, textrules.Reasons.AlreadyEnded(at("/not_after")))
		// Signed settings always end. Where rules run they are signed for a limited time, like a message
		case enforce && d.NotAfter-now > int64(s.rules.Limits.MaxDays)*86_400+sigcore.ClockSeconds:
			found = append(found, textrules.Reasons.WindowTooLong(at("/not_after"), s.rules.Limits.MaxDays))
		default:
			// The ceilings of the settings file apply in every mode, automatic included
			limits := d.Settings.Limits
			if limits.PerDay > int64(most.MaxPerDay) {
				found = append(found, textrules.Reasons.LimitTooHigh(at("/settings/limits/per_day"), textrules.LimitPerDay, most.MaxPerDay))
			}
			if limits.PerWeek > int64(most.MaxPerWeek) {
				found = append(found, textrules.Reasons.LimitTooHigh(at("/settings/limits/per_week"), textrules.LimitPerWeek, most.MaxPerWeek))
			}
			if limits.OverlaysPerSession > int64(most.MaxOverlaysPerSession) {
				found = append(found, textrules.Reasons.LimitTooHigh(at("/settings/limits/overlays_per_session"), textrules.LimitOverlaysPerSession, most.MaxOverlaysPerSession))
			}
			if !d.Settings.QuietDefaults && !most.AllowQuietDefaultsOff {
				found = append(found, textrules.Reasons.QuietDefaultsRequired(at("/settings/quiet/defaults")))
			}
			// Where rules run and the file lists web domains, the signed list stays inside them. Settings that name
			// no domains allow every domain: not where the file lists the ones it allows
			if enforce && len(s.rules.Web.Domains) > 0 && d.Settings.WebDomains == nil && len(found) < textrules.MaxReasons {
				found = append(found, textrules.Reasons.AnyDomainNotAllowed(at("/settings/web_domains")))
			}
			if enforce && len(s.rules.Web.Domains) > 0 {
				for i, host := range d.Settings.WebDomains {
					if len(found) >= textrules.MaxReasons {
						break
					}
					if !textrules.DomainAllowed(host, s.rules.Web.Domains) {
						found = append(found, textrules.Reasons.DomainNotAllowed(at(sigcore.PointerIndex("/settings/web_domains", i)), host))
					}
				}
			}
		}
		return found, nil
	}
	if request.Purpose == PurposeWithdraw {
		// One notice. No rule about content applies to it: taking a message away is never refused for what the
		// message held. What it must bring is looked at once the keys are known
		if len(request.Documents) != 1 {
			return nil, refuse(s, request.ID, textrules.Reasons.InvalidRequest())
		}
		notice, problem := sigcore.ReadWithdrawalNotice(request.Documents[0])
		zero := 0
		switch {
		case problem != nil:
			found = append(found, problemReason(problem, 0))
		case notice.Org != request.OrganizationID:
			found = append(found, textrules.Reasons.OrganizationMismatch(textrules.Where{Document: &zero, Path: strPtr("/org")}))
		case notice.Mode != request.Mode:
			found = append(found, textrules.Reasons.ModeMismatch(textrules.Where{Document: &zero, Path: strPtr("/mode")}))
		}
		return found, nil
	}
	if request.Purpose == PurposeSetupCheck {
		if len(request.Documents) != 1 {
			return nil, refuse(s, request.ID, textrules.Reasons.InvalidRequest())
		}
		check, problem := sigcore.ReadSetupCheck(request.Documents[0])
		zero := 0
		switch {
		case problem != nil:
			found = append(found, problemReason(problem, 0))
		case check.Org != request.OrganizationID:
			found = append(found, textrules.Reasons.OrganizationMismatch(textrules.Where{Document: &zero, Path: strPtr("/org")}))
		case check.Mode != request.Mode:
			found = append(found, textrules.Reasons.ModeMismatch(textrules.Where{Document: &zero, Path: strPtr("/mode")}))
		}
		return found, nil
	}
	linkDomains := []string{}
	if list, ok := request.Info["link_domains"].([]any); ok {
		for _, item := range list {
			if text, ok := item.(string); ok {
				linkDomains = append(linkDomains, text)
			}
		}
	}
	limits := s.rules.Limits
	maxSeconds := int64(limits.MaxDays)*86_400 + sigcore.ClockSeconds
	maxStartSeconds := int64(limits.MaxStartDays)*86_400 + sigcore.ClockSeconds
	for index := 0; index < len(request.Documents) && len(found) < textrules.MaxReasons; index++ {
		text := request.Documents[index]
		at := func(path string) textrules.Where {
			document := index
			return textrules.Where{Document: &document, Path: strPtr(path)}
		}
		d, problem := sigcore.ReadMessageDocument(text, sigcore.DocumentRequest)
		if problem != nil {
			// A setup check where a message belongs is a request that doesn't hold together
			if kind, ok := sigcore.DocumentType(text); ok && kind == "setup_check" {
				found = append(found, textrules.Reasons.InvalidDocument(at("/type")))
			} else {
				found = append(found, problemReason(problem, index))
			}
			continue
		}
		// A published message is signed for a limited time, and not long before it starts; a preview has no
		// window of its own (the signer writes its end when it signs). Both limits leave room for clocks that differ
		windowed := enforce && d.PreviewDevice == nil
		start := now
		if d.NotBefore != nil && *d.NotBefore > now {
			start = *d.NotBefore
		}
		switch {
		case d.Org != request.OrganizationID:
			found = append(found, textrules.Reasons.OrganizationMismatch(at("/org")))
		case d.Mode != request.Mode:
			found = append(found, textrules.Reasons.ModeMismatch(at("/mode")))
		case (d.PreviewDevice != nil) != (request.Purpose == PurposePreview):
			found = append(found, textrules.Reasons.InvalidDocument(at("/preview")))
		case d.NotAfter != nil && *d.NotAfter <= now:
			found = append(found, textrules.Reasons.AlreadyEnded(at("/not_after")))
		// A signature is good for a limited time: a message with no end, or a longer one, is asked for again
		case windowed && (d.NotAfter == nil || *d.NotAfter-start > maxSeconds):
			found = append(found, textrules.Reasons.WindowTooLong(at("/not_after"), limits.MaxDays))
		// And it is not signed long before it starts: the rules that count are the ones in force near that time
		case windowed && d.NotBefore != nil && *d.NotBefore-now > maxStartSeconds:
			found = append(found, textrules.Reasons.StartTooFar(at("/not_before"), limits.MaxStartDays))
		default:
			found = append(found, CheckMessage(d, s.rules, index, enforce, CheckContext{LinkDomains: linkDomains})...)
		}
	}
	return found, nil
}

func (s *Signer) decide(ctx context.Context, request *Request, options HandleOptions) (*Response, error) {
	now := s.NowSeconds()
	enforce := s.rules.Mode != ModeAutomatic
	if request.ExpiresAt < now {
		return refuse(s, request.ID, textrules.Reasons.RequestExpired()), nil
	}
	if s.rules.Organization != "" && request.OrganizationID != s.rules.Organization {
		return refuse(s, request.ID, textrules.Reasons.OrganizationMismatch(textrules.Where{})), nil
	}
	if options.Modes != nil && !modeIn(options.Modes, request.Mode) {
		return refuse(s, request.ID, textrules.Reasons.ModeNotServed(string(request.Mode))), nil
	}
	// Who may publish is a rule about messages and settings. A setup check has no publisher, and a withdrawal only
	// ever takes a message away
	if enforce && request.Purpose != PurposeSetupCheck && request.Purpose != PurposeWithdraw && !s.publisherAllowed(request) {
		return refuse(s, request.ID, textrules.Reasons.PublisherNotAllowed()), nil
	}
	keys := s.SigningKeys(request.Mode)
	digest := sigcore.DocumentsDigest(request.Documents)
	heldAlready := IsHeldAlready(request, digest, keys)
	if !s.withinLimit(request, digest, now, heldAlready, false) {
		return refuse(s, request.ID, textrules.Reasons.RateLimited()), nil
	}

	found, early := s.checkDocuments(request, now, enforce)
	if early != nil {
		return early, nil
	}
	if len(found) > 0 {
		return s.refused(request.ID, found), nil
	}

	if len(keys) == 0 {
		revoked := false
		if request.Mode == sigcore.ModeLive {
			for _, key := range s.slots[sigcore.KeyRoleLive] {
				if s.isRevoked(key.PublicKey().KeyID) {
					revoked = true
				}
			}
		}
		if revoked {
			return refuse(s, request.ID, textrules.Reasons.SigningKeyRevoked()), nil
		}
		return refuse(s, request.ID, textrules.Reasons.NoKeyForMode(string(request.Mode))), nil
	}

	if request.Purpose == PurposeWithdraw {
		// A notice is signed only for a message this signer signed, up to the version it signed: whoever sends the
		// requests can't take away a version that was never published, or the ones still to come. In every mode
		notice, problem := sigcore.ReadWithdrawalNotice(request.Documents[0])
		if problem != nil || !WithdrawsWhatWasSigned(request, notice, publicKeysOf(keys)) {
			return refuse(s, request.ID, textrules.Reasons.WithdrawalNotProven()), nil
		}
		// And only so many an hour
		if !s.withinLimit(request, digest, now, heldAlready, true) {
			return refuse(s, request.ID, textrules.Reasons.RateLimited()), nil
		}
	}

	// What waits for a person: Live messages and Live settings; previews in a Live app unless the settings say
	// otherwise; Test messages and Test settings only when the settings ask for it. A withdrawal waits only where
	// the settings ask for that
	waits := request.Purpose != PurposePreview || s.rules.Approval.LivePreviews
	if request.Mode == sigcore.ModeTest {
		waits = s.rules.Approval.TestMessages
	}
	// A renewal of what this signer signed, with nothing changed but its end, was approved when it was first
	// signed: nobody is asked again, unless the settings want a person every time
	renewal := s.rules.Mode == ModeApproval && waits && s.rules.Approval.RenewUnchanged && RenewsWhatWasSigned(request, publicKeysOf(keys), now)
	if renewal {
		// The request's ID and nothing of its documents or of a key
		s.logger.Info("Clikgate signing: request "+request.ID+" is a renewal of unchanged content and was signed without a second approval", Fields{"code": "signing_renewed_unchanged", "request_id": request.ID})
	}
	if s.rules.Mode == ModeApproval && request.Purpose != PurposeSetupCheck && (request.Purpose != PurposeWithdraw || s.rules.Approval.Withdrawals) && waits && !renewal {
		if response, err := s.approval(ctx, request, digest, keys, now); response != nil || err != nil {
			return response, err
		}
	}
	return s.sign(ctx, request, keys)
}

// approval runs the approval step. It returns nil, nil when the request was approved and goes on to signing.
func (s *Signer) approval(ctx context.Context, request *Request, digest string, keys []sigcore.SigningKey, now int64) (*Response, error) {
	outcome, err := ApprovalStep(ctx, &ApprovalContext{
		Request:      request,
		Digest:       digest,
		Keys:         keys,
		NowSeconds:   now,
		TimeoutHours: s.rules.Approval.TimeoutHours,
		Callback:     s.approve,
		Webhook:      s.rules.Approval.Webhook,
		Links:        s.rules.Approval.Links,
		Secret:       s.env,
		Fetch:        s.fetch,
		Warn: func(code, message string) {
			// A request that waits for its link is offered again every minute: it is told once an hour
			if code == "approval_links_limit" {
				key := request.ID + ":" + digest
				s.mu.Lock()
				told, seen := s.waitingForLink.get(key)
				if seen && told > now-3600 {
					s.mu.Unlock()
					return
				}
				s.waitingForLink.forget(now)
				s.waitingForLink.set(key, now)
				s.mu.Unlock()
			}
			s.logger.Warn("Clikgate signing: "+message, Fields{"code": code})
		},
		Notified: &linkMemory{signer: s},
	})
	if err != nil {
		return nil, s.unavailable(request, err)
	}
	switch outcome.Outcome {
	case OutcomeRefused:
		return refuse(s, request.ID, textrules.Reasons.RefusedByApprover()), nil
	case OutcomeTimedOut:
		return refuse(s, request.ID, textrules.Reasons.ApprovalTimedOut()), nil
	case OutcomeHeld:
		return &Response{
			Protocol:    Protocol,
			ID:          request.ID,
			Status:      StatusHeld,
			Hold:        &Hold{Code: "waiting_for_approval", Message: "Waiting for approval in your organisation's system", RetryAfter: outcome.RetryAfter},
			SignerState: outcome.State,
			Signer:      s.info(),
		}, nil
	}
	return nil, nil
}

// linkMemory is the signer's NotifiedMemory: the requests this process sent a link for.
type linkMemory struct {
	signer *Signer
}

func (m *linkMemory) Has(key string) bool {
	m.signer.mu.Lock()
	defer m.signer.mu.Unlock()
	_, ok := m.signer.notified.get(key)
	return ok
}

func (m *linkMemory) Add(key string, nowSeconds int64) {
	m.signer.mu.Lock()
	defer m.signer.mu.Unlock()
	m.signer.notified.forget(nowSeconds)
	m.signer.notified.set(key, nowSeconds)
}

func (m *linkMemory) SentInTheLastHour(nowSeconds int64) int {
	m.signer.mu.Lock()
	defer m.signer.mu.Unlock()
	count := 0
	for _, at := range m.signer.notified.at {
		if at > nowSeconds-3600 {
			count++
		}
	}
	return count
}

// unavailable logs that a key couldn't sign and gives the error for it.
func (s *Signer) unavailable(request *Request, err error) error {
	why := Redact(err.Error())
	s.logger.Error("Clikgate signing: request "+request.ID+" could not be signed: "+why, Fields{"code": "signing_failed", "request_id": request.ID})
	return &UnavailableError{Message: why}
}

// sign signs every document with every key. A preview lasts half an hour from the moment it is signed, however
// long it waited for a person: its end is written now, into the text that is signed, and the answer carries that
// text.
func (s *Signer) sign(ctx context.Context, request *Request, keys []sigcore.SigningKey) (*Response, error) {
	purpose := sigcore.PurposeInAppMessage
	switch request.Purpose {
	case PurposeSetupCheck:
		purpose = sigcore.PurposeSetupCheck
	case PurposeSettings:
		purpose = sigcore.PurposeInAppSettings
	case PurposeWithdraw:
		purpose = sigcore.PurposeWithdrawal
	}
	preview := request.Purpose == PurposePreview
	documents := request.Documents
	if preview {
		end := s.NowSeconds() + sigcore.PreviewSeconds
		documents = make([]string, len(request.Documents))
		for i, text := range request.Documents {
			signed, err := sigcore.PreviewWithEnd(text, end)
			if err != nil {
				return nil, err
			}
			documents[i] = signed
		}
	}
	signatures := make([][]sigcore.Signature, 0, len(documents))
	for _, text := range documents {
		forDocument := make([]sigcore.Signature, 0, len(keys))
		for _, key := range keys {
			signature, err := sigcore.SignDocument(ctx, key, purpose, []byte(text))
			if err != nil {
				// The key (a vault, usually) couldn't sign. That is not a refusal: the request stays open and is
				// tried again
				return nil, s.unavailable(request, err)
			}
			forDocument = append(forDocument, signature)
		}
		signatures = append(signatures, forDocument)
	}
	response := &Response{Protocol: Protocol, ID: request.ID, Status: StatusSigned, Signatures: signatures, Signer: s.info()}
	if preview {
		response.SignedDocuments = documents
	}
	return response, nil
}

// Revoke revokes the main key (which must be "live"): it makes a revocation notice for it, signed with the backup
// key, and from then on signs Live messages with the backup key in this process. With several main keys loaded it
// is the first one that isn't revoked yet. organization is the organisation the notice is for; "" takes the
// settings' `organization`. The notice must reach Clikgate (the SDK's revoke sends it), and the other servers need
// the backup key in their `key` slot. This can't be undone.
//
// TypeScript: Signer.revoke.
//
//	notice, err := signer.Revoke(ctx, "live", "org_123")
func (s *Signer) Revoke(ctx context.Context, which string, organization string) (*Revocation, error) {
	if which != "live" {
		return nil, newConfigError(CodeKeyInvalid, "Only the main key can be revoked: revoke('live')")
	}
	org := organization
	if org == "" {
		org = s.rules.Organization
	}
	if org == "" {
		return nil, newConfigError(CodeRulesInvalid, `Give your organisation ID: revoke('live', 'org_…'), or set "organization" in the signing settings`)
	}
	backups := s.slots[sigcore.KeyRoleBackup]
	if len(backups) == 0 {
		return nil, newConfigError(CodeNoKeys, "Revoking needs the backup key: set CLIKGATE_SIGNING_BACKUP_KEY (or signing.backup_key) where you run this")
	}
	backup := backups[0]
	var target sigcore.SigningKey
	for _, key := range s.slots[sigcore.KeyRoleLive] {
		if public := key.PublicKey(); public.Role == sigcore.KeyRoleLive && !s.isRevoked(public.KeyID) {
			target = key
			break
		}
	}
	if target == nil {
		return nil, newConfigError(CodeNoKeys, "There is no main key loaded here to revoke")
	}
	targetID := target.PublicKey().KeyID
	signed, err := sigcore.WriteRevocationNotice(org, targetID, s.NowSeconds())
	if err != nil {
		return nil, err
	}
	signature, err := sigcore.SignDocument(ctx, backup, sigcore.PurposeRevocation, []byte(signed))
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.revoked[targetID] = true
	s.mu.Unlock()
	s.logger.Warn("Clikgate signing: key "+targetID+" is revoked. Live messages are now signed with the backup key "+backup.PublicKey().KeyID+". On every signing server, put the backup key in CLIKGATE_SIGNING_KEY (or signing.key)", Fields{"code": "signing_key_revoked"})
	return &Revocation{Signed: signed, Signatures: []sigcore.Signature{signature}, RevokedKID: targetID}, nil
}

// SETTING UP

// loaded is what the options, the settings file and the environment give before any key is made.
type loaded struct {
	slots     map[sigcore.KeyRole][]KeyInput
	keysFrom  string
	rules     *Rules
	rulesName string
}

func readRules(options *Options) (*Rules, string, error) {
	if options.Rules != nil {
		if options.Rules.Source == "built-in" {
			return options.Rules, "built-in", nil
		}
		return options.Rules, "code", nil
	}
	if options.RulesSettings != nil {
		rules, err := LoadRules(options.RulesSettings)
		if err != nil {
			return nil, "", rulesProblem(err)
		}
		return rules, "code", nil
	}
	path := options.RulesPath
	if path == "" {
		path = options.env(EnvRules)
	}
	if path == "" {
		return DefaultRules(), "built-in", nil
	}
	read := options.ReadFile
	if read == nil {
		read = os.ReadFile
	}
	// The file's bytes, so that a file that isn't UTF-8 stops the load instead of being read with repairs
	content, err := read(path)
	if err != nil {
		return nil, "", newConfigError(CodeRulesInvalid, "The signing settings file can't be read: "+path)
	}
	rules, err := ParseRules(content)
	if err != nil {
		return nil, "", rulesProblem(err)
	}
	// The file was read and is a settings file: its path is shown whole. A path is not a secret
	return rules, RedactKeys(path), nil
}

func rulesProblem(err error) error {
	if problem, ok := err.(*RulesError); ok {
		return newConfigError(CodeRulesInvalid, problem.Message)
	}
	return err
}

// load reads the rules and finds where the keys come from. It gives nil when there are no keys anywhere.
func load(options *Options) (*loaded, error) {
	rules, rulesName, err := readRules(options)
	if err != nil {
		return nil, err
	}
	count := func(slots map[sigcore.KeyRole][]KeyInput) int {
		return len(slots[sigcore.KeyRoleLive]) + len(slots[sigcore.KeyRoleBackup]) + len(slots[sigcore.KeyRoleTest])
	}
	// First match wins, and sources are never mixed: keys in code, then the settings file's, then the environment's
	result := &loaded{rules: rules, rulesName: rulesName}
	inCode := map[sigcore.KeyRole][]KeyInput{sigcore.KeyRoleLive: expand(options.Key), sigcore.KeyRoleBackup: expand(options.BackupKey), sigcore.KeyRoleTest: expand(options.TestKey)}
	switch {
	case count(inCode) > 0:
		result.slots, result.keysFrom = inCode, KeysFromCode
	case rules.Keys != nil && len(rules.Keys.Live)+len(rules.Keys.Backup)+len(rules.Keys.Test) > 0:
		result.slots = map[sigcore.KeyRole][]KeyInput{
			sigcore.KeyRoleLive:   textsAsInputs(rules.Keys.Live),
			sigcore.KeyRoleBackup: textsAsInputs(rules.Keys.Backup),
			sigcore.KeyRoleTest:   textsAsInputs(rules.Keys.Test),
		}
		result.keysFrom = KeysFromSettingsFile
	default:
		result.slots = map[sigcore.KeyRole][]KeyInput{
			sigcore.KeyRoleLive:   textsAsInputs(SplitKeyList(options.env(EnvKey))),
			sigcore.KeyRoleBackup: textsAsInputs(SplitKeyList(options.env(EnvBackupKey))),
			sigcore.KeyRoleTest:   textsAsInputs(SplitKeyList(options.env(EnvTestKey))),
		}
		result.keysFrom = KeysFromEnvironment
	}
	if count(result.slots) == 0 {
		return nil, nil
	}
	return result, nil
}

func allowedRanges(options *Options) ([]AddressRange, error) {
	given := options.AllowedIPs
	if given == nil {
		given = SplitKeyList(options.env(EnvAllowedIPs))
	}
	if len(given) == 0 {
		return nil, nil
	}
	out := make([]AddressRange, 0, len(given))
	for _, item := range given {
		r, ok := ReadAddressRange(item)
		if !ok {
			return nil, newConfigError(CodeAllowedIPsInvalid, `signing.allowed_ips: "`+item+`" isn't an address or a range such as 203.0.113.0/24`)
		}
		out = append(out, r)
	}
	return out, nil
}

var requestKeyShape = regexp.MustCompile(`^cgrk_[a-z2-7]{52}$`)

func requestKey(options *Options) (Secret, error) {
	key := options.RequestKey
	if !key.Given() {
		key = NewSecret(options.env(EnvRequestKey))
	}
	if key.text() == "" {
		return Secret{}, nil
	}
	if !requestKeyShape.MatchString(key.text()) {
		return Secret{}, newConfigError(CodeRequestKeyInvalid, `signing.request_key must be the request key from Settings › Signing (it starts with "cgrk" and an underscore)`)
	}
	return key, nil
}

var oneDigit = regexp.MustCompile(`^[0-9]$`)

// trustedProxies: the option, else CLIKGATE_SIGNING_TRUSTED_PROXIES. Anything but 0 to 9 is 0.
func trustedProxies(options *Options) int {
	if options.TrustedProxies != nil {
		if n := *options.TrustedProxies; n >= 0 && n <= 9 {
			return n
		}
		return 0
	}
	text := options.env(EnvTrustedProxies)
	if !oneDigit.MatchString(text) {
		return 0
	}
	return int(text[0] - '0')
}

func approvalReady(rules *Rules, options *Options) error {
	if rules.Mode == ModeApproval && options.Approve == nil && rules.Approval.Webhook == nil && rules.Approval.Links == nil {
		return newConfigError(CodeApprovalNotSetUp, `Approval mode needs a way to ask your people: signing.approve in code, or "approval.webhook" or "approval.links" in the signing settings`)
	}
	return nil
}

// CheckOptions checks everything about the signing set-up that can be checked without the network: key text and
// slots, the settings file, the request key, the address list. It returns a *ConfigError, or false when signing
// is off (no keys, or Disabled).
//
// TypeScript: checkSignerOptions.
//
//	on, err := CheckOptions(options)
func CheckOptions(options Options) (bool, error) {
	if options.Disabled {
		return false, nil
	}
	found, err := load(&options)
	if err != nil || found == nil {
		return false, err
	}
	for _, role := range slotRoles {
		for _, input := range found.slots[role] {
			if _, err := localKey(input, role); err != nil {
				return false, err
			}
		}
	}
	if _, err := allowedRanges(&options); err != nil {
		return false, err
	}
	if _, err := requestKey(&options); err != nil {
		return false, err
	}
	if err := approvalReady(found.rules, &options); err != nil {
		return false, err
	}
	return true, nil
}

// NewSigner makes the signer from the options, the settings file and the environment. It returns nil, nil when
// signing is off: no keys anywhere, or Disabled. It returns a *ConfigError for a set-up that can't work. Keys in a
// key vault are loaded here, through options.Vault, so ctx bounds those calls.
//
// Keys come from one place only, the first that has any: the options, the settings file's `keys`, the
// environment (CLIKGATE_SIGNING_KEY, CLIKGATE_SIGNING_BACKUP_KEY, CLIKGATE_SIGNING_TEST_KEY).
//
// TypeScript: createSigner.
//
//	signer, err := NewSigner(ctx, Options{Key: []KeyInput{KeyText(os.Getenv("MY_KEY"))}})
//	if err != nil { … a set-up problem … }
//	if signer == nil { … signing is off … }
func NewSigner(ctx context.Context, options Options) (*Signer, error) {
	if options.Disabled {
		return nil, nil
	}
	found, err := load(&options)
	if err != nil || found == nil {
		return nil, err
	}
	ranges, err := allowedRanges(&options)
	if err != nil {
		return nil, err
	}
	routeKey, err := requestKey(&options)
	if err != nil {
		return nil, err
	}
	if err := approvalReady(found.rules, &options); err != nil {
		return nil, err
	}
	slots := map[sigcore.KeyRole][]sigcore.SigningKey{}
	for _, role := range slotRoles {
		for _, input := range found.slots[role] {
			key, err := localKey(input, role)
			if err != nil {
				return nil, err
			}
			if key == nil {
				if key, err = vaultKey(ctx, options.Vault, input.text.value(), role); err != nil {
					return nil, err
				}
			}
			public := key.PublicKey()
			duplicate := false
			for _, item := range slots[role] {
				if item.PublicKey().KeyID == public.KeyID {
					duplicate = true
				}
			}
			if duplicate {
				continue
			}
			// A listed key is listed with its role: a key listed as a test key can't be loaded as a live one
			if listed := found.rules.PublicKeys; len(listed) > 0 {
				ok := false
				for _, item := range listed {
					if item.KeyID == public.KeyID && item.Role == public.Role {
						ok = true
					}
				}
				if !ok {
					return nil, newConfigError(CodeKeyNotListed, "signing."+slotName[role]+": key "+public.KeyID+` isn't one of "public_keys" in the signing settings as a `+string(public.Role)+" key")
				}
			}
			slots[role] = append(slots[role], key)
		}
	}
	signer := &Signer{
		rules:             found.rules,
		allowedRanges:     ranges,
		trustedProxies:    trustedProxies(&options),
		slots:             slots,
		keysFrom:          found.keysFrom,
		rulesName:         found.rulesName,
		requestKey:        routeKey,
		logger:            options.Logger,
		now:               options.Now,
		sdk:               options.SDK,
		approve:           options.Approve,
		onDecision:        options.OnDecision,
		fetch:             options.Fetch,
		env:               options.Env,
		revoked:           map[string]bool{},
		recent:            newTimedMemory(),
		recentWithdrawals: newTimedMemory(),
		notified:          newTimedMemory(),
		waitingForLink:    newTimedMemory(),
	}
	if signer.logger == nil {
		signer.logger = NewSlogLogger(nil)
	}
	if signer.now == nil {
		signer.now = time.Now
	}
	if signer.sdk == "" {
		signer.sdk = "clikgate-signing/" + CoreVersion
	}
	if signer.fetch == nil {
		signer.fetch = NewStandardFetcher()
	}
	if signer.env == nil {
		signer.env = os.LookupEnv
	}
	return signer, nil
}
