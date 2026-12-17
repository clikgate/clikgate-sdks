package clikgate

import (
	"context"
	"errors"
	"strings"
	"testing"
)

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
			return 200, `{"object":"group_members_change","changed":1,"unchanged":0,"not_found":0,"size":null,"size_text":"Fewer than 10","livemode":false}`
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
	if text, err := c.Customers.Export(ctx, CustomerExportParams{Columns: []string{ExportColumnCustomerID, ExportColumnStatus}}); err != nil || text != csv {
		t.Fatalf("Export: %v %q", err, text)
	}
	if seg, err := c.Segments.Create(ctx, SegmentCreateParams{Name: "Beta testers", Kind: SegmentKindManual}); err != nil || seg.Kind != SegmentKindManual {
		t.Fatalf("Create manual: %v %+v", err, seg)
	}
	if change, err := c.Segments.AddMembers(ctx, "seg_1", []string{customerID}); err != nil || change.Changed != 1 || change.Size != nil {
		t.Fatalf("AddMembers: %v %+v", err, change)
	}
	if _, err := c.QuestionAnswers.Lookup(ctx, customerID, QuestionAnswerLookupOptions{}); err != nil {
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
	_, err = c.QuestionAnswers.Lookup(ctx, "", QuestionAnswerLookupOptions{})
	add("customer_id", err)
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
