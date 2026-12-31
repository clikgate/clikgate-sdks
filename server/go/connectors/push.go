package connectors

// What the two push connectors share: several devices of one person, dead tokens and signed tokens (JWT).

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"log/slog"
	"strconv"
	"time"

	"github.com/clikgate/clikgate-go"
)

// lastStart is how long after the first device's call another one is begun.
const lastStart = 30 * time.Second

// InvalidToken is a device token that is gone for good: the app was removed from that device. Printing it, and logging
// it, doesn't show the token or the customer.
type InvalidToken struct {
	// Token is the token to delete.
	Token string
	// CustomerID is your own ID of the customer.
	CustomerID string
	// AppID is the app of the message, "" when it has none.
	AppID string
}

const hiddenToken = "connectors.InvalidToken (not shown)"

// String says that the token isn't shown.
func (InvalidToken) String() string { return hiddenToken }

// GoString is String, for %#v.
func (InvalidToken) GoString() string { return hiddenToken }

// Format makes every fmt verb print String.
func (InvalidToken) Format(state fmt.State, _ rune) { _, _ = state.Write([]byte(hiddenToken)) }

// MarshalJSON writes String.
func (InvalidToken) MarshalJSON() ([]byte, error) { return json.Marshal(hiddenToken) }

// LogValue is what log/slog shows: String.
func (InvalidToken) LogValue() slog.Value { return slog.StringValue(hiddenToken) }

// InvalidTokenFunc is called when the provider says that a token is gone for good, so that you delete it. Whatever it
// does, the message's outcome stays the same. ctx ends with the send function's time.
type InvalidTokenFunc func(ctx context.Context, gone InvalidToken)

// tellGone calls the application's function; a panic in it is its own affair.
func (fn InvalidTokenFunc) tellGone(ctx context.Context, gone InvalidToken) {
	if fn == nil {
		return
	}
	defer func() { _ = recover() }()
	fn(ctx, gone)
}

// together is one outcome for all devices of a person: a device that has the message never gets it again.
func together(results []result) result {
	for _, is := range []func(clikgate.SendOutcome) bool{
		func(o clikgate.SendOutcome) bool { return o.Status == clikgate.OutcomeStatusAccepted },
		func(o clikgate.SendOutcome) bool { return o == internalError },
		func(o clikgate.SendOutcome) bool { return o.Status == clikgate.OutcomeStatusRetry },
		func(clikgate.SendOutcome) bool { return true },
	} {
		for _, r := range results {
			if !r.gone && is(r.outcome) {
				return r
			}
		}
	}
	return results[len(results)-1]
}

// pushConnector is a send function. sendTo sends to one device.
func pushConnector(connector string, usable func(string) bool, onInvalid InvalidTokenFunc, now func() time.Time, sendTo func(ctx context.Context, device string, message *clikgate.Message) result) clikgate.SendFunc {
	return func(ctx context.Context, message *clikgate.Message) (clikgate.SendOutcome, error) {
		devices, ok := deviceTokens(message.Contact, usable)
		if !ok {
			return noted(notConfigured, "contact_missing", nil).tell(ctx, connector)
		}
		if len(devices) == 0 {
			return noted(noContact, "contact_unusable", nil).tell(ctx, connector)
		}
		if message.Push == nil {
			return noted(notConfigured, "content_empty", nil).tell(ctx, connector)
		}
		var results []result
		from := now()
		for _, device := range devices {
			if len(results) > 0 && now().Sub(from) >= lastStart {
				break
			}
			sent := sendTo(ctx, device, message)
			results = append(results, sent)
			if sent.last {
				break
			}
			if sent.gone {
				onInvalid.tellGone(ctx, InvalidToken{Token: device, CustomerID: message.CustomerID, AppID: message.Push.AppID})
			}
		}
		return together(results).tell(ctx, connector)
	}
}

func deadToken(a *answer, code any) result {
	r := noted(noContact, a.code(), code)
	r.gone = true
	return r
}

// expiry is when the message is too late, in seconds since 1970.
func expiry(message *clikgate.Message) int64 {
	when, err := time.Parse(time.RFC3339, message.ExpiresAt)
	if err != nil {
		return 0
	}
	return when.Unix()
}

// richExpiry is when a rich push is too late: the earlier of the message's end and the design's.
func richExpiry(expires int64, rich *clikgate.RichPushPayload) int64 {
	if rich.ExpiresAt > 0 {
		return min(expires, rich.ExpiresAt)
	}
	return expires
}

// signer makes a JWT with one key: RS256 for Google, ES256 for Apple.
type signer func(header, claims map[string]any) (string, error)

func newSigner(sign func(digest []byte) ([]byte, error)) signer {
	return func(header, claims map[string]any) (string, error) {
		input := base64.RawURLEncoding.EncodeToString([]byte(encode(header))) + "." + base64.RawURLEncoding.EncodeToString([]byte(encode(claims)))
		digest := sha256.Sum256([]byte(input))
		signature, err := sign(digest[:])
		if err != nil {
			return "", err
		}
		return input + "." + base64.RawURLEncoding.EncodeToString(signature), nil
	}
}

// readKey reads a private key in PEM; nil when it isn't one.
func readKey(text string) any {
	block, _ := pem.Decode([]byte(text))
	if block == nil {
		return nil
	}
	if key, err := x509.ParsePKCS8PrivateKey(block.Bytes); err == nil {
		return key
	}
	if key, err := x509.ParsePKCS1PrivateKey(block.Bytes); err == nil {
		return key
	}
	if key, err := x509.ParseECPrivateKey(block.Bytes); err == nil {
		return key
	}
	return nil
}

// rsaSigner signs with an RSA key; nil when the text isn't one that can.
func rsaSigner(text string) signer {
	key, ok := readKey(text).(*rsa.PrivateKey)
	if !ok {
		return nil
	}
	return tried(newSigner(func(digest []byte) ([]byte, error) { return rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, digest) }))
}

// p256Signer signs with a P-256 key, in the form of a JWT (the two numbers, 32 bytes each); nil when the text isn't one.
func p256Signer(text string) signer {
	key, ok := readKey(text).(*ecdsa.PrivateKey)
	if !ok || key.Curve != elliptic.P256() {
		return nil
	}
	return tried(newSigner(func(digest []byte) ([]byte, error) {
		r, s, err := ecdsa.Sign(rand.Reader, key, digest)
		if err != nil {
			return nil, err
		}
		out := make([]byte, 64)
		r.FillBytes(out[:32])
		s.FillBytes(out[32:])
		return out, nil
	}))
}

// tried is the signer if it can sign at all: Go refuses a key that is too short only then.
func tried(s signer) signer {
	if _, err := s(nil, nil); err != nil {
		return nil
	}
	return s
}

func seconds(n int64) string { return strconv.FormatInt(n, 10) }
