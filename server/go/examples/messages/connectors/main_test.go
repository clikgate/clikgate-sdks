package main

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"slices"
	"testing"

	"github.com/clikgate/clikgate-go"
)

func TestSetUp(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	account, err := json.Marshal(map[string]string{
		"project_id": "shop", "client_email": "push@shop.example",
		"private_key": string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})),
	})
	if err != nil {
		t.Fatal(err)
	}
	client, err := clikgate.New(clikgate.WithAPIKey("cg_test_0123456789abcdef"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = client.Close(context.Background()) }()
	env := map[string]string{"SENDGRID_API_KEY": "a key", "TERMII_API_KEY": "a key", "TERMII_BASE_URL": "https://sms.example", "FIREBASE_SERVICE_ACCOUNT": string(account)}
	if err := setUp(client, &database{}, func(name string) string { return env[name] }); err != nil {
		t.Fatal(err)
	}
	delete(env, "FIREBASE_SERVICE_ACCOUNT")
	if err := setUp(client, &database{}, func(name string) string { return env[name] }); err != nil {
		t.Errorf("without push: %v", err)
	}
	delete(env, "TERMII_API_KEY")
	if err := setUp(client, &database{}, func(name string) string { return env[name] }); !errors.Is(err, clikgate.ErrConfiguration) {
		t.Errorf("without a key: %v", err)
	}
}

func TestForgetDevice(t *testing.T) {
	tokens := []string{"one", "two"}
	db := &database{customers: map[string]customer{"user_1": {DeviceTokens: tokens}}}
	db.forgetDevice("user_1", "one")
	db.forgetDevice("user_2", "one")
	if got := db.customer("user_1").DeviceTokens; !slices.Equal(got, []string{"two"}) || len(db.customers) != 1 {
		t.Errorf("%v, %d customers", got, len(db.customers))
	}
	if !slices.Equal(tokens, []string{"one", "two"}) {
		t.Error("the list a message may be reading was changed")
	}
}
