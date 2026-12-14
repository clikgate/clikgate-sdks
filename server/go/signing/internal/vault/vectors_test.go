package vault

// Runs the parts of vaults.json that belong to the adapters (the reference-reading part runs in sigcore):
//
//   - sigv4: AWS Signature Version 4 on AWS's own published example, to the exact authorization header;
//   - exchanges: for each vault and algorithm, the adapter is loaded against a stand-in vault and asked for one
//     signature: the request it sends must be exactly the vector's (method, address, headers, body, byte for
//     byte) and the 64 bytes it returns must be the vector's signature.

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

type vaultsFile struct {
	SigV4 struct {
		Request struct {
			Method               string   `json:"method"`
			URL                  string   `json:"url"`
			Region               string   `json:"region"`
			Service              string   `json:"service"`
			AccessKeyID          string   `json:"access_key_id"`
			SecretAccessKeyParts []string `json:"secret_access_key_parts"`
			Time                 string   `json:"time"`
		} `json:"request"`
		Authorization string `json:"authorization"`
		XAmzDate      string `json:"x_amz_date"`
	} `json:"sigv4"`
	Exchanges []struct {
		Name         string `json:"name"`
		Vault        string `json:"vault"`
		Algorithm    string `json:"algorithm"`
		SigningInput string `json:"signing_input"`
		SignRequest  struct {
			Method string          `json:"method"`
			URL    string          `json:"url"`
			Target string          `json:"target"`
			Body   json.RawMessage `json:"body"`
		} `json:"sign_request"`
		SignResponse json.RawMessage `json:"sign_response"`
		SignatureHex string          `json:"signature_hex"`
	} `json:"exchanges"`
}

func loadVaults(t *testing.T) vaultsFile {
	t.Helper()
	var file vaultsFile
	if err := json.Unmarshal(readVectorFile(t, "vaults.json"), &file); err != nil {
		t.Fatalf("vaults.json doesn't read")
	}
	return file
}

func TestVectorsSigV4(t *testing.T) {
	vector := loadVaults(t).SigV4
	when, err := time.Parse(time.RFC3339, vector.Request.Time)
	if err != nil {
		t.Fatalf("sigv4: the time doesn't read")
	}
	headers, err := SignAWSRequest(AWSRequest{
		Method:      vector.Request.Method,
		URL:         vector.Request.URL,
		Headers:     map[string]string{},
		Body:        "",
		Region:      vector.Request.Region,
		Service:     vector.Request.Service,
		Credentials: AWSCredentials{AccessKeyID: vector.Request.AccessKeyID, SecretAccessKey: strings.Join(vector.Request.SecretAccessKeyParts, "")},
		Now:         when,
	})
	if err != nil {
		t.Fatalf("sigv4: the request can't be signed")
	}
	if headers["authorization"] != vector.Authorization {
		t.Errorf("sigv4: another authorization header")
	}
	if headers["x-amz-date"] != vector.XAmzDate {
		t.Errorf("sigv4: another x-amz-date")
	}
	if _, ok := headers["x-amz-security-token"]; ok || len(headers) != 2 {
		t.Errorf("sigv4: other headers than x-amz-date and authorization")
	}
}

// The stand-in credentials and tokens of the exchanges.
const (
	exchangeGCPToken   = "gcp-token-1"
	exchangeAzureToken = "azure-token-1"
)

var exchangeAWS = AWSCredentials{AccessKeyID: "AKIDTEST", SecretAccessKey: "test-secret", SessionToken: "session-1"}

func TestVectorsExchanges(t *testing.T) {
	file := loadVaults(t)
	keys := vectorKeys(t)
	if len(file.Exchanges) != 5 {
		t.Fatalf("exchanges: expected 5 cases")
	}
	for _, item := range file.Exchanges {
		t.Run(item.Name, func(t *testing.T) {
			key := keys["ed25519 live key 1"]
			if item.Algorithm == "p256" {
				key = keys["p256 live key 1"]
			}
			var wantBody bytes.Buffer
			if err := json.Compact(&wantBody, item.SignRequest.Body); err != nil {
				t.Fatalf("the vector body doesn't read")
			}
			// The stand-in answers the sign-in and the public key read, then the signing call with the vector's answer
			net := &network{handle: func(call sent) (int, any) {
				switch {
				case strings.HasPrefix(call.url, "http://metadata.google.internal/"):
					return 200, map[string]any{"access_token": exchangeGCPToken, "expires_in": 3600}
				case strings.HasPrefix(call.url, "http://identity.local/"):
					return 200, map[string]any{"access_token": exchangeAzureToken, "expires_on": testNow.Unix() + 3600}
				case strings.HasSuffix(call.url, "/publicKey"):
					return 200, map[string]any{"pem": key.pem(), "algorithm": map[string]string{"ed25519": "EC_SIGN_ED25519", "p256": "EC_SIGN_P256_SHA256"}[item.Algorithm]}
				case call.headers["x-amz-target"] == "TrentService.GetPublicKey":
					return 200, map[string]any{"PublicKey": base64Std(key.spki()), "KeySpec": map[string]string{"ed25519": "ECC_NIST_EDWARDS25519", "p256": "ECC_NIST_P256"}[item.Algorithm], "KeyUsage": "SIGN_VERIFY"}
				case strings.HasPrefix(call.url, "https://payease.vault.azure.net/") && call.method == "GET":
					return 200, map[string]any{"key": map[string]any{"kty": "EC", "crv": "P-256", "x": base64URL(key.public[:32]), "y": base64URL(key.public[32:])}}
				}
				return 200, []byte(item.SignResponse)
			}}
			reference := map[string]string{
				"gcp-kms":  "gcp-kms://projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live",
				"aws-kms":  "aws-kms://eu-west-1/1234abcd-12ab-34cd-56ef-1234567890ab",
				"azure-kv": "azure-kv://payease/clikgate-live/0123456789abcdef0123456789abcdef",
			}[item.Vault]
			env := map[string]string{
				"AWS_ACCESS_KEY_ID": exchangeAWS.AccessKeyID, "AWS_SECRET_ACCESS_KEY": exchangeAWS.SecretAccessKey, "AWS_SESSION_TOKEN": exchangeAWS.SessionToken,
				"IDENTITY_ENDPOINT": "http://identity.local/token", "IDENTITY_HEADER": "identity-secret",
			}
			resolver := NewResolver(Options{HTTP: net, LookupEnv: envOf(env), Now: fixedNow})
			loaded, err := resolver.Resolve(background, reference, sigcore.KeyRoleLive)
			if err != nil {
				t.Fatalf("the key doesn't load")
			}
			if loaded.Source() != item.Vault || loaded.PublicKey().Algorithm != sigcore.KeyAlgorithm(item.Algorithm) || !bytes.Equal(loaded.PublicKey().Bytes, key.public) {
				t.Errorf("the key read from the vault is another")
			}
			signature, err := loaded.Sign(background, []byte(item.SigningInput))
			if err != nil {
				t.Fatalf("no signature")
			}
			if hex.EncodeToString(signature) != item.SignatureHex {
				t.Errorf("another signature")
			}
			if !key.verifies([]byte(item.SigningInput), signature) {
				t.Errorf("the signature doesn't verify")
			}

			// The signing call: the last one made
			calls := net.requests("")
			call := calls[len(calls)-1]
			if call.method != item.SignRequest.Method || call.url != item.SignRequest.URL {
				t.Errorf("the signing call went elsewhere")
			}
			if call.body != wantBody.String() {
				t.Errorf("the signing call sent another body")
			}
			var want map[string]string
			switch item.Vault {
			case "gcp-kms":
				want = map[string]string{"Authorization": "Bearer " + exchangeGCPToken, "Content-Type": "application/json"}
			case "azure-kv":
				want = map[string]string{"Authorization": "Bearer " + exchangeAzureToken, "Content-Type": "application/json"}
			case "aws-kms":
				signed, err := SignAWSRequest(AWSRequest{
					Method: "POST", URL: item.SignRequest.URL, Body: wantBody.String(), Region: "eu-west-1", Service: "kms", Credentials: exchangeAWS, Now: testNow,
					Headers: map[string]string{"content-type": "application/x-amz-json-1.1", "x-amz-target": item.SignRequest.Target},
				})
				if err != nil {
					t.Fatalf("the expected AWS headers can't be made")
				}
				want = signed
				if want["x-amz-target"] != item.SignRequest.Target || want["x-amz-security-token"] != exchangeAWS.SessionToken || want["x-amz-date"] != "20260101T000000Z" {
					t.Errorf("the expected AWS headers are wrong")
				}
			}
			if !reflect.DeepEqual(call.headers, want) {
				t.Errorf("the signing call sent other headers")
			}
		})
	}
}

// The exchanges again, with answers that can't be used: every one is an error, never a signature.
func TestVectorsExchangesBadAnswers(t *testing.T) {
	file := loadVaults(t)
	keys := vectorKeys(t)
	for _, item := range file.Exchanges {
		if item.Algorithm != "p256" {
			continue
		}
		key := keys["p256 live key 1"]
		for name, answer := range map[string]any{
			"not der":       map[string]any{"signature": base64Std(make([]byte, 64)), "Signature": base64Std(make([]byte, 64)), "value": "AAAA"},
			"der with tail": map[string]any{"signature": base64Std(append(mustDER(t, key), 0)), "Signature": base64Std(append(mustDER(t, key), 0)), "value": base64URL(make([]byte, 65))},
			"empty":         map[string]any{},
		} {
			net := &network{handle: func(call sent) (int, any) {
				switch {
				case strings.HasPrefix(call.url, "http://metadata.google.internal/"), strings.HasPrefix(call.url, "http://identity.local/"):
					return 200, map[string]any{"access_token": "token"}
				case strings.HasSuffix(call.url, "/publicKey"):
					return 200, map[string]any{"pem": key.pem(), "algorithm": "EC_SIGN_P256_SHA256"}
				case call.headers["x-amz-target"] == "TrentService.GetPublicKey":
					return 200, map[string]any{"PublicKey": base64Std(key.spki()), "KeySpec": "ECC_NIST_P256", "KeyUsage": "SIGN_VERIFY"}
				case call.method == "GET":
					return 200, map[string]any{"key": map[string]any{"kty": "EC-HSM", "crv": "P-256", "x": base64URL(key.public[:32]), "y": base64URL(key.public[32:])}}
				}
				return 200, answer
			}}
			reference := map[string]string{
				"gcp-kms":  "gcp-kms://projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live",
				"aws-kms":  "aws-kms://eu-west-1/1234abcd-12ab-34cd-56ef-1234567890ab",
				"azure-kv": "azure-kv://payease/clikgate-live/0123456789abcdef0123456789abcdef",
			}[item.Vault]
			env := map[string]string{"AWS_ACCESS_KEY_ID": "AKIDTEST", "AWS_SECRET_ACCESS_KEY": "test-secret", "IDENTITY_ENDPOINT": "http://identity.local/token", "IDENTITY_HEADER": "h"}
			loaded, err := NewResolver(Options{HTTP: net, LookupEnv: envOf(env), Now: fixedNow}).Resolve(background, reference, sigcore.KeyRoleLive)
			if err != nil {
				t.Fatalf("exchanges %s: the key doesn't load", item.Name)
			}
			_, err = loaded.Sign(background, []byte(item.SigningInput))
			var verr *sigcore.VaultError
			if !errors.As(err, &verr) {
				t.Errorf("exchanges %s, %s: not a VaultError", item.Name, name)
			}
		}
	}
}

// mustDER is a valid DER signature from the key, to put something after.
func mustDER(t *testing.T, key testKey) []byte {
	t.Helper()
	der, err := sigcore.ECDSARawToDER(key.signHighS(t, make([]byte, 32)))
	if err != nil {
		t.Fatalf("no DER")
	}
	return der
}
