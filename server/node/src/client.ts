import { inspect } from 'node:util';
import { ClickIds } from './click-ids.js';
import { ConfigCache } from './config.js';
import { Core, type OnError } from './core.js';
import { ConfigurationError, localError } from './errors.js';
import { createIdentityTokenWith, type IdentitySecretSource, type IdentityTokenOptions } from './identity.js';
import { guardPayload } from './guard.js';
import { toInstallation, type Installation } from './installation.js';
import type { RequestOptions } from './http.js';
import { ApiClient } from './generated/index.js';
import { GoalQueue, Goals, asClikgateError, buildGoalWire, checkBeforeSend, type GoalOptions } from './goals.js';
import { Requester, systemClock, type Clock } from './http.js';
import { consoleLogger, type Logger } from './logger.js';
import { Payments } from './payments.js';
import { KnownCustomers } from './known-customers.js';
import { Clicks, Conversions, Links } from './resources.js';
import { Referrals } from './referrals.js';
import { ReferralCodes } from './referral-codes.js';
import { CreatorProgramme } from './creator-programme.js';
import { Codes, Installs, People, Privacy } from './lookups.js';
import { Customers, QuestionAnswers, Segments } from './customers.js';
import { CustomerImports, DiscountCodeLists, Flows, WebsiteMessages } from './flows.js';
import { Installations } from './installations.js';
import { Carts } from './carts.js';
import { Messages, type MessagesOptions } from './messages/index.js';
import { Push } from './push.js';
import { registerShutdown, unregisterShutdown } from './shutdown.js';
import { ClikgateSigning, type SigningOptions } from './signing/index.js';
import { fetchTransport, nodeTransport, type FetchLike, type Transport } from './transport.js';
import type { ServerSdkConfig } from './types.js';
import { userAgent } from './user-agent.js';
import { webhooks, type RawBody, type VerifyOptions } from './webhooks.js';

/** Client options (SPEC section 3). Every option is optional. */
/** `identifyUser()`: at least one of `clickId`, an installation (`installation` or `installationId`), `customerId`. */
export interface IdentifyUserParams {
  /** The Clikgate click ID you kept (`clk_…`). */
  clickId?: string | null;
  /**
   * The app's installation: the raw `Clikgate-Installation` header your app sent (`<app_id>:<installation_id>`), or
   * the parsed `Installation` the framework helpers give (`req.clikgate.installation`, `getInstallation(...)`). It
   * fills `appId` and `installationId`. Missing or invalid values (either form) are ignored, never sent. Not used when
   * `installationId` is given.
   */
  installation?: string | Installation | null;
  /** The app the installation belongs to. Optional: without it Clikgate finds the app. Only with `installationId`. */
  appId?: string | null;
  /** The SDK's installation ID, sent by your app. */
  installationId?: string | null;
  /** Your signed-in user's ID. Never read it from the request. With a click or installation, links it to this customer. */
  customerId?: string | null;
  /** A label your team sees instead of the click ID (1–80 characters, `''` clears it). */
  label?: string | null;
  /**
   * When this customer became your customer: `'YYYY-MM-DD'`, an ISO 8601 date-time with offset, a
   * `Date` or Unix seconds. Needs `customerId`. Clikgate keeps the earliest date it gets. Not in private mode.
   */
  customerSince?: string | Date | number | null;
  /** `true` lets `customerSince` move a wrong date later (audit-logged). Default: the earliest date is kept. */
  customerSinceReplace?: boolean | null;
}

/** The answer of `identifyUser()`. */
export interface PersonIdentified {
  object: 'person_identified';
  person_id: string;
  /** `plan`: below Growth the label isn't stored; `lower_rank`: a label your team set was kept. */
  label_ignored: 'plan' | 'lower_rank' | null;
  /** Why `customerSince` wasn't used: `unverified` or `invalid`. */
  customer_since_ignored?: 'unverified' | 'invalid' | null;
  /** The customer ID looks like an email, phone number or national ID: use your own user ID instead. */
  customer_id_warning?: 'looks_like_email' | 'looks_like_phone' | 'looks_like_national_id' | null;
}

/** @internal The wire form of identifyUser's customerSince. */
function sinceWire(value: string | Date | number): string {
  if (typeof value === 'string') {
    if (!/^\d{4}-\d{2}-\d{2}(T.+)?$/.test(value)) throw localError('invalid_argument', "customerSince must be 'YYYY-MM-DD', an ISO 8601 date-time, a Date or Unix seconds.", 'customer_since');
    return value;
  }
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' && Number.isSafeInteger(value) ? value * 1000 : Number.NaN;
  if (!Number.isFinite(ms)) throw localError('invalid_argument', "customerSince must be 'YYYY-MM-DD', an ISO 8601 date-time, a Date or Unix seconds.", 'customer_since');
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export interface ClikgateOptions {
  /** `cg_live_…` or `cg_test_…`. Default: `process.env.CLIKGATE_API_KEY`. The mode comes from the prefix. */
  apiKey?: string;
  /** Default `process.env.CLIKGATE_BASE_URL`, else `https://api.clikgate.com`. */
  baseUrl?: string;
  /** Per-attempt timeout in milliseconds (default 10 000). */
  timeout?: number;
  /** Retries for network errors, timeouts and HTTP 429, 500, 502, 503 and 504 (default 3, at most 10). */
  maxRetries?: number;
  /** `background` (default: `goal()` queues and batches) or `sync` (`goal()` sends at once). */
  sendMode?: 'background' | 'sync';
  /** `auto` (default: follow the organisation's setting from `/v1/server-sdk/config`), `true` (always guard), `false` (never guard locally). */
  privateMode?: 'auto' | boolean;
  /** The click-ID query parameter (default: from config, else `cgid`). */
  clickIdParam?: string;
  /** A console-compatible logger. Default: `console`, warnings and errors only. */
  logger?: Logger;
  /** Called for failures that can't be thrown (background sends, every `goal()`). */
  onError?: OnError;
  /** A `fetch`-compatible function to send requests with (proxies, mTLS, tracing). Default: built-in node:https. */
  httpClient?: FetchLike;
  /** An `http(s)://user:pass@host:port` proxy, or `false` to ignore `HTTPS_PROXY`/`HTTP_PROXY`. Default: the environment. */
  proxy?: string | false;
  /** Background batch size, 1–500 (default 100). */
  batchSize?: number;
  /** Background flush interval in ms (default 1000). */
  flushInterval?: number;
  /** Background queue bound (default 10 000); when full, the oldest event is dropped. */
  maxQueueSize?: number;
  /** Flush on `beforeExit`, `SIGTERM` and `SIGINT` (default true). */
  shutdownHooks?: boolean;
  /** The identity secret for `createIdentityToken()`. Default: `process.env.CLIKGATE_IDENTITY_SECRET`. */
  identitySecret?: string;
  /** Several apps' identity secrets, by app ID. Default: `process.env.CLIKGATE_IDENTITY_SECRETS` (a JSON object). */
  identitySecrets?: Record<string, string>;
  /**
   * Message signing. On by itself when `CLIKGATE_SIGNING_KEY` (and `CLIKGATE_SIGNING_BACKUP_KEY`,
   * `CLIKGATE_SIGNING_TEST_KEY`) are set; here you can pass the keys, the rules file and the signing route's
   * settings instead. Keys passed here win over the environment.
   */
  signing?: SigningOptions;
  /** Messages your server sends (`clikgate.messages`): how variables are written, time limits, how many at a time. */
  messages?: MessagesOptions;
  /** Advanced (tests): replace the clock and sleep. */
  clock?: Clock;
  /** Advanced (tests): the random source for backoff jitter, in [0, 1). */
  random?: () => number;
}

const KEY = /^cg_(live|test)_[A-Za-z0-9_]+$/;
const PARAM = /^[A-Za-z0-9_]{1,32}$/;
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

function keyType(k: string): string {
  if (k.startsWith('cg_sdk_')) return 'a mobile SDK key (cg_sdk_…)';
  if (k.startsWith('cg_site_')) return 'a web script site key (cg_site_…)';
  if (k.startsWith('cg_cli_')) return 'a setup command token (cg_cli_…)';
  return 'not a Clikgate server API key';
}

function int(name: string, v: number | undefined, def: number, min: number, max: number): number {
  if (v === undefined) return def;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new ConfigurationError({ message: `${name} must be a number from ${min} to ${max}.`, code: 'invalid_option', param: name });
  return v;
}

/**
 * The Clikgate client. Create one and reuse it; it is safe to share across requests.
 *
 * @example
 * import { Clikgate } from '@clikgate/node';
 * const clikgate = new Clikgate();   // reads CLIKGATE_API_KEY
 * clikgate.goal('account_opened', { clickId, reference: 'APP-55231', value: '2000000' });
 */
export class Clikgate {
  /** `live` or `test`, from the API key prefix. */
  readonly mode: 'live' | 'test';
  /** Goal events. */
  readonly goals: Goals;
  /** Conversions (older API). */
  readonly conversions: Conversions;
  /** Payments your server has verified: `confirm`, `fromPaystack`, `fromFlutterwave`, `fromMonnify`, `fromStripe`. */
  readonly payments: Payments;
  /** Links. */
  readonly links: Links;
  /** Clicks. */
  readonly clicks: Clicks;
  /** Existing customers from before you added Clikgate: `import()` and `remove()`. */
  readonly knownCustomers: KnownCustomers;
  /** Referrals: referrers (`getOrCreateReferrer`, `findReferrer`), referrals, overrides, steps and imports. */
  readonly referrals: Referrals;
  /** Custom referral codes: `create`, `list`, `listPage`, `get`, `update`, `disable`, `enable`, `check`, `suggest`. */
  readonly referralCodes: ReferralCodes;
  /** The creator programme: earnings and creators, decisions, reward delivery, user links and statement adjustments. */
  readonly creatorProgramme: CreatorProgramme;
  /** Privacy requests: `createRequest`, `getRequest`. */
  readonly privacy: Privacy;
  /** People: `get`, `search`, `setLabel`. */
  readonly people: People;
  /** Installs: `getByCustomer`, `getByInstallation`. */
  readonly installs: Installs;
  /** Offline and referral codes: `redeem`. */
  readonly codes: Codes;
  /** The Customer Trail, by your customer ID: `get`, `list`, `timeline`, `setAttributes`, `setTags`, `export`, `delete`, `getDeletion`. */
  readonly customers: Customers;
  /** Segments and manual groups: `list`, `get`, `create`, `update`, `delete`, `members`, `addMembers`, `removeMembers`, `summary`. */
  readonly segments: Segments;
  /** Answers to the question blocks of in-app messages: `list`, `listPage`, `lookup`, `summary`, `export`. */
  readonly questionAnswers: QuestionAnswers;
  /** Flows: `list`, `get`, `create`, `update`, `publish`, `pause`, `addPeople`, `removePeople`, `results`, `performance`, `abTests`, `export` and more. */
  readonly flows: Flows;
  /** Website messages: `list`, `get`, `create`, `update`, `publish`, `pause`, `end`, `results`, `abBreakdown` and more. */
  readonly websiteMessages: WebsiteMessages;
  /** Discount code lists: `list`, `get`, `create`, `update`, `delete`, `addCodes`. */
  readonly discountCodeLists: DiscountCodeLists;
  /** Customer imports: `importRows`, `list`, `get`. */
  readonly customerImports: CustomerImports;
  /**
   * Uninstalls reported by your server: `reportUninstalled`, `reportStillInstalled`, `reportNoPushToken`,
   * `reportPushResults`, `getCheckRequest`, and the helpers `pushResultFromApns`, `pushResultFromFcm`.
   */
  readonly installations: Installations;
  /** Cart events from your server: `reportEvents`. */
  readonly carts: Carts;
  /**
   * Push sent by Clikgate: `getSendingStatus`, `updateSending`, `setApnsCredentials`, `setFcmCredentials`,
   * `listCredentials`, `deleteCredentials`, `testCredentials`.
   */
  readonly push: Push;
  /** Click-ID helpers using this client's `clickIdParam` (or the organisation's from config). */
  readonly clickIds: ClickIds;
  /** Every API-key operation, generated from openapi.json ("advanced"). */
  readonly api: ApiClient;
  /** Message signing: on when the signing keys are set; the signing route, revocation and the status. */
  readonly signing: ClikgateSigning;
  /**
   * Messages your own server sends for a flow: `setVariables`, `onValues`, `onContact`, `onSend`, `connect`, `handler`,
   * `fill`, `optOut`, `optIn`, `reportOptOuts`, `getOptOuts`, `reportDelivery`.
   */
  readonly messages: Messages;
  /** Webhook verification (also available without a client: `import { webhooks } from '@clikgate/node'`). */
  readonly webhooks: {
    verify: typeof webhooks.verify;
    verifyAny: typeof webhooks.verifyAny;
  };

  private readonly core: Core;
  private readonly queue: GoalQueue;
  private readonly sendMode: 'background' | 'sync';
  // A private field: no inspection, JSON or spread of the client reaches the identity secrets
  readonly #identitySource: IdentitySecretSource;
  private closed = false;
  private readonly shutdownEntry: { busy(): boolean; flush(ms: number): Promise<boolean>; stop(): void } | null;

  constructor(options: ClikgateOptions = {}) {
    const apiKey = options.apiKey ?? process.env.CLIKGATE_API_KEY;
    if (!apiKey) throw new ConfigurationError({ message: 'No API key: pass { apiKey } or set CLIKGATE_API_KEY (cg_live_… or cg_test_…).', code: 'missing_api_key', param: 'apiKey' });
    const m = KEY.exec(apiKey);
    if (!m) throw new ConfigurationError({ message: `The API key is ${keyType(apiKey)}. Server SDKs need a cg_live_… or cg_test_… API key from Developers › API keys & clients.`, code: 'invalid_api_key', param: 'apiKey' });
    this.mode = m[1] as 'live' | 'test';

    const baseUrl = (options.baseUrl ?? process.env.CLIKGATE_BASE_URL ?? 'https://api.clikgate.com').replace(/\/+$/, '');
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new ConfigurationError({ message: 'baseUrl is not a URL.', code: 'invalid_option', param: 'baseUrl' });
    }
    if (!(parsed.protocol === 'https:' || (parsed.protocol === 'http:' && LOCAL.has(parsed.hostname)))) {
      throw new ConfigurationError({ message: 'baseUrl must use https:// (http:// only for localhost).', code: 'invalid_option', param: 'baseUrl' });
    }
    const timeoutMs = int('timeout', options.timeout, 10_000, 1, 600_000);
    const maxRetries = int('maxRetries', options.maxRetries, 3, 0, 10);
    const batchSize = int('batchSize', options.batchSize, 100, 1, 500);
    const flushIntervalMs = int('flushInterval', options.flushInterval, 1000, 1, 3_600_000);
    const maxQueueSize = int('maxQueueSize', options.maxQueueSize, 10_000, 1, 1_000_000);
    if (options.clickIdParam !== undefined && !PARAM.test(options.clickIdParam)) {
      throw new ConfigurationError({ message: 'clickIdParam must be 1-32 letters, digits or underscores.', code: 'invalid_option', param: 'clickIdParam' });
    }
    const sendMode = options.sendMode ?? 'background';
    if (sendMode !== 'background' && sendMode !== 'sync') throw new ConfigurationError({ message: "sendMode must be 'background' or 'sync'.", code: 'invalid_option', param: 'sendMode' });
    const privateMode = options.privateMode ?? 'auto';
    if (privateMode !== 'auto' && privateMode !== true && privateMode !== false) throw new ConfigurationError({ message: "privateMode must be 'auto', true or false.", code: 'invalid_option', param: 'privateMode' });

    const clock = options.clock ?? systemClock;
    const logger = options.logger ?? consoleLogger;
    const transport: Transport = options.httpClient ? fetchTransport(options.httpClient) : nodeTransport(options.proxy);
    const requester = new Requester({ apiKey, baseUrl, timeoutMs, maxRetries, userAgent: userAgent(), transport, clock, random: options.random ?? Math.random });
    const configCache = new ConfigCache(requester, clock, logger, timeoutMs);
    this.core = new Core(requester, logger, clock, privateMode, configCache, options.onError);
    this.sendMode = sendMode;
    this.#identitySource = { identitySecret: options.identitySecret ?? null, identitySecrets: options.identitySecrets ? { ...options.identitySecrets } : null };
    this.queue = new GoalQueue(this.core, { batchSize, flushIntervalMs, maxQueueSize });
    this.signing = new ClikgateSigning(options.signing, { apiKey, baseUrl, transport, userAgent: userAgent(), logger, clock, organization: async () => (await configCache.get())?.organization_id ?? null });

    this.goals = new Goals(this.core);
    this.conversions = new Conversions(this.core);
    this.payments = new Payments(this.core);
    this.links = new Links(this.core);
    this.clicks = new Clicks(this.core);
    this.knownCustomers = new KnownCustomers(this.core);
    this.referrals = new Referrals(this.core);
    this.referralCodes = new ReferralCodes(this.core);
    this.creatorProgramme = new CreatorProgramme(this.core);
    this.privacy = new Privacy(this.core);
    this.people = new People(this.core);
    this.installs = new Installs(this.core);
    this.codes = new Codes(this.core);
    this.customers = new Customers(this.core);
    this.segments = new Segments(this.core);
    this.questionAnswers = new QuestionAnswers(this.core);
    this.flows = new Flows(this.core);
    this.websiteMessages = new WebsiteMessages(this.core);
    this.discountCodeLists = new DiscountCodeLists(this.core);
    this.customerImports = new CustomerImports(this.core);
    this.installations = new Installations(this.core);
    this.carts = new Carts(this.core);
    this.push = new Push(this.core);
    this.messages = new Messages(options.messages, this.core, {
      livemode: this.mode === 'live',
      rules: async () => {
        if (!this.signing.enabled) return null;
        const signer = await this.signing.signer();
        return signer === null || signer.rules.mode === 'automatic' ? null : signer.rules;
      },
    });
    const explicitParam = options.clickIdParam;
    this.clickIds = new ClickIds(() => explicitParam ?? configCache.peek()?.click_id_param ?? 'cgid');
    this.api = new ApiClient(requester);
    this.webhooks = {
      verify: (rawBody: RawBody, header: string | null | undefined, secret: string, o: VerifyOptions = {}) =>
        webhooks.verify(rawBody, header, secret, { now: Math.floor(clock.now() / 1000), ...o }),
      verifyAny: (rawBody: RawBody, header: string | null | undefined, secrets: string[], o: VerifyOptions = {}) =>
        webhooks.verifyAny(rawBody, header, secrets, { now: Math.floor(clock.now() / 1000), ...o }),
    } as Clikgate['webhooks'];

    if (options.shutdownHooks ?? true) {
      this.shutdownEntry = {
        busy: () => this.queue.busy || this.messages.busy,
        flush: async (ms) => (await Promise.all([this.flush(ms), this.messages.drain(ms)])).every(Boolean),
        stop: () => this.messages.stop(),
      };
      registerShutdown(this.shutdownEntry);
    } else this.shutdownEntry = null;
  }

  /**
   * Record a goal without waiting. **Never throws**: failures go to `logger` and `onError`.
   * In background mode the event is queued and sent in batches; call `await clikgate.flush()`
   * before a serverless function returns.
   *
   * @example
   * clikgate.goal('account_opened', { clickId: application.clickId, reference: 'APP-55231', value: '2000000', currency: 'NGN' });
   */
  goal(key: string, options: GoalOptions): void {
    const shown = () => ({ goal: String(key), reference: this.core.shownReference(options?.reference) });
    if (this.closed) {
      this.core.report(localError('client_closed', 'This Clikgate client is closed.'), { operation: 'goal', events: [shown()], dropped: true });
      return;
    }
    let wire;
    try {
      wire = buildGoalWire(this.core, key, options);
    } catch (err) {
      this.core.report(asClikgateError(err), { operation: 'goal', events: [shown()], dropped: true });
      return;
    }
    if (this.sendMode === 'background') {
      this.queue.enqueue(wire);
      return;
    }
    const w = wire;
    const p = (async () => {
      try {
        const state = await this.core.guardState();
        checkBeforeSend(this.core, state, w);
        await this.core.requester.request({ method: 'POST', path: '/v1/goals/events', body: w });
      } catch (err) {
        this.core.report(asClikgateError(err), { operation: 'goal', events: [shown()], dropped: true });
      }
    })();
    this.queue.holdSend(p);
  }

  /**
   * Create an identity token for the signed-in user (path A of https://clikgate.com/docs/identify-users).
   * Return it in your sign-in and "current user" responses; the app passes it to the mobile SDK's `identifyUser()`.
   * Uses `identitySecret` / `identitySecrets` from the options, else `CLIKGATE_IDENTITY_SECRET` /
   * `CLIKGATE_IDENTITY_SECRETS`. No network call. Throws `ClikgateServerOnlyError` in a browser or React Native.
   *
   * @example
   * res.json({ user, clikgateIdentityToken: clikgate.createIdentityToken(user.id) });
   * clikgate.createIdentityToken(user.id, { appId: 'app_…' });   // several apps
   */
  createIdentityToken(customerId: string, options: IdentityTokenOptions = {}): string {
    return createIdentityTokenWith(this.#identitySource, customerId, options);
  }

  /**
   * Tell Clikgate who a person is (`POST /v1/people/identify`): a click (`clickId`), an app installation
   * (`installation`, or `installationId` with an optional `appId`) or your `customerId`, at least one. With a click or installation, `customerId` links it to that
   * customer. `label` is what your team sees instead of the click ID (1–80 characters, `''` clears it; Growth and
   * up). Always verified (your server), so it also satisfies a referral program's `require_identity_token`.
   * In private mode `customerId` is refused locally (the guard) and `label` needs "Allow labels in private mode".
   * `customerSince` is when they became your customer, so existing customers are never counted as
   * referrals or new customers; it is refused in private mode too.
   *
   * Path B of https://clikgate.com/docs/identify-users (no identity secret or token): the app sends the
   * `Clikgate-Installation` header (from the mobile SDK) to your server. After your own sign-in check succeeds, and at
   * every signed-in app open, pass the header as `installation` with your signed-in user's ID as `customerId` (never a
   * customer ID read from the request). When the header is missing or invalid (tracking is off), skip the call.
   * `appId` is optional: Clikgate finds the app. If the installation ID is in several of your apps, the API answers
   * `409 installation_in_several_apps` (a `ConflictError`, param `app_id`): send `appId` too. Clikgate accepts
   * installations active in the last 7 days.
   *
   * @example
   * await clikgate.identifyUser({ clickId: order.clickId, customerId: 'user_42', label: 'Ada (VIP)' });
   * // after your sign-in check: the header from the app, your user's ID
   * const installation = req.get('Clikgate-Installation');
   * if (parseInstallationHeader(installation)) await clikgate.identifyUser({ installation, customerId: req.user.id });
   * // or the parsed installation from the Express middleware
   * if (req.clikgate.installation) await clikgate.identifyUser({ installation: req.clikgate.installation, customerId: req.user.id });
   */
  async identifyUser(params: IdentifyUserParams, requestOptions: RequestOptions = {}): Promise<PersonIdentified> {
    const p = (params ?? {}) as IdentifyUserParams;
    let appId = p.appId;
    let installationId = p.installationId;
    if (installationId == null && p.installation != null) {
      const fromHeader = toInstallation(p.installation);
      if (fromHeader) {
        appId = appId ?? fromHeader.appId;
        installationId = fromHeader.installationId;
      }
    }
    if (appId != null && installationId == null) {
      throw localError('invalid_request', 'Send installationId with appId.', 'installation_id');
    }
    if (p.clickId == null && installationId == null && p.customerId == null) {
      throw localError('invalid_request', 'Send clickId, an installation (installation or installationId), or customerId.', 'click_id');
    }
    const body: Record<string, unknown> = {};
    if (p.clickId != null) body.click_id = p.clickId;
    if (appId != null) body.app_id = appId;
    if (installationId != null) body.installation_id = installationId;
    if (p.customerId != null) body.customer_id = p.customerId;
    if (p.label != null) body.label = p.label;
    if (p.customerSince != null) {
      if (p.customerId == null) throw localError('invalid_request', 'customerSince needs customerId.', 'customer_since');
      body.customer_since = sinceWire(p.customerSince);
    }
    if (p.customerSinceReplace === true) body.customer_since_replace = true;
    const state = await this.core.guardState();
    if (state.guard) guardPayload('identify', body);
    const { data } = await this.core.requester.request<PersonIdentified>({ method: 'POST', path: '/v1/people/identify', body, ...requestOptions });
    return data;
  }

  /**
   * The organisation's server SDK config (private mode, click-ID parameter, goals), cached for 10 minutes.
   * `null` when it can't be loaded.
   *
   * @example
   * const config = await clikgate.config();
   * if (config?.private_mode) console.log('private mode is on');
   */
  config(): Promise<ServerSdkConfig | null> {
    return this.core.configCache.get();
  }

  /**
   * Send everything queued (and wait for sends in flight). Resolves `true` when done within `timeout` ms.
   * Never rejects.
   *
   * @example
   * export async function handler(event) {
   *   clikgate.goal('order_paid', { reference: event.orderId, value: event.amount });
   *   await clikgate.flush();
   * }
   */
  flush(timeout = 10_000): Promise<boolean> {
    return this.queue.flush(timeout);
  }

  /** What `console.log` and `util.inspect` show: the mode, never the API key or an identity secret. */
  [inspect.custom](): string {
    return `Clikgate { mode: '${this.mode}' }`;
  }

  /** What `JSON.stringify` gives: the mode, never the API key or an identity secret. */
  toJSON(): unknown {
    return { mode: this.mode };
  }

  /**
   * Stop timers and shutdown hooks, then flush, and wait for the messages your server is sending. Later `goal()` calls go to `onError` (`client_closed`).
   *
   * @example
   * process.on('SIGTERM', async () => { await clikgate.close(); server.close(); });
   */
  async close(timeout = 10_000): Promise<boolean> {
    if (!this.closed) {
      this.closed = true;
      this.queue.stop();
      if (this.shutdownEntry) unregisterShutdown(this.shutdownEntry);
      this.messages.stop();
      await this.signing.close();
    }
    const [flushed, answered] = await Promise.all([this.queue.flush(timeout), this.messages.drain(timeout)]);
    return flushed && answered;
  }
}
