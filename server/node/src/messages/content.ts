// The text rules on a message's content, before it is filled: with message signing on, a message that asks for a
// secret or leads to a web address that isn't the organisation's isn't sent, whoever wrote it. The rules and their
// settings are the signer's own.
import { domainAllowed, isClikgateLinkHost } from '../signing/core/address.js';
import type { Rules } from '../signing/core/rules-file.js';
import { blockedWords, contactAllowances, contactDetails, fold, prepareText, secretRequests } from '../signing/core/text.js';
import { variablePattern } from './fill.js';
import type { RequestVariable } from './request.js';
import type { VariableStyle } from './types.js';

// What stands for a variable while the content is read: a `text` variable's number between two of the first mark, or
// the second one for a `link` variable. Both are controls that the content itself is rid of first.
const TEXT_MARK = '\u0001';
const LINK_MARK = '\u0002';
/* eslint-disable no-control-regex */
const MARKS = /[\u0001\u0002]/g;
const MARKED_TEXT = /\u0001([0-9]+)\u0001/g;
const MARKED_LINK = /\u0002/g;
const ADDRESS = /^https:\/\/([A-Za-z0-9.-]+)(?:[/?#][^\u0000-\u0020\u007f\\]*)?$/i;
/* eslint-enable no-control-regex */
const CONTACT = /^(?:mailto|tel|sms):/i;
/** A variable in a run without spaces after `://`. */
const IN_ADDRESS = /:\/\/[^ \t\r\n\u00a0\u2028\u2029]*/g;
const AFTER_HOST = /^(?:[/?#].*|[.,;:!?)\]}'"»”’]*)$/s;

const NAMED: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', shy: '\u00ad', zwnj: '\u200c', zwj: '\u200d' };
const REFERENCE = /&(?:#([0-9]{1,8});?|#[xX]([0-9A-Fa-f]{1,7});?|(amp|lt|gt|quot|apos|nbsp|shy|zwnj|zwj);)/g;
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'code', 'em', 'font', 'i', 'mark', 's', 'small', 'span', 'strong', 'sub', 'sup', 'tt', 'u', 'wbr']);

function readReferences(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(REFERENCE, (_whole, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name !== undefined) return NAMED[name] as string;
    const point = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex as string, 16);
    if (point === 9 || point === 10 || point === 13) return String.fromCharCode(point);
    return point < 0x20 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) ? '\ufffd' : String.fromCodePoint(point);
  });
}

interface HtmlTexts {
  texts: string[];
  hrefs: string[];
}

const isLetter = (code: number): boolean => (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
const isBlank = (code: number): boolean => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d;

function withoutBlankEnds(value: string): string {
  let from = 0;
  let to = value.length;
  while (from < to && isBlank(value.charCodeAt(from))) from += 1;
  while (to > from && isBlank(value.charCodeAt(to - 1))) to -= 1;
  return value.slice(from, to);
}

/** Reads the texts and the `href`s of an HTML document, the way a browser splits it into tags and text. */
function readHtml(html: string): HtmlTexts {
  const texts: string[] = [];
  const hrefs: string[] = [];
  const body: string[] = [];
  const length = html.length;
  const find = (what: string, from: number): number => {
    const at = html.indexOf(what, from);
    return at < 0 ? length : at;
  };
  let at = 0;
  while (at < length) {
    const open = find('<', at);
    if (open > at) body.push(readReferences(html.slice(at, open)));
    if (open >= length) break;
    const next = html.charCodeAt(open + 1);
    if (html.startsWith('<!--', open)) {
      // "<!-->" and "<!--->" are whole comments, and "--!>" ends one too
      if (html.startsWith('>', open + 4)) at = open + 5;
      else if (html.startsWith('->', open + 4)) at = open + 6;
      else {
        const end = /--!?>/g;
        end.lastIndex = open + 4;
        const found = end.exec(html);
        at = found === null ? length : found.index + found[0].length;
      }
      continue;
    }
    const closing = html[open + 1] === '/';
    if (html[open + 1] === '!' || html[open + 1] === '?' || (closing && !isLetter(html.charCodeAt(open + 2)))) {
      at = find('>', open + 1) + 1;
      continue;
    }
    if (!closing && !isLetter(next)) {
      body.push('<');
      at = open + 1;
      continue;
    }
    let i = open + (closing ? 2 : 1);
    const nameFrom = i;
    while (i < length && !isBlank(html.charCodeAt(i)) && html[i] !== '/' && html[i] !== '>') i += 1;
    const name = html.slice(nameFrom, i).toLowerCase();
    const seen = new Set<string>();
    for (;;) {
      while (i < length && (isBlank(html.charCodeAt(i)) || html[i] === '/')) i += 1;
      if (i >= length || html[i] === '>') break;
      const from = i;
      i += 1; // a "=" in the first place belongs to the name
      while (i < length && !isBlank(html.charCodeAt(i)) && html[i] !== '/' && html[i] !== '>' && html[i] !== '=') i += 1;
      const attribute = html.slice(from, i).toLowerCase();
      while (i < length && isBlank(html.charCodeAt(i))) i += 1;
      let value = '';
      if (html[i] === '=') {
        i += 1;
        while (i < length && isBlank(html.charCodeAt(i))) i += 1;
        const quote = html[i];
        if (quote === '"' || quote === "'") {
          const end = find(quote, i + 1);
          value = html.slice(i + 1, end);
          i = end + 1;
        } else {
          const start = i;
          while (i < length && !isBlank(html.charCodeAt(i)) && html[i] !== '>') i += 1;
          value = html.slice(start, i);
        }
      }
      // Only the first of two attributes with one name counts
      if (closing || seen.has(attribute)) continue;
      seen.add(attribute);
      if (attribute === 'href') hrefs.push(readReferences(value));
      else if (attribute === 'alt' || attribute === 'title') texts.push(readReferences(value));
    }
    at = i + 1;
    if (!INLINE.has(name)) body.push('\n');
    if (!closing && (name === 'style' || name === 'script')) {
      const end = new RegExp(`</${name}(?=[ \\t\\n\\f\\r/>])`, 'gi');
      end.lastIndex = at;
      at = end.exec(html)?.index ?? length;
    }
  }
  texts.push(body.join(''));
  return { texts, hrefs };
}

const EVERY_ADDRESS = contactAllowances([], []);
const FOUND = /^(?:(.*?):\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(.*)$/s;
const WORD = /[^ \t\r\n]+/g;
// eslint-disable-next-line no-control-regex
const NOT_ASCII = /[^\u0000-\u007f]/g;

/** The hosts of the web addresses in a text; null stands for one that can't be read as `https` on a plain host. */
function hostsIn(text: Parameters<typeof contactDetails>[0]): Array<string | null> {
  return contactDetails(text, EVERY_ADDRESS)
    .filter((found) => found.kind === 'web_address')
    .map((found) => {
      const match = FOUND.exec(found.value);
      return match === null || (match[1] !== undefined && match[1] !== 'https') || !AFTER_HOST.test(match[3] as string) ? null : (match[2] as string);
    });
}

/**
 * True for a text with a host that only reads as it does because look-alike letters were taken for Latin ones: it
 * looks like the organisation's host and is another one.
 */
function hasLookAlikeHost(text: string): boolean {
  for (const word of text.match(WORD) ?? []) {
    const plain = word.replace(NOT_ASCII, ' ');
    if (plain === word || !fold(word).includes('.')) continue;
    const written = new Set(hostsIn(plain));
    if (hostsIn(word).some((host) => !written.has(host))) return true;
  }
  return false;
}

/** @internal Every text and address a message's content has. Null and empty ones are left out. */
export interface ContentParts {
  texts: Array<string | null>;
  html: string | null;
  /** The address a push opens. */
  deepLink: string | null;
}

/** @internal `content_refused`, `link_not_allowed`, or null when the rules have nothing against it. */
export function refusedContent(rules: Rules, parts: ContentParts, variables: readonly RequestVariable[], style: VariableStyle): 'content_refused' | 'link_not_allowed' | null {
  const index = new Map(variables.map((item, i) => [item.name, i]));
  const pattern = variablePattern(style);
  const marked = (content: string): string =>
    content.replace(MARKS, '').replace(pattern, (whole, name: string) => {
      const i = index.get(name);
      if (i === undefined) return whole;
      return (variables[i] as RequestVariable).kind === 'link' ? LINK_MARK : `${TEXT_MARK}${i}${TEXT_MARK}`;
    });
  const hostAllowed = (host: string): boolean => {
    const name = host.toLowerCase();
    return domainAllowed(name, rules.web.domains) || rules.web.linkDomains.some((item) => name === item.host || name.endsWith(`.${item.host}`)) || isClikgateLinkHost(name);
  };

  const texts = parts.texts.filter((item): item is string => item !== null && item !== '').map(marked);
  const hrefs: string[] = [];
  if (parts.html !== null && parts.html !== '') {
    const read = readHtml(marked(parts.html));
    texts.push(...read.texts);
    hrefs.push(...read.hrefs);
  }
  if (parts.deepLink !== null && /^https?:/i.test(parts.deepLink)) hrefs.push(marked(parts.deepLink));

  const addressAllowed = (value: string): boolean => {
    const address = withoutBlankEnds(value);
    if (address === LINK_MARK) return true;
    if (address.includes(TEXT_MARK) || address.includes(LINK_MARK)) return false;
    if (address.startsWith('#') || CONTACT.test(address)) return true;
    const match = ADDRESS.exec(address);
    return match !== null && hostAllowed(match[1] as string);
  };
  let badLink = hrefs.some((item) => !addressAllowed(item));

  const readings = new Set<string>();
  for (const text of texts) {
    if (text.match(IN_ADDRESS)?.some((run) => run.includes(TEXT_MARK) || run.includes(LINK_MARK)) === true) badLink = true;
    readings.add(text.replace(MARKED_TEXT, ' ').replace(MARKED_LINK, ' '));
    if (text.includes(TEXT_MARK)) {
      readings.add(
        text.replace(MARKED_LINK, ' ').replace(MARKED_TEXT, (_whole, i: string) => {
          const item = variables[Number(i)] as RequestVariable;
          return (item.source === 'clikgate' ? item.value : null) ?? item.fallback ?? ' ';
        }),
      );
    }
  }
  for (const reading of readings) {
    const text = prepareText(reading);
    if (text.direction === 'refused' || secretRequests(text, rules.text.requests, rules.text.words).length > 0 || blockedWords(text, rules.text.words).length > 0) return 'content_refused';
    if (badLink) continue;
    badLink = hostsIn(text).some((host) => host === null || !hostAllowed(host)) || hasLookAlikeHost(reading);
  }
  return badLink ? 'link_not_allowed' : null;
}
