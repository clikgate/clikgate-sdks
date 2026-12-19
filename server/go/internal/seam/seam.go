// Package seam holds what the SDK's own conformance runner needs and applications must not have: a way to run one turn
// of the messages connection and wait for it. Code outside this module can't import it.
package seam

import "context"

// PollMessages runs one turn of a client's messages connection and waits until the requests it brought are handled.
// messages is a *clikgate.MessagesService. The clikgate package sets it.
//
//	err := seam.PollMessages(ctx, client.Messages)
var PollMessages func(ctx context.Context, messages any) error
