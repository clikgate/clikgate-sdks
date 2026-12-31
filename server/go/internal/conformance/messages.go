package main

// The calls of the messages your own server sends (suite messages).

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"time"

	clikgate "github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/internal/seam"
)

// messagesOptions reads the case client's messages options.
func messagesOptions(v any) clikgate.MessagesOptions {
	m, _ := v.(map[string]any)
	return clikgate.MessagesOptions{VariableStyle: clikgate.VariableStyle(str(m, "variable_style")), ValuesTimeout: time.Duration(intOf(m["values_timeout_ms"])) * time.Millisecond}
}

// messagesStep runs messages.*.
func (r *caseRun) messagesStep(ctx context.Context, call string, a map[string]any) (result any, err error, handled bool) {
	m := r.client.Messages
	ro := reqOpts(a)
	channel := clikgate.MessageChannel(str(a, "channel"))
	handled = true
	switch call {
	case "messages.fill":
		values, _ := a["values"].(map[string]any)
		var text string
		if text, err = m.Fill(str(a, "content"), values, clikgate.FillOptions{Format: clikgate.FillFormat(str(a, "format")), Style: clikgate.VariableStyle(str(a, "style")), Variables: fillVariables(a["variables"])}); err == nil {
			result = map[string]any{"value": text}
		}
	case "messages.set_variables":
		list, _ := a["variables"].([]any)
		variables := make([]clikgate.MessageVariable, len(list))
		for i, item := range list {
			given, _ := item.(map[string]any)
			variables[i] = clikgate.MessageVariable{Name: str(given, "name"), Description: str(given, "description")}
		}
		err = m.SetVariables(variables)
	case "messages.declare":
		result, err = model(m.Declare(ctx, ro...))
	case "messages.opt_out", "messages.opt_in":
		at, aerr := dateArg("at", a["at"])
		if aerr != nil {
			return nil, aerr, true
		}
		do := m.OptOut
		if call == "messages.opt_in" {
			do = m.OptIn
		}
		err = do(ctx, str(a, "customer_id"), channel, clikgate.OptOutParams{At: at}, ro...)
	case "messages.report_opt_outs":
		list, _ := a["opt_outs"].([]any)
		items := make([]clikgate.OptOutItem, len(list))
		for i, item := range list {
			given, _ := item.(map[string]any)
			at, aerr := dateArg("at", given["at"])
			if aerr != nil {
				return nil, aerr, true
			}
			items[i] = clikgate.OptOutItem{CustomerID: str(given, "customer_id"), Channel: clikgate.MessageChannel(str(given, "channel")), OptedOut: optBoolArg(given, "opted_out"), At: at}
		}
		result, err = model(m.ReportOptOuts(ctx, items, ro...))
	case "messages.get_opt_outs":
		result, err = model(m.GetOptOuts(ctx, str(a, "customer_id"), ro...))
	case "messages.report_delivery":
		list, _ := a["reports"].([]any)
		reports := make([]clikgate.DeliveryReport, len(list))
		for i, item := range list {
			given, _ := item.(map[string]any)
			at, aerr := dateArg("at", given["at"])
			if aerr != nil {
				return nil, aerr, true
			}
			reports[i] = clikgate.DeliveryReport{ID: str(given, "id"), Status: str(given, "status"), At: at}
		}
		result, err = model(m.ReportDelivery(ctx, reports, ro...))
	case "messages.start":
		result, err = model(m.Start(ctx, str(a, "id"), str(a, "lease_id"), clikgate.StartParams{AttemptID: str(a, "attempt_id")}, ro...))
	case "messages.result":
		result, err = model(m.Result(ctx, str(a, "id"), str(a, "lease_id"), outcomeArg(a), clikgate.ResultParams{AttemptID: str(a, "attempt_id")}, ro...))
	case "messages.poll":
		var app *messagesApp
		if app, err = r.registerApp(a); err == nil {
			err = seam.PollMessages(ctx, m)
			result = app.seen()
		}
	case "messages.webhook":
		result, err = r.messagesWebhook(a)
	default:
		handled = false
	}
	return result, err, handled
}

func fillVariables(v any) []clikgate.FillVariable {
	list, ok := v.([]any)
	if !ok {
		return nil
	}
	out := make([]clikgate.FillVariable, len(list))
	for i, item := range list {
		given, _ := item.(map[string]any)
		out[i] = clikgate.FillVariable{Name: str(given, "name"), Source: str(given, "source"), Kind: str(given, "kind"), Fallback: optString(given, "fallback"), Value: given["value"]}
	}
	return out
}

func outcomeArg(v any) clikgate.SendOutcome {
	m, _ := v.(map[string]any)
	return clikgate.SendOutcome{Status: str(m, "status"), Code: str(m, "code"), RetryAfter: time.Duration(intOf(m["retry_after_seconds"])) * time.Second}
}

// messagesApp is the application a poll or webhook step describes, and what its functions got.
type messagesApp struct {
	mu          sync.Mutex
	sent        []any
	valuesCalls []any
}

func (app *messagesApp) seen() map[string]any {
	app.mu.Lock()
	defer app.mu.Unlock()
	return map[string]any{"sent": append([]any{}, app.sent...), "values_calls": append([]any{}, app.valuesCalls...)}
}

// act does what a step says of a function: waits, then throws, or returns false to go on.
func act(v any) error {
	m, _ := v.(map[string]any)
	if ms := intOf(m["delay_ms"]); ms > 0 {
		time.Sleep(time.Duration(ms) * time.Millisecond)
	}
	if text, throws := m["throw"].(string); throws {
		return errors.New(text)
	}
	return nil
}

// registerApp sets the application's functions on the client.
func (r *caseRun) registerApp(a map[string]any) (*messagesApp, error) {
	app := &messagesApp{}
	m := r.client.Messages
	if values, ok := a["values"].(map[string]any); ok {
		m.OnValues(func(_ context.Context, request clikgate.ValuesRequest) (map[string]any, error) {
			app.mu.Lock()
			app.valuesCalls = append(app.valuesCalls, map[string]any{"customer_id": request.CustomerID, "needed": request.Needed, "channel": request.Channel})
			app.mu.Unlock()
			if err := act(values); err != nil {
				return nil, err
			}
			given, _ := values["return"].(map[string]any)
			return given, nil
		})
	}
	if contact, ok := a["contact"].(map[string]any); ok {
		m.OnContact(func(context.Context, clikgate.ContactRequest) (any, error) {
			if err := act(contact); err != nil {
				return nil, err
			}
			if has(contact, "outcome") {
				return outcomeArg(contact["outcome"]), nil
			}
			return contact["return"], nil
		})
	}
	send, _ := a["send"].(map[string]any)
	for _, channel := range stringList(a["channels"]) {
		err := m.OnSend(clikgate.MessageChannel(channel), func(_ context.Context, message *clikgate.Message) (clikgate.SendOutcome, error) {
			app.mu.Lock()
			app.sent = append(app.sent, messageWire(message))
			app.mu.Unlock()
			return outcomeArg(send["outcome"]), act(send)
		})
		if err != nil {
			return nil, err
		}
	}
	return app, nil
}

// messageWire is what a send function got, in wire names: a field that isn't given is null.
func messageWire(m *clikgate.Message) map[string]any {
	out := map[string]any{"id": m.ID, "channel": m.Channel, "customer_id": m.CustomerID, "livemode": m.Livemode, "flow_id": orNull(m.FlowID),
		"step_id": orNull(m.StepID), "purpose": orNull(m.Purpose), "expires_at": m.ExpiresAt, "contact": m.Contact}
	switch {
	case m.Email != nil:
		e := m.Email
		var data any
		if e.TemplateData != nil {
			data = e.TemplateData
		}
		out["email"] = map[string]any{"subject": e.Subject, "from_name": orNull(e.FromName), "html": orNull(e.HTML), "text": orNull(e.Text),
			"provider_template_id": orNull(e.ProviderTemplateID), "template_data": data, "headers": e.Headers}
	case m.SMS != nil:
		out["sms"] = map[string]any{"text": m.SMS.Text}
	case m.Push != nil:
		p := m.Push
		out["push"] = map[string]any{"app_id": orNull(p.AppID), "title": p.Title, "body": p.Body, "image_url": orNull(p.ImageURL), "deep_link": orNull(p.DeepLink), "rich": richWire(p.Rich)}
	}
	return out
}

// messagesWebhook sends one request to the webhook route.
func (r *caseRun) messagesWebhook(a map[string]any) (any, error) {
	app, err := r.registerApp(a)
	if err != nil {
		return nil, err
	}
	secrets := stringList(a["secret"])
	if len(secrets) == 0 {
		secrets = []string{str(a, "secret")} // null: an empty one, so none from the environment is used
	}
	body, err := bytesArg("raw_body", a["raw_body"])
	if err != nil {
		return nil, err
	}
	method := str(a, "method")
	if method == "" {
		method = http.MethodPost
	}
	request := httptest.NewRequest(method, "/clikgate/messages", strings.NewReader(string(body)))
	headers, _ := a["headers"].(map[string]any)
	for name, value := range headers {
		text, _ := value.(string)
		request.Header.Set(name, text)
	}
	recorder := httptest.NewRecorder()
	r.client.Messages.Handler(secrets...).ServeHTTP(recorder, request)
	result := app.seen()
	result["status"], result["body"] = recorder.Code, nil
	if recorder.Body.Len() > 0 {
		result["body"] = json.RawMessage(recorder.Body.Bytes())
	}
	return result, nil
}

// richWire is message.push.rich as wire JSON (SPEC 42.1): null for a plain push.
func richWire(r *clikgate.RichPush) any {
	if r == nil {
		return nil
	}
	var expires any
	if r.ExpiresAt > 0 {
		expires = r.ExpiresAt
	}
	return map[string]any{"design_id": r.DesignID, "version": r.Version, "variant": orNull(r.Variant), "group": r.Group, "template": r.Template,
		"android_data": r.AndroidData, "values": r.Values, "expires_at": expires}
}
