package sigcore

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"math"
	"reflect"
	"strings"
	"testing"
)

// testSecret is a made-up Ed25519 seed for these tests only: SHA-256 of a label, as the vector keys are made.
func testSecret(t *testing.T, algorithm KeyAlgorithm) *SecretKey {
	t.Helper()
	key, err := MakeSecretKey(KeyRoleLive, algorithm, SHA256([]byte("sigcore unit test key")))
	if err != nil {
		t.Fatalf("the test key doesn't make")
	}
	return key
}

// shownForms is every way a value is commonly printed or serialised.
func shownForms(value any) []string {
	out := []string{
		fmt.Sprintf("%v", value), fmt.Sprintf("%+v", value), fmt.Sprintf("%#v", value), fmt.Sprintf("%s", value),
		fmt.Sprintf("%x", value), fmt.Sprintf("%X", value), fmt.Sprintf("%q", value), fmt.Sprint(value),
	}
	if data, err := json.Marshal(value); err == nil {
		out = append(out, string(data))
	}
	return out
}

func TestSecretKeyIsNeverShown(t *testing.T) {
	for _, algorithm := range []KeyAlgorithm{Ed25519, P256} {
		key := testSecret(t, algorithm)
		text, err := FormatSecretKey(key)
		if err != nil {
			t.Fatalf("%s: no key text", algorithm)
		}
		secret := key.Bytes()
		body := text[len("cgsk_live_"):]
		hexSecret := HexEncode(secret)
		signer, err := LocalSigningKey(key)
		if err != nil {
			t.Fatalf("%s: no signing key", algorithm)
		}
		// Inside other values too: a struct with the key in an unexported field is printed through reflection
		type holder struct {
			name   string
			key    *SecretKey
			value  SecretKey
			signer SigningKey
		}
		values := []any{key, *key, signer, holder{"h", key, *key, signer}, &holder{"h", key, *key, signer}, []any{key, signer}, map[string]any{"k": key}}
		for i, value := range values {
			for _, shown := range shownForms(value) {
				lower := strings.ToLower(shown)
				if strings.Contains(shown, body) || strings.Contains(lower, hexSecret) || bytes.Contains([]byte(shown), secret) {
					t.Errorf("%s: value %d shows the key", algorithm, i)
				}
			}
		}
		if want := fmt.Sprintf("SecretKey(live, %s, %s)", algorithm, key.KeyID()); key.String() != want || fmt.Sprintf("%#v", key) != want {
			t.Errorf("%s: the shown form isn't the role, algorithm and key ID", algorithm)
		}
		data, _ := json.Marshal(key)
		if string(data) != fmt.Sprintf(`{"algorithm":"%s","key_id":"%s","role":"live"}`, algorithm, key.KeyID()) {
			t.Errorf("%s: JSON isn't the role, algorithm and key ID", algorithm)
		}
	}
}

func TestSecretKeyBytesAreACopy(t *testing.T) {
	key := testSecret(t, Ed25519)
	first := key.Bytes()
	first[0] ^= 0xff
	if bytes.Equal(first, key.Bytes()) {
		t.Errorf("changing the returned bytes changed the key")
	}
}

func TestKeyErrorsHoldNoKey(t *testing.T) {
	text, _ := FormatSecretKey(testSecret(t, Ed25519))
	changed := text[:len(text)-1] + "a"
	if changed == text {
		changed = text[:len(text)-1] + "b"
	}
	for _, input := range []string{changed, text + " ", strings.Replace(text, "cgsk_live_", "cgsk_test_", 1), strings.Replace(text, "cgsk", "cgpk", 1)} {
		_, err1 := ParseSecretKey(input)
		_, err2 := ParsePublicKey(input)
		for _, err := range []error{err1, err2} {
			if err == nil {
				t.Fatalf("a changed key was read")
			}
			if strings.Contains(err.Error(), text[10:20]) {
				t.Errorf("an error shows part of the key")
			}
		}
	}
}

func TestLocalSigningKeysSignAndVerify(t *testing.T) {
	ctx := context.Background()
	for _, algorithm := range []KeyAlgorithm{Ed25519, P256} {
		signer, err := LocalSigningKey(testSecret(t, algorithm))
		if err != nil {
			t.Fatalf("%s: no signing key", algorithm)
		}
		document := []byte(`{"v":1}`)
		for i := 0; i < 20; i++ {
			signature, err := SignDocument(ctx, signer, PurposeInAppMessage, document)
			if err != nil || !VerifyDocument(signer.PublicKey(), PurposeInAppMessage, document, signature) {
				t.Fatalf("%s: a signature doesn't verify", algorithm)
			}
			if VerifyDocument(signer.PublicKey(), PurposeRevocation, document, signature) {
				t.Errorf("%s: a signature verifies for another purpose", algorithm)
			}
			raw, _ := Base64URLDecode(signature.Sig)
			// P-256 signatures are always written with the smaller S
			if low, _ := LowS(raw); algorithm == P256 && !bytes.Equal(low, raw) {
				t.Errorf("p256: a signature with the larger S was written")
			}
		}
		if signer.Source() != "secret key" {
			t.Errorf("%s: another source", algorithm)
		}
	}
}

func TestSignDocumentChecksTheKeysAnswer(t *testing.T) {
	public := testSecret(t, Ed25519)
	publicKey, _ := PublicKeyOf(public)
	ctx := context.Background()
	answers := map[string]VaultAnswer{
		"short":   {Signature: make([]byte, 63)},
		"garbage": {Signature: make([]byte, 64)},
	}
	for name, answer := range answers {
		answer := answer
		key, err := NewVaultSigningKey("gcp-kms", KeyRoleLive, Ed25519, publicKey.Bytes, func(context.Context, []byte) (VaultAnswer, error) { return answer, nil })
		if err != nil {
			t.Fatalf("%s: no vault key", name)
		}
		if _, err := SignDocument(ctx, key, PurposeInAppMessage, []byte("{}")); err == nil {
			t.Errorf("%s: a bad answer was returned as a signature", name)
		}
	}
	// A P-256 vault answer that isn't strict DER is a VaultError
	ecPublic, _ := PublicKeyOf(testSecret(t, P256))
	key, _ := NewVaultSigningKey("aws-kms", KeyRoleLive, P256, ecPublic.Bytes, func(context.Context, []byte) (VaultAnswer, error) {
		return VaultAnswer{Signature: []byte{0x30, 0x06, 0x02, 0x01, 0x00, 0x02, 0x01, 0x80}, DER: true}, nil
	})
	_, err := key.Sign(ctx, []byte("input"))
	var vaultErr *VaultError
	if !errors.As(err, &vaultErr) || vaultErr.Error() != "aws-kms returned a signature that can't be read" {
		t.Errorf("a DER answer that isn't strict wasn't a VaultError")
	}
	// The vault's own error passes through
	failing, _ := NewVaultSigningKey("azure-kv", KeyRoleLive, P256, ecPublic.Bytes, func(context.Context, []byte) (VaultAnswer, error) {
		return VaultAnswer{}, errors.New("down")
	})
	if _, err := SignDocument(ctx, failing, PurposeInAppMessage, []byte("{}")); err == nil || err.Error() != "down" {
		t.Errorf("the vault's error was lost")
	}
	if fmt.Sprint(failing) != "SigningKey(azure-kv, "+ecPublic.KeyID+")" {
		t.Errorf("a vault key isn't shown by its source and key ID")
	}
}

func TestReadSPKI(t *testing.T) {
	edPublic, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal("no Ed25519 key")
	}
	ecPrivate, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal("no P-256 key")
	}
	ecOther, err := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	if err != nil {
		t.Fatal("no P-384 key")
	}
	edDER, _ := x509.MarshalPKIXPublicKey(edPublic)
	ecDER, _ := x509.MarshalPKIXPublicKey(&ecPrivate.PublicKey)
	otherDER, _ := x509.MarshalPKIXPublicKey(&ecOther.PublicKey)

	raw, err := ReadSPKI(edDER)
	if err != nil || raw.Algorithm != Ed25519 || !bytes.Equal(raw.Bytes, edPublic) {
		t.Errorf("an Ed25519 SPKI doesn't read")
	}
	raw, err = ReadSPKIPEM(string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: ecDER})))
	point, _ := ecPrivate.PublicKey.ECDH()
	if err != nil || raw.Algorithm != P256 || !bytes.Equal(raw.Bytes, point.Bytes()[1:]) {
		t.Errorf("a P-256 SPKI in PEM doesn't read")
	}
	if _, err := MakePublicKey(KeyRoleLive, raw.Algorithm, raw.Bytes); err != nil {
		t.Errorf("a P-256 key read from a vault doesn't make a public key")
	}
	if _, err := ReadSPKI(otherDER); err == nil {
		t.Errorf("a P-384 key was read")
	}
	if _, err := ReadSPKI(append(append([]byte(nil), edDER...), 0)); err == nil {
		t.Errorf("DER with a byte after it was read")
	}
	if _, err := ReadSPKIPEM("not a key"); err == nil {
		t.Errorf("text that isn't PEM was read")
	}
}

func TestBase32(t *testing.T) {
	for _, data := range [][]byte{{}, {0}, {0xff}, []byte("hi"), []byte("hello world!"), bytes.Repeat([]byte{0xa5}, 37)} {
		text := Base32Encode(data)
		back, ok := Base32Decode(text)
		if !ok || !bytes.Equal(back, data) {
			t.Errorf("base32 of %d bytes doesn't read back", len(data))
		}
	}
	for _, text := range []string{"a", "abc", "abcdef", "NBUQ", "nbuq=", "nbu1", "nbur"} {
		if _, ok := Base32Decode(text); ok {
			t.Errorf("base32 %q was read", text)
		}
	}
}

func TestBase64URLAndHex(t *testing.T) {
	for _, text := range []string{"-_8", "AA", ""} {
		data, ok := Base64URLDecode(text)
		if !ok || Base64URLEncode(data) != text {
			t.Errorf("base64url %q doesn't read", text)
		}
	}
	for _, text := range []string{"-_8=", "+/8", "A", "AB", "-_\n8", "-_ 8"} {
		if _, ok := Base64URLDecode(text); ok {
			t.Errorf("base64url %q was read", text)
		}
	}
	if data, ok := HexDecode("ab01"); !ok || !bytes.Equal(data, []byte{0xab, 1}) {
		t.Errorf("hex doesn't read")
	}
	for _, text := range []string{"AB01", "abc", "zz"} {
		if _, ok := HexDecode(text); ok {
			t.Errorf("hex %q was read", text)
		}
	}
}

func TestTextHelpers(t *testing.T) {
	if CodePointLength("café🦁") != 5 {
		t.Errorf("code points are not counted")
	}
	if FirstCodePoints("café🦁x", 5) != "café🦁" || FirstCodePoints("ab", 5) != "ab" || FirstCodePoints("ab", 0) != "" {
		t.Errorf("first code points are wrong")
	}
	if ASCIILower("ÀBC İ") != "Àbc İ" {
		t.Errorf("lowercase touches more than A to Z")
	}
	if TrimSpaces("\t a b   ") != "a b  " || TrimSpaces(" \t ") != "" {
		t.Errorf("trimming is wrong")
	}
	if !ConstantTimeEqual([]byte("ab"), []byte("ab")) || ConstantTimeEqual([]byte("ab"), []byte("abc")) || ConstantTimeEqual([]byte("ab"), []byte("ac")) {
		t.Errorf("comparison is wrong")
	}
	if HexEncode(HMACSHA256([]byte("key"), []byte("The quick brown fox jumps over the lazy dog"))) != "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8" {
		t.Errorf("HMAC-SHA256 is wrong")
	}
}

func TestCanonicalGoTypes(t *testing.T) {
	text, err := Canonicalize(map[string]any{"b": []string{"x"}, "a": int32(-5), "c": uint8(7), "d": 0.5, "e": Decimal("19.99"), "f": map[string]any{}})
	if err != nil || text != `{"a":-5,"b":["x"],"c":7,"d":0.5,"e":19.99,"f":{}}` {
		t.Errorf("Go types are written wrongly")
	}
	for name, value := range map[string]any{
		"a struct":                       struct{}{},
		"a pointer":                      new(int),
		"a big integer":                  int64(MaxCanonicalInteger + 1),
		"a big unsigned":                 uint64(math.MaxUint64),
		"a bad decimal":                  Decimal("1.50"),
		"bad UTF-8":                      "\xff",
		"a key above d7ff":               map[string]any{"": 1},
		"a key with a control character": map[string]any{"\x01": 1},
	} {
		if _, err := Canonicalize(value); err == nil {
			t.Errorf("%s was written", name)
		}
	}
	deep := any("x")
	for i := 0; i < MaxCanonicalDepth; i++ {
		deep = []any{deep}
	}
	if _, err := Canonicalize(deep); err != nil {
		t.Errorf("32 levels were refused")
	}
	if _, err := Canonicalize([]any{deep}); codeOf(func() error { return err }) != "too_deep" {
		t.Errorf("33 levels were written")
	}
}

func TestCanonicalOffsetsCountUTF16Units(t *testing.T) {
	// "🦁" is two UTF-16 units and four bytes: the space after it is at unit 7, byte 9
	_, err := ParseCanonicalString(`{"a":"🦁" }`)
	var canonical *CanonicalError
	if !errors.As(err, &canonical) || canonical.Code != CanonicalUnexpectedCharacter || canonical.Offset != 9 {
		t.Errorf("the offset isn't in UTF-16 units")
	}
	if !strings.Contains(err.Error(), "unexpected_character at 9") {
		t.Errorf("the message doesn't name the code and offset")
	}
}

func TestKeysOfIsCanonicalOrder(t *testing.T) {
	object := map[string]any{"b": 1, "10": 2, "2": 3, "a": 4, "￿": 5, "🦁": 6}
	if !reflect.DeepEqual(KeysOf(object), []string{"10", "2", "a", "b", "🦁", "￿"}) {
		t.Errorf("keys are not in UTF-16 order")
	}
	entries := EntriesOf(map[string]any{"b": 1, "a": 2})
	if len(entries) != 2 || entries[0].Key != "a" || entries[1].Value != 1 {
		t.Errorf("entries are not in order")
	}
}

func TestParseJSONByValue(t *testing.T) {
	value, err := ParseJSON([]byte(" {\"protocol\": 1.0, \"a\": 1, \"a\": 2, \"e\": 1e0, \"s\": \"\\ud83e\\udd81\\u00e9\\/\", \"l\": [true, false, null]} \n"))
	if err != nil {
		t.Fatalf("JSON doesn't read")
	}
	want := map[string]any{"protocol": 1.0, "a": 2.0, "e": 1.0, "s": "🦁é/", "l": []any{true, false, nil}}
	if !reflect.DeepEqual(value, want) {
		t.Errorf("JSON reads as another value")
	}
	object := value.(map[string]any)
	if number, ok := JSONInteger(object["protocol"], 1, 1); !ok || number != 1 {
		t.Errorf("1.0 isn't the integer 1")
	}
	for name, text := range map[string]string{
		"a byte order mark":       "\ufeff{}",
		"NaN":                     `{"a":NaN}`,
		"Infinity":                `{"a":Infinity}`,
		"a lone high surrogate":   `{"a":"\ud800"}`,
		"a lone low surrogate":    `{"a":"\udc00"}`,
		"a reversed pair":         `{"a":"\udc00\ud800"}`,
		"a high surrogate then x": `{"a":"\ud800x"}`,
		"invalid UTF-8":           "{\"a\":\"\xff\"}",
		"a raw control character": "{\"a\":\"\x01\"}",
		"a trailing comma":        `[1,]`,
		"a leading zero":          `01`,
		"a bare minus":            `-`,
		"no digits after a point": `1.`,
		"text after the value":    `{} x`,
		"single quotes":           `{'a':1}`,
		"an unknown escape":       `"\x"`,
		"a short unicode escape":  `"\u12"`,
		"empty":                   ``,
		"a plus sign":             `+1`,
	} {
		if _, err := ParseJSON([]byte(text)); err == nil {
			t.Errorf("%s was read", name)
		}
	}
	huge, err := ParseJSON([]byte("1e400"))
	if err != nil || !math.IsInf(huge.(float64), 1) || IsJSONWholeNumber(huge) {
		t.Errorf("a number too large for a double isn't an infinity, as in the reference")
	}
	deep := strings.Repeat("[", MaxJSONDepth) + strings.Repeat("]", MaxJSONDepth)
	if _, err := ParseJSON([]byte(deep)); err != nil {
		t.Errorf("%d levels were refused", MaxJSONDepth)
	}
	if _, err := ParseJSON([]byte("[" + deep + "]")); err == nil {
		t.Errorf("%d levels were read", MaxJSONDepth+1)
	}
	for _, value := range []any{1.5, "1", true, nil, math.Inf(1), 1e300} {
		if _, ok := JSONInteger(value, 0, MaxTime); ok {
			t.Errorf("%v read as an integer in range", value)
		}
	}
	if !IsJSONWholeNumber(1e300) || IsJSONWholeNumber(1.5) {
		t.Errorf("whole numbers are not told apart")
	}
}

func TestDocumentHelpers(t *testing.T) {
	text, err := WriteRevocationNotice("org_1", "njqwrd5z7c3fhqdz", 1796083200)
	if err != nil || text != `{"issued_at":1796083200,"org":"org_1","revoked_kid":"njqwrd5z7c3fhqdz","type":"revocation","v":1}` {
		t.Errorf("the notice is written wrongly")
	}
	if _, err := WriteRevocationNotice("org_1", "NOT A KEY ID", 1); err == nil {
		t.Errorf("a bad notice was written")
	}
	if kind, ok := DocumentType(text); !ok || kind != "revocation" {
		t.Errorf("the document type isn't read")
	}
	if _, ok := DocumentType("{}"); ok {
		t.Errorf("a document without a type has one")
	}
	if Pointer("/a", "b/c~d") != "/a/b~1c~0d" || PointerIndex("/apps", 2) != "/apps/2" {
		t.Errorf("pointers are wrong")
	}
	request := `{"apps":[{"id":"app_1","identifier":"com.example.app","platform":"ios"}],"message":{"schema_version":2},"message_id":"iam_1","mode":"test","not_after":null,"not_before":null,"org":"org_1","preview":{"device":"pvd_0123456789abcdef"},"type":"inapp_message","v":1,"variant":"b","version":3}`
	document, problem := ReadMessageDocument(request, DocumentRequest)
	if problem != nil || document.Org != "org_1" || document.Mode != ModeTest || document.AllApps || len(document.Apps) != 1 ||
		document.Apps[0] != (AppRef{ID: "app_1", Platform: "ios", Identifier: "com.example.app"}) || document.MessageID != "iam_1" ||
		document.Version != 3 || *document.Variant != "b" || *document.PreviewDevice != "pvd_0123456789abcdef" ||
		document.NotBefore != nil || document.NotAfter != nil || document.Message["schema_version"] != int64(2) {
		t.Errorf("the message document's parts are read wrongly")
	}
	if _, problem := ReadMessageDocument(request, DocumentSigned); problem == nil || *problem.Path != "/not_after" {
		t.Errorf("a signed preview without an end was read")
	}
	signed, err := PreviewWithEnd(request, 1800)
	if err != nil || !strings.Contains(signed, `"not_after":1800,`) {
		t.Errorf("the preview's end isn't written in")
	}
	notice, problem := ReadRevocationNotice(text)
	if problem != nil || notice.RevokedKID != "njqwrd5z7c3fhqdz" || notice.IssuedAt != 1796083200 {
		t.Errorf("the notice doesn't read")
	}
}
