package frameworktest

import (
	"net/http"
	"net/http/httptest"
	"testing"

	clikgate "github.com/clikgate/clikgate-go"
	"github.com/go-chi/chi/v5"
	"github.com/gorilla/mux"
)

const (
	clickID      = "clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6"
	installation = "app_01JCK8Z9V7Q4M2N6P8R0S2T4AP:0b6f4f7e-2f1c-4c8e-9a7d-3c2b1a0f9e8d"
)

// seen is what a route handler read from the request context.
type seen struct {
	clickID string
	inst    *clikgate.Installation
	param   string
}

func handler(s *seen, param func(*http.Request) string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		s.clickID = clikgate.ClickIDFromContext(r.Context())
		s.inst = clikgate.InstallationFromContext(r.Context())
		s.param = param(r)
		w.WriteHeader(http.StatusNoContent)
	}
}

func check(t *testing.T, h http.Handler, s *seen) {
	t.Helper()
	r := httptest.NewRequest("GET", "https://shop.example/products/42?cgid="+clickID, nil)
	r.Header.Set(clikgate.InstallationHeader, installation)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusNoContent {
		t.Fatalf("status %d", w.Code)
	}
	if s.clickID != clickID {
		t.Error("the click ID must reach the handler")
	}
	if s.inst == nil {
		t.Error("the installation must reach the handler")
	}
	if s.param != "42" {
		t.Error("the router's own path parameter must still work")
	}
	if len(w.Header().Values("Set-Cookie")) != 2 {
		t.Error("the click ID cookies must be set")
	}

	keep := httptest.NewRequest("GET", "https://shop.example/cg/keep", nil)
	kw := httptest.NewRecorder()
	h.ServeHTTP(kw, keep)
	if kw.Code != http.StatusMethodNotAllowed {
		t.Errorf("the keep handler must answer a GET with 405, got %d", kw.Code)
	}
}

func TestChi(t *testing.T) {
	var s seen
	keep, err := clikgate.KeepClickIDHandler(clikgate.KeepOptions{})
	if err != nil {
		t.Fatal(err)
	}
	r := chi.NewRouter()
	r.Use(clikgate.Middleware(nil))
	r.Get("/products/{id}", handler(&s, func(r *http.Request) string { return chi.URLParam(r, "id") }))
	r.Handle("/cg/keep", keep)
	check(t, r, &s)
}

func TestGorillaMux(t *testing.T) {
	var s seen
	keep, err := clikgate.KeepClickIDHandler(clikgate.KeepOptions{})
	if err != nil {
		t.Fatal(err)
	}
	r := mux.NewRouter()
	r.Use(mux.MiddlewareFunc(clikgate.Middleware(nil)))
	r.HandleFunc("/products/{id}", handler(&s, func(r *http.Request) string { return mux.Vars(r)["id"] })).Methods("GET")
	r.Handle("/cg/keep", keep)
	check(t, r, &s)
}
