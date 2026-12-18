package main

import (
	"encoding/json"
	"log"
	"net/http"
	"strings"

	"github.com/clikgate/clikgate-go"
)

// signedInUser resolves "Authorization: Bearer <access token>" to the signed-in user. It stands in for your real
// authentication. Everything Clikgate needs about the user comes from here, never from the request body.
func signedInUser(r *http.Request, users *UserStore) (AppUser, bool) {
	accessToken, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		return AppUser{}, false
	}
	return users.FindBySession(accessToken)
}

type credentials struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

// registerAuthRoutes adds sign-up, sign-in and "current user": the three responses that tell the app who is signed
// in.
func registerAuthRoutes(mux *http.ServeMux, users *UserStore, identity *ClikgateIdentity, client *clikgate.Client) {
	// Every response that says who is signed in carries the token (null without an identity secret).
	session := func(w http.ResponseWriter, status int, user AppUser) {
		token, err := identity.IdentityToken(user)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, errorBody("identity_token_failed"))
			return
		}
		writeJSON(w, status, map[string]any{"user": user, "accessToken": users.StartSession(user), "clikgateIdentityToken": token})
	}

	mux.HandleFunc("POST /auth/sign-up", func(w http.ResponseWriter, r *http.Request) {
		var body credentials
		_ = json.NewDecoder(r.Body).Decode(&body)
		user, ok := users.Create(body.Email, body.Password)
		if !ok {
			writeJSON(w, http.StatusConflict, errorBody("email_taken"))
			return
		}
		identity.IdentifyInstallation(r.Context(), user)
		// #region server-goal
		// A goal only your server knows about. Goal is queued and sent in the background, and the reference (your
		// own ID for the event) makes a resend count once. An error here never fails the sign-up.
		if err := client.Goal(r.Context(), "account_opened", clikgate.GoalOptions{Reference: user.ID}); err != nil {
			log.Printf("Clikgate goal not queued: %v", err)
		}
		// #endregion
		session(w, http.StatusCreated, user)
	})

	mux.HandleFunc("POST /auth/sign-in", func(w http.ResponseWriter, r *http.Request) {
		var body credentials
		_ = json.NewDecoder(r.Body).Decode(&body)
		user, ok := users.SignIn(body.Email, body.Password)
		if !ok {
			writeJSON(w, http.StatusUnauthorized, errorBody("invalid_credentials"))
			return
		}
		identity.IdentifyInstallation(r.Context(), user) // only after your own sign-in check
		session(w, http.StatusOK, user)
	})

	// The app calls this at every open, so it gets a fresh token and Path B runs again within Clikgate's 7 days.
	mux.HandleFunc("GET /me", func(w http.ResponseWriter, r *http.Request) {
		user, ok := signedInUser(r, users)
		if !ok {
			writeJSON(w, http.StatusUnauthorized, errorBody("not_signed_in"))
			return
		}
		identity.IdentifyInstallation(r.Context(), user)
		token, err := identity.IdentityToken(user)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, errorBody("identity_token_failed"))
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"user": user, "clikgateIdentityToken": token})
	})
}
