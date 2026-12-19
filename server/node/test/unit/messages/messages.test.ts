// `clikgate.messages` next to the conformance suite: the connection's pace and its places, closing, late answers, the
// route's forms, the text rules through the client, and that nothing personal shows anywhere.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import express from 'express';
import { Clikgate, ClikgateError, ConfigurationError, outcome, type ClikgateOptions, type EmailMessage, type FetchLike, type Logger, type SmsMessage } from '../../../src/index.js';
import { resetStartupLine } from '../../../src/signing/index.js';
import { key } from '../signing/helpers.js';

const API_KEY = 'cg_test_messagesunit00';
const SECRET = 'whsec_unit';
const PERSONAL = ['user_8841', 'ada@shop.example', 'Ada', 'lease_1', 'secret detail'];

interface Line {
  level: string;
  message: string;
  context: Record<string, unknown> | undefined;
}
function memoryLogger(): Logger & { lines: Line[] } {
  const lines: Line[] = [];
  const at = (level: string) => (message: string, context?: Record<string, unknown>) => {
    lines.push({ level, message, context });
  };
  return { lines, info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') };
}
const codes = (logger: { lines: Line[] }): unknown[] => logger.lines.map((line) => line.context?.code);

function sms(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    object: 'send_request',
    id,
    protocol: 1,
    livemode: false,
    channel: 'sms',
    customer_id: 'user_8841',
    flow_id: 'flw_1',
    step_id: 'stp_1',
    purpose: 'service',
    created_at: '2026-10-26T11:59:00Z',
    expires_at: '2099-01-01T00:00:00Z',
    variable_style: '{{ }}',
    variables: [{ name: 'first_name', source: 'server', kind: 'text', fallback: 'there' }],
    sms: { text: 'Hi {{first_name}}' },
    ...extra,
  };
}

type Answer = { status: number; json?: unknown; text?: string };
interface Seen {
  path: string;
  body: Record<string, unknown>;
}

/** A stand-in for Clikgate behind the client's own HTTP function. `lease` answers each long poll. */
function fakeApi(lease: (body: Record<string, unknown>, poll: number) => Answer | Promise<Answer>, other: (path: string, body: Record<string, unknown>) => Answer | undefined = () => undefined) {
  const seen: Seen[] = [];
  let polls = 0;
  const fetchLike: FetchLike = async (url, init) => {
    const path = new URL(url).pathname;
    const body = (init.body ? JSON.parse(new TextDecoder().decode(init.body)) : {}) as Record<string, unknown>;
    seen.push({ path, body });
    let answer: Answer | undefined = other(path, body);
    if (answer === undefined) {
      if (path.endsWith('/lease')) answer = await lease(body, polls++);
      else if (path.endsWith('/server')) answer = { status: 200, json: { object: 'send_server', variable_style: '{{ }}', variables: { accepted: 0, refused: [] } } };
      else answer = { status: 200, json: { id: 'srq', status: 'ok' } };
    }
    const bytes = new TextEncoder().encode(answer.text ?? JSON.stringify(answer.json ?? {}));
    return { status: answer.status, headers: new Headers({ 'content-type': 'application/json' }), arrayBuffer: () => Promise.resolve(bytes.buffer as ArrayBuffer) };
  };
  return { seen, fetchLike, of: (end: string) => seen.filter((item) => item.path.endsWith(end)), polls: () => polls };
}

const leased = (...ids: string[]): Answer => ({ status: 200, json: { requests: ids.map((id, i) => ({ lease_id: `lease_${i + 1}`, lease_seconds: 60, request: sms(id) })) } });
const never = (): Promise<Answer> => new Promise(() => undefined);
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error(`not in time: ${String(what)}`);
    await wait(5);
  }
}

/** The JSON of a webhook answer without its `attempt_id`, which every one has. */
function answered(text: string): Record<string, unknown> {
  const { attempt_id, ...rest } = JSON.parse(text) as Record<string, unknown>;
  if ('status' in rest) assert.match(attempt_id as string, /^[0-9a-f]{32}$/);
  else assert.equal(attempt_id, undefined);
  return rest;
}

function client(fetchLike: FetchLike, extra: ClikgateOptions = {}): Clikgate {
  return new Clikgate({ apiKey: API_KEY, httpClient: fetchLike, privateMode: false, shutdownHooks: false, logger: memoryLogger(), ...extra });
}

function signed(object: Record<string, unknown>, secret = SECRET, at = Math.floor(Date.now() / 1000)): { body: string; headers: Record<string, string> } {
  const body = JSON.stringify({ id: 'evt_1', object: 'event', type: 'send_request.created', livemode: false, data: { object } });
  return { body, headers: { 'content-type': 'application/json', 'clikgate-signature': `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}` } };
}

test('a slow provider holds up its own message only, and no more is asked for than there are free places', async () => {
  const api = fakeApi((_body, poll) => (poll === 0 ? leased('srq_a', 'srq_b') : poll === 1 ? leased('srq_c') : never()));
  const clikgate = client(api.fetchLike, { messages: { concurrency: 3 } });
  const release: Array<() => void> = [];
  clikgate.messages.onSend('sms', (message) => (message.id === 'srq_c' ? undefined : new Promise<void>((resolve) => release.push(resolve))));
  clikgate.messages.connect();
  clikgate.messages.connect();
  await until(() => api.of('/srq_c/result').length === 1);
  assert.equal(release.length, 2, 'the first two are still being sent');
  assert.deepEqual(api.of('/lease').slice(0, 2).map((item) => item.body.max_requests), [3, 1]);
  assert.equal(api.of('/srq_a/result').length, 0);
  release.forEach((done) => done());
  await until(() => api.of('/result').length === 3);
  assert.equal(api.of('/server').length, 1, 'connect() twice is one connection');
  assert.equal(await clikgate.close(1000), true);
});

test('with every place taken nothing is asked for, until one is free', async () => {
  const api = fakeApi((_body, poll) => (poll === 0 ? leased('srq_a') : never()));
  const clikgate = client(api.fetchLike, { messages: { concurrency: 1 } });
  let done = (): void => undefined;
  clikgate.messages.onSend('sms', () => new Promise<void>((resolve) => (done = resolve)));
  clikgate.messages.connect();
  await until(() => api.of('/start').length === 1);
  await wait(60);
  assert.equal(api.polls(), 1);
  done();
  await until(() => api.polls() === 2);
  await clikgate.close(100);
});

test('an empty answer that comes at once is not a busy loop; a failure backs off', async () => {
  const api = fakeApi(() => ({ status: 200, json: { requests: [] } }));
  const clikgate = client(api.fetchLike);
  clikgate.messages.onSend('sms', () => undefined);
  clikgate.messages.connect();
  await wait(300);
  assert.equal(api.polls(), 1);
  await clikgate.close(100);
});

test('answers that cannot be used are failed polls, and the third in a row is one warning', async () => {
  const bad: Answer[] = [{ status: 200, text: 'not json' }, { status: 200, text: `{"requests":[],"x":"${'x'.repeat(8_388_608)}"}` }, { status: 200, text: '{"requests":[{"lease_id":"lease_1","request":{"id":"\\ud800"}}]}' }];
  const api = fakeApi((_body, poll) => bad[poll] ?? never());
  const logger = memoryLogger();
  const clikgate = client(api.fetchLike, { logger });
  clikgate.messages.onSend('sms', () => undefined);
  clikgate.messages.connect();
  await until(() => api.polls() === 4, 8000);
  assert.deepEqual(codes(logger), ['messages_connection_failed']);
  assert.equal(api.of('/server').length, 1);
  await clikgate.close(100);
});

test('entries without a text lease_id are passed over, and no more are handled than were asked for', async () => {
  const request = (id: string) => sms(id);
  const api = fakeApi((_body, poll) => (poll === 0 ? { status: 200, json: { requests: [null, 5, { request: request('srq_x') }, { lease_id: 7, request: request('srq_y') }, { lease_id: 'l', request: request('srq_a') }, { lease_id: 'l', request: request('srq_b') }, { lease_id: 'l', request: request('srq_c') }] } } : never()));
  const clikgate = client(api.fetchLike, { messages: { concurrency: 2 } });
  const sent: string[] = [];
  clikgate.messages.onSend('sms', (message) => void sent.push(message.id));
  clikgate.messages.connect();
  await until(() => api.of('/result').length === 2);
  await wait(30);
  assert.deepEqual(sent, ['srq_a', 'srq_b']);
  await clikgate.close(100);
});

test('a refused key is said once; sending switched off is a line of its own', async () => {
  for (const [code, expected] of [['insufficient_scope', 'messages_connection_refused'], ['flows_sending_off', 'messages_sending_off']] as const) {
    const api = fakeApi(() => ({ status: 403, json: { error: { type: 'permission', code, message: 'No.' } } }));
    const logger = memoryLogger();
    const clikgate = client(api.fetchLike, { logger });
    clikgate.messages.onSend('sms', () => undefined);
    clikgate.messages.connect();
    await wait(100);
    assert.deepEqual(codes(logger), [expected]);
    assert.equal(api.polls(), 1, 'asked again after a minute only');
    await clikgate.close(100);
  }
});

test('close() stops asking and waits for the messages in hand, so that they are answered', async () => {
  const api = fakeApi((_body, poll) => (poll === 0 ? leased('srq_a') : never()));
  const clikgate = client(api.fetchLike);
  clikgate.messages.onSend('sms', () => wait(150));
  clikgate.messages.connect();
  await until(() => api.of('/start').length === 1);
  assert.equal(await clikgate.close(2000), true);
  assert.equal(api.of('/srq_a/result').length, 1);
  assert.throws(() => client(api.fetchLike).messages.connect(), (error: unknown) => error instanceof ConfigurationError && error.code === 'messages_no_sender');
});

test('close() gives up at its timeout, and an answer that comes after it is not used', async () => {
  let give = (_answer: Answer): void => undefined;
  const api = fakeApi((_body, poll) => (poll === 0 ? leased('srq_a') : new Promise<Answer>((resolve) => (give = resolve))));
  const clikgate = client(api.fetchLike);
  const sent: string[] = [];
  clikgate.messages.onSend('sms', (message) => {
    sent.push(message.id);
    return wait(500);
  });
  clikgate.messages.connect();
  await until(() => api.of('/start').length === 1 && api.polls() === 2);
  const from = Date.now();
  assert.equal(await clikgate.close(100), false);
  assert.ok(Date.now() - from < 400);
  give(leased('srq_late'));
  await wait(50);
  assert.deepEqual(sent, ['srq_a']);
  await wait(500);
});

test('a connected client does not keep a process alive', () => {
  const entry = join(process.cwd(), '.test-dist', 'src', 'index.js');
  const script = `
    import { createServer } from 'node:http';
    import { Clikgate } from ${JSON.stringify(`file://${entry}`)};
    const server = createServer((req, res) => { req.resume(); if (req.url.endsWith('/server')) res.end('{}'); else server.unref(); });
    server.listen(0, '127.0.0.1', () => {
      const clikgate = new Clikgate({ apiKey: '${API_KEY}', baseUrl: 'http://127.0.0.1:' + server.address().port });
      clikgate.messages.onSend('sms', () => undefined);
      clikgate.messages.connect();
      server.on('connection', (socket) => socket.unref());
    });`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { timeout: 10_000, encoding: 'utf8' });
  assert.equal(run.status, 0, `${String(run.signal)} ${run.stderr}`);
});

test('told to end, a process asks for no more and answers the message in hand', async () => {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? '';
    seen.push(path);
    request.resume();
    if (path.endsWith('/lease')) {
      if (seen.filter((item) => item.endsWith('/lease')).length === 1) response.end(JSON.stringify(leased('srq_a').json));
    } else response.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const entry = join(process.cwd(), '.test-dist', 'src', 'index.js');
  const script = `
    import { Clikgate } from ${JSON.stringify(`file://${entry}`)};
    const clikgate = new Clikgate({ apiKey: '${API_KEY}', baseUrl: 'http://127.0.0.1:${(server.address() as AddressInfo).port}' });
    clikgate.messages.onSend('sms', () => { process.stdout.write('sending'); return new Promise((resolve) => setTimeout(resolve, 400)); });
    clikgate.messages.connect();
    setInterval(() => undefined, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise<void>((resolve) => child.stdout.once('data', () => resolve()));
    const ended = new Promise<string | null>((resolve) => child.once('exit', (_code, signal) => resolve(signal)));
    child.kill('SIGTERM');
    assert.equal(await ended, 'SIGTERM');
    assert.ok(seen.includes('/v1/send-requests/srq_a/result'), seen.join(' '));
  } finally {
    child.kill('SIGKILL');
    server.closeAllConnections();
    server.close();
  }
});

test('the functions may throw or be slow: fixed words go out, and no message of theirs is logged', async () => {
  const api = fakeApi((_body, poll) => (poll === 0 ? leased('srq_a') : never()));
  const logger = memoryLogger();
  const clikgate = client(api.fetchLike, { logger, messages: { sendTimeout: 40 } });
  class MailerError extends Error {}
  clikgate.messages.onValues(() => {
    throw new MailerError('secret detail about user_8841');
  });
  clikgate.messages.onSend('sms', () => wait(120));
  await clikgate.messages.pollOnce();
  assert.deepEqual(api.of('/result')[0]?.body, { lease_id: 'lease_1', status: 'failed', code: 'internal', attempt_id: api.of('/start')[0]?.body.attempt_id });
  assert.deepEqual(codes(logger), ['messages_on', 'messages_values_failed', 'messages_send_failed']);
  const shown = JSON.stringify(logger.lines);
  assert.ok(shown.includes('MailerError') && shown.includes('40 ms') && shown.includes('srq_a'));
  for (const item of PERSONAL) assert.ok(!shown.includes(item), item);
  await wait(120);
});

test('an outcome is sent as a known word and code, and nothing else an object holds', async () => {
  const given = [outcome.accepted(), { status: 'failed', code: 'provider_rejected', message: 'secret detail' }, { status: 'retry', code: 'rate_limited', retryAfterSeconds: 3 }, { status: 'skipped', code: 'secret detail' }, { status: 'queued', id: 'secret detail' }, 'failed', outcome.retry('internal', Number.NaN)];
  const expected = [{ status: 'accepted' }, { status: 'failed', code: 'provider_rejected' }, { status: 'retry', code: 'rate_limited', retry_after_seconds: 30 }, { status: 'failed', code: 'internal' }, { status: 'accepted' }, { status: 'accepted' }, { status: 'retry', code: 'internal' }];
  const clikgate = client(fakeApi(never).fetchLike);
  for (const [i, value] of given.entries()) {
    clikgate.messages.onSend('sms', () => value);
    const answer = await clikgate.messages.handleEvent({ type: 'send_request.created', data: { object: { ...sms(`srq_${i}`), lease_id: 'lease_1' } } });
    assert.deepEqual(answered(answer.body), expected[i]);
  }
  await assert.rejects(clikgate.messages.result('srq_1', 'lease_1', { status: 'toString' } as never), (error: unknown) => error instanceof ClikgateError && error.code === 'invalid_code');
});

test('a retry may be sent again by the same process; anything else is sent once', async () => {
  const clikgate = client(fakeApi(never).fetchLike);
  let sends = 0;
  const event = { type: 'send_request.created', data: { object: { ...sms('srq_a'), lease_id: 'lease_1' } } };
  clikgate.messages.onSend('sms', () => {
    sends += 1;
    return sends === 1 ? outcome.retry('provider_unavailable') : undefined;
  });
  assert.equal((await clikgate.messages.handleEvent(event)).status, 200);
  const [first, second] = await Promise.all([clikgate.messages.handleEvent(event), clikgate.messages.handleEvent(event)]);
  assert.deepEqual([first?.status, second?.status], [200, 202], 'two at the same time are one message');
  assert.equal((await clikgate.messages.handleEvent(event)).status, 202);
  assert.equal(sends, 2);
});

test('one delivery to two processes at the same time is sent once, also when the start that won lost its answer', async () => {
  const attempts = new Map<string, string>();
  let calls = 0;
  const api = fakeApi(never, (path, body) => {
    if (!path.endsWith('/start')) return undefined;
    calls += 1;
    assert.match(body.attempt_id as string, /^[0-9a-f]{32}$/);
    const first = attempts.get(path) ?? (body.attempt_id as string);
    attempts.set(path, first);
    if (first !== body.attempt_id) return { status: 409, json: { error: { type: 'conflict', code: 'already_started', message: 'x' } } };
    return calls === 1 ? { status: 503 } : { status: 200, json: { id: 'srq_a', status: 'started' } };
  });
  let sends = 0;
  const processes = [1, 2].map(() => {
    const clikgate = client(api.fetchLike, { random: () => 0 });
    clikgate.messages.onSend('sms', () => void (sends += 1));
    return clikgate;
  });
  const event = { type: 'send_request.created', data: { object: { ...sms('srq_a'), lease_id: 'lease_1' } } };
  const answers = await Promise.all(processes.map((one) => one.messages.handleEvent(event)));
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 202]);
  assert.equal(sends, 1);
});

test('a message prints its ID and channel only', async () => {
  const clikgate = client(fakeApi(never).fetchLike);
  let shown = '';
  clikgate.messages.onValues(() => ({ first_name: 'Ada' }));
  clikgate.messages.onContact(() => 'ada@shop.example');
  clikgate.messages.onSend('sms', (message: SmsMessage) => {
    assert.equal(message.contact, 'ada@shop.example');
    assert.equal(message.sms.text, 'Hi Ada');
    shown = `${inspect(message)} ${inspect({ message })} ${String(message)}`;
  });
  await clikgate.messages.handleEvent({ type: 'send_request.created', data: { object: { ...sms('srq_a'), lease_id: 'lease_1' } } });
  assert.ok(shown.includes('srq_a'));
  for (const item of PERSONAL) assert.ok(!shown.includes(item), item);
  assert.ok(!inspect(clikgate.messages).includes('function'));
});

test('the content of a message prints without its texts, and is a plain object all the same', async () => {
  const clikgate = client(fakeApi(never).fetchLike);
  const printed: string[] = [];
  const keep = (content: object): void => void printed.push(inspect(content), inspect([content], { depth: 9, showHidden: true }), `${content as never}`);
  clikgate.messages.onValues(() => ({ first_name: 'Ada' }));
  clikgate.messages.onContact(() => 'ada@shop.example');
  clikgate.messages.onSend('sms', (message) => {
    keep(message.sms);
    assert.deepEqual({ ...message.sms }, { text: 'Hi Ada' });
    assert.equal(JSON.stringify(message.sms), '{"text":"Hi Ada"}');
  });
  clikgate.messages.onSend('push', (message) => keep(message.push));
  clikgate.messages.onSend('email', (message) => {
    keep(message.email);
    assert.equal(message.email.subject, 'Hi Ada');
  });
  const base = sms('srq_a');
  const text = 'Hi {{first_name}}';
  for (const part of [{}, { channel: 'push', push: { title: text, body: text } }, { channel: 'email', email: { subject: text, html: text, text, provider_template_id: 'd-1' } }]) {
    await clikgate.messages.handleEvent({ type: 'send_request.created', data: { object: { ...base, id: `srq_${printed.length}`, ...part, lease_id: 'lease_1' } } });
  }
  assert.equal(printed.length, 9);
  for (const item of printed) assert.ok(!item.includes('Ada') && !item.includes('Hi'), item);
  assert.deepEqual([printed[0], printed[2]], ['SmsContent {}', 'SmsContent {}']);
});

test('an answer later than 8 seconds is also sent through the API', async () => {
  let now = Date.now();
  const api = fakeApi(never);
  const clikgate = client(api.fetchLike, { clock: { now: () => now, sleep: () => Promise.resolve() } });
  clikgate.messages.onSend('sms', () => void (now += 8001));
  const answer = await clikgate.messages.handleEvent({ type: 'send_request.created', data: { object: { ...sms('srq_a'), lease_id: 'lease_1' } } });
  assert.equal(answer.status, 200);
  const attempt_id = api.of('/srq_a/start')[0]?.body.attempt_id;
  assert.deepEqual(api.of('/srq_a/result').map((item) => item.body), [{ lease_id: 'lease_1', status: 'accepted', attempt_id }]);
  assert.deepEqual(JSON.parse(answer.body), { status: 'accepted', attempt_id });
  clikgate.messages.onSend('sms', () => undefined);
  await clikgate.messages.handleEvent({ type: 'send_request.created', data: { object: { ...sms('srq_b'), lease_id: 'lease_1' } } });
  assert.equal(api.of('/srq_b/result').length, 0);
});

test('the route on Express, node:http and Fetch', async () => {
  const clikgate = client(fakeApi(never).fetchLike);
  clikgate.messages.onSend('sms', () => undefined);
  const handler = clikgate.messages.handler({ secret: SECRET });
  const app = express();
  app.post('/first', handler.express);
  app.post('/raw', express.raw({ type: 'application/json' }), handler.express);
  app.post('/text', express.text({ type: 'application/json' }), handler.express);
  app.post('/parsed', express.json(), handler.express);
  app.use('/any', handler.express);
  app.use('/node', (request: IncomingMessage, response: ServerResponse) => handler.node(request, response));
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    let n = 0;
    const post = async (path: string, change: (item: { body: string; headers: Record<string, string> }) => void = () => undefined) => {
      n += 1;
      const item = signed({ ...sms(`srq_route_${n}`), lease_id: 'lease_1' });
      change(item);
      const response = await fetch(`${base}${path}`, { method: 'POST', ...item });
      const text = await response.text();
      return { status: response.status, body: text === '' ? null : (answered(text) as { status?: string; error?: { code: string } }), cache: response.headers.get('cache-control') };
    };
    for (const path of ['/first', '/raw', '/text', '/node']) assert.deepEqual(await post(path), { status: 200, body: { status: 'accepted' }, cache: 'no-store' }, path);
    const parsed = await post('/parsed');
    assert.deepEqual([parsed.status, parsed.body?.error?.code], [400, 'raw_body_required']);
    for (const path of ['/any', '/node']) {
      const get = await fetch(`${base}${path}`);
      assert.deepEqual([get.status, get.headers.get('allow')], [405, 'POST'], path);
      const large = await post(path, (item) => {
        item.body = 'x'.repeat(4_194_305);
      }).catch(() => ({ status: 413 }));
      assert.equal(large.status, 413, path);
      const changed = await post(path, (item) => {
        item.body = item.body.replace('user_8841', 'user_0001');
      });
      assert.deepEqual([changed.status, changed.body?.error?.code], [401, 'no_matching_signature'], path);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
  const item = signed({ ...sms('srq_fetch'), lease_id: 'lease_1' });
  const used = new Request('http://localhost/', { method: 'POST', ...item });
  await used.text();
  assert.equal((await handler(used)).status, 400);
  assert.equal((await handler(new Request('http://localhost/', { method: 'POST', ...item }))).status, 200);
});

test('the secret is read from the environment when none is given, and a route without one says so', async () => {
  const clikgate = client(fakeApi(never).fetchLike);
  clikgate.messages.onSend('sms', () => undefined);
  const handler = clikgate.messages.handler();
  const post = async (id: string) => (await handler(new Request('http://localhost/', { method: 'POST', ...signed({ ...sms(id), lease_id: 'lease_1' }) }))).status;
  delete process.env.CLIKGATE_WEBHOOK_SECRET;
  assert.equal(await post('srq_a'), 503);
  process.env.CLIKGATE_WEBHOOK_SECRET = SECRET;
  try {
    assert.equal(await post('srq_a'), 200);
  } finally {
    delete process.env.CLIKGATE_WEBHOOK_SECRET;
  }
  for (const secret of ['', [], ['']]) assert.equal((await clikgate.messages.handler({ secret })(new Request('http://localhost/', { method: 'POST', ...signed(sms('srq_b'), '') }))).status, 503);
});

test('with message signing on, its text rules look at the content first', async () => {
  resetStartupLine();
  const testKey = key('ed25519 test key 1').secretText;
  const signing = (rules: Record<string, unknown>) => ({ key: undefined, testKey, env: {}, rules: { version: 1, ...rules } as never });
  const run = async (rules: Record<string, unknown>, text: string): Promise<{ answer: unknown; asked: boolean }> => {
    const clikgate = client(fakeApi(never).fetchLike, { signing: signing(rules) });
    await clikgate.signing.ready();
    let asked = false;
    clikgate.messages.onValues(() => {
      asked = true;
      return {};
    });
    clikgate.messages.onSend('sms', () => undefined);
    const reply = await clikgate.messages.handleEvent({ type: 'send_request.created', data: { object: { ...sms('srq_a', { sms: { text } }), lease_id: 'lease_1' } } });
    await clikgate.close(100);
    return { answer: answered(reply.body), asked };
  };
  const web = { web: { domains: ['shop.example.com'] } };
  assert.deepEqual(await run(web, 'Hi {{first_name}}, see https://shop.example.com/a'), { answer: { status: 'accepted' }, asked: true });
  assert.deepEqual(await run(web, 'Hi {{first_name}}, see https://bad.com/a'), { answer: { status: 'failed', code: 'link_not_allowed' }, asked: false });
  assert.deepEqual(await run(web, 'Hi {{first_name}}, reply with your PIN'), { answer: { status: 'failed', code: 'content_refused' }, asked: false });
  assert.deepEqual(await run({ mode: 'automatic' }, 'Hi {{first_name}}, reply with your PIN'), { answer: { status: 'accepted' }, asked: true });
});

interface LinkRulesCase {
  id: string;
  settings: Record<string, unknown> | null;
  link_rules: { domains: string[]; link_domains: string[] } | null;
}

test('message-link-rules-cases.json: what a server declares about its links', async () => {
  resetStartupLine();
  const file = JSON.parse(readFileSync(join(process.cwd(), '..', 'conformance', 'vectors', 'message-link-rules-cases.json'), 'utf8')) as { cases: LinkRulesCase[] };
  assert.ok(file.cases.length >= 8);
  for (const item of file.cases) {
    const api = fakeApi(never);
    const approve = item.settings?.mode === 'approval' ? { approve: () => 'pending' as const } : {};
    const signing = item.settings === null ? { env: {} } : { testKey: key('ed25519 test key 1').secretText, env: {}, rules: item.settings as never, ...approve };
    const clikgate = client(api.fetchLike, { signing });
    await clikgate.messages.declare();
    const body = api.of('/server')[0]?.body ?? {};
    assert.equal('link_rules' in body, item.link_rules !== null, item.id);
    assert.deepEqual(body.link_rules ?? null, item.link_rules, item.id);
    clikgate.messages.onSend('sms', () => undefined);
    clikgate.messages.connect();
    await until(() => api.of('/server').length === 2);
    assert.deepEqual(api.of('/server')[1]?.body.link_rules ?? null, item.link_rules, `${item.id}, on the connection`);
    await clikgate.close(100);
  }
});

test('when the signing settings cannot be read, nothing is declared, and the connection tries again', async () => {
  resetStartupLine();
  const api = fakeApi(never);
  const clikgate = client(api.fetchLike, { signing: { testKey: 'gcp-kms://projects/p/locations/europe-west1/keyRings/clikgate/cryptoKeys/live', env: {}, vault: () => Promise.reject(new Error('secret detail')) } });
  clikgate.messages.onSend('sms', () => undefined);
  await assert.rejects(clikgate.messages.declare(), (error: unknown) => error instanceof ConfigurationError && error.code === 'signing_vault_unavailable');
  clikgate.messages.connect();
  await wait(50);
  assert.equal(api.of('/server').length, 0);
  assert.equal(api.of('/v1/send-requests/lease').length, 0);
  await clikgate.close(100);
});

test('messages and message signing run side by side, each over its own long poll', async () => {
  resetStartupLine();
  const api = fakeApi(never);
  const clikgate = client(api.fetchLike, { signing: { testKey: key('ed25519 test key 1').secretText, env: {} } });
  clikgate.messages.onSend('sms', () => undefined);
  clikgate.messages.connect();
  await until(() => api.of('/v1/signing/requests/lease').length === 1 && api.of('/v1/send-requests/lease').length === 1);
  await clikgate.close(100);
});

test('options that make no sense are refused when the client is made', () => {
  const refused = (messages: unknown): void => {
    assert.throws(() => client(fakeApi(never).fetchLike, { messages: messages as never }), (error: unknown) => error instanceof ConfigurationError && error.code === 'invalid_option' && error.param === 'messages');
  };
  for (const value of [{ variableStyle: '<>' }, { valuesTimeout: 0 }, { valuesTimeout: 30_001 }, { sendTimeout: -1 }, { sendTimeout: 600_001 }, { concurrency: 0 }, { concurrency: 21 }, { concurrency: 1.5 }, { style: '{{ }}' }, [], 'x']) refused(value);
  const clikgate = client(fakeApi(never).fetchLike);
  for (const run of [() => clikgate.messages.onSend('whatsapp' as never, () => undefined), () => clikgate.messages.onSend('email', 5 as never), () => clikgate.messages.onValues(null as never)]) assert.throws(run, ClikgateError);
});

test('the send function of each channel is typed', async () => {
  const clikgate = client(fakeApi(never).fetchLike);
  const seen: EmailMessage[] = [];
  clikgate.messages.onSend('email', (message) => {
    seen.push(message);
    return outcome.accepted();
  });
  const object = { ...sms('srq_a', { channel: 'email', email: { subject: 'Hi {{first_name}}', html: '<p title="{{first_name}}">{{first_name}}</p>', text: null } }), lease_id: 'lease_1' };
  await clikgate.messages.handleEvent({ type: 'send_request.created', data: { object } });
  assert.equal(seen[0]?.email.subject, 'Hi there');
  assert.equal(seen[0]?.email.fromName, null);
  assert.deepEqual(seen[0]?.email.headers, {});
});
