import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { EventType, ExportColumn, InvalidRequestError, NotFoundError, webhooks, type Customer, type CustomerStatusChange, type SegmentMembership } from '../../src/index.js';
import { capture, client } from './helpers.js';

const CUSTOMER_ID = 'CUS-77-secret';
const customer = { object: 'customer', id: 'ctm_1', customer_id: CUSTOMER_ID, status: { key: 'repeat', name: 'Repeat', changed_at: null } };

test('customers: the customer ID goes in the body, never in the URL', async () => {
  const { calls, fetchLike } = capture([
    { status: 200, json: customer },
    { status: 200, json: { object: 'customer_timeline', customer: 'ctm_1', data: [], has_more: false, next_cursor: null } },
    { status: 200, json: customer },
    { status: 201, json: { object: 'customer_deletion', id: 'ctd_1', status: 'done', removed: {} } },
  ]);
  const c = client(fetchLike);
  const got: Customer = await c.customers.get(CUSTOMER_ID);
  assert.equal(got.status.key, 'repeat');
  await c.customers.timeline(CUSTOMER_ID, { before: new Date('2026-10-26T11:00:00Z'), limit: 20 });
  await c.customers.setAttributes(CUSTOMER_ID, { plan: 'gold', trial_source: null });
  const deletion = await c.customers.delete(CUSTOMER_ID);
  assert.equal(deletion.id, 'ctd_1');
  for (const call of calls) {
    assert.equal(call.method, 'POST');
    assert.ok(!call.url.includes(CUSTOMER_ID), call.url);
    assert.ok(!call.url.includes('?'), call.url);
    assert.equal(JSON.parse(call.body).customer_id, CUSTOMER_ID);
    assert.ok(call.headers['idempotency-key'] ?? call.headers['Idempotency-Key']);
  }
  assert.deepEqual(calls.map((x) => new URL(x.url).pathname), ['/v1/customers/lookup', '/v1/customers/timeline', '/v1/customers/attributes', '/v1/customer-deletions']);
  assert.deepEqual(JSON.parse(calls[1]!.body), { customer_id: CUSTOMER_ID, before: '2026-10-26T11:00:00Z', limit: 20 });
  assert.deepEqual(JSON.parse(calls[2]!.body), { customer_id: CUSTOMER_ID, attributes: { plan: 'gold', trial_source: null } });
});

test('customers: local checks name the argument, never the value', async () => {
  const { calls, fetchLike } = capture();
  const c = client(fetchLike);
  await assert.rejects(c.customers.get(''), (e: unknown) => e instanceof InvalidRequestError && e.code === 'invalid_argument' && e.param === 'customer_id');
  await assert.rejects(
    c.customers.setAttributes(CUSTOMER_ID, null as unknown as Record<string, string>),
    (e: unknown) => e instanceof InvalidRequestError && e.param === 'attributes' && !e.message.includes(CUSTOMER_ID),
  );
  await assert.rejects(c.customers.setAttributes(CUSTOMER_ID, ['a'] as unknown as Record<string, string>), (e: unknown) => e instanceof InvalidRequestError && e.param === 'attributes');
  await assert.rejects(c.customers.getDeletion(''), (e: unknown) => e instanceof InvalidRequestError && e.param === 'deletion_id');
  await assert.rejects(c.segments.get(''), (e: unknown) => e instanceof InvalidRequestError && e.param === 'segment_id');
  await assert.rejects(c.segments.create({ name: '', rules: {} }), (e: unknown) => e instanceof InvalidRequestError && e.param === 'name');
  assert.throws(() => c.segments.members(''), (e: unknown) => e instanceof InvalidRequestError && e.param === 'segment_id');
  assert.equal(calls.length, 0);
});

test('customers: a not-found answer never carries the ID the SDK sent, in the error or the logs', async () => {
  const logs: string[] = [];
  const { fetchLike } = capture([{ status: 404, json: { error: { type: 'not_found', code: 'customer_not_found', message: 'No customer with this customer ID.', param: 'customer_id', request_id: 'req_1' } } }]);
  const c = client(fetchLike, { maxRetries: 0, logger: { warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m), debug: (m: string) => logs.push(m), info: (m: string) => logs.push(m) } });
  const error = await c.customers.get(CUSTOMER_ID).catch((e: unknown) => e);
  assert.ok(error instanceof NotFoundError);
  assert.equal(error.code, 'customer_not_found');
  assert.ok(!error.message.includes(CUSTOMER_ID));
  assert.ok(!JSON.stringify(error.raw ?? {}).includes(CUSTOMER_ID));
  assert.ok(!logs.join('\n').includes(CUSTOMER_ID));
});

test('customers.list: body cursor paging keeps the filters', async () => {
  const { calls, fetchLike } = capture([
    { status: 200, json: { object: 'list', data: [{ id: 'ctm_1' }], has_more: true, next_cursor: 'c2', columns: [], private_mode: false } },
    { status: 200, json: { object: 'list', data: [{ id: 'ctm_2' }], has_more: false, next_cursor: null, columns: [], private_mode: false } },
  ]);
  const c = client(fetchLike);
  const all = await c.customers.list({ filters: { status: ['repeat'], app_installed: false }, sort: '-paid_minor' }).toArray();
  assert.deepEqual(all.map((x) => x.id), ['ctm_1', 'ctm_2']);
  assert.deepEqual(JSON.parse(calls[1]!.body), { filters: { status: ['repeat'], app_installed: false }, sort: '-paid_minor', cursor: 'c2' });
  assert.notEqual(calls[0]!.headers['idempotency-key'], calls[1]!.headers['idempotency-key']);
});

test('segments: create, update with a null description, delete, members paging and summary', async () => {
  const seg = { object: 'segment', id: 'seg_1', name: 'A', rules: { match: 'all', conditions: [] } };
  const { calls, fetchLike } = capture([
    { status: 201, json: seg },
    { status: 200, json: { ...seg, description: null } },
    { status: 204, text: '' },
    { status: 200, json: { object: 'list', data: [{ customer: 'ctm_1' }], has_more: true, next_cursor: 'ctm_1', total: 2 } },
    { status: 200, json: { object: 'list', data: [{ customer: 'ctm_2' }], has_more: false, next_cursor: null, total: 2 } },
    { status: 200, json: { object: 'segment_page', segment: seg, sample: [] } },
    { status: 200, json: { object: 'list', data: [seg], limit: 20, used: 1 } },
  ]);
  const c = client(fetchLike);
  await c.segments.create({ name: 'A', rules: seg.rules });
  await c.segments.update('seg_1', { description: null });
  assert.equal(await c.segments.delete('seg_1'), undefined);
  const members = await c.segments.members('seg_1', { limit: 1 }).toArray();
  assert.deepEqual(members.map((m) => m.customer), ['ctm_1', 'ctm_2']);
  assert.equal((await c.segments.summary('seg_1')).segment.id, 'seg_1');
  assert.equal((await c.segments.list()).used, 1);
  assert.deepEqual(JSON.parse(calls[1]!.body), { description: null });
  assert.equal(calls[2]!.method, 'DELETE');
  assert.equal(calls[2]!.body, '');
  assert.equal(new URL(calls[4]!.url).search, '?limit=1&starting_after=ctm_1');
});

test('webhooks: customer.status_changed and segment.entered / segment.left are typed', () => {
  const secret = 'whsec_unit_customers';
  const verify = (type: string, object: unknown) => {
    const body = JSON.stringify({ id: 'evt_1', object: 'event', type, api_version: '2026-10-01', created_at: '2026-10-26T12:00:00Z', organization_id: 'org_1', livemode: false, data: { object } });
    const t = 1_793_016_000;
    return webhooks.verify(body, `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`, secret, { now: t });
  };
  const change = verify(EventType.CustomerStatusChanged, { object: 'customer_status_change', customer_id: null, status: 'inactive', previous_status: 'repeat', occurred_at: '2026-10-26T11:00:00Z', livemode: false });
  const status: CustomerStatusChange | null = change.asCustomerStatusChange();
  assert.equal(status?.status, 'inactive');
  assert.equal(status?.customer_id, null);
  assert.equal(change.asSegmentMembership(), null);
  const typed = change.typed();
  if (typed.type === EventType.CustomerStatusChanged) assert.equal(typed.data.object.previous_status, 'repeat');
  else assert.fail('narrowing');
  for (const type of [EventType.SegmentEntered, EventType.SegmentLeft]) {
    const event = verify(type, { object: 'segment_membership', customer_id: 'CUS-1', segment_id: 'seg_1', occurred_at: '2026-10-26T11:00:00Z', livemode: false });
    const membership: SegmentMembership | null = event.asSegmentMembership();
    assert.equal(membership?.segment_id, 'seg_1');
    assert.equal(event.asCustomerStatusChange(), null);
  }
  assert.equal(verify('segment.recounted', { object: 'segment', id: 'seg_1' }).asSegmentMembership(), null);
  assert.equal(verify('customer.status_changed', 'nope').asCustomerStatusChange(), null);
});

test('tags, manual groups and question answers: customer IDs stay in bodies; CSV comes back as UTF-8 text', async () => {
  const csv = 'customer_id,status\r\nCUS-1,repeat\r\n"Ọjà, ₦",new\r\n';
  const { calls, fetchLike } = capture([
    { status: 200, json: { ...customer, tags: ['vip'] } },
    { status: 200, text: csv, headers: { 'content-type': 'text/csv; charset=utf-8' } },
    { status: 201, json: { object: 'segment', id: 'seg_1', kind: 'manual', rules: {} } },
    { status: 200, json: { object: 'group_members_change', changed: 1, unchanged: 0, not_found: 0, size: 3, size_text: '3 customers now', livemode: false } },
    { status: 200, json: { object: 'list', data: [], has_more: false, next_cursor: null } },
    { status: 200, text: csv, headers: { 'content-type': 'text/csv' } },
  ]);
  const c = client(fetchLike);
  assert.deepEqual((await c.customers.setTags(CUSTOMER_ID, { add: ['vip'] })).tags, ['vip']);
  assert.equal(await c.customers.export({ columns: ['customer_id', 'status'] }), csv);
  assert.equal((await c.segments.create({ name: 'Beta testers', kind: 'manual' })).kind, 'manual');
  const change = await c.segments.addMembers('seg_1', [CUSTOMER_ID]);
  assert.equal(change.changed, 1);
  assert.equal(change.size, 3);
  await c.questionAnswers.lookupPage(CUSTOMER_ID);
  assert.equal(await c.questionAnswers.export('iam_1'), csv);
  for (const call of calls) assert.ok(!call.url.includes(CUSTOMER_ID), call.url);
  assert.deepEqual(JSON.parse(calls[0]!.body), { customer_id: CUSTOMER_ID, add: ['vip'] });
  assert.deepEqual(JSON.parse(calls[2]!.body), { name: 'Beta testers', kind: 'manual' });
  assert.deepEqual(JSON.parse(calls[3]!.body), { customer_ids: [CUSTOMER_ID] });
  assert.equal(new URL(calls[5]!.url).search, '?message_id=iam_1');
});

test('tags, manual groups and question answers: local checks', async () => {
  const { calls, fetchLike } = capture();
  const c = client(fetchLike);
  await assert.rejects(c.customers.setTags('', { add: ['vip'] }), (e: unknown) => e instanceof InvalidRequestError && e.param === 'customer_id');
  await assert.rejects(c.segments.create({ name: 'Rules without rules' }), (e: unknown) => e instanceof InvalidRequestError && e.param === 'rules');
  await assert.rejects(c.segments.addMembers('seg_1', []), (e: unknown) => e instanceof InvalidRequestError && e.param === 'customer_ids');
  await assert.rejects(c.segments.removeMembers('seg_1', null as unknown as string[]), (e: unknown) => e instanceof InvalidRequestError && e.param === 'customer_ids');
  await assert.rejects(c.segments.addMembers('', ['CUS-1']), (e: unknown) => e instanceof InvalidRequestError && e.param === 'segment_id');
  await assert.rejects(c.questionAnswers.listPage(''), (e: unknown) => e instanceof InvalidRequestError && e.param === 'message_id');
  await assert.rejects(c.questionAnswers.summary(''), (e: unknown) => e instanceof InvalidRequestError && e.param === 'message_id');
  await assert.rejects(c.questionAnswers.export(''), (e: unknown) => e instanceof InvalidRequestError && e.param === 'message_id');
  await assert.rejects(c.questionAnswers.lookupPage(''), (e: unknown) => e instanceof InvalidRequestError && e.param === 'customer_id');
  assert.throws(() => c.questionAnswers.lookup(''), (e: unknown) => e instanceof InvalidRequestError && e.param === 'customer_id');
  assert.throws(() => c.questionAnswers.list(''), (e: unknown) => e instanceof InvalidRequestError && e.param === 'message_id');
  assert.equal(calls.length, 0);
});

test('tags in use, the tag filter, export columns and paged answer lookups', async () => {
  const { calls, fetchLike } = capture([
    { status: 200, json: { object: 'list', data: [{ tag: 'vip', customers: null, customers_text: 'Fewer than 10' }] } },
    { status: 200, text: 'customer_id\r\n', headers: { 'content-type': 'text/csv' } },
    { status: 200, json: { object: 'list', data: [{ object: 'question_answer', id: 'qan_1' }], has_more: true, next_cursor: 'cur_1' } },
    { status: 200, json: { object: 'list', data: [{ object: 'question_answer', id: 'qan_2' }], has_more: false, next_cursor: null } },
  ]);
  const c = client(fetchLike);
  const tags = await c.customers.listTags();
  assert.equal(tags.data[0]!.customers, null);
  await c.customers.export({ filters: { tag: ['vip'] }, columns: [ExportColumn.CustomerId, ExportColumn.LastActivityAt] });
  const answers = await c.questionAnswers.lookup(CUSTOMER_ID, { limit: 1 }).toArray();
  assert.deepEqual(answers.map((a) => a.id), ['qan_1', 'qan_2']);
  assert.equal(calls[0]!.method, 'GET');
  assert.equal(new URL(calls[0]!.url).pathname, '/v1/customers/tags');
  assert.deepEqual(JSON.parse(calls[1]!.body), { filters: { tag: ['vip'] }, columns: ['customer_id', 'last_activity_at'] });
  assert.deepEqual(JSON.parse(calls[3]!.body), { customer_id: CUSTOMER_ID, limit: 1, starting_after: 'cur_1' });
  assert.notEqual(calls[2]!.headers['idempotency-key'], calls[3]!.headers['idempotency-key']);
  for (const call of calls) assert.ok(!call.url.includes(CUSTOMER_ID), call.url);
});
