package vault

// Port of signing/src/vault/shared.ts (json, base64, fromBase64, cached) and of what the reference's HTTP client
// (signing/src/api.ts, nodeFetch) does for every call: one deadline for the whole call, and a limit on how much of
// an answer is read. VaultError and vaultKey are in sigcore (sigcore.VaultError, sigcore.NewVaultSigningKey).
//
// Also the small pieces of ECMAScript the adapters lean on and Go doesn't have: encodeURIComponent, the form
// encoding of URLSearchParams, String.prototype.trim and Number(text).

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// How long a call may take, whole, and how much of an answer is read: the reference's values.
const (
	// callTimeout is for the vaults and the sign-in services (the reference client's default).
	callTimeout = 10 * time.Second
	// metadataTimeout is for the metadata servers of Google and Azure and the AWS container address.
	metadataTimeout = 5 * time.Second
	// instanceTimeout is for the AWS instance metadata service.
	instanceTimeout = 3 * time.Second
	// maxAnswerBytes is the most of an answer that is read (the reference client's default, 1 MiB).
	maxAnswerBytes = 1_048_576
)

// vaultError makes the one error type of this package. The message says what went wrong, never a credential,
// a token, a key or an answer's body.
func vaultError(message string) error {
	return &sigcore.VaultError{Message: message}
}

// outgoing is one HTTP call: what is sent, how long it may take, and who is called (for messages: "AWS KMS").
type outgoing struct {
	method  string
	url     string
	headers map[string]string
	body    string
	timeout time.Duration
	who     string
}

// answer is what came back: the status and the body (at most maxAnswerBytes).
type answer struct {
	status int
	body   []byte
}

// send makes one call. The deadline covers the whole call (sending, waiting, and reading the answer), so a server
// that sends a byte now and then can't hold it open. Header names are sent as written.
func (s *seams) send(ctx context.Context, out outgoing) (answer, error) {
	callCtx, cancel := context.WithTimeout(ctx, out.timeout)
	defer cancel()
	var body io.Reader
	if out.body != "" {
		body = strings.NewReader(out.body)
	}
	request, err := http.NewRequestWithContext(callCtx, out.method, out.url, body)
	if err != nil {
		// The address isn't repeated: it can hold a project or vault name
		return answer{}, vaultError("the address of " + out.who + " can't be used")
	}
	for name, value := range out.headers {
		request.Header[name] = []string{value}
	}
	response, err := s.http.Do(request)
	if err != nil {
		return answer{}, unreachable(ctx, callCtx, out.who)
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, maxAnswerBytes+1))
	if err != nil {
		return answer{}, unreachable(ctx, callCtx, out.who)
	}
	if len(data) > maxAnswerBytes {
		return answer{}, vaultError(out.who + " answered with too much")
	}
	return answer{status: response.StatusCode, body: data}, nil
}

// unreachable says why a call failed without an answer. Go's own error is not passed on: it holds the address.
func unreachable(ctx, callCtx context.Context, who string) error {
	switch {
	case ctx.Err() != nil:
		return vaultError("the call to " + who + " was stopped")
	case errors.Is(callCtx.Err(), context.DeadlineExceeded):
		return vaultError(who + " didn't answer in time")
	}
	return vaultError(who + " couldn't be reached")
}

// readAnswer is the reference's json(): a 2xx answer that is a JSON object, or a VaultError. For any other status
// the vault's own short reason (PERMISSION_DENIED, NotFoundException) is kept, at most 80 characters; the rest of
// the body is never passed on.
func readAnswer(got answer, who string) (map[string]any, error) {
	if got.status < 200 || got.status >= 300 {
		return nil, vaultError(who + " answered " + strconv.Itoa(got.status) + errorReason(got.body))
	}
	value, err := sigcore.ParseJSON(got.body)
	if err != nil {
		return nil, vaultError(who + " didn't answer JSON")
	}
	switch object := value.(type) {
	case map[string]any:
		return object, nil
	case []any:
		// The reference takes an array as an object too (typeof [] is "object"); it has none of the fields asked
		// for, so it ends as the same "returned no …" problem
		return map[string]any{}, nil
	}
	return nil, vaultError(who + " didn't answer JSON")
}

// errorReason finds error.status, then error.code, then __type in an error answer: " (REASON)", or "".
func errorReason(body []byte) string {
	value, err := sigcore.ParseJSON(body)
	if err != nil {
		return ""
	}
	object, _ := value.(map[string]any)
	inner, _ := object["error"].(map[string]any)
	var found any
	for _, candidate := range []any{inner["status"], inner["code"], object["__type"]} {
		if candidate != nil {
			found = candidate
			break
		}
	}
	text, ok := found.(string)
	if !ok || text == "" {
		return ""
	}
	return " (" + sigcore.FirstCodePoints(text, 80) + ")"
}

// stringField gives a field that must be a text, and false when it is missing or anything else.
func stringField(object map[string]any, name string) (string, bool) {
	text, ok := object[name].(string)
	return text, ok
}

// objectField gives a field that is an object, or an empty one (the reference's `?? {}`).
func objectField(object map[string]any, name string) map[string]any {
	inner, ok := object[name].(map[string]any)
	if !ok {
		return map[string]any{}
	}
	return inner
}

// base64Std writes bytes in standard base64 with padding (Buffer's "base64").
func base64Std(data []byte) string {
	return base64.StdEncoding.EncodeToString(data)
}

// base64URL writes bytes in base64url without padding (Buffer's "base64url").
func base64URL(data []byte) string {
	return base64.RawURLEncoding.EncodeToString(data)
}

// fromBase64 reads base64 or base64url as Node's Buffer.from does: both alphabets, padding optional, characters
// outside the alphabet skipped, and the end at the first "=". Anything that isn't a text reads as no bytes; so
// does a vault's answer that is not base64 at all, which then fails as a signature that can't be read.
func fromBase64(value any) []byte {
	text, _ := value.(string)
	clean := make([]byte, 0, len(text))
	for i := 0; i < len(text); i++ {
		c := text[i]
		switch {
		case c == '=':
			i = len(text)
		case c == '-':
			clean = append(clean, '+')
		case c == '_':
			clean = append(clean, '/')
		case c == '+' || c == '/' || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'):
			clean = append(clean, c)
		}
	}
	// A last group of one character holds no whole byte: Node leaves it out
	if len(clean)%4 == 1 {
		clean = clean[:len(clean)-1]
	}
	out, err := base64.RawStdEncoding.DecodeString(string(clean))
	if err != nil {
		return nil
	}
	return out
}

// jsonBody writes a value as JSON.stringify does for the bodies sent here: no HTML escaping, no trailing newline.
// Struct fields keep their order, as the reference's object literals do.
func jsonBody(value any) string {
	var out bytes.Buffer
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	_ = encoder.Encode(value) // only plain structs of strings and numbers are written: this can't fail
	return strings.TrimSuffix(out.String(), "\n")
}

// jsonString writes one text as a JSON string.
func jsonString(text string) string {
	return jsonBody(text)
}

// encodeURIComponent is ECMAScript's: every byte of the UTF-8 form is written as %XX except the letters, the
// digits and - _ . ! ~ * ' ( ).
func encodeURIComponent(text string) string {
	return percentEncode(text, "-_.!~*'()", false)
}

// formEncode is how URLSearchParams writes a name or a value (application/x-www-form-urlencoded): the letters,
// the digits and * - . _ stay, a space becomes "+", every other byte is %XX.
func formEncode(text string) string {
	return percentEncode(text, "*-._", true)
}

// formOf writes name=value pairs in the order given, as URLSearchParams.toString does. (url.Values would sort
// them.)
func formOf(pairs ...[2]string) string {
	parts := make([]string, len(pairs))
	for i, pair := range pairs {
		parts[i] = formEncode(pair[0]) + "=" + formEncode(pair[1])
	}
	return strings.Join(parts, "&")
}

func percentEncode(text string, keep string, spaceAsPlus bool) string {
	const hex = "0123456789ABCDEF"
	var out strings.Builder
	for i := 0; i < len(text); i++ {
		c := text[i]
		switch {
		case (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || strings.IndexByte(keep, c) >= 0:
			out.WriteByte(c)
		case c == ' ' && spaceAsPlus:
			out.WriteByte('+')
		default:
			out.WriteByte('%')
			out.WriteByte(hex[c>>4])
			out.WriteByte(hex[c&15])
		}
	}
	return out.String()
}

// jsWhitespace is what ECMAScript's String.prototype.trim takes off: its WhiteSpace and LineTerminator code
// points, listed one by one.
var jsWhitespace = map[rune]bool{
	0x09: true, 0x0A: true, 0x0B: true, 0x0C: true, 0x0D: true, 0x20: true, 0xA0: true, 0x1680: true,
	0x2000: true, 0x2001: true, 0x2002: true, 0x2003: true, 0x2004: true, 0x2005: true, 0x2006: true,
	0x2007: true, 0x2008: true, 0x2009: true, 0x200A: true, 0x2028: true, 0x2029: true, 0x202F: true,
	0x205F: true, 0x3000: true, 0xFEFF: true,
}

// jsTrim is String.prototype.trim: used on token files and on what the AWS instance metadata service answers.
func jsTrim(text string) string {
	return strings.TrimFunc(text, func(r rune) bool { return jsWhitespace[r] })
}

// jsDecimal is the shape of a decimal number in a text, for jsNumber.
var jsDecimal = regexp.MustCompile(`^[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?$`)

// jsNumber is ECMAScript's Number(value) for a field of a JSON answer (present tells a missing field, undefined,
// from null): NaN for anything that isn't a number. Expiry times go through it, as in the reference.
func jsNumber(value any, present bool) float64 {
	if !present {
		return math.NaN()
	}
	switch v := value.(type) {
	case nil:
		return 0
	case bool:
		if v {
			return 1
		}
		return 0
	case float64:
		return v
	case string:
		text := jsTrim(v)
		switch text {
		case "":
			return 0
		case "Infinity", "+Infinity":
			return math.Inf(1)
		case "-Infinity":
			return math.Inf(-1)
		}
		if jsDecimal.MatchString(text) {
			number, err := strconv.ParseFloat(text, 64)
			if err == nil || errors.Is(err, strconv.ErrRange) {
				return number
			}
		}
		if len(text) > 2 && text[0] == '0' && strings.IndexByte("xXoObB", text[1]) >= 0 {
			number, err := strconv.ParseUint(text[2:], map[byte]int{'x': 16, 'X': 16, 'o': 8, 'O': 8, 'b': 2, 'B': 2}[text[1]], 64)
			if err == nil {
				return float64(number)
			}
		}
	}
	return math.NaN()
}

// field reads a field and whether it is there at all, for jsNumber.
func field(object map[string]any, name string) (any, bool) {
	value, ok := object[name]
	return value, ok
}
