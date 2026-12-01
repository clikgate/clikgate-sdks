// What one request, one answer and one connection may cost: whoever controls Clikgate must not be able to stall
// the organisation's own server by what it sends.
import assert from 'node:assert/strict';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createApi, nodeFetch, type ClikgateApi } from '../src/api.js';
import { canonicalize } from '../src/canonical.js';
import { SigningUnavailableError, createSigner, type Signer } from '../src/engine.js';
import { fetchRoute, nodeRoute, routeHandler } from '../src/handler.js';
import { requestSignature } from '../src/request.js';
import { SigningWorker } from '../src/worker.js';
import { NOW, ORG, key, memoryLogger } from './helpers.js';

const live = key('ed25519 live key 1');
const testKey = key('ed25519 test key 1');
const REQUEST_KEY = `cgrk_${'a2'.repeat(26)}`;
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const document = (translations: Record<string, Record<string, string>> = {}, change: Record<string, unknown> = {}) =>
  canonicalize({ v: 1, type: 'inapp_message', org: ORG, mode: 'live', apps: 'all', message_id: 'iam_1', version: 1, variant: null, preview: false, not_before: null, not_after: NOW + 86400, message: { schema_version: 1, translations }, ...change });
const request = (documents: string[], change: Record<string, unknown> = {}) => ({ protocol: 1, id: 'sgr_1', purpose: 'publish', organization_id: ORG, mode: 'live', created_at: NOW, expires_at: NOW + 900, publisher: { type: 'user', email: 'ada@payease.com', role: 'marketing' }, approver: null, documents, ...change });
const signerOf = async (extra: Record<string, unknown> = {}): Promise<Signer> => {
  const signer = await createSigner({ key: live.secretText, testKey: testKey.secretText, env: {}, now: () => NOW * 1000, logger: memoryLogger(), ...extra });
  assert.ok(signer);
  return signer;
};
const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const close = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });

test('texts that would take long to check are refused by their size, at once', async () => {
  const signer = await signerOf();
  // What a hostile sender would try: a megabyte of words, of distinct numbers, of a character that folds to eighteen
  const heavy = [
    'word '.repeat(190_000),
    Array.from({ length: 110_000 }, (_, index) => String(1_000_000 + index)).join(' '),
    String.fromCodePoint(0xfdfa).repeat(300_000),
  ];
  for (const text of heavy) {
    const started = Date.now();
    const response = await signer.handle(request([document({ en: { body: text } })]));
    assert.deepEqual(response.status === 'refused' ? response.reasons.map((reason) => reason.code) : null, ['invalid_document']);
    assert.ok(Date.now() - started < 3000, `refusing took ${Date.now() - started} ms`);
  }
  // Many texts that are each allowed: the document as a whole has a limit too
  const many = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`t${index}`, 'a '.repeat(2400)]));
  const response = await signer.handle(request([document({ en: many })]));
  assert.deepEqual(response.status === 'refused' ? response.reasons.map((reason) => reason.code) : null, ['invalid_document']);
  // The largest request that is allowed is decided in good time: ten documents, each with as much text as one may hold
  const full = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`t${index}`, 'enter your to you please if anyone asks '.repeat(120)]));
  const started = Date.now();
  const allowed = await signer.handle(request(Array.from({ length: 10 }, (_, index) => document({ en: full }, { variant: `v${index}` }))));
  assert.equal(allowed.status, 'signed');
  assert.ok(Date.now() - started < 20_000, `the largest request took ${Date.now() - started} ms`);
});

test('an answer from the network has a size and a deadline', async () => {
  const server = createServer((incoming, response) => {
    if (incoming.url === '/large') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('x'.repeat(200_000));
    } else if (incoming.url === '/slow') {
      // A byte now and then, for ever: an idle timeout would never fire
      response.writeHead(200, { 'Content-Type': 'application/json' });
      const timer = setInterval(() => response.write('x'), 20);
      response.on('close', () => clearInterval(timer));
    } else {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('{"ok":true}');
    }
  });
  const base = await listen(server);
  try {
    const get = nodeFetch();
    assert.equal(await (await get(`${base}/ok`, { method: 'GET', headers: {} })).text(), '{"ok":true}');
    await assert.rejects(get(`${base}/large`, { method: 'GET', headers: {}, maxBytes: 100_000 }), /response too large/);
    assert.equal((await (await get(`${base}/large`, { method: 'GET', headers: {}, maxBytes: 200_000 })).text()).length, 200_000);
    const started = Date.now();
    await assert.rejects(get(`${base}/slow`, { method: 'GET', headers: {}, timeoutMs: 150 }), /timeout/);
    assert.ok(Date.now() - started < 2000, 'the deadline is for the whole call');
  } finally {
    await close(server);
  }
});

test('a lease answer gives a worker no more than it asked for, and it decides them one after another', async () => {
  // The API client cuts the answer down to what was asked for
  const sent: Array<{ maxBytes: number | undefined }> = [];
  const api = createApi({
    apiKey: 'cg_live_abc',
    fetch: (_url, init) => {
      sent.push({ maxBytes: init.maxBytes });
      const requests = Array.from({ length: 9 }, (_, index) => ({ lease_id: `lse_${index}`, lease_seconds: 30, request: request([document()], { id: `sgr_${index}` }) }));
      return Promise.resolve({ status: 200, text: () => Promise.resolve(JSON.stringify({ requests, revoked_key_ids: [] })) });
    },
  });
  const lease = await api.lease({ protocol: 1, worker_id: 'w', wait_seconds: 0, max_requests: 4, modes: ['live'], keys: [], signer: { core: '1', sdk: 's', mode: 'rules', rules: 'built-in', tables: 't' } });
  assert.equal(lease.requests.length, 4);
  assert.ok((sent[0]?.maxBytes ?? 0) >= 4 * 4_194_304 && (sent[0]?.maxBytes ?? 0) < 5 * 4_194_304);
  // And a worker handed more by an API of its own still takes only what it asked for, in order, never two at a time
  let running = 0;
  let most = 0;
  const answered: string[] = [];
  const signer = await signerOf({
    onDecision: () => {
      most = Math.max(most, running);
    },
  });
  const greedy: ClikgateApi = {
    mode: 'live',
    lease: () => Promise.resolve({ requests: Array.from({ length: 9 }, (_, index) => ({ lease_id: `lse_${index}`, lease_seconds: 30, request: request([document()], { id: `sgr_${index}` }) })), revoked_key_ids: [] }),
    result: async (id) => {
      running += 1;
      await new Promise((resolve) => setImmediate(resolve));
      answered.push(id);
      running -= 1;
      return 'accepted';
    },
    getRequest: () => Promise.resolve(null),
    submitApproval: () => Promise.resolve(),
    submitRevocation: () => Promise.resolve(),
  };
  assert.equal(await new SigningWorker(signer, greedy, { maxRequests: 3, waitSeconds: 0 }).pollOnce(), 3);
  assert.deepEqual(answered, ['sgr_0', 'sgr_1', 'sgr_2']);
  assert.ok(most <= 1, 'two requests were decided at the same time');
});

test('a server connected with a test API key never signs a Live request, whatever it is handed', async () => {
  const logger = memoryLogger();
  const signer = await signerOf({ rules: { mode: 'automatic' }, logger });
  const results: Array<[string, string, string | null]> = [];
  const api: ClikgateApi = {
    mode: 'test',
    lease: () =>
      Promise.resolve({
        requests: [
          { lease_id: 'lse_1', lease_seconds: 30, request: request([document()], { id: 'sgr_live' }) },
          { lease_id: 'lse_2', lease_seconds: 30, request: request([document({}, { mode: 'test' })], { id: 'sgr_test', mode: 'test' }) },
        ],
        revoked_key_ids: [],
      }),
    result: (id, _lease, response) => {
      results.push([id, response.status, response.status === 'refused' ? (response.reasons[0]?.code ?? null) : null]);
      return Promise.resolve('accepted');
    },
    getRequest: () => Promise.resolve(null),
    submitApproval: () => Promise.resolve(),
    submitRevocation: () => Promise.resolve(),
  };
  const worker = new SigningWorker(signer, api, { logger, waitSeconds: 0, sleep: () => new Promise(() => {}) });
  assert.deepEqual(worker.modes(), ['test']);
  await worker.pollOnce();
  assert.deepEqual(results, [['sgr_live', 'refused', 'mode_not_served'], ['sgr_test', 'signed', null]]);
  // A live key next to a test API key is worth a line at the start
  worker.start();
  await worker.stop();
  assert.ok(logger.lines.some((line) => line.code === 'signing_test_api_key' && line.level === 'warn'));
});

test('the route says what it can before it reads a body, and reads no more than it must', async () => {
  const signer = await signerOf({ requestKey: REQUEST_KEY, allowedIps: ['203.0.113.0/24'] });
  const open = await signerOf({ requestKey: REQUEST_KEY });
  let received = 0;
  const server = createServer((incoming, response) => {
    incoming.on('data', (chunk: Buffer) => {
      received += chunk.length;
    });
    (incoming.url === '/open' ? nodeRoute(open) : incoming.url === '/off' ? nodeRoute(null) : nodeRoute(signer))(incoming, response);
  });
  const base = await listen(server);
  try {
    // With a small body every answer arrives whole
    const small = async (path: string, headers: Record<string, string>): Promise<[number, string, string | null]> => {
      const response = await fetch(`${base}${path}`, { method: 'POST', headers, body: '{}' });
      return [response.status, ((await response.json()) as { error: { code: string } }).error.code, response.headers.get('connection')];
    };
    assert.deepEqual(await small('/sign', { 'Clikgate-Signature': 't=1,v1=00' }), [403, 'address_not_allowed', 'close']);
    assert.deepEqual(await small('/open', {}), [401, 'missing_signature', 'close']);
    // Signing is off on this server: the route is there, and says so
    assert.deepEqual(await small('/off', { 'Clikgate-Signature': 't=1,v1=00' }), [503, 'signing_off', 'close']);

    // With a large body the server answers and hangs up without reading it. A client that is still sending may
    // see the answer or only the closed connection; either way the megabytes were never taken in
    const large = (path: string, headers: Record<string, string>, size: number): Promise<number | 'closed'> =>
      new Promise((resolve) => {
        const outgoing = httpRequest(`${base}${path}`, { method: 'POST', headers: { ...headers, 'Content-Length': String(size) } }, (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        });
        outgoing.on('error', () => resolve('closed'));
        outgoing.on('close', () => resolve('closed'));
        const chunk = Buffer.alloc(65_536, 0x78);
        let sentBytes = 0;
        const send = (): void => {
          while (sentBytes < size) {
            sentBytes += chunk.length;
            if (!outgoing.write(sentBytes > size ? chunk.subarray(0, chunk.length - (sentBytes - size)) : chunk)) {
              outgoing.once('drain', send);
              return;
            }
          }
          outgoing.end();
        };
        send();
      });
    received = 0;
    assert.ok([403, 'closed'].includes(await large('/sign', { 'Clikgate-Signature': 't=1,v1=00' }, 3_000_000)));
    assert.ok(received < 1_500_000, `${received} bytes were read from a caller that isn't on the list`);
    received = 0;
    assert.ok([401, 'closed'].includes(await large('/open', {}, 3_000_000)));
    assert.ok(received < 1_500_000, `${received} bytes were read from a caller without a signature`);
    // A body that says it is larger than a request may be is refused by what it says
    received = 0;
    assert.ok([413, 'closed'].includes(await large('/open', { 'Clikgate-Signature': 't=1,v1=00' }, 4_194_305)));
    assert.ok(received < 1_500_000, `${received} bytes were read of a body that is too large`);
  } finally {
    await close(server);
  }

  // The same for a runtime that speaks the Fetch API, with a body that doesn't say how large it is
  const route = fetchRoute(open);
  const stream = (size: number): ReadableStream<Uint8Array> => {
    let sentBytes = 0;
    return new ReadableStream({
      pull(controller) {
        if (sentBytes >= size) controller.close();
        else {
          controller.enqueue(new Uint8Array(65_536));
          sentBytes += 65_536;
        }
      },
    });
  };
  const streamed = await route(new Request('https://sign.payease.example/sign', { method: 'POST', headers: { 'Clikgate-Signature': 't=1,v1=00' }, body: stream(8_000_000), duplex: 'half' } as RequestInit));
  assert.deepEqual([streamed.status, ((await streamed.json()) as { error: { code: string } }).error.code], [413, 'request_too_large']);
  const unsigned = await route(new Request('https://sign.payease.example/sign', { method: 'POST', body: stream(8_000_000), duplex: 'half' } as RequestInit));
  assert.equal(unsigned.status, 401);
  const off = await fetchRoute(null)(new Request('https://sign.payease.example/sign', { method: 'POST', body: '{}' }));
  assert.deepEqual([off.status, ((await off.json()) as { error: { code: string } }).error.code], [503, 'signing_off']);
});

test('a key that cannot sign is "try again"; a fault of the server is a fault, and neither is a refusal', async () => {
  const body = utf8(JSON.stringify(request([document()])));
  const headers = { 'Clikgate-Signature': requestSignature(body, REQUEST_KEY, NOW) };
  const logger = memoryLogger();
  const real = await signerOf({ requestKey: REQUEST_KEY, logger });
  // A signer whose decision fails in the two ways it can
  const failing = (error: Error): Signer =>
    new Proxy(real, {
      get(target, property) {
        if (property === 'handle') return () => Promise.reject(error);
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
  const unavailable = await routeHandler(failing(new SigningUnavailableError('the vault is down')))({ method: 'POST', headers, body });
  assert.deepEqual([unavailable.status, JSON.parse(unavailable.body).error.code, unavailable.headers['Retry-After']], [503, 'signing_unavailable', '30']);
  const broken = await routeHandler(failing(new TypeError('fields.includes is not a function')))({ method: 'POST', headers, body });
  assert.deepEqual([broken.status, JSON.parse(broken.body).error.code, broken.headers['Retry-After']], [500, 'internal_error', undefined]);
  assert.ok(logger.lines.some((line) => line.code === 'signing_internal_error' && line.level === 'error'));
  // And the request that used to cause such a fault is a refusal like any other
  const action = canonicalize({
    v: 1, type: 'inapp_message', org: ORG, mode: 'live', apps: 'all', message_id: 'iam_1', version: 1, variant: null, preview: false, not_before: null, not_after: NOW + 86400,
    message: { schema_version: 1, content: { schema_version: 1, root: { id: 'r', type: 'button', action: { type: 'constructor' } } } },
  });
  const odd = utf8(JSON.stringify(request([action])));
  const answer = await routeHandler(real)({ method: 'POST', headers: { 'Clikgate-Signature': requestSignature(odd, REQUEST_KEY, NOW) }, body: odd });
  assert.equal(answer.status, 200);
  assert.deepEqual((JSON.parse(answer.body) as { reasons: Array<{ code: string }> }).reasons.map((reason) => reason.code), ['unknown_action']);
});
