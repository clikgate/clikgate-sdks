package clikgate

// How the client sets up message signing (server SPEC 33): it hands the signing package its request function, API
// key mode, loggers, clock and HTTP client, turns signing's configuration problems into ConfigurationErrors, and joins
// signing to the client's leased-request loop when keys are set. The client owns that loop: it makes it, starts it
// once every kind of leased work has joined, and stops it in Close. The signing code itself lives in the signing
// package and doesn't import this one.

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/clikgate/clikgate-go/internal/lease"
	"github.com/clikgate/clikgate-go/signing"
)

// leaseStopTimeout bounds how long Close waits for the leased-request loop to stop, inside Close's own deadline.
// A stop cancels the waiting poll at once and lets a request in hand finish (its result is sent), so this is only
// reached when a handler (an approval callback of the application's own) doesn't return.
const leaseStopTimeout = 5 * time.Second

// setUpLeases makes the client's leased-request loop: one loop for every kind of leased work. Each kind joins it
// (signing in setUpSigning; another kind would be one more join next to it), then startLeases starts it. With no
// kind it starts no goroutine.
func (c *Client) setUpLeases(random func() float64) {
	c.leases = lease.New(lease.Options{Logger: c.log.Slog(), Clock: c.clock, Random: random})
}

// startLeases starts the loop (one goroutine per kind that joined it) and has Close stop it, within Close's
// deadline and at most leaseStopTimeout. A loop that didn't stop in time is logged: a handler is still running.
func (c *Client) startLeases() {
	c.leases.Start()
	c.stillRunning = func() bool { return c.leases.Busy() || c.Messages.busy() }
	c.closers = append(c.closers, func(ctx context.Context) {
		ctx, cancel := context.WithTimeout(ctx, leaseStopTimeout)
		defer cancel()
		if c.leases.Stop(ctx) != nil {
			c.log.Warn(WarnLeaseStopTimeout, "Clikgate: the signing connection didn't stop before Close's deadline; a request in hand (an approval or decision callback of yours) is still running.")
		}
	})
}

// setUpSigning makes client.Signing. Without keys it is off: no goroutine, no connection. With keys, a key that
// can't be used is a ConfigurationError of New; otherwise signing joins the client's leased-request loop, which
// startLeases starts and Close stops.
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
	if err := made.Join(c.leases); err != nil {
		return configError(signing.CodeUnavailable, "Clikgate signing could not start.", "signing")
	}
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
