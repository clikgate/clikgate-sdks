package clikgate

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// landing runs the middleware on one request and answers the click ID the handler saw and the cookies written.
func landing(t *testing.T, url string, headers map[string]string, opts ...MiddlewareOption) (string, []string) {
	t.Helper()
	var seen string
	r := httptest.NewRequest("GET", url, nil)
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	Middleware(nil, opts...)(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		seen = ClickIDFromContext(r.Context())
	})).ServeHTTP(w, r)
	return seen, w.Header().Values("Set-Cookie")
}

func names(cookies []string) string {
	var out []string
	for _, c := range cookies {
		out = append(out, strings.SplitN(c, "=", 2)[0])
	}
	return strings.Join(out, ",")
}

func TestMiddlewareWithoutConsentInTheEEA(t *testing.T) {
	// A visitor in Germany without the marker: the query ID is available but not kept, the cookie is not read.
	id, cookies := landing(t, "https://shop.example/?cgid="+testClickID, map[string]string{"CF-IPCountry": "DE"})
	if id != testClickID || len(cookies) != 0 {
		t.Errorf("query ID %q, cookies %v: want the ID and no cookies", id, cookies)
	}
	id, _ = landing(t, "https://shop.example/", map[string]string{"CF-IPCountry": "DE", "Cookie": "_cg_cgid=" + testClickID})
	if id != "" {
		t.Error("the cookie must not be read without consent in the EEA")
	}
}

func TestMiddlewareReadsTheCookieWithTheMarker(t *testing.T) {
	id, _ := landing(t, "https://shop.example/", map[string]string{"CF-IPCountry": "DE", "Cookie": "_cg_cgid=" + testClickID + "; _cg_ok=1"})
	if id != testClickID {
		t.Error("the marker allows the cookie")
	}
}

func TestMiddlewareConsentHook(t *testing.T) {
	banner := WithConsent(func(r *http.Request) bool {
		c, err := r.Cookie("banner")
		return err == nil && c.Value == "yes"
	})
	id, cookies := landing(t, "https://shop.example/?cgid="+testClickID, map[string]string{"CF-IPCountry": "DE", "Cookie": "banner=yes"}, banner)
	if id != testClickID || names(cookies) != "_cg_cgid,_cg_kept,_cg_ok" {
		t.Errorf("consent true: got %q, %v", id, cookies)
	}
	// Consent false in Nigeria: neither read nor written, even with the marker; the query ID is still available.
	id, _ = landing(t, "https://shop.example/", map[string]string{"CF-IPCountry": "NG", "Cookie": "_cg_cgid=" + testClickID + "; _cg_ok=1"}, banner)
	if id != "" {
		t.Error("consent false must not read the cookie")
	}
	id, cookies = landing(t, "https://shop.example/?cgid="+testClickID, map[string]string{"CF-IPCountry": "NG"}, banner)
	if id != testClickID || len(cookies) != 0 {
		t.Errorf("consent false: got %q, %v", id, cookies)
	}
	// The header is read either way.
	id, _ = landing(t, "https://shop.example/", map[string]string{"CF-IPCountry": "NG", ClickIDHeader: testClickID}, banner)
	if id != testClickID {
		t.Error("the Clikgate-Click-Id header must still be read")
	}
}

func TestMiddlewareInNigeriaAsBefore(t *testing.T) {
	id, cookies := landing(t, "https://shop.example/?cgid="+testClickID, map[string]string{"CF-IPCountry": "NG"})
	if id != testClickID || names(cookies) != "_cg_cgid,_cg_kept" {
		t.Errorf("got %q, %v", id, cookies)
	}
	id, _ = landing(t, "https://shop.example/", map[string]string{"Cookie": "_cg_cgid=" + testClickID})
	if id != testClickID {
		t.Error("with no country header the cookie is read as before")
	}
}

func TestEdgeCountryAndCookieAllowed(t *testing.T) {
	r := httptest.NewRequest("GET", "https://shop.example/", nil)
	r.Header.Set("cloudfront-viewer-country", " gb ")
	if EdgeCountry(r) != "GB" || CookieAllowed(r, nil) {
		t.Error("GB from CloudFront needs consent")
	}
	if !CookieAllowed(r, Bool(true)) || CookieAllowed(httptest.NewRequest("GET", "/", nil), Bool(false)) {
		t.Error("an explicit consent value decides")
	}
	r = httptest.NewRequest("GET", "https://shop.example/", nil)
	r.Header.Set("CF-IPCountry", "T1")
	if EdgeCountry(r) != "" || !CookieAllowed(r, nil) {
		t.Error("T1 is unknown")
	}
}

func keepOnce(t *testing.T, body string, headers map[string]string) (int, string) {
	t.Helper()
	h, err := KeepClickIDHandler(KeepOptions{})
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "https://shop.example.com/cg/keep", strings.NewReader(body))
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w.Code, names(w.Header().Values("Set-Cookie"))
}

func TestKeepWithoutAStatementFollowsTheEdgeRule(t *testing.T) {
	// An older web script sends no statement: consent is unknown, so the edge rule decides on the request.
	old := `{"click_id":"` + testClickID + `","page_click_id":"` + testClickID + `"}`
	for _, h := range []map[string]string{{}, {"CF-IPCountry": "NG"}, {"CF-IPCountry": "XX"}, {"CF-IPCountry": "DE", "Cookie": "_cg_ok=1"}} {
		if code, cookies := keepOnce(t, old, h); code != http.StatusNoContent || cookies != "_cg_cgid,_cg_kept" {
			t.Errorf("%v: %d %s, want 204 with the two cookies of before", h, code, cookies)
		}
	}
	for _, h := range []map[string]string{{"CF-IPCountry": "DE"}, {"CloudFront-Viewer-Country": "GB"}, {"X-Vercel-IP-Country": "CH", "Cookie": "_cg_ok=0"}} {
		if code, cookies := keepOnce(t, old, h); code != http.StatusBadRequest || cookies != "" {
			t.Errorf("%v: %d %s, want 400 and nothing", h, code, cookies)
		}
	}
}

func TestKeepRefusesAStatementOtherThanAllowed(t *testing.T) {
	pair := `"click_id":"` + testClickID + `","page_click_id":"` + testClickID + `"`
	for _, statement := range []string{`"denied"`, `true`, `"Allowed"`, `null`} {
		if code, cookies := keepOnce(t, "{"+pair+`,"attribution":`+statement+"}", map[string]string{"CF-IPCountry": "NG"}); code != http.StatusBadRequest || cookies != "" {
			t.Errorf("%s: %d %s", statement, code, cookies)
		}
	}
	if code, cookies := keepOnce(t, "{"+pair+`,"attribution":"allowed"}`, map[string]string{"CF-IPCountry": "DE"}); code != http.StatusNoContent || cookies != "_cg_cgid,_cg_kept,_cg_ok" {
		t.Errorf("the statement: %d %s", code, cookies)
	}
}
