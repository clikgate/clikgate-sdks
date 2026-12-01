// The settings file, `clikgate-signing.yaml` (SPEC.md, "The settings file"): a small, strict subset of YAML read by
// this parser and no other, then checked against the one schema. A policy file has to mean the same thing to every
// SDK and to the standalone service, and YAML libraries disagree with each other (`no`, `on`, `010`, anchors, tags),
// so nothing here is left to a library and nothing is guessed: an unknown setting or a construct outside the subset
// stops the load, with the line.
import { hexEncode, sha256, utf8 } from './bytes.js';
import {
  CUSTOM_ACTION_KEY,
  isHost,
  readActionPattern,
  readDomainPattern,
  readPathPattern,
  type ActionPattern,
  type DomainPattern,
  type PathPattern,
} from './address.js';
import { PLACEHOLDERS, REQUEST_LANGUAGES } from './data.js';
import { KeyError, parsePublicKey, type PublicKey } from './keys.js';
import { contactAllowances, secretRequestRules, wordList, type ContactAllowances, type SecretRequestRules, type WordList } from './text.js';

/** A problem in the settings: what is wrong and on which line (0 when the settings came from code). */
export class RulesError extends Error {
  readonly line: number;

  constructor(message: string, line = 0) {
    super(line > 0 ? `signing settings, line ${line}: ${message}` : `signing settings: ${message}`);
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
      const before = text.slice(0, i).trimEnd();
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
  const raw = source.replace(/^﻿/, '').split('\n');
  for (let i = 0; i < raw.length; i += 1) {
    const number = i + 1;
    const whole = (raw[i] as string).replace(/\r$/, '');
    const indent = whole.length - whole.trimStart().length;
    if (whole.slice(0, indent).includes('\t')) throw new RulesError('indent with spaces, not tabs', number);
    const text = withoutComment(whole.slice(indent), number).trimEnd();
    if (text === '') continue;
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
  const inner = text.slice(1, -1).trim();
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
      const item = inner.slice(at, end).trim();
      if (item === '') throw new RulesError('a list has an empty value', number);
      items.push(scalar(item, number, true));
    }
    if (end >= inner.length) break;
    at = end + 1;
    if (inner.slice(at).trim() === '') throw new RulesError('a list has an empty value', number);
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
      const value = line.text.slice(1).trim();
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
      const value = (match[2] ?? '').trim();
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
  if (Array.isArray(value)) return { kind: 'list', items: value.map((item, index) => fromObject(item, `${path}[${index}]`)), line: 0 };
  if (typeof value === 'object' && value !== null) {
    const entries = new Map<string, Node>();
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) entries.set(key, fromObject(item, path === '' ? key : `${path}.${key}`));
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
}

/** The settings, checked and ready to use. Made by {@link loadRules}; never built by hand. */
export interface Rules {
  readonly mode: RulesMode;
  readonly organization: string | null;
  readonly web: { readonly domains: readonly DomainPattern[]; readonly parameters: readonly string[] };
  readonly app: { readonly schemes: readonly string[]; readonly paths: readonly PathPattern[]; readonly otherPaths: 'allow' | 'refuse' };
  readonly customActions: readonly ActionPattern[];
  readonly text: {
    /** The rule against requests for secrets ("enter your PIN"). */
    readonly requests: SecretRequestRules;
    /** The organisation's own blocked words and allowed phrases. */
    readonly words: WordList;
    readonly contacts: ContactAllowances;
    readonly placeholders: readonly string[];
  };
  readonly languages: readonly string[] | null;
  readonly publishers: { readonly emailDomains: readonly string[] | null; readonly roles: readonly string[] | null };
  readonly approval: {
    readonly testMessages: boolean;
    readonly timeoutHours: number;
    readonly webhook: ApprovalWebhook | null;
    readonly links: ApprovalLinks | null;
  };
  readonly limits: { readonly requestsPerHour: number };
  /** Key vault references from the file's `keys`, by slot; null when the file has none. */
  readonly keys: { readonly live: readonly string[]; readonly backup: readonly string[]; readonly test: readonly string[] } | null;
  readonly publicKeys: readonly PublicKey[];
  /** `built-in`, or `sha256:<hex>` of the settings as they were given. */
  readonly source: string;
}

const VAULT_REFERENCE = /^(gcp-kms|aws-kms|azure-kv):\/\/\S+$/;
const UNSAFE_SCHEMES = ['http', 'https', 'javascript', 'data', 'file', 'vbscript', 'about', 'blob', 'content', 'intent', 'tel', 'sms', 'smsto', 'mailto', 'geo', 'market', 'itms', 'itms-apps', 'ws', 'wss', 'ftp'];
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
        const near = known.find((item) => item.replace(/_/g, '') === key.replace(/[_-]/g, '').toLowerCase());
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

const words = (value: string, line: number, name: string): string => {
  if (value.trim() === '' || value.length > 200) throw new RulesError(`"${name}" entries are 1 to 200 characters`, line);
  return value;
};

function httpsUrl(value: string, line: number, name: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new RulesError(`"${name}" must be an https address`, line);
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') throw new RulesError(`"${name}" must be an https address without a user name`, line);
  return value;
}

function build(root: Node, source: string): Rules {
  const top = Reader.map(root, '', ['version', 'mode', 'organization', 'web', 'app', 'custom_actions', 'text', 'languages', 'publishers', 'approval', 'limits', 'keys', 'public_keys']);
  const version = top.text('version');
  if (version !== undefined && version.value !== '1') throw new RulesError('"version" must be 1; a newer file needs a newer Clikgate SDK', version.line);
  const mode = top.oneOf<RulesMode>('mode', ['rules', 'approval', 'automatic'], 'rules');
  const organization = top.text('organization');
  if (organization !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(organization.value)) throw new RulesError('"organization" must be your organisation ID (org_…)', organization.line);

  const web = top.group('web', ['domains', 'parameters']);
  const domains =
    web?.list('domains', (value, line) => {
      const pattern = readDomainPattern(value);
      if (pattern === null) throw new RulesError(`"${value}" isn't a domain: write it in lowercase, like payease.com or "*.payease.com" (punycode for other scripts)`, line);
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

  const text = top.group('text', ['secret_requests', 'blocked_words', 'allowed_phrases', 'contact_details', 'placeholders']);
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
  const contacts = text?.list('contact_details', words) ?? [];
  const placeholders =
    text?.list('placeholders', (value, line) => {
      if (!PLACEHOLDERS.includes(value)) throw new RulesError(`"${value}" isn't a placeholder (${PLACEHOLDERS.join(', ')})`, line);
      return value;
    }) ?? [...PLACEHOLDERS];

  const languages = top.list('languages', (value, line) => {
    if (!LANGUAGE.test(value)) throw new RulesError(`"${value}" isn't a language code: write it like en, yo or en-NG`, line);
    return value.toLowerCase();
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

  const approval = top.group('approval', ['test_messages', 'timeout_hours', 'webhook', 'links']);
  const webhookGroup = approval?.group('webhook', ['url', 'secret_env']);
  const linksGroup = approval?.group('links', ['base_url', 'slack_webhook_env', 'notify_webhook']);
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
    if (slack === undefined && notify === undefined) throw new RulesError('"approval.links" needs "slack_webhook_env" or "notify_webhook": where the links are sent');
    links = {
      baseUrl: httpsUrl(base.value, base.line, 'approval.links.base_url'),
      slackWebhookEnv: slack === undefined ? null : envName(slack, 'approval.links.slack_webhook_env'),
      notifyWebhook: notify === undefined ? null : httpsUrl(notify.value, notify.line, 'approval.links.notify_webhook'),
    };
  }
  if (webhook !== null && links !== null) throw new RulesError('"approval" takes "webhook" or "links", not both');

  const limits = top.group('limits', ['requests_per_hour']);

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
    web: { domains, parameters: webParameters },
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
    },
    languages: languages ?? null,
    publishers: { emailDomains: emailDomains ?? null, roles: roles ?? null },
    approval: {
      testMessages: approval?.flag('test_messages', false) ?? false,
      timeoutHours: approval?.whole('timeout_hours', 1, 720, 72) ?? 72,
      webhook,
      links,
    },
    limits: { requestsPerHour: limits?.whole('requests_per_hour', 0, 1_000_000, 0) ?? 0 },
    keys,
    publicKeys,
    source,
  };
}

/** The settings as plain data: the shape of the file, for settings given in code. */
export type RulesInput = Record<string, unknown>;

/** Parses the text of a settings file. Throws {@link RulesError} with the line of the first problem. */
export function parseRules(yaml: string): Rules {
  return build(new YamlParser(lines(yaml)).document(), `sha256:${hexEncode(sha256(utf8(yaml)))}`);
}

/**
 * The settings in use: from the text of a file, from an object of the same shape, or the built-in rules when
 * nothing is given.
 */
export function loadRules(input?: string | RulesInput | null): Rules {
  if (input === undefined || input === null) return build({ kind: 'map', entries: new Map(), line: 0 }, 'built-in');
  if (typeof input === 'string') return parseRules(input);
  return build(fromObject(input, ''), `sha256:${hexEncode(sha256(utf8(JSON.stringify(input))))}`);
}

/** The built-in rules: what applies when no settings file is given. */
export function defaultRules(): Rules {
  return loadRules(null);
}

export { CUSTOM_ACTION_KEY };
