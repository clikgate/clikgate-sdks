// Port of signing/src/address.ts (SPEC.md section 10, "Addresses"): one strict reader for web addresses, app
// paths and app links, and the patterns the rules file lists. Only a narrow, unambiguous form is accepted, so
// the signer and every phone agree on what the host, the path and the parameters of an address are. Anything
// else is refused, never repaired.

package textrules

import (
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Parameter is one `name=value` of an address.
type Parameter struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// WebAddress is a web address as it was read.
type WebAddress struct {
	Host string `json:"host"`
	// Path is the path with its leading `/`, or "" when there is none.
	Path       string      `json:"path"`
	Parameters []Parameter `json:"parameters"`
	// Fragment is what follows `#`; nil when there is no `#`.
	Fragment *string `json:"fragment"`
}

// AppPath is an app path, or the path of an app link, as it was read.
type AppPath struct {
	Segments   []string    `json:"segments"`
	Parameters []Parameter `json:"parameters"`
}

// AddressProblem says why an address can't be read: a short word for the refusal message.
type AddressProblem string

// The problems an address can have.
const (
	ProblemTooLong    AddressProblem = "too_long"
	ProblemCharacters AddressProblem = "characters"
	ProblemNotHTTPS   AddressProblem = "not_https"
	ProblemUser       AddressProblem = "user"
	ProblemPort       AddressProblem = "port"
	ProblemHost       AddressProblem = "host"
	ProblemPath       AddressProblem = "path"
	ProblemParameters AddressProblem = "parameters"
	ProblemFragment   AddressProblem = "fragment"
	ProblemScheme     AddressProblem = "scheme"
)

// Read is what reading an address gives: the value when OK is true, else the problem.
// TypeScript: Read<T> ({ ok: true, value } or { ok: false, problem }).
type Read[T any] struct {
	OK      bool
	Value   T
	Problem AddressProblem
}

func readOK[T any](value T) Read[T] { return Read[T]{OK: true, Value: value} }

func readFail[T any](problem AddressProblem) Read[T] { return Read[T]{Problem: problem} }

// MaxAddressLength is the most characters an address may have.
const MaxAddressLength = 2000

var (
	unreservedPattern  = regexp.MustCompile(`^[A-Za-z0-9._~-]+$`)
	placeholderToken   = regexp.MustCompile(`^\{[a-z_]{1,40}\}`)
	labelPattern       = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
	lastLabelPattern   = regexp.MustCompile(`^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$`)
	namePattern        = regexp.MustCompile(`^[A-Za-z0-9._~-]{1,100}$`)
	webPathChars       = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~!$&'()*+,;=:@/-"
	webValueChars      = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~!$'()*+,;:@/?-"
	appValueChars      = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~+-"
	schemePattern      = regexp.MustCompile(`^([a-z][a-z0-9+.-]{0,31})://`)
	customActionKeyPat = regexp.MustCompile(`^[a-z][a-z0-9_]{0,59}$`)
)

// isPrintableASCII reports whether every byte of a text is from `!` to `~`: no space, no control character and
// nothing outside ASCII.
func isPrintableASCII(text string) bool {
	for i := 0; i < len(text); i++ {
		if text[i] < 0x21 || text[i] > 0x7e {
			return false
		}
	}
	return true
}

// IsHost reports whether a text is a host name: lowercase ASCII labels joined by dots, at least two, the last one
// not a number. No IP addresses.
//
// TypeScript: isHost.
//
//	IsHost("payease.com") // true
func IsHost(host string) bool {
	if len(host) < 1 || len(host) > 253 {
		return false
	}
	labels := strings.Split(host, ".")
	if len(labels) < 2 {
		return false
	}
	for index, label := range labels {
		pattern := labelPattern
		if index == len(labels)-1 {
			pattern = lastLabelPattern
		}
		if !pattern.MatchString(label) {
			return false
		}
	}
	return true
}

// isHexDigit reports whether a byte is `0` to `9`, `A` to `F` or `a` to `f`.
func isHexDigit(b byte) bool {
	return (b >= '0' && b <= '9') || (b >= 'A' && b <= 'F') || (b >= 'a' && b <= 'f')
}

// component checks a piece of an address one character at a time: the characters in plain, well-formed
// percent-escapes and, with placeholders, `{name}` tokens. Escapes must decode to valid UTF-8 without control
// characters and without any of the characters in notEscaped. The text is printable ASCII (the callers checked).
func component(text, plain string, placeholders bool, notEscaped string) bool {
	var decoded []byte
	for i := 0; i < len(text); {
		char := text[i]
		switch {
		case char == '%':
			if i+2 >= len(text) || !isHexDigit(text[i+1]) || !isHexDigit(text[i+2]) {
				return false
			}
			value, _ := strconv.ParseUint(text[i+1:i+3], 16, 8)
			escaped := byte(value)
			if escaped < 0x20 || escaped == 0x7f || (escaped < 0x80 && strings.IndexByte(notEscaped, escaped) >= 0) {
				return false
			}
			decoded = append(decoded, escaped)
			i += 3
		case char == '{' && placeholders:
			match := placeholderToken.FindString(text[i:])
			if match == "" {
				return false
			}
			decoded = append(decoded, 'x')
			i += len(match)
		case strings.IndexByte(plain, char) >= 0:
			decoded = append(decoded, char)
			i++
		default:
			return false
		}
	}
	return utf8.Valid(decoded)
}

// parameters reads `name=value&name=value`: each name once, names from the unreserved characters. notEscaped
// are the characters an escape in a value may not stand for. False when the query can't be read.
func parameters(query, plainValue, notEscaped string) ([]Parameter, bool) {
	if query == "" {
		return nil, false
	}
	out := []Parameter{}
	for _, pair := range strings.Split(query, "&") {
		name, value := pair, ""
		if equals := strings.IndexByte(pair, '='); equals >= 0 {
			name, value = pair[:equals], pair[equals+1:]
		}
		if !namePattern.MatchString(name) {
			return nil, false
		}
		for _, item := range out {
			if item.Name == name {
				return nil, false
			}
		}
		if !component(value, plainValue, true, notEscaped) {
			return nil, false
		}
		out = append(out, Parameter{Name: name, Value: value})
	}
	return out, true
}

// ReadWebAddress reads a web address. Accepted: `https://` + a host name + optional `/path`, `?name=value&…` and
// `#fragment`. Refused: any other scheme, a user name or password, a port, an IP address or single-word host,
// capital letters or non-ASCII characters in the host, spaces, backslashes, control characters, `.` or `..` or
// an empty segment in the path, a repeated parameter, and anything over 2,000 characters.
//
// TypeScript: readWebAddress.
//
//	read := ReadWebAddress("https://payease.com/help?utm_source=app")
//	if !read.OK { /* read.Problem says why */ }
func ReadWebAddress(text string) Read[WebAddress] {
	// Printable ASCII only; in particular no space, control character or backslash anywhere. Checked before the
	// length, so that the length is counted of ASCII characters and is the same number in every runtime
	if !isPrintableASCII(text) || strings.Contains(text, `\`) {
		return readFail[WebAddress](ProblemCharacters)
	}
	if len(text) > MaxAddressLength {
		return readFail[WebAddress](ProblemTooLong)
	}
	if !strings.HasPrefix(text, "https://") {
		return readFail[WebAddress](ProblemNotHTTPS)
	}
	rest := text[len("https://"):]
	hostEnd := strings.IndexAny(rest, "/?#")
	authority := rest
	if hostEnd >= 0 {
		authority = rest[:hostEnd]
	}
	if strings.Contains(authority, "@") {
		return readFail[WebAddress](ProblemUser)
	}
	if strings.Contains(authority, ":") {
		return readFail[WebAddress](ProblemPort)
	}
	if !IsHost(authority) {
		return readFail[WebAddress](ProblemHost)
	}
	tail := ""
	if hostEnd >= 0 {
		tail = rest[hostEnd:]
	}
	var fragment *string
	if hash := strings.IndexByte(tail, '#'); hash >= 0 {
		value := tail[hash+1:]
		fragment = &value
		tail = tail[:hash]
		if value != "" && !unreservedPattern.MatchString(value) {
			return readFail[WebAddress](ProblemFragment)
		}
	}
	list := []Parameter{}
	if question := strings.IndexByte(tail, '?'); question >= 0 {
		parsed, ok := parameters(tail[question+1:], webValueChars, "")
		if !ok {
			return readFail[WebAddress](ProblemParameters)
		}
		list = parsed
		tail = tail[:question]
	}
	if tail != "" {
		if !component(tail, webPathChars, false, `/\.`) {
			return readFail[WebAddress](ProblemPath)
		}
		segments := strings.Split(tail, "/")
		// No empty segment but a first or last one: "//host" at the start of a path is how an open redirect is
		// written
		for index, segment := range segments {
			if segment == "." || segment == ".." || (segment == "" && index != 0 && index != len(segments)-1) {
				return readFail[WebAddress](ProblemPath)
			}
		}
	}
	return readOK(WebAddress{Host: authority, Path: tail, Parameters: list, Fragment: fragment})
}

func readPathAndQuery(text string) Read[AppPath] {
	path := text
	list := []Parameter{}
	if question := strings.IndexByte(text, '?'); question >= 0 {
		path = text[:question]
		// An app that decodes a value before it splits the query must not find a second parameter in it
		parsed, ok := parameters(text[question+1:], appValueChars, "&=#?/%")
		if !ok {
			return readFail[AppPath](ProblemParameters)
		}
		list = parsed
	}
	if !strings.HasPrefix(path, "/") {
		return readFail[AppPath](ProblemPath)
	}
	segments := []string{}
	if path != "/" {
		segments = strings.Split(path[1:], "/")
	}
	for _, segment := range segments {
		if !unreservedPattern.MatchString(segment) || segment == "." || segment == ".." {
			return readFail[AppPath](ProblemPath)
		}
	}
	return readOK(AppPath{Segments: segments, Parameters: list})
}

// ReadAppPath reads an app path: `/segment/segment?name=value&…`. Segments and names use letters, digits, `.`,
// `_`, `~`, `-`; values may also hold `+`, percent-escapes and `{placeholders}`. No empty segment, no `.` or
// `..`, no fragment, no repeated parameter, and no escape in a value that stands for `&`, `=`, `#`, `?`, `/` or
// `%`.
//
// TypeScript: readAppPath.
//
//	read := ReadAppPath("/wallet/fund?amount=5000")
//	// read.Value.Segments is ["wallet", "fund"]
func ReadAppPath(text string) Read[AppPath] {
	if !isPrintableASCII(text) || strings.Contains(text, `\`) || strings.Contains(text, "#") {
		return readFail[AppPath](ProblemCharacters)
	}
	if len(text) > MaxAddressLength {
		return readFail[AppPath](ProblemTooLong)
	}
	return readPathAndQuery(text)
}

// SchemeOf gives the scheme of `scheme://…`; false when the text doesn't start with one.
//
// TypeScript: schemeOf (null there is false here).
//
//	scheme, ok := SchemeOf("payease://wallet") // "payease", true
func SchemeOf(text string) (string, bool) {
	match := schemePattern.FindStringSubmatch(text)
	if match == nil {
		return "", false
	}
	return match[1], true
}

// ReadAppLink reads an app link `scheme://a/b?x=1` as the app path `/a/b?x=1`. The caller checks the scheme.
//
// TypeScript: readAppLink.
//
//	read := ReadAppLink("payease://wallet/fund?amount=5000")
func ReadAppLink(text string) Read[AppPath] {
	if !isPrintableASCII(text) || strings.Contains(text, `\`) || strings.Contains(text, "#") {
		return readFail[AppPath](ProblemCharacters)
	}
	if len(text) > MaxAddressLength {
		return readFail[AppPath](ProblemTooLong)
	}
	scheme, ok := SchemeOf(text)
	if !ok {
		return readFail[AppPath](ProblemScheme)
	}
	rest := text[len(scheme)+3:]
	if rest == "" || strings.HasPrefix(rest, "/") || strings.HasPrefix(rest, "?") {
		return readFail[AppPath](ProblemPath)
	}
	return readPathAndQuery("/" + rest)
}

// HTTPSAppLink is an app link in its web form, as it was read.
type HTTPSAppLink struct {
	Host string
	// Path is what the app is handed: the address after its host, `/` when nothing stands there, and `/` before
	// the parameters when only parameters do.
	Path string
	App  AppPath
}

// ReadHTTPSAppLink reads an app link in its web form, `https://host/a/b?x=1`: a page of the app, named by the
// path and parameters of the address. That path must read as an app path, so an address with a fragment, or
// with a path only a web page could have, is not an app link. The host plays no part in what is opened.
//
// TypeScript: readHttpsAppLink.
//
//	read := ReadHTTPSAppLink("https://payease.com/wallet?tab=1") // read.Value.Path is "/wallet?tab=1"
func ReadHTTPSAppLink(text string) Read[HTTPSAppLink] {
	web := ReadWebAddress(text)
	if !web.OK {
		return readFail[HTTPSAppLink](web.Problem)
	}
	if web.Value.Fragment != nil {
		return readFail[HTTPSAppLink](ProblemFragment)
	}
	rest := text[len("https://")+len(web.Value.Host):]
	path := rest
	if rest == "" {
		path = "/"
	} else if strings.HasPrefix(rest, "?") {
		path = "/" + rest
	}
	app := ReadAppPath(path)
	if !app.OK {
		return readFail[HTTPSAppLink](app.Problem)
	}
	return readOK(HTTPSAppLink{Host: web.Value.Host, Path: path, App: app.Value})
}

// DomainPattern is a listed domain: `payease.com` (that host only) or `*.payease.com` (every host under it, not
// the name itself).
type DomainPattern struct {
	Host       string
	Subdomains bool
}

// ReadDomainPattern reads a listed domain; false when it isn't one.
//
// TypeScript: readDomainPattern (null there is false here).
//
//	pattern, ok := ReadDomainPattern("*.payease.com") // {payease.com true}, true
func ReadDomainPattern(text string) (DomainPattern, bool) {
	subdomains := strings.HasPrefix(text, "*.")
	host := text
	if subdomains {
		host = text[2:]
	}
	if !IsHost(host) {
		return DomainPattern{}, false
	}
	return DomainPattern{Host: host, Subdomains: subdomains}, true
}

// DomainAllowed reports whether a host is allowed by one of the patterns.
//
// TypeScript: domainAllowed.
//
//	DomainAllowed("help.payease.com", patterns)
func DomainAllowed(host string, patterns []DomainPattern) bool {
	for _, pattern := range patterns {
		if pattern.Subdomains {
			if strings.HasSuffix(host, "."+pattern.Host) {
				return true
			}
		} else if host == pattern.Host {
			return true
		}
	}
	return false
}

// UnderDomain reports whether host is domain or a host under it.
//
// TypeScript: underDomain.
//
//	UnderDomain("go.ciz.to", "ciz.to") // true
func UnderDomain(host, domain string) bool {
	return host == domain || strings.HasSuffix(host, "."+domain)
}

// IsSharedSuffix reports whether a host is a name under which anybody can get a host of their own: a hosting
// service's domain (`vercel.app`), or a second level that a country hands out (`co.uk`, `com.ng`). A wildcard
// over one would allow every site there.
//
// TypeScript: isSharedSuffix.
//
//	IsSharedSuffix("co.uk") // true
func IsSharedSuffix(host string) bool {
	if contains(SharedSuffixes, host) {
		return true
	}
	labels := strings.Split(host, ".")
	return len(labels) == 2 && len(labels[1]) == 2 && contains(SharedSecondLevels, labels[0])
}

// IsClikgateLinkHost reports whether a host is on one of the domains Clikgate itself serves links on.
//
// TypeScript: isClikgateLinkHost.
//
//	IsClikgateLinkHost("ciz.to") // true
func IsClikgateLinkHost(host string) bool {
	for _, domain := range ClikgateLinkDomains {
		if UnderDomain(host, domain) {
			return true
		}
	}
	return false
}

// ServiceAddress is the address of a service the settings name, as it was read.
type ServiceAddress struct {
	WebAddress
	// Port is nil when the address names none.
	Port *int
}

// isLineTerminator reports whether a code point ends a line for a JavaScript regular expression: what `.` of
// the reference's pattern doesn't match.
func isLineTerminator(char rune) bool {
	return char == '\n' || char == '\r' || char == 0x2028 || char == 0x2029
}

// ReadServiceAddress reads the address of a service the settings name (an approval webhook, the review page):
// `https://`, a host, an optional port from 1 to 65535, then a path and parameters as in a web address. No user
// name, no fragment.
//
// TypeScript: readServiceAddress. Its pattern, /^(https:\/\/[^/?#:]*)(?::([0-9]{1,5}))?([/?#].*)?$/, is spelt out
// here by hand, with JavaScript's meaning of `.` (anything but a line terminator).
//
//	read := ReadServiceAddress("https://admin.payease.example:8443/approvals")
func ReadServiceAddress(text string) Read[ServiceAddress] {
	head, digits, tail, matched := splitServiceAddress(text)
	if !matched {
		whole := ReadWebAddress(text)
		if whole.OK {
			return readFail[ServiceAddress](ProblemHost)
		}
		return readFail[ServiceAddress](whole.Problem)
	}
	var port *int
	if digits != "" {
		value, _ := strconv.Atoi(digits)
		if value < 1 || value > 65535 || strings.HasPrefix(digits, "0") {
			return readFail[ServiceAddress](ProblemPort)
		}
		port = &value
	}
	read := ReadWebAddress(head + tail)
	if !read.OK {
		return readFail[ServiceAddress](read.Problem)
	}
	if read.Value.Fragment != nil {
		return readFail[ServiceAddress](ProblemFragment)
	}
	return readOK(ServiceAddress{WebAddress: read.Value, Port: port})
}

// splitServiceAddress matches `https://` and a host without `/?#:` (head), then perhaps `:` and one to five
// digits, then nothing or one of `/?#` and anything without a line terminator (tail).
func splitServiceAddress(text string) (head, digits, tail string, matched bool) {
	if !strings.HasPrefix(text, "https://") {
		return "", "", "", false
	}
	end := len("https://")
	for end < len(text) && strings.IndexByte("/?#:", text[end]) < 0 {
		end++
	}
	head = text[:end]
	rest := text[end:]
	if strings.HasPrefix(rest, ":") {
		count := 0
		for count < len(rest)-1 && count < 5 && rest[1+count] >= '0' && rest[1+count] <= '9' {
			count++
		}
		if count == 0 {
			return "", "", "", false
		}
		digits = rest[1 : 1+count]
		rest = rest[1+count:]
	}
	if rest == "" {
		return head, digits, "", true
	}
	if strings.IndexByte("/?#", rest[0]) < 0 {
		return "", "", "", false
	}
	for _, char := range rest {
		if isLineTerminator(char) {
			return "", "", "", false
		}
	}
	return head, digits, rest, true
}

// PathPattern is a listed app path: `/wallet/fund?amount=&source=`. A segment `*` stands for exactly one
// segment, a last segment `**` for one or more. Parameters are the names the path may carry (`*` for any).
type PathPattern struct {
	Segments   []string `json:"segments"`
	Parameters []string `json:"parameters"`
}

func readNames(text string) ([]string, bool) {
	if text == "*" {
		return []string{"*"}, true
	}
	names := []string{}
	for _, part := range strings.Split(text, "&") {
		name := strings.TrimSuffix(part, "=")
		if !namePattern.MatchString(name) || contains(names, name) {
			return nil, false
		}
		names = append(names, name)
	}
	return names, true
}

// ReadPathPattern reads a listed app path; false when it isn't one.
//
// TypeScript: readPathPattern (null there is false here).
//
//	pattern, ok := ReadPathPattern("/wallet/fund?amount=")
func ReadPathPattern(text string) (PathPattern, bool) {
	path := text
	names := []string{}
	if question := strings.IndexByte(text, '?'); question >= 0 {
		path = text[:question]
		var ok bool
		if names, ok = readNames(text[question+1:]); !ok {
			return PathPattern{}, false
		}
	}
	if !strings.HasPrefix(path, "/") {
		return PathPattern{}, false
	}
	segments := []string{}
	if path != "/" {
		segments = strings.Split(path[1:], "/")
	}
	for i, segment := range segments {
		if segment == "**" {
			if i != len(segments)-1 {
				return PathPattern{}, false
			}
		} else if segment != "*" && (!unreservedPattern.MatchString(segment) || segment == "." || segment == "..") {
			return PathPattern{}, false
		}
	}
	return PathPattern{Segments: segments, Parameters: names}, true
}

func pathMatches(segments []string, pattern PathPattern) bool {
	if n := len(pattern.Segments); n > 0 && pattern.Segments[n-1] == "**" {
		if len(segments) < n {
			return false
		}
	} else if len(segments) != len(pattern.Segments) {
		return false
	}
	for i, expected := range pattern.Segments {
		if expected == "**" {
			return true
		}
		if expected != "*" && expected != segments[i] {
			return false
		}
	}
	return true
}

// PathParameters gives the parameter names a path may carry, from every listed pattern it matches; false when it
// matches none. `["*"]` means any name.
//
// TypeScript: pathParameters (null there is false here).
//
//	names, ok := PathParameters([]string{"wallet", "fund"}, patterns)
func PathParameters(segments []string, patterns []PathPattern) ([]string, bool) {
	var names []string
	matched := false
	for _, pattern := range patterns {
		if !pathMatches(segments, pattern) {
			continue
		}
		if !matched {
			matched = true
			names = []string{}
		}
		for _, name := range pattern.Parameters {
			if !contains(names, name) {
				names = append(names, name)
			}
		}
	}
	return names, matched
}

// ActionPattern is a listed custom action: `open_kyc`, or `open_offer?offer_id=` with the value names it may
// carry.
type ActionPattern struct {
	Key    string   `json:"key"`
	Values []string `json:"values"`
}

// IsCustomActionKey reports whether a text is a custom action's key: a lowercase letter, then up to 59
// lowercase letters, digits and underscores. TypeScript: CUSTOM_ACTION_KEY.test.
//
//	IsCustomActionKey("open_kyc") // true
func IsCustomActionKey(text string) bool {
	return customActionKeyPat.MatchString(text)
}

// ReadActionPattern reads a listed custom action; false when it isn't one.
//
// TypeScript: readActionPattern (null there is false here).
//
//	pattern, ok := ReadActionPattern("open_offer?offer_id=") // {open_offer [offer_id]}, true
func ReadActionPattern(text string) (ActionPattern, bool) {
	key := text
	values := []string{}
	if question := strings.IndexByte(text, '?'); question >= 0 {
		key = text[:question]
		var ok bool
		if values, ok = readNames(text[question+1:]); !ok {
			return ActionPattern{}, false
		}
	}
	if !IsCustomActionKey(key) {
		return ActionPattern{}, false
	}
	return ActionPattern{Key: key, Values: values}, true
}

// DigitCount is the number of ASCII digits in a text. Seven or more in a path look like a phone or account
// number.
//
// TypeScript: digitCount.
//
//	DigitCount("/orders/08031234567") // 11
func DigitCount(text string) int {
	return len(digitsOf(text))
}
