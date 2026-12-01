// Approval: the webhook, the links and the review page, with nothing kept on the signer between requests.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClikgateApi } from '../src/api.js';
import { approvalPage } from '../src/approval-page.js';
import { makeToken, readToken, reviewUrl, webhookSignature, type FetchLike } from '../src/approval.js';
import { hexEncode, sha256 } from '../src/bytes.js';
import { canonicalize } from '../src/canonical.js';
import { documentsDigest } from '../src/document.js';
import { createSigner, type Signer } from '../src/engine.js';
import { NOW, ORG, key, memoryLogger } from './helpers.js';

const live = key('ed25519 live key 1');
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const IMAGE = Buffer.from('fake image bytes');
const CHECKSUM = hexEncode(sha256(new Uint8Array(IMAGE)));
const document = (text = 'Fund your <b>wallet</b> & win') =>
  canonicalize({
    v: 1, type: 'inapp_message', org: ORG, mode: 'live', apps: [{ id: 'app_1', platform: 'ios', identifier: 'com.payease.app' }], message_id: 'iam_1', version: 1, variant: null, preview: false, not_before: null, not_after: NOW + 86400,
    message: {
      schema_version: 1,
      format: 'dialog',
      content: { schema_version: 1, root: { id: 'r', type: 'container', children: [{ id: 'i', type: 'image', asset_id: 'ias_1', alt: 'alt' }, { id: 'b', type: 'button', text: 'cta', action: { type: 'deep_link', path: '/wallet/fund' } }] } },
      translations: { en: { title: text, cta: 'Add money', alt: 'A wallet' } },
      assets: { ias_1: { width: 10, height: 10, variants: { '1x': { sha256: CHECKSUM, bytes: IMAGE.length, content_type: 'image/png' } } } },
      links: {},
    },
  });
const request = (documents: string[], change: Record<string, unknown> = {}) => ({
  protocol: 1, id: 'sgr_1', purpose: 'publish', organization_id: ORG, mode: 'live', created_at: NOW, expires_at: NOW + 900,
  publisher: { type: 'user', email: 'ada@payease.com', role: 'marketing' }, approver: null, documents,
  info: { message_name: 'Black <Friday>', asset_urls: { [CHECKSUM]: 'https://assets.clikgate.example/a.png' } },
  ...change,
});
const ok = (body: unknown) => ({ status: 200, text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)) });

test('the approval webhook gets the request signed with the organisation\'s own secret, and only "approved" approves', async () => {
  const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  let answer: unknown = { decision: 'pending' };
  let status = 200;
  const fetch: FetchLike = (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body ?? '' });
    return Promise.resolve({ status, text: () => Promise.resolve(JSON.stringify(answer)) });
  };
  const logger = memoryLogger();
  const settings = { mode: 'approval', approval: { webhook: { url: 'https://admin.payease.example/approvals', secret_env: 'APPROVAL_SECRET' } } };
  const signer = await createSigner({ key: live.secretText, rules: settings, env: { APPROVAL_SECRET: 'our-own-secret' }, fetch, now: () => NOW * 1000, logger });
  assert.ok(signer);
  const text = document();
  assert.equal((await signer.handle(request([text]))).status, 'held');
  const call = calls[0];
  assert.equal(call?.url, 'https://admin.payease.example/approvals');
  assert.equal(call?.headers['Clikgate-Signing-Signature'], webhookSignature(call?.body ?? '', 'our-own-secret', NOW));
  const sent = JSON.parse(call?.body ?? '{}') as { type: string; request: { documents: string[]; documents_sha256: string; publisher: { email: string } } };
  assert.equal(sent.type, 'clikgate.signing.approval_request');
  assert.deepEqual(sent.request.documents, [text]);
  assert.equal(sent.request.documents_sha256, documentsDigest([text]));
  assert.equal(sent.request.publisher.email, 'ada@payease.com');
  answer = { decision: 'approved', approver: 'ngozi@payease.com' };
  assert.equal((await signer.handle(request([text]))).status, 'signed');
  answer = { decision: 'refused' };
  const refused = await signer.handle(request([text]));
  assert.deepEqual(refused.status === 'refused' ? refused.reasons.map((reason) => reason.code) : null, ['refused_by_approver']);
  // Anything that isn't a clear yes or no keeps the request on hold
  for (const [body, code] of [[{ decision: 'yes' }, 200], [{ ok: true }, 200], [{ decision: 'approved' }, 500]] as const) {
    answer = body;
    status = code;
    assert.equal((await signer.handle(request([text]))).status, 'held');
  }
  assert.ok(logger.lines.some((line) => line.code === 'approval_webhook_failed'));
  const noSecret = await createSigner({ key: live.secretText, rules: settings, env: {}, fetch, now: () => NOW * 1000, logger: memoryLogger() });
  status = 200;
  answer = { decision: 'approved' };
  assert.equal((await noSecret?.handle(request([text])))?.status, 'held', 'no secret, no approval');
});

async function linkSetup(): Promise<{ signer: Signer; posts: Array<{ url: string; body: string }>; logger: ReturnType<typeof memoryLogger>; fetch: FetchLike }> {
  const posts: Array<{ url: string; body: string }> = [];
  const fetch: FetchLike = (url, init) => {
    if (url === 'https://assets.clikgate.example/a.png') return Promise.resolve({ status: 200, text: () => Promise.resolve(''), bytes: () => Promise.resolve(new Uint8Array(IMAGE)) });
    posts.push({ url, body: init.body ?? '' });
    return Promise.resolve(ok('ok'));
  };
  const logger = memoryLogger();
  const settings = { mode: 'approval', approval: { links: { base_url: 'https://admin.payease.example/clikgate/approvals', slack_webhook_env: 'SLACK_HOOK' } } };
  const signer = await createSigner({ key: live.secretText, rules: settings, env: { SLACK_HOOK: 'https://hooks.slack.example/T1/B1/x' }, fetch, now: () => NOW * 1000, logger });
  assert.ok(signer);
  return { signer, posts, logger, fetch };
}

test('approval links: sent once, remembered without the signer keeping anything, decided on the review page', async () => {
  const { signer, posts, fetch } = await linkSetup();
  const text = document();
  const first = await signer.handle(request([text]));
  assert.equal(first.status, 'held');
  assert.equal(posts.length, 1);
  assert.equal(posts[0]?.url, 'https://hooks.slack.example/T1/B1/x');
  const slack = (JSON.parse(posts[0]?.body ?? '{}') as { text: string }).text;
  assert.match(slack, /published in Clikgate by ada@payease\.com/);
  const link = /https:\/\/admin\.payease\.example\/clikgate\/approvals\?token=\S+/.exec(slack)?.[0] ?? '';
  assert.ok(link !== '');
  // Offered again with the state Clikgate carried back: no second message is sent
  const state = first.status === 'held' ? first.signer_state : '';
  assert.equal((await signer.handle(request([text], { signer_state: state }))).status, 'held');
  assert.equal(posts.length, 1);
  // Offered again without the state (Clikgate lost or dropped it): the link is sent again, nothing is signed
  assert.equal((await signer.handle(request([text]))).status, 'held');
  assert.equal(posts.length, 2);

  // The review page, served by the organisation's own server
  const handed: string[] = [];
  const stored: { request: unknown } = { request: request([text]) };
  const api: ClikgateApi = {
    mode: 'live',
    lease: () => Promise.resolve({ requests: [], revoked_key_ids: [] }),
    result: () => Promise.resolve('accepted'),
    getRequest: () => Promise.resolve(stored.request),
    submitApproval: (_id, token) => {
      handed.push(token);
      return Promise.resolve();
    },
    submitRevocation: () => Promise.resolve(),
  };
  const page = approvalPage(signer, api, fetch);
  const url = link.replace('https://admin.payease.example', '');
  const shown = await page({ method: 'GET', url, headers: {}, body: new Uint8Array(0) });
  assert.equal(shown.status, 200);
  assert.match(shown.headers['Content-Security-Policy'] ?? '', /default-src 'none'/);
  assert.equal(shown.headers['Referrer-Policy'], 'no-referrer');
  // Everything from the request is shown as text, never as markup
  assert.ok(shown.body.includes('Fund your &lt;b&gt;wallet&lt;/b&gt; &amp; win'));
  assert.ok(shown.body.includes('Black &lt;Friday&gt;'));
  assert.ok(!shown.body.includes('<b>wallet</b>'));
  assert.ok(shown.body.includes('Opens the app page /wallet/fund'));
  assert.ok(shown.body.includes(`data:image/png;base64,${IMAGE.toString('base64')}`), 'the image is shown once its checksum is verified');
  assert.equal(handed.length, 0, 'opening the link decides nothing');

  const token = decodeURIComponent(url.slice(url.indexOf('token=') + 6));
  const decided = await page({ method: 'POST', url: '/clikgate/approvals', headers: {}, body: utf8(new URLSearchParams({ token, decision: 'approved', approver: 'Ngozi\u0000<admin>' }).toString()) });
  assert.equal(decided.status, 200);
  assert.equal(handed.length, 1);
  const decision = readToken(handed[0] as string, signer.publicKeys());
  assert.deepEqual([decision?.type, decision?.decision, decision?.request_id, decision?.documents_sha256, decision?.approver], ['approval', 'approved', 'sgr_1', documentsDigest([text]), 'Ngozi <admin>']);

  // Clikgate offers the request again with the decision: now it is signed
  const signed = await signer.handle(request([text], { approvals: handed, signer_state: state }));
  assert.equal(signed.status, 'signed');
  // The same decision does not approve other content
  const swapped = await signer.handle(request([document('Enjoy 50% off')], { approvals: handed }));
  assert.equal(swapped.status, 'held');
  // And if what Clikgate holds has changed, the page says so and records nothing
  stored.request = request([document('Enjoy 50% off')]);
  const changed = await page({ method: 'POST', url: '/clikgate/approvals', headers: {}, body: utf8(new URLSearchParams({ token, decision: 'approved', approver: 'x' }).toString()) });
  assert.equal(changed.status, 409);
  assert.equal(handed.length, 1);
});

test('the review page refuses links it did not make, expired links and images that do not match', async () => {
  const { signer, fetch } = await linkSetup();
  const text = document();
  const api: ClikgateApi = { mode: 'live', lease: () => Promise.resolve({ requests: [], revoked_key_ids: [] }), result: () => Promise.resolve('accepted'), getRequest: () => Promise.resolve(request([text])), submitApproval: () => Promise.reject(new Error('unreachable')), submitRevocation: () => Promise.resolve() };
  const page = approvalPage(signer, api, fetch);
  const get = (token: string) => page({ method: 'GET', url: `/approvals?token=${encodeURIComponent(token)}`, headers: {}, body: new Uint8Array(0) });
  assert.equal((await get('nonsense')).status, 403);
  assert.equal((await page({ method: 'GET', url: '/approvals', headers: {}, body: new Uint8Array(0) })).status, 403);
  const stranger = await makeToken(key('ed25519 live key 9').signingKey, { v: 1, type: 'approval_link', request_id: 'sgr_1', documents_sha256: documentsDigest([text]), expires_at: NOW + 3600 });
  assert.equal((await get(stranger)).status, 403);
  const expired = await makeToken(live.signingKey, { v: 1, type: 'approval_link', request_id: 'sgr_1', documents_sha256: documentsDigest([text]), expires_at: NOW - 1 });
  assert.equal((await get(expired)).status, 403);
  // A decision token is not a link, and a link is not a decision
  const good = await reviewUrl({ request: { id: 'sgr_1' } as never, digest: documentsDigest([text]), keys: [live.signingKey], nowSeconds: NOW }, 'https://x.example/a');
  const linkToken = decodeURIComponent(good.slice(good.indexOf('token=') + 6));
  const held = await signer.handle(request([text], { approvals: [linkToken] }));
  assert.equal(held.status, 'held');
  // An image that isn't what will be signed is not shown
  const wrongImage: FetchLike = () => Promise.resolve({ status: 200, text: () => Promise.resolve(''), bytes: () => Promise.resolve(new Uint8Array(Buffer.from('another image'))) });
  const shown = await approvalPage(signer, api, wrongImage)({ method: 'GET', url: `/approvals?token=${encodeURIComponent(linkToken)}`, headers: {}, body: new Uint8Array(0) });
  assert.equal(shown.status, 200);
  assert.ok(shown.body.includes('does not match the checksum'));
  assert.ok(!shown.body.includes('data:image'));
  // The decision can't be recorded when Clikgate can't be reached: the page says so
  const failed = await page({ method: 'POST', url: '/approvals', headers: {}, body: utf8(new URLSearchParams({ token: linkToken, decision: 'refused', approver: 'x' }).toString()) });
  assert.equal(failed.status, 502);
  assert.equal((await page({ method: 'DELETE', url: '/approvals', headers: {}, body: new Uint8Array(0) })).status, 405);
});
