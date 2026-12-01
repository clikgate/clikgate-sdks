// The fixed tables of the text and address rules (SPEC.md, "Text rules"). Every port uses these same tables, from
// `server/conformance/vectors/signing/data.json`, and never its own runtime's Unicode data, so one text gets one
// answer in every language. Ranges are inclusive pairs of code points.

export type Range = readonly [number, number];

/** Characters removed before anything is matched: invisible, zero-width and direction marks, variation selectors, tags. */
export const IGNORABLE: readonly Range[] = [
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff],
];

/** Accents, tone marks and vowel signs: kept in the text, removed when a word list entry is matched loosely. */
export const MARKS: readonly Range[] = [
  [0x0300, 0x036f],
  [0x0483, 0x0489],
  [0x0591, 0x05bd],
  [0x05bf, 0x05bf],
  [0x05c1, 0x05c2],
  [0x05c4, 0x05c5],
  [0x05c7, 0x05c7],
  [0x0610, 0x061a],
  [0x064b, 0x065f],
  [0x0670, 0x0670],
  [0x06d6, 0x06dc],
  [0x06df, 0x06e4],
  [0x06e7, 0x06e8],
  [0x06ea, 0x06ed],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x20d0, 0x20ff],
  [0xfe20, 0xfe2f],
];

/**
 * Where the runtime's locale-independent lowercase mapping is applied, one code point at a time. These blocks have
 * had the same case mappings since Unicode 6.0; everything outside them is left as it is.
 */
export const LOWERCASE: readonly Range[] = [
  [0x0041, 0x005a],
  [0x00c0, 0x00d6],
  [0x00d8, 0x00de],
  [0x0100, 0x024f],
  [0x0386, 0x03ab],
  [0x0400, 0x042f],
  [0x0460, 0x0527],
  [0x1e00, 0x1eff],
  [0x1f00, 0x1fff],
];

/** The zero of every run of ten decimal digits; a digit's value is its distance from its zero. */
export const DIGIT_ZEROS: readonly number[] = [
  0x30, 0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xde6, 0xe50, 0xed0, 0xf20, 0x1040, 0x1090,
  0x17e0, 0x1810, 0x1946, 0x19d0, 0x1a80, 0x1a90, 0x1b50, 0x1bb0, 0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0, 0xa9f0, 0xaa50, 0xabf0,
  0xff10, 0x104a0, 0x10d30, 0x10d40, 0x11066, 0x110f0, 0x11136, 0x111d0, 0x112f0, 0x11450, 0x114d0, 0x11650, 0x116c0, 0x116d0, 0x116da,
  0x11730, 0x118e0, 0x11950, 0x11bf0, 0x11c50, 0x11d50, 0x11da0, 0x11de0, 0x11f50, 0x16130, 0x16a60, 0x16ac0, 0x16b50, 0x16d70, 0x1ccf0,
  0x1d7ce, 0x1d7d8, 0x1d7e2, 0x1d7ec, 0x1d7f6, 0x1e140, 0x1e2f0, 0x1e4f0, 0x1e5f1, 0x1e950, 0x1fbf0,
];

/**
 * Letters read as the Latin letter they look like or stand for: Cyrillic and Greek look-alikes (capitals to
 * capitals, small letters to small letters), dotted and dotless I, and the hooked and open letters of Hausa,
 * Yoruba, Igbo and their neighbours. Applied before lowercasing. Used for matching only; the text itself is never
 * changed.
 */
export const LOOKALIKES: Readonly<Record<string, string>> = {
  // Latin
  'İ': 'I',
  'ı': 'i',
  'ɑ': 'a',
  'ɡ': 'g',
  'Ɓ': 'B',
  'ɓ': 'b',
  'Ɗ': 'D',
  'ɗ': 'd',
  'Ƙ': 'K',
  'ƙ': 'k',
  'Ƴ': 'Y',
  'ƴ': 'y',
  'Ɛ': 'E',
  'ɛ': 'e',
  'Ɔ': 'O',
  'ɔ': 'o',
  'Ŋ': 'N',
  'ŋ': 'n',
  'Ǝ': 'E',
  'ǝ': 'e',
  // Cyrillic capitals
  'А': 'A',
  'В': 'B',
  'Е': 'E',
  'К': 'K',
  'М': 'M',
  'Н': 'H',
  'О': 'O',
  'Р': 'P',
  'С': 'C',
  'Т': 'T',
  'У': 'Y',
  'Х': 'X',
  'Ѕ': 'S',
  'І': 'I',
  'Ј': 'J',
  // Cyrillic small letters
  'а': 'a',
  'е': 'e',
  'о': 'o',
  'р': 'p',
  'с': 'c',
  'у': 'y',
  'х': 'x',
  'ѕ': 's',
  'і': 'i',
  'ј': 'j',
  'һ': 'h',
  'ӏ': 'l',
  'ԁ': 'd',
  'ԛ': 'q',
  'ԝ': 'w',
  // Greek capitals
  'Α': 'A',
  'Β': 'B',
  'Ε': 'E',
  'Ζ': 'Z',
  'Η': 'H',
  'Ι': 'I',
  'Κ': 'K',
  'Μ': 'M',
  'Ν': 'N',
  'Ο': 'O',
  'Ρ': 'P',
  'Τ': 'T',
  'Υ': 'Y',
  'Χ': 'X',
  // Greek small letters
  'α': 'a',
  'ι': 'i',
  'κ': 'k',
  'ν': 'v',
  'ο': 'o',
  'ρ': 'p',
  'τ': 't',
  'υ': 'u',
  'ϲ': 'c',
  'ϳ': 'j',
};

/** Digits and signs read as the letters they stand in for, when a plain ASCII word list entry is matched. */
export const LEET: Readonly<Record<string, string>> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's' };

/** Characters from U+0080 up that end a word. Below U+0080 everything but the letters and digits does. */
export const SEPARATORS: readonly Range[] = [
  [0x0080, 0x00bf],
  [0x00d7, 0x00d7],
  [0x00f7, 0x00f7],
  [0x2000, 0x2bff],
  [0x2e00, 0x2e7f],
  [0x3000, 0x303f],
  [0xe000, 0xf8ff],
  [0xfe10, 0xfe1f],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff0f],
  [0xff1a, 0xff20],
  [0xff3b, 0xff40],
  [0xff5b, 0xff65],
  [0xfff0, 0xffff],
  [0x1f000, 0x1faff],
];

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

/** A long number right after one of these signs is an amount of money, not a phone or account number. */
export const CURRENCY_SIGNS = '₦$£€¥₵₹₱¢';

/** A long number right before or after one of these words (already lowercase) is an amount of money. */
export const CURRENCY_WORDS: readonly string[] = [
  'n',
  'ngn',
  'naira',
  'usd',
  'eur',
  'gbp',
  'ghs',
  'kes',
  'zar',
  'ugx',
  'tzs',
  'rwf',
  'xof',
  'xaf',
  'cfa',
  'fcfa',
  'egp',
  'mad',
  'dollars',
  'euros',
  'pounds',
  'cedis',
  'shillings',
  'rand',
  'francs',
];

/** The top-level domains that make `word.word` in a text a web address. */
export const TOP_LEVEL_DOMAINS: readonly string[] = [
  'com', 'net', 'org', 'io', 'co', 'app', 'dev', 'ly', 'link', 'info', 'biz', 'xyz', 'online', 'site', 'store', 'shop', 'tech', 'page',
  'live', 'top', 'club', 'click', 'africa', 'ng', 'gh', 'ke', 'za', 'ug', 'tz', 'rw', 'cm', 'ci', 'sn', 'bj', 'tg', 'ml', 'bf', 'ne',
  'eg', 'ma', 'et', 'zm', 'zw', 'uk', 'ca', 'de', 'fr', 'es', 'nl', 'pt', 'ru', 'cn', 'br', 'au', 'ae', 'cc', 'tv', 'ai', 'gg', 'sh',
  'gle',
];

/**
 * Top-level domains that are also everyday words: `word.me` counts as a web address only when a `/` follows
 * (`wa.me/…`), so a missing space after a full stop ("Thanks.It works") isn't taken for one.
 */
export const WORD_LIKE_DOMAINS: readonly string[] = ['me', 'to', 'in', 'it', 'us', 'is', 'so', 'am', 'at', 'be', 'by', 'do', 'my', 'no'];

/** The values a text may be filled with on the phone. */
export const PLACEHOLDERS: readonly string[] = ['first_name_of_referrer', 'campaign_name', 'partner_display_name', 'reward_amount', 'goal_progress'];

/** Query parameters every web address may carry. */
export const UTM_PARAMETERS: readonly string[] = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

/** The layout versions whose actions and texts this core knows how to find. */
export const SCHEMA_VERSIONS: readonly number[] = [1];

/**
 * Secret words: what nobody should be asked for in a message. `all` is used whatever languages are listed (these
 * names are used as they are in every language); the others are chosen by `text.secret_requests.languages`.
 *
 * How an entry is matched (the same for every list below):
 * - written in plain ASCII (`pin`, `mot de passe`): matches only a word that is plain ASCII once folded, with
 *   `0 1 3 4 5 7 @ $` also read as `o i e a s t a s`;
 * - written with any other character (`ọ̀rọ̀ aṣínà`): matches with accents and tone marks ignored on both sides;
 * - starting with `=` (`=pín`): matches only with exactly these accents and tone marks.
 */
export const SECRET_WORDS: Readonly<Record<string, readonly string[]>> = {
  all: ['pin', 'otp', 'cvv', 'cvc', 'cvv2', 'bvn', 'password', 'passcode'],
  en: [
    'one time password',
    'one time pin',
    'one time code',
    'verification code',
    'security code',
    'secret code',
    'card number',
    'card details',
    'code we sent',
    'code sent',
  ],
  pcm: ['secret number', 'secret code', 'card number', 'card details'],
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
  /** Words that ask and come after the secret (Yoruba `fi … ránṣẹ́`). */
  readonly after: readonly string[];
  /** Words that say the opposite: `never`, `do not`. */
  readonly negations: readonly string[];
  /** Words that may stand between a negation and the request word without changing what is said. */
  readonly bridges: readonly string[];
  /** A negation right after one of these is no negation (`why not`). */
  readonly voidBefore: readonly string[];
  /** "… asks you to …": the asking word, who is asked, and the word before the request. */
  readonly ask: readonly string[];
  readonly objects: readonly string[];
  readonly to: readonly string[];
  /** Who a warning is about: `anyone`, `scammers`. */
  readonly thirdParty: readonly string[];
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
  'key in',
  'punch in',
  'forward',
  'disclose',
  'reveal',
  'supply',
  'verify',
  'drop',
  'inbox',
  'dm',
  'reply with',
  'respond with',
  'call ... with',
  'by entering',
  'by sharing',
  'by sending',
  'by typing',
  'by confirming',
  'by giving',
  'by providing',
  'by submitting',
];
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
const EN_BRIDGES = [
  'ever',
  'you',
  'to',
  'be',
  'have',
  'has',
  'need',
  'want',
  'try',
  'attempt',
  'agree',
  'ask',
  'asks',
  'asked',
  'asking',
  'told',
  'should',
  'would',
  'will',
  'shall',
  'can',
  'could',
  'may',
  'might',
  'must',
  'please',
  'just',
  'simply',
  'even',
  'us',
  'anyone',
  'anybody',
  'them',
  'or',
  'nor',
  're',
];
const EN_ASK = ['ask', 'asks', 'asked', 'asking', 'tell', 'tells', 'told', 'telling', 'want', 'wants', 'wanted', 'request', 'requests', 'requested', 'requesting', 'urge', 'urges', 'urging'];
const EN_OBJECTS = ['you', 'me', 'him', 'her', 'them', 'anyone', 'people', 'customers', 'users'];
const EN_THIRD_PARTY = ['anyone', 'someone', 'anybody', 'somebody', 'whoever', 'scammer', 'scammers', 'fraudster', 'fraudsters', 'stranger', 'strangers', 'impostor', 'impostors', 'criminals', 'thieves'];
const EN_FIRST_PERSON = ['we', 'our', 'ours', 'us', 'i', 'my'];

/**
 * The built-in request words, by language (`text.secret_requests.languages`). The Yoruba, Hausa and Igbo lists are
 * starter lists.
 */
export const REQUEST_WORDS: Readonly<Record<string, RequestWords>> = {
  en: {
    requests: EN_REQUESTS,
    after: [],
    negations: EN_NEGATIONS,
    bridges: EN_BRIDGES,
    voidBefore: ['why'],
    ask: EN_ASK,
    objects: EN_OBJECTS,
    to: ['to'],
    thirdParty: EN_THIRD_PARTY,
    firstPerson: EN_FIRST_PERSON,
  },
  pcm: {
    requests: [...EN_REQUESTS, 'put'],
    after: [],
    negations: EN_NEGATIONS,
    bridges: [...EN_BRIDGES, 'dey', 'go', 'fit', 'make', 'una', 'abeg'],
    voidBefore: ['why'],
    ask: EN_ASK,
    objects: [...EN_OBJECTS, 'una'],
    to: ['to', 'make'],
    thirdParty: [...EN_THIRD_PARTY, 'anybody', 'person'],
    firstPerson: EN_FIRST_PERSON,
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
      'répondez avec',
      'répondre avec',
      'appelez ... avec',
      'en saisissant',
      'en entrant',
      'en tapant',
      'en communiquant',
      'en envoyant',
    ],
    after: [],
    negations: ['ne', 'n', 'sans', 'évitez de', 'éviter de', 'interdit de'],
    bridges: [
      'le',
      'la',
      'les',
      'lui',
      'leur',
      'nous',
      'vous',
      'en',
      'y',
      'me',
      'te',
      'se',
      'pas',
      'jamais',
      'plus',
      'rien',
      'de',
      'd',
      'à',
      'demande',
      'demandent',
      'demander',
      'demandera',
      'demanderons',
      'demanderont',
      'demandons',
    ],
    voidBefore: [],
    ask: ['demande', 'demandent', 'demandait', 'demander', 'demandera', 'demanderont'],
    objects: ['vous', 'te', 'lui', 'leur'],
    to: ['de', 'd'],
    thirdParty: ['quelqu', 'personne', 'escroc', 'escrocs', 'fraudeur', 'fraudeurs', 'inconnu', 'inconnus', 'arnaqueur', 'arnaqueurs'],
    firstPerson: ['nous', 'notre', 'nos', 'je', 'mon', 'ma', 'mes'],
  },
  yo: {
    requests: ['=tẹ', '=tẹ̀', '=pín', '=sọ', '=kọ', 'jẹ́rìísí', 'fún wa ní'],
    after: ['ránṣẹ́'],
    negations: ['=má', '=máṣe'],
    bridges: ['=ṣe', 'fi', 'kí', 'o', 'ẹ'],
    voidBefore: [],
    ask: [],
    objects: [],
    to: [],
    thirdParty: [],
    firstPerson: [],
  },
  ha: {
    requests: ['shigar da', 'saka', 'rubuta', 'aika', 'aiko', 'bayar da', 'bada', 'raba', 'tabbatar da', 'faɗa', 'gaya mana', 'amsa da', 'kira ... da'],
    after: [],
    negations: ['kada', 'kar'],
    bridges: ['ka', 'ki', 'ku', 'a', 'mu', 'su', 'taɓa'],
    voidBefore: [],
    ask: [],
    objects: [],
    to: [],
    thirdParty: [],
    firstPerson: [],
  },
  ig: {
    requests: ['tinye', 'pịa', 'zipụ', 'ziga', 'zigara', 'kekọrịta', 'nye', 'nyefee', 'gwa', 'dee'],
    after: [],
    negations: ['dịghị mgbe', 'anaghị', 'adịghị', 'agaghị'],
    bridges: ['anyị', 'ga', 'arịọ', 'gị', 'ka', 'i', 'ị', 'unu'],
    voidBefore: [],
    ask: [],
    objects: [],
    to: [],
    thirdParty: [],
    firstPerson: [],
  },
};

export const REQUEST_LANGUAGES: readonly string[] = ['en', 'pcm', 'yo', 'ha', 'ig', 'fr'];

/** How many words may stand between a request word and the secret it asks for. */
export const REQUEST_REACH = 4;
/** How many words `...` in a request entry stands for, at most; also the reach of an `after` word. */
export const REQUEST_GAP = 3;
/** How far back from "asks you to" a warning's subject (`anyone`, `scammers`) is looked for. */
export const REPORT_REACH = 6;

/** Characters that end a sentence part. A full stop ends one too, except between two digits (`3.5`). */
export const CLAUSE_ENDS = '!?;:\n\r\u2022\u2013\u2014\u3002\uff61\u061f\u061b\u06d4\u0964\u0965';
export const QUESTION_MARKS = '?\u061f';
export const COMMAS = ',\u060c\u3001';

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

export function inRanges(codePoint: number, ranges: readonly Range[]): boolean {
  for (const [low, high] of ranges) {
    if (codePoint >= low && codePoint <= high) return true;
  }
  return false;
}
