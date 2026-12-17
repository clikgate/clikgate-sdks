package clikgate

import (
	"context"
	"regexp"

	"github.com/clikgate/clikgate-go/api"
)

// IdentifyOptions say who a person is, for Client.IdentifyUser. Give at least one of ClickID, an installation
// (Installation, InstallationHeader or InstallationID) and CustomerID. A field left "" or nil is not sent.
type IdentifyOptions struct {
	// ClickID is the Clikgate click ID you kept (clk_…).
	ClickID string
	// Installation is the parsed app installation, e.g. from InstallationFromContext or InstallationFromRequest.
	// It fills AppID and InstallationID. Not used when InstallationID is given.
	Installation *Installation
	// InstallationHeader is the raw Clikgate-Installation header your app sent ("<app_id>:<installation_id>"),
	// used when Installation is nil. An invalid value is ignored: never sent, never an error, never logged.
	InstallationHeader string
	// AppID is the app the installation belongs to. Optional: without it Clikgate finds the app. Only with an
	// installation.
	AppID string
	// InstallationID is the mobile SDK's installation ID, sent by your app.
	InstallationID string
	// CustomerID is your signed-in user's ID, from your own sign-in check: never read it from the request. With a
	// click or an installation, it links them to this customer. Refused in private mode.
	CustomerID string
	// Label is what your team sees instead of the click ID (1 to 80 characters; Growth plan and up). nil sends
	// nothing; clikgate.String("Ada") sets it, and clikgate.String("") clears it.
	Label *string
	// CustomerSince is when this person became your customer: "2024-03-02", RFC 3339 text, or clikgate.Time(t).
	// Needs CustomerID. Clikgate keeps the earliest date it gets. Refused in private mode.
	CustomerSince DateTime
	// CustomerSinceReplace lets CustomerSince move a wrong date later (audit-logged). By default the earliest
	// date is kept.
	CustomerSinceReplace bool
}

// PersonIdentified is the answer of IdentifyUser.
type PersonIdentified struct {
	rawObject
	Object   string `json:"object"`
	PersonID string `json:"person_id"`
	// LabelIgnored is "plan" (below Growth the label isn't stored), "lower_rank" (a label your team set was
	// kept), or nil.
	LabelIgnored *string `json:"label_ignored"`
	// CustomerSinceIgnored says why CustomerSince wasn't used: "unverified" or "invalid", or nil.
	CustomerSinceIgnored *string `json:"customer_since_ignored"`
	// CustomerIDWarning is set when the customer ID looks like an email, a phone number or a national ID: use your
	// own user ID instead.
	CustomerIDWarning *string `json:"customer_id_warning"`
}

// UnmarshalJSON reads the answer and keeps its JSON as it was sent.
func (m *PersonIdentified) UnmarshalJSON(b []byte) error {
	type plain PersonIdentified
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the answer back as the API sent it.
func (m PersonIdentified) MarshalJSON() ([]byte, error) {
	type plain PersonIdentified
	return writeModel(m.rawObject, plain(m))
}

// customerSincePattern accepts "YYYY-MM-DD", optionally followed by a time ("T…").
var customerSincePattern = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}(T.+)?$`)

// IdentifyUser tells Clikgate who a person is (POST /v1/people/identify): a click (ClickID), an app
// installation, or your CustomerID, at least one. With a click or an installation, CustomerID links it to that
// customer. The call comes from your server, so it is always trusted: it also satisfies a referral programme's
// "require identity token".
//
// Call it only after your own sign-in check succeeded, and never read the customer ID from the request.
//
// Without an identity token (path B of https://clikgate.com/docs/identify-users): the app sends the
// Clikgate-Installation header to your server. After your sign-in check, and at every signed-in app open, pass
// the header (or the parsed installation from the middleware) with your user's ID. When the header is missing or
// invalid (tracking is off), skip the call. AppID is optional: Clikgate finds the app. If the installation ID is
// in several of your apps, the API answers 409 installation_in_several_apps (a ConflictError, Param "app_id"):
// send AppID too. Clikgate accepts installations active in the last 7 days. With an identity token (path A), see
// CreateIdentityToken.
//
// In private mode CustomerID, CustomerSince and CustomerSinceReplace are refused locally
// (PrivateModeFieldRejectedError), and Label needs "Allow labels in private mode".
//
//	// after your own sign-in check:
//	if inst := clikgate.InstallationFromContext(r.Context()); inst != nil {
//		_, err := client.IdentifyUser(ctx, clikgate.IdentifyOptions{Installation: inst, CustomerID: user.ID})
//	}
//	_, err := client.IdentifyUser(ctx, clikgate.IdentifyOptions{ClickID: order.ClickID, CustomerID: "user_42", Label: clikgate.String("Ada (VIP)")})
func (c *Client) IdentifyUser(ctx context.Context, opts IdentifyOptions, reqOpts ...RequestOption) (*PersonIdentified, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	appID, installationID := opts.AppID, opts.InstallationID
	if installationID == "" {
		if inst := installationOf(opts); inst != nil {
			if appID == "" {
				appID = inst.AppID
			}
			installationID = inst.InstallationID
		}
	}
	if appID != "" && installationID == "" {
		return nil, localError("invalid_request", "Send InstallationID with AppID.", "installation_id")
	}
	if opts.ClickID == "" && installationID == "" && opts.CustomerID == "" {
		return nil, localError("invalid_request", "Send ClickID, an installation (Installation, InstallationHeader or InstallationID), or CustomerID.", "click_id")
	}
	body := map[string]any{}
	set := func(name, v string) {
		if v != "" {
			body[name] = v
		}
	}
	set("click_id", opts.ClickID)
	set("app_id", appID)
	set("installation_id", installationID)
	set("customer_id", opts.CustomerID)
	if opts.Label != nil {
		body["label"] = *opts.Label // "" is sent on purpose: it clears the label
	}
	if opts.CustomerSince != "" {
		if opts.CustomerID == "" {
			return nil, localError("invalid_request", "CustomerSince needs CustomerID.", "customer_since")
		}
		if !customerSincePattern.MatchString(string(opts.CustomerSince)) {
			return nil, localError("invalid_argument", "CustomerSince must be 'YYYY-MM-DD', an RFC 3339 date-time or clikgate.Time(t).", "customer_since")
		}
		body["customer_since"] = string(opts.CustomerSince)
	}
	if opts.CustomerSinceReplace {
		body["customer_since_replace"] = true
	}
	if c.guardState(ctx).guard {
		if err := guardPayload(guardIdentify, body); err != nil {
			return nil, err
		}
	}
	call := &api.Call{Method: "POST", Path: "/v1/people/identify", Body: body}
	api.Apply(call, reqOpts)
	res, err := c.req.Do(ctx, call)
	if err != nil {
		return nil, err
	}
	return decodeResult[PersonIdentified](res)
}

// installationOf is the installation of the options: the parsed one (checked again, strictly), else the header;
// nil when neither is valid.
func installationOf(opts IdentifyOptions) *Installation {
	if opts.Installation != nil {
		return ParseInstallationHeader(opts.Installation.AppID + ":" + opts.Installation.InstallationID)
	}
	if opts.InstallationHeader != "" {
		return ParseInstallationHeader(opts.InstallationHeader)
	}
	return nil
}
