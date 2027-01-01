package clikgate

// The conformance runner's steps for the resource calls: links, clicks, payments, referrals, privacy, people,
// installs, codes, customers, segments and the typed webhook accessors. conformance_harness_test.go runs them.

import (
	"context"
	"encoding/json"
	"fmt"
	"time"
)

func init() {
	for _, call := range []string{
		"links.create", "links.get", "links.update", "links.list", "links.list_page", "links.qr", "links.archive",
		"links.get_by_reference", "links.pause", "links.resume", "clicks.get",
		"payments.confirm", "payments.from", "payments.build",
		"referrals.get_or_create_referrer", "referrals.get_or_create_default_referrer", "referrals.pause_program",
		"referrals.resume_program", "referrals.archive_program", "referrals.restore_program",
		"referrals.make_default_program", "referrals.get_referrer", "referrals.find_referrer", "referrals.get",
		"referrals.list", "referrals.list_page", "referrals.qualify", "referrals.disqualify",
		"referrals.complete_step", "referrals.import_referrers", "referrals.block_referrer",
		"referrals.unblock_referrer", "referrals.update_referrer",
		"privacy.create_request", "privacy.get_request",
		"people.get", "people.set_label", "people.search", "people.search_page",
		"installs.get_by_customer", "installs.get_by_installation", "codes.redeem",
		"customers.get", "customers.list", "customers.list_page", "customers.timeline", "customers.set_attributes",
		"customers.delete", "customers.get_deletion",
		"segments.list", "segments.get", "segments.create", "segments.update", "segments.delete", "segments.members",
		"segments.members_page", "segments.summary", "segments.add_members", "segments.remove_members",
		"customers.set_tags", "customers.export", "question_answers.list", "question_answers.list_page",
		"question_answers.lookup", "question_answers.summary", "question_answers.export", "question_answers.lookup_page",
		"customers.list_tags",
		"webhooks.typed", "webhooks.event_types",
	} {
		harnessCalls[call] = true
	}
}

// str reads a string argument ("" when absent, null or not a string).
func str(a map[string]any, k string) string {
	s, _ := a[k].(string)
	return s
}

// optString reads an optional string argument: nil when absent or null, else a pointer (even to "").
func optString(a map[string]any, k string) *string {
	s, ok := a[k].(string)
	if !ok {
		return nil
	}
	return &s
}

// exportColumns reads export columns (nil when absent).
func exportColumns(v any) []ExportColumn {
	list := stringList(v)
	if list == nil {
		return nil
	}
	out := make([]ExportColumn, len(list))
	for i, c := range list {
		out[i] = ExportColumn(c)
	}
	return out
}

// stringList reads a list of strings (nil when absent, null or not a list).
func stringList(v any) []string {
	list, ok := v.([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(list))
	for _, item := range list {
		s, _ := item.(string)
		out = append(out, s)
	}
	return out
}

// intArg reads an integer argument (0 when absent).
func intArg(a map[string]any, k string) int {
	n, ok := a[k].(json.Number)
	if !ok {
		return 0
	}
	v, _ := n.Int64()
	return int(v)
}

// dateArg reads a date-time argument: a plain string or {"$datetime": …}.
func dateArg(v any) (DateTime, error) {
	switch t := v.(type) {
	case nil:
		return "", nil
	case string:
		return DateTime(t), nil
	case map[string]any:
		s, _ := t["$datetime"].(string)
		parsed, err := time.Parse(time.RFC3339Nano, s)
		if err != nil {
			return "", errUnsupported
		}
		return Time(parsed), nil
	}
	return "", errUnsupported
}

// mapArg reads an object argument with its encoded values ({"$decimal": …}) turned into Go values.
func mapArg(v any) (map[string]any, error) {
	m, ok := v.(map[string]any)
	if !ok {
		return nil, nil
	}
	out := make(map[string]any, len(m))
	for k, val := range m {
		conv, err := plainArg(val)
		if err != nil {
			return nil, err
		}
		out[k] = conv
	}
	return out, nil
}

func reqOptsFrom(a map[string]any) []RequestOption {
	if k := str(a, "idempotency_key"); k != "" {
		return []RequestOption{WithIdempotencyKey(k)}
	}
	return nil
}

// itemsOf collects an iterator into the suite's {"items": [...]} shape (max_items caps it).
func itemsOf[T any](ctx context.Context, it *Iter[T], a map[string]any) (any, error) {
	list, err := it.Collect(ctx, intArg(a, "max_items"))
	if err != nil {
		return nil, err
	}
	items := make([]any, len(list))
	for i, v := range list {
		items[i] = v
	}
	return map[string]any{"items": items}, nil
}

// typedOrNil turns a typed nil pointer into JSON null.
func typedOrNil[T any](v *T) any {
	if v == nil {
		return nil
	}
	return v
}

// resourceStep runs the resource calls; handled is false for a call it doesn't know.
func (r *run) resourceStep(ctx context.Context, s harnessStep) (result any, err error, handled bool) {
	c := r.client
	a := s.Args
	if a == nil {
		a = map[string]any{}
	}
	ro := reqOptsFrom(a)
	handled = true
	switch s.Call {
	// Links and clicks.
	case "links.create":
		p, perr := mapArg(a["params"])
		if perr != nil {
			return nil, perr, true
		}
		result, err = nilIfEmpty(c.Links.Create(ctx, Params(p), ro...))
	case "links.get":
		result, err = nilIfEmpty(c.Links.Get(ctx, str(a, "id"), ro...))
	case "links.update":
		p, perr := mapArg(a["params"])
		if perr != nil {
			return nil, perr, true
		}
		result, err = nilIfEmpty(c.Links.Update(ctx, str(a, "id"), Params(p), ro...))
	case "links.list":
		p, perr := mapArg(a["params"])
		if perr != nil {
			return nil, perr, true
		}
		result, err = itemsOf(ctx, c.Links.List(Params(p), ro...), a)
	case "links.list_page":
		p, perr := mapArg(a["params"])
		if perr != nil {
			return nil, perr, true
		}
		result, err = nilIfEmpty(c.Links.ListPage(ctx, Params(p), ro...))
	case "links.qr":
		qr, qerr := c.Links.QR(ctx, str(a, "id"), QROptions{Format: str(a, "format"), Size: intArg(a, "size"),
			Margin: intArg(a, "margin"), Dark: str(a, "dark"), Light: str(a, "light")}, ro...)
		if qerr != nil {
			return nil, qerr, true
		}
		result = map[string]any{"content_type": qr.ContentType, "bytes_length": len(qr.Data)}
	case "links.archive":
		result, err = nilIfEmpty(c.Links.Archive(ctx, str(a, "id"), ro...))
	case "links.get_by_reference":
		result, err = nilIfEmpty(c.Links.GetByReference(ctx, str(a, "reference"), ro...))
	case "links.pause":
		result, err = nilIfEmpty(c.Links.Pause(ctx, str(a, "id"), ro...))
	case "links.resume":
		result, err = nilIfEmpty(c.Links.Resume(ctx, str(a, "id"), ro...))
	case "clicks.get":
		result, err = nilIfEmpty(c.Clicks.Get(ctx, str(a, "id"), ro...))

	// Payments.
	case "payments.confirm":
		p, perr := confirmParamsFrom(a)
		if perr != nil {
			return nil, perr, true
		}
		result, err = nilIfEmpty(c.Payments.Confirm(ctx, p, ro...))
	case "payments.from", "payments.build":
		o := PaymentHelperOptions{Goal: str(a, "goal"), ClickID: str(a, "click_id"), CustomerID: str(a, "customer_id")}
		send := s.Call == "payments.from"
		resp := a["response"]
		switch str(a, "gateway") {
		case "paystack":
			if send {
				result, err = nilIfEmpty(c.Payments.FromPaystack(ctx, resp, o, ro...))
			} else {
				result = map[string]any{"value": paramsOrNil(c.Payments.BuildFromPaystack(resp, o))}
			}
		case "flutterwave":
			if send {
				result, err = nilIfEmpty(c.Payments.FromFlutterwave(ctx, resp, o, ro...))
			} else {
				result = map[string]any{"value": paramsOrNil(c.Payments.BuildFromFlutterwave(resp, o))}
			}
		case "monnify":
			if send {
				result, err = nilIfEmpty(c.Payments.FromMonnify(ctx, resp, o, ro...))
			} else {
				result = map[string]any{"value": paramsOrNil(c.Payments.BuildFromMonnify(resp, o))}
			}
		case "stripe":
			if send {
				result, err = nilIfEmpty(c.Payments.FromStripe(ctx, resp, o, ro...))
			} else {
				result = map[string]any{"value": paramsOrNil(c.Payments.BuildFromStripe(resp, o))}
			}
		default:
			return nil, errUnsupported, true
		}

	// Referrals.
	case "referrals.get_or_create_referrer", "referrals.get_or_create_default_referrer":
		p := GetOrCreateReferrerParams{CustomerID: str(a, "customer_id"), AppID: optString(a, "app_id"),
			DisplayName: str(a, "display_name"), Code: str(a, "code"), ExternalCode: str(a, "external_code")}
		if s.Call == "referrals.get_or_create_referrer" {
			result, err = nilIfEmpty(c.Referrals.GetOrCreateReferrer(ctx, str(a, "program_id"), p, ro...))
		} else {
			result, err = nilIfEmpty(c.Referrals.GetOrCreateDefaultReferrer(ctx, p, ro...))
		}
	case "referrals.pause_program":
		result, err = nilIfEmpty(c.Referrals.PauseProgram(ctx, str(a, "id"), ro...))
	case "referrals.resume_program":
		result, err = nilIfEmpty(c.Referrals.ResumeProgram(ctx, str(a, "id"), ro...))
	case "referrals.archive_program":
		result, err = nilIfEmpty(c.Referrals.ArchiveProgram(ctx, str(a, "id"), ro...))
	case "referrals.restore_program":
		result, err = nilIfEmpty(c.Referrals.RestoreProgram(ctx, str(a, "id"), ro...))
	case "referrals.make_default_program":
		result, err = nilIfEmpty(c.Referrals.MakeDefaultProgram(ctx, str(a, "id"), str(a, "app_id"), ro...))
	case "referrals.get_referrer":
		result, err = nilIfEmpty(c.Referrals.GetReferrer(ctx, str(a, "id"), ro...))
	case "referrals.find_referrer":
		result, err = nilIfEmpty(c.Referrals.FindReferrer(ctx, str(a, "program_id"),
			FindReferrerParams{CustomerID: str(a, "customer_id"), Code: str(a, "code")}, ro...))
	case "referrals.get":
		result, err = nilIfEmpty(c.Referrals.Get(ctx, str(a, "id"), ro...))
	case "referrals.list", "referrals.list_page":
		q, _ := a["params"].(map[string]any)
		if q == nil {
			q = map[string]any{}
		}
		from, ferr := dateArg(q["from"])
		if ferr != nil {
			return nil, ferr, true
		}
		to, terr := dateArg(q["to"])
		if terr != nil {
			return nil, terr, true
		}
		p := ReferralListParams{ProgramID: str(q, "program_id"), ReferrerID: str(q, "referrer_id"),
			RefereeCustomerID: str(q, "referee_customer_id"), Status: str(q, "status"), From: from, To: to,
			Limit: intArg(q, "limit"), StartingAfter: str(q, "starting_after"), EndingBefore: str(q, "ending_before")}
		if s.Call == "referrals.list" {
			result, err = itemsOf(ctx, c.Referrals.List(p, ro...), a)
		} else {
			result, err = nilIfEmpty(c.Referrals.ListPage(ctx, p, ro...))
		}
	case "referrals.qualify":
		result, err = nilIfEmpty(c.Referrals.Qualify(ctx, str(a, "id"), str(a, "reason"), ro...))
	case "referrals.disqualify":
		result, err = nilIfEmpty(c.Referrals.Disqualify(ctx, str(a, "id"), str(a, "reason"), ro...))
	case "referrals.complete_step":
		at, derr := dateArg(a["occurred_at"])
		if derr != nil {
			return nil, derr, true
		}
		value, merr := moneyFrom(a["value"])
		if merr != nil {
			return nil, merr, true
		}
		result, err = nilIfEmpty(c.Referrals.CompleteStep(ctx, str(a, "id"),
			CompleteStepParams{Goal: str(a, "goal"), OccurredAt: at, Value: value, Currency: str(a, "currency")}, ro...))
	case "referrals.import_referrers":
		list, _ := a["rows"].([]any)
		rows := make([]ReferrerImportRow, len(list))
		for i, item := range list {
			m, _ := item.(map[string]any)
			rows[i] = ReferrerImportRow{CustomerID: str(m, "customer_id"), ExternalCode: str(m, "external_code"),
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
		result, err = nilIfEmpty(c.Referrals.BlockReferrer(ctx, str(a, "id"), str(a, "reason"), ro...))
	case "referrals.unblock_referrer":
		result, err = nilIfEmpty(c.Referrals.UnblockReferrer(ctx, str(a, "id"), ro...))
	case "referrals.update_referrer":
		p := UpdateReferrerParams{DisplayName: str(a, "display_name"), ExternalCode: str(a, "external_code")}
		if m, ok := a["attributes"].(map[string]any); ok {
			p.Attributes = m
		}
		p.ClearDisplayName = hasKey(a, "display_name") && a["display_name"] == nil
		p.ClearExternalCode = hasKey(a, "external_code") && a["external_code"] == nil
		p.ClearAttributes = hasKey(a, "attributes") && a["attributes"] == nil
		result, err = nilIfEmpty(c.Referrals.UpdateReferrer(ctx, str(a, "id"), p, ro...))

	// Privacy, people, installs, codes.
	case "privacy.create_request":
		result, err = nilIfEmpty(c.Privacy.CreateRequest(ctx, PrivacyRequestParams{Type: str(a, "type"),
			SubjectType: str(a, "subject_type"), SubjectID: str(a, "subject_id"), AppID: str(a, "app_id")}, ro...))
	case "privacy.get_request":
		result, err = nilIfEmpty(c.Privacy.GetRequest(ctx, str(a, "id"), ro...))
	case "people.get":
		result, err = nilIfEmpty(c.People.Get(ctx, str(a, "id"), ro...))
	case "people.set_label":
		if a["label"] == nil {
			result, err = nilIfEmpty(c.People.ClearLabel(ctx, str(a, "id"), ro...))
		} else {
			result, err = nilIfEmpty(c.People.SetLabel(ctx, str(a, "id"), str(a, "label"), ro...))
		}
	case "people.search":
		result, err = itemsOf(ctx, c.People.Search(str(a, "q"), PeopleSearchOptions{Limit: intArg(a, "limit")}, ro...), a)
	case "people.search_page":
		result, err = nilIfEmpty(c.People.SearchPage(ctx, str(a, "q"),
			PeopleSearchOptions{Cursor: str(a, "cursor"), Limit: intArg(a, "limit")}, ro...))
	case "installs.get_by_customer":
		result, err = nilIfEmpty(c.Installs.GetByCustomer(ctx, str(a, "customer_id"), str(a, "app_id"), ro...))
	case "installs.get_by_installation":
		result, err = nilIfEmpty(c.Installs.GetByInstallation(ctx, str(a, "installation_id"), str(a, "app_id"), ro...))
	case "codes.redeem":
		at, derr := dateArg(a["occurred_at"])
		if derr != nil {
			return nil, derr, true
		}
		p := CodeRedeemParams{ExternalID: str(a, "external_id"), Code: str(a, "code"), Channel: str(a, "channel"),
			AppID: str(a, "app_id"), OccurredAt: at, AgentID: str(a, "agent_id")}
		if m, ok := a["metadata"].(map[string]any); ok {
			p.Metadata = m
		}
		if m, ok := a["subject"].(map[string]any); ok {
			p.Subject = &CodeSubject{Type: str(m, "type"), ID: str(m, "id")}
		}
		if m, ok := a["location"].(map[string]any); ok {
			p.Location = &CodeLocation{Country: str(m, "country"), Region: str(m, "region"), City: str(m, "city"),
				StoreID: str(m, "store_id")}
		}
		result, err = nilIfEmpty(c.Codes.Redeem(ctx, p, ro...))

	// Customers and segments.
	case "customers.get":
		result, err = nilIfEmpty(c.Customers.Get(ctx, str(a, "customer_id"), ro...))
	case "customers.list", "customers.list_page":
		q, _ := a["params"].(map[string]any)
		if q == nil {
			q = map[string]any{}
		}
		p := CustomerListParams{CustomerID: str(q, "customer_id"), ViewID: str(q, "view_id"), Sort: str(q, "sort"),
			Limit: intArg(q, "limit"), Cursor: str(q, "cursor")}
		if f, ok := q["filters"].(map[string]any); ok {
			filters, ferr := customerFiltersFrom(f)
			if ferr != nil {
				return nil, ferr, true
			}
			p.Filters = filters
		}
		if s.Call == "customers.list" {
			result, err = itemsOf(ctx, c.Customers.List(p, ro...), a)
		} else {
			result, err = nilIfEmpty(c.Customers.ListPage(ctx, p, ro...))
		}
	case "customers.timeline":
		before, derr := dateArg(a["before"])
		if derr != nil {
			return nil, derr, true
		}
		result, err = nilIfEmpty(c.Customers.Timeline(ctx, str(a, "customer_id"),
			CustomerTimelineOptions{Before: before, Limit: intArg(a, "limit")}, ro...))
	case "customers.set_attributes":
		attrs, _ := a["attributes"].(map[string]any)
		result, err = nilIfEmpty(c.Customers.SetAttributes(ctx, str(a, "customer_id"), attrs, ro...))
	case "customers.delete":
		result, err = nilIfEmpty(c.Customers.Delete(ctx, str(a, "customer_id"), ro...))
	case "customers.get_deletion":
		result, err = nilIfEmpty(c.Customers.GetDeletion(ctx, str(a, "id"), ro...))
	case "segments.list":
		result, err = nilIfEmpty(c.Segments.List(ctx, ro...))
	case "segments.get":
		result, err = nilIfEmpty(c.Segments.Get(ctx, str(a, "id"), ro...))
	case "segments.create":
		rules, _ := a["rules"].(map[string]any)
		result, err = nilIfEmpty(c.Segments.Create(ctx, SegmentCreateParams{Name: str(a, "name"), Rules: rules,
			Description: str(a, "description"), Kind: str(a, "kind")}, ro...))
	case "segments.update":
		p := SegmentUpdateParams{Name: str(a, "name"), Description: str(a, "description")}
		p.ClearDescription = hasKey(a, "description") && a["description"] == nil
		if m, ok := a["rules"].(map[string]any); ok {
			p.Rules = m
		}
		result, err = nilIfEmpty(c.Segments.Update(ctx, str(a, "id"), p, ro...))
	case "segments.delete":
		err = c.Segments.Delete(ctx, str(a, "id"), ro...)
	case "segments.members":
		result, err = itemsOf(ctx, c.Segments.Members(str(a, "id"), SegmentMembersOptions{Limit: intArg(a, "limit")}, ro...), a)
	case "segments.members_page":
		result, err = nilIfEmpty(c.Segments.MembersPage(ctx, str(a, "id"),
			SegmentMembersOptions{Limit: intArg(a, "limit"), StartingAfter: str(a, "starting_after")}, ro...))
	case "segments.summary":
		result, err = nilIfEmpty(c.Segments.Summary(ctx, str(a, "id"), ro...))
	case "segments.add_members":
		result, err = nilIfEmpty(c.Segments.AddMembers(ctx, str(a, "id"), stringList(a["customer_ids"]), ro...))
	case "segments.remove_members":
		result, err = nilIfEmpty(c.Segments.RemoveMembers(ctx, str(a, "id"), stringList(a["customer_ids"]), ro...))

	// Tags, exports and question answers.
	case "customers.set_tags":
		result, err = nilIfEmpty(c.Customers.SetTags(ctx, str(a, "customer_id"),
			CustomerTagsParams{Add: stringList(a["add"]), Remove: stringList(a["remove"])}, ro...))
	case "customers.export":
		q, _ := a["params"].(map[string]any)
		if q == nil {
			q = map[string]any{}
		}
		p := CustomerExportParams{CustomerID: str(q, "customer_id"), ViewID: str(q, "view_id"), Columns: exportColumns(q["columns"])}
		if f, ok := q["filters"].(map[string]any); ok {
			filters, ferr := customerFiltersFrom(f)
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
		result, err = itemsOf(ctx, c.QuestionAnswers.List(str(a, "message_id"),
			QuestionAnswerListOptions{QuestionID: str(a, "question_id"), Limit: intArg(a, "limit")}, ro...), a)
	case "question_answers.list_page":
		result, err = nilIfEmpty(c.QuestionAnswers.ListPage(ctx, str(a, "message_id"), QuestionAnswerListOptions{
			QuestionID: str(a, "question_id"), Limit: intArg(a, "limit"), StartingAfter: str(a, "starting_after")}, ro...))
	case "question_answers.lookup":
		result, err = itemsOf(ctx, c.QuestionAnswers.Lookup(str(a, "customer_id"),
			QuestionAnswerLookupOptions{MessageID: str(a, "message_id"), Limit: intArg(a, "limit")}, ro...), a)
	case "question_answers.lookup_page":
		result, err = nilIfEmpty(c.QuestionAnswers.LookupPage(ctx, str(a, "customer_id"), QuestionAnswerLookupOptions{
			MessageID: str(a, "message_id"), Limit: intArg(a, "limit"), StartingAfter: str(a, "starting_after")}, ro...))
	case "customers.list_tags":
		result, err = nilIfEmpty(c.Customers.ListTags(ctx, ro...))
	case "question_answers.summary":
		result, err = nilIfEmpty(c.QuestionAnswers.Summary(ctx, str(a, "message_id"), ro...))
	case "question_answers.export":
		var text string
		if text, err = c.QuestionAnswers.Export(ctx, str(a, "message_id"), ro...); err == nil {
			result = map[string]any{"value": text}
		}

	// Typed webhook events.
	case "webhooks.typed":
		body, ok := a["raw_body"].(string)
		if !ok {
			return nil, errUnsupported, true
		}
		vo := VerifyOptions{}
		if n, ok := a["tolerance"].(json.Number); ok {
			secs, _ := n.Int64()
			d := time.Duration(secs) * time.Second
			vo.Tolerance = &d
		}
		if n, ok := a["now"].(json.Number); ok {
			secs, _ := n.Int64()
			vo.Now = time.Unix(secs, 0)
		}
		event, verr := VerifyWebhookWithOptions([]byte(body), str(a, "header"), []string{str(a, "secret")}, vo)
		if verr != nil {
			return nil, verr, true
		}
		switch str(a, "as") {
		case "referral":
			result = typedOrNil(event.AsReferral())
		case "referrer":
			result = typedOrNil(event.AsReferrer())
		case "goal_event":
			result = typedOrNil(event.AsGoalEvent())
		case "install":
			result = typedOrNil(event.AsInstall())
		case "payment":
			result = typedOrNil(event.AsPayment())
		case "conversion":
			result = typedOrNil(event.AsConversion())
		case "device_change":
			result = typedOrNil(event.AsDeviceChange())
		case "already_referred":
			result = typedOrNil(event.AsAlreadyReferred())
		case "customer_status_change":
			result = typedOrNil(event.AsCustomerStatusChange())
		case "segment_membership":
			result = typedOrNil(event.AsSegmentMembership())
		case "flow_entry":
			result = typedOrNil(event.AsFlowEntry())
		case "flow_conversion":
			result = typedOrNil(event.AsFlowConversion())
		case "flow_step_failure":
			result = typedOrNil(event.AsFlowStepFailure())
		case "flow_action":
			result = typedOrNil(event.AsFlowAction())
		case "uninstall_check_request":
			result = typedOrNil(event.AsUninstallCheckRequest())
		case "push_credential":
			result = typedOrNil(event.AsPushCredential())
		case "send_request_failure":
			result = typedOrNil(event.AsSendRequestFailure())
		case "creator_reward":
			result = typedOrNil(event.AsCreatorReward())
		case "creator_commission":
			result = typedOrNil(event.AsCreatorCommission())
		case "creator":
			result = typedOrNil(event.AsCreator())
		case "creator_milestone":
			result = typedOrNil(event.AsCreatorMilestone())
		case "creator_user_link":
			result = typedOrNil(event.AsCreatorUserLink())
		default:
			return nil, fmt.Errorf("unknown accessor"), true
		}
	case "webhooks.event_types":
		result = map[string]any{"value": stringsToAny(EventTypes())}
	default:
		return r.flowStep(ctx, s.Call, a, ro)
	}
	return result, err, handled
}

func paramsOrNil(p Params) any {
	if p == nil {
		return nil
	}
	return p
}

// confirmParamsFrom reads payments.confirm arguments.
func confirmParamsFrom(a map[string]any) (PaymentConfirmParams, error) {
	p := PaymentConfirmParams{Provider: Provider(str(a, "provider")), Reference: str(a, "reference"),
		Status: PaymentStatus(str(a, "status")), Currency: str(a, "currency"), ClickID: str(a, "click_id"),
		Goal: str(a, "goal"), CustomerID: str(a, "customer_id")}
	for _, k := range []string{"provider", "reference", "status", "currency", "click_id", "goal", "customer_id"} {
		if a[k] != nil && !isString(a[k]) {
			return p, errUnsupported
		}
	}
	amount, err := moneyFrom(a["amount"])
	if err != nil {
		return p, err
	}
	p.Amount = amount
	if n, ok := a["amount_minor"].(json.Number); ok {
		v, err := n.Int64()
		if err != nil {
			return p, errUnsupported
		}
		p.AmountMinor = &v
	}
	if p.OccurredAt, err = dateArg(a["occurred_at"]); err != nil {
		return p, err
	}
	if list, ok := a["aliases"].([]any); ok {
		p.Aliases = make([]string, len(list))
		for i, v := range list {
			s, ok := v.(string)
			if !ok {
				return p, errUnsupported
			}
			p.Aliases[i] = s
		}
	}
	if b, ok := a["test"].(bool); ok {
		p.Test = &b
	}
	if hasKey(a, "extra") {
		extra, err := mapArg(a["extra"])
		if err != nil {
			return p, err
		}
		p.Extra = Params(extra)
	}
	return p, nil
}

func isString(v any) bool {
	_, ok := v.(string)
	return ok
}

// customerFiltersFrom reads customer list filters.
func customerFiltersFrom(f map[string]any) (*CustomerFilters, error) {
	out := &CustomerFilters{}
	known := map[string]*[]string{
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
	for k, v := range f {
		switch {
		case known[k] != nil:
			list, ok := v.([]any)
			if !ok {
				return nil, errUnsupported
			}
			values := make([]string, len(list))
			for i, item := range list {
				values[i] = fmt.Sprint(item)
			}
			*known[k] = values
		case texts[k] != nil:
			s, ok := v.(string)
			if !ok {
				return nil, errUnsupported
			}
			*texts[k] = s
		case numbers[k] != nil:
			n, ok := v.(json.Number)
			if !ok {
				return nil, errUnsupported
			}
			i, err := n.Int64()
			if err != nil {
				return nil, errUnsupported
			}
			*numbers[k] = &i
		case k == "referred" || k == "app_installed":
			b, ok := v.(bool)
			if !ok {
				return nil, errUnsupported
			}
			if k == "referred" {
				out.Referred = &b
			} else {
				out.AppInstalled = &b
			}
		default:
			if out.Extra == nil {
				out.Extra = Params{}
			}
			out.Extra[k] = v
		}
	}
	return out, nil
}
