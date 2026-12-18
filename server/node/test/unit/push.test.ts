import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { EventType, InvalidRequestError, NotFoundError, PushProvider, webhooks, type FlowPushResults, type KnownErrorCode, type PushCredential, type PushSendingStatus, type PushTestResult } from '../../src/index.js';
import { pushSendingBody } from '../../src/push.js';
import { capture, client } from './helpers.js';

const APP = 'app_01JCK8Z9V7Q4M2N6P8R0S2T4AP';
const FLOW = 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL';
const P8 = '-----BEGIN PRIVATE KEY-----\nUNITP8SECRETKEYTEXT\n-----END PRIVATE KEY-----';
const SA_KEY = 'UNITSERVICEACCOUNTSECRET';
const SERVICE_ACCOUNT = { type: 'service_account', project_id: 'shop-prod', private_key: `-----BEGIN PRIVATE KEY-----\n${SA_KEY}\n-----END PRIVATE KEY-----`, client_email: 'push@shop-prod.iam.gserviceaccount.com' };
const TOKEN = 'unit-device-token-Zx81Qa';
const SECRETS = ['UNITP8SECRETKEYTEXT', SA_KEY, TOKEN];

const credential = (provider: string, extra: Record<string, unknown> = {}): PushCredential => ({
  object: 'push_credential', id: 'pcr_1', app_id: APP, provider, status: 'untested',
  apns_key_id: provider === 'apns' ? 'ABC123DEFG' : null, apns_team_id: null, apns_topic: null, apns_environment: null,
  fcm_project_id: provider === 'fcm' ? 'shop-prod' : null, fcm_client_email: null,
  last_tested_at: null, last_error: null, created_at: '2026-10-26T11:00:00Z', updated_at: '2026-10-26T11:00:00Z', livemode: false, ...extra,
});

const recorder = () => {
  const logs: string[] = [];
  const logger = { warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m), debug: (m: string) => logs.push(m), info: (m: string) => logs.push(m) };
  return { logs, logger };
};

test('push.getSendingStatus: GET, no body, no idempotency key; unknown fields kept', async () => {
  const status: PushSendingStatus = {
    object: 'push_sending_status', app_id: APP, clikgate_sends: true, uninstall_checks: false, credentials: [{ provider: 'fcm', status: 'valid' }],
    can_turn_on: true, devices_with_token: 1840, tokens_delete_at: null, last_7_days: { delivered: 912, failed: 14, pending: 2, opened: 180 }, livemode: false,
  };
  const { calls, fetchLike } = capture([{ status: 200, json: { ...status, later_field: 'kept' } }]);
  const res = await client(fetchLike).push.getSendingStatus(APP);
  assert.equal(res.last_7_days.delivered, 912);
  assert.equal(res.credentials[0]?.status, 'valid');
  assert.equal(res.later_field, 'kept');
  assert.equal(calls[0]!.method, 'GET');
  assert.equal(new URL(calls[0]!.url).pathname, `/v1/apps/${APP}/push-sending`);
  assert.equal(calls[0]!.body, '');
  assert.equal(calls[0]!.headers['idempotency-key'], undefined);
});

test('push.updateSending: only push_sending.clikgate_sends, a random key reused across retries, returns sdk_settings.push_sending', async () => {
  const app = { id: APP, object: 'app', sdk_settings: { uninstall_tracking: { enabled: false }, push_sending: { clikgate_sends: true, other: 1 } } };
  const { calls, fetchLike } = capture([{ status: 503, json: { error: { type: 'api_error', code: 'unavailable', message: 'Try again.' } } }, { status: 200, json: app }, { status: 200, json: app }]);
  const c = client(fetchLike);
  const res = await c.push.updateSending(APP, { clikgateSends: true });
  assert.deepEqual(res, { clikgate_sends: true, other: 1 });
  assert.equal(calls.length, 2);
  assert.ok(calls.every((x) => x.method === 'PATCH' && new URL(x.url).pathname === `/v1/apps/${APP}/sdk-settings`));
  assert.deepEqual(JSON.parse(calls[0]!.body), { push_sending: { clikgate_sends: true } });
  assert.ok(calls[0]!.headers['idempotency-key']);
  assert.equal(calls[1]!.headers['idempotency-key'], calls[0]!.headers['idempotency-key']);
  await c.push.updateSending(APP, { clikgateSends: false });
  assert.deepEqual(JSON.parse(calls[2]!.body), { push_sending: { clikgate_sends: false } });
  assert.notEqual(calls[2]!.headers['idempotency-key'], calls[0]!.headers['idempotency-key']);
  assert.deepEqual(pushSendingBody({ clikgateSends: false }), { clikgate_sends: false });
});

test('push.setApnsCredentials: PUT as given, environment omitted when unset, no idempotency key', async () => {
  const { calls, fetchLike } = capture([{ status: 200, json: credential('apns') }, { status: 200, json: credential('apns', { apns_environment: 'sandbox' }) }]);
  const c = client(fetchLike);
  const res = await c.push.setApnsCredentials(APP, { keyId: 'ABC123DEFG', teamId: 'DEF123GHIJ', topic: 'com.shop.app', p8: P8 });
  assert.equal(res.provider, 'apns');
  await c.push.setApnsCredentials(APP, { keyId: 'ABC123DEFG', teamId: 'DEF123GHIJ', topic: 'com.shop.app', p8: P8, environment: 'sandbox' });
  assert.ok(calls.every((x) => x.method === 'PUT' && new URL(x.url).pathname === `/v1/apps/${APP}/push-credentials/apns`));
  assert.ok(calls.every((x) => x.headers['idempotency-key'] === undefined));
  assert.deepEqual(JSON.parse(calls[0]!.body), { key_id: 'ABC123DEFG', team_id: 'DEF123GHIJ', topic: 'com.shop.app', p8: P8 });
  assert.equal(JSON.parse(calls[1]!.body).environment, 'sandbox');
});

test('push.setFcmCredentials: the service account as given (object or text), no idempotency key', async () => {
  const { calls, fetchLike } = capture([{ status: 200, json: credential('fcm') }, { status: 200, json: credential('fcm') }]);
  const c = client(fetchLike);
  await c.push.setFcmCredentials(APP, { projectId: 'shop-prod', serviceAccountJson: SERVICE_ACCOUNT });
  const text = JSON.stringify(SERVICE_ACCOUNT, null, 2);
  await c.push.setFcmCredentials(APP, { projectId: 'shop-prod', serviceAccountJson: text });
  assert.ok(calls.every((x) => x.method === 'PUT' && new URL(x.url).pathname === `/v1/apps/${APP}/push-credentials/fcm`));
  assert.ok(calls.every((x) => x.headers['idempotency-key'] === undefined));
  assert.deepEqual(JSON.parse(calls[0]!.body), { project_id: 'shop-prod', service_account_json: SERVICE_ACCOUNT });
  assert.deepEqual(JSON.parse(calls[1]!.body), { project_id: 'shop-prod', service_account_json: text });
});

test('push.listCredentials, deleteCredentials and testCredentials: paths, bodies and idempotency keys', async () => {
  const result: PushTestResult = { object: 'push_test_result', provider: 'fcm', result: 'a_later_result', http_status: 200, provider_reason: null, latency_ms: 182, livemode: false };
  const { calls, fetchLike } = capture([
    { status: 200, json: { object: 'list', data: [credential('apns', { status: 'valid' })] } },
    { status: 204 },
    { status: 200, json: result },
    { status: 200, json: result },
  ]);
  const c = client(fetchLike);
  const list = await c.push.listCredentials(APP);
  assert.equal(list.data[0]?.status, 'valid');
  assert.equal(await c.push.deleteCredentials(APP, PushProvider.Fcm), undefined);
  const r = await c.push.testCredentials(APP, { provider: 'fcm', token: TOKEN });
  assert.equal(r.result, 'a_later_result');
  await c.push.testCredentials(APP, { provider: 'fcm', token: TOKEN, validateOnly: true });
  assert.deepEqual(calls.map((x) => `${x.method} ${new URL(x.url).pathname}`), [
    `GET /v1/apps/${APP}/push-credentials`,
    `DELETE /v1/apps/${APP}/push-credentials/fcm`,
    `POST /v1/apps/${APP}/push-credentials/test`,
    `POST /v1/apps/${APP}/push-credentials/test`,
  ]);
  assert.equal(calls[0]!.headers['idempotency-key'], undefined);
  assert.equal(calls[1]!.headers['idempotency-key'], undefined);
  assert.equal(calls[1]!.body, '');
  assert.ok(calls[2]!.headers['idempotency-key']);
  assert.notEqual(calls[3]!.headers['idempotency-key'], calls[2]!.headers['idempotency-key']);
  assert.deepEqual(JSON.parse(calls[2]!.body), { provider: 'fcm', token: TOKEN });
  assert.deepEqual(JSON.parse(calls[3]!.body), { provider: 'fcm', token: TOKEN, validate_only: true });
  assert.deepEqual(PushProvider, { Apns: 'apns', Fcm: 'fcm' });
});

test('push: path segments are encoded', async () => {
  const { calls, fetchLike } = capture([{ status: 204 }]);
  await client(fetchLike).push.deleteCredentials('app/1', 'a b');
  assert.ok(calls[0]!.url.endsWith('/v1/apps/app%2F1/push-credentials/a%20b'));
});

test('push: local checks throw InvalidRequestError with the param only, and send nothing', async () => {
  const { logs, logger } = recorder();
  const { calls, fetchLike } = capture();
  const c = client(fetchLike, { logger });
  const apns = { keyId: 'ABC123DEFG', teamId: 'DEF123GHIJ', topic: 'com.shop.app', p8: P8 };
  const cases: Array<[() => Promise<unknown>, string]> = [
    [() => c.push.getSendingStatus(''), 'app_id'],
    [() => c.push.updateSending(APP, {}), 'settings'],
    [() => c.push.updateSending(APP, { clikgateSends: null }), 'settings'],
    [() => c.push.updateSending(APP, { clikgateSends: 'yes' as unknown as boolean }), 'clikgate_sends'],
    [() => c.push.updateSending('', { clikgateSends: true }), 'app_id'],
    [() => c.push.setApnsCredentials(APP, { ...apns, keyId: '' }), 'key_id'],
    [() => c.push.setApnsCredentials(APP, { ...apns, teamId: '' }), 'team_id'],
    [() => c.push.setApnsCredentials(APP, { ...apns, topic: '' }), 'topic'],
    [() => c.push.setApnsCredentials(APP, { ...apns, p8: '' }), 'p8'],
    [() => c.push.setFcmCredentials(APP, { projectId: '', serviceAccountJson: SERVICE_ACCOUNT }), 'project_id'],
    [() => c.push.setFcmCredentials(APP, { projectId: 'shop-prod', serviceAccountJson: '' }), 'service_account_json'],
    [() => c.push.setFcmCredentials(APP, { projectId: 'shop-prod', serviceAccountJson: {} }), 'service_account_json'],
    [() => c.push.listCredentials(''), 'app_id'],
    [() => c.push.deleteCredentials(APP, ''), 'provider'],
    [() => c.push.testCredentials(APP, { provider: '', token: TOKEN }), 'provider'],
    [() => c.push.testCredentials(APP, { provider: 'fcm', token: '' }), 'token'],
    [() => c.flows.pushResults(''), 'flow_id'],
  ];
  for (const [fn, param] of cases) {
    const err = await fn().catch((e: unknown) => e);
    assert.ok(err instanceof InvalidRequestError, String(err));
    assert.equal(err.code, 'invalid_argument');
    assert.equal(err.param, param);
    assert.equal(err.httpStatus, null);
    for (const s of SECRETS) assert.ok(!err.message.includes(s));
  }
  assert.equal(calls.length, 0);
  for (const s of SECRETS) assert.ok(!logs.join('\n').includes(s));
});

test('push: API refusals are typed errors; the key, the service account and the token never reach logs, messages or onError', async () => {
  const { logs, logger } = recorder();
  const seen: string[] = [];
  const refusal = (status: number, type: string, code: string, param: string) => ({ status, json: { error: { type, code, message: 'Refused.', param, request_id: 'req_1' } } });
  const { fetchLike } = capture([
    refusal(400, 'invalid_request', 'push_credentials_missing', 'push_sending.clikgate_sends'),
    refusal(422, 'invalid_request', 'invalid_apns_key', 'p8'),
    refusal(422, 'invalid_request', 'invalid_service_account', 'service_account_json'),
    refusal(400, 'invalid_request', 'validate_only_not_supported', 'validate_only'),
    refusal(404, 'not_found', 'resource_missing', 'provider'),
  ]);
  const c = client(fetchLike, { logger, maxRetries: 0, onError: (e) => seen.push(JSON.stringify({ m: e.message, raw: e.raw })) });
  const attempts: Array<[() => Promise<unknown>, KnownErrorCode | string]> = [
    [() => c.push.updateSending(APP, { clikgateSends: true }), 'push_credentials_missing'],
    [() => c.push.setApnsCredentials(APP, { keyId: 'ABC123DEFG', teamId: 'DEF123GHIJ', topic: 'com.shop.app', p8: P8 }), 'invalid_apns_key'],
    [() => c.push.setFcmCredentials(APP, { projectId: 'shop-prod', serviceAccountJson: SERVICE_ACCOUNT }), 'invalid_service_account'],
    [() => c.push.testCredentials(APP, { provider: 'apns', token: TOKEN, validateOnly: true }), 'validate_only_not_supported'],
  ];
  for (const [fn, code] of attempts) {
    const err = await fn().catch((e: unknown) => e);
    assert.ok(err instanceof InvalidRequestError, String(err));
    assert.equal(err.code, code);
    for (const s of SECRETS) assert.ok(!err.message.includes(s));
  }
  const missing = await c.push.deleteCredentials(APP, 'apns').catch((e: unknown) => e);
  assert.ok(missing instanceof NotFoundError);
  const text = logs.join('\n') + seen.join('\n');
  for (const s of SECRETS) assert.ok(!text.includes(s), s);
});

test('flows.pushResults: GET push-results, step_id only when given', async () => {
  const results: FlowPushResults = { object: 'list', flow_id: FLOW, data: [{ step_id: 'stp_push_1', delivered: 912, failed: 14, pending: 2, opened: 180, failed_by_reason: { unregistered: 11, a_later_reason: 3 } }] };
  const { calls, fetchLike } = capture([{ status: 200, json: results }, { status: 200, json: { ...results, data: [] } }]);
  const c = client(fetchLike);
  const res = await c.flows.pushResults(FLOW);
  assert.equal(res.data[0]?.failed_by_reason.a_later_reason, 3);
  await c.flows.pushResults(FLOW, { stepId: 'stp_push_2' });
  assert.equal(new URL(calls[0]!.url).pathname, `/v1/flows/${FLOW}/push-results`);
  assert.equal(new URL(calls[0]!.url).search, '');
  assert.equal(new URL(calls[1]!.url).searchParams.get('step_id'), 'stp_push_2');
  assert.equal(calls[0]!.headers['idempotency-key'], undefined);
});

const SECRET = 'whsec_unit_push';
const sign = (body: string, t: number) => `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}`;
const verify = (type: string, object: unknown, extra: Record<string, unknown> = {}) => {
  const body = JSON.stringify({ id: 'evt_1', object: 'event', type, api_version: '2026-10-01', created_at: '2026-10-26T12:00:00Z', organization_id: 'org_1', livemode: false, data: { object, previous_attributes: null, ...extra } });
  return webhooks.verify(body, sign(body, 1_793_016_000), SECRET, { now: 1_793_016_000 });
};

test('asPushCredential: app.push_credentials_invalid only; provider_reason stays in data', () => {
  const event = verify(EventType.AppPushCredentialsInvalid, credential('apns', { status: 'invalid', last_error: 'InvalidProviderToken' }), { provider_reason: 'InvalidProviderToken', http_status: 403 });
  const cred = event.asPushCredential();
  assert.equal(cred?.status, 'invalid');
  assert.equal(cred?.last_error, 'InvalidProviderToken');
  assert.equal(event.data.provider_reason, 'InvalidProviderToken');
  assert.equal(event.asInstall(), null);
  const typed = event.typed();
  if (typed.type === EventType.AppPushCredentialsInvalid) assert.equal(typed.data.object.provider, 'apns');
  else assert.fail('narrowing');
  assert.equal(verify(EventType.AppReengaged, { object: 'install', id: 'ins_1' }).asPushCredential(), null);
});
