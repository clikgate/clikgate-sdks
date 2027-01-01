package main

// The step vocabulary (README, "Step vocabulary"): each call runs the matching clikgate method and returns its
// result as a JSON-encodable value (models encode to their wire JSON), or the error it returned.

import (
	"context"
	"fmt"
	"net/http/httptest"
	"sort"
	"time"

	clikgate "github.com/clikgate/clikgate-go"
)

// step runs one step.
func (r *caseRun) step(s runnerStep) (any, error) {
	a := s.Args
	if a == nil {
		a = map[string]any{}
	}
	ctx := context.Background()
	if result, err, handled := r.coreStep(ctx, s.Call, a); handled {
		return result, err
	}
	if result, err, handled := r.messagesStep(ctx, s.Call, a); handled {
		return result, err
	}
	if result, err, handled := r.resourceStep(ctx, s.Call, a); handled {
		return result, err
	}
	return nil, fmt.Errorf("runner: unknown call %s", s.Call)
}

// reqOpts are the per-call options of a step (an idempotency key).
func reqOpts(a map[string]any) []clikgate.RequestOption {
	if k := str(a, "idempotency_key"); k != "" {
		return []clikgate.RequestOption{clikgate.WithIdempotencyKey(k)}
	}
	return nil
}

// model passes a model on, turning a typed nil pointer into a plain nil (JSON null).
func model[T any](v *T, err error) (any, error) {
	if err != nil {
		return nil, err
	}
	if v == nil {
		return nil, nil
	}
	return v, nil
}

// orNull is s, or nil (JSON null) when s is "".
func orNull(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// installationWire is the {app_id, installation_id} of an installation, or nil.
func installationWire(i *clikgate.Installation) any {
	if i == nil {
		return nil
	}
	return map[string]any{"app_id": i.AppID, "installation_id": i.InstallationID}
}

// coreStep runs the client, goal, click ID, webhook and helper calls.
func (r *caseRun) coreStep(ctx context.Context, call string, a map[string]any) (result any, err error, handled bool) {
	c := r.client
	handled = true
	switch call {
	case "client.mode":
		result = map[string]any{"value": c.Mode()}
	case "new_process":
		err = r.newProcess()
	case "advance_clock":
		r.clock.advance(time.Duration(intOf(a["ms"])) * time.Millisecond)
	case "config.get":
		if cfg := c.Config(ctx); cfg != nil {
			result = cfg
		}
	case "flush", "close":
		ms := int64(10000)
		if has(a, "timeout_ms") && a["timeout_ms"] != nil {
			ms = intOf(a["timeout_ms"])
		}
		tctx, cancel := context.WithTimeout(ctx, time.Duration(ms)*time.Millisecond)
		defer cancel()
		var ferr error
		if call == "flush" {
			ferr = c.Flush(tctx)
		} else {
			ferr = c.Close(tctx)
		}
		result = map[string]any{"value": ferr == nil}
	case "goal":
		o, oerr := goalOptionsArg(a)
		if oerr != nil {
			return nil, oerr, true
		}
		// goal never fails in the suite's terms: problems go to OnError.
		_ = c.Goal(ctx, str(a, "key"), o)
	case "goals.send":
		o, oerr := goalOptionsArg(a)
		if oerr != nil {
			return nil, oerr, true
		}
		result, err = model(c.Goals.Send(ctx, str(a, "key"), o, reqOpts(a)...))
	case "goals.send_batch":
		list, _ := a["events"].([]any)
		events := make([]clikgate.BatchEvent, len(list))
		for i, item := range list {
			m, _ := item.(map[string]any)
			o, oerr := goalOptionsArg(m)
			if oerr != nil {
				return nil, oerr, true
			}
			events[i] = clikgate.BatchEvent{Goal: str(m, "goal"), GoalOptions: o}
		}
		result, err = model(c.Goals.SendBatch(ctx, events, reqOpts(a)...))
	case "goals.reverse":
		value, verr := moneyArg("value", a["value"])
		if verr != nil {
			return nil, verr, true
		}
		result, err = model(c.Goals.Reverse(ctx, str(a, "key"), str(a, "reference"),
			clikgate.ReverseOptions{Value: value, Reason: str(a, "reason")}, reqOpts(a)...))
	case "conversions.create", "conversions.reverse":
		params, perr := paramsArg("params", a["params"])
		if perr != nil {
			return nil, perr, true
		}
		if params == nil {
			params = clikgate.Params{}
		}
		if call == "conversions.create" {
			result, err = model(c.Conversions.Create(ctx, params, reqOpts(a)...))
		} else {
			result, err = model(c.Conversions.Reverse(ctx, str(a, "id"), params, reqOpts(a)...))
		}
	case "money.format":
		v, verr := nativeValue("value", a["value"])
		if verr != nil {
			return nil, verr, true
		}
		text, ferr := clikgate.FormatValue(v)
		if ferr != nil {
			return nil, ferr, true
		}
		result = map[string]any{"value": text}
	case "click_ids.is_valid":
		result = map[string]any{"value": c.ClickIDs.IsValid(a["id"])}
	case "click_ids.from_request":
		result = map[string]any{"value": orNull(c.ClickIDs.FromRequestWithConsent(requestArg(a["request"]), consentArg(a)))}
	case "click_ids.context":
		v := c.ClickIDs.ContextWithConsent(requestArg(a["request"]), consentArg(a))
		result = map[string]any{"click_id": orNull(v.ClickID), "kept_by": orNull(v.KeptBy),
			"browser_engine": v.BrowserEngine, "platform": v.Platform}
	case "click_ids.cookie_header":
		line, cerr := c.ClickIDs.CookieHeader(str(a, "id"), cookieOptionsArg(a))
		if cerr != nil {
			return nil, cerr, true
		}
		result = map[string]any{"value": line}
	case "click_ids.persist":
		w := httptest.NewRecorder()
		existing, _ := a["existing_set_cookie"].([]any)
		for _, v := range existing {
			w.Header().Add("Set-Cookie", fmt.Sprint(v))
		}
		if _, perr := c.ClickIDs.PersistWithConsent(w, nil, str(a, "id"), cookieOptionsArg(a), consentArg(a)); perr != nil {
			return nil, perr, true
		}
		result = map[string]any{"set_cookie": w.Header().Values("Set-Cookie")}
	case "click_ids.from_payment_metadata":
		result = map[string]any{"value": orNull(c.ClickIDs.FromPaymentMetadata(a["payload"]))}
	case "click_ids.keep":
		h, kerr := c.ClickIDs.KeepHandler(clikgate.KeepOptions(cookieOptionsArg(a)))
		if kerr != nil {
			return nil, kerr, true
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, requestArg(a["request"]))
		setCookie := w.Header().Values("Set-Cookie")
		if setCookie == nil {
			setCookie = []string{}
		}
		out := map[string]any{
			"status": w.Code, "cache_control": w.Header().Get("Cache-Control"), "set_cookie": setCookie,
			"body": w.Body.String(), "location": orNull(w.Header().Get("Location")),
		}
		if allow := w.Header().Get("Allow"); allow != "" {
			out["allow"] = allow
		}
		result = out
	case "hash_for_ads":
		h, herr := clikgate.HashForAds(str(a, "email"), str(a, "phone"))
		if herr != nil {
			return nil, herr, true
		}
		result = h
	case "installations.parse_header":
		v, ok := a["value"].(string)
		if !ok {
			result = map[string]any{"value": nil}
		} else {
			result = map[string]any{"value": installationWire(clikgate.ParseInstallationHeader(v))}
		}
	case "installations.from_request":
		result = map[string]any{"value": installationWire(clikgate.InstallationFromRequest(requestArg(a["request"])))}
	case "identify_user":
		o := clikgate.IdentifyOptions{ClickID: str(a, "click_id"), AppID: str(a, "app_id"),
			InstallationID: str(a, "installation_id"), CustomerID: str(a, "customer_id"), Label: optString(a, "label")}
		switch inst := a["installation"].(type) {
		case string:
			o.InstallationHeader = inst
		case map[string]any:
			o.Installation = &clikgate.Installation{AppID: str(inst, "app_id"), InstallationID: str(inst, "installation_id")}
		}
		result, err = model(c.IdentifyUser(ctx, o, reqOpts(a)...))
	case "webhooks.verify", "webhooks.verify_any":
		event, verr := verifyArgs(call, a)
		if verr != nil {
			return nil, verr, true
		}
		result = event
	case "webhooks.typed":
		event, verr := verifyArgs("webhooks.verify", a)
		if verr != nil {
			return nil, verr, true
		}
		result, err = typedEvent(event, str(a, "as"))
	case "webhooks.event_types":
		types := append([]string{}, clikgate.EventTypes()...)
		sort.Strings(types)
		result = map[string]any{"value": types}
	default:
		handled = false
	}
	return result, err, handled
}

// verifyArgs runs webhooks.verify (one secret) or webhooks.verify_any (secrets) with the step's raw_body,
// header, tolerance (seconds) and now (Unix seconds).
func verifyArgs(call string, a map[string]any) (*clikgate.WebhookEvent, error) {
	body, err := bytesArg("raw_body", a["raw_body"])
	if err != nil {
		return nil, err
	}
	header := str(a, "header")
	opts := clikgate.VerifyOptions{}
	if has(a, "tolerance") && a["tolerance"] != nil {
		d := time.Duration(intOf(a["tolerance"])) * time.Second
		opts.Tolerance = &d
	}
	if has(a, "now") && a["now"] != nil {
		opts.Now = time.Unix(intOf(a["now"]), 0)
	}
	var secrets []string
	if call == "webhooks.verify" {
		secret := str(a, "secret")
		if secret == "" {
			// The one-secret function names the missing argument "secret" (the list form says "secrets").
			return clikgate.VerifyWebhook(body, header, secret)
		}
		secrets = []string{secret}
	} else {
		list, _ := a["secrets"].([]any)
		for _, v := range list {
			secrets = append(secrets, fmt.Sprint(v))
		}
	}
	return clikgate.VerifyWebhookWithOptions(body, header, secrets, opts)
}

// typedEvent is the typed object of a verified event (SPEC 29), or nil on a type mismatch.
func typedEvent(event *clikgate.WebhookEvent, as string) (any, error) {
	switch as {
	case "referral":
		return model(event.AsReferral(), nil)
	case "referrer":
		return model(event.AsReferrer(), nil)
	case "goal_event":
		return model(event.AsGoalEvent(), nil)
	case "install":
		return model(event.AsInstall(), nil)
	case "payment":
		return model(event.AsPayment(), nil)
	case "conversion":
		return model(event.AsConversion(), nil)
	case "device_change":
		return model(event.AsDeviceChange(), nil)
	case "already_referred":
		return model(event.AsAlreadyReferred(), nil)
	case "customer_status_change":
		return model(event.AsCustomerStatusChange(), nil)
	case "segment_membership":
		return model(event.AsSegmentMembership(), nil)
	case "flow_entry":
		return model(event.AsFlowEntry(), nil)
	case "flow_conversion":
		return model(event.AsFlowConversion(), nil)
	case "flow_step_failure":
		return model(event.AsFlowStepFailure(), nil)
	case "flow_action":
		return model(event.AsFlowAction(), nil)
	case "uninstall_check_request":
		return model(event.AsUninstallCheckRequest(), nil)
	case "push_credential":
		return model(event.AsPushCredential(), nil)
	case "send_request_failure":
		return model(event.AsSendRequestFailure(), nil)
	case "creator_reward":
		return model(event.AsCreatorReward(), nil)
	case "creator_commission":
		return model(event.AsCreatorCommission(), nil)
	case "creator":
		return model(event.AsCreator(), nil)
	case "creator_milestone":
		return model(event.AsCreatorMilestone(), nil)
	case "creator_user_link":
		return model(event.AsCreatorUserLink(), nil)
	}
	return nil, fmt.Errorf("runner: unknown typed accessor %q", as)
}

// consentArg is the step's optional "consent" (SPEC 13.2): nil when the case leaves it out.
func consentArg(a map[string]any) *bool {
	if v, ok := a["consent"].(bool); ok {
		return &v
	}
	return nil
}
