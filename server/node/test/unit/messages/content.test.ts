// The text rules on a message's content (conformance/vectors/message-content-cases.json) and filling, next to what the
// conformance suite covers.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { InvalidRequestError, MissingVariablesError, type FillVariable } from '../../../src/index.js';
import { refusedContent } from '../../../src/messages/content.js';
import { fill } from '../../../src/messages/fill.js';
import { contentParts, readRequest } from '../../../src/messages/request.js';
import { loadRules } from '../../../src/signing/core/rules-file.js';

interface ContentCase {
  id: string;
  settings: string;
  channel: string;
  variable_style: string;
  variables: unknown[];
  content: Record<string, unknown>;
  code: string | null;
}

const file = JSON.parse(readFileSync(join(process.cwd(), '..', 'conformance', 'vectors', 'message-content-cases.json'), 'utf8')) as { settings: Record<string, Record<string, unknown>>; cases: ContentCase[] };

const requestOf = (item: Pick<ContentCase, 'channel' | 'variable_style' | 'variables' | 'content'>) =>
  readRequest({ id: 'srq_1', protocol: 1, livemode: false, channel: item.channel, customer_id: 'user_1', expires_at: '2030-01-01T00:00:00Z', variable_style: item.variable_style, variables: item.variables, [item.channel]: item.content });

const check = (item: ContentCase): string | null => {
  const request = requestOf(item);
  assert.ok(request, `${item.id} can be read`);
  return refusedContent(loadRules(file.settings[item.settings] as never), contentParts(request), request.variables, request.style);
};

test('message-content-cases.json', () => {
  const wrong = file.cases.filter((item) => check(item) !== item.code).map((item) => `${item.id}: ${String(check(item))}, not ${String(item.code)}`);
  assert.deepEqual(wrong, []);
  assert.ok(file.cases.length >= 90);
});

test('the text rules take a long email in reasonable time', () => {
  const variables = [{ name: 'first_name', source: 'server', kind: 'text', fallback: 'there' }];
  const html = '<table><tr><td style="color:#333">Hi {{first_name}}, your order number 12 is on its way &amp; will be there soon.</td></tr></table>'.repeat(800);
  const started = Date.now();
  assert.equal(check({ id: 'long', settings: 'own', channel: 'email', variable_style: '{{ }}', variables, content: { subject: 'Hello', html }, code: null }), null);
  const took = Date.now() - started;
  assert.ok(took < 5000, `took ${took} ms for ${html.length} characters`);
  // Markup that is never closed is read once, not again from every place it starts at
  for (const piece of ['<', '<a ', '<!--', '<a href="', '&#', '{{', '<style>', '\u0001', '://']) {
    const from = Date.now();
    check({ id: 'never_closed', settings: 'built_in', channel: 'email', variable_style: '{{ }}', variables, content: { subject: 'Hello', html: piece.repeat(20_000) }, code: null });
    assert.ok(Date.now() - from < 5000, `${piece} took ${Date.now() - from} ms`);
  }
});

const text: FillVariable = { name: 'first_name' };

test('fill: a value is an entry of the map itself', () => {
  for (const name of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
    assert.equal(fill(`{{${name}}}`, {}, [{ name, fallback: 'there' }], '{{ }}', 'text'), 'there', name);
    assert.equal(fill(`{{${name}}}`, {}, [], '{{ }}', 'text'), `{{${name}}}`, name);
  }
  assert.equal(fill('{{first_name}}', new Map([['first_name', 'Ada']]), [text], '{{ }}', 'text'), 'Ada');
  assert.equal(fill('{{first_name}}', Object.assign(Object.create(null), { first_name: 'Ada' }), [text], '{{ }}', 'text'), 'Ada');
  assert.equal(fill('{{first_name}}', Object.create({ first_name: 'Ada' }), [{ ...text, fallback: 'there' }], '{{ }}', 'text'), 'there');
  assert.equal(fill('{{first_name}}', null, [{ ...text, fallback: '' }], '{{ }}', 'text'), '');
});

test('fill: whole numbers only', () => {
  const one = (value: unknown): string => fill('{{first_name}}', { first_name: value as never }, [{ ...text, fallback: '-' }], '{{ }}', 'text');
  assert.equal(one(12), '12');
  assert.equal(one(-3), '-3');
  assert.equal(one(12345678901234567890n), '12345678901234567890');
  for (const value of [1.5, Number.NaN, Infinity, 1e21, true, false, [], ['a'], {}, new String('a'), () => 'a', Symbol('a'), new Date()]) assert.equal(one(value), '-', String(typeof value));
});

test('fill: what cleaning removes must not hide a link', () => {
  for (const value of ['www\u202e.bad.example', 'https:\u2066//bad.example', 'www\u0000.bad.example', 'http:\u0085//bad.example', 'WWW\u007f.bad.example', 'www\u2028.bad.example']) {
    for (const format of ['html', 'text', 'line'] as const) assert.equal(fill('{{first_name}}', { first_name: value }, [{ ...text, fallback: '-' }], '{{ }}', format), '-', JSON.stringify(value));
  }
});

test('fill: a value that looks like a variable, or like a pattern, is text', () => {
  const variables: FillVariable[] = [{ name: 'a' }, { name: 'b' }];
  assert.equal(fill('{{a}}{{b}}', { a: '{{b}}', b: '$&$1$`\\1{{a}}' }, variables, '{{ }}', 'text'), '{{b}}$&$1$`\\1{{a}}');
  assert.equal(fill('{{a}}b}}', { a: '{{', b: 'x' }, variables, '{{ }}', 'text'), '{{b}}');
  assert.equal(fill('%a%b%', { a: '%', b: 'x' }, variables, '% %', 'text'), '%b%');
});

test('fill: the errors hold names only', () => {
  const content = 'Dear {{first_name}}, your balance is {{balance}} and {{first_name}}';
  try {
    fill(content, { first_name: 'https://secret.example', balance: 1.5 }, [text, { name: 'balance' }], '{{ }}', 'html');
    assert.fail('it must throw');
  } catch (error) {
    assert.ok(error instanceof MissingVariablesError);
    assert.deepEqual(error.names, ['first_name', 'balance']);
    assert.equal(error.code, 'missing_variable');
    assert.equal(error.httpStatus, null);
    for (const shown of [error.message, String(error.stack), JSON.stringify(error)]) assert.ok(!shown.includes('secret.example') && !shown.includes('Dear') && !shown.includes('1.5'));
  }
  const bad = (fn: () => unknown, param: string): void => {
    assert.throws(fn, (error: unknown) => error instanceof InvalidRequestError && error.code === 'invalid_argument' && error.param === param);
  };
  bad(() => fill('x', {}, [], '{{ }}', undefined as never), 'format');
  bad(() => fill('x', {}, [], '<>' as never, 'text'), 'style');
  bad(() => fill(5 as never, {}, [], '{{ }}', 'text'), 'content');
  bad(() => fill('x', {}, [{ name: 'a', kind: 'html' as never }], '{{ }}', 'text'), 'variables');
});

test('a request with half of a character cannot be read', () => {
  const item = { channel: 'sms', variable_style: '{{ }}', variables: [] };
  assert.ok(requestOf({ ...item, content: { text: 'Hi \u{1f600}' } }));
  assert.equal(requestOf({ ...item, content: { text: 'Hi \ud800' } }), null);
});

test('fill: looking for links that values make takes a long content in reasonable time', () => {
  const variables: FillVariable[] = Array.from({ length: 200 }, (_, i) => ({ name: `v${i}`, fallback: '-' }));
  const values = Object.fromEntries(variables.map((item, i) => [item.name, i % 2 === 0 ? 'bad' : '.com']));
  const timed = (what: string, content: string, format: 'html' | 'text', given: Record<string, string> = values): string => {
    const from = Date.now();
    const out = fill(content, given, variables, '{{ }}', format);
    assert.ok(Date.now() - from < 5000, `${what} took ${Date.now() - from} ms`);
    return out;
  };
  const every = variables.map((item) => `{{${item.name}}}`);
  assert.equal(timed('one piece', every.join('').repeat(40), 'html'), '-'.repeat(8000));
  assert.ok(!timed('many pieces', Array.from({ length: 20_000 }, (_, i) => `${every[i % 200] ?? ''}${every[(i * 7 + 1) % 200] ?? ''}/${i}`).join(' '), 'text').includes('bad.com'));
  timed('long values', every.join(''), 'text', Object.fromEntries(variables.map((item) => [item.name, 'a.b@'.repeat(250)])));
  timed('tags that are never closed', '<b {{v0}}'.repeat(20_000), 'html');
  timed('another script', every.join('\u3002'), 'text', Object.fromEntries(variables.map((item) => [item.name, '\u05d0\u3002'.repeat(500)])));
});

test('fill: long runs of spaces take no time', () => {
  const started = Date.now();
  fill('{{first_name}}', { first_name: `a${' '.repeat(2_000_000)}b` }, [{ ...text, fallback: '-' }], '{{ }}', 'text');
  fill(`{{${' '.repeat(2_000_000)}`, {}, [text], '{{ }}', 'text');
  fill('{{ '.repeat(500_000), {}, [text], '{{ }}', 'text');
  assert.ok(Date.now() - started < 3000);
});
