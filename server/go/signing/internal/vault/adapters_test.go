package vault

// The adapters against stand-ins for the three vaults (a port of server/signing/test/vault.test.ts, without the
// engine): each stand-in holds a real key, answers the vault's own REST shapes, and checks what it is sent the way
// the real service would.

import (
	"context"
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

const (
	gcpKeys      = "projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys"
	awsKeyID     = "1234abcd-12ab-34cd-56ef-1234567890ab"
	azureVersion = "0123456789abcdef0123456789abcdef"
)

var testInput = []byte("clikgate-signature-v1\ninapp-message\nkeyid\n0000\n")

// fakeGCP answers as Cloud KMS and the metadata server do. wrongSigner, when set, signs in place of the key.
func fakeGCP(t *testing.T, keys map[string]testKey, wrongSigner *testKey) *network {
	return &network{handle: func(call sent) (int, any) {
		if strings.HasPrefix(call.url, "http://metadata.google.internal/") {
			if call.headers["Metadata-Flavor"] != "Google" {
				return 403, map[string]any{}
			}
			return 200, map[string]any{"access_token": "gcp-token-1", "expires_in": 3600}
		}
		if call.headers["Authorization"] != "Bearer gcp-token-1" {
			return 401, map[string]any{"error": map[string]any{"status": "UNAUTHENTICATED"}}
		}
		name := strings.TrimPrefix(call.url, "https://cloudkms.googleapis.com/v1/")
		name = strings.TrimSuffix(strings.TrimSuffix(name, "/publicKey"), ":asymmetricSign")
		item, ok := keys[name]
		if !ok {
			return 403, map[string]any{"error": map[string]any{"status": "PERMISSION_DENIED", "message": "Permission cloudkms.cryptoKeyVersions.viewPublicKey denied"}}
		}
		if strings.HasSuffix(call.url, "/publicKey") {
			algorithm := "EC_SIGN_P256_SHA256"
			if item.algorithm == sigcore.Ed25519 {
				algorithm = "EC_SIGN_ED25519"
			}
			return 200, map[string]any{"pem": item.pem(), "algorithm": algorithm}
		}
		body := jsonOf(call.body)
		signer := item
		if wrongSigner != nil {
			signer = *wrongSigner
		}
		if item.algorithm == sigcore.Ed25519 {
			data, isText := body["data"].(string)
			if !isText || body["digest"] != nil {
				t.Errorf("Ed25519 gets the signing input itself")
			}
			message, _ := base64.StdEncoding.DecodeString(data)
			return 200, map[string]any{"signature": base64Std(signSeed(signer, message))}
		}
		digest, _ := body["digest"].(map[string]any)
		text, isText := digest["sha256"].(string)
		if !isText || body["data"] != nil {
			t.Errorf("P-256 gets a digest")
		}
		message, _ := base64.StdEncoding.DecodeString(text)
		der, _ := sigcore.ECDSARawToDER(signer.signHighS(t, message))
		return 200, map[string]any{"signature": base64Std(der)}
	}}
}

func signSeed(key testKey, message []byte) []byte {
	if key.ed == nil {
		return nil
	}
	return ed25519.Sign(key.ed, message)
}

// fakeAWS answers as KMS does, after checking each request's signature by signing the same request itself.
func fakeAWS(t *testing.T, keys map[string]testKey) *network {
	return &network{handle: func(call sent) (int, any) {
		if call.url != "https://kms.eu-west-1.amazonaws.com/" {
			t.Errorf("AWS KMS was called at another address")
		}
		expected, err := SignAWSRequest(AWSRequest{
			Method: "POST", URL: call.url, Body: call.body, Region: "eu-west-1", Service: "kms", Now: testNow,
			Headers:     map[string]string{"content-type": "application/x-amz-json-1.1", "x-amz-target": call.headers["x-amz-target"]},
			Credentials: AWSCredentials{AccessKeyID: "AKIDTEST", SecretAccessKey: "test-secret", SessionToken: "session-1"},
		})
		if err != nil || call.headers["authorization"] != expected["authorization"] || call.headers["x-amz-security-token"] != "session-1" {
			return 400, map[string]any{"__type": "InvalidSignatureException"}
		}
		body := jsonOf(call.body)
		keyID, _ := body["KeyId"].(string)
		item, ok := keys[keyID]
		if !ok {
			return 400, map[string]any{"__type": "NotFoundException"}
		}
		if call.headers["x-amz-target"] == "TrentService.GetPublicKey" {
			spec := "ECC_NIST_P256"
			if item.algorithm == sigcore.Ed25519 {
				spec = "ECC_NIST_EDWARDS25519"
			}
			return 200, map[string]any{"PublicKey": base64Std(item.spki()), "KeySpec": spec, "KeyUsage": "SIGN_VERIFY"}
		}
		text, _ := body["Message"].(string)
		message, _ := base64.StdEncoding.DecodeString(text)
		if item.algorithm == sigcore.Ed25519 {
			if body["MessageType"] != "RAW" || body["SigningAlgorithm"] != "ED25519_SHA_512" || len(message) > 4096 {
				t.Errorf("Ed25519 is signed RAW with ED25519_SHA_512")
			}
			return 200, map[string]any{"Signature": base64Std(signSeed(item, message))}
		}
		if body["MessageType"] != "DIGEST" || body["SigningAlgorithm"] != "ECDSA_SHA_256" || len(message) != 32 {
			t.Errorf("P-256 is signed as a DIGEST with ECDSA_SHA_256")
		}
		der, _ := sigcore.ECDSARawToDER(item.signHighS(t, message))
		return 200, map[string]any{"Signature": base64Std(der)}
	}}
}

// fakeAzure answers as Key Vault and the App Service managed identity do.
func fakeAzure(t *testing.T, keys map[string]testKey) *network {
	return &network{handle: func(call sent) (int, any) {
		if strings.HasPrefix(call.url, "http://identity.local/token") {
			if call.headers["X-IDENTITY-HEADER"] != "identity-secret" || !strings.Contains(call.url, "resource=https%3A%2F%2Fvault.azure.net") {
				t.Errorf("the managed identity call is wrong")
			}
			return 200, map[string]any{"access_token": "azure-token-1", "expires_on": fmt.Sprint(testNow.Unix() + 3600)}
		}
		if call.headers["Authorization"] != "Bearer azure-token-1" {
			return 401, map[string]any{"error": map[string]any{"code": "Unauthorized"}}
		}
		rest, found := strings.CutPrefix(call.url, "https://payease.vault.azure.net/keys/")
		path, query, _ := strings.Cut(rest, "?")
		parts := strings.Split(path, "/")
		if !found || query != "api-version=7.4" || len(parts) < 2 || parts[1] != azureVersion {
			return 404, map[string]any{"error": map[string]any{"code": "KeyNotFound"}}
		}
		item, ok := keys[parts[0]]
		if !ok {
			return 404, map[string]any{"error": map[string]any{"code": "KeyNotFound"}}
		}
		if len(parts) == 2 {
			return 200, map[string]any{"key": map[string]any{"kid": call.url, "kty": "EC", "crv": "P-256", "x": base64URL(item.public[:32]), "y": base64URL(item.public[32:])}}
		}
		body := jsonOf(call.body)
		if body["alg"] != "ES256" {
			t.Errorf("Azure is asked for ES256")
		}
		text, _ := body["value"].(string)
		digest, _ := base64.RawURLEncoding.DecodeString(text)
		return 200, map[string]any{"value": base64URL(item.signHighS(t, digest))}
	}}
}

func TestGoogleCloudKMS(t *testing.T) {
	keys := vectorKeys(t)
	for _, algorithm := range []string{"ed25519", "p256"} {
		main := keys[algorithm+" live key 1"]
		spare := keys[algorithm+" backup key 1"]
		net := fakeGCP(t, map[string]testKey{gcpKeys + "/live/cryptoKeyVersions/1": main, gcpKeys + "/backup/cryptoKeyVersions/2": spare}, nil)
		resolver := NewResolver(Options{HTTP: net, LookupEnv: envOf(nil), Now: fixedNow})
		live, err := resolver.Resolve(background, "gcp-kms://"+gcpKeys+"/live", sigcore.KeyRoleLive)
		if err != nil {
			t.Fatalf("%s: the live key doesn't load", algorithm)
		}
		backup, err := resolver.Resolve(background, "gcp-kms://"+gcpKeys+"/backup/cryptoKeyVersions/2", sigcore.KeyRoleBackup)
		if err != nil {
			t.Fatalf("%s: the backup key doesn't load", algorithm)
		}
		if live.Source() != "gcp-kms" || live.PublicKey().Role != sigcore.KeyRoleLive || backup.PublicKey().Role != sigcore.KeyRoleBackup {
			t.Errorf("%s: the keys' source or roles are wrong", algorithm)
		}
		for round := 0; round < 2; round++ {
			for _, pair := range []struct {
				key  sigcore.SigningKey
				test testKey
			}{{live, main}, {backup, spare}} {
				signature, err := pair.key.Sign(background, testInput)
				if err != nil || !pair.test.verifies(testInput, signature) {
					t.Errorf("%s: the vault's signature doesn't verify, or its S is the larger", algorithm)
				}
				document := []byte(`{"v":1}`)
				if _, err := sigcore.SignDocument(background, pair.key, sigcore.PurposeInAppMessage, document); err != nil {
					t.Errorf("%s: SignDocument refuses the vault's signature", algorithm)
				}
			}
		}
		if got := len(net.requests("metadata.google.internal")); got != 1 {
			t.Errorf("%s: one token for all of it, not %d", algorithm, got)
		}
	}
}

func TestAWSKMS(t *testing.T) {
	keys := vectorKeys(t)
	for _, algorithm := range []string{"ed25519", "p256"} {
		main := keys[algorithm+" live key 1"]
		net := fakeAWS(t, map[string]testKey{awsKeyID: main, "arn:aws:kms:eu-west-1:123456789012:key/" + awsKeyID: main})
		env := map[string]string{"AWS_ACCESS_KEY_ID": "AKIDTEST", "AWS_SECRET_ACCESS_KEY": "test-secret", "AWS_SESSION_TOKEN": "session-1"}
		for _, reference := range []string{"aws-kms://eu-west-1/" + awsKeyID, "aws-kms://arn:aws:kms:eu-west-1:123456789012:key/" + awsKeyID} {
			key, err := NewResolver(Options{HTTP: net, LookupEnv: envOf(env), Now: fixedNow}).Resolve(background, reference, sigcore.KeyRoleLive)
			if err != nil {
				t.Fatalf("%s: the key doesn't load", algorithm)
			}
			if key.Source() != "aws-kms" {
				t.Errorf("%s: another source", algorithm)
			}
			signature, err := key.Sign(background, testInput)
			if err != nil || !main.verifies(testInput, signature) {
				t.Errorf("%s: the vault's signature doesn't verify, or its S is the larger", algorithm)
			}
		}
		for _, call := range net.requests("") {
			if strings.Contains(fmt.Sprint(call), "test-secret") {
				t.Errorf("%s: the secret access key travelled", algorithm)
			}
		}
	}
}

func TestAzureKeyVault(t *testing.T) {
	keys := vectorKeys(t)
	main := keys["p256 live key 1"]
	net := fakeAzure(t, map[string]testKey{"clikgate-live": main})
	env := map[string]string{"IDENTITY_ENDPOINT": "http://identity.local/token", "IDENTITY_HEADER": "identity-secret"}
	for _, reference := range []string{"azure-kv://payease.vault.azure.net/keys/clikgate-live/" + azureVersion, "azure-kv://payease/clikgate-live/" + azureVersion} {
		key, err := NewResolver(Options{HTTP: net, LookupEnv: envOf(env), Now: fixedNow}).Resolve(background, reference, sigcore.KeyRoleLive)
		if err != nil {
			t.Fatalf("the key doesn't load")
		}
		signature, err := key.Sign(background, testInput)
		if err != nil || !main.verifies(testInput, signature) {
			t.Errorf("the vault's signature doesn't verify, or its S is the larger")
		}
	}
	signs := net.requests("/sign?")
	if len(signs) == 0 {
		t.Fatalf("no signing call")
	}
	value, _ := jsonOf(signs[0].body)["value"].(string)
	if digest, _ := base64.RawURLEncoding.DecodeString(value); len(digest) != 32 {
		t.Errorf("the vault is sent a SHA-256 digest")
	}
	// Managed HSM asks for its own resource
	hsm := &network{handle: func(call sent) (int, any) { return 500, map[string]any{} }}
	_, _ = NewResolver(Options{HTTP: hsm, LookupEnv: envOf(env), Now: fixedNow}).Resolve(background, "azure-kv://payease.managedhsm.azure.net/keys/k/"+azureVersion, sigcore.KeyRoleLive)
	if calls := hsm.requests("identity.local"); len(calls) != 1 || !strings.Contains(calls[0].url, "resource=https%3A%2F%2Fmanagedhsm.azure.net") {
		t.Errorf("Managed HSM's token is asked for managedhsm.azure.net")
	}
}

func TestVaultProblemsAtStart(t *testing.T) {
	net := fakeGCP(t, map[string]testKey{}, nil)
	_, err := NewResolver(Options{HTTP: net, LookupEnv: envOf(nil), Now: fixedNow}).Resolve(background, "gcp-kms://"+gcpKeys+"/live", sigcore.KeyRoleLive)
	var verr *sigcore.VaultError
	if !errors.As(err, &verr) || !strings.Contains(err.Error(), "PERMISSION_DENIED") || strings.Contains(err.Error(), "gcp-token-1") || strings.Contains(err.Error(), "viewPublicKey") {
		t.Errorf("a vault that refuses names its reason and no credential, nor the rest of its answer")
	}
	for _, reference := range []string{"gcp-kms://projects/payease/cryptoKeys/live", "aws-kms://nowhere", "azure-kv://payease/key"} {
		_, err := NewResolver(Options{HTTP: net, LookupEnv: envOf(nil)}).Resolve(background, reference, sigcore.KeyRoleLive)
		if !errors.As(err, &verr) || err.Error() != errBadReference {
			t.Errorf("a reference that doesn't read is a VaultError")
		}
	}
	if _, err := Load(background, sigcore.VaultReference{Vault: "hashicorp"}, sigcore.KeyRoleLive, Options{HTTP: net}); !errors.As(err, &verr) {
		t.Errorf("an unknown vault is a VaultError")
	}
}

func TestLyingOrDownVault(t *testing.T) {
	keys := vectorKeys(t)
	main := keys["ed25519 live key 1"]
	other := keys["ed25519 live key 2"]
	lying := fakeGCP(t, map[string]testKey{gcpKeys + "/live/cryptoKeyVersions/1": main}, &other)
	key, err := NewResolver(Options{HTTP: lying, LookupEnv: envOf(nil), Now: fixedNow}).Resolve(background, "gcp-kms://"+gcpKeys+"/live", sigcore.KeyRoleLive)
	if err != nil {
		t.Fatalf("the key doesn't load")
	}
	if _, err := sigcore.SignDocument(background, key, sigcore.PurposeInAppMessage, []byte(`{"v":1}`)); err == nil {
		t.Errorf("another key's signature was used")
	}

	down := false
	healthy := fakeGCP(t, map[string]testKey{gcpKeys + "/live/cryptoKeyVersions/1": main}, nil)
	flaky := &network{handle: func(call sent) (int, any) {
		if down && strings.Contains(call.url, ":asymmetricSign") {
			return 503, map[string]any{"error": map[string]any{"status": "UNAVAILABLE"}}
		}
		return healthy.handle(call)
	}}
	second, err := NewResolver(Options{HTTP: flaky, LookupEnv: envOf(nil), Now: fixedNow}).Resolve(background, "gcp-kms://"+gcpKeys+"/live", sigcore.KeyRoleLive)
	if err != nil {
		t.Fatalf("the key doesn't load")
	}
	down = true
	_, err = sigcore.SignDocument(background, second, sigcore.PurposeInAppMessage, []byte(`{"v":1}`))
	var verr *sigcore.VaultError
	if !errors.As(err, &verr) || err.Error() != "Google Cloud KMS answered 503 (UNAVAILABLE)" {
		t.Errorf("a vault that is down is a VaultError that says so")
	}
	down = false
	if _, err := sigcore.SignDocument(background, second, sigcore.PurposeInAppMessage, []byte(`{"v":1}`)); err != nil {
		t.Errorf("the vault is back: signing works again")
	}
}

func TestAWSWebIdentity(t *testing.T) {
	net := &network{handle: func(call sent) (int, any) {
		return 200, map[string]any{"AssumeRoleWithWebIdentityResponse": map[string]any{"AssumeRoleWithWebIdentityResult": map[string]any{"Credentials": map[string]any{
			"AccessKeyId": "AKIDEXAMPLE", "SecretAccessKey": "secret", "SessionToken": "session", "Expiration": float64(testNow.Unix() + 3600),
		}}}}
	}}
	env := map[string]string{"AWS_WEB_IDENTITY_TOKEN_FILE": "/var/run/token", "AWS_ROLE_ARN": "arn:aws:iam::123456789012:role/clikgate-signer"}
	s := newSeams(Options{HTTP: net, LookupEnv: envOf(env), Now: fixedNow, ReadFile: filesOf(map[string]string{"/var/run/token": "the-web-identity-token\n"})})
	for _, region := range []string{"eu-west-1", "cn-north-1"} {
		found, err := awsCredentials(s, region)(background)
		if err != nil || found.AccessKeyID != "AKIDEXAMPLE" || found.SessionToken != "session" {
			t.Errorf("%s: no credentials from the web identity", region)
		}
	}
	calls := net.requests("")
	if len(calls) != 2 || calls[0].method != "POST" || calls[0].url != "https://sts.eu-west-1.amazonaws.com/" || calls[1].url != "https://sts.cn-north-1.amazonaws.com.cn/" {
		t.Errorf("STS is called with a POST, at each region's own domain")
	}
	for _, call := range calls {
		want := "Action=AssumeRoleWithWebIdentity&Version=2011-06-15&RoleSessionName=clikgate-signing&RoleArn=arn%3Aaws%3Aiam%3A%3A123456789012%3Arole%2Fclikgate-signer&WebIdentityToken=the-web-identity-token"
		if call.body != want || strings.Contains(call.url, "token") || call.headers["Accept"] != "application/json" {
			t.Errorf("the web identity token is sent in the body, never in the address")
		}
	}
	// A KMS endpoint of one's own is https, or http on this machine only
	for endpoint, allowed := range map[string]bool{
		"http://kms.payease.internal/":  false,
		"http://localhost.evil.com/":    false,
		"https://vpce.kms.example.com/": true,
		"http://127.0.0.1:4566/":        true,
		"http://[::1]":                  true,
	} {
		s := newSeams(Options{HTTP: &network{handle: func(sent) (int, any) { return 500, map[string]any{} }}, LookupEnv: envOf(map[string]string{"AWS_ENDPOINT_URL_KMS": endpoint}), Now: fixedNow})
		_, err := awsKMSKey(background, sigcore.VaultReference{Vault: "aws-kms", Region: "eu-west-1", KeyID: "k", Partition: "aws"}, sigcore.KeyRoleLive, s,
			func(ctxArg context.Context) (AWSCredentials, error) {
				return AWSCredentials{AccessKeyID: "a", SecretAccessKey: "b"}, nil
			})
		refused := err != nil && err.Error() == "AWS_ENDPOINT_URL_KMS must be an https address"
		if refused == allowed {
			t.Errorf("the KMS endpoint check is wrong for case %v", allowed)
		}
	}
}

func TestAWSContainerAndInstance(t *testing.T) {
	answer := map[string]any{"AccessKeyId": "AKIDC", "SecretAccessKey": "s", "Token": "t", "Expiration": testNow.Add(6 * 3600e9).Format("2006-01-02T15:04:05Z")}
	// The container address, with its authorization token from a file
	net := &network{handle: func(call sent) (int, any) { return 200, answer }}
	env := map[string]string{"AWS_CONTAINER_CREDENTIALS_RELATIVE_URI": "/v2/credentials/abc", "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE": "/token", "AWS_CONTAINER_AUTHORIZATION_TOKEN": "ignored"}
	s := newSeams(Options{HTTP: net, LookupEnv: envOf(env), Now: fixedNow, ReadFile: filesOf(map[string]string{"/token": " container-token \n"})})
	found, err := awsCredentials(s, "eu-west-1")(background)
	calls := net.requests("")
	if err != nil || found.SessionToken != "t" || len(calls) != 1 || calls[0].url != "http://169.254.170.2/v2/credentials/abc" || calls[0].headers["Authorization"] != "container-token" || calls[0].method != "GET" {
		t.Errorf("the container credentials address is asked with its token")
	}

	// The instance metadata service: a session token, the role's name, then its credentials
	instance := &network{handle: func(call sent) (int, any) {
		switch {
		case call.method == "PUT" && call.url == "http://169.254.169.254/latest/api/token" && call.headers["X-aws-ec2-metadata-token-ttl-seconds"] == "21600":
			return 200, "imds-session\n"
		case call.headers["X-aws-ec2-metadata-token"] != "imds-session":
			return 401, ""
		case call.url == "http://169.254.169.254/latest/meta-data/iam/security-credentials/":
			return 200, "signer role\nother"
		case call.url == "http://169.254.169.254/latest/meta-data/iam/security-credentials/signer%20role":
			return 200, answer
		}
		return 404, ""
	}}
	s = newSeams(Options{HTTP: instance, LookupEnv: envOf(nil), Now: fixedNow})
	found, err = awsCredentials(s, "eu-west-1")(background)
	if err != nil || found.AccessKeyID != "AKIDC" {
		t.Errorf("the instance metadata service gives the role's credentials")
	}
	// Outside AWS: no metadata service at all
	nothing := &network{handle: func(call sent) (int, any) { return 404, "" }}
	_, err = awsCredentials(newSeams(Options{HTTP: nothing, LookupEnv: envOf(nil), Now: fixedNow}), "eu-west-1")(background)
	if err == nil || err.Error() != "no AWS credentials were found for the key vault" {
		t.Errorf("no credentials anywhere says so")
	}
	// The environment comes first, and an empty key ID doesn't count
	s = newSeams(Options{HTTP: nothing, LookupEnv: envOf(map[string]string{"AWS_ACCESS_KEY_ID": "AKIDENV", "AWS_SECRET_ACCESS_KEY": "s", "AWS_SESSION_TOKEN": ""}), Now: fixedNow})
	if found, err := awsCredentials(s, "eu-west-1")(background); err != nil || found.AccessKeyID != "AKIDENV" || found.SessionToken != "" {
		t.Errorf("credentials from the environment")
	}
}

func TestGoogleServiceAccount(t *testing.T) {
	private, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("no RSA key")
	}
	der, _ := x509.MarshalPKCS8PrivateKey(private)
	keyPEM := string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
	account := `{"type":"service_account","client_email":"signer@payease.iam.gserviceaccount.com","private_key":` + jsonString(keyPEM) + `}`
	var assertionOK bool
	net := &network{handle: func(call sent) (int, any) {
		if call.url != "https://oauth2.googleapis.com/token" || call.method != "POST" || call.headers["Content-Type"] != "application/x-www-form-urlencoded" {
			return 400, map[string]any{}
		}
		form, err := url.ParseQuery(call.body)
		if err != nil || form.Get("grant_type") != "urn:ietf:params:oauth:grant-type:jwt-bearer" || !strings.HasPrefix(call.body, "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=") {
			return 400, map[string]any{}
		}
		parts := strings.Split(form.Get("assertion"), ".")
		if len(parts) == 3 {
			header, _ := base64.RawURLEncoding.DecodeString(parts[0])
			claims, _ := base64.RawURLEncoding.DecodeString(parts[1])
			signature, _ := base64.RawURLEncoding.DecodeString(parts[2])
			wantClaims := fmt.Sprintf(`{"iss":"signer@payease.iam.gserviceaccount.com","scope":"https://www.googleapis.com/auth/cloudkms","aud":"https://oauth2.googleapis.com/token","iat":%d,"exp":%d}`, testNow.Unix(), testNow.Unix()+3600)
			assertionOK = string(header) == `{"alg":"RS256","typ":"JWT"}` && string(claims) == wantClaims &&
				rsa.VerifyPKCS1v15(&private.PublicKey, crypto.SHA256, sigcore.SHA256([]byte(parts[0]+"."+parts[1])), signature) == nil
		}
		return 200, map[string]any{"access_token": "sa-token", "expires_in": "3599"}
	}}
	s := newSeams(Options{HTTP: net, LookupEnv: envOf(map[string]string{"GOOGLE_APPLICATION_CREDENTIALS": "/sa.json"}), Now: fixedNow, ReadFile: filesOf(map[string]string{"/sa.json": account})})
	token := gcpAccessToken(s)
	for i := 0; i < 2; i++ {
		if got, err := token(background); err != nil || got != "sa-token" {
			t.Errorf("no token from the service account")
		}
	}
	if !assertionOK || len(net.requests("")) != 1 {
		t.Errorf("the JWT assertion is wrong, or the token was not kept")
	}
	for name, file := range map[string]string{"user credentials": `{"type":"authorized_user"}`, "not json": `{`, "missing": ""} {
		files := map[string]string{"/sa.json": file}
		if name == "missing" {
			files = nil
		}
		s := newSeams(Options{HTTP: net, LookupEnv: envOf(map[string]string{"GOOGLE_APPLICATION_CREDENTIALS": "/sa.json"}), Now: fixedNow, ReadFile: filesOf(files)})
		_, err := gcpAccessToken(s)(background)
		var verr *sigcore.VaultError
		if !errors.As(err, &verr) || strings.Contains(err.Error(), "/sa.json") {
			t.Errorf("%s: a VaultError that doesn't name the file", name)
		}
	}
}

func TestAzureSignIns(t *testing.T) {
	net := &network{handle: func(call sent) (int, any) {
		return 200, map[string]any{"access_token": "azure-token", "expires_in": 3600}
	}}
	// A client secret: the form keeps the reference's order
	s := newSeams(Options{HTTP: net, LookupEnv: envOf(map[string]string{"AZURE_TENANT_ID": "tenant 1", "AZURE_CLIENT_ID": "client~1", "AZURE_CLIENT_SECRET": "se cret*"}), Now: fixedNow})
	if got, err := azureAccessToken(s, azureVault)(background); err != nil || got != "azure-token" {
		t.Errorf("no token from the client secret")
	}
	call := net.requests("")[0]
	if call.method != "POST" || call.url != "https://login.microsoftonline.com/tenant%201/oauth2/v2.0/token" ||
		call.body != "grant_type=client_credentials&client_id=client%7E1&scope=https%3A%2F%2Fvault.azure.net%2F.default&client_secret=se+cret*" {
		t.Errorf("the client secret sign-in is written another way")
	}
	// A workload identity token, from its file; another authority host
	net.calls = nil
	s = newSeams(Options{HTTP: net, Now: fixedNow, ReadFile: filesOf(map[string]string{"/wi": "jwt-token\n"}), LookupEnv: envOf(map[string]string{
		"AZURE_TENANT_ID": "t", "AZURE_CLIENT_ID": "c", "AZURE_FEDERATED_TOKEN_FILE": "/wi", "AZURE_AUTHORITY_HOST": "https://login.example.cn",
	})})
	if _, err := azureAccessToken(s, azureHSM)(background); err != nil {
		t.Errorf("no token from the workload identity")
	}
	call = net.requests("")[0]
	if call.url != "https://login.example.cn/t/oauth2/v2.0/token" ||
		call.body != "grant_type=client_credentials&client_id=c&scope=https%3A%2F%2Fmanagedhsm.azure.net%2F.default&client_assertion_type=urn%3Aietf%3Aparams%3Aoauth%3Aclient-assertion-type%3Ajwt-bearer&client_assertion=jwt-token" {
		t.Errorf("the workload identity sign-in is written another way")
	}
	// A virtual machine's managed identity, with a client ID
	net.calls = nil
	s = newSeams(Options{HTTP: net, Now: fixedNow, LookupEnv: envOf(map[string]string{"AZURE_CLIENT_ID": "c"})})
	if _, err := azureAccessToken(s, azureVault)(background); err != nil {
		t.Errorf("no token from the VM's managed identity")
	}
	call = net.requests("")[0]
	if call.method != "GET" || call.url != "http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https%3A%2F%2Fvault.azure.net&client_id=c" || call.headers["Metadata"] != "true" {
		t.Errorf("the VM managed identity call is written another way")
	}
}

func TestTokensAreKeptUntilShortlyBeforeTheyRunOut(t *testing.T) {
	now := testNow
	net := &network{handle: func(call sent) (int, any) { return 200, map[string]any{"access_token": "t", "expires_in": 600} }}
	token := gcpAccessToken(newSeams(Options{HTTP: net, LookupEnv: envOf(nil), Now: func() time.Time { return now }}))
	ask := func() {
		if _, err := token(background); err != nil {
			t.Fatalf("no token")
		}
	}
	ask()
	now = testNow.Add(479 * time.Second) // 2 minutes and 1 second before the end: kept
	ask()
	if got := len(net.requests("")); got != 1 {
		t.Errorf("the token was asked for again too soon")
	}
	now = testNow.Add(480 * time.Second) // 2 minutes before the end: asked again
	ask()
	if got := len(net.requests("")); got != 2 {
		t.Errorf("the token was not asked for again")
	}
	// An expiry that isn't a number keeps nothing, as in the reference
	odd := &network{handle: func(call sent) (int, any) { return 200, map[string]any{"access_token": "t", "expires_in": "soon"} }}
	token = gcpAccessToken(newSeams(Options{HTTP: odd, LookupEnv: envOf(nil), Now: fixedNow}))
	_, _ = token(background)
	_, _ = token(background)
	if got := len(odd.requests("")); got != 2 {
		t.Errorf("a token without a readable expiry was kept")
	}
}

func TestYourOwnSignIn(t *testing.T) {
	keys := vectorKeys(t)
	main := keys["p256 live key 1"]
	net := fakeAzure(t, map[string]testKey{"clikgate-live": main})
	asked := 0
	resolver := NewResolver(Options{HTTP: net, LookupEnv: envOf(nil), Now: fixedNow, AzureAccessToken: func(context.Context) (string, error) {
		asked++
		return "azure-token-1", nil
	}})
	key, err := resolver.Resolve(background, "azure-kv://payease/clikgate-live/"+azureVersion, sigcore.KeyRoleLive)
	if err != nil {
		t.Fatalf("the key doesn't load with your own token")
	}
	if _, err := key.Sign(background, testInput); err != nil || asked != 2 || len(net.requests("identity")) != 0 || len(net.requests("169.254")) != 0 {
		t.Errorf("your own token is asked for each call, and no sign-in is made")
	}
}
