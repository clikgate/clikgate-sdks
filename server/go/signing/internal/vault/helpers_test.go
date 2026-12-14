package vault

// What the tests of this package share: the vector files, the vector keys, and a stand-in for the network that
// records every request and answers it with a function. Failures name the case only, never a key, a token or a
// body.

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"math/big"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// vectorDir is where the vector files are, from this package's directory (server/go/signing/internal/vault).
var vectorDir = filepath.Join("..", "..", "..", "..", "conformance", "vectors", "signing")

// testNow is the fixed time of these tests (2026-01-01T00:00:00Z).
var testNow = time.Unix(1_767_225_600, 0).UTC()

func fixedNow() time.Time { return testNow }

func readVectorFile(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(vectorDir, name))
	if err != nil {
		t.Fatalf("cannot read the vector file %s", name)
	}
	return data
}

// testKey is one key of keys.json: its public half, and what a stand-in vault signs with.
type testKey struct {
	algorithm sigcore.KeyAlgorithm
	public    []byte
	ed        ed25519.PrivateKey
	ec        *ecdsa.PrivateKey
}

func vectorKeys(t *testing.T) map[string]testKey {
	t.Helper()
	var file struct {
		Keys []struct {
			Name      string `json:"name"`
			Algorithm string `json:"algorithm"`
			SecretHex string `json:"secret_hex"`
			PublicHex string `json:"public_hex"`
		} `json:"keys"`
	}
	if err := json.Unmarshal(readVectorFile(t, "keys.json"), &file); err != nil {
		t.Fatalf("keys.json doesn't read")
	}
	out := map[string]testKey{}
	for _, item := range file.Keys {
		secret, err1 := hex.DecodeString(item.SecretHex)
		public, err2 := hex.DecodeString(item.PublicHex)
		if err1 != nil || err2 != nil {
			t.Fatalf("vector key %s doesn't read", item.Name)
		}
		key := testKey{algorithm: sigcore.KeyAlgorithm(item.Algorithm), public: public}
		if key.algorithm == sigcore.Ed25519 {
			key.ed = ed25519.NewKeyFromSeed(secret)
		} else {
			// SEC 1 DER of the scalar, without the public point: crypto/x509 works the point out (as sigcore does)
			der := append([]byte{0x30, 0x31, 0x02, 0x01, 0x01, 0x04, 0x20}, secret...)
			der = append(der, 0xa0, 0x0a, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07)
			key.ec, err1 = x509.ParseECPrivateKey(der)
			if err1 != nil {
				t.Fatalf("vector key %s doesn't read", item.Name)
			}
		}
		out[item.Name] = key
	}
	return out
}

var (
	edSPKIPrefix, _ = hex.DecodeString("302a300506032b6570032100")
	ecSPKIPrefix, _ = hex.DecodeString("3059301306072a8648ce3d020106082a8648ce3d03010703420004")
)

// spki is the key's public half as a SubjectPublicKeyInfo in DER, as Google and AWS return it.
func (k testKey) spki() []byte {
	if k.algorithm == sigcore.Ed25519 {
		return append(append([]byte(nil), edSPKIPrefix...), k.public...)
	}
	return append(append([]byte(nil), ecSPKIPrefix...), k.public...)
}

func (k testKey) pem() string {
	return "-----BEGIN PUBLIC KEY-----\n" + base64.StdEncoding.EncodeToString(k.spki()) + "\n-----END PUBLIC KEY-----\n"
}

// signHighS signs a digest and returns R then S with the larger S: the vaults return whichever valid form they
// like, so the stand-ins return the one the adapters must change.
func (k testKey) signHighS(t *testing.T, digest []byte) []byte {
	t.Helper()
	r, s, err := ecdsa.Sign(rand.Reader, k.ec, digest)
	if err != nil {
		t.Fatalf("the stand-in can't sign")
	}
	half := new(big.Int).Rsh(sigcore.P256Order(), 1)
	if s.Cmp(half) <= 0 {
		s = new(big.Int).Sub(sigcore.P256Order(), s)
	}
	raw := make([]byte, 64)
	r.FillBytes(raw[:32])
	s.FillBytes(raw[32:])
	return raw
}

// verifies checks a 64-byte signature of a signing input with the key's public half, and that ECDSA's S is the
// smaller one.
func (k testKey) verifies(input, signature []byte) bool {
	if len(signature) != 64 {
		return false
	}
	if k.algorithm == sigcore.Ed25519 {
		return ed25519.Verify(ed25519.PublicKey(k.public), input, signature)
	}
	s := new(big.Int).SetBytes(signature[32:])
	if s.Cmp(new(big.Int).Rsh(sigcore.P256Order(), 1)) > 0 {
		return false
	}
	return ecdsa.Verify(&k.ec.PublicKey, sigcore.SHA256(input), new(big.Int).SetBytes(signature[:32]), s)
}

// sent is one request as the stand-in network saw it: header names exactly as the adapter wrote them.
type sent struct {
	method  string
	url     string
	headers map[string]string
	body    string
}

// network is the stand-in for the network: it records each request and answers with handle.
type network struct {
	mu     sync.Mutex
	calls  []sent
	handle func(call sent) (int, any)
}

func (n *network) Do(request *http.Request) (*http.Response, error) {
	call := sent{method: request.Method, url: request.URL.String(), headers: map[string]string{}}
	for name, values := range request.Header {
		call.headers[name] = strings.Join(values, ", ")
	}
	if request.Body != nil {
		data, _ := io.ReadAll(request.Body)
		call.body = string(data)
	}
	n.mu.Lock()
	n.calls = append(n.calls, call)
	n.mu.Unlock()
	status, body := n.handle(call)
	var text []byte
	switch value := body.(type) {
	case string:
		text = []byte(value)
	case []byte:
		text = value
	default:
		text, _ = json.Marshal(value)
	}
	return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(text))}, nil
}

// requests gives the recorded calls whose address contains part.
func (n *network) requests(part string) []sent {
	n.mu.Lock()
	defer n.mu.Unlock()
	var out []sent
	for _, call := range n.calls {
		if strings.Contains(call.url, part) {
			out = append(out, call)
		}
	}
	return out
}

// envOf makes a LookupEnv from a map: a name that isn't in it is not set.
func envOf(values map[string]string) func(string) (string, bool) {
	return func(name string) (string, bool) {
		value, ok := values[name]
		return value, ok
	}
}

// filesOf makes a ReadFile from a map of paths to contents.
func filesOf(files map[string]string) func(string) ([]byte, error) {
	return func(path string) ([]byte, error) {
		text, ok := files[path]
		if !ok {
			return nil, os.ErrNotExist
		}
		return []byte(text), nil
	}
}

// jsonOf reads a request body as JSON; nil when it isn't.
func jsonOf(body string) map[string]any {
	var out map[string]any
	if json.Unmarshal([]byte(body), &out) != nil {
		return nil
	}
	return out
}

var background = context.Background()
