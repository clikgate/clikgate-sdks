// A stand-in for Clikgate's signing API over real HTTP: it leases each request to one worker at a time, lets a
// lease run out, keeps the first valid answer and checks every signature against the registered public keys.
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { canonicalize } from '../../../src/signing/core/canonical.js';
import type { PublicKey } from '../../../src/signing/core/keys.js';
import { verifyDocument } from '../../../src/signing/core/signature.js';

export const NOW = 1796083260;
export const ORG = 'org_01JE0000000000000000000000';

export interface Queued {
  request: Record<string, unknown>;
  leaseId: string | null;
  leasedUntil: number;
  leases: Array<{ worker: string; lease: string }>;
  results: unknown[];
  done: boolean;
}

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

export function messageDocument(id: string, mode: 'live' | 'test' = 'live', message: Record<string, unknown> = { schema_version: 1 }): string {
  return canonicalize({ v: 1, type: 'inapp_message', org: ORG, mode, apps: 'all', message_id: `iam_${id}`, version: 1, variant: null, preview: false, not_before: null, not_after: Math.floor(Date.now() / 1000) + 30 * 86_400, message });
}

export function signingRequest(id: string, mode: 'live' | 'test' = 'live', documents: string[] = [messageDocument(id, mode)], now = Math.floor(Date.now() / 1000)) {
  return { protocol: 1, id, purpose: 'publish', organization_id: ORG, mode, created_at: now, expires_at: now + 900, publisher: { type: 'user', email: 'ada@payease.com', role: 'marketing' }, approver: null, documents };
}

export class FakeClikgate {
  readonly queue = new Map<string, Queued>();
  readonly polls: Array<{ auth: string; body: Record<string, unknown>; userAgent: string }> = [];
  readonly revocations: unknown[] = [];
  /** What `GET /v1/server-sdk/config` answers; null: 404. */
  serverConfig: Record<string, unknown> | null = null;
  readonly resultCalls: Array<{ id: string; status: number }> = [];
  revokedKeyIds: string[] = [];
  /** API keys answered with 401. */
  refused = new Set<string>();
  /** Lease calls answered with this status before anything else (then normal). */
  failures: number[] = [];
  /** Lease time in milliseconds. */
  leaseMs = 30_000;
  /** How long an empty long poll is held, at most, in milliseconds. */
  holdMs = 200;
  /** When true, lease calls never answer. */
  hang = false;
  private server: Server | null = null;
  private waiting: Array<() => void> = [];

  constructor(private readonly publicKeys: PublicKey[]) {}

  get baseUrl(): string {
    return `http://127.0.0.1:${(this.server?.address() as AddressInfo).port}`;
  }

  add(id: string, mode: 'live' | 'test' = 'live', documents?: string[]): void {
    this.queue.set(id, { request: signingRequest(id, mode, documents), leaseId: null, leasedUntil: 0, leases: [], results: [], done: false });
    for (const wake of this.waiting.splice(0)) wake();
  }

  async start(): Promise<this> {
    this.server = createServer((request, response) => void this.serve(request, response));
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
    return this;
  }

  async stop(): Promise<void> {
    for (const wake of this.waiting.splice(0)) wake();
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  /** Waits until every queued request has a stored answer. */
  async settled(timeoutMs = 10_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    while ([...this.queue.values()].some((item) => !item.done)) {
      if (Date.now() > until) throw new Error('the fake Clikgate never got every answer');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  private async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const body = text === '' ? {} : (JSON.parse(text) as Record<string, unknown>);
    const auth = String(request.headers.authorization ?? '');
    const answer = (status: number, json: unknown): void => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(json));
    };
    const path = (request.url ?? '').split('?')[0] ?? '';
    if (path === '/v1/signing/requests/lease') this.polls.push({ auth, body, userAgent: String(request.headers['user-agent'] ?? '') });
    if (this.refused.has(auth.replace(/^Bearer /, ''))) return answer(401, { error: { code: 'invalid_api_key' } });
    if (path === '/v1/signing/requests/lease') {
      const failure = this.failures.shift();
      if (failure !== undefined) return answer(failure, { error: { code: `http_${failure}` } });
      if (this.hang) return;
      let leased = this.lease(body);
      if (leased.length === 0 && Number(body.wait_seconds) > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.holdMs);
          this.waiting.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
        leased = this.lease(body);
      }
      return answer(200, { requests: leased, revoked_key_ids: this.revokedKeyIds });
    }
    const result = /^\/v1\/signing\/requests\/([^/]+)\/result$/.exec(path);
    if (result !== null) {
      const id = decodeURIComponent(result[1] as string);
      const item = this.queue.get(id);
      const status = this.result(item, body);
      this.resultCalls.push({ id, status: status[0] });
      return answer(status[0], status[1]);
    }
    if (path === '/v1/server-sdk/config' && this.serverConfig !== null) return answer(200, this.serverConfig);
    if (path === '/v1/signing/revocations') {
      this.revocations.push(body);
      return answer(200, { status: 'accepted' });
    }
    return answer(404, { error: { code: 'not_found' } });
  }

  private lease(body: Record<string, unknown>): Array<{ lease_id: string; lease_seconds: number; request: unknown }> {
    const out = [];
    const modes = body.modes as string[];
    for (const item of this.queue.values()) {
      if (out.length >= Number(body.max_requests)) break;
      if (item.done || !modes.includes(item.request.mode as string) || (item.leaseId !== null && item.leasedUntil > Date.now())) continue;
      item.leaseId = `lse_${randomBytes(6).toString('hex')}`;
      item.leasedUntil = Date.now() + this.leaseMs;
      item.leases.push({ worker: String(body.worker_id), lease: item.leaseId });
      out.push({ lease_id: item.leaseId, lease_seconds: Math.ceil(this.leaseMs / 1000), request: item.request });
    }
    return out;
  }

  private result(item: Queued | undefined, body: Record<string, unknown>): [number, unknown] {
    if (item === undefined) return [404, { error: { code: 'not_found' } }];
    if (item.done) return [409, { error: { code: 'already_completed' } }];
    if (item.leaseId !== body.lease_id || item.leasedUntil <= Date.now()) return [409, { error: { code: 'lease_expired' } }];
    const response = body.response as { status: string; signatures?: Array<Array<{ kid: string; sig: string }>> };
    if (response.status === 'signed') {
      const documents = item.request.documents as string[];
      for (const [index, list] of (response.signatures ?? []).entries()) {
        for (const signature of list) {
          if (this.revokedKeyIds.includes(signature.kid)) return [409, { error: { code: 'key_revoked' } }];
          const key = this.publicKeys.find((candidate) => candidate.keyId === signature.kid);
          if (key === undefined || !verifyDocument(key, 'inapp-message', utf8(documents[index] as string), signature)) return [422, { error: { code: 'signature_rejected' } }];
        }
      }
    }
    item.done = true;
    item.results.push(response);
    return [200, { status: 'accepted' }];
  }
}
