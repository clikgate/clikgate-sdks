package clikgate

import (
	"context"
	"errors"
	"strconv"

	"github.com/clikgate/clikgate-go/api"
)

// Referrals (SPEC section 28): referrers, referrals, manual overrides, qualification steps, imports and
// programmes. Your customer ID is sent as customer_user_id. Customer IDs, display names and attributes are never
// logged.

// ReferrerImportBatchSize is the API's limit of referrers per import request: ImportReferrers sends bigger lists
// in batches of this size.
const ReferrerImportBatchSize = 1000

// GetOrCreateReferrerParams are the fields of GetOrCreateReferrer and GetOrCreateDefaultReferrer. CustomerID is
// required; a field left "" (or nil) is not sent.
type GetOrCreateReferrerParams struct {
	// CustomerID is your customer ID (sent as customer_user_id).
	CustomerID string
	// AppID is the app the referrer's link opens (one of the programme's apps, else 422 unknown_app). With the
	// default programme, that app's own default programme is used when it has one. nil means not given; use
	// clikgate.String("app_01J…"). A pointer to "" is refused (invalid_argument).
	AppID *string
	// DisplayName is the name shown for the referrer.
	DisplayName string
	// Code is your own exact Clikgate code for a new referrer instead of a generated one: 3-32 letters, digits,
	// "-" or "_", unique in your organisation (409 code_taken otherwise). An existing referrer keeps theirs.
	Code string
	// ExternalCode is an extra code from an older referral system that keeps working alongside the Clikgate code.
	ExternalCode string
}

// ReferralListParams are the filters of Referrals.List and ListPage. A field left at its zero value is not sent.
type ReferralListParams struct {
	ProgramID  string
	ReferrerID string
	// RefereeCustomerID is the referred person's customer ID (sent as referee_customer_user_id).
	RefereeCustomerID string
	Status            string
	// From and To limit the creation time: clikgate.Time(t) or RFC 3339 text.
	From DateTime
	To   DateTime
	// Limit is 1 to 100 per page (default 25).
	Limit         int
	StartingAfter string
	EndingBefore  string
}

// CompleteStepParams are the fields of Referrals.CompleteStep.
type CompleteStepParams struct {
	// Goal is the step's goal key.
	Goal string
	// OccurredAt is when the step happened (required by the API): clikgate.Time(t) or RFC 3339 text.
	OccurredAt DateTime
	// Value is the amount in normal units, as a decimal string ("" for none).
	Value Money
	// Currency is an ISO 4217 code.
	Currency string
}

// ReferrerImportRow is one referrer of Referrals.ImportReferrers.
type ReferrerImportRow struct {
	// CustomerID is your customer ID (required).
	CustomerID   string
	ExternalCode string
	DisplayName  string
}

// UpdateReferrerParams are the fields of Referrals.UpdateReferrer: only the fields set are changed. To clear a
// field (send JSON null), set its Clear… flag.
type UpdateReferrerParams struct {
	DisplayName string
	// ExternalCode replaces the extra code from an older referral system. The Clikgate code can't be changed.
	ExternalCode string
	// Attributes is your own free-form data about the referrer.
	Attributes        map[string]any
	ClearDisplayName  bool
	ClearExternalCode bool
	ClearAttributes   bool
}

// FindReferrerParams says how Referrals.FindReferrer looks a referrer up: by CustomerID or by Code (exactly one).
type FindReferrerParams struct {
	CustomerID string
	Code       string
}

// GetOrCreateReferrer gets the referrer for one of your customers in a programme, creating it (with its code and
// link) the first time. The result's Created is true when it was just created. Code applies only when the
// referrer is created; an existing referrer is returned unchanged. A Code already used in your organisation fails
// with a ConflictError (code_taken).
//
//	referrer, err := client.Referrals.GetOrCreateReferrer(ctx, "rpg_…", clikgate.GetOrCreateReferrerParams{
//		CustomerID:  user.ID,
//		DisplayName: user.FirstName,
//	})
//	if err == nil {
//		fmt.Println(referrer.Code, referrer.URL, *referrer.Created)
//	}
func (s *ReferralsService) GetOrCreateReferrer(ctx context.Context, programID string, params GetOrCreateReferrerParams, reqOpts ...RequestOption) (*Referrer, error) {
	if err := requireID(programID, "program_id"); err != nil {
		return nil, err
	}
	return s.createReferrer(ctx, pathSegment(programID), params, reqOpts)
}

// GetOrCreateDefaultReferrer is GetOrCreateReferrer in your organisation's default programme, without its ID. It
// covers your website and every app. With AppID, that app's own default programme is used when it has one. A
// paused or archived programme fails with a ConflictError (program_paused, program_archived) for a new referrer,
// and so does no_destination while your organisation has neither a website nor an app.
//
//	referrer, err := client.Referrals.GetOrCreateDefaultReferrer(ctx, clikgate.GetOrCreateReferrerParams{CustomerID: user.ID})
func (s *ReferralsService) GetOrCreateDefaultReferrer(ctx context.Context, params GetOrCreateReferrerParams, reqOpts ...RequestOption) (*Referrer, error) {
	return s.createReferrer(ctx, "default", params, reqOpts)
}

// createReferrer is POST /v1/referral-programs/{program}/referrers; program is already encoded.
func (s *ReferralsService) createReferrer(ctx context.Context, program string, p GetOrCreateReferrerParams, reqOpts []RequestOption) (*Referrer, error) {
	if err := requireID(p.CustomerID, "customer_id"); err != nil {
		return nil, err
	}
	body := map[string]any{"customer_user_id": p.CustomerID}
	if p.AppID != nil {
		if err := requireID(*p.AppID, "app_id"); err != nil {
			return nil, err
		}
		body["app_id"] = *p.AppID
	}
	setString(body, "display_name", p.DisplayName)
	setString(body, "code", p.Code)
	setString(body, "external_code", p.ExternalCode)
	res, err := s.c.do(ctx, &api.Call{Method: "POST", Path: "/v1/referral-programs/" + program + "/referrers", Body: body}, reqOpts)
	if err != nil {
		return nil, err
	}
	referrer, err := decodeResult[Referrer](res)
	if err != nil || referrer == nil {
		return referrer, err
	}
	created := res.Status == 201
	referrer.Created = &created
	return referrer, nil
}

// setString puts a string in a wire body when it isn't "".
func setString(body map[string]any, key, value string) {
	if value != "" {
		body[key] = value
	}
}

// GetReferrer fetches a referrer by its ID.
//
//	referrer, err := client.Referrals.GetReferrer(ctx, "rfr_…")
func (s *ReferralsService) GetReferrer(ctx context.Context, referrerID string, reqOpts ...RequestOption) (*Referrer, error) {
	if err := requireID(referrerID, "referrer_id"); err != nil {
		return nil, err
	}
	return callModel[Referrer](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/referrers/" + pathSegment(referrerID)}, reqOpts)
}

// FindReferrer finds a referrer in a programme by your customer ID or by code (give exactly one). It returns
// nil, nil when there is none (a 404); every other error is returned.
//
//	referrer, err := client.Referrals.FindReferrer(ctx, "rpg_…", clikgate.FindReferrerParams{CustomerID: user.ID})
//	if err == nil && referrer == nil {
//		log.Print("not a referrer yet")
//	}
func (s *ReferralsService) FindReferrer(ctx context.Context, programID string, lookup FindReferrerParams, reqOpts ...RequestOption) (*Referrer, error) {
	if err := requireID(programID, "program_id"); err != nil {
		return nil, err
	}
	if (lookup.CustomerID == "") == (lookup.Code == "") {
		return nil, localError("invalid_argument", "Pass exactly one of CustomerID and Code.", "customer_id")
	}
	path := "/v1/referral-programs/" + pathSegment(programID) + "/referrers/"
	if lookup.CustomerID != "" {
		path += "by-user/" + pathSegment(lookup.CustomerID)
	} else {
		path += "by-code/" + pathSegment(lookup.Code)
	}
	referrer, err := callModel[Referrer](ctx, s.c, &api.Call{Method: "GET", Path: path}, reqOpts)
	if errors.Is(err, ErrNotFound) {
		return nil, nil
	}
	return referrer, err
}

// Get fetches a referral by its ID. Reward sides carry Amount (normal units) next to AmountMinor.
//
//	referral, err := client.Referrals.Get(ctx, "ref_…")
//	if err == nil && referral.Reward != nil && referral.Reward.Referrer != nil {
//		fmt.Println(referral.Status, referral.Reward.Referrer.Amount)
//	}
func (s *ReferralsService) Get(ctx context.Context, referralID string, reqOpts ...RequestOption) (*Referral, error) {
	if err := requireID(referralID, "referral_id"); err != nil {
		return nil, err
	}
	return callModel[Referral](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/referrals/" + pathSegment(referralID)}, reqOpts)
}

// referralQuery writes the list filters as a query.
func referralQuery(p ReferralListParams) string {
	var q query
	add := func(k, v string) {
		if v != "" {
			q.add(k, v)
		}
	}
	add("program_id", p.ProgramID)
	add("referrer_id", p.ReferrerID)
	add("referee_customer_user_id", p.RefereeCustomerID)
	add("status", p.Status)
	add("from", string(p.From))
	add("to", string(p.To))
	if p.Limit != 0 {
		q.add("limit", p.Limit)
	}
	add("starting_after", p.StartingAfter)
	add("ending_before", p.EndingBefore)
	return q.encode()
}

// ListPage fetches one page of referrals.
//
//	page, err := client.Referrals.ListPage(ctx, clikgate.ReferralListParams{ProgramID: "rpg_…", Status: "qualified", Limit: 100})
func (s *ReferralsService) ListPage(ctx context.Context, params ReferralListParams, reqOpts ...RequestOption) (*ListPage[*Referral], error) {
	return callModel[ListPage[*Referral]](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/referrals", RawQuery: referralQuery(params)}, reqOpts)
}

// List walks every referral matching the filters, fetching pages lazily as you call Next.
//
//	it := client.Referrals.List(clikgate.ReferralListParams{ProgramID: "rpg_…", Status: "qualified"})
//	for it.Next(ctx) {
//		fmt.Println(it.Current().ID)
//	}
//	if err := it.Err(); err != nil {
//		log.Print(err)
//	}
func (s *ReferralsService) List(params ReferralListParams, reqOpts ...RequestOption) *Iter[*Referral] {
	return newIter(func(ctx context.Context, cursor string) ([]*Referral, bool, string, error) {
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

// Qualify qualifies a referral by hand (a manual override), with your reason.
//
//	referral, err := client.Referrals.Qualify(ctx, "ref_…", "Checked by support")
func (s *ReferralsService) Qualify(ctx context.Context, referralID, reason string, reqOpts ...RequestOption) (*Referral, error) {
	return s.override(ctx, referralID, "qualify", reason, reqOpts)
}

// Disqualify disqualifies a referral by hand (a manual override), with your reason.
//
//	referral, err := client.Referrals.Disqualify(ctx, "ref_…", "Same household")
func (s *ReferralsService) Disqualify(ctx context.Context, referralID, reason string, reqOpts ...RequestOption) (*Referral, error) {
	return s.override(ctx, referralID, "disqualify", reason, reqOpts)
}

func (s *ReferralsService) override(ctx context.Context, referralID, action, reason string, reqOpts []RequestOption) (*Referral, error) {
	if err := requireID(referralID, "referral_id"); err != nil {
		return nil, err
	}
	body := map[string]any{"action": action, "reason": reason}
	return callModel[Referral](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/referrals/" + pathSegment(referralID) + "/override", Body: body}, reqOpts)
}

// CompleteStep completes the referral's current qualification step from your server (a goal Clikgate can't see
// otherwise). OccurredAt is required.
//
//	referral, err := client.Referrals.CompleteStep(ctx, "ref_…", clikgate.CompleteStepParams{
//		Goal:       "first_order",
//		OccurredAt: clikgate.Time(order.PaidAt),
//		Value:      "1500.50",
//		Currency:   "NGN",
//	})
func (s *ReferralsService) CompleteStep(ctx context.Context, referralID string, params CompleteStepParams, reqOpts ...RequestOption) (*Referral, error) {
	if err := requireID(referralID, "referral_id"); err != nil {
		return nil, err
	}
	if params.OccurredAt == "" {
		return nil, localError("invalid_argument", "OccurredAt is required: when the step happened.", "occurred_at")
	}
	value, hasValue, err := formatMoney(params.Value, "value")
	if err != nil {
		return nil, err
	}
	body := map[string]any{"occurred_at": string(params.OccurredAt)}
	setString(body, "goal", params.Goal)
	if hasValue {
		body["value"] = value
	}
	setString(body, "currency", params.Currency)
	return callModel[Referral](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/referrals/" + pathSegment(referralID) + "/steps", Body: body}, reqOpts)
}

// ImportReferrers imports referrers (customers who already refer others, with their old codes). Rows are sent in
// order in batches of 1000, one request per batch; the result is one Job per batch. An empty list sends nothing.
// When a batch fails, the error is returned and the earlier batches stay submitted. With WithIdempotencyKey and
// several batches, each batch's key is your key plus "-<batch index>".
//
//	jobs, err := client.Referrals.ImportReferrers(ctx, "rpg_…", []clikgate.ReferrerImportRow{
//		{CustomerID: "user-42", ExternalCode: "ADA-OLD"},
//	})
func (s *ReferralsService) ImportReferrers(ctx context.Context, programID string, rows []ReferrerImportRow, reqOpts ...RequestOption) ([]*Job, error) {
	if err := requireID(programID, "program_id"); err != nil {
		return nil, err
	}
	wire := make([]map[string]any, len(rows))
	for i, r := range rows {
		name := "rows[" + strconv.Itoa(i) + "].customer_id"
		if err := requireID(r.CustomerID, name); err != nil {
			return nil, err
		}
		row := map[string]any{"customer_user_id": r.CustomerID}
		setString(row, "external_code", r.ExternalCode)
		setString(row, "display_name", r.DisplayName)
		wire[i] = row
	}
	// The caller's idempotency key, if any, read from the options.
	probe := &api.Call{}
	api.Apply(probe, reqOpts)
	batches := (len(wire) + ReferrerImportBatchSize - 1) / ReferrerImportBatchSize
	jobs := make([]*Job, 0, batches)
	path := "/v1/referral-programs/" + pathSegment(programID) + "/referrers/import"
	for b := 0; b < batches; b++ {
		end := min((b+1)*ReferrerImportBatchSize, len(wire))
		call := &api.Call{Method: "POST", Path: path, Body: map[string]any{"referrers": wire[b*ReferrerImportBatchSize : end]}}
		opts := reqOpts
		if probe.IdempotencyKey != "" && batches > 1 {
			opts = append(append([]RequestOption(nil), reqOpts...), WithIdempotencyKey(probe.IdempotencyKey+"-"+strconv.Itoa(b)))
		}
		job, err := callModel[Job](ctx, s.c, call, opts)
		if err != nil {
			return jobs, err
		}
		jobs = append(jobs, job)
	}
	return jobs, nil
}

// BlockReferrer blocks a referrer: their code and link stop making referrals. reason may be "" (none sent).
//
//	referrer, err := client.Referrals.BlockReferrer(ctx, "rfr_…", "Fake installs")
func (s *ReferralsService) BlockReferrer(ctx context.Context, referrerID, reason string, reqOpts ...RequestOption) (*Referrer, error) {
	if err := requireID(referrerID, "referrer_id"); err != nil {
		return nil, err
	}
	body := map[string]any{}
	setString(body, "reason", reason)
	return callModel[Referrer](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/referrers/" + pathSegment(referrerID) + "/block", Body: body}, reqOpts)
}

// UnblockReferrer unblocks a referrer.
//
//	referrer, err := client.Referrals.UnblockReferrer(ctx, "rfr_…")
func (s *ReferralsService) UnblockReferrer(ctx context.Context, referrerID string, reqOpts ...RequestOption) (*Referrer, error) {
	if err := requireID(referrerID, "referrer_id"); err != nil {
		return nil, err
	}
	return callModel[Referrer](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/referrers/" + pathSegment(referrerID) + "/unblock"}, reqOpts)
}

// UpdateReferrer changes a referrer's display name, external code or your own attributes. Only the fields set
// are sent; a Clear… flag sends JSON null, which removes that field.
//
//	referrer, err := client.Referrals.UpdateReferrer(ctx, "rfr_…", clikgate.UpdateReferrerParams{
//		DisplayName: "Ada O.",
//		Attributes:  map[string]any{"tier": "gold"},
//	})
func (s *ReferralsService) UpdateReferrer(ctx context.Context, referrerID string, params UpdateReferrerParams, reqOpts ...RequestOption) (*Referrer, error) {
	if err := requireID(referrerID, "referrer_id"); err != nil {
		return nil, err
	}
	body := map[string]any{}
	setString(body, "display_name", params.DisplayName)
	setString(body, "external_code", params.ExternalCode)
	if params.Attributes != nil {
		body["attributes"] = params.Attributes
	}
	for _, f := range []struct {
		clear bool
		key   string
	}{{params.ClearDisplayName, "display_name"}, {params.ClearExternalCode, "external_code"}, {params.ClearAttributes, "attributes"}} {
		if err := clearField(body, f.key, f.clear); err != nil {
			return nil, err
		}
	}
	return callModel[Referrer](ctx, s.c, &api.Call{Method: "PATCH", Path: "/v1/referrers/" + pathSegment(referrerID), Body: body}, reqOpts)
}

// clearField sends key as JSON null when clear is true; setting the same field too is refused.
func clearField(body map[string]any, key string, clear bool) error {
	if !clear {
		return nil
	}
	if _, set := body[key]; set {
		return localError("invalid_argument", "Set "+key+" or clear it, not both.", key)
	}
	body[key] = nil
	return nil
}

// programCall is a programme action: POST /v1/referral-programs/{id}<action>, or DELETE for archive.
func (s *ReferralsService) programCall(ctx context.Context, method, programID, action string, body any, reqOpts []RequestOption) (*ReferralProgram, error) {
	if err := requireID(programID, "program_id"); err != nil {
		return nil, err
	}
	call := &api.Call{Method: method, Path: "/v1/referral-programs/" + pathSegment(programID) + action}
	if body != nil {
		call.Body = body
	}
	return callModel[ReferralProgram](ctx, s.c, call, reqOpts)
}

// PauseProgram pauses a referral programme: its links and codes keep working, but it takes no new referrers or
// referrals.
//
//	program, err := client.Referrals.PauseProgram(ctx, "rpg_…")
func (s *ReferralsService) PauseProgram(ctx context.Context, programID string, reqOpts ...RequestOption) (*ReferralProgram, error) {
	return s.programCall(ctx, "POST", programID, "/pause", nil, reqOpts)
}

// ResumeProgram resumes a paused referral programme.
//
//	program, err := client.Referrals.ResumeProgram(ctx, "rpg_…")
func (s *ReferralsService) ResumeProgram(ctx context.Context, programID string, reqOpts ...RequestOption) (*ReferralProgram, error) {
	return s.programCall(ctx, "POST", programID, "/resume", nil, reqOpts)
}

// ArchiveProgram archives a referral programme (a programme is never deleted). Its links and codes keep working,
// it takes no new referrers or referrals, and referrals in progress finish. Your default programme (or an app's)
// can't be archived: that fails with a ConflictError (default_program).
//
//	program, err := client.Referrals.ArchiveProgram(ctx, "rpg_…")
func (s *ReferralsService) ArchiveProgram(ctx context.Context, programID string, reqOpts ...RequestOption) (*ReferralProgram, error) {
	return s.programCall(ctx, "DELETE", programID, "", nil, reqOpts)
}

// RestoreProgram restores an archived programme. It comes back paused (ResumeProgram makes it take referrals
// again) and never becomes the default.
//
//	program, err := client.Referrals.RestoreProgram(ctx, "rpg_…")
func (s *ReferralsService) RestoreProgram(ctx context.Context, programID string, reqOpts ...RequestOption) (*ReferralProgram, error) {
	return s.programCall(ctx, "POST", programID, "/restore", nil, reqOpts)
}

// MakeDefaultProgram makes a programme your organisation's default for its mode, or with an app ID ("" for
// none), that app's own default (the app must be one of the programme's apps). The previous default keeps
// running as a normal programme.
//
//	program, err := client.Referrals.MakeDefaultProgram(ctx, "rpg_…", "")
//	program, err = client.Referrals.MakeDefaultProgram(ctx, "rpg_…", "app_…")
func (s *ReferralsService) MakeDefaultProgram(ctx context.Context, programID, appID string, reqOpts ...RequestOption) (*ReferralProgram, error) {
	body := map[string]any{}
	setString(body, "app_id", appID)
	return s.programCall(ctx, "POST", programID, "/make-default", body, reqOpts)
}
