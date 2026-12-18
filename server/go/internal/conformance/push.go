package main

// The calls of push sent by Clikgate (suite push_sending).

import (
	"context"

	clikgate "github.com/clikgate/clikgate-go"
)

// pushStep runs push.* and flows.push_results.
func (r *caseRun) pushStep(ctx context.Context, call string, a map[string]any) (result any, err error, handled bool) {
	p := r.client.Push
	ro := reqOpts(a)
	appID := str(a, "app_id")
	handled = true
	switch call {
	case "push.get_sending_status":
		result, err = model(p.GetSendingStatus(ctx, appID, ro...))
	case "push.update_sending":
		result, err = model(p.UpdateSending(ctx, appID, clikgate.UpdatePushSendingParams{ClikgateSends: optBoolArg(a, "clikgate_sends")}, ro...))
	case "push.set_apns_credentials":
		result, err = model(p.SetAPNsCredentials(ctx, appID, clikgate.APNsCredentialsParams{KeyID: str(a, "key_id"),
			TeamID: str(a, "team_id"), Topic: str(a, "topic"), P8: str(a, "p8"), Environment: str(a, "environment")}, ro...))
	case "push.set_fcm_credentials":
		result, err = model(p.SetFCMCredentials(ctx, appID, clikgate.FCMCredentialsParams{ProjectID: str(a, "project_id"),
			ServiceAccountJSON: a["service_account_json"]}, ro...))
	case "push.list_credentials":
		result, err = model(p.ListCredentials(ctx, appID, ro...))
	case "push.delete_credentials":
		err = p.DeleteCredentials(ctx, appID, str(a, "provider"), ro...)
	case "push.test_credentials":
		result, err = model(p.TestCredentials(ctx, appID, clikgate.TestPushCredentialsParams{Provider: str(a, "provider"),
			Token: str(a, "token"), ValidateOnly: optBoolArg(a, "validate_only")}, ro...))
	case "flows.push_results":
		result, err = model(r.client.Flows.PushResults(ctx, str(a, "flow_id"), clikgate.FlowPushResultsParams{StepID: str(a, "step_id")}, ro...))
	default:
		handled = false
	}
	return result, err, handled
}
