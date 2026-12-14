package sigcore

import (
	"reflect"
	"testing"
)

// browser-keygen.json: the browser key module's answers must come out of the core's own key functions.
func TestVectorsBrowserKeygen(t *testing.T) {
	file := loadVectors(t, "browser-keygen.json")
	encode := items(t, file, "encode")
	read := items(t, file, "read_public_key")
	if len(encode) == 0 || len(read) == 0 {
		t.Fatal("browser-keygen.json has no cases")
	}
	for _, item := range encode {
		name := str(item["key_id"])
		secret, err := MakeSecretKey(KeyRole(str(item["role"])), KeyAlgorithm(str(item["algorithm"])), fromHex(t, str(item["secret_hex"])))
		if err != nil {
			t.Errorf("encode %s: the secret key doesn't make", name)
			continue
		}
		public, err := PublicKeyOf(secret)
		if err != nil {
			t.Errorf("encode %s: no public key", name)
			continue
		}
		if HexEncode(public.Bytes) != str(item["public_hex"]) {
			t.Errorf("encode %s: the public bytes differ", name)
		}
		formatted, err := FormatSecretKey(secret)
		if err != nil || formatted != joinParts(item["secret_parts"]) || public.Text != str(item["public"]) || public.KeyID != str(item["key_id"]) {
			t.Errorf("encode %s: the texts or the key ID differ", name)
		}
	}
	for _, item := range read {
		var found any
		if parsed, err := ParsePublicKey(joinParts(item["text_parts"])); err == nil {
			found = map[string]any{"role": string(parsed.Role), "algorithm": string(parsed.Algorithm), "key_id": parsed.KeyID}
		}
		if !reflect.DeepEqual(found, item["result"]) {
			t.Errorf("read_public_key %s: got %v", str(item["name"]), found)
		}
	}
}
