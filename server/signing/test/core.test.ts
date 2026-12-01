// Known answers from the standards, and properties of the formats that no list of cases can cover.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { base32Decode, base32Encode, base64UrlDecode, base64UrlEncode, constantTimeEqual, utf8 } from '../src/bytes.js';
import { CanonicalError, canonicalize, parseCanonical } from '../src/canonical.js';
import { KeyError, localSigningKey, makeSecretKey, parseSecretKey, publicKeyOf } from '../src/keys.js';
import { signDocument, signingInput, verifyDocument } from '../src/signature.js';
import { KEYS, key, vectors } from './helpers.js';

test('base32 is RFC 4648 in lowercase without padding, and decodes strictly', () => {
  const rfc: Array<[string, string]> = [['', ''], ['f', 'my'], ['fo', 'mzxq'], ['foo', 'mzxw6'], ['foob', 'mzxw6yq'], ['fooba', 'mzxw6ytb'], ['foobar', 'mzxw6ytboi']];
  for (const [text, encoded] of rfc) {
    assert.equal(base32Encode(utf8(text)), encoded);
    assert.deepEqual(base32Decode(encoded), utf8(text));
  }
  for (const bad of ['MZXW6', 'mzxw6=', 'mzxw1', 'm', 'mzx', 'mzxw6y', 'mz', 'mzxw7']) {
    // "mz" and "mzxw7" have the right length but bits that the encoder never sets
    assert.equal(base32Decode(bad), null, bad);
  }
  for (let i = 0; i < 200; i += 1) {
    const bytes = new Uint8Array(randomBytes(i % 70));
    assert.deepEqual(base32Decode(base32Encode(bytes)), bytes);
    assert.deepEqual(base64UrlDecode(base64UrlEncode(bytes)), bytes);
  }
  assert.equal(base64UrlDecode('AA=='), null);
  assert.equal(base64UrlDecode('A+/A'), null);
  assert.equal(base64UrlDecode('AB'), null, 'unused bits must be zero');
  assert.equal(constantTimeEqual(utf8('abc'), utf8('abc')), true);
  assert.equal(constantTimeEqual(utf8('abc'), utf8('abd')), false);
  assert.equal(constantTimeEqual(utf8('abc'), utf8('ab')), false);
});

test('Ed25519 and P-256 give the published answers of RFC 8032 and RFC 6979', async () => {
  const file = vectors('signatures.json');
  const ed = localSigningKey(makeSecretKey('live', 'ed25519', new Uint8Array(Buffer.from(file.raw_ed25519.seed_hex, 'hex'))));
  assert.equal(Buffer.from(ed.publicKey.bytes).toString('hex'), file.raw_ed25519.public_hex);
  assert.equal(Buffer.from(await ed.sign(new Uint8Array(0))).toString('hex'), file.raw_ed25519.signature_hex);
  const ec = publicKeyOf(makeSecretKey('live', 'p256', new Uint8Array(Buffer.from(file.raw_p256.scalar_hex, 'hex'))));
  assert.equal(Buffer.from(ec.bytes).toString('hex'), file.raw_p256.public_hex);
  // The RFC's signature is over SHA-256("sample") directly, not over a signing input: check it with the platform
  const { verify, createPublicKey } = await import('node:crypto');
  const spki = Buffer.concat([Buffer.from('3059301306072a8648ce3d020106082a8648ce3d03010703420004', 'hex'), Buffer.from(ec.bytes)]);
  assert.equal(verify('sha256', Buffer.from(file.raw_p256.message), { key: createPublicKey({ key: spki, format: 'der', type: 'spki' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(file.raw_p256.signature_hex, 'hex')), true);
});

// A second, independent writer: JSON.stringify over sorted keys is JCS for the values this profile allows
function jcs(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(jcs).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map((name) => `${JSON.stringify(name)}:${jcs((value as Record<string, unknown>)[name])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function randomValue(next: () => number, depth: number): unknown {
  const pick = next();
  const words = ['a', 'b', 'Z', '_', '10', 'é', 'ẹ̀', 'title', 'x-y', 'ñ', '中', ''];
  const texts = ['', 'Fund your wallet', 'She said "hi"', 'back\\slash', 'line\nbreak\ttab\r', 'é ẹ̀ ɓ ₦', '🦁 lion', '  \u007f', '</script>'];
  if (depth > 4 || pick < 0.35) {
    const kind = Math.floor(next() * 6);
    if (kind === 0) return null;
    if (kind === 1) return next() < 0.5;
    if (kind === 2) return Math.floor(next() * 2e9) - 1e9;
    if (kind === 3) return Math.round(next() * 1e6) / 1e3;
    if (kind === 4) return [0, 1, -1, 9007199254740991, 0.000001, 0.95, 123456789012.345][Math.floor(next() * 7)];
    return texts[Math.floor(next() * texts.length)];
  }
  if (pick < 0.6) return Array.from({ length: Math.floor(next() * 4) }, () => randomValue(next, depth + 1));
  const out: Record<string, unknown> = {};
  for (let i = Math.floor(next() * 5); i > 0; i -= 1) out[words[Math.floor(next() * words.length)] as string] = randomValue(next, depth + 1);
  return out;
}

test('the canonical writer agrees with an independent JCS writer, and the reader accepts only what the writer writes', () => {
  const next = random(20261201);
  let rejected = 0;
  for (let round = 0; round < 600; round += 1) {
    const value = randomValue(next, 0);
    const text = canonicalize(value);
    assert.equal(text, jcs(value));
    assert.deepEqual(JSON.parse(JSON.stringify(parseCanonical(text))), JSON.parse(text));
    // Change the text a little: it must be refused, or still be exactly canonical for what it now says
    for (let change = 0; change < 6; change += 1) {
      const at = Math.floor(next() * (text.length + 1));
      const insert = [' ', '\n', ',', '0', '"', '\\', '.', 'e', '{', '-', 'a'][Math.floor(next() * 11)] as string;
      const changed = next() < 0.5 ? text.slice(0, at) + insert + text.slice(at) : text.slice(0, at) + text.slice(at + 1);
      try {
        assert.equal(canonicalize(parseCanonical(changed)), changed, `accepted a text that is not canonical: ${changed}`);
      } catch (error) {
        assert.ok(error instanceof CanonicalError, String(error));
        rejected += 1;
      }
    }
  }
  assert.ok(rejected > 2000, `only ${rejected} changed texts were refused`);
});

test('objects read from canonical text have no prototype to be confused with', () => {
  const read = parseCanonical('{"__proto__":{"admin":true},"constructor":1,"toString":2}') as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(read), null);
  assert.deepEqual(Object.keys(read), ['__proto__', 'constructor', 'toString']);
  assert.equal(({} as Record<string, unknown>).admin, undefined);
});

test('a signature covers the purpose, the key ID and every byte of the document', async () => {
  const signer = key('ed25519 live key 1');
  const document = utf8('{"a":1}');
  const signature = await signDocument(signer.signingKey, 'inapp-message', document);
  assert.equal(Buffer.from(signingInput('inapp-message', signer.publicKey.keyId, document)).toString(), `clikgate-signature-v1\ninapp-message\n${signer.publicKey.keyId}\n${createHash('sha256').update(document).digest('hex')}\n`);
  assert.equal(verifyDocument(signer.publicKey, 'inapp-message', document, signature), true);
  for (const purpose of ['revocation', 'approval', 'setup-check'] as const) assert.equal(verifyDocument(signer.publicKey, purpose, document, signature), false);
  for (let i = 0; i < document.length; i += 1) {
    const changed = new Uint8Array(document);
    changed[i] = (changed[i] as number) ^ 1;
    assert.equal(verifyDocument(signer.publicKey, 'inapp-message', changed, signature), false);
  }
  // Never throws, whatever it is given
  for (const junk of [null, undefined, {}, { kid: 1, sig: 2 }, { kid: signer.publicKey.keyId, sig: null }] as unknown[]) {
    assert.equal(verifyDocument(signer.publicKey, 'inapp-message', document, junk as never), false);
  }
});

test('a key that returns a wrong signature is never passed on as signed', async () => {
  const good = key('ed25519 live key 1');
  const other = key('ed25519 live key 2');
  const liar = { publicKey: good.publicKey, source: 'gcp-kms', sign: (input: Uint8Array) => other.signingKey.sign(input) };
  await assert.rejects(signDocument(liar, 'inapp-message', utf8('{}')), /does not verify/);
  const short = { publicKey: good.publicKey, source: 'gcp-kms', sign: () => Promise.resolve(new Uint8Array(63)) };
  await assert.rejects(signDocument(short, 'inapp-message', utf8('{}')), /64 bytes/);
});

test('key errors never repeat the key', () => {
  for (const item of Object.values(KEYS)) {
    const broken = `${item.secretText.slice(0, 30)}${item.secretText[30] === 'a' ? 'b' : 'a'}${item.secretText.slice(31)}`;
    assert.throws(
      () => parseSecretKey(broken),
      (error: unknown) => error instanceof KeyError && !error.message.includes(broken.slice(12, 40)) && !error.message.includes(item.secretText.slice(12, 40)),
    );
  }
});
