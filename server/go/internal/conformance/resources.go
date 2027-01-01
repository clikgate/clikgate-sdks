package main

// The resource calls: links, clicks, payments, referrals, privacy, people, installs, codes, customers and
// segments (flows, website messages, discount code lists and customer imports are in flows.go; installations and
// carts in uninstalls.go; push sent by Clikgate in push.go; custom referral codes in referral_codes.go; the creator programme in creator_programme.go).

import (
	"context"
	"encoding/json"
	"fmt"

	clikgate "github.com/clikgate/clikgate-go"
)

// items collects an iterator into the suite's {"items": [...]} shape; max_items stops it early.
func items[T any](ctx context.Context, it *clikgate.Iter[T], a map[string]any) (any, error) {
	list, err := it.Collect(ctx, intArg(a, "max_items"))
	if err != nil {
		return nil, err
	}
	out := make([]any, len(list))
	for i, v := range list {
		out[i] = v
	}
	return map[string]any{"items": out}, nil
}

// paramsMap reads a "params" object of plain fields ({} when absent).
func paramsMap(a map[string]any) map[string]any {
	q, _ := a["params"].(map[string]any)
	if q == nil {
		q = map[string]any{}
	}
	return q
}

// resourceStep runs the resource calls; handled is false for a call it doesn't know.
func (r *caseRun) resourceStep(ctx context.Context, call string, a map[string]any) (result any, err error, handled bool) {
	if result, err, handled = r.linkStep(ctx, call, a); handled {
		return result, err, true
	}
	if result, err, handled = r.paymentStep(ctx, call, a); handled {
		return result, err, true
	}
	if result, err, handled = r.referralStep(ctx, call, a); handled {
		return result, err, true
	}
	if result, err, handled = r.flowStep(ctx, call, a); handled {
		return result, err, true
	}
	if result, err, handled = r.referralCodeStep(ctx, call, a); handled {
		return result, err, true
	}
	if result, err, handled = r.creatorProgrammeStep(ctx, call, a); handled {
		return result, err, true
	}
	if result, err, handled = r.uninstallStep(ctx, call, a); handled {
		return result, err, true
	}
	if result, err, handled = r.pushStep(ctx, call, a); handled {
		return result, err, true
	}
	return r.peopleStep(ctx, call, a)
}

// linkStep runs links.* and clicks.get.
func (r *caseRun) linkStep(ctx context.Context, call string, a map[string]any) (result any, err error, handled bool) {
	c := r.client
	ro := reqOpts(a)
	handled = true
	switch call {
	case "links.create", "links.update", "links.list", "links.list_page":
		p, perr := paramsArg("params", a["params"])
		if perr != nil {
			return nil, perr, true
		}
		if p == nil {
			p = clikgate.Params{}
		}
		switch call {
		case "links.create":
			result, err = model(c.Links.Create(ctx, p, ro...))
		case "links.update":
			result, err = model(c.Links.Update(ctx, str(a, "id"), p, ro...))
		case "links.list":
			result, err = items(ctx, c.Links.List(p, ro...), a)
		default:
			result, err = model(c.Links.ListPage(ctx, p, ro...))
		}
	case "links.get":
		result, err = model(c.Links.Get(ctx, str(a, "id"), ro...))
	case "links.qr":
		qr, qerr := c.Links.QR(ctx, str(a, "id"), clikgate.QROptions{Format: str(a, "format"), Size: intArg(a, "size"),
			Margin: intArg(a, "margin"), Dark: str(a, "dark"), Light: str(a, "light")}, ro...)
		if qerr != nil {
			return nil, qerr, true
		}
		result = map[string]any{"content_type": qr.ContentType, "bytes_length": len(qr.Data)}
	case "links.archive":
		result, err = model(c.Links.Archive(ctx, str(a, "id"), ro...))
	case "links.get_by_reference":
		result, err = model(c.Links.GetByReference(ctx, str(a, "reference"), ro...))
	case "links.pause":
		result, err = model(c.Links.Pause(ctx, str(a, "id"), ro...))
	case "links.resume":
		result, err = model(c.Links.Resume(ctx, str(a, "id"), ro...))
	case "clicks.get":
		result, err = model(c.Clicks.Get(ctx, str(a, "id"), ro...))
	default:
		handled = false
	}
	return result, err, handled
}

// paymentStep runs payments.confirm, payments.from and payments.build.
func (r *caseRun) paymentStep(ctx context.Context, call string, a map[string]any) (result any, err error, handled bool) {
	c := r.client
	ro := reqOpts(a)
	switch call {
	case "payments.confirm":
		p, perr := confirmParamsArg(a)
		if perr != nil {
			return nil, perr, true
		}
		result, err = model(c.Payments.Confirm(ctx, p, ro...))
		return result, err, true
	case "payments.from", "payments.build":
	default:
		return nil, nil, false
	}
	o := clikgate.PaymentHelperOptions{Goal: str(a, "goal"), ClickID: str(a, "click_id"), CustomerID: str(a, "customer_id")}
	resp := a["response"]
	send := call == "payments.from"
	var body clikgate.Params
	switch str(a, "gateway") {
	case "paystack":
		if send {
			result, err = model(c.Payments.FromPaystack(ctx, resp, o, ro...))
		} else {
			body = c.Payments.BuildFromPaystack(resp, o)
		}
	case "flutterwave":
		if send {
			result, err = model(c.Payments.FromFlutterwave(ctx, resp, o, ro...))
		} else {
			body = c.Payments.BuildFromFlutterwave(resp, o)
		}
	case "monnify":
		if send {
			result, err = model(c.Payments.FromMonnify(ctx, resp, o, ro...))
		} else {
			body = c.Payments.BuildFromMonnify(resp, o)
		}
	case "stripe":
		if send {
			result, err = model(c.Payments.FromStripe(ctx, resp, o, ro...))
		} else {
			body = c.Payments.BuildFromStripe(resp, o)
		}
	default:
		return nil, fmt.Errorf("runner: unknown gateway %q", str(a, "gateway")), true
	}
	if !send {
		if body == nil {
			result = map[string]any{"value": nil}
		} else {
			result = map[string]any{"value": body}
		}
	}
	return result, err, true
}

// confirmParamsArg reads the payments.confirm arguments.
func confirmParamsArg(a map[string]any) (clikgate.PaymentConfirmParams, error) {
	var p clikgate.PaymentConfirmParams
	if err := stringFields(a, "provider", "reference", "status", "currency", "click_id", "goal", "customer_id"); err != nil {
		return p, err
	}
	p.Provider = clikgate.Provider(str(a, "provider"))
	p.Reference = str(a, "reference")
	p.Status = clikgate.PaymentStatus(str(a, "status"))
	p.Currency = str(a, "currency")
	p.ClickID = str(a, "click_id")
	p.Goal = str(a, "goal")
	p.CustomerID = str(a, "customer_id")
	var err error
	if p.Amount, err = moneyArg("amount", a["amount"]); err != nil {
		return p, err
	}
	if v, ok := a["amount_minor"]; ok && v != nil {
		n, isNumber := v.(json.Number)
		if !isNumber {
			return p, errArg("amount_minor")
		}
		minor, nerr := n.Int64()
		if nerr != nil {
			return p, errArg("amount_minor")
		}
		p.AmountMinor = &minor
	}
	if p.OccurredAt, err = dateArg("occurred_at", a["occurred_at"]); err != nil {
		return p, err
	}
	if v, ok := a["aliases"]; ok && v != nil {
		list, isList := v.([]any)
		if !isList {
			return p, errArg("aliases")
		}
		p.Aliases = make([]string, len(list))
		for i, item := range list {
			s, isText := item.(string)
			if !isText {
				return p, errArg("aliases")
			}
			p.Aliases[i] = s
		}
	}
	if b, ok := a["test"].(bool); ok {
		p.Test = &b
	}
	if has(a, "extra") {
		extra, xerr := paramsArg("extra", a["extra"])
		if xerr != nil {
			return p, xerr
		}
		p.Extra = extra
	}
	return p, nil
}

// referralStep runs referrals.*.
func (r *caseRun) referralStep(ctx context.Context, call string, a map[string]any) (result any, err error, handled bool) {
	c := r.client
	ro := reqOpts(a)
	handled = true
	switch call {
	case "referrals.get_or_create_referrer", "referrals.get_or_create_default_referrer":
		p := clikgate.GetOrCreateReferrerParams{CustomerID: str(a, "customer_id"), AppID: optString(a, "app_id"),
			DisplayName: str(a, "display_name"), Code: str(a, "code"), ExternalCode: str(a, "external_code")}
		if call == "referrals.get_or_create_referrer" {
			result, err = model(c.Referrals.GetOrCreateReferrer(ctx, str(a, "program_id"), p, ro...))
		} else {
			result, err = model(c.Referrals.GetOrCreateDefaultReferrer(ctx, p, ro...))
		}
	case "referrals.pause_program":
		result, err = model(c.Referrals.PauseProgram(ctx, str(a, "id"), ro...))
	case "referrals.resume_program":
		result, err = model(c.Referrals.ResumeProgram(ctx, str(a, "id"), ro...))
	case "referrals.archive_program":
		result, err = model(c.Referrals.ArchiveProgram(ctx, str(a, "id"), ro...))
	case "referrals.restore_program":
		result, err = model(c.Referrals.RestoreProgram(ctx, str(a, "id"), ro...))
	case "referrals.make_default_program":
		result, err = model(c.Referrals.MakeDefaultProgram(ctx, str(a, "id"), str(a, "app_id"), ro...))
	case "referrals.get_referrer":
		result, err = model(c.Referrals.GetReferrer(ctx, str(a, "id"), ro...))
	case "referrals.find_referrer":
		result, err = model(c.Referrals.FindReferrer(ctx, str(a, "program_id"),
			clikgate.FindReferrerParams{CustomerID: str(a, "customer_id"), Code: str(a, "code")}, ro...))
	case "referrals.get":
		result, err = model(c.Referrals.Get(ctx, str(a, "id"), ro...))
	case "referrals.list", "referrals.list_page":
		q := paramsMap(a)
		from, ferr := dateArg("from", q["from"])
		if ferr != nil {
			return nil, ferr, true
		}
		to, terr := dateArg("to", q["to"])
		if terr != nil {
			return nil, terr, true
		}
		p := clikgate.ReferralListParams{ProgramID: str(q, "program_id"), ReferrerID: str(q, "referrer_id"),
			RefereeCustomerID: str(q, "referee_customer_id"), Status: str(q, "status"), From: from, To: to,
			Limit: intArg(q, "limit"), StartingAfter: str(q, "starting_after"), EndingBefore: str(q, "ending_before")}
		if call == "referrals.list" {
			result, err = items(ctx, c.Referrals.List(p, ro...), a)
		} else {
			result, err = model(c.Referrals.ListPage(ctx, p, ro...))
		}
	case "referrals.qualify":
		result, err = model(c.Referrals.Qualify(ctx, str(a, "id"), str(a, "reason"), ro...))
	case "referrals.disqualify":
		result, err = model(c.Referrals.Disqualify(ctx, str(a, "id"), str(a, "reason"), ro...))
	case "referrals.complete_step":
		at, derr := dateArg("occurred_at", a["occurred_at"])
		if derr != nil {
			return nil, derr, true
		}
		value, merr := moneyArg("value", a["value"])
		if merr != nil {
			return nil, merr, true
		}
		result, err = model(c.Referrals.CompleteStep(ctx, str(a, "id"), clikgate.CompleteStepParams{Goal: str(a, "goal"),
			OccurredAt: at, Value: value, Currency: str(a, "currency")}, ro...))
	case "referrals.import_referrers":
		list, _ := a["rows"].([]any)
		rows := make([]clikgate.ReferrerImportRow, len(list))
		for i, item := range list {
			m, _ := item.(map[string]any)
			rows[i] = clikgate.ReferrerImportRow{CustomerID: str(m, "customer_id"), ExternalCode: str(m, "external_code"),
				DisplayName: str(m, "display_name")}
		}
		jobs, jerr := c.Referrals.ImportReferrers(ctx, str(a, "program_id"), rows, ro...)
		if jerr != nil {
			return nil, jerr, true
		}
		out := make([]any, len(jobs))
		for i, j := range jobs {
			out[i] = j
		}
		result = out
	case "referrals.block_referrer":
		result, err = model(c.Referrals.BlockReferrer(ctx, str(a, "id"), str(a, "reason"), ro...))
	case "referrals.unblock_referrer":
		result, err = model(c.Referrals.UnblockReferrer(ctx, str(a, "id"), ro...))
	case "referrals.update_referrer":
		p := clikgate.UpdateReferrerParams{DisplayName: str(a, "display_name"), ExternalCode: str(a, "external_code")}
		if m, ok := a["attributes"].(map[string]any); ok {
			p.Attributes = m
		}
		// A null argument is an explicit "clear this field".
		p.ClearDisplayName = has(a, "display_name") && a["display_name"] == nil
		p.ClearExternalCode = has(a, "external_code") && a["external_code"] == nil
		p.ClearAttributes = has(a, "attributes") && a["attributes"] == nil
		result, err = model(c.Referrals.UpdateReferrer(ctx, str(a, "id"), p, ro...))
	default:
		handled = false
	}
	return result, err, handled
}

// peopleStep runs privacy, people, installs, codes, customers and segments calls.
func (r *caseRun) peopleStep(ctx context.Context, call string, a map[string]any) (result any, err error, handled bool) {
	c := r.client
	ro := reqOpts(a)
	handled = true
	switch call {
	case "privacy.create_request":
		result, err = model(c.Privacy.CreateRequest(ctx, clikgate.PrivacyRequestParams{Type: str(a, "type"),
			SubjectType: str(a, "subject_type"), SubjectID: str(a, "subject_id"), AppID: str(a, "app_id")}, ro...))
	case "privacy.get_request":
		result, err = model(c.Privacy.GetRequest(ctx, str(a, "id"), ro...))
	case "people.get":
		result, err = model(c.People.Get(ctx, str(a, "id"), ro...))
	case "people.set_label":
		if a["label"] == nil {
			result, err = model(c.People.ClearLabel(ctx, str(a, "id"), ro...))
		} else {
			result, err = model(c.People.SetLabel(ctx, str(a, "id"), str(a, "label"), ro...))
		}
	case "people.search":
		result, err = items(ctx, c.People.Search(str(a, "q"), clikgate.PeopleSearchOptions{Limit: intArg(a, "limit")}, ro...), a)
	case "people.search_page":
		result, err = model(c.People.SearchPage(ctx, str(a, "q"),
			clikgate.PeopleSearchOptions{Cursor: str(a, "cursor"), Limit: intArg(a, "limit")}, ro...))
	case "installs.get_by_customer":
		result, err = model(c.Installs.GetByCustomer(ctx, str(a, "customer_id"), str(a, "app_id"), ro...))
	case "installs.get_by_installation":
		result, err = model(c.Installs.GetByInstallation(ctx, str(a, "installation_id"), str(a, "app_id"), ro...))
	case "codes.redeem":
		p, perr := redeemParamsArg(a)
		if perr != nil {
			return nil, perr, true
		}
		result, err = model(c.Codes.Redeem(ctx, p, ro...))
	case "customers.get":
		result, err = model(c.Customers.Get(ctx, str(a, "customer_id"), ro...))
	case "customers.list", "customers.list_page":
		q := paramsMap(a)
		p := clikgate.CustomerListParams{CustomerID: str(q, "customer_id"), ViewID: str(q, "view_id"), Sort: str(q, "sort"),
			Limit: intArg(q, "limit"), Cursor: str(q, "cursor")}
		if f, ok := q["filters"].(map[string]any); ok {
			filters, ferr := customerFiltersArg(f)
			if ferr != nil {
				return nil, ferr, true
			}
			p.Filters = filters
		}
		if call == "customers.list" {
			result, err = items(ctx, c.Customers.List(p, ro...), a)
		} else {
			result, err = model(c.Customers.ListPage(ctx, p, ro...))
		}
	case "customers.timeline":
		before, derr := dateArg("before", a["before"])
		if derr != nil {
			return nil, derr, true
		}
		result, err = model(c.Customers.Timeline(ctx, str(a, "customer_id"),
			clikgate.CustomerTimelineOptions{Before: before, Limit: intArg(a, "limit")}, ro...))
	case "customers.set_attributes":
		attrs, _ := a["attributes"].(map[string]any)
		result, err = model(c.Customers.SetAttributes(ctx, str(a, "customer_id"), attrs, ro...))
	case "customers.delete":
		result, err = model(c.Customers.Delete(ctx, str(a, "customer_id"), ro...))
	case "customers.get_deletion":
		result, err = model(c.Customers.GetDeletion(ctx, str(a, "id"), ro...))
	case "segments.list":
		result, err = model(c.Segments.List(ctx, ro...))
	case "segments.get":
		result, err = model(c.Segments.Get(ctx, str(a, "id"), ro...))
	case "segments.create":
		rules, _ := a["rules"].(map[string]any)
		result, err = model(c.Segments.Create(ctx, clikgate.SegmentCreateParams{Name: str(a, "name"), Rules: rules,
			Description: str(a, "description"), Kind: str(a, "kind")}, ro...))
	case "segments.update":
		p := clikgate.SegmentUpdateParams{Name: str(a, "name"), Description: str(a, "description")}
		// A null description is an explicit "clear the description", sent as null.
		p.ClearDescription = has(a, "description") && a["description"] == nil
		if m, ok := a["rules"].(map[string]any); ok {
			p.Rules = m
		}
		result, err = model(c.Segments.Update(ctx, str(a, "id"), p, ro...))
	case "segments.delete":
		err = c.Segments.Delete(ctx, str(a, "id"), ro...)
	case "segments.members":
		result, err = items(ctx, c.Segments.Members(str(a, "id"), clikgate.SegmentMembersOptions{Limit: intArg(a, "limit")}, ro...), a)
	case "segments.members_page":
		result, err = model(c.Segments.MembersPage(ctx, str(a, "id"),
			clikgate.SegmentMembersOptions{Limit: intArg(a, "limit"), StartingAfter: str(a, "starting_after")}, ro...))
	case "segments.summary":
		result, err = model(c.Segments.Summary(ctx, str(a, "id"), ro...))
	case "segments.add_members":
		result, err = model(c.Segments.AddMembers(ctx, str(a, "id"), stringList(a["customer_ids"]), ro...))
	case "segments.remove_members":
		result, err = model(c.Segments.RemoveMembers(ctx, str(a, "id"), stringList(a["customer_ids"]), ro...))
	case "customers.set_tags":
		result, err = model(c.Customers.SetTags(ctx, str(a, "customer_id"),
			clikgate.CustomerTagsParams{Add: stringList(a["add"]), Remove: stringList(a["remove"])}, ro...))
	case "customers.export":
		q := paramsMap(a)
		p := clikgate.CustomerExportParams{CustomerID: str(q, "customer_id"), ViewID: str(q, "view_id"), Columns: exportColumns(q["columns"])}
		if f, ok := q["filters"].(map[string]any); ok {
			filters, ferr := customerFiltersArg(f)
			if ferr != nil {
				return nil, ferr, true
			}
			p.Filters = filters
		}
		var text string
		if text, err = c.Customers.Export(ctx, p, ro...); err == nil {
			result = map[string]any{"value": text}
		}
	case "question_answers.list":
		result, err = items(ctx, c.QuestionAnswers.List(str(a, "message_id"),
			clikgate.QuestionAnswerListOptions{QuestionID: str(a, "question_id"), Limit: intArg(a, "limit")}, ro...), a)
	case "question_answers.list_page":
		result, err = model(c.QuestionAnswers.ListPage(ctx, str(a, "message_id"), clikgate.QuestionAnswerListOptions{
			QuestionID: str(a, "question_id"), Limit: intArg(a, "limit"), StartingAfter: str(a, "starting_after")}, ro...))
	case "question_answers.lookup":
		result, err = items(ctx, c.QuestionAnswers.Lookup(str(a, "customer_id"),
			clikgate.QuestionAnswerLookupOptions{MessageID: str(a, "message_id"), Limit: intArg(a, "limit")}, ro...), a)
	case "question_answers.lookup_page":
		result, err = model(c.QuestionAnswers.LookupPage(ctx, str(a, "customer_id"), clikgate.QuestionAnswerLookupOptions{
			MessageID: str(a, "message_id"), Limit: intArg(a, "limit"), StartingAfter: str(a, "starting_after")}, ro...))
	case "customers.list_tags":
		result, err = model(c.Customers.ListTags(ctx, ro...))
	case "question_answers.summary":
		result, err = model(c.QuestionAnswers.Summary(ctx, str(a, "message_id"), ro...))
	case "question_answers.export":
		var text string
		if text, err = c.QuestionAnswers.Export(ctx, str(a, "message_id"), ro...); err == nil {
			result = map[string]any{"value": text}
		}
	default:
		handled = false
	}
	return result, err, handled
}

// redeemParamsArg reads the codes.redeem arguments.
func redeemParamsArg(a map[string]any) (clikgate.CodeRedeemParams, error) {
	at, err := dateArg("occurred_at", a["occurred_at"])
	if err != nil {
		return clikgate.CodeRedeemParams{}, err
	}
	p := clikgate.CodeRedeemParams{ExternalID: str(a, "external_id"), Code: str(a, "code"), Channel: str(a, "channel"),
		AppID: str(a, "app_id"), OccurredAt: at, AgentID: str(a, "agent_id")}
	if m, ok := a["metadata"].(map[string]any); ok {
		p.Metadata = m
	}
	if m, ok := a["subject"].(map[string]any); ok {
		p.Subject = &clikgate.CodeSubject{Type: str(m, "type"), ID: str(m, "id")}
	}
	if m, ok := a["location"].(map[string]any); ok {
		p.Location = &clikgate.CodeLocation{Country: str(m, "country"), Region: str(m, "region"), City: str(m, "city"),
			StoreID: str(m, "store_id")}
	}
	return p, nil
}

// customerFiltersArg reads customer list filters into the typed filters; unknown keys go to Extra.
func customerFiltersArg(f map[string]any) (*clikgate.CustomerFilters, error) {
	out := &clikgate.CustomerFilters{}
	lists := map[string]*[]string{
		"status": &out.Status, "first_channel": &out.FirstChannel, "campaign_id": &out.CampaignID,
		"link_id": &out.LinkID, "partner_id": &out.PartnerID, "referrer_id": &out.ReferrerID,
		"country": &out.Country, "platform": &out.Platform, "tag": &out.Tag,
	}
	texts := map[string]*string{
		"segment_id": &out.SegmentID, "first_seen_from": &out.FirstSeenFrom, "first_seen_to": &out.FirstSeenTo,
		"last_activity_from": &out.LastActivityFrom, "last_activity_to": &out.LastActivityTo,
	}
	numbers := map[string]**int64{
		"payments_min": &out.PaymentsMin, "payments_max": &out.PaymentsMax, "paid_min_minor": &out.PaidMinMinor,
		"paid_max_minor": &out.PaidMaxMinor,
	}
	flags := map[string]**bool{"referred": &out.Referred, "app_installed": &out.AppInstalled}
	for k, v := range f {
		switch {
		case lists[k] != nil:
			list, ok := v.([]any)
			if !ok {
				return nil, errArg("filters." + k)
			}
			values := make([]string, len(list))
			for i, item := range list {
				values[i] = fmt.Sprint(item)
			}
			*lists[k] = values
		case texts[k] != nil:
			s, ok := v.(string)
			if !ok {
				return nil, errArg("filters." + k)
			}
			*texts[k] = s
		case numbers[k] != nil:
			n, ok := v.(json.Number)
			if !ok {
				return nil, errArg("filters." + k)
			}
			i, err := n.Int64()
			if err != nil {
				return nil, errArg("filters." + k)
			}
			*numbers[k] = &i
		case flags[k] != nil:
			b, ok := v.(bool)
			if !ok {
				return nil, errArg("filters." + k)
			}
			*flags[k] = &b
		default:
			if out.Extra == nil {
				out.Extra = clikgate.Params{}
			}
			out.Extra[k] = v
		}
	}
	return out, nil
}
