package main

import (
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/clikgate/clikgate-go"
)

// maxWebhookBody is the most this route reads; Clikgate's events are far smaller.
const maxWebhookBody = 1 << 20

// registerWebhookRoutes receives Clikgate webhooks. No sign-in here: the signature check is what protects the
// route. The body is read as bytes, because the signature covers the exact bytes Clikgate sent.
func registerWebhookRoutes(mux *http.ServeMux, secret string, processedEvents *ProcessedEvents, rewards *RewardStore) {
	// #region webhook
	mux.HandleFunc("POST /webhooks/clikgate", func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxWebhookBody))
		if err != nil {
			writeJSON(w, http.StatusRequestEntityTooLarge, errorBody("body_too_large"))
			return
		}
		event, err := clikgate.VerifyWebhook(body, r.Header.Get(clikgate.SignatureHeader), secret)
		if err != nil {
			var cgErr *clikgate.Error
			if errors.Is(err, clikgate.ErrSignatureVerification) && errors.As(err, &cgErr) {
				writeJSON(w, http.StatusBadRequest, errorBody(cgErr.Code))
				return
			}
			writeJSON(w, http.StatusInternalServerError, errorBody("webhook_failed"))
			return
		}
		if !processedEvents.MarkNew(event.ID) {
			w.WriteHeader(http.StatusOK) // a repeat delivery: answer 200, do nothing
			return
		}
		if strings.HasPrefix(event.Type, "referral.") {
			HandleReferralEvent(event, rewards)
		}
		w.WriteHeader(http.StatusOK) // answer quickly; Clikgate waits up to 10 seconds
	})
	// #endregion
}

// #region referral-event

// HandleReferralEvent pays referral rewards. event.AsReferral() gives the referral: its ID, and the Referrer and
// Referee with CustomerID (your own user IDs; the referee's is "" until the app identified them).
func HandleReferralEvent(event *clikgate.WebhookEvent, rewards *RewardStore) {
	referral := event.AsReferral() // nil for an event that isn't referral.*
	if referral == nil {
		return
	}
	referrerUserID := referral.Referrer.CustomerID
	refereeUserID := referral.Referee.CustomerID

	switch event.Type {
	case clikgate.EventTypeReferralQualified:
		// Final: pay once. In production, enqueue a job here and answer the webhook straight away.
		rewards.PayOnce(referral.ID, referrerUserID, refereeUserID)
	case clikgate.EventTypeReferralDisqualified:
		rewards.MarkDisqualified(referral.ID, referrerUserID, refereeUserID) // pay nothing
	}
}

// #endregion
