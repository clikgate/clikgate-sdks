// The signed delivery settings and withdrawal notices: what the signer signs and refuses, what waits for a person,
// and what an app does with them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClikgateApi } from '../src/api.js';
import { approvalPage } from '../src/approval-page.js';
import type { FetchLike } from '../src/approval.js';
import { canonicalize } from '../src/canonical.js';
import { MAX_SIGNED_VERSION, readSettingsDocument, readWithdrawalNotice, writeWithdrawalNotice } from '../src/document.js';
import { createSigner, type SignerOptions } from '../src/engine.js';
import type { SigningResponse } from '../src/request.js';
import { RulesError, loadRules, parseRules } from '../src/rules-file.js';
import { SIGNATURE_PURPOSES, signDocument, verifyDocument } from '../src/signature.js';
import { FLOOR_LIMITS, SETTINGS_NAME, acceptSettings, acceptWithdrawal, newAppState, settingsInForce, trustedKeys, verifyManifest, verifyMessage } from '../src/verify.js';
import { NOW, ORG, key, memoryLogger } from './helpers.js';

const live = key('ed25519 live key 1');
const backup = key('ed25519 backup key 1');
const testKey = key('ed25519 test key 1');
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

const settings = (change: Record<string, unknown> = {}, inner: Record<string, unknown> = {}): string =>
  canonicalize({
    v: 1,
    type: 'inapp_settings',
    org: ORG,
    mode: 'live',
    version: 7,
    not_after: NOW + 30 * 86400,
    settings: { limits: { per_day: 1, per_week: 3, overlays_per_session: 1 }, quiet: { defaults: true, screens: ['checkout'], words: [] }, web_domains: null, ...inner },
    ...change,
  } as never);
const message = (version: number, change: Record<string, unknown> = {}): string =>
  canonicalize({ v: 1, type: 'inapp_message', org: ORG, mode: 'live', apps: 'all', message_id: 'iam_1', version, variant: null, preview: false, not_before: null, not_after: NOW + 86400, message: { schema_version: 1 }, ...change } as never);
const request = (purpose: string, documents: string[], change: Record<string, unknown> = {}) => ({
  protocol: 1,
  id: 'sgr_1',
  purpose,
  organization_id: ORG,
  mode: 'live',
  created_at: NOW,
  expires_at: NOW + 900,
  publisher: { type: 'user', email: 'ada@payease.com', role: 'marketing' },
  approver: null,
  documents,
  ...change,
});
/** What a withdrawal brings with it: the message it takes away, as `by` signed it. */
const shows = async (text: string = message(4), by = live, purpose: 'inapp-message' | 'withdrawal' | 'inapp-settings' = 'inapp-message') => ({
  withdraws: { documents: [text], signatures: [[await signDocument(by.signingKey, purpose, utf8(text))]] },
});
const base = (extra: SignerOptions = {}): SignerOptions => ({ key: live.secretText, env: {}, now: () => NOW * 1000, logger: memoryLogger(), ...extra });
const reasonsOf = (response: SigningResponse) => (response.status === 'refused' ? response.reasons : []);
const app = { keys: trustedKeys([live.publicKey.text, backup.publicKey.text, testKey.publicKey.text]), mode: 'live' as const, platform: 'android' as const, identifier: 'com.payease.app' };

test('the two purposes are purposes of their own', async () => {
  assert.ok(SIGNATURE_PURPOSES.includes('inapp-settings') && SIGNATURE_PURPOSES.includes('withdrawal'));
  const text = utf8(settings());
  const signature = await signDocument(live.signingKey, 'inapp-settings', text);
  assert.ok(verifyDocument(live.publicKey, 'inapp-settings', text, signature));
  for (const other of ['inapp-message', 'withdrawal', 'revocation', 'setup-check', 'approval'] as const) assert.ok(!verifyDocument(live.publicKey, other, text, signature), other);
});

test('settings are signed for the purpose inapp-settings, with every key of the mode', async () => {
  const signer = await createSigner(base({ backupKey: backup.secretText }));
  assert.ok(signer);
  const text = settings();
  const response = await signer.handle(request('settings', [text]));
  assert.equal(response.status, 'signed');
  if (response.status !== 'signed') return;
  assert.deepEqual(response.signatures[0]?.map((item) => item.kid), [live.publicKey.keyId, backup.publicKey.keyId]);
  assert.ok(verifyDocument(live.publicKey, 'inapp-settings', utf8(text), response.signatures[0]?.[0] as never));
  assert.ok(!verifyDocument(live.publicKey, 'inapp-message', utf8(text), response.signatures[0]?.[0] as never));
  assert.equal(response.signed_documents, undefined);
});

test('the ceilings of the settings file bound the signed settings, in every mode', async () => {
  for (const mode of ['rules', 'approval', 'automatic']) {
    const signer = await createSigner(base({ rules: { mode, delivery: { max_per_day: 2, max_per_week: 5, max_overlays_per_session: 1 } }, approve: (view) => view.approve(view.documents_sha256, 'ngozi') }));
    assert.ok(signer);
    const over = await signer.handle(request('settings', [settings({}, { limits: { per_day: 3, per_week: 6, overlays_per_session: 2 } })]));
    assert.deepEqual(reasonsOf(over), [
      { code: 'limit_too_high', message: 'Your signing rules allow at most 2 a day', document: 0, path: '/settings/limits/per_day', value: '2' },
      { code: 'limit_too_high', message: 'Your signing rules allow at most 5 a week', document: 0, path: '/settings/limits/per_week', value: '5' },
      { code: 'limit_too_high', message: 'Your signing rules allow at most 1 a session', document: 0, path: '/settings/limits/overlays_per_session', value: '1' },
    ]);
    assert.equal((await signer.handle(request('settings', [settings({}, { limits: { per_day: 2, per_week: 5, overlays_per_session: 1 } })]))).status, 'signed', mode);
  }
});

test('the built-in quiet words stay on unless the settings file says they may be turned off', async () => {
  const off = settings({}, { quiet: { defaults: false, screens: [], words: [] } });
  for (const rules of [null, { delivery: { allow_quiet_defaults_off: false } }, { mode: 'automatic' }]) {
    const signer = await createSigner(base(rules === null ? {} : { rules }));
    assert.ok(signer);
    assert.deepEqual(reasonsOf(await signer.handle(request('settings', [off]))), [{ code: 'quiet_defaults_required', message: 'Your signing rules keep the built-in quiet screens on', document: 0, path: '/settings/quiet/defaults' }]);
  }
  const allowed = await createSigner(base({ rules: { delivery: { allow_quiet_defaults_off: true } } }));
  assert.ok(allowed);
  assert.equal((await allowed.handle(request('settings', [off]))).status, 'signed');
});

test('the delivery ceilings read from a file and from code, and nothing unknown is let through', () => {
  assert.deepEqual(loadRules(null).delivery, { maxPerDay: 50, maxPerWeek: 200, maxOverlaysPerSession: 5, allowQuietDefaultsOff: false });
  assert.deepEqual(parseRules('delivery:\n  max_per_day: 2\n  allow_quiet_defaults_off: true\n').delivery, { maxPerDay: 2, maxPerWeek: 200, maxOverlaysPerSession: 5, allowQuietDefaultsOff: true });
  for (const yaml of ['delivery:\n  max_per_day: 51\n', 'delivery:\n  max_per_week: 0\n', 'delivery:\n  max_overlays_per_session: 6\n', 'delivery:\n  allow_quiet_defaults_off: maybe\n', 'delivery:\n  per_day: 1\n']) {
    assert.throws(() => parseRules(yaml), RulesError, yaml);
  }
});

test('live settings wait for a person in approval mode; a withdrawal does only where the settings ask', async () => {
  let asked = 0;
  const signer = await createSigner(
    base({
      testKey: testKey.secretText,
      rules: { mode: 'approval' },
      approve: () => {
        asked += 1;
        return 'pending';
      },
    }),
  );
  assert.ok(signer);
  assert.equal((await signer.handle(request('settings', [settings()]))).status, 'held');
  assert.equal(asked, 1);
  // Test settings wait only when Test messages do
  assert.equal((await signer.handle(request('settings', [settings({ mode: 'test' })], { mode: 'test' }))).status, 'signed');
  assert.equal(asked, 1);
  const notice = writeWithdrawalNotice(ORG, 'live', 'iam_1', 4, NOW);
  const response = await signer.handle(request('withdraw', [notice], await shows()));
  assert.equal(response.status, 'signed');
  assert.equal(asked, 1);
  if (response.status === 'signed') assert.ok(verifyDocument(live.publicKey, 'withdrawal', utf8(notice), response.signatures[0]?.[0] as never));
  // With approval.withdrawals a withdrawal waits like a message; what shows nothing is refused before anyone is asked
  const careful = await createSigner(
    base({
      rules: { mode: 'approval', approval: { withdrawals: true } },
      approve: () => {
        asked += 1;
        return 'pending';
      },
    }),
  );
  assert.ok(careful);
  assert.equal((await careful.handle(request('withdraw', [notice], await shows()))).status, 'held');
  assert.equal(asked, 2);
  assert.deepEqual(reasonsOf(await careful.handle(request('withdraw', [notice]))).map((reason) => reason.code), ['withdrawal_not_proven']);
  assert.equal(asked, 2);
});

test('a withdrawal is signed only for a message this signer signed, up to the version it signed', async () => {
  const signer = await createSigner(base({ backupKey: backup.secretText, testKey: testKey.secretText }));
  assert.ok(signer);
  const notice = (version: number, id = 'iam_1') => writeWithdrawalNotice(ORG, 'live', id, version, NOW);
  const codes = async (text: string, change: Record<string, unknown> = {}) => reasonsOf(await signer.handle(request('withdraw', [text], change))).map((reason) => reason.code);
  const refusal = { code: 'withdrawal_not_proven', message: 'Clikgate asked to take a message away without showing that your signing service signed it' };
  assert.deepEqual(reasonsOf(await signer.handle(request('withdraw', [notice(4)]))), [refusal]);
  assert.deepEqual(await codes(notice(4), await shows()), []);
  assert.deepEqual(await codes(notice(1), await shows()), []);
  // Never past the version that was signed: the versions still to come can't be taken away
  assert.deepEqual(await codes(notice(5), await shows()), ['withdrawal_not_proven']);
  assert.deepEqual(await codes(notice(MAX_SIGNED_VERSION), await shows()), ['withdrawal_not_proven']);
  // Another message, a preview, a signature by another key or for another purpose show nothing
  assert.deepEqual(await codes(notice(4, 'iam_2'), await shows()), ['withdrawal_not_proven']);
  assert.deepEqual(await codes(notice(4), await shows(message(4, { preview: { device: 'pvd_1' }, not_after: NOW + 1800 }))), ['withdrawal_not_proven']);
  assert.deepEqual(await codes(notice(4), await shows(message(4), key('ed25519 live key 2'))), ['withdrawal_not_proven']);
  assert.deepEqual(await codes(notice(4), await shows(message(4), live, 'withdrawal')), ['withdrawal_not_proven']);
  assert.deepEqual(await codes(notice(4), await shows(message(4), testKey)), ['withdrawal_not_proven']);
  assert.deepEqual(await codes(notice(4), { withdraws: 'yes' }), ['withdrawal_not_proven']);
  // The backup key's signature counts, and a message that ended long ago can still be taken away
  assert.deepEqual(await codes(notice(4), await shows(message(4), backup)), []);
  assert.deepEqual(await codes(notice(4), await shows(message(4, { not_after: NOW - 400 * 86400 }))), []);
});

test('withdrawals are counted apart from the other requests: 60 an hour unless the settings say otherwise', async () => {
  assert.equal(loadRules(null).limits.withdrawalsPerHour, 60);
  assert.equal(loadRules(null).approval.withdrawals, false);
  assert.equal(parseRules('limits:\n  withdrawals_per_hour: 0\n').limits.withdrawalsPerHour, 0);
  assert.throws(() => parseRules('limits:\n  withdrawals_per_hour: -1\n'), RulesError);
  assert.throws(() => parseRules('approval:\n  withdrawals: maybe\n'), RulesError);
  let now = NOW;
  const signer = await createSigner(base({ rules: { limits: { withdrawals_per_hour: 2 } }, now: () => now * 1000 }));
  assert.ok(signer);
  const notice = writeWithdrawalNotice(ORG, 'live', 'iam_1', 4, NOW);
  const proof = await shows();
  const ask = async (id: string, change: Record<string, unknown> = proof) => (await signer.handle(request('withdraw', [notice], { id, expires_at: now + 900, ...change }))).status;
  assert.equal(await ask('sgr_1'), 'signed');
  assert.equal(await ask('sgr_2'), 'signed');
  // The same one again is not counted again; a third one is refused; what shows nothing was never counted
  assert.equal(await ask('sgr_1'), 'signed');
  assert.deepEqual(reasonsOf(await signer.handle(request('withdraw', [notice], { id: 'sgr_3', ...proof }))).map((reason) => reason.code), ['rate_limited']);
  assert.deepEqual(reasonsOf(await signer.handle(request('withdraw', [notice], { id: 'sgr_4' }))).map((reason) => reason.code), ['withdrawal_not_proven']);
  // Messages and settings are not held back by it
  assert.equal((await signer.handle(request('settings', [settings()], { id: 'sgr_5' }))).status, 'signed');
  now += 3601;
  assert.equal(await ask('sgr_3'), 'signed');
});

test('settings that allow every web domain are refused where the file lists the domains it allows', async () => {
  const signer = await createSigner(base({ rules: { web: { domains: ['payease.com'] } } }));
  assert.ok(signer);
  assert.deepEqual(reasonsOf(await signer.handle(request('settings', [settings()]))), [
    { code: 'domain_not_allowed', message: 'Your signing rules list the web domains a message may open. These settings would allow every domain', document: 0, path: '/settings/web_domains' },
  ]);
  assert.equal((await signer.handle(request('settings', [settings({}, { web_domains: [] })]))).status, 'signed');
  assert.equal((await signer.handle(request('settings', [settings({}, { web_domains: ['pay.payease.com'] })]))).status === 'refused', true);
  const automatic = await createSigner(base({ rules: { mode: 'automatic', web: { domains: ['payease.com'] } } }));
  assert.ok(automatic);
  assert.equal((await automatic.handle(request('settings', [settings()]))).status, 'signed');
});

test('a withdrawal is signed whoever asked, and refused only for what it is', async () => {
  const signer = await createSigner(base({ rules: { publishers: { email_domains: ['payease.com'], roles: ['admin'] } } }));
  assert.ok(signer);
  const notice = writeWithdrawalNotice(ORG, 'live', 'iam_1', 4, NOW);
  // The same account may not publish a message or settings
  assert.deepEqual(reasonsOf(await signer.handle(request('settings', [settings()]))).map((reason) => reason.code), ['publisher_not_allowed']);
  const proof = await shows();
  assert.equal((await signer.handle(request('withdraw', [notice], proof))).status, 'signed');
  const codes = async (documents: string[], change: Record<string, unknown> = {}) => reasonsOf(await signer.handle(request('withdraw', documents, { ...proof, ...change }))).map((reason) => reason.code);
  assert.deepEqual(await codes([notice, notice]), ['invalid_request']);
  assert.deepEqual(await codes([writeWithdrawalNotice('org_other', 'live', 'iam_1', 4, NOW)]), ['organization_mismatch']);
  assert.deepEqual(await codes([writeWithdrawalNotice(ORG, 'test', 'iam_1', 4, NOW)]), ['mode_mismatch']);
  assert.deepEqual(await codes([message(4)]), ['unsupported_document']);
  assert.deepEqual(await codes([notice], { expires_at: NOW - 1, created_at: NOW - 10 }), ['request_expired']);
  assert.throws(() => writeWithdrawalNotice(ORG, 'live', 'iam_1', MAX_SIGNED_VERSION + 1, NOW));
});

test('a document of one kind is never signed as another', async () => {
  const signer = await createSigner(base());
  assert.ok(signer);
  const notice = writeWithdrawalNotice(ORG, 'live', 'iam_1', 4, NOW);
  const codes = async (purpose: string, text: string) => reasonsOf(await signer.handle(request(purpose, [text]))).map((reason) => reason.code);
  assert.deepEqual(await codes('publish', settings()), ['unsupported_document']);
  assert.deepEqual(await codes('publish', notice), ['unsupported_document']);
  assert.deepEqual(await codes('settings', notice), ['unsupported_document']);
  assert.deepEqual(await codes('settings', message(1)), ['unsupported_document']);
  assert.deepEqual(await codes('withdraw', settings()), ['unsupported_document']);
  assert.deepEqual(await codes('setup_check', settings()), ['unsupported_document']);
  // A purpose the signer doesn't know is a request it can't read
  assert.deepEqual(await codes('unpublish', notice), ['invalid_request']);
  assert.ok(readSettingsDocument(settings()).ok && readWithdrawalNotice(notice).ok);
});

test('a withdrawn version is never shown again, and a later one is', async () => {
  const sign = async (text: string, purpose: 'inapp-message' | 'withdrawal') => ({ signed: text, signatures: [await signDocument(live.signingKey, purpose, utf8(text))] });
  const entry = async (version: number) => ({ id: 'iam_1', version, variant: null, ...(await sign(message(version), 'inapp-message')) });
  const state = newAppState();
  assert.ok(verifyMessage(await entry(4), app, state, NOW).ok);
  const notice = await sign(writeWithdrawalNotice(ORG, 'live', 'iam_1', 4, NOW), 'withdrawal');
  // Through a manifest: the withdrawal is taken in before the messages beside it
  const results = verifyManifest({ withdrawals: [notice], messages: [await entry(4), await entry(3)] }, app, state, NOW);
  assert.deepEqual(results.map((result) => (result.ok ? 'ok' : result.failure)), ['older_version', 'older_version']);
  // Withheld later, it still counts
  assert.equal(verifyMessage(await entry(4), app, state, NOW).ok, false);
  assert.ok(verifyMessage(await entry(5), app, state, NOW).ok);
  // A notice signed as a message, or by a key of the other mode, counts for nothing
  const fresh = newAppState();
  assert.equal(acceptWithdrawal(await sign(notice.signed, 'inapp-message'), app, fresh), null);
  assert.equal(acceptWithdrawal({ signed: notice.signed, signatures: [await signDocument(testKey.signingKey, 'withdrawal', utf8(notice.signed))] }, app, fresh), null);
  assert.equal(fresh.versions.size, 0);
});

test('signed settings replace the unsigned ones, are never rolled back, and leave a floor when they end', async () => {
  const sign = async (text: string) => ({ signed: text, signatures: [await signDocument(live.signingKey, 'inapp-settings', utf8(text))] });
  const loose = { limits: { per_day: 50, per_week: 200, overlays_per_session: 5 }, quiet_screens: [], quiet_words: ['promo'], web_domains: null };
  const state = newAppState();
  assert.equal(settingsInForce(loose, app, state, NOW).source, 'unsigned');
  assert.equal(settingsInForce(loose, app, state, NOW).quiet_defaults, true);
  const v7 = await sign(settings({ not_after: NOW + 100 }));
  assert.ok(acceptSettings(v7, app, state, NOW).ok);
  assert.equal(state.versions.get(SETTINGS_NAME), 7);
  assert.deepEqual(settingsInForce(loose, app, state, NOW).limits, { overlays_per_session: 1, per_day: 1, per_week: 3 });
  const older = acceptSettings(await sign(settings({ version: 6 }, { limits: { per_day: 50, per_week: 200, overlays_per_session: 5 } })), app, state, NOW);
  assert.deepEqual(older, { ok: false, failure: 'older_version' });
  assert.equal(settingsInForce(loose, app, state, NOW).source, 'signed');
  // Once they end, and nothing newer came, the unsigned settings don't come back
  const later = settingsInForce(loose, app, state, NOW + 100);
  assert.equal(later.source, 'floor');
  assert.deepEqual(later.limits, FLOOR_LIMITS);
  assert.equal(later.quiet_defaults, true);
});

test('the review page shows settings as what they are', async () => {
  const posts: string[] = [];
  const fetch: FetchLike = (_url, init) => {
    posts.push(init.body ?? '');
    return Promise.resolve({ status: 200, text: () => Promise.resolve('ok') });
  };
  const signer = await createSigner(
    base({ rules: { mode: 'approval', approval: { links: { base_url: 'https://admin.payease.example/clikgate/approvals', slack_webhook_env: 'SLACK_HOOK' } } }, env: { SLACK_HOOK: 'https://hooks.slack.example/T1/B1/x' }, fetch }),
  );
  assert.ok(signer);
  const text = settings({}, { quiet: { defaults: true, screens: ['<b>checkout</b>'], words: [] }, web_domains: ['payease.com'] });
  const asked = request('settings', [text]);
  assert.equal((await signer.handle(asked)).status, 'held');
  const chat = (JSON.parse(posts[0] ?? '{}') as { text: string }).text;
  assert.match(chat, /^The delivery settings of your in-app messages \(live\) are waiting for your approval/);
  const link = /https:\/\/admin\.payease\.example\/clikgate\/approvals\?token=\S+/.exec(chat)?.[0] ?? '';
  const api: ClikgateApi = { mode: 'live', lease: () => Promise.resolve({ requests: [], revoked_key_ids: [] }), result: () => Promise.resolve('accepted'), getRequest: () => Promise.resolve(asked), submitApproval: () => Promise.resolve(), submitRevocation: () => Promise.resolve() };
  const shown = await approvalPage(signer, api, fetch)({ method: 'GET', url: link.replace('https://admin.payease.example', ''), headers: {}, body: new Uint8Array(0) });
  assert.equal(shown.status, 200);
  for (const part of ['<th>Version</th><td>7</td>', '<th>Messages a day, at most</th><td>1</td>', '&lt;b&gt;checkout&lt;/b&gt;', '<code>payease.com</code>', 'Approve and sign']) assert.ok(shown.body.includes(part), part);
  assert.ok(!shown.body.includes('<b>checkout</b>'));
});
