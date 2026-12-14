package clikgate

import (
	"os"
	"strings"
)

// The environment variables of the identity secrets (SPEC 26).
const (
	// IdentitySecretEnv holds the single identity secret.
	IdentitySecretEnv = "CLIKGATE_IDENTITY_SECRET"
	// IdentitySecretsEnv holds several apps' identity secrets as a JSON object {"app_…": "cgis_…"}.
	IdentitySecretsEnv = "CLIKGATE_IDENTITY_SECRETS"
)

// loadIdentitySecrets keeps the identity secrets given as options. The environment variables are read only when a
// token is made (as in the Node and Python SDKs), so a malformed CLIKGATE_IDENTITY_SECRETS fails
// CreateIdentityToken, never New: the rest of the client keeps working.
func (c *Client) loadIdentitySecrets(s *settings) error {
	source := secretSource{byApp: s.identitySecrets} // byApp is nil when the option wasn't given
	if s.identitySecret != nil {
		source.single = *s.identitySecret
	}
	c.identity = func() secretSource { return source }
	return nil
}

// identitySecretsFromEnv reads CLIKGATE_IDENTITY_SECRETS: nil when it is unset or blank. A value that isn't a JSON
// object of non-empty strings is a ConfigurationError invalid_identity_secrets; the value is never repeated.
func identitySecretsFromEnv() (map[string]string, error) {
	raw := os.Getenv(IdentitySecretsEnv)
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	bad := configError("invalid_identity_secrets", IdentitySecretsEnv+` must be a JSON object of app IDs to identity secrets, e.g. {"app_…": "cgis_…"}.`, IdentitySecretsEnv)
	var parsed map[string]any
	if err := decodeJSON([]byte(raw), &parsed); err != nil || parsed == nil {
		return nil, bad
	}
	out := make(map[string]string, len(parsed))
	for app, v := range parsed {
		s, ok := v.(string)
		if !ok || s == "" {
			return nil, bad
		}
		out[app] = s
	}
	return out, nil
}
