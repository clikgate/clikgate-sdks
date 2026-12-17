package clikgate

import (
	"context"

	"github.com/clikgate/clikgate-go/api"
)

// The choices of UpdateUninstallTrackingParams.ClikgatePush: who sends the silent pushes that check for uninstalls
// with your uploaded push keys.
const (
	// ClikgatePushOn: Clikgate sends them.
	ClikgatePushOn = "on"
	// ClikgatePushOff: Clikgate never sends them for this app.
	ClikgatePushOff = "off"
	// ClikgatePushFollowKeys: on while the app has push keys (the default).
	ClikgatePushFollowKeys = "follow_keys"
)

// UpdateUninstallTrackingParams are the settings UpdateUninstallTracking changes. Nil fields (and an empty
// ClikgatePush) are not sent; at least one setting is required.
type UpdateUninstallTrackingParams struct {
	// Enabled turns uninstall tracking for the app on or off.
	Enabled *bool
	// ServerReports: your server reports what its own pushes tell it (ReportUninstalled).
	ServerReports *bool
	// ServerCheckRequests: Clikgate asks your server to check (the installation.uninstall_check_requested webhook).
	ServerCheckRequests *bool
	// ClikgatePush is ClikgatePushOn, ClikgatePushOff or ClikgatePushFollowKeys.
	ClikgatePush string
}

// UninstallRoutes are the routes that find uninstalls (results merge: one uninstall per installation, the earliest
// time wins).
type UninstallRoutes struct {
	rawObject
	ServerReports       *bool `json:"server_reports"`
	ServerCheckRequests *bool `json:"server_check_requests"`
	// ClikgatePush: in settings true, false or nil (never chosen: on while the app has push keys); in the status,
	// whether it is on now.
	ClikgatePush *bool `json:"clikgate_push"`
	// ClikgatePushChoice (status only) is the stored choice, nil when never chosen.
	ClikgatePushChoice *bool `json:"clikgate_push_choice"`
}

// UnmarshalJSON reads the routes and keeps their JSON as it was sent.
func (m *UninstallRoutes) UnmarshalJSON(b []byte) error {
	type plain UninstallRoutes
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the routes back as the API sent them.
func (m UninstallRoutes) MarshalJSON() ([]byte, error) {
	type plain UninstallRoutes
	return writeModel(m.rawObject, plain(m))
}

// UninstallTrackingSettings are an app's uninstall tracking settings, as stored (UpdateUninstallTracking).
type UninstallTrackingSettings struct {
	rawObject
	Enabled bool             `json:"enabled"`
	Routes  *UninstallRoutes `json:"routes"`
}

// UnmarshalJSON reads the settings and keeps their JSON as it was sent.
func (m *UninstallTrackingSettings) UnmarshalJSON(b []byte) error {
	type plain UninstallTrackingSettings
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the settings back as the API sent them.
func (m UninstallTrackingSettings) MarshalJSON() ([]byte, error) {
	type plain UninstallTrackingSettings
	return writeModel(m.rawObject, plain(m))
}

// UninstallTrackingStatus is an app's uninstall tracking status (GetUninstallTracking).
type UninstallTrackingStatus struct {
	rawObject
	Object             string           `json:"object"`
	AppID              string           `json:"app_id"`
	Enabled            bool             `json:"enabled"`
	Routes             *UninstallRoutes `json:"routes"`
	HasPushCredentials bool             `json:"has_push_credentials"`
	// WebhookSubscribed: a webhook endpoint names installation.uninstall_check_requested.
	WebhookSubscribed bool     `json:"webhook_subscribed"`
	LastReportAt      string   `json:"last_report_at"`
	LastRequestAt     string   `json:"last_request_at"`
	RequestsPaused    bool     `json:"requests_paused"`
	OpenRequests      int      `json:"open_requests"`
	AnswerRate7d      *float64 `json:"answer_rate_7d"`
	// UninstallsBySource30d counts the last 30 days' uninstalls by the route that found them.
	UninstallsBySource30d map[string]int64 `json:"uninstalls_by_source_30d"`
	Livemode              bool             `json:"livemode"`
}

// UnmarshalJSON reads the status and keeps its JSON as it was sent.
func (m *UninstallTrackingStatus) UnmarshalJSON(b []byte) error {
	type plain UninstallTrackingStatus
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the status back as the API sent it.
func (m UninstallTrackingStatus) MarshalJSON() ([]byte, error) {
	type plain UninstallTrackingStatus
	return writeModel(m.rawObject, plain(m))
}

// GetUninstallTracking fetches the app's uninstall tracking status: the switch, each route and what arrived
// (scope apps:read).
//
//	status, err := client.Installations.GetUninstallTracking(ctx, appID)
func (s *InstallationsService) GetUninstallTracking(ctx context.Context, appID string, reqOpts ...RequestOption) (*UninstallTrackingStatus, error) {
	if err := requireID(appID, "app_id"); err != nil {
		return nil, err
	}
	return callModel[UninstallTrackingStatus](ctx, s.c, &api.Call{Method: "GET", Path: "/v1/apps/" + pathSegment(appID) + "/uninstall-tracking"}, reqOpts)
}

// UpdateUninstallTracking turns uninstall tracking and its routes on or off for one app (scope apps:manage). Only
// the settings you set change. It returns the stored settings.
//
//	_, err := client.Installations.UpdateUninstallTracking(ctx, appID, clikgate.UpdateUninstallTrackingParams{
//		Enabled: clikgate.Bool(true), ServerReports: clikgate.Bool(true), ClikgatePush: clikgate.ClikgatePushOff,
//	})
func (s *InstallationsService) UpdateUninstallTracking(ctx context.Context, appID string, params UpdateUninstallTrackingParams, reqOpts ...RequestOption) (*UninstallTrackingSettings, error) {
	if err := requireID(appID, "app_id"); err != nil {
		return nil, err
	}
	tracking, err := uninstallTrackingBody(params)
	if err != nil {
		return nil, err
	}
	call := &api.Call{Method: "PATCH", Path: "/v1/apps/" + pathSegment(appID) + "/sdk-settings", Body: map[string]any{"uninstall_tracking": tracking}}
	type answer struct {
		SdkSettings struct {
			UninstallTracking *UninstallTrackingSettings `json:"uninstall_tracking"`
		} `json:"sdk_settings"`
	}
	app, err := callModel[answer](ctx, s.c, call, reqOpts)
	if err != nil {
		return nil, err
	}
	if app.SdkSettings.UninstallTracking == nil {
		return &UninstallTrackingSettings{}, nil
	}
	return app.SdkSettings.UninstallTracking, nil
}

func uninstallTrackingBody(p UpdateUninstallTrackingParams) (map[string]any, error) {
	routes := map[string]any{}
	if p.ServerReports != nil {
		routes["server_reports"] = *p.ServerReports
	}
	if p.ServerCheckRequests != nil {
		routes["server_check_requests"] = *p.ServerCheckRequests
	}
	switch p.ClikgatePush {
	case "":
	case ClikgatePushOn:
		routes["clikgate_push"] = true
	case ClikgatePushOff:
		routes["clikgate_push"] = false
	case ClikgatePushFollowKeys:
		routes["clikgate_push"] = nil
	default:
		return nil, localError("invalid_argument", "clikgate_push must be on, off or follow_keys.", "clikgate_push")
	}
	tracking := map[string]any{}
	if p.Enabled != nil {
		tracking["enabled"] = *p.Enabled
	}
	if len(routes) > 0 {
		tracking["routes"] = routes
	}
	if len(tracking) == 0 {
		return nil, localError("invalid_argument", "Give at least one uninstall tracking setting.", "settings")
	}
	return tracking, nil
}
