package main

import (
	"context"
	"log"

	"github.com/clikgate/clikgate-go"
)

// ClikgateIdentity tells Clikgate which of your users is using the app. Two ways, and the sample shows both:
//   - Path A: an identity token in every response that says who is signed in. The app passes it to the mobile SDK.
//   - Path B: no secret. The app sends its Clikgate-Installation header, and the server calls IdentifyUser.
//
// Your app needs only one of them.
type ClikgateIdentity struct {
	clikgate      *clikgate.Client
	tokensEnabled bool
}

// NewClikgateIdentity makes the helper; tokensEnabled is whether the client has an identity secret.
func NewClikgateIdentity(client *clikgate.Client, tokensEnabled bool) *ClikgateIdentity {
	return &ClikgateIdentity{clikgate: client, tokensEnabled: tokensEnabled}
}

// #region identity-token

// IdentityToken is Path A. Signed here with the identity secret, with no network call. Always pass the date the
// account was created (never "now" at sign-in), so Clikgate can tell an existing customer from a new one. Make a new
// token for each response, never store it, and never log it. nil (JSON null) when there is no identity secret.
func (i *ClikgateIdentity) IdentityToken(user AppUser) (*string, error) {
	if !i.tokensEnabled {
		return nil, nil // no identity secret configured: the app uses Path B
	}
	token, err := i.clikgate.CreateIdentityToken(user.ID, clikgate.IdentityTokenOptions{CustomerSince: &user.CreatedAt})
	if err != nil {
		return nil, err
	}
	return &token, nil
}

// #endregion

// #region identify-installation

// IdentifyInstallation is Path B. Call it only after your own sign-in check, with the user from your own session:
// the header names the app installation, never the customer. The middleware gives nil for a missing or invalid
// header (tracking is off on that phone), and then there is nothing to do.
func (i *ClikgateIdentity) IdentifyInstallation(ctx context.Context, user AppUser) {
	installation := clikgate.InstallationFromContext(ctx)
	if installation == nil {
		return
	}
	_, err := i.clikgate.IdentifyUser(ctx, clikgate.IdentifyOptions{
		Installation:  installation,
		CustomerID:    user.ID,
		CustomerSince: clikgate.Time(user.CreatedAt),
	})
	if err != nil {
		// Never block sign-in on this: the app calls /me at its next open, which tries again.
		log.Printf("Clikgate IdentifyUser failed: %v", err)
	}
}

// #endregion
