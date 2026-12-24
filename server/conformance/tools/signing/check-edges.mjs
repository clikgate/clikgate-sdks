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
  ['report_reach - 1', 'data.js', 'export const REPORT_REACH = 10;', 'export const REPORT_REACH = 9;'],
  ['report_reach + 1', 'data.js', 'export const REPORT_REACH = 10;', 'export const REPORT_REACH = 11;'],
  ['negation_reach - 1', 'data.js', 'export const NEGATION_REACH = 12;', 'export const NEGATION_REACH = 11;'],
  ['negation_reach + 1', 'data.js', 'export const NEGATION_REACH = 12;', 'export const NEGATION_REACH = 13;'],
  ['condition_reach - 1', 'data.js', 'export const CONDITION_REACH = 30;', 'export const CONDITION_REACH = 29;'],
  ['condition_reach + 1', 'data.js', 'export const CONDITION_REACH = 30;', 'export const CONDITION_REACH = 31;'],
  ['warning_reach - 1', 'data.js', 'export const WARNING_REACH = 12;', 'export const WARNING_REACH = 11;'],
  ['warning_reach + 1', 'data.js', 'export const WARNING_REACH = 12;', 'export const WARNING_REACH = 13;'],
  ['joined_middle - 1', 'data.js', 'export const JOINED_MIDDLE = 3;', 'export const JOINED_MIDDLE = 2;'],
  ['joined_middle + 1', 'data.js', 'export const JOINED_MIDDLE = 3;', 'export const JOINED_MIDDLE = 4;'],
  ['a negation followed by a refusal: one word between at most', 'text.js', 'passed < 2 && inClause(next) && !group.refusals.has(stream[next])', 'passed < 1 && inClause(next) && !group.refusals.has(stream[next])'],
  ['a negation followed by a refusal: three words between', 'text.js', 'passed < 2 && inClause(next) && !group.refusals.has(stream[next])', 'passed < 3 && inClause(next) && !group.refusals.has(stream[next])'],
  ["the sender's own word between the asking word and the request is not looked for", 'text.js', "        for (let j = i + 1; j < at; j += 1)\n            if (group.firstPerson.has(stream[j]))\n                return false;", ''],
  ["the sender's own word left of the asking word is not looked for", 'text.js', 'if (group.firstPerson.has(token)) {', 'if (false) {'],
  ['the reader needs it wherever the word for the reader stands', 'text.js', 'if (i === 0 || reader.breakBefore || reader.commaBefore)', 'if (true)'],
  ['a word that opens a clause counts wherever it stands', 'text.js', 'return (group.openers.has(before) || group.conjunctions.has(before)) && (i === 1 || before.breakBefore || before.commaBefore);', 'return group.openers.has(before) || group.conjunctions.has(before);'],
  ['a word that opens a clause never counts', 'text.js', 'return (group.openers.has(before) || group.conjunctions.has(before)) && (i === 1 || before.breakBefore || before.commaBefore);', 'return false;'],
  ['a word that starts a clause anywhere must stand first', 'text.js', 'if (group.subordinators.has(before))\n        return true;', 'if (group.subordinators.has(before) && (i === 1 || before.breakBefore || before.commaBefore))\n        return true;'],
  ['a condition before the reader does not count', 'text.js', 'if (strictAt(stream, i - condition.bares.length, condition))\n            return true;\n    return (group.openers', 'if (false)\n            return true;\n    return (group.openers'],
  ["the reader's own words include the forms of somebody else", 'data.js', "const EN_OWN = ['need', 'require', 'request'];", "const EN_OWN = ['need', 'needs', 'require', 'requires', 'request', 'requests'];"],
  ['the words between the pieces of an entry count as words of the entry', 'text.js', 'pieces[at] = bestPieces;', 'pieces[at] = [[at, bestEnd]];'],
  ['a verb of its own does not look at the first word of the request', 'text.js', 'if (!stream[j].breakBefore && (group.to.has(stream[j]) || group.conjunctions.has(stream[j]))) {', 'if (j < at && (group.to.has(stream[j]) || group.conjunctions.has(stream[j]))) {'],
  ['the asking word itself announces nothing', 'text.js', 'let announced = group.announcing.has(stream[ask]);', 'let announced = false;'],
  ['an entry over a placeholder is passed over whenever the placeholder asked, excused or not', 'text.js', 'found.get(`${family}:${place(j)}:value`)?.excused === false;', 'found.has(`${family}:${place(j)}:value`);'],
  ['a marked word is no start of a secret of several words either', 'text.js', 'marked: end === at + 1 && token.raw !== token.bare ? token.raw : null', 'marked: token.raw !== token.bare ? token.raw : null'],
  [
    'only the first sign that ends a sentence part makes it a question',
    'text.js',
    'pendingBreak = true;\n            if (QUESTION_MARKS.includes(char))',
    'const firstEnd = !pendingBreak;\n            pendingBreak = true;\n            if (firstEnd && QUESTION_MARKS.includes(char))',
  ],
  ['an allowed phrase without spaces is taken out and what stood around it joins', 'text.js', "run = run.split(phrase.run).join(' ');", "run = run.split(phrase.run).join('');"],
  // What stands between two words
  ['an invisible character leaves no space in any reading', 'text.js', 'if (apart && last !== undefined && isWordPoint(last))', 'if (false)'],
  ['a capital parts nothing', 'text.js', "if (upper(char) && (lower(chars[i - 1]) || last))", 'if (false)'],
  ['the last capital of a run stays with the word after it', 'text.js', "        if (last)\n            out += ' ';", ''],
  ['a word never ends where a letter and a digit meet', 'text.js', 'if (lettersAndDigits)', 'if (false)'],
  ['only a letter a to z and a digit part', 'text.js', 'if (digits && !isMark(char.codePointAt(0))) {', 'if (digits && isAsciiWord(char)) {'],
  ['a capital of another style of letter is no capital', 'text.js', 'inRanges(codePoint, CAPITALS)', 'false'],
  ['a small letter of another style of letter is no small letter', 'text.js', 'inRanges(codePoint, SMALL_LETTERS)', 'false'],
  ['a pause ends a sentence part wherever it stands', 'text.js', 'if (lineStart && !open)\n                pendingBreak = true;', 'if (!open)\n                pendingBreak = true;'],
  ['a pause never ends a sentence part', 'text.js', 'if (lineStart && !open)\n                pendingBreak = true;', ''],
  ['two full stops end a sentence part', 'text.js', 'const ending = CLAUSE_ENDS.includes(char) && !between && !ellipsis;', 'const ending = CLAUSE_ENDS.includes(char) && !between;'],
  ['a full stop after a word that never ends a sentence ends one', 'text.js', 'if (ending && !open) {', 'if (ending) {'],
  ['a pause at the start of a line ends a sentence part after a word that never ends one', 'text.js', 'if (lineStart && !open)', 'if (lineStart)'],
  ['a blank line ends a sentence part after a word that never ends one', 'text.js', 'if (lineBreaks >= 2 && !open)', 'if (lineBreaks >= 2)'],
  ['a word that is left out does not stand between', 'text.js', '// A word that is left out stands between its neighbours like a sign\n            afterWord = false;', '// A word that is left out stands between its neighbours like a sign'],
  ['a pause does not stand between a word that never ends a sentence and a full stop', 'text.js', '        lineBreaks = 0;\n        afterWord = false;\n        const between = isWordChar(chars[i - 1]) && isWordChar(chars[i + 1]);\n        if (PAUSES.includes(char)) {', '        lineBreaks = 0;\n        const between = isWordChar(chars[i - 1]) && isWordChar(chars[i + 1]);\n        if (PAUSES.includes(char)) {\n            if (lineStart && !open)\n                pendingBreak = true;\n            if (!between)\n                pendingPause = true;\n            lineStart = false;\n            continue;\n        }\n        afterWord = false;\n        if (PAUSES.includes(char)) {'],
  ['what a later reading excuses, it excuses for the reading that found the request first', 'text.js', 'else if (isExcused && earlier.reading === index)', 'else if (isExcused)'],
  ['a later reading that finds no excuse reports what an earlier reading excused', 'text.js', 'else if (isExcused && earlier.reading === index)\n                earlier.excused = true;', 'else if (!isExcused)\n                earlier.excused = false;'],
  ['a word that a reading made is a word of a list', 'text.js', 'token !== undefined && token.cut !== true && (', 'token !== undefined && ('],
  ['a word that a reading made may stand in an entry of several words', 'text.js', 'if (token.cut === true || (j > 0 && token.breakBefore))', 'if (j > 0 && token.breakBefore)'],
  ['an allowed phrase is looked for in the reading that found the blocked word', 'text.js', 'const covered = places(text.families[index]);', 'const covered = allowedPlaces(stream, list);'],
  ['an allowed phrase is looked for in the reading that found the request', 'text.js', 'const covered = places(family);', 'const covered = allowedPlaces(stream, list);'],
  ['the delete character is a character like any other', 'text.js', 'else if (codePoint === 0x7f || inRanges(codePoint, FOLD_REMOVE)) {', 'else if (codePoint > 0x7f && inRanges(codePoint, FOLD_REMOVE)) {'],
  // The shapes of a negation and of a warning
  ['a comma after a negated word is crossed before any request entry', 'text.js', 'next.commaBefore ? listed(group, stream, i + 1, requests) : group.conjunctions.has(next)', 'next.commaBefore || group.conjunctions.has(next)'],
  ['a comma between two verbs of reaching somebody is not crossed', 'text.js', 'const reaching = group.linked.has(current) && group.linked.has(next);', 'const reaching = false;'],
  ['a conjunction before a verb of reaching somebody is not passed', 'text.js', '|| group.ask.has(next) || group.linked.has(next))) {', '|| group.ask.has(next))) {'],
  ['three words may stand between a negation and the word it stands just before', 'text.js', 'passed <= 2 && i >= 0 && together(stream, i, at)', 'passed <= 3 && i >= 0 && together(stream, i, at)'],
  ['one word may stand between a negation and the word it stands just before', 'text.js', 'passed <= 2 && i >= 0 && together(stream, i, at)', 'passed <= 1 && i >= 0 && together(stream, i, at)'],
  ['a telling-off after a negation tells off', 'text.js', 'return negationJustBefore(group, stream, start) ? -1 : start;', 'return start;'],
  ['the sender is never what somebody is not', 'text.js', 'return together(stream, next, next + 1) && group.firstPerson.has(stream[next + 1]) ? next + 2 : -1;', 'return -1;'],
  ['a condition before the one who asks is looked for only directly before it', 'text.js', 'const article = i >= 0 && (group.articles.has(stream[i]) || group.determiners.has(stream[i]));', 'const article = false;'],
  ['a verdict before a condition warns of nothing', 'text.js', 'if (from >= 0 && verdictAt(group, stream, from) === before + 1)', 'if (false)'],
  ['a telling-off before a condition takes no pronoun', 'text.js', 'if (group.pronouns.has(stream[before]) || group.objects.has(stream[before]))\n            before -= 1;', ''],
  ['three small words may stand between a warning and the one who asks', 'text.js', 'passed < 2 && i >= 0 && (group.determiners.has(stream[i])', 'passed < 3 && i >= 0 && (group.determiners.has(stream[i])'],
  ['one small word may stand between a warning and the one who asks', 'text.js', 'passed < 2 && i >= 0 && (group.determiners.has(stream[i])', 'passed < 1 && i >= 0 && (group.determiners.has(stream[i])'],
  ['a comma may stand between a warning and the one who asks', 'text.js', 'if (i < 0 || !together(stream, i, subject))', 'if (i < 0)'],
  ['a caution after a negation warns', 'text.js', '(group.cautions.has(stream[i]) && !negationJustBefore(group, stream, i))', 'group.cautions.has(stream[i])'],
  ['a caution warns before the one who asks wherever a telling-off does not', 'text.js', 'return tellingEnding(group, stream, i) >= 0 || (group.cautions.has(stream[i]) && !negationJustBefore(group, stream, i));', 'return tellingEnding(group, stream, i) >= 0;'],
  ['a caution that goes on warns', 'text.js', 'return caution + 1 === stream.length || stream[caution + 1].breakBefore;', 'return true;'],
  ['the reader may not stand before the negation of a refusal', 'text.js', 'if (inClause(start + 1) && group.secondPerson.has(stream[start]))', 'if (false)'],
  ['a word of what not to do is passed over when it is an auxiliary too', 'text.js', 'inClause(next) && !group.refusals.has(stream[next]) && (group.auxiliaries.has(stream[next])', 'inClause(next) && (group.auxiliaries.has(stream[next])'],
  ['four words may follow what not to do', 'text.js', 'return !inClause(next + 4);', 'return !inClause(next + 5);'],
  ['two words may follow what not to do', 'text.js', 'return !inClause(next + 4);', 'return !inClause(next + 3);'],
  ['a telling-off warns whatever follows it', 'text.js', 'if (!inClause(end))\n        return true;', 'return true;'],
  ['a telling-off needs a word of the one who asks after its article', 'text.js', '(!inClause(end + 1) || group.neutral.has(stream[end + 1]))', '(inClause(end + 1) && group.neutral.has(stream[end + 1]))'],
  ['somebody who pretends must ask with an asking form', 'text.js', 'if (!joined && !posing && !group.askingForms.has(stream[ask]))', 'if (!joined && !group.askingForms.has(stream[ask]))'],
  ['seven words may follow the verb of the one who asks', 'text.js', 'if (until - (k + 1) > 6)', 'if (until - (k + 1) > 7)'],
  ['five words may follow the verb of the one who asks', 'text.js', 'if (until - (k + 1) > 6)', 'if (until - (k + 1) > 5)'],
  ['four words may stand between the one who pretends and the sender', 'text.js', 'passed <= 3 && k >= 0 && together(stream, k, j)', 'passed <= 4 && k >= 0 && together(stream, k, j)'],
  ['two words may stand between the one who pretends and the sender', 'text.js', 'passed <= 3 && k >= 0 && together(stream, k, j)', 'passed <= 2 && k >= 0 && together(stream, k, j)'],
  ['the word claiming pretends by itself', 'data.js', "'claiming to'", "'claiming'"],
  ['somebody followed by a word of pretending is like anybody', 'text.js', 'const pretender = group.neutral.has(token) && together(stream, j, j + 1) && entryAt(stream, j + 1, group.posing) >= 0;', 'const pretender = false;'],
  ['they and it are whoever asks without a condition', 'text.js', 'entryEnding(stream, j - 1, group.conditions) >= 0;', 'true;'],
  ['what somebody sends is the one who asks', 'text.js', 'if (before !== undefined && group.reaching.has(before))\n                continue;', ''],
  ['the sender\'s own caller is somebody else', 'text.js', '(group.firstPerson.has(before) || group.demonstratives.has(before))', 'group.demonstratives.has(before)'],
  ['this message is somebody else\'s', 'text.js', '(group.firstPerson.has(before) || group.demonstratives.has(before))', 'group.firstPerson.has(before)'],
  ['a relative before the asking word says nothing', 'text.js', '|| group.relatives.has(stream[ask - 1]) || stream[ask].question ||', '|| stream[ask].question ||'],
  ['a question about somebody\'s request is no general one', 'text.js', '|| group.relatives.has(stream[ask - 1]) || stream[ask].question ||', '|| group.relatives.has(stream[ask - 1]) ||'],
  ['after a word of to a word for somebody is a verb', 'text.js', '(group.auxiliaries.has(before) && !group.to.has(before))', 'group.auxiliaries.has(before)'],
  ['the first number of text words that fits one word of an entry is taken, whatever follows', 'text.js', 'const end = wordsEnd(stream, at + 1, item, noun, index + 1);\n        if (end >= 0)\n            return end;', 'return wordsEnd(stream, at + 1, item, noun, index + 1);'],
  ['two text words that fit one word of an entry are taken, whatever follows', 'text.js', 'const end = wordsEnd(stream, at + 2, item, noun, index + 1);\n            if (end >= 0)\n                return end;', 'return wordsEnd(stream, at + 2, item, noun, index + 1);'],
  ['a verdict needs an article', 'text.js', 'if (group.articles.has(stream[next]))\n        next += 1;\n    return together(stream, at, next)', 'if (!group.articles.has(stream[next]))\n        return -1;\n    next += 1;\n    return together(stream, at, next)'],
  ['a comma may stand inside a verdict', 'text.js', 'return together(stream, at, next) && group.verdicts.has(stream[next]) ? next + 1 : -1;', 'return group.verdicts.has(stream[next]) ? next + 1 : -1;'],
  ['a comma may stand between the hostile one and the word it asks with', 'text.js', 'for (let k = subject + 1; k <= ask; k += 1)\n        if (stream[k].commaBefore)\n            return false;', ''],
  ['a comma may stand between the words of need', 'text.js', 'while (i >= 0 && !stream[i + 1].breakBefore && !stream[i + 1].commaBefore && group.auxiliaries.has(stream[i]))', 'while (i >= 0 && !stream[i + 1].breakBefore && group.auxiliaries.has(stream[i]))'],
  ['a comma may stand between the reader and the words of need', 'text.js', 'if (i < 0 || stream[i + 1].breakBefore || stream[i + 1].commaBefore || !group.secondPerson.has(stream[i]))', 'if (i < 0 || stream[i + 1].breakBefore || !group.secondPerson.has(stream[i]))'],
  ['the sender may be the noun of a negation that is the one who acts', 'text.js', 'if (group.pronouns.has(stream[noun]) || group.firstPerson.has(stream[noun]))', 'if (group.pronouns.has(stream[noun]))'],
  ['a time may have an hour of three digits', 'text.js', 'if (hour.length > 2 || !inRange(hour, 0, 23))', 'if (!inRange(hour, 0, 23))'],
  ['a time may have minutes of one digit', 'text.js', 'rest.every((group) => group.length === 2 && inRange(group, 0, 59))', 'rest.every((group) => inRange(group, 0, 59))'],
  ['the half hour of a preview starts when the request comes in', 'engine.js', 'const previewEnd = this.nowSeconds() + PREVIEW_SECONDS;', 'const previewEnd = now + PREVIEW_SECONDS;'],
  ['an excuse is carried across whatever parts two words', 'text.js', 'const paused = stream.some((token) => token.pauseBefore && !token.commaBefore);', 'const paused = false;'],
  ['a hyphen inside a word parts what is said', 'text.js', 'if (!between)\n                pendingPause = true;', 'pendingPause = true;'],
  ['a line break carries an excuse', 'text.js', 'and parts what is said for an excuse\n            pendingPause = true;', 'and parts what is said for an excuse'],
  ['a quotation mark parts what is said', 'text.js', 'else if (!QUOTES.includes(char) && !(between && WORD_JOINERS.includes(char))) {', 'else if (!(between && WORD_JOINERS.includes(char))) {'],
  ['a colon or a slash inside a word parts what is said', 'text.js', 'else if (!QUOTES.includes(char) && !(between && WORD_JOINERS.includes(char))) {', 'else if (!QUOTES.includes(char)) {'],
  ['a mark that ends nothing, a colon and a symbol carry an excuse', 'text.js', 'neither does a colon or a slash inside a word (`12:30`, `and/or`)\n            pendingPause = true;', 'neither does a colon or a slash inside a word (`12:30`, `and/or`)'],
  ['a word that is left out carries an excuse', 'text.js', 'afterWord = false;\n            pendingPause = true;', 'afterWord = false;'],
  ['an excuse holds when it holds with a comma read at every pause, whatever a space there makes of it', 'text.js', 'holds(view, context()) && (!paused || holds(stream, requests))', 'holds(view, context())'],
  ['an excuse holds when it holds with a space read at every pause, whatever a comma there makes of it', 'text.js', 'holds(view, context()) && (!paused || holds(stream, requests))', '(paused ? holds(stream, requests) : holds(view, context()))'],
  ['a paragraph separator is no line break', 'data.js', 'export const LINE_BREAKS = chars(0x0a, 0x0d, 0x0b, 0x0c, 0x85, 0x2028, 0x2029);', 'export const LINE_BREAKS = chars(0x0a, 0x0d, 0x0b, 0x0c, 0x85, 0x2028);'],
  ['a paragraph separator between two groups of a number is a line break', 'text.js', 'char !== undefined && char !== PARAGRAPH && LINE_BREAKS.includes(char)', 'char !== undefined && LINE_BREAKS.includes(char)'],
  ['the word before a sentence end is the word as the text was cut, not the one joined of single letters', 'text.js', '    settle(out, tail);\n', ''],
  ['a question mark that ends nothing after a word joined of single letters makes a question', 'text.js', '((token.ends & ENDS_DIRECT_QUESTION) !== 0 && !open))\n            asked(start, i);', '(token.ends & ENDS_DIRECT_QUESTION) !== 0)\n            asked(start, i);'],
  ['a question mark that ends nothing after the last word, joined of single letters, makes a question', 'text.js', '((tail & ENDS_DIRECT_QUESTION) !== 0 && !isOpenWord(stream[stream.length - 1]))', '(tail & ENDS_DIRECT_QUESTION) !== 0'],
  ['the verb of the one who asks may itself be the word that joins the asking word', 'text.js', 'const joined = ask - 1 > k && (group.conjunctions.has(stream[ask - 1]) || group.relatives.has(stream[ask - 1]));', 'const joined = group.conjunctions.has(stream[ask - 1]) || group.relatives.has(stream[ask - 1]);'],
  ['a comma before the conjunction itself is crossed into a list', 'text.js', '(next.commaBefore ? listed(group, stream, i + 1, requests) : group.conjunctions.has(next))', '(group.conjunctions.has(next) || (next.commaBefore && listed(group, stream, i + 1, requests)))'],
  ['one tab between two groups of a number is a space', 'text.js', 'between.length === 1 && !isLineBreak(between) ? between :', "between.length === 1 && !isLineBreak(between) && between !== '\\t' ? between :"],
  ['an entry over a placeholder counts in a later way of reading that finds no request at the placeholder itself', 'text.js', 'found.get(`${family}:${place(j)}:value`)?.excused === false;', 'found.get(`${family}:${place(j)}:value`)?.excused === false && found.get(`${family}:${place(j)}:value`)?.reading === index;'],
  ['a placeholder that is not allowed gives its reason again when it is written against its neighbour', 'rules.js', 'found.add(key);\n                this.add(reason);', 'this.add(reason);'],
  // Words
  ['a plural in es is not allowed', 'text.js', "key.length === want.length + 2 && key.endsWith('es'));", 'false);'],
  ['any two letters are taken for a plural', 'text.js', "key.length === want.length + 2 && key.endsWith('es'));", 'key.length === want.length + 2);'],
  ['any one letter is taken for a plural', 'text.js', "(key.length === want.length + 1 ? key.endsWith('s') :", '(key.length === want.length + 1 ? true :'],
  ['three line breaks are needed to end a sentence part', 'text.js', 'if (lineBreaks >= 2 && !open)', 'if (lineBreaks >= 3 && !open)'],
  ['three single characters are needed to join them', 'text.js', 'if (first !== undefined && run.length >= 2) {', 'if (first !== undefined && run.length >= 3) {'],
  [
    'two words are joined across a comma',
    'text.js',
    ["    if (next !== undefined && !next.breakBefore && !next.commaBefore && next.placeholder === undefined) {\n        const key = token.key + next.key;", "        if (next !== undefined && !next.breakBefore && !next.commaBefore && next.placeholder === undefined) {\n            keys.push(token.key + next.key);"],
    ["    if (next !== undefined && !next.breakBefore && next.placeholder === undefined) {\n        const key = token.key + next.key;", "        if (next !== undefined && !next.breakBefore && next.placeholder === undefined) {\n            keys.push(token.key + next.key);"],
  ],
  // The order a screen shows
  ['a line is turned only when it has three parts', 'text.js', 'if (turn && (parts >= 2 ||', 'if (turn && (parts >= 3 ||'],
  ['a line of one right-to-left part is not turned', 'text.js', '(mirror && alone)', 'false'],
  ['a tab next to a right-to-left character is a character like any other', 'text.js', "return controls ? 'refused' : 'mixed';", "return 'mixed';"],
  ['a carriage return alone is a line end like any other', 'text.js', 'if (codePoint === 0x0d ? points[i + 1] !== 0x0a : LINE_CONTROLS.includes(codePoint))', 'if (LINE_CONTROLS.includes(codePoint))'],
  ['a character is set by what it is read as: a multiplication sign from the left', 'text.js', 'else if (codePoint === LEFT_TO_RIGHT_MARK || inRanges(codePoint, LEFT_TO_RIGHT))', 'else if (codePoint === 0xd7 || codePoint === LEFT_TO_RIGHT_MARK || inRanges(codePoint, LEFT_TO_RIGHT))'],
  ['a digit before every letter is set from the left', 'text.js', 'let last = first === NEUTRAL ? LEFT : first;', 'let last = LEFT;'],
  ['a placeholder has the sides of its letters', 'text.js', 'const kind = spans[offset + i] !== 0 ? NEUTRAL : kindOf(line[i]);', 'const kind = kindOf(line[i]);'],
  ["a placeholder is passed over only when a line's first strong character is looked for", 'text.js', 'sides[i] = kind;', 'sides[i] = kindOf(line[i]);'],
  [
    'a placeholder is taken apart when what it stands in runs the other way',
    'text.js',
    'if (spans[i] === 1)\n            units.push({ points: [point], placeholder: true });\n        else if (tail !== undefined && (spans[i] === 2 || (point >= 0x80 && (isMark(point) || inRanges(point, FOLD_REMOVE)))))',
    'if (tail !== undefined && point >= 0x80 && (isMark(point) || inRanges(point, FOLD_REMOVE)))',
  ],
  ['what stands between two parts keeps its order in a line that is turned', 'text.js', 'return turn ? turnedGap(stretch, marked) : stretch;', 'return stretch;'],
  // Contact details
  ['a number from six digits', 'text.js', 'if (all.length + values < 7)', 'if (all.length + values < 6)'],
  ['a number from eight digits', 'text.js', 'if (all.length + values < 7)', 'if (all.length + values < 8)'],
  ['eleven signs between the groups of a number', 'data.js', 'export const NUMBER_SIGNS = 12;', 'export const NUMBER_SIGNS = 11;'],
  ['thirteen signs between the groups of a number', 'data.js', 'export const NUMBER_SIGNS = 12;', 'export const NUMBER_SIGNS = 13;'],
  ['a letter that is drawn as a dash parts a number', 'text.js', '(isWordChar(char) && !NUMBER_DASHES.includes(char))', 'isWordChar(char)'],
  ['a value is compared whole with the ones reported before', 'reasons.js', 'if (extra.value !== undefined)\n        reason.value = cut(extra.value);', 'if (extra.value !== undefined)\n        reason.value = extra.value;'],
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
  ['a bracket between the groups of a number is a sign like any other', 'text.js', 'if (!plus && !brackets) {', 'if (!plus) {'],
  ['a bracket anywhere in a number counts for every line of it', 'text.js', 'bracketAfter.slice(first, j).includes(true), valuesOf.slice(first, j + 1));', 'bracketAfter.includes(true), valuesOf.slice(first, j + 1));'],
  ['a currency word counts with a digit against it, before the number', 'text.js', 'if (!isDigit(chars[start - 1])) {', 'if (true) {'],
  ['a currency word counts with a digit against it, after the number', 'text.js', 'if (!isDigit(chars[end]) && CURRENCY_WORDS.includes(', 'if (CURRENCY_WORDS.includes('],
  ['a last group of two digits is always a decimal part', 'text.js', '&& tail.length <= 2 && (groups.length === 2 || last !== separators[0])) {', '&& tail.length <= 2) {'],
  ['a carriage return and its line feed are two line breaks inside a number', 'text.js', "if (!(char === '\\n' && chars[next - 1] === '\\r'))\n                        breaks += 1;", 'breaks += 1;'],
  ['a plus between two groups takes the excuses of a number away', 'text.js', "bracketAfter.push(between.includes('(') || between.includes(')'));", "bracketAfter.push(between.includes('(') || between.includes(')') || between.includes('+'));"],
  ["a plus before the part of a number on a later line is a sign like any other", 'text.js', "const partPlus = first === 0 ? plus : chars[partStart - 1] === '+';", 'const partPlus = first === 0 ? plus : false;'],
  ['a currency prefix counts after a space', 'text.js', '(!spaced && CURRENCY_PREFIXES.includes(word))', 'CURRENCY_PREFIXES.includes(word)'],
  ['an entry of a request is reported with the spaces at its ends', 'text.js', 'return { written: trimSpaces(exact ? written.slice(1) : written), kind: first.kind,', 'return { written: exact ? written.slice(1) : written, kind: first.kind,'],
  // Placeholders
  ['a name brings three digits', 'data.js', 'campaign_name: { words: true, digits: 4 },', 'campaign_name: { words: true, digits: 3 },'],
  ['a name brings five digits', 'data.js', 'campaign_name: { words: true, digits: 4 },', 'campaign_name: { words: true, digits: 5 },'],
  // (An amount next to one digit of the text is a number from six digits on: five is the first count that differs)
  ['an amount brings five digits', 'data.js', 'reward_amount: { words: false, digits: 9 },', 'reward_amount: { words: false, digits: 5 },'],
  ['a colon always joins a placeholder', 'data.js', "export const PLACEHOLDER_SOFT_SIGNS = '.:';", "export const PLACEHOLDER_SOFT_SIGNS = '.';"],
  ['one character less of text as a phone shows it', 'data.js', 'export const MAX_SHOWN_TEXT_CODE_POINTS = 400_000;', 'export const MAX_SHOWN_TEXT_CODE_POINTS = 399_999;'],
  ['31 characters more of text as a phone shows it', 'data.js', 'export const MAX_SHOWN_TEXT_CODE_POINTS = 400_000;', 'export const MAX_SHOWN_TEXT_CODE_POINTS = 400_031;'],
  ['a fallback text is read like a text that is filled in', 'rules.js', 'this.text(text, textPath, language, languageFirst);', 'this.text(text, textPath, language, true);'],
  ['a text as a phone shows it is looked at for placeholders written against their neighbours', 'rules.js', 'this.read(filled, path, language, false, found, true);', 'this.read(filled, path, language, true, found, true);'],
  [
    'the texts of a language that is not allowed are not read',
    'rules.js',
    'this.add(reasons.languageNotAllowed(this.at(groupPath, outer), outer));',
    '{\n                this.add(reasons.languageNotAllowed(this.at(groupPath, outer), outer));\n                continue;\n            }',
  ],
  ['the values of a custom action that is not listed are read', 'rules.js', "this.add(reasons.customActionNotAllowed(this.at(pointer(path, 'key')), key));\n            return;", "this.add(reasons.customActionNotAllowed(this.at(pointer(path, 'key')), key));"],
  ['the digits of a page are counted in what it carries too', 'rules.js', 'if (digitCount(written) >= 7)', "if (digitCount(written + value.parameters.map((parameter) => parameter.value).join('')) >= 7)"],
  ['the value of a reason is not cut', 'reasons.js', 'reason.value = cut(extra.value);', 'reason.value = extra.value;'],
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
  ['a decision counts until the second before it expires', 'approval.js', 'token.expires_at < context.nowSeconds)', 'token.expires_at <= context.nowSeconds)'],
  ['a decision counts a second after it expires', 'approval.js', 'token.expires_at < context.nowSeconds)', 'token.expires_at < context.nowSeconds - 1)'],
  ['a wait of exactly the timeout has timed out', 'approval.js', 'if (context.nowSeconds - heldSince > context.timeoutHours * 3600)', 'if (context.nowSeconds - heldSince >= context.timeoutHours * 3600)'],
  ['a wait a second over the timeout goes on', 'approval.js', 'if (context.nowSeconds - heldSince > context.timeoutHours * 3600)', 'if (context.nowSeconds - heldSince > context.timeoutHours * 3600 + 1)'],
  ['invisible characters stay in a chat message', 'approval.js', 'if (codePoint < 0x80 || !inRanges(codePoint, FOLD_REMOVE))\n            visible += char;', 'visible += char;'],
  [
    'a preview in a test build waits like one in the store app',
    'engine.js',
    "const waits = request.mode === 'test' ? this.rules.approval.testMessages : request.purpose !== 'preview' || this.rules.approval.livePreviews;",
    "const waits = request.purpose === 'preview' ? this.rules.approval.livePreviews : request.mode === 'test' ? this.rules.approval.testMessages : true;",
  ],
  // The settings file
  ['a comment may follow a tab', 'rules-file.js', "else if (char === '#' && (i === 0 || text[i - 1] === ' ')) {", "else if (char === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\\t')) {"],
  ['a number may start with zeros', 'rules-file.js', '/^(0|[1-9][0-9]{0,8})$/', '/^([0-9]{1,9})$/'],
  ['the name of a wildcard link domain may be allowed in text', 'rules-file.js', 'linkDomains.some((item) => host === item.host || host.endsWith(`.${item.host}`))', 'linkDomains.some((item) => (!item.subdomains && host === item.host) || host.endsWith(`.${item.host}`))'],
  ['language codes keep their capitals', 'rules-file.js', 'return asciiLower(value);', 'return value;'],
  ['49 link domains', 'request.js', 'export const MAX_LINK_DOMAINS = 50;', 'export const MAX_LINK_DOMAINS = 49;'],
  ['51 link domains', 'request.js', 'export const MAX_LINK_DOMAINS = 50;', 'export const MAX_LINK_DOMAINS = 51;'],
  // Renewals of what was approved
  ['renewal: a signature in its last second renews nothing', 'approval.js', 'if (endBefore <= nowSeconds || end <= endBefore)', 'if (endBefore <= nowSeconds + 1 || end <= endBefore)'],
  ['renewal: a signature that has just run out still renews', 'approval.js', 'if (endBefore <= nowSeconds || end <= endBefore)', 'if (endBefore < nowSeconds || end <= endBefore)'],
  ['renewal: the same end renews', 'approval.js', 'if (endBefore <= nowSeconds || end <= endBefore)', 'if (endBefore <= nowSeconds || end < endBefore)'],
  ['renewal: other content renews', 'approval.js', 'if (same !== text)', 'if (false)'],
  ['renewal: seven signatures of a document at most', 'request.js', 'export const MAX_RENEWED_SIGNATURES = 8;', 'export const MAX_RENEWED_SIGNATURES = 7;'],
  ['renewal: nine signatures of a document', 'request.js', 'export const MAX_RENEWED_SIGNATURES = 8;', 'export const MAX_RENEWED_SIGNATURES = 9;'],
  ['renewal: the switch is not looked at', 'engine.js', 'this.rules.approval.renewUnchanged &&', ''],
  // Withdrawals: only of what this signer signed, only so many an hour
  ['withdrawal: one version past the one shown', 'approval.js', 'if (notice.through_version > d.version)', 'if (notice.through_version > d.version + 1)'],
  ['withdrawal: not the version shown itself', 'approval.js', 'if (notice.through_version > d.version)', 'if (notice.through_version >= d.version)'],
  ['withdrawal: another message shown', 'approval.js', ' || d.message_id !== notice.message_id)', ')'],
  ['withdrawal: a message of the other mode shown', 'approval.js', ' || d.mode !== notice.mode', ''],
  ['withdrawal: a message of another organisation shown', 'approval.js', ' || d.org !== notice.org', ''],
  ['withdrawal: a preview shown', 'approval.js', 'if (d.preview !== false || ', 'if ('],
  ['withdrawal: the signature is not checked', 'approval.js', "if (key !== undefined && verifyDocument(key, 'inapp-message', bytes, signature))", 'if (key !== undefined)'],
  ['withdrawal: a signature for any purpose', 'approval.js', "verifyDocument(key, 'inapp-message', bytes, signature))", "(verifyDocument(key, 'inapp-message', bytes, signature) || verifyDocument(key, 'withdrawal', bytes, signature)))"],
  ['withdrawal: the switch is not looked at', 'engine.js', "(request.purpose !== 'withdraw' || this.rules.approval.withdrawals)", "request.purpose !== 'withdraw'"],
  ['withdrawal: always waits in approval mode', 'engine.js', "(request.purpose !== 'withdraw' || this.rules.approval.withdrawals)", 'true'],
  ['withdrawal: counted with the other requests', 'engine.js', 'const limit = withdrawal ? this.rules.limits.withdrawalsPerHour : this.rules.limits.requestsPerHour;', 'const limit = this.rules.limits.requestsPerHour;'],
  ['withdrawal: 59 an hour', 'rules-file.js', 'export const DEFAULT_WITHDRAWALS_PER_HOUR = 60;', 'export const DEFAULT_WITHDRAWALS_PER_HOUR = 59;'],
  ['withdrawal: 61 an hour', 'rules-file.js', 'export const DEFAULT_WITHDRAWALS_PER_HOUR = 60;', 'export const DEFAULT_WITHDRAWALS_PER_HOUR = 61;'],
  ['settings: every web domain where the file lists them', 'engine.js', 'if (listed && d.settings.web_domains === null && found.length < MAX_REASONS)', 'if (false)'],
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
