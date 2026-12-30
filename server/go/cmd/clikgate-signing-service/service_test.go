package main

// The Signing Service as a program, against a stand-in for Clikgate: it gives the answers of the shared signing
// vectors (the same answers every server SDK gives), connects out only, keeps going while Clikgate can't be
// reached, applies the rules file's blocks and approvals, signs with key vault keys and with two keys during a key
// change, and never shows a secret.

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go"
)

const testAPIKey = "cg_live_servicetest0123456789"

func vectorsDir() string { return filepath.Join("..", "..", "..", "conformance", "vectors", "signing") }

type vectorKey struct {
	Name        string   `json:"name"`
	SecretHex   string   `json:"secret_hex"`
	PublicHex   string   `json:"public_hex"`
	SecretParts []string `json:"secret_parts"`
	KeyID       string   `json:"key_id"`
}

func readVectorKeys(t *testing.T) map[string]vectorKey {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(vectorsDir(), "keys.json"))
	if err != nil {
		t.Fatal("cannot read keys.json")
	}
	var file struct {
		Keys []vectorKey `json:"keys"`
	}
	if err := json.Unmarshal(data, &file); err != nil {
		t.Fatal("cannot decode keys.json")
	}
	out := map[string]vectorKey{}
	for _, k := range file.Keys {
		out[k.Name] = k
	}
	return out
}

func (k vectorKey) secret() string { return strings.Join(k.SecretParts, "") }

type vectorCase struct {
	Name   string `json:"name"`
	Signer struct {
		Key               []string `json:"key"`
		BackupKey         []string `json:"backup_key"`
		TestKey           []string `json:"test_key"`
		Settings          *string  `json:"settings"`
		Approve           any      `json:"approve"`
		RevokedKeyIDs     []string `json:"revoked_key_ids"`
		EarlierRequestIDs []string `json:"earlier_request_ids"`
		EarlierDocuments  []any    `json:"earlier_documents"`
		Modes             []string `json:"modes"`
		Now               int64    `json:"now"`
		NowAtSigning      *int64   `json:"now_at_signing"`
	} `json:"signer"`
	Request       json.RawMessage `json:"request"`
	Response      map[string]any  `json:"response"`
	Deterministic bool            `json:"deterministic"`
}

func readCases(t *testing.T) []vectorCase {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(vectorsDir(), "requests.json"))
	if err != nil {
		t.Fatal("cannot read requests.json")
	}
	var file struct {
		Cases []vectorCase `json:"cases"`
	}
	if err := json.Unmarshal(data, &file); err != nil {
		t.Fatal("cannot decode requests.json")
	}
	return file.Cases
}

// fixedClock is a case's time; waits last a millisecond.
type fixedClock struct{ now int64 }

func (c fixedClock) Now() time.Time { return time.Unix(c.now, 0) }
func (fixedClock) Sleep(ctx context.Context, _ time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(time.Millisecond):
		return nil
	}
}

// hub is a stand-in for Clikgate's signing queue: it leases the requests it is given, one per lease call, and
// keeps every result.
type hub struct {
	mu         sync.Mutex
	offers     []json.RawMessage
	revoked    []string
	failLeases int
	leaseCalls int
	bodies     []map[string]any
	agents     []string
	results    chan map[string]any
	server     *httptest.Server
}

func newHub(t *testing.T) *hub {
	h := &hub{results: make(chan map[string]any, 16)}
	h.server = httptest.NewServer(http.HandlerFunc(h.serve))
	t.Cleanup(h.server.Close)
	return h
}

func (h *hub) offer(request json.RawMessage) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.offers = append(h.offers, request)
}

func (h *hub) serve(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	w.Header().Set("Content-Type", "application/json")
	switch {
	case r.Method == http.MethodPost && r.URL.Path == "/v1/signing/requests/lease":
		h.mu.Lock()
		h.leaseCalls++
		h.agents = append(h.agents, r.Header.Get("User-Agent"))
		var lease map[string]any
		_ = json.Unmarshal(body, &lease)
		h.bodies = append(h.bodies, lease)
		if h.failLeases > 0 {
			h.failLeases--
			h.mu.Unlock()
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":{"code":"unavailable","message":"Try again"}}`))
			return
		}
		var requests []any
		if len(h.offers) > 0 {
			requests = []any{map[string]any{"lease_id": "lse_1", "lease_seconds": 30, "request": h.offers[0]}}
			h.offers = h.offers[1:]
		}
		revoked := append([]string{}, h.revoked...)
		h.mu.Unlock()
		if requests == nil {
			// An empty long poll: don't let the loop spin
			time.Sleep(20 * time.Millisecond)
			requests = []any{}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"requests": requests, "revoked_key_ids": revoked})
	case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/v1/signing/requests/") && strings.HasSuffix(r.URL.Path, "/result"):
		var result map[string]any
		_ = json.Unmarshal(body, &result)
		h.results <- result
		_, _ = w.Write([]byte(`{"status":"accepted"}`))
	default:
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":{"code":"not_found","message":"Not found"}}`))
	}
}

// running is one run of the service.
type running struct {
	cancel context.CancelFunc
	done   chan int
	logs   *syncBuffer
	listen int
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// start runs the service with this environment until stopped.
func start(t *testing.T, env map[string]string, clock clikgate.Clock, httpClient *http.Client) *running {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	r := &running{cancel: cancel, done: make(chan int, 1), logs: &syncBuffer{}}
	var mu sync.Mutex
	d := deps{
		stdout:     r.logs,
		stderr:     r.logs,
		env:        func(name string) (string, bool) { v, ok := env[name]; return v, ok },
		clock:      clock,
		httpClient: httpClient,
		listen: func(network, address string) (net.Listener, error) {
			mu.Lock()
			r.listen++
			mu.Unlock()
			return net.Listen(network, address)
		},
	}
	go func() { r.done <- cli(ctx, []string{"run"}, d) }()
	return r
}

func (r *running) stop(t *testing.T) int {
	t.Helper()
	r.cancel()
	select {
	case code := <-r.done:
		return code
	case <-time.After(15 * time.Second):
		t.Fatal("the service didn't stop")
		return -1
	}
}

func waitResult(t *testing.T, h *hub, r *running) map[string]any {
	t.Helper()
	select {
	case result := <-h.results:
		return result
	case code := <-r.done:
		t.Fatalf("the service stopped with %d before answering: %s", code, r.logs.String())
	case <-time.After(10 * time.Second):
		t.Fatalf("no answer from the service: %s", r.logs.String())
	}
	return nil
}

// caseEnv is the environment that gives a case's signer.
func caseEnv(t *testing.T, keys map[string]vectorKey, c vectorCase, base string) map[string]string {
	t.Helper()
	join := func(names []string) string {
		texts := []string{}
		for _, name := range names {
			texts = append(texts, keys[name].secret())
		}
		return strings.Join(texts, ",")
	}
	env := map[string]string{"CLIKGATE_API_KEY": testAPIKey, "CLIKGATE_BASE_URL": base}
	if reflect.DeepEqual(c.Signer.Modes, []string{"test"}) {
		env["CLIKGATE_API_KEY"] = "cg_test_servicetest0123456789"
	}
	for name, slot := range map[string][]string{"CLIKGATE_SIGNING_KEY": c.Signer.Key, "CLIKGATE_SIGNING_BACKUP_KEY": c.Signer.BackupKey, "CLIKGATE_SIGNING_TEST_KEY": c.Signer.TestKey} {
		if len(slot) > 0 {
			env[name] = join(slot)
		}
	}
	if c.Signer.Settings != nil {
		path := filepath.Join(t.TempDir(), "clikgate-signing.yaml")
		if err := os.WriteFile(path, []byte(*c.Signer.Settings), 0o600); err != nil {
			t.Fatal("cannot write the rules file")
		}
		env["CLIKGATE_SIGNING_RULES"] = path
	}
	return env
}

// requestObject is a case's request as the JSON object Clikgate leases, or false when the case is about a request
// that isn't one (those are the signing route's cases).
func requestObject(raw json.RawMessage) (json.RawMessage, bool) {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		raw = json.RawMessage(text)
	}
	var object map[string]any
	if json.Unmarshal(raw, &object) != nil {
		return nil, false
	}
	return raw, true
}

// expected is a case's answer as this service gives it: the signer names this program.
func expected(c vectorCase) map[string]any {
	data, _ := json.Marshal(c.Response)
	var out map[string]any
	_ = json.Unmarshal(data, &out)
	if signer, ok := out["signer"].(map[string]any); ok {
		signer["sdk"] = product
	}
	return out
}

// withoutSignatureBytes keeps who signed and drops the signature bytes (P-256 signatures differ each time).
func withoutSignatureBytes(response map[string]any) map[string]any {
	data, _ := json.Marshal(response)
	var out map[string]any
	_ = json.Unmarshal(data, &out)
	if groups, ok := out["signatures"].([]any); ok {
		for _, group := range groups {
			for _, item := range group.([]any) {
				delete(item.(map[string]any), "sig")
			}
		}
	}
	return out
}

// serviceCases are the vector cases a standalone service can be set up for from its environment and rules file:
// no approval callback of the application's own, no earlier requests in the same process, one clock.
func serviceCases(t *testing.T) []vectorCase {
	out := []vectorCase{}
	for _, c := range readCases(t) {
		if c.Signer.Approve != nil || len(c.Signer.EarlierRequestIDs) > 0 || len(c.Signer.EarlierDocuments) > 0 || c.Signer.NowAtSigning != nil {
			continue
		}
		if _, ok := requestObject(c.Request); !ok {
			continue
		}
		out = append(out, c)
	}
	return out
}

func TestServiceGivesTheVectorAnswers(t *testing.T) {
	keys := readVectorKeys(t)
	cases := serviceCases(t)
	if len(cases) < 150 {
		t.Fatalf("only %d vector cases apply to the service", len(cases))
	}
	secrets := []string{testAPIKey}
	for _, k := range keys {
		secrets = append(secrets, k.secret(), k.SecretHex)
	}
	for _, c := range cases {
		t.Run(c.Name, func(t *testing.T) {
			h := newHub(t)
			request, _ := requestObject(c.Request)
			h.offer(request)
			h.revoked = c.Signer.RevokedKeyIDs
			r := start(t, caseEnv(t, keys, c, h.server.URL), fixedClock{c.Signer.Now}, nil)
			result := waitResult(t, h, r)
			if code := r.stop(t); code != exitOK {
				t.Fatalf("exit %d", code)
			}
			if result["lease_id"] != "lse_1" {
				t.Errorf("the result names lease %v", result["lease_id"])
			}
			got, _ := result["response"].(map[string]any)
			want := expected(c)
			if !c.Deterministic {
				got, want = withoutSignatureBytes(got), withoutSignatureBytes(want)
			}
			if !reflect.DeepEqual(got, want) {
				g, _ := json.Marshal(got)
				w, _ := json.Marshal(want)
				t.Fatalf("answer differs from the vector\n got: %s\nwant: %s", g, w)
			}
			for _, s := range secrets {
				if strings.Contains(r.logs.String(), s) {
					t.Fatal("a secret appears in the service's output")
				}
			}
		})
	}
}

// workedExample is the vector case every other test starts from.
func workedExample(t *testing.T, name string) vectorCase {
	t.Helper()
	for _, c := range readCases(t) {
		if c.Name == name {
			return c
		}
	}
	t.Fatalf("no vector case %s", name)
	return vectorCase{}
}

func TestServiceConnectsOutOnly(t *testing.T) {
	keys := readVectorKeys(t)
	c := workedExample(t, "signed.the_worked_example")
	h := newHub(t)
	request, _ := requestObject(c.Request)
	h.offer(request)
	env := caseEnv(t, keys, c, h.server.URL)
	// A request key from an earlier set-up is not used: no route is opened for it
	env["CLIKGATE_SIGNING_REQUEST_KEY"] = "cgrk_" + strings.Repeat("a", 52)
	r := start(t, env, fixedClock{c.Signer.Now}, nil)
	result := waitResult(t, h, r)
	r.stop(t)
	if r.listen != 0 {
		t.Fatal("the service opened a port without CLIKGATE_SIGNING_LISTEN")
	}
	if result["response"].(map[string]any)["status"] != "signed" {
		t.Fatal("the request wasn't signed over the outgoing connection")
	}
	logs := r.logs.String()
	if !strings.Contains(logs, "CLIKGATE_SIGNING_REQUEST_KEY is set but not used") || strings.Contains(logs, "cgrk_") {
		t.Error("the unused request key isn't named, or its value is shown")
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if !strings.HasPrefix(h.agents[0], product+" (go ") {
		t.Errorf("User-Agent %q doesn't name the Signing Service", h.agents[0])
	}
	signer, _ := h.bodies[0]["signer"].(map[string]any)
	if signer["sdk"] != product {
		t.Errorf("the lease call's signer.sdk is %v", signer["sdk"])
	}
}

func TestServiceLocalAddressServesHealthOnly(t *testing.T) {
	keys := readVectorKeys(t)
	c := workedExample(t, "signed.the_worked_example")
	h := newHub(t)
	env := caseEnv(t, keys, c, h.server.URL)
	probe, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := probe.Addr().String()
	_ = probe.Close()
	env["CLIKGATE_SIGNING_LISTEN"] = address
	r := start(t, env, fixedClock{c.Signer.Now}, nil)
	defer r.stop(t)
	var response *http.Response
	for i := 0; i < 200; i++ {
		response, err = http.Get("http://" + address + "/healthz")
		if err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err != nil {
		t.Fatalf("healthz didn't answer: %s", r.logs.String())
	}
	var health map[string]any
	_ = json.NewDecoder(response.Body).Decode(&health)
	_ = response.Body.Close()
	if health["status"] != "ok" || health["version"] != Version {
		t.Errorf("healthz answered %v", health)
	}
	for _, path := range []string{"/sign", "/"} {
		answer, err := http.Post("http://"+address+path, "application/json", strings.NewReader(`{}`))
		if err != nil {
			t.Fatal(err)
		}
		_ = answer.Body.Close()
		if answer.StatusCode != http.StatusNotFound {
			t.Errorf("%s answered %d: signing requests must come over the outgoing connection only", path, answer.StatusCode)
		}
	}
	if r.listen != 1 {
		t.Errorf("opened %d ports", r.listen)
	}
}

func TestServiceKeepsGoingWhileClikgateCantBeReached(t *testing.T) {
	keys := readVectorKeys(t)
	c := workedExample(t, "signed.the_worked_example")
	h := newHub(t)
	h.failLeases = 6
	request, _ := requestObject(c.Request)
	h.offer(request)
	r := start(t, caseEnv(t, keys, c, h.server.URL), fixedClock{c.Signer.Now}, nil)
	result := waitResult(t, h, r)
	if code := r.stop(t); code != exitOK {
		t.Fatalf("exit %d", code)
	}
	h.mu.Lock()
	calls := h.leaseCalls
	h.mu.Unlock()
	if calls < 7 {
		t.Fatalf("only %d lease calls", calls)
	}
	if result["response"].(map[string]any)["status"] != "signed" {
		t.Fatal("the waiting request wasn't signed once Clikgate answered again")
	}
	if !strings.Contains(r.logs.String(), "level=WARN") {
		t.Error("failed polls weren't reported")
	}
}

func TestServiceBlocksWhatTheRulesFileBlocks(t *testing.T) {
	keys := readVectorKeys(t)
	c := workedExample(t, "signed.the_worked_example")
	settings := *c.Signer.Settings + "text:\n  blocked_words: [fund]\n"
	c.Signer.Settings = &settings
	h := newHub(t)
	request, _ := requestObject(c.Request)
	h.offer(request)
	r := start(t, caseEnv(t, keys, c, h.server.URL), fixedClock{c.Signer.Now}, nil)
	result := waitResult(t, h, r)
	r.stop(t)
	response := result["response"].(map[string]any)
	if response["status"] != "refused" || response["signatures"] != nil {
		t.Fatalf("a blocked word was signed: %v", response)
	}
	reasons, _ := json.Marshal(response["reasons"])
	if !strings.Contains(string(reasons), `"blocked_word"`) {
		t.Errorf("the refusal doesn't say blocked_word: %s", reasons)
	}
}

// approvalTool is an organisation's own approval tool behind an https webhook: it answers pending until a person
// approves, then approves the documents_sha256 it kept.
type approvalTool struct {
	mu       sync.Mutex
	approved bool
	calls    int
	badSig   int
	kept     string
}

func (a *approvalTool) serve(secret string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		header := r.Header.Get("Clikgate-Signing-Signature")
		var t, v1 string
		for _, part := range strings.Split(header, ",") {
			if k, v, ok := strings.Cut(strings.TrimSpace(part), "="); ok {
				if k == "t" {
					t = v
				} else if k == "v1" {
					v1 = v
				}
			}
		}
		mac := hmac.New(sha256.New, []byte(secret))
		mac.Write([]byte(t + "." + string(body)))
		a.mu.Lock()
		defer a.mu.Unlock()
		a.calls++
		if !hmac.Equal([]byte(hex.EncodeToString(mac.Sum(nil))), []byte(v1)) {
			a.badSig++
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		var call struct {
			Request struct {
				DocumentsSHA256 string `json:"documents_sha256"`
			} `json:"request"`
		}
		_ = json.Unmarshal(body, &call)
		if a.kept == "" {
			a.kept = call.Request.DocumentsSHA256
		}
		w.Header().Set("Content-Type", "application/json")
		if !a.approved {
			_, _ = w.Write([]byte(`"pending"`))
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"decision": "approved", "documents_sha256": a.kept, "approver": "tunde@payease.com"})
	}
}

func TestServiceWaitsForApprovalThenSigns(t *testing.T) {
	keys := readVectorKeys(t)
	c := workedExample(t, "signed.the_worked_example")
	settings := "mode: approval\napproval:\n  webhook:\n    url: https://approvals.payease.example/clikgate\n    secret_env: APPROVAL_SECRET\n" + *c.Signer.Settings
	c.Signer.Settings = &settings
	tool := &approvalTool{}
	secret := "approval-secret-of-the-organisation"
	approvals := httptest.NewTLSServer(tool.serve(secret))
	defer approvals.Close()
	// The webhook's host is the TLS stand-in; every other address (Clikgate) as it is
	transport := approvals.Client().Transport.(*http.Transport).Clone()
	transport.TLSClientConfig = &tls.Config{RootCAs: approvals.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs, ServerName: "example.com"}
	transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		if strings.HasPrefix(address, "approvals.payease.example:") {
			address = approvals.Listener.Addr().String()
		}
		return (&net.Dialer{}).DialContext(ctx, network, address)
	}
	httpClient := &http.Client{Transport: transport}

	h := newHub(t)
	request, _ := requestObject(c.Request)
	h.offer(request)
	env := caseEnv(t, keys, c, h.server.URL)
	env["APPROVAL_SECRET"] = secret
	r := start(t, env, fixedClock{c.Signer.Now}, httpClient)
	defer r.stop(t)

	held := waitResult(t, h, r)["response"].(map[string]any)
	if held["status"] != "held" || held["signatures"] != nil {
		t.Fatalf("not held for approval: %v (%s)", held, r.logs.String())
	}
	state, _ := held["signer_state"].(string)
	if state == "" {
		t.Fatal("a held answer carries no state")
	}
	// A person approves in the organisation's own tool; Clikgate offers the request again with the state
	tool.mu.Lock()
	tool.approved = true
	tool.mu.Unlock()
	var again map[string]any
	_ = json.Unmarshal(request, &again)
	again["signer_state"] = state
	data, _ := json.Marshal(again)
	h.offer(data)
	signed := waitResult(t, h, r)["response"].(map[string]any)
	if signed["status"] != "signed" {
		t.Fatalf("not signed after approval: %v", signed)
	}
	want := expected(workedExample(t, "signed.the_worked_example"))
	if !reflect.DeepEqual(signed["signatures"], want["signatures"]) {
		t.Error("the approved message's signature differs from the vector's")
	}
	tool.mu.Lock()
	defer tool.mu.Unlock()
	if tool.calls < 2 || tool.badSig != 0 {
		t.Errorf("webhook calls %d, badly signed %d", tool.calls, tool.badSig)
	}
}

func TestServiceSignsWithBothKeysDuringAKeyChange(t *testing.T) {
	keys := readVectorKeys(t)
	c := workedExample(t, "signed.two_main_keys_during_a_key_change")
	h := newHub(t)
	request, _ := requestObject(c.Request)
	h.offer(request)
	r := start(t, caseEnv(t, keys, c, h.server.URL), fixedClock{c.Signer.Now}, nil)
	result := waitResult(t, h, r)
	r.stop(t)
	got := result["response"].(map[string]any)
	kids := []string{}
	for _, item := range got["signatures"].([]any)[0].([]any) {
		kids = append(kids, item.(map[string]any)["kid"].(string))
	}
	want := []string{keys["ed25519 live key 2"].KeyID, keys["ed25519 live key 1"].KeyID, keys["ed25519 backup key 1"].KeyID}
	if !reflect.DeepEqual(kids, want) {
		t.Fatalf("signed by %v, want the new key, the old key and the backup key %v", kids, want)
	}
	if !reflect.DeepEqual(got["signatures"], expected(c)["signatures"]) {
		t.Error("signatures differ from the vector")
	}
}

// fakeKMS is AWS KMS holding one Ed25519 key: the vector key, so the signature must be the vector's.
func fakeKMS(t *testing.T, key vectorKey) *httptest.Server {
	seed, _ := hex.DecodeString(key.SecretHex)
	public, _ := hex.DecodeString(key.PublicHex)
	private := ed25519.NewKeyFromSeed(seed)
	spki := append([]byte{0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00}, public...)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if !strings.HasPrefix(r.Header.Get("Authorization"), "AWS4-HMAC-SHA256 ") {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "application/x-amz-json-1.1")
		switch r.Header.Get("X-Amz-Target") {
		case "TrentService.GetPublicKey":
			_ = json.NewEncoder(w).Encode(map[string]any{"PublicKey": base64.StdEncoding.EncodeToString(spki), "KeySpec": "ECC_NIST_EDWARDS25519", "KeyUsage": "SIGN_VERIFY"})
		case "TrentService.Sign":
			var call struct {
				Message string `json:"Message"`
			}
			_ = json.Unmarshal(body, &call)
			message, _ := base64.StdEncoding.DecodeString(call.Message)
			_ = json.NewEncoder(w).Encode(map[string]any{"Signature": base64.StdEncoding.EncodeToString(ed25519.Sign(private, message))})
		default:
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	t.Cleanup(server.Close)
	return server
}

func TestServiceSignsWithAKeyVaultKey(t *testing.T) {
	keys := readVectorKeys(t)
	c := workedExample(t, "signed.the_worked_example")
	kms := fakeKMS(t, keys["ed25519 live key 1"])
	h := newHub(t)
	request, _ := requestObject(c.Request)
	h.offer(request)
	env := caseEnv(t, keys, c, h.server.URL)
	env["CLIKGATE_SIGNING_KEY"] = "aws-kms://eu-west-1/alias/clikgate-live"
	env["AWS_ENDPOINT_URL_KMS"] = kms.URL
	env["AWS_ACCESS_KEY_ID"] = "AKIASERVICETEST0000"
	env["AWS_SECRET_ACCESS_KEY"] = "service-test-secret-access-key"
	r := start(t, env, fixedClock{c.Signer.Now}, nil)
	result := waitResult(t, h, r)
	r.stop(t)
	got := result["response"].(map[string]any)
	if !reflect.DeepEqual(got["signatures"], expected(c)["signatures"]) {
		t.Fatalf("the key vault key's signature differs from the vector's: %v", got["signatures"])
	}
	logs := r.logs.String()
	if strings.Contains(logs, "service-test-secret-access-key") {
		t.Error("the vault credentials appear in the output")
	}
}

func TestServiceRefusesToStartWithoutWhatItNeeds(t *testing.T) {
	keys := readVectorKeys(t)
	live := keys["ed25519 live key 1"].secret()
	for name, env := range map[string]map[string]string{
		"no API key":          {"CLIKGATE_SIGNING_KEY": live},
		"not an API key":      {"CLIKGATE_API_KEY": "cgsk_live_nope", "CLIKGATE_SIGNING_KEY": live},
		"no signing key":      {"CLIKGATE_API_KEY": testAPIKey},
		"a key in a bad slot": {"CLIKGATE_API_KEY": testAPIKey, "CLIKGATE_SIGNING_TEST_KEY": live},
		"a bad address":       {"CLIKGATE_API_KEY": testAPIKey, "CLIKGATE_SIGNING_KEY": live, "CLIKGATE_SIGNING_LISTEN": "everywhere"},
		"a vault nobody can reach": {"CLIKGATE_API_KEY": testAPIKey, "CLIKGATE_SIGNING_KEY": "gcp-kms://projects/p/locations/l/keyRings/r/cryptoKeys/k",
			"GOOGLE_APPLICATION_CREDENTIALS": filepath.Join(t.TempDir(), "missing.json")},
	} {
		t.Run(name, func(t *testing.T) {
			r := start(t, env, nil, nil)
			select {
			case code := <-r.done:
				if code != exitError {
					t.Fatalf("exit %d", code)
				}
			case <-time.After(15 * time.Second):
				r.stop(t)
				t.Fatal("the service started")
			}
			if strings.Contains(r.logs.String(), live) {
				t.Fatal("the key appears in the output")
			}
		})
	}
}

func TestCheckLoadsKeysAndRulesWithoutConnecting(t *testing.T) {
	keys := readVectorKeys(t)
	c := workedExample(t, "signed.the_worked_example")
	h := newHub(t)
	text, code := child(t, "check", caseEnv(t, keys, c, h.server.URL), nil)
	if code != exitOK {
		t.Fatalf("exit %d: %s", code, text)
	}
	if !strings.Contains(text, "Clikgate signing is on: live key "+keys["ed25519 live key 1"].KeyID+" (secret key)") || !strings.Contains(text, "Ready:") {
		t.Errorf("check didn't print the start-up line: %s", text)
	}
	if strings.Contains(text, keys["ed25519 live key 1"].secret()) {
		t.Fatal("the key appears in the output")
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.leaseCalls != 0 {
		t.Fatal("check connected to Clikgate")
	}
}

func TestRulesExampleIsTheStarterFile(t *testing.T) {
	starter, err := os.ReadFile(filepath.Join("..", "..", "..", "signing", "deploy", "clikgate-signing.yaml"))
	if err != nil {
		t.Fatal("cannot read the starter rules file")
	}
	if rulesExample != string(starter) {
		t.Fatal("clikgate-signing.yaml here differs from the signing package's starter file: copy it again")
	}
	var out bytes.Buffer
	if cli(context.Background(), []string{"rules-example"}, deps{stdout: &out, stderr: &out, env: func(string) (string, bool) { return "", false }}) != exitOK || out.String() != rulesExample {
		t.Fatal("rules-example doesn't print the starter file")
	}
}

func TestUsage(t *testing.T) {
	none := func(string) (string, bool) { return "", false }
	for args, want := range map[string]int{"version": exitOK, "help": exitOK, "nonsense": exitUsage, "run extra": exitUsage} {
		var out bytes.Buffer
		if code := cli(context.Background(), strings.Fields(args), deps{stdout: &out, stderr: &out, env: none}); code != want {
			t.Errorf("%q: exit %d, want %d", args, code, want)
		}
	}
	var out bytes.Buffer
	cli(context.Background(), []string{"version"}, deps{stdout: &out, stderr: &out, env: none})
	if !strings.HasPrefix(out.String(), "clikgate-signing-service "+Version+" ") {
		t.Errorf("version printed %q", out.String())
	}
}

// freeAddress is a loopback address nothing listens on.
func freeAddress(t *testing.T) string {
	t.Helper()
	probe, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := probe.Addr().String()
	_ = probe.Close()
	return address
}

// getLocal asks the service's local address, waiting for it to open; header is sent when not empty.
func getLocal(t *testing.T, r *running, url, header, value string) (int, map[string]any) {
	t.Helper()
	request, _ := http.NewRequest(http.MethodGet, url, nil)
	if header != "" {
		request.Header.Set(header, value)
	}
	var response *http.Response
	var err error
	for i := 0; i < 200; i++ {
		response, err = http.DefaultClient.Do(request)
		if err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err != nil {
		t.Fatalf("%s didn't answer: %s", url, r.logs.String())
	}
	defer response.Body.Close()
	body := map[string]any{}
	_ = json.NewDecoder(response.Body).Decode(&body)
	return response.StatusCode, body
}

func TestServiceReadyzSaysWhenClikgateLastAnswered(t *testing.T) {
	keys := readVectorKeys(t)
	c := workedExample(t, "signed.the_worked_example")
	h := newHub(t)
	request, _ := requestObject(c.Request)
	h.offer(request)
	env := caseEnv(t, keys, c, h.server.URL)
	address := freeAddress(t)
	env["CLIKGATE_SIGNING_LISTEN"] = address
	r := start(t, env, fixedClock{c.Signer.Now}, nil)
	defer r.stop(t)
	waitResult(t, h, r)
	code, body := getLocal(t, r, "http://"+address+"/readyz", "", "")
	if code != http.StatusOK || body["connected"] != true || body["last_poll_at"] != time.Unix(c.Signer.Now, 0).UTC().Format(time.RFC3339) {
		t.Errorf("readyz answered %d %v after Clikgate answered", code, body)
	}
	if !strings.Contains(r.logs.String(), "/healthz, /readyz and the approval review page /approvals on "+address) {
		t.Errorf("the start-up line doesn't name what the local address serves: %s", r.logs.String())
	}
}

func TestServiceReadyzFailsWhileClikgateCantBeReached(t *testing.T) {
	keys := readVectorKeys(t)
	c := workedExample(t, "signed.the_worked_example")
	h := newHub(t)
	h.failLeases = 1 << 30
	env := caseEnv(t, keys, c, h.server.URL)
	address := freeAddress(t)
	env["CLIKGATE_SIGNING_LISTEN"] = address
	r := start(t, env, fixedClock{c.Signer.Now}, nil)
	defer r.stop(t)
	code, body := getLocal(t, r, "http://"+address+"/healthz", "", "")
	if code != http.StatusOK || body["status"] != "ok" || body["connected"] != false || body["last_poll_at"] != nil {
		t.Errorf("healthz answered %d %v: it is liveness only, and must say no poll was answered", code, body)
	}
	code, body = getLocal(t, r, "http://"+address+"/readyz", "", "")
	if code != http.StatusServiceUnavailable || body["status"] != "not_connected" {
		t.Errorf("readyz answered %d %v while Clikgate couldn't be reached", code, body)
	}
}

func TestPollRecorderCountsOnlyAnsweredLeaseCalls(t *testing.T) {
	answer := http.StatusOK
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(answer) }))
	defer server.Close()
	now := time.Unix(1_800_000_000, 0)
	p := &pollRecorder{clock: fixedClock{now.Unix()}}
	client := p.client(nil)
	call := func(method, path string) {
		request, _ := http.NewRequest(method, server.URL+path, nil)
		response, err := client.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		_ = response.Body.Close()
	}
	answer = http.StatusUnauthorized
	call(http.MethodPost, "/v1/signing/requests/lease")
	call(http.MethodGet, "/v1/signing/requests/lease")
	answer = http.StatusOK
	call(http.MethodPost, "/v1/signing/requests/req_1/result")
	if _, connected := p.status(); connected || p.last.Load() != 0 {
		t.Fatal("a refused poll, a GET or another call counted as an answered poll")
	}
	call(http.MethodPost, "/v1/signing/requests/lease")
	if _, connected := p.status(); !connected {
		t.Fatal("an answered poll didn't count")
	}
	p.clock = fixedClock{now.Add(readyWithin + time.Second).Unix()}
	if _, connected := p.status(); connected {
		t.Fatal("a poll older than readyWithin still counts")
	}
}

// withApprovalLinks points env at a rules file in approval mode with review links, so /approvals is the review page.
func withApprovalLinks(t *testing.T, env map[string]string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "clikgate-signing.yaml")
	rules := "version: 1\nmode: approval\napproval:\n  links:\n    base_url: https://admin.example.com/approvals\n    notify_webhook: https://hooks.example.com/x\n    notify_secret_env: NOTIFY_SECRET\n"
	if err := os.WriteFile(path, []byte(rules), 0o600); err != nil {
		t.Fatal("cannot write the rules file")
	}
	env["CLIKGATE_SIGNING_RULES"] = path
	env["NOTIFY_SECRET"] = "notify-secret-for-tests"
}

func TestServiceApprovalsNeedTheApproverHeaderWhenSet(t *testing.T) {
	keys := readVectorKeys(t)
	c := workedExample(t, "signed.the_worked_example")
	h := newHub(t)
	env := caseEnv(t, keys, c, h.server.URL)
	address := freeAddress(t)
	env["CLIKGATE_SIGNING_LISTEN"] = address
	env["CLIKGATE_SIGNING_APPROVER_HEADER"] = "X-Signed-In-As"
	withApprovalLinks(t, env)
	r := start(t, env, fixedClock{c.Signer.Now}, nil)
	defer r.stop(t)
	if code, _ := getLocal(t, r, "http://"+address+"/approvals?token=x", "", ""); code != http.StatusUnauthorized {
		t.Errorf("/approvals without the approver header answered %d, want 401", code)
	}
	if code, _ := getLocal(t, r, "http://"+address+"/approvals?token=x", "X-Signed-In-As", "ada@example.com"); code != http.StatusForbidden {
		t.Errorf("/approvals with the approver header answered %d: the review page didn't get the request", code)
	}
	if code, _ := getLocal(t, r, "http://"+address+"/healthz", "", ""); code != http.StatusOK {
		t.Errorf("healthz needs no header, answered %d", code)
	}
	if !strings.Contains(r.logs.String(), "CLIKGATE_SIGNING_TRUSTED_PROXIES") {
		t.Error("no warning that the header isn't believed without a trusted proxy")
	}
}

func TestServiceApprovalsAnswerOnTheLocalAddress(t *testing.T) {
	keys := readVectorKeys(t)
	c := workedExample(t, "signed.the_worked_example")
	h := newHub(t)
	env := caseEnv(t, keys, c, h.server.URL)
	address := freeAddress(t)
	env["CLIKGATE_SIGNING_LISTEN"] = address
	withApprovalLinks(t, env)
	r := start(t, env, fixedClock{c.Signer.Now}, nil)
	defer r.stop(t)
	if code, _ := getLocal(t, r, "http://"+address+"/approvals?token=nonsense", "", ""); code != http.StatusForbidden {
		t.Errorf("/approvals with a bad link answered %d: it must reach the review page and be refused there (403): %s", code, r.logs.String())
	}
}

func TestServiceRefusesAnOpenAddressUnlessAsked(t *testing.T) {
	keys := readVectorKeys(t)
	live := keys["ed25519 live key 1"].secret()
	for _, address := range []string{":0", "0.0.0.0:0", "[::]:0", "192.0.2.10:8080", "signing.example.com:8080"} {
		t.Run(address, func(t *testing.T) {
			r := start(t, map[string]string{"CLIKGATE_API_KEY": testAPIKey, "CLIKGATE_SIGNING_KEY": live, "CLIKGATE_SIGNING_LISTEN": address}, nil, nil)
			select {
			case code := <-r.done:
				if code != exitError || !strings.Contains(r.logs.String(), "CLIKGATE_SIGNING_LISTEN_OPEN=true") {
					t.Fatalf("exit %d: %s", code, r.logs.String())
				}
			case <-time.After(15 * time.Second):
				r.stop(t)
				t.Fatal("the service opened an address other machines can reach without being asked")
			}
			if r.listen != 0 {
				t.Fatal("a port was opened")
			}
		})
	}
	t.Run("asked", func(t *testing.T) {
		c := workedExample(t, "signed.the_worked_example")
		h := newHub(t)
		env := caseEnv(t, keys, c, h.server.URL)
		env["CLIKGATE_SIGNING_LISTEN"] = "0.0.0.0:0"
		env["CLIKGATE_SIGNING_LISTEN_OPEN"] = "true"
		r := start(t, env, fixedClock{c.Signer.Now}, nil)
		deadline := time.Now().Add(10 * time.Second)
		for !strings.Contains(r.logs.String(), "is running") && time.Now().Before(deadline) {
			time.Sleep(20 * time.Millisecond)
		}
		r.stop(t)
		logs := r.logs.String()
		if r.listen != 1 || !strings.Contains(logs, "level=WARN") || !strings.Contains(logs, "can be reached from other machines") || !strings.Contains(logs, "/approvals") {
			t.Errorf("an open address opened without the warning: %s", logs)
		}
	})
}

func TestLoopback(t *testing.T) {
	for address, want := range map[string]bool{
		"127.0.0.1:8080": true, "127.9.9.9:1": true, "[::1]:8080": true, "localhost:8080": true, "LOCALHOST:1": true,
		":8080": false, "0.0.0.0:8080": false, "[::]:8080": false, "10.0.0.5:8080": false, "example.com:80": false, "bad": false,
	} {
		if got := loopback(address); got != want {
			t.Errorf("loopback(%q) = %v", address, got)
		}
	}
}
