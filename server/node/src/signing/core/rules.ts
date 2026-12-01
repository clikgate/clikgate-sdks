// The checks a message goes through before it is signed (SPEC.md, "Checks before signing"). The structural checks
// always run; the organisation's rules run unless the mode is `automatic`.
import {
  CUSTOM_ACTION_KEY,
  digitCount,
  domainAllowed,
  pathParameters,
  readAppLink,
  readAppPath,
  readWebAddress,
  schemeOf,
  type AppPath,
  type Parameter,
  type Read,
} from './address.js';
import { isCanonicalObject, type CanonicalObject, type CanonicalValue } from './canonical.js';
import { PLACEHOLDERS, SCHEMA_VERSIONS, UTM_PARAMETERS } from './data.js';
import { pointer, type MessageDocument } from './document.js';
import { reasons, type Reason } from './reasons.js';
import type { Rules } from './rules-file.js';
import { blockedWords, contactDetails, placeholdersIn, secretRequests } from './text.js';

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
/** A text that starts like an address: `scheme://`, `//host`, or one of the schemes that need no slashes. */
const ADDRESS_LIKE = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/|\/\/|(javascript|data|vbscript|file|blob|about|intent|tel|sms|smsto|mailto|geo|market):)/i;
/** The largest image variant a document may list, in bytes. */
export const MAX_ASSET_BYTES = 10_485_760;
const MAX_VALUE_LENGTH = 500;

const ACTION_FIELDS: Record<string, readonly string[]> = {
  deep_link: ['type', 'path', 'fallback'],
  clikgate_link: ['type', 'link_id'],
  web: ['type', 'url', 'open_in', 'add_utm'],
  message: ['type', 'message_id'],
  referral_invite: ['type', 'program_id'],
  custom: ['type', 'key', 'values'],
  close: ['type'],
};

class Check {
  readonly found: Reason[] = [];

  constructor(
    private readonly rules: Rules,
    private readonly document: number,
    /** False in `automatic` mode: only the structure is checked. */
    private readonly enforce: boolean,
  ) {}

  private at(path: string, language?: string): { document: number; path: string; language?: string } {
    return language === undefined ? { document: this.document, path } : { document: this.document, path, language };
  }

  // TEXT

  text(value: string, path: string, language: string | undefined, placeholders: boolean): void {
    if (!this.enforce) return;
    const where = this.at(path, language);
    if (placeholders) {
      for (const name of placeholdersIn(value)) {
        if (!this.rules.text.placeholders.includes(name)) this.found.push(reasons.placeholderNotAllowed(where, name));
      }
    }
    for (const words of secretRequests(value, this.rules.text.requests, this.rules.text.words)) this.found.push(reasons.secretRequest(where, words));
    for (const word of blockedWords(value, this.rules.text.words)) this.found.push(reasons.blockedWord(where, word));
    for (const item of contactDetails(value, this.rules.text.contacts)) this.found.push(reasons.contactDetails(where, item.kind, item.value));
  }

  private languageAllowed(code: string): boolean {
    const allowed = this.rules.languages;
    if (allowed === null) return true;
    const lower = code.toLowerCase();
    return allowed.some((item) => lower === item || lower.startsWith(`${item}-`));
  }

  /** `{language: {id: text}}` (translations) or `{name: {language: text}}` (placeholder fallbacks). */
  texts(value: CanonicalValue | undefined, path: string, languageFirst: boolean): void {
    if (value === undefined) return;
    if (!isCanonicalObject(value)) {
      this.found.push(reasons.invalidDocument(this.at(path)));
      return;
    }
    for (const [outer, group] of Object.entries(value)) {
      const groupPath = pointer(path, outer);
      if (!isCanonicalObject(group) || (languageFirst && !LANGUAGE.test(outer))) {
        this.found.push(reasons.invalidDocument(this.at(groupPath)));
        continue;
      }
      if (languageFirst && this.enforce && !this.languageAllowed(outer)) this.found.push(reasons.languageNotAllowed(this.at(groupPath, outer), outer));
      for (const [inner, text] of Object.entries(group)) {
        const textPath = pointer(groupPath, inner);
        const language = languageFirst ? outer : inner;
        if (typeof text !== 'string' || !LANGUAGE.test(language)) {
          this.found.push(reasons.invalidDocument(this.at(textPath)));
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
        if (!this.rules.text.placeholders.includes(name)) this.found.push(reasons.placeholderNotAllowed(this.at(path), name));
      }
    }
  }

  web(address: string, path: string): void {
    const read = readWebAddress(address);
    if (!read.ok) {
      this.found.push(reasons.invalidWebAddress(this.at(path), address, read.problem));
      return;
    }
    if (!this.enforce) return;
    if (!domainAllowed(read.value.host, this.rules.web.domains)) {
      this.found.push(reasons.domainNotAllowed(this.at(path), read.value.host));
      return;
    }
    for (const parameter of read.value.parameters) {
      if (!UTM_PARAMETERS.includes(parameter.name) && !this.rules.web.parameters.includes(parameter.name)) {
        this.found.push(reasons.webParameterNotAllowed(this.at(path), read.value.host, parameter.name));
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
        this.found.push(reasons.pathNotAllowed(this.at(path), written));
        return;
      }
      // Not listed: allowed as a plain page, with nothing that could pre-fill a recipient or an account
      if (value.segments.some((segment) => digitCount(segment) >= 7)) this.found.push(reasons.pathNumberNotAllowed(this.at(path), written));
      for (const parameter of value.parameters) this.found.push(reasons.pathParameterNotAllowed(this.at(path), written, parameter.name));
      return;
    }
    if (!names.includes('*')) {
      for (const parameter of value.parameters) {
        if (!names.includes(parameter.name)) this.found.push(reasons.pathParameterNotAllowed(this.at(path), written, parameter.name));
      }
    }
    this.placeholders(value.parameters, path);
  }

  /** A deep link: an app path, an app link on the app's own scheme, or an https link on an allowed domain. */
  deepLink(address: string, path: string, extra: readonly Parameter[] = []): void {
    let read: Read<AppPath>;
    if (address.startsWith('/')) {
      read = readAppPath(address);
    } else if (address.startsWith('https://')) {
      const web = readWebAddress(address);
      if (!web.ok) {
        this.found.push(reasons.invalidWebAddress(this.at(path), address, web.problem));
        return;
      }
      if (this.enforce && !domainAllowed(web.value.host, this.rules.web.domains)) {
        this.found.push(reasons.domainNotAllowed(this.at(path), web.value.host));
        return;
      }
      // The phone hands the link to the app, so its path and parameters follow the app path rules too
      const query = web.value.parameters.map((item) => `${item.name}=${item.value}`).join('&');
      read = web.value.fragment === null ? readAppPath(`${web.value.path === '' ? '/' : web.value.path}${query === '' ? '' : `?${query}`}`) : { ok: false, problem: 'fragment' };
    } else {
      const scheme = schemeOf(address);
      if (scheme === null) {
        this.found.push(reasons.invalidAppAddress(this.at(path), address));
        return;
      }
      if (this.enforce && !this.rules.app.schemes.includes(scheme)) {
        this.found.push(reasons.schemeNotAllowed(this.at(path), scheme));
        return;
      }
      read = readAppLink(address);
    }
    if (!read.ok) {
      this.found.push(reasons.invalidAppAddress(this.at(path), address));
      return;
    }
    const all = [...read.value.parameters];
    for (const parameter of extra) {
      if (all.some((item) => item.name === parameter.name)) {
        this.found.push(reasons.invalidAppAddress(this.at(path), address));
        return;
      }
      all.push(parameter);
    }
    this.appPath({ segments: read.value.segments, parameters: all }, path);
  }

  // ACTIONS

  action(value: CanonicalValue, path: string, links: CanonicalObject | null): void {
    if (!isCanonicalObject(value)) {
      this.found.push(reasons.invalidAction(this.at(path)));
      return;
    }
    const type = value.type;
    if (typeof type !== 'string') {
      this.found.push(reasons.invalidAction(this.at(path)));
      return;
    }
    const fields = ACTION_FIELDS[type];
    if (fields === undefined) {
      this.found.push(reasons.unknownAction(this.at(pointer(path, 'type')), type));
      return;
    }
    if (Object.keys(value).some((key) => !fields.includes(key))) {
      this.found.push(reasons.invalidAction(this.at(path)));
      return;
    }
    if (type === 'deep_link') {
      if (typeof value.path !== 'string') this.found.push(reasons.invalidAction(this.at(pointer(path, 'path'))));
      else this.deepLink(value.path, pointer(path, 'path'));
      const fallback = value.fallback;
      if (fallback !== undefined && fallback !== null) {
        const fallbackPath = pointer(path, 'fallback');
        const keys = isCanonicalObject(fallback) ? Object.keys(fallback) : [];
        if (!isCanonicalObject(fallback) || keys.length !== 1) this.found.push(reasons.invalidAction(this.at(fallbackPath)));
        else if (typeof fallback.path === 'string') this.deepLink(fallback.path, pointer(fallbackPath, 'path'));
        else if (typeof fallback.url === 'string') this.web(fallback.url, pointer(fallbackPath, 'url'));
        else this.found.push(reasons.invalidAction(this.at(fallbackPath)));
      }
    } else if (type === 'web') {
      if (typeof value.url !== 'string') this.found.push(reasons.invalidAction(this.at(pointer(path, 'url'))));
      else this.web(value.url, pointer(path, 'url'));
      if (value.open_in !== undefined && value.open_in !== 'in_app' && value.open_in !== 'browser') this.found.push(reasons.invalidAction(this.at(pointer(path, 'open_in'))));
      if (value.add_utm !== undefined && typeof value.add_utm !== 'boolean') this.found.push(reasons.invalidAction(this.at(pointer(path, 'add_utm'))));
    } else if (type === 'clikgate_link') {
      const id = value.link_id;
      if (typeof id !== 'string' || !ID.test(id)) this.found.push(reasons.invalidAction(this.at(pointer(path, 'link_id'))));
      else if (links === null || !isCanonicalObject(links[id])) this.found.push(reasons.linkNotListed(this.at(pointer(path, 'link_id')), id));
    } else if (type === 'message') {
      if (typeof value.message_id !== 'string' || !ID.test(value.message_id)) this.found.push(reasons.invalidAction(this.at(pointer(path, 'message_id'))));
    } else if (type === 'referral_invite') {
      const program = value.program_id;
      if (program !== undefined && program !== null && (typeof program !== 'string' || !ID.test(program))) this.found.push(reasons.invalidAction(this.at(pointer(path, 'program_id'))));
    } else if (type === 'custom') {
      this.custom(value, path);
    }
  }

  private custom(value: CanonicalObject, path: string): void {
    const key = value.key;
    if (typeof key !== 'string' || !CUSTOM_ACTION_KEY.test(key)) {
      this.found.push(reasons.invalidAction(this.at(pointer(path, 'key'))));
      return;
    }
    const values = value.values ?? null;
    if (values !== null && !isCanonicalObject(values)) {
      this.found.push(reasons.invalidAction(this.at(pointer(path, 'values'))));
      return;
    }
    const pattern = this.rules.customActions.find((item) => item.key === key);
    if (this.enforce && pattern === undefined) {
      this.found.push(reasons.customActionNotAllowed(this.at(pointer(path, 'key')), key));
      return;
    }
    for (const [name, item] of Object.entries(values ?? {})) {
      const valuePath = pointer(pointer(path, 'values'), name);
      const scalar = typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean';
      if (!CUSTOM_ACTION_KEY.test(name) || !scalar || (typeof item === 'string' && item.length > MAX_VALUE_LENGTH)) {
        this.found.push(reasons.invalidAction(this.at(valuePath)));
        continue;
      }
      if (this.enforce && pattern !== undefined && !pattern.values.includes('*') && !pattern.values.includes(name)) {
        this.found.push(reasons.customValueNotAllowed(this.at(valuePath), key, name));
        continue;
      }
      if (typeof item === 'string') this.text(item, valuePath, undefined, true);
    }
  }

  // THE REST OF THE MESSAGE

  /** Walks a part of the message: actions go to the action rules, any other text must not be an address. */
  walk(value: CanonicalValue, path: string, links: CanonicalObject | null, assets: Set<string> | null): void {
    if (typeof value === 'string') {
      if (ADDRESS_LIKE.test(value)) this.found.push(reasons.addressOutsideAction(this.at(path), value));
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => this.walk(item, pointer(path, index), links, assets));
      return;
    }
    if (!isCanonicalObject(value)) return;
    for (const [key, item] of Object.entries(value)) {
      const itemPath = pointer(path, key);
      if (key === 'action' || key === 'tap_action') {
        if (item !== null) this.action(item, itemPath, links);
        continue;
      }
      if (assets !== null && (key === 'asset_id' || key === 'image') && typeof item === 'string') assets.add(`${item}\n${itemPath}`);
      this.walk(item, itemPath, links, assets);
    }
  }

  assets(value: CanonicalValue | undefined, used: Set<string>): void {
    const listed = isCanonicalObject(value) ? value : null;
    if (value !== undefined && listed === null) this.found.push(reasons.invalidDocument(this.at('/message/assets')));
    for (const [id, asset] of Object.entries(listed ?? {})) {
      const path = pointer('/message/assets', id);
      const variants = isCanonicalObject(asset) ? asset.variants : undefined;
      if (!ID.test(id) || !isCanonicalObject(variants) || Object.keys(variants).length === 0) {
        this.found.push(reasons.invalidAsset(this.at(path), id));
        continue;
      }
      for (const [density, variant] of Object.entries(variants)) {
        const ok =
          isCanonicalObject(variant) &&
          typeof variant.sha256 === 'string' &&
          SHA256.test(variant.sha256) &&
          typeof variant.bytes === 'number' &&
          Number.isInteger(variant.bytes) &&
          variant.bytes >= 1 &&
          variant.bytes <= MAX_ASSET_BYTES;
        if (!ok) this.found.push(reasons.invalidAsset(this.at(pointer(pointer(path, 'variants'), density)), id));
      }
    }
    for (const entry of used) {
      const [id, path] = entry.split('\n') as [string, string];
      if (listed === null || !isCanonicalObject(listed[id])) this.found.push(reasons.assetNotListed(this.at(path), id));
    }
  }

  links(value: CanonicalValue | undefined): CanonicalObject | null {
    if (value === undefined) return null;
    if (!isCanonicalObject(value)) {
      this.found.push(reasons.invalidDocument(this.at('/message/links')));
      return null;
    }
    for (const [id, link] of Object.entries(value)) {
      const path = pointer('/message/links', id);
      const keys = isCanonicalObject(link) ? Object.keys(link) : [];
      if (!ID.test(id) || !isCanonicalObject(link) || keys.length !== 2 || !('deep_link' in link) || !('web_url' in link)) {
        this.found.push(reasons.invalidLink(this.at(path), id));
        continue;
      }
      const { deep_link: deep, web_url: web } = link;
      if (deep === null && web === null) {
        this.found.push(reasons.invalidLink(this.at(path), id));
        continue;
      }
      if (web !== null) {
        if (typeof web !== 'string') this.found.push(reasons.invalidLink(this.at(pointer(path, 'web_url')), id));
        else this.web(web, pointer(path, 'web_url'));
      }
      if (deep !== null) {
        const deepPath = pointer(path, 'deep_link');
        const data = isCanonicalObject(deep) ? deep.data : undefined;
        const shape = isCanonicalObject(deep) && Object.keys(deep).length === 2 && typeof deep.path === 'string' && isCanonicalObject(data);
        if (!shape) {
          this.found.push(reasons.invalidLink(this.at(deepPath), id));
          continue;
        }
        // What the link hands the app besides the path counts as that path's parameters
        const extra: Parameter[] = [];
        let fine = true;
        for (const [name, item] of Object.entries(data as CanonicalObject)) {
          const scalar = item === null || typeof item === 'number' || typeof item === 'boolean' || (typeof item === 'string' && item.length <= MAX_VALUE_LENGTH);
          if (!/^[A-Za-z0-9._~-]{1,100}$/.test(name) || !scalar) fine = false;
          else extra.push({ name, value: typeof item === 'string' ? '' : String(item) });
        }
        if (!fine) this.found.push(reasons.invalidLink(this.at(pointer(deepPath, 'data')), id));
        else this.deepLink((deep as CanonicalObject).path as string, pointer(deepPath, 'path'), extra);
      }
    }
    return value;
  }
}

/**
 * Checks one message document. With `enforce` false (the `automatic` mode) only the structure is checked: the
 * layout version is known, addresses can be read, every image and every Clikgate link the message uses is listed.
 * Returns every reason found, in document order; an empty list means the document may be signed.
 */
export function checkMessage(document: MessageDocument, rules: Rules, index: number, enforce: boolean): Reason[] {
  const check = new Check(rules, index, enforce);
  const message = document.message;
  if (!SCHEMA_VERSIONS.includes(message.schema_version as number)) {
    return [reasons.unsupportedSchemaVersion({ document: index, path: '/message/schema_version' })];
  }
  const links = check.links(message.links);
  const used = new Set<string>();
  for (const [key, value] of Object.entries(message)) {
    const path = pointer('/message', key);
    if (key === 'links' || key === 'assets') continue;
    if (key === 'translations') check.texts(value, path, true);
    else if (key === 'placeholder_fallbacks') check.texts(value, path, false);
    else check.walk(value, path, links, key === 'content' || key === 'image_overrides' ? used : null);
  }
  if (isCanonicalObject(message.image_overrides)) collectOverrides(message.image_overrides, '/message/image_overrides', used);
  check.assets(message.assets, used);
  return check.found;
}

/** `{language: {block id: asset id}}`: every text at the leaves is an asset in use. */
function collectOverrides(value: CanonicalValue, path: string, used: Set<string>): void {
  if (typeof value === 'string') used.add(`${value}\n${path}`);
  else if (isCanonicalObject(value)) for (const [key, item] of Object.entries(value)) collectOverrides(item, pointer(path, key), used);
}

export { PLACEHOLDERS };
