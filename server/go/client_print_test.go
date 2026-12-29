package clikgate

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/clikgate/clikgate-go/signing"
)

// printVerbs are the fmt verbs a secret must not show under. Some aren't meant for structs at all; fmt then
// prints the value anyway (%!s(…)), following one pointer, which is how a secret could leak.
var printVerbs = []string{"%s", "%q", "%t", "%e", "%c", "%U", "%v", "%+v", "%#v", "%x", "%X", "%d"}

// shownForms prints value with every verb, through slog (text and JSON) and with json.Marshal, keyed by the form.
func shownForms(name string, value any) map[string]string {
	out := map[string]string{}
	for _, verb := range printVerbs {
		out[name+" "+verb] = fmt.Sprintf(verb, value)
	}
	var text, structured bytes.Buffer
	slog.New(slog.NewTextHandler(&text, nil)).Info("ready", "value", value)
	slog.New(slog.NewJSONHandler(&structured, nil)).Info("ready", "value", value)
	out[name+" slog text"] = text.String()
	out[name+" slog json"] = structured.String()
	if data, err := json.Marshal(value); err == nil {
		out[name+" json"] = string(data)
	}
	return out
}

// hiddenForms are the ways a secret could appear: its text, its body without the prefix, and for key material its
// bytes as hex and as the decimal list fmt writes for a []byte.
func hiddenForms(texts []string, materialHex []string) []string {
	out := []string{}
	for _, text := range texts {
		out = append(out, text)
		if i := strings.LastIndexByte(text, '_'); i >= 0 && len(text)-i > 12 {
			out = append(out, text[i+1:])
		}
	}
	for _, h := range materialHex {
		material, _ := hex.DecodeString(h)
		out = append(out, h, strings.ToUpper(h))
		decimal := make([]string, 0, 6)
		for _, b := range material[:6] {
			decimal = append(decimal, strconv.Itoa(int(b)))
		}
		out = append(out, strings.Join(decimal, " "))
	}
	return out
}

// checkNothingShown fails for each form that shows a hidden text. It names the form only, never what it showed,
// so a failure doesn't print the fixture secrets into the test log.
func checkNothingShown(t *testing.T, forms map[string]string, hidden []string) {
	t.Helper()
	for form, shown := range forms {
		for _, h := range hidden {
			if strings.Contains(shown, h) {
				t.Errorf("%s shows a secret", form)
				break
			}
		}
	}
}

// A client shows no API key, identity secret or signing key in any form: every fmt verb, its value as well as its
// pointer, inside a struct of the application's own (also in a field that isn't exported), JSON and slog. The same
// for client.Signing.
func TestClientShowsNoSecretInAnyForm(t *testing.T) {
	const identitySecret = "cgis_PRINTSECRETPRINTSECRETPRINT00"
	const appSecret = "cgis_APPSECRETAPPSECRETAPPSECRET00"
	const apiKey = "cg_test_printkey0000000000000"
	key, keyHex := signingVectorKey(t, "ed25519 test key 1")
	for _, name := range []string{"CLIKGATE_SIGNING_KEY", "CLIKGATE_SIGNING_BACKUP_KEY", "CLIKGATE_SIGNING_TEST_KEY", "CLIKGATE_SIGNING_RULES", "CLIKGATE_SIGNING_REQUEST_KEY"} {
		t.Setenv(name, "")
	}
	client, err := New(WithAPIKey(apiKey), WithBaseURL("http://localhost:1"), WithIdentitySecret(identitySecret),
		WithIdentitySecrets(map[string]string{"app_1": appSecret}), WithLogger(slog.New(slog.NewTextHandler(&collected, nil))),
		WithSigning(signing.Options{TestKey: signing.SecretText(key)}))
	if err != nil {
		t.Fatal("the client could not be made")
	}
	if !client.Signing.Enabled() {
		t.Fatal("signing is off")
	}
	// The forms below read every field by reflection, so the client's background work is stopped first: reading a
	// field while that work writes it is a data race in this test, not something a printed client does.
	if err := client.Close(context.Background()); err != nil {
		t.Fatal("the client could not be closed")
	}
	type ownConfig struct {
		client  *Client
		Client  *Client
		signing *signing.Signing
	}
	forms := map[string]string{}
	add := func(m map[string]string) {
		for k, v := range m {
			forms[k] = v
		}
	}
	add(shownForms("client", client))
	add(shownForms("client value", reflect.ValueOf(client).Elem())) // the Client value, field by field
	add(shownForms("signing", client.Signing))
	add(shownForms("signing value", reflect.ValueOf(client.Signing).Elem()))
	add(shownForms("own struct", ownConfig{client: client, Client: client, signing: client.Signing}))
	add(shownForms("own struct pointer", &ownConfig{client: client, signing: client.Signing}))
	add(shownForms("slice", []*Client{client}))
	add(shownForms("map", map[string]*Client{"c": client}))
	add(shownForms("wrapped error", fmt.Errorf("start: %v", client)))
	checkNothingShown(t, forms, hiddenForms([]string{identitySecret, appSecret, apiKey, key}, []string{keyHex}))
	if !strings.Contains(forms["client %v"], `"mode":"test"`) {
		t.Errorf("a printed client doesn't show its mode")
	}
}

// Options that hold keys show none, also inside the application's own structs in fields that aren't exported,
// where fmt can't call their methods.
func TestOptionsWithKeysShowNoKeyInAnyForm(t *testing.T) {
	key, _ := signingVectorKey(t, "ed25519 live key 1")
	const requestKey = "cgrk_a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2"
	const identitySecret = "cgis_OPTIONSECRETOPTIONSECRET0000"
	signingOptions := signing.Options{Key: signing.SecretText(key), BackupKey: signing.SecretText(key), RequestKey: signing.SecretText(requestKey)}
	tokenOptions := IdentityTokenOptions{AppID: "app_1", Secret: SecretText(identitySecret)}
	type ownConfig struct {
		signing signing.Options
		token   IdentityTokenOptions
		key     Secret
	}
	forms := map[string]string{}
	for name, value := range map[string]any{
		"signing options": signingOptions, "token options": tokenOptions, "token options pointer": &tokenOptions,
		"own struct":         ownConfig{signing: signingOptions, token: tokenOptions, key: SecretText(identitySecret)},
		"own struct pointer": &ownConfig{signing: signingOptions, token: tokenOptions},
		"secret":             SecretText(identitySecret),
	} {
		for k, v := range shownForms(name, value) {
			forms[k] = v
		}
	}
	checkNothingShown(t, forms, hiddenForms([]string{key, requestKey, identitySecret}, nil))
	if !strings.Contains(forms["token options %v"], "secret_set") || !strings.Contains(forms["secret %v"], "Secret(set)") {
		t.Errorf("the options don't say a secret is set")
	}
}

// The typed secret options still work: a token made with SecretText is the token of that secret.
func TestSecretTextIsTheSecretItHolds(t *testing.T) {
	issued := int64(1767225600)
	viaType, err1 := CreateIdentityToken("user_42", IdentityTokenOptions{Secret: SecretText("cgis_typed"), IssuedAt: &issued})
	t.Setenv(IdentitySecretEnv, "cgis_typed")
	viaEnv, err2 := CreateIdentityToken("user_42", IdentityTokenOptions{IssuedAt: &issued})
	if err1 != nil || err2 != nil || viaType != viaEnv {
		t.Errorf("a token made with SecretText differs from one made with the same secret from the environment")
	}
	if SecretText("").IsSet() || (Secret{}).IsSet() || !SecretText("x").IsSet() {
		t.Errorf("IsSet is wrong")
	}
}
