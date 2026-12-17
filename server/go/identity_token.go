package clikgate

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"github.com/clikgate/clikgate-go/internal/secret"
	"os"
	"runtime"
	"strconv"
	"time"
	"unicode/utf8"
)

// Identity tokens (SPEC 26): your server proves to Clikgate that a customer ID belongs to the person signed in to
// your app (path A of https://clikgate.com/docs/identify-users). Return the token in your sign-in and "current
// user" responses; the app passes it to the mobile SDK's identifyUser. No network call and no API key.
//
//	version 1: base64url(HMAC-SHA256(secret, customerID + "." + issuedAt)) + "." + issuedAt
//	version 2: base64url(HMAC-SHA256(secret, "v2\n" + len(cid) + ":" + cid + "\n" + issuedAt + "\n" + since))
//	           + "." + issuedAt + "." + since   (cid: the canonical customer ID; len: its length in UTF-8 bytes)

// Secret is a secret text given in code, such as IdentityTokenOptions.Secret. It shows itself as Secret(set) or
// Secret(not set) in every fmt verb, JSON and slog, and also inside your own structs, in fields that aren't
// exported: the text sits inside a function, which Go always prints as an address. The zero Secret is "not set".
// It is the same type as signing.Secret.
type Secret = secret.Text

// SecretText makes a Secret. SecretText("") is not set.
//
//	opts := clikgate.IdentityTokenOptions{Secret: clikgate.SecretText(os.Getenv("MY_IDENTITY_SECRET"))}
func SecretText(text string) Secret { return secret.New(text) }

// IdentityTokenOptions are the options of CreateIdentityToken.
type IdentityTokenOptions struct {
	// AppID picks that app's secret from WithIdentitySecrets or CLIKGATE_IDENTITY_SECRETS.
	AppID string
	// Secret is the identity secret to sign with (the package-level function only; the client uses its own),
	// made with SecretText. It never shows its text, even inside your own structs. Default: the app's secret, else
	// CLIKGATE_IDENTITY_SECRET.
	Secret Secret
	// IssuedAt is when the token is issued, in Unix seconds. nil means now.
	IssuedAt *int64
	// CustomerSince is when this person became your customer (their account's creation time). It makes a
	// version 2 token, so Clikgate can tell an existing customer from a new one. nil makes a version 1 token, so
	// you can pass a nullable column as it is. Not in private mode.
	CustomerSince *time.Time
}

const (
	maxTokenCustomerID = 255
	minCustomerSince   = 631152000 // 1990-01-01
	clockAllowance     = 300       // seconds an account date may be after issuedAt
)

// clientPlatforms are the GOOS values of programs that run in a browser or on a phone, where an identity secret
// must never be.
var clientPlatforms = map[string]bool{"js": true, "wasip1": true, "android": true, "ios": true}

// currentGOOS is runtime.GOOS; tests replace it.
var currentGOOS = runtime.GOOS

// secretSource is where a client's secrets come from (its options); the environment is read when they are empty.
type secretSource struct {
	single string
	byApp  map[string]string
}

// CreateIdentityToken makes an identity token for your signed-in user. It reads CLIKGATE_IDENTITY_SECRET, or with
// AppID that app's secret from CLIKGATE_IDENTITY_SECRETS (a JSON object); opts.Secret overrides both. No network
// call; no API key needed.
//
// Errors (*Error): ClikgateServerOnlyError server_only when built for a browser or phone (GOOS js, wasip1,
// android, ios); ConfigurationError missing_identity_secret or invalid_identity_secrets; InvalidRequestError
// invalid_customer_id for an empty or too long customer ID (1 to 255 characters); InvalidRequestError
// invalid_argument for an account date before 1990 or after the token's issue time. The secret, the token and the
// customer ID are never in a message or a log line.
//
//	token, err := clikgate.CreateIdentityToken(user.ID, clikgate.IdentityTokenOptions{})
//	// with the account date (version 2), so existing customers are never counted as new ones:
//	token, err = clikgate.CreateIdentityToken(user.ID, clikgate.IdentityTokenOptions{CustomerSince: &user.CreatedAt})
func CreateIdentityToken(customerID string, opts IdentityTokenOptions) (string, error) {
	return createIdentityToken(secretSource{}, time.Now(), customerID, opts)
}

// CreateIdentityToken makes an identity token with this client's identity secrets (WithIdentitySecret,
// WithIdentitySecrets, else the environment). opts.Secret is ignored here. See the package-level
// CreateIdentityToken.
//
//	token, err := client.CreateIdentityToken(user.ID, clikgate.IdentityTokenOptions{})
//	token, err = client.CreateIdentityToken(user.ID, clikgate.IdentityTokenOptions{AppID: "app_…"}) // several apps
func (c *Client) CreateIdentityToken(customerID string, opts IdentityTokenOptions) (string, error) {
	opts.Secret = Secret{}
	return createIdentityToken(c.identity(), c.clock.Now(), customerID, opts)
}

func createIdentityToken(src secretSource, now time.Time, customerID string, opts IdentityTokenOptions) (string, error) {
	if clientPlatforms[currentGOOS] {
		return "", &Error{Kind: KindServerOnly, Code: "server_only", Message: "CreateIdentityToken runs on your server only: it needs your identity secret, which must never be in an app or website. Return the token from your sign-in response instead. See https://clikgate.com/docs/identify-users"}
	}
	badID := localError("invalid_customer_id", "customerID must be your own user ID as a string of 1-255 characters (never an email or phone number).", "customer_id")
	if customerID == "" || !utf8.ValidString(customerID) || utf8.RuneCountInString(customerID) > maxTokenCustomerID {
		return "", badID
	}
	issuedAt := now.Unix()
	if opts.IssuedAt != nil {
		issuedAt = *opts.IssuedAt
	}
	if issuedAt < 0 {
		return "", localError("invalid_argument", "IssuedAt must be whole Unix seconds.", "issued_at")
	}
	if opts.CustomerSince == nil {
		secret, err := resolveSecret(src, opts)
		if err != nil {
			return "", err
		}
		return signToken(secret, customerID+"."+strconv.FormatInt(issuedAt, 10)) + "." + strconv.FormatInt(issuedAt, 10), nil
	}
	since := opts.CustomerSince.Unix()
	if since < minCustomerSince || since > issuedAt+clockAllowance {
		return "", localError("invalid_argument", "CustomerSince must be between 1990 and the time the token is issued.", "customer_since")
	}
	cid := CanonicalCustomerID(customerID)
	if cid == "" {
		return "", badID
	}
	secret, err := resolveSecret(src, opts)
	if err != nil {
		return "", err
	}
	issued, sinceText := strconv.FormatInt(issuedAt, 10), strconv.FormatInt(since, 10)
	msg := "v2\n" + strconv.Itoa(len(cid)) + ":" + cid + "\n" + issued + "\n" + sinceText
	return signToken(secret, msg) + "." + issued + "." + sinceText, nil
}

// signToken is base64url without padding of HMAC-SHA256(secret, message), both as UTF-8 bytes.
func signToken(secret, message string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(message))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// resolveSecret picks the secret (SPEC 26): opts.Secret; else, with AppID, that app's secret; else the single
// secret; else a ConfigurationError.
func resolveSecret(src secretSource, opts IdentityTokenOptions) (string, error) {
	if text := secret.Reveal(opts.Secret); text != "" {
		return text, nil
	}
	byApp := src.byApp
	if byApp == nil {
		var err error
		if byApp, err = identitySecretsFromEnv(); err != nil {
			return "", err
		}
	}
	if opts.AppID != "" && byApp[opts.AppID] != "" {
		return byApp[opts.AppID], nil
	}
	single := src.single
	if single == "" {
		single = os.Getenv(IdentitySecretEnv)
	}
	if single != "" {
		return single, nil
	}
	if opts.AppID == "" && len(byApp) > 0 {
		return "", configError("missing_identity_secret", "Several apps' identity secrets are set ("+IdentitySecretsEnv+"): pass AppID to choose one.", "app_id")
	}
	msg := "No identity secret: set " + IdentitySecretEnv + " on your server (Developers › SDKs › your app › Set up identity › Identity secret)."
	if opts.AppID != "" {
		msg = "No identity secret for this app: add it to " + IdentitySecretsEnv + " or set " + IdentitySecretEnv + "."
	}
	return "", configError("missing_identity_secret", msg, "secret")
}
