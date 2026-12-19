// Message signing through the client: the seven options (the environment, keys in code, key vault references, the
// rules, the signing route, revocation, the start-up line), the outgoing connection against a stand-in Clikgate
// over real HTTP, and that no key ever shows.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import express from 'express';
import { Clikgate, ConfigurationError, NetworkError, type ClikgateOptions, type Logger, type SigningOptions } from '../../../src/index.js';
import { fetchTransport, nodeTransport } from '../../../src/transport.js';
import { AUTOMATIC_WARNING } from '../../../src/signing/core/engine.js';
import { resetStartupLine } from '../../../src/signing/index.js';
import { requestSignature } from '../../../src/signing/core/request.js';
import { verifyDocument } from '../../../src/signing/core/signature.js';
import { FakeClikgate, ORG, messageDocument, signingRequest } from './fake-clikgate.js';
import { key } from './helpers.js';

const live = key('ed25519 live key 1');
const backup = key('ed25519 backup key 1');
const testKey = key('ed25519 test key 1');
const p256 = key('p256 live key 1');
const REQUEST_KEY = 'cgrk_abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrst';
const API_KEY = 'cg_live_signingunit0000';
const ENV = { CLIKGATE_SIGNING_KEY: live.secretText, CLIKGATE_SIGNING_BACKUP_KEY: backup.secretText, CLIKGATE_SIGNING_TEST_KEY: testKey.secretText };
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

interface Line {
  level: string;
  message: string;
  code: unknown;
}
function memoryLogger(): Logger & { lines: Line[] } {
  const lines: Line[] = [];
  const at = (level: string) => (message: string, context?: Record<string, unknown>) => {
    lines.push({ level, message, code: context?.code });
  };
  return { lines, info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') };
}

function client(signing: SigningOptions | undefined, extra: ClikgateOptions = {}): Clikgate {
  // The start-up line is logged once per process; each test here stands for a process of its own
  resetStartupLine();
  return new Clikgate({ apiKey: API_KEY, baseUrl: 'http://127.0.0.1:9', privateMode: false, shutdownHooks: false, logger: memoryLogger(), ...extra, ...(signing === undefined ? {} : { signing }) });
}

const errorCode = (run: () => unknown): string => {
  try {
    run();
    return 'no error';
  } catch (error) {
    if (error instanceof ConfigurationError) return error.code;
    return `threw ${String(error)}`;
  }
};

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('off without keys: no connection, no route, no log line', async () => {
  const fake = await new FakeClikgate([]).start();
  const logger = memoryLogger();
  const clikgate = client({ env: {} }, { baseUrl: fake.baseUrl, logger });
  assert.equal(clikgate.signing.enabled, false);
  assert.equal(await clikgate.signing.ready(), null);
  assert.equal(clikgate.signing.status(), null);
  await wait(150);
  assert.equal(fake.polls.length, 0);
  assert.deepEqual(logger.lines, []);
  const answer = await clikgate.signing.handler()(new Request('https://example.com/clikgate/sign', { method: 'POST', body: '{}' }));
  assert.equal(answer.status, 503);
  await assert.rejects(() => clikgate.signing.revoke('live'), (error: unknown) => error instanceof ConfigurationError && error.code === 'signing_no_keys');
  await clikgate.close();
  await fake.stop();
});

test('on from the environment: the start-up line, then the outgoing connection with the API key', async () => {
  const fake = await new FakeClikgate([live.publicKey, backup.publicKey, testKey.publicKey]).start();
  const logger = memoryLogger();
  const clikgate = client({ env: ENV }, { baseUrl: fake.baseUrl, logger });
  assert.equal(clikgate.signing.enabled, true);
  const status = await clikgate.signing.ready();
  assert.equal(status?.keys_from, 'the environment');
  assert.deepEqual(
    status?.keys.map((item) => [item.key_id, item.role, item.source]),
    [
      [live.publicKey.keyId, 'live', 'secret key'],
      [backup.publicKey.keyId, 'backup', 'secret key'],
      [testKey.publicKey.keyId, 'test', 'secret key'],
    ],
  );
  const started = logger.lines.filter((line) => line.code === 'signing_on');
  assert.deepEqual(started, [
    {
      level: 'info',
      code: 'signing_on',
      message: `Clikgate signing is on: live key ${live.publicKey.keyId} (secret key), backup key ${backup.publicKey.keyId} (secret key), test key ${testKey.publicKey.keyId} (secret key); keys from the environment; rules built-in; mode rules; outgoing connection`,
    },
  ]);
  fake.add('sgr_env_1');
  await fake.settled();
  const poll = fake.polls[0];
  assert.ok(poll !== undefined);
  assert.equal(poll.auth, `Bearer ${API_KEY}`);
  assert.match(poll.userAgent, /^clikgate-node\//);
  assert.deepEqual(poll.body.modes, ['live', 'test']);
  assert.equal(poll.body.wait_seconds, 25);
  assert.match(String(poll.body.worker_id), /^[0-9a-f]{32}$/);
  assert.match(String((poll.body.signer as { sdk: string }).sdk), /^clikgate-node\//);
  const stored = fake.queue.get('sgr_env_1')?.results[0] as { status: string; signatures: Array<Array<{ kid: string }>> };
  assert.equal(stored.status, 'signed');
  assert.deepEqual(stored.signatures[0]?.map((item) => item.kid), [live.publicKey.keyId, backup.publicKey.keyId]);
  await clikgate.close();
  await fake.stop();
});

test('the default logger shows the start-up line', async () => {
  const shown: string[] = [];
  const original = console.info;
  console.info = (message: string) => shown.push(message);
  try {
    resetStartupLine();
    const clikgate = new Clikgate({ apiKey: API_KEY, baseUrl: 'http://127.0.0.1:9', shutdownHooks: false, privateMode: false, signing: { env: ENV } });
    await clikgate.signing.ready();
    await clikgate.close();
  } finally {
    console.info = original;
  }
  assert.equal(shown.length, 1);
  assert.match(shown[0] as string, /^\[clikgate\] Clikgate signing is on: live key /);
});

test('keys in code win over the environment, and no variable is read', async () => {
  const clikgate = client({ key: live.secretText, env: ENV });
  const status = await clikgate.signing.ready();
  assert.equal(status?.keys_from, 'code');
  assert.deepEqual(status?.keys.map((item) => item.role), ['live']);
  await clikgate.close();
  const all = client({ key: [live.secretText, p256.secretText], backupKey: backup.secretText, testKey: testKey.secretText, env: {} });
  assert.deepEqual((await all.signing.ready())?.keys.map((item) => [item.role, item.algorithm]), [
    ['live', 'ed25519'],
    ['live', 'p256'],
    ['backup', 'ed25519'],
    ['test', 'ed25519'],
  ]);
  await all.close();
  const off = client({ key: live.secretText, enabled: false });
  assert.equal(off.signing.enabled, false);
  await off.close();
});

test('set-up problems are ConfigurationErrors when the client is made, and never show a key', () => {
  const cases: Array<[SigningOptions, string]> = [
    [{ key: testKey.secretText, env: {} }, 'signing_key_wrong_slot'],
    [{ backupKey: live.secretText, env: {} }, 'signing_key_wrong_slot'],
    [{ key: `${live.secretText.slice(0, -2)}aa`, env: {} }, 'signing_key_invalid'],
    [{ key: live.publicKey.text, env: {} }, 'signing_key_invalid'],
    [{ env: { ...ENV, CLIKGATE_SIGNING_REQUEST_KEY: 'cgrk_short' } }, 'signing_request_key_invalid'],
    [{ env: ENV, allowedIps: ['203.0.113.0/99'] }, 'signing_allowed_ips_invalid'],
    [{ env: ENV, rules: { version: 1, mode: 'sometimes' } }, 'signing_rules_invalid'],
    [{ env: ENV, rules: { version: 1, mode: 'approval' } }, 'signing_approval_not_set_up'],
    [{ env: ENV, rules: '/no/such/clikgate-signing.yaml' }, 'signing_rules_invalid'],
    [{ env: ENV, trustedProxies: -1 }, 'invalid_option'],
    [{ env: ENV, keys: 'x' } as unknown as SigningOptions, 'invalid_option'],
  ];
  for (const [options, code] of cases) {
    assert.equal(errorCode(() => client(options)), code, JSON.stringify(Object.keys(options)));
    try {
      client(options);
    } catch (error) {
      const text = `${String(error)} ${(error as Error).stack ?? ''} ${inspect(error)}`;
      for (const secret of [live.secretText, testKey.secretText, backup.secretText, live.secretText.slice(12, 50)]) assert.ok(!text.includes(secret), code);
    }
  }
});

test('rules from a file, from the environment and in automatic mode', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clikgate-signing-'));
  const path = join(dir, 'clikgate-signing.yaml');
  writeFileSync(path, 'version: 1\nmode: automatic\n');
  for (const signing of [{ env: ENV, rules: path }, { env: { ...ENV, CLIKGATE_SIGNING_RULES: path } }]) {
    const logger = memoryLogger();
    const clikgate = client(signing, { logger });
    await clikgate.signing.ready();
    // The settings file is named by its whole path
    assert.ok((logger.lines[0]?.message ?? '').endsWith(`; rules ${path}; mode automatic; outgoing connection`));
    assert.deepEqual(logger.lines[1], { level: 'warn', message: AUTOMATIC_WARNING, code: 'signing_automatic_mode' });
    await clikgate.close();
  }
  const inCode = client({ env: ENV, rules: { version: 1, web: { domains: ['example.com'] } } });
  assert.equal((await inCode.signing.ready())?.rules, 'code');
  await inCode.close();
});

test('key vault references, through a vault of your own and a vault that is down', async () => {
  const reference = 'gcp-kms://projects/p/locations/europe-west1/keyRings/clikgate/cryptoKeys/live';
  const logger = memoryLogger();
  const seen: string[] = [];
  const clikgate = client(
    {
      key: reference,
      env: {},
      vault: (text, role) => {
        seen.push(`${role} ${text}`);
        return Promise.resolve({ publicKey: live.publicKey, source: 'gcp-kms', sign: (input) => live.signingKey.sign(input) });
      },
    },
    { logger },
  );
  const status = await clikgate.signing.ready();
  assert.deepEqual(seen, [`live ${reference}`]);
  assert.deepEqual(status?.keys.map((item) => item.source), ['gcp-kms']);
  assert.match(logger.lines[0]?.message ?? '', new RegExp(`live key ${live.publicKey.keyId} \\(gcp-kms\\), no backup key, no test key; keys from code`));
  await clikgate.close();

  const downLogger = memoryLogger();
  const down = client({ key: reference, env: {}, vault: () => Promise.reject(new Error('the vault is down')) }, { logger: downLogger });
  await assert.rejects(() => down.signing.ready(), (error: unknown) => error instanceof ConfigurationError && error.code === 'signing_vault_unavailable');
  assert.equal(downLogger.lines[0]?.code, 'signing_vault_unavailable');
  await down.close();
});

test('several servers: each request is leased once and signed once', async () => {
  const fake = await new FakeClikgate([live.publicKey, backup.publicKey, testKey.publicKey]).start();
  for (let i = 0; i < 30; i += 1) fake.add(`sgr_many_${i}`, i % 5 === 0 ? 'test' : 'live');
  const servers = [0, 1, 2].map(() => client({ env: ENV }, { baseUrl: fake.baseUrl }));
  await fake.settled();
  for (const server of servers) await server.close();
  await fake.stop();
  const workers = new Set<string>();
  for (const [id, item] of fake.queue) {
    assert.equal(item.leases.length, 1, id);
    assert.equal(item.results.length, 1, id);
    workers.add(item.leases[0]?.worker as string);
    const response = item.results[0] as { status: string; signatures: Array<Array<{ kid: string; sig: string }>> };
    assert.equal(response.status, 'signed', id);
    const keys = item.request.mode === 'test' ? [testKey] : [live, backup];
    assert.deepEqual(response.signatures[0]?.map((signature) => signature.kid), keys.map((one) => one.publicKey.keyId), id);
    for (const [index, signature] of (response.signatures[0] ?? []).entries()) {
      assert.ok(verifyDocument((keys[index] as typeof live).publicKey, 'inapp-message', utf8((item.request.documents as string[])[0] as string), signature), id);
    }
  }
  assert.equal(fake.resultCalls.filter((call) => call.status !== 200).length, 0);
  assert.ok(workers.size >= 2, 'the requests were shared between servers');
});

test('a lease that ran out: the late answer is refused, the request is offered again and answered once', async () => {
  const fake = await new FakeClikgate([live.publicKey, backup.publicKey]).start();
  fake.leaseMs = 1;
  fake.add('sgr_late');
  const clikgate = client({ env: { CLIKGATE_SIGNING_KEY: live.secretText, CLIKGATE_SIGNING_BACKUP_KEY: backup.secretText } }, { baseUrl: fake.baseUrl });
  const until = Date.now() + 5000;
  while (!fake.resultCalls.some((call) => call.status === 409) && Date.now() < until) await wait(10);
  fake.leaseMs = 30_000;
  await fake.settled();
  await clikgate.close();
  await fake.stop();
  const item = fake.queue.get('sgr_late');
  assert.ok((item?.leases.length ?? 0) >= 2);
  assert.equal(item?.results.length, 1);
});

test('a revoked main key: the server signs with the backup key only', async () => {
  const fake = await new FakeClikgate([live.publicKey, backup.publicKey]).start();
  fake.revokedKeyIds = [live.publicKey.keyId];
  const logger = memoryLogger();
  const clikgate = client({ env: { CLIKGATE_SIGNING_KEY: live.secretText, CLIKGATE_SIGNING_BACKUP_KEY: backup.secretText } }, { baseUrl: fake.baseUrl, logger });
  await clikgate.signing.ready();
  // The first poll tells the server; requests come after it
  while (fake.polls.length === 0) await wait(10);
  fake.add('sgr_after_revocation');
  await fake.settled();
  await clikgate.close();
  await fake.stop();
  const response = fake.queue.get('sgr_after_revocation')?.results[0] as { signatures: Array<Array<{ kid: string }>> };
  assert.deepEqual(response.signatures[0]?.map((item) => item.kid), [backup.publicKey.keyId]);
  assert.equal(clikgate.signing.status()?.keys.find((item) => item.role === 'live')?.revoked, true);
  assert.ok(logger.lines.some((line) => line.code === 'signing_key_revoked'));
});

test('a refused API key is logged once; a test API key asks for Test requests only', async () => {
  const fake = await new FakeClikgate([testKey.publicKey]).start();
  fake.refused.add(API_KEY);
  const logger = memoryLogger();
  const refused = client({ env: ENV }, { baseUrl: fake.baseUrl, logger });
  await refused.signing.ready();
  while (fake.polls.length === 0) await wait(10);
  await wait(50);
  await refused.close();
  assert.deepEqual(logger.lines.filter((line) => line.level === 'error').map((line) => line.code), ['signing_connection_refused']);
  assert.equal(fake.polls.length, 1);

  const testOnly = client({ env: ENV }, { baseUrl: fake.baseUrl, apiKey: 'cg_test_signingunit0000' });
  fake.add('sgr_test_only', 'test');
  await fake.settled();
  await testOnly.close();
  await fake.stop();
  assert.deepEqual(fake.polls.at(-1)?.body.modes, ['test']);
});

function signedPost(body: string, now = Math.floor(Date.now() / 1000), requestKey = REQUEST_KEY): { body: string; header: string } {
  return { body, header: requestSignature(utf8(body), requestKey, now) };
}

test('the signing route: Fetch, Express and node:http forms', async () => {
  const clikgate = client({ env: ENV, requestKey: REQUEST_KEY });
  const handler = clikgate.signing.handler();
  const { body, header } = signedPost(JSON.stringify(signingRequest('sgr_route')));
  const ok = await handler(new Request('https://example.com/clikgate/sign', { method: 'POST', headers: { 'Clikgate-Signature': header, 'Content-Type': 'application/json' }, body }));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  const answer = (await ok.json()) as { status: string; signatures: Array<Array<{ kid: string; sig: string }>> };
  assert.equal(answer.status, 'signed');
  assert.ok(verifyDocument(live.publicKey, 'inapp-message', utf8(messageDocument('sgr_route')), answer.signatures[0]?.[0] as { kid: string; sig: string }));
  const unsigned = await handler(new Request('https://example.com/clikgate/sign', { method: 'POST', body }));
  assert.deepEqual([unsigned.status, ((await unsigned.json()) as { error: { code: string } }).error.code], [401, 'missing_signature']);
  const get = await handler(new Request('https://example.com/clikgate/sign'));
  assert.equal(get.status, 405);

  const app = express();
  app.post('/raw', express.raw({ type: 'application/json' }), handler.express);
  app.post('/plain', handler.express);
  app.post('/parsed', express.json(), handler.express);
  const node = createServer(handler.node);
  const servers: Server[] = [];
  for (const listen of [() => app.listen(0, '127.0.0.1'), () => node.listen(0, '127.0.0.1')]) {
    const made = listen();
    await new Promise((resolve) => made.once('listening', resolve));
    servers.push(made);
  }
  const port = (server: Server) => (server.address() as AddressInfo).port;
  const post = (url: string) => fetch(url, { method: 'POST', headers: { 'Clikgate-Signature': header, 'Content-Type': 'application/json' }, body });
  const results = [];
  for (const url of [`http://127.0.0.1:${port(servers[0] as Server)}/raw`, `http://127.0.0.1:${port(servers[0] as Server)}/plain`, `http://127.0.0.1:${port(servers[1] as Server)}/`]) {
    const response = await post(url);
    results.push([response.status, ((await response.json()) as { status: string }).status]);
  }
  assert.deepEqual(results, [
    [200, 'signed'],
    [200, 'signed'],
    [200, 'signed'],
  ]);
  const parsed = await post(`http://127.0.0.1:${port(servers[0] as Server)}/parsed`);
  assert.deepEqual([parsed.status, ((await parsed.json()) as { error: { code: string } }).error.code], [400, 'raw_body_required']);
  for (const server of servers) await new Promise((resolve) => server.close(resolve));
  await clikgate.close();

  // Without a request key, nobody is answered
  const noKey = client({ env: ENV });
  const refused = await noKey.signing.handler()(new Request('https://example.com/clikgate/sign', { method: 'POST', headers: { 'Clikgate-Signature': header }, body }));
  assert.deepEqual([refused.status, ((await refused.json()) as { error: { code: string } }).error.code], [401, 'request_key_not_set']);
  await noKey.close();

  // An address list: the caller must be on it
  const listed = client({ env: { ...ENV, CLIKGATE_SIGNING_REQUEST_KEY: REQUEST_KEY, CLIKGATE_SIGNING_ALLOWED_IPS: '203.0.113.0/24', CLIKGATE_SIGNING_TRUSTED_PROXIES: '1' } });
  const fromList = await listed.signing.handler()(new Request('https://example.com/s', { method: 'POST', headers: { 'Clikgate-Signature': header, 'X-Forwarded-For': '203.0.113.7' }, body }));
  const notListed = await listed.signing.handler()(new Request('https://example.com/s', { method: 'POST', headers: { 'Clikgate-Signature': header, 'X-Forwarded-For': '198.51.100.7' }, body }));
  assert.deepEqual([fromList.status, notListed.status], [200, 403]);
  await listed.close();
});

test('revoke("live"): the notice is signed with the backup key, sent to Clikgate, and this server switches keys', async () => {
  const fake = await new FakeClikgate([live.publicKey, backup.publicKey]).start();
  const logger = memoryLogger();
  const clikgate = client({ env: { CLIKGATE_SIGNING_KEY: live.secretText, CLIKGATE_SIGNING_BACKUP_KEY: backup.secretText } }, { baseUrl: fake.baseUrl, logger });
  await assert.rejects(() => clikgate.signing.revoke('live'), (error: unknown) => error instanceof ConfigurationError && error.code === 'signing_rules_invalid');
  const notice = await clikgate.signing.revoke('live', ORG);
  assert.equal(notice.sent, true);
  assert.equal(notice.revoked_kid, live.publicKey.keyId);
  assert.ok(verifyDocument(backup.publicKey, 'revocation', utf8(notice.signed), notice.signatures[0] as { kid: string; sig: string }));
  assert.deepEqual(fake.revocations, [{ signed: notice.signed, signatures: notice.signatures }]);
  assert.equal(clikgate.signing.status()?.keys.find((item) => item.role === 'live')?.revoked, true);
  fake.add('sgr_after_revoke');
  await fake.settled();
  assert.deepEqual((fake.queue.get('sgr_after_revoke')?.results[0] as { signatures: Array<Array<{ kid: string }>> }).signatures[0]?.map((item) => item.kid), [backup.publicKey.keyId]);
  await clikgate.close();
  await fake.stop();

  const noBackup = client({ env: { CLIKGATE_SIGNING_KEY: live.secretText } });
  await assert.rejects(() => noBackup.signing.revoke('live', ORG), (error: unknown) => error instanceof ConfigurationError && error.code === 'signing_no_keys');
  await noBackup.close();
});

test('revoke("live") without an organisation takes the one Clikgate reports for the API key', async () => {
  const fake = await new FakeClikgate([live.publicKey, backup.publicKey]).start();
  fake.serverConfig = { organization_id: ORG, private_mode: false, click_id_param: 'cgid', goals: [] };
  const clikgate = client({ env: { CLIKGATE_SIGNING_KEY: live.secretText, CLIKGATE_SIGNING_BACKUP_KEY: backup.secretText } }, { baseUrl: fake.baseUrl });
  const notice = await clikgate.signing.revoke('live');
  assert.equal(notice.sent, true);
  assert.equal((JSON.parse(notice.signed) as { org: string }).org, ORG);
  await clikgate.close();
  await fake.stop();
});

test('the start-up line is logged once per process', async () => {
  const logger = memoryLogger();
  const first = client({ env: ENV }, { logger });
  await first.signing.ready();
  const second = new Clikgate({ apiKey: API_KEY, baseUrl: 'http://127.0.0.1:9', privateMode: false, shutdownHooks: false, logger, signing: { env: ENV } });
  await second.signing.ready();
  assert.equal(logger.lines.filter((line) => line.code === 'signing_on').length, 1);
  await first.close();
  await second.close();
});

test('the route answers 503 signing_off while signing is off, and 405 to anything but POST', async () => {
  const off = client({ env: {} });
  const post = await off.signing.handler()(new Request('https://example.com/clikgate/sign', { method: 'POST', body: '{}' }));
  const get = await off.signing.handler()(new Request('https://example.com/clikgate/sign'));
  assert.deepEqual([post.status, ((await post.json()) as { error: { code: string } }).error.code, get.status], [503, 'signing_off', 405]);
  await off.close();
});

test('no key shows in inspection, JSON or the status', async () => {
  const clikgate = client({ env: { ...ENV, CLIKGATE_SIGNING_KEY: `${live.secretText},${p256.secretText}`, CLIKGATE_SIGNING_REQUEST_KEY: REQUEST_KEY } });
  await clikgate.signing.ready();
  const secrets = [REQUEST_KEY, REQUEST_KEY.slice(5)];
  for (const one of [live, backup, testKey, p256]) secrets.push(one.secretText, one.secretText.slice(-40), Buffer.from(one.secret).toString('hex'), Buffer.from(one.secret).toString('base64'));
  const views = [
    inspect(clikgate, { depth: Infinity, showHidden: true, getters: true }),
    inspect(clikgate.signing, { depth: Infinity, showHidden: true }),
    JSON.stringify(clikgate.signing),
    JSON.stringify(clikgate.signing.status()),
    JSON.stringify({ ...clikgate.signing }),
    String(clikgate.signing),
  ];
  for (const view of views) for (const secret of secrets) assert.ok(!view.includes(secret), `a secret shows: ${view.slice(0, 80)}`);
  await clikgate.close();
});

test('a script that awaits close() gets to the end of it, with the connection still waiting', async () => {
  const fake = await new FakeClikgate([live.publicKey]).start();
  fake.hang = true;
  const entry = new URL('../../../src/index.js', import.meta.url).href;
  const script = `
    const { Clikgate } = await import(${JSON.stringify(entry)});
    const clikgate = new Clikgate({ apiKey: ${JSON.stringify(API_KEY)}, baseUrl: ${JSON.stringify(fake.baseUrl)}, shutdownHooks: false, privateMode: false, signing: { env: ${JSON.stringify({ CLIKGATE_SIGNING_KEY: live.secretText })} } });
    await clikgate.signing.ready();
    await clikgate.close();
    console.log('closed');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const exited = await new Promise<number | null>((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve(-1);
    }, 8000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  await fake.stop();
  assert.equal(exited, 0, output);
  assert.match(output, /^closed$/m);
});

test('the long poll never keeps a process alive', async () => {
  const fake = await new FakeClikgate([live.publicKey]).start();
  fake.hang = true;
  const entry = new URL('../../../src/index.js', import.meta.url).href;
  const script = `
    const { Clikgate } = await import(${JSON.stringify(entry)});
    const clikgate = new Clikgate({ apiKey: ${JSON.stringify(API_KEY)}, baseUrl: ${JSON.stringify(fake.baseUrl)}, shutdownHooks: false, privateMode: false, signing: { env: ${JSON.stringify({ CLIKGATE_SIGNING_KEY: live.secretText })} } });
    await clikgate.signing.ready();
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const exited = await new Promise<number | null>((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve(-1);
    }, 8000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  // The poll was waiting when the process ended by itself
  while (fake.polls.length === 0) await wait(10);
  await fake.stop();
  assert.equal(exited, 0, output);
  assert.match(output, /Clikgate signing is on: live key /);
  assert.ok(!output.includes(live.secretText));
});

test('a request with every check refused comes back refused, with the same sentences as every SDK', async () => {
  const clikgate = client({ env: ENV, requestKey: REQUEST_KEY });
  const document = messageDocument('sgr_refused', 'live', { schema_version: 1, translations: { en: { body: 'Enter your PIN to continue' } } });
  const { body, header } = signedPost(JSON.stringify(signingRequest('sgr_refused', 'live', [document])));
  const answer = await clikgate.signing.handler()(new Request('https://example.com/s', { method: 'POST', headers: { 'Clikgate-Signature': header }, body }));
  const json = (await answer.json()) as { status: string; reasons: Array<{ code: string; path: string }> };
  assert.equal(json.status, 'refused');
  assert.deepEqual(json.reasons.map((reason) => [reason.code, reason.path]), [['secret_request', '/message/translations/en/body']]);
  await clikgate.close();
});

test('an answer is read only up to its bound, by the built-in transport and by a fetch', async () => {
  const big = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/octet-stream' });
    const chunk = Buffer.alloc(65_536, 97);
    let sent = 0;
    const more = (): void => {
      while (sent < 64) {
        sent += 1;
        if (!response.write(chunk)) {
          response.once('drain', more);
          return;
        }
      }
      response.end();
    };
    more();
  });
  await new Promise<void>((resolve) => big.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(big.address() as AddressInfo).port}/`;
  try {
    for (const transport of [nodeTransport(false), fetchTransport(fetch as never)]) {
      await assert.rejects(() => transport({ method: 'GET', url, headers: {}, timeoutMs: 10_000, maxBytes: 1_048_576 }), (error: unknown) => error instanceof NetworkError && error.code === 'response_too_large');
      assert.equal((await transport({ method: 'GET', url, headers: {}, timeoutMs: 10_000, maxBytes: 8 * 1_048_576 })).body.length, 64 * 65_536);
    }
  } finally {
    await new Promise((resolve) => big.close(resolve));
  }
});
