package vault

// The pieces every adapter shares: a real HTTP server on this machine (deadline, answer size, the local AWS
// endpoint), error answers, the ECMAScript helpers, and that nothing secret is ever printed.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// A stand-in for AWS KMS on this machine, reached through a real *http.Client (AWS_ENDPOINT_URL_KMS may be http
// on the local machine only).
func TestLocalAWSEndpointOverRealHTTP(t *testing.T) {
	keys := vectorKeys(t)
	main := keys["p256 live key 1"]
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if r.Header.Get("X-Amz-Target") == "TrentService.GetPublicKey" {
			_ = json.NewEncoder(w).Encode(map[string]any{"PublicKey": base64Std(main.spki()), "KeySpec": "ECC_NIST_P256", "KeyUsage": "SIGN_VERIFY"})
			return
		}
		message := fromBase64(body["Message"])
		der, _ := sigcore.ECDSARawToDER(main.signHighS(t, message))
		_ = json.NewEncoder(w).Encode(map[string]any{"Signature": base64Std(der)})
	}))
	defer server.Close()
	env := map[string]string{"AWS_ENDPOINT_URL_KMS": server.URL + "/", "AWS_ACCESS_KEY_ID": "AKIDTEST", "AWS_SECRET_ACCESS_KEY": "test-secret"}
	key, err := NewResolver(Options{HTTP: server.Client(), LookupEnv: envOf(env), Now: fixedNow}).Resolve(background, "aws-kms://eu-west-1/"+awsKeyID, sigcore.KeyRoleLive)
	if err != nil {
		t.Fatalf("the key doesn't load from the local endpoint")
	}
	signature, err := key.Sign(background, testInput)
	if err != nil || !main.verifies(testInput, signature) {
		t.Errorf("no signature from the local endpoint")
	}
}

func TestDeadlineAndAnswerSize(t *testing.T) {
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/slow":
			// Sends a little, then never finishes: the deadline covers the whole call, not only the first byte
			w.WriteHeader(200)
			_, _ = w.Write([]byte("{"))
			w.(http.Flusher).Flush()
			select {
			case <-release:
			case <-r.Context().Done():
			}
		case "/large":
			_, _ = w.Write([]byte(`{"a":"` + strings.Repeat("x", maxAnswerBytes) + `"}`))
		case "/exact":
			_, _ = w.Write([]byte(`{"a":"` + strings.Repeat("x", maxAnswerBytes-8) + `"}`))
		}
	}))
	defer server.Close()
	defer close(release)
	s := newSeams(Options{HTTP: server.Client()})

	_, err := s.send(background, outgoing{method: "GET", url: server.URL + "/slow", timeout: 50 * time.Millisecond, who: "the vault"})
	if err == nil || err.Error() != "the vault didn't answer in time" {
		t.Errorf("a slow answer is stopped by the deadline")
	}
	ctx, cancel := context.WithCancel(background)
	cancel()
	_, err = s.send(ctx, outgoing{method: "GET", url: server.URL + "/slow", timeout: time.Second, who: "the vault"})
	if err == nil || err.Error() != "the call to the vault was stopped" {
		t.Errorf("a stopped context stops the call")
	}
	_, err = s.send(background, outgoing{method: "GET", url: server.URL + "/large", timeout: time.Second, who: "the vault"})
	if err == nil || err.Error() != "the vault answered with too much" {
		t.Errorf("an answer over 1 MiB is refused")
	}
	got, err := s.send(background, outgoing{method: "GET", url: server.URL + "/exact", timeout: time.Second, who: "the vault"})
	if err != nil || len(got.body) != maxAnswerBytes {
		t.Errorf("an answer of exactly 1 MiB is read")
	}
	_, err = s.send(background, outgoing{method: "GET", url: "http://127.0.0.1:1/", timeout: time.Second, who: "the vault"})
	if err == nil || err.Error() != "the vault couldn't be reached" {
		t.Errorf("an address nobody answers at")
	}
	// The default client doesn't follow redirects: a sign-in header never goes elsewhere
	redirect := httptest.NewServer(http.RedirectHandler("http://127.0.0.1:1/elsewhere", http.StatusFound))
	defer redirect.Close()
	got, err = newSeams(Options{}).send(background, outgoing{method: "GET", url: redirect.URL, timeout: time.Second, who: "the vault"})
	if err != nil || got.status != http.StatusFound {
		t.Errorf("a redirect is an answer")
	}
}

func TestErrorAnswers(t *testing.T) {
	for body, want := range map[string]string{
		`{"error":{"status":"PERMISSION_DENIED","message":"secret detail"}}`: "X answered 403 (PERMISSION_DENIED)",
		`{"error":{"code":"Forbidden"}}`:                                     "X answered 403 (Forbidden)",
		`{"__type":"AccessDeniedException","message":"m"}`:                   "X answered 403 (AccessDeniedException)",
		`{"error":{"status":7,"code":"later"}}`:                              "X answered 403",
		`{"error":{"code":"` + strings.Repeat("é", 100) + `"}}`:              "X answered 403 (" + strings.Repeat("é", 80) + ")",
		`not json`: "X answered 403",
		`{}`:       "X answered 403",
	} {
		_, err := readAnswer(answer{status: 403, body: []byte(body)}, "X")
		if err == nil || err.Error() != want {
			t.Errorf("another message for an error answer: %q", want)
		}
	}
	for _, body := range []string{"", "null", `"text"`, "{", "\ufeff{}"} {
		if _, err := readAnswer(answer{status: 200, body: []byte(body)}, "X"); err == nil || err.Error() != "X didn't answer JSON" {
			t.Errorf("an answer that isn't a JSON object")
		}
	}
	if object, err := readAnswer(answer{status: 200, body: []byte(`[1]`)}, "X"); err != nil || len(object) != 0 {
		t.Errorf("an array reads as an object without fields")
	}
}

func TestECMAScriptHelpers(t *testing.T) {
	if got := encodeURIComponent("a b/:~*'()!é"); got != "a%20b%2F%3A~*'()!%C3%A9" {
		t.Errorf("encodeURIComponent: %s", got)
	}
	if got := formEncode("a b/~*-._é"); got != "a+b%2F%7E*-._%C3%A9" {
		t.Errorf("form encoding: %s", got)
	}
	if got := jsTrim("\ufeff\u00a0 token \n\u2028"); got != "token" {
		t.Errorf("trim")
	}
	for _, item := range []struct {
		value   any
		present bool
		want    float64
	}{
		{nil, false, math.NaN()}, {nil, true, 0}, {true, true, 1}, {3599.0, true, 3599}, {" 3599 ", true, 3599}, {"", true, 0},
		{"1e3", true, 1000}, {".5", true, 0.5}, {"0x10", true, 16}, {"Infinity", true, math.Inf(1)}, {"soon", true, math.NaN()},
		{"inf", true, math.NaN()}, {"1_000", true, math.NaN()}, {map[string]any{}, true, math.NaN()},
	} {
		got := jsNumber(item.value, item.present)
		if got != item.want && !(math.IsNaN(got) && math.IsNaN(item.want)) {
			t.Errorf("Number(%v) is %v", item.value, got)
		}
	}
	for text, want := range map[string]string{"AQID": "010203", "AQI": "0102", "AQI=": "0102", "-_8": "fbff", "+/8=": "fbff", "AQ ID": "010203", "A": "", "AQID=AQID": "010203"} {
		if got := sigcore.HexEncode(fromBase64(text)); got != want {
			t.Errorf("fromBase64(%s) is %s", text, got)
		}
	}
	if len(fromBase64(42)) != 0 {
		t.Errorf("a number reads as no bytes")
	}
	if got := canonicalQuery("b=2&a=x+y&&c&a=%2F"); got != "a=%2F&a=x%20y&b=2&c=" {
		t.Errorf("the canonical query is %s", got)
	}
	headers, err := SignAWSRequest(AWSRequest{Method: "GET", URL: "https://Example.com:443/p?x=1", Headers: map[string]string{"X-Note": "  a \t b  "}, Region: "r", Service: "s", Now: testNow})
	if err != nil || !strings.Contains(headers["authorization"], "SignedHeaders=host;x-amz-date;x-note,") {
		t.Errorf("signed header names are lowercase and sorted")
	}
}

// Nothing that holds a credential prints it, and no error carries one.
func TestNothingSecretIsShown(t *testing.T) {
	creds := AWSCredentials{AccessKeyID: "AKIDSHOWN", SecretAccessKey: "very-secret-key", SessionToken: "session-token-value"}
	data, _ := json.Marshal(creds)
	resolver := NewResolver(Options{AzureAccessToken: func(context.Context) (string, error) { return "tok", nil }})
	for _, text := range []string{
		fmt.Sprintf("%v %+v %#v %s", creds, creds, creds, creds), fmt.Sprint(&creds), string(data),
		fmt.Sprintf("%v %+v %#v", resolver, resolver, resolver),
	} {
		if strings.Contains(text, "very-secret-key") || strings.Contains(text, "session-token-value") || strings.Contains(text, "tok\"") {
			t.Errorf("a secret was shown")
		}
	}
	if string(data) != `{"access_key_id":"AKIDSHOWN"}` {
		t.Errorf("credentials in JSON show the key ID only")
	}

	// Errors from every adapter, with every sign-in secret set: none is in any message
	secrets := map[string]string{
		"AWS_ACCESS_KEY_ID": "AKIDSECRETCHECK", "AWS_SECRET_ACCESS_KEY": "aws-secret-value", "AWS_SESSION_TOKEN": "aws-session-value",
		"AZURE_TENANT_ID": "tenant", "AZURE_CLIENT_ID": "client", "AZURE_CLIENT_SECRET": "azure-secret-value",
	}
	for _, status := range []int{200, 400, 500} {
		net := &network{handle: func(call sent) (int, any) {
			return status, map[string]any{"access_token": "access-token-value", "error": map[string]any{"code": "Denied"}}
		}}
		resolver := NewResolver(Options{HTTP: net, LookupEnv: envOf(secrets), Now: fixedNow})
		for _, reference := range []string{"gcp-kms://" + gcpKeys + "/live", "aws-kms://eu-west-1/" + awsKeyID, "azure-kv://payease/k/" + azureVersion} {
			_, err := resolver.Resolve(background, reference, sigcore.KeyRoleLive)
			var verr *sigcore.VaultError
			if !errors.As(err, &verr) {
				t.Errorf("status %d: not a VaultError", status)
				continue
			}
			for _, secret := range []string{"aws-secret-value", "aws-session-value", "azure-secret-value", "access-token-value", "payease", gcpKeys} {
				if strings.Contains(err.Error(), secret) {
					t.Errorf("status %d: an error shows a secret or a reference", status)
				}
			}
		}
	}
}

func TestStoppedWhileWaitingForASignIn(t *testing.T) {
	entered := make(chan struct{})
	release := make(chan struct{})
	cache := newTokenCache(newSeams(Options{Now: fixedNow}), 0, func(ctx context.Context) (string, float64, error) {
		close(entered)
		<-release
		return "t", math.Inf(1), nil
	})
	done := make(chan struct{})
	go func() {
		_, _ = cache.get(background)
		close(done)
	}()
	<-entered
	ctx, cancel := context.WithCancel(background)
	cancel()
	if _, err := cache.get(ctx); err == nil {
		t.Errorf("a stopped caller doesn't wait for another's sign-in")
	}
	close(release)
	<-done
	if got, err := cache.get(background); err != nil || got != "t" {
		t.Errorf("the sign-in is kept")
	}
}
