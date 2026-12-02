// The fixed tables of the text and address rules (SPEC.md, "Text rules"). Every port uses these same tables, from
// `server/conformance/vectors/signing/data.json` and `fold.json`, and never asks its own runtime about Unicode, so
// one text gets one answer in every language and on every runtime. Ranges are inclusive pairs of code points.
import { TLDS_TEXT, TLD_LIST_VERSION, UNICODE_TLDS_TEXT } from './tlds.js';
import {
  CAPITALS_TEXT,
  EUROPEAN_NUMBERS_TEXT,
  FOLD_MAP_TEXT,
  FOLD_REMOVE_TEXT,
  LEFT_TO_RIGHT_TEXT,
  MARKS_TEXT,
  NONSPACING_MARKS_TEXT,
  RIGHT_TO_LEFT_TEXT,
  SEPARATORS_TEXT,
  SMALL_LETTERS_TEXT,
  TABLE_VERSION,
  UNICODE_VERSION,
} from './unicode-data.js';

export { TABLE_VERSION, TLD_LIST_VERSION, UNICODE_VERSION };

export type Range = readonly [number, number];

const readRanges = (text: string): Range[] =>
  text
    .trim()
    .split(' ')
    .map((item) => {
      const [low, high] = item.split('-') as [string, string | undefined];
      return [parseInt(low, 16), parseInt(high ?? low, 16)] as const;
    });

/** True when the code point is inside one of the ranges, which are sorted and don't overlap. */
export function inRanges(codePoint: number, ranges: readonly Range[]): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = ranges[middle] as Range;
    if (codePoint < range[0]) high = middle - 1;
    else if (codePoint > range[1]) low = middle + 1;
    else return true;
  }
  return false;
}

// FOLDING (generated: unicode-data.ts)

/** Code points dropped by folding: invisible characters, direction marks, variation selectors, tags. */
export const FOLD_REMOVE: readonly Range[] = readRanges(FOLD_REMOVE_TEXT);

/** What every other code point is read as. A code point that isn't here stays as it is. */
export const FOLD_MAP: ReadonlyMap<number, string> = new Map(
  FOLD_MAP_TEXT.trim()
    .split(' ')
    .map((pair) => {
      const [from, to] = pair.split('=') as [string, string];
      return [parseInt(from, 16), String.fromCodePoint(...to.split('+').map((item) => parseInt(item, 16)))] as const;
    }),
);

/** Accents, tone marks and enclosing marks: kept in a folded text, set aside when a word is compared. */
export const MARKS: readonly Range[] = readRanges(MARKS_TEXT);

/** Characters from U+0080 up that end a word. Below U+0080 everything but the letters and digits does. */
export const SEPARATORS: readonly Range[] = readRanges(SEPARATORS_TEXT);

/**
 * What a screen sets from right to left, or what parts a line that is set so: every code point of bidirectional
 * class R, AL or AN, punctuation and the code points nobody is assigned to yet included. The direction marks are
 * not in it. A text that holds one of these is read in the order it was sent and in the orders a screen shows it.
 */
export const RIGHT_TO_LEFT: readonly Range[] = readRanges(RIGHT_TO_LEFT_TEXT);
/**
 * How a screen sets every other code point from U+0080 up, by its bidirectional class: from the left (class L),
 * as a digit (EN), or with the character it stands on (NSM). What is in none of these, and not right-to-left, is
 * neutral. What a character is read as says nothing about where a screen puts it: a multiplication sign is read
 * as an x and set like a sign.
 */
export const LEFT_TO_RIGHT: readonly Range[] = readRanges(LEFT_TO_RIGHT_TEXT);
export const EUROPEAN_NUMBERS: readonly Range[] = readRanges(EUROPEAN_NUMBERS_TEXT);
export const NONSPACING_MARKS: readonly Range[] = readRanges(NONSPACING_MARKS_TEXT);
/**
 * Capitals and small letters from U+0080 up, of every script that has the two (the Uppercase and Lowercase
 * properties). Below U+0080 they are `A` to `Z` and `a` to `z`. Where a capital follows a small letter, two
 * words that were written without a space part.
 */
export const CAPITALS: readonly Range[] = readRanges(CAPITALS_TEXT);
export const SMALL_LETTERS: readonly Range[] = readRanges(SMALL_LETTERS_TEXT);
/**
 * Characters that part a line or a paragraph on some screens and not on others: a tab, the other controls that
 * separate, and the line and paragraph separators. A text that holds one of them, or a carriage return with no
 * line feed after it, next to a right-to-left character is refused: where a screen puts its words is not known.
 */
export const LINE_CONTROLS: readonly number[] = [0x09, 0x0b, 0x0c, 0x1c, 0x1d, 0x1e, 0x1f, 0x85, 0x2028, 0x2029];

/**
 * Invisible characters that set the order of what follows them: the embeddings, the overrides and the isolates.
 * They nest, and no reading follows them. A text that holds one is refused.
 */
export const DIRECTION_OVERRIDES: readonly number[] = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069];

/**
 * Invisible characters with a direction of their own: U+200E is set from the left, U+061C and U+200F from the
 * right. They have a use only in a text with right-to-left characters: a text that holds one and no such
 * character is refused. Where they are allowed they count like a visible character of their direction.
 */
export const DIRECTION_MARKS: readonly number[] = [0x061c, 0x200e, 0x200f];
/** The direction marks that are set from the right. */
export const RIGHT_TO_LEFT_MARKS: readonly number[] = [0x061c, 0x200f];
/** The direction mark that is set from the left. */
export const LEFT_TO_RIGHT_MARK = 0x200e;

// WORDS

/** Text from code points, so no editor or tool can change a character that looks like another. */
const chars = (...codePoints: number[]): string => String.fromCodePoint(...codePoints);

/**
 * Characters read as the letter they stand in for when a word is compared with a list entry. Both sides go through
 * it, so `l`, `1`, `|` and `!` are one letter, and so are `o`, `0` and an empty pair of brackets (`passw()rd`);
 * `8` is a `b`, and `w` is the two `v` it is drawn as (`CW` for `CVV`).
 */
export const SKELETON: Readonly<Record<string, string>> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '8': 'b',
  '@': 'a',
  $: 's',
  l: 'i',
  '|': 'i',
  '!': 'i',
  '(': 'o',
  ')': '',
  w: 'vv',
};

/** Signs that count as part of a word when an ASCII letter or digit stands on both sides (`p@ss`, `P!N`, `passw()rd`). */
export const INNER_SIGNS = '@$!|()';

/** The most characters the middle one of three words may have for the three to be read as one (`pass wo rd`). */
export const JOINED_MIDDLE = 3;

/** Scripts written without spaces between words: an entry in one of them is looked for anywhere in the text. */
export const UNSPACED_SCRIPTS: readonly Range[] = [
  [0x0e00, 0x0eff],
  [0x1000, 0x109f],
  [0x1780, 0x17ff],
  [0x3040, 0x30ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xac00, 0xd7af],
  [0xf900, 0xfaff],
  [0x20000, 0x2fa1f],
];

/**
 * Characters that end a sentence part, unless a word character stands directly on both sides (`3.5`, `U.S.A`,
 * `your.PIN`). A colon doesn't end one: what follows it belongs to what came before.
 */
export const CLAUSE_ENDS = `.!?;${chars(0x3002, 0x061f, 0x061b, 0x06d4, 0x0964, 0x0965)}`;
/**
 * Pauses: a hyphen, the dashes, the bullets and the middle dot. Inside a line a reader reads on over one
 * ("Enter your – PIN"), so it ends nothing. As the first character of a line it starts an item of a list, and
 * ends the sentence part before it.
 */
export const PAUSES = `-${chars(0x00b7, 0x2022, 0x2023, 0x2043, 0x2219, 0x25e6, 0x2013, 0x2014, 0x2015)}`;
/**
 * Words that never end a sentence. A full stop, or any other character of `CLAUSE_ENDS`, directly after one of
 * them ends nothing: "Enter your. PIN" is one sentence part.
 */
export const OPEN_WORDS: readonly string[] = ['your', 'our', 'my', 'the', 'their', 'votre', 'vos', 'notre', 'nos'];
/**
 * Quotation marks, as folding leaves them. A word in quotation marks is said like any other: for the excuses
 * they part nothing.
 */
export const QUOTES = `"'\`${chars(0x00ab, 0x00bb, 0x2018, 0x2019, 0x201a, 0x201b, 0x201c, 0x201d, 0x201e, 0x201f, 0x2032, 0x2039, 0x203a, 0x300c, 0x300d, 0x300e, 0x300f)}`;
/**
 * Signs that part nothing when a word character stands directly on both sides of them: a colon, a slash and
 * the hyphens of every kind (`12:30`, `and/or`, a Hebrew maqaf). A character of `PAUSES` in that place parts
 * nothing either (`re-enter`).
 */
export const WORD_JOINERS = `:/${chars(0x058a, 0x05be, 0x2010, 0x2011, 0x2012)}`;
export const QUESTION_MARKS = `?${chars(0x061f)}`;
export const COMMAS = `,${chars(0x060c, 0x3001)}`;
/**
 * Line breaks, the paragraph separator among them: a screen sets one like the others. One is a space; two or
 * more with only spaces between them end a sentence part.
 */
export const LINE_BREAKS = chars(0x0a, 0x0d, 0x0b, 0x0c, 0x85, 0x2028, 0x2029);
/** What ends a line on a screen: the line breaks and the paragraph separator. Each line is set by itself. */
export const LINE_ENDS = chars(0x0a, 0x0d, 0x0b, 0x0c, 0x85, 0x2028, 0x2029);
/**
 * How many characters that are no spaces, no letters and no digits may stand between two groups of one
 * number: `0803----123----4567` is one number, whatever the signs are.
 */
export const NUMBER_SIGNS = 12;
/**
 * Letters that are drawn as a dash, a dot or a colon: the long vowel marks of Japanese, a Korean vowel, the
 * Chinese numeral one, a Bopomofo letter, the sinological dot and the triangular colon. Between two groups of
 * digits a reader takes each for the sign it looks like, and so does the contact rule; anywhere else they
 * are the letters they are.
 */
export const NUMBER_DASHES = chars(0x02d0, 0x1173, 0x30fc, 0x3127, 0x4e00, 0xa78f);
/** A sign that belongs to a number when a digit stands directly on both sides of it (`1,500.50`, `12:30`). */
export const NUMBER_JOINERS = '+-,./:';
/** Spaces inside a line. */
export const SPACES = chars(0x20, 0x09);
/**
 * Every other space and line separator: what a settings line may not start with, and what an email address in a
 * request may not hold. Sorted ranges.
 */
export const OTHER_SPACES: readonly Range[] = [
  [0x0b, 0x0c],
  [0x85, 0x85],
  [0xa0, 0xa0],
  [0x1680, 0x1680],
  [0x2000, 0x200a],
  [0x2028, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x205f],
  [0x3000, 0x3000],
  [0xfeff, 0xfeff],
];

// CONTACT DETAILS

/** A long number right after or before one of these signs is an amount of money, not a phone or account number. */
export const CURRENCY_SIGNS = '₦$£€¥₵₹₱¢';

/** A long number right before or after one of these words (already lowercase) is an amount of money. */
export const CURRENCY_WORDS: readonly string[] = [
  'ngn', 'naira', 'kobo', 'usd', 'eur', 'gbp', 'ghs', 'ghc', 'kes', 'ksh', 'zar', 'ugx', 'ush', 'tzs', 'tsh', 'rwf', 'xof', 'xaf', 'cfa', 'fcfa', 'egp', 'mad', 'etb', 'zmw', 'bwp',
  'mwk', 'aoa', 'cdf', 'mzn', 'sll', 'gmd', 'lrd', 'nad', 'dzd', 'tnd', 'sdg', 'inr', 'aed', 'cad', 'aud', 'cny', 'jpy', 'dollar', 'dollars', 'euro', 'euros', 'pound', 'pounds',
  'cedi', 'cedis', 'shilling', 'shillings', 'rand', 'franc', 'francs',
];

/** The same, for a word that counts only when it stands straight before the digits (`N2500000`). */
export const CURRENCY_PREFIXES: readonly string[] = ['n'];

/** Letters read as digits inside a run of digits (`O8O3 l23 4567`). */
export const DIGIT_LETTERS: Readonly<Record<string, string>> = { o: '0', i: '1', l: '1' };

const TLD_LIST: readonly string[] = TLDS_TEXT.trim().split(' ');
/** Every top-level domain, lowercase, in its ASCII form. */
export const TOP_LEVEL_DOMAINS: readonly string[] = TLD_LIST;
/** The top-level domains of other scripts, in their own letters (as the list has them, before folding). */
export const UNICODE_TOP_LEVEL_DOMAINS: readonly string[] = UNICODE_TLDS_TEXT.trim().split(' ');

// MESSAGES

/** The values a text may be filled with on the phone. */
export const PLACEHOLDERS: readonly string[] = ['first_name_of_referrer', 'campaign_name', 'partner_display_name', 'reward_amount', 'goal_progress'];

/**
 * What a signer takes a filled-in value for, since a value is not signed: `words` is true for a value that may
 * be any few words (a rule then reads it as a word that asks, and as any one word of a listed phrase), and
 * `digits` is the most digits it can bring next to the digits of the text. A name brings at most two digits or
 * one year; an amount up to nine digits; the progress is counted by the app itself and brings none.
 */
export const PLACEHOLDER_VALUES: Readonly<Record<string, { readonly words: boolean; readonly digits: number }>> = {
  first_name_of_referrer: { words: true, digits: 4 },
  campaign_name: { words: true, digits: 4 },
  partner_display_name: { words: true, digits: 4 },
  reward_amount: { words: false, digits: 9 },
  goal_progress: { words: false, digits: 0 },
};

/**
 * Signs that join a placeholder to what stands on their other side (`{x}.com`, `@{x}`, `*{x}#`). A text is
 * refused when one stands directly against a placeholder; of `PLACEHOLDER_SOFT_SIGNS` (a full stop, a colon)
 * only when a letter, a digit, a mark or another placeholder stands on its other side, since those two also end
 * a sentence.
 */
export const PLACEHOLDER_SIGNS = '.@/:#*+-_=&';
export const PLACEHOLDER_SOFT_SIGNS = '.:';

/** Query parameters every web address may carry. */
export const UTM_PARAMETERS: readonly string[] = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

/** The layout versions whose actions and texts this core knows how to find. */
export const SCHEMA_VERSIONS: readonly number[] = [1];

/**
 * Domains that Clikgate itself serves links on, with every host under them. Where such a link leads is decided
 * by Clikgate when it is opened, so an address on one of them is never signed as a web address or a deep link:
 * it goes into a message as a Clikgate link, whose destination is signed with it.
 */
export const CLIKGATE_LINK_DOMAINS: readonly string[] = ['ciz.to', 'ciz.ng', 'clikgate.page'];

/**
 * Names under which anybody can get a host of their own: country-code second levels and hosting services. A
 * wildcard over one of them (`*.co.uk`, `*.vercel.app`) would allow every site there, so it can't be listed.
 */
export const SHARED_SUFFIXES: readonly string[] = [
  'vercel.app', 'netlify.app', 'web.app', 'firebaseapp.com', 'github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'herokuapp.com', 'onrender.com', 'fly.dev', 'azurewebsites.net',
  'cloudfront.net', 'amazonaws.com', 'appspot.com', 'blogspot.com', 'wordpress.com', 'wixsite.com', 'glitch.me', 'repl.co', 'ngrok.io', 'ngrok.app', 'surge.sh', 'weebly.com',
  'myshopify.com', 'webflow.io', 'framer.app', 'carrd.co', 'notion.site', 'sites.google.com', 'r2.dev', 's3.amazonaws.com', 'storage.googleapis.com', 'web.core.windows.net',
];
/** Second-level names that many countries hand out under their own code: `co.uk`, `com.ng`, `org.za`. */
export const SHARED_SECOND_LEVELS: readonly string[] = ['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go', 'mil', 'sch', 'gob', 'nom', 'biz', 'info', 'name', 'mobi', 'ltd', 'plc'];

/** App link schemes that open another app or a system feature, and so can't be listed as the app's own. */
export const UNSAFE_SCHEMES: readonly string[] = [
  'http', 'https', 'javascript', 'data', 'file', 'vbscript', 'about', 'blob', 'content', 'intent', 'tel', 'sms', 'smsto', 'mms', 'mailto', 'geo', 'market', 'itms', 'itms-apps',
  'itms-services', 'ws', 'wss', 'ftp', 'whatsapp', 'tg', 'telegram', 'fb', 'fb-messenger', 'instagram', 'twitter', 'viber', 'skype', 'facetime', 'facetime-audio', 'maps', 'comgooglemaps',
  'callto', 'sip', 'signal', 'snapchat', 'tiktok', 'line', 'weixin', 'wechat', 'zoomus',
];

// VALUES FILLED IN ON THE PHONE (SPEC.md, "Values filled in on the phone")

/** The letters a value may hold, by script. `marks` are the combining marks that script may carry besides U+0300 to U+036F. */
export interface ValueScript {
  readonly name: string;
  readonly ranges: readonly Range[];
  readonly marks: readonly Range[];
}

export const VALUE_SCRIPTS: readonly ValueScript[] = [
  {
    name: 'latin',
    ranges: [
      [0x41, 0x5a],
      [0x61, 0x7a],
      [0xc0, 0xd6],
      [0xd8, 0xf6],
      [0xf8, 0x24f],
      [0x253, 0x254],
      [0x256, 0x257],
      [0x259, 0x259],
      [0x25b, 0x25b],
      [0x263, 0x263],
      [0x28b, 0x28b],
      [0x1e00, 0x1eff],
    ],
    marks: [],
  },
  {
    name: 'greek',
    ranges: [
      [0x386, 0x386],
      [0x388, 0x38a],
      [0x38c, 0x38c],
      [0x38e, 0x3a1],
      [0x3a3, 0x3ce],
    ],
    marks: [],
  },
  {
    name: 'cyrillic',
    ranges: [
      [0x400, 0x481],
      [0x48a, 0x4ff],
    ],
    marks: [],
  },
  {
    name: 'armenian',
    ranges: [
      [0x531, 0x556],
      [0x561, 0x586],
    ],
    marks: [],
  },
  { name: 'hebrew', ranges: [[0x5d0, 0x5ea]], marks: [] },
  {
    name: 'arabic',
    ranges: [
      [0x621, 0x63a],
      [0x641, 0x64a],
      [0x671, 0x6d3],
      [0x6d5, 0x6d5],
    ],
    marks: [[0x653, 0x655]],
  },
  { name: 'nko', ranges: [[0x7ca, 0x7ea]], marks: [] },
  { name: 'georgian', ranges: [[0x10d0, 0x10fa]], marks: [] },
  { name: 'ethiopic', ranges: [[0x1200, 0x135a]], marks: [] },
  {
    name: 'hangul',
    ranges: [
      [0x1100, 0x1112],
      [0x1161, 0x1175],
      [0x11a8, 0x11c2],
      [0xac00, 0xd7a3],
    ],
    marks: [],
  },
  { name: 'tifinagh', ranges: [[0x2d30, 0x2d67]], marks: [] },
  {
    name: 'kana',
    ranges: [
      [0x3041, 0x3096],
      [0x30a1, 0x30fa],
      [0x30fc, 0x30fc],
    ],
    marks: [[0x3099, 0x309a]],
  },
  {
    name: 'han',
    ranges: [
      [0x3400, 0x4dbf],
      [0x4e00, 0x9fff],
    ],
    marks: [],
  },
  { name: 'vai', ranges: [[0xa500, 0xa60c]], marks: [] },
  { name: 'adlam', ranges: [[0x1e900, 0x1e943]], marks: [] },
];

/** The combining marks any value letter may carry: U+0300 to U+036F without U+034F, which is invisible. */
export const VALUE_MARKS: readonly Range[] = [
  [0x300, 0x34e],
  [0x350, 0x36f],
];

/**
 * Limits of each value. `punctuation` may stand between or after its letters. `maxDigits` is the most digits it
 * may hold; with `year`, it may instead hold one run of four digits that is a year from `VALUE_YEARS`, and no
 * other digit. With `phrase` it is long enough to say something, so it may hold none of `value_request_words`
 * and `value_contact_words`.
 */
export const VALUE_SHAPES = {
  first_name_of_referrer: { maxCharacters: 30, maxWords: 2, maxDigits: 0, year: false, phrase: false, punctuation: `-'${chars(0x2019)}` },
  campaign_name: { maxCharacters: 60, maxWords: 5, maxDigits: 2, year: true, phrase: true, punctuation: `-'${chars(0x2019)}.,&()!%` },
  partner_display_name: { maxCharacters: 60, maxWords: 5, maxDigits: 2, year: true, phrase: true, punctuation: `-'${chars(0x2019)}.,&()!%` },
} as const;

/** The years a name may hold as its one run of four digits. */
export const VALUE_YEARS: readonly [number, number] = [1900, 2100];

/** What a full stop may follow in a name, besides a single letter and a digit before another digit: `St.`, `Ltd.` (lowercase). */
export const VALUE_ABBREVIATIONS: readonly string[] = ['st', 'dr', 'mr', 'mrs', 'ms', 'inc', 'ltd', 'co', 'no'];

/**
 * Words that tell a reader how to reach somebody: a name of several words may hold none of them, so that a
 * value can't be "Message PayEaseHelp on Telegram" or "Text HELP to 5501".
 */
export const VALUE_CONTACT_WORDS: readonly string[] = [
  'call', 'dial', 'text', 'sms', 'email', 'mail', 'message', 'dm', 'inbox', 'chat', 'whatsapp', 'telegram', 'instagram', 'facebook', 'messenger', 'twitter', 'tiktok', 'snapchat', 'signal', 'viber', 'imo', 'wechat',
  'skype', 'gmail', 'yahoo', 'hotmail', 'outlook', 'ussd',
];

/**
 * Words of the signer's own lists that the tables an app reads don't hold yet: `value_request_words` is made
 * from the request words of one word and `value_secret_words` from the secret words, and an app that was
 * built with those tables keeps them. These words were added to the signer's lists after the tables were
 * last changed; they join the tables, and leave this list, when the tables next change.
 */
export const VALUE_HELD_WORDS: readonly string[] = ['write', 'paste', 'repeat', 'dictate', 'whisper', 'validate', 'revalidate', 'reconfirm', 'reverify', 'surrender', 'pincode'];

/** The most combining marks one letter of a value may carry. */
export const VALUE_MAX_MARKS = 3;

// REQUESTS FOR SECRETS

/**
 * Secret words: what nobody should be asked for in a message. `all` is used whatever languages are listed (these
 * names are used as they are in every language); the others are chosen by `text.secret_requests.languages`.
 *
 * How an entry is matched (the same for every list below):
 * - written plainly (`pin`, `mot de passe`, `ọ̀rọ̀ aṣínà`): it matches a word whatever accents and tone marks the
 *   word carries, with look-alike signs read as letters (`P1N`, `PlN`, `p@ssword`), with a final `s` or `es`
 *   (secret words and blocked words only), and split in two (`pass word`);
 * - starting with `=` (`=pín`): it matches only this word with exactly these accents and tone marks.
 */
export const SECRET_WORDS: Readonly<Record<string, readonly string[]>> = {
  all: ['pin', 'otp', 'cvv', 'cvc', 'cvv2', 'bvn', 'nin', 'mpin', 'tpin', 'password', 'passcode', 'passphrase', 'pincode'],
  en: [
    'one time password',
    'one time pin',
    'one time code',
    'verification code',
    'confirmation code',
    'activation code',
    'authentication code',
    'security code',
    'secret code',
    'login code',
    'access code',
    'sms code',
    'digit code',
    'card number',
    'card details',
    'expiry date',
    'security answer',
    'maiden name',
    'code we sent',
    'code sent',
    // A token is the device or the app that makes one-time codes. The bare word is not here: "Buy electricity
    // tokens" must pass. A bank adds `token` to its own secret words
    'token code',
    'token number',
    'token pin',
    'hard token',
    'hardware token',
    'soft token',
    'software token',
  ],
  pcm: ['secret number', 'secret code', 'card number', 'card details', 'token code', 'token number', 'token pin', 'hard token', 'hardware token', 'soft token'],
  yo: ['ọ̀rọ̀ aṣínà', 'ọ̀rọ̀ ìgbaniwọlé', 'nọ́mbà àṣírí', 'kóòdù àṣírí', 'nọ́mbà káàdì'],
  ha: [
    'kalmar sirri',
    'kalmar sirrinka',
    'kalmar sirrinki',
    'kalmar sirrinku',
    'kalmar wucewa',
    'lambar sirri',
    'lambar sirrinka',
    'lambar sirrinki',
    'lambar sirrinku',
    'lambar tabbatarwa',
    'lambar kati',
    'lambar katinka',
    'lambar katinki',
    'lambar katinku',
  ],
  ig: ['okwuntughe', 'paswọọdụ', 'nọmba nzuzo', 'koodu nzuzo', 'nọmba kaadị'],
  fr: [
    'code pin',
    'mot de passe',
    'code secret',
    'code confidentiel',
    'code de vérification',
    'code de confirmation',
    'code de sécurité',
    'code à usage unique',
    'numéro de carte',
    'cryptogramme',
    'code reçu',
    'code envoyé',
  ],
};

/** The words of one language that turn a mention of a secret into a request for it, and the ones that undo that. */
export interface RequestWords {
  /** Words that ask: `enter`, `reply with`, `call ... with` (`...` stands for up to three words). The secret follows. */
  readonly requests: readonly string[];
  /** Words that ask and come after the secret (`is required`, Yoruba `fi … ránṣẹ́`). */
  readonly after: readonly string[];
  /**
   * Words of `requests` that say what somebody needs (`need`, `require`, `request`), in the form the reader
   * takes as their subject. With the reader as the one who needs (a word of `secondPerson` before it, at the
   * start of its clause), such a word asks nothing: "you'll need your PIN to pay".
   */
  readonly own: readonly string[];
  /** The reader: `you`. */
  readonly secondPerson: readonly string[];
  /**
   * Words after which a clause starts wherever they stand (`that`, `what`, `because`): the reader named right
   * after one of them is the one who acts, not the one somebody calls. "The agent who calls you will request
   * your PIN" has none.
   */
  readonly subordinators: readonly string[];
  /**
   * Words that start a clause only where they stand first (`all`, `now`, `then`): "all you need is your BVN",
   * but not "the agent calling all you will request your PIN". The words of `conjunctions` count with them.
   */
  readonly openers: readonly string[];
  /** Words that say the opposite: `never`, `do not`. */
  readonly negations: readonly string[];
  /**
   * Negations that are the one who acts (`no`, `nobody`, `no one`). Between such a negation and the first
   * auxiliary of its verb may stand one word ("no agent will ask"), or a word of `prepositions`, at most one of
   * `determiners`, and one word ("no one from our team will ask"). That word is a noun: never a word of
   * `pronouns` or of `firstPerson` ("no we will ask" is "no" and then a sentence).
   */
  readonly subjectNegations: readonly string[];
  readonly prepositions: readonly string[];
  readonly determiners: readonly string[];
  readonly pronouns: readonly string[];
  /** Words of one verb group, which may stand between a negation and the request word: `ever`, `to`, `will`, `have`. */
  readonly auxiliaries: readonly string[];
  /**
   * Objects and verbs of their own (`you`, `us`, `call`, `ask`): they stand between a negation and the request
   * word only when what follows them, after any more of them and any `particles`, is a word of `to` or of
   * `conjunctions` ("never ask you to share", "never call and ask"). "No need to call us just enter" is no negation.
   */
  readonly linked: readonly string[];
  /** Words that may stand between a `linked` word and the `to` word after it (French `pas`, `jamais`). */
  readonly particles: readonly string[];
  /** `and`, `or`, `nor`: they stand between a negation and the request word only directly before a request or asking word. */
  readonly conjunctions: readonly string[];
  /** `just`, `simply`, `please`: they stand there only directly after a negation, an auxiliary or a `to` word. */
  readonly softeners: readonly string[];
  /** A word that belongs to the negation before it even over a comma: `never, ever`. */
  readonly emphasis: readonly string[];
  /** A negation right after one of these is no negation (`why not`). */
  readonly voidBefore: readonly string[];
  /** A negation with one of these to its left, and no comma between, is part of a threat (`if you don't …`). */
  readonly conditions: readonly string[];
  /** "… asks you to …": the asking word, who is asked, and the word before the request. */
  readonly ask: readonly string[];
  readonly objects: readonly string[];
  readonly to: readonly string[];
  /** Asking words that speak of whoever asks, like a condition: `anyone asking you to …`. */
  readonly askingForms: readonly string[];
  /** Words that announce what will happen (`will`, `may`): with one of them, somebody's request is no warning. */
  readonly announcing: readonly string[];
  /** Who a warning is about, by name: `scammers`. Their request is always a warning. */
  readonly hostile: readonly string[];
  /** Who a warning may be about: `anyone`, `a call`. Their request is a warning only when the text says so. */
  readonly neutral: readonly string[];
  /** What a warning tells the reader to do: `report`, `ignore`, `hang up`. */
  readonly warnings: readonly string[];
  /** What tells the reader to take care and nothing more: `careful`, `beware`. A warning only about what it names ("beware of calls") or as the last word of a sentence. */
  readonly cautions: readonly string[];
  /** The verbs of reaching somebody, as the hostile one's own verb before it asks: `call`, `texting`, `send`. */
  readonly reaching: readonly string[];
  /**
   * The verbs of pretending, with what must follow them: `pretending to`, `posing as`, `impersonating`.
   * Somebody who does it is a hostile one. "Claiming your reward" is no pretending.
   */
  readonly posing: readonly string[];
  /** `they`, `he`, `she`, `it`: directly after a condition, whoever it may be who asks. */
  readonly thirdPerson: readonly string[];
  /** `this`, `these`: with one of them before it, the one who asks is the sender's own ("this message"). */
  readonly demonstratives: readonly string[];
  /** `who`, `that`, `which`: before the asking word they speak of whoever asks, like a condition. */
  readonly relatives: readonly string[];
  /** What a warning calls the request: `scam`, `fraud`, `a scammer`. It counts only as "is a scam", after a word of `being`. */
  readonly verdicts: readonly string[];
  readonly being: readonly string[];
  readonly articles: readonly string[];
  /** After a negation these make a warning: `do not respond`, `never share`. */
  readonly refusals: readonly string[];
  /** Words that make it the sender's own request after all: `we`, `our`. */
  readonly firstPerson: readonly string[];
}

const EN_REQUESTS = [
  'enter',
  'share',
  'send',
  'type',
  'confirm',
  'give',
  'provide',
  'submit',
  'tell',
  'input',
  'insert',
  'key in',
  'punch in',
  'fill in',
  'read out',
  'forward',
  'disclose',
  'reveal',
  'supply',
  'verify',
  'quote',
  'drop',
  'reply',
  'respond',
  'reply with',
  'respond with',
  'write',
  'paste',
  'repeat',
  'dictate',
  'whisper',
  'validate',
  'revalidate',
  'reconfirm',
  'reverify',
  'surrender',
  'hand over',
  'call ... with',
  // A channel is a request word only as a verb with its object: "text us your PIN". "Check your email for your
  // code" and "we'll text you a code" ask nothing
  'text us',
  'text your',
  'text it',
  'text me',
  'sms us',
  'sms your',
  'email us',
  'email your',
  'whatsapp us',
  'whatsapp your',
  'message us',
  'message your',
  'inbox us',
  'inbox your',
  'dm us',
  'dm your',
  // Somebody will ask for it, or needs it
  'ask for',
  'ask you for',
  'asks for',
  'asks you for',
  'asked for',
  'asked you for',
  'requests',
  'will request',
  'may request',
  'might request',
  'can request',
  'could request',
  'would request',
  'shall request',
  'must request',
  'to request',
  'need',
  'needs',
  'require',
  'requires',
  'by entering',
  'by sharing',
  'by sending',
  'by typing',
  'by confirming',
  'by giving',
  'by providing',
  'by submitting',
  'by verifying',
];
const EN_AFTER = ['is required', 'are required', 'is needed', 'are needed'];
// (Not `needs`, `requires`, `requests`: the reader is never their subject)
const EN_OWN = ['need', 'require', 'request'];
const EN_SUBORDINATORS = ['that', 'what', 'whatever', 'everything', 'because', 'since', 'while', 'so'];
const EN_OPENERS = ['all', 'now', 'then', 'here', 'also', 'today', 'but', 'first', 'next', 'finally', 'soon', 'later', 'tomorrow'];
const EN_NEGATIONS = [
  'never',
  'not',
  'no',
  'nobody',
  'no one',
  'dont',
  'don t',
  'wont',
  'won t',
  'cant',
  'can t',
  'cannot',
  'shouldnt',
  'shouldn t',
  'mustnt',
  'mustn t',
  'doesnt',
  'doesn t',
  'didnt',
  'didn t',
  'wouldnt',
  'wouldn t',
  'couldnt',
  'couldn t',
];
const EN_AUXILIARIES = [
  'ever', 'to', 'be', 'been', 'have', 'has', 'had', 'need', 'want', 'try', 'attempt', 'agree', 'should', 'would', 'will', 'shall', 'can', 'could', 'may', 'might', 'must', 're', 'll', 'going', 'is', 'are',
  'do', 'does', 'now', 'often', 'also', 'still', 'always',
];
const EN_LINKED = ['you', 'us', 'anyone', 'anybody', 'them', 'call', 'text', 'sms', 'email', 'message', 'contact', 'phone', 'ring', 'write', 'ask', 'asks', 'asked', 'asking', 'told'];
const EN_CONJUNCTIONS = ['and', 'or', 'nor'];
const EN_SOFTENERS = ['please', 'just', 'simply', 'even', 'kindly'];
const EN_CONDITIONS = ['if', 'unless', 'until', 'till', 'when', 'whenever', 'once', 'otherwise'];
const EN_ASK = [
  'ask', 'asks', 'asked', 'asking', 'tell', 'tells', 'told', 'telling', 'want', 'wants', 'wanted', 'request', 'requests', 'requested', 'requesting', 'urge', 'urges', 'urging', 'need', 'needs', 'require',
  'requires',
];
const EN_OBJECTS = ['you', 'me', 'him', 'her', 'them', 'anyone', 'people', 'customers', 'users'];
const EN_HOSTILE = ['scammer', 'scammers', 'fraudster', 'fraudsters', 'impostor', 'impostors', 'imposter', 'imposters', 'criminal', 'criminals', 'thief', 'thieves', 'stranger', 'strangers', 'hacker', 'hackers'];
const EN_NEUTRAL = ['anyone', 'someone', 'anybody', 'somebody', 'whoever', 'caller', 'callers', 'call', 'calls', 'message', 'messages', 'email', 'emails', 'sms', 'text', 'texts', 'people'];
const EN_WARNINGS = ['report', 'ignore', 'refuse', 'decline', 'reject', 'hang up', 'say no', 'end', 'block', 'delete'];
const EN_REACHING = [
  'call', 'calls', 'calling', 'text', 'texts', 'texting', 'message', 'messages', 'messaging', 'email', 'emails', 'emailing', 'sms', 'phone', 'phones', 'phoning', 'ring', 'rings', 'ringing', 'contact', 'contacts',
  'contacting', 'write', 'writes', 'writing', 'send', 'sends', 'sending',
];
const EN_POSING = ['pretend to', 'pretends to', 'pretending to', 'pose as', 'poses as', 'posing as', 'claim to', 'claims to', 'claiming to', 'impersonate', 'impersonates', 'impersonating'];
const EN_VERDICTS = [
  'scam', 'scams', 'fraud', 'fraudulent', 'fake', 'phishing', 'suspicious', 'scammer', 'scammers', 'fraudster', 'fraudsters', 'impostor', 'impostors', 'imposter', 'imposters', 'criminal', 'criminals', 'thief', 'thieves',
];
const EN_REFUSALS = ['do', 'share', 'send', 'give', 'tell', 'respond', 'reply', 'answer', 'comply', 'cooperate', 'click', 'open', 'trust', 'believe', 'listen', 'disclose', 'reveal', 'provide', 'enter', 'confirm'];
const EN_FIRST_PERSON = ['we', 'our', 'ours', 'us', 'i', 'my'];

const ENGLISH: RequestWords = {
  requests: EN_REQUESTS,
  after: EN_AFTER,
  own: EN_OWN,
  secondPerson: ['you', 'u'],
  subordinators: EN_SUBORDINATORS,
  openers: EN_OPENERS,
  negations: EN_NEGATIONS,
  subjectNegations: ['no', 'nobody', 'no one'],
  prepositions: ['from', 'at', 'in', 'of', 'to', 'on', 'about', 'with', 'by'],
  determiners: ['the', 'our', 'your', 'this', 'that', 'any'],
  pronouns: ['i', 'we', 'you', 'u', 'he', 'she', 'it', 'they', 'this', 'that', 'these', 'those', 'there', 'here', 'now', 'then', 'so', 'yes', 'ok', 'okay'],
  auxiliaries: EN_AUXILIARIES,
  linked: EN_LINKED,
  particles: [],
  conjunctions: EN_CONJUNCTIONS,
  softeners: EN_SOFTENERS,
  emphasis: ['ever'],
  voidBefore: ['why'],
  conditions: EN_CONDITIONS,
  ask: EN_ASK,
  objects: EN_OBJECTS,
  to: ['to'],
  askingForms: ['asking', 'requesting', 'telling', 'urging'],
  announcing: ['will', 'may', 'might', 'shall', 'would', 'll', 'going'],
  hostile: EN_HOSTILE,
  neutral: EN_NEUTRAL,
  warnings: EN_WARNINGS,
  cautions: ['careful', 'beware'],
  reaching: EN_REACHING,
  posing: EN_POSING,
  thirdPerson: ['they', 'he', 'she', 'it'],
  demonstratives: ['this', 'these'],
  relatives: ['who', 'that', 'which', 'whoever'],
  verdicts: EN_VERDICTS,
  being: ['is', 'are', 's', 're', 'be'],
  articles: ['a', 'an', 'the'],
  refusals: EN_REFUSALS,
  firstPerson: EN_FIRST_PERSON,
};

/** A starter list: the words that ask, the negations and what stands inside one verb group. Nothing more is known of the language. */
const starter = (words: Pick<RequestWords, 'requests' | 'after' | 'negations' | 'auxiliaries' | 'conditions'>): RequestWords => ({
  own: [],
  secondPerson: [],
  subordinators: [],
  openers: [],
  subjectNegations: [],
  prepositions: [],
  determiners: [],
  pronouns: [],
  linked: [],
  particles: [],
  conjunctions: [],
  softeners: [],
  emphasis: [],
  voidBefore: [],
  ask: [],
  objects: [],
  to: [],
  askingForms: [],
  announcing: [],
  hostile: [],
  neutral: [],
  warnings: [],
  cautions: [],
  reaching: [],
  posing: [],
  thirdPerson: [],
  demonstratives: [],
  relatives: [],
  verdicts: [],
  being: [],
  articles: [],
  refusals: [],
  firstPerson: [],
  ...words,
});

/**
 * The built-in request words, by language (`text.secret_requests.languages`). The Yoruba, Hausa and Igbo lists are
 * starter lists.
 */
export const REQUEST_WORDS: Readonly<Record<string, RequestWords>> = {
  en: ENGLISH,
  pcm: {
    ...ENGLISH,
    requests: [...EN_REQUESTS, 'put'],
    secondPerson: ['you', 'u', 'una'],
    subordinators: [...EN_SUBORDINATORS, 'wetin', 'say'],
    auxiliaries: [...EN_AUXILIARIES, 'dey', 'go', 'fit', 'make'],
    linked: [...EN_LINKED, 'una'],
    softeners: [...EN_SOFTENERS, 'abeg'],
    conditions: [...EN_CONDITIONS, 'wen'],
    objects: [...EN_OBJECTS, 'una'],
    to: ['to', 'make'],
    hostile: [...EN_HOSTILE, 'wayo', 'yahoo'],
    neutral: [...EN_NEUTRAL, 'person'],
  },
  fr: {
    requests: [
      'entrez',
      'entrer',
      'saisissez',
      'saisir',
      'saisis',
      'tapez',
      'taper',
      'tape',
      'partagez',
      'partager',
      'envoyez',
      'envoyer',
      'envoie',
      'confirmez',
      'confirmer',
      'confirme',
      'donnez',
      'donner',
      'donne',
      'communiquez',
      'communiquer',
      'communique',
      'fournissez',
      'fournir',
      'indiquez',
      'indiquer',
      'indique',
      'renseignez',
      'renseigner',
      'composez',
      'composer',
      'transmettez',
      'transmettre',
      'validez',
      'valider',
      'vérifiez',
      'vérifier',
      'répondez avec',
      'répondre avec',
      'appelez ... avec',
      // Somebody will ask for it, or needs it
      'demandera',
      'demanderont',
      'demandons',
      'demanderons',
      'avons besoin de',
      'a besoin de',
      'ont besoin de',
      'en saisissant',
      'en entrant',
      'en tapant',
      'en communiquant',
      'en envoyant',
    ],
    after: ['est requis', 'est nécessaire', 'sont requis'],
    own: [],
    secondPerson: [],
    subordinators: [],
    openers: [],
    negations: ['ne', 'n', 'sans', 'évitez de', 'éviter de', 'interdit de'],
    subjectNegations: [],
    prepositions: [],
    determiners: [],
    pronouns: [],
    auxiliaries: ['le', 'la', 'les', 'lui', 'leur', 'nous', 'vous', 'en', 'y', 'me', 'te', 'se', 'pas', 'jamais', 'plus', 'rien', 'de', 'd', 'à'],
    linked: ['demande', 'demandent', 'demander', 'demandera', 'demanderons', 'demanderont', 'demandons'],
    particles: ['pas', 'jamais', 'plus', 'rien'],
    conjunctions: ['et', 'ou', 'ni'],
    softeners: [],
    emphasis: [],
    voidBefore: [],
    conditions: ['si', 's', 'quand', 'lorsque', 'lorsqu', 'sauf', 'sinon'],
    ask: ['demande', 'demandent', 'demandait', 'demander', 'demandera', 'demanderont', 'demandant'],
    objects: ['vous', 'te', 'lui', 'leur'],
    to: ['de', 'd'],
    askingForms: ['demandant'],
    announcing: ['demandera', 'demanderont', 'va', 'vont'],
    hostile: ['escroc', 'escrocs', 'fraudeur', 'fraudeurs', 'inconnu', 'inconnus', 'arnaqueur', 'arnaqueurs', 'pirate', 'pirates'],
    neutral: ['quelqu', 'personne', 'appel', 'message', 'sms', 'courriel', 'email'],
    warnings: ['signalez', 'signaler', 'ignorez', 'ignorer', 'refusez', 'refuser', 'raccrochez', 'raccrocher', 'bloquez', 'supprimez'],
    cautions: ['méfiez', 'attention'],
    reaching: [],
    posing: [],
    thirdPerson: [],
    demonstratives: [],
    relatives: [],
    verdicts: ['arnaque', 'fraude', 'escroquerie', 'escroc', 'escrocs', 'fraudeur', 'fraudeurs', 'arnaqueur', 'arnaqueurs'],
    being: ['est', 'sont'],
    articles: ['un', 'une', 'le', 'la', 'l', 'des'],
    refusals: ['répondez', 'répondre', 'partagez', 'partager', 'donnez', 'donner', 'communiquez', 'communiquer', 'envoyez', 'envoyer', 'cliquez', 'cliquer', 'ouvrez', 'ouvrir', 'faites', 'faire', 'croyez', 'croire'],
    firstPerson: ['nous', 'notre', 'nos', 'je', 'mon', 'ma', 'mes'],
  },
  yo: starter({
    requests: ['=tẹ', '=tẹ̀', '=pín', '=sọ', '=kọ', 'jẹ́rìísí', 'fún wa ní'],
    after: ['ránṣẹ́'],
    negations: ['=má', '=máṣe'],
    auxiliaries: ['=ṣe', 'fi', 'kí', 'o', 'ẹ'],
    conditions: ['=tí', '=bí', 'àyàfi'],
  }),
  ha: starter({
    requests: ['shigar da', 'saka', 'rubuta', 'aika', 'aiko', 'bayar da', 'bada', 'raba', 'tabbatar da', 'faɗa', 'gaya mana', 'amsa da', 'kira ... da'],
    after: [],
    negations: ['kada', 'kar'],
    auxiliaries: ['ka', 'ki', 'ku', 'a', 'mu', 'su', 'taɓa'],
    conditions: ['idan', 'in', 'sai', 'har'],
  }),
  ig: starter({
    requests: ['tinye', 'pịa', 'zipụ', 'ziga', 'zigara', 'kekọrịta', 'nye', 'nyefee', 'gwa', 'dee'],
    after: [],
    negations: ['dịghị mgbe', 'anaghị', 'adịghị', 'agaghị'],
    auxiliaries: ['anyị', 'ga', 'arịọ', 'gị', 'ka', 'i', 'ị', 'unu'],
    conditions: ['ọ bụrụ', 'mgbe', 'belụsọ'],
  }),
};

export const REQUEST_LANGUAGES: readonly string[] = ['en', 'pcm', 'yo', 'ha', 'ig', 'fr'];

/** How many words may stand between a request word and the secret it asks for (0 to this many). */
export const REQUEST_REACH = 4;
/** How many words `...` in a request entry stands for, at most; also the reach of an `after` word. */
export const REQUEST_GAP = 3;
/** How far back from "asks you to" a warning's subject (`anyone`, `scammers`) is looked for. */
export const REPORT_REACH = 10;
/** How many words left of a request word a negation is looked for. */
export const NEGATION_REACH = 12;
/** How many words left of a negation, or of a warning's subject, a condition (`if`) is looked for. */
export const CONDITION_REACH = 30;
/** How many words before a warning's subject, and after the secret, a warning word is looked for. */
export const WARNING_REACH = 12;

// LIMITS (SPEC.md, "Checks before signing"): what one request may cost the signer

/** The most code points one text may hold. */
export const MAX_TEXT_CODE_POINTS = 5000;
/** The most code points all the texts of one document may hold together. */
export const MAX_DOCUMENT_TEXT_CODE_POINTS = 100_000;
/** The most texts (translations, fallbacks, custom action values) one document may hold. */
export const MAX_TEXTS = 2000;
/** The most actions one document may hold. */
export const MAX_ACTIONS = 200;
/**
 * The most code points a signer reads of the texts of one document as a phone shows them: each text once more
 * for every way its placeholders can be filled in with their fallback texts.
 */
export const MAX_SHOWN_TEXT_CODE_POINTS = 400_000;

/** A readable name for a language in a refusal, when the code is one of these. */
export const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  en: 'English',
  pcm: 'Nigerian Pidgin',
  yo: 'Yoruba',
  ha: 'Hausa',
  ig: 'Igbo',
  fr: 'French',
  ar: 'Arabic',
  sw: 'Swahili',
  pt: 'Portuguese',
  es: 'Spanish',
};
