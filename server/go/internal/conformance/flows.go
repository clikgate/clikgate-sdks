package main

// The calls of flows, website messages, discount code lists and customer imports (suite flows_web_messages).

import (
	"context"
	"encoding/json"

	clikgate "github.com/clikgate/clikgate-go"
)

// optParams reads "params" as a map, or nil when absent (so the runner passes a nil params pointer).
func optParams(a map[string]any) map[string]any {
	q, _ := a["params"].(map[string]any)
	return q
}

// mapArg reads a map field (nil when absent, null or not a map).
func mapArg(a map[string]any, k string) map[string]any {
	m, _ := a[k].(map[string]any)
	return m
}

// optIntArg reads an optional integer (nil when absent or null).
func optIntArg(a map[string]any, k string) *int {
	if _, ok := a[k].(json.Number); !ok {
		return nil
	}
	n := intArg(a, k)
	return &n
}

// periodArg reads from and to into a ReportPeriod (nil when there are no params).
func periodArg(a map[string]any) *clikgate.ReportPeriod {
	q := optParams(a)
	if q == nil {
		return nil
	}
	return &clikgate.ReportPeriod{From: str(q, "from"), To: str(q, "to")}
}

// flowReportArg reads a flow report's params.
func flowReportArg(a map[string]any) *clikgate.FlowReportParams {
	q := optParams(a)
	if q == nil {
		return nil
	}
	return &clikgate.FlowReportParams{VersionID: str(q, "version_id"), From: str(q, "from"), To: str(q, "to")}
}

// flowListArg reads flows.list params.
func flowListArg(a map[string]any) *clikgate.FlowListParams {
	q := optParams(a)
	if q == nil {
		return nil
	}
	return &clikgate.FlowListParams{Status: str(q, "status"), Q: str(q, "q"), From: str(q, "from"), To: str(q, "to"),
		Limit: intArg(q, "limit"), StartingAfter: str(q, "starting_after"), EndingBefore: str(q, "ending_before")}
}

// websiteMessageUpdateArg reads website message fields; keys the struct doesn't name go to Extra.
func websiteMessageUpdateArg(q map[string]any) *clikgate.WebsiteMessageUpdateParams {
	if q == nil {
		return nil
	}
	p := &clikgate.WebsiteMessageUpdateParams{}
	maps := map[string]*map[string]any{
		"content": &p.Content, "translations": &p.Translations, "placeholder_fallbacks": &p.PlaceholderFallbacks,
		"trigger": &p.Trigger, "audience": &p.Audience, "schedule": &p.Schedule, "limits": &p.Limits,
		"experiment": &p.Experiment,
	}
	texts := map[string]*string{"name": &p.Name, "format": &p.Format, "place_key": &p.PlaceKey, "default_language": &p.DefaultLanguage}
	for k, v := range q {
		switch {
		case maps[k] != nil && mapArg(q, k) != nil:
			*maps[k] = mapArg(q, k)
		case texts[k] != nil && v != nil && str(q, k) != "":
			*texts[k] = str(q, k)
		case k == "show_on_checkout" && v != nil:
			b, _ := v.(bool)
			p.ShowOnCheckout = &b
		case k == "domains" && v != nil:
			p.Domains = stringList(v)
		default:
			if p.Extra == nil {
				p.Extra = clikgate.Params{}
			}
			p.Extra[k] = v
		}
	}
	return p
}

// websiteMessageCreateArg reads website_messages.create params.
func websiteMessageCreateArg(q map[string]any) *clikgate.WebsiteMessageCreateParams {
	if q == nil {
		return nil
	}
	rest := map[string]any{}
	for k, v := range q {
		if k != "template_id" && k != "design_mode" {
			rest[k] = v
		}
	}
	u := websiteMessageUpdateArg(rest)
	return &clikgate.WebsiteMessageCreateParams{Name: u.Name, Format: u.Format, PlaceKey: u.PlaceKey, Content: u.Content,
		Translations: u.Translations, DefaultLanguage: u.DefaultLanguage, PlaceholderFallbacks: u.PlaceholderFallbacks,
		Trigger: u.Trigger, Audience: u.Audience, Schedule: u.Schedule, Limits: u.Limits, Experiment: u.Experiment,
		ShowOnCheckout: u.ShowOnCheckout, Domains: u.Domains, TemplateID: str(q, "template_id"),
		DesignMode: str(q, "design_mode"), Extra: u.Extra}
}

// importRowsArg reads customer import rows (wire maps) into ImportRows.
func importRowsArg(v any) ([]clikgate.ImportRow, error) {
	list, _ := v.([]any)
	rows := make([]clikgate.ImportRow, len(list))
	for i, item := range list {
		m, ok := item.(map[string]any)
		if !ok {
			return nil, errArg("rows")
		}
		since, err := dateArg("customer_since", m["customer_since"])
		if err != nil {
			return nil, err
		}
		row := clikgate.ImportRow{CustomerID: str(m, "customer_id"), CustomerSince: since, Attributes: mapArg(m, "attributes")}
		if payments, ok := m["payments"].([]any); ok {
			row.Payments = make([]clikgate.ImportPayment, len(payments))
			for j, pv := range payments {
				pm, _ := pv.(map[string]any)
				paid, perr := dateArg("paid_at", pm["paid_at"])
				if perr != nil {
					return nil, perr
				}
				row.Payments[j] = clikgate.ImportPayment{AmountMinor: intOf(pm["amount_minor"]), Currency: str(pm, "currency"), PaidAt: paid}
			}
		}
		rows[i] = row
	}
	return rows, nil
}

// flowStep runs flows.*, website_messages.*, discount_code_lists.* and customer_imports.*.
func (r *caseRun) flowStep(ctx context.Context, call string, a map[string]any) (result any, err error, handled bool) {
	if result, err, handled = r.flowsCall(ctx, call, a); handled {
		return result, err, true
	}
	return r.messagesCall(ctx, call, a)
}

// flowsCall runs flows.*.
func (r *caseRun) flowsCall(ctx context.Context, call string, a map[string]any) (result any, err error, handled bool) {
	f := r.client.Flows
	ro := reqOpts(a)
	id := str(a, "flow_id")
	handled = true
	switch call {
	case "flows.list":
		result, err = items(ctx, f.List(flowListArg(a), ro...), a)
	case "flows.list_page":
		result, err = model(f.ListPage(ctx, flowListArg(a), ro...))
	case "flows.get":
		result, err = model(f.Get(ctx, id, ro...))
	case "flows.create":
		var p *clikgate.FlowCreateParams
		if q := optParams(a); q != nil {
			p = &clikgate.FlowCreateParams{Name: str(q, "name"), Description: str(q, "description"),
				Definition: mapArg(q, "definition"), TemplateKey: str(q, "template_key")}
		}
		result, err = model(f.Create(ctx, p, ro...))
	case "flows.update":
		var p *clikgate.FlowUpdateParams
		if q := optParams(a); q != nil {
			p = &clikgate.FlowUpdateParams{Name: str(q, "name"), Description: str(q, "description"),
				Definition: mapArg(q, "definition"), Canvas: mapArg(q, "canvas")}
		}
		result, err = model(f.Update(ctx, id, p, ro...))
	case "flows.archive":
		result, err = model(f.Archive(ctx, id, ro...))
	case "flows.check", "flows.publish":
		var p *clikgate.FlowPublishParams
		if q := optParams(a); q != nil {
			p = &clikgate.FlowPublishParams{MovePolicy: str(q, "move_policy"), Note: str(q, "note")}
		}
		if call == "flows.check" {
			result, err = model(f.Check(ctx, id, p, ro...))
		} else {
			result, err = model(f.Publish(ctx, id, p, ro...))
		}
	case "flows.approve":
		result, err = model(f.Approve(ctx, id, ro...))
	case "flows.reject":
		result, err = model(f.Reject(ctx, id, str(a, "reason"), ro...))
	case "flows.pause":
		result, err = model(f.Pause(ctx, id, ro...))
	case "flows.resume":
		result, err = model(f.Resume(ctx, id, ro...))
	case "flows.duplicate":
		result, err = model(f.Duplicate(ctx, id, ro...))
	case "flows.versions":
		result, err = model(f.Versions(ctx, id, ro...))
	case "flows.get_version":
		result, err = model(f.GetVersion(ctx, id, str(a, "version_id"), ro...))
	case "flows.restore_version":
		result, err = model(f.RestoreVersion(ctx, id, str(a, "version_id"), ro...))
	case "flows.add_people":
		result, err = model(f.AddPeople(ctx, id, stringList(a["customer_ids"]), ro...))
	case "flows.add_segment":
		result, err = model(f.AddSegment(ctx, id, str(a, "segment_id"), ro...))
	case "flows.remove_people":
		result, err = model(f.RemovePeople(ctx, id, stringList(a["customer_ids"]), ro...))
	case "flows.remove_everyone":
		result, err = model(f.RemoveEveryone(ctx, id, ro...))
	case "flows.results", "flows.performance":
		var p *clikgate.FlowReportParams
		if q := optParams(a); q != nil {
			p = &clikgate.FlowReportParams{VersionID: str(q, "version_id"), From: str(q, "from"), To: str(q, "to")}
		}
		if call == "flows.results" {
			result, err = model(f.Results(ctx, id, p, ro...))
		} else {
			result, err = model(f.Performance(ctx, id, p, ro...))
		}
	case "flows.ab_tests":
		result, err = model(f.AbTestsWithOptions(ctx, id, flowReportArg(a), ro...))
	case "flows.ab_test_breakdown":
		result, err = model(f.AbTestBreakdownWithOptions(ctx, id, str(a, "step_id"), str(a, "category"), clikgate.AbTestBreakdownParams{VersionID: str(optParams(a), "version_id")}, ro...))
	case "flows.pick_ab_test_winner":
		result, err = model(f.PickAbTestWinner(ctx, id, str(a, "step_id"), str(a, "path_key"), ro...))
	case "flows.breakdown":
		result, err = model(f.BreakdownWithOptions(ctx, id, str(a, "category"), flowReportArg(a), ro...))
	case "flows.export":
		var p *clikgate.FlowExportParams
		if q := optParams(a); q != nil {
			p = &clikgate.FlowExportParams{Report: str(q, "report"), VersionID: str(q, "version_id"), From: str(q, "from"), To: str(q, "to")}
		}
		var text string
		if text, err = f.Export(ctx, id, p, ro...); err == nil {
			result = map[string]any{"value": text}
		}
	default:
		handled = false
	}
	return result, err, handled
}

// messagesCall runs website_messages.*, discount_code_lists.* and customer_imports.*.
func (r *caseRun) messagesCall(ctx context.Context, call string, a map[string]any) (result any, err error, handled bool) {
	w := r.client.WebsiteMessages
	d := r.client.DiscountCodeLists
	ro := reqOpts(a)
	id := str(a, "message_id")
	handled = true
	switch call {
	case "website_messages.list", "website_messages.list_page":
		var p *clikgate.WebsiteMessageListParams
		if q := optParams(a); q != nil {
			p = &clikgate.WebsiteMessageListParams{Status: str(q, "status"), Q: str(q, "q"), Limit: intArg(q, "limit"),
				StartingAfter: str(q, "starting_after"), EndingBefore: str(q, "ending_before")}
		}
		if call == "website_messages.list" {
			result, err = items(ctx, w.List(p, ro...), a)
		} else {
			result, err = model(w.ListPage(ctx, p, ro...))
		}
	case "website_messages.get":
		result, err = model(w.Get(ctx, id, ro...))
	case "website_messages.create":
		result, err = model(w.Create(ctx, websiteMessageCreateArg(optParams(a)), ro...))
	case "website_messages.update":
		result, err = model(w.Update(ctx, id, websiteMessageUpdateArg(optParams(a)), ro...))
	case "website_messages.archive":
		result, err = model(w.Archive(ctx, id, ro...))
	case "website_messages.versions":
		result, err = model(w.Versions(ctx, id, ro...))
	case "website_messages.checks":
		result, err = model(w.Checks(ctx, id, ro...))
	case "website_messages.publish":
		result, err = model(w.Publish(ctx, id, ro...))
	case "website_messages.approve":
		result, err = model(w.Approve(ctx, id, ro...))
	case "website_messages.pause":
		result, err = model(w.Pause(ctx, id, ro...))
	case "website_messages.end":
		result, err = model(w.End(ctx, id, ro...))
	case "website_messages.duplicate":
		result, err = model(w.Duplicate(ctx, id, ro...))
	case "website_messages.reject":
		result, err = model(w.Reject(ctx, id, str(a, "reason"), ro...))
	case "website_messages.pick_winner":
		result, err = model(w.PickWinner(ctx, id, str(a, "variant"), ro...))
	case "website_messages.results":
		result, err = model(w.Results(ctx, id, periodArg(a), ro...))
	case "website_messages.ab_breakdown":
		result, err = model(w.AbBreakdown(ctx, id, str(a, "category"), periodArg(a), ro...))
	case "discount_code_lists.list":
		result, err = model(d.List(ctx, ro...))
	case "discount_code_lists.get":
		result, err = model(d.Get(ctx, str(a, "list_id"), ro...))
	case "discount_code_lists.create":
		var p *clikgate.DiscountCodeListCreateParams
		if q := optParams(a); q != nil {
			p = &clikgate.DiscountCodeListCreateParams{Name: str(q, "name"), LowCodesAlert: optIntArg(q, "low_codes_alert")}
		}
		result, err = model(d.Create(ctx, p, ro...))
	case "discount_code_lists.update":
		var p *clikgate.DiscountCodeListUpdateParams
		if q := optParams(a); q != nil {
			p = &clikgate.DiscountCodeListUpdateParams{Name: str(q, "name"), LowCodesAlert: optIntArg(q, "low_codes_alert")}
		}
		result, err = model(d.Update(ctx, str(a, "list_id"), p, ro...))
	case "discount_code_lists.delete":
		err = d.Delete(ctx, str(a, "list_id"), ro...)
	case "discount_code_lists.add_codes":
		result, err = model(d.AddCodes(ctx, str(a, "list_id"), stringList(a["codes"]), ro...))
	case "customer_imports.import_rows":
		rows, rerr := importRowsArg(a["rows"])
		if rerr != nil {
			return nil, rerr, true
		}
		result, err = model(r.client.CustomerImports.ImportRows(ctx, rows, ro...))
	case "customer_imports.list":
		result, err = model(r.client.CustomerImports.List(ctx, ro...))
	case "customer_imports.get":
		result, err = model(r.client.CustomerImports.Get(ctx, str(a, "import_id"), ro...))
	default:
		handled = false
	}
	return result, err, handled
}
