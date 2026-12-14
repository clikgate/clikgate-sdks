package clikgate

// How the client sets up message signing (server SPEC 33): it hands the signing package its request function, API
// key mode, loggers, clock and HTTP client, turns signing's configuration problems into ConfigurationErrors, starts
// the outgoing connection when keys are set, and stops it in Close. The signing code itself lives in the signing
// package and doesn't import this one.

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/clikgate/clikgate-go/signing"
)

// signingStopTimeout bounds how long Close waits for the signing connection to stop. A stop cancels the waiting
// poll at once, so this is only reached when an approval callback of the application's own doesn't return.
const signingStopTimeout = 5 * time.Second

// setUpSigning makes client.Signing. Without keys it is off: no goroutine, no connection. With keys, a key that
// can't be used is a ConfigurationError of New; otherwise the outgoing connection starts now, after the client is
// made, and Close stops it.
func (c *Client) setUpSigning(s *settings, httpClient *http.Client, random func() float64) error {
	options := signing.Options{}
	if s.signing != nil {
		options = *s.signing
	}
	connection := signing.Connection{
		Requester:     c.req,
		APIMode:       c.mode,
		Logger:        c.log.Slog(),
		StartupLogger: c.log.StartupSlog(),
		Clock:         c.clock,
		Random:        random,
		HTTPClient:    httpClient,
		SDK:           "clikgate-go/" + Version,
		Organization:  c.signingOrganization,
		ConfigError: func(code, message string) error {
			return configError(code, message, "signing")
		},
	}
	made, err := signing.New(context.Background(), options, connection)
	if err != nil {
		return err
	}
	c.Signing = made
	if !made.Enabled() {
		return nil
	}
	made.Start()
	c.closers = append(c.closers, func() {
		ctx, cancel := context.WithTimeout(context.Background(), signingStopTimeout)
		defer cancel()
		_ = made.Stop(ctx)
	})
	return nil
}

// signingOrganization is the organisation of the API key as Clikgate reports it (GET /v1/server-sdk/config), for
// a revocation notice.
func (c *Client) signingOrganization(ctx context.Context) (string, error) {
	config := c.config.get(ctx)
	if config == nil || config.OrganizationID == "" {
		return "", errors.New("the organisation of the API key is not known")
	}
	return config.OrganizationID, nil
}
