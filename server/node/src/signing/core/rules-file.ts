// The settings file, `clikgate-signing.yaml` (SPEC.md, "The settings file"): a small, strict subset of YAML read by
// this parser and no other, then checked against the one schema. A policy file has to mean the same thing to every
// SDK and to the standalone service, and YAML libraries disagree with each other (`no`, `on`, `010`, anchors, tags),
// so nothing here is left to a library and nothing is guessed: an unknown setting or a construct outside the subset
// stops the load, with the line.
import { asciiLower, codePointLength, firstCodePoints, hexEncode, isWellFormed, sha256, trimSpaces, utf8, utf8Decode } from './bytes.js';
import {
  CUSTOM_ACTION_KEY,
  isClikgateLinkHost,
  isHost,
  isSharedSuffix,
  readActionPattern,
  readDomainPattern,
  readPathPattern,
  readServiceAddress,
  type ActionPattern,
  type DomainPattern,
  type PathPattern,
} from './address.js';
import { CanonicalError, canonicalize } from './canonical.js';
import { MAX_OVERLAYS_PER_SESSION, MAX_PER_DAY, MAX_PER_WEEK } from './document.js';
import { OTHER_SPACES, PLACEHOLDERS, REQUEST_LANGUAGES, UNSAFE_SCHEMES, inRanges } from './data.js';
import { KeyError, parsePublicKey, type PublicKey } from './keys.js';
import { contactAllowances, secretRequestRules, wordList, type ContactAllowances, type SecretRequestRules, type WordList } from './text.js';

/**
 * Takes anything that could be a key out of a message: a secret key or a request key, whole or in part; the body
 * of a key that was parted from its prefix (a run of 40 or more of the characters a key is written in, `a` to
 * `z` and `2` to `7`); and any unbroken run of more than 60 characters. Every configuration error goes through
 * this, so a key put into the wrong setting or variable is never repeated in an error, a log line or a crash report.
 */
export function redact(message: string): string {
  return (
    redactKeys(message)
      .replace(/[a-z2-7]{40,}/g, (run) => `${run.slice(0, 4)}…`)
      // A run ends at a space, a tab, a line break or a quote mark, and its length is counted in code points
      .replace(/[^ \t\r\n"'`]{61,}/gu, (run) => `${firstCodePoints(run, 12)}…`)
  );
}

/**
 * The first half of {@link redact}: a secret key or a request key, whole or in part, becomes its prefix and `…`.
 * For a text that is known not to be a key, such as the path of a settings file that was read: a path is not a
 * secret, and is shown whole however long it is.
 */
export function redactKeys(text: string): string {
  return text.replace(/cg(sk|rk)_[A-Za-z0-9_]*/g, 'cg$1_…');
}

/** A problem in the settings: what is wrong and on which line (0 when the settings came from code). */
export class RulesError extends Error {
  readonly line: number;

  constructor(message: string, line = 0) {
    super(redact(line > 0 ? `signing settings, line ${line}: ${message}` : `signing settings: ${message}`));
    this.name = 'RulesError';
    this.line = line;
  }
}

// THE YAML SUBSET

type Node = { kind: 'scalar'; value: string; line: number } | { kind: 'list'; items: Node[]; line: number } | { kind: 'map'; entries: Map<string, Node>; line: number };

interface Line {
  indent: number;
  text: string;
  number: number;
}

/** Cuts a comment off a line: `#` at the start, or after a space, outside quotes. */
function withoutComment(text: string, number: number): string {
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] as string;
    if (quote === '"') {
      if (char === '\\') i += 1;
      else if (char === '"') quote = '';
    } else if (quote === "'") {
      if (char === "'") {
        if (text[i + 1] === "'") i += 1;
        else quote = '';
      }
    } else if (char === '"' || char === "'") {
      // A quote opens a quoted value only where a value can start
      const before = text.slice(0, i).replace(/[ \t]+$/, '');
      if (before === '' || /[:,[-]$/.test(before)) quote = char;
    } else if (char === '#' && (i === 0 || text[i - 1] === ' ')) {
      return text.slice(0, i);
    }
  }
  if (quote !== '') throw new RulesError('a quoted value has no closing quote', number);
  return text;
}

function lines(source: string): Line[] {
  const out: Line[] = [];
  // A byte order mark at the very start is passed over
  const raw = (source.charCodeAt(0) === 0xfeff ? source.slice(1) : source).split('\n');
  for (let i = 0; i < raw.length; i += 1) {
    const number = i + 1;
    const whole = (raw[i] as string).replace(/\r$/, '');
    let indent = 0;
    while (whole[indent] === ' ') indent += 1;
    const text = withoutComment(whole.slice(indent), number).replace(/[ \t]+$/, '');
    if (text === '') continue;
    // Only U+0020 indents. A tab, or any other kind of space, at the start of a line stops the load
    const first = text.codePointAt(0) as number;
    if (first === 0x09 || inRanges(first, OTHER_SPACES)) throw new RulesError('indent with spaces, not tabs or other kinds of space', number);
    if (text === '---') {
      if (out.length > 0) throw new RulesError('only one document per file', number);
      continue;
    }
    if (text === '...') throw new RulesError('only one document per file', number);
    out.push({ indent, text, number });
  }
  return out;
}

function quoted(text: string, number: number): string {
  if (text.startsWith("'")) {
    const end = text.length - 1;
    const body = text.slice(1, end);
    // Inside single quotes a quote is written twice; a single one would end the value early
    if (text[end] !== "'" || end === 0 || body.replace(/''/g, '').includes("'")) throw new RulesError('a quoted value must end with its quote and nothing after it', number);
    return body.replace(/''/g, "'");
  }
  let out = '';
  let i = 1;
  for (; i < text.length; i += 1) {
    const char = text[i] as string;
    if (char === '"') break;
    if (char !== '\\') {
      out += char;
      continue;
    }
    const next = text[i + 1];
    if (next === '"' || next === '\\' || next === '/') out += next;
    else if (next === 'n') out += '\n';
    else if (next === 't') out += '\t';
    else if (next === 'u' && /^[0-9A-Fa-f]{4}$/.test(text.slice(i + 2, i + 6))) {
      out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
      i += 4;
    } else throw new RulesError('in double quotes use only \\" \\\\ \\/ \\n \\t and \\uXXXX', number);
    i += 1;
  }
  if (i !== text.length - 1) throw new RulesError('a quoted value must end with its quote and nothing after it', number);
  if (!isWellFormed(out)) throw new RulesError('a \\uXXXX escape for half of a pair needs its other half', number);
  return out;
}

function scalar(text: string, number: number, inFlow: boolean): Node {
  const first = text[0] as string;
  if (first === '"' || first === "'") return { kind: 'scalar', value: quoted(text, number), line: number };
  if (first === '&' || first === '*' || first === '!') {
    throw new RulesError(`anchors, aliases and tags aren't supported; put quotes around a value that starts with ${first}`, number);
  }
  if (first === '|' || first === '>') throw new RulesError("text over several lines isn't supported; write the value on one line", number);
  if (first === '{') throw new RulesError("mappings in braces aren't supported; use indented lines (or quotes, for a value that starts with {)", number);
  if ('[]},#%@`'.includes(first) || /^[-?:]( |$)/.test(text)) throw new RulesError(`put quotes around a value that starts with ${first}`, number);
  if (/: |:$/.test(text)) throw new RulesError('put quotes around a value that has a colon followed by a space', number);
  if (inFlow && /[[\]{},]/.test(text)) throw new RulesError('put quotes around a list value that has a comma or a bracket in it', number);
  return { kind: 'scalar', value: text, line: number };
}

function flowList(text: string, number: number): Node {
  if (!text.endsWith(']')) throw new RulesError('a list in brackets must close on the same line', number);
  const inner = trimSpaces(text.slice(1, -1));
  const items: Node[] = [];
  if (inner === '') return { kind: 'list', items, line: number };
  let at = 0;
  while (at <= inner.length) {
    while (inner[at] === ' ') at += 1;
    let end = at;
    const first = inner[at];
    if (first === '"' || first === "'") {
      end += 1;
      for (; end < inner.length; end += 1) {
        if (first === '"' && inner[end] === '\\') end += 1;
        else if (inner[end] === first) {
          if (first === "'" && inner[end + 1] === "'") end += 1;
          else break;
        }
      }
      end += 1;
      const after = inner.slice(end).search(/[^ ]/);
      if (after >= 0 && inner[end + after] !== ',') throw new RulesError('a quoted value must end with its quote and nothing after it', number);
      items.push(scalar(inner.slice(at, end), number, true));
      end = after < 0 ? inner.length : end + after;
    } else {
      end = inner.indexOf(',', at);
      if (end < 0) end = inner.length;
      const item = trimSpaces(inner.slice(at, end));
      if (item === '') throw new RulesError('a list has an empty value', number);
      items.push(scalar(item, number, true));
    }
    if (end >= inner.length) break;
    at = end + 1;
    if (trimSpaces(inner.slice(at)) === '') throw new RulesError('a list has an empty value', number);
  }
  return { kind: 'list', items, line: number };
}

const KEY = /^([A-Za-z_][A-Za-z0-9_]*):(?: (.*))?$/;

class YamlParser {
  private at = 0;

  constructor(private readonly all: Line[]) {}

  document(): Node {
    if (this.all.length === 0) return { kind: 'map', entries: new Map(), line: 0 };
    const first = this.all[0] as Line;
    if (first.indent !== 0) throw new RulesError("the first setting can't be indented", first.number);
    const node = this.block(0);
    if (this.at < this.all.length) throw new RulesError('this line is indented less than the lines above it allow', (this.all[this.at] as Line).number);
    return node;
  }

  private block(indent: number): Node {
    const line = this.all[this.at] as Line;
    return line.text === '-' || line.text.startsWith('- ') ? this.list(indent) : this.map(indent);
  }

  private list(indent: number): Node {
    const items: Node[] = [];
    const start = (this.all[this.at] as Line).number;
    while (this.at < this.all.length) {
      const line = this.all[this.at] as Line;
      if (line.indent < indent) break;
      if (line.indent > indent) throw new RulesError('this line is indented more than the list it is in', line.number);
      if (!(line.text === '-' || line.text.startsWith('- '))) break;
      const value = trimSpaces(line.text.slice(1));
      if (value === '') throw new RulesError('a list has an empty value', line.number);
      if (KEY.test(value) || value.startsWith('- ') || value.startsWith('[')) throw new RulesError('lists hold plain values, one per line', line.number);
      items.push(scalar(value, line.number, false));
      this.at += 1;
    }
    return { kind: 'list', items, line: start };
  }

  private map(indent: number): Node {
    const entries = new Map<string, Node>();
    const start = (this.all[this.at] as Line).number;
    while (this.at < this.all.length) {
      const line = this.all[this.at] as Line;
      if (line.indent < indent) break;
      if (line.indent > indent) throw new RulesError('this line is indented more than the lines above it', line.number);
      const match = KEY.exec(line.text);
      if (match === null) {
        if (line.text.startsWith('- ') || line.text === '-') throw new RulesError('a list item where a setting was expected', line.number);
        throw new RulesError('expected "name: value"', line.number);
      }
      const key = match[1] as string;
      if (entries.has(key)) throw new RulesError(`"${key}" is set twice`, line.number);
      const value = trimSpaces(match[2] ?? '');
      this.at += 1;
      if (value !== '') {
        entries.set(key, value.startsWith('[') ? flowList(value, line.number) : scalar(value, line.number, false));
        continue;
      }
      const next = this.all[this.at];
      if (next !== undefined && next.indent > indent) entries.set(key, this.block(next.indent));
      else if (next !== undefined && next.indent === indent && (next.text === '-' || next.text.startsWith('- '))) entries.set(key, this.list(indent));
      else throw new RulesError(`"${key}" has no value`, line.number);
    }
    return { kind: 'map', entries, line: start };
  }
}

/** Turns settings given in code (a plain object) into the same tree the file parser makes. */
function fromObject(value: unknown, path: string): Node {
  if (typeof value === 'string') return { kind: 'scalar', value, line: 0 };
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isSafeInteger(value))) return { kind: 'scalar', value: String(value), line: 0 };
  if (Array.isArray(value)) return { kind: 'list', items: value.filter((item) => item !== undefined && item !== null).map((item, index) => fromObject(item, `${path}[${index}]`)), line: 0 };
  if (typeof value === 'object' && value !== null) {
    const entries = new Map<string, Node>();
    for (const [key, item] of Object.entries(value)) {
      // A setting that is null or missing is a setting that wasn't given
      if (item !== undefined && item !== null) entries.set(key, fromObject(item, path === '' ? key : `${path}.${key}`));
    }
    return { kind: 'map', entries, line: 0 };
  }
  throw new RulesError(`"${path}" must be text, a whole number, true or false, a list or an object`);
}

// THE SCHEMA

export type RulesMode = 'rules' | 'approval' | 'automatic';

export interface ApprovalWebhook {
  url: string;
  secretEnv: string;
}

export interface ApprovalLinks {
  baseUrl: string;
  slackWebhookEnv: string | null;
  notifyWebhook: string | null;
  /** The variable that holds the secret the notify webhook's call is signed with. */
  notifySecretEnv: string | null;
  /** The hosts the review page may fetch a message's images from, to show them. */
  imageHosts: readonly DomainPattern[];
  /** The most links one process sends in an hour. A request over it waits, without a link, until there is room. */
  maxPerHour: number;
}

/** How many withdrawal notices a signer signs in an hour when the settings don't say. 0 in the settings: no limit. */
export const DEFAULT_WITHDRAWALS_PER_HOUR = 60;

/** The settings, checked and ready to use. Made by {@link loadRules}; never built by hand. */
export interface Rules {
  readonly mode: RulesMode;
  readonly organization: string | null;
  readonly web: { readonly domains: readonly DomainPattern[]; readonly linkDomains: readonly DomainPattern[]; readonly parameters: readonly string[] };
  readonly app: { readonly schemes: readonly string[]; readonly paths: readonly PathPattern[]; readonly otherPaths: 'allow' | 'refuse' };
  readonly customActions: readonly ActionPattern[];
  readonly text: {
    /** The rule against requests for secrets ("enter your PIN"). */
    readonly requests: SecretRequestRules;
    /** The organisation's own blocked words and allowed phrases. */
    readonly words: WordList;
    readonly contacts: ContactAllowances;
    readonly placeholders: readonly string[];
    /** The app's own text keys a message may show: exact, or a start followed by `*`. */
    readonly translationKeys: readonly string[];
  };
  readonly languages: readonly string[] | null;
  readonly publishers: { readonly emailDomains: readonly string[] | null; readonly roles: readonly string[] | null };
  readonly approval: {
    readonly testMessages: boolean;
    /** Whether a preview in a Live app waits for approval like a Live message. */
    readonly livePreviews: boolean;
    /** Whether a renewal of what this signer signed, with nothing changed but its end, is signed without a second approval. */
    readonly renewUnchanged: boolean;
    /** Whether taking a message away waits for a person like publishing one. */
    readonly withdrawals: boolean;
    readonly timeoutHours: number;
    readonly webhook: ApprovalWebhook | null;
    readonly links: ApprovalLinks | null;
  };
  readonly limits: { readonly requestsPerHour: number; readonly withdrawalsPerHour: number; readonly maxDays: number; readonly maxStartDays: number };
  /** The most the organisation's signed delivery settings may allow. */
  readonly delivery: {
    readonly maxPerDay: number;
    readonly maxPerWeek: number;
    readonly maxOverlaysPerSession: number;
    /** Whether signed settings may turn the built-in quiet words off. */
    readonly allowQuietDefaultsOff: boolean;
  };
  /** Key vault references from the file's `keys`, by slot; null when the file has none. */
  readonly keys: { readonly live: readonly string[]; readonly backup: readonly string[]; readonly test: readonly string[] } | null;
  readonly publicKeys: readonly PublicKey[];
  /** `built-in`, or `sha256:<hex>` of the settings as they were given. */
  readonly source: string;
}

const VAULT_REFERENCE = /^(gcp-kms|aws-kms|azure-kv):\/\/[\x21-\x7e]+$/;
const TRANSLATION_KEY = /^[A-Za-z0-9_.-]{1,120}\*?$/;
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const PARAMETER = /^[A-Za-z0-9._~-]{1,100}$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,99}$/;

class Reader {
  constructor(
    private readonly node: Node,
    private readonly where: string,
  ) {}

  private name(key: string): string {
    return this.where === '' ? key : `${this.where}.${key}`;
  }

  /** The settings of a mapping. Every setting must be one of `known`. */
  static map(node: Node, where: string, known: readonly string[]): Reader {
    if (node.kind !== 'map') throw new RulesError(`"${where}" must be a group of settings`, node.line);
    for (const [key, child] of node.entries) {
      if (!known.includes(key)) {
        const near = known.find((item) => item.replace(/_/g, '') === asciiLower(key.replace(/[_-]/g, '')));
        throw new RulesError(`unknown setting "${where === '' ? key : `${where}.${key}`}"${near === undefined ? '' : ` (did you mean "${near}"?)`}`, child.line || node.line);
      }
    }
    return new Reader(node, where);
  }

  get(key: string): Node | undefined {
    return this.node.kind === 'map' ? this.node.entries.get(key) : undefined;
  }

  text(key: string): { value: string; line: number } | undefined {
    const node = this.get(key);
    if (node === undefined) return undefined;
    if (node.kind !== 'scalar') throw new RulesError(`"${this.name(key)}" must be a single value`, node.line);
    return { value: node.value, line: node.line };
  }

  oneOf<T extends string>(key: string, values: readonly T[], fallback: T): T {
    const found = this.text(key);
    if (found === undefined) return fallback;
    if (!values.includes(found.value as T)) throw new RulesError(`"${this.name(key)}" must be one of: ${values.join(', ')}`, found.line);
    return found.value as T;
  }

  flag(key: string, fallback: boolean): boolean {
    const found = this.text(key);
    if (found === undefined) return fallback;
    if (found.value !== 'true' && found.value !== 'false') throw new RulesError(`"${this.name(key)}" must be true or false`, found.line);
    return found.value === 'true';
  }

  whole(key: string, low: number, high: number, fallback: number): number {
    const found = this.text(key);
    if (found === undefined) return fallback;
    const value = /^(0|[1-9][0-9]{0,8})$/.test(found.value) ? Number(found.value) : NaN;
    if (!(value >= low && value <= high)) throw new RulesError(`"${this.name(key)}" must be a whole number from ${low} to ${high}`, found.line);
    return value;
  }

  /** A list of values; a single value counts as a list of one. Each is checked and converted by `each`. */
  list<T>(key: string, each: (value: string, line: number, name: string) => T): T[] | undefined {
    const node = this.get(key);
    if (node === undefined) return undefined;
    const items = node.kind === 'list' ? node.items : node.kind === 'scalar' ? [node] : null;
    if (items === null) throw new RulesError(`"${this.name(key)}" must be a list`, node.line);
    return items.map((item) => {
      if (item.kind !== 'scalar') throw new RulesError(`"${this.name(key)}" must be a list of plain values`, item.line);
      return each(item.value, item.line, this.name(key));
    });
  }

  group(key: string, known: readonly string[]): Reader | undefined {
    const node = this.get(key);
    return node === undefined ? undefined : Reader.map(node, this.name(key), known);
  }
}

/** An entry of a word list: 1 to 200 code points, and not only spaces. */
const words = (value: string, line: number, name: string): string => {
  if (trimSpaces(value) === '' || codePointLength(value) > 200) throw new RulesError(`"${name}" entries are 1 to 200 characters`, line);
  return value;
};

function httpsUrl(value: string, line: number, name: string): string {
  // The core's own address reader, so every SDK accepts and refuses the same addresses
  if (!readServiceAddress(value).ok) throw new RulesError(`"${name}" must be an https address: a host name, an optional port and a path, without a user name`, line);
  return value;
}

function build(root: Node, source: string): Rules {
  const top = Reader.map(root, '', ['version', 'mode', 'organization', 'web', 'app', 'custom_actions', 'text', 'languages', 'publishers', 'approval', 'limits', 'delivery', 'keys', 'public_keys']);
  const version = top.text('version');
  if (version !== undefined && version.value !== '1') throw new RulesError('"version" must be 1; a newer file needs a newer Clikgate SDK', version.line);
  const mode = top.oneOf<RulesMode>('mode', ['rules', 'approval', 'automatic'], 'rules');
  const organization = top.text('organization');
  if (organization !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(organization.value)) throw new RulesError('"organization" must be your organisation ID (org_…)', organization.line);

  const web = top.group('web', ['domains', 'link_domains', 'parameters']);
  const domainPattern = (value: string, line: number): DomainPattern => {
    const pattern = readDomainPattern(value);
    if (pattern === null) throw new RulesError(`"${value}" isn't a domain: write it in lowercase, like payease.com or "*.payease.com" (punycode for other scripts)`, line);
    if (pattern.subdomains && isSharedSuffix(pattern.host)) throw new RulesError(`"${value}" would cover every site under ${pattern.host}, which anybody can get a name on. List the hosts themselves`, line);
    return pattern;
  };
  const listedLinkDomains = web?.list('link_domains', domainPattern);
  const linkDomains = listedLinkDomains ?? [];
  const domains =
    web?.list('domains', (value, line) => {
      const pattern = domainPattern(value, line);
      // A wildcard covers hosts nobody named. One of them may be a host that Clikgate serves links on, so whoever
      // writes a wildcard says which those are, in the same file, even when the answer is none
      if (pattern.subdomains && listedLinkDomains === undefined) {
        throw new RulesError(`"${value}" allows every host under ${pattern.host}. Say which of your domains Clikgate serves links on: add "link_domains" under "web" (link_domains: [] when there is none)`, line);
      }
      // Where a link on a Clikgate link domain leads is decided by Clikgate when it is opened
      if (isClikgateLinkHost(pattern.host)) throw new RulesError(`"${value}" is a Clikgate link domain. Its links go into a message as Clikgate link buttons, whose destination is signed; it can't be an allowed web domain`, line);
      // The same host can't be both. A wildcard may reach over a link domain: the link domain then wins
      if (linkDomains.some((item) => item.host === pattern.host && item.subdomains === pattern.subdomains)) {
        throw new RulesError(`"${value}" is in "web.link_domains" too. A domain is either one whose pages you serve yourself or one that Clikgate serves links on`, line);
      }
      return pattern;
    }) ?? [];
  const webParameters =
    web?.list('parameters', (value, line) => {
      if (!PARAMETER.test(value)) throw new RulesError(`"${value}" isn't a parameter name`, line);
      return value;
    }) ?? [];

  const app = top.group('app', ['schemes', 'paths', 'other_paths']);
  const schemes =
    app?.list('schemes', (value, line) => {
      if (!/^[a-z][a-z0-9+.-]{0,31}$/.test(value)) throw new RulesError(`"${value}" isn't an app link scheme: write it like payease`, line);
      if (UNSAFE_SCHEMES.includes(value)) throw new RulesError(`"${value}" can't be listed as your app's scheme`, line);
      return value;
    }) ?? [];
  const paths =
    app?.list('paths', (value, line) => {
      const pattern = readPathPattern(value);
      if (pattern === null) throw new RulesError(`"${value}" isn't an app path: write it like /wallet/fund?amount= or /offers/*`, line);
      return pattern;
    }) ?? [];
  const otherPaths = app?.oneOf('other_paths', ['allow', 'refuse'] as const, 'allow') ?? 'allow';

  const customActions =
    top.list('custom_actions', (value, line) => {
      const pattern = readActionPattern(value);
      if (pattern === null) throw new RulesError(`"${value}" isn't a custom action: write it like open_kyc or open_offer?offer_id=`, line);
      return pattern;
    }) ?? [];

  const text = top.group('text', ['secret_requests', 'blocked_words', 'allowed_phrases', 'contact_details', 'placeholders', 'translation_keys']);
  const requests = text?.group('secret_requests', ['languages', 'secret_words', 'request_words']);
  const requestLanguages =
    requests?.list('languages', (value, line) => {
      if (!REQUEST_LANGUAGES.includes(value)) throw new RulesError(`there are no built-in lists for "${value}" (${REQUEST_LANGUAGES.join(', ')}): use "blocked_words" for other languages`, line);
      return value;
    }) ?? [...REQUEST_LANGUAGES];
  const secretWords = requests?.list('secret_words', words) ?? [];
  const requestWords = requests?.list('request_words', words) ?? [];
  const blockedList = text?.list('blocked_words', words) ?? [];
  const allowedPhrases = text?.list('allowed_phrases', words) ?? [];
  const contacts =
    text?.list('contact_details', (value, line, name) => {
      const entry = words(value, line, name);
      // A domain that Clikgate serves links on can't be allowed in text either: where a link on it leads is
      // decided when it is opened
      const host = asciiLower(trimSpaces(entry));
      if (isHost(host) && (isClikgateLinkHost(host) || linkDomains.some((item) => host === item.host || host.endsWith(`.${item.host}`)))) {
        throw new RulesError(`"${value}" is a domain that Clikgate serves links on. A link on it goes into a message as a Clikgate link button, whose destination is signed; it can't be allowed in text`, line);
      }
      return entry;
    }) ?? [];
  const placeholders =
    text?.list('placeholders', (value, line) => {
      if (!PLACEHOLDERS.includes(value)) throw new RulesError(`"${value}" isn't a placeholder (${PLACEHOLDERS.join(', ')})`, line);
      return value;
    }) ?? [...PLACEHOLDERS];
  const translationKeys =
    text?.list('translation_keys', (value, line) => {
      if (!TRANSLATION_KEY.test(value)) throw new RulesError(`"${value}" isn't a text key of your app: write it like onboarding.title, or onboarding.* for every key that starts so`, line);
      return value;
    }) ?? [];

  const languages = top.list('languages', (value, line) => {
    if (!LANGUAGE.test(value)) throw new RulesError(`"${value}" isn't a language code: write it like en, yo or en-NG`, line);
    return asciiLower(value);
  });

  const publishers = top.group('publishers', ['email_domains', 'roles']);
  const emailDomains = publishers?.list('email_domains', (value, line) => {
    if (!isHost(value)) throw new RulesError(`"${value}" isn't an email domain: write it in lowercase, like payease.com`, line);
    return value;
  });
  const roles = publishers?.list('roles', (value, line) => {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(value)) throw new RulesError(`"${value}" isn't a role name`, line);
    return value;
  });

  const approval = top.group('approval', ['test_messages', 'live_previews', 'renew_unchanged', 'withdrawals', 'timeout_hours', 'webhook', 'links']);
  const webhookGroup = approval?.group('webhook', ['url', 'secret_env']);
  const linksGroup = approval?.group('links', ['base_url', 'slack_webhook_env', 'notify_webhook', 'notify_secret_env', 'image_hosts', 'max_per_hour']);
  const required = (group: Reader, key: string, where: string): { value: string; line: number } => {
    const found = group.text(key);
    if (found === undefined) throw new RulesError(`"${where}.${key}" is needed`);
    return found;
  };
  const envName = (found: { value: string; line: number }, name: string): string => {
    if (!ENV_NAME.test(found.value)) throw new RulesError(`"${name}" must be the name of an environment variable (the secret itself never goes in this file)`, found.line);
    return found.value;
  };
  let webhook: ApprovalWebhook | null = null;
  if (webhookGroup !== undefined) {
    const url = required(webhookGroup, 'url', 'approval.webhook');
    webhook = { url: httpsUrl(url.value, url.line, 'approval.webhook.url'), secretEnv: envName(required(webhookGroup, 'secret_env', 'approval.webhook'), 'approval.webhook.secret_env') };
  }
  let links: ApprovalLinks | null = null;
  if (linksGroup !== undefined) {
    const base = required(linksGroup, 'base_url', 'approval.links');
    const slack = linksGroup.text('slack_webhook_env');
    const notify = linksGroup.text('notify_webhook');
    const notifySecret = linksGroup.text('notify_secret_env');
    if (slack === undefined && notify === undefined) throw new RulesError('"approval.links" needs "slack_webhook_env" or "notify_webhook": where the links are sent');
    if (notify !== undefined && notifySecret === undefined) throw new RulesError('"approval.links.notify_webhook" needs "notify_secret_env": the variable that holds the secret its calls are signed with', notify.line);
    links = {
      baseUrl: httpsUrl(base.value, base.line, 'approval.links.base_url'),
      slackWebhookEnv: slack === undefined ? null : envName(slack, 'approval.links.slack_webhook_env'),
      notifyWebhook: notify === undefined ? null : httpsUrl(notify.value, notify.line, 'approval.links.notify_webhook'),
      notifySecretEnv: notifySecret === undefined ? null : envName(notifySecret, 'approval.links.notify_secret_env'),
      imageHosts: linksGroup.list('image_hosts', domainPattern) ?? [],
      maxPerHour: linksGroup.whole('max_per_hour', 1, 1000, 30),
    };
  }
  if (webhook !== null && links !== null) throw new RulesError('"approval" takes "webhook" or "links", not both');

  const limits = top.group('limits', ['requests_per_hour', 'withdrawals_per_hour', 'max_days', 'max_start_days']);
  const delivery = top.group('delivery', ['max_per_day', 'max_per_week', 'max_overlays_per_session', 'allow_quiet_defaults_off']);

  const keysGroup = top.group('keys', ['live', 'backup', 'test']);
  const reference = (value: string, line: number, name: string): string => {
    if (/^cgsk_/.test(value)) throw new RulesError(`"${name}" holds a secret key. Never put a secret key in this file: use the environment or your secrets manager, and replace this key`, line);
    if (!VAULT_REFERENCE.test(value)) throw new RulesError(`"${name}" must be a key vault reference (gcp-kms://, aws-kms:// or azure-kv://)`, line);
    return value;
  };
  const keys =
    keysGroup === undefined
      ? null
      : { live: keysGroup.list('live', reference) ?? [], backup: keysGroup.list('backup', reference) ?? [], test: keysGroup.list('test', reference) ?? [] };
  const publicKeys =
    top.list('public_keys', (value, line) => {
      try {
        return parsePublicKey(value);
      } catch (error) {
        throw new RulesError(`"public_keys": ${error instanceof KeyError ? error.message : 'not a public key'}`, line);
      }
    }) ?? [];

  return {
    mode,
    organization: organization?.value ?? null,
    web: { domains, linkDomains, parameters: webParameters },
    app: { schemes, paths, otherPaths },
    customActions,
    text: {
      requests: secretRequestRules(requestLanguages, secretWords, requestWords),
      words: wordList(blockedList, allowedPhrases),
      contacts: contactAllowances(
        contacts,
        domains.map((pattern) => (pattern.subdomains ? `*.${pattern.host}` : pattern.host)),
      ),
      placeholders,
      translationKeys,
    },
    languages: languages ?? null,
    publishers: { emailDomains: emailDomains ?? null, roles: roles ?? null },
    approval: {
      testMessages: approval?.flag('test_messages', false) ?? false,
      livePreviews: approval?.flag('live_previews', true) ?? true,
      renewUnchanged: approval?.flag('renew_unchanged', true) ?? true,
      withdrawals: approval?.flag('withdrawals', false) ?? false,
      timeoutHours: approval?.whole('timeout_hours', 1, 720, 72) ?? 72,
      webhook,
      links,
    },
    limits: {
      requestsPerHour: limits?.whole('requests_per_hour', 0, 1_000_000, 0) ?? 0,
      withdrawalsPerHour: limits?.whole('withdrawals_per_hour', 0, 1_000_000, DEFAULT_WITHDRAWALS_PER_HOUR) ?? DEFAULT_WITHDRAWALS_PER_HOUR,
      maxDays: limits?.whole('max_days', 1, 90, 90) ?? 90,
      maxStartDays: limits?.whole('max_start_days', 0, 365, 30) ?? 30,
    },
    delivery: {
      maxPerDay: delivery?.whole('max_per_day', 1, MAX_PER_DAY, MAX_PER_DAY) ?? MAX_PER_DAY,
      maxPerWeek: delivery?.whole('max_per_week', 1, MAX_PER_WEEK, MAX_PER_WEEK) ?? MAX_PER_WEEK,
      maxOverlaysPerSession: delivery?.whole('max_overlays_per_session', 1, MAX_OVERLAYS_PER_SESSION, MAX_OVERLAYS_PER_SESSION) ?? MAX_OVERLAYS_PER_SESSION,
      allowQuietDefaultsOff: delivery?.flag('allow_quiet_defaults_off', false) ?? false,
    },
    keys,
    publicKeys,
    source,
  };
}

/** The settings as plain data: the shape of the file, for settings given in code. */
export type RulesInput = Record<string, unknown>;

/**
 * Parses a settings file, from its text or its bytes. Throws {@link RulesError} with the line of the first
 * problem. Bytes that aren't valid UTF-8 stop the load.
 */
export function parseRules(yaml: string | Uint8Array): Rules {
  const text = typeof yaml === 'string' ? yaml : utf8Decode(yaml);
  if (text === null || !isWellFormed(text)) throw new RulesError('the settings must be UTF-8 text');
  return build(new YamlParser(lines(text)).document(), `sha256:${hexEncode(sha256(typeof yaml === 'string' ? utf8(yaml) : yaml))}`);
}

/** Settings given in code without what wasn't given: no `null`, no `undefined`. */
function given(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((item) => item !== undefined && item !== null).map(given);
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) if (item !== undefined && item !== null) out[key] = given(item);
    return out;
  }
  return value;
}

/**
 * The settings in use: from the text of a file, from an object of the same shape, or the built-in rules when
 * nothing is given.
 */
export function loadRules(input?: string | RulesInput | null): Rules {
  if (input === undefined || input === null) return build({ kind: 'map', entries: new Map(), line: 0 }, 'built-in');
  if (typeof input === 'string') return parseRules(input);
  // Checked first, so that the digest is only ever made of settings that read; then named by the canonical JSON
  // of what was given, which is the same text in every SDK
  const tree = fromObject(input, '');
  build(tree, '');
  let written: string;
  try {
    written = canonicalize(given(input));
  } catch (error) {
    if (error instanceof CanonicalError) throw new RulesError('the settings hold a value that has no canonical form (a control character, or half of a pair)');
    throw error;
  }
  return build(tree, `sha256:${hexEncode(sha256(utf8(written)))}`);
}

/** The built-in rules: what applies when no settings file is given. */
export function defaultRules(): Rules {
  return loadRules(null);
}

export { CUSTOM_ACTION_KEY };
