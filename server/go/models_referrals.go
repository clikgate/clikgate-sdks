package clikgate

import "encoding/json"

// The referral models (SPEC 28.2). Each keeps the JSON the API sent (RawJSON); json.Marshal gives it back, plus
// the fields the SDK adds: "created" on a get-or-create referrer, and "amount" on each reward side.
//
// Typed names: the wire field customer_user_id is your customer ID (CustomerID); a referral's reward_snapshot is
// Reward, and its link.id is LinkID.

// Referrer is one of your customers who refers others: their code, link and counts.
type Referrer struct {
	rawObject
	Object    string `json:"object"`
	ID        string `json:"id"`
	ProgramID string `json:"program_id"`
	// CustomerID is your customer ID (the wire field customer_user_id).
	CustomerID   string `json:"customer_user_id"`
	DisplayName  string `json:"display_name"`
	Code         string `json:"code"`
	ExternalCode string `json:"external_code"`
	LinkID       string `json:"link_id"`
	// URL is the code URL, else the short link.
	URL           string        `json:"url"`
	ShortURL      string        `json:"short_url"`
	Status        string        `json:"status"`
	BlockedReason string        `json:"blocked_reason"`
	BlockedAt     string        `json:"blocked_at"`
	Stats         ReferrerStats `json:"stats"`
	// Attributes is your own free-form data about the referrer.
	Attributes        map[string]any `json:"attributes"`
	LeaderboardOptOut bool           `json:"leaderboard_opt_out"`
	// QualityScore is the referrer's quality score, or "" when none (a number kept as text, never a float).
	QualityScore   json.Number `json:"quality_score"`
	QualityBand    string      `json:"quality_band"`
	LastActivityAt string      `json:"last_activity_at"`
	CreatedAt      string      `json:"created_at"`
	UpdatedAt      string      `json:"updated_at"`
	Livemode       bool        `json:"livemode"`
	// Created is set on the result of GetOrCreateReferrer: true when the referrer was just made (201), false
	// when it already existed (200). nil on other results.
	Created *bool `json:"-"`
}

// ReferrerStats are a referrer's counts.
type ReferrerStats struct {
	Clicks       int64 `json:"clicks"`
	Installs     int64 `json:"installs"`
	Signups      int64 `json:"signups"`
	InProgress   int64 `json:"in_progress"`
	Qualified    int64 `json:"qualified"`
	Disqualified int64 `json:"disqualified"`
	Rejected     int64 `json:"rejected"`
	// RefereeUninstallRate7d is the share of referred people who uninstalled within 7 days, from 0 to 1, as
	// decimal text ("0.25"), or "" until it is first counted.
	RefereeUninstallRate7d json.Number `json:"referee_uninstall_rate_7d"`
}

// UnmarshalJSON reads a referrer and keeps its JSON as it was sent.
func (m *Referrer) UnmarshalJSON(b []byte) error {
	type plain Referrer
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the referrer back as the API sent it, plus "created" on a get-or-create result.
func (m Referrer) MarshalJSON() ([]byte, error) {
	if m.raw == nil {
		type plain Referrer
		b, err := encodeJSON(plain(m))
		if err != nil || m.Created == nil {
			return b, err
		}
		return patchRaw(b, func(out map[string]any) error { out["created"] = *m.Created; return nil })
	}
	if m.Created == nil {
		return m.raw, nil
	}
	return patchRaw(m.raw, func(out map[string]any) error { out["created"] = *m.Created; return nil })
}

// RewardInfo is what a referral programme promises the referrer and the referee, for your own records (Clikgate
// never pays rewards). A side is nil when it isn't set.
type RewardInfo struct {
	Referrer *RewardSide `json:"referrer,omitempty"`
	Referee  *RewardSide `json:"referee,omitempty"`
	Note     string      `json:"note,omitempty"`
}

// RewardSide is one side of a reward. Amount is added by the SDK: AmountMinor in normal units with exactly the
// currency's number of fraction digits (50000 NGN is "500.00"), set when both AmountMinor and Currency are.
type RewardSide struct {
	AmountMinor *int64 `json:"amount_minor,omitempty"`
	Currency    string `json:"currency,omitempty"`
	Description string `json:"description,omitempty"`
	Amount      string `json:"amount,omitempty"`
}

// UnmarshalJSON reads a reward side and works out Amount.
func (s *RewardSide) UnmarshalJSON(b []byte) error {
	type plain RewardSide
	if err := decodeJSON(b, (*plain)(s)); err != nil {
		return err
	}
	if s.AmountMinor != nil && s.Currency != "" {
		s.Amount = MinorToAmount(*s.AmountMinor, s.Currency)
	}
	return nil
}

// Referral is one referred person's progress in a programme. Status is installed, signed_up, in_progress,
// holding, qualified, disqualified, rejected or already_referred (a plain string: new values can appear).
type Referral struct {
	rawObject
	Object         string         `json:"object"`
	ID             string         `json:"id"`
	ProgramID      string         `json:"program_id"`
	ReferrerID     string         `json:"referrer_id"`
	Status         string         `json:"status"`
	Source         string         `json:"source"`
	MatchType      string         `json:"match_type"`
	CurrentStep    int64          `json:"current_step"`
	StepsCompleted []ReferralStep `json:"steps_completed"`
	StepDeadlineAt string         `json:"step_deadline_at"`
	HoldUntil      string         `json:"hold_until"`
	QualifiedAt    string         `json:"qualified_at"`
	DisqualifiedAt string         `json:"disqualified_at"`
	RejectedAt     string         `json:"rejected_at"`
	Reason         string         `json:"reason"`
	ReasonDetail   string         `json:"reason_detail"`
	ReasonMessage  string         `json:"reason_message"`
	FraudFlags     []string       `json:"fraud_flags"`
	// RefereeUninstalledAfterQualification is true when the referred person uninstalled after qualifying.
	RefereeUninstalledAfterQualification bool             `json:"referee_uninstalled_after_qualification"`
	Program                              NamedRef         `json:"program"`
	Referrer                             ReferralReferrer `json:"referrer"`
	Referee                              ReferralReferee  `json:"referee"`
	Link                                 *ObjectRef       `json:"link"`
	// LinkID is the ID of the link the referral came through (the wire link.id), or "".
	LinkID  string `json:"-"`
	ClickID string `json:"click_id"`
	// Reward is the programme's reward when the referral was made (the wire reward_snapshot), or nil.
	Reward  *RewardInfo           `json:"reward_snapshot"`
	History []ReferralStateChange `json:"history"`
	// WinningReferralID and WinningProgramID are set only for status already_referred: the referral and
	// programme that got the credit.
	WinningReferralID string `json:"winning_referral_id"`
	WinningProgramID  string `json:"winning_program_id"`
	CreatedAt         string `json:"created_at"`
	UpdatedAt         string `json:"updated_at"`
	Livemode          bool   `json:"livemode"`
}

// ReferralReferrer is the referrer of a referral.
type ReferralReferrer struct {
	ID string `json:"id"`
	// CustomerID is the referrer's customer ID (customer_user_id).
	CustomerID string `json:"customer_user_id"`
	Code       string `json:"code"`
}

// ReferralReferee is the referred person.
type ReferralReferee struct {
	InstallID      string `json:"install_id"`
	InstallationID string `json:"installation_id"`
	// CustomerID is the referee's customer ID (customer_user_id), "" until they are identified.
	CustomerID string `json:"customer_user_id"`
}

// ReferralStep is one completed qualification step.
type ReferralStep struct {
	Index       int64  `json:"index"`
	Goal        string `json:"goal"`
	Identify    bool   `json:"identify"`
	CompletedAt string `json:"completed_at"`
	SourceID    string `json:"source_id"`
}

// ReferralStateChange is one change of a referral's status.
type ReferralStateChange struct {
	FromStatus string `json:"from_status"`
	ToStatus   string `json:"to_status"`
	Reason     string `json:"reason"`
	Actor      string `json:"actor"`
	CreatedAt  string `json:"created_at"`
}

// UnmarshalJSON reads a referral, keeps its JSON as it was sent, and sets LinkID.
func (m *Referral) UnmarshalJSON(b []byte) error {
	type plain Referral
	if err := readModel(b, (*plain)(m), &m.rawObject); err != nil {
		return err
	}
	if m.Link != nil {
		m.LinkID = m.Link.ID
	}
	return nil
}

// MarshalJSON gives the referral back as the API sent it, with "amount" added to each reward side.
func (m Referral) MarshalJSON() ([]byte, error) {
	if m.raw == nil {
		type plain Referral
		return encodeJSON(plain(m))
	}
	return patchRaw(m.raw, func(out map[string]any) error { addRewardAmounts(out, "reward_snapshot"); return nil })
}

// ReferralAlreadyReferred is the object of a referral.already_referred webhook: a new user who was already
// credited in another programme. It carries IDs only; fetch the referral with Referrals.Get when you need more.
type ReferralAlreadyReferred struct {
	rawObject
	Object            string `json:"object"`
	ID                string `json:"id"`
	ProgramID         string `json:"program_id"`
	ReferrerID        string `json:"referrer_id"`
	Status            string `json:"status"`
	Reason            string `json:"reason"`
	WinningReferralID string `json:"winning_referral_id"`
	WinningProgramID  string `json:"winning_program_id"`
	CreatedAt         string `json:"created_at"`
}

// UnmarshalJSON reads the object and keeps its JSON as it was sent.
func (m *ReferralAlreadyReferred) UnmarshalJSON(b []byte) error {
	type plain ReferralAlreadyReferred
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the object back as the API sent it.
func (m ReferralAlreadyReferred) MarshalJSON() ([]byte, error) {
	type plain ReferralAlreadyReferred
	return writeModel(m.rawObject, plain(m))
}

// ReferralProgram is a referral programme. Status is active, paused or archived. Qualification is nil while no
// rule is chosen (its referrals then never qualify).
type ReferralProgram struct {
	rawObject
	Object                    string         `json:"object"`
	ID                        string         `json:"id"`
	Name                      string         `json:"name"`
	Status                    string         `json:"status"`
	AppIDs                    []string       `json:"app_ids"`
	LinkDomain                string         `json:"link_domain"`
	LinkDomainID              string         `json:"link_domain_id"`
	LinkDefaults              map[string]any `json:"link_defaults"`
	CodeFormat                map[string]any `json:"code_format"`
	CodeURLPatterns           []string       `json:"code_url_patterns"`
	AllowManualCodeEntry      bool           `json:"allow_manual_code_entry"`
	ManualCodeEntryWindowDays int64          `json:"manual_code_entry_window_days"`
	ClientLinkCreation        bool           `json:"client_link_creation"`
	RequireIdentityToken      bool           `json:"require_identity_token"`
	AllowProbabilistic        bool           `json:"allow_probabilistic"`
	AttributionWindowDays     int64          `json:"attribution_window_days"`
	Qualification             map[string]any `json:"qualification"`
	Fraud                     map[string]any `json:"fraud"`
	HasReferrers              bool           `json:"has_referrers"`
	HasDestination            bool           `json:"has_destination"`
	Reward                    *RewardInfo    `json:"reward"`
	IsDefault                 bool           `json:"is_default"`
	DefaultForAppID           string         `json:"default_for_app_id"`
	Locked                    bool           `json:"locked"`
	ArchivedAt                string         `json:"archived_at"`
	CreatedAt                 string         `json:"created_at"`
	UpdatedAt                 string         `json:"updated_at"`
	Livemode                  bool           `json:"livemode"`
}

// UnmarshalJSON reads a programme and keeps its JSON as it was sent.
func (m *ReferralProgram) UnmarshalJSON(b []byte) error {
	type plain ReferralProgram
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the programme back as the API sent it, with "amount" added to each reward side.
func (m ReferralProgram) MarshalJSON() ([]byte, error) {
	if m.raw == nil {
		type plain ReferralProgram
		return encodeJSON(plain(m))
	}
	return patchRaw(m.raw, func(out map[string]any) error { addRewardAmounts(out, "reward"); return nil })
}

// Job is a background job, such as one batch of Referrals.ImportReferrers. Status is pending, running, done or
// failed; Results has one item per row once it is done.
type Job struct {
	rawObject
	Object     string      `json:"object"`
	ID         string      `json:"id"`
	Type       string      `json:"type"`
	Status     string      `json:"status"`
	Total      int64       `json:"total"`
	Succeeded  int64       `json:"succeeded"`
	Failed     int64       `json:"failed"`
	Results    []JobResult `json:"results"`
	CreatedAt  string      `json:"created_at"`
	FinishedAt string      `json:"finished_at"`
	Livemode   bool        `json:"livemode"`
}

// JobResult is one item of a job's results; only the fields that apply to the job are set.
type JobResult struct {
	Index      *int64    `json:"index"`
	OK         *bool     `json:"ok"`
	ReferrerID string    `json:"referrer_id"`
	LinkID     string    `json:"link_id"`
	Created    *bool     `json:"created"`
	URL        string    `json:"url"`
	ExpiresAt  *int64    `json:"expires_at"`
	Rows       *int64    `json:"rows"`
	Files      *int64    `json:"files"`
	RunID      string    `json:"run_id"`
	Table      string    `json:"table"`
	Deleted    *int64    `json:"deleted"`
	Error      *JobError `json:"error"`
}

// JobError is why one item of a job failed.
type JobError struct {
	Type    string `json:"type"`
	Code    string `json:"code"`
	Message string `json:"message"`
	Param   string `json:"param"`
}

// UnmarshalJSON reads a job and keeps its JSON as it was sent.
func (m *Job) UnmarshalJSON(b []byte) error {
	type plain Job
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the job back as the API sent it.
func (m Job) MarshalJSON() ([]byte, error) {
	type plain Job
	return writeModel(m.rawObject, plain(m))
}
