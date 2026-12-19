package sendmsg

// Reading JSON that Clikgate sends without losing what matters here: numbers keep how they were written (7 is a whole
// number and 1.5 isn't), and a text that holds half of a surrogate pair is seen. encoding/json turns such a half into
// U+FFFD without a word, so the JSON itself is looked at.

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"unicode/utf8"
)

// maxDepth is how deeply arrays and objects may nest.
const maxDepth = 65

// IsUnicode reports whether every text of a JSON value is valid Unicode (UTF-8, and no escape for half of a surrogate
// pair), and the value isn't nested deeper than a request can be. The value is known to be JSON.
//
//	IsUnicode([]byte(`"\ud83d\ude00"`)) // true
//	IsUnicode([]byte(`"\ud83d"`))       // false
func IsUnicode(data []byte) bool {
	if !utf8.Valid(data) {
		return false
	}
	depth, inText := 0, false
	for i := 0; i < len(data); i++ {
		switch c := data[i]; {
		case c == '"':
			inText = !inText
		case !inText && (c == '{' || c == '['):
			if depth++; depth > maxDepth {
				return false
			}
		case !inText && (c == '}' || c == ']'):
			depth--
		case inText && c == '\\':
			i++
			if i >= len(data) || data[i] != 'u' {
				continue
			}
			unit, ok := hexUnit(data, i+1)
			if !ok {
				return false
			}
			i += 4
			if unit < 0xd800 || unit > 0xdfff {
				continue
			}
			if unit >= 0xdc00 || i+2 >= len(data) || data[i+1] != '\\' || data[i+2] != 'u' {
				return false
			}
			low, ok := hexUnit(data, i+3)
			if !ok || low < 0xdc00 || low > 0xdfff {
				return false
			}
			i += 6
		}
	}
	return true
}

// hexUnit reads the four hex digits of an escape.
func hexUnit(data []byte, at int) (int, bool) {
	if at+4 > len(data) {
		return 0, false
	}
	unit := 0
	for _, c := range data[at : at+4] {
		switch {
		case c >= '0' && c <= '9':
			unit = unit<<4 | int(c-'0')
		case c|0x20 >= 'a' && c|0x20 <= 'f':
			unit = unit<<4 | int(c|0x20-'a'+10)
		default:
			return 0, false
		}
	}
	return unit, true
}

// decode reads one JSON value, its numbers as they are written.
func decode(data []byte) (any, error) {
	reader := json.NewDecoder(bytes.NewReader(data))
	reader.UseNumber()
	var value any
	if err := reader.Decode(&value); err != nil {
		return nil, err
	}
	if _, err := reader.Token(); !errors.Is(err, io.EOF) {
		return nil, errors.New("sendmsg: more than one JSON value")
	}
	return value, nil
}

// Object reads a JSON object into its fields, each still JSON. nil when the data isn't an object.
//
//	fields := Object([]byte(`{"type":"a"}`)) // fields["type"] is `"a"`
func Object(data []byte) map[string]json.RawMessage {
	var fields map[string]json.RawMessage
	if json.Unmarshal(data, &fields) != nil {
		return nil
	}
	return fields
}

// Text reads a JSON text; false when the data is anything else.
//
//	text, ok := Text([]byte(`"a"`)) // "a", true
func Text(data json.RawMessage) (string, bool) {
	if len(data) == 0 || data[0] != '"' {
		return "", false
	}
	var text string
	return text, json.Unmarshal(data, &text) == nil
}

// Leased is one request of a lease answer, still JSON (nil when the entry has none).
type Leased struct {
	LeaseID string
	Request json.RawMessage
}

// ReadLease reads the answer to a lease call. false when nobody can read it: the poll then counts as failed. Entries
// without a text lease_id are passed over, and there are never more requests than were asked for.
//
//	leased, ok := ReadLease([]byte(`{"requests":[]}`), 5)
func ReadLease(data []byte, most int) ([]Leased, bool) {
	answer := Object(data)
	if answer == nil || !IsUnicode(data) {
		return nil, false
	}
	var entries []json.RawMessage
	if json.Unmarshal(answer["requests"], &entries) != nil {
		return nil, true // no list is an empty one
	}
	var out []Leased
	for _, entry := range entries {
		if len(out) == most {
			break
		}
		fields := Object(entry)
		if id, ok := Text(fields["lease_id"]); ok {
			out = append(out, Leased{LeaseID: id, Request: fields["request"]})
		}
	}
	return out, true
}
