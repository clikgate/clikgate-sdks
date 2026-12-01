// Shared by the signing vector builders: the reference core, the vector keys and the writers.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { otherS, p256Public, p256Sign, selfTest } from './p256.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const built = join(here, '..', '..', '..', 'signing', '.test-dist', 'src', 'index.js');
if (!existsSync(built)) {
  console.error('The signing core is not compiled. Run `npm run vectors` (or `npm run vectors:check`) in server/signing.');
  process.exit(1);
}
export const core = await import(pathToFileURL(built).href);
export const keygen = await import(pathToFileURL(join(dirname(built), 'browser', 'keygen.js')).href);
export const data = await import(pathToFileURL(join(dirname(built), 'data.js')).href);
selfTest();

export const utf8 = (text) => new TextEncoder().encode(text);
export const hex = (bytes) => Buffer.from(bytes).toString('hex');
export const sha256hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
export { otherS, p256Sign };

let disagreements = 0;
export const disagreed = () => disagreements;

/** Fails the build when the core disagrees with what a case's author expected. */
export function expectEqual(actual, expected, what) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    console.error(`signing vectors: ${what}\n  expected ${b}\n  got      ${a}`);
    // VECTORS_KEEP_GOING=1 lists every disagreement instead of stopping at the first (nothing is written then)
    if (process.env.VECTORS_KEEP_GOING !== '1') process.exit(1);
    disagreements += 1;
  }
}

// THE VECTOR KEYS. Every seed is SHA-256 of a label, so nobody can take one for a real key.

export const KEYS = {};
function addKey(name, role, algorithm) {
  const secretBytes = new Uint8Array(createHash('sha256').update(`clikgate signing vectors: ${name}`).digest());
  const secret = core.makeSecretKey(role, algorithm, secretBytes);
  const publicKey = core.publicKeyOf(secret);
  if (algorithm === 'p256') expectEqual(hex(p256Public(secretBytes)), hex(publicKey.bytes), `p256 public key of ${name}`);
  const text = core.formatSecretKey(secret);
  const local = core.localSigningKey(secret);
  // P-256 signs with RFC 6979 here, so the vectors are the same on every run
  const signingKey = algorithm === 'ed25519' ? local : { publicKey, source: 'secret key', sign: (input) => Promise.resolve(p256Sign(secretBytes, input)) };
  KEYS[name] = { name, role, algorithm, secretBytes, secretText: text, publicKey, signingKey };
}
for (const algorithm of ['ed25519', 'p256']) {
  addKey(`${algorithm} live key 1`, 'live', algorithm);
  addKey(`${algorithm} backup key 1`, 'backup', algorithm);
  addKey(`${algorithm} test key 1`, 'test', algorithm);
}
addKey('ed25519 live key 2', 'live', 'ed25519');
addKey('ed25519 live key 9', 'live', 'ed25519');
addKey('ed25519 backup key 9', 'backup', 'ed25519');

/** A secret key's text in pieces, so no secret scanner takes vector data for a leaked key. Join them to use it. */
export const parts = (text) => {
  const match = /^(cg(?:sk|pk)_)((?:live|backup|test)_)(.*)$/.exec(text);
  return match === null ? [text] : [match[1], match[2], match[3]];
};

/** A value as the vectors write it: a number that isn't a whole number becomes {"$decimal": "1.5"}. */
export function encodeValue(value) {
  if (typeof value === 'number' && !Number.isInteger(value)) return { $decimal: core.canonicalNumber(value) ?? String(value) };
  if (Array.isArray(value)) return value.map(encodeValue);
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encodeValue(item)]));
  return value;
}

/** JSON with every non-ASCII character written as an escape, so no editor can change it. */
export const stringify = (value) =>
  `${JSON.stringify(value, null, 2).replace(/[\u007f-￿]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;

export const sign = (keyName, purpose, text) => core.signDocument(KEYS[keyName].signingKey, purpose, utf8(text));
