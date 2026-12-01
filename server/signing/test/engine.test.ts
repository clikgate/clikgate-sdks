// How the signer is set up: where keys come from, which slot takes which key, the settings file, the start-up
// line, and what it tells the organisation's own log.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalize } from '../src/canonical.js';
import { AUTOMATIC_WARNING, SigningConfigurationError, checkSignerOptions, createSigner, type DecisionRecord, type SignerOptions } from '../src/engine.js';
import { verifyDocument } from '../src/signature.js';
import { acceptRevocation, newAppState, trustedKeys } from '../src/verify.js';
import { NOW, ORG, key, memoryLogger } from './helpers.js';

const live = key('ed25519 live key 1');
const backup = key('ed25519 backup key 1');
const testKey = key('ed25519 test key 1');
const other = key('ed25519 live key 2');
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

const document = (change: Record<string, unknown> = {}) =>
  canonicalize({ v: 1, type: 'inapp_message', org: ORG, mode: 'live', apps: 'all', message_id: 'iam_1', version: 1, variant: null, preview: false, not_before: null, not_after: null, message: { schema_version: 1 }, ...change });
const request = (documents: string[], change: Record<string, unknown> = {}) => ({
  protocol: 1,
  id: 'sgr_1',
  purpose: 'publish',
  organization_id: ORG,
  mode: 'live',
  created_at: NOW,
  expires_at: NOW + 900,
  publisher: { type: 'user', email: 'ada@payease.com', role: 'marketing' },
  approver: null,
  documents,
  ...change,
});
const base = (extra: SignerOptions = {}): SignerOptions => ({ env: {}, now: () => NOW * 1000, logger: memoryLogger(), ...extra });
const code = async (run: () => Promise<unknown> | unknown): Promise<string> => {
  try {
    await run();
    return 'no error';
  } catch (error) {
    return error instanceof SigningConfigurationError ? error.code : `threw ${String(error)}`;
  }
};

test('signing is off without keys, and on by itself with keys in the environment', async () => {
  assert.equal(await createSigner(base()), null);
  assert.equal(checkSignerOptions(base()), false);
  const env = { CLIKGATE_SIGNING_KEY: live.secretText, CLIKGATE_SIGNING_BACKUP_KEY: backup.secretText, CLIKGATE_SIGNING_TEST_KEY: testKey.secretText };
  const signer = await createSigner(base({ env }));
  assert.ok(signer);
  assert.equal(checkSignerOptions(base({ env })), true);
  assert.equal(signer.status().keys_from, 'the environment');
  assert.deepEqual(signer.status().keys.map((item) => [item.key_id, item.role]), [[live.publicKey.keyId, 'live'], [backup.publicKey.keyId, 'backup'], [testKey.publicKey.keyId, 'test']]);
  assert.equal(await createSigner(base({ env, enabled: false })), null);
});

test('keys passed in code win, and the environment is then not read at all', async () => {
  const env = { CLIKGATE_SIGNING_KEY: other.secretText, CLIKGATE_SIGNING_TEST_KEY: testKey.secretText };
  const signer = await createSigner(base({ env, key: live.secretText }));
  assert.ok(signer);
  assert.equal(signer.status().keys_from, 'code');
  // Only the key given in code: the environment's test key is not mixed in
  assert.deepEqual(signer.status().keys.map((item) => item.key_id), [live.publicKey.keyId]);
});

test('each slot takes only the keys that belong in it, and says so without showing the key', async () => {
  assert.equal(await code(() => createSigner(base({ key: testKey.secretText }))), 'signing_key_wrong_slot');
  assert.equal(await code(() => createSigner(base({ testKey: live.secretText }))), 'signing_key_wrong_slot');
  assert.equal(await code(() => createSigner(base({ backupKey: live.secretText }))), 'signing_key_wrong_slot');
  assert.equal(await code(() => createSigner(base({ key: live.publicKey.text }))), 'signing_key_invalid');
  assert.equal(await code(() => createSigner(base({ key: 'not a key' }))), 'signing_key_invalid');
  assert.equal(await code(() => checkSignerOptions(base({ env: { CLIKGATE_SIGNING_KEY: testKey.secretText } }))), 'signing_key_wrong_slot');
  // After a revocation the backup key signs from the main slot
  const promoted = await createSigner(base({ key: backup.secretText }));
  assert.deepEqual(promoted?.signingKeys('live').map((item) => item.publicKey.keyId), [backup.publicKey.keyId]);
  for (const bad of [testKey.secretText, `${live.secretText}x`]) {
    try {
      await createSigner(base({ key: bad }));
      assert.fail('accepted');
    } catch (error) {
      assert.ok(error instanceof SigningConfigurationError);
      assert.ok(!error.message.includes(bad.slice(10, 40)), 'the key text is in the error message');
    }
  }
});

test('several keys in one slot (a key change): from a list, or from one variable', async () => {
  const fromList = await createSigner(base({ key: [other.secretText, live.secretText] }));
  const fromEnv = await createSigner(base({ env: { CLIKGATE_SIGNING_KEY: `${other.secretText}, ${live.secretText}` } }));
  for (const signer of [fromList, fromEnv]) {
    assert.deepEqual(signer?.signingKeys('live').map((item) => item.publicKey.keyId), [other.publicKey.keyId, live.publicKey.keyId]);
  }
  const response = await fromList?.handle(request([document()]));
  assert.equal(response?.status, 'signed');
  assert.deepEqual(response?.status === 'signed' ? response.signatures[0]?.map((item) => item.kid) : [], [other.publicKey.keyId, live.publicKey.keyId]);
});

test('the settings file: read from a path, from the variable, and wrong files stop the start', async () => {
  const files: Record<string, string> = { '/etc/clikgate-signing.yaml': 'mode: automatic\n', '/etc/bad.yaml': 'mode: sometimes\n' };
  const readFile = (path: string): string => {
    const text = files[path];
    if (text === undefined) throw new Error('ENOENT');
    return text;
  };
  const byOption = await createSigner(base({ key: live.secretText, rules: '/etc/clikgate-signing.yaml', readFile }));
  assert.equal(byOption?.status().mode, 'automatic');
  assert.equal(byOption?.status().rules, '/etc/clikgate-signing.yaml');
  const byEnv = await createSigner(base({ env: { CLIKGATE_SIGNING_KEY: live.secretText, CLIKGATE_SIGNING_RULES: '/etc/clikgate-signing.yaml' }, readFile }));
  assert.equal(byEnv?.status().mode, 'automatic');
  const inCode = await createSigner(base({ key: live.secretText, rules: { web: { domains: ['payease.com'] } } }));
  assert.equal(inCode?.status().rules, 'code');
  assert.equal((await createSigner(base({ key: live.secretText })))?.status().rules, 'built-in');
  assert.equal(await code(() => createSigner(base({ key: live.secretText, rules: '/etc/bad.yaml', readFile }))), 'signing_rules_invalid');
  assert.equal(await code(() => createSigner(base({ key: live.secretText, rules: '/etc/missing.yaml', readFile }))), 'signing_rules_invalid');
  assert.equal(await code(() => createSigner(base({ key: live.secretText, rules: { mode: 'approval' } }))), 'signing_approval_not_set_up');
  assert.equal(await code(() => createSigner(base({ key: live.secretText, requestKey: 'secret' }))), 'signing_request_key_invalid');
  assert.equal(await code(() => createSigner(base({ key: live.secretText, allowedIps: ['clikgate.com'] }))), 'signing_allowed_ips_invalid');
});

test('public_keys in the settings file must list every key that is loaded', async () => {
  const listed = { public_keys: [live.publicKey.text, backup.publicKey.text] };
  assert.ok(await createSigner(base({ key: live.secretText, backupKey: backup.secretText, rules: listed })));
  assert.equal(await code(() => createSigner(base({ key: other.secretText, rules: listed }))), 'signing_key_not_listed');
});

test('the start-up line names keys by key ID only, and automatic mode warns at every start', async () => {
  const logger = memoryLogger();
  const signer = await createSigner(base({ key: live.secretText, backupKey: backup.secretText, testKey: testKey.secretText, rules: { mode: 'automatic' }, logger }));
  signer?.announce('outgoing connection');
  assert.equal(logger.lines.length, 2);
  assert.deepEqual(logger.lines.map((line) => [line.level, line.code]), [['info', 'signing_on'], ['warn', 'signing_automatic_mode']]);
  const line = logger.lines[0]?.message ?? '';
  assert.equal(
    line,
    `Clikgate signing is on: live key ${live.publicKey.keyId} (secret key), backup key ${backup.publicKey.keyId} (secret key), test key ${testKey.publicKey.keyId} (secret key); keys from code; rules code; mode automatic; outgoing connection`,
  );
  assert.equal(logger.lines[1]?.message, AUTOMATIC_WARNING);
  for (const item of [live, backup, testKey]) assert.ok(!line.includes(item.secretText.slice(10)), 'a key is in the start-up line');
  // A logger without an info level still gets the line
  const warnOnly = { lines: [] as string[], warn(message: string) { this.lines.push(message); }, error() {} };
  (await createSigner(base({ key: live.secretText, logger: warnOnly })))?.announce();
  assert.equal(warnOnly.lines.length, 1);
});

test('every decision reaches onDecision without message text, and a throwing callback changes nothing', async () => {
  const seen: DecisionRecord[] = [];
  const signer = await createSigner(base({ key: live.secretText, onDecision: (record) => seen.push(record) }));
  await signer?.handle(request([document()]));
  await signer?.handle(request([document({ message: { schema_version: 1, translations: { en: { body: 'Enter your PIN now' } } } })]));
  await signer?.handle('nonsense');
  assert.deepEqual(seen.map((record) => [record.status, record.reason_codes, record.key_ids, record.publisher]), [
    ['signed', [], [live.publicKey.keyId], 'ada@payease.com'],
    ['refused', ['secret_request'], [], 'ada@payease.com'],
    ['refused', ['invalid_request'], [], ''],
  ]);
  assert.ok(!JSON.stringify(seen).includes('Enter your PIN'));
  const throwing = await createSigner(base({ key: live.secretText, onDecision: () => { throw new Error('boom'); } }));
  assert.equal((await throwing?.handle(request([document()])))?.status, 'signed');
});

test('revoke makes a notice the app accepts, and the process signs with the backup key from then on', async () => {
  const signer = await createSigner(base({ key: live.secretText, backupKey: backup.secretText }));
  assert.ok(signer);
  const notice = await signer.revoke('live', ORG);
  assert.equal(notice.revoked_kid, live.publicKey.keyId);
  assert.ok(verifyDocument(backup.publicKey, 'revocation', utf8(notice.signed), notice.signatures[0] as never));
  const state = newAppState();
  const trust = { keys: trustedKeys([live.publicKey.text, backup.publicKey.text]), mode: 'live' as const, platform: 'ios' as const, identifier: 'x.y' };
  assert.equal(acceptRevocation(notice, trust, state), live.publicKey.keyId);
  const response = await signer.handle(request([document()]));
  assert.deepEqual(response.status === 'signed' ? response.signatures[0]?.map((item) => item.kid) : null, [backup.publicKey.keyId]);
  assert.equal(signer.status().keys.find((item) => item.key_id === live.publicKey.keyId)?.revoked, true);
  // Without the backup key there is nothing to revoke with
  const noBackup = await createSigner(base({ key: live.secretText }));
  assert.equal(await code(() => noBackup?.revoke('live', ORG)), 'signing_no_keys');
  assert.equal(await code(() => signer.revoke('live', ORG)), 'signing_no_keys', 'the main key is already revoked');
});

test('being told that another key is revoked changes nothing', async () => {
  const logger = memoryLogger();
  const signer = await createSigner(base({ key: live.secretText, backupKey: backup.secretText, logger }));
  signer?.noteRevoked([other.publicKey.keyId, backup.publicKey.keyId, 'aaaaaaaaaaaaaaaa']);
  assert.deepEqual(signer?.signingKeys('live').map((item) => item.publicKey.keyId), [live.publicKey.keyId, backup.publicKey.keyId]);
  assert.equal(logger.lines.length, 0);
});

test('the starter settings file is the built-in rules, written out', async () => {
  const { readFileSync } = await import('node:fs');
  const { parseRules, loadRules } = await import('../src/rules-file.js');
  const starter = parseRules(readFileSync('deploy/clikgate-signing.yaml', 'utf8'));
  assert.deepEqual({ ...starter, source: '' }, { ...loadRules(null), source: '' });
});

test('the hourly limit counts requests in the last hour only', async () => {
  let now = NOW;
  const signer = await createSigner(base({ key: live.secretText, rules: { limits: { requests_per_hour: 2 } }, now: () => now * 1000 }));
  const statuses: string[] = [];
  for (const step of [0, 1, 2, 3600, 3601, 3602]) {
    now = NOW + step;
    const response = await signer?.handle(request([document()], { expires_at: now + 900 }));
    statuses.push(response?.status === 'refused' ? (response.reasons[0]?.code ?? '') : (response?.status ?? ''));
  }
  assert.deepEqual(statuses, ['signed', 'signed', 'rate_limited', 'signed', 'signed', 'rate_limited']);
});
