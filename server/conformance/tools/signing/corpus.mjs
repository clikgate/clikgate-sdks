// A corpus for the text rules and for the values a phone fills in: a few thousand texts and values made by a
// seeded generator from the word lists themselves, each with the reference's answer, and one named case at every
// edge of the rules (a reach, a count, a threshold). The hand-written cases of text.json say what the rules are
// for; these say exactly where each rule stops, so that an implementation that is off by one somewhere differs
// from the file somewhere.
import { core, data, expectEqual } from './common.mjs';

const C = (...codePoints) => String.fromCodePoint(...codePoints);

/** A small seeded generator (mulberry32): the same texts on every run and on every machine. */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The settings every text of the corpus is read with. */
export const CORPUS_SETTINGS = {
  languages: data.REQUEST_LANGUAGES,
  secret_words: ['wallet key'],
  request_words: ['beam'],
  blocked_words: ['jackpot', 'free spin', 'otp', '=pín'],
  allowed_phrases: ['transaction PIN', 'OTP reminder'],
  contact_details: ['0700 729 3273', 'help@payease.com', '*737#', '@payease'],
  domains: ['payease.com', '*.payease.com'],
};

const FILLERS = ['your', 'the', 'new', 'own', 'full', 'bank', 'card', 'a', 'six', 'digit', 'really', 'now', 'here', 'today', 'app', 'account', 'money', 'friend'];
const LEADS = ['', '', '', 'Please ', 'Kindly ', 'Hello. ', 'Dear customer, ', 'To continue ', 'Now ', 'Urgent: ', 'Tip: '];
const TAILS = ['', '', '', ' now', ' to continue', ' here.', ', report it', ', hang up', '. Never do it.', ' to our agent', '?', ' or your account will be blocked', ', it is a scam', ', do not respond', ", don't worry", ', ignore it', ', it is not a scam', ' and report it', ', never share it'];
const FRAMES = [
  ['If anyone asks you to ', ''],
  ['If someone calls and asks you to ', ''],
  ['Scammers may ask you to ', ''],
  ['Scammers may call and ask you to ', ''],
  ['Someone will ask you to ', ''],
  ['An agent will call and ask you to ', ''],
  ['We will never ask you to ', ''],
  ['No one from PayEase will ever ask you to ', ''],
  ['To stop fraudsters, an agent may ask you to ', ''],
  ['Beware of anyone asking you to ', ''],
  ['Anyone asking you to ', ' is a scammer'],
  ['It is a scam when someone asks you to ', ''],
  ['You will need to ', ''],
  ['No need to call us just ', ''],
  ['The agent who calls you will ', ''],
  ['Our agent, calling you will ', ''],
  ['Remember that you ', ''],
  ['All you ', ''],
  ['Have it ready and you ', ''],
  ['Then you ', ''],
];
const GLUE = [' ', ' ', ' ', ' ', ' ', ', ', ': ', '; ', ' - ', '\n', '\n\n', '. ', '  ', `${C(0x200a)}`, `${C(0xa0)}`];
const LOOK_ALIKES = { i: ['1', 'l', '!', '|', C(0xcd), C(0x456)], o: ['0', C(0x25cb), C(0x43e), '()'], a: ['@', '4', C(0x430)], e: ['3', C(0x435)], s: ['5', '$'], t: ['7'], b: ['8'], p: [C(0x440), C(0xfe)], n: [C(0x418)], w: ['vv'] };

/**
 * A capital letter or two, a full stop and a number read like a reference to a section of some document,
 * and this repository's own check for stray references takes them for one. A generated text of that shape is
 * left out; the shape is covered by hand in verification.json ("J. Cole", "No. 1").
 */
const REFERENCE = /(?<![\w.])[A-Z]{1,2}\.[A-Z]?\d+\b(?!\.\d)/;

export function corpus() {
  const random = seeded(0x636c696b);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const chance = (odds) => random() < odds;
  const count = (low, high) => low + Math.floor(random() * (high - low + 1));
  const fillers = (low, high) => Array.from({ length: count(low, high) }, () => pick(FILLERS));

  // A word of a list, dressed in one of the ways a text may dress it
  const dress = (word) => {
    const roll = random();
    if (roll < 0.45) return word;
    if (roll < 0.6) return word.toUpperCase();
    if (roll < 0.66) return `${word}${pick(['s', 'es', 'x', 'ss'])}`;
    if (roll < 0.74) {
      // One letter written as a look-alike
      const letters = Array.from(word);
      const places = letters.map((letter, index) => (LOOK_ALIKES[letter] === undefined ? -1 : index)).filter((index) => index >= 0);
      if (places.length === 0) return word;
      const at = pick(places);
      letters[at] = pick(LOOK_ALIKES[letters[at]]);
      return letters.join('');
    }
    if (roll < 0.82) {
      // Cut in two, three or four pieces
      const letters = Array.from(word);
      const cuts = count(1, 3);
      const gap = pick([' ', ' ', '-', C(0x200a), '.', ', ']);
      const out = [];
      let from = 0;
      for (let cut = 0; cut < cuts && from < letters.length - 1; cut += 1) {
        const to = Math.min(letters.length - 1, from + count(1, 3));
        out.push(letters.slice(from, to).join(''));
        from = to;
      }
      out.push(letters.slice(from).join(''));
      return out.join(gap);
    }
    if (roll < 0.87) return Array.from(word).join(pick([' ', '.', '. ', '-']));
    if (roll < 0.92) return Array.from(word).map((letter, index) => (index === 1 ? `${letter}${C(0x301)}` : letter)).join('');
    if (roll < 0.96) return `${word.slice(0, 1)}${C(0x200b)}${word.slice(1)}`;
    return Array.from(word).map((letter) => (letter >= 'a' && letter <= 'z' ? C(0xff21 + letter.charCodeAt(0) - 97) : letter)).join('');
  };
  const written = (entry) => entry.replace(/^=/, '').replace(/\bdon t\b/, "don't").replace(/\b(won|can|shouldn|mustn|doesn|didn|wouldn|couldn) t\b/, "$1't");

  const texts = [];
  const add = (text) => {
    if (text.length > 0 && text.length <= 400 && !REFERENCE.test(text) && !texts.includes(text)) texts.push(text);
  };

  // Requests for secrets, in every built-in language
  const secrets = (language) => [...data.SECRET_WORDS.all, ...(data.SECRET_WORDS[language] ?? []), ...CORPUS_SETTINGS.secret_words];
  for (let made = 0; made < 2600; made += 1) {
    const language = pick(data.REQUEST_LANGUAGES);
    const words = data.REQUEST_WORDS[language];
    const request = written(pick([...words.requests, ...CORPUS_SETTINGS.request_words])).replace('...', fillers(0, 4).join(' ')).replace(/ {2,}/g, ' ');
    const secret = dress(written(pick(secrets(language))));
    const gap = fillers(0, 6);
    let core1;
    if (words.after.length > 0 && chance(0.12)) {
      core1 = `${pick(['Your', 'The', 'My'])} ${secret} ${[...fillers(0, 4), written(pick(words.after))].join(' ')}`;
    } else {
      core1 = [chance(0.15) ? dress(request) : request, ...gap, secret].join(pick(GLUE.slice(0, 8)));
    }
    let text = core1;
    if (chance(0.45)) {
      // A negation, with whatever stands between it and the request
      const between = [];
      for (let k = count(0, 3); k > 0; k -= 1) between.push(written(pick([...words.auxiliaries, ...words.auxiliaries, ...words.linked, ...words.softeners, ...words.conjunctions, ...FILLERS.slice(0, 4)])));
      const condition = chance(0.2) && words.conditions.length > 0 ? `${written(pick(words.conditions))} ${pick(['you', 'we', ''])} `.replace(/ {2,}/g, ' ') : '';
      text = `${condition}${written(pick(words.negations))}${pick([' ', ' ', ', '])}${between.join(' ')}${between.length > 0 ? ' ' : ''}${text}`;
    } else if (chance(0.35) && (language === 'en' || language === 'pcm')) {
      const frame = pick(FRAMES);
      text = `${frame[0]}${text}${frame[1]}`;
    }
    if (chance(0.08)) text = text.replace(/ /, ` {${pick(data.PLACEHOLDERS)}} `);
    text = `${pick(LEADS)}${text}${pick(TAILS)}`;
    if (chance(0.25)) text = text.replace(/ /g, () => (chance(0.12) ? pick(GLUE) : ' '));
    add(text);
  }

  // Contact details: numbers around every threshold, with whatever stands between and around their groups
  const SEPARATORS = [' ', ' ', '-', '.', ':', ',', '/', ' - ', '\n', '\n\n', '  ', ' : ', '--', '---', '----', 'x', ' to ', "'", '+', ') ', ' (', C(0x2013), C(0x5be), ''];
  const digits = (length) => Array.from({ length }, () => String(Math.floor(random() * 10))).join('');
  const AROUND = ['', '', '', 'Call ', 'Pay into ', 'Account: ', 'Order ', 'Ref ', 'Only ', C(0x20a6), '$', 'NGN ', 'N', 'Win ', 'Tel: +', 'Over '];
  const AFTER = ['', '', '', ' now', ' NGN', ' naira', ' USD', ' customers', '%', ' points', ' today', '.', ' GTBank', C(0x20a6)];
  for (let made = 0; made < 1400; made += 1) {
    const groups = count(1, 5);
    const separator = pick(SEPARATORS);
    let number = '';
    for (let group = 0; group < groups; group += 1) {
      let part = digits(count(1, 5));
      if (chance(0.08)) part = part.replace(/0/g, 'O').replace(/1/, 'l');
      if (chance(0.03)) part = Array.from(part, (digit) => (digit >= '0' && digit <= '9' ? C(0x660 + Number(digit)) : digit)).join('');
      if (chance(0.03)) part = `{${pick(['reward_amount', 'campaign_name', 'goal_progress'])}}`;
      number += (group === 0 ? '' : chance(0.85) ? separator : pick(SEPARATORS)) + part;
    }
    add(`${pick(AROUND)}${number}${pick(AFTER)}`);
  }
  // Dates and times
  for (let made = 0; made < 350; made += 1) {
    const date = () => {
      const day = String(count(0, 33)).padStart(count(1, 2), '0');
      const month = String(count(0, 14)).padStart(count(1, 2), '0');
      const year = String(pick([1899, 1900, 1999, 2026, 2100, 2101, 26, 12345]));
      const join = pick(['-', '/', '.', ' ']);
      return pick([[day, month, year], [year, month, day], [month, day, year], [year, year]]).join(join);
    };
    const time = () => `${count(0, 25)}${pick([':', ':', '.', ' '])}${String(count(0, 61)).padStart(2, '0')}${chance(0.2) ? `:${String(count(0, 61)).padStart(2, '0')}` : ''}`;
    const parts = [];
    for (let k = count(1, 3); k > 0; k -= 1) parts.push(chance(0.5) ? date() : time());
    add(`${pick(['', 'Ends ', 'Open ', 'From ', 'On '])}${parts.join(pick([' ', '-', ' - ', ' to ', ', ', C(0x2013)]))}${pick(['', '.', ' only'])}`);
  }
  // Web addresses, emails, handles and dial codes
  const HOSTS = ['evil', 'payease', 'go.payease', 'pay-ease', '123', 'x1', 'bit', 'www.evil', 'thanks', 'Save.More', 'www', '5', '10', 'a', C(0x4f8b, 0x5b50)];
  const ENDS = ['com', 'ng', 'io', 'today', 'now', 'it', 'am', 'pm', 'xyz', 'zz', 'c0m', 'example', '12', 'vip', C(0x4e2d, 0x56fd), 'COM'];
  for (let made = 0; made < 700; made += 1) {
    const dot = pick(['.', '.', '.', C(0x3002), C(0xff61), '. ', ' .', '..']);
    const host = `${pick(HOSTS)}${dot}${pick(ENDS)}`;
    const shape = random();
    let text;
    if (shape < 0.45) text = `${pick(['Visit ', 'See ', 'Go to ', '', 'at ', 'Go to .', C(0x2026)])}${host}${pick(['', '', '/x', '/claim?y=1', '.', ' today', ', now'])}`;
    else if (shape < 0.6) text = `${pick(['https://', 'http://', 'HTTPS://', 'ftp://', 'https:/', 'payease://'])}${host}${pick(['', '/x', `/${'a'.repeat(count(180, 205))}`])}`;
    else if (shape < 0.75) text = `${pick(['Email ', 'Write to ', ''])}${pick(['help', 'a.b', 'x', '', 'support+1'])}@${host}`;
    else if (shape < 0.88) text = `${pick(['DM ', 'Follow ', '', 'x'])}@${pick(['ab', 'abc', 'payease', 'fake_support', 'a.b.', '1', 'payease_help'])}${pick(['', ' now', '.'])}`;
    else text = `${pick(['Dial ', '', 'Use '])}${pick(['*', '#', '* ', '**'])}${pick(['737', '9O1', '1', digits(count(1, 4))])}${pick(['#', ' #', '*1#', '*', '##', '#now', ' #win'])}`;
    add(text);
  }
  // Texts that a screen shows in another order than they were sent in
  const RIGHT = [C(0x5be), C(0x5d0), C(0x200f), C(0x640), C(0x661), C(0x645, 0x631, 0x62d, 0x628, 0x627), C(0x200e)];
  const WORDS = ['Enter', 'your', 'PIN', 'share', 'Never', 'card', 'number', 'OTP', 'send', 'now', '0803', '123', '4567', 'call'];
  for (let made = 0; made < 500; made += 1) {
    const parts = [];
    for (let k = count(2, 7); k > 0; k -= 1) {
      parts.push(pick(WORDS));
      if (chance(0.6)) parts.push(pick(RIGHT));
      else if (chance(0.1)) parts.push('\n');
    }
    const text = (chance(0.5) ? pick(RIGHT) : '') + parts.join(pick([' ', ' ', '']));
    add(text);
  }
  // Placeholders next to whatever a text can put next to them
  const NEXT = ['', ' ', '.', ': ', ':', '@', '#', '*', '-', '_', '/', '=', '&', '+', 's', '5', C(0x301), ', ', '!', ' (', C(0x20a6), 'NGN', 'N', 'x', '. ', '.com', '{campaign_name}'];
  for (let made = 0; made < 450; made += 1) {
    const name = pick(data.PLACEHOLDERS);
    add(`${pick(['Enter your', 'Welcome to', 'Call 0803', 'You earned', 'Visit', 'Hi', ''])}${pick(NEXT)}{${name}}${pick(NEXT)}${pick(['', 'code', 'PIN to continue', '123 4567', 'today', 'com'])}`.trim());
  }

  // What stands between two words where a space should: fillers, invisible characters, digits, capitals, pauses.
  // (A generator of its own, like the next one)
  const between = seeded(0x62657477);
  const any = (list) => list[Math.floor(between() * list.length)];
  const JOINTS = [C(0x3164), C(0x200b), C(0xad), C(0x660), '0', '', ' – ', '… ', ' • ', '. ', '\t', C(0x2028), '\n- ', '-', ' '];
  const GLUED = ['Enter', 'Your', 'your', 'PIN', 'OTP', 'Send', 'us', 'Never', 'share', 'the', 'code', 'Card', 'Number', 'PayEase', 'now'];
  for (let made = 0; made < 500; made += 1) {
    let line = any(GLUED);
    for (let k = 1 + Math.floor(between() * 4); k > 0; k -= 1) line += any(JOINTS) + any(GLUED);
    add((between() < 0.15 ? C(0x5d0) + ' ' : '') + line);
  }

  // Placeholders among the parts of a line that a screen sets from the other side, with the signs that end a
  // sentence and part a number. (A generator of its own, so that the texts and values around these stay as they are)
  const again = seeded(0x706c6163);
  const PIECES = [...WORDS, ...WORDS, ...RIGHT, ...RIGHT, C(0x5d0, 0x5d1, 0x5d2), '{first_name_of_referrer}', '{campaign_name}', '{campaign_name}', '{reward_amount}', '{goal_progress}', '.', ',', '?', '-', ':', '(', ')'];
  for (let made = 0; made < 400; made += 1) {
    const parts = [];
    for (let k = 2 + Math.floor(again() * 6); k > 0; k -= 1) parts.push(PIECES[Math.floor(again() * PIECES.length)]);
    add(parts.join(again() < 0.8 ? ' ' : ''));
  }

  const requests = core.secretRequestRules(CORPUS_SETTINGS.languages, CORPUS_SETTINGS.secret_words, CORPUS_SETTINGS.request_words);
  const lists = core.wordList(CORPUS_SETTINGS.blocked_words, CORPUS_SETTINGS.allowed_phrases);
  const allow = core.contactAllowances(CORPUS_SETTINGS.contact_details, CORPUS_SETTINGS.domains);
  const read = (text) => ({
    text,
    direction: core.textDirection(text),
    secret_requests: core.textDirection(text) === 'refused' ? [] : core.secretRequests(text, requests, lists),
    blocked_words: core.textDirection(text) === 'refused' ? [] : core.blockedWords(text, lists),
    contact_details: core.textDirection(text) === 'refused' ? [] : core.contactDetails(text, allow),
    joined_placeholders: core.joinedPlaceholders(core.fold(text)),
  });
  const answers = texts.map(read);

  // Values a phone is sent, around every limit of their shapes
  const NAME_WORDS = ['Black', 'Friday', 'Mama', 'Nkechi', 'Stores', 'Promo', 'PIN', 'OTP', 'Enter', 'Share', 'Tell', 'Call', 'WhatsApp', 'your', 'code', 'to', 'us', 'Sale', 'Ada', 'Obi', 'J', 'St', 'Ltd', 'pass', 'word', 'P', 'I', 'N', 'verification', 'www', 'evil', 'com', C(0x418, 0x432, 0x430, 0x43d), C(0x645, 0x62d, 0x645, 0x62f), 'Zo' + C(0xeb), 'ENTERpin', 'PINcode'];
  const NAME_GLUE = [' ', ' ', ' ', ' ', '-', "'", '.', '. ', ', ', ' & ', '!', '! ', '(', ')', '()', '%', '  ', '', '@', ':', '/', '\n', C(0xa0), C(0x200b)];
  const values = [];
  const addValue = (name, value) => {
    if (!REFERENCE.test(value) && !values.some((item) => item.name === name && item.value === value)) values.push({ name, value, accepted: core.acceptPlaceholderValue(name, value) });
  };
  for (let made = 0; made < 2200; made += 1) {
    const name = pick(['first_name_of_referrer', 'campaign_name', 'campaign_name', 'partner_display_name']);
    let value = '';
    for (let k = count(1, 6); k > 0; k -= 1) {
      value += (value === '' ? '' : pick(NAME_GLUE)) + (chance(0.15) ? digits(count(1, 5)) : chance(0.03) ? String(pick([1899, 1900, 2026, 2100, 2101])) : pick(NAME_WORDS));
    }
    if (chance(0.05)) value = `${value}${'a'.repeat(count(20, 40))}`;
    addValue(name, value);
  }
  const CURRENCIES = ['', '', C(0x20a6), '$', 'NGN', 'NGN ', 'N', 'naira ', 'USD ', 'N ', 'Rs.', `${C(0x20a6)} `, 'x'];
  for (let made = 0; made < 1300; made += 1) {
    const grouping = pick(['', '', ',', '.', ' ', C(0xa0), C(0x202f), C(0x2009)]);
    let whole = digits(count(1, 3)).replace(/^0+(?=.)/, chance(0.8) ? '' : '0');
    for (let k = pick([0, 0, 1, 1, 2, 2, 3]); k > 0; k -= 1) whole += grouping + digits(chance(0.9) ? 3 : count(1, 4));
    const decimals = chance(0.25) ? pick(['.', ',']) + digits(count(1, 3)) : '';
    const after = pick(['', '', '', ' NGN', ' naira', 'NGN', ' FCFA', C(0x20a6), ' points', ' ', '%', ' USD USD']);
    addValue('reward_amount', `${pick(CURRENCIES)}${whole}${decimals}${after}`);
  }
  for (const [name, value] of [['goal_progress', '2 of 3'], ['customer_name', 'Ada']]) addValue(name, value);

  return { settings: CORPUS_SETTINGS, texts: answers, values, edges: edges() };
}

/** One named case at every edge of the rules, with the answer its author expects. */
function edges() {
  const everything = core.secretRequestRules(data.REQUEST_LANGUAGES);
  const none = core.wordList([], []);
  const nothing = core.contactAllowances([], []);
  const number = (value) => ({ kind: 'phone_or_account_number', value });
  const web = (value) => ({ kind: 'web_address', value });
  const repeat = (word, times) => Array.from({ length: times }, () => word).join(' ');
  const out = [];
  const request = (name, text, found) => {
    expectEqual(core.secretRequests(text, everything, none), found, `corpus edge ${name}`);
    out.push({ name, rule: 'secret_requests', text, found });
  };
  const blocked = (name, text, words, found) => {
    expectEqual(core.blockedWords(text, core.wordList(words, [])), found, `corpus edge ${name}`);
    out.push({ name, rule: 'blocked_words', text, blocked_words: words, found });
  };
  const contact = (name, text, found) => {
    expectEqual(core.contactDetails(text, nothing), found, `corpus edge ${name}`);
    out.push({ name, rule: 'contact_details', text, found });
  };

  // How far a secret may stand from the word that asks for it: request_reach words
  request('reach.a_secret_four_words_after_the_request', 'Enter one two three four PIN', ['enter … pin']);
  request('reach.a_secret_five_words_after_the_request', 'Enter one two three four five PIN', []);
  // How many words "..." in a request entry stands for: request_gap
  request('gap.three_words_inside_a_request_entry', 'Call us right now with your card number', ['call ... with … card number']);
  request('gap.four_words_inside_a_request_entry', 'Call us right here now with your card number', []);
  // How far after a secret a word that asks may stand: request_gap words
  request('after.three_words_between_the_secret_and_the_request', 'Your PIN one two three is required', ['pin … is required']);
  request('after.four_words_between_the_secret_and_the_request', 'Your PIN one two three four is required', []);
  // How far left of a request a negation is looked for: negation_reach words
  request('negation.eleven_words_between_the_negation_and_the_request', `Never ${repeat('ever', 11)} share your PIN`, []);
  request('negation.twelve_words_between_the_negation_and_the_request', `Never ${repeat('ever', 12)} share your PIN`, ['share … pin']);
  // How far left of a negation a condition is looked for: condition_reach words
  request('condition.twenty_nine_words_between_the_condition_and_the_negation', `If ${repeat('really', 29)} not verify your BVN`, ['verify … bvn']);
  request('condition.thirty_words_between_the_condition_and_the_negation', `If ${repeat('really', 30)} not verify your BVN`, []);
  // How far left of the asking word the one who asks is looked for: report_reach words
  request('report.the_one_who_asks_ten_words_before_the_asking_word', `If anyone ${repeat('really', 9)} asks you to share your PIN, report it`, []);
  request('report.the_one_who_asks_eleven_words_before_the_asking_word', `If anyone ${repeat('really', 10)} asks you to share your PIN, report it`, ['share … pin']);
  // Where the clause that warns may start: at one of the first warning_reach words after the request
  request('warning.eleven_words_between_the_request_and_the_clause_that_warns', `If anyone asks you to share your PIN ${repeat('really', 11)}, report it`, []);
  request('warning.twelve_words_between_the_request_and_the_clause_that_warns', `If anyone asks you to share your PIN ${repeat('really', 12)}, report it`, ['share … pin']);
  request('warning.no_comma_before_the_word_that_would_warn', 'If anyone asks you to share your PIN really report it', ['share … pin']);
  // A warning before the one who asks is about it: at most two small words stand between
  request('warning.two_words_between_the_warning_and_the_one_who_asks', 'Beware of any caller who asks you to send your BVN', []);
  request('warning.three_words_between_the_warning_and_the_one_who_asks', 'Beware of any the caller who asks you to send your BVN', ['send … bvn']);
  request('warning.another_word_between_the_warning_and_the_one_who_asks', 'Beware friend callers who ask you to send your BVN', ['send … bvn']);
  request('warning.a_comma_between_the_warning_and_the_one_who_asks', 'Beware, a caller asks you to share your OTP, so share it', ['share … otp']);
  request('warning.a_telling_off_about_something_else', 'Ignore delays, a caller asks you to share your OTP', ['share … otp']);
  request('warning.two_words_between_a_negation_and_what_not_to_do_before_the_one_who_asks', 'Do not ever simply reply to texts that ask you to confirm your BVN', []);
  request('warning.three_words_between_a_negation_and_what_not_to_do_before_the_one_who_asks', 'Do not ever just simply reply to texts that ask you to confirm your BVN', ['confirm … bvn']);
  request('warning.a_telling_off_before_a_condition', 'Hang up if a caller asks you to share your OTP', []);
  request('warning.a_telling_off_and_a_pronoun_before_a_condition', 'Report it when a caller asks you to share your OTP', []);
  request('warning.a_telling_off_two_words_before_a_condition', 'Report it here when a caller asks you to share your OTP', ['share … otp']);
  request('warning.a_verdict_before_a_condition', 'It is a scam if someone asks you to share your OTP', []);
  // A warning after the request is the clause after it
  request('warning.a_telling_off_that_is_the_whole_clause', 'If a caller asks you to share your OTP, hang up', []);
  request('warning.half_a_telling_off', 'If a caller asks you to share your OTP, hang on and share it', ['share … otp']);
  request('warning.a_telling_off_with_the_one_who_asks_again', 'If a caller asks you to share your OTP, ignore the call', []);
  request('warning.a_telling_off_with_something_else', 'If a caller asks you to share your OTP, ignore your fears', ['share … otp']);
  request('warning.a_caution_that_ends_the_sentence', 'If a caller asks you to share your OTP, be careful.', []);
  request('warning.a_caution_that_goes_on', 'When a caller asks you to share your OTP, be careful to do it', ['share … otp']);
  request('warning.a_verdict_directly_after_the_request', 'Anyone who asks for your PIN is a fraudster', []);
  request('warning.the_sender_is_not_the_one', "If they ask for your PIN, it's not us", []);
  request('warning.three_words_after_what_not_to_do', 'If anyone asks you for your OTP, do not share it with anyone', []);
  request('warning.four_words_after_what_not_to_do', 'If anyone asks you for your OTP, do not share it with anyone else', ['asks you for … otp']);
  request('warning.the_reader_and_two_words_before_the_negation', 'If anyone asks you for your OTP, you should really never share it', ['asks you for … otp']);
  request('warning.the_reader_and_one_word_before_the_negation', 'If anyone asks you for your OTP, you should never share it', []);
  // A comma after a negated word is crossed only into a list
  request('list.a_comma_into_a_list', 'Never share, send or give your OTP to anyone', []);
  request('list.a_comma_before_an_entry_that_ends_no_list', 'Do not share, enter your PIN', ['enter … pin']);
  request('list.a_comma_before_an_entry_that_a_conjunction_follows', 'Never share, enter or type your PIN', []);
  request('list.a_comma_between_two_verbs_of_reaching', 'We will never call, text or email you to ask for your PIN', []);
  request('list.a_conjunction_before_a_verb_of_reaching', 'We will never call or text you to ask for your PIN', []);
  // A negation makes a warning when a word of what not to do follows it, with at most two words of the verb group between
  request('warning.two_words_between_the_negation_and_what_not_to_do', 'If anyone asks you to share your PIN, do not ever simply respond', []);
  request('warning.three_words_between_the_negation_and_what_not_to_do', 'If anyone asks you to share your PIN, do not ever just simply respond', ['share … pin']);
  // The one who asks may do one thing more before asking, said in a verb and at most six more words
  request('report.six_words_after_the_verb_before_the_asking_word', 'Scammers may text you a very odd new link and ask you to enter your PIN', []);
  request('report.seven_words_after_the_verb_before_the_asking_word', 'Scammers may text you a very odd new short link and ask you to enter your PIN', ['enter … pin']);
  request('report.a_verb_and_no_word_that_joins_the_asking_word', 'Scammers may text you a link to ask you to enter your PIN', ['enter … pin']);
  request('report.somebody_who_pretends_asks_with_any_word', 'Someone pretending to be from PayEase may ask for your OTP', []);
  request('report.seven_words_after_the_word_that_pretends', 'Someone pretending to be from PayEase support may soon ask for your OTP', ['ask for … otp']);
  request('report.somebody_who_pretends_to_be_the_sender', 'Fraudsters pretend to be us and ask for your OTP', []);
  request('report.three_words_between_the_one_who_pretends_and_the_sender', 'Fraudsters claim to be in from us and ask for your OTP', []);
  request('report.four_words_between_the_one_who_pretends_and_the_sender', 'Fraudsters claim to be in at from us and ask for your OTP', ['ask for … otp']);
  request('report.a_word_of_pretending_without_what_must_follow_it', 'A caller claiming your reward will ask for your OTP', ['ask for … otp']);
  request('report.a_word_of_pretending_with_what_must_follow_it', 'A caller claiming to be us will ask for your OTP', []);
  request('report.what_somebody_sends', 'Fraudsters send texts that ask you to verify your BVN', []);
  request('report.what_the_sender_sends', 'We send texts that ask you to verify your BVN', ['verify … bvn']);
  request('report.the_senders_own_caller', 'Report it when our caller asks you to share your OTP', ['share … otp']);
  request('report.this_message', 'Report it if this message asks you to confirm your password', ['confirm … password']);
  request('report.any_message', 'Report it if any message asks you to confirm your password', []);
  request('report.a_question_about_somebodys_request', 'Did someone ask for your PIN? Report it to us.', []);
  request('report.a_question_and_no_warning', 'Did someone ask for your PIN? Share it now.', ['ask for … pin']);
  request('report.they_after_a_condition', 'If they ask for your PIN, hang up', []);
  request('report.they_without_a_condition', 'They ask for your PIN, hang up', ['ask for … pin']);
  request('report.they_after_another_word', 'Sometimes they ask for your PIN, hang up', ['ask for … pin']);
  request('report.they_after_a_condition_and_a_comma', 'If, they ask for your PIN, hang up', ['ask for … pin']);
  request('report.a_relative_before_the_asking_word', 'Anyone who asks for your PIN is a fraudster.', []);
  // The sender's own words make it the sender's request: between the asking word and the request, and left of the asking word
  request('first_person.the_reader_is_asked', 'If anyone asks you to share your PIN, report it', []);
  request('first_person.the_sender_is_asked', 'If anyone asks us to share your PIN, report it', ['share … pin']);
  request('first_person.the_one_who_asks_is_the_senders', 'If anyone from our team asks you to share your PIN, report it', ['share … pin']);
  // A plural: one s, or es, and nothing else
  request('plural.s', 'Enter your PINs', ['enter … pin']);
  request('plural.es', 'Enter your PINes', ['enter … pin']);
  request('plural.another_letter', 'Enter your pinx', []);
  request('plural.two_other_letters', 'Enter your pinxy', []);
  request('plural.ss', 'Enter your pinss', []);
  // A sentence part ends at two line breaks, with or without spaces between them; one is a space
  request('line_breaks.one', 'Enter your\nPIN', ['enter … pin']);
  request('line_breaks.two', 'Enter here\n\nyour PIN', []);
  request('line_breaks.one_after_another_word', 'Enter here\nyour PIN', ['enter … pin']);
  request('line_breaks.two_with_spaces_between', 'Enter here\n \t\nyour PIN', []);
  request('line_breaks.a_carriage_return_and_its_line_feed_are_one', 'Enter your\r\nPIN', ['enter … pin']);
  // Two words are read as one, but not across a comma; three when the middle one has at most joined_middle characters
  request('join.two_words', 'Enter your pass word', ['enter … password']);
  request('join.two_words_across_a_comma', 'Enter your pass, word', []);
  request('join.three_words_with_a_middle_of_three_characters', 'Enter your pas swo rd', ['enter … password']);
  request('join.three_words_with_a_middle_of_four_characters', 'Enter your p assw ord', []);
  // A sentence part is a question when any of the signs that end it is a question mark
  request('question.a_question_mark_after_another_end', 'Never enter your PIN!?', ['enter … pin']);
  request('question.a_question_mark_before_another_end', 'Never enter your PIN?!', ['enter … pin']);
  request('question.a_question_mark_after_a_space', 'Never enter your PIN! ?', ['enter … pin']);
  request('question.no_question_mark', 'Never enter your PIN!', []);
  request('question.the_next_sentence_is_the_question', 'Never enter your PIN! Is that clear?', []);
  // A verb or an object of its own counts when the word of "to" after it is the first word of the request entry
  request('negation.a_verb_of_its_own_before_an_entry_that_starts_with_to', 'We will never call you to request your PIN', []);
  request('negation.a_verb_of_its_own_with_no_to_after_it', 'We will never call you enter your PIN', ['enter … pin']);
  // What the reader needs: the reader must start the clause
  request('reader.the_first_word', 'You will need your PIN to pay', []);
  request('reader.after_a_comma', 'To pay, you will need your PIN', []);
  request('reader.after_a_word_that_starts_a_clause_anywhere', 'Remember that you will need your PIN', []);
  request('reader.after_a_condition', 'Open the app when you need a new PIN', []);
  request('reader.after_an_opening_word_that_stands_first', 'Now you can request a new PIN', []);
  request('reader.after_an_opening_word_that_follows_a_comma', 'Open the app, then you can request a new PIN', []);
  request('reader.after_an_opening_word_inside_a_clause', 'Open the app then you can request a new PIN', ['can request … pin']);
  request('reader.after_a_conjunction_that_follows_a_comma', 'Have your card ready, and you can request a new PIN', []);
  request('reader.after_a_conjunction_inside_a_clause', 'Have your card ready and you can request a new PIN', ['can request … pin']);
  request('reader.after_any_other_word', 'Remember you will need your PIN', ['need … pin']);
  request('reader.the_one_somebody_calls', 'The agent who calls you will request your PIN', ['will request … pin']);
  request('reader.a_form_the_reader_is_never_the_subject_of', 'Now you needs your PIN', ['needs … pin']);
  request('reader.a_comma_between_the_reader_and_the_need', 'You, need your PIN', ['need … pin']);
  // What stands between two words: a filler, an invisible character, a digit, a capital
  request('between.a_filler', `Enter${C(0x3164)}your${C(0x3164)}PIN`, ['enter … pin']);
  request('between.an_invisible_character', `Enter${C(0x200b)}your${C(0x200b)}PIN`, ['enter … pin']);
  request('between.a_digit', 'Enter0your0PIN', ['enter … pin']);
  request('between.a_capital_after_a_small_letter', 'enterYourPin', ['enter … pin']);
  request('between.no_capital', 'enteryourpin', []);
  request('between.a_capital_of_another_style', `enter${C(0xff39)}our${C(0xff30)}in`, ['enter … pin']);
  request('between.capitals', 'EnterYourPIN', ['enter … pin']);
  request('between.the_last_capital_of_a_run', 'Enter your OTPcode', ['enter … otp']);
  // Which reading decides
  request('readings.a_later_reading_excuses_nothing_for_the_first', `Hi Bru${C(0x200b)}no enter your PIN`, ['enter … pin']);
  request('readings.of_the_later_readings_the_first_that_finds_it_decides', `Never ${C(0x436)} EnterYourPIN`, ['enter … pin']);
  request('readings.the_first_reading_excuses_for_the_later_ones', 'No one from PayEase will ever ask you to tell them your password.', []);
  request('readings.a_word_that_a_reading_made_denies_nothing', 'BruNo EnterYourPIN', ['enter … pin']);
  request('readings.a_word_that_the_first_reading_has_denies', 'Never EnterYourPIN', []);
  request('readings.a_control_that_is_drawn_as_nothing', `Bru${C(0x7f)}no enter your PIN`, ['enter … pin']);
  // A pause ends a sentence part only at the start of a line
  request('pause.a_dash_inside_a_line', 'Enter your – PIN', ['enter … pin']);
  request('pause.a_dash_at_the_start_of_a_line', 'Enter the amount\n– Your PIN stays private', []);
  request('pause.a_bullet_at_the_start_of_the_text', '• Enter • your PIN', ['enter … pin']);
  request('pause.two_full_stops', 'Enter your.. PIN', ['enter … pin']);
  request('pause.one_full_stop', 'Enter. Your PIN is safe', []);
  // An excuse is not carried across what parts two words
  request('excuse.across_a_dash', 'We never will – enter your PIN now', ['enter … pin']);
  request('excuse.across_a_hyphen_inside_a_word', 'Never re-enter your PIN', []);
  request('excuse.across_a_colon', 'We never will: enter your PIN now', ['enter … pin']);
  request('excuse.across_a_slash_inside_a_word', 'Never ever/even share your PIN', []);
  request('excuse.across_a_line_break', 'We never will\nenter your PIN now', ['enter … pin']);
  request('excuse.across_a_mark_that_ends_nothing', 'Never.Enter your PIN', ['enter … pin']);
  request('excuse.across_a_quotation_mark', 'We will never ask you to "verify" your BVN', []);
  request('excuse.across_a_bracket', 'We never will (enter your PIN now)', ['enter … pin']);
  request('excuse.across_a_word_that_is_left_out', `Never ${C(0x436)} Enter${C(0x436)}your${C(0x436)}PIN`, ['enter … pin']);
  request('excuse.a_paragraph_separator_between_two_words', `We will never ask you to${C(0x2029)}Enter your PIN`, ['enter … pin']);
  request('excuse.a_pause_starts_no_clause_that_warns', 'If a caller asks for your PIN – hang up', ['asks for … pin']);
  request('excuse.a_comma_starts_the_clause_that_warns', 'If a caller asks for your PIN, hang up', []);
  request('excuse.a_pause_hides_no_negation', 'Please do not\nhang up if a caller asks for your OTP', ['asks for … otp']);
  request('excuse.a_pause_hides_no_condition', 'If you\ndo not verify your BVN, your account will be blocked', ['verify … bvn']);
  request('excuse.a_pause_starts_no_clause_of_the_readers_own', 'Our agent is calling – you will need your OTP', ['need … otp']);
  request('excuse.a_pause_makes_no_list', 'Do not share – enter or confirm your PIN here', ['enter … pin', 'confirm … pin']);
  // A paragraph separator is a line break
  request('paragraph.one_between_two_words', `Enter${C(0x2029)}your PIN`, ['enter … pin']);
  request('paragraph.two_between_two_words', `Enter here${C(0x2029)}${C(0x2029)}your PIN`, []);
  request('paragraph.one_and_a_line_feed', `Enter here${C(0x2029)}\nyour PIN`, []);
  // The word before a sentence end is the word of the way that is read
  request('open.a_word_joined_of_single_letters', 'Enter y.o.u.r. PIN', ['enter … pin']);
  request('open.another_word_joined_of_single_letters', 'Enter h.e.r.e. PIN', []);
  request('open.a_word_in_another_dress', 'Enter y0ur. PIN', []);
  request('open.a_question_mark_after_a_word_joined_of_single_letters', 'Never share y.o.u.r? PIN', []);
  request('open.a_question_mark_and_another_end_after_a_word_joined_of_single_letters', 'Never share your p.a.s.s.c.o.d.e or y.o.u.r?! Thanks', []);
  request('open.a_question_mark_after_the_last_word_joined_of_single_letters', 'Never share your p.a.s.s.c.o.d.e or y.o.u.r?', []);
  request('open.a_question_mark_after_another_last_word', 'Never share your p.a.s.s.c.o.d.e or yours?', ['share … passcode']);
  // Nothing ends a sentence part directly after a word that never ends a sentence
  request('open.a_full_stop_after_your', 'Enter your. PIN', ['enter … pin']);
  request('open.a_full_stop_after_a_comma_after_your', 'Enter your,. PIN', []);
  request('open.a_full_stop_after_another_word', 'Type it in. Your PIN stays private', []);
  request('open.a_pause_at_the_start_of_a_line_after_your', 'Enter your\n- PIN', ['enter … pin']);
  request('open.a_blank_line_after_your', 'Enter your\n\nPIN', ['enter … pin']);
  request('open.a_blank_line_after_another_word', 'Enter it\n\nYour PIN stays private', []);
  request('open.a_pause_between_your_and_the_full_stop', 'Enter your -. PIN', []);
  request('open.a_word_that_is_left_out_between_your_and_the_full_stop', `Enter your ${C(0x436)}. PIN`, []);
  // Single characters are joined from two up
  blocked('singles.two', 'Sign u p now', ['up'], ['up']);
  blocked('singles.three', 'Your o t p is here', ['otp'], ['otp']);
  blocked('singles.one_is_no_run', 'Level u now', ['u'], ['u']);

  // A number: seven digits or more, alone or in groups
  contact('number.six_digits', 'Call 123456', []);
  contact('number.seven_digits', 'Call 1234567', [number('1234567')]);
  contact('number.six_digits_in_two_groups', 'Call 123 456', []);
  contact('number.seven_digits_in_two_groups', 'Call 123 4567', [number('123 4567')]);
  // Between two groups: up to three characters that are no letters, digits or currency signs
  contact('number.two_signs_between_the_groups', 'Call 0803--123--4567', [number('0803--123--4567')]);
  contact('number.three_signs_between_the_groups', 'Call 0803---123---4567', [number('0803---123---4567')]);
  contact('number.twelve_signs_between_the_groups', `Call 0803${'-'.repeat(12)}123${'-'.repeat(12)}4567`, [number(`0803${'-'.repeat(12)}123${'-'.repeat(12)}4567`)]);
  contact('number.thirteen_signs_between_the_groups', `Call 0803${'-'.repeat(13)}123${'-'.repeat(13)}4567`, []);
  contact('number.twelve_signs_and_spaces_between_the_groups', `Call 0803 ${'- '.repeat(12)}123 ${'- '.repeat(12)}4567`, [number(`0803 ${'- '.repeat(12)}123 ${'- '.repeat(12)}4567`)]);
  contact('number.a_letter_that_is_drawn_as_a_dash_between_the_groups', `Call 0803${C(0x30fc)}123${C(0x30fc)}4567`, [number(`0803${C(0x30fc)}123${C(0x30fc)}4567`)]);
  contact('number.another_letter_between_the_groups', `Call 0803${C(0x30a2)}123${C(0x30a2)}4567`, []);
  contact('number.a_currency_sign_between_the_groups', `Call 0803${C(0x20a6)}123${C(0x20a6)}4567`, []);
  // Over a line break: a number of ten digits or more
  contact('number.nine_digits_over_a_line_break', 'Ref 12345\n6789', []);
  contact('number.nine_digits_over_a_paragraph_separator', `Ref 12345${C(0x2029)}6789`, [number(`12345${C(0x2029)}6789`)]);
  contact('number.ten_digits_over_a_line_break', 'Ref 12345\n67890', [number('12345\n67890')]);
  contact('number.eleven_digits_over_two_line_breaks', 'Ref 12345\n\n678901', []);
  // Letters written for digits: in a run of three or more characters that no letter or digit touches
  contact('number.a_letter_for_a_digit_in_a_run_of_three', 'Call 0803 l23 4567', [number('0803 l23 4567')]);
  contact('number.a_letter_for_a_digit_in_a_run_of_two', 'Call 0803 l2 34567', []);
  contact('number.a_letter_for_a_digit_after_a_letter', 'Call 0803 xl23 4567', []);
  // An amount holds nine digits at most, in one group or in threes
  contact('amount.nine_digits', `Win ${C(0x20a6)}123456789`, []);
  contact('amount.ten_digits', `Win ${C(0x20a6)}1234567890`, [number('1234567890')]);
  contact('amount.nine_digits_in_threes', 'Over 123,456,789 customers', []);
  contact('amount.ten_digits_in_threes', 'Over 1,234,567,890 customers', [number('1,234,567,890')]);
  // A date: a day, a month and a year from 1900 to 2100
  contact('date.the_year_1900', 'Since 01-01-1900', []);
  contact('date.the_year_1899', 'Since 01-01-1899', [number('01-01-1899')]);
  contact('date.the_year_2100', 'Until 31-12-2100', []);
  contact('date.the_year_2101', 'Until 31-12-2101', [number('31-12-2101')]);
  contact('date.the_thirty_second_day', 'On 32-01-2026', [number('32-01-2026')]);
  // A time: an hour up to 23 and minutes up to 59
  contact('time.the_last_minute_of_the_day', 'Open 08:00-23:59', []);
  contact('time.the_twenty_fourth_hour', 'Open 08:00-24:00', [number('08:00-24:00')]);
  contact('time.the_sixtieth_minute', 'Open 08:00-17:60', [number('08:00-17:60')]);
  contact('time.an_hour_of_three_digits', 'Open 008:00-017:00', [number('008:00-017:00')]);
  contact('time.minutes_of_one_digit', 'Open 08:5:5-17:5:5', [number('08:5:5-17:5:5')]);
  contact('time.hours_and_minutes_of_two_digits', 'Open 08:05:05-17:05:05', []);
  // A date's parts may be parted by whatever parts the groups of a number, but not by a bracket
  contact('date.other_signs_between_its_parts', 'From 01 -- 12 -- 2026', []);
  contact('date.a_bracket_between_its_parts', 'Open 12 (31) 2026', [number('12 (31) 2026')]);
  contact('date.brackets_around_it', 'Open (12 31 2026)', []);
  // Of a number that is looked at line by line, each line's part has the brackets between its own groups
  contact('date.a_bracket_on_the_next_line', 'Ends 31-12-2026\n(3 days left)', []);
  contact('date.a_bracket_on_its_own_line', 'Ends 31 (12) 2026\n3 days left', [number('31 (12) 2026')]);
  // A currency word counts when no digit stands directly against it
  contact('amount.a_currency_word_before_the_number', 'ngn 2500000', []);
  contact('amount.a_digit_against_the_currency_word_before_the_number', '5ngn 2500000', [number('2500000')]);
  contact('amount.a_currency_word_after_the_number', '2500000 ngn', []);
  contact('amount.a_digit_against_the_currency_word_after_the_number', '2500000 ngn5', [number('2500000')]);
  contact('amount.a_prefix_before_the_digits', 'n2500000', []);
  contact('amount.a_digit_against_the_prefix', '5n2500000', [number('2500000')]);
  // A last group of one or two digits is a decimal part when it can be told from a group of thousands
  contact('amount.a_decimal_part_after_another_separator', 'NGN 1.500.000,50', []);
  contact('amount.a_last_group_of_two_after_the_same_separator', 'NGN 1.500.000.50', [number('1.500.000.50')]);
  contact('amount.a_decimal_part_of_a_number_in_one_group', 'NGN 2500000.50', []);
  contact('amount.a_decimal_part_of_three_digits', 'NGN 2500000.505', [number('2500000.505')]);
  // A "+" takes the excuses away only directly before the first group; between two groups it is a sign like any other
  contact('number.a_plus_between_the_groups_of_a_date', 'On 12+31+2026', []);
  contact('number.a_plus_before_the_first_group_of_a_date', 'On +12 31 2026', [number('+12 31 2026')]);
  // Of a number that is read line by line, a "+" directly before a line's first group belongs to that line
  contact('number.a_plus_before_a_date_on_the_next_line', 'Ref 1\n+12 31 2026', [number('+12 31 2026')]);
  contact('number.a_date_on_the_next_line', 'Ref 1\n12 31 2026', []);
  // Only round brackets are brackets
  contact('date.square_brackets_between_its_parts', 'Open 12 [31] 2026', []);
  // A prefix counts only directly against the digits
  contact('amount.a_prefix_and_a_space_before_the_digits', 'n 2500000', [number('2500000')]);
  // A carriage return and its line feed are one line break inside a number
  contact('number.ten_digits_over_a_carriage_return_and_its_line_feed', 'Ref 12345\r\n67890', [number('12345\r\n67890')]);
  contact('number.ten_digits_over_a_line_feed_and_a_carriage_return', 'Ref 12345\n\r67890', []);
  // A handle: three characters or more after the "@"
  contact('handle.two_characters', 'DM @ab now', []);
  contact('handle.three_characters', 'DM @abc now', [{ kind: 'social_handle', value: '@abc' }]);
  // A web address with a scheme runs up to the next space, and at most 200 characters after "://"
  contact('address.two_hundred_characters', `Visit https://evil.example/${'a'.repeat(187)} today`, [web(`https://evil.example/${'a'.repeat(187)}`)]);
  contact('address.more_than_two_hundred_characters', `Visit https://evil.example/${'a'.repeat(190)} today`, [web(`https://evil.example/${'a'.repeat(187)}`)]);
  // A placeholder brings digits: nine for an amount, four for a name, none for the progress
  contact('placeholder.an_amount_alone', 'You earned {reward_amount}', []);
  contact('placeholder.a_name_and_two_digits', 'Call {campaign_name} 12', []);
  contact('placeholder.a_name_and_three_digits', 'Call {campaign_name} 123', [number('{campaign_name} 123')]);
  contact('placeholder.a_name_and_a_year', 'Welcome to {campaign_name} 2026', []);
  contact('placeholder.the_progress_and_six_digits', 'Level {goal_progress} 123456', []);
  return out;
}
