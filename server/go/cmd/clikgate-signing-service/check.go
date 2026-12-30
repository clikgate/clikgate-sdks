package main

// check: loads the keys (a key vault key is read from its vault) and the rules exactly as run does, prints the
// start-up line and any problem, and signs nothing. It never connects to Clikgate.

import (
	"context"
	"fmt"

	"github.com/clikgate/clikgate-go/internal/lease"
	"github.com/clikgate/clikgate-go/signing"
)

func check(ctx context.Context, d deps) int {
	c, err := readConfig(d.env)
	if err != nil {
		fmt.Fprintln(d.stderr, err.Error())
		return exitError
	}
	logger := newLogger(d.stderr, c.logFormat)
	problems := 0
	switch {
	case c.apiKeyUnreadable:
		logger.Error("CLIKGATE_API_KEY is not a server API key. Use a cg_live_… or cg_test_… key from Developers › API keys & clients.")
		problems++
	case c.apiMode == "":
		logger.Error("CLIKGATE_API_KEY is not set. The service connects out to Clikgate with your server API key.")
		problems++
	default:
		logger.Info("API key: " + c.apiMode)
	}
	c.warnIgnored(logger)

	mode := c.apiMode
	if mode == "" {
		mode = "live"
	}
	s, err := signing.New(ctx, signing.Options{Env: signingEnv(d.env), Approver: c.approver()}, signing.Connection{
		APIMode:       mode,
		Logger:        logger,
		StartupLogger: logger,
		SDK:           product,
	})
	switch {
	case err != nil:
		logger.Error(err.Error())
		problems++
	case !s.Enabled():
		logger.Error("No signing keys are set. Set CLIKGATE_SIGNING_KEY (and CLIKGATE_SIGNING_BACKUP_KEY, CLIKGATE_SIGNING_TEST_KEY), or list key vault references under \"keys\" in your rules file.")
		problems++
	default:
		// Joining a loop that is never started prints the start-up line, exactly as run does, and asks for nothing
		if err := s.Join(lease.New(lease.Options{Logger: logger})); err != nil {
			logger.Error("The signing code could not start.")
			problems++
		}
	}
	if problems > 0 {
		fmt.Fprintln(d.stdout, "Not ready: fix the problems above.")
		return exitError
	}
	fmt.Fprintln(d.stdout, "Ready: start the service with clikgate-signing-service run.")
	return exitOK
}
