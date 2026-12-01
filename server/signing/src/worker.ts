// The outgoing connection (SPEC.md, "The outgoing connection"): the signer asks Clikgate for work with a long poll,
// decides each request it is given, and sends the answer back. Nothing is opened for Clikgate to call in; several
// servers can run this at once, and Clikgate gives each request to one of them.
import { randomBytes } from 'node:crypto';
import { ApiError, type ClikgateApi, type LeasedRequest } from './api.js';
import type { Signer, SigningLogger } from './engine.js';
import { VERSION } from './version.js';

export interface WorkerOptions {
  /** How long one poll may wait for a request, in seconds (0 to 25). 0 asks and returns at once. Default 25. */
  waitSeconds?: number;
  /** How many requests one poll may bring back (1 to 10). Default 4. */
  maxRequests?: number;
  logger?: SigningLogger;
  /** The SDK this runs in, for Clikgate's list of connected servers. */
  sdk?: string;
  // Seams
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    // Waiting between polls never keeps a process alive
    setTimeout(resolve, ms).unref();
  });

/** The shortest time between two polls that brought nothing, in milliseconds. */
export const MIN_POLL_INTERVAL_MS = 1000;
/** The longest wait after a failed poll, in milliseconds. */
export const MAX_BACKOFF_MS = 30_000;
/** The wait after Clikgate refused the API key, in milliseconds. */
export const AUTH_BACKOFF_MS = 60_000;

/** Full jitter: a random wait up to 500 ms doubled for each failure in a row, capped at 30 s. */
export function backoffMs(failures: number, random: number): number {
  return Math.floor(random * Math.min(MAX_BACKOFF_MS, 500 * 2 ** Math.min(failures, 16)));
}

export class SigningWorker {
  /** A random name for this process, so Clikgate can tell servers apart. Not a secret. */
  readonly workerId = randomBytes(16).toString('hex');
  private running = false;
  private loop: Promise<void> | null = null;
  private authWarned = false;

  constructor(
    private readonly signer: Signer,
    private readonly api: ClikgateApi,
    private readonly options: WorkerOptions = {},
  ) {}

  private get logger(): SigningLogger | undefined {
    return this.options.logger;
  }

  /** The modes this worker can sign for: those it has keys for, and with a test API key only Test. */
  modes(): Array<'live' | 'test'> {
    const out: Array<'live' | 'test'> = [];
    if (this.api.mode === 'live' && this.signer.signingKeys('live').length > 0) out.push('live');
    if (this.signer.signingKeys('test').length > 0) out.push('test');
    return out;
  }

  private async answer(leased: LeasedRequest): Promise<void> {
    // Only the modes this server's API key covers: Clikgate is told which they are, and isn't taken at its word.
    // (Whether a key is loaded for the mode is the signer's own answer: no_key_for_mode, signing_key_revoked.)
    const response = await this.signer.handle(leased.request, { modes: this.api.mode === 'live' ? ['live', 'test'] : ['test'] });
    const taken = await this.api.result(response.id, leased.lease_id, response);
    if (taken === 'signature_rejected') {
      this.logger?.error("Clikgate signing: Clikgate didn't accept this server's signature. The public keys in Settings › Signing don't match the keys loaded here", {
        code: 'signing_signature_rejected',
        request_id: response.id,
      });
    } else if (taken === 'key_revoked') {
      this.logger?.error('Clikgate signing: this server signed with a revoked key. Put the backup key in CLIKGATE_SIGNING_KEY (or signing.key) here', {
        code: 'signing_key_revoked',
        request_id: response.id,
      });
    } else if (taken !== 'accepted') {
      // Another server answered first, or this one was too slow: nothing to do
      this.logger?.debug?.(`Clikgate signing: request ${response.id} was already answered (${taken})`, { code: 'signing_result_not_needed' });
    }
  }

  /**
   * One poll: asks for requests, decides each and sends the answers. Returns how many requests it was given.
   * Throws when Clikgate can't be reached or refuses the call.
   */
  async pollOnce(): Promise<number> {
    const modes = this.modes();
    if (modes.length === 0) return 0;
    const status = this.signer.status();
    const max = Math.max(1, Math.min(10, this.options.maxRequests ?? 4));
    const lease = await this.api.lease({
      protocol: 1,
      worker_id: this.workerId,
      wait_seconds: Math.max(0, Math.min(25, this.options.waitSeconds ?? 25)),
      max_requests: max,
      modes,
      keys: status.keys.filter((key) => !key.revoked).map((key) => ({ kid: key.key_id, role: key.role })),
      signer: { core: VERSION, sdk: this.options.sdk ?? `clikgate-signing/${VERSION}`, mode: status.mode, rules: status.rules_digest, tables: status.tables },
    });
    this.signer.noteRevoked(lease.revoked_key_ids);
    // At most what was asked for, one after another: a poll never costs more than its requests, and never all at once
    const requests = lease.requests.slice(0, max);
    for (const leased of requests) {
      try {
        await this.answer(leased);
      } catch {
        this.logger?.warn("Clikgate signing: an answer couldn't be sent; Clikgate will offer the request again", { code: 'signing_result_failed' });
      }
    }
    return requests.length;
  }

  /** Starts polling in the background. It never throws and never keeps the process alive. */
  start(): void {
    if (this.running) return;
    if (this.api.mode === 'test' && this.signer.signingKeys('live').length > 0) {
      this.logger?.warn('Clikgate signing: this server holds a live signing key but is connected with a test API key. It takes Test requests only; a Live request is refused here', { code: 'signing_test_api_key' });
    }
    this.running = true;
    this.loop = this.run();
  }

  private async run(): Promise<void> {
    const sleep = this.options.sleep ?? defaultSleep;
    const random = this.options.random ?? Math.random;
    let failures = 0;
    while (this.running) {
      try {
        const started = Date.now();
        const given = await this.pollOnce();
        failures = 0;
        this.authWarned = false;
        if (this.modes().length === 0) await sleep(AUTH_BACKOFF_MS);
        // A long poll paces the loop by itself. An empty answer that came back at once (no waiting asked for, or
        // a server that didn't wait) must not turn into a busy loop
        else if (given === 0 && Date.now() - started < MIN_POLL_INTERVAL_MS) await sleep(MIN_POLL_INTERVAL_MS);
      } catch (error) {
        if (!this.running) break;
        const refused = error instanceof ApiError && (error.status === 401 || error.status === 403);
        if (refused) {
          if (!this.authWarned) {
            this.logger?.error('Clikgate signing: Clikgate refused the API key for the signing connection. Signing waits until the key works', { code: 'signing_connection_refused' });
            this.authWarned = true;
          }
          await sleep(AUTH_BACKOFF_MS);
        } else {
          failures += 1;
          if (failures === 3) this.logger?.warn("Clikgate signing: Clikgate can't be reached. Publishing waits; trying again", { code: 'signing_connection_failed' });
          await sleep(backoffMs(failures, random()));
        }
      }
    }
  }

  /** Stops polling. A poll that is waiting is left to end by itself; its answer is no longer used. */
  async stop(): Promise<void> {
    this.running = false;
    await Promise.race([this.loop ?? Promise.resolve(), new Promise((resolve) => setTimeout(resolve, 100).unref())]);
  }
}
