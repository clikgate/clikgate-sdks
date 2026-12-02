#!/usr/bin/env node
// Builds the two generated data files of the signing core from pinned public data:
//
//   server/signing/src/unicode-data.ts   the folding table and the character classes of the text rules
//   server/signing/src/tlds.ts           the top-level domains
//
// The text rules must give one answer for one text in every language and on every runtime, so nothing in them
// asks the runtime about Unicode. Everything comes from these tables, which are made once, here, from one
// version of the Unicode Character Database, and then checked in. A port takes them from
// conformance/vectors/signing/fold.json and data.json and never from its own runtime.
//
//   node build-unicode-tables.mjs --download          fetch the pinned files into a temporary folder and build
//   node build-unicode-tables.mjs --ucd <folder>      build from files already fetched
//   node build-unicode-tables.mjs --ucd <folder> --check   fail when the checked-in files differ
//   … --tables-only                                    leave the top-level domains as they are (the root zone's
//                                                      list changes every day, and the pinned one can't be
//                                                      fetched again once it has)
//
// This is not part of `npm run vectors`: the tables change only when someone decides to move to a newer Unicode
// version or a newer list of top-level domains, and then every port takes the new tables with the new vectors.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const UNICODE_VERSION = '18.0.0';
/** Raised whenever the tables change. A signer reports it, so servers on different tables can be told apart. */
export const TABLE_VERSION = 3;

const SOURCES = {
  'UnicodeData.txt': { url: `https://www.unicode.org/Public/${UNICODE_VERSION}/ucd/UnicodeData.txt`, sha256: '0736451de439ae7baf1425136617da495e09ee5afbe6e394374db7009ea08950' },
  'CaseFolding.txt': { url: `https://www.unicode.org/Public/${UNICODE_VERSION}/ucd/CaseFolding.txt`, sha256: 'a004797658a457bec4dc11683e39f69249ea3b595b752dbea6721c4c9f587b0d' },
  'DerivedBidiClass.txt': { url: `https://www.unicode.org/Public/${UNICODE_VERSION}/ucd/extracted/DerivedBidiClass.txt`, sha256: 'd9e23222522551348ea1ccfbb4f62efbf98982afb95840f8959c08ed992c5607' },
  'DerivedCoreProperties.txt': { url: `https://www.unicode.org/Public/${UNICODE_VERSION}/ucd/DerivedCoreProperties.txt`, sha256: '09c928886a178fcafd93c29e4bd59073a058e5a100b716d425cb563ab50f68c9' },
  'confusables.txt': { url: `https://www.unicode.org/Public/${UNICODE_VERSION}/security/confusables.txt`, sha256: '6ed3ee967c9dfdf6677d563c9985182fbc50a2efb7d6059cd57b2e2ce18f5b92' },
  // The root zone's list changes every few weeks; this is the one the tables were made from
  'tlds-alpha-by-domain.txt': { url: 'https://data.iana.org/TLD/tlds-alpha-by-domain.txt', sha256: '8a75afeecd1e96babfe10927e11340f268f766c95fe54e5a26b4fc05297bd638' },
};

const args = process.argv.slice(2);
const check = args.includes('--check');
const tablesOnly = args.includes('--tables-only');
let folder = args.includes('--ucd') ? args[args.indexOf('--ucd') + 1] : null;
if (folder === null || folder === undefined) {
  if (!args.includes('--download')) {
    console.error('Give --ucd <folder with the pinned files> or --download.');
    process.exit(2);
  }
  folder = mkdtempSync(join(tmpdir(), 'clikgate-ucd-'));
  for (const [name, source] of Object.entries(SOURCES)) {
    if (tablesOnly && name === 'tlds-alpha-by-domain.txt') continue;
    const response = await fetch(source.url);
    if (!response.ok) throw new Error(`${source.url} answered ${response.status}`);
    writeFileSync(join(folder, name), Buffer.from(await response.arrayBuffer()));
  }
}
const read = (name) => {
  const path = join(folder, name);
  if (!existsSync(path)) throw new Error(`${name} is missing from ${folder}`);
  const bytes = readFileSync(path);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== SOURCES[name].sha256) throw new Error(`${name} is not the pinned file (sha256 ${digest})`);
  return bytes.toString('utf8');
};
const lines = (text) => text.split('\n').map((line) => line.replace(/#.*$/, '').trim()).filter((line) => line !== '');
const hex = (codePoint) => codePoint.toString(16).toUpperCase().padStart(4, '0');

// THE CHARACTER DATABASE

/** code point -> { name, gc, bidi, decomposition (code points, compatibility tag dropped), digit, numeric } */
const characters = new Map();
{
  let first = null;
  for (const line of read('UnicodeData.txt').split('\n')) {
    if (line === '') continue;
    const fields = line.split(';');
    const codePoint = parseInt(fields[0], 16);
    const name = fields[1];
    if (name.endsWith(', First>')) {
      first = codePoint;
      continue;
    }
    const entry = {
      name,
      gc: fields[2],
      bidi: fields[4],
      decomposition: fields[5] === '' ? null : fields[5].replace(/^<[^>]+>\s*/, '').split(' ').map((item) => parseInt(item, 16)),
      decimal: fields[6],
      digit: fields[7],
      numeric: fields[8],
    };
    if (name.endsWith(', Last>')) {
      // A range (ideographs, Hangul syllables, private use, surrogates): the same properties for every code point
      for (let point = first; point <= codePoint; point += 1) characters.set(point, { ...entry, name: name.replace(', Last>', '').replace('<', ''), decomposition: null });
      first = null;
    } else {
      characters.set(codePoint, entry);
    }
  }
}

const ignorable = new Set();
// Capitals and small letters, of every script that has the two: where a capital follows a small letter, two
// words that were written without a space part ("EnterYourPIN")
const capitals = new Set();
const smallLetters = new Set();
const PROPERTIES = { Default_Ignorable_Code_Point: ignorable, Uppercase: capitals, Lowercase: smallLetters };
for (const line of lines(read('DerivedCoreProperties.txt'))) {
  const [range, property] = line.split(';').map((item) => item.trim());
  const into = PROPERTIES[property];
  if (into === undefined) continue;
  const [low, high] = range.split('..').map((item) => parseInt(item, 16));
  for (let point = low; point <= (high ?? low); point += 1) into.add(point);
}
for (let point = 0; point < 0x80; point += 1) {
  if (capitals.has(point) !== (point >= 0x41 && point <= 0x5a) || smallLetters.has(point) !== (point >= 0x61 && point <= 0x7a)) throw new Error('the letters below U+0080 are not A to Z and a to z');
}
const inSet = (set) => {
  const out = [];
  for (const point of Array.from(set).sort((a, b) => a - b)) {
    if (point < 0x80) continue;
    const tail = out[out.length - 1];
    if (tail !== undefined && tail[1] === point - 1) tail[1] = point;
    else out.push([point, point]);
  }
  return out;
};
// The Hangul fillers are among them, and are not invisible in the way the others are: a screen draws each as a
// blank as wide as a letter. They are read as the space they are drawn as, and so are not dropped
const FILLERS = [0x115f, 0x1160, 0x3164, 0xffa0];
for (const point of FILLERS) {
  if (!ignorable.has(point)) throw new Error(`U+${point.toString(16)} is no longer a default ignorable code point`);
  ignorable.delete(point);
}
// What a screen draws nothing for and the Unicode data does not call ignorable: the controls from U+0080 to
// U+009F (U+0085 excepted, which is a line break) and the interlinear annotation characters. They are dropped
// like the invisible characters, so a word that one of them stands in is the word a reader sees. (U+007F, the
// one such character below U+0080, is dropped by the folding itself.)
const UNDRAWN = [
  [0x80, 0x84],
  [0x86, 0x9f],
  [0xfff9, 0xfffb],
];
for (const [low, high] of UNDRAWN) {
  for (let point = low; point <= high; point += 1) {
    if (ignorable.has(point)) throw new Error(`U+${point.toString(16)} is a default ignorable code point now`);
    ignorable.add(point);
  }
}

/**
 * The bidirectional class of every code point, assigned or not: a screen sets a code point that no character is
 * assigned to yet by the class of its block, so a table of the assigned ones alone would miss it.
 */
const BIDI_NAMES = { Left_To_Right: 'L', Right_To_Left: 'R', Arabic_Letter: 'AL', European_Terminator: 'ET', Boundary_Neutral: 'BN' };
const bidiClasses = [''];
const bidi = new Uint8Array(0x110000);
{
  const index = (name) => {
    if (!bidiClasses.includes(name)) bidiClasses.push(name);
    return bidiClasses.indexOf(name);
  };
  const fill = (range, name) => {
    const [low, high] = range.split('..').map((item) => parseInt(item, 16));
    bidi.fill(index(name), low, (high ?? low) + 1);
  };
  const text = read('DerivedBidiClass.txt').split('\n');
  // The defaults first, in the file's order (a later line is the more specific one), then what is listed
  for (const line of text) {
    const missing = /^# @missing: ([0-9A-F]+\.\.[0-9A-F]+); (\w+)$/.exec(line.trim());
    if (missing === null) continue;
    const name = BIDI_NAMES[missing[2]];
    if (name === undefined) throw new Error(`an unknown default class: ${missing[2]}`);
    fill(missing[1], name);
  }
  for (const line of lines(text.join('\n'))) {
    const [range, name] = line.split(';').map((item) => item.trim());
    fill(range, name);
  }
  if (bidi.includes(0)) throw new Error('a code point without a bidirectional class');
}
const bidiOf = (point) => bidiClasses[bidi[point]];

/** Full case folding (statuses C and F): what "the same letter, whatever its case" means. */
const caseFolding = new Map();
for (const line of lines(read('CaseFolding.txt'))) {
  const [source, status, target] = line.split(';').map((item) => item.trim());
  if (status === 'C' || status === 'F') caseFolding.set(parseInt(source, 16), target.split(' ').map((item) => parseInt(item, 16)));
}

/**
 * Look-alikes (Unicode's confusables): a single character that stands for one ASCII letter or digit, or for an
 * exclamation mark. The letters of Hangul are left out: a syllable comes apart into them by arithmetic, and what
 * it comes apart into must not fold again.
 */
const isJamo = (point) => (point >= 0x1100 && point <= 0x11ff) || (point >= 0xa960 && point <= 0xa97f) || (point >= 0xd7b0 && point <= 0xd7ff);
const BAR = 0x7c;
const EXCLAMATION = 0x21;
const confusable = new Map();
for (const line of lines(read('confusables.txt'))) {
  const [source, target] = line.split(';').map((item) => item.trim());
  const from = source.split(' ').map((item) => parseInt(item, 16));
  const to = target.split(' ').map((item) => parseInt(item, 16));
  if (from.length !== 1 || to.length !== 1 || from[0] < 0x80 || isJamo(from[0])) continue;
  const gc = characters.get(from[0])?.gc ?? 'Cn';
  if (to[0] === EXCLAMATION) {
    // A letter that is drawn as an exclamation mark is read as one: between two letters it stands for an i
    if (!/^(Z|C)/.test(gc)) confusable.set(from[0], [EXCLAMATION]);
    continue;
  }
  const letter = String.fromCodePoint(to[0]);
  if (!/^[A-Za-z0-9]$/.test(letter)) continue;
  // Punctuation, spaces, controls and currency signs keep their own job in a text (a danda ends a sentence, a
  // naira sign marks an amount); letters, marks, numbers and the other symbols are read as what they look like
  if (/^(P|Z|C)/.test(gc) || gc === 'Sc') continue;
  // A sign that is drawn as an upright stroke is read as a bar, which between two letters stands for an l or
  // an i ("P|N"), and by itself parts two words as before
  if ((gc === 'Sm' || gc === 'So') && (letter === 'l' || letter === 'I' || letter === '1')) confusable.set(from[0], [BAR]);
  else confusable.set(from[0], to);
}

// WHAT THE DATABASE DOESN'T SAY

const cp = (text) => Array.from(text, (char) => char.codePointAt(0));
/** Letters that stand for a Latin letter in the languages this is used for, and have no decomposition. */
const CURATED = new Map(
  Object.entries({
    'ı': 'i', 'ȷ': 'j', 'ɑ': 'a', 'ɡ': 'g', 'ŋ': 'n', 'Ŋ': 'n', 'ǝ': 'e', 'Ǝ': 'e', 'ə': 'e', 'Ə': 'e', 'ɛ': 'e', 'Ɛ': 'e', 'ɔ': 'o', 'Ɔ': 'o',
    'ɓ': 'b', 'Ɓ': 'b', 'ɗ': 'd', 'Ɗ': 'd', 'ƙ': 'k', 'Ƙ': 'k', 'ƴ': 'y', 'Ƴ': 'y', 'ɣ': 'g', 'Ɣ': 'g', 'ɖ': 'd', 'Ɖ': 'd', 'ʋ': 'v', 'Ʋ': 'v',
    'æ': 'ae', 'Æ': 'ae', 'œ': 'oe', 'Œ': 'oe', 'ð': 'd', 'Ð': 'd',
    // A thorn is read as the p it looks like, a turned i as an i
    'þ': 'p', 'Þ': 'p', 'ᴉ': 'i',
    // Greek and Cyrillic letters that read as Latin ones where the look-alike data keeps them apart
    'α': 'a', 'ι': 'i', 'κ': 'k', 'ν': 'v', 'τ': 't', 'υ': 'u', 'Η': 'h', 'Κ': 'k', 'Μ': 'm', 'Ν': 'n', 'Τ': 't', 'Χ': 'x', 'Β': 'b', 'Ζ': 'z',
    'В': 'b', 'К': 'k', 'М': 'm', 'Н': 'h', 'Т': 't', 'Х': 'x', 'У': 'y', 'һ': 'h',
    // Letters used for the Latin letter they mirror, and the round letters with a stroke through them
    'И': 'n', 'и': 'n', 'Я': 'r', 'я': 'r', 'θ': 'o', 'Θ': 'o', 'ϴ': 'o', 'Ө': 'o', 'ө': 'o', 'Ѳ': 'o', 'ѳ': 'o',
  }).map(([from, to]) => [from.codePointAt(0), cp(to)]),
);
/** Signs that are read as an ASCII sign or letter, by code point (so that no editor can change one for another). */
const SIGNS = new Map([
  // Upright strokes that the look-alike data doesn't read as a sign: a bar. (The dandas of the Indic scripts are
  // drawn the same way and are not here: a danda ends a sentence.)
  ...[0x00a6, 0x05c0, 0x2016, 0x23b8, 0x23b9, 0x23d0, 0x2502, 0x2503, 0x2575, 0x2577, 0x2579, 0x257b, 0x2758, 0x2759, 0x275a, 0xfe31, 0xfe32, 0xfe33].map((point) => [point, [BAR]]),
  // Circles: read as an o
  ...[0x25cb, 0x25cc, 0x25cd, 0x25ce, 0x25cf, 0x25ef, 0x26aa, 0x26ab, 0x26ac, 0x2b24, 0x2b55, 0x2b58, 0x1f518, 0x1f534, 0x1f535, 0x1f7e0, 0x1f7e1, 0x1f7e2, 0x1f7e3, 0x1f7e4].map((point) => [
    point,
    cp('o'),
  ]),
  // An inverted exclamation mark between two letters is an i
  [0x00a1, [EXCLAMATION]],
  // The full stops of other scripts that a browser reads as the dot of a web address
  [0x3002, cp('.')],
  [0xff61, cp('.')],
]);

const LETTER = /^LATIN (?:SMALL|CAPITAL) LETTER (?:(?:OPEN|SCRIPT|DOTLESS|REVERSED) )?([A-Z])(?: WITH .+)?$/;
const SMALL_CAPITAL = /^LATIN LETTER SMALL CAPITAL ([A-Z])$/;
const ENCLOSED = /^(?:NEGATIVE )?(?:CIRCLED|SQUARED|PARENTHESIZED) LATIN (?:SMALL|CAPITAL) LETTER ([A-Z])$/;
const REGIONAL = /^REGIONAL INDICATOR SYMBOL LETTER ([A-Z])$/;
function byName(name) {
  const match = LETTER.exec(name) ?? SMALL_CAPITAL.exec(name) ?? ENCLOSED.exec(name) ?? REGIONAL.exec(name);
  return match === null ? null : [match[1].toLowerCase().codePointAt(0)];
}

// THE FOLDING TABLE

/** One step for one code point; null when nothing applies. */
function step(point) {
  if (point < 0x80) return point >= 0x41 && point <= 0x5a ? [point + 0x20] : null;
  if (ignorable.has(point)) return [];
  if (FILLERS.includes(point)) return [0x20];
  const entry = characters.get(point);
  if (entry === undefined) return null;
  // Hangul syllables come apart by arithmetic, in the folding itself
  if (point >= 0xac00 && point <= 0xd7a3) return null;
  // A sign listed by hand is read as listed, whatever it decomposes to (a vertical dash is drawn as a bar)
  if (SIGNS.has(point)) return SIGNS.get(point);
  if (entry.decomposition !== null) return entry.decomposition;
  if (entry.decimal !== '') return [0x30 + Number(entry.decimal)];
  if (CURATED.has(point)) return CURATED.get(point);
  if (entry.digit !== '') return [0x30 + Number(entry.digit)];
  if ((entry.gc === 'No' || entry.gc === 'Nl') && /^[0-9]{1,2}$/.test(entry.numeric)) return cp(entry.numeric);
  if (confusable.has(point)) return confusable.get(point);
  const named = byName(entry.name);
  if (named !== null) return named;
  if (caseFolding.has(point)) return caseFolding.get(point);
  return null;
}

function foldOne(point) {
  let current = [point];
  for (let round = 0; round < 12; round += 1) {
    let changed = false;
    const next = [];
    for (const item of current) {
      const mapped = step(item);
      if (mapped === null) next.push(item);
      else {
        changed = true;
        next.push(...mapped);
      }
    }
    current = next;
    if (!changed) return current;
  }
  throw new Error(`folding U+${hex(point)} does not settle`);
}

const isMark = (point) => {
  const entry = characters.get(point);
  return entry !== undefined && (entry.gc === 'Mn' || entry.gc === 'Me') && !ignorable.has(point);
};
/** Every run of marks in ascending order, as folding leaves a text: the order marks were typed in never matters. */
function sortMarks(points) {
  const out = [...points];
  for (let i = 0; i < out.length; ) {
    if (!isMark(out[i])) {
      i += 1;
      continue;
    }
    let end = i;
    while (end < out.length && isMark(out[end])) end += 1;
    out.splice(i, end - i, ...out.slice(i, end).sort((a, b) => a - b));
    i = end;
  }
  return out;
}

const map = new Map();
for (const point of [...characters.keys()].sort((a, b) => a - b)) {
  if (point >= 0xd800 && point <= 0xdfff) continue;
  if (ignorable.has(point)) continue;
  const folded = sortMarks(foldOne(point));
  if (folded.length !== 1 || folded[0] !== point) map.set(point, folded);
}
// Folding a folded text changes nothing
const settled = (point, item) => {
  const again = foldOne(item);
  if (again.length !== 1 || again[0] !== item) throw new Error(`U+${hex(point)} folds to U+${hex(item)}, which folds again`);
};
for (const [point, folded] of map) for (const item of folded) settled(point, item);
// The same for what a Hangul syllable comes apart into, which the folding does by arithmetic
for (let point = 0xac00; point <= 0xd7a3; point += 1) {
  const index = point - 0xac00;
  settled(point, 0x1100 + Math.floor(index / 588));
  settled(point, 0x1161 + Math.floor((index % 588) / 28));
  if (index % 28 !== 0) settled(point, 0x11a7 + (index % 28));
}

// CLASSES

function ranges(test) {
  const out = [];
  let low = -1;
  let last = -1;
  for (const point of [...characters.keys()].sort((a, b) => a - b)) {
    if (point < 0x80 || !test(point, characters.get(point))) continue;
    if (point === last + 1) last = point;
    else {
      if (low >= 0) out.push([low, last]);
      low = point;
      last = point;
    }
  }
  if (low >= 0) out.push([low, last]);
  return out;
}
const setRanges = (set) => {
  const out = [];
  for (const point of [...set].sort((a, b) => a - b)) {
    const tail = out[out.length - 1];
    if (tail !== undefined && tail[1] === point - 1) tail[1] = point;
    else out.push([point, point]);
  }
  return out;
};

const remove = setRanges(ignorable);
// Accents, tone marks and enclosing marks: kept in a folded text, set aside when a word is compared
const marks = ranges((point, entry) => (entry.gc === 'Mn' || entry.gc === 'Me') && !ignorable.has(point));
// What ends a word, from U+0080 up: punctuation, symbols, spaces, controls. Letters, marks and numbers don't
const separators = ranges((point, entry) => /^(P|S|Z)/.test(entry.gc) || entry.gc === 'Cc' || entry.gc === 'Cf' || entry.gc === 'Co');
// What a screen sets from right to left, or what parts a line that is set so: every code point of bidirectional
// class R, AL or AN, punctuation and the code points nobody is assigned to yet included. The two direction marks
// of these classes are left out: they are listed by themselves
const rightToLeft = [];
for (let point = 0x80; point <= 0x10ffff; point += 1) {
  const name = bidiOf(point);
  if ((name !== 'R' && name !== 'AL' && name !== 'AN') || point === 0x061c || point === 0x200f) continue;
  const tail = rightToLeft[rightToLeft.length - 1];
  if (tail !== undefined && tail[1] === point - 1) tail[1] = point;
  else rightToLeft.push([point, point]);
}

// How a screen sets every other code point, by its bidirectional class and by nothing else: a letter of any
// script from the left (class L), a European digit as a digit (EN), a mark with what it stands on (NSM).
// Everything that is in none of these and not right-to-left is neutral. What a character is read as (the folding
// table) says nothing about where a screen puts it
const byClass = (wanted) => {
  const out = [];
  for (let point = 0x80; point <= 0x10ffff; point += 1) {
    if (bidiOf(point) !== wanted) continue;
    const tail = out[out.length - 1];
    if (tail !== undefined && tail[1] === point - 1) tail[1] = point;
    else out.push([point, point]);
  }
  return out;
};
const leftToRight = byClass('L');
const europeanNumbers = byClass('EN');
const nonspacingMarks = byClass('NSM');

// TOP-LEVEL DOMAINS

const tldLines = tablesOnly ? ['# Version 0'] : read('tlds-alpha-by-domain.txt').split('\n');
const tldVersion = /Version (\d+)/.exec(tldLines[0])?.[1] ?? '';
const tlds = tldLines
  .slice(1)
  .map((line) => line.trim().toLowerCase())
  .filter((line) => line !== '');
/** A label in its own letters from its ASCII form (RFC 3492), done here so that no runtime's own table decides. */
function fromPunycode(label) {
  const BASE = 36;
  const T_MIN = 1;
  const T_MAX = 26;
  const out = [];
  const cut = label.lastIndexOf('-');
  for (let i = 0; i < cut; i += 1) out.push(label.charCodeAt(i));
  let n = 128;
  let bias = 72;
  let i = 0;
  let first = true;
  for (let at = cut < 0 ? 0 : cut + 1; at < label.length; ) {
    const old = i;
    let weight = 1;
    for (let k = BASE; ; k += BASE) {
      if (at >= label.length) throw new Error(`not punycode: ${label}`);
      const code = label.charCodeAt(at);
      at += 1;
      const digit = code >= 0x30 && code <= 0x39 ? code - 22 : code >= 0x61 && code <= 0x7a ? code - 0x61 : -1;
      if (digit < 0) throw new Error(`not punycode: ${label}`);
      i += digit * weight;
      const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
      if (digit < t) break;
      weight *= BASE - t;
    }
    const length = out.length + 1;
    let delta = Math.floor((i - old) / (first ? 700 : 2));
    first = false;
    delta += Math.floor(delta / length);
    let k = 0;
    while (delta > ((BASE - T_MIN) * T_MAX) >> 1) {
      delta = Math.floor(delta / (BASE - T_MIN));
      k += BASE;
    }
    bias = k + Math.floor(((BASE - T_MIN + 1) * delta) / (delta + 38));
    n += Math.floor(i / length);
    i %= length;
    out.splice(i, 0, n);
    i += 1;
  }
  return String.fromCodePoint(...out);
}
// A name in another script is in the list in its ASCII form (xn--…); a text shows it in its own letters
const unicodeTlds = tlds.filter((name) => name.startsWith('xn--')).map((name) => fromPunycode(name.slice(4)));

// WRITE

const pairs = (list) => list.map(([low, high]) => (low === high ? hex(low) : `${hex(low)}-${hex(high)}`)).join(' ');
const mapText = [...map].map(([point, folded]) => `${hex(point)}=${folded.map(hex).join('+')}`).join(' ');
const wrap = (text, width = 116) => {
  const out = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line !== '' && line.length + 1 + word.length > width) {
      out.push(line);
      line = word;
    } else line = line === '' ? word : `${line} ${word}`;
  }
  if (line !== '') out.push(line);
  return out;
};
const constant = (name, comment, text) => `/** ${comment} */\nexport const ${name} =\n${wrap(text).map((line) => `  '${line} ' +`).join('\n')}\n  '';\n`;

const unicodeFile = `// GENERATED by server/conformance/tools/signing/build-unicode-tables.mjs from the Unicode Character Database
// ${UNICODE_VERSION} (UnicodeData, CaseFolding, DerivedCoreProperties, DerivedBidiClass, confusables). Do not edit: change the tool, run it,
// and raise TABLE_VERSION. Every port reads the same tables from conformance/vectors/signing/fold.json and
// data.json; none asks its runtime about Unicode.

export const UNICODE_VERSION = '${UNICODE_VERSION}';
/** Raised whenever a table changes. */
export const TABLE_VERSION = ${TABLE_VERSION};

${constant('FOLD_REMOVE_TEXT', 'Code points that are dropped (hex ranges): invisible characters, direction marks, variation selectors, tags, and the controls a screen draws nothing for.', pairs(remove))}
${constant(
  'FOLD_MAP_TEXT',
  'What each other code point is read as: `code point=code point+code point`. Decomposed, look-alikes to the Latin letter or digit they stand for, lowercase, digits of every script to 0-9. A code point that isn’t listed stays as it is.',
  mapText,
)}
${constant('MARKS_TEXT', 'Accents, tone marks and enclosing marks (hex ranges).', pairs(marks))}
${constant('SEPARATORS_TEXT', 'What ends a word, from U+0080 up (hex ranges): punctuation, symbols, spaces and controls.', pairs(separators))}
${constant(
  'RIGHT_TO_LEFT_TEXT',
  'What a screen sets from right to left (hex ranges): every code point of bidirectional class R, AL or AN, without the direction marks.',
  pairs(rightToLeft),
)}
${constant('LEFT_TO_RIGHT_TEXT', 'What a screen sets from left to right, from U+0080 up (hex ranges): every code point of bidirectional class L.', pairs(leftToRight))}
${constant('EUROPEAN_NUMBERS_TEXT', 'What a screen sets as a digit, from U+0080 up (hex ranges): every code point of bidirectional class EN.', pairs(europeanNumbers))}
${constant('NONSPACING_MARKS_TEXT', 'What a screen sets with the character it stands on (hex ranges): every code point of bidirectional class NSM.', pairs(nonspacingMarks))}
${constant('CAPITALS_TEXT', 'Capitals, from U+0080 up (hex ranges): every code point with the Uppercase property.', pairs(inSet(capitals)))}
${constant('SMALL_LETTERS_TEXT', 'Small letters, from U+0080 up (hex ranges): every code point with the Lowercase property.', pairs(inSet(smallLetters)))}
`;

const tldFile = `// GENERATED by server/conformance/tools/signing/build-unicode-tables.mjs from the root zone's list of top-level
// domains (https://data.iana.org/TLD/tlds-alpha-by-domain.txt), version ${tldVersion}. Do not edit.

/** The version of the list these were taken from (its date and serial). */
export const TLD_LIST_VERSION = '${tldVersion}';

${constant('TLDS_TEXT', 'Every top-level domain, lowercase, in its ASCII form.', tlds.join(' '))}
${constant('UNICODE_TLDS_TEXT', 'The top-level domains of other scripts, in their own letters.', unicodeTlds.join(' '))}
`;

const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'signing', 'src');
let stale = 0;
for (const [name, text] of tablesOnly ? [['unicode-data.ts', unicodeFile]] : [
  ['unicode-data.ts', unicodeFile],
  ['tlds.ts', tldFile],
]) {
  const path = join(src, name);
  if (check) {
    if (!existsSync(path) || readFileSync(path, 'utf8') !== text) {
      console.error(`stale: server/signing/src/${name}`);
      stale += 1;
    }
  } else writeFileSync(path, text);
}
if (stale > 0) process.exit(1);
console.log(
  `${check ? 'up to date' : 'wrote'}: Unicode ${UNICODE_VERSION}, table ${TABLE_VERSION}: ${map.size} folded code points, ${remove.length} removed ranges, ${marks.length} mark ranges, ${separators.length} separator ranges, ${rightToLeft.length} right-to-left ranges` +
    (tablesOnly ? '; the list of top-level domains was left as it is' : `; ${tlds.length} top-level domains (${unicodeTlds.length} in other scripts), list ${tldVersion}`),
);
