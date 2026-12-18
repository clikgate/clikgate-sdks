package sigcore

// Port of signing/src/canonical.ts: canonical JSON, the one byte form of every signed document (SPEC 1).
//
// A signed document is signed and delivered as bytes. Whoever makes it writes it with Canonicalize; the signer
// reads it with ParseCanonical, which accepts exactly the text Canonicalize can produce and nothing else, so the
// text a person's rules checked is, byte for byte, the text that gets signed and that the phone later reads. The
// form is a strict profile of RFC 8785 (JCS): every canonical document is also valid JCS output.
//
// How values look in Go (what ParseCanonical returns, and what Canonicalize takes):
//
//	JSON null            nil
//	true, false          bool
//	a string             string
//	an integer           int64 (Canonicalize also takes the other integer types)
//	a decimal like 1.5   Decimal, the number's own text (Canonicalize also takes float64)
//	an array             []any (Canonicalize also takes []string)
//	an object            map[string]any (CanonicalObject is the same type)
//
// Numbers are never carried as floats when they are read: a decimal keeps its text, so writing it again gives the
// same bytes (SPEC 1.4: "carry such numbers as integers or as the decimal text").

import (
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// MaxCanonicalBytes is the largest canonical document, in UTF-8 bytes.
const MaxCanonicalBytes = 1_048_576

// MaxCanonicalDepth is the deepest nesting of arrays and objects (the top-level value is level 1).
const MaxCanonicalDepth = 32

// MaxCanonicalInteger is the largest integer (and the smallest, negated) a canonical document can hold: 2^53 - 1.
const MaxCanonicalInteger = 9_007_199_254_740_991

// CanonicalObject is a JSON object as canonical JSON holds it. It is the same type as map[string]any, so a map
// literal can be used wherever one is asked for.
type CanonicalObject = map[string]any

// Decimal is a number with a fraction, carried as its canonical text (for example "1.5" or "0.000001"), never as
// a float, so no precision is lost and it is written back exactly as it was read.
//
//	Canonicalize(map[string]any{"price": Decimal("19.99")}) // `{"price":19.99}`
type Decimal string

// CanonicalErrorCode says why a value has no canonical form, or why a text isn't canonical JSON (SPEC 1).
type CanonicalErrorCode string

// The codes of CanonicalError, as SPEC 1 names them.
const (
	CanonicalTooLarge            CanonicalErrorCode = "too_large"
	CanonicalInvalidUnicode      CanonicalErrorCode = "invalid_unicode"
	CanonicalTooDeep             CanonicalErrorCode = "too_deep"
	CanonicalUnexpectedCharacter CanonicalErrorCode = "unexpected_character"
	CanonicalUnexpectedEnd       CanonicalErrorCode = "unexpected_end"
	CanonicalInvalidNumber       CanonicalErrorCode = "invalid_number"
	CanonicalInvalidString       CanonicalErrorCode = "invalid_string"
	CanonicalInvalidKey          CanonicalErrorCode = "invalid_key"
	CanonicalDuplicateKey        CanonicalErrorCode = "duplicate_key"
	CanonicalUnsortedKeys        CanonicalErrorCode = "unsorted_keys"
	CanonicalUnsupportedValue    CanonicalErrorCode = "unsupported_value"
)

// CanonicalError is returned when a value has no canonical form or a text isn't canonical JSON. The message holds
// the code and the position only, never any of the text.
//
//	_, err := ParseCanonicalString(`{"a": 1}`)
//	var cerr *CanonicalError
//	if errors.As(err, &cerr) { fmt.Println(cerr.Code) } // unexpected_character
type CanonicalError struct {
	// Code is one of the Canonical… codes.
	Code CanonicalErrorCode
	// Offset is where in the text the problem is, counted in UTF-16 code units from the start as the reference
	// counts it, or -1 when the error isn't about a position.
	Offset int
}

// Error gives "not canonical JSON: <code>", with " at <offset>" when there is a position.
//
//	err.Error() // "not canonical JSON: unexpected_character at 5"
func (e *CanonicalError) Error() string {
	if e.Offset >= 0 {
		return fmt.Sprintf("not canonical JSON: %s at %d", e.Code, e.Offset)
	}
	return fmt.Sprintf("not canonical JSON: %s", e.Code)
}

func canonicalError(code CanonicalErrorCode) *CanonicalError {
	return &CanonicalError{Code: code, Offset: -1}
}

// canonicalNumberShape is -?(0|[1-9][0-9]*) with an optional fraction that doesn't end in 0; no exponent, no
// leading zeros, no plus sign. It is ASCII only, as the reference's is.
var canonicalNumberShape = regexp.MustCompile(`^-?(0|[1-9][0-9]*)(\.[0-9]*[1-9])?$`)

// IsCanonicalNumber reports whether a literal is a canonical number: an integer from -(2^53 - 1) to 2^53 - 1, or a
// decimal with at most 15 significant digits whose size is at least 0.000001. "-0" and "-0.0" aren't numbers here.
//
//	IsCanonicalNumber("1.5")  // true
//	IsCanonicalNumber("1.50") // false: a trailing zero
//	IsCanonicalNumber("1e2")  // false: no exponents
func IsCanonicalNumber(literal string) bool {
	if !canonicalNumberShape.MatchString(literal) {
		return false
	}
	negative := strings.HasPrefix(literal, "-")
	unsigned := strings.TrimPrefix(literal, "-")
	point := strings.IndexByte(unsigned, '.')
	if point < 0 {
		if unsigned == "0" {
			return !negative
		}
		if len(unsigned) > 16 {
			return false
		}
		// Of equal length, digit strings compare like the numbers they stand for
		return len(unsigned) < 16 || unsigned <= strconv.FormatInt(MaxCanonicalInteger, 10)
	}
	whole := unsigned[:point]
	fraction := unsigned[point+1:]
	if whole == "0" {
		zeros := len(fraction) - len(strings.TrimLeft(fraction, "0"))
		// 0.000001 is the smallest size: at most five zeros straight after the point
		if zeros > 5 {
			return false
		}
		return len(fraction)-zeros <= 15
	}
	return len(whole)+len(fraction) <= 15
}

// jsNumberText writes a float the way ECMAScript's String(number) does, for the numbers where the two can agree on
// a canonical number: from 0.000001 up to (not including) 10^21, written in full without an exponent with the
// fewest digits that read back as the same float. Outside that range ECMAScript writes an exponent, and no text
// with an exponent is canonical; the text written here is then never canonical either (too many digits or too
// many zeros), so the answer of IsCanonicalNumber is the same.
func jsNumberText(value float64) string {
	return strconv.FormatFloat(value, 'f', -1, 64)
}

// CanonicalNumber gives the canonical text of a float, or false when it has none (NaN, the infinities, -0, a
// number too large or too precise).
//
//	CanonicalNumber(0.5)       // "0.5", true
//	CanonicalNumber(0.1 + 0.2) // "", false: 0.30000000000000004 has 17 significant digits
func CanonicalNumber(value float64) (string, bool) {
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return "", false
	}
	// -0 equals 0, so its sign is checked by itself
	if value == 0 && 1/value < 0 {
		return "", false
	}
	literal := jsNumberText(value)
	if !IsCanonicalNumber(literal) {
		return "", false
	}
	return literal, true
}

// compareUTF16 orders two texts by their UTF-16 code units, the order the reference sorts keys in. For keys with
// no character above U+D7FF (the only keys canonical JSON allows) this is also code point order and byte order.
func compareUTF16(a, b string) int {
	if a == b {
		return 0
	}
	ua := utf16.Encode([]rune(a))
	ub := utf16.Encode([]rune(b))
	for i := 0; i < len(ua) && i < len(ub); i++ {
		if ua[i] != ub[i] {
			if ua[i] < ub[i] {
				return -1
			}
			return 1
		}
	}
	switch {
	case len(ua) < len(ub):
		return -1
	case len(ua) > len(ub):
		return 1
	}
	// Different bytes but the same code units: only possible for text that isn't valid UTF-8
	return strings.Compare(a, b)
}

// KeysOf gives the keys of an object in canonical order: the order they stand in the text. Anything that walks a
// document walks it in this order, never in Go's map order (which is random).
//
//	for _, key := range KeysOf(object) { value := object[key]; … }
func KeysOf(object map[string]any) []string {
	keys := make([]string, 0, len(object))
	for key := range object {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool { return compareUTF16(keys[i], keys[j]) < 0 })
	return keys
}

// CanonicalEntry is one key of an object with its value.
type CanonicalEntry struct {
	Key   string
	Value any
}

// EntriesOf gives the entries of an object in canonical order (see KeysOf).
//
//	for _, entry := range EntriesOf(object) { fmt.Println(entry.Key) }
func EntriesOf(object map[string]any) []CanonicalEntry {
	keys := KeysOf(object)
	out := make([]CanonicalEntry, len(keys))
	for i, key := range keys {
		out[i] = CanonicalEntry{Key: key, Value: object[key]}
	}
	return out
}

// IsCanonicalObject reports whether a value read by ParseCanonical is an object (not an array, not null).
//
//	if IsCanonicalObject(value) { object := value.(map[string]any); … }
func IsCanonicalObject(value any) bool {
	_, ok := value.(map[string]any)
	return ok
}

// writeCanonicalString writes a text in quotes with the five escapes of SPEC 1.3. A key may hold no character
// above U+D7FF.
func writeCanonicalString(out *strings.Builder, text string, key bool) error {
	out.WriteByte('"')
	for _, r := range text {
		if key && r > 0xd7ff {
			return canonicalError(CanonicalInvalidKey)
		}
		switch {
		case r == '"':
			out.WriteString(`\"`)
		case r == '\\':
			out.WriteString(`\\`)
		case r == '\n':
			out.WriteString(`\n`)
		case r == '\r':
			out.WriteString(`\r`)
		case r == '\t':
			out.WriteString(`\t`)
		case r < 0x20:
			return canonicalError(CanonicalInvalidString)
		default:
			out.WriteRune(r)
		}
	}
	out.WriteByte('"')
	return nil
}

// writeCanonicalInteger writes a whole number, which must be within ±(2^53 - 1).
func writeCanonicalInteger(out *strings.Builder, value int64) error {
	if value > MaxCanonicalInteger || value < -MaxCanonicalInteger {
		return canonicalError(CanonicalInvalidNumber)
	}
	out.WriteString(strconv.FormatInt(value, 10))
	return nil
}

// writeCanonical writes one value. depth is how many arrays and objects are around it.
func writeCanonical(out *strings.Builder, value any, depth int) error {
	switch v := value.(type) {
	case nil:
		out.WriteString("null")
		return nil
	case bool:
		if v {
			out.WriteString("true")
		} else {
			out.WriteString("false")
		}
		return nil
	case string:
		if !IsWellFormed(v) {
			return canonicalError(CanonicalInvalidUnicode)
		}
		return writeCanonicalString(out, v, false)
	case Decimal:
		if !IsCanonicalNumber(string(v)) {
			return canonicalError(CanonicalInvalidNumber)
		}
		out.WriteString(string(v))
		return nil
	case float64:
		literal, ok := CanonicalNumber(v)
		if !ok {
			return canonicalError(CanonicalInvalidNumber)
		}
		out.WriteString(literal)
		return nil
	case float32:
		literal, ok := CanonicalNumber(float64(v))
		if !ok {
			return canonicalError(CanonicalInvalidNumber)
		}
		out.WriteString(literal)
		return nil
	case int:
		return writeCanonicalInteger(out, int64(v))
	case int8:
		return writeCanonicalInteger(out, int64(v))
	case int16:
		return writeCanonicalInteger(out, int64(v))
	case int32:
		return writeCanonicalInteger(out, int64(v))
	case int64:
		return writeCanonicalInteger(out, v)
	case uint:
		return writeCanonicalUnsigned(out, uint64(v))
	case uint8:
		return writeCanonicalUnsigned(out, uint64(v))
	case uint16:
		return writeCanonicalUnsigned(out, uint64(v))
	case uint32:
		return writeCanonicalUnsigned(out, uint64(v))
	case uint64:
		return writeCanonicalUnsigned(out, v)
	case []any:
		return writeCanonicalArray(out, len(v), func(i int) any { return v[i] }, depth)
	case []string:
		return writeCanonicalArray(out, len(v), func(i int) any { return v[i] }, depth)
	case map[string]any:
		return writeCanonicalObject(out, v, depth)
	default:
		// Anything else (a struct, a pointer, a function) has no canonical form
		return canonicalError(CanonicalUnsupportedValue)
	}
}

func writeCanonicalUnsigned(out *strings.Builder, value uint64) error {
	if value > MaxCanonicalInteger {
		return canonicalError(CanonicalInvalidNumber)
	}
	return writeCanonicalInteger(out, int64(value))
}

func writeCanonicalArray(out *strings.Builder, length int, item func(int) any, depth int) error {
	if depth >= MaxCanonicalDepth {
		return canonicalError(CanonicalTooDeep)
	}
	out.WriteByte('[')
	for i := 0; i < length; i++ {
		if i > 0 {
			out.WriteByte(',')
		}
		if err := writeCanonical(out, item(i), depth+1); err != nil {
			return err
		}
	}
	out.WriteByte(']')
	return nil
}

func writeCanonicalObject(out *strings.Builder, object map[string]any, depth int) error {
	if depth >= MaxCanonicalDepth {
		return canonicalError(CanonicalTooDeep)
	}
	out.WriteByte('{')
	// Keys hold no character above U+D7FF, so code unit order, code point order and UTF-8 byte order agree
	for i, key := range KeysOf(object) {
		if !IsWellFormed(key) {
			return canonicalError(CanonicalInvalidUnicode)
		}
		if i > 0 {
			out.WriteByte(',')
		}
		if err := writeCanonicalString(out, key, true); err != nil {
			return err
		}
		out.WriteByte(':')
		if err := writeCanonical(out, object[key], depth+1); err != nil {
			return err
		}
	}
	out.WriteByte('}')
	return nil
}

// Canonicalize gives the canonical text of a JSON value (see the top of this file for the Go types it takes). It
// returns a *CanonicalError for anything that has no canonical form: a number outside the profile, a control
// character other than tab, line feed and carriage return, a key with a character above U+D7FF, text that isn't
// valid UTF-8, a Go type that isn't JSON, nesting deeper than 32, or more than 1,048,576 bytes.
//
//	text, err := Canonicalize(map[string]any{"b": 1, "a": []any{true, nil}})
//	// text == `{"a":[true,null],"b":1}`
func Canonicalize(value any) (string, error) {
	var out strings.Builder
	if err := writeCanonical(&out, value, 0); err != nil {
		return "", err
	}
	if out.Len() > MaxCanonicalBytes {
		return "", canonicalError(CanonicalTooLarge)
	}
	return out.String(), nil
}

// CanonicalBytes is Canonicalize as UTF-8 bytes: what is hashed and signed.
//
//	document, err := CanonicalBytes(map[string]any{"v": 1})
func CanonicalBytes(value any) ([]byte, error) {
	text, err := Canonicalize(value)
	if err != nil {
		return nil, err
	}
	return []byte(text), nil
}

// canonicalParser reads one canonical text. text is valid UTF-8; at is a byte position in it.
type canonicalParser struct {
	text string
	at   int
}

// fail makes the error for a byte position, with the position counted in UTF-16 code units as the reference does.
func (p *canonicalParser) fail(code CanonicalErrorCode, at int) error {
	units := 0
	for _, r := range p.text[:at] {
		if r >= 0x10000 {
			units += 2
		} else {
			units++
		}
	}
	return &CanonicalError{Code: code, Offset: units}
}

func (p *canonicalParser) parse() (any, error) {
	value, err := p.value(1)
	if err != nil {
		return nil, err
	}
	if p.at != len(p.text) {
		return nil, p.fail(CanonicalUnexpectedCharacter, p.at)
	}
	return value, nil
}

func (p *canonicalParser) value(depth int) (any, error) {
	if p.at >= len(p.text) {
		return nil, p.fail(CanonicalUnexpectedEnd, p.at)
	}
	c := p.text[p.at]
	switch {
	case c == '{':
		return p.object(depth)
	case c == '[':
		return p.array(depth)
	case c == '"':
		return p.string(false)
	case c == 't':
		return p.literal("true", true)
	case c == 'f':
		return p.literal("false", false)
	case c == 'n':
		return p.literal("null", nil)
	case c == '-' || (c >= '0' && c <= '9'):
		return p.number()
	}
	return nil, p.fail(CanonicalUnexpectedCharacter, p.at)
}

func (p *canonicalParser) literal(word string, value any) (any, error) {
	for i := 0; i < len(word); i++ {
		if p.at+i >= len(p.text) {
			return nil, p.fail(CanonicalUnexpectedEnd, p.at+i)
		}
		if p.text[p.at+i] != word[i] {
			return nil, p.fail(CanonicalUnexpectedCharacter, p.at+i)
		}
	}
	p.at += len(word)
	return value, nil
}

func (p *canonicalParser) number() (any, error) {
	start := p.at
	for p.at < len(p.text) {
		c := p.text[p.at]
		// Everything a JSON number could contain is taken, so "1e5", "1.50" and "+1" fail as numbers, not as
		// stray text
		if (c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E' {
			p.at++
		} else {
			break
		}
	}
	literal := p.text[start:p.at]
	if !IsCanonicalNumber(literal) {
		return nil, p.fail(CanonicalInvalidNumber, start)
	}
	if !strings.Contains(literal, ".") {
		value, err := strconv.ParseInt(literal, 10, 64)
		if err != nil {
			return nil, p.fail(CanonicalInvalidNumber, start)
		}
		return value, nil
	}
	// The text is canonical only if it is also what this number is written as. For a decimal of at most 15
	// significant digits that always holds; the check is kept as the reference has it
	float, err := strconv.ParseFloat(literal, 64)
	if err != nil || jsNumberText(float) != literal {
		return nil, p.fail(CanonicalInvalidNumber, start)
	}
	return Decimal(literal), nil
}

func (p *canonicalParser) string(key bool) (string, error) {
	start := p.at
	p.at++
	var out strings.Builder
	from := p.at
	for {
		if p.at >= len(p.text) {
			return "", p.fail(CanonicalUnexpectedEnd, p.at)
		}
		r, size := utf8.DecodeRuneInString(p.text[p.at:])
		if r == '"' {
			break
		}
		if key && r > 0xd7ff {
			return "", p.fail(CanonicalInvalidKey, start)
		}
		if r < 0x20 {
			return "", p.fail(CanonicalInvalidString, p.at)
		}
		if r != '\\' {
			p.at += size
			continue
		}
		out.WriteString(p.text[from:p.at])
		if p.at+1 >= len(p.text) {
			return "", p.fail(CanonicalUnexpectedEnd, p.at+1)
		}
		// The only escapes: the two characters that must be escaped and the three control characters allowed
		switch p.text[p.at+1] {
		case '"':
			out.WriteByte('"')
		case '\\':
			out.WriteByte('\\')
		case 'n':
			out.WriteByte('\n')
		case 'r':
			out.WriteByte('\r')
		case 't':
			out.WriteByte('\t')
		default:
			return "", p.fail(CanonicalInvalidString, p.at)
		}
		p.at += 2
		from = p.at
	}
	out.WriteString(p.text[from:p.at])
	p.at++
	return out.String(), nil
}

// endOfList is the error for a list (array or object) that goes on with something other than a comma or its end.
func (p *canonicalParser) endOfList() error {
	if p.at >= len(p.text) {
		return p.fail(CanonicalUnexpectedEnd, p.at)
	}
	return p.fail(CanonicalUnexpectedCharacter, p.at)
}

func (p *canonicalParser) array(depth int) (any, error) {
	if depth > MaxCanonicalDepth {
		return nil, p.fail(CanonicalTooDeep, p.at)
	}
	p.at++
	out := []any{}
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
		if p.at < len(p.text) && p.text[p.at] == ',' {
			p.at++
		} else if p.at < len(p.text) && p.text[p.at] == ']' {
			p.at++
			return out, nil
		} else {
			return nil, p.endOfList()
		}
	}
}

func (p *canonicalParser) object(depth int) (any, error) {
	if depth > MaxCanonicalDepth {
		return nil, p.fail(CanonicalTooDeep, p.at)
	}
	p.at++
	out := map[string]any{}
	if p.at < len(p.text) && p.text[p.at] == '}' {
		p.at++
		return out, nil
	}
	previous := ""
	first := true
	for {
		keyAt := p.at
		if p.at >= len(p.text) {
			return nil, p.fail(CanonicalUnexpectedEnd, p.at)
		}
		if p.text[p.at] != '"' {
			return nil, p.fail(CanonicalUnexpectedCharacter, p.at)
		}
		key, err := p.string(true)
		if err != nil {
			return nil, err
		}
		// A key is compared with the key before it only (SPEC 1)
		if !first {
			if key == previous {
				return nil, p.fail(CanonicalDuplicateKey, keyAt)
			}
			if compareUTF16(key, previous) < 0 {
				return nil, p.fail(CanonicalUnsortedKeys, keyAt)
			}
		}
		previous = key
		first = false
		if p.at >= len(p.text) {
			return nil, p.fail(CanonicalUnexpectedEnd, p.at)
		}
		if p.text[p.at] != ':' {
			return nil, p.fail(CanonicalUnexpectedCharacter, p.at)
		}
		p.at++
		value, err := p.value(depth + 1)
		if err != nil {
			return nil, err
		}
		out[key] = value
		if p.at < len(p.text) && p.text[p.at] == ',' {
			p.at++
		} else if p.at < len(p.text) && p.text[p.at] == '}' {
			p.at++
			return out, nil
		} else {
			return nil, p.endOfList()
		}
	}
}

// ParseCanonical reads canonical JSON from bytes, strictly: the value is returned only when the bytes are exactly
// what Canonicalize writes for it. Any other spelling of the same data (whitespace, another key order, a repeated
// key, \u escapes, 1.0, 1e2) returns a *CanonicalError with the first problem from the left (SPEC 1). The size is
// checked first, then that the bytes are valid UTF-8; a byte order mark is not accepted.
//
//	value, err := ParseCanonical([]byte(`{"a":1}`)) // map[string]any{"a": int64(1)}
func ParseCanonical(input []byte) (any, error) {
	if len(input) > MaxCanonicalBytes {
		return nil, canonicalError(CanonicalTooLarge)
	}
	if !utf8.Valid(input) {
		return nil, canonicalError(CanonicalInvalidUnicode)
	}
	parser := canonicalParser{text: string(input)}
	return parser.parse()
}

// ParseCanonicalString is ParseCanonical for a text.
//
//	value, err := ParseCanonicalString(`[1,"a"]`) // []any{int64(1), "a"}
func ParseCanonicalString(text string) (any, error) {
	if len(text) > MaxCanonicalBytes {
		return nil, canonicalError(CanonicalTooLarge)
	}
	if !utf8.ValidString(text) {
		return nil, canonicalError(CanonicalInvalidUnicode)
	}
	parser := canonicalParser{text: text}
	return parser.parse()
}
