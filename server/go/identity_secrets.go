package clikgate

import (
	"encoding/json"
	"os"
)

// loadIdentitySecrets reads the identity secrets for CreateIdentityToken: the options, else
// CLIKGATE_IDENTITY_SECRET and CLIKGATE_IDENTITY_SECRETS (a JSON object of app ID to secret). A malformed
// CLIKGATE_IDENTITY_SECRETS is a ConfigurationError invalid_identity_secrets; its value is never repeated.
func (c *Client) loadIdentitySecrets(s *settings) error {
	if s.identitySecret != nil {
		c.identitySecret = *s.identitySecret
	} else {
		c.identitySecret = os.Getenv("CLIKGATE_IDENTITY_SECRET")
	}
	if s.identitySecrets != nil {
		c.identitySecrets = s.identitySecrets
		return nil
	}
	raw := os.Getenv("CLIKGATE_IDENTITY_SECRETS")
	if raw == "" {
		return nil
	}
	var m map[string]string
	if err := json.Unmarshal([]byte(raw), &m); err != nil || m == nil {
		return configError("invalid_identity_secrets", "CLIKGATE_IDENTITY_SECRETS must be a JSON object of app IDs to identity secrets.", "identity_secrets")
	}
	c.identitySecrets = m
	return nil
}
