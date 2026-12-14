package transport

// Port of signing/src/worker.ts: the outgoing connection (SPEC 14) as one kind of leased work. The SDK's general
// lease loop (internal/lease) does the asking again, the waiting and the stopping; this file says what one ask
// sends and what is done with each request it brings back.

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"

	"github.com/clikgate/clikgate-go/internal/lease"
	"github.com/clikgate/clikgate-go/signing/internal/engine"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// KindName is the name signing is registered under in the lease loop.
const KindName = "signing"

// WorkerOptions are how a worker asks.
type WorkerOptions struct {
	// WaitSeconds is how long one poll may wait for a request (0 to 25; 0 asks and returns at once). nil: 25.
	WaitSeconds *int
	// MaxRequests is how many requests one poll may bring back (1 to 10). 0: 4.
	MaxRequests int
	// SDK names the SDK this runs in, for Clikgate's list of connected servers.
	SDK string
}

// Worker is signing's kind of leased work: it asks Clikgate for signing requests, has the signer decide each one,
// and sends the answers back. It implements lease.Kind.
type Worker struct {
	// WorkerID is a random name for this process, so Clikgate can tell servers apart. Not a secret.
	WorkerID string
	signer   *engine.Signer
	api      API
	options  WorkerOptions
}

// NewWorker makes the worker of a signer.
//
//	worker := NewWorker(signer, NewAPI(requester, sigcore.ModeLive), WorkerOptions{SDK: "clikgate-go/1.0.0"})
//	_ = loop.Register(worker)
func NewWorker(signer *engine.Signer, api API, options WorkerOptions) *Worker {
	var id [16]byte
	_, _ = rand.Read(id[:])
	return &Worker{WorkerID: hex.EncodeToString(id[:]), signer: signer, api: api, options: options}
}

// Name is "signing".
//
//	worker.Name() // "signing"
func (w *Worker) Name() string { return KindName }

// Notices are the lines the lease loop logs about the signing connection.
//
//	notices := worker.Notices()
func (w *Worker) Notices() lease.Notices {
	return lease.Notices{
		Refused:         "Clikgate signing: Clikgate refused the API key for the signing connection. Signing waits until the key works",
		RefusedCode:     "signing_connection_refused",
		Unreachable:     "Clikgate signing: Clikgate can't be reached. Publishing waits; trying again",
		UnreachableCode: "signing_connection_failed",
		TimedOut:        "Clikgate signing: the signing connection's calls to Clikgate time out before an answer comes. Publishing waits; trying again",
		TimedOutCode:    "signing_connection_timeout",
	}
}

// Modes are the modes this worker can sign for: those it has keys for, and with a test API key only Test.
//
//	worker.Modes() // [live test]
func (w *Worker) Modes() []sigcore.Mode {
	out := []sigcore.Mode{}
	if w.api.Mode() == sigcore.ModeLive && len(w.signer.SigningKeys(sigcore.ModeLive)) > 0 {
		out = append(out, sigcore.ModeLive)
	}
	if len(w.signer.SigningKeys(sigcore.ModeTest)) > 0 {
		out = append(out, sigcore.ModeTest)
	}
	return out
}

// HoldsLiveKeyWithTestAPIKey reports the set-up that takes Test requests only although a live key is loaded: the
// SDK warns about it when it starts.
//
//	if worker.HoldsLiveKeyWithTestAPIKey() { … log signing_test_api_key … }
func (w *Worker) HoldsLiveKeyWithTestAPIKey() bool {
	return w.api.Mode() == sigcore.ModeTest && len(w.signer.SigningKeys(sigcore.ModeLive)) > 0
}

func (w *Worker) maxRequests() int {
	n := w.options.MaxRequests
	if n == 0 {
		n = 4
	}
	return max(1, min(10, n))
}

// Body is what the next lease call sends.
//
//	body := worker.Body()
func (w *Worker) Body() LeaseBody {
	wait := 25
	if w.options.WaitSeconds != nil {
		wait = max(0, min(25, *w.options.WaitSeconds))
	}
	sdk := w.options.SDK
	if sdk == "" {
		sdk = "clikgate-signing/" + engine.CoreVersion
	}
	status := w.signer.Status()
	keys := []LeaseKey{}
	for _, key := range status.Keys {
		if !key.Revoked {
			keys = append(keys, LeaseKey{KID: key.KeyID, Role: key.Role})
		}
	}
	return LeaseBody{
		Protocol:    engine.Protocol,
		WorkerID:    w.WorkerID,
		WaitSeconds: wait,
		MaxRequests: w.maxRequests(),
		Modes:       w.Modes(),
		Keys:        keys,
		Signer:      engine.SignerInfo{Core: engine.CoreVersion, SDK: sdk, Mode: engine.RulesMode(status.Mode), Rules: status.RulesDigest, Tables: status.Tables},
	}
}

// Lease asks for requests, once. It notes the key IDs Clikgate says are revoked, and returns at most as many
// requests as it asked for. lease.ErrIdle: there is no mode to ask for.
//
//	items, err := worker.Lease(ctx)
func (w *Worker) Lease(ctx context.Context) ([]lease.Item, error) {
	body := w.Body()
	if len(body.Modes) == 0 {
		return nil, lease.ErrIdle
	}
	answer, err := w.api.Lease(ctx, body)
	if err != nil {
		return nil, err
	}
	w.signer.NoteRevoked(answer.RevokedKeyIDs)
	items := []lease.Item{}
	// At most what was asked for: a poll never costs more than its requests
	for _, leased := range answer.Requests {
		if len(items) == body.MaxRequests {
			break
		}
		items = append(items, lease.Item{Kind: KindName, LeaseID: leased.LeaseID, Payload: leased})
	}
	return items, nil
}

// Handle decides one leased request and sends the answer. A key that can't sign (a key vault that is down) sends
// nothing: Clikgate offers the request again when the lease runs out.
//
//	worker.Handle(ctx, item)
func (w *Worker) Handle(ctx context.Context, item lease.Item) {
	leased, ok := item.Payload.(LeasedRequest)
	if !ok {
		return
	}
	err := w.answer(ctx, leased)
	switch {
	case err == nil:
	case ctx.Err() != nil:
		// The lease loop ends a request's ctx only when its Stop ran out of time
		w.signer.Logger().Warn("Clikgate signing: the server stopped before a request in hand was answered; Clikgate will offer it again", engine.Fields{"code": "signing_result_not_sent"})
	default:
		w.signer.Logger().Warn("Clikgate signing: an answer couldn't be sent; Clikgate will offer the request again", engine.Fields{"code": "signing_result_failed"})
	}
}

// PollOnce asks once and handles what it is given, one request after another. It returns how many requests it
// was given. The lease loop does the same with its own pacing; this is for tests and for a worker command.
//
//	given, err := worker.PollOnce(ctx)
func (w *Worker) PollOnce(ctx context.Context) (int, error) {
	items, err := w.Lease(ctx)
	if errors.Is(err, lease.ErrIdle) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	for _, item := range items {
		w.Handle(ctx, item)
	}
	return len(items), nil
}

func (w *Worker) answer(ctx context.Context, leased LeasedRequest) error {
	// Only the modes this server's API key covers: Clikgate is told which they are, and isn't taken at its word.
	// (Whether a key is loaded for the mode is the signer's own answer: no_key_for_mode, signing_key_revoked.)
	modes := []sigcore.Mode{sigcore.ModeTest}
	if w.api.Mode() == sigcore.ModeLive {
		modes = []sigcore.Mode{sigcore.ModeLive, sigcore.ModeTest}
	}
	response, err := w.signer.Handle(ctx, leased.Request, engine.HandleOptions{Modes: modes})
	if err != nil {
		return err
	}
	taken, err := w.api.Result(ctx, response.ID, leased.LeaseID, response)
	if err != nil {
		return err
	}
	logger := w.signer.Logger()
	switch taken {
	case ResultAccepted:
	case ResultSignatureRejected:
		logger.Error("Clikgate signing: Clikgate didn't accept this server's signature. The public keys in Settings › Signing don't match the keys loaded here", engine.Fields{"code": "signing_signature_rejected", "request_id": response.ID})
	case ResultKeyRevoked:
		logger.Error("Clikgate signing: this server signed with a revoked key. Put the backup key in CLIKGATE_SIGNING_KEY (or signing.key) here", engine.Fields{"code": "signing_key_revoked", "request_id": response.ID})
	default:
		// Another server answered first, or this one was too slow: nothing to do
		logger.Debug("Clikgate signing: request "+response.ID+" was already answered ("+string(taken)+")", engine.Fields{"code": "signing_result_not_needed"})
	}
	return nil
}
