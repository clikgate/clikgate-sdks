package clikgate

// Models of privacy requests (SPEC 30), people, installs and codes (SPEC 32), and the webhook-only objects
// (SPEC 29). Each keeps the JSON the API sent (RawJSON), and json.Marshal gives it back.

// PrivacyRequest is a request to export or erase a subject's data. Status is pending, running, completed or
// failed. Result is nil until it completes: an export's {download_url, expires_at, installs, goal_name_events},
// or an erasure's counts per kind.
type PrivacyRequest struct {
	rawObject
	Object      string         `json:"object"`
	ID          string         `json:"id"`
	AppID       string         `json:"app_id"`
	Type        string         `json:"type"`
	SubjectType string         `json:"subject_type"`
	Status      string         `json:"status"`
	Result      map[string]any `json:"result"`
	Error       string         `json:"error"`
	CreatedAt   string         `json:"created_at"`
	CompletedAt string         `json:"completed_at"`
	Livemode    bool           `json:"livemode"`
}

// UnmarshalJSON reads the request and keeps its JSON as it was sent.
func (m *PrivacyRequest) UnmarshalJSON(b []byte) error {
	type plain PrivacyRequest
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the request back as the API sent it.
func (m PrivacyRequest) MarshalJSON() ([]byte, error) {
	type plain PrivacyRequest
	return writeModel(m.rawObject, plain(m))
}

// Person is one customer across clicks, installs and your customer ID.
type Person struct {
	rawObject
	Object         string `json:"object"`
	ID             string `json:"id"`
	Label          string `json:"label"`
	LabelSource    string `json:"label_source"`
	LabelUpdatedAt string `json:"label_updated_at"`
	// CustomerID is your customer ID (customer_user_id), or "".
	CustomerID     string `json:"customer_user_id"`
	CustomerIDHint string `json:"customer_user_id_hint"`
	ClickID        string `json:"click_id"`
	MergedInto     string `json:"merged_into"`
	CreatedAt      string `json:"created_at"`
	LastSeenAt     string `json:"last_seen_at"`
	// Links are what the person is made of: installations, clicks, your customer ID.
	Links        []PersonLink     `json:"links"`
	LabelHistory []map[string]any `json:"label_history"`
	Timeline     []map[string]any `json:"timeline"`
	CanUnmerge   bool             `json:"can_unmerge"`
	Progress     []map[string]any `json:"progress"`
	Livemode     bool             `json:"livemode"`
}

// PersonLink is one thing linked to a person (an installation, a click, a customer ID).
type PersonLink struct {
	Kind     string `json:"kind"`
	Ref      string `json:"ref"`
	LinkedBy string `json:"linked_by"`
	Verified bool   `json:"verified"`
	LinkedAt string `json:"linked_at"`
	EndedAt  string `json:"ended_at"`
}

// UnmarshalJSON reads the person and keeps its JSON as it was sent.
func (m *Person) UnmarshalJSON(b []byte) error {
	type plain Person
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the person back as the API sent it.
func (m Person) MarshalJSON() ([]byte, error) {
	type plain Person
	return writeModel(m.rawObject, plain(m))
}

// PersonSummary is one result of People.Search.
type PersonSummary struct {
	rawObject
	Object  string `json:"object"`
	ID      string `json:"id"`
	Label   string `json:"label"`
	ClickID string `json:"click_id"`
	// CustomerID is your customer ID (customer_user_id), or "".
	CustomerID string `json:"customer_user_id"`
	LastSeenAt string `json:"last_seen_at"`
	Goals      int64  `json:"goals"`
	// GoalValueMinor is the value of the person's goals per currency, in minor units ({"NGN": 750000}).
	GoalValueMinor   map[string]int64 `json:"goal_value_minor"`
	MatchedOn        string           `json:"matched_on"`
	App              map[string]any   `json:"app"`
	JoinedVia        string           `json:"joined_via"`
	JoinedCampaignID string           `json:"joined_campaign_id"`
	Referrer         map[string]any   `json:"referrer"`
	ReferredBy       map[string]any   `json:"referred_by"`
	Livemode         bool             `json:"livemode"`
}

// UnmarshalJSON reads the summary and keeps its JSON as it was sent.
func (m *PersonSummary) UnmarshalJSON(b []byte) error {
	type plain PersonSummary
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the summary back as the API sent it.
func (m PersonSummary) MarshalJSON() ([]byte, error) {
	type plain PersonSummary
	return writeModel(m.rawObject, plain(m))
}

// PersonSearchPage is one page of People.SearchPage.
type PersonSearchPage = ListPage[*PersonSummary]

// Install is one install of one of your apps: how it was attributed, its device, and whether it was uninstalled.
type Install struct {
	rawObject
	Object            string     `json:"object"`
	ID                string     `json:"id"`
	AppID             string     `json:"app_id"`
	InstallationID    string     `json:"installation_id"`
	Platform          string     `json:"platform"`
	FirstOpenAt       string     `json:"first_open_at"`
	AppVersion        string     `json:"app_version"`
	SDKVersion        string     `json:"sdk_version"`
	OSVersion         string     `json:"os_version"`
	DeviceModel       string     `json:"device_model"`
	Country           string     `json:"country"`
	IsReinstall       bool       `json:"is_reinstall"`
	PreviousInstallID string     `json:"previous_install_id"`
	AttributionStatus string     `json:"attribution_status"`
	InstallKind       string     `json:"install_kind"`
	MatchType         string     `json:"match_type"`
	ClickID           string     `json:"click_id"`
	ClickedAt         string     `json:"clicked_at"`
	AttributedAt      string     `json:"attributed_at"`
	Link              *ObjectRef `json:"link"`
	CampaignID        string     `json:"campaign_id"`
	FraudFlags        []string   `json:"fraud_flags"`
	// CustomerID is your customer ID (customer_user_id), or "".
	CustomerID            string `json:"customer_user_id"`
	IdentityVerified      bool   `json:"identity_verified"`
	LastSeenAt            string `json:"last_seen_at"`
	ActiveDaysCount       int64  `json:"active_days_count"`
	OptOut                bool   `json:"opt_out"`
	UninstallStatus       string `json:"uninstall_status"`
	UninstalledDetectedAt string `json:"uninstalled_detected_at"`
	// UninstallSource says which route saw the uninstall: clikgate_push or server_report ("" when not uninstalled).
	UninstallSource string     `json:"uninstall_source"`
	CreatedAt       string     `json:"created_at"`
	Person          *PersonRef `json:"person"`
	Livemode        bool       `json:"livemode"`
}

// UnmarshalJSON reads the install and keeps its JSON as it was sent.
func (m *Install) UnmarshalJSON(b []byte) error {
	type plain Install
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the install back as the API sent it.
func (m Install) MarshalJSON() ([]byte, error) {
	type plain Install
	return writeModel(m.rawObject, plain(m))
}

// CodeRedemption is the answer of Codes.Redeem. A referral code can create a referral (Referral, else nil);
// ReferralError says why it didn't.
type CodeRedemption struct {
	rawObject
	Object         string             `json:"object"`
	OfflineTouchID string             `json:"offline_touch_id"`
	Code           RedeemedCode       `json:"code"`
	Referral       *Referral          `json:"referral"`
	Linked         bool               `json:"linked"`
	ReferralError  *CodeReferralError `json:"referral_error"`
	Livemode       bool               `json:"livemode"`
}

// RedeemedCode is the code that was redeemed and what it belongs to.
type RedeemedCode struct {
	Code       string `json:"code"`
	Kind       string `json:"kind"`
	LinkID     string `json:"link_id"`
	CampaignID string `json:"campaign_id"`
	ReferrerID string `json:"referrer_id"`
	ProgramID  string `json:"program_id"`
}

// CodeReferralError says why a referral code made no referral (already_referred, …).
type CodeReferralError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// UnmarshalJSON reads the redemption and keeps its JSON as it was sent.
func (m *CodeRedemption) UnmarshalJSON(b []byte) error {
	type plain CodeRedemption
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the redemption back as the API sent it, with reward amounts on its referral.
func (m CodeRedemption) MarshalJSON() ([]byte, error) {
	if m.raw == nil {
		type plain CodeRedemption
		return encodeJSON(plain(m))
	}
	return patchRaw(m.raw, func(out map[string]any) error {
		if referral, ok := out["referral"].(map[string]any); ok {
			addRewardAmounts(referral, "reward_snapshot")
		}
		return nil
	})
}

// PaymentReport is a payment report (a webhook's payment.* object): a Payment goal your website or app reported,
// and how it was confirmed.
type PaymentReport struct {
	rawObject
	Object       string         `json:"object"`
	ID           string         `json:"id"`
	Provider     string         `json:"provider"`
	Reference    string         `json:"reference"`
	Source       string         `json:"source"`
	Goal         string         `json:"goal"`
	Status       string         `json:"status"`
	StatusReason string         `json:"status_reason"`
	ClickID      string         `json:"click_id"`
	InstallID    string         `json:"installation_id"`
	LinkID       string         `json:"link_id"`
	Channel      string         `json:"channel"`
	Confirmation map[string]any `json:"confirmation"`
	Counted      bool           `json:"counted"`
	GoalEventID  string         `json:"goal_event_id"`
	// RefundedAmountMinor is the refunded amount in minor units.
	RefundedAmountMinor int64  `json:"refunded_amount_minor"`
	OccurredAt          string `json:"occurred_at"`
	CreatedAt           string `json:"created_at"`
	DecidedAt           string `json:"decided_at"`
	ExpiresAt           string `json:"expires_at"`
	Livemode            bool   `json:"livemode"`
}

// UnmarshalJSON reads the report and keeps its JSON as it was sent.
func (m *PaymentReport) UnmarshalJSON(b []byte) error {
	type plain PaymentReport
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the report back as the API sent it.
func (m PaymentReport) MarshalJSON() ([]byte, error) {
	type plain PaymentReport
	return writeModel(m.rawObject, plain(m))
}

// WebhookGoalEvent is a goal event as the goal.completed and goal.reversed webhooks show it. Status is the
// attribution state. Reference is "" in private mode.
type WebhookGoalEvent struct {
	rawObject
	Object string `json:"object"`
	ID     string `json:"id"`
	Goal   string `json:"goal"`
	// Value is in normal units as a decimal string, or nil; ValueMinor the same in minor units.
	Value           *string    `json:"value"`
	ValueMinor      *int64     `json:"value_minor"`
	Currency        string     `json:"currency"`
	FirstForClick   *bool      `json:"first_for_click"`
	IsFirstCustomer *bool      `json:"is_first_customer"`
	Link            *ObjectRef `json:"link"`
	Campaign        *ObjectRef `json:"campaign"`
	ClickedAt       string     `json:"clicked_at"`
	OccurredAt      string     `json:"occurred_at"`
	Status          string     `json:"status"`
	ReceivedAs      string     `json:"received_as"`
	GoalGroup       *NamedRef  `json:"goal_group"`
	Reference       string     `json:"reference"`
	Person          *PersonRef `json:"person"`
	Backfilled      *bool      `json:"backfilled"`
	Livemode        bool       `json:"livemode"`
}

// UnmarshalJSON reads the goal event and keeps its JSON as it was sent.
func (m *WebhookGoalEvent) UnmarshalJSON(b []byte) error {
	type plain WebhookGoalEvent
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the goal event back as the API sent it.
func (m WebhookGoalEvent) MarshalJSON() ([]byte, error) {
	type plain WebhookGoalEvent
	return writeModel(m.rawObject, plain(m))
}

// DeviceChange is the object of a person.device_changed webhook: a person moved to a new phone (Kind "switch")
// or added a second device ("second_device"). GapDays is nil for a second device.
type DeviceChange struct {
	rawObject
	Object         string `json:"object"`
	ID             string `json:"id"`
	DeviceChangeID string `json:"device_change_id"`
	PersonID       string `json:"person_id"`
	// CustomerID is your customer ID, or "".
	CustomerID     string           `json:"customer_id"`
	AppID          string           `json:"app_id"`
	Kind           string           `json:"kind"`
	From           DeviceChangeSide `json:"from"`
	To             DeviceChangeSide `json:"to"`
	FromLastSeenAt string           `json:"from_last_seen_at"`
	ToFirstOpenAt  string           `json:"to_first_open_at"`
	GapDays        *int64           `json:"gap_days"`
	Livemode       bool             `json:"livemode"`
}

// DeviceChangeSide is one device of a device change.
type DeviceChangeSide struct {
	Platform    string `json:"platform"`
	DeviceModel string `json:"device_model"`
}

// UnmarshalJSON reads the device change and keeps its JSON as it was sent.
func (m *DeviceChange) UnmarshalJSON(b []byte) error {
	type plain DeviceChange
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the device change back as the API sent it.
func (m DeviceChange) MarshalJSON() ([]byte, error) {
	type plain DeviceChange
	return writeModel(m.rawObject, plain(m))
}
