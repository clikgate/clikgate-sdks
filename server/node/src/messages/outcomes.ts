/** Why a message was skipped. */
export type SkippedCode = 'customer_not_found' | 'no_contact' | 'opted_out' | 'missing_variable';
/** Why a message can't be sent. */
export type FailedCode = 'content_refused' | 'link_not_allowed' | 'provider_rejected' | 'not_configured' | 'internal';
/** Why a message should be offered again: only when it is certain that nothing was sent. */
export type RetryCode = 'rate_limited' | 'provider_unavailable' | 'values_unavailable' | 'internal';

/** What became of one message: a fixed word and a fixed code. Nothing else ever goes to Clikgate. */
export type SendOutcome =
  | { status: 'accepted' }
  | { status: 'skipped'; code: SkippedCode }
  | { status: 'failed'; code: FailedCode }
  | { status: 'retry'; code: RetryCode; retryAfterSeconds?: number };

/**
 * The outcomes a send function (or `onContact`) can return.
 *
 * @example
 * import { outcome } from '@clikgate/node';
 * if (answer.status === 429) return outcome.retry('rate_limited', 120);
 */
export const outcome = {
  /** The provider took the message. */
  accepted: (): SendOutcome => ({ status: 'accepted' }),
  /** This customer doesn't get the message. `opted_out` also records the opt-out. */
  skipped: (code: SkippedCode): SendOutcome => ({ status: 'skipped', code }),
  /** It can't be sent, and another try won't help. */
  failed: (code: FailedCode): SendOutcome => ({ status: 'failed', code }),
  /** Nothing was sent, for certain: Clikgate offers it again, after `retryAfterSeconds` (30 to 21 600) when given. */
  retry: (code: RetryCode, retryAfterSeconds?: number): SendOutcome => ({ status: 'retry', code, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) }),
} as const;

/** @internal */
export const CODES: Readonly<Record<string, readonly string[]>> = {
  accepted: [],
  skipped: ['customer_not_found', 'no_contact', 'opted_out', 'missing_variable'],
  failed: ['content_refused', 'link_not_allowed', 'provider_rejected', 'not_configured', 'internal'],
  retry: ['rate_limited', 'provider_unavailable', 'values_unavailable', 'internal'],
};
const MIN_RETRY_AFTER = 30;
const MAX_RETRY_AFTER = 21_600;

/** @internal An outcome as it goes to Clikgate. */
export interface WireOutcome {
  status: 'accepted' | 'skipped' | 'failed' | 'retry';
  code?: string;
  retry_after_seconds?: number;
  /** Of the handling it is the answer of. */
  attempt_id?: string;
}

/** @internal */
export const isOutcome = (value: unknown): value is { status: string; code?: unknown; retryAfterSeconds?: unknown } =>
  typeof value === 'object' && value !== null && typeof (value as { status?: unknown }).status === 'string' && Object.prototype.hasOwnProperty.call(CODES, (value as { status: string }).status);

/** @internal The wire form: only a known word and a code of its row pass. Null when the code isn't one. */
export function wireOutcome(value: { status: string; code?: unknown; retryAfterSeconds?: unknown }): WireOutcome | null {
  const status = value.status as WireOutcome['status'];
  if (status === 'accepted') return { status };
  if (typeof value.code !== 'string' || !(CODES[status] as readonly string[]).includes(value.code)) return null;
  const out: WireOutcome = { status, code: value.code };
  const after = value.retryAfterSeconds;
  if (status === 'retry' && typeof after === 'number' && !Number.isNaN(after)) out.retry_after_seconds = Math.min(MAX_RETRY_AFTER, Math.max(MIN_RETRY_AFTER, Math.ceil(after)));
  return out;
}
