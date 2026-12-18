package main

import (
	"fmt"
	"os"
)

// Config holds the settings, read only from the environment (see .env.example).
type Config struct {
	APIKey string
	// BaseURL is only set for a local fake of the API (the test uses one); the SDK defaults to the real API.
	BaseURL string
	// IdentitySecret is optional: without it, responses carry no identity token and the app uses the installation
	// header.
	IdentitySecret string
	WebhookSecret  string
	// ReferralProgramID is one referral program ID in your configuration, never one per user.
	ReferralProgramID string
	Port              string
}

// LoadConfig reads the environment. It fails when a required variable is missing.
func LoadConfig() (Config, error) {
	cfg := Config{
		BaseURL:        os.Getenv("CLIKGATE_BASE_URL"),
		IdentitySecret: os.Getenv("CLIKGATE_IDENTITY_SECRET"),
		Port:           os.Getenv("PORT"),
	}
	if cfg.Port == "" {
		cfg.Port = "8080"
	}
	for name, field := range map[string]*string{
		"CLIKGATE_API_KEY":             &cfg.APIKey,
		"CLIKGATE_WEBHOOK_SECRET":      &cfg.WebhookSecret,
		"CLIKGATE_REFERRAL_PROGRAM_ID": &cfg.ReferralProgramID,
	} {
		*field = os.Getenv(name)
		if *field == "" {
			return Config{}, fmt.Errorf("%s is not set (see .env.example)", name)
		}
	}
	return cfg, nil
}
