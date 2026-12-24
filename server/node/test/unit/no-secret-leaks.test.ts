import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { Clikgate, InvalidRequestError } from '../../src/index.js';
import { capture, client } from './helpers.js';

const API_KEY = 'cg_test_leakcheck000000';
const IDENTITY_SECRET = 'cgis_leakcheck_secret_000000000000';
const OTHER_SECRET = 'cgis_leakcheck_other_0000000000000';

function build(): Clikgate {
  return new Clikgate({
    apiKey: API_KEY,
    identitySecret: IDENTITY_SECRET,
    identitySecrets: { app_1: OTHER_SECRET },
    privateMode: false,
    sendMode: 'sync',
    shutdownHooks: false,
    httpClient: capture().fetchLike,
    logger: { warn: () => undefined, error: () => undefined },
  });
}

function assertClean(text: string, what: string): void {
  for (const secret of [API_KEY, IDENTITY_SECRET, OTHER_SECRET]) {
    assert.ok(!text.includes(secret), `${what} shows a secret`);
  }
}

test('dumping the whole client never shows the API key or an identity secret', async () => {
  const clikgate = build();
  const deep = { depth: Infinity, showHidden: true, getters: true, maxStringLength: Infinity, maxArrayLength: Infinity };
  assertClean(inspect(clikgate), 'inspect(client)');
  assertClean(inspect(clikgate, deep), 'inspect(client, deep)');
  assertClean(JSON.stringify(clikgate), 'JSON.stringify(client)');
  assertClean(String(clikgate), 'String(client)');
  assertClean(inspect({ ...clikgate }, deep), 'a spread of the client');
  // Every part of the client, inspected on its own: nothing below the top level may hold a secret in the open
  const parts = clikgate as unknown as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(parts)) {
    assertClean(inspect(parts[name], deep), `inspect(client.${name})`);
    let json: string;
    try {
      json = JSON.stringify(parts[name]) ?? '';
    } catch {
      json = ''; // a circular part can't be serialised, so it can't leak this way
    }
    assertClean(json, `JSON.stringify(client.${name})`);
  }
  await clikgate.close(0);
});

test('an idempotency key with a space, a line break or a control character is refused before anything is sent', async () => {
  const { calls, fetchLike } = capture();
  const clikgate = client(fetchLike);
  for (const key of ['', 'two words', 'line\r\nbreak', 'tab\there', 'nul\u0000', 'é-key', 'k'.repeat(256)]) {
    await assert.rejects(
      () => clikgate.links.create({ destination_url: 'https://example.com/a' }, { idempotencyKey: key }),
      (e: unknown) => e instanceof InvalidRequestError && e.code === 'invalid_argument' && e.param === 'idempotency_key' && e.httpStatus === null,
    );
  }
  assert.equal(calls.length, 0);
  await clikgate.links.create({ destination_url: 'https://example.com/a' }, { idempotencyKey: 'k'.repeat(255) });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.headers['idempotency-key'], 'k'.repeat(255));
});

test('a path ID of "." or ".." is refused before anything is sent', async () => {
  const { calls, fetchLike } = capture();
  const clikgate = client(fetchLike);
  for (const id of ['.', '..']) {
    await assert.rejects(() => clikgate.links.get(id), (e: unknown) => e instanceof InvalidRequestError && e.code === 'invalid_argument' && e.httpStatus === null);
    await assert.rejects(() => clikgate.api.adConnections.deleteAdConnection(id), (e: unknown) => e instanceof InvalidRequestError && e.code === 'invalid_argument');
  }
  assert.equal(calls.length, 0);
  await clikgate.links.get('...');
  assert.equal(calls.length, 1);
});
