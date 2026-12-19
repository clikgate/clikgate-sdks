// What happens to one send request (SPEC section 40.5), whichever way it came in. Nothing here writes a customer ID,
// a contact, a value, content or an application's error message anywhere: a line has the request's ID, its channel and
// a code.
import { randomBytes } from 'node:crypto';
import { ClikgateError } from '../errors.js';
import type { Clock } from '../http.js';
import type { Logger } from '../logger.js';
import type { Rules } from '../signing/core/rules-file.js';
import { refusedContent } from './content.js';
import { Filler } from './fill.js';
import { noteOf } from './note.js';
import { isOutcome, wireOutcome, type WireOutcome } from './outcomes.js';
import { contentParts, filledContent, readRequest, requestId, toMessage, type SendRequest } from './request.js';
import type { ContactFunction, MessageChannel, MessageValues, SendFunction, ValuesFunction } from './types.js';

/** How long `onContact` may take, in milliseconds. */
const CONTACT_TIMEOUT_MS = 10_000;
/** How many started requests a process remembers. */
const MAX_STARTED = 10_000;

/** @internal The answer to a request; `nothing` when there is none to give. */
export type Handled = { kind: 'outcome'; outcome: WireOutcome } | { kind: 'nothing' } | { kind: 'start_refused' };

/** @internal What handling needs from the client. */
export interface HandlerDeps {
  livemode: boolean;
  clock: Clock;
  logger: Logger;
  valuesTimeoutMs: number;
  sendTimeoutMs: number;
  /** The text rules in use; null when signing is off or automatic. Rejects when they can't be read now. */
  rules(): Promise<Rules | null>;
  start(id: string, leaseId: string, attemptId: string): Promise<void>;
}

const answer = (outcome: WireOutcome): Handled => ({ kind: 'outcome', outcome });
const NOTHING: Handled = { kind: 'nothing' };
const INTERNAL: WireOutcome = { status: 'failed', code: 'internal' };
const AGAIN: WireOutcome = { status: 'retry', code: 'internal' };

type Called<T> = { ok: true; value: T } | { ok: false; why: string };

/** The class of what an application threw: its message can hold an address. */
function className(error: unknown): string {
  const name = typeof error === 'object' && error !== null ? (error.constructor as { name?: unknown } | undefined)?.name : typeof error;
  return typeof name === 'string' && /^[A-Za-z0-9_$]{1,60}$/.test(name) ? name : 'Error';
}

/** Calls a function of the application, which may take `limit` milliseconds. Never throws. */
async function call<T>(fn: () => T | Promise<T>, limit: number): Promise<Called<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<Called<T>>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, why: `took longer than ${limit} ms` }), limit);
  });
  const done = (async (): Promise<Called<T>> => {
    try {
      return { ok: true, value: await fn() };
    } catch (error) {
      return { ok: false, why: `threw ${className(error)}` };
    }
  })();
  try {
    return await Promise.race([done, slow]);
  } finally {
    clearTimeout(timer);
  }
}

/** @internal The functions the application set, and the requests this process has dealt with. */
export class RequestHandler {
  values: ValuesFunction | null = null;
  contact: ContactFunction | null = null;
  readonly senders = new Map<MessageChannel, SendFunction>();
  readonly #deps: HandlerDeps;
  readonly #inHand = new Set<string>();
  /** The newest requests this process started, oldest first. */
  readonly #started = new Set<string>();

  constructor(deps: HandlerDeps) {
    this.#deps = deps;
  }

  #log(level: 'warn' | 'error', code: string, text: string, request: { id: string; channel?: string }): void {
    try {
      this.#deps.logger[level](`Clikgate messages: ${text}`, { code, request_id: shownId(request.id), ...(request.channel === undefined ? {} : { channel: request.channel }) });
    } catch {
      // a broken logger must not break a send
    }
  }

  /** The wire form of what a function returned; a code that isn't one is `failed`, `internal`. */
  #outcome(value: { status: string; code?: unknown }, request: SendRequest): WireOutcome {
    const wire = wireOutcome(value);
    if (wire !== null) return wire;
    this.#log('warn', 'messages_invalid_outcome', `an outcome of ${shownId(request.id)} has a code that isn't one of its status; it is sent as failed, internal`, request);
    return INTERNAL;
  }

  /**
   * Handles one request. Never throws. Each handling is an attempt of its own, and its answer says which: only the attempt
   * that started a request may give it back.
   */
  async handle(leaseId: string, value: unknown): Promise<Handled> {
    const attemptId = newAttemptId();
    const handled = await this.#handle(leaseId, attemptId, value);
    return handled.kind === 'outcome' ? answer({ ...handled.outcome, attempt_id: attemptId }) : handled;
  }

  async #handle(leaseId: string, attemptId: string, value: unknown): Promise<Handled> {
    const id = requestId(value);
    if (id === null) return NOTHING;
    const request = readRequest(value);
    if (request === null) return answer(INTERNAL);
    if (request.livemode !== this.#deps.livemode) return answer({ status: 'failed', code: 'not_configured' });
    if (this.#expired(request) || this.#inHand.has(id) || this.#started.has(id)) return NOTHING;
    this.#inHand.add(id);
    try {
      return await this.#send(leaseId, attemptId, request);
    } catch {
      // Nothing above throws; should it, it was before the send function (which is guarded by itself)
      this.#log('error', 'messages_send_failed', `${shownId(request.id)} could not be handled`, request);
      return answer(INTERNAL);
    } finally {
      this.#inHand.delete(id);
    }
  }

  #expired(request: SendRequest): boolean {
    return this.#deps.clock.now() >= request.expiresMs;
  }

  async #send(leaseId: string, attemptId: string, request: SendRequest): Promise<Handled> {
    const send = this.senders.get(request.channel);
    if (send === undefined) return answer({ status: 'failed', code: 'not_configured' });

    let rules: Rules | null;
    try {
      rules = await this.#deps.rules();
    } catch {
      return answer(AGAIN);
    }
    if (rules !== null) {
      const refused = refusedContent(rules, contentParts(request), request.variables, request.style);
      if (refused !== null) return answer({ status: 'failed', code: refused });
    }

    const { customerId, channel } = request;
    const needed = request.variables.filter((item) => item.source === 'server').map((item) => item.name);
    let values: MessageValues | null | undefined;
    let failed = false;
    const onValues = this.values;
    if (needed.length > 0 && onValues !== null) {
      const called = await call(() => onValues({ customerId, needed: [...needed], channel }), this.#deps.valuesTimeoutMs);
      if (called.ok) values = called.value;
      else {
        failed = true;
        this.#log('warn', 'messages_values_failed', `onValues ${called.why} for ${shownId(request.id)}; fallbacks are used`, request);
      }
    }
    const filler = new Filler(request.variables, values, request.style);
    const content = filledContent(request, filler);
    if (filler.missing.length > 0) {
      return answer(failed && filler.missing.some((name) => needed.includes(name)) ? { status: 'retry', code: 'values_unavailable' } : { status: 'skipped', code: 'missing_variable' });
    }

    let contact: unknown = null;
    const onContact = this.contact;
    if (onContact !== null) {
      const called = await call(() => onContact({ customerId, channel }), CONTACT_TIMEOUT_MS);
      if (!called.ok) {
        this.#log('warn', 'messages_contact_failed', `onContact ${called.why} for ${shownId(request.id)}`, request);
        return answer(AGAIN);
      }
      contact = called.value;
      if (contact === undefined || contact === null || contact === '' || (Array.isArray(contact) && contact.length === 0)) return answer({ status: 'skipped', code: 'no_contact' });
      if (isOutcome(contact)) return answer(this.#outcome(contact, request));
    }

    if (this.#expired(request)) return NOTHING;
    try {
      await this.#deps.start(request.id, leaseId, attemptId);
    } catch (error) {
      const status = error instanceof ClikgateError ? error.httpStatus : null;
      if (status === 409) return NOTHING;
      // Whether Clikgate took it isn't known: nothing is sent, and it is offered again
      if (status === null || status === 429 || status >= 500) return answer(AGAIN);
      this.#log('error', 'messages_start_failed', `Clikgate refused the start of ${shownId(request.id)} (${(error as ClikgateError).code}); it was not sent`, request);
      return { kind: 'start_refused' };
    }
    this.#remember(request.id);

    const message = toMessage(request, contact, content);
    const called = await call(() => send(message as never), this.#deps.sendTimeoutMs);
    if (!called.ok) {
      // The provider may have taken it: never a second try
      this.#log('error', 'messages_send_failed', `the ${channel} send function ${called.why} for ${shownId(request.id)}`, request);
      return answer(INTERNAL);
    }
    // What many mail functions return when they couldn't send
    if (called.value === false) {
      this.#log('error', 'messages_send_failed', `the ${channel} send function returned false for ${shownId(request.id)}`, request);
      return answer(INTERNAL);
    }
    const outcome: WireOutcome = isOutcome(called.value) ? this.#outcome(called.value, request) : { status: 'accepted' };
    // A connector's note: the provider's status and code, never its text
    const note = noteOf(called.value);
    if (note !== null && outcome.status !== 'accepted') this.#log('warn', 'messages_provider_answer', `${shownId(request.id)} is ${outcome.status}${outcome.code === undefined ? '' : `, ${outcome.code}`} (${note})`, request);
    if (outcome.status === 'retry') this.#started.delete(request.id);
    return answer(outcome);
  }

  #remember(id: string): void {
    this.#started.add(id);
    if (this.#started.size > MAX_STARTED) this.#started.delete(this.#started.values().next().value as string);
  }
}

/** @internal 32 lower-case hex digits from the system's secure random source. */
export const newAttemptId = (): string => randomBytes(16).toString('hex');

/** A request's ID as it may be logged: an ID, or nothing. */
export const shownId = (id: string): string => (/^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : '(unreadable)');
