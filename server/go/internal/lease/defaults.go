package lease

// The defaults a loop uses when it is given no clock and no random numbers.

import (
	"context"
	"math/rand"
	"strconv"
	"sync"
	"time"
)

// realClock is the system clock.
type realClock struct{}

func (realClock) Now() time.Time { return time.Now() }

func (realClock) Sleep(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// source is math/rand behind a lock, for the waits after failures. Nothing secret comes from it.
var source = struct {
	sync.Mutex
	rnd *rand.Rand
}{rnd: rand.New(rand.NewSource(time.Now().UnixNano()))}

func randomFloat() float64 {
	source.Lock()
	defer source.Unlock()
	return source.rnd.Float64()
}

func itoa(n int) string { return strconv.Itoa(n) }
