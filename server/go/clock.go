package clikgate

import (
	"context"
	"math/rand"
	"sync"
	"time"
)

// Clock tells the time and waits. The SDK uses the real one; tests can pass their own with WithClock, so a test
// of retries runs at once instead of waiting (see "Test seams" in the README).
type Clock interface {
	// Now is the current time.
	Now() time.Time
	// Sleep waits for d, or until ctx is done (it then returns ctx.Err()).
	Sleep(ctx context.Context, d time.Duration) error
}

// systemClock is the real clock.
type systemClock struct{}

func (systemClock) Now() time.Time { return time.Now() }

func (systemClock) Sleep(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// lockedRandom is math/rand behind a lock, so many goroutines can draw from it. It is only used for the jitter of
// retry waits; idempotency keys come from crypto/rand.
type lockedRandom struct {
	mu  sync.Mutex
	rnd *rand.Rand
}

func newLockedRandom() *lockedRandom {
	return &lockedRandom{rnd: rand.New(rand.NewSource(time.Now().UnixNano()))}
}

func (l *lockedRandom) Float64() float64 {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.rnd.Float64()
}
