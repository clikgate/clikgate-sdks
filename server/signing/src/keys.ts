// Signing keys as text (SPEC.md, "Keys"): `cgsk_<role>_…` for a secret key, `cgpk_<role>_…` for a public key,
// each with its algorithm and a checksum inside, plus the key ID every signature names.
import { createECDH, createPrivateKey, createPublicKey, sign as cryptoSign, type KeyObject } from 'node:crypto';
import { base32Decode, base32Encode, concat, constantTimeEqual, sha256, utf8 } from './bytes.js';

/** What a key is for: `live` and `backup` sign Live messages, `test` signs Test messages. */
export type KeyRole = 'live' | 'backup' | 'test';
/** `ed25519`: Ed25519 (RFC 8032). `p256`: ECDSA on NIST P-256 with SHA-256. */
export type KeyAlgorithm = 'ed25519' | 'p256';

export const KEY_ROLES: readonly KeyRole[] = ['live', 'backup', 'test'];
const ALGORITHM_ID: Record<KeyAlgorithm, number> = { ed25519: 1, p256: 2 };
const ALGORITHM_BY_ID: Record<number, KeyAlgorithm> = { 1: 'ed25519', 2: 'p256' };
const SECRET_BYTES: Record<KeyAlgorithm, number> = { ed25519: 32, p256: 32 };
const PUBLIC_BYTES: Record<KeyAlgorithm, number> = { ed25519: 32, p256: 64 };
const CHECKSUM_BYTES = 4;
const KEY_ID_BYTES = 10;

/** The order of the P-256 group. */
export const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

export type KeyErrorCode =
  | 'not_a_key'
  | 'secret_key_expected'
  | 'public_key_expected'
  | 'invalid_encoding'
  | 'invalid_checksum'
  | 'unknown_algorithm'
  | 'invalid_length'
  | 'invalid_key';

/** A key that can't be read. The message never contains the key. */
export class KeyError extends Error {
  readonly code: KeyErrorCode;

  constructor(code: KeyErrorCode, message: string) {
    super(message);
    this.name = 'KeyError';
    this.code = code;
  }
}

export interface PublicKey {
  readonly role: KeyRole;
  readonly algorithm: KeyAlgorithm;
  /** Ed25519: the 32-byte public key. P-256: X then Y, 32 bytes each, big-endian. */
  readonly bytes: Uint8Array;
  /** The key ID: 16 characters, the same for this key whatever its role. */
  readonly keyId: string;
  /** `cgpk_<role>_…` */
  readonly text: string;
}

export interface SecretKey {
  readonly role: KeyRole;
  readonly algorithm: KeyAlgorithm;
  /**
   * Ed25519: the 32-byte seed. P-256: the private scalar, 32 bytes, big-endian. Read it only to use it: it is not
   * part of what the key looks like when it is printed, logged or turned into JSON.
   */
  readonly bytes: Uint8Array;
}

// The bytes of every secret key, kept beside the key object and never on it, so that nothing that walks an
// object's properties (JSON, a logger, a debugger's print, an error reporter) can come across them
const SECRET_BYTES_OF = new WeakMap<object, Uint8Array>();
const INSPECT = Symbol.for('nodejs.util.inspect.custom');

function secretKey(role: KeyRole, algorithm: KeyAlgorithm, bytes: Uint8Array): SecretKey {
  const shown = `SecretKey(${role}, ${algorithm})`;
  const key = { role, algorithm } as SecretKey;
  SECRET_BYTES_OF.set(key, new Uint8Array(bytes));
  Object.defineProperties(key, {
    bytes: { get: () => SECRET_BYTES_OF.get(key) as Uint8Array, enumerable: false },
    toJSON: { value: () => ({ role, algorithm }), enumerable: false },
    toString: { value: () => shown, enumerable: false },
    [INSPECT]: { value: () => shown, enumerable: false },
  });
  return Object.freeze(key);
}

const TEXT = /^cg(sk|pk)_(live|backup|test)_([a-z2-7]+)$/;

function checksum(prefix: string, algorithm: number, key: Uint8Array): Uint8Array {
  return sha256(utf8(prefix), Uint8Array.of(algorithm), key).subarray(0, CHECKSUM_BYTES);
}

function format(kind: 'sk' | 'pk', role: KeyRole, algorithm: KeyAlgorithm, key: Uint8Array): string {
  const prefix = `cg${kind}_${role}_`;
  const id = ALGORITHM_ID[algorithm];
  return prefix + base32Encode(concat(Uint8Array.of(id), key, checksum(prefix, id, key)));
}

function parse(text: string, kind: 'sk' | 'pk'): { role: KeyRole; algorithm: KeyAlgorithm; bytes: Uint8Array } {
  const what = kind === 'sk' ? 'secret' : 'public';
  const match = TEXT.exec(text);
  if (match === null) {
    throw new KeyError('not_a_key', `Not a Clikgate signing key: a ${what} key starts with "cg${kind}" and then "_live_", "_backup_" or "_test_".`);
  }
  if (match[1] !== kind) {
    throw new KeyError(
      kind === 'sk' ? 'secret_key_expected' : 'public_key_expected',
      kind === 'sk' ? 'This is a public key (cgpk_). A secret key (cgsk_) is needed here.' : 'This is a secret key (cgsk_). Use the public key (cgpk_) here, and keep the secret key out of it.',
    );
  }
  const role = match[2] as KeyRole;
  const body = base32Decode(match[3] as string);
  if (body === null || body.length < 1 + CHECKSUM_BYTES) throw new KeyError('invalid_encoding', `The ${what} key isn't complete or has a character changed.`);
  const id = body[0] as number;
  const key = body.subarray(1, body.length - CHECKSUM_BYTES);
  const expected = checksum(`cg${kind}_${role}_`, id, key);
  // The checksum also covers the prefix, so a key can't be relabelled from test to live by hand
  if (!constantTimeEqual(expected, body.subarray(body.length - CHECKSUM_BYTES))) {
    throw new KeyError('invalid_checksum', `The ${what} key has a typing or copying mistake in it (its checksum doesn't match).`);
  }
  const algorithm = ALGORITHM_BY_ID[id];
  if (algorithm === undefined) throw new KeyError('unknown_algorithm', `The ${what} key uses an algorithm this version doesn't know. Update the Clikgate SDK.`);
  if (key.length !== (kind === 'sk' ? SECRET_BYTES : PUBLIC_BYTES)[algorithm]) throw new KeyError('invalid_length', `The ${what} key has the wrong length for its algorithm.`);
  return { role, algorithm, bytes: new Uint8Array(key) };
}

/** The key ID of a public key: the first 10 bytes of SHA-256(algorithm byte, public key bytes), in base32. */
export function keyId(algorithm: KeyAlgorithm, publicBytes: Uint8Array): string {
  return base32Encode(sha256(Uint8Array.of(ALGORITHM_ID[algorithm]), publicBytes).subarray(0, KEY_ID_BYTES));
}

const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const ED25519_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
const P256_SPKI = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d03010703420004', 'hex');

/** The node:crypto key for a public key. Throws {@link KeyError} `invalid_key` when a P-256 point isn't on the curve. */
export function publicKeyObject(algorithm: KeyAlgorithm, bytes: Uint8Array): KeyObject {
  try {
    const der = Buffer.concat([algorithm === 'ed25519' ? ED25519_SPKI : P256_SPKI, bytes]);
    return createPublicKey({ key: der, format: 'der', type: 'spki' });
  } catch {
    throw new KeyError('invalid_key', 'The public key is not a valid key for its algorithm.');
  }
}

/** Builds a public key from its parts. Throws {@link KeyError} when the bytes can't be a key of that algorithm. */
export function makePublicKey(role: KeyRole, algorithm: KeyAlgorithm, bytes: Uint8Array): PublicKey {
  if (bytes.length !== PUBLIC_BYTES[algorithm]) throw new KeyError('invalid_length', 'The public key has the wrong length for its algorithm.');
  if (algorithm === 'p256') publicKeyObject(algorithm, bytes);
  const copy = new Uint8Array(bytes);
  return { role, algorithm, bytes: copy, keyId: keyId(algorithm, copy), text: format('pk', role, algorithm, copy) };
}

/** Reads `cgpk_<role>_…`. Throws {@link KeyError}. */
export function parsePublicKey(text: string): PublicKey {
  const { role, algorithm, bytes } = parse(text, 'pk');
  return makePublicKey(role, algorithm, bytes);
}

function checkSecret(algorithm: KeyAlgorithm, bytes: Uint8Array): void {
  if (bytes.length !== SECRET_BYTES[algorithm]) throw new KeyError('invalid_length', 'The secret key has the wrong length for its algorithm.');
  if (algorithm === 'p256') {
    const scalar = BigInt(`0x${Buffer.from(bytes).toString('hex')}`);
    if (scalar === 0n || scalar >= P256_ORDER) throw new KeyError('invalid_key', 'The secret key is not a valid key for its algorithm.');
  }
}

/** Builds a secret key from its parts. Throws {@link KeyError}. */
export function makeSecretKey(role: KeyRole, algorithm: KeyAlgorithm, bytes: Uint8Array): SecretKey {
  checkSecret(algorithm, bytes);
  return secretKey(role, algorithm, bytes);
}

/** Reads `cgsk_<role>_…`. Throws {@link KeyError}; the message never contains the key. */
export function parseSecretKey(text: string): SecretKey {
  const { role, algorithm, bytes } = parse(text, 'sk');
  return makeSecretKey(role, algorithm, bytes);
}

/** `cgsk_<role>_…` for a secret key. */
export function formatSecretKey(key: SecretKey): string {
  checkSecret(key.algorithm, key.bytes);
  return format('sk', key.role, key.algorithm, key.bytes);
}

function p256Public(scalar: Uint8Array): Uint8Array {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(scalar));
  // Uncompressed point: 0x04, X, Y
  return new Uint8Array(ecdh.getPublicKey()).subarray(1);
}

function privateKeyObject(key: SecretKey): KeyObject {
  if (key.algorithm === 'ed25519') {
    return createPrivateKey({ key: Buffer.concat([ED25519_PKCS8, key.bytes]), format: 'der', type: 'pkcs8' });
  }
  const point = p256Public(key.bytes);
  const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
  return createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: b64(key.bytes), x: b64(point.subarray(0, 32)), y: b64(point.subarray(32)) },
    format: 'jwk',
  });
}

/** The public key of a secret key, with the same role. */
export function publicKeyOf(key: SecretKey): PublicKey {
  checkSecret(key.algorithm, key.bytes);
  if (key.algorithm === 'p256') return makePublicKey(key.role, 'p256', p256Public(key.bytes));
  const spki = createPublicKey(privateKeyObject(key)).export({ format: 'der', type: 'spki' });
  return makePublicKey(key.role, 'ed25519', new Uint8Array(spki.subarray(spki.length - 32)));
}

/** ECDSA signatures have two valid forms; signers write the one with the smaller S. */
export function lowS(signature: Uint8Array): Uint8Array {
  if (signature.length !== 64) throw new KeyError('invalid_length', 'An ECDSA P-256 signature is 64 bytes.');
  const s = BigInt(`0x${Buffer.from(signature.subarray(32)).toString('hex')}`);
  if (s <= P256_ORDER >> 1n) return signature;
  const out = new Uint8Array(signature);
  out.set(Buffer.from((P256_ORDER - s).toString(16).padStart(64, '0'), 'hex'), 32);
  return out;
}

/**
 * Something that signs with one key: a secret key held in memory, or a key that stays inside a key vault.
 * `sign` takes the signing input (SPEC.md, "Signatures") and returns the 64-byte signature: Ed25519 over the input,
 * or ECDSA P-256 over its SHA-256 as R then S, with the smaller S.
 */
export interface SigningKey {
  readonly publicKey: PublicKey;
  /** Where the key lives, for the start-up line: `secret key`, `gcp-kms`, `aws-kms`, `azure-kv`. Never the key. */
  readonly source: string;
  sign(input: Uint8Array): Promise<Uint8Array>;
}

/** A {@link SigningKey} for a secret key held in memory. */
export function localSigningKey(key: SecretKey): SigningKey {
  const object = privateKeyObject(key);
  const publicKey = publicKeyOf(key);
  const algorithm = key.algorithm;
  // The key lives in this closure and nowhere on the object that is returned
  return Object.freeze({
    publicKey,
    source: 'secret key',
    sign(input: Uint8Array): Promise<Uint8Array> {
      if (algorithm === 'ed25519') return Promise.resolve(new Uint8Array(cryptoSign(null, input, object)));
      return Promise.resolve(lowS(new Uint8Array(cryptoSign('sha256', input, { key: object, dsaEncoding: 'ieee-p1363' }))));
    },
  });
}
