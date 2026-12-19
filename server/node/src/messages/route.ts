// The webhook route (SPEC section 40.7): for backends that can't keep a connection open. Clikgate posts the event
// `send_request.created`, signed with the endpoint's secret, and the answer's body is what became of the message.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { SignatureVerificationError } from '../errors.js';
import { readBody, readStream, type RouteResponse } from '../signing/core/handler.js';
import { webhooks } from '../webhooks.js';

const MAX_BODY_BYTES = 4_194_304;
const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

/** The webhook route for a Fetch runtime, with `.express` and `.node` forms of the same route. */
export interface MessagesHandler {
  (request: Request): Promise<Response>;
  /** For Express and Connect: `app.post('/clikgate/messages', clikgate.messages.handler().express)`. */
  express: (request: IncomingMessage & { body?: unknown }, response: ServerResponse) => void;
  /** For a plain node:http server. */
  node: (request: IncomingMessage, response: ServerResponse) => void;
}

/** @internal */
export const refuse = (status: number, code: string, message: string, extra: Record<string, string> = {}): RouteResponse => ({
  status,
  headers: { ...JSON_HEADERS, ...extra },
  body: JSON.stringify({ error: { code, message } }),
});
/** @internal */
export const empty = (status: number): RouteResponse => ({ status, headers: { 'Cache-Control': 'no-store' }, body: '' });
/** @internal */
export const json = (value: unknown): RouteResponse => ({ status: 200, headers: { ...JSON_HEADERS }, body: JSON.stringify(value) });

const tooLarge = (): RouteResponse => refuse(413, 'request_too_large', 'The request is too large');
const broken = (): RouteResponse => refuse(500, 'internal_error', 'The messages route could not answer');

/** @internal What the route needs: the secrets, the time, and what to do with a verified event. */
export interface RouteParts {
  secrets: () => string[];
  nowSeconds: () => number;
  handle: (event: unknown) => Promise<RouteResponse>;
}

interface Head {
  method: string;
  headers: Record<string, string | string[] | undefined>;
}

function header(headers: Head['headers'], name: string): string {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return (Array.isArray(value) ? value.join(', ') : (value ?? '')).trim();
  }
  return '';
}

/** @internal Builds the three forms of the route. */
export function messagesRoute(parts: RouteParts): MessagesHandler {
  /** Everything that can be said without the body, before a byte of it is read. */
  const beforeBody = (head: Head): RouteResponse | null => {
    if (head.method.toUpperCase() !== 'POST') return refuse(405, 'method_not_allowed', 'Use POST', { Allow: 'POST' });
    if (parts.secrets().length === 0) return refuse(503, 'secret_not_set', 'No webhook secret is set on this server');
    if (header(head.headers, 'clikgate-signature') === '') return refuse(401, 'missing_signature', 'The request is not signed by Clikgate');
    return Number(header(head.headers, 'content-length') || 0) > MAX_BODY_BYTES ? tooLarge() : null;
  };
  const answer = async (head: Head, body: Uint8Array): Promise<RouteResponse> => {
    if (body.length > MAX_BODY_BYTES) return tooLarge();
    let event: unknown;
    try {
      event = webhooks.verifyAny(body, header(head.headers, 'clikgate-signature'), parts.secrets(), { now: parts.nowSeconds() });
    } catch (error) {
      const code = error instanceof SignatureVerificationError ? error.code : 'no_matching_signature';
      return code === 'invalid_payload' ? refuse(400, code, 'The body is not an event') : refuse(401, code, 'The request is not signed by Clikgate');
    }
    return parts.handle(event);
  };

  const nodeForm = (request: IncomingMessage & { body?: unknown }, response: ServerResponse, parsedBody: boolean): void => {
    void (async () => {
      let reply: RouteResponse;
      let unread = false;
      try {
        const head = { method: request.method ?? '', headers: request.headers };
        const early = beforeBody(head);
        const given = parsedBody ? request.body : undefined;
        if (early !== null) {
          reply = early;
          unread = !request.readableEnded;
        } else if (given instanceof Uint8Array) reply = await answer(head, given);
        else if (typeof given === 'string') reply = await answer(head, new TextEncoder().encode(given));
        else if (request.readableEnded || (typeof given === 'object' && given !== null && Object.keys(given).length > 0)) {
          reply = refuse(400, 'raw_body_required', 'The messages route needs the raw request body: mount it before express.json(), or use express.raw({ type: "application/json" })');
        } else {
          const body = await readBody(request, MAX_BODY_BYTES);
          unread = body === null;
          reply = body === null ? tooLarge() : await answer(head, body);
        }
      } catch {
        reply = broken();
      }
      // A request that was answered without its body being read can't share its connection with the next one
      response.writeHead(reply.status, unread ? { ...reply.headers, Connection: 'close' } : reply.headers);
      response.end(reply.body, () => {
        if (unread) request.destroy();
      });
    })();
  };

  const route = (async (request: Request): Promise<Response> => {
    let reply: RouteResponse;
    try {
      const headers: Record<string, string> = {};
      request.headers.forEach((value, name) => {
        headers[name] = value;
      });
      const head = { method: request.method, headers };
      const early = beforeBody(head);
      if (early !== null) reply = early;
      else if (request.bodyUsed) reply = refuse(400, 'raw_body_required', 'The messages route needs the raw request body: pass the request before its body is read');
      else {
        const body = await readStream(request, MAX_BODY_BYTES);
        reply = body === null ? tooLarge() : await answer(head, body);
      }
    } catch {
      reply = broken();
    }
    return new Response(reply.body === '' ? null : reply.body, { status: reply.status, headers: reply.headers });
  }) as MessagesHandler;
  route.express = (request, response) => nodeForm(request, response, true);
  route.node = (request, response) => nodeForm(request, response, false);
  return route;
}
