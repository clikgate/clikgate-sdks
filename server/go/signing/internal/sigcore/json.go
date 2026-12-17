package sigcore

// A JSON reader "by value" (RFC 8259) for signing requests, lease answers and other JSON the signer is sent
// (signing SPEC 7.1, server SPEC 33.3). The reference reads these with ECMAScript's JSON.parse and then refuses
// any text that holds half of a surrogate pair (request.ts, isUnicodeJson). Go's encoding/json answers differently
// on several points, so it isn't used for them:
//
//   - a number is its value: 1.0, 1e0 and 1 are the same number (encoding/json's json.Number keeps "1.0" as text);
//   - of two equal keys in one object the last one counts;
//   - NaN, Infinity, an escape for half of a surrogate pair (encoding/json turns it into U+FFFD) and a byte order
//     mark before the text are refused;
//   - invalid UTF-8 is refused (encoding/json turns it into U+FFFD).
//
// Values come back as nil, bool, string, float64, []any and map[string]any. Numbers are float64 because that is
// exactly what the reference holds (an IEEE double); JSONInteger reads a whole number out of one the way the
// reference's checks do.

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"
)

// MaxJSONDepth is how deeply arrays and objects may nest in JSON read by ParseJSON (the top-level value is level
// 1). The reference refuses deeper JSON in the same check that refuses half of a surrogate pair (isUnicodeJson
// looks 64 levels below the top), so the same texts are refused here.
const MaxJSONDepth = 65

// JSONError is returned by ParseJSON for a text that isn't JSON. The message says what and where (a byte
// offset), never any of the text.
//
//	_, err := ParseJSON([]byte("{,}"))
//	var jerr *JSONError
//	errors.As(err, &jerr) // true
type JSONError struct {
	// Reason is a short description, such as "unexpected character" or "lone surrogate escape".
	Reason string
	// Offset is the byte position of the problem, or -1.
	Offset int
}

// Error gives "not JSON: <reason> at byte <offset>".
//
//	err.Error() // "not JSON: unexpected character at byte 1"
func (e *JSONError) Error() string {
	if e.Offset < 0 {
		return "not JSON: " + e.Reason
	}
	return fmt.Sprintf("not JSON: %s at byte %d", e.Reason, e.Offset)
}

type jsonParser struct {
	text string
	at   int
}

func (p *jsonParser) fail(reason string) error {
	return &JSONError{Reason: reason, Offset: p.at}
}

// skipSpace passes over the four whitespace characters of JSON, and nothing else (no byte order mark).
func (p *jsonParser) skipSpace() {
	for p.at < len(p.text) {
		switch p.text[p.at] {
		case ' ', '\t', '\n', '\r':
			p.at++
		default:
			return
		}
	}
}

func (p *jsonParser) value(depth int) (any, error) {
	p.skipSpace()
	if p.at >= len(p.text) {
		return nil, p.fail("unexpected end")
	}
	c := p.text[p.at]
	switch {
	case c == '{':
		return p.object(depth)
	case c == '[':
		return p.array(depth)
	case c == '"':
		return p.string()
	case c == 't':
		return p.literal("true", true)
	case c == 'f':
		return p.literal("false", false)
	case c == 'n':
		return p.literal("null", nil)
	case c == '-' || (c >= '0' && c <= '9'):
		return p.number()
	}
	return nil, p.fail("unexpected character")
}

func (p *jsonParser) literal(word string, value any) (any, error) {
	if !strings.HasPrefix(p.text[p.at:], word) {
		return nil, p.fail("unexpected character")
	}
	p.at += len(word)
	return value, nil
}

// digits passes over one or more digits; false when there is none.
func (p *jsonParser) digits() bool {
	start := p.at
	for p.at < len(p.text) && p.text[p.at] >= '0' && p.text[p.at] <= '9' {
		p.at++
	}
	return p.at > start
}

// number reads -?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)? as its value.
func (p *jsonParser) number() (any, error) {
	start := p.at
	if p.text[p.at] == '-' {
		p.at++
	}
	if p.at < len(p.text) && p.text[p.at] == '0' {
		p.at++
	} else if !p.digits() {
		return nil, p.fail("invalid number")
	}
	if p.at < len(p.text) && p.text[p.at] == '.' {
		p.at++
		if !p.digits() {
			return nil, p.fail("invalid number")
		}
	}
	if p.at < len(p.text) && (p.text[p.at] == 'e' || p.text[p.at] == 'E') {
		p.at++
		if p.at < len(p.text) && (p.text[p.at] == '+' || p.text[p.at] == '-') {
			p.at++
		}
		if !p.digits() {
			return nil, p.fail("invalid number")
		}
	}
	// ParseFloat rounds to the nearest double, as ECMAScript does. A number too large for a double comes back as
	// an infinity with ErrRange, and a number too small as zero: ECMAScript gives the same values, so they are kept
	value, err := strconv.ParseFloat(p.text[start:p.at], 64)
	if err != nil {
		if numErr, ok := err.(*strconv.NumError); !ok || numErr.Err != strconv.ErrRange {
			return nil, p.fail("invalid number")
		}
	}
	return value, nil
}

// hex4 reads the four hex digits of a \u escape at p.at.
func (p *jsonParser) hex4() (rune, bool) {
	if p.at+4 > len(p.text) {
		return 0, false
	}
	var value rune
	for i := 0; i < 4; i++ {
		c := p.text[p.at+i]
		switch {
		case c >= '0' && c <= '9':
			value = value*16 + rune(c-'0')
		case c >= 'a' && c <= 'f':
			value = value*16 + rune(c-'a'+10)
		case c >= 'A' && c <= 'F':
			value = value*16 + rune(c-'A'+10)
		default:
			return 0, false
		}
	}
	p.at += 4
	return value, true
}

func (p *jsonParser) string() (string, error) {
	p.at++
	var out strings.Builder
	for {
		if p.at >= len(p.text) {
			return "", p.fail("unexpected end")
		}
		r, size := utf8.DecodeRuneInString(p.text[p.at:])
		switch {
		case r == '"':
			p.at++
			return out.String(), nil
		case r < 0x20:
			return "", p.fail("control character in a string")
		case r != '\\':
			out.WriteString(p.text[p.at : p.at+size])
			p.at += size
			continue
		}
		if p.at+1 >= len(p.text) {
			return "", p.fail("unexpected end")
		}
		escape := p.text[p.at+1]
		p.at += 2
		switch escape {
		case '"', '\\', '/':
			out.WriteByte(escape)
		case 'b':
			out.WriteByte('\b')
		case 'f':
			out.WriteByte('\f')
		case 'n':
			out.WriteByte('\n')
		case 'r':
			out.WriteByte('\r')
		case 't':
			out.WriteByte('\t')
		case 'u':
			unit, ok := p.hex4()
			if !ok {
				return "", p.fail("invalid escape")
			}
			char, err := p.surrogatePair(unit)
			if err != nil {
				return "", err
			}
			out.WriteRune(char)
		default:
			return "", p.fail("invalid escape")
		}
	}
}

// surrogatePair finishes a \u escape: a character of its own, or the first half of a pair whose second half must
// follow at once as another \u escape. Half of a pair on its own has no UTF-8 form and is refused.
func (p *jsonParser) surrogatePair(unit rune) (rune, error) {
	if unit < 0xd800 || unit > 0xdfff {
		return unit, nil
	}
	if unit >= 0xdc00 {
		return 0, p.fail("lone surrogate escape")
	}
	if !strings.HasPrefix(p.text[p.at:], `\u`) {
		return 0, p.fail("lone surrogate escape")
	}
	p.at += 2
	low, ok := p.hex4()
	if !ok {
		return 0, p.fail("invalid escape")
	}
	if low < 0xdc00 || low > 0xdfff {
		return 0, p.fail("lone surrogate escape")
	}
	return 0x10000 + (unit-0xd800)<<10 + (low - 0xdc00), nil
}

func (p *jsonParser) array(depth int) (any, error) {
	if depth > MaxJSONDepth {
		return nil, p.fail("nested too deep")
	}
	p.at++
	out := []any{}
	p.skipSpace()
	if p.at < len(p.text) && p.text[p.at] == ']' {
		p.at++
		return out, nil
	}
	for {
		item, err := p.value(depth + 1)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
		p.skipSpace()
		if p.at >= len(p.text) {
			return nil, p.fail("unexpected end")
		}
		switch p.text[p.at] {
		case ',':
			p.at++
		case ']':
			p.at++
			return out, nil
		default:
			return nil, p.fail("unexpected character")
		}
	}
}

func (p *jsonParser) object(depth int) (any, error) {
	if depth > MaxJSONDepth {
		return nil, p.fail("nested too deep")
	}
	p.at++
	out := map[string]any{}
	p.skipSpace()
	if p.at < len(p.text) && p.text[p.at] == '}' {
		p.at++
		return out, nil
	}
	for {
		p.skipSpace()
		if p.at >= len(p.text) {
			return nil, p.fail("unexpected end")
		}
		if p.text[p.at] != '"' {
			return nil, p.fail("unexpected character")
		}
		key, err := p.string()
		if err != nil {
			return nil, err
		}
		p.skipSpace()
		if p.at >= len(p.text) || p.text[p.at] != ':' {
			return nil, p.fail("expected a colon")
		}
		p.at++
		value, err := p.value(depth + 1)
		if err != nil {
			return nil, err
		}
		// Of two equal keys the last one counts
		out[key] = value
		p.skipSpace()
		if p.at >= len(p.text) {
			return nil, p.fail("unexpected end")
		}
		switch p.text[p.at] {
		case ',':
			p.at++
		case '}':
			p.at++
			return out, nil
		default:
			return nil, p.fail("unexpected character")
		}
	}
}

// ParseJSON reads JSON by value (see the top of this file). The bytes must be valid UTF-8 without a byte order
// mark; whitespace around the value is allowed, anything else after it is not. The error is a *JSONError.
//
//	value, err := ParseJSON([]byte(`{"protocol": 1.0, "a": 1, "a": 2}`))
//	// value == map[string]any{"protocol": 1.0, "a": 2.0}: the last "a" counts
func ParseJSON(data []byte) (any, error) {
	if !utf8.Valid(data) {
		return nil, &JSONError{Reason: "not valid UTF-8", Offset: -1}
	}
	parser := jsonParser{text: string(data)}
	value, err := parser.value(1)
	if err != nil {
		return nil, err
	}
	parser.skipSpace()
	if parser.at != len(parser.text) {
		return nil, parser.fail("text after the value")
	}
	return value, nil
}

// IsJSONWholeNumber reports whether a value read by ParseJSON is a whole number (ECMAScript's Number.isInteger):
// 1, 1.0 and 1e300 are; 1.5, an infinity and anything that isn't a number are not.
//
//	IsJSONWholeNumber(value["protocol"])
func IsJSONWholeNumber(value any) bool {
	number, ok := value.(float64)
	return ok && !math.IsInf(number, 0) && !math.IsNaN(number) && number == math.Trunc(number)
}

// JSONInteger reads a whole number from low to high out of a value read by ParseJSON. The second result is false
// for anything else: a fraction, a number out of range, a text such as "1", true. low and high must lie within
// ±(2^53 - 1), where every whole number is exact as a float64 (every range in the specification does).
//
//	created, ok := JSONInteger(request["created_at"], 0, MaxTime)
func JSONInteger(value any, low, high int64) (int64, bool) {
	if !IsJSONWholeNumber(value) {
		return 0, false
	}
	number := value.(float64)
	if number < float64(low) || number > float64(high) {
		return 0, false
	}
	return int64(number), true
}
