import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { ConflictError, EventType, InvalidRequestError, webhooks, type ReferralAlreadyReferred, type ReferralProgram } from '../../src/index.js';
import { capture, client } from './helpers.js';

const referrer = { object: 'referrer', id: 'rfr_1', program_id: 'rpg_default', customer_user_id: 'user-42', code: 'ADA42' };
const program = { object: 'referral_program', id: 'rpg_1', status: 'active', is_default: true, default_for_app_id: null, locked: false, archived_at: null, qualification: null, reward: { referrer: { amount_minor: 50000, currency: 'NGN' } } };

test('getOrCreateDefaultReferrer posts to the default programme, with app_id when given', async () => {
  const { calls, fetchLike } = capture([{ status: 201, json: referrer }, { status: 200, json: referrer }]);
  const c = client(fetchLike);
  const r = await c.referrals.getOrCreateDefaultReferrer({ customerId: 'user-42', displayName: 'Ada' });
  assert.equal(calls[0]?.url, 'https://api.clikgate.com/v1/referral-programs/default/referrers');
  assert.deepEqual(JSON.parse(calls[0]?.body ?? ''), { customer_user_id: 'user-42', display_name: 'Ada' });
  assert.equal(r.created, true);
  assert.equal(r.program_id, 'rpg_default');
  const again = await c.referrals.getOrCreateDefaultReferrer({ customerId: 'user-42', appId: 'app_1' });
  assert.deepEqual(JSON.parse(calls[1]?.body ?? ''), { customer_user_id: 'user-42', app_id: 'app_1' });
  assert.equal(again.created, false);
});

test('an empty appId is refused locally; no_destination is a ConflictError', async () => {
  const { calls, fetchLike } = capture([{ status: 409, json: { error: { type: 'conflict', code: 'no_destination', message: 'Add your website or app to start sharing referral links.', param: 'program_id' } } }]);
  const c = client(fetchLike, { maxRetries: 0 });
  await assert.rejects(c.referrals.getOrCreateDefaultReferrer({ customerId: 'user-42', appId: '' }), (e: unknown) => e instanceof InvalidRequestError && e.param === 'app_id' && e.httpStatus === null);
  assert.equal(calls.length, 0);
  await assert.rejects(c.referrals.getOrCreateDefaultReferrer({ customerId: 'user-42' }), (e: unknown) => e instanceof ConflictError && e.code === 'no_destination');
});

test('programme methods: archive is DELETE, restore/pause/resume post no body, makeDefault sends app_id or {}', async () => {
  const { calls, fetchLike } = capture(Array.from({ length: 6 }, () => ({ status: 200, json: program })));
  const c = client(fetchLike);
  const archived: ReferralProgram = await c.referrals.archiveProgram('rpg_1');
  assert.equal(calls[0]?.method, 'DELETE');
  assert.equal(calls[0]?.url, 'https://api.clikgate.com/v1/referral-programs/rpg_1');
  assert.equal(archived.reward?.referrer?.amount, '500.00');
  assert.equal(archived.qualification, null);
  await c.referrals.restoreProgram('rpg_1');
  await c.referrals.pauseProgram('rpg_1');
  await c.referrals.resumeProgram('rpg_1');
  assert.deepEqual(calls.slice(1, 4).map((x) => [x.method, x.url.replace('https://api.clikgate.com', ''), x.body || null]), [
    ['POST', '/v1/referral-programs/rpg_1/restore', null],
    ['POST', '/v1/referral-programs/rpg_1/pause', null],
    ['POST', '/v1/referral-programs/rpg_1/resume', null],
  ]);
  const made = await c.referrals.makeDefaultProgram('rpg_1');
  assert.equal(made.is_default, true);
  await c.referrals.makeDefaultProgram('rpg_1', { appId: 'app_1' });
  assert.deepEqual(JSON.parse(calls[4]?.body ?? ''), {});
  assert.deepEqual(JSON.parse(calls[5]?.body ?? ''), { app_id: 'app_1' });
});

test('asAlreadyReferred: referral.already_referred only', () => {
  const secret = 'whsec_unit_default';
  const object = { id: 'ref_2', object: 'referral', program_id: 'rpg_2', referrer_id: 'rfr_1', status: 'already_referred', reason: 'already_referred', winning_referral_id: 'ref_1', winning_program_id: 'rpg_1', created_at: '2026-11-24T09:00:00Z' };
  const verify = (type: string) => {
    const body = JSON.stringify({ id: 'evt_1', object: 'event', type, api_version: '2026-10-01', created_at: '2026-11-24T09:00:00Z', organization_id: 'org_1', livemode: false, data: { object } });
    const t = 1_793_016_000;
    return webhooks.verify(body, `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`, secret, { now: t });
  };
  const event = verify(EventType.ReferralAlreadyReferred);
  const attempt: ReferralAlreadyReferred | null = event.asAlreadyReferred();
  assert.equal(attempt?.winning_program_id, 'rpg_1');
  assert.equal(event.asReferral()?.status, 'already_referred');
  const typed = event.typed();
  if (typed.type === EventType.ReferralAlreadyReferred) assert.equal(typed.data.object.winning_referral_id, 'ref_1');
  else assert.fail('narrowing');
  assert.equal(verify(EventType.ReferralQualified).asAlreadyReferred(), null);
});
