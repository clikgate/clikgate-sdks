// The connectors' own HTTP and HTTP/2 calls, against servers on this machine: above all, when it is certain that nothing
// was sent and when it isn't. Then a connector's note in the log of a whole client.
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { createServer as createHttp2, type ServerHttp2Session } from 'node:http2';
import { createServer as createTcp, type AddressInfo, type Server as TcpServer, type Socket } from 'node:net';
import { test } from 'node:test';
import { makeTwilio } from '../../../src/connectors/sms.js';
import { exchange, NoAnswer, type Ask, type Exchange } from '../../../src/connectors/http.js';
import { http2Exchange } from '../../../src/connectors/http2.js';
import { Clikgate } from '../../../src/index.js';

const listen = async (server: Server | TcpServer): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const ask = (url: string, timeoutMs = 2000): Ask => ({ method: 'POST', url: `${url}/x?y=1`, headers: { 'content-type': 'application/json' }, body: '{"a":"é"}', timeoutMs });
const failsAs = async (run: Promise<unknown>, kind: string): Promise<void> => {
  await assert.rejects(run, (error: unknown) => error instanceof NoAnswer && error.kind === kind && error.cause === undefined);
};
async function closedPort(): Promise<string> {
  const server = createTcp();
  const url = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return url;
}

test('http: each call has a connection of its own, and the answer is read whole', async () => {
  const sockets = new Set<Socket>();
  const bodies: string[] = [];
  const server = createServer((request, response) => {
    sockets.add(request.socket);
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      bodies.push(Buffer.concat(chunks).toString('utf8'));
      response.writeHead(302, { 'Retry-After': '7', Location: 'http://127.0.0.1:1/' }).end('ok é');
    });
  });
  const url = await listen(server);
  for (let i = 0; i < 2; i += 1) {
    const answer = await exchange(ask(url));
    assert.deepEqual([answer.status, answer.headers['retry-after'], answer.text], [302, '7', 'ok é']);
  }
  assert.equal(sockets.size, 2);
  assert.deepEqual(bodies, ['{"a":"é"}', '{"a":"é"}']);
  server.close();
});

test('http: not connected, lost and timeout are told apart', async () => {
  await failsAs(exchange(ask(await closedPort())), 'not_connected');
  await failsAs(exchange(ask('http://no-such-host.invalid')), 'not_connected');
  const open = new Set<Socket>();
  let destroy = true;
  const server = createTcp((socket) => {
    open.add(socket);
    socket.on('error', () => undefined);
    socket.on('data', () => destroy && socket.destroy());
  });
  const url = await listen(server);
  await failsAs(exchange(ask(url)), 'lost');
  // TLS that never comes about: nothing was written
  await failsAs(exchange(ask(url.replace('http:', 'https:'))), 'not_connected');
  destroy = false;
  await failsAs(exchange(ask(url, 100)), 'timeout');
  await failsAs(exchange(ask(url.replace('http:', 'https:'), 100)), 'not_connected');
  for (const socket of open) socket.destroy();
  server.close();
});

test('http: an answer without an end is not read for ever', async () => {
  const server = createServer((_request, response) => {
    response.on('error', () => undefined);
    const more = (): void => {
      if (!response.destroyed) response.write('x'.repeat(65_536), () => setImmediate(more));
    };
    more();
  });
  const url = await listen(server);
  await failsAs(exchange(ask(url, 10_000)), 'lost');
  server.closeAllConnections();
  server.close();
});

test('http/2: one connection is kept, and a new one is made after five minutes or once it is closed', async () => {
  const sessions: ServerHttp2Session[] = [];
  const server = createHttp2();
  server.on('session', (session) => sessions.push(session));
  server.on('stream', (stream) => {
    stream.resume();
    stream.respond({ ':status': 410 });
    stream.end('{"reason":"Unregistered"}');
  });
  const url = await listen(server as never);
  let now = 0;
  const call: Exchange = http2Exchange(() => now);
  const answers = await Promise.all([call(ask(url)), call(ask(url))]);
  assert.deepEqual(answers.map((item) => [item.status, item.text]), [[410, '{"reason":"Unregistered"}'], [410, '{"reason":"Unregistered"}']]);
  await call(ask(url));
  assert.equal(sessions.length, 1);
  now = 300_000;
  await call(ask(url));
  assert.equal(sessions.length, 2);
  await new Promise<void>((resolve) => {
    sessions[1]?.close(() => resolve());
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  await call(ask(url));
  assert.equal(sessions.length, 3);
  for (const session of sessions) session.destroy();
  server.close();
});

test('http/2: not connected, refused, lost and timeout are told apart', async () => {
  await failsAs(http2Exchange()(ask(await closedPort())), 'not_connected');
  let how: 'refuse' | 'drop' | 'hang' = 'refuse';
  const server = createHttp2();
  server.on('sessionError', () => undefined);
  server.on('stream', (stream) => {
    stream.on('error', () => undefined);
    if (how === 'refuse') stream.close(7);
    else if (how === 'drop') stream.session?.socket.destroy();
  });
  const url = await listen(server as never);
  const call = http2Exchange();
  await failsAs(call(ask(url)), 'not_connected');
  how = 'drop';
  await failsAs(call(ask(url)), 'lost');
  how = 'hang';
  await failsAs(call(ask(url, 100)), 'timeout');
  server.close();
});

test("a connector's answer is one line of the log: its status and code, nobody's data", async () => {
  const lines: Array<{ message: string; code: unknown }> = [];
  const log = (message: string, context?: Record<string, unknown>): void => {
    lines.push({ message, code: context?.code });
  };
  const json = (value: unknown) => ({ status: 200, headers: new Headers(), arrayBuffer: () => Promise.resolve(new TextEncoder().encode(JSON.stringify(value)).buffer as ArrayBuffer) });
  const clikgate = new Clikgate({ apiKey: 'cg_test_connectorsunit', privateMode: false, shutdownHooks: false, logger: { warn: log, error: log }, httpClient: () => Promise.resolve(json({ id: 'srq_1', status: 'started' })) });
  const answer = { status: 400, headers: {}, text: JSON.stringify({ code: 21610, message: 'blocked +2348030000000' }) };
  clikgate.messages.onContact(() => '+2348030000000');
  clikgate.messages.onSend('sms', makeTwilio({ accountSid: 'AC1', authToken: 'made-up', sender: 'Shop' }, { exchange: () => Promise.resolve(answer), now: Date.now }));
  const request = { id: 'srq_1', protocol: 1, livemode: false, channel: 'sms', customer_id: 'user_8841', expires_at: '2099-01-01T00:00:00Z', variable_style: '{{ }}', variables: [], sms: { text: 'Hi Ada' }, lease_id: 'lease_1' };
  const reply = await clikgate.messages.handleEvent({ type: 'send_request.created', data: { object: request } });
  const { attempt_id, ...said } = JSON.parse(reply.body) as Record<string, unknown>;
  assert.match(attempt_id as string, /^[0-9a-f]{32}$/);
  assert.deepEqual(said, { status: 'skipped', code: 'opted_out' });
  assert.deepEqual(lines.map((line) => line.code), ['messages_provider_answer']);
  assert.ok(lines[0]?.message.includes('twilio: 400 21610'));
  for (const personal of ['234803', 'user_8841', 'Ada', 'blocked', 'made-up']) assert.ok(!lines[0]?.message.includes(personal), personal);
  await clikgate.close(100);
});
