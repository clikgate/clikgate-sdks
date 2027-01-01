package clikgate

import (
	"context"
	"log/slog"

	"github.com/clikgate/clikgate-go/api"
)

// Custom referral codes (SPEC section 43): codes you make by hand inside a referral programme, for a person (by
// your customer ID), a partner or a campaign, each with its own short link and QR code, optional dates, a use
// limit, platforms and countries. The programme's own codes are listed too (Origin "program") but are read-only
// here. Your customer ID is sent as customer_user_id. Customer IDs and owner display names are never logged.

// ReferralCodeOwner is who a custom referral code is for. Make one with ReferralCodeOwnerCustomer,
// ReferralCodeOwnerReferrer, ReferralCodeOwnerPartner, ReferralCodeOwnerCampaign or
// ReferralCodeOwnerCampaignReferrer. An owner is found by your customer ID only, never by email or phone.
type ReferralCodeOwner struct {
	kind        string
	customer    bool
	customerID  string
	displayName string
	referrerID  string
	partnerID   string
	name        string
}

// ReferralCodeOwnerCustomer is a person by your customer ID (sent as customer_user_id), found or made as a
// referrer of the programme. displayName ("" for none) is the name shown for a new referrer.
//
//	owner := clikgate.ReferralCodeOwnerCustomer(user.ID, user.FirstName)
func ReferralCodeOwnerCustomer(customerID, displayName string) *ReferralCodeOwner {
	return &ReferralCodeOwner{kind: "person", customer: true, customerID: customerID, displayName: displayName}
}

// ReferralCodeOwnerReferrer is an existing referrer of the programme (rfr_…).
func ReferralCodeOwnerReferrer(referrerID string) *ReferralCodeOwner {
	return &ReferralCodeOwner{kind: "person", referrerID: referrerID}
}

// ReferralCodeOwnerPartner is a partner (a creator or agent, prt_…).
func ReferralCodeOwnerPartner(partnerID string) *ReferralCodeOwner {
	return &ReferralCodeOwner{kind: "partner", partnerID: partnerID}
}

// ReferralCodeOwnerCampaign is a new campaign owner with no person (radio, events, posters), by its name.
//
//	owner := clikgate.ReferralCodeOwnerCampaign("Radio Lagos")
func ReferralCodeOwnerCampaign(name string) *ReferralCodeOwner {
	return &ReferralCodeOwner{kind: "campaign", name: name}
}

// ReferralCodeOwnerCampaignReferrer is an existing campaign owner, by its referrer ID (the Owner.ReferrerID of
// one of its codes).
func ReferralCodeOwnerCampaignReferrer(referrerID string) *ReferralCodeOwner {
	return &ReferralCodeOwner{kind: "campaign", referrerID: referrerID}
}

// Type is person, partner or campaign.
func (o *ReferralCodeOwner) Type() string {
	if o == nil {
		return ""
	}
	return o.kind
}

// wire is the owner as the API takes it, or a local error for an empty customer ID.
func (o *ReferralCodeOwner) wire() (map[string]any, error) {
	out := map[string]any{"type": o.kind}
	if o.customer {
		if err := requireID(o.customerID, "customer_id"); err != nil {
			return nil, err
		}
		out["customer_user_id"] = o.customerID
		setString(out, "display_name", o.displayName)
	}
	setString(out, "referrer_id", o.referrerID)
	setString(out, "partner_id", o.partnerID)
	setString(out, "name", o.name)
	return out, nil
}

// String shows the owner's type and IDs, never a customer ID or a display name.
func (o *ReferralCodeOwner) String() string {
	if o == nil {
		return "clikgate.ReferralCodeOwner(nil)"
	}
	s := "clikgate.ReferralCodeOwner(" + o.kind
	switch {
	case o.customer:
		s += ", customer ID hidden"
	case o.referrerID != "":
		s += ", " + o.referrerID
	case o.partnerID != "":
		s += ", " + o.partnerID
	case o.name != "":
		s += ", new campaign"
	}
	return s + ")"
}

// GoString is String, for %#v.
func (o *ReferralCodeOwner) GoString() string { return o.String() }

// LogValue is String, for log/slog.
func (o *ReferralCodeOwner) LogValue() slog.Value { return slog.StringValue(o.String()) }

// ReferralCodeCreateParams are the fields of ReferralCodes.Create. ProgramID and Owner are required, and exactly
// one of Code and Generate (else the API's 422 code_or_generate). A field left at its zero value is not sent.
type ReferralCodeCreateParams struct {
	ProgramID string
	Owner     *ReferralCodeOwner
	// Code is your own code: 4-20 letters and digits, any case (the API keeps it in upper case). A code in use is
	// a ConflictError (code_taken, with 3 free codes in the error's raw suggestions).
	Code string
	// Generate makes an 8-character code instead of Code.
	Generate bool
	// ValidFrom and ValidUntil limit when the code works: clikgate.Time(t) or RFC 3339 text.
	ValidFrom  DateTime
	ValidUntil DateTime
	// MaxUses is the use limit, 1 to 10,000,000 (nil: no limit).
	MaxUses *int
	// Platforms are ios, android and web (nil or empty: every platform).
	Platforms []string
	// Countries are ISO 3166-1 alpha-2 codes (nil or empty: every country).
	Countries []string
	// Label is your own note, up to 80 characters.
	Label string
}

// ReferralCodeUpdateParams are the fields of ReferralCodes.Update: only the fields set are sent. A Clear… flag
// sends JSON null, which removes that limit or the label (not together with the field itself).
type ReferralCodeUpdateParams struct {
	// Owner moves the code to another owner (nil: unchanged).
	Owner      *ReferralCodeOwner
	ValidFrom  DateTime
	ValidUntil DateTime
	MaxUses    *int
	// Platforms replace the platforms (nil: unchanged; an empty non-nil list: every platform).
	Platforms []string
	// Countries replace the countries (nil: unchanged; an empty non-nil list: every country).
	Countries []string
	Label     string
	// Code and ProgramID change only before the code's first use (else a ConflictError, code_locked).
	Code      string
	ProgramID string

	ClearValidFrom  bool
	ClearValidUntil bool
	ClearMaxUses    bool
	ClearLabel      bool
}

// ReferralCodeListParams are the filters of ReferralCodes.List and ListPage. A field left at its zero value is
// not sent.
type ReferralCodeListParams struct {
	ProgramID string
	// Origin is custom or program.
	Origin string
	// Status is active or disabled.
	Status string
	// OwnerType is person, partner or campaign.
	OwnerType  string
	ReferrerID string
	PartnerID  string
	// Q searches the codes and labels.
	Q string
	// Limit is 1 to 100 per page (0: the API's default).
	Limit         int
	StartingAfter string
	EndingBefore  string
}

// referralCodePath is /v1/referral-codes/<id> with the ID percent-encoded, or an error for an empty ID.
func referralCodePath(codeID string) (string, error) {
	if err := requireID(codeID, "code_id"); err != nil {
		return "", err
	}
	return "/v1/referral-codes/" + pathSegment(codeID), nil
}

// setStrings puts a list in a wire body when it isn't nil (an empty list is sent as []).
func setStrings(body map[string]any, key string, values []string) {
	if values != nil {
		body[key] = values
	}
}

// Create makes a custom referral code with its own short link and QR code.
//
//	code, err := client.ReferralCodes.Create(ctx, clikgate.ReferralCodeCreateParams{
//		ProgramID: "rpg_…",
//		Owner:     clikgate.ReferralCodeOwnerCustomer(user.ID, ""),
//		Code:      "LAGOSFAIR",
//		MaxUses:   clikgate.Int(500),
//	})
//	if err == nil {
//		fmt.Println(code.Code, code.URL)
//	}
func (s *ReferralCodesService) Create(ctx context.Context, params ReferralCodeCreateParams, reqOpts ...RequestOption) (*ReferralCode, error) {
	if err := requireID(params.ProgramID, "program_id"); err != nil {
		return nil, err
	}
	if params.Owner == nil {
		return nil, localError("invalid_argument", "owner is required: use one of the ReferralCodeOwner… constructors.", "owner")
	}
	owner, err := params.Owner.wire()
	if err != nil {
		return nil, err
	}
	body := map[string]any{"program_id": params.ProgramID, "owner": owner}
	setString(body, "code", params.Code)
	if params.Generate {
		body["generate"] = true
	}
	setString(body, "valid_from", string(params.ValidFrom))
	setString(body, "valid_until", string(params.ValidUntil))
	if params.MaxUses != nil {
		body["max_uses"] = *params.MaxUses
	}
	setStrings(body, "platforms", params.Platforms)
	setStrings(body, "countries", params.Countries)
	setString(body, "label", params.Label)
	return callModel[ReferralCode](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/referral-codes", Body: body}, reqOpts)
}

// referralCodeQuery writes the list filters as a query.
func referralCodeQuery(p ReferralCodeListParams) string {
	var q query
	add := func(k, v string) {
		if v != "" {
			q.add(k, v)
		}
	}
	add("program_id", p.ProgramID)
	add("origin", p.Origin)
	add("status", p.Status)
	add("owner_type", p.OwnerType)
	add("referrer_id", p.ReferrerID)
	add("partner_id", p.PartnerID)
	add("q", p.Q)
	if p.Limit != 0 {
		q.add("limit", p.Limit)
	}
	add("starting_after", p.StartingAfter)
	add("ending_before", p.EndingBefore)
	return q.encode()
}

// ListPage fetches one page of referral codes, custom and programme codes alike.
//
//	page, err := client.ReferralCodes.ListPage(ctx, clikgate.ReferralCodeListParams{ProgramID: "rpg_…", Origin: "custom", Limit: 100})
func (s *ReferralCodesService) ListPage(ctx context.Context, params ReferralCodeListParams, reqOpts ...RequestOption) (*ReferralCodePage, error) {
	return callModel[ReferralCodePage](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/referral-codes", RawQuery: referralCodeQuery(params)}, reqOpts)
}

// List walks every referral code matching the filters, fetching pages lazily as you call Next.
//
//	it := client.ReferralCodes.List(clikgate.ReferralCodeListParams{ProgramID: "rpg_…", Status: "active"})
//	for it.Next(ctx) {
//		code := it.Current()
//		fmt.Println(code.Code, code.Uses)
//	}
//	if err := it.Err(); err != nil {
//		log.Print(err)
//	}
func (s *ReferralCodesService) List(params ReferralCodeListParams, reqOpts ...RequestOption) *Iter[*ReferralCode] {
	return newIter(func(ctx context.Context, cursor string) ([]*ReferralCode, bool, string, error) {
		p := params
		if cursor != "" {
			p.StartingAfter = cursor
		}
		page, err := s.ListPage(ctx, p, reqOpts...)
		if err != nil || page == nil {
			return nil, false, "", err
		}
		return page.Data, page.HasMore, page.NextCursor, nil
	})
}

// Get fetches a referral code with its results (Stats).
//
//	code, err := client.ReferralCodes.Get(ctx, "cod_…")
func (s *ReferralCodesService) Get(ctx context.Context, codeID string, reqOpts ...RequestOption) (*ReferralCode, error) {
	path, err := referralCodePath(codeID)
	if err != nil {
		return nil, err
	}
	return callModel[ReferralCode](ctx, s.c, &api.Call{Method: "GET", Path: path}, reqOpts)
}

// Update changes a custom referral code. Only the fields set are sent; ClearValidFrom, ClearValidUntil,
// ClearMaxUses and ClearLabel send JSON null, which removes them. Code and ProgramID change only before the
// first use (a ConflictError, code_locked); a programme code is read-only (program_code_read_only).
//
//	code, err := client.ReferralCodes.Update(ctx, "cod_…", clikgate.ReferralCodeUpdateParams{
//		MaxUses:         clikgate.Int(1000),
//		ClearValidUntil: true,
//	})
func (s *ReferralCodesService) Update(ctx context.Context, codeID string, params ReferralCodeUpdateParams, reqOpts ...RequestOption) (*ReferralCode, error) {
	path, err := referralCodePath(codeID)
	if err != nil {
		return nil, err
	}
	body := map[string]any{}
	if params.Owner != nil {
		owner, oerr := params.Owner.wire()
		if oerr != nil {
			return nil, oerr
		}
		body["owner"] = owner
	}
	setString(body, "valid_from", string(params.ValidFrom))
	setString(body, "valid_until", string(params.ValidUntil))
	if params.MaxUses != nil {
		body["max_uses"] = *params.MaxUses
	}
	setStrings(body, "platforms", params.Platforms)
	setStrings(body, "countries", params.Countries)
	setString(body, "label", params.Label)
	setString(body, "code", params.Code)
	setString(body, "program_id", params.ProgramID)
	for _, f := range []struct {
		clear bool
		key   string
	}{{params.ClearValidFrom, "valid_from"}, {params.ClearValidUntil, "valid_until"}, {params.ClearMaxUses, "max_uses"}, {params.ClearLabel, "label"}} {
		if err := clearField(body, f.key, f.clear); err != nil {
			return nil, err
		}
	}
	return callModel[ReferralCode](ctx, s.c, &api.Call{Method: "PATCH", Path: path, Body: body}, reqOpts)
}

// Disable turns a custom referral code off: it then answers like an unknown code everywhere it is used. It is
// never deleted or given to anyone else. Disabling a disabled code is fine.
//
//	code, err := client.ReferralCodes.Disable(ctx, "cod_…")
func (s *ReferralCodesService) Disable(ctx context.Context, codeID string, reqOpts ...RequestOption) (*ReferralCode, error) {
	return s.action(ctx, codeID, "/disable", reqOpts)
}

// Enable turns a disabled custom referral code back on. Enabling an active code is fine.
//
//	code, err := client.ReferralCodes.Enable(ctx, "cod_…")
func (s *ReferralCodesService) Enable(ctx context.Context, codeID string, reqOpts ...RequestOption) (*ReferralCode, error) {
	return s.action(ctx, codeID, "/enable", reqOpts)
}

func (s *ReferralCodesService) action(ctx context.Context, codeID, action string, reqOpts []RequestOption) (*ReferralCode, error) {
	path, err := referralCodePath(codeID)
	if err != nil {
		return nil, err
	}
	return callModel[ReferralCode](ctx, s.c, &api.Call{Method: "POST", Path: path + action}, reqOpts)
}

// Check says whether a code is free to use, without making anything: Available, Reason (taken or invalid) and 3
// Suggestions when it isn't.
//
//	check, err := client.ReferralCodes.Check(ctx, "LAGOSFAIR")
//	if err == nil && !check.Available {
//		fmt.Println(check.Reason, check.Suggestions)
//	}
func (s *ReferralCodesService) Check(ctx context.Context, code string, reqOpts ...RequestOption) (*ReferralCodeCheck, error) {
	if code == "" {
		return nil, localError("invalid_argument", "code must be a non-empty string.", "code")
	}
	return callModel[ReferralCodeCheck](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/referral-codes/check", Body: map[string]any{"code": code}}, reqOpts)
}

// Suggest gives one free 8-character code.
//
//	suggestion, err := client.ReferralCodes.Suggest(ctx)
func (s *ReferralCodesService) Suggest(ctx context.Context, reqOpts ...RequestOption) (*ReferralCodeSuggestion, error) {
	return callModel[ReferralCodeSuggestion](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/referral-codes/generate"}, reqOpts)
}
