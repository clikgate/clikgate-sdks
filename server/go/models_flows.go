package clikgate

// The models of flows, website messages, discount code lists and customer imports (SPEC 36.2), and the objects of
// the flow webhook events (SPEC 36.3). Each keeps the JSON the API sent (RawJSON), and json.Marshal gives it back.
//
// Small numbers: a count of people that is 1 to 9 is nil ("Fewer than 10"), and so is a number hidden only so
// that a small group can't be worked out by subtraction ("Withheld"). A rate made from a hidden count is nil too.
// Hidden maps each such field name to why it is nil (HiddenFewerThan10 or HiddenWithheld); the *Text fields give
// the words to show. Amounts are whole minor units (int64), never floats.

// Why a number is nil in a report (the values of a model's Hidden map).
const (
	// HiddenFewerThan10: the count is 1 to 9.
	HiddenFewerThan10 = "fewer_than_10"
	// HiddenWithheld: the number is hidden so that a small group can't be worked out by subtraction.
	HiddenWithheld = "withheld"
)

// FlowListItem is one flow in Flows.List and ListPage.
type FlowListItem struct {
	rawObject
	Object string `json:"object"`
	// ID is flw_….
	ID   string `json:"id"`
	Name string `json:"name"`
	// Status is draft, waiting_for_approval, live, paused or archived.
	Status                string `json:"status"`
	Stopped               bool   `json:"stopped"`
	TriggerType           string `json:"trigger_type"`
	LiveVersion           *int   `json:"live_version"`
	HasUnpublishedChanges bool   `json:"has_unpublished_changes"`
	// PeopleInFlow is nil when 1 to 9.
	PeopleInFlow     *int   `json:"people_in_flow"`
	PeopleInFlowText string `json:"people_in_flow_text"`
	// Conversions is in the period; nil when 1 to 9.
	Conversions           *int              `json:"conversions"`
	ConfirmedRevenueMinor int64             `json:"confirmed_revenue_minor"`
	Currency              string            `json:"currency"`
	UpdatedAt             string            `json:"updated_at"`
	Hidden                map[string]string `json:"hidden"`
	Livemode              bool              `json:"livemode"`
}

// UnmarshalJSON reads the flow and keeps its JSON as it was sent.
func (m *FlowListItem) UnmarshalJSON(b []byte) error {
	type plain FlowListItem
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the flow back as the API sent it.
func (m FlowListItem) MarshalJSON() ([]byte, error) {
	type plain FlowListItem
	return writeModel(m.rawObject, plain(m))
}

// FlowPage is one page of flows, with the period totals.
type FlowPage struct {
	rawObject
	Object     string          `json:"object"`
	Data       []*FlowListItem `json:"data"`
	HasMore    bool            `json:"has_more"`
	NextCursor string          `json:"next_cursor"`
	LiveFlows  int             `json:"live_flows"`
	// LiveFlowLimit is nil when your plan's limit is agreed with you.
	LiveFlowLimit *int   `json:"live_flow_limit"`
	Stopped       bool   `json:"stopped"`
	PeriodFrom    string `json:"period_from"`
	PeriodTo      string `json:"period_to"`
	// Conversions is nil when 1 to 9.
	Conversions     *int              `json:"conversions"`
	ConversionsText string            `json:"conversions_text"`
	Revenue         int64             `json:"revenue"`
	Currency        string            `json:"currency"`
	Hidden          map[string]string `json:"hidden"`
}

// UnmarshalJSON reads the page and keeps its JSON as it was sent.
func (m *FlowPage) UnmarshalJSON(b []byte) error {
	type plain FlowPage
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the page back as the API sent it.
func (m FlowPage) MarshalJSON() ([]byte, error) {
	type plain FlowPage
	return writeModel(m.rawObject, plain(m))
}

// FlowApproval is where a flow is in its approval.
type FlowApproval struct {
	Required        bool   `json:"required"`
	SubmittedBy     string `json:"submitted_by"`
	SubmittedAt     string `json:"submitted_at"`
	ApprovedBy      string `json:"approved_by"`
	ApprovedAt      string `json:"approved_at"`
	RejectionReason string `json:"rejection_reason"`
}

// Flow is a journey people move through: waits, messages, splits and actions. Definition and Canvas are maps, as
// the dashboard's flow editor builds them.
type Flow struct {
	rawObject
	Object      string `json:"object"`
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	// Status is draft, waiting_for_approval, live, paused or archived.
	Status                string         `json:"status"`
	Stopped               bool           `json:"stopped"`
	TriggerType           string         `json:"trigger_type"`
	LiveVersionID         string         `json:"live_version_id"`
	LiveVersion           *int           `json:"live_version"`
	DraftVersionID        string         `json:"draft_version_id"`
	DraftVersion          *int           `json:"draft_version"`
	HasUnpublishedChanges bool           `json:"has_unpublished_changes"`
	Definition            map[string]any `json:"definition"`
	Canvas                map[string]any `json:"canvas"`
	// PeopleInFlow is nil when 1 to 9.
	PeopleInFlow     *int         `json:"people_in_flow"`
	PeopleInFlowText string       `json:"people_in_flow_text"`
	Approval         FlowApproval `json:"approval"`
	TemplateKey      string       `json:"template_key"`
	CreatedBy        string       `json:"created_by"`
	CreatedAt        string       `json:"created_at"`
	UpdatedAt        string       `json:"updated_at"`
	PublishedAt      string       `json:"published_at"`
	PausedAt         string       `json:"paused_at"`
	ArchivedAt       string       `json:"archived_at"`
	Livemode         bool         `json:"livemode"`
}

// UnmarshalJSON reads the flow and keeps its JSON as it was sent.
func (m *Flow) UnmarshalJSON(b []byte) error {
	type plain Flow
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the flow back as the API sent it.
func (m Flow) MarshalJSON() ([]byte, error) {
	type plain Flow
	return writeModel(m.rawObject, plain(m))
}

// FlowProblem is one problem Flows.Check found.
type FlowProblem struct {
	Code string `json:"code"`
	// Severity is error or warning.
	Severity string `json:"severity"`
	StepID   string `json:"step_id"`
	Field    string `json:"field"`
	Message  string `json:"message"`
}

// FlowCheck is what publishing a flow would do: its problems, whether it needs approval and how many people are
// at steps the new version removes.
type FlowCheck struct {
	rawObject
	Object               string        `json:"object"`
	OK                   bool          `json:"ok"`
	NeedsApproval        bool          `json:"needs_approval"`
	Problems             []FlowProblem `json:"problems"`
	PeopleAtRemovedSteps *int          `json:"people_at_removed_steps"`
	Livemode             bool          `json:"livemode"`
}

// UnmarshalJSON reads the check and keeps its JSON as it was sent.
func (m *FlowCheck) UnmarshalJSON(b []byte) error {
	type plain FlowCheck
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the check back as the API sent it.
func (m FlowCheck) MarshalJSON() ([]byte, error) {
	type plain FlowCheck
	return writeModel(m.rawObject, plain(m))
}

// FlowVersion is one version of a flow.
type FlowVersion struct {
	rawObject
	Object string `json:"object"`
	// ID is flv_….
	ID      string `json:"id"`
	FlowID  string `json:"flow_id"`
	Version int    `json:"version"`
	// Status is draft, waiting_for_approval, live or retired.
	Status     string         `json:"status"`
	Definition map[string]any `json:"definition"`
	// MovePolicy is stay or move_at_next_step.
	MovePolicy string `json:"move_policy"`
	Note       string `json:"note"`
	// PeopleOnVersion is nil when 1 to 9.
	PeopleOnVersion *int   `json:"people_on_version"`
	CreatedBy       string `json:"created_by"`
	CreatedAt       string `json:"created_at"`
	PublishedBy     string `json:"published_by"`
	PublishedAt     string `json:"published_at"`
	ApprovedBy      string `json:"approved_by"`
	RetiredAt       string `json:"retired_at"`
	Livemode        bool   `json:"livemode"`
}

// UnmarshalJSON reads the version and keeps its JSON as it was sent.
func (m *FlowVersion) UnmarshalJSON(b []byte) error {
	type plain FlowVersion
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the version back as the API sent it.
func (m FlowVersion) MarshalJSON() ([]byte, error) {
	type plain FlowVersion
	return writeModel(m.rawObject, plain(m))
}

// FlowVersionList is every version of a flow (not paged).
type FlowVersionList struct {
	rawObject
	Object string         `json:"object"`
	Data   []*FlowVersion `json:"data"`
}

// UnmarshalJSON reads the list and keeps its JSON as it was sent.
func (m *FlowVersionList) UnmarshalJSON(b []byte) error {
	type plain FlowVersionList
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the list back as the API sent it.
func (m FlowVersionList) MarshalJSON() ([]byte, error) {
	type plain FlowVersionList
	return writeModel(m.rawObject, plain(m))
}

// FlowPeopleResult is the answer to Flows.AddPeople, AddSegment, RemovePeople and RemoveEveryone. Accepted counts
// the people asked for; Unknown the customer IDs Clikgate doesn't know (never listed back).
type FlowPeopleResult struct {
	rawObject
	Object   string `json:"object"`
	Accepted int    `json:"accepted"`
	Unknown  int    `json:"unknown"`
	Livemode bool   `json:"livemode"`
}

// UnmarshalJSON reads the result and keeps its JSON as it was sent.
func (m *FlowPeopleResult) UnmarshalJSON(b []byte) error {
	type plain FlowPeopleResult
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the result back as the API sent it.
func (m FlowPeopleResult) MarshalJSON() ([]byte, error) {
	type plain FlowPeopleResult
	return writeModel(m.rawObject, plain(m))
}

// FlowTotals are a flow's totals in the period. Every count is nil when 1 to 9 or withheld.
type FlowTotals struct {
	Entered               *int              `json:"entered"`
	ActiveNow             *int              `json:"active_now"`
	Completed             *int              `json:"completed"`
	ReachedGoal           *int              `json:"reached_goal"`
	LeftEarly             *int              `json:"left_early"`
	Control               *int              `json:"control"`
	Converted             *int              `json:"converted"`
	NewPayingCustomers    *int              `json:"new_paying_customers"`
	ConfirmedRevenueMinor int64             `json:"confirmed_revenue_minor"`
	Currency              string            `json:"currency"`
	ConversionRate        *float64          `json:"conversion_rate"`
	SkippedByLimit        *int              `json:"skipped_by_limit"`
	Hidden                map[string]string `json:"hidden"`
}

// ReasonCount is how many people ended (or didn't enter) for one reason.
type ReasonCount struct {
	Reason string            `json:"reason"`
	Count  *int              `json:"count"`
	Text   string            `json:"text"`
	Hidden map[string]string `json:"hidden"`
}

// TrendPoint is one day of a flow's trend.
type TrendPoint struct {
	Day                   string            `json:"day"`
	Entered               *int              `json:"entered"`
	Converted             *int              `json:"converted"`
	ConfirmedRevenueMinor int64             `json:"confirmed_revenue_minor"`
	Hidden                map[string]string `json:"hidden"`
}

// FlowLift compares the people in the flow with its control group. Verdict is clear_difference, not_clear_yet,
// not_enough_people or fewer_than_10.
type FlowLift struct {
	Available         bool              `json:"available"`
	FlowPeople        *int              `json:"flow_people"`
	ControlPeople     *int              `json:"control_people"`
	FlowRate          *float64          `json:"flow_rate"`
	ControlRate       *float64          `json:"control_rate"`
	ExtraConversions  *float64          `json:"extra_conversions"`
	ExtraRevenueMinor *int64            `json:"extra_revenue_minor"`
	Verdict           string            `json:"verdict"`
	Hidden            map[string]string `json:"hidden"`
}

// FlowResults is a flow's results in a period (in your organisation's time zone).
type FlowResults struct {
	rawObject
	Object             string        `json:"object"`
	FlowID             string        `json:"flow_id"`
	VersionID          string        `json:"version_id"`
	DateFrom           string        `json:"date_from"`
	DateTo             string        `json:"date_to"`
	Timezone           string        `json:"timezone"`
	Totals             FlowTotals    `json:"totals"`
	EndedByReason      []ReasonCount `json:"ended_by_reason"`
	NotEnteredByReason []ReasonCount `json:"not_entered_by_reason"`
	Trend              []TrendPoint  `json:"trend"`
	Lift               FlowLift      `json:"lift"`
	CreditNote         string        `json:"credit_note"`
	Livemode           bool          `json:"livemode"`
}

// UnmarshalJSON reads the results and keeps their JSON as it was sent.
func (m *FlowResults) UnmarshalJSON(b []byte) error {
	type plain FlowResults
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the results back as the API sent them.
func (m FlowResults) MarshalJSON() ([]byte, error) {
	type plain FlowResults
	return writeModel(m.rawObject, plain(m))
}

// StepOutcomeCount is how many people left a step one way.
type StepOutcomeCount struct {
	Outcome string            `json:"outcome"`
	Reason  string            `json:"reason"`
	Count   *int              `json:"count"`
	Text    string            `json:"text"`
	Hidden  map[string]string `json:"hidden"`
}

// StepPerformance is one step on the flow map.
type StepPerformance struct {
	StepID              string             `json:"step_id"`
	StepType            string             `json:"step_type"`
	Name                string             `json:"name"`
	Reached             *int               `json:"reached"`
	MovedOn             *int               `json:"moved_on"`
	Left                *int               `json:"left"`
	Converted           *int               `json:"converted"`
	WaitingNow          *int               `json:"waiting_now"`
	Late                *int               `json:"late"`
	Outcomes            []StepOutcomeCount `json:"outcomes"`
	MedianMinutesToNext *float64           `json:"median_minutes_to_next"`
	Shown               *int               `json:"shown"`
	Tapped              *int               `json:"tapped"`
	InPresentVersion    bool               `json:"in_present_version"`
	Hidden              map[string]string  `json:"hidden"`
}

// ArrowPerformance is how many people went along one arrow of the flow map.
type ArrowPerformance struct {
	FromStepID string            `json:"from_step_id"`
	Path       string            `json:"path"`
	ToStepID   string            `json:"to_step_id"`
	People     *int              `json:"people"`
	Text       string            `json:"text"`
	Hidden     map[string]string `json:"hidden"`
}

// FlowPerformance is the flow map: its steps and arrows with how many people went where.
type FlowPerformance struct {
	rawObject
	Object            string             `json:"object"`
	FlowID            string             `json:"flow_id"`
	VersionID         string             `json:"version_id"`
	DateFrom          string             `json:"date_from"`
	DateTo            string             `json:"date_to"`
	Steps             []StepPerformance  `json:"steps"`
	Arrows            []ArrowPerformance `json:"arrows"`
	BiggestDropStepID string             `json:"biggest_drop_step_id"`
	Livemode          bool               `json:"livemode"`
}

// UnmarshalJSON reads the flow map and keeps its JSON as it was sent.
func (m *FlowPerformance) UnmarshalJSON(b []byte) error {
	type plain FlowPerformance
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the flow map back as the API sent it.
func (m FlowPerformance) MarshalJSON() ([]byte, error) {
	type plain FlowPerformance
	return writeModel(m.rawObject, plain(m))
}

// AbPathResult is one path of an A/B test step.
type AbPathResult struct {
	Key                   string   `json:"key"`
	Name                  string   `json:"name"`
	Control               bool     `json:"control"`
	Percent               int      `json:"percent"`
	People                *int     `json:"people"`
	PeopleText            string   `json:"people_text"`
	Conversions           *int     `json:"conversions"`
	Rate                  *float64 `json:"rate"`
	ConfirmedRevenueMinor int64    `json:"confirmed_revenue_minor"`
	Currency              string   `json:"currency"`
	DifferenceVsControl   *float64 `json:"difference_vs_control"`
	PValue                *float64 `json:"p_value"`
	// Secondary holds more counts by name (taps, …); a count is nil when hidden.
	Secondary map[string]*int   `json:"secondary"`
	Hidden    map[string]string `json:"hidden"`
}

// AbTestResult is one A/B test step of a flow. Kind is split or variants; Verdict is clear_difference,
// not_clear_yet, not_enough_people or fewer_than_10.
type AbTestResult struct {
	StepID      string         `json:"step_id"`
	Kind        string         `json:"kind"`
	Measure     string         `json:"measure"`
	WindowDays  int            `json:"window_days"`
	MinPeople   int            `json:"min_people"`
	MinDays     int            `json:"min_days"`
	DaysRunning int            `json:"days_running"`
	Verdict     string         `json:"verdict"`
	LeaderKey   string         `json:"leader_key"`
	AutoWinner  bool           `json:"auto_winner"`
	WinnerKey   string         `json:"winner_key"`
	Paths       []AbPathResult `json:"paths"`
}

// FlowAbTests is the results of a flow's A/B test steps.
type FlowAbTests struct {
	rawObject
	Object   string         `json:"object"`
	FlowID   string         `json:"flow_id"`
	DateFrom string         `json:"date_from"`
	DateTo   string         `json:"date_to"`
	Tests    []AbTestResult `json:"tests"`
	Livemode bool           `json:"livemode"`
}

// UnmarshalJSON reads the results and keeps their JSON as it was sent.
func (m *FlowAbTests) UnmarshalJSON(b []byte) error {
	type plain FlowAbTests
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the results back as the API sent them.
func (m FlowAbTests) MarshalJSON() ([]byte, error) {
	type plain FlowAbTests
	return writeModel(m.rawObject, plain(m))
}

// AbCategoryPath is one path's numbers in one category value.
type AbCategoryPath struct {
	Key                   string            `json:"key"`
	People                *int              `json:"people"`
	PeopleText            string            `json:"people_text"`
	Conversions           *int              `json:"conversions"`
	Rate                  *float64          `json:"rate"`
	ConfirmedRevenueMinor int64             `json:"confirmed_revenue_minor"`
	Currency              string            `json:"currency"`
	Hidden                map[string]string `json:"hidden"`
}

// AbCategoryRow is one category value (a country, a platform, …) of an A/B test breakdown.
type AbCategoryRow struct {
	Value   string           `json:"value"`
	Label   string           `json:"label"`
	Verdict string           `json:"verdict"`
	Paths   []AbCategoryPath `json:"paths"`
}

// AbTestBreakdown splits an A/B test step's paths by a category. It is for looking, not deciding.
type AbTestBreakdown struct {
	rawObject
	Object   string          `json:"object"`
	FlowID   string          `json:"flow_id"`
	StepID   string          `json:"step_id"`
	Category string          `json:"category"`
	Rows     []AbCategoryRow `json:"rows"`
	Note     string          `json:"note"`
	Livemode bool            `json:"livemode"`
}

// UnmarshalJSON reads the breakdown and keeps its JSON as it was sent.
func (m *AbTestBreakdown) UnmarshalJSON(b []byte) error {
	type plain AbTestBreakdown
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the breakdown back as the API sent it.
func (m AbTestBreakdown) MarshalJSON() ([]byte, error) {
	type plain AbTestBreakdown
	return writeModel(m.rawObject, plain(m))
}

// BreakdownRow is one category value of a flow breakdown.
type BreakdownRow struct {
	Value                 string            `json:"value"`
	Label                 string            `json:"label"`
	Entered               *int              `json:"entered"`
	Converted             *int              `json:"converted"`
	Rate                  *float64          `json:"rate"`
	ConfirmedRevenueMinor int64             `json:"confirmed_revenue_minor"`
	Currency              string            `json:"currency"`
	Hidden                map[string]string `json:"hidden"`
}

// FlowBreakdown splits a flow's results by a category.
type FlowBreakdown struct {
	rawObject
	Object   string         `json:"object"`
	FlowID   string         `json:"flow_id"`
	Category string         `json:"category"`
	DateFrom string         `json:"date_from"`
	DateTo   string         `json:"date_to"`
	Rows     []BreakdownRow `json:"rows"`
	Livemode bool           `json:"livemode"`
}

// UnmarshalJSON reads the breakdown and keeps its JSON as it was sent.
func (m *FlowBreakdown) UnmarshalJSON(b []byte) error {
	type plain FlowBreakdown
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the breakdown back as the API sent it.
func (m FlowBreakdown) MarshalJSON() ([]byte, error) {
	type plain FlowBreakdown
	return writeModel(m.rawObject, plain(m))
}

// WebsiteMessage is a bar, pop-up, corner or inline message the web script shows on your website. Its ID is in
// the same family as in-app messages (iam_…). Content, Trigger, Audience, Schedule, Limits and Experiment are
// maps, sent and returned as given.
type WebsiteMessage struct {
	rawObject
	Object  string `json:"object"`
	ID      string `json:"id"`
	Name    string `json:"name"`
	Channel string `json:"channel"`
	// Status is draft, waiting_for_approval, scheduled, live, paused, ended or archived.
	Status string `json:"status"`
	// Format is top_bar, bottom_bar, popup, corner, inline or inline_carousel.
	Format                string           `json:"format"`
	PlaceKey              string           `json:"place_key"`
	Content               map[string]any   `json:"content"`
	Translations          map[string]any   `json:"translations"`
	DefaultLanguage       string           `json:"default_language"`
	PlaceholderFallbacks  map[string]any   `json:"placeholder_fallbacks"`
	Trigger               map[string]any   `json:"trigger"`
	Audience              map[string]any   `json:"audience"`
	Schedule              map[string]any   `json:"schedule"`
	Limits                map[string]any   `json:"limits"`
	Experiment            map[string]any   `json:"experiment"`
	ShowOnCheckout        bool             `json:"show_on_checkout"`
	Domains               []string         `json:"domains"`
	PersonAimed           bool             `json:"person_aimed"`
	UsedInFlows           []map[string]any `json:"used_in_flows"`
	PoweredByMark         bool             `json:"powered_by_mark"`
	NeedsBlocks           []string         `json:"needs_blocks"`
	Signing               map[string]any   `json:"signing"`
	TemplateID            string           `json:"template_id"`
	Version               int              `json:"version"`
	HasUnpublishedChanges bool             `json:"has_unpublished_changes"`
	SubmittedBy           string           `json:"submitted_by"`
	SubmittedAt           string           `json:"submitted_at"`
	ApprovedBy            string           `json:"approved_by"`
	ApprovedAt            string           `json:"approved_at"`
	RejectionReason       string           `json:"rejection_reason"`
	PublishedAt           string           `json:"published_at"`
	PausedAt              string           `json:"paused_at"`
	EndedAt               string           `json:"ended_at"`
	ArchivedAt            string           `json:"archived_at"`
	CreatedBy             string           `json:"created_by"`
	CreatedAt             string           `json:"created_at"`
	UpdatedAt             string           `json:"updated_at"`
	Livemode              bool             `json:"livemode"`
}

// UnmarshalJSON reads the message and keeps its JSON as it was sent.
func (m *WebsiteMessage) UnmarshalJSON(b []byte) error {
	type plain WebsiteMessage
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the message back as the API sent it.
func (m WebsiteMessage) MarshalJSON() ([]byte, error) {
	type plain WebsiteMessage
	return writeModel(m.rawObject, plain(m))
}

// WebsiteMessagePage is one page of website messages.
type WebsiteMessagePage struct {
	rawObject
	Object       string            `json:"object"`
	Data         []*WebsiteMessage `json:"data"`
	HasMore      bool              `json:"has_more"`
	NextCursor   string            `json:"next_cursor"`
	LiveMessages int               `json:"live_messages"`
	// LiveMessageLimit is nil when there is no limit.
	LiveMessageLimit *int `json:"live_message_limit"`
}

// UnmarshalJSON reads the page and keeps its JSON as it was sent.
func (m *WebsiteMessagePage) UnmarshalJSON(b []byte) error {
	type plain WebsiteMessagePage
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the page back as the API sent it.
func (m WebsiteMessagePage) MarshalJSON() ([]byte, error) {
	type plain WebsiteMessagePage
	return writeModel(m.rawObject, plain(m))
}

// WebsiteMessageVersionList is a website message's published versions (not paged).
type WebsiteMessageVersionList struct {
	rawObject
	Object string                   `json:"object"`
	Data   []*WebsiteMessageVersion `json:"data"`
}

// UnmarshalJSON reads the list and keeps its JSON as it was sent.
func (m *WebsiteMessageVersionList) UnmarshalJSON(b []byte) error {
	type plain WebsiteMessageVersionList
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the list back as the API sent it.
func (m WebsiteMessageVersionList) MarshalJSON() ([]byte, error) {
	type plain WebsiteMessageVersionList
	return writeModel(m.rawObject, plain(m))
}

// WebsiteMessageVersion is one published version of a website message: what was live, and who published and
// approved it.
type WebsiteMessageVersion struct {
	rawObject
	Object string `json:"object"`
	// ID is the version (iav_…).
	ID        string `json:"id"`
	MessageID string `json:"message_id"`
	Version   int    `json:"version"`
	// Snapshot is the message as it was published (format, layout, trigger, …), as given.
	Snapshot    map[string]any `json:"snapshot"`
	PublishedBy string         `json:"published_by"`
	// ApprovedBy is empty when nobody approved this version.
	ApprovedBy string `json:"approved_by"`
	CreatedAt  string `json:"created_at"`
	Livemode   bool   `json:"livemode"`
}

// UnmarshalJSON reads the version and keeps its JSON as it was sent.
func (m *WebsiteMessageVersion) UnmarshalJSON(b []byte) error {
	type plain WebsiteMessageVersion
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the version back as the API sent it.
func (m WebsiteMessageVersion) MarshalJSON() ([]byte, error) {
	type plain WebsiteMessageVersion
	return writeModel(m.rawObject, plain(m))
}

// WebsiteMessageChecks is what stands between a website message and publishing it. Publishing is blocked while any
// problem with the severity "error" is left.
type WebsiteMessageChecks struct {
	rawObject
	Object           string                   `json:"object"`
	Ready            bool                     `json:"ready"`
	ApprovalRequired bool                     `json:"approval_required"`
	Problems         []*WebsiteMessageProblem `json:"problems"`
	LanguageSummary  string                   `json:"language_summary"`
	Livemode         bool                     `json:"livemode"`
}

// UnmarshalJSON reads the checks and keeps their JSON as it was sent.
func (m *WebsiteMessageChecks) UnmarshalJSON(b []byte) error {
	type plain WebsiteMessageChecks
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the checks back as the API sent them.
func (m WebsiteMessageChecks) MarshalJSON() ([]byte, error) {
	type plain WebsiteMessageChecks
	return writeModel(m.rawObject, plain(m))
}

// WebsiteMessageProblem is one problem found by WebsiteMessages.Checks.
type WebsiteMessageProblem struct {
	rawObject
	// Path is where in the message the problem is (a block, a language, a setting).
	Path    string `json:"path"`
	Code    string `json:"code"`
	Message string `json:"message"`
	// Severity is "error" (blocks publishing) or "warning".
	Severity string `json:"severity"`
}

// UnmarshalJSON reads the problem and keeps its JSON as it was sent.
func (m *WebsiteMessageProblem) UnmarshalJSON(b []byte) error {
	type plain WebsiteMessageProblem
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the problem back as the API sent it.
func (m WebsiteMessageProblem) MarshalJSON() ([]byte, error) {
	type plain WebsiteMessageProblem
	return writeModel(m.rawObject, plain(m))
}

// WebsiteResultTotals are a website message's totals in the period. Counts of people are nil when 1 to 9.
type WebsiteResultTotals struct {
	Views                 int      `json:"views"`
	People                *int     `json:"people"`
	Closes                int      `json:"closes"`
	Clicks                int      `json:"clicks"`
	ClickRate             *float64 `json:"click_rate"`
	Answers               *int     `json:"answers"`
	AnonymousAnswers      *int     `json:"anonymous_answers"`
	Reveals               int      `json:"reveals"`
	Goals                 int      `json:"goals"`
	NewPayingCustomers    *int     `json:"new_paying_customers"`
	ConfirmedRevenueMinor int64    `json:"confirmed_revenue_minor"`
	Currency              string   `json:"currency"`
	NotTrackedVisits      int      `json:"not_tracked_visits"`
}

// WebsiteResultRow is one variant (or one page) of a website message's results.
type WebsiteResultRow struct {
	Key                   string   `json:"key"`
	Views                 int      `json:"views"`
	People                *int     `json:"people"`
	Clicks                int      `json:"clicks"`
	ClickRate             *float64 `json:"click_rate"`
	Goals                 int      `json:"goals"`
	NewPayingCustomers    *int     `json:"new_paying_customers"`
	ConfirmedRevenueMinor int64    `json:"confirmed_revenue_minor"`
}

// WebsiteMessageResults is a website message's results in a period. Verdict is "" when there is no A/B test.
type WebsiteMessageResults struct {
	rawObject
	Object    string              `json:"object"`
	MessageID string              `json:"message_id"`
	DateFrom  string              `json:"date_from"`
	DateTo    string              `json:"date_to"`
	Totals    WebsiteResultTotals `json:"totals"`
	Variants  []WebsiteResultRow  `json:"variants"`
	Pages     []WebsiteResultRow  `json:"pages"`
	Verdict   string              `json:"verdict"`
	Livemode  bool                `json:"livemode"`
}

// UnmarshalJSON reads the results and keeps their JSON as it was sent.
func (m *WebsiteMessageResults) UnmarshalJSON(b []byte) error {
	type plain WebsiteMessageResults
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the results back as the API sent them.
func (m WebsiteMessageResults) MarshalJSON() ([]byte, error) {
	type plain WebsiteMessageResults
	return writeModel(m.rawObject, plain(m))
}

// WebsiteBreakdownPath is one variant's numbers in one category value.
type WebsiteBreakdownPath struct {
	Key                   string   `json:"key"`
	People                *int     `json:"people"`
	PeopleText            string   `json:"people_text"`
	Conversions           *int     `json:"conversions"`
	Rate                  *float64 `json:"rate"`
	ConfirmedRevenueMinor int64    `json:"confirmed_revenue_minor"`
}

// WebsiteBreakdownRow is one category value of a website message's A/B breakdown.
type WebsiteBreakdownRow struct {
	Value   string                 `json:"value"`
	Label   string                 `json:"label"`
	Verdict string                 `json:"verdict"`
	Paths   []WebsiteBreakdownPath `json:"paths"`
}

// WebsiteMessageAbBreakdown splits a website message's variants by a category. It is for looking, not deciding.
type WebsiteMessageAbBreakdown struct {
	rawObject
	Object    string                `json:"object"`
	MessageID string                `json:"message_id"`
	Category  string                `json:"category"`
	Currency  string                `json:"currency"`
	Rows      []WebsiteBreakdownRow `json:"rows"`
	Note      string                `json:"note"`
	Livemode  bool                  `json:"livemode"`
}

// UnmarshalJSON reads the breakdown and keeps its JSON as it was sent.
func (m *WebsiteMessageAbBreakdown) UnmarshalJSON(b []byte) error {
	type plain WebsiteMessageAbBreakdown
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the breakdown back as the API sent it.
func (m WebsiteMessageAbBreakdown) MarshalJSON() ([]byte, error) {
	type plain WebsiteMessageAbBreakdown
	return writeModel(m.rawObject, plain(m))
}

// DiscountCodeList is a list of discount codes a flow step gives out, each once.
type DiscountCodeList struct {
	rawObject
	Object string `json:"object"`
	// ID is dcl_….
	ID            string `json:"id"`
	Name          string `json:"name"`
	Total         int    `json:"total"`
	Available     int    `json:"available"`
	Assigned      int    `json:"assigned"`
	LowCodesAlert int    `json:"low_codes_alert"`
	// Status is active, low or empty.
	Status    string `json:"status"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
	Livemode  bool   `json:"livemode"`
}

// UnmarshalJSON reads the list and keeps its JSON as it was sent.
func (m *DiscountCodeList) UnmarshalJSON(b []byte) error {
	type plain DiscountCodeList
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the list back as the API sent it.
func (m DiscountCodeList) MarshalJSON() ([]byte, error) {
	type plain DiscountCodeList
	return writeModel(m.rawObject, plain(m))
}

// DiscountCodeListList is every discount code list (not paged).
type DiscountCodeListList struct {
	rawObject
	Object string              `json:"object"`
	Data   []*DiscountCodeList `json:"data"`
}

// UnmarshalJSON reads the lists and keeps their JSON as it was sent.
func (m *DiscountCodeListList) UnmarshalJSON(b []byte) error {
	type plain DiscountCodeListList
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the lists back as the API sent them.
func (m DiscountCodeListList) MarshalJSON() ([]byte, error) {
	type plain DiscountCodeListList
	return writeModel(m.rawObject, plain(m))
}

// DiscountCodeUpload is the answer to DiscountCodeLists.AddCodes. Duplicates are skipped and counted; refused
// codes are counted by reason (looks_personal: an email address or a phone number) and given by row number
// (from 1), never by code.
type DiscountCodeUpload struct {
	rawObject
	Object          string            `json:"object"`
	Added           int               `json:"added"`
	Duplicates      int               `json:"duplicates"`
	Refused         int               `json:"refused"`
	RefusedByReason map[string]int    `json:"refused_by_reason"`
	RefusedRows     map[string][]int  `json:"refused_rows"`
	List            *DiscountCodeList `json:"list"`
	Livemode        bool              `json:"livemode"`
}

// UnmarshalJSON reads the upload and keeps its JSON as it was sent.
func (m *DiscountCodeUpload) UnmarshalJSON(b []byte) error {
	type plain DiscountCodeUpload
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the upload back as the API sent it.
func (m DiscountCodeUpload) MarshalJSON() ([]byte, error) {
	type plain DiscountCodeUpload
	return writeModel(m.rawObject, plain(m))
}

// CustomerImport is an import of your existing customers and their past payments. It runs in the background;
// CustomerImports.Get gives its progress.
type CustomerImport struct {
	rawObject
	Object string `json:"object"`
	// ID is cim_….
	ID string `json:"id"`
	// Source is csv, api or wordpress.
	Source string `json:"source"`
	// Status is queued, running, done, failed or refused.
	Status           string           `json:"status"`
	TotalRows        int              `json:"total_rows"`
	ProcessedRows    int              `json:"processed_rows"`
	CustomersAdded   int              `json:"customers_added"`
	CustomersUpdated int              `json:"customers_updated"`
	PaymentsAdded    int              `json:"payments_added"`
	Refused          int              `json:"refused"`
	RefusedByReason  map[string]int   `json:"refused_by_reason"`
	RefusedRows      map[string][]int `json:"refused_rows"`
	// Refusal says why the whole import was refused; RefusalCode is its code.
	Refusal     string `json:"refusal"`
	RefusalCode string `json:"refusal_code"`
	CreatedAt   string `json:"created_at"`
	FinishedAt  string `json:"finished_at"`
	Livemode    bool   `json:"livemode"`
}

// UnmarshalJSON reads the import and keeps its JSON as it was sent.
func (m *CustomerImport) UnmarshalJSON(b []byte) error {
	type plain CustomerImport
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the import back as the API sent it.
func (m CustomerImport) MarshalJSON() ([]byte, error) {
	type plain CustomerImport
	return writeModel(m.rawObject, plain(m))
}

// CustomerImportList is the 20 newest customer imports (not paged).
type CustomerImportList struct {
	rawObject
	Object string            `json:"object"`
	Data   []*CustomerImport `json:"data"`
}

// UnmarshalJSON reads the list and keeps its JSON as it was sent.
func (m *CustomerImportList) UnmarshalJSON(b []byte) error {
	type plain CustomerImportList
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the list back as the API sent it.
func (m CustomerImportList) MarshalJSON() ([]byte, error) {
	type plain CustomerImportList
	return writeModel(m.rawObject, plain(m))
}

// FlowEntry is the object of a flow.entered or flow.exited webhook. CustomerID is "" for people Clikgate doesn't
// know by customer ID, and in private mode. How and Control are set on flow.entered; ExitReason and EndedAt on
// flow.exited.
type FlowEntry struct {
	rawObject
	Object    string `json:"object"`
	FlowID    string `json:"flow_id"`
	VersionID string `json:"version_id"`
	// EntryID is fle_….
	EntryID    string `json:"entry_id"`
	CustomerID string `json:"customer_id"`
	EnteredAt  string `json:"entered_at"`
	// How is trigger, manual, api or csv.
	How        string `json:"how"`
	Control    *bool  `json:"control"`
	ExitReason string `json:"exit_reason"`
	EndedAt    string `json:"ended_at"`
	Livemode   bool   `json:"livemode"`
}

// UnmarshalJSON reads the entry and keeps its JSON as it was sent.
func (m *FlowEntry) UnmarshalJSON(b []byte) error {
	type plain FlowEntry
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the entry back as the API sent it.
func (m FlowEntry) MarshalJSON() ([]byte, error) {
	type plain FlowEntry
	return writeModel(m.rawObject, plain(m))
}

// FlowConversion is the object of a flow.converted webhook: a conversion credited to the flow.
type FlowConversion struct {
	rawObject
	Object       string `json:"object"`
	FlowID       string `json:"flow_id"`
	EntryID      string `json:"entry_id"`
	ConversionID string `json:"conversion_id"`
	Measure      string `json:"measure"`
	AmountMinor  int64  `json:"amount_minor"`
	Currency     string `json:"currency"`
	ConvertedAt  string `json:"converted_at"`
	CustomerID   string `json:"customer_id"`
	Livemode     bool   `json:"livemode"`
}

// UnmarshalJSON reads the conversion and keeps its JSON as it was sent.
func (m *FlowConversion) UnmarshalJSON(b []byte) error {
	type plain FlowConversion
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the conversion back as the API sent it.
func (m FlowConversion) MarshalJSON() ([]byte, error) {
	type plain FlowConversion
	return writeModel(m.rawObject, plain(m))
}

// FlowStepFailure is the object of a flow.step_failed webhook: a step that failed after its tries.
type FlowStepFailure struct {
	rawObject
	Object     string `json:"object"`
	FlowID     string `json:"flow_id"`
	VersionID  string `json:"version_id"`
	EntryID    string `json:"entry_id"`
	StepID     string `json:"step_id"`
	StepType   string `json:"step_type"`
	Reason     string `json:"reason"`
	Attempts   int    `json:"attempts"`
	CustomerID string `json:"customer_id"`
	Livemode   bool   `json:"livemode"`
}

// UnmarshalJSON reads the failure and keeps its JSON as it was sent.
func (m *FlowStepFailure) UnmarshalJSON(b []byte) error {
	type plain FlowStepFailure
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the failure back as the API sent it.
func (m FlowStepFailure) MarshalJSON() ([]byte, error) {
	type plain FlowStepFailure
	return writeModel(m.rawObject, plain(m))
}

// SendRequestFailure is the object of a send_request.failed webhook: a message for your own server that wasn't sent, and
// won't be tried again. Never log CustomerID.
type SendRequestFailure struct {
	rawObject
	Object string `json:"object"`
	// ID is the message's ID (srq_…), the one your send function got.
	ID string `json:"id"`
	// Channel is email, sms or push.
	Channel string `json:"channel"`
	Status  string `json:"status"`
	// Code says why: provider_rejected, missing_variable, no_contact, …
	Code     string `json:"code"`
	FlowID   string `json:"flow_id"`
	StepID   string `json:"step_id"`
	FailedAt string `json:"failed_at"`
	// CustomerID is empty for a person without one, and in private mode.
	CustomerID string `json:"customer_id"`
	Livemode   bool   `json:"livemode"`
}

// UnmarshalJSON reads the failure and keeps its JSON as it was sent.
func (m *SendRequestFailure) UnmarshalJSON(b []byte) error {
	type plain SendRequestFailure
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the failure back as the API sent it.
func (m SendRequestFailure) MarshalJSON() ([]byte, error) {
	type plain SendRequestFailure
	return writeModel(m.rawObject, plain(m))
}

// FlowAction is the object of a flow.action webhook: what a flow's "Tell your server" step sends. Details and
// CustomerID are never logged by this SDK.
type FlowAction struct {
	rawObject
	Object string `json:"object"`
	// EventName is the name the step gives the request (empty when it gives none).
	EventName string `json:"event_name"`
	FlowID    string `json:"flow_id"`
	StepID    string `json:"step_id"`
	EntryID   string `json:"entry_id"`
	// Details are the values the step sends, as given.
	Details      map[string]any `json:"details"`
	InQuietHours bool           `json:"in_quiet_hours"`
	// Test is true when the action was sent from a test-mode flow.
	Test bool `json:"test"`
	// CustomerID is empty when the person isn't an identified customer, and in private mode.
	CustomerID string `json:"customer_id"`
	Livemode   bool   `json:"livemode"`
}

// UnmarshalJSON reads the action and keeps its JSON as it was sent.
func (m *FlowAction) UnmarshalJSON(b []byte) error {
	type plain FlowAction
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the action back as the API sent it, with event_name and customer_id as null when the API left
// them out.
func (m FlowAction) MarshalJSON() ([]byte, error) {
	type plain FlowAction
	b, err := writeModel(m.rawObject, plain(m))
	if err != nil || m.raw == nil {
		return b, err
	}
	return withNullKeys(b, "event_name", "customer_id")
}

// withNullKeys gives the JSON object b with each of keys set to null where it is missing; b itself when none is.
func withNullKeys(b []byte, keys ...string) ([]byte, error) {
	v, err := decodeAny(b)
	obj, ok := v.(map[string]any)
	if err != nil || !ok {
		return b, nil
	}
	added := false
	for _, k := range keys {
		if _, has := obj[k]; !has {
			obj[k] = nil
			added = true
		}
	}
	if !added {
		return b, nil
	}
	return encodeJSON(obj)
}
