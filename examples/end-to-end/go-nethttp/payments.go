package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"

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

// registerPaymentRoutes adds the payment confirmation. The app reports the payment as a Payment goal (provider and
// reference). Your server confirms it here, after its own check with the gateway, so Clikgate counts the confirmed
// amount, never an amount sent from the app.
func registerPaymentRoutes(mux *http.ServeMux, users *UserStore, client *clikgate.Client) {
	mux.HandleFunc("POST /payments/paystack/confirm", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := signedInUser(r, users); !ok {
			writeJSON(w, http.StatusUnauthorized, errorBody("not_signed_in"))
			return
		}
		var body struct {
			Reference string `json:"reference"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		// #region from-paystack
		verify, err := verifyWithPaystack(r.Context(), body.Reference) // your own check, with your Paystack key
		if err != nil || verify.Data.Status != "success" {
			writeJSON(w, http.StatusPaymentRequired, errorBody("payment_not_successful"))
			return
		}
		// ...give the customer what they paid for, then pass Paystack's answer on. Only the reference, status, amount,
		// currency, time and cg_click_id are sent: never customer details.
		if _, err := client.Payments.FromPaystack(r.Context(), verify, clikgate.PaymentHelperOptions{Goal: "order_paid"}); err != nil {
			log.Printf("Clikgate payment confirmation failed: %v", err) // the customer has paid: don't fail the request
		}
		// #endregion
		writeJSON(w, http.StatusOK, map[string]string{"status": "paid", "reference": body.Reference})
	})
}
