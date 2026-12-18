package clikgate

// ObjectRef points at another object: its ID, and on links and campaigns your own external reference (and a
// link's metadata). Fields the reference doesn't carry are left empty.
type ObjectRef struct {
	ID                string         `json:"id"`
	ExternalReference string         `json:"external_reference,omitempty"`
	Metadata          map[string]any `json:"metadata,omitempty"`
}

// NamedRef points at another object by ID and gives its name (a programme, a goal group, a segment).
type NamedRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// PersonRef points at a person: their ID and the label your team sees ("" when none).
type PersonRef struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// Link is a short link, with every field of the API's link object. Metadata is your own data on the link;
// DeepLinkData is your own data for the app. Fields the API adds later are kept in RawJSON.
//
//	link, err := client.Links.Get(ctx, "lnk_…")
//	if err == nil {
//		fmt.Println(link.ShortURL, link.Status, link.Metadata["seller_id"])
//	}
type Link struct {
	rawObject
	Object   string    `json:"object"`
	ID       string    `json:"id"`
	ShortURL string    `json:"short_url"`
	Domain   string    `json:"domain"`
	URLs     []LinkURL `json:"urls"`
	// DomainBadge is "premium" on ciz.to links, else "".
	DomainBadge   string `json:"domain_badge"`
	DomainGroupID string `json:"domain_group_id"`
	// Slug is the part after the domain (https://ciz.to/<slug>).
	Slug   string `json:"slug"`
	Status string `json:"status"`
	// DestinationURL is where the link sends people. Test links may hold clikgate-test:<page>.
	DestinationURL        string         `json:"destination_url"`
	FallbackURL           string         `json:"fallback_url"`
	ClickIDParam          string         `json:"click_id_param"`
	UTMTemplate           string         `json:"utm_template"`
	AttributionWindowDays int64          `json:"attribution_window_days"`
	ExternalReference     string         `json:"external_reference"`
	CampaignID            string         `json:"campaign_id"`
	EndGoalKey            string         `json:"end_goal_key"`
	Title                 string         `json:"title"`
	OGTitle               string         `json:"og_title"`
	OGDescription         string         `json:"og_description"`
	OGImageURL            string         `json:"og_image_url"`
	Tags                  []string       `json:"tags"`
	Metadata              map[string]any `json:"metadata"`
	ExpiresAt             string         `json:"expires_at"`
	PausedReason          string         `json:"paused_reason"`
	// Kind is standard, referral, whatsapp, … (a plain string: new kinds can appear).
	Kind              string         `json:"kind"`
	AppIDs            []string       `json:"app_ids"`
	DeepLinkPath      string         `json:"deep_link_path"`
	DeepLinkData      map[string]any `json:"deep_link_data"`
	AppBehavior       string         `json:"app_behavior"`
	IOSInterstitial   string         `json:"ios_interstitial"`
	ReferralProgramID string         `json:"referral_program_id"`
	ReferrerID        string         `json:"referrer_id"`
	WhatsAppChannelID string         `json:"whatsapp_channel_id"`
	WhatsAppMessage   string         `json:"whatsapp_message"`
	OfflineCode       string         `json:"offline_code"`
	UnderReview       bool           `json:"under_review"`
	// Locked is true while the link is locked: updates then fail with a LinkLockedError.
	Locked           bool              `json:"locked"`
	LockedBy         string            `json:"locked_by"`
	LockedAt         string            `json:"locked_at"`
	OpenInApp        string            `json:"open_in_app"`
	InAppBrowserPage string            `json:"in_app_browser_page"`
	OpenInAppTarget  map[string]any    `json:"open_in_app_target"`
	MadeFor          string            `json:"made_for"`
	ShareURLs        map[string]string `json:"share_urls"`
	Suggestion       string            `json:"suggestion"`
	MovedFromLinkID  string            `json:"moved_from_link_id"`
	MovedToLinkID    string            `json:"moved_to_link_id"`
	// Warnings are things to fix that don't stop the link working (no_preview, …).
	Warnings  []LinkWarning `json:"warnings"`
	CreatedAt string        `json:"created_at"`
	UpdatedAt string        `json:"updated_at"`
	Livemode  bool          `json:"livemode"`
}

// LinkURL is one of a link's addresses: the primary one, or another domain's.
type LinkURL struct {
	Domain string `json:"domain"`
	URL    string `json:"url"`
	Role   string `json:"role"`
}

// LinkWarning is a warning about a link (no_preview, …).
type LinkWarning struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Param   string `json:"param"`
}

// UnmarshalJSON reads a link and keeps its JSON as it was sent.
func (m *Link) UnmarshalJSON(b []byte) error {
	type plain Link
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the link back as the API sent it.
func (m Link) MarshalJSON() ([]byte, error) {
	type plain Link
	return writeModel(m.rawObject, plain(m))
}

// LinkChangeRequest is a destination change waiting for a second person's approval (two-person approval). Its
// Status is pending, approved, rejected or expired. Approving or rejecting needs a dashboard user.
type LinkChangeRequest struct {
	rawObject
	Object          string `json:"object"`
	ID              string `json:"id"`
	LinkID          string `json:"link_id"`
	Status          string `json:"status"`
	FromURL         string `json:"from_url"`
	ToURL           string `json:"to_url"`
	RequestedBy     string `json:"requested_by"`
	RequestedByType string `json:"requested_by_type"`
	DecidedBy       string `json:"decided_by"`
	DecidedAt       string `json:"decided_at"`
	DecisionNote    string `json:"decision_note"`
	Kind            string `json:"kind"`
	ExpiresAt       string `json:"expires_at"`
	CreatedAt       string `json:"created_at"`
	Livemode        bool   `json:"livemode"`
}

// UnmarshalJSON reads a change request and keeps its JSON as it was sent.
func (m *LinkChangeRequest) UnmarshalJSON(b []byte) error {
	type plain LinkChangeRequest
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the change request back as the API sent it.
func (m LinkChangeRequest) MarshalJSON() ([]byte, error) {
	type plain LinkChangeRequest
	return writeModel(m.rawObject, plain(m))
}

// LinkUpdateResult is the answer of Links.Update. When the change was made, Applied is true, Link is the updated
// link and Warnings its warnings. When two-person approval holds it back, Applied is false and ChangeRequest says
// what waits for approval.
//
//	result, err := client.Links.Update(ctx, "lnk_…", clikgate.Params{"destination_url": "https://example.com/summer"})
//	if err == nil && !result.Applied {
//		fmt.Println("waiting for approval:", result.ChangeRequest.ID)
//	}
type LinkUpdateResult struct {
	Applied       bool               `json:"applied"`
	Link          *Link              `json:"link"`
	ChangeRequest *LinkChangeRequest `json:"change_request"`
	// Warnings is never nil: an empty list when there are none.
	Warnings []LinkWarning `json:"warnings"`
}

// LinkPage is one page of links (Links.ListPage).
type LinkPage = ListPage[*Link]

// QRCode is a link's QR code image: its bytes and their content type (image/png or image/svg+xml).
type QRCode struct {
	ContentType string
	Data        []byte
}

// Click is one click on a link, with where it came from (country, device, browser) and whether it looks like a
// bot.
type Click struct {
	rawObject
	Object          string     `json:"object"`
	ID              string     `json:"id"`
	Pending         bool       `json:"pending"`
	OccurredAt      string     `json:"occurred_at"`
	Link            *ObjectRef `json:"link"`
	Campaign        *ObjectRef `json:"campaign"`
	DomainID        string     `json:"domain_id"`
	RuleID          string     `json:"rule_id"`
	DestinationHost string     `json:"destination_host"`
	Country         string     `json:"country"`
	Region          string     `json:"region"`
	City            string     `json:"city"`
	DeviceType      string     `json:"device_type"`
	OS              string     `json:"os"`
	OSVersion       string     `json:"os_version"`
	Browser         string     `json:"browser"`
	BrowserVersion  string     `json:"browser_version"`
	ReferrerHost    string     `json:"referrer_host"`
	IsSuspectedBot  bool       `json:"is_suspected_bot"`
	BotReason       string     `json:"bot_reason"`
	IsQR            bool       `json:"is_qr"`
	IsPaidAd        bool       `json:"is_paid_ad"`
	ClickedOn       string     `json:"clicked_on"`
	SharedAs        string     `json:"shared_as"`
	AISource        string     `json:"ai_source"`
	AppBannerID     string     `json:"app_banner_id"`
	RecordedLate    bool       `json:"recorded_late"`
	Person          *PersonRef `json:"person"`
	Livemode        bool       `json:"livemode"`
}

// UnmarshalJSON reads a click and keeps its JSON as it was sent.
func (m *Click) UnmarshalJSON(b []byte) error {
	type plain Click
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the click back as the API sent it.
func (m Click) MarshalJSON() ([]byte, error) {
	type plain Click
	return writeModel(m.rawObject, plain(m))
}
