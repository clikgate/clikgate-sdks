// The outgoing connection against a stand-in for Clikgate that leases requests the way Clikgate does: one worker
// at a time, a lease that runs out, one stored result.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, type ClikgateApi, type LeaseBody, type ResultAnswer } from '../src/api.js';
import { canonicalize } from '../src/canonical.js';
import { createSigner, type Signer } from '../src/engine.js';
import type { SigningResponse } from '../src/request.js';
import { verifyDocument } from '../src/signature.js';
import { SigningWorker } from '../src/worker.js';
import { NOW, ORG, key, memoryLogger } from './helpers.js';

const live = key('ed25519 live key 1');
const backup = key('ed25519 backup key 1');
const testKey = key('ed25519 test key 1');
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

interface Queued {
  request: Record<string, unknown>;
  state: 'pending' | 'leased' | 'done';
  leaseId: string | null;
  leasedTo: string | null;
  leases: number;
  results: SigningResponse[];
}

/** A stand-in for Clikgate's signing queue. */
class Hub {
  readonly queue = new Map<string, Queued>();
  readonly polls: LeaseBody[] = [];
  revoked: string[] = [];
  fail: Array<number | 'network'> = [];
  private counter = 0;

  add(id: string, mode: 'live' | 'test' = 'live'): void {
    const text = canonicalize({ v: 1, type: 'inapp_message', org: ORG, mode, apps: 'all', message_id: `iam_${id}`, version: 1, variant: null, preview: false, not_before: null, not_after: NOW + 86400, message: { schema_version: 1 } });
    const request = { protocol: 1, id, purpose: 'publish', organization_id: ORG, mode, created_at: NOW, expires_at: NOW + 900, publisher: { type: 'user', email: 'ada@payease.com', role: 'marketing' }, approver: null, documents: [text] };
    this.queue.set(id, { request, state: 'pending', leaseId: null, leasedTo: null, leases: 0, results: [] });
  }

  /** A lease that ran out: the request can be given to someone else. */
  expire(id: string): void {
    const item = this.queue.get(id);
    if (item !== undefined && item.state === 'leased') item.state = 'pending';
  }

  api(mode: 'live' | 'test' = 'live'): ClikgateApi {
    return {
      mode,
      lease: async (body) => {
        this.polls.push(body);
        const failure = this.fail.shift();
        if (failure === 'network') throw new Error('socket hang up');
        if (failure !== undefined) throw new ApiError(failure, 'http_error');
        // Let other workers poll before anything is handed out, as a long poll does
        await new Promise((resolve) => setImmediate(resolve));
        const requests = [];
        for (const item of this.queue.values()) {
          if (requests.length >= body.max_requests) break;
          const itemMode = item.request.mode as 'live' | 'test';
          if (item.state !== 'pending' || !body.modes.includes(itemMode) || (mode === 'test' && itemMode === 'live')) continue;
          this.counter += 1;
          item.state = 'leased';
          item.leaseId = `lse_${this.counter}`;
          item.leasedTo = body.worker_id;
          item.leases += 1;
          requests.push({ lease_id: item.leaseId, lease_seconds: 30, request: item.request });
        }
        return { requests, revoked_key_ids: this.revoked };
      },
      result: (id, leaseId, response): Promise<ResultAnswer> => {
        const item = this.queue.get(id);
        if (item === undefined) return Promise.reject(new ApiError(404, 'not_found'));
        if (item.state === 'done') return Promise.resolve('already_completed');
        if (item.leaseId !== leaseId) return Promise.resolve('lease_expired');
        if (response.status === 'signed' && response.signatures.flat().some((signature) => this.revoked.includes(signature.kid))) return Promise.resolve('key_revoked');
        item.state = 'done';
        item.results.push(response);
        return Promise.resolve('accepted');
      },
      getRequest: (id) => Promise.resolve(this.queue.get(id)?.request ?? null),
      submitApproval: () => Promise.resolve(),
      submitRevocation: () => Promise.resolve(),
    };
  }
}

const signerWith = async (decisions: string[], extra: Record<string, unknown> = {}): Promise<Signer> => {
  const signer = await createSigner({ key: live.secretText, backupKey: backup.secretText, testKey: testKey.secretText, env: {}, now: () => NOW * 1000, logger: memoryLogger(), onDecision: (record) => decisions.push(record.request_id), ...extra });
  assert.ok(signer);
  return signer;
};

test('with several servers connected, each request is signed exactly once', async () => {
  const hub = new Hub();
  for (let i = 0; i < 30; i += 1) hub.add(`sgr_${i}`);
  const decisions: string[] = [];
  const workers = await Promise.all([0, 1, 2].map(async () => new SigningWorker(await signerWith(decisions), hub.api(), { maxRequests: 4 })));
  // All three poll at the same time, round after round, until the queue is empty
  for (let round = 0; round < 10; round += 1) await Promise.all(workers.map((worker) => worker.pollOnce()));
  assert.equal(decisions.length, 30, 'every request was decided by exactly one server');
  assert.equal(new Set(decisions).size, 30);
  for (const [id, item] of hub.queue) {
    assert.equal(item.state, 'done', id);
    assert.equal(item.leases, 1, id);
    assert.equal(item.results.length, 1, id);
    const response = item.results[0] as SigningResponse;
    assert.equal(response.status, 'signed');
    if (response.status === 'signed') {
      assert.ok(verifyDocument(live.publicKey, 'inapp-message', utf8((item.request.documents as string[])[0] as string), response.signatures[0]?.[0] as never));
    }
  }
  assert.equal(new Set(workers.map((worker) => worker.workerId)).size, 3);
  const leasedTo = new Set([...hub.queue.values()].map((item) => item.leasedTo));
  assert.ok(leasedTo.size > 1, 'the work was shared');
});

test('a lease that ran out gives the request to another server, and only one result is stored', async () => {
  const hub = new Hub();
  hub.add('sgr_slow');
  const decisions: string[] = [];
  const slow = await signerWith(decisions);
  const fast = await signerWith(decisions);
  // The first server takes the request but answers only after its lease has run out and the second has answered
  const original = slow.handle.bind(slow);
  let release: () => void = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  slow.handle = async (value: unknown) => {
    await waiting;
    return original(value);
  };
  const logger = memoryLogger();
  const first = new SigningWorker(slow, hub.api(), { logger }).pollOnce();
  // Wait until the first server holds the lease, however busy the machine is: a fixed pause would be a guess
  for (let i = 0; i < 2000 && hub.queue.get('sgr_slow')?.leases !== 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 1));
  assert.equal(hub.queue.get('sgr_slow')?.leases, 1);
  hub.expire('sgr_slow');
  await new SigningWorker(fast, hub.api()).pollOnce();
  release();
  await first;
  const item = hub.queue.get('sgr_slow');
  assert.equal(item?.leases, 2);
  assert.equal(item?.results.length, 1, 'the late answer was not stored');
  assert.ok(logger.lines.some((line) => line.code === 'signing_result_not_needed'));
});

test('a test API key is offered Test requests only; a live one both', async () => {
  const hub = new Hub();
  hub.add('sgr_live', 'live');
  hub.add('sgr_test', 'test');
  const decisions: string[] = [];
  const signer = await signerWith(decisions);
  const tester = new SigningWorker(signer, hub.api('test'));
  assert.deepEqual(tester.modes(), ['test']);
  await tester.pollOnce();
  assert.deepEqual(decisions, ['sgr_test']);
  const production = new SigningWorker(signer, hub.api('live'));
  assert.deepEqual(production.modes(), ['live', 'test']);
  await production.pollOnce();
  assert.deepEqual(decisions, ['sgr_test', 'sgr_live']);
  // A signer with only a live key and a test API key has nothing it may do
  const onlyLive = await createSigner({ key: live.secretText, env: {}, logger: memoryLogger() });
  assert.ok(onlyLive);
  const idle = new SigningWorker(onlyLive, hub.api('test'));
  assert.equal(await idle.pollOnce(), 0);
  assert.equal(hub.polls.filter((poll) => poll.worker_id === idle.workerId).length, 0, 'it does not even poll');
});

test('told that its main key is revoked, a server signs with the backup key; without one it says why', async () => {
  const hub = new Hub();
  hub.revoked = [live.publicKey.keyId];
  hub.add('sgr_a');
  const withBackup = await signerWith([]);
  await new SigningWorker(withBackup, hub.api()).pollOnce();
  const a = hub.queue.get('sgr_a')?.results[0];
  assert.deepEqual(a?.status === 'signed' ? a.signatures[0]?.map((item) => item.kid) : null, [backup.publicKey.keyId]);
  hub.add('sgr_b');
  const logger = memoryLogger();
  const noBackup = await createSigner({ key: live.secretText, env: {}, now: () => NOW * 1000, logger });
  assert.ok(noBackup);
  await new SigningWorker(noBackup, hub.api(), { logger }).pollOnce();
  const b = hub.queue.get('sgr_b')?.results[0];
  assert.deepEqual(b?.status === 'refused' ? b.reasons.map((reason) => reason.code) : null, ['signing_key_revoked']);
  assert.ok(logger.lines.some((line) => line.code === 'signing_key_revoked' && line.level === 'warn'));
});

test('the loop backs off after failures, waits a minute when the key is refused, and stops when told', async () => {
  const hub = new Hub();
  hub.fail = ['network', 503, 401, 'network'];
  hub.add('sgr_1');
  const sleeps: number[] = [];
  const logger = memoryLogger();
  const decisions: string[] = [];
  const worker: SigningWorker = new SigningWorker(await signerWith(decisions), hub.api(), {
    logger,
    random: () => 0.5,
    sleep: (ms) => {
      sleeps.push(ms);
      // Once the request is signed there is nothing more to see
      if (decisions.length > 0) void worker.stop();
      return Promise.resolve();
    },
    waitSeconds: 0,
  });
  worker.start();
  worker.start();
  // Until the request is signed, however busy the machine is: a fixed pause would be a guess
  for (let i = 0; i < 5000 && decisions.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 1));
  await worker.stop();
  assert.deepEqual(sleeps.slice(0, 4), [500, 1000, 60_000, 2000]);
  assert.deepEqual(decisions, ['sgr_1']);
  assert.ok(logger.lines.some((line) => line.code === 'signing_connection_refused' && line.level === 'error'));
  assert.equal(hub.polls[0]?.wait_seconds, 0);
});
