// What an app does with a signed message (SPEC.md, "Checking a message in the app"), written out as a reference:
// the mobile SDKs' own implementations, Clikgate's delivery and the vectors are all held to this. Nothing here signs.
import { utf8 } from './bytes.js';
import { MAX_CANONICAL_BYTES } from './canonical.js';
import { readMessageDocument, readRevocationNotice, type MessageDocument, type Mode } from './document.js';
import { parsePublicKey, type PublicKey } from './keys.js';
import { verifyDocument, type Signature } from './signature.js';

/** The most signatures a message or a notice carries. */
export const MAX_SIGNATURES = 8;
/** The most keys an app trusts. */
export const MAX_TRUSTED_KEYS = 8;

/** Why a message isn't shown. All of them are reported as `signature_invalid`; the detail is for the debug log. */
export type VerificationFailure = 'malformed' | 'unknown_key' | 'key_revoked' | 'wrong_mode' | 'bad_signature' | 'wrong_app' | 'expired' | 'older_version';

/** A message as the manifest carries it. */
export interface SignedEntry {
  id: string;
  version: number;
  variant: string | null;
  /** The canonical text of the document. Its UTF-8 bytes are what was signed. */
  signed: string;
  signatures: Signature[];
}

/** A revocation notice as the manifest carries it. */
export interface SignedNotice {
  signed: string;
  signatures: Signature[];
}

/** What the app is and what it trusts: known for certain, none of it from Clikgate. */
export interface AppTrust {
  /** The `cgpk_…` keys built into the app. */
  keys: readonly PublicKey[];
  /** From the SDK key the app was built with. */
  mode: Mode;
  platform: 'android' | 'ios';
  /** The package name or bundle ID the operating system reports. */
  identifier: string;
}

/** What the app remembers between runs. Both are kept for good. */
export interface AppState {
  /** Key IDs revoked by a notice. Never cleared. */
  revoked: Set<string>;
  /** The highest version seen of each message. */
  versions: Map<string, number>;
}

export const newAppState = (): AppState => ({ revoked: new Set(), versions: new Map() });

/** Reads the keys given at setup. A text that isn't a public key is left out, and at most eight are kept. */
export function trustedKeys(texts: readonly string[]): PublicKey[] {
  const out: PublicKey[] = [];
  for (const text of texts) {
    try {
      const key = parsePublicKey(text);
      if (!out.some((item) => item.keyId === key.keyId) && out.length < MAX_TRUSTED_KEYS) out.push(key);
    } catch {
      // Not a key: ignored (a real SDK notes it in its debug log)
    }
  }
  return out;
}

const fitsMode = (key: PublicKey, mode: Mode): boolean => (mode === 'live' ? key.role === 'live' || key.role === 'backup' : key.role === 'test');

/**
 * Takes in one revocation notice. It counts only when a backup key the app trusts signed it and it names a live
 * key the app trusts; then that key is revoked for good. Returns the revoked key ID, or null when the notice has
 * no effect (and it is then simply ignored).
 */
export function acceptRevocation(notice: SignedNotice, trust: AppTrust, state: AppState): string | null {
  if (typeof notice?.signed !== 'string' || !Array.isArray(notice.signatures)) return null;
  const bytes = utf8(notice.signed);
  if (bytes.length > MAX_CANONICAL_BYTES) return null;
  const signer = notice.signatures.slice(0, MAX_SIGNATURES).some((signature) => {
    const key = trust.keys.find((item) => item.keyId === signature?.kid);
    return key !== undefined && key.role === 'backup' && verifyDocument(key, 'revocation', bytes, signature);
  });
  if (!signer) return null;
  const read = readRevocationNotice(notice.signed);
  if (!read.ok) return null;
  const target = trust.keys.find((item) => item.keyId === read.document.revoked_kid);
  if (target === undefined || target.role !== 'live') return null;
  state.revoked.add(target.keyId);
  return target.keyId;
}

export type VerificationResult = { ok: true; document: MessageDocument; keyId: string } | { ok: false; failure: VerificationFailure };

export interface VerifyOptions {
  /** The message was asked for by a paired test phone ("Preview on my phone", "Show now"). Test mode only. */
  paired?: boolean;
}

/**
 * Checks one message of a manifest, in the order every app follows:
 * 1. the bytes of `signed` (at most 1 MiB);
 * 2. the first of up to eight signatures made by a trusted key that isn't revoked and fits the app's mode;
 * 3. the document's shape; its mode; its apps; its ID, version and variant against the entry;
 * 4. a preview only for a paired test phone; the end of its window; and that it isn't older than a version already seen.
 * On success the version is remembered (previews aren't). Never throws.
 */
export function verifyMessage(entry: SignedEntry, trust: AppTrust, state: AppState, nowSeconds: number, options: VerifyOptions = {}): VerificationResult {
  const fail = (failure: VerificationFailure): VerificationResult => ({ ok: false, failure });
  if (typeof entry?.signed !== 'string' || !Array.isArray(entry.signatures)) return fail('malformed');
  const bytes = utf8(entry.signed);
  if (bytes.length > MAX_CANONICAL_BYTES) return fail('malformed');

  let keyId: string | null = null;
  let sawKnown = false;
  let sawRevoked = false;
  let sawOtherMode = false;
  for (const signature of entry.signatures.slice(0, MAX_SIGNATURES)) {
    const key = trust.keys.find((item) => item.keyId === signature?.kid);
    if (key === undefined) continue;
    sawKnown = true;
    if (state.revoked.has(key.keyId)) {
      sawRevoked = true;
      continue;
    }
    if (!fitsMode(key, trust.mode)) {
      sawOtherMode = true;
      continue;
    }
    if (verifyDocument(key, 'inapp-message', bytes, signature)) {
      keyId = key.keyId;
      break;
    }
  }
  if (keyId === null) {
    if (!sawKnown) return fail('unknown_key');
    // A signature that was tried and failed outranks the reasons for not trying the others
    const tried = entry.signatures.slice(0, MAX_SIGNATURES).some((signature) => {
      const key = trust.keys.find((item) => item.keyId === signature?.kid);
      return key !== undefined && !state.revoked.has(key.keyId) && fitsMode(key, trust.mode);
    });
    if (tried) return fail('bad_signature');
    return fail(sawRevoked ? 'key_revoked' : sawOtherMode ? 'wrong_mode' : 'bad_signature');
  }

  const read = readMessageDocument(entry.signed);
  if (!read.ok) return fail('malformed');
  const document = read.document;
  if (document.mode !== trust.mode) return fail('wrong_mode');
  if (document.apps !== 'all' && !document.apps.some((app) => app.platform === trust.platform && app.identifier === trust.identifier)) return fail('wrong_app');
  if (document.message_id !== entry.id || document.version !== entry.version || document.variant !== (entry.variant ?? null)) return fail('malformed');
  if (document.preview) {
    if (trust.mode !== 'test' || options.paired !== true) return fail('malformed');
  }
  // A paired test phone may be shown a Test message outside its window; nothing else may
  const outsideWindowAllowed = trust.mode === 'test' && options.paired === true;
  if (!outsideWindowAllowed && document.not_after !== null && nowSeconds >= document.not_after) return fail('expired');
  if (!document.preview) {
    const seen = state.versions.get(document.message_id);
    if (seen !== undefined && document.version < seen) return fail('older_version');
    state.versions.set(document.message_id, document.version);
  }
  return { ok: true, document, keyId };
}

/** One manifest: the revocations first, then every message. The order of the results is the order of `messages`. */
export function verifyManifest(
  manifest: { revocations?: SignedNotice[]; messages: SignedEntry[] },
  trust: AppTrust,
  state: AppState,
  nowSeconds: number,
): VerificationResult[] {
  for (const notice of manifest.revocations ?? []) acceptRevocation(notice, trust, state);
  return manifest.messages.map((entry) => verifyMessage(entry, trust, state, nowSeconds));
}

const LETTERS_ONLY = /^[\p{L}\p{M} '\u2019-]+$/u;
const NAME_CHARACTERS = /^[\p{L}\p{M}0-9 '\u2019.,&()\/+!%#-]+$/u;
const AMOUNT_CHARACTERS = /^[\p{L}\p{Sc}0-9., \u00a0\u202f]+$/u;
// A dot with two letters straight after it: how every web address ends ("example.com", "bit.ly"). Initials and
// numbers ("G.U.O Motors", "2.5%", "St. Mary") aren't that
const ADDRESS_LIKE = /\.\p{L}{2}/u;

/**
 * Whether an app may put a value it got from Clikgate at delivery into a signed text (SPEC.md, "Values filled in
 * on the phone"). Such values aren't signed, so only narrow shapes are let through; for anything else the app
 * uses the signed fallback text. `goal_progress` is made by the app itself and is never accepted from outside.
 * Lengths count code points.
 */
export function acceptPlaceholderValue(name: string, value: string): boolean {
  if (typeof value !== 'string') return false;
  const length = Array.from(value).length;
  const digits = value.replace(/[^0-9]/g, '').length;
  if (name === 'first_name_of_referrer') return length >= 1 && length <= 40 && LETTERS_ONLY.test(value) && /\p{L}/u.test(value);
  if (name === 'campaign_name' || name === 'partner_display_name') {
    return length >= 1 && length <= 60 && NAME_CHARACTERS.test(value) && /[\p{L}0-9]/u.test(value) && digits < 7 && !/www\./i.test(value) && !ADDRESS_LIKE.test(value);
  }
  if (name === 'reward_amount') {
    const others = Array.from(value).filter((char) => /[\p{L}\p{Sc}]/u.test(char)).length;
    return length >= 1 && length <= 24 && AMOUNT_CHARACTERS.test(value) && digits >= 1 && others <= 4 && !ADDRESS_LIKE.test(value);
  }
  return false;
}
