// Signatures (SPEC.md, "Signatures"): what exactly is signed, and how a signature is checked.
//
// A key never signs a document directly. It signs a short "signing input" that names the purpose, the key and the
// SHA-256 of the document. The input is about 120 bytes whatever the document's size, so it fits every key vault,
// and a vault only ever sees a digest, never message content.
import { verify as cryptoVerify } from 'node:crypto';
import { base64UrlDecode, base64UrlEncode, hexEncode, sha256, utf8 } from './bytes.js';
import { publicKeyObject, type PublicKey, type SigningKey } from './keys.js';

/**
 * What a signature is for. A signature made for one purpose never verifies for another.
 * - `inapp-message`: a message document, checked by the app.
 * - `revocation`: a revocation notice, made with a backup key and checked by the app.
 * - `approval`: an approval link or decision of the organisation's own signer, checked only by that signer.
 * - `setup-check`: the answer to "Check my setup".
 */
export type SignaturePurpose = 'inapp-message' | 'revocation' | 'approval' | 'setup-check' | 'inapp-settings' | 'withdrawal';

export const SIGNATURE_PURPOSES: readonly SignaturePurpose[] = ['inapp-message', 'revocation', 'approval', 'setup-check', 'inapp-settings', 'withdrawal'];

/** A signature as it travels: the ID of the key that made it and the 64 signature bytes in base64url. */
export interface Signature {
  kid: string;
  sig: string;
}

const HEADER = 'clikgate-signature-v1';

/**
 * The bytes a key signs for a document:
 *
 *     clikgate-signature-v1 LF <purpose> LF <key ID> LF <SHA-256 of the document, 64 lowercase hex> LF
 */
export function signingInput(purpose: SignaturePurpose, keyId: string, document: Uint8Array): Uint8Array {
  return utf8(`${HEADER}\n${purpose}\n${keyId}\n${hexEncode(sha256(document))}\n`);
}

/** Signs a document for a purpose. */
export async function signDocument(key: SigningKey, purpose: SignaturePurpose, document: Uint8Array): Promise<Signature> {
  const input = signingInput(purpose, key.publicKey.keyId, document);
  const bytes = await key.sign(input);
  if (bytes.length !== 64) throw new Error('the key returned a signature that is not 64 bytes');
  // A key (a vault, above all) that answers with something else must never reach a phone as "signed"
  if (!verifyBytes(key.publicKey, input, bytes)) throw new Error('the key returned a signature that does not verify with its own public key');
  return { kid: key.publicKey.keyId, sig: base64UrlEncode(bytes) };
}

function verifyBytes(key: PublicKey, input: Uint8Array, signature: Uint8Array): boolean {
  if (signature.length !== 64) return false;
  try {
    const object = publicKeyObject(key.algorithm, key.bytes);
    if (key.algorithm === 'ed25519') return cryptoVerify(null, input, object, signature);
    return cryptoVerify('sha256', input, { key: object, dsaEncoding: 'ieee-p1363' }, signature);
  } catch {
    return false;
  }
}

/**
 * True only when `signature` is this key's signature of `document` for `purpose`. The key ID in the signature must
 * be the key's own. Never throws.
 */
export function verifyDocument(key: PublicKey, purpose: SignaturePurpose, document: Uint8Array, signature: Signature): boolean {
  if (typeof signature?.kid !== 'string' || typeof signature?.sig !== 'string' || signature.kid !== key.keyId) return false;
  const bytes = base64UrlDecode(signature.sig);
  if (bytes === null) return false;
  return verifyBytes(key, signingInput(purpose, key.keyId, document), bytes);
}

/**
 * An ECDSA signature from its DER form (a SEQUENCE of two INTEGERs, as key vaults return it) to R then S, 32 bytes
 * each. Strict DER only; null for anything else.
 */
export function ecdsaDerToRaw(der: Uint8Array): Uint8Array | null {
  // 0x30 len 0x02 len R 0x02 len S, every length in one byte (a P-256 signature is at most 72 bytes)
  if (der.length < 8 || der.length > 72 || der[0] !== 0x30 || der[1] !== der.length - 2) return null;
  const out = new Uint8Array(64);
  let at = 2;
  for (let part = 0; part < 2; part += 1) {
    if (der[at] !== 0x02) return null;
    const length = der[at + 1];
    if (length === undefined || length < 1 || length > 33 || at + 2 + length > der.length) return null;
    let value = der.subarray(at + 2, at + 2 + length);
    const first = value[0] as number;
    // Not negative, and no leading zero byte unless the next byte needs it
    if (first >= 0x80) return null;
    if (first === 0 && length > 1) {
      if ((value[1] as number) < 0x80) return null;
      value = value.subarray(1);
    }
    if (value.length > 32) return null;
    out.set(value, part * 32 + 32 - value.length);
    at += 2 + length;
  }
  return at === der.length ? out : null;
}

/** R then S (64 bytes) to the DER form some platforms verify with. */
export function ecdsaRawToDer(raw: Uint8Array): Uint8Array {
  if (raw.length !== 64) throw new Error('an ECDSA P-256 signature is 64 bytes');
  const integer = (bytes: Uint8Array): Uint8Array => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
    const trimmed = bytes.subarray(start);
    const pad = (trimmed[0] as number) >= 0x80 ? 1 : 0;
    const out = new Uint8Array(2 + pad + trimmed.length);
    out[0] = 0x02;
    out[1] = pad + trimmed.length;
    out.set(trimmed, 2 + pad);
    return out;
  };
  const r = integer(raw.subarray(0, 32));
  const s = integer(raw.subarray(32));
  const out = new Uint8Array(2 + r.length + s.length);
  out[0] = 0x30;
  out[1] = r.length + s.length;
  out.set(r, 2);
  out.set(s, 2 + r.length);
  return out;
}
