// Message signing in the Node SDK: `clikgate.signing`. Your own server signs every in-app message before it can be
// published, and your app shows only messages your server signed.
//
// The signing core (./core) is the reference implementation, built in unchanged. This file connects it to the
// client: the options and the environment, the outgoing connection over the client's own HTTP transport and API
// key, the signing route for each framework, revocation and the start-up line. It depends on nothing else in the
// SDK but the transport, the logger and the clock.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { inspect } from 'node:util';
import { ConfigurationError } from '../errors.js';
import type { Clock } from '../http.js';
import { consoleLogger, type Logger } from '../logger.js';
import type { Transport } from '../transport.js';
import { VERSION } from '../version.js';
import { createApi, type ClikgateApi } from './core/api.js';
import { approvalPage, type PageRequest } from './core/approval-page.js';
import type { ApprovalCallback, FetchLike } from './core/approval.js';
import {
  SigningConfigurationError,
  checkSignerOptions,
  createSigner,
  type DecisionRecord,
  type KeyInput,
  type Signer,
  type SignerOptions,
  type SignerStatus,
  type SigningLogger,
  type VaultResolver,
} from './core/engine.js';
import { fetchRoute, nodeRoute, readBody, routeHandler, routePrecheck, type RouteRequest, type RouteResponse } from './core/handler.js';
import type { RulesInput, Rules } from './core/rules-file.js';
import { MAX_REQUEST_BYTES } from './core/request.js';
import type { Signature } from './core/signature.js';
import { SigningWorker } from './core/worker.js';

/** The `signing` option of the client. Every field is optional: with the three variables set, nothing is needed. */
export interface SigningOptions {
  /** The main secret key (`cgsk_live_…`) or a key vault reference; a list during a key change. Default: `CLIKGATE_SIGNING_KEY`. */
  key?: KeyInput | KeyInput[];
  /** The backup key (`cgsk_backup_…`) or a key vault reference. Default: `CLIKGATE_SIGNING_BACKUP_KEY`. */
  backupKey?: KeyInput | KeyInput[];
  /** The test key (`cgsk_test_…`) or a key vault reference. Default: `CLIKGATE_SIGNING_TEST_KEY`. */
  testKey?: KeyInput | KeyInput[];
  /** The path of your signing settings file, or the settings as an object. Default: `CLIKGATE_SIGNING_RULES`, else the built-in rules. */
  rules?: string | RulesInput | Rules;
  /** `false` keeps signing off whatever keys are set. */
  enabled?: boolean;
  /** Approval mode: your own answer for each request: `request.approve(storedHash)`, `request.refuse(storedHash)` with the `documents_sha256` your tool kept, or `'pending'`. */
  approve?: ApprovalCallback;
  /** Called with every decision, for your own audit log. It never receives message text. */
  onDecision?: (decision: DecisionRecord) => void;
  /** The signing route: the request key from Settings › Signing (`cgrk_…`). Default: `CLIKGATE_SIGNING_REQUEST_KEY`. */
  requestKey?: string;
  /** The signing route: the only addresses it answers (`203.0.113.0/24`, `2001:db8::/32`). Default: `CLIKGATE_SIGNING_ALLOWED_IPS`. */
  allowedIps?: string[];
  /** The signing route: how many proxies of your own stand in front (for `X-Forwarded-For`). Default: `CLIKGATE_SIGNING_TRUSTED_PROXIES`, else 0. */
  trustedProxies?: number;
  /** Advanced: turn key vault references into keys your own way. */
  vault?: VaultResolver;
  /** Advanced (tests): the environment to read instead of `process.env`. */
  env?: Record<string, string | undefined>;
}

/** A revocation notice, as `revoke('live')` returns it. */
export interface RevocationNotice {
  signed: string;
  signatures: Signature[];
  revoked_kid: string;
  /** False when the notice couldn't be sent to Clikgate: send it again with `submitRevocation(notice)`. */
  sent: boolean;
}

/** The signing route for a Fetch runtime, with `.express` and `.node` forms of the same route. */
export interface SigningHandler {
  (request: Request, remoteAddress?: string): Promise<Response>;
  /** For Express and Connect: `app.post('/clikgate/sign', clikgate.signing.handler().express)`. */
  express: (request: IncomingMessage & { body?: unknown }, response: ServerResponse) => void;
  /** For a plain node:http server. */
  node: (request: IncomingMessage, response: ServerResponse) => void;
}

/** The review page of approval links, in the same three forms. */
export type ApprovalsHandler = SigningHandler;

const OPTION_NAMES = new Set(['key', 'backupKey', 'testKey', 'rules', 'enabled', 'approve', 'onDecision', 'requestKey', 'allowedIps', 'trustedProxies', 'vault', 'env']);
const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const refuse = (status: number, code: string, message: string): RouteResponse => ({ status, headers: { ...JSON_HEADERS }, body: JSON.stringify({ error: { code, message } }) });
const UNAVAILABLE = refuse(503, 'signing_unavailable', 'The signing service cannot sign right now');

// The start-up line is logged once per process, when the process first starts taking requests
let announced = false;

/** @internal Tests only: lets the next signer of this process log the start-up line again. */
export function resetStartupLine(): void {
  announced = false;
}

/** @internal What the client hands to signing. */
export interface SigningDeps {
  apiKey: string;
  baseUrl: string;
  transport: Transport;
  userAgent: string;
  logger: Logger;
  clock: Clock;
  /** The organisation of the API key, as Clikgate reports it (`GET /v1/server-sdk/config`); null when unknown. */
  organization?: () => Promise<string | null>;
}

const configurationError = (error: SigningConfigurationError): ConfigurationError => new ConfigurationError({ message: error.message, code: error.code, param: 'signing' });

/** The core's fetch, over the client's own transport: one HTTP stack, with its proxy and User-Agent. */
function transportFetch(transport: Transport, unref: boolean): FetchLike {
  return async (url, init) => {
    const response = await transport({
      method: init.method,
      url,
      headers: init.headers,
      ...(init.body === undefined ? {} : { body: new TextEncoder().encode(init.body) }),
      timeoutMs: init.timeoutMs ?? 10_000,
      ...(init.maxBytes === undefined ? {} : { maxBytes: init.maxBytes }),
      unref,
    });
    return { status: response.status, headers: response.headers, text: () => Promise.resolve(new TextDecoder().decode(response.body)), bytes: () => Promise.resolve(response.body) };
  };
}

/** The logger the signer gets. The start-up line is shown even by the default logger, which otherwise shows warnings and up. */
function signingLogger(logger: Logger): SigningLogger {
  const info = logger.info?.bind(logger) ?? (logger === consoleLogger ? (message: string): void => console.info(`[clikgate] ${message}`) : undefined); // eslint-disable-line no-console
  return {
    warn: (message, fields) => logger.warn(message, fields),
    error: (message, fields) => logger.error(message, fields),
    ...(info === undefined ? {} : { info: (message: string, fields?: Record<string, unknown>) => info(message, fields) }),
    ...(logger.debug === undefined ? {} : { debug: (message: string, fields?: Record<string, unknown>) => logger.debug?.(message, fields) }),
  };
}

function trustedProxies(options: SigningOptions): number {
  if (options.trustedProxies !== undefined) {
    if (!Number.isInteger(options.trustedProxies) || options.trustedProxies < 0 || options.trustedProxies > 9) {
      throw new ConfigurationError({ message: 'signing.trustedProxies must be a whole number from 0 to 9.', code: 'invalid_option', param: 'signing' });
    }
    return options.trustedProxies;
  }
  const text = (options.env ?? process.env).CLIKGATE_SIGNING_TRUSTED_PROXIES ?? '';
  return /^[0-9]$/.test(text) ? Number(text) : 0;
}

/** Express (and Connect) hand the body over in several shapes; the route needs its exact bytes. */
async function expressBody(request: IncomingMessage & { body?: unknown }): Promise<Uint8Array | null | 'parsed'> {
  const body = request.body;
  if (body instanceof Uint8Array) return body;
  if (typeof body === 'string') return new TextEncoder().encode(body);
  if (body !== undefined && body !== null && typeof body === 'object' && Object.keys(body).length > 0) return 'parsed';
  if (request.readableEnded) return 'parsed';
  return readBody(request, MAX_REQUEST_BYTES);
}

const send = (response: ServerResponse, answer: RouteResponse): void => {
  response.writeHead(answer.status, answer.headers);
  response.end(answer.body);
};

/** Builds the three forms of one route. */
function forms(route: () => Promise<((request: RouteRequest & { url: string }) => Promise<RouteResponse>) | null>, off: RouteResponse): SigningHandler {
  const answer = async (request: RouteRequest & { url: string }): Promise<RouteResponse> => {
    const handle = await route();
    return handle === null ? off : handle(request);
  };
  const fetchForm = (async (request: Request, remoteAddress?: string): Promise<Response> => {
    const headers: Record<string, string> = {};
    request.headers.forEach((value, name) => {
      headers[name] = value;
    });
    let reply: RouteResponse;
    if (Number(headers['content-length'] ?? 0) > MAX_REQUEST_BYTES) reply = refuse(413, 'request_too_large', 'The request is too large');
    else {
      const url = new URL(request.url);
      reply = await answer({ method: request.method, headers, body: new Uint8Array(await request.arrayBuffer()), remoteAddress, url: `${url.pathname}${url.search}` });
    }
    return new Response(reply.body, { status: reply.status, headers: reply.headers });
  }) as SigningHandler;
  const nodeForm = (bodyOf: (request: IncomingMessage & { body?: unknown }) => Promise<Uint8Array | null | 'parsed'>) => (request: IncomingMessage & { body?: unknown; originalUrl?: string }, response: ServerResponse): void => {
    void (async () => {
      let reply: RouteResponse;
      try {
        const body = await bodyOf(request);
        if (body === null) reply = refuse(413, 'request_too_large', 'The request is too large');
        else if (body === 'parsed') reply = refuse(400, 'raw_body_required', 'The signing route needs the raw request body: mount it before express.json(), or use express.raw({ type: "application/json" })');
        else reply = await answer({ method: request.method ?? '', headers: request.headers, body, remoteAddress: request.socket?.remoteAddress, url: request.originalUrl ?? request.url ?? '/' });
      } catch {
        reply = refuse(500, 'internal_error', 'The signing route could not answer');
      }
      send(response, reply);
    })();
  };
  fetchForm.express = nodeForm(expressBody);
  fetchForm.node = nodeForm((request) => readBody(request, MAX_REQUEST_BYTES));
  return fetchForm;
}

/**
 * Message signing: `clikgate.signing`. On by itself when the signing keys are set (`CLIKGATE_SIGNING_KEY`,
 * `CLIKGATE_SIGNING_BACKUP_KEY`, `CLIKGATE_SIGNING_TEST_KEY`, or the `signing` option): the client then connects out
 * to Clikgate with its API key, receives signing requests, applies your rules, signs here and sends the signatures
 * back. No route, no open port. Off without keys.
 *
 * @example
 * const clikgate = new Clikgate({ signing: { rules: './clikgate-signing.yaml' } });
 * app.post('/clikgate/sign', clikgate.signing.handler().express);   // serverless: the signing route instead
 * const notice = await clikgate.signing.revoke('live');             // the main key is lost or exposed
 */
export class ClikgateSigning {
  // Private fields: no inspection, JSON or spread of the client reaches the keys, the request key or the API key
  readonly #on: boolean;
  readonly #deps: SigningDeps;
  readonly #options: SignerOptions;
  #signer: Signer | null = null;
  #ready: Promise<Signer | null>;
  #worker: SigningWorker | null = null;
  #api: ClikgateApi | null = null;
  #closed = false;

  /** @internal Made by the client. */
  constructor(options: SigningOptions | undefined, deps: SigningDeps) {
    const given = options ?? {};
    if (typeof given !== 'object' || given === null || Array.isArray(given)) {
      throw new ConfigurationError({ message: 'signing must be an object of signing options.', code: 'invalid_option', param: 'signing' });
    }
    for (const name of Object.keys(given)) {
      if (!OPTION_NAMES.has(name)) throw new ConfigurationError({ message: `Unknown signing option "${name}". See https://clikgate.com/docs/sdks/node#message-signing.`, code: 'invalid_option', param: 'signing' });
    }
    for (const name of ['approve', 'onDecision', 'vault'] as const) {
      if (given[name] !== undefined && typeof given[name] !== 'function') throw new ConfigurationError({ message: `signing.${name} must be a function.`, code: 'invalid_option', param: 'signing' });
    }
    this.#deps = deps;
    const fetch = transportFetch(deps.transport, false);
    this.#options = {
      ...given,
      trustedProxies: trustedProxies(given),
      sdk: `clikgate-node/${VERSION}`,
      logger: signingLogger(deps.logger),
      now: () => deps.clock.now(),
      fetch,
    };
    try {
      // Everything that can be wrong without the network is found here, while the client is made
      this.#on = checkSignerOptions(this.#options);
    } catch (error) {
      if (error instanceof SigningConfigurationError) throw configurationError(error);
      throw error;
    }
    this.#ready = this.#on ? this.#start() : Promise.resolve(null);
    // A key vault that can't be reached is logged by #start; nothing waits on this promise unless asked
    this.#ready.catch(() => undefined);
  }

  async #start(): Promise<Signer | null> {
    let signer: Signer | null;
    try {
      signer = await createSigner(this.#options);
    } catch (error) {
      const failure = error instanceof SigningConfigurationError ? configurationError(error) : new ConfigurationError({ message: 'Clikgate signing could not start.', code: 'signing_unavailable', param: 'signing' });
      this.#deps.logger.error(`Clikgate signing is off: ${failure.message}`, { code: failure.code });
      throw failure;
    }
    if (signer === null || this.#closed) return signer;
    this.#signer = signer;
    if (!announced) {
      announced = true;
      signer.announce(signer.hasRequestKey ? 'outgoing connection and signing route' : 'outgoing connection');
    }
    this.#worker = new SigningWorker(signer, this.api(), { logger: this.#options.logger as SigningLogger, sdk: this.#options.sdk as string });
    this.#worker.start();
    return signer;
  }

  /** True when signing keys are set (and `enabled` isn't false). */
  get enabled(): boolean {
    return this.#on;
  }

  /**
   * Waits until the keys are loaded (key vault keys are read from the vault first). Resolves with the status, or
   * null when signing is off; rejects with a `ConfigurationError` when a key vault key can't be used.
   */
  async ready(): Promise<SignerStatus | null> {
    const signer = await this.#ready;
    return signer === null ? null : signer.status();
  }

  /** What is loaded: key IDs (never a key), where the keys came from, the mode and the rules. Null when off or still loading. */
  status(): SignerStatus | null {
    return this.#signer === null ? null : this.#signer.status();
  }

  /** The signing core itself, once loaded (advanced). */
  signer(): Promise<Signer | null> {
    return this.#ready;
  }

  /** @internal The calls to Clikgate's signing API, with this client's API key and transport. */
  api(): ClikgateApi {
    // The long poll never keeps the process alive
    this.#api ??= createApi({ apiKey: this.#deps.apiKey, baseUrl: this.#deps.baseUrl, fetch: transportFetch(this.#deps.transport, true), userAgent: this.#deps.userAgent });
    return this.#api;
  }

  /**
   * The signing route, for backends that can't keep a connection open (serverless). Clikgate posts each request
   * with your request key's signature. A Fetch handler, with `.express` and `.node`.
   *
   * @example
   * app.post('/clikgate/sign', clikgate.signing.handler().express);
   * export const POST = (request: Request) => clikgate.signing.handler()(request);   // Next.js route handler
   */
  handler(): SigningHandler {
    // With signing off the route still exists, and answers every POST 503 signing_off. With keys whose loading
    // failed (a key vault that can't be used) it answers 503 signing_unavailable
    const loaded = async (): Promise<Signer | null | 'unavailable'> => (this.#on ? ((await this.#ready.catch(() => null)) ?? 'unavailable') : null);
    const unavailable = (request: Omit<RouteRequest, 'body'>): RouteResponse => (request.method.toUpperCase() === 'POST' ? UNAVAILABLE : (routePrecheck(null, request) as RouteResponse));
    const fetchForm = (async (request: Request, remoteAddress?: string): Promise<Response> => {
      const signer = await loaded();
      if (signer === 'unavailable') {
        const reply = unavailable({ method: request.method, headers: {} });
        return new Response(reply.body, { status: reply.status, headers: reply.headers });
      }
      return fetchRoute(signer)(request, remoteAddress);
    }) as SigningHandler;
    fetchForm.node = (request, response) => {
      void loaded().then(
        (signer) => (signer === 'unavailable' ? send(response, unavailable({ method: request.method ?? '', headers: request.headers })) : nodeRoute(signer)(request, response)),
        () => send(response, refuse(500, 'internal_error', 'The signing route could not answer')),
      );
    };
    fetchForm.express = (request, response) => {
      // Express may already have read the body (express.raw(), or a parser that left it as text or parsed it)
      const body = request.body;
      if (!(body instanceof Uint8Array) && typeof body !== 'string' && !(body !== undefined && body !== null && typeof body === 'object' && Object.keys(body).length > 0) && !request.readableEnded) {
        fetchForm.node(request, response);
        return;
      }
      void (async () => {
        let reply: RouteResponse;
        try {
          const signer = await loaded();
          const head = { method: request.method ?? '', headers: request.headers, remoteAddress: request.socket?.remoteAddress };
          if (signer === 'unavailable') reply = unavailable(head);
          else {
            const read = await expressBody(request);
            if (read === 'parsed') reply = routePrecheck(signer, head) ?? refuse(400, 'raw_body_required', 'The signing route needs the raw request body: mount it before express.json(), or use express.raw({ type: "application/json" })');
            else if (read === null) reply = refuse(413, 'request_too_large', 'The request is too large');
            else reply = await routeHandler(signer)({ ...head, body: read });
          }
        } catch {
          reply = refuse(500, 'internal_error', 'The signing route could not answer');
        }
        send(response, reply);
      })();
    };
    return fetchForm;
  }

  /** The review page for approval links (`approval.links` in the settings), in the same forms as `handler()`. */
  readonly approvals = {
    /**
     * Pass `approver` to name the person your own sign-in let through: the decision then carries that name, and
     * the page doesn't ask for one.
     */
    handler: (options: { approver?: (request: RouteRequest & { url: string }) => string | null | undefined | Promise<string | null | undefined> } = {}): ApprovalsHandler =>
      forms(async () => {
        const signer = await this.#ready.catch(() => null);
        if (signer === null || signer.rules.approval.links === null) return null;
        const page = approvalPage(signer, this.api(), this.#options.fetch);
        return async (request) => {
          const approver = options.approver === undefined ? undefined : await options.approver(request);
          const pageRequest: PageRequest = typeof approver === 'string' && approver !== '' ? { ...request, approver } : request;
          return page(pageRequest);
        };
      }, refuse(503, 'signing_unavailable', 'Approval links are not set up on this server')),
  };

  /**
   * Revokes the main key: makes the revocation notice, signed with the backup key (which must be loaded here),
   * switches this process to the backup key, and sends the notice to Clikgate. It can't be undone. Put the backup
   * key in `CLIKGATE_SIGNING_KEY` on your other signing servers.
   */
  async revoke(which: 'live', organization?: string): Promise<RevocationNotice> {
    const signer = await this.#ready;
    if (signer === null) throw new ConfigurationError({ message: 'Message signing is off: set CLIKGATE_SIGNING_KEY and CLIKGATE_SIGNING_BACKUP_KEY, or pass the keys in the signing option.', code: 'signing_no_keys', param: 'signing' });
    let notice: { signed: string; signatures: Signature[]; revoked_kid: string };
    try {
      // The organisation: the one given, else the settings', else the one Clikgate reports for this API key
      const org = organization ?? signer.rules.organization ?? (this.#deps.organization === undefined ? undefined : ((await this.#deps.organization().catch(() => null)) ?? undefined));
      notice = await signer.revoke(which, org);
    } catch (error) {
      if (error instanceof SigningConfigurationError) throw configurationError(error);
      throw error;
    }
    try {
      await this.submitRevocation(notice);
      return { ...notice, sent: true };
    } catch {
      this.#deps.logger.error('Clikgate signing: the revocation notice could not be sent to Clikgate. Send it again with clikgate.signing.submitRevocation(notice)', { code: 'signing_revocation_not_sent' });
      return { ...notice, sent: false };
    }
  }

  /** Sends a revocation notice to Clikgate (`revoke()` does this itself). */
  async submitRevocation(notice: { signed: string; signatures: Signature[] }): Promise<void> {
    await this.api().submitRevocation({ signed: notice.signed, signatures: notice.signatures });
  }

  /** @internal Stops the outgoing connection. Called by `clikgate.close()`. */
  async close(): Promise<void> {
    this.#closed = true;
    if (this.#worker === null || this.#worker === undefined) return;
    // The connection's own timers never keep a process alive. This one does, so a script that awaits
    // `clikgate.close()` gets to the end of it, and goals still queued are sent, when nothing else is running
    const hold = setTimeout(() => undefined, 5000);
    try {
      await this.#worker.stop();
    } finally {
      clearTimeout(hold);
    }
  }

  /** What `console.log` and `util.inspect` show: the status, never a key. */
  [inspect.custom](): string {
    return `ClikgateSigning ${inspect(this.#on ? (this.status() ?? { loading: true }) : { enabled: false })}`;
  }

  toJSON(): unknown {
    return this.#on ? (this.status() ?? { loading: true }) : { enabled: false };
  }
}

export type { DecisionRecord, KeyInput, SignerStatus, VaultResolver, ApprovalCallback, RulesInput };
