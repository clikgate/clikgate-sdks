import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConflictError, InvalidRequestError, PermissionError, RateLimitError, type ReferralCode, type ReferralCodeCheck, type ReferralCodePage } from '../../src/index.js';
import { capture, client } from './helpers.js';

const CUSTOMER_ID = 'CUS-77-secret';
const DISPLAY_NAME = 'Ada Secretname';
const PROGRAM = 'rpg_1';
const CODE = 'cod_1';
const code = { object: 'referral_code', id: CODE, code: 'LAGOSFAIR', origin: 'custom', status: 'active', program_id: PROGRAM, owner: { type: 'person', referrer_id: 'rfr_1', partner_id: null, display_name: null }, stats: null, livemode: false };

function recordingLogger(logs: string[]) {
  return { warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m), debug: (m: string) => logs.push(m), info: (m: string) => logs.push(m) };
}

test('referralCodes.create: the customer ID goes in the body as customer_user_id, dates as RFC 3339, with an idempotency key', async () => {
  const { calls, fetchLike } = capture([{ status: 201, json: { ...code, extra_field: 1 } }]);
  const c = client(fetchLike);
  const created: ReferralCode = await c.referralCodes.create({
    programId: PROGRAM,
    owner: { type: 'person', customerId: CUSTOMER_ID, displayName: DISPLAY_NAME },
    code: 'lagosfair',
    validFrom: '2026-12-24T00:00:00Z',
    validUntil: new Date('2027-02-01T00:00:00Z'),
    maxUses: 500,
    platforms: ['ios', 'android'],
    countries: ['NG'],
    label: 'Lagos trade fair',
  });
  assert.equal(created.code, 'LAGOSFAIR');
  assert.equal(created.extra_field, 1);
  const call = calls[0]!;
  assert.equal(`${call.method} ${new URL(call.url).pathname}`, 'POST /v1/referral-codes');
  assert.deepEqual(JSON.parse(call.body), {
    program_id: PROGRAM,
    owner: { type: 'person', customer_user_id: CUSTOMER_ID, display_name: DISPLAY_NAME },
    code: 'lagosfair',
    valid_from: '2026-12-24T00:00:00Z',
    valid_until: '2027-02-01T00:00:00Z',
    max_uses: 500,
    platforms: ['ios', 'android'],
    countries: ['NG'],
    label: 'Lagos trade fair',
  });
  assert.ok(!call.url.includes(CUSTOMER_ID));
  assert.ok(call.headers['idempotency-key']);
});

test('referralCodes.create: every owner shape is sent with its wire keys', async () => {
  const { calls, fetchLike } = capture([
    { status: 201, json: code },
    { status: 201, json: code },
    { status: 201, json: code },
    { status: 201, json: code },
  ]);
  const c = client(fetchLike);
  await c.referralCodes.create({ programId: PROGRAM, owner: { type: 'person', referrerId: 'rfr_1' }, code: 'ADA2027' });
  await c.referralCodes.create({ programId: PROGRAM, owner: { type: 'partner', partnerId: 'prt_1' }, generate: true });
  await c.referralCodes.create({ programId: PROGRAM, owner: { type: 'campaign', name: 'Radio Lagos' }, code: 'RADIOLAGOS' });
  await c.referralCodes.create({ programId: PROGRAM, owner: { type: 'campaign', referrerId: 'rfr_2' }, generate: true });
  assert.deepEqual(
    calls.map((x) => JSON.parse(x.body)),
    [
      { program_id: PROGRAM, owner: { type: 'person', referrer_id: 'rfr_1' }, code: 'ADA2027' },
      { program_id: PROGRAM, owner: { type: 'partner', partner_id: 'prt_1' }, generate: true },
      { program_id: PROGRAM, owner: { type: 'campaign', name: 'Radio Lagos' }, code: 'RADIOLAGOS' },
      { program_id: PROGRAM, owner: { type: 'campaign', referrer_id: 'rfr_2' }, generate: true },
    ],
  );
});

test('referralCodes: local checks refuse before anything is sent', async () => {
  const { calls, fetchLike } = capture();
  const c = client(fetchLike);
  const refusals: Array<[Promise<unknown>, string]> = [
    [c.referralCodes.create({ programId: '', owner: { type: 'partner', partnerId: 'prt_1' }, generate: true }), 'program_id'],
    [c.referralCodes.create({ programId: PROGRAM, generate: true } as never), 'owner'],
    [c.referralCodes.create({ programId: PROGRAM, owner: null, generate: true } as never), 'owner'],
    [c.referralCodes.create({ programId: PROGRAM, owner: { type: 'person', customerId: '' }, generate: true }), 'customer_id'],
    [c.referralCodes.update(CODE, { owner: { type: 'person', customerId: '' } }), 'customer_id'],
    [c.referralCodes.get(''), 'code_id'],
    [c.referralCodes.update('', { label: 'x' }), 'code_id'],
    [c.referralCodes.disable(''), 'code_id'],
    [c.referralCodes.enable(''), 'code_id'],
    [c.referralCodes.check(''), 'code'],
  ];
  for (const [promise, param] of refusals) {
    const error = await promise.catch((e: unknown) => e);
    assert.ok(error instanceof InvalidRequestError, String(error));
    assert.equal(error.code, 'invalid_argument');
    assert.equal(error.param, param);
    assert.equal(error.httpStatus, null);
  }
  assert.equal(calls.length, 0);
});

test('referralCodes.update: only the fields given; null clears the dates, the use limit and the label', async () => {
  const { calls, fetchLike } = capture([
    { status: 200, json: code },
    { status: 200, json: code },
  ]);
  const c = client(fetchLike);
  await c.referralCodes.update(CODE, { maxUses: 1000, validUntil: null, validFrom: null, label: null });
  await c.referralCodes.update(CODE, { owner: { type: 'person', customerId: CUSTOMER_ID }, code: 'LAGOS2027', programId: 'rpg_2', platforms: ['web'], countries: [], validFrom: new Date('2027-01-01T00:00:00Z') });
  assert.deepEqual(calls.map((x) => `${x.method} ${new URL(x.url).pathname}`), ['PATCH /v1/referral-codes/cod_1', 'PATCH /v1/referral-codes/cod_1']);
  assert.deepEqual(JSON.parse(calls[0]!.body), { max_uses: 1000, valid_until: null, valid_from: null, label: null });
  assert.deepEqual(JSON.parse(calls[1]!.body), { owner: { type: 'person', customer_user_id: CUSTOMER_ID }, valid_from: '2027-01-01T00:00:00Z', platforms: ['web'], countries: [], code: 'LAGOS2027', program_id: 'rpg_2' });
});

test('referralCodes.list: pages with starting_after and keeps the filters; listPage sends the cursors as given', async () => {
  const page = (ids: string[], next: string | null): ReferralCodePage => ({ object: 'list', data: ids.map((id) => ({ ...code, id }) as ReferralCode), has_more: next !== null, next_cursor: next });
  const { calls, fetchLike } = capture([
    { status: 200, json: page(['cod_1', 'cod_2'], 'cod_2') },
    { status: 200, json: page(['cod_3'], null) },
    { status: 200, json: page(['cod_9'], 'cod_9') },
    { status: 200, json: page([], null) },
  ]);
  const c = client(fetchLike);
  const all = await c.referralCodes.list({ programId: PROGRAM, origin: 'custom', status: 'active', ownerType: 'person', referrerId: 'rfr_1', partnerId: 'prt_1', q: 'lagos', limit: 2 }).toArray();
  assert.deepEqual(all.map((x) => x.id), ['cod_1', 'cod_2', 'cod_3']);
  const first = await c.referralCodes.list({ status: 'disabled' }).toArray(1);
  assert.deepEqual(first.map((x) => x.id), ['cod_9']);
  const one = await c.referralCodes.listPage({ endingBefore: 'cod_0', limit: 1 });
  assert.equal(one.has_more, false);
  assert.deepEqual(calls.map((x) => new URL(x.url).search), [
    '?program_id=rpg_1&origin=custom&status=active&owner_type=person&referrer_id=rfr_1&partner_id=prt_1&q=lagos&limit=2',
    '?program_id=rpg_1&origin=custom&status=active&owner_type=person&referrer_id=rfr_1&partner_id=prt_1&q=lagos&limit=2&starting_after=cod_2',
    '?status=disabled',
    '?limit=1&ending_before=cod_0',
  ]);
  for (const call of calls) {
    assert.equal(call.method, 'GET');
    assert.equal(call.body, '');
  }
});

test('referralCodes: get, disable, enable, check and suggest call their routes', async () => {
  const check: ReferralCodeCheck = { object: 'referral_code_check', code: 'LAGOSFAIR', available: false, reason: 'taken', message: 'This code is already in use', suggestions: ['K7M2QX9A', 'P4N8RT2W', 'H6J9VB3C'], livemode: false };
  const { calls, fetchLike } = capture([
    { status: 200, json: code },
    { status: 200, json: { ...code, status: 'disabled' } },
    { status: 200, json: code },
    { status: 200, json: check },
    { status: 200, json: { object: 'referral_code_suggestion', code: 'K7M2QX9A', livemode: false } },
  ]);
  const c = client(fetchLike);
  assert.equal((await c.referralCodes.get('cod/1')).id, CODE);
  assert.equal((await c.referralCodes.disable(CODE)).status, 'disabled');
  assert.equal((await c.referralCodes.enable(CODE)).status, 'active');
  const answer = await c.referralCodes.check('lagosfair');
  assert.equal(answer.available, false);
  assert.deepEqual(answer.suggestions, check.suggestions);
  assert.equal((await c.referralCodes.suggest()).code, 'K7M2QX9A');
  assert.deepEqual(calls.map((x) => `${x.method} ${new URL(x.url).pathname}`), [
    'GET /v1/referral-codes/cod%2F1',
    'POST /v1/referral-codes/cod_1/disable',
    'POST /v1/referral-codes/cod_1/enable',
    'POST /v1/referral-codes/check',
    'POST /v1/referral-codes/generate',
  ]);
  assert.deepEqual(calls.map((x) => x.body), ['', '', '', JSON.stringify({ code: 'lagosfair' }), '']);
});

test('referralCodes: refusals map to their error classes, with the suggestions of code_taken in raw', async () => {
  const refusal = (status: number, type: string, errorCode: string, extra: Record<string, unknown> = {}) => ({ status, json: { error: { type, code: errorCode, message: 'refused', request_id: 'req_1', ...extra } } });
  const { fetchLike } = capture([
    refusal(409, 'conflict', 'code_taken', { param: 'code', suggestions: ['K7M2QX9A', 'P4N8RT2W', 'H6J9VB3C'] }),
    refusal(403, 'permission', 'custom_referral_codes_unavailable'),
    refusal(429, 'rate_limit', 'daily_code_limit'),
    refusal(409, 'conflict', 'program_code_read_only'),
  ]);
  const c = client(fetchLike, { maxRetries: 0 });
  const taken = await c.referralCodes.create({ programId: PROGRAM, owner: { type: 'campaign', name: 'Radio Lagos' }, code: 'LAGOSFAIR' }).catch((e: unknown) => e);
  assert.ok(taken instanceof ConflictError);
  assert.equal(taken.code, 'code_taken');
  assert.equal(taken.param, 'code');
  assert.deepEqual((taken.raw as { suggestions: string[] }).suggestions, ['K7M2QX9A', 'P4N8RT2W', 'H6J9VB3C']);
  const off = await c.referralCodes.suggest().catch((e: unknown) => e);
  assert.ok(off instanceof PermissionError);
  assert.equal(off.code, 'custom_referral_codes_unavailable');
  const daily = await c.referralCodes.create({ programId: PROGRAM, owner: { type: 'partner', partnerId: 'prt_1' }, generate: true }).catch((e: unknown) => e);
  assert.ok(daily instanceof RateLimitError);
  assert.equal(daily.code, 'daily_code_limit');
  const readOnly = await c.referralCodes.update(CODE, { label: 'x' }).catch((e: unknown) => e);
  assert.ok(readOnly instanceof ConflictError);
  assert.equal(readOnly.code, 'program_code_read_only');
});

test('referralCodes: customer IDs and owner display names are never logged', async () => {
  const logs: string[] = [];
  const { fetchLike } = capture([
    { status: 503, json: { error: { type: 'server_error', code: 'unavailable', message: 'try again', request_id: 'req_1' } } },
    { status: 409, json: { error: { type: 'conflict', code: 'owner_code_limit', param: 'owner', message: 'This person already owns the most custom codes.', request_id: 'req_2' } } },
    { status: 409, json: { error: { type: 'conflict', code: 'code_locked', param: 'code', message: 'Used codes keep their code.', request_id: 'req_3' } } },
  ]);
  const c = client(fetchLike, { maxRetries: 1, logger: recordingLogger(logs) });
  const error = await c.referralCodes.create({ programId: PROGRAM, owner: { type: 'person', customerId: CUSTOMER_ID, displayName: DISPLAY_NAME }, generate: true }).catch((e: unknown) => e);
  assert.ok(error instanceof ConflictError);
  assert.equal(error.code, 'owner_code_limit');
  assert.ok(!error.message.includes(CUSTOMER_ID));
  const locked = await c.referralCodes.update(CODE, { owner: { type: 'person', customerId: CUSTOMER_ID, displayName: DISPLAY_NAME }, code: 'NEW1' }).catch((e: unknown) => e);
  assert.ok(locked instanceof ConflictError);
  const all = logs.join('\n');
  assert.ok(!all.includes(CUSTOMER_ID));
  assert.ok(!all.includes(DISPLAY_NAME));
});
