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

	"github.com/clikgate/clikgate-go/internal/textrules"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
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

// HeldSettings are signed settings as they arrived: the canonical text and up to eight signatures.
type HeldSettings struct {
	Signed     string `json:"signed"`
	Signatures []any  `json:"signatures"`
}

// AppState is what the app remembers between runs. All of it is kept for good.
type AppState struct {
	// Revoked are key IDs revoked by a notice. Never cleared.
	Revoked map[string]bool
	// Versions holds the lowest version of each message the app still accepts: the highest one it has seen, or one
	// above the version a withdrawal covers. The version of the signed settings is kept here too, under
	// SettingsName.
	Versions map[string]int64
	// Settings are the last signed settings that passed every check, as they arrived, or nil. Replaced only by
	// newer ones.
	Settings *HeldSettings
}

// SettingsName is the name the version of the signed settings is remembered under. No message ID can be this.
const SettingsName = "~settings"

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

// signerOf finds the key that signed a notice ({"signed", "signatures"}) for a purpose: the first of up to eight
// signatures made by a trusted key that isn't revoked and fits the app's mode. The same search as for a message.
// It gives the signed text and the key ID, or the failure.
func signerOf(notice any, purpose sigcore.SignaturePurpose, trust AppTrust, state *AppState) (signed string, signatures []any, keyID string, failure string) {
	object, _ := notice.(map[string]any)
	signed, isText := object["signed"].(string)
	signatures, isList := object["signatures"].([]any)
	if !isText || !isList {
		return "", nil, "", FailureMalformed
	}
	bytes := []byte(signed)
	if len(bytes) > sigcore.MaxCanonicalBytes {
		return "", nil, "", FailureMalformed
	}
	signatures = firstSignatures(signatures)
	sawKnown, sawRevoked, sawOtherMode, tried := false, false, false, false
	for _, item := range signatures {
		kid, signature, ok := signatureParts(item)
		key := findKey(trust.Keys, kid)
		if key == nil {
			continue
		}
		sawKnown = true
		switch {
		case state.Revoked[key.KeyID]:
			sawRevoked = true
		case !fitsMode(key, trust.Mode):
			sawOtherMode = true
		case ok && sigcore.VerifyDocument(*key, purpose, bytes, signature):
			return signed, signatures, key.KeyID, ""
		default:
			tried = true
		}
	}
	switch {
	case !sawKnown:
		return "", nil, "", FailureUnknownKey
	// A signature that was tried and failed outranks the reasons for not trying the others
	case tried:
		return "", nil, "", FailureBadSignature
	case sawRevoked:
		return "", nil, "", FailureKeyRevoked
	case sawOtherMode:
		return "", nil, "", FailureWrongMode
	}
	return "", nil, "", FailureBadSignature
}

// Withdrawn is what a withdrawal notice took away.
type Withdrawn struct {
	MessageID      string `json:"message_id"`
	ThroughVersion int64  `json:"through_version"`
}

// AcceptWithdrawal takes in one withdrawal notice ({"signed", "signatures"}). It counts only when a key the app
// trusts for its mode signed it, for the purpose `withdrawal`, and the notice is for the app's mode. From then on
// no version of that message up to ThroughVersion is shown: the app remembers the next version as the lowest it
// accepts, for good. A later version, signed after the notice, is shown as usual. It returns what was withdrawn,
// or nil when the notice has no effect (and it is then simply ignored). Previews are not affected.
//
// TypeScript: acceptWithdrawal.
//
//	withdrawn := AcceptWithdrawal(notice, trust, state)
func AcceptWithdrawal(notice any, trust AppTrust, state *AppState) *Withdrawn {
	signed, _, _, failure := signerOf(notice, sigcore.PurposeWithdrawal, trust, state)
	if failure != "" {
		return nil
	}
	read, problem := sigcore.ReadWithdrawalNotice(signed)
	if problem != nil || read.Mode != trust.Mode {
		return nil
	}
	if seen, ok := state.Versions[read.MessageID]; !ok || seen <= read.ThroughVersion {
		state.Versions[read.MessageID] = read.ThroughVersion + 1
	}
	return &Withdrawn{MessageID: read.MessageID, ThroughVersion: read.ThroughVersion}
}

// SettingsResult is the outcome of checking signed settings: the document and the key that verified it, or the
// failure.
type SettingsResult struct {
	OK       bool
	Document *sigcore.SettingsDocument
	KeyID    string
	// Failure is one of the Failure… values when OK is false.
	Failure string
}

// checkSettings checks signed settings without remembering anything: signature, shape, mode, end and version.
func checkSettings(notice any, trust AppTrust, state *AppState, nowSeconds int64) (SettingsResult, *HeldSettings) {
	signed, signatures, keyID, failure := signerOf(notice, sigcore.PurposeInAppSettings, trust, state)
	if failure != "" {
		return SettingsResult{Failure: failure}, nil
	}
	document, problem := sigcore.ReadSettingsDocument(signed)
	if problem != nil {
		return SettingsResult{Failure: FailureMalformed}, nil
	}
	if document.Mode != trust.Mode {
		return SettingsResult{Failure: FailureWrongMode}, nil
	}
	if nowSeconds >= document.NotAfter {
		return SettingsResult{Failure: FailureExpired}, nil
	}
	if seen, ok := state.Versions[SettingsName]; ok && document.Version < seen {
		return SettingsResult{Failure: FailureOlderVersion}, nil
	}
	return SettingsResult{OK: true, Document: document, KeyID: keyID}, &HeldSettings{Signed: signed, Signatures: signatures}
}

// AcceptSettings takes in the signed settings of a manifest ({"signed", "signatures"}). When they pass every check
// the app remembers their version and keeps them, in place of the ones it held. When they don't, nothing changes:
// what the app held stays. It never panics.
//
// TypeScript: acceptSettings.
//
//	result := AcceptSettings(manifest["signed_settings"], trust, state, now)
func AcceptSettings(notice any, trust AppTrust, state *AppState, nowSeconds int64) SettingsResult {
	result, held := checkSettings(notice, trust, state, nowSeconds)
	if result.OK {
		state.Versions[SettingsName] = result.Document.Version
		state.Settings = held
	}
	return result
}

// UnsignedSettings are the settings a manifest carries without a signature, as far as the signed ones can replace
// them.
type UnsignedSettings struct {
	// Limits is nil when the manifest gives none.
	Limits       *sigcore.DeliveryLimits
	QuietScreens []string
	QuietWords   []string
	// WebDomains is nil when the manifest gives no list.
	WebDomains []string
}

// The three sources of the settings in force.
const (
	// SourceSigned: the signed settings the app holds.
	SourceSigned = "signed"
	// SourceFloor: the app has held signed settings before and holds no valid ones now.
	SourceFloor = "floor"
	// SourceUnsigned: the app has never held signed settings.
	SourceUnsigned = "unsigned"
)

// SettingsInForce are the settings an app works with.
type SettingsInForce struct {
	// Source is one of the Source… values.
	Source string                 `json:"source"`
	Limits sigcore.DeliveryLimits `json:"limits"`
	// QuietDefaults says whether the built-in quiet words apply. Only signed settings can turn them off.
	QuietDefaults bool     `json:"quiet_defaults"`
	QuietScreens  []string `json:"quiet_screens"`
	// QuietWords are words on top of the built-in ones.
	QuietWords []string `json:"quiet_words"`
	// WebDomains is nil when no list narrows the web domains; an empty list, which allows none, is not nil.
	WebDomains []string `json:"web_domains"`
}

// FloorLimits are the limits of an app that holds no settings it can trust.
var FloorLimits = sigcore.DeliveryLimits{PerDay: 1, PerWeek: 3, OverlaysPerSession: 1}

func capped(value, most int64) int64 {
	if value < 1 {
		return 1
	}
	if value > most {
		return most
	}
	return value
}

// copyList copies a list that is never nil.
func copyList(list []string) []string {
	return append([]string{}, list...)
}

// copyOptional copies a list that may be nil, and keeps nil as nil.
func copyOptional(list []string) []string {
	if list == nil {
		return nil
	}
	return copyList(list)
}

// CurrentSettings gives the settings in force after a manifest was taken in (SPEC, "The settings in force"):
//  1. signed settings the app holds that still pass every check: used whole, and nothing unsigned is;
//  2. otherwise, when the app has held signed settings before: the built-in quiet words, the lowest limits, and
//     the unsigned web domains only where they narrow the last signed ones;
//  3. otherwise the unsigned settings, with the built-in quiet words always on and the limits capped.
//
// TypeScript: settingsInForce.
//
//	inForce := CurrentSettings(unsigned, trust, state, now)
func CurrentSettings(unsigned UnsignedSettings, trust AppTrust, state *AppState, nowSeconds int64) SettingsInForce {
	var held *sigcore.SettingsDocument
	if state.Settings != nil {
		if read, problem := sigcore.ReadSettingsDocument(state.Settings.Signed); problem == nil {
			held = read
		}
		notice := map[string]any{"signed": state.Settings.Signed, "signatures": state.Settings.Signatures}
		if result, _ := checkSettings(notice, trust, state, nowSeconds); result.OK && held != nil {
			s := held.Settings
			return SettingsInForce{Source: SourceSigned, Limits: s.Limits, QuietDefaults: s.QuietDefaults, QuietScreens: copyList(s.QuietScreens), QuietWords: copyList(s.QuietWords), WebDomains: copyOptional(s.WebDomains)}
		}
	}
	if _, seen := state.Versions[SettingsName]; seen {
		// The last signed list still narrows, though its other settings ended with it
		var last []string
		if held != nil {
			last = held.Settings.WebDomains
		}
		domains := copyOptional(unsigned.WebDomains)
		switch {
		case last == nil:
		case unsigned.WebDomains == nil:
			domains = copyList(last)
		default:
			domains = []string{}
			for _, host := range unsigned.WebDomains {
				for _, allowed := range last {
					if host == allowed {
						domains = append(domains, host)
						break
					}
				}
			}
		}
		return SettingsInForce{Source: SourceFloor, Limits: FloorLimits, QuietDefaults: true, QuietScreens: copyList(unsigned.QuietScreens), QuietWords: copyList(unsigned.QuietWords), WebDomains: domains}
	}
	limits := FloorLimits
	if unsigned.Limits != nil {
		limits = sigcore.DeliveryLimits{
			PerDay:             capped(unsigned.Limits.PerDay, sigcore.MaxPerDay),
			PerWeek:            capped(unsigned.Limits.PerWeek, sigcore.MaxPerWeek),
			OverlaysPerSession: capped(unsigned.Limits.OverlaysPerSession, sigcore.MaxOverlaysPerSession),
		}
	}
	return SettingsInForce{Source: SourceUnsigned, Limits: limits, QuietDefaults: true, QuietScreens: copyList(unsigned.QuietScreens), QuietWords: copyList(unsigned.QuietWords), WebDomains: copyOptional(unsigned.WebDomains)}
}

// MessageLimit gives the limit that counts for a message: a limit a message carries for itself (nil when it carries
// none) only ever narrows the organisation's, so the lower of the two counts.
//
// TypeScript: messageLimit.
//
//	limit := MessageLimit(own, inForce.Limits.PerDay)
func MessageLimit(own *int64, organisation int64) int64 {
	if own == nil || *own < 1 || *own > organisation {
		return organisation
	}
	return *own
}

// sameVariant compares a document's variant with an entry's (a missing variant is null).
func sameVariant(variant *string, given any) bool {
	if given == nil {
		return variant == nil
	}
	text, ok := given.(string)
	return ok && variant != nil && *variant == text
}

// VerifyManifest checks one manifest ({"revocations"?, "withdrawals"?, "signed_settings"?, "messages"}): the
// revocations first, then the withdrawals, then the signed settings, then every message. The results are in the
// order of the messages.
//
// TypeScript: verifyManifest.
//
//	results := VerifyManifest(manifest, trust, state, now, VerifyOptions{})
func VerifyManifest(manifest map[string]any, trust AppTrust, state *AppState, nowSeconds int64, options VerifyOptions) []VerificationResult {
	notices, _ := manifest["revocations"].([]any)
	for _, notice := range notices {
		AcceptRevocation(notice, trust, state)
	}
	withdrawals, _ := manifest["withdrawals"].([]any)
	for _, notice := range withdrawals {
		AcceptWithdrawal(notice, trust, state)
	}
	if manifest["signed_settings"] != nil {
		AcceptSettings(manifest["signed_settings"], trust, state, nowSeconds)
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
