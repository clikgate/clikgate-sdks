// Approval (SPEC.md, "Approval"): in approval mode a request waits until a person in the organisation's own system
// says yes. The signer keeps nothing between requests: what it must remember travels in tokens that it signs with
// its own key, which Clikgate stores and sends back but can't make or change.
import { base64UrlDecode, base64UrlEncode, hexEncode, hmacSha256, utf8, utf8Decode } from './bytes.js';
import { CanonicalError, canonicalize, isCanonicalObject, parseCanonical, type CanonicalObject } from './canonical.js';
import type { PublicKey, SigningKey } from './keys.js';
import type { Person, RequestPurpose, SigningRequest } from './request.js';
import type { ApprovalLinks, ApprovalWebhook } from './rules-file.js';
import { signDocument, verifyDocument } from './signature.js';

export type ApprovalDecision = 'approved' | 'refused' | 'pending';

export interface ApprovalAnswer {
  decision: ApprovalDecision;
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

/**
 * The organisation's own answer for a request: look it up in, or add it to, your own approval tool. Called each
 * time the request is offered, so answer `pending` until a person has decided.
 */
export type ApprovalCallback = (request: ApprovalView) => ApprovalDecision | ApprovalAnswer | Promise<ApprovalDecision | ApprovalAnswer>;

/** The one HTTP call the core needs. `timeoutMs` covers the whole call; redirects are never followed. */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; timeoutMs?: number },
) => Promise<{ status: number; headers?: Record<string, string>; text(): Promise<string>; bytes?(): Promise<Uint8Array> }>;

// TOKENS

/** `<base64url of canonical JSON>.<key ID>.<signature>`, signed for the purpose `approval`. */
export async function makeToken(key: SigningKey, payload: Record<string, unknown>): Promise<string> {
  const text = utf8(canonicalize(payload));
  const signature = await signDocument(key, 'approval', text);
  return `${base64UrlEncode(text)}.${signature.kid}.${signature.sig}`;
}

/** The payload of a token, only when one of `keys` signed it for the purpose `approval`. Never throws. */
export function readToken(token: string, keys: readonly PublicKey[]): CanonicalObject | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const bytes = base64UrlDecode(parts[0] as string);
  const key = keys.find((item) => item.keyId === parts[1]);
  if (bytes === null || key === undefined) return null;
  if (!verifyDocument(key, 'approval', bytes, { kid: parts[1] as string, sig: parts[2] as string })) return null;
  try {
    const value = parseCanonical(utf8Decode(bytes) ?? '');
    return isCanonicalObject(value) && value.v === 1 ? value : null;
  } catch (error) {
    if (error instanceof CanonicalError) return null;
    throw error;
  }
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
  env: Record<string, string | undefined>;
  fetch: FetchLike;
  warn: (code: string, message: string) => void;
}

export type ApprovalOutcome =
  | { outcome: 'approved'; approver: string | null }
  | { outcome: 'refused'; approver: string | null }
  | { outcome: 'timed_out' }
  | { outcome: 'held'; state: string; retryAfter: number };

const LINK_HOURS = 168;

function normalise(answer: ApprovalDecision | ApprovalAnswer | null | undefined): ApprovalAnswer {
  if (answer === 'approved' || answer === 'refused' || answer === 'pending') return { decision: answer };
  if (typeof answer === 'object' && answer !== null && (answer.decision === 'approved' || answer.decision === 'refused' || answer.decision === 'pending')) {
    return typeof answer.approver === 'string' ? { decision: answer.decision, approver: answer.approver.slice(0, 200) } : { decision: answer.decision };
  }
  // Anything else is not a yes
  return { decision: 'pending' };
}

/** The header an approval webhook can check: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>." + body)>`. */
export function webhookSignature(body: string, secret: string, timestamp: number): string {
  return `t=${timestamp},v1=${hexEncode(hmacSha256(utf8(secret), utf8(`${timestamp}.${body}`)))}`;
}

async function askWebhook(context: ApprovalContext, webhook: ApprovalWebhook): Promise<ApprovalAnswer> {
  const secret = context.env[webhook.secretEnv];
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
    });
    if (response.status !== 200) {
      context.warn('approval_webhook_failed', `the approval webhook answered ${response.status}`);
      return { decision: 'pending' };
    }
    return normalise(JSON.parse(await response.text()) as ApprovalAnswer);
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
    documents_sha256: context.digest,
    expires_at: context.nowSeconds + LINK_HOURS * 3600,
  });
  return `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}

async function sendLinks(context: ApprovalContext, links: ApprovalLinks): Promise<boolean> {
  const url = await reviewUrl(context, links.baseUrl);
  const name = typeof context.request.info.message_name === 'string' ? context.request.info.message_name.slice(0, 120) : context.request.id;
  const who = context.request.publisher.email ?? `API key ${context.request.publisher.api_key_prefix ?? ''}`;
  try {
    if (links.slackWebhookEnv !== null) {
      const hook = context.env[links.slackWebhookEnv];
      if (hook === undefined || hook === '') {
        context.warn('approval_notify_failed', `${links.slackWebhookEnv} isn't set: the approval link can't be sent`);
        return false;
      }
      const text = `An in-app message is waiting for your approval before it is signed: "${name}" (${context.request.mode}), published in Clikgate by ${who}. Review it: ${url}`;
      const response = await context.fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
      if (response.status < 200 || response.status >= 300) throw new Error(String(response.status));
    }
    if (links.notifyWebhook !== null) {
      const body = JSON.stringify({ type: 'clikgate.signing.approval_requested', request: { ...view(context.request, context.digest), documents: undefined }, review_url: url });
      const response = await context.fetch(links.notifyWebhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      if (response.status < 200 || response.status >= 300) throw new Error(String(response.status));
    }
    return true;
  } catch {
    context.warn('approval_notify_failed', "the approval link couldn't be sent; it will be tried again");
    return false;
  }
}

/** One pass of the approval step for a request that passed the rules. */
export async function approvalStep(context: ApprovalContext): Promise<ApprovalOutcome> {
  const publicKeys = context.keys.map((key) => key.publicKey);
  const mine = (token: CanonicalObject | null, type: string): token is CanonicalObject =>
    token !== null && token.type === type && token.request_id === context.request.id && token.documents_sha256 === context.digest;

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
      answer = normalise(await context.callback(view(context.request, context.digest)));
    } catch {
      context.warn('approval_callback_failed', 'the approval callback threw: the request stays on hold');
      answer = { decision: 'pending' };
    }
    if (answer.decision !== 'pending') return { outcome: answer.decision, approver: answer.approver ?? null };
  } else if (context.webhook !== null) {
    const answer = await askWebhook(context, context.webhook);
    if (answer.decision !== 'pending') return { outcome: answer.decision, approver: answer.approver ?? null };
  } else if (context.links !== null) {
    if (!notified) notified = await sendLinks(context, context.links);
    // Clikgate offers the request again as soon as a decision is handed in; this is only the fallback
    retryAfter = notified ? 300 : 60;
  }
  const state = await makeToken(context.keys[0] as SigningKey, {
    v: 1,
    type: 'approval_state',
    request_id: context.request.id,
    documents_sha256: context.digest,
    held_since: heldSince,
    notified,
  });
  return { outcome: 'held', state, retryAfter };
}

/** A decision made on the review page, as a token for Clikgate to carry back to a signer. */
export async function decisionToken(key: SigningKey, requestId: string, digest: string, decision: 'approved' | 'refused', approver: string, nowSeconds: number): Promise<string> {
  return makeToken(key, {
    v: 1,
    type: 'approval',
    request_id: requestId,
    documents_sha256: digest,
    decision,
    // A name typed into a form: control characters have no place in it
    approver: approver.replace(/[\u0000-\u001f]/g, ' ').slice(0, 200),
    decided_at: nowSeconds,
    expires_at: nowSeconds + 24 * 3600,
  });
}
