package clikgate

import (
	"context"

	"github.com/clikgate/clikgate-go/api"
)

// The creator programme from your server (SPEC section 44): read earnings and creators, approve, reject or hold
// an earning, confirm an in-app reward you gave (or say you couldn't), link a creator to a user of your app and
// add a statement adjustment note. Clikgate records; you give: nothing here moves money. External user IDs,
// customer IDs, emails, notes and adjustment texts are never logged.

// Reason codes for CreatorProgramme.Reject, Hold and Reverse (untyped string constants; the parameters stay plain
// strings, so a code added later is never an SDK error).
const (
	RejectReasonDuplicateCustomer = "duplicate_customer"
	RejectReasonRefunded          = "refunded"
	RejectReasonAccountClosed     = "account_closed"
	RejectReasonTermsBroken       = "terms_broken"
	RejectReasonNotEligible       = "not_eligible"
	RejectReasonOther             = "other"
)

// Why your server couldn't give an in-app reward (CreatorProgramme.MarkDeliveryFailed).
const (
	DeliveryFailReasonUserNotFound  = "user_not_found"
	DeliveryFailReasonAccountClosed = "account_closed"
	DeliveryFailReasonNotEligible   = "not_eligible"
	DeliveryFailReasonOther         = "other"
)

// RejectReasons lists the reject reason codes, in the order of SPEC 44.1.
func RejectReasons() []string {
	return []string{RejectReasonDuplicateCustomer, RejectReasonRefunded, RejectReasonAccountClosed, RejectReasonTermsBroken, RejectReasonNotEligible, RejectReasonOther}
}

// DeliveryFailReasons lists the delivery failure reasons, in the order of SPEC 44.1.
func DeliveryFailReasons() []string {
	return []string{DeliveryFailReasonUserNotFound, DeliveryFailReasonAccountClosed, DeliveryFailReasonNotEligible, DeliveryFailReasonOther}
}

// CreatorEarningListParams are the filters of CreatorProgramme.ListEarnings and ListEarningsPage. A field left at
// its zero value is not sent.
type CreatorEarningListParams struct {
	// Status is an earning status (on_hold, earned, needs_decision, approved, paid, applied, removed, reversed) or
	// a work list (awaiting_decision, waiting_for_link, delivery_failed, delivery_overdue).
	Status    string
	PartnerID string
	// RewardType is money, credit, gift or in_app.
	RewardType    string
	Limit         int
	StartingAfter string
	EndingBefore  string
}

// CreatorListParams are the filters of CreatorProgramme.ListCreators and ListCreatorsPage.
type CreatorListParams struct {
	// Status is invited, applied, active, paused or removed.
	Status        string
	Search        string
	GroupID       string
	Limit         int
	StartingAfter string
	EndingBefore  string
}

// CreatorAddParams are the fields of CreatorProgramme.AddCreator.
type CreatorAddParams struct {
	DisplayName string
	// Email is the creator's email (never logged).
	Email   string
	Handles []string
	// Code is 4-20 letters and digits.
	Code string
	// SendInvitation is nil for the API's default (true).
	SendInvitation *bool
	GroupID        string
	// ExternalUserID is your own user ID for the creator, linked as it is added (never an email or phone number).
	ExternalUserID string
}

// CreatorRejectParams are the fields of CreatorProgramme.Reject.
type CreatorRejectParams struct {
	// ReasonCode is one of the RejectReason… constants (required).
	ReasonCode string
	// Note is up to 300 characters; creators never see it.
	Note string
}

// CreatorReverseParams are the fields of CreatorProgramme.Reverse.
type CreatorReverseParams struct {
	ReasonCode string
	Note       string
}

// CreatorHoldParams are the fields of CreatorProgramme.Hold.
type CreatorHoldParams struct {
	// Days is 1 to 90 (at most 90 extra in all per earning).
	Days       int
	ReasonCode string
	Note       string
}

// CreatorDeliveredParams are the fields of CreatorProgramme.MarkDelivered and MarkGiven.
type CreatorDeliveredParams struct {
	// Reference is your own voucher or grant ID, up to 100 characters.
	Reference string
}

// CreatorDeliveryFailedParams are the fields of CreatorProgramme.MarkDeliveryFailed.
type CreatorDeliveryFailedParams struct {
	// Reason is one of the DeliveryFailReason… constants (required).
	Reason string
	Note   string
}

// CreatorLinkUserParams are the fields of CreatorProgramme.LinkUser.
type CreatorLinkUserParams struct {
	// ExternalUserID is your own user ID, 1 to 128 characters (required; never an email or phone number).
	ExternalUserID string
	// PersonID (per_…) ties it to a person Clikgate knows.
	PersonID string
}

// CreatorAdjustmentParams are the fields of CreatorProgramme.AddStatementAdjustment.
type CreatorAdjustmentParams struct {
	// Month is the statement month the note is about, YYYY-MM (required).
	Month string
	// Text is up to 300 characters (required).
	Text string
	// AmountMinor is signed, in minor units of the programme currency; shown on the statement only.
	AmountMinor *int64
}

func creatorProgramPath(programID string) (string, error) {
	if err := requireID(programID, "program_id"); err != nil {
		return "", err
	}
	return "/v1/partner-programs/" + pathSegment(programID), nil
}

func creatorEarningPath(programID, earningID, action string) (string, error) {
	base, err := creatorProgramPath(programID)
	if err != nil {
		return "", err
	}
	if err := requireID(earningID, "earning_id"); err != nil {
		return "", err
	}
	return base + "/earnings/" + pathSegment(earningID) + "/" + action, nil
}

func creatorPartnerPath(programID, partnerID string) (string, error) {
	base, err := creatorProgramPath(programID)
	if err != nil {
		return "", err
	}
	if err := requireID(partnerID, "partner_id"); err != nil {
		return "", err
	}
	return base + "/partners/" + pathSegment(partnerID), nil
}

func requiredText(value, param string) error {
	if value == "" {
		return localError("invalid_argument", param+" is required.", param)
	}
	return nil
}

func (s *CreatorProgrammeService) earning(ctx context.Context, path string, body map[string]any, reqOpts []RequestOption) (*CreatorEarning, error) {
	call := &api.Call{Method: "POST", Path: path}
	if body != nil {
		call.Body = body
	}
	return callModel[CreatorEarning](ctx, s.c, call, reqOpts)
}

// ListEarningsPage fetches one page of earnings.
//
//	page, err := client.CreatorProgramme.ListEarningsPage(ctx, programID, clikgate.CreatorEarningListParams{Status: "awaiting_decision"})
func (s *CreatorProgrammeService) ListEarningsPage(ctx context.Context, programID string, params CreatorEarningListParams, reqOpts ...RequestOption) (*CreatorEarningPage, error) {
	base, err := creatorProgramPath(programID)
	if err != nil {
		return nil, err
	}
	var q query
	add := func(k, v string) {
		if v != "" {
			q.add(k, v)
		}
	}
	add("status", params.Status)
	add("partner_id", params.PartnerID)
	add("reward_type", params.RewardType)
	if params.Limit != 0 {
		q.add("limit", params.Limit)
	}
	add("starting_after", params.StartingAfter)
	add("ending_before", params.EndingBefore)
	return callModel[CreatorEarningPage](ctx, s.c, &api.Call{Method: "GET", Path: base + "/earnings", RawQuery: q.encode()}, reqOpts)
}

// ListEarnings walks every earning matching the filters, fetching pages lazily as you call Next.
//
//	it := client.CreatorProgramme.ListEarnings(programID, clikgate.CreatorEarningListParams{Status: "delivery_failed"})
//	for it.Next(ctx) {
//		fmt.Println(it.Current().ID)
//	}
func (s *CreatorProgrammeService) ListEarnings(programID string, params CreatorEarningListParams, reqOpts ...RequestOption) *Iter[*CreatorEarning] {
	return newIter(func(ctx context.Context, cursor string) ([]*CreatorEarning, bool, string, error) {
		p := params
		if cursor != "" {
			p.StartingAfter = cursor
		}
		page, err := s.ListEarningsPage(ctx, programID, p, reqOpts...)
		if err != nil || page == nil {
			return nil, false, "", err
		}
		return page.Data, page.HasMore, page.NextCursor, nil
	})
}

// ListCreatorsPage fetches one page of creators.
//
//	page, err := client.CreatorProgramme.ListCreatorsPage(ctx, programID, clikgate.CreatorListParams{Status: "active"})
func (s *CreatorProgrammeService) ListCreatorsPage(ctx context.Context, programID string, params CreatorListParams, reqOpts ...RequestOption) (*CreatorPage, error) {
	base, err := creatorProgramPath(programID)
	if err != nil {
		return nil, err
	}
	var q query
	add := func(k, v string) {
		if v != "" {
			q.add(k, v)
		}
	}
	add("status", params.Status)
	add("search", params.Search)
	add("group_id", params.GroupID)
	if params.Limit != 0 {
		q.add("limit", params.Limit)
	}
	add("starting_after", params.StartingAfter)
	add("ending_before", params.EndingBefore)
	return callModel[CreatorPage](ctx, s.c, &api.Call{Method: "GET", Path: base + "/partners", RawQuery: q.encode()}, reqOpts)
}

// ListCreators walks every creator matching the filters, fetching pages lazily as you call Next.
func (s *CreatorProgrammeService) ListCreators(programID string, params CreatorListParams, reqOpts ...RequestOption) *Iter[*Creator] {
	return newIter(func(ctx context.Context, cursor string) ([]*Creator, bool, string, error) {
		p := params
		if cursor != "" {
			p.StartingAfter = cursor
		}
		page, err := s.ListCreatorsPage(ctx, programID, p, reqOpts...)
		if err != nil || page == nil {
			return nil, false, "", err
		}
		return page.Data, page.HasMore, page.NextCursor, nil
	})
}

// GetCreator fetches a creator (ExternalUserID is the linked user of your app, or "").
//
//	creator, err := client.CreatorProgramme.GetCreator(ctx, programID, partnerID)
func (s *CreatorProgrammeService) GetCreator(ctx context.Context, programID, partnerID string, reqOpts ...RequestOption) (*Creator, error) {
	path, err := creatorPartnerPath(programID, partnerID)
	if err != nil {
		return nil, err
	}
	return callModel[Creator](ctx, s.c, &api.Call{Method: "GET", Path: path}, reqOpts)
}

// AddCreator adds a creator, optionally linked to your own user ID (ExternalUserID).
//
//	creator, err := client.CreatorProgramme.AddCreator(ctx, programID, clikgate.CreatorAddParams{DisplayName: "Tola Styles", Email: "tola@example.com", ExternalUserID: user.ID})
func (s *CreatorProgrammeService) AddCreator(ctx context.Context, programID string, params CreatorAddParams, reqOpts ...RequestOption) (*Creator, error) {
	base, err := creatorProgramPath(programID)
	if err != nil {
		return nil, err
	}
	body := map[string]any{}
	setString(body, "display_name", params.DisplayName)
	setString(body, "email", params.Email)
	setStrings(body, "handles", params.Handles)
	setString(body, "code", params.Code)
	if params.SendInvitation != nil {
		body["send_invitation"] = *params.SendInvitation
	}
	setString(body, "group_id", params.GroupID)
	setString(body, "external_user_id", params.ExternalUserID)
	return callModel[Creator](ctx, s.c, &api.Call{Method: "POST", Path: base + "/partners", Body: body}, reqOpts)
}

// Approve approves an earning now. Clikgate's own checks still apply (a ConflictError, invalid_status).
//
//	earning, err := client.CreatorProgramme.Approve(ctx, programID, earningID)
func (s *CreatorProgrammeService) Approve(ctx context.Context, programID, earningID string, reqOpts ...RequestOption) (*CreatorEarning, error) {
	path, err := creatorEarningPath(programID, earningID, "approve")
	if err != nil {
		return nil, err
	}
	return s.earning(ctx, path, nil, reqOpts)
}

func decisionBody(reasonCode, note string) (map[string]any, error) {
	if err := requiredText(reasonCode, "reason_code"); err != nil {
		return nil, err
	}
	body := map[string]any{"reason_code": reasonCode}
	setString(body, "note", note)
	return body, nil
}

// Reject rejects an earning with a reason code and an optional note (creators never see it).
//
//	earning, err := client.CreatorProgramme.Reject(ctx, programID, earningID, clikgate.CreatorRejectParams{ReasonCode: clikgate.RejectReasonNotEligible, Note: "KYC not passed"})
func (s *CreatorProgrammeService) Reject(ctx context.Context, programID, earningID string, params CreatorRejectParams, reqOpts ...RequestOption) (*CreatorEarning, error) {
	path, err := creatorEarningPath(programID, earningID, "reject")
	if err != nil {
		return nil, err
	}
	body, err := decisionBody(params.ReasonCode, params.Note)
	if err != nil {
		return nil, err
	}
	return s.earning(ctx, path, body, reqOpts)
}

// Hold holds an earning for 1 to 90 more days (at most 90 extra in all, else an InvalidRequestError, hold_extension_limit).
//
//	earning, err := client.CreatorProgramme.Hold(ctx, programID, earningID, clikgate.CreatorHoldParams{Days: 30, ReasonCode: clikgate.RejectReasonOther})
func (s *CreatorProgrammeService) Hold(ctx context.Context, programID, earningID string, params CreatorHoldParams, reqOpts ...RequestOption) (*CreatorEarning, error) {
	path, err := creatorEarningPath(programID, earningID, "hold")
	if err != nil {
		return nil, err
	}
	if params.Days == 0 {
		return nil, localError("invalid_argument", "days is required: 1 to 90.", "days")
	}
	body, err := decisionBody(params.ReasonCode, params.Note)
	if err != nil {
		return nil, err
	}
	body["days"] = params.Days
	return s.earning(ctx, path, body, reqOpts)
}

// Reverse reverses an earning before it is paid or given; after that the API answers settled_use_adjustment:
// add a statement adjustment instead.
func (s *CreatorProgrammeService) Reverse(ctx context.Context, programID, earningID string, params CreatorReverseParams, reqOpts ...RequestOption) (*CreatorEarning, error) {
	path, err := creatorEarningPath(programID, earningID, "reverse")
	if err != nil {
		return nil, err
	}
	body, err := decisionBody(params.ReasonCode, params.Note)
	if err != nil {
		return nil, err
	}
	return s.earning(ctx, path, body, reqOpts)
}

// MarkDelivered confirms you gave an in-app reward (idempotent).
//
//	earning, err := client.CreatorProgramme.MarkDelivered(ctx, reward.ProgramID, reward.EarningID, clikgate.CreatorDeliveredParams{Reference: grant.ID})
func (s *CreatorProgrammeService) MarkDelivered(ctx context.Context, programID, earningID string, params CreatorDeliveredParams, reqOpts ...RequestOption) (*CreatorEarning, error) {
	return s.delivered(ctx, programID, earningID, "delivered", params, reqOpts)
}

// MarkGiven records a reward you gave by hand.
func (s *CreatorProgrammeService) MarkGiven(ctx context.Context, programID, earningID string, params CreatorDeliveredParams, reqOpts ...RequestOption) (*CreatorEarning, error) {
	return s.delivered(ctx, programID, earningID, "mark-given", params, reqOpts)
}

func (s *CreatorProgrammeService) delivered(ctx context.Context, programID, earningID, action string, params CreatorDeliveredParams, reqOpts []RequestOption) (*CreatorEarning, error) {
	path, err := creatorEarningPath(programID, earningID, action)
	if err != nil {
		return nil, err
	}
	body := map[string]any{}
	setString(body, "reference", params.Reference)
	return s.earning(ctx, path, body, reqOpts)
}

// MarkDeliveryFailed says you couldn't give an in-app reward, and why.
//
//	earning, err := client.CreatorProgramme.MarkDeliveryFailed(ctx, programID, earningID, clikgate.CreatorDeliveryFailedParams{Reason: clikgate.DeliveryFailReasonUserNotFound})
func (s *CreatorProgrammeService) MarkDeliveryFailed(ctx context.Context, programID, earningID string, params CreatorDeliveryFailedParams, reqOpts ...RequestOption) (*CreatorEarning, error) {
	path, err := creatorEarningPath(programID, earningID, "delivery-failed")
	if err != nil {
		return nil, err
	}
	if err := requiredText(params.Reason, "reason"); err != nil {
		return nil, err
	}
	body := map[string]any{"reason": params.Reason}
	setString(body, "note", params.Note)
	return s.earning(ctx, path, body, reqOpts)
}

// RetryDelivery asks Clikgate to send the delivery request again, with the same idempotency key.
func (s *CreatorProgrammeService) RetryDelivery(ctx context.Context, programID, earningID string, reqOpts ...RequestOption) (*CreatorEarning, error) {
	path, err := creatorEarningPath(programID, earningID, "retry-delivery")
	if err != nil {
		return nil, err
	}
	return s.earning(ctx, path, nil, reqOpts)
}

// LinkUser links a creator to a user of your app (it replaces an earlier link).
//
//	link, err := client.CreatorProgramme.LinkUser(ctx, programID, partnerID, clikgate.CreatorLinkUserParams{ExternalUserID: user.ID})
func (s *CreatorProgrammeService) LinkUser(ctx context.Context, programID, partnerID string, params CreatorLinkUserParams, reqOpts ...RequestOption) (*CreatorUserLink, error) {
	path, err := creatorPartnerPath(programID, partnerID)
	if err != nil {
		return nil, err
	}
	if err := requiredText(params.ExternalUserID, "external_user_id"); err != nil {
		return nil, err
	}
	body := map[string]any{"external_user_id": params.ExternalUserID}
	setString(body, "person_id", params.PersonID)
	return callModel[CreatorUserLink](ctx, s.c, &api.Call{Method: "PUT", Path: path + "/external-user", Body: body}, reqOpts)
}

// UnlinkUser removes a creator's link to a user of your app.
func (s *CreatorProgrammeService) UnlinkUser(ctx context.Context, programID, partnerID string, reqOpts ...RequestOption) (*CreatorUserLink, error) {
	path, err := creatorPartnerPath(programID, partnerID)
	if err != nil {
		return nil, err
	}
	return callModel[CreatorUserLink](ctx, s.c, &api.Call{Method: "DELETE", Path: path + "/external-user"}, reqOpts)
}

// AddStatementAdjustment adds an adjustment note to a creator's statement. Nothing is collected or paid.
//
//	adj, err := client.CreatorProgramme.AddStatementAdjustment(ctx, programID, partnerID, clikgate.CreatorAdjustmentParams{Month: "2026-12", Text: "Bonus counted twice; corrected."})
func (s *CreatorProgrammeService) AddStatementAdjustment(ctx context.Context, programID, partnerID string, params CreatorAdjustmentParams, reqOpts ...RequestOption) (*CreatorStatementAdjustment, error) {
	base, err := creatorProgramPath(programID)
	if err != nil {
		return nil, err
	}
	if err := requireID(partnerID, "partner_id"); err != nil {
		return nil, err
	}
	if err := requiredText(params.Month, "month"); err != nil {
		return nil, err
	}
	if err := requiredText(params.Text, "text"); err != nil {
		return nil, err
	}
	body := map[string]any{"text": params.Text}
	if params.AmountMinor != nil {
		body["amount_minor"] = *params.AmountMinor
	}
	path := base + "/statements/" + pathSegment(params.Month) + "/partners/" + pathSegment(partnerID) + "/adjustments"
	return callModel[CreatorStatementAdjustment](ctx, s.c, &api.Call{Method: "POST", Path: path, Body: body}, reqOpts)
}

// CreateTestReward makes a test in-app reward your server can approve and confirm (test keys only; never counted).
func (s *CreatorProgrammeService) CreateTestReward(ctx context.Context, programID string, reqOpts ...RequestOption) (*CreatorEarning, error) {
	base, err := creatorProgramPath(programID)
	if err != nil {
		return nil, err
	}
	return s.earning(ctx, base+"/test-reward", nil, reqOpts)
}

// CreatorDecisionSettingsParams are the fields of UpdateDecisionSettings; only the ones set are sent.
type CreatorDecisionSettingsParams struct {
	// DecisionMode is manual, automatic or business (Business decides).
	DecisionMode string
	// DecisionTimeoutDays is 1 to 90 (Business decides).
	DecisionTimeoutDays *int
	// DecisionTimeoutAction is keep_waiting, approve or reject.
	DecisionTimeoutAction string
	// DeliveryOverdueHours is 1 to 720.
	DeliveryOverdueHours *int
}

// CreatorMilestoneRewardInput is a milestone's reward beyond cash.
type CreatorMilestoneRewardInput struct {
	// Type is in_app or gift.
	Type  string `json:"type"`
	Label string `json:"label"`
	// RewardKey is your machine name for an in-app reward.
	RewardKey string `json:"reward_key,omitempty"`
	Quantity  *int64 `json:"quantity,omitempty"`
	// ValueMinor is for your cost reports only.
	ValueMinor *int64 `json:"value_minor,omitempty"`
	// Delivery is server or manual.
	Delivery string `json:"delivery,omitempty"`
}

// CreatorMilestoneInput is one milestone for UpdateMilestones: after Count approved actions of Trigger, give
// AmountMinor (money) or Reward, once per creator. ID keeps an unchanged milestone.
type CreatorMilestoneInput struct {
	ID string `json:"id,omitempty"`
	// Trigger is paid_order, new_paying_customer, goal (with GoalKey) or install.
	Trigger     string                       `json:"trigger"`
	GoalKey     string                       `json:"goal_key,omitempty"`
	Count       int                          `json:"count"`
	AmountMinor *int64                       `json:"amount_minor,omitempty"`
	Reward      *CreatorMilestoneRewardInput `json:"reward,omitempty"`
}

// GetLinkedUser returns the user of your app a creator is linked to (Linked is false when none). Don't log
// ExternalUserID.
func (s *CreatorProgrammeService) GetLinkedUser(ctx context.Context, programID, partnerID string, reqOpts ...RequestOption) (*CreatorUserLink, error) {
	path, err := creatorPartnerPath(programID, partnerID)
	if err != nil {
		return nil, err
	}
	return callModel[CreatorUserLink](ctx, s.c, &api.Call{Method: "GET", Path: path + "/external-user"}, reqOpts)
}

// ListStatementAdjustments returns the adjustment notes on a creator's statement for one month (YYYY-MM).
func (s *CreatorProgrammeService) ListStatementAdjustments(ctx context.Context, programID, partnerID, month string, reqOpts ...RequestOption) (*CreatorStatementAdjustmentList, error) {
	base, err := creatorProgramPath(programID)
	if err != nil {
		return nil, err
	}
	if err := requireID(partnerID, "partner_id"); err != nil {
		return nil, err
	}
	if err := requiredText(month, "month"); err != nil {
		return nil, err
	}
	path := base + "/statements/" + pathSegment(month) + "/partners/" + pathSegment(partnerID) + "/adjustments"
	return callModel[CreatorStatementAdjustmentList](ctx, s.c, &api.Call{Method: "GET", Path: path}, reqOpts)
}

// GetDecisionSettings returns the programme's decision settings.
func (s *CreatorProgrammeService) GetDecisionSettings(ctx context.Context, programID string, reqOpts ...RequestOption) (*CreatorDecisionSettings, error) {
	base, err := creatorProgramPath(programID)
	if err != nil {
		return nil, err
	}
	return callModel[CreatorDecisionSettings](ctx, s.c, &api.Call{Method: "GET", Path: base + "/decision-settings"}, reqOpts)
}

// UpdateDecisionSettings changes the decision settings (live keys only); only the fields set are sent.
//
//	days := 14
//	settings, err := client.CreatorProgramme.UpdateDecisionSettings(ctx, programID, clikgate.CreatorDecisionSettingsParams{DecisionMode: "business", DecisionTimeoutDays: &days})
func (s *CreatorProgrammeService) UpdateDecisionSettings(ctx context.Context, programID string, params CreatorDecisionSettingsParams, reqOpts ...RequestOption) (*CreatorDecisionSettings, error) {
	base, err := creatorProgramPath(programID)
	if err != nil {
		return nil, err
	}
	body := map[string]any{}
	setString(body, "decision_mode", params.DecisionMode)
	if params.DecisionTimeoutDays != nil {
		body["decision_timeout_days"] = *params.DecisionTimeoutDays
	}
	setString(body, "decision_timeout_action", params.DecisionTimeoutAction)
	if params.DeliveryOverdueHours != nil {
		body["delivery_overdue_hours"] = *params.DeliveryOverdueHours
	}
	return callModel[CreatorDecisionSettings](ctx, s.c, &api.Call{Method: "PUT", Path: base + "/decision-settings", Body: body}, reqOpts)
}

// GetMilestones returns the programme's milestones.
func (s *CreatorProgrammeService) GetMilestones(ctx context.Context, programID string, reqOpts ...RequestOption) (*CreatorMilestoneList, error) {
	base, err := creatorProgramPath(programID)
	if err != nil {
		return nil, err
	}
	return callModel[CreatorMilestoneList](ctx, s.c, &api.Call{Method: "GET", Path: base + "/milestones"}, reqOpts)
}

// UpdateMilestones replaces the programme's milestones (live keys only; up to 20). A nil or empty slice removes
// them all.
func (s *CreatorProgrammeService) UpdateMilestones(ctx context.Context, programID string, milestones []CreatorMilestoneInput, reqOpts ...RequestOption) (*CreatorMilestoneList, error) {
	base, err := creatorProgramPath(programID)
	if err != nil {
		return nil, err
	}
	if milestones == nil {
		milestones = []CreatorMilestoneInput{}
	}
	body := map[string]any{"milestones": milestones}
	return callModel[CreatorMilestoneList](ctx, s.c, &api.Call{Method: "PUT", Path: base + "/milestones", Body: body}, reqOpts)
}
