// The loop under every outgoing connection (SPEC.md, "The outgoing connection"): ask with a long poll, hand out what
// came back, pace the next turn. It knows nothing of what is asked for: a connection says what one turn does, what
// a failure was and what to log.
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

/** What a connection does in the loop. */
export interface LeaseTurns {
  /** One turn. Returns how many requests it was given; throws when Clikgate can't be reached or refuses the call. */
  turn(): Promise<number>;
  /** True when there is nothing to ask for now: the loop looks again after a minute. */
  idle?(): boolean;
  /** The HTTP status Clikgate refused a turn with, or null when it never answered. */
  statusOf(error: unknown): number | null;
  /** A turn was refused with 401 or 403; `first` until a turn works again. */
  refused(error: unknown, first: boolean): void;
  /** The third turn in a row failed. */
  unreachable(): void;
}

export interface LeaseLoopOptions {
  // Seams
  sleep?: ((ms: number) => Promise<void>) | undefined;
  random?: (() => number) | undefined;
}

export class LeaseLoop {
  private running = false;
  private loop: Promise<void> | null = null;

  constructor(
    private readonly turns: LeaseTurns,
    private readonly options: LeaseLoopOptions = {},
  ) {}

  get started(): boolean {
    return this.running;
  }

  /** Starts the turns in the background. It never throws and never keeps the process alive. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
  }

  private async run(): Promise<void> {
    const sleep = this.options.sleep ?? defaultSleep;
    const random = this.options.random ?? Math.random;
    let failures = 0;
    let refusedBefore = false;
    while (this.running) {
      try {
        const started = Date.now();
        const given = await this.turns.turn();
        failures = 0;
        refusedBefore = false;
        if (this.turns.idle?.() === true) await sleep(AUTH_BACKOFF_MS);
        // A long poll paces the loop by itself. An empty answer that came back at once (no waiting asked for, or
        // a server that didn't wait) must not turn into a busy loop
        else if (given === 0 && Date.now() - started < MIN_POLL_INTERVAL_MS) await sleep(MIN_POLL_INTERVAL_MS);
      } catch (error) {
        if (!this.running) break;
        const status = this.turns.statusOf(error);
        if (status === 401 || status === 403) {
          this.turns.refused(error, !refusedBefore);
          refusedBefore = true;
          await sleep(AUTH_BACKOFF_MS);
        } else {
          failures += 1;
          if (failures === 3) this.turns.unreachable();
          await sleep(backoffMs(failures, random()));
        }
      }
    }
  }

  /** Stops the turns. A poll that is waiting is left to end by itself; its answer is no longer used. */
  async stop(): Promise<void> {
    this.running = false;
    // The loop may be waiting on a timer that doesn't keep the process alive. This wait has someone waiting for it, so
    // it does, for 100 ms at most: otherwise the process could end with the stop still pending
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.loop ?? Promise.resolve(), new Promise((resolve) => (timer = setTimeout(resolve, 100)))]);
    clearTimeout(timer);
  }
}
