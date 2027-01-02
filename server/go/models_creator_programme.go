package clikgate

// The creator programme models (SPEC 44.2, 44.3). Each keeps the JSON the API sent (RawJSON); json.Marshal gives
// it back as sent, unknown fields included. Amounts stay in minor units as on the wire.

// CreatorEarning is an earning in a creator programme (object "partner_earning").
type CreatorEarning struct {
	rawObject
	Object    string `json:"object"`
	ID        string `json:"id"`
	ProgramID string `json:"program_id"`
	PartnerID string `json:"partner_id"`
	// PartnerDisplayName is the creator's name.
	PartnerDisplayName string `json:"partner_display_name"`
	// Kind is rule, bonus, deduction, clawback, milestone, …
	Kind   string `json:"kind"`
	Status string `json:"status"`
	// RewardType is money, credit, gift or in_app.
	RewardType  string `json:"reward_type"`
	AmountMinor int64  `json:"amount_minor"`
	Currency    string `json:"currency"`
	RewardLabel string `json:"reward_label"`
	RewardKey   string `json:"reward_key"`
	Quantity    *int64 `json:"quantity"`
	// ValueMinor is the value the business entered, for reports only.
	ValueMinor  *int64 `json:"value_minor"`
	GiftName    string `json:"gift_name"`
	GoalKey     string `json:"goal_key"`
	GoalEventID string `json:"goal_event_id"`
	LinkID      string `json:"link_id"`
	ReasonCode  string `json:"reason_code"`
	// DecisionNote is business only (creators never see it). Don't log it.
	DecisionNote     string `json:"decision_note"`
	HoldUntil        string `json:"hold_until"`
	HoldExtendedDays int64  `json:"hold_extended_days"`
	DecisionDueAt    string `json:"decision_due_at"`
	// Delivery is server or manual.
	Delivery string `json:"delivery"`
	// DeliveryStatus is requested, delivered, failed or overdue ("" for money and gifts).
	DeliveryStatus      string `json:"delivery_status"`
	DeliveryRequestedAt string `json:"delivery_requested_at"`
	DeliveryReference   string `json:"delivery_reference"`
	DeliveryFailReason  string `json:"delivery_fail_reason"`
	DeliveryOverdueAt   string `json:"delivery_overdue_at"`
	MilestoneID         string `json:"milestone_id"`
	CountedAt           string `json:"counted_at"`
	ApprovedAt          string `json:"approved_at"`
	PaidAt              string `json:"paid_at"`
	AppliedAt           string `json:"applied_at"`
	CreatedAt           string `json:"created_at"`
	Livemode            bool   `json:"livemode"`
}

// Creator is a creator (object "partner"). Webhook events carry some of these fields.
type Creator struct {
	rawObject
	Object      string `json:"object"`
	ID          string `json:"id"`
	ProgramID   string `json:"program_id"`
	GroupID     string `json:"group_id"`
	Status      string `json:"status"`
	DisplayName string `json:"display_name"`
	Email       string `json:"email"`
	Handle      string `json:"handle"`
	// ExternalRef is your accounting reference for the creator (not the linked user).
	ExternalRef string `json:"external_ref"`
	Code        string `json:"code"`
	LinkURL     string `json:"link_url"`
	// ExternalUserID is the linked user of your app, or "". Don't log it.
	ExternalUserID string `json:"external_user_id"`
	JoinedAt       string `json:"joined_at"`
	CreatedAt      string `json:"created_at"`
	Livemode       bool   `json:"livemode"`
}

// CreatorUserLink is a creator's link to a user of your app (object "partner_user_link"). The partner.user_linked
// and partner.user_unlinked events carry PartnerID, ProgramID, ExternalUserID, LinkedAt and Livemode.
type CreatorUserLink struct {
	rawObject
	Object         string `json:"object"`
	PartnerID      string `json:"partner_id"`
	ProgramID      string `json:"program_id"`
	Linked         bool   `json:"linked"`
	ExternalUserID string `json:"external_user_id"`
	PersonID       string `json:"person_id"`
	LinkedAt       string `json:"linked_at"`
	LinkedBy       string `json:"linked_by"`
	Livemode       bool   `json:"livemode"`
}

// CreatorStatementAdjustment is an adjustment note on a creator's statement (object "partner_statement_adjustment").
type CreatorStatementAdjustment struct {
	rawObject
	Object    string `json:"object"`
	ID        string `json:"id"`
	ProgramID string `json:"program_id"`
	PartnerID string `json:"partner_id"`
	// Month is YYYY-MM.
	Month       string `json:"month"`
	Text        string `json:"text"`
	AmountMinor *int64 `json:"amount_minor"`
	Currency    string `json:"currency"`
	CreatedAt   string `json:"created_at"`
	Livemode    bool   `json:"livemode"`
}

// CreatorEarningPage is one page of earnings.
type CreatorEarningPage = ListPage[*CreatorEarning]

// CreatorPage is one page of creators.
type CreatorPage = ListPage[*Creator]

// CreatorContact is the creator to match when no user is linked (on your own webhook endpoints only).
type CreatorContact struct {
	ID          string `json:"id"`
	Code        string `json:"code"`
	DisplayName string `json:"display_name"`
	Email       string `json:"email"`
}

// CreatorAction is what the creator's customer did, or the milestone behind a milestone reward.
type CreatorAction struct {
	// Kind is order, goal, install or milestone.
	Kind        string `json:"kind"`
	OrderID     string `json:"order_id"`
	AmountMinor *int64 `json:"amount_minor"`
	GoalKey     string `json:"goal_key"`
	GoalEventID string `json:"goal_event_id"`
	InstallID   string `json:"install_id"`
	MilestoneID string `json:"milestone_id"`
}

// CreatorChecks are Clikgate's own checks on the earning.
type CreatorChecks struct {
	// Result is passed or flagged.
	Result   string `json:"result"`
	Category string `json:"category"`
}

// CreatorReward is a reward event's object (partner_reward.*, object "partner_reward"). Give an in-app reward
// once per IdempotencyKey. The earlier partner_reward.* events carry the gift fields and RewardBatchID; the
// delivery events carry the linked user, the action and the checks.
type CreatorReward struct {
	rawObject
	Object           string `json:"object"`
	EarningID        string `json:"earning_id"`
	IdempotencyKey   string `json:"idempotency_key"`
	ProgramID        string `json:"program_id"`
	PartnerID        string `json:"partner_id"`
	PartnerReference string `json:"partner_reference"`
	// RewardType is money, in_app, gift or credit.
	RewardType     string `json:"reward_type"`
	AmountMinor    *int64 `json:"amount_minor"`
	RewardLabel    string `json:"reward_label"`
	RewardKey      string `json:"reward_key"`
	Quantity       *int64 `json:"quantity"`
	ValueMinor     *int64 `json:"value_minor"`
	Currency       string `json:"currency"`
	GiftName       string `json:"gift_name"`
	GiftValueMinor *int64 `json:"gift_value_minor"`
	Status         string `json:"status"`
	Trigger        string `json:"trigger"`
	GoalKey        string `json:"goal_key"`
	GoalEventID    string `json:"goal_event_id"`
	// ExternalUserID is the linked user of your app, or "".
	ExternalUserID string `json:"external_user_id"`
	// Partner is set only when no user is linked.
	Partner *CreatorContact `json:"partner"`
	Action  *CreatorAction  `json:"action"`
	// CustomerID is your customer ID when you sent one.
	CustomerID         string         `json:"customer_id"`
	Checks             *CreatorChecks `json:"checks"`
	ReasonCode         string         `json:"reason_code"`
	DecisionNote       string         `json:"decision_note"`
	CountedAt          string         `json:"counted_at"`
	HoldUntil          string         `json:"hold_until"`
	DecisionDueAt      string         `json:"decision_due_at"`
	DeliveryStatus     string         `json:"delivery_status"`
	DeliveryFailReason string         `json:"delivery_fail_reason"`
	RewardBatchID      string         `json:"reward_batch_id"`
	Livemode           bool           `json:"livemode"`
}

// CreatorCommission is an earning event's object (partner_earning.*). The decision events
// (partner_earning.decision_needed, .hold_extended, .rejected) send object "partner_commission" with EarningID and
// the decision fields; partner_earning.approved sends object "partner_earning" with ID, PartnerDisplayName, Kind,
// LinkID and ApprovedAt.
type CreatorCommission struct {
	rawObject
	Object             string          `json:"object"`
	EarningID          string          `json:"earning_id"`
	ID                 string          `json:"id"`
	IdempotencyKey     string          `json:"idempotency_key"`
	ProgramID          string          `json:"program_id"`
	PartnerID          string          `json:"partner_id"`
	PartnerReference   string          `json:"partner_reference"`
	PartnerDisplayName string          `json:"partner_display_name"`
	Kind               string          `json:"kind"`
	RewardType         string          `json:"reward_type"`
	AmountMinor        *int64          `json:"amount_minor"`
	RewardLabel        string          `json:"reward_label"`
	RewardKey          string          `json:"reward_key"`
	Quantity           *int64          `json:"quantity"`
	ValueMinor         *int64          `json:"value_minor"`
	Currency           string          `json:"currency"`
	Status             string          `json:"status"`
	Trigger            string          `json:"trigger"`
	GoalKey            string          `json:"goal_key"`
	GoalEventID        string          `json:"goal_event_id"`
	LinkID             string          `json:"link_id"`
	PostTagID          string          `json:"post_tag_id"`
	ExternalUserID     string          `json:"external_user_id"`
	Partner            *CreatorContact `json:"partner"`
	Action             *CreatorAction  `json:"action"`
	CustomerID         string          `json:"customer_id"`
	Checks             *CreatorChecks  `json:"checks"`
	ReasonCode         string          `json:"reason_code"`
	DecisionNote       string          `json:"decision_note"`
	CountedAt          string          `json:"counted_at"`
	HoldUntil          string          `json:"hold_until"`
	DecisionDueAt      string          `json:"decision_due_at"`
	ApprovedAt         string          `json:"approved_at"`
	DeliveryStatus     string          `json:"delivery_status"`
	DeliveryFailReason string          `json:"delivery_fail_reason"`
	Livemode           bool            `json:"livemode"`
}

// CreatorMilestone is a milestone award (partner_milestone.reached, object "partner_milestone_award").
type CreatorMilestone struct {
	rawObject
	Object string `json:"object"`
	// ID is the award, pma_….
	ID          string `json:"id"`
	MilestoneID string `json:"milestone_id"`
	ProgramID   string `json:"program_id"`
	PartnerID   string `json:"partner_id"`
	Trigger     string `json:"trigger"`
	// GoalKey is "" for any goal.
	GoalKey string `json:"goal_key"`
	Count   int64  `json:"count"`
	// EarningID is the milestone reward's earning, or "".
	EarningID string `json:"earning_id"`
	ReachedAt string `json:"reached_at"`
	Livemode  bool   `json:"livemode"`
}

// CreatorStatementAdjustmentList is a creator's statement adjustments for one month (object "list", not paged).
type CreatorStatementAdjustmentList struct {
	rawObject
	Object string                        `json:"object"`
	Data   []*CreatorStatementAdjustment `json:"data"`
}

// CreatorDecisionSettings are a programme's decision settings (object "partner_decision_settings").
type CreatorDecisionSettings struct {
	rawObject
	Object    string `json:"object"`
	ProgramID string `json:"program_id"`
	// DecisionMode is manual, automatic or business.
	DecisionMode        string `json:"decision_mode"`
	DecisionTimeoutDays int64  `json:"decision_timeout_days"`
	// DecisionTimeoutAction is keep_waiting, approve or reject.
	DecisionTimeoutAction string `json:"decision_timeout_action"`
	DeliveryOverdueHours  int64  `json:"delivery_overdue_hours"`
	// DecisionModeChangedAt is when the decision mode or timeout action last changed, or "" (a change applies only to
	// earnings whose hold ends after it).
	DecisionModeChangedAt string `json:"decision_mode_changed_at"`
	// WaitingEarningsCount is the live commissions and rewards awaiting a decision now (a change doesn't apply to them).
	WaitingEarningsCount int64 `json:"waiting_earnings_count"`
	Livemode             bool  `json:"livemode"`
}

// CreatorMilestoneReward is a milestone's reward beyond cash.
type CreatorMilestoneReward struct {
	// Type is in_app or gift.
	Type       string `json:"type"`
	Label      string `json:"label"`
	RewardKey  string `json:"reward_key"`
	Quantity   *int64 `json:"quantity"`
	ValueMinor *int64 `json:"value_minor"`
	// Delivery is server or manual.
	Delivery string `json:"delivery"`
}

// CreatorMilestoneSetting is a milestone setting (object "partner_milestone"): after Count approved actions, give
// its reward once.
type CreatorMilestoneSetting struct {
	rawObject
	Object    string `json:"object"`
	ID        string `json:"id"`
	ProgramID string `json:"program_id"`
	Trigger   string `json:"trigger"`
	GoalKey   string `json:"goal_key"`
	Count     int64  `json:"count"`
	// AmountMinor is set for money, else nil.
	AmountMinor *int64 `json:"amount_minor"`
	// Reward is set for a reward beyond cash, else nil.
	Reward    *CreatorMilestoneReward `json:"reward"`
	CreatedAt string                  `json:"created_at"`
	Livemode  bool                    `json:"livemode"`
}

// CreatorMilestoneList is a programme's milestones (object "list").
type CreatorMilestoneList struct {
	rawObject
	Object string                     `json:"object"`
	Data   []*CreatorMilestoneSetting `json:"data"`
}

// JSON: each model reads its fields and keeps the JSON as it was sent, and gives that JSON back when marshalled.

// UnmarshalJSON reads the CreatorEarning and keeps its JSON as it was sent.
func (m *CreatorEarning) UnmarshalJSON(b []byte) error {
	type plain CreatorEarning
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the CreatorEarning back as the API sent it.
func (m CreatorEarning) MarshalJSON() ([]byte, error) {
	type plain CreatorEarning
	return writeModel(m.rawObject, plain(m))
}

// UnmarshalJSON reads the Creator and keeps its JSON as it was sent.
func (m *Creator) UnmarshalJSON(b []byte) error {
	type plain Creator
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the Creator back as the API sent it.
func (m Creator) MarshalJSON() ([]byte, error) {
	type plain Creator
	return writeModel(m.rawObject, plain(m))
}

// UnmarshalJSON reads the CreatorUserLink and keeps its JSON as it was sent.
func (m *CreatorUserLink) UnmarshalJSON(b []byte) error {
	type plain CreatorUserLink
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the CreatorUserLink back as the API sent it.
func (m CreatorUserLink) MarshalJSON() ([]byte, error) {
	type plain CreatorUserLink
	return writeModel(m.rawObject, plain(m))
}

// UnmarshalJSON reads the CreatorStatementAdjustment and keeps its JSON as it was sent.
func (m *CreatorStatementAdjustment) UnmarshalJSON(b []byte) error {
	type plain CreatorStatementAdjustment
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the CreatorStatementAdjustment back as the API sent it.
func (m CreatorStatementAdjustment) MarshalJSON() ([]byte, error) {
	type plain CreatorStatementAdjustment
	return writeModel(m.rawObject, plain(m))
}

// UnmarshalJSON reads the CreatorReward and keeps its JSON as it was sent.
func (m *CreatorReward) UnmarshalJSON(b []byte) error {
	type plain CreatorReward
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the CreatorReward back as the API sent it.
func (m CreatorReward) MarshalJSON() ([]byte, error) {
	type plain CreatorReward
	return writeModel(m.rawObject, plain(m))
}

// UnmarshalJSON reads the CreatorCommission and keeps its JSON as it was sent.
func (m *CreatorCommission) UnmarshalJSON(b []byte) error {
	type plain CreatorCommission
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the CreatorCommission back as the API sent it.
func (m CreatorCommission) MarshalJSON() ([]byte, error) {
	type plain CreatorCommission
	return writeModel(m.rawObject, plain(m))
}

// UnmarshalJSON reads the CreatorMilestone and keeps its JSON as it was sent.
func (m *CreatorMilestone) UnmarshalJSON(b []byte) error {
	type plain CreatorMilestone
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the CreatorMilestone back as the API sent it.
func (m CreatorMilestone) MarshalJSON() ([]byte, error) {
	type plain CreatorMilestone
	return writeModel(m.rawObject, plain(m))
}

// UnmarshalJSON reads the CreatorStatementAdjustmentList and keeps its JSON as it was sent.
func (m *CreatorStatementAdjustmentList) UnmarshalJSON(b []byte) error {
	type plain CreatorStatementAdjustmentList
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the CreatorStatementAdjustmentList back as the API sent it.
func (m CreatorStatementAdjustmentList) MarshalJSON() ([]byte, error) {
	type plain CreatorStatementAdjustmentList
	return writeModel(m.rawObject, plain(m))
}

// UnmarshalJSON reads the CreatorDecisionSettings and keeps its JSON as it was sent.
func (m *CreatorDecisionSettings) UnmarshalJSON(b []byte) error {
	type plain CreatorDecisionSettings
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the CreatorDecisionSettings back as the API sent it.
func (m CreatorDecisionSettings) MarshalJSON() ([]byte, error) {
	type plain CreatorDecisionSettings
	return writeModel(m.rawObject, plain(m))
}

// UnmarshalJSON reads the CreatorMilestoneSetting and keeps its JSON as it was sent.
func (m *CreatorMilestoneSetting) UnmarshalJSON(b []byte) error {
	type plain CreatorMilestoneSetting
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the CreatorMilestoneSetting back as the API sent it.
func (m CreatorMilestoneSetting) MarshalJSON() ([]byte, error) {
	type plain CreatorMilestoneSetting
	return writeModel(m.rawObject, plain(m))
}

// UnmarshalJSON reads the CreatorMilestoneList and keeps its JSON as it was sent.
func (m *CreatorMilestoneList) UnmarshalJSON(b []byte) error {
	type plain CreatorMilestoneList
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the CreatorMilestoneList back as the API sent it.
func (m CreatorMilestoneList) MarshalJSON() ([]byte, error) {
	type plain CreatorMilestoneList
	return writeModel(m.rawObject, plain(m))
}
