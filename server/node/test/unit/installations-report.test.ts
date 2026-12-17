import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { EventType, InvalidRequestError, PushResult, installations, pushResultFromApns, pushResultFromFcm, webhooks, type ApiTypes, type CartEventsResult, type PushResults, type UninstallCheckRequest } from '../../src/index.js';
import { capture, client } from './helpers.js';

const APP = 'app_01JCK8Z9V7Q4M2N6P8R0S2T4AP';
const INST = '6a1f0c2e-0000-4000-8000-000000000001';
const UCR = 'ucr_01JCK8Z9V7Q4M2N6P8R0S2T4UC';
const CUSTOMER_ID = 'CUS-CART-secret-1042';
const NOW = Date.parse('2026-10-26T12:00:00Z');
const outcome = (n = 1, value = 'applied'): PushResults => ({ object: 'push_results', results: Array.from({ length: n }, (_, i) => ({ index: i, installation_id: INST, outcome: value })), livemode: false });
const fixed = { clock: { now: () => NOW, sleep: () => Promise.resolve() } };

test('installations: the single reports send a batch of one and return its outcome; unset fields are omitted', async () => {
  const { calls, fetchLike } = capture([{ status: 200, json: outcome() }, { status: 200, json: outcome() }, { status: 200, json: outcome(1, 'duplicate') }]);
  const c = client(fetchLike, fixed);
  assert.equal((await c.installations.reportUninstalled(INST, { appId: APP, provider: 'apns', observedAt: new Date('2026-10-26T11:58:00.000Z') })).outcome, 'applied');
  await c.installations.reportStillInstalled(INST, { appId: APP, provider: 'fcm', checkRequestId: UCR, observedAt: '2026-10-26T12:58:00+01:00' });   // a string goes as given
  assert.equal((await c.installations.reportNoPushToken(INST, { appId: APP, checkRequestId: UCR })).outcome, 'duplicate');
  assert.deepEqual(calls.map((x) => `${x.method} ${new URL(x.url).pathname}`), Array(3).fill('POST /v1/installations/push-results'));
  assert.deepEqual(calls.map((x) => JSON.parse(x.body)), [
    { results: [{ app_id: APP, installation_id: INST, result: 'unregistered', observed_at: '2026-10-26T11:58:00Z', provider: 'apns' }] },
    { results: [{ app_id: APP, installation_id: INST, result: 'still_installed', observed_at: '2026-10-26T12:58:00+01:00', provider: 'fcm', check_request_id: UCR }] },
    { results: [{ app_id: APP, installation_id: INST, result: 'no_push_token', observed_at: '2026-10-26T12:00:00Z', check_request_id: UCR }] },
  ]);
  const keys = calls.map((x) => x.headers['idempotency-key']);
  assert.ok(keys.every((k) => typeof k === 'string' && k.length > 0));
  assert.equal(new Set(keys).size, 3);
});

test('installations.reportPushResults: items as given, outcomes in order, forward-compatible values', async () => {
  const { calls, fetchLike } = capture([{ status: 200, json: { ...outcome(2), results: [{ index: 0, installation_id: INST, outcome: 'applied' }, { index: 1, installation_id: INST, outcome: 'queued_for_review', note: 'new' }], extra: true } }]);
  const c = client(fetchLike, fixed);
  const res = await c.installations.reportPushResults([
    { appId: APP, installationId: INST, result: 'unregistered', provider: 'apns', observedAt: '2026-10-26T11:58:00Z' },
    { appId: APP, installationId: INST, result: 'a_later_value', provider: null, checkRequestId: null },
  ]);
  assert.deepEqual(res.results.map((r) => r.outcome), ['applied', 'queued_for_review']);
  assert.equal(res.results[1]?.note, 'new');
  assert.equal(res.extra, true);
  assert.deepEqual(JSON.parse(calls[0]!.body), {
    results: [
      { app_id: APP, installation_id: INST, result: 'unregistered', observed_at: '2026-10-26T11:58:00Z', provider: 'apns' },
      { app_id: APP, installation_id: INST, result: 'a_later_value', observed_at: '2026-10-26T12:00:00Z' },
    ],
  });
});

test('installations: local checks throw InvalidRequestError and send nothing; never the installation ID', async () => {
  const { calls, fetchLike } = capture([{ status: 200, json: outcome(500) }]);
  const c = client(fetchLike, fixed);
  const item = { appId: APP, installationId: INST, result: 'unregistered' };
  const cases: Array<[() => Promise<unknown>, string, string, number | null]> = [
    [() => c.installations.reportUninstalled('', { appId: APP }), 'invalid_argument', 'installation_id', null],
    [() => c.installations.reportStillInstalled(INST, { appId: '' }), 'invalid_argument', 'app_id', null],
    [() => c.installations.reportNoPushToken(INST, { appId: APP, observedAt: new Date('nope') }), 'invalid_argument', 'observed_at', null],
    [() => c.installations.reportPushResults([]), 'invalid_argument', 'items', null],
    [() => c.installations.reportPushResults(Array(501).fill(item)), 'too_many_items', 'items', null],
    [() => c.installations.reportPushResults([item, { ...item, installationId: '' }]), 'invalid_argument', 'installation_id', 1],
    [() => c.installations.reportPushResults([item, item, { ...item, appId: '' }]), 'invalid_argument', 'app_id', 2],
  ];
  for (const [fn, code, param, index] of cases) {
    const err = await fn().catch((e: unknown) => e);
    assert.ok(err instanceof InvalidRequestError, String(err));
    assert.equal(err.code, code);
    assert.equal(err.param, param);
    assert.equal(err.httpStatus, null);
    assert.equal(err.index, index);
    assert.ok(!err.message.includes(INST));
  }
  assert.equal(calls.length, 0);
  // 500 items is the most, and is sent as one batch
  assert.equal((await c.installations.reportPushResults(Array(500).fill(item))).results.length, 500);
  assert.equal(calls.length, 1);
});

test('installations: a retry reuses the idempotency key; a refusal never carries the installation ID', async () => {
  const logs: string[] = [];
  const logger = { warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m), debug: (m: string) => logs.push(m), info: (m: string) => logs.push(m) };
  const { calls, fetchLike } = capture([
    { status: 503, json: { error: { type: 'server', code: 'unavailable', message: 'Try again.', request_id: 'req_1' } } },
    { status: 200, json: outcome() },
    { status: 422, json: { error: { type: 'invalid_request', code: 'unknown_field', message: 'This field is not accepted.', param: 'results.0.token', request_id: 'req_2' } } },
  ]);
  const c = client(fetchLike, { ...fixed, logger });
  await c.installations.reportUninstalled(INST, { appId: APP });
  assert.equal(calls[0]!.headers['idempotency-key'], calls[1]!.headers['idempotency-key']);
  const err = await c.installations.reportUninstalled(INST, { appId: APP }, { maxRetries: 0 }).catch((e: unknown) => e);
  assert.ok(err instanceof InvalidRequestError);
  assert.equal(err.code, 'unknown_field');
  assert.ok(!err.message.includes(INST));
  assert.ok(!logs.join('\n').includes(INST));
});

test('installations.getCheckRequest: GET with the ID encoded, no idempotency key', async () => {
  const request = { object: 'uninstall_check_request', id: UCR, app_id: APP, platform: 'ios', status: 'partly_answered', reason: 'schedule', sent_at: '2026-10-26T10:00:00Z', respond_by: '2026-10-27T10:00:00Z', installations_count: 1, answered_count: 1, installations: [{ installation_id: INST, answered: true, result: 'unregistered' }], livemode: false };
  const { calls, fetchLike } = capture([{ status: 200, json: request }]);
  const c = client(fetchLike);
  const got = await c.installations.getCheckRequest(UCR);
  assert.equal(got.status, 'partly_answered');
  assert.equal(got.installations[0]?.result, 'unregistered');
  assert.equal(new URL(calls[0]!.url).pathname, `/v1/uninstall-check-requests/${UCR}`);
  assert.equal(calls[0]!.method, 'GET');
  assert.equal(calls[0]!.headers['idempotency-key'], undefined);
  await assert.rejects(c.installations.getCheckRequest(''), (e: unknown) => e instanceof InvalidRequestError && e.param === 'request_id');
});

test('pushResultFromApns: 200 delivered, 410 Unregistered unregistered, everything else other', () => {
  assert.equal(pushResultFromApns(200), PushResult.Delivered);
  assert.equal(pushResultFromApns(200, null), 'delivered');
  assert.equal(pushResultFromApns(410, '{"reason":"Unregistered","timestamp":1793015880000}'), 'unregistered');
  assert.equal(pushResultFromApns(410, new TextEncoder().encode('{"reason":"Unregistered"}')), 'unregistered');
  assert.equal(pushResultFromApns(410, { reason: 'Unregistered' }), 'unregistered');
  assert.equal(pushResultFromApns(410, '{"reason":"ExpiredToken"}'), 'other');
  assert.equal(pushResultFromApns(410, 'Unregistered'), 'other');
  assert.equal(pushResultFromApns(410), 'other');
  assert.equal(pushResultFromApns(400, '{"reason":"BadDeviceToken"}'), 'other');
  assert.equal(pushResultFromApns(400, { reason: 'DeviceTokenNotForTopic' }), 'other');
  assert.equal(pushResultFromApns(500, '{"reason":"InternalServerError"}'), 'other');
});

test('pushResultFromFcm: codes in any case, Admin SDK codes, the HTTP v1 error body', () => {
  assert.equal(pushResultFromFcm(), 'delivered');
  assert.equal(pushResultFromFcm(null), 'delivered');
  assert.equal(pushResultFromFcm(''), 'delivered');
  assert.equal(pushResultFromFcm('UNREGISTERED'), 'unregistered');
  assert.equal(pushResultFromFcm('not_found'), 'unregistered');
  assert.equal(pushResultFromFcm('messaging/registration-token-not-registered'), 'unregistered');
  assert.equal(pushResultFromFcm('registration-token-not-registered'), 'unregistered');
  for (const code of ['INVALID_ARGUMENT', 'QUOTA_EXCEEDED', 'UNAVAILABLE', 'SENDER_ID_MISMATCH', 'messaging/invalid-argument']) assert.equal(pushResultFromFcm(code), 'other', code);
  const detail = (errorCode: string) => ({ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode });
  assert.equal(pushResultFromFcm({ error: { code: 404, status: 'NOT_FOUND', details: [detail('UNREGISTERED')] } }), 'unregistered');
  assert.equal(pushResultFromFcm({ error: { code: 404, status: 'NOT_FOUND' } }), 'unregistered');
  assert.equal(pushResultFromFcm({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'x' }, detail('QUOTA_EXCEEDED')] } }), 'other');
  assert.equal(pushResultFromFcm({ error: { code: 500 } }), 'other');
  assert.equal(pushResultFromFcm({}), 'other');
  // the same helpers without a client and on the client
  assert.equal(installations.pushResultFromFcm, pushResultFromFcm);
  assert.equal(client(capture().fetchLike).installations.pushResultFromApns(200), 'delivered');
});

const SECRET = 'whsec_unit_uninstall';
const sign = (body: string, t: number) => `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}`;
const verify = (type: string, object: unknown) => {
  const body = JSON.stringify({ id: 'evt_1', object: 'event', type, api_version: '2026-10-01', created_at: '2026-10-26T12:00:00Z', organization_id: 'org_1', livemode: false, data: { object, previous_attributes: null } });
  return webhooks.verify(body, sign(body, 1_793_016_000), SECRET, { now: 1_793_016_000 });
};

test('asUninstallCheckRequest: installation.uninstall_check_requested only; webhook-less fields are null', () => {
  const object = { object: 'uninstall_check_request', id: UCR, app_id: APP, platform: 'android', respond_by: '2026-10-27T12:00:00Z', installations: [{ installation_id: INST }], livemode: false };
  const event = verify(EventType.InstallationUninstallCheckRequested, object);
  const request = event.asUninstallCheckRequest();
  assert.equal(request?.id, UCR);
  assert.deepEqual(request?.installations, [{ installation_id: INST }]);
  assert.equal(request?.status, null);
  assert.equal(request?.answered_count, null);
  assert.equal(event.asInstall(), null);
  const typed = event.typed();
  if (typed.type === EventType.InstallationUninstallCheckRequested) assert.equal(typed.data.object.platform, 'android');
  else assert.fail('narrowing');
  const uninstalled = verify(EventType.InstallUninstalled, { object: 'install', id: 'ins_1', uninstall_status: 'uninstalled', uninstall_source: 'server_report' });
  assert.equal(uninstalled.asUninstallCheckRequest(), null);
  assert.equal(uninstalled.asInstall()?.uninstall_source, 'server_report');
});

test('carts.reportEvents: snake_case wire, null fields omitted, occurredAt defaults to now; the customer ID is never logged', async () => {
  const logs: string[] = [];
  const logger = { warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m), debug: (m: string) => logs.push(m), info: (m: string) => logs.push(m) };
  const result: CartEventsResult = { object: 'cart_events', accepted: 1, duplicates: 0, dropped: 0, not_stored: 'paused_for_review', livemode: false };
  const { calls, fetchLike } = capture([
    { status: 200, json: result },
    { status: 422, json: { error: { type: 'invalid_request', code: 'invalid_value', message: 'Not accepted.', param: 'events.0.type', request_id: 'req_1' } } },
  ]);
  const c = client(fetchLike, { ...fixed, logger, maxRetries: 0 });
  const res = await c.carts.reportEvents({
    customerId: CUSTOMER_ID,
    consent: { analytics: 'granted' },
    events: [
      { eventId: 'cart-7f3a9c21', type: 'add_to_cart', productId: 'sku_123', quantity: 2, unitAmountMinor: 450000, currency: 'NGN', occurredAt: new Date('2026-10-26T11:30:00Z') },
      { eventId: 'cart-7f3a9c22', type: 'checkout_started', productId: null, quantity: null },
    ],
  });
  assert.equal(res.not_stored, 'paused_for_review');
  assert.equal(new URL(calls[0]!.url).pathname, '/v1/carts/events');
  assert.ok(calls[0]!.headers['idempotency-key']);
  assert.deepEqual(JSON.parse(calls[0]!.body), {
    customer_id: CUSTOMER_ID,
    consent: { analytics: 'granted' },
    events: [
      { event_id: 'cart-7f3a9c21', type: 'add_to_cart', product_id: 'sku_123', quantity: 2, unit_amount_minor: 450000, currency: 'NGN', occurred_at: '2026-10-26T11:30:00Z' },
      { event_id: 'cart-7f3a9c22', type: 'checkout_started', occurred_at: '2026-10-26T12:00:00Z' },
    ],
  });
  const err = await c.carts.reportEvents({ customerId: CUSTOMER_ID, events: [{ eventId: 'cart-0001', type: 'nope' }] }).catch((e: unknown) => e);
  assert.ok(err instanceof InvalidRequestError);
  assert.ok(!err.message.includes(CUSTOMER_ID));
  assert.ok(!logs.join('\n').includes(CUSTOMER_ID));
});

test('carts.reportEvents: no events is invalid_argument and nothing is sent', async () => {
  const { calls, fetchLike } = capture();
  const c = client(fetchLike);
  for (const params of [{ customerId: CUSTOMER_ID, events: [] }, { clickId: 'clk_1' } as never]) {
    const err = await c.carts.reportEvents(params).catch((e: unknown) => e);
    assert.ok(err instanceof InvalidRequestError);
    assert.equal(err.code, 'invalid_argument');
    assert.equal(err.param, 'events');
    assert.equal(err.httpStatus, null);
    assert.ok(!err.message.includes(CUSTOMER_ID));
  }
  assert.equal(calls.length, 0);
});

// The hand-written models stay assignable to the generated API types (compile-time check)
type Assignable<A extends B, B> = A;
export type ReportModelChecks = [
  Assignable<PushResults, ApiTypes.PushResultsResponse>,
  Assignable<CartEventsResult, Omit<ApiTypes.ServerCartEventsResponse, 'not_stored'>>,
  Assignable<UninstallCheckRequest, Pick<ApiTypes.UninstallCheckRequestObject, 'id' | 'app_id' | 'platform' | 'respond_by' | 'installations' | 'livemode'>>,
];
