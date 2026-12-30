package clikgate

// Message signing as the client runs it (server SPEC 33): off without keys, on by itself with keys in the
// environment, connected out to Clikgate only (no listener), stopped by Close, configuration errors from New, and
// nothing secret in the logs.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go/signing"
)

const (
	signingTestNow = 1796083260
	signingTestOrg = "org_01JE0000000000000000000000"
)

// signingVectorKey is the text form of one key of keys.json.
func signingVectorKey(t *testing.T, name string) (text, secretHex string) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "conformance", "vectors", "signing", "keys.json"))
	if err != nil {
		t.Fatal("cannot read keys.json")
	}
	var file struct {
		Keys []struct {
			Name        string   `json:"name"`
			SecretHex   string   `json:"secret_hex"`
			SecretParts []string `json:"secret_parts"`
		} `json:"keys"`
	}
	if json.Unmarshal(data, &file) != nil {
		t.Fatal("cannot decode keys.json")
	}
	for _, item := range file.Keys {
		if item.Name == name {
			return strings.Join(item.SecretParts, ""), item.SecretHex
		}
	}
	t.Fatalf("no vector key %s", name)
	return "", ""
}

// signingClock is the request's time, and waits of a millisecond at most.
type signingClock struct{}

func (signingClock) Now() time.Time { return time.Unix(signingTestNow, 0) }
func (signingClock) Sleep(ctx context.Context, d time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(time.Millisecond):
		return nil
	}
}

// signingLogs collects every log line, at every level.
type signingLogs struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (l *signingLogs) Write(p []byte) (int, error) {
	_, _ = collected.Write(p)
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.Write(p)
}

func (l *signingLogs) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.String()
}

// signingHub is a stand-in for Clikgate: it leases one test request once, takes results, and records every call.
type signingHub struct {
	mu      sync.Mutex
	calls   []string
	results []map[string]any
	leased  bool
	body    []byte
	// idempotent counts signing calls that came with an Idempotency-Key
	idempotent int
}

func (h *signingHub) handler(t *testing.T) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		h.mu.Lock()
		defer h.mu.Unlock()
		h.calls = append(h.calls, r.Method+" "+r.URL.Path)
		if strings.HasPrefix(r.URL.Path, "/v1/signing/") && r.Header.Get("Idempotency-Key") != "" {
			h.idempotent++
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/v1/signing/requests/lease":
			requests := "[]"
			if !h.leased {
				h.leased = true
				requests = `[{"lease_id":"lse_1","lease_seconds":30,"request":` + string(h.body) + `}]`
			}
			_, _ = io.WriteString(w, `{"requests":`+requests+`,"revoked_key_ids":[]}`)
		case strings.HasSuffix(r.URL.Path, "/result"):
			var result map[string]any
			_ = json.Unmarshal(data, &result)
			h.results = append(h.results, result)
			_, _ = io.WriteString(w, `{}`)
		case r.URL.Path == "/v1/server-sdk/config":
			_, _ = io.WriteString(w, `{"mode":"live","organization_id":"`+signingTestOrg+`","private_mode":false,"click_id_param":"cgid","goals":[]}`)
		case r.URL.Path == "/v1/signing/revocations":
			_, _ = io.WriteString(w, `{}`)
		default:
			w.WriteHeader(404)
		}
	})
}

func (h *signingHub) seen() ([]string, []map[string]any) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]string{}, h.calls...), append([]map[string]any{}, h.results...)
}

// signingRequestBody is a signing request for one Test message, as Clikgate sends it.
func signingRequestBody(t *testing.T) []byte {
	t.Helper()
	document := `{"apps":"all","message":{"schema_version":1,"translations":{"en":{"title":"Fund your wallet"}}},"message_id":"iam_1","mode":"test","not_after":` + strconv.Itoa(signingTestNow+86400) + `,"not_before":null,"org":"` + signingTestOrg + `","preview":false,"type":"inapp_message","v":1,"variant":null,"version":1}`
	body, _ := json.Marshal(map[string]any{"protocol": 1, "id": "sgr_1", "purpose": "publish", "organization_id": signingTestOrg, "mode": "test", "created_at": signingTestNow, "expires_at": signingTestNow + 900, "publisher": map[string]any{"type": "user", "id": "usr_1", "email": "ada@payease.com", "role": "marketing"}, "approver": nil, "documents": []string{document}})
	return body
}

// sentCalls counts every call as it leaves the client, on the transport the SDK makes for itself. What the server saw
// says less: a call that Close cut off can still arrive there a moment later.
type sentCalls struct {
	*http.Transport
	count atomic.Int64
}

func (s *sentCalls) RoundTrip(r *http.Request) (*http.Response, error) {
	s.count.Add(1)
	return s.Transport.RoundTrip(r)
}

func countSentCalls(t *testing.T) (*sentCalls, Option) {
	t.Helper()
	made, err := buildHTTPClient(&settings{})
	if err != nil {
		t.Fatal(err)
	}
	sent := &sentCalls{Transport: made.Transport.(*http.Transport)}
	made.Transport = sent
	return sent, WithHTTPClient(made)
}

// settleGoroutines waits until the goroutine count is back at most at want. release is called before each look.
func settleGoroutines(want int, release ...func()) int {
	for i := 0; i < 200 && runtime.NumGoroutine() > want; i++ {
		for _, fn := range release {
			fn()
		}
		time.Sleep(5 * time.Millisecond)
	}
	return runtime.NumGoroutine()
}

func TestSigningWithKeysInTheEnvironmentConnectsOutAndCloseStopsIt(t *testing.T) {
	testKeyText, testKeyHex := signingVectorKey(t, "ed25519 test key 1")
	t.Setenv("CLIKGATE_SIGNING_KEY", "")
	t.Setenv("CLIKGATE_SIGNING_BACKUP_KEY", "")
	t.Setenv("CLIKGATE_SIGNING_TEST_KEY", testKeyText)
	t.Setenv("CLIKGATE_SIGNING_RULES", "")
	t.Setenv("CLIKGATE_SIGNING_REQUEST_KEY", "")
	hub := &signingHub{body: signingRequestBody(t)}
	server := httptest.NewServer(hub.handler(t))
	defer server.Close()
	server.Client().CloseIdleConnections()
	before := runtime.NumGoroutine()

	var logs signingLogs
	const apiKey = "cg_test_conformance0000000000"
	sent, sending := countSentCalls(t)
	client, err := New(WithAPIKey(apiKey), WithBaseURL(server.URL), WithClock(signingClock{}), sending,
		WithLogger(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))))
	if err != nil {
		t.Fatal("the client could not be made")
	}
	if client.Signing == nil || !client.Signing.Enabled() || client.Signing.Status().KeysFrom != "the environment" {
		t.Fatal("signing didn't turn on by itself with a key in the environment")
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if _, results := hub.seen(); len(results) > 0 {
			break
		}
		time.Sleep(2 * time.Millisecond)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := client.Close(ctx); err != nil {
		t.Fatal("Close failed")
	}
	after := sent.count.Load()
	calls, results := hub.seen()
	if len(results) != 1 {
		t.Fatalf("%d results were sent, want 1", len(results))
	}
	response, _ := results[0]["response"].(map[string]any)
	if results[0]["lease_id"] != "lse_1" || response["status"] != "signed" {
		t.Errorf("the leased request was not signed")
	}
	if signer, _ := response["signer"].(map[string]any); signer["sdk"] != "clikgate-go/"+Version {
		t.Errorf("the answer doesn't name the Go SDK")
	}
	// Only outgoing calls, and only to the signing connection's endpoints
	for _, call := range calls {
		if call != "POST /v1/signing/requests/lease" && call != "POST /v1/signing/requests/sgr_1/result" {
			t.Errorf("an unexpected call: %s", call)
		}
	}
	// Close stopped the loop: no request after it, no goroutine left
	time.Sleep(20 * time.Millisecond)
	if now := sent.count.Load(); now != after {
		t.Errorf("the client polled after Close: %d calls more", now-after)
	}
	if calls, _ := hub.seen(); int64(len(calls)) > after {
		t.Errorf("%d calls arrived, %d were sent: some didn't go through the client", len(calls), after)
	}
	server.Client().CloseIdleConnections()
	// Each time: a connection that was still being made for the call Close cut off becomes idle only once it is there
	if left := settleGoroutines(before, client.req.http.CloseIdleConnections); left > before {
		t.Errorf("goroutines left after Close: %d, were %d", left, before)
	}

	// The start-up line (at most once per process: another test may have logged it) and nothing secret anywhere
	text := logs.String()
	for _, secret := range []string{testKeyText, testKeyText[12:], testKeyHex, apiKey, "Fund your wallet", "ada@payease.com"} {
		if strings.Contains(text, secret) {
			t.Errorf("a secret, a document or an email reached the log")
		}
	}
	if strings.Count(text, "Clikgate signing is on:") > 1 {
		t.Errorf("the start-up line was logged more than once")
	}
}

func TestSigningWithoutKeysStartsNothing(t *testing.T) {
	for _, name := range []string{"CLIKGATE_SIGNING_KEY", "CLIKGATE_SIGNING_BACKUP_KEY", "CLIKGATE_SIGNING_TEST_KEY", "CLIKGATE_SIGNING_RULES", "CLIKGATE_SIGNING_REQUEST_KEY"} {
		t.Setenv(name, "")
	}
	hub := &signingHub{}
	server := httptest.NewServer(hub.handler(t))
	defer server.Close()
	before := runtime.NumGoroutine()
	var logs signingLogs
	client, err := New(WithAPIKey("cg_test_conformance0000000000"), WithBaseURL(server.URL),
		WithLogger(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelInfo}))))
	if err != nil {
		t.Fatal("the client could not be made")
	}
	if client.Signing == nil || client.Signing.Enabled() || client.Signing.Status() != nil {
		t.Fatal("client.Signing is not there and off")
	}
	time.Sleep(20 * time.Millisecond)
	if runtime.NumGoroutine() > before {
		t.Errorf("a goroutine was started without keys")
	}
	if calls, _ := hub.seen(); len(calls) != 0 {
		t.Errorf("a call was made without keys")
	}
	if logs.String() != "" {
		t.Errorf("a line above debug was logged without keys")
	}
	// The route is there all the same: 503 signing_off
	recorder := httptest.NewRecorder()
	client.Signing.Handler().ServeHTTP(recorder, httptest.NewRequest("POST", "/clikgate/sign", strings.NewReader("{}")))
	if recorder.Code != 503 || !strings.Contains(recorder.Body.String(), "signing_off") {
		t.Errorf("the route of a client without keys answered %d", recorder.Code)
	}
	if err := client.Close(context.Background()); err != nil {
		t.Errorf("Close failed")
	}
}

func TestSigningConfigurationProblemsAreConfigurationErrors(t *testing.T) {
	testKeyText, _ := signingVectorKey(t, "ed25519 test key 1")
	// A test key in the main slot, from the environment
	t.Setenv("CLIKGATE_SIGNING_KEY", testKeyText)
	_, err := New(WithAPIKey("cg_test_conformance0000000000"))
	var problem *Error
	if !errors.As(err, &problem) || problem.Kind != KindConfiguration || problem.Code != "signing_key_wrong_slot" || problem.Param != "signing" || !errors.Is(err, ErrConfiguration) {
		t.Fatal("a key in the wrong slot is not a ConfigurationError signing_key_wrong_slot")
	}
	if strings.Contains(err.Error(), testKeyText[12:]) {
		t.Errorf("the error repeats the key")
	}
	// Enabled false keeps signing off whatever is set
	off := false
	client, err := New(WithAPIKey("cg_test_conformance0000000000"), WithSigning(signing.Options{Enabled: &off}))
	if err != nil || client.Signing.Enabled() {
		t.Errorf("Enabled false didn't keep signing off")
	}
	// Keys in code win: the variable (which holds a key in the wrong slot) isn't read
	client, err = New(WithAPIKey("cg_test_conformance0000000000"), WithSigning(signing.Options{TestKey: signing.SecretText(testKeyText)}), WithBaseURL("http://127.0.0.1:1"), WithClock(signingClock{}))
	if err != nil || !client.Signing.Enabled() || client.Signing.Status().KeysFrom != "code" {
		t.Fatal("keys in code did not win")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = client.Close(ctx)
	// And the client never shows them
	shown, _ := json.Marshal(client.Signing)
	if strings.Contains(string(shown), testKeyText[12:]) || strings.Contains(client.Signing.String(), testKeyText[12:]) {
		t.Errorf("client.Signing shows a key")
	}
}

func TestSigningRevokeTakesTheOrganisationOfTheAPIKey(t *testing.T) {
	for _, name := range []string{"CLIKGATE_SIGNING_KEY", "CLIKGATE_SIGNING_BACKUP_KEY", "CLIKGATE_SIGNING_TEST_KEY", "CLIKGATE_SIGNING_RULES"} {
		t.Setenv(name, "")
	}
	live, _ := signingVectorKey(t, "ed25519 live key 1")
	backup, _ := signingVectorKey(t, "ed25519 backup key 1")
	hub := &signingHub{leased: true}
	server := httptest.NewServer(hub.handler(t))
	defer server.Close()
	client, err := New(WithAPIKey("cg_live_conformance0000000000"), WithBaseURL(server.URL), WithClock(signingClock{}), WithSigning(signing.Options{Key: signing.SecretText(live), BackupKey: signing.SecretText(backup)}),
		WithLogger(slog.New(slog.NewTextHandler(&signingLogs{}, nil))))
	if err != nil {
		t.Fatal("the client could not be made")
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = client.Close(ctx)
	}()
	notice, err := client.Signing.Revoke(context.Background(), "live", "")
	if err != nil || !notice.Sent {
		t.Fatal("the notice was not made and sent")
	}
	if !strings.Contains(notice.Signed, `"org":"`+signingTestOrg+`"`) {
		t.Errorf("the notice is not for the organisation of the API key")
	}
	calls, _ := hub.seen()
	joined := strings.Join(calls, "\n")
	if !strings.Contains(joined, "GET /v1/server-sdk/config") || !strings.Contains(joined, "POST /v1/signing/revocations") {
		t.Errorf("the organisation was not read, or the notice was not sent")
	}
}

// TestSigningOpensNoListener checks the module's own code: nothing in it listens on a port or starts a server.
// The signing connection only connects out, and the route is a handler the application mounts itself. The
// examples are left out: they are small applications, and an application starts its own server. So is the Signing
// Service program (cmd/clikgate-signing-service): it opens a local address only when CLIKGATE_SIGNING_LISTEN is set,
// and its own tests check that it opens none otherwise (TestServiceConnectsOutOnly).
func TestSigningOpensNoListener(t *testing.T) {
	forbidden := map[string]bool{"Listen": true, "ListenPacket": true, "ListenTCP": true, "ListenUDP": true, "ListenUnix": true, "ListenAndServe": true, "ListenAndServeTLS": true, "Serve": true, "ServeTLS": true, "NewServer": true, "NewUnstartedServer": true}
	err := filepath.WalkDir(".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() && path != "." && (strings.HasPrefix(entry.Name(), ".") || entry.Name() == "testdata" || path == "examples" || path == filepath.Join("cmd", "clikgate-signing-service")) {
			return filepath.SkipDir
		}
		if entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
		if err != nil {
			return err
		}
		ast.Inspect(file, func(node ast.Node) bool {
			call, ok := node.(*ast.SelectorExpr)
			if ok && forbidden[call.Sel.Name] {
				if pkg, ok := call.X.(*ast.Ident); ok && (pkg.Name == "net" || pkg.Name == "http" || pkg.Name == "httptest") {
					t.Errorf("%s uses %s.%s", path, pkg.Name, call.Sel.Name)
				}
			}
			if lit, ok := node.(*ast.CompositeLit); ok {
				if sel, ok := lit.Type.(*ast.SelectorExpr); ok && sel.Sel.Name == "Server" {
					if pkg, ok := sel.X.(*ast.Ident); ok && pkg.Name == "http" {
						t.Errorf("%s makes an http.Server", path)
					}
				}
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal("the module's files could not be read")
	}
}
