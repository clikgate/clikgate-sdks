package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"sync"

	"github.com/clikgate/clikgate-go"
)

// PaystackVerifyResponse is the part of Paystack's verify response this sample reads.
type PaystackVerifyResponse struct {
	Status bool `json:"status"`
	Data   struct {
		Status    string         `json:"status"`
		Reference string         `json:"reference"`
		Amount    int64          `json:"amount"`
		Currency  string         `json:"currency"`
		PaidAt    string         `json:"paid_at"`
		Metadata  map[string]any `json:"metadata"`
	} `json:"data"`
}

// verifyWithPaystack is your server's own check with Paystack. Stubbed in the sample: it answers like a successful
// GET https://api.paystack.co/transaction/verify/{reference} for ₦7,500, so the sample runs without a Paystack
// account. In your app, make that request with your Paystack secret key and return the parsed JSON body.
func verifyWithPaystack(_ context.Context, reference string) (PaystackVerifyResponse, error) {
	var verify PaystackVerifyResponse
	verify.Status = true
	verify.Data.Status = "success"
	verify.Data.Reference = reference
	verify.Data.Amount = 750000
	verify.Data.Currency = "NGN"
	verify.Data.PaidAt = "2026-11-20T10:15:00.000Z"
	verify.Data.Metadata = map[string]any{}
	return verify, nil
}

// PaidOrders holds which user each payment reference belongs to, and that its order was given. The sample has no
// orders, so the first user to confirm a reference owns it. In your app: your orders table. Look the order up by the
// reference, check that it is the signed-in user's and that the amount and currency the gateway confirms are the
// order's, and mark it fulfilled in the same transaction (a unique key on the reference makes "once" hold when two
// requests race).
type PaidOrders struct {
	mu              sync.Mutex
	userByReference map[string]string
}

// NewPaidOrders makes an empty store.
func NewPaidOrders() *PaidOrders { return &PaidOrders{userByReference: map[string]string{}} }

// Claim is "new" the first time, "given" when this user's order was already given, and "not_yours" for another
// user's reference.
func (p *PaidOrders) Claim(reference, userID string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	owner, taken := p.userByReference[reference]
	switch {
	case !taken:
		p.userByReference[reference] = userID
		return "new"
	case owner == userID:
		return "given"
	default:
		return "not_yours"
	}
}

// registerPaymentRoutes adds the payment confirmation. The app reports the payment as a Payment goal (provider and
// reference). Your server confirms it here, after its own check with the gateway, so Clikgate counts the confirmed
// amount, never an amount sent from the app.
func registerPaymentRoutes(mux *http.ServeMux, users *UserStore, client *clikgate.Client, orders *PaidOrders) {
	mux.HandleFunc("POST /payments/paystack/confirm", func(w http.ResponseWriter, r *http.Request) {
		user, ok := signedInUser(r, users)
		if !ok {
			writeJSON(w, http.StatusUnauthorized, errorBody("not_signed_in"))
			return
		}
		var body struct {
			Reference string `json:"reference"`
		}
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&body)
		// #region from-paystack
		verify, err := verifyWithPaystack(r.Context(), body.Reference) // your own check, with your Paystack key
		if err != nil || verify.Data.Status != "success" {
			writeJSON(w, http.StatusPaymentRequired, errorBody("payment_not_successful"))
			return
		}
		// The order this payment is for must be the signed-in user's, and it is given once: a reference someone else
		// paid, or one sent again, gives nothing.
		switch orders.Claim(body.Reference, user.ID) {
		case "not_yours":
			writeJSON(w, http.StatusForbidden, errorBody("not_your_payment"))
			return
		case "new":
			// ...give the customer what they paid for.
		}
		// Then pass Paystack's answer on. Only the reference, status, amount, currency, time and cg_click_id are sent:
		// never customer details. Clikgate counts a payment once, however often it is confirmed.
		if _, err := client.Payments.FromPaystack(r.Context(), verify, clikgate.PaymentHelperOptions{Goal: "order_paid"}); err != nil {
			log.Printf("Clikgate payment confirmation failed: %v", err) // the customer has paid: don't fail the request
		}
		// #endregion
		writeJSON(w, http.StatusOK, map[string]string{"status": "paid", "reference": body.Reference})
	})
}
