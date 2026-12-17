// Command go-nethttp is the backend of a mobile app with Clikgate added, using net/http and the Clikgate Go SDK.
// The routes, and what each one shows, are in the overview (../README.md).
//
//	set -a; . ./.env; set +a
//	go run .
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func main() {
	cfg, err := LoadConfig()
	if err != nil {
		log.Fatal(err)
	}
	app, err := NewApp(cfg)
	if err != nil {
		log.Fatal(err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	server := &http.Server{Addr: ":" + cfg.Port, Handler: app.Handler, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		log.Printf("Listening on http://localhost:%s", cfg.Port)
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	}()

	<-ctx.Done()
	shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = server.Shutdown(shutdown)
	// Send any goals still queued before the process exits.
	if err := app.Clikgate.Close(shutdown); err != nil {
		log.Printf("Clikgate close: %v", err)
	}
}
