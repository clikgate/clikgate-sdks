package engine

// Port of signing/src/engine.ts: SigningConfigurationError and SigningUnavailableError.

// The codes of a ConfigError (SPEC 13, "Configuration errors"), and signing_no_keys for revoke.
const (
	CodeKeyInvalid        = "signing_key_invalid"
	CodeKeyWrongSlot      = "signing_key_wrong_slot"
	CodeKeyNotListed      = "signing_key_not_listed"
	CodeRulesInvalid      = "signing_rules_invalid"
	CodeApprovalNotSetUp  = "signing_approval_not_set_up"
	CodeRequestKeyInvalid = "signing_request_key_invalid"
	CodeAllowedIPsInvalid = "signing_allowed_ips_invalid"
	CodeVaultUnavailable  = "signing_vault_unavailable"
	CodeNoKeys            = "signing_no_keys"
)

// ConfigError is a problem with how signing is set up. It is returned when the signer is made, never later (and
// by Revoke). The message never holds a key: every message goes through Redact, whatever was put into which
// setting.
//
// TypeScript: SigningConfigurationError.
//
//	_, err := NewSigner(ctx, options)
//	var problem *ConfigError
//	if errors.As(err, &problem) { fmt.Println(problem.Code) } // for example signing_key_wrong_slot
type ConfigError struct {
	// Code is one of the Code… values.
	Code string
	// Message is a sentence for a person, without any key in it.
	Message string
}

// Error gives the message.
//
//	err.Error() // "signing.key holds a test key. It takes live or backup keys"
func (e *ConfigError) Error() string { return e.Message }

// newConfigError makes a ConfigError, its message redacted.
func newConfigError(code, message string) *ConfigError {
	return &ConfigError{Code: code, Message: Redact(message)}
}

// UnavailableError says the signer couldn't make a signature: its key vault is down, or refused. It is not an
// answer to the request: nothing is sent back, and Clikgate offers the request again.
//
// TypeScript: SigningUnavailableError.
//
//	_, err := signer.Handle(ctx, value, HandleOptions{})
//	var down *UnavailableError
//	if errors.As(err, &down) { … answer 503, try again later … }
type UnavailableError struct {
	// Message says why, without any key in it.
	Message string
}

// Error gives the message.
//
//	err.Error() // "the vault is down"
func (e *UnavailableError) Error() string { return e.Message }
