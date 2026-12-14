package signing

// The options of clikgate.WithSigning (server SPEC 33.1), and the types they use. Options never show a key: their
// String, GoString, Format, MarshalJSON and LogValue name which options are set, never what they hold.

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strings"

	"github.com/clikgate/clikgate-go/internal/secret"
	"github.com/clikgate/clikgate-go/signing/internal/engine"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// Options are the signing options of the client (clikgate.WithSigning). Every field is optional: with the three
// environment variables set, nothing is needed.
//
// Keys come from one place only, the first that has any: the key options here, the settings file's "keys", the
// environment (CLIKGATE_SIGNING_KEY, CLIKGATE_SIGNING_BACKUP_KEY, CLIKGATE_SIGNING_TEST_KEY). When any key is given
// here, none of the three variables is read.
//
// Never write a key in your code: read it from your secret store. The key fields are of type Secret (make one with
// SecretText), which never shows its text, even when Options sit in an unexported field of your own config struct
// and that struct is printed or logged. Prefer the environment or a key vault reference all the same.
//
//	client, err := clikgate.New(clikgate.WithSigning(signing.Options{Rules: "./clikgate-signing.yaml"}))
//	opts := signing.Options{Key: signing.SecretText(os.Getenv("MY_SIGNING_KEY"))}
type Options struct {
	// Key is the main secret key (cgsk_live_…) or a key vault reference (gcp-kms://…, aws-kms://…,
	// azure-kv://…); several keys in one text, separated by commas, spaces, tabs or line breaks, during a key
	// change. Default: CLIKGATE_SIGNING_KEY.
	Key Secret
	// BackupKey is the backup key (cgsk_backup_…) or a key vault reference. Default: CLIKGATE_SIGNING_BACKUP_KEY.
	BackupKey Secret
	// TestKey is the test key (cgsk_test_…) or a key vault reference. Default: CLIKGATE_SIGNING_TEST_KEY.
	TestKey Secret
	// KeyList, BackupKeyList and TestKeyList are the typed forms of the three key options: a list of keys, each
	// made with KeyText or OwnKey. They are added to the text options.
	KeyList, BackupKeyList, TestKeyList []KeyInput

	// Rules is the path of your signing settings file. Default: CLIKGATE_SIGNING_RULES, else the built-in rules.
	Rules string
	// RulesSettings are the settings given in code, in the shape of the file (a nil value is a setting that wasn't
	// given). They win over Rules.
	RulesSettings map[string]any

	// Enabled set to false keeps signing off whatever keys are set. nil: on when keys are set.
	Enabled *bool
	// Approve is, in approval mode, your own answer for each request: view.Approve(storedHash),
	// view.Refuse(storedHash) with the documents_sha256 your tool kept, or a pending answer.
	Approve ApprovalCallback
	// OnDecision is called with every decision, for your own audit log. It never receives message text. A panic
	// inside it is logged and ignored.
	OnDecision func(DecisionRecord)

	// RequestKey is, for the signing route, the request key from Settings › Signing (cgrk_…). Default:
	// CLIKGATE_SIGNING_REQUEST_KEY.
	RequestKey Secret
	// AllowedIPs are, for the signing route, the only addresses it answers (203.0.113.0/24, 2001:db8::/32).
	// nil: CLIKGATE_SIGNING_ALLOWED_IPS.
	AllowedIPs []string
	// TrustedProxies is, for the signing route, how many proxies of your own stand in front (for
	// X-Forwarded-For): 0 to 9. nil: CLIKGATE_SIGNING_TRUSTED_PROXIES, else 0.
	TrustedProxies *int

	// Approver is, for the review page (ApprovalsHandler), who your own sign-in let through: the decision then
	// carries that name, and the page doesn't ask for one. nil, or "": the page asks for a name.
	Approver func(r *http.Request) string

	// Env reads an environment variable instead of os.LookupEnv (advanced, for tests).
	Env func(name string) (string, bool)
}

// Secret is a key or other secret text given in code. It shows itself as Secret(set) or Secret(not set) in every
// fmt verb, JSON and slog, and also inside your own structs, in fields that aren't exported: the text sits inside
// a function, which Go always prints as an address. The zero Secret is "not set".
type Secret = secret.Text

// SecretText makes a Secret. SecretText("") is not set.
//
//	opts := signing.Options{Key: signing.SecretText(os.Getenv("MY_SIGNING_KEY"))}
func SecretText(text string) Secret { return secret.New(text) }

// KeyInput is one key option in its typed form: a key as text (KeyText) or a signing key of your own (OwnKey).
// It never shows the key.
type KeyInput = engine.KeyInput

// SigningKey is a key that signs: a secret key in memory, a key in a key vault, or one of your own. It shows only
// its key ID.
type SigningKey = sigcore.SigningKey

// PublicKey is the public half of a signing key: its role, algorithm, key ID and text form (cgpk_…).
type PublicKey = sigcore.PublicKey

// Signature is one signature: the key ID and the signature in base64url.
type Signature = sigcore.Signature

// ApprovalCallback is your own answer for a request in approval mode: look the request up in your own approval
// tool by view.DocumentsSHA256 and answer view.Approve(storedHash), view.Refuse(storedHash), or a pending answer.
// An error keeps the request on hold.
type ApprovalCallback = engine.ApprovalCallback

// ApprovalView is the request a callback is asked about, with Approve and Refuse.
type ApprovalView = engine.ApprovalView

// ApprovalAnswer is a callback's answer.
type ApprovalAnswer = engine.ApprovalAnswer

// DecisionRecord is what the signer decided about one request, for your own audit log. It never holds message
// text.
type DecisionRecord = engine.DecisionRecord

// Status is what signing shows of itself: key IDs (never a key), where the keys came from, the mode and the rules.
type Status = engine.Status

// KeyStatus is one loaded key in a Status.
type KeyStatus = engine.KeyStatus

// KeyText is a key option as text: one key, several separated by commas, spaces, tabs or line breaks, or a key
// vault reference.
//
//	opts := signing.Options{KeyList: []signing.KeyInput{signing.KeyText(os.Getenv("OLD_KEY")), signing.KeyText(os.Getenv("NEW_KEY"))}}
func KeyText(text string) KeyInput { return engine.KeyText(text) }

// OwnKey is a key option given as a signing key of your own (one that signs somewhere else). Its role decides
// which slot it fits.
//
//	opts := signing.Options{KeyList: []signing.KeyInput{signing.OwnKey(myHSMKey)}}
func OwnKey(key SigningKey) KeyInput { return engine.OwnKey(key) }

// setNames are the names of the options that are set, in order, for what Options shows of itself.
func (o Options) setNames() []string {
	names := []string{}
	add := func(set bool, name string) {
		if set {
			names = append(names, name)
		}
	}
	add(o.Key.IsSet(), "Key")
	add(o.BackupKey.IsSet(), "BackupKey")
	add(o.TestKey.IsSet(), "TestKey")
	add(len(o.KeyList) > 0, "KeyList")
	add(len(o.BackupKeyList) > 0, "BackupKeyList")
	add(len(o.TestKeyList) > 0, "TestKeyList")
	add(o.Rules != "", "Rules")
	add(o.RulesSettings != nil, "RulesSettings")
	add(o.Enabled != nil, "Enabled")
	add(o.Approve != nil, "Approve")
	add(o.OnDecision != nil, "OnDecision")
	add(o.RequestKey.IsSet(), "RequestKey")
	add(o.AllowedIPs != nil, "AllowedIPs")
	add(o.TrustedProxies != nil, "TrustedProxies")
	add(o.Approver != nil, "Approver")
	add(o.Env != nil, "Env")
	sort.Strings(names)
	return names
}

// String names the options that are set, never what they hold (a key, the request key).
//
//	fmt.Println(opts) // signing.Options{set: Key, Rules}
func (o Options) String() string {
	return "signing.Options{set: " + strings.Join(o.setNames(), ", ") + "}"
}

// GoString is String, for %#v.
//
//	fmt.Sprintf("%#v", opts) // signing.Options{set: Key, Rules}
func (o Options) GoString() string { return o.String() }

// Format makes every fmt verb print String.
//
//	fmt.Sprintf("%+v", opts) // signing.Options{set: Key, Rules}
func (o Options) Format(state fmt.State, _ rune) { _, _ = state.Write([]byte(o.String())) }

// MarshalJSON writes the names of the options that are set, never what they hold.
//
//	json.Marshal(opts) // {"set":["Key","Rules"]}
func (o Options) MarshalJSON() ([]byte, error) {
	return json.Marshal(map[string][]string{"set": o.setNames()})
}

// LogValue is what log/slog shows: the names of the options that are set.
//
//	slog.Info("signing", "options", opts) // options="signing.Options{set: Key}"
func (o Options) LogValue() slog.Value { return slog.StringValue(o.String()) }
