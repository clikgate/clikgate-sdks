package clikgate

import (
	"context"

	"github.com/clikgate/clikgate-go/api"
)

// Website messages (SPEC section 36): bars, pop-ups, corners and inline messages the web script shows on your
// website, and their results. They need the plan that includes them and are turned on per organisation (a
// PermissionError, website_messages_unavailable, otherwise).

// WebsiteMessageListParams are the filters of WebsiteMessages.List and ListPage. A field left at its zero value
// is not sent.
type WebsiteMessageListParams struct {
	// Status is draft, waiting_for_approval, scheduled, live, paused, ended or archived.
	Status string
	// Q keeps the website messages whose name contains the text, in any case (1 to 100 characters).
	Q string
	// Limit is 1 to 100 per page (0: the API's default, 25).
	Limit int
	// StartingAfter is the previous page's NextCursor. List starts from it when it is set.
	StartingAfter string
	// EndingBefore gives the page before this cursor (ListPage only).
	EndingBefore string
}

// The formats of a website message (WebsiteMessageCreateParams.Format).
const (
	WebsiteMessageTopBar         = "top_bar"
	WebsiteMessageBottomBar      = "bottom_bar"
	WebsiteMessagePopup          = "popup"
	WebsiteMessageCorner         = "corner"
	WebsiteMessageInline         = "inline"
	WebsiteMessageInlineCarousel = "inline_carousel"
)

// WebsiteMessageUpdateParams are the fields of WebsiteMessages.Update: only the fields set are sent. The maps are
// sent as given (Content is the layout description in-app messages use).
type WebsiteMessageUpdateParams struct {
	Name string
	// Format is WebsiteMessageTopBar, WebsiteMessagePopup, ….
	Format string
	// PlaceKey is where an inline message goes on your pages.
	PlaceKey             string
	Content              map[string]any
	Translations         map[string]any
	DefaultLanguage      string
	PlaceholderFallbacks map[string]any
	Trigger              map[string]any
	Audience             map[string]any
	Schedule             map[string]any
	Limits               map[string]any
	Experiment           map[string]any
	ShowOnCheckout       *bool
	Domains              []string
	// Extra holds more fields with their wire names (a nil value is sent as JSON null, which clears the field).
	Extra Params
}

// WebsiteMessageCreateParams are the fields of WebsiteMessages.Create. Name and Format are required; the other
// fields are sent only when set.
type WebsiteMessageCreateParams struct {
	Name string
	// Format is WebsiteMessageTopBar, WebsiteMessageBottomBar, WebsiteMessagePopup, WebsiteMessageCorner,
	// WebsiteMessageInline or WebsiteMessageInlineCarousel.
	Format               string
	PlaceKey             string
	Content              map[string]any
	Translations         map[string]any
	DefaultLanguage      string
	PlaceholderFallbacks map[string]any
	Trigger              map[string]any
	Audience             map[string]any
	Schedule             map[string]any
	Limits               map[string]any
	Experiment           map[string]any
	ShowOnCheckout       *bool
	Domains              []string
	// TemplateID starts from one of the dashboard's templates.
	TemplateID string
	// DesignMode is match_site, custom or image_banner.
	DesignMode string
	// Extra holds more fields with their wire names.
	Extra Params
}

// body is the fields that are set.
func (p *WebsiteMessageUpdateParams) body() map[string]any {
	body := map[string]any{}
	if p == nil {
		return body
	}
	setString(body, "name", p.Name)
	setString(body, "format", p.Format)
	setString(body, "place_key", p.PlaceKey)
	maps := []struct {
		key   string
		value map[string]any
	}{
		{"content", p.Content}, {"translations", p.Translations}, {"placeholder_fallbacks", p.PlaceholderFallbacks},
		{"trigger", p.Trigger}, {"audience", p.Audience}, {"schedule", p.Schedule}, {"limits", p.Limits},
		{"experiment", p.Experiment},
	}
	for _, m := range maps {
		if m.value != nil {
			body[m.key] = m.value
		}
	}
	setString(body, "default_language", p.DefaultLanguage)
	if p.ShowOnCheckout != nil {
		body["show_on_checkout"] = *p.ShowOnCheckout
	}
	if p.Domains != nil {
		body["domains"] = p.Domains
	}
	for k, v := range p.Extra {
		body[k] = v
	}
	return body
}

// body is the fields that are set.
func (p *WebsiteMessageCreateParams) body() map[string]any {
	if p == nil {
		return map[string]any{}
	}
	body := (&WebsiteMessageUpdateParams{
		Name: p.Name, Format: p.Format, PlaceKey: p.PlaceKey, Content: p.Content, Translations: p.Translations,
		DefaultLanguage: p.DefaultLanguage, PlaceholderFallbacks: p.PlaceholderFallbacks, Trigger: p.Trigger,
		Audience: p.Audience, Schedule: p.Schedule, Limits: p.Limits, Experiment: p.Experiment,
		ShowOnCheckout: p.ShowOnCheckout, Domains: p.Domains,
	}).body()
	setString(body, "template_id", p.TemplateID)
	setString(body, "design_mode", p.DesignMode)
	for k, v := range p.Extra {
		body[k] = v
	}
	return body
}

// messagePath is /v1/website-messages/<id> with the ID percent-encoded, or an error for an empty ID.
func messagePath(messageID string) (string, error) {
	if err := requireID(messageID, "message_id"); err != nil {
		return "", err
	}
	return "/v1/website-messages/" + pathSegment(messageID), nil
}

// messageCall sends a call to a path under a website message and reads the answer into T.
func messageCall[T any](ctx context.Context, s *WebsiteMessagesService, method, messageID, suffix, rawQuery string, body map[string]any, reqOpts []RequestOption) (*T, error) {
	path, err := messagePath(messageID)
	if err != nil {
		return nil, err
	}
	call := &api.Call{Method: method, Path: path + suffix, RawQuery: rawQuery}
	if body != nil {
		call.Body = body
	}
	return callModel[T](ctx, s.c, call, reqOpts)
}

// ListPage fetches one page of website messages, with how many are live and your plan's limit.
//
//	page, err := client.WebsiteMessages.ListPage(ctx, &clikgate.WebsiteMessageListParams{Status: "live"})
func (s *WebsiteMessagesService) ListPage(ctx context.Context, params *WebsiteMessageListParams, reqOpts ...RequestOption) (*WebsiteMessagePage, error) {
	var q query
	if params != nil {
		setQuery(&q, "status", params.Status)
		setQuery(&q, "q", params.Q)
		if params.Limit != 0 {
			q.add("limit", params.Limit)
		}
		setQuery(&q, "starting_after", params.StartingAfter)
		setQuery(&q, "ending_before", params.EndingBefore)
	}
	return callModel[WebsiteMessagePage](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/website-messages", RawQuery: q.encode()}, reqOpts)
}

// List walks every website message, fetching pages lazily as you call Next.
//
//	it := client.WebsiteMessages.List(nil)
//	for it.Next(ctx) {
//		fmt.Println(it.Current().Name, it.Current().Status)
//	}
//	if err := it.Err(); err != nil {
//		log.Print(err)
//	}
func (s *WebsiteMessagesService) List(params *WebsiteMessageListParams, reqOpts ...RequestOption) *Iter[*WebsiteMessage] {
	return newIter(func(ctx context.Context, cursor string) ([]*WebsiteMessage, bool, string, error) {
		var p WebsiteMessageListParams
		if params != nil {
			p = *params
		}
		p.EndingBefore = ""
		if cursor != "" {
			p.StartingAfter = cursor
		}
		page, err := s.ListPage(ctx, &p, reqOpts...)
		if err != nil || page == nil {
			return nil, false, "", err
		}
		return page.Data, page.HasMore, page.NextCursor, nil
	})
}

// Get fetches a website message.
//
//	message, err := client.WebsiteMessages.Get(ctx, "iam_…")
func (s *WebsiteMessagesService) Get(ctx context.Context, messageID string, reqOpts ...RequestOption) (*WebsiteMessage, error) {
	return messageCall[WebsiteMessage](ctx, s, "GET", messageID, "", "", nil, reqOpts)
}

// Create makes a draft website message.
//
//	message, err := client.WebsiteMessages.Create(ctx, &clikgate.WebsiteMessageCreateParams{
//		Name:    "Free delivery bar",
//		Format:  clikgate.WebsiteMessageTopBar,
//		Content: map[string]any{"blocks": []any{map[string]any{"type": "text", "text": "Free delivery today"}}},
//		Domains: []string{"shop.example.ng"},
//	})
func (s *WebsiteMessagesService) Create(ctx context.Context, params *WebsiteMessageCreateParams, reqOpts ...RequestOption) (*WebsiteMessage, error) {
	return callModel[WebsiteMessage](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/website-messages", Body: params.body()}, reqOpts)
}

// Update changes a website message: only the fields set are sent.
//
//	message, err := client.WebsiteMessages.Update(ctx, "iam_…", &clikgate.WebsiteMessageUpdateParams{ShowOnCheckout: clikgate.Bool(true)})
func (s *WebsiteMessagesService) Update(ctx context.Context, messageID string, params *WebsiteMessageUpdateParams, reqOpts ...RequestOption) (*WebsiteMessage, error) {
	return messageCall[WebsiteMessage](ctx, s, "PATCH", messageID, "", "", params.body(), reqOpts)
}

// Archive archives a website message.
//
//	message, err := client.WebsiteMessages.Archive(ctx, "iam_…")
func (s *WebsiteMessagesService) Archive(ctx context.Context, messageID string, reqOpts ...RequestOption) (*WebsiteMessage, error) {
	return messageCall[WebsiteMessage](ctx, s, "DELETE", messageID, "", "", nil, reqOpts)
}

// Versions lists a website message's published versions (not paged).
//
//	versions, err := client.WebsiteMessages.Versions(ctx, "iam_…")
func (s *WebsiteMessagesService) Versions(ctx context.Context, messageID string, reqOpts ...RequestOption) (*WebsiteMessageVersionList, error) {
	return messageCall[WebsiteMessageVersionList](ctx, s, "GET", messageID, "/versions", "", nil, reqOpts)
}

// Checks tells what stands between a website message and publishing it.
//
//	checks, err := client.WebsiteMessages.Checks(ctx, "iam_…")
//	if err == nil && !checks.Ready {
//		for _, p := range checks.Problems {
//			fmt.Println(p.Severity, p.Path, p.Message)
//		}
//	}
func (s *WebsiteMessagesService) Checks(ctx context.Context, messageID string, reqOpts ...RequestOption) (*WebsiteMessageChecks, error) {
	return messageCall[WebsiteMessageChecks](ctx, s, "GET", messageID, "/checks", "", nil, reqOpts)
}

// Publish publishes a website message (or sends it for approval when your organisation needs one).
//
//	message, err := client.WebsiteMessages.Publish(ctx, "iam_…")
func (s *WebsiteMessagesService) Publish(ctx context.Context, messageID string, reqOpts ...RequestOption) (*WebsiteMessage, error) {
	return messageCall[WebsiteMessage](ctx, s, "POST", messageID, "/publish", "", nil, reqOpts)
}

// Approve approves a website message waiting for approval.
//
//	message, err := client.WebsiteMessages.Approve(ctx, "iam_…")
func (s *WebsiteMessagesService) Approve(ctx context.Context, messageID string, reqOpts ...RequestOption) (*WebsiteMessage, error) {
	return messageCall[WebsiteMessage](ctx, s, "POST", messageID, "/approve", "", nil, reqOpts)
}

// Pause pauses a live website message.
//
//	message, err := client.WebsiteMessages.Pause(ctx, "iam_…")
func (s *WebsiteMessagesService) Pause(ctx context.Context, messageID string, reqOpts ...RequestOption) (*WebsiteMessage, error) {
	return messageCall[WebsiteMessage](ctx, s, "POST", messageID, "/pause", "", nil, reqOpts)
}

// End ends a website message for good.
//
//	message, err := client.WebsiteMessages.End(ctx, "iam_…")
func (s *WebsiteMessagesService) End(ctx context.Context, messageID string, reqOpts ...RequestOption) (*WebsiteMessage, error) {
	return messageCall[WebsiteMessage](ctx, s, "POST", messageID, "/end", "", nil, reqOpts)
}

// Duplicate copies a website message into a new draft and returns the copy.
//
//	copy, err := client.WebsiteMessages.Duplicate(ctx, "iam_…")
func (s *WebsiteMessagesService) Duplicate(ctx context.Context, messageID string, reqOpts ...RequestOption) (*WebsiteMessage, error) {
	return messageCall[WebsiteMessage](ctx, s, "POST", messageID, "/duplicate", "", nil, reqOpts)
}

// Reject sends a website message waiting for approval back to draft, with the reason.
//
//	message, err := client.WebsiteMessages.Reject(ctx, "iam_…", "Typo in the headline")
func (s *WebsiteMessagesService) Reject(ctx context.Context, messageID, reason string, reqOpts ...RequestOption) (*WebsiteMessage, error) {
	if _, err := messagePath(messageID); err != nil {
		return nil, err
	}
	if err := requireText(reason, "reason"); err != nil {
		return nil, err
	}
	return messageCall[WebsiteMessage](ctx, s, "POST", messageID, "/reject", "", map[string]any{"reason": reason}, reqOpts)
}

// PickWinner ends a website message's A/B test: everyone sees this variant from now on.
//
//	message, err := client.WebsiteMessages.PickWinner(ctx, "iam_…", "b")
func (s *WebsiteMessagesService) PickWinner(ctx context.Context, messageID, variant string, reqOpts ...RequestOption) (*WebsiteMessage, error) {
	if _, err := messagePath(messageID); err != nil {
		return nil, err
	}
	if err := requireText(variant, "variant"); err != nil {
		return nil, err
	}
	return messageCall[WebsiteMessage](ctx, s, "POST", messageID, "/winner", "", map[string]any{"variant": variant}, reqOpts)
}

// Results gives a website message's results in a period: totals, each variant and each page.
//
//	results, err := client.WebsiteMessages.Results(ctx, messageID, nil)
//	if err == nil {
//		fmt.Println(results.Totals.Views, results.Totals.ClickRate, results.Verdict)
//	}
func (s *WebsiteMessagesService) Results(ctx context.Context, messageID string, period *ReportPeriod, reqOpts ...RequestOption) (*WebsiteMessageResults, error) {
	var q query
	q.addPeriod(period)
	return messageCall[WebsiteMessageResults](ctx, s, "GET", messageID, "/results", q.encode(), nil, reqOpts)
}

// AbBreakdown splits a website message's variants by a category (BreakdownSource, BreakdownCountry, …). It is for
// looking, not deciding.
//
//	breakdown, err := client.WebsiteMessages.AbBreakdown(ctx, "iam_…", clikgate.BreakdownSource, nil)
func (s *WebsiteMessagesService) AbBreakdown(ctx context.Context, messageID, category string, period *ReportPeriod, reqOpts ...RequestOption) (*WebsiteMessageAbBreakdown, error) {
	if _, err := messagePath(messageID); err != nil {
		return nil, err
	}
	if err := requireText(category, "category"); err != nil {
		return nil, err
	}
	var q query
	q.add("category", category)
	q.addPeriod(period)
	return messageCall[WebsiteMessageAbBreakdown](ctx, s, "GET", messageID, "/results/breakdown", q.encode(), nil, reqOpts)
}
