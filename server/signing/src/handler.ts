// The signing route (SPEC.md, "The signing route"): for backends that can't keep an outgoing connection, and for
// the standalone service. Clikgate posts a signing request; the route answers only when the request carries the
// organisation's request key signature (and, when a list is set, comes from an allowed address).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { SigningUnavailableError, type Signer } from './engine.js';
import { asciiLower, trimSpaces, utf8Decode } from './bytes.js';
import { MAX_REQUEST_BYTES, addressAllowed, clientAddress, isUnicodeJson } from './request.js';

/** A request to the route, whatever framework received it. */
export interface RouteRequest {
  method: string;
  /** Header names in any case. */
  headers: Record<string, string | string[] | undefined>;
  /** The exact bytes of the body. */
  body: Uint8Array;
  /** The address of the connection (`req.socket.remoteAddress`). */
  remoteAddress?: string | undefined;
}

export interface RouteResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

const header = (headers: RouteRequest['headers'], name: string): string | undefined => {
  for (const [key, value] of Object.entries(headers)) {
    if (asciiLower(key) === name) return Array.isArray(value) ? value.join(', ') : value;
  }
  return undefined;
};

const BASE_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

const refuse = (status: number, code: string, message: string, extra: Record<string, string> = {}): RouteResponse => ({
  status,
  headers: { ...BASE_HEADERS, ...extra },
  body: JSON.stringify({ error: { code, message } }),
});

const tooLarge = (): RouteResponse => refuse(413, 'request_too_large', 'The request is too large');
const NOT_SIGNED = 'The request is not signed with this organisation’s request key';

/**
 * What the route can say before it has read a body: the method, whether signing is on and whether a request key
 * is set. Returns the refusal, or null to go on.
 */
export function routePrecheck(signer: Signer | null, request: Omit<RouteRequest, 'body'>): RouteResponse | null {
  if (asciiLower(request.method) !== 'post') return refuse(405, 'method_not_allowed', 'Use POST', { Allow: 'POST' });
  // The route exists wherever the application mounted it. With signing off it says so, to every caller
  if (signer === null) return refuse(503, 'signing_off', 'Signing is off on this server: no signing keys are set');
  // Without a request key nobody can prove they are Clikgate, so nobody is answered
  if (!signer.hasRequestKey) return refuse(401, 'request_key_not_set', 'This signing route has no request key set');
  return null;
}

/** Whether the request comes from an allowed address and carries a signature at all. Returns the refusal, or null. */
function callerProblem(signer: Signer, request: Omit<RouteRequest, 'body'>): RouteResponse | null {
  if (signer.allowedRanges !== null) {
    const address = clientAddress(request.remoteAddress, header(request.headers, 'x-forwarded-for'), signer.trustedProxies);
    if (!addressAllowed(address, signer.allowedRanges)) return refuse(403, 'address_not_allowed', 'Requests from this address are not accepted');
  }
  const signature = header(request.headers, 'clikgate-signature');
  return signature === undefined || trimSpaces(signature) === '' ? refuse(401, 'missing_signature', NOT_SIGNED) : null;
}

/**
 * Everything a server can check before it reads a body, in the handler's own order: {@link routePrecheck}, the
 * address list, that a signature was sent at all, and the length the request says it has. A server runs this
 * first, so that nobody without the key can make it read four megabytes.
 */
function beforeBody(signer: Signer | null, request: Omit<RouteRequest, 'body'>, declaredLength: number): RouteResponse | null {
  const early = routePrecheck(signer, request);
  if (early !== null || signer === null) return early;
  return callerProblem(signer, request) ?? (declaredLength > MAX_REQUEST_BYTES ? tooLarge() : null);
}

/**
 * The route's handler. In order: only POST; signing is on (`503 signing_off` otherwise); a request key is set;
 * the address is on the list (when there is one); a `Clikgate-Signature` header was sent; the body is at most
 * 4 MiB; the header is the request key's signature of the body, made within 5 minutes; the body is JSON. Then the signer
 * decides, and the answer is 200 with its JSON, whether it signed, refused or is holding the request. The body
 * is never echoed or logged.
 *
 * Made with `null` (signing is off: no keys) the handler answers every POST `503 signing_off`, so an application
 * can mount the route whether or not keys are set.
 */
export function routeHandler(signer: Signer | null): (request: RouteRequest) => Promise<RouteResponse> {
  return async (request) => {
    const early = routePrecheck(signer, request);
    if (early !== null || signer === null) return early as RouteResponse;
    const caller = callerProblem(signer, request);
    if (caller !== null) return caller;
    if (request.body.length > MAX_REQUEST_BYTES) return tooLarge();
    const problem = signer.routeSignatureProblem(request.body, header(request.headers, 'clikgate-signature'));
    if (problem !== null) return refuse(401, problem, NOT_SIGNED);
    let value: unknown;
    try {
      // Strict UTF-8, with a byte order mark kept: a body that starts with one is not JSON, and doesn't parse
      const text = utf8Decode(request.body);
      if (text === null) return refuse(400, 'invalid_json', 'The request body is not JSON');
      value = JSON.parse(text);
    } catch {
      return refuse(400, 'invalid_json', 'The request body is not JSON');
    }
    // A text that isn't valid Unicode (an escape for half of a pair) is not JSON that every reader accepts
    if (!isUnicodeJson(value)) return refuse(400, 'invalid_json', 'The request body is not JSON');
    try {
      const response = await signer.handle(value);
      return { status: 200, headers: { ...BASE_HEADERS }, body: JSON.stringify(response) };
    } catch (error) {
      // The key couldn't sign (a key vault is down): say so, and Clikgate tries again
      if (error instanceof SigningUnavailableError) return refuse(503, 'signing_unavailable', 'The signing service cannot sign right now', { 'Retry-After': '30' });
      // Anything else is a fault of this server, and is reported as one: nothing here is a reason to try for ever
      const id = typeof value === 'object' && value !== null && typeof (value as { id?: unknown }).id === 'string' ? (/^[A-Za-z0-9_-]{1,64}$/.exec((value as { id: string }).id)?.[0] ?? '') : '';
      signer.logger.error('Clikgate signing: a request could not be decided because of an internal error', { code: 'signing_internal_error', request_id: id });
      return refuse(500, 'internal_error', 'The signing service could not answer');
    }
  };
}

/** Reads a request body up to `limit` bytes. Resolves null as soon as it is larger, without reading the rest. */
export function readBody(request: IncomingMessage, limit: number): Promise<Uint8Array | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (value: Uint8Array | null): void => {
      if (done) return;
      done = true;
      resolve(value);
    };
    request.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        // Nothing more is kept or waited for
        request.pause();
        finish(null);
      } else chunks.push(chunk);
    });
    request.on('error', (error) => {
      if (!done) reject(error);
    });
    request.on('end', () => finish(new Uint8Array(Buffer.concat(chunks))));
  });
}

/** The route for a plain node:http server (and Express or Connect: `app.post('/clikgate/sign', nodeRoute(signer))`). */
export function nodeRoute(signer: Signer | null): (request: IncomingMessage, response: ServerResponse) => void {
  const handle = routeHandler(signer);
  return (request, response) => {
    void (async () => {
      let answer: RouteResponse;
      let unread = false;
      try {
        const head = { method: request.method ?? '', headers: request.headers, remoteAddress: request.socket.remoteAddress };
        // Everything that can be said without the body is said before a byte of it is read
        const early = beforeBody(signer, head, Number(request.headers['content-length'] ?? 0));
        if (early !== null) {
          answer = early;
          unread = true;
        } else {
          const body = await readBody(request, MAX_REQUEST_BYTES);
          if (body === null) {
            answer = tooLarge();
            unread = true;
          } else answer = await handle({ ...head, body });
        }
      } catch {
        answer = refuse(500, 'internal_error', 'The signing service could not answer');
      }
      // A request that was answered without its body being read can't share its connection with the next one
      response.writeHead(answer.status, unread ? { ...answer.headers, Connection: 'close' } : answer.headers);
      response.end(answer.body, () => {
        if (unread) request.destroy();
      });
    })();
  };
}

/** Reads the body of a Fetch API request up to `limit` bytes; null when it is larger. */
export async function readStream(request: Request, limit: number): Promise<Uint8Array | null> {
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** The route for runtimes that speak the Fetch API: `(Request) => Response`. Pass the connection's address when the runtime gives one. */
export function fetchRoute(signer: Signer | null): (request: Request, remoteAddress?: string) => Promise<Response> {
  const handle = routeHandler(signer);
  return async (request, remoteAddress) => {
    const headers: Record<string, string> = {};
    request.headers.forEach((value, name) => {
      headers[name] = value;
    });
    const head = { method: request.method, headers, remoteAddress };
    const early = beforeBody(signer, head, Number(headers['content-length'] ?? 0));
    if (early !== null) return new Response(early.body, { status: early.status, headers: early.headers });
    // A body that doesn't say how large it is is read up to the limit, and no further
    const body = await readStream(request, MAX_REQUEST_BYTES);
    const answer = body === null ? tooLarge() : await handle({ ...head, body });
    return new Response(answer.body, { status: answer.status, headers: answer.headers });
  };
}
