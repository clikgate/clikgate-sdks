// What a provider's answer means (SPEC 41.3). `retry` is for one thing: it is certain that nothing was sent.
import { withNote } from '../messages/note.js';
import { outcome, type SendOutcome } from '../messages/outcomes.js';
import { NoAnswer, type Answer, type Ask, type Exchange } from './http.js';

/** @internal What became of one call, and what this server's log says about it: a status and a code, never a text. */
export interface Result {
  outcome: SendOutcome;
  note: string;
}

const CODE = /^[A-Za-z0-9_.-]{1,60}$/;

/** @internal */
export const result = (value: SendOutcome, status: number | string, code?: unknown): Result => {
  const shown = typeof code === 'number' ? String(code) : code;
  return { outcome: value, note: typeof shown === 'string' && CODE.test(shown) ? `${status} ${shown}` : String(status) };
};

/** @internal The outcome a connector gives back, with its note for the log. */
export const told = (connector: string, { outcome: value, note }: Result): SendOutcome => (value.status === 'accepted' ? value : withNote(value, `${connector}: ${note}`));

/** @internal `Retry-After`, when it is a whole number of seconds. */
export function retryAfter(answer: Answer): number | undefined {
  const value = answer.headers['retry-after'];
  return value !== undefined && /^[0-9]{1,9}$/.test(value) ? Number(value) : undefined;
}

/** @internal An answer's body as JSON; undefined when it isn't. */
export function bodyOf(answer: Answer): unknown {
  try {
    return JSON.parse(answer.text) as unknown;
  } catch {
    return undefined;
  }
}

/** @internal `value[a][b]…` where each step is there. */
export function at(value: unknown, ...path: Array<string | number>): unknown {
  let found = value;
  for (const step of path) {
    if (typeof found !== 'object' || found === null || !Object.prototype.hasOwnProperty.call(found, step)) return undefined;
    found = (found as Record<string | number, unknown>)[step];
  }
  return found;
}

/** @internal The table for an answer no rule of the provider's own applies to. */
export function byStatus(answer: Answer, code?: unknown): Result {
  const { status } = answer;
  if (status >= 200 && status < 300) return result(outcome.accepted(), status);
  if (status === 429) return result(outcome.retry('rate_limited', retryAfter(answer)), status, code);
  if ((status >= 300 && status < 400) || status === 401 || status === 402 || status === 403 || status === 404) return result(outcome.failed('not_configured'), status, code);
  if (status >= 400 && status < 500 && status !== 408) return result(outcome.failed('provider_rejected'), status, code);
  return result(outcome.failed('internal'), status, code);
}

/** @internal There was a 2xx, and whether it was taken can't be read from it. */
export const unreadable = (): Result => result(outcome.failed('internal'), 'unreadable');

/** @internal One call that can send: made once, never again. */
export async function call(exchange: Exchange, ask: Ask, read: (answer: Answer) => Result): Promise<Result> {
  let answer: Answer;
  try {
    answer = await exchange(ask);
  } catch (error) {
    const kind = error instanceof NoAnswer ? error.kind : 'lost';
    return result(kind === 'not_connected' ? outcome.retry('provider_unavailable') : outcome.failed('internal'), kind);
  }
  return read(answer);
}
