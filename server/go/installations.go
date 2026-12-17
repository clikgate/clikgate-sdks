package clikgate

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"

	"github.com/clikgate/clikgate-go/api"
)

// Uninstalls reported by your server (SPEC section 37). Your server already sends pushes with its own Apple push
// key and Firebase service account; when Apple or Firebase answers that a device is gone, the app was
// uninstalled. These methods tell Clikgate, so uninstall tracking works without giving Clikgate your push keys or
// device tokens. No method here takes a device token.
//
// Your server needs the installation ID next to each device token: read the Clikgate-Installation header
// (InstallationFromRequest) on the call where your app registers its push token, and store the installation ID
// with the token. Installation IDs are never logged and never appear in the errors this SDK makes.

// What PushResultFromAPNs and PushResultFromFCM return. They are plain strings.
const (
	// PushResultUnregistered: the device is gone, the app was uninstalled. Report it with ReportUninstalled.
	PushResultUnregistered = "unregistered"
	// PushResultDelivered: the push was accepted. Report it with ReportStillInstalled.
	PushResultDelivered = "delivered"
	// PushResultOther: any other answer (a bad token, a quota, a network problem). It says nothing about the app:
	// never report it.
	PushResultOther = "other"
)

// The results a PushResultItem sends (Result). A value added to the API later can be sent as a plain string.
const (
	PushReportUnregistered   = "unregistered"
	PushReportStillInstalled = "still_installed"
	PushReportNoPushToken    = "no_push_token"
)

// The push providers (Provider).
const (
	PushProviderAPNs = "apns"
	PushProviderFCM  = "fcm"
)

// maxPushResults is the most items one ReportPushResults call takes. The SDK never splits a batch.
const maxPushResults = 500

// ReportPushResultParams are the fields of ReportUninstalled, ReportStillInstalled and ReportNoPushToken.
type ReportPushResultParams struct {
	// AppID is the Clikgate app ID (app_…). Required.
	AppID string
	// ObservedAt is when the provider answered: clikgate.Time(t) or RFC 3339 text. "" is the client clock's now.
	ObservedAt DateTime
	// Provider is PushProviderAPNs or PushProviderFCM ("": not sent). ReportNoPushToken doesn't send it.
	Provider string
	// CheckRequestID is the ID (ucr_…) of the uninstall check request this answers ("": not sent).
	CheckRequestID string
}

// PushResultItem is one item of ReportPushResults.
type PushResultItem struct {
	// AppID is the Clikgate app ID (app_…). Required.
	AppID string
	// InstallationID is the mobile SDK's installation ID. Required.
	InstallationID string
	// Result is PushReportUnregistered, PushReportStillInstalled or PushReportNoPushToken, sent as given.
	Result string
	// ObservedAt is when the provider answered: clikgate.Time(t) or RFC 3339 text. "" is the client clock's now.
	ObservedAt DateTime
	// Provider is PushProviderAPNs or PushProviderFCM ("": not sent).
	Provider string
	// CheckRequestID is the ID (ucr_…) of the uninstall check request this answers ("": not sent).
	CheckRequestID string
}

// PushResultOutcome is what Clikgate did with one reported item.
type PushResultOutcome struct {
	rawObject
	// Index is the item's position in the batch.
	Index          int    `json:"index"`
	InstallationID string `json:"installation_id"`
	// Outcome is applied, duplicate, stale, unknown_installation or route_off (a string: new values may be added).
	Outcome string `json:"outcome"`
}

// UnmarshalJSON reads the outcome and keeps its JSON as it was sent.
func (m *PushResultOutcome) UnmarshalJSON(b []byte) error {
	type plain PushResultOutcome
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the outcome back as the API sent it.
func (m PushResultOutcome) MarshalJSON() ([]byte, error) {
	type plain PushResultOutcome
	return writeModel(m.rawObject, plain(m))
}

// PushResults is the answer to ReportPushResults: one outcome per item, in order.
type PushResults struct {
	rawObject
	Object   string               `json:"object"`
	Results  []*PushResultOutcome `json:"results"`
	Livemode bool                 `json:"livemode"`
}

// UnmarshalJSON reads the results and keeps their JSON as it was sent.
func (m *PushResults) UnmarshalJSON(b []byte) error {
	type plain PushResults
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the results back as the API sent them.
func (m PushResults) MarshalJSON() ([]byte, error) {
	type plain PushResults
	return writeModel(m.rawObject, plain(m))
}

// UninstallCheckInstallation is one installation of an uninstall check request.
type UninstallCheckInstallation struct {
	rawObject
	InstallationID string `json:"installation_id"`
	// Answered says whether your server answered for it (from GetCheckRequest; false in the webhook).
	Answered bool `json:"answered"`
	// Result is unregistered, still_installed, no_push_token or no_answer, or "" while waiting (from
	// GetCheckRequest).
	Result string `json:"result"`
}

// UnmarshalJSON reads the installation and keeps its JSON as it was sent.
func (m *UninstallCheckInstallation) UnmarshalJSON(b []byte) error {
	type plain UninstallCheckInstallation
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the installation back as the API sent it.
func (m UninstallCheckInstallation) MarshalJSON() ([]byte, error) {
	type plain UninstallCheckInstallation
	return writeModel(m.rawObject, plain(m))
}

// UninstallCheckRequest asks your server to send its own silent push to each installation and report every answer
// with ID as CheckRequestID before RespondBy. The webhook installation.uninstall_check_requested carries Object, ID,
// AppID, Platform, RespondBy and Installations; GetCheckRequest also gives Status, Reason, SentAt, the counts and
// the answers. Fields the webhook doesn't carry are zero.
type UninstallCheckRequest struct {
	rawObject
	Object string `json:"object"`
	// ID is ucr_….
	ID    string `json:"id"`
	AppID string `json:"app_id"`
	// Platform is ios or android.
	Platform      string                        `json:"platform"`
	RespondBy     string                        `json:"respond_by"`
	Installations []*UninstallCheckInstallation `json:"installations"`
	// Status is open, answered, partly_answered or unanswered.
	Status string `json:"status"`
	// Reason is schedule or referral_hold.
	Reason             string `json:"reason"`
	SentAt             string `json:"sent_at"`
	InstallationsCount int    `json:"installations_count"`
	AnsweredCount      int    `json:"answered_count"`
	Livemode           bool   `json:"livemode"`
}

// UnmarshalJSON reads the request and keeps its JSON as it was sent.
func (m *UninstallCheckRequest) UnmarshalJSON(b []byte) error {
	type plain UninstallCheckRequest
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the request back as the API sent it.
func (m UninstallCheckRequest) MarshalJSON() ([]byte, error) {
	type plain UninstallCheckRequest
	return writeModel(m.rawObject, plain(m))
}

// wireDateTime is a date-time as sent: "" is the client clock's now (formatted as section 4), text is sent unchanged.
func (c *Client) wireDateTime(v DateTime) string {
	if v == "" {
		return formatTime(c.clock.Now())
	}
	return string(v)
}

// wire is the item as the API takes it.
func (it PushResultItem) wire(c *Client) map[string]any {
	item := map[string]any{
		"app_id": it.AppID, "installation_id": it.InstallationID, "result": it.Result,
		"observed_at": c.wireDateTime(it.ObservedAt),
	}
	setString(item, "provider", it.Provider)
	setString(item, "check_request_id", it.CheckRequestID)
	return item
}

// pushItemError is a local check of one item: the field name and the index, never the value.
func pushItemError(index int, param string) *Error {
	e := localError("invalid_argument", param+" must be a non-empty string (item "+strconv.Itoa(index)+").", param)
	e.Index = &index
	return e
}

// ReportUninstalled tells Clikgate an installation's app was uninstalled: Apple or Firebase answered your own push
// with "unregistered". It sends a batch of one and returns its outcome. Reporting the same uninstall again is
// "duplicate", never a second uninstall.
//
//	if clikgate.PushResultFromAPNs(res.StatusCode, body) == clikgate.PushResultUnregistered {
//		_, err := client.Installations.ReportUninstalled(ctx, installationID, clikgate.ReportPushResultParams{AppID: appID, Provider: "apns"})
//	}
func (s *InstallationsService) ReportUninstalled(ctx context.Context, installationID string, p ReportPushResultParams, reqOpts ...RequestOption) (*PushResultOutcome, error) {
	return s.reportOne(ctx, installationID, PushReportUnregistered, p, true, reqOpts)
}

// ReportStillInstalled tells Clikgate your push reached the installation, so the app is still installed (use it to
// answer an uninstall check request, with CheckRequestID).
//
//	out, err := client.Installations.ReportStillInstalled(ctx, installationID, clikgate.ReportPushResultParams{
//		AppID: appID, Provider: "fcm", CheckRequestID: req.ID,
//	})
func (s *InstallationsService) ReportStillInstalled(ctx context.Context, installationID string, p ReportPushResultParams, reqOpts ...RequestOption) (*PushResultOutcome, error) {
	return s.reportOne(ctx, installationID, PushReportStillInstalled, p, true, reqOpts)
}

// ReportNoPushToken tells Clikgate your server has no push token for the installation (Provider is not sent).
//
//	out, err := client.Installations.ReportNoPushToken(ctx, installationID, clikgate.ReportPushResultParams{
//		AppID: appID, CheckRequestID: req.ID,
//	})
func (s *InstallationsService) ReportNoPushToken(ctx context.Context, installationID string, p ReportPushResultParams, reqOpts ...RequestOption) (*PushResultOutcome, error) {
	return s.reportOne(ctx, installationID, PushReportNoPushToken, p, false, reqOpts)
}

func (s *InstallationsService) reportOne(ctx context.Context, installationID, result string, p ReportPushResultParams, withProvider bool, reqOpts []RequestOption) (*PushResultOutcome, error) {
	if installationID == "" {
		return nil, localError("invalid_argument", "installation_id must be a non-empty string.", "installation_id")
	}
	if p.AppID == "" {
		return nil, localError("invalid_argument", "app_id must be a non-empty string.", "app_id")
	}
	item := PushResultItem{AppID: p.AppID, InstallationID: installationID, Result: result, ObservedAt: p.ObservedAt, CheckRequestID: p.CheckRequestID}
	if withProvider {
		item.Provider = p.Provider
	}
	res, err := s.send(ctx, []PushResultItem{item}, reqOpts)
	if err != nil {
		return nil, err
	}
	if res == nil || len(res.Results) == 0 || res.Results[0] == nil {
		return nil, &Error{Kind: KindServer, Code: "invalid_response", Message: "The answer from Clikgate has no outcome for the reported installation."}
	}
	return res.Results[0], nil
}

// ReportPushResults reports up to 500 push results in one call and returns one outcome per item, in order. One
// bad item never fails the batch: its outcome says what happened. The SDK never splits a batch: more than 500
// items is a too_many_items error and nothing is sent.
//
//	res, err := client.Installations.ReportPushResults(ctx, []clikgate.PushResultItem{
//		{AppID: appID, InstallationID: a, Result: "unregistered", Provider: "apns"},
//		{AppID: appID, InstallationID: b, Result: "still_installed", Provider: "apns"},
//	})
func (s *InstallationsService) ReportPushResults(ctx context.Context, items []PushResultItem, reqOpts ...RequestOption) (*PushResults, error) {
	if len(items) == 0 {
		return nil, localError("invalid_argument", "items must be a non-empty list of push results.", "items")
	}
	if len(items) > maxPushResults {
		return nil, localError("too_many_items", "items can hold at most 500 push results; send the rest in another call.", "items")
	}
	for i, it := range items {
		if it.AppID == "" {
			return nil, pushItemError(i, "app_id")
		}
		if it.InstallationID == "" {
			return nil, pushItemError(i, "installation_id")
		}
	}
	return s.send(ctx, items, reqOpts)
}

func (s *InstallationsService) send(ctx context.Context, items []PushResultItem, reqOpts []RequestOption) (*PushResults, error) {
	wire := make([]map[string]any, len(items))
	for i, it := range items {
		wire[i] = it.wire(s.c)
	}
	return callModel[PushResults](ctx, s.c, &api.Call{Method: "POST", Path: "/v1/installations/push-results", Body: map[string]any{"results": wire}}, reqOpts)
}

// GetCheckRequest fetches an uninstall check request with its status and the answers so far.
//
//	req, err := client.Installations.GetCheckRequest(ctx, "ucr_…")
//	if err == nil {
//		fmt.Println(req.Status, req.AnsweredCount, req.InstallationsCount)
//	}
func (s *InstallationsService) GetCheckRequest(ctx context.Context, requestID string, reqOpts ...RequestOption) (*UninstallCheckRequest, error) {
	if err := requireID(requestID, "request_id"); err != nil {
		return nil, err
	}
	return callModel[UninstallCheckRequest](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/uninstall-check-requests/" + pathSegment(requestID)}, reqOpts)
}

// PushResultFromAPNs reads Apple's answer to one push: status is the HTTP status, body the response body (a
// string, []byte, json.RawMessage, a parsed map, or nil). It returns PushResultDelivered for 200,
// PushResultUnregistered for 410 with the reason Unregistered, and PushResultOther for anything else (400
// BadDeviceToken or DeviceTokenNotForTopic, 410 with another reason, other statuses, a body that isn't JSON). It
// takes no device token.
//
//	switch clikgate.PushResultFromAPNs(res.StatusCode, body) {
//	case clikgate.PushResultUnregistered:
//		client.Installations.ReportUninstalled(ctx, installationID, clikgate.ReportPushResultParams{AppID: appID, Provider: "apns"})
//	case clikgate.PushResultDelivered:
//		client.Installations.ReportStillInstalled(ctx, installationID, clikgate.ReportPushResultParams{AppID: appID, Provider: "apns"})
//	}
func PushResultFromAPNs(status int, body any) string {
	if status == 200 {
		return PushResultDelivered
	}
	if status != 410 {
		return PushResultOther
	}
	m := jsonObject(body)
	if reason, _ := m["reason"].(string); reason == "Unregistered" {
		return PushResultUnregistered
	}
	return PushResultOther
}

// PushResultFromFCM reads Firebase's answer to one push. nil or "" is a success (PushResultDelivered). A string is
// an error code: UNREGISTERED or NOT_FOUND (any case), or the Firebase Admin SDK code
// messaging/registration-token-not-registered (with or without the messaging/ prefix), is PushResultUnregistered;
// any other code is PushResultOther. A map (or JSON []byte / json.RawMessage) is the FCM HTTP v1 error body: the
// first error.details[].errorCode, else error.status, is read as the code.
//
//	if clikgate.PushResultFromFCM(fcmErrorCode) == clikgate.PushResultUnregistered {
//		client.Installations.ReportUninstalled(ctx, installationID, clikgate.ReportPushResultParams{AppID: appID, Provider: "fcm"})
//	}
func PushResultFromFCM(err any) string {
	switch v := err.(type) {
	case nil:
		return PushResultDelivered
	case string:
		if v == "" {
			return PushResultDelivered
		}
		return fcmCode(v)
	case *string:
		if v == nil || *v == "" {
			return PushResultDelivered
		}
		return fcmCode(*v)
	}
	m := jsonObject(err)
	if m == nil {
		return PushResultOther
	}
	inner, ok := m["error"].(map[string]any)
	if !ok {
		return PushResultOther
	}
	if details, ok := inner["details"].([]any); ok {
		for _, d := range details {
			if dm, ok := d.(map[string]any); ok {
				if code, ok := dm["errorCode"].(string); ok && code != "" {
					return fcmCode(code)
				}
			}
		}
	}
	if status, ok := inner["status"].(string); ok && status != "" {
		return fcmCode(status)
	}
	return PushResultOther
}

// fcmCode maps one FCM error code.
func fcmCode(code string) string {
	c := strings.ToLower(strings.TrimSpace(code))
	c = strings.TrimPrefix(c, "messaging/")
	switch c {
	case "unregistered", "not_found", "registration-token-not-registered":
		return PushResultUnregistered
	}
	return PushResultOther
}

// jsonObject reads a body as a JSON object: a map as given, text and bytes parsed (nil when it isn't an object).
func jsonObject(body any) map[string]any {
	var raw []byte
	switch v := body.(type) {
	case map[string]any:
		return v
	case map[string]string:
		m := make(map[string]any, len(v))
		for k, s := range v {
			m[k] = s
		}
		return m
	case string:
		raw = []byte(v)
	case []byte:
		raw = v
	case json.RawMessage:
		raw = v
	default:
		return nil
	}
	var m map[string]any
	if json.Unmarshal(raw, &m) != nil {
		return nil
	}
	return m
}
