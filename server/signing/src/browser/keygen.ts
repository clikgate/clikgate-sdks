// Clikgate signing keys, made in the browser.
//
// One self-contained module: it imports nothing, uses the browser's own WebCrypto and makes no network request, so
// it can be served as a single file with a Subresource Integrity hash and read from top to bottom. The page that
// loads it shows the secret keys once and sends only the public keys; nothing here stores or sends anything.
//
//   generateSigningKeys() -> { algorithm, live, backup, test }, each { secret: "cgsk_…", public: "cgpk_…", keyId }
//
// The text form (SPEC.md, "Keys"):
//   cg(sk|pk)_<role>_ + base32( algorithm byte ‖ key bytes ‖ checksum )     RFC 4648 alphabet, lowercase, no padding
//   checksum = first 4 bytes of SHA-256( prefix including its last "_" ‖ algorithm byte ‖ key bytes )
//   key ID   = base32( first 10 bytes of SHA-256( algorithm byte ‖ public key bytes ) )
//   Ed25519 (0x01): secret = the 32-byte seed; public = 32 bytes
//   P-256   (0x02): secret = the 32-byte scalar; public = X ‖ Y, 64 bytes (the uncompressed point without 0x04)

/** The version of this module. A page pins the file by its integrity hash, not by this. */
export const KEYGEN_VERSION = '1.0.0';

export type SigningKeyAlgorithm = 'ed25519' | 'p256';
export type SigningKeyRole = 'live' | 'backup' | 'test';

export interface GeneratedSigningKey {
  /** `cgsk_<role>_…`: shown once, never sent anywhere. */
  secret: string;
  /** `cgpk_<role>_…`: goes to Clikgate and into the app. */
  public: string;
  /** The 16-character key ID every signature names. */
  keyId: string;
}

export interface GeneratedSigningKeys {
  algorithm: SigningKeyAlgorithm;
  live: GeneratedSigningKey;
  backup: GeneratedSigningKey;
  test: GeneratedSigningKey;
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const ALGORITHM_ID: Record<SigningKeyAlgorithm, number> = { ed25519: 1, p256: 2 };
const SECRET_BYTES = 32;
const PUBLIC_BYTES: Record<SigningKeyAlgorithm, number> = { ed25519: 32, p256: 64 };
const ROLES: readonly SigningKeyRole[] = ['live', 'backup', 'test'];
const SELF_CHECK = new TextEncoder().encode('clikgate signing keys self-check');

function subtle(): SubtleCrypto {
  const found = (globalThis as { crypto?: Crypto }).crypto?.subtle;
  if (found === undefined) throw new Error('This browser can’t make signing keys here: open the page over https in a current browser.');
  return found;
}

function base32(bytes: Uint8Array): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    buffer = (buffer << 8) | (bytes[i] as number);
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >>> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

/** Strict: lowercase letters and 2-7 only, no padding, unused bits zero. Null for anything else. */
function fromBase32(text: string): Uint8Array | null {
  const rest = text.length % 8;
  if (rest === 1 || rest === 3 || rest === 6) return null;
  const out = new Uint8Array(Math.floor((text.length * 5) / 8));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (let i = 0; i < text.length; i += 1) {
    const value = ALPHABET.indexOf(text[i] as string);
    if (value < 0) return null;
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[index] = (buffer >>> bits) & 255;
      index += 1;
      buffer &= (1 << bits) - 1;
    }
  }
  return buffer === 0 ? out : null;
}

function base64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] as number;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += BASE64URL[a >> 2];
    out += BASE64URL[((a & 3) << 4) | ((b ?? 0) >> 4)];
    if (b !== undefined) out += BASE64URL[((b & 15) << 2) | ((c ?? 0) >> 6)];
    if (c !== undefined) out += BASE64URL[c & 63];
  }
  return out;
}

/** A JWK field of exactly `length` bytes. Throws for anything else: a key is never guessed at. */
function fromBase64Url(text: unknown, length: number): Uint8Array {
  if (typeof text !== 'string') throw new Error('The browser made a key in a form this page can’t read.');
  const out = new Uint8Array(length);
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (let i = 0; i < text.length; i += 1) {
    const value = BASE64URL.indexOf(text[i] as string);
    if (value < 0) throw new Error('The browser made a key in a form this page can’t read.');
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (index >= length) throw new Error('The browser made a key of an unexpected length.');
      out[index] = (buffer >>> bits) & 255;
      index += 1;
      buffer &= (1 << bits) - 1;
    }
  }
  if (index !== length || buffer !== 0) throw new Error('The browser made a key of an unexpected length.');
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
  return new Uint8Array(await subtle().digest('SHA-256', concat(...parts) as BufferSource));
}

async function encode(kind: 'sk' | 'pk', role: SigningKeyRole, algorithm: SigningKeyAlgorithm, key: Uint8Array): Promise<string> {
  const prefix = `cg${kind}_${role}_`;
  const id = Uint8Array.of(ALGORITHM_ID[algorithm]);
  const checksum = (await sha256(new TextEncoder().encode(prefix), id, key)).subarray(0, 4);
  return prefix + base32(concat(id, key, checksum));
}

async function keyIdOf(algorithm: SigningKeyAlgorithm, publicBytes: Uint8Array): Promise<string> {
  return base32((await sha256(Uint8Array.of(ALGORITHM_ID[algorithm]), publicBytes)).subarray(0, 10));
}

/**
 * The text forms and the key ID of a key pair given as bytes. Used by {@link generateSigningKeys}, and by the
 * tests that hold this module to the shared key vectors.
 */
export async function encodeSigningKey(role: SigningKeyRole, algorithm: SigningKeyAlgorithm, secretBytes: Uint8Array, publicBytes: Uint8Array): Promise<GeneratedSigningKey> {
  if (ROLES.indexOf(role) < 0 || ALGORITHM_ID[algorithm] === undefined) throw new Error('Unknown key role or algorithm.');
  if (secretBytes.length !== SECRET_BYTES || publicBytes.length !== PUBLIC_BYTES[algorithm]) throw new Error('The key has the wrong length for its algorithm.');
  return { secret: await encode('sk', role, algorithm, secretBytes), public: await encode('pk', role, algorithm, publicBytes), keyId: await keyIdOf(algorithm, publicBytes) };
}

/**
 * Reads a public key someone pasted: its role, algorithm and key ID, or null when it isn't a whole, correctly
 * copied `cgpk_…` key. A secret key (`cgsk_…`) is never accepted here.
 */
export async function readPublicKey(text: string): Promise<{ role: SigningKeyRole; algorithm: SigningKeyAlgorithm; keyId: string } | null> {
  const match = /^cgpk_(live|backup|test)_([a-z2-7]+)$/.exec(text);
  if (match === null) return null;
  const role = match[1] as SigningKeyRole;
  const body = fromBase32(match[2] as string);
  if (body === null || body.length < 6) return null;
  const algorithm: SigningKeyAlgorithm | null = body[0] === 1 ? 'ed25519' : body[0] === 2 ? 'p256' : null;
  if (algorithm === null) return null;
  const key = body.subarray(1, body.length - 4);
  if (key.length !== PUBLIC_BYTES[algorithm]) return null;
  const expected = (await sha256(new TextEncoder().encode(`cgpk_${role}_`), Uint8Array.of(body[0] as number), key)).subarray(0, 4);
  let different = 0;
  for (let i = 0; i < 4; i += 1) different |= (expected[i] as number) ^ (body[body.length - 4 + i] as number);
  if (different !== 0) return null;
  if (algorithm === 'p256') {
    // Importing the point checks that it is on the curve
    try {
      await subtle().importKey('raw', concat(Uint8Array.of(4), key) as BufferSource, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    } catch {
      return null;
    }
  }
  return { role, algorithm, keyId: await keyIdOf(algorithm, key) };
}

const GENERATE: Record<SigningKeyAlgorithm, AlgorithmIdentifier | EcKeyGenParams> = {
  ed25519: { name: 'Ed25519' },
  p256: { name: 'ECDSA', namedCurve: 'P-256' },
};
const SIGN: Record<SigningKeyAlgorithm, AlgorithmIdentifier | EcdsaParams> = {
  ed25519: { name: 'Ed25519' },
  p256: { name: 'ECDSA', hash: 'SHA-256' },
};

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  let different = 0;
  for (let i = 0; i < a.length; i += 1) different |= (a[i] as number) ^ (b[i] as number);
  return different === 0;
};

/**
 * Makes one key pair and proves, before anything is shown, that the bytes about to be written down are this key:
 * the public bytes verify what the new key signs, and a key rebuilt from the secret bytes signs for the new key.
 */
async function makePair(algorithm: SigningKeyAlgorithm): Promise<{ secret: Uint8Array; publicBytes: Uint8Array }> {
  const crypto = subtle();
  const pair = (await crypto.generateKey(GENERATE[algorithm], true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = await crypto.exportKey('jwk', pair.privateKey);
  const secret = fromBase64Url(jwk.d, SECRET_BYTES);
  const x = fromBase64Url(jwk.x, 32);
  const publicBytes = algorithm === 'ed25519' ? x : concat(x, fromBase64Url(jwk.y, 32));
  if (secret.every((byte) => byte === 0)) throw new Error('The browser’s new key didn’t pass its own check.');

  const failed = new Error('The browser’s new key didn’t pass its own check.');
  const first = new Uint8Array(await crypto.sign(SIGN[algorithm], pair.privateKey, SELF_CHECK as BufferSource));
  const rawPublic = algorithm === 'ed25519' ? publicBytes : concat(Uint8Array.of(4), publicBytes);
  const publicAgain = await crypto.importKey('raw', rawPublic as BufferSource, GENERATE[algorithm], false, ['verify']);
  if (!(await crypto.verify(SIGN[algorithm], publicAgain, first as BufferSource, SELF_CHECK as BufferSource))) throw failed;

  const rebuilt: JsonWebKey =
    algorithm === 'ed25519'
      ? { kty: 'OKP', crv: 'Ed25519', d: base64Url(secret), x: base64Url(x) }
      : { kty: 'EC', crv: 'P-256', d: base64Url(secret), x: base64Url(x), y: base64Url(publicBytes.subarray(32)) };
  const secretAgain = await crypto.importKey('jwk', rebuilt, GENERATE[algorithm], false, ['sign']);
  const second = new Uint8Array(await crypto.sign(SIGN[algorithm], secretAgain, SELF_CHECK as BufferSource));
  if (!(await crypto.verify(SIGN[algorithm], pair.publicKey, second as BufferSource, SELF_CHECK as BufferSource))) throw failed;
  // Ed25519 signatures are deterministic: the same key and message always give the same bytes
  if (algorithm === 'ed25519' && !sameBytes(first, second)) throw failed;
  return { secret, publicBytes };
}

async function supportsEd25519(): Promise<boolean> {
  try {
    await subtle().generateKey(GENERATE.ed25519, false, ['sign', 'verify']);
    return true;
  } catch {
    return false;
  }
}

/**
 * Makes the live, backup and test keys, all of one algorithm: Ed25519 where the browser has it, ECDSA P-256
 * elsewhere (or the algorithm asked for). The secret keys exist only in what this returns; drop every reference
 * to it once the person has saved them.
 */
export async function generateSigningKeys(options: { algorithm?: SigningKeyAlgorithm } = {}): Promise<GeneratedSigningKeys> {
  const algorithm = options.algorithm ?? ((await supportsEd25519()) ? 'ed25519' : 'p256');
  if (ALGORITHM_ID[algorithm] === undefined) throw new Error('Unknown key algorithm.');
  const made: GeneratedSigningKey[] = [];
  for (const role of ROLES) {
    const { secret, publicBytes } = await makePair(algorithm);
    made.push(await encodeSigningKey(role, algorithm, secret, publicBytes));
    // The text is what the person keeps; the bytes are no longer needed
    secret.fill(0);
  }
  const [live, backup, test] = made as [GeneratedSigningKey, GeneratedSigningKey, GeneratedSigningKey];
  if (live.keyId === backup.keyId || live.keyId === test.keyId || backup.keyId === test.keyId) throw new Error('The browser made the same key twice. Try again.');
  return { algorithm, live, backup, test };
}
