// One call to a provider. A connection of its own for each: a kept one may be closed by the other side just as a message
// is written to it, and then nobody can tell whether it was sent.
import * as http from 'node:http';
import * as https from 'node:https';
import type { Socket } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { resolveProxy, tunnel } from '../transport.js';

const MAX_ANSWER_BYTES = 1_048_576;

/** @internal */
export interface Ask {
  method: 'POST';
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

/** @internal Header names are lowercase. */
export interface Answer {
  status: number;
  headers: Record<string, string>;
  text: string;
}

/**
 * @internal Why there is no answer. `not_connected`: nothing can have been sent. `lost` and `timeout`: the connection was
 * made, so the provider may have the message. It never holds a cause: that can name a host with a password in it.
 */
export class NoAnswer extends Error {
  readonly kind: 'not_connected' | 'lost' | 'timeout';
  constructor(kind: 'not_connected' | 'lost' | 'timeout') {
    super(`No answer: ${kind}`);
    this.name = 'NoAnswer';
    this.kind = kind;
  }
}

/** @internal */
export type Exchange = (ask: Ask) => Promise<Answer>;

/** @internal */
export const exchange: Exchange = (ask) =>
  new Promise<Answer>((resolve, reject) => {
    const target = new URL(ask.url);
    const secure = target.protocol === 'https:';
    const body = Buffer.from(ask.body, 'utf8');
    let connected = false;
    let settled = false;
    let active: http.ClientRequest | null = null;
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finish();
      active?.destroy();
    };
    const fail = (timedOut: boolean): void => settle(() => reject(new NoAnswer(!connected ? 'not_connected' : timedOut ? 'timeout' : 'lost')));
    const timer = setTimeout(() => fail(true), ask.timeoutMs);

    const send = (tunnelled?: TLSSocket): void => {
      if (settled) {
        tunnelled?.destroy();
        return;
      }
      const options: https.RequestOptions = {
        method: ask.method,
        host: target.hostname.replace(/^\[|\]$/g, ''),
        port: target.port || (secure ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        headers: { ...ask.headers, 'content-length': String(body.byteLength), connection: 'close' },
        agent: false,
      };
      if (tunnelled !== undefined) {
        connected = true;
        options.createConnection = () => tunnelled;
      }
      const request = (secure && tunnelled === undefined ? https : http).request(options, (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_ANSWER_BYTES) fail(false);
          else chunks.push(chunk);
        });
        response.on('end', () => {
          const headers: Record<string, string> = {};
          for (const [name, value] of Object.entries(response.headers)) if (value !== undefined) headers[name] = Array.isArray(value) ? value.join(', ') : value;
          settle(() => resolve({ status: response.statusCode ?? 0, headers, text: Buffer.concat(chunks).toString('utf8') }));
        });
        response.on('error', () => fail(false));
        response.on('aborted', () => fail(false));
      });
      active = request;
      request.on('error', () => fail(false));
      if (tunnelled !== undefined) {
        request.end(body);
        return;
      }
      // Nothing is written before the connection is there, so that "not connected" is certain
      request.once('socket', (socket: Socket) => {
        socket.once(secure ? 'secureConnect' : 'connect', () => {
          if (settled) return;
          connected = true;
          request.end(body);
        });
      });
    };

    const proxy = secure ? resolveProxy(target, undefined) : null;
    if (proxy === null) send();
    else tunnel(proxy, target, ask.timeoutMs).then(send, () => fail(false));
  });
