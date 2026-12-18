package clikgate

import (
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// Click IDs (SPEC 13). When someone clicks a Clikgate link, the landing page URL carries a click ID
// (?cgid=clk_…). Keep it (the web script stores it in the first-party cookie _cg_cgid; your server can too) and
// send it with the goal, so Clikgate knows which click led to it.

// ClickIDHeader is the header your app or front end can use to pass the click ID to your server.
const ClickIDHeader = "Clikgate-Click-Id"

// KeptCookie is the marker cookie that tells the web script (and Context) that your server kept the click ID.
const KeptCookie = "_cg_kept"

// ConsentCookie is the marker cookie (_cg_ok=1) the web script writes next to the click ID cookie when the visitor
// allowed attribution or doesn't need to (SPEC 13.2). The /cg/keep handler and PersistWithConsent write it too.
const ConsentCookie = "_cg_ok"

// consentRegions are the default consent regions of SPEC 13.2: the EEA, the UK and Switzerland.
var consentRegions = map[string]bool{}

func init() {
	for _, c := range strings.Fields("AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB CH") {
		consentRegions[c] = true
	}
}

// countryHeaders are read in order; the first two-letter value is the visitor's country.
var countryHeaders = []string{"CF-IPCountry", "CloudFront-Viewer-Country", "X-Vercel-IP-Country"}

// EdgeCountry is the visitor's country from the CDN's header (CF-IPCountry, CloudFront-Viewer-Country, then
// X-Vercel-IP-Country), upper case, or "" when unknown (no header, XX or T1).
//
//	country := clikgate.EdgeCountry(r) // "DE"
func EdgeCountry(r *http.Request) string {
	if r == nil {
		return ""
	}
	for _, name := range countryHeaders {
		v := strings.ToUpper(strings.TrimSpace(r.Header.Get(name)))
		if len(v) == 2 && v[0] >= 'A' && v[0] <= 'Z' && v[1] >= 'A' && v[1] <= 'Z' {
			if v == "XX" || v == "T1" {
				return ""
			}
			return v
		}
	}
	return ""
}

// CookieAllowed says whether the click ID cookie may be read or written for this request (SPEC 13.2). With a
// consent value (clikgate.Bool(true) or clikgate.Bool(false)) that value decides. With nil, the edge rule: the
// cookie is used when the request carries the _cg_ok=1 marker, or when the visitor's country is unknown or outside
// the EEA, the UK and Switzerland.
//
//	if clikgate.CookieAllowed(r, nil) { … }
func CookieAllowed(r *http.Request, consent *bool) bool {
	if consent != nil {
		return *consent
	}
	if r == nil {
		return true
	}
	for _, v := range cookieValues(r.Header, ConsentCookie) {
		if v == "1" {
			return true
		}
	}
	return !consentRegions[EdgeCountry(r)]
}

const (
	defaultClickIDParam = "cgid"
	keptValue           = "s"
	defaultCookieDays   = 30
)

var clickIDPattern = regexp.MustCompile(`^clk_[0-9A-Z]{26}$`)

// IsValidClickID is true when id is a string holding a Clikgate click ID: "clk_" and 26 upper-case letters or
// digits. Anything that isn't a string is false.
//
//	clikgate.IsValidClickID("clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6") // true
func IsValidClickID(id any) bool {
	s, ok := id.(string)
	return ok && clickIDPattern.MatchString(s)
}

// CookieOptions are the options of the click ID cookie.
type CookieOptions struct {
	// Days is the cookie's lifetime in days (0 means 30).
	Days int
	// Secure adds the Secure attribute (HTTPS only). nil means: CookieHeader adds it; Persist adds it when the
	// request came over HTTPS (TLS, or X-Forwarded-Proto: https). Use clikgate.Bool(false) for plain-HTTP
	// development.
	Secure *bool
	// Domain is the cookie's domain, e.g. ".example.com" to share it with your subdomains. "" leaves it out.
	Domain string
}

// VisitorContext is what Context finds in a request: the click ID and how it was kept, plus the visitor's browser
// engine and platform (read from the User-Agent here; the User-Agent itself is never sent). Each field is a goal
// option: ApplyTo copies them into GoalOptions.
type VisitorContext struct {
	// ClickID is the click ID, or "".
	ClickID string `json:"click_id"`
	// KeptBy is server_cookie (the cookie your server set), script_cookie (the web script's cookie), form (the
	// Clikgate-Click-Id header), or "" (from the URL, or none).
	KeptBy string `json:"kept_by"`
	// BrowserEngine is webkit_ios, safari_mac, chromium, gecko or other.
	BrowserEngine string `json:"browser_engine"`
	// Platform is ios, android, macos, windows, linux or other.
	Platform string `json:"platform"`
}

// ApplyTo copies the visitor context into a goal's options.
//
//	opts := clikgate.GoalOptions{Reference: application.ID}
//	client.ClickIDs.Context(r).ApplyTo(&opts)
//	client.Goal(ctx, "account_opened", opts)
func (v VisitorContext) ApplyTo(o *GoalOptions) {
	o.ClickID = v.ClickID
	o.KeptBy = v.KeptBy
	o.BrowserEngine = v.BrowserEngine
	o.Platform = v.Platform
}

// clickIDHelpers does the work of the click ID functions for one parameter name. param is asked each time, so a
// client's helpers follow the organisation's config once it is loaded.
type clickIDHelpers struct {
	param func() string
}

// defaultClickIDs are the helpers of the package-level functions: parameter "cgid".
var defaultClickIDs = clickIDHelpers{param: func() string { return defaultClickIDParam }}

func (h clickIDHelpers) cookieName() string { return "_cg_" + h.param() }

// where says where locate found the click ID.
type where int

const (
	fromNone where = iota
	fromQuery
	fromCookie
	fromHeader
)

// locate finds the click ID: the query parameter, then the _cg_<param> cookie (when CookieAllowed), then the
// Clikgate-Click-Id header. The first valid value wins; invalid values are skipped.
func (h clickIDHelpers) locate(r *http.Request, consent *bool) (string, where) {
	if r == nil {
		return "", fromNone
	}
	param := h.param()
	if r.URL != nil {
		for _, v := range r.URL.Query()[param] {
			if IsValidClickID(v) {
				return v, fromQuery
			}
		}
	}
	if CookieAllowed(r, consent) {
		for _, v := range cookieValues(r.Header, "_cg_"+param) {
			if IsValidClickID(v) {
				return v, fromCookie
			}
		}
	}
	if v := strings.TrimSpace(r.Header.Get(ClickIDHeader)); IsValidClickID(v) {
		return v, fromHeader
	}
	return "", fromNone
}

// cookieValues reads every value of the named cookie from the Cookie headers, URL-decoded. It reads the header
// itself (instead of r.Cookie) so a value is decoded exactly as the web script and the other SDKs do.
func cookieValues(h http.Header, name string) []string {
	var out []string
	for _, line := range h.Values("Cookie") {
		for _, part := range strings.Split(line, ";") {
			eq := strings.IndexByte(part, '=')
			if eq < 0 || strings.TrimSpace(part[:eq]) != name {
				continue
			}
			v := strings.TrimSpace(part[eq+1:])
			if len(v) >= 2 && strings.HasPrefix(v, `"`) && strings.HasSuffix(v, `"`) {
				v = v[1 : len(v)-1]
			}
			if decoded, err := url.PathUnescape(v); err == nil {
				v = decoded
			}
			out = append(out, v)
		}
	}
	return out
}

func (h clickIDHelpers) cookieHeader(id string, o CookieOptions) (string, error) {
	if !IsValidClickID(id) {
		return "", localError("invalid_click_id", "That is not a Clikgate click ID (clk_ + 26 characters).", "click_id")
	}
	secure := o.Secure == nil || *o.Secure
	return cookieLine(h.cookieName()+"="+id, o.Days, o.Domain, secure), nil
}

// cookieLine writes a Set-Cookie value with the attributes in the order SPEC 13 fixes. It is not HttpOnly,
// because the web script reads it.
func cookieLine(nameValue string, days int, domain string, secure bool) string {
	if days == 0 {
		days = defaultCookieDays
	}
	parts := []string{nameValue, "Path=/", "Max-Age=" + strconv.Itoa(days*86400)}
	if domain != "" {
		parts = append(parts, "Domain="+domain)
	}
	parts = append(parts, "SameSite=Lax")
	if secure {
		parts = append(parts, "Secure")
	}
	return strings.Join(parts, "; ")
}

// requestIsHTTPS is true when the request came over HTTPS: X-Forwarded-Proto (first value) when a proxy set it,
// else the TLS connection. With no request it is true.
func requestIsHTTPS(r *http.Request) bool {
	if r == nil {
		return true
	}
	if proto := r.Header.Get("X-Forwarded-Proto"); proto != "" {
		first := strings.TrimSpace(strings.Split(proto, ",")[0])
		return strings.EqualFold(first, "https")
	}
	return r.TLS != nil
}

func (h clickIDHelpers) persist(w http.ResponseWriter, r *http.Request, id string, o CookieOptions) error {
	_, err := h.persistWithConsent(w, r, id, o, nil)
	return err
}

// persistWithConsent writes nothing when consent is false; when it is true it also writes the _cg_ok=1 marker.
func (h clickIDHelpers) persistWithConsent(w http.ResponseWriter, r *http.Request, id string, o CookieOptions, consent *bool) (bool, error) {
	if consent != nil && !*consent {
		return false, nil
	}
	secure := requestIsHTTPS(r)
	if o.Secure != nil {
		secure = *o.Secure
	}
	o.Secure = &secure
	line, err := h.cookieHeader(id, o)
	if err != nil {
		return false, err
	}
	w.Header().Add("Set-Cookie", line)
	w.Header().Add("Set-Cookie", cookieLine(KeptCookie+"="+keptValue, o.Days, o.Domain, secure))
	if consent != nil {
		w.Header().Add("Set-Cookie", cookieLine(ConsentCookie+"=1", o.Days, o.Domain, secure))
	}
	return true, nil
}

func (h clickIDHelpers) context(r *http.Request, consent *bool) VisitorContext {
	id, from := h.locate(r, consent)
	v := VisitorContext{ClickID: id}
	switch from {
	case fromCookie:
		v.KeptBy = "script_cookie"
		if r != nil {
			for _, k := range cookieValues(r.Header, KeptCookie) {
				if k == keptValue {
					v.KeptBy = "server_cookie"
				}
			}
		}
	case fromHeader:
		v.KeptBy = "form"
	}
	ua := ""
	if r != nil {
		ua = r.Header.Get("User-Agent")
	}
	v.BrowserEngine = browserEngineOf(ua)
	v.Platform = platformOf(ua)
	return v
}

// containsAny is true when s contains one of the words.
func containsAny(s string, words ...string) bool {
	for _, w := range words {
		if strings.Contains(s, w) {
			return true
		}
	}
	return false
}

// browserEngineOf reads the browser engine from a User-Agent (SPEC 13.1, checked in order).
func browserEngineOf(ua string) string {
	switch {
	case containsAny(ua, "iPhone", "iPad", "iPod"):
		return "webkit_ios" // every browser on iPhone uses WebKit
	case strings.Contains(ua, "Firefox/"):
		return "gecko"
	case containsAny(ua, "Chrome/", "Chromium/", "Edg/", "OPR/", "SamsungBrowser/"):
		return "chromium"
	case strings.Contains(ua, "Macintosh") && strings.Contains(ua, "Safari/") && strings.Contains(ua, "Version/"):
		return "safari_mac"
	}
	return "other"
}

// platformOf reads the platform from a User-Agent (SPEC 13.1, checked in order).
func platformOf(ua string) string {
	switch {
	case containsAny(ua, "iPhone", "iPad", "iPod"):
		return "ios"
	case strings.Contains(ua, "Android"):
		return "android"
	case containsAny(ua, "Macintosh", "Mac OS X"):
		return "macos"
	case strings.Contains(ua, "Windows"):
		return "windows"
	case containsAny(ua, "Linux", "X11"):
		return "linux"
	}
	return "other"
}

// Payment metadata (SPEC 13): the keys and containers where a payment gateway's payload may hold the click ID.
var (
	paymentKeys       = []string{"cg_click_id", "cgid", "clikgate_click_id"}
	paymentContainers = []string{"metadata", "meta", "meta_data", "note_attributes", "attributes", "custom_attributes", "customAttributes"}
)

// fromPaymentMetadata finds a click ID in a payment payload: a JSON string, raw JSON bytes, or decoded JSON
// (map[string]any).
func fromPaymentMetadata(payload any) string {
	root, ok := asObject(payload)
	if !ok {
		return ""
	}
	candidates := []map[string]any{root}
	if data, ok := root["data"].(map[string]any); ok {
		candidates = append(candidates, data)
	}
	for _, c := range candidates {
		if id := pickClickID(c, true); id != "" {
			return id
		}
		for _, name := range paymentContainers {
			v, present := c[name]
			if !present {
				continue
			}
			if m, ok := containerMap(v); ok {
				if id := pickClickID(m, true); id != "" {
					return id
				}
			}
		}
	}
	return ""
}

// asObject reads a payload as a JSON object: a string or bytes are parsed first.
func asObject(payload any) (map[string]any, bool) {
	switch p := payload.(type) {
	case string:
		v, err := decodeAny([]byte(p))
		if err != nil {
			return nil, false
		}
		payload = v
	case []byte:
		v, err := decodeAny(p)
		if err != nil {
			return nil, false
		}
		payload = v
	case Params:
		payload = map[string]any(p)
	}
	m, ok := payload.(map[string]any)
	return m, ok
}

// containerMap reads a container as a map: an object as it is, a string parsed as JSON, and a list of
// {name | key | variable_name | display_name, value} items as a map.
func containerMap(v any) (map[string]any, bool) {
	if s, ok := v.(string); ok {
		parsed, err := decodeAny([]byte(s))
		if err != nil {
			return nil, false
		}
		v = parsed
	}
	switch c := v.(type) {
	case map[string]any:
		return c, true
	case []any:
		m := map[string]any{}
		for _, item := range c {
			obj, ok := item.(map[string]any)
			if !ok {
				continue
			}
			for _, nameKey := range []string{"name", "key", "variable_name", "display_name"} {
				raw, present := obj[nameKey]
				if !present || raw == nil {
					continue
				}
				if name, ok := raw.(string); ok {
					m[name] = obj["value"]
				}
				break
			}
		}
		return m, true
	}
	return nil, false
}

// pickClickID checks the click ID keys of a container, then (once) its custom_fields list (Paystack).
func pickClickID(m map[string]any, withCustomFields bool) string {
	for _, k := range paymentKeys {
		if IsValidClickID(m[k]) {
			return m[k].(string)
		}
	}
	if withCustomFields {
		if list, ok := m["custom_fields"].([]any); ok {
			if inner, ok := containerMap(list); ok {
				return pickClickID(inner, false)
			}
		}
	}
	return ""
}

// The ClickIDs service: the same helpers with the client's click ID parameter (the WithClickIDParam option, else
// the organisation's config once loaded, else "cgid").

func (s *ClickIDsService) helpers() clickIDHelpers {
	return clickIDHelpers{param: s.c.clickIDParam}
}

// IsValid is true when id is a Clikgate click ID (see IsValidClickID).
//
//	client.ClickIDs.IsValid("clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6") // true
func (s *ClickIDsService) IsValid(id any) bool { return IsValidClickID(id) }

// ParamName is the click ID's query parameter in use ("cgid" unless set or configured).
//
//	name := client.ClickIDs.ParamName()
func (s *ClickIDsService) ParamName() string { return s.c.clickIDParam() }

// CookieName is the click ID cookie's name: "_cg_" + the parameter, the same first-party cookie the web script
// writes.
//
//	name := client.ClickIDs.CookieName() // "_cg_cgid"
func (s *ClickIDsService) CookieName() string { return s.helpers().cookieName() }

// FromRequest reads the click ID from a request: the query parameter, then the _cg_<param> cookie, then the
// Clikgate-Click-Id header. Only valid IDs are returned; "" when there is none.
//
//	clickID := client.ClickIDs.FromRequest(r) // save it with the order or application
func (s *ClickIDsService) FromRequest(r *http.Request) string {
	id, _ := s.helpers().locate(r, nil)
	return id
}

// FromRequestWithConsent is FromRequest with the visitor's consent for the click ID cookie (SPEC 13.2):
// clikgate.Bool(true) reads the cookie, clikgate.Bool(false) never does, nil applies the edge rule (as FromRequest).
// The query parameter and the Clikgate-Click-Id header are read either way.
//
//	clickID := client.ClickIDs.FromRequestWithConsent(r, clikgate.Bool(bannerAllowsMarketing(r)))
func (s *ClickIDsService) FromRequestWithConsent(r *http.Request, consent *bool) string {
	id, _ := s.helpers().locate(r, consent)
	return id
}

// CookieHeader is the Set-Cookie value that keeps the click ID: Path=/, Max-Age, SameSite=Lax, Secure (unless
// opts.Secure is false), not HttpOnly (the web script reads it). An invalid ID is an InvalidRequestError
// invalid_click_id.
//
//	line, err := client.ClickIDs.CookieHeader(clickID, clikgate.CookieOptions{Days: 30})
//	// "_cg_cgid=clk_…; Path=/; Max-Age=2592000; SameSite=Lax; Secure"
func (s *ClickIDsService) CookieHeader(id string, opts CookieOptions) (string, error) {
	return s.helpers().cookieHeader(id, opts)
}

// Persist adds the click ID cookie to the response, keeping any Set-Cookie headers already there, then the
// _cg_kept=s marker (so the web script reports kept_by: server_cookie). Call it before the response is written.
// Without opts.Secure, Secure is added when the request came over HTTPS.
//
//	if id := client.ClickIDs.FromRequest(r); id != "" {
//		client.ClickIDs.Persist(w, r, id, clikgate.CookieOptions{})
//	}
func (s *ClickIDsService) Persist(w http.ResponseWriter, r *http.Request, id string, opts CookieOptions) error {
	return s.helpers().persist(w, r, id, opts)
}

// PersistWithConsent is Persist with the visitor's consent (SPEC 13.2): clikgate.Bool(false) writes nothing and
// answers false; clikgate.Bool(true) also writes the _cg_ok=1 marker; nil writes as Persist does.
//
//	kept, err := client.ClickIDs.PersistWithConsent(w, r, clickID, clikgate.CookieOptions{}, clikgate.Bool(allowed))
func (s *ClickIDsService) PersistWithConsent(w http.ResponseWriter, r *http.Request, id string, opts CookieOptions, consent *bool) (bool, error) {
	return s.helpers().persistWithConsent(w, r, id, opts, consent)
}

// FromPaymentMetadata finds the click ID in a payment gateway's payload: Paystack metadata (and custom_fields),
// Flutterwave meta, Shopify note or cart attributes, WooCommerce order meta, or your own webhook. payload may be
// the raw JSON (a string or []byte) or decoded JSON (map[string]any). "" when there is none.
//
//	clickID := client.ClickIDs.FromPaymentMetadata(body) // body: the webhook's raw bytes
func (s *ClickIDsService) FromPaymentMetadata(payload any) string {
	return fromPaymentMetadata(payload)
}

// Context is the visitor context to send with a goal (SPEC 13.1): the click ID, how it was kept, and the
// browser engine and platform read from the User-Agent.
//
//	opts := clikgate.GoalOptions{Reference: application.ID}
//	client.ClickIDs.Context(r).ApplyTo(&opts)
func (s *ClickIDsService) Context(r *http.Request) VisitorContext { return s.helpers().context(r, nil) }

// ContextWithConsent is Context with the visitor's consent for the click ID cookie (see FromRequestWithConsent).
//
//	client.ClickIDs.ContextWithConsent(r, clikgate.Bool(allowed)).ApplyTo(&opts)
func (s *ClickIDsService) ContextWithConsent(r *http.Request, consent *bool) VisitorContext {
	return s.helpers().context(r, consent)
}

// KeepHandler is the /cg/keep handler (see KeepClickIDHandler), using this client's click ID parameter.
//
//	h, err := client.ClickIDs.KeepHandler(clikgate.KeepOptions{Days: 90})
//	if err != nil {
//		log.Fatal(err)
//	}
//	mux.Handle("/cg/keep", h)
func (s *ClickIDsService) KeepHandler(opts KeepOptions) (http.Handler, error) {
	return s.helpers().keepHandler(opts)
}

// The package-level helpers use the default parameter "cgid" and need no client.

// ClickIDFromRequest is ClickIDsService.FromRequest with the parameter "cgid".
//
//	clickID := clikgate.ClickIDFromRequest(r)
func ClickIDFromRequest(r *http.Request) string {
	id, _ := defaultClickIDs.locate(r, nil)
	return id
}

// ClickIDCookieHeader is ClickIDsService.CookieHeader with the parameter "cgid".
//
//	line, err := clikgate.ClickIDCookieHeader(clickID, clikgate.CookieOptions{})
func ClickIDCookieHeader(id string, opts CookieOptions) (string, error) {
	return defaultClickIDs.cookieHeader(id, opts)
}

// PersistClickID is ClickIDsService.Persist with the parameter "cgid".
//
//	err := clikgate.PersistClickID(w, r, clickID, clikgate.CookieOptions{})
func PersistClickID(w http.ResponseWriter, r *http.Request, id string, opts CookieOptions) error {
	return defaultClickIDs.persist(w, r, id, opts)
}

// ClickIDFromPaymentMetadata is ClickIDsService.FromPaymentMetadata (it doesn't depend on the parameter).
//
//	clickID := clikgate.ClickIDFromPaymentMetadata(body)
func ClickIDFromPaymentMetadata(payload any) string { return fromPaymentMetadata(payload) }

// ClickIDContext is ClickIDsService.Context with the parameter "cgid".
//
//	visitor := clikgate.ClickIDContext(r)
func ClickIDContext(r *http.Request) VisitorContext { return defaultClickIDs.context(r, nil) }

// KeepClickIDHandler is the /cg/keep handler with the parameter "cgid" (see ClickIDsService.KeepHandler).
//
//	h, err := clikgate.KeepClickIDHandler(clikgate.KeepOptions{})
func KeepClickIDHandler(opts KeepOptions) (http.Handler, error) {
	return defaultClickIDs.keepHandler(opts)
}
