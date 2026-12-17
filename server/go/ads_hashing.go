package clikgate

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strings"
	"unicode"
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

// lowerEmail lowercases as JavaScript's toLowerCase and Python's lower() do (SPEC 25): one character at a time,
// with the two rules they apply that Go's strings.ToLower doesn't. İ becomes i + U+0307, and a capital sigma Σ
// becomes the final ς at the end of a word (Unicode's Final_Sigma: after a cased letter, and not before one,
// skipping case-ignorable characters such as "." and combining marks), else σ. So "ΟΔΟΣ@EXAMPLE.COM" hashes as
// "οδος@example.com" in every SDK.
func lowerEmail(text string) string {
	runes := []rune(upperDotted.Replace(text))
	var out strings.Builder
	out.Grow(len(text))
	for i, r := range runes {
		if r == 'Σ' && finalSigma(runes, i) {
			out.WriteRune('ς')
			continue
		}
		out.WriteRune(unicode.ToLower(r))
	}
	return out.String()
}

// finalSigma is Unicode's Final_Sigma condition for the Σ at i: a cased letter comes before it, and none after it,
// skipping case-ignorable characters on both sides.
func finalSigma(runes []rune, i int) bool {
	before := false
	for j := i - 1; j >= 0; j-- {
		if caseIgnorable(runes[j]) {
			continue
		}
		before = cased(runes[j])
		break
	}
	if !before {
		return false
	}
	for j := i + 1; j < len(runes); j++ {
		if caseIgnorable(runes[j]) {
			continue
		}
		return !cased(runes[j])
	}
	return true
}

// cased is Unicode's Cased property: upper, lower and title case letters, and Other_Lowercase and
// Other_Uppercase.
func cased(r rune) bool {
	return unicode.In(r, unicode.Lu, unicode.Ll, unicode.Lt, unicode.Other_Lowercase, unicode.Other_Uppercase)
}

// wordBreakMid are the characters of Word_Break MidLetter, MidNumLet and Single_Quote, which are case-ignorable.
var wordBreakMid = map[rune]bool{
	'\'': true, '.': true, ':': true, '\u00B7': true, '\u0387': true, '\u055F': true, '\u05F4': true, '\u2018': true,
	'\u2019': true, '\u2024': true, '\u2027': true, '\uFE13': true, '\uFE52': true, '\uFE55': true, '\uFF07': true,
	'\uFF0E': true, '\uFF1A': true,
}

// caseIgnorable is Unicode's Case_Ignorable property: marks (Mn, Me), format characters (Cf), modifier letters
// and symbols (Lm, Sk), and the word-break characters above.
func caseIgnorable(r rune) bool {
	return wordBreakMid[r] || unicode.In(r, unicode.Mn, unicode.Me, unicode.Cf, unicode.Lm, unicode.Sk)
}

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
		value := lowerEmail(trimUnicodeSpace(email))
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
