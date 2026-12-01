// The browser key module: what it makes must be keys the core reads, and the single file a page serves must be
// exactly what this source compiles to.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { generateSigningKeys, readPublicKey, KEYGEN_VERSION } from '../src/browser/keygen.js';
import { localSigningKey, parsePublicKey, parseSecretKey, publicKeyOf } from '../src/keys.js';
import { signDocument, verifyDocument } from '../src/signature.js';
import './helpers.js';

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

for (const algorithm of ['ed25519', 'p256'] as const) {
  test(`keys made in the browser (${algorithm}) are keys the signing core reads and signs with`, async () => {
    const seen = new Set<string>();
    for (let round = 0; round < 5; round += 1) {
      const keys = await generateSigningKeys({ algorithm });
      assert.equal(keys.algorithm, algorithm);
      for (const role of ['live', 'backup', 'test'] as const) {
        const made = keys[role];
        assert.match(made.secret, new RegExp(`^cgsk_${role}_[a-z2-7]{60}$`));
        const secret = parseSecretKey(made.secret);
        const publicKey = parsePublicKey(made.public);
        assert.deepEqual([secret.role, secret.algorithm, publicKey.role, publicKey.keyId], [role, algorithm, role, made.keyId]);
        assert.equal(publicKeyOf(secret).text, made.public, 'the public key belongs to the secret key');
        const signature = await signDocument(localSigningKey(secret), 'inapp-message', utf8('{}'));
        assert.ok(verifyDocument(publicKey, 'inapp-message', utf8('{}'), signature));
        assert.deepEqual(await readPublicKey(made.public), { role, algorithm, keyId: made.keyId });
        assert.equal(await readPublicKey(made.secret), null, 'a secret key is never taken for a public key');
        assert.ok(!seen.has(made.keyId), 'every key is new');
        seen.add(made.keyId);
      }
    }
  });
}

test('without a choice the module makes Ed25519 keys where the runtime has them', async () => {
  assert.equal((await generateSigningKeys()).algorithm, 'ed25519');
  await assert.rejects(generateSigningKeys({ algorithm: 'rsa' as never }), /Unknown key algorithm/);
});

test('the single file a page serves is this source, self-contained, with its integrity hash', async () => {
  const dir = join(process.cwd(), 'browser');
  const file = join(dir, `keygen-${KEYGEN_VERSION}.js`);
  assert.ok(existsSync(file), 'run `npm run build && node scripts/keygen-artifact.mjs`');
  const text = readFileSync(file, 'utf8');
  assert.ok(!/^\s*import\s/m.test(text) && !/\bimport\s*\(/.test(text), 'it imports nothing');
  for (const word of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'sendBeacon', 'localStorage', 'sessionStorage', 'indexedDB', 'document.', 'postMessage', 'eval(', 'console.']) {
    assert.ok(!text.includes(word), `it uses ${word}`);
  }
  const { createHash } = await import('node:crypto');
  assert.equal(readFileSync(`${file}.integrity`, 'utf8').trim(), `sha384-${createHash('sha384').update(text).digest('base64')}`);
  // Loaded the way a page loads it: the checked text, imported on its own
  const loaded = (await import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`)) as typeof import('../src/browser/keygen.js');
  const keys = await loaded.generateSigningKeys();
  assert.equal(publicKeyOf(parseSecretKey(keys.live.secret)).text, keys.live.public);
});
