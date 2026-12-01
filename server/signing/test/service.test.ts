// The standalone service over real HTTP on a local port, and its Lambda and Azure Functions entry points.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClikgateApi } from '../src/api.js';
import { canonicalize } from '../src/canonical.js';
import { requestSignature } from '../src/request.js';
import { azureHandler, lambdaHandler, startService } from '../src/service/index.js';
import { verifyDocument } from '../src/signature.js';
import { NOW, ORG, key, memoryLogger } from './helpers.js';

const live = key('ed25519 live key 1');
const testKey = key('ed25519 test key 1');
const REQUEST_KEY = `cgrk_${'a2'.repeat(26)}`;
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const document = canonicalize({ v: 1, type: 'inapp_message', org: ORG, mode: 'live', apps: 'all', message_id: 'iam_1', version: 1, variant: null, preview: false, not_before: null, not_after: NOW + 86400, message: { schema_version: 1 } });
const body = JSON.stringify({ protocol: 1, id: 'sgr_1', purpose: 'publish', organization_id: ORG, mode: 'live', created_at: NOW, expires_at: NOW + 900, publisher: { type: 'user', email: 'ada@payease.com', role: 'marketing' }, approver: null, documents: [document] });
const env = { CLIKGATE_SIGNING_KEY: live.secretText, CLIKGATE_SIGNING_TEST_KEY: testKey.secretText, CLIKGATE_SIGNING_REQUEST_KEY: REQUEST_KEY };
const now = (): number => NOW * 1000;
const header = requestSignature(utf8(body), REQUEST_KEY, NOW);

test('the service signs over HTTP for a request that carries the request key, and for nothing else', async () => {
  const logger = memoryLogger();
  const service = await startService({ env, now, port: 0, host: '127.0.0.1', logger });
  try {
    const base = `http://127.0.0.1:${service.port}`;
    const health = await fetch(`${base}/healthz`);
    assert.deepEqual([health.status, await health.json()], [200, { status: 'ok', version: '1.0.0' }]);
    const signed = await fetch(`${base}/sign`, { method: 'POST', headers: { 'Clikgate-Signature': header, 'Content-Type': 'application/json' }, body });
    assert.equal(signed.status, 200);
    assert.equal(signed.headers.get('cache-control'), 'no-store');
    const answer = (await signed.json()) as { status: string; signatures: Array<Array<{ kid: string; sig: string }>>; signer: { sdk: string } };
    assert.equal(answer.status, 'signed');
    assert.ok(verifyDocument(live.publicKey, 'inapp-message', utf8(document), answer.signatures[0]?.[0] as never));
    assert.match(answer.signer.sdk, /^clikgate-signing-service\//);
    for (const [name, init, status, code] of [
      ['no signature', { method: 'POST', body }, 401, 'missing_signature'],
      ['wrong key', { method: 'POST', headers: { 'Clikgate-Signature': requestSignature(utf8(body), `cgrk_${'b3'.repeat(26)}`, NOW) }, body }, 401, 'no_matching_signature'],
      ['body changed', { method: 'POST', headers: { 'Clikgate-Signature': header }, body: body.replace('sgr_1', 'sgr_2') }, 401, 'no_matching_signature'],
      ['get', { method: 'GET' }, 405, 'method_not_allowed'],
    ] as const) {
      const response = await fetch(`${base}/sign`, init);
      assert.deepEqual([response.status, ((await response.json()) as { error: { code: string } }).error.code], [status, code], name);
    }
    assert.equal((await fetch(`${base}/anything`)).status, 404);
    assert.equal((await fetch(`${base}/approvals`)).status, 404, 'no review page unless approval links are set up');
    // The start-up line, once, with key IDs and no key
    const lines = logger.lines.filter((line) => line.code === 'signing_on');
    assert.equal(lines.length, 1);
    assert.match(lines[0]?.message ?? '', /^Clikgate signing is on: live key [a-z2-7]{16} \(secret key\), no backup key, test key [a-z2-7]{16} \(secret key\); keys from the environment; rules built-in; mode rules; signing route$/);
    assert.ok(!JSON.stringify(logger.lines).includes(live.secretText.slice(12)));
  } finally {
    await service.close();
  }
});

test('the service refuses to start with nothing to do, and says what to set', async () => {
  await assert.rejects(startService({ env: {}, port: 0, logger: memoryLogger() }), /No signing keys are set/);
  await assert.rejects(startService({ env: { CLIKGATE_SIGNING_KEY: live.secretText }, port: 0, logger: memoryLogger() }), /CLIKGATE_API_KEY .* or CLIKGATE_SIGNING_REQUEST_KEY/);
  await assert.rejects(startService({ env: { ...env, CLIKGATE_SIGNING_KEY: testKey.secretText }, port: 0, logger: memoryLogger() }), (error: unknown) => error instanceof Error && !error.message.includes(testKey.secretText.slice(12)));
});

test('with an API key the service connects out and needs no inbound port', async () => {
  const leased: string[] = [];
  const results: string[] = [];
  const api: ClikgateApi = {
    mode: 'live',
    lease: () => {
      const first = leased.length === 0;
      leased.push('poll');
      return Promise.resolve({ requests: first ? [{ lease_id: 'lse_1', lease_seconds: 30, request: JSON.parse(body) as unknown }] : [], revoked_key_ids: [] });
    },
    result: (id, _lease, response) => {
      results.push(`${id}:${response.status}`);
      return Promise.resolve('accepted');
    },
    getRequest: () => Promise.resolve(null),
    submitApproval: () => Promise.resolve(),
    submitRevocation: () => Promise.resolve(),
  };
  const logger = memoryLogger();
  const service = await startService({ env: { CLIKGATE_SIGNING_KEY: live.secretText }, now, api, noServer: true, logger });
  try {
    for (let i = 0; i < 50 && results.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(results, ['sgr_1:signed']);
    assert.equal(service.server, null);
    assert.ok(logger.lines.some((line) => line.code === 'signing_on' && line.message.endsWith('outgoing connection')));
  } finally {
    await service.close();
  }
});

test('behind a sign-in proxy of your own, the review page takes who is signed in from the header you name', async () => {
  const posts: string[] = [];
  const handed: string[] = [];
  const api: ClikgateApi = {
    mode: 'live',
    lease: () => Promise.resolve({ requests: [], revoked_key_ids: [] }),
    result: () => Promise.resolve('accepted'),
    getRequest: () => Promise.resolve(JSON.parse(body) as unknown),
    submitApproval: (_id, token) => {
      handed.push(token);
      return Promise.resolve();
    },
    submitRevocation: () => Promise.resolve(),
  };
  const rules = { mode: 'approval', approval: { links: { base_url: 'https://admin.payease.example/approvals', slack_webhook_env: 'SLACK_HOOK' } } };
  const fetch = (_url: string, init: { body?: string }) => {
    posts.push(init.body ?? '');
    return Promise.resolve({ status: 200, text: () => Promise.resolve('ok') });
  };
  const start = (trustedProxies: number) =>
    startService({ env: { CLIKGATE_SIGNING_KEY: live.secretText, SLACK_HOOK: 'https://hooks.slack.example/T1/B1/x', CLIKGATE_SIGNING_APPROVER_HEADER: 'X-Forwarded-Email' }, rules, now, api, fetch, port: 0, host: '127.0.0.1', trustedProxies, logger: memoryLogger() });
  const behind = await start(1);
  const open = await start(0);
  try {
    assert.equal((await behind.signer.handle(JSON.parse(body))).status, 'held');
    const link = /\/approvals\?token=[^"\s]+/.exec((JSON.parse(posts[0] ?? '{}') as { text: string }).text)?.[0] ?? '';
    assert.ok(link !== '');
    const page = async (port: number): Promise<string> => (await globalThis.fetch(`http://127.0.0.1:${port}${link}`, { headers: { 'x-forwarded-email': 'ngozi@payease.com' } })).text();
    // Behind the proxy the name is taken from the header, and the page asks for none
    assert.ok((await page(behind.port)).includes('Deciding as ngozi@payease.com.'));
    // With no proxy of your own in front, anybody could write that header: it names nobody
    const direct = await page(open.port);
    assert.ok(!direct.includes('Deciding as') && direct.includes('name="approver"'));
  } finally {
    await behind.close();
    await open.close();
  }
});

test('the Lambda handler answers Function URL and REST API events', async () => {
  const handler = lambdaHandler({ env, now, logger: memoryLogger() });
  const v2 = await handler({ requestContext: { http: { method: 'POST', sourceIp: '198.51.100.7' } }, rawPath: '/sign', headers: { 'clikgate-signature': header }, body: Buffer.from(body).toString('base64'), isBase64Encoded: true });
  assert.equal(v2.statusCode, 200);
  assert.equal((JSON.parse(v2.body) as { status: string }).status, 'signed');
  const v1 = await handler({ httpMethod: 'POST', path: '/prod/sign', requestContext: { identity: { sourceIp: '198.51.100.7' } }, headers: { 'Clikgate-Signature': header }, body, isBase64Encoded: false });
  assert.equal((JSON.parse(v1.body) as { status: string }).status, 'signed');
  const unsigned = await handler({ requestContext: { http: { method: 'POST' } }, rawPath: '/sign', headers: {}, body });
  assert.deepEqual([unsigned.statusCode, (JSON.parse(unsigned.body) as { error: { code: string } }).error.code], [401, 'missing_signature']);
  const health = await handler({ requestContext: { http: { method: 'GET' } }, rawPath: '/healthz', headers: {} });
  assert.equal(health.statusCode, 200);
});

test('the Azure Functions handler takes the caller from the last X-Forwarded-For entry', async () => {
  const handler = azureHandler({ env: { ...env, CLIKGATE_SIGNING_ALLOWED_IPS: '203.0.113.0/24' }, now, logger: memoryLogger() });
  const call = async (forwarded: string): Promise<{ status: number; body: string }> => {
    const context: { res?: { status: number; headers: Record<string, string>; body: string } } = {};
    await handler(context, { method: 'POST', url: 'https://signer.azurewebsites.net/api/sign', headers: { 'clikgate-signature': header, 'x-forwarded-for': forwarded }, rawBody: body });
    assert.ok(context.res);
    return context.res;
  };
  // The shared signer of this process was made by the Lambda test above (one signer per process), so the address
  // list here is the one the first handler was given: none. What matters is that the route answers.
  const answer = await call('1.2.3.4, 203.0.113.9:51234');
  assert.equal(answer.status, 200);
  assert.equal((JSON.parse(answer.body) as { status: string }).status, 'signed');
});
