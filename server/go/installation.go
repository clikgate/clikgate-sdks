package clikgate

import (
	"net/http"
	"regexp"
	"strings"
)

// The Clikgate-Installation header (SPEC 24.1). The mobile SDKs give your app a value
// "<app_id>:<installation_id>" to send to your own server when the user signs in and on signed-in requests. It is
// not a secret. Pass it to IdentifyUser, so your server never needs to know which Clikgate app ID belongs to
// which platform. The header only names the app installation: the customer ID always comes from your own
// signed-in user, never from the request.

// InstallationHeader is the header name the app sends to your server.
const InstallationHeader = "Clikgate-Installation"

// installationMaxLength: longer header values are refused before they are looked at.
const installationMaxLength = 128

var installationPattern = regexp.MustCompile(`^(app_[0-9A-Z]{26}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$`)

// Installation is an app installation read from the Clikgate-Installation header.
type Installation struct {
	// AppID is the Clikgate app ID (app_…).
	AppID string `json:"app_id"`
	// InstallationID is the mobile SDK's installation ID (a lower-case UUID).
	InstallationID string `json:"installation_id"`
}

// ParseInstallationHeader reads a Clikgate-Installation header value. It returns nil for anything that isn't
// exactly "<app_id>:<installation_id>" (at most 128 characters; spaces, tabs and line breaks around it are
// ignored; the UUID must be lower case). It never fails loudly and never logs the value.
//
//	inst := clikgate.ParseInstallationHeader(r.Header.Get(clikgate.InstallationHeader))
//	if inst != nil {
//		log.Print("request from app ", inst.AppID)
//	}
func ParseInstallationHeader(v string) *Installation {
	if len(v) > installationMaxLength {
		return nil
	}
	m := installationPattern.FindStringSubmatch(strings.Trim(v, " \t\r\n\f\v"))
	if m == nil {
		return nil
	}
	return &Installation{AppID: m[1], InstallationID: m[2]}
}

// InstallationFromRequest reads the Clikgate-Installation header of a request. It returns nil when the header is
// missing, invalid, or sent more than once.
//
//	if inst := clikgate.InstallationFromRequest(r); inst != nil {
//		// after your own sign-in check:
//		client.IdentifyUser(ctx, clikgate.IdentifyOptions{Installation: inst, CustomerID: user.ID})
//	}
func InstallationFromRequest(r *http.Request) *Installation {
	if r == nil {
		return nil
	}
	values := r.Header.Values(InstallationHeader)
	if len(values) != 1 {
		return nil
	}
	return ParseInstallationHeader(values[0])
}
