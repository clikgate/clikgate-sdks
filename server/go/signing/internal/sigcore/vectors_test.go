package sigcore

// Runs the vector files of server/conformance/vectors/signing that this package covers, the way the reference's
// runner (server/signing/test/vectors.test.ts) does: canonical.json, keys.json, signatures.json, documents.json,
// revocations.json and the reference-reading and signature parts of vaults.json.
//
// Failures name the case only, never a key or a document.

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

// vectorDir is where the vector files are, from this package's directory (server/go/signing/internal/sigcore).
var vectorDir = filepath.Join("..", "..", "..", "..", "conformance", "vectors", "signing")

// loadVectors reads one vector file. Numbers are kept as json.Number, so nothing passes through a float.
func loadVectors(t *testing.T, name string) map[string]any {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(vectorDir, name))
	if err != nil {
		t.Fatalf("cannot read the vector file %s", name)
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	var out map[string]any
	if err := decoder.Decode(&out); err != nil {
		t.Fatalf("cannot decode the vector file %s", name)
	}
	return out
}

// items gives a section of a vector file as a list of objects.
func items(t *testing.T, file map[string]any, section string) []map[string]any {
	t.Helper()
	list, ok := file[section].([]any)
	if !ok {
		t.Fatalf("the vector section %s is missing", section)
	}
	out := make([]map[string]any, len(list))
	for i, item := range list {
		out[i], _ = item.(map[string]any)
	}
	return out
}

func str(value any) string {
	text, _ := value.(string)
	return text
}

func integer(t *testing.T, value any) int64 {
	t.Helper()
	number, ok := value.(json.Number)
	if !ok {
		t.Fatalf("a vector number is missing")
	}
	out, err := number.Int64()
	if err != nil {
		t.Fatalf("a vector number is not an integer")
	}
	return out
}

func fromHex(t *testing.T, text string) []byte {
	t.Helper()
	out, ok := HexDecode(text)
	if !ok {
		t.Fatalf("a vector hex string doesn't read")
	}
	return out
}

func joinParts(value any) string {
	var out strings.Builder
	list, _ := value.([]any)
	for _, part := range list {
		out.WriteString(str(part))
	}
	return out.String()
}

// decodeValue turns a vector value into the Go form of canonical JSON: {"$decimal": "1.5"} becomes Decimal("1.5"),
// other numbers (always whole) become int64.
func decodeValue(t *testing.T, value any) any {
	t.Helper()
	switch v := value.(type) {
	case json.Number:
		return integer(t, v)
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = decodeValue(t, item)
		}
		return out
	case map[string]any:
		if decimal, ok := v["$decimal"].(string); ok && len(v) == 1 {
			return Decimal(decimal)
		}
		out := make(map[string]any, len(v))
		for key, item := range v {
			out[key] = decodeValue(t, item)
		}
		return out
	}
	return value
}

// codeOf runs something and gives "accepted", or the code of the CanonicalError or KeyError it failed with.
func codeOf(run func() error) string {
	err := run()
	if err == nil {
		return "accepted"
	}
	var canonical *CanonicalError
	if errors.As(err, &canonical) {
		return string(canonical.Code)
	}
	var key *KeyError
	if errors.As(err, &key) {
		return string(key.Code)
	}
	return "threw"
}

func expectedError(value any) string {
	if value == nil {
		return "accepted"
	}
	return str(value)
}

// vectorKey is one key of keys.json, made ready to sign.
type vectorKey struct {
	secret  *SecretKey
	public  PublicKey
	signing SigningKey
}

func vectorKeys(t *testing.T) map[string]vectorKey {
	t.Helper()
	out := map[string]vectorKey{}
	for _, item := range items(t, loadVectors(t, "keys.json"), "keys") {
		name := str(item["name"])
		secret, err := MakeSecretKey(KeyRole(str(item["role"])), KeyAlgorithm(str(item["algorithm"])), fromHex(t, str(item["secret_hex"])))
		if err != nil {
			t.Fatalf("vector key %s doesn't read", name)
		}
		signing, err := LocalSigningKey(secret)
		if err != nil {
			t.Fatalf("vector key %s can't sign", name)
		}
		out[name] = vectorKey{secret: secret, public: signing.PublicKey(), signing: signing}
	}
	return out
}

func TestVectorsCanonical(t *testing.T) {
	file := loadVectors(t, "canonical.json")
	for _, item := range items(t, file, "valid") {
		name := str(item["name"])
		text := str(item["text"])
		value := decodeValue(t, item["value"])
		written, err := Canonicalize(value)
		if err != nil || written != text {
			t.Errorf("valid %s: writing gives another text", name)
		}
		read, err := ParseCanonicalString(text)
		if err != nil || !reflect.DeepEqual(read, value) {
			t.Errorf("valid %s: reading the text gives another value", name)
		}
		read, err = ParseCanonical([]byte(text))
		if err != nil || !reflect.DeepEqual(read, value) {
			t.Errorf("valid %s: reading the bytes gives another value", name)
		}
	}
	for _, item := range items(t, file, "invalid") {
		got := codeOf(func() error { _, err := ParseCanonicalString(str(item["text"])); return err })
		if got != str(item["error"]) {
			t.Errorf("invalid %s: got %s, want %s", str(item["name"]), got, str(item["error"]))
		}
	}
	for _, item := range items(t, file, "invalid_bytes") {
		data, err := base64.StdEncoding.DecodeString(str(item["bytes_base64"]))
		if err != nil {
			t.Fatalf("invalid_bytes %s: the base64 doesn't read", str(item["name"]))
		}
		got := codeOf(func() error { _, err := ParseCanonical(data); return err })
		if got != str(item["error"]) {
			t.Errorf("invalid_bytes %s: got %s, want %s", str(item["name"]), got, str(item["error"]))
		}
	}
	for _, item := range items(t, file, "sizes") {
		text := `"` + strings.Repeat(str(item["unit"]), int(integer(t, item["times"]))) + `"`
		got := codeOf(func() error { _, err := ParseCanonicalString(text); return err })
		if got != expectedError(item["error"]) {
			t.Errorf("sizes %s: got %s", str(item["name"]), got)
		}
	}
	for _, item := range items(t, file, "byte_sizes") {
		data := bytes.Repeat([]byte{byte(integer(t, item["byte"]))}, int(integer(t, item["times"])))
		got := codeOf(func() error { _, err := ParseCanonical(data); return err })
		if got != str(item["error"]) {
			t.Errorf("byte_sizes %s: got %s", str(item["name"]), got)
		}
	}
	for _, item := range items(t, file, "numbers") {
		if IsCanonicalNumber(str(item["literal"])) != item["canonical"] {
			t.Errorf("numbers %s: wrong answer", str(item["literal"]))
		}
	}
	// Floats with no canonical text. The sum is made at run time: Go would add the constants exactly
	tenth, fifth := 0.1, 0.2
	special := map[string]float64{
		"NaN":                 math.NaN(),
		"Infinity":            math.Inf(1),
		"-0":                  math.Copysign(0, -1),
		"0.30000000000000004": tenth + fifth,
		"9007199254740992":    9007199254740992,
	}
	for _, item := range items(t, file, "writer_refuses") {
		var value any = item["value"]
		if object, ok := value.(map[string]any); ok {
			number, known := special[str(object["$special"])]
			if !known {
				t.Fatalf("writer_refuses %s: unknown special value", str(item["name"]))
			}
			value = number
		}
		got := codeOf(func() error { _, err := Canonicalize(map[string]any{"value": value}); return err })
		if got != str(item["error"]) {
			t.Errorf("writer_refuses %s: got %s, want %s", str(item["name"]), got, str(item["error"]))
		}
	}
}

func TestVectorsKeys(t *testing.T) {
	file := loadVectors(t, "keys.json")
	scanning := regexp.MustCompile(`^` + str(file["secret_scanning_pattern"]) + `$`)
	for _, item := range items(t, file, "keys") {
		name := str(item["name"])
		role := KeyRole(str(item["role"]))
		algorithm := KeyAlgorithm(str(item["algorithm"]))
		secret, err := MakeSecretKey(role, algorithm, fromHex(t, str(item["secret_hex"])))
		if err != nil {
			t.Fatalf("keys %s: the secret key doesn't make", name)
		}
		text := joinParts(item["secret_parts"])
		if !scanning.MatchString(text) {
			t.Errorf("keys %s: the secret key text doesn't match the secret scanning pattern", name)
		}
		if formatted, err := FormatSecretKey(secret); err != nil || formatted != text {
			t.Errorf("keys %s: formatting gives another text", name)
		}
		parsed, err := ParseSecretKey(text)
		if err != nil || parsed.Role() != secret.Role() || parsed.Algorithm() != secret.Algorithm() || !bytes.Equal(parsed.Bytes(), secret.Bytes()) || parsed.KeyID() != secret.KeyID() {
			t.Errorf("keys %s: reading the text gives another key", name)
		}
		public, err := PublicKeyOf(secret)
		if err != nil {
			t.Fatalf("keys %s: no public key", name)
		}
		if HexEncode(public.Bytes) != str(item["public_hex"]) || public.Text != str(item["public"]) || public.KeyID != str(item["key_id"]) {
			t.Errorf("keys %s: the public key differs", name)
		}
		if secret.KeyID() != str(item["key_id"]) {
			t.Errorf("keys %s: the secret key's key ID differs", name)
		}
		fromText, err1 := ParsePublicKey(str(item["public"]))
		fromParts, err2 := MakePublicKey(role, algorithm, fromHex(t, str(item["public_hex"])))
		if err1 != nil || err2 != nil || !reflect.DeepEqual(fromText, fromParts) {
			t.Errorf("keys %s: reading the public key text gives another key", name)
		}
	}
	for _, item := range items(t, file, "invalid_secret") {
		got := codeOf(func() error { _, err := ParseSecretKey(joinParts(item["text_parts"])); return err })
		if got != str(item["error"]) {
			t.Errorf("invalid_secret %s: got %s, want %s", str(item["name"]), got, str(item["error"]))
		}
	}
	for _, item := range items(t, file, "invalid_public") {
		got := codeOf(func() error { _, err := ParsePublicKey(joinParts(item["text_parts"])); return err })
		if got != str(item["error"]) {
			t.Errorf("invalid_public %s: got %s, want %s", str(item["name"]), got, str(item["error"]))
		}
	}
}

// signatureOf reads a vector signature. The second result is false when kid or sig isn't a text, which the
// reference's verifyDocument answers with false.
func signatureOf(value any) (Signature, bool) {
	object, _ := value.(map[string]any)
	kid, ok1 := object["kid"].(string)
	sig, ok2 := object["sig"].(string)
	return Signature{KID: kid, Sig: sig}, ok1 && ok2
}

func TestVectorsSignatures(t *testing.T) {
	file := loadVectors(t, "signatures.json")
	keys := vectorKeys(t)
	ctx := context.Background()
	for i, item := range items(t, file, "signing_inputs") {
		input := SigningInput(SignaturePurpose(str(item["purpose"])), str(item["key_id"]), []byte(str(item["document"])))
		if string(input) != str(item["signing_input"]) {
			t.Errorf("signing_inputs %d: another input", i)
		}
	}
	for i, item := range items(t, file, "signed") {
		key, ok := keys[str(item["key"])]
		if !ok {
			t.Fatalf("signed %d: no such vector key", i)
		}
		purpose := SignaturePurpose(str(item["purpose"]))
		document := []byte(str(item["document"]))
		made, err := SignDocument(ctx, key.signing, purpose, document)
		if err != nil {
			t.Fatalf("signed %d (%s): signing failed", i, str(item["key"]))
		}
		given, ok := signatureOf(item["signature"])
		if !ok {
			t.Fatalf("signed %d: the vector signature doesn't read", i)
		}
		if item["deterministic"] == true && made != given {
			t.Errorf("signed %d (%s): another signature", i, str(item["key"]))
		}
		if !VerifyDocument(key.public, purpose, document, made) {
			t.Errorf("signed %d (%s): the signature made doesn't verify", i, str(item["key"]))
		}
		if !VerifyDocument(key.public, purpose, document, given) {
			t.Errorf("signed %d (%s): the vector signature doesn't verify", i, str(item["key"]))
		}
	}
	for _, item := range items(t, file, "verify") {
		name := str(item["name"])
		public, err := ParsePublicKey(str(item["public_key"]))
		if err != nil {
			t.Fatalf("verify %s: the public key doesn't read", name)
		}
		signature, ok := signatureOf(item["signature"])
		got := ok && VerifyDocument(public, SignaturePurpose(str(item["purpose"])), []byte(str(item["document"])), signature)
		if got != item["valid"] {
			t.Errorf("verify %s: got %v", name, got)
		}
	}
	for _, item := range items(t, file, "ecdsa_der") {
		name := str(item["name"])
		raw := ECDSADERToRaw(fromHex(t, str(item["der_hex"])))
		if item["raw_hex"] == nil {
			if raw != nil {
				t.Errorf("ecdsa_der %s: DER that isn't strict was read", name)
			}
			continue
		}
		if raw == nil || HexEncode(raw) != str(item["raw_hex"]) {
			t.Errorf("ecdsa_der %s: another R and S", name)
			continue
		}
		der, err := ECDSARawToDER(raw)
		if err != nil || HexEncode(der) != str(item["der_hex"]) {
			t.Errorf("ecdsa_der %s: writing DER again gives other bytes", name)
		}
	}
	for i, item := range items(t, file, "low_s") {
		written, err := LowS(fromHex(t, str(item["signature_hex"])))
		if err != nil || HexEncode(written) != str(item["low_s_hex"]) {
			t.Errorf("low_s %d: another signature", i)
		}
	}
	// The known answers of the primitives: Go's own libraries checked with these before anything else
	ed := file["raw_ed25519"].(map[string]any)
	edSecret, err := MakeSecretKey(KeyRoleLive, Ed25519, fromHex(t, str(ed["seed_hex"])))
	if err != nil {
		t.Fatalf("raw_ed25519: the seed doesn't make a key")
	}
	edKey, err := LocalSigningKey(edSecret)
	if err != nil {
		t.Fatalf("raw_ed25519: no signing key")
	}
	if HexEncode(edKey.PublicKey().Bytes) != str(ed["public_hex"]) {
		t.Errorf("raw_ed25519: another public key")
	}
	edSignature, err := edKey.Sign(ctx, fromHex(t, str(ed["message_hex"])))
	if err != nil || HexEncode(edSignature) != str(ed["signature_hex"]) {
		t.Errorf("raw_ed25519: another signature")
	}
	ec := file["raw_p256"].(map[string]any)
	ecSecret, err := MakeSecretKey(KeyRoleLive, P256, fromHex(t, str(ec["scalar_hex"])))
	if err != nil {
		t.Fatalf("raw_p256: the scalar doesn't make a key")
	}
	ecPublic, err := PublicKeyOf(ecSecret)
	if err != nil || HexEncode(ecPublic.Bytes) != str(ec["public_hex"]) {
		t.Errorf("raw_p256: another public key")
	}
	// Go's ECDSA signs with fresh randomness, so RFC 6979's deterministic signature can't be made here; it must
	// verify, and so must one made here over the same message
	if !verifyBytes(ecPublic, []byte(str(ec["message"])), fromHex(t, str(ec["signature_hex"]))) {
		t.Errorf("raw_p256: the RFC 6979 signature doesn't verify")
	}
	ecKey, err := LocalSigningKey(ecSecret)
	if err != nil {
		t.Fatalf("raw_p256: no signing key")
	}
	ecSignature, err := ecKey.Sign(ctx, []byte(str(ec["message"])))
	if err != nil || !verifyBytes(ecPublic, []byte(str(ec["message"])), ecSignature) {
		t.Errorf("raw_p256: a signature made here doesn't verify")
	}
}

// problemAsVector writes a DocumentProblem the way the vectors do: null, or {"code", "path"} or {"code", "detail"}.
func problemAsVector(problem *DocumentProblem) any {
	if problem == nil {
		return nil
	}
	out := map[string]any{"code": problem.Code}
	if problem.Path != nil {
		out["path"] = *problem.Path
	}
	if problem.Detail != "" {
		out["detail"] = problem.Detail
	}
	return out
}

func TestVectorsDocuments(t *testing.T) {
	file := loadVectors(t, "documents.json")
	for _, item := range items(t, file, "messages") {
		name := str(item["name"])
		text := str(item["text"])
		written, err := Canonicalize(decodeValue(t, item["document"]))
		if err != nil || written != text {
			t.Errorf("messages %s: writing gives another text", name)
		}
		if HexEncode(SHA256([]byte(text))) != str(item["sha256"]) {
			t.Errorf("messages %s: another SHA-256", name)
		}
		if _, problem := ReadMessageDocument(text, DocumentSigned); problem != nil {
			t.Errorf("messages %s: the document doesn't read", name)
		}
	}
	for _, section := range []string{"invalid_messages", "request_messages"} {
		form := DocumentSigned
		if section == "request_messages" {
			form = DocumentRequest
		}
		for _, item := range items(t, file, section) {
			_, problem := ReadMessageDocument(str(item["text"]), form)
			if !reflect.DeepEqual(problemAsVector(problem), item["problem"]) {
				t.Errorf("%s %s: another problem", section, str(item["name"]))
			}
		}
	}
	for i, item := range items(t, file, "signed_previews") {
		signed, err := PreviewWithEnd(str(item["text"]), integer(t, item["not_after"]))
		if err != nil || signed != str(item["signed"]) {
			t.Errorf("signed_previews %d: another text", i)
		}
	}
	for _, item := range items(t, file, "revocations") {
		_, problem := ReadRevocationNotice(str(item["text"]))
		if !reflect.DeepEqual(problemAsVector(problem), item["problem"]) {
			t.Errorf("revocations %s: another problem", str(item["name"]))
		}
	}
	for _, item := range items(t, file, "setup_checks") {
		_, problem := ReadSetupCheck(str(item["text"]))
		if !reflect.DeepEqual(problemAsVector(problem), item["problem"]) {
			t.Errorf("setup_checks %s: another problem", str(item["name"]))
		}
	}
	for i, item := range items(t, file, "digests") {
		list, _ := item["documents"].([]any)
		documents := make([]string, len(list))
		for j, text := range list {
			documents[j] = str(text)
		}
		if DocumentsDigest(documents) != str(item["documents_sha256"]) {
			t.Errorf("digests %d: another digest", i)
		}
	}
}

// trustedKeysForTest and acceptRevocationForTest follow trustedKeys and acceptRevocation of the reference's
// verify.ts, built only from this package, so revocations.json runs here too. (The app-side check itself belongs
// to the verify port, which runs the file again.)
func trustedKeysForTest(texts []any) []PublicKey {
	var out []PublicKey
	for _, text := range texts {
		key, err := ParsePublicKey(str(text))
		if err != nil {
			continue
		}
		seen := false
		for _, item := range out {
			if item.KeyID == key.KeyID {
				seen = true
			}
		}
		if !seen && len(out) < 8 {
			out = append(out, key)
		}
	}
	return out
}

func acceptRevocationForTest(notice any, keys []PublicKey) any {
	object, _ := notice.(map[string]any)
	signed, ok := object["signed"].(string)
	signatures, isList := object["signatures"].([]any)
	if !ok || !isList || len(signed) > MaxCanonicalBytes {
		return nil
	}
	if len(signatures) > 8 {
		signatures = signatures[:8]
	}
	byBackup := false
	for _, value := range signatures {
		signature, ok := signatureOf(value)
		for _, key := range keys {
			if ok && key.KeyID == signature.KID && key.Role == KeyRoleBackup && VerifyDocument(key, PurposeRevocation, []byte(signed), signature) {
				byBackup = true
			}
		}
	}
	if !byBackup {
		return nil
	}
	read, problem := ReadRevocationNotice(signed)
	if problem != nil {
		return nil
	}
	for _, key := range keys {
		if key.KeyID == read.RevokedKID && key.Role == KeyRoleLive {
			return key.KeyID
		}
	}
	return nil
}

func TestVectorsRevocations(t *testing.T) {
	file := loadVectors(t, "revocations.json")
	for _, item := range items(t, file, "notices") {
		keys, _ := item["signing_keys"].([]any)
		got := acceptRevocationForTest(item["notice"], trustedKeysForTest(keys))
		if got != item["revoked_key_id"] {
			t.Errorf("notices %s: another answer", str(item["name"]))
		}
	}
}

// referenceAsVector writes a VaultReference the way the vectors (and the reference's object) do.
func referenceAsVector(reference VaultReference, ok bool) any {
	if !ok {
		return nil
	}
	switch reference.Vault {
	case VaultGCP:
		return map[string]any{"vault": reference.Vault, "name": reference.Name}
	case VaultAWS:
		return map[string]any{"vault": reference.Vault, "region": reference.Region, "keyId": reference.KeyID, "partition": reference.Partition}
	}
	return map[string]any{"vault": reference.Vault, "vaultUrl": reference.VaultURL, "name": reference.Name, "version": reference.Version, "managedHsm": reference.ManagedHSM}
}

// exchangeParts reads, from one exchange of vaults.json, what the vault was sent to sign and what it answered.
func exchangeParts(t *testing.T, item map[string]any) (sent []byte, answer VaultAnswer) {
	t.Helper()
	request, _ := item["sign_request"].(map[string]any)
	body, _ := request["body"].(map[string]any)
	response, _ := item["sign_response"].(map[string]any)
	isP256 := str(item["algorithm"]) == "p256"
	decode := func(text string, encoding *base64.Encoding) []byte {
		out, err := encoding.DecodeString(text)
		if err != nil {
			t.Fatalf("exchanges %s: base64 doesn't read", str(item["name"]))
		}
		return out
	}
	switch str(item["vault"]) {
	case VaultGCP:
		if isP256 {
			digest, _ := body["digest"].(map[string]any)
			sent = decode(str(digest["sha256"]), base64.StdEncoding)
		} else {
			sent = decode(str(body["data"]), base64.StdEncoding)
		}
		return sent, VaultAnswer{Signature: decode(str(response["signature"]), base64.StdEncoding), DER: isP256}
	case VaultAWS:
		sent = decode(str(body["Message"]), base64.StdEncoding)
		return sent, VaultAnswer{Signature: decode(str(response["Signature"]), base64.StdEncoding), DER: isP256}
	}
	sent = decode(str(body["value"]), base64.RawURLEncoding)
	return sent, VaultAnswer{Signature: decode(str(response["value"]), base64.RawURLEncoding)}
}

func TestVectorsVaults(t *testing.T) {
	file := loadVectors(t, "vaults.json")
	for i, item := range items(t, file, "references") {
		reference := str(item["reference"])
		read, ok := ReadVaultReference(reference)
		if !reflect.DeepEqual(referenceAsVector(read, ok), item["read"]) {
			t.Errorf("references %d: another reading", i)
		}
		if ok && !IsVaultReference(reference) {
			t.Errorf("references %d: a reference that doesn't look like one", i)
		}
	}
	// What a vault is sent and how its answer becomes the 64 bytes of a signature. (How each adapter writes its
	// call, and AWS's request signing, belong to the adapters.)
	keys := vectorKeys(t)
	for _, item := range items(t, file, "exchanges") {
		name := str(item["name"])
		algorithm := KeyAlgorithm(str(item["algorithm"]))
		vectorName := "ed25519 live key 1"
		if algorithm == P256 {
			vectorName = "p256 live key 1"
		}
		public := keys[vectorName].public
		input := []byte(str(item["signing_input"]))
		sent, answer := exchangeParts(t, item)
		var asked []byte
		key, err := NewVaultSigningKey(str(item["vault"]), KeyRoleLive, algorithm, public.Bytes, func(_ context.Context, message []byte) (VaultAnswer, error) {
			asked = message
			return answer, nil
		})
		if err != nil {
			t.Fatalf("exchanges %s: no vault key", name)
		}
		signature, err := key.Sign(context.Background(), input)
		if err != nil || HexEncode(signature) != str(item["signature_hex"]) {
			t.Errorf("exchanges %s: another signature", name)
		}
		if !bytes.Equal(asked, sent) {
			t.Errorf("exchanges %s: the vault was asked to sign other bytes", name)
		}
		if !verifyBytes(public, input, signature) {
			t.Errorf("exchanges %s: the signature doesn't verify", name)
		}
	}
}
