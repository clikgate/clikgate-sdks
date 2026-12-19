// The outgoing connection for messages (SPEC section 40.6): the shared loop asks Clikgate for send requests, and each is
// handed out as soon as it is here. A slow provider holds up its own request only.
import { randomBytes } from 'node:crypto';
import { ClikgateError, NetworkError } from '../errors.js';
import type { Clock } from '../http.js';
import type { Logger } from '../logger.js';
import { readLeaseAnswer } from '../signing/core/api.js';
import { LeaseLoop, type LeaseTurns } from '../signing/core/lease.js';
import type { MessageChannel } from './types.js';

const WAIT_SECONDS = 25;
/** How often the server says again which variables it fills, in milliseconds. */
const DECLARE_EVERY_MS = 12 * 3600 * 1000;

/** @internal What the connection needs from the client. */
export interface ConnectionDeps {
  clock: Clock;
  logger: Logger;
  concurrency: number;
  channels(): MessageChannel[];
  declare(workerId: string): Promise<void>;
  /** One long poll: the text of the answer. */
  lease(body: Record<string, unknown>, timeoutMs: number): Promise<string>;
  handle(leaseId: string, request: unknown): Promise<void>;
}

/** @internal */
export class MessagesConnection implements LeaseTurns {
  /** A random name for this connection, so Clikgate can tell servers apart. Not a secret. */
  readonly workerId = randomBytes(16).toString('hex');
  readonly #deps: ConnectionDeps;
  readonly #loop: LeaseLoop;
  readonly #places = new Set<Promise<void>>();
  #declareDue = true;
  #declaredAt = 0;
  #opened = false;
  #closed = false;
  #refusal: string | null = null;

  constructor(deps: ConnectionDeps) {
    this.#deps = deps;
    this.#loop = new LeaseLoop(this);
  }

  start(): void {
    if (!this.#closed) this.#loop.start();
  }

  /** Stops asking. Requests in hand go on. */
  stop(): void {
    this.#closed = true;
    void this.#loop.stop();
  }

  /** The variables or channels changed: the next turn says so. */
  changed(): void {
    this.#declareDue = true;
  }

  /** One turn: declares when it is due, waits for a free place, asks, and hands out what came back. */
  async turn(): Promise<number> {
    if (this.#declareDue || this.#deps.clock.now() - this.#declaredAt >= DECLARE_EVERY_MS) await this.#declare();
    while (this.#places.size >= this.#deps.concurrency) await Promise.race(this.#places);
    if (this.#closed) return 0;
    const free = this.#deps.concurrency - this.#places.size;
    const text = await this.#deps.lease({ protocol: 1, worker_id: this.workerId, wait_seconds: WAIT_SECONDS, max_requests: free, channels: this.#deps.channels() }, (WAIT_SECONDS + 10) * 1000);
    const answer = readLeaseAnswer(text, free);
    if (answer === null) throw new NetworkError({ message: 'The answer could not be read.', code: 'invalid_response' });
    this.#refusal = null;
    if (!this.#opened) {
      this.#opened = true;
      this.#deps.logger.info?.('Clikgate messages: connected; send requests come in over the outgoing connection', { code: 'messages_on' });
    }
    // An answer that came after close() isn't used: its requests are offered again
    if (this.#closed) return 0;
    for (const leased of answer.requests) {
      const handled = this.#deps.handle(leased.lease_id, leased.request).catch(() => undefined);
      const place = handled.then(() => {
        this.#places.delete(place);
      });
      this.#places.add(place);
    }
    return answer.requests.length;
  }

  async #declare(): Promise<void> {
    this.#declareDue = false;
    try {
      await this.#deps.declare(this.workerId);
    } catch (error) {
      const status = this.statusOf(error);
      if (status === null || status === 401 || status === 403 || status === 429 || status >= 500) {
        this.#declareDue = true;
        throw error;
      }
      this.#deps.logger.warn(`Clikgate messages: Clikgate didn't take this server's variables (${(error as ClikgateError).code}). Messages are still sent; it is tried again in 12 hours`, { code: 'messages_declare_failed' });
    }
    this.#declaredAt = this.#deps.clock.now();
  }

  // What the loop asks for (LeaseTurns)

  statusOf(error: unknown): number | null {
    return error instanceof ClikgateError ? error.httpStatus : null;
  }

  refused(error: unknown): void {
    const off = error instanceof ClikgateError && error.code === 'flows_sending_off';
    const refusal = off ? 'messages_sending_off' : 'messages_connection_refused';
    if (this.#refusal === refusal) return;
    this.#refusal = refusal;
    if (off) this.#deps.logger.warn('Clikgate messages: sending by flows is switched off for this organisation. The connection waits and asks again once a minute', { code: refusal });
    else this.#deps.logger.error('Clikgate messages: Clikgate refused the API key for the messages connection. It needs the scope messages:send. The connection waits until the key works', { code: refusal });
  }

  unreachable(): void {
    this.#deps.logger.warn("Clikgate messages: Clikgate can't be reached. No messages come in; trying again", { code: 'messages_connection_failed' });
  }
}
