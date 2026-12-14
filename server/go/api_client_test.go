package clikgate_test

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	clikgate "github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/api"
)

// seenRequest is what the test server got.
type seenRequest struct {
	method, path, query, auth, idempotencyKey, contentType, body string
}

// newAPITestClient starts a server that answers every request with status and body, and a client pointed at it.
func newAPITestClient(t *testing.T, status int, body string) (*clikgate.Client, *[]seenRequest) {
	t.Helper()
	var mu sync.Mutex
	seen := []seenRequest{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		mu.Lock()
		seen = append(seen, seenRequest{r.Method, r.URL.EscapedPath(), r.URL.RawQuery, r.Header.Get("Authorization"), r.Header.Get("Idempotency-Key"), r.Header.Get("Content-Type"), string(data)})
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	client, err := clikgate.New(
		clikgate.WithAPIKey("cg_test_conformance0000000000"),
		clikgate.WithBaseURL(srv.URL),
		clikgate.WithMaxRetries(0),
	)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close(context.Background()) })
	return client, &seen
}

func TestAPIGetThroughTheRealClient(t *testing.T) {
	client, seen := newAPITestClient(t, 200, `{"object":"list","data":[{"id":"lnk_1","attribution_window_days":30}],"has_more":false}`)
	page, err := client.API.Links.ListLinks(context.Background(), &api.ListLinksParams{
		Limit:    api.Int64(2),
		Metadata: map[string]string{"seller_id": "sel_ada"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Data) != 1 || page.Data[0].ID != "lnk_1" || page.Data[0].AttributionWindowDays != 30 {
		t.Error("the page wasn't decoded")
	}
	got := (*seen)[0]
	if got.method != "GET" || got.path != "/v1/links" || got.query != "limit=2&metadata%5Bseller_id%5D=sel_ada" {
		t.Errorf("request %s %s ? %s", got.method, got.path, got.query)
	}
	if got.auth != "Bearer cg_test_conformance0000000000" {
		t.Error("the API key wasn't sent")
	}
	if got.idempotencyKey != "" {
		t.Error("a GET has no Idempotency-Key")
	}
}

func TestAPIPostThroughTheRealClient(t *testing.T) {
	client, seen := newAPITestClient(t, 201, `{"id":"lnk_2"}`)
	link, err := client.API.Links.CreateLink(context.Background(), &api.AddLinkSchema{
		DestinationURL: api.String("https://example.com/"),
	}, clikgate.WithIdempotencyKey("create-link-1"))
	if err != nil {
		t.Fatal(err)
	}
	if link.ID != "lnk_2" {
		t.Error("the link wasn't decoded")
	}
	got := (*seen)[0]
	if got.method != "POST" || got.path != "/v1/links" {
		t.Errorf("request %s %s", got.method, got.path)
	}
	if got.body != `{"destination_url":"https://example.com/"}` || got.contentType != "application/json" {
		t.Error("the body wasn't sent as JSON with only the fields that are set")
	}
	if got.idempotencyKey != "create-link-1" {
		t.Error("the idempotency key option wasn't applied")
	}
}

func TestAPIErrorsAreTyped(t *testing.T) {
	client, _ := newAPITestClient(t, 404, `{"error":{"type":"invalid_request_error","code":"resource_missing","message":"No such link."}}`)
	_, err := client.API.Links.FetchLink(context.Background(), "lnk_missing")
	var e *clikgate.Error
	if !errors.As(err, &e) || e.HTTPStatus != 404 {
		t.Fatalf("want a *clikgate.Error with status 404, got %T", err)
	}
}

func TestGeneratedEnums(t *testing.T) {
	if clikgate.GoalKindPayment != "payment" || clikgate.GoalStatusReceived != "received" || clikgate.ProviderPaystack != "paystack" {
		t.Error("enum constants don't match the wire values")
	}
	providers := clikgate.Providers()
	if len(providers) == 0 || providers[len(providers)-1] != clikgate.ProviderCustom {
		t.Error("Providers() should list every provider, ending with custom")
	}
}
