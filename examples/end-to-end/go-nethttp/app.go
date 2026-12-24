package main

import (
	"encoding/json"
	"net/http"

	"github.com/clikgate/clikgate-go"
)

// App is the backend. It keeps the Clikgate client and the reward store, so the test can look at them.
type App struct {
	Handler  http.Handler
	Clikgate *clikgate.Client
	Rewards  *RewardStore
}

// NewApp builds the app.
func NewApp(cfg Config) (*App, error) {
	// One client for the whole process: it is safe to share, and it sends queued goals in the background.
	opts := []clikgate.Option{clikgate.WithAPIKey(cfg.APIKey)}
	if cfg.BaseURL != "" {
		opts = append(opts, clikgate.WithBaseURL(cfg.BaseURL))
	}
	if cfg.IdentitySecret != "" {
		opts = append(opts, clikgate.WithIdentitySecret(cfg.IdentitySecret))
	}
	client, err := clikgate.New(opts...)
	if err != nil {
		return nil, err
	}

	users := NewUserStore()
	rewards := NewRewardStore()
	identity := NewClikgateIdentity(client, cfg.IdentitySecret != "")

	mux := http.NewServeMux()
	registerWebhookRoutes(mux, cfg.WebhookSecret, NewProcessedEvents(), rewards)
	registerAuthRoutes(mux, users, identity, client)
	registerPaymentRoutes(mux, users, client, NewPaidOrders())
	registerReferralRoutes(mux, users, client, cfg.ReferralProgramID)

	// The middleware reads the Clikgate-Installation header; clikgate.InstallationFromContext gives it to a handler.
	return &App{Handler: clikgate.Middleware(client)(mux), Clikgate: client, Rewards: rewards}, nil
}

// writeJSON answers with a JSON body.
func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// errorBody is the {"error": "..."} answer.
func errorBody(code string) map[string]string { return map[string]string{"error": code} }
