package sigcore

// Port of signing/src/document.ts: the documents that get signed (SPEC 4 "The message document", 5 "Revocation",
// 7.4 "Setup check"), their exact shape, read from canonical text. The same reader serves the signer (before any
// rule runs) and the reference check of what a phone does.

import (
	"errors"
	"regexp"
	"strconv"
	"strings"

	"github.com/clikgate/clikgate-go/internal/textrules"
)

// Mode is live or test.
type Mode string

// The two modes.
const (
	ModeLive Mode = "live"
	ModeTest Mode = "test"
)

// AppRef is one app a message document is for.
type AppRef struct {
	// ID is the app's ID in Clikgate.
	ID string
	// Platform is "android" or "ios".
	Platform string
	// Identifier is the Android package name or the iOS bundle ID: what the operating system calls the app.
	Identifier string
}

// MessageDocument is a message as it is signed (SPEC 4): who it is for, which version it is, when it may show, and
// the whole message. The fields are read out of Object, which holds the whole document as ParseCanonical read it.
type MessageDocument struct {
	// Org is the organisation's ID.
	Org string
	// Mode is live or test.
	Mode Mode
	// AllApps is true when the document says "apps": "all"; Apps is then nil.
	AllApps bool
	// Apps is the list of 1 to 50 apps, when AllApps is false.
	Apps []AppRef
	// MessageID is the message's ID.
	MessageID string
	// Version is the published version, from 1.
	Version int64
	// Variant is the A/B variant, or nil.
	Variant *string
	// PreviewDevice is nil for a published message. For a preview of a draft on one paired phone it is that phone's
	// preview ID: only that phone shows it, in Test and in Live. A preview has no start and, once signed, an end.
	PreviewDevice *string
	// NotBefore is when the message starts (Unix seconds), or nil.
	NotBefore *int64
	// NotAfter is when the message ends (Unix seconds), or nil for no end. At and after it the message is never shown.
	NotAfter *int64
	// Message is the message itself: everything the app draws and does. It holds an integer schema_version.
	Message map[string]any
	// Object is the whole document as it was read.
	Object map[string]any
}

// RevocationNotice is a revocation notice (SPEC 5).
type RevocationNotice struct {
	// Org is the organisation's ID.
	Org string
	// RevokedKID is the key ID of the key that is revoked.
	RevokedKID string
	// IssuedAt is when the notice was made (Unix seconds).
	IssuedAt int64
}

// SetupCheckDocument is the document of a "Check my setup" request (SPEC 7.4).
type SetupCheckDocument struct {
	Org   string
	Mode  Mode
	Nonce string
}

// DeliveryLimits are the three limits of the delivery settings.
type DeliveryLimits struct {
	// PerDay is the most messages a person sees in a day.
	PerDay int64 `json:"per_day"`
	// PerWeek is the most messages a person sees in a week.
	PerWeek int64 `json:"per_week"`
	// OverlaysPerSession is the most pop-ups in one session.
	OverlaysPerSession int64 `json:"overlays_per_session"`
}

// DeliverySettings are the settings a settings document holds.
type DeliverySettings struct {
	Limits DeliveryLimits
	// QuietDefaults says whether the built-in quiet words apply.
	QuietDefaults bool
	// QuietScreens are screens no message shows on, on top of the built-in ones. Never nil.
	QuietScreens []string
	// QuietWords are words that make a screen quiet, on top of the built-in ones. Never nil.
	QuietWords []string
	// WebDomains are the hosts a message's web pages may be on. Nil when the document says null (no list of its
	// own); an empty list, which allows none, is not nil.
	WebDomains []string
}

// SettingsDocument is the organisation's delivery settings as they are signed, for one mode and every app.
type SettingsDocument struct {
	// Org is the organisation's ID.
	Org string
	// Mode is live or test.
	Mode Mode
	// Version rises with every change, from 1.
	Version int64
	// NotAfter is when the settings end (Unix seconds). At and after it they are no longer in force.
	NotAfter int64
	Settings DeliverySettings
}

// WithdrawalNotice takes a message away: no version of it up to ThroughVersion is shown again.
type WithdrawalNotice struct {
	// Org is the organisation's ID.
	Org string
	// Mode is live or test.
	Mode Mode
	// MessageID is the message that is withdrawn.
	MessageID string
	// ThroughVersion is the last version the notice covers.
	ThroughVersion int64
	// IssuedAt is when the notice was made (Unix seconds).
	IssuedAt int64
}

// The codes of DocumentProblem (refusal codes of SPEC 7.3).
const (
	ProblemNotCanonical        = "not_canonical"
	ProblemUnsupportedDocument = "unsupported_document"
	ProblemInvalidDocument     = "invalid_document"
)

// DocumentProblem says why a document can't be read.
type DocumentProblem struct {
	// Code is not_canonical, unsupported_document or invalid_document.
	Code string
	// Path is a JSON pointer to the part that is wrong ("" is the whole document), or nil when there is none
	// (for not_canonical).
	Path *string
	// Detail is, for not_canonical, the canonical reader's own code; "" otherwise.
	Detail string
}

// MaxApps is the most apps a message document may name.
const MaxApps = 50

// MaxTime is the largest time in a document, 9999-12-31T23:59:59Z, in Unix seconds.
const MaxTime = 253_402_300_799

// MaxVersion is the largest version and schema_version.
const MaxVersion = 2_147_483_647

// MaxSignedVersion is the largest version of signed settings and the largest version a withdrawal covers: one below
// MaxVersion, because a phone remembers the next one up.
const MaxSignedVersion = MaxVersion - 1

// The most the delivery settings may allow, and the most they may list.
const (
	MaxPerDay             = 50
	MaxPerWeek            = 200
	MaxOverlaysPerSession = 5
	MaxQuietScreens       = 200
	MaxQuietScreenLength  = 100
	MaxQuietWords         = 50
	MaxQuietWordLength    = 40
	MaxWebDomains         = 200
)

// PreviewSeconds is how long a preview lasts after it is signed, in seconds. A signer sets a preview's end itself,
// when it signs.
const PreviewSeconds = 1800

// ClockSeconds is what a signer allows for clocks that differ, in seconds, when it holds a window to its limits.
const ClockSeconds = 300

// The shapes of SPEC 4, ASCII only as in the reference. Go's $ matches only at the very end of the text.
var (
	idShape            = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	identifierShape    = regexp.MustCompile(`^[A-Za-z0-9._-]{1,255}$`)
	variantShape       = regexp.MustCompile(`^[a-z0-9_]{1,20}$`)
	keyIDShape         = regexp.MustCompile(`^[a-z2-7]{16}$`)
	nonceShape         = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}$`)
	previewDeviceShape = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}$`)
)

// DocumentForm is which form of a message document is read (SPEC 4, "Previews"): as a signer is asked to sign it
// (DocumentRequest), or as it is signed, which is what an app reads (DocumentSigned). They differ for a preview
// only: a preview is asked for without an end, and the signer writes the end into what it signs.
type DocumentForm string

// The two forms.
const (
	DocumentSigned  DocumentForm = "signed"
	DocumentRequest DocumentForm = "request"
)

var (
	messageKeys    = []string{"apps", "message", "message_id", "mode", "not_after", "not_before", "org", "preview", "type", "v", "variant", "version"}
	revocationKeys = []string{"issued_at", "org", "revoked_kid", "type", "v"}
	setupCheckKeys = []string{"mode", "nonce", "org", "type", "v"}
	appKeys        = []string{"id", "identifier", "platform"}
	settingsKeys   = []string{"mode", "not_after", "org", "settings", "type", "v", "version"}
	settingsParts  = []string{"limits", "quiet", "web_domains"}
	limitKeys      = []string{"overlays_per_session", "per_day", "per_week"}
	quietKeys      = []string{"defaults", "screens", "words"}
	withdrawalKeys = []string{"issued_at", "message_id", "mode", "org", "through_version", "type", "v"}
)

// nameOf reads a text of 1 to most characters (code points) without control characters.
func nameOf(value any, most int) (string, bool) {
	text, ok := value.(string)
	if !ok || text == "" || len(text) > most*4 || CodePointLength(text) > most {
		return "", false
	}
	for _, r := range text {
		if r <= 0x1f || r == 0x7f {
			return "", false
		}
	}
	return text, true
}

// modeOf reads live or test.
func modeOf(value any) (Mode, bool) {
	mode, _ := value.(string)
	if mode != string(ModeLive) && mode != string(ModeTest) {
		return "", false
	}
	return Mode(mode), true
}

// invalidAt is the problem invalid_document at a path.
func invalidAt(path string) *DocumentProblem {
	return &DocumentProblem{Code: ProblemInvalidDocument, Path: &path}
}

// hasExactly reports whether an object has these keys and no other.
func hasExactly(object map[string]any, keys []string) bool {
	if len(object) != len(keys) {
		return false
	}
	for _, key := range keys {
		if _, ok := object[key]; !ok {
			return false
		}
	}
	return true
}

// integerIn reads a JSON integer from low to high. Canonical JSON reads integers as int64, never anything else.
func integerIn(value any, low, high int64) (int64, bool) {
	number, ok := value.(int64)
	if !ok || number < low || number > high {
		return 0, false
	}
	return number, true
}

// textOf reads a string that has a shape.
func textOf(value any, shape *regexp.Regexp) (string, bool) {
	text, ok := value.(string)
	if !ok || !shape.MatchString(text) {
		return "", false
	}
	return text, true
}

// parseDocument reads canonical text that must be an object.
func parseDocument(text string) (map[string]any, *DocumentProblem) {
	value, err := ParseCanonicalString(text)
	if err != nil {
		var canonical *CanonicalError
		if errors.As(err, &canonical) {
			return nil, &DocumentProblem{Code: ProblemNotCanonical, Detail: string(canonical.Code)}
		}
		return nil, &DocumentProblem{Code: ProblemNotCanonical}
	}
	object, ok := value.(map[string]any)
	if !ok {
		return nil, invalidAt("")
	}
	return object, nil
}

// checkHeader checks the version and type, which come first: a document of a later version or another kind is
// "unsupported", whatever else it holds.
func checkHeader(object map[string]any, kind string) *DocumentProblem {
	if version, ok := object["v"].(int64); !ok || version != 1 {
		path := "/v"
		return &DocumentProblem{Code: ProblemUnsupportedDocument, Path: &path}
	}
	if found, ok := object["type"].(string); !ok || found != kind {
		path := "/type"
		return &DocumentProblem{Code: ProblemUnsupportedDocument, Path: &path}
	}
	return nil
}

// DocumentType gives the type a canonical document says it is (inapp_message, revocation, setup_check, …). The
// second result is false when the text isn't a canonical object with a text type.
//
//	kind, ok := DocumentType(text) // "revocation", true
func DocumentType(text string) (string, bool) {
	object, problem := parseDocument(text)
	if problem != nil {
		return "", false
	}
	kind, ok := object["type"].(string)
	return kind, ok
}

// readApps reads the apps of a message document: "all", or 1 to 50 apps.
func readApps(value any, document *MessageDocument) *DocumentProblem {
	if value == "all" {
		document.AllApps = true
		return nil
	}
	list, ok := value.([]any)
	if !ok || len(list) < 1 || len(list) > MaxApps {
		return invalidAt("/apps")
	}
	for i, item := range list {
		at := "/apps/" + strconv.Itoa(i)
		app, ok := item.(map[string]any)
		if !ok || !hasExactly(app, appKeys) {
			return invalidAt(at)
		}
		id, ok := textOf(app["id"], idShape)
		if !ok {
			return invalidAt(at + "/id")
		}
		platform, ok := app["platform"].(string)
		if !ok || (platform != "android" && platform != "ios") {
			return invalidAt(at + "/platform")
		}
		identifier, ok := textOf(app["identifier"], identifierShape)
		if !ok {
			return invalidAt(at + "/identifier")
		}
		document.Apps = append(document.Apps, AppRef{ID: id, Platform: platform, Identifier: identifier})
	}
	return nil
}

// readTime reads null or a time from 0 to MaxTime.
func readTime(value any) (*int64, bool) {
	if value == nil {
		return nil, true
	}
	number, ok := integerIn(value, 0, MaxTime)
	if !ok {
		return nil, false
	}
	return &number, true
}

// ReadMessageDocument reads a message document from its canonical text (SPEC 4). The header must have exactly the
// twelve keys, each of the right type; message must be an object with an integer schema_version (what else it
// holds is for the rules). form says which form is read: DocumentSigned unless a signer reads a request. The first
// problem is reported, in the order of SPEC 4; exactly one of the two results is nil.
//
//	document, problem := ReadMessageDocument(text, DocumentSigned)
//	if problem != nil { … problem.Code, problem.Path … }
func ReadMessageDocument(text string, form DocumentForm) (*MessageDocument, *DocumentProblem) {
	d, problem := parseDocument(text)
	if problem != nil {
		return nil, problem
	}
	if problem := checkHeader(d, "inapp_message"); problem != nil {
		return nil, problem
	}
	if !hasExactly(d, messageKeys) {
		return nil, invalidAt("")
	}
	document := &MessageDocument{Object: d}
	var ok bool
	if document.Org, ok = textOf(d["org"], idShape); !ok {
		return nil, invalidAt("/org")
	}
	mode, _ := d["mode"].(string)
	if mode != string(ModeLive) && mode != string(ModeTest) {
		return nil, invalidAt("/mode")
	}
	document.Mode = Mode(mode)
	if problem := readApps(d["apps"], document); problem != nil {
		return nil, problem
	}
	if document.MessageID, ok = textOf(d["message_id"], idShape); !ok {
		return nil, invalidAt("/message_id")
	}
	if document.Version, ok = integerIn(d["version"], 1, MaxVersion); !ok {
		return nil, invalidAt("/version")
	}
	if d["variant"] != nil {
		variant, ok := textOf(d["variant"], variantShape)
		if !ok {
			return nil, invalidAt("/variant")
		}
		document.Variant = &variant
	}
	// false, or the one phone a preview is for
	if d["preview"] != false {
		preview, ok := d["preview"].(map[string]any)
		if !ok || !hasExactly(preview, []string{"device"}) {
			return nil, invalidAt("/preview")
		}
		device, ok := textOf(preview["device"], previewDeviceShape)
		if !ok {
			return nil, invalidAt("/preview/device")
		}
		document.PreviewDevice = &device
	}
	if document.NotBefore, ok = readTime(d["not_before"]); !ok {
		return nil, invalidAt("/not_before")
	}
	if document.NotAfter, ok = readTime(d["not_after"]); !ok {
		return nil, invalidAt("/not_after")
	}
	if document.NotBefore != nil && document.NotAfter != nil && *document.NotBefore >= *document.NotAfter {
		return nil, invalidAt("/not_after")
	}
	// A preview is shown at once and always ends: it has no start, and once it is signed it has an end. In a
	// request it has none yet: the signer writes it when it signs, so the time a preview lasts runs from signing
	isPreview := document.PreviewDevice != nil
	if isPreview && document.NotBefore != nil {
		return nil, invalidAt("/not_before")
	}
	if isPreview && (document.NotAfter == nil) != (form == DocumentRequest) {
		return nil, invalidAt("/not_after")
	}
	message, ok := d["message"].(map[string]any)
	if !ok {
		return nil, invalidAt("/message")
	}
	if _, ok := integerIn(message["schema_version"], 1, MaxVersion); !ok {
		return nil, invalidAt("/message/schema_version")
	}
	document.Message = message
	return document, nil
}

// PreviewWithEnd gives a preview as it is signed: the document a signer was asked for, with its end written in.
// The answer carries this text, because it is the one the signatures are for.
//
//	signed, err := PreviewWithEnd(requested, now+PreviewSeconds)
func PreviewWithEnd(text string, notAfter int64) (string, error) {
	value, err := ParseCanonicalString(text)
	if err != nil {
		return "", err
	}
	object, ok := value.(map[string]any)
	if !ok {
		return "", errors.New("not a document")
	}
	// A copy with the end written in: the object that was read stays as it was
	withEnd := make(map[string]any, len(object)+1)
	for key, item := range object {
		withEnd[key] = item
	}
	withEnd["not_after"] = notAfter
	signed, err := Canonicalize(withEnd)
	if err != nil {
		return "", err
	}
	if _, problem := ReadMessageDocument(signed, DocumentSigned); problem != nil {
		return "", errors.New("not a valid preview")
	}
	return signed, nil
}

// ReadRevocationNotice reads a revocation notice from its canonical text (SPEC 5): exactly issued_at, org,
// revoked_kid, type and v. Exactly one of the two results is nil.
//
//	notice, problem := ReadRevocationNotice(text)
func ReadRevocationNotice(text string) (*RevocationNotice, *DocumentProblem) {
	d, problem := parseDocument(text)
	if problem != nil {
		return nil, problem
	}
	if problem := checkHeader(d, "revocation"); problem != nil {
		return nil, problem
	}
	if !hasExactly(d, revocationKeys) {
		return nil, invalidAt("")
	}
	notice := &RevocationNotice{}
	var ok bool
	if notice.Org, ok = textOf(d["org"], idShape); !ok {
		return nil, invalidAt("/org")
	}
	if notice.RevokedKID, ok = textOf(d["revoked_kid"], keyIDShape); !ok {
		return nil, invalidAt("/revoked_kid")
	}
	if notice.IssuedAt, ok = integerIn(d["issued_at"], 0, MaxTime); !ok {
		return nil, invalidAt("/issued_at")
	}
	return notice, nil
}

// WriteRevocationNotice gives the canonical text of a revocation notice. It fails when the parts don't make a
// valid notice.
//
//	text, err := WriteRevocationNotice("org_123", liveKeyID, now)
func WriteRevocationNotice(org string, revokedKeyID string, issuedAt int64) (string, error) {
	text, err := Canonicalize(map[string]any{"v": 1, "type": "revocation", "org": org, "revoked_kid": revokedKeyID, "issued_at": issuedAt})
	if err != nil {
		return "", err
	}
	if _, problem := ReadRevocationNotice(text); problem != nil {
		return "", errors.New("not a valid revocation notice")
	}
	return text, nil
}

// ReadSetupCheck reads a "Check my setup" document (SPEC 7.4): exactly mode, nonce, org, type and v. Exactly one of
// the two results is nil.
//
//	check, problem := ReadSetupCheck(text)
func ReadSetupCheck(text string) (*SetupCheckDocument, *DocumentProblem) {
	d, problem := parseDocument(text)
	if problem != nil {
		return nil, problem
	}
	if problem := checkHeader(d, "setup_check"); problem != nil {
		return nil, problem
	}
	if !hasExactly(d, setupCheckKeys) {
		return nil, invalidAt("")
	}
	check := &SetupCheckDocument{}
	var ok bool
	if check.Org, ok = textOf(d["org"], idShape); !ok {
		return nil, invalidAt("/org")
	}
	mode, _ := d["mode"].(string)
	if mode != string(ModeLive) && mode != string(ModeTest) {
		return nil, invalidAt("/mode")
	}
	check.Mode = Mode(mode)
	if check.Nonce, ok = textOf(d["nonce"], nonceShape); !ok {
		return nil, invalidAt("/nonce")
	}
	return check, nil
}

// ReadSettingsDocument reads signed settings from their canonical text: exactly mode, not_after, org, settings,
// type, v and version, and inside settings exactly limits, quiet and web_domains. Exactly one of the two results
// is nil.
//
//	settings, problem := ReadSettingsDocument(text)
func ReadSettingsDocument(text string) (*SettingsDocument, *DocumentProblem) {
	d, problem := parseDocument(text)
	if problem != nil {
		return nil, problem
	}
	if problem := checkHeader(d, "inapp_settings"); problem != nil {
		return nil, problem
	}
	if !hasExactly(d, settingsKeys) {
		return nil, invalidAt("")
	}
	out := &SettingsDocument{}
	var ok bool
	if out.Org, ok = textOf(d["org"], idShape); !ok {
		return nil, invalidAt("/org")
	}
	if out.Mode, ok = modeOf(d["mode"]); !ok {
		return nil, invalidAt("/mode")
	}
	if out.Version, ok = integerIn(d["version"], 1, MaxSignedVersion); !ok {
		return nil, invalidAt("/version")
	}
	if out.NotAfter, ok = integerIn(d["not_after"], 0, MaxTime); !ok {
		return nil, invalidAt("/not_after")
	}
	settings, isObject := d["settings"].(map[string]any)
	if !isObject || !hasExactly(settings, settingsParts) {
		return nil, invalidAt("/settings")
	}
	limits, isObject := settings["limits"].(map[string]any)
	if !isObject || !hasExactly(limits, limitKeys) {
		return nil, invalidAt("/settings/limits")
	}
	if out.Settings.Limits.PerDay, ok = integerIn(limits["per_day"], 1, MaxPerDay); !ok {
		return nil, invalidAt("/settings/limits/per_day")
	}
	if out.Settings.Limits.PerWeek, ok = integerIn(limits["per_week"], 1, MaxPerWeek); !ok {
		return nil, invalidAt("/settings/limits/per_week")
	}
	if out.Settings.Limits.OverlaysPerSession, ok = integerIn(limits["overlays_per_session"], 1, MaxOverlaysPerSession); !ok {
		return nil, invalidAt("/settings/limits/overlays_per_session")
	}
	quiet, isObject := settings["quiet"].(map[string]any)
	if !isObject || !hasExactly(quiet, quietKeys) {
		return nil, invalidAt("/settings/quiet")
	}
	if out.Settings.QuietDefaults, ok = quiet["defaults"].(bool); !ok {
		return nil, invalidAt("/settings/quiet/defaults")
	}
	screens, isList := quiet["screens"].([]any)
	if !isList || len(screens) > MaxQuietScreens {
		return nil, invalidAt("/settings/quiet/screens")
	}
	out.Settings.QuietScreens = make([]string, len(screens))
	for i, item := range screens {
		if out.Settings.QuietScreens[i], ok = nameOf(item, MaxQuietScreenLength); !ok {
			return nil, invalidAt(PointerIndex("/settings/quiet/screens", i))
		}
	}
	words, isList := quiet["words"].([]any)
	if !isList || len(words) > MaxQuietWords {
		return nil, invalidAt("/settings/quiet/words")
	}
	out.Settings.QuietWords = make([]string, len(words))
	for i, item := range words {
		word, ok := nameOf(item, MaxQuietWordLength)
		if !ok || strings.ContainsAny(word, "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
			return nil, invalidAt(PointerIndex("/settings/quiet/words", i))
		}
		out.Settings.QuietWords[i] = word
	}
	if settings["web_domains"] != nil {
		domains, isList := settings["web_domains"].([]any)
		if !isList || len(domains) > MaxWebDomains {
			return nil, invalidAt("/settings/web_domains")
		}
		out.Settings.WebDomains = make([]string, len(domains))
		for i, item := range domains {
			host, isText := item.(string)
			if !isText || !textrules.IsHost(host) {
				return nil, invalidAt(PointerIndex("/settings/web_domains", i))
			}
			out.Settings.WebDomains[i] = host
		}
	}
	return out, nil
}

// ReadWithdrawalNotice reads a withdrawal notice from its canonical text: exactly issued_at, message_id, mode, org,
// through_version, type and v. Exactly one of the two results is nil.
//
//	notice, problem := ReadWithdrawalNotice(text)
func ReadWithdrawalNotice(text string) (*WithdrawalNotice, *DocumentProblem) {
	d, problem := parseDocument(text)
	if problem != nil {
		return nil, problem
	}
	if problem := checkHeader(d, "withdrawal"); problem != nil {
		return nil, problem
	}
	if !hasExactly(d, withdrawalKeys) {
		return nil, invalidAt("")
	}
	notice := &WithdrawalNotice{}
	var ok bool
	if notice.Org, ok = textOf(d["org"], idShape); !ok {
		return nil, invalidAt("/org")
	}
	if notice.Mode, ok = modeOf(d["mode"]); !ok {
		return nil, invalidAt("/mode")
	}
	if notice.MessageID, ok = textOf(d["message_id"], idShape); !ok {
		return nil, invalidAt("/message_id")
	}
	if notice.ThroughVersion, ok = integerIn(d["through_version"], 1, MaxSignedVersion); !ok {
		return nil, invalidAt("/through_version")
	}
	if notice.IssuedAt, ok = integerIn(d["issued_at"], 0, MaxTime); !ok {
		return nil, invalidAt("/issued_at")
	}
	return notice, nil
}

// WriteWithdrawalNotice gives the canonical text of a withdrawal notice. It fails when the parts don't make a valid
// notice.
//
//	text, err := WriteWithdrawalNotice("org_123", ModeLive, "iam_123", 4, now)
func WriteWithdrawalNotice(org string, mode Mode, messageID string, throughVersion int64, issuedAt int64) (string, error) {
	text, err := Canonicalize(map[string]any{"v": 1, "type": "withdrawal", "org": org, "mode": string(mode), "message_id": messageID, "through_version": throughVersion, "issued_at": issuedAt})
	if err != nil {
		return "", err
	}
	if _, problem := ReadWithdrawalNotice(text); problem != nil {
		return "", errors.New("not a valid withdrawal notice")
	}
	return text, nil
}

// DocumentsDigest gives one hash for all the documents of a request, in order: SHA-256 over the SHA-256 of each
// document, in lowercase hex. An approval names this hash, so it approves exactly these documents and no others.
//
//	digest := DocumentsDigest(request.Documents)
func DocumentsDigest(documents []string) string {
	parts := make([][]byte, len(documents))
	for i, text := range documents {
		parts[i] = SHA256([]byte(text))
	}
	return HexEncode(SHA256(parts...))
}

// Pointer adds one step to a JSON pointer (RFC 6901), escaping ~ and /.
//
//	Pointer("/translations", "en/GB") // "/translations/en~1GB"
func Pointer(path string, key string) string {
	return path + "/" + strings.ReplaceAll(strings.ReplaceAll(key, "~", "~0"), "/", "~1")
}

// PointerIndex adds an array index to a JSON pointer.
//
//	PointerIndex("/apps", 2) // "/apps/2"
func PointerIndex(path string, index int) string {
	return path + "/" + strconv.Itoa(index)
}
