// How the signer is set up: where keys come from, which slot takes which key, the settings file, the start-up
// line, and what it tells the organisation's own log.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { canonicalize } from '../src/canonical.js';
import { readMessageDocument } from '../src/document.js';
import { AUTOMATIC_WARNING, OPEN_PATHS_WARNING, SigningConfigurationError, WILDCARD_WARNING, checkSignerOptions, createSigner, type DecisionRecord, type SignerOptions } from '../src/engine.js';
import { parseSecretKey } from '../src/keys.js';
import type { SigningResponse } from '../src/request.js';
import { RulesError, parseRules } from '../src/rules-file.js';
import { verifyDocument } from '../src/signature.js';
import { acceptRevocation, newAppState, trustedKeys } from '../src/verify.js';
import { NOW, ORG, key, memoryLogger } from './helpers.js';

const live = key('ed25519 live key 1');
const backup = key('ed25519 backup key 1');
const testKey = key('ed25519 test key 1');
const other = key('ed25519 live key 2');
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

const document = (change: Record<string, unknown> = {}) =>
  canonicalize({ v: 1, type: 'inapp_message', org: ORG, mode: 'live', apps: 'all', message_id: 'iam_1', version: 1, variant: null, preview: false, not_before: null, not_after: NOW + 30 * 86400, message: { schema_version: 1 }, ...change });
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
  // In code a slot takes one key, several in one text (as the variables do), or a list of either
  const fromText = await createSigner(base({ key: `${other.secretText} ${live.secretText}` }));
  const fromMixedList = await createSigner(base({ key: [`${other.secretText},`, ` ${live.secretText}\n`] }));
  for (const signer of [fromList, fromEnv, fromText, fromMixedList]) {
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
  // A key is listed with its role: the backup key listed as such can't be loaded as anything else
  const { makePublicKey } = await import('../src/keys.js');
  const asTest = makePublicKey('test', 'ed25519', live.publicKey.bytes).text;
  assert.equal(await code(() => createSigner(base({ key: live.secretText, rules: { public_keys: [asTest] } }))), 'signing_key_not_listed');
});

test('the start-up line names keys by key ID only, and automatic mode warns at every start', async () => {
  const logger = memoryLogger();
  const signer = await createSigner(base({ key: live.secretText, backupKey: backup.secretText, testKey: testKey.secretText, rules: { mode: 'automatic' }, logger }));
  signer?.announce('outgoing connection');
  assert.equal(logger.lines.length, 2);
  assert.deepEqual(logger.lines.map((line) => [line.level, line.code]), [['info', 'signing_on'], ['warn', 'signing_automatic_mode']]);
  assert.equal(signer?.startupLine('outgoing connection and signing route').endsWith('; outgoing connection and signing route'), true);
  const line = logger.lines[0]?.message ?? '';
  assert.equal(
    line,
    `Clikgate signing is on: live key ${live.publicKey.keyId} (secret key), backup key ${backup.publicKey.keyId} (secret key), test key ${testKey.publicKey.keyId} (secret key); keys from code; rules code; mode automatic; outgoing connection`,
  );
  assert.equal(logger.lines[1]?.message, AUTOMATIC_WARNING);
  for (const item of [live, backup, testKey]) assert.ok(!line.includes(item.secretText.slice(10)), 'a key is in the start-up line');
  // A logger without an info level still gets the line
  const warnOnly = { lines: [] as string[], warn(message: string) { this.lines.push(message); }, error() {} };
  (await createSigner(base({ key: live.secretText, rules: { app: { other_paths: 'refuse' } }, logger: warnOnly })))?.announce('signing route');
  assert.equal(warnOnly.lines.length, 1);
  assert.match(warnOnly.lines[0] ?? '', /; signing route$/);
});

test('while no app page is listed and any may be opened, every start says so', async () => {
  const open = memoryLogger();
  (await createSigner(base({ key: live.secretText, logger: open })))?.announce('outgoing connection');
  assert.deepEqual(open.lines.map((line) => [line.level, line.code]), [['info', 'signing_on'], ['warn', 'signing_app_paths_open']]);
  assert.equal(open.lines[1]?.message, OPEN_PATHS_WARNING);
  for (const rules of [{ app: { paths: ['/offers/*'] } }, { app: { other_paths: 'refuse' } }]) {
    const listed = memoryLogger();
    (await createSigner(base({ key: live.secretText, rules, logger: listed })))?.announce();
    assert.deepEqual(listed.lines.map((line) => line.code), ['signing_on']);
  }
});

test('the settings file is named by its whole path, however long: a path is not a secret', async () => {
  const long = '/var/folders/zz/0123456789abcdefghijklmnopqrstuvwxyz/T/payease-production/config/clikgate-signing.yaml';
  assert.ok(long.length > 60);
  const logger = memoryLogger();
  const signer = await createSigner(base({ key: live.secretText, rules: long, readFile: () => 'mode: rules\n', logger }));
  assert.ok(signer);
  assert.equal(signer.status().rules, long);
  signer.announce('outgoing connection');
  assert.ok(logger.lines[0]?.message.includes(`; rules ${long}; mode rules; outgoing connection`), logger.lines[0]?.message);
  // A file that can't be read is another matter: what stands in that variable may be a key, and the error cuts it
  const unreadable = await createSigner(base({ key: live.secretText, rules: long, readFile: () => { throw new Error('ENOENT'); } })).then(() => '', (error: Error) => error.message);
  assert.ok(unreadable.includes('/var/folders…') && !unreadable.includes('clikgate-signing.yaml'), unreadable);
  // And a path that holds what could be a key never shows it, in the line or in the status
  const withKey = `/etc/${backup.secretText}/clikgate-signing.yaml`;
  const odd = await createSigner(base({ key: live.secretText, rules: withKey, readFile: () => 'mode: rules\n' }));
  assert.equal(odd?.status().rules, '/etc/cgsk_…/clikgate-signing.yaml');
  assert.ok(!(odd?.startupLine() ?? '').includes(backup.secretText.slice(12, 40)));
});

test('a signer never shows a key: not as JSON, not printed, not inspected, not in an error', async () => {
  const requestKey = `cgrk_${'k'.repeat(52)}`;
  const env = { APPROVAL_SECRET: 'whsec_do_not_print_this_secret_value', CLIKGATE_SIGNING_KEY: other.secretText };
  const signer = await createSigner(base({ key: live.secretText, backupKey: backup.secretText, testKey: testKey.secretText, requestKey, env, rules: { mode: 'approval', approval: { webhook: { url: 'https://admin.payease.example/approvals', secret_env: 'APPROVAL_SECRET' } } } }));
  assert.ok(signer);
  const secrets = [live.secretText, backup.secretText, testKey.secretText, other.secretText, requestKey, env.APPROVAL_SECRET, Buffer.from(live.secret).toString('hex'), Buffer.from(live.secret).toString('base64')];
  const shown = [
    JSON.stringify(signer),
    JSON.stringify({ clikgate: { signing: signer } }),
    inspect(signer),
    inspect(signer, { depth: 12, showHidden: true }),
    inspect({ client: { signer } }, { depth: 12 }),
    String(signer),
    `${Object.keys(signer).join(',')} ${Object.getOwnPropertyNames(signer).join(',')}`,
    JSON.stringify(signer.status()),
    JSON.stringify(signer.signingKeys('live')),
    inspect(signer.signingKeys('live'), { depth: 12, showHidden: true }),
    inspect(signer.rules, { depth: 12 }),
  ];
  for (const text of shown) for (const secret of secrets) assert.ok(!text.includes(secret.slice(8, 28)), `a secret is in: ${text.slice(0, 80)}`);
  // What it does show: key IDs
  assert.match(JSON.stringify(signer), new RegExp(live.publicKey.keyId));
  // A secret key by itself
  const parsed = parseSecretKey(live.secretText);
  for (const text of [JSON.stringify(parsed), inspect(parsed), inspect(parsed, { showHidden: true, depth: 5 }), String(parsed), JSON.stringify({ ...parsed }), Object.keys(parsed).join(',')]) {
    assert.ok(!text.includes(Buffer.from(live.secret).toString('hex').slice(0, 16)) && !/\b180,|\b209,/.test(text), `key bytes are in: ${text}`);
  }
  assert.equal(JSON.stringify(parsed), '{"role":"live","algorithm":"ed25519"}');
  assert.equal(parsed.bytes.length, 32);
});

test('a key put into the wrong setting or variable is never repeated in the error', async () => {
  const secret = backup.secretText;
  const requestKey = `cgrk_${'k'.repeat(52)}`;
  const readFile = (): string => {
    throw new Error('ENOENT');
  };
  const wrong: Array<() => Promise<unknown> | unknown> = [
    () => createSigner(base({ env: { CLIKGATE_SIGNING_KEY: live.secretText, CLIKGATE_SIGNING_ALLOWED_IPS: secret } })),
    () => createSigner(base({ env: { CLIKGATE_SIGNING_KEY: live.secretText, CLIKGATE_SIGNING_RULES: secret }, readFile })),
    () => createSigner(base({ env: { CLIKGATE_SIGNING_KEY: live.secretText, CLIKGATE_SIGNING_REQUEST_KEY: secret } })),
    () => createSigner(base({ env: { CLIKGATE_SIGNING_KEY: requestKey } })),
    () => createSigner(base({ env: { CLIKGATE_SIGNING_KEY: `${secret}x` } })),
    () => createSigner(base({ env: { CLIKGATE_SIGNING_TEST_KEY: secret } })),
    () => createSigner(base({ key: live.secretText, allowedIps: [requestKey] })),
    () => createSigner(base({ key: live.secretText, rules: { web: { domains: [secret] } } })),
    () => createSigner(base({ key: live.secretText, rules: { app: { paths: [secret], schemes: [requestKey] } } })),
    () => createSigner(base({ key: live.secretText, rules: { [secret]: true } })),
    () => createSigner(base({ key: live.secretText, rules: { organization: secret } })),
    () => createSigner(base({ key: live.secretText, rules: { public_keys: [secret] } })),
    () => createSigner(base({ key: live.secretText, rules: { keys: { live: secret } } })),
    () => parseRules(`web:\n  domains: [${secret}]\n`),
    () => parseRules(`${secret}: 1\n`),
    () => parseRules(`mode: ${requestKey}\n`),
    () => parseRules(`text:\n  placeholders: ["${secret}"]\n`),
    () => parseRules(`approval:\n  webhook:\n    url: https://${secret}.example/\n    secret_env: ${requestKey}\n`),
  ];
  for (const run of wrong) {
    let message = '';
    try {
      await run();
    } catch (error) {
      assert.ok(error instanceof SigningConfigurationError || error instanceof RulesError, String(error));
      message = `${error.message} ${inspect(error)} ${JSON.stringify(error)}`;
    }
    assert.notEqual(message, '', 'no error was raised');
    for (const text of [secret, requestKey]) assert.ok(!message.includes(text.slice(10, 30)), `a key is in: ${message.slice(0, 160)}`);
  }
});

test('the settings file is read as bytes, and bytes that are not UTF-8 stop the start', async () => {
  const readFile = (): Uint8Array => Uint8Array.from([0x6d, 0x6f, 0x64, 0x65, 0x3a, 0x20, 0xe9, 0x0a]);
  assert.equal(await code(() => createSigner(base({ key: live.secretText, rules: '/etc/latin1.yaml', readFile }))), 'signing_rules_invalid');
  const good = await createSigner(base({ key: live.secretText, rules: '/etc/ok.yaml', readFile: () => new TextEncoder().encode('mode: automatic\n') }));
  assert.equal(good?.status().mode, 'automatic');
});

test('how many proxies stand in front comes from the option, else from the variable', async () => {
  const withEnv = await createSigner(base({ env: { CLIKGATE_SIGNING_KEY: live.secretText, CLIKGATE_SIGNING_TRUSTED_PROXIES: '2' } }));
  assert.equal(withEnv?.trustedProxies, 2);
  assert.equal((await createSigner(base({ key: live.secretText, trustedProxies: 1, env: { CLIKGATE_SIGNING_TRUSTED_PROXIES: '2' } })))?.trustedProxies, 1);
  assert.equal((await createSigner(base({ env: { CLIKGATE_SIGNING_KEY: live.secretText, CLIKGATE_SIGNING_TRUSTED_PROXIES: 'two' } })))?.trustedProxies, 0);
});

test('a server takes only the modes its connection covers', async () => {
  const signer = await createSigner(base({ key: live.secretText, testKey: testKey.secretText }));
  const refused = await signer?.handle(request([document()]), { modes: ['test'] });
  assert.deepEqual(refused?.status === 'refused' ? refused.reasons.map((reason) => reason.code) : null, ['mode_not_served']);
  assert.equal((await signer?.handle(request([document()])))?.status, 'signed');
  assert.equal((await signer?.handle(request([document({ mode: 'test' })], { mode: 'test' }), { modes: ['test'] }))?.status, 'signed');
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

test('a wildcard among the web domains needs the link domains stated, and warns at every start while there are none', async () => {
  await assert.rejects(createSigner(base({ key: live.secretText, rules: { web: { domains: ['*.payease.com'] } } })), /link_domains/);
  const none = memoryLogger();
  (await createSigner(base({ key: live.secretText, rules: { web: { domains: ['*.payease.com'], link_domains: [] }, app: { other_paths: 'refuse' } }, logger: none })))?.announce();
  assert.deepEqual(none.lines.map((line) => line.code), ['signing_on', 'signing_wildcard_without_link_domains']);
  assert.equal(none.lines[1]?.message, WILDCARD_WARNING);
  const listed = memoryLogger();
  (await createSigner(base({ key: live.secretText, rules: { web: { domains: ['*.payease.com'], link_domains: ['go.payease.com'] }, app: { other_paths: 'refuse' } }, logger: listed })))?.announce();
  assert.deepEqual(listed.lines.map((line) => line.code), ['signing_on']);
});

test('a preview lasts half an hour from the moment it is signed, however long it waited for a person', async () => {
  let now = NOW;
  let decided = false;
  const signer = await createSigner(base({ key: live.secretText, rules: { mode: 'approval' }, approve: (view) => (decided ? view.approve(view.documents_sha256) : 'pending'), now: () => now * 1000 }));
  const asked = document({ preview: { device: 'pvd_01JE0000000000000000000060' }, not_after: null });
  const offer = (state: string | null) => signer?.handle(request([asked], { purpose: 'preview', expires_at: now + 900, signer_state: state }));
  const first = await offer(null);
  assert.equal(first?.status, 'held');
  // Forty minutes later a person approves: the preview is signed then, for half an hour from then
  now = NOW + 2400;
  decided = true;
  const second = await offer(first?.status === 'held' ? first.signer_state : null);
  assert.equal(second?.status, 'signed');
  const signed = second?.status === 'signed' ? (second.signed_documents ?? []) : [];
  assert.equal(signed.length, 1);
  const read = readMessageDocument(signed[0] as string);
  assert.equal(read.ok && read.document.not_after, NOW + 2400 + 1800);
  // A preview that names its own end is not a request a signer takes
  const own = await signer?.handle(request([document({ preview: { device: 'pvd_01JE0000000000000000000060' }, not_after: now + 60 })], { id: 'sgr_2', purpose: 'preview', expires_at: now + 900 }));
  assert.deepEqual(own?.status === 'refused' ? own.reasons.map((reason) => [reason.code, reason.path]) : null, [['invalid_document', '/not_after']]);
});

test('the starter settings file is the built-in rules, written out', async () => {
  const { readFileSync } = await import('node:fs');
  const { parseRules, loadRules } = await import('../src/rules-file.js');
  const starter = parseRules(readFileSync('deploy/clikgate-signing.yaml', 'utf8'));
  assert.deepEqual({ ...starter, source: '' }, { ...loadRules(null), source: '' });
});

test('the hourly limit counts requests, not offers, in the last hour only', async () => {
  let now = NOW;
  const signer = await createSigner(base({ key: live.secretText, rules: { limits: { requests_per_hour: 2 } }, now: () => now * 1000 }));
  const statuses: string[] = [];
  const offer = async (id: string, step: number): Promise<void> => {
    now = NOW + step;
    const response = await signer?.handle(request([document()], { id, expires_at: now + 900 }));
    statuses.push(response?.status === 'refused' ? (response.reasons[0]?.code ?? '') : (response?.status ?? ''));
  };
  await offer('sgr_1', 0);
  await offer('sgr_2', 1);
  await offer('sgr_3', 2);
  // The same request offered again is the same request
  await offer('sgr_1', 3);
  await offer('sgr_2', 4);
  await offer('sgr_4', 3600);
  await offer('sgr_5', 3601);
  await offer('sgr_6', 3602);
  assert.deepEqual(statuses, ['signed', 'signed', 'rate_limited', 'signed', 'signed', 'signed', 'signed', 'rate_limited']);
});

test('a request that is waiting for approval is offered again as often as it takes, whatever the limit', async () => {
  let now = NOW;
  const signer = await createSigner(base({ key: live.secretText, rules: { mode: 'approval', limits: { requests_per_hour: 1 } }, approve: () => 'pending', now: () => now * 1000 }));
  let state: string | null = null;
  const statuses: string[] = [];
  for (let minute = 0; minute < 15; minute += 1) {
    now = NOW + minute * 60;
    const response: SigningResponse | undefined = await signer?.handle(request([document()], { expires_at: now + 900, signer_state: state }));
    statuses.push(response?.status ?? '');
    if (response?.status === 'held') state = response.signer_state;
  }
  assert.deepEqual([...new Set(statuses)], ['held']);
  // Another request is one too many
  const second = await signer?.handle(request([document()], { id: 'sgr_2', expires_at: now + 900 }));
  assert.deepEqual(second?.status === 'refused' ? second.reasons.map((reason) => reason.code) : null, ['rate_limited']);
});
