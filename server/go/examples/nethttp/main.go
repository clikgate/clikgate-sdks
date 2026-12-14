// Command nethttp is a small web server that shows the whole flow with net/http:
//
//  1. capture: the middleware reads the click ID (?cgid=…) and keeps it in a first-party cookie;
//  2. save: the click ID is saved with your own record;
//  3. goal: when the record reaches the goal, the server tells Clikgate;
//  4. webhook: Clikgate's webhooks are verified over the raw bytes.
//
// It also mounts /cg/keep, so the web script can ask your server to keep the click ID for 30 days (Safari).
//
//	CLIKGATE_API_KEY=cg_test_… CLIKGATE_WEBHOOK_SECRET=whsec_… go run ./examples/nethttp
//
// The same middleware works with chi (r.Use(clikgate.Middleware(client))) and gorilla/mux.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/clikgate/clikgate-go"
)

// application is your own record; here it lives in memory.
type application struct {
	ID      string `json:"id"`
	ClickID string `json:"-"`
}

// server holds the client and the records.
type server struct {
	client        *clikgate.Client
	webhookSecret string

	mu           sync.Mutex
	applications map[string]*application
}

// newHandler builds every route. It is separate from main so the example's test can run it.
func newHandler(client *clikgate.Client, webhookSecret string) (http.Handler, error) {
	s := &server{client: client, webhookSecret: webhookSecret, applications: map[string]*application{}}
	keep, err := client.ClickIDs.KeepHandler(clikgate.KeepOptions{Days: 30})
	if err != nil {
		return nil, err
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/applications", s.createApplication)
	mux.HandleFunc("/applications/approve", s.approve)
	mux.HandleFunc("POST /webhooks/clikgate", s.webhook) // Go 1.22 patterns: POST only
	mux.Handle("/cg/keep", keep)
	// 1. capture: every request goes through the middleware.
	return clikgate.Middleware(client)(mux), nil
}

// createApplication saves the click ID with a new record (2. save).
func (s *server) createApplication(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "use POST", http.StatusMethodNotAllowed)
		return
	}
	s.mu.Lock()
	app := &application{ID: fmt.Sprintf("APP-%d", 55231+len(s.applications)), ClickID: clikgate.ClickIDFromContext(r.Context())}
	s.applications[app.ID] = app
	s.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(app)
}

// approve sends the goal (3. goal). In the background mode Goal only queues it, so the request isn't slowed down.
func (s *server) approve(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	s.mu.Lock()
	app := s.applications[id]
	s.mu.Unlock()
	if app == nil {
		http.NotFound(w, r)
		return
	}
	err := s.client.Goal(r.Context(), "account_opened", clikgate.GoalOptions{
		ClickID:   app.ClickID,
		Reference: app.ID,
		Value:     "2000000",
		Currency:  "NGN",
	})
	if err != nil {
		log.Print(err) // the queue was full or the client is closing; OnError was told too
	}
	w.WriteHeader(http.StatusNoContent)
}

// webhook verifies a webhook over the exact bytes received (4. webhook).
func (s *server) webhook(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		http.Error(w, "body too large or unreadable", http.StatusRequestEntityTooLarge)
		return
	}
	event, err := clikgate.VerifyWebhook(body, r.Header.Get(clikgate.SignatureHeader), s.webhookSecret)
	if err != nil {
		var e *clikgate.Error
		if errors.As(err, &e) {
			http.Error(w, e.Code, http.StatusBadRequest)
			return
		}
		http.Error(w, "invalid", http.StatusBadRequest)
		return
	}
	if goal := event.AsGoalEvent(); goal != nil {
		log.Printf("goal %s completed (event %s)", goal.Goal, event.ID) // dedupe on event.ID
	}
	w.WriteHeader(http.StatusOK)
}

func main() {
	client, err := clikgate.New()
	if err != nil {
		log.Fatal(err)
	}
	handler, err := newHandler(client, os.Getenv("CLIKGATE_WEBHOOK_SECRET"))
	if err != nil {
		log.Fatal(err)
	}
	addr := ":8080"
	if port := strings.TrimSpace(os.Getenv("PORT")); port != "" {
		addr = ":" + port
	}
	httpServer := &http.Server{Addr: addr, Handler: handler, ReadHeaderTimeout: 10 * time.Second}

	// Stop cleanly on Ctrl-C or SIGTERM: stop taking requests, then send the goals still queued.
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(shutdownCtx)
		_ = client.Close(shutdownCtx)
	}()
	log.Printf("listening on %s", addr)
	if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
