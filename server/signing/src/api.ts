// The calls the signer makes to Clikgate over the outgoing connection (SPEC.md, "The outgoing connection"), and the
// small HTTP client under them. Requests go out with the server API key; nothing is ever opened for Clikgate to
// call in.
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { FetchLike } from './approval.js';
import type { KeyRole } from './keys.js';
import { isUnicodeJson, type SignerInfo, type SigningResponse } from './request.js';
import type { Signature } from './signature.js';
import { VERSION } from './version.js';

/** The most bytes an answer may hold when the caller names no limit. */
export const DEFAULT_MAX_RESPONSE_BYTES = 1_048_576;

/**
 * A plain HTTPS client on node:http(s): one request, no redirects, a deadline for the whole call (`timeoutMs`,
 * from the first byte sent to the last byte read) and a limit on the answer (`maxBytes`): a larger answer ends
 * the call as soon as the limit is passed, without being kept. With `unref`, a waiting request doesn't keep the
 * process alive (an SDK's long poll must never stop an app from exiting).
 */
export function nodeFetch(options: { unref?: boolean } = {}): FetchLike {
  return (url, init) =>
    new Promise((resolve, reject) => {
      const target = new URL(url);
      const send = target.protocol === 'http:' ? httpRequest : httpsRequest;
      const limit = init.maxBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
      let settled = false;
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        reject(error);
      };
      const request = send(target, { method: init.method, headers: init.headers }, (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > limit) {
            request.destroy();
            fail(new Error('response too large'));
          } else chunks.push(chunk);
        });
        response.on('error', fail);
        response.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          const headers: Record<string, string> = {};
          for (const [name, value] of Object.entries(response.headers)) headers[name] = Array.isArray(value) ? value.join(', ') : (value ?? '');
          const body = Buffer.concat(chunks);
          resolve({ status: response.statusCode ?? 0, headers, text: () => Promise.resolve(body.toString('utf8')), bytes: () => Promise.resolve(new Uint8Array(body)) });
        });
      });
      // One deadline for the whole call: a server that sends a byte now and then can't hold it open
      const deadline = setTimeout(() => {
        request.destroy();
        fail(new Error('timeout'));
      }, init.timeoutMs ?? 10_000);
      if (options.unref === true) {
        deadline.unref();
        request.on('socket', (socket) => socket.unref());
      }
      request.on('error', fail);
      request.end(init.body);
    });
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(`Clikgate answered ${status} ${code}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export interface LeaseBody {
  protocol: 1;
  worker_id: string;
  wait_seconds: number;
  max_requests: number;
  modes: Array<'live' | 'test'>;
  keys: Array<{ kid: string; role: KeyRole }>;
  signer: SignerInfo;
}

export interface LeasedRequest {
  lease_id: string;
  lease_seconds: number;
  /** The signing request, as Clikgate sent it. */
  request: unknown;
}

export interface LeaseAnswer {
  requests: LeasedRequest[];
  revoked_key_ids: string[];
}

/** What Clikgate said about a result: taken, or why not. */
export type ResultAnswer = 'accepted' | 'lease_expired' | 'already_completed' | 'signature_rejected' | 'key_revoked';

/** The signing calls of Clikgate's API. */
export interface ClikgateApi {
  /** `live` or `test`, from the API key. */
  readonly mode: 'live' | 'test';
  lease(body: LeaseBody): Promise<LeaseAnswer>;
  result(requestId: string, leaseId: string, response: SigningResponse): Promise<ResultAnswer>;
  getRequest(requestId: string): Promise<unknown>;
  submitApproval(requestId: string, token: string): Promise<void>;
  submitRevocation(notice: { signed: string; signatures: Signature[] }): Promise<void>;
}

export interface ApiOptions {
  /** The server API key (`cg_live_…` or `cg_test_…`). */
  apiKey: string;
  /** Default `https://api.clikgate.com`. Must be https, except for localhost. */
  baseUrl?: string;
  fetch?: FetchLike;
  /** The SDK's own User-Agent; the default names this package. */
  userAgent?: string;
}

/**
 * Reads the body of a lease answer. Null when it isn't a JSON object that every JSON reader accepts (not JSON, not
 * an object, or an escape for half of a pair anywhere in it): the poll then counts as failed. `requests` holds the
 * entries that are objects with a text `lease_id`, at most `maxRequests` of them; `revoked_key_ids` the texts.
 * Anything else in either list is passed over, and a missing list is an empty one.
 */
export function readLeaseAnswer(body: string, maxRequests: number): LeaseAnswer | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json) || !isUnicodeJson(json)) return null;
  const given = json as { requests?: unknown; revoked_key_ids?: unknown };
  const requests: LeasedRequest[] = [];
  for (const item of Array.isArray(given.requests) ? given.requests : []) {
    if (requests.length === maxRequests) break;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const entry = item as { lease_id?: unknown; lease_seconds?: unknown; request?: unknown };
    if (typeof entry.lease_id !== 'string') continue;
    requests.push({ lease_id: entry.lease_id, lease_seconds: typeof entry.lease_seconds === 'number' ? entry.lease_seconds : 0, request: entry.request });
  }
  const revoked = Array.isArray(given.revoked_key_ids) ? given.revoked_key_ids.filter((item): item is string => typeof item === 'string') : [];
  return { requests, revoked_key_ids: revoked };
}

const RESULT_PROBLEMS: readonly string[] = ['lease_expired', 'already_completed', 'signature_rejected', 'key_revoked'];
/** The largest signing request, in bytes: the same limit the signing route has. */
const MAX_LEASED_REQUEST_BYTES = 4_194_304;

export function createApi(options: ApiOptions): ClikgateApi {
  const mode = options.apiKey.startsWith('cg_live_') ? 'live' : options.apiKey.startsWith('cg_test_') ? 'test' : null;
  if (mode === null) throw new Error('The signing connection needs a server API key (it starts with cg_live_ or cg_test_)');
  const base = (options.baseUrl ?? 'https://api.clikgate.com').replace(/\/+$/, '');
  if (!/^https:\/\//.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(base)) throw new Error('The Clikgate API address must be https');
  const send = options.fetch ?? nodeFetch({ unref: true });
  const headers = (body: boolean): Record<string, string> => ({
    Authorization: `Bearer ${options.apiKey}`,
    'User-Agent': options.userAgent ?? `clikgate-signing/${VERSION} (node ${process.versions.node}; ${process.platform} ${process.arch})`,
    Accept: 'application/json',
    ...(body ? { 'Content-Type': 'application/json' } : {}),
  });
  const call = async (method: string, path: string, body: unknown, timeoutMs: number, maxBytes = DEFAULT_MAX_RESPONSE_BYTES): Promise<{ status: number; json: unknown; text: string }> => {
    const response = await send(`${base}${path}`, { method, headers: headers(body !== undefined), ...(body === undefined ? {} : { body: JSON.stringify(body) }), timeoutMs, maxBytes });
    const text = await response.text();
    let json: unknown = null;
    try {
      json = text === '' ? null : JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: response.status, json, text };
  };
  const code = (json: unknown, status: number): string => {
    const error = typeof json === 'object' && json !== null ? (json as { error?: { code?: unknown } }).error : undefined;
    return typeof error?.code === 'string' ? error.code : `http_${status}`;
  };
  const ok = (answer: { status: number; json: unknown }): unknown => {
    if (answer.status < 200 || answer.status >= 300) throw new ApiError(answer.status, code(answer.json, answer.status));
    return answer.json;
  };
  return {
    mode,
    async lease(body) {
      // The call may wait as long as it asked to, and a little more for the network. Its answer holds at most
      // the requests that were asked for, each at most as large as a request may be
      const answer = await call('POST', '/v1/signing/requests/lease', body, (body.wait_seconds + 10) * 1000, MAX_LEASED_REQUEST_BYTES * body.max_requests + 65_536);
      ok(answer);
      // An answer nobody can read is a failed poll, not an empty one: the worker waits longer before it asks again
      const read = readLeaseAnswer(answer.text, body.max_requests);
      if (read === null) throw new ApiError(answer.status, 'invalid_response');
      return read;
    },
    async result(requestId, leaseId, response) {
      const answer = await call('POST', `/v1/signing/requests/${encodeURIComponent(requestId)}/result`, { lease_id: leaseId, response }, 10_000);
      if (answer.status >= 200 && answer.status < 300) return 'accepted';
      const problem = code(answer.json, answer.status);
      if (RESULT_PROBLEMS.includes(problem)) return problem as ResultAnswer;
      throw new ApiError(answer.status, problem);
    },
    async getRequest(requestId) {
      return ok(await call('GET', `/v1/signing/requests/${encodeURIComponent(requestId)}`, undefined, 10_000, MAX_LEASED_REQUEST_BYTES + 65_536));
    },
    async submitApproval(requestId, token) {
      ok(await call('POST', `/v1/signing/requests/${encodeURIComponent(requestId)}/approval`, { token }, 10_000));
    },
    async submitRevocation(notice) {
      ok(await call('POST', '/v1/signing/revocations', notice, 10_000));
    },
  };
}
