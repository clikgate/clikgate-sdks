package clikgate

import (
	"time"

	"github.com/clikgate/clikgate-go/api"
)

// RequestOption changes one call: pass it after a method's other arguments.
//
//	client.Goals.Send(ctx, "order_paid", opts, clikgate.WithIdempotencyKey("order-123"))
type RequestOption = api.RequestOption

// WithIdempotencyKey sets the Idempotency-Key of a POST or PATCH call, instead of a new random one.
//
//	client.Links.Create(ctx, params, clikgate.WithIdempotencyKey("campaign-42-link"))
func WithIdempotencyKey(key string) RequestOption { return api.WithIdempotencyKey(key) }

// WithRequestTimeout sets the per-attempt timeout of one call.
//
//	client.Links.Get(ctx, "lnk_…", clikgate.WithRequestTimeout(3*time.Second))
func WithRequestTimeout(d time.Duration) RequestOption { return api.WithRequestTimeout(d) }

// WithRequestMaxRetries sets how many times one call is retried.
//
//	client.Clicks.Get(ctx, clickID, clikgate.WithRequestMaxRetries(0))
func WithRequestMaxRetries(n int) RequestOption { return api.WithRequestMaxRetries(n) }
