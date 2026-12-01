// The text rules (SPEC.md, "Text rules"): folding a text so look-alikes, case and digits of any script compare as
// one thing, then finding requests for secrets, blocked words and contact details in it. Every step is spelt out
// and uses the fixed tables of data.ts, so every port gives the same answer for the same text.
import {
  CLAUSE_ENDS,
  COMMAS,
  CURRENCY_SIGNS,
  CURRENCY_WORDS,
  DIGIT_ZEROS,
  IGNORABLE,
  LEET,
  LOOKALIKES,
  LOWERCASE,
  MARKS,
  QUESTION_MARKS,
  REPORT_REACH,
  REQUEST_GAP,
  REQUEST_REACH,
  REQUEST_WORDS,
  SECRET_WORDS,
  SEPARATORS,
  TOP_LEVEL_DOMAINS,
  UNSPACED_SCRIPTS,
  WORD_LIKE_DOMAINS,
  inRanges,
} from './data.js';

function digitValue(codePoint: number): number {
  let low = 0;
  let high = DIGIT_ZEROS.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const zero = DIGIT_ZEROS[middle] as number;
    if (codePoint < zero) high = middle - 1;
    else if (codePoint > zero + 9) low = middle + 1;
    else return codePoint - zero;
  }
  return -1;
}

function lookalikes(text: string): string {
  let out = '';
  for (const char of text) out += LOOKALIKES[char] ?? char;
  return out;
}

/**
 * Folds a text for matching:
 * 1. look-alike letters to the Latin letter they look like (data `LOOKALIKES`);
 * 2. Unicode NFKD (full-width, circled, mathematical and ligature forms come apart; accents separate from letters);
 * 3. look-alikes again, for letters step 2 uncovered;
 * 4. invisible characters removed (data `IGNORABLE`);
 * 5. lowercase, one code point at a time, inside the blocks of data `LOWERCASE` only;
 * 6. decimal digits of any script to `0`-`9` (data `DIGIT_ZEROS`).
 */
export function fold(text: string): string {
  const decomposed = lookalikes(lookalikes(text).normalize('NFKD'));
  let out = '';
  for (const char of decomposed) {
    const codePoint = char.codePointAt(0) as number;
    if (inRanges(codePoint, IGNORABLE)) continue;
    const digit = digitValue(codePoint);
    if (digit >= 0) {
      out += String(digit);
      continue;
    }
    if (inRanges(codePoint, LOWERCASE)) {
      const lower = char.toLowerCase();
      // A mapping to more than one character isn't taken (none exists in these blocks once U+0130 is mapped in step 1)
      out += lower.length === char.length ? lower : char;
      continue;
    }
    out += char;
  }
  return out;
}

const isAsciiWord = (char: string | undefined): boolean => char !== undefined && ((char >= 'a' && char <= 'z') || (char >= '0' && char <= '9'));
const isDigit = (char: string | undefined): boolean => char !== undefined && char >= '0' && char <= '9';
const isLetter = (char: string | undefined): boolean => char !== undefined && char >= 'a' && char <= 'z';

function isWordChar(char: string): boolean {
  const codePoint = char.codePointAt(0) as number;
  if (codePoint < 0x80) return isAsciiWord(char);
  return !inRanges(codePoint, SEPARATORS);
}

function stripMarks(text: string): string {
  let out = '';
  for (const char of text) {
    if (!inRanges(char.codePointAt(0) as number, MARKS)) out += char;
  }
  return out;
}

interface Token {
  text: string;
  /** The first and one past the last index of the plain words this word covers. */
  from: number;
  to: number;
  /** A sentence part ended between the word before and this one. */
  breakBefore: boolean;
  /** A comma stands between the word before and this one. */
  commaBefore: boolean;
  /** The sentence part this word is in ends with a question mark. */
  question: boolean;
}

/**
 * The words of a folded text, with what stands between them. `@` and `$` between ASCII letters or digits stay
 * inside a word (`p@ss`). A sentence part ends at any character of data `CLAUSE_ENDS`, and at a full stop that
 * isn't between two digits.
 */
function tokens(folded: string): Token[] {
  const chars = Array.from(folded);
  const out: Token[] = [];
  let current = '';
  let pendingBreak = false;
  let pendingComma = false;
  let clauseStart = 0;
  const flush = (): void => {
    if (current === '') return;
    if (pendingBreak) clauseStart = out.length;
    out.push({ text: current, from: out.length, to: out.length + 1, breakBefore: pendingBreak, commaBefore: pendingComma, question: false });
    current = '';
    pendingBreak = false;
    pendingComma = false;
  };
  for (let i = 0; i < chars.length; i += 1) {
    const char = chars[i] as string;
    if (isWordChar(char)) {
      current += char;
      continue;
    }
    if ((char === '@' || char === '$') && isAsciiWord(chars[i - 1])) {
      // A run of @ and $ with an ASCII letter or digit on both sides is part of the word
      let end = i;
      while (chars[end] === '@' || chars[end] === '$') end += 1;
      if (isAsciiWord(chars[end])) {
        current += chars.slice(i, end).join('');
        i = end - 1;
        continue;
      }
    }
    flush();
    if (CLAUSE_ENDS.includes(char) || (char === '.' && !(isDigit(chars[i - 1]) && isDigit(chars[i + 1])))) {
      pendingBreak = true;
      if (QUESTION_MARKS.includes(char)) for (let j = clauseStart; j < out.length; j += 1) (out[j] as Token).question = true;
    } else if (COMMAS.includes(char)) {
      pendingComma = true;
    }
  }
  flush();
  return out;
}

/** The same words with every run of single-character words joined into one (`p i n`, `o.t.p`). */
function joined(plain: Token[]): Token[] {
  const out: Token[] = [];
  let run: Token[] = [];
  const flush = (): void => {
    const first = run[0];
    if (first !== undefined && run.length >= 2) out.push({ ...first, text: run.map((token) => token.text).join(''), to: (run[run.length - 1] as Token).to });
    else out.push(...run);
    run = [];
  };
  for (const token of plain) {
    if (Array.from(token.text).length === 1 && isAsciiWord(token.text)) run.push(token);
    else {
      flush();
      out.push(token);
    }
  }
  flush();
  return out;
}

const leet = (word: string): string => Array.from(word, (char) => LEET[char] ?? char).join('');
const isPlain = (word: string): boolean => /^[a-z0-9]+$/.test(word);

type EntryKind = 'plain' | 'loose' | 'exact' | 'unspaced';

interface Entry {
  /** The entry as it was written (reported in refusals), without a leading `=`. */
  written: string;
  kind: EntryKind;
  words: string[];
  /** For `unspaced` entries: the folded entry without separators. */
  run: string;
}

/**
 * Prepares a list entry. Written in plain ASCII it is `plain`; with any other character `loose`; with a leading
 * `=`, `exact`; in a script written without spaces, `unspaced`.
 */
function entry(written: string): Entry | null {
  const exact = written.startsWith('=');
  const shown = exact ? written.slice(1) : written;
  const folded = fold(shown);
  const words = tokens(folded).map((token) => token.text);
  if (words.length === 0) return null;
  if (exact) return { written: shown, kind: 'exact', words, run: '' };
  if (Array.from(folded).some((char) => inRanges(char.codePointAt(0) as number, UNSPACED_SCRIPTS))) {
    return { written: shown, kind: 'unspaced', words, run: words.join('') };
  }
  if (words.every(isPlain)) return { written: shown, kind: 'plain', words, run: '' };
  return { written: shown, kind: 'loose', words: words.map(stripMarks), run: '' };
}

function entries(items: readonly string[]): Entry[] {
  const seen = new Set<string>();
  const out: Entry[] = [];
  for (const item of items) {
    const prepared = entry(item);
    if (prepared === null) continue;
    const key = `${prepared.kind}:${prepared.words.join(' ')}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(prepared);
    }
  }
  return out;
}

function sameWord(kind: EntryKind, textWord: string, entryWord: string): boolean {
  if (kind === 'loose') return stripMarks(textWord) === entryWord;
  if (kind === 'exact') return textWord === entryWord;
  // A plain entry matches only a plain word: Yoruba "pín" (share) keeps its tone mark and isn't "pin"
  return textWord === entryWord || leet(textWord) === entryWord;
}

/** True when `words` stand at `at` in the stream, inside one sentence part. */
function wordsAt(stream: Token[], kind: EntryKind, words: readonly string[], at: number): boolean {
  if (at < 0 || at + words.length > stream.length) return false;
  for (let j = 0; j < words.length; j += 1) {
    const token = stream[at + j] as Token;
    if ((j > 0 && token.breakBefore) || !sameWord(kind, token.text, words[j] as string)) return false;
  }
  return true;
}

/** Where the words of an entry stand in `stream`, as ranges of plain-word indexes. */
function occurrences(stream: Token[], kind: EntryKind, words: string[]): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (let i = 0; i + words.length <= stream.length; i += 1) {
    if (wordsAt(stream, kind, words, i)) found.push([(stream[i] as Token).from, (stream[i + words.length - 1] as Token).to]);
  }
  return found;
}

/** A prepared word list: built once from the rules, used for every text. */
export interface WordList {
  readonly blocked: readonly Entry[];
  readonly allowed: readonly Entry[];
}

export function wordList(blocked: readonly string[], allowedPhrases: readonly string[]): WordList {
  // Allowed phrases always match loosely: with or without accents, never through digits read as letters
  const allowed = entries(allowedPhrases).map((item): Entry => (item.kind === 'unspaced' ? item : { ...item, kind: 'loose', words: item.words.map(stripMarks) }));
  return { blocked: entries(blocked), allowed };
}

/** The ranges of plain words that stand inside an allowed phrase. */
function allowedRanges(streams: Token[][], list: WordList): Array<[number, number]> {
  const covered: Array<[number, number]> = [];
  for (const phrase of list.allowed) {
    if (phrase.kind === 'unspaced') continue;
    for (const stream of streams) covered.push(...occurrences(stream, 'loose', phrase.words));
  }
  return covered;
}

const inside = ([from, to]: [number, number], covered: Array<[number, number]>): boolean => covered.some(([low, high]) => from >= low && to <= high);

/**
 * The blocked words in a text, as they are written in the list, in the list's order. An occurrence that lies
 * inside an allowed phrase doesn't count; any other occurrence of the same word still does.
 */
export function blockedWords(text: string, list: WordList): string[] {
  if (list.blocked.length === 0) return [];
  const plain = tokens(fold(text));
  const streams = [plain, joined(plain)];
  const covered = allowedRanges(streams, list);
  // For scripts written without spaces: the text's words run together, with allowed phrases cut out of it
  let run = plain.map((token) => token.text).join('');
  for (const phrase of list.allowed) {
    if (phrase.kind === 'unspaced') run = run.split(phrase.run).join(' ');
  }
  const out: string[] = [];
  for (const item of list.blocked) {
    let hit = false;
    if (item.kind === 'unspaced') {
      hit = run.includes(item.run);
    } else {
      for (const stream of streams) {
        if (occurrences(stream, item.kind, item.words).some((range) => !inside(range, covered))) {
          hit = true;
          break;
        }
      }
    }
    if (hit) out.push(item.written);
  }
  return out;
}

// REQUESTS FOR SECRETS

/** A request entry: one or more runs of words; `...` between runs stands for up to `REQUEST_GAP` other words. */
interface Pattern {
  written: string;
  kind: EntryKind;
  parts: string[][];
}

function pattern(written: string): Pattern | null {
  const exact = written.startsWith('=');
  const pieces = (exact ? written.slice(1) : written).split('...').map((piece) => entry(`${exact ? '=' : ''}${piece.trim()}`));
  if (pieces.length === 0 || pieces.some((piece) => piece === null || piece.kind === 'unspaced')) return null;
  const parts = pieces as Entry[];
  // One kind for the whole entry: plain only when every word of it is plain
  const kind: EntryKind = exact ? 'exact' : parts.every((piece) => piece.kind === 'plain') ? 'plain' : 'loose';
  return { written: exact ? written.slice(1) : written, kind, parts: parts.map((piece) => (kind === 'loose' ? piece.words.map(stripMarks) : piece.words)) };
}

/** One past the last word of `item` when it stands at `at`, else -1. */
function patternEnd(stream: Token[], item: Pattern, at: number): number {
  let end = at;
  for (let index = 0; index < item.parts.length; index += 1) {
    const words = item.parts[index] as string[];
    let found = -1;
    for (let gap = 0; gap <= (index === 0 ? 0 : REQUEST_GAP); gap += 1) {
      const start = end + gap;
      if (index > 0 && (stream[start]?.breakBefore ?? true)) break;
      if (wordsAt(stream, item.kind, words, start)) {
        found = start + words.length;
        break;
      }
    }
    if (found < 0) return -1;
    end = found;
  }
  return end;
}

interface RequestGroup {
  requests: Pattern[];
  /** Every single word of every request entry, for "share, send or give". */
  requestWords: Array<{ kind: EntryKind; word: string }>;
  after: Entry[];
  negations: Entry[];
  bridges: Entry[];
  voidBefore: Entry[];
  ask: Entry[];
  objects: Entry[];
  to: Entry[];
  thirdParty: Entry[];
  firstPerson: Entry[];
}

/** The prepared rule against requests for secrets: built once from the settings, used for every text. */
export interface SecretRequestRules {
  readonly groups: readonly RequestGroup[];
  readonly secrets: readonly Entry[];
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
    groups.push({
      requests,
      requestWords: requests.flatMap((item) => item.parts.flat().map((word) => ({ kind: item.kind, word }))),
      after: entries(words.after),
      negations: entries(words.negations),
      bridges: entries(words.bridges),
      voidBefore: entries(words.voidBefore),
      ask: entries(words.ask),
      objects: entries(words.objects),
      to: entries(words.to),
      thirdParty: entries(words.thirdParty),
      firstPerson: entries(words.firstPerson),
    });
  }
  return { groups, secrets: groups.length === 0 ? [] : entries([...secretWords, ...extraSecrets]).filter((item) => item.kind !== 'unspaced') };
}

const isOne = (list: readonly Entry[], token: Token | undefined): boolean =>
  token !== undefined && list.some((item) => item.words.length === 1 && sameWord(item.kind, token.text, item.words[0] as string));

const isRequestWord = (group: RequestGroup, token: Token): boolean => group.requestWords.some((item) => sameWord(item.kind, token.text, item.word));

/**
 * True when the word at `at` is negated: going left through bridge words and other request words only, inside the
 * sentence part, a negation is reached. A comma may be crossed only right after a request word ("never share,
 * send or give").
 */
function negated(group: RequestGroup, stream: Token[], at: number): boolean {
  for (let i = at - 1; i >= 0; i -= 1) {
    const next = stream[i + 1] as Token;
    const current = stream[i] as Token;
    if (next.breakBefore) return false;
    if (next.commaBefore && !isRequestWord(group, current)) return false;
    for (const negation of group.negations) {
      const start = i - negation.words.length + 1;
      if (!wordsAt(stream, negation.kind, negation.words, start)) continue;
      // "why not", "why don't you": a suggestion, not a negation
      const voided = start > 0 && !(stream[start] as Token).breakBefore && isOne(group.voidBefore, stream[start - 1]);
      if (!voided) return true;
    }
    if (!isOne(group.bridges, current) && !isRequestWord(group, current)) return false;
  }
  return false;
}

/**
 * True when the request at `at` is someone else's, reported in a warning: "if anyone asks you to share your PIN".
 * Left of the request word: the `to` word, then who is asked, then the asking word; and within `REPORT_REACH` words
 * before that, a third party, with no first-person word anywhere in between.
 */
function reported(group: RequestGroup, stream: Token[], at: number): boolean {
  if (group.to.length === 0 || at < 2 || (stream[at] as Token).breakBefore || !isOne(group.to, stream[at - 1])) return false;
  let i = at - 2;
  const skippable = (token: Token | undefined): boolean => isOne(group.objects, token) || isOne(group.bridges, token);
  while (i >= 0 && !(stream[i + 1] as Token).breakBefore && !isOne(group.ask, stream[i]) && skippable(stream[i])) i -= 1;
  if (i < 0 || (stream[i + 1] as Token).breakBefore || !isOne(group.ask, stream[i])) return false;
  for (let j = i + 1; j < at; j += 1) if (isOne(group.firstPerson, stream[j])) return false;
  for (let j = i - 1; j >= 0 && j >= i - REPORT_REACH; j -= 1) {
    if ((stream[j + 1] as Token).breakBefore || isOne(group.firstPerson, stream[j])) return false;
    if (isOne(group.thirdParty, stream[j])) return true;
  }
  return false;
}

/**
 * The requests for secrets in a text (SPEC.md, "Requests for secrets"): a request word followed, within
 * `REQUEST_REACH` words and inside one sentence part, by a secret word; unless the request is negated, is someone
 * else's reported in a warning, or stands inside an allowed phrase. Each is returned once, as
 * `<request word> … <secret word>` in the lists' own spelling. Plain mentions of a secret are not requests.
 */
export function secretRequests(text: string, rules: SecretRequestRules, list: WordList): string[] {
  if (rules.groups.length === 0) return [];
  const plain = tokens(fold(text));
  const streams = [plain, joined(plain)];
  const covered = allowedRanges(streams, list);
  // Each request found, by where it stands; it is excused when any language that has this request word excuses it
  const found = new Map<string, { value: string; excused: boolean }>();
  const note = (key: string, value: string, isExcused: boolean): void => {
    const earlier = found.get(key);
    if (earlier === undefined) found.set(key, { value, excused: isExcused });
    else if (isExcused) earlier.excused = true;
  };
  for (let index = 0; index < streams.length; index += 1) {
    const stream = streams[index] as Token[];
    // Where each secret word starts, with where it ends
    const secretsAt = new Map<number, { end: number; written: string }>();
    for (const secret of rules.secrets) {
      for (let i = 0; i + secret.words.length <= stream.length; i += 1) {
        if (!secretsAt.has(i) && wordsAt(stream, secret.kind, secret.words, i)) secretsAt.set(i, { end: i + secret.words.length, written: secret.written });
      }
    }
    if (secretsAt.size === 0) continue;
    const excused = (group: RequestGroup, at: number, from: number, to: number): boolean =>
      inside([(stream[from] as Token).from, (stream[to - 1] as Token).to], covered) ||
      (!(stream[at] as Token).question && negated(group, stream, at)) ||
      reported(group, stream, at);
    for (const group of rules.groups) {
      for (const request of group.requests) {
        for (let at = 0; at < stream.length; at += 1) {
          const end = patternEnd(stream, request, at);
          if (end < 0) continue;
          for (let start = end; start <= end + REQUEST_REACH && start < stream.length; start += 1) {
            if ((stream[start] as Token).breakBefore) break;
            const secret = secretsAt.get(start);
            if (secret === undefined) continue;
            note(`${index}:${at}:${request.written}`, `${request.written} … ${secret.written}`, excused(group, at, at, secret.end));
            break;
          }
        }
      }
      for (const word of group.after) {
        for (const [start, secret] of secretsAt) {
          for (let at = secret.end; at <= secret.end + REQUEST_GAP && at < stream.length; at += 1) {
            if ((stream[at] as Token).breakBefore) break;
            if (!wordsAt(stream, word.kind, word.words, at)) continue;
            note(`${index}:${start}:${word.written}:after`, `${secret.written} … ${word.written}`, excused(group, start, start, at + word.words.length));
            break;
          }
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

export type ContactKind = 'phone_or_account_number' | 'ussd_code' | 'email_address' | 'web_address' | 'social_handle';

export interface ContactFinding {
  kind: ContactKind;
  /** The part of the folded text that was found. */
  value: string;
}

/** What the organisation allows in text: contact details as written in the rules, and its web domains. */
export interface ContactAllowances {
  /** `text.contact_details`, folded. */
  readonly entries: readonly string[];
  /** Hosts allowed as written (`payease.com`) or with every subdomain (`*.payease.com`). */
  readonly domains: readonly string[];
}

export function contactAllowances(contactDetails: readonly string[], domains: readonly string[]): ContactAllowances {
  return { entries: contactDetails.map((item) => fold(item).trim()), domains: domains.map((item) => item.toLowerCase()) };
}

const digitsOf = (text: string): string => text.replace(/[^0-9]/g, '');

function hostAllowed(host: string, allow: ContactAllowances): boolean {
  for (const pattern of allow.domains) {
    if (pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern) return true;
  }
  for (const item of allow.entries) {
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(item) && (host === item || host.endsWith(`.${item}`))) return true;
  }
  return false;
}

const inRange = (value: string, low: number, high: number): boolean => Number(value) >= low && Number(value) <= high;

/** `25-12-2026`, `12.25.2026`, `2026-12-25` and `2026-2027`: dates and year ranges, not phone numbers. */
function isDate(groups: string[]): boolean {
  const year = (value: string): boolean => value.length === 4 && inRange(value, 1900, 2100);
  const short = (value: string): boolean => value.length <= 2;
  const [a, b, c] = groups as [string, string, string];
  if (groups.length === 2) return year(a) && year(b);
  if (groups.length !== 3) return false;
  if (short(a) && short(b) && year(c)) return (inRange(a, 1, 31) && inRange(b, 1, 12)) || (inRange(a, 1, 12) && inRange(b, 1, 31));
  return year(a) && short(b) && short(c) && inRange(b, 1, 12) && inRange(c, 1, 31);
}

const NUMBER_SEPARATORS = ' -.()';
/** What ends a web address written in a text. */
const SPACES = '\t\n\u000b\f\r \u0085\u1680\u2028\u2029';

/**
 * The contact details in a text (SPEC.md, "Contact details"), in the order found, each kind and value once. The
 * text is folded first, so digits of any script and full-width forms count.
 */
export function contactDetails(text: string, allow: ContactAllowances): ContactFinding[] {
  const chars = Array.from(fold(text));
  const length = chars.length;
  const found: ContactFinding[] = [];
  const add = (kind: ContactKind, value: string): void => {
    if (!found.some((item) => item.kind === kind && item.value === value)) found.push({ kind, value });
  };
  const slice = (from: number, to: number): string => chars.slice(from, to).join('');
  const allowedText = (value: string): boolean => allow.entries.includes(value);
  // Positions already explained as part of an email or a web address
  const taken = new Array<boolean>(length).fill(false);
  const take = (from: number, to: number): void => {
    for (let i = from; i < to; i += 1) taken[i] = true;
  };
  const isLocal = (char: string | undefined): boolean => isAsciiWord(char) || (char !== undefined && '._%+-'.includes(char));
  const isLabel = (char: string | undefined): boolean => isAsciiWord(char) || char === '-';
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
  const untilSpace = (from: number): number => {
    let at = from;
    while (at < length && at - from < 200 && !SPACES.includes(chars[at] as string)) at += 1;
    return at;
  };

  // Email addresses
  for (let i = 0; i < length; i += 1) {
    if (chars[i] !== '@') continue;
    let start = i;
    while (isLocal(chars[start - 1])) start -= 1;
    const domain = host(i + 1);
    const last = domain.labels[domain.labels.length - 1];
    if (start === i || domain.labels.length < 2 || last === undefined || !/^[a-z]{2,}$/.test(last)) continue;
    const value = slice(start, domain.end);
    take(start, domain.end);
    if (!allowedText(value)) add('email_address', value);
  }

  // Web addresses: a scheme, "www.", or a host that ends in a known top-level domain
  for (let i = 0; i < length; i += 1) {
    if (taken[i]) continue;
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
    if (!isLabel(chars[i]) || isLabel(before) || before === '.' || before === '@') continue;
    const target = host(i);
    const last = target.labels[target.labels.length - 1] as string;
    const name = target.labels.join('.');
    const path = chars[target.end] === '/';
    const second = target.labels[target.labels.length - 2];
    const isAddress =
      target.labels.length >= 2 &&
      second !== undefined &&
      /[a-z]/.test(second) &&
      !isLabel(chars[target.end]) &&
      ((target.labels[0] === 'www' && target.labels.length >= 2) || TOP_LEVEL_DOMAINS.includes(last) || (path && WORD_LIKE_DOMAINS.includes(last)));
    if (isAddress) {
      const end = path ? untilSpace(target.end) : target.end;
      take(i, end);
      if (!hostAllowed(name, allow)) add('web_address', slice(i, end));
    }
    i = Math.max(i, target.end - 1);
  }

  // Handles: "@name" that isn't the middle of an email address
  for (let i = 0; i < length; i += 1) {
    if (chars[i] !== '@' || taken[i] || isAsciiWord(chars[i - 1])) continue;
    let end = i + 1;
    while (isAsciiWord(chars[end]) || chars[end] === '_' || chars[end] === '.') end += 1;
    while (end > i + 1 && chars[end - 1] === '.') end -= 1;
    if (end - i - 1 < 3) continue;
    const value = slice(i, end);
    if (!allowedText(value)) add('social_handle', value);
  }

  // USSD codes: *123#, *123*4*5#
  for (let i = 0; i < length; i += 1) {
    if (chars[i] !== '*' || !isDigit(chars[i + 1])) continue;
    let at = i;
    while (chars[at] === '*' && isDigit(chars[at + 1])) {
      at += 1;
      while (isDigit(chars[at])) at += 1;
    }
    if (chars[at] !== '#') continue;
    const value = slice(i, at + 1);
    take(i, at + 1);
    if (!allowedText(value)) add('ussd_code', value);
    i = at;
  }

  // Phone and account numbers: 7 or more digits, alone or in groups with up to three separators between them
  for (let i = 0; i < length; i += 1) {
    if (!isDigit(chars[i]) || isDigit(chars[i - 1])) continue;
    const plus = chars[i - 1] === '+';
    const groups: string[] = [];
    let at = i;
    let end = i;
    let brackets = false;
    for (;;) {
      const start = at;
      while (isDigit(chars[at])) at += 1;
      groups.push(slice(start, at));
      end = at;
      let next = at;
      while (next - at < 3 && chars[next] !== undefined && NUMBER_SEPARATORS.includes(chars[next] as string)) next += 1;
      if (next === at || !isDigit(chars[next])) break;
      if (slice(at, next).includes('(') || slice(at, next).includes(')')) brackets = true;
      at = next;
    }
    const digits = groups.join('');
    const from = plus ? i - 1 : i;
    const value = slice(from, end);
    const wasTaken = taken.slice(from, end).some(Boolean);
    i = end - 1;
    if (digits.length < 7 || wasTaken) continue;
    if (!plus && !brackets && isDate(groups)) continue;
    if (!plus && !brackets && isAmount(chars, from, end)) continue;
    if (allow.entries.some((item) => digitsOf(item).length >= 7 && digitsOf(item) === digits)) continue;
    add('phone_or_account_number', value);
  }
  return found;
}

/** True when the number from `from` to `to` stands right after or right before a currency sign or word. */
function isAmount(chars: string[], from: number, to: number): boolean {
  let before = from - 1;
  if (chars[before] === ' ') before -= 1;
  const sign = chars[before];
  if (sign !== undefined && CURRENCY_SIGNS.includes(sign)) return true;
  if (isLetter(sign)) {
    let start = before;
    while (isLetter(chars[start - 1])) start -= 1;
    if (!isDigit(chars[start - 1]) && CURRENCY_WORDS.includes(chars.slice(start, before + 1).join(''))) return true;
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
export function placeholdersIn(text: string): string[] {
  const out: string[] = [];
  const pattern = /\{([^{}]*)\}/g;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    if (!out.includes(match[1] as string)) out.push(match[1] as string);
  }
  return out;
}
