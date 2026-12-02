// The checks a message goes through before it is signed (SPEC.md, "Checks before signing"). The structural checks
// always run; the organisation's rules run unless the mode is `automatic`.
//
// A document is always walked in canonical key order (`entriesOf`), never in the order a runtime keeps keys in,
// so every port finds the same reasons in the same order.
import {
  CUSTOM_ACTION_KEY,
  digitCount,
  domainAllowed,
  isClikgateLinkHost,
  isHost,
  pathParameters,
  readAppLink,
  readAppPath,
  readHttpsAppLink,
  readWebAddress,
  schemeOf,
  type AppPath,
  type DomainPattern,
  type Parameter,
  type Read,
} from './address.js';
import { asciiLower, codePointLength } from './bytes.js';
import { entriesOf, isCanonicalObject, keysOf, type CanonicalObject, type CanonicalValue } from './canonical.js';
import { MAX_ACTIONS, MAX_DOCUMENT_TEXT_CODE_POINTS, MAX_SHOWN_TEXT_CODE_POINTS, MAX_TEXTS, MAX_TEXT_CODE_POINTS, PLACEHOLDERS, SCHEMA_VERSIONS, UTM_PARAMETERS } from './data.js';
import { pointer, type MessageDocument } from './document.js';
import { MAX_REASONS, reasons, type Reason } from './reasons.js';
import type { Rules } from './rules-file.js';
import { blockedWords, contactDetails, joinedPlaceholders, placeholdersIn, prepareText, secretRequests, withFallbacks } from './text.js';

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const TRANSLATION_KEY = /^[A-Za-z0-9_.-]{1,120}$/;
/** A text that starts like an address: `scheme://`, `//host`, or one of the schemes that need no slashes. */
const ADDRESS_LIKE = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/|\/\/|(javascript|data|vbscript|file|blob|about|intent|tel|sms|smsto|mailto|geo|market):)/i;
/** The largest image variant a document may list, in bytes. */
export const MAX_ASSET_BYTES = 10_485_760;
/** The most code points a text an action hands the app may hold. */
const MAX_VALUE_LENGTH = 500;
/** A folded text may be this many times as long as the limit for the text itself. */
const MAX_FOLDED_GROWTH = 2;

// A Map, not an object: an action's type is text from a request, and must never find a member of an object
const ACTION_FIELDS = new Map<string, readonly string[]>([
  ['deep_link', ['type', 'path', 'fallback']],
  ['clikgate_link', ['type', 'link_id']],
  ['web', ['type', 'url', 'open_in', 'add_utm']],
  ['message', ['type', 'message_id']],
  ['referral_invite', ['type', 'program_id']],
  ['custom', ['type', 'key', 'values']],
  ['close', ['type']],
]);

/** What a phone fills placeholders with when it is given no value: the fallback texts of a message, and the languages they are looked up by. */
export interface Fills {
  /** The fallback texts: placeholder, then language. */
  readonly fallbacks: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** The language a phone takes a fallback text from when the text's own language has none. */
  readonly defaultLanguage: string | null;
  /** The languages of the message's texts, in canonical order. */
  readonly languages: readonly string[];
}

/** Reads the fallback texts of a message as a phone uses them. */
export function fillsOf(message: CanonicalObject): Fills {
  const fallbacks = new Map<string, Map<string, string>>();
  const given = message.placeholder_fallbacks;
  for (const [name, texts] of isCanonicalObject(given) ? entriesOf(given) : []) {
    if (!PLACEHOLDERS.includes(name) || !isCanonicalObject(texts)) continue;
    const byLanguage = new Map<string, string>();
    for (const [language, text] of entriesOf(texts)) if (typeof text === 'string') byLanguage.set(language, text);
    fallbacks.set(name, byLanguage);
  }
  return {
    fallbacks,
    defaultLanguage: typeof message.default_language === 'string' ? message.default_language : null,
    languages: isCanonicalObject(message.translations) ? keysOf(message.translations).filter((code) => LANGUAGE.test(code)) : [],
  };
}

/**
 * The fallback text of each placeholder for a text in `language`: the one written for that language, else the
 * one written for the message's default language. A placeholder with neither isn't in the answer.
 */
export function fallbacksFor(fills: Fills, language: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const name of PLACEHOLDERS) {
    const texts = fills.fallbacks.get(name);
    const text = texts?.get(language) ?? (fills.defaultLanguage === null ? undefined : texts?.get(fills.defaultLanguage));
    if (text !== undefined) out.set(name, text);
  }
  return out;
}

/** What a request adds to the settings for one check. */
export interface CheckContext {
  /** The organisation's Clikgate link domains as Clikgate reports them. They can only add refusals. */
  linkDomains?: readonly string[];
}

/** Thrown inside a check to stop it once it has as many reasons as an answer carries. */
class Enough extends Error {}

class Check {
  readonly found: Reason[] = [];
  private texts = 0;
  private textCodePoints = 0;
  private shownCodePoints = 0;
  private actions = 0;
  private readonly linkHosts: readonly string[];
  /** What a phone fills placeholders with when it has no value. */
  private fills: Fills = { fallbacks: new Map(), defaultLanguage: null, languages: [] };

  constructor(
    private readonly rules: Rules,
    private readonly document: number,
    /** False in `automatic` mode: only the structure is checked. */
    private readonly enforce: boolean,
    context: CheckContext,
  ) {
    this.linkHosts = (context.linkDomains ?? []).filter((item) => typeof item === 'string' && isHost(item));
  }

  private at(path: string, language?: string): { document: number; path: string; language?: string } {
    return language === undefined ? { document: this.document, path } : { document: this.document, path, language };
  }

  /** Adds a reason. A document's check ends when it has as many as an answer carries. */
  private add(reason: Reason): void {
    this.found.push(reason);
    if (this.found.length >= MAX_REASONS) throw new Enough();
  }

  // TEXT

  /** Takes in what a phone fills placeholders with when it has no value: the fallback texts and their languages. */
  filledBy(message: CanonicalObject): void {
    this.fills = fillsOf(message);
  }

  /**
   * A text as a phone shows it when placeholders have no value (SPEC.md, "Placeholders"): once for every choice
   * of its placeholders that have a fallback text, with those replaced by it and the others left as they are.
   * The fallback is the one written for the text's language, else for the message's `default_language`. A text
   * without a language (a value an action hands the app) is filled in for every language of the message.
   */
  private shown(value: string, language: string | undefined): string[] {
    const names = PLACEHOLDERS.filter((name) => value.includes(`{${name}}`));
    if (names.length === 0) return [];
    const { languages: all, defaultLanguage } = this.fills;
    const languages = language !== undefined ? [language] : all.length > 0 ? all : defaultLanguage !== null ? [defaultLanguage] : [];
    const out: string[] = [];
    for (const code of languages) {
      const fallbacks = fallbacksFor(this.fills, code);
      const resolved: Array<[string, string]> = [];
      for (const name of names) {
        const text = fallbacks.get(name);
        if (text !== undefined) resolved.push([name, text]);
      }
      // Every choice but the empty one, counted up in binary with the first name as the lowest digit
      for (let mask = 1; mask < 1 << resolved.length; mask += 1) {
        const chosen = new Map<string, string>();
        resolved.forEach(([name, text], index) => {
          if ((mask & (1 << index)) !== 0) chosen.set(name, text);
        });
        const filled = withFallbacks(value, chosen);
        if (filled !== value && !out.includes(filled)) out.push(filled);
      }
    }
    return out;
  }

  /**
   * Applies the text rules to one text. `found` holds what this text has been refused for already, so that the
   * same finding is reported once, however many of its filled-in forms hold it. Returns false when the text
   * wasn't looked at to the end.
   */
  private read(value: string, path: string, language: string | undefined, joins: boolean, found: Set<string>, filled: boolean): boolean {
    const where = this.at(path, language);
    const report = (reason: Reason): void => {
      const key = `${reason.code}\n${reason.kind ?? ''}\n${reason.value ?? ''}`;
      if (found.has(key)) return;
      found.add(key);
      this.add(filled ? reasons.asShown(reason) : reason);
    };
    const prepared = prepareText(value);
    // (A filled-in form is as long as its fallback texts make it: those are bounded together, where they are made)
    if (!filled && prepared.foldedLength > MAX_TEXT_CODE_POINTS * MAX_FOLDED_GROWTH) {
      report(reasons.invalidDocument(this.at(path)));
      return false;
    }
    // A text that hides the order it is read in isn't looked at any further: what the rules read is not what is shown
    if (prepared.direction === 'refused') {
      report(reasons.textDirection(where));
      return false;
    }
    if (joins) for (const name of joinedPlaceholders(prepared.folded)) report(reasons.placeholderJoined(where, name));
    for (const words of secretRequests(prepared, this.rules.text.requests, this.rules.text.words)) report(reasons.secretRequest(where, words));
    for (const word of blockedWords(prepared, this.rules.text.words)) report(reasons.blockedWord(where, word));
    for (const item of contactDetails(prepared, this.rules.text.contacts)) report(reasons.contactDetails(where, item.kind, item.value));
    return true;
  }

  text(value: string, path: string, language: string | undefined, placeholders: boolean): void {
    // What a text may cost is bounded before anything looks at it
    this.texts += 1;
    let length = 0;
    for (const _ of value) length += 1;
    this.textCodePoints += length;
    if (this.texts > MAX_TEXTS || this.textCodePoints > MAX_DOCUMENT_TEXT_CODE_POINTS) {
      // The document as a whole holds more text than a signer looks at: that is its one reason, and its check ends
      this.found.push(reasons.invalidDocument(this.at(path)));
      throw new Enough();
    }
    if (length > MAX_TEXT_CODE_POINTS) {
      this.add(reasons.invalidDocument(this.at(path)));
      return;
    }
    if (!this.enforce) return;
    const where = this.at(path, language);
    // What this text has been refused for: one text gives a reason once
    const found = new Set<string>();
    if (placeholders) {
      for (const name of placeholdersIn(value)) {
        if (this.rules.text.placeholders.includes(name)) continue;
        const reason = reasons.placeholderNotAllowed(where, name);
        const key = `${reason.code}\n${reason.kind ?? ''}\n${reason.value ?? ''}`;
        if (found.has(key)) continue;
        found.add(key);
        this.add(reason);
      }
    }
    // The text as it is written: a placeholder in it stands for whatever a phone may be given to put there
    if (!this.read(value, path, language, placeholders, found, false) || !placeholders) return;
    // And as a phone shows it when it is given nothing: with the fallback texts in their places
    for (const filled of this.shown(value, language)) {
      this.shownCodePoints += codePointLength(filled);
      if (this.shownCodePoints > MAX_SHOWN_TEXT_CODE_POINTS) {
        // More than a signer reads: one reason, and the document's check ends
        this.found.push(reasons.invalidDocument(this.at(path)));
        throw new Enough();
      }
      this.read(filled, path, language, false, found, true);
    }
  }

  private languageAllowed(code: string): boolean {
    const allowed = this.rules.languages;
    if (allowed === null) return true;
    const lower = asciiLower(code);
    return allowed.some((item) => lower === item || lower.startsWith(`${item}-`));
  }

  /** `{language: {id: text}}` (translations) or `{name: {language: text}}` (placeholder fallbacks). */
  textGroups(value: CanonicalValue | undefined, path: string, languageFirst: boolean): void {
    if (value === undefined) return;
    if (!isCanonicalObject(value)) {
      this.add(reasons.invalidDocument(this.at(path)));
      return;
    }
    for (const [outer, group] of entriesOf(value)) {
      const groupPath = pointer(path, outer);
      if (!isCanonicalObject(group) || (languageFirst && !LANGUAGE.test(outer))) {
        this.add(reasons.invalidDocument(this.at(groupPath)));
        continue;
      }
      if (languageFirst && this.enforce && !this.languageAllowed(outer)) this.add(reasons.languageNotAllowed(this.at(groupPath, outer), outer));
      for (const [inner, text] of entriesOf(group)) {
        const textPath = pointer(groupPath, inner);
        const language = languageFirst ? outer : inner;
        if (typeof text !== 'string' || !LANGUAGE.test(language)) {
          this.add(reasons.invalidDocument(this.at(textPath)));
          continue;
        }
        // A fallback is shown as it is: it holds no placeholders of its own
        this.text(text, textPath, language, languageFirst);
      }
    }
  }

  // ADDRESSES

  private placeholders(parameters: readonly Parameter[], path: string): void {
    for (const parameter of parameters) {
      for (const name of placeholdersIn(parameter.value)) {
        if (!this.rules.text.placeholders.includes(name)) this.add(reasons.placeholderNotAllowed(this.at(path), name));
      }
    }
  }

  /**
   * True for a host that Clikgate serves links on: one of Clikgate's own link domains, one the settings list
   * under `web.link_domains`, or one this request names. Where a link there leads is decided by Clikgate when
   * it is opened, so such an address is signed only as a Clikgate link, with its destination.
   */
  private linkHost(host: string): boolean {
    return isClikgateLinkHost(host) || linkDomain(host, this.rules.web.linkDomains) || this.linkHosts.some((item) => host === item || host.endsWith(`.${item}`));
  }

  /**
   * The host of an app link in its web form (`https://host/page`). A phone opens the page by its path and asks
   * nothing of the host, so the host only has to be one the organisation calls its own:
   * - one of `web.domains`; or
   * - one of its own link domains (`web.link_domains`), for a page it listed under `app.paths`. Anything else on
   *   a domain that Clikgate serves links on is taken for a Clikgate link, and belongs in a Clikgate link button.
   * Returns false after adding the reason.
   */
  private appLinkHost(host: string, segments: readonly string[], path: string): boolean {
    if (this.linkHost(host)) {
      if (linkDomain(host, this.rules.web.linkDomains) && pathParameters(segments, this.rules.app.paths) !== null) return true;
      this.add(reasons.appLinkOnLinkDomain(this.at(path), host, `/${segments.join('/')}`));
      return false;
    }
    if (!domainAllowed(host, this.rules.web.domains)) {
      this.add(reasons.domainNotAllowed(this.at(path), host));
      return false;
    }
    return true;
  }

  /** The host of a web page must be one of the organisation's own. Returns false after adding the reason. */
  private host(host: string, path: string): boolean {
    if (this.linkHost(host)) {
      this.add(reasons.clikgateLinkRequired(this.at(path), host));
      return false;
    }
    if (!domainAllowed(host, this.rules.web.domains)) {
      this.add(reasons.domainNotAllowed(this.at(path), host));
      return false;
    }
    return true;
  }

  web(address: string, path: string): void {
    const read = readWebAddress(address);
    if (!read.ok) {
      this.add(reasons.invalidWebAddress(this.at(path), address, read.problem));
      return;
    }
    if (!this.enforce || !this.host(read.value.host, path)) return;
    for (const parameter of read.value.parameters) {
      if (!UTM_PARAMETERS.includes(parameter.name) && !this.rules.web.parameters.includes(parameter.name)) {
        this.add(reasons.webParameterNotAllowed(this.at(path), read.value.host, parameter.name));
      }
    }
    this.placeholders(read.value.parameters, path);
  }

  private appPath(value: AppPath, path: string): void {
    if (!this.enforce) return;
    const written = `/${value.segments.join('/')}`;
    const names = pathParameters(value.segments, this.rules.app.paths);
    if (names === null) {
      if (this.rules.app.otherPaths === 'refuse') {
        this.add(reasons.pathNotAllowed(this.at(path), written));
        return;
      }
      // Not listed: allowed as a plain page, with nothing that looks like a phone or account number in it,
      // counted over the whole path so that a number can't be spread over its segments
      if (digitCount(written) >= 7) this.add(reasons.pathNumberNotAllowed(this.at(path), written));
      for (const parameter of value.parameters) this.add(reasons.pathParameterNotAllowed(this.at(path), written, parameter.name));
      return;
    }
    if (!names.includes('*')) {
      for (const parameter of value.parameters) {
        if (!names.includes(parameter.name)) this.add(reasons.pathParameterNotAllowed(this.at(path), written, parameter.name));
      }
    }
    this.placeholders(value.parameters, path);
  }

  /**
   * A deep link: a page of the app, written as an app path, as an app link on the app's own scheme, or as an app
   * link in its web form (`https://host/page`). In all three the app is handed a path and its parameters, so
   * those follow the app path rules whichever way they are written.
   */
  deepLink(address: string, path: string, extra: readonly Parameter[] = []): void {
    let read: Read<AppPath>;
    // The host of an app link in its web form
    let host: string | null = null;
    if (address.startsWith('/')) {
      read = readAppPath(address);
    } else if (address.startsWith('https://')) {
      const web = readWebAddress(address);
      if (!web.ok) {
        this.add(reasons.invalidWebAddress(this.at(path), address, web.problem));
        return;
      }
      // A phone opens the page by the path and parameters of the address, and never asks anybody where the
      // address leads: so it must read as an app path, and it is checked as one
      const link = readHttpsAppLink(address);
      read = link.ok ? { ok: true, value: link.value.app } : { ok: false, problem: link.problem };
      host = web.value.host;
    } else {
      const scheme = schemeOf(address);
      if (scheme === null) {
        this.add(reasons.invalidAppAddress(this.at(path), address));
        return;
      }
      if (this.enforce && !this.rules.app.schemes.includes(scheme)) {
        this.add(reasons.schemeNotAllowed(this.at(path), scheme));
        return;
      }
      read = readAppLink(address);
    }
    if (!read.ok) {
      this.add(reasons.invalidAppAddress(this.at(path), address));
      return;
    }
    const all = [...read.value.parameters];
    for (const parameter of extra) {
      if (all.some((item) => item.name === parameter.name)) {
        this.add(reasons.invalidAppAddress(this.at(path), address));
        return;
      }
      all.push(parameter);
    }
    if (host !== null && this.enforce && !this.appLinkHost(host, read.value.segments, path)) return;
    this.appPath({ segments: read.value.segments, parameters: all }, path);
  }

  // ACTIONS

  action(value: CanonicalValue, path: string, links: CanonicalObject | null): void {
    this.actions += 1;
    if (this.actions > MAX_ACTIONS) {
      // More actions than a signer looks at: one reason, and the document's check ends
      this.found.push(reasons.invalidDocument(this.at(path)));
      throw new Enough();
    }
    if (!isCanonicalObject(value)) {
      this.add(reasons.invalidAction(this.at(path)));
      return;
    }
    const type = value.type;
    if (typeof type !== 'string') {
      this.add(reasons.invalidAction(this.at(path)));
      return;
    }
    const fields = ACTION_FIELDS.get(type);
    if (fields === undefined) {
      this.add(reasons.unknownAction(this.at(pointer(path, 'type')), type));
      return;
    }
    if (keysOf(value).some((key) => !fields.includes(key))) {
      this.add(reasons.invalidAction(this.at(path)));
      return;
    }
    if (type === 'deep_link') {
      if (typeof value.path !== 'string') this.add(reasons.invalidAction(this.at(pointer(path, 'path'))));
      else this.deepLink(value.path, pointer(path, 'path'));
      const fallback = value.fallback;
      if (fallback !== undefined && fallback !== null) {
        const fallbackPath = pointer(path, 'fallback');
        const keys = isCanonicalObject(fallback) ? keysOf(fallback) : [];
        if (!isCanonicalObject(fallback) || keys.length !== 1) this.add(reasons.invalidAction(this.at(fallbackPath)));
        else if (typeof fallback.path === 'string') this.deepLink(fallback.path, pointer(fallbackPath, 'path'));
        else if (typeof fallback.url === 'string') this.web(fallback.url, pointer(fallbackPath, 'url'));
        else this.add(reasons.invalidAction(this.at(fallbackPath)));
      }
    } else if (type === 'web') {
      if (typeof value.url !== 'string') this.add(reasons.invalidAction(this.at(pointer(path, 'url'))));
      else this.web(value.url, pointer(path, 'url'));
      if (value.open_in !== undefined && value.open_in !== 'in_app' && value.open_in !== 'browser') this.add(reasons.invalidAction(this.at(pointer(path, 'open_in'))));
      if (value.add_utm !== undefined && typeof value.add_utm !== 'boolean') this.add(reasons.invalidAction(this.at(pointer(path, 'add_utm'))));
    } else if (type === 'clikgate_link') {
      const id = value.link_id;
      if (typeof id !== 'string' || !ID.test(id)) this.add(reasons.invalidAction(this.at(pointer(path, 'link_id'))));
      else if (links === null || !isCanonicalObject(links[id])) this.add(reasons.linkNotListed(this.at(pointer(path, 'link_id')), id));
    } else if (type === 'message') {
      if (typeof value.message_id !== 'string' || !ID.test(value.message_id)) this.add(reasons.invalidAction(this.at(pointer(path, 'message_id'))));
    } else if (type === 'referral_invite') {
      const program = value.program_id;
      if (program !== undefined && program !== null && (typeof program !== 'string' || !ID.test(program))) this.add(reasons.invalidAction(this.at(pointer(path, 'program_id'))));
    } else if (type === 'custom') {
      this.custom(value, path);
    }
  }

  private custom(value: CanonicalObject, path: string): void {
    const key = value.key;
    if (typeof key !== 'string' || !CUSTOM_ACTION_KEY.test(key)) {
      this.add(reasons.invalidAction(this.at(pointer(path, 'key'))));
      return;
    }
    const values = value.values ?? null;
    if (values !== null && !isCanonicalObject(values)) {
      this.add(reasons.invalidAction(this.at(pointer(path, 'values'))));
      return;
    }
    const pattern = this.rules.customActions.find((item) => item.key === key);
    if (this.enforce && pattern === undefined) {
      this.add(reasons.customActionNotAllowed(this.at(pointer(path, 'key')), key));
      return;
    }
    for (const [name, item] of values === null ? [] : entriesOf(values)) {
      const valuePath = pointer(pointer(path, 'values'), name);
      const scalar = typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean';
      if (!CUSTOM_ACTION_KEY.test(name) || !scalar || (typeof item === 'string' && codePointLength(item) > MAX_VALUE_LENGTH)) {
        this.add(reasons.invalidAction(this.at(valuePath)));
        continue;
      }
      if (this.enforce && pattern !== undefined && !pattern.values.includes('*') && !pattern.values.includes(name)) {
        this.add(reasons.customValueNotAllowed(this.at(valuePath), key, name));
        continue;
      }
      if (typeof item === 'string') this.value(item, valuePath);
    }
  }

  /** A text an action hands the app (a custom action's value, a Clikgate link's data): it follows the text rules. */
  private value(item: string, path: string): void {
    this.text(item, path, undefined, true);
  }

  private translationKey(item: CanonicalValue, path: string): void {
    if (typeof item !== 'string' || !TRANSLATION_KEY.test(item)) {
      this.add(reasons.invalidDocument(this.at(path)));
      return;
    }
    if (!this.enforce) return;
    // The app shows its own text for this key, which the signer never sees: only keys the organisation listed
    const listed = this.rules.text.translationKeys.some((entry) => (entry.endsWith('*') ? item.startsWith(entry.slice(0, -1)) : item === entry));
    if (!listed) this.add(reasons.translationKeyNotAllowed(this.at(path), item));
  }

  // THE REST OF THE MESSAGE

  /** Walks a part of the message: actions go to the action rules, any other text must not be an address. */
  walk(value: CanonicalValue, path: string, links: CanonicalObject | null, assets: Array<[string, string]> | null): void {
    if (typeof value === 'string') {
      if (ADDRESS_LIKE.test(value)) this.add(reasons.addressOutsideAction(this.at(path), value));
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => this.walk(item, pointer(path, index), links, assets));
      return;
    }
    if (!isCanonicalObject(value)) return;
    for (const [key, item] of entriesOf(value)) {
      const itemPath = pointer(path, key);
      if (key === 'action' || key === 'tap_action') {
        if (item !== null) this.action(item, itemPath, links);
        continue;
      }
      if (key === 'translation_key') {
        if (item !== null) this.translationKey(item, itemPath);
        continue;
      }
      if (assets !== null && (key === 'asset_id' || key === 'image') && typeof item === 'string') assets.push([item, itemPath]);
      this.walk(item, itemPath, links, assets);
    }
  }

  assets(value: CanonicalValue | undefined, used: ReadonlyArray<[string, string]>): void {
    const listed = isCanonicalObject(value) ? value : null;
    if (value !== undefined && listed === null) this.add(reasons.invalidDocument(this.at('/message/assets')));
    for (const [id, asset] of listed === null ? [] : entriesOf(listed)) {
      const path = pointer('/message/assets', id);
      const variants = isCanonicalObject(asset) ? asset.variants : undefined;
      if (!ID.test(id) || !isCanonicalObject(variants) || keysOf(variants).length === 0) {
        this.add(reasons.invalidAsset(this.at(path), id));
        continue;
      }
      for (const [density, variant] of entriesOf(variants)) {
        const ok =
          isCanonicalObject(variant) &&
          typeof variant.sha256 === 'string' &&
          SHA256.test(variant.sha256) &&
          typeof variant.bytes === 'number' &&
          Number.isInteger(variant.bytes) &&
          variant.bytes >= 1 &&
          variant.bytes <= MAX_ASSET_BYTES;
        if (!ok) this.add(reasons.invalidAsset(this.at(pointer(pointer(path, 'variants'), density)), id));
      }
    }
    for (const [id, path] of used) {
      if (listed === null || !ID.test(id) || !isCanonicalObject(listed[id])) this.add(reasons.assetNotListed(this.at(path), id));
    }
  }

  links(value: CanonicalValue | undefined): CanonicalObject | null {
    if (value === undefined) return null;
    if (!isCanonicalObject(value)) {
      this.add(reasons.invalidDocument(this.at('/message/links')));
      return null;
    }
    for (const [id, link] of entriesOf(value)) {
      const path = pointer('/message/links', id);
      const keys = isCanonicalObject(link) ? keysOf(link) : [];
      if (!ID.test(id) || !isCanonicalObject(link) || keys.length !== 2 || !keys.includes('deep_link') || !keys.includes('web_url')) {
        this.add(reasons.invalidLink(this.at(path), id));
        continue;
      }
      const { deep_link: deep, web_url: web } = link;
      if (deep === null && web === null) {
        this.add(reasons.invalidLink(this.at(path), id));
        continue;
      }
      if (web !== null) {
        if (typeof web !== 'string') this.add(reasons.invalidLink(this.at(pointer(path, 'web_url')), id));
        else this.web(web as string, pointer(path, 'web_url'));
      }
      if (deep !== null) {
        const deepPath = pointer(path, 'deep_link');
        const data = isCanonicalObject(deep) ? deep.data : undefined;
        const shape = isCanonicalObject(deep) && keysOf(deep).length === 2 && typeof deep.path === 'string' && isCanonicalObject(data);
        if (!shape) {
          this.add(reasons.invalidLink(this.at(deepPath), id));
          continue;
        }
        // What the link hands the app besides the path counts as that path's parameters
        const extra: Parameter[] = [];
        const texts: Array<[string, string]> = [];
        let fine = true;
        for (const [name, item] of entriesOf(data as CanonicalObject)) {
          const scalar = item === null || typeof item === 'number' || typeof item === 'boolean' || (typeof item === 'string' && codePointLength(item) <= MAX_VALUE_LENGTH);
          if (!/^[A-Za-z0-9._~-]{1,100}$/.test(name) || !scalar) fine = false;
          else {
            extra.push({ name, value: typeof item === 'string' ? '' : String(item) });
            if (typeof item === 'string') texts.push([item, pointer(pointer(deepPath, 'data'), name)]);
          }
        }
        if (!fine) this.add(reasons.invalidLink(this.at(pointer(deepPath, 'data')), id));
        else {
          // What a Clikgate link opens in the app is a path of the app: never another link
          const page = (deep as CanonicalObject).path as string;
          if (!page.startsWith('/')) this.add(reasons.invalidAppAddress(this.at(pointer(deepPath, 'path')), page));
          else this.deepLink(page, pointer(deepPath, 'path'), extra);
          // The texts among them are read by the app like a custom action's values
          for (const [item, itemPath] of texts) this.value(item, itemPath);
        }
      }
    }
    return value;
  }
}

const linkDomain = (host: string, patterns: readonly DomainPattern[]): boolean => patterns.some((pattern) => host === pattern.host || host.endsWith(`.${pattern.host}`));

/**
 * Checks one message document. With `enforce` false (the `automatic` mode) only the structure is checked: the
 * layout version is known, addresses can be read, every image and every Clikgate link the message uses is listed,
 * and nothing is larger than a signer will look at. Returns the reasons found, in document order, at most as many
 * as an answer carries; an empty list means the document may be signed.
 */
export function checkMessage(document: MessageDocument, rules: Rules, index: number, enforce: boolean, context: CheckContext = {}): Reason[] {
  const check = new Check(rules, index, enforce, context);
  const message = document.message;
  if (!SCHEMA_VERSIONS.includes(message.schema_version as number)) {
    return [reasons.unsupportedSchemaVersion({ document: index, path: '/message/schema_version' })];
  }
  try {
    check.filledBy(message);
    const links = check.links(message.links);
    const used: Array<[string, string]> = [];
    for (const [key, value] of entriesOf(message)) {
      const path = pointer('/message', key);
      if (key === 'links' || key === 'assets') continue;
      if (key === 'translations') check.textGroups(value, path, true);
      else if (key === 'placeholder_fallbacks') check.textGroups(value, path, false);
      else if (key === 'image_overrides') collectOverrides(value, path, used);
      else check.walk(value, path, links, key === 'content' ? used : null);
    }
    check.assets(message.assets, used);
  } catch (error) {
    if (!(error instanceof Enough)) throw error;
  }
  return check.found;
}

/** `{language: {block id: asset id}}`: every text at the leaves is an asset in use. */
function collectOverrides(value: CanonicalValue, path: string, used: Array<[string, string]>): void {
  if (typeof value === 'string') used.push([value, path]);
  else if (isCanonicalObject(value)) for (const [key, item] of entriesOf(value)) collectOverrides(item, pointer(path, key), used);
  else if (Array.isArray(value)) value.forEach((item, index) => collectOverrides(item, pointer(path, index), used));
}

export { PLACEHOLDERS };
