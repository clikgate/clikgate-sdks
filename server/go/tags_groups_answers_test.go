package clikgate

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

// The API sends exact numbers, 0 to 9 too: they are read as sent and the FewerThan10 flags stay false.
func TestSegmentMovementExactNumbers(t *testing.T) {
	var m SegmentMovement
	if err := json.Unmarshal([]byte(`{"joined":3,"left":0,"withheld":[]}`), &m); err != nil {
		t.Fatal(err)
	}
	if m != (SegmentMovement{Joined: 3, Left: 0}) {
		t.Fatalf("movement: %+v", m)
	}
}

func TestTagsGroupsAndAnswers(t *testing.T) {
	const customerID = "CUS-77-secret"
	const csv = "customer_id,status\r\nCUS-1,repeat\r\n\"Ọjà, ₦\",new\r\n"
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		switch n {
		case 0:
			return 200, `{"object":"customer","id":"ctm_1","tags":["vip"]}`
		case 1, 5:
			return 200, csv
		case 2:
			return 201, `{"object":"segment","id":"seg_1","kind":"manual","rules":{}}`
		case 3:
			return 200, `{"object":"group_members_change","changed":1,"unchanged":0,"not_found":0,"size":3,"size_text":"3 customers now","livemode":false}`
		case 6:
			return 200, `{"object":"segment_page","last_7_days":{"joined":null,"left":3},"last_30_days":{"joined":12,"left":null}}`
		default:
			return 200, `{"object":"list","data":[],"has_more":false,"next_cursor":null}`
		}
	}}
	c, log, _ := newTestClient(t, ts)
	ctx := context.Background()
	customer, err := c.Customers.SetTags(ctx, customerID, CustomerTagsParams{Add: []string{"vip"}})
	if err != nil || len(customer.Tags) != 1 || customer.Tags[0] != "vip" {
		t.Fatalf("SetTags: %v %+v", err, customer)
	}
	if text, err := c.Customers.Export(ctx, CustomerExportParams{Columns: []ExportColumn{ExportColumnCustomerId, ExportColumnStatus}}); err != nil || text != csv {
		t.Fatalf("Export: %v %q", err, text)
	}
	if seg, err := c.Segments.Create(ctx, SegmentCreateParams{Name: "Beta testers", Kind: SegmentKindManual}); err != nil || seg.Kind != SegmentKindManual {
		t.Fatalf("Create manual: %v %+v", err, seg)
	}
	if change, err := c.Segments.AddMembers(ctx, "seg_1", []string{customerID}); err != nil || change.Changed != 1 || change.Size == nil || *change.Size != 3 {
		t.Fatalf("AddMembers: %v %+v", err, change)
	}
	if _, err := c.QuestionAnswers.LookupPage(ctx, customerID, QuestionAnswerLookupOptions{}); err != nil {
		t.Fatal(err)
	}
	if text, err := c.QuestionAnswers.Export(ctx, "iam_1"); err != nil || text != csv {
		t.Fatalf("answers Export: %v %q", err, text)
	}
	summary, err := c.Segments.Summary(ctx, "seg_1")
	if err != nil || !summary.Last7Days.JoinedFewerThan10 || summary.Last7Days.Left != 3 || summary.Last7Days.LeftFewerThan10 ||
		summary.Last30Days.Joined != 12 || !summary.Last30Days.LeftFewerThan10 {
		t.Fatalf("Summary movement: %v %+v", err, summary)
	}
	reqs := ts.requests()
	for _, r := range reqs {
		if strings.Contains(r.path, customerID) {
			t.Errorf("customer ID in path %s", r.path)
		}
	}
	if reqs[0].body["customer_id"] != customerID || reqs[0].body["remove"] != nil {
		t.Errorf("set tags body %v", reqs[0].body)
	}
	if reqs[2].body["kind"] != "manual" || reqs[2].body["rules"] != nil {
		t.Errorf("create body %v", reqs[2].body)
	}
	if reqs[3].path != "/v1/segments/seg_1/members" || reqs[3].idempotencyKey == "" {
		t.Errorf("add members %+v", reqs[3])
	}
	if log.contains(customerID) || log.contains("Ọjà") {
		t.Error("customer ID or CSV in the log")
	}
}

func TestTagsGroupsAndAnswersLocalChecks(t *testing.T) {
	ts := &testServer{}
	c, _, _ := newTestClient(t, ts)
	ctx := context.Background()
	param := func(err error) string {
		var e *Error
		if !errors.As(err, &e) || e.Code != "invalid_argument" {
			return "not a local error: " + errString(err)
		}
		return e.Param
	}
	checks := []struct {
		want string
		err  error
	}{}
	add := func(want string, err error) {
		checks = append(checks, struct {
			want string
			err  error
		}{want, err})
	}
	_, err := c.Customers.SetTags(ctx, "", CustomerTagsParams{Add: []string{"vip"}})
	add("customer_id", err)
	_, err = c.Segments.Create(ctx, SegmentCreateParams{Name: "Rules without rules"})
	add("rules", err)
	_, err = c.Segments.AddMembers(ctx, "seg_1", nil)
	add("customer_ids", err)
	_, err = c.Segments.RemoveMembers(ctx, "seg_1", []string{})
	add("customer_ids", err)
	_, err = c.Segments.AddMembers(ctx, "", []string{"CUS-1"})
	add("segment_id", err)
	_, err = c.QuestionAnswers.ListPage(ctx, "", QuestionAnswerListOptions{})
	add("message_id", err)
	_, err = c.QuestionAnswers.Summary(ctx, "")
	add("message_id", err)
	_, err = c.QuestionAnswers.Export(ctx, "")
	add("message_id", err)
	_, err = c.QuestionAnswers.LookupPage(ctx, "", QuestionAnswerLookupOptions{})
	add("customer_id", err)
	lookup := c.QuestionAnswers.Lookup("", QuestionAnswerLookupOptions{})
	lookup.Next(ctx)
	add("customer_id", lookup.Err())
	it := c.QuestionAnswers.List("", QuestionAnswerListOptions{})
	it.Next(ctx)
	add("message_id", it.Err())
	for i, ch := range checks {
		if got := param(ch.err); got != ch.want {
			t.Errorf("check %d: param %q, want %q", i, got, ch.want)
		}
	}
	if n := len(ts.requests()); n != 0 {
		t.Errorf("%d requests sent", n)
	}
}

func errString(err error) string {
	if err == nil {
		return "nil"
	}
	return err.Error()
}

func TestTagsInUseTagFilterAndPagedLookup(t *testing.T) {
	const customerID = "CUS-77-secret"
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		switch n {
		case 0:
			return 200, `{"object":"list","data":[{"tag":"vip","customers":null,"customers_text":"Fewer than 10"}]}`
		case 1:
			return 200, "customer_id\r\n"
		case 2:
			return 200, `{"object":"list","data":[{"object":"question_answer","id":"qan_1"}],"has_more":true,"next_cursor":"cur_1"}`
		default:
			return 200, `{"object":"list","data":[{"object":"question_answer","id":"qan_2"}],"has_more":false,"next_cursor":null}`
		}
	}}
	c, _, _ := newTestClient(t, ts)
	ctx := context.Background()
	tags, err := c.Customers.ListTags(ctx)
	if err != nil || len(tags.Data) != 1 || tags.Data[0].Customers != nil || tags.Data[0].Tag != "vip" {
		t.Fatalf("ListTags: %v %+v", err, tags)
	}
	if _, err := c.Customers.Export(ctx, CustomerExportParams{Filters: &CustomerFilters{Tag: []string{"vip"}},
		Columns: []ExportColumn{ExportColumnCustomerId, ExportColumnLastActivityAt}}); err != nil {
		t.Fatal(err)
	}
	it := c.QuestionAnswers.Lookup(customerID, QuestionAnswerLookupOptions{Limit: 1})
	var ids []string
	for it.Next(ctx) {
		ids = append(ids, it.Current().ID)
	}
	if it.Err() != nil || strings.Join(ids, ",") != "qan_1,qan_2" {
		t.Fatalf("Lookup: %v %v", it.Err(), ids)
	}
	reqs := ts.requests()
	if reqs[0].method != "GET" || reqs[0].path != "/v1/customers/tags" {
		t.Errorf("list tags %+v", reqs[0])
	}
	filters, _ := reqs[1].body["filters"].(map[string]any)
	if cols, _ := reqs[1].body["columns"].([]any); len(cols) != 2 || cols[1] != "last_activity_at" || filters["tag"] == nil {
		t.Errorf("export body %v", reqs[1].body)
	}
	if reqs[3].body["starting_after"] != "cur_1" || reqs[3].body["customer_id"] != customerID || reqs[2].idempotencyKey == reqs[3].idempotencyKey {
		t.Errorf("second lookup page %+v", reqs[3])
	}
}

func TestTagsGroupsAnswersCodeSentinels(t *testing.T) {
	cases := map[string]error{
		"invalid_tag": ErrInvalidTag, "tag_not_allowed": ErrTagNotAllowed, "no_tags": ErrNoTags,
		"too_many_tags": ErrTooManyTags, "invalid_columns": ErrInvalidColumns,
		"manual_group_rules": ErrManualGroupRules, "not_a_manual_group": ErrNotAManualGroup,
		"question_blocks_unavailable": ErrQuestionBlocksUnavailable,
		"tap_to_reveal_unavailable":   ErrTapToRevealUnavailable, "invalid_cursor": ErrInvalidCursor,
	}
	for code, sentinel := range cases {
		err := error(&Error{Kind: KindInvalidRequest, Code: code})
		if !errors.Is(err, sentinel) {
			t.Errorf("%s: errors.Is with its sentinel = false", code)
		}
		if errors.Is(&Error{Kind: KindInvalidRequest, Code: "other"}, sentinel) {
			t.Errorf("%s: sentinel matched another code", code)
		}
	}
}
