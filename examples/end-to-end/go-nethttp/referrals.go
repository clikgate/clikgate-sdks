package main

import (
	"context"
	"log"
	"net/http"

	"github.com/clikgate/clikgate-go"
)

// ReferralCode is the answer of GET /me/referral.
type ReferralCode struct {
	Code string `json:"code"`
	// Link is the referrer's short link to share (null when the referrer has no link).
	Link *string `json:"link"`
}

// #region referral-code

// GetOrCreateReferralCode gets or creates a user's referrer code in your referral program. The same user always gets
// the same code, whether your backend or the app's Engage add-on asks first, so there is nothing to check before
// calling.
func GetOrCreateReferralCode(ctx context.Context, client *clikgate.Client, programID, userID string) (ReferralCode, error) {
	// Your own user ID, exactly as the app's identifyUser sends it. referrer.Created is true the first time.
	referrer, err := client.Referrals.GetOrCreateReferrer(ctx, programID, clikgate.GetOrCreateReferrerParams{CustomerID: userID})
	if err != nil {
		return ReferralCode{}, err
	}
	code := ReferralCode{Code: referrer.Code}
	if referrer.ShortURL != "" {
		code.Link = &referrer.ShortURL
	}
	return code, nil
}

// #endregion

// registerReferralRoutes adds GET /me/referral. The app calls it when the user opens "Invite friends". The user
// comes from your own session, so nobody can ask for someone else's code.
func registerReferralRoutes(mux *http.ServeMux, users *UserStore, client *clikgate.Client, programID string) {
	mux.HandleFunc("GET /me/referral", func(w http.ResponseWriter, r *http.Request) {
		user, ok := signedInUser(r, users)
		if !ok {
			writeJSON(w, http.StatusUnauthorized, errorBody("not_signed_in"))
			return
		}
		code, err := GetOrCreateReferralCode(r.Context(), client, programID, user.ID)
		if err != nil {
			log.Printf("Clikgate referrer failed: %v", err)
			writeJSON(w, http.StatusBadGateway, errorBody("referral_unavailable"))
			return
		}
		writeJSON(w, http.StatusOK, code) // {"code": "...", "link": "https://..."}
	})
}
