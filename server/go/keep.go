package clikgate

import (
	"io"
	"net/http"
	"strings"
	"unicode/utf8"
)

// The /cg/keep route (SPEC 13.1). The web script's data-server-endpoint="/cg/keep" posts the click ID from the
// page URL to your own server, which sets the _cg_<param> cookie. Safari, and every browser on iPhone, keeps a
// click ID saved by a script for up to 7 days (sometimes less); a cookie your server sets lasts as long as you
// choose, up to the browser's limit.

// KeepOptions are the options of the /cg/keep handler.
type KeepOptions struct {
	// Days is the cookie's lifetime, 1 to 400 days (browsers keep a cookie at most 400 days). 0 means 30.
	Days int
	// Secure adds the Secure attribute. nil means true (here it is not read from the request).
	Secure *bool
	// Domain is the cookie's domain, e.g. ".example.com" to share it with your subdomains. "" leaves it out.
	Domain string
}

// keepMaxBody is the largest body the route reads.
const keepMaxBody = 1024

// keepHandler builds the /cg/keep handler. Days outside 1 to 400 is an InvalidRequestError invalid_argument.
func (h clickIDHelpers) keepHandler(opts KeepOptions) (http.Handler, error) {
	days := opts.Days
	if days == 0 {
		days = defaultCookieDays
	}
	if days < 1 || days > 400 {
		return nil, localError("invalid_argument", "days must be between 1 and 400 (browsers keep a cookie for at most 400 days).", "days")
	}
	secure := opts.Secure == nil || *opts.Secure
	cookie := CookieOptions{Days: days, Secure: &secure, Domain: opts.Domain}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		status, cookies := h.keep(r, cookie)
		header := w.Header()
		header.Set("Cache-Control", "no-store, private")
		if status == http.StatusMethodNotAllowed {
			header.Set("Allow", "POST")
		}
		for _, c := range cookies {
			header.Add("Set-Cookie", c)
		}
		w.WriteHeader(status) // every answer has an empty body
	}), nil
}

// keep decides one /cg/keep request: the status and the Set-Cookie values. It never logs or echoes the input.
func (h clickIDHelpers) keep(r *http.Request, cookie CookieOptions) (int, []string) {
	// 1. Only POST. The query string is never read.
	if r.Method != http.MethodPost {
		return http.StatusMethodNotAllowed, nil
	}
	// 2. Only from the same site: the browser's Sec-Fetch-Site, else Origin compared with this host.
	if !sameOrigin(r) {
		return http.StatusForbidden, nil
	}
	// 3. A small JSON object whose click_id and page_click_id are the same valid click ID; "attribution" is the web
	// script's consent statement (SPEC 13.2).
	id, statement, stated, ok := readKeepBody(r)
	if !ok {
		return http.StatusBadRequest, nil
	}
	// SPEC 13.2: the web script's statement that this visitor allowed attribution (or doesn't need to). Without one (a
	// script from before 13.2) consent is unknown and the edge rule decides on this request; any other value is refused.
	if stated && statement != "allowed" || !stated && !CookieAllowed(r, nil) {
		return http.StatusBadRequest, nil
	}
	// 4. The cookie name comes from configuration, never from the request.
	line, err := h.cookieHeader(id, cookie)
	if err != nil {
		return http.StatusBadRequest, nil
	}
	marker := cookieLine(KeptCookie+"="+keptValue, cookie.Days, cookie.Domain, *cookie.Secure)
	if !stated {
		return http.StatusNoContent, []string{line, marker}
	}
	consent := cookieLine(ConsentCookie+"=1", cookie.Days, cookie.Domain, *cookie.Secure)
	return http.StatusNoContent, []string{line, marker, consent}
}

// sameOrigin applies rule 2 of SPEC 13.1. When the browser sent Sec-Fetch-Site, it must be same-origin. Without
// it, Origin must be https:// or http:// followed by this request's host (the first X-Forwarded-Host when a proxy
// set one, else Host), compared without regard to case, port included.
func sameOrigin(r *http.Request) bool {
	if site, present := r.Header["Sec-Fetch-Site"]; present {
		return len(site) > 0 && strings.EqualFold(strings.TrimSpace(site[0]), "same-origin")
	}
	origin := strings.ToLower(strings.TrimSpace(r.Header.Get("Origin")))
	host := strings.ToLower(requestHost(r))
	if origin == "" || host == "" {
		return false
	}
	return origin == "https://"+host || origin == "http://"+host
}

// requestHost is the first X-Forwarded-Host value, else the Host header, else the URL's host.
func requestHost(r *http.Request) string {
	if fwd := strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Host"), ",")[0]); fwd != "" {
		return fwd
	}
	if host := strings.TrimSpace(r.Host); host != "" {
		return host
	}
	if r.URL != nil {
		return r.URL.Host
	}
	return ""
}

// readKeepBody reads at most 1024 bytes of UTF-8 JSON object and returns its click ID when click_id and
// page_click_id are the same valid click ID, plus the attribution statement: its value (a string, else "") and whether
// the body has one.
func readKeepBody(r *http.Request) (id string, statement string, stated bool, ok bool) {
	if r.Body == nil {
		return "", "", false, false
	}
	data, err := io.ReadAll(io.LimitReader(r.Body, keepMaxBody+1))
	if err != nil || len(data) > keepMaxBody || !utf8.Valid(data) {
		return "", "", false, false
	}
	var body map[string]any
	if err := decodeJSON(data, &body); err != nil || body == nil {
		return "", "", false, false
	}
	id, idOK := body["click_id"].(string)
	page, pageOK := body["page_click_id"].(string)
	if !idOK || !pageOK || !IsValidClickID(id) || id != page {
		return "", "", false, false
	}
	raw, stated := body["attribution"]
	statement, _ = raw.(string)
	return id, statement, stated, true
}
