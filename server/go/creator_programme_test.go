package clikgate

import (
	"context"
	"errors"
	"testing"
)

const creatorEarningJSON = `{"object":"partner_earning","id":"pen_1","program_id":"ppg_1","partner_id":"prt_1","kind":"rule","status":"approved",` +
	`"reward_type":"in_app","amount_minor":0,"currency":"NGN","reward_key":"premium_1m","quantity":1,"value_minor":250000,` +
	`"delivery":"server","delivery_status":"requested","hold_extended_days":0,"livemode":true,"brand_new":1}`

func TestCreatorProgrammeDecisionsAndDelivery(t *testing.T) {
	const note = "Secret KYC note"
	ts := &testServer{answer: func(n int, s seen) (int, string) { return 200, creatorEarningJSON }}
	c, log, _ := newTestClient(t, ts)
	ctx := context.Background()
	cp := c.CreatorProgramme
	e, err := cp.Approve(ctx, "ppg_1", "pen_1")
	if err != nil || e.RewardKey != "premium_1m" || *e.Quantity != 1 || *e.ValueMinor != 250000 || e.DeliveryStatus != "requested" {
		t.Fatalf("Approve: %v %+v", err, e)
	}
	must := func(_ *CreatorEarning, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(cp.Reject(ctx, "ppg_1", "pen_1", CreatorRejectParams{ReasonCode: RejectReasonNotEligible, Note: note}))
	must(cp.Hold(ctx, "ppg_1", "pen_1", CreatorHoldParams{Days: 30, ReasonCode: RejectReasonOther}))
	must(cp.Reverse(ctx, "ppg_1", "pen_1", CreatorReverseParams{ReasonCode: RejectReasonRefunded}))
	must(cp.MarkDelivered(ctx, "ppg_1", "pen_1", CreatorDeliveredParams{}))
	must(cp.MarkDelivered(ctx, "ppg_1", "pen_1", CreatorDeliveredParams{Reference: "GRANT-1"}))
	must(cp.MarkDeliveryFailed(ctx, "ppg_1", "pen_1", CreatorDeliveryFailedParams{Reason: DeliveryFailReasonUserNotFound}))
	must(cp.RetryDelivery(ctx, "ppg_1", "pen_1"))
	must(cp.MarkGiven(ctx, "ppg_1", "pen_1", CreatorDeliveredParams{}))
	must(cp.CreateTestReward(ctx, "ppg_1"))

	base := "/v1/partner-programs/ppg_1/earnings/pen_1/"
	reqs := ts.requests()
	want := []struct {
		path   string
		body   map[string]any
		noBody bool
	}{
		{base + "approve", nil, true},
		{base + "reject", map[string]any{"reason_code": "not_eligible", "note": note}, false},
		{base + "hold", map[string]any{"days": float64(30), "reason_code": "other"}, false},
		{base + "reverse", map[string]any{"reason_code": "refunded"}, false},
		{base + "delivered", map[string]any{}, false},
		{base + "delivered", map[string]any{"reference": "GRANT-1"}, false},
		{base + "delivery-failed", map[string]any{"reason": "user_not_found"}, false},
		{base + "retry-delivery", nil, true},
		{base + "mark-given", map[string]any{}, false},
		{"/v1/partner-programs/ppg_1/test-reward", nil, true},
	}
	if len(reqs) != len(want) {
		t.Fatalf("%d requests", len(reqs))
	}
	for i, w := range want {
		r := reqs[i]
		if r.method != "POST" || r.path != w.path || r.idempotencyKey == "" {
			t.Errorf("request %d: %+v", i, r)
		}
		if w.noBody != (r.body == nil) || (!w.noBody && len(r.body) != len(w.body)) {
			t.Errorf("request %d body %v, want %v", i, r.body, w.body)
		}
		for k, v := range w.body {
			if r.body[k] != v {
				t.Errorf("request %d %s = %v, want %v", i, k, r.body[k], v)
			}
		}
	}
	if log.contains(note) {
		t.Error("the note must never be logged")
	}
}

func TestCreatorProgrammeLinksReadsAndAdjustments(t *testing.T) {
	const userID = "app-user-secret-77"
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		switch n {
		case 0:
			return 200, `{"object":"partner_user_link","partner_id":"prt_1","program_id":"ppg_1","linked":true,"external_user_id":"` + userID + `","person_id":null,"linked_at":"x","livemode":true}`
		case 1:
			return 200, `{"object":"partner_user_link","partner_id":"prt_1","linked":false,"external_user_id":null}`
		case 2:
			return 201, `{"object":"partner_statement_adjustment","id":"psa_1","month":"2026-12","amount_minor":-500}`
		case 3:
			return 200, `{"object":"list","data":[` + creatorEarningJSON + `],"has_more":true,"next_cursor":"pen_1"}`
		case 4:
			return 200, `{"object":"list","data":[{"object":"partner_earning","id":"pen_2"}],"has_more":false,"next_cursor":null}`
		default:
			return 200, `{"object":"partner","id":"prt_1","external_user_id":"` + userID + `","email":"tola@example.com"}`
		}
	}}
	c, log, _ := newTestClient(t, ts)
	ctx := context.Background()
	cp := c.CreatorProgramme
	if l, err := cp.LinkUser(ctx, "ppg_1", "prt_1", CreatorLinkUserParams{ExternalUserID: userID}); err != nil || !l.Linked || l.ExternalUserID != userID {
		t.Fatalf("LinkUser: %v %+v", err, l)
	}
	if l, err := cp.UnlinkUser(ctx, "ppg_1", "prt_1"); err != nil || l.Linked {
		t.Fatalf("UnlinkUser: %v %+v", err, l)
	}
	amount := int64(-500)
	if a, err := cp.AddStatementAdjustment(ctx, "ppg_1", "prt_1", CreatorAdjustmentParams{Month: "2026-12", Text: "Counted twice", AmountMinor: &amount}); err != nil || a.ID != "psa_1" || *a.AmountMinor != -500 {
		t.Fatalf("AddStatementAdjustment: %v %+v", err, a)
	}
	all, err := cp.ListEarnings("ppg_1", CreatorEarningListParams{Status: "awaiting_decision", RewardType: "in_app"}).Collect(ctx, 0)
	if err != nil || len(all) != 2 || all[1].ID != "pen_2" {
		t.Fatalf("ListEarnings: %v %+v", err, all)
	}
	yes := true
	if cr, err := cp.AddCreator(ctx, "ppg_1", CreatorAddParams{DisplayName: "Tola", Email: "tola@example.com", SendInvitation: &yes, ExternalUserID: userID}); err != nil || cr.ExternalUserID != userID {
		t.Fatalf("AddCreator: %v %+v", err, cr)
	}
	if cr, err := cp.GetCreator(ctx, "ppg_1", "prt_1"); err != nil || cr.ID != "prt_1" {
		t.Fatalf("GetCreator: %v", err)
	}
	reqs := ts.requests()
	if reqs[0].method != "PUT" || reqs[0].path != "/v1/partner-programs/ppg_1/partners/prt_1/external-user" || reqs[0].body["external_user_id"] != userID || len(reqs[0].body) != 1 {
		t.Errorf("link %+v", reqs[0])
	}
	if reqs[1].method != "DELETE" || reqs[1].idempotencyKey != "" || reqs[1].body != nil {
		t.Errorf("unlink %+v", reqs[1])
	}
	if reqs[2].path != "/v1/partner-programs/ppg_1/statements/2026-12/partners/prt_1/adjustments" || reqs[2].body["text"] != "Counted twice" || reqs[2].body["amount_minor"] != float64(-500) {
		t.Errorf("adjustment %+v", reqs[2])
	}
	if reqs[4].query != "status=awaiting_decision&reward_type=in_app&starting_after=pen_1" {
		t.Errorf("second page query %q", reqs[4].query)
	}
	if reqs[5].body["send_invitation"] != true || reqs[5].body["external_user_id"] != userID || reqs[5].body["display_name"] != "Tola" {
		t.Errorf("add creator %+v", reqs[5])
	}
	for _, secret := range []string{userID, "tola@example.com"} {
		if log.contains(secret) {
			t.Errorf("%q in the log", secret)
		}
	}
}

func TestCreatorProgrammeLocalChecksAndErrors(t *testing.T) {
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		if n == 0 {
			return 403, `{"error":{"type":"permission","code":"creator_rewards_automation_unavailable","message":"Off."}}`
		}
		return 409, `{"error":{"type":"conflict","code":"settled_use_adjustment","message":"Given."}}`
	}}
	c, _, _ := newTestClient(t, ts)
	ctx := context.Background()
	cp := c.CreatorProgramme
	checks := []struct {
		param string
		err   error
	}{
		{"program_id", second(cp.Approve(ctx, "", "pen_1"))},
		{"earning_id", second(cp.Approve(ctx, "ppg_1", ""))},
		{"reason_code", second(cp.Reject(ctx, "ppg_1", "pen_1", CreatorRejectParams{}))},
		{"days", second(cp.Hold(ctx, "ppg_1", "pen_1", CreatorHoldParams{ReasonCode: "other"}))},
		{"reason_code", second(cp.Hold(ctx, "ppg_1", "pen_1", CreatorHoldParams{Days: 30}))},
		{"reason", second(cp.MarkDeliveryFailed(ctx, "ppg_1", "pen_1", CreatorDeliveryFailedParams{}))},
		{"external_user_id", second(cp.LinkUser(ctx, "ppg_1", "prt_1", CreatorLinkUserParams{}))},
		{"partner_id", second(cp.UnlinkUser(ctx, "ppg_1", ""))},
		{"month", second(cp.AddStatementAdjustment(ctx, "ppg_1", "prt_1", CreatorAdjustmentParams{Text: "x"}))},
		{"text", second(cp.AddStatementAdjustment(ctx, "ppg_1", "prt_1", CreatorAdjustmentParams{Month: "2026-12"}))},
	}
	for _, ch := range checks {
		var e *Error
		if !errors.As(ch.err, &e) || e.Code != "invalid_argument" || e.Param != ch.param || e.HTTPStatus != 0 {
			t.Errorf("want invalid_argument %s, got %v", ch.param, ch.err)
		}
	}
	if len(ts.requests()) != 0 {
		t.Fatal("local checks must send nothing")
	}
	if _, err := cp.Approve(ctx, "ppg_1", "pen_1"); !errors.Is(err, ErrCreatorRewardsAutomationUnavailable) {
		t.Errorf("want creator_rewards_automation_unavailable, got %v", err)
	}
	if _, err := cp.Reverse(ctx, "ppg_1", "pen_1", CreatorReverseParams{ReasonCode: "refunded"}); !errors.Is(err, ErrSettledUseAdjustment) {
		t.Errorf("want settled_use_adjustment, got %v", err)
	}
	if len(RejectReasons()) != 6 || DeliveryFailReasons()[0] != "user_not_found" {
		t.Error("reason lists")
	}
}

func second[T any](_ T, err error) error { return err }

func TestCreatorTypedEvents(t *testing.T) {
	reward := eventFrom(t, EventTypePartnerRewardDeliveryRequested, `{"object":"partner_reward","earning_id":"pen_1","idempotency_key":"pen_1",`+
		`"reward_key":"premium_1m","quantity":1,"external_user_id":null,"partner":{"id":"prt_1","code":"TOLA","display_name":"Tola","email":"t@example.com"},`+
		`"action":{"kind":"goal","goal_key":"signed_up"},"checks":{"result":"passed","category":null}}`)
	r := reward.AsCreatorReward()
	if r == nil || r.IdempotencyKey != "pen_1" || r.Partner == nil || r.Partner.Code != "TOLA" || r.Action.Kind != "goal" || r.Checks.Result != "passed" {
		t.Fatalf("AsCreatorReward: %+v", r)
	}
	if reward.AsCreatorCommission() != nil || reward.AsCreator() != nil || reward.AsCreatorMilestone() != nil {
		t.Error("a partner_reward event gives only AsCreatorReward")
	}
	decision := eventFrom(t, EventTypePartnerEarningDecisionNeeded, `{"object":"partner_commission","earning_id":"pen_1","decision_due_at":"2027-02-09T00:00:00Z","action":{"kind":"order","order_id":"#1042"}}`)
	if d := decision.AsCreatorCommission(); d == nil || d.EarningID != "pen_1" || d.DecisionDueAt != "2027-02-09T00:00:00Z" || d.Action.OrderID != "#1042" {
		t.Errorf("AsCreatorCommission: %+v", d)
	}
	linked := eventFrom(t, EventTypePartnerUserLinked, `{"object":"partner_user_link","partner_id":"prt_1","program_id":"ppg_1","external_user_id":"u-1","linked_at":"2027-01-02T09:00:00Z","livemode":true}`)
	if l := linked.AsCreatorUserLink(); l == nil || l.ExternalUserID != "u-1" || l.PartnerID != "prt_1" {
		t.Errorf("AsCreatorUserLink: %+v", l)
	}
	if linked.AsCreator() != nil {
		t.Error("AsCreator must give nil on partner.user_linked (use AsCreatorUserLink)")
	}
	if eventFrom(t, EventTypePartnerApproved, `{"object":"partner","id":"prt_1"}`).AsCreatorUserLink() != nil {
		t.Error("AsCreatorUserLink must match only partner.user_linked and partner.user_unlinked")
	}
	if m := eventFrom(t, EventTypePartnerMilestoneReached, `{"object":"partner_milestone_award","id":"pma_1","milestone_id":"pml_1","trigger":"goal","count":10,"earning_id":"pen_m1","reached_at":"2027-01-02T09:00:00Z"}`).AsCreatorMilestone(); m == nil || m.Count != 10 || m.ID != "pma_1" || m.MilestoneID != "pml_1" || m.EarningID != "pen_m1" || m.ReachedAt != "2027-01-02T09:00:00Z" {
		t.Errorf("AsCreatorMilestone: %+v", m)
	}
	if eventFrom(t, EventTypePartnerApproved, `{"object":"partner","id":"prt_1"}`).AsCreatorMilestone() != nil {
		t.Error("AsCreatorMilestone must match only partner_milestone.*")
	}
}

func TestCreatorProgrammeSettingsMilestonesAndReads(t *testing.T) {
	ts := &testServer{answer: func(n int, s seen) (int, string) {
		switch n {
		case 0, 1:
			return 200, `{"object":"partner_decision_settings","program_id":"ppg_1","decision_mode":"business","decision_timeout_days":14,"decision_timeout_action":"reject","delivery_overdue_hours":72,"livemode":true}`
		case 2, 3:
			return 200, `{"object":"list","data":[{"object":"partner_milestone","id":"pml_1","trigger":"paid_order","goal_key":null,"count":10,"amount_minor":1000000,"reward":null,"livemode":true}]}`
		case 4:
			return 200, `{"object":"partner_user_link","partner_id":"prt_1","program_id":"ppg_1","linked":false,"external_user_id":null,"linked_at":null,"livemode":true}`
		default:
			return 200, `{"object":"list","data":[{"object":"partner_statement_adjustment","id":"psa_1","created_by":"usr_1"}]}`
		}
	}}
	c, _, _ := newTestClient(t, ts)
	ctx := context.Background()
	cp := c.CreatorProgramme
	if st, err := cp.GetDecisionSettings(ctx, "ppg_1"); err != nil || st.DecisionMode != "business" || st.DecisionTimeoutDays != 14 {
		t.Fatalf("GetDecisionSettings: %v %+v", err, st)
	}
	days := 14
	if _, err := cp.UpdateDecisionSettings(ctx, "ppg_1", CreatorDecisionSettingsParams{DecisionMode: "business", DecisionTimeoutDays: &days}); err != nil {
		t.Fatal(err)
	}
	if ms, err := cp.GetMilestones(ctx, "ppg_1"); err != nil || len(ms.Data) != 1 || *ms.Data[0].AmountMinor != 1000000 || ms.Data[0].Reward != nil {
		t.Fatalf("GetMilestones: %v %+v", err, ms)
	}
	amount := int64(1000000)
	if _, err := cp.UpdateMilestones(ctx, "ppg_1", []CreatorMilestoneInput{{Trigger: "paid_order", Count: 10, AmountMinor: &amount}}); err != nil {
		t.Fatal(err)
	}
	if l, err := cp.GetLinkedUser(ctx, "ppg_1", "prt_1"); err != nil || l.Linked {
		t.Fatalf("GetLinkedUser: %v %+v", err, l)
	}
	if adj, err := cp.ListStatementAdjustments(ctx, "ppg_1", "prt_1", "2026-12"); err != nil || len(adj.Data) != 1 || adj.Data[0].ID != "psa_1" {
		t.Fatalf("ListStatementAdjustments: %v %+v", err, adj)
	}
	if _, err := cp.ListStatementAdjustments(ctx, "ppg_1", "prt_1", ""); err == nil {
		t.Error("an empty month must be refused locally")
	}
	reqs := ts.requests()
	want := []string{
		"GET /v1/partner-programs/ppg_1/decision-settings",
		"PUT /v1/partner-programs/ppg_1/decision-settings",
		"GET /v1/partner-programs/ppg_1/milestones",
		"PUT /v1/partner-programs/ppg_1/milestones",
		"GET /v1/partner-programs/ppg_1/partners/prt_1/external-user",
		"GET /v1/partner-programs/ppg_1/statements/2026-12/partners/prt_1/adjustments",
	}
	if len(reqs) != len(want) {
		t.Fatalf("want %d requests, got %d", len(want), len(reqs))
	}
	for i, w := range want {
		if got := reqs[i].method + " " + reqs[i].path; got != w {
			t.Errorf("request %d: %s, want %s", i, got, w)
		}
	}
	if len(reqs[1].body) != 2 || reqs[1].body["decision_mode"] != "business" || reqs[1].body["decision_timeout_days"] != float64(14) {
		t.Errorf("settings body %+v", reqs[1].body)
	}
	ms, _ := reqs[3].body["milestones"].([]any)
	if len(ms) != 1 || ms[0].(map[string]any)["amount_minor"] != float64(1000000) || ms[0].(map[string]any)["reward"] != nil {
		t.Errorf("milestones body %+v", reqs[3].body)
	}
}
