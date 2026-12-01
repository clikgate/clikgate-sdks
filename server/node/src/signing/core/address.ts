// Addresses (SPEC.md, "Addresses"): one strict reader for web addresses, app paths and app links, and the patterns
// the rules file lists. Only a narrow, unambiguous form is accepted, so the signer and every phone agree on what
// the host, the path and the parameters of an address are. Anything else is refused, never repaired.
import { utf8Decode } from './bytes.js';
import { CLIKGATE_LINK_DOMAINS, SHARED_SECOND_LEVELS, SHARED_SUFFIXES } from './data.js';

export interface Parameter {
  name: string;
  value: string;
}

export interface WebAddress {
  host: string;
  /** With its leading `/`, or `''` when there is none. */
  path: string;
  parameters: Parameter[];
  fragment: string | null;
}

export interface AppPath {
  segments: string[];
  parameters: Parameter[];
}

/** Why an address can't be read: a short word for the refusal message. */
export type AddressProblem = 'too_long' | 'characters' | 'not_https' | 'user' | 'port' | 'host' | 'path' | 'parameters' | 'fragment' | 'scheme';

export type Read<T> = { ok: true; value: T } | { ok: false; problem: AddressProblem };

export const MAX_ADDRESS_LENGTH = 2000;

const fail = (problem: AddressProblem): { ok: false; problem: AddressProblem } => ({ ok: false, problem });

const UNRESERVED = /^[A-Za-z0-9._~-]+$/;
const PLACEHOLDER = /^\{[a-z_]{1,40}\}/;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const LAST_LABEL = /^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** A host name: lowercase ASCII labels joined by dots, at least two, the last one not a number. No IP addresses. */
export function isHost(host: string): boolean {
  if (host.length < 1 || host.length > 253) return false;
  const labels = host.split('.');
  if (labels.length < 2) return false;
  return labels.every((label, index) => (index === labels.length - 1 ? LAST_LABEL : LABEL).test(label));
}

/**
 * Checks a piece of an address one character at a time: the characters in `plain`, well-formed percent-escapes
 * and, when `placeholders` is set, `{name}` tokens. Escapes must decode to valid UTF-8 without control characters
 * and without any of the characters in `notEscaped`.
 */
function component(text: string, plain: RegExp, placeholders: boolean, notEscaped: string): boolean {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; ) {
    const char = text[i] as string;
    if (char === '%') {
      const hex = text.slice(i + 1, i + 3);
      if (!/^[0-9A-Fa-f]{2}$/.test(hex)) return false;
      const byte = parseInt(hex, 16);
      if (byte < 0x20 || byte === 0x7f || (byte < 0x80 && notEscaped.includes(String.fromCharCode(byte)))) return false;
      bytes.push(byte);
      i += 3;
    } else if (char === '{' && placeholders) {
      const match = PLACEHOLDER.exec(text.slice(i));
      if (match === null) return false;
      bytes.push(0x78);
      i += match[0].length;
    } else if (plain.test(char)) {
      bytes.push(char.charCodeAt(0));
      i += 1;
    } else {
      return false;
    }
  }
  return utf8Decode(Uint8Array.from(bytes)) !== null;
}

const NAME = /^[A-Za-z0-9._~-]{1,100}$/;

/**
 * `name=value&name=value`: each name once, names from the unreserved characters. `notEscaped` are the characters
 * an escape in a value may not stand for.
 */
function parameters(query: string, plainValue: RegExp, notEscaped: string): Parameter[] | null {
  if (query === '') return null;
  const out: Parameter[] = [];
  for (const pair of query.split('&')) {
    const equals = pair.indexOf('=');
    const name = equals < 0 ? pair : pair.slice(0, equals);
    const value = equals < 0 ? '' : pair.slice(equals + 1);
    if (!NAME.test(name) || out.some((item) => item.name === name)) return null;
    if (!component(value, plainValue, true, notEscaped)) return null;
    out.push({ name, value });
  }
  return out;
}

const WEB_PATH_CHAR = /^[A-Za-z0-9._~!$&'()*+,;=:@/-]$/;
const WEB_VALUE_CHAR = /^[A-Za-z0-9._~!$'()*+,;:@/?-]$/;
const APP_VALUE_CHAR = /^[A-Za-z0-9._~+-]$/;

/**
 * Reads a web address. Accepted: `https://` + a host name + optional `/path`, `?name=value&…` and `#fragment`.
 * Refused: any other scheme, a user name or password, a port, an IP address or single-word host, capital letters
 * or non-ASCII characters in the host, spaces, backslashes, control characters, `.` or `..` or an empty segment
 * in the path, a repeated parameter, and anything over 2,000 characters.
 */
export function readWebAddress(text: string): Read<WebAddress> {
  // Printable ASCII only; in particular no space, control character or backslash anywhere. Checked before the
  // length, so that the length is counted of ASCII characters and is the same number in every runtime
  if (!/^[\x21-\x7e]*$/.test(text) || text.includes('\\')) return fail('characters');
  if (text.length > MAX_ADDRESS_LENGTH) return fail('too_long');
  if (!text.startsWith('https://')) return fail('not_https');
  const rest = text.slice(8);
  const hostEnd = rest.search(/[/?#]/);
  const authority = hostEnd < 0 ? rest : rest.slice(0, hostEnd);
  if (authority.includes('@')) return fail('user');
  if (authority.includes(':')) return fail('port');
  if (!isHost(authority)) return fail('host');
  let tail = hostEnd < 0 ? '' : rest.slice(hostEnd);
  let fragment: string | null = null;
  const hash = tail.indexOf('#');
  if (hash >= 0) {
    fragment = tail.slice(hash + 1);
    tail = tail.slice(0, hash);
    if (fragment !== '' && !UNRESERVED.test(fragment)) return fail('fragment');
  }
  let list: Parameter[] = [];
  const question = tail.indexOf('?');
  if (question >= 0) {
    const parsed = parameters(tail.slice(question + 1), WEB_VALUE_CHAR, '');
    if (parsed === null) return fail('parameters');
    list = parsed;
    tail = tail.slice(0, question);
  }
  if (tail !== '') {
    if (!component(tail, WEB_PATH_CHAR, false, '/\\.')) return fail('path');
    const segments = tail.split('/');
    // No empty segment but a last one: "//host" at the start of a path is how an open redirect is written
    if (segments.some((segment, index) => segment === '.' || segment === '..' || (segment === '' && index !== 0 && index !== segments.length - 1))) return fail('path');
  }
  return { ok: true, value: { host: authority, path: tail, parameters: list, fragment } };
}

function readPathAndQuery(text: string): Read<AppPath> {
  const question = text.indexOf('?');
  const path = question < 0 ? text : text.slice(0, question);
  let list: Parameter[] = [];
  if (question >= 0) {
    // An app that decodes a value before it splits the query must not find a second parameter in it
    const parsed = parameters(text.slice(question + 1), APP_VALUE_CHAR, '&=#?/%');
    if (parsed === null) return fail('parameters');
    list = parsed;
  }
  if (!path.startsWith('/')) return fail('path');
  const segments = path === '/' ? [] : path.slice(1).split('/');
  if (segments.some((segment) => !UNRESERVED.test(segment) || segment === '.' || segment === '..')) return fail('path');
  return { ok: true, value: { segments, parameters: list } };
}

/**
 * Reads an app path: `/segment/segment?name=value&…`. Segments and names use letters, digits, `.`, `_`, `~`, `-`;
 * values may also hold `+`, percent-escapes and `{placeholders}`. No empty segment, no `.` or `..`, no fragment,
 * no repeated parameter, and no escape in a value that stands for `&`, `=`, `#`, `?`, `/` or `%`.
 */
export function readAppPath(text: string): Read<AppPath> {
  if (!/^[\x21-\x7e]*$/.test(text) || text.includes('\\') || text.includes('#')) return fail('characters');
  if (text.length > MAX_ADDRESS_LENGTH) return fail('too_long');
  return readPathAndQuery(text);
}

const SCHEME = /^([a-z][a-z0-9+.-]{0,31}):\/\//;

/** The scheme of `scheme://…`, or null when the text doesn't start with one. */
export function schemeOf(text: string): string | null {
  const match = SCHEME.exec(text);
  return match === null ? null : (match[1] as string);
}

/** Reads an app link `scheme://a/b?x=1` as the app path `/a/b?x=1`. The caller checks the scheme. */
export function readAppLink(text: string): Read<AppPath> {
  if (!/^[\x21-\x7e]*$/.test(text) || text.includes('\\') || text.includes('#')) return fail('characters');
  if (text.length > MAX_ADDRESS_LENGTH) return fail('too_long');
  const scheme = schemeOf(text);
  if (scheme === null) return fail('scheme');
  const rest = text.slice(scheme.length + 3);
  if (rest === '' || rest.startsWith('/') || rest.startsWith('?')) return fail('path');
  return readPathAndQuery(`/${rest}`);
}

/**
 * Reads an app link in its web form, `https://host/a/b?x=1`: a page of the app, named by the path and parameters
 * of the address. What the app is handed is `path`: the address after its host, `/` when nothing stands there,
 * and `/` before the parameters when only parameters do. That path must read as an app path, so an address with
 * a fragment, or with a path only a web page could have, is not an app link. The host plays no part in what is
 * opened: nothing is ever asked of it.
 */
export function readHttpsAppLink(text: string): Read<{ host: string; path: string; app: AppPath }> {
  const web = readWebAddress(text);
  if (!web.ok) return web;
  if (web.value.fragment !== null) return fail('fragment');
  const rest = text.slice('https://'.length + web.value.host.length);
  const path = rest === '' ? '/' : rest.startsWith('?') ? `/${rest}` : rest;
  const app = readAppPath(path);
  if (!app.ok) return app;
  return { ok: true, value: { host: web.value.host, path, app: app.value } };
}

/** `payease.com` (that host only) or `*.payease.com` (every host under it, not the name itself). */
export interface DomainPattern {
  host: string;
  subdomains: boolean;
}

export function readDomainPattern(text: string): DomainPattern | null {
  const subdomains = text.startsWith('*.');
  const host = subdomains ? text.slice(2) : text;
  return isHost(host) ? { host, subdomains } : null;
}

export function domainAllowed(host: string, patterns: readonly DomainPattern[]): boolean {
  return patterns.some((pattern) => (pattern.subdomains ? host.endsWith(`.${pattern.host}`) : host === pattern.host));
}

/** True when `host` is `domain` or a host under it. */
export const underDomain = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

/**
 * True for a name under which anybody can get a host of their own: a hosting service's domain (`vercel.app`), or
 * a second level that a country hands out (`co.uk`, `com.ng`). A wildcard over one would allow every site there.
 */
export function isSharedSuffix(host: string): boolean {
  if (SHARED_SUFFIXES.includes(host)) return true;
  const labels = host.split('.');
  return labels.length === 2 && (labels[1] as string).length === 2 && SHARED_SECOND_LEVELS.includes(labels[0] as string);
}

/** True for a host on one of the domains Clikgate itself serves links on. */
export const isClikgateLinkHost = (host: string): boolean => CLIKGATE_LINK_DOMAINS.some((domain) => underDomain(host, domain));

/**
 * Reads the address of a service the settings name (an approval webhook, the review page): `https://`, a host,
 * an optional port from 1 to 65535, then a path and parameters as in a web address. No user name, no fragment.
 */
export function readServiceAddress(text: string): Read<WebAddress & { port: number | null }> {
  const match = /^(https:\/\/[^/?#:]*)(?::([0-9]{1,5}))?([/?#].*)?$/.exec(text);
  if (match === null) {
    const whole = readWebAddress(text);
    return whole.ok ? fail('host') : whole;
  }
  const port = match[2] === undefined ? null : Number(match[2]);
  if (port !== null && (port < 1 || port > 65535 || (match[2] as string).startsWith('0'))) return fail('port');
  const read = readWebAddress(`${match[1] as string}${match[3] ?? ''}`);
  if (!read.ok) return read;
  if (read.value.fragment !== null) return fail('fragment');
  return { ok: true, value: { ...read.value, port } };
}

/**
 * A listed app path: `/wallet/fund?amount=&source=`. A segment `*` stands for exactly one segment, a last segment
 * `**` for one or more. After `?` come the parameter names the path may carry (`?*` for any).
 */
export interface PathPattern {
  segments: string[];
  parameters: string[];
}

function readNames(text: string): string[] | null {
  if (text === '*') return ['*'];
  const names: string[] = [];
  for (const part of text.split('&')) {
    const name = part.endsWith('=') ? part.slice(0, -1) : part;
    if (!NAME.test(name) || names.includes(name)) return null;
    names.push(name);
  }
  return names;
}

export function readPathPattern(text: string): PathPattern | null {
  const question = text.indexOf('?');
  const path = question < 0 ? text : text.slice(0, question);
  const names = question < 0 ? [] : readNames(text.slice(question + 1));
  if (names === null || !path.startsWith('/')) return null;
  const segments = path === '/' ? [] : path.slice(1).split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i] as string;
    if (segment === '**') {
      if (i !== segments.length - 1) return null;
    } else if (segment !== '*' && (!UNRESERVED.test(segment) || segment === '.' || segment === '..')) {
      return null;
    }
  }
  return { segments, parameters: names };
}

function pathMatches(segments: readonly string[], pattern: PathPattern): boolean {
  const last = pattern.segments[pattern.segments.length - 1];
  if (last === '**') {
    if (segments.length < pattern.segments.length) return false;
  } else if (segments.length !== pattern.segments.length) {
    return false;
  }
  for (let i = 0; i < pattern.segments.length; i += 1) {
    const expected = pattern.segments[i] as string;
    if (expected === '**') return true;
    if (expected !== '*' && expected !== segments[i]) return false;
  }
  return true;
}

/**
 * The parameter names a path may carry, from every listed pattern it matches; null when it matches none.
 * `['*']` means any name.
 */
export function pathParameters(segments: readonly string[], patterns: readonly PathPattern[]): string[] | null {
  let names: string[] | null = null;
  for (const pattern of patterns) {
    if (!pathMatches(segments, pattern)) continue;
    names = names ?? [];
    for (const name of pattern.parameters) {
      if (!names.includes(name)) names.push(name);
    }
  }
  return names;
}

/** A listed custom action: `open_kyc`, or `open_offer?offer_id=` with the value names it may carry. */
export interface ActionPattern {
  key: string;
  values: string[];
}

export const CUSTOM_ACTION_KEY = /^[a-z][a-z0-9_]{0,59}$/;

export function readActionPattern(text: string): ActionPattern | null {
  const question = text.indexOf('?');
  const key = question < 0 ? text : text.slice(0, question);
  const values = question < 0 ? [] : readNames(text.slice(question + 1));
  if (values === null || !CUSTOM_ACTION_KEY.test(key)) return null;
  return { key, values };
}

/** The number of digits in a text. Seven or more in a path look like a phone or account number. */
export function digitCount(text: string): number {
  return text.replace(/[^0-9]/g, '').length;
}
