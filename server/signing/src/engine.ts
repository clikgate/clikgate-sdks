// The signer (SPEC.md, "The signer"): keys, rules and the one decision every request goes through, whichever way it
// arrived (the outgoing connection, the signing route, the standalone service).
//
// A signer object holds nothing that could be printed by mistake: its keys, its request key, its callbacks and its
// environment live in private fields, and what it shows of itself (as JSON, in a debugger, in a log) is key IDs.
import { readFileSync } from 'node:fs';
import { nodeFetch } from './api.js';
import { approvalStep, isHeldAlready, renewsWhatWasSigned, withdrawsWhatWasSigned, type ApprovalCallback, type FetchLike } from './approval.js';
import { asciiLower, utf8 } from './bytes.js';
import { TABLE_VERSION, UNICODE_VERSION } from './data.js';
import {
  CLOCK_SECONDS,
  PREVIEW_SECONDS,
  documentType,
  documentsDigest,
  previewWithEnd,
  readMessageDocument,
  readSettingsDocument,
  readSetupCheck,
  readWithdrawalNotice,
  writeRevocationNotice,
  type DocumentProblem,
  type Mode,
  type WithdrawalNotice,
} from './document.js';
import { KeyError, localSigningKey, parseSecretKey, type KeyRole, type PublicKey, type SigningKey } from './keys.js';
import { domainAllowed } from './address.js';
import { MAX_REASONS, reasons, type DeliveryLimit, type Reason } from './reasons.js';
import {
  checkRequestSignature,
  readAddressRange,
  readRequest,
  type AddressRange,
  type HeldResponse,
  type RefusedResponse,
  type RouteSignatureProblem,
  type SignedResponse,
  type SignerInfo,
  type SigningRequest,
  type SigningResponse,
} from './request.js';
import { RulesError, loadRules, parseRules, redact, redactKeys, type Rules, type RulesInput } from './rules-file.js';
import { checkMessage } from './rules.js';
import { signDocument, type Signature, type SignaturePurpose } from './signature.js';
import { vaultResolver } from './vault/index.js';
import { VERSION } from './version.js';

export type ConfigurationCode =
  | 'signing_key_invalid'
  | 'signing_key_wrong_slot'
  | 'signing_key_not_listed'
  | 'signing_rules_invalid'
  | 'signing_approval_not_set_up'
  | 'signing_request_key_invalid'
  | 'signing_allowed_ips_invalid'
  | 'signing_vault_unavailable'
  | 'signing_no_keys';

/**
 * A problem with how signing is set up. Thrown when the signer is made, never later. The message never holds a
 * key: every message goes through {@link redact}, whatever was put into which setting.
 */
export class SigningConfigurationError extends Error {
  readonly code: ConfigurationCode;

  constructor(code: ConfigurationCode, message: string) {
    super(redact(message));
    this.name = 'SigningConfigurationError';
    this.code = code;
  }
}

/**
 * The signer couldn't make a signature (its key vault is down, or refused). Not an answer to the request: nothing
 * is sent back, and Clikgate offers the request again.
 */
export class SigningUnavailableError extends Error {
  constructor(message: string) {
    super(redact(message));
    this.name = 'SigningUnavailableError';
  }
}

export interface SigningLogger {
  info?(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  debug?(message: string, fields?: Record<string, unknown>): void;
}

/** A secret key (`cgsk_…`), a key vault reference (`gcp-kms://…`, `aws-kms://…`, `azure-kv://…`) or a key of your own. */
export type KeyInput = string | SigningKey;

/** Turns a key vault reference into a key that signs inside the vault. */
export type VaultResolver = (reference: string, role: KeyRole) => Promise<SigningKey>;

/** What the signer decided about one request, for the organisation's own audit log. Never holds message text. */
export interface DecisionRecord {
  request_id: string;
  status: 'signed' | 'refused' | 'held';
  purpose: string;
  mode: string;
  organization_id: string;
  publisher: string;
  reason_codes: string[];
  key_ids: string[];
  documents: number;
}

export interface SignerOptions {
  /**
   * The main key: one key, several in one text separated by commas or spaces (a key change), or a list. After a
   * revocation, the backup key goes here.
   */
  key?: KeyInput | KeyInput[];
  backupKey?: KeyInput | KeyInput[];
  testKey?: KeyInput | KeyInput[];
  /** The path of the settings file, the settings as an object, or settings already parsed. None: the built-in rules. */
  rules?: string | RulesInput | Rules;
  /** `false` keeps signing off whatever keys are set. */
  enabled?: boolean;
  /** For approval mode: your own answer for a request. */
  approve?: ApprovalCallback;
  /** Called with every decision. An error thrown inside it is logged and ignored. */
  onDecision?: (decision: DecisionRecord) => void;
  /** For the signing route: the request key from the dashboard (`cgrk_…`). */
  requestKey?: string;
  /** For the signing route: the only addresses requests may come from (`203.0.113.0/24`). */
  allowedIps?: string[];
  /** For the signing route: how many proxies of your own stand in front (for `X-Forwarded-For`). */
  trustedProxies?: number;
  /** The SDK this signer runs in, for the answer's `signer.sdk`. */
  sdk?: string;
  // Seams
  env?: Record<string, string | undefined>;
  logger?: SigningLogger;
  /** Milliseconds since 1970. */
  now?: () => number;
  readFile?: (path: string) => string | Uint8Array;
  vault?: VaultResolver;
  fetch?: FetchLike;
}

export type KeySource = 'code' | 'the settings file' | 'the environment';

export interface SignerStatus {
  keys: Array<{ key_id: string; role: KeyRole; algorithm: string; source: string; revoked: boolean }>;
  keys_from: KeySource;
  mode: 'rules' | 'approval' | 'automatic';
  /** `built-in`, or the settings file's path, or `code`. */
  rules: string;
  rules_digest: string;
  /** The Unicode version and the version of the tables the text rules use. */
  tables: string;
}

/** What a caller may narrow a decision by. */
export interface HandleOptions {
  /**
   * The modes this caller takes requests for. The outgoing connection passes what its API key covers: a server
   * connected with a test API key never signs a Live request, whatever Clikgate hands it.
   */
  modes?: ReadonlyArray<'live' | 'test'>;
}

const isRules = (value: unknown): value is Rules => typeof value === 'object' && value !== null && 'source' in value && 'customActions' in value;
const isVaultReference = (value: string): boolean => /^(gcp-kms|aws-kms|azure-kv):\/\//.test(value);
/** One text may hold several keys, separated by commas, spaces, tabs or line breaks: these five characters and no others. */
const split = (value: string | undefined): string[] => (value ?? '').split(/[ \t\r\n,]+/).filter((item) => item !== '');
/** The keys in one text: several may stand in it, separated by commas, spaces or line breaks. */
export const splitKeyList = (value: string): string[] => split(value);
const list = (value: KeyInput | KeyInput[] | undefined): KeyInput[] => {
  const out: KeyInput[] = [];
  for (const item of value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]) {
    if (typeof item === 'string') out.push(...split(item));
    else if (item !== undefined && item !== null) out.push(item);
  }
  return out;
};

const SLOT_NAME: Record<KeyRole, string> = { live: 'key', backup: 'backup_key', test: 'test_key' };
const SLOT_ROLES: Record<KeyRole, readonly KeyRole[]> = { live: ['live', 'backup'], backup: ['backup'], test: ['test'] };

const defaultLogger: SigningLogger = {
  info: (message) => console.info(message),
  warn: (message) => console.warn(message),
  error: (message) => console.error(message),
};

/** The warning every start in `automatic` mode carries. */
export const AUTOMATIC_WARNING =
  'Clikgate signing is in automatic mode: every request from Clikgate is signed without being checked. That protects you from attacks on the network, not from misuse of a Clikgate account or of Clikgate itself.';

/** The warning a start carries while a wildcard is an allowed web domain and no link domain is listed. */
export const WILDCARD_WARNING =
  'Clikgate signing: "web.domains" allows every host under a domain, and "web.link_domains" lists none. If Clikgate serves links on a host of yours (go.example.com), list it under "web.link_domains": where such a link leads is decided when it is opened, and a web button on it would not be signed with its destination.';

/** The warning a start carries while any app page may be opened and none is listed. */
export const OPEN_PATHS_WARNING =
  'Clikgate signing: your signing settings list no app pages, so a message may open any page of your app, with whatever its path holds. If a page of your app takes a value from its path (a recipient, an amount), list your pages under "app.paths" and set "app.other_paths: refuse".';

const TABLES = `${UNICODE_VERSION}-${TABLE_VERSION}`;
const INSPECT = Symbol.for('nodejs.util.inspect.custom');
/** How many requests a process remembers having sent an approval link for. */
const MAX_NOTIFIED = 10_000;

/**
 * Makes room in a memory of what happened when: what is older than an hour goes first, then the oldest entries.
 * What happened in the last hour is never forgotten for the sake of room, so an hourly count stays right.
 */
function forget(memory: Map<string, number>, nowSeconds: number): void {
  if (memory.size < MAX_NOTIFIED) return;
  for (const [key, at] of memory) if (at <= nowSeconds - 3600) memory.delete(key);
  for (const key of memory.keys()) {
    if (memory.size < MAX_NOTIFIED) break;
    memory.delete(key);
  }
}

/** Lets other work run between two documents: the rules never hold a server's event loop for a whole request. */
const pause = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

interface SignerParts {
  slots: Record<KeyRole, SigningKey[]>;
  rules: Rules;
  keysFrom: KeySource;
  rulesName: string;
  allowedRanges: AddressRange[] | null;
  requestKey: string | null;
  trustedProxies: number;
  options: SignerOptions;
}

/** The one decision-maker. Make it with {@link createSigner}. */
export class Signer {
  readonly rules: Rules;
  /** The address ranges the signing route accepts, or null for any. */
  readonly allowedRanges: AddressRange[] | null;
  readonly trustedProxies: number;
  readonly #slots: Record<KeyRole, SigningKey[]>;
  readonly #revoked = new Set<string>();
  /** Requests counted against the hourly limit, each by its ID and its documents, with the second it was first seen. */
  readonly #recent = new Map<string, number>();
  /** The withdrawals counted in the last hour, kept apart from the requests. */
  readonly #recentWithdrawals = new Map<string, number>();
  /** Requests an approval link was sent for, by this process, with the second each was sent. */
  readonly #notified = new Map<string, number>();
  /** Requests that were told they wait for their link, with the second each was last told. */
  readonly #waitingForLink = new Map<string, number>();
  readonly #keysFrom: KeySource;
  readonly #rulesName: string;
  readonly #requestKey: string | null;
  readonly #logger: SigningLogger;
  readonly #now: () => number;
  readonly #sdk: string;
  readonly #approve: ApprovalCallback | undefined;
  readonly #onDecision: ((decision: DecisionRecord) => void) | undefined;
  readonly #fetch: FetchLike | undefined;
  readonly #secret: (name: string) => string | undefined;

  /** @internal */
  constructor(parts: SignerParts) {
    this.rules = parts.rules;
    this.allowedRanges = parts.allowedRanges;
    this.trustedProxies = parts.trustedProxies;
    this.#slots = parts.slots;
    this.#keysFrom = parts.keysFrom;
    this.#rulesName = parts.rulesName;
    this.#requestKey = parts.requestKey;
    this.#logger = parts.options.logger ?? defaultLogger;
    this.#now = parts.options.now ?? Date.now;
    this.#sdk = parts.options.sdk ?? `clikgate-signing/${VERSION}`;
    this.#approve = parts.options.approve;
    this.#onDecision = parts.options.onDecision;
    this.#fetch = parts.options.fetch;
    const env = parts.options.env;
    // Secrets are read by name when they are needed, and are never a property of this object
    this.#secret = (name) => (env ?? process.env)[name];
  }

  /** What a signer shows of itself: key IDs, the mode and the rules. Never a key. */
  toJSON(): SignerStatus {
    return this.status();
  }

  /** @internal What `util.inspect` and `console.log` print. */
  [INSPECT](): string {
    return `Signer(${JSON.stringify(this.status())})`;
  }

  /** Seconds since 1970, from the clock the signer was given. */
  nowSeconds(): number {
    return Math.floor(this.#now() / 1000);
  }

  /** True when a request key is set, which turns the signing route on. */
  get hasRequestKey(): boolean {
    return this.#requestKey !== null;
  }

  /**
   * Checks the `Clikgate-Signature` header of a request to the signing route against this signer's request key.
   * Returns null when it is good, else why not. The key itself never leaves the signer.
   */
  routeSignatureProblem(body: Uint8Array, header: string | undefined | null): RouteSignatureProblem | null {
    return this.#requestKey === null ? 'no_matching_signature' : checkRequestSignature(body, header, this.#requestKey, this.nowSeconds());
  }

  /** Every key loaded, with its role. */
  publicKeys(): PublicKey[] {
    const seen = new Set<string>();
    const out: PublicKey[] = [];
    for (const role of ['live', 'backup', 'test'] as const) {
      for (const key of this.#slots[role]) {
        if (!seen.has(key.publicKey.keyId)) {
          seen.add(key.publicKey.keyId);
          out.push(key.publicKey);
        }
      }
    }
    return out;
  }

  /** The keys a document of this mode is signed with: every main key that isn't revoked, then the backup key if loaded. */
  signingKeys(mode: Mode): SigningKey[] {
    if (mode === 'test') return [...this.#slots.test];
    const out: SigningKey[] = [];
    for (const key of [...this.#slots.live, ...this.#slots.backup]) {
      if (!this.#revoked.has(key.publicKey.keyId) && !out.some((item) => item.publicKey.keyId === key.publicKey.keyId)) out.push(key);
    }
    return out;
  }

  /**
   * Notes key IDs Clikgate says are revoked. Only this signer's own main keys are affected: it stops signing with
   * them and uses the backup key if it has one. A backup key is never switched off this way.
   */
  noteRevoked(keyIds: readonly string[]): void {
    for (const id of keyIds) {
      const mine = this.#slots.live.find((key) => key.publicKey.keyId === id && key.publicKey.role === 'live');
      if (mine !== undefined && !this.#revoked.has(id)) {
        this.#revoked.add(id);
        const backup = this.signingKeys('live').length > 0;
        this.#logger.warn(
          backup
            ? `Clikgate signing: key ${id} is revoked; Live messages are now signed with the backup key`
            : `Clikgate signing: key ${id} is revoked and no other live key is loaded. Put the backup key in CLIKGATE_SIGNING_KEY (or signing.key) on this server`,
          { code: 'signing_key_revoked' },
        );
      }
    }
  }

  status(): SignerStatus {
    const keys: SignerStatus['keys'] = [];
    for (const role of ['live', 'backup', 'test'] as const) {
      for (const key of this.#slots[role]) {
        keys.push({ key_id: key.publicKey.keyId, role: key.publicKey.role, algorithm: key.publicKey.algorithm, source: key.source, revoked: this.#revoked.has(key.publicKey.keyId) });
      }
    }
    return { keys, keys_from: this.#keysFrom, mode: this.rules.mode, rules: this.#rulesName, rules_digest: this.rules.source, tables: TABLES };
  }

  /**
   * The start-up line: signing is on, which keys (by key ID, never the key) and which rules. `transport` says how
   * requests arrive: `outgoing connection`, `signing route`, or `outgoing connection and signing route`.
   */
  startupLine(transport?: string): string {
    const part = (role: KeyRole, name: string): string => {
      const keys = this.#slots[role];
      return keys.length === 0 ? `no ${name} key` : keys.map((key) => `${name} key ${key.publicKey.keyId} (${key.source})`).join(', ');
    };
    const line = `Clikgate signing is on: ${part('live', 'live')}, ${part('backup', 'backup')}, ${part('test', 'test')}; keys from ${this.#keysFrom}; rules ${this.#rulesName}; mode ${this.rules.mode}`;
    return transport === undefined ? line : `${line}; ${transport}`;
  }

  /**
   * Logs the start-up line, and the warnings a set-up carries: automatic mode, and app pages left open. Called
   * once per process by whatever starts the signer, when the first way for requests to arrive starts.
   */
  announce(transport?: string): void {
    const line = this.startupLine(transport);
    if (this.#logger.info !== undefined) this.#logger.info(line, { code: 'signing_on' });
    else this.#logger.warn(line, { code: 'signing_on' });
    if (this.rules.mode === 'automatic') {
      this.#logger.warn(AUTOMATIC_WARNING, { code: 'signing_automatic_mode' });
      return;
    }
    if (this.rules.app.paths.length === 0 && this.rules.app.otherPaths === 'allow') this.#logger.warn(OPEN_PATHS_WARNING, { code: 'signing_app_paths_open' });
    if (this.rules.web.linkDomains.length === 0 && this.rules.web.domains.some((domain) => domain.subdomains)) this.#logger.warn(WILDCARD_WARNING, { code: 'signing_wildcard_without_link_domains' });
  }

  /** @internal The logger the signer was given, for the transports that run it. */
  get logger(): SigningLogger {
    return this.#logger;
  }

  #info(): SignerInfo {
    return { core: VERSION, sdk: this.#sdk, mode: this.rules.mode, rules: this.rules.source, tables: TABLES };
  }

  #refused(id: string, found: Reason[]): RefusedResponse {
    return { protocol: 1, id, status: 'refused', reasons: found.slice(0, MAX_REASONS), signer: this.#info() };
  }

  #record(request: SigningRequest | null, response: SigningResponse): void {
    const record: DecisionRecord = {
      request_id: response.id,
      status: response.status,
      purpose: request?.purpose ?? '',
      mode: request?.mode ?? '',
      organization_id: request?.organization_id ?? '',
      publisher: request === null ? '' : (request.publisher.email ?? `api_key:${request.publisher.api_key_prefix ?? ''}`),
      reason_codes: response.status === 'refused' ? response.reasons.map((reason) => reason.code) : [],
      key_ids: response.status === 'signed' ? [...new Set(response.signatures.flat().map((signature) => signature.kid))] : [],
      documents: request?.documents.length ?? 0,
    };
    // A log line carries internal IDs only: the publisher's email goes to onDecision, not to the log
    this.#logger.debug?.(`Clikgate signing: request ${record.request_id} ${record.status}`, { ...record, publisher: request?.publisher.id ?? '' });
    try {
      this.#onDecision?.(record);
    } catch {
      this.#logger.error('Clikgate signing: the onDecision callback threw', { code: 'signing_on_decision_failed' });
    }
  }

  /**
   * `publishers.roles` names the roles that may publish, and the word `api_key` for API keys.
   * `publishers.email_domains` names the email domains of the users who may. As soon as either is set, an API
   * key publishes only when `roles` lists `api_key`.
   */
  #publisherAllowed(request: SigningRequest): boolean {
    const { emailDomains, roles } = this.rules.publishers;
    const publisher = request.publisher;
    if (publisher.type === 'api_key') return roles === null ? emailDomains === null : roles.includes('api_key');
    // The word `api_key` in the list stands for API keys: a user whose role has that name is not let in by it
    if (roles !== null && (publisher.role === 'api_key' || !roles.includes(publisher.role ?? ''))) return false;
    if (emailDomains !== null) {
      // The part after the "@", with A to Z as a to z and nothing else changed: never the runtime's case mapping
      const email = asciiLower(publisher.email ?? '');
      return emailDomains.includes(email.slice(email.lastIndexOf('@') + 1));
    }
    return true;
  }

  /**
   * The hourly limit counts requests, not offers: a request that was counted, or that comes back with this
   * signer's own state token because it is waiting for approval, is never counted again. A request is its ID
   * together with its documents: whoever sends the requests chooses the ID, so the same ID with other documents
   * is another request.
   */
  #withinLimit(request: SigningRequest, digest: string, nowSeconds: number, waiting: boolean, withdrawal = false): boolean {
    // Withdrawals that would be signed have a count of their own, beside the count of all requests
    const limit = withdrawal ? this.rules.limits.withdrawalsPerHour : this.rules.limits.requestsPerHour;
    const recent = withdrawal ? this.#recentWithdrawals : this.#recent;
    if (limit === 0) return true;
    for (const [id, seen] of recent) {
      if (seen > nowSeconds - 3600) break;
      recent.delete(id);
    }
    const key = `${request.id}:${digest}`;
    if (waiting || recent.has(key)) return true;
    if (recent.size >= limit) return false;
    recent.set(key, nowSeconds);
    return true;
  }

  static #problem(problem: DocumentProblem, index: number): Reason {
    const where = problem.path === undefined ? { document: index } : { document: index, path: problem.path };
    if (problem.code === 'not_canonical') return reasons.notCanonical(where);
    if (problem.code === 'unsupported_document') return reasons.unsupportedDocument(where);
    return reasons.invalidDocument(where);
  }

  /**
   * Decides one signing request: checks it, applies the rules and, in approval mode, the approval; then signs every
   * document with every key for its mode, or says why not. Never throws for anything in the request; throws
   * {@link SigningUnavailableError} only when a key couldn't sign.
   */
  async handle(value: unknown, options: HandleOptions = {}): Promise<SigningResponse> {
    const read = readRequest(value);
    if (!read.ok) {
      const response = this.#refused(read.id, [read.reason]);
      this.#record(null, response);
      return response;
    }
    const response = await this.#decide(read.request, options);
    this.#record(read.request, response);
    return response;
  }

  async #decide(request: SigningRequest, options: HandleOptions): Promise<SigningResponse> {
    const now = this.nowSeconds();
    const enforce = this.rules.mode !== 'automatic';
    if (request.expires_at < now) return this.#refused(request.id, [reasons.requestExpired()]);
    if (this.rules.organization !== null && request.organization_id !== this.rules.organization) return this.#refused(request.id, [reasons.organizationMismatch()]);
    if (options.modes !== undefined && !options.modes.includes(request.mode)) return this.#refused(request.id, [reasons.modeNotServed(request.mode)]);
    // Who may publish is a rule about messages and settings. A setup check has no publisher, and a withdrawal
    // only ever takes a message away
    if (enforce && request.purpose !== 'setup_check' && request.purpose !== 'withdraw' && !this.#publisherAllowed(request)) return this.#refused(request.id, [reasons.publisherNotAllowed()]);
    const keys = this.signingKeys(request.mode);
    const digest = documentsDigest(request.documents);
    const heldAlready = isHeldAlready(request, digest, keys);
    if (!this.#withinLimit(request, digest, now, heldAlready)) return this.#refused(request.id, [reasons.rateLimited()]);

    const found: Reason[] = [];
    let notice: WithdrawalNotice | null = null;
    const purpose: SignaturePurpose =
      request.purpose === 'setup_check' ? 'setup-check' : request.purpose === 'settings' ? 'inapp-settings' : request.purpose === 'withdraw' ? 'withdrawal' : 'inapp-message';
    if (request.purpose === 'settings') {
      // One settings document for the organisation and mode
      const read = request.documents.length === 1 ? readSettingsDocument(request.documents[0] as string) : null;
      if (read === null) return this.#refused(request.id, [reasons.invalidRequest()]);
      if (!read.ok) found.push(Signer.#problem(read.problem, 0));
      else {
        const d = read.document;
        const most = this.rules.delivery;
        if (d.org !== request.organization_id) found.push(reasons.organizationMismatch({ document: 0, path: '/org' }));
        else if (d.mode !== request.mode) found.push(reasons.modeMismatch({ document: 0, path: '/mode' }));
        else if (d.not_after <= now) found.push(reasons.alreadyEnded({ document: 0, path: '/not_after' }));
        // Signed settings always end. Where rules run they are signed for a limited time, like a message
        else if (enforce && d.not_after - now > this.rules.limits.maxDays * 86_400 + CLOCK_SECONDS) found.push(reasons.windowTooLong({ document: 0, path: '/not_after' }, this.rules.limits.maxDays));
        else {
          // The ceilings of the settings file apply in every mode, automatic included
          const limits: [DeliveryLimit, number][] = [
            ['per_day', most.maxPerDay],
            ['per_week', most.maxPerWeek],
            ['overlays_per_session', most.maxOverlaysPerSession],
          ];
          for (const [name, highest] of limits) {
            if (d.settings.limits[name] > highest) found.push(reasons.limitTooHigh({ document: 0, path: `/settings/limits/${name}` }, name, highest));
          }
          if (!d.settings.quiet.defaults && !most.allowQuietDefaultsOff) found.push(reasons.quietDefaultsRequired({ document: 0, path: '/settings/quiet/defaults' }));
          // Where rules run and the file lists web domains, the signed list stays inside them
          const listed = enforce && this.rules.web.domains.length > 0;
          // Settings that name no domains allow every domain: not where the file lists the ones it allows
          if (listed && d.settings.web_domains === null && found.length < MAX_REASONS) found.push(reasons.anyDomainNotAllowed({ document: 0, path: '/settings/web_domains' }));
          const hosts = listed ? (d.settings.web_domains ?? []) : [];
          for (let i = 0; i < hosts.length && found.length < MAX_REASONS; i += 1) {
            const host = hosts[i] as string;
            if (!domainAllowed(host, this.rules.web.domains)) found.push(reasons.domainNotAllowed({ document: 0, path: `/settings/web_domains/${i}` }, host));
          }
        }
      }
    } else if (request.purpose === 'withdraw') {
      // One notice. No rule about content applies to it: taking a message away is never refused for what the
      // message held. What it must bring is looked at below, once the keys are known
      const read = request.documents.length === 1 ? readWithdrawalNotice(request.documents[0] as string) : null;
      if (read === null) return this.#refused(request.id, [reasons.invalidRequest()]);
      if (!read.ok) found.push(Signer.#problem(read.problem, 0));
      else if (read.document.org !== request.organization_id) found.push(reasons.organizationMismatch({ document: 0, path: '/org' }));
      else if (read.document.mode !== request.mode) found.push(reasons.modeMismatch({ document: 0, path: '/mode' }));
      else notice = read.document;
    } else if (request.purpose === 'setup_check') {
      const check = request.documents.length === 1 ? readSetupCheck(request.documents[0] as string) : null;
      if (check === null) return this.#refused(request.id, [reasons.invalidRequest()]);
      if (!check.ok) found.push(Signer.#problem(check.problem, 0));
      else if (check.document.org !== request.organization_id) found.push(reasons.organizationMismatch({ document: 0, path: '/org' }));
      else if (check.document.mode !== request.mode) found.push(reasons.modeMismatch({ document: 0, path: '/mode' }));
    } else {
      const linkDomains = Array.isArray(request.info.link_domains) ? request.info.link_domains.filter((item): item is string => typeof item === 'string') : [];
      for (let index = 0; index < request.documents.length && found.length < MAX_REASONS; index += 1) {
        if (index > 0) await pause();
        const text = request.documents[index] as string;
        const document = readMessageDocument(text, 'request');
        if (!document.ok) {
          // A setup check where a message belongs is a request that doesn't hold together
          found.push(documentType(text) === 'setup_check' ? reasons.invalidDocument({ document: index, path: '/type' }) : Signer.#problem(document.problem, index));
          continue;
        }
        const d = document.document;
        // A published message is signed for a limited time, and not long before it starts; a preview has no
        // window of its own (the signer writes its end when it signs). Both limits leave room for clocks that differ
        const windowed = enforce && d.preview === false;
        const maxSeconds = this.rules.limits.maxDays * 86_400 + CLOCK_SECONDS;
        const maxStartSeconds = this.rules.limits.maxStartDays * 86_400 + CLOCK_SECONDS;
        if (d.org !== request.organization_id) found.push(reasons.organizationMismatch({ document: index, path: '/org' }));
        else if (d.mode !== request.mode) found.push(reasons.modeMismatch({ document: index, path: '/mode' }));
        else if ((d.preview !== false) !== (request.purpose === 'preview')) found.push(reasons.invalidDocument({ document: index, path: '/preview' }));
        else if (d.not_after !== null && d.not_after <= now) found.push(reasons.alreadyEnded({ document: index, path: '/not_after' }));
        // A signature is good for a limited time: a message with no end, or a longer one, is asked for again
        else if (windowed && (d.not_after === null || d.not_after - Math.max(now, d.not_before ?? now) > maxSeconds)) found.push(reasons.windowTooLong({ document: index, path: '/not_after' }, this.rules.limits.maxDays));
        // And it is not signed long before it starts: the rules that count are the ones in force near that time
        else if (windowed && d.not_before !== null && d.not_before - now > maxStartSeconds) found.push(reasons.startTooFar({ document: index, path: '/not_before' }, this.rules.limits.maxStartDays));
        else found.push(...checkMessage(d, this.rules, index, enforce, { linkDomains }));
      }
    }
    if (found.length > 0) return this.#refused(request.id, found);

    if (keys.length === 0) {
      const revoked = request.mode === 'live' && this.#slots.live.some((key) => this.#revoked.has(key.publicKey.keyId));
      return this.#refused(request.id, [revoked ? reasons.signingKeyRevoked() : reasons.noKeyForMode(request.mode)]);
    }

    if (request.purpose === 'withdraw') {
      // A notice is signed only for a message this signer signed, up to the version it signed: whoever sends the
      // requests can't take away a version that was never published, or the ones still to come. In every mode
      if (
        notice === null ||
        !withdrawsWhatWasSigned(
          request,
          notice,
          keys.map((key) => key.publicKey),
        )
      )
        return this.#refused(request.id, [reasons.withdrawalNotProven()]);
      // And only so many an hour
      if (!this.#withinLimit(request, digest, now, heldAlready, true)) return this.#refused(request.id, [reasons.rateLimited()]);
    }

    // What waits for a person: Live messages and Live settings; previews in a Live app unless the settings say
    // otherwise; Test messages and Test settings only when the settings ask for it. A withdrawal waits only
    // where the settings ask for that
    const waits = request.mode === 'test' ? this.rules.approval.testMessages : request.purpose !== 'preview' || this.rules.approval.livePreviews;
    // A renewal of what this signer signed, with nothing changed but its end, was approved when it was first
    // signed: nobody is asked again, unless the settings want a person every time
    const renewal =
      this.rules.mode === 'approval' &&
      waits &&
      this.rules.approval.renewUnchanged &&
      renewsWhatWasSigned(
        request,
        keys.map((key) => key.publicKey),
        now,
      );
    if (renewal) {
      // The request's ID and nothing of its documents or of a key
      const line = `Clikgate signing: request ${request.id} is a renewal of unchanged content and was signed without a second approval`;
      const fields = { code: 'signing_renewed_unchanged', request_id: request.id };
      if (this.#logger.info !== undefined) this.#logger.info(line, fields);
      else this.#logger.warn(line, fields);
    }
    if (this.rules.mode === 'approval' && request.purpose !== 'setup_check' && (request.purpose !== 'withdraw' || this.rules.approval.withdrawals) && waits && !renewal) {
      const notified = this.#notified;
      const outcome = await approvalStep({
        request,
        digest,
        keys,
        nowSeconds: now,
        timeoutHours: this.rules.approval.timeoutHours,
        callback: this.#approve,
        webhook: this.rules.approval.webhook,
        links: this.rules.approval.links,
        secret: this.#secret,
        fetch: this.#fetch ?? nodeFetch(),
        warn: (code, message) => {
          // A request that waits for its link is offered again every minute: it is told once an hour
          if (code === 'approval_links_limit') {
            const key = `${request.id}:${digest}`;
            const told = this.#waitingForLink.get(key);
            if (told !== undefined && told > now - 3600) return;
            forget(this.#waitingForLink, now);
            this.#waitingForLink.set(key, now);
          }
          this.#logger.warn(`Clikgate signing: ${message}`, { code });
        },
        notified: {
          has: (key) => notified.has(key),
          add: (key, nowSeconds) => {
            forget(notified, nowSeconds);
            notified.set(key, nowSeconds);
          },
          sentInTheLastHour: (nowSeconds) => {
            let count = 0;
            for (const sent of notified.values()) if (sent > nowSeconds - 3600) count += 1;
            return count;
          },
        },
      });
      if (outcome.outcome === 'refused') return this.#refused(request.id, [reasons.refusedByApprover()]);
      if (outcome.outcome === 'timed_out') return this.#refused(request.id, [reasons.approvalTimedOut()]);
      if (outcome.outcome === 'held') {
        const held: HeldResponse = {
          protocol: 1,
          id: request.id,
          status: 'held',
          hold: { code: 'waiting_for_approval', message: "Waiting for approval in your organisation's system", retry_after: outcome.retryAfter },
          signer_state: outcome.state,
          signer: this.#info(),
        };
        return held;
      }
    }

    const signatures: Signature[][] = [];
    // A preview lasts half an hour from the moment it is signed, however long it waited for a person: its end
    // is written now, into the text that is signed, and the answer carries that text
    const preview = request.purpose === 'preview';
    const previewEnd = this.nowSeconds() + PREVIEW_SECONDS;
    const signedDocuments = preview ? request.documents.map((text) => previewWithEnd(text, previewEnd)) : request.documents;
    try {
      for (const text of signedDocuments) {
        const bytes = utf8(text);
        const forDocument: Signature[] = [];
        for (const key of keys) forDocument.push(await signDocument(key, purpose, bytes));
        signatures.push(forDocument);
      }
    } catch (error) {
      // The key (a vault, usually) couldn't sign. That is not a refusal: the request stays open and is tried again
      const why = redact(error instanceof Error ? error.message : 'unknown error');
      this.#logger.error(`Clikgate signing: request ${request.id} could not be signed: ${why}`, { code: 'signing_failed', request_id: request.id });
      throw new SigningUnavailableError(why);
    }
    const signed: SignedResponse = preview
      ? { protocol: 1, id: request.id, status: 'signed', signatures, signed_documents: signedDocuments, signer: this.#info() }
      : { protocol: 1, id: request.id, status: 'signed', signatures, signer: this.#info() };
    return signed;
  }

  /**
   * Revokes the main key: makes a revocation notice for it, signed with the backup key, and from then on signs
   * Live messages with the backup key in this process. With several main keys loaded it is the first one that
   * isn't revoked yet. The notice must reach Clikgate (an SDK's `signing.revoke` sends it; otherwise send what
   * this returns), and the other servers need the backup key in their `key` slot. This can't be undone.
   */
  async revoke(which: 'live', organization?: string): Promise<{ signed: string; signatures: Signature[]; revoked_kid: string }> {
    if (which !== 'live') throw new SigningConfigurationError('signing_key_invalid', "Only the main key can be revoked: revoke('live')");
    const org = organization ?? this.rules.organization;
    if (org === null || org === undefined) throw new SigningConfigurationError('signing_rules_invalid', 'Give your organisation ID: revoke(\'live\', \'org_…\'), or set "organization" in the signing settings');
    const backup = this.#slots.backup[0];
    if (backup === undefined) throw new SigningConfigurationError('signing_no_keys', 'Revoking needs the backup key: set CLIKGATE_SIGNING_BACKUP_KEY (or signing.backup_key) where you run this');
    const target = this.#slots.live.find((key) => key.publicKey.role === 'live' && !this.#revoked.has(key.publicKey.keyId));
    if (target === undefined) throw new SigningConfigurationError('signing_no_keys', 'There is no main key loaded here to revoke');
    const signed = writeRevocationNotice(org, target.publicKey.keyId, this.nowSeconds());
    const signatures = [await signDocument(backup, 'revocation', utf8(signed))];
    this.#revoked.add(target.publicKey.keyId);
    this.#logger.warn(
      `Clikgate signing: key ${target.publicKey.keyId} is revoked. Live messages are now signed with the backup key ${backup.publicKey.keyId}. On every signing server, put the backup key in CLIKGATE_SIGNING_KEY (or signing.key)`,
      { code: 'signing_key_revoked' },
    );
    return { signed, signatures, revoked_kid: target.publicKey.keyId };
  }
}

interface Loaded {
  slots: Record<KeyRole, KeyInput[]>;
  keysFrom: KeySource;
  rules: Rules;
  rulesName: string;
}

function readRules(options: SignerOptions, env: Record<string, string | undefined>): { rules: Rules; name: string } {
  const given = options.rules;
  try {
    if (isRules(given)) return { rules: given, name: given.source === 'built-in' ? 'built-in' : 'code' };
    if (typeof given === 'object' && given !== null) return { rules: loadRules(given), name: 'code' };
    const path = typeof given === 'string' ? given : env.CLIKGATE_SIGNING_RULES;
    if (path === undefined || path === '') return { rules: loadRules(null), name: 'built-in' };
    let content: string | Uint8Array;
    try {
      // The file's bytes, so that a file that isn't UTF-8 stops the load instead of being read with repairs
      content = (options.readFile ?? ((file: string): Uint8Array => new Uint8Array(readFileSync(file))))(path);
    } catch {
      throw new SigningConfigurationError('signing_rules_invalid', `The signing settings file can't be read: ${path}`);
    }
    // The file was read and is a settings file: its path is shown whole. A path is not a secret
    return { rules: parseRules(content), name: redactKeys(path) };
  } catch (error) {
    if (error instanceof RulesError) throw new SigningConfigurationError('signing_rules_invalid', error.message);
    throw error;
  }
}

function load(options: SignerOptions): Loaded | null {
  const env = options.env ?? process.env;
  const { rules, name } = readRules(options, env);
  let slots: Record<KeyRole, KeyInput[]>;
  let keysFrom: KeySource;
  const inCode = { live: list(options.key), backup: list(options.backupKey), test: list(options.testKey) };
  // First match wins, and sources are never mixed: keys in code, then the settings file's, then the environment's
  if (inCode.live.length + inCode.backup.length + inCode.test.length > 0) {
    slots = inCode;
    keysFrom = 'code';
  } else if (rules.keys !== null && rules.keys.live.length + rules.keys.backup.length + rules.keys.test.length > 0) {
    slots = { live: [...rules.keys.live], backup: [...rules.keys.backup], test: [...rules.keys.test] };
    keysFrom = 'the settings file';
  } else {
    slots = { live: split(env.CLIKGATE_SIGNING_KEY), backup: split(env.CLIKGATE_SIGNING_BACKUP_KEY), test: split(env.CLIKGATE_SIGNING_TEST_KEY) };
    keysFrom = 'the environment';
  }
  if (slots.live.length + slots.backup.length + slots.test.length === 0) return null;
  return { slots, keysFrom, rules, rulesName: name };
}

function localKey(input: KeyInput, slot: KeyRole): SigningKey | null {
  if (typeof input !== 'string') {
    if (!SLOT_ROLES[slot].includes(input.publicKey.role)) {
      throw new SigningConfigurationError('signing_key_wrong_slot', `signing.${SLOT_NAME[slot]} holds a ${input.publicKey.role} key. It takes ${SLOT_ROLES[slot].join(' or ')} keys`);
    }
    return input;
  }
  if (isVaultReference(input)) return null;
  let secret;
  try {
    secret = parseSecretKey(input);
  } catch (error) {
    // The key's own text never reaches the message
    throw new SigningConfigurationError('signing_key_invalid', `signing.${SLOT_NAME[slot]}: ${error instanceof KeyError ? error.message : 'not a signing key'}`);
  }
  if (!SLOT_ROLES[slot].includes(secret.role)) {
    throw new SigningConfigurationError(
      'signing_key_wrong_slot',
      `signing.${SLOT_NAME[slot]} holds a ${secret.role} key. It takes ${SLOT_ROLES[slot].join(' or ')} keys`,
    );
  }
  return localSigningKey(secret);
}

/**
 * Checks everything about the signing set-up that can be checked without the network: key text and slots, the
 * settings file, the request key, the address list. Throws {@link SigningConfigurationError}. Returns false when
 * signing is off (no keys, or `enabled: false`).
 */
export function checkSignerOptions(options: SignerOptions = {}): boolean {
  if (options.enabled === false) return false;
  const loaded = load(options);
  if (loaded === null) return false;
  for (const role of ['live', 'backup', 'test'] as const) for (const input of loaded.slots[role]) localKey(input, role);
  ranges(options);
  requestKey(options);
  approvalReady(loaded.rules, options);
  return true;
}

function ranges(options: SignerOptions): AddressRange[] | null {
  const given = options.allowedIps ?? split((options.env ?? process.env).CLIKGATE_SIGNING_ALLOWED_IPS);
  if (given.length === 0) return null;
  return given.map((item) => {
    const range = readAddressRange(item);
    if (range === null) throw new SigningConfigurationError('signing_allowed_ips_invalid', `signing.allowed_ips: "${item}" isn't an address or a range such as 203.0.113.0/24`);
    return range;
  });
}

function requestKey(options: SignerOptions): string | null {
  const key = options.requestKey ?? (options.env ?? process.env).CLIKGATE_SIGNING_REQUEST_KEY;
  if (key === undefined || key === '') return null;
  if (!/^cgrk_[a-z2-7]{52}$/.test(key)) {
    throw new SigningConfigurationError('signing_request_key_invalid', 'signing.request_key must be the request key from Settings › Signing (it starts with "cgrk" and an underscore)');
  }
  return key;
}

/** How many proxies of the organisation's own stand in front of the route: the option, else `CLIKGATE_SIGNING_TRUSTED_PROXIES`. */
function trustedProxies(options: SignerOptions): number {
  if (options.trustedProxies !== undefined) return Number.isInteger(options.trustedProxies) && options.trustedProxies >= 0 && options.trustedProxies <= 9 ? options.trustedProxies : 0;
  const text = (options.env ?? process.env).CLIKGATE_SIGNING_TRUSTED_PROXIES ?? '';
  return /^[0-9]$/.test(text) ? Number(text) : 0;
}

function approvalReady(rules: Rules, options: SignerOptions): void {
  if (rules.mode === 'approval' && options.approve === undefined && rules.approval.webhook === null && rules.approval.links === null) {
    throw new SigningConfigurationError(
      'signing_approval_not_set_up',
      'Approval mode needs a way to ask your people: signing.approve in code, or "approval.webhook" or "approval.links" in the signing settings',
    );
  }
}

/**
 * Makes the signer from the options, the settings file and the environment. Returns null when signing is off: no
 * keys anywhere, or `enabled: false`. Throws {@link SigningConfigurationError} for a set-up that can't work.
 *
 * Keys come from one place only, the first that has any: the options, the settings file's `keys`, the environment
 * (`CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY`, `CLIKGATE_SIGNING_TEST_KEY`).
 */
export async function createSigner(options: SignerOptions = {}): Promise<Signer | null> {
  if (options.enabled === false) return null;
  const loaded = load(options);
  if (loaded === null) return null;
  const allowed = ranges(options);
  const routeKey = requestKey(options);
  approvalReady(loaded.rules, options);
  const slots: Record<KeyRole, SigningKey[]> = { live: [], backup: [], test: [] };
  for (const role of ['live', 'backup', 'test'] as const) {
    for (const input of loaded.slots[role]) {
      let key = localKey(input, role);
      if (key === null) {
        try {
          key = await (options.vault ?? vaultResolver({ ...(options.fetch === undefined ? {} : { fetch: options.fetch }), ...(options.env === undefined ? {} : { env: options.env }), ...(options.now === undefined ? {} : { now: options.now }), ...(options.readFile === undefined ? {} : { readFile: options.readFile as (path: string) => string }) }))(input as string, role);
        } catch (error) {
          if (error instanceof SigningConfigurationError) throw error;
          throw new SigningConfigurationError('signing_vault_unavailable', `signing.${SLOT_NAME[role]}: the key vault key can't be used: ${error instanceof Error ? error.message : 'unknown error'}`);
        }
      }
      if (slots[role].some((item) => item.publicKey.keyId === key.publicKey.keyId)) continue;
      const listed = loaded.rules.publicKeys;
      // A listed key is listed with its role: a key listed as a test key can't be loaded as a live one
      if (listed.length > 0 && !listed.some((item) => item.keyId === key.publicKey.keyId && item.role === key.publicKey.role)) {
        throw new SigningConfigurationError('signing_key_not_listed', `signing.${SLOT_NAME[role]}: key ${key.publicKey.keyId} isn't one of "public_keys" in the signing settings as a ${key.publicKey.role} key`);
      }
      slots[role].push(key);
    }
  }
  return new Signer({ slots, rules: loaded.rules, keysFrom: loaded.keysFrom, rulesName: loaded.rulesName, allowedRanges: allowed, requestKey: routeKey, trustedProxies: trustedProxies(options), options });
}
