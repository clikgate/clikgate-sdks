package clikgate

// The conformance runner's steps for uninstalls reported by your server and server cart events (suites
// uninstall_reports and cart_events). conformance_harness_test.go runs them through resourceStep.

import (
	"context"
	"encoding/json"
)

func init() {
	for _, call := range []string{
		"installations.report_uninstalled", "installations.report_still_installed", "installations.report_no_push_token",
		"installations.report_push_results", "installations.get_check_request", "installations.push_result_from_apns",
		"installations.push_result_from_fcm", "carts.report_events", "installations.get_uninstall_tracking",
		"installations.update_uninstall_tracking",
	} {
		harnessCalls[call] = true
	}
}

// harnessOptInt reads an optional integer (nil when absent or null).
func harnessOptInt(a map[string]any, k string) *int {
	if _, ok := a[k].(json.Number); !ok {
		return nil
	}
	return Int(intArg(a, k))
}

// harnessOptBool reads an optional boolean (nil when absent or null).
func harnessOptBool(a map[string]any, k string) *bool {
	if v, ok := a[k].(bool); ok {
		return Bool(v)
	}
	return nil
}

// harnessPushItems reads report_push_results items (wire maps).
func harnessPushItems(v any) ([]PushResultItem, error) {
	list, _ := v.([]any)
	items := make([]PushResultItem, len(list))
	for i, item := range list {
		m, _ := item.(map[string]any)
		at, err := dateArg(m["observed_at"])
		if err != nil {
			return nil, err
		}
		items[i] = PushResultItem{AppID: str(m, "app_id"), InstallationID: str(m, "installation_id"), Result: str(m, "result"),
			ObservedAt: at, Provider: str(m, "provider"), CheckRequestID: str(m, "check_request_id")}
	}
	return items, nil
}

// harnessCartEvents reads carts.report_events events (wire maps).
func harnessCartEvents(v any) ([]CartEvent, error) {
	list, _ := v.([]any)
	events := make([]CartEvent, len(list))
	for i, item := range list {
		m, _ := item.(map[string]any)
		at, err := dateArg(m["occurred_at"])
		if err != nil {
			return nil, err
		}
		e := CartEvent{EventID: str(m, "event_id"), Type: str(m, "type"), ProductID: str(m, "product_id"),
			Quantity: harnessOptInt(m, "quantity"), Currency: str(m, "currency"), OccurredAt: at}
		if n, ok := m["unit_amount_minor"].(json.Number); ok {
			amount, _ := n.Int64()
			e.UnitAmountMinor = Int64(amount)
		}
		events[i] = e
	}
	return events, nil
}

// uninstallStep runs installations.* and carts.report_events.
func (r *run) uninstallStep(ctx context.Context, call string, a map[string]any, ro []RequestOption) (result any, err error, handled bool) {
	in := r.client.Installations
	handled = true
	switch call {
	case "installations.report_uninstalled", "installations.report_still_installed", "installations.report_no_push_token":
		at, derr := dateArg(a["observed_at"])
		if derr != nil {
			return nil, derr, true
		}
		p := ReportPushResultParams{AppID: str(a, "app_id"), ObservedAt: at, Provider: str(a, "provider"), CheckRequestID: str(a, "check_request_id")}
		id := str(a, "installation_id")
		switch call {
		case "installations.report_uninstalled":
			result, err = nilIfEmpty(in.ReportUninstalled(ctx, id, p, ro...))
		case "installations.report_still_installed":
			result, err = nilIfEmpty(in.ReportStillInstalled(ctx, id, p, ro...))
		default:
			result, err = nilIfEmpty(in.ReportNoPushToken(ctx, id, p, ro...))
		}
	case "installations.report_push_results":
		items, ierr := harnessPushItems(a["items"])
		if ierr != nil {
			return nil, ierr, true
		}
		result, err = nilIfEmpty(in.ReportPushResults(ctx, items, ro...))
	case "installations.get_check_request":
		result, err = nilIfEmpty(in.GetCheckRequest(ctx, str(a, "request_id"), ro...))
	case "installations.get_uninstall_tracking":
		result, err = nilIfEmpty(in.GetUninstallTracking(ctx, str(a, "app_id"), ro...))
	case "installations.update_uninstall_tracking":
		result, err = nilIfEmpty(in.UpdateUninstallTracking(ctx, str(a, "app_id"), UpdateUninstallTrackingParams{
			Enabled: harnessOptBool(a, "enabled"), ServerReports: harnessOptBool(a, "server_reports"),
			ServerCheckRequests: harnessOptBool(a, "server_check_requests"), ClikgatePush: str(a, "clikgate_push"),
		}, ro...))
	case "installations.push_result_from_apns":
		result = map[string]any{"value": PushResultFromAPNs(intArg(a, "status"), a["body"])}
	case "installations.push_result_from_fcm":
		result = map[string]any{"value": PushResultFromFCM(a["error"])}
	case "carts.report_events":
		events, eerr := harnessCartEvents(a["events"])
		if eerr != nil {
			return nil, eerr, true
		}
		result, err = nilIfEmpty(r.client.Carts.ReportEvents(ctx, ReportCartEventsParams{CustomerID: str(a, "customer_id"),
			ClickID: str(a, "click_id"), Consent: objectOf(a, "consent"), Events: events}, ro...))
	default:
		return r.pushStep(ctx, call, a, ro)
	}
	return result, err, handled
}
