// The documents that get signed (SPEC.md, "The message document", "The settings document", "Revocation",
// "Withdrawal", "Setup check"): their exact shape,
// read from canonical text. The same reader serves the signer (before any rule runs) and the reference check of
// what a phone does.
import { CanonicalError, canonicalize, isCanonicalObject, parseCanonical, type CanonicalObject, type CanonicalValue } from './canonical.js';
import { isHost } from './address.js';
import { codePointLength, hexEncode, sha256, utf8 } from './bytes.js';

export type Mode = 'live' | 'test';

export interface AppRef {
  id: string;
  platform: 'android' | 'ios';
  /** The Android package name or the iOS bundle ID: what the operating system calls the app. */
  identifier: string;
}

/** A message as it is signed: who it is for, which version it is, when it may show, and the whole message. */
export interface MessageDocument {
  v: 1;
  type: 'inapp_message';
  org: string;
  mode: Mode;
  apps: 'all' | AppRef[];
  message_id: string;
  version: number;
  variant: string | null;
  /**
   * `false` for a published message. For a preview of a draft on one paired phone, that phone's preview ID: only
   * that phone shows it, in Test and in Live. A preview has no start (`not_before` is null) and always has an end.
   */
  preview: false | { device: string };
  /** Unix seconds, or null. */
  not_before: number | null;
  /** Unix seconds, or null for no end. After this the message is never shown. */
  not_after: number | null;
  message: CanonicalObject;
}

export interface RevocationNotice {
  v: 1;
  type: 'revocation';
  org: string;
  revoked_kid: string;
  issued_at: number;
}

/** The three limits on how often messages show, for the whole organisation. */
export interface DeliveryLimits {
  per_day: number;
  per_week: number;
  overlays_per_session: number;
}

/**
 * The organisation's delivery settings as they are signed: one document for each organisation and mode. A phone
 * that holds a valid one uses it in place of whatever arrives unsigned.
 */
export interface SettingsDocument {
  v: 1;
  type: 'inapp_settings';
  org: string;
  mode: Mode;
  /** Goes up by one with every change. A phone never accepts a lower one than it has seen. */
  version: number;
  /** Unix seconds. Never null: signed settings always end, and are signed again before they do. */
  not_after: number;
  settings: {
    limits: DeliveryLimits;
    quiet: {
      /** Whether the built-in quiet words apply. */
      defaults: boolean;
      screens: string[];
      words: string[];
    };
    /** The hosts a message's web page may be on, or null for no list. */
    web_domains: string[] | null;
  };
}

/** A notice that a message is withdrawn: every version up to `through_version` is never shown again. */
export interface WithdrawalNotice {
  v: 1;
  type: 'withdrawal';
  org: string;
  mode: Mode;
  message_id: string;
  through_version: number;
  issued_at: number;
}

export interface SetupCheckDocument {
  v: 1;
  type: 'setup_check';
  org: string;
  mode: Mode;
  nonce: string;
}

/** Why a document can't be read. `code` is one of the refusal codes of SPEC.md. */
export interface DocumentProblem {
  code: 'not_canonical' | 'unsupported_document' | 'invalid_document';
  /** A JSON pointer to the part that is wrong, when there is one. */
  path?: string;
  /** For `not_canonical`: the canonical reader's own code. */
  detail?: string;
}

export type ReadResult<T> = { ok: true; document: T } | { ok: false; problem: DocumentProblem };

export const MAX_APPS = 50;
/** 9999-12-31T23:59:59Z */
export const MAX_TIME = 253_402_300_799;
export const MAX_VERSION = 2_147_483_647;
/**
 * The highest version of signed settings, and the highest version a withdrawal covers: one below
 * {@link MAX_VERSION}, because a phone remembers the next one up.
 */
export const MAX_SIGNED_VERSION = MAX_VERSION - 1;
/** The highest value of each delivery limit. */
export const MAX_PER_DAY = 50;
export const MAX_PER_WEEK = 200;
export const MAX_OVERLAYS_PER_SESSION = 5;
export const MAX_QUIET_SCREENS = 200;
export const MAX_QUIET_SCREEN_LENGTH = 100;
export const MAX_QUIET_WORDS = 50;
export const MAX_QUIET_WORD_LENGTH = 40;
export const MAX_WEB_DOMAINS = 200;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const IDENTIFIER = /^[A-Za-z0-9._-]{1,255}$/;
const VARIANT = /^[a-z0-9_]{1,20}$/;
const KEY_ID = /^[a-z2-7]{16}$/;
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
/** A paired phone's preview ID. */
const PREVIEW_DEVICE = /^[A-Za-z0-9_-]{16,64}$/;
/** How long a preview lasts after it is signed, in seconds. A signer sets a preview's end itself, when it signs. */
export const PREVIEW_SECONDS = 1800;
/** What a signer allows for clocks that differ, in seconds, when it holds a window to its limits. */
export const CLOCK_SECONDS = 300;

/**
 * The two forms of a message document: as a signer is asked to sign it (`request`), and as it is signed, which
 * is what an app reads (`signed`). They differ for a preview only: a preview is asked for without an end, and
 * the signer writes the end into what it signs.
 */
export type DocumentForm = 'signed' | 'request';

const MESSAGE_KEYS = ['apps', 'message', 'message_id', 'mode', 'not_after', 'not_before', 'org', 'preview', 'type', 'v', 'variant', 'version'];
const REVOCATION_KEYS = ['issued_at', 'org', 'revoked_kid', 'type', 'v'];
const SETUP_CHECK_KEYS = ['mode', 'nonce', 'org', 'type', 'v'];
const SETTINGS_KEYS = ['mode', 'not_after', 'org', 'settings', 'type', 'v', 'version'];
const SETTINGS_PARTS = ['limits', 'quiet', 'web_domains'];
const LIMIT_KEYS = ['overlays_per_session', 'per_day', 'per_week'];
const QUIET_KEYS = ['defaults', 'screens', 'words'];
const WITHDRAWAL_KEYS = ['issued_at', 'message_id', 'mode', 'org', 'through_version', 'type', 'v'];
// A control character, or a capital letter of the basic Latin alphabet
const CONTROL = /[\u0000-\u001f\u007f]/;
const CAPITAL = /[A-Z]/;

/** True for a text of 1 to `most` characters (code points) without control characters. */
const isName = (value: CanonicalValue | undefined, most: number): value is string => {
  if (typeof value !== 'string' || value === '' || CONTROL.test(value)) return false;
  // A text of `most` code points has at most twice as many code units
  return value.length <= most * 2 && codePointLength(value) <= most;
};
const APP_KEYS = ['id', 'identifier', 'platform'];

const bad = (path: string): { ok: false; problem: DocumentProblem } => ({ ok: false, problem: { code: 'invalid_document', path } });

function hasExactly(object: CanonicalObject, keys: string[]): boolean {
  const own = Object.keys(object);
  return own.length === keys.length && keys.every((key) => key in object);
}

const isInteger = (value: CanonicalValue | undefined, low: number, high: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= low && value <= high;

function parse(text: string | Uint8Array): ReadResult<CanonicalObject> {
  let value: CanonicalValue;
  try {
    value = parseCanonical(text);
  } catch (error) {
    if (error instanceof CanonicalError) return { ok: false, problem: { code: 'not_canonical', detail: error.code } };
    throw error;
  }
  if (!isCanonicalObject(value)) return bad('');
  return { ok: true, document: value };
}

function header(object: CanonicalObject, type: string): DocumentProblem | null {
  // The version and type come first: a document of a later version or another kind is "unsupported", whatever
  // else it holds
  if (object.v !== 1 || object.type !== type) return { code: 'unsupported_document', path: object.v !== 1 ? '/v' : '/type' };
  return null;
}

/** The type a canonical document says it is (`inapp_message`, `revocation`, `setup_check`, …), or null. */
export function documentType(text: string | Uint8Array): string | null {
  const parsed = parse(text);
  return parsed.ok && typeof parsed.document.type === 'string' ? parsed.document.type : null;
}

/**
 * Reads a message document from its canonical text. The header must have exactly the twelve keys, each of the
 * right type. `message` must be an object with an integer `schema_version`; what else it holds is for the rules.
 * `form` says which form is read: the signed one unless a signer reads a request.
 */
export function readMessageDocument(text: string | Uint8Array, form: DocumentForm = 'signed'): ReadResult<MessageDocument> {
  const parsed = parse(text);
  if (!parsed.ok) return parsed;
  const d = parsed.document;
  const unsupported = header(d, 'inapp_message');
  if (unsupported !== null) return { ok: false, problem: unsupported };
  if (!hasExactly(d, MESSAGE_KEYS)) return bad('');
  if (typeof d.org !== 'string' || !ID.test(d.org)) return bad('/org');
  if (d.mode !== 'live' && d.mode !== 'test') return bad('/mode');
  if (d.apps !== 'all') {
    if (!Array.isArray(d.apps) || d.apps.length < 1 || d.apps.length > MAX_APPS) return bad('/apps');
    for (let i = 0; i < d.apps.length; i += 1) {
      const app = d.apps[i];
      if (!isCanonicalObject(app) || !hasExactly(app, APP_KEYS)) return bad(`/apps/${i}`);
      if (typeof app.id !== 'string' || !ID.test(app.id)) return bad(`/apps/${i}/id`);
      if (app.platform !== 'android' && app.platform !== 'ios') return bad(`/apps/${i}/platform`);
      if (typeof app.identifier !== 'string' || !IDENTIFIER.test(app.identifier)) return bad(`/apps/${i}/identifier`);
    }
  }
  if (typeof d.message_id !== 'string' || !ID.test(d.message_id)) return bad('/message_id');
  if (!isInteger(d.version, 1, MAX_VERSION)) return bad('/version');
  if (d.variant !== null && (typeof d.variant !== 'string' || !VARIANT.test(d.variant))) return bad('/variant');
  // false, or the one phone a preview is for
  if (d.preview !== false) {
    if (!isCanonicalObject(d.preview) || !hasExactly(d.preview, ['device'])) return bad('/preview');
    if (typeof d.preview.device !== 'string' || !PREVIEW_DEVICE.test(d.preview.device)) return bad('/preview/device');
  }
  if (d.not_before !== null && !isInteger(d.not_before, 0, MAX_TIME)) return bad('/not_before');
  if (d.not_after !== null && !isInteger(d.not_after, 0, MAX_TIME)) return bad('/not_after');
  if (d.not_before !== null && d.not_after !== null && d.not_before >= d.not_after) return bad('/not_after');
  // A preview is shown at once and always ends: it has no start, and once it is signed it has an end. In a
  // request it has none yet: the signer writes it when it signs, so the time a preview lasts runs from signing
  if (d.preview !== false && d.not_before !== null) return bad('/not_before');
  if (d.preview !== false && (d.not_after === null) !== (form === 'request')) return bad('/not_after');
  if (!isCanonicalObject(d.message)) return bad('/message');
  if (!isInteger(d.message.schema_version, 1, MAX_VERSION)) return bad('/message/schema_version');
  return { ok: true, document: d as unknown as MessageDocument };
}

/**
 * A preview as it is signed: the document a signer was asked for, with its end written in. The answer carries
 * this text, because it is the one the signatures are for.
 */
export function previewWithEnd(text: string, notAfter: number): string {
  const value = parseCanonical(text);
  if (!isCanonicalObject(value)) throw new Error('not a document');
  const signed = canonicalize({ ...value, not_after: notAfter });
  if (!readMessageDocument(signed).ok) throw new Error('not a valid preview');
  return signed;
}

/** Reads a revocation notice from its canonical text: exactly `issued_at`, `org`, `revoked_kid`, `type`, `v`. */
export function readRevocationNotice(text: string | Uint8Array): ReadResult<RevocationNotice> {
  const parsed = parse(text);
  if (!parsed.ok) return parsed;
  const d = parsed.document;
  const unsupported = header(d, 'revocation');
  if (unsupported !== null) return { ok: false, problem: unsupported };
  if (!hasExactly(d, REVOCATION_KEYS)) return bad('');
  if (typeof d.org !== 'string' || !ID.test(d.org)) return bad('/org');
  if (typeof d.revoked_kid !== 'string' || !KEY_ID.test(d.revoked_kid)) return bad('/revoked_kid');
  if (!isInteger(d.issued_at, 0, MAX_TIME)) return bad('/issued_at');
  return { ok: true, document: d as unknown as RevocationNotice };
}

/** The canonical text of a revocation notice. */
export function writeRevocationNotice(org: string, revokedKeyId: string, issuedAt: number): string {
  const text = canonicalize({ v: 1, type: 'revocation', org, revoked_kid: revokedKeyId, issued_at: issuedAt });
  if (!readRevocationNotice(text).ok) throw new Error('not a valid revocation notice');
  return text;
}

/** Reads a "Check my setup" document: exactly `mode`, `nonce`, `org`, `type`, `v`. */
export function readSetupCheck(text: string | Uint8Array): ReadResult<SetupCheckDocument> {
  const parsed = parse(text);
  if (!parsed.ok) return parsed;
  const d = parsed.document;
  const unsupported = header(d, 'setup_check');
  if (unsupported !== null) return { ok: false, problem: unsupported };
  if (!hasExactly(d, SETUP_CHECK_KEYS)) return bad('');
  if (typeof d.org !== 'string' || !ID.test(d.org)) return bad('/org');
  if (d.mode !== 'live' && d.mode !== 'test') return bad('/mode');
  if (typeof d.nonce !== 'string' || !NONCE.test(d.nonce)) return bad('/nonce');
  return { ok: true, document: d as unknown as SetupCheckDocument };
}

/**
 * Reads signed settings from their canonical text: exactly `mode`, `not_after`, `org`, `settings`, `type`, `v`,
 * `version`, and inside `settings` exactly `limits`, `quiet`, `web_domains`.
 */
export function readSettingsDocument(text: string | Uint8Array): ReadResult<SettingsDocument> {
  const parsed = parse(text);
  if (!parsed.ok) return parsed;
  const d = parsed.document;
  const unsupported = header(d, 'inapp_settings');
  if (unsupported !== null) return { ok: false, problem: unsupported };
  if (!hasExactly(d, SETTINGS_KEYS)) return bad('');
  if (typeof d.org !== 'string' || !ID.test(d.org)) return bad('/org');
  if (d.mode !== 'live' && d.mode !== 'test') return bad('/mode');
  if (!isInteger(d.version, 1, MAX_SIGNED_VERSION)) return bad('/version');
  if (!isInteger(d.not_after, 0, MAX_TIME)) return bad('/not_after');
  const settings = d.settings;
  if (!isCanonicalObject(settings) || !hasExactly(settings, SETTINGS_PARTS)) return bad('/settings');
  const limits = settings.limits;
  if (!isCanonicalObject(limits) || !hasExactly(limits, LIMIT_KEYS)) return bad('/settings/limits');
  if (!isInteger(limits.per_day, 1, MAX_PER_DAY)) return bad('/settings/limits/per_day');
  if (!isInteger(limits.per_week, 1, MAX_PER_WEEK)) return bad('/settings/limits/per_week');
  if (!isInteger(limits.overlays_per_session, 1, MAX_OVERLAYS_PER_SESSION)) return bad('/settings/limits/overlays_per_session');
  const quiet = settings.quiet;
  if (!isCanonicalObject(quiet) || !hasExactly(quiet, QUIET_KEYS)) return bad('/settings/quiet');
  if (typeof quiet.defaults !== 'boolean') return bad('/settings/quiet/defaults');
  const screens = quiet.screens;
  if (!Array.isArray(screens) || screens.length > MAX_QUIET_SCREENS) return bad('/settings/quiet/screens');
  for (let i = 0; i < screens.length; i += 1) if (!isName(screens[i], MAX_QUIET_SCREEN_LENGTH)) return bad(`/settings/quiet/screens/${i}`);
  const words = quiet.words;
  if (!Array.isArray(words) || words.length > MAX_QUIET_WORDS) return bad('/settings/quiet/words');
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (!isName(word, MAX_QUIET_WORD_LENGTH) || CAPITAL.test(word)) return bad(`/settings/quiet/words/${i}`);
  }
  const domains = settings.web_domains;
  if (domains !== null) {
    if (!Array.isArray(domains) || domains.length > MAX_WEB_DOMAINS) return bad('/settings/web_domains');
    for (let i = 0; i < domains.length; i += 1) {
      const host = domains[i];
      if (typeof host !== 'string' || !isHost(host)) return bad(`/settings/web_domains/${i}`);
    }
  }
  return { ok: true, document: d as unknown as SettingsDocument };
}

/** Reads a withdrawal notice from its canonical text: exactly `issued_at`, `message_id`, `mode`, `org`, `through_version`, `type`, `v`. */
export function readWithdrawalNotice(text: string | Uint8Array): ReadResult<WithdrawalNotice> {
  const parsed = parse(text);
  if (!parsed.ok) return parsed;
  const d = parsed.document;
  const unsupported = header(d, 'withdrawal');
  if (unsupported !== null) return { ok: false, problem: unsupported };
  if (!hasExactly(d, WITHDRAWAL_KEYS)) return bad('');
  if (typeof d.org !== 'string' || !ID.test(d.org)) return bad('/org');
  if (d.mode !== 'live' && d.mode !== 'test') return bad('/mode');
  if (typeof d.message_id !== 'string' || !ID.test(d.message_id)) return bad('/message_id');
  if (!isInteger(d.through_version, 1, MAX_SIGNED_VERSION)) return bad('/through_version');
  if (!isInteger(d.issued_at, 0, MAX_TIME)) return bad('/issued_at');
  return { ok: true, document: d as unknown as WithdrawalNotice };
}

/** The canonical text of a withdrawal notice. */
export function writeWithdrawalNotice(org: string, mode: Mode, messageId: string, throughVersion: number, issuedAt: number): string {
  const text = canonicalize({ v: 1, type: 'withdrawal', org, mode, message_id: messageId, through_version: throughVersion, issued_at: issuedAt });
  if (!readWithdrawalNotice(text).ok) throw new Error('not a valid withdrawal notice');
  return text;
}

/**
 * One hash for all the documents of a request, in order: SHA-256 over the SHA-256 of each document. An approval
 * names this hash, so it approves exactly these documents and no others.
 */
export function documentsDigest(documents: readonly string[]): string {
  return hexEncode(sha256(...documents.map((text) => sha256(utf8(text)))));
}

/** Escapes one step of a JSON pointer (RFC 6901). */
export function pointer(path: string, key: string | number): string {
  return `${path}/${String(key).replace(/~/g, '~0').replace(/\//g, '~1')}`;
}
