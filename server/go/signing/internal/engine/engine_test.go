package engine

// Ports signing/test/engine.test.ts: how the signer is set up (where keys come from, which slot takes which key,
// the settings file, the start-up line) and what it tells the organisation's own log. The parts of
// limits.test.ts that are the signer's own (texts too large to check, a key that can't sign) are at the end.
//
// Failures name the case only, never a key.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

const (
	testNow int64 = 1796083260
	testOrg       = "org_01JE0000000000000000000000"
)

// logLine is one line a memoryLogger was told.
type logLine struct {
	level, message, code string
}

// memoryLogger keeps what it was told.
type memoryLogger struct {
	lines []logLine
}

func (l *memoryLogger) add(level, message string, fields Fields) {
	collected.Add(fmt.Sprintf("%s %s %v", level, message, fields))
	code, _ := fields["code"].(string)
	l.lines = append(l.lines, logLine{level: level, message: message, code: code})
}

func (l *memoryLogger) Info(message string, fields Fields)  { l.add("info", message, fields) }
func (l *memoryLogger) Warn(message string, fields Fields)  { l.add("warn", message, fields) }
func (l *memoryLogger) Error(message string, fields Fields) { l.add("error", message, fields) }
func (l *memoryLogger) Debug(message string, fields Fields) { l.add("debug", message, fields) }

func (l *memoryLogger) codes() []string {
	out := []string{}
	for _, line := range l.lines {
		if line.level != "debug" {
			out = append(out, line.code)
		}
	}
	return out
}

func (l *memoryLogger) has(code string) bool {
	for _, line := range l.lines {
		if line.code == code {
			return true
		}
	}
	return false
}

func (l *memoryLogger) count(code string) int {
	n := 0
	for _, line := range l.lines {
		if line.code == code {
			n++
		}
	}
	return n
}

func envOf(values map[string]string) func(string) (string, bool) {
	return func(name string) (string, bool) {
		value, ok := values[name]
		return value, ok
	}
}

// base fills in what every test signer needs: no environment, the vectors' clock, a logger that keeps quiet.
func base(options Options) Options {
	if options.Env == nil {
		options.Env = noEnv
	}
	if options.Now == nil {
		options.Now = func() time.Time { return time.Unix(testNow, 0) }
	}
	if options.Logger == nil {
		options.Logger = &memoryLogger{}
	}
	return options
}

func clockAt(now *int64) func() time.Time {
	return func() time.Time { return time.Unix(*now, 0) }
}

func newSigner(t *testing.T, options Options) *Signer {
	t.Helper()
	signer, err := NewSigner(context.Background(), base(options))
	if err != nil || signer == nil {
		t.Fatalf("the signer didn't start")
	}
	return signer
}

// codeOf gives "no error", the code of a *ConfigError, or "threw".
func codeOf(err error) string {
	if err == nil {
		return "no error"
	}
	var problem *ConfigError
	if errors.As(err, &problem) {
		return problem.Code
	}
	return "threw"
}

func startCode(options Options) string {
	_, err := NewSigner(context.Background(), base(options))
	return codeOf(err)
}

func keyText(t *testing.T, name string) KeyInput {
	t.Helper()
	return KeyText(vectorKeys(t)[name].secretText)
}

func keyIDs(keys []sigcore.SigningKey) []string {
	out := []string{}
	for _, key := range keys {
		out = append(out, key.PublicKey().KeyID)
	}
	return out
}

// testDocument is a message document as canonical text; change replaces or adds top-level fields.
func testDocument(t *testing.T, change map[string]any) string {
	t.Helper()
	fields := map[string]any{
		"v": int64(1), "type": "inapp_message", "org": testOrg, "mode": "live", "apps": "all", "message_id": "iam_1",
		"version": int64(1), "variant": nil, "preview": false, "not_before": nil, "not_after": testNow + 30*86400,
		"message": map[string]any{"schema_version": int64(1)},
	}
	for key, value := range change {
		fields[key] = value
	}
	text, err := sigcore.Canonicalize(fields)
	if err != nil {
		t.Fatalf("a test document has no canonical form")
	}
	return text
}

// testRequest is a request as sigcore.ParseJSON reads one: numbers as float64.
func testRequest(documents []string, change map[string]any) map[string]any {
	list := make([]any, len(documents))
	for i, text := range documents {
		list[i] = text
	}
	request := map[string]any{
		"protocol": float64(1), "id": "sgr_1", "purpose": "publish", "organization_id": testOrg, "mode": "live",
		"created_at": float64(testNow), "expires_at": float64(testNow + 900),
		"publisher": map[string]any{"type": "user", "email": "ada@payease.com", "role": "marketing"},
		"approver":  nil, "documents": list,
	}
	for key, value := range change {
		request[key] = value
	}
	return request
}

func handle(t *testing.T, signer *Signer, request any, options HandleOptions) *Response {
	t.Helper()
	response, err := signer.Handle(context.Background(), request, options)
	if err != nil {
		t.Fatalf("a request failed")
	}
	return response
}

func reasonCodes(response *Response) []string {
	if response.Status != StatusRefused {
		return nil
	}
	out := []string{}
	for _, reason := range response.Reasons {
		out = append(out, string(reason.Code))
	}
	return out
}

func TestSigningIsOffWithoutKeysAndOnWithKeysInTheEnvironment(t *testing.T) {
	keys := vectorKeys(t)
	if signer, err := NewSigner(context.Background(), base(Options{})); signer != nil || err != nil {
		t.Errorf("signing is on without keys")
	}
	if on, err := CheckOptions(base(Options{})); on || err != nil {
		t.Errorf("the check says signing is on without keys")
	}
	env := envOf(map[string]string{
		EnvKey: keys["ed25519 live key 1"].secretText, EnvBackupKey: keys["ed25519 backup key 1"].secretText, EnvTestKey: keys["ed25519 test key 1"].secretText,
	})
	signer := newSigner(t, Options{Env: env})
	if on, err := CheckOptions(base(Options{Env: env})); !on || err != nil {
		t.Errorf("the check says signing is off with keys in the environment")
	}
	status := signer.Status()
	if status.KeysFrom != KeysFromEnvironment {
		t.Errorf("mismatch in where the keys came from")
	}
	got := [][2]string{}
	for _, key := range status.Keys {
		got = append(got, [2]string{key.KeyID, key.Role})
	}
	want := [][2]string{{keys["ed25519 live key 1"].public.KeyID, "live"}, {keys["ed25519 backup key 1"].public.KeyID, "backup"}, {keys["ed25519 test key 1"].public.KeyID, "test"}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("mismatch in the keys loaded")
	}
	if signer, err := NewSigner(context.Background(), base(Options{Env: env, Disabled: true})); signer != nil || err != nil {
		t.Errorf("signing is on while disabled")
	}
}

func TestKeysInCodeWinAndTheEnvironmentIsNotRead(t *testing.T) {
	keys := vectorKeys(t)
	env := envOf(map[string]string{EnvKey: keys["ed25519 live key 2"].secretText, EnvTestKey: keys["ed25519 test key 1"].secretText})
	signer := newSigner(t, Options{Env: env, Key: []KeyInput{keyText(t, "ed25519 live key 1")}})
	status := signer.Status()
	if status.KeysFrom != KeysFromCode || len(status.Keys) != 1 || status.Keys[0].KeyID != keys["ed25519 live key 1"].public.KeyID {
		t.Errorf("the environment's keys were mixed in")
	}
}

func TestEachSlotTakesOnlyItsOwnKeys(t *testing.T) {
	keys := vectorKeys(t)
	live, backup, test := keys["ed25519 live key 1"], keys["ed25519 backup key 1"], keys["ed25519 test key 1"]
	cases := []struct {
		name    string
		options Options
		code    string
	}{
		{"a test key as the main key", Options{Key: []KeyInput{KeyText(test.secretText)}}, CodeKeyWrongSlot},
		{"a live key as the test key", Options{TestKey: []KeyInput{KeyText(live.secretText)}}, CodeKeyWrongSlot},
		{"a live key as the backup key", Options{BackupKey: []KeyInput{KeyText(live.secretText)}}, CodeKeyWrongSlot},
		{"a public key", Options{Key: []KeyInput{KeyText(live.public.Text)}}, CodeKeyInvalid},
		{"not a key", Options{Key: []KeyInput{KeyText("not a key")}}, CodeKeyInvalid},
	}
	for _, item := range cases {
		if startCode(item.options) != item.code {
			t.Errorf("mismatch in case %s", item.name)
		}
	}
	if _, err := CheckOptions(base(Options{Env: envOf(map[string]string{EnvKey: test.secretText})})); codeOf(err) != CodeKeyWrongSlot {
		t.Errorf("mismatch in the check of a test key in the main variable")
	}
	// After a revocation the backup key signs from the main slot
	promoted := newSigner(t, Options{Key: []KeyInput{KeyText(backup.secretText)}})
	if !reflect.DeepEqual(keyIDs(promoted.SigningKeys(sigcore.ModeLive)), []string{backup.public.KeyID}) {
		t.Errorf("the backup key doesn't sign from the main slot")
	}
	for i, bad := range []string{test.secretText, live.secretText + "x"} {
		_, err := NewSigner(context.Background(), base(Options{Key: []KeyInput{KeyText(bad)}}))
		var problem *ConfigError
		if !errors.As(err, &problem) {
			t.Errorf("bad key %d was accepted", i)
			continue
		}
		if strings.Contains(problem.Message, bad[10:40]) {
			t.Errorf("the key text is in the error message of bad key %d", i)
		}
	}
}

func TestSeveralKeysInOneSlot(t *testing.T) {
	keys := vectorKeys(t)
	live, other := keys["ed25519 live key 1"], keys["ed25519 live key 2"]
	setups := map[string]Options{
		"a list":            {Key: []KeyInput{KeyText(other.secretText), KeyText(live.secretText)}},
		"the variable":      {Env: envOf(map[string]string{EnvKey: other.secretText + ", " + live.secretText})},
		"one text":          {Key: []KeyInput{KeyText(other.secretText + " " + live.secretText)}},
		"a list of lists":   {Key: []KeyInput{KeyText(other.secretText + ","), KeyText(" " + live.secretText + "\n")}},
		"keys already made": {Key: []KeyInput{OwnKey(other.signing), OwnKey(live.signing)}},
	}
	want := []string{other.public.KeyID, live.public.KeyID}
	for name, options := range setups {
		signer := newSigner(t, options)
		if !reflect.DeepEqual(keyIDs(signer.SigningKeys(sigcore.ModeLive)), want) {
			t.Errorf("mismatch in case %s", name)
		}
	}
	signer := newSigner(t, setups["a list"])
	response := handle(t, signer, testRequest([]string{testDocument(t, nil)}, nil), HandleOptions{})
	if response.Status != StatusSigned || len(response.Signatures) != 1 || response.Signatures[0][0].KID != want[0] || response.Signatures[0][1].KID != want[1] {
		t.Errorf("the document isn't signed with every main key in order")
	}
}

func TestTheSettingsFile(t *testing.T) {
	files := map[string]string{"/etc/clikgate-signing.yaml": "mode: automatic\n", "/etc/bad.yaml": "mode: sometimes\n"}
	readFile := func(path string) ([]byte, error) {
		text, ok := files[path]
		if !ok {
			return nil, os.ErrNotExist
		}
		return []byte(text), nil
	}
	live := keyText(t, "ed25519 live key 1")
	byOption := newSigner(t, Options{Key: []KeyInput{live}, RulesPath: "/etc/clikgate-signing.yaml", ReadFile: readFile})
	if byOption.Status().Mode != "automatic" || byOption.Status().Rules != "/etc/clikgate-signing.yaml" {
		t.Errorf("mismatch in the settings read from the option's path")
	}
	byEnv := newSigner(t, Options{Env: envOf(map[string]string{EnvKey: vectorKeys(t)["ed25519 live key 1"].secretText, EnvRules: "/etc/clikgate-signing.yaml"}), ReadFile: readFile})
	if byEnv.Status().Mode != "automatic" {
		t.Errorf("mismatch in the settings read from the variable's path")
	}
	inCode := newSigner(t, Options{Key: []KeyInput{live}, RulesSettings: map[string]any{"web": map[string]any{"domains": []any{"payease.com"}}}})
	if inCode.Status().Rules != "code" {
		t.Errorf("settings in code aren't named code")
	}
	if newSigner(t, Options{Key: []KeyInput{live}}).Status().Rules != "built-in" {
		t.Errorf("the built-in rules aren't named built-in")
	}
	cases := []struct {
		name    string
		options Options
		code    string
	}{
		{"a wrong file", Options{Key: []KeyInput{live}, RulesPath: "/etc/bad.yaml", ReadFile: readFile}, CodeRulesInvalid},
		{"a missing file", Options{Key: []KeyInput{live}, RulesPath: "/etc/missing.yaml", ReadFile: readFile}, CodeRulesInvalid},
		{"approval without a way to ask", Options{Key: []KeyInput{live}, RulesSettings: map[string]any{"mode": "approval"}}, CodeApprovalNotSetUp},
		{"a wrong request key", Options{Key: []KeyInput{live}, RequestKey: NewSecret("secret")}, CodeRequestKeyInvalid},
		{"a host as an address", Options{Key: []KeyInput{live}, AllowedIPs: []string{"clikgate.com"}}, CodeAllowedIPsInvalid},
	}
	for _, item := range cases {
		if startCode(item.options) != item.code {
			t.Errorf("mismatch in case %s", item.name)
		}
		if _, err := CheckOptions(base(item.options)); codeOf(err) != item.code {
			t.Errorf("mismatch in the check of case %s", item.name)
		}
	}
}

func TestPublicKeysMustListEveryKeyLoaded(t *testing.T) {
	keys := vectorKeys(t)
	live, backup, other := keys["ed25519 live key 1"], keys["ed25519 backup key 1"], keys["ed25519 live key 2"]
	listed := map[string]any{"public_keys": []any{live.public.Text, backup.public.Text}}
	newSigner(t, Options{Key: []KeyInput{KeyText(live.secretText)}, BackupKey: []KeyInput{KeyText(backup.secretText)}, RulesSettings: listed})
	if startCode(Options{Key: []KeyInput{KeyText(other.secretText)}, RulesSettings: listed}) != CodeKeyNotListed {
		t.Errorf("a key that isn't listed was loaded")
	}
	// A key is listed with its role
	asTest, err := sigcore.MakePublicKey(sigcore.KeyRoleTest, sigcore.Ed25519, live.public.Bytes)
	if err != nil {
		t.Fatalf("cannot make the public key")
	}
	if startCode(Options{Key: []KeyInput{KeyText(live.secretText)}, RulesSettings: map[string]any{"public_keys": []any{asTest.Text}}}) != CodeKeyNotListed {
		t.Errorf("a key listed as a test key was loaded as a live one")
	}
}

func TestStartupLineAndAutomaticWarning(t *testing.T) {
	keys := vectorKeys(t)
	live, backup, test := keys["ed25519 live key 1"], keys["ed25519 backup key 1"], keys["ed25519 test key 1"]
	logger := &memoryLogger{}
	signer := newSigner(t, Options{Key: []KeyInput{KeyText(live.secretText)}, BackupKey: []KeyInput{KeyText(backup.secretText)}, TestKey: []KeyInput{KeyText(test.secretText)}, RulesSettings: map[string]any{"mode": "automatic"}, Logger: logger})
	signer.Announce("outgoing connection")
	if len(logger.lines) != 2 || logger.lines[0].level != "info" || logger.lines[0].code != "signing_on" || logger.lines[1].level != "warn" || logger.lines[1].code != "signing_automatic_mode" {
		t.Fatalf("mismatch in what a start logs")
	}
	if !strings.HasSuffix(signer.StartupLine("outgoing connection and signing route"), "; outgoing connection and signing route") {
		t.Errorf("mismatch in the transport of the line")
	}
	want := "Clikgate signing is on: live key " + live.public.KeyID + " (secret key), backup key " + backup.public.KeyID + " (secret key), test key " + test.public.KeyID + " (secret key); keys from code; rules code; mode automatic; outgoing connection"
	if logger.lines[0].message != want {
		t.Errorf("mismatch in the start-up line")
	}
	if logger.lines[1].message != AutomaticWarning {
		t.Errorf("mismatch in the automatic warning")
	}
	for _, key := range []vectorKey{live, backup, test} {
		if strings.Contains(logger.lines[0].message, key.secretText[10:]) {
			t.Errorf("a key is in the start-up line")
		}
	}
}

func TestOpenPathsWarning(t *testing.T) {
	live := keyText(t, "ed25519 live key 1")
	open := &memoryLogger{}
	newSigner(t, Options{Key: []KeyInput{live}, Logger: open}).Announce("outgoing connection")
	if !reflect.DeepEqual(open.codes(), []string{"signing_on", "signing_app_paths_open"}) || open.lines[1].level != "warn" || open.lines[1].message != OpenPathsWarning {
		t.Errorf("mismatch in the open paths warning")
	}
	for i, settings := range []map[string]any{
		{"app": map[string]any{"paths": []any{"/offers/*"}}},
		{"app": map[string]any{"other_paths": "refuse"}},
	} {
		listed := &memoryLogger{}
		newSigner(t, Options{Key: []KeyInput{live}, RulesSettings: settings, Logger: listed}).Announce("")
		if !reflect.DeepEqual(listed.codes(), []string{"signing_on"}) {
			t.Errorf("mismatch in case %d", i)
		}
	}
}

func TestTheSettingsFileIsNamedByItsWholePath(t *testing.T) {
	keys := vectorKeys(t)
	live := KeyText(keys["ed25519 live key 1"].secretText)
	long := "/var/folders/zz/0123456789abcdefghijklmnopqrstuvwxyz/T/payease-production/config/clikgate-signing.yaml"
	good := func(string) ([]byte, error) { return []byte("mode: rules\n"), nil }
	logger := &memoryLogger{}
	signer := newSigner(t, Options{Key: []KeyInput{live}, RulesPath: long, ReadFile: good, Logger: logger})
	if signer.Status().Rules != long {
		t.Errorf("the path isn't shown whole")
	}
	signer.Announce("outgoing connection")
	if !strings.Contains(logger.lines[0].message, "; rules "+long+"; mode rules; outgoing connection") {
		t.Errorf("the path isn't in the start-up line")
	}
	// A file that can't be read is another matter: what stands in that variable may be a key, and the error cuts it
	_, err := NewSigner(context.Background(), base(Options{Key: []KeyInput{live}, RulesPath: long, ReadFile: func(string) ([]byte, error) { return nil, os.ErrNotExist }}))
	if err == nil || !strings.Contains(err.Error(), "/var/folders…") || strings.Contains(err.Error(), "clikgate-signing.yaml") {
		t.Errorf("the error of a file that can't be read isn't cut")
	}
	// And a path that holds what could be a key never shows it
	withKey := "/etc/" + keys["ed25519 backup key 1"].secretText + "/clikgate-signing.yaml"
	odd := newSigner(t, Options{Key: []KeyInput{live}, RulesPath: withKey, ReadFile: good})
	if odd.Status().Rules != "/etc/cgsk_…/clikgate-signing.yaml" || strings.Contains(odd.StartupLine(""), keys["ed25519 backup key 1"].secretText[12:40]) {
		t.Errorf("a key in the path is shown")
	}
}

// shownForms gives every way a value can be printed or written out.
func shownForms(value any) []string {
	out := []string{}
	for _, verb := range []string{"%v", "%+v", "%#v", "%s"} {
		out = append(out, fmt.Sprintf(verb, value))
	}
	data, err := json.Marshal(value)
	if err == nil {
		out = append(out, string(data))
	}
	return out
}

func TestASignerNeverShowsAKey(t *testing.T) {
	keys := vectorKeys(t)
	live, backup, test, other := keys["ed25519 live key 1"], keys["ed25519 backup key 1"], keys["ed25519 test key 1"], keys["ed25519 live key 2"]
	requestKey := "cgrk_" + strings.Repeat("k", 52)
	approvalSecret := "whsec_do_not_print_this_secret_value"
	options := base(Options{
		Key: []KeyInput{KeyText(live.secretText)}, BackupKey: []KeyInput{KeyText(backup.secretText)}, TestKey: []KeyInput{KeyText(test.secretText)},
		RequestKey: NewSecret(requestKey),
		Env:        envOf(map[string]string{"APPROVAL_SECRET": approvalSecret, EnvKey: other.secretText}),
		RulesSettings: map[string]any{"mode": "approval", "approval": map[string]any{
			"webhook": map[string]any{"url": "https://admin.payease.example/approvals", "secret_env": "APPROVAL_SECRET"},
		}},
	})
	signer := newSigner(t, options)
	secrets := []string{live.secretText, backup.secretText, test.secretText, other.secretText, requestKey, approvalSecret, live.secretHex}
	values := map[string]any{
		"the signer":           signer,
		"a nested signer":      map[string]any{"clikgate": map[string]any{"signing": signer}},
		"a struct with signer": struct{ Signer *Signer }{signer},
		"the status":           signer.Status(),
		"the signing keys":     signer.SigningKeys(sigcore.ModeLive),
		"the rules":            signer.Rules(),
		"the options":          options,
		"a key input":          options.Key,
		"a key input value":    options.Key[0],
		"an own key input":     OwnKey(live.signing),
		"the request key":      options.RequestKey,
		"a request key value":  NewSecret(requestKey),
	}
	for name, value := range values {
		for _, text := range shownForms(value) {
			for _, secret := range secrets {
				if strings.Contains(text, secret[8:28]) {
					t.Errorf("a secret is shown in %s", name)
				}
			}
		}
	}
	// What it does show: key IDs
	data, _ := json.Marshal(signer)
	if !strings.Contains(string(data), live.public.KeyID) || !strings.Contains(fmt.Sprint(signer), live.public.KeyID) {
		t.Errorf("the signer doesn't show its key IDs")
	}
}

func TestAKeyInTheWrongPlaceIsNeverRepeatedInTheError(t *testing.T) {
	keys := vectorKeys(t)
	secret := keys["ed25519 backup key 1"].secretText
	liveText := keys["ed25519 live key 1"].secretText
	live := KeyText(liveText)
	requestKey := "cgrk_" + strings.Repeat("k", 52)
	missing := func(string) ([]byte, error) { return nil, os.ErrNotExist }
	starts := []Options{
		{Env: envOf(map[string]string{EnvKey: liveText, EnvAllowedIPs: secret})},
		{Env: envOf(map[string]string{EnvKey: liveText, EnvRules: secret}), ReadFile: missing},
		{Env: envOf(map[string]string{EnvKey: liveText, EnvRequestKey: secret})},
		{Env: envOf(map[string]string{EnvKey: requestKey})},
		{Env: envOf(map[string]string{EnvKey: secret + "x"})},
		{Env: envOf(map[string]string{EnvTestKey: secret})},
		{Key: []KeyInput{live}, AllowedIPs: []string{requestKey}},
		{Key: []KeyInput{live}, RulesSettings: map[string]any{"web": map[string]any{"domains": []any{secret}}}},
		{Key: []KeyInput{live}, RulesSettings: map[string]any{"app": map[string]any{"paths": []any{secret}, "schemes": []any{requestKey}}}},
		{Key: []KeyInput{live}, RulesSettings: map[string]any{secret: true}},
		{Key: []KeyInput{live}, RulesSettings: map[string]any{"organization": secret}},
		{Key: []KeyInput{live}, RulesSettings: map[string]any{"public_keys": []any{secret}}},
		{Key: []KeyInput{live}, RulesSettings: map[string]any{"keys": map[string]any{"live": secret}}},
	}
	files := []string{
		"web:\n  domains: [" + secret + "]\n",
		secret + ": 1\n",
		"mode: " + requestKey + "\n",
		"text:\n  placeholders: [\"" + secret + "\"]\n",
		"approval:\n  webhook:\n    url: https://" + secret + ".example/\n    secret_env: " + requestKey + "\n",
	}
	errorsSeen := []error{}
	for _, options := range starts {
		_, err := NewSigner(context.Background(), base(options))
		errorsSeen = append(errorsSeen, err)
	}
	for _, file := range files {
		_, err := ParseRules([]byte(file))
		errorsSeen = append(errorsSeen, err)
	}
	for i, err := range errorsSeen {
		var config *ConfigError
		var rules *RulesError
		if err == nil || (!errors.As(err, &config) && !errors.As(err, &rules)) {
			t.Errorf("case %d raised no settings error", i)
			continue
		}
		data, _ := json.Marshal(err)
		message := err.Error() + " " + fmt.Sprintf("%+v %#v", err, err) + " " + string(data)
		for _, text := range []string{secret, requestKey} {
			if strings.Contains(message, text[10:30]) {
				t.Errorf("a key is in the error of case %d", i)
			}
		}
	}
}

func TestTheSettingsFileIsReadAsBytes(t *testing.T) {
	live := keyText(t, "ed25519 live key 1")
	latin1 := func(string) ([]byte, error) { return []byte{0x6d, 0x6f, 0x64, 0x65, 0x3a, 0x20, 0xe9, 0x0a}, nil }
	if startCode(Options{Key: []KeyInput{live}, RulesPath: "/etc/latin1.yaml", ReadFile: latin1}) != CodeRulesInvalid {
		t.Errorf("a file that isn't UTF-8 was read")
	}
	good := newSigner(t, Options{Key: []KeyInput{live}, RulesPath: "/etc/ok.yaml", ReadFile: func(string) ([]byte, error) { return []byte("mode: automatic\n"), nil }})
	if good.Status().Mode != "automatic" {
		t.Errorf("a good file wasn't read")
	}
}

func TestTrustedProxies(t *testing.T) {
	liveText := vectorKeys(t)["ed25519 live key 1"].secretText
	one := 1
	cases := []struct {
		options Options
		want    int
	}{
		{Options{Env: envOf(map[string]string{EnvKey: liveText, EnvTrustedProxies: "2"})}, 2},
		{Options{Key: []KeyInput{KeyText(liveText)}, TrustedProxies: &one, Env: envOf(map[string]string{EnvTrustedProxies: "2"})}, 1},
		{Options{Env: envOf(map[string]string{EnvKey: liveText, EnvTrustedProxies: "two"})}, 0},
	}
	for i, item := range cases {
		if newSigner(t, item.options).TrustedProxies() != item.want {
			t.Errorf("mismatch in case %d", i)
		}
	}
}

func TestAServerTakesOnlyTheModesItsConnectionCovers(t *testing.T) {
	signer := newSigner(t, Options{Key: []KeyInput{keyText(t, "ed25519 live key 1")}, TestKey: []KeyInput{keyText(t, "ed25519 test key 1")}})
	testOnly := HandleOptions{Modes: []sigcore.Mode{sigcore.ModeTest}}
	if !reflect.DeepEqual(reasonCodes(handle(t, signer, testRequest([]string{testDocument(t, nil)}, nil), testOnly)), []string{"mode_not_served"}) {
		t.Errorf("a live request was taken by a test connection")
	}
	if handle(t, signer, testRequest([]string{testDocument(t, nil)}, nil), HandleOptions{}).Status != StatusSigned {
		t.Errorf("a live request wasn't signed")
	}
	testRequestValue := testRequest([]string{testDocument(t, map[string]any{"mode": "test"})}, map[string]any{"mode": "test"})
	if handle(t, signer, testRequestValue, testOnly).Status != StatusSigned {
		t.Errorf("a test request wasn't signed")
	}
}

func TestEveryDecisionReachesOnDecision(t *testing.T) {
	live := vectorKeys(t)["ed25519 live key 1"]
	seen := []DecisionRecord{}
	signer := newSigner(t, Options{Key: []KeyInput{KeyText(live.secretText)}, OnDecision: func(record DecisionRecord) { seen = append(seen, record) }})
	handle(t, signer, testRequest([]string{testDocument(t, nil)}, nil), HandleOptions{})
	pin := testDocument(t, map[string]any{"message": map[string]any{"schema_version": int64(1), "translations": map[string]any{"en": map[string]any{"body": "Enter your PIN now"}}}})
	handle(t, signer, testRequest([]string{pin}, nil), HandleOptions{})
	handle(t, signer, "nonsense", HandleOptions{})
	type summary struct {
		Status    string
		Reasons   []string
		KeyIDs    []string
		Publisher string
	}
	got := []summary{}
	for _, record := range seen {
		got = append(got, summary{record.Status, record.ReasonCodes, record.KeyIDs, record.Publisher})
	}
	want := []summary{
		{"signed", []string{}, []string{live.public.KeyID}, "ada@payease.com"},
		{"refused", []string{"secret_request"}, []string{}, "ada@payease.com"},
		{"refused", []string{"invalid_request"}, []string{}, ""},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("mismatch in the decisions")
	}
	if data, _ := json.Marshal(seen); strings.Contains(string(data), "Enter your PIN") {
		t.Errorf("message text reached onDecision")
	}
	panicking := newSigner(t, Options{Key: []KeyInput{KeyText(live.secretText)}, OnDecision: func(DecisionRecord) { panic("boom") }})
	if handle(t, panicking, testRequest([]string{testDocument(t, nil)}, nil), HandleOptions{}).Status != StatusSigned {
		t.Errorf("a panicking callback changed the decision")
	}
}

func TestRevoke(t *testing.T) {
	ctx := context.Background()
	keys := vectorKeys(t)
	live, backup := keys["ed25519 live key 1"], keys["ed25519 backup key 1"]
	signer := newSigner(t, Options{Key: []KeyInput{KeyText(live.secretText)}, BackupKey: []KeyInput{KeyText(backup.secretText)}})
	notice, err := signer.Revoke(ctx, "live", testOrg)
	if err != nil {
		t.Fatalf("revoke failed")
	}
	if notice.RevokedKID != live.public.KeyID || !sigcore.VerifyDocument(backup.public, sigcore.PurposeRevocation, []byte(notice.Signed), notice.Signatures[0]) {
		t.Errorf("mismatch in the notice")
	}
	trust := AppTrust{Keys: TrustedKeys([]string{live.public.Text, backup.public.Text}), Mode: sigcore.ModeLive, Platform: "ios", Identifier: "x.y"}
	if AcceptRevocation(plain(t, notice), trust, NewAppState()) != live.public.KeyID {
		t.Errorf("the app doesn't accept the notice")
	}
	response := handle(t, signer, testRequest([]string{testDocument(t, nil)}, nil), HandleOptions{})
	if response.Status != StatusSigned || len(response.Signatures[0]) != 1 || response.Signatures[0][0].KID != backup.public.KeyID {
		t.Errorf("the process doesn't sign with the backup key")
	}
	revoked := false
	for _, key := range signer.Status().Keys {
		if key.KeyID == live.public.KeyID {
			revoked = key.Revoked
		}
	}
	if !revoked {
		t.Errorf("the status doesn't show the key revoked")
	}
	noBackup := newSigner(t, Options{Key: []KeyInput{KeyText(live.secretText)}})
	if _, err := noBackup.Revoke(ctx, "live", testOrg); codeOf(err) != CodeNoKeys {
		t.Errorf("a key was revoked without the backup key")
	}
	if _, err := signer.Revoke(ctx, "live", testOrg); codeOf(err) != CodeNoKeys {
		t.Errorf("the main key was revoked twice")
	}
	if _, err := signer.Revoke(ctx, "test", testOrg); codeOf(err) != CodeKeyInvalid {
		t.Errorf("a key other than the main key was revoked")
	}
	if _, err := newSigner(t, Options{Key: []KeyInput{KeyText(live.secretText)}, BackupKey: []KeyInput{KeyText(backup.secretText)}}).Revoke(ctx, "live", ""); codeOf(err) != CodeRulesInvalid {
		t.Errorf("a key was revoked without an organisation")
	}
}

func TestBeingToldAnotherKeyIsRevokedChangesNothing(t *testing.T) {
	keys := vectorKeys(t)
	live, backup := keys["ed25519 live key 1"], keys["ed25519 backup key 1"]
	logger := &memoryLogger{}
	signer := newSigner(t, Options{Key: []KeyInput{KeyText(live.secretText)}, BackupKey: []KeyInput{KeyText(backup.secretText)}, Logger: logger})
	signer.NoteRevoked([]string{keys["ed25519 live key 2"].public.KeyID, backup.public.KeyID, "aaaaaaaaaaaaaaaa"})
	if !reflect.DeepEqual(keyIDs(signer.SigningKeys(sigcore.ModeLive)), []string{live.public.KeyID, backup.public.KeyID}) || len(logger.lines) != 0 {
		t.Errorf("being told of another key changed something")
	}
	signer.NoteRevoked([]string{live.public.KeyID})
	if !reflect.DeepEqual(keyIDs(signer.SigningKeys(sigcore.ModeLive)), []string{backup.public.KeyID}) || logger.count("signing_key_revoked") != 1 {
		t.Errorf("being told of the main key changed nothing")
	}
}

func TestAWildcardNeedsLinkDomains(t *testing.T) {
	live := keyText(t, "ed25519 live key 1")
	_, err := NewSigner(context.Background(), base(Options{Key: []KeyInput{live}, RulesSettings: map[string]any{"web": map[string]any{"domains": []any{"*.payease.com"}}}}))
	if err == nil || !strings.Contains(err.Error(), "link_domains") {
		t.Errorf("a wildcard without link domains was taken")
	}
	none := &memoryLogger{}
	newSigner(t, Options{Key: []KeyInput{live}, Logger: none, RulesSettings: map[string]any{
		"web": map[string]any{"domains": []any{"*.payease.com"}, "link_domains": []any{}}, "app": map[string]any{"other_paths": "refuse"},
	}}).Announce("")
	if !reflect.DeepEqual(none.codes(), []string{"signing_on", "signing_wildcard_without_link_domains"}) || none.lines[1].message != WildcardWarning {
		t.Errorf("mismatch in the wildcard warning")
	}
	listed := &memoryLogger{}
	newSigner(t, Options{Key: []KeyInput{live}, Logger: listed, RulesSettings: map[string]any{
		"web": map[string]any{"domains": []any{"*.payease.com"}, "link_domains": []any{"go.payease.com"}}, "app": map[string]any{"other_paths": "refuse"},
	}}).Announce("")
	if !reflect.DeepEqual(listed.codes(), []string{"signing_on"}) {
		t.Errorf("a wildcard with link domains warns")
	}
}

func TestAPreviewLastsHalfAnHourFromWhenItIsSigned(t *testing.T) {
	now := testNow
	decided := false
	signer := newSigner(t, Options{
		Key: []KeyInput{keyText(t, "ed25519 live key 1")}, RulesSettings: map[string]any{"mode": "approval"}, Now: clockAt(&now),
		Approve: func(_ context.Context, view ApprovalView) (ApprovalAnswer, error) {
			if decided {
				return view.Approve(view.DocumentsSHA256), nil
			}
			return ApprovalAnswer{Decision: DecisionPending}, nil
		},
	})
	preview := map[string]any{"device": "pvd_01JE0000000000000000000060"}
	asked := testDocument(t, map[string]any{"preview": preview, "not_after": nil})
	offer := func(state any) *Response {
		return handle(t, signer, testRequest([]string{asked}, map[string]any{"purpose": "preview", "expires_at": float64(now + 900), "signer_state": state}), HandleOptions{})
	}
	first := offer(nil)
	if first.Status != StatusHeld {
		t.Fatalf("the preview wasn't held")
	}
	// Forty minutes later a person approves: the preview is signed then, for half an hour from then
	now = testNow + 2400
	decided = true
	second := offer(first.SignerState)
	if second.Status != StatusSigned || len(second.SignedDocuments) != 1 {
		t.Fatalf("the preview wasn't signed")
	}
	read, problem := sigcore.ReadMessageDocument(second.SignedDocuments[0], sigcore.DocumentSigned)
	if problem != nil || read.NotAfter == nil || *read.NotAfter != testNow+2400+1800 {
		t.Errorf("mismatch in the end of the preview")
	}
	// A preview that names its own end is not a request a signer takes
	own := handle(t, signer, testRequest([]string{testDocument(t, map[string]any{"preview": preview, "not_after": now + 60})}, map[string]any{"id": "sgr_2", "purpose": "preview", "expires_at": float64(now + 900)}), HandleOptions{})
	if !reflect.DeepEqual(reasonCodes(own), []string{"invalid_document"}) || *own.Reasons[0].Path != "/not_after" {
		t.Errorf("a preview with its own end was taken")
	}
}

func TestTheStarterSettingsFileIsTheBuiltInRules(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "signing", "deploy", "clikgate-signing.yaml"))
	if err != nil {
		t.Fatalf("cannot read the starter settings file")
	}
	starter, err := ParseRules(data)
	if err != nil {
		t.Fatalf("the starter settings file doesn't read")
	}
	builtIn := DefaultRules()
	if !same(t, summary(starter), summary(builtIn)) {
		t.Errorf("the starter settings file isn't the built-in rules")
	}
}

func TestTheHourlyLimitCountsRequestsNotOffers(t *testing.T) {
	now := testNow
	signer := newSigner(t, Options{Key: []KeyInput{keyText(t, "ed25519 live key 1")}, RulesSettings: map[string]any{"limits": map[string]any{"requests_per_hour": 2}}, Now: clockAt(&now)})
	text := testDocument(t, nil)
	statuses := []string{}
	offer := func(id string, step int64) {
		now = testNow + step
		response := handle(t, signer, testRequest([]string{text}, map[string]any{"id": id, "expires_at": float64(now + 900)}), HandleOptions{})
		if response.Status == StatusRefused {
			statuses = append(statuses, string(response.Reasons[0].Code))
		} else {
			statuses = append(statuses, response.Status)
		}
	}
	offer("sgr_1", 0)
	offer("sgr_2", 1)
	offer("sgr_3", 2)
	// The same request offered again is the same request
	offer("sgr_1", 3)
	offer("sgr_2", 4)
	offer("sgr_4", 3600)
	offer("sgr_5", 3601)
	offer("sgr_6", 3602)
	want := []string{"signed", "signed", "rate_limited", "signed", "signed", "signed", "signed", "rate_limited"}
	if !reflect.DeepEqual(statuses, want) {
		t.Errorf("mismatch in the hourly limit")
	}
}

func TestARequestWaitingForApprovalIsOfferedAgainWhateverTheLimit(t *testing.T) {
	now := testNow
	signer := newSigner(t, Options{
		Key: []KeyInput{keyText(t, "ed25519 live key 1")}, Now: clockAt(&now),
		RulesSettings: map[string]any{"mode": "approval", "limits": map[string]any{"requests_per_hour": 1}},
		Approve: func(context.Context, ApprovalView) (ApprovalAnswer, error) {
			return ApprovalAnswer{Decision: DecisionPending}, nil
		},
	})
	text := testDocument(t, nil)
	var state any
	for minute := int64(0); minute < 15; minute++ {
		now = testNow + minute*60
		response := handle(t, signer, testRequest([]string{text}, map[string]any{"expires_at": float64(now + 900), "signer_state": state}), HandleOptions{})
		if response.Status != StatusHeld {
			t.Fatalf("a waiting request was refused at minute %d", minute)
		}
		state = response.SignerState
	}
	second := handle(t, signer, testRequest([]string{text}, map[string]any{"id": "sgr_2", "expires_at": float64(now + 900)}), HandleOptions{})
	if !reflect.DeepEqual(reasonCodes(second), []string{"rate_limited"}) {
		t.Errorf("another request wasn't one too many")
	}
}

// From limits.test.ts: texts that would take long to check are refused by their size, at once; the largest request
// that is allowed is decided in good time.
func TestTextsThatWouldTakeLongAreRefusedBySize(t *testing.T) {
	signer := newSigner(t, Options{Key: []KeyInput{keyText(t, "ed25519 live key 1")}, TestKey: []KeyInput{keyText(t, "ed25519 test key 1")}})
	withTexts := func(texts map[string]any, change map[string]any) string {
		fields := map[string]any{"message": map[string]any{"schema_version": int64(1), "translations": map[string]any{"en": texts}}, "not_after": testNow + 86400}
		for key, value := range change {
			fields[key] = value
		}
		return testDocument(t, fields)
	}
	numbers := make([]string, 110_000)
	for i := range numbers {
		numbers[i] = strconv.Itoa(1_000_000 + i)
	}
	heavy := []string{strings.Repeat("word ", 190_000), strings.Join(numbers, " "), strings.Repeat(string(rune(0xfdfa)), 300_000)}
	for i, text := range heavy {
		started := time.Now()
		response := handle(t, signer, testRequest([]string{withTexts(map[string]any{"body": text}, nil)}, nil), HandleOptions{})
		if !reflect.DeepEqual(reasonCodes(response), []string{"invalid_document"}) {
			t.Errorf("heavy text %d wasn't refused", i)
		}
		if time.Since(started) > 3*time.Second {
			t.Errorf("refusing heavy text %d took too long", i)
		}
	}
	many := map[string]any{}
	for i := 0; i < 30; i++ {
		many["t"+strconv.Itoa(i)] = strings.Repeat("a ", 2400)
	}
	if !reflect.DeepEqual(reasonCodes(handle(t, signer, testRequest([]string{withTexts(many, nil)}, nil), HandleOptions{})), []string{"invalid_document"}) {
		t.Errorf("a document over its limit wasn't refused")
	}
	full := map[string]any{}
	for i := 0; i < 20; i++ {
		full["t"+strconv.Itoa(i)] = strings.Repeat("enter your to you please if anyone asks ", 120)
	}
	documents := []string{}
	for i := 0; i < 10; i++ {
		documents = append(documents, withTexts(full, map[string]any{"variant": "v" + strconv.Itoa(i)}))
	}
	started := time.Now()
	if handle(t, signer, testRequest(documents, nil), HandleOptions{}).Status != StatusSigned {
		t.Errorf("the largest allowed request wasn't signed")
	}
	if time.Since(started) > 20*time.Second {
		t.Errorf("the largest allowed request took too long")
	}
}

// failingKey is a key whose signing service is down.
type failingKey struct {
	sigcore.SigningKey
}

func (failingKey) Sign(context.Context, []byte) ([]byte, error) {
	return nil, errors.New("the vault is down")
}

// From limits.test.ts: a key that can't sign is "try again", never a refusal.
func TestAKeyThatCannotSignIsTryAgain(t *testing.T) {
	live := vectorKeys(t)["ed25519 live key 1"]
	logger := &memoryLogger{}
	signer := newSigner(t, Options{Key: []KeyInput{OwnKey(failingKey{live.signing})}, Logger: logger})
	response, err := signer.Handle(context.Background(), testRequest([]string{testDocument(t, nil)}, nil), HandleOptions{})
	var unavailable *UnavailableError
	if response != nil || !errors.As(err, &unavailable) {
		t.Errorf("a key that can't sign gave an answer")
	}
	if !logger.has("signing_failed") {
		t.Errorf("a key that can't sign wasn't logged")
	}
	// And a request that once caused a fault is a refusal like any other
	action := testDocument(t, map[string]any{"message": map[string]any{"schema_version": int64(1), "content": map[string]any{
		"schema_version": int64(1), "root": map[string]any{"id": "r", "type": "button", "action": map[string]any{"type": "constructor"}},
	}}})
	good := newSigner(t, Options{Key: []KeyInput{OwnKey(live.signing)}})
	if !reflect.DeepEqual(reasonCodes(handle(t, good, testRequest([]string{action}, nil), HandleOptions{})), []string{"unknown_action"}) {
		t.Errorf("an odd action wasn't refused")
	}
}

// A key vault reference is loaded through the loader given, and a vault that can't be reached stops the start
// without showing what it was asked for beyond the reference.
func TestVaultKeysAreLoadedThroughTheLoader(t *testing.T) {
	live := vectorKeys(t)["ed25519 live key 1"]
	reference := "gcp-kms://projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live/cryptoKeyVersions/1"
	asked := []sigcore.KeyRole{}
	loader := VaultLoaderFunc(func(_ context.Context, _ sigcore.VaultReference, role sigcore.KeyRole) (sigcore.SigningKey, error) {
		asked = append(asked, role)
		return live.signing, nil
	})
	signer := newSigner(t, Options{Key: []KeyInput{KeyText(reference)}, Vault: loader})
	if !reflect.DeepEqual(asked, []sigcore.KeyRole{sigcore.KeyRoleLive}) || !reflect.DeepEqual(keyIDs(signer.SigningKeys(sigcore.ModeLive)), []string{live.public.KeyID}) {
		t.Errorf("the vault key wasn't loaded")
	}
	if on, err := CheckOptions(base(Options{Key: []KeyInput{KeyText(reference)}})); !on || err != nil {
		t.Errorf("the check refused a vault reference")
	}
	if startCode(Options{Key: []KeyInput{KeyText(reference)}}) != CodeVaultUnavailable {
		t.Errorf("a vault reference was loaded without a loader")
	}
	down := VaultLoaderFunc(func(context.Context, sigcore.VaultReference, sigcore.KeyRole) (sigcore.SigningKey, error) {
		return nil, errors.New("unreachable")
	})
	if startCode(Options{Key: []KeyInput{KeyText(reference)}, Vault: down}) != CodeVaultUnavailable {
		t.Errorf("a vault that can't be reached didn't stop the start")
	}
}

// Every string a signer writes is valid UTF-8 even when a request holds none.
func TestARequestThatIsNotARequestIsRefused(t *testing.T) {
	signer := newSigner(t, Options{Key: []KeyInput{keyText(t, "ed25519 live key 1")}})
	for i, value := range []any{nil, "nonsense", []any{}, map[string]any{}, testRequest(nil, map[string]any{"protocol": float64(2)})} {
		response := handle(t, signer, value, HandleOptions{})
		if response.Status != StatusRefused || len(response.Reasons) != 1 || !utf8.ValidString(response.Reasons[0].Message) {
			t.Errorf("mismatch in case %d", i)
		}
	}
}
