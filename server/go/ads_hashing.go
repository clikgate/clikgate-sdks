package clikgate

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strings"
)

// HashedIdentifiers are the hashed email and phone for ad network matching (SPEC 25): SHA-256, as 64 lower-case
// hex characters. A field is "" when its input wasn't given. ApplyTo copies them into GoalOptions.
type HashedIdentifiers struct {
	// HashedEmail is the SHA-256 of the email, trimmed and lowercased.
	HashedEmail string `json:"hashed_email,omitempty"`
	// HashedPhoneE164 is the SHA-256 of the phone in E.164 with the + ("+2348031234567").
	HashedPhoneE164 string `json:"hashed_phone_e164,omitempty"`
	// HashedPhoneDigits is the SHA-256 of the phone digits with the country code, no + ("2348031234567").
	HashedPhoneDigits string `json:"hashed_phone_digits,omitempty"`
}

// ApplyTo copies the hashes that are set into a goal's options.
//
//	hashed, err := clikgate.HashForAds(customer.Email, customer.Phone)
//	if err == nil {
//		hashed.ApplyTo(&opts)
//	}
func (h HashedIdentifiers) ApplyTo(o *GoalOptions) {
	if h.HashedEmail != "" {
		o.HashedEmail = h.HashedEmail
	}
	if h.HashedPhoneE164 != "" {
		o.HashedPhoneE164 = h.HashedPhoneE164
	}
	if h.HashedPhoneDigits != "" {
		o.HashedPhoneDigits = h.HashedPhoneDigits
	}
}

var (
	nonDigits   = regexp.MustCompile(`[^0-9]`)
	e164Digits  = regexp.MustCompile(`^[1-9][0-9]{6,14}$`)
	upperDotted = strings.NewReplacer("İ", "i̇") // İ lowercases to two characters, as in JavaScript and Python
)

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// HashForAds hashes an email and/or a phone on your own server, for a goal's ad network matching. It is pure and
// offline. Pass "" for a value you don't have. In private mode Clikgate never hashes for you: hash on your server
// with this helper and send only the hashes.
//
//   - email: trimmed and lowercased; it must contain @.
//   - phone: must include its country code (start with + or 00); spaces and punctuation are removed, and the
//     result must be 7 to 15 digits starting with 1 to 9. A national number such as "0803 123 4567" is refused:
//     the SDK never guesses the country.
//
// Errors are InvalidRequestError invalid_argument with Param "email" or "phone"; the input is never in the
// message.
//
//	hashed, err := clikgate.HashForAds("ada@example.com", "+234 803 123 4567")
func HashForAds(email, phone string) (HashedIdentifiers, error) {
	var out HashedIdentifiers
	if email != "" {
		value := strings.ToLower(upperDotted.Replace(trimUnicodeSpace(email)))
		if !strings.Contains(value, "@") {
			return HashedIdentifiers{}, localError("invalid_argument", "email must be an email address (it contains @).", "email")
		}
		out.HashedEmail = sha256Hex(value)
	}
	if phone != "" {
		trimmed := trimUnicodeSpace(phone)
		digits := nonDigits.ReplaceAllString(trimmed, "")
		switch {
		case strings.HasPrefix(trimmed, "00"):
			digits = digits[2:]
		case !strings.HasPrefix(trimmed, "+"):
			digits = ""
		}
		if !e164Digits.MatchString(digits) {
			return HashedIdentifiers{}, localError("invalid_argument", `phone must include its country code, e.g. "+234 803 123 4567" (7-15 digits after the +).`, "phone")
		}
		out.HashedPhoneE164 = sha256Hex("+" + digits)
		out.HashedPhoneDigits = sha256Hex(digits)
	}
	return out, nil
}
