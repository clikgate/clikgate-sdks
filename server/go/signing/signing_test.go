package signing

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go/api"
	"github.com/clikgate/clikgate-go/internal/lease"
	"github.com/clikgate/clikgate-go/signing/internal/engine"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
	"github.com/clikgate/clikgate-go/signing/internal/transport"
)

const (
	testNow    = 1796083260
	testOrg    = "org_01JE0000000000000000000000"
	requestKey = "cgrk_a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2"
)

// testKey is one key of keys.json as text, with its key ID.
type testKey struct {
	text, hex, keyID string
}

func vectorKey(t *testing.T, name string) testKey {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "conformance", "vectors", "signing", "keys.json"))
	if err != nil {
		t.Fatal("cannot read keys.json")
	}
	var file struct {
		Keys []struct {
			Name        string   `json:"name"`
			Role        string   `json:"role"`
			Algorithm   string   `json:"algorithm"`
			SecretHex   string   `json:"secret_hex"`
			SecretParts []string `json:"secret_parts"`
		} `json:"keys"`
	}
	if json.Unmarshal(data, &file) != nil {
		t.Fatal("cannot decode keys.json")
	}
	for _, item := range file.Keys {
		if item.Name == name {
			raw, _ := hex.DecodeString(item.SecretHex)
			secret, err := sigcore.MakeSecretKey(sigcore.KeyRole(item.Role), sigcore.KeyAlgorithm(item.Algorithm), raw)
			if err != nil {
				t.Fatalf("vector key %s doesn't read", name)
			}
			local, err := sigcore.LocalSigningKey(secret)
			if err != nil {
				t.Fatalf("vector key %s can't sign", name)
			}
			return testKey{text: strings.Join(item.SecretParts, ""), hex: item.SecretHex, keyID: local.PublicKey().KeyID}
		}
	}
	t.Fatalf("no vector key %s", name)
	return testKey{}
}

// env is an environment for tests; it records which variables were read.
type env struct {
	mu     sync.Mutex
	values map[string]string
	read   []string
}

func (e *env) lookup(name string) (string, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.read = append(e.read, name)
	value, ok := e.values[name]
	return value, ok
}

// logs collects slog lines as text, at every level.
type logs struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (l *logs) Write(p []byte) (int, error) {
	_, _ = collected.Write(p)
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.Write(p)
}

func (l *logs) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.String()
}

func (l *logs) logger() *slog.Logger {
	return slog.New(slog.NewTextHandler(l, &slog.HandlerOptions{Level: slog.LevelDebug}))
}

// fixedClock never waits for real: Sleep returns at once (or when the context ends).
type fixedClock struct{}

func (fixedClock) Now() time.Time { return time.Unix(testNow, 0) }
func (fixedClock) Sleep(ctx context.Context, d time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(time.Millisecond):
		return nil
	}
}

// requester stands in for the SDK's request function.
type requester struct {
	mu     sync.Mutex
	paths  []string
	answer func(call *api.Call) (*api.Result, error)
}

func (r *requester) Do(_ context.Context, call *api.Call) (*api.Result, error) {
	r.mu.Lock()
	r.paths = append(r.paths, call.Method+" "+call.Path)
	r.mu.Unlock()
	if r.answer == nil {
		return &api.Result{Status: 200, Body: []byte(`{"requests":[],"revoked_key_ids":[]}`)}, nil
	}
	return r.answer(call)
}

func connection(log *logs, r *requester) Connection {
	if r == nil {
		r = &requester{}
	}
	return Connection{Requester: r, APIMode: "live", Logger: log.logger(), StartupLogger: log.logger(), Clock: fixedClock{}, SDK: "clikgate-go/test"}
}

func noEnv(string) (string, bool) { return "", false }

func TestWithoutKeysSigningIsOffAndDoesNothing(t *testing.T) {
	var log logs
	r := &requester{}
	before := runtime.NumGoroutine()
	s, err := New(context.Background(), Options{Env: noEnv}, connection(&log, r))
	if err != nil || s.Enabled() || s.Status() != nil {
		t.Fatal("signing is not off without keys")
	}
	s.Start()
	if runtime.NumGoroutine() > before {
		t.Errorf("signing off started a goroutine")
	}
	if len(r.paths) != 0 || log.String() != "" {
		t.Errorf("signing off made a call or logged a line")
	}
	// The route still answers: 503 signing_off to a POST, 405 to anything else
	for method, want := range map[string]int{"POST": 503, "GET": 405} {
		recorder := httptest.NewRecorder()
		s.Handler().ServeHTTP(recorder, httptest.NewRequest(method, "/clikgate/sign", strings.NewReader("{}")))
		if recorder.Code != want || recorder.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s to the route of signing off: %d", method, recorder.Code)
		}
		if method == "POST" && !strings.Contains(recorder.Body.String(), `"code":"signing_off"`) {
			t.Errorf("the route doesn't say signing is off")
		}
		if method == "GET" && recorder.Header().Get("Allow") != "POST" {
			t.Errorf("405 without Allow: POST")
		}
	}
	recorder := httptest.NewRecorder()
	s.ApprovalsHandler().ServeHTTP(recorder, httptest.NewRequest("GET", "/approvals", nil))
	if recorder.Code != 503 {
		t.Errorf("the review page of signing off answered %d", recorder.Code)
	}
	var problem *ConfigError
	if _, err := s.Revoke(context.Background(), "live", ""); !errors.As(err, &problem) || problem.Code != CodeNoKeys {
		t.Errorf("revoke with signing off is not signing_no_keys")
	}
	if err := s.Stop(context.Background()); err != nil {
		t.Errorf("stopping signing off failed")
	}
	// The zero value and Off are off too
	if Off().Enabled() || (&Signing{}).Enabled() {
		t.Errorf("Off is on")
	}
}

func TestEnabledFalseKeepsSigningOff(t *testing.T) {
	var log logs
	off := false
	s, err := New(context.Background(), Options{Key: SecretText(vectorKey(t, "ed25519 live key 1").text), Enabled: &off, Env: noEnv}, connection(&log, nil))
	if err != nil || s.Enabled() {
		t.Errorf("Enabled false didn't keep signing off")
	}
}

func TestKeysInCodeWinAndTheEnvironmentIsReadOnlyWithout(t *testing.T) {
	var log logs
	live := vectorKey(t, "ed25519 live key 1")
	e := &env{values: map[string]string{"CLIKGATE_SIGNING_KEY": live.text}}
	fromEnv, err := New(context.Background(), Options{Env: e.lookup}, connection(&log, nil))
	if err != nil || !fromEnv.Enabled() || fromEnv.Status().KeysFrom != "the environment" {
		t.Fatal("keys in the environment didn't turn signing on")
	}
	e2 := &env{values: map[string]string{"CLIKGATE_SIGNING_KEY": "not a key"}}
	inCode, err := New(context.Background(), Options{Key: SecretText(live.text), Env: e2.lookup}, connection(&log, nil))
	if err != nil || inCode.Status().KeysFrom != "code" {
		t.Fatal("keys in code didn't win")
	}
	for _, name := range e2.read {
		if strings.HasPrefix(name, "CLIKGATE_SIGNING_") && strings.HasSuffix(name, "_KEY") && name != "CLIKGATE_SIGNING_REQUEST_KEY" {
			t.Errorf("%s was read although keys were given in code", name)
		}
	}
	// The typed form, and the text form with several keys
	typed, err := New(context.Background(), Options{KeyList: []KeyInput{KeyText(live.text)}, TestKey: SecretText(vectorKey(t, "ed25519 test key 1").text), Env: noEnv}, connection(&log, nil))
	if err != nil || len(typed.Status().Keys) != 2 {
		t.Errorf("the typed key options were not loaded")
	}
}

func TestConfigurationProblemsAreErrorsOfNewWithoutTheKey(t *testing.T) {
	var log logs
	live := vectorKey(t, "ed25519 live key 1")
	testKey := vectorKey(t, "ed25519 test key 1")
	nine := 12
	cases := []struct {
		name    string
		options Options
		code    string
	}{
		{"not a key", Options{Key: SecretText("cgsk_live_nonsense" + live.text[20:])}, CodeKeyInvalid},
		{"a test key in the main slot", Options{Key: SecretText(testKey.text)}, CodeKeyWrongSlot},
		{"a request key of the wrong shape", Options{Key: SecretText(live.text), RequestKey: SecretText("cgrk_short")}, CodeRequestKeyInvalid},
		{"an address list that isn't one", Options{Key: SecretText(live.text), AllowedIPs: []string{"203.0.113.0/99"}}, CodeAllowedIPsInvalid},
		{"approval without a way to ask", Options{Key: SecretText(live.text), RulesSettings: map[string]any{"mode": "approval"}}, CodeApprovalNotSetUp},
		{"settings that aren't", Options{Key: SecretText(live.text), RulesSettings: map[string]any{"mode": "sometimes"}}, CodeRulesInvalid},
		{"a settings file that isn't there", Options{Key: SecretText(live.text), Rules: filepath.Join(t.TempDir(), "missing.yaml")}, CodeRulesInvalid},
		{"proxies out of range", Options{Key: SecretText(live.text), TrustedProxies: &nine}, CodeInvalidOption},
	}
	for _, c := range cases {
		c.options.Env = noEnv
		_, err := New(context.Background(), c.options, connection(&log, nil))
		var problem *ConfigError
		if !errors.As(err, &problem) || problem.Code != c.code {
			t.Errorf("%s: not the configuration error %s", c.name, c.code)
			continue
		}
		if strings.Contains(err.Error(), live.text[12:]) || strings.Contains(err.Error(), testKey.text[12:]) {
			t.Errorf("%s: the error repeats the key", c.name)
		}
	}
	// The client's own error type, when it gives one
	conn := connection(&log, nil)
	conn.ConfigError = func(code, message string) error { return fmt.Errorf("client error %s", code) }
	if _, err := New(context.Background(), Options{Key: SecretText(testKey.text), Env: noEnv}, conn); err == nil || err.Error() != "client error signing_key_wrong_slot" {
		t.Errorf("the client's error type was not used")
	}
}

// shows is every printed and serialised form of a value.
func shows(t *testing.T, value any) string {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal("the value can't be written as JSON")
	}
	var text, structured logs
	slog.New(slog.NewTextHandler(&text, nil)).Info("x", "value", value)
	slog.New(slog.NewJSONHandler(&structured, nil)).Info("x", "value", value)
	return fmt.Sprintf("%v %+v %#v %s", value, value, value, value) + string(data) + text.String() + structured.String()
}

func TestNoKeyInAnyForm(t *testing.T) {
	live := vectorKey(t, "ed25519 live key 1")
	backup := vectorKey(t, "ed25519 backup key 1")
	secrets := []string{live.text, live.text[12:], live.hex, backup.text[12:], backup.hex, requestKey}
	options := Options{Key: SecretText(live.text), BackupKey: SecretText(backup.text), RequestKey: SecretText(requestKey), KeyList: []KeyInput{KeyText(live.text)}, Env: noEnv}
	var log logs
	s, err := New(context.Background(), options, connection(&log, nil))
	if err != nil {
		t.Fatal("signing could not be set up")
	}
	type holder struct {
		Options Options
		Signing *Signing
	}
	for name, value := range map[string]any{"options": options, "pointer to options": &options, "signing": s, "status": s.Status(), "in a struct": holder{Options: options, Signing: s}, "key input": KeyText(live.text)} {
		shown := shows(t, value)
		for _, secret := range secrets {
			if strings.Contains(shown, secret) {
				t.Errorf("%s shows a secret", name)
			}
		}
	}
	if !strings.Contains(shows(t, s), live.keyID) {
		t.Errorf("signing doesn't show its key IDs")
	}
	if !strings.Contains(options.String(), "Key") || !strings.Contains(options.String(), "RequestKey") {
		t.Errorf("options don't say which are set")
	}
	if shown := shows(t, Off()); !strings.Contains(shown, `"enabled":false`) {
		t.Errorf("signing off doesn't say so")
	}
}

func signedRequest(t *testing.T) []byte {
	t.Helper()
	document, err := sigcore.Canonicalize(map[string]any{"v": 1, "type": "inapp_message", "org": testOrg, "mode": "live", "apps": "all", "message_id": "iam_1", "version": 1, "variant": nil, "preview": false, "not_before": nil, "not_after": testNow + 86400, "message": map[string]any{"schema_version": 1}})
	if err != nil {
		t.Fatal("the document can't be written")
	}
	body, _ := json.Marshal(map[string]any{"protocol": 1, "id": "sgr_1", "purpose": "publish", "organization_id": testOrg, "mode": "live", "created_at": testNow, "expires_at": testNow + 900, "publisher": map[string]any{"type": "user", "email": "ada@payease.com", "role": "marketing"}, "approver": nil, "documents": []string{document}})
	return body
}

func TestTheRouteSignsWithTheRequestKeyOverHTTP(t *testing.T) {
	var log logs
	live := vectorKey(t, "ed25519 live key 1")
	s, err := New(context.Background(), Options{Key: SecretText(live.text), RequestKey: SecretText(requestKey), Env: noEnv}, connection(&log, nil))
	if err != nil {
		t.Fatal("signing could not be set up")
	}
	server := httptest.NewServer(s.Handler())
	defer server.Close()
	body := signedRequest(t)
	send := func(header string, data []byte) (int, map[string]any) {
		request, _ := http.NewRequest("POST", server.URL+"/clikgate/sign", bytes.NewReader(data))
		if header != "" {
			request.Header.Set("Clikgate-Signature", header)
		}
		response, err := server.Client().Do(request)
		if err != nil {
			t.Fatal("the route can't be reached")
		}
		defer response.Body.Close()
		if response.Header.Get("Cache-Control") != "no-store" {
			t.Errorf("an answer without Cache-Control: no-store")
		}
		var out map[string]any
		_ = json.NewDecoder(response.Body).Decode(&out)
		return response.StatusCode, out
	}
	status, answer := send(engine.RequestSignature(body, requestKey, testNow), body)
	if status != 200 || answer["status"] != "signed" {
		t.Errorf("a signed request was not signed (%d)", status)
	}
	if signer, _ := answer["signer"].(map[string]any); signer["sdk"] != "clikgate-go/test" {
		t.Errorf("the answer doesn't name the SDK")
	}
	if status, answer := send("", body); status != 401 || answer["error"].(map[string]any)["code"] != "missing_signature" {
		t.Errorf("a request without a signature was answered")
	}
	// A body over 4 MiB is refused before it is read
	if status, _ := send("t=1,v1=00", bytes.Repeat([]byte(" "), engine.MaxRequestBytes+1)); status != 413 {
		t.Errorf("a body over the limit was read (%d)", status)
	}
}

func TestStartLogsTheStartupLineOnceAndStopEndsTheConnection(t *testing.T) {
	transport.ResetAnnounced()
	defer transport.ResetAnnounced()
	var log logs
	r := &requester{}
	live := vectorKey(t, "ed25519 live key 1")
	before := runtime.NumGoroutine()
	s, err := New(context.Background(), Options{Key: SecretText(live.text), RequestKey: SecretText(requestKey), Env: noEnv}, connection(&log, r))
	if err != nil {
		t.Fatal("signing could not be set up")
	}
	s.Start()
	s.Start()
	other, _ := New(context.Background(), Options{Key: SecretText(live.text), Env: noEnv}, connection(&log, &requester{}))
	other.Start()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		r.mu.Lock()
		n := len(r.paths)
		r.mu.Unlock()
		if n >= 2 {
			break
		}
		time.Sleep(time.Millisecond)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if s.Stop(ctx) != nil || other.Stop(ctx) != nil {
		t.Fatal("signing did not stop")
	}
	r.mu.Lock()
	for _, path := range r.paths {
		if path != "POST /v1/signing/requests/lease" {
			t.Errorf("an unexpected call: %s", path)
		}
	}
	r.mu.Unlock()
	if n := strings.Count(log.String(), "Clikgate signing is on:"); n != 1 {
		t.Errorf("the start-up line was logged %d times, want once per process", n)
	}
	if !strings.Contains(log.String(), "outgoing connection and signing route") || !strings.Contains(log.String(), "level=INFO") {
		t.Errorf("the start-up line doesn't say how requests arrive, or isn't at info")
	}
	if strings.Contains(log.String(), live.text[12:]) {
		t.Errorf("a key reached the log")
	}
	for i := 0; i < 100 && runtime.NumGoroutine() > before; i++ {
		time.Sleep(10 * time.Millisecond)
	}
	if runtime.NumGoroutine() > before {
		t.Errorf("goroutines are left after Stop: %d, were %d", runtime.NumGoroutine(), before)
	}
	// Nothing starts after a stop
	s.Start()
}

// otherKind is a second kind of leased work, made up for the test: it counts its asks and has no work.
type otherKind struct {
	mu    sync.Mutex
	asked int
}

func (k *otherKind) Name() string { return "other" }
func (k *otherKind) Lease(ctx context.Context) ([]lease.Item, error) {
	k.mu.Lock()
	k.asked++
	k.mu.Unlock()
	<-ctx.Done()
	return nil, ctx.Err()
}
func (k *otherKind) Handle(context.Context, lease.Item) {}
func (k *otherKind) Notices() lease.Notices             { return lease.Notices{} }

func TestSigningJoinsALoopNextToAnotherKind(t *testing.T) {
	transport.ResetAnnounced()
	defer transport.ResetAnnounced()
	var log logs
	r := &requester{}
	live := vectorKey(t, "ed25519 live key 1")
	s, err := New(context.Background(), Options{Key: SecretText(live.text), Env: noEnv}, connection(&log, r))
	if err != nil {
		t.Fatal("signing could not be set up")
	}
	// A second kind joins the same loop with no change to signing: one more Register
	loop := lease.New(lease.Options{})
	other := &otherKind{}
	if err := loop.Register(other); err != nil {
		t.Fatal(err)
	}
	if err := s.Join(loop); err != nil {
		t.Fatalf("signing could not join the loop: %v", err)
	}
	if s.Join(loop) == nil || s.Join(lease.New(lease.Options{})) == nil {
		t.Errorf("signing joined a second loop")
	}
	// Start makes no loop of its own after a Join
	s.Start()
	if s.loop != nil {
		t.Errorf("Start made a second loop after Join")
	}
	loop.Start()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		r.mu.Lock()
		n := len(r.paths)
		r.mu.Unlock()
		other.mu.Lock()
		asked := other.asked
		other.mu.Unlock()
		if n >= 1 && asked >= 1 {
			break
		}
		time.Sleep(time.Millisecond)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := loop.Stop(ctx); err != nil {
		t.Fatal("the loop did not stop")
	}
	r.mu.Lock()
	if len(r.paths) == 0 || r.paths[0] != "POST /v1/signing/requests/lease" {
		t.Errorf("signing did not lease through the shared loop: %v", r.paths)
	}
	r.mu.Unlock()
	if other.asked == 0 {
		t.Errorf("the other kind was never asked")
	}
	// Stop has nothing of signing's own to stop; after it, signing joins nothing
	if s.Stop(ctx) != nil {
		t.Errorf("Stop failed")
	}
	stopped, _ := New(context.Background(), Options{Key: SecretText(live.text), Env: noEnv}, connection(&log, &requester{}))
	_ = stopped.Stop(ctx)
	if stopped.Join(lease.New(lease.Options{})) == nil {
		t.Errorf("signing joined a loop after Stop")
	}
	// Signing that is off joins nothing and starts nothing
	if Off().Join(lease.New(lease.Options{})) != nil {
		t.Errorf("signing that is off refused to join")
	}
}

func TestRevokeSendsTheNoticeAndSaysWhenItCouldNot(t *testing.T) {
	live := vectorKey(t, "ed25519 live key 1")
	backup := vectorKey(t, "ed25519 backup key 1")
	var log logs
	var sent []map[string]any
	r := &requester{answer: func(call *api.Call) (*api.Result, error) {
		var body map[string]any
		_ = json.Unmarshal(call.Body.(json.RawMessage), &body)
		sent = append(sent, body)
		return &api.Result{Status: 200}, nil
	}}
	conn := connection(&log, r)
	conn.Organization = func(context.Context) (string, error) { return testOrg, nil }
	s, err := New(context.Background(), Options{Key: SecretText(live.text), BackupKey: SecretText(backup.text), Env: noEnv}, conn)
	if err != nil {
		t.Fatal("signing could not be set up")
	}
	notice, err := s.Revoke(context.Background(), "live", "")
	if err != nil || !notice.Sent || notice.RevokedKID != live.keyID || len(notice.Signatures) != 1 || notice.Signatures[0].KID != backup.keyID {
		t.Fatal("the notice was not made and sent")
	}
	read, problem := sigcore.ReadRevocationNotice(notice.Signed)
	if problem != nil || read.Org != testOrg {
		t.Errorf("the notice is not for the organisation of the API key")
	}
	if len(sent) != 1 || sent[0]["signed"] != notice.Signed || len(sent[0]) != 2 {
		t.Errorf("the notice sent is not {signed, signatures}")
	}
	if status := s.Status(); !status.Keys[0].Revoked {
		t.Errorf("the main key is not marked revoked")
	}
	var problemErr *ConfigError
	if _, err := s.Revoke(context.Background(), "backup", ""); !errors.As(err, &problemErr) || problemErr.Code != CodeKeyInvalid {
		t.Errorf("revoke('backup') is not refused")
	}

	// Sending fails: logged, Sent false, and SubmitRevocation sends it again
	failing := &requester{answer: func(*api.Call) (*api.Result, error) { return nil, errors.New("down") }}
	var failLog logs
	s2, _ := New(context.Background(), Options{Key: SecretText(live.text), BackupKey: SecretText(backup.text), Env: noEnv}, connection(&failLog, failing))
	notice2, err := s2.Revoke(context.Background(), "live", testOrg)
	if err != nil || notice2.Sent {
		t.Fatal("a notice that couldn't be sent is not Sent false")
	}
	if !strings.Contains(failLog.String(), "code=signing_revocation_not_sent") || !strings.Contains(failLog.String(), "level=ERROR") {
		t.Errorf("the failure was not logged as an error")
	}
	failing.answer = nil
	if err := s2.SubmitRevocation(context.Background(), notice2); err != nil {
		t.Errorf("the notice could not be sent again")
	}
	// Without a backup key there is nothing to revoke with
	s3, _ := New(context.Background(), Options{Key: SecretText(live.text), Env: noEnv}, connection(&log, r))
	if _, err := s3.Revoke(context.Background(), "live", testOrg); !errors.As(err, &problemErr) || problemErr.Code != CodeNoKeys {
		t.Errorf("revoke without a backup key is not signing_no_keys")
	}
}

func TestTheReviewPageIsServedWhenApprovalLinksAreSetUp(t *testing.T) {
	live := vectorKey(t, "ed25519 live key 1")
	var log logs
	settings := map[string]any{"mode": "approval", "approval": map[string]any{"links": map[string]any{"base_url": "https://admin.example.com/approvals", "notify_webhook": "https://hooks.example.com/x", "notify_secret_env": "NOTIFY_SECRET"}}}
	s, err := New(context.Background(), Options{Key: SecretText(live.text), RulesSettings: settings, Env: noEnv, Approver: func(r *http.Request) string { return r.Header.Get("X-Email") }}, connection(&log, nil))
	if err != nil {
		t.Fatal("signing could not be set up")
	}
	recorder := httptest.NewRecorder()
	s.ApprovalsHandler().ServeHTTP(recorder, httptest.NewRequest("GET", "/approvals?token=nonsense", nil))
	if recorder.Code != 403 || recorder.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Errorf("the review page answered %d", recorder.Code)
	}
	// Signing on without approval links: the page isn't there
	plain, _ := New(context.Background(), Options{Key: SecretText(live.text), Env: noEnv}, connection(&log, nil))
	recorder = httptest.NewRecorder()
	plain.ApprovalsHandler().ServeHTTP(recorder, httptest.NewRequest("GET", "/approvals", nil))
	if recorder.Code != 503 {
		t.Errorf("the review page without links answered %d", recorder.Code)
	}
}
