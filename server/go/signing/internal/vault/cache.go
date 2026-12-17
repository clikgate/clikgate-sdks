package vault

// Port of cached() in signing/src/vault/shared.ts: a token or credentials, kept until shortly before they run out.

import (
	"context"
)

// tokenCache keeps one sign-in result (an access token, or AWS credentials) and asks again shortly before it runs
// out. Safe for use by several goroutines: one of them signs in while the others wait (or give up when their
// context ends). The value lives in unexported fields only, and nothing here prints it.
type tokenCache[T any] struct {
	load   func(ctx context.Context) (value T, expiresAtMillis float64, err error)
	now    func() int64
	margin float64
	// lock is a channel of one slot: taking it is sending into it, which (unlike a sync.Mutex) can be given up
	// when the context ends
	lock      chan struct{}
	held      bool
	value     T
	expiresAt float64
}

// newTokenCache makes a cache that signs in with load and asks again marginMillis before the expiry load gave.
// An expiry that isn't a number (NaN) means the value is never kept, as in the reference.
func newTokenCache[T any](s *seams, marginMillis float64, load func(ctx context.Context) (T, float64, error)) *tokenCache[T] {
	return &tokenCache[T]{load: load, now: s.nowMillis, margin: marginMillis, lock: make(chan struct{}, 1)}
}

// get gives the kept value while it is fresh, and signs in again otherwise.
func (c *tokenCache[T]) get(ctx context.Context) (T, error) {
	var zero T
	select {
	case c.lock <- struct{}{}:
	case <-ctx.Done():
		return zero, vaultError("the sign-in for the key vault was stopped")
	}
	defer func() { <-c.lock }()
	if c.held && float64(c.now()) < c.expiresAt-c.margin {
		return c.value, nil
	}
	value, expiresAt, err := c.load(ctx)
	if err != nil {
		return zero, err
	}
	c.held, c.value, c.expiresAt = true, value, expiresAt
	return value, nil
}
