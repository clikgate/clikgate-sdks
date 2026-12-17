package engine

// Port of signing/src/verify.ts: what an app does with a signed message (SPEC 6, "Checking a message in the app"),
// written out as a reference. The mobile SDKs' own implementations, Clikgate's delivery and the vectors are all
// held to this. Nothing here signs. The values a phone fills in (acceptPlaceholderValue, valueLetterBase) are in
// textrules/values.go.
//
// Manifest entries and notices are taken as JSON values (map[string]any and so on, from sigcore.ParseJSON or
// encoding/json), because an app checks whatever it was sent: a field of the wrong kind is a failure, never a crash.

import (
	"encoding/json"
	"math"
	"strconv"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
	"github.com/clikgate/clikgate-go/signing/internal/textrules"
)

// MaxSignatures is the most signatures of a message or a notice that are looked at.
const MaxSignatures = 8

// MaxTrustedKeys is the most keys an app trusts.
const MaxTrustedKeys = 8

// The reasons a message isn't shown. All of them are reported as `signature_invalid`; the detail is for the debug
// log.
const (
	FailureMalformed    = "malformed"
	FailureUnknownKey   = "unknown_key"
	FailureKeyRevoked   = "key_revoked"
	FailureWrongMode    = "wrong_mode"
	FailureBadSignature = "bad_signature"
	FailureWrongApp     = "wrong_app"
	FailureWrongDevice  = "wrong_device"
	FailureExpired      = "expired"
	FailureOlderVersion = "older_version"
)

// AppTrust is what the app is and what it trusts: known for certain, none of it from Clikgate.
type AppTrust struct {
	// Keys are the cgpk_… keys built into the app (see TrustedKeys).
	Keys []sigcore.PublicKey
	// Mode comes from the SDK key the app was built with.
	Mode sigcore.Mode
	// Platform is "android" or "ios".
	Platform string
	// Identifier is the package name or bundle ID the operating system reports.
	Identifier string
}

// AppState is what the app remembers between runs. Both are kept for good.
type AppState struct {
	// Revoked are key IDs revoked by a notice. Never cleared.
	Revoked map[string]bool
	// Versions holds the highest version seen of each message.
	Versions map[string]int64
}

// NewAppState gives an empty state.
//
// TypeScript: newAppState.
//
//	state := NewAppState()
func NewAppState() *AppState {
	return &AppState{Revoked: map[string]bool{}, Versions: map[string]int64{}}
}

// TrustedKeys reads the keys given at setup. A text that isn't a public key is left out; of two texts for the same
// key ID the first counts, with its role; at most eight are kept.
//
// TypeScript: trustedKeys.
//
//	keys := TrustedKeys([]string{"cgpk_live_…", "cgpk_backup_…"})
func TrustedKeys(texts []string) []sigcore.PublicKey {
	out := []sigcore.PublicKey{}
	for _, text := range texts {
		key, err := sigcore.ParsePublicKey(text)
		if err != nil {
			// Not a key: ignored (a real SDK notes it in its debug log)
			continue
		}
		if findKey(out, key.KeyID) == nil && len(out) < MaxTrustedKeys {
			out = append(out, key)
		}
	}
	return out
}

func findKey(keys []sigcore.PublicKey, keyID string) *sigcore.PublicKey {
	for i := range keys {
		if keys[i].KeyID == keyID {
			return &keys[i]
		}
	}
	return nil
}

func fitsMode(key *sigcore.PublicKey, mode sigcore.Mode) bool {
	if mode == sigcore.ModeLive {
		return key.Role == sigcore.KeyRoleLive || key.Role == sigcore.KeyRoleBackup
	}
	return key.Role == sigcore.KeyRoleTest
}

// signatureParts reads one entry of a list of signatures: its kid, and the signature when sig is a text.
func signatureParts(value any) (kid string, signature sigcore.Signature, ok bool) {
	object, _ := value.(map[string]any)
	kid, _ = object["kid"].(string)
	sig, isText := object["sig"].(string)
	return kid, sigcore.Signature{KID: kid, Sig: sig}, isText
}

// firstSignatures gives at most the first MaxSignatures entries of a list.
func firstSignatures(list []any) []any {
	if len(list) > MaxSignatures {
		return list[:MaxSignatures]
	}
	return list
}

// AcceptRevocation takes in one revocation notice ({"signed", "signatures"}). It counts only when a backup key the
// app trusts signed it and it names a live key the app trusts; then that key is revoked for good. It returns the
// revoked key ID, or "" when the notice has no effect (and it is then simply ignored).
//
// TypeScript: acceptRevocation (null there is "" here).
//
//	revoked := AcceptRevocation(notice, trust, state)
func AcceptRevocation(notice any, trust AppTrust, state *AppState) string {
	object, _ := notice.(map[string]any)
	signed, isText := object["signed"].(string)
	signatures, isList := object["signatures"].([]any)
	if !isText || !isList {
		return ""
	}
	bytes := []byte(signed)
	if len(bytes) > sigcore.MaxCanonicalBytes {
		return ""
	}
	signer := false
	for _, item := range firstSignatures(signatures) {
		kid, signature, ok := signatureParts(item)
		key := findKey(trust.Keys, kid)
		if key != nil && key.Role == sigcore.KeyRoleBackup && ok && sigcore.VerifyDocument(*key, sigcore.PurposeRevocation, bytes, signature) {
			signer = true
			break
		}
	}
	if !signer {
		return ""
	}
	read, problem := sigcore.ReadRevocationNotice(signed)
	if problem != nil {
		return ""
	}
	target := findKey(trust.Keys, read.RevokedKID)
	if target == nil || target.Role != sigcore.KeyRoleLive {
		return ""
	}
	state.Revoked[target.KeyID] = true
	return target.KeyID
}

// VerifyOptions are what a phone knows besides its trust and its state.
type VerifyOptions struct {
	// Paired: the message was asked for by a paired test phone ("Show now"). Test mode only.
	Paired bool
	// PreviewID is this phone's own preview ID, when it is paired as a preview phone; "" when it isn't. A preview
	// is shown only on the phone it names.
	PreviewID string
}

// VerificationResult is the outcome of checking one message: the document and the key that verified it, or the
// failure.
type VerificationResult struct {
	OK       bool
	Document *sigcore.MessageDocument
	KeyID    string
	// Failure is one of the Failure… values when OK is false.
	Failure string
}

func failed(failure string) VerificationResult {
	return VerificationResult{Failure: failure}
}

// jsonWhole reads a whole number from a JSON value as encoding/json or sigcore.ParseJSON gives it.
func jsonWhole(value any) (int64, bool) {
	switch v := value.(type) {
	case float64:
		if v != math.Trunc(v) || math.IsInf(v, 0) || math.Abs(v) > sigcore.MaxCanonicalInteger {
			return 0, false
		}
		return int64(v), true
	case json.Number:
		number, err := strconv.ParseInt(string(v), 10, 64)
		if err != nil {
			parsed, err := strconv.ParseFloat(string(v), 64)
			if err != nil {
				return 0, false
			}
			return jsonWhole(parsed)
		}
		return number, true
	case int64:
		return v, true
	case int:
		return int64(v), true
	}
	return 0, false
}

// VerifyMessage checks one message of a manifest ({"id", "version", "variant", "signed", "signatures"}), in the
// order every app follows (SPEC 6.3):
//  1. the bytes of `signed` (at most 1 MiB);
//  2. the first of up to eight signatures made by a trusted key that isn't revoked and fits the app's mode;
//  3. the document's shape; its mode; its apps; its ID, version and variant against the entry;
//  4. a preview only on the phone it names, and never at or after its end; the end of its window; and that it
//     isn't older than a version already seen.
//
// On success the version is remembered (previews aren't). It never panics.
//
// TypeScript: verifyMessage.
//
//	result := VerifyMessage(entry, trust, state, now, VerifyOptions{})
//	if !result.OK { log("signature_invalid", result.Failure) }
func VerifyMessage(entry any, trust AppTrust, state *AppState, nowSeconds int64, options VerifyOptions) VerificationResult {
	object, _ := entry.(map[string]any)
	signed, isText := object["signed"].(string)
	signatures, isList := object["signatures"].([]any)
	if !isText || !isList {
		return failed(FailureMalformed)
	}
	bytes := []byte(signed)
	if len(bytes) > sigcore.MaxCanonicalBytes {
		return failed(FailureMalformed)
	}

	keyID := ""
	sawKnown, sawRevoked, sawOtherMode := false, false, false
	for _, item := range firstSignatures(signatures) {
		kid, signature, ok := signatureParts(item)
		key := findKey(trust.Keys, kid)
		if key == nil {
			continue
		}
		sawKnown = true
		if state.Revoked[key.KeyID] {
			sawRevoked = true
			continue
		}
		if !fitsMode(key, trust.Mode) {
			sawOtherMode = true
			continue
		}
		if ok && sigcore.VerifyDocument(*key, sigcore.PurposeInAppMessage, bytes, signature) {
			keyID = key.KeyID
			break
		}
	}
	if keyID == "" {
		if !sawKnown {
			return failed(FailureUnknownKey)
		}
		// A signature that was tried and failed outranks the reasons for not trying the others
		for _, item := range firstSignatures(signatures) {
			kid, _, _ := signatureParts(item)
			key := findKey(trust.Keys, kid)
			if key != nil && !state.Revoked[key.KeyID] && fitsMode(key, trust.Mode) {
				return failed(FailureBadSignature)
			}
		}
		switch {
		case sawRevoked:
			return failed(FailureKeyRevoked)
		case sawOtherMode:
			return failed(FailureWrongMode)
		}
		return failed(FailureBadSignature)
	}

	document, problem := sigcore.ReadMessageDocument(signed, sigcore.DocumentSigned)
	if problem != nil {
		return failed(FailureMalformed)
	}
	if document.Mode != trust.Mode {
		return failed(FailureWrongMode)
	}
	if !document.AllApps {
		found := false
		for _, app := range document.Apps {
			if app.Platform == trust.Platform && app.Identifier == trust.Identifier {
				found = true
			}
		}
		if !found {
			return failed(FailureWrongApp)
		}
	}
	id, _ := object["id"].(string)
	version, versionOK := jsonWhole(object["version"])
	if _, isID := object["id"].(string); !isID || document.MessageID != id || !versionOK || document.Version != version || !sameVariant(document.Variant, object["variant"]) {
		return failed(FailureMalformed)
	}
	// A preview is for one phone: the one whose preview ID it names
	if document.PreviewDevice != nil && (options.PreviewID == "" || options.PreviewID != *document.PreviewDevice) {
		return failed(FailureWrongDevice)
	}
	// A paired test phone may be shown a Test message outside its window ("Show now"); a preview, and anything in a
	// Live app, never
	outsideWindowAllowed := trust.Mode == sigcore.ModeTest && options.Paired && document.PreviewDevice == nil
	if !outsideWindowAllowed && document.NotAfter != nil && nowSeconds >= *document.NotAfter {
		return failed(FailureExpired)
	}
	if document.PreviewDevice == nil {
		if seen, ok := state.Versions[document.MessageID]; ok && document.Version < seen {
			return failed(FailureOlderVersion)
		}
		state.Versions[document.MessageID] = document.Version
	}
	return VerificationResult{OK: true, Document: document, KeyID: keyID}
}

// sameVariant compares a document's variant with an entry's (a missing variant is null).
func sameVariant(variant *string, given any) bool {
	if given == nil {
		return variant == nil
	}
	text, ok := given.(string)
	return ok && variant != nil && *variant == text
}

// VerifyManifest checks one manifest ({"revocations"?, "messages"}): the revocations first, then every message.
// The results are in the order of the messages.
//
// TypeScript: verifyManifest.
//
//	results := VerifyManifest(manifest, trust, state, now, VerifyOptions{})
func VerifyManifest(manifest map[string]any, trust AppTrust, state *AppState, nowSeconds int64, options VerifyOptions) []VerificationResult {
	notices, _ := manifest["revocations"].([]any)
	for _, notice := range notices {
		AcceptRevocation(notice, trust, state)
	}
	messages, _ := manifest["messages"].([]any)
	out := make([]VerificationResult, len(messages))
	for i, entry := range messages {
		out[i] = VerifyMessage(entry, trust, state, nowSeconds, options)
	}
	return out
}

// OPENING A DEEP LINK

// DeepLinkTarget is what a phone opens for a deep link: a page of the app (Kind "page", handed to the app's own
// path handler as Path), or a link on the app's own scheme (Kind "app_link", opened inside this app only).
type DeepLinkTarget struct {
	Kind    string `json:"kind"`
	Path    string `json:"path,omitempty"`
	Address string `json:"address,omitempty"`
}

// OpenDeepLink gives what a phone opens for the `path` of a deep_link action or of its fallback (SPEC 6.6); false
// when it opens nothing and goes on to the fallback. appSchemes are the link schemes this app itself registered.
// An app link in its web form (`https://host/page`) is opened as the page it names: the host is compared with
// nothing, nothing is asked of it, no link is resolved and no browser is opened.
//
// TypeScript: deepLinkTarget.
//
//	target, ok := OpenDeepLink("/wallet/fund", []string{"payease"}) // {page /wallet/fund}, true
func OpenDeepLink(path any, appSchemes []string) (DeepLinkTarget, bool) {
	text, ok := path.(string)
	if !ok {
		return DeepLinkTarget{}, false
	}
	if len(text) > 0 && text[0] == '/' {
		if !textrules.ReadAppPath(text).OK {
			return DeepLinkTarget{}, false
		}
		return DeepLinkTarget{Kind: "page", Path: text}, true
	}
	if len(text) >= 8 && text[:8] == "https://" {
		link := textrules.ReadHTTPSAppLink(text)
		if !link.OK {
			return DeepLinkTarget{}, false
		}
		return DeepLinkTarget{Kind: "page", Path: link.Value.Path}, true
	}
	scheme, ok := textrules.SchemeOf(text)
	if !ok || contains(textrules.UnsafeSchemes, scheme) || !contains(appSchemes, scheme) || !textrules.ReadAppLink(text).OK {
		return DeepLinkTarget{}, false
	}
	return DeepLinkTarget{Kind: "app_link", Address: text}, true
}

// MayShowNow reports whether an app may show a verified message at this moment: not before its start, by the
// app's own clock. A paired test phone may be shown a Test message outside its window; a preview follows its
// window like any other.
//
// TypeScript: mayShowNow.
//
//	if MayShowNow(result.Document, trust, now, options) { show(result.Document) }
func MayShowNow(document *sigcore.MessageDocument, trust AppTrust, nowSeconds int64, options VerifyOptions) bool {
	if trust.Mode == sigcore.ModeTest && options.Paired && document.PreviewDevice == nil {
		return true
	}
	return document.NotBefore == nil || nowSeconds >= *document.NotBefore
}
