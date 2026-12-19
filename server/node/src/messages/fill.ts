// Filling a message's variables (`messages.fill`). A pure function with one job that must not go wrong: a customer's
// text stays text wherever it is put. No error here holds the content or a value.
import { MissingVariablesError, localError } from '../errors.js';
import { MARKS as ACCENTS, inRanges } from '../signing/core/data.js';
import { contactAllowances, contactDetails, fold, prepareText } from '../signing/core/text.js';
import { readHtml, type HtmlRest } from './html.js';
import type { FillFormat, FillVariable, MessageValue, MessageValues, VariableStyle } from './types.js';

const NAME = '[A-Za-z][A-Za-z0-9_]{0,39}';
const STYLES: Readonly<Record<VariableStyle, string>> = {
  '{{ }}': `\\{\\{[ \\t]*(${NAME})[ \\t]*\\}\\}`,
  '{ }': `\\{[ \\t]*(${NAME})[ \\t]*\\}`,
  '*| |*': `\\*\\|[ \\t]*(${NAME})[ \\t]*\\|\\*`,
  '% %': `%(${NAME})%`,
};
const FORMATS: readonly string[] = ['html', 'text', 'line'];
const MAX_TEXT = 1000;
const MAX_LINK = 2048;
const LINK = /^https:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::[0-9]{1,5})?(?:[/?#][!-~]*)?$/;
const LINK_REFUSED = /["'<>\\`{}|^]/;
const SCHEME_OR_WWW = /:\/\/|www\./i;
const OCTET = '(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])';
/** `192.0.2.7`, also with a port or a path. Not `2.5`, `1.250.000.000`, `v1.2.3.4` or five groups. Read in a folded text. */
const IPV4 = new RegExp(`(?<![0-9a-z])(?<![0-9a-z]\\.)${OCTET}(?:\\.${OCTET}){3}(?![0-9a-z]|\\.[0-9])`);

/* eslint-disable no-control-regex */
const DIRECTIONS = /[\u202a-\u202e\u2066-\u2069]/g;
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const CONTROLS_BUT_TAB_AND_LF = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g;
// What stands around a variable's name while a content is judged. The content itself is rid of it first
const MARK = '\u0001';
const MARKS = /\u0001/g;
const NAMES = /\u0001([^\u0001]*)\u0001/g;
const ASCII = /^[\u0000-\u007f]*$/;
/* eslint-enable no-control-regex */

/** What a reader sees between two spaces. */
const PIECE = /[^ \t\r\n\u00a0\u2028\u2029]+/g;
const NOTHING_ALLOWED = contactAllowances([], []);

const own = (object: object, name: string): unknown => (Object.prototype.hasOwnProperty.call(object, name) ? (object as Record<string, unknown>)[name] : undefined);

/** @internal */
export const isStyle = (value: unknown): value is VariableStyle => typeof value === 'string' && own(STYLES, value) !== undefined;

/** @internal The variables of `style` in a content; made anew each time, since a global pattern keeps a position. */
export const variablePattern = (style: VariableStyle): RegExp => new RegExp(STYLES[style], 'g');

const isSpace = (code: number): boolean => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;

/** Without the spaces, tabs, CR and LF at its ends (by hand: a pattern would take quadratic time on long runs). */
function trimmed(value: string): string {
  let from = 0;
  let to = value.length;
  while (from < to && isSpace(value.charCodeAt(from))) from += 1;
  while (to > from && isSpace(value.charCodeAt(to - 1))) to -= 1;
  return value.slice(from, to);
}

function longerThan(value: string, max: number): boolean {
  if (value.length <= max) return false;
  if (value.length > 2 * max) return true;
  let count = 0;
  for (const _ of value) count += 1;
  return count > max;
}

/** A value or fallback as it is written in `format`. */
function written(value: string, format: FillFormat): string {
  const plain = value.replace(DIRECTIONS, '');
  if (format === 'line') return trimmed(plain.replace(CONTROLS, ' '));
  const lines = plain.replace(/\r\n?/g, '\n').replace(CONTROLS_BUT_TAB_AND_LF, '');
  if (format === 'text') return lines;
  return lines.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** A value that can be used, trimmed; null when it counts as missing. */
function usable(value: unknown, kind: 'text' | 'link'): string | null {
  let text: string;
  if (typeof value === 'string') text = trimmed(value);
  else if (typeof value === 'bigint' || (typeof value === 'number' && Number.isSafeInteger(value))) text = String(value);
  else return null;
  if (text === '') return null;
  if (kind === 'link') return text.length > MAX_LINK || !LINK.test(text) || LINK_REFUSED.test(text) ? null : text;
  return longerThan(text, MAX_TEXT) || holdsLink(text) || written(text, 'line') === '' ? null : text;
}

/** True when a mail or phone program would make a link of a part of it, also with look-alike letters or another full stop. */
function hasWebAddress(text: string): boolean {
  if (!text.includes('.') && ASCII.test(text)) return false;
  // Many programs end a link where another script begins: "bad.com" in "bad.comж"
  const latin = onlyAscii(text);
  return IPV4.test(latin) || findsWebAddress(text) || (latin !== text && findsWebAddress(latin));
}

function findsWebAddress(text: string): boolean {
  // Only the text as it stands: not the orders a screen shows a right-to-left text in
  const asItStands = { ...prepareText(text), orders: { fromLeft: [], fromRight: [] } };
  return contactDetails(asItStands, NOTHING_ALLOWED).some((found) => found.kind === 'web_address');
}

/** The text folded, without its accents, and with a space for every character that still isn't ASCII. */
function onlyAscii(text: string): string {
  let out = '';
  for (const char of fold(text)) {
    const codePoint = char.codePointAt(0) as number;
    if (codePoint < 0x80) out += char;
    else if (!inRanges(codePoint, ACCENTS)) out += ' ';
  }
  return out;
}

/**
 * The content's HTML right before a variable, so that the value can't finish what it began: a tag ("<") or a character
 * reference ("&", "&#4").
 */
const shut = (html: string): string => html.replace(/<(\/?)$/, '&lt;$1').replace(/&([#0-9A-Za-z]*)$/, '&amp;$1');

/** How often the pieces of a content are read before its values are given up. */
const MAX_PASSES = 20;

/** A link, as it is or once what the cleaning takes away is gone ("www", a direction mark, "."). */
function holdsLink(text: string): boolean {
  if (SCHEME_OR_WWW.test(text) || SCHEME_OR_WWW.test(text.replace(DIRECTIONS, '').replace(CONTROLS, '')) || hasWebAddress(text)) return true;
  const cleaned = written(text, 'text');
  return cleaned !== text && hasWebAddress(cleaned);
}

/** A value that could end the comment it stands in, alone or with what is next to it: "-->", "--!>", "<!-->" or "<!--->". */
const endsComment = (value: string): boolean => /^[-!]|--|-$/.test(written(value, 'text'));

/** What stands for a variable: its value, else its fallback (`given` is then false), else null. */
interface Resolved {
  text: string | null;
  given: boolean;
}

/** @internal One set of variables and values, for one or several contents. Each value is read and judged once. */
export class Filler {
  readonly #pattern: RegExp;
  readonly #variables = new Map<string, { source: string; kind: 'text' | 'link'; fallback: string | null; value: unknown }>();
  readonly #values: object;
  readonly #resolved = new Map<string, Resolved>();
  readonly #missing = new Set<string>();

  constructor(variables: readonly FillVariable[], values: MessageValues | null | undefined, style: VariableStyle) {
    this.#pattern = variablePattern(style);
    this.#values = typeof values === 'object' && values !== null ? values : {};
    for (const item of variables) {
      const kind = item.kind ?? 'text';
      const source = item.source ?? 'server';
      const fallback = item.fallback ?? null;
      if (typeof item.name !== 'string' || (kind !== 'text' && kind !== 'link') || (source !== 'server' && source !== 'clikgate') || (fallback !== null && typeof fallback !== 'string')) {
        throw localError('invalid_argument', 'Each variable needs a name, and a known source, kind and fallback.', 'variables');
      }
      this.#variables.set(item.name, { source, kind, fallback, value: item.value });
    }
  }

  #value(name: string): Resolved {
    const known = this.#resolved.get(name);
    if (known !== undefined) return known;
    const variable = this.#variables.get(name) as { source: string; kind: 'text' | 'link'; fallback: string | null; value: unknown };
    let given: unknown = variable.value;
    if (variable.source === 'server') given = this.#values instanceof Map ? (this.#values.get(name) as MessageValue) : own(this.#values, name);
    const value = usable(given, variable.kind);
    const resolved = value === null ? this.#fallback(name) : { text: value, given: true };
    this.#resolved.set(name, resolved);
    return resolved;
  }

  #fallback(name: string): Resolved {
    const variable = this.#variables.get(name);
    return { text: variable === undefined || variable.kind === 'link' ? null : variable.fallback, given: false };
  }

  /** The content with its variables filled. What is missing is noted, and left empty. */
  fill(content: string, format: FillFormat): string {
    // Text and names by turns: the names are the odd ones. What is filled in is never read again
    const parts: string[] = [];
    let from = 0;
    for (const match of content.matchAll(this.#pattern)) {
      const name = match[1] as string;
      if (!this.#variables.has(name)) continue;
      const before = content.slice(from, match.index);
      parts.push(format === 'html' ? shut(before) : before, name);
      from = match.index + match[0].length;
    }
    parts.push(content.slice(from));
    const refused = this.#refused(parts, format);
    return parts.map((part, i) => (i % 2 === 0 ? part : this.#put(part, format, refused.has(part)))).join('');
  }

  /**
   * The names whose values can't be used in this content: those that make a link, together or with the text next to them
   * ("bad" and ".com" in `{{a}}{{b}}`), and in HTML those that don't stand in text or a quoted `alt` or `title`, or could end a comment. Their
   * fallbacks take their place in all of it.
   */
  #refused(parts: readonly string[], format: FillFormat): Set<string> {
    const refused = new Set<string>();
    const isGiven = (name: string): boolean => !refused.has(name) && this.#variables.get(name)?.kind === 'text' && this.#value(name).given;
    const names = parts.filter((_, i) => i % 2 === 1);
    if (!names.some(isGiven)) return refused;
    let marked = parts.map((part, i) => (i % 2 === 0 ? part.replace(MARKS, '') : `${MARK}${part}${MARK}`)).join('');
    if (format === 'html') {
      const rest: HtmlRest = { elsewhere: [], comments: [] };
      // `alt` and `title` come first and are left out: each value was judged by itself
      marked = readHtml(marked, rest).texts.at(-1) ?? '';
      const namesIn = (texts: string[]): string[] => texts.flatMap((text) => Array.from(text.matchAll(NAMES), (match) => match[1] as string)).filter(isGiven);
      for (const name of namesIn(rest.elsewhere)) refused.add(name);
      for (const name of namesIn(rest.comments)) if (endsComment(this.#value(name).text ?? '')) refused.add(name);
    }

    const pieces = [...new Set(marked.match(PIECE) ?? [])].filter((piece) => piece.includes(MARK)).map((piece) => piece.split(MARK));
    const holding = new Map<string, Set<number>>();
    pieces.forEach((parts, at) => {
      for (let i = 1; i < parts.length; i += 2) {
        const name = parts[i] as string;
        const places = holding.get(name);
        if (places === undefined) holding.set(name, new Set([at]));
        else places.add(at);
      }
    });
    // In order, then again from the first, until a pass changes nothing; a piece is read again only when a value in it changed
    const due = pieces.map(() => true);
    for (let pass = 1, changed = true; changed; pass += 1) {
      changed = false;
      for (const [at, parts] of pieces.entries()) {
        if (due[at] !== true) continue;
        due[at] = false;
        const given = new Set(parts.filter((part, i) => i % 2 === 1 && isGiven(part)));
        if (given.size === 0 || !holdsLink(parts.map((part, i) => (i % 2 === 0 ? part : this.#shown(part, refused.has(part)))).join(''))) continue;
        for (const name of given) {
          refused.add(name);
          for (const place of holding.get(name) as Set<number>) due[place] = true;
        }
        changed = true;
      }
      if (changed && pass === MAX_PASSES) {
        // A chain this long is nobody's message: no value of the content is used, in an `alt` either
        for (const name of names) if (this.#variables.get(name)?.kind === 'text') refused.add(name);
        break;
      }
    }
    return refused;
  }

  /** A variable as a reader sees it. */
  #shown(name: string, refused: boolean): string {
    if (this.#variables.get(name)?.kind === 'link') return 'https://';
    return written((refused ? this.#fallback(name) : this.#value(name)).text ?? '', 'text');
  }

  /** Every variable by name, each as one line. */
  all(): Record<string, string> {
    const out = Object.create(null) as Record<string, string>;
    for (const name of this.#variables.keys()) out[name] = this.value(name);
    return { ...out };
  }

  /** One variable, as one line. */
  value(name: string): string {
    return this.#put(name, 'line', false);
  }

  #put(name: string, format: FillFormat, refused: boolean): string {
    const { text } = refused ? this.#fallback(name) : this.#value(name);
    if (text === null) {
      this.#missing.add(name);
      return '';
    }
    return written(text, format);
  }

  /** The names whose value is missing, in order of first use. */
  get missing(): string[] {
    return [...this.#missing];
  }
}

/** @internal `messages.fill` with everything given. */
export function fill(content: string, values: MessageValues | null | undefined, variables: readonly FillVariable[], style: VariableStyle, format: FillFormat): string {
  if (typeof content !== 'string') throw localError('invalid_argument', 'The content must be a string.', 'content');
  if (!FORMATS.includes(format)) throw localError('invalid_argument', "Say where the content goes: format 'html', 'text' or 'line'.", 'format');
  if (!isStyle(style)) throw localError('invalid_argument', "The style must be '{{ }}', '{ }', '*| |*' or '% %'.", 'style');
  if (!Array.isArray(variables)) throw localError('invalid_argument', 'variables must be a list.', 'variables');
  const filler = new Filler(variables, values, style);
  const out = filler.fill(content, format);
  if (filler.missing.length > 0) throw new MissingVariablesError(filler.missing);
  return out;
}
