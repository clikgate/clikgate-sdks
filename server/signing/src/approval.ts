// Approval (SPEC.md, "Approval"): in approval mode a request waits until a person in the organisation's own system
// says yes. The signer keeps nothing between requests: what it must remember travels in tokens that it signs with
// its own key, which Clikgate stores and sends back but can't make or change.
//
// Every decision, however it arrives, names the exact documents it is for (`documents_sha256`). A decision that
// doesn't is no decision: whoever controls Clikgate could otherwise send a harmless message, wait for the
// approval, and offer the same request ID again with other documents.
import { readServiceAddress } from './address.js';
import { base64UrlDecode, base64UrlEncode, firstCodePoints, hexEncode, hmacSha256, isWellFormed, utf8, utf8Decode } from './bytes.js';
import { CanonicalError, canonicalize, isCanonicalObject, parseCanonical, type CanonicalObject } from './canonical.js';
import { FOLD_REMOVE, inRanges } from './data.js';
import { readMessageDocument, readSettingsDocument, type WithdrawalNotice } from './document.js';
import type { PublicKey, SigningKey } from './keys.js';
import type { Person, RequestPurpose, SigningRequest } from './request.js';
import type { ApprovalLinks, ApprovalWebhook } from './rules-file.js';
import { signDocument, verifyDocument } from './signature.js';

export type ApprovalDecision = 'approved' | 'refused' | 'pending';

export interface ApprovalAnswer {
  decision: ApprovalDecision;
  /** The hash of the documents the decision is for. Without it, `approved` and `refused` count as `pending`. */
  documents_sha256?: string;
  /** Who decided, for the organisation's own records. */
  approver?: string;
}

/** What an approver is asked about: the request as Clikgate sent it, with the hash that names its documents. */
export interface ApprovalView {
  id: string;
  purpose: RequestPurpose;
  mode: 'live' | 'test';
  organization_id: string;
  publisher: Person;
  approver: Person | null;
  info: Record<string, unknown>;
  /** The canonical text of each document. */
  documents: string[];
  /** One hash for these documents, in this order. An approval is for this hash and nothing else. */
  documents_sha256: string;
}

/** The view a callback gets: the same, with the two ways to answer for the documents a person decided about. */
export interface ApprovalCallbackView extends ApprovalView {
  /**
   * `{decision: 'approved', documents_sha256}` for the documents your tool approved: `documentsSha256` is the
   * hash your tool stored when the person decided. It counts only when it is the hash of the documents in front
   * of the signer now, so a decision can never move to other documents.
   */
  approve(documentsSha256: string, approver?: string): ApprovalAnswer;
  /** `{decision: 'refused', documents_sha256}`, in the same way. */
  refuse(documentsSha256: string, approver?: string): ApprovalAnswer;
}

/**
 * The organisation's own answer for a request: look it up in, or add it to, your own approval tool. Called each
 * time the request is offered, so answer `pending` until a person has decided. Keep what was approved by
 * `documents_sha256`, never by the request's ID alone, and answer with `request.approve(storedHash)` or
 * `request.refuse(storedHash)`: the hash your tool kept, not the one of the request in front of it.
 */
export type ApprovalCallback = (request: ApprovalCallbackView) => ApprovalDecision | ApprovalAnswer | Promise<ApprovalDecision | ApprovalAnswer>;

/**
 * The one HTTP call the core needs. `timeoutMs` covers the whole call and `maxBytes` the whole answer; redirects
 * are never followed.
 */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; timeoutMs?: number; maxBytes?: number },
) => Promise<{ status: number; headers?: Record<string, string>; text(): Promise<string>; bytes?(): Promise<Uint8Array> }>;

// TOKENS

/** `<base64url of canonical JSON>.<key ID>.<signature>`, signed for the purpose `approval`. */
export async function makeToken(key: SigningKey, payload: Record<string, unknown>): Promise<string> {
  const text = utf8(canonicalize(payload));
  const signature = await signDocument(key, 'approval', text);
  return `${base64UrlEncode(text)}.${signature.kid}.${signature.sig}`;
}

/** The payload of a token and the key that signed it, only when one of `keys` did, for the purpose `approval`. Never throws. */
export function readSignedToken(token: string, keys: readonly PublicKey[]): { payload: CanonicalObject; keyId: string } | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const bytes = base64UrlDecode(parts[0] as string);
  const key = keys.find((item) => item.keyId === parts[1]);
  if (bytes === null || key === undefined) return null;
  if (!verifyDocument(key, 'approval', bytes, { kid: parts[1] as string, sig: parts[2] as string })) return null;
  try {
    const value = parseCanonical(utf8Decode(bytes) ?? '');
    return isCanonicalObject(value) && value.v === 1 ? { payload: value, keyId: key.keyId } : null;
  } catch (error) {
    if (error instanceof CanonicalError) return null;
    throw error;
  }
}

/** The payload of a token, only when one of `keys` signed it for the purpose `approval`. Never throws. */
export function readToken(token: string, keys: readonly PublicKey[]): CanonicalObject | null {
  return readSignedToken(token, keys)?.payload ?? null;
}

export const view = (request: SigningRequest, digest: string): ApprovalView => ({
  id: request.id,
  purpose: request.purpose,
  mode: request.mode,
  organization_id: request.organization_id,
  publisher: request.publisher,
  approver: request.approver,
  info: request.info,
  documents: request.documents,
  documents_sha256: digest,
});

// THE STEP

/** What the signer remembers inside one process: which requests it already sent a link for, and when. */
export interface NotifiedMemory {
  has(key: string): boolean;
  add(key: string, nowSeconds: number): void;
  /** How many links this process sent in the hour before `nowSeconds`. */
  sentInTheLastHour(nowSeconds: number): number;
}

export interface ApprovalContext {
  request: SigningRequest;
  digest: string;
  /** The keys this request would be signed with: the first signs tokens, any of them verifies one. */
  keys: readonly SigningKey[];
  nowSeconds: number;
  timeoutHours: number;
  callback: ApprovalCallback | undefined;
  webhook: ApprovalWebhook | null;
  links: ApprovalLinks | null;
  /** Reads a secret by the name of its environment variable. */
  secret: (name: string) => string | undefined;
  fetch: FetchLike;
  warn: (code: string, message: string) => void;
  /** Requests a link was already sent for, by this process. */
  notified?: NotifiedMemory;
}

export type ApprovalOutcome =
  | { outcome: 'approved'; approver: string | null }
  | { outcome: 'refused'; approver: string | null }
  | { outcome: 'timed_out' }
  | { outcome: 'held'; state: string; retryAfter: number };

const LINK_HOURS = 168;
/** The longest an approval tool may take to answer, and the most it may answer with. */
const WEBHOOK_TIMEOUT_MS = 10_000;
const WEBHOOK_MAX_BYTES = 65_536;

/**
 * An answer as the step uses it. Anything that isn't a decision is `pending`, and so is a decision that doesn't
 * name the documents in front of the signer.
 */
function normalise(answer: unknown, digest: string, warn: ApprovalContext['warn']): ApprovalAnswer {
  if (answer === 'pending') return { decision: 'pending' };
  if (answer === 'approved' || answer === 'refused') {
    warn('approval_answer_not_tied', `an approval answer said "${answer}" without documents_sha256: it doesn't count. Answer with the hash of the documents it is for`);
    return { decision: 'pending' };
  }
  if (typeof answer !== 'object' || answer === null) return { decision: 'pending' };
  const given = answer as { decision?: unknown; documents_sha256?: unknown; approver?: unknown };
  if (given.decision !== 'approved' && given.decision !== 'refused') return { decision: 'pending' };
  if (given.documents_sha256 !== digest) {
    warn(
      'approval_answer_not_tied',
      typeof given.documents_sha256 === 'string'
        ? `an approval answer said "${given.decision}" for other documents than the ones in this request: it doesn't count`
        : `an approval answer said "${given.decision}" without documents_sha256: it doesn't count. Answer with the hash of the documents it is for`,
    );
    return { decision: 'pending' };
  }
  const approver = typeof given.approver === 'string' && isWellFormed(given.approver) ? approverName(given.approver) : undefined;
  return approver === undefined ? { decision: given.decision, documents_sha256: digest } : { decision: given.decision, documents_sha256: digest, approver };
}

/** A name as it is kept: control characters as spaces, and at most 200 code points. */
const approverName = (value: string): string => firstCodePoints(value.replace(/[\u0000-\u001f\u007f]/g, ' '), 200);

/** The header an approval webhook can check: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>." + body)>`. */
export function webhookSignature(body: string, secret: string, timestamp: number): string {
  return `t=${timestamp},v1=${hexEncode(hmacSha256(utf8(secret), utf8(`${timestamp}.${body}`)))}`;
}

async function askWebhook(context: ApprovalContext, webhook: ApprovalWebhook): Promise<ApprovalAnswer> {
  const secret = context.secret(webhook.secretEnv);
  if (secret === undefined || secret === '') {
    context.warn('approval_webhook_secret_missing', `the approval webhook's secret (${webhook.secretEnv}) isn't set: nothing can be approved`);
    return { decision: 'pending' };
  }
  const body = JSON.stringify({ type: 'clikgate.signing.approval_request', request: view(context.request, context.digest) });
  try {
    const response = await context.fetch(webhook.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Clikgate-Signing-Signature': webhookSignature(body, secret, context.nowSeconds) },
      body,
      timeoutMs: WEBHOOK_TIMEOUT_MS,
      maxBytes: WEBHOOK_MAX_BYTES,
    });
    if (response.status !== 200) {
      context.warn('approval_webhook_failed', `the approval webhook answered ${response.status}`);
      return { decision: 'pending' };
    }
    return normalise(JSON.parse(await response.text()), context.digest, context.warn);
  } catch {
    context.warn('approval_webhook_failed', "the approval webhook couldn't be reached or didn't answer JSON");
    return { decision: 'pending' };
  }
}

/** The address of the review page for a request: the organisation's own address with a signed link token. */
export async function reviewUrl(context: Pick<ApprovalContext, 'request' | 'digest' | 'keys' | 'nowSeconds'>, baseUrl: string): Promise<string> {
  const token = await makeToken(context.keys[0] as SigningKey, {
    v: 1,
    type: 'approval_link',
    request_id: context.request.id,
    mode: context.request.mode,
    documents_sha256: context.digest,
    expires_at: context.nowSeconds + LINK_HOURS * 3600,
  });
  return `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}

/**
 * Text from Clikgate for a chat message: no control characters, no backtick, no invisible character (the `remove`
 * ranges of the folding table, which hold the marks that turn a line around), and none of the three characters a
 * chat tool reads as markup (`<https://…|Review it>`, `<!channel>`). It is then shown as code, not as a message.
 */
export function chatText(value: string): string {
  let visible = '';
  for (const char of isWellFormed(value) ? value : '') {
    const codePoint = char.codePointAt(0) as number;
    if (codePoint < 0x80 || !inRanges(codePoint, FOLD_REMOVE)) visible += char;
  }
  const clean = firstCodePoints(visible.replace(/[\u0000-\u001f\u007f`]/g, ' '), 120);
  // Nothing but spaces is shown as a dash
  if (clean.replace(/ /g, '') === '') return '`-`';
  return `\`${clean.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}\``;
}

async function sendLinks(context: ApprovalContext, links: ApprovalLinks): Promise<boolean> {
  const url = await reviewUrl(context, links.baseUrl);
  const name = typeof context.request.info.message_name === 'string' ? context.request.info.message_name : context.request.id;
  const who = context.request.publisher.email ?? `API key ${context.request.publisher.api_key_prefix ?? ''}`;
  try {
    if (links.slackWebhookEnv !== null) {
      const hook = context.secret(links.slackWebhookEnv);
      if (hook === undefined || hook === '') {
        context.warn('approval_notify_failed', `${links.slackWebhookEnv} isn't set: the approval link can't be sent`);
        return false;
      }
      if (!readServiceAddress(hook).ok) {
        context.warn('approval_notify_failed', `${links.slackWebhookEnv} isn't an https address: the approval link can't be sent`);
        return false;
      }
      const text =
        context.request.purpose === 'withdraw'
          ? `Taking an in-app message away is waiting for your approval before it is signed: ${chatText(name)} (${context.request.mode}), ended in Clikgate by ${chatText(who)}. Review it: ${url}`
          : context.request.purpose === 'settings'
          ? `The delivery settings of your in-app messages (${context.request.mode}) are waiting for your approval before they are signed. They were changed in Clikgate by ${chatText(who)}. Review them: ${url}`
          : `An in-app message is waiting for your approval before it is signed: ${chatText(name)} (${context.request.mode}), published in Clikgate by ${chatText(who)}. Review it: ${url}`;
      const response = await context.fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), timeoutMs: WEBHOOK_TIMEOUT_MS, maxBytes: WEBHOOK_MAX_BYTES });
      if (response.status < 200 || response.status >= 300) throw new Error(String(response.status));
    }
    if (links.notifyWebhook !== null) {
      const secret = links.notifySecretEnv === null ? undefined : context.secret(links.notifySecretEnv);
      if (secret === undefined || secret === '') {
        context.warn('approval_notify_failed', `the notify webhook's secret (${links.notifySecretEnv ?? ''}) isn't set: the approval link can't be sent`);
        return false;
      }
      const body = JSON.stringify({ type: 'clikgate.signing.approval_requested', request: { ...view(context.request, context.digest), documents: undefined }, review_url: url });
      const response = await context.fetch(links.notifyWebhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Clikgate-Signing-Signature': webhookSignature(body, secret, context.nowSeconds) },
        body,
        timeoutMs: WEBHOOK_TIMEOUT_MS,
        maxBytes: WEBHOOK_MAX_BYTES,
      });
      if (response.status < 200 || response.status >= 300) throw new Error(String(response.status));
    }
    return true;
  } catch {
    context.warn('approval_notify_failed', "the approval link couldn't be sent; it will be tried again");
    return false;
  }
}

/**
 * True when a request is a renewal of what this signer signed (SPEC.md, "Renewing what was approved"): for every
 * document, `renews` holds a signed document that is the same but for its end, which hasn't passed, and a
 * signature of it by one of `keys`, the keys this request would be signed with. Only `publish` and `settings`
 * requests renew. Never throws; anything that doesn't hold is false, and the request then waits like any other.
 */
export function renewsWhatWasSigned(request: SigningRequest, keys: readonly PublicKey[], nowSeconds: number): boolean {
  const renews = request.renews;
  if (renews === null || (request.purpose !== 'publish' && request.purpose !== 'settings')) return false;
  if (renews.documents.length !== request.documents.length || renews.signatures.length !== request.documents.length) return false;
  const settings = request.purpose === 'settings';
  for (let index = 0; index < request.documents.length; index += 1) {
    const text = request.documents[index] as string;
    const previous = renews.documents[index] as string;
    // Both read as documents of the kind this request signs, so both are canonical; a preview has no end to renew
    const now = settings ? readSettingsDocument(text) : readMessageDocument(text, 'request');
    const before = settings ? readSettingsDocument(previous) : readMessageDocument(previous, 'signed');
    if (!now.ok || !before.ok) return false;
    if (!settings && ((now.document as { preview: unknown }).preview !== false || (before.document as { preview: unknown }).preview !== false)) return false;
    const end = now.document.not_after;
    const endBefore = before.document.not_after;
    if (end === null || endBefore === null) return false;
    // A signature that has run out renews nothing, and a renewal ends later than what it renews
    if (endBefore <= nowSeconds || end <= endBefore) return false;
    // The same bytes but for the end: nothing added, nothing left out, nothing changed
    let same: string;
    try {
      const value = parseCanonical(previous);
      if (!isCanonicalObject(value)) return false;
      same = canonicalize({ ...value, not_after: end });
    } catch {
      return false;
    }
    if (same !== text) return false;
    // Signed by a key this request would be signed with, for the purpose it would be signed for
    const purpose = settings ? 'inapp-settings' : 'inapp-message';
    const bytes = utf8(previous);
    let signed = false;
    for (const signature of renews.signatures[index] as readonly { kid: string; sig: string }[]) {
      const key = keys.find((item) => item.keyId === signature.kid);
      if (key !== undefined && verifyDocument(key, purpose, bytes, signature)) signed = true;
    }
    if (!signed) return false;
  }
  return true;
}

/**
 * True when a withdrawal brings what shows that this signer signed the message it takes away: one signed message
 * document that is not a preview, for the notice's organisation, mode and message, of a version not below the one
 * the notice names, with a signature of it by one of `keys`, the keys this request would be signed with. Its end
 * plays no part: a message that ended long ago can still be taken away. Never throws.
 */
export function withdrawsWhatWasSigned(request: SigningRequest, notice: WithdrawalNotice, keys: readonly PublicKey[]): boolean {
  const withdraws = request.withdraws;
  if (request.purpose !== 'withdraw' || withdraws === null || withdraws.documents.length !== 1 || withdraws.signatures.length !== 1) return false;
  const text = withdraws.documents[0] as string;
  const read = readMessageDocument(text, 'signed');
  if (!read.ok) return false;
  const d = read.document;
  if (d.preview !== false || d.org !== notice.org || d.mode !== notice.mode || d.message_id !== notice.message_id) return false;
  // Only versions this signer signed: a notice never reaches past them, so a later version can always be published
  if (notice.through_version > d.version) return false;
  const bytes = utf8(text);
  for (const signature of withdraws.signatures[0] as readonly { kid: string; sig: string }[]) {
    const key = keys.find((item) => item.keyId === signature.kid);
    if (key !== undefined && verifyDocument(key, 'inapp-message', bytes, signature)) return true;
  }
  return false;
}

/** True when a state token of this signer says this request, with these documents, is already on hold. */
export function isHeldAlready(request: SigningRequest, digest: string, keys: readonly SigningKey[]): boolean {
  if (request.signer_state === null) return false;
  const token = readToken(
    request.signer_state,
    keys.map((key) => key.publicKey),
  );
  return token !== null && token.type === 'approval_state' && token.request_id === request.id && token.mode === request.mode && token.documents_sha256 === digest;
}

/** One pass of the approval step for a request that passed the rules. */
export async function approvalStep(context: ApprovalContext): Promise<ApprovalOutcome> {
  const publicKeys = context.keys.map((key) => key.publicKey);
  // A token counts only for this request, this mode and these exact documents
  const mine = (token: CanonicalObject | null, type: string): token is CanonicalObject =>
    token !== null && token.type === type && token.request_id === context.request.id && token.mode === context.request.mode && token.documents_sha256 === context.digest;

  let heldSince = context.nowSeconds;
  let notified = false;
  const earlier = context.request.signer_state === null ? null : readToken(context.request.signer_state, publicKeys);
  if (mine(earlier, 'approval_state') && typeof earlier.held_since === 'number' && earlier.held_since <= context.nowSeconds) {
    heldSince = earlier.held_since;
    notified = earlier.notified === true;
  }
  if (context.nowSeconds - heldSince > context.timeoutHours * 3600) return { outcome: 'timed_out' };

  // A decision made on the organisation's own review page, carried here by Clikgate
  for (const handed of context.request.approvals) {
    const token = readToken(handed, publicKeys);
    if (!mine(token, 'approval') || typeof token.expires_at !== 'number' || token.expires_at < context.nowSeconds) continue;
    const approver = typeof token.approver === 'string' ? token.approver : null;
    if (token.decision === 'approved') return { outcome: 'approved', approver };
    if (token.decision === 'refused') return { outcome: 'refused', approver };
  }

  let retryAfter = 30;
  if (context.callback !== undefined) {
    let answer: ApprovalAnswer;
    try {
      const seen = view(context.request, context.digest);
      // The answer names the documents the caller's own tool decided about. What isn't a hash names nothing
      const tied = (decision: 'approved' | 'refused', documentsSha256: unknown, approver?: string): ApprovalAnswer => {
        const answered: ApprovalAnswer = typeof documentsSha256 === 'string' ? { decision, documents_sha256: documentsSha256 } : { decision };
        if (approver !== undefined) answered.approver = approver;
        return answered;
      };
      answer = normalise(
        await context.callback({ ...seen, approve: (documentsSha256, approver) => tied('approved', documentsSha256, approver), refuse: (documentsSha256, approver) => tied('refused', documentsSha256, approver) }),
        context.digest,
        context.warn,
      );
    } catch {
      context.warn('approval_callback_failed', 'the approval callback threw: the request stays on hold');
      answer = { decision: 'pending' };
    }
    if (answer.decision !== 'pending') return { outcome: answer.decision, approver: answer.approver ?? null };
  } else if (context.webhook !== null) {
    const answer = await askWebhook(context, context.webhook);
    if (answer.decision !== 'pending') return { outcome: answer.decision, approver: answer.approver ?? null };
  } else if (context.links !== null) {
    // One link per request and content from this process, however often Clikgate offers the request
    const key = `${context.request.id}:${context.digest}`;
    if (!notified && context.notified?.has(key) === true) notified = true;
    if (!notified) {
      // Whoever controls Clikgate can make up requests without end. The approvers' channel gets only so many
      // links an hour; a request over that waits, and gets its link when there is room
      if (context.notified !== undefined && context.notified.sentInTheLastHour(context.nowSeconds) >= context.links.maxPerHour) {
        context.warn('approval_links_limit', `more than ${context.links.maxPerHour} approval links in an hour: this request waits for its link (approval.links.max_per_hour)`);
      } else {
        notified = await sendLinks(context, context.links);
        if (notified) context.notified?.add(key, context.nowSeconds);
      }
    }
    // Clikgate offers the request again as soon as a decision is handed in; this is only the fallback
    retryAfter = notified ? 300 : 60;
  }
  const state = await makeToken(context.keys[0] as SigningKey, {
    v: 1,
    type: 'approval_state',
    request_id: context.request.id,
    mode: context.request.mode,
    documents_sha256: context.digest,
    held_since: heldSince,
    notified,
  });
  return { outcome: 'held', state, retryAfter };
}

/** A decision made on the review page, as a token for Clikgate to carry back to a signer. */
export async function decisionToken(
  key: SigningKey,
  requestId: string,
  mode: 'live' | 'test',
  digest: string,
  decision: 'approved' | 'refused',
  approver: string,
  nowSeconds: number,
): Promise<string> {
  return makeToken(key, {
    v: 1,
    type: 'approval',
    request_id: requestId,
    mode,
    documents_sha256: digest,
    decision,
    // A name typed into a form: control characters have no place in it
    approver: approverName(isWellFormed(approver) ? approver : ''),
    decided_at: nowSeconds,
    expires_at: nowSeconds + 24 * 3600,
  });
}
