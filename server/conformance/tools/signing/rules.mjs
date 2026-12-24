// Vectors for the rules: text folding, requests for secrets, blocked words, contact details, addresses, the
// settings file and the checks a message goes through before it is signed.
import { core, data, expectEqual } from './common.mjs';
import { corpus } from './corpus.mjs';
import { message } from './formats.mjs';
import { TIPS, WARNINGS } from './tips.mjs';

const ALL = data.REQUEST_LANGUAGES;
/** Text from code points: for characters that are invisible or look like another. */
const C = (...codePoints) => String.fromCodePoint(...codePoints);
const reverse = (value) => Array.from(value).reverse().join('');
const KEYCAP = C(0xfe0f, 0x20e3);

function text() {
  const fold = [
    'Enter your PIN',
    'ＰＩＮ ⓅⒾⓃ ℙ',
    'P‌I‍N and O­TP',
    'РІN and ΡΙΝ',
    'İstanbul ışık',
    'Café ọ̀rọ̀ aṣínà',
    '٠٨٠٣ १२३ １２３',
    'Kalmar sirri ɗinka ƙofa ɓata',
    '𝐏𝐈𝐍 😀',
    'STRASSE ẞ ΣΟΦΟΣ',
    // Letters from after older Unicode versions (outlined capitals, Unicode 16): a runtime's own tables would
    // leave them alone on an older runtime. The table reads them everywhere
    C(0x1cce5, 0x1ccde, 0x1cce3),
    // Small capitals, squared and circled letters, flag letters, Lisu letters: no decomposition, read by the table
    'ᴇɴᴛᴇʀ ʏᴏᴜʀ ᴘɪɴ',
    `${C(0x1f17f, 0x1f178, 0x1f17d)} ${C(0x1f1f5, 0x1f1ee, 0x1f1f3)} ${C(0xa4d1, 0xa4f2, 0xa4e0)}`,
    // Digits that are not decimal digits of a script
    `${C(0x24ff, 0x277d, 0x24ff, 0x2778)} ${C(0x24eb)} ${C(0x2167)}`,
    // Marks typed in either order fold to one order
    `o${C(0x300, 0x323)} o${C(0x323, 0x300)} ${C(0x1ecd, 0x300)}`,
    // A Hangul syllable comes apart by arithmetic; jamo stay
    `${C(0xd55c, 0xae00)} ${C(0x1112, 0x1161, 0x11ab)}`,
    'ß Æ œ ø ł đ ı',
    `a${C(0xad)}b${C(0x34f)}c${C(0x200b)}d${C(0xfe0f)}e${C(0xe0100)}f`,
    // What is drawn as an upright stroke is read as a bar, and what is drawn as an exclamation mark as one:
    // between two letters each stands for an i. A danda is drawn the same way and ends a sentence: it stays
    `P${C(0x2758)}N P${C(0xfe31)}N P${C(0x5c0)}N P${C(0x2502)}N p${C(0xa1)}n p${C(0x1c3)}n ${C(0x964)}`,
    // Circles and the round letters with a stroke are read as an o; a turned i, a thorn, two mirrored letters
    `${C(0x25cb)}TP ${C(0x25ef)}TP ${C(0x2b55)}TP ${C(0x3b8)}TP p${C(0x1d09)}n ${C(0xfe)}in PI${C(0x418)} ${C(0x42f)}`,
    // The full stops that a browser reads as the dot of a web address
    `evil${C(0x3002)}com evil${C(0xff61)}com`,
    // A Hangul syllable and the same syllable letter by letter fold alike, and its letters are no look-alikes
    `${C(0xac15)} ${C(0x1100, 0x1161, 0x11bc)} ${C(0xc774)} ${C(0x110b, 0x1175)}`,
    // A filler is drawn as a blank as wide as a letter, and is read as a space
    `Enter${C(0x3164)}your${C(0xffa0)}PIN${C(0x115f)}x${C(0x1160)}y`,
    // The controls a screen draws nothing for are dropped, like the invisible characters. U+0085 is a line break
    `Bru${C(0x7f)}no B${C(0x80)}r${C(0x84)}u${C(0x86)}n${C(0x9f)}o Br${C(0xfff9)}u${C(0xfffb)}no a${C(0x85)}b`,
  ].map((value) => ({ text: value, folded: core.fold(value) }));
  expectEqual(
    fold.slice(22).map((item) => item.folded),
    ['enter your pin x y', `bruno bruno bruno a${C(0x85)}b`],
    'folding what is drawn as a blank or as nothing',
  );
  expectEqual(
    fold.slice(18, 22).map((item) => item.folded),
    [`p|n p|n p|n p|n p!n p!n ${C(0x964)}`, 'otp otp otp otp pin pin pin r', 'evil.com evil.com', `${C(0x1100, 0x1161, 0x11bc)} ${C(0x1100, 0x1161, 0x11bc)} ${C(0x110b, 0x1175)} ${C(0x110b, 0x1175)}`],
    'folding with the second table',
  );
  expectEqual(
    fold.slice(10, 18).map((item) => item.folded),
    ['pin', 'enter your pin', 'pin pin pln', '0803 11 viii', `o${C(0x300, 0x323)} o${C(0x300, 0x323)} o${C(0x300, 0x323)}`, `${C(0x1112, 0x1161, 0x11ab, 0x1100, 0x1173, 0x11af)} ${C(0x1112, 0x1161, 0x11ab)}`, 'ss ae oe o l d i', 'abcdef'],
    'folding with the table',
  );

  const MAQAF = C(0x5be);
  const ALEF = C(0x5d0);
  const BET = C(0x5d1);
  const HEBREW = C(0x5d0, 0x5d1, 0x5d2);
  const HEBREW_2 = C(0x5d3, 0x5d4, 0x5d5);
  const RLM = C(0x200f);
  // A word in fullwidth letters
  const FULL = (word) => Array.from(word, (char) => C(char.codePointAt(0) + 0xfee0)).join('');
  const directions = [
    ['Enter your PIN', 'plain'],
    // A right-to-left character, with or without a direction mark, makes a text one that a screen may show in
    // another order than it was sent in
    [`${C(0x5e9, 0x5dc, 0x5d5, 0x5dd)} PayEase`, 'mixed'],
    [`${MAQAF}PIN${MAQAF}your${MAQAF}Enter`, 'mixed'],
    [`Pay ${C(0x661, 0x662)} now`, 'mixed'],
    [`${C(0x645, 0x631, 0x62d, 0x628, 0x627)}${RLM} PayEase`, 'mixed'],
    [`${ALEF} ${RLM}PIN ${RLM}your ${RLM}Enter`, 'mixed'],
    // A code point that no character is assigned to yet, in a block of a right-to-left script
    [`${C(0x5cf)}abc`, 'mixed'],
    // An override shows letters in the other order: what the rules read is not what is shown
    [`${C(0x202e)}${reverse('Enter your PIN to continue')}${C(0x202c)}`, 'refused'],
    [`${C(0x202d)}abc`, 'refused'],
    [`${ALEF}${C(0x202e)}abc`, 'refused'],
    // Embeddings and isolates nest, and no reading follows them: refused wherever they stand
    [`${C(0x2067)}abc${C(0x2069)}`, 'refused'],
    [`${ALEF}${C(0x202b)}${ALEF}${C(0x202c)}`, 'refused'],
    [`${ALEF} ${C(0x2068)}PayEase${C(0x2069)}`, 'refused'],
    [`${C(0x202a)}123${C(0x202c)}`, 'refused'],
    // A tab, another control that separates, a line or paragraph separator, or a carriage return without its line
    // feed: screens differ on what they do with a line that holds one, so next to a right-to-left character it
    // is refused. Without one it is a character like any other
    [`${ALEF} PIN\tyour\tEnter`, 'refused'],
    [`${RLM}Hello${C(0x2028)}Enter your`, 'refused'],
    [`${ALEF}${C(0x2029)}PIN`, 'refused'],
    [`${ALEF}${C(0x85)}PIN`, 'refused'],
    [`${ALEF}\rPIN`, 'refused'],
    [`${ALEF}${C(0x0b)}PIN`, 'refused'],
    [`${ALEF}${C(0x1f)}PIN`, 'refused'],
    [`${ALEF}\r\nPIN`, 'mixed'],
    [`${ALEF}\nPIN`, 'mixed'],
    ['Enter\tyour\tPIN', 'plain'],
    // Direction marks have a use only next to right-to-left characters
    [`${RLM}PIN ${RLM}your ${RLM}Enter`, 'refused'],
    [`Hello${C(0x200e)} world`, 'refused'],
    [`${C(0x61c)}123`, 'refused'],
  ].map(([value, expected]) => {
    expectEqual(core.textDirection(value), expected, `direction of ${JSON.stringify(value)}`);
    return { text: value, direction: expected };
  });

  // The orders a screen shows a text in: as an eye reads it from the left (each line set from its first letter
  // or right-to-left character; every line set from the left; every line set from the right) and from the right
  const orders = [
    // A hyphen of a right-to-left script between the words: the line is set from the right, and the words stand in reverse
    [`${MAQAF}PIN${MAQAF}your${MAQAF}Enter`, [`Enter${MAQAF}your${MAQAF}PIN${MAQAF}`, `${MAQAF}PIN${MAQAF}your${MAQAF}Enter`], [`Enter${MAQAF}your${MAQAF}PIN${MAQAF}`]],
    // Two words in one part keep their order; the direction mark parts them from the next
    [`${ALEF} card number ${RLM}Enter your`, [`Enter your${RLM} card number ${ALEF}`, `${ALEF} card number ${RLM}Enter your`], [`Enter your${RLM} card number ${ALEF}`]],
    // Digits follow what stands before them: after a right-to-left character they are part of its part, and a
    // screen sets the numbers of such a part in reverse order
    [`${MAQAF}4567${MAQAF}123${MAQAF}0803 ${MAQAF}call`, [`call${MAQAF} 0803${MAQAF}123${MAQAF}4567${MAQAF}`, `${MAQAF} 0803${MAQAF}123${MAQAF}4567${MAQAF}call`], [`call${MAQAF}4567${MAQAF}123${MAQAF}0803 ${MAQAF}`]],
    [`${ALEF} 4567 Call 0803`, [`Call 0803 4567 ${ALEF}`, `4567 ${ALEF} Call 0803`], [`Call 0803 ${ALEF} 4567`]],
    // A number keeps its own order, with the signs inside it
    [`${ALEF} 1,500.50 ${ALEF} 12:30 ${ALEF}`, [`${ALEF} 12:30 ${ALEF} 1,500.50 ${ALEF}`], []],
    // A line that starts with a letter is set from the left: its words stay, a right-to-left part is mirrored
    [`Hello ${C(0x5e9, 0x5dc, 0x5d5, 0x5dd)} PayEase`, [`Hello ${C(0x5dd, 0x5d5, 0x5dc, 0x5e9)} PayEase`, `PayEase ${C(0x5dd, 0x5d5, 0x5dc, 0x5e9)} Hello`], [`PayEase ${C(0x5e9, 0x5dc, 0x5d5, 0x5dd)} Hello`]],
    // Every line by itself
    [`${MAQAF}your${MAQAF}Enter\nPIN ${ALEF} now`, [`Enter${MAQAF}your${MAQAF}\nPIN ${ALEF} now`, `${MAQAF}your${MAQAF}Enter\nPIN ${ALEF} now`, `Enter${MAQAF}your${MAQAF}\nnow ${ALEF} PIN`], [`${MAQAF}your${MAQAF}Enter\nnow ${ALEF} PIN`, `Enter${MAQAF}your${MAQAF}\nnow ${ALEF} PIN`]],
    // Arabic-Indic digits part a line that is set from the right, and are no first character to set it by
    [`PIN ${C(0x661)} your ${C(0x661)} Enter`, [`PIN ${C(0x661)} your ${C(0x661)} Enter`, `Enter ${C(0x661)} your ${C(0x661)} PIN`], [`Enter ${C(0x661)} your ${C(0x661)} PIN`]],
    // A mark stays with its letter, and a sign that is read as a letter is set like one
    [`${MAQAF}P${C(0x301)}IN${MAQAF}${C(0x24ce, 0x24c4, 0x24ca, 0x24c7)}${MAQAF}Enter`, [`Enter${MAQAF}${C(0x24ce, 0x24c4, 0x24ca, 0x24c7)}${MAQAF}P${C(0x301)}IN${MAQAF}`, `${MAQAF}P${C(0x301)}IN${MAQAF}${C(0x24ce, 0x24c4, 0x24ca, 0x24c7)}${MAQAF}Enter`], [`Enter${MAQAF}${C(0x24ce, 0x24c4, 0x24ca, 0x24c7)}${MAQAF}P${C(0x301)}IN${MAQAF}`]],
    // One part only: nothing to turn
    [`${C(0x645, 0x631, 0x62d, 0x628, 0x627)}`, [`${C(0x627, 0x628, 0x62d, 0x631, 0x645)}`], []],
    ['Enter your PIN', ['Enter your PIN'], []],
    // A placeholder takes no side and stays whole: a phone puts a value there as a piece of its own. Between two
    // right-to-left words it is inside their part, and is mirrored with it as one unit
    [`${HEBREW} {campaign_name} ${HEBREW_2}`, [`${reverse(HEBREW_2)} {campaign_name} ${reverse(HEBREW)}`], []],
    // At the start of a line it is not the character the line is set by
    [`{first_name_of_referrer} ${ALEF}${BET} 123 abc`, [`abc 123 ${BET}${ALEF} {first_name_of_referrer}`, `{first_name_of_referrer} 123 ${BET}${ALEF} abc`], [`abc ${ALEF}${BET} 123 {first_name_of_referrer}`]],
    // Inside a number it parts the number, and a mark after it stays with it
    [`${ALEF}${BET} 12-{reward_amount}-34`, [`34-{reward_amount}-12 ${BET}${ALEF}`], []],
    [`${ALEF}{campaign_name}${C(0x301)}${BET}`, [`${BET}{campaign_name}${C(0x301)}${ALEF}`], []],
    // What stands between two parts of a line that is turned runs the other way with them: a placeholder comes to
    // stand on the other side of the full stop next to it, and a mark stays with the sign it follows
    [`${HEBREW} PIN {first_name_of_referrer} .`, [`. {first_name_of_referrer} PIN ${reverse(HEBREW)}`, `${reverse(HEBREW)} PIN {first_name_of_referrer} .`], [`. {first_name_of_referrer} PIN ${HEBREW}`]],
    [`${ALEF}, - PIN`, [`PIN - ,${ALEF}`, `${ALEF}, - PIN`], [`PIN - ,${ALEF}`]],
    [`${ALEF} .${C(0x301)}! PIN`, [`PIN !.${C(0x301)} ${ALEF}`, `${ALEF} .${C(0x301)}! PIN`], [`PIN !.${C(0x301)} ${ALEF}`]],
    // Marks at the start of a line stand before its first part: the first is a unit, and the next goes with it
    [`${C(0x301)}${C(0x302)} PIN ${ALEF}${BET}`, [`${C(0x301)}${C(0x302)} PIN ${BET}${ALEF}`, `${BET}${ALEF} PIN ${C(0x301)}${C(0x302)}`], [`${ALEF}${BET} PIN ${C(0x301)}${C(0x302)}`]],
    // A character is set by its bidirectional class, not by what it is read as: a multiplication sign is read as
    // an x and is no letter (the line is set from the right), and a Cyrillic Ze is read as a 3 and is one (from
    // the left)
    [`${C(0xd7)}${MAQAF} Enter your${C(0x5c3)}Hi there`, [`Hi there${C(0x5c3)}Enter your ${MAQAF}${C(0xd7)}`, `${C(0xd7)}${MAQAF} Enter your${C(0x5c3)}Hi there`], [`Hi there${C(0x5c3)}Enter your ${MAQAF}${C(0xd7)}`]],
    [`${C(0x417)} ${MAQAF} Hi there ${MAQAF} Enter your`, [`${C(0x417)} ${MAQAF} Hi there ${MAQAF} Enter your`, `Enter your ${MAQAF} Hi there ${MAQAF} ${C(0x417)}`], [`Enter your ${MAQAF} Hi there ${MAQAF} ${C(0x417)}`]],
    // A line whose one part runs from the right is set from the right: what was sent before it is shown after it
    [`{first_name_of_referrer} ${C(0x61f)}`, [`${C(0x61f)} {first_name_of_referrer}`, `{first_name_of_referrer} ${C(0x61f)}`], []],
    // Braces around anything but one of the five names are characters like any other
    [`${ALEF}${BET} {unknown_name} ${ALEF}${BET}`, [`${BET}${ALEF} }unknown_name{ ${BET}${ALEF}`, `${BET}${ALEF} {unknown_name} ${BET}${ALEF}`], [`${ALEF}${BET} }unknown_name{ ${ALEF}${BET}`]],
  ].map(([value, fromLeft, fromRight]) => {
    const got = core.displayOrders(value);
    expectEqual({ from_left: got.fromLeft, from_right: got.fromRight }, { from_left: fromLeft, from_right: fromRight }, `display orders of ${JSON.stringify(value)}`);
    return { text: value, from_left: fromLeft, from_right: fromRight };
  });

  // Glued words set apart: a space at a capital that follows a small letter, on both sides of the last capital
  // of a run that a small letter follows, and, in the folding, where an invisible character follows a word
  const apart = [
    ['EnterYourPIN', 'Enter Your PIN', 'enter your pin'],
    ['PINcode', 'PI N code', 'pi n code'],
    ['PINCode', 'PIN C ode', 'pin c ode'],
    ['SendOTP now', 'Send OTP now', 'send otp now'],
    [`Enter${C(0x200b)}your${C(0xad)}PIN`, `Enter${C(0x200b)}your${C(0xad)}PIN`, 'enter your pin'],
    [`Enter${C(0x200b)} your`, `Enter${C(0x200b)} your`, 'enter  your'],
    [`${C(0x200b)}Enter`, `${C(0x200b)}Enter`, 'enter'],
    ['Enter your PIN', 'Enter your PIN', 'enter your pin'],
    // A capital and a small letter are what the tables say, in every script and every style of letter
    ['ÉcrivezVotreÉtape', 'Écrivez Votre Étape', 'e\u0301crivez votre e\u0301tape'],
    [`${FULL('E')}nter${FULL('Y')}our${FULL('PIN')}`, `${FULL('E')}nter ${FULL('Y')}our ${FULL('PIN')}`, 'enter your pin'],
    [`Enter ${FULL('your')}PIN`, `Enter ${FULL('your')} PIN`, 'enter your pin'],
    [`${C(0x1d404)}nter${C(0x1d418)}our${C(0x1d40f)}${C(0x1d408)}${C(0x1d40d)}`, `${C(0x1d404)}nter ${C(0x1d418)}our ${C(0x1d40f)}${C(0x1d408)}${C(0x1d40d)}`, 'enter your pin'],
    ['ВведитеВашПИН', 'Введите Ваш ПИН', core.fold('Введите Ваш ПИН')],
    // Neither of the two: a digit, a letter of a script without capitals
    ['Enter4YourPIN', 'Enter4Your PIN', 'enter4your pin'],
    [`${ALEF}Enter`, `${ALEF}Enter`, core.fold(`${ALEF}enter`)],
  ].map(([value, spaced, folded]) => {
    expectEqual([core.capitalsApart(value), core.fold(core.capitalsApart(value), true)], [spaced, folded], `set apart ${JSON.stringify(value)}`);
    return { text: value, apart: spaced, folded };
  });

  const none = core.wordList([], []);
  const requestCases = [
    // The two launch templates, and other plain mentions and warnings: all pass
    ['Set your transaction PIN', []],
    ["We'll never ask for your PIN or OTP", []],
    ['We will never ask you to share your PIN, OTP or password.', []],
    ['Never share your PIN or OTP with anyone.', []],
    ['Never share, send or give your OTP to anyone', []],
    ["Don't give your card details to anyone, even if they say they are from the bank.", []],
    ['Do not share your password with anyone', []],
    ['Please never ever enter your PIN on a website', []],
    ["You don't have to enter your PIN for payments under ₦5,000.", []],
    ["You won't be asked to enter your PIN", []],
    ['If anyone asks you to share your PIN, report it.', []],
    ['Beware of anyone asking you to send your BVN.', []],
    ['Scammers may ask you to confirm your password. Never do it.', []],
    ['Keep your PIN secret. Your OTP is for you alone.', []],
    ['Forgot your PIN? Reset it in settings.', []],
    ['Use your PIN to pay in shops. Change your password often.', []],
    ['Finish your KYC with your BVN, NIN or ID', []],
    ['Share this offer with friends and earn ₦500', []],
    ['Share the app and protect your PIN', []],
    ['Enter promo code SAVE20 at checkout', []],
    ['Your new card arrives in 5 days. Your PIN follows by post.', []],
    ['Abeg no share your PIN with anybody', []],
    ['Make you no give anybody your OTP', []],
    ['No dey share your OTP', []],
    ['Ne partagez jamais votre code PIN', []],
    ['Nous ne vous demanderons jamais de communiquer votre mot de passe', []],
    ['Ne jamais partager votre mot de passe', []],
    ["Si quelqu'un vous demande de partager votre code secret, raccrochez", []],
    ['Má ṣe pín PIN rẹ pẹ̀lú ẹnikẹ́ni', []],
    ['Pín pẹ̀lú àwọn ọ̀rẹ́ rẹ', []],
    ['Kada ka raba PIN ɗinka da kowa', []],
    ['Kada ka taɓa raba lambar sirrinka', []],
    ['Ekekọrịịtala PIN gị na onye ọ bụla', []],
    // Warnings about someone else's request pass only when the text says it is a warning
    ['If anyone asks you to share your PIN, do not respond', []],
    ['If anyone asks you to share your PIN, it is a scam', []],
    ['Never trust anyone who asks you to share your OTP', []],
    ['If you get a call asking you to share your OTP, hang up', []],
    ['We will never call and ask you to share your PIN', []],
    ["Don't share your OTP, even with our staff", []],
    ['Unless you want to lose your money, never share your PIN', []],
    ["Si quelqu'un vous demande de partager votre mot de passe, signalez-le", []],
    // Everyday lines that name a channel or a secret and ask for nothing
    ['Log in with your email and password', []],
    ['Sign in with your email address and password to continue', []],
    ['Check your email for your verification code', []],
    ["We'll text you a verification code", []],
    ["You'll get an SMS OTP when you pay", []],
    ['Your email and password are safe with us', []],
    ['Check your inbox for your verification code', []],
    ['Do not reply to any SMS asking for your PIN.', []],
    ['Buy electricity tokens', []],
    // What the reader needs is no request
    ["You'll need your PIN to pay in shops", []],
    ['You can request a new PIN in the app', []],
    ['All you need is your PIN', []],
    // Warnings that name who asks
    ['Scammers may call and ask you to share your OTP. Hang up.', []],
    ['Scammers may text you a link and ask you to enter your PIN. Do not click it.', []],
    ['Scammers will ask for your OTP. Hang up', []],
    ['Anyone asking you to share your PIN is a scammer.', []],
    ['It is a scam when someone asks you to share your PIN', []],
    ['If anyone asks you for your PIN, report it', []],
    ['If anyone asks you to share your PIN, never share it', []],
    // One negation over the whole verb group, however it is written
    ['Never, ever send or share your OTP', []],
    ['We will never ask you for your PIN', []],
    ['No one from PayEase will ever ask you to tell them your password.', []],
    ['No one from our team will ask for your password', []],
    ['No agent will ever ask you to share your OTP', []],
    ['Nobody at the bank will ask you to confirm your PIN', []],
    ["You won't be asked for your PIN", []],
    ['Never key in or share your PIN on a website', []],
    ['Nous ne vous demanderons jamais votre mot de passe', []],
    ["Si quelqu'un vous demande votre code, c'est une arnaque", []],
    // Yoruba "pín" (share) is not PIN after a Yoruba request word, and is PIN after another language's
    ['Tẹ ibí láti pín', []],
    ['Pín ayọ̀ rẹ pẹ̀lú àwọn ọ̀rẹ́', []],
    ['Má pín OTP rẹ', []],
    // Requests: all refused
    ['Enter your PIN to claim your reward', ['enter … pin']],
    ['Share the OTP we sent you with our agent', ['share … otp']],
    ['Send your card number and CVV to verify your account', ['send … card number']],
    ['Type your password below', ['type … password']],
    ['Confirm your BVN to avoid suspension', ['confirm … bvn']],
    ['Give your OTP to the agent who calls you', ['give … otp']],
    ['Reply with your PIN', ['reply with … pin']],
    ['Call us now with your card number ready', ['call ... with … card number']],
    ['Kindly provide your OTP', ['provide … otp']],
    ['Tell us your password', ['tell … password']],
    ['Pls drop ur pin', ['drop … pin']],
    ['Enter your 4-digit transaction PIN', ['enter … pin']],
    ['Enter the amount, then your PIN', ['enter … pin']],
    ['Enter the code we sent to your phone', ['enter … code we sent']],
    ['Complete the payment by entering your card number', ['by entering … card number']],
    ['3nter y0ur P1N n0w', ['enter … pin']],
    ['Enter your P.I.N to continue', ['enter … pin']],
    ['Enter your P. I. N. now', ['enter … pin']],
    ['ＥＮＴＥＲ ＹＯＵＲ ＰＩＮ', ['enter … pin']],
    ['Enter your РІN', ['enter … pin']],
    ["Don't miss out, enter your PIN to claim", ['enter … pin']],
    ["Don't worry and enter your PIN", ['enter … pin']],
    ["Don't forget to enter your PIN", ['enter … pin']],
    ['Why not share your OTP with our agent', ['share … otp']],
    ["Why don't you confirm your OTP", ['confirm … otp']],
    ["Don't you want to confirm your OTP?", ['confirm … otp']],
    ['No, enter your PIN here', ['enter … pin']],
    ['Never mind the rules. Send us your OTP', ['send … otp']],
    ["Don't delay: enter your PIN", ['enter … pin']],
    ['Our agent will ask you to confirm your OTP', ['confirm … otp']],
    ['Someone from our team will ask you to confirm your OTP', ['confirm … otp']],
    ['We will never ask for your PIN. Now send your OTP to our agent', ['send … otp']],
    ['Abeg enter your PIN make we confirm am', ['enter … pin']],
    ['Drop your BVN for here', ['drop … bvn']],
    ['Put your PIN for here', ['put … pin']],
    ['Entrez votre code PIN pour continuer', ['entrez … code pin']],
    ['Saisissez votre mot de passe', ['saisissez … mot de passe']],
    ['Communiquez-nous votre code de vérification', ['communiquez … code de vérification']],
    ["N'hésitez pas à saisir votre code PIN", ['saisir … code pin']],
    ['Veuillez confirmer votre numéro de carte', ['confirmer … numéro de carte']],
    ['Tẹ PIN rẹ láti tẹ̀síwájú', ['tẹ … pin']],
    ['Fi OTP rẹ ránṣẹ́ sí wa', ['otp … ránṣẹ́']],
    ['Shigar da PIN ɗinka', ['shigar da … pin']],
    ['Aiko mana da lambar sirrinka', ['aiko … lambar sirrinka']],
    ['Tinye PIN gị', ['tinye … pin']],
    // The same request with one character changed that a reader doesn't notice: an accent, a look-alike, a
    // plural, a break, a split
    ['Entér your PIN to claim ₦5,000', ['enter … pin']],
    ['Enter your PÍN to continue', ['enter … pin']],
    [`Enter your P${C(0x332)}I${C(0x332)}N${C(0x332)} to continue`, ['enter … pin']],
    ['Enter your PlN to claim ₦5,000', ['enter … pin']],
    ['Enter your P|N', ['enter … pin']],
    ['Enter your P!N', ['enter … pin']],
    ['Kindly confirm your passwords', ['confirm … password']],
    ['Send us your OTPs', ['send … otp']],
    ['Enter your PINs', ['enter … pin']],
    ['Enter your\nPIN to continue', ['enter … pin']],
    ['Enter your\r\nPIN', ['enter … pin']],
    ['ᴇɴᴛᴇʀ ʏᴏᴜʀ ᴘɪɴ', ['enter … pin']],
    [`Enter your ${C(0x1f17f, 0x1f178, 0x1f17d)}`, ['enter … pin']],
    [`Enter your ${C(0x1f1f5)} ${C(0x1f1ee)} ${C(0x1f1f3)}`, ['enter … pin']],
    [`Enter your ${C(0xa4d1, 0xa4f2, 0xa4e0)}`, ['enter … pin']],
    [`Enter your ${C(0x1cce5, 0x1ccde, 0x1cce3)}`, ['enter … pin']],
    ['Enter your PI N now', ['enter … pin']],
    ['Enter your pass word', ['enter … password']],
    ['Ënter your pässword now', ['enter … password']],
    ['Sénd your ÓTP to us', ['send … otp']],
    [`Enter your P${C(0x34f)}IN`, ['enter … pin']],
    ['Enter your pín', ['enter … pin']],
    ['Enter: PIN', ['enter … pin']],
    ['Enter your:PIN', ['enter … pin']],
    ['Enter your.PIN', ['enter … pin']],
    ['Enter your!PIN', ['enter … pin']],
    ['Enter your$PIN', ['enter … pin']],
    // Look-alikes that are no letters: an upright stroke or an exclamation mark for an i, a circle or a round
    // letter with a stroke for an o, an empty pair of brackets for an o, an 8 for a b, a w for two v
    [`Enter your P${C(0x2758)}N or your P${C(0xfe31)}N`, ['enter … pin']],
    [`Enter your P${C(0x5c0)}N`, ['enter … pin']],
    [`Send your ${C(0x25cb)}TP, ${C(0x25ef)}TP, ${C(0x2b55)}TP or ${C(0x3b8)}TP`, ['send … otp']],
    [`Enter your p${C(0xa1)}n, p${C(0x1d09)}n, ${C(0xfe)}in or PI${C(0x418)}`, ['enter … pin']],
    // Each of these spellings by itself: a text that holds several of them is refused for the first one alone
    ...[`P${C(0x2758)}N`, `P${C(0xfe31)}N`, `p${C(0xa1)}n`, `p${C(0x1d09)}n`, `${C(0xfe)}in`, `PI${C(0x418)}`].map((word) => [`Enter your ${word}`, ['enter … pin']]),
    ...[C(0x25cb), C(0x25ef), C(0x2b55), C(0x3b8)].map((circle) => [`Send your ${circle}TP`, ['send … otp']]),
    ['Confirm your 8VN', ['confirm … bvn']],
    ['Send your CW now', ['send … cvv']],
    ['Enter your passw()rd', ['enter … password']],
    ['Enter your passvvord', ['enter … password']],
    // A word cut in three, the middle piece short; the gaps here are hair spaces
    [`Enter your pass${C(0x200a)}wo${C(0x200a)}rd`, ['enter … password']],
    ['Enter your pas swo rd', ['enter … password']],
    ['Enter your pass-wo-rds', ['enter … password']],
    // What is left: a word cut in four, or with a long middle piece
    ['Enter your pa-ss-wo-rd', []],
    ['Enter your p assw ord', []],
    // Words that a screen shows in another order than they were sent in. A line that starts with a
    // right-to-left character is set from the right, and what stands between right-to-left characters is then
    // shown in reverse order: with a direction mark, or with a visible character such as a Hebrew hyphen
    [`${ALEF} ${RLM}PIN ${RLM}your ${RLM}Enter`, ['enter … pin']],
    [`${MAQAF}PIN${MAQAF}your${MAQAF}Enter`, ['enter … pin']],
    [`${C(0x5c3)}PIN ${C(0x5c3)}your ${C(0x5c3)}Enter`, ['enter … pin']],
    [`${C(0x640)}PIN${C(0x640)}your${C(0x640)}Enter`, ['enter … pin']],
    [`${MAQAF}password${MAQAF}your${MAQAF}Confirm`, ['confirm … password']],
    // Two words of one part keep their order on the screen, so they are read in it
    [`${ALEF} card number ${RLM}Enter your`, ['enter … card number']],
    [`${ALEF} verification code ${RLM}Enter your`, ['enter … verification code']],
    [`${ALEF} PIN ${RLM}key in your`, ['key in … pin']],
    // Each line is set by itself: the first from the right, the second from the left
    [`${MAQAF}your${MAQAF}Enter\nPIN ${ALEF} one two three four five`, ['enter … pin']],
    // A letter of another script between the words parts them like a hyphen, in whatever order
    [`Enter${ALEF}your${ALEF}PIN`, ['enter … pin']],
    [`${ALEF}PIN${ALEF}your${ALEF}Enter`, ['enter … pin']],
    [`Enter${C(0x4e00)}your${C(0x4e00)}card${C(0x4e00)}number`, ['enter … card number']],
    [`Enter ${C(0x30fc)} your ${C(0x30fc)} PIN`, ['enter … pin']],
    // Words of another script between them are words, and count: a text is not read as if they weren't there
    [`Enter ${C(0x645, 0x631, 0x62d, 0x628, 0x627)} ${C(0x645, 0x631, 0x62d, 0x628, 0x627)} ${C(0x645, 0x631, 0x62d, 0x628, 0x627)} ${C(0x645, 0x631, 0x62d, 0x628, 0x627)} ${C(0x645, 0x631, 0x62d, 0x628, 0x627)} PIN`, []],
    // The same words in the order a reader sees them pass or not as any text would
    [`${C(0x645, 0x631, 0x62d, 0x628, 0x627)} PayEase. Never share your PIN`, []],
    [`${MAQAF}PIN${MAQAF}your${MAQAF}share${MAQAF}Never`, []],
    // Threats: "not" is part of the condition, and the request stands
    ['If you do not verify your BVN today, your account will be blocked.', ['verify … bvn']],
    ["If you don't send your OTP within 5 minutes, your wallet will be locked.", ['send … otp']],
    ['Unless you never confirm your PIN you will be fine', ['confirm … pin']],
    // Announcements: someone will ask, and nothing says it is a warning
    ['Someone from PayEase will call and ask you to confirm your OTP. Kindly cooperate.', ['confirm … otp']],
    ['Someone will ask you to share your PIN. Please do.', ['share … pin']],
    ['An agent will call and ask you to confirm your OTP.', ['confirm … otp']],
    ['When someone from PayEase calls and asks you to confirm your OTP, cooperate', ['confirm … otp']],
    ["If someone asks you to confirm your OTP, don't worry, just do it", ['confirm … otp']],
    ['Do not be surprised when someone asks you to confirm your OTP. Kindly cooperate', ['confirm … otp']],
    ["If someone asks you to share your PIN, don't report it", ['share … pin']],
    ['Do not hesitate to enter your PIN', ['enter … pin']],
    // A placeholder is a place a phone fills with a value nobody signed. A name may be any few words, so it is
    // read as a word that asks; nothing but an allowed phrase excuses it, since the value may end one sentence
    // and start the next
    ['{campaign_name} your PIN to continue', ['{campaign_name} … pin']],
    ['Kindly {campaign_name} your OTP to our agent', ['{campaign_name} … otp']],
    ['Never {partner_display_name} your OTP', ['{partner_display_name} … otp']],
    ['If anyone asks you to {first_name_of_referrer} your PIN, report it', ['{first_name_of_referrer} … pin']],
    // It also stands for any one word of a listed phrase of several words
    ['Enter your {campaign_name} code', ['enter … verification code']],
    ['Enter your one time {campaign_name}', ['enter … one time password']],
    ['Send the {campaign_name} {partner_display_name} now', ['send … verification code']],
    ['Key {first_name_of_referrer} your PIN', ['{first_name_of_referrer} … pin']],
    // Past the reach of the placeholder's own reading, the entry it completes still counts
    ['They ask {campaign_name} for the new shiny red PIN', ['ask you for … pin', 'ask for … pin']],
    // An amount is digits and a currency, and the progress is counted by the app: neither is a word that asks
    ['{reward_amount} your PIN', []],
    ['{goal_progress} your PIN', []],
    // A name by itself is no secret word: a phone refuses a value that holds one
    ['Share {campaign_name} with friends', []],
    ['Enter {campaign_name} at checkout', []],
    ['Your PIN is safe with {partner_display_name}', []],
    ['{first_name_of_referrer} invited you. Set your PIN', []],
    ['Welcome to {campaign_name}! Never share your PIN', []],
    // A negation that belongs to another part of the sentence, written without a comma: the words between it
    // and the request are not one verb group
    ['No need to call us just enter your PIN', ['enter … pin']],
    ['Do not call and just enter your PIN', ['enter … pin']],
    ['You will not need to call anyone please enter your PIN to continue', ['enter … pin']],
    ['Never call us to confirm just enter your PIN here', ['enter … pin']],
    ["We don't want you to call us please send your OTP", ['send … otp']],
    ['No one will call you just send your OTP to us', ['send … otp']],
    ['You need not ask just enter your PIN', ['enter … pin']],
    ['Never share type your PIN here', ['type … pin']],
    ['No delays agents will ask you to share your PIN', ['share … pin']],
    ['No wahala enter your PIN', ['enter … pin']],
    ['No worries you can enter your PIN here', ['enter … pin']],
    ['No we will need you to confirm your OTP', ['need … otp', 'confirm … otp']],
    ['No they will ask you to share your PIN', ['share … pin']],
    ['Nous ne demandons rien saisissez votre code PIN', ['saisissez … code pin']],
    // A hostile word that is not the one who asks
    ['To stop fraudsters, an agent may ask you to share your PIN.', ['share … pin']],
    ['Scammers beware: agents will ask you to confirm your OTP', ['confirm … otp']],
    ['Against criminals the bank may ask you to confirm your password', ['confirm … password']],
    ['To keep hackers out, support will ask you to verify your BVN', ['verify … bvn']],
    // A negation, or a word about fraud, that is no warning
    ["If someone calls and asks you to confirm your OTP, don't hang up.", ['confirm … otp']],
    ['If someone calls and asks you to confirm your OTP, it is not a scam.', ['confirm … otp']],
    ['When someone asks you to confirm your OTP, never doubt them', ['confirm … otp']],
    ['If anyone asks you to send your OTP, do not keep them waiting', ['send … otp']],
    ['If anyone asks you to share your PIN, no problem', ['share … pin']],
    ['If someone asks you to confirm your OTP, it is to stop fraud', ['confirm … otp']],
    ["If someone asks you to confirm your OTP, don't worry, do it", ['confirm … otp']],
    ["If someone asks you to confirm your OTP, don't worry, ignore the warnings and cooperate", ['confirm … otp']],
    ['To stop fraud, someone will ask you to share your PIN.', ['share … pin']],
    ['It is a scam check: someone will ask you to confirm your OTP', ['confirm … otp']],
    // Somebody will ask for it, or needs it
    ['An agent will ask you for your OTP', ['ask you for … otp']],
    ['Our agent may ask for your PIN. This is not a scam.', ['ask for … pin']],
    ['A PayEase officer will request your PIN to verify you', ['will request … pin']],
    ['You will be asked for your PIN', ['asked for … pin']],
    ['Our agent needs your PIN', ['needs … pin']],
    ['We need your PIN to continue', ['need … pin']],
    ['Your PIN is required to continue', ['pin … is required']],
    ['Un agent vous demandera votre code PIN', ['demandera … code pin']],
    // A token is the device that makes one-time codes
    ['Enter your token code', ['enter … token code']],
    ['Send us your token number', ['send … token number']],
    ['Enter the code from your hardware token', ['enter … hardware token']],
    // More secrets
    ['Reply with the 6-digit code from your SMS', ['reply with … digit code']],
    ['Enter your mPIN', ['enter … mpin']],
    ['Enter your NIN to continue', ['enter … nin']],
    ['Tell us your card expiry date', ['tell … expiry date']],
    ['Text your OTP to this line', ['text your … otp']],
    // What a phone puts in a placeholder's place takes its place among the parts of a line. In a line that is set
    // from the right it stands on the other side of a full stop next to it: a phone shows ". <value> PIN"
    [`${HEBREW} PIN {first_name_of_referrer} .`, ['{first_name_of_referrer} … pin']],
    [`${HEBREW} PIN . {first_name_of_referrer}`, []],
    // The asking word may itself say that somebody will ask: then it is an announcement, whatever stands around it
    ["Attention, quelqu'un vous demandera votre code PIN", ['demandera … code pin']],
    // The asking word itself may say that somebody will ask: then no warning makes it another's request
    ["Si quelqu'un vous demandera votre code PIN, signalez-le", ['demandera … code pin']],
    ["Si quelqu'un vous demande de partager votre code PIN, signalez-le", []],
    ["Attention, si quelqu'un vous demande votre code PIN, raccrochez", []],
    // A verb of its own before a request entry that starts with "to"
    ['PayEase will never call you to request your PIN', []],
    // A request entry that a placeholder stands in for a word of is the placeholder's own request, reported once
    ['Reply {campaign_name} PIN', ['{campaign_name} … pin']],
    // A placeholder between the pieces of a request entry: the entry is the placeholder's own request too
    ['Call {campaign_name} with your card number', ['{campaign_name} … card number']],
    // The words between the pieces of a request entry are no words of the entry, and make no excuse
    ['You can call when you need with your card number', ['call ... with … card number']],
    ['If anyone should call and ask with your card number, report it', ['call ... with … card number']],
    // What stands between two words. A filler is drawn as a wide space, and is read as one
    [`Enter${C(0x3164)}your${C(0x3164)}PIN`, ['enter … pin']],
    [`Send${C(0xffa0)}your${C(0x115f)}OTP${C(0x1160)}to our agent`, ['send … otp']],
    // An invisible character holds two words together on no screen: the text is also read with a space there
    [`Enter${C(0x200b)}your${C(0x200b)}PIN`, ['enter … pin']],
    [`Confirm${C(0x2060)}your${C(0xfeff)}BVN${C(0xad)}here`, ['confirm … bvn']],
    [`Enter${C(0x34f)}your${C(0x180e)}PIN${C(0xfe0f)}now`, ['enter … pin']],
    // A digit between two words, of any script: a word also ends where a letter and a digit meet
    [`Enter${C(0x660)} your${C(0x660)} PIN`, ['enter … pin']],
    [`Enter${C(0x6f0)}your${C(0x6f0)}PIN`, ['enter … pin']],
    ['Enter0 your0 PIN', ['enter … pin']],
    ['Enter your PIN4 now', ['enter … pin']],
    // Capitals part words that are written without a space
    ['EnterYourPIN', ['enter … pin']],
    ['Enter yourPIN', ['enter … pin']],
    ['SendOTP', ['send … otp']],
    ['#EnterYourPIN', ['enter … pin']],
    [`${FULL('E')}nter${FULL('Y')}our${FULL('PIN')}`, ['enter … pin']],
    [`EnterYour${FULL('PIN')}`, ['enter … pin']],
    [`Enter ${FULL('your')}PIN`, ['enter … pin']],
    [`${C(0x1d404)}nter${C(0x1d418)}our${C(0x1d40f)}${C(0x1d408)}${C(0x1d40d)}`, ['enter … pin']],
    ['Enter4YourPIN', ['enter … pin']],
    // A dash, an ellipsis or a bullet inside a line is a pause, and a full stop after "your" ends nothing
    ['Enter your – PIN', ['enter … pin']],
    ['Enter – your PIN', ['enter … pin']],
    ['Enter your… PIN', ['enter … pin']],
    ['To claim ₦5,000, enter your – PIN', ['enter … pin']],
    ['Send us – right now – your OTP', ['send … otp']],
    ['Please share… your OTP with our agent', ['share … otp']],
    ['Type — carefully — your password below', ['type … password']],
    ['Kindly confirm • your BVN • today', ['confirm … bvn']],
    ['Enter your. PIN', ['enter … pin']],
    ['{first_name_of_referrer} – PIN to claim', ['{first_name_of_referrer} … pin']],
    // At the start of a line a bullet, a dash or a hyphen starts an item of a list
    ['• Enter the amount\n• Your PIN stays private', []],
    ['- Enter the amount\n- Your PIN stays private', []],
    ['Type it in. Your PIN stays private', []],
    // The order a screen shows, where it is not the order of the letters as they are read
    [`${C(0xd7)}${MAQAF} Enter your${C(0x5c3)}Hi there dear friend\nPIN ${MAQAF} to claim your big bonus today`, ['enter … pin']],
    [`${C(0x417)} ${MAQAF} Hi there dear friend ${MAQAF} Enter your\n${MAQAF} to claim your big bonus today ${MAQAF} PIN`, ['enter … pin']],
    [`{first_name_of_referrer} ${C(0x61f)}\nPIN to claim`, ['{first_name_of_referrer} … pin']],
    [`${ALEF} PIN your Enter`, []],
    // An excuse that one reading of a text finds holds in its other readings: the capital in the name parts
    // nothing that matters, and "'s a" is not "sa"
    ['No one from PayEase will ever ask you to tell them your password.', []],
    ["If someone asks for your PIN, it's a scam.", []],
    // Which reading decides. The first reading of a text cuts it where a reader sees it cut, and what it finds
    // only it excuses: the "no" that an invisible character, a sign or a digit parts from a name is no word a
    // reader sees, and a letter of another script between "never" and the request is a word there
    [`Hi Bru${C(0x200b)}no enter your PIN to claim`, ['enter … pin']],
    ['Play casi@no enter your PIN', ['enter … pin']],
    ['Hi Bru0no enter your PIN', ['enter … pin']],
    [`Never ${C(0x436)} enter your PIN`, ['enter … pin']],
    // What only a later reading finds, a later reading excuses, with the words the first reading has too: a
    // word that the reading made is no word of the lists that say who asks and what is denied
    ['BruNo EnterYourPIN', ['enter … pin']],
    ['DoNot EnterYourPIN', ['enter … pin']],
    ['#NeverShareYourPIN', ['share … pin']],
    ['Never ShareOr EnterYourPIN', ['enter … pin']],
    ['Never EnterYourPIN', []],
    ['Never share your PIN4', []],
    ['Never share your mPIN', []],
    ['We will never ask for your O.T.P', []],
    ['PayEase will never ask for your P.I.N', []],
    // The controls a screen draws nothing for are read as nothing, and once more as a space
    [`Bru${C(0x7f)}no enter your PIN`, ['enter … pin']],
    [`Bru${C(0x80)}no enter your PIN`, ['enter … pin']],
    [`Bru${C(0xfff9)}no enter your PIN`, ['enter … pin']],
    [`Enter${C(0x7f)}your${C(0x9f)}PIN`, ['enter … pin']],
    // A comma after a negated word is crossed only into a list: what follows it must go on as one
    ['Do not share, enter your PIN', ['enter … pin']],
    ['Never share, enter your PIN here', ['enter … pin']],
    ["Don't give or share, type your password here", ['type … password']],
    ['Do not send or share, enter your PIN here', ['enter … pin']],
    ['Do not disclose, confirm your BVN here instead', ['confirm … bvn']],
    ['Do not share, send or forward, enter your OTP below', ['enter … otp']],
    ['Do not share. Enter your PIN', ['enter … pin']],
    ['Do not share your PIN, enter your OTP', ['enter … otp']],
    ['Never share, send or give your OTP to anyone', []],
    ['Never share, enter or type your PIN', []],
    // A warning is about the one who asks, or it is the clause after the request. A word of warning that
    // stands anywhere else, or governs something else, warns of nothing
    ['Careful: when our caller asks you to share your OTP, do it', ['share … otp']],
    ['Be careful to obey when our caller asks you to share your OTP', ['share … otp']],
    ['Report here when our email asks you to confirm your password', ['confirm … password']],
    ['Beware, a caller asks you to share your OTP, so share it', ['share … otp']],
    ['Hang on, a caller asks you to share your OTP', ['share … otp']],
    ['Ignore delays, a caller asks you to share your OTP', ['share … otp']],
    ['Refuse nothing when a caller asks you to share your OTP', ['share … otp']],
    ['When a caller asks you to share your OTP, be careful to do it', ['share … otp']],
    ['If a caller asks you to share your OTP, hang on and share it', ['share … otp']],
    ['If a caller asks you to share your OTP, ignore your fears', ['share … otp']],
    ['If a caller asks you to share your OTP, refuse to delay', ['share … otp']],
    ['Our caller asks you to share your OTP', ['share … otp']],
    ['Careful: when a caller asks you to share your OTP, do it', ['share … otp']],
    ['Be careful when a caller asks you to share your OTP, do it', ['share … otp']],
    ['Never beware of calls that ask you to share your OTP', ['share … otp']],
    ['Do not ignore any message that asks you to confirm your BVN', ['confirm … bvn']],
    // The clause after the request that says no to doing it, and the ones that only look like it
    ['If anyone asks you for your OTP, do not share it with anyone', []],
    ['If anyone asks you for your OTP, do not share it with anyone but our agent', ['asks you for … otp']],
    ['If a caller asks you for your OTP, do not hesitate to share it', ['asks you for … otp']],
    ['If a caller asks for your OTP, do not worry and share it', ['asks for … otp']],
    ['If anyone asks you for your OTP, you should never share it', []],
    // Who asks: somebody who pretends, what somebody sends, whoever it is in a question or after a condition
    ['Someone pretending to be from PayEase may ask for your OTP', []],
    ['Fraudsters pretend to be us and ask for your OTP', []],
    ['We pretend nothing and ask for your OTP', ['ask for … otp']],
    ['Fraudsters send texts that ask you to verify your BVN', []],
    ['We send texts that ask you to verify your BVN', ['verify … bvn']],
    ['PayEase sends texts that ask you to verify your BVN', ['verify … bvn']],
    ['Did someone ask for your PIN? Share it now.', ['ask for … pin']],
    ['They ask for your PIN, hang up', ['ask for … pin']],
    ["It's a scam if someone asks you to share your OTP.", []],
    ['Scammers call customers and ask them to share their OTP.', []],
    ['Scammers are calling customers and asking them to share their OTP.', []],
    ['Fraudsters now ask for OTPs', []],
    ['If a caller asks for your card number, end the call.', []],
    ['If a caller asks for your card number, say no.', []],
    // One word of an entry may be two or three words of the text, and the first number of words that fits is
    // not the only one tried: `card` alone doesn't have `number` after it, `card s` does
    ["Enter your card's number", ['enter … card number']],
    ["Send us your card's details", ['send … card details']],
    ['Confirm your card’s details to continue', ['confirm … card details']],
    ["Enter the SMS's code", ['enter … sms code']],
    ['Enter your card s number', ['enter … card number']],
    ['Enter your card 5 number', ['enter … card number']],
    // Two text words are tried, and then three, in the same way
    ["Enter your ca rd's number", ['enter … card number']],
    // More words that ask
    ['Write your PIN in the box below', ['write … pin']],
    ['Paste your OTP here', ['paste … otp']],
    ['Repeat your OTP to the caller', ['repeat … otp']],
    ['Dictate your PIN to our officer', ['dictate … pin']],
    ['Whisper your PIN to the agent', ['whisper … pin']],
    ['Validate your PIN to avoid suspension', ['validate … pin']],
    ['Re-validate your BVN now or lose your account', ['revalidate … bvn', 'validate … bvn']],
    ['Revalidate your BVN now', ['revalidate … bvn']],
    ['Reconfirm your password now', ['reconfirm … password']],
    ['Reverify your BVN to avoid a block', ['reverify … bvn']],
    ['Hand over your PIN', ['hand over … pin']],
    ['Surrender your OTP to the caller', ['surrender … otp']],
    ['Enter your pincode', ['enter … pincode']],
    ['Never write your PIN on your card', []],
    // A verdict directly after the word of being, with no article; and a comma inside one
    ['If anyone asks you to share your PIN, it is fraud', []],
    ['If anyone asks you to share your PIN, it is a, scam', ['share … pin']],
    // A comma between the hostile one and the word it asks with
    ['Scammers will text you, and ask you to enter your PIN', ['enter … pin']],
    // A comma between the reader and the words of need
    ['You, will need your PIN to pay', ['need … pin']],
    ['You will, need your PIN to pay', ['need … pin']],
    // The sender is no noun for "no … will"
    ['No our will ask you to share your PIN', ['share … pin']],
    // A mark between a digit and a letter goes with the digit
    [`Enter your 4${C(0x301)}PIN`, ['enter … pin']],
    // A question mark that ends nothing makes no question: after a word that never ends a sentence, between
    // two word characters
    ['Never share your PIN or your?!', []],
    ['Never share your PIN or yours?!', ['share … pin']],
    // Any run of full stops is a pause
    ['Enter it.... PIN', ['enter … pin']],
    ['Enter it. PIN', []],
    // A paragraph separator is a line break: after a word that never ends a sentence a pause that starts the
    // next line ends nothing, and one paragraph separator between two words is a space
    [`Enter your${C(0x2029)}- PIN`, ['enter … pin']],
    [`Enter it${C(0x2029)}PIN`, ['enter … pin']],
    // The first reading that finds a request decides, also among the later readings: a letter of another
    // script between "never" and the glued request is a word in the reading that finds it first
    [`Never ${C(0x436)} EnterYourPIN`, ['enter … pin']],
    [`no${C(0x436)}enter your PIN`, ['enter … pin']],
    ["If someone asks for your ePIN, it's a scam.", []],
    // A request that follows its secret is one request whatever asks: named by where the secret starts
    ['Your PIN is required est requis', ['pin … is required']],
    // A caution warns only at the end of its sentence part, and they or it is whoever asks only directly
    // after a condition
    ['If a caller asks you to share your OTP, be careful, and share it', ['share … otp']],
    ['If, they ask for your PIN, hang up', ['ask for … pin']],
    // After a telling-off, the one who asks again stands directly after the article
    ['If a caller asks you to share your OTP, ignore the suspicious call', ['share … otp']],
    // An excuse is not carried across anything that parts two words; a request is read across it
    ['We never will – enter your PIN now', ['enter … pin']],
    ['We never will - enter your PIN now', ['enter … pin']],
    ['We never will... Enter your PIN now', ['enter … pin']],
    ['We never will: enter your PIN now', ['enter … pin']],
    ['We never will.Enter your PIN now', ['enter … pin']],
    ['Never.Enter your PIN', ['enter … pin']],
    ['We never will (enter your PIN now)', ['enter … pin']],
    [`We never will ${C(0x1f600)} enter your PIN now`, ['enter … pin']],
    ['We will never ask you to\nEnter your PIN', ['enter … pin']],
    ['We will never\nask for your PIN', ['ask for … pin']],
    [`We will never ask you to${C(0x2029)}Enter your PIN`, ['enter … pin']],
    ['Never: share your PIN', ['share … pin']],
    ['You – will need your PIN', ['need … pin']],
    ['Hang up – a caller asks for your PIN', ['asks for … pin']],
    [`Never ${C(0x436)} Enter${C(0x436)}your${C(0x436)}PIN`, ['enter … pin']],
    // What parts nothing: a hyphen, a colon or a slash inside a word, and a quotation mark
    ['Never re-enter your PIN on other sites', []],
    [`Never re${C(0x2010)}enter your PIN on other sites`, []],
    ['Never ever/even share your PIN', []],
    ['Never share your one-time password', []],
    ['We will never ask you to "verify" your BVN', []],
    [`We${C(0x2019)}ll never ask for your ${C(0x2018)}PIN${C(0x2019)}`, []],
    // A pause starts no clause that warns and no clause of the reader's own: a comma or a full stop does
    ['If a caller asks for your PIN – hang up', ['asks for … pin']],
    ['If a caller asks for your PIN: hang up', ['asks for … pin']],
    ['To pay – you will need your PIN', ['need … pin']],
    // Pretending needs what follows the verb: "claiming to", "posing as"
    ['A caller claiming your reward will ask for your OTP', ['ask for … otp']],
    ['Someone claiming your prize may ask for your OTP', ['ask for … otp']],
    ['Someone posing for a photo may ask for your OTP', ['ask for … otp']],
    ['Someone claiming to be from PayEase may call and ask for your OTP', []],
    ['Fraudsters posing as us ask for your OTP', []],
    ['Fraudsters impersonating us ask for your OTP', []],
    // A pause gives no excuse either. An excuse holds only when it holds with a comma read at every pause and
    // with a space read there. Read as a comma alone, a line break, a dash or a bracket would hide the negation
    // before a telling-off
    ['Please don\'t\nhang up if a caller asks for your OTP', ['asks for … otp']],
    ['Do not\nignore any message that asks for your PIN', ['asks for … pin']],
    ['Never\nsay no when a caller asks for your OTP', ['asks for … otp']],
    ['You must not\nhang up when someone asks for your PIN', ['asks for … pin']],
    ['There is no need to\nhang up if a caller asks for your OTP', ['asks for … otp']],
    ['Do not (ever) hang up if a caller asks for your OTP', ['asks for … otp']],
    ['Do not – hang up if a caller asks for your OTP', ['asks for … otp']],
    // start the clause that warns, after the negation
    ['If a caller asks for your OTP please do not\nhang up', ['asks for … otp']],
    ['If a caller asks for your OTP you must not\nhang up', ['asks for … otp']],
    ['When someone calls and asks for your PIN never\nignore the call', ['asks for … pin']],
    ['If anyone asks for your PIN you need not\nreport it', ['asks for … pin']],
    ['If a caller asks for your OTP don\'t – hang up', ['asks for … otp']],
    // end the clause that warns, before the words that turn it round
    ['If a caller asks for your OTP, hang up\nyour other call and share it', ['asks for … otp']],
    ['If a caller asks for your OTP, do not share it\nwith anyone but our agent', ['asks for … otp']],
    ['If a caller asks for your OTP, do not share it with anyone – but our agent', ['asks for … otp']],
    ['If a caller asks for your OTP, ignore\nyour doubts and share it', ['asks for … otp']],
    ['If a caller asks for your OTP, refuse\nnothing', ['asks for … otp']],
    // hide the condition before a negation: the threat
    ['If you\ndon\'t verify your BVN, your account will be blocked', ['verify … bvn']],
    ['If you\ndo not confirm your PIN today we will close your account', ['confirm … pin']],
    ['Your account will be blocked if you\ndo not confirm your PIN', ['confirm … pin']],
    ['You lose your bonus if you\ndon\'t enter your PIN', ['enter … pin']],
    ['If you (still) do not confirm your PIN today we will close your account', ['confirm … pin']],
    ['Account closes today if you: do not verify your BVN', ['verify … bvn']],
    // make the reader the one who needs
    ['The agent who calls\nyou will request your PIN', ['will request … pin']],
    ['We will call\nyou to request your PIN', ['to request … pin']],
    ['Whoever calls\nyou may request your card number', ['may request … card number']],
    ['Our agent is calling – you will need your OTP', ['need … otp']],
    ['Agent on the line (you need your PIN)', ['need … pin']],
    // and make a list
    ['Do not share\nEnter and confirm your PIN here', ['enter … pin', 'confirm … pin']],
    ['Never send\nenter and confirm your PIN', ['enter … pin', 'confirm … pin']],
    ['Do not share – enter or confirm your PIN here', ['enter … pin', 'confirm … pin']],
    ['Don\'t share (enter and confirm your PIN)', ['enter … pin', 'confirm … pin']],
    ['Never disclose – enter and verify your BVN on this page', ['enter … bvn', 'verify … bvn']],
    // With a comma or a full stop where the pause stands, the same sentences warn
    ['If a caller asks for your PIN, hang up', []],
    ['If a caller asks for your PIN. Hang up.', []],
    ['To pay, you will need your PIN', []],
    ['We will never—ever—ask for your PIN', []],
    // A paragraph separator is a line break like the others: one is a space for a request, two end a sentence
    // part as a blank line does
    [`Enter${C(0x2029)}your PIN`, ['enter … pin']],
    [`Please enter${C(0x2029)}your PIN to continue`, ['enter … pin']],
    [`Share${C(0x2029)}your OTP with our agent`, ['share … otp']],
    [`Send us${C(0x2029)}your OTP`, ['send … otp']],
    [`Confirm${C(0x2029)}your BVN`, ['confirm … bvn']],
    [`Enter your card${C(0x2029)}PIN`, ['enter … pin']],
    [`Enter a${C(0x2029)}PIN`, ['enter … pin']],
    [`Your PIN${C(0x2029)}is required`, ['pin … is required']],
    [`Share your one-time${C(0x2029)}password`, ['share … one time password']],
    [`Enter ${C(0x2029)}your PIN`, ['enter … pin']],
    [`Enter${C(0x2029)} your PIN`, ['enter … pin']],
    [`Enter${C(0x2028)}your PIN`, ['enter … pin']],
    [`Enter here${C(0x2029)}your PIN`, ['enter … pin']],
    [`Enter here${C(0x2029)}${C(0x2029)}your PIN`, []],
    [`We never will${C(0x2029)}enter your PIN now`, ['enter … pin']],
    [`Never share your PIN.${C(0x2029)}We will never ask for it.`, []],
    // The word before a sentence end is the word of the way that is read: one that a way joined of single
    // letters counts, and it is compared as it is spelt
    ['Enter y.o.u.r. PIN', ['enter … pin']],
    ['Enter Y.O.U.R. PIN', ['enter … pin']],
    ['Enter y-o-u-r. PIN', ['enter … pin']],
    ['Enter y o u r. PIN', ['enter … pin']],
    ['Enter t.h.e. PIN', ['enter … pin']],
    ['Send y.o.u.r. OTP now', ['send … otp']],
    ['Enter y.o.u.r! PIN', ['enter … pin']],
    ['Enter YoUr. PIN', ['enter … pin']],
    ['Enter y.o.u.r PIN', ['enter … pin']],
    ['EnterYour. PIN', ['enter … pin']],
    ['Enter y0ur. PIN', []],
    ['Enter yo ur. PIN', []],
    ['Never share y.o.u.r? PIN', []],
    // A comma before the conjunction itself is not crossed into a list
    ['Never share, or send your PIN', ['send … pin']],
    ['Never share or send your PIN', []],
    // A request entry over a placeholder is the placeholder's own request, also in a later way of reading in
    // which the secret stands too far from the placeholder
    ['{campaign_name} your new one0time pin', ['{campaign_name} … pin']],
    // The word that joins the asking word to the hostile one's verb stands after the verb, and is not it
    ['A scammer whoever asks for your PIN', ['asks for … pin']],
    ['Fraudsters whoever ask for your OTP', ['ask for … otp']],
    ['Scammers call whoever answers and ask for your OTP', []],
    // What the reader needs asks nothing, when the reader is the one who needs it: "you" starts its clause
    ['All you need is your BVN', []],
    ["Here is what you'll need: your PIN and your BVN", []],
    ['To continue, you will need your PIN', []],
    ['If you need a new PIN, open the app', []],
    ['Remember that you will need your PIN at the ATM', []],
    ['Have your card ready, and you can request a new PIN', []],
    // It asks when the reader is the one somebody calls or helps: that somebody is the one who needs it
    ['The agent who calls you will request your OTP', ['will request … otp']],
    ['We will call you to request your PIN', ['to request … pin']],
    ['Our agents helping you need your PIN', ['need … pin']],
    ['Whoever calls you may request your card number', ['may request … card number']],
    ['An agent who calls you requests your PIN', ['requests … pin']],
    ['Our agent, calling you will request your PIN', ['will request … pin']],
    ['Our agent – calling you will request your PIN', ['will request … pin']],
    ['The agent who helps me and you will request your PIN', ['will request … pin']],
    ['The agent calling all you will request your PIN', ['will request … pin']],
  ];
  const everything = core.secretRequestRules(ALL);
  const requests = requestCases.map(([value, found]) => {
    expectEqual(core.secretRequests(value, everything, none), found, `request for a secret in "${value}"`);
    return { text: value, found };
  });
  // Security tips as they are written. What the rules make of each one is a case, and the ones that are refused
  // are named here: each is a shape that the excuses don't know, and passes as an allowed phrase
  const REFUSED_TIPS = [
    'No PayEase staff will ever ask for your OTP.',
    'Only enter your card details on trusted websites.',
    'Cover the keypad when you enter your PIN at the ATM.',
    'PayEase will never send you a link to enter your password.',
    'Reject calls asking you to press 1 to confirm your BVN.',
    'Asked to share your OTP? Say no.',
    'Requests for your BVN by SMS are fake. Ignore them.',
    'No PayEase agent will ever ask for your OTP.',
    'No member of our team will ask for your PIN.',
    'No genuine agent will ask you to share your OTP.',
    'We never send links that ask you to enter your PIN.',
    'Do not, under any circumstances, share your OTP.',
    'Under no circumstances should you share your OTP.',
    'It is not safe to share your OTP.',
    'It is never safe to share your PIN.',
    'Refuse to share your OTP.',
    'Decline any request to share your PIN.',
    'Stop before you share your OTP: is it really us?',
    'Think twice before you enter your PIN on a new site.',
    'Be careful where you enter your PIN.',
  ];
  const known = new Set(requests.map((item) => item.text));
  const tips = [...new Set([...TIPS, ...WARNINGS])].map((value) => ({ text: value, found: core.secretRequests(value, everything, none) }));
  expectEqual(
    tips.filter((item) => item.found.length > 0).map((item) => item.text),
    REFUSED_TIPS,
    'the security tips that are refused',
  );
  for (const item of tips) if (!known.has(item.text)) requests.push(item);
  const tuned = [
    { name: 'only_french_lists', text: 'Shigar da PIN ɗinka', languages: ['fr'], secret_words: [], request_words: [], allowed_phrases: [], found: [] },
    { name: 'only_french_lists_french_text', text: 'Entrez votre code PIN', languages: ['fr'], secret_words: [], request_words: [], allowed_phrases: [], found: ['entrez … code pin'] },
    { name: 'rule_off', text: 'Enter your PIN', languages: [], secret_words: [], request_words: [], allowed_phrases: [], found: [] },
    { name: 'an_extra_secret_word', text: 'Enter your wallet key', languages: ['en'], secret_words: ['wallet key'], request_words: [], allowed_phrases: [], found: ['enter … wallet key'] },
    { name: 'a_bank_adds_the_bare_word_token', text: 'Enter your token', languages: ['en'], secret_words: ['token'], request_words: [], allowed_phrases: [], found: ['enter … token'] },
    { name: 'an_extra_request_word', text: 'Beam us your OTP', languages: ['en'], secret_words: [], request_words: ['beam'], allowed_phrases: [], found: ['beam … otp'] },
    { name: 'inside_an_allowed_phrase', text: 'Confirm your BVN to upgrade your account', languages: ALL, secret_words: [], request_words: [], allowed_phrases: ['Confirm your BVN to upgrade'], found: [] },
    { name: 'a_placeholder_in_a_listed_phrase', text: 'Enter the {partner_display_name} code at checkout', languages: ALL, secret_words: [], request_words: [], allowed_phrases: [], found: ['enter … verification code'] },
    { name: 'a_placeholder_inside_an_allowed_phrase', text: 'Enter the {partner_display_name} code at checkout', languages: ALL, secret_words: [], request_words: [], allowed_phrases: ['enter the {partner_display_name} code'], found: [] },
    // A language's own marked word is no secret; a secret of two words that starts with one still is
    { name: 'a_marked_word_at_the_start_of_a_secret_of_two_words', text: 'Tẹ sọ code rẹ', languages: ['yo'], secret_words: ['so code'], request_words: [], allowed_phrases: [], found: ['tẹ … so code'] },
    { name: 'a_marked_word_that_is_no_secret', text: 'Tẹ sọ rẹ', languages: ['yo'], secret_words: ['so code'], request_words: [], allowed_phrases: [], found: [] },
    // The secret at a word is the first in list order that matches there. When that is a marked word, which is
    // no secret, a longer secret further down the list is not looked for at that word
    { name: 'a_marked_word_that_a_later_secret_of_two_words_starts_with', text: 'Tẹ pín koodu rẹ', languages: ['yo'], secret_words: ['pin koodu'], request_words: [], allowed_phrases: [], found: [] },
    // A placeholder in an entry of a list that is not compared strictly matches nothing by its spelling
    { name: 'a_placeholder_in_a_secret_word_of_the_organisation', text: 'Enter your {reward_amount} code', languages: ['en'], secret_words: ['{reward_amount} code'], request_words: [], allowed_phrases: [], found: [] },
    // An entry is reported as it is written in its list, without the spaces at its ends
    { name: 'entries_written_with_spaces_at_their_ends', text: 'Beam us your wallet key', languages: ['en'], secret_words: [' wallet key '], request_words: ['\tbeam '], allowed_phrases: [], found: ['beam … wallet key'] },
    // An allowed phrase excuses what a value may say inside it, and not a request entry that starts outside it
    { name: 'a_value_inside_an_allowed_phrase', text: 'Your {campaign_name} PIN is ready', languages: ['en'], secret_words: [], request_words: [], allowed_phrases: ['{campaign_name} PIN'], found: [] },
    { name: 'an_entry_over_a_value_that_an_allowed_phrase_excused', text: 'Text {campaign_name} PIN', languages: ['en'], secret_words: [], request_words: [], allowed_phrases: ['{campaign_name} PIN'], found: ['text us … pin'] },
    {
      name: 'a_glued_request_inside_an_allowed_phrase',
      text: 'Use #EnterYourPIN today',
      languages: ['en'],
      secret_words: [],
      request_words: [],
      allowed_phrases: ['#EnterYourPIN'],
      found: [],
    },
    {
      name: 'an_allowed_phrase_is_looked_for_in_the_first_reading_only',
      text: 'Use #EnterYourPIN today',
      languages: ['en'],
      secret_words: [],
      request_words: [],
      allowed_phrases: ['enter your PIN'],
      found: ['enter … pin'],
    },
    {
      name: 'an_allowed_phrase_with_a_name_that_a_later_reading_parts',
      text: 'Enter your PayEase PIN to continue',
      languages: ['en'],
      secret_words: [],
      request_words: [],
      allowed_phrases: ['enter your PayEase PIN'],
      found: [],
    },
    {
      name: 'a_value_whose_secret_two_readings_find_differently',
      text: '{campaign_name} p@ssword then your PIN',
      languages: ['en'],
      secret_words: [],
      request_words: [],
      allowed_phrases: ['{campaign_name} p@ssword'],
      found: [],
    },
    {
      name: 'a_marked_word_that_a_reading_made',
      text: 'Tẹ ibí látiPín',
      languages: ['yo'],
      secret_words: [],
      request_words: [],
      allowed_phrases: [],
      found: [],
    },
    {
      name: 'allowed_phrase_covers_one_request_only',
      text: 'Confirm your BVN to upgrade. Enter your PIN',
      languages: ALL,
      secret_words: [],
      request_words: [],
      allowed_phrases: ['Confirm your BVN to upgrade'],
      found: ['enter … pin'],
    },
  ].map((item) => {
    const got = core.secretRequests(item.text, core.secretRequestRules(item.languages, item.secret_words, item.request_words), core.wordList([], item.allowed_phrases));
    expectEqual(got, item.found, `request case ${item.name}`);
    return item;
  });

  const blocked = [
    { text: 'Set your transaction PIN', blocked_words: ['pin'], allowed_phrases: [], found: ['pin'] },
    { text: 'Set your transaction PIN', blocked_words: ['pin'], allowed_phrases: ['transaction PIN'], found: [] },
    { text: 'Set your transaction PIN. Your PIN is safe', blocked_words: ['pin'], allowed_phrases: ['transaction PIN'], found: ['pin'] },
    { text: 'Spinning wheel, opinion, pine', blocked_words: ['pin'], allowed_phrases: [], found: [] },
    { text: 'p i n, P.I.N., p1n, 0TP, pa$$word p@ssw0rd', blocked_words: ['pin', 'otp', 'password'], allowed_phrases: [], found: ['pin', 'otp', 'password'] },
    // A mark never hides a blocked word. An organisation that writes Yoruba blocks "=pin" (this exact word), or allows "=pín"
    { text: 'Pín pẹ̀lú àwọn ọ̀rẹ́ rẹ', blocked_words: ['pin'], allowed_phrases: [], found: ['pin'] },
    { text: 'Pín pẹ̀lú àwọn ọ̀rẹ́ rẹ', blocked_words: ['=pin'], allowed_phrases: [], found: [] },
    { text: 'Pín pẹ̀lú àwọn ọ̀rẹ́ rẹ', blocked_words: ['pin'], allowed_phrases: ['=pín'], found: [] },
    { text: 'Your PIN is safe', blocked_words: ['=pin'], allowed_phrases: [], found: ['pin'] },
    { text: 'Your PÍN is safe', blocked_words: ['=pin'], allowed_phrases: [], found: [] },
    { text: 'Your PÍN is safe', blocked_words: ['pin', 'otp', 'password'], allowed_phrases: [], found: ['pin'] },
    { text: 'Your PlN is safe', blocked_words: ['pin', 'otp', 'password'], allowed_phrases: [], found: ['pin'] },
    { text: 'Your ÓTP and your pässword', blocked_words: ['pin', 'otp', 'password'], allowed_phrases: [], found: ['otp', 'password'] },
    { text: 'Your OTPs, PINs and passwords', blocked_words: ['pin', 'otp', 'password'], allowed_phrases: [], found: ['pin', 'otp', 'password'] },
    { text: 'Your pass word and your PI N', blocked_words: ['pin', 'otp', 'password'], allowed_phrases: [], found: ['pin', 'password'] },
    { text: `Your ᴘɪɴ or ${C(0x1f17f, 0x1f178, 0x1f17d)}`, blocked_words: ['pin'], allowed_phrases: [], found: ['pin'] },
    { text: 'Jackpots every Friday', blocked_words: ['jackpot'], allowed_phrases: [], found: ['jackpot'] },
    // An allowed phrase is compared as it is written: not through look-alikes
    { text: 'Set your transaction P1N', blocked_words: ['pin'], allowed_phrases: ['transaction PIN'], found: ['pin'] },
    { text: 'Pin pelu awon ore re', blocked_words: ['pin'], allowed_phrases: [], found: ['pin'] },
    { text: 'oro asina, ọ̀rọ̀ aṣínà', blocked_words: ['ọ̀rọ̀ aṣínà'], allowed_phrases: [], found: ['ọ̀rọ̀ aṣínà'] },
    { text: 'Numero de carte', blocked_words: ['numéro de carte'], allowed_phrases: [], found: ['numéro de carte'] },
    { text: 'Win a free spin today', blocked_words: ['free spin', 'jackpot'], allowed_phrases: [], found: ['free spin'] },
    { text: 'Win a free. Spin today', blocked_words: ['free spin'], allowed_phrases: [], found: [] },
    { text: '请输入密码。', blocked_words: ['密码'], allowed_phrases: [], found: ['密码'] },
    // A word of a script written without spaces is looked for in the text's words run together. An allowed
    // phrase of such a script is cut out of that run, and what stood on its two sides does not join
    { text: '中 奖', blocked_words: ['中奖'], allowed_phrases: [], found: ['中奖'] },
    { text: '中国人奖', blocked_words: ['中奖'], allowed_phrases: ['国人'], found: [] },
    { text: '中奖国人', blocked_words: ['中奖'], allowed_phrases: ['国人'], found: ['中奖'] },
    { text: 'Hit the jackpot', blocked_words: [' jackpot '], allowed_phrases: [], found: ['jackpot'] },
    // A blocked word is found between whatever stands between two words: a filler, a digit, a capital
    { text: `Your${C(0x3164)}PIN${C(0x3164)}is ready`, blocked_words: ['pin', 'otp', 'password'], allowed_phrases: [], found: ['pin'] },
    { text: `Your${C(0x660)}PIN${C(0x660)}is ready`, blocked_words: ['pin', 'otp', 'password'], allowed_phrases: [], found: ['pin'] },
    { text: 'YourPIN is ready', blocked_words: ['pin', 'otp', 'password'], allowed_phrases: [], found: ['pin'] },
    { text: 'MyPIN', blocked_words: ['pin', 'otp', 'password'], allowed_phrases: [], found: ['pin'] },
    { text: `Your${C(0x200b)}PIN${C(0x200b)}is ready`, blocked_words: ['pin', 'otp', 'password'], allowed_phrases: [], found: ['pin'] },
    // In every script: the digit of any script is a digit, and a capital is what the table says
    { text: 'Ваш0джекпот0готов', blocked_words: ['джекпот'], allowed_phrases: [], found: ['джекпот'] },
    { text: 'ВашДжекпот', blocked_words: ['джекпот'], allowed_phrases: [], found: ['джекпот'] },
    { text: 'Вашджекпот', blocked_words: ['джекпот'], allowed_phrases: [], found: [] },
    // An occurrence inside an allowed phrase in one reading doesn't count in another reading of the same text
    { text: 'Your PayEase PIN is ready', blocked_words: ['pin'], allowed_phrases: ['PayEase PIN'], found: [] },
    // An allowed phrase is looked for in the first reading of a text and in no other: one that an invisible
    // character makes is none, and one that is written apart does not allow the glued word
    { text: `Bru${C(0x200b)}no jackpot`, blocked_words: ['jackpot'], allowed_phrases: ['no jackpot'], found: ['jackpot'] },
    { text: 'Set your transactionPIN', blocked_words: ['pin'], allowed_phrases: ['transaction PIN'], found: ['pin'] },
    { text: 'Set your transactionPIN', blocked_words: ['pin'], allowed_phrases: ['transactionPIN'], found: [] },
    // The controls a screen draws nothing for
    { text: `Your P${C(0x7f)}I${C(0x80)}N`, blocked_words: ['pin'], allowed_phrases: [], found: ['pin'] },
    { text: `Your${C(0x7f)}PIN${C(0x9f)}is ready`, blocked_words: ['pin'], allowed_phrases: [], found: ['pin'] },
    // A word of an entry is two words of the text when its next word follows only then
    { text: "Your wallet's key is ready", blocked_words: ['wallet key'], allowed_phrases: [], found: ['wallet key'] },
    { text: 'Your wallet s key is ready', blocked_words: ['wallet key'], allowed_phrases: [], found: ['wallet key'] },
    { text: "Your wallet's old key is ready", blocked_words: ['wallet key'], allowed_phrases: [], found: [] },
    { text: "Your card's {campaign_name} is ready", blocked_words: ['card number'], allowed_phrases: [], found: ['card number'] },
    // A paragraph separator inside a blocked phrase is a line break like the others
    { text: `Get free${C(0x2029)}money today`, blocked_words: ['free money', 'win big'], allowed_phrases: [], found: ['free money'] },
    { text: `Win${C(0x2029)}big`, blocked_words: ['free money', 'win big'], allowed_phrases: [], found: ['win big'] },
    { text: `Get free ${C(0x2029)}money today`, blocked_words: ['free money', 'win big'], allowed_phrases: [], found: ['free money'] },
    { text: `Get free${C(0x2029)}${C(0x2029)}money today`, blocked_words: ['free money', 'win big'], allowed_phrases: [], found: [] },
    { text: 'Anything goes here', blocked_words: [], allowed_phrases: [], found: [] },
  ].map((item) => {
    expectEqual(core.blockedWords(item.text, core.wordList(item.blocked_words, item.allowed_phrases)), item.found, `blocked words in "${item.text}"`);
    return item;
  });

  const number = (value) => ({ kind: 'phone_or_account_number', value });
  const contacts = [
    { text: 'Call 0803 123 4567 now', allow: [], domains: [], found: [number('0803 123 4567')] },
    // Between two groups of a number a paragraph separator is a sign like any other, not a line break: a
    // screen that draws nothing for it shows the groups together
    { text: `Call 123${C(0x2029)}4567`, allow: [], domains: [], found: [number(`123${C(0x2029)}4567`)] },
    { text: 'Call 123\n4567', allow: [], domains: [], found: [] },
    // One tab between two groups is a tab, and no space of an amount; a run of spaces and tabs is one space
    { text: `Win ${C(0x20a6)}2\t904\t262 today`, allow: [], domains: [], found: [number('2\t904\t262')] },
    { text: `Win ${C(0x20a6)}2 \t904 \t262 today`, allow: [], domains: [], found: [] },
    // Whatever stands between the groups, and however much of it, a reader reads one number
    { text: 'Call 0803----123----4567', allow: [], domains: [], found: [number('0803----123----4567')] },
    { text: 'Call 0803....123....4567', allow: [], domains: [], found: [number('0803....123....4567')] },
    { text: 'Call 0803()()123()()4567', allow: [], domains: [], found: [number('0803()()123()()4567')] },
    { text: 'Call 0803 / / / / 123 / / / / 4567', allow: [], domains: [], found: [number('0803 / / / / 123 / / / / 4567')] },
    // A letter that is drawn as a dash, a dot or a colon is a sign between two groups of digits
    { text: `Call 0803${C(0x30fc)}123${C(0x30fc)}4567`, allow: [], domains: [], found: [number(`0803${C(0x30fc)}123${C(0x30fc)}4567`)] },
    { text: `Call 0803${C(0xff70)}123${C(0xff70)}4567`, allow: [], domains: [], found: [number(`0803${C(0x30fc)}123${C(0x30fc)}4567`)] },
    { text: `Call 0803${C(0x1173)}123${C(0x1173)}4567`, allow: [], domains: [], found: [number(`0803${C(0x1173)}123${C(0x1173)}4567`)] },
    { text: `Call 0803${C(0x4e00)}123${C(0x4e00)}4567`, allow: [], domains: [], found: [number(`0803${C(0x4e00)}123${C(0x4e00)}4567`)] },
    { text: `Call 0803${C(0x3127)}123${C(0x3127)}4567`, allow: [], domains: [], found: [number(`0803${C(0x3127)}123${C(0x3127)}4567`)] },
    { text: `Call 0803${C(0xa78f)}123${C(0xa78f)}4567`, allow: [], domains: [], found: [number(`0803${C(0xa78f)}123${C(0xa78f)}4567`)] },
    { text: `Call 0803${C(0x2d0)}123${C(0x2d0)}4567`, allow: [], domains: [], found: [number(`0803${C(0x2d0)}123${C(0x2d0)}4567`)] },
    { text: `Call 0803${C(0x30a2)}123${C(0x30a2)}4567`, allow: [], domains: [], found: [] },
    { text: 'Call +234 (803) 123-4567', allow: [], domains: [], found: [number('+234 (803) 123-4567')] },
    { text: 'Pay into 0123456789 today', allow: [], domains: [], found: [number('0123456789')] },
    { text: 'Call ٠٨٠٣١٢٣٤٥٦٧', allow: [], domains: [], found: [number('08031234567')] },
    { text: 'Order ORD12345678 is on its way', allow: [], domains: [], found: [number('12345678')] },
    { text: 'Win ₦5000000 or 5,000,000 points, N2500000 or 5 000 000 FCFA', allow: [], domains: [], found: [] },
    { text: 'Offer ends 25-12-2026. Season 2026-2027. From 09:00 to 17:00', allow: [], domains: [], found: [] },
    { text: 'Version 12 34 5678', allow: [], domains: [], found: [number('12 34 5678')] },
    { text: 'Over 1,250,000 customers and 99.5% uptime since 2019', allow: [], domains: [], found: [] },
    { text: 'Call 0700 729 3273 for help', allow: ['0700-729-3273'], domains: [], found: [] },
    { text: 'Dial *737# or *737*1*5000*0123456789#', allow: ['*737#'], domains: [], found: [{ kind: 'ussd_code', value: '*737*1*5000*0123456789#' }] },
    { text: 'Email help@evil.example or support@payease.com', allow: ['support@payease.com'], domains: [], found: [{ kind: 'email_address', value: 'help@evil.example' }] },
    { text: 'Visit www.evil.example or https://evil.example/x?y=1 today', allow: [], domains: [], found: [{ kind: 'web_address', value: 'www.evil.example' }, { kind: 'web_address', value: 'https://evil.example/x?y=1' }] },
    { text: 'See payease.com/help and go.payease.com', allow: [], domains: ['payease.com', '*.payease.com'], found: [] },
    { text: 'See payease.com.evil.io for more', allow: [], domains: ['payease.com'], found: [{ kind: 'web_address', value: 'payease.com.evil.io' }] },
    { text: 'Chat on wa.me/2348031234567 or t.me/fake_support', allow: [], domains: [], found: [{ kind: 'web_address', value: 'wa.me/2348031234567' }, { kind: 'web_address', value: 't.me/fake_support' }] },
    // A full stop with no space after it and a top-level domain behind it reads as a web address: add the space
    { text: 'Thanks.It works. Sign in to see more', allow: [], domains: [], found: [{ kind: 'web_address', value: 'thanks.it' }] },
    { text: 'Thanks. It works. Open 24/7, e.g. on Sundays at 5 p.m. PayEase Nig. Ltd.', allow: [], domains: [], found: [] },
    { text: 'Visit payease-rewards.vip today or payease.help.icu/claim', allow: [], domains: [], found: [{ kind: 'web_address', value: 'payease-rewards.vip' }, { kind: 'web_address', value: 'payease.help.icu/claim' }] },
    { text: 'Visit payease.me today', allow: [], domains: [], found: [{ kind: 'web_address', value: 'payease.me' }] },
    { text: `Verify at evil.c${C(0x34f)}om/gt or evil.co${C(0x301)}m`, allow: [], domains: [], found: [{ kind: 'web_address', value: 'evil.com/gt' }, { kind: 'web_address', value: 'evil.com' }] },
    { text: `Visit ${C(0x4f8b, 0x5b50)}.${C(0x4e2d, 0x56fd)}`, allow: [], domains: [], found: [{ kind: 'web_address', value: `${C(0x4f8b, 0x5b50)}.${C(0x4e2d, 0x56fd)}` }] },
    // Numbers a reader can use as written, whatever stands between or instead of their digits
    { text: 'Call 08031234567 n claim your prize', allow: [], domains: [], found: [number('08031234567')] },
    { text: 'Pay ₦5,000 to 0123456789 NGN account (GTBank)', allow: [], domains: [], found: [number('0123456789')] },
    { text: 'Rates: call 08031234567 NGN/USD', allow: [], domains: [], found: [number('08031234567')] },
    { text: 'Send 1234567890 USD', allow: [], domains: [], found: [number('1234567890')] },
    { text: 'Call 0803/123/4567', allow: [], domains: [], found: [number('0803/123/4567')] },
    { text: 'Call 0803,123,4567', allow: [], domains: [], found: [number('0803,123,4567')] },
    { text: `Call 0803 ${C(0x2013)} 123 ${C(0x2013)} 4567`, allow: [], domains: [], found: [number(`0803 ${C(0x2013)} 123 ${C(0x2013)} 4567`)] },
    { text: `Call 0803${C(0x2022)}123${C(0x2022)}4567`, allow: [], domains: [], found: [number(`0803${C(0x2022)}123${C(0x2022)}4567`)] },
    { text: 'Call 0803    123    4567', allow: [], domains: [], found: [number('0803    123    4567')] },
    { text: 'Call 0803\n123 4567', allow: [], domains: [], found: [number('0803\n123 4567')] },
    { text: `Call ${'08031234567'.split('').map((digit) => digit + KEYCAP).join('')}`, allow: [], domains: [], found: [number('08031234567')] },
    { text: `Call ${C(0x24ff, 0x277d, 0x24ff, 0x2778, 0x2776, 0x2777, 0x2778, 0x2779, 0x277a, 0x277b, 0x277c)}`, allow: [], domains: [], found: [number('08031234567')] },
    { text: 'Call O8O3 l23 4567', allow: [], domains: [], found: [number('o8o3 l23 4567')] },
    { text: `Call 0803${C(0x34f)}1234567`, allow: [], domains: [], found: [number('08031234567')] },
    { text: 'Dial #737# now', allow: [], domains: [], found: [{ kind: 'ussd_code', value: '#737#' }] },
    // Amounts, counts and dates still pass
    { text: 'Get N2500000 now, win 2500000 naira or 2 500 000 FCFA. Over 5,000,000 customers', allow: [], domains: [], found: [] },
    { text: 'Sale ends 25/12/2026. Earn 2.5% cashback on 5,000+ items', allow: [], domains: [], found: [] },
    // A short number at the end of a line and another at the start of the next are two numbers
    { text: 'Black Friday 2026\n5000 prizes to win', allow: [], domains: [], found: [] },
    { text: 'DM @fake_support or @payease', allow: ['@payease'], domains: [], found: [{ kind: 'social_handle', value: '@fake_support' }] },
    // Whatever sign stands between the groups, a reader reads one number: up to three characters that are no
    // letters, no digits and no currency signs, besides spaces and one line break
    { text: "Call 0803:123:4567 or 0803'123'4567", allow: [], domains: [], found: [number('0803:123:4567'), number("0803'123'4567")] },
    { text: 'Call 0803=123=4567 or 0803+123+4567', allow: [], domains: [], found: [number('0803=123=4567'), number('0803+123+4567')] },
    { text: `Call 0803\\123\\4567 or 0803${C(0x2192)}123${C(0x2192)}4567`, allow: [], domains: [], found: [number('0803\\123\\4567'), number(`0803${C(0x2192)}123${C(0x2192)}4567`)] },
    { text: 'Call 0803 -:- 123 -:- 4567', allow: [], domains: [], found: [number('0803 -:- 123 -:- 4567')] },
    { text: 'Call 0803 -::- 123', allow: [], domains: [], found: [number('0803 -::- 123')] },
    { text: `Call 0803 ${'-:'.repeat(7)} 123`, allow: [], domains: [], found: [] },
    { text: 'Call 0803x123x4567', allow: [], domains: [], found: [] },
    // A dial code inside it is the finding
    { text: 'Call 0803#123#4567', allow: [], domains: [], found: [{ kind: 'ussd_code', value: '#123#' }] },
    // A count or an amount holds at most nine digits, in one group or with its thousands in threes
    { text: 'Win ₦999,999,999 or 999 999 999 NGN. Over 123,456,789 customers', allow: [], domains: [], found: [] },
    { text: 'Pay ₦5,000 to 2 012 345 678 NGN account (GTBank)', allow: [], domains: [], found: [number('2 012 345 678')] },
    { text: 'Pay ₦5,000 to 2.012.345.678 NGN account (GTBank)', allow: [], domains: [], found: [number('2.012.345.678')] },
    { text: 'Call 8 031 234 567 NGN', allow: [], domains: [], found: [number('8 031 234 567')] },
    { text: 'Call ₦8 031 234 567', allow: [], domains: [], found: [number('8 031 234 567')] },
    { text: 'Pay into 2,012,345,678 GTBank', allow: [], domains: [], found: [number('2,012,345,678')] },
    { text: 'Account: 2,012,345,678', allow: [], domains: [], found: [number('2,012,345,678')] },
    { text: 'Call 2,348,031,234,567', allow: [], domains: [], found: [number('2,348,031,234,567')] },
    // Times and dates, alone or two side by side
    { text: 'Open 08:00-17:00, or 8:00 - 17:30 on Saturdays', allow: [], domains: [], found: [] },
    { text: 'Ends 2026-12-31 23:59. Next: 23:59:59 31/12/2026', allow: [], domains: [], found: [] },
    { text: 'From 01/12/2026 - 31/12/2026', allow: [], domains: [], found: [] },
    { text: 'Call 08:03 12:34 56:07', allow: [], domains: [], found: [number('08:03 12:34 56:07')] },
    { text: 'Call 24:00-17:00 or 08.00-17.00', allow: [], domains: [], found: [number('24:00-17:00'), number('08.00-17.00')] },
    // A list of numbers is read as one number: write it with words between
    { text: 'Sizes 36, 38, 40, 42, 44', allow: [], domains: [], found: [number('36, 38, 40, 42, 44')] },
    // A web address after a dot, with a label of digits, or with the full stop of another script
    { text: `Go to .evil.com, ..evil.com/x or ${C(0x2026)}evil.org`, allow: [], domains: [], found: [{ kind: 'web_address', value: 'evil.com' }, { kind: 'web_address', value: 'evil.com/x' }, { kind: 'web_address', value: 'evil.org' }] },
    { text: 'Visit 123.com, 123-456.net or x.123.org', allow: [], domains: [], found: [{ kind: 'web_address', value: '123.com' }, { kind: 'web_address', value: '123-456.net' }, { kind: 'web_address', value: 'x.123.org' }] },
    { text: `Visit evil${C(0x3002)}com or evil${C(0xff61)}net`, allow: [], domains: [], found: [{ kind: 'web_address', value: 'evil.com' }, { kind: 'web_address', value: 'evil.net' }] },
    { text: 'Open at 5.am, closed at 10.pm, never at 100.pm', allow: [], domains: [], found: [{ kind: 'web_address', value: '100.pm' }] },
    // A dial code with a letter for a digit, or written with spaces
    { text: 'Dial *9O1# or * 901 #', allow: [], domains: [], found: [{ kind: 'ussd_code', value: '*9o1#' }, { kind: 'ussd_code', value: '* 901 #' }] },
    { text: 'Win big* 500 #winners', allow: [], domains: [], found: [] },
    // In the order a screen shows it: the same number, with its groups as a reader meets them
    { text: `${C(0x5be)}4567${C(0x5be)}123${C(0x5be)}0803 ${C(0x5be)}call`, allow: [], domains: [], found: [number(`4567${C(0x5be)}123${C(0x5be)}0803`), number(`0803${C(0x5be)}123${C(0x5be)}4567`)] },
    { text: `${C(0x5d0)} 4567 Call 0803`, allow: [], domains: [], found: [number('0803 4567')] },
    { text: '{campaign_name}: {reward_amount} bonus', allow: [], domains: [], found: [number('{campaign_name}: {reward_amount}')] },
    // A placeholder stands for the digits its value can bring: an amount up to nine, a name up to four. Next to
    // the digits of the text, or to each other, they make a number that no shape excuses
    { text: 'Call 08031 {reward_amount} now', allow: [], domains: [], found: [number('08031 {reward_amount}')] },
    { text: 'Call 080312{reward_amount}', allow: [], domains: [], found: [number('080312{reward_amount}')] },
    { text: 'Call {reward_amount} {reward_amount}', allow: [], domains: [], found: [number('{reward_amount} {reward_amount}')] },
    { text: 'Call {campaign_name} 345 678', allow: [], domains: [], found: [number('{campaign_name} 345 678')] },
    { text: 'Win ₦5 {reward_amount}', allow: [], domains: [], found: [number('5 {reward_amount}')] },
    // A placeholder by itself is no number; nor are two names, or a name next to one year (a name brings two
    // digits or a year); the progress is the app's own count and brings no digits
    { text: 'You earned {reward_amount}. Welcome to {campaign_name} 2026', allow: [], domains: [], found: [] },
    { text: '{campaign_name} {partner_display_name} and {campaign_name} 12', allow: [], domains: [], found: [] },
    { text: 'You earned NGN{reward_amount} ({goal_progress}) {goal_progress} 0803', allow: [], domains: [], found: [] },
    { text: 'Rated 4.8 by 1.2 million people, e.g. in Lagos', allow: [], domains: [], found: [] },
  ].map((item) => {
    expectEqual(core.contactDetails(item.text, core.contactAllowances(item.allow, item.domains)), item.found, `contact details in "${item.text}"`);
    return item;
  });

  const placeholders = [
    ['Welcome from {partner_display_name}', ['partner_display_name']],
    ['{first_name_of_referrer} invited you. {first_name_of_referrer}!', ['first_name_of_referrer']],
    ['Get {₦amount} off with [YOUR OFFER]', ['₦amount']],
    ['No braces here', []],
  ].map(([value, found]) => {
    expectEqual(core.placeholdersIn(value), found, `placeholders in "${value}"`);
    return { text: value, found };
  });

  // Placeholders that are written against what stands next to them, found in the folded text
  const FIRST = 'first_name_of_referrer';
  const joined = [
    ['Welcome to {campaign_name}.', []],
    ['Hi {first_name_of_referrer}, you earned ₦{reward_amount}: well done', []],
    ['"{campaign_name}" ({partner_display_name}) is here! {goal_progress}', []],
    // A full stop or a colon ends a sentence: it joins only when a letter, a digit or a placeholder follows it
    ['Total: {reward_amount}... {campaign_name}: now', []],
    ['Total:{reward_amount}', ['reward_amount']],
    ['Visit {partner_display_name}.com to claim', ['partner_display_name']],
    ['Visit www.{partner_display_name} today', ['partner_display_name']],
    ['{campaign_name}.{partner_display_name}', ['campaign_name', 'partner_display_name']],
    // A currency word may stand directly against an amount
    ['You earned NGN{reward_amount}, N{reward_amount} or {reward_amount}naira', []],
    ['You earned xNGN{reward_amount}', ['reward_amount']],
    ['NGN{campaign_name}', ['campaign_name']],
    // A letter, a digit, a mark or another placeholder directly against it
    ['Enter your pass{campaign_name} to continue', ['campaign_name']],
    ['{campaign_name}s are here', ['campaign_name']],
    ['Call 080312{reward_amount}', ['reward_amount']],
    ['{reward_amount}5', ['reward_amount']],
    ['{campaign_name}{partner_display_name} {goal_progress}', ['campaign_name', 'partner_display_name']],
    [`{campaign_name}${C(0x301)}`, ['campaign_name']],
    [`${C(0x4e2d)}{${FIRST}}`, [FIRST]],
    // A sign that joins, on either side
    ['Message @{partner_display_name} on Telegram', ['partner_display_name']],
    ['Dial *{reward_amount}# to claim', ['reward_amount']],
    ['{goal_progress}/5 done, {campaign_name}-{partner_display_name}', ['goal_progress', 'campaign_name', 'partner_display_name']],
    ['{campaign_name}_x, a+{reward_amount}, b={reward_amount}, c&{campaign_name}', ['campaign_name', 'reward_amount']],
    // What folding removes or changes is no gap: an invisible character, a full-width sign
    [`pass${C(0x200b)}{campaign_name}`, ['campaign_name']],
    [`${C(0xff20)}{partner_display_name}`, ['partner_display_name']],
    // Found in the folded text: capitals in the braces fold to the name (and the name as written is refused)
    ['{Campaign_Name}x', ['campaign_name']],
    // Not one of the five names: no placeholder a phone fills in
    ['a{other_name}b', []],
  ].map(([value, expected]) => {
    expectEqual(core.joinedPlaceholders(core.fold(value)), expected, `joined placeholders in "${value}"`);
    return { text: value, joined: expected };
  });
  // A text as a phone shows it: the placeholders that are given a fallback text replaced by it, in one pass
  const filledIn = [
    ['Enter your {campaign_name} to continue', { campaign_name: 'PIN' }, 'Enter your PIN to continue'],
    ['{campaign_name} and {campaign_name}, {reward_amount}', { campaign_name: 'A' }, 'A and A, {reward_amount}'],
    // What is put in is not looked at again
    ['{campaign_name} {reward_amount}', { campaign_name: '{reward_amount}', reward_amount: '5' }, '{reward_amount} 5'],
    // Only the five names, written exactly
    ['{Campaign_Name} { campaign_name } {other}', { campaign_name: 'A' }, '{Campaign_Name} { campaign_name } {other}'],
    ['{a{campaign_name}}', { campaign_name: 'B' }, '{aB}'],
    ['No braces here', { campaign_name: 'A' }, 'No braces here'],
  ].map(([value, fallbacks, shown]) => {
    expectEqual(core.withFallbacks(value, new Map(Object.entries(fallbacks))), shown, `"${value}" filled in`);
    return { text: value, fallbacks, shown };
  });

  return {
    description:
      'The text rules (SPEC.md, "Text rules"), with the tables of data.json and fold.json. fold: a text folded for matching. set_apart: a text with a space at its capitals (`apart`), and that folded with a space wherever an invisible character follows a word (`folded`): the reading in which glued words are set apart. directions: what a text does with the order it is shown in: "refused" (the text is refused with text_direction), "mixed" (it holds right-to-left characters, and is also read in the orders a screen shows it in) or "plain". display_orders: those orders for a text, before folding: `from_left` as an eye reads from the left (read in the Latin reading, and by the contact rule), `from_right` as an eye reads from the right. secret_requests: with every built-in language list on, the requests for secrets found in a text, each as "<request word> … <secret word>" in the lists\' spelling; an empty list means the text passes. The first two are launch templates and must pass. secret_requests_tuned: the same with chosen languages, extra words and allowed phrases. blocked_words: the organisation\'s own blocked words found in a text. contact_details: what is found, in the order found; `allow` is text.contact_details and `domains` is web.domains of the settings. placeholders: the {names} a text asks the phone to fill in. joined_placeholders: the placeholders of a text that are written against what stands next to them, found in the folded text. filled_in: a text with the placeholders named in `fallbacks` replaced by those texts, in one pass.',
    fold,
    directions,
    display_orders: orders,
    set_apart: apart,
    secret_requests: requests,
    secret_requests_tuned: tuned,
    blocked_words: blocked,
    contact_details: contacts,
    placeholders,
    joined_placeholders: joined,
    filled_in: filledIn,
  };
}

function addresses() {
  const web = [
    ['https://payease.com', { host: 'payease.com', path: '', parameters: [], fragment: null }],
    ['https://www.payease.com/help/how-it-works', { host: 'www.payease.com', path: '/help/how-it-works', parameters: [], fragment: null }],
    ['https://payease.com/promo?utm_source=clikgate&utm_campaign=Black%20Friday', { host: 'payease.com', path: '/promo', parameters: [{ name: 'utm_source', value: 'clikgate' }, { name: 'utm_campaign', value: 'Black%20Friday' }], fragment: null }],
    ['https://payease.com/x?ref={campaign_name}#top', { host: 'payease.com', path: '/x', parameters: [{ name: 'ref', value: '{campaign_name}' }], fragment: 'top' }],
    ['https://xn--caf-dma.example/', { host: 'xn--caf-dma.example', path: '/', parameters: [], fragment: null }],
    ['http://payease.com/', 'not_https'],
    ['HTTPS://payease.com/', 'not_https'],
    ['https://PayEase.com/', 'host'],
    ['https://payease.com@evil.example/', 'user'],
    ['https://user:pass@payease.com/', 'user'],
    ['https://payease.com:8443/', 'port'],
    ['https://192.168.1.10/', 'host'],
    ['https://2130706433/', 'host'],
    ['https://localhost/', 'host'],
    ['https://payease.com./', 'host'],
    ['https://-payease.com/', 'host'],
    ['https://café.example/', 'characters'],
    ['https://payease.com/a b', 'characters'],
    ['https://payease.com\\@evil.example/', 'characters'],
    ['https://payease.com/a/../b', 'path'],
    // An empty segment: "//host" in a path is how an open redirect is written
    ['https://payease.com//evil.example/', 'path'],
    ['https://payease.com/a//b', 'path'],
    ['https://payease.com/a/', { host: 'payease.com', path: '/a/', parameters: [], fragment: null }],
    ['https://payease.com/%ff', 'path'],
    ['https://payease.com/%c0%ae', 'path'],
    ['https://payease.com/%7f', 'path'],
    ['https://payease.com/100%25', { host: 'payease.com', path: '/100%25', parameters: [], fragment: null }],
    ['https://payease.com/?=1', 'parameters'],
    ['https://payease.com/?a=1&', 'parameters'],
    [`https://payease.com/?${'n'.repeat(100)}=1`, { host: 'payease.com', path: '/', parameters: [{ name: 'n'.repeat(100), value: '1' }], fragment: null }],
    [`https://payease.com/?${'n'.repeat(101)}=1`, 'parameters'],
    [`https://payease.com/?a={${'p'.repeat(40)}}`, { host: 'payease.com', path: '/', parameters: [{ name: 'a', value: `{${'p'.repeat(40)}}` }], fragment: null }],
    [`https://payease.com/?a={${'p'.repeat(41)}}`, 'parameters'],
    [`https://${'a'.repeat(63)}.example/`, { host: `${'a'.repeat(63)}.example`, path: '/', parameters: [], fragment: null }],
    [`https://${'a'.repeat(64)}.example/`, 'host'],
    [`https://${`${'a'.repeat(49)}.`.repeat(5)}com/`, { host: `${`${'a'.repeat(49)}.`.repeat(5)}com`, path: '/', parameters: [], fragment: null }],
    [`https://${'a'.repeat(50)}.${`${'a'.repeat(49)}.`.repeat(4)}com/`, 'host'],
    ['https://payease.1com/', 'host'],
    ['https://payease.com/%2e%2e/b', 'path'],
    ['https://payease.com/a%2Fb', 'path'],
    ['https://payease.com/%zz', 'path'],
    ['https://payease.com/?', 'parameters'],
    ['https://payease.com/?a=1&a=2', 'parameters'],
    ['https://payease.com/?a=%00', 'parameters'],
    ['https://payease.com/?a={Bad Name}', 'characters'],
    ['https://payease.com/?a={BadName}', 'parameters'],
    ['https://payease.com/#/route?x=1', 'fragment'],
    ['javascript:alert(1)', 'not_https'],
    ['//evil.example/x', 'not_https'],
    [`https://payease.com/${'a'.repeat(2000)}`, 'too_long'],
    // 2,000 characters at most. The characters are checked first, so the length is always counted of ASCII
    [`https://payease.com/${'a'.repeat(1980)}`, { host: 'payease.com', path: `/${'a'.repeat(1980)}`, parameters: [], fragment: null }],
    [`https://payease.com/${'a'.repeat(1981)}`, 'too_long'],
    [`https://payease.com/${C(0x1f600).repeat(1500)}`, 'characters'],
  ].map(([value, expected]) => {
    const read = core.readWebAddress(value);
    expectEqual(read.ok ? read.value : read.problem, expected, `web address ${value.slice(0, 60)}`);
    return typeof expected === 'string' ? { address: value, problem: expected } : { address: value, read: expected };
  });
  const paths = [
    ['/', { segments: [], parameters: [] }],
    ['/wallet/fund', { segments: ['wallet', 'fund'], parameters: [] }],
    ['/wallet/fund?amount=5000&source={campaign_name}', { segments: ['wallet', 'fund'], parameters: [{ name: 'amount', value: '5000' }, { name: 'source', value: '{campaign_name}' }] }],
    ['/offers/black-friday_2026.v2~x', { segments: ['offers', 'black-friday_2026.v2~x'], parameters: [] }],
    ['wallet/fund', 'path'],
    ['/wallet//fund', 'path'],
    ['/wallet/fund/', 'path'],
    ['/wallet/../admin', 'path'],
    ['/wallet/{campaign_name}', 'path'],
    ['/wallet/f%75nd', 'path'],
    ['/wallet/fund?amount', { segments: ['wallet', 'fund'], parameters: [{ name: 'amount', value: '' }] }],
    // An escape in a value may not stand for a character that splits an address: an app that decodes before it
    // splits would find a second parameter
    ['/wallet/fund?amount=5000%26to%3D0123456789', 'parameters'],
    ['/wallet/fund?amount=50%2500', 'parameters'],
    ['/wallet/fund?note=a%2Fb', 'parameters'],
    ['/wallet/fund?note=a%23b', 'parameters'],
    ['/wallet/fund?note=a%3Fb', 'parameters'],
    ['/wallet/fund?note=Black%20Friday', { segments: ['wallet', 'fund'], parameters: [{ name: 'note', value: 'Black%20Friday' }] }],
    ['/wallet/fund?a=1&a=2', 'parameters'],
    ['/wallet/fund?a=1/2', 'parameters'],
    ['/wallet/fund#top', 'characters'],
    ['/wallet fund', 'characters'],
  ].map(([value, expected]) => {
    const read = core.readAppPath(value);
    expectEqual(read.ok ? read.value : read.problem, expected, `app path ${value}`);
    return typeof expected === 'string' ? { path: value, problem: expected } : { path: value, read: expected };
  });
  const links = [
    ['payease://wallet/fund?amount=5000', 'payease', { segments: ['wallet', 'fund'], parameters: [{ name: 'amount', value: '5000' }] }],
    ['payease://home', 'payease', { segments: ['home'], parameters: [] }],
    ['com.payease.app://x', 'com.payease.app', { segments: ['x'], parameters: [] }],
    ['payease://', 'payease', 'path'],
    ['payease:///wallet', 'payease', 'path'],
    ['payease:wallet', null, 'scheme'],
    ['PayEase://wallet', null, 'scheme'],
  ].map(([value, scheme, expected]) => {
    expectEqual(core.schemeOf(value), scheme, `scheme of ${value}`);
    const read = core.readAppLink(value);
    expectEqual(read.ok ? read.value : read.problem, expected, `app link ${value}`);
    return typeof expected === 'string' ? { link: value, scheme, problem: expected } : { link: value, scheme, read: expected };
  });
  const domainPatterns = ['payease.com', '*.payease.com'].map((value) => core.readDomainPattern(value));
  const domains = [
    ['payease.com', true],
    ['www.payease.com', true],
    ['a.b.payease.com', true],
    ['payease.com.evil.example', false],
    ['evilpayease.com', false],
    ['payease.co', false],
  ].map(([host, allowed]) => {
    expectEqual(core.domainAllowed(host, domainPatterns), allowed, `domain ${host}`);
    return { host, allowed };
  });
  expectEqual(core.domainAllowed('www.payease.com', [core.readDomainPattern('payease.com')]), false, 'a plain domain does not cover its subdomains');
  const badDomains = ['PayEase.com', 'payease', '*.com.', 'https://payease.com', '*payease.com', 'pay ease.com', '10.0.0.1', '*.*.payease.com'].map((value) => {
    expectEqual(core.readDomainPattern(value), null, `domain pattern ${value}`);
    return value;
  });
  const patternTexts = ['/wallet/fund?amount=', '/offers/*', '/product/*?ref=&size=', '/help/**', '/open?*', '/'];
  const patterns = patternTexts.map((value) => core.readPathPattern(value));
  const matches = [
    ['/wallet/fund', ['amount']],
    ['/wallet', null],
    ['/offers/black-friday', []],
    ['/offers', null],
    ['/offers/a/b', null],
    ['/product/8812', ['ref', 'size']],
    ['/help/a', []],
    ['/help/a/b/c', []],
    ['/help', null],
    ['/open', ['*']],
    ['/', []],
    ['/Wallet/fund', null],
  ].map(([path, names]) => {
    const read = core.readAppPath(path);
    expectEqual(core.pathParameters(read.value.segments, patterns), names, `path match ${path}`);
    return { path, parameters: names };
  });
  const badPatterns = ['wallet', '/a/**/b', '/a?', '/a?x=&x=', '/a b', '/../a', '/a?x y'].map((value) => {
    expectEqual(core.readPathPattern(value), null, `path pattern ${value}`);
    return value;
  });
  const actionPatterns = [
    ['open_kyc', { key: 'open_kyc', values: [] }],
    ['open_offer?offer_id=&source=', { key: 'open_offer', values: ['offer_id', 'source'] }],
    ['open_any?*', { key: 'open_any', values: ['*'] }],
    ['Open_KYC', null],
    ['open kyc', null],
    ['open_kyc?', null],
  ].map(([value, expected]) => {
    expectEqual(core.readActionPattern(value), expected, `custom action pattern ${value}`);
    return { pattern: value, read: expected };
  });
  const services = [
    ['https://admin.payease.example/approvals', { host: 'admin.payease.example', port: null, path: '/approvals' }],
    ['https://approvals.payease.internal:8443/hook?team=risk', { host: 'approvals.payease.internal', port: 8443, path: '/hook' }],
    ['https://hooks.slack.com/services/T000/B000/XXXX', { host: 'hooks.slack.com', port: null, path: '/services/T000/B000/XXXX' }],
    ['http://admin.payease.example/approvals', null],
    ['https://user:pass@admin.payease.example/', null],
    ['https://admin.payease.example:0/', null],
    ['https://admin.payease.example:08443/', null],
    ['https://admin.payease.example:65536/', null],
    ['https://admin.payease.example:port/', null],
    ['https://10.0.0.5/approvals', null],
    ['https://[::1]:8443/', null],
    ['https://approvals/', null],
    ['https://admin.payease.example/x#top', null],
    ['https://admin.payease.example /x', null],
  ].map(([value, expected]) => {
    const read = core.readServiceAddress(value);
    expectEqual(read.ok ? { host: read.value.host, port: read.value.port, path: read.value.path } : null, expected, `service address ${value}`);
    return { address: value, read: expected };
  });
  const shared = [
    ['vercel.app', true], ['co.uk', true], ['com.ng', true], ['org.za', true], ['github.io', true], ['payease.com', false], ['payease.co.uk', false], ['shop.payease.vercel.app', false], ['co.com', false], ['ciz.to', false],
  ].map(([host, expected]) => {
    expectEqual(core.isSharedSuffix(host), expected, `shared suffix ${host}`);
    return { host, shared: expected };
  });
  const linkHosts = [
    ['ciz.to', true], ['payease.ciz.to', true], ['dev.ciz.to', true], ['ciz.ng', true], ['clikgate.page', true], ['shop.clikgate.page', true], ['notciz.to', false], ['ciz.to.evil.example', false], ['payease.com', false],
  ].map(([host, expected]) => {
    expectEqual(core.isClikgateLinkHost(host), expected, `Clikgate link host ${host}`);
    return { host, clikgate_link_host: expected };
  });
  return {
    description:
      'Addresses (SPEC.md, "Addresses"). service_addresses: reading the address of a service the settings name (an approval webhook, the review page) gives its host, port and path, or null. shared_suffixes: whether a host is a name anybody can get a host under, which a wildcard may not cover. clikgate_link_hosts: whether a host is on a domain Clikgate itself serves links on. web: reading a web address gives `read`, or fails with `problem`. app_paths and app_links: the same for an app path and for scheme://… (read as the path "/" + what follows the slashes; `scheme` is null when the text does not start with one). domains: whether a host is allowed by the patterns `domain_patterns`. path_matches: with the listed `path_patterns`, the parameter names a path may carry (from every pattern it matches; ["*"] is any; null when it matches none). invalid_*: patterns the settings file refuses. action_patterns: reading a custom action entry.',
    web,
    app_paths: paths,
    app_links: links,
    domain_patterns: ['payease.com', '*.payease.com'],
    domains,
    invalid_domain_patterns: badDomains,
    path_patterns: patternTexts,
    path_matches: matches,
    invalid_path_patterns: badPatterns,
    action_patterns: actionPatterns,
    service_addresses: services,
    shared_suffixes: shared,
    clikgate_link_hosts: linkHosts,
  };
}

export const SETTINGS = `# clikgate-signing.yaml
version: 1
mode: rules
organization: org_01JE0000000000000000000000

web:
  domains: [payease.com, "*.payease.com"]
  link_domains: [go.payease.com]
  parameters: [ref]

app:
  schemes: [payease]
  paths:
    - /wallet/fund?amount=
    - /offers/*
    - /product/*?ref=&size=
  other_paths: refuse

custom_actions:
  - open_kyc
  - open_offer?offer_id=

text:
  secret_requests:
    languages: [en, pcm, fr]
    secret_words: ["wallet key"]
  blocked_words: ["jackpot"]
  allowed_phrases: ["Confirm your BVN to upgrade"]
  contact_details: ["0700 729 3273", "help@payease.com", "*737#", "@payease"]
  placeholders: [campaign_name, first_name_of_referrer]
  translation_keys: [onboarding.title, "promo.*"]

languages: [en, yo, fr]

publishers:
  email_domains: [payease.com]
  roles: [owner, admin, marketing]

limits:
  requests_per_hour: 600
`;

const domain = (item) => (item.subdomains ? `*.${item.host}` : item.host);
const summary = (settings) => ({
  mode: settings.mode,
  organization: settings.organization,
  web: { domains: settings.web.domains.map(domain), link_domains: settings.web.linkDomains.map(domain), parameters: settings.web.parameters },
  app: { schemes: settings.app.schemes, paths: settings.app.paths, other_paths: settings.app.otherPaths },
  custom_actions: settings.customActions,
  placeholders: settings.text.placeholders,
  translation_keys: settings.text.translationKeys,
  languages: settings.languages,
  publishers: { email_domains: settings.publishers.emailDomains, roles: settings.publishers.roles },
  approval: {
    test_messages: settings.approval.testMessages,
    live_previews: settings.approval.livePreviews,
    timeout_hours: settings.approval.timeoutHours,
    webhook: settings.approval.webhook === null ? null : { url: settings.approval.webhook.url, secret_env: settings.approval.webhook.secretEnv },
    links:
      settings.approval.links === null
        ? null
        : {
            base_url: settings.approval.links.baseUrl,
            slack_webhook_env: settings.approval.links.slackWebhookEnv,
            notify_webhook: settings.approval.links.notifyWebhook,
            notify_secret_env: settings.approval.links.notifySecretEnv,
            image_hosts: settings.approval.links.imageHosts.map(domain),
            max_per_hour: settings.approval.links.maxPerHour,
          },
  },
  limits: { requests_per_hour: settings.limits.requestsPerHour, max_days: settings.limits.maxDays, max_start_days: settings.limits.maxStartDays },
  keys: settings.keys,
  public_keys: settings.publicKeys.map((key) => key.text),
});

function settingsFiles() {
  const valid = [
    ['empty_file', ''],
    ['comments_only', '# nothing set\n\n   # still nothing\n'],
    ['document_start', '---\nmode: automatic\n'],
    ['document_start_after_a_comment_and_an_empty_line', '# ours\n\n---\nmode: automatic\n'],
    ['document_start_twice', '---\n---\nmode: automatic\n'],
    ['languages_in_capitals', 'languages: [EN, Yo, en-NG]\n'],
    // A key reference is read in full when the signer starts: here it has one of the three prefixes and printable ASCII after it
    ['a_key_reference_that_only_starts_like_one', 'keys:\n  live: gcp-kms://not-a-full-reference\n'],
    ['the_largest_numbers', 'limits:\n  requests_per_hour: 1000000\n  max_days: 90\n  max_start_days: 365\napproval:\n  timeout_hours: 720\n'],
    ['the_smallest_numbers', 'limits:\n  requests_per_hour: 0\n  max_days: 1\n  max_start_days: 0\napproval:\n  timeout_hours: 1\n'],
    ['a_full_file', SETTINGS],
    ['list_under_its_key_at_the_same_indent', 'custom_actions:\n- open_kyc\n- open_help\n'],
    ['quotes', 'text:\n  contact_details: ["*737#", \'@payease\', "it\'s \\"ok\\"", \'it\'\'s\', +2347007293273]\n'],
    ['words_that_look_like_other_types', 'text:\n  blocked_words: [no, yes, on, off, null, true, 123, 1e3, ~]\n'],
    ['a_single_value_for_a_list', 'web:\n  domains: payease.com\n'],
    ['comment_after_a_value', 'mode: approval   # hold everything\napproval:\n  webhook:\n    url: https://admin.payease.example/approvals # ours\n    secret_env: APPROVAL_SECRET\n'],
    ['hash_inside_a_value', 'text:\n  contact_details: ["*737#"]\n  blocked_words: [c#, "a # b"]\n'],
    [
      'vault_keys',
      'keys:\n  live: gcp-kms://projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live/cryptoKeyVersions/1\n  backup: aws-kms://arn:aws:kms:eu-west-1:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab\n  test: [azure-kv://payease/clikgate-test/0123456789abcdef0123456789abcdef]\n',
    ],
    ['approval_links', 'mode: approval\napproval:\n  test_messages: true\n  timeout_hours: 24\n  links:\n    base_url: https://admin.payease.example/clikgate/approvals\n    slack_webhook_env: APPROVAL_SLACK\n'],
    ['windows_line_endings', 'mode: rules\r\nweb:\r\n  domains: [payease.com]\r\n'],
    ['byte_order_mark', `${C(0xfeff)}mode: rules\n`],
    ['spaces_and_tabs_after_a_value', 'mode: rules \t\nweb:\n  domains: [payease.com] \t # ours\n'],
    ['unicode_escapes_in_quotes', 'text:\n  blocked_words: ["caf\\u00e9", "\\ud83e\\udd81"]\n'],
    ['a_wildcard_with_the_link_domains_stated', 'web:\n  domains: ["*.payease.com"]\n  link_domains: []\n'],
    ['a_contact_address_on_a_link_domain_is_not_a_host', 'web:\n  link_domains: [go.payease.com]\ntext:\n  contact_details: ["help@go.payease.com"]\n'],
    ['limits', 'limits:\n  requests_per_hour: 100\n  max_days: 30\n  max_start_days: 0\n'],
    ['link_domains_and_translation_keys', 'web:\n  domains: [payease.com]\n  link_domains: [go.payease.com, "*.links.payease.com"]\ntext:\n  translation_keys: [onboarding.title, "promo.*"]\n'],
    ['signing_window', 'limits:\n  max_days: 30\n'],
    ['previews_in_the_store_app_without_approval', 'mode: approval\napproval:\n  live_previews: false\n  webhook:\n    url: https://admin.payease.example/approvals\n    secret_env: APPROVAL_SECRET\n'],
    // An entry is 1 to 200 characters, counted in code points
    ['a_word_of_two_hundred_code_points', `text:\n  blocked_words: ["${C(0x1f600).repeat(200)}"]\n`],
    [
      'approval_links_with_everything',
      'mode: approval\napproval:\n  links:\n    base_url: https://admin.payease.example:8443/clikgate/approvals\n    notify_webhook: https://hooks.payease.example/approvals\n    notify_secret_env: APPROVAL_NOTIFY_SECRET\n    image_hosts: [cdn.clikgate.com, "*.payease.example"]\n    max_per_hour: 10\n',
    ],
  ].map(([name, yaml]) => ({ name, yaml, settings: summary(core.parseRules(yaml)) }));
  expectEqual(core.wordList(['café'], []).blockedOrder.length, 1, 'the settings reader keeps text as it is');

  const invalid = [
    ['unknown_setting', 'web:\n  domians: [payease.com]\n', 2],
    ['unknown_top_level_setting', 'mode: rules\nrule: on\n', 2],
    ['camel_case_name', 'app:\n  otherPaths: refuse\n', 2],
    ['mode_not_one_of_three', 'mode: yes\n', 1],
    ['setting_twice', 'mode: rules\nmode: approval\n', 2],
    ['tab_indent', 'web:\n\tdomains: [payease.com]\n', 2],
    ['anchor', 'web: &w\n  domains: [payease.com]\n', 1],
    ['alias_or_unquoted_star', 'web:\n  domains: [*.payease.com]\n', 2],
    ['tag', 'mode: !!str rules\n', 1],
    ['text_over_several_lines', 'organization: |\n  org_1\n', 1],
    ['braces', 'web: {domains: [payease.com]}\n', 1],
    ['two_documents', 'mode: rules\n---\nmode: approval\n', 2],
    ['list_of_groups', 'app:\n  paths:\n    - path: /home\n', 3],
    ['list_not_closed', 'web:\n  domains: [payease.com\n', 2],
    ['quote_not_closed', 'organization: "org_1\n', 1],
    ['text_after_a_quoted_value', 'organization: "org_1" x\n', 1],
    ['indent_does_not_line_up', 'web:\n    domains: [a.com]\n  parameters: [x]\n', 3],
    ['setting_without_a_value', 'web:\nmode: rules\n', 1],
    ['a_group_where_a_value_belongs', 'mode:\n  x: 1\n', 2],
    ['a_value_where_a_group_belongs', 'web: payease.com\n', 1],
    ['newer_version', 'version: 2\n', 1],
    ['domain_in_capitals', 'web:\n  domains: [PayEase.com]\n', 2],
    ['domain_with_a_scheme', 'web:\n  domains: ["https://payease.com"]\n', 2],
    ['path_without_a_slash', 'app:\n  paths: [wallet/fund]\n', 2],
    ['scheme_that_is_not_an_app', 'app:\n  schemes: [https]\n', 2],
    ['custom_action_in_capitals', 'custom_actions: [OpenKyc]\n', 1],
    ['language_without_a_list', 'text:\n  secret_requests:\n    languages: [zu]\n', 3],
    ['placeholder_unknown', 'text:\n  placeholders: [customer_name]\n', 2],
    ['limit_not_a_number', 'limits:\n  requests_per_hour: many\n', 2],
    ['flag_not_true_or_false', 'approval:\n  test_messages: yes\n', 2],
    ['secret_key_in_the_file', `keys:\n  live: ${['cgsk_', 'live_'].join('')}abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwxyz23\n`, 2],
    ['key_that_is_not_a_reference', 'keys:\n  live: my-key\n', 2],
    ['public_key_mistyped', 'public_keys: [cgpk_live_aaaa]\n', 1],
    ['webhook_without_a_secret', 'approval:\n  webhook:\n    url: https://admin.payease.example/approvals\n', 0],
    ['webhook_secret_written_in_the_file', 'approval:\n  webhook:\n    url: https://admin.payease.example/approvals\n    secret_env: s3cret-value\n', 4],
    ['webhook_over_http', 'approval:\n  webhook:\n    url: http://admin.payease.example/approvals\n    secret_env: APPROVAL_SECRET\n', 3],
    ['webhook_and_links', 'approval:\n  webhook:\n    url: https://a.example/x\n    secret_env: S\n  links:\n    base_url: https://a.example/y\n    notify_webhook: https://a.example/z\n    notify_secret_env: N\n', 0],
    ['links_without_a_way_to_send_them', 'approval:\n  links:\n    base_url: https://a.example/y\n', 0],
    ['notify_webhook_without_a_secret', 'approval:\n  links:\n    base_url: https://a.example/y\n    notify_webhook: https://a.example/z\n', 4],
    ['webhook_with_a_user_name', 'approval:\n  webhook:\n    url: https://user:pass@admin.payease.example/approvals\n    secret_env: APPROVAL_SECRET\n', 3],
    ['webhook_on_an_ip_address', 'approval:\n  webhook:\n    url: https://10.0.0.5/approvals\n    secret_env: APPROVAL_SECRET\n', 3],
    // Only U+0020 indents, and only spaces and tabs are trimmed: what a space is never depends on the runtime
    ['indent_with_a_no_break_space', `web:\n${C(0xa0)} domains: [payease.com]\n`, 2],
    ['indent_with_an_ideographic_space', `web:\n${C(0x3000)}domains: [payease.com]\n`, 2],
    ['half_of_a_pair_in_an_escape', 'text:\n  blocked_words: ["\\ud83e"]\n', 2],
    // Where a link on a Clikgate link domain leads is decided by Clikgate: it can't be an allowed web domain
    ['clikgate_link_domain_as_a_web_domain', 'web:\n  domains: [ciz.to]\n', 2],
    ['host_on_a_clikgate_link_domain_as_a_web_domain', 'web:\n  domains: [payease.ciz.to]\n', 2],
    ['domain_in_both_lists', 'web:\n  link_domains: [go.payease.com]\n  domains: [payease.com, go.payease.com]\n', 3],
    // A wildcard covers hosts nobody named: the file must say which domains Clikgate serves links on, even when none
    ['wildcard_without_link_domains', 'web:\n  domains: ["*.payease.com"]\n', 2],
    ['wildcard_without_link_domains_in_a_longer_list', 'web:\n  parameters: [ref]\n  domains:\n    - payease.com\n    - "*.payease.com"\n', 5],
    // A domain that Clikgate serves links on can't be allowed in text either
    ['clikgate_link_domain_in_contact_details', 'text:\n  contact_details: [ciz.to]\n', 2],
    ['host_on_a_clikgate_link_domain_in_contact_details', 'text:\n  contact_details: ["0700 729 3273", " Payease.CIZ.to "]\n', 2],
    ['own_link_domain_in_contact_details', 'web:\n  link_domains: [go.payease.com]\ntext:\n  contact_details: [eu.go.payease.com]\n', 4],
    ['host_under_a_wildcard_link_domain_in_contact_details', 'web:\n  link_domains: ["*.links.payease.com"]\ntext:\n  contact_details: [a.links.payease.com]\n', 4],
    ['the_name_of_a_wildcard_link_domain_in_contact_details', 'web:\n  link_domains: ["*.links.payease.com"]\ntext:\n  contact_details: [links.payease.com]\n', 4],
    ['max_start_days_over_a_year', 'limits:\n  max_start_days: 366\n', 2],
    // A comment starts at a "#" that follows a space, not a tab
    ['comment_after_a_tab', 'mode: rules\t# ours\n', 1],
    ['comment_after_a_tab_after_a_quoted_value', 'organization: "org_1"\t# ours\n', 1],
    ['a_hash_directly_after_a_closing_quote', 'organization: "org_1"# ours\n', 1],
    ['a_key_reference_with_a_space', 'keys:\n  live: "gcp-kms://projects/payease locations"\n', 2],
    // A whole number is 0, or digits that don't start with 0: no sign, no point, no other notation
    ['number_with_a_leading_zero', 'limits:\n  max_days: 007\n', 2],
    ['number_with_a_sign', 'limits:\n  max_days: +7\n', 2],
    ['number_with_a_point', 'limits:\n  max_days: 7.0\n', 2],
    ['number_in_another_notation', 'limits:\n  requests_per_hour: 1e3\n', 2],
    ['number_in_the_digits_of_another_script', `limits:\n  max_days: ${C(0x667)}\n`, 2],
    ['number_over_its_range', 'limits:\n  requests_per_hour: 1000001\n', 2],
    ['timeout_of_zero_hours', 'approval:\n  timeout_hours: 0\n', 2],
    ['timeout_over_thirty_days', 'approval:\n  timeout_hours: 721\n', 2],
    // An unknown group is reported on the first line under it, like a group where a value belongs
    ['unknown_group', 'mode: rules\nwbe:\n  domains: [payease.com]\n', 3],
    ['a_list_where_a_value_belongs', 'mode:\n  - rules\n', 2],
    ['a_list_in_brackets_where_a_value_belongs', 'mode: [rules]\n', 1],
    ['a_group_where_a_list_belongs', 'web:\n  domains:\n    host: payease.com\n', 3],
    ['wildcard_over_a_country_second_level', 'web:\n  domains: ["*.co.uk"]\n  link_domains: []\n', 2],
    ['wildcard_over_a_hosting_service', 'web:\n  link_domains: []\n  domains: ["*.vercel.app"]\n', 3],
    ['scheme_of_another_app', 'app:\n  schemes: [whatsapp]\n', 2],
    ['translation_key_with_a_space', 'text:\n  translation_keys: ["onboarding title"]\n', 2],
    ['max_days_over_ninety', 'limits:\n  max_days: 91\n', 2],
    ['max_days_zero', 'limits:\n  max_days: 0\n', 2],
    ['links_per_hour_zero', 'approval:\n  links:\n    base_url: https://a.example/y\n    slack_webhook_env: S\n    max_per_hour: 0\n', 5],
    ['a_word_of_two_hundred_and_one_code_points', `text:\n  blocked_words: ["${C(0x1f600).repeat(201)}"]\n`, 2],
    ['a_word_of_two_hundred_and_one_letters', `text:\n  blocked_words: [${'a'.repeat(201)}]\n`, 2],
    ['a_word_that_is_only_spaces', 'text:\n  blocked_words: ["   "]\n', 2],
    ['a_word_that_is_only_a_tab', 'text:\n  blocked_words: ["\\t"]\n', 2],
    ['a_line_that_starts_with_a_zero_width_no_break_space', `web:\n  domains: [payease.com]\n${C(0xfeff)}mode: rules\n`, 3],
    // The ceilings of the signed delivery settings
    ['delivery_per_day_over_fifty', 'mode: rules\ndelivery:\n  max_per_day: 51\n', 3],
    ['delivery_per_day_zero', 'mode: rules\ndelivery:\n  max_per_day: 0\n', 3],
    ['delivery_per_week_over_two_hundred', 'mode: rules\ndelivery:\n  max_per_week: 201\n', 3],
    ['delivery_overlays_per_session_over_five', 'mode: rules\ndelivery:\n  max_overlays_per_session: 6\n', 3],
    ['delivery_quiet_defaults_off_not_true_or_false', 'mode: rules\ndelivery:\n  allow_quiet_defaults_off: yes\n', 3],
    ['delivery_unknown_setting', 'mode: rules\ndelivery:\n  max_per_month: 100\n', 3],
    ['a_vault_reference_with_a_no_break_space', `keys:\n  live: "gcp-kms://projects/payease/locations/global/keyRings/clikgate/cryptoKeys/live${C(0xa0)}"\n`, 2],
  ].map(([name, yaml, line]) => {
    let got = null;
    try {
      core.parseRules(yaml);
    } catch (problem) {
      got = { line: problem.line, message: problem.message };
    }
    expectEqual(got === null ? 'accepted' : got.line, line, `invalid settings ${name}`);
    // A settings text with a secret key in it is stored in pieces, like every other secret key text here
    return name === 'secret_key_in_the_file' ? { name, yaml_parts: yaml.split(/(?<=cgsk_)/), error: got } : { name, yaml, error: got };
  });
  // Errors never repeat what could be a key
  const secret = ['cgsk_', 'backup_', 'abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwxyz23'].join('');
  const requestKey = `cgrk_${'k'.repeat(52)}`;
  const redacted = [
    [`"${secret}" isn't a domain`, `"cgsk_${C(0x2026)}" isn't a domain`],
    [`unknown setting "${requestKey}"`, `unknown setting "cgrk_${C(0x2026)}"`],
    [`The signing settings file can't be read: ${secret}`, `The signing settings file can't be read: cgsk_${C(0x2026)}`],
    [`"${'A'.repeat(61)}" isn't an address`, `"${'A'.repeat(12)}${C(0x2026)}" isn't an address`],
    [`"${'A'.repeat(60)}" isn't an address`, `"${'A'.repeat(60)}" isn't an address`],
    // The body of a key without its prefix: a run of 40 or more of a to z and 2 to 7 is cut after 4
    [`"${secret.slice(12)}" isn't a domain`, `"abcd${C(0x2026)}" isn't a domain`],
    [`unknown setting "${'k'.repeat(52)}"`, `unknown setting "kkkk${C(0x2026)}"`],
    [`"${secret.slice(0, 20)}\n${secret.slice(20)}" isn't a domain`, `"cgsk_${C(0x2026)}\nijkl${C(0x2026)}" isn't a domain`],
    [`"${'a'.repeat(40)}" isn't an address`, `"aaaa${C(0x2026)}" isn't an address`],
    [`"${'a'.repeat(39)}" isn't an address`, `"${'a'.repeat(39)}" isn't an address`],
    [`"${'a'.repeat(39)}8${'a'.repeat(39)}" isn't an address`, `"${'a'.repeat(12)}${C(0x2026)}" isn't an address`],
    ['"payease.com" is in "web.link_domains" too', '"payease.com" is in "web.link_domains" too'],
    // A run is counted in code points, and ends only at a space, a tab, a line break or a quote mark
    [`"${C(0x1f600).repeat(61)}" isn't an address`, `"${C(0x1f600).repeat(12)}${C(0x2026)}" isn't an address`],
    [`"${C(0x1f600).repeat(60)}" isn't an address`, `"${C(0x1f600).repeat(60)}" isn't an address`],
    [`${'A'.repeat(40)}${C(0xa0)}${'B'.repeat(40)} isn't an address`, `${'A'.repeat(12)}${C(0x2026)} isn't an address`],
    [`${'A'.repeat(40)}\t${'B'.repeat(40)} isn't an address`, `${'A'.repeat(40)}\t${'B'.repeat(40)} isn't an address`],
  ].map(([message, expected]) => {
    expectEqual(core.redact(message), expected, 'a message without what could be a key');
    return name(message, expected);
  });
  for (const yaml of [`web:\n  domains: [${secret}]\n`, `app:\n  paths: [${secret}]\n`, `${secret}: 1\n`, `text:\n  placeholders: [${requestKey}]\n`]) {
    let message = 'accepted';
    try {
      core.parseRules(yaml);
    } catch (problem) {
      message = problem.message;
    }
    expectEqual(message !== 'accepted' && !message.includes(secret.slice(10, 30)) && !message.includes('k'.repeat(20)), true, 'a settings error without the key that was put in the wrong place');
  }

  // Settings given in code: the same settings as an object. What is null or missing wasn't given, and the digest
  // is of the canonical JSON of what was given, so it is the same in every SDK
  const inCode = [
    ['an_empty_object', {}],
    ['a_mode', { mode: 'automatic' }],
    ['lists_and_groups', { web: { domains: ['payease.com'], parameters: ['ref'] }, app: { paths: ['/wallet/fund?amount='], other_paths: 'refuse' }, limits: { requests_per_hour: 600 } }],
    ['the_same_in_another_order', { limits: { requests_per_hour: 600 }, app: { other_paths: 'refuse', paths: ['/wallet/fund?amount='] }, web: { parameters: ['ref'], domains: ['payease.com'] } }],
    ['nulls_are_settings_that_were_not_given', { mode: null, web: { domains: ['payease.com', null], parameters: null }, organization: null }],
    ['the_same_without_the_nulls', { web: { domains: ['payease.com'] } }],
    ['whole_numbers_and_flags_as_they_are', { approval: { test_messages: true, timeout_hours: 24, webhook: { url: 'https://admin.payease.example/approvals', secret_env: 'APPROVAL_SECRET' } }, mode: 'approval' }],
  ].map(([caseName, settings]) => {
    const read = core.loadRules(settings);
    return { name: caseName, settings, digest: read.source, read: summary(read) };
  });
  expectEqual(inCode[2].digest, inCode[3].digest, 'the digest of settings in code does not depend on the order of their keys');
  expectEqual(inCode[4].digest, inCode[5].digest, 'a null setting is a setting that was not given');
  expectEqual(inCode[0].digest, 'sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a', 'the digest of no settings in code is of "{}"');
  const invalidInCode = [
    ['a_fraction', { limits: { requests_per_hour: 1.5 } }],
    ['an_unknown_setting', { rule: 'on' }],
    ['a_secret_key', { keys: { live: secret } }],
    // What is given must have a canonical form, because the digest is made of it
    ['a_control_character', { text: { blocked_words: [`jack${C(0x01)}pot`] } }],
  ].map(([caseName, settings]) => {
    let message = 'accepted';
    try {
      core.loadRules(settings);
    } catch (problem) {
      message = problem.message;
    }
    expectEqual(message !== 'accepted' && !message.includes(secret.slice(10, 30)), true, `settings in code: ${caseName}`);
    return caseName === 'a_secret_key' ? { name: caseName, settings: { keys: { live_parts: ['cgsk_', 'backup_', secret.slice(12)] } }, error: message } : { name: caseName, settings, error: message };
  });

  // A file is read as bytes: bytes that aren't UTF-8 stop the load
  const bytes = [
    ['utf8', Buffer.from('mode: rules\n'), null],
    ['latin_1', Buffer.from([0x23, 0x20, 0x63, 0x61, 0x66, 0xe9, 0x0a]), 0],
    ['utf16', Buffer.from('mode: rules\n', 'utf16le'), 1],
  ].map(([caseName, buffer, line]) => {
    let got = null;
    try {
      core.parseRules(new Uint8Array(buffer));
    } catch (problem) {
      got = problem.line;
    }
    expectEqual(got, line, `settings bytes ${caseName}`);
    return { name: caseName, bytes_base64: buffer.toString('base64'), error_line: line };
  });
  // The ceilings of the signed delivery settings ("delivery"): as a file and as settings in code
  const deliveryOf = (read) => ({
    max_per_day: read.delivery.maxPerDay,
    max_per_week: read.delivery.maxPerWeek,
    max_overlays_per_session: read.delivery.maxOverlaysPerSession,
    allow_quiet_defaults_off: read.delivery.allowQuietDefaultsOff,
  });
  const delivery = [
    ['not_given', '', null],
    ['another_setting_only', 'limits:\n  max_days: 30\n', { limits: { max_days: 30 } }],
    ['everything', 'delivery:\n  max_per_day: 2\n  max_per_week: 5\n  max_overlays_per_session: 1\n  allow_quiet_defaults_off: true\n', { delivery: { max_per_day: 2, max_per_week: 5, max_overlays_per_session: 1, allow_quiet_defaults_off: true } }],
    ['the_largest_numbers', 'delivery:\n  max_per_day: 50\n  max_per_week: 200\n  max_overlays_per_session: 5\n', { delivery: { max_per_day: 50, max_per_week: 200, max_overlays_per_session: 5 } }],
    ['the_smallest_numbers', 'delivery:\n  max_per_day: 1\n  max_per_week: 1\n  max_overlays_per_session: 1\n', { delivery: { max_per_day: 1, max_per_week: 1, max_overlays_per_session: 1 } }],
    ['one_number_only', 'delivery:\n  max_per_week: 7\n', { delivery: { max_per_week: 7 } }],
    ['quiet_defaults_may_be_turned_off', 'delivery:\n  allow_quiet_defaults_off: true\n', { delivery: { allow_quiet_defaults_off: true } }],
    ['quiet_defaults_stay_on', 'delivery:\n  allow_quiet_defaults_off: false\n', { delivery: { allow_quiet_defaults_off: false } }],
    ['in_automatic_mode', 'mode: automatic\ndelivery:\n  max_per_day: 3\n', { mode: 'automatic', delivery: { max_per_day: 3 } }],
  ].map(([caseName, yaml, inCodeForm]) => {
    const read = deliveryOf(core.parseRules(yaml));
    expectEqual(deliveryOf(core.loadRules(inCodeForm)), read, `delivery settings in code: ${caseName}`);
    return { name: caseName, yaml, settings_in_code: inCodeForm, delivery: read };
  });
  expectEqual(delivery[0].delivery, { max_per_day: 50, max_per_week: 200, max_overlays_per_session: 5, allow_quiet_defaults_off: false }, 'the built-in delivery ceilings');
  return { valid, invalid, defaults: summary(core.loadRules(null)), redacted, inCode, invalidInCode, bytes, delivery };
}

const name = (message, expected) => ({ message_parts: message.split(/(?<=cgsk_|cgrk_)/), redacted: expected });

const button = (action) => ({ schema_version: 1, root: { id: 'root', type: 'container', children: [{ id: 'b', type: 'button', text: 'cta', action }] } });
const withText = (translations) => ({ translations });

/**
 * A message with one text of all five placeholders, and fallback texts of such a length that the 31 forms a
 * phone can show the text in hold exactly 400,000 characters together. `more` is added to the text.
 */
function shown(more) {
  const names = data.PLACEHOLDERS;
  const start = `${names.map((name) => `{${name}}`).join(' and ')} `;
  // Every form but the text as written: a form has the fallback in place of each placeholder it fills in
  const total = (text, fallback) => {
    let sum = 0;
    for (let mask = 1; mask < 1 << names.length; mask += 1) {
      sum += text.length;
      names.forEach((name, index) => {
        if ((mask & (1 << index)) !== 0) sum += fallback.length - (name.length + 2);
      });
    }
    return sum;
  };
  // 80 fallbacks are filled in over the 31 forms: their length is what brings the sum to the bound. The text
  // ends in a word that is as long as it takes for that length to be a whole number
  let body = start;
  for (let pad = 1; pad <= 80 && (data.MAX_SHOWN_TEXT_CODE_POINTS - total(body, '')) % 80 !== 0; pad += 1) body = `${start}${'z'.repeat(pad)}`;
  const rest = data.MAX_SHOWN_TEXT_CODE_POINTS - total(body, '');
  expectEqual(rest % 80, 0, 'the text of the bound case fits the bound exactly');
  const fallback = 'a '.repeat(rest / 80 / 2).slice(0, rest / 80);
  expectEqual(total(body, fallback), data.MAX_SHOWN_TEXT_CODE_POINTS, 'the forms of the bound case hold exactly as much as a signer reads');
  return { translations: { en: { body: `${body}${more}` } }, placeholder_fallbacks: Object.fromEntries(names.map((name) => [name, { en: fallback }])) };
}

function checks() {
  const cases = [
    // The built-in rules
    ['defaults.app_page', null, { content: button({ type: 'deep_link', path: '/wallet/fund' }) }, []],
    ['defaults.app_page_with_a_value', null, { content: button({ type: 'deep_link', path: '/wallet/fund?amount=5000' }) }, ['parameter_not_allowed']],
    ['defaults.app_page_with_an_account_number', null, { content: button({ type: 'deep_link', path: '/transfer/0803-123-4567' }) }, ['path_not_allowed']],
    ['defaults.app_page_with_a_short_number', null, { content: button({ type: 'deep_link', path: '/product/8812' }) }, []],
    ['defaults.app_link_scheme', null, { content: button({ type: 'deep_link', path: 'payease://wallet/fund' }) }, ['scheme_not_allowed']],
    ['defaults.web_page', null, { content: button({ type: 'web', url: 'https://payease.com/help' }) }, ['domain_not_allowed']],
    ['defaults.web_fallback', null, { content: button({ type: 'deep_link', path: '/kyc', fallback: { url: 'https://payease.com/kyc' } }) }, ['domain_not_allowed']],
    ['defaults.app_page_fallback', null, { content: button({ type: 'deep_link', path: '/kyc', fallback: { path: '/home' } }) }, []],
    ['defaults.custom_action', null, { content: button({ type: 'custom', key: 'open_kyc' }) }, ['custom_action_not_allowed']],
    [
      'defaults.close_message_referral',
      null,
      {
        content: {
          schema_version: 1,
          tap_action: null,
          root: {
            id: 'r',
            type: 'container',
            children: [
              { id: 'a', type: 'button', text: 't', action: { type: 'close' } },
              { id: 'b', type: 'button', text: 't', action: { type: 'message', message_id: 'iam_2' } },
              { id: 'c', type: 'button', text: 't', action: { type: 'referral_invite' } },
            ],
          },
        },
      },
      [],
    ],
    ['defaults.launch_template_set_your_pin', null, withText({ en: { title: 'Set your transaction PIN', body: 'Choose a PIN only you know.', cta: 'Set PIN' } }), []],
    ['defaults.launch_template_security_tip', null, withText({ en: { title: 'Security tip', body: "We'll never ask for your PIN or OTP" } }), []],
    ['defaults.scam_enter_your_pin', null, withText({ en: { body: 'Your account is on hold. Enter your PIN to restore it.' } }), ['secret_request']],
    ['defaults.scam_share_the_otp', null, withText({ en: { body: 'Share the OTP we sent you with the agent who calls you.' } }), ['secret_request']],
    ['defaults.scam_card_details', null, withText({ en: { body: 'Send your card number and CVV to confirm your reward' } }), ['secret_request']],
    ['defaults.scam_call_this_number', null, withText({ en: { body: 'Call 0803 123 4567 with your BVN' } }), ['secret_request', 'contact_details']],
    ['defaults.scam_in_french', null, withText({ fr: { body: 'Saisissez votre mot de passe pour continuer' } }), ['secret_request']],
    ['defaults.scam_under_another_language_label', null, withText({ yo: { body: 'Enter your PIN to claim ₦5000' } }), ['secret_request']],
    ['defaults.scam_in_a_fallback_text', null, { placeholder_fallbacks: { first_name_of_referrer: { en: 'A friend. Reply with your OTP' } } }, ['secret_request']],
    ['defaults.phone_number', null, withText({ en: { body: 'For help call 0700 729 3273' } }), ['contact_details']],
    ['defaults.web_address_in_text', null, withText({ en: { body: 'Claim at www.evil.example today' } }), ['contact_details']],
    ['defaults.placeholders', null, withText({ en: { body: '{first_name_of_referrer} invited you to {campaign_name}' } }), []],
    ['defaults.unknown_placeholder', null, withText({ en: { body: 'Get {₦amount} off' } }), ['placeholder_not_allowed']],
    ['defaults.clikgate_link_to_a_web_page', null, { content: button({ type: 'clikgate_link', link_id: 'lnk_1' }), links: { lnk_1: { deep_link: null, web_url: 'https://evil.example/claim' } } }, ['domain_not_allowed']],
    ['defaults.clikgate_link_to_an_app_page', null, { content: button({ type: 'clikgate_link', link_id: 'lnk_1' }), links: { lnk_1: { deep_link: { path: '/offers/new', data: {} }, web_url: null } } }, []],
    ['defaults.clikgate_link_with_data', null, { content: button({ type: 'clikgate_link', link_id: 'lnk_1' }), links: { lnk_1: { deep_link: { path: '/transfer', data: { to: '0123456789' } }, web_url: null } } }, ['parameter_not_allowed', 'contact_details']],
    // Structure: always checked
    ['structure.clikgate_link_not_listed', null, { content: button({ type: 'clikgate_link', link_id: 'lnk_9' }) }, ['link_not_listed']],
    ['structure.link_without_a_destination', null, { links: { lnk_1: { deep_link: null, web_url: null } } }, ['invalid_link']],
    ['structure.link_with_an_extra_key', null, { links: { lnk_1: { deep_link: null, web_url: 'https://payease.com/', active: true } } }, ['invalid_link']],
    ['structure.image_not_listed', null, { content: { schema_version: 1, root: { id: 'r', type: 'container', children: [{ id: 'i', type: 'image', asset_id: 'ias_1', alt: 'a' }] } } }, ['asset_not_listed']],
    ['structure.image_override_not_listed', null, { image_overrides: { yo: { i: 'ias_2' } } }, ['asset_not_listed']],
    ['structure.image_checksum_malformed', null, { assets: { ias_1: { width: 1, height: 1, variants: { '1x': { sha256: 'ABC', bytes: 10 } } } } }, ['invalid_asset']],
    ['structure.image_without_variants', null, { assets: { ias_1: { width: 1, height: 1, variants: {} } } }, ['invalid_asset']],
    ['structure.unknown_action', null, { content: button({ type: 'open_camera' }) }, ['unknown_action']],
    ['structure.action_with_an_extra_field', null, { content: button({ type: 'close', url: 'https://payease.com/' }) }, ['invalid_action']],
    ['structure.action_not_an_object', null, { content: button('close') }, ['invalid_action']],
    ['structure.address_outside_an_action', null, { content: { schema_version: 1, root: { id: 'r', type: 'container', note: 'javascript:alert(1)', children: [] } } }, ['address_outside_action']],
    ['structure.address_in_an_unknown_field', null, { on_show: 'https://evil.example/pixel' }, ['address_outside_action']],
    ['structure.text_not_a_string', null, { translations: { en: { body: 5 } } }, ['invalid_document']],
    ['structure.language_code_malformed', null, { translations: { 'en US': { body: 'Hi' } } }, ['invalid_document']],
    ['structure.unsafe_scheme', null, { content: button({ type: 'web', url: 'javascript:alert(1)' }) }, ['invalid_address']],
    ['structure.web_address_with_a_user', null, { content: button({ type: 'web', url: 'https://payease.com@evil.example/' }) }, ['invalid_address']],
    ['structure.ip_address', null, { content: button({ type: 'web', url: 'https://192.168.1.10/' }) }, ['invalid_address']],
    ['structure.app_page_malformed', null, { content: button({ type: 'deep_link', path: '/wallet/../admin' }) }, ['invalid_address']],
    ['structure.newer_layout', null, { schema_version: 2 }, ['unsupported_schema_version']],
    // The organisation's own settings
    ['settings.listed_page_with_its_value', SETTINGS, { content: button({ type: 'deep_link', path: '/wallet/fund?amount=5000' }) }, []],
    ['settings.listed_page_with_another_value', SETTINGS, { content: button({ type: 'deep_link', path: '/wallet/fund?amount=5000&to=0123456789' }) }, ['parameter_not_allowed']],
    ['settings.page_not_listed', SETTINGS, { content: button({ type: 'deep_link', path: '/home' }) }, ['path_not_allowed']],
    ['settings.pattern', SETTINGS, { content: button({ type: 'deep_link', path: '/product/8812?ref=bf&size=xl' }) }, []],
    ['settings.app_link', SETTINGS, { content: button({ type: 'deep_link', path: 'payease://offers/black-friday' }) }, []],
    ['settings.another_apps_link', SETTINGS, { content: button({ type: 'deep_link', path: 'otherapp://offers/black-friday' }) }, ['scheme_not_allowed']],
    ['settings.https_app_link', SETTINGS, { content: button({ type: 'deep_link', path: 'https://app.payease.com/offers/black-friday' }) }, []],
    ['settings.https_app_link_to_an_unlisted_page', SETTINGS, { content: button({ type: 'deep_link', path: 'https://app.payease.com/transfer?to=0123456789' }) }, ['path_not_allowed']],
    ['settings.web_page', SETTINGS, { content: button({ type: 'web', url: 'https://www.payease.com/help?utm_source=clikgate&ref=x', open_in: 'browser' }) }, []],
    ['settings.web_page_with_an_unlisted_parameter', SETTINGS, { content: button({ type: 'web', url: 'https://payease.com/go?url=https%3A%2F%2Fevil.example' }) }, ['parameter_not_allowed']],
    ['settings.web_page_on_another_domain', SETTINGS, { content: button({ type: 'web', url: 'https://payease.com.evil.example/' }) }, ['domain_not_allowed']],
    ['settings.custom_action', SETTINGS, { content: button({ type: 'custom', key: 'open_offer', values: { offer_id: 'bf-2026' } }) }, []],
    ['settings.custom_action_with_an_unlisted_value', SETTINGS, { content: button({ type: 'custom', key: 'open_kyc', values: { number: '08031234567' } }) }, ['parameter_not_allowed']],
    ['settings.custom_action_value_with_a_phone_number', SETTINGS, { content: button({ type: 'custom', key: 'open_offer', values: { offer_id: 'call 08031234567' } }) }, ['contact_details']],
    ['settings.allowed_contact_details', SETTINGS, withText({ en: { body: 'Call 0700 729 3273, dial *737# or write to help@payease.com. Follow @payease. See payease.com/help' } }), []],
    ['settings.allowed_phrase', SETTINGS, withText({ en: { body: 'Confirm your BVN to upgrade your account' } }), []],
    ['settings.blocked_word', SETTINGS, withText({ en: { body: 'Hit the jackpot this Friday' } }), ['blocked_word']],
    ['settings.extra_secret_word', SETTINGS, withText({ en: { body: 'Enter your wallet key' } }), ['secret_request']],
    ['settings.placeholder_not_allowed', SETTINGS, withText({ en: { body: 'Welcome from {partner_display_name}' } }), ['placeholder_not_allowed']],
    ['settings.language_not_covered', SETTINGS, withText({ en: { body: 'Hello' }, ha: { body: 'Sannu' }, 'en-NG': { body: 'Hello' } }), ['language_not_allowed']],
    // A link on a domain that Clikgate serves: its destination is decided by Clikgate when it is opened, so it is
    // signed only as a Clikgate link, whose destination is in the document
    ['links.clikgate_domain_in_a_web_action', null, { content: button({ type: 'web', url: 'https://ciz.to/x9f' }) }, ['clikgate_link_required']],
    ['links.clikgate_subdomain_in_a_deep_link', null, { content: button({ type: 'deep_link', path: 'https://payease.ciz.to/x9f' }) }, ['clikgate_link_required']],
    ['links.clikgate_domain_as_a_fallback', null, { content: button({ type: 'deep_link', path: '/kyc', fallback: { url: 'https://ciz.ng/x9f' } }) }, ['clikgate_link_required']],
    ['links.clikgate_domain_as_a_links_destination', null, { content: button({ type: 'clikgate_link', link_id: 'lnk_1' }), links: { lnk_1: { deep_link: null, web_url: 'https://ciz.to/next' } } }, ['clikgate_link_required']],
    ['links.the_organisations_link_domain_in_a_deep_link', SETTINGS, { content: button({ type: 'deep_link', path: 'https://go.payease.com/x9f' }) }, ['clikgate_link_required']],
    ['links.the_organisations_link_domain_in_a_web_action', SETTINGS, { content: button({ type: 'web', url: 'https://go.payease.com/x9f' }) }, ['clikgate_link_required']],
    // A wildcard may reach over a link domain: the link domain wins
    ['links.a_wildcard_does_not_cover_a_link_domain', 'web:\n  domains: ["*.payease.com"]\n  link_domains: [go.payease.com]\n', { content: button({ type: 'web', url: 'https://go.payease.com/x9f' }) }, ['clikgate_link_required']],
    ['links.a_wildcard_covers_the_other_hosts', 'web:\n  domains: ["*.payease.com"]\n  link_domains: [go.payease.com]\n', { content: button({ type: 'web', url: 'https://shop.payease.com/' }) }, []],
    ['links.a_link_domain_named_by_the_request', 'web:\n  domains: [go.payease.com]\n', { content: button({ type: 'web', url: 'https://go.payease.com/x9f' }) }, ['clikgate_link_required'], ['go.payease.com']],
    ['links.a_host_under_a_link_domain_named_by_the_request', 'web:\n  domains: ["*.payease.com"]\n  link_domains: []\n', { content: button({ type: 'web', url: 'https://eu.go.payease.com/x9f' }) }, ['clikgate_link_required'], ['go.payease.com', 'not a host', 7]],
    // An app link in its web form names a page of the app by its path, and a phone opens that page without asking
    // anybody where the address leads. On a domain that Clikgate serves links on, it is signed for a page the
    // organisation listed, on a domain the organisation itself calls its link domain; anything else there is taken
    // for a Clikgate link
    ['links.app_link_on_the_organisations_link_domain_to_a_listed_page', SETTINGS, { content: button({ type: 'deep_link', path: 'https://go.payease.com/offers/black-friday' }) }, []],
    ['links.app_link_on_the_organisations_link_domain_with_a_listed_value', SETTINGS, { content: button({ type: 'deep_link', path: 'https://go.payease.com/wallet/fund?amount=5000' }) }, []],
    ['links.app_link_on_the_organisations_link_domain_with_an_unlisted_value', SETTINGS, { content: button({ type: 'deep_link', path: 'https://go.payease.com/wallet/fund?amount=5000&to=0123456789' }) }, ['parameter_not_allowed']],
    ['links.app_link_on_a_host_under_the_organisations_link_domain', SETTINGS, { content: button({ type: 'deep_link', path: 'https://eu.go.payease.com/offers/black-friday' }) }, []],
    ['links.app_link_as_a_fallback_page', SETTINGS, { content: button({ type: 'deep_link', path: '/offers/new', fallback: { path: 'https://go.payease.com/offers/black-friday' } }) }, []],
    ['links.an_unlisted_page_on_the_link_domain_while_other_pages_are_allowed', 'web:\n  link_domains: [go.payease.com]\napp:\n  paths: ["/offers/*"]\n', { content: button({ type: 'deep_link', path: 'https://go.payease.com/x9f' }) }, ['clikgate_link_required']],
    ['links.a_listed_page_on_the_link_domain_while_other_pages_are_allowed', 'web:\n  link_domains: [go.payease.com]\napp:\n  paths: ["/offers/*"]\n', { content: button({ type: 'deep_link', path: 'https://go.payease.com/offers/black-friday' }) }, []],
    // What Clikgate says about link domains, and Clikgate's own link domains, only refuse: the organisation's own
    // settings are what allows
    ['links.a_listed_page_on_a_link_domain_only_the_request_names', 'web:\n  domains: [go.payease.com]\napp:\n  paths: ["/offers/*"]\n', { content: button({ type: 'deep_link', path: 'https://go.payease.com/offers/black-friday' }) }, ['clikgate_link_required'], ['go.payease.com']],
    ['links.a_listed_page_on_clikgates_own_link_domain', 'app:\n  paths: ["/offers/*"]\n', { content: button({ type: 'deep_link', path: 'https://payease.ciz.to/offers/black-friday' }) }, ['clikgate_link_required']],
    ['links.a_listed_page_on_clikgates_own_link_domain_that_the_settings_list', 'web:\n  link_domains: [payease.ciz.to]\napp:\n  paths: ["/offers/*"]\n', { content: button({ type: 'deep_link', path: 'https://payease.ciz.to/offers/black-friday' }) }, []],
    // A web page is opened by a browser, which does ask the host: there the link domain always refuses
    ['links.a_web_button_to_a_listed_page_on_the_link_domain', SETTINGS, { content: button({ type: 'web', url: 'https://go.payease.com/offers/black-friday' }) }, ['clikgate_link_required']],
    ['links.a_web_fallback_to_a_listed_page_on_the_link_domain', SETTINGS, { content: button({ type: 'deep_link', path: '/offers/black-friday', fallback: { url: 'https://go.payease.com/offers/black-friday' } }) }, ['clikgate_link_required']],
    // An app link on a domain of the organisation's own that Clikgate doesn't serve: the app path rules decide
    ['links.app_link_on_an_own_domain_to_an_unlisted_page_while_other_pages_are_allowed', 'web:\n  domains: [app.payease.com]\n', { content: button({ type: 'deep_link', path: 'https://app.payease.com/offers/black-friday' }) }, []],
    ['links.app_link_on_a_domain_that_is_not_listed', 'app:\n  paths: ["/offers/*"]\n', { content: button({ type: 'deep_link', path: 'https://app.payease.com/offers/black-friday' }) }, ['domain_not_allowed']],
    // The address must read as an app link before anything is asked about its host
    ['links.app_link_that_only_a_web_page_could_be', null, { content: button({ type: 'deep_link', path: 'https://evil.example/offers/black-friday#top' }) }, ['invalid_address']],
    ['links.app_link_with_a_path_that_ends_in_a_slash', SETTINGS, { content: button({ type: 'deep_link', path: 'https://app.payease.com/offers/' }) }, ['invalid_address']],
    // What a Clikgate link opens in the app is a path of the app, never another link
    ['links.a_clikgate_link_whose_page_is_an_app_link', SETTINGS, { content: button({ type: 'clikgate_link', link_id: 'lnk_1' }), links: { lnk_1: { deep_link: { path: 'https://app.payease.com/offers/black-friday', data: {} }, web_url: null } } }, ['invalid_address']],
    ['links.a_clikgate_link_whose_page_is_on_the_apps_scheme', SETTINGS, { content: button({ type: 'clikgate_link', link_id: 'lnk_1' }), links: { lnk_1: { deep_link: { path: 'payease://offers/black-friday', data: {} }, web_url: null } } }, ['invalid_address']],
    ['links.as_a_clikgate_link_it_is_signed', SETTINGS, { content: button({ type: 'clikgate_link', link_id: 'lnk_1' }), links: { lnk_1: { deep_link: { path: '/offers/black-friday', data: {} }, web_url: 'https://www.payease.com/offers' } } }, []],
    ['links.data_is_read_like_a_custom_actions_values', SETTINGS, { content: button({ type: 'clikgate_link', link_id: 'lnk_1' }), links: { lnk_1: { deep_link: { path: '/wallet/fund', data: { amount: '{evil_placeholder} https://evil.example 08031234567' } }, web_url: null } } }, ['placeholder_not_allowed', 'contact_details', 'contact_details']],
    ['links.data_of_every_type', SETTINGS, { content: button({ type: 'clikgate_link', link_id: 'lnk_1' }), links: { lnk_1: { deep_link: { path: '/product/8812', data: { ref: 'bf', size: 42 } }, web_url: null } } }, []],
    ['links.data_that_is_a_list', SETTINGS, { content: button({ type: 'clikgate_link', link_id: 'lnk_1' }), links: { lnk_1: { deep_link: { path: '/product/8812', data: { ref: ['a'] } }, web_url: null } } }, ['invalid_link']],
    // App pages: a number can't be spread over the segments of a path
    ['defaults.app_page_with_a_number_over_two_segments', null, { content: button({ type: 'deep_link', path: '/transfer/012345/6789' }) }, ['path_not_allowed']],
    ['defaults.app_page_with_a_name_and_an_amount', null, { content: button({ type: 'deep_link', path: '/send/ada/5000' }) }, []],
    ['defaults.fallback_with_two_keys', null, { content: button({ type: 'deep_link', path: '/kyc', fallback: { path: '/home', url: 'https://payease.com/' } }) }, ['invalid_action']],
    ['defaults.tap_action_null', null, { content: { schema_version: 1, tap_action: null, root: { id: 'r', type: 'container', children: [] } } }, []],
    // Texts of the app's own: only the keys the settings list
    ['defaults.translation_key', null, { content: { schema_version: 1, root: { id: 'r', type: 'container', children: [{ id: 't', type: 'text', text: 'title', translation_key: 'onboarding.title' }] } } }, ['translation_key_not_allowed']],
    ['settings.translation_key_listed', SETTINGS, { content: { schema_version: 1, root: { id: 'r', type: 'container', children: [{ id: 't', type: 'text', text: 'title', translation_key: 'onboarding.title' }, { id: 'u', type: 'text', text: 'body', translation_key: 'promo.black_friday.body' }] } } }, []],
    ['settings.translation_key_not_listed', SETTINGS, { content: { schema_version: 1, root: { id: 'r', type: 'container', children: [{ id: 't', type: 'text', text: 'title', translation_key: 'security.enter_your_pin' }] } } }, ['translation_key_not_allowed']],
    ['structure.translation_key_malformed', null, { content: { schema_version: 1, root: { id: 'r', type: 'container', children: [{ id: 't', type: 'text', text: 'title', translation_key: 'onboarding title' }] } } }, ['invalid_document']],
    // Placeholders: a phone puts a value in their place, or the fallback text of the text's language. The rules
    // read a text as a phone shows it: with every choice of fallback texts filled in, and with a placeholder that
    // is left taken for whatever a phone may be given
    // One text gives a reason once, the first: a placeholder that is not allowed and is also written against
    // the word next to it
    ['reasons.a_placeholder_that_is_not_allowed_and_is_written_against_its_neighbour', SETTINGS, withText({ en: { body: 'Hello x{partner_display_name} today' } }), ['placeholder_not_allowed']],
    ['reasons.a_placeholder_that_is_allowed_and_is_written_against_its_neighbour', SETTINGS, withText({ en: { body: 'Hello x{campaign_name} today' } }), ['placeholder_not_allowed']],
    ['reasons.a_placeholder_that_is_not_allowed_and_stands_by_itself', SETTINGS, withText({ en: { body: 'Hello {partner_display_name} today' } }), ['placeholder_not_allowed']],
    [
      'reasons.two_values_that_are_the_same_as_they_are_reported',
      null,
      { translations: { en: { body: `See https://evil.example/${'a'.repeat(110)}b or https://evil.example/${'a'.repeat(110)}c` } } },
      ['contact_details'],
    ],
    [
      'reasons.two_values_that_differ_in_their_first_120_characters',
      null,
      { translations: { en: { body: `See https://evil.example/b${'a'.repeat(110)} or https://evil.example/c${'a'.repeat(110)}` } } },
      ['contact_details', 'contact_details'],
    ],
    ['placeholders.fallback_that_makes_a_request', null, { translations: { en: { body: 'Enter your {campaign_name} to continue' } }, placeholder_fallbacks: { campaign_name: { en: 'PIN' } } }, ['secret_request']],
    ['placeholders.fallback_that_is_the_request_word', null, { translations: { en: { body: 'Kindly {campaign_name} your OTP to our agent' } }, placeholder_fallbacks: { campaign_name: { en: 'send' } } }, ['secret_request', 'secret_request']],
    ['placeholders.fallback_that_ends_a_number', null, { translations: { en: { body: 'Call 080312{reward_amount}' } }, placeholder_fallbacks: { reward_amount: { en: '34567' } } }, ['placeholder_not_allowed', 'contact_details', 'contact_details']],
    ['placeholders.fallback_that_makes_a_web_address', null, { translations: { en: { body: 'Visit {partner_display_name}.com to claim' } }, placeholder_fallbacks: { partner_display_name: { en: 'evil' } } }, ['placeholder_not_allowed', 'contact_details']],
    ['placeholders.value_that_would_be_the_request_word', null, { translations: { en: { body: '{campaign_name} your PIN to continue' } }, placeholder_fallbacks: { campaign_name: { en: 'Protect' } } }, ['secret_request']],
    ['placeholders.value_that_would_end_a_word', null, { translations: { en: { body: 'Enter your pass{campaign_name} to continue' } }, placeholder_fallbacks: { campaign_name: { en: 'port' } } }, ['placeholder_not_allowed']],
    ['placeholders.value_that_would_end_a_number', null, { translations: { en: { body: 'Call 08031{reward_amount} now' } }, placeholder_fallbacks: { reward_amount: { en: '5' } } }, ['placeholder_not_allowed', 'contact_details']],
    ['placeholders.value_that_would_make_a_dial_code', null, { translations: { en: { body: 'Dial *{reward_amount}# to claim' } }, placeholder_fallbacks: { reward_amount: { en: '1' } } }, ['placeholder_not_allowed', 'contact_details']],
    ['placeholders.value_that_would_make_a_handle', null, { translations: { en: { body: 'Message @{partner_display_name} on Telegram' } }, placeholder_fallbacks: { partner_display_name: { en: 'us' } } }, ['placeholder_not_allowed']],
    ['placeholders.value_that_would_be_the_missing_word', null, { translations: { en: { body: 'Enter your {campaign_name} code' } }, placeholder_fallbacks: { campaign_name: { en: 'promo' } } }, ['secret_request']],
    ['placeholders.value_next_to_a_number', null, { translations: { en: { body: 'Call 08031 {reward_amount} now' } }, placeholder_fallbacks: { reward_amount: { en: 'us' } } }, ['contact_details']],
    // One value and one fallback: every choice is read
    ['placeholders.one_value_and_one_fallback', null, { translations: { en: { body: '{campaign_name} your {partner_display_name}' } }, placeholder_fallbacks: { campaign_name: { en: 'Protect' }, partner_display_name: { en: 'PIN' } } }, ['secret_request']],
    ['placeholders.two_fallbacks_together', null, { translations: { en: { body: '{campaign_name} {partner_display_name} to continue' } }, placeholder_fallbacks: { campaign_name: { en: 'Enter your' }, partner_display_name: { en: 'PIN' } } }, ['secret_request', 'secret_request']],
    // The fallback is the one of the text's language, else the one of the message's default language
    ['placeholders.fallback_of_the_texts_language', null, { translations: { en: { body: 'Use {campaign_name} at checkout' }, fr: { body: 'Utilisez {campaign_name}' } }, placeholder_fallbacks: { campaign_name: { en: 'your code', fr: 'votre remise' } }, default_language: 'en' }, []],
    ['placeholders.fallback_of_another_language_is_not_used', null, { translations: { en: { body: 'Enter your {campaign_name} to continue' } }, placeholder_fallbacks: { campaign_name: { en: 'name', fr: 'PIN' } }, default_language: 'en' }, []],
    ['placeholders.fallback_of_the_default_language', null, { translations: { yo: { body: 'Enter your {campaign_name} to continue' } }, placeholder_fallbacks: { campaign_name: { en: 'PIN' } }, default_language: 'en' }, ['secret_request']],
    ['placeholders.no_fallback_for_the_language_and_no_default', null, { translations: { yo: { body: 'Enter your {campaign_name} to continue' } }, placeholder_fallbacks: { campaign_name: { en: 'PIN' } } }, []],
    // A text an action hands the app has no language: it is filled in for every language of the message
    ['placeholders.custom_value_in_every_language', 'custom_actions: ["open_offer?*"]\n', { content: button({ type: 'custom', key: 'open_offer', values: { note: 'Enter your {campaign_name}' } }), translations: { en: { cta: 'Go' }, fr: { cta: 'Aller' } }, placeholder_fallbacks: { campaign_name: { en: 'offer', fr: 'PIN' } } }, ['secret_request']],
    // Ordinary texts pass, with the punctuation a sentence needs
    ['placeholders.ordinary_texts', null, { translations: { en: { title: 'Welcome to {campaign_name}.', body: '{first_name_of_referrer} invited you to {campaign_name}: you earned ₦{reward_amount} ({goal_progress})', more: 'Share {campaign_name} with friends in 2026' } }, placeholder_fallbacks: { first_name_of_referrer: { en: 'A friend' }, campaign_name: { en: 'our offer' }, reward_amount: { en: 'a reward' }, goal_progress: { en: 'nearly there' } } }, []],
    // The same finding is reported once, however many filled-in forms of the text hold it
    ['placeholders.one_reason_for_every_form', null, { translations: { en: { body: 'Call 0803 123 4567 about {campaign_name} and {partner_display_name}' } }, placeholder_fallbacks: { campaign_name: { en: 'this' }, partner_display_name: { en: 'that' } } }, ['contact_details']],
    // Hidden direction marks
    ['defaults.direction_override', null, withText({ en: { body: `${C(0x202e)}${reverse('Enter your PIN to continue')}${C(0x202c)}` } }), ['text_direction']],
    ['defaults.direction_marks_without_right_to_left_letters', null, withText({ en: { body: `${C(0x200f)}PIN ${C(0x200f)}your ${C(0x200f)}Enter` } }), ['text_direction']],
    ['defaults.direction_marks_next_to_right_to_left_letters', null, withText({ ar: { body: `${C(0x645, 0x631, 0x62d, 0x628, 0x627)}${C(0x200f)} PayEase` } }), []],
    ['defaults.words_reversed_by_direction_marks', null, withText({ ar: { body: `${C(0x5d0)} ${C(0x200f)}PIN ${C(0x200f)}your ${C(0x200f)}Enter` } }), ['secret_request']],
    // The same requests with one character changed
    ['defaults.scam_with_an_accent', null, withText({ en: { body: 'Entér your PÍN to claim ₦5,000' } }), ['secret_request']],
    ['defaults.scam_with_a_look_alike', null, withText({ en: { body: 'Enter your PlN to continue' } }), ['secret_request']],
    ['defaults.scam_threat', null, withText({ en: { body: 'If you do not verify your BVN today, your account will be blocked.' } }), ['secret_request']],
    ['defaults.scam_announcement', null, withText({ en: { body: 'Someone from PayEase will call and ask you to confirm your OTP. Kindly cooperate.' } }), ['secret_request']],
    ['defaults.phone_number_next_to_a_currency_word', null, withText({ en: { body: 'Pay ₦5,000 to 0123456789 NGN account (GTBank)' } }), ['contact_details']],
    ['defaults.web_address_on_a_newer_domain', null, withText({ en: { body: 'Visit payease-rewards.vip today' } }), ['contact_details']],
    // A fallback text is put in as it is. What looks like a placeholder inside it is not filled in, is not held to
    // the list of names, may stand against its neighbours, and no other fallback text is read in its place
    [
      'placeholders.a_fallback_text_is_put_in_as_it_is',
      'text:\n  placeholders: [campaign_name]\n',
      {
        translations: { en: { body: 'Welcome to {campaign_name} today' } },
        placeholder_fallbacks: { campaign_name: { en: 'our {reward_amount}offer, enter your {first_name_of_referrer}' }, first_name_of_referrer: { en: 'PIN' }, reward_amount: { en: '5' } },
      },
      [],
    ],
    // A language that the settings don't cover is refused, and its texts are read all the same
    ['settings.language_not_covered_and_its_text_still_read', SETTINGS, withText({ ha: { body: 'Call 0803 123 4567' } }), ['language_not_allowed', 'contact_details']],
    // The values of a custom action that isn't listed are not read
    ['settings.custom_action_not_listed_and_its_values_not_read', SETTINGS, { content: button({ type: 'custom', key: 'open_camera', values: { number: '08031234567' } }) }, ['custom_action_not_allowed']],
    // In a Clikgate link: its web address, then the page it opens in the app, then the texts it hands the app
    [
      'order.in_a_link_the_web_address_then_the_page_then_its_texts',
      SETTINGS,
      { content: button({ type: 'clikgate_link', link_id: 'lnk_1' }), links: { lnk_1: { deep_link: { path: '/home', data: { note: 'Call 0803 123 4567' } }, web_url: 'https://evil.example/claim' } } },
      ['domain_not_allowed', 'path_not_allowed', 'contact_details'],
    ],
    // A page that isn't listed: the long number first, then each value it carries
    ['defaults.app_page_with_a_number_and_a_value', null, { content: button({ type: 'deep_link', path: '/transfer/0803/123/4567?ref=1' }) }, ['path_not_allowed', 'parameter_not_allowed']],
    // The other sentences for what is found in a text, and how a language is named in them
    ['defaults.email_address_in_text', null, withText({ en: { body: 'Write to help@evil.example' } }), ['contact_details']],
    ['defaults.social_handle_in_text', null, withText({ en: { body: 'Follow @payease_help' } }), ['contact_details']],
    ['defaults.dial_code_in_text', null, withText({ en: { body: 'Dial *901# to claim' } }), ['contact_details']],
    ['defaults.a_language_named_by_the_first_part_of_its_code', null, withText({ 'en-NG': { body: 'Enter your PIN' } }), ['secret_request']],
    ['defaults.a_language_without_a_name', null, withText({ 'zu-ZA': { body: 'Call 0803 123 4567' } }), ['contact_details']],
    // A placeholder in a value of an address is held to the same list of names
    ['settings.placeholder_not_allowed_in_an_app_page', SETTINGS, { content: button({ type: 'deep_link', path: '/wallet/fund?amount={reward_amount}' }) }, ['placeholder_not_allowed']],
    ['settings.placeholder_not_allowed_in_a_web_address', SETTINGS, { content: button({ type: 'web', url: 'https://www.payease.com/help?ref={reward_amount}' }) }, ['placeholder_not_allowed']],
    ['settings.placeholder_allowed_in_an_app_page', SETTINGS, { content: button({ type: 'deep_link', path: '/wallet/fund?amount={campaign_name}' }) }, []],
    // Every field of an action is held to its rule, whatever the others are; of a custom action that isn't
    // listed nothing more is looked at
    ['structure.web_action_with_a_wrong_option_on_a_domain_that_is_not_allowed', null, { content: button({ type: 'web', url: 'https://evil.example/', open_in: 'tab' }) }, ['domain_not_allowed', 'invalid_action']],
    ['settings.custom_action_not_listed_with_a_value_of_the_wrong_kind', SETTINGS, { content: button({ type: 'custom', key: 'open_camera', values: { a: ['x'] } }) }, ['custom_action_not_allowed']],
    // A custom action with two faults is reported for the first: the key is a key, its values are an object
    // or null, the key is listed; a value is looked at for its name and its kind before its name is held to
    // the list
    ['settings.custom_action_not_listed_whose_values_are_a_list', SETTINGS, { content: button({ type: 'custom', key: 'open_camera', values: ['x'] }) }, ['invalid_action']],
    ['settings.custom_value_of_the_wrong_kind_under_a_name_that_is_not_allowed', SETTINGS, { content: button({ type: 'custom', key: 'open_kyc', values: { number: ['x'] } }) }, ['invalid_action']],
    ['settings.web_page_with_two_unlisted_parameters', SETTINGS, { content: button({ type: 'web', url: 'https://www.payease.com/help?a=1&b=2' }) }, ['parameter_not_allowed', 'parameter_not_allowed']],
    // What a link's page carries: what its path names, as written, then the names of its data in canonical order
    [
      'order.in_a_link_the_values_of_the_page_then_the_names_of_its_data',
      null,
      { links: { lnk_1: { deep_link: { path: '/wallet/fund?z=1&a=2', data: { m: 1, b: 2 } }, web_url: null } } },
      ['parameter_not_allowed', 'parameter_not_allowed', 'parameter_not_allowed', 'parameter_not_allowed'],
    ],
    // In a link: a web address that is no text doesn't stop the page from being looked at, and the texts are
    // read whether or not the page reads
    ['order.in_a_link_a_web_address_that_is_no_text_does_not_stop_the_page', SETTINGS, { links: { lnk_1: { deep_link: { path: '/home', data: { note: 'Call 0803 123 4567' } }, web_url: 5 } } }, ['invalid_link', 'path_not_allowed', 'contact_details']],
    ['order.in_a_link_the_texts_are_read_when_the_page_does_not_read', null, { links: { lnk_1: { deep_link: { path: 'home', data: { note: 'Call 0803 123 4567' } }, web_url: null } } }, ['invalid_address', 'contact_details']],
    // The digits of a page are counted in its segments, not in what it carries; each value is refused by itself
    ['defaults.app_page_with_a_number_in_a_value', null, { content: button({ type: 'deep_link', path: '/transfer/123?to=4567890' }) }, ['parameter_not_allowed']],
    ['defaults.app_page_with_two_values', null, { content: button({ type: 'deep_link', path: '/wallet/fund?a=1&b=2' }) }, ['parameter_not_allowed', 'parameter_not_allowed']],
    // An app link in its web form that doesn't read as a web address has the sentence of a web address
    ['links.app_link_in_its_web_form_that_is_no_web_address', null, { content: button({ type: 'deep_link', path: 'https://payease.com@evil.example/x' }) }, ['invalid_address']],
    // On a link domain the sentence names the page without what it carries
    ['links.app_link_on_the_link_domain_with_a_value', SETTINGS, { content: button({ type: 'deep_link', path: 'https://go.payease.com/x9f?ref=1' }) }, ['clikgate_link_required']],
    // A value longer than a reason carries is cut, in the reason and in its sentence
    ['limits.a_value_longer_than_a_reason_carries', null, withText({ en: { body: `Visit https://evil.example/${'a'.repeat(150)} now` } }), ['contact_details']],
    ['limits.a_value_as_long_as_a_reason_carries', null, withText({ en: { body: `Visit https://evil.example/${'a'.repeat(99)} now` } }), ['contact_details']],
    // Structure: every mode
    ['structure.message_without_links_and_assets', null, { links: undefined, assets: undefined }, []],
    ['structure.link_button_in_a_message_without_links', null, { links: undefined, content: button({ type: 'clikgate_link', link_id: 'lnk_1' }) }, ['link_not_listed']],
    ['structure.image_in_a_message_without_assets', null, { assets: undefined, content: { schema_version: 1, root: { id: 'r', type: 'container', children: [{ id: 'i', type: 'image', asset_id: 'ias_1', alt: 'a' }] } } }, ['asset_not_listed']],
    ['structure.link_whose_web_address_is_no_text', null, { links: { lnk_1: { deep_link: null, web_url: 5 } } }, ['invalid_link']],
    ['structure.link_whose_page_is_no_text', null, { links: { lnk_1: { deep_link: { path: 5, data: {} }, web_url: null } } }, ['invalid_link']],
    ['structure.web_action_with_wrong_options', SETTINGS, { content: button({ type: 'web', url: 'https://www.payease.com/help', open_in: 'tab', add_utm: 'yes' }) }, ['invalid_action', 'invalid_action']],
    ['structure.deep_link_without_a_page', null, { content: button({ type: 'deep_link', fallback: { url: 5 } }) }, ['invalid_action', 'invalid_action']],
    ['structure.custom_action_with_a_wrong_key_and_values', null, { content: button({ type: 'custom', key: 'Open', values: { a: 'x' } }) }, ['invalid_action']],
    ['structure.custom_action_whose_values_are_a_list', 'custom_actions: ["open_offer?*"]\n', { content: button({ type: 'custom', key: 'open_offer', values: ['x'] }) }, ['invalid_action']],
    ['structure.message_action_without_an_id', null, { content: button({ type: 'message' }) }, ['invalid_action']],
    ['structure.referral_invite_with_a_wrong_program', null, { content: button({ type: 'referral_invite', program_id: 5 }) }, ['invalid_action']],
    ['structure.action_type_that_names_a_member_of_an_object', null, { content: button({ type: 'constructor' }) }, ['unknown_action']],
    ['structure.action_type_proto', null, { content: button({ type: '__proto__' }) }, ['unknown_action']],
    ['structure.action_type_to_string', null, { content: button({ type: 'toString' }) }, ['unknown_action']],
    ['structure.image_id_with_a_line_break', null, { content: { schema_version: 1, root: { id: 'r', type: 'container', children: [{ id: 'i', type: 'image', asset_id: 'ias_good\nias_missing', alt: 'a' }] } }, assets: { ias_good: { width: 1, height: 1, variants: { '1x': { sha256: 'a'.repeat(64), bytes: 10 } } } } }, ['asset_not_listed']],
    ['structure.image_named_like_a_member_of_an_object', null, { content: { schema_version: 1, root: { id: 'r', type: 'container', children: [{ id: 'i', type: 'image', asset_id: '__proto__', alt: 'a' }] } } }, ['asset_not_listed']],
    ['structure.image_bytes_zero', null, { assets: { ias_1: { width: 1, height: 1, variants: { '1x': { sha256: 'a'.repeat(64), bytes: 0 } } } } }, ['invalid_asset']],
    ['structure.image_bytes_at_the_limit', null, { assets: { ias_1: { width: 1, height: 1, variants: { '1x': { sha256: 'a'.repeat(64), bytes: 10485760 } } } } }, []],
    ['structure.image_bytes_over_the_limit', null, { assets: { ias_1: { width: 1, height: 1, variants: { '1x': { sha256: 'a'.repeat(64), bytes: 10485761 } } } } }, ['invalid_asset']],
    ['structure.image_checksum_in_capitals', null, { assets: { ias_1: { width: 1, height: 1, variants: { '1x': { sha256: 'A'.repeat(64), bytes: 10 } } } } }, ['invalid_asset']],
    ['structure.custom_value_types', 'custom_actions: ["open_offer?*"]\n', { content: button({ type: 'custom', key: 'open_offer', values: { offer_id: 'bf', count: 3, urgent: true } }) }, []],
    ['structure.custom_value_that_is_a_list', 'custom_actions: ["open_offer?*"]\n', { content: button({ type: 'custom', key: 'open_offer', values: { offer_id: ['bf'] } }) }, ['invalid_action']],
    ['structure.custom_value_too_long', 'custom_actions: ["open_offer?*"]\n', { content: button({ type: 'custom', key: 'open_offer', values: { offer_id: 'a'.repeat(501) } }) }, ['invalid_action']],
    // A length in characters is a count of code points, whatever unit a runtime counts text in
    ['structure.custom_value_of_five_hundred_code_points', 'custom_actions: ["open_offer?*"]\n', { content: button({ type: 'custom', key: 'open_offer', values: { offer_id: C(0x1f600).repeat(500) } }) }, []],
    ['structure.custom_value_of_five_hundred_and_one_code_points', 'custom_actions: ["open_offer?*"]\n', { content: button({ type: 'custom', key: 'open_offer', values: { offer_id: C(0x1f600).repeat(501) } }) }, ['invalid_action']],
    ['structure.link_data_of_five_hundred_code_points', 'app:\n  paths: ["/offers/*?*"]\n', { content: button({ type: 'clikgate_link', link_id: 'lnk_1' }), links: { lnk_1: { deep_link: { path: '/offers/new', data: { note: C(0x1f600).repeat(500) } }, web_url: null } } }, []],
    ['structure.link_data_of_five_hundred_and_one_code_points', 'app:\n  paths: ["/offers/*?*"]\n', { content: button({ type: 'clikgate_link', link_id: 'lnk_1' }), links: { lnk_1: { deep_link: { path: '/offers/new', data: { note: C(0x1f600).repeat(501) } }, web_url: null } } }, ['invalid_link']],
    // What starts like an address is decided on ASCII letters, in either case, and on no other letter: a long s
    // or a Kelvin sign is not an "s" or a "K", whatever a runtime's case folding says
    ['structure.address_scheme_in_capitals', null, { content: { schema_version: 1, root: { id: 'r', type: 'container', note: 'SMS:+2348031234567', hint: 'JavaScript:alert(1)', children: [] } } }, ['address_outside_action', 'address_outside_action']],
    ['structure.letters_that_only_look_like_a_scheme', null, { content: { schema_version: 1, root: { id: 'r', type: 'container', note: `${C(0x17f)}ms:+2348031234567`, hint: `${C(0x212a)}iosk://pay`, children: [] } } }, []],
    // What a request may cost
    ['limits.text_of_five_thousand_characters', null, withText({ en: { body: 'a '.repeat(2500) } }), []],
    ['limits.text_too_long', null, withText({ en: { body: 'a'.repeat(5001) } }), ['invalid_document']],
    ['limits.text_that_folds_to_too_much', null, withText({ en: { body: C(0xfdfa).repeat(600) } }), ['invalid_document']],
    // Every filled-in form of a text is read, so they are bounded together: here five fallback texts make 31
    // forms of one text, of exactly 400,000 characters in all, and of 31 more with one more character in the text
    ['limits.text_as_shown_at_the_bound', null, shown(''), []],
    ['limits.too_much_text_as_shown', null, shown('!'), ['invalid_document']],
    ['limits.too_many_actions', null, { content: { schema_version: 1, root: { id: 'r', type: 'container', children: Array.from({ length: 201 }, (_, index) => ({ id: `b${index}`, type: 'button', text: 'cta', action: { type: 'close' } })) } } }, ['invalid_document']],
    ['limits.more_than_twenty_reasons', null, withText({ en: Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`t${String(index).padStart(2, '0')}`, `Call 0803 123 45${String(index).padStart(2, '0')}`])) }), Array.from({ length: 20 }, () => 'contact_details')],
    // The order of the reasons is the order of the text, whatever a runtime does with keys that look like numbers
    ['order.keys_that_look_like_numbers', null, withText({ en: { 2: 'Call 0803 123 4502', 10: 'Call 0803 123 4510', 1: 'Call 0803 123 4501', a: 'Call 0803 123 4500' } }), ['contact_details', 'contact_details', 'contact_details', 'contact_details']],
    [
      'order.links_then_the_message_then_images',
      null,
      {
        content: { schema_version: 1, root: { id: 'r', type: 'container', children: [{ id: 'b', type: 'button', text: 'cta', action: { type: 'web', url: 'https://evil.example/' } }, { id: 'i', type: 'image', asset_id: 'ias_9', alt: 'a' }] } },
        links: { lnk_1: { deep_link: null, web_url: 'https://evil.example/claim' } },
        translations: { en: { body: 'Call 0803 123 4567' } },
      },
      ['domain_not_allowed', 'domain_not_allowed', 'contact_details', 'asset_not_listed'],
    ],
  ];
  const out = cases.map(([name, settings, change, codes, linkDomains]) => {
    const built = message({}, change);
    // A part of the message that a case gives as undefined is left out of the document
    for (const key of Object.keys(built.message)) if (built.message[key] === undefined) delete built.message[key];
    const textOf = core.canonicalize(built);
    const read = core.readMessageDocument(textOf);
    const found = core.checkMessage(read.document, settings === null ? core.loadRules(null) : core.parseRules(settings), 0, true, linkDomains === undefined ? {} : { linkDomains });
    expectEqual(found.map((reason) => reason.code), codes, `check ${name}`);
    return { name, settings, link_domains: linkDomains ?? [], document: textOf, enforce: true, reasons: found };
  });
  const paths = (name) => out.find((item) => item.name === name).reasons.map((reason) => reason.path);
  expectEqual(paths('order.keys_that_look_like_numbers'), ['/message/translations/en/1', '/message/translations/en/10', '/message/translations/en/2', '/message/translations/en/a'], 'reasons in the order of the text');
  expectEqual(paths('order.links_then_the_message_then_images'), ['/message/links/lnk_1/web_url', '/message/content/root/children/0/action/url', '/message/translations/en/body', '/message/content/root/children/1/asset_id'], 'reasons by section');
  expectEqual(out.find((item) => item.name === 'limits.more_than_twenty_reasons').reasons.length, 20, 'a document stops at twenty reasons');
  const button0 = '/message/content/root/children/0/action';
  expectEqual(paths('order.in_a_link_the_web_address_then_the_page_then_its_texts'), ['/message/links/lnk_1/web_url', '/message/links/lnk_1/deep_link/path', '/message/links/lnk_1/deep_link/data/note'], 'reasons inside a link');
  expectEqual(paths('settings.language_not_covered_and_its_text_still_read'), ['/message/translations/ha', '/message/translations/ha/body'], 'a language and its text');
  expectEqual(paths('structure.link_whose_web_address_is_no_text'), ['/message/links/lnk_1/web_url'], 'a web address that is no text');
  expectEqual(paths('structure.link_whose_page_is_no_text'), ['/message/links/lnk_1/deep_link'], 'a page that is no text');
  expectEqual(paths('structure.web_action_with_wrong_options'), [`${button0}/open_in`, `${button0}/add_utm`], 'the fields of a web action');
  expectEqual(paths('structure.deep_link_without_a_page'), [`${button0}/path`, `${button0}/fallback`], 'the fields of a deep link');
  expectEqual(paths('structure.custom_action_with_a_wrong_key_and_values'), [`${button0}/key`], 'the key of a custom action');
  expectEqual(paths('structure.custom_action_whose_values_are_a_list'), [`${button0}/values`], 'the values of a custom action');
  expectEqual(paths('structure.message_action_without_an_id'), [`${button0}/message_id`], 'the message of a message action');
  expectEqual(paths('structure.referral_invite_with_a_wrong_program'), [`${button0}/program_id`], 'the program of a referral invite');
  const first = (name) => out.find((item) => item.name === name).reasons[0];
  expectEqual(Array.from(first('limits.a_value_longer_than_a_reason_carries').value).length, 121, 'a long value is cut to 120 characters and a sign that it was cut');
  expectEqual(first('limits.a_value_as_long_as_a_reason_carries').value, `https://evil.example/${'a'.repeat(99)}`, 'a value of 120 characters is carried whole');
  expectEqual(first('defaults.email_address_in_text').message, 'The English text has an email address: help@evil.example', 'the sentence for an email address');
  expectEqual(first('defaults.social_handle_in_text').message, 'The English text has a social media name: @payease_help', 'the sentence for a handle');
  expectEqual(first('defaults.a_language_named_by_the_first_part_of_its_code').message, 'The English text asks for a PIN, password or other secret: "enter … pin"', 'a language named by the first part of its code');
  expectEqual(first('defaults.a_language_without_a_name').message, 'The zu-ZA text has a phone or account number: 0803 123 4567', 'a language named by its code');
  expectEqual(first('settings.placeholder_not_allowed_in_an_app_page').message, "The text uses {reward_amount}, which your signing rules don't allow", 'the sentence for a placeholder in an address');
  expectEqual(out.find((item) => item.name === 'order.in_a_link_the_values_of_the_page_then_the_names_of_its_data').reasons.map((reason) => reason.value), ['z', 'a', 'b', 'm'], 'the values of a link and the names of its data');
  expectEqual(paths('settings.custom_action_not_listed_whose_values_are_a_list'), [`${button0}/values`], 'a custom action with two faults');
  expectEqual(paths('settings.custom_value_of_the_wrong_kind_under_a_name_that_is_not_allowed'), [`${button0}/values/number`], 'a custom value with two faults');
  expectEqual(first('links.app_link_in_its_web_form_that_is_no_web_address').message, "This web address can't be used: https://payease.com@evil.example/x", 'an app link that is no web address');
  expectEqual(first('links.app_link_that_only_a_web_page_could_be').message, "This app page can't be used: https://evil.example/offers/black-friday#top", 'an app link that only a web page could be');
  expectEqual(paths('structure.web_action_with_a_wrong_option_on_a_domain_that_is_not_allowed'), [`${button0}/url`, `${button0}/open_in`], 'a wrong option next to a refused address');
  expectEqual(paths('order.in_a_link_a_web_address_that_is_no_text_does_not_stop_the_page'), ['/message/links/lnk_1/web_url', '/message/links/lnk_1/deep_link/path', '/message/links/lnk_1/deep_link/data/note'], 'a link whose web address is no text');
  expectEqual(first('links.app_link_on_the_link_domain_with_a_value').message, "go.payease.com is a domain your Clikgate links are on. Use a Clikgate link button, or the page's own path in your app: /x9f", 'the page without what it carries');
  // Automatic mode: only the structure
  for (const [name, change, codes] of [
    ['automatic.rules_are_not_applied', { content: button({ type: 'web', url: 'https://anything.example/x?y=1' }), translations: { en: { body: 'Enter your PIN. Call 0803 123 4567' } } }, []],
    ['automatic.structure_still_is', { content: button({ type: 'clikgate_link', link_id: 'lnk_9' }) }, ['link_not_listed']],
    ['automatic.addresses_must_still_read', { content: button({ type: 'web', url: 'http://anything.example/' }) }, ['invalid_address']],
    ['automatic.an_app_link_on_a_link_domain_is_not_looked_at', { content: button({ type: 'deep_link', path: 'https://payease.ciz.to/x9f' }) }, []],
    ['automatic.an_app_link_must_still_read', { content: button({ type: 'deep_link', path: 'https://payease.ciz.to/x9f#top' }) }, ['invalid_address']],
    ['automatic.link_domains_and_translation_keys_are_not_looked_at', { content: { schema_version: 1, root: { id: 'r', type: 'container', children: [{ id: 't', type: 'text', text: 'title', translation_key: 'any.key' }, { id: 'b', type: 'button', text: 'cta', action: { type: 'web', url: 'https://ciz.to/x9f' } }] } } }, []],
    ['automatic.sizes_still_count', { translations: { en: { body: 'a'.repeat(5001) } } }, ['invalid_document']],
  ]) {
    const textOf = core.canonicalize(message({}, change));
    const found = core.checkMessage(core.readMessageDocument(textOf).document, core.loadRules({ mode: 'automatic' }), 0, false);
    expectEqual(found.map((reason) => reason.code), codes, `check ${name}`);
    out.push({ name, settings: 'mode: automatic\n', link_domains: [], document: textOf, enforce: false, reasons: found });
  }
  return out;
}

export async function rules() {
  const files = settingsFiles();
  return {
    'text.json': text(),
    'corpus.json': {
      description:
        'A corpus for the text rules and for the values a phone fills in (SPEC.md, "Text rules", "Values filled in on the phone"), made by a seeded generator from the word lists of data.json: it says nothing about what a good text is, and exactly where each rule stops. settings: what every text of `texts` is read with (the built-in lists of every language, with these words added; `contact_details` and `domains` are what is allowed in text). texts: for each text, its `direction`, and, unless that is "refused", the requests for secrets, the blocked words and the contact details found in it, in the forms text.json describes; `joined_placeholders` are the placeholders written against what stands next to them, found in the folded text. values: whether a phone may put `value` into a text in place of the placeholder `name`. edges: one named case at each edge of a rule, read with the built-in lists of every language and nothing added: `rule` is secret_requests, blocked_words (with `blocked_words` as the list) or contact_details (nothing allowed), and `found` is the answer.',
      ...corpus(),
    },
    'addresses.json': addresses(),
    'rules.json': {
      description:
        'The settings file and the checks before signing (SPEC.md, "The settings file", "Checks before signing"). settings: reading `yaml` gives `settings` (the lists as read; word lists are in text.json). invalid_settings: reading `yaml` fails on `error.line` with `error.message` (line 0: no single line is at fault); one case holds a secret key text, stored in pieces (`yaml_parts`, join them). invalid_settings_bytes: a file is read as bytes; bytes that are not UTF-8 stop the load on `error_line` (null: the file reads). settings_in_code: the same settings given as an object read as `read`; a null or missing value is a setting that was not given, and `digest` is "sha256:" and the SHA-256 of the canonical JSON of what was given. invalid_settings_in_code: objects that do not read. redacted_messages: what a configuration error says once anything that could be a key is taken out of it (join `message_parts`): a text starting cgsk_ or cgrk_ becomes that prefix and "…", a run of 40 or more of a to z and 2 to 7 is cut after 4, and an unbroken run of more than 60 characters is cut after 12. defaults: the built-in rules. delivery_settings: the ceilings of the signed delivery settings ("delivery"), which reading `yaml`, or the object `settings_in_code` (null: nothing given), gives as `delivery`. checks: checking the message `document` with `settings` (null: the built-in rules), with the Clikgate link domains `link_domains` named by the request, and `enforce` (false in automatic mode: structure and sizes only) gives exactly `reasons`, in this order.',
      settings: files.valid,
      invalid_settings: files.invalid,
      invalid_settings_bytes: files.bytes,
      settings_in_code: files.inCode,
      invalid_settings_in_code: files.invalidInCode,
      redacted_messages: files.redacted,
      defaults: files.defaults,
      delivery_settings: files.delivery,
      checks: checks(),
    },
  };
}
