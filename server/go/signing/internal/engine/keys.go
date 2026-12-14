package engine

// Port of signing/src/engine.ts (KeyInput, splitKeyList, the slots) and the Go side of SPEC 13, "No key in any
// form": the two types that carry a key or a secret into a signer, KeyInput and Secret, keep it behind a pointer
// and show nothing of it when printed or serialised.

import (
	"context"
	"fmt"
	"regexp"
	"strings"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// hidden holds a secret text inside a closure. Printing a type that holds one through reflection (inside another
// struct, in an unexported field, with any fmt verb) shows a func's address and never the text.
type hidden struct {
	// get returns the text. A func, because every way Go shows a value (fmt's verbs, JSON, slog) shows a func as
	// an address, even where it would follow a pointer or can't call this type's own methods.
	get func() string
}

func newHidden(text string) *hidden { return &hidden{get: func() string { return text }} }

// value gives the text back.
func (h *hidden) value() string { return h.get() }

// KeyInput is one entry of a key option: a text (a secret key `cgsk_…`, several of them, or a key vault reference)
// or a signing key of the application's own. Make one with KeyText or OwnKey. What it shows of itself is never the
// key: a text shows as KeyInput(…), an own key by its key ID.
type KeyInput struct {
	text *hidden
	key  sigcore.SigningKey
}

// KeyText is a key option given as text: one secret key, several separated by commas, spaces, tabs or line breaks,
// or a key vault reference (gcp-kms://, aws-kms://, azure-kv://).
//
//	options.Key = []KeyInput{KeyText(os.Getenv("MY_SIGNING_KEY"))}
func KeyText(text string) KeyInput {
	return KeyInput{text: newHidden(text)}
}

// OwnKey is a key option given as a signing key of the application's own (one that signs somewhere else, for
// example). Its role decides which slot it fits.
//
//	options.TestKey = []KeyInput{OwnKey(myKey)}
func OwnKey(key sigcore.SigningKey) KeyInput {
	return KeyInput{key: key}
}

// String shows what kind of key input this is, never the key.
//
//	fmt.Sprint(KeyText("cgsk_…")) // "KeyInput(…)"
func (k KeyInput) String() string {
	if k.key != nil {
		return "KeyInput(" + k.key.PublicKey().KeyID + ")"
	}
	return "KeyInput(…)"
}

// GoString is String, for %#v.
//
//	fmt.Sprintf("%#v", input) // "KeyInput(…)"
func (k KeyInput) GoString() string { return k.String() }

// Format makes every fmt verb print String.
//
//	fmt.Sprintf("%+v", input) // "KeyInput(…)"
func (k KeyInput) Format(state fmt.State, _ rune) { _, _ = state.Write([]byte(k.String())) }

// MarshalJSON writes String as a JSON text.
//
//	json.Marshal(input) // "\"KeyInput(…)\""
func (k KeyInput) MarshalJSON() ([]byte, error) { return []byte(`"` + k.String() + `"`), nil }

// Secret is a secret text given in code, such as the request key: kept behind a pointer, never shown. The zero
// Secret is "not given".
type Secret struct {
	value *hidden
}

// NewSecret wraps a secret text. NewSecret("") is given, and empty: it turns the setting off without reading the
// environment.
//
//	options.RequestKey = NewSecret(os.Getenv("MY_REQUEST_KEY"))
func NewSecret(text string) Secret {
	return Secret{value: newHidden(text)}
}

// Given reports whether the secret was set at all.
//
//	if options.RequestKey.Given() { … }
func (s Secret) Given() bool { return s.value != nil }

// text gives the secret itself ("" when not given).
func (s Secret) text() string {
	if s.value == nil {
		return ""
	}
	return s.value.value()
}

// String shows that there is a secret, never the secret.
//
//	fmt.Sprint(NewSecret("x")) // "Secret(…)"
func (s Secret) String() string { return "Secret(…)" }

// GoString is String, for %#v.
//
//	fmt.Sprintf("%#v", secret) // "Secret(…)"
func (s Secret) GoString() string { return s.String() }

// Format makes every fmt verb print String.
//
//	fmt.Sprintf("%+v", secret) // "Secret(…)"
func (s Secret) Format(state fmt.State, _ rune) { _, _ = state.Write([]byte(s.String())) }

// MarshalJSON writes String as a JSON text.
//
//	json.Marshal(secret) // "\"Secret(…)\""
func (s Secret) MarshalJSON() ([]byte, error) { return []byte(`"` + s.String() + `"`), nil }

// keySeparators are the characters that part the keys in one text: commas, spaces, tabs and line breaks, and
// nothing else.
var keySeparators = regexp.MustCompile(`[ \t\r\n,]+`)

// SplitKeyList gives the keys in one text: several may stand in it, separated by commas, spaces, tabs or line
// breaks, in any number, and by nothing else.
//
// TypeScript: splitKeyList.
//
//	SplitKeyList("cgsk_a, cgsk_b") // ["cgsk_a", "cgsk_b"]
func SplitKeyList(value string) []string {
	out := []string{}
	for _, item := range keySeparators.Split(value, -1) {
		if item != "" {
			out = append(out, item)
		}
	}
	return out
}

// expand turns key options into one entry per key: texts are split, own keys kept.
func expand(inputs []KeyInput) []KeyInput {
	out := []KeyInput{}
	for _, input := range inputs {
		if input.key != nil {
			out = append(out, input)
			continue
		}
		if input.text == nil {
			continue
		}
		for _, item := range SplitKeyList(input.text.value()) {
			out = append(out, KeyText(item))
		}
	}
	return out
}

// textsAsInputs turns texts (from the environment or the settings file) into key inputs.
func textsAsInputs(texts []string) []KeyInput {
	out := make([]KeyInput, len(texts))
	for i, text := range texts {
		out[i] = KeyText(text)
	}
	return out
}

// The three slots, in the order they are listed.
var slotRoles = []sigcore.KeyRole{sigcore.KeyRoleLive, sigcore.KeyRoleBackup, sigcore.KeyRoleTest}

// slotName is a slot as the settings name it.
var slotName = map[sigcore.KeyRole]string{sigcore.KeyRoleLive: "key", sigcore.KeyRoleBackup: "backup_key", sigcore.KeyRoleTest: "test_key"}

// slotTakes are the roles each slot takes: the main slot takes a backup key after a revocation.
var slotTakes = map[sigcore.KeyRole][]sigcore.KeyRole{
	sigcore.KeyRoleLive:   {sigcore.KeyRoleLive, sigcore.KeyRoleBackup},
	sigcore.KeyRoleBackup: {sigcore.KeyRoleBackup},
	sigcore.KeyRoleTest:   {sigcore.KeyRoleTest},
}

func takes(slot sigcore.KeyRole, role sigcore.KeyRole) bool {
	for _, item := range slotTakes[slot] {
		if item == role {
			return true
		}
	}
	return false
}

func wrongSlot(slot sigcore.KeyRole, role sigcore.KeyRole) *ConfigError {
	names := []string{}
	for _, item := range slotTakes[slot] {
		names = append(names, string(item))
	}
	return newConfigError(CodeKeyWrongSlot, "signing."+slotName[slot]+" holds a "+string(role)+" key. It takes "+strings.Join(names, " or ")+" keys")
}

// vaultPrefix: a text that starts like a key vault reference goes to the vault loader.
var vaultPrefix = regexp.MustCompile(`^(gcp-kms|aws-kms|azure-kv)://`)

// localKey makes the key of one entry of a slot, or nil for a key vault reference (loaded later).
func localKey(input KeyInput, slot sigcore.KeyRole) (sigcore.SigningKey, error) {
	if input.key != nil {
		if role := input.key.PublicKey().Role; !takes(slot, role) {
			return nil, wrongSlot(slot, role)
		}
		return input.key, nil
	}
	text := input.text.value()
	if vaultPrefix.MatchString(text) {
		return nil, nil
	}
	secret, err := sigcore.ParseSecretKey(text)
	if err != nil {
		// The key's own text never reaches the message
		message := "not a signing key"
		if keyErr, ok := err.(*sigcore.KeyError); ok {
			message = keyErr.Message
		}
		return nil, newConfigError(CodeKeyInvalid, "signing."+slotName[slot]+": "+message)
	}
	if !takes(slot, secret.Role()) {
		return nil, wrongSlot(slot, secret.Role())
	}
	key, err := sigcore.LocalSigningKey(secret)
	if err != nil {
		return nil, newConfigError(CodeKeyInvalid, "signing."+slotName[slot]+": not a signing key")
	}
	return key, nil
}

// VaultLoader turns a key vault reference into a key that signs inside the vault (SPEC 16). The role comes from
// the slot the reference stands in. An error is reported as signing_vault_unavailable, unless it is a
// *ConfigError, which is passed on as it is.
type VaultLoader interface {
	LoadKey(ctx context.Context, reference sigcore.VaultReference, role sigcore.KeyRole) (sigcore.SigningKey, error)
}

// VaultLoaderFunc lets a plain function be a VaultLoader.
//
//	loader := VaultLoaderFunc(func(ctx context.Context, ref sigcore.VaultReference, role sigcore.KeyRole) (sigcore.SigningKey, error) { … })
type VaultLoaderFunc func(ctx context.Context, reference sigcore.VaultReference, role sigcore.KeyRole) (sigcore.SigningKey, error)

// LoadKey calls the function.
//
//	key, err := loader.LoadKey(ctx, reference, sigcore.KeyRoleLive)
func (f VaultLoaderFunc) LoadKey(ctx context.Context, reference sigcore.VaultReference, role sigcore.KeyRole) (sigcore.SigningKey, error) {
	return f(ctx, reference, role)
}

// vaultKey loads the key of a key vault reference.
func vaultKey(ctx context.Context, loader VaultLoader, text string, slot sigcore.KeyRole) (sigcore.SigningKey, error) {
	unusable := func(why string) error {
		return newConfigError(CodeVaultUnavailable, "signing."+slotName[slot]+": the key vault key can't be used: "+why)
	}
	reference, ok := sigcore.ReadVaultReference(text)
	if !ok {
		return nil, unusable("the key vault reference is not written correctly (gcp-kms://projects/…/cryptoKeys/…, aws-kms://<key ARN>, azure-kv://<vault>/keys/<name>/<version>)")
	}
	if loader == nil {
		return nil, unusable("no key vault support is set up in this signer")
	}
	key, err := loader.LoadKey(ctx, reference, slot)
	if err != nil {
		if config, ok := err.(*ConfigError); ok {
			return nil, config
		}
		return nil, unusable(err.Error())
	}
	return key, nil
}
