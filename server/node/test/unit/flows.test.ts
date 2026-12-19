import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { ConflictError, EventType, InvalidRequestError, webhooks, type FlowAction, type FlowConversion, type FlowEntry, type FlowPage, type FlowStepFailure, type WebsiteMessageChecks, type WebsiteMessageVersionList } from '../../src/index.js';
import { capture, client } from './helpers.js';

const CUSTOMER_ID = 'CUS-77-secret';
const FLOW = 'flw_1';
const flow = { object: 'flow', id: FLOW, name: 'Welcome', status: 'live', definition: {}, canvas: {}, livemode: false };
const people = { object: 'flow_people_request', accepted: 1, unknown: 0, livemode: false };

test('flows: customer IDs go in the body, never in the URL; every POST has an idempotency key', async () => {
  const { calls, fetchLike } = capture([
    { status: 200, json: people },
    { status: 200, json: people },
    { status: 200, json: { ...people, accepted: 40 } },
    { status: 200, json: people },
  ]);
  const c = client(fetchLike);
  assert.equal((await c.flows.addPeople(FLOW, [CUSTOMER_ID])).accepted, 1);
  await c.flows.removePeople(FLOW, [CUSTOMER_ID]);
  await c.flows.addSegment(FLOW, 'seg_1');
  await c.flows.removeEveryone(FLOW);
  assert.deepEqual(calls.map((x) => `${x.method} ${new URL(x.url).pathname}${new URL(x.url).search}`), [
    'POST /v1/flows/flw_1/people',
    'POST /v1/flows/flw_1/people/remove',
    'POST /v1/flows/flw_1/people',
    'POST /v1/flows/flw_1/people/remove',
  ]);
  assert.deepEqual(calls.map((x) => JSON.parse(x.body)), [{ customer_ids: [CUSTOMER_ID] }, { customer_ids: [CUSTOMER_ID] }, { segment_id: 'seg_1' }, { everyone: true }]);
  for (const call of calls) {
    assert.ok(!call.url.includes(CUSTOMER_ID), call.url);
    assert.ok(call.headers['idempotency-key']);
  }
});

test('flows: a refusal never carries the customer IDs, in the error or the logs', async () => {
  const logs: string[] = [];
  const { fetchLike } = capture([{ status: 409, json: { error: { type: 'conflict', code: 'flow_not_manual', message: 'This flow starts on a trigger.', request_id: 'req_1' } } }]);
  const c = client(fetchLike, { maxRetries: 0, logger: { warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m), debug: (m: string) => logs.push(m), info: (m: string) => logs.push(m) } });
  const error = await c.flows.addPeople(FLOW, [CUSTOMER_ID]).catch((e: unknown) => e);
  assert.ok(error instanceof ConflictError);
  assert.equal(error.code, 'flow_not_manual');
  assert.ok(!error.message.includes(CUSTOMER_ID));
  assert.ok(!logs.join('\n').includes(CUSTOMER_ID));
});

test('flows: list pages with starting_after and keeps the filters; dates go as days', async () => {
  const page = (ids: string[], next: string | null): Partial<FlowPage> => ({ object: 'list', data: ids.map((id) => ({ object: 'flow', id }) as never), has_more: next !== null, next_cursor: next, live_flows: 1, live_flow_limit: null });
  const { calls, fetchLike } = capture([
    { status: 200, json: page(['flw_1'], 'cur_1') },
    { status: 200, json: page(['flw_2'], null) },
    { status: 200, json: page([], null) },
  ]);
  const c = client(fetchLike);
  const all = await c.flows.list({ status: 'live', q: 'welcome', from: new Date('2026-11-17T23:30:00Z'), to: '2026-12-16', limit: 1 }).toArray();
  assert.deepEqual(all.map((f) => f.id), ['flw_1', 'flw_2']);
  assert.equal(new URL(calls[0]!.url).search, '?status=live&q=welcome&from=2026-11-17&to=2026-12-16&limit=1');
  assert.equal(new URL(calls[1]!.url).search, '?status=live&q=welcome&from=2026-11-17&to=2026-12-16&limit=1&starting_after=cur_1');
  await c.flows.listPage({ endingBefore: 'cur_0' });
  assert.equal(new URL(calls[2]!.url).search, '?ending_before=cur_0');
  for (const call of calls) assert.equal(call.method, 'GET');
});

test('flows: create, update, check, publish, reject, versions and the reports send what the API expects', async () => {
  const { calls, fetchLike } = capture([
    { status: 201, json: flow },
    { status: 200, json: flow },
    { status: 200, json: { object: 'flow_check', ok: true, needs_approval: false, problems: [], people_at_removed_steps: null, livemode: false } },
    { status: 200, json: flow },
    { status: 200, json: flow },
    { status: 200, json: flow },
    { status: 200, json: flow },
    { status: 200, json: { object: 'flow_results', flow_id: FLOW, totals: { entered: null, hidden: { entered: 'fewer_than_10' } } } },
    { status: 200, json: { object: 'ab_breakdown', rows: [] } },
    { status: 200, json: flow },
    { status: 200, json: { object: 'flow_breakdown', rows: [] } },
    { status: 200, json: flow },
  ]);
  const c = client(fetchLike);
  await c.flows.create({ name: 'Welcome', templateKey: 'welcome' });
  await c.flows.update(FLOW, { description: null, canvas: { positions: {} } });
  await c.flows.check(FLOW);
  await c.flows.publish(FLOW, { movePolicy: 'stay', note: 'Shorter wait' });
  await c.flows.reject(FLOW, 'Wrong discount');
  await c.flows.restoreVersion(FLOW, 'flv_1');
  await c.flows.approve(FLOW);
  const results = await c.flows.results(FLOW, { versionId: 'flv_1', from: '2026-11-01' });
  assert.equal(results.totals.entered, null);
  assert.equal(results.totals.hidden?.entered, 'fewer_than_10');
  await c.flows.abTestBreakdown(FLOW, 'stp_split_1', 'platform');
  await c.flows.pickAbTestWinner(FLOW, 'stp_split_1', 'b');
  await c.flows.breakdown(FLOW, 'country', { to: '2026-12-16' });
  await c.flows.archive(FLOW);
  const req = calls.map((x) => `${x.method} ${new URL(x.url).pathname}${new URL(x.url).search}`);
  assert.deepEqual(req, [
    'POST /v1/flows',
    'PATCH /v1/flows/flw_1',
    'POST /v1/flows/flw_1/check',
    'POST /v1/flows/flw_1/publish',
    'POST /v1/flows/flw_1/reject',
    'POST /v1/flows/flw_1/versions/flv_1/restore',
    'POST /v1/flows/flw_1/approve',
    'GET /v1/flows/flw_1/results?version_id=flv_1&from=2026-11-01',
    'GET /v1/flows/flw_1/ab-tests/stp_split_1/breakdown?category=platform',
    'POST /v1/flows/flw_1/ab-tests/stp_split_1/winner',
    'GET /v1/flows/flw_1/breakdown?category=country&to=2026-12-16',
    'DELETE /v1/flows/flw_1',
  ]);
  assert.deepEqual(JSON.parse(calls[0]!.body), { name: 'Welcome', template_key: 'welcome' });
  assert.deepEqual(JSON.parse(calls[1]!.body), { description: null, canvas: { positions: {} } });
  assert.deepEqual(JSON.parse(calls[2]!.body), {});
  assert.deepEqual(JSON.parse(calls[3]!.body), { move_policy: 'stay', note: 'Shorter wait' });
  assert.deepEqual(JSON.parse(calls[4]!.body), { reason: 'Wrong discount' });
  assert.equal(calls[5]!.body, '');
  assert.equal(calls[6]!.body, '');
  assert.deepEqual(JSON.parse(calls[9]!.body), { path_key: 'b' });
  assert.equal(calls[11]!.body, '');
});

test('flow reports for one version; calls with the request options by position keep their meaning', async () => {
  const { calls, fetchLike } = capture(Array.from({ length: 6 }, () => ({ status: 200, json: { rows: [], tests: [] } })));
  const c = client(fetchLike);
  await c.flows.abTests(FLOW, { versionId: 'flv_1' }, { maxRetries: 0 });
  await c.flows.breakdown(FLOW, 'country', { versionId: 'flv_1' }, { maxRetries: 0 });
  await c.flows.abTestBreakdown(FLOW, 'stp_1', 'platform', { maxRetries: 0 }, { versionId: 'flv_1' });
  await c.flows.abTestBreakdown(FLOW, 'stp_1', 'platform', { maxRetries: 0 });
  await c.flows.breakdown(FLOW, 'country', { from: '2026-11-01' }, { maxRetries: 0 });
  await c.flows.export(FLOW, { report: 'steps', versionId: 'flv_1' });
  assert.deepEqual(
    calls.map((x) => new URL(x.url).pathname.replace('/v1/flows/flw_1/', '') + new URL(x.url).search),
    [
      'ab-tests?version_id=flv_1',
      'breakdown?category=country&version_id=flv_1',
      'ab-tests/stp_1/breakdown?category=platform&version_id=flv_1',
      'ab-tests/stp_1/breakdown?category=platform',
      'breakdown?category=country&from=2026-11-01',
      'export?report=steps&version_id=flv_1',
    ],
  );
});

test('flows.export returns the CSV as UTF-8 text', async () => {
  const csv = 'day,entered\r\n2026-12-15,40\r\n"Ọjà, ₦",12\r\n';
  const { calls, fetchLike } = capture([{ status: 200, text: csv, headers: { 'content-type': 'text/csv; charset=utf-8' } }]);
  const c = client(fetchLike);
  assert.equal(await c.flows.export(FLOW, { report: 'steps', from: '2026-12-01' }), csv);
  assert.equal(new URL(calls[0]!.url).search, '?report=steps&from=2026-12-01');
});

test('website messages: paging, create with wire fields, actions and reports', async () => {
  const msg = { object: 'website_message', id: 'iam_1', name: 'Bar', status: 'draft', format: 'top_bar' };
  const { calls, fetchLike } = capture([
    { status: 200, json: { object: 'list', data: [msg], has_more: true, next_cursor: 'cur_2', live_messages: 0, live_message_limit: null } },
    { status: 200, json: { object: 'list', data: [{ ...msg, id: 'iam_2' }], has_more: false, next_cursor: null, live_messages: 0, live_message_limit: null } },
    { status: 201, json: msg },
    { status: 200, json: msg },
    { status: 200, json: msg },
    { status: 200, json: msg },
    { status: 200, json: msg },
    { status: 200, json: { object: 'website_message_results', totals: { people: null } } },
    { status: 200, json: { object: 'website_message_ab_breakdown', rows: [] } },
  ]);
  const c = client(fetchLike);
  const all = await c.websiteMessages.list({ status: 'live', limit: 1 }).toArray();
  assert.deepEqual(all.map((m) => m.id), ['iam_1', 'iam_2']);
  await c.websiteMessages.create({ name: 'Bar', format: 'top_bar', content: { blocks: [] }, showOnCheckout: false, designMode: 'match_site', domains: ['shop.example.com'] });
  await c.websiteMessages.update('iam_1', { placeKey: null });
  await c.websiteMessages.publish('iam_1');
  await c.websiteMessages.pickWinner('iam_1', 'b');
  await c.websiteMessages.end('iam_1');
  assert.equal((await c.websiteMessages.results('iam_1', { from: '2026-11-17' })).totals.people, null);
  await c.websiteMessages.abBreakdown('iam_1', 'source');
  const req = calls.map((x) => `${x.method} ${new URL(x.url).pathname}${new URL(x.url).search}`);
  assert.deepEqual(req, [
    'GET /v1/website-messages?status=live&limit=1',
    'GET /v1/website-messages?status=live&limit=1&starting_after=cur_2',
    'POST /v1/website-messages',
    'PATCH /v1/website-messages/iam_1',
    'POST /v1/website-messages/iam_1/publish',
    'POST /v1/website-messages/iam_1/winner',
    'POST /v1/website-messages/iam_1/end',
    'GET /v1/website-messages/iam_1/results?from=2026-11-17',
    'GET /v1/website-messages/iam_1/results/breakdown?category=source',
  ]);
  assert.deepEqual(JSON.parse(calls[2]!.body), { name: 'Bar', format: 'top_bar', content: { blocks: [] }, show_on_checkout: false, domains: ['shop.example.com'], design_mode: 'match_site' });
  assert.deepEqual(JSON.parse(calls[3]!.body), { place_key: null });
  assert.equal(calls[4]!.body, '');
  assert.deepEqual(JSON.parse(calls[5]!.body), { variant: 'b' });
});

test('discount code lists: create, update, delete and addCodes', async () => {
  const list = { object: 'discount_code_list', id: 'dcl_1', name: 'Dec', total: 0, available: 0, assigned: 0, status: 'empty' };
  const { calls, fetchLike } = capture([
    { status: 201, json: list },
    { status: 200, json: list },
    { status: 204, text: '' },
    { status: 200, json: { object: 'discount_code_upload', added: 1, duplicates: 1, refused: 1, refused_by_reason: { looks_personal: 1 }, refused_rows: { looks_personal: [3] }, list, livemode: false } },
  ]);
  const c = client(fetchLike);
  await c.discountCodeLists.create({ name: 'Dec', lowCodesAlert: 50 });
  await c.discountCodeLists.update('dcl_1', { lowCodesAlert: null });
  assert.equal(await c.discountCodeLists.delete('dcl_1'), undefined);
  const upload = await c.discountCodeLists.addCodes('dcl_1', ['XMAS-1', 'XMAS-1', '08031234567']);
  assert.deepEqual(upload.refused_rows, { looks_personal: [3] });
  assert.deepEqual(JSON.parse(calls[0]!.body), { name: 'Dec', low_codes_alert: 50 });
  assert.deepEqual(JSON.parse(calls[1]!.body), { low_codes_alert: null });
  assert.equal(calls[2]!.method, 'DELETE');
  assert.deepEqual(JSON.parse(calls[3]!.body), { codes: ['XMAS-1', 'XMAS-1', '08031234567'] });
  assert.equal(new URL(calls[3]!.url).pathname, '/v1/discount-code-lists/dcl_1/codes');
});

test('customer imports: rows in the body, Dates as RFC 3339', async () => {
  const imp = { object: 'customer_import', id: 'cim_1', source: 'api', status: 'queued' };
  const { calls, fetchLike } = capture([{ status: 201, json: imp }, { status: 200, json: imp }]);
  const c = client(fetchLike);
  await c.customerImports.importRows([
    { customer_id: CUSTOMER_ID, customer_since: new Date('2024-03-01T00:00:00Z'), attributes: { plan: 'gold' }, payments: [{ amount_minor: 250000, currency: 'NGN', paid_at: new Date('2026-11-02T10:00:00.123Z') }] },
    { customer_id: 'CUS-2' },
  ]);
  assert.deepEqual(JSON.parse(calls[0]!.body), {
    rows: [
      { customer_id: CUSTOMER_ID, customer_since: '2024-03-01T00:00:00Z', attributes: { plan: 'gold' }, payments: [{ amount_minor: 250000, currency: 'NGN', paid_at: '2026-11-02T10:00:00.123Z' }] },
      { customer_id: 'CUS-2' },
    ],
  });
  assert.ok(!calls[0]!.url.includes(CUSTOMER_ID));
  assert.equal((await c.customerImports.get('cim_1')).id, 'cim_1');
  assert.equal(new URL(calls[1]!.url).pathname, '/v1/customer-imports/cim_1');
});

test('flows, website messages, code lists and imports: local checks name the argument; nothing is sent', async () => {
  const { calls, fetchLike } = capture();
  const c = client(fetchLike);
  const bad = (param: string) => (e: unknown) => e instanceof InvalidRequestError && e.code === 'invalid_argument' && e.param === param && e.httpStatus === null;
  await assert.rejects(c.flows.get(''), bad('flow_id'));
  await assert.rejects(c.flows.update('', { name: 'x' }), bad('flow_id'));
  await assert.rejects(c.flows.create({ name: '' }), bad('name'));
  await assert.rejects(c.flows.getVersion(FLOW, ''), bad('version_id'));
  await assert.rejects(c.flows.addPeople(FLOW, []), bad('customer_ids'));
  await assert.rejects(c.flows.addPeople(FLOW, [1 as unknown as string]), bad('customer_ids'));
  await assert.rejects(c.flows.addPeople('', [CUSTOMER_ID]), bad('flow_id'));
  await assert.rejects(c.flows.removePeople(FLOW, null as unknown as string[]), bad('customer_ids'));
  await assert.rejects(c.flows.addSegment(FLOW, ''), bad('segment_id'));
  await assert.rejects(c.flows.reject(FLOW, ''), bad('reason'));
  await assert.rejects(c.flows.abTestBreakdown(FLOW, '', 'platform'), bad('step_id'));
  await assert.rejects(c.flows.abTestBreakdown(FLOW, 'stp_1', ''), bad('category'));
  await assert.rejects(c.flows.pickAbTestWinner(FLOW, 'stp_1', ''), bad('path_key'));
  await assert.rejects(c.flows.breakdown(FLOW, ''), bad('category'));
  await assert.rejects(c.flows.results(FLOW, { from: new Date(Number.NaN) }), bad('from'));
  assert.throws(() => c.flows.list({ to: new Date(Number.NaN) }), bad('to'));
  await assert.rejects(c.websiteMessages.get(''), bad('message_id'));
  await assert.rejects(c.websiteMessages.reject('iam_1', ''), bad('reason'));
  await assert.rejects(c.websiteMessages.pickWinner('iam_1', ''), bad('variant'));
  await assert.rejects(c.websiteMessages.abBreakdown('iam_1', ''), bad('category'));
  await assert.rejects(c.discountCodeLists.get(''), bad('list_id'));
  await assert.rejects(c.discountCodeLists.addCodes('dcl_1', []), bad('codes'));
  await assert.rejects(c.customerImports.importRows([]), bad('rows'));
  await assert.rejects(c.customerImports.get(''), bad('import_id'));
  assert.equal(calls.length, 0);
});

test('webhooks: flow.entered / flow.exited, flow.converted and flow.step_failed are typed, each only for its types', () => {
  const secret = 'whsec_unit_flows';
  const verify = (type: string, object: unknown) => {
    const body = JSON.stringify({ id: 'evt_1', object: 'event', type, api_version: '2026-10-01', created_at: '2026-10-26T12:00:00Z', organization_id: 'org_1', livemode: false, data: { object } });
    const t = 1_793_016_000;
    return webhooks.verify(body, `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`, secret, { now: t });
  };
  const entryObject = { object: 'flow_entry', flow_id: FLOW, version_id: 'flv_1', entry_id: 'fle_1', customer_id: 'CUS-1', entered_at: '2026-10-26T11:58:00Z', how: 'api', control: false, livemode: false };
  for (const type of [EventType.FlowEntered, EventType.FlowExited]) {
    const event = verify(type, entryObject);
    const entry: FlowEntry | null = event.asFlowEntry();
    assert.equal(entry?.entry_id, 'fle_1');
    assert.equal(event.asFlowConversion(), null);
    assert.equal(event.asFlowStepFailure(), null);
  }
  const converted = verify(EventType.FlowConverted, { object: 'flow_conversion', flow_id: FLOW, entry_id: 'fle_1', conversion_id: 'gev_1', measure: 'order_paid', amount_minor: 750000, currency: 'NGN', converted_at: '2026-10-27T10:00:00Z', customer_id: null, livemode: false });
  const conversion: FlowConversion | null = converted.asFlowConversion();
  assert.equal(conversion?.amount_minor, 750000);
  assert.equal(converted.asFlowEntry(), null);
  const typed = converted.typed();
  if (typed.type === EventType.FlowConverted) assert.equal(typed.data.object.measure, 'order_paid');
  else assert.fail('narrowing');
  const failed = verify(EventType.FlowStepFailed, { object: 'flow_step_result', flow_id: FLOW, version_id: 'flv_1', entry_id: 'fle_1', step_id: 'stp_hook_1', step_type: 'webhook', reason: 'endpoint_error', attempts: 3, customer_id: null, livemode: false });
  const failure: FlowStepFailure | null = failed.asFlowStepFailure();
  assert.equal(failure?.attempts, 3);
  assert.equal(failed.asFlowEntry(), null);
  assert.equal(verify('flow.paused', { object: 'flow', id: FLOW }).asFlowEntry(), null);
  assert.equal(verify('flow.entered', 'nope').asFlowEntry(), null);
  assert.deepEqual(
    [EventType.FlowConverted, EventType.FlowEntered, EventType.FlowExited, EventType.FlowStepFailed],
    ['flow.converted', 'flow.entered', 'flow.exited', 'flow.step_failed'],
  );
  const unsent = verify(EventType.SendRequestFailed, { object: 'send_request', id: 'srq_1', channel: 'sms', status: 'failed', code: 'no_contact' }).asSendRequestFailure();
  assert.equal(unsent?.code, 'no_contact');
  assert.equal(unsent?.customer_id, null);
  assert.equal(verify(EventType.SendRequestCreated, { object: 'send_request', id: 'srq_1' }).asSendRequestFailure(), null);
  assert.equal(Object.keys(EventType).length, 112);
});

test('webhooks: flow.action gives FlowAction, only for flow.action', () => {
  const secret = 'whsec_unit_flows';
  const verify = (type: string, object: unknown) => {
    const body = JSON.stringify({ id: 'evt_1', object: 'event', type, api_version: '2026-10-01', created_at: '2026-10-26T12:00:00Z', organization_id: 'org_1', livemode: false, data: { object } });
    const t = 1_793_016_000;
    return webhooks.verify(body, `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`, secret, { now: t });
  };
  const actionObject = { object: 'flow_action', event_name: 'send_coupon', flow_id: FLOW, step_id: 'stp_srv_1', entry_id: 'fle_1', details: { coupon: 'WELCOME10', nested: { a: [1, 2] } }, in_quiet_hours: false, test: true, customer_id: 'CUS-1', livemode: false, future_field: 'kept' };
  const event = verify(EventType.FlowAction, actionObject);
  const action: FlowAction | null = event.asFlowAction();
  assert.deepEqual(action, actionObject);
  assert.equal(action?.event_name, 'send_coupon');
  assert.deepEqual(action?.details, { coupon: 'WELCOME10', nested: { a: [1, 2] } });
  assert.equal(action?.test, true);
  assert.equal(event.asFlowStepFailure(), null);
  assert.equal(event.asFlowEntry(), null);
  const typed = event.typed();
  if (typed.type === EventType.FlowAction) assert.equal(typed.data.object.step_id, 'stp_srv_1');
  else assert.fail('narrowing');
  const failed = verify(EventType.FlowStepFailed, { object: 'flow_step_result', flow_id: FLOW, entry_id: 'fle_1', step_id: 'stp_srv_1', livemode: false });
  assert.equal(failed.asFlowAction(), null);
  assert.equal(verify(EventType.FlowAction, 'nope').asFlowAction(), null);
  const bare = verify(EventType.FlowAction, { object: 'flow_action', flow_id: FLOW, step_id: 'stp_srv_1', entry_id: 'fle_1', details: {}, in_quiet_hours: true, test: true, livemode: false }).asFlowAction();
  assert.equal(bare?.event_name, null);
  assert.equal(bare?.customer_id, null);
  assert.equal(EventType.FlowAction, 'flow.action');
});

test('website messages: q is sent, versions and checks are typed', async () => {
  const version = { object: 'website_message_version', id: 'iav_1', message_id: 'iam_1', version: 2, snapshot: { name: 'Bar', content: { blocks: [] } }, published_by: 'usr_1', approved_by: null, created_at: '2026-12-01T10:00:00Z', livemode: false };
  const checksBody = { object: 'website_message_checks', ready: false, approval_required: true, problems: [{ path: 'content.blocks[0].text', code: 'text_missing', message: 'Add the text.', severity: 'error' }], language_summary: { missing: [] }, livemode: false };
  const { calls, fetchLike } = capture([
    { status: 200, json: { object: 'list', data: [], has_more: false, next_cursor: null, live_messages: 0, live_message_limit: null } },
    { status: 200, json: { object: 'list', data: [], has_more: false, next_cursor: null, live_messages: 0, live_message_limit: null } },
    { status: 200, json: { object: 'list', data: [version] } },
    { status: 200, json: checksBody },
  ]);
  const c = client(fetchLike);
  await c.websiteMessages.list({ status: 'live', q: '50%_off' }).toArray();
  await c.websiteMessages.listPage({ q: 'Bar', limit: 5 });
  const versions: WebsiteMessageVersionList = await c.websiteMessages.versions('iam_1');
  assert.equal(versions.data[0]?.object, 'website_message_version');
  assert.equal(versions.data[0]?.version, 2);
  assert.equal(versions.data[0]?.approved_by, null);
  assert.deepEqual(versions.data[0]?.snapshot, { name: 'Bar', content: { blocks: [] } });
  const checks: WebsiteMessageChecks = await c.websiteMessages.checks('iam_1');
  assert.equal(checks.object, 'website_message_checks');
  assert.equal(checks.problems[0]?.path, 'content.blocks[0].text');
  assert.equal(checks.problems[0]?.severity, 'error');
  assert.equal('admin_can_override' in checks, false);
  const urls = calls.map((x) => new URL(x.url));
  assert.equal(urls[0]!.searchParams.get('q'), '50%_off');
  assert.equal(urls[0]!.search, '?status=live&q=50%25_off');
  assert.equal(urls[1]!.search, '?q=Bar&limit=5');
  assert.equal(urls[2]!.pathname, '/v1/website-messages/iam_1/versions');
  assert.equal(urls[3]!.pathname, '/v1/website-messages/iam_1/checks');
});
