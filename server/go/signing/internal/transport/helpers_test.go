package transport

// Shared by the tests of this package: the vector files, the vector keys, a logger that keeps what it was told, and
// a stand-in for Clikgate's signing API. Failures name the case only, never a key, a document or a message.

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go/signing/internal/engine"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// vectorDir is where the vector files are, from this package's directory (server/go/signing/internal/transport).
var vectorDir = filepath.Join("..", "..", "..", "..", "conformance", "vectors", "signing")

// testNow is the time of requests.json (and of the reference's tests).
const testNow = 1796083260

const testOrg = "org_01JE0000000000000000000000"

func loadVectors(t *testing.T, name string) map[string]any {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(vectorDir, name))
	if err != nil {
		t.Fatalf("cannot read the vector file %s", name)
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("cannot decode the vector file %s", name)
	}
	return out
}

func section(t *testing.T, file map[string]any, name string) []map[string]any {
	t.Helper()
	list, ok := file[name].([]any)
	if !ok {
		t.Fatalf("the vector section %s is missing", name)
	}
	out := make([]map[string]any, len(list))
	for i, item := range list {
		out[i], _ = item.(map[string]any)
	}
	return out
}

func str(value any) string {
	text, _ := value.(string)
	return text
}

// plain gives a value as JSON gives it back.
func plain(t *testing.T, value any) any {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("cannot write a value as JSON")
	}
	var out any
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("cannot read a value back")
	}
	return out
}

func same(t *testing.T, got, want any) bool {
	t.Helper()
	return reflect.DeepEqual(plain(t, got), plain(t, want))
}

// vectorKey is one key of keys.json.
type vectorKey struct {
	public  sigcore.PublicKey
	signing sigcore.SigningKey
	// secretText is the cgsk_… text; tests look for it (and its hex form) in what is shown.
	secretText string
	secretHex  string
}

var keysOnce struct {
	sync.Mutex
	keys map[string]vectorKey
}

func vectorKeys(t *testing.T) map[string]vectorKey {
	t.Helper()
	keysOnce.Lock()
	defer keysOnce.Unlock()
	if keysOnce.keys != nil {
		return keysOnce.keys
	}
	out := map[string]vectorKey{}
	for _, item := range section(t, loadVectors(t, "keys.json"), "keys") {
		name := str(item["name"])
		raw, ok := sigcore.HexDecode(str(item["secret_hex"]))
		if !ok {
			t.Fatalf("vector key %s doesn't read", name)
		}
		secret, err := sigcore.MakeSecretKey(sigcore.KeyRole(str(item["role"])), sigcore.KeyAlgorithm(str(item["algorithm"])), raw)
		if err != nil {
			t.Fatalf("vector key %s doesn't read", name)
		}
		signing, err := sigcore.LocalSigningKey(secret)
		if err != nil {
			t.Fatalf("vector key %s can't sign", name)
		}
		parts, _ := item["secret_parts"].([]any)
		text := ""
		for _, part := range parts {
			text += str(part)
		}
		out[name] = vectorKey{public: signing.PublicKey(), signing: signing, secretText: text, secretHex: str(item["secret_hex"])}
	}
	keysOnce.keys = out
	return out
}

func key(t *testing.T, name string) vectorKey {
	t.Helper()
	found, ok := vectorKeys(t)[name]
	if !ok {
		t.Fatalf("no vector key %s", name)
	}
	return found
}

// line is one log line a memoryLogger kept.
type line struct {
	level, message string
	fields         engine.Fields
}

// memoryLogger keeps what it was told.
type memoryLogger struct {
	mu    sync.Mutex
	lines []line
}

func (m *memoryLogger) add(level, message string, fields engine.Fields) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.lines = append(m.lines, line{level: level, message: message, fields: fields})
}

func (m *memoryLogger) Info(message string, fields engine.Fields)  { m.add("info", message, fields) }
func (m *memoryLogger) Warn(message string, fields engine.Fields)  { m.add("warn", message, fields) }
func (m *memoryLogger) Error(message string, fields engine.Fields) { m.add("error", message, fields) }
func (m *memoryLogger) Debug(message string, fields engine.Fields) { m.add("debug", message, fields) }

func (m *memoryLogger) has(level, code string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, l := range m.lines {
		if l.level == level && l.fields["code"] == code {
			return true
		}
	}
	return false
}

func noEnv(string) (string, bool) { return "", false }

func fixedNow() time.Time { return time.Unix(testNow, 0) }

// newSigner makes a signer with the given options and the test defaults.
func newSigner(t *testing.T, options engine.Options) *engine.Signer {
	t.Helper()
	if options.Env == nil {
		options.Env = noEnv
	}
	if options.Logger == nil {
		options.Logger = &memoryLogger{}
	}
	signer, err := engine.NewSigner(context.Background(), options)
	if err != nil || signer == nil {
		t.Fatalf("the signer could not be made")
	}
	return signer
}

// fakeAPI is a stand-in for Clikgate's signing API with functions for each call.
type fakeAPI struct {
	mode             sigcore.Mode
	lease            func(body LeaseBody) (*LeaseAnswer, error)
	result           func(id, leaseID string, response *engine.Response) (ResultAnswer, error)
	getRequest       func(id string) (any, error)
	submitApproval   func(id, token string) error
	submitRevocation func(notice Notice) error
}

func (f *fakeAPI) Mode() sigcore.Mode { return f.mode }

func (f *fakeAPI) Lease(_ context.Context, body LeaseBody) (*LeaseAnswer, error) {
	if f.lease == nil {
		return &LeaseAnswer{}, nil
	}
	return f.lease(body)
}

func (f *fakeAPI) Result(_ context.Context, id, leaseID string, response *engine.Response) (ResultAnswer, error) {
	if f.result == nil {
		return ResultAccepted, nil
	}
	return f.result(id, leaseID, response)
}

func (f *fakeAPI) GetRequest(_ context.Context, id string) (any, error) {
	if f.getRequest == nil {
		return nil, nil
	}
	return f.getRequest(id)
}

func (f *fakeAPI) SubmitApproval(_ context.Context, id, token string) error {
	if f.submitApproval == nil {
		return nil
	}
	return f.submitApproval(id, token)
}

func (f *fakeAPI) SubmitRevocation(_ context.Context, notice Notice) error {
	if f.submitRevocation == nil {
		return nil
	}
	return f.submitRevocation(notice)
}

// readJSON reads a text as a request is read.
func readJSON(t *testing.T, text string) any {
	t.Helper()
	value, err := sigcore.ParseJSON([]byte(text))
	if err != nil {
		t.Fatalf("a test value is not JSON")
	}
	return value
}

// logLines collects slog lines as text.
type logLines struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (l *logLines) Write(p []byte) (int, error) {
	_, _ = collected.Write(p)
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.Write(p)
}

func (l *logLines) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.String()
}

func (l *logLines) logger() *slog.Logger {
	return slog.New(slog.NewTextHandler(l, &slog.HandlerOptions{Level: slog.LevelDebug}))
}

func (l *logLines) has(level, code string) bool {
	for _, text := range strings.Split(l.String(), "\n") {
		if strings.Contains(text, "level="+level+" ") && strings.Contains(text, "code="+code) {
			return true
		}
	}
	return false
}
