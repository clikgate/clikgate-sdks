package clikgate

import "encoding/json"

// The Customer Trail and segment models (SPEC 34.2). Each keeps the JSON the API sent (RawJSON), and
// json.Marshal gives it back. Amounts are whole minor units (int64), never floats.

// Customer is one of your customers on the Customer Trail: how they first arrived, what they did since and what
// they have paid so far (confirmed payments only).
type Customer struct {
	rawObject
	Object string `json:"object"`
	// ID is the Customer Trail ID (ctm_…).
	ID string `json:"id"`
	// CustomerID is your customer ID, or "" in private mode.
	CustomerID          string            `json:"customer_id"`
	CustomerIDVerified  bool              `json:"customer_id_verified"`
	FirstArrivedFrom    FirstArrival      `json:"first_arrived_from"`
	Referred            bool              `json:"referred"`
	ReferredBy          *CustomerReferrer `json:"referred_by"`
	FirstSeenAt         string            `json:"first_seen_at"`
	IdentifiedAt        string            `json:"identified_at"`
	AppInstalled        *bool             `json:"app_installed"`
	AppPlatform         string            `json:"app_platform"`
	AppLanguage         string            `json:"app_language"`
	Country             string            `json:"country"`
	ConfirmedPayments   int64             `json:"confirmed_payments"`
	PaidSoFar           CustomerPaid      `json:"paid_so_far"`
	PaidByCurrency      map[string]int64  `json:"paid_by_currency"`
	FirstPaymentAt      string            `json:"first_payment_at"`
	LastPaymentAt       string            `json:"last_payment_at"`
	AveragePaymentMinor *int64            `json:"average_payment_minor"`
	GoalsReached        int64             `json:"goals_reached"`
	FriendsReferred     int64             `json:"friends_referred"`
	FriendsReferredPaid int64             `json:"friends_referred_paid"`
	InAppSeen           *int64            `json:"inapp_seen"`
	InAppTapped         *int64            `json:"inapp_tapped"`
	LastActivity        *CustomerActivity `json:"last_activity"`
	Status              CustomerStatus    `json:"status"`
	// Segments are the segments the customer is in (on Get and SetAttributes).
	Segments []NamedRef `json:"segments"`
	// Attributes are your custom attributes (on Get and SetAttributes).
	Attributes map[string]any `json:"attributes"`
	// Tags are the customer's tags (Customers.SetTags).
	Tags     []string `json:"tags"`
	Livemode bool     `json:"livemode"`
}

// FirstArrival is how a customer first arrived: the channel (instagram, whatsapp, direct, …) and the campaign,
// link or partner when known.
type FirstArrival struct {
	Channel    string `json:"channel"`
	CampaignID string `json:"campaign_id"`
	LinkID     string `json:"link_id"`
	PartnerID  string `json:"partner_id"`
}

// CustomerReferrer is who referred a customer.
type CustomerReferrer struct {
	ReferrerID string `json:"referrer_id"`
	CustomerID string `json:"customer_id"`
}

// CustomerPaid is what a customer has paid so far in the reporting currency, in minor units.
type CustomerPaid struct {
	AmountMinor int64  `json:"amount_minor"`
	Currency    string `json:"currency"`
}

// CustomerActivity is a customer's last activity.
type CustomerActivity struct {
	Type      string `json:"type"`
	At        string `json:"at"`
	GoalKey   string `json:"goal_key"`
	LinkID    string `json:"link_id"`
	MessageID string `json:"message_id"`
	Platform  string `json:"platform"`
}

// CustomerStatus is a customer's status: Key is new, first_time_buyer, repeat or inactive, and Name your
// organisation's own name for it.
type CustomerStatus struct {
	Key       string `json:"key"`
	Name      string `json:"name"`
	ChangedAt string `json:"changed_at"`
}

// UnmarshalJSON reads the customer and keeps its JSON as it was sent.
func (m *Customer) UnmarshalJSON(b []byte) error {
	type plain Customer
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the customer back as the API sent it.
func (m Customer) MarshalJSON() ([]byte, error) {
	type plain Customer
	return writeModel(m.rawObject, plain(m))
}

// CustomerPage is one page of Customers.ListPage. Columns are the columns your organisation has; PrivateMode is
// true when customer IDs are hidden.
type CustomerPage struct {
	rawObject
	Object      string      `json:"object"`
	Data        []*Customer `json:"data"`
	HasMore     bool        `json:"has_more"`
	NextCursor  string      `json:"next_cursor"`
	Columns     []string    `json:"columns"`
	PrivateMode bool        `json:"private_mode"`
}

// UnmarshalJSON reads the page and keeps its JSON as it was sent.
func (m *CustomerPage) UnmarshalJSON(b []byte) error {
	type plain CustomerPage
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the page back as the API sent it.
func (m CustomerPage) MarshalJSON() ([]byte, error) {
	type plain CustomerPage
	return writeModel(m.rawObject, plain(m))
}

// CustomerTimeline is one page of a customer's timeline, newest first. FirstPaymentAt is where the "first
// payment" divider goes. The next page: Customers.Timeline with Before set to NextCursor.
type CustomerTimeline struct {
	rawObject
	Object string `json:"object"`
	// Customer is the Customer Trail ID (ctm_…).
	Customer       string          `json:"customer"`
	IdentifiedAt   string          `json:"identified_at"`
	FirstPaymentAt string          `json:"first_payment_at"`
	Data           []TimelineEntry `json:"data"`
	HasMore        bool            `json:"has_more"`
	NextCursor     string          `json:"next_cursor"`
	Livemode       bool            `json:"livemode"`
}

// TimelineEntry is one thing a customer did. Type is click, install, app_open, goal, payment, signed_up,
// status_changed, segment_entered, … (a plain string: new types can appear). Source is app, web, server,
// payment_provider or clikgate. Details holds IDs only.
type TimelineEntry struct {
	Type              string         `json:"type"`
	OccurredAt        string         `json:"occurred_at"`
	Day               string         `json:"day"`
	Source            string         `json:"source"`
	BeforeSignUp      bool           `json:"before_sign_up"`
	AfterFirstPayment bool           `json:"after_first_payment"`
	Details           map[string]any `json:"details"`
}

// UnmarshalJSON reads the timeline and keeps its JSON as it was sent.
func (m *CustomerTimeline) UnmarshalJSON(b []byte) error {
	type plain CustomerTimeline
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the timeline back as the API sent it.
func (m CustomerTimeline) MarshalJSON() ([]byte, error) {
	type plain CustomerTimeline
	return writeModel(m.rawObject, plain(m))
}

// CustomerDeletion is the confirmation record of Customers.Delete (it doesn't hold the customer ID). Status is
// pending or done; Removed counts what was removed per kind.
type CustomerDeletion struct {
	rawObject
	Object         string           `json:"object"`
	ID             string           `json:"id"`
	Status         string           `json:"status"`
	RequestedAt    string           `json:"requested_at"`
	DueBy          string           `json:"due_by"`
	CompletedAt    string           `json:"completed_at"`
	BackupsClearBy string           `json:"backups_clear_by"`
	Removed        map[string]int64 `json:"removed"`
	Livemode       bool             `json:"livemode"`
}

// UnmarshalJSON reads the deletion and keeps its JSON as it was sent.
func (m *CustomerDeletion) UnmarshalJSON(b []byte) error {
	type plain CustomerDeletion
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the deletion back as the API sent it.
func (m CustomerDeletion) MarshalJSON() ([]byte, error) {
	type plain CustomerDeletion
	return writeModel(m.rawObject, plain(m))
}

// Segment is a named group of customers defined by rules (its membership updates by itself), or a manual group
// (Kind SegmentKindManual) your server adds people to. Size is always the exact number, 0 to 9 too
// (SizeText says it in words).
type Segment struct {
	rawObject
	Object      string `json:"object"`
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	// Kind is rules or manual ("" from an API that doesn't send it: rules).
	Kind string `json:"kind"`
	// Rules are empty for a manual group.
	Rules map[string]any `json:"rules"`
	// ReadyMade is the ready-made segment it started as, or "".
	ReadyMade string `json:"ready_made"`
	// TimeBased is true when the segment is rechecked every hour.
	TimeBased     bool   `json:"time_based"`
	Size          *int64 `json:"size"`
	SizeText      string `json:"size_text"`
	SizeUpdatedAt string `json:"size_updated_at"`
	LastRecountAt string `json:"last_recount_at"`
	CreatedAt     string `json:"created_at"`
	UpdatedAt     string `json:"updated_at"`
	Livemode      bool   `json:"livemode"`
}

// UnmarshalJSON reads the segment and keeps its JSON as it was sent.
func (m *Segment) UnmarshalJSON(b []byte) error {
	type plain Segment
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the segment back as the API sent it.
func (m Segment) MarshalJSON() ([]byte, error) {
	type plain Segment
	return writeModel(m.rawObject, plain(m))
}

// SegmentList is every segment, with the number your plan allows (Limit, nil for no limit) and how many are
// used.
type SegmentList struct {
	rawObject
	Object string     `json:"object"`
	Data   []*Segment `json:"data"`
	Limit  *int64     `json:"limit"`
	Used   int64      `json:"used"`
}

// UnmarshalJSON reads the list and keeps its JSON as it was sent.
func (m *SegmentList) UnmarshalJSON(b []byte) error {
	type plain SegmentList
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the list back as the API sent it.
func (m SegmentList) MarshalJSON() ([]byte, error) {
	type plain SegmentList
	return writeModel(m.rawObject, plain(m))
}

// SegmentMember is one customer in a segment.
type SegmentMember struct {
	rawObject
	Object string `json:"object"`
	// Customer is the Customer Trail ID (ctm_…).
	Customer string `json:"customer"`
	// CustomerID is your customer ID, or "" in private mode.
	CustomerID string `json:"customer_id"`
	JoinedAt   string `json:"joined_at"`
	Livemode   bool   `json:"livemode"`
}

// UnmarshalJSON reads the member and keeps its JSON as it was sent.
func (m *SegmentMember) UnmarshalJSON(b []byte) error {
	type plain SegmentMember
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the member back as the API sent it.
func (m SegmentMember) MarshalJSON() ([]byte, error) {
	type plain SegmentMember
	return writeModel(m.rawObject, plain(m))
}

// SegmentMemberPage is one page of Segments.MembersPage; Total is the exact number of members.
type SegmentMemberPage struct {
	rawObject
	Object     string           `json:"object"`
	Data       []*SegmentMember `json:"data"`
	HasMore    bool             `json:"has_more"`
	NextCursor string           `json:"next_cursor"`
	Total      int64            `json:"total"`
}

// UnmarshalJSON reads the page and keeps its JSON as it was sent.
func (m *SegmentMemberPage) UnmarshalJSON(b []byte) error {
	type plain SegmentMemberPage
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the page back as the API sent it.
func (m SegmentMemberPage) MarshalJSON() ([]byte, error) {
	type plain SegmentMemberPage
	return writeModel(m.rawObject, plain(m))
}

// SegmentSummary is a segment's page: its size over time (oldest first), who joined and left in the last 7
// and 30 days, up to 10 sample members, and where it is used. Every count is the exact number.
type SegmentSummary struct {
	rawObject
	Object      string           `json:"object"`
	Segment     *Segment         `json:"segment"`
	SizeHistory []SegmentSizeDay `json:"size_history"`
	Last7Days   SegmentMovement  `json:"last_7_days"`
	Last30Days  SegmentMovement  `json:"last_30_days"`
	Sample      []SegmentSample  `json:"sample"`
	WhereUsed   map[string]any   `json:"where_used"`
	Livemode    bool             `json:"livemode"`
}

// SegmentSizeDay is a segment's size on one day (always the exact number).
type SegmentSizeDay struct {
	Day  string `json:"day"`
	Size *int64 `json:"size"`
}

// SegmentMovement counts the customers who joined and left a segment. The API always sends the exact
// numbers, so JoinedFewerThan10 and LeftFewerThan10 are false; they stay so existing code compiles.
type SegmentMovement struct {
	Joined int64 `json:"joined"`
	Left   int64 `json:"left"`
	// JoinedFewerThan10 is true only when the API sends null for Joined, which it no longer does.
	JoinedFewerThan10 bool `json:"-"`
	// LeftFewerThan10 is true only when the API sends null for Left, which it no longer does.
	LeftFewerThan10 bool `json:"-"`
}

// UnmarshalJSON reads the counts; a null count sets its FewerThan10 flag.
func (m *SegmentMovement) UnmarshalJSON(b []byte) error {
	var wire struct {
		Joined *int64 `json:"joined"`
		Left   *int64 `json:"left"`
	}
	if err := json.Unmarshal(b, &wire); err != nil {
		return err
	}
	*m = SegmentMovement{JoinedFewerThan10: wire.Joined == nil, LeftFewerThan10: wire.Left == nil}
	if wire.Joined != nil {
		m.Joined = *wire.Joined
	}
	if wire.Left != nil {
		m.Left = *wire.Left
	}
	return nil
}

// SegmentSample is one sample member of a segment.
type SegmentSample struct {
	Customer   string `json:"customer"`
	CustomerID string `json:"customer_id"`
}

// UnmarshalJSON reads the summary and keeps its JSON as it was sent.
func (m *SegmentSummary) UnmarshalJSON(b []byte) error {
	type plain SegmentSummary
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the summary back as the API sent it.
func (m SegmentSummary) MarshalJSON() ([]byte, error) {
	type plain SegmentSummary
	return writeModel(m.rawObject, plain(m))
}

// CustomerStatusChange is the object of a customer.status_changed webhook. CustomerID is "" after the customer
// was deleted; PreviousStatus is "" for the first change.
type CustomerStatusChange struct {
	rawObject
	Object         string `json:"object"`
	CustomerID     string `json:"customer_id"`
	Status         string `json:"status"`
	PreviousStatus string `json:"previous_status"`
	OccurredAt     string `json:"occurred_at"`
	Livemode       bool   `json:"livemode"`
}

// UnmarshalJSON reads the change and keeps its JSON as it was sent.
func (m *CustomerStatusChange) UnmarshalJSON(b []byte) error {
	type plain CustomerStatusChange
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the change back as the API sent it.
func (m CustomerStatusChange) MarshalJSON() ([]byte, error) {
	type plain CustomerStatusChange
	return writeModel(m.rawObject, plain(m))
}

// SegmentMembership is the object of a segment.entered or segment.left webhook. CustomerID is "" after the
// customer was deleted.
type SegmentMembership struct {
	rawObject
	Object     string `json:"object"`
	CustomerID string `json:"customer_id"`
	SegmentID  string `json:"segment_id"`
	OccurredAt string `json:"occurred_at"`
	Livemode   bool   `json:"livemode"`
}

// UnmarshalJSON reads the membership and keeps its JSON as it was sent.
func (m *SegmentMembership) UnmarshalJSON(b []byte) error {
	type plain SegmentMembership
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the membership back as the API sent it.
func (m SegmentMembership) MarshalJSON() ([]byte, error) {
	type plain SegmentMembership
	return writeModel(m.rawObject, plain(m))
}
