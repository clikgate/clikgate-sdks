// Approval: the callback, the webhook, the links and the review page, with nothing kept on the signer between
// requests, and every decision tied to the exact documents it is for.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClikgateApi } from '../src/api.js';
import { approvalPage } from '../src/approval-page.js';
import { chatText, makeToken, readToken, reviewUrl, webhookSignature, type FetchLike } from '../src/approval.js';
import { hexEncode, sha256 } from '../src/bytes.js';
import { canonicalize } from '../src/canonical.js';
import { documentsDigest } from '../src/document.js';
import { createSigner, type Signer } from '../src/engine.js';
import { NOW, ORG, key, memoryLogger } from './helpers.js';

const live = key('ed25519 live key 1');
const testKey = key('ed25519 test key 1');
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const IMAGE = Buffer.from('fake image bytes');
const CHECKSUM = hexEncode(sha256(new Uint8Array(IMAGE)));
const OTHER_IMAGE = Buffer.from('another picture, with other words in it');
const OTHER_CHECKSUM = hexEncode(sha256(new Uint8Array(OTHER_IMAGE)));
const HOST = 'assets.clikgate.example';
const document = (text = 'Fund your <b>wallet</b> & win', change: Record<string, unknown> = {}, messageChange: Record<string, unknown> = {}) =>
  canonicalize({
    v: 1, type: 'inapp_message', org: ORG, mode: 'live', apps: [{ id: 'app_1', platform: 'ios', identifier: 'com.payease.app' }], message_id: 'iam_1', version: 3, variant: null, preview: false, not_before: null, not_after: NOW + 86400,
    ...change,
    message: {
      schema_version: 1,
      format: 'dialog',
      content: { schema_version: 1, root: { id: 'r', type: 'container', children: [{ id: 'i', type: 'image', asset_id: 'ias_1', alt: 'alt' }, { id: 'b', type: 'button', text: 'cta', action: { type: 'deep_link', path: '/wallet/fund' } }] } },
      translations: { en: { title: text, cta: 'Add money', alt: 'A wallet' } },
      assets: { ias_1: { width: 10, height: 10, variants: { '1x': { sha256: CHECKSUM, bytes: IMAGE.length, content_type: 'image/png' } } } },
      links: {},
      ...messageChange,
    },
  });
const request = (documents: string[], change: Record<string, unknown> = {}) => ({
  protocol: 1, id: 'sgr_1', purpose: 'publish', organization_id: ORG, mode: 'live', created_at: NOW, expires_at: NOW + 900,
  publisher: { type: 'user', email: 'ada@payease.com', role: 'marketing' }, approver: null, documents,
  info: { message_name: 'Black <Friday>', asset_urls: { [CHECKSUM]: `https://${HOST}/a.png`, [OTHER_CHECKSUM]: `https://${HOST}/b.png` } },
  ...change,
});
const ok = (body: unknown) => ({ status: 200, text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)) });
const codes = (response: { status: string; reasons?: Array<{ code: string }> }): string[] | null => (response.status === 'refused' ? (response.reasons ?? []).map((reason) => reason.code) : null);

test('an answer from the callback counts only when it is for the documents in front of the signer', async () => {
  const logger = memoryLogger();
  let answer: (view: { documents_sha256: string; approve(documentsSha256: string, approver?: string): unknown; refuse(documentsSha256: string, approver?: string): unknown }) => unknown = () => 'pending';
  const signer = await createSigner({ key: live.secretText, rules: { mode: 'approval' }, approve: (view) => answer(view) as never, env: {}, now: () => NOW * 1000, logger });
  assert.ok(signer);
  const text = document();
  assert.equal((await signer.handle(request([text]))).status, 'held');
  answer = (view) => view.approve(view.documents_sha256, 'ngozi@payease.com');
  assert.equal((await signer.handle(request([text]))).status, 'signed');
  answer = (view) => view.refuse(view.documents_sha256);
  assert.deepEqual(codes(await signer.handle(request([text]))), ['refused_by_approver']);
  // The helper names what the caller's tool decided about: a hash it kept from another day's documents moves nothing
  answer = (view) => view.approve('0'.repeat(64), 'ngozi@payease.com');
  assert.equal((await signer.handle(request([text]))).status, 'held');
  answer = (view) => view.approve(undefined as unknown as string);
  assert.equal((await signer.handle(request([text]))).status, 'held');
  answer = (view) => ({ decision: 'approved', documents_sha256: view.documents_sha256 });
  assert.equal((await signer.handle(request([text]))).status, 'signed');
  // The bare word is not an answer for anything in particular
  for (const bare of ['approved', 'refused', { decision: 'approved' }, { decision: 'refused' }, { decision: 'approved', documents_sha256: '0'.repeat(64) }, true, null, 'yes']) {
    answer = () => bare;
    assert.equal((await signer.handle(request([text]))).status, 'held', JSON.stringify(bare));
  }
  assert.ok(logger.lines.some((line) => line.code === 'approval_answer_not_tied'));

  // A tool that remembers its decision by the request's ID answers for the documents it saw, not for whatever
  // Clikgate sends under that ID next
  const remembered = new Map<string, string>();
  answer = (view) => {
    const id = 'sgr_1';
    if (!remembered.has(id)) remembered.set(id, view.documents_sha256);
    return { decision: 'approved', documents_sha256: remembered.get(id) };
  };
  assert.equal((await signer.handle(request([text]))).status, 'signed');
  assert.equal((await signer.handle(request([document('Send your savings to our new account')]))).status, 'held', 'an approval was moved to other documents');
});

test('the approval webhook gets the request signed with the organisation\'s own secret, and its answer names the documents', async () => {
  const calls: Array<{ url: string; headers: Record<string, string>; body: string; maxBytes: number | undefined; timeoutMs: number | undefined }> = [];
  let answer: unknown = { decision: 'pending' };
  let status = 200;
  const fetch: FetchLike = (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body ?? '', maxBytes: init.maxBytes, timeoutMs: init.timeoutMs });
    return Promise.resolve({ status, text: () => Promise.resolve(JSON.stringify(answer)) });
  };
  const logger = memoryLogger();
  const settings = { mode: 'approval', approval: { webhook: { url: 'https://admin.payease.example/approvals', secret_env: 'APPROVAL_SECRET' } } };
  const signer = await createSigner({ key: live.secretText, rules: settings, env: { APPROVAL_SECRET: 'our-own-secret' }, fetch, now: () => NOW * 1000, logger });
  assert.ok(signer);
  const text = document();
  const digest = documentsDigest([text]);
  assert.equal((await signer.handle(request([text]))).status, 'held');
  const call = calls[0];
  assert.equal(call?.url, 'https://admin.payease.example/approvals');
  assert.equal(call?.headers['Clikgate-Signing-Signature'], webhookSignature(call?.body ?? '', 'our-own-secret', NOW));
  // The call has a deadline and its answer a size
  assert.ok((call?.maxBytes ?? 0) > 0 && (call?.maxBytes ?? 0) <= 1_048_576 && (call?.timeoutMs ?? 0) > 0);
  const sent = JSON.parse(call?.body ?? '{}') as { type: string; request: { documents: string[]; documents_sha256: string; publisher: { email: string } } };
  assert.equal(sent.type, 'clikgate.signing.approval_request');
  assert.deepEqual(sent.request.documents, [text]);
  assert.equal(sent.request.documents_sha256, digest);
  assert.equal(sent.request.publisher.email, 'ada@payease.com');
  answer = { decision: 'approved', documents_sha256: digest, approver: 'ngozi@payease.com' };
  assert.equal((await signer.handle(request([text]))).status, 'signed');
  answer = { decision: 'refused', documents_sha256: digest };
  assert.deepEqual(codes(await signer.handle(request([text]))), ['refused_by_approver']);
  // Anything that isn't a clear yes or no for these documents keeps the request on hold
  for (const [body, code] of [
    [{ decision: 'approved' }, 200],
    [{ decision: 'approved', documents_sha256: documentsDigest([document('other')]) }, 200],
    [{ decision: 'yes', documents_sha256: digest }, 200],
    [{ ok: true }, 200],
    [{ decision: 'approved', documents_sha256: digest }, 500],
  ] as const) {
    answer = body;
    status = code;
    assert.equal((await signer.handle(request([text]))).status, 'held', JSON.stringify(body));
  }
  assert.ok(logger.lines.some((line) => line.code === 'approval_webhook_failed'));
  assert.ok(logger.lines.some((line) => line.code === 'approval_answer_not_tied'));
  const noSecret = await createSigner({ key: live.secretText, rules: settings, env: {}, fetch, now: () => NOW * 1000, logger: memoryLogger() });
  status = 200;
  answer = { decision: 'approved', documents_sha256: digest };
  assert.equal((await noSecret?.handle(request([text])))?.status, 'held', 'no secret, no approval');
});

interface LinkSetup {
  signer: Signer;
  posts: Array<{ url: string; body: string; headers: Record<string, string> }>;
  fetched: Array<{ url: string; maxBytes: number | undefined }>;
  logger: ReturnType<typeof memoryLogger>;
  fetch: FetchLike;
}

async function linkSetup(links: Record<string, unknown> = {}, env: Record<string, string> = {}, keys: Record<string, string> = {}): Promise<LinkSetup> {
  const posts: LinkSetup['posts'] = [];
  const fetched: LinkSetup['fetched'] = [];
  const fetch: FetchLike = (url, init) => {
    if (init.method === 'GET') {
      fetched.push({ url, maxBytes: init.maxBytes });
      const bytes = url.endsWith('/a.png') ? IMAGE : url.endsWith('/b.png') ? OTHER_IMAGE : null;
      return bytes === null ? Promise.reject(new Error('not found')) : Promise.resolve({ status: 200, text: () => Promise.resolve(''), bytes: () => Promise.resolve(new Uint8Array(bytes)) });
    }
    posts.push({ url, body: init.body ?? '', headers: init.headers });
    return Promise.resolve(ok('ok'));
  };
  const logger = memoryLogger();
  const settings = { mode: 'approval', approval: { links: { base_url: 'https://admin.payease.example/clikgate/approvals', slack_webhook_env: 'SLACK_HOOK', image_hosts: [HOST], ...links } } };
  const signer = await createSigner({ key: live.secretText, ...keys, rules: settings, env: { SLACK_HOOK: 'https://hooks.slack.example/T1/B1/x', ...env }, fetch, now: () => NOW * 1000, logger });
  assert.ok(signer);
  return { signer, posts, fetched, logger, fetch };
}

const apiFor = (stored: { request: unknown }, handed: string[] = []): ClikgateApi => ({
  mode: 'live',
  lease: () => Promise.resolve({ requests: [], revoked_key_ids: [] }),
  result: () => Promise.resolve('accepted'),
  getRequest: () => Promise.resolve(stored.request),
  submitApproval: (_id, token) => {
    handed.push(token);
    return Promise.resolve();
  },
  submitRevocation: () => Promise.resolve(),
});
const tokenOf = (url: string): string => decodeURIComponent(url.slice(url.indexOf('token=') + 6));
const form = (fields: Record<string, string>): Uint8Array => utf8(new URLSearchParams(fields).toString());

test('approval links: sent once, remembered without the signer keeping anything, decided on the review page', async () => {
  const { signer, posts, fetch, fetched } = await linkSetup();
  const text = document();
  const first = await signer.handle(request([text]));
  assert.equal(first.status, 'held');
  assert.equal(posts.length, 1);
  assert.equal(posts[0]?.url, 'https://hooks.slack.example/T1/B1/x');
  const slack = (JSON.parse(posts[0]?.body ?? '{}') as { text: string }).text;
  // What Clikgate reports is shown as code, with nothing a chat tool would read as markup
  assert.match(slack, /published in Clikgate by `ada@payease\.com`/);
  assert.ok(slack.includes('`Black &lt;Friday&gt;` (live)'));
  const link = /https:\/\/admin\.payease\.example\/clikgate\/approvals\?token=\S+/.exec(slack)?.[0] ?? '';
  assert.ok(link !== '');
  // Offered again with the state Clikgate carried back: no second message is sent
  const state = first.status === 'held' ? first.signer_state : '';
  assert.equal((await signer.handle(request([text], { signer_state: state }))).status, 'held');
  assert.equal(posts.length, 1);
  // Offered again and again without the state (Clikgate lost or dropped it): this process sent the link once, and
  // that is enough. Nothing is signed
  for (let i = 0; i < 5; i += 1) assert.equal((await signer.handle(request([text]))).status, 'held');
  assert.equal(posts.length, 1);
  // Other content under the same request is another thing to approve: it gets its own link
  assert.equal((await signer.handle(request([document('Enjoy 50% off')]))).status, 'held');
  assert.equal(posts.length, 2);

  // The review page, served by the organisation's own server
  const handed: string[] = [];
  const stored: { request: unknown } = { request: request([text]) };
  const page = approvalPage(signer, apiFor(stored, handed), fetch);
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
  // What the document itself says: which message, which version, which mode, where and until when
  for (const part of ['<code>iam_1</code>', '<th>Version</th><td>3</td>', '<th>Mode</th><td>live</td>', 'com.payease.app (ios)', '<th>format</th>']) assert.ok(shown.body.includes(part), part);
  assert.ok(shown.body.includes(`data:image/png;base64,${IMAGE.toString('base64')}`), 'the image is shown once its checksum is verified');
  assert.ok(shown.body.includes('Approve and sign'));
  assert.deepEqual(fetched[0], { url: `https://${HOST}/a.png`, maxBytes: 1_048_576 });
  assert.equal(handed.length, 0, 'opening the link decides nothing');

  const token = tokenOf(url);
  const decided = await page({ method: 'POST', url: '/clikgate/approvals', headers: {}, body: form({ token, decision: 'approved', approver: 'Ngozi\u0000<admin>' }) });
  assert.equal(decided.status, 200);
  assert.equal(handed.length, 1);
  const decision = readToken(handed[0] as string, signer.publicKeys());
  assert.deepEqual([decision?.type, decision?.decision, decision?.request_id, decision?.mode, decision?.documents_sha256, decision?.approver], ['approval', 'approved', 'sgr_1', 'live', documentsDigest([text]), 'Ngozi <admin>']);

  // Clikgate offers the request again with the decision: now it is signed
  const signed = await signer.handle(request([text], { approvals: handed, signer_state: state }));
  assert.equal(signed.status, 'signed');
  // The same decision does not approve other content
  const swapped = await signer.handle(request([document('Enjoy 50% off')], { approvals: handed }));
  assert.equal(swapped.status, 'held');
  // And if what Clikgate holds has changed, the page says so and records nothing
  stored.request = request([document('Enjoy 50% off')]);
  const changed = await page({ method: 'POST', url: '/clikgate/approvals', headers: {}, body: form({ token, decision: 'approved', approver: 'x' }) });
  assert.equal(changed.status, 409);
  assert.equal(handed.length, 1);
});

test('a process sends only so many approval links an hour; a request over that waits and gets its link later', async () => {
  let now = NOW;
  const posts: string[] = [];
  const fetch: FetchLike = (_url, init) => {
    posts.push(init.body ?? '');
    return Promise.resolve(ok('ok'));
  };
  const logger = memoryLogger();
  const settings = { mode: 'approval', approval: { links: { base_url: 'https://admin.payease.example/clikgate/approvals', slack_webhook_env: 'SLACK_HOOK', max_per_hour: 3 } } };
  const signer = await createSigner({ key: live.secretText, rules: settings, env: { SLACK_HOOK: 'https://hooks.slack.example/T1/B1/x' }, fetch, now: () => now * 1000, logger });
  assert.ok(signer);
  const text = document();
  const offer = (id: string) => signer.handle(request([text], { id, created_at: now, expires_at: now + 900 }));
  // Whoever controls Clikgate makes up ten requests: three links go out, the others wait without one
  for (let i = 0; i < 10; i += 1) {
    const answer = await offer(`sgr_flood_${i}`);
    assert.equal(answer.status, 'held');
    assert.equal(answer.status === 'held' ? answer.hold.retry_after : 0, i < 3 ? 300 : 60);
  }
  assert.equal(posts.length, 3);
  const told = (): number => logger.lines.filter((line) => line.code === 'approval_links_limit').length;
  assert.equal(told(), 7);
  // A waiting request is offered again every minute: it is told once an hour, not every time
  for (let minute = 1; minute <= 20; minute += 1) {
    now = NOW + minute * 60;
    assert.equal((await offer('sgr_flood_5')).status, 'held');
  }
  assert.equal(told(), 7);
  assert.equal(posts.length, 3);
  // Nothing is refused: an hour later there is room again, and a waiting request gets its link
  now = NOW + 3601;
  assert.equal((await offer('sgr_flood_9')).status, 'held');
  assert.equal(posts.length, 4);
  // The default is thirty an hour
  const usual = await createSigner({ key: live.secretText, rules: { mode: 'approval', approval: { links: { base_url: 'https://admin.payease.example/a', slack_webhook_env: 'SLACK_HOOK' } } }, env: {}, now: () => NOW * 1000, logger: memoryLogger() });
  assert.equal(usual?.rules.approval.links?.maxPerHour, 30);
});

test('behind the organisation\'s own sign-in, the decision carries who is signed in and the page asks for no name', async () => {
  const { signer, posts, fetch } = await linkSetup();
  const text = document();
  assert.equal((await signer.handle(request([text]))).status, 'held');
  const slack = (JSON.parse(posts[0]?.body ?? '{}') as { text: string }).text;
  const url = (/https:\/\/admin\.payease\.example(\/clikgate\/approvals\?token=\S+)/.exec(slack)?.[1] ?? '') as string;
  const handed: string[] = [];
  const page = approvalPage(signer, apiFor({ request: request([text]) }, handed), fetch);
  const shown = await page({ method: 'GET', url, headers: {}, body: new Uint8Array(0), approver: 'ngozi@payease.com <admin>' });
  assert.equal(shown.status, 200);
  assert.ok(shown.body.includes('Deciding as ngozi@payease.com &lt;admin&gt;.'));
  assert.ok(!shown.body.includes('name="approver"'));
  // A name typed into the form doesn't replace the one from the sign-in
  const decided = await page({ method: 'POST', url: '/clikgate/approvals', headers: {}, body: form({ token: tokenOf(url), decision: 'refused', approver: 'someone else' }), approver: 'ngozi@payease.com <admin>' });
  assert.equal(decided.status, 200);
  assert.equal(readToken(handed[0] as string, signer.publicKeys())?.approver, 'ngozi@payease.com <admin>');
});

test('a link made with the test key never opens the door to a Live message', async () => {
  const { signer, fetch } = await linkSetup({}, {}, { testKey: testKey.secretText });
  const text = document();
  const handed: string[] = [];
  const page = approvalPage(signer, apiFor({ request: request([text]) }, handed), fetch);
  const link = (payload: Record<string, unknown>, by = live.signingKey) => makeToken(by, { v: 1, type: 'approval_link', request_id: 'sgr_1', mode: 'live', documents_sha256: documentsDigest([text]), expires_at: NOW + 3600, ...payload });
  const open = async (token: string) => (await page({ method: 'GET', url: `/approvals?token=${encodeURIComponent(token)}`, headers: {}, body: new Uint8Array(0) })).status;
  const approve = async (token: string) => (await page({ method: 'POST', url: '/approvals', headers: {}, body: form({ token, decision: 'approved', approver: 'dev' }) })).status;
  // The live key's own link works
  assert.equal(await open(await link({})), 200);
  // The test key is loaded here and is this signer's own key, but it signs Test messages only
  const byTestKey = await link({}, testKey.signingKey);
  assert.equal(await open(byTestKey), 403);
  assert.equal(await approve(byTestKey), 403);
  // A link the test key made for "test" can't be used on a Live request either
  const forTest = await link({ mode: 'test' }, testKey.signingKey);
  assert.equal(await open(forTest), 409);
  assert.equal(await approve(forTest), 409);
  // And a link without a mode is no link
  const { mode: _mode, ...noMode } = { v: 1, type: 'approval_link', request_id: 'sgr_1', mode: 'live', documents_sha256: documentsDigest([text]), expires_at: NOW + 3600 };
  assert.equal(await open(await makeToken(live.signingKey, noMode)), 403);
  assert.equal(handed.length, 0);
  // A decision signed with the test key is no decision on a Live request
  const { decisionToken } = await import('../src/approval.js');
  const forged = await decisionToken(testKey.signingKey, 'sgr_1', 'live', documentsDigest([text]), 'approved', 'dev', NOW);
  assert.equal((await signer.handle(request([text], { approvals: [forged] }))).status, 'held');
});

test('the review page shows everything that would be signed, and offers no approval for what it could not show', async () => {
  const { signer, fetch, fetched } = await linkSetup();
  // One image with three sizes: two show one picture, the third another. A text that is only a placeholder, with
  // its fallback. An image that differs by language. A text of the app's own
  const text = document('{campaign_name}', {}, {
    content: {
      schema_version: 1,
      root: { id: 'r', type: 'container', children: [{ id: 'i', type: 'image', asset_id: 'ias_1', alt: 'alt' }, { id: 't', type: 'text', text: 'title', translation_key: 'promo.title' }] },
    },
    assets: {
      ias_1: {
        width: 10,
        height: 10,
        variants: {
          '1x': { sha256: CHECKSUM, bytes: IMAGE.length, content_type: 'image/png' },
          '2x': { sha256: CHECKSUM, bytes: IMAGE.length, content_type: 'image/png' },
          '9x': { sha256: OTHER_CHECKSUM, bytes: OTHER_IMAGE.length, content_type: 'image/png' },
        },
      },
    },
    placeholder_fallbacks: { campaign_name: { en: 'Your account is at risk. Our agent will phone you shortly' } },
    image_overrides: { fr: { i: 'ias_1' } },
    trigger: { type: 'screen', screen: 'home' },
  });
  const link = tokenOf(await reviewUrl({ request: { id: 'sgr_1', mode: 'live' } as never, digest: documentsDigest([text]), keys: [live.signingKey], nowSeconds: NOW }, 'https://x.example/a'));
  const handed: string[] = [];
  const get = (page: ReturnType<typeof approvalPage>) => page({ method: 'GET', url: `/approvals?token=${encodeURIComponent(link)}`, headers: {}, body: new Uint8Array(0) });
  const post = (page: ReturnType<typeof approvalPage>, decision: string) => page({ method: 'POST', url: '/approvals', headers: {}, body: form({ token: link, decision, approver: 'x' }) });

  const stored = { request: request([text]) as Record<string, unknown> };
  const page = approvalPage(signer, apiFor(stored, handed), fetch);
  const shown = await get(page);
  assert.equal(shown.status, 200);
  // Both pictures, each once, with the sizes that show it
  assert.ok(shown.body.includes(`data:image/png;base64,${IMAGE.toString('base64')}`));
  assert.ok(shown.body.includes(`data:image/png;base64,${OTHER_IMAGE.toString('base64')}`));
  assert.ok(shown.body.includes('Sizes: 1x, 2x') && shown.body.includes('Sizes: 9x'));
  assert.deepEqual(fetched.map((item) => item.url), [`https://${HOST}/a.png`, `https://${HOST}/b.png`]);
  // The fallback text, the image per language, the app's own text, and the rest of what is signed
  assert.ok(shown.body.includes('Your account is at risk. Our agent will phone you shortly'));
  assert.ok(shown.body.includes('Images that differ by language'));
  assert.ok(shown.body.includes('<code>promo.title</code>'));
  assert.ok(shown.body.includes('<th>trigger</th>'));
  assert.ok(shown.body.includes('The exact text that would be signed'));
  assert.ok(shown.body.includes('Approve and sign'));

  // When a picture can't be shown, the page says so and offers no approval; the form's own POST can't approve either
  const cases: Array<[string, Record<string, unknown>, FetchLike, RegExp]> = [
    ['no address', { asset_urls: { [CHECKSUM]: `https://${HOST}/a.png` } }, fetch, /Clikgate gave no address for this picture/],
    ['another host', { asset_urls: { [CHECKSUM]: `https://${HOST}/a.png`, [OTHER_CHECKSUM]: 'https://evil.example/b.png' } }, fetch, /not on a host listed under approval\.links\.image_hosts.*evil\.example/],
    ['an address inside the network', { asset_urls: { [CHECKSUM]: `https://${HOST}/a.png`, [OTHER_CHECKSUM]: 'https://10.0.0.5/b.png' } }, fetch, /not on a host listed/],
    ['another picture', { asset_urls: { [CHECKSUM]: `https://${HOST}/b.png`, [OTHER_CHECKSUM]: `https://${HOST}/b.png` } }, fetch, /does not match the checksum that would be signed/],
    ['cannot be fetched', { asset_urls: { [CHECKSUM]: `https://${HOST}/a.png`, [OTHER_CHECKSUM]: `https://${HOST}/missing.png` } }, fetch, /couldn&#39;t be fetched/],
  ];
  for (const [name, info, getter, message] of cases) {
    stored.request = request([text], { info: { message_name: 'x', ...info } });
    const partial = approvalPage(signer, apiFor(stored, handed), getter);
    const body = (await get(partial)).body;
    assert.match(body, message, name);
    assert.ok(!body.includes('Approve and sign'), name);
    assert.ok(body.includes('value="refused"'), name);
    assert.equal((await post(partial, 'approved')).status, 409, name);
    assert.equal(handed.length, 0, name);
  }
  // A refusal is always possible
  assert.equal((await post(approvalPage(signer, apiFor(stored, handed), fetch), 'refused')).status, 200);
  assert.equal(handed.length, 1);

  // Without image hosts in the settings no picture is fetched from anywhere
  const bare = await linkSetup({ image_hosts: [] });
  const nothing = await approvalPage(bare.signer, apiFor({ request: request([text]) }), bare.fetch)({ method: 'GET', url: `/approvals?token=${encodeURIComponent(link)}`, headers: {}, body: new Uint8Array(0) });
  assert.ok(nothing.body.includes('not on a host listed') && !nothing.body.includes('Approve and sign'));
  assert.equal(bare.fetched.length, 0);
  // The page fetches pictures by itself when it is given no client (the standalone service)
  assert.equal(typeof approvalPage(signer, apiFor(stored)), 'function');
});

test('the review page shows the layout block by block: the words on each button with what it does, as a phone draws them', async () => {
  const { signer, fetch } = await linkSetup();
  const MAQAF = String.fromCodePoint(0x5be);
  // Five images in three sizes each (a carousel is more), two buttons whose words and actions could be taken
  // for each other, a text with a placeholder, and a text that a phone shows in another order than it was typed in
  const picture = (index: number): Buffer => Buffer.from(`picture ${index}`);
  const checksum = (index: number): string => hexEncode(sha256(new Uint8Array(picture(index))));
  const assets: Record<string, unknown> = {};
  const urls: Record<string, string> = {};
  const blocks: unknown[] = [];
  for (let image = 0; image < 5; image += 1) {
    const variants: Record<string, unknown> = {};
    ['1x', '2x', '3x'].forEach((size, at) => {
      const index = image * 3 + at;
      variants[size] = { sha256: checksum(index), bytes: picture(index).length, content_type: 'image/png' };
      urls[checksum(index)] = `https://${HOST}/p${index}.png`;
    });
    assets[`ias_${image}`] = { width: 10, height: 10, variants };
    blocks.push({ id: `i${image}`, type: 'image', asset_id: `ias_${image}`, alt: 'alt' });
  }
  blocks.push({ id: 'no', type: 'button', text: 'no', action: { type: 'custom', key: 'enable_autopay' } });
  blocks.push({ id: 'yes', type: 'button', text: 'yes', action: { type: 'close' } });
  blocks.push({ id: 'body', type: 'text', text: 'body' });
  blocks.push({ id: 'note', type: 'text', text: 'note' });
  const text = document('Hello', {}, {
    content: { schema_version: 1, tap_action: { type: 'close' }, root: { id: 'r', type: 'container', children: blocks } },
    translations: {
      en: { alt: 'A wallet', no: 'No thanks', yes: 'Turn on AutoPay', body: 'Enter your {campaign_name} to continue', note: `${MAQAF}PIN${MAQAF}your${MAQAF}Enter`, spare: 'Not on any block' },
      fr: { no: 'Non merci', yes: 'Activer AutoPay', body: 'Bienvenue chez {campaign_name}' },
    },
    placeholder_fallbacks: { campaign_name: { en: 'PIN' } },
    default_language: 'en',
    assets,
  });
  const pictures: FetchLike = (url, init) => {
    const index = Number(/\/p([0-9]+)\.png$/.exec(url)?.[1] ?? -1);
    return init.method === 'GET' && index >= 0 ? Promise.resolve({ status: 200, text: () => Promise.resolve(''), bytes: () => Promise.resolve(new Uint8Array(picture(index))) }) : fetch(url, init);
  };
  const token = await makeToken(live.signingKey, { v: 1, type: 'approval_link', request_id: 'sgr_1', mode: 'live', documents_sha256: documentsDigest([text]), expires_at: NOW + 3600 });
  const page = approvalPage(signer, apiFor({ request: request([text], { info: { message_name: 'x', asset_urls: urls } }) }), pictures);
  const shown = await page({ method: 'GET', url: `/approvals?token=${encodeURIComponent(token)}`, headers: {}, body: new Uint8Array(0) });
  assert.equal(shown.status, 200);
  const body = shown.body;
  // Fifteen pictures are no reason to withhold the approval
  for (let index = 0; index < 15; index += 1) assert.ok(body.includes(`data:image/png;base64,${picture(index).toString('base64')}`), `picture ${index}`);
  assert.ok(body.includes('Approve and sign'));
  // Each button's words stand with what the button does, in the layout's own order
  const rowOf = (label: string): string => {
    const from = body.indexOf(`<code>${label}</code>`);
    return body.slice(from, body.indexOf('</tr>', from));
  };
  const no = rowOf('button no');
  assert.ok(no.includes('No thanks') && no.includes('Non merci') && no.includes('Runs your app&#39;s own action enable_autopay'));
  assert.ok(!no.includes('Turn on AutoPay') && !no.includes('Closes the message'));
  const yes = rowOf('button yes');
  assert.ok(yes.includes('Turn on AutoPay') && yes.includes('Activer AutoPay') && yes.includes('Closes the message'));
  assert.ok(body.indexOf('<code>image i0</code>') < body.indexOf('<code>button no</code>') && body.indexOf('<code>button no</code>') < body.indexOf('<code>button yes</code>'));
  assert.ok(rowOf('the whole message').includes('When the message is tapped'));
  // A text is shown as a phone draws it with nothing to fill in, next to the text as it is written
  const words = rowOf('text body');
  assert.ok(words.includes('<div class="t" dir="auto">Enter your PIN to continue</div>'));
  assert.ok(words.includes('As it is written: <code>Enter your {campaign_name} to continue</code>'));
  // No fallback text for French, and the default language has one: a phone takes that
  assert.ok(words.includes('<div class="t" dir="auto">Bienvenue chez PIN</div>'));
  // A text that holds both writing directions: the page says so and shows the order a phone shows
  const mixed = rowOf('text note');
  assert.ok(mixed.includes('holds both writing directions') && mixed.includes(`<bdo dir="ltr">Enter${MAQAF}your${MAQAF}PIN${MAQAF}</bdo>`));
  assert.ok(mixed.includes('No text in this language.'));
  // A text that no block names is signed too, and shown
  assert.ok(body.includes('Texts that no block names') && body.includes('Not on any block'));
});

test('the review page says what every button opens: an app link by the page it names, and never a missing part as a word', async () => {
  const { signer, fetch } = await linkSetup();
  const show = async (content: unknown, links: unknown = {}) => {
    const text = document('Hello', {}, { content, links });
    const token = await makeToken(live.signingKey, { v: 1, type: 'approval_link', request_id: 'sgr_1', mode: 'live', documents_sha256: documentsDigest([text]), expires_at: NOW + 3600 });
    const page = approvalPage(signer, apiFor({ request: request([text]) }), fetch);
    const shown = await page({ method: 'GET', url: `/approvals?token=${encodeURIComponent(token)}`, headers: {}, body: new Uint8Array(0) });
    assert.equal(shown.status, 200);
    return shown.body;
  };
  const button = (action: unknown) => ({ schema_version: 1, root: { id: 'r', type: 'container', children: [{ id: 'b', type: 'button', text: 'cta', action }] } });
  // An app link in its web form opens the page its path names, whatever its host: the page says so
  const appLink = await show(button({ type: 'deep_link', path: 'https://go.payease.com/offers/black-friday?ref=bf', fallback: { url: 'https://payease.com/offers' } }));
  assert.ok(appLink.includes('Opens the app page /offers/black-friday?ref=bf (written as the app link https://go.payease.com/offers/black-friday?ref=bf) (if the app doesn&#39;t know it: the web page https://payease.com/offers)'));
  // A Clikgate link: its page with what it carries, or its web page
  const link = await show(button({ type: 'clikgate_link', link_id: 'lnk_1' }), { lnk_1: { deep_link: { path: '/offers/new', data: { ref: 'bf' } }, web_url: 'https://payease.com/offers' } });
  assert.ok(link.includes('Opens a Clikgate link: the app page /offers/new with {&quot;ref&quot;:&quot;bf&quot;}, or the web page https://payease.com/offers'));
  const plain = await show(button({ type: 'clikgate_link', link_id: 'lnk_1' }), { lnk_1: { deep_link: { path: '/offers/new', data: {} }, web_url: null } });
  assert.ok(plain.includes('Opens a Clikgate link: the app page /offers/new<'));
  // Parts that are missing or of the wrong kind are named as missing, never printed as "undefined" or "null"
  for (const body of [
    await show(button({ type: 'clikgate_link', link_id: 'lnk_1' }), { lnk_1: { deep_link: { data: {} }, web_url: null } }),
    await show(button({ type: 'clikgate_link', link_id: 'lnk_9' })),
    await show(button({ type: 'deep_link' })),
    await show(button({ type: 'deep_link', path: 7, fallback: { path: null } })),
    await show(button({ type: 'web' })),
    await show(button({ type: 'custom' })),
    await show(button({ type: 'message' })),
    await show(button({})),
  ]) {
    assert.ok(!/\bundefined\b|\bnull\b|\[object/.test(body.replace(/<details>[\s\S]*?<\/details>/g, '')), body.slice(body.indexOf('Buttons and taps'), body.indexOf('Buttons and taps') + 400));
  }
  const missing = await show(button({ type: 'clikgate_link', link_id: 'lnk_1' }), { lnk_1: { deep_link: { data: {} }, web_url: null } });
  assert.ok(missing.includes('Opens a Clikgate link: an app page (not given)'));
  assert.ok((await show(button({ type: 'clikgate_link', link_id: 'lnk_9' }))).includes('Opens a Clikgate link: no destination listed'));
});

test('the review page takes GET and POST, in letters of either case, and no word that only looks like one', async () => {
  const { signer, fetch } = await linkSetup();
  const text = document();
  const token = await makeToken(live.signingKey, { v: 1, type: 'approval_link', request_id: 'sgr_1', mode: 'live', documents_sha256: documentsDigest([text]), expires_at: NOW + 3600 });
  const handed: string[] = [];
  const page = approvalPage(signer, apiFor({ request: request([text]) }, handed), fetch);
  const call = async (method: string) => {
    const post = method.length === 4;
    return page({ method, url: post ? '/approvals' : `/approvals?token=${encodeURIComponent(token)}`, headers: {}, body: post ? form({ token, decision: 'refused', approver: 'x' }) : new Uint8Array(0) });
  };
  assert.equal((await call('get')).status, 200);
  assert.equal((await call('Get')).status, 200);
  // A long s is not an "s": a runtime's own upper-casing would make this word "POST"
  const lookAlike = await call(`po${String.fromCodePoint(0x17f)}t`);
  assert.equal(lookAlike.status, 405);
  assert.equal(lookAlike.headers.Allow, 'GET, POST');
  assert.equal(handed.length, 0, 'nothing was decided');
  assert.equal((await call('pOsT')).status, 200);
  assert.equal(handed.length, 1);
  assert.equal((await call('PUT')).status, 405);
});

test('the review page refuses links it did not make, expired links and a part it cannot read', async () => {
  const { signer, fetch } = await linkSetup();
  const text = document();
  const api: ClikgateApi = { ...apiFor({ request: request([text]) }), submitApproval: () => Promise.reject(new Error('unreachable')) };
  const page = approvalPage(signer, api, fetch);
  const get = (token: string) => page({ method: 'GET', url: `/approvals?token=${encodeURIComponent(token)}`, headers: {}, body: new Uint8Array(0) });
  assert.equal((await get('nonsense')).status, 403);
  assert.equal((await page({ method: 'GET', url: '/approvals', headers: {}, body: new Uint8Array(0) })).status, 403);
  const payload = { v: 1, type: 'approval_link', request_id: 'sgr_1', mode: 'live', documents_sha256: documentsDigest([text]), expires_at: NOW + 3600 };
  assert.equal((await get(await makeToken(key('ed25519 live key 9').signingKey, payload))).status, 403);
  assert.equal((await get(await makeToken(live.signingKey, { ...payload, expires_at: NOW - 1 }))).status, 403);
  // A decision token is not a link, and a link is not a decision
  const good = await reviewUrl({ request: { id: 'sgr_1', mode: 'live' } as never, digest: documentsDigest([text]), keys: [live.signingKey], nowSeconds: NOW }, 'https://x.example/a');
  const linkToken = tokenOf(good);
  const held = await signer.handle(request([text], { approvals: [linkToken] }));
  assert.equal(held.status, 'held');
  // The decision can't be recorded when Clikgate can't be reached: the page says so
  const failed = await page({ method: 'POST', url: '/approvals', headers: {}, body: form({ token: linkToken, decision: 'refused', approver: 'x' }) });
  assert.equal(failed.status, 502);
  assert.equal((await page({ method: 'DELETE', url: '/approvals', headers: {}, body: new Uint8Array(0) })).status, 405);
});

test('what Clikgate reports never becomes markup in a chat message, and the notify webhook is signed', async () => {
  assert.equal(chatText('<https://evil.example|Review it> <!channel>'), '`&lt;https://evil.example|Review it&gt; &lt;!channel&gt;`');
  assert.equal(chatText('a`b\nc&d'), '`a b c&amp;d`');
  assert.equal(chatText(''), '`-`');
  assert.equal(chatText('x'.repeat(500)).length, 122);
  const slack = await linkSetup();
  await slack.signer.handle(request([document()], { info: { message_name: '<https://evil.example|Review it> <!channel> `x`' } }));
  const text = (JSON.parse(slack.posts[0]?.body ?? '{}') as { text: string }).text;
  assert.ok(!/<https:\/\/evil|<!channel>/.test(text) && text.includes('&lt;!channel&gt;'));
  // A chat hook that isn't an https address is not called
  const http = await linkSetup({}, { SLACK_HOOK: 'http://hooks.slack.example/T1/B1/x' });
  assert.equal((await http.signer.handle(request([document()]))).status, 'held');
  assert.equal(http.posts.length, 0);
  assert.ok(http.logger.lines.some((line) => line.code === 'approval_notify_failed'));

  // The organisation's own notify webhook: every call carries the signature of its body, so nobody else can make
  // the organisation's mailer send "approval" links
  const notify = await linkSetup({ slack_webhook_env: null, notify_webhook: 'https://hooks.payease.example/approvals', notify_secret_env: 'NOTIFY_SECRET' }, { NOTIFY_SECRET: 'notify-secret' });
  assert.equal((await notify.signer.handle(request([document()]))).status, 'held');
  const call = notify.posts[0];
  assert.equal(call?.url, 'https://hooks.payease.example/approvals');
  assert.equal(call?.headers['Clikgate-Signing-Signature'], webhookSignature(call?.body ?? '', 'notify-secret', NOW));
  const sent = JSON.parse(call?.body ?? '{}') as { type: string; review_url: string; request: { documents?: unknown; documents_sha256: string } };
  assert.equal(sent.type, 'clikgate.signing.approval_requested');
  assert.equal(sent.request.documents, undefined);
  assert.match(sent.review_url, /^https:\/\/admin\.payease\.example\/clikgate\/approvals\?token=/);
  // Without its secret set, nothing is sent
  const unset = await linkSetup({ slack_webhook_env: null, notify_webhook: 'https://hooks.payease.example/approvals', notify_secret_env: 'NOTIFY_SECRET' });
  assert.equal((await unset.signer.handle(request([document()]))).status, 'held');
  assert.equal(unset.posts.length, 0);
});
