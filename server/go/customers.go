package clikgate

import (
	"context"

	"github.com/clikgate/clikgate-go/api"
)

// The Customer Trail and segments (SPEC section 34). Growth plan and above, turned on per organisation.
//
// Customer IDs go in request bodies only, never in a URL path or query, so they never reach access logs, proxies
// or URLs. The SDK never writes a customer ID, an attribute or a segment rule to a log line or an error message:
// local errors name the argument (customer_id), never its value.

// CustomerFilters are the filters of Customers.List and ListPage. Every field is optional: a nil list, a nil
// pointer or "" is not sent. Dates are "YYYY-MM-DD" text.
//
//	clikgate.CustomerFilters{Status: []string{"repeat"}, FirstSeenFrom: "2026-09-01", AppInstalled: clikgate.Bool(true)}
type CustomerFilters struct {
	// Status is new, first_time_buyer, repeat or inactive.
	Status []string
	// FirstChannel holds channel words (instagram, whatsapp, direct, …).
	FirstChannel []string
	CampaignID   []string
	LinkID       []string
	PartnerID    []string
	ReferrerID   []string
	// Country holds ISO country codes.
	Country []string
	// Platform is ios, android or web.
	Platform     []string
	Referred     *bool
	AppInstalled *bool
	// SegmentID keeps the customers in this segment now (seg_…).
	SegmentID        string
	FirstSeenFrom    string
	FirstSeenTo      string
	LastActivityFrom string
	LastActivityTo   string
	PaymentsMin      *int64
	PaymentsMax      *int64
	PaidMinMinor     *int64
	PaidMaxMinor     *int64
	// Extra holds more filters with their wire names (for filters added after this SDK release).
	Extra Params
}

// wire is the filters as the API takes them, with only the fields that are set.
func (f *CustomerFilters) wire() map[string]any {
	out := map[string]any{}
	lists := []struct {
		key    string
		values []string
	}{
		{"status", f.Status}, {"first_channel", f.FirstChannel}, {"campaign_id", f.CampaignID}, {"link_id", f.LinkID},
		{"partner_id", f.PartnerID}, {"referrer_id", f.ReferrerID}, {"country", f.Country}, {"platform", f.Platform},
	}
	for _, l := range lists {
		if l.values != nil {
			out[l.key] = l.values
		}
	}
	if f.Referred != nil {
		out["referred"] = *f.Referred
	}
	if f.AppInstalled != nil {
		out["app_installed"] = *f.AppInstalled
	}
	setString(out, "segment_id", f.SegmentID)
	setString(out, "first_seen_from", f.FirstSeenFrom)
	setString(out, "first_seen_to", f.FirstSeenTo)
	setString(out, "last_activity_from", f.LastActivityFrom)
	setString(out, "last_activity_to", f.LastActivityTo)
	for _, n := range []struct {
		key   string
		value *int64
	}{{"payments_min", f.PaymentsMin}, {"payments_max", f.PaymentsMax}, {"paid_min_minor", f.PaidMinMinor}, {"paid_max_minor", f.PaidMaxMinor}} {
		if n.value != nil {
			out[n.key] = *n.value
		}
	}
	for k, v := range f.Extra {
		out[k] = v
	}
	return out
}

// CustomerListParams are the fields of Customers.List and ListPage. A field left at its zero value is not sent.
type CustomerListParams struct {
	// CustomerID finds one customer by your customer ID (an exact match; the only search). Sent in the body.
	CustomerID string
	Filters    *CustomerFilters
	// ViewID starts from a saved view (ctv_…).
	ViewID string
	// Sort is -last_activity_at (the default), last_activity_at, -first_seen_at, first_seen_at, -paid_minor,
	// paid_minor, -payments_count or payments_count.
	Sort string
	// Limit is 1 to 100 per page (default 25).
	Limit int
	// Cursor is the previous page's NextCursor. List starts from it when it is set.
	Cursor string
}

// body is the search request body.
func (p CustomerListParams) body() map[string]any {
	body := map[string]any{}
	setString(body, "customer_id", p.CustomerID)
	if p.Filters != nil {
		body["filters"] = p.Filters.wire()
	}
	setString(body, "view_id", p.ViewID)
	setString(body, "sort", p.Sort)
	if p.Limit != 0 {
		body["limit"] = p.Limit
	}
	setString(body, "cursor", p.Cursor)
	return body
}

// CustomerTimelineOptions are the options of Customers.Timeline.
type CustomerTimelineOptions struct {
	// Before gives the entries before this time: the previous page's NextCursor, clikgate.Time(t) or RFC 3339
	// text.
	Before DateTime
	// Limit is 1 to 500 (default 100).
	Limit int
}

// customerCall is a POST whose body carries the customer ID (checked first).
func (s *CustomersService) customerCall(path, customerID string, body map[string]any) (*api.Call, error) {
	if err := requireID(customerID, "customer_id"); err != nil {
		return nil, err
	}
	if body == nil {
		body = map[string]any{}
	}
	body["customer_id"] = customerID
	return &api.Call{Method: "POST", Path: path, Body: body}, nil
}

// Get looks a customer up by your own customer ID (the one IdentifyUser sent): their first arrival, status,
// payments so far, segments and attributes. An ID nobody identified fails with a NotFoundError
// (customer_not_found).
//
//	customer, err := client.Customers.Get(ctx, user.ID)
//	if err == nil {
//		fmt.Println(customer.Status.Name, customer.PaidSoFar.AmountMinor, customer.FirstArrivedFrom.Channel)
//	}
func (s *CustomersService) Get(ctx context.Context, customerID string, reqOpts ...RequestOption) (*Customer, error) {
	call, err := s.customerCall("/v1/customers/lookup", customerID, nil)
	if err != nil {
		return nil, err
	}
	return callModel[Customer](ctx, s.c, call, reqOpts)
}

// ListPage fetches one page of customers, filtered and sorted. The next page: the same params with Cursor set to
// the page's NextCursor.
//
//	page, err := client.Customers.ListPage(ctx, clikgate.CustomerListParams{
//		Filters: &clikgate.CustomerFilters{Status: []string{"repeat"}},
//		Sort:    "-paid_minor",
//		Limit:   50,
//	})
func (s *CustomersService) ListPage(ctx context.Context, params CustomerListParams, reqOpts ...RequestOption) (*CustomerPage, error) {
	return callModel[CustomerPage](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/customers/search", Body: params.body()}, reqOpts)
}

// List walks every customer matching the filters, fetching pages lazily as you call Next (each page is a POST
// with the previous page's cursor in the body).
//
//	it := client.Customers.List(clikgate.CustomerListParams{Filters: &clikgate.CustomerFilters{SegmentID: "seg_…"}})
//	for it.Next(ctx) {
//		fmt.Println(it.Current().CustomerID, it.Current().Status.Key)
//	}
//	if err := it.Err(); err != nil {
//		log.Print(err)
//	}
func (s *CustomersService) List(params CustomerListParams, reqOpts ...RequestOption) *Iter[*Customer] {
	return newIter(func(ctx context.Context, cursor string) ([]*Customer, bool, string, error) {
		p := params
		if cursor != "" {
			p.Cursor = cursor
		}
		page, err := s.ListPage(ctx, p, reqOpts...)
		if err != nil || page == nil {
			return nil, false, "", err
		}
		return page.Data, page.HasMore, page.NextCursor, nil
	})
}

// Timeline fetches one page of a customer's timeline, newest first. The next page: Timeline again with Before set
// to the page's NextCursor.
//
//	timeline, err := client.Customers.Timeline(ctx, user.ID, clikgate.CustomerTimelineOptions{Limit: 50})
//	if err == nil {
//		for _, entry := range timeline.Data {
//			fmt.Println(entry.Day, entry.Type, entry.Source)
//		}
//	}
func (s *CustomersService) Timeline(ctx context.Context, customerID string, opts CustomerTimelineOptions, reqOpts ...RequestOption) (*CustomerTimeline, error) {
	body := map[string]any{}
	setString(body, "before", string(opts.Before))
	if opts.Limit != 0 {
		body["limit"] = opts.Limit
	}
	call, err := s.customerCall("/v1/customers/timeline", customerID, body)
	if err != nil {
		return nil, err
	}
	return callModel[CustomerTimeline](ctx, s.c, call, reqOpts)
}

// SetAttributes sets up to 50 custom attributes on a customer; a nil value removes that attribute (it is sent as
// JSON null). Names are short code names (^[a-z][a-z0-9_]{0,39}$); values are text up to 100 characters, numbers
// or true/false.
//
// The API refuses (an InvalidRequestError, attribute_not_allowed) values that look like an email address, a
// phone number, a BVN or NIN, a card or bank account number, and names that name a person or contact details
// (name, email, phone, address, …). Never store names or contact details as attributes.
//
//	customer, err := client.Customers.SetAttributes(ctx, user.ID, map[string]any{
//		"plan":             "gold",
//		"orders_this_year": 3,
//		"trial_source":     nil, // removes it
//	})
func (s *CustomersService) SetAttributes(ctx context.Context, customerID string, attributes map[string]any, reqOpts ...RequestOption) (*Customer, error) {
	if err := requireID(customerID, "customer_id"); err != nil {
		return nil, err
	}
	if attributes == nil {
		return nil, localError("invalid_argument", "attributes must be a map of attribute names to values.", "attributes")
	}
	call, err := s.customerCall("/v1/customers/attributes", customerID, map[string]any{"attributes": attributes})
	if err != nil {
		return nil, err
	}
	return callModel[Customer](ctx, s.c, call, reqOpts)
}

// Delete deletes a customer from the Customer Trail: their trail, attributes and segment memberships go at once,
// and a confirmation record (without the ID) is kept. To erase their clicks, installs and goal events too, use
// client.Privacy.CreateRequest.
//
//	deletion, err := client.Customers.Delete(ctx, user.ID)
func (s *CustomersService) Delete(ctx context.Context, customerID string, reqOpts ...RequestOption) (*CustomerDeletion, error) {
	call, err := s.customerCall("/v1/customer-deletions", customerID, nil)
	if err != nil {
		return nil, err
	}
	return callModel[CustomerDeletion](ctx, s.c, call, reqOpts)
}

// GetDeletion fetches a deletion's confirmation record.
//
//	deletion, err := client.Customers.GetDeletion(ctx, "ctd_…")
func (s *CustomersService) GetDeletion(ctx context.Context, deletionID string, reqOpts ...RequestOption) (*CustomerDeletion, error) {
	if err := requireID(deletionID, "deletion_id"); err != nil {
		return nil, err
	}
	return callModel[CustomerDeletion](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/customer-deletions/" + pathSegment(deletionID)}, reqOpts)
}

// SegmentCreateParams are the fields of Segments.Create. Name and Rules are required.
type SegmentCreateParams struct {
	// Name is up to 80 characters.
	Name string
	// Rules is {"match": "all" | "any", "conditions": [...]}, groups one level deep, up to 30 conditions. It is
	// sent as given.
	Rules map[string]any
	// Description is up to 300 characters ("" for none).
	Description string
}

// SegmentUpdateParams are the fields of Segments.Update: only the fields set are changed.
type SegmentUpdateParams struct {
	// Name is the new name ("": unchanged).
	Name string
	// Description is the new description ("": unchanged).
	Description string
	// ClearDescription removes the description (sends JSON null). Not together with Description.
	ClearDescription bool
	// Rules are the new rules (nil: unchanged).
	Rules map[string]any
}

// SegmentMembersOptions are the options of Segments.Members and MembersPage.
type SegmentMembersOptions struct {
	// Limit is 1 to 100 per page (0: the API's default).
	Limit int
	// StartingAfter is the previous page's NextCursor. Members starts from it when it is set.
	StartingAfter string
}

// segmentPath is /v1/segments/<id> with the ID percent-encoded, or an error for an empty ID.
func segmentPath(segmentID string) (string, error) {
	if err := requireID(segmentID, "segment_id"); err != nil {
		return "", err
	}
	return "/v1/segments/" + pathSegment(segmentID), nil
}

// List fetches every segment, with your plan's limit and how many are used (not paged).
//
//	list, err := client.Segments.List(ctx)
//	if err == nil {
//		fmt.Println(len(list.Data), list.Used)
//	}
func (s *SegmentsService) List(ctx context.Context, reqOpts ...RequestOption) (*SegmentList, error) {
	return callModel[SegmentList](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/segments"}, reqOpts)
}

// Get fetches a segment. Size is nil when fewer than 10 customers are in it (SizeText says so).
//
//	segment, err := client.Segments.Get(ctx, "seg_…")
func (s *SegmentsService) Get(ctx context.Context, segmentID string, reqOpts ...RequestOption) (*Segment, error) {
	path, err := segmentPath(segmentID)
	if err != nil {
		return nil, err
	}
	return callModel[Segment](ctx, s.c, &api.Call{Method: "GET", Path: path}, reqOpts)
}

// Create makes a segment from rules. It is counted at once (or in the background for very large audiences).
//
//	segment, err := client.Segments.Create(ctx, clikgate.SegmentCreateParams{
//		Name: "Ready to buy again",
//		Rules: map[string]any{
//			"match":      "all",
//			"conditions": []any{map[string]any{"type": "status", "values": []string{"first_time_buyer"}}},
//		},
//	})
func (s *SegmentsService) Create(ctx context.Context, params SegmentCreateParams, reqOpts ...RequestOption) (*Segment, error) {
	if params.Name == "" {
		return nil, localError("invalid_argument", "name must be a non-empty string.", "name")
	}
	if params.Rules == nil {
		return nil, localError("invalid_argument", "rules must be a map ({match, conditions}).", "rules")
	}
	body := map[string]any{"name": params.Name, "rules": params.Rules}
	setString(body, "description", params.Description)
	return callModel[Segment](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/segments", Body: body}, reqOpts)
}

// Update changes a segment's name, description or rules. Only the fields set are sent; ClearDescription sends
// description null, which removes it.
//
//	segment, err := client.Segments.Update(ctx, "seg_…", clikgate.SegmentUpdateParams{Name: "Buying again soon"})
//	segment, err = client.Segments.Update(ctx, "seg_…", clikgate.SegmentUpdateParams{ClearDescription: true})
func (s *SegmentsService) Update(ctx context.Context, segmentID string, params SegmentUpdateParams, reqOpts ...RequestOption) (*Segment, error) {
	path, err := segmentPath(segmentID)
	if err != nil {
		return nil, err
	}
	body := map[string]any{}
	setString(body, "name", params.Name)
	setString(body, "description", params.Description)
	if err := clearField(body, "description", params.ClearDescription); err != nil {
		return nil, err
	}
	if params.Rules != nil {
		body["rules"] = params.Rules
	}
	return callModel[Segment](ctx, s.c, &api.Call{Method: "PATCH", Path: path, Body: body}, reqOpts)
}

// Delete deletes a segment. A segment another segment uses can't be deleted (a ConflictError, segment_in_use).
//
//	err := client.Segments.Delete(ctx, "seg_…")
func (s *SegmentsService) Delete(ctx context.Context, segmentID string, reqOpts ...RequestOption) error {
	path, err := segmentPath(segmentID)
	if err != nil {
		return err
	}
	_, err = s.c.do(ctx, &api.Call{Method: "DELETE", Path: path}, reqOpts)
	return err
}

// MembersPage fetches one page of a segment's members, newest first, with the exact Total.
//
//	page, err := client.Segments.MembersPage(ctx, "seg_…", clikgate.SegmentMembersOptions{Limit: 100})
func (s *SegmentsService) MembersPage(ctx context.Context, segmentID string, opts SegmentMembersOptions, reqOpts ...RequestOption) (*SegmentMemberPage, error) {
	path, err := segmentPath(segmentID)
	if err != nil {
		return nil, err
	}
	var q query
	if opts.Limit != 0 {
		q.add("limit", opts.Limit)
	}
	if opts.StartingAfter != "" {
		q.add("starting_after", opts.StartingAfter)
	}
	return callModel[SegmentMemberPage](ctx, s.c, &api.Call{Method: "GET", Path: path + "/members", RawQuery: q.encode()}, reqOpts)
}

// Members walks every member of a segment, fetching pages lazily as you call Next.
//
//	it := client.Segments.Members("seg_…", clikgate.SegmentMembersOptions{})
//	for it.Next(ctx) {
//		fmt.Println(it.Current().CustomerID, it.Current().JoinedAt)
//	}
//	if err := it.Err(); err != nil {
//		log.Print(err)
//	}
func (s *SegmentsService) Members(segmentID string, opts SegmentMembersOptions, reqOpts ...RequestOption) *Iter[*SegmentMember] {
	if _, err := segmentPath(segmentID); err != nil {
		return errIter[*SegmentMember](err)
	}
	return newIter(func(ctx context.Context, cursor string) ([]*SegmentMember, bool, string, error) {
		o := opts
		if cursor != "" {
			o.StartingAfter = cursor
		}
		page, err := s.MembersPage(ctx, segmentID, o, reqOpts...)
		if err != nil || page == nil {
			return nil, false, "", err
		}
		return page.Data, page.HasMore, page.NextCursor, nil
	})
}

// Summary fetches a segment's page: size history, who joined and left in the last 7 and 30 days, sample members
// and where it is used.
//
//	summary, err := client.Segments.Summary(ctx, "seg_…")
//	if err == nil {
//		fmt.Println(summary.Last7Days.Joined)
//	}
func (s *SegmentsService) Summary(ctx context.Context, segmentID string, reqOpts ...RequestOption) (*SegmentSummary, error) {
	path, err := segmentPath(segmentID)
	if err != nil {
		return nil, err
	}
	return callModel[SegmentSummary](ctx, s.c, &api.Call{Method: "GET", Path: path + "/summary"}, reqOpts)
}
