// Filling a message's variables (`messages.fill`). A pure function with one job that must not go wrong: a customer's
// text stays text wherever it is put. No error here holds the content or a value.
import { MissingVariablesError, localError } from '../errors.js';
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
const HOLDS_LINK = /:\/\/|www\./i;

/* eslint-disable no-control-regex */
const DIRECTIONS = /[\u202a-\u202e\u2066-\u2069]/g;
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const CONTROLS_BUT_TAB_AND_LF = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g;
/* eslint-enable no-control-regex */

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
  if (longerThan(text, MAX_TEXT) || HOLDS_LINK.test(text)) return null;
  // What the cleaning takes away must not have hidden a link ("www", a direction mark, ".")
  if (HOLDS_LINK.test(text.replace(DIRECTIONS, '').replace(CONTROLS, ''))) return null;
  return written(text, 'line') === '' ? null : text;
}

/** @internal One set of variables and values, for one or several contents. Each value is read and judged once. */
export class Filler {
  readonly #pattern: RegExp;
  readonly #variables = new Map<string, { source: string; kind: 'text' | 'link'; fallback: string | null; value: unknown }>();
  readonly #values: object;
  readonly #resolved = new Map<string, string | null>();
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

  #value(name: string): string | null {
    const known = this.#resolved.get(name);
    if (known !== undefined) return known;
    const variable = this.#variables.get(name) as { source: string; kind: 'text' | 'link'; fallback: string | null; value: unknown };
    let given: unknown = variable.value;
    if (variable.source === 'server') given = this.#values instanceof Map ? (this.#values.get(name) as MessageValue) : own(this.#values, name);
    const value = usable(given, variable.kind) ?? (variable.kind === 'link' ? null : variable.fallback);
    this.#resolved.set(name, value);
    return value;
  }

  /** The content with its variables filled. What is missing is noted, and left empty. */
  fill(content: string, format: FillFormat): string {
    // A function as the replacement: nothing in a value is read as a pattern, and nothing filled in is read again
    return content.replace(this.#pattern, (whole, name: string) => (this.#variables.has(name) ? this.#put(name, format) : whole));
  }

  /** Every variable by name, each as one line. */
  all(): Record<string, string> {
    const out = Object.create(null) as Record<string, string>;
    for (const name of this.#variables.keys()) out[name] = this.#put(name, 'line');
    return { ...out };
  }

  /** One variable, as one line. */
  value(name: string): string {
    return this.#put(name, 'line');
  }

  #put(name: string, format: FillFormat): string {
    const value = this.#value(name);
    if (value === null) {
      this.#missing.add(name);
      return '';
    }
    return written(value, format);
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
