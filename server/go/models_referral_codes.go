package clikgate

// The custom referral code models (SPEC 43.2). Each keeps the JSON the API sent (RawJSON); json.Marshal gives it
// back as sent, unknown fields included. Revenue stays in minor units as on the wire.

// ReferralCode is a referral code: a custom one made by hand (Origin "custom") or a programme code made for a
// referrer (Origin "program", read-only here: change it through the referrer).
type ReferralCode struct {
	rawObject
	// Object is "referral_code".
	Object string `json:"object"`
	// ID is cod_….
	ID string `json:"id"`
	// Code is the code in upper case.
	Code string `json:"code"`
	// Origin is custom or program.
	Origin string `json:"origin"`
	// Status is active or disabled.
	Status    string                `json:"status"`
	ProgramID string                `json:"program_id"`
	Owner     ReferralCodeOwnerInfo `json:"owner"`
	Label     string                `json:"label"`
	// ValidFrom and ValidUntil are RFC 3339 text, or "" when not set.
	ValidFrom  string `json:"valid_from"`
	ValidUntil string `json:"valid_until"`
	// MaxUses is the use limit, or nil for none.
	MaxUses *int64 `json:"max_uses"`
	// Platforms are ios, android and web (empty: every platform).
	Platforms []string `json:"platforms"`
	// Countries are ISO 3166-1 alpha-2 codes (empty: every country).
	Countries   []string `json:"countries"`
	Uses        int64    `json:"uses"`
	FirstUsedAt string   `json:"first_used_at"`
	// Locked is true after the first use: Code and ProgramID can't change any more.
	Locked bool   `json:"locked"`
	LinkID string `json:"link_id"`
	// URL is the code's short link.
	URL string `json:"url"`
	// CodeURL is the programme's code URL for this code, or "".
	CodeURL string `json:"code_url"`
	QRPath  string `json:"qr_path"`
	// CreatedBy is who made the code; nil for programme codes.
	CreatedBy *ReferralCodeCreator `json:"created_by"`
	CreatedAt string               `json:"created_at"`
	UpdatedAt string               `json:"updated_at"`
	// Stats are the code's results, or nil when the API didn't send them.
	Stats    *ReferralCodeStats `json:"stats"`
	Livemode bool               `json:"livemode"`
}

// ReferralCodeOwnerInfo is who a referral code belongs to.
type ReferralCodeOwnerInfo struct {
	// Type is person, partner or campaign.
	Type        string `json:"type"`
	ReferrerID  string `json:"referrer_id"`
	PartnerID   string `json:"partner_id"`
	DisplayName string `json:"display_name"`
}

// ReferralCodeCreator is who made a custom referral code.
type ReferralCodeCreator struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

// ReferralCodeStats are a referral code's results (confirmed payments only).
type ReferralCodeStats struct {
	Uses               int64 `json:"uses"`
	SignUps            int64 `json:"sign_ups"`
	Goals              int64 `json:"goals"`
	NewPayingCustomers int64 `json:"new_paying_customers"`
	// ConfirmedRevenue is one amount per currency, in minor units.
	ConfirmedRevenue []ReferralCodeRevenue `json:"confirmed_revenue"`
}

// ReferralCodeRevenue is confirmed revenue in one currency, in minor units.
type ReferralCodeRevenue struct {
	Currency    string `json:"currency"`
	AmountMinor int64  `json:"amount_minor"`
}

// UnmarshalJSON reads a referral code and keeps its JSON as it was sent.
func (m *ReferralCode) UnmarshalJSON(b []byte) error {
	type plain ReferralCode
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the referral code back as the API sent it.
func (m ReferralCode) MarshalJSON() ([]byte, error) {
	type plain ReferralCode
	return writeModel(m.rawObject, plain(m))
}

// ReferralCodePage is one page of referral codes (ReferralCodes.ListPage).
type ReferralCodePage = ListPage[*ReferralCode]

// ReferralCodeCheck says whether a code is free to use (ReferralCodes.Check).
type ReferralCodeCheck struct {
	rawObject
	// Object is "referral_code_check".
	Object string `json:"object"`
	// Code is the code as the API would keep it (upper case).
	Code      string `json:"code"`
	Available bool   `json:"available"`
	// Reason is taken, invalid, or "" when the code is available.
	Reason  string `json:"reason"`
	Message string `json:"message"`
	// Suggestions are 3 free codes when this one isn't available.
	Suggestions []string `json:"suggestions"`
	Livemode    bool     `json:"livemode"`
}

// UnmarshalJSON reads the check and keeps its JSON as it was sent.
func (m *ReferralCodeCheck) UnmarshalJSON(b []byte) error {
	type plain ReferralCodeCheck
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the check back as the API sent it.
func (m ReferralCodeCheck) MarshalJSON() ([]byte, error) {
	type plain ReferralCodeCheck
	return writeModel(m.rawObject, plain(m))
}

// ReferralCodeSuggestion is one free 8-character code (ReferralCodes.Suggest).
type ReferralCodeSuggestion struct {
	rawObject
	// Object is "referral_code_suggestion".
	Object   string `json:"object"`
	Code     string `json:"code"`
	Livemode bool   `json:"livemode"`
}

// UnmarshalJSON reads the suggestion and keeps its JSON as it was sent.
func (m *ReferralCodeSuggestion) UnmarshalJSON(b []byte) error {
	type plain ReferralCodeSuggestion
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the suggestion back as the API sent it.
func (m ReferralCodeSuggestion) MarshalJSON() ([]byte, error) {
	type plain ReferralCodeSuggestion
	return writeModel(m.rawObject, plain(m))
}
