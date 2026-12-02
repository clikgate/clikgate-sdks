// The text rules (SPEC.md, "Text rules"): folding a text so that case, accents, look-alike letters and digits of
// any script compare as one thing, then finding requests for secrets, blocked words and contact details in it.
// Every step is spelt out and uses only the fixed tables of data.ts: nothing here asks the runtime about Unicode
// (no normalisation, no case mapping, no character classes), so every port gives the same answer for the same
// text, on every runtime.
import {
  CAPITALS,
  CLAUSE_ENDS,
  COMMAS,
  CONDITION_REACH,
  CURRENCY_PREFIXES,
  CURRENCY_SIGNS,
  CURRENCY_WORDS,
  DIGIT_LETTERS,
  DIRECTION_MARKS,
  DIRECTION_OVERRIDES,
  EUROPEAN_NUMBERS,
  FOLD_MAP,
  FOLD_REMOVE,
  INNER_SIGNS,
  JOINED_MIDDLE,
  LEFT_TO_RIGHT,
  LEFT_TO_RIGHT_MARK,
  LINE_BREAKS,
  LINE_CONTROLS,
  LINE_ENDS,
  MARKS,
  NEGATION_REACH,
  NONSPACING_MARKS,
  NUMBER_DASHES,
  NUMBER_JOINERS,
  NUMBER_SIGNS,
  OPEN_WORDS,
  PAUSES,
  PLACEHOLDERS,
  PLACEHOLDER_SIGNS,
  PLACEHOLDER_SOFT_SIGNS,
  PLACEHOLDER_VALUES,
  QUESTION_MARKS,
  QUOTES,
  REPORT_REACH,
  REQUEST_GAP,
  REQUEST_LANGUAGES,
  REQUEST_REACH,
  REQUEST_WORDS,
  RIGHT_TO_LEFT,
  RIGHT_TO_LEFT_MARKS,
  SECRET_WORDS,
  SEPARATORS,
  SKELETON,
  SMALL_LETTERS,
  SPACES,
  TOP_LEVEL_DOMAINS,
  UNICODE_TOP_LEVEL_DOMAINS,
  UNSPACED_SCRIPTS,
  VALUE_CONTACT_WORDS,
  VALUE_HELD_WORDS,
  WARNING_REACH,
  WORD_JOINERS,
  inRanges,
} from './data.js';
import { trimSpaces } from './bytes.js';

// FOLDING

const isMark = (codePoint: number): boolean => codePoint >= 0x300 && inRanges(codePoint, MARKS);

function text(codePoints: readonly number[]): string {
  let out = '';
  for (let i = 0; i < codePoints.length; i += 8192) out += String.fromCodePoint(...codePoints.slice(i, i + 8192));
  return out;
}

/**
 * Folds a text for matching, one code point at a time, with the folding table and nothing else:
 * 1. a code point of `FOLD_REMOVE`, or U+007F, is dropped (invisible characters, direction marks, variation
 *    selectors, and the controls a screen draws nothing for);
 * 2. a Hangul syllable comes apart into its letters, by arithmetic;
 * 3. any other code point is replaced by what `FOLD_MAP` gives for it, or kept when it isn't there. The table
 *    takes composed letters apart, reads look-alikes as the Latin letter or digit they stand for, lowercases, and
 *    turns the digits of every script into `0` to `9`;
 * 4. in every run of marks, the marks are put in ascending order, so the order they were typed in doesn't matter.
 *
 * With `apart`, a dropped code point that follows a word character leaves a space: the reading in which two
 * words that an invisible character holds together are two words.
 */
export function fold(value: string, apart = false): string {
  const out: number[] = [];
  for (const char of value) {
    const codePoint = char.codePointAt(0) as number;
    if (codePoint < 0x7f) {
      out.push(codePoint >= 0x41 && codePoint <= 0x5a ? codePoint + 0x20 : codePoint);
    } else if (codePoint === 0x7f || inRanges(codePoint, FOLD_REMOVE)) {
      const last = out[out.length - 1];
      if (apart && last !== undefined && isWordPoint(last)) out.push(0x20);
    } else if (codePoint >= 0xac00 && codePoint <= 0xd7a3) {
      const index = codePoint - 0xac00;
      out.push(0x1100 + Math.floor(index / 588), 0x1161 + Math.floor((index % 588) / 28));
      if (index % 28 !== 0) out.push(0x11a7 + (index % 28));
    } else {
      const mapped = FOLD_MAP.get(codePoint);
      if (mapped === undefined) out.push(codePoint);
      else for (const item of mapped) out.push(item.codePointAt(0) as number);
    }
  }
  for (let i = 0; i < out.length; ) {
    if (!isMark(out[i] as number)) {
      i += 1;
      continue;
    }
    let end = i;
    while (end < out.length && isMark(out[end] as number)) end += 1;
    if (end - i > 1) {
      const sorted = out.slice(i, end).sort((a, b) => a - b);
      for (let j = 0; j < sorted.length; j += 1) out[i + j] = sorted[j] as number;
    }
    i = end;
  }
  return text(out);
}

/** True for a code point that is part of a word in a folded text: `a` to `z`, a digit, or anything from U+0080 that isn't a separator. */
function isWordPoint(codePoint: number): boolean {
  if (codePoint < 0x80) return (codePoint >= 0x61 && codePoint <= 0x7a) || (codePoint >= 0x30 && codePoint <= 0x39);
  return !inRanges(codePoint, SEPARATORS);
}

/**
 * A text with its glued words set apart, before it is folded: a space where a small letter is followed by a
 * capital ("EnterYourPIN"), and on both sides of the last capital of a run of capitals that a small letter
 * follows ("PINcode", "PINCode": the capital may end the first word or start the second). A capital and a small
 * letter are what the tables `CAPITALS` and `SMALL_LETTERS` say, in every script and every style of letter.
 */
export function capitalsApart(value: string): string {
  const chars = Array.from(value);
  const upper = (char: string | undefined): boolean => {
    if (char === undefined) return false;
    const codePoint = char.codePointAt(0) as number;
    return codePoint < 0x80 ? codePoint >= 0x41 && codePoint <= 0x5a : inRanges(codePoint, CAPITALS);
  };
  const lower = (char: string | undefined): boolean => {
    if (char === undefined) return false;
    const codePoint = char.codePointAt(0) as number;
    return codePoint < 0x80 ? codePoint >= 0x61 && codePoint <= 0x7a : inRanges(codePoint, SMALL_LETTERS);
  };
  let out = '';
  for (let i = 0; i < chars.length; i += 1) {
    const char = chars[i] as string;
    const last = upper(char) && upper(chars[i - 1]) && lower(chars[i + 1]);
    if (upper(char) && (lower(chars[i - 1]) || last)) out += ' ';
    out += char;
    if (last) out += ' ';
  }
  return out;
}

/** A folded text without its marks. */
function withoutMarks(folded: string): string {
  let out = '';
  for (const char of folded) {
    if (!isMark(char.codePointAt(0) as number)) out += char;
  }
  return out;
}

/** A word with look-alike signs and digits read as letters (`p1n`, `pln`, `p!n` are all `pin`). */
function skeleton(bare: string): string {
  let out = '';
  for (const char of bare) out += SKELETON[char] ?? char;
  return out;
}

export type TextDirection = 'plain' | 'mixed' | 'refused';

/**
 * What a text does with the order it is shown in (SPEC.md, "The order a screen shows"): `refused` when it holds
 * an embedding, an override or an isolate, or a direction mark and no right-to-left character; `mixed` when it
 * holds a right-to-left character (it is then also read in the orders a screen shows it in); `plain` otherwise.
 */
export function textDirection(value: string): TextDirection {
  let marks = false;
  let rightToLeft = false;
  let controls = false;
  const points = Array.from(value, (char) => char.codePointAt(0) as number);
  for (let i = 0; i < points.length; i += 1) {
    const codePoint = points[i] as number;
    // A carriage return is a line end only with its line feed: by itself screens differ on it
    if (codePoint === 0x0d ? points[i + 1] !== 0x0a : LINE_CONTROLS.includes(codePoint)) controls = true;
    if (codePoint < 0x590) continue;
    if (DIRECTION_OVERRIDES.includes(codePoint)) return 'refused';
    if (DIRECTION_MARKS.includes(codePoint)) marks = true;
    else if (inRanges(codePoint, RIGHT_TO_LEFT)) rightToLeft = true;
  }
  if (rightToLeft) return controls ? 'refused' : 'mixed';
  return marks ? 'refused' : 'plain';
}

// THE ORDER A SCREEN SHOWS

const NEUTRAL = 0;
const LEFT = 1;
const RIGHT = 2;
const DIGIT = 3;
type Kind = typeof NEUTRAL | typeof LEFT | typeof RIGHT | typeof DIGIT;

const kinds = new Map<number, Kind>();

const digitLikes = new Map<number, boolean>();

/** True when the code point is read as digits and nothing else (`7`, a digit of any script, a circled digit). */
function digitLike(codePoint: number): boolean {
  if (codePoint < 0x80) return codePoint >= 0x30 && codePoint <= 0x39;
  const known = digitLikes.get(codePoint);
  if (known !== undefined) return known;
  const folded = fold(String.fromCodePoint(codePoint));
  let digits = folded !== '';
  for (const char of folded) if (char < '0' || char > '9') digits = false;
  digitLikes.set(codePoint, digits);
  return digits;
}

/**
 * How a screen sets one code point: from the left (a letter, or anything that is read as one), from the right
 * (the right-to-left characters), as a digit (which follows what stands before it), or with whatever stands
 * around it (spaces, punctuation and signs).
 */
function kindOf(codePoint: number): Kind {
  if (codePoint < 0x80) {
    if ((codePoint >= 0x41 && codePoint <= 0x5a) || (codePoint >= 0x61 && codePoint <= 0x7a)) return LEFT;
    return codePoint >= 0x30 && codePoint <= 0x39 ? DIGIT : NEUTRAL;
  }
  const known = kinds.get(codePoint);
  if (known !== undefined) return known;
  // By its bidirectional class and by nothing else: what a character is read as says nothing about where a
  // screen puts it
  let kind: Kind = NEUTRAL;
  if (RIGHT_TO_LEFT_MARKS.includes(codePoint) || inRanges(codePoint, RIGHT_TO_LEFT)) kind = RIGHT;
  else if (codePoint === LEFT_TO_RIGHT_MARK || inRanges(codePoint, LEFT_TO_RIGHT)) kind = LEFT;
  else if (inRanges(codePoint, EUROPEAN_NUMBERS)) kind = DIGIT;
  kinds.set(codePoint, kind);
  return kind;
}

interface Segment {
  from: number;
  to: number;
  /** `LEFT` or `RIGHT` for a part, `NEUTRAL` for what stands between two parts or at an end of the line. */
  side: Kind;
}

/**
 * One line cut into its parts (SPEC.md, "The order a screen shows"). Every character has a side: a letter the
 * left, a right-to-left character the right, a digit the side of the last letter or right-to-left character
 * before it (of the first one of the line when none stands before it; the left when the line has none), and a
 * mark the side of what it stands on. A part is a longest run of characters of one side, with what stands between
 * them. What stands between two parts, and at the ends of the line, belongs to neither.
 */
function segmentsOf(line: readonly number[], spans: Uint8Array, offset: number): { segments: Segment[]; first: Kind; parts: number } {
  const sides = new Uint8Array(line.length);
  let first: Kind = NEUTRAL;
  for (let i = 0; i < line.length; i += 1) {
    // A placeholder takes no side: a phone puts something there as a piece of its own
    const kind = spans[offset + i] !== 0 ? NEUTRAL : kindOf(line[i] as number);
    sides[i] = kind;
    if (first === NEUTRAL && (kind === LEFT || kind === RIGHT)) first = kind;
  }
  let last: Kind = first === NEUTRAL ? LEFT : first;
  for (let i = 0; i < line.length; i += 1) {
    const point = line[i] as number;
    if (i > 0 && point >= 0x300 && inRanges(point, NONSPACING_MARKS)) sides[i] = sides[i - 1] as number;
    else if (sides[i] === DIGIT) sides[i] = last;
    else if (sides[i] !== NEUTRAL) last = sides[i] as Kind;
  }
  const segments: Segment[] = [];
  let parts = 0;
  let at = 0;
  while (at < line.length) {
    if (sides[at] === NEUTRAL) {
      let end = at;
      while (end < line.length && sides[end] === NEUTRAL) end += 1;
      segments.push({ from: at, to: end, side: NEUTRAL });
      at = end;
      continue;
    }
    const side = sides[at] as Kind;
    let end = at + 1;
    for (let next = end; next < line.length; next += 1) {
      if (sides[next] === NEUTRAL) continue;
      if (sides[next] !== side) break;
      end = next + 1;
    }
    segments.push({ from: at, to: end, side });
    parts += 1;
    at = end;
  }
  return { segments, first, parts };
}

/**
 * A stretch of a line cut into units: a placeholder whole, and every other character with the marks and the
 * invisible characters that follow it. `spans` marks the placeholders of the stretch (1 for a `{`, 2 for what
 * follows it).
 */
function unitsOf(stretch: readonly number[], spans: Uint8Array): Array<{ points: number[]; placeholder: boolean }> {
  const units: Array<{ points: number[]; placeholder: boolean }> = [];
  for (let i = 0; i < stretch.length; i += 1) {
    const point = stretch[i] as number;
    const tail = units[units.length - 1];
    if (spans[i] === 1) units.push({ points: [point], placeholder: true });
    else if (tail !== undefined && (spans[i] === 2 || (point >= 0x80 && (isMark(point) || inRanges(point, FOLD_REMOVE))))) tail.points.push(point);
    else units.push({ points: [point], placeholder: false });
  }
  return units;
}

/**
 * A right-to-left part as a screen sets it, read from the left: its units in reverse, with every number kept as
 * it is. A number is a run of digits, with any one of `+ - , . / :` that has a digit directly on both sides.
 */
function mirrored(part: readonly number[], spans: Uint8Array): number[] {
  const units = unitsOf(part, spans).map((unit) => {
    const point = unit.points[0] as number;
    return { points: unit.points, digit: !unit.placeholder && digitLike(point), joiner: !unit.placeholder && point < 0x80 && NUMBER_JOINERS.includes(String.fromCodePoint(point)) };
  });
  const atoms: number[][] = [];
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i] as (typeof units)[number];
    const before = units[i - 1];
    const tail = atoms[atoms.length - 1];
    const joins =
      (unit.digit && before !== undefined && (before.digit || (before.joiner && units[i - 2]?.digit === true))) || (unit.joiner && before?.digit === true && units[i + 1]?.digit === true);
    if (joins && tail !== undefined) tail.push(...unit.points);
    else atoms.push([...unit.points]);
  }
  const out: number[] = [];
  for (let i = atoms.length - 1; i >= 0; i -= 1) out.push(...(atoms[i] as number[]));
  return out;
}

/**
 * What stands between two parts of a line that is set from the other side: it runs the other way too, so its
 * units stand in reverse order. That puts a placeholder on the other side of a full stop next to it.
 */
function turnedGap(gap: readonly number[], spans: Uint8Array): number[] {
  const units = unitsOf(gap, spans);
  const out: number[] = [];
  for (let i = units.length - 1; i >= 0; i -= 1) out.push(...(units[i] as (typeof units)[number]).points);
  return out;
}

/** The orders a text with right-to-left characters is read in besides the one it was sent in. */
export interface DisplayOrders {
  /**
   * The text as an eye reads it from the left: with every line set from its first letter or right-to-left
   * character, with every line set from the left, and with every line set from the right. Those that differ.
   */
  readonly fromLeft: readonly string[];
  /** The text as an eye reads it from the right, where that differs from the order it was sent in. */
  readonly fromRight: readonly string[];
}

/**
 * The orders a screen shows a text in (SPEC.md, "The order a screen shows"). A screen sets every line by
 * itself. In a line set from the right, the parts that run from the left stand in reverse order; in a line set
 * from the left, an eye that reads from the right meets the parts in reverse order. What stands between the
 * parts of such a line runs the other way with them. A placeholder (`{`, one of the five names, `}`, as the text
 * was sent) takes no side and stays whole: a phone puts something there as a piece of its own.
 */
export function displayOrders(value: string): DisplayOrders {
  const chars = Array.from(value);
  const points = chars.map((char) => char.codePointAt(0) as number);
  // For each character: 0, or 1 for the `{` of a placeholder and 2 for the rest of it
  const spans = new Uint8Array(points.length);
  for (let i = 0; i < chars.length; i += 1) {
    const found = chars[i] === '{' ? placeholderAt(chars, i) : null;
    if (found === null) continue;
    spans[i] = 1;
    spans.fill(2, i + 1, found.end);
    i = found.end - 1;
  }
  // 0: from the left, each line from its first strong character; 1: every line from the left; 2: every line
  // from the right; 3: from the right, each line from its first strong character; 4: from the right, every line
  // from the left
  const out: number[][] = [[], [], [], [], []];
  let start = 0;
  for (let at = 0; at <= points.length; at += 1) {
    const end = at === points.length || LINE_ENDS.includes(String.fromCodePoint(points[at] as number));
    if (!end) continue;
    const line = points.slice(start, at);
    const { segments, first, parts } = segmentsOf(line, spans, start);
    const piece = (segment: Segment, turn: boolean, mirror: boolean): number[] => {
      const stretch = line.slice(segment.from, segment.to);
      const marked = spans.subarray(start + segment.from, start + segment.to);
      if (segment.side === NEUTRAL) return turn ? turnedGap(stretch, marked) : stretch;
      return mirror && segment.side === RIGHT ? mirrored(stretch, marked) : stretch;
    };
    // A line of one part has nothing to put in another order but what stands around the part. A screen sets a
    // line whose one part runs from the right from the right: what was sent before the part is shown after it
    const alone = parts === 1 && segments.some((segment) => segment.side === RIGHT);
    const write = (target: number[], turn: boolean, mirror: boolean): void => {
      if (turn && (parts >= 2 || (mirror && alone))) for (let i = segments.length - 1; i >= 0; i -= 1) target.push(...piece(segments[i] as Segment, true, mirror));
      else for (const segment of segments) target.push(...piece(segment, false, mirror));
    };
    write(out[0] as number[], first === RIGHT, true);
    write(out[1] as number[], false, true);
    write(out[2] as number[], true, true);
    write(out[3] as number[], first === LEFT, false);
    write(out[4] as number[], true, false);
    if (at < points.length) for (const target of out) target.push(points[at] as number);
    start = at + 1;
  }
  const texts = out.map((item) => text(item));
  const fromLeft: string[] = [];
  for (const item of texts.slice(0, 3)) if (!fromLeft.includes(item)) fromLeft.push(item);
  const fromRight: string[] = [];
  for (const item of texts.slice(3)) if (item !== value && !fromRight.includes(item)) fromRight.push(item);
  return { fromLeft, fromRight };
}

// WORDS

const isAsciiWord = (char: string | undefined): boolean => char !== undefined && ((char >= 'a' && char <= 'z') || (char >= '0' && char <= '9'));
const isDigit = (char: string | undefined): boolean => char !== undefined && char >= '0' && char <= '9';
const isLetter = (char: string | undefined): boolean => char !== undefined && char >= 'a' && char <= 'z';
/** The paragraph separator: a line break for the words of a text, and a sign between the groups of a number. */
const PARAGRAPH = '\u2029';
// What ends a sentence part between two words: directly after the word before (nothing but spaces and line
// breaks between), or after something else; and whether a question mark is among it
const ENDS_DIRECT = 1;
const ENDS_DIRECT_QUESTION = 2;
const ENDS_OTHER = 4;
const ENDS_OTHER_QUESTION = 8;
/** What ends a sentence part after the last word of a cut text, for each cut. */
const TAILS = new WeakMap<readonly Token[], number>();
const isOpenWord = (token: Token | undefined): boolean => token !== undefined && token.placeholder === undefined && OPEN_WORDS.includes(token.bare);

function isWordChar(char: string | undefined): boolean {
  if (char === undefined) return false;
  const codePoint = char.codePointAt(0) as number;
  if (codePoint < 0x80) return isAsciiWord(char);
  return !inRanges(codePoint, SEPARATORS);
}

interface Token {
  /** The word as folded, marks included. */
  raw: string;
  /** The word without its marks. */
  bare: string;
  /** `bare` with look-alike signs and digits read as letters. */
  key: string;
  /** One ASCII letter or digit. */
  single: boolean;
  /** A sentence part ended between the word before and this one. */
  breakBefore: boolean;
  /**
   * What stands between the word before and this one that ends a sentence part (`ENDS_…`): an end with
   * nothing but spaces and line breaks between that word and it, which ends nothing after a word that never
   * ends a sentence, or any other end; each with whether a question mark is among it. Kept so that a way
   * that joins single letters into a word can ask again which ends hold.
   */
  ends: number;
  /** A comma stands between the word before and this one. */
  commaBefore: boolean;
  /** The sentence part this word is in ends with a question mark. */
  question: boolean;
  /** The name of the placeholder this word is: a place a phone fills in, and no word of the text. */
  placeholder?: string;
  /**
   * How many word characters of the text stand before this word (a placeholder counts as one). Two readings of
   * one text cut it into words differently; this says where a word stands whatever the cut.
   */
  offset: number;
  /** How many word characters the word has (a placeholder: one). */
  size: number;
  /**
   * Something that parts what is said stands between the word before and this one, and is no comma and no
   * sentence end: a dash, a bullet, a colon, an ellipsis, a mark that ends nothing, a word that is left out.
   * A request is found across it. An excuse is not carried across it: for the excuses it is a comma.
   */
  pauseBefore: boolean;
  /**
   * The first reading of the same order has no word that starts here with as many characters: this reading
   * made the word (it parted one at a capital, a digit, a sign or an invisible character, or joined single
   * letters into it). A reader may not see it as a word, so it is no word of a strictly compared list.
   */
  cut?: boolean;
}

/** One past the `}` of the placeholder that starts at `at` (`{`, one of the five names, `}`), with its name; else null. */
function placeholderAt(chars: readonly string[], at: number): { end: number; name: string } | null {
  if (chars[at] !== '{') return null;
  for (const name of PLACEHOLDERS) {
    if (chars[at + name.length + 1] !== '}') continue;
    let same = true;
    for (let i = 0; i < name.length && same; i += 1) same = chars[at + 1 + i] === name[i];
    if (same) return { end: at + name.length + 2, name };
  }
  return null;
}

/** True for a word character from U+0080 that isn't a mark: a letter or a digit that folding left in its own script. */
function isForeign(char: string): boolean {
  const codePoint = char.codePointAt(0) as number;
  return codePoint >= 0x80 && !inRanges(codePoint, SEPARATORS) && !isMark(codePoint);
}

/**
 * The words of a folded text, with what stands between them.
 * - A word is a run of ASCII letters and digits and of characters from U+0080 that aren't in `SEPARATORS`.
 * - With `keepSigns`, a run of `@ $ ! |` with an ASCII letter or digit on both sides is part of the word.
 * - A sentence part ends at a character of `CLAUSE_ENDS` that doesn't have a word character directly on both
 *   sides, and at a blank line. One line break is a space.
 * - With `latin` (the Latin reading): a word also ends where an ASCII letter or digit meets a letter of another
 *   script, and a word of one such letter is no word. So a letter of another script that stands between two
 *   words like a hyphen parts them and nothing more.
 * - A placeholder (`{campaign_name}`) is one word, which matches no entry: what a phone puts there is not known.
 * - With `digits`: a word also ends where a letter and a digit meet (`enter0your` is three words).
 * - A character of `PAUSES` (a hyphen, a dash, a bullet) ends a sentence part only as the first character of
 *   its line. A full stop next to another full stop is a pause too. And nothing ends a sentence part directly
 *   after a word of `OPEN_WORDS`, with only spaces and line breaks between: no mark ("Enter your. PIN"), no
 *   pause at the start of a line, no blank line.
 */
function tokens(folded: string, keepSigns: boolean, latin = false, digits = false): Token[] {
  const chars = Array.from(folded);
  const out: Token[] = [];
  let current = '';
  let foreign = false;
  let pendingBreak = false;
  let pendingComma = false;
  let pendingPause = false;
  let ends = 0;
  let clauseStart = 0;
  let lineBreaks = 0;
  // Whether the last character of the word being read that is no mark was a digit
  let digit: boolean | null = null;
  // True until the first character of a line that is no space
  let lineStart = true;
  // True while nothing but spaces has been met since the last word
  let afterWord = false;
  // The word characters met so far, and how many stood before the word being read
  let seen = 0;
  let wordStart = 0;
  const flush = (): void => {
    if (current === '') return;
    const bare = withoutMarks(current);
    let length = 0;
    for (const _ of bare) length += 1;
    if (bare !== '' && !(latin && foreign && length === 1)) {
      if (pendingBreak) clauseStart = out.length;
      out.push({ raw: current, bare, key: skeleton(bare), single: bare.length === 1 && isAsciiWord(bare), breakBefore: pendingBreak && out.length > 0, commaBefore: pendingComma && out.length > 0, question: false, offset: wordStart, size: seen - wordStart, pauseBefore: pendingPause && out.length > 0, ends: out.length > 0 ? ends : 0 });
      pendingBreak = false;
      pendingComma = false;
      pendingPause = false;
      ends = 0;
      afterWord = true;
    } else {
      // A word that is left out stands between its neighbours like a sign
      afterWord = false;
      pendingPause = true;
    }
    current = '';
    digit = null;
  };
  for (let i = 0; i < chars.length; i += 1) {
    const char = chars[i] as string;
    const filled = char === '{' ? placeholderAt(chars, i) : null;
    if (filled !== null) {
      flush();
      const word = `{${filled.name}}`;
      if (pendingBreak) clauseStart = out.length;
      out.push({ raw: word, bare: word, key: word, single: false, breakBefore: pendingBreak && out.length > 0, commaBefore: pendingComma && out.length > 0, question: false, placeholder: filled.name, offset: seen, size: 1, pauseBefore: pendingPause && out.length > 0, ends: out.length > 0 ? ends : 0 });
      seen += 1;
      pendingBreak = false;
      pendingComma = false;
      pendingPause = false;
      ends = 0;
      lineBreaks = 0;
      lineStart = false;
      afterWord = false;
      i = filled.end - 1;
      continue;
    }
    if (isWordChar(char)) {
      if (latin && !isMark(char.codePointAt(0) as number)) {
        const other = isForeign(char);
        if (current !== '' && other !== foreign) flush();
        foreign = other;
      }
      if (digits && !isMark(char.codePointAt(0) as number)) {
        // A letter after a digit, or a digit after a letter, starts a new word
        const now = isDigit(char);
        if (current !== '' && digit !== null && digit !== now) flush();
        digit = now;
      }
      if (current === '') wordStart = seen;
      seen += 1;
      current += char;
      lineBreaks = 0;
      lineStart = false;
      continue;
    }
    if (keepSigns && INNER_SIGNS.includes(char) && isAsciiWord(chars[i - 1])) {
      let end = i;
      while (chars[end] !== undefined && INNER_SIGNS.includes(chars[end] as string)) end += 1;
      if (isAsciiWord(chars[end])) {
        current += chars.slice(i, end).join('');
        i = end - 1;
        continue;
      }
    }
    flush();
    // The last word is one that never ends a sentence, and nothing but spaces and line breaks came after it
    const direct = afterWord;
    const open = direct && isOpenWord(out[out.length - 1]);
    if (LINE_BREAKS.includes(char)) {
      // A carriage return and its line feed are one line break
      if (!(char === '\n' && chars[i - 1] === '\r')) lineBreaks += 1;
      if (lineBreaks >= 2) ends |= direct ? ENDS_DIRECT : ENDS_OTHER;
      if (lineBreaks >= 2 && !open) pendingBreak = true;
      // One line break is a space for a request ("Enter your", new line, "PIN"), and parts what is said for an excuse
      pendingPause = true;
      lineStart = true;
      continue;
    }
    if (SPACES.includes(char)) continue;
    lineBreaks = 0;
    afterWord = false;
    const between = isWordChar(chars[i - 1]) && isWordChar(chars[i + 1]);
    if (PAUSES.includes(char)) {
      // A hyphen, a dash or a bullet starts an item of a list at the start of a line, and is a pause anywhere else
      if (lineStart) ends |= direct ? ENDS_DIRECT : ENDS_OTHER;
      if (lineStart && !open) pendingBreak = true;
      // Between two words that it does not join ("re-enter"), it parts what is said
      if (!between) pendingPause = true;
      lineStart = false;
      continue;
    }
    lineStart = false;
    const ellipsis = char === '.' && (chars[i - 1] === '.' || chars[i + 1] === '.');
    // Directly between two word characters a mark ends nothing (`3.5`, `your.pin`)
    const ending = CLAUSE_ENDS.includes(char) && !between && !ellipsis;
    if (ending) ends |= (direct ? ENDS_DIRECT : ENDS_OTHER) | (QUESTION_MARKS.includes(char) ? (direct ? ENDS_DIRECT_QUESTION : ENDS_OTHER_QUESTION) : 0);
    if (ending && !open) {
      pendingBreak = true;
      if (QUESTION_MARKS.includes(char)) for (let j = clauseStart; j < out.length; j += 1) (out[j] as Token).question = true;
    } else if (COMMAS.includes(char)) {
      pendingComma = true;
    } else if (!QUOTES.includes(char) && !(between && WORD_JOINERS.includes(char))) {
      // Anything else that stands between two words parts what is said: a mark that ends nothing, a colon, a
      // bracket, a symbol. A request is read across it, an excuse is not. A quotation mark parts nothing, and
      // neither does a colon or a slash inside a word (`12:30`, `and/or`)
      pendingPause = true;
    }
  }
  flush();
  TAILS.set(out, ends);
  return out;
}

/**
 * Says again where the sentence parts of a way end, from what stands between its words: for a way whose words
 * are not the ones the text was cut into. The word before a sentence end is the word of the way that is read:
 * `y.o.u.r.` joined of its letters is `your`, after which nothing ends a sentence part.
 */
function settle(stream: Token[], tail: number): void {
  let start = 0;
  const asked = (from: number, to: number): void => {
    for (let j = from; j < to; j += 1) (stream[j] as Token).question = true;
  };
  for (let i = 0; i < stream.length; i += 1) {
    const token = stream[i] as Token;
    token.question = false;
    if (i === 0) {
      token.breakBefore = false;
      continue;
    }
    const open = isOpenWord(stream[i - 1]);
    // An end directly after a word that never ends a sentence ends nothing, and parts what is said
    if ((token.ends & ENDS_DIRECT) !== 0 && open) token.pauseBefore = true;
    token.breakBefore = (token.ends & ENDS_OTHER) !== 0 || ((token.ends & ENDS_DIRECT) !== 0 && !open);
    if (!token.breakBefore) continue;
    if ((token.ends & ENDS_OTHER_QUESTION) !== 0 || ((token.ends & ENDS_DIRECT_QUESTION) !== 0 && !open)) asked(start, i);
    start = i;
  }
  if ((tail & ENDS_OTHER_QUESTION) !== 0 || ((tail & ENDS_DIRECT_QUESTION) !== 0 && !isOpenWord(stream[stream.length - 1]))) asked(start, stream.length);
}

/** The same words with every run of two or more single-character words joined into one (`p i n`, `o.t.p`). */
function joinedSingles(plain: readonly Token[]): Token[] | null {
  const out: Token[] = [];
  let run: Token[] = [];
  let joined = false;
  const flush = (): void => {
    const first = run[0];
    if (first !== undefined && run.length >= 2) {
      const bare = run.map((token) => token.bare).join('');
      const last = run[run.length - 1] as Token;
      out.push({ ...first, raw: run.map((token) => token.raw).join(''), bare, key: skeleton(bare), single: false, size: last.offset + last.size - first.offset });
      joined = true;
    } else for (const token of run) out.push({ ...token });
    run = [];
  };
  for (const token of plain) {
    if (token.single) run.push(token);
    else {
      flush();
      out.push({ ...token });
    }
  }
  flush();
  if (!joined) return null;
  // The words of this way are its own: which sentence ends hold is asked of them
  const tail = TAILS.get(plain) ?? 0;
  settle(out, tail);
  TAILS.set(out, tail);
  return out;
}

/** The readings of one folded text: with the signs inside words kept and as separators, each with single characters joined. */
function readingsOf(folded: string, latin: boolean, into: Token[][]): void {
  const kept = tokens(folded, true, latin);
  const base: Token[][] = [kept];
  let signs = false;
  let lettersAndDigits = false;
  for (const token of kept) {
    for (const sign of INNER_SIGNS) {
      if (token.raw.includes(sign)) signs = true;
    }
    if (token.placeholder === undefined && /[0-9]/.test(token.bare) && /[^0-9]/.test(token.bare)) lettersAndDigits = true;
  }
  if (signs) base.push(tokens(folded, false, latin));
  // A word of letters and digits is also read with a word ending wherever the two meet ("enter0your")
  if (lettersAndDigits) base.push(tokens(folded, false, latin, true));
  for (const stream of base) {
    into.push(stream);
    const joined = joinedSingles(stream);
    if (joined !== null) into.push(joined);
  }
}

/** True when a folded text holds a letter or a digit of a script other than the Latin one. */
function hasForeign(folded: string): boolean {
  for (const char of folded) if (char >= '\u0080' && isForeign(char)) return true;
  return false;
}

/**
 * Every way a text's words are read (SPEC.md, "Readings"):
 * - as the text was sent: with `@ $ ! |` between letters as letters, and as separators when that differs; each
 *   of those with runs of single characters joined, when there are any;
 * - the same in the Latin reading, for a text that holds a letter of another script;
 * - for a text with right-to-left characters, the same for every order a screen shows it in: the orders an eye
 *   reads from the left in the Latin reading, the orders an eye reads from the right in full.
 */
function streamsOf(prepared: PreparedText): Token[][] {
  if (prepared.streams !== null) return prepared.streams as Token[][];
  const streams: Token[][] = [];
  // Which order of the text each reading reads: the same words stand at the same place in every reading of one order
  const families: string[] = [];
  const read = (folded: string, latin: boolean, family: string): void => {
    readingsOf(folded, latin, streams);
    while (families.length < streams.length) families.push(family);
  };
  const mixed = prepared.direction === 'mixed';
  const texts: Array<{ folded: string; orders: DisplayOrders | null }> = [{ folded: prepared.folded, orders: mixed ? ordersOf(prepared) : null }];
  // The same text with its glued words set apart: at a capital, and where an invisible character stands
  const apart = capitalsApart(prepared.value);
  const foldedApart = fold(apart, true);
  if (foldedApart !== prepared.folded) texts.push({ folded: foldedApart, orders: mixed ? foldedOrders(apart, true) : null });
  for (const item of texts) {
    read(item.folded, false, 'sent');
    if (item.orders !== null) {
      item.orders.fromLeft.forEach((folded, index) => read(folded, true, `left ${index}`));
      item.orders.fromRight.forEach((folded, index) => read(folded, false, `right ${index}`));
    } else if (hasForeign(item.folded)) {
      read(item.folded, true, 'sent');
    }
  }
  // The first reading of each order says which words a reader sees: a word of a later reading that it doesn't
  // cut the same way was made by that reading
  const firsts = new Map<string, number>();
  const cuts = new Map<string, Set<string>>();
  streams.forEach((stream, index) => {
    const family = families[index] as string;
    let seen = cuts.get(family);
    if (seen === undefined) {
      seen = new Set<string>();
      for (const token of stream) seen.add(`${token.offset}:${token.size}`);
      cuts.set(family, seen);
      firsts.set(family, index);
      return;
    }
    for (const token of stream) if (!seen.has(`${token.offset}:${token.size}`)) token.cut = true;
  });
  prepared.streams = streams;
  prepared.families = families;
  prepared.firsts = firsts;
  return streams;
}

/** The orders a screen shows a text in, each folded. */
function foldedOrders(value: string, apart: boolean): DisplayOrders {
  const orders = displayOrders(value);
  return { fromLeft: orders.fromLeft.map((item) => fold(item, apart)), fromRight: orders.fromRight.map((item) => fold(item, apart)) };
}

/** The orders a screen shows a text in, each folded. Empty for a text without right-to-left characters. */
function ordersOf(prepared: PreparedText): DisplayOrders {
  if (prepared.orders === null) {
    prepared.orders = prepared.direction === 'mixed' ? foldedOrders(prepared.value, false) : { fromLeft: [], fromRight: [] };
  }
  return prepared.orders;
}

/** A text folded once, for the three rules that look at it. */
export interface PreparedText {
  readonly value: string;
  readonly folded: string;
  readonly direction: TextDirection;
  /** The number of code points of the folded text. */
  readonly foldedLength: number;
  /** @internal */
  streams: unknown[] | null;
  /** @internal */
  families: string[];
  /** @internal */
  firsts: Map<string, number>;
  /** @internal */
  orders: DisplayOrders | null;
}

export function prepareText(value: string): PreparedText {
  const folded = fold(value);
  let foldedLength = 0;
  for (const _ of folded) foldedLength += 1;
  return { value, folded, direction: textDirection(value), foldedLength, streams: null, families: [], firsts: new Map(), orders: null };
}

const prepared = (value: string | PreparedText): PreparedText => (typeof value === 'string' ? prepareText(value) : value);

// LIST ENTRIES

type EntryKind = 'loose' | 'exact' | 'unspaced';

interface Entry {
  /** The entry as it was written (reported in refusals), without a leading `=` and without the spaces and tabs at its ends. */
  written: string;
  kind: EntryKind;
  /** The entry's words as folded, marks included (what an exact entry is compared by). */
  raws: string[];
  /** The same without marks (what an excuse word is compared by). */
  bares: string[];
  /** The same with look-alikes read as letters (what a request, secret or blocked word is compared by). */
  keys: string[];
  /** For `unspaced` entries: the entry's words run together, without marks. */
  run: string;
}

/**
 * Prepares a list entry. Written with a leading `=` it is `exact`; in a script written without spaces,
 * `unspaced`; otherwise `loose`.
 */
function entry(written: string): Entry | null {
  const exact = written.startsWith('=');
  const shown = trimSpaces(exact ? written.slice(1) : written);
  const folded = fold(shown);
  const words = tokens(folded, true);
  if (words.length === 0) return null;
  const raws = words.map((token) => token.raw);
  const bares = words.map((token) => token.bare);
  const keys = words.map((token) => token.key);
  if (exact) return { written: shown, kind: 'exact', raws, bares, keys, run: '' };
  if (Array.from(folded).some((char) => inRanges(char.codePointAt(0) as number, UNSPACED_SCRIPTS))) return { written: shown, kind: 'unspaced', raws, bares, keys, run: bares.join('') };
  return { written: shown, kind: 'loose', raws, bares, keys, run: '' };
}

function entries(items: readonly string[]): Entry[] {
  const seen = new Set<string>();
  const out: Entry[] = [];
  for (const item of items) {
    const prepared = entry(item);
    if (prepared === null) continue;
    const key = `${prepared.kind}:${(prepared.kind === 'exact' ? prepared.raws : prepared.keys).join(' ')}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(prepared);
    }
  }
  return out;
}

/** True for a placeholder whose value may be any few words (a name), as opposed to an amount or the app's own count. */
const anyWords = (token: Token): boolean => token.placeholder !== undefined && PLACEHOLDER_VALUES[token.placeholder]?.words === true;

const plural = (key: string, want: string): boolean => key.length > want.length && key.startsWith(want) && (key.length === want.length + 1 ? key.endsWith('s') : key.length === want.length + 2 && key.endsWith('es'));

/**
 * One past the last word when the words of an entry stand at `at`, inside one sentence part; else -1.
 * A loose word matches a text word with the same letters once marks are set aside and look-alikes are read as
 * letters; it may also be two neighbouring text words run together (`pass word`), or three when the middle one
 * is short (`pass wo rd`). With `noun`, a final `s` or `es` on the text word is allowed. An exact word matches
 * only itself, marks included.
 */
function wordsEnd(stream: readonly Token[], at: number, item: Pick<Entry, 'kind' | 'raws' | 'keys'>, noun: boolean, index = 0): number {
  if (index === item.keys.length) return at;
  const token = stream[at];
  if (token === undefined || (index > 0 && token.breakBefore)) return -1;
  // A placeholder whose value may be any words stands for any one word of an entry of several words: what a
  // phone puts there may be the word that is missing ("Enter your {campaign_name} code")
  if (token.placeholder !== undefined) return item.keys.length >= 2 && anyWords(token) ? wordsEnd(stream, at + 1, item, noun, index + 1) : -1;
  if (item.kind === 'exact') return token.raw === item.raws[index] ? wordsEnd(stream, at + 1, item, noun, index + 1) : -1;
  const want = item.keys[index] as string;
  if (token.key === want || (noun && plural(token.key, want))) {
    const end = wordsEnd(stream, at + 1, item, noun, index + 1);
    if (end >= 0) return end;
  }
  const next = stream[at + 1];
  if (next !== undefined && !next.breakBefore && !next.commaBefore && next.placeholder === undefined) {
    const key = token.key + next.key;
    if (key === want || (noun && plural(key, want))) {
      const end = wordsEnd(stream, at + 2, item, noun, index + 1);
      if (end >= 0) return end;
    }
    // Three neighbouring words, when the middle one is short: "pass wo rd"
    const third = joinsThree(stream, at) ? (stream[at + 2] as Token) : undefined;
    if (third !== undefined) {
      const three = key + third.key;
      if (three === want || (noun && plural(three, want))) return wordsEnd(stream, at + 3, item, noun, index + 1);
    }
  }
  return -1;
}

/** True when the words at `at`, `at + 1` and `at + 2` may be read as one: no sentence end, comma or placeholder between or among them, and a middle word of at most `JOINED_MIDDLE` characters. */
function joinsThree(stream: readonly Token[], at: number): boolean {
  const middle = stream[at + 1];
  const last = stream[at + 2];
  if (middle === undefined || last === undefined || last.breakBefore || last.commaBefore || last.placeholder !== undefined) return false;
  let length = 0;
  for (const _ of middle.bare) length += 1;
  return length <= JOINED_MIDDLE;
}

/** Entries by their first word, so a text is walked once whatever the length of the list. */
class Index<T extends { kind: EntryKind; raws: string[]; keys: string[] }> {
  private readonly loose = new Map<string, T[]>();
  private readonly exact = new Map<string, T[]>();
  private readonly order = new Map<T, number>();
  /** The entries of several words, in the order of the list: what a placeholder may be the first word of. */
  private readonly several: T[] = [];
  readonly size: number;

  constructor(items: readonly T[]) {
    this.size = items.length;
    for (const item of items) {
      this.order.set(item, this.order.size);
      if (item.keys.length >= 2) this.several.push(item);
      const map = item.kind === 'exact' ? this.exact : this.loose;
      const first = (item.kind === 'exact' ? item.raws[0] : item.keys[0]) as string;
      const list = map.get(first);
      if (list === undefined) map.set(first, [item]);
      else list.push(item);
    }
  }

  /** The entries that could start at `at`, in the order of the list. */
  candidates(stream: readonly Token[], at: number, noun: boolean): T[] {
    const token = stream[at] as Token;
    if (token.placeholder !== undefined) return anyWords(token) ? this.several : [];
    const out: T[] = [];
    const add = (list: T[] | undefined): void => {
      if (list === undefined) return;
      for (const item of list) if (!out.includes(item)) out.push(item);
    };
    add(this.exact.get(token.raw));
    const keys = [token.key];
    const next = stream[at + 1];
    if (next !== undefined && !next.breakBefore && !next.commaBefore && next.placeholder === undefined) {
      keys.push(token.key + next.key);
      if (joinsThree(stream, at)) keys.push(token.key + next.key + (stream[at + 2] as Token).key);
    }
    for (const key of keys) {
      add(this.loose.get(key));
      if (noun && key.endsWith('s')) {
        add(this.loose.get(key.slice(0, -1)));
        if (key.endsWith('es')) add(this.loose.get(key.slice(0, -2)));
      }
    }
    return out.length < 2 ? out : out.sort((a, b) => (this.order.get(a) as number) - (this.order.get(b) as number));
  }
}

/**
 * Single words compared strictly: a plain entry by the word without its marks, an exact one marks and all. These
 * lists hold single words; an entry of several words has no meaning in them and is left out.
 */
class WordSet {
  private readonly bares = new Set<string>();
  private readonly raws = new Set<string>();

  constructor(items: readonly string[]) {
    for (const item of entries(items)) {
      if (item.kind === 'unspaced' || item.bares.length !== 1) continue;
      if (item.kind === 'exact') this.raws.add(item.raws[0] as string);
      else this.bares.add(item.bares[0] as string);
    }
  }

  has(token: Token | undefined): boolean {
    return token !== undefined && token.cut !== true && (this.bares.has(token.bare) || this.raws.has(token.raw));
  }
}

/** True when the words of a strictly compared entry stand at `at`, inside one sentence part. A word that the reading made is none of them. */
function strictAt(stream: readonly Token[], at: number, item: Entry): boolean {
  if (at < 0 || at + item.bares.length > stream.length) return false;
  for (let j = 0; j < item.bares.length; j += 1) {
    const token = stream[at + j] as Token;
    if (token.cut === true || (j > 0 && token.breakBefore)) return false;
    if (item.kind === 'exact' ? token.raw !== item.raws[j] : token.bare !== item.bares[j]) return false;
  }
  return true;
}

// BLOCKED WORDS AND ALLOWED PHRASES

/** A prepared word list: built once from the rules, used for every text. */
export interface WordList {
  readonly blocked: Index<Entry>;
  readonly blockedOrder: readonly Entry[];
  /** Allowed phrases are compared strictly: with or without accents, never through look-alikes. */
  readonly allowed: readonly Entry[];
}

export function wordList(blocked: readonly string[], allowedPhrases: readonly string[]): WordList {
  const list = entries(blocked);
  return { blocked: new Index(list.filter((item) => item.kind !== 'unspaced')), blockedOrder: list, allowed: entries(allowedPhrases) };
}

/**
 * Where the allowed phrases stand in the first reading of an order: for each match, the place of its first
 * character and the place after its last. Allowed phrases are looked for in that reading and in no other: it
 * is the one that cuts the text where a reader sees it cut.
 */
function allowedPlaces(stream: readonly Token[], list: WordList): Array<[number, number]> {
  const covered: Array<[number, number]> = [];
  for (const phrase of list.allowed) {
    if (phrase.kind === 'unspaced') continue;
    for (let i = 0; i + phrase.bares.length <= stream.length; i += 1) {
      if (!strictAt(stream, i, phrase)) continue;
      const last = stream[i + phrase.bares.length - 1] as Token;
      covered.push([(stream[i] as Token).offset, last.offset + last.size]);
    }
  }
  return covered;
}

/** The allowed places of each order of a text, made when first asked for. */
function placesOf(text: PreparedText, streams: readonly Token[][], list: WordList): (family: string) => Array<[number, number]> {
  const made = new Map<string, Array<[number, number]>>();
  return (family) => {
    let places = made.get(family);
    if (places === undefined) {
      places = allowedPlaces(streams[text.firsts.get(family) as number] as Token[], list);
      made.set(family, places);
    }
    return places;
  };
}

/** True when the words from `from` up to `to` of a reading stand inside one match of an allowed phrase. */
const inside = (stream: readonly Token[], from: number, to: number, covered: ReadonlyArray<[number, number]>): boolean => {
  if (covered.length === 0 || to <= from) return false;
  const last = stream[to - 1] as Token;
  const low = (stream[from] as Token).offset;
  const high = last.offset + last.size;
  return covered.some(([start, end]) => low >= start && high <= end);
};

/**
 * The blocked words in a text, as they are written in the list, in the list's order. An occurrence that lies
 * inside an allowed phrase doesn't count; any other occurrence of the same word still does.
 */
export function blockedWords(value: string | PreparedText, list: WordList): string[] {
  if (list.blockedOrder.length === 0) return [];
  const text = prepared(value);
  const streams = streamsOf(text);
  // An occurrence counts unless its words stand inside an allowed phrase of the first reading of its order
  const places = placesOf(text, streams, list);
  const hit = new Set<Entry>();
  streams.forEach((stream, index) => {
    const covered = places(text.families[index] as string);
    for (let at = 0; at < stream.length; at += 1) {
      for (const item of list.blocked.candidates(stream, at, true)) {
        if (hit.has(item)) continue;
        const end = wordsEnd(stream, at, item, true);
        if (end >= 0 && !inside(stream, at, end, covered)) hit.add(item);
      }
    }
  });
  // For scripts written without spaces: the text's words run together, with allowed phrases cut out of it
  const unspaced = list.blockedOrder.filter((item) => item.kind === 'unspaced');
  if (unspaced.length > 0) {
    let run = (streams[0] as Token[]).map((token) => token.bare).join('');
    for (const phrase of list.allowed) {
      if (phrase.kind === 'unspaced' && phrase.run !== '') run = run.split(phrase.run).join(' ');
    }
    for (const item of unspaced) if (run.includes(item.run)) hit.add(item);
  }
  return list.blockedOrder.filter((item) => hit.has(item)).map((item) => item.written);
}

// REQUESTS FOR SECRETS

/** A request entry: one or more runs of words; `...` between runs stands for up to `REQUEST_GAP` other words. */
interface Pattern {
  written: string;
  kind: EntryKind;
  raws: string[];
  keys: string[];
  parts: Entry[];
  /** The number of words, for choosing the longest entry that starts at a word. */
  words: number;
}

function pattern(written: string): Pattern | null {
  const exact = written.startsWith('=');
  const pieces = (exact ? written.slice(1) : written).split('...').map((piece) => entry(`${exact ? '=' : ''}${trimSpaces(piece)}`));
  if (pieces.length === 0 || pieces.some((piece) => piece === null || piece.kind === 'unspaced')) return null;
  const parts = pieces as Entry[];
  const first = parts[0] as Entry;
  return { written: trimSpaces(exact ? written.slice(1) : written), kind: first.kind, raws: first.raws, keys: first.keys, parts, words: parts.reduce((sum, part) => sum + part.keys.length, 0) };
}

/** The words `from` up to `to` of a reading. */
type Span = readonly [from: number, to: number];

/**
 * One past the last word of `item` when it stands at `at`, else -1. `pieces` is given where each piece of the
 * entry stands: the words between two pieces are no words of the entry.
 */
function patternEnd(stream: readonly Token[], item: Pattern, at: number, pieces: Span[] = []): number {
  let end = at;
  for (let index = 0; index < item.parts.length; index += 1) {
    const part = item.parts[index] as Entry;
    let found = -1;
    for (let gap = 0; gap <= (index === 0 ? 0 : REQUEST_GAP); gap += 1) {
      const start = end + gap;
      if (index > 0 && (stream[start]?.breakBefore ?? true)) break;
      const partEnd = wordsEnd(stream, start, part, false);
      if (partEnd >= 0) {
        found = partEnd;
        pieces.push([start, partEnd]);
        break;
      }
    }
    if (found < 0) return -1;
    end = found;
  }
  return end;
}

interface RequestGroup {
  requests: Index<Pattern>;
  after: Index<Entry>;
  own: WordSet;
  secondPerson: WordSet;
  subordinators: WordSet;
  openers: WordSet;
  negations: Entry[];
  subjectNegations: Entry[];
  prepositions: WordSet;
  determiners: WordSet;
  pronouns: WordSet;
  auxiliaries: WordSet;
  linked: WordSet;
  particles: WordSet;
  conjunctions: WordSet;
  softeners: WordSet;
  emphasis: WordSet;
  voidBefore: WordSet;
  conditions: Entry[];
  ask: WordSet;
  objects: WordSet;
  to: WordSet;
  askingForms: WordSet;
  announcing: WordSet;
  hostile: WordSet;
  neutral: WordSet;
  warnings: Entry[];
  cautions: WordSet;
  reaching: WordSet;
  posing: Entry[];
  thirdPerson: WordSet;
  demonstratives: WordSet;
  relatives: WordSet;
  verdicts: WordSet;
  being: WordSet;
  articles: WordSet;
  refusals: WordSet;
  firstPerson: WordSet;
  /**
   * This language's own words that are written with a mark and would otherwise read as a secret word without it
   * (Yoruba `pín`, "share"): after one of this language's request words such a word is itself, not the secret.
   */
  ownMarked: Set<string>;
}

/** The prepared rule against requests for secrets: built once from the settings, used for every text. */
export interface SecretRequestRules {
  readonly groups: readonly RequestGroup[];
  readonly secrets: Index<Entry>;
}

/**
 * Prepares the rule. `languages` choose the built-in lists; `extraSecrets` and `extraRequests` are the
 * organisation's own additions (request words are added to every chosen language). No language: the rule is off.
 */
export function secretRequestRules(languages: readonly string[], extraSecrets: readonly string[] = [], extraRequests: readonly string[] = []): SecretRequestRules {
  const groups: RequestGroup[] = [];
  const secretWords: string[] = [...(SECRET_WORDS.all ?? [])];
  for (const language of languages) {
    const words = REQUEST_WORDS[language];
    if (words === undefined) continue;
    secretWords.push(...(SECRET_WORDS[language] ?? []));
    const requests = [...words.requests, ...extraRequests].map(pattern).filter((item): item is Pattern => item !== null);
    const ownMarked = new Set<string>();
    for (const list of [words.requests, words.after, words.negations, words.auxiliaries, words.linked, words.conjunctions, words.softeners, words.conditions]) {
      for (const item of entries(list)) {
        if (item.kind === 'exact' && item.raws.length === 1 && item.raws[0] !== item.bares[0]) ownMarked.add(item.raws[0] as string);
      }
    }
    const several = (list: readonly string[]): Entry[] => entries(list).filter((item) => item.kind !== 'unspaced');
    groups.push({
      requests: new Index(requests),
      after: new Index(several(words.after)),
      own: new WordSet(words.own),
      secondPerson: new WordSet(words.secondPerson),
      subordinators: new WordSet(words.subordinators),
      openers: new WordSet(words.openers),
      negations: several(words.negations),
      subjectNegations: several(words.subjectNegations),
      prepositions: new WordSet(words.prepositions),
      determiners: new WordSet(words.determiners),
      pronouns: new WordSet(words.pronouns),
      auxiliaries: new WordSet(words.auxiliaries),
      linked: new WordSet(words.linked),
      particles: new WordSet(words.particles),
      conjunctions: new WordSet(words.conjunctions),
      softeners: new WordSet(words.softeners),
      emphasis: new WordSet(words.emphasis),
      voidBefore: new WordSet(words.voidBefore),
      conditions: several(words.conditions),
      ask: new WordSet(words.ask),
      objects: new WordSet(words.objects),
      to: new WordSet(words.to),
      askingForms: new WordSet(words.askingForms),
      announcing: new WordSet(words.announcing),
      hostile: new WordSet(words.hostile),
      neutral: new WordSet(words.neutral),
      warnings: several(words.warnings),
      cautions: new WordSet(words.cautions),
      reaching: new WordSet(words.reaching),
      posing: several(words.posing),
      thirdPerson: new WordSet(words.thirdPerson),
      demonstratives: new WordSet(words.demonstratives),
      relatives: new WordSet(words.relatives),
      verdicts: new WordSet(words.verdicts),
      being: new WordSet(words.being),
      articles: new WordSet(words.articles),
      refusals: new WordSet(words.refusals),
      firstPerson: new WordSet(words.firstPerson),
      ownMarked,
    });
  }
  return { groups, secrets: new Index(groups.length === 0 ? [] : entries([...secretWords, ...extraSecrets]).filter((item) => item.kind !== 'unspaced')) };
}

/**
 * The request entries of one group as they stand in one reading: for each word, one past the last word of the
 * longest request entry that starts there (0: none), and for each word that such an entry ends on, where the
 * entry starts (-1: none; the longest entry when several end there).
 */
interface Requests {
  ends: Int32Array;
  startOf: Int32Array;
  entries: Array<Pattern | null>;
  /** For each word that an entry starts at: where the pieces of that entry stand. */
  pieces: Array<Span[] | null>;
}

function requestsOf(group: RequestGroup, stream: readonly Token[]): Requests {
  const ends = new Int32Array(stream.length);
  const startOf = new Int32Array(stream.length).fill(-1);
  const found: Array<Pattern | null> = new Array<Pattern | null>(stream.length).fill(null);
  const pieces: Array<Span[] | null> = new Array<Span[] | null>(stream.length).fill(null);
  for (let at = 0; at < stream.length; at += 1) {
    let best: Pattern | null = null;
    let bestEnd = -1;
    let bestPieces: Span[] = [];
    for (const request of group.requests.candidates(stream, at, false)) {
      const stands: Span[] = [];
      const end = patternEnd(stream, request, at, stands);
      if (end >= 0 && (best === null || request.words > best.words)) {
        best = request;
        bestEnd = end;
        bestPieces = stands;
      }
    }
    if (best === null) continue;
    ends[at] = bestEnd;
    found[at] = best;
    pieces[at] = bestPieces;
    if (startOf[bestEnd - 1] === -1) startOf[bestEnd - 1] = at;
  }
  return { ends, startOf, entries: found, pieces };
}

/** Where a negation that ends on the word at `end` starts, or -1. A negation right after a word of `voidBefore` is none ("why not"). */
function negationEnding(group: RequestGroup, stream: readonly Token[], end: number): number {
  for (const negation of group.negations) {
    const start = end - negation.bares.length + 1;
    if (!strictAt(stream, start, negation)) continue;
    const voided = start > 0 && !(stream[start] as Token).breakBefore && group.voidBefore.has(stream[start - 1]);
    if (!voided) return start;
  }
  return -1;
}

/**
 * True when the request entry that starts at `start` is not the last of a list: a comma and another request
 * entry follow it, or a word of `conjunctions` and another request entry.
 */
function listed(group: RequestGroup, stream: readonly Token[], start: number, requests: Requests): boolean {
  const end = requests.ends[start] as number;
  const after = stream[end];
  if (end <= 0 || after === undefined || after.breakBefore) return false;
  if (group.conjunctions.has(after)) return stream[end + 1] !== undefined && !(stream[end + 1] as Token).breakBefore && (requests.ends[end + 1] as number) > 0;
  return after.commaBefore && (requests.ends[end] as number) > 0;
}

/**
 * Where a negation that reaches the word at `at` starts, or -1 (SPEC.md, "It is negated"). Going left from the
 * word, inside its sentence part, a negation must be reached through the words of one verb group:
 * - a word of `auxiliaries`;
 * - a word of `linked` (an object or a verb of its own), when what follows it, after any more of them and any
 *   `particles` and no further than the request's first word, is a word of `to` or of `conjunctions`;
 * - a word of `conjunctions`, directly before a request entry or a word of `ask`;
 * - a word of `softeners`, directly after a negation, a word of `auxiliaries` or a word of `to`;
 * - a whole request entry, when a comma or a word of `conjunctions` follows it ("never share, send or give").
 * A comma is crossed only after such a request entry, and between a negation and a word of `emphasis` ("never,
 * ever"). A negation that is the one who acts (`no`, `nobody`) may be parted from the verb group by its noun.
 */
function negationBefore(group: RequestGroup, stream: readonly Token[], at: number, requests: Requests): number {
  let i = at - 1;
  for (let steps = 0; i >= 0 && steps < NEGATION_REACH; steps += 1) {
    const next = stream[i + 1] as Token;
    const current = stream[i] as Token;
    if (next.breakBefore) return -1;
    const start = negationEnding(group, stream, i);
    const entryStart = requests.startOf[i] as number;
    // A comma after a request entry is crossed only into a list: the entry after the comma is itself followed
    // by a comma or a conjunction and one more entry ("never share, send or give"). In "do not share, enter your
    // PIN" what follows the comma is a sentence of its own
    const coordinated = entryStart >= 0 && (next.commaBefore ? listed(group, stream, i + 1, requests) : group.conjunctions.has(next));
    // Two verbs of reaching somebody are one list too: "never call, text or email you to ask"
    const reaching = group.linked.has(current) && group.linked.has(next);
    if (next.commaBefore && !coordinated && !reaching && !(start >= 0 && group.emphasis.has(next))) return -1;
    if (start >= 0) return start;
    if (coordinated) {
      i = entryStart - 1;
      continue;
    }
    if (group.auxiliaries.has(current)) {
      i -= 1;
      continue;
    }
    if (group.linked.has(current)) {
      // What follows it, up to and with the request's first word ("never ask you to request …")
      let j = i + 1;
      while (j < at && !(stream[j] as Token).breakBefore && (group.linked.has(stream[j]) || group.particles.has(stream[j]))) j += 1;
      if (!(stream[j] as Token).breakBefore && (group.to.has(stream[j]) || group.conjunctions.has(stream[j]))) {
        i -= 1;
        continue;
      }
    }
    if (group.conjunctions.has(current) && ((requests.ends[i + 1] as number) > 0 || group.ask.has(next) || group.linked.has(next))) {
      i -= 1;
      continue;
    }
    if (group.softeners.has(current) && i > 0 && !current.breakBefore && (negationEnding(group, stream, i - 1) >= 0 || group.auxiliaries.has(stream[i - 1]) || group.to.has(stream[i - 1]))) {
      i -= 1;
      continue;
    }
    // The noun of a negation that is the one who acts, directly before the first auxiliary of the verb group:
    // "no agent will ask", "no one from our team will ask"
    if (!group.auxiliaries.has(next) || current.commaBefore) return -1;
    return subjectNegation(group, stream, i);
  }
  return -1;
}

/** Where the negation starts whose noun is the word at `noun`, or -1: see {@link negationBefore}. */
function subjectNegation(group: RequestGroup, stream: readonly Token[], noun: number): number {
  // A pronoun is no noun: "no we will ask you" is "no", and then a sentence of its own
  if (group.pronouns.has(stream[noun]) || group.firstPerson.has(stream[noun])) return -1;
  const ending = (end: number): number => {
    if (end < 0 || (stream[end + 1] as Token).breakBefore || (stream[end + 1] as Token).commaBefore) return -1;
    for (const negation of group.subjectNegations) {
      const start = end - negation.bares.length + 1;
      if (strictAt(stream, start, negation)) return start;
    }
    return -1;
  };
  // "no agent will"
  const direct = ending(noun - 1);
  if (direct >= 0) return direct;
  // "no one from PayEase will", "nobody at the bank will"
  let before = noun - 1;
  if (before >= 1 && !(stream[noun] as Token).breakBefore && !(stream[noun] as Token).commaBefore && group.determiners.has(stream[before])) before -= 1;
  if (before >= 1 && !(stream[before + 1] as Token).breakBefore && !(stream[before + 1] as Token).commaBefore && group.prepositions.has(stream[before])) return ending(before - 1);
  return -1;
}

/** True when a condition word (`if`, `unless`) stands left of the word at `before`, in its sentence part, with no comma between. */
function conditionBefore(group: RequestGroup, stream: readonly Token[], before: number): boolean {
  for (let i = before - 1, steps = 0; i >= 0 && steps < CONDITION_REACH; i -= 1, steps += 1) {
    const next = stream[i + 1] as Token;
    if (next.breakBefore || next.commaBefore) return false;
    for (const condition of group.conditions) {
      if (strictAt(stream, i - condition.bares.length + 1, condition)) return true;
    }
  }
  return false;
}

/**
 * True when the word at `at` is negated: a negation reaches it (see {@link negationBefore}), and no condition
 * word stands left of that negation with no comma between ("if you don't verify your BVN, …" is a threat).
 */
function negated(group: RequestGroup, stream: readonly Token[], at: number, requests: Requests): boolean {
  const start = negationBefore(group, stream, at, requests);
  return start >= 0 && !conditionBefore(group, stream, start);
}

/** One past the last word of the entry of `list` that stands at `at`, inside one sentence part and with no comma in it; else -1. */
function entryAt(stream: readonly Token[], at: number, list: readonly Entry[]): number {
  for (const item of list) {
    if (!strictAt(stream, at, item)) continue;
    let comma = false;
    for (let j = 1; j < item.bares.length; j += 1) if ((stream[at + j] as Token).commaBefore) comma = true;
    if (!comma) return at + item.bares.length;
  }
  return -1;
}

/** Where the entry of `list` that ends on the word at `end` starts, with no comma in it; else -1. */
function entryEnding(stream: readonly Token[], end: number, list: readonly Entry[]): number {
  for (const item of list) {
    const start = end - item.bares.length + 1;
    if (start >= 0 && entryAt(stream, start, [item]) === end + 1) return start;
  }
  return -1;
}

/** True when the words `from` and `to` stand in one sentence part with no comma between them (`from` before `to`). */
function together(stream: readonly Token[], from: number, to: number): boolean {
  if (from < 0 || to >= stream.length) return false;
  for (let j = from + 1; j <= to; j += 1) if ((stream[j] as Token).breakBefore || (stream[j] as Token).commaBefore) return false;
  return true;
}

/** True when a negation ends directly before the word at `at`, with at most two words of `auxiliaries` or `softeners` between. */
function negationJustBefore(group: RequestGroup, stream: readonly Token[], at: number): boolean {
  let i = at - 1;
  for (let passed = 0; passed <= 2 && i >= 0 && together(stream, i, at); passed += 1) {
    if (negationEnding(group, stream, i) >= 0) return true;
    if (!group.auxiliaries.has(stream[i]) && !group.softeners.has(stream[i])) return false;
    i -= 1;
  }
  return false;
}

/**
 * Where a telling-off that ends on the word at `end` starts, or -1: an entry of `warnings` ("report", "hang
 * up") with no negation before it, or a negation followed by a word of `refusals` ("do not reply", "never
 * respond").
 */
function tellingEnding(group: RequestGroup, stream: readonly Token[], end: number): number {
  const start = entryEnding(stream, end, group.warnings);
  if (start >= 0) return negationJustBefore(group, stream, start) ? -1 : start;
  if (group.refusals.has(stream[end]) && negationJustBefore(group, stream, end)) return end;
  return -1;
}

/** One past a verdict that starts at `at`: a word of `being`, perhaps a word of `articles`, a word of `verdicts` ("is a scam"); or a word of `being`, "not" and the sender ("is not us"). Else -1. */
function verdictAt(group: RequestGroup, stream: readonly Token[], at: number): number {
  if (!group.being.has(stream[at])) return -1;
  let next = at + 1;
  if (!together(stream, at, next)) return -1;
  if (negationEnding(group, stream, next) === next) return together(stream, next, next + 1) && group.firstPerson.has(stream[next + 1]) ? next + 2 : -1;
  if (group.articles.has(stream[next])) next += 1;
  return together(stream, at, next) && group.verdicts.has(stream[next]) ? next + 1 : -1;
}

/**
 * True when a warning stands before the one who asks, at `subject`, and is about it (SPEC.md, "A warning"):
 * - a telling-off, then at most two words of `determiners`, `articles` and `prepositions`: "ignore any message",
 *   "do not reply to texts", "hang up on callers";
 * - a caution the same way: "beware of calls", "careful with emails";
 * - before a condition that stands directly before the subject: a verdict ("it is a scam if someone …"), or a
 *   telling-off with at most one word of `pronouns` or `objects` after it ("hang up if anyone …", "report it
 *   when someone …").
 * No comma and no sentence end stands anywhere between.
 */
function warnedBefore(group: RequestGroup, stream: readonly Token[], subject: number): boolean {
  let i = subject - 1;
  const article = i >= 0 && (group.articles.has(stream[i]) || group.determiners.has(stream[i]));
  // "… if a caller asks", "… when someone asks"
  const condition = entryEnding(stream, article ? i - 1 : i, group.conditions);
  if (condition >= 0 && together(stream, condition, subject)) {
    let before = condition - 1;
    if (before < 0 || !together(stream, before, condition)) return false;
    // "it is a scam if", "that's fraud when"
    for (let from = before - 2; from <= before; from += 1) if (from >= 0 && verdictAt(group, stream, from) === before + 1) return true;
    if (group.pronouns.has(stream[before]) || group.objects.has(stream[before])) before -= 1;
    return before >= 0 && together(stream, before, condition) && tellingEnding(group, stream, before) >= 0;
  }
  for (let passed = 0; passed < 2 && i >= 0 && (group.determiners.has(stream[i]) || group.articles.has(stream[i]) || group.prepositions.has(stream[i])); passed += 1) i -= 1;
  if (i < 0 || !together(stream, i, subject)) return false;
  return tellingEnding(group, stream, i) >= 0 || (group.cautions.has(stream[i]) && !negationJustBefore(group, stream, i));
}

/**
 * True when a warning follows the request whose secret ends before `secretEnd` (SPEC.md, "A warning"): a verdict
 * directly after the secret ("… is a scam"), or the clause after the next comma or sentence end, when it is
 * - a verdict, with or without a word of `pronouns` before it: "it's a scam", "that is fraud", "it's not us";
 * - a telling-off at its start, and after it nothing, a word of `pronouns` or `objects`, the one who asks again
 *   ("the call"), a word of `conjunctions`, or a word of `prepositions` and one of those: "report it", "hang up",
 *   "ignore the message", "say no to them";
 * - a caution that ends its sentence part: "be careful."
 * - a refusal: a negation and a word of `refusals`, with at most two words of `auxiliaries` or `softeners`
 *   between, and before the negation at most one word of `secondPerson` and two of `auxiliaries` ("do not
 *   share it", "you should never reply"). At most three more words follow in its clause: "do not share it with
 *   anyone" warns, "do not share it with anyone but our agent" says who to share it with.
 * Words of `softeners` at the start of the clause are passed over.
 */
function warnedAfter(group: RequestGroup, stream: readonly Token[], secretEnd: number): boolean {
  if (secretEnd < stream.length && together(stream, secretEnd - 1, secretEnd) && verdictAt(group, stream, secretEnd) >= 0) return true;
  let at = secretEnd;
  while (at < stream.length && at < secretEnd + WARNING_REACH && !(stream[at] as Token).commaBefore && !(stream[at] as Token).breakBefore) at += 1;
  if (at >= stream.length || at >= secretEnd + WARNING_REACH) return false;
  const inClause = (index: number): boolean => index < stream.length && together(stream, at, index);
  while (inClause(at + 1) && group.softeners.has(stream[at])) at += 1;
  // "it's a scam", "is fraud"
  if (verdictAt(group, stream, at) >= 0 || (group.pronouns.has(stream[at]) && inClause(at + 1) && verdictAt(group, stream, at + 1) >= 0)) return true;
  // "be careful.", "beware."
  const caution = group.being.has(stream[at]) && inClause(at + 1) ? at + 1 : at;
  if (group.cautions.has(stream[caution])) return caution + 1 === stream.length || (stream[caution + 1] as Token).breakBefore;
  // "report it", "do not respond", "hang up on them"
  let end = entryAt(stream, at, group.warnings);
  if (end < 0) {
    let start = at;
    if (inClause(start + 1) && group.secondPerson.has(stream[start])) start += 1;
    for (let passed = 0; passed < 2 && inClause(start + 1) && group.auxiliaries.has(stream[start]); passed += 1) start += 1;
    const negation = entryAt(stream, start, group.negations);
    if (negation < 0) return false;
    let next = negation;
    for (let passed = 0; passed < 2 && inClause(next) && !group.refusals.has(stream[next]) && (group.auxiliaries.has(stream[next]) || group.softeners.has(stream[next])); passed += 1) next += 1;
    if (!inClause(next) || !group.refusals.has(stream[next])) return false;
    // What follows the refusal in its clause is short: "it", "it with anyone", "to such calls"
    return !inClause(next + 4);
  }
  if (!inClause(end)) return true;
  if (group.prepositions.has(stream[end]) && inClause(end + 1)) end += 1;
  const word = stream[end] as Token;
  if (group.pronouns.has(word) || group.objects.has(word) || group.conjunctions.has(word) || group.neutral.has(word) || group.firstPerson.has(word)) return true;
  // "ignore the call"; in French the pronoun is written like the article, and ends the clause ("signalez-le")
  return (group.determiners.has(word) || group.articles.has(word)) && (!inClause(end + 1) || group.neutral.has(stream[end + 1]));
}

/**
 * True when the hostile one at `subject` is the one who asks with the word at `ask`. Between them stand only
 * words of `auxiliaries`; or those, then a verb of its own (a word of `reaching`, `posing` or `neutral`: "call",
 * "sending", "pretending"), at most six more words, and then the asking word, which is a word of `askingForms`
 * or has a word of `conjunctions` or of `relatives` directly before it ("scammers are calling customers and
 * asking them …", "fraudsters send links that ask you …"). No comma stands anywhere between, and none of the six
 * words is the sender's, unless the verb is a word of `posing` ("pretend to be us"). "To stop fraudsters, an
 * agent may ask" names nobody who asks.
 */
function asksWith(group: RequestGroup, stream: readonly Token[], subject: number, ask: number): boolean {
  for (let k = subject + 1; k <= ask; k += 1) if ((stream[k] as Token).commaBefore) return false;
  let k = subject + 1;
  while (k < ask && group.auxiliaries.has(stream[k])) k += 1;
  if (k === ask) return true;
  const posing = entryAt(stream, k, group.posing) >= 0;
  if (!posing && !group.reaching.has(stream[k]) && !group.neutral.has(stream[k])) return false;
  // The word that joins the asking word stands after the verb: in "a scammer whoever asks" the verb is that
  // word itself, and nothing joins
  const joined = ask - 1 > k && (group.conjunctions.has(stream[ask - 1]) || group.relatives.has(stream[ask - 1]));
  // Somebody who pretends is known for what he is, whatever word he asks with ("someone pretending to be
  // from the bank may ask")
  if (!joined && !posing && !group.askingForms.has(stream[ask])) return false;
  const until = joined ? ask - 1 : ask;
  if (until - (k + 1) > 6) return false;
  if (!posing) for (let j = k + 1; j < until; j += 1) if (group.firstPerson.has(stream[j])) return false;
  return true;
}

/**
 * True when the request that starts at `at` is someone else's, reported in a warning (SPEC.md, "It is someone
 * else's, in a warning"): "if anyone asks you to share your PIN, report it". `words` are the words of the
 * request entry as it stands in the text, without what stands between its pieces.
 */
function reported(group: RequestGroup, stream: readonly Token[], at: number, words: readonly Span[], secretEnd: number): boolean {
  // The asking word: one of the request entry's own words ("asks you for"), or the one left of the `to` word
  // before the request ("asks you to share")
  let ask = -1;
  for (const [from, to] of words) for (let j = from; j < to && ask < 0; j += 1) if (group.ask.has(stream[j])) ask = j;
  if (ask < 0) {
    if (at < 2 || (stream[at] as Token).breakBefore || !group.to.has(stream[at - 1])) return false;
    const skippable = (token: Token | undefined): boolean =>
      group.objects.has(token) || group.auxiliaries.has(token) || group.linked.has(token) || group.conjunctions.has(token) || group.softeners.has(token);
    let i = at - 2;
    while (i >= 0 && !(stream[i + 1] as Token).breakBefore && !group.ask.has(stream[i]) && skippable(stream[i])) i -= 1;
    if (i < 0 || (stream[i + 1] as Token).breakBefore || !group.ask.has(stream[i])) return false;
    for (let j = i + 1; j < at; j += 1) if (group.firstPerson.has(stream[j])) return false;
    ask = i;
  }
  // Who asks: looked for up to `REPORT_REACH` words left of the asking word. The asking word itself may say that
  // somebody will ask ("demandera")
  let announced = group.announcing.has(stream[ask]);
  for (let j = ask - 1; j >= 0 && j >= ask - REPORT_REACH; j -= 1) {
    const token = stream[j] as Token;
    if ((stream[j + 1] as Token).breakBefore) return false;
    if (group.firstPerson.has(token)) {
      // The sender, as the one somebody pretends to be: "pretend to be us", "claiming to be from our team"
      let k = j - 1;
      let start = -1;
      for (let passed = 0; passed <= 3 && k >= 0 && together(stream, k, j); passed += 1) {
        start = entryEnding(stream, k, group.posing);
        if (start >= 0 || !(group.to.has(stream[k]) || group.being.has(stream[k]) || group.prepositions.has(stream[k]))) break;
        k -= 1;
      }
      if (start < 0) return false;
      j = start + 1;
      continue;
    }
    if (group.announcing.has(token)) announced = true;
    const before = j > 0 && !token.breakBefore ? stream[j - 1] : undefined;
    // Somebody who pretends is a hostile one: "someone pretending to be from PayEase"
    const pretender = group.neutral.has(token) && together(stream, j, j + 1) && entryAt(stream, j + 1, group.posing) >= 0;
    if (group.hostile.has(token) || pretender) {
      if (asksWith(group, stream, j, ask)) return true;
      continue;
    }
    // "they", "it" directly after a condition are whoever it may be: "if they ask for your PIN, …"
    const whoever = group.thirdPerson.has(token) && before !== undefined && !token.commaBefore && entryEnding(stream, j - 1, group.conditions) >= 0;
    if (!whoever) {
      if (!group.neutral.has(token)) continue;
      // Right after a verb of its own group, or after the hostile one, it is a verb ("may call", "scammers call
      // and ask"), and who asks stands further left. After a word of `to` it is what the verb is about ("reply
      // to texts that ask")
      if (before !== undefined && ((group.auxiliaries.has(before) && !group.to.has(before)) || group.hostile.has(before))) continue;
      // Right after a verb of reaching somebody it is what somebody sends ("fraudsters send texts that ask"),
      // and who sends it stands further left
      if (before !== undefined && group.reaching.has(before)) continue;
      // The sender's own: "our caller", "this message"
      if (before !== undefined && (group.firstPerson.has(before) || group.demonstratives.has(before))) return false;
    }
    // Somebody will ask: an announcement, whatever is said around it
    if (announced) return false;
    if (!whoever && warnedBefore(group, stream, j)) return true;
    // A question about somebody's request speaks of whoever asks, like a condition: "Did someone ask for your
    // PIN? Report it"
    const general = whoever || group.askingForms.has(stream[ask]) || group.relatives.has(stream[ask - 1]) || (stream[ask] as Token).question || conditionBefore(group, stream, j);
    return general && warnedAfter(group, stream, secretEnd);
  }
  return false;
}

/**
 * True when the request that starts at `at` says what the reader needs, and so asks nothing: one of the words
 * of its entry (`words`: not what stands between its pieces) is a word of `own` ("need", "request") and, left
 * of it through words of
 * `auxiliaries` only, stands a word of `secondPerson` ("you'll need your PIN to pay", "you can request a new
 * PIN"). That word must be the one who needs, not the one somebody calls ("the agent who calls you will request
 * your PIN"): it starts its clause. It is the first word of its sentence part or follows a comma; or it follows
 * a word of `subordinators` or a condition ("what you need", "if you need"); or it follows a word of `openers`
 * or of `conjunctions` that itself is the first word of its sentence part or follows a comma ("all you need").
 */
function readersOwn(group: RequestGroup, stream: readonly Token[], at: number, words: readonly Span[]): boolean {
  let own = false;
  for (const [from, to] of words) for (let j = from; j < to; j += 1) if (group.own.has(stream[j])) own = true;
  if (!own) return false;
  let i = at - 1;
  while (i >= 0 && !(stream[i + 1] as Token).breakBefore && !(stream[i + 1] as Token).commaBefore && group.auxiliaries.has(stream[i])) i -= 1;
  if (i < 0 || (stream[i + 1] as Token).breakBefore || (stream[i + 1] as Token).commaBefore || !group.secondPerson.has(stream[i])) return false;
  const reader = stream[i] as Token;
  if (i === 0 || reader.breakBefore || reader.commaBefore) return true;
  const before = stream[i - 1] as Token;
  if (group.subordinators.has(before)) return true;
  for (const condition of group.conditions) if (strictAt(stream, i - condition.bares.length, condition)) return true;
  return (group.openers.has(before) || group.conjunctions.has(before)) && (i === 1 || before.breakBefore || before.commaBefore);
}

/**
 * The requests for secrets in a text (SPEC.md, "Requests for secrets"): a request word followed, within
 * `REQUEST_REACH` words and inside one sentence part, by a secret word; unless the request is negated, is someone
 * else's reported in a warning, says what the reader needs, or stands inside an allowed phrase. Each is returned
 * once, as `<request word> … <secret word>` in the lists' own spelling. Plain mentions of a secret are not requests.
 */
export function secretRequests(value: string | PreparedText, rules: SecretRequestRules, list: WordList): string[] {
  if (rules.groups.length === 0) return [];
  const text = prepared(value);
  const streams = streamsOf(text);
  // Each request found, by the order it is read in and where its words stand there: two readings of one order
  // cut the same characters into words differently, and find the same request at the same place. The first
  // reading that finds a request decides whether it is excused (for any language that has this request word
  // there), and what a later reading makes of it changes nothing. The first reading of an order cuts the text
  // where a reader sees it cut; in a later reading a word that the reading made is no word of a list that is
  // compared strictly
  const found = new Map<string, { value: string; excused: boolean; reading: number }>();
  const places = placesOf(text, streams, list);
  for (let index = 0; index < streams.length; index += 1) {
    const stream = streams[index] as Token[];
    const family = text.families[index] as string;
    const note = (key: string, written: string, isExcused: boolean): void => {
      const earlier = found.get(key);
      if (earlier === undefined) found.set(key, { value: written, excused: isExcused, reading: index });
      else if (isExcused && earlier.reading === index) earlier.excused = true;
    };
    const place = (at: number): number => (stream[at] as Token).offset;
    // Where each secret word starts, with where it ends: the first entry of the list that matches there
    const secretsAt = new Map<number, { end: number; written: string; marked: string | null }>();
    for (let at = 0; at < stream.length; at += 1) {
      for (const secret of rules.secrets.candidates(stream, at, true)) {
        const end = wordsEnd(stream, at, secret, true);
        if (end < 0) continue;
        const token = stream[at] as Token;
        secretsAt.set(at, { end, written: secret.written, marked: end === at + 1 && token.raw !== token.bare ? token.raw : null });
        break;
      }
    }
    if (secretsAt.size === 0) continue;
    const covered = places(family);
    // A value a phone fills in is not signed and may be any few words: it is read as a word that asks. Nothing
    // excuses it but an allowed phrase, since the value may as well end one sentence and start the next
    for (let at = 0; at < stream.length; at += 1) {
      const name = (stream[at] as Token).placeholder;
      if (name === undefined || PLACEHOLDER_VALUES[name]?.words !== true) continue;
      for (let start = at + 1; start <= at + 1 + REQUEST_REACH && start < stream.length; start += 1) {
        if ((stream[start] as Token).breakBefore) break;
        const secret = secretsAt.get(start);
        if (secret === undefined) continue;
        note(`${family}:${place(at)}:value`, `{${name}} … ${secret.written}`, inside(stream, at, secret.end, covered));
        break;
      }
    }
    // The words as the excuses read them: with a comma wherever a pause stands. A request is found across a
    // dash, a colon or an ellipsis ("Enter your – PIN"); an excuse is not carried across one ("We never will –
    // enter your PIN")
    const paused = stream.some((token) => token.pauseBefore && !token.commaBefore);
    const view: readonly Token[] = paused ? stream.map((token) => (token.pauseBefore && !token.commaBefore ? { ...token, commaBefore: true } : token)) : stream;
    for (const group of rules.groups) {
      const requests = requestsOf(group, stream);
      // The request entries that the excuses speak of, found in those words
      let viewed: Requests | null = null;
      const context = (): Requests => {
        if (viewed === null) viewed = paused ? requestsOf(group, view) : requests;
        return viewed;
      };
      // `at` is where the request starts, `words` the words of its entry (for a request that follows its secret:
      // of the secret, and the reader's own need is then no excuse), `to` the end of everything it is made of
      // An excuse holds only when it holds both ways: with a comma read at every pause, and with a space read
      // there. So a pause carries no excuse across it, and gives none either: it starts no clause that warns,
      // makes no list, and hides neither a condition nor a negation
      const both = (holds: (words: readonly Token[], found: Requests) => boolean): boolean => holds(view, context()) && (!paused || holds(stream, requests));
      const excused = (at: number, words: readonly Span[], to: number, entry: boolean): boolean =>
        inside(stream, at, to, covered) ||
        (!(stream[at] as Token).question && both((read, found) => negated(group, read, at, found))) ||
        both((read) => reported(group, read, at, words, to)) ||
        (entry && both((read) => readersOwn(group, read, at, words)));
      for (let at = 0; at < stream.length; at += 1) {
        const bestEnd = requests.ends[at] as number;
        const best = requests.entries[at];
        if (best === null || best === undefined) continue;
        // An entry with a placeholder among its words is the same request as the placeholder's own, when that
        // one is reported: nothing more is looked for at this word. When an allowed phrase excused the
        // placeholder's own, the entry counts like any other
        let known = false;
        for (let j = at; j < bestEnd && !known; j += 1) known = (stream[j] as Token).placeholder !== undefined && found.get(`${family}:${place(j)}:value`)?.excused === false;
        if (known) continue;
        for (let start = bestEnd; start <= bestEnd + REQUEST_REACH && start < stream.length; start += 1) {
          if (start > at && (stream[start] as Token).breakBefore) break;
          const secret = secretsAt.get(start);
          if (secret === undefined || (secret.marked !== null && group.ownMarked.has(secret.marked))) continue;
          note(`${family}:${place(at)}:${place(start)}`, `${best.written} … ${secret.written}`, excused(at, requests.pieces[at] ?? [[at, bestEnd]], secret.end, true));
          break;
        }
      }
      if (group.after.size === 0) continue;
      for (const [start, secret] of secretsAt) {
        if (secret.marked !== null && group.ownMarked.has(secret.marked)) continue;
        for (let at = secret.end; at <= secret.end + REQUEST_GAP && at < stream.length; at += 1) {
          if ((stream[at] as Token).breakBefore) break;
          let matched: Entry | null = null;
          let end = -1;
          for (const word of group.after.candidates(stream, at, false)) {
            end = wordsEnd(stream, at, word, false);
            if (end >= 0) {
              matched = word;
              break;
            }
          }
          if (matched === null) continue;
          note(`${family}:${place(start)}:after`, `${secret.written} … ${matched.written}`, excused(start, [[start, secret.end]], end, false));
          break;
        }
      }
    }
  }
  const out: string[] = [];
  for (const item of found.values()) {
    if (!item.excused && !out.includes(item.value)) out.push(item.value);
  }
  return out;
}

// CONTACT DETAILS

export type ContactKind = 'phone_or_account_number' | 'ussd_code' | 'email_address' | 'web_address' | 'social_handle';

export interface ContactFinding {
  kind: ContactKind;
  /** The part of the folded text that was found. */
  value: string;
}

/** What the organisation allows in text: contact details as written in the rules, and its web domains. */
export interface ContactAllowances {
  /** `text.contact_details`, folded, without marks. */
  readonly entries: readonly string[];
  /** Hosts allowed as written (`payease.com`) or with every subdomain (`*.payease.com`). */
  readonly domains: readonly string[];
}

export function contactAllowances(contactDetails: readonly string[], domains: readonly string[]): ContactAllowances {
  // An entry is compared as a text is: folded, without marks, and without the spaces and tabs at its ends.
  // The domains are `web.domains` as the settings reader accepts them, which is in lowercase
  return { entries: contactDetails.map((item) => trimSpaces(withoutMarks(fold(item)))), domains: [...domains] };
}

const digitsOf = (value: string): string => value.replace(/[^0-9]/g, '');

function hostAllowed(host: string, allow: ContactAllowances): boolean {
  for (const item of allow.domains) {
    if (item.startsWith('*.') ? host.endsWith(item.slice(1)) : host === item) return true;
  }
  for (const item of allow.entries) {
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(item) && (host === item || host.endsWith(`.${item}`))) return true;
  }
  return false;
}

const TLDS = new Set<string>(TOP_LEVEL_DOMAINS);
// The domains of other scripts are looked for as a text would hold them once folded
for (const item of UNICODE_TOP_LEVEL_DOMAINS) TLDS.add(withoutMarks(fold(item)));

const inRange = (value: string, low: number, high: number): boolean => Number(value) >= low && Number(value) <= high;

/** `25-12-2026`, `12.25.2026`, `25/12/2026`, `2026-12-25` and `2026-2027`: dates and year ranges, not phone numbers. */
function isDate(groups: readonly string[]): boolean {
  const year = (value: string): boolean => value.length === 4 && inRange(value, 1900, 2100);
  const short = (value: string): boolean => value.length <= 2;
  const [a, b, c] = groups as [string, string, string];
  if (groups.length === 2) return year(a) && year(b);
  if (groups.length !== 3) return false;
  if (short(a) && short(b) && year(c)) return (inRange(a, 1, 31) && inRange(b, 1, 12)) || (inRange(a, 1, 12) && inRange(b, 1, 31));
  return year(a) && short(b) && short(c) && inRange(b, 1, 12) && inRange(c, 1, 31);
}

/** `8:00`, `08:00`, `23:59:59`: an hour of one or two digits, then minutes, then perhaps seconds, joined by colons and nothing else. */
function isTime(groups: readonly string[], separators: readonly string[]): boolean {
  if (groups.length !== 2 && groups.length !== 3) return false;
  const [hour, ...rest] = groups as [string, ...string[]];
  if (hour.length > 2 || !inRange(hour, 0, 23)) return false;
  return rest.every((group) => group.length === 2 && inRange(group, 0, 59)) && separators.every((separator) => separator === ':');
}

/**
 * A date, a time, or two of them side by side: `2026-12-31 23:59`, `08:00-17:00`, `01/12/2026 - 31/12/2026`.
 * The groups are parted into one piece of two or three groups, or into two such pieces; each piece is a date or
 * a time, and what stands between the two pieces may be anything a number allows.
 */
function isDatesAndTimes(groups: readonly string[], separators: readonly string[]): boolean {
  const piece = (from: number, to: number): boolean => isDate(groups.slice(from, to)) || isTime(groups.slice(from, to), separators.slice(from, to - 1));
  const sizes = [2, 3];
  for (const first of sizes) {
    if (first > groups.length || !piece(0, first)) continue;
    if (first === groups.length) return true;
    if (sizes.includes(groups.length - first) && piece(first, groups.length)) return true;
  }
  return false;
}

/** The groups without a decimal part: `1,500.50` is `1`, `500`; `1500,5` is `1500`. */
function wholePart(groups: readonly string[], separators: readonly string[]): { groups: string[]; separators: string[] } {
  const last = separators[separators.length - 1];
  const tail = groups[groups.length - 1] as string;
  if (groups.length >= 2 && (last === '.' || last === ',') && tail.length <= 2 && (groups.length === 2 || last !== separators[0])) {
    return { groups: groups.slice(0, -1), separators: separators.slice(0, -1) };
  }
  return { groups: [...groups], separators: [...separators] };
}

/** Thousands written in threes after a first group of one to three digits, all with the same separator. */
function grouped(groups: readonly string[], separators: readonly string[], by: readonly string[]): boolean {
  const first = groups[0] as string;
  if (groups.length < 2 || first.length > 3 || first.startsWith('0')) return false;
  if (!by.includes(separators[0] as string) || separators.some((item) => item !== separators[0])) return false;
  return groups.slice(1).every((group) => group.length === 3);
}

/** The most digits a count or an amount holds before its decimal part: a longer number is taken for a phone or account number. */
const MAX_AMOUNT_DIGITS = 9;

/** `5,000,000`: a count written with commas, of at most nine digits. */
function commaGrouped(groups: readonly string[], separators: readonly string[]): boolean {
  const whole = wholePart(groups, separators);
  return whole.groups.join('').length <= MAX_AMOUNT_DIGITS && grouped(whole.groups, whole.separators, [',']);
}

/** No leading zero and at most nine digits: in one group, or with its thousands in threes. */
function looksLikeAmount(groups: readonly string[], separators: readonly string[]): boolean {
  const whole = wholePart(groups, separators);
  const first = whole.groups[0] as string;
  if (whole.groups.join('').length > MAX_AMOUNT_DIGITS) return false;
  if (whole.groups.length === 1) return first === '0' || !first.startsWith('0');
  return grouped(whole.groups, whole.separators, [',', '.', ' ']);
}

/**
 * The contact details in a text (SPEC.md, "Contact details"), in the order found, each kind and value once. The
 * text is folded first and its marks are set aside, so digits of any script, full-width forms and letters with
 * accents count.
 */
export function contactDetails(value: string | PreparedText, allow: ContactAllowances): ContactFinding[] {
  const text = prepared(value);
  const found: ContactFinding[] = [];
  const seen = new Set<string>();
  const add = (kind: ContactKind, item: string): void => {
    const key = `${kind}\n${item}`;
    if (!seen.has(key)) {
      seen.add(key);
      found.push({ kind, value: item });
    }
  };
  // The text as it was sent, then as a screen shows it to an eye that reads from the left
  contactsIn(text.folded, allow, add);
  for (const folded of ordersOf(text).fromLeft) contactsIn(folded, allow, add);
  return found;
}

/** The contact details of one folded text. */
function contactsIn(folded: string, allow: ContactAllowances, add: (kind: ContactKind, item: string) => void): void {
  const chars = Array.from(withoutMarks(folded));
  const length = chars.length;
  const slice = (from: number, to: number): string => chars.slice(from, to).join('');
  const allowedText = (item: string): boolean => allow.entries.includes(item);
  // Positions already explained as part of an email, a web address or a dial code
  const taken = new Uint8Array(length);
  const take = (from: number, to: number): void => {
    taken.fill(1, from, to);
  };
  const isLocal = (char: string | undefined): boolean => isAsciiWord(char) || (char !== undefined && '._%+-'.includes(char));
  // A label of a host: ASCII letters, digits and hyphens, or letters of another script
  const isLabel = (char: string | undefined): boolean => isAsciiWord(char) || char === '-' || (char !== undefined && (char.codePointAt(0) as number) >= 0x80 && isWordChar(char));
  /** A host starting at `from`: labels joined by dots. Returns its end and its labels. */
  const host = (from: number): { end: number; labels: string[] } => {
    const labels: string[] = [];
    let at = from;
    for (;;) {
      const start = at;
      while (isLabel(chars[at])) at += 1;
      if (at === start) break;
      labels.push(slice(start, at));
      if (chars[at] === '.' && isLabel(chars[at + 1])) at += 1;
      else break;
    }
    return { end: at, labels };
  };
  const isSpace = (char: string): boolean => SPACES.includes(char) || LINE_BREAKS.includes(char);
  const untilSpace = (from: number): number => {
    let at = from;
    while (at < length && at - from < 200 && !isSpace(chars[at] as string)) at += 1;
    return at;
  };

  // Email addresses
  for (let i = 0; i < length; i += 1) {
    if (chars[i] !== '@') continue;
    let start = i;
    while (isLocal(chars[start - 1])) start -= 1;
    const domain = host(i + 1);
    const last = domain.labels[domain.labels.length - 1];
    if (start === i || domain.labels.length < 2 || last === undefined || !(/^[a-z]{2,}$/.test(last) || TLDS.has(last))) continue;
    const item = slice(start, domain.end);
    take(start, domain.end);
    if (!allowedText(item)) add('email_address', item);
  }

  // Web addresses: a scheme, "www.", or a host that ends in a top-level domain
  for (let i = 0; i < length; i += 1) {
    if (taken[i] === 1) continue;
    const before = chars[i - 1];
    if (chars[i] === ':' && chars[i + 1] === '/' && chars[i + 2] === '/' && isLetter(before)) {
      let start = i;
      while (isAsciiWord(chars[start - 1]) || chars[start - 1] === '+' || chars[start - 1] === '.' || chars[start - 1] === '-') start -= 1;
      const end = untilSpace(i + 3);
      const target = host(i + 3);
      take(start, end);
      if (!(slice(start, i) === 'https' && target.labels.length >= 2 && hostAllowed(target.labels.join('.'), allow))) add('web_address', slice(start, end));
      i = end;
      continue;
    }
    // A dot before it hides nothing: ".evil.com" is looked at like "evil.com"
    if (!isLabel(chars[i]) || isLabel(before) || before === '@') continue;
    const target = host(i);
    const last = target.labels[target.labels.length - 1] as string;
    const second = target.labels[target.labels.length - 2];
    const path = chars[target.end] === '/';
    // "5.am" and "10.pm" are times of day, and the only numbers before a top-level domain that are no address
    const hour = target.labels.length === 2 && second !== undefined && /^[0-9]{1,2}$/.test(second) && (last === 'am' || last === 'pm');
    const isAddress = target.labels.length >= 2 && !hour && !isLabel(chars[target.end]) && (target.labels[0] === 'www' || TLDS.has(last));
    if (isAddress) {
      const end = path ? untilSpace(target.end) : target.end;
      take(i, end);
      if (!hostAllowed(target.labels.join('.'), allow)) add('web_address', slice(i, end));
    }
    i = Math.max(i, target.end - 1);
  }

  // Handles: "@name" that isn't the middle of an email address
  for (let i = 0; i < length; i += 1) {
    if (chars[i] !== '@' || taken[i] === 1 || isAsciiWord(chars[i - 1])) continue;
    let end = i + 1;
    while (isAsciiWord(chars[end]) || chars[end] === '_' || chars[end] === '.') end += 1;
    while (end > i + 1 && chars[end - 1] === '.') end -= 1;
    if (end - i - 1 < 3) continue;
    const item = slice(i, end);
    if (!allowedText(item)) add('social_handle', item);
  }

  // Letters written for digits inside a run of digits: "O8O3 l23 4567"
  const digits = [...chars];
  for (let i = 0; i < length; ) {
    const char = chars[i] as string;
    if (!isDigit(char) && DIGIT_LETTERS[char] === undefined) {
      i += 1;
      continue;
    }
    let end = i;
    let real = 0;
    while (end < length && (isDigit(chars[end]) || DIGIT_LETTERS[chars[end] as string] !== undefined)) {
      if (isDigit(chars[end])) real += 1;
      end += 1;
    }
    if (end - i >= 3 && real >= 1 && real < end - i && !isAsciiWord(chars[i - 1]) && !isAsciiWord(chars[end])) {
      for (let j = i; j < end; j += 1) digits[j] = DIGIT_LETTERS[chars[j] as string] ?? (chars[j] as string);
    }
    i = end;
  }

  // Dial codes: *123#, *123*4*5#, #123#, with spaces or without ("* 901 #"), and with letters read as digits ("*9O1#")
  const pastSpaces = (from: number): number => {
    let at = from;
    while (chars[at] !== undefined && SPACES.includes(chars[at] as string)) at += 1;
    return at;
  };
  for (let i = 0; i < length; i += 1) {
    if ((chars[i] !== '*' && chars[i] !== '#') || taken[i] === 1) continue;
    let at = i;
    let spaced = false;
    for (;;) {
      const from = pastSpaces(at + 1);
      let to = from;
      while (isDigit(digits[to])) to += 1;
      const sign = pastSpaces(to);
      if (to === from || (chars[sign] !== '*' && chars[sign] !== '#')) break;
      if (from !== at + 1 || sign !== to) spaced = true;
      at = sign;
    }
    // A code ends with "#". Written with spaces, it is one only when no letter or digit follows it ("* 500 #winners")
    if (at === i || chars[at] !== '#' || (spaced && isAsciiWord(chars[at + 1]))) continue;
    const item = slice(i, at + 1);
    take(i, at + 1);
    if (!allowedText(item)) add('ussd_code', item);
    i = at;
  }

  // Where a placeholder starts, with its end and the digits its value can bring
  const filled = new Map<number, { end: number; digits: number }>();
  for (let i = 0; i < length; i += 1) {
    const found = chars[i] === '{' ? placeholderAt(chars, i) : null;
    if (found === null) continue;
    const brings = PLACEHOLDER_VALUES[found.name]?.digits ?? 0;
    if (brings > 0) filled.set(i, { end: found.end, digits: brings });
    i = found.end - 1;
  }

  // Phone and account numbers: 7 or more digits, alone or in groups
  // Between two groups of a number a paragraph separator is a sign like any other, not a line break: a screen
  // that draws nothing for it shows the groups together
  const isLineBreak = (char: string | undefined): boolean => char !== undefined && char !== PARAGRAPH && LINE_BREAKS.includes(char);
  const report = (from: number, end: number, groups: readonly string[], separators: readonly string[], plus: boolean, brackets: boolean, brought: readonly number[]): void => {
    const all = groups.join('');
    let values = 0;
    for (const item of brought) values += item;
    if (all.length + values < 7) return;
    for (let j = from; j < end; j += 1) if (taken[j] === 1) return;
    if (values > 0) {
      // A number that a value is part of: the value may be any digits, so no shape excuses it. A placeholder
      // by itself is no number. Nor are two groups that are each a name or a year ("{campaign_name} 2026"): a
      // name brings two digits or a year of its own, and two years are a date
      const pair = groups.length === 2 && groups.every((group, index) => ((brought[index] as number) > 0 ? (brought[index] as number) <= 4 : group.length === 4 && inRange(group, 1900, 2100)));
      if (groups.length >= 2 && !pair) add('phone_or_account_number', slice(from, end));
      return;
    }
    if (!plus && !brackets) {
      if (commaGrouped(groups, separators) || isDatesAndTimes(groups, separators)) return;
      if (looksLikeAmount(groups, separators) && isAmount(chars, from, end)) return;
    }
    if (allow.entries.some((item) => digitsOf(item).length >= 7 && digitsOf(item) === all)) return;
    add('phone_or_account_number', slice(from, end));
  };
  for (let i = 0; i < length; i += 1) {
    if (!filled.has(i) && (!isDigit(digits[i]) || isDigit(digits[i - 1]))) continue;
    const plus = chars[i - 1] === '+';
    const groups: string[] = [];
    const starts: number[] = [];
    const ends: number[] = [];
    const separators: string[] = [];
    const lineBreakAfter: boolean[] = [];
    const bracketAfter: boolean[] = [];
    // The digits that the values of the placeholders in this number can bring, for each group and in all
    const valuesOf: number[] = [];
    let values = 0;
    let at = i;
    for (;;) {
      const start = at;
      const value = filled.get(at);
      if (value !== undefined) {
        at = value.end;
        groups.push('');
        valuesOf.push(value.digits);
        values += value.digits;
      } else {
        while (isDigit(digits[at])) at += 1;
        groups.push(digits.slice(start, at).join(''));
        valuesOf.push(0);
      }
      starts.push(start);
      ends.push(at);
      // What may stand between two groups: any run of spaces, at most one line break, and at most `NUMBER_SIGNS`
      // other characters that are no letters, no digits and no currency signs. Whatever sign it is, a reader
      // reads the groups as one number. A letter that is drawn as a dash or a dot is a sign here
      let next = at;
      let others = 0;
      let breaks = 0;
      for (; next < length; next += 1) {
        const char = chars[next] as string;
        if (SPACES.includes(char)) continue;
        if (isLineBreak(char)) {
          if (!(char === '\n' && chars[next - 1] === '\r')) breaks += 1;
          if (breaks > 1) break;
          continue;
        }
        if ((isWordChar(char) && !NUMBER_DASHES.includes(char)) || CURRENCY_SIGNS.includes(char) || filled.has(next) || others === NUMBER_SIGNS) break;
        others += 1;
      }
      // A placeholder stands for digits: it joins the group next to it with or without anything between them
      const touching = value !== undefined || filled.has(next);
      if ((next === at && !touching) || breaks > 1 || !(isDigit(digits[next]) || filled.has(next))) break;
      const between = slice(at, next);
      bracketAfter.push(between.includes('(') || between.includes(')'));
      // One separator character is itself; a run of spaces and line breaks is a space; anything else is kept whole
      separators.push(between.length === 1 && !isLineBreak(between) ? between : Array.from(between).every((item) => SPACES.includes(item) || isLineBreak(item)) ? ' ' : between);
      lineBreakAfter.push(breaks > 0);
      at = next;
    }
    const from = plus ? i - 1 : i;
    const end = ends[ends.length - 1] as number;
    i = end - 1;
    const total = groups.join('').length + values;
    if (total >= 10 || !lineBreakAfter.includes(true)) {
      report(from, end, groups, separators, plus, bracketAfter.includes(true), valuesOf);
      continue;
    }
    // A number of fewer than ten digits doesn't run over a line break: each line's part is looked at by itself,
    // with the brackets that stand between its own groups
    let first = 0;
    for (let j = 0; j <= separators.length; j += 1) {
      if (j < separators.length && lineBreakAfter[j] !== true) continue;
      // A "+" directly before a line's first group belongs to that line's part, as it does to a number
      const partStart = starts[first] as number;
      const partPlus = first === 0 ? plus : chars[partStart - 1] === '+';
      report(partPlus ? partStart - 1 : partStart, ends[j] as number, groups.slice(first, j + 1), separators.slice(first, j), partPlus, bracketAfter.slice(first, j).includes(true), valuesOf.slice(first, j + 1));
      first = j + 1;
    }
  }
}

/**
 * True when the number from `from` to `to` stands right after or right before a currency sign or word, with at
 * most one space between. A word of `CURRENCY_PREFIXES` counts only straight before the digits.
 */
function isAmount(chars: readonly string[], from: number, to: number): boolean {
  let before = from - 1;
  const spaced = chars[before] === ' ';
  if (spaced) before -= 1;
  const sign = chars[before];
  if (sign !== undefined && CURRENCY_SIGNS.includes(sign)) return true;
  if (isLetter(sign)) {
    let start = before;
    while (isLetter(chars[start - 1])) start -= 1;
    if (!isDigit(chars[start - 1])) {
      const word = chars.slice(start, before + 1).join('');
      if (CURRENCY_WORDS.includes(word) || (!spaced && CURRENCY_PREFIXES.includes(word))) return true;
    }
  }
  let after = to;
  if (chars[after] === ' ') after += 1;
  const next = chars[after];
  if (next !== undefined && CURRENCY_SIGNS.includes(next)) return true;
  if (isLetter(next)) {
    let end = after;
    while (isLetter(chars[end])) end += 1;
    if (!isDigit(chars[end]) && CURRENCY_WORDS.includes(chars.slice(after, end).join(''))) return true;
  }
  return false;
}

/** The `{name}` tokens of a text: what it asks the phone to fill in. */
export function placeholdersIn(value: string): string[] {
  const out: string[] = [];
  const pattern = /\{([^{}]*)\}/g;
  for (let match = pattern.exec(value); match !== null; match = pattern.exec(value)) {
    if (!out.includes(match[1] as string)) out.push(match[1] as string);
  }
  return out;
}

/**
 * The placeholders of a folded text that are joined to what stands next to them (SPEC.md, "Placeholders"), each
 * once, in the order found. A phone puts a value or a fallback text in a placeholder's place, so a placeholder
 * must be a word of its own: with a letter, a digit, a mark, another placeholder or a joining sign directly
 * against it, the text and what is filled in would read as one word, one number or one address.
 */
export function joinedPlaceholders(folded: string): string[] {
  const chars = Array.from(folded);
  const out: string[] = [];
  const ends = new Set<number>();
  const starts = new Map<number, { end: number; name: string }>();
  for (let i = 0; i < chars.length; i += 1) {
    const found = chars[i] === '{' ? placeholderAt(chars, i) : null;
    if (found === null) continue;
    starts.set(i, found);
    ends.add(found.end);
    i = found.end - 1;
  }
  // A letter, a digit or a mark of any script; or the brace of another placeholder
  const word = (at: number): boolean => isWordChar(chars[at]) || (at >= 0 && ends.has(at + 1)) || starts.has(at);
  const sign = (at: number): boolean => chars[at] !== undefined && PLACEHOLDER_SIGNS.includes(chars[at] as string);
  const currency = (from: number, to: number, prefix: boolean): boolean => {
    const text = chars.slice(from, to).join('');
    return CURRENCY_WORDS.includes(text) || (prefix && CURRENCY_PREFIXES.includes(text));
  };
  for (const [start, { end, name }] of starts) {
    let joined = false;
    // Before it
    if (word(start - 1)) {
      // A currency word may stand directly before an amount: "NGN{reward_amount}"
      let from = start - 1;
      while (isLetter(chars[from - 1])) from -= 1;
      joined = !(name === 'reward_amount' && isLetter(chars[start - 1]) && !word(from - 1) && currency(from, start, true));
    } else if (sign(start - 1)) {
      let from = start - 1;
      let hard = false;
      while (sign(from)) {
        if (!PLACEHOLDER_SOFT_SIGNS.includes(chars[from] as string)) hard = true;
        from -= 1;
      }
      joined = hard || word(from);
    }
    // After it
    if (!joined && word(end)) {
      let to = end;
      while (isLetter(chars[to])) to += 1;
      joined = !(name === 'reward_amount' && isLetter(chars[end]) && !word(to) && currency(end, to, false));
    } else if (!joined && sign(end)) {
      let to = end;
      let hard = false;
      while (sign(to)) {
        if (!PLACEHOLDER_SOFT_SIGNS.includes(chars[to] as string)) hard = true;
        to += 1;
      }
      joined = hard || word(to);
    }
    if (joined && !out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * A text as a phone shows it when some of its placeholders have no value: each `{name}` of `names` replaced by
 * its fallback text, in one pass, so that what is put in is never looked at for placeholders again.
 */
export function withFallbacks(value: string, fallbacks: ReadonlyMap<string, string>): string {
  const chars = Array.from(value);
  let out = '';
  for (let i = 0; i < chars.length; i += 1) {
    const found = chars[i] === '{' ? placeholderAt(chars, i) : null;
    const filled = found === null ? undefined : fallbacks.get(found.name);
    if (found === null || filled === undefined) out += chars[i] as string;
    else {
      out += filled;
      i = found.end - 1;
    }
  }
  return out;
}

/**
 * The built-in request words of one word as a phone compares them, in every language: what a value of several
 * words may not hold. An entry written with `=` isn't one of them: it is a word only with its own marks, which a
 * value's words are compared without.
 */
export function valueRequestWords(): string[] {
  const out: string[] = [];
  for (const language of REQUEST_LANGUAGES) {
    const words = REQUEST_WORDS[language];
    if (words === undefined) continue;
    for (const item of entries([...words.requests, ...words.after])) {
      const word = item.keys[0] as string;
      // A word that an app's tables don't hold yet is left out, by the word as it is written in its list
      if (item.kind === 'loose' && item.keys.length === 1 && /^[a-z0-9]+$/.test(word) && !VALUE_HELD_WORDS.includes(item.bares[0] as string) && !out.includes(word)) out.push(word);
    }
  }
  return out;
}

/** The contact words as a phone compares them. */
export function valueContactWords(): string[] {
  const out: string[] = [];
  for (const item of entries(VALUE_CONTACT_WORDS)) {
    const word = item.keys[0] as string;
    if (item.keys.length === 1 && !out.includes(word)) out.push(word);
  }
  return out;
}

/** The built-in secret words as a phone compares them: folded, without marks, look-alikes read as letters. */
export function valueSecretWords(): string[] {
  const out: string[] = [];
  for (const list of Object.values(SECRET_WORDS)) {
    for (const item of entries(list)) {
      const words = item.keys.join(' ');
      if (item.kind !== 'unspaced' && /^[a-z0-9 ]+$/.test(words) && !VALUE_HELD_WORDS.includes(item.bares.join(' ')) && !out.includes(words)) out.push(words);
    }
  }
  return out;
}
