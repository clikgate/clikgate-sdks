// Port of signing/src/reasons.ts (SPEC.md 7.3, "Refusals"): why a request isn't signed. Each reason has a fixed
// code and one plain sentence for the person who pressed Publish. The sentences are part of the contract: every
// port writes the same words, and the vectors check them.

package textrules

import (
	"strconv"
	"strings"
)

// ReasonCode is the fixed code of a refusal.
type ReasonCode string

// The refusal codes, grouped as SPEC.md 7.3 groups them.
const (
	// The request
	CodeInvalidRequest       ReasonCode = "invalid_request"
	CodeUnsupportedProtocol  ReasonCode = "unsupported_protocol"
	CodeRequestExpired       ReasonCode = "request_expired"
	CodeOrganizationMismatch ReasonCode = "organization_mismatch"
	CodePublisherNotAllowed  ReasonCode = "publisher_not_allowed"
	CodeRateLimited          ReasonCode = "rate_limited"
	CodeWithdrawalNotProven  ReasonCode = "withdrawal_not_proven"
	CodeNoKeyForMode         ReasonCode = "no_key_for_mode"
	CodeModeNotServed        ReasonCode = "mode_not_served"
	CodeSigningKeyRevoked    ReasonCode = "signing_key_revoked"
	// The document
	CodeNotCanonical             ReasonCode = "not_canonical"
	CodeUnsupportedDocument      ReasonCode = "unsupported_document"
	CodeInvalidDocument          ReasonCode = "invalid_document"
	CodeModeMismatch             ReasonCode = "mode_mismatch"
	CodeAlreadyEnded             ReasonCode = "already_ended"
	CodeWindowTooLong            ReasonCode = "window_too_long"
	CodeStartTooFar              ReasonCode = "start_too_far"
	CodeLimitTooHigh             ReasonCode = "limit_too_high"
	CodeQuietDefaultsRequired    ReasonCode = "quiet_defaults_required"
	CodeUnsupportedSchemaVersion ReasonCode = "unsupported_schema_version"
	CodeAssetNotListed           ReasonCode = "asset_not_listed"
	CodeInvalidAsset             ReasonCode = "invalid_asset"
	CodeLinkNotListed            ReasonCode = "link_not_listed"
	CodeInvalidLink              ReasonCode = "invalid_link"
	// The rules
	CodeDomainNotAllowed         ReasonCode = "domain_not_allowed"
	CodeClikgateLinkRequired     ReasonCode = "clikgate_link_required"
	CodeInvalidAddress           ReasonCode = "invalid_address"
	CodeParameterNotAllowed      ReasonCode = "parameter_not_allowed"
	CodePathNotAllowed           ReasonCode = "path_not_allowed"
	CodeSchemeNotAllowed         ReasonCode = "scheme_not_allowed"
	CodeCustomActionNotAllowed   ReasonCode = "custom_action_not_allowed"
	CodeUnknownAction            ReasonCode = "unknown_action"
	CodeInvalidAction            ReasonCode = "invalid_action"
	CodeAddressOutsideAction     ReasonCode = "address_outside_action"
	CodeTextDirection            ReasonCode = "text_direction"
	CodeSecretRequest            ReasonCode = "secret_request"
	CodeBlockedWord              ReasonCode = "blocked_word"
	CodeContactDetails           ReasonCode = "contact_details"
	CodePlaceholderNotAllowed    ReasonCode = "placeholder_not_allowed"
	CodeTranslationKeyNotAllowed ReasonCode = "translation_key_not_allowed"
	CodeLanguageNotAllowed       ReasonCode = "language_not_allowed"
	// Approval
	CodeRefusedByApprover ReasonCode = "refused_by_approver"
	CodeApprovalTimedOut  ReasonCode = "approval_timed_out"
)

// Reason is one refusal. The optional fields are nil when they are not set, and are then left out of the JSON;
// the fields are in the order the reference writes them.
type Reason struct {
	Code ReasonCode `json:"code"`
	// Message is one sentence for the person who published the message.
	Message string `json:"message"`
	// Document says which of the request's documents (0 is the first).
	Document *int `json:"document,omitempty"`
	// Path is a JSON pointer into that document.
	Path *string `json:"path,omitempty"`
	// Language is the language of the text, when the reason is about a text.
	Language *string `json:"language,omitempty"`
	// Value is the part that was refused: a domain, a path, a word, a name. Cut to MaxReasonValue code points.
	Value *string `json:"value,omitempty"`
	// Kind is, for contact_details, what was found.
	Kind *ContactKind `json:"kind,omitempty"`
}

// Where says where in a request a reason was found. Every field is optional.
type Where struct {
	Document *int
	Path     *string
	Language *string
}

// MaxReasonValue is the longest value a reason carries, in code points; longer ones are cut.
const MaxReasonValue = 120

// MaxReasons is the most reasons one answer carries.
const MaxReasons = 20

// cut shortens a value to MaxReasonValue code points, with "…" after it when it was longer.
func cut(value string) string {
	chars := []rune(value)
	if len(chars) > MaxReasonValue {
		return string(chars[:MaxReasonValue]) + "…"
	}
	return value
}

// LanguageName gives "English", "Yoruba", or the code itself for a language without a listed name.
//
// TypeScript: languageName.
//
//	LanguageName("yo") // "Yoruba"
//	LanguageName("fr-CA") // "French"
func LanguageName(code string) string {
	if name, ok := LanguageNames[asciiLower(code)]; ok {
		return name
	}
	first := code
	if dash := strings.IndexByte(code, '-'); dash >= 0 {
		first = code[:dash]
	}
	if name, ok := LanguageNames[asciiLower(first)]; ok {
		return name
	}
	return code
}

func textOf(language *string) string {
	if language == nil {
		return "The text"
	}
	return "The " + LanguageName(*language) + " text"
}

var contactWords = map[ContactKind]string{
	ContactPhoneOrAccountNumber: "a phone or account number",
	ContactUSSDCode:             "a dial code",
	ContactEmailAddress:         "an email address",
	ContactWebAddress:           "a web address",
	ContactSocialHandle:         "a social media name",
}

func makeReason(code ReasonCode, message string, where Where) Reason {
	return Reason{Code: code, Message: message, Document: where.Document, Path: where.Path, Language: where.Language}
}

func makeValued(code ReasonCode, message string, where Where, value string) Reason {
	reason := makeReason(code, message, where)
	shown := cut(value)
	reason.Value = &shown
	return reason
}

// ReasonMaker writes every refusal sentence, in one place. Use it through Reasons.
type ReasonMaker struct{}

// Reasons makes every refusal (TypeScript: the `reasons` object).
//
//	reason := Reasons.BlockedWord(Where{Language: &language}, "jackpot")
var Reasons ReasonMaker

// InvalidRequest: Clikgate sent a request the signer can't read.
//
//	Reasons.InvalidRequest()
func (ReasonMaker) InvalidRequest() Reason {
	return makeReason(CodeInvalidRequest, "Clikgate sent a signing request the signing service can't read", Where{})
}

// UnsupportedProtocol: the request needs a newer signer.
//
//	Reasons.UnsupportedProtocol()
func (ReasonMaker) UnsupportedProtocol() Reason {
	return makeReason(CodeUnsupportedProtocol, "This request needs a newer version of the signing service", Where{})
}

// RequestExpired: the request is too old.
//
//	Reasons.RequestExpired()
func (ReasonMaker) RequestExpired() Reason {
	return makeReason(CodeRequestExpired, "This signing request is too old. Publish again", Where{})
}

// OrganizationMismatch: the request is for another organisation.
//
//	Reasons.OrganizationMismatch(Where{})
func (ReasonMaker) OrganizationMismatch(where Where) Reason {
	return makeReason(CodeOrganizationMismatch, "This request is for another organisation", where)
}

// PublisherNotAllowed: the rules don't let this account publish.
//
//	Reasons.PublisherNotAllowed()
func (ReasonMaker) PublisherNotAllowed() Reason {
	return makeReason(CodePublisherNotAllowed, "Your signing rules don't let this account publish in-app messages", Where{})
}

// RateLimited: too many requests.
//
//	Reasons.RateLimited()
func (ReasonMaker) RateLimited() Reason {
	return makeReason(CodeRateLimited, "Your signing service is receiving too many requests. Try again later", Where{})
}

// NoKeyForMode: no key for the mode ("test" or "live").
//
//	Reasons.NoKeyForMode("live")
func (ReasonMaker) NoKeyForMode(mode string) Reason {
	return makeValued(CodeNoKeyForMode, "Your signing service has no "+mode+" key", Where{}, mode)
}

// ModeNotServed: this signer is connected with a key for the other mode.
//
//	Reasons.ModeNotServed("test")
func (ReasonMaker) ModeNotServed(mode string) Reason {
	return makeValued(CodeModeNotServed, "This signing server doesn't take "+mode+" requests: it is connected to Clikgate with a key for the other mode", Where{}, mode)
}

// SigningKeyRevoked: the signing key was replaced.
//
//	Reasons.SigningKeyRevoked()
func (ReasonMaker) SigningKeyRevoked() Reason {
	return makeReason(CodeSigningKeyRevoked, "Your signing key was replaced. Ask your engineers to finish the key change on the signing server", Where{})
}

// NotCanonical: a document is not canonical JSON.
//
//	Reasons.NotCanonical(where)
func (ReasonMaker) NotCanonical(where Where) Reason {
	return makeReason(CodeNotCanonical, "Clikgate sent a message the signing service can't read exactly", where)
}

// UnsupportedDocument: a document needs a newer signer.
//
//	Reasons.UnsupportedDocument(where)
func (ReasonMaker) UnsupportedDocument(where Where) Reason {
	return makeReason(CodeUnsupportedDocument, "This message needs a newer version of the signing service", where)
}

// InvalidDocument: a part of a document can't be accepted.
//
//	Reasons.InvalidDocument(where)
func (ReasonMaker) InvalidDocument(where Where) Reason {
	return makeReason(CodeInvalidDocument, "Clikgate sent a message with a part the signing service can't accept", where)
}

// ModeMismatch: a Test message and a Live message can't be signed as each other.
//
//	Reasons.ModeMismatch(where)
func (ReasonMaker) ModeMismatch(where Where) Reason {
	return makeReason(CodeModeMismatch, "A Test message and a Live message can't be signed as each other", where)
}

// AlreadyEnded: the message's end date has passed.
//
//	Reasons.AlreadyEnded(where)
func (ReasonMaker) AlreadyEnded(where Where) Reason {
	return makeReason(CodeAlreadyEnded, "This message's end date has already passed", where)
}

// WindowTooLong: the message would be signed for more than `days` days.
//
//	Reasons.WindowTooLong(where, 30)
func (ReasonMaker) WindowTooLong(where Where, days int) Reason {
	text := strconv.Itoa(days)
	return makeValued(CodeWindowTooLong, "Your signing service signs a message for at most "+text+" days at a time. Clikgate asks again before they are over", where, text)
}

// StartTooFar: the message starts more than `days` days from now.
//
//	Reasons.StartTooFar(where, 7)
func (ReasonMaker) StartTooFar(where Where, days int) Reason {
	text := strconv.Itoa(days)
	return makeValued(CodeStartTooFar, "Your signing service signs a message at most "+text+" days before it starts. Clikgate asks again nearer the time", where, text)
}

// The three delivery limits of the signed settings, by their key in the document.
const (
	LimitPerDay             = "per_day"
	LimitPerWeek            = "per_week"
	LimitOverlaysPerSession = "overlays_per_session"
)

// LimitTooHigh: signed settings ask for more than the signing rules allow. `limit` is one of the Limit… names.
//
//	Reasons.LimitTooHigh(where, LimitPerDay, 5)
func (ReasonMaker) LimitTooHigh(where Where, limit string, most int) Reason {
	words := map[string]string{LimitPerDay: "a day", LimitPerWeek: "a week", LimitOverlaysPerSession: "a session"}
	text := strconv.Itoa(most)
	return makeValued(CodeLimitTooHigh, "Your signing rules allow at most "+text+" "+words[limit], where, text)
}

// WithdrawalNotProven: a withdrawal didn't show that this signer signed the message it takes away.
//
//	Reasons.WithdrawalNotProven()
func (ReasonMaker) WithdrawalNotProven() Reason {
	return makeReason(CodeWithdrawalNotProven, "Clikgate asked to take a message away without showing that your signing service signed it", Where{})
}

// AnyDomainNotAllowed: signed settings name no web domains, which allows every domain, where the signing rules
// list the ones they allow.
//
//	Reasons.AnyDomainNotAllowed(where)
func (ReasonMaker) AnyDomainNotAllowed(where Where) Reason {
	return makeReason(CodeDomainNotAllowed, "Your signing rules list the web domains a message may open. These settings would allow every domain", where)
}

// QuietDefaultsRequired: signed settings turn the built-in quiet screens off, and the signing rules don't allow it.
//
//	Reasons.QuietDefaultsRequired(where)
func (ReasonMaker) QuietDefaultsRequired(where Where) Reason {
	return makeReason(CodeQuietDefaultsRequired, "Your signing rules keep the built-in quiet screens on", where)
}

// UnsupportedSchemaVersion: the message uses a newer layout.
//
//	Reasons.UnsupportedSchemaVersion(where)
func (ReasonMaker) UnsupportedSchemaVersion(where Where) Reason {
	return makeReason(CodeUnsupportedSchemaVersion, "This message uses a newer layout than the signing service knows. Update the Clikgate SDK on your signing server", where)
}

// AssetNotListed: an image has no checksum to sign.
//
//	Reasons.AssetNotListed(where, "asset_1")
func (ReasonMaker) AssetNotListed(where Where, id string) Reason {
	return makeValued(CodeAssetNotListed, "An image in this message has no checksum to sign: "+cut(id), where, id)
}

// InvalidAsset: an image's details can't be signed.
//
//	Reasons.InvalidAsset(where, "asset_1")
func (ReasonMaker) InvalidAsset(where Where, id string) Reason {
	return makeValued(CodeInvalidAsset, "An image's details can't be signed: "+cut(id), where, id)
}

// LinkNotListed: a Clikgate link has no destination to sign.
//
//	Reasons.LinkNotListed(where, "link_1")
func (ReasonMaker) LinkNotListed(where Where, id string) Reason {
	return makeValued(CodeLinkNotListed, "A Clikgate link in this message has no destination to sign: "+cut(id), where, id)
}

// InvalidLink: a Clikgate link's destination can't be signed.
//
//	Reasons.InvalidLink(where, "link_1")
func (ReasonMaker) InvalidLink(where Where, id string) Reason {
	return makeValued(CodeInvalidLink, "A Clikgate link's destination can't be signed: "+cut(id), where, id)
}

// DomainNotAllowed: a link is not on the allowed domains.
//
//	Reasons.DomainNotAllowed(where, "evil.example")
func (ReasonMaker) DomainNotAllowed(where Where, host string) Reason {
	return makeValued(CodeDomainNotAllowed, "Link not on your allowed domains: "+cut(host), where, host)
}

// ClikgateLinkRequired: a host Clikgate serves links on must be a Clikgate link button.
//
//	Reasons.ClikgateLinkRequired(where, "ciz.to")
func (ReasonMaker) ClikgateLinkRequired(where Where, host string) Reason {
	return makeValued(CodeClikgateLinkRequired, "Use a Clikgate link button for "+cut(host)+", so that where it leads is signed with the message", where, host)
}

// AppLinkOnLinkDomain: an app link on a domain the organisation's Clikgate links are on.
//
//	Reasons.AppLinkOnLinkDomain(where, "go.payease.com", "/wallet")
func (ReasonMaker) AppLinkOnLinkDomain(where Where, host, page string) Reason {
	return makeValued(CodeClikgateLinkRequired, cut(host)+" is a domain your Clikgate links are on. Use a Clikgate link button, or the page's own path in your app: "+cut(page), where, host)
}

// InvalidWebAddress: a web address can't be used.
//
//	Reasons.InvalidWebAddress(where, "http://payease.com", ProblemNotHTTPS)
func (ReasonMaker) InvalidWebAddress(where Where, address string, problem AddressProblem) Reason {
	message := "This web address can't be used: " + cut(address)
	if problem == ProblemNotHTTPS {
		message = "Only https web addresses can be used: " + cut(address)
	}
	return makeValued(CodeInvalidAddress, message, where, address)
}

// InvalidAppAddress: an app page can't be used.
//
//	Reasons.InvalidAppAddress(where, "/wallet/../x")
func (ReasonMaker) InvalidAppAddress(where Where, address string) Reason {
	return makeValued(CodeInvalidAddress, "This app page can't be used: "+cut(address), where, address)
}

// WebParameterNotAllowed: a web address carries a parameter it may not.
//
//	Reasons.WebParameterNotAllowed(where, "payease.com", "ref")
func (ReasonMaker) WebParameterNotAllowed(where Where, host, name string) Reason {
	return makeValued(CodeParameterNotAllowed, "The web address on "+cut(host)+" can't carry \""+cut(name)+"\"", where, name)
}

// PathParameterNotAllowed: an app page carries a parameter it may not.
//
//	Reasons.PathParameterNotAllowed(where, "/wallet", "ref")
func (ReasonMaker) PathParameterNotAllowed(where Where, path, name string) Reason {
	return makeValued(CodeParameterNotAllowed, "The app page "+cut(path)+" can't carry \""+cut(name)+"\"", where, name)
}

// CustomValueNotAllowed: a custom action carries a value it may not.
//
//	Reasons.CustomValueNotAllowed(where, "open_offer", "ref")
func (ReasonMaker) CustomValueNotAllowed(where Where, key, name string) Reason {
	return makeValued(CodeParameterNotAllowed, "The custom action "+cut(key)+" can't carry \""+cut(name)+"\"", where, name)
}

// PathNotAllowed: an app page is not on the allowed paths.
//
//	Reasons.PathNotAllowed(where, "/admin")
func (ReasonMaker) PathNotAllowed(where Where, path string) Reason {
	return makeValued(CodePathNotAllowed, "App page not on your allowed paths: "+cut(path), where, path)
}

// PathNumberNotAllowed: an app page carries a long number.
//
//	Reasons.PathNumberNotAllowed(where, "/pay/08031234567")
func (ReasonMaker) PathNumberNotAllowed(where Where, path string) Reason {
	return makeValued(CodePathNotAllowed, "This app page carries a long number, which your signing rules don't allow: "+cut(path), where, path)
}

// SchemeNotAllowed: only the app's own links can be used.
//
//	Reasons.SchemeNotAllowed(where, "whatsapp")
func (ReasonMaker) SchemeNotAllowed(where Where, scheme string) Reason {
	return makeValued(CodeSchemeNotAllowed, "Only your own app's links can be used: "+cut(scheme)+"://", where, scheme)
}

// CustomActionNotAllowed: a custom action is not on the allowed list.
//
//	Reasons.CustomActionNotAllowed(where, "open_admin")
func (ReasonMaker) CustomActionNotAllowed(where Where, key string) Reason {
	return makeValued(CodeCustomActionNotAllowed, "Custom action not on your allowed list: "+cut(key), where, key)
}

// UnknownAction: a button has an action the signer doesn't know.
//
//	Reasons.UnknownAction(where, "teleport")
func (ReasonMaker) UnknownAction(where Where, actionType string) Reason {
	return makeValued(CodeUnknownAction, "This button has an action the signing service doesn't know: "+cut(actionType), where, actionType)
}

// InvalidAction: a button's action isn't set up correctly.
//
//	Reasons.InvalidAction(where)
func (ReasonMaker) InvalidAction(where Where) Reason {
	return makeReason(CodeInvalidAction, "This button's action isn't set up correctly", where)
}

// AddressOutsideAction: an address was found outside a button's action.
//
//	Reasons.AddressOutsideAction(where, "https://payease.com")
func (ReasonMaker) AddressOutsideAction(where Where, value string) Reason {
	return makeValued(CodeAddressOutsideAction, "An address was found outside a button's action: "+cut(value), where, value)
}

// TextDirection: a text has hidden marks that change its order.
//
//	Reasons.TextDirection(where)
func (ReasonMaker) TextDirection(where Where) Reason {
	return makeReason(CodeTextDirection, textOf(where.Language)+" has hidden marks that change the order it is read in", where)
}

// SecretRequest: a text asks for a secret. words is what SecretRequests found.
//
//	Reasons.SecretRequest(where, "enter … pin")
func (ReasonMaker) SecretRequest(where Where, words string) Reason {
	return makeValued(CodeSecretRequest, textOf(where.Language)+" asks for a PIN, password or other secret: \""+cut(words)+"\"", where, words)
}

// BlockedWord: a text has a blocked word.
//
//	Reasons.BlockedWord(where, "jackpot")
func (ReasonMaker) BlockedWord(where Where, word string) Reason {
	return makeValued(CodeBlockedWord, textOf(where.Language)+" has a blocked word: \""+cut(word)+"\"", where, word)
}

// ContactDetails: a text has contact details.
//
//	Reasons.ContactDetails(where, ContactPhoneOrAccountNumber, "0803 123 4567")
func (ReasonMaker) ContactDetails(where Where, kind ContactKind, value string) Reason {
	reason := makeValued(CodeContactDetails, textOf(where.Language)+" has "+contactWords[kind]+": "+cut(value), where, value)
	reason.Kind = &kind
	return reason
}

// PlaceholderNotAllowed: a text uses a placeholder the rules don't allow.
//
//	Reasons.PlaceholderNotAllowed(where, "campaign_name")
func (ReasonMaker) PlaceholderNotAllowed(where Where, name string) Reason {
	return makeValued(CodePlaceholderNotAllowed, textOf(where.Language)+" uses {"+cut(name)+"}, which your signing rules don't allow", where, name)
}

// PlaceholderJoined: a placeholder is written against the text next to it.
//
//	Reasons.PlaceholderJoined(where, "campaign_name")
func (ReasonMaker) PlaceholderJoined(where Where, name string) Reason {
	return makeValued(CodePlaceholderNotAllowed, textOf(where.Language)+" has {"+cut(name)+"} written against the text next to it. Leave a space on both sides of it", where, name)
}

// TranslationKeyNotAllowed: a message shows an app text the rules don't list.
//
//	Reasons.TranslationKeyNotAllowed(where, "promo.title")
func (ReasonMaker) TranslationKeyNotAllowed(where Where, key string) Reason {
	return makeValued(CodeTranslationKeyNotAllowed, "This message shows one of your app's own texts, which your signing rules don't list: "+cut(key), where, key)
}

// LanguageNotAllowed: the rules don't cover a language.
//
//	Reasons.LanguageNotAllowed(where, "de")
func (ReasonMaker) LanguageNotAllowed(where Where, code string) Reason {
	return makeValued(CodeLanguageNotAllowed, "Your signing rules don't cover this language: "+cut(code), where, code)
}

// AsShown is the same reason for a text as a phone shows it when a placeholder has no value: with its fallback
// text in its place.
//
//	shown := Reasons.AsShown(Reasons.BlockedWord(where, "jackpot"))
func (ReasonMaker) AsShown(reason Reason) Reason {
	reason.Message += " (with a fallback text filled in)"
	return reason
}

// RefusedByApprover: the organisation's approver refused the message.
//
//	Reasons.RefusedByApprover()
func (ReasonMaker) RefusedByApprover() Reason {
	return makeReason(CodeRefusedByApprover, "Refused by your organisation's approver", Where{})
}

// ApprovalTimedOut: nobody approved the message in time.
//
//	Reasons.ApprovalTimedOut()
func (ReasonMaker) ApprovalTimedOut() Reason {
	return makeReason(CodeApprovalTimedOut, "Nobody in your organisation approved this message in time", Where{})
}
