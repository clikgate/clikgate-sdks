// What an app does with a signed message (SPEC.md, "Checking a message in the app"), written out as a reference:
// the mobile SDKs' own implementations, Clikgate's delivery and the vectors are all held to this. Nothing here signs.
import { readAppLink, readAppPath, readHttpsAppLink, schemeOf } from './address.js';
import { asciiLower, utf8 } from './bytes.js';
import { MAX_CANONICAL_BYTES } from './canonical.js';
import {
  MAX_OVERLAYS_PER_SESSION,
  MAX_PER_DAY,
  MAX_PER_WEEK,
  readMessageDocument,
  readRevocationNotice,
  readSettingsDocument,
  readWithdrawalNotice,
  type DeliveryLimits,
  type MessageDocument,
  type Mode,
  type SettingsDocument,
} from './document.js';
import {
  CURRENCY_PREFIXES,
  CURRENCY_SIGNS,
  CURRENCY_WORDS,
  INNER_SIGNS,
  SKELETON,
  UNSAFE_SCHEMES,
  VALUE_ABBREVIATIONS,
  VALUE_MARKS,
  VALUE_MAX_MARKS,
  VALUE_SCRIPTS,
  VALUE_SHAPES,
  VALUE_YEARS,
  inRanges,
  type ValueScript,
} from './data.js';
import { parsePublicKey, type PublicKey } from './keys.js';
import { verifyDocument, type Signature, type SignaturePurpose } from './signature.js';
import { fold, valueContactWords, valueRequestWords, valueSecretWords } from './text.js';

/** The most signatures a message or a notice carries. */
export const MAX_SIGNATURES = 8;
/** The most keys an app trusts. */
export const MAX_TRUSTED_KEYS = 8;

/** Why a message isn't shown. All of them are reported as `signature_invalid`; the detail is for the debug log. */
export type VerificationFailure = 'malformed' | 'unknown_key' | 'key_revoked' | 'wrong_mode' | 'bad_signature' | 'wrong_app' | 'wrong_device' | 'expired' | 'older_version';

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

/** What the app remembers between runs. All of it is kept for good. */
export interface AppState {
  /** Key IDs revoked by a notice. Never cleared. */
  revoked: Set<string>;
  /**
   * The lowest version of each message the app still accepts: the highest one it has seen, or one above the
   * version a withdrawal covers. The version of the signed settings is kept here too, under
   * {@link SETTINGS_NAME}.
   */
  versions: Map<string, number>;
  /** The last signed settings that passed every check, as they arrived. Replaced only by newer ones. */
  settings: SignedNotice | null;
}

/** The name the version of the signed settings is remembered under. No message ID can be this. */
export const SETTINGS_NAME = '~settings';

export const newAppState = (): AppState => ({ revoked: new Set(), versions: new Map(), settings: null });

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
  /** The message was asked for by a paired test phone ("Show now"). Test mode only. */
  paired?: boolean;
  /** This phone's own preview ID, when it is paired as a preview phone. A preview is shown only on the phone it names. */
  previewId?: string | null;
}

/**
 * Checks one message of a manifest, in the order every app follows:
 * 1. the bytes of `signed` (at most 1 MiB);
 * 2. the first of up to eight signatures made by a trusted key that isn't revoked and fits the app's mode;
 * 3. the document's shape; its mode; its apps; its ID, version and variant against the entry;
 * 4. a preview only on the phone it names, and never at or after its end; the end of its window; and that it isn't
 *    older than a version already seen.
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
  // A preview is for one phone: the one whose preview ID it names
  if (document.preview !== false && (typeof options.previewId !== 'string' || options.previewId !== document.preview.device)) return fail('wrong_device');
  // A paired test phone may be shown a Test message outside its window ("Show now"); a preview, and anything in a
  // Live app, never
  const outsideWindowAllowed = trust.mode === 'test' && options.paired === true && document.preview === false;
  if (!outsideWindowAllowed && document.not_after !== null && nowSeconds >= document.not_after) return fail('expired');
  if (document.preview === false) {
    const seen = state.versions.get(document.message_id);
    if (seen !== undefined && document.version < seen) return fail('older_version');
    state.versions.set(document.message_id, document.version);
  }
  return { ok: true, document, keyId };
}

/**
 * The key that signed `signed` for `purpose`: the first of up to eight signatures made by a trusted key that isn't
 * revoked and fits the app's mode. The same search as for a message.
 */
function signerOf(notice: SignedNotice, purpose: SignaturePurpose, trust: AppTrust, state: AppState): { ok: true; keyId: string } | { ok: false; failure: VerificationFailure } {
  if (typeof notice?.signed !== 'string' || !Array.isArray(notice.signatures)) return { ok: false, failure: 'malformed' };
  const bytes = utf8(notice.signed);
  if (bytes.length > MAX_CANONICAL_BYTES) return { ok: false, failure: 'malformed' };
  let sawKnown = false;
  let sawRevoked = false;
  let sawOtherMode = false;
  let tried = false;
  for (const signature of notice.signatures.slice(0, MAX_SIGNATURES)) {
    const key = trust.keys.find((item) => item.keyId === signature?.kid);
    if (key === undefined) continue;
    sawKnown = true;
    if (state.revoked.has(key.keyId)) sawRevoked = true;
    else if (!fitsMode(key, trust.mode)) sawOtherMode = true;
    else if (verifyDocument(key, purpose, bytes, signature)) return { ok: true, keyId: key.keyId };
    else tried = true;
  }
  if (!sawKnown) return { ok: false, failure: 'unknown_key' };
  // A signature that was tried and failed outranks the reasons for not trying the others
  if (tried) return { ok: false, failure: 'bad_signature' };
  return { ok: false, failure: sawRevoked ? 'key_revoked' : sawOtherMode ? 'wrong_mode' : 'bad_signature' };
}

/**
 * Takes in one withdrawal notice. It counts only when a key the app trusts for its mode signed it, for the
 * purpose `withdrawal`, and the notice is for the app's mode. From then on no version of that message up to
 * `through_version` is shown: the app remembers the next version as the lowest it accepts, for good. A later
 * version, signed after the notice, is shown as usual. Returns what was withdrawn, or null when the notice has
 * no effect (and it is then simply ignored). Previews are not affected.
 */
export function acceptWithdrawal(notice: SignedNotice, trust: AppTrust, state: AppState): { message_id: string; through_version: number } | null {
  if (!signerOf(notice, 'withdrawal', trust, state).ok) return null;
  const read = readWithdrawalNotice(notice.signed);
  if (!read.ok || read.document.mode !== trust.mode) return null;
  const { message_id, through_version } = read.document;
  const seen = state.versions.get(message_id);
  if (seen === undefined || seen <= through_version) state.versions.set(message_id, through_version + 1);
  return { message_id, through_version };
}

export type SettingsResult = { ok: true; document: SettingsDocument; keyId: string } | { ok: false; failure: VerificationFailure };

/** Checks signed settings without remembering anything: signature, shape, mode, end and version. */
function checkSettings(notice: SignedNotice, trust: AppTrust, state: AppState, nowSeconds: number): SettingsResult {
  const signer = signerOf(notice, 'inapp-settings', trust, state);
  if (!signer.ok) return signer;
  const read = readSettingsDocument(notice.signed);
  if (!read.ok) return { ok: false, failure: 'malformed' };
  const document = read.document;
  if (document.mode !== trust.mode) return { ok: false, failure: 'wrong_mode' };
  if (nowSeconds >= document.not_after) return { ok: false, failure: 'expired' };
  const seen = state.versions.get(SETTINGS_NAME);
  if (seen !== undefined && document.version < seen) return { ok: false, failure: 'older_version' };
  return { ok: true, document, keyId: signer.keyId };
}

/**
 * Takes in the signed settings of a manifest. When they pass every check the app remembers their version and
 * keeps them, in place of the ones it held. When they don't, nothing changes: what the app held stays. Never throws.
 */
export function acceptSettings(notice: SignedNotice, trust: AppTrust, state: AppState, nowSeconds: number): SettingsResult {
  const result = checkSettings(notice, trust, state, nowSeconds);
  if (result.ok) {
    state.versions.set(SETTINGS_NAME, result.document.version);
    state.settings = { signed: notice.signed, signatures: notice.signatures.slice(0, MAX_SIGNATURES) };
  }
  return result;
}

/** The settings a manifest carries without a signature, as far as the signed ones can replace them. */
export interface UnsignedSettings {
  /** null when the manifest gives none. */
  limits: DeliveryLimits | null;
  quiet_screens: string[];
  quiet_words: string[];
  web_domains: string[] | null;
}

/** The settings an app works with. */
export interface SettingsInForce {
  /**
   * `signed`: the signed settings the app holds. `floor`: the app has held signed settings before and holds no
   * valid ones now. `unsigned`: the app has never held signed settings.
   */
  source: 'signed' | 'floor' | 'unsigned';
  limits: DeliveryLimits;
  /** Whether the built-in quiet words apply. Only signed settings can turn them off. */
  quiet_defaults: boolean;
  quiet_screens: string[];
  /** Words on top of the built-in ones. */
  quiet_words: string[];
  web_domains: string[] | null;
}

/** The limits of an app that holds no settings it can trust. */
export const FLOOR_LIMITS: DeliveryLimits = { per_day: 1, per_week: 3, overlays_per_session: 1 };

const capped = (value: number, most: number): number => (Number.isInteger(value) && value >= 1 ? Math.min(value, most) : 1);

/**
 * The settings in force after a manifest was taken in (SPEC.md, "The settings in force"):
 * 1. signed settings the app holds that still pass every check: used whole, and nothing unsigned is;
 * 2. otherwise, when the app has held signed settings before: the built-in quiet words, the lowest limits, and
 *    the unsigned web domains only where they narrow the last signed ones;
 * 3. otherwise the unsigned settings, with the built-in quiet words always on and the limits capped.
 */
export function settingsInForce(unsigned: UnsignedSettings, trust: AppTrust, state: AppState, nowSeconds: number): SettingsInForce {
  const held = state.settings === null ? null : readSettingsDocument(state.settings.signed);
  if (state.settings !== null && checkSettings(state.settings, trust, state, nowSeconds).ok && held !== null && held.ok) {
    const s = held.document.settings;
    return { source: 'signed', limits: { ...s.limits }, quiet_defaults: s.quiet.defaults, quiet_screens: [...s.quiet.screens], quiet_words: [...s.quiet.words], web_domains: s.web_domains === null ? null : [...s.web_domains] };
  }
  if (state.versions.has(SETTINGS_NAME)) {
    // The last signed list still narrows, though its other settings ended with it
    const last = held !== null && held.ok ? held.document.settings.web_domains : null;
    const given = unsigned.web_domains;
    const domains = last === null ? given : given === null ? last : given.filter((host) => last.includes(host));
    return { source: 'floor', limits: { ...FLOOR_LIMITS }, quiet_defaults: true, quiet_screens: [...unsigned.quiet_screens], quiet_words: [...unsigned.quiet_words], web_domains: domains === null ? null : [...domains] };
  }
  const limits =
    unsigned.limits === null
      ? { ...FLOOR_LIMITS }
      : {
          per_day: capped(unsigned.limits.per_day, MAX_PER_DAY),
          per_week: capped(unsigned.limits.per_week, MAX_PER_WEEK),
          overlays_per_session: capped(unsigned.limits.overlays_per_session, MAX_OVERLAYS_PER_SESSION),
        };
  return { source: 'unsigned', limits, quiet_defaults: true, quiet_screens: [...unsigned.quiet_screens], quiet_words: [...unsigned.quiet_words], web_domains: unsigned.web_domains === null ? null : [...unsigned.web_domains] };
}

/** A limit a message carries for itself only ever narrows the organisation's: the lower of the two counts. */
export const messageLimit = (own: number | null, organisation: number): number => (own === null || !Number.isInteger(own) || own < 1 ? organisation : Math.min(own, organisation));

/**
 * One manifest: the revocations first, then the withdrawals, then the signed settings, then every message. The
 * order of the results is the order of `messages`.
 */
export function verifyManifest(
  manifest: { revocations?: SignedNotice[]; withdrawals?: SignedNotice[]; signed_settings?: SignedNotice | null; messages: SignedEntry[] },
  trust: AppTrust,
  state: AppState,
  nowSeconds: number,
  options: VerifyOptions = {},
): VerificationResult[] {
  for (const notice of manifest.revocations ?? []) acceptRevocation(notice, trust, state);
  for (const notice of manifest.withdrawals ?? []) acceptWithdrawal(notice, trust, state);
  if (manifest.signed_settings !== undefined && manifest.signed_settings !== null) acceptSettings(manifest.signed_settings, trust, state, nowSeconds);
  return manifest.messages.map((entry) => verifyMessage(entry, trust, state, nowSeconds, options));
}

// OPENING A DEEP LINK

/** What a phone opens for a deep link. */
export type DeepLinkTarget =
  /** A page of the app, handed to the app's own path handler as `path` (`/wallet/fund?amount=5000`). */
  | { kind: 'page'; path: string }
  /** A link on the app's own scheme, opened inside this app and nowhere else. */
  | { kind: 'app_link'; address: string };

/**
 * What a phone opens for the `path` of a `deep_link` action or of its fallback (SPEC.md, "Opening a deep link"),
 * or null when it opens nothing and goes on to the fallback. `appSchemes` are the link schemes this app itself
 * registered, as the phone knows them from its own bundle.
 *
 * An app link in its web form (`https://host/page`) is opened as the page it names: the path and parameters of
 * the address. The host is compared with nothing, nothing is asked of it, no link is resolved and no browser is
 * opened. So where the button leads is exactly what was signed.
 */
export function deepLinkTarget(path: unknown, appSchemes: readonly string[]): DeepLinkTarget | null {
  if (typeof path !== 'string') return null;
  if (path.startsWith('/')) return readAppPath(path).ok ? { kind: 'page', path } : null;
  if (path.startsWith('https://')) {
    const link = readHttpsAppLink(path);
    return link.ok ? { kind: 'page', path: link.value.path } : null;
  }
  const scheme = schemeOf(path);
  if (scheme === null || UNSAFE_SCHEMES.includes(scheme) || !appSchemes.includes(scheme) || !readAppLink(path).ok) return null;
  return { kind: 'app_link', address: path };
}

// VALUES FILLED IN ON THE PHONE

/** A script a value's letter belongs to, or null when the code point isn't a letter a value may hold. */
function scriptOf(codePoint: number): ValueScript | null {
  for (const script of VALUE_SCRIPTS) {
    if (inRanges(codePoint, script.ranges)) return script;
  }
  return null;
}

/**
 * What a letter of a value is read as when the value is searched for secret words: its Latin letter or letters
 * (`É` is `e`, Cyrillic `Р` is `p`, `ß` is `ss`), or `.` for a letter with no Latin reading. A phone takes this
 * from the `value_letters` table of data.json, which is made with this function.
 */
export function valueLetterBase(codePoint: number): string {
  const letters = Array.from(fold(String.fromCodePoint(codePoint))).filter((char) => char >= 'a' && char <= 'z');
  return letters.length === 0 ? '.' : letters.join('');
}

const VALUE_SECRETS: readonly string[][] = valueSecretWords().map((item) => item.split(' '));
/** What a name of several words may not hold: the request words of one word and the contact words. */
const VALUE_PHRASE_WORDS: readonly string[][] = [...valueRequestWords(), ...valueContactWords()].map((item) => [item]);
const VALUE_SPACES = [0x20, 0xa0, 0x202f];
const isAsciiDigit = (codePoint: number | undefined): boolean => codePoint !== undefined && codePoint >= 0x30 && codePoint <= 0x39;
const sameOrPlural = (unit: string, word: string): boolean => unit === word || unit === `${word}s` || unit === `${word}es`;

/** True when the words of a value, as a phone reads them, hold one of `words` (each a list of one or more words). */
function holdsWord(units: readonly string[], words: readonly string[][]): boolean {
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i] as string;
    const pair = i + 1 < units.length ? unit + (units[i + 1] as string) : null;
    // A run of single characters reads as one word: "P I N", "O.T.P"
    let run = '';
    if (unit.length === 1 && (i === 0 || (units[i - 1] as string).length !== 1)) {
      for (let j = i; j < units.length && (units[j] as string).length === 1; j += 1) run += units[j] as string;
    }
    for (const secret of words) {
      if (secret.length === 1) {
        const word = secret[0] as string;
        if (sameOrPlural(unit, word) || (pair !== null && sameOrPlural(pair, word)) || (run.length >= 2 && sameOrPlural(run, word))) return true;
      } else if (i + secret.length <= units.length && secret.every((word, index) => sameOrPlural(units[i + index] as string, word))) {
        return true;
      }
    }
  }
  return false;
}

interface NameShape {
  readonly maxCharacters: number;
  readonly maxWords: number;
  readonly maxDigits: number;
  readonly year: boolean;
  readonly phrase: boolean;
  readonly punctuation: string;
}

/** A name: letters of one script with their marks, spaces between words, and the punctuation its kind allows. */
function acceptName(value: string, shape: NameShape): boolean {
  const points = Array.from(value, (char) => char.codePointAt(0) as number);
  if (points.length < 1 || points.length > shape.maxCharacters) return false;
  let script: ValueScript | null = null;
  let letters = 0;
  let words = 1;
  let marks = 0;
  // The runs of digits, for the limit on digits and the one year
  const runs: string[] = [];
  let previous: 'start' | 'letter' | 'mark' | 'digit' | 'space' | 'punctuation' = 'start';
  // For the address shapes: one character per code point, marks left out
  let plain = '';
  // For the secret words: the value's words as a phone reads them. A word also ends where its case changes
  const units: string[] = [];
  let unit = '';
  // How many capital letters the unit ends with, and the case of its last letter (ASCII letters only)
  let capitals = 0;
  let lastCase: 'upper' | 'lower' | 'none' = 'none';
  // The letters since the last character that wasn't a letter or a mark: how many, and what they are read as
  let run = 0;
  let runBase = '';
  const endUnit = (): void => {
    if (unit !== '') units.push(unit);
    unit = '';
    capitals = 0;
    lastCase = 'none';
  };
  const isLetterOrDigit = (point: number | undefined): boolean => point !== undefined && (isAsciiDigit(point) || scriptOf(point) !== null);
  for (let i = 0; i < points.length; i += 1) {
    const point = points[i] as number;
    const char = String.fromCodePoint(point);
    if (point === 0x20) {
      if (previous === 'start' || previous === 'space') return false;
      words += 1;
      plain += ' ';
      endUnit();
      previous = 'space';
    } else if (isAsciiDigit(point)) {
      if (previous === 'digit') runs[runs.length - 1] += char;
      else runs.push(char);
      plain += char;
      unit += SKELETON[char] ?? char;
      capitals = 0;
      lastCase = 'none';
      previous = 'digit';
    } else if (shape.punctuation.includes(char)) {
      // A sign between two letters or digits is read as the letter it is drawn as: "P!N", "passw()rd"
      let end = i;
      while (end < points.length && INNER_SIGNS.includes(String.fromCodePoint(points[end] as number)) && shape.punctuation.includes(String.fromCodePoint(points[end] as number))) end += 1;
      if (end > i && (previous === 'letter' || previous === 'mark' || previous === 'digit') && isLetterOrDigit(points[end])) {
        for (let j = i; j < end; j += 1) {
          const sign = String.fromCodePoint(points[j] as number);
          unit += SKELETON[sign] ?? '';
          plain += sign;
        }
        capitals = 0;
        lastCase = 'none';
        previous = 'punctuation';
        i = end - 1;
      } else {
        // A full stop ends an abbreviation or stands inside a number: after one letter ("J."), after a listed
        // abbreviation ("Ltd."), or between two digits ("2.5")
        if (char === '.') {
          const decimal = previous === 'digit' && isAsciiDigit(points[i + 1]);
          const short = (previous === 'letter' || previous === 'mark') && (run === 1 || VALUE_ABBREVIATIONS.includes(runBase));
          if (!decimal && !short) return false;
        }
        plain += char;
        endUnit();
        previous = 'punctuation';
      }
    } else if (inRanges(point, VALUE_MARKS) || (script !== null && inRanges(point, script.marks))) {
      // A mark stands on a letter, and a letter carries only a few
      if (previous !== 'letter' && previous !== 'mark') return false;
      marks += 1;
      if (marks > VALUE_MAX_MARKS) return false;
      previous = 'mark';
    } else {
      const own = scriptOf(point);
      // Every letter of a value is of one script: a look-alike from another script has no place in it
      if (own === null || (script !== null && own !== script)) return false;
      script = own;
      letters += 1;
      marks = 0;
      const base = valueLetterBase(point);
      const letterCase = point >= 0x41 && point <= 0x5a ? 'upper' : point >= 0x61 && point <= 0x7a ? 'lower' : 'none';
      if (lastCase === 'lower' && letterCase === 'upper') {
        // A capital after a small letter starts a word: "EnterPIN" is "Enter", "PIN"
        endUnit();
      } else if (letterCase === 'lower' && capitals >= 2) {
        // After a run of capitals, the last capital may end that word or start the next, so it stands alone:
        // "PINcode" is "PI", "N", "code" and "OTPNow" is "OTP", "N", "ow". Neighbours are also read together
        const last = unit.slice(-1);
        unit = unit.slice(0, -1);
        endUnit();
        units.push(last);
      }
      unit += Array.from(base, (item) => SKELETON[item] ?? item).join('');
      capitals = letterCase === 'upper' ? capitals + 1 : 0;
      lastCase = letterCase;
      plain += base === '.' ? 'x' : (base[0] as string);
      if (previous !== 'letter' && previous !== 'mark') {
        run = 0;
        runBase = '';
      }
      run += 1;
      runBase += base;
      previous = 'letter';
    }
  }
  endUnit();
  if (previous === 'space' || letters < 1 || words > shape.maxWords) return false;
  // Digits: a few, or one year and nothing else
  const digits = runs.join('').length;
  const year = shape.year && runs.length === 1 && digits === 4 && Number(runs[0]) >= VALUE_YEARS[0] && Number(runs[0]) <= VALUE_YEARS[1];
  if (digits > shape.maxDigits && !year) return false;
  // How a web address is written: "www." in any case; a "." with two letters straight after it; or a "." between
  // a letter and two characters that read as letters ("help.c0m", "help.1o")
  if (plain.includes('www.') || /\.[a-z]{2}/.test(plain) || /[a-z]\.[a-z013457]{2}/.test(plain)) return false;
  if (holdsWord(units, VALUE_SECRETS)) return false;
  // A name of several words may not tell the reader to do something, or how to reach somebody
  return !(shape.phrase && holdsWord(units, VALUE_PHRASE_WORDS));
}

const currencyWord = (word: string): boolean => CURRENCY_WORDS.includes(asciiLower(word));
/** From this many digits on, a number could be a phone or account number (the same count the text rules use). */
const LONG_NUMBER_DIGITS = 7;

/**
 * An amount: a number, with a currency before it, after it or both. The number has no leading zero, at most nine
 * digits before its decimal mark, thousands in threes when it is grouped, and at most two digits after the mark.
 * Letters appear only as a currency word. Seven or more digits are an amount only next to a currency or with
 * their thousands grouped by commas: a bare run of digits, or groups set apart by spaces or dots, is how a phone
 * number is written.
 */
function acceptAmount(value: string): boolean {
  const points = Array.from(value, (char) => char.codePointAt(0) as number);
  if (points.length < 1 || points.length > 24) return false;
  let at = 0;
  const isLetter = (point: number | undefined): boolean => point !== undefined && ((point >= 0x41 && point <= 0x5a) || (point >= 0x61 && point <= 0x7a));
  const sign = (): boolean => {
    if (points[at] !== undefined && CURRENCY_SIGNS.includes(String.fromCodePoint(points[at] as number))) {
      at += 1;
      return true;
    }
    return false;
  };
  const word = (): string => {
    let end = at;
    while (isLetter(points[end])) end += 1;
    const text = String.fromCodePoint(...points.slice(at, end));
    at = end;
    return text;
  };
  const space = (): boolean => {
    if (points[at] !== undefined && VALUE_SPACES.includes(points[at] as number)) {
      at += 1;
      return true;
    }
    return false;
  };
  // Before the number: a sign, a currency word, or a prefix letter straight before the digits ("N5,000")
  let currency = false;
  if (sign()) {
    space();
    currency = true;
  } else if (isLetter(points[at])) {
    const text = word();
    const spaced = space();
    if (!(currencyWord(text) || (!spaced && CURRENCY_PREFIXES.includes(asciiLower(text))))) return false;
    currency = true;
  }
  // The number
  const digitsFrom = at;
  while (isAsciiDigit(points[at])) at += 1;
  let whole = at - digitsFrom;
  if (whole < 1) return false;
  const first = whole;
  const leadingZero = points[digitsFrom] === 0x30 && first > 1;
  if (leadingZero) return false;
  const three = (from: number): boolean => isAsciiDigit(points[from]) && isAsciiDigit(points[from + 1]) && isAsciiDigit(points[from + 2]) && !isAsciiDigit(points[from + 3]);
  const separator = points[at];
  const groupSeparators = [0x2c, 0x2e, 0x20, 0xa0, 0x202f];
  let grouped = false;
  if (first <= 3 && points[digitsFrom] !== 0x30 && separator !== undefined && groupSeparators.includes(separator)) {
    while (points[at] === separator && three(at + 1)) {
      at += 4;
      whole += 3;
      grouped = true;
    }
  }
  if (whole > 9) return false;
  // The decimal part: a mark that isn't the grouping separator, then one or two digits
  const mark = points[at];
  if ((mark === 0x2e || mark === 0x2c) && !(grouped && mark === separator) && isAsciiDigit(points[at + 1])) {
    const decimals = isAsciiDigit(points[at + 2]) ? 2 : 1;
    if (isAsciiDigit(points[at + 1 + decimals])) return false;
    at += 1 + decimals;
  }
  // After the number: nothing, or a currency with at most one space before it
  const spaced = space();
  if (sign()) currency = true;
  else if (isLetter(points[at])) {
    if (!currencyWord(word())) return false;
    currency = true;
  } else if (spaced) return false;
  if (at !== points.length) return false;
  // A long number is an amount only when something says so: a currency next to it, or commas between its thousands
  return whole < LONG_NUMBER_DIGITS || currency || (grouped && separator === 0x2c);
}

/**
 * Whether an app may put a value it got from Clikgate at delivery into a signed text (SPEC.md, "Values filled in
 * on the phone"). Such values aren't signed, so only narrow shapes are let through; for anything else the app
 * uses the signed fallback text. `goal_progress` is made by the app itself and is never accepted from outside.
 * Everything here is decided by the tables of data.ts: nothing asks the platform about Unicode.
 */
export function acceptPlaceholderValue(name: string, value: string): boolean {
  if (typeof value !== 'string') return false;
  if (name === 'reward_amount') return acceptAmount(value);
  if (name === 'first_name_of_referrer' || name === 'campaign_name' || name === 'partner_display_name') return acceptName(value, VALUE_SHAPES[name]);
  return false;
}

/**
 * Whether an app may show a verified message at this moment: not before its start, by the app's own clock. A
 * paired test phone may be shown a Test message outside its window; a preview follows its window like any other.
 */
export function mayShowNow(document: MessageDocument, trust: AppTrust, nowSeconds: number, options: VerifyOptions = {}): boolean {
  if (trust.mode === 'test' && options.paired === true && document.preview === false) return true;
  return document.not_before === null || nowSeconds >= document.not_before;
}
