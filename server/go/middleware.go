package clikgate

import (
	"context"
	"net/http"
	"sync"
)

// Middleware for net/http and the routers built on it (chi, gorilla/mux, …), SPEC 17.

// contextKey is the type of the request-context keys the middleware sets (a private type, so no other package can
// use the same keys).
type contextKey int

const (
	clickIDKey contextKey = iota
	installationKey
)

// MiddlewareOption changes the middleware.
type MiddlewareOption func(*middlewareSettings)

type middlewareSettings struct {
	persist bool
	cookie  CookieOptions
}

// WithPersist turns writing the click ID cookie on (the default) or off. When on, a click ID that arrives in the
// query string is kept in the first-party cookie ("last click wins", like the web script).
//
//	clikgate.Middleware(client, clikgate.WithPersist(false))
func WithPersist(on bool) MiddlewareOption {
	return func(s *middlewareSettings) { s.persist = on }
}

// WithCookieOptions sets the cookie the middleware writes (days, Secure, domain).
//
//	clikgate.Middleware(client, clikgate.WithCookieOptions(clikgate.CookieOptions{Days: 90, Domain: ".example.com"}))
func WithCookieOptions(o CookieOptions) MiddlewareOption {
	return func(s *middlewareSettings) { s.cookie = o }
}

// Middleware reads the click ID (query, cookie or Clikgate-Click-Id header) and the app's Clikgate-Installation
// header of every request and puts them in the request's context: read them with ClickIDFromContext and
// InstallationFromContext. A click ID that arrives in the query string is also kept in the _cg_<param> cookie.
//
// Pass the client so your organisation's click ID parameter is used (in private mode "auto" the middleware loads
// the config once in the background; it never makes a request wait for it). With a nil client it uses "cgid".
// It reads nothing else and sends nothing to Clikgate.
//
//	mux := http.NewServeMux()
//	handler := clikgate.Middleware(client)(mux)
//
//	r := chi.NewRouter()
//	r.Use(clikgate.Middleware(client))
func Middleware(client *Client, opts ...MiddlewareOption) func(http.Handler) http.Handler {
	s := middlewareSettings{persist: true}
	for _, o := range opts {
		if o != nil {
			o(&s)
		}
	}
	helpers := defaultClickIDs
	var warm sync.Once
	if client != nil {
		helpers = clickIDHelpers{param: client.clickIDParam}
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if client != nil && client.privateMode == PrivateAuto {
				// Learn the organisation's click ID parameter in the background; never blocks a request.
				warm.Do(func() { go client.config.get(context.Background()) })
			}
			id, from := helpers.locate(r)
			if id != "" && from == fromQuery && s.persist {
				_ = helpers.persist(w, r, id, s.cookie) // id is valid, so this can't fail
			}
			ctx := r.Context()
			if id != "" {
				ctx = context.WithValue(ctx, clickIDKey, id)
			}
			if inst := InstallationFromRequest(r); inst != nil {
				ctx = context.WithValue(ctx, installationKey, inst)
			}
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

// ClickIDFromContext is the click ID the middleware found for this request, or "".
//
//	func signup(w http.ResponseWriter, r *http.Request) {
//		clickID := clikgate.ClickIDFromContext(r.Context()) // save it with the application
//	}
func ClickIDFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	id, _ := ctx.Value(clickIDKey).(string)
	return id
}

// InstallationFromContext is the app installation the middleware read from the Clikgate-Installation header, or
// nil when it was missing or invalid.
//
//	if inst := clikgate.InstallationFromContext(r.Context()); inst != nil {
//		client.IdentifyUser(ctx, clikgate.IdentifyOptions{Installation: inst, CustomerID: user.ID})
//	}
func InstallationFromContext(ctx context.Context) *Installation {
	if ctx == nil {
		return nil
	}
	inst, _ := ctx.Value(installationKey).(*Installation)
	return inst
}
