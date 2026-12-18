package main

// The calls of uninstalls reported by your server and server cart events (suites uninstall_reports and
// cart_events).

import (
	"context"

	clikgate "github.com/clikgate/clikgate-go"
)

// optBoolArg reads an optional boolean (nil when absent or null).
func optBoolArg(a map[string]any, k string) *bool {
	if v, ok := a[k].(bool); ok {
		return clikgate.Bool(v)
	}
	return nil
}

// pushItemsArg reads report_push_results items (wire maps) into PushResultItems.
func pushItemsArg(v any) ([]clikgate.PushResultItem, error) {
	list, _ := v.([]any)
	items := make([]clikgate.PushResultItem, len(list))
	for i, item := range list {
		m, ok := item.(map[string]any)
		if !ok {
			return nil, errArg("items")
		}
		at, err := dateArg("observed_at", m["observed_at"])
		if err != nil {
			return nil, err
		}
		items[i] = clikgate.PushResultItem{AppID: str(m, "app_id"), InstallationID: str(m, "installation_id"),
			Result: str(m, "result"), ObservedAt: at, Provider: str(m, "provider"), CheckRequestID: str(m, "check_request_id")}
	}
	return items, nil
}

// cartEventsArg reads carts.report_events events (wire maps) into CartEvents.
func cartEventsArg(v any) ([]clikgate.CartEvent, error) {
	list, _ := v.([]any)
	events := make([]clikgate.CartEvent, len(list))
	for i, item := range list {
		m, ok := item.(map[string]any)
		if !ok {
			return nil, errArg("events")
		}
		at, err := dateArg("occurred_at", m["occurred_at"])
		if err != nil {
			return nil, err
		}
		e := clikgate.CartEvent{EventID: str(m, "event_id"), Type: str(m, "type"), ProductID: str(m, "product_id"),
			Quantity: optIntArg(m, "quantity"), Currency: str(m, "currency"), OccurredAt: at}
		if has(m, "unit_amount_minor") && m["unit_amount_minor"] != nil {
			e.UnitAmountMinor = clikgate.Int64(intOf(m["unit_amount_minor"]))
		}
		events[i] = e
	}
	return events, nil
}

// uninstallStep runs installations.* and carts.report_events.
func (r *caseRun) uninstallStep(ctx context.Context, call string, a map[string]any) (result any, err error, handled bool) {
	in := r.client.Installations
	ro := reqOpts(a)
	handled = true
	switch call {
	case "installations.report_uninstalled", "installations.report_still_installed", "installations.report_no_push_token":
		at, derr := dateArg("observed_at", a["observed_at"])
		if derr != nil {
			return nil, derr, true
		}
		p := clikgate.ReportPushResultParams{AppID: str(a, "app_id"), ObservedAt: at, Provider: str(a, "provider"),
			CheckRequestID: str(a, "check_request_id")}
		id := str(a, "installation_id")
		switch call {
		case "installations.report_uninstalled":
			result, err = model(in.ReportUninstalled(ctx, id, p, ro...))
		case "installations.report_still_installed":
			result, err = model(in.ReportStillInstalled(ctx, id, p, ro...))
		default:
			result, err = model(in.ReportNoPushToken(ctx, id, p, ro...))
		}
	case "installations.report_push_results":
		items, ierr := pushItemsArg(a["items"])
		if ierr != nil {
			return nil, ierr, true
		}
		result, err = model(in.ReportPushResults(ctx, items, ro...))
	case "installations.get_check_request":
		result, err = model(in.GetCheckRequest(ctx, str(a, "request_id"), ro...))
	case "installations.get_uninstall_tracking":
		result, err = model(in.GetUninstallTracking(ctx, str(a, "app_id"), ro...))
	case "installations.update_uninstall_tracking":
		result, err = model(in.UpdateUninstallTracking(ctx, str(a, "app_id"), clikgate.UpdateUninstallTrackingParams{
			Enabled: optBoolArg(a, "enabled"), ServerReports: optBoolArg(a, "server_reports"),
			ServerCheckRequests: optBoolArg(a, "server_check_requests"), ClikgatePush: str(a, "clikgate_push"),
		}, ro...))
	case "installations.push_result_from_apns":
		result = map[string]any{"value": clikgate.PushResultFromAPNs(intArg(a, "status"), a["body"])}
	case "installations.push_result_from_fcm":
		result = map[string]any{"value": clikgate.PushResultFromFCM(a["error"])}
	case "carts.report_events":
		events, eerr := cartEventsArg(a["events"])
		if eerr != nil {
			return nil, eerr, true
		}
		result, err = model(r.client.Carts.ReportEvents(ctx, clikgate.ReportCartEventsParams{CustomerID: str(a, "customer_id"),
			ClickID: str(a, "click_id"), Consent: mapArg(a, "consent"), Events: events}, ro...))
	default:
		handled = false
	}
	return result, err, handled
}
