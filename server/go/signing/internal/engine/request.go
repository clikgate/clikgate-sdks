package engine

// Port of signing/src/request.ts: signing requests and answers (SPEC 7), and the two checks the signing route makes
// before it reads one: the request key's signature and, optionally, where the request came from (SPEC 15).

import (
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/clikgate/clikgate-go/internal/textrules"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// Protocol is the version of the signing protocol this core speaks.
const Protocol = 1

// MaxRequestBytes is the largest request body, in bytes.
const MaxRequestBytes = 4_194_304

// MaxDocuments is the most documents one request may hold.
const MaxDocuments = 10

// RouteToleranceSeconds is how old or how far ahead the timestamp of a request to the signing route may be.
const RouteToleranceSeconds = 300

// MaxLinkDomains is the most link domains a request may name under `info.link_domains`.
const MaxLinkDomains = 50

// maxTokenLength is the most code points an approval token or a state token holds.
const maxTokenLength = 4096

// maxEmailLength is the most code points an email address holds.
const maxEmailLength = 254

// The five purposes of a request.
const (
	PurposePublish    = "publish"
	PurposePreview    = "preview"
	PurposeSetupCheck = "setup_check"
	// PurposeSettings asks for the organisation's delivery settings to be signed.
	PurposeSettings = "settings"
	// PurposeWithdraw asks for a withdrawal notice to be signed.
	PurposeWithdraw = "withdraw"
)

// Person is who Clikgate says published or approved the message. A claim, never proof. The fields that don't
// apply are "" and left out of the JSON.
type Person struct {
	// Type is "user" or "api_key".
	Type string `json:"type"`
	ID   string `json:"id,omitempty"`
	// Email and Role are for a user; Role is the role in the Clikgate organisation.
	Email string `json:"email,omitempty"`
	Role  string `json:"role,omitempty"`
	// APIKeyPrefix is, for an API key, the visible start of the key.
	APIKeyPrefix string `json:"api_key_prefix,omitempty"`
}

// Request is a signing request (SPEC 7.1), read by ReadRequest.
type Request struct {
	Protocol int
	ID       string
	// Purpose is publish, preview, setup_check, settings or withdraw.
	Purpose        string
	OrganizationID string
	Mode           sigcore.Mode
	// CreatedAt and ExpiresAt are Unix seconds. After ExpiresAt the request is not signed.
	CreatedAt int64
	ExpiresAt int64
	Publisher Person
	// Approver is nil when Clikgate names none.
	Approver *Person
	// Documents are the canonical text of each document: 1 to 10.
	Documents []string
	// Info is for people to read (the message's name), as Clikgate sent it; an empty map when there is none.
	Info map[string]any
	// Approvals are approval tokens handed in by the organisation's review page.
	Approvals []string
	// SignerState is what the signer returned with an earlier `held` answer to this request, or nil.
	SignerState *string
	// Renews is what a renewal brings with it, or nil when the request brought none, or one that doesn't read.
	Renews *Renews
	// Withdraws is what a withdrawal brings with it: the message it takes away, as it was signed, and its
	// signatures (one document). Nil when the request brought none, or one that doesn't read.
	Withdraws *Renews
}

// Renews is what a renewal brings with it: the documents it renews, as they were signed, and their signatures.
// Documents[i] is what the request's Documents[i] renews; Signatures[i] are signatures of it.
type Renews struct {
	Documents  []string
	Signatures [][]sigcore.Signature
}

// MaxRenewedSignatures is the most signatures of one renewed document a signer looks at.
const MaxRenewedSignatures = 8

// ReadRenews reads `renews` of a request with count documents. Anything but the shape it must have is nil: what
// a renewal brings is never a reason to refuse it, and a request without it is an ordinary one.
//
//	renews := ReadRenews(object["renews"], len(documents))
func ReadRenews(value any, count int) *Renews {
	object, ok := value.(map[string]any)
	if !ok {
		return nil
	}
	documents, ok := object["documents"].([]any)
	if !ok || len(documents) != count {
		return nil
	}
	signatures, ok := object["signatures"].([]any)
	if !ok || len(signatures) != count {
		return nil
	}
	out := &Renews{Documents: make([]string, count), Signatures: make([][]sigcore.Signature, count)}
	for i := range documents {
		text, ok := documents[i].(string)
		if !ok {
			return nil
		}
		list, ok := signatures[i].([]any)
		if !ok || len(list) < 1 || len(list) > MaxRenewedSignatures {
			return nil
		}
		read := make([]sigcore.Signature, len(list))
		for j, item := range list {
			entry, ok := item.(map[string]any)
			if !ok {
				return nil
			}
			kid, isKid := entry["kid"].(string)
			sig, isSig := entry["sig"].(string)
			if !isKid || !isSig {
				return nil
			}
			read[j] = sigcore.Signature{KID: kid, Sig: sig}
		}
		out.Documents[i] = text
		out.Signatures[i] = read
	}
	return out
}

// SignerInfo is what signed: versions, the mode and which settings. Nothing secret.
type SignerInfo struct {
	Core string `json:"core"`
	SDK  string `json:"sdk"`
	// Mode is rules, approval or automatic.
	Mode RulesMode `json:"mode"`
	// Rules is `built-in`, or `sha256:<hex>` of the settings.
	Rules string `json:"rules"`
	// Tables is the Unicode version and the version of the tables the text rules use: `18.0.0-3`.
	Tables string `json:"tables"`
}

// Hold says why a request waits.
type Hold struct {
	// Code is "waiting_for_approval".
	Code    string `json:"code"`
	Message string `json:"message"`
	// RetryAfter is how many seconds Clikgate waits before it offers the request again.
	RetryAfter int `json:"retry_after"`
}

// The three statuses of an answer.
const (
	StatusSigned  = "signed"
	StatusRefused = "refused"
	StatusHeld    = "held"
)

// Response is the answer to a signing request (SPEC 7.2): signed, refused or held. Only the fields of its status
// are set, and only those are in its JSON, in the order the reference writes them.
type Response struct {
	Protocol int    `json:"protocol"`
	ID       string `json:"id"`
	Status   string `json:"status"`
	// Signatures (signed): Signatures[i] are the signatures of document i, one per signing key.
	Signatures [][]sigcore.Signature `json:"signatures,omitempty"`
	// SignedDocuments (signed, a preview only): the exact text that was signed for each document, which is the
	// document that was sent with its end written in.
	SignedDocuments []string `json:"signed_documents,omitempty"`
	// Reasons (refused): why, at most 20.
	Reasons []textrules.Reason `json:"reasons,omitempty"`
	// Hold and SignerState (held): why it waits, and what Clikgate sends back unchanged next time.
	Hold        *Hold      `json:"hold,omitempty"`
	SignerState string     `json:"signer_state,omitempty"`
	Signer      SignerInfo `json:"signer"`
}

// RequestRead is what reading a request gives: the request when OK, else the ID that could be read ("" when none)
// and the reason it is refused.
type RequestRead struct {
	OK      bool
	Request *Request
	ID      string
	Reason  textrules.Reason
}

var (
	roleShape   = regexp.MustCompile(`^[a-z][a-z0-9_]{0,39}$`)
	prefixShape = regexp.MustCompile(`^[A-Za-z0-9_]{1,40}$`)
	digitsShape = regexp.MustCompile(`^[0-9]{1,12}$`)
)

// IsEmail reports whether a text is an email address a request may carry (SPEC 7.1): 3 to 254 code points, one
// `@` with something on both sides, and no character that a log, a chat message or a page can't show as it is:
// nothing below U+0021, nothing from U+007F to U+009F, no other kind of space, and no invisible character (the
// `remove` ranges of the folding table). The tables decide, never Go's idea of a space.
//
// TypeScript: isEmail.
//
//	IsEmail("ada@payease.com") // true
//	IsEmail("ada @payease.com") // false
func IsEmail(value string) bool {
	if !utf8.ValidString(value) {
		return false
	}
	length := 0
	at := -1
	for _, codePoint := range value {
		if codePoint < 0x21 || (codePoint >= 0x7f && codePoint <= 0x9f) {
			return false
		}
		if codePoint >= 0x80 && (textrules.InRanges(codePoint, textrules.OtherSpaces) || textrules.InRanges(codePoint, textrules.FoldRemove)) {
			return false
		}
		if codePoint == '@' {
			if at >= 0 {
				return false
			}
			at = length
		}
		length++
	}
	return length <= maxEmailLength && at > 0 && at < length-1
}

func readPerson(value any) (Person, bool) {
	object, ok := value.(map[string]any)
	if !ok {
		return Person{}, false
	}
	kind, _ := object["type"].(string)
	if kind != "user" && kind != "api_key" {
		return Person{}, false
	}
	person := Person{Type: kind}
	if id, has := object["id"]; has {
		text, ok := id.(string)
		if !ok || !idShape.MatchString(text) {
			return Person{}, false
		}
		person.ID = text
	}
	if kind == "user" {
		// Printable characters only: an email goes into logs, chat messages and pages
		email, ok := object["email"].(string)
		if !ok || !IsEmail(email) {
			return Person{}, false
		}
		role, ok := object["role"].(string)
		if !ok || !roleShape.MatchString(role) {
			return Person{}, false
		}
		person.Email, person.Role = email, role
		return person, true
	}
	prefix, ok := object["api_key_prefix"].(string)
	if !ok || !prefixShape.MatchString(prefix) {
		return Person{}, false
	}
	person.APIKeyPrefix = prefix
	return person, true
}

// IsUnicodeJSON reports whether every text in a parsed JSON value is valid Unicode, at most 64 levels below the
// top. sigcore.ParseJSON already refuses both, so this matters only for a value read some other way.
//
// TypeScript: isUnicodeJson.
//
//	IsUnicodeJSON(map[string]any{"a": "b"}) // true
func IsUnicodeJSON(value any) bool {
	return unicodeJSON(value, 0)
}

func unicodeJSON(value any, depth int) bool {
	switch v := value.(type) {
	case string:
		return utf8.ValidString(v)
	case []any:
		if depth > 64 {
			return false
		}
		for _, item := range v {
			if !unicodeJSON(item, depth+1) {
				return false
			}
		}
	case map[string]any:
		if depth > 64 {
			return false
		}
		for key, item := range v {
			if !utf8.ValidString(key) || !unicodeJSON(item, depth+1) {
				return false
			}
		}
	}
	return true
}

// jsonTime reads a time of a request: a whole number from 0 to 253402300799.
func jsonTime(value any) (int64, bool) {
	return sigcore.JSONInteger(value, 0, sigcore.MaxTime)
}

// ReadRequest reads a signing request from JSON as sigcore.ParseJSON reads it (numbers are float64). Anything
// missing or of the wrong kind is `invalid_request`; a protocol newer than this core's is `unsupported_protocol`.
//
// TypeScript: readRequest.
//
//	value, err := sigcore.ParseJSON(body)
//	read := ReadRequest(value)
//	if !read.OK { … refuse with read.ID and read.Reason … }
func ReadRequest(value any) RequestRead {
	object, isObject := value.(map[string]any)
	id := ""
	if text, ok := object["id"].(string); ok && idShape.MatchString(text) {
		id = text
	}
	invalid := RequestRead{ID: id, Reason: textrules.Reasons.InvalidRequest()}
	if !isObject || id == "" || !IsUnicodeJSON(value) {
		return invalid
	}
	if protocol, ok := object["protocol"].(float64); !ok || protocol != Protocol {
		if sigcore.IsJSONWholeNumber(object["protocol"]) && protocol > Protocol {
			return RequestRead{ID: id, Reason: textrules.Reasons.UnsupportedProtocol()}
		}
		return invalid
	}
	purpose, _ := object["purpose"].(string)
	if purpose != PurposePublish && purpose != PurposePreview && purpose != PurposeSetupCheck && purpose != PurposeSettings && purpose != PurposeWithdraw {
		return invalid
	}
	organization, ok := object["organization_id"].(string)
	if !ok || !idShape.MatchString(organization) {
		return invalid
	}
	mode, _ := object["mode"].(string)
	if mode != string(sigcore.ModeLive) && mode != string(sigcore.ModeTest) {
		return invalid
	}
	created, okCreated := jsonTime(object["created_at"])
	expires, okExpires := jsonTime(object["expires_at"])
	if !okCreated || !okExpires || created > expires {
		return invalid
	}
	publisher, ok := readPerson(object["publisher"])
	if !ok {
		return invalid
	}
	var approver *Person
	if given := object["approver"]; given != nil {
		person, ok := readPerson(given)
		if !ok {
			return invalid
		}
		approver = &person
	}
	list, ok := object["documents"].([]any)
	if !ok || len(list) < 1 || len(list) > MaxDocuments {
		return invalid
	}
	documents := make([]string, len(list))
	for i, item := range list {
		// Only the type matters here: a text that is too long is refused as a document that isn't canonical
		text, ok := item.(string)
		if !ok {
			return invalid
		}
		documents[i] = text
	}
	info := map[string]any{}
	if given, has := object["info"]; has {
		if info, ok = given.(map[string]any); !ok {
			return invalid
		}
	}
	// What Clikgate reports about the organisation's link domains is a short list of texts, or nothing
	if linkDomains := info["link_domains"]; linkDomains != nil {
		if items, ok := linkDomains.([]any); !ok || len(items) > MaxLinkDomains {
			return invalid
		}
	}
	approvals := []string{}
	if given := object["approvals"]; given != nil {
		items, ok := given.([]any)
		if !ok || len(items) > 5 {
			return invalid
		}
		for _, item := range items {
			token, ok := item.(string)
			if !ok || sigcore.CodePointLength(token) > maxTokenLength {
				return invalid
			}
			approvals = append(approvals, token)
		}
	}
	var state *string
	if given := object["signer_state"]; given != nil {
		text, ok := given.(string)
		if !ok || sigcore.CodePointLength(text) > maxTokenLength {
			return invalid
		}
		state = &text
	}
	var withdraws *Renews
	if purpose == PurposeWithdraw {
		withdraws = ReadRenews(object["withdraws"], 1)
	}
	return RequestRead{OK: true, ID: id, Request: &Request{
		Withdraws:      withdraws,
		Protocol:       Protocol,
		ID:             id,
		Purpose:        purpose,
		OrganizationID: organization,
		Mode:           sigcore.Mode(mode),
		CreatedAt:      created,
		ExpiresAt:      expires,
		Publisher:      publisher,
		Approver:       approver,
		Documents:      documents,
		Info:           info,
		Approvals:      approvals,
		SignerState:    state,
		Renews:         ReadRenews(object["renews"], len(documents)),
	}}
}

// THE ROUTE'S OWN CHECKS

// The problems a Clikgate-Signature header can have.
const (
	SignatureMissing       = "missing_signature"
	SignatureMalformed     = "malformed_signature"
	SignatureOutsideWindow = "timestamp_outside_tolerance"
	SignatureNoMatch       = "no_matching_signature"
)

// RequestSignature gives the Clikgate-Signature value for a body: `t=<unix seconds>,v1=<hex HMAC-SHA256(request
// key, "<t>." + body)>`. The key is the UTF-8 bytes of the whole request key.
//
// TypeScript: requestSignature.
//
//	header := RequestSignature(body, requestKey, time.Now().Unix())
func RequestSignature(body []byte, requestKey string, timestamp int64) string {
	t := strconv.FormatInt(timestamp, 10)
	return "t=" + t + ",v1=" + sigcore.HexEncode(sigcore.HMACSHA256([]byte(requestKey), append([]byte(t+"."), body...)))
}

// CheckRequestSignature checks the Clikgate-Signature header of a request to the signing route: the same scheme as
// Clikgate's webhooks. It returns "" when the signature is good, else why not (one of the Signature… problems).
// header is "" when the request has none. The time check, five minutes either way, can't be turned off.
//
// TypeScript: checkRequestSignature (null there is "" here).
//
//	if problem := CheckRequestSignature(body, r.Header.Get("Clikgate-Signature"), key, now); problem != "" { … }
func CheckRequestSignature(body []byte, header string, requestKey string, nowSeconds int64) string {
	// Spaces and tabs only: what may stand around a part of a header never depends on the runtime
	if sigcore.TrimSpaces(header) == "" {
		return SignatureMissing
	}
	timestamp := ""
	hasTimestamp := false
	candidates := []string{}
	for _, part := range strings.Split(header, ",") {
		trimmed := sigcore.TrimSpaces(part)
		equals := strings.IndexByte(trimmed, '=')
		if equals < 0 {
			continue
		}
		name, value := trimmed[:equals], trimmed[equals+1:]
		if name == "t" {
			timestamp, hasTimestamp = value, true
		} else if name == "v1" {
			candidates = append(candidates, value)
		}
	}
	if !hasTimestamp || !digitsShape.MatchString(timestamp) || len(candidates) == 0 {
		return SignatureMalformed
	}
	seconds, _ := strconv.ParseInt(timestamp, 10, 64)
	difference := nowSeconds - seconds
	if difference < 0 {
		difference = -difference
	}
	if difference > RouteToleranceSeconds {
		return SignatureOutsideWindow
	}
	expected := []byte(sigcore.HexEncode(sigcore.HMACSHA256([]byte(requestKey), append([]byte(timestamp+"."), body...))))
	match := false
	for _, candidate := range candidates {
		if sigcore.ConstantTimeEqual(expected, []byte(candidate)) {
			match = true
		}
	}
	if !match {
		return SignatureNoMatch
	}
	return ""
}

var (
	ipv4Shape  = regexp.MustCompile(`^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$`)
	ipv6Chars  = regexp.MustCompile(`^[0-9A-Fa-f:.]{2,45}$`)
	ipv6Group  = regexp.MustCompile(`^[0-9A-Fa-f]{1,4}$`)
	rangeWidth = regexp.MustCompile(`^[0-9]{1,3}$`)
)

// ReadIPAddress reads an IP address as bytes: 4 for IPv4, 16 for IPv6. An IPv6 address that wraps an IPv4 one
// (::ffff:a.b.c.d) comes back as IPv4. The second result is false when the text isn't an address. It is the
// reference's own reader, not net.ParseIP, so every SDK reads the same texts the same way (no leading zeros in
// IPv4, a zone after % dropped, brackets allowed).
//
// TypeScript: readIpAddress.
//
//	address, ok := ReadIPAddress("203.0.113.9") // [203 0 113 9], true
func ReadIPAddress(text string) ([]byte, bool) {
	if v4 := ipv4Shape.FindStringSubmatch(text); v4 != nil {
		out := make([]byte, 4)
		for i, part := range v4[1:] {
			value, _ := strconv.Atoi(part)
			if value > 255 || (len(part) > 1 && part[0] == '0') {
				return nil, false
			}
			out[i] = byte(value)
		}
		return out, true
	}
	address := text
	if strings.HasPrefix(address, "[") && strings.HasSuffix(address, "]") && len(address) >= 2 {
		address = address[1 : len(address)-1]
	}
	if zone := strings.IndexByte(address, '%'); zone >= 0 {
		address = address[:zone]
	}
	if !ipv6Chars.MatchString(address) {
		return nil, false
	}
	tail := []int{}
	lastColon := strings.LastIndexByte(address, ':')
	if strings.Contains(address, ".") {
		// Dots belong to an IPv4 address written after the last colon; without a colon this is no address at all
		if lastColon < 0 {
			return nil, false
		}
		embedded, ok := ReadIPAddress(address[lastColon+1:])
		if !ok || len(embedded) != 4 {
			return nil, false
		}
		tail = []int{int(embedded[0])<<8 | int(embedded[1]), int(embedded[2])<<8 | int(embedded[3])}
		// What stands before the IPv4 part: "64:ff9b::" stays as it is, "::ffff:" loses its last colon
		address = address[:lastColon+1]
		if !strings.HasSuffix(address, "::") {
			address = address[:len(address)-1]
		}
	}
	halves := strings.Split(address, "::")
	if len(halves) > 2 {
		return nil, false
	}
	groups := func(part string) ([]int, bool) {
		if part == "" {
			return []int{}, true
		}
		out := []int{}
		for _, group := range strings.Split(part, ":") {
			if !ipv6Group.MatchString(group) {
				return nil, false
			}
			value, _ := strconv.ParseInt(group, 16, 32)
			out = append(out, int(value))
		}
		return out, true
	}
	head, okHead := groups(halves[0])
	rest := []int{}
	okRest := true
	if len(halves) == 2 {
		rest, okRest = groups(halves[1])
	}
	if !okHead || !okRest {
		return nil, false
	}
	total := len(head) + len(rest) + len(tail)
	if (len(halves) == 2 && total > 7) || (len(halves) != 2 && total != 8) {
		return nil, false
	}
	all := append(append(append(append([]int{}, head...), make([]int, 8-total)...), rest...), tail...)
	bytes := make([]byte, 16)
	for index, group := range all {
		bytes[index*2] = byte(group >> 8)
		bytes[index*2+1] = byte(group & 255)
	}
	// ::ffff:a.b.c.d is the IPv4 address a.b.c.d
	mapped := bytes[10] == 255 && bytes[11] == 255
	for _, b := range bytes[:10] {
		if b != 0 {
			mapped = false
		}
	}
	if mapped {
		return bytes[12:], true
	}
	return bytes, true
}

// AddressRange is an address with the number of leading bits that must match: `203.0.113.0/24`.
type AddressRange struct {
	Address []byte
	Bits    int
}

// ReadAddressRange reads `203.0.113.0/24`, `2001:db8::/32`, or a single address. The second result is false when
// the text isn't one.
//
// TypeScript: readAddressRange.
//
//	r, ok := ReadAddressRange("203.0.113.0/24")
func ReadAddressRange(text string) (AddressRange, bool) {
	slash := strings.IndexByte(text, '/')
	addressText := text
	if slash >= 0 {
		addressText = text[:slash]
	}
	address, ok := ReadIPAddress(addressText)
	if !ok {
		return AddressRange{}, false
	}
	size := len(address) * 8
	bits := size
	if slash >= 0 {
		bits = -1
		if width := text[slash+1:]; rangeWidth.MatchString(width) {
			bits, _ = strconv.Atoi(width)
		}
	}
	if bits < 0 || bits > size {
		return AddressRange{}, false
	}
	return AddressRange{Address: address, Bits: bits}, true
}

// AddressInRange reports whether an address (as ReadIPAddress gives it) is inside a range.
//
// TypeScript: addressInRange.
//
//	AddressInRange(address, r)
func AddressInRange(address []byte, r AddressRange) bool {
	if len(address) != len(r.Address) {
		return false
	}
	for bit := 0; bit < r.Bits; bit += 8 {
		width := min(8, r.Bits-bit)
		mask := byte((0xff << (8 - width)) & 0xff)
		if address[bit>>3]&mask != r.Address[bit>>3]&mask {
			return false
		}
	}
	return true
}

// ClientAddress gives the address a request came from. With trustedProxies 0 it is the connection's own address
// (false when it is ""). With n proxies of the organisation's own in front, it is the n-th entry from the right of
// X-Forwarded-For (forwardedFor, "" when there is none); if there aren't that many entries there is no address,
// and the request is refused.
//
// TypeScript: clientAddress (null there is false here).
//
//	address, ok := ClientAddress(r.RemoteAddr host, r.Header.Get("X-Forwarded-For"), 1)
func ClientAddress(remoteAddress string, forwardedFor string, trustedProxies int) (string, bool) {
	if trustedProxies <= 0 {
		return remoteAddress, remoteAddress != ""
	}
	entries := []string{}
	for _, item := range strings.Split(forwardedFor, ",") {
		if trimmed := sigcore.TrimSpaces(item); trimmed != "" {
			entries = append(entries, trimmed)
		}
	}
	if len(entries) < trustedProxies {
		return "", false
	}
	return entries[len(entries)-trustedProxies], true
}

// AddressAllowed reports whether an address is inside one of the ranges. An address that can't be read is never
// allowed.
//
// TypeScript: addressAllowed.
//
//	AddressAllowed(address, ranges)
func AddressAllowed(address string, ranges []AddressRange) bool {
	bytes, ok := ReadIPAddress(address)
	if !ok {
		return false
	}
	for _, r := range ranges {
		if AddressInRange(bytes, r) {
			return true
		}
	}
	return false
}
