// Package sigcore is the core of Clikgate message signing: the parts that every signer and every check of a
// signature share, with no network and no settings.
//
// It holds:
//
//   - byte and text helpers (base32, base64url, hex, SHA-256, a constant-time comparison);
//   - canonical JSON, the one byte form of every signed document, with its writer and its strict reader;
//   - a JSON reader "by value" for requests, where Go's encoding/json would answer differently from the reference;
//   - signing keys as text (cgsk_… and cgpk_…), key IDs and roles;
//   - signatures: what exactly a key signs, and how a signature is checked;
//   - the documents that get signed (message documents, revocation notices, setup checks);
//   - what the key vault adapters share: reading a key vault reference, a public key as a vault returns it, and an
//     ECDSA answer in DER.
//
// Everything here is a port of the reference implementation in TypeScript (server/signing/src in this repo), and
// behaves exactly as it does: the vector files in server/conformance/vectors/signing are run against it in the
// tests of this package. The specification is server/signing/SPEC.md; section numbers in comments refer to it.
//
// The package is internal: only the signing packages of this module can import it.
package sigcore
