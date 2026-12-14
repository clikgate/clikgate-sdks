package clikgate

import "encoding/json"

// Every model below keeps the JSON the API sent (RawJSON), so fields this SDK version doesn't know are kept, and
// json.Marshal gives the object back exactly as it came. Amounts are decimal strings (Value) or whole minor units
// (ValueMinor), never floats.

// GoalEvent is the answer to a goal: whether it was counted, and why not when it wasn't.
type GoalEvent struct {
	rawObject
	Object    string `json:"object"`
	ID        string `json:"id"`
	Goal      string `json:"goal"`
	Reference string `json:"reference"`
	// Status is counted, waiting, refused or received (the GoalStatus constants). GoalStatus is a string type, so a
	// value this SDK doesn't know is kept as is.
	Status GoalStatus `json:"status"`
	// Reason says why a goal wasn't counted (waiting_for_confirmation, unattributed, …), or "" when counted.
	Reason        string          `json:"reason"`
	GoalKind      GoalKind        `json:"goal_kind"`
	Counted       bool            `json:"counted"`
	ValueIgnored  bool            `json:"value_ignored"`
	EventStatus   string          `json:"event_status"`
	Value         *string         `json:"value"`
	ValueMinor    *int64          `json:"value_minor"`
	Currency      string          `json:"currency"`
	FirstForClick *bool           `json:"first_for_click"`
	AttributedTo  json.RawMessage `json:"attributed_to"`
	Payment       *GoalPayment    `json:"payment"`
	Livemode      bool            `json:"livemode"`
}

// GoalPayment is, on a Payment goal sent by your server, how its confirmation matched.
type GoalPayment struct {
	ConfirmationID string `json:"confirmation_id"`
	MatchStatus    string `json:"match_status"`
	ReportID       string `json:"report_id"`
	Provider       string `json:"provider"`
}

func (m *GoalEvent) UnmarshalJSON(b []byte) error {
	type plain GoalEvent
	return readModel(b, (*plain)(m), &m.rawObject)
}
func (m GoalEvent) MarshalJSON() ([]byte, error) {
	type plain GoalEvent
	return writeModel(m.rawObject, plain(m))
}

// GoalBatchResult is the answer to a batch: one item per event, in order. Failed items are not errors.
type GoalBatchResult struct {
	rawObject
	Object string          `json:"object"`
	Data   []GoalBatchItem `json:"data"`
}

// GoalBatchItem is one event's result in a batch: OK with its GoalEvent, or not OK with an error object.
type GoalBatchItem struct {
	Index     int            `json:"index"`
	OK        bool           `json:"ok"`
	Status    int            `json:"status"`
	GoalEvent *GoalEvent     `json:"goal_event"`
	Error     map[string]any `json:"error"`
}

func (m *GoalBatchResult) UnmarshalJSON(b []byte) error {
	type plain GoalBatchResult
	return readModel(b, (*plain)(m), &m.rawObject)
}
func (m GoalBatchResult) MarshalJSON() ([]byte, error) {
	type plain GoalBatchResult
	return writeModel(m.rawObject, plain(m))
}

// Conversion is a conversion (older API). When conversions.Create was given a Payment goal, the answer is a goal
// event instead: IsGoalEvent tells, and AsGoalEvent reads it.
type Conversion struct {
	rawObject
	Object              string         `json:"object"`
	ID                  string         `json:"id"`
	ExternalID          string         `json:"external_id"`
	Status              string         `json:"status"`
	Type                string         `json:"type"`
	AmountMinor         *int64         `json:"amount_minor"`
	ReversedAmountMinor *int64         `json:"reversed_amount_minor"`
	Value               *string        `json:"value"`
	ValueMinor          *int64         `json:"value_minor"`
	Currency            string         `json:"currency"`
	ClickID             string         `json:"click_id"`
	Goal                string         `json:"goal"`
	Metadata            map[string]any `json:"metadata"`
	Livemode            bool           `json:"livemode"`
	// Source and Trust say where the conversion came from and how far it is trusted.
	Source string `json:"source"`
	Trust  string `json:"trust"`
	// Link and Campaign are the attributed link and campaign, or nil.
	Link     *ObjectRef `json:"link"`
	Campaign *ObjectRef `json:"campaign"`
	// FirstForClick and IsFirstCustomer are nil when not known.
	FirstForClick   *bool  `json:"first_for_click"`
	IsFirstCustomer *bool  `json:"is_first_customer"`
	InstallationID  string `json:"installation_id"`
	ClickedAt       string `json:"clicked_at"`
	OccurredAt      string `json:"occurred_at"`
	ReceivedAt      string `json:"received_at"`
	CreatedAt       string `json:"created_at"`
}

func (m *Conversion) UnmarshalJSON(b []byte) error {
	type plain Conversion
	return readModel(b, (*plain)(m), &m.rawObject)
}
func (m Conversion) MarshalJSON() ([]byte, error) {
	type plain Conversion
	return writeModel(m.rawObject, plain(m))
}

// IsGoalEvent is true when the answer is a goal event (object "goal_event"), not a conversion.
func (m *Conversion) IsGoalEvent() bool { return m.Object == "goal_event" }

// AsGoalEvent reads the answer as a goal event, or nil when it is a conversion.
func (m *Conversion) AsGoalEvent() *GoalEvent {
	if !m.IsGoalEvent() || m.raw == nil {
		return nil
	}
	var g GoalEvent
	if err := json.Unmarshal(m.raw, &g); err != nil {
		return nil
	}
	return &g
}
