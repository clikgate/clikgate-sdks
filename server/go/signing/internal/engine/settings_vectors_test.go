package engine

// Runs settings.json and withdrawals.json of server/conformance/vectors/signing: the signed delivery settings and
// the withdrawal notices, as a signer reads them and as an app takes them in.
//
// Failures name the case only, never a key or a document.

import (
	"testing"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// trustOf makes the trust of a case: its keys and mode, in the app every case uses.
func trustOf(value any) AppTrust {
	app, _ := value.(map[string]any)
	return AppTrust{Keys: TrustedKeys(textList(app["signing_keys"])), Mode: sigcore.Mode(str(app["mode"])), Platform: "android", Identifier: "com.payease.app"}
}

// heldOf reads the settings a case says the app holds.
func heldOf(value any) *HeldSettings {
	fields, ok := value.(map[string]any)
	if !ok {
		return nil
	}
	signatures, _ := fields["signatures"].([]any)
	return &HeldSettings{Signed: str(fields["signed"]), Signatures: signatures}
}

// settingsStateOf makes the state of a settings case, with what it holds.
func settingsStateOf(value any) *AppState {
	fields, _ := value.(map[string]any)
	state := stateOf(value)
	state.Settings = heldOf(fields["held"])
	return state
}

func settingsStateAs(state *AppState) map[string]any {
	return map[string]any{"versions": state.Versions, "held": state.Settings}
}

// unsignedOf reads the unsigned settings of a case.
func unsignedOf(value any) UnsignedSettings {
	fields, _ := value.(map[string]any)
	out := UnsignedSettings{QuietScreens: textList(fields["quiet_screens"]), QuietWords: textList(fields["quiet_words"])}
	if limits, ok := fields["limits"].(map[string]any); ok {
		out.Limits = &sigcore.DeliveryLimits{PerDay: number(limits["per_day"]), PerWeek: number(limits["per_week"]), OverlaysPerSession: number(limits["overlays_per_session"])}
	}
	if fields["web_domains"] != nil {
		out.WebDomains = textList(fields["web_domains"])
	}
	return out
}

func checkSigningInput(t *testing.T, file map[string]any) {
	t.Helper()
	given, _ := file["signing_input"].(map[string]any)
	input := sigcore.SigningInput(sigcore.SignaturePurpose(str(given["purpose"])), str(given["key_id"]), []byte(str(given["text"])))
	if string(input) != str(given["input"]) {
		t.Errorf("another signing input")
	}
}

func TestVectorsSettings(t *testing.T) {
	file := loadVectors(t, "settings.json")
	for _, item := range items(t, file, "documents") {
		name := str(item["name"])
		if _, problem := sigcore.ReadSettingsDocument(str(item["text"])); problem != nil {
			t.Errorf("documents case %s doesn't read", name)
		}
		if sigcore.HexEncode(sigcore.SHA256([]byte(str(item["text"])))) != str(item["sha256"]) {
			t.Errorf("another hash in documents case %s", name)
		}
	}
	for _, item := range items(t, file, "invalid_documents") {
		name := str(item["name"])
		var got any = "accepted"
		if _, problem := sigcore.ReadSettingsDocument(str(item["text"])); problem != nil {
			got = problemAs(problem)
		}
		if !same(t, got, item["problem"]) {
			t.Errorf("mismatch in invalid_documents case %s", name)
		}
	}
	checkSigningInput(t, file)
	for _, item := range items(t, file, "cases") {
		name := str(item["name"])
		trust := trustOf(item["app"])
		now := number(item["now"])
		state := settingsStateOf(item["state"])
		var result any
		if item["signed_settings"] != nil {
			got := AcceptSettings(item["signed_settings"], trust, state, now)
			if got.OK {
				result = map[string]any{"ok": true, "key_id": got.KeyID, "version": got.Document.Version}
			} else {
				result = map[string]any{"ok": false, "failure": got.Failure}
			}
		}
		if !same(t, result, item["result"]) {
			t.Errorf("mismatch in the result of case %s", name)
		}
		if !same(t, CurrentSettings(unsignedOf(item["unsigned"]), trust, state, now), item["in_force"]) {
			t.Errorf("mismatch in the settings in force of case %s", name)
		}
		if !same(t, settingsStateAs(state), item["state_after"]) {
			t.Errorf("mismatch in the state after case %s", name)
		}
		// The same through a manifest
		again := settingsStateOf(item["state"])
		VerifyManifest(map[string]any{"signed_settings": item["signed_settings"], "messages": []any{}}, trust, again, now, VerifyOptions{})
		if !same(t, settingsStateAs(again), item["state_after"]) {
			t.Errorf("mismatch in the state after case %s through a manifest", name)
		}
	}
	for i, item := range items(t, file, "message_limits") {
		var own *int64
		if item["own"] != nil {
			value := number(item["own"])
			own = &value
		}
		if MessageLimit(own, number(item["organisation"])) != number(item["limit"]) {
			t.Errorf("mismatch in message_limits case %d", i)
		}
	}
}

func TestVectorsWithdrawals(t *testing.T) {
	file := loadVectors(t, "withdrawals.json")
	for _, item := range items(t, file, "notices") {
		name := str(item["name"])
		var got any
		if _, problem := sigcore.ReadWithdrawalNotice(str(item["text"])); problem != nil {
			got = problemAs(problem)
		}
		if !same(t, got, item["problem"]) {
			t.Errorf("mismatch in notices case %s", name)
		}
	}
	checkSigningInput(t, file)
	now := number(file["now"])
	for _, item := range items(t, file, "accept") {
		name := str(item["name"])
		trust := trustOf(item["app"])
		state := stateOf(item["state"])
		var withdrawn any
		if got := AcceptWithdrawal(item["notice"], trust, state); got != nil {
			withdrawn = got
		}
		if !same(t, withdrawn, item["withdrawn"]) {
			t.Errorf("mismatch in what accept case %s withdrew", name)
		}
		if !same(t, state.Versions, item["versions_after"]) {
			t.Errorf("mismatch in the versions after accept case %s", name)
		}
		// The same through a manifest
		again := stateOf(item["state"])
		VerifyManifest(map[string]any{"withdrawals": []any{item["notice"]}, "messages": []any{}}, trust, again, now, VerifyOptions{})
		if !same(t, again.Versions, item["versions_after"]) {
			t.Errorf("mismatch in the versions after accept case %s through a manifest", name)
		}
	}
	keys := vectorKeys(t)
	trust := AppTrust{
		Keys:     TrustedKeys([]string{keys["ed25519 live key 1"].public.Text, keys["ed25519 backup key 1"].public.Text, keys["ed25519 test key 1"].public.Text}),
		Mode:     sigcore.ModeLive,
		Platform: "android", Identifier: "com.payease.app",
	}
	for _, item := range items(t, file, "after") {
		name := str(item["name"])
		state := NewAppState()
		if AcceptWithdrawal(file["example"], trust, state) == nil {
			t.Fatalf("the example notice has no effect")
		}
		result := VerifyMessage(item["entry"], trust, state, now, VerifyOptions{PreviewID: str(item["preview_id"])})
		if !same(t, resultAs(result), item["result"]) {
			t.Errorf("mismatch in after case %s", name)
		}
	}
}

// problemAs writes a problem as the vectors do.
func problemAs(problem *sigcore.DocumentProblem) map[string]any {
	out := map[string]any{"code": problem.Code}
	if problem.Path != nil {
		out["path"] = *problem.Path
	}
	if problem.Detail != "" {
		out["detail"] = problem.Detail
	}
	return out
}
