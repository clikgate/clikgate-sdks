// Rich push from your own server (SPEC 42): conformance/vectors/rich-push-cases.json, the helper and the printed form.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { test } from 'node:test';
import { richPushData, type MessageValues, type PushMessage, type RichPush } from '../../../src/index.js';
import { Filler } from '../../../src/messages/fill.js';
import { filledContent, readRequest, toMessage } from '../../../src/messages/request.js';
import { valuesJson } from '../../../src/messages/rich.js';

interface RichCase {
  id: string;
  request: Record<string, unknown>;
  values: MessageValues;
  rich: Record<string, unknown> | null;
  helper: Record<string, unknown> | null;
}

const file = JSON.parse(readFileSync(join(process.cwd(), '..', 'conformance', 'vectors', 'rich-push-cases.json'), 'utf8')) as { cases: RichCase[] };

const wire = (r: RichPush | null): Record<string, unknown> | null =>
  r === null ? null : { design_id: r.designId, version: r.version, variant: r.variant, group: r.group, template: r.template, android_data: r.androidData, values: { ...r.values }, expires_at: r.expiresAt };
const helperWire = (message: PushMessage): Record<string, unknown> | null => {
  const got = richPushData(message);
  return got === null ? null : { data: got.data, data_only: got.dataOnly, apns: got.apns, collapse_id: got.collapseId, expires_at: got.expiresAt };
};

test('there are rich push cases', () => assert.ok(file.cases.length >= 30));

for (const item of file.cases) {
  test(`rich push: ${item.id}`, () => {
    const request = readRequest(item.request);
    assert.ok(request, 'the request can be read');
    const filler = new Filler(request.variables, item.values, request.style);
    const content = filledContent(request, filler);
    assert.deepEqual(filler.missing, []);
    const message = toMessage(request, null, content) as PushMessage;
    assert.deepEqual(wire(message.push.rich), item.rich);
    assert.deepEqual(JSON.parse(JSON.stringify(helperWire(message))), item.helper);
  });
}

test('cg_x is written by hand: only \\ and " are escaped', () => {
  assert.equal(valuesJson({ reward_amount: 'a"b\\c é <&/>\u2028', ends_at: 5 }), '{"ends_at":5,"reward_amount":"a\\"b\\\\c é <&/>\u2028"}');
});

test('a plain push has no rich data, and values are never printed', () => {
  const request = readRequest(file.cases.find((c) => c.id === 'countdown_with_values')?.request);
  assert.ok(request);
  const message = toMessage(request, null, filledContent(request, new Filler(request.variables, { due_at: 1798761600, amount_due: 'secret amount' }, request.style))) as PushMessage;
  assert.ok(message.push.rich);
  for (const shown of [inspect(message, { depth: 9 }), inspect(message.push), inspect(message.push.rich), String(message.push.rich)]) assert.ok(!shown.includes('secret'), shown);
  assert.equal(richPushData({ ...message, push: { ...message.push, rich: null } }), null);
  assert.equal(richPushData({ ...message, channel: 'sms' } as never), null);
});
