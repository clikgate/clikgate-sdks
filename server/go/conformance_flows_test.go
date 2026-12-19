package clikgate

// The conformance runner's steps for flows, website messages, discount code lists and customer imports (suite
// flows_web_messages). conformance_harness_test.go runs them through resourceStep.

import (
	"context"
	"encoding/json"
)

func init() {
	for _, call := range []string{
		"flows.list", "flows.list_page", "flows.get", "flows.create", "flows.update", "flows.archive", "flows.check",
		"flows.publish", "flows.approve", "flows.reject", "flows.pause", "flows.resume", "flows.duplicate",
		"flows.versions", "flows.get_version", "flows.restore_version", "flows.add_people", "flows.add_segment",
		"flows.remove_people", "flows.remove_everyone", "flows.results", "flows.performance", "flows.ab_tests",
		"flows.ab_test_breakdown", "flows.pick_ab_test_winner", "flows.breakdown", "flows.export",
		"website_messages.list", "website_messages.list_page", "website_messages.get", "website_messages.create",
		"website_messages.update", "website_messages.archive", "website_messages.versions", "website_messages.checks",
		"website_messages.publish", "website_messages.approve", "website_messages.pause", "website_messages.end",
		"website_messages.duplicate", "website_messages.reject", "website_messages.pick_winner",
		"website_messages.results", "website_messages.ab_breakdown",
		"discount_code_lists.list", "discount_code_lists.get", "discount_code_lists.create",
		"discount_code_lists.update", "discount_code_lists.delete", "discount_code_lists.add_codes",
		"customer_imports.import_rows", "customer_imports.list", "customer_imports.get",
	} {
		harnessCalls[call] = true
	}
}

// paramsOf reads "params" as a map, or nil when absent.
func paramsOf(a map[string]any) map[string]any {
	q, _ := a["params"].(map[string]any)
	return q
}

// objectOf reads a map field (nil when absent, null or not a map).
func objectOf(a map[string]any, k string) map[string]any {
	m, _ := a[k].(map[string]any)
	return m
}

// periodOf reads from and to (nil when there are no params).
func periodOf(a map[string]any) *ReportPeriod {
	q := paramsOf(a)
	if q == nil {
		return nil
	}
	return &ReportPeriod{From: str(q, "from"), To: str(q, "to")}
}

// flowReportOf reads a flow report's params.
func flowReportOf(a map[string]any) *FlowReportParams {
	q := paramsOf(a)
	if q == nil {
		return nil
	}
	return &FlowReportParams{VersionID: str(q, "version_id"), From: str(q, "from"), To: str(q, "to")}
}

// harnessWebsiteMessage reads website message fields; other keys go to Extra.
func harnessWebsiteMessage(q map[string]any) *WebsiteMessageUpdateParams {
	if q == nil {
		return nil
	}
	p := &WebsiteMessageUpdateParams{}
	maps := map[string]*map[string]any{
		"content": &p.Content, "translations": &p.Translations, "placeholder_fallbacks": &p.PlaceholderFallbacks,
		"trigger": &p.Trigger, "audience": &p.Audience, "schedule": &p.Schedule, "limits": &p.Limits,
		"experiment": &p.Experiment,
	}
	texts := map[string]*string{"name": &p.Name, "format": &p.Format, "place_key": &p.PlaceKey, "default_language": &p.DefaultLanguage}
	for k, v := range q {
		switch {
		case maps[k] != nil && objectOf(q, k) != nil:
			*maps[k] = objectOf(q, k)
		case texts[k] != nil && str(q, k) != "":
			*texts[k] = str(q, k)
		case k == "show_on_checkout" && v != nil:
			b, _ := v.(bool)
			p.ShowOnCheckout = &b
		case k == "domains" && v != nil:
			p.Domains = stringList(v)
		default:
			if p.Extra == nil {
				p.Extra = Params{}
			}
			p.Extra[k] = v
		}
	}
	return p
}

// harnessImportRows reads customer import rows (wire maps).
func harnessImportRows(v any) ([]ImportRow, error) {
	list, _ := v.([]any)
	rows := make([]ImportRow, len(list))
	for i, item := range list {
		m, _ := item.(map[string]any)
		since, err := dateArg(m["customer_since"])
		if err != nil {
			return nil, err
		}
		row := ImportRow{CustomerID: str(m, "customer_id"), CustomerSince: since, Attributes: objectOf(m, "attributes")}
		if payments, ok := m["payments"].([]any); ok {
			for _, pv := range payments {
				pm, _ := pv.(map[string]any)
				paid, perr := dateArg(pm["paid_at"])
				if perr != nil {
					return nil, perr
				}
				n, _ := pm["amount_minor"].(json.Number)
				amount, _ := n.Int64()
				row.Payments = append(row.Payments, ImportPayment{AmountMinor: amount, Currency: str(pm, "currency"), PaidAt: paid})
			}
		}
		rows[i] = row
	}
	return rows, nil
}

// flowStep runs flows.*; anything else goes to messageStep.
func (r *run) flowStep(ctx context.Context, call string, a map[string]any, ro []RequestOption) (result any, err error, handled bool) {
	f := r.client.Flows
	id := str(a, "flow_id")
	handled = true
	switch call {
	case "flows.list", "flows.list_page":
		var p *FlowListParams
		if q := paramsOf(a); q != nil {
			p = &FlowListParams{Status: str(q, "status"), Q: str(q, "q"), From: str(q, "from"), To: str(q, "to"),
				Limit: intArg(q, "limit"), StartingAfter: str(q, "starting_after"), EndingBefore: str(q, "ending_before")}
		}
		if call == "flows.list" {
			result, err = itemsOf(ctx, f.List(p, ro...), a)
		} else {
			result, err = nilIfEmpty(f.ListPage(ctx, p, ro...))
		}
	case "flows.get":
		result, err = nilIfEmpty(f.Get(ctx, id, ro...))
	case "flows.create":
		var p *FlowCreateParams
		if q := paramsOf(a); q != nil {
			p = &FlowCreateParams{Name: str(q, "name"), Description: str(q, "description"),
				Definition: objectOf(q, "definition"), TemplateKey: str(q, "template_key")}
		}
		result, err = nilIfEmpty(f.Create(ctx, p, ro...))
	case "flows.update":
		var p *FlowUpdateParams
		if q := paramsOf(a); q != nil {
			p = &FlowUpdateParams{Name: str(q, "name"), Description: str(q, "description"),
				Definition: objectOf(q, "definition"), Canvas: objectOf(q, "canvas")}
		}
		result, err = nilIfEmpty(f.Update(ctx, id, p, ro...))
	case "flows.archive":
		result, err = nilIfEmpty(f.Archive(ctx, id, ro...))
	case "flows.check", "flows.publish":
		var p *FlowPublishParams
		if q := paramsOf(a); q != nil {
			p = &FlowPublishParams{MovePolicy: str(q, "move_policy"), Note: str(q, "note")}
		}
		if call == "flows.check" {
			result, err = nilIfEmpty(f.Check(ctx, id, p, ro...))
		} else {
			result, err = nilIfEmpty(f.Publish(ctx, id, p, ro...))
		}
	case "flows.approve":
		result, err = nilIfEmpty(f.Approve(ctx, id, ro...))
	case "flows.reject":
		result, err = nilIfEmpty(f.Reject(ctx, id, str(a, "reason"), ro...))
	case "flows.pause":
		result, err = nilIfEmpty(f.Pause(ctx, id, ro...))
	case "flows.resume":
		result, err = nilIfEmpty(f.Resume(ctx, id, ro...))
	case "flows.duplicate":
		result, err = nilIfEmpty(f.Duplicate(ctx, id, ro...))
	case "flows.versions":
		result, err = nilIfEmpty(f.Versions(ctx, id, ro...))
	case "flows.get_version":
		result, err = nilIfEmpty(f.GetVersion(ctx, id, str(a, "version_id"), ro...))
	case "flows.restore_version":
		result, err = nilIfEmpty(f.RestoreVersion(ctx, id, str(a, "version_id"), ro...))
	case "flows.add_people":
		result, err = nilIfEmpty(f.AddPeople(ctx, id, stringList(a["customer_ids"]), ro...))
	case "flows.add_segment":
		result, err = nilIfEmpty(f.AddSegment(ctx, id, str(a, "segment_id"), ro...))
	case "flows.remove_people":
		result, err = nilIfEmpty(f.RemovePeople(ctx, id, stringList(a["customer_ids"]), ro...))
	case "flows.remove_everyone":
		result, err = nilIfEmpty(f.RemoveEveryone(ctx, id, ro...))
	case "flows.results", "flows.performance":
		var p *FlowReportParams
		if q := paramsOf(a); q != nil {
			p = &FlowReportParams{VersionID: str(q, "version_id"), From: str(q, "from"), To: str(q, "to")}
		}
		if call == "flows.results" {
			result, err = nilIfEmpty(f.Results(ctx, id, p, ro...))
		} else {
			result, err = nilIfEmpty(f.Performance(ctx, id, p, ro...))
		}
	case "flows.ab_tests":
		result, err = nilIfEmpty(f.AbTestsWithOptions(ctx, id, flowReportOf(a), ro...))
	case "flows.ab_test_breakdown":
		result, err = nilIfEmpty(f.AbTestBreakdownWithOptions(ctx, id, str(a, "step_id"), str(a, "category"), AbTestBreakdownParams{VersionID: str(paramsOf(a), "version_id")}, ro...))
	case "flows.pick_ab_test_winner":
		result, err = nilIfEmpty(f.PickAbTestWinner(ctx, id, str(a, "step_id"), str(a, "path_key"), ro...))
	case "flows.breakdown":
		result, err = nilIfEmpty(f.BreakdownWithOptions(ctx, id, str(a, "category"), flowReportOf(a), ro...))
	case "flows.export":
		var p *FlowExportParams
		if q := paramsOf(a); q != nil {
			p = &FlowExportParams{Report: str(q, "report"), VersionID: str(q, "version_id"), From: str(q, "from"), To: str(q, "to")}
		}
		var text string
		if text, err = f.Export(ctx, id, p, ro...); err == nil {
			result = map[string]any{"value": text}
		}
	default:
		return r.messageStep(ctx, call, a, ro)
	}
	return result, err, handled
}

// messageStep runs website_messages.*, discount_code_lists.* and customer_imports.*.
func (r *run) messageStep(ctx context.Context, call string, a map[string]any, ro []RequestOption) (result any, err error, handled bool) {
	w := r.client.WebsiteMessages
	d := r.client.DiscountCodeLists
	id := str(a, "message_id")
	handled = true
	switch call {
	case "website_messages.list", "website_messages.list_page":
		var p *WebsiteMessageListParams
		if q := paramsOf(a); q != nil {
			p = &WebsiteMessageListParams{Status: str(q, "status"), Q: str(q, "q"), Limit: intArg(q, "limit"),
				StartingAfter: str(q, "starting_after"), EndingBefore: str(q, "ending_before")}
		}
		if call == "website_messages.list" {
			result, err = itemsOf(ctx, w.List(p, ro...), a)
		} else {
			result, err = nilIfEmpty(w.ListPage(ctx, p, ro...))
		}
	case "website_messages.get":
		result, err = nilIfEmpty(w.Get(ctx, id, ro...))
	case "website_messages.create":
		var p *WebsiteMessageCreateParams
		if q := paramsOf(a); q != nil {
			u := harnessWebsiteMessage(q)
			p = &WebsiteMessageCreateParams{Name: u.Name, Format: u.Format, PlaceKey: u.PlaceKey, Content: u.Content,
				Translations: u.Translations, DefaultLanguage: u.DefaultLanguage,
				PlaceholderFallbacks: u.PlaceholderFallbacks, Trigger: u.Trigger, Audience: u.Audience,
				Schedule: u.Schedule, Limits: u.Limits, Experiment: u.Experiment, ShowOnCheckout: u.ShowOnCheckout,
				Domains: u.Domains, Extra: u.Extra}
		}
		result, err = nilIfEmpty(w.Create(ctx, p, ro...))
	case "website_messages.update":
		result, err = nilIfEmpty(w.Update(ctx, id, harnessWebsiteMessage(paramsOf(a)), ro...))
	case "website_messages.archive":
		result, err = nilIfEmpty(w.Archive(ctx, id, ro...))
	case "website_messages.versions":
		result, err = nilIfEmpty(w.Versions(ctx, id, ro...))
	case "website_messages.checks":
		result, err = nilIfEmpty(w.Checks(ctx, id, ro...))
	case "website_messages.publish":
		result, err = nilIfEmpty(w.Publish(ctx, id, ro...))
	case "website_messages.approve":
		result, err = nilIfEmpty(w.Approve(ctx, id, ro...))
	case "website_messages.pause":
		result, err = nilIfEmpty(w.Pause(ctx, id, ro...))
	case "website_messages.end":
		result, err = nilIfEmpty(w.End(ctx, id, ro...))
	case "website_messages.duplicate":
		result, err = nilIfEmpty(w.Duplicate(ctx, id, ro...))
	case "website_messages.reject":
		result, err = nilIfEmpty(w.Reject(ctx, id, str(a, "reason"), ro...))
	case "website_messages.pick_winner":
		result, err = nilIfEmpty(w.PickWinner(ctx, id, str(a, "variant"), ro...))
	case "website_messages.results":
		result, err = nilIfEmpty(w.Results(ctx, id, periodOf(a), ro...))
	case "website_messages.ab_breakdown":
		result, err = nilIfEmpty(w.AbBreakdown(ctx, id, str(a, "category"), periodOf(a), ro...))
	case "discount_code_lists.list":
		result, err = nilIfEmpty(d.List(ctx, ro...))
	case "discount_code_lists.get":
		result, err = nilIfEmpty(d.Get(ctx, str(a, "list_id"), ro...))
	case "discount_code_lists.create", "discount_code_lists.update":
		q := paramsOf(a)
		var alert *int
		if _, ok := q["low_codes_alert"].(json.Number); ok {
			alert = Int(intArg(q, "low_codes_alert"))
		}
		if call == "discount_code_lists.create" {
			result, err = nilIfEmpty(d.Create(ctx, &DiscountCodeListCreateParams{Name: str(q, "name"), LowCodesAlert: alert}, ro...))
		} else {
			result, err = nilIfEmpty(d.Update(ctx, str(a, "list_id"), &DiscountCodeListUpdateParams{Name: str(q, "name"), LowCodesAlert: alert}, ro...))
		}
	case "discount_code_lists.delete":
		err = d.Delete(ctx, str(a, "list_id"), ro...)
	case "discount_code_lists.add_codes":
		result, err = nilIfEmpty(d.AddCodes(ctx, str(a, "list_id"), stringList(a["codes"]), ro...))
	case "customer_imports.import_rows":
		rows, rerr := harnessImportRows(a["rows"])
		if rerr != nil {
			return nil, rerr, true
		}
		result, err = nilIfEmpty(r.client.CustomerImports.ImportRows(ctx, rows, ro...))
	case "customer_imports.list":
		result, err = nilIfEmpty(r.client.CustomerImports.List(ctx, ro...))
	case "customer_imports.get":
		result, err = nilIfEmpty(r.client.CustomerImports.Get(ctx, str(a, "import_id"), ro...))
	default:
		return r.uninstallStep(ctx, call, a, ro)
	}
	return result, err, handled
}
