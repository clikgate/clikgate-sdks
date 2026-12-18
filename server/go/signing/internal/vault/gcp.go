package vault

// Port of signing/src/vault/gcp.ts: Google Cloud KMS (SPEC 16). The key stays in KMS; this sends it the signing
// input (Ed25519) or its SHA-256 (P-256) and reads the signature back. REST calls only, no client library.

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"math"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

const (
	gcpScope    = "https://www.googleapis.com/auth/cloudkms"
	gcpMetadata = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"
	gcpTokenURI = "https://oauth2.googleapis.com/token"
	gcpKMS      = "https://cloudkms.googleapis.com/v1/"
)

// gcpAccessToken signs in to Google for Cloud KMS, from (in this order) a service account file named by
// GOOGLE_APPLICATION_CREDENTIALS, or the metadata server of Cloud Run, GKE and Compute Engine. The token is kept
// until two minutes before it runs out.
func gcpAccessToken(s *seams) func(ctx context.Context) (string, error) {
	cache := newTokenCache(s, 120_000, func(ctx context.Context) (string, float64, error) {
		if file, ok := s.env("GOOGLE_APPLICATION_CREDENTIALS"); ok && file != "" {
			return gcpServiceAccountToken(ctx, s, file)
		}
		got, err := s.send(ctx, outgoing{method: "GET", url: gcpMetadata, headers: map[string]string{"Metadata-Flavor": "Google"}, timeout: metadataTimeout, who: "the Google metadata server"})
		if err != nil {
			return "", 0, err
		}
		answer, err := readAnswer(got, "the Google metadata server")
		if err != nil {
			return "", 0, err
		}
		return gcpToken(s, answer, "the Google metadata server returned no access token")
	})
	return cache.get
}

// gcpToken reads access_token and expires_in (one hour when it isn't given) from a Google sign-in answer.
func gcpToken(s *seams, answer map[string]any, missing string) (string, float64, error) {
	token, ok := stringField(answer, "access_token")
	if !ok {
		return "", 0, vaultError(missing)
	}
	seconds := 3600.0
	if value, present := field(answer, "expires_in"); present && value != nil {
		seconds = jsNumber(value, true)
	}
	return token, float64(s.nowMillis()) + seconds*1000, nil
}

// The JSON Web Token parts of a service account sign-in, in the reference's field order.
type jwtHeader struct {
	Alg string `json:"alg"`
	Typ string `json:"typ"`
}

type jwtClaims struct {
	Iss   string `json:"iss"`
	Scope string `json:"scope"`
	Aud   string `json:"aud"`
	Iat   int64  `json:"iat"`
	Exp   int64  `json:"exp"`
}

// gcpServiceAccountToken signs in with a service account key: a JSON Web Token signed with the account's RSA key
// (RS256), exchanged for an access token at the account's token address. The token goes in the body of a POST.
func gcpServiceAccountToken(ctx context.Context, s *seams, file string) (string, float64, error) {
	text, err := s.readText(file, "the Google credentials file")
	if err != nil {
		return "", 0, err
	}
	parsed, err := sigcore.ParseJSON([]byte(text))
	if err != nil {
		return "", 0, vaultError("the Google credentials file can't be read")
	}
	account, _ := parsed.(map[string]any)
	kind, _ := stringField(account, "type")
	email, hasEmail := stringField(account, "client_email")
	privateKey, hasKey := stringField(account, "private_key")
	if kind != "service_account" || !hasEmail || !hasKey {
		return "", 0, vaultError("the Google credentials file is not a service account key; pass your own access token instead")
	}
	signer, err := rsaPrivateKey(privateKey)
	if err != nil {
		return "", 0, err
	}
	audience, ok := stringField(account, "token_uri")
	if !ok {
		audience = gcpTokenURI
	}
	issued := int64(math.Floor(float64(s.nowMillis()) / 1000))
	unsigned := base64URL([]byte(jsonBody(jwtHeader{Alg: "RS256", Typ: "JWT"}))) + "." +
		base64URL([]byte(jsonBody(jwtClaims{Iss: email, Scope: gcpScope, Aud: audience, Iat: issued, Exp: issued + 3600})))
	signature, err := rsa.SignPKCS1v15(rand.Reader, signer, crypto.SHA256, sigcore.SHA256([]byte(unsigned)))
	if err != nil {
		return "", 0, vaultError("the Google service account key can't sign")
	}
	assertion := unsigned + "." + base64URL(signature)
	body := "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + assertion
	got, err := s.send(ctx, outgoing{method: "POST", url: audience, headers: map[string]string{"Content-Type": "application/x-www-form-urlencoded"}, body: body, timeout: callTimeout, who: "Google sign-in"})
	if err != nil {
		return "", 0, err
	}
	answer, err := readAnswer(got, "Google sign-in")
	if err != nil {
		return "", 0, err
	}
	return gcpToken(s, answer, "Google sign-in returned no access token")
}

// rsaPrivateKey reads the RSA key of a service account file (PKCS #8, as Google writes it, or PKCS #1).
func rsaPrivateKey(text string) (*rsa.PrivateKey, error) {
	problem := vaultError("the Google service account key can't be read")
	block, _ := pem.Decode([]byte(text))
	if block == nil {
		return nil, problem
	}
	if block.Type == "RSA PRIVATE KEY" {
		key, err := x509.ParsePKCS1PrivateKey(block.Bytes)
		if err != nil {
			return nil, problem
		}
		return key, nil
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, problem
	}
	key, ok := parsed.(*rsa.PrivateKey)
	if !ok {
		return nil, problem
	}
	return key, nil
}

// gcpKMSKey is the signing key for projects/…/cryptoKeyVersions/N. It reads the key's public half now, once.
func gcpKMSKey(ctx context.Context, name string, role sigcore.KeyRole, s *seams, accessToken func(ctx context.Context) (string, error)) (sigcore.SigningKey, error) {
	base := gcpKMS + name
	// Each call asks for the token, so a token about to run out is renewed between calls
	call := func(ctx context.Context, method, url, body string) (map[string]any, error) {
		token, err := accessToken(ctx)
		if err != nil {
			return nil, err
		}
		headers := map[string]string{"Authorization": "Bearer " + token, "Content-Type": "application/json"}
		got, err := s.send(ctx, outgoing{method: method, url: url, headers: headers, body: body, timeout: callTimeout, who: "Google Cloud KMS"})
		if err != nil {
			return nil, err
		}
		return readAnswer(got, "Google Cloud KMS")
	}
	info, err := call(ctx, "GET", base+"/publicKey", "")
	if err != nil {
		return nil, err
	}
	var algorithm sigcore.KeyAlgorithm
	switch info["algorithm"] {
	case "EC_SIGN_ED25519":
		algorithm = sigcore.Ed25519
	case "EC_SIGN_P256_SHA256":
		algorithm = sigcore.P256
	}
	pemText, isText := stringField(info, "pem")
	if algorithm == "" || !isText {
		return nil, vaultError("the Google Cloud KMS key must be an asymmetric signing key: EC_SIGN_ED25519 or EC_SIGN_P256_SHA256")
	}
	key, err := sigcore.ReadSPKIPEM(pemText)
	if err != nil {
		return nil, vaultError(err.Error())
	}
	if key.Algorithm != algorithm {
		return nil, vaultError("the Google Cloud KMS key's public key doesn't match its algorithm")
	}
	return newVaultKey(sigcore.VaultGCP, role, algorithm, key.Bytes, func(ctx context.Context, message []byte) (sigcore.VaultAnswer, error) {
		var body string
		if algorithm == sigcore.Ed25519 {
			body = jsonBody(struct {
				Data string `json:"data"`
			}{base64Std(message)})
		} else {
			body = jsonBody(struct {
				Digest struct {
					SHA256 string `json:"sha256"`
				} `json:"digest"`
			}{Digest: struct {
				SHA256 string `json:"sha256"`
			}{base64Std(message)}})
		}
		answer, err := call(ctx, "POST", base+":asymmetricSign", body)
		if err != nil {
			return sigcore.VaultAnswer{}, err
		}
		return sigcore.VaultAnswer{Signature: fromBase64(answer["signature"]), DER: algorithm == sigcore.P256}, nil
	})
}

// newVaultKey is sigcore.NewVaultSigningKey with its error as a VaultError: a vault that hands out a public key
// which isn't a valid point is a vault problem.
func newVaultKey(source string, role sigcore.KeyRole, algorithm sigcore.KeyAlgorithm, publicBytes []byte, signRaw sigcore.VaultSignFunc) (sigcore.SigningKey, error) {
	key, err := sigcore.NewVaultSigningKey(source, role, algorithm, publicBytes, signRaw)
	if err != nil {
		return nil, vaultError(source + " returned a public key that can't be used")
	}
	return key, nil
}
