package engine

// Runs the vector files of server/conformance/vectors/signing that this package covers, the way the reference's
// runner (server/signing/test/vectors.test.ts) does: rules.json; requests.json (all but the route section, which
// belongs to the signing route); verification.json; revocations.json.
//
// Failures name the case only, never a key, a document or a message.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/clikgate/clikgate-go/internal/textrules"
	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// vectorDir is where the vector files are, from this package's directory (server/go/signing/internal/engine).
var vectorDir = filepath.Join("..", "..", "..", "..", "conformance", "vectors", "signing")

// loadVectors reads one vector file with numbers as float64, the way sigcore.ParseJSON reads a request.
func loadVectors(t *testing.T, name string) map[string]any {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(vectorDir, name))
	if err != nil {
		t.Fatalf("cannot read the vector file %s", name)
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("cannot decode the vector file %s", name)
	}
	return out
}

func items(t *testing.T, file map[string]any, section string) []map[string]any {
	t.Helper()
	list, ok := file[section].([]any)
	if !ok {
		t.Fatalf("the vector section %s is missing", section)
	}
	out := make([]map[string]any, len(list))
	for i, item := range list {
		out[i], _ = item.(map[string]any)
	}
	return out
}

func str(value any) string {
	text, _ := value.(string)
	return text
}

func textList(value any) []string {
	list, _ := value.([]any)
	out := make([]string, 0, len(list))
	for _, item := range list {
		out = append(out, str(item))
	}
	return out
}

func number(value any) int64 {
	n, _ := value.(float64)
	return int64(n)
}

func joinParts(value any) string {
	return strings.Join(textList(value), "")
}

// plain gives a value as JSON gives it back: what the reference's plain() does.
func plain(t *testing.T, value any) any {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("cannot write a value as JSON")
	}
	var out any
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("cannot read a value back")
	}
	return out
}

func same(t *testing.T, got, want any) bool {
	t.Helper()
	return reflect.DeepEqual(plain(t, got), plain(t, want))
}

// vectorKey is one key of keys.json, ready to sign.
type vectorKey struct {
	public  sigcore.PublicKey
	signing sigcore.SigningKey
	// secretText is the cgsk_… text; secretHex the key's bytes. Tests look for them in what is shown.
	secretText string
	secretHex  string
}

var keysOnce struct {
	keys map[string]vectorKey
}

func vectorKeys(t *testing.T) map[string]vectorKey {
	t.Helper()
	if keysOnce.keys != nil {
		return keysOnce.keys
	}
	out := map[string]vectorKey{}
	for _, item := range items(t, loadVectors(t, "keys.json"), "keys") {
		name := str(item["name"])
		raw, ok := sigcore.HexDecode(str(item["secret_hex"]))
		if !ok {
			t.Fatalf("vector key %s doesn't read", name)
		}
		secret, err := sigcore.MakeSecretKey(sigcore.KeyRole(str(item["role"])), sigcore.KeyAlgorithm(str(item["algorithm"])), raw)
		if err != nil {
			t.Fatalf("vector key %s doesn't read", name)
		}
		signing, err := sigcore.LocalSigningKey(secret)
		if err != nil {
			t.Fatalf("vector key %s can't sign", name)
		}
		out[name] = vectorKey{public: signing.PublicKey(), signing: signing, secretText: joinParts(item["secret_parts"]), secretHex: str(item["secret_hex"])}
	}
	keysOnce.keys = out
	return out
}

func pick(t *testing.T, names any) []KeyInput {
	t.Helper()
	keys := vectorKeys(t)
	out := []KeyInput{}
	for _, name := range textList(names) {
		key, ok := keys[name]
		if !ok {
			t.Fatalf("no vector key %s", name)
		}
		out = append(out, OwnKey(key.signing))
	}
	return out
}

// quietLogger keeps nothing.
type quietLogger struct{}

func (quietLogger) Info(string, Fields)  {}
func (quietLogger) Warn(string, Fields)  {}
func (quietLogger) Error(string, Fields) {}
func (quietLogger) Debug(string, Fields) {}

func noEnv(string) (string, bool) { return "", false }

func mustRules(t *testing.T, name string, yaml string) *Rules {
	t.Helper()
	rules, err := ParseRules([]byte(yaml))
	if err != nil {
		t.Fatalf("the settings of case %s don't read", name)
	}
	return rules
}

// summary gives the settings as the vectors write them out.
func summary(rules *Rules) map[string]any {
	domains := func(list []textrules.DomainPattern) []string {
		out := []string{}
		for _, item := range list {
			out = append(out, patternText(item))
		}
		return out
	}
	orNil := func(list []string) any {
		if list == nil {
			return nil
		}
		return list
	}
	var organization any
	if rules.Organization != "" {
		organization = rules.Organization
	}
	var webhook, links, keys any
	if w := rules.Approval.Webhook; w != nil {
		webhook = map[string]any{"url": w.URL, "secret_env": w.SecretEnv}
	}
	if l := rules.Approval.Links; l != nil {
		textOrNil := func(text string) any {
			if text == "" {
				return nil
			}
			return text
		}
		links = map[string]any{
			"base_url": l.BaseURL, "slack_webhook_env": textOrNil(l.SlackWebhookEnv), "notify_webhook": textOrNil(l.NotifyWebhook),
			"notify_secret_env": textOrNil(l.NotifySecretEnv), "image_hosts": domains(l.ImageHosts), "max_per_hour": l.MaxPerHour,
		}
	}
	if k := rules.Keys; k != nil {
		keys = map[string]any{"live": k.Live, "backup": k.Backup, "test": k.Test}
	}
	publicKeys := []string{}
	for _, key := range rules.PublicKeys {
		publicKeys = append(publicKeys, key.Text)
	}
	return map[string]any{
		"mode":             rules.Mode,
		"organization":     organization,
		"web":              map[string]any{"domains": domains(rules.Web.Domains), "link_domains": domains(rules.Web.LinkDomains), "parameters": rules.Web.Parameters},
		"app":              map[string]any{"schemes": rules.App.Schemes, "paths": rules.App.Paths, "other_paths": rules.App.OtherPaths},
		"custom_actions":   rules.CustomActions,
		"placeholders":     rules.Text.Placeholders,
		"translation_keys": rules.Text.TranslationKeys,
		"languages":        orNil(rules.Languages),
		"publishers":       map[string]any{"email_domains": orNil(rules.Publishers.EmailDomains), "roles": orNil(rules.Publishers.Roles)},
		"approval": map[string]any{
			"test_messages": rules.Approval.TestMessages, "live_previews": rules.Approval.LivePreviews,
			"timeout_hours": rules.Approval.TimeoutHours, "webhook": webhook, "links": links,
		},
		"limits":      map[string]any{"requests_per_hour": rules.Limits.RequestsPerHour, "max_days": rules.Limits.MaxDays, "max_start_days": rules.Limits.MaxStartDays},
		"keys":        keys,
		"public_keys": publicKeys,
	}
}

func TestVectorsRules(t *testing.T) {
	file := loadVectors(t, "rules.json")
	for _, item := range items(t, file, "settings") {
		name := str(item["name"])
		rules, err := ParseRules([]byte(str(item["yaml"])))
		if err != nil || !same(t, summary(rules), item["settings"]) {
			t.Errorf("mismatch in settings case %s", name)
		}
	}
	if !same(t, summary(DefaultRules()), file["defaults"]) {
		t.Errorf("mismatch in the defaults")
	}
	if rules, err := LoadRules(nil); err != nil || !same(t, summary(rules), file["defaults"]) {
		t.Errorf("mismatch in the defaults read from nil")
	}
	for _, item := range items(t, file, "invalid_settings_bytes") {
		name := str(item["name"])
		data, err := base64.StdEncoding.DecodeString(str(item["bytes_base64"]))
		if err != nil {
			t.Fatalf("case %s doesn't decode", name)
		}
		var line any
		if _, err := ParseRules(data); err != nil {
			var problem *RulesError
			if errors.As(err, &problem) {
				line = float64(problem.Line)
			} else {
				line = float64(-1)
			}
		}
		if !reflect.DeepEqual(line, item["error_line"]) {
			t.Errorf("mismatch in invalid_settings_bytes case %s", name)
		}
	}
	for _, item := range items(t, file, "settings_in_code") {
		name := str(item["name"])
		settings, _ := item["settings"].(map[string]any)
		rules, err := LoadRules(settings)
		if err != nil || rules.Source != str(item["digest"]) || !same(t, summary(rules), item["read"]) {
			t.Errorf("mismatch in settings_in_code case %s", name)
		}
	}
	for _, item := range items(t, file, "delivery_settings") {
		name := str(item["name"])
		fromFile, err := ParseRules([]byte(str(item["yaml"])))
		if err != nil {
			t.Errorf("delivery_settings case %s doesn't read from a file", name)
			continue
		}
		inCode, _ := item["settings_in_code"].(map[string]any)
		fromCode, err := LoadRules(inCode)
		if err != nil {
			t.Errorf("delivery_settings case %s doesn't read from code", name)
			continue
		}
		for _, read := range []*Rules{fromFile, fromCode} {
			delivery := map[string]any{"max_per_day": read.Delivery.MaxPerDay, "max_per_week": read.Delivery.MaxPerWeek, "max_overlays_per_session": read.Delivery.MaxOverlaysPerSession, "allow_quiet_defaults_off": read.Delivery.AllowQuietDefaultsOff}
			if !same(t, delivery, item["delivery"]) {
				t.Errorf("mismatch in delivery_settings case %s", name)
			}
		}
	}
	for _, item := range items(t, file, "invalid_settings_in_code") {
		name := str(item["name"])
		settings, _ := item["settings"].(map[string]any)
		if keys, ok := settings["keys"].(map[string]any); ok && keys["live_parts"] != nil {
			settings = map[string]any{"keys": map[string]any{"live": joinParts(keys["live_parts"])}}
		}
		_, err := LoadRules(settings)
		var problem *RulesError
		if !errors.As(err, &problem) || problem.Message != str(item["error"]) {
			t.Errorf("mismatch in invalid_settings_in_code case %s", name)
		}
	}
	for i, item := range items(t, file, "redacted_messages") {
		if Redact(joinParts(item["message_parts"])) != str(item["redacted"]) {
			t.Errorf("mismatch in redacted_messages case %d", i)
		}
	}
	for _, item := range items(t, file, "invalid_settings") {
		name := str(item["name"])
		yaml, ok := item["yaml"].(string)
		if !ok {
			yaml = joinParts(item["yaml_parts"])
		}
		want, _ := item["error"].(map[string]any)
		_, err := ParseRules([]byte(yaml))
		var problem *RulesError
		if !errors.As(err, &problem) || float64(problem.Line) != want["line"] || problem.Message != str(want["message"]) {
			t.Errorf("mismatch in invalid_settings case %s", name)
		}
	}
	for _, item := range items(t, file, "checks") {
		name := str(item["name"])
		document, problem := sigcore.ReadMessageDocument(str(item["document"]), sigcore.DocumentSigned)
		if problem != nil {
			t.Errorf("the document of case %s doesn't read", name)
			continue
		}
		rules := DefaultRules()
		if settings, ok := item["settings"].(string); ok {
			rules = mustRules(t, name, settings)
		}
		enforce, _ := item["enforce"].(bool)
		found := CheckMessage(document, rules, 0, enforce, CheckContext{LinkDomains: textList(item["link_domains"])})
		if !same(t, found, item["reasons"]) {
			t.Errorf("mismatch in checks case %s", name)
		}
	}
}

// approvalAnswer is what the approval callback of a case answers: see the description of requests.json.
func approvalAnswer(answer string, view ApprovalView) ApprovalAnswer {
	other := strings.Repeat("0", 64)
	approver := "ngozi@payease.com"
	switch answer {
	case "approved":
		return view.Approve(view.DocumentsSHA256, approver)
	case "refused":
		return view.Refuse(view.DocumentsSHA256, approver)
	case "approved_earlier_for_other_documents":
		return view.Approve(other, approver)
	case "approved_with_no_hash":
		return ApprovalAnswer{Decision: DecisionApproved, Approver: &approver}
	case "approved_without_the_documents":
		return ApprovalAnswer{Decision: DecisionApproved}
	case "approved_for_other_documents":
		return ApprovalAnswer{Decision: DecisionApproved, DocumentsSHA256: &other}
	}
	return ApprovalAnswer{Decision: answer}
}

func withField(request map[string]any, name string, value any) map[string]any {
	out := make(map[string]any, len(request))
	for key, item := range request {
		out[key] = item
	}
	out[name] = value
	return out
}

func TestVectorsRequests(t *testing.T) {
	ctx := context.Background()
	file := loadVectors(t, "requests.json")
	for _, item := range items(t, file, "cases") {
		name := str(item["name"])
		setup, _ := item["signer"].(map[string]any)
		clock := number(setup["now"])
		options := Options{
			Key: pick(t, setup["key"]), BackupKey: pick(t, setup["backup_key"]), TestKey: pick(t, setup["test_key"]),
			Now: func() time.Time { return time.Unix(clock, 0) }, Env: noEnv, Logger: quietLogger{}, SDK: "vectors",
		}
		if settings, ok := setup["settings"].(string); ok {
			options.Rules = mustRules(t, name, settings)
		}
		if answer, ok := setup["approve"].(string); ok {
			options.Approve = func(_ context.Context, view ApprovalView) (ApprovalAnswer, error) {
				if later, ok := setup["now_at_signing"].(float64); ok {
					clock = int64(later)
				}
				return approvalAnswer(answer, view), nil
			}
		}
		signer, err := NewSigner(ctx, options)
		if err != nil || signer == nil {
			t.Errorf("no signer for case %s", name)
			continue
		}
		signer.NoteRevoked(textList(setup["revoked_key_ids"]))
		var handle HandleOptions
		if modes, ok := setup["modes"].([]any); ok {
			handle.Modes = []sigcore.Mode{}
			for _, mode := range modes {
				handle.Modes = append(handle.Modes, sigcore.Mode(str(mode)))
			}
		}
		request, _ := item["request"].(map[string]any)
		for _, id := range setup["earlier_request_ids"].([]any) {
			if _, err := signer.Handle(ctx, withField(request, "id", id), handle); err != nil {
				t.Errorf("an earlier request of case %s failed", name)
			}
		}
		for _, documents := range setup["earlier_documents"].([]any) {
			if _, err := signer.Handle(ctx, withField(request, "documents", documents), handle); err != nil {
				t.Errorf("an earlier request of case %s failed", name)
			}
		}
		response, err := signer.Handle(ctx, request, handle)
		if err != nil {
			t.Errorf("case %s failed", name)
			continue
		}
		got, _ := plain(t, response).(map[string]any)
		want, _ := item["response"].(map[string]any)
		if deterministic, _ := item["deterministic"].(bool); deterministic {
			if !reflect.DeepEqual(got, want) {
				t.Errorf("mismatch in case %s", name)
			}
			continue
		}
		// ECDSA: the signatures differ every time; everything else is the same, and both sets verify
		if !reflect.DeepEqual(withField(got, "signatures", nil), withField(want, "signatures", nil)) {
			t.Errorf("mismatch in case %s", name)
		}
		texts := textList(request["documents"])
		if signed, ok := got["signed_documents"]; ok {
			texts = textList(signed)
		}
		for _, signatures := range []any{got["signatures"], want["signatures"]} {
			lists, _ := signatures.([]any)
			if len(lists) != len(texts) {
				t.Errorf("mismatch in the signatures of case %s", name)
				continue
			}
			for index, list := range lists {
				for _, entry := range list.([]any) {
					fields, _ := entry.(map[string]any)
					signature := sigcore.Signature{KID: str(fields["kid"]), Sig: str(fields["sig"])}
					good := false
					for _, key := range signer.PublicKeys() {
						if key.KeyID == signature.KID {
							purpose := sigcore.PurposeInAppMessage
							switch str(request["purpose"]) {
							case PurposeSetupCheck:
								purpose = sigcore.PurposeSetupCheck
							case PurposeSettings:
								purpose = sigcore.PurposeInAppSettings
							case PurposeWithdraw:
								purpose = sigcore.PurposeWithdrawal
							}
							good = sigcore.VerifyDocument(key, purpose, []byte(texts[index]), signature)
						}
					}
					if !good {
						t.Errorf("a signature of case %s doesn't verify", name)
					}
				}
			}
		}
	}

	for i, item := range items(t, file, "startup_lines") {
		setup, _ := item["signer"].(map[string]any)
		options := Options{Key: pick(t, setup["key"]), BackupKey: pick(t, setup["backup_key"]), TestKey: pick(t, setup["test_key"]), Env: noEnv, Logger: quietLogger{}}
		// Settings read from a file are named by the file's path; settings given as text here stand for settings in code
		if settings, ok := setup["settings"].(string); ok {
			if path, ok := setup["settings_path"].(string); ok {
				options.RulesPath = path
				options.ReadFile = func(string) ([]byte, error) { return []byte(settings), nil }
			} else {
				options.Rules = mustRules(t, "startup line", settings)
			}
		}
		signer, err := NewSigner(ctx, options)
		if err != nil || signer == nil || signer.StartupLine(str(item["transport"])) != str(item["line"]) {
			t.Errorf("mismatch in startup line %d", i)
		}
	}

	if !regexp.MustCompile(`^` + str(file["request_key_pattern"]) + `$`).MatchString(str(file["route_request_key"])) {
		t.Errorf("the route request key doesn't match its pattern")
	}
	if requestKeyShape.String() != `^`+str(file["request_key_pattern"])+`$` {
		t.Errorf("the request key pattern differs")
	}
	for _, item := range items(t, file, "route_signatures") {
		problem := CheckRequestSignature([]byte(str(item["body"])), str(item["header"]), str(item["request_key"]), number(item["now"]))
		want := str(item["problem"])
		if problem != want {
			t.Errorf("mismatch in route_signatures case %s", str(item["name"]))
		}
	}
	ranges := []AddressRange{}
	for _, text := range textList(file["address_ranges"]) {
		r, ok := ReadAddressRange(text)
		if !ok {
			t.Fatalf("an address range of the vectors doesn't read")
		}
		ranges = append(ranges, r)
	}
	for _, item := range items(t, file, "addresses") {
		if AddressAllowed(str(item["address"]), ranges) != item["allowed"] {
			t.Errorf("mismatch for address %s", str(item["address"]))
		}
	}
	for _, text := range textList(file["invalid_address_ranges"]) {
		if _, ok := ReadAddressRange(text); ok {
			t.Errorf("mismatch for invalid address range %q", text)
		}
	}
	for i, item := range items(t, file, "client_addresses") {
		address, ok := ClientAddress(str(item["remote_address"]), str(item["forwarded_for"]), int(number(item["trusted_proxies"])))
		var got any
		if ok {
			got = address
		}
		if !reflect.DeepEqual(got, item["address"]) {
			t.Errorf("mismatch in client_addresses case %d", i)
		}
	}
	for i, item := range items(t, file, "key_lists") {
		if !same(t, SplitKeyList(str(item["value"])), item["items"]) {
			t.Errorf("mismatch in key_lists case %d", i)
		}
	}
	for i, item := range items(t, file, "emails") {
		if IsEmail(str(item["email"])) != item["accepted"] {
			t.Errorf("mismatch in emails case %d", i)
		}
	}
	for i, item := range items(t, file, "chat_texts") {
		if ChatText(str(item["text"])) != str(item["chat"]) {
			t.Errorf("mismatch in chat_texts case %d", i)
		}
	}
}

func stateOf(value any) *AppState {
	fields, _ := value.(map[string]any)
	state := NewAppState()
	for _, id := range textList(fields["revoked_key_ids"]) {
		state.Revoked[id] = true
	}
	versions, _ := fields["versions"].(map[string]any)
	for id, version := range versions {
		state.Versions[id] = number(version)
	}
	return state
}

func stateAs(state *AppState) map[string]any {
	revoked := []string{}
	for id := range state.Revoked {
		revoked = append(revoked, id)
	}
	// One key at most is revoked in a case, so the order of a Go map doesn't matter here
	return map[string]any{"revoked_key_ids": revoked, "versions": state.Versions}
}

func resultAs(result VerificationResult) map[string]any {
	if result.OK {
		return map[string]any{"ok": true, "key_id": result.KeyID}
	}
	return map[string]any{"ok": false, "failure": result.Failure}
}

func TestVectorsVerification(t *testing.T) {
	file := loadVectors(t, "verification.json")
	for _, item := range items(t, file, "cases") {
		name := str(item["name"])
		state := stateOf(item["state"])
		app, _ := item["app"].(map[string]any)
		trust := AppTrust{Keys: TrustedKeys(textList(app["signing_keys"])), Mode: sigcore.Mode(str(app["mode"])), Platform: str(app["platform"]), Identifier: str(app["identifier"])}
		paired, _ := item["paired"].(bool)
		options := VerifyOptions{Paired: paired, PreviewID: str(item["preview_id"])}
		now := number(item["now"])
		result := VerifyMessage(item["entry"], trust, state, now, options)
		if !same(t, resultAs(result), item["result"]) {
			t.Errorf("mismatch in the result of case %s", name)
		}
		if (result.OK && MayShowNow(result.Document, trust, now, options)) != item["may_show"] {
			t.Errorf("mismatch in may_show of case %s", name)
		}
		if !same(t, stateAs(state), item["state_after"]) {
			t.Errorf("mismatch in the state after case %s", name)
		}
	}
	keys := vectorKeys(t)
	trust := AppTrust{
		Keys:     TrustedKeys([]string{keys["ed25519 live key 1"].public.Text, keys["ed25519 backup key 1"].public.Text, keys["ed25519 test key 1"].public.Text}),
		Mode:     sigcore.ModeLive,
		Platform: "android", Identifier: "com.payease.app",
	}
	state := NewAppState()
	for _, item := range items(t, file, "manifests") {
		name := str(item["name"])
		manifest, _ := item["manifest"].(map[string]any)
		results := []map[string]any{}
		for _, result := range VerifyManifest(manifest, trust, state, number(item["now"]), VerifyOptions{}) {
			results = append(results, resultAs(result))
		}
		// From the first manifest that carried signed settings, the state names the ones the app holds
		after := stateAs(state)
		if _, seen := state.Versions[SettingsName]; seen {
			after["signed_settings"] = state.Settings
		}
		if !same(t, results, item["results"]) || !same(t, after, item["state_after"]) {
			t.Errorf("mismatch in manifest %s", name)
		}
	}
	for i, item := range items(t, file, "placeholder_values") {
		if textrules.AcceptPlaceholderValue(str(item["name"]), str(item["value"])) != item["accepted"] {
			t.Errorf("mismatch in placeholder_values case %d (%s)", i, str(item["name"]))
		}
	}
	for i, item := range items(t, file, "deep_links") {
		target, ok := OpenDeepLink(item["path"], textList(item["app_schemes"]))
		var got any
		if ok {
			got = target
		}
		if !same(t, got, item["open"]) {
			t.Errorf("mismatch in deep_links case %d", i)
		}
	}
}

func TestVectorsRevocations(t *testing.T) {
	for _, item := range items(t, loadVectors(t, "revocations.json"), "notices") {
		name := str(item["name"])
		fresh := NewAppState()
		trust := AppTrust{Keys: TrustedKeys(textList(item["signing_keys"])), Mode: sigcore.ModeLive, Platform: "android", Identifier: "com.payease.app"}
		revoked := AcceptRevocation(item["notice"], trust, fresh)
		want := str(item["revoked_key_id"])
		if revoked != want {
			t.Errorf("mismatch in revocation case %s", name)
		}
		wantState := map[string]bool{}
		if want != "" {
			wantState[want] = true
		}
		if !reflect.DeepEqual(fresh.Revoked, wantState) {
			t.Errorf("mismatch in the state after revocation case %s", name)
		}
	}
}
