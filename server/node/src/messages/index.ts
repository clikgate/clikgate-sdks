// Messages your own server sends: `clikgate.messages`. A flow's email, SMS or push step asks this server to send; the
// SDK takes the request in, fills your variables here, finds the contact here, calls your send function and answers with
// a fixed word. An address, a phone number, a name or a filled value never goes to Clikgate.
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import type { Core } from '../core.js';
import { ClikgateError, ConfigurationError, InvalidRequestError, localError } from '../errors.js';
import { encodePathSegment, requireId, type RequestOptions } from '../http.js';
import { asObject, atIndex, timeWire } from '../installations.js';
import type { DomainPattern } from '../signing/core/address.js';
import type { RouteResponse } from '../signing/core/handler.js';
import type { Rules } from '../signing/core/rules-file.js';
import { VERSION } from '../version.js';
import { MessagesConnection } from './connection.js';
import { fill as fillContent, isStyle } from './fill.js';
import { newAttemptId, RequestHandler, shownId, type Handled } from './handle.js';
import { CODES, wireOutcome, type SendOutcome, type WireOutcome } from './outcomes.js';
import { CHANNELS, isChannel } from './request.js';
import { empty, json, messagesRoute, refuse, type MessagesHandler } from './route.js';
import type {
  ContactFunction,
  DeliveryReport,
  FillOptions,
  FillVariable,
  MessageChannel,
  MessageValues,
  MessageVariable,
  MessagesOptions,
  OptOutItem,
  OptOutStatus,
  ReportResult,
  SendFunction,
  SendRequestState,
  StartedRequest,
  SendServer,
  ValuesFunction,
  VariableStyle,
} from './types.js';

const MAX_VARIABLES = 200;
const MAX_ITEMS = 500;
const MAX_LINK_RULES = 200;
const MAX_NAME = 41;
const MAX_DESCRIPTION = 120;
/** The most a lease answer may hold, in bytes. */
const MAX_LEASE_BYTES = 8_388_608;
/** Clikgate waits 10 seconds for the webhook route: an answer that took longer than this is also sent through the API. */
const LATE_ANSWER_MS = 8000;
const VARIABLE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const OPTION_NAMES = new Set(['variableStyle', 'valuesTimeout', 'sendTimeout', 'concurrency']);

const invalid = (message: string): ConfigurationError => new ConfigurationError({ message, code: 'invalid_option', param: 'messages' });

function number(options: MessagesOptions, name: 'valuesTimeout' | 'sendTimeout' | 'concurrency', def: number, max: number, whole: boolean): number {
  const value = options[name];
  if (value === undefined) return def;
  if (typeof value !== 'number' || !(value > 0) || value > max || (whole && !Number.isInteger(value))) throw invalid(`messages.${name} must be ${whole ? `a whole number from 1 to ${max}` : `more than 0 and at most ${max}`}.`);
  return value;
}

/** Domains of the signing settings as they are written there, the first 200. */
const patterns = (items: readonly DomainPattern[]): string[] => items.slice(0, MAX_LINK_RULES).map((item) => (item.subdomains ? `*.${item.host}` : item.host));

const ATTEMPT_ID = /^[0-9a-f]{32}$/;

/** The `attempt_id` an application gives, or null. */
function readAttemptId(value: string | null | undefined): string | null {
  if (value == null) return null;
  if (typeof value !== 'string' || !ATTEMPT_ID.test(value)) throw localError('invalid_argument', 'attemptId must be 32 lower-case hex digits.', 'attempt_id');
  return value;
}

const cut = (text: string, max: number): string => (text.length <= max ? text : Array.from(text).slice(0, max).join(''));

function requireChannel(channel: unknown): MessageChannel {
  if (!isChannel(channel)) throw localError('invalid_channel', "The channel must be 'email', 'sms' or 'push'.", 'channel');
  return channel;
}

function checkCount(items: unknown, param: string): void {
  if (!Array.isArray(items) || items.length === 0) throw localError('batch_empty', 'Send at least one item.', param);
  if (items.length > MAX_ITEMS) throw localError('batch_too_large', `Send at most ${MAX_ITEMS} items at a time.`, param);
}

/** @internal What the client hands to messages, next to its core. */
export interface MessagesDeps {
  livemode: boolean;
  /** The text rules of message signing; null when it is off or in automatic mode. */
  rules(): Promise<Rules | null>;
}

/**
 * Messages your own server sends for a flow: `clikgate.messages` (scope `messages:send`).
 *
 * @example
 * import { Clikgate, outcome } from '@clikgate/node';
 * const clikgate = new Clikgate();
 * clikgate.messages.setVariables([{ name: 'first_name', description: "The customer's first name" }]);
 * clikgate.messages.onValues(async ({ customerId }) => ({ first_name: (await db.customer(customerId)).firstName }));
 * clikgate.messages.onContact(async ({ customerId }) => (await db.customer(customerId)).email);
 * clikgate.messages.onSend('email', async (message) => {
 *   const answer = await mailer.send({ to: message.contact, subject: message.email.subject, html: message.email.html, headers: message.email.headers });
 *   if (answer.status === 429) return outcome.retry('rate_limited');
 * });
 * clikgate.messages.connect();
 */
export class Messages {
  readonly #core: Core;
  readonly #style: VariableStyle;
  readonly #concurrency: number;
  readonly #handler: RequestHandler;
  /** Everything that is being handled, whichever way it came in. */
  readonly #busy = new Set<Promise<unknown>>();
  readonly #rules: () => Promise<Rules | null>;
  #workerId: string | null = null;
  #variables: Array<{ name: string; description?: string }> = [];
  #connection: MessagesConnection | null = null;
  #closed = false;

  /** @internal Made by the client. */
  constructor(options: MessagesOptions | undefined, core: Core, deps: MessagesDeps) {
    const given = options ?? {};
    if (typeof given !== 'object' || Array.isArray(given)) throw invalid('messages must be an object of options.');
    for (const name of Object.keys(given)) if (!OPTION_NAMES.has(name)) throw invalid(`Unknown messages option "${name}". Known: ${[...OPTION_NAMES].join(', ')}.`);
    const style = given.variableStyle ?? '{{ }}';
    if (!isStyle(style)) throw invalid("messages.variableStyle must be '{{ }}', '{ }', '*| |*' or '% %'.");
    this.#style = style;
    this.#concurrency = number(given, 'concurrency', 5, 20, true);
    this.#core = core;
    this.#rules = () => deps.rules();
    this.#handler = new RequestHandler({
      livemode: deps.livemode,
      clock: core.clock,
      logger: core.logger,
      valuesTimeoutMs: number(given, 'valuesTimeout', 2000, 30_000, false),
      sendTimeoutMs: number(given, 'sendTimeout', 60_000, 600_000, false),
      rules: this.#rules,
      start: async (id, leaseId, attemptId) => {
        // One fresh attempt_id for this handling, and the same one in the retries of this call: a lease is started by one attempt only.
        // The answer's status is all that counts here, so a body nobody can read doesn't undo a start
        await this.#core.requester.send({ method: 'POST', path: `/v1/send-requests/${encodePathSegment(id)}/start`, body: { lease_id: leaseId, attempt_id: attemptId } });
      },
    });
  }

  // YOUR FUNCTIONS

  /**
   * The variables this server fills, so your team can use them in messages: names and what they are, never a value.
   * `connect()` tells Clikgate; with the webhook route alone, call `declare()` once per deployment.
   *
   * @example
   * clikgate.messages.setVariables([{ name: 'first_name', description: "The customer's first name" }]);
   */
  setVariables(variables: readonly MessageVariable[]): this {
    if (!Array.isArray(variables) || variables.length > MAX_VARIABLES) throw localError('invalid_argument', `Give a list of at most ${MAX_VARIABLES} variables.`, 'variables');
    this.#variables = variables.map((item) => {
      const given = asObject(item);
      if (given === null || typeof given.name !== 'string' || given.name === '' || (given.description != null && typeof given.description !== 'string')) {
        throw localError('invalid_argument', 'Each variable needs a name; its description is a text.', 'variables');
      }
      // Nothing but the two: a value next to them must never leave this server
      const description = given.description as string | null | undefined;
      return { name: cut(given.name, MAX_NAME), ...(description == null || description === '' ? {} : { description: cut(description, MAX_DESCRIPTION) }) };
    });
    this.#connection?.changed();
    return this;
  }

  /**
   * Gives the values of the variables a message needs, by name. It may take 2 seconds (`valuesTimeout`). A name that is
   * missing takes the fallback your team wrote; without one, the message isn't sent.
   *
   * @example
   * clikgate.messages.onValues(async ({ customerId, needed }) => ({ first_name: user.firstName, unsubscribe_url: stopLink(customerId) }));
   */
  onValues(fn: ValuesFunction): this {
    this.#handler.values = checkFunction(fn);
    return this;
  }

  /**
   * Finds where the message goes: what it returns is `message.contact` in your send function. Optional: your send
   * function can look it up itself with `message.customerId`.
   *
   * @example
   * clikgate.messages.onContact(async ({ customerId, channel }) => (channel === 'email' ? user.email : user.phone));
   */
  onContact(fn: ContactFunction): this {
    this.#handler.contact = checkFunction(fn);
    return this;
  }

  /**
   * Your send function for a channel: it sends one message through your provider, and returns an `outcome` or nothing
   * for `accepted`. Return `outcome.retry(…)` only when it is certain that nothing was sent. Returning `false` or throwing means `failed`.
   *
   * @example
   * clikgate.messages.onSend('sms', async (message) => { await sms.send(message.contact, message.sms.text); });
   */
  onSend<C extends MessageChannel>(channel: C, fn: SendFunction<C>): this {
    const isNew = !this.#handler.senders.has(requireChannel(channel));
    this.#handler.senders.set(channel, checkFunction(fn) as SendFunction);
    if (isNew) this.#connection?.changed();
    return this;
  }

  // THE CONNECTION

  /**
   * Opens the outgoing connection: this server asks Clikgate for messages to send. No route and no open port. Several
   * servers can connect; each message goes to one of them. It runs in the background and doesn't keep a process alive
   * by itself. Calling it again does nothing.
   */
  connect(): void {
    if (this.#connection !== null && !this.#closed) return;
    if (this.#closed) throw localError('client_closed', 'This Clikgate client is closed.');
    if (this.#handler.senders.size === 0) {
      throw new ConfigurationError({ message: "Nothing to send with: set a send function first, with clikgate.messages.onSend('email', …).", code: 'messages_no_sender', param: 'messages' });
    }
    this.#connection = this.#connect();
    this.#connection.start();
  }

  #connect(): MessagesConnection {
    return new MessagesConnection({
      clock: this.#core.clock,
      logger: this.#core.logger,
      concurrency: this.#concurrency,
      channels: () => this.#channels(),
      declare: async (workerId) => {
        await this.#declare(workerId, { maxRetries: 0 }, true);
      },
      lease: async (body, timeoutMs) => {
        // One attempt, never longer than it asked to wait and a little more, and it never keeps the process alive
        const { body: answer } = await this.#core.requester.send({ method: 'POST', path: '/v1/send-requests/lease', body, maxRetries: 0, timeout: timeoutMs, maxBytes: MAX_LEASE_BYTES, unref: true });
        return new TextDecoder().decode(answer);
      },
      handle: (leaseId, request) => this.#track(this.#handleLeased(leaseId, request)),
    });
  }

  /** @internal One turn of the connection, and the requests it brought handled (tests). */
  async pollOnce(): Promise<number> {
    this.#connection ??= this.#connect();
    const given = await this.#connection.turn();
    await Promise.all(this.#busy);
    return given;
  }

  #track<T>(work: Promise<T>): Promise<T> {
    const entry = work.finally(() => this.#busy.delete(entry));
    entry.catch(() => undefined);
    this.#busy.add(entry);
    return entry;
  }

  async #handleLeased(leaseId: string, request: unknown): Promise<void> {
    const handled = await this.#handler.handle(leaseId, request);
    if (handled.kind === 'outcome') await this.#sendResult((request as { id: string }).id, leaseId, handled.outcome);
  }

  /** Sends what became of a request. Never throws. */
  async #sendResult(id: string, leaseId: string, outcome: WireOutcome): Promise<void> {
    const { logger, requester } = this.#core;
    try {
      await requester.send({ method: 'POST', path: `/v1/send-requests/${encodePathSegment(id)}/result`, body: { lease_id: leaseId, ...outcome } });
    } catch (error) {
      const code = error instanceof ClikgateError ? error.code : 'error';
      const about = { request_id: shownId(id) };
      if (error instanceof ClikgateError && error.httpStatus === 409) logger.debug?.(`Clikgate messages: the result of ${shownId(id)} wasn't needed (${code})`, { code: 'messages_result_not_needed', ...about });
      else logger.error(`Clikgate messages: the result of ${shownId(id)} (${outcome.status}) could not be sent (${code})`, { code: 'messages_result_failed', ...about });
    }
  }

  #channels(): MessageChannel[] {
    return CHANNELS.filter((channel) => this.#handler.senders.has(channel));
  }

  /**
   * Tells Clikgate which variables this server fills, how they are written and which channels it sends. `connect()`
   * does this by itself.
   */
  async declare(requestOptions: RequestOptions = {}): Promise<SendServer> {
    this.#workerId ??= randomBytes(16).toString('hex');
    return this.#declare(this.#connection?.workerId ?? this.#workerId, requestOptions, false);
  }

  async #declare(workerId: string, requestOptions: RequestOptions, unref: boolean): Promise<SendServer> {
    // When the settings can't be read now, nothing is declared: half of a declaration would clear the other half
    const rules = await this.#rules();
    const body = {
      protocol: 1,
      worker_id: workerId,
      sdk: { name: 'node', version: VERSION },
      variable_style: this.#style,
      channels: this.#channels(),
      variables: this.#variables,
      // The hosts this server sends links to, so that Clikgate refuses others when the flow is published
      ...(rules === null ? {} : { link_rules: { domains: patterns(rules.web.domains), link_domains: patterns(rules.web.linkDomains) } }),
    };
    const { data } = await this.#core.requester.request<SendServer>({ method: 'POST', path: '/v1/send-requests/server', body, ...requestOptions, ...(unref ? { unref: true } : {}) });
    const refused: unknown = data?.variables?.refused;
    if (Array.isArray(refused) && refused.length > 0) {
      const shown = refused.slice(0, 20).map((item) => {
        const given = asObject(item) ?? {};
        const code = typeof given.code === 'string' && /^[a-z0-9_]{1,60}$/.test(given.code) ? given.code : 'refused';
        // A name that isn't one can be anything, an address included
        return `${typeof given.name === 'string' && VARIABLE_NAME.test(given.name) ? given.name : '(not a name)'}: ${code}`;
      });
      this.#core.logger.warn(`Clikgate messages: ${refused.length} of the variables weren't taken (${shown.join(', ')})`, { code: 'messages_variable_refused' });
    }
    return data;
  }

  // THE WEBHOOK ROUTE

  /**
   * The webhook route, for backends that can't keep a connection open (serverless). Add a webhook endpoint for
   * `send_request.created` with this address; its secret is `secret`, or `CLIKGATE_WEBHOOK_SECRET`. A Fetch handler, with
   * `.express` and `.node`. Clikgate waits 10 seconds for the answer.
   *
   * @example
   * app.post('/clikgate/messages', clikgate.messages.handler().express);
   * export const POST = clikgate.messages.handler();   // Next.js route handler
   */
  handler(options: { secret?: string | string[] } = {}): MessagesHandler {
    const secrets = (): string[] => {
      const given = options.secret ?? process.env.CLIKGATE_WEBHOOK_SECRET;
      return (Array.isArray(given) ? given : [given]).filter((item): item is string => typeof item === 'string' && item !== '');
    };
    return messagesRoute({ secrets, nowSeconds: () => Math.floor(this.#core.clock.now() / 1000), handle: (event) => this.handleEvent(event) });
  }

  /**
   * Handles a `send_request.created` event your own webhook route has **already verified** (`clikgate.webhooks.verify`),
   * and returns what to answer Clikgate with. Never give it an event you didn't verify.
   *
   * @example
   * const event = clikgate.webhooks.verify(rawBody, signature, secret);
   * if (event.type === 'send_request.created') {
   *   const answer = await clikgate.messages.handleEvent(event);
   *   return res.status(answer.status).set(answer.headers).send(answer.body);
   * }
   */
  async handleEvent(event: unknown): Promise<{ status: number; headers: Record<string, string>; body: string }> {
    const given = asObject(event);
    if (given !== null && typeof given.type === 'string' && given.type !== 'send_request.created') {
      this.#core.logger.warn("Clikgate messages: the messages route got an event of another type, and did nothing with it. Give the endpoint `send_request.created` only, or verify the event yourself and call handleEvent for that type", { code: 'messages_other_event' });
      return empty(200);
    }
    const request = asObject(asObject(given?.data)?.object);
    const leaseId = request?.lease_id;
    if (given === null || typeof given.type !== 'string' || request === null || typeof leaseId !== 'string' || leaseId === '') return refuse(400, 'invalid_payload', 'The body is not a send request');
    return this.#track(this.#answerEvent(leaseId, request));
  }

  async #answerEvent(leaseId: string, request: Record<string, unknown>): Promise<RouteResponse> {
    const started = this.#core.clock.now();
    const handled: Handled = await this.#handler.handle(leaseId, request);
    if (handled.kind === 'nothing') return empty(202);
    if (handled.kind === 'start_refused') return refuse(503, 'start_refused', 'The message could not be started');
    // Clikgate may have stopped waiting: a message that was sent is recorded all the same
    if (this.#core.clock.now() - started > LATE_ANSWER_MS) await this.#sendResult(request.id as string, leaseId, handled.outcome);
    return json(handled.outcome);
  }

  // FILL

  /**
   * Fills the variables of a content: a pure function, the same one messages are filled with. `format` says where the
   * content goes: `html` escapes every value, `text` and `line` don't. Throws `MissingVariablesError` with every name
   * that has neither a value nor a fallback.
   *
   * @example
   * clikgate.messages.fill('Hi {{first_name}}', { first_name: 'Ada' }, { format: 'text' });   // "Hi Ada"
   */
  fill(content: string, values: MessageValues | null | undefined, options: FillOptions): string {
    const given = (options ?? {}) as Partial<FillOptions>;
    const variables = given.variables ?? [...this.#variables.map((item): FillVariable => ({ name: item.name })), { name: 'unsubscribe_url', kind: 'link' as const }];
    return fillContent(content, values, variables, given.style ?? this.#style, given.format as FillOptions['format']);
  }

  // OPT-OUTS AND REPORTS

  /**
   * The customer opted out of a channel (your unsubscribe page, a "STOP" text): flows stop sending to them there. Throws
   * when Clikgate refuses it, so an opt-out is never lost without a word.
   *
   * @example
   * await clikgate.messages.optOut(user.id, 'email');
   */
  async optOut(customerId: string, channel: MessageChannel, options: { at?: Date | string | null } = {}, requestOptions: RequestOptions = {}): Promise<void> {
    await this.#oneOptOut({ customerId, channel, optedOut: true, at: options.at ?? null }, requestOptions);
  }

  /** The customer wants messages on a channel again. */
  async optIn(customerId: string, channel: MessageChannel, options: { at?: Date | string | null } = {}, requestOptions: RequestOptions = {}): Promise<void> {
    await this.#oneOptOut({ customerId, channel, optedOut: false, at: options.at ?? null }, requestOptions);
  }

  async #oneOptOut(item: OptOutItem, requestOptions: RequestOptions): Promise<void> {
    const data = await this.#postOptOuts([optOutWire(item, this.#core.clock.now())], requestOptions);
    const refused = data?.rejected?.[0];
    if (refused === undefined) return;
    const code = typeof refused.code === 'string' && /^[a-z0-9_]{1,60}$/.test(refused.code) ? refused.code : 'refused';
    throw new InvalidRequestError({ message: `Clikgate refused the ${item.optedOut === false ? 'opt-in' : 'opt-out'} (${code}).`, code, param: null, httpStatus: null });
  }

  /**
   * Reports up to 500 opt-outs and opt-ins at a time, e.g. those you had before. The answer says which were refused, by
   * position.
   */
  async reportOptOuts(optOuts: readonly OptOutItem[], requestOptions: RequestOptions = {}): Promise<ReportResult> {
    checkCount(optOuts, 'opt_outs');
    const now = this.#core.clock.now();
    return this.#postOptOuts(optOuts.map((item, i) => atIndex(i, () => optOutWire(item, now))), requestOptions);
  }

  async #postOptOuts(items: Array<Record<string, unknown>>, requestOptions: RequestOptions): Promise<ReportResult> {
    const { data } = await this.#core.requester.request<ReportResult>({ method: 'POST', path: '/v1/message-opt-outs', body: { opt_outs: items }, ...requestOptions });
    return data;
  }

  /** Which channels a customer opted out of. */
  async getOptOuts(customerId: string, requestOptions: RequestOptions = {}): Promise<OptOutStatus> {
    const { data } = await this.#core.requester.request<OptOutStatus>({ method: 'POST', path: '/v1/message-opt-outs/lookup', body: { customer_id: requireId(customerId, 'customer_id') }, ...requestOptions });
    return data;
  }

  /**
   * Reports what your provider said later (delivered, opened, bounced…), by the message's `id`. At most 500 at a time.
   *
   * @example
   * await clikgate.messages.reportDelivery([{ id: message.id, status: 'delivered', at: new Date() }]);
   */
  async reportDelivery(reports: readonly DeliveryReport[], requestOptions: RequestOptions = {}): Promise<ReportResult> {
    checkCount(reports, 'reports');
    const items = reports.map((item, i) =>
      atIndex(i, () => {
        const given = (asObject(item) ?? {}) as Partial<DeliveryReport>;
        return { id: requireId(given.id), status: requireId(given.status, 'status'), ...(given.at == null ? {} : { at: timeWire(given.at, 0, 'at') }) };
      }),
    );
    const { data } = await this.#core.requester.request<ReportResult>({ method: 'POST', path: '/v1/send-requests/reports', body: { reports: items }, ...requestOptions });
    return data;
  }

  // BY HAND

  /**
   * Says that a message is about to be sent. Only for an application that takes send requests in without this SDK's
   * connection or route: send nothing when this throws. A `ConflictError` means someone else has it.
   * Each call is an attempt of its own, and a lease is started by one attempt only (`already_started`). To ask again after
   * an answer that never came, give both calls the same `attemptId`: 32 lower-case hex digits you made at random. The answer
   * has the `attempt_id`; give it to `result()`.
   */
  async start(id: string, leaseId: string, attemptId?: string | null, requestOptions: RequestOptions = {}): Promise<StartedRequest> {
    const attempt = readAttemptId(attemptId) ?? newAttemptId();
    const body = { lease_id: requireId(leaseId, 'lease_id'), attempt_id: attempt };
    const { data } = await this.#core.requester.request<SendRequestState>({ method: 'POST', path: `/v1/send-requests/${encodePathSegment(requireId(id))}/start`, body, ...requestOptions });
    return { ...data, attempt_id: attempt };
  }

  /**
   * Says what became of a message; the counterpart of `start()`. Give it the `attempt_id` of `start()`'s answer: without it
   * Clikgate refuses a `retry` of a message that was started. A `ConflictError` is final: don't call it again.
   */
  async result(id: string, leaseId: string, outcome: SendOutcome, attemptId?: string | null, requestOptions: RequestOptions = {}): Promise<SendRequestState> {
    const path = `/v1/send-requests/${encodePathSegment(requireId(id))}/result`;
    const lease = requireId(leaseId, 'lease_id');
    const attempt = readAttemptId(attemptId);
    const wire = asObject(outcome) !== null && typeof outcome.status === 'string' && Object.keys(CODES).includes(outcome.status) ? wireOutcome(outcome) : null;
    if (wire === null) throw localError('invalid_code', "The outcome's status or code isn't one Clikgate knows. Make it with outcome.accepted(), outcome.skipped(…), outcome.failed(…) or outcome.retry(…).", 'code');
    const { data } = await this.#core.requester.request<SendRequestState>({ method: 'POST', path, body: { lease_id: lease, ...(attempt === null ? {} : { attempt_id: attempt }), ...wire }, ...requestOptions });
    return data;
  }

  // CLOSING

  /** @internal True while messages are in hand. */
  get busy(): boolean {
    return this.#busy.size > 0;
  }

  /** @internal Stops asking for messages. Those in hand go on. */
  stop(): void {
    this.#closed = true;
    this.#connection?.stop();
  }

  /** @internal Waits until the messages in hand are answered, at most `timeoutMs`. True when they are. */
  async drain(timeoutMs: number): Promise<boolean> {
    if (this.#busy.size === 0) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    const done = (async () => {
      while (this.#busy.size > 0) await Promise.allSettled(this.#busy);
      return true;
    })();
    try {
      return await Promise.race([done, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** What `console.log` shows: the channels and the variables' names. */
  [inspect.custom](): string {
    return `Messages ${inspect(this.toJSON())}`;
  }

  toJSON(): { connected: boolean; channels: MessageChannel[]; variables: string[] } {
    return { connected: this.#connection !== null && !this.#closed, channels: this.#channels(), variables: this.#variables.map((item) => item.name) };
  }
}

function checkFunction<T>(fn: T): T {
  if (typeof fn !== 'function') throw localError('invalid_argument', 'Give a function.', 'fn');
  return fn;
}

/** One choice as it is sent. It always says when it was made: a retry that arrives late must not undo a newer one. */
function optOutWire(item: OptOutItem, now: number): Record<string, unknown> {
  const given = (asObject(item) ?? {}) as Partial<OptOutItem>;
  const optedOut = given.optedOut ?? true;
  if (typeof optedOut !== 'boolean') throw localError('invalid_argument', 'optedOut must be true or false.', 'opted_out');
  return { customer_id: requireId(given.customerId, 'customer_id'), channel: requireChannel(given.channel), opted_out: optedOut, at: timeWire(given.at, now, 'at') };
}

export { outcome, type FailedCode, type RetryCode, type SendOutcome, type SkippedCode } from './outcomes.js';
export type { MessagesHandler } from './route.js';
export { richPushData } from './rich.js';
export type * from './types.js';
