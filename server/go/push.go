package clikgate

import (
	"context"
	"encoding/json"

	"github.com/clikgate/clikgate-go/api"
)

// Push sent by Clikgate (SPEC section 39). An app can let Clikgate send its flow push messages: upload the app's
// Apple push key (APNs .p8) or Firebase service account once, then turn sending on with UpdateSending. The same
// keys serve Clikgate's uninstall checks, which have their own switch (UpdateUninstallTracking). The keys are
// encrypted at rest and never returned. The p8 key, the service account and device tokens are never logged and
// never in the errors this SDK makes.

// The APNs environments of APNsCredentialsParams.Environment. Unset, the API picks production for live keys and
// sandbox for test keys.
const (
	APNsEnvironmentProduction = "production"
	APNsEnvironmentSandbox    = "sandbox"
)

// UpdatePushSendingParams are the settings UpdateSending changes. Nil fields are not sent; at least one setting is
// required.
type UpdatePushSendingParams struct {
	// ClikgateSends turns on or off whether Clikgate sends the app's flow push messages. Turning it on needs a
	// stored key that isn't marked invalid (else the API answers push_credentials_missing).
	ClikgateSends *bool
}

// APNsCredentialsParams is the Apple push key SetAPNsCredentials uploads. Every field but Environment is required.
type APNsCredentialsParams struct {
	// KeyID is Apple's 10-character key ID.
	KeyID string
	// TeamID is Apple's 10-character team ID.
	TeamID string
	// Topic is the app's bundle ID.
	Topic string
	// P8 is the private key text (-----BEGIN PRIVATE KEY-----…). It is never logged.
	P8 string
	// Environment is APNsEnvironmentProduction or APNsEnvironmentSandbox ("": not sent).
	Environment string
}

// FCMCredentialsParams is the Firebase service account SetFCMCredentials uploads. Both fields are required.
type FCMCredentialsParams struct {
	// ProjectID is the Firebase project ID.
	ProjectID string
	// ServiceAccountJSON is the service account file from the Firebase console: its text (a string or []byte) or
	// the parsed file (a map). It is sent as given and never logged.
	ServiceAccountJSON any
}

// TestPushCredentialsParams is the test push TestCredentials sends.
type TestPushCredentialsParams struct {
	// Provider is PushProviderAPNs or PushProviderFCM. Required.
	Provider string
	// Token is a device push token of your own test device. Required; never logged.
	Token string
	// ValidateOnly (Firebase only) asks Firebase to check the push without delivering it (nil: not sent).
	ValidateOnly *bool
}

// FlowPushResultsParams narrows Flows.PushResults.
type FlowPushResultsParams struct {
	// StepID keeps one push step ("": every push step of the flow).
	StepID string
}

// PushCredentialState is one stored key in a PushSendingStatus.
type PushCredentialState struct {
	rawObject
	// Provider is apns or fcm.
	Provider string `json:"provider"`
	// Status is untested, valid or invalid.
	Status string `json:"status"`
}

// UnmarshalJSON reads the state and keeps its JSON as it was sent.
func (m *PushCredentialState) UnmarshalJSON(b []byte) error {
	type plain PushCredentialState
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the state back as the API sent it.
func (m PushCredentialState) MarshalJSON() ([]byte, error) {
	type plain PushCredentialState
	return writeModel(m.rawObject, plain(m))
}

// PushDeliveryCounts are push delivery counts (PushSendingStatus.Last7Days).
type PushDeliveryCounts struct {
	rawObject
	Delivered int64 `json:"delivered"`
	Failed    int64 `json:"failed"`
	Pending   int64 `json:"pending"`
	Opened    int64 `json:"opened"`
}

// UnmarshalJSON reads the counts and keeps their JSON as it was sent.
func (m *PushDeliveryCounts) UnmarshalJSON(b []byte) error {
	type plain PushDeliveryCounts
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the counts back as the API sent them.
func (m PushDeliveryCounts) MarshalJSON() ([]byte, error) {
	type plain PushDeliveryCounts
	return writeModel(m.rawObject, plain(m))
}

// PushSendingStatus is an app's push sending status (GetSendingStatus).
type PushSendingStatus struct {
	rawObject
	Object string `json:"object"`
	AppID  string `json:"app_id"`
	// ClikgateSends: Clikgate sends the app's flow push messages.
	ClikgateSends bool `json:"clikgate_sends"`
	// UninstallChecks: Clikgate's uninstall checks use the same keys.
	UninstallChecks bool                   `json:"uninstall_checks"`
	Credentials     []*PushCredentialState `json:"credentials"`
	// CanTurnOn: the app has a key for this mode that isn't marked invalid.
	CanTurnOn        bool  `json:"can_turn_on"`
	DevicesWithToken int64 `json:"devices_with_token"`
	// TokensDeleteAt is when the stored device tokens are deleted; "" while a switch is on.
	TokensDeleteAt string              `json:"tokens_delete_at"`
	Last7Days      *PushDeliveryCounts `json:"last_7_days"`
	Livemode       bool                `json:"livemode"`
}

// UnmarshalJSON reads the status and keeps its JSON as it was sent.
func (m *PushSendingStatus) UnmarshalJSON(b []byte) error {
	type plain PushSendingStatus
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the status back as the API sent it.
func (m PushSendingStatus) MarshalJSON() ([]byte, error) {
	type plain PushSendingStatus
	return writeModel(m.rawObject, plain(m))
}

// PushSendingSettings are an app's stored push sending settings (UpdateSending). Other stored fields are kept in
// RawJSON.
type PushSendingSettings struct {
	rawObject
	ClikgateSends bool `json:"clikgate_sends"`
}

// UnmarshalJSON reads the settings and keeps their JSON as it was sent.
func (m *PushSendingSettings) UnmarshalJSON(b []byte) error {
	type plain PushSendingSettings
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the settings back as the API sent them.
func (m PushSendingSettings) MarshalJSON() ([]byte, error) {
	type plain PushSendingSettings
	return writeModel(m.rawObject, plain(m))
}

// PushCredential says which push key an app has stored and whether it works. It never holds the key.
type PushCredential struct {
	rawObject
	// ID is pcr_….
	ID     string `json:"id"`
	Object string `json:"object"`
	AppID  string `json:"app_id"`
	// Provider is apns or fcm.
	Provider string `json:"provider"`
	// Status is untested, valid or invalid.
	Status          string `json:"status"`
	APNsKeyID       string `json:"apns_key_id"`
	APNsTeamID      string `json:"apns_team_id"`
	APNsTopic       string `json:"apns_topic"`
	APNsEnvironment string `json:"apns_environment"`
	FCMProjectID    string `json:"fcm_project_id"`
	// FCMClientEmail is the service account's address (never a person's).
	FCMClientEmail string `json:"fcm_client_email"`
	LastTestedAt   string `json:"last_tested_at"`
	// LastError is Apple's or Firebase's reason the key last failed ("" when none).
	LastError string `json:"last_error"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
	Livemode  bool   `json:"livemode"`
}

// UnmarshalJSON reads the credential and keeps its JSON as it was sent.
func (m *PushCredential) UnmarshalJSON(b []byte) error {
	type plain PushCredential
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the credential back as the API sent it.
func (m PushCredential) MarshalJSON() ([]byte, error) {
	type plain PushCredential
	return writeModel(m.rawObject, plain(m))
}

// PushCredentialList is an app's stored push keys (ListCredentials).
type PushCredentialList struct {
	rawObject
	Object string            `json:"object"`
	Data   []*PushCredential `json:"data"`
}

// UnmarshalJSON reads the list and keeps its JSON as it was sent.
func (m *PushCredentialList) UnmarshalJSON(b []byte) error {
	type plain PushCredentialList
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the list back as the API sent it.
func (m PushCredentialList) MarshalJSON() ([]byte, error) {
	type plain PushCredentialList
	return writeModel(m.rawObject, plain(m))
}

// PushTestResult is Apple's or Firebase's answer to a test push (TestCredentials).
type PushTestResult struct {
	rawObject
	Object   string `json:"object"`
	Provider string `json:"provider"`
	// Result is accepted, unregistered, bad_token, auth_error, rate_limited or error (a plain string, so a value
	// added later works).
	Result string `json:"result"`
	// HTTPStatus is the provider's HTTP status (nil when there was no answer).
	HTTPStatus *int `json:"http_status"`
	// ProviderReason is the provider's reason ("" when none).
	ProviderReason string `json:"provider_reason"`
	LatencyMs      int64  `json:"latency_ms"`
	Livemode       bool   `json:"livemode"`
}

// UnmarshalJSON reads the result and keeps its JSON as it was sent.
func (m *PushTestResult) UnmarshalJSON(b []byte) error {
	type plain PushTestResult
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the result back as the API sent it.
func (m PushTestResult) MarshalJSON() ([]byte, error) {
	type plain PushTestResult
	return writeModel(m.rawObject, plain(m))
}

// FlowPushStepResult is the delivery counts of one push step of a flow.
type FlowPushStepResult struct {
	rawObject
	StepID    string `json:"step_id"`
	Delivered int64  `json:"delivered"`
	Failed    int64  `json:"failed"`
	Pending   int64  `json:"pending"`
	Opened    int64  `json:"opened"`
	// FailedByReason counts the failures by reason (unregistered, bad_token, credentials_rejected, provider_error,
	// no_credentials, …).
	FailedByReason map[string]int64 `json:"failed_by_reason"`
}

// UnmarshalJSON reads the step's results and keeps their JSON as it was sent.
func (m *FlowPushStepResult) UnmarshalJSON(b []byte) error {
	type plain FlowPushStepResult
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the step's results back as the API sent them.
func (m FlowPushStepResult) MarshalJSON() ([]byte, error) {
	type plain FlowPushStepResult
	return writeModel(m.rawObject, plain(m))
}

// FlowPushResults is the delivery counts of a flow's push steps (Flows.PushResults).
type FlowPushResults struct {
	rawObject
	Object string                `json:"object"`
	FlowID string                `json:"flow_id"`
	Data   []*FlowPushStepResult `json:"data"`
}

// UnmarshalJSON reads the results and keeps their JSON as it was sent.
func (m *FlowPushResults) UnmarshalJSON(b []byte) error {
	type plain FlowPushResults
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the results back as the API sent them.
func (m FlowPushResults) MarshalJSON() ([]byte, error) {
	type plain FlowPushResults
	return writeModel(m.rawObject, plain(m))
}

// appPath is /v1/apps/<id> with the ID percent-encoded, or an error for an empty ID.
func appPath(appID string) (string, error) {
	if err := requireID(appID, "app_id"); err != nil {
		return "", err
	}
	return "/v1/apps/" + pathSegment(appID), nil
}

// GetSendingStatus fetches the app's push sending status: both switches, the stored keys, the devices with a push
// token and the last 7 days' deliveries (scope apps:read).
//
//	status, err := client.Push.GetSendingStatus(ctx, appID)
func (s *PushService) GetSendingStatus(ctx context.Context, appID string, reqOpts ...RequestOption) (*PushSendingStatus, error) {
	path, err := appPath(appID)
	if err != nil {
		return nil, err
	}
	return callModel[PushSendingStatus](ctx, s.c, &api.Call{Method: "GET", Path: path + "/push-sending"}, reqOpts)
}

// UpdateSending turns on or off whether Clikgate sends the app's flow push messages (scope apps:manage). Only the
// settings you set change. It returns the stored settings. Turning it off keeps the keys.
//
//	_, err := client.Push.UpdateSending(ctx, appID, clikgate.UpdatePushSendingParams{ClikgateSends: clikgate.Bool(true)})
func (s *PushService) UpdateSending(ctx context.Context, appID string, params UpdatePushSendingParams, reqOpts ...RequestOption) (*PushSendingSettings, error) {
	path, err := appPath(appID)
	if err != nil {
		return nil, err
	}
	sending := map[string]any{}
	if params.ClikgateSends != nil {
		sending["clikgate_sends"] = *params.ClikgateSends
	}
	if len(sending) == 0 {
		return nil, localError("invalid_argument", "Give at least one push sending setting.", "settings")
	}
	call := &api.Call{Method: "PATCH", Path: path + "/sdk-settings", Body: map[string]any{"push_sending": sending}}
	type answer struct {
		SdkSettings struct {
			PushSending *PushSendingSettings `json:"push_sending"`
		} `json:"sdk_settings"`
	}
	app, err := callModel[answer](ctx, s.c, call, reqOpts)
	if err != nil {
		return nil, err
	}
	if app == nil || app.SdkSettings.PushSending == nil {
		return &PushSendingSettings{}, nil
	}
	return app.SdkSettings.PushSending, nil
}

// SetAPNsCredentials stores the app's Apple push key (scope apps:manage), replacing the one stored before. The
// API refuses a key it can't read (invalid_apns_key) and an iOS app's topic that isn't its bundle ID
// (topic_mismatch). The returned PushCredential never holds the key.
//
//	cred, err := client.Push.SetAPNsCredentials(ctx, appID, clikgate.APNsCredentialsParams{
//		KeyID: keyID, TeamID: teamID, Topic: "com.shop.app", P8: p8,
//	})
func (s *PushService) SetAPNsCredentials(ctx context.Context, appID string, params APNsCredentialsParams, reqOpts ...RequestOption) (*PushCredential, error) {
	path, err := appPath(appID)
	if err != nil {
		return nil, err
	}
	for _, f := range []struct{ value, name string }{
		{params.KeyID, "key_id"}, {params.TeamID, "team_id"}, {params.Topic, "topic"}, {params.P8, "p8"},
	} {
		if err := requireText(f.value, f.name); err != nil {
			return nil, err
		}
	}
	body := map[string]any{"key_id": params.KeyID, "team_id": params.TeamID, "topic": params.Topic, "p8": params.P8}
	setString(body, "environment", params.Environment)
	return callModel[PushCredential](ctx, s.c, &api.Call{Method: "PUT", Path: path + "/push-credentials/" + PushProviderAPNs, Body: body}, reqOpts)
}

// SetFCMCredentials stores the app's Firebase service account (scope apps:manage), replacing the one stored
// before. ServiceAccountJSON is the file's text or the parsed file, sent as given. The API refuses one it can't use
// (invalid_service_account). The returned PushCredential never holds the key.
//
//	cred, err := client.Push.SetFCMCredentials(ctx, appID, clikgate.FCMCredentialsParams{
//		ProjectID: "shop-prod", ServiceAccountJSON: string(serviceAccountFile),
//	})
func (s *PushService) SetFCMCredentials(ctx context.Context, appID string, params FCMCredentialsParams, reqOpts ...RequestOption) (*PushCredential, error) {
	path, err := appPath(appID)
	if err != nil {
		return nil, err
	}
	if err := requireText(params.ProjectID, "project_id"); err != nil {
		return nil, err
	}
	account, ok := serviceAccountValue(params.ServiceAccountJSON)
	if !ok {
		return nil, localError("invalid_argument", "service_account_json must be the service account file's text or its parsed object.", "service_account_json")
	}
	body := map[string]any{"project_id": params.ProjectID, "service_account_json": account}
	return callModel[PushCredential](ctx, s.c, &api.Call{Method: "PUT", Path: path + "/push-credentials/" + PushProviderFCM, Body: body}, reqOpts)
}

// serviceAccountValue is the service account as it is sent: text stays text ([]byte becomes a string), anything
// else (a map or a struct) is sent as given. Empty text, nil and an empty map are refused.
func serviceAccountValue(v any) (any, bool) {
	switch a := v.(type) {
	case nil:
		return nil, false
	case string:
		return a, a != ""
	case []byte:
		return string(a), len(a) > 0
	case json.RawMessage:
		return string(a), len(a) > 0
	case map[string]any:
		return a, len(a) > 0
	case Params:
		return a, len(a) > 0
	}
	return v, true
}

// ListCredentials lists the app's stored push keys, never the keys themselves (scope apps:manage).
//
//	list, err := client.Push.ListCredentials(ctx, appID)
func (s *PushService) ListCredentials(ctx context.Context, appID string, reqOpts ...RequestOption) (*PushCredentialList, error) {
	path, err := appPath(appID)
	if err != nil {
		return nil, err
	}
	return callModel[PushCredentialList](ctx, s.c, &api.Call{Method: "GET", Path: path + "/push-credentials"}, reqOpts)
}

// DeleteCredentials deletes the app's stored key for one provider (PushProviderAPNs or PushProviderFCM; scope
// apps:manage). An unknown key is a NotFoundError.
//
//	err := client.Push.DeleteCredentials(ctx, appID, clikgate.PushProviderFCM)
func (s *PushService) DeleteCredentials(ctx context.Context, appID, provider string, reqOpts ...RequestOption) error {
	path, err := appPath(appID)
	if err != nil {
		return err
	}
	if err := requireText(provider, "provider"); err != nil {
		return err
	}
	_, err = s.c.do(ctx, &api.Call{Method: "DELETE", Path: path + "/push-credentials/" + pathSegment(provider)}, reqOpts)
	return err
}

// TestCredentials sends one silent check push with the stored key to a device push token of your own test device
// and gives Apple's or Firebase's answer (scope apps:manage). ValidateOnly is for Firebase only (the API refuses it
// for apns with validate_only_not_supported).
//
//	res, err := client.Push.TestCredentials(ctx, appID, clikgate.TestPushCredentialsParams{
//		Provider: clikgate.PushProviderFCM, Token: testDeviceToken,
//	})
func (s *PushService) TestCredentials(ctx context.Context, appID string, params TestPushCredentialsParams, reqOpts ...RequestOption) (*PushTestResult, error) {
	path, err := appPath(appID)
	if err != nil {
		return nil, err
	}
	if err := requireText(params.Provider, "provider"); err != nil {
		return nil, err
	}
	if err := requireText(params.Token, "token"); err != nil {
		return nil, err
	}
	body := map[string]any{"provider": params.Provider, "token": params.Token}
	if params.ValidateOnly != nil {
		body["validate_only"] = *params.ValidateOnly
	}
	return callModel[PushTestResult](ctx, s.c, &api.Call{Method: "POST", Path: path + "/push-credentials/test", Body: body}, reqOpts)
}

// PushResults gives the delivery counts of the flow's push steps, newest data included (scope flows:read).
// StepID narrows it to one step.
//
//	results, err := client.Flows.PushResults(ctx, "flw_…", clikgate.FlowPushResultsParams{})
func (s *FlowsService) PushResults(ctx context.Context, flowID string, params FlowPushResultsParams, reqOpts ...RequestOption) (*FlowPushResults, error) {
	var q query
	setQuery(&q, "step_id", params.StepID)
	return flowCall[FlowPushResults](ctx, s, "GET", flowID, "/push-results", q.encode(), nil, reqOpts)
}
