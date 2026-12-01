// The signing route (SPEC.md, "The signing route"): for backends that can't keep an outgoing connection, and for
// the standalone service. Clikgate posts a signing request; the route answers only when the request carries the
// organisation's request key signature (and, when a list is set, comes from an allowed address).
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Signer } from './engine.js';
import { MAX_REQUEST_BYTES, addressAllowed, checkRequestSignature, clientAddress } from './request.js';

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
    if (key.toLowerCase() === name) return Array.isArray(value) ? value.join(', ') : value;
  }
  return undefined;
};

const BASE_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

const refuse = (status: number, code: string, message: string, extra: Record<string, string> = {}): RouteResponse => ({
  status,
  headers: { ...BASE_HEADERS, ...extra },
  body: JSON.stringify({ error: { code, message } }),
});

/**
 * The route's handler. In order: only POST; a request key must be set; the body is at most 4 MiB; the address is
 * on the list (when there is one); the `Clikgate-Signature` header is the request key's signature of the body,
 * made within the last 5 minutes; the body is JSON. Then the signer decides, and the answer is 200 with its JSON,
 * whether it signed, refused or is holding the request. The body is never echoed or logged.
 */
export function routeHandler(signer: Signer): (request: RouteRequest) => Promise<RouteResponse> {
  return async (request) => {
    if (request.method.toUpperCase() !== 'POST') return refuse(405, 'method_not_allowed', 'Use POST', { Allow: 'POST' });
    const key = signer.requestKey;
    // Without a request key nobody can prove they are Clikgate, so nobody is answered
    if (key === null) return refuse(401, 'request_key_not_set', 'This signing route has no request key set');
    if (request.body.length > MAX_REQUEST_BYTES) return refuse(413, 'request_too_large', 'The request is too large');
    if (signer.allowedRanges !== null) {
      const address = clientAddress(request.remoteAddress, header(request.headers, 'x-forwarded-for'), signer.trustedProxies);
      if (!addressAllowed(address, signer.allowedRanges)) return refuse(403, 'address_not_allowed', 'Requests from this address are not accepted');
    }
    const problem = checkRequestSignature(request.body, header(request.headers, 'clikgate-signature'), key, signer.nowSeconds());
    if (problem !== null) return refuse(401, problem, 'The request is not signed with this organisation’s request key');
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(request.body));
    } catch {
      return refuse(400, 'invalid_json', 'The request body is not JSON');
    }
    try {
      const response = await signer.handle(value);
      return { status: 200, headers: { ...BASE_HEADERS }, body: JSON.stringify(response) };
    } catch {
      // The key couldn't sign (a key vault is down): say so, and Clikgate tries again
      return refuse(503, 'signing_unavailable', 'The signing service cannot sign right now', { 'Retry-After': '30' });
    }
  };
}

/** Reads a request body up to `limit` bytes. Resolves null when it is larger. */
export function readBody(request: IncomingMessage, limit: number): Promise<Uint8Array | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) over = true;
      else chunks.push(chunk);
    });
    request.on('error', reject);
    request.on('end', () => resolve(over ? null : new Uint8Array(Buffer.concat(chunks))));
  });
}

/** The route for a plain node:http server (and Express or Connect: `app.post('/clikgate/sign', nodeRoute(signer))`). */
export function nodeRoute(signer: Signer): (request: IncomingMessage, response: ServerResponse) => void {
  const handle = routeHandler(signer);
  return (request, response) => {
    void (async () => {
      let answer: RouteResponse;
      try {
        const body = await readBody(request, MAX_REQUEST_BYTES);
        answer =
          body === null
            ? refuse(413, 'request_too_large', 'The request is too large')
            : await handle({ method: request.method ?? '', headers: request.headers, body, remoteAddress: request.socket.remoteAddress });
      } catch {
        answer = refuse(500, 'internal_error', 'The signing service could not answer');
      }
      response.writeHead(answer.status, answer.headers);
      response.end(answer.body);
    })();
  };
}

/** The route for runtimes that speak the Fetch API: `(Request) => Response`. Pass the connection's address when the runtime gives one. */
export function fetchRoute(signer: Signer): (request: Request, remoteAddress?: string) => Promise<Response> {
  const handle = routeHandler(signer);
  return async (request, remoteAddress) => {
    const headers: Record<string, string> = {};
    request.headers.forEach((value, name) => {
      headers[name] = value;
    });
    // A body that says it is too large is refused before it is read
    if (Number(headers['content-length'] ?? 0) > MAX_REQUEST_BYTES) return new Response(JSON.stringify({ error: { code: 'request_too_large', message: 'The request is too large' } }), { status: 413, headers: BASE_HEADERS });
    const body = new Uint8Array(await request.arrayBuffer());
    const answer = await handle({ method: request.method, headers, body, remoteAddress });
    return new Response(answer.body, { status: answer.status, headers: answer.headers });
  };
}
