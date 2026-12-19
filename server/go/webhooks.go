package clikgate

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strconv"
	"strings"
	"time"
)

// Webhook verification (SPEC 14).
//
// Clikgate signs every webhook delivery with your endpoint's secret and sends the signature in a header:
//
//	Clikgate-Signature: t=<unix seconds>,v1=<hex>[,v1=<hex>]
//	hex = lower-case hex of HMAC-SHA256(key = the whole secret "whsec_…", message = "<t>." + the raw body)
//
// Verifying means computing the same HMAC and comparing. The timestamp is inside the signed message, so an old
// delivery can't be replayed with a new time, and a delivery older (or newer) than the tolerance is refused.

// SignatureHeader is the name of the header that carries the signature.
const SignatureHeader = "Clikgate-Signature"

// defaultTolerance is how far the signature's time may be from now (in either direction).
const defaultTolerance = 300 * time.Second

// VerifyOptions are the options of VerifyWebhookWithOptions.
type VerifyOptions struct {
	// Tolerance is how far the signature's time may be from now, in either direction. nil means 5 minutes. A
	// pointer to 0 turns the time check off: for tests only, never in production. The check is in whole seconds,
	// so a part of a second counts as a whole one (500 ms allows 1 s). A negative tolerance is an
	// InvalidRequestError invalid_argument, never "off".
	Tolerance *time.Duration
	// Now is the current time. The zero time means the real clock.
	Now time.Time
}

// signatureError is a SignatureVerificationError. Its message never holds the secret, a signature or the body.
func signatureError(code, message string) *Error {
	return &Error{Kind: KindSignatureVerification, Code: code, Message: message}
}

// VerifyWebhook checks a webhook delivery and returns its event. body must be the raw request body, exactly as
// received (re-encoding parsed JSON changes the bytes Clikgate signed). header is the Clikgate-Signature header
// and secret the endpoint's secret (whsec_…). The signature's time may be at most 5 minutes from now.
//
// The error is an *Error of class SignatureVerificationError with code missing_signature, malformed_signature,
// timestamp_outside_tolerance, no_matching_signature or invalid_payload. Delivery is at least once: use the
// event's ID to ignore one you have already handled.
//
//	func clikgateWebhook(w http.ResponseWriter, r *http.Request) {
//		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20)) // never cut a body short: refuse it
//		if err != nil {
//			http.Error(w, "body too large or unreadable", http.StatusRequestEntityTooLarge)
//			return
//		}
//		event, err := clikgate.VerifyWebhook(body, r.Header.Get(clikgate.SignatureHeader), os.Getenv("CLIKGATE_WEBHOOK_SECRET"))
//		if err != nil {
//			http.Error(w, "bad signature", http.StatusBadRequest)
//			return
//		}
//		log.Print("event ", event.Type)
//	}
func VerifyWebhook(body []byte, header, secret string) (*WebhookEvent, error) {
	if secret == "" {
		return nil, localError("invalid_argument", "secret must be the endpoint secret (whsec_…).", "secret")
	}
	return verifyWebhook(body, header, []string{secret}, VerifyOptions{})
}

// VerifyWebhookWithOptions is VerifyWebhook with a choice of tolerance and clock, and any number of secrets: it
// succeeds when any secret matches any v1 signature (use it while you rotate your endpoint's secret).
//
//	event, err := clikgate.VerifyWebhookWithOptions(body, header, []string{newSecret, oldSecret}, clikgate.VerifyOptions{})
func VerifyWebhookWithOptions(body []byte, header string, secrets []string, opts VerifyOptions) (*WebhookEvent, error) {
	if len(secrets) == 0 {
		return nil, localError("invalid_argument", "secrets must be a non-empty list of endpoint secrets.", "secrets")
	}
	for _, s := range secrets {
		if s == "" {
			return nil, localError("invalid_argument", "secrets must be a non-empty list of endpoint secrets.", "secrets")
		}
	}
	if opts.Tolerance != nil && *opts.Tolerance < 0 {
		return nil, localError("invalid_argument", "Tolerance can't be negative; 0 turns the time check off (tests only).", "tolerance")
	}
	return verifyWebhook(body, header, secrets, opts)
}

// Verify is VerifyWebhook using the client's clock (WithClock).
//
//	event, err := client.Webhooks.Verify(body, r.Header.Get(clikgate.SignatureHeader), secret)
func (s *WebhooksService) Verify(body []byte, header, secret string) (*WebhookEvent, error) {
	if secret == "" {
		return nil, localError("invalid_argument", "secret must be the endpoint secret (whsec_…).", "secret")
	}
	return verifyWebhook(body, header, []string{secret}, VerifyOptions{Now: s.c.clock.Now()})
}

// VerifyAny is VerifyWebhookWithOptions with several secrets and the client's clock.
//
//	event, err := client.Webhooks.VerifyAny(body, r.Header.Get(clikgate.SignatureHeader), []string{newSecret, oldSecret})
func (s *WebhooksService) VerifyAny(body []byte, header string, secrets []string) (*WebhookEvent, error) {
	return VerifyWebhookWithOptions(body, header, secrets, VerifyOptions{Now: s.c.clock.Now()})
}

// parsedSignature is the header read into its parts.
type parsedSignature struct {
	timestamp  int64
	tText      string   // the timestamp exactly as sent: the signed message starts with it
	tOverflow  bool     // the timestamp has digits only but is too large for int64
	signatures []string // every v1 value
}

// parseSignature reads "t=<digits>,v1=<hex>,…". Parts are split at the first "="; spaces around them are ignored;
// other schemes (v0, …) are ignored.
func parseSignature(header string) (parsedSignature, *Error) {
	var p parsedSignature
	if strings.TrimSpace(header) == "" {
		return p, signatureError("missing_signature", "The Clikgate-Signature header is missing.")
	}
	malformed := signatureError("malformed_signature", "The Clikgate-Signature header is malformed (expected t=<unix seconds>,v1=<hex>).")
	haveT, badT := false, false
	for _, part := range strings.Split(header, ",") {
		key, value, found := strings.Cut(strings.TrimSpace(part), "=")
		if !found {
			continue
		}
		key, value = strings.TrimSpace(key), strings.TrimSpace(value)
		switch key {
		case "t":
			if !isDigits(value) {
				badT = true
				continue
			}
			haveT = true
			p.tText = value
			n, err := strconv.ParseInt(value, 10, 64)
			p.timestamp, p.tOverflow = n, err != nil
		case "v1":
			p.signatures = append(p.signatures, value)
		}
	}
	if badT || !haveT || len(p.signatures) == 0 {
		return p, malformed
	}
	return p, nil
}

// verifyWebhook runs the steps of SPEC 14 in order: header, time, signature, body.
func verifyWebhook(body []byte, header string, secrets []string, opts VerifyOptions) (*WebhookEvent, error) {
	if err := checkSignature(body, header, secrets, opts); err != nil {
		return nil, err
	}

	// The body must be a JSON object.
	var probe map[string]any
	if err := decodeJSON(body, &probe); err != nil || probe == nil {
		return nil, signatureError("invalid_payload", "The body is not a JSON event object.")
	}
	var event WebhookEvent
	if err := json.Unmarshal(body, &event); err != nil {
		return nil, signatureError("invalid_payload", "The body is not a Clikgate event object.")
	}
	return &event, nil
}

// checkSignature is verifyWebhook without the body's own checks: header, time, signature. nil when they are right.
func checkSignature(body []byte, header string, secrets []string, opts VerifyOptions) *Error {
	sig, perr := parseSignature(header)
	if perr != nil {
		return perr
	}

	// The time check, in both directions.
	tolerance := defaultTolerance
	if opts.Tolerance != nil {
		tolerance = *opts.Tolerance
	}
	now := opts.Now
	if now.IsZero() {
		now = time.Now()
	}
	if tolerance > 0 {
		// Whole seconds, rounded up: 500 ms allows a signature 1 s old
		seconds := int64((tolerance + time.Second - 1) / time.Second)
		diff := now.Unix() - sig.timestamp
		if diff < 0 {
			diff = -diff
		}
		if sig.tOverflow || diff > seconds {
			return signatureError("timestamp_outside_tolerance", "The signature timestamp is more than "+
				strconv.FormatInt(seconds, 10)+" s from now; the request may be a replay, or this server's clock is wrong.")
		}
	}

	// The signature: compare the expected HMAC with every v1 value in constant time. hmac.Equal takes the same
	// time whatever the content when the lengths are equal; a different length is simply a mismatch.
	matched := false
	for _, secret := range secrets {
		expected := []byte(expectedSignature(secret, sig.tText, body))
		for _, candidate := range sig.signatures {
			if hmac.Equal(expected, []byte(candidate)) {
				matched = true
			}
		}
	}
	if !matched {
		return signatureError("no_matching_signature", "No signature matches: check the endpoint secret, and that you pass the raw body.")
	}
	return nil
}

// expectedSignature is the lower-case hex HMAC-SHA256 of "<t>." + body, keyed with the whole secret.
func expectedSignature(secret, t string, body []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(t + "."))
	mac.Write(body)
	return hex.EncodeToString(mac.Sum(nil))
}
