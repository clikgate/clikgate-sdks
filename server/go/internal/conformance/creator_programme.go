package main

// The creator programme calls (suite creator_programme).

import (
	"context"
	"encoding/json"

	clikgate "github.com/clikgate/clikgate-go"
)

// optInt64 reads an optional integer (nil when absent or null).
func optInt64(q map[string]any, k string) *int64 {
	n, ok := q[k].(json.Number)
	if !ok {
		return nil
	}
	v, _ := n.Int64()
	return &v
}

// optIntPtr reads an optional integer as *int (nil when absent or null).
func optIntPtr(q map[string]any, k string) *int {
	v := optInt64(q, k)
	if v == nil {
		return nil
	}
	n := int(*v)
	return &n
}

// milestonesArg decodes the case's milestones (wire form) into CreatorMilestoneInput values.
func milestonesArg(a map[string]any) ([]clikgate.CreatorMilestoneInput, error) {
	if a["milestones"] == nil {
		return nil, nil
	}
	raw, err := json.Marshal(a["milestones"])
	if err != nil {
		return nil, err
	}
	out := []clikgate.CreatorMilestoneInput{}
	return out, json.Unmarshal(raw, &out)
}

// creatorProgrammeStep runs creator_programme.*.
func (r *caseRun) creatorProgrammeStep(ctx context.Context, call string, a map[string]any) (result any, err error, handled bool) {
	cp := r.client.CreatorProgramme
	ro := reqOpts(a)
	q := paramsMap(a)
	pid, eid, prt := str(a, "program_id"), str(a, "earning_id"), str(a, "partner_id")
	handled = true
	switch call {
	case "creator_programme.list_earnings", "creator_programme.list_earnings_page":
		p := clikgate.CreatorEarningListParams{Status: str(q, "status"), PartnerID: str(q, "partner_id"), RewardType: str(q, "reward_type"),
			Limit: intArg(q, "limit"), StartingAfter: str(q, "starting_after"), EndingBefore: str(q, "ending_before")}
		if call == "creator_programme.list_earnings" {
			result, err = items(ctx, cp.ListEarnings(pid, p, ro...), a)
		} else {
			result, err = model(cp.ListEarningsPage(ctx, pid, p, ro...))
		}
	case "creator_programme.list_creators", "creator_programme.list_creators_page":
		p := clikgate.CreatorListParams{Status: str(q, "status"), Search: str(q, "search"), GroupID: str(q, "group_id"),
			Limit: intArg(q, "limit"), StartingAfter: str(q, "starting_after"), EndingBefore: str(q, "ending_before")}
		if call == "creator_programme.list_creators" {
			result, err = items(ctx, cp.ListCreators(pid, p, ro...), a)
		} else {
			result, err = model(cp.ListCreatorsPage(ctx, pid, p, ro...))
		}
	case "creator_programme.get_creator":
		result, err = model(cp.GetCreator(ctx, pid, prt, ro...))
	case "creator_programme.add_creator":
		p := clikgate.CreatorAddParams{DisplayName: str(q, "display_name"), Email: str(q, "email"), Handles: stringList(q["handles"]),
			Code: str(q, "code"), GroupID: str(q, "group_id"), ExternalUserID: str(q, "external_user_id")}
		if v, ok := q["send_invitation"].(bool); ok {
			p.SendInvitation = &v
		}
		result, err = model(cp.AddCreator(ctx, pid, p, ro...))
	case "creator_programme.approve":
		result, err = model(cp.Approve(ctx, pid, eid, ro...))
	case "creator_programme.reject":
		result, err = model(cp.Reject(ctx, pid, eid, clikgate.CreatorRejectParams{ReasonCode: str(q, "reason_code"), Note: str(q, "note")}, ro...))
	case "creator_programme.hold":
		result, err = model(cp.Hold(ctx, pid, eid, clikgate.CreatorHoldParams{Days: intArg(q, "days"), ReasonCode: str(q, "reason_code"), Note: str(q, "note")}, ro...))
	case "creator_programme.reverse":
		result, err = model(cp.Reverse(ctx, pid, eid, clikgate.CreatorReverseParams{ReasonCode: str(q, "reason_code"), Note: str(q, "note")}, ro...))
	case "creator_programme.mark_delivered":
		result, err = model(cp.MarkDelivered(ctx, pid, eid, clikgate.CreatorDeliveredParams{Reference: str(q, "reference")}, ro...))
	case "creator_programme.mark_given":
		result, err = model(cp.MarkGiven(ctx, pid, eid, clikgate.CreatorDeliveredParams{Reference: str(q, "reference")}, ro...))
	case "creator_programme.mark_delivery_failed":
		result, err = model(cp.MarkDeliveryFailed(ctx, pid, eid, clikgate.CreatorDeliveryFailedParams{Reason: str(q, "reason"), Note: str(q, "note")}, ro...))
	case "creator_programme.retry_delivery":
		result, err = model(cp.RetryDelivery(ctx, pid, eid, ro...))
	case "creator_programme.link_user":
		result, err = model(cp.LinkUser(ctx, pid, prt, clikgate.CreatorLinkUserParams{ExternalUserID: str(q, "external_user_id"), PersonID: str(q, "person_id")}, ro...))
	case "creator_programme.unlink_user":
		result, err = model(cp.UnlinkUser(ctx, pid, prt, ro...))
	case "creator_programme.add_statement_adjustment":
		result, err = model(cp.AddStatementAdjustment(ctx, pid, prt, clikgate.CreatorAdjustmentParams{Month: str(q, "month"), Text: str(q, "text"),
			AmountMinor: optInt64(q, "amount_minor")}, ro...))
	case "creator_programme.create_test_reward":
		result, err = model(cp.CreateTestReward(ctx, pid, ro...))
	case "creator_programme.get_linked_user":
		result, err = model(cp.GetLinkedUser(ctx, pid, prt, ro...))
	case "creator_programme.list_statement_adjustments":
		result, err = model(cp.ListStatementAdjustments(ctx, pid, prt, str(a, "month"), ro...))
	case "creator_programme.get_decision_settings":
		result, err = model(cp.GetDecisionSettings(ctx, pid, ro...))
	case "creator_programme.update_decision_settings":
		result, err = model(cp.UpdateDecisionSettings(ctx, pid, clikgate.CreatorDecisionSettingsParams{DecisionMode: str(q, "decision_mode"),
			DecisionTimeoutDays: optIntPtr(q, "decision_timeout_days"), DecisionTimeoutAction: str(q, "decision_timeout_action"),
			DeliveryOverdueHours: optIntPtr(q, "delivery_overdue_hours")}, ro...))
	case "creator_programme.get_milestones":
		result, err = model(cp.GetMilestones(ctx, pid, ro...))
	case "creator_programme.update_milestones":
		ms, decodeErr := milestonesArg(a)
		if decodeErr != nil {
			return nil, decodeErr, true
		}
		result, err = model(cp.UpdateMilestones(ctx, pid, ms, ro...))
	case "creator_programme.reason_codes":
		result = map[string]any{"reject": clikgate.RejectReasons(), "delivery_failed": clikgate.DeliveryFailReasons()}
	default:
		handled = false
	}
	return result, err, handled
}
