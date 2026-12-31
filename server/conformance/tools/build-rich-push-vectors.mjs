#!/usr/bin/env node
// Writes conformance/vectors/rich-push-cases.json (SPEC section 42.6), or checks it with --check.
// Each case is a push send request as Clikgate makes it, what the server's on_values returns, the `rich` the send function
// gets (`message.push.rich`, wire form) and what `rich_push_data(message)` returns. The FCM and APNs requests the
// connectors make from the same messages are in message-connector-cases.json (build-connector-cases.mjs).
// Every ID, value and name is made up.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'vectors', 'rich-push-cases.json');
const NOW = Date.parse('2026-10-26T12:00:00Z');
const EXPIRES = '2026-10-27T11:59:00Z';
const ID = 'srq_01JCK8Z9V7Q4M2N6P8R0S2T4SR';
const DESIGN = 'iam_01JCK8Z9V7Q4M2N6P8R0S2T4RP';
// The group Clikgate gives a push the business's server sends: fixed per flow action
const GROUP = 'pug_yYW9QB9aUaVwXaonkkk5kYTewl';
const LINK = 'https://go.shop.example/pay';

const server = (name, kind = 'text', fallback = null) => ({ name, source: 'server', kind, fallback });
const request = (rich, { variables = [], push = {} } = {}) => ({
  object: 'send_request', id: ID, protocol: 1, livemode: false, channel: 'push', customer_id: 'user_8841',
  flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', step_id: 'stp_push_1', purpose: null,
  created_at: '2026-10-26T11:59:00Z', expires_at: EXPIRES, variable_style: '{{ }}', variables,
  push: { app_id: 'app_01JCK8Z9V7Q4M2N6P8R0S2T4AP', title: 'Your bill is due', body: 'Pay before the end of the month', image_url: null, deep_link: LINK, ...push, ...(rich === undefined ? {} : { rich }) },
});
const rich = (over = {}) => ({
  design_id: DESIGN, version: 3, variant: null, group: GROUP, template: 'countdown', android_data: true,
  values: [], fixed_values: {}, expires_at: null, ...over,
});

// The reference of SPEC 42.1 to 42.3 (only as much of `fill` as these cases need: `{{name}}`, format `line`)
const NUMBERS = { ends_at: [0, 253_402_300_799], progress: [0, 100] };
const TEXTS = ['reward_amount', 'campaign_name', 'first_name_of_referrer', 'partner_display_name'];
const line = (text) => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
const put = (template, variables, values, clean) =>
  template.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]{0,39})\s*\}\}/g, (whole, name) => {
    const variable = variables.find((v) => v.name === name);
    if (!variable) return whole;
    const value = values[name];
    const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
    return clean(text === '' ? variable.fallback : text);
  });
const fill = (template, variables, values) => put(template, variables, values, line);
const fillText = (template, variables, values) => put(template, variables, values, (text) => text.replace(/\r\n?/g, '\n'));
const shaped = (name, value) => {
  if (name in NUMBERS) {
    const number = typeof value === 'number' ? value : /^[0-9]{1,15}$/.test(value) ? Number(value) : NaN;
    return Number.isInteger(number) && number >= NUMBERS[name][0] && number <= NUMBERS[name][1] ? number : undefined;
  }
  return TEXTS.includes(name) && typeof value === 'string' && value !== '' ? value : undefined;
};
const sortedJson = (values) => JSON.stringify(Object.fromEntries(Object.keys(values).sort().map((k) => [k, values[k]])));
const typed = (given, variables, values) => {
  const out = {};
  for (const [name, value] of Object.entries(given.fixed_values || {})) if (name in NUMBERS && shaped(name, value) !== undefined) out[name] = value;
  for (const item of given.values || []) {
    const value = shaped(item.name, fill(item.template, variables, values));
    if (value !== undefined) out[item.name] = value;
  }
  const merged = Buffer.byteLength(sortedJson(out), 'utf8') <= 512 ? out : {};
  return {
    design_id: given.design_id, version: given.version, variant: given.variant, group: given.group, template: given.template,
    android_data: given.android_data, values: Object.fromEntries(Object.keys(merged).sort().map((k) => [k, merged[k]])), expires_at: given.expires_at,
  };
};
const helper = (message) => {
  const { push } = message;
  const r = push.rich;
  const cg = { t: 'rp', d: message.id, m: r.design_id, v: r.version, ...(r.variant ? { a: r.variant } : {}), g: r.group, ...(push.deep_link ? { l: push.deep_link } : {}), ...(Object.keys(r.values).length ? { x: r.values } : {}), ...(r.expires_at ? { e: r.expires_at } : {}) };
  const data = Object.fromEntries(Object.entries(cg).map(([k, v]) => [`cg_${k}`, k === 'x' ? sortedJson(v) : String(v)]));
  data.cg_ft = push.title;
  data.cg_fb = push.body;
  return { data, data_only: r.android_data, apns: { aps: { 'mutable-content': 1, category: `cg_rp_${r.template}`, 'thread-id': r.group }, cg }, collapse_id: r.group, expires_at: r.expires_at };
};

const DUE = server('due_at');
const AMOUNT = server('amount_due');
const PLAIN = null;
const cases = [
  ['plain', 'A push without a design: rich is null, the helper returns null, everything is as before', request(undefined), {}, PLAIN],
  ['plain_rich_null', 'rich: null is the same as no rich', request(null), {}, PLAIN],
  ['big_image', 'A design with a big picture: no values, no expiry', request(rich({ template: 'big_image' })), {}],
  ['countdown_with_values', "A countdown: the end time and the amount come from the server's own values", request(rich({ values: [{ name: 'ends_at', kind: 'number', template: '{{due_at}}' }, { name: 'reward_amount', kind: 'text', template: '{{amount_due}}' }] }), { variables: [DUE, AMOUNT] }), { due_at: 1_798_761_600, amount_due: '₦5,000' }],
  ['countdown_value_as_text', 'A number value the server gives as digits in a text is the same number', request(rich({ values: [{ name: 'ends_at', kind: 'number', template: '{{due_at}}' }] }), { variables: [DUE] }), { due_at: ' 1798761600 ' }],
  ['progress_fixed', 'A fixed value of the step, the same for everyone', request(rich({ template: 'progress', fixed_values: { progress: 40 } })), {}],
  ['fixed_and_filled', "A value of the server's takes the place of the fixed one of the same name; the other fixed one stays", request(rich({ fixed_values: { ends_at: 1_798_000_000, progress: 10 }, values: [{ name: 'ends_at', kind: 'number', template: '{{due_at}}' }] }), { variables: [DUE] }), { due_at: 1_798_761_600 }],
  ['number_not_a_number', 'A number value that is no whole number is left out, and the fixed one stays', request(rich({ fixed_values: { ends_at: 1_798_000_000 }, values: [{ name: 'ends_at', kind: 'number', template: '{{due_at}}' }] }), { variables: [DUE] }), { due_at: 'soon' }],
  ['number_out_of_range', 'progress above 100 and a negative end time are left out', request(rich({ template: 'progress', values: [{ name: 'progress', kind: 'number', template: '{{paid}}' }, { name: 'ends_at', kind: 'number', template: '{{due_at}}' }] }), { variables: [server('paid'), DUE] }), { paid: 140, due_at: '-5' }],
  ['text_empty', 'A text value that is empty after filling (fallback "") is left out', request(rich({ values: [{ name: 'reward_amount', kind: 'text', template: '{{amount_due}}' }] }), { variables: [server('amount_due', 'text', '')] }), {}],
  ['text_escaped', 'Quotes, a backslash, other scripts and a line break in a text value: the line break is a space, the JSON escapes only " and \\', request(rich({ values: [{ name: 'campaign_name', kind: 'text', template: 'Ọjà "{{name}}" \\ {{amount_due}}' }] }), { variables: [server('name'), AMOUNT] }), { name: 'Ada\nB', amount_due: '€5 <b>&' }],
  ['unknown_value_name', 'A value of a name the design has no use for is left out', request(rich({ values: [{ name: 'balance', kind: 'text', template: '{{amount_due}}' }, { name: 'reward_amount', kind: 'text', template: '{{amount_due}}' }] }), { variables: [AMOUNT] }), { amount_due: '₦5,000' }],
  ['values_too_large', 'Values of more than 512 bytes of JSON: none is sent', request(rich({ values: TEXTS.map((name, i) => ({ name, kind: 'text', template: `{{v${i}}}` })) }), { variables: TEXTS.map((_, i) => server(`v${i}`)) }), Object.fromEntries(TEXTS.map((_, i) => [`v${i}`, 'x'.repeat(120)]))],
  ['values_at_512_bytes', 'Values of exactly 512 bytes of JSON are sent', request(rich({ values: [{ name: 'reward_amount', kind: 'text', template: '{{v}}' }] }), { variables: [server('v')] }), { v: 'é'.repeat(246) }],
  ['carousel', 'A carousel: the category routes the push to the content extension on iOS', request(rich({ template: 'carousel', version: 1 })), {}],
  ['buttons', "A design with buttons: the buttons come from the signed design, never from the push, so the push is the template's", request(rich({ template: 'big_image', version: 7 })), {}],
  ['ab_variant', 'The A/B version this person gets goes as cg_a', request(rich({ variant: 'b' })), {}],
  ['expires_before_the_request', "A design that ends before the request: cg_e, and the push's time to live ends then", request(rich({ expires_at: Date.parse('2026-10-26T18:00:00Z') / 1000 })), {}],
  ['expires_after_the_request', "An end after the request's: cg_e, and the push's time to live is the request's", request(rich({ expires_at: Date.parse('2026-12-31T00:00:00Z') / 1000 })), {}],
  ['android_data_off', 'Not every Android device of the person can draw it: data_only is false (FCM sends the plain alert to Android)', request(rich({ android_data: false })), {}],
  ['no_deep_link_and_an_image', 'Without a deep link there is no cg_l; the image of the plain push is not part of the rich one', request(rich(), { push: { deep_link: null, image_url: 'https://img.shop.example/a.png' } }), {}],
  ['title_with_a_value', 'The fallback texts are the filled title and body', request(rich(), { variables: [server('first_name', 'text', 'there')], push: { title: 'Hi {{first_name}}', body: 'Hi {{first_name}},\nyour bill is due' } }), { first_name: 'Ada' }],
  // Unreadable: rich is null and the plain push is sent, as an older SDK does
  ['unreadable.design_id', 'A design ID of another shape: the plain push', request(rich({ design_id: 'msg_1' })), {}, PLAIN],
  ['unreadable.version_zero', 'Version 0: the plain push', request(rich({ version: 0 })), {}, PLAIN],
  ['unreadable.version_text', 'A version that is a text: the plain push', request(rich({ version: '3' })), {}, PLAIN],
  ['unreadable.variant', 'A variant that is not a to e: the plain push', request(rich({ variant: 'control' })), {}, PLAIN],
  ['unreadable.group', 'A group of another shape: the plain push', request(rich({ group: 'grp_1' })), {}, PLAIN],
  ['unreadable.template', 'A template that is no name: the plain push', request(rich({ template: 'Count down' })), {}, PLAIN],
  ['unreadable.android_data', 'android_data that is not true or false: the plain push', request(rich({ android_data: 'yes' })), {}, PLAIN],
  ['unreadable.expires_at', 'An expiry that is no whole number: the plain push', request(rich({ expires_at: '2026-10-27' })), {}, PLAIN],
  ['unreadable.not_an_object', 'rich that is a list: the plain push', request([]), {}, PLAIN],
  ['ignored.value_item', 'A value item without a template, or of an unknown kind, is left out; the rest stays', request(rich({ values: [{ name: 'reward_amount', kind: 'text' }, { name: 'progress', kind: 'percent', template: '{{p}}' }, { name: 'campaign_name', kind: 'text', template: 'Bills' }] })), {}],
  ['ignored.fixed_value', 'A fixed value that is out of range or not a whole number is left out', request(rich({ fixed_values: { progress: 101, ends_at: 1.5, balance: 4 } })), {}],
];

const ITEM_KINDS = ['number', 'text'];
const out = cases.map(([id, description, req, values, expected]) => {
  const given = req.push.rich;
  let typedRich = null;
  if (expected !== PLAIN && given) {
    const usable = { ...given, values: (given.values || []).filter((v) => typeof v.template === 'string' && v.template !== '' && ITEM_KINDS.includes(v.kind)) };
    typedRich = typed(usable, req.variables, values);
  }
  const message = { id: req.id, push: { title: fill(req.push.title, req.variables, values), body: fillText(req.push.body, req.variables, values), deep_link: req.push.deep_link, rich: typedRich } };
  return { id, description, request: req, values, rich: typedRich, helper: typedRich ? helper(message) : null };
});
if (Buffer.byteLength(out.find((c) => c.id === 'values_at_512_bytes').helper.data.cg_x) !== 512) throw new Error('values_at_512_bytes is not 512 bytes');
if (out.find((c) => c.id === 'values_too_large').helper.data.cg_x !== undefined) throw new Error('values_too_large has values');
const ids = out.map((c) => c.id);
const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
if (twice.length > 0) throw new Error(`The same id twice: ${twice.join(', ')}`);
const text = `${JSON.stringify({ version: 1, now_ms: NOW, cases: out }, null, 1)}\n`;
if (process.argv.includes('--check')) {
  if (readFileSync(file, 'utf8') !== text) {
    console.error('rich-push-cases.json is not what build-rich-push-vectors.mjs writes: run it, and commit the file.');
    process.exit(1);
  }
  console.log(`Checked ${out.length} rich push cases.`);
} else {
  writeFileSync(file, text);
  console.log(`Wrote ${out.length} rich push cases.`);
}
