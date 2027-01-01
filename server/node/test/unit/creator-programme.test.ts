import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { ConflictError, DeliveryFailReason, EventType, InvalidRequestError, PermissionError, RejectReason, webhooks, type CreatorEarning } from '../../src/index.js';
import { capture, client } from './helpers.js';

const PROGRAM = 'ppg_1';
const EARNING = 'pen_1';
const PARTNER = 'prt_1';
const USER_ID = 'app-user-secret-77';
const NOTE = 'Secret KYC note';
const earning = { object: 'partner_earning', id: EARNING, program_id: PROGRAM, partner_id: PARTNER, kind: 'rule', status: 'approved', reward_type: 'in_app', amount_minor: 0, currency: 'NGN', livemode: true };

function recordingLogger(logs: string[]) {
  return { warn: (m: string, c?: unknown) => logs.push(m + JSON.stringify(c ?? {})), error: (m: string, c?: unknown) => logs.push(m + JSON.stringify(c ?? {})), debug: (m: string) => logs.push(m), info: (m: string) => logs.push(m) };
}

test('creatorProgramme decisions: paths, bodies and an idempotency key on every POST', async () => {
  const { calls, fetchLike } = capture(Array.from({ length: 4 }, () => ({ status: 200, json: earning })));
  const c = client(fetchLike);
  const approved: CreatorEarning = await c.creatorProgramme.approve(PROGRAM, EARNING);
  assert.equal(approved.status, 'approved');
  await c.creatorProgramme.reject(PROGRAM, EARNING, { reasonCode: RejectReason.NotEligible, note: NOTE });
  await c.creatorProgramme.hold(PROGRAM, EARNING, { days: 30, reasonCode: RejectReason.Other });
  await c.creatorProgramme.reverse(PROGRAM, EARNING, { reasonCode: 'refunded' });
  assert.deepEqual(calls.map((x) => `${x.method} ${new URL(x.url).pathname}`), [
    `POST /v1/partner-programs/${PROGRAM}/earnings/${EARNING}/approve`,
    `POST /v1/partner-programs/${PROGRAM}/earnings/${EARNING}/reject`,
    `POST /v1/partner-programs/${PROGRAM}/earnings/${EARNING}/hold`,
    `POST /v1/partner-programs/${PROGRAM}/earnings/${EARNING}/reverse`,
  ]);
  assert.equal(calls[0]!.body, '');
  assert.deepEqual(JSON.parse(calls[1]!.body), { reason_code: 'not_eligible', note: NOTE });
  assert.deepEqual(JSON.parse(calls[2]!.body), { days: 30, reason_code: 'other' });
  assert.deepEqual(JSON.parse(calls[3]!.body), { reason_code: 'refunded' });
  for (const call of calls) assert.ok(call.headers['idempotency-key']);
});

test('creatorProgramme delivery: delivered and mark-given send {} without a reference; failed sends the reason', async () => {
  const { calls, fetchLike } = capture(Array.from({ length: 5 }, () => ({ status: 200, json: earning })));
  const c = client(fetchLike);
  await c.creatorProgramme.markDelivered(PROGRAM, EARNING);
  await c.creatorProgramme.markDelivered(PROGRAM, EARNING, { reference: 'GRANT-1' });
  await c.creatorProgramme.markGiven(PROGRAM, EARNING);
  await c.creatorProgramme.markDeliveryFailed(PROGRAM, EARNING, { reason: DeliveryFailReason.UserNotFound });
  await c.creatorProgramme.retryDelivery(PROGRAM, EARNING);
  assert.deepEqual(calls.map((x) => [new URL(x.url).pathname.split('/').pop(), x.body]), [
    ['delivered', '{}'],
    ['delivered', '{"reference":"GRANT-1"}'],
    ['mark-given', '{}'],
    ['delivery-failed', '{"reason":"user_not_found"}'],
    ['retry-delivery', ''],
  ]);
});

test('creatorProgramme links, adjustments and test rewards use PUT, DELETE and the statement month path', async () => {
  const link = { object: 'partner_user_link', partner_id: PARTNER, program_id: PROGRAM, linked: true, external_user_id: USER_ID, person_id: null, linked_at: 'x', livemode: true };
  const { calls, fetchLike } = capture([{ status: 200, json: link }, { status: 200, json: { ...link, linked: false } }, { status: 201, json: { object: 'partner_statement_adjustment', id: 'psa_1' } }, { status: 201, json: { ...earning, livemode: false } }]);
  const c = client(fetchLike);
  assert.equal((await c.creatorProgramme.linkUser(PROGRAM, PARTNER, { externalUserId: USER_ID })).linked, true);
  assert.equal((await c.creatorProgramme.unlinkUser(PROGRAM, PARTNER)).linked, false);
  await c.creatorProgramme.addStatementAdjustment(PROGRAM, PARTNER, { month: '2026-12', text: 'Counted twice', amountMinor: -500 });
  assert.equal((await c.creatorProgramme.createTestReward(PROGRAM)).livemode, false);
  assert.deepEqual(calls.map((x) => `${x.method} ${new URL(x.url).pathname}`), [
    `PUT /v1/partner-programs/${PROGRAM}/partners/${PARTNER}/external-user`,
    `DELETE /v1/partner-programs/${PROGRAM}/partners/${PARTNER}/external-user`,
    `POST /v1/partner-programs/${PROGRAM}/statements/2026-12/partners/${PARTNER}/adjustments`,
    `POST /v1/partner-programs/${PROGRAM}/test-reward`,
  ]);
  assert.deepEqual(JSON.parse(calls[0]!.body), { external_user_id: USER_ID });
  assert.equal(calls[1]!.headers['idempotency-key'], undefined);
  assert.deepEqual(JSON.parse(calls[2]!.body), { text: 'Counted twice', amount_minor: -500 });
});

test('creatorProgramme reads: filters as query parameters, lazy pages', async () => {
  const { calls, fetchLike } = capture([
    { status: 200, json: { object: 'list', data: [earning], has_more: true, next_cursor: EARNING } },
    { status: 200, json: { object: 'list', data: [{ ...earning, id: 'pen_2' }], has_more: false, next_cursor: null } },
    { status: 200, json: { object: 'partner', id: PARTNER, external_user_id: USER_ID } },
  ]);
  const c = client(fetchLike);
  const all = await c.creatorProgramme.listEarnings(PROGRAM, { status: 'awaiting_decision', rewardType: 'in_app' }).toArray();
  assert.deepEqual(all.map((e) => e.id), [EARNING, 'pen_2']);
  assert.equal(new URL(calls[1]!.url).search, `?status=awaiting_decision&reward_type=in_app&starting_after=${EARNING}`);
  const creator = await c.creatorProgramme.getCreator(PROGRAM, PARTNER);
  assert.equal(creator.external_user_id, USER_ID);
});

test('creatorProgramme local checks: nothing is sent', async () => {
  const { calls, fetchLike } = capture();
  const c = client(fetchLike);
  const param = async (p: Promise<unknown>) => {
    const e = await p.then(() => null, (err: unknown) => err);
    assert.ok(e instanceof InvalidRequestError);
    assert.equal(e.httpStatus, null);
    return e.param;
  };
  assert.equal(await param(c.creatorProgramme.approve('', EARNING)), 'program_id');
  assert.equal(await param(c.creatorProgramme.approve(PROGRAM, '')), 'earning_id');
  assert.equal(await param(c.creatorProgramme.reject(PROGRAM, EARNING, {} as never)), 'reason_code');
  assert.equal(await param(c.creatorProgramme.hold(PROGRAM, EARNING, { reasonCode: 'other' } as never)), 'days');
  assert.equal(await param(c.creatorProgramme.markDeliveryFailed(PROGRAM, EARNING, {} as never)), 'reason');
  assert.equal(await param(c.creatorProgramme.linkUser(PROGRAM, PARTNER, { externalUserId: '' })), 'external_user_id');
  assert.equal(await param(c.creatorProgramme.unlinkUser(PROGRAM, '')), 'partner_id');
  assert.equal(await param(c.creatorProgramme.addStatementAdjustment(PROGRAM, PARTNER, { month: '', text: 'x' })), 'month');
  assert.equal(await param(c.creatorProgramme.addStatementAdjustment(PROGRAM, PARTNER, { month: '2026-12', text: '' })), 'text');
  assert.throws(() => c.creatorProgramme.listEarnings(''), InvalidRequestError);
  assert.equal(calls.length, 0);
});

test('creatorProgramme errors map to their classes and never log the user ID or note', async () => {
  const logs: string[] = [];
  const body = (status: number, type: string, code: string) => ({ status, json: { error: { type, code, message: 'No.', request_id: 'req_1' } } });
  const { fetchLike } = capture([body(403, 'permission', 'creator_rewards_automation_unavailable'), body(409, 'conflict', 'settled_use_adjustment'), body(500, 'server', 'boom'), body(500, 'server', 'boom')]);
  const c = client(fetchLike, { maxRetries: 1, logger: recordingLogger(logs) });
  await assert.rejects(c.creatorProgramme.linkUser(PROGRAM, PARTNER, { externalUserId: USER_ID }), (e: unknown) => e instanceof PermissionError && e.code === 'creator_rewards_automation_unavailable');
  await assert.rejects(c.creatorProgramme.reverse(PROGRAM, EARNING, { reasonCode: 'refunded', note: NOTE }), (e: unknown) => e instanceof ConflictError && e.code === 'settled_use_adjustment');
  await assert.rejects(c.creatorProgramme.reject(PROGRAM, EARNING, { reasonCode: 'other', note: NOTE }));
  const all = logs.join('\n');
  assert.ok(!all.includes(USER_ID));
  assert.ok(!all.includes(NOTE));
});

test('typed reward events: asCreatorReward, asCreatorCommission, asCreator, asCreatorUserLink, asCreatorMilestone and the new EventType constants', () => {
  const secret = 'whsec_unit';
  const now = 1_800_000_000;
  const verify = (type: string, object: unknown) => {
    const raw = JSON.stringify({ id: 'evt_1', object: 'event', type, api_version: '2026-10-01', created_at: 'x', organization_id: 'org_1', livemode: true, data: { object } });
    const sig = createHmac('sha256', secret).update(`${now}.${raw}`).digest('hex');
    return webhooks.verify(raw, `t=${now},v1=${sig}`, secret, { now });
  };
  const reward = verify(EventType.PartnerRewardDeliveryRequested, { object: 'partner_reward', earning_id: EARNING, idempotency_key: EARNING, reward_key: 'premium_1m', quantity: 1, external_user_id: USER_ID, status: 'approved', reward_type: 'in_app', program_id: PROGRAM, partner_id: PARTNER, livemode: true });
  assert.equal(reward.asCreatorReward()?.reward_key, 'premium_1m');
  assert.equal(reward.asCreatorCommission(), null);
  assert.equal(reward.asCreator(), null);
  const typed = reward.typed();
  if (typed.type === EventType.PartnerRewardDeliveryRequested) assert.equal(typed.data.object.idempotency_key, EARNING);
  const decision = verify(EventType.PartnerEarningDecisionNeeded, { object: 'partner_commission', earning_id: EARNING, decision_due_at: '2027-02-09T00:00:00Z' });
  assert.equal(decision.asCreatorCommission()?.decision_due_at, '2027-02-09T00:00:00Z');
  assert.equal(decision.asCreatorCommission()?.earning_id, EARNING);
  assert.equal(decision.asCreatorReward(), null);
  const linked = verify(EventType.PartnerUserLinked, { object: 'partner_user_link', partner_id: PARTNER, program_id: PROGRAM, external_user_id: USER_ID, linked_at: '2027-01-02T09:00:00Z', livemode: true });
  assert.equal(linked.asCreatorUserLink()?.external_user_id, USER_ID);
  assert.equal(linked.asCreator(), null);
  assert.equal(verify(EventType.PartnerApproved, { object: 'partner', id: PARTNER }).asCreatorUserLink(), null);
  const milestone = verify(EventType.PartnerMilestoneReached, { object: 'partner_milestone_award', id: 'pma_1', milestone_id: 'pml_1', program_id: PROGRAM, partner_id: PARTNER, trigger: 'goal', goal_key: null, count: 10, earning_id: 'pen_m1', reached_at: '2027-01-02T09:00:00Z', livemode: true }).asCreatorMilestone();
  assert.equal(milestone?.count, 10);
  assert.equal(milestone?.id, 'pma_1');
  assert.equal(milestone?.milestone_id, 'pml_1');
  assert.equal(milestone?.reached_at, '2027-01-02T09:00:00Z');
  assert.equal(EventType.PartnerRewardDeliveryOverdue, 'partner_reward.delivery_overdue');
  assert.equal(EventType.PartnerEarningHoldExtended, 'partner_earning.hold_extended');
});

test('creatorProgramme settings, milestones, linked user and statement adjustments: paths, methods and bodies', async () => {
  const settings = { object: 'partner_decision_settings', program_id: PROGRAM, decision_mode: 'business', decision_timeout_days: 14, decision_timeout_action: 'reject', delivery_overdue_hours: 72, livemode: true };
  const list = { object: 'list', data: [] };
  const { calls, fetchLike } = capture([
    { status: 200, json: settings }, { status: 200, json: settings }, { status: 200, json: list }, { status: 200, json: list },
    { status: 200, json: { object: 'partner_user_link', partner_id: PARTNER, program_id: PROGRAM, linked: false, external_user_id: null, linked_at: null, livemode: true } },
    { status: 200, json: list },
  ]);
  const c = client(fetchLike);
  assert.equal((await c.creatorProgramme.getDecisionSettings(PROGRAM)).decision_mode, 'business');
  await c.creatorProgramme.updateDecisionSettings(PROGRAM, { decisionMode: 'business', decisionTimeoutDays: 14 });
  await c.creatorProgramme.getMilestones(PROGRAM);
  await c.creatorProgramme.updateMilestones(PROGRAM, [{ trigger: 'paid_order', count: 10, amount_minor: 1000000 }]);
  assert.equal((await c.creatorProgramme.getLinkedUser(PROGRAM, PARTNER)).linked, false);
  await c.creatorProgramme.listStatementAdjustments(PROGRAM, PARTNER, '2026-12');
  assert.deepEqual(calls.map((x) => `${x.method} ${new URL(x.url).pathname}`), [
    `GET /v1/partner-programs/${PROGRAM}/decision-settings`,
    `PUT /v1/partner-programs/${PROGRAM}/decision-settings`,
    `GET /v1/partner-programs/${PROGRAM}/milestones`,
    `PUT /v1/partner-programs/${PROGRAM}/milestones`,
    `GET /v1/partner-programs/${PROGRAM}/partners/${PARTNER}/external-user`,
    `GET /v1/partner-programs/${PROGRAM}/statements/2026-12/partners/${PARTNER}/adjustments`,
  ]);
  assert.deepEqual(JSON.parse(calls[1]!.body), { decision_mode: 'business', decision_timeout_days: 14 });
  assert.deepEqual(JSON.parse(calls[3]!.body), { milestones: [{ trigger: 'paid_order', count: 10, amount_minor: 1000000 }] });
  await assert.rejects(c.creatorProgramme.updateMilestones(PROGRAM, undefined as never), (e: unknown) => e instanceof InvalidRequestError && e.param === 'milestones');
  await assert.rejects(c.creatorProgramme.listStatementAdjustments(PROGRAM, PARTNER, ''), (e: unknown) => e instanceof InvalidRequestError && e.param === 'month');
  assert.equal(calls.length, 6);
});
