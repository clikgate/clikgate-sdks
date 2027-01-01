package clikgate

// The conformance runner's steps for the creator programme (suite creator_programme). conformance_harness_test.go
// runs them through resourceStep.

import (
	"context"
	"encoding/json"
)

func init() {
	for _, call := range []string{
		"creator_programme.list_earnings", "creator_programme.list_earnings_page", "creator_programme.list_creators",
		"creator_programme.list_creators_page", "creator_programme.get_creator", "creator_programme.add_creator",
		"creator_programme.approve", "creator_programme.reject", "creator_programme.hold", "creator_programme.reverse",
		"creator_programme.mark_delivered", "creator_programme.mark_delivery_failed", "creator_programme.retry_delivery",
		"creator_programme.mark_given", "creator_programme.link_user", "creator_programme.unlink_user",
		"creator_programme.add_statement_adjustment", "creator_programme.create_test_reward", "creator_programme.reason_codes",
		"creator_programme.get_linked_user", "creator_programme.list_statement_adjustments", "creator_programme.get_decision_settings",
		"creator_programme.update_decision_settings", "creator_programme.get_milestones", "creator_programme.update_milestones",
	} {
		harnessCalls[call] = true
	}
}

// harnessInt64 reads an optional integer (nil when absent or null).
func harnessInt64(q map[string]any, k string) *int64 {
	n, ok := q[k].(json.Number)
	if !ok {
		return nil
	}
	v, _ := n.Int64()
	return &v
}

// harnessIntPtr reads an optional integer as *int (nil when absent or null).
func harnessIntPtr(q map[string]any, k string) *int {
	v := harnessInt64(q, k)
	if v == nil {
		return nil
	}
	n := int(*v)
	return &n
}

// harnessMilestones decodes the case's milestones (wire form) into CreatorMilestoneInput values.
func harnessMilestones(a map[string]any) ([]CreatorMilestoneInput, error) {
	if a["milestones"] == nil {
		return nil, nil
	}
	raw, err := json.Marshal(a["milestones"])
	if err != nil {
		return nil, err
	}
	out := []CreatorMilestoneInput{}
	return out, json.Unmarshal(raw, &out)
}

// creatorProgrammeStep runs creator_programme.*.
func (r *run) creatorProgrammeStep(ctx context.Context, call string, a map[string]any, ro []RequestOption) (result any, err error, handled bool) {
	cp := r.client.CreatorProgramme
	q := paramsOf(a)
	if q == nil {
		q = map[string]any{}
	}
	pid, eid, prt := str(a, "program_id"), str(a, "earning_id"), str(a, "partner_id")
	handled = true
	switch call {
	case "creator_programme.list_earnings", "creator_programme.list_earnings_page":
		p := CreatorEarningListParams{Status: str(q, "status"), PartnerID: str(q, "partner_id"), RewardType: str(q, "reward_type"),
			Limit: intArg(q, "limit"), StartingAfter: str(q, "starting_after"), EndingBefore: str(q, "ending_before")}
		if call == "creator_programme.list_earnings" {
			result, err = itemsOf(ctx, cp.ListEarnings(pid, p, ro...), a)
		} else {
			result, err = nilIfEmpty(cp.ListEarningsPage(ctx, pid, p, ro...))
		}
	case "creator_programme.list_creators", "creator_programme.list_creators_page":
		p := CreatorListParams{Status: str(q, "status"), Search: str(q, "search"), GroupID: str(q, "group_id"),
			Limit: intArg(q, "limit"), StartingAfter: str(q, "starting_after"), EndingBefore: str(q, "ending_before")}
		if call == "creator_programme.list_creators" {
			result, err = itemsOf(ctx, cp.ListCreators(pid, p, ro...), a)
		} else {
			result, err = nilIfEmpty(cp.ListCreatorsPage(ctx, pid, p, ro...))
		}
	case "creator_programme.get_creator":
		result, err = nilIfEmpty(cp.GetCreator(ctx, pid, prt, ro...))
	case "creator_programme.add_creator":
		p := CreatorAddParams{DisplayName: str(q, "display_name"), Email: str(q, "email"), Handles: stringList(q["handles"]),
			Code: str(q, "code"), GroupID: str(q, "group_id"), ExternalUserID: str(q, "external_user_id")}
		if v, ok := q["send_invitation"].(bool); ok {
			p.SendInvitation = &v
		}
		result, err = nilIfEmpty(cp.AddCreator(ctx, pid, p, ro...))
	case "creator_programme.approve":
		result, err = nilIfEmpty(cp.Approve(ctx, pid, eid, ro...))
	case "creator_programme.reject":
		result, err = nilIfEmpty(cp.Reject(ctx, pid, eid, CreatorRejectParams{ReasonCode: str(q, "reason_code"), Note: str(q, "note")}, ro...))
	case "creator_programme.hold":
		result, err = nilIfEmpty(cp.Hold(ctx, pid, eid, CreatorHoldParams{Days: intArg(q, "days"), ReasonCode: str(q, "reason_code"), Note: str(q, "note")}, ro...))
	case "creator_programme.reverse":
		result, err = nilIfEmpty(cp.Reverse(ctx, pid, eid, CreatorReverseParams{ReasonCode: str(q, "reason_code"), Note: str(q, "note")}, ro...))
	case "creator_programme.mark_delivered":
		result, err = nilIfEmpty(cp.MarkDelivered(ctx, pid, eid, CreatorDeliveredParams{Reference: str(q, "reference")}, ro...))
	case "creator_programme.mark_given":
		result, err = nilIfEmpty(cp.MarkGiven(ctx, pid, eid, CreatorDeliveredParams{Reference: str(q, "reference")}, ro...))
	case "creator_programme.mark_delivery_failed":
		result, err = nilIfEmpty(cp.MarkDeliveryFailed(ctx, pid, eid, CreatorDeliveryFailedParams{Reason: str(q, "reason"), Note: str(q, "note")}, ro...))
	case "creator_programme.retry_delivery":
		result, err = nilIfEmpty(cp.RetryDelivery(ctx, pid, eid, ro...))
	case "creator_programme.link_user":
		result, err = nilIfEmpty(cp.LinkUser(ctx, pid, prt, CreatorLinkUserParams{ExternalUserID: str(q, "external_user_id"), PersonID: str(q, "person_id")}, ro...))
	case "creator_programme.unlink_user":
		result, err = nilIfEmpty(cp.UnlinkUser(ctx, pid, prt, ro...))
	case "creator_programme.add_statement_adjustment":
		result, err = nilIfEmpty(cp.AddStatementAdjustment(ctx, pid, prt, CreatorAdjustmentParams{Month: str(q, "month"), Text: str(q, "text"),
			AmountMinor: harnessInt64(q, "amount_minor")}, ro...))
	case "creator_programme.create_test_reward":
		result, err = nilIfEmpty(cp.CreateTestReward(ctx, pid, ro...))
	case "creator_programme.get_linked_user":
		result, err = nilIfEmpty(cp.GetLinkedUser(ctx, pid, prt, ro...))
	case "creator_programme.list_statement_adjustments":
		result, err = nilIfEmpty(cp.ListStatementAdjustments(ctx, pid, prt, str(a, "month"), ro...))
	case "creator_programme.get_decision_settings":
		result, err = nilIfEmpty(cp.GetDecisionSettings(ctx, pid, ro...))
	case "creator_programme.update_decision_settings":
		result, err = nilIfEmpty(cp.UpdateDecisionSettings(ctx, pid, CreatorDecisionSettingsParams{DecisionMode: str(q, "decision_mode"),
			DecisionTimeoutDays: harnessIntPtr(q, "decision_timeout_days"), DecisionTimeoutAction: str(q, "decision_timeout_action"),
			DeliveryOverdueHours: harnessIntPtr(q, "delivery_overdue_hours")}, ro...))
	case "creator_programme.get_milestones":
		result, err = nilIfEmpty(cp.GetMilestones(ctx, pid, ro...))
	case "creator_programme.update_milestones":
		ms, decodeErr := harnessMilestones(a)
		if decodeErr != nil {
			return nil, decodeErr, true
		}
		result, err = nilIfEmpty(cp.UpdateMilestones(ctx, pid, ms, ro...))
	case "creator_programme.reason_codes":
		result = map[string]any{"reject": stringsToAny(RejectReasons()), "delivery_failed": stringsToAny(DeliveryFailReasons())}
	default:
		handled = false
	}
	return result, err, handled
}
