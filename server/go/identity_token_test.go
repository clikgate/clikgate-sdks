package clikgate

import (
	"errors"
	"strings"
	"testing"
	"time"
)

type tokenVectors struct {
	Vectors []struct {
		Name, Secret, Token string
		CustomerID          string `json:"customer_id"`
		IssuedAt            int64  `json:"issued_at"`
	} `json:"vectors"`
	InvalidCustomerIDs []struct {
		Name       string
		CustomerID string `json:"customer_id"`
	} `json:"invalid_customer_ids"`
	V2 []struct {
		Name, Secret, Token string
		CustomerID          string `json:"customer_id"`
		IssuedAt            int64  `json:"issued_at"`
		CustomerSince       int64  `json:"customer_since"`
	} `json:"v2"`
	V2InvalidCustomerSince []struct {
		Name          string
		IssuedAt      int64 `json:"issued_at"`
		CustomerSince int64 `json:"customer_since"`
	} `json:"v2_invalid_customer_since"`
	Forgeries []struct {
		Name, Secret  string
		CustomerID    string `json:"customer_id"`
		IssuedAt      int64  `json:"issued_at"`
		CustomerSince int64  `json:"customer_since"`
		RealToken     string `json:"real_token"`
		ForgedToken   string `json:"forged_token"`
	} `json:"forgeries"`
}

func loadTokenVectors(t *testing.T) tokenVectors {
	var v tokenVectors
	readVectors(t, "identity-token-vectors.json", &v)
	return v
}

func i64(n int64) *int64 { return &n }

func since(n int64) *time.Time { t := time.Unix(n, 0); return &t }

func TestIdentityTokenVectors(t *testing.T) {
	t.Setenv(IdentitySecretEnv, "")
	t.Setenv(IdentitySecretsEnv, "")
	v := loadTokenVectors(t)
	if len(v.Vectors) == 0 || len(v.V2) == 0 {
		t.Fatal("no vectors")
	}
	for _, c := range v.Vectors {
		got, err := CreateIdentityToken(c.CustomerID, IdentityTokenOptions{Secret: SecretText(c.Secret), IssuedAt: i64(c.IssuedAt)})
		if err != nil || got != c.Token {
			t.Errorf("mismatch in case %s", c.Name)
		}
	}
	for _, c := range v.V2 {
		got, err := CreateIdentityToken(c.CustomerID, IdentityTokenOptions{Secret: SecretText(c.Secret), IssuedAt: i64(c.IssuedAt), CustomerSince: since(c.CustomerSince)})
		if err != nil || got != c.Token {
			t.Errorf("mismatch in v2 case %s", c.Name)
		}
	}
	for _, c := range v.InvalidCustomerIDs {
		_, err := CreateIdentityToken(c.CustomerID, IdentityTokenOptions{Secret: SecretText("cgis_test"), IssuedAt: i64(1767225600)})
		var e *Error
		if !errors.As(err, &e) || e.Code != "invalid_customer_id" {
			t.Errorf("case %s must be refused", c.Name)
		}
	}
	for _, c := range v.V2InvalidCustomerSince {
		_, err := CreateIdentityToken("user_42", IdentityTokenOptions{Secret: SecretText("cgis_test"), IssuedAt: i64(c.IssuedAt), CustomerSince: since(c.CustomerSince)})
		var e *Error
		if !errors.As(err, &e) || e.Code != "invalid_argument" || e.Param != "customer_since" {
			t.Errorf("case %s must be refused", c.Name)
		}
	}
	for _, c := range v.Forgeries {
		got, err := CreateIdentityToken(c.CustomerID, IdentityTokenOptions{Secret: SecretText(c.Secret), IssuedAt: i64(c.IssuedAt), CustomerSince: since(c.CustomerSince)})
		if err != nil || got != c.RealToken || got == c.ForgedToken {
			t.Errorf("mismatch in forgery case %s", c.Name)
		}
	}
}

func TestIdentityTokenServerOnly(t *testing.T) {
	saved := currentGOOS
	defer func() { currentGOOS = saved }()
	for _, goos := range []string{"js", "wasip1", "android", "ios"} {
		currentGOOS = goos
		_, err := CreateIdentityToken("user_42", IdentityTokenOptions{Secret: SecretText("cgis_test")})
		var e *Error
		if !errors.As(err, &e) || e.Kind != KindServerOnly || e.Code != "server_only" {
			t.Errorf("GOOS %s must be refused", goos)
		}
	}
	currentGOOS = "linux"
	if _, err := CreateIdentityToken("user_42", IdentityTokenOptions{Secret: SecretText("cgis_test")}); err != nil {
		t.Error("linux must work")
	}
}

func TestIdentitySecretResolution(t *testing.T) {
	opts := IdentityTokenOptions{IssuedAt: i64(1767225600)}
	want := func(secret string) string {
		tok, _ := CreateIdentityToken("user_42", IdentityTokenOptions{Secret: SecretText(secret), IssuedAt: i64(1767225600)})
		return tok
	}
	code := func(err error) string {
		var e *Error
		if errors.As(err, &e) {
			return e.Code
		}
		return ""
	}

	t.Setenv(IdentitySecretsEnv, "")
	t.Setenv(IdentitySecretEnv, "")
	if _, err := CreateIdentityToken("user_42", opts); code(err) != "missing_identity_secret" {
		t.Error("no secret must be missing_identity_secret")
	}

	t.Setenv(IdentitySecretEnv, "cgis_single")
	if tok, err := CreateIdentityToken("user_42", opts); err != nil || tok != want("cgis_single") {
		t.Error("the single secret must be used")
	}

	t.Setenv(IdentitySecretsEnv, `{"app_a":"cgis_a","app_b":"cgis_b"}`)
	withApp := opts
	withApp.AppID = "app_b"
	if tok, err := CreateIdentityToken("user_42", withApp); err != nil || tok != want("cgis_b") {
		t.Error("the app's secret must win")
	}
	withApp.AppID = "app_unknown"
	if tok, err := CreateIdentityToken("user_42", withApp); err != nil || tok != want("cgis_single") {
		t.Error("an unknown app falls back to the single secret")
	}

	t.Setenv(IdentitySecretEnv, "")
	if _, err := CreateIdentityToken("user_42", opts); code(err) != "missing_identity_secret" {
		t.Error("several apps and no AppID must be missing_identity_secret")
	}

	t.Setenv(IdentitySecretsEnv, `["not","an","object"]`)
	_, err := CreateIdentityToken("user_42", opts)
	if code(err) != "invalid_identity_secrets" {
		t.Fatal("bad JSON must be invalid_identity_secrets")
	}
	if strings.Contains(err.Error(), "not") && strings.Contains(err.Error(), "object\"") {
		t.Error("the message must not echo the value")
	}

	// A client's own secret is used before the environment, and opts.Secret is ignored there.
	t.Setenv(IdentitySecretsEnv, "")
	c, _, _ := newTestClient(t, nil, WithIdentitySecret("cgis_client"))
	withSecret := opts
	withSecret.Secret = SecretText("cgis_ignored")
	if tok, err := c.CreateIdentityToken("user_42", withSecret); err != nil || tok != want("cgis_client") {
		t.Error("the client's secret must be used")
	}
}

func TestIdentityTokenUsesClientClock(t *testing.T) {
	c, _, _ := newTestClient(t, nil, WithIdentitySecret("cgis_client"))
	tok, err := c.CreateIdentityToken("user_42", IdentityTokenOptions{})
	if err != nil || !strings.HasSuffix(tok, ".1793016000") {
		t.Error("the token must carry the client clock's time")
	}
}
