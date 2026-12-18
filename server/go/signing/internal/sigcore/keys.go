package sigcore

// Port of signing/src/keys.ts: signing keys as text (SPEC 2), `cgsk_<role>_…` for a secret key and
// `cgpk_<role>_…` for a public key, each with its algorithm and a checksum inside, plus the key ID every signature
// names, and a SigningKey for a secret key held in memory.
//
// Only Go's own audited crypto is used: crypto/ed25519 for Ed25519, crypto/ecdsa and crypto/ecdh for P-256.

import (
	"context"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"regexp"
)

// KeyRole says what a key is for (SPEC 2.3): live and backup sign Live messages, test signs Test messages.
type KeyRole string

// The three roles.
const (
	// KeyRoleLive is the main key for Live messages. A backup key can revoke it.
	KeyRoleLive KeyRole = "live"
	// KeyRoleBackup signs Live messages and revocation notices. It can't be revoked.
	KeyRoleBackup KeyRole = "backup"
	// KeyRoleTest signs Test messages and previews in test builds.
	KeyRoleTest KeyRole = "test"
)

// KeyRoles lists the roles in the order the specification gives them.
//
//	for _, role := range KeyRoles { … }
var KeyRoles = []KeyRole{KeyRoleLive, KeyRoleBackup, KeyRoleTest}

// KeyAlgorithm is the algorithm of a key (SPEC 2.1).
type KeyAlgorithm string

// The two algorithms.
const (
	// Ed25519 is Ed25519 (RFC 8032).
	Ed25519 KeyAlgorithm = "ed25519"
	// P256 is ECDSA on NIST P-256 with SHA-256.
	P256 KeyAlgorithm = "p256"
)

// algorithmID is the algorithm byte that starts the body of a key's text.
var algorithmID = map[KeyAlgorithm]byte{Ed25519: 1, P256: 2}

// algorithmByID is algorithmID the other way round.
var algorithmByID = map[byte]KeyAlgorithm{1: Ed25519, 2: P256}

// secretLength and publicLength are the sizes of the key bytes of each algorithm.
var secretLength = map[KeyAlgorithm]int{Ed25519: 32, P256: 32}
var publicLength = map[KeyAlgorithm]int{Ed25519: 32, P256: 64}

const (
	checksumLength = 4
	keyIDLength    = 10
)

// p256Order is the order n of the P-256 group.
var p256Order, _ = new(big.Int).SetString("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551", 16)

// P256Order gives the order n of the P-256 group: a secret scalar is from 1 to n - 1. It returns a new copy each
// time, so the value can't be changed by mistake.
//
//	n := P256Order()
func P256Order() *big.Int {
	return new(big.Int).Set(p256Order)
}

// KeyErrorCode says why a key can't be read (SPEC 2.1 lists them in the order they are checked).
type KeyErrorCode string

// The codes of KeyError.
const (
	KeyNotAKey            KeyErrorCode = "not_a_key"
	KeySecretKeyExpected  KeyErrorCode = "secret_key_expected"
	KeyPublicKeyExpected  KeyErrorCode = "public_key_expected"
	KeyInvalidEncoding    KeyErrorCode = "invalid_encoding"
	KeyInvalidChecksum    KeyErrorCode = "invalid_checksum"
	KeyUnknownAlgorithm   KeyErrorCode = "unknown_algorithm"
	KeyInvalidLength      KeyErrorCode = "invalid_length"
	KeyInvalidKeyMaterial KeyErrorCode = "invalid_key"
)

// KeyError is a key that can't be read. The message never contains the key or any part of it.
//
//	_, err := ParseSecretKey(text)
//	var kerr *KeyError
//	if errors.As(err, &kerr) { fmt.Println(kerr.Code) } // for example invalid_checksum
type KeyError struct {
	// Code is one of the Key… codes.
	Code KeyErrorCode
	// Message is a sentence for a person, the reference's own wording.
	Message string
}

// Error gives the message.
//
//	err.Error() // "The secret key has a typing or copying mistake in it (its checksum doesn't match)."
func (e *KeyError) Error() string {
	return e.Message
}

// PublicKey is the public half of a key. Nothing in it is secret.
type PublicKey struct {
	// Role is the role the key was given (live, backup or test).
	Role KeyRole
	// Algorithm is ed25519 or p256.
	Algorithm KeyAlgorithm
	// Bytes: Ed25519, the 32-byte public key; P-256, X then Y, 32 bytes each, big-endian.
	Bytes []byte
	// KeyID is the key ID: 16 characters, the same for this key whatever its role.
	KeyID string
	// Text is the key as text: `cgpk_<role>_…`.
	Text string
}

// secretMaterial holds the bytes of a secret key. A SecretKey points to it and never holds the bytes directly, so
// that printing a SecretKey through reflection (for example inside another struct) shows an address and no bytes.
type secretMaterial struct {
	// get returns the bytes. A func, because every way Go shows a value prints a func as an address, even where
	// fmt follows a pointer (%s, %x, … on a struct in an unexported field).
	get func() []byte
}

// bytes gives the key material (not a copy: callers copy before handing it out).
func (m *secretMaterial) bytes() []byte { return m.get() }

// sealMaterial keeps a copy of bytes inside a closure.
func sealMaterial(bytes []byte) *secretMaterial {
	kept := append([]byte(nil), bytes...)
	return &secretMaterial{get: func() []byte { return kept }}
}

// SecretKey is the secret half of a key. Its bytes are kept out of every printed and serialised form: String,
// GoString, every fmt verb and json.Marshal show only the role, the algorithm and the key ID (SPEC 13, "no key in
// any form"). Make one with ParseSecretKey or MakeSecretKey.
type SecretKey struct {
	role      KeyRole
	algorithm KeyAlgorithm
	keyID     string
	material  *secretMaterial
}

// Role gives the key's role.
//
//	key.Role() // KeyRoleLive
func (k SecretKey) Role() KeyRole { return k.role }

// Algorithm gives the key's algorithm.
//
//	key.Algorithm() // Ed25519
func (k SecretKey) Algorithm() KeyAlgorithm { return k.algorithm }

// KeyID gives the ID of the key's public half (SPEC 2.2). It is not secret.
//
//	key.KeyID() // for example "njqwrd5z7c3fhqdz"
func (k SecretKey) KeyID() string { return k.keyID }

// Bytes gives a copy of the secret bytes: Ed25519, the 32-byte seed; P-256, the private scalar, 32 bytes,
// big-endian. Read them only to use them; never print or log them.
//
//	seed := key.Bytes()
func (k SecretKey) Bytes() []byte {
	if k.material == nil {
		return nil
	}
	return append([]byte(nil), k.material.bytes()...)
}

// String gives "SecretKey(<role>, <algorithm>, <key ID>)": never the key.
//
//	fmt.Println(key) // SecretKey(live, ed25519, njqwrd5z7c3fhqdz)
func (k SecretKey) String() string {
	return fmt.Sprintf("SecretKey(%s, %s, %s)", k.role, k.algorithm, k.keyID)
}

// GoString is what %#v shows: the same as String.
//
//	fmt.Printf("%#v", key) // SecretKey(live, ed25519, njqwrd5z7c3fhqdz)
func (k SecretKey) GoString() string { return k.String() }

// Format makes every fmt verb (%v, %+v, %#v, %s, %x, %q…) show String, so no verb can print the bytes.
//
//	fmt.Sprintf("%x", key) // SecretKey(live, ed25519, njqwrd5z7c3fhqdz)
func (k SecretKey) Format(state fmt.State, _ rune) {
	_, _ = io.WriteString(state, k.String())
}

// MarshalJSON writes {"algorithm", "key_id", "role"}: never the key.
//
//	data, _ := json.Marshal(key) // {"algorithm":"ed25519","key_id":"njqwrd5z7c3fhqdz","role":"live"}
func (k SecretKey) MarshalJSON() ([]byte, error) {
	return json.Marshal(map[string]string{"role": string(k.role), "algorithm": string(k.algorithm), "key_id": k.keyID})
}

// keyText is how a key's text is read: the kind, the role and the base32 body. ASCII only.
var keyText = regexp.MustCompile(`^cg(sk|pk)_(live|backup|test)_([a-z2-7]+)$`)

// keyChecksum is the first 4 bytes of SHA-256(prefix ‖ algorithm byte ‖ key bytes) (SPEC 2.1).
func keyChecksum(prefix string, algorithm byte, key []byte) []byte {
	return SHA256([]byte(prefix), []byte{algorithm}, key)[:checksumLength]
}

// formatKey writes `cg<kind>_<role>_<base32 body>`.
func formatKey(kind string, role KeyRole, algorithm KeyAlgorithm, key []byte) string {
	prefix := "cg" + kind + "_" + string(role) + "_"
	id := algorithmID[algorithm]
	body := make([]byte, 0, 1+len(key)+checksumLength)
	body = append(body, id)
	body = append(body, key...)
	body = append(body, keyChecksum(prefix, id, key)...)
	return prefix + Base32Encode(body)
}

// parsedKey is what parseKeyText reads out of a key's text.
type parsedKey struct {
	role      KeyRole
	algorithm KeyAlgorithm
	bytes     []byte
}

// parseKeyText reads `cg<kind>_<role>_…`, with the checks of SPEC 2.1 in their order.
func parseKeyText(text string, kind string) (parsedKey, error) {
	what := "public"
	if kind == "sk" {
		what = "secret"
	}
	match := keyText.FindStringSubmatch(text)
	if match == nil {
		return parsedKey{}, &KeyError{Code: KeyNotAKey, Message: fmt.Sprintf(`Not a Clikgate signing key: a %s key starts with "cg%s" and then "_live_", "_backup_" or "_test_".`, what, kind)}
	}
	if match[1] != kind {
		if kind == "sk" {
			return parsedKey{}, &KeyError{Code: KeySecretKeyExpected, Message: "This is a public key (cgpk_). A secret key (cgsk_) is needed here."}
		}
		return parsedKey{}, &KeyError{Code: KeyPublicKeyExpected, Message: "This is a secret key (cgsk_). Use the public key (cgpk_) here, and keep the secret key out of it."}
	}
	role := KeyRole(match[2])
	body, ok := Base32Decode(match[3])
	if !ok || len(body) < 1+checksumLength {
		return parsedKey{}, &KeyError{Code: KeyInvalidEncoding, Message: fmt.Sprintf("The %s key isn't complete or has a character changed.", what)}
	}
	id := body[0]
	key := body[1 : len(body)-checksumLength]
	expected := keyChecksum("cg"+kind+"_"+string(role)+"_", id, key)
	// The checksum also covers the prefix, so a key can't be relabelled from test to live by hand
	if !ConstantTimeEqual(expected, body[len(body)-checksumLength:]) {
		return parsedKey{}, &KeyError{Code: KeyInvalidChecksum, Message: fmt.Sprintf("The %s key has a typing or copying mistake in it (its checksum doesn't match).", what)}
	}
	algorithm, known := algorithmByID[id]
	if !known {
		return parsedKey{}, &KeyError{Code: KeyUnknownAlgorithm, Message: fmt.Sprintf("The %s key uses an algorithm this version doesn't know. Update the Clikgate SDK.", what)}
	}
	lengths := publicLength
	if kind == "sk" {
		lengths = secretLength
	}
	if len(key) != lengths[algorithm] {
		return parsedKey{}, &KeyError{Code: KeyInvalidLength, Message: fmt.Sprintf("The %s key has the wrong length for its algorithm.", what)}
	}
	return parsedKey{role: role, algorithm: algorithm, bytes: append([]byte(nil), key...)}, nil
}

// KeyID gives the key ID of a public key: the first 10 bytes of SHA-256(algorithm byte ‖ public key bytes), in
// base32 (SPEC 2.2).
//
//	id := KeyID(Ed25519, publicBytes) // 16 characters
func KeyID(algorithm KeyAlgorithm, publicBytes []byte) string {
	return Base32Encode(SHA256([]byte{algorithmID[algorithm]}, publicBytes)[:keyIDLength])
}

// p256SPKIPrefix makes a SubjectPublicKeyInfo (SPKI) in DER out of X ‖ Y, as the reference does.
var (
	p256SPKIPrefix = []byte{0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04}
)

func invalidPublicKey() error {
	return &KeyError{Code: KeyInvalidKeyMaterial, Message: "The public key is not a valid key for its algorithm."}
}

// p256PublicKey makes the crypto/ecdsa key for X ‖ Y. It fails with KeyError invalid_key when the point isn't on
// the curve. (The DER route is the one Go 1.22 offers without touching the big-number fields of ecdsa.PublicKey.)
func p256PublicKey(bytes []byte) (*ecdsa.PublicKey, error) {
	if len(bytes) != 64 {
		return nil, invalidPublicKey()
	}
	// crypto/ecdh checks that the point is on the curve and isn't the point at infinity
	if _, err := ecdh.P256().NewPublicKey(append([]byte{0x04}, bytes...)); err != nil {
		return nil, invalidPublicKey()
	}
	der := append(append([]byte(nil), p256SPKIPrefix...), bytes...)
	parsed, err := x509.ParsePKIXPublicKey(der)
	if err != nil {
		return nil, invalidPublicKey()
	}
	key, ok := parsed.(*ecdsa.PublicKey)
	if !ok {
		return nil, invalidPublicKey()
	}
	return key, nil
}

// MakePublicKey builds a public key from its parts. It fails with a *KeyError when the bytes can't be a key of
// that algorithm (the wrong length, or a P-256 point that isn't on the curve).
//
//	key, err := MakePublicKey(KeyRoleLive, Ed25519, publicBytes)
//	key.Text // "cgpk_live_…"
func MakePublicKey(role KeyRole, algorithm KeyAlgorithm, bytes []byte) (PublicKey, error) {
	length, known := publicLength[algorithm]
	if !known {
		return PublicKey{}, &KeyError{Code: KeyUnknownAlgorithm, Message: "The public key uses an algorithm this version doesn't know. Update the Clikgate SDK."}
	}
	if len(bytes) != length {
		return PublicKey{}, &KeyError{Code: KeyInvalidLength, Message: "The public key has the wrong length for its algorithm."}
	}
	if algorithm == P256 {
		if _, err := p256PublicKey(bytes); err != nil {
			return PublicKey{}, err
		}
	}
	copied := append([]byte(nil), bytes...)
	return PublicKey{Role: role, Algorithm: algorithm, Bytes: copied, KeyID: KeyID(algorithm, copied), Text: formatKey("pk", role, algorithm, copied)}, nil
}

// ParsePublicKey reads `cgpk_<role>_…`. It fails with a *KeyError (SPEC 2.1).
//
//	key, err := ParsePublicKey("cgpk_live_…")
func ParsePublicKey(text string) (PublicKey, error) {
	parsed, err := parseKeyText(text, "pk")
	if err != nil {
		return PublicKey{}, err
	}
	return MakePublicKey(parsed.role, parsed.algorithm, parsed.bytes)
}

// checkSecret checks the length of a secret key, and that a P-256 scalar is from 1 to n - 1.
func checkSecret(algorithm KeyAlgorithm, bytes []byte) error {
	length, known := secretLength[algorithm]
	if !known {
		return &KeyError{Code: KeyUnknownAlgorithm, Message: "The secret key uses an algorithm this version doesn't know. Update the Clikgate SDK."}
	}
	if len(bytes) != length {
		return &KeyError{Code: KeyInvalidLength, Message: "The secret key has the wrong length for its algorithm."}
	}
	if algorithm == P256 {
		scalar := new(big.Int).SetBytes(bytes)
		if scalar.Sign() == 0 || scalar.Cmp(p256Order) >= 0 {
			return &KeyError{Code: KeyInvalidKeyMaterial, Message: "The secret key is not a valid key for its algorithm."}
		}
	}
	return nil
}

// publicBytesOf gives the public key bytes of a checked secret key.
func publicBytesOf(algorithm KeyAlgorithm, secret []byte) ([]byte, error) {
	if algorithm == Ed25519 {
		public, _ := ed25519.NewKeyFromSeed(secret).Public().(ed25519.PublicKey)
		return []byte(public), nil
	}
	private, err := ecdh.P256().NewPrivateKey(secret)
	if err != nil {
		return nil, &KeyError{Code: KeyInvalidKeyMaterial, Message: "The secret key is not a valid key for its algorithm."}
	}
	// The uncompressed point is 0x04, X, Y; the key bytes leave out the 0x04
	return private.PublicKey().Bytes()[1:], nil
}

// MakeSecretKey builds a secret key from its parts. It fails with a *KeyError; the message never contains the key.
//
//	key, err := MakeSecretKey(KeyRoleLive, Ed25519, seed)
func MakeSecretKey(role KeyRole, algorithm KeyAlgorithm, bytes []byte) (*SecretKey, error) {
	if err := checkSecret(algorithm, bytes); err != nil {
		return nil, err
	}
	public, err := publicBytesOf(algorithm, bytes)
	if err != nil {
		return nil, err
	}
	return &SecretKey{
		role:      role,
		algorithm: algorithm,
		keyID:     KeyID(algorithm, public),
		material:  sealMaterial(bytes),
	}, nil
}

// ParseSecretKey reads `cgsk_<role>_…`. It fails with a *KeyError (SPEC 2.1); the message never contains the key.
//
//	key, err := ParseSecretKey(os.Getenv("CLIKGATE_SIGNING_KEY"))
func ParseSecretKey(text string) (*SecretKey, error) {
	parsed, err := parseKeyText(text, "sk")
	if err != nil {
		return nil, err
	}
	return MakeSecretKey(parsed.role, parsed.algorithm, parsed.bytes)
}

// FormatSecretKey writes a secret key as text, `cgsk_<role>_…`. Treat the result as the key itself.
//
//	text, err := FormatSecretKey(key)
func FormatSecretKey(key *SecretKey) (string, error) {
	if key == nil || key.material == nil {
		return "", errors.New("no secret key")
	}
	if err := checkSecret(key.algorithm, key.material.bytes()); err != nil {
		return "", err
	}
	return formatKey("sk", key.role, key.algorithm, key.material.bytes()), nil
}

// PublicKeyOf gives the public half of a secret key, with the same role.
//
//	public, err := PublicKeyOf(key)
//	public.Text // "cgpk_live_…"
func PublicKeyOf(key *SecretKey) (PublicKey, error) {
	if key == nil || key.material == nil {
		return PublicKey{}, errors.New("no secret key")
	}
	if err := checkSecret(key.algorithm, key.material.bytes()); err != nil {
		return PublicKey{}, err
	}
	public, err := publicBytesOf(key.algorithm, key.material.bytes())
	if err != nil {
		return PublicKey{}, err
	}
	return MakePublicKey(key.role, key.algorithm, public)
}

// LowS gives the form of an ECDSA P-256 signature (R then S, 64 bytes) that signers write: of the two valid forms,
// the one with the smaller S (SPEC 3). A signature already in that form comes back as it is.
//
//	written, err := LowS(signature)
func LowS(signature []byte) ([]byte, error) {
	if len(signature) != 64 {
		return nil, &KeyError{Code: KeyInvalidLength, Message: "An ECDSA P-256 signature is 64 bytes."}
	}
	s := new(big.Int).SetBytes(signature[32:])
	half := new(big.Int).Rsh(p256Order, 1)
	if s.Cmp(half) <= 0 {
		return signature, nil
	}
	out := append([]byte(nil), signature...)
	new(big.Int).Sub(p256Order, s).FillBytes(out[32:])
	return out, nil
}

// SigningKey signs with one key: a secret key held in memory, or a key that stays inside a key vault.
type SigningKey interface {
	// PublicKey gives the key's public half.
	PublicKey() PublicKey
	// Source says where the key lives, for the start-up line: "secret key", "gcp-kms", "aws-kms", "azure-kv".
	// Never the key.
	Source() string
	// Sign takes the signing input (SPEC 3) and returns the 64-byte signature: Ed25519 over the input, or ECDSA
	// P-256 over its SHA-256 as R then S, with the smaller S. A key in a vault calls the vault, so ctx bounds it.
	Sign(ctx context.Context, input []byte) ([]byte, error)
}

// localKey is the SigningKey for a secret key in memory. The key material sits behind pointers, so printing a
// localKey through reflection shows addresses, never key bytes; String and Format also show only the key ID.
type localKey struct {
	publicKey PublicKey
	ed        *ed25519.PrivateKey
	ec        *ecdsa.PrivateKey
}

// LocalSigningKey makes the SigningKey for a secret key held in memory.
//
//	signer, err := LocalSigningKey(key)
//	signature, err := signer.Sign(ctx, SigningInput(PurposeInAppMessage, signer.PublicKey().KeyID, document))
func LocalSigningKey(key *SecretKey) (SigningKey, error) {
	public, err := PublicKeyOf(key)
	if err != nil {
		return nil, err
	}
	out := &localKey{publicKey: public}
	if key.algorithm == Ed25519 {
		private := ed25519.NewKeyFromSeed(key.material.bytes())
		out.ed = &private
		return out, nil
	}
	private, err := p256PrivateKey(key.material.bytes())
	if err != nil {
		return nil, err
	}
	out.ec = private
	return out, nil
}

// p256PrivateKey makes the crypto/ecdsa key for a scalar, through its SEC 1 DER form (RFC 5915) without the public
// point, which crypto/x509 then works out. This is the way Go 1.22 offers without setting big-number fields.
func p256PrivateKey(scalar []byte) (*ecdsa.PrivateKey, error) {
	der := []byte{0x30, 0x31, 0x02, 0x01, 0x01, 0x04, 0x20}
	der = append(der, scalar...)
	der = append(der, 0xa0, 0x0a, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07)
	private, err := x509.ParseECPrivateKey(der)
	if err != nil {
		return nil, &KeyError{Code: KeyInvalidKeyMaterial, Message: "The secret key is not a valid key for its algorithm."}
	}
	return private, nil
}

func (k *localKey) PublicKey() PublicKey { return k.publicKey }

func (k *localKey) Source() string { return "secret key" }

func (k *localKey) Sign(_ context.Context, input []byte) ([]byte, error) {
	if k.ed != nil {
		return ed25519.Sign(*k.ed, input), nil
	}
	r, s, err := ecdsa.Sign(rand.Reader, k.ec, SHA256(input))
	if err != nil {
		return nil, err
	}
	raw := make([]byte, 64)
	r.FillBytes(raw[:32])
	s.FillBytes(raw[32:])
	return LowS(raw)
}

// String shows where the key lives and its key ID only.
func (k *localKey) String() string {
	return fmt.Sprintf("SigningKey(secret key, %s)", k.publicKey.KeyID)
}

// GoString is what %#v shows: the same as String.
func (k *localKey) GoString() string { return k.String() }

// Format makes every fmt verb show String.
func (k *localKey) Format(state fmt.State, _ rune) {
	_, _ = io.WriteString(state, k.String())
}

// MarshalJSON writes the key ID and the source only.
func (k *localKey) MarshalJSON() ([]byte, error) {
	return json.Marshal(map[string]string{"source": "secret key", "key_id": k.publicKey.KeyID})
}
