package sigcore

// Port of signing/src/bytes.ts: base32 (keys), base64url (signatures), hex (digests), strict UTF-8, SHA-256, HMAC
// and a constant-time comparison, plus the few text helpers the specification defines itself (lengths in code
// points, ASCII-only lowercase, trimming spaces and tabs only).
//
// Go strings hold UTF-8 bytes, while the reference's strings hold UTF-16 code units. Where the reference talks
// about a "lone surrogate" (half of a UTF-16 pair, which has no UTF-8 form), a Go string holds bytes that are not
// valid UTF-8 instead: both are "not well-formed text", and both are refused in the same places.

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"unicode/utf8"
)

// base32Alphabet is RFC 4648's base32 alphabet in lowercase.
const base32Alphabet = "abcdefghijklmnopqrstuvwxyz234567"

// base32Value gives each byte's value in the alphabet, or -1 for a byte that isn't in it.
var base32Value = func() [256]int {
	var table [256]int
	for i := range table {
		table[i] = -1
	}
	for i := 0; i < len(base32Alphabet); i++ {
		table[base32Alphabet[i]] = i
	}
	return table
}()

// Base32Encode writes bytes in RFC 4648 base32, lowercase, without padding. Keys and key IDs use it.
//
//	Base32Encode([]byte("hi")) // "nbuq"
func Base32Encode(data []byte) string {
	out := make([]byte, 0, (len(data)*8+4)/5)
	buffer := 0
	bits := 0
	for _, b := range data {
		buffer = buffer<<8 | int(b)
		bits += 8
		for bits >= 5 {
			bits -= 5
			out = append(out, base32Alphabet[(buffer>>bits)&31])
		}
		// Keep only the bits not written yet, so the buffer never grows
		buffer &= (1 << bits) - 1
	}
	if bits > 0 {
		out = append(out, base32Alphabet[(buffer<<(5-bits))&31])
	}
	return string(out)
}

// Base32Decode is the strict reader for Base32Encode: lowercase letters and the digits 2 to 7 only, no padding,
// and the unused low bits of the last character must be zero, so every byte string has exactly one spelling.
// The second result is false for anything else.
//
//	data, ok := Base32Decode("nbuq") // []byte("hi"), true
//	_, ok = Base32Decode("NBUQ")     // false: capitals are refused
func Base32Decode(text string) ([]byte, bool) {
	// 8 characters carry 5 bytes; these remainders can never come out of the encoder
	switch len(text) % 8 {
	case 1, 3, 6:
		return nil, false
	}
	out := make([]byte, 0, len(text)*5/8)
	buffer := 0
	bits := 0
	for i := 0; i < len(text); i++ {
		value := base32Value[text[i]]
		if value < 0 {
			return nil, false
		}
		buffer = buffer<<5 | value
		bits += 5
		if bits >= 8 {
			bits -= 8
			out = append(out, byte((buffer>>bits)&255))
			buffer &= (1 << bits) - 1
		}
	}
	// Bits left over that aren't zero: no encoder writes that
	if buffer != 0 {
		return nil, false
	}
	return out, true
}

// Base64URLEncode writes bytes in base64url without padding (RFC 4648 section 5). Signatures travel in it.
//
//	Base64URLEncode([]byte{0xfb, 0xff}) // "-_8"
func Base64URLEncode(data []byte) string {
	return base64.RawURLEncoding.EncodeToString(data)
}

// Base64URLDecode is the strict reader for Base64URLEncode: the URL alphabet only, no padding, and unused bits
// that are zero. The second result is false for anything else.
//
//	data, ok := Base64URLDecode("-_8") // []byte{0xfb, 0xff}, true
//	_, ok = Base64URLDecode("-_8=")    // false: padding is refused
func Base64URLDecode(text string) ([]byte, bool) {
	// Go's decoder skips line breaks, so the alphabet is checked here first, character by character
	for i := 0; i < len(text); i++ {
		c := text[i]
		isLetter := (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')
		if !isLetter && !(c >= '0' && c <= '9') && c != '_' && c != '-' {
			return nil, false
		}
	}
	if len(text)%4 == 1 {
		return nil, false
	}
	data, err := base64.RawURLEncoding.DecodeString(text)
	if err != nil {
		return nil, false
	}
	// One spelling per byte string: writing the bytes again must give the same text
	if Base64URLEncode(data) != text {
		return nil, false
	}
	return data, true
}

// HexEncode writes bytes as lowercase hex. Digests are shown this way.
//
//	HexEncode([]byte{0xab, 0x01}) // "ab01"
func HexEncode(data []byte) string {
	return hex.EncodeToString(data)
}

// HexDecode reads lowercase hex only. The second result is false for anything else (capitals too).
//
//	data, ok := HexDecode("ab01") // []byte{0xab, 0x01}, true
//	_, ok = HexDecode("AB01")     // false
func HexDecode(text string) ([]byte, bool) {
	if len(text)%2 != 0 {
		return nil, false
	}
	for i := 0; i < len(text); i++ {
		c := text[i]
		if !(c >= '0' && c <= '9') && !(c >= 'a' && c <= 'f') {
			return nil, false
		}
	}
	data, err := hex.DecodeString(text)
	if err != nil {
		return nil, false
	}
	return data, true
}

// IsWellFormed reports whether a text is valid UTF-8, so it has exactly one meaning as Unicode text. Go's check
// also refuses encoded surrogates (U+D800 to U+DFFF) and overlong forms, as strict UTF-8 does. This is the Go
// form of the reference's isWellFormed (no lone surrogate) and utf8Decode (strict UTF-8).
//
//	IsWellFormed("café")   // true
//	IsWellFormed("\xed\xa0\x80") // false: an encoded surrogate
func IsWellFormed(text string) bool {
	return utf8.ValidString(text)
}

// CodePointLength counts the code points of a text: how every length in characters is counted (SPEC
// "Conventions"), never bytes and never UTF-16 units. For text that isn't valid UTF-8, each bad byte counts as one.
//
//	CodePointLength("café") // 4, though it is 5 bytes
func CodePointLength(text string) int {
	return utf8.RuneCountInString(text)
}

// FirstCodePoints gives the first count code points of a text (all of it when it is shorter).
//
//	FirstCodePoints("cafés", 4) // "café"
func FirstCodePoints(text string, count int) string {
	seen := 0
	for at := range text {
		if seen == count {
			return text[:at]
		}
		seen++
	}
	return text
}

// ASCIILower changes A to Z into a to z and nothing else. Never the runtime's own case mapping, which knows
// letters this must not touch (SPEC "Conventions": lowercase).
//
//	ASCIILower("ÀBC") // "Àbc"
func ASCIILower(text string) string {
	out := []byte(text)
	for i, c := range out {
		if c >= 'A' && c <= 'Z' {
			out[i] = c + ('a' - 'A')
		}
	}
	return string(out)
}

// TrimSpaces removes the spaces (U+0020) and tabs (U+0009) at both ends of a text: only these two (SPEC
// "Conventions": trimmed).
//
//	TrimSpaces("\t a b  ") // "a b  ": the no-break space stays
func TrimSpaces(text string) string {
	start := 0
	end := len(text)
	for start < end && (text[start] == ' ' || text[start] == '\t') {
		start++
	}
	for end > start && (text[end-1] == ' ' || text[end-1] == '\t') {
		end--
	}
	return text[start:end]
}

// SHA256 hashes the parts one after the other, as if they were one byte string.
//
//	digest := SHA256([]byte("a"), []byte("b")) // the same as SHA256([]byte("ab"))
func SHA256(parts ...[]byte) []byte {
	hash := sha256.New()
	for _, part := range parts {
		hash.Write(part)
	}
	return hash.Sum(nil)
}

// HMACSHA256 is HMAC with SHA-256 (RFC 2104).
//
//	tag := HMACSHA256(key, message)
func HMACSHA256(key, message []byte) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write(message)
	return mac.Sum(nil)
}

// ConstantTimeEqual compares two byte strings in a time that doesn't depend on where they differ. Byte strings of
// different lengths are not equal; they are still compared, so that answer takes as long as another.
//
//	ConstantTimeEqual(expected, given)
func ConstantTimeEqual(a, b []byte) bool {
	if len(a) != len(b) {
		// Still do a comparison of equal-length values, so the time doesn't depend on where the difference is
		subtle.ConstantTimeCompare(a, a)
		return false
	}
	return subtle.ConstantTimeCompare(a, b) == 1
}
