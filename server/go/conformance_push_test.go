package clikgate

// The conformance runner's steps for push sent by Clikgate (suite push_sending). conformance_harness_test.go runs
// them through resourceStep.

import "context"

func init() {
	for _, call := range []string{
		"push.get_sending_status", "push.update_sending", "push.set_apns_credentials", "push.set_fcm_credentials",
		"push.list_credentials", "push.delete_credentials", "push.test_credentials", "flows.push_results",
	} {
		harnessCalls[call] = true
	}
}

// pushStep runs push.* and flows.push_results.
func (r *run) pushStep(ctx context.Context, call string, a map[string]any, ro []RequestOption) (result any, err error, handled bool) {
	p := r.client.Push
	appID := str(a, "app_id")
	handled = true
	switch call {
	case "push.get_sending_status":
		result, err = nilIfEmpty(p.GetSendingStatus(ctx, appID, ro...))
	case "push.update_sending":
		result, err = nilIfEmpty(p.UpdateSending(ctx, appID, UpdatePushSendingParams{ClikgateSends: harnessOptBool(a, "clikgate_sends")}, ro...))
	case "push.set_apns_credentials":
		result, err = nilIfEmpty(p.SetAPNsCredentials(ctx, appID, APNsCredentialsParams{KeyID: str(a, "key_id"), TeamID: str(a, "team_id"),
			Topic: str(a, "topic"), P8: str(a, "p8"), Environment: str(a, "environment")}, ro...))
	case "push.set_fcm_credentials":
		result, err = nilIfEmpty(p.SetFCMCredentials(ctx, appID, FCMCredentialsParams{ProjectID: str(a, "project_id"),
			ServiceAccountJSON: a["service_account_json"]}, ro...))
	case "push.list_credentials":
		result, err = nilIfEmpty(p.ListCredentials(ctx, appID, ro...))
	case "push.delete_credentials":
		err = p.DeleteCredentials(ctx, appID, str(a, "provider"), ro...)
	case "push.test_credentials":
		result, err = nilIfEmpty(p.TestCredentials(ctx, appID, TestPushCredentialsParams{Provider: str(a, "provider"),
			Token: str(a, "token"), ValidateOnly: harnessOptBool(a, "validate_only")}, ro...))
	case "flows.push_results":
		result, err = nilIfEmpty(r.client.Flows.PushResults(ctx, str(a, "flow_id"), FlowPushResultsParams{StepID: str(a, "step_id")}, ro...))
	default:
		if result, err, handled = r.referralCodeStep(ctx, call, a, ro); handled {
			return result, err, handled
		}
		return r.creatorProgrammeStep(ctx, call, a, ro)
	}
	return result, err, handled
}
