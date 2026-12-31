// conformance/vectors/message-connector-cases.json: what each connector asks its provider and what it makes of the answer.
// Nothing is sent: the HTTP client is a stand-in, the mail server runs on this machine, and every key is made here.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { inspect } from 'node:util';
import { ConfigurationError } from '../../../src/index.js';
import { makeBrevo, makeSendgrid, makeSes } from '../../../src/connectors/email.js';
import { NoAnswer, type Answer, type Ask } from '../../../src/connectors/http.js';
import { makeApns, makeFcm } from '../../../src/connectors/push.js';
import { makeAfricasTalking, makeInfobip, makeTermii, makeTwilio } from '../../../src/connectors/sms.js';
import { makeSmtp } from '../../../src/connectors/smtp.js';
import { noteOf } from '../../../src/messages/note.js';

type Json = Record<string, unknown>;
interface Exchange {
  request: { method: string; url: string; headers: Json; json?: unknown; form?: Json };
  answer?: { status: number; headers?: Record<string, string>; json?: unknown; text?: string };
  fail?: 'not_connected' | 'lost' | 'timeout';
}
interface Case {
  id: string;
  connector: string;
  options: Json;
  message: Json;
  exchanges: Exchange[];
  outcome: Json;
  log: string | null;
  invalid_tokens?: string[];
  send?: number;
}
interface SmtpCase {
  id: string;
  options: Json;
  message: Json;
  server: Json;
  session: Json & { mail?: (Json & { headers?: Json; absent?: string[] }) | null };
  outcome: Json;
  log: string | null;
}

const vectors = join(process.cwd(), '..', 'conformance');
const file = JSON.parse(readFileSync(join(vectors, 'vectors', 'message-connector-cases.json'), 'utf8')) as {
  now_ms: number;
  options: Array<{ connector: string; options: Json; error: string | null }>;
  cases: Case[];
  smtp: SmtpCase[];
};

const pem = { type: 'pkcs8', format: 'pem' } as const;
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export(pem) as string;
const p256 = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export(pem) as string;
const SECRETS = ['made-up', 'madeup', 'PRIVATE KEY', rsa.slice(40, 80), p256.slice(40, 80)];

const makers: Record<string, (options: never, seams: never) => (message: never) => Promise<unknown>> = { fcm: makeFcm, apns: makeApns, sendgrid: makeSendgrid, brevo: makeBrevo, ses: makeSes, smtp: makeSmtp, termii: makeTermii, infobip: makeInfobip, africas_talking: makeAfricasTalking, twilio: makeTwilio };

const camel = (name: string): string => name.replace(/_([a-z])/g, (_m, letter: string) => letter.toUpperCase());
const snake = (name: string): string => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

function prepared(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(prepared);
  if (typeof value !== 'object' || value === null) return value;
  const item = value as Json;
  if (item.$key !== undefined) return item.$key === 'rsa' ? rsa : p256;
  if (item.json_text !== undefined) return JSON.stringify(prepared(item.json_text));
  return Object.fromEntries(Object.entries(item).map(([name, inner]) => [name, prepared(inner)]));
}

/** A case's options as this SDK takes them: camelCase names, milliseconds. */
function optionsOf(given: Json): Json {
  const out: Json = {};
  for (const [name, value] of Object.entries(given)) {
    const ready = prepared(value);
    if (name === 'timeout' && typeof ready === 'number') out.timeout = ready * 1000;
    else if (name === 'credentials') out.credentials = Object.fromEntries(Object.entries(ready as Json).map(([key, inner]) => [camel(key), inner]));
    else out[camel(name)] = ready;
  }
  return out;
}

function messageOf(wire: Json): unknown {
  const channel = wire.channel as string;
  const content = Object.fromEntries(Object.entries(wire[channel] as Json).map(([name, value]) => [camel(name), value]));
  // message.push.rich (SPEC 42.1): its fields in camelCase, its values as they are
  if (content.rich) content.rich = Object.fromEntries(Object.entries(content.rich as Json).map(([name, value]) => [camel(name), value]));
  return { id: wire.id, customerId: wire.customer_id, livemode: wire.livemode, flowId: wire.flow_id, stepId: wire.step_id, purpose: wire.purpose, expiresAt: wire.expires_at, contact: wire.contact, channel, [channel]: content };
}

const part = (text: string): unknown => JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
function checkJwt(text: string, want: { prefix?: string; header: Json; claims: Json }, where: string): void {
  assert.ok(text.startsWith(want.prefix ?? ''), where);
  const [header, claims, signature] = text.slice((want.prefix ?? '').length).split('.') as [string, string, string];
  assert.deepEqual(part(header), want.header, where);
  assert.deepEqual(part(claims), want.claims, where);
  const key = createPublicKey(want.header.alg === 'RS256' ? rsa : p256);
  assert.ok(verify('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')), `${where}: the signature`);
}

function same(got: unknown, want: unknown, where: string): void {
  if (typeof want === 'object' && want !== null && !Array.isArray(want)) {
    const item = want as Json;
    if (typeof item.$regex === 'string') return assert.match(String(got), new RegExp(item.$regex), where);
    if (item.$jwt !== undefined) return checkJwt(String(got), item.$jwt as never, where);
    if (item.json_text !== undefined) return assert.deepEqual(JSON.parse(String(got)), item.json_text, where);
    assert.deepEqual(Object.keys(got as Json).sort(), Object.keys(item).sort(), where);
    for (const [name, inner] of Object.entries(item)) same((got as Json)[name], inner, `${where}.${name}`);
    return undefined;
  }
  if (Array.isArray(want)) {
    assert.equal((got as unknown[]).length, want.length, where);
    want.forEach((inner, i) => same((got as unknown[])[i], inner, `${where}[${i}]`));
    return undefined;
  }
  return assert.deepEqual(got, want, where);
}

/** The outcome as it goes over the wire, and that nobody's data is in what is logged. */
function checkOutcome(got: unknown, item: { id: string; outcome: Json; log: string | null }): void {
  const { retryAfterSeconds, ...rest } = got as Json;
  assert.deepEqual({ ...rest, ...(retryAfterSeconds === undefined ? {} : { retry_after_seconds: retryAfterSeconds }) }, item.outcome, item.id);
  assert.equal(noteOf(got), item.log, `${item.id}: the note`);
  if (item.log !== null) assert.ok(!inspect(got).includes(item.log) && !JSON.stringify(got).includes(item.log), `${item.id}: the note is out of sight`);
}

test('options: what is wrong is found when the connector is made, and no value is shown', () => {
  for (const { connector, options, error } of file.options) {
    const where = `${connector} ${JSON.stringify(options).slice(0, 200)}`;
    const make = (): unknown => makers[connector]?.(optionsOf(options) as never, { exchange: () => Promise.reject(new Error('no')), now: Date.now } as never);
    if (error === null) {
      const made = make();
      assert.equal(typeof made, 'function', where);
      for (const secret of SECRETS) assert.ok(!inspect(made, { showHidden: true, depth: 9 }).includes(secret), where);
      continue;
    }
    assert.throws(
      make,
      (thrown: unknown) => {
        assert.ok(thrown instanceof ConfigurationError, where);
        assert.equal(thrown.code, 'invalid_option', where);
        assert.equal(snake(thrown.param ?? ''), error, where);
        for (const secret of [...SECRETS, 'evil', 'mauve', 'Bcc']) assert.ok(!inspect(thrown).replace(/\n\s+at .*/g, '').includes(secret), `${where}: ${secret}`);
        return true;
      },
      where,
    );
  }
});

for (const name of Object.keys(makers).filter((item) => item !== 'smtp')) {
  test(`${name}: every case`, async () => {
    const cases = file.cases.filter((item) => item.connector === name);
    assert.ok(cases.length >= 20);
    for (const item of cases) {
      const left = [...item.exchanges];
      const exchange = async (ask: Ask): Promise<Answer> => {
        const next = left.shift();
        assert.ok(next, `${item.id}: a call too many to ${ask.url}`);
        const { request, answer, fail } = next;
        assert.equal(ask.method, request.method, item.id);
        assert.equal(ask.url, request.url, item.id);
        assert.ok(ask.timeoutMs > 0 && ask.timeoutMs <= 15_000);
        const headers = Object.fromEntries(Object.entries(ask.headers).map(([key, value]) => [key.toLowerCase(), value]));
        for (const [key, want] of Object.entries(request.headers)) same(headers[key], want, `${item.id}: ${key}`);
        if (request.json !== undefined) same(JSON.parse(ask.body), request.json, item.id);
        else same(Object.fromEntries(new URLSearchParams(ask.body)), request.form, item.id);
        if (fail !== undefined) throw new NoAnswer(fail);
        const said = answer as NonNullable<Exchange['answer']>;
        return { status: said.status, headers: Object.fromEntries(Object.entries(said.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value])), text: said.json !== undefined ? JSON.stringify(said.json) : said.text ?? '' };
      };
      const gone: string[] = [];
      const push = name === 'fcm' || name === 'apns';
      const onInvalidToken = (token: { token: string; customerId: string; appId: string | null }): never => {
        assert.deepEqual([token.customerId, token.appId], ['user_8841', 'app_1']);
        gone.push(token.token);
        throw new Error('the application failed');
      };
      const send = makers[name]?.({ ...optionsOf(item.options), ...(push ? { onInvalidToken } : {}) } as never, { exchange, now: () => file.now_ms } as never) as (message: unknown) => Promise<unknown>;
      let got: unknown;
      for (let i = 0; i < (item.send ?? 1); i += 1) got = await send(messageOf(item.message));
      assert.equal(left.length, 0, `${item.id}: calls that weren't made`);
      checkOutcome(got, item);
      assert.deepEqual(gone, item.invalid_tokens ?? [], item.id);
    }
  });
}

let server: ChildProcess | null = null;
after(() => server?.kill());

test('smtp: every case, against a stand-in mail server', async () => {
  const started = spawn(process.execPath, [join(vectors, 'mock-server', 'smtp.mjs')], { stdio: ['pipe', 'pipe', 'inherit'] });
  server = started;
  const { port, control } = await new Promise<{ port: number; control: string }>((resolve) => {
    started.stdout.on('data', (chunk: Buffer) => resolve(JSON.parse(chunk.toString().replace('CLIKGATE_SMTP_READY ', '')) as { port: number; control: string }));
  });
  assert.ok(file.smtp.length >= 25);
  for (const item of file.smtp) {
    await fetch(`${control}/script`, { method: 'POST', body: JSON.stringify(item.server) });
    const send = makeSmtp({ ...optionsOf(item.options), port } as never, { now: () => file.now_ms });
    checkOutcome(await send(messageOf(item.message) as never), item);
    const session = (await (await fetch(`${control}/session`)).json()) as Json & { mail: (Json & { headers: Json }) | null };
    const { mail, commands, ...rest } = item.session;
    for (const [name, want] of Object.entries(rest)) assert.deepEqual(session[name], want, `${item.id}: ${name}`);
    // QUIT may still be on its way
    if (commands !== undefined) assert.deepEqual((session.commands as string[]).filter((verb) => verb !== 'QUIT'), (commands as string[]).filter((verb) => verb !== 'QUIT'), item.id);
    if (mail === null) assert.equal(session.mail, null, item.id);
    if (mail === undefined || mail === null) continue;
    assert.ok(session.mail, item.id);
    const { headers, absent, ...parts } = mail;
    for (const [name, want] of Object.entries(parts)) assert.deepEqual(session.mail[name], want, `${item.id}: ${name}`);
    for (const [name, want] of Object.entries(headers ?? {})) assert.equal(session.mail.headers[name], want, `${item.id}: ${name}`);
    for (const name of absent ?? []) assert.equal(session.mail.headers[name], undefined, `${item.id}: ${name}`);
  }
});
