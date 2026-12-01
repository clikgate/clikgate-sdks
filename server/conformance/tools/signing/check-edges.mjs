#!/usr/bin/env node
// Checks that the signing vectors say where every rule stops.
//
// A port of the signing core is held to the vectors. A port that is off by one somewhere (a reach one word too
// long, a count that starts at eight where it should start at seven) must fail a vector, or nobody will ever
// know. So this makes such changes to a copy of the compiled reference, one at a time, and runs the vector runner
// on each. A change that passes every vector is an edge the vectors don't pin: add a case for it (corpus.json
// `edges` is the place for the text rules), then run this again.
//
//   cd server/signing && node scripts/run-tests.mjs --compile-only && node ../conformance/tools/signing/check-edges.mjs
//
// It is not part of `npm test`: it runs the vector runner once for every change, which takes a few minutes.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const signing = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'signing');
const built = join(signing, '.test-dist');
if (!existsSync(join(built, 'test', 'vectors.test.js'))) {
  console.error('The signing core is not compiled. Run `node scripts/run-tests.mjs --compile-only` in server/signing.');
  process.exit(2);
}

/**
 * Each change: what it is, the compiled file, the text to find there (exactly once), and what to put in its
 * place. A change that a port could only make in two places at once gives two texts and two replacements.
 */
const CHANGES = [
  // The reaches and counts of the request rule
  ['request_reach - 1', 'data.js', 'export const REQUEST_REACH = 4;', 'export const REQUEST_REACH = 3;'],
  ['request_reach + 1', 'data.js', 'export const REQUEST_REACH = 4;', 'export const REQUEST_REACH = 5;'],
  ['request_gap - 1', 'data.js', 'export const REQUEST_GAP = 3;', 'export const REQUEST_GAP = 2;'],
  ['request_gap + 1', 'data.js', 'export const REQUEST_GAP = 3;', 'export const REQUEST_GAP = 4;'],
  ['report_reach - 1', 'data.js', 'export const REPORT_REACH = 8;', 'export const REPORT_REACH = 7;'],
  ['report_reach + 1', 'data.js', 'export const REPORT_REACH = 8;', 'export const REPORT_REACH = 9;'],
  ['negation_reach - 1', 'data.js', 'export const NEGATION_REACH = 12;', 'export const NEGATION_REACH = 11;'],
  ['negation_reach + 1', 'data.js', 'export const NEGATION_REACH = 12;', 'export const NEGATION_REACH = 13;'],
  ['condition_reach - 1', 'data.js', 'export const CONDITION_REACH = 30;', 'export const CONDITION_REACH = 29;'],
  ['condition_reach + 1', 'data.js', 'export const CONDITION_REACH = 30;', 'export const CONDITION_REACH = 31;'],
  ['warning_reach - 1', 'data.js', 'export const WARNING_REACH = 12;', 'export const WARNING_REACH = 11;'],
  ['warning_reach + 1', 'data.js', 'export const WARNING_REACH = 12;', 'export const WARNING_REACH = 13;'],
  ['joined_middle - 1', 'data.js', 'export const JOINED_MIDDLE = 3;', 'export const JOINED_MIDDLE = 2;'],
  ['joined_middle + 1', 'data.js', 'export const JOINED_MIDDLE = 3;', 'export const JOINED_MIDDLE = 4;'],
  ['a negation followed by a refusal: one word between at most', 'text.js', 'passed < 2 && open(next)', 'passed < 1 && open(next)'],
  ['a negation followed by a refusal: three words between', 'text.js', 'passed < 2 && open(next)', 'passed < 3 && open(next)'],
  ['a verb of its own before the asking word: two more words at most', 'text.js', 'ask - 1 - (k + 1) > 3)', 'ask - 1 - (k + 1) > 2)'],
  ['a verb of its own before the asking word: four more words', 'text.js', 'ask - 1 - (k + 1) > 3)', 'ask - 1 - (k + 1) > 4)'],
  ["the sender's own word between the asking word and the request is not looked for", 'text.js', "        for (let j = i + 1; j < at; j += 1)\n            if (group.firstPerson.has(stream[j]))\n                return false;", ''],
  ["the sender's own word left of the asking word is not looked for", 'text.js', 'if (stream[j + 1].breakBefore || group.firstPerson.has(token))', 'if (stream[j + 1].breakBefore)'],
  // Words
  ['a plural in es is not allowed', 'text.js', "key.length === want.length + 2 && key.endsWith('es'));", 'false);'],
  ['any two letters are taken for a plural', 'text.js', "key.length === want.length + 2 && key.endsWith('es'));", 'key.length === want.length + 2);'],
  ['any one letter is taken for a plural', 'text.js', "(key.length === want.length + 1 ? key.endsWith('s') :", '(key.length === want.length + 1 ? true :'],
  ['three line breaks are needed to end a sentence part', 'text.js', 'if (lineBreaks >= 2)', 'if (lineBreaks >= 3)'],
  ['three single characters are needed to join them', 'text.js', 'if (first !== undefined && run.length >= 2) {', 'if (first !== undefined && run.length >= 3) {'],
  [
    'two words are joined across a comma',
    'text.js',
    ["    if (next !== undefined && !next.breakBefore && !next.commaBefore && next.placeholder === undefined) {\n        const key = token.key + next.key;", "        if (next !== undefined && !next.breakBefore && !next.commaBefore && next.placeholder === undefined) {\n            keys.push(token.key + next.key);"],
    ["    if (next !== undefined && !next.breakBefore && next.placeholder === undefined) {\n        const key = token.key + next.key;", "        if (next !== undefined && !next.breakBefore && next.placeholder === undefined) {\n            keys.push(token.key + next.key);"],
  ],
  // The order a screen shows
  ['a line is turned only when it has three parts', 'text.js', 'if (turn && parts >= 2)', 'if (turn && parts >= 3)'],
  ['a digit before every letter is set from the left', 'text.js', 'let last = first === NEUTRAL ? LEFT : first;', 'let last = LEFT;'],
  // Contact details
  ['a number from six digits', 'text.js', 'if (all.length + values < 7)', 'if (all.length + values < 6)'],
  ['a number from eight digits', 'text.js', 'if (all.length + values < 7)', 'if (all.length + values < 8)'],
  ['two signs between the groups of a number', 'text.js', '|| others === 3)', '|| others === 2)'],
  ['four signs between the groups of a number', 'text.js', '|| others === 3)', '|| others === 4)'],
  ['a number of nine digits runs over a line break', 'text.js', 'if (total >= 10 || !lineBreakAfter.includes(true)) {', 'if (total >= 9 || !lineBreakAfter.includes(true)) {'],
  ['a number of ten digits does not run over a line break', 'text.js', 'if (total >= 10 || !lineBreakAfter.includes(true)) {', 'if (total >= 11 || !lineBreakAfter.includes(true)) {'],
  ['letters for digits in a run of two', 'text.js', 'if (end - i >= 3 && real >= 1', 'if (end - i >= 2 && real >= 1'],
  ['letters for digits in a run of four only', 'text.js', 'if (end - i >= 3 && real >= 1', 'if (end - i >= 4 && real >= 1'],
  ['letters for digits after a letter', 'text.js', '&& real < end - i && !isAsciiWord(chars[i - 1]) && !isAsciiWord(chars[end])) {', '&& real < end - i && !isAsciiWord(chars[end])) {'],
  ['an address of 100 characters', 'text.js', 'at - from < 200 && !isSpace(chars[at])', 'at - from < 100 && !isSpace(chars[at])'],
  ['an address of 300 characters', 'text.js', 'at - from < 200 && !isSpace(chars[at])', 'at - from < 300 && !isSpace(chars[at])'],
  ['a handle of two characters', 'text.js', 'if (end - i - 1 < 3)', 'if (end - i - 1 < 2)'],
  ['a handle of four characters', 'text.js', 'if (end - i - 1 < 3)', 'if (end - i - 1 < 4)'],
  ['years from 1901', 'text.js', 'value.length === 4 && inRange(value, 1900, 2100);', 'value.length === 4 && inRange(value, 1901, 2100);'],
  ['years to 2099', 'text.js', 'value.length === 4 && inRange(value, 1900, 2100);', 'value.length === 4 && inRange(value, 1900, 2099);'],
  ['years from 1899', 'text.js', 'value.length === 4 && inRange(value, 1900, 2100);', 'value.length === 4 && inRange(value, 1899, 2100);'],
  ['years to 2101', 'text.js', 'value.length === 4 && inRange(value, 1900, 2100);', 'value.length === 4 && inRange(value, 1900, 2101);'],
  ['an hour of 24', 'text.js', '!inRange(hour, 0, 23)', '!inRange(hour, 0, 24)'],
  ['a minute of 60', 'text.js', 'inRange(group, 0, 59)', 'inRange(group, 0, 60)'],
  ['an amount of eight digits at most', 'text.js', 'const MAX_AMOUNT_DIGITS = 9;', 'const MAX_AMOUNT_DIGITS = 8;'],
  ['an amount of ten digits', 'text.js', 'const MAX_AMOUNT_DIGITS = 9;', 'const MAX_AMOUNT_DIGITS = 10;'],
  // Placeholders
  ['a name brings three digits', 'data.js', 'campaign_name: { words: true, digits: 4 },', 'campaign_name: { words: true, digits: 3 },'],
  ['a name brings five digits', 'data.js', 'campaign_name: { words: true, digits: 4 },', 'campaign_name: { words: true, digits: 5 },'],
  // (An amount next to one digit of the text is a number from six digits on: five is the first count that differs)
  ['an amount brings five digits', 'data.js', 'reward_amount: { words: false, digits: 9 },', 'reward_amount: { words: false, digits: 5 },'],
  ['a colon always joins a placeholder', 'data.js', "export const PLACEHOLDER_SOFT_SIGNS = '.:';", "export const PLACEHOLDER_SOFT_SIGNS = '.';"],
  ['one character less of text as a phone shows it', 'data.js', 'export const MAX_SHOWN_TEXT_CODE_POINTS = 400_000;', 'export const MAX_SHOWN_TEXT_CODE_POINTS = 399_999;'],
  ['31 characters more of text as a phone shows it', 'data.js', 'export const MAX_SHOWN_TEXT_CODE_POINTS = 400_000;', 'export const MAX_SHOWN_TEXT_CODE_POINTS = 400_031;'],
  // What a phone accepts and shows
  ['an amount of 23 characters at most', 'verify.js', 'points.length > 24)', 'points.length > 23)'],
  ['an amount of 25 characters', 'verify.js', 'points.length > 24)', 'points.length > 25)'],
  ['a name with three digits', 'data.js', "campaign_name: { maxCharacters: 60, maxWords: 5, maxDigits: 2,", "campaign_name: { maxCharacters: 60, maxWords: 5, maxDigits: 3,"],
  ['a name with one digit', 'data.js', "campaign_name: { maxCharacters: 60, maxWords: 5, maxDigits: 2,", "campaign_name: { maxCharacters: 60, maxWords: 5, maxDigits: 1,"],
  ['a year in a name from 1901', 'data.js', 'export const VALUE_YEARS = [1900, 2100];', 'export const VALUE_YEARS = [1901, 2100];'],
  ['a year in a name to 2101', 'data.js', 'export const VALUE_YEARS = [1900, 2100];', 'export const VALUE_YEARS = [1900, 2101];'],
  ['a message is shown a second before its start', 'verify.js', 'return document.not_before === null || nowSeconds >= document.not_before;', 'return document.not_before === null || nowSeconds >= document.not_before - 1;'],
  ['a message is shown only a second after its start', 'verify.js', 'return document.not_before === null || nowSeconds >= document.not_before;', 'return document.not_before === null || nowSeconds > document.not_before;'],
  ['a message is shown in the second of its end', 'verify.js', 'document.not_after !== null && nowSeconds >= document.not_after)', 'document.not_after !== null && nowSeconds > document.not_after)'],
  // The signer
  ['a message that ends this second is signed', 'engine.js', 'else if (d.not_after !== null && d.not_after <= now)', 'else if (d.not_after !== null && d.not_after < now)'],
  ['a request that expires this second is refused', 'engine.js', 'if (request.expires_at < now)', 'if (request.expires_at <= now)'],
  ['299 seconds for the clocks', 'document.js', 'export const CLOCK_SECONDS = 300;', 'export const CLOCK_SECONDS = 299;'],
  ['301 seconds for the clocks', 'document.js', 'export const CLOCK_SECONDS = 300;', 'export const CLOCK_SECONDS = 301;'],
  ['a preview of 1,799 seconds', 'document.js', 'export const PREVIEW_SECONDS = 1800;', 'export const PREVIEW_SECONDS = 1799;'],
  ['49 link domains', 'request.js', 'export const MAX_LINK_DOMAINS = 50;', 'export const MAX_LINK_DOMAINS = 49;'],
  ['51 link domains', 'request.js', 'export const MAX_LINK_DOMAINS = 50;', 'export const MAX_LINK_DOMAINS = 51;'],
];

const copy = mkdtempSync(join(tmpdir(), 'clikgate-signing-edges-'));
cpSync(built, copy, { recursive: true });
writeFileSync(join(copy, 'package.json'), '{"type":"module"}\n');
// The tests of the runner that read cases. The one that holds the reference's own tables to data.json is left
// out: a number that is changed here is changed in the tables too, and it is the cases that must notice, not
// that comparison
const CASES = '^(documents|text|corpus|addresses|rules|requests|verification|transport)';
const run = () => {
  const done = spawnSync(process.execPath, ['--test', `--test-name-pattern=${CASES}`, join(copy, 'test', 'vectors.test.js')], { cwd: signing, encoding: 'utf8' });
  // Eight tests ran and none failed
  return done.status === 0 && /\n. pass 8\n/.test(done.stdout);
};

let problems = 0;
let tried = 0;
try {
  if (!run()) {
    console.error('The vector runner fails on the reference as it is. Run `npm test` first.');
    process.exit(2);
  }
  const only = process.argv.slice(2);
  for (const [name, file, find, replace] of CHANGES) {
    if (only.length > 0 && !only.some((word) => name.includes(word))) continue;
    tried += 1;
    const path = join(copy, 'src', file);
    const original = readFileSync(path, 'utf8');
    const finds = Array.isArray(find) ? find : [find];
    const replaces = Array.isArray(replace) ? replace : [replace];
    if (finds.some((text) => original.split(text).length !== 2)) {
      console.error(`does not apply any more (update this list): ${name}`);
      problems += 1;
      continue;
    }
    let changed = original;
    finds.forEach((text, index) => {
      changed = changed.replace(text, replaces[index]);
    });
    writeFileSync(path, changed);
    const passed = run();
    writeFileSync(path, original);
    if (passed) {
      console.error(`no vector notices: ${name}`);
      problems += 1;
    }
  }
} finally {
  rmSync(copy, { recursive: true, force: true });
}
if (problems > 0) {
  console.error(`${problems} of ${tried} changes to the rules pass every vector, or no longer apply.`);
  process.exit(1);
}
console.log(`every one of ${tried} small changes to the rules fails a vector`);
