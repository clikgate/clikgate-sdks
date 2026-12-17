package clikgate

import (
	"context"

	"github.com/clikgate/clikgate-go/api"
)

// Privacy requests (SPEC 30), people, installs and codes (SPEC 32). Subject IDs and search text are never logged.

// PrivacyRequestParams are the fields of Privacy.CreateRequest. The values are sent as given; the API checks
// them.
type PrivacyRequestParams struct {
	// Type is access, export, delete or erasure.
	Type string
	// SubjectType is installation, customer_user, email, phone, person or click.
	SubjectType string
	// SubjectID is the subject's ID (for customer_user, your customer ID).
	SubjectID string
	// AppID limits the request to one app ("" for none).
	AppID string
}

// CreateRequest asks for a subject's data to be exported or erased (POST /v1/privacy/requests). The request
// completes in the background: read it again with GetRequest.
//
//	request, err := client.Privacy.CreateRequest(ctx, clikgate.PrivacyRequestParams{
//		Type:        "erasure",
//		SubjectType: "customer_user",
//		SubjectID:   user.ID,
//	})
func (s *PrivacyService) CreateRequest(ctx context.Context, params PrivacyRequestParams, reqOpts ...RequestOption) (*PrivacyRequest, error) {
	body := map[string]any{}
	setString(body, "type", params.Type)
	setString(body, "subject_type", params.SubjectType)
	setString(body, "subject_id", params.SubjectID)
	setString(body, "app_id", params.AppID)
	return callModel[PrivacyRequest](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/privacy/requests", Body: body}, reqOpts)
}

// GetRequest fetches a privacy request (an export's Result has its download link once completed).
//
//	request, err := client.Privacy.GetRequest(ctx, "prq_…")
func (s *PrivacyService) GetRequest(ctx context.Context, requestID string, reqOpts ...RequestOption) (*PrivacyRequest, error) {
	if err := requireID(requestID, "request_id"); err != nil {
		return nil, err
	}
	return callModel[PrivacyRequest](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/privacy/requests/" + pathSegment(requestID)}, reqOpts)
}

// PeopleSearchOptions are the options of People.Search and SearchPage.
type PeopleSearchOptions struct {
	// Cursor is the previous page's NextCursor ("" for the first page).
	Cursor string
	// Limit is 1 to 50 per page (0: the API's default).
	Limit int
}

// Get fetches a person.
//
//	person, err := client.People.Get(ctx, "per_…")
func (s *PeopleService) Get(ctx context.Context, personID string, reqOpts ...RequestOption) (*Person, error) {
	if err := requireID(personID, "person_id"); err != nil {
		return nil, err
	}
	return callModel[Person](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/people/" + pathSegment(personID)}, reqOpts)
}

// SearchPage fetches one page of people matching a label, customer ID or click ID. The text is sent in the
// request body, never in the URL, and is never logged.
//
//	page, err := client.People.SearchPage(ctx, "Ada", clikgate.PeopleSearchOptions{Limit: 20})
func (s *PeopleService) SearchPage(ctx context.Context, q string, opts PeopleSearchOptions, reqOpts ...RequestOption) (*PersonSearchPage, error) {
	body := map[string]any{"q": q}
	setString(body, "cursor", opts.Cursor)
	if opts.Limit != 0 {
		body["limit"] = opts.Limit
	}
	return callModel[PersonSearchPage](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/people/search", Body: body}, reqOpts)
}

// Search walks every person matching the text, fetching pages lazily as you call Next (each page is a POST with
// the previous page's cursor in the body).
//
//	it := client.People.Search("Ada", clikgate.PeopleSearchOptions{})
//	for it.Next(ctx) {
//		fmt.Println(it.Current().ID, it.Current().Label)
//	}
//	if err := it.Err(); err != nil {
//		log.Print(err)
//	}
func (s *PeopleService) Search(q string, opts PeopleSearchOptions, reqOpts ...RequestOption) *Iter[*PersonSummary] {
	return newIter(func(ctx context.Context, cursor string) ([]*PersonSummary, bool, string, error) {
		o := opts
		if cursor != "" {
			o.Cursor = cursor
		}
		page, err := s.SearchPage(ctx, q, o, reqOpts...)
		if err != nil || page == nil {
			return nil, false, "", err
		}
		return page.Data, page.HasMore, page.NextCursor, nil
	})
}

// SetLabel sets the label your team sees for a person.
//
//	person, err := client.People.SetLabel(ctx, "per_…", "Ada (VIP)")
func (s *PeopleService) SetLabel(ctx context.Context, personID, label string, reqOpts ...RequestOption) (*Person, error) {
	return s.patchLabel(ctx, personID, label, reqOpts)
}

// ClearLabel removes a person's label (sends label null).
//
//	person, err := client.People.ClearLabel(ctx, "per_…")
func (s *PeopleService) ClearLabel(ctx context.Context, personID string, reqOpts ...RequestOption) (*Person, error) {
	return s.patchLabel(ctx, personID, nil, reqOpts)
}

func (s *PeopleService) patchLabel(ctx context.Context, personID string, label any, reqOpts []RequestOption) (*Person, error) {
	if err := requireID(personID, "person_id"); err != nil {
		return nil, err
	}
	body := map[string]any{"label": label}
	return callModel[Person](ctx, s.c, &api.Call{Method: "PATCH", Path: "/v1/people/" + pathSegment(personID), Body: body}, reqOpts)
}

// installQuery is ?app_id=… when an app ID is given.
func installQuery(appID string) string {
	var q query
	if appID != "" {
		q.add("app_id", appID)
	}
	return q.encode()
}

// GetByCustomer fetches the latest install of one of your customers (the customer ID you sent with
// IdentifyUser) in an app. The API currently needs appID; "" sends none and lets the API answer.
//
//	install, err := client.Installs.GetByCustomer(ctx, user.ID, "app_…")
func (s *InstallsService) GetByCustomer(ctx context.Context, customerID, appID string, reqOpts ...RequestOption) (*Install, error) {
	if err := requireID(customerID, "customer_id"); err != nil {
		return nil, err
	}
	call := &api.Call{Method: "GET", Path: "/v1/installs/by-customer-user/" + pathSegment(customerID), RawQuery: installQuery(appID)}
	return callModel[Install](ctx, s.c, call, reqOpts)
}

// GetByInstallation fetches an install by its installation ID (from the Clikgate-Installation header). The API
// currently needs appID.
//
//	if inst := clikgate.InstallationFromRequest(r); inst != nil {
//		install, err := client.Installs.GetByInstallation(ctx, inst.InstallationID, inst.AppID)
//	}
func (s *InstallsService) GetByInstallation(ctx context.Context, installationID, appID string, reqOpts ...RequestOption) (*Install, error) {
	if err := requireID(installationID, "installation_id"); err != nil {
		return nil, err
	}
	call := &api.Call{Method: "GET", Path: "/v1/installs/by-installation/" + pathSegment(installationID), RawQuery: installQuery(appID)}
	return callModel[Install](ctx, s.c, call, reqOpts)
}

// CodeRedeemParams are the fields of Codes.Redeem. ExternalID, Code and Channel are required; a field left at
// its zero value is not sent.
type CodeRedeemParams struct {
	// ExternalID is your ID for this redemption (a receipt or ticket number).
	ExternalID string
	Code       string
	// Channel is ussd, sms_keyword, agent, pos, in_store, call_center, event, print, radio or other.
	Channel string
	AppID   string
	// OccurredAt is when it happened: clikgate.Time(t) or RFC 3339 text.
	OccurredAt DateTime
	// Metadata is your own free-form data.
	Metadata map[string]any
	// Subject is who redeemed it, e.g. {Type: "customer_user", ID: user.ID}.
	Subject *CodeSubject
	// AgentID is the agent who took the redemption.
	AgentID string
	// Location is where it happened.
	Location *CodeLocation
}

// CodeSubject is who redeemed a code.
type CodeSubject struct {
	Type string `json:"type"`
	ID   string `json:"id,omitempty"`
}

// CodeLocation is where a code was redeemed. Fields left "" are not sent.
type CodeLocation struct {
	Country string `json:"country,omitempty"`
	Region  string `json:"region,omitempty"`
	City    string `json:"city,omitempty"`
	StoreID string `json:"store_id,omitempty"`
}

// Redeem redeems a code received offline (USSD, a till, an agent). A referral code can create a referral.
//
//	redemption, err := client.Codes.Redeem(ctx, clikgate.CodeRedeemParams{ExternalID: "POS-991", Code: "ADA42", Channel: "pos"})
//	if err == nil && redemption.Referral != nil {
//		fmt.Println(redemption.Referral.ID)
//	}
func (s *CodesService) Redeem(ctx context.Context, params CodeRedeemParams, reqOpts ...RequestOption) (*CodeRedemption, error) {
	body := map[string]any{}
	setString(body, "external_id", params.ExternalID)
	setString(body, "code", params.Code)
	setString(body, "channel", params.Channel)
	setString(body, "app_id", params.AppID)
	setString(body, "occurred_at", string(params.OccurredAt))
	if params.Metadata != nil {
		body["metadata"] = params.Metadata
	}
	if params.Subject != nil {
		body["subject"] = params.Subject
	}
	setString(body, "agent_id", params.AgentID)
	if params.Location != nil {
		body["location"] = params.Location
	}
	return callModel[CodeRedemption](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/codes/redeem", Body: body}, reqOpts)
}
