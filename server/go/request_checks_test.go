package clikgate_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	clikgate "github.com/clikgate/clikgate-go"
)

func refusedLocally(t *testing.T, err error, param string) {
	t.Helper()
	var e *clikgate.Error
	if !errors.As(err, &e) {
		t.Fatalf("want a clikgate error, got %v", err)
	}
	if e.Kind != clikgate.KindInvalidRequest || e.Code != "invalid_argument" || e.HTTPStatus != 0 || e.Param != param {
		t.Errorf("want invalid_argument (param %q) with no HTTP status, got kind %v code %q param %q status %d", param, e.Kind, e.Code, e.Param, e.HTTPStatus)
	}
}

func TestABadIdempotencyKeyIsRefusedBeforeAnythingIsSent(t *testing.T) {
	client, seen := newAPITestClient(t, 201, `{"object":"link","id":"lnk_1"}`)
	ctx := context.Background()
	for _, key := range []string{"two words", "line\r\nbreak", "new\nline", "tab\there", "nul\x00", "del\x7f", "café", strings.Repeat("k", 256)} {
		_, err := client.Links.Create(ctx, clikgate.Params{"destination_url": "https://example.com/a"}, clikgate.WithIdempotencyKey(key))
		refusedLocally(t, err, "idempotency_key")
	}
	if len(*seen) != 0 {
		t.Fatalf("nothing may be sent, got %d requests", len(*seen))
	}
	longest := strings.Repeat("k", 255)
	if _, err := client.Links.Create(ctx, clikgate.Params{"destination_url": "https://example.com/a"}, clikgate.WithIdempotencyKey(longest)); err != nil {
		t.Fatal(err)
	}
	if len(*seen) != 1 || (*seen)[0].idempotencyKey != longest {
		t.Error("the longest key wasn't sent as given")
	}
}

func TestADotPathIDIsRefusedBeforeAnythingIsSent(t *testing.T) {
	client, seen := newAPITestClient(t, 200, `{"object":"link","id":"lnk_1"}`)
	ctx := context.Background()
	for _, id := range []string{".", ".."} {
		_, err := client.Links.Get(ctx, id)
		refusedLocally(t, err, "id")
		_, err = client.API.AdConnections.DeleteAdConnection(ctx, id)
		refusedLocally(t, err, "")
	}
	if len(*seen) != 0 {
		t.Fatalf("nothing may be sent, got %d requests", len(*seen))
	}
	if _, err := client.Links.Get(ctx, "..."); err != nil {
		t.Fatal(err)
	}
	if len(*seen) != 1 || (*seen)[0].path != "/v1/links/..." {
		t.Error("an ID with other characters than dots alone is sent as given")
	}
}
