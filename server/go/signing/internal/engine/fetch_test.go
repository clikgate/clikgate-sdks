package engine

// Ports the part of signing/test/limits.test.ts about the network: an answer has a size and a deadline.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestAnAnswerFromTheNetworkHasASizeAndADeadline(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/large":
			_, _ = w.Write([]byte(strings.Repeat("x", 200_000)))
		case "/slow":
			// A byte now and then, for ever: an idle timeout would never fire
			flusher, _ := w.(http.Flusher)
			for {
				select {
				case <-r.Context().Done():
					return
				case <-time.After(20 * time.Millisecond):
					_, _ = w.Write([]byte("x"))
					if flusher != nil {
						flusher.Flush()
					}
				}
			}
		case "/moved":
			http.Redirect(w, r, "/ok", http.StatusFound)
		default:
			_, _ = w.Write([]byte(`{"ok":true}`))
		}
	}))
	defer server.Close()
	ctx := context.Background()
	get := NewStandardFetcher()
	answer, err := get.Fetch(ctx, FetchRequest{Method: "GET", URL: server.URL + "/ok"})
	if err != nil || string(answer.Body) != `{"ok":true}` || answer.Headers["Content-Type"] != "application/json" {
		t.Errorf("mismatch in a plain answer")
	}
	if _, err := get.Fetch(ctx, FetchRequest{Method: "GET", URL: server.URL + "/large", MaxBytes: 100_000}); err == nil {
		t.Errorf("an answer over its size was taken")
	}
	if answer, err := get.Fetch(ctx, FetchRequest{Method: "GET", URL: server.URL + "/large", MaxBytes: 200_000}); err != nil || len(answer.Body) != 200_000 {
		t.Errorf("an answer of its size wasn't taken")
	}
	started := time.Now()
	if _, err := get.Fetch(ctx, FetchRequest{Method: "GET", URL: server.URL + "/slow", Timeout: 150 * time.Millisecond}); err == nil {
		t.Errorf("a slow answer was taken")
	}
	if time.Since(started) > 2*time.Second {
		t.Errorf("the deadline isn't for the whole call")
	}
	// A redirect is not followed: it is the answer
	if answer, err := get.Fetch(ctx, FetchRequest{Method: "GET", URL: server.URL + "/moved"}); err != nil || answer.Status != http.StatusFound {
		t.Errorf("a redirect was followed")
	}
}
