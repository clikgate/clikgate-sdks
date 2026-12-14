package clikgate

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// Customer IDs (SPEC 27) have one canonical form everywhere, the same form the API stores and checks, so an ID sent
// from your server, a known-customers import and an identity token always match.
//
// Use your own stable user ID (for example "u_10482"), never an email, phone number or national ID.

// CustomerIDMaxLength is the longest customer ID kept as a known customer, in Unicode code points.
const CustomerIDMaxLength = 128

// Customer ID warnings (CustomerIDWarning returns one of these, or "").
const (
	CustomerIDEmpty               = "empty"
	CustomerIDTooLong             = "too_long"
	CustomerIDLooksLikeEmail      = "looks_like_email"
	CustomerIDLooksLikeNationalID = "looks_like_national_id"
	CustomerIDLooksLikePhone      = "looks_like_phone"
)

// isTrimmed is true for the characters trimmed from both ends of a customer ID: Unicode White_Space and U+FEFF
// (the byte-order mark). The list is written out so it never depends on the Go version.
func isTrimmed(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0x85, 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
		return true
	}
	return r >= 0x2000 && r <= 0x200A
}

// trimUnicodeSpace removes White_Space and U+FEFF from both ends of s.
func trimUnicodeSpace(s string) string {
	return strings.TrimFunc(s, isTrimmed)
}

// CanonicalCustomerID is the canonical form of a customer ID: Unicode NFC (so "café" typed two ways is the same
// ID), then trimmed of white space and U+FEFF at both ends. Letter case is kept. It works offline.
//
//	clikgate.CanonicalCustomerID("  user_42\t") // "user_42"
func CanonicalCustomerID(id string) string {
	return trimUnicodeSpace(nfc(id))
}

var (
	elevenDigits = regexp.MustCompile(`^[0-9]{11}$`)
	phoneDigits  = regexp.MustCompile(`^\+?[0-9]{10,15}$`)
)

// CustomerIDWarning says why Clikgate wouldn't keep this ID as a known customer, or "" when it is fine. The first
// match wins: "empty", "too_long" (more than 128 code points), "looks_like_email" (an @ with a dot after it),
// "looks_like_national_id" (exactly 11 digits, unless allow11DigitIDs), "looks_like_phone" (after removing spaces
// and dashes, an optional + then 10 to 15 digits). The SDK never refuses an ID because of this: the API decides.
//
//	clikgate.CustomerIDWarning("ada@example.com", false) // "looks_like_email"
//	clikgate.CustomerIDWarning("u_10482", false)         // ""
func CustomerIDWarning(id string, allow11DigitIDs bool) string {
	cid := CanonicalCustomerID(id)
	if cid == "" {
		return CustomerIDEmpty
	}
	if utf8.RuneCountInString(cid) > CustomerIDMaxLength {
		return CustomerIDTooLong
	}
	if at := strings.IndexByte(cid, '@'); at >= 0 && strings.Contains(cid[at+1:], ".") {
		return CustomerIDLooksLikeEmail
	}
	if elevenDigits.MatchString(cid) {
		if allow11DigitIDs {
			return ""
		}
		return CustomerIDLooksLikeNationalID
	}
	if phoneDigits.MatchString(strings.NewReplacer(" ", "", "-", "").Replace(cid)) {
		return CustomerIDLooksLikePhone
	}
	return ""
}
