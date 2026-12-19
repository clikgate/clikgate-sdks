package clikgate

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestFlowsWebsiteMessagesCodesAndImports(t *testing.T) {
	const customerID = "CUS-88-secret"
	const code = "XMAS-SECRET-1"
	const csv = "day,entered\n2026-12-15,40\n"
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		switch n {
		case 0:
			return 200, `{"object":"list","data":[{"object":"flow","id":"flw_1","people_in_flow":null,"conversions":12,"hidden":{"people_in_flow":"fewer_than_10"},"brand_new":1}],"has_more":true,"next_cursor":"cur_2","live_flows":1,"live_flow_limit":null,"revenue":500}`
		case 1:
			return 200, `{"object":"list","data":[{"object":"flow","id":"flw_2","people_in_flow":40}],"has_more":false,"next_cursor":null}`
		case 2:
			return 200, `{"object":"flow_check","ok":true,"needs_approval":false,"problems":[],"people_at_removed_steps":null}`
		case 3:
			return 200, `{"object":"flow_people_request","accepted":1,"unknown":0,"livemode":false}`
		case 4:
			return 200, `{"object":"flow_results","totals":{"entered":1204,"control":null,"conversion_rate":0.176,"confirmed_revenue_minor":9800000,"hidden":{"control":"withheld"}},"lift":{"available":false,"extra_revenue_minor":null,"verdict":"fewer_than_10"}}`
		case 5:
			return 200, csv
		case 6:
			return 200, `{"object":"website_message_results","totals":{"views":10,"people":null,"click_rate":null},"verdict":null}`
		case 7:
			return 200, `{"object":"discount_code_upload","added":1,"duplicates":0,"refused":0,"refused_by_reason":{},"refused_rows":{},"list":{"object":"discount_code_list","id":"dcl_1","available":1}}`
		case 8:
			return 200, `{"object":"customer_import","id":"cim_1","status":"queued","total_rows":1}`
		default:
			return 204, ``
		}
	}}
	c, log, _ := newTestClient(t, ts)
	ctx := context.Background()

	flows, err := c.Flows.List(&FlowListParams{Status: "live", Limit: 1}).Collect(ctx, 0)
	if err != nil || len(flows) != 2 || flows[0].PeopleInFlow != nil || *flows[0].Conversions != 12 ||
		flows[0].Hidden["people_in_flow"] != HiddenFewerThan10 || *flows[1].PeopleInFlow != 40 {
		t.Fatalf("List: %v %+v", err, flows)
	}
	if !strings.Contains(string(flows[0].RawJSON()), `"brand_new":1`) {
		t.Error("the flow must keep fields this SDK doesn't know")
	}
	if check, err := c.Flows.Check(ctx, "flw_1", nil); err != nil || !check.OK || check.PeopleAtRemovedSteps != nil {
		t.Fatalf("Check: %v %+v", err, check)
	}
	if res, err := c.Flows.AddPeople(ctx, "flw_1", []string{customerID}); err != nil || res.Accepted != 1 {
		t.Fatalf("AddPeople: %v %+v", err, res)
	}
	results, err := c.Flows.Results(ctx, "flw_1", &FlowReportParams{From: "2026-11-01"})
	if err != nil || *results.Totals.Entered != 1204 || results.Totals.Control != nil || *results.Totals.ConversionRate != 0.176 ||
		results.Totals.ConfirmedRevenueMinor != 9800000 || results.Lift.ExtraRevenueMinor != nil || results.Totals.Hidden["control"] != HiddenWithheld {
		t.Fatalf("Results: %v %+v", err, results)
	}
	if text, err := c.Flows.Export(ctx, "flw_1", &FlowExportParams{Report: FlowReportSteps}); err != nil || text != csv {
		t.Fatalf("Export: %v %q", err, text)
	}
	if wm, err := c.WebsiteMessages.Results(ctx, "iam_1", nil); err != nil || wm.Totals.Views != 10 || wm.Totals.People != nil || wm.Verdict != "" {
		t.Fatalf("WebsiteMessages.Results: %v %+v", err, wm)
	}
	if up, err := c.DiscountCodeLists.AddCodes(ctx, "dcl_1", []string{code}); err != nil || up.Added != 1 || up.List == nil || up.List.Available != 1 {
		t.Fatalf("AddCodes: %v %+v", err, up)
	}
	paid := time.Date(2026, 11, 2, 10, 0, 0, 0, time.UTC)
	imp, err := c.CustomerImports.ImportRows(ctx, []ImportRow{{CustomerID: customerID, Attributes: map[string]any{"plan": "gold"},
		Payments: []ImportPayment{{AmountMinor: 250000, Currency: "NGN", PaidAt: Time(paid)}}}})
	if err != nil || imp.Status != "queued" {
		t.Fatalf("ImportRows: %v %+v", err, imp)
	}
	if err := c.DiscountCodeLists.Delete(ctx, "dcl_1"); err != nil {
		t.Fatalf("Delete: %v", err)
	}

	reqs := ts.requests()
	if len(reqs) != 10 {
		t.Fatalf("%d requests", len(reqs))
	}
	for _, r := range reqs {
		if strings.Contains(r.path, customerID) || strings.Contains(r.path, code) {
			t.Errorf("customer ID or code in path %s", r.path)
		}
	}
	if reqs[2].path != "/v1/flows/flw_1/check" || reqs[2].body == nil || len(reqs[2].body) != 0 {
		t.Errorf("check without options must post {}: %+v", reqs[2])
	}
	if reqs[3].path != "/v1/flows/flw_1/people" || reqs[3].idempotencyKey == "" {
		t.Errorf("add people %+v", reqs[3])
	}
	if ids, _ := reqs[3].body["customer_ids"].([]any); len(ids) != 1 || ids[0] != customerID {
		t.Errorf("add people body %v", reqs[3].body)
	}
	rows, _ := reqs[8].body["rows"].([]any)
	row, _ := rows[0].(map[string]any)
	payments, _ := row["payments"].([]any)
	payment, _ := payments[0].(map[string]any)
	if row["customer_id"] != customerID || row["customer_since"] != nil || payment["paid_at"] != "2026-11-02T10:00:00Z" ||
		payment["amount_minor"] != float64(250000) {
		t.Errorf("import body %v", reqs[8].body)
	}
	if reqs[9].method != "DELETE" || reqs[9].path != "/v1/discount-code-lists/dcl_1" {
		t.Errorf("delete %+v", reqs[9])
	}
	for _, secret := range []string{customerID, code, "gold", "250000", "2026-12-15,40"} {
		if log.contains(secret) {
			t.Errorf("%q in the log", secret)
		}
	}
}

func TestFlowsWebsiteMessagesLocalChecks(t *testing.T) {
	ts := &testServer{}
	c, _, _ := newTestClient(t, ts)
	ctx := context.Background()
	param := func(err error) string {
		var e *Error
		if !errors.As(err, &e) || e.Code != "invalid_argument" || e.Kind != KindInvalidRequest || e.HTTPStatus != 0 {
			return "not a local error: " + errString(err)
		}
		return e.Param
	}
	var checks []struct {
		want string
		err  error
	}
	add := func(want string, err error) {
		checks = append(checks, struct {
			want string
			err  error
		}{want, err})
	}
	_, err := c.Flows.Get(ctx, "")
	add("flow_id", err)
	_, err = c.Flows.Update(ctx, "", &FlowUpdateParams{Name: "x"})
	add("flow_id", err)
	_, err = c.Flows.Reject(ctx, "flw_1", "")
	add("reason", err)
	_, err = c.Flows.Reject(ctx, "", "")
	add("flow_id", err)
	_, err = c.Flows.GetVersion(ctx, "flw_1", "")
	add("version_id", err)
	_, err = c.Flows.RestoreVersion(ctx, "", "flv_1")
	add("flow_id", err)
	_, err = c.Flows.AddPeople(ctx, "flw_1", nil)
	add("customer_ids", err)
	_, err = c.Flows.AddPeople(ctx, "", []string{"CUS-1"})
	add("flow_id", err)
	_, err = c.Flows.RemovePeople(ctx, "flw_1", []string{})
	add("customer_ids", err)
	_, err = c.Flows.AddSegment(ctx, "flw_1", "")
	add("segment_id", err)
	_, err = c.Flows.RemoveEveryone(ctx, "")
	add("flow_id", err)
	_, err = c.Flows.AbTestBreakdown(ctx, "flw_1", "", "platform")
	add("step_id", err)
	_, err = c.Flows.AbTestBreakdown(ctx, "flw_1", "stp_1", "")
	add("category", err)
	_, err = c.Flows.PickAbTestWinner(ctx, "flw_1", "stp_1", "")
	add("path_key", err)
	_, err = c.Flows.Breakdown(ctx, "flw_1", "", nil)
	add("category", err)
	_, err = c.Flows.Export(ctx, "", nil)
	add("flow_id", err)
	_, err = c.WebsiteMessages.Get(ctx, "")
	add("message_id", err)
	_, err = c.WebsiteMessages.Reject(ctx, "iam_1", "")
	add("reason", err)
	_, err = c.WebsiteMessages.PickWinner(ctx, "iam_1", "")
	add("variant", err)
	_, err = c.WebsiteMessages.AbBreakdown(ctx, "iam_1", "", nil)
	add("category", err)
	_, err = c.WebsiteMessages.Results(ctx, "", nil)
	add("message_id", err)
	_, err = c.DiscountCodeLists.Get(ctx, "")
	add("list_id", err)
	add("list_id", c.DiscountCodeLists.Delete(ctx, ""))
	_, err = c.DiscountCodeLists.AddCodes(ctx, "dcl_1", nil)
	add("codes", err)
	_, err = c.CustomerImports.ImportRows(ctx, nil)
	add("rows", err)
	_, err = c.CustomerImports.Get(ctx, "")
	add("import_id", err)
	for i, ch := range checks {
		if got := param(ch.err); got != ch.want {
			t.Errorf("check %d: param %q, want %q", i, got, ch.want)
		}
	}
	if n := len(ts.requests()); n != 0 {
		t.Errorf("%d requests sent", n)
	}
}

func TestFlowsCodeSentinels(t *testing.T) {
	cases := map[string]error{
		"flows_unavailable": ErrFlowsUnavailable, "website_messages_unavailable": ErrWebsiteMessagesUnavailable,
		"publish_not_allowed": ErrPublishNotAllowed, "plan_required": ErrPlanRequired,
		"flow_not_live": ErrFlowNotLive, "flow_not_manual": ErrFlowNotManual, "flow_not_paused": ErrFlowNotPaused,
		"live_flow_limit": ErrLiveFlowLimit, "not_waiting_for_approval": ErrNotWaitingForApproval,
		"people_missing": ErrPeopleMissing, "period_invalid": ErrPeriodInvalid, "period_too_long": ErrPeriodTooLong,
		"too_many_codes": ErrTooManyCodes, "attribute_not_allowed": ErrAttributeNotAllowed,
	}
	for code, sentinel := range cases {
		if !errors.Is(error(&Error{Kind: KindConflict, Code: code}), sentinel) {
			t.Errorf("%s: errors.Is with its sentinel = false", code)
		}
		if errors.Is(&Error{Kind: KindConflict, Code: "other"}, sentinel) {
			t.Errorf("%s: sentinel matched another code", code)
		}
	}
}

func TestFlowWebhookAccessors(t *testing.T) {
	entered := eventFrom(t, EventTypeFlowEntered, `{"object":"flow_entry","flow_id":"flw_1","entry_id":"fle_1","customer_id":null,"how":"api","control":true,"livemode":false}`)
	entry := entered.AsFlowEntry()
	if entry == nil || entry.FlowID != "flw_1" || entry.CustomerID != "" || entry.Control == nil || !*entry.Control || entry.ExitReason != "" {
		t.Fatalf("AsFlowEntry on flow.entered: %+v", entry)
	}
	if entered.AsFlowConversion() != nil || entered.AsFlowStepFailure() != nil {
		t.Error("the other flow accessors must give nil on flow.entered")
	}
	exited := eventFrom(t, EventTypeFlowExited, `{"object":"flow_entry","exit_reason":"reached_goal","ended_at":"2026-10-28T08:00:00Z"}`)
	if e := exited.AsFlowEntry(); e == nil || e.ExitReason != "reached_goal" || e.Control != nil {
		t.Fatalf("AsFlowEntry on flow.exited: %+v", e)
	}
	converted := eventFrom(t, EventTypeFlowConverted, `{"object":"flow_conversion","amount_minor":750000,"currency":"NGN"}`)
	if cv := converted.AsFlowConversion(); cv == nil || cv.AmountMinor != 750000 || converted.AsFlowEntry() != nil {
		t.Fatalf("AsFlowConversion: %+v", cv)
	}
	failed := eventFrom(t, EventTypeFlowStepFailed, `{"object":"flow_step_result","step_id":"stp_1","attempts":3,"extra":true}`)
	f := failed.AsFlowStepFailure()
	if f == nil || f.Attempts != 3 || failed.AsFlowEntry() != nil {
		t.Fatalf("AsFlowStepFailure: %+v", f)
	}
	if b, _ := json.Marshal(f); !strings.Contains(string(b), `"extra":true`) {
		t.Error("the typed object must marshal back to the JSON it was read from")
	}
	unsent := eventFrom(t, EventTypeSendRequestFailed, `{"object":"send_request","id":"srq_1","channel":"sms","code":"no_contact"}`).AsSendRequestFailure()
	if unsent == nil || unsent.Code != "no_contact" || unsent.CustomerID != "" {
		t.Fatalf("AsSendRequestFailure: %+v", unsent)
	}
	if eventFrom(t, EventTypeSendRequestCreated, `{"object":"send_request"}`).AsSendRequestFailure() != nil {
		t.Error("AsSendRequestFailure must match only send_request.failed")
	}
	if eventFrom(t, "flow.updated", `{}`).AsFlowEntry() != nil {
		t.Error("AsFlowEntry must match only flow.entered and flow.exited")
	}
	if failed.AsFlowAction() != nil || entered.AsFlowAction() != nil {
		t.Error("AsFlowAction must give nil on another flow event")
	}
	action := eventFrom(t, EventTypeFlowAction, `{"object":"flow_action","event_name":"loan_due","flow_id":"flw_1","step_id":"stp_2","entry_id":"fle_3","details":{"amount":5000,"nested":{"a":[1,2]}},"in_quiet_hours":true,"test":false,"customer_id":"CUS-1","livemode":true,"brand_new":1}`)
	a := action.AsFlowAction()
	if a == nil || a.Object != "flow_action" || a.EventName != "loan_due" || a.FlowID != "flw_1" || a.StepID != "stp_2" || a.EntryID != "fle_3" ||
		fmt.Sprint(a.Details["amount"]) != "5000" || !a.InQuietHours || a.Test || a.CustomerID != "CUS-1" || !a.Livemode {
		t.Fatalf("AsFlowAction: %+v", a)
	}
	if b, _ := json.Marshal(a); !strings.Contains(string(b), `"brand_new":1`) || !strings.Contains(string(b), `"nested":{"a":[1,2]}`) {
		t.Errorf("FlowAction must marshal back to the JSON it was read from: %s", b)
	}
	if action.AsFlowEntry() != nil || action.AsFlowStepFailure() != nil {
		t.Error("the other flow accessors must give nil on flow.action")
	}
	anon := eventFrom(t, EventTypeFlowAction, `{"object":"flow_action","event_name":null,"customer_id":null,"details":{}}`).AsFlowAction()
	if anon == nil || anon.EventName != "" || anon.CustomerID != "" {
		t.Fatalf("AsFlowAction with nulls: %+v", anon)
	}
	absent := eventFrom(t, EventTypeFlowAction, `{"object":"flow_action","test":true,"details":{"n":12345678901234567890}}`).AsFlowAction()
	if b, _ := json.Marshal(absent); !strings.Contains(string(b), `"customer_id":null`) || !strings.Contains(string(b), `"event_name":null`) ||
		!strings.Contains(string(b), `"n":12345678901234567890`) {
		t.Errorf("FlowAction must give event_name and customer_id as null when the API left them out: %s", b)
	}
	var nilEvent *WebhookEvent
	if nilEvent.AsFlowEntry() != nil || nilEvent.AsFlowConversion() != nil || nilEvent.AsFlowStepFailure() != nil || nilEvent.AsFlowAction() != nil {
		t.Error("a nil event must give nil")
	}
}

func TestWebsiteMessagesQVersionsAndChecks(t *testing.T) {
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		switch n {
		case 0:
			return 200, `{"object":"list","data":[{"object":"website_message","id":"iam_1","name":"Free delivery bar"}],"has_more":true,"next_cursor":"cur_2"}`
		case 1:
			return 200, `{"object":"list","data":[],"has_more":false,"next_cursor":null}`
		case 2:
			return 200, `{"object":"list","data":[],"has_more":false,"next_cursor":null,"live_messages":0,"live_message_limit":null}`
		case 3:
			return 200, `{"object":"list","data":[{"object":"website_message_version","id":"iav_1","message_id":"iam_1","version":2,"snapshot":{"format":"top_bar","content":{"blocks":[]}},"published_by":"usr_1","approved_by":null,"created_at":"2026-12-01T10:00:00Z","livemode":false,"brand_new":true}]}`
		default:
			return 200, `{"object":"website_message_checks","ready":false,"approval_required":true,"problems":[{"path":"content.blocks[0]","code":"text_missing","message":"Add the text.","severity":"error","hint":"x"}],"language_summary":"English","livemode":false}`
		}
	}}
	c, _, _ := newTestClient(t, ts)
	ctx := context.Background()

	if items, err := c.WebsiteMessages.List(&WebsiteMessageListParams{Q: "50% off_bar", Status: "live"}).Collect(ctx, 0); err != nil || len(items) != 1 {
		t.Fatalf("List: %v %+v", err, items)
	}
	if _, err := c.WebsiteMessages.ListPage(ctx, &WebsiteMessageListParams{Q: "Bar"}); err != nil {
		t.Fatalf("ListPage: %v", err)
	}
	versions, err := c.WebsiteMessages.Versions(ctx, "iam_1")
	if err != nil || versions.Object != "list" || len(versions.Data) != 1 {
		t.Fatalf("Versions: %v %+v", err, versions)
	}
	v := versions.Data[0]
	if v.Object != "website_message_version" || v.ID != "iav_1" || v.MessageID != "iam_1" || v.Version != 2 ||
		v.Snapshot["format"] != "top_bar" || v.PublishedBy != "usr_1" || v.ApprovedBy != "" || v.CreatedAt != "2026-12-01T10:00:00Z" || v.Livemode {
		t.Fatalf("version: %+v", v)
	}
	if b, _ := json.Marshal(versions); !strings.Contains(string(b), `"brand_new":true`) || !strings.Contains(string(b), `"approved_by":null`) {
		t.Errorf("the versions must marshal back to the JSON they were read from: %s", b)
	}
	checks, err := c.WebsiteMessages.Checks(ctx, "iam_1")
	if err != nil || checks.Object != "website_message_checks" || checks.Ready || !checks.ApprovalRequired ||
		checks.LanguageSummary != "English" || len(checks.Problems) != 1 {
		t.Fatalf("Checks: %v %+v", err, checks)
	}
	if p := checks.Problems[0]; p.Path != "content.blocks[0]" || p.Code != "text_missing" || p.Message != "Add the text." || p.Severity != "error" {
		t.Fatalf("problem: %+v", p)
	}
	if b, _ := json.Marshal(checks); !strings.Contains(string(b), `"hint":"x"`) {
		t.Errorf("the checks must keep fields this SDK doesn't know: %s", b)
	}

	reqs := ts.requests()
	if len(reqs) != 5 {
		t.Fatalf("%d requests", len(reqs))
	}
	if reqs[0].path != "/v1/website-messages" || reqs[0].query != "status=live&q=50%25%20off_bar" {
		t.Errorf("list query %q", reqs[0].query)
	}
	if !strings.Contains(reqs[1].query, "q=50%25%20off_bar") || !strings.Contains(reqs[1].query, "starting_after=cur_2") {
		t.Errorf("the next page must keep q: %q", reqs[1].query)
	}
	if reqs[2].query != "q=Bar" {
		t.Errorf("list page query %q", reqs[2].query)
	}
	if reqs[3].method != "GET" || reqs[3].path != "/v1/website-messages/iam_1/versions" ||
		reqs[4].method != "GET" || reqs[4].path != "/v1/website-messages/iam_1/checks" {
		t.Errorf("versions/checks requests %+v %+v", reqs[3], reqs[4])
	}
}

// One version of a flow in every report, and the methods without options keep sending what they sent.
func TestFlowReportsForOneVersion(t *testing.T) {
	ts := &testServer{answer: func(int, seen) (int, string) { return 200, `{}` }}
	c, _, _ := newTestClient(t, ts)
	ctx := context.Background()
	report := &FlowReportParams{VersionID: "flv_1", From: "2026-11-01"}
	check := func(want string, err error) {
		t.Helper()
		reqs := ts.requests()
		if err != nil || len(reqs) == 0 {
			t.Fatalf("%s: %v", want, err)
		}
		if got := reqs[len(reqs)-1]; got.path+"?"+got.query != "/v1/flows/flw_1/"+want {
			t.Errorf("got %s?%s, want %s", got.path, got.query, want)
		}
	}
	_, err := c.Flows.AbTestsWithOptions(ctx, "flw_1", report)
	check("ab-tests?version_id=flv_1&from=2026-11-01", err)
	_, err = c.Flows.AbTests(ctx, "flw_1", &ReportPeriod{From: "2026-11-01"})
	check("ab-tests?from=2026-11-01", err)
	_, err = c.Flows.BreakdownWithOptions(ctx, "flw_1", BreakdownCountry, report)
	check("breakdown?category=country&version_id=flv_1&from=2026-11-01", err)
	_, err = c.Flows.Breakdown(ctx, "flw_1", BreakdownCountry, nil)
	check("breakdown?category=country", err)
	_, err = c.Flows.AbTestBreakdownWithOptions(ctx, "flw_1", "stp_1", BreakdownPlatform, AbTestBreakdownParams{VersionID: "flv_1"})
	check("ab-tests/stp_1/breakdown?category=platform&version_id=flv_1", err)
	_, err = c.Flows.AbTestBreakdown(ctx, "flw_1", "stp_1", BreakdownPlatform)
	check("ab-tests/stp_1/breakdown?category=platform", err)
	_, err = c.Flows.Export(ctx, "flw_1", &FlowExportParams{Report: FlowReportSteps, VersionID: "flv_1"})
	check("export?report=steps&version_id=flv_1", err)
}
