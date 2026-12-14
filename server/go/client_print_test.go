package clikgate

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"reflect"
	"strings"
	"testing"
)

// A client shows no API key and no identity secret in any form: every fmt verb, its value as well as its pointer,
// JSON and slog.
func TestClientShowsNoSecretInAnyForm(t *testing.T) {
	const secret = "cgis_PRINTSECRETPRINTSECRETPRINT00"
	const appSecret = "cgis_APPSECRETAPPSECRETAPPSECRET00"
	const apiKey = "cg_test_printkey0000000000000"
	client, err := New(WithAPIKey(apiKey), WithIdentitySecret(secret),
		WithIdentitySecrets(map[string]string{"app_1": appSecret}))
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close(context.Background())
	var text, jsonText bytes.Buffer
	slog.New(slog.NewTextHandler(&text, nil)).Info("ready", "client", client)
	slog.New(slog.NewJSONHandler(&jsonText, nil)).Info("ready", "client", client)
	data, err := json.Marshal(client)
	if err != nil {
		t.Fatal(err)
	}
	value := reflect.ValueOf(client).Elem() // the Client value, printed field by field
	forms := map[string]string{
		"%v": fmt.Sprintf("%v", client), "%+v": fmt.Sprintf("%+v", client), "%#v": fmt.Sprintf("%#v", client),
		"%s": fmt.Sprintf("%s", client), "%q": fmt.Sprintf("%q", client),
		"value %+v": fmt.Sprintf("%+v", value), "value %#v": fmt.Sprintf("%#v", value),
		"slog text": text.String(), "slog json": jsonText.String(), "json": string(data),
	}
	for name, shown := range forms {
		for _, hidden := range []string{secret, appSecret, apiKey, "PRINTSECRET", "APPSECRET", "printkey"} {
			if strings.Contains(shown, hidden) {
				t.Errorf("%s shows a secret: %s", name, shown)
			}
		}
	}
	if !strings.Contains(forms["%v"], `"mode":"test"`) {
		t.Errorf("a printed client doesn't show its mode: %s", forms["%v"])
	}
}

func TestIdentityTokenOptionsShowNoSecret(t *testing.T) {
	const secret = "cgis_OPTIONSECRETOPTIONSECRET0000"
	opts := IdentityTokenOptions{AppID: "app_1", Secret: secret}
	var logged bytes.Buffer
	slog.New(slog.NewTextHandler(&logged, nil)).Info("token", "opts", opts)
	data, _ := json.Marshal(opts)
	for _, shown := range []string{fmt.Sprintf("%v", opts), fmt.Sprintf("%+v", opts), fmt.Sprintf("%#v", opts),
		fmt.Sprintf("%v", &opts), logged.String(), string(data)} {
		if strings.Contains(shown, "OPTIONSECRET") {
			t.Errorf("the options show the secret: %s", shown)
		}
		if !strings.Contains(shown, "secret_set") {
			t.Errorf("the options don't say a secret is set: %s", shown)
		}
	}
}
