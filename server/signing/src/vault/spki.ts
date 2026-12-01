// Public keys as key vaults return them (a SubjectPublicKeyInfo structure, in DER or PEM), to the raw bytes of
// SPEC.md "Keys".
import { createPublicKey } from 'node:crypto';
import type { KeyAlgorithm } from '../keys.js';

export interface RawPublicKey {
  algorithm: KeyAlgorithm;
  bytes: Uint8Array;
}

/** Reads an Ed25519 or P-256 public key from DER bytes or PEM text. Throws for any other key. */
export function readSpki(key: Uint8Array | string): RawPublicKey {
  const object = typeof key === 'string' ? createPublicKey(key) : createPublicKey({ key: Buffer.from(key), format: 'der', type: 'spki' });
  const jwk = object.export({ format: 'jwk' });
  const bytes = (text: string | undefined): Uint8Array => new Uint8Array(Buffer.from(text ?? '', 'base64url'));
  if (jwk.kty === 'OKP' && jwk.crv === 'Ed25519') return { algorithm: 'ed25519', bytes: bytes(jwk.x) };
  if (jwk.kty === 'EC' && jwk.crv === 'P-256') {
    const out = new Uint8Array(64);
    // Coordinates are 32 bytes each; a shorter encoding is padded on the left
    const x = bytes(jwk.x);
    const y = bytes(jwk.y);
    out.set(x, 32 - x.length);
    out.set(y, 64 - y.length);
    return { algorithm: 'p256', bytes: out };
  }
  throw new Error('the key vault key is not an Ed25519 or P-256 signing key');
}
