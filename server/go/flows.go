package clikgate

import (
	"context"

	"github.com/clikgate/clikgate-go/api"
)

// Flows (SPEC section 36): journeys people move through (waits, messages, splits, actions), their versions, the
// people in them and their reports. Flows need the plan that includes them and are turned on per organisation
// (a PermissionError, flows_unavailable, otherwise).
//
// Customer IDs go in request bodies only, never in a URL path or query, and the SDK never logs them; nor the CSV
// text of an export. Local errors name the argument (customer_ids), never a value.

// FlowListParams are the filters of Flows.List and ListPage. A field left at its zero value is not sent.
type FlowListParams struct {
	// Status is draft, waiting_for_approval, live, paused or archived.
	Status string
	// Q keeps the flows whose name contains the text, in any case (1 to 100 characters).
	Q string
	// From and To are the period of the totals: dates (YYYY-MM-DD) in your organisation's time zone; the default
	// is the last 30 days.
	From string
	To   string
	// Limit is 1 to 100 per page (0: the API's default, 25).
	Limit int
	// StartingAfter is the previous page's NextCursor. List starts from it when it is set.
	StartingAfter string
	// EndingBefore gives the page before this cursor (ListPage only).
	EndingBefore string
}

// FlowCreateParams are the fields of Flows.Create. Name is required.
type FlowCreateParams struct {
	// Name is the flow's name.
	Name string
	// Description is up to 500 characters ("": not sent).
	Description string
	// Definition is the flow's steps, as the dashboard's flow editor builds them (sent as given; nil: not sent).
	// A step sent without an ID gets a new one.
	Definition map[string]any
	// TemplateKey starts the flow from one of the dashboard's templates ("": not sent).
	TemplateKey string
}

// FlowUpdateParams are the fields of Flows.Update: only the fields set are sent.
type FlowUpdateParams struct {
	Name        string
	Description string
	// Definition replaces the draft's steps (sent as given).
	Definition map[string]any
	// Canvas is where the steps sit on the editor's canvas (sent as given).
	Canvas map[string]any
}

// The move policies of Flows.Check and Publish (FlowPublishParams.MovePolicy).
const (
	// MovePolicyStay: people already in the flow stay on their version.
	MovePolicyStay = "stay"
	// MovePolicyMoveAtNextStep: people already in the flow move to the new version at their next step.
	MovePolicyMoveAtNextStep = "move_at_next_step"
)

// FlowPublishParams are the options of Flows.Check and Publish. A field left at "" is not sent.
type FlowPublishParams struct {
	// MovePolicy is MovePolicyStay or MovePolicyMoveAtNextStep.
	MovePolicy string
	// Note says what changed (kept on the version).
	Note string
}

// ReportPeriod is the period of a report: dates (YYYY-MM-DD) in your organisation's time zone. The default is
// the last 30 days; a period the API refuses is an InvalidRequestError (period_invalid, period_too_long).
type ReportPeriod struct {
	From string
	To   string
}

// FlowReportParams are the options of Flows.Results, Performance, AbTestsWithOptions and BreakdownWithOptions.
type FlowReportParams struct {
	// VersionID keeps one version of the flow (flv_…).
	VersionID string
	From      string
	To        string
}

// The reports of Flows.Export (FlowExportParams.Report).
const (
	FlowReportResults = "results"
	FlowReportSteps   = "steps"
	FlowReportAbTests = "ab_tests"
)

// FlowExportParams are the options of Flows.Export.
type FlowExportParams struct {
	// Report is FlowReportResults (the default), FlowReportSteps or FlowReportAbTests.
	Report string
	From   string
	To     string
	// VersionID keeps one version of the flow (flv_…; "": every version).
	VersionID string
}

// AbTestBreakdownParams are the options of Flows.AbTestBreakdownWithOptions.
type AbTestBreakdownParams struct {
	// VersionID keeps one version of the flow (flv_…; "": every version).
	VersionID string
}

// The categories of Flows.Breakdown, Flows.AbTestBreakdown and WebsiteMessages.AbBreakdown. The SDK sends any
// other text as given.
const (
	BreakdownSource       = "source"
	BreakdownCampaign     = "campaign"
	BreakdownPartner      = "partner"
	BreakdownAgent        = "agent"
	BreakdownSegment      = "segment"
	BreakdownPlatform     = "platform"
	BreakdownAppLanguage  = "app_language"
	BreakdownCountry      = "country"
	BreakdownHasApp       = "has_app"
	BreakdownPaidBefore   = "paid_before"
	BreakdownCustomerKind = "customer_kind"
)

// addPeriod adds from and to (when set) to a query.
func (q *query) addPeriod(p *ReportPeriod) {
	if p == nil {
		return
	}
	setQuery(q, "from", p.From)
	setQuery(q, "to", p.To)
}

// setQuery adds a text value when it isn't "".
func setQuery(q *query, key, value string) {
	if value != "" {
		q.add(key, value)
	}
}

// requireText refuses an empty text argument before anything is sent (invalid_argument, param the argument).
func requireText(value, name string) error {
	return requireID(value, name)
}

// flowPath is /v1/flows/<id> with the ID percent-encoded, or an error for an empty ID.
func flowPath(flowID string) (string, error) {
	if err := requireID(flowID, "flow_id"); err != nil {
		return "", err
	}
	return "/v1/flows/" + pathSegment(flowID), nil
}

// flowCall sends a call to a path under a flow and reads the answer into T.
func flowCall[T any](ctx context.Context, s *FlowsService, method, flowID, suffix, rawQuery string, body map[string]any, reqOpts []RequestOption) (*T, error) {
	path, err := flowPath(flowID)
	if err != nil {
		return nil, err
	}
	call := &api.Call{Method: method, Path: path + suffix, RawQuery: rawQuery}
	if body != nil {
		call.Body = body
	}
	return callModel[T](ctx, s.c, call, reqOpts)
}

// listQuery is the query of Flows.List and ListPage.
func (p *FlowListParams) query() string {
	var q query
	if p == nil {
		return ""
	}
	setQuery(&q, "status", p.Status)
	setQuery(&q, "q", p.Q)
	setQuery(&q, "from", p.From)
	setQuery(&q, "to", p.To)
	if p.Limit != 0 {
		q.add("limit", p.Limit)
	}
	setQuery(&q, "starting_after", p.StartingAfter)
	setQuery(&q, "ending_before", p.EndingBefore)
	return q.encode()
}

// ListPage fetches one page of flows, with the period totals (live flows, your plan's limit, conversions,
// revenue). The next page: the same params with StartingAfter set to the page's NextCursor.
//
//	page, err := client.Flows.ListPage(ctx, &clikgate.FlowListParams{Status: "live", Limit: 50})
//	if err == nil {
//		fmt.Println(page.LiveFlows, page.ConversionsText)
//	}
func (s *FlowsService) ListPage(ctx context.Context, params *FlowListParams, reqOpts ...RequestOption) (*FlowPage, error) {
	return callModel[FlowPage](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/flows", RawQuery: params.query()}, reqOpts)
}

// List walks every flow, fetching pages lazily as you call Next.
//
//	it := client.Flows.List(&clikgate.FlowListParams{Q: "welcome"})
//	for it.Next(ctx) {
//		fmt.Println(it.Current().Name, it.Current().Status, it.Current().PeopleInFlowText)
//	}
//	if err := it.Err(); err != nil {
//		log.Print(err)
//	}
func (s *FlowsService) List(params *FlowListParams, reqOpts ...RequestOption) *Iter[*FlowListItem] {
	return newIter(func(ctx context.Context, cursor string) ([]*FlowListItem, bool, string, error) {
		var p FlowListParams
		if params != nil {
			p = *params
		}
		p.EndingBefore = ""
		if cursor != "" {
			p.StartingAfter = cursor
		}
		page, err := s.ListPage(ctx, &p, reqOpts...)
		if err != nil || page == nil {
			return nil, false, "", err
		}
		return page.Data, page.HasMore, page.NextCursor, nil
	})
}

// Get fetches a flow with its definition.
//
//	flow, err := client.Flows.Get(ctx, "flw_…")
func (s *FlowsService) Get(ctx context.Context, flowID string, reqOpts ...RequestOption) (*Flow, error) {
	return flowCall[Flow](ctx, s, "GET", flowID, "", "", nil, reqOpts)
}

// Create makes a draft flow, empty, from a definition, or from a template.
//
//	flow, err := client.Flows.Create(ctx, &clikgate.FlowCreateParams{Name: "Welcome series", TemplateKey: "welcome"})
func (s *FlowsService) Create(ctx context.Context, params *FlowCreateParams, reqOpts ...RequestOption) (*Flow, error) {
	body := map[string]any{}
	if params != nil {
		setString(body, "name", params.Name)
		setString(body, "description", params.Description)
		if params.Definition != nil {
			body["definition"] = params.Definition
		}
		setString(body, "template_key", params.TemplateKey)
	}
	return callModel[Flow](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/flows", Body: body}, reqOpts)
}

// Update changes a flow's name, description, definition or canvas. Changes to a live flow go to its draft; publish
// them with Publish.
//
//	flow, err := client.Flows.Update(ctx, "flw_…", &clikgate.FlowUpdateParams{Name: "Welcome, shorter"})
func (s *FlowsService) Update(ctx context.Context, flowID string, params *FlowUpdateParams, reqOpts ...RequestOption) (*Flow, error) {
	body := map[string]any{}
	if params != nil {
		setString(body, "name", params.Name)
		setString(body, "description", params.Description)
		if params.Definition != nil {
			body["definition"] = params.Definition
		}
		if params.Canvas != nil {
			body["canvas"] = params.Canvas
		}
	}
	return flowCall[Flow](ctx, s, "PATCH", flowID, "", "", body, reqOpts)
}

// Archive archives a flow (everyone in it leaves) and returns it with status archived.
//
//	flow, err := client.Flows.Archive(ctx, "flw_…")
func (s *FlowsService) Archive(ctx context.Context, flowID string, reqOpts ...RequestOption) (*Flow, error) {
	return flowCall[Flow](ctx, s, "DELETE", flowID, "", "", nil, reqOpts)
}

// publishBody is the given FlowPublishParams fields ({} when none).
func (p *FlowPublishParams) body() map[string]any {
	body := map[string]any{}
	if p != nil {
		setString(body, "move_policy", p.MovePolicy)
		setString(body, "note", p.Note)
	}
	return body
}

// Check tells what publishing the flow's draft would do: its problems, whether it needs approval and how many
// people are at steps the new version removes. Nothing changes.
//
//	check, err := client.Flows.Check(ctx, "flw_…", nil)
//	if err == nil && !check.OK {
//		for _, p := range check.Problems {
//			fmt.Println(p.Severity, p.Message)
//		}
//	}
func (s *FlowsService) Check(ctx context.Context, flowID string, params *FlowPublishParams, reqOpts ...RequestOption) (*FlowCheck, error) {
	return flowCall[FlowCheck](ctx, s, "POST", flowID, "/check", "", params.body(), reqOpts)
}

// Publish publishes the flow's draft (or sends it for approval when your organisation needs one). Too many live
// flows is a ConflictError (live_flow_limit); a key that may not publish, a PermissionError (publish_not_allowed).
//
//	flow, err := client.Flows.Publish(ctx, "flw_…", &clikgate.FlowPublishParams{MovePolicy: clikgate.MovePolicyStay, Note: "Shorter wait"})
func (s *FlowsService) Publish(ctx context.Context, flowID string, params *FlowPublishParams, reqOpts ...RequestOption) (*Flow, error) {
	return flowCall[Flow](ctx, s, "POST", flowID, "/publish", "", params.body(), reqOpts)
}

// Approve approves a flow waiting for approval, which publishes it.
//
//	flow, err := client.Flows.Approve(ctx, "flw_…")
func (s *FlowsService) Approve(ctx context.Context, flowID string, reqOpts ...RequestOption) (*Flow, error) {
	return flowCall[Flow](ctx, s, "POST", flowID, "/approve", "", nil, reqOpts)
}

// Reject sends a flow waiting for approval back to draft, with the reason.
//
//	flow, err := client.Flows.Reject(ctx, "flw_…", "Wrong discount")
func (s *FlowsService) Reject(ctx context.Context, flowID, reason string, reqOpts ...RequestOption) (*Flow, error) {
	if _, err := flowPath(flowID); err != nil {
		return nil, err
	}
	if err := requireText(reason, "reason"); err != nil {
		return nil, err
	}
	return flowCall[Flow](ctx, s, "POST", flowID, "/reject", "", map[string]any{"reason": reason}, reqOpts)
}

// Pause pauses a live flow: nobody new enters and the people in it wait.
//
//	flow, err := client.Flows.Pause(ctx, "flw_…")
func (s *FlowsService) Pause(ctx context.Context, flowID string, reqOpts ...RequestOption) (*Flow, error) {
	return flowCall[Flow](ctx, s, "POST", flowID, "/pause", "", nil, reqOpts)
}

// Resume resumes a paused flow.
//
//	flow, err := client.Flows.Resume(ctx, "flw_…")
func (s *FlowsService) Resume(ctx context.Context, flowID string, reqOpts ...RequestOption) (*Flow, error) {
	return flowCall[Flow](ctx, s, "POST", flowID, "/resume", "", nil, reqOpts)
}

// Duplicate copies a flow into a new draft and returns the copy.
//
//	copy, err := client.Flows.Duplicate(ctx, "flw_…")
func (s *FlowsService) Duplicate(ctx context.Context, flowID string, reqOpts ...RequestOption) (*Flow, error) {
	return flowCall[Flow](ctx, s, "POST", flowID, "/duplicate", "", nil, reqOpts)
}

// Versions lists every version of a flow (not paged).
//
//	versions, err := client.Flows.Versions(ctx, "flw_…")
func (s *FlowsService) Versions(ctx context.Context, flowID string, reqOpts ...RequestOption) (*FlowVersionList, error) {
	return flowCall[FlowVersionList](ctx, s, "GET", flowID, "/versions", "", nil, reqOpts)
}

// versionSuffix is /versions/<id>, or an error for an empty flow or version ID (the flow ID is checked first).
func versionSuffix(flowID, versionID string) (string, error) {
	if _, err := flowPath(flowID); err != nil {
		return "", err
	}
	if err := requireID(versionID, "version_id"); err != nil {
		return "", err
	}
	return "/versions/" + pathSegment(versionID), nil
}

// GetVersion fetches one version of a flow.
//
//	version, err := client.Flows.GetVersion(ctx, "flw_…", "flv_…")
func (s *FlowsService) GetVersion(ctx context.Context, flowID, versionID string, reqOpts ...RequestOption) (*FlowVersion, error) {
	suffix, err := versionSuffix(flowID, versionID)
	if err != nil {
		return nil, err
	}
	return flowCall[FlowVersion](ctx, s, "GET", flowID, suffix, "", nil, reqOpts)
}

// RestoreVersion makes an earlier version the flow's draft.
//
//	flow, err := client.Flows.RestoreVersion(ctx, "flw_…", "flv_…")
func (s *FlowsService) RestoreVersion(ctx context.Context, flowID, versionID string, reqOpts ...RequestOption) (*Flow, error) {
	suffix, err := versionSuffix(flowID, versionID)
	if err != nil {
		return nil, err
	}
	return flowCall[Flow](ctx, s, "POST", flowID, suffix+"/restore", "", nil, reqOpts)
}

// changePeople posts a body to /people or /people/remove after checking the flow ID.
func (s *FlowsService) changePeople(ctx context.Context, flowID, suffix string, body func() (map[string]any, error), reqOpts []RequestOption) (*FlowPeopleResult, error) {
	if _, err := flowPath(flowID); err != nil {
		return nil, err
	}
	b, err := body()
	if err != nil {
		return nil, err
	}
	return flowCall[FlowPeopleResult](ctx, s, "POST", flowID, suffix, "", b, reqOpts)
}

// AddPeople adds people to a live flow that starts by hand, by your own customer IDs (1 to 10,000 per call, as
// IdentifyUser sent them; in the body, never logged). The flow's entry checks still apply. A flow that isn't live
// or doesn't start by hand is a ConflictError (flow_not_live, flow_not_manual).
//
//	result, err := client.Flows.AddPeople(ctx, flowID, []string{user.ID})
//	if err == nil {
//		fmt.Println(result.Accepted, result.Unknown)
//	}
func (s *FlowsService) AddPeople(ctx context.Context, flowID string, customerIDs []string, reqOpts ...RequestOption) (*FlowPeopleResult, error) {
	return s.changePeople(ctx, flowID, "/people", func() (map[string]any, error) { return customerIDsBody(customerIDs) }, reqOpts)
}

// AddSegment adds the members of a segment (seg_…) to a live flow that starts by hand.
//
//	result, err := client.Flows.AddSegment(ctx, "flw_…", "seg_…")
func (s *FlowsService) AddSegment(ctx context.Context, flowID, segmentID string, reqOpts ...RequestOption) (*FlowPeopleResult, error) {
	return s.changePeople(ctx, flowID, "/people", func() (map[string]any, error) {
		if err := requireID(segmentID, "segment_id"); err != nil {
			return nil, err
		}
		return map[string]any{"segment_id": segmentID}, nil
	}, reqOpts)
}

// RemovePeople takes people out of a flow by your own customer IDs (1 to 10,000 per call).
//
//	result, err := client.Flows.RemovePeople(ctx, "flw_…", []string{user.ID})
func (s *FlowsService) RemovePeople(ctx context.Context, flowID string, customerIDs []string, reqOpts ...RequestOption) (*FlowPeopleResult, error) {
	return s.changePeople(ctx, flowID, "/people/remove", func() (map[string]any, error) { return customerIDsBody(customerIDs) }, reqOpts)
}

// RemoveEveryone takes everyone out of a flow.
//
//	result, err := client.Flows.RemoveEveryone(ctx, "flw_…")
func (s *FlowsService) RemoveEveryone(ctx context.Context, flowID string, reqOpts ...RequestOption) (*FlowPeopleResult, error) {
	return s.changePeople(ctx, flowID, "/people/remove", func() (map[string]any, error) {
		return map[string]any{"everyone": true}, nil
	}, reqOpts)
}

// reportQuery is version_id, from and to (when set).
func (p *FlowReportParams) query() string {
	var q query
	p.addTo(&q)
	return q.encode()
}

func (p *FlowReportParams) addTo(q *query) {
	if p != nil {
		setQuery(q, "version_id", p.VersionID)
		setQuery(q, "from", p.From)
		setQuery(q, "to", p.To)
	}
}

// report is the period as the options of a flow's report (nil for none).
func (p *ReportPeriod) report() *FlowReportParams {
	if p == nil {
		return nil
	}
	return &FlowReportParams{From: p.From, To: p.To}
}

// Results gives a flow's results in a period: totals, why people ended or didn't enter, the daily trend and the
// lift over the control group. Counts of 1 to 9 are nil, with Hidden saying why.
//
//	results, err := client.Flows.Results(ctx, "flw_…", &clikgate.FlowReportParams{From: "2026-11-01", To: "2026-11-30"})
//	if err == nil {
//		fmt.Println(results.Totals.Entered, results.Totals.ConfirmedRevenueMinor, results.Lift.Verdict)
//	}
func (s *FlowsService) Results(ctx context.Context, flowID string, params *FlowReportParams, reqOpts ...RequestOption) (*FlowResults, error) {
	return flowCall[FlowResults](ctx, s, "GET", flowID, "/results", params.query(), nil, reqOpts)
}

// Performance gives the flow map: each step and arrow with how many people went where.
//
//	perf, err := client.Flows.Performance(ctx, "flw_…", nil)
func (s *FlowsService) Performance(ctx context.Context, flowID string, params *FlowReportParams, reqOpts ...RequestOption) (*FlowPerformance, error) {
	return flowCall[FlowPerformance](ctx, s, "GET", flowID, "/performance", params.query(), nil, reqOpts)
}

// AbTests gives the results of the flow's A/B test steps.
//
//	tests, err := client.Flows.AbTests(ctx, "flw_…", &clikgate.ReportPeriod{From: "2026-11-17"})
func (s *FlowsService) AbTests(ctx context.Context, flowID string, period *ReportPeriod, reqOpts ...RequestOption) (*FlowAbTests, error) {
	return s.AbTestsWithOptions(ctx, flowID, period.report(), reqOpts...)
}

// AbTestsWithOptions is AbTests for one version of the flow (VersionID), a period, or both.
//
//	tests, err := client.Flows.AbTestsWithOptions(ctx, "flw_…", &clikgate.FlowReportParams{VersionID: "flv_…"})
func (s *FlowsService) AbTestsWithOptions(ctx context.Context, flowID string, params *FlowReportParams, reqOpts ...RequestOption) (*FlowAbTests, error) {
	return flowCall[FlowAbTests](ctx, s, "GET", flowID, "/ab-tests", params.query(), nil, reqOpts)
}

// AbTestBreakdown splits an A/B test step's paths by a category (BreakdownPlatform, BreakdownCountry, …). It is
// for looking, not deciding.
//
//	breakdown, err := client.Flows.AbTestBreakdown(ctx, "flw_…", "stp_…", clikgate.BreakdownPlatform)
func (s *FlowsService) AbTestBreakdown(ctx context.Context, flowID, stepID, category string, reqOpts ...RequestOption) (*AbTestBreakdown, error) {
	return s.AbTestBreakdownWithOptions(ctx, flowID, stepID, category, AbTestBreakdownParams{}, reqOpts...)
}

// AbTestBreakdownWithOptions is AbTestBreakdown for one version of the flow.
//
//	breakdown, err := client.Flows.AbTestBreakdownWithOptions(ctx, "flw_…", "stp_…", clikgate.BreakdownPlatform,
//		clikgate.AbTestBreakdownParams{VersionID: "flv_…"})
func (s *FlowsService) AbTestBreakdownWithOptions(ctx context.Context, flowID, stepID, category string, params AbTestBreakdownParams, reqOpts ...RequestOption) (*AbTestBreakdown, error) {
	if _, err := flowPath(flowID); err != nil {
		return nil, err
	}
	if err := requireID(stepID, "step_id"); err != nil {
		return nil, err
	}
	if err := requireText(category, "category"); err != nil {
		return nil, err
	}
	var q query
	q.add("category", category)
	setQuery(&q, "version_id", params.VersionID)
	return flowCall[AbTestBreakdown](ctx, s, "GET", flowID, "/ab-tests/"+pathSegment(stepID)+"/breakdown", q.encode(), nil, reqOpts)
}

// PickAbTestWinner ends an A/B test step: everyone takes the path with this key from now on.
//
//	flow, err := client.Flows.PickAbTestWinner(ctx, "flw_…", "stp_…", "b")
func (s *FlowsService) PickAbTestWinner(ctx context.Context, flowID, stepID, pathKey string, reqOpts ...RequestOption) (*Flow, error) {
	if _, err := flowPath(flowID); err != nil {
		return nil, err
	}
	if err := requireID(stepID, "step_id"); err != nil {
		return nil, err
	}
	if err := requireText(pathKey, "path_key"); err != nil {
		return nil, err
	}
	return flowCall[Flow](ctx, s, "POST", flowID, "/ab-tests/"+pathSegment(stepID)+"/winner", "", map[string]any{"path_key": pathKey}, reqOpts)
}

// Breakdown splits a flow's results by a category (BreakdownCountry, BreakdownSource, …).
//
//	breakdown, err := client.Flows.Breakdown(ctx, "flw_…", clikgate.BreakdownCountry, nil)
func (s *FlowsService) Breakdown(ctx context.Context, flowID, category string, period *ReportPeriod, reqOpts ...RequestOption) (*FlowBreakdown, error) {
	return s.BreakdownWithOptions(ctx, flowID, category, period.report(), reqOpts...)
}

// BreakdownWithOptions is Breakdown for one version of the flow (VersionID), a period, or both.
//
//	breakdown, err := client.Flows.BreakdownWithOptions(ctx, "flw_…", clikgate.BreakdownCountry,
//		&clikgate.FlowReportParams{VersionID: "flv_…"})
func (s *FlowsService) BreakdownWithOptions(ctx context.Context, flowID, category string, params *FlowReportParams, reqOpts ...RequestOption) (*FlowBreakdown, error) {
	if _, err := flowPath(flowID); err != nil {
		return nil, err
	}
	if err := requireText(category, "category"); err != nil {
		return nil, err
	}
	var q query
	q.add("category", category)
	params.addTo(&q)
	return flowCall[FlowBreakdown](ctx, s, "GET", flowID, "/breakdown", q.encode(), nil, reqOpts)
}

// Export gives a flow report as a CSV file and returns its text (never logged).
//
//	csv, err := client.Flows.Export(ctx, "flw_…", &clikgate.FlowExportParams{Report: clikgate.FlowReportSteps})
//	if err == nil {
//		os.WriteFile("flow-steps.csv", []byte(csv), 0o600)
//	}
func (s *FlowsService) Export(ctx context.Context, flowID string, params *FlowExportParams, reqOpts ...RequestOption) (string, error) {
	path, err := flowPath(flowID)
	if err != nil {
		return "", err
	}
	var q query
	if params != nil {
		setQuery(&q, "report", params.Report)
		setQuery(&q, "version_id", params.VersionID)
		setQuery(&q, "from", params.From)
		setQuery(&q, "to", params.To)
	}
	return csvCall(ctx, s.c, &api.Call{Method: "GET", Path: path + "/export", RawQuery: q.encode()}, reqOpts)
}
