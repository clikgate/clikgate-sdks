package sigcore

// Port of signing/src/signature.ts: signatures (SPEC 3), what exactly is signed and how a signature is checked,
// plus the ECDSA conversions between DER (as key vaults answer) and R ‖ S (as signatures travel).
//
// A key never signs a document directly. It signs a short "signing input" that names the purpose, the key and the
// SHA-256 of the document. The input is about 120 bytes whatever the document's size, so it fits every key vault,
// and a vault only ever sees a digest, never message content.

import (
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"errors"
	"math/big"
)

// SignaturePurpose says what a signature is for. A signature made for one purpose never verifies for another.
type SignaturePurpose string

// The six purposes (SPEC 3).
const (
	// PurposeInAppMessage is for a message document, checked by the app.
	PurposeInAppMessage SignaturePurpose = "inapp-message"
	// PurposeRevocation is for a revocation notice, made with a backup key and checked by the app.
	PurposeRevocation SignaturePurpose = "revocation"
	// PurposeApproval is for an approval link or decision of the organisation's own signer, checked only by it.
	PurposeApproval SignaturePurpose = "approval"
	// PurposeSetupCheck is for the answer to "Check my setup".
	PurposeSetupCheck SignaturePurpose = "setup-check"
	// PurposeInAppSettings is for the organisation's signed delivery settings, checked by the app.
	PurposeInAppSettings SignaturePurpose = "inapp-settings"
	// PurposeWithdrawal is for a withdrawal notice, checked by the app.
	PurposeWithdrawal SignaturePurpose = "withdrawal"
)

// SignaturePurposes lists the six purposes.
//
//	for _, purpose := range SignaturePurposes { … }
var SignaturePurposes = []SignaturePurpose{PurposeInAppMessage, PurposeRevocation, PurposeApproval, PurposeSetupCheck, PurposeInAppSettings, PurposeWithdrawal}

// Signature is a signature as it travels: the ID of the key that made it and the 64 signature bytes in base64url.
type Signature struct {
	// KID is the key ID of the key that made the signature.
	KID string `json:"kid"`
	// Sig is the 64 signature bytes in base64url without padding.
	Sig string `json:"sig"`
}

const signatureHeader = "clikgate-signature-v1"

// SigningInput gives the bytes a key signs for a document (SPEC 3):
//
//	clikgate-signature-v1 LF <purpose> LF <key ID> LF <SHA-256 of the document, 64 lowercase hex> LF
//
// For example:
//
//	input := SigningInput(PurposeInAppMessage, key.KeyID, document)
func SigningInput(purpose SignaturePurpose, keyID string, document []byte) []byte {
	return []byte(signatureHeader + "\n" + string(purpose) + "\n" + keyID + "\n" + HexEncode(SHA256(document)) + "\n")
}

// SignDocument signs a document for a purpose. Every signature is checked with the key's own public half before it
// is returned (SPEC 3), so a key (a vault, above all) that answers with something else never reaches a phone as
// "signed".
//
//	signature, err := SignDocument(ctx, signer, PurposeInAppMessage, []byte(documentText))
func SignDocument(ctx context.Context, key SigningKey, purpose SignaturePurpose, document []byte) (Signature, error) {
	public := key.PublicKey()
	input := SigningInput(purpose, public.KeyID, document)
	bytes, err := key.Sign(ctx, input)
	if err != nil {
		return Signature{}, err
	}
	if len(bytes) != 64 {
		return Signature{}, errors.New("the key returned a signature that is not 64 bytes")
	}
	if !verifyBytes(public, input, bytes) {
		return Signature{}, errors.New("the key returned a signature that does not verify with its own public key")
	}
	return Signature{KID: public.KeyID, Sig: Base64URLEncode(bytes)}, nil
}

// verifyBytes checks 64 signature bytes over a signing input. It never panics.
func verifyBytes(key PublicKey, input []byte, signature []byte) bool {
	if len(signature) != 64 {
		return false
	}
	switch key.Algorithm {
	case Ed25519:
		if len(key.Bytes) != ed25519.PublicKeySize {
			return false
		}
		return ed25519.Verify(ed25519.PublicKey(key.Bytes), input, signature)
	case P256:
		public, err := p256PublicKey(key.Bytes)
		if err != nil {
			return false
		}
		// Both forms (smaller and larger S) are accepted, as SPEC 3 asks of a verifier
		r := new(big.Int).SetBytes(signature[:32])
		s := new(big.Int).SetBytes(signature[32:])
		return ecdsa.Verify(public, SHA256(input), r, s)
	}
	return false
}

// VerifyDocument reports whether signature is this key's signature of document for purpose. The key ID in the
// signature must be the key's own. It never panics and never returns an error: anything wrong is false.
//
//	if VerifyDocument(trusted, PurposeRevocation, []byte(notice), signature) { … }
func VerifyDocument(key PublicKey, purpose SignaturePurpose, document []byte, signature Signature) bool {
	if signature.KID != key.KeyID {
		return false
	}
	bytes, ok := Base64URLDecode(signature.Sig)
	if !ok {
		return false
	}
	return verifyBytes(key, SigningInput(purpose, key.KeyID, document), bytes)
}

// ECDSADERToRaw turns an ECDSA signature from its DER form (a SEQUENCE of two INTEGERs, as key vaults return it)
// into R then S, 32 bytes each. Only strict DER is read (SPEC 16): every length in one byte, each integer not
// negative and in its shortest form, at most 32 bytes once a leading zero is taken off, and nothing after it. It
// returns nil for anything else.
//
//	raw := ECDSADERToRaw(der) // 64 bytes, or nil
func ECDSADERToRaw(der []byte) []byte {
	// 0x30 len 0x02 len R 0x02 len S, every length in one byte (a P-256 signature is at most 72 bytes)
	if len(der) < 8 || len(der) > 72 || der[0] != 0x30 || int(der[1]) != len(der)-2 {
		return nil
	}
	out := make([]byte, 64)
	at := 2
	for part := 0; part < 2; part++ {
		if at+1 >= len(der) || der[at] != 0x02 {
			return nil
		}
		length := int(der[at+1])
		if length < 1 || length > 33 || at+2+length > len(der) {
			return nil
		}
		value := der[at+2 : at+2+length]
		// Not negative, and no leading zero byte unless the next byte needs it
		if value[0] >= 0x80 {
			return nil
		}
		if value[0] == 0 && length > 1 {
			if value[1] < 0x80 {
				return nil
			}
			value = value[1:]
		}
		if len(value) > 32 {
			return nil
		}
		copy(out[part*32+32-len(value):], value)
		at += 2 + length
	}
	if at != len(der) {
		return nil
	}
	return out
}

// ECDSARawToDER turns R then S (64 bytes) into the DER form some platforms verify with.
//
//	der, err := ECDSARawToDER(raw)
func ECDSARawToDER(raw []byte) ([]byte, error) {
	if len(raw) != 64 {
		return nil, errors.New("an ECDSA P-256 signature is 64 bytes")
	}
	integer := func(bytes []byte) []byte {
		start := 0
		for start < len(bytes)-1 && bytes[start] == 0 {
			start++
		}
		trimmed := bytes[start:]
		// A first byte of 0x80 or more would read as negative: a zero byte goes in front
		out := []byte{0x02, 0}
		if trimmed[0] >= 0x80 {
			out = append(out, 0)
		}
		out = append(out, trimmed...)
		out[1] = byte(len(out) - 2)
		return out
	}
	r := integer(raw[:32])
	s := integer(raw[32:])
	out := []byte{0x30, byte(len(r) + len(s))}
	out = append(out, r...)
	return append(out, s...), nil
}
