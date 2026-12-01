// Canonical JSON: the one byte form of every signed document (SPEC.md, "Canonical JSON").
//
// A signed document is signed and delivered as bytes. Whoever makes it writes it with `canonicalize`; the signer
// reads it with `parseCanonical`, which accepts exactly the text `canonicalize` can produce and nothing else, so
// the text a person's rules checked is, byte for byte, the text that gets signed and that the phone later reads.
// The form is a strict profile of RFC 8785 (JCS): every canonical document is also valid JCS output.
import { isWellFormed, utf8, utf8Decode } from './bytes.js';

export type CanonicalValue = null | boolean | number | string | CanonicalValue[] | CanonicalObject;
export interface CanonicalObject {
  [key: string]: CanonicalValue;
}

/** The largest canonical document, in UTF-8 bytes. */
export const MAX_CANONICAL_BYTES = 1_048_576;
/** The deepest nesting of arrays and objects (the top-level value is level 1). */
export const MAX_CANONICAL_DEPTH = 32;
/** The largest integer (and the smallest, negated) a canonical document can hold: 2^53 - 1. */
export const MAX_CANONICAL_INTEGER = 9_007_199_254_740_991;

export type CanonicalErrorCode =
  | 'too_large'
  | 'invalid_unicode'
  | 'too_deep'
  | 'unexpected_character'
  | 'unexpected_end'
  | 'invalid_number'
  | 'invalid_string'
  | 'invalid_key'
  | 'duplicate_key'
  | 'unsorted_keys'
  | 'unsupported_value';

export class CanonicalError extends Error {
  readonly code: CanonicalErrorCode;
  /** Where in the text (UTF-16 code units from the start), or -1 when the error isn't about a position. */
  readonly offset: number;

  constructor(code: CanonicalErrorCode, offset = -1) {
    super(offset >= 0 ? `not canonical JSON: ${code} at ${offset}` : `not canonical JSON: ${code}`);
    this.name = 'CanonicalError';
    this.code = code;
    this.offset = offset;
  }
}

// -?(0|[1-9][0-9]*) with an optional fraction that doesn't end in 0; no exponent, no leading zeros, no plus sign
const NUMBER = /^-?(0|[1-9][0-9]*)(\.[0-9]*[1-9])?$/;

/**
 * True when `literal` is a canonical number: an integer from -(2^53 - 1) to 2^53 - 1, or a decimal with at most 15
 * significant digits whose size is at least 0.000001. "-0" and "-0.0" aren't numbers here.
 */
export function isCanonicalNumber(literal: string): boolean {
  if (!NUMBER.test(literal)) return false;
  const unsigned = literal.startsWith('-') ? literal.slice(1) : literal;
  const point = unsigned.indexOf('.');
  if (point < 0) {
    if (unsigned === '0') return !literal.startsWith('-');
    if (unsigned.length > 16) return false;
    return unsigned.length < 16 || unsigned <= String(MAX_CANONICAL_INTEGER);
  }
  const whole = unsigned.slice(0, point);
  const fraction = unsigned.slice(point + 1);
  if (whole === '0') {
    const zeros = fraction.length - fraction.replace(/^0+/, '').length;
    // 0.000001 is the smallest size: at most five zeros straight after the point
    if (zeros > 5) return false;
    return fraction.length - zeros <= 15;
  }
  return whole.length + fraction.length <= 15;
}

/** The canonical text of a number, or null when it has none (NaN, infinities, -0, too large, too precise). */
export function canonicalNumber(value: number): string | null {
  if (!Number.isFinite(value) || Object.is(value, -0)) return null;
  // For the numbers this profile allows, ECMAScript's own conversion is the canonical text (RFC 8785, 3.2.2.3)
  const literal = String(value);
  return isCanonicalNumber(literal) ? literal : null;
}

function writeString(text: string, key: boolean): string {
  let out = '"';
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (key && unit > 0xd7ff) throw new CanonicalError('invalid_key');
    if (unit === 0x22) out += '\\"';
    else if (unit === 0x5c) out += '\\\\';
    else if (unit === 0x0a) out += '\\n';
    else if (unit === 0x0d) out += '\\r';
    else if (unit === 0x09) out += '\\t';
    else if (unit < 0x20) throw new CanonicalError('invalid_string');
    else out += text[i];
  }
  return `${out}"`;
}

function write(value: unknown, depth: number): string {
  if (value === null) return 'null';
  if (value === true) return 'true';
  if (value === false) return 'false';
  if (typeof value === 'string') {
    if (!isWellFormed(value)) throw new CanonicalError('invalid_unicode');
    return writeString(value, false);
  }
  if (typeof value === 'number') {
    const literal = canonicalNumber(value);
    if (literal === null) throw new CanonicalError('invalid_number');
    return literal;
  }
  if (typeof value !== 'object') throw new CanonicalError('unsupported_value');
  if (depth >= MAX_CANONICAL_DEPTH) throw new CanonicalError('too_deep');
  if (Array.isArray(value)) {
    let out = '[';
    for (let i = 0; i < value.length; i += 1) {
      // A hole in an array is `undefined`, which has no canonical form
      out += (i > 0 ? ',' : '') + write(value[i], depth + 1);
    }
    return `${out}]`;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) throw new CanonicalError('unsupported_value');
  const record = value as Record<string, unknown>;
  // Keys hold no character above U+D7FF, so code unit order, code point order and UTF-8 byte order agree
  const keys = Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let out = '{';
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i] as string;
    if (!isWellFormed(key)) throw new CanonicalError('invalid_unicode');
    out += `${i > 0 ? ',' : ''}${writeString(key, true)}:${write(record[key], depth + 1)}`;
  }
  return `${out}}`;
}

/**
 * The canonical text of a JSON value. Throws {@link CanonicalError} for anything that has no canonical form: a
 * number outside the profile, a control character other than tab, line feed and carriage return, a key with a
 * character above U+D7FF, `undefined`, or nesting deeper than 32.
 */
export function canonicalize(value: unknown): string {
  const text = write(value, 0);
  if (Buffer.byteLength(text, 'utf8') > MAX_CANONICAL_BYTES) throw new CanonicalError('too_large');
  return text;
}

/** {@link canonicalize}, as UTF-8 bytes: what is hashed and signed. */
export function canonicalBytes(value: unknown): Uint8Array {
  return utf8(canonicalize(value));
}

class Parser {
  private at = 0;

  constructor(private readonly text: string) {}

  parse(): CanonicalValue {
    const value = this.value(1);
    if (this.at !== this.text.length) throw new CanonicalError('unexpected_character', this.at);
    return value;
  }

  private value(depth: number): CanonicalValue {
    const char = this.text[this.at];
    if (char === undefined) throw new CanonicalError('unexpected_end', this.at);
    if (char === '{') return this.object(depth);
    if (char === '[') return this.array(depth);
    if (char === '"') return this.string(false);
    if (char === 't') return this.literal('true', true);
    if (char === 'f') return this.literal('false', false);
    if (char === 'n') return this.literal('null', null);
    if (char === '-' || (char >= '0' && char <= '9')) return this.number();
    throw new CanonicalError('unexpected_character', this.at);
  }

  private literal<T extends CanonicalValue>(word: string, value: T): T {
    for (let i = 0; i < word.length; i += 1) {
      const char = this.text[this.at + i];
      if (char === undefined) throw new CanonicalError('unexpected_end', this.at + i);
      if (char !== word[i]) throw new CanonicalError('unexpected_character', this.at + i);
    }
    this.at += word.length;
    return value;
  }

  private number(): number {
    const start = this.at;
    while (this.at < this.text.length) {
      const char = this.text[this.at] as string;
      // Everything a JSON number could contain is taken, so "1e5", "1.50" and "+1" fail as numbers, not as stray text
      if ((char >= '0' && char <= '9') || char === '-' || char === '+' || char === '.' || char === 'e' || char === 'E') this.at += 1;
      else break;
    }
    const literal = this.text.slice(start, this.at);
    if (!isCanonicalNumber(literal)) throw new CanonicalError('invalid_number', start);
    const value = Number(literal);
    // The text is canonical only if it is also what this number is written as
    if (String(value) !== literal) throw new CanonicalError('invalid_number', start);
    return value;
  }

  private string(key: boolean): string {
    const start = this.at;
    this.at += 1;
    let out = '';
    let from = this.at;
    for (;;) {
      if (this.at >= this.text.length) throw new CanonicalError('unexpected_end', this.at);
      const unit = this.text.charCodeAt(this.at);
      if (unit === 0x22) break;
      if (key && unit > 0xd7ff) throw new CanonicalError('invalid_key', start);
      if (unit < 0x20) throw new CanonicalError('invalid_string', this.at);
      if (unit === 0x5c) {
        out += this.text.slice(from, this.at);
        const escape = this.text[this.at + 1];
        if (escape === undefined) throw new CanonicalError('unexpected_end', this.at + 1);
        // The only escapes: the two characters that must be escaped and the three control characters allowed
        if (escape === '"') out += '"';
        else if (escape === '\\') out += '\\';
        else if (escape === 'n') out += '\n';
        else if (escape === 'r') out += '\r';
        else if (escape === 't') out += '\t';
        else throw new CanonicalError('invalid_string', this.at);
        this.at += 2;
        from = this.at;
      } else {
        this.at += 1;
      }
    }
    out += this.text.slice(from, this.at);
    this.at += 1;
    return out;
  }

  private array(depth: number): CanonicalValue[] {
    if (depth > MAX_CANONICAL_DEPTH) throw new CanonicalError('too_deep', this.at);
    this.at += 1;
    const out: CanonicalValue[] = [];
    if (this.text[this.at] === ']') {
      this.at += 1;
      return out;
    }
    for (;;) {
      out.push(this.value(depth + 1));
      const char = this.text[this.at];
      if (char === ',') this.at += 1;
      else if (char === ']') {
        this.at += 1;
        return out;
      } else throw new CanonicalError(char === undefined ? 'unexpected_end' : 'unexpected_character', this.at);
    }
  }

  private object(depth: number): CanonicalObject {
    if (depth > MAX_CANONICAL_DEPTH) throw new CanonicalError('too_deep', this.at);
    this.at += 1;
    // No prototype: a key such as "__proto__" is only ever a key
    const out = Object.create(null) as CanonicalObject;
    if (this.text[this.at] === '}') {
      this.at += 1;
      return out;
    }
    let previous: string | null = null;
    for (;;) {
      const keyAt = this.at;
      const quote = this.text[this.at];
      if (quote === undefined) throw new CanonicalError('unexpected_end', this.at);
      if (quote !== '"') throw new CanonicalError('unexpected_character', this.at);
      const key = this.string(true);
      if (previous !== null) {
        if (key === previous) throw new CanonicalError('duplicate_key', keyAt);
        if (key < previous) throw new CanonicalError('unsorted_keys', keyAt);
      }
      previous = key;
      const colon = this.text[this.at];
      if (colon === undefined) throw new CanonicalError('unexpected_end', this.at);
      if (colon !== ':') throw new CanonicalError('unexpected_character', this.at);
      this.at += 1;
      out[key] = this.value(depth + 1);
      const char = this.text[this.at];
      if (char === ',') this.at += 1;
      else if (char === '}') {
        this.at += 1;
        return out;
      } else throw new CanonicalError(char === undefined ? 'unexpected_end' : 'unexpected_character', this.at);
    }
  }
}

/**
 * Reads canonical JSON, strictly: the result is returned only when `text` is exactly what {@link canonicalize}
 * writes for it. Any other spelling of the same data (whitespace, another key order, a repeated key, `\u` escapes,
 * `1.0`, `1e2`) throws {@link CanonicalError}. Objects come back without a prototype.
 *
 * Bytes are decoded as strict UTF-8 first; a byte order mark is not accepted.
 */
export function parseCanonical(input: string | Uint8Array): CanonicalValue {
  let text: string;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input, 'utf8') > MAX_CANONICAL_BYTES) throw new CanonicalError('too_large');
    if (!isWellFormed(input)) throw new CanonicalError('invalid_unicode');
    text = input;
  } else {
    if (input.length > MAX_CANONICAL_BYTES) throw new CanonicalError('too_large');
    const decoded = utf8Decode(input);
    if (decoded === null) throw new CanonicalError('invalid_unicode');
    text = decoded;
  }
  return new Parser(text).parse();
}

/** True for a value that came out of {@link parseCanonical} as an object (not an array, not null). */
export function isCanonicalObject(value: CanonicalValue | undefined): value is CanonicalObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The keys of an object in canonical order: the order they stand in the text. Anything that walks a document
 * walks it in this order, never in the order a runtime happens to keep keys in (JavaScript lists keys that look
 * like numbers first).
 */
export function keysOf(object: CanonicalObject): string[] {
  return Object.keys(object).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The entries of an object in canonical order. */
export function entriesOf(object: CanonicalObject): Array<[string, CanonicalValue]> {
  return keysOf(object).map((key) => [key, object[key] as CanonicalValue]);
}
