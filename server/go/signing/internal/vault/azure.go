package vault

// Port of signing/src/vault/azure.ts: Azure Key Vault and Managed HSM (SPEC 16). P-256 keys only: the vault signs
// the SHA-256 of the signing input (ES256) and returns R then S. REST calls only, no client library.

import (
	"context"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

const (
	azureAPI       = "api-version=7.4"
	azureVault     = "https://vault.azure.net"
	azureHSM       = "https://managedhsm.azure.net"
	azureAuthority = "https://login.microsoftonline.com"
	azureVMToken   = "http://169.254.169.254/metadata/identity/oauth2/token"
)

// azureResource is what a token for this vault is asked for: Key Vault's or Managed HSM's.
func azureResource(reference sigcore.VaultReference) string {
	if reference.ManagedHSM {
		return azureHSM
	}
	return azureVault
}

// azureAccessToken signs in to Azure for Key Vault where the process runs, the first that applies: the managed
// identity of Functions and App Service, a workload identity token (AKS), a client secret from the environment,
// then the managed identity of a virtual machine. The token is kept until two minutes before it runs out.
func azureAccessToken(s *seams, resource string) func(ctx context.Context) (string, error) {
	cache := newTokenCache(s, 120_000, func(ctx context.Context) (string, float64, error) {
		client, hasClient := s.env("AZURE_CLIENT_ID")
		clientPart := ""
		if hasClient {
			clientPart = "&client_id=" + encodeURIComponent(client)
		}
		endpoint, hasEndpoint := s.env("IDENTITY_ENDPOINT")
		identityHeader, hasHeader := s.env("IDENTITY_HEADER")
		if hasEndpoint && hasHeader {
			address := endpoint + "?api-version=2019-08-01&resource=" + encodeURIComponent(resource) + clientPart
			return azureToken(ctx, s, outgoing{method: "GET", url: address, headers: map[string]string{"X-IDENTITY-HEADER": identityHeader}, timeout: metadataTimeout, who: "the Azure managed identity"})
		}
		tenant, hasTenant := s.env("AZURE_TENANT_ID")
		tokenFile, hasTokenFile := s.env("AZURE_FEDERATED_TOKEN_FILE")
		secret, hasSecret := s.env("AZURE_CLIENT_SECRET")
		if hasTenant && hasClient && (hasTokenFile || hasSecret) {
			pairs := [][2]string{{"grant_type", "client_credentials"}, {"client_id", client}, {"scope", resource + "/.default"}}
			if hasTokenFile {
				text, err := s.readText(tokenFile, "the Azure federated token file")
				if err != nil {
					return "", 0, err
				}
				pairs = append(pairs, [2]string{"client_assertion_type", "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"}, [2]string{"client_assertion", jsTrim(text)})
			} else {
				pairs = append(pairs, [2]string{"client_secret", secret})
			}
			authority, ok := s.env("AZURE_AUTHORITY_HOST")
			if !ok {
				authority = azureAuthority
			}
			address := authority + "/" + encodeURIComponent(tenant) + "/oauth2/v2.0/token"
			return azureToken(ctx, s, outgoing{method: "POST", url: address, headers: map[string]string{"Content-Type": "application/x-www-form-urlencoded"}, body: formOf(pairs...), timeout: callTimeout, who: "Azure sign-in"})
		}
		address := azureVMToken + "?api-version=2018-02-01&resource=" + encodeURIComponent(resource) + clientPart
		return azureToken(ctx, s, outgoing{method: "GET", url: address, headers: map[string]string{"Metadata": "true"}, timeout: metadataTimeout, who: "the Azure managed identity"})
	})
	return cache.get
}

// azureToken makes one sign-in call and reads access_token, and its expiry from expires_on (seconds since 1970)
// or else expires_in (seconds from now; one hour when neither is given).
func azureToken(ctx context.Context, s *seams, out outgoing) (string, float64, error) {
	got, err := s.send(ctx, out)
	if err != nil {
		return "", 0, err
	}
	answer, err := readAnswer(got, out.who)
	if err != nil {
		return "", 0, err
	}
	token, ok := stringField(answer, "access_token")
	if !ok {
		return "", 0, vaultError("Azure sign-in returned no access token")
	}
	on := jsNumber(field(answer, "expires_on"))
	within := jsNumber(field(answer, "expires_in"))
	if on > 0 {
		return token, on * 1000, nil
	}
	if !(within > 0) {
		within = 3600
	}
	return token, float64(s.nowMillis()) + within*1000, nil
}

// azureCoordinate reads one coordinate of a public key (base64url), padded on the left to length bytes.
func azureCoordinate(value any, length int) ([]byte, error) {
	data := fromBase64(value)
	if len(data) > length {
		return nil, vaultError("the Azure key's public key can't be read")
	}
	out := make([]byte, length)
	copy(out[length-len(data):], data)
	return out, nil
}

// azureKeyVaultKey is the signing key for one version of an Azure Key Vault (or Managed HSM) key. It reads the
// key's public half now, once.
func azureKeyVaultKey(ctx context.Context, reference sigcore.VaultReference, role sigcore.KeyRole, s *seams, accessToken func(ctx context.Context) (string, error)) (sigcore.SigningKey, error) {
	base := reference.VaultURL + "/keys/" + reference.Name + "/" + reference.Version
	call := func(ctx context.Context, method, address, body string) (map[string]any, error) {
		token, err := accessToken(ctx)
		if err != nil {
			return nil, err
		}
		headers := map[string]string{"Authorization": "Bearer " + token, "Content-Type": "application/json"}
		got, err := s.send(ctx, outgoing{method: method, url: address, headers: headers, body: body, timeout: callTimeout, who: "Azure Key Vault"})
		if err != nil {
			return nil, err
		}
		return readAnswer(got, "Azure Key Vault")
	}
	info, err := call(ctx, "GET", base+"?"+azureAPI, "")
	if err != nil {
		return nil, err
	}
	key := objectField(info, "key")
	if (key["kty"] != "EC" && key["kty"] != "EC-HSM") || key["crv"] != "P-256" {
		return nil, vaultError("the Azure Key Vault key must be an EC key on the curve P-256")
	}
	x, err := azureCoordinate(key["x"], 32)
	if err != nil {
		return nil, err
	}
	y, err := azureCoordinate(key["y"], 32)
	if err != nil {
		return nil, err
	}
	return newVaultKey(sigcore.VaultAzure, role, sigcore.P256, append(x, y...), func(ctx context.Context, digest []byte) (sigcore.VaultAnswer, error) {
		body := jsonBody(struct {
			Alg   string `json:"alg"`
			Value string `json:"value"`
		}{"ES256", base64URL(digest)})
		answer, err := call(ctx, "POST", base+"/sign?"+azureAPI, body)
		if err != nil {
			return sigcore.VaultAnswer{}, err
		}
		return sigcore.VaultAnswer{Signature: fromBase64(answer["value"])}, nil
	})
}
