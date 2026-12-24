// Renewing what was approved: in approval mode a renewal of what this signer signed, with nothing changed but its
// end, is signed without a second approval. Anything else about it waits for a person like any request.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renewsWhatWasSigned } from '../src/approval.js';
import { canonicalize } from '../src/canonical.js';
import { createSigner } from '../src/engine.js';
import { readRenews, readRequest } from '../src/request.js';
import { signDocument } from '../src/signature.js';
import { NOW, ORG, key, memoryLogger } from './helpers.js';

const live = key('ed25519 live key 1');
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const DAY = 86400;
const document = (notAfter: number | null, change: Record<string, unknown> = {}): string =>
  canonicalize({
    v: 1, type: 'inapp_message', org: ORG, mode: 'live', apps: 'all', message_id: 'iam_1', version: 3, variant: null, preview: false, not_before: null, not_after: notAfter,
    ...change,
    message: { schema_version: 1, content: { schema_version: 1, root: { id: 'r', type: 'container', children: [] } }, translations: {}, assets: {}, links: {} },
  });
const request = (documents: string[], change: Record<string, unknown> = {}): Record<string, unknown> => ({
  protocol: 1, id: 'sgr_1', purpose: 'publish', organization_id: ORG, mode: 'live', created_at: NOW, expires_at: NOW + 900,
  publisher: { type: 'user', email: 'ada@payease.com', role: 'marketing' }, approver: null, documents, info: { reason: 'renewal' },
  ...change,
});
const before = document(NOW + 10 * DAY);
const after = document(NOW + 40 * DAY);
const proof = async (text = before): Promise<Record<string, unknown>> => ({ renews: { documents: [text], signatures: [[await signDocument(live.signingKey, 'inapp-message', utf8(text))]] } });

test('a renewal of unchanged content is signed without the approver, and the log says so without the document', async () => {
  const logger = memoryLogger();
  let asked = 0;
  const signer = await createSigner({
    key: live.secretText,
    rules: { mode: 'approval' },
    approve: () => {
      asked += 1;
      return 'pending';
    },
    env: {},
    now: () => NOW * 1000,
    logger,
  });
  assert.ok(signer);
  const response = await signer.handle(request([after], await proof()));
  assert.equal(response.status, 'signed');
  assert.equal(asked, 0);
  const lines = logger.lines.filter((line) => line.code === 'signing_renewed_unchanged');
  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.level, 'info');
  assert.ok(lines[0]?.message.includes('sgr_1'));
  for (const line of logger.lines) {
    assert.ok(!line.message.includes('inapp_message') && !line.message.includes(live.secretText) && !line.message.includes(live.publicKey.keyId));
  }
  // The same request without what it renews waits, and then the approver is asked
  assert.equal((await signer.handle(request([after]))).status, 'held');
  assert.equal(asked, 1);
});

test('the switch in settings given in code turns it off', async () => {
  for (const [renewUnchanged, status] of [[false, 'held'], [true, 'signed'], [undefined, 'signed']] as const) {
    const signer = await createSigner({
      key: live.secretText,
      rules: { mode: 'approval', approval: renewUnchanged === undefined ? {} : { renew_unchanged: renewUnchanged } },
      approve: () => 'pending',
      env: {},
      now: () => NOW * 1000,
      logger: memoryLogger(),
    });
    assert.ok(signer);
    assert.equal((await signer.handle(request([after], await proof()))).status, status);
    assert.equal(signer.rules.approval.renewUnchanged, renewUnchanged ?? true);
  }
  await assert.rejects(async () => {
    const signer = await createSigner({ key: live.secretText, rules: { mode: 'approval', approval: { renew_unchanged: 'no' } }, env: {}, logger: memoryLogger() });
    assert.equal(signer, null);
    throw new Error('refused');
  });
});

test('a signature that ran out a second ago renews nothing, whatever the clock of the request says', async () => {
  let clock = NOW;
  const signer = await createSigner({ key: live.secretText, rules: { mode: 'approval' }, approve: () => 'pending', env: {}, now: () => clock * 1000, logger: memoryLogger() });
  assert.ok(signer);
  const body = request([after], { ...(await proof()), expires_at: NOW + 20 * DAY });
  clock = NOW + 10 * DAY - 1;
  assert.equal((await signer.handle({ ...body, id: 'sgr_a' })).status, 'signed');
  clock = NOW + 10 * DAY;
  assert.equal((await signer.handle({ ...body, id: 'sgr_b' })).status, 'held');
});

test('what a renewal brings is read strictly and never refuses the request', () => {
  const signature = { kid: 'k', sig: 's' };
  assert.deepEqual(readRenews({ documents: ['a'], signatures: [[signature]] }, 1), { documents: ['a'], signatures: [[signature]] });
  for (const value of [null, undefined, 7, 'x', [], {}, { documents: ['a'] }, { documents: 'a', signatures: [[signature]] }, { documents: ['a'], signatures: [signature] }, { documents: ['a'], signatures: [[]] }, { documents: ['a'], signatures: [[{ kid: 1, sig: 's' }]] }, { documents: ['a', 'b'], signatures: [[signature], [signature]] }, { documents: ['a'], signatures: [new Array(9).fill(signature)] }]) {
    assert.equal(readRenews(value, 1), null);
  }
  const read = readRequest(request([after], { renews: { documents: 7 } }));
  assert.ok(read.ok);
  assert.equal(read.ok && read.request.renews, null);
});

test('the proof is held to the keys it is given, the purpose of the request and the clock', async () => {
  const read = readRequest(request([after], await proof()));
  assert.ok(read.ok);
  if (!read.ok) return;
  assert.equal(renewsWhatWasSigned(read.request, [live.publicKey], NOW), true);
  assert.equal(renewsWhatWasSigned(read.request, [], NOW), false);
  assert.equal(renewsWhatWasSigned(read.request, [key('ed25519 live key 2').publicKey], NOW), false);
  assert.equal(renewsWhatWasSigned(read.request, [live.publicKey], NOW + 10 * DAY), false);
  assert.equal(renewsWhatWasSigned({ ...read.request, purpose: 'preview' }, [live.publicKey], NOW), false);
  assert.equal(renewsWhatWasSigned({ ...read.request, purpose: 'withdraw' }, [live.publicKey], NOW), false);
  assert.equal(renewsWhatWasSigned({ ...read.request, purpose: 'settings' }, [live.publicKey], NOW), false);
  assert.equal(renewsWhatWasSigned({ ...read.request, renews: null }, [live.publicKey], NOW), false);
});
