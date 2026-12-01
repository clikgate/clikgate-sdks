// Vectors for the rules: text folding, requests for secrets, blocked words, contact details, addresses, the
// settings file and the checks a message goes through before it is signed.
import { core, data, expectEqual } from './common.mjs';
import { message } from './formats.mjs';

const ALL = data.REQUEST_LANGUAGES;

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
  ].map((value) => ({ text: value, folded: core.fold(value) }));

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
  ];
  const everything = core.secretRequestRules(ALL);
  const requests = requestCases.map(([value, found]) => {
    expectEqual(core.secretRequests(value, everything, none), found, `request for a secret in "${value}"`);
    return { text: value, found };
  });
  const tuned = [
    { name: 'only_french_lists', text: 'Shigar da PIN ɗinka', languages: ['fr'], secret_words: [], request_words: [], allowed_phrases: [], found: [] },
    { name: 'only_french_lists_french_text', text: 'Entrez votre code PIN', languages: ['fr'], secret_words: [], request_words: [], allowed_phrases: [], found: ['entrez … code pin'] },
    { name: 'rule_off', text: 'Enter your PIN', languages: [], secret_words: [], request_words: [], allowed_phrases: [], found: [] },
    { name: 'an_extra_secret_word', text: 'Enter your token code', languages: ['en'], secret_words: ['token code'], request_words: [], allowed_phrases: [], found: ['enter … token code'] },
    { name: 'an_extra_request_word', text: 'WhatsApp us your OTP', languages: ['en'], secret_words: [], request_words: ['whatsapp'], allowed_phrases: [], found: ['whatsapp … otp'] },
    { name: 'inside_an_allowed_phrase', text: 'Confirm your BVN to upgrade your account', languages: ALL, secret_words: [], request_words: [], allowed_phrases: ['Confirm your BVN to upgrade'], found: [] },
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
    { text: 'Pín pẹ̀lú àwọn ọ̀rẹ́ rẹ', blocked_words: ['pin'], allowed_phrases: [], found: [] },
    { text: 'Pin pelu awon ore re', blocked_words: ['pin'], allowed_phrases: [], found: ['pin'] },
    { text: 'oro asina, ọ̀rọ̀ aṣínà', blocked_words: ['ọ̀rọ̀ aṣínà'], allowed_phrases: [], found: ['ọ̀rọ̀ aṣínà'] },
    { text: 'Numero de carte', blocked_words: ['numéro de carte'], allowed_phrases: [], found: ['numéro de carte'] },
    { text: 'Win a free spin today', blocked_words: ['free spin', 'jackpot'], allowed_phrases: [], found: ['free spin'] },
    { text: 'Win a free. Spin today', blocked_words: ['free spin'], allowed_phrases: [], found: [] },
    { text: '请输入密码。', blocked_words: ['密码'], allowed_phrases: [], found: ['密码'] },
    { text: 'Anything goes here', blocked_words: [], allowed_phrases: [], found: [] },
  ].map((item) => {
    expectEqual(core.blockedWords(item.text, core.wordList(item.blocked_words, item.allowed_phrases)), item.found, `blocked words in "${item.text}"`);
    return item;
  });

  const number = (value) => ({ kind: 'phone_or_account_number', value });
  const contacts = [
    { text: 'Call 0803 123 4567 now', allow: [], domains: [], found: [number('0803 123 4567')] },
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
    { text: 'Thanks.It works. Sign in to see more', allow: [], domains: [], found: [] },
    { text: 'DM @fake_support or @payease', allow: ['@payease'], domains: [], found: [{ kind: 'social_handle', value: '@fake_support' }] },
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

  return {
    description:
      'The text rules (SPEC.md, "Text rules"), with the tables of data.json. fold: a text folded for matching. secret_requests: with every built-in language list on, the requests for secrets found in a text, each as "<request word> … <secret word>" in the lists\' spelling; an empty list means the text passes. The first two are launch templates and must pass. secret_requests_tuned: the same with chosen languages, extra words and allowed phrases. blocked_words: the organisation\'s own blocked words found in a text. contact_details: what is found, in the order found; `allow` is text.contact_details and `domains` is web.domains of the settings. placeholders: the {names} a text asks the phone to fill in.',
    fold,
    secret_requests: requests,
    secret_requests_tuned: tuned,
    blocked_words: blocked,
    contact_details: contacts,
    placeholders,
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
  return {
    description:
      'Addresses (SPEC.md, "Addresses"). web: reading a web address gives `read`, or fails with `problem`. app_paths and app_links: the same for an app path and for scheme://… (read as the path "/" + what follows the slashes; `scheme` is null when the text does not start with one). domains: whether a host is allowed by the patterns `domain_patterns`. path_matches: with the listed `path_patterns`, the parameter names a path may carry (from every pattern it matches; ["*"] is any; null when it matches none). invalid_*: patterns the settings file refuses. action_patterns: reading a custom action entry.',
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
  };
}

export const SETTINGS = `# clikgate-signing.yaml
version: 1
mode: rules
organization: org_01JE0000000000000000000000

web:
  domains: [payease.com, "*.payease.com"]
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
    secret_words: ["token code"]
  blocked_words: ["jackpot"]
  allowed_phrases: ["Confirm your BVN to upgrade"]
  contact_details: ["0700 729 3273", "help@payease.com", "*737#", "@payease"]
  placeholders: [campaign_name, first_name_of_referrer]

languages: [en, yo, fr]

publishers:
  email_domains: [payease.com]
  roles: [owner, admin, marketing]

limits:
  requests_per_hour: 600
`;

const summary = (settings) => ({
  mode: settings.mode,
  organization: settings.organization,
  web: { domains: settings.web.domains.map((item) => (item.subdomains ? `*.${item.host}` : item.host)), parameters: settings.web.parameters },
  app: { schemes: settings.app.schemes, paths: settings.app.paths, other_paths: settings.app.otherPaths },
  custom_actions: settings.customActions,
  placeholders: settings.text.placeholders,
  languages: settings.languages,
  publishers: { email_domains: settings.publishers.emailDomains, roles: settings.publishers.roles },
  approval: {
    test_messages: settings.approval.testMessages,
    timeout_hours: settings.approval.timeoutHours,
    webhook: settings.approval.webhook === null ? null : { url: settings.approval.webhook.url, secret_env: settings.approval.webhook.secretEnv },
    links:
      settings.approval.links === null
        ? null
        : { base_url: settings.approval.links.baseUrl, slack_webhook_env: settings.approval.links.slackWebhookEnv, notify_webhook: settings.approval.links.notifyWebhook },
  },
  limits: { requests_per_hour: settings.limits.requestsPerHour },
  keys: settings.keys,
  public_keys: settings.publicKeys.map((key) => key.text),
});

function settingsFiles() {
  const valid = [
    ['empty_file', ''],
    ['comments_only', '# nothing set\n\n   # still nothing\n'],
    ['document_start', '---\nmode: automatic\n'],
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
  ].map(([name, yaml]) => ({ name, yaml, settings: summary(core.parseRules(yaml)) }));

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
    ['webhook_and_links', 'approval:\n  webhook:\n    url: https://a.example/x\n    secret_env: S\n  links:\n    base_url: https://a.example/y\n    notify_webhook: https://a.example/z\n', 0],
    ['links_without_a_way_to_send_them', 'approval:\n  links:\n    base_url: https://a.example/y\n', 0],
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
  return { valid, invalid, defaults: summary(core.loadRules(null)) };
}

const button = (action) => ({ schema_version: 1, root: { id: 'root', type: 'container', children: [{ id: 'b', type: 'button', text: 'cta', action }] } });
const withText = (translations) => ({ translations });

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
    ['defaults.clikgate_link_with_data', null, { content: button({ type: 'clikgate_link', link_id: 'lnk_1' }), links: { lnk_1: { deep_link: { path: '/transfer', data: { to: '0123456789' } }, web_url: null } } }, ['parameter_not_allowed']],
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
    ['settings.https_app_link', SETTINGS, { content: button({ type: 'deep_link', path: 'https://go.payease.com/offers/black-friday' }) }, []],
    ['settings.https_app_link_to_an_unlisted_page', SETTINGS, { content: button({ type: 'deep_link', path: 'https://go.payease.com/transfer?to=0123456789' }) }, ['path_not_allowed']],
    ['settings.web_page', SETTINGS, { content: button({ type: 'web', url: 'https://www.payease.com/help?utm_source=clikgate&ref=x', open_in: 'browser' }) }, []],
    ['settings.web_page_with_an_unlisted_parameter', SETTINGS, { content: button({ type: 'web', url: 'https://payease.com/go?url=https%3A%2F%2Fevil.example' }) }, ['parameter_not_allowed']],
    ['settings.web_page_on_another_domain', SETTINGS, { content: button({ type: 'web', url: 'https://payease.com.evil.example/' }) }, ['domain_not_allowed']],
    ['settings.custom_action', SETTINGS, { content: button({ type: 'custom', key: 'open_offer', values: { offer_id: 'bf-2026' } }) }, []],
    ['settings.custom_action_with_an_unlisted_value', SETTINGS, { content: button({ type: 'custom', key: 'open_kyc', values: { number: '08031234567' } }) }, ['parameter_not_allowed']],
    ['settings.custom_action_value_with_a_phone_number', SETTINGS, { content: button({ type: 'custom', key: 'open_offer', values: { offer_id: 'call 08031234567' } }) }, ['contact_details']],
    ['settings.allowed_contact_details', SETTINGS, withText({ en: { body: 'Call 0700 729 3273, dial *737# or write to help@payease.com. Follow @payease. See payease.com/help' } }), []],
    ['settings.allowed_phrase', SETTINGS, withText({ en: { body: 'Confirm your BVN to upgrade your account' } }), []],
    ['settings.blocked_word', SETTINGS, withText({ en: { body: 'Hit the jackpot this Friday' } }), ['blocked_word']],
    ['settings.extra_secret_word', SETTINGS, withText({ en: { body: 'Enter your token code' } }), ['secret_request']],
    ['settings.placeholder_not_allowed', SETTINGS, withText({ en: { body: 'Welcome from {partner_display_name}' } }), ['placeholder_not_allowed']],
    ['settings.language_not_covered', SETTINGS, withText({ en: { body: 'Hello' }, ha: { body: 'Sannu' }, 'en-NG': { body: 'Hello' } }), ['language_not_allowed']],
  ];
  const out = cases.map(([name, settings, change, codes]) => {
    const textOf = core.canonicalize(message({}, change));
    const read = core.readMessageDocument(textOf);
    const found = core.checkMessage(read.document, settings === null ? core.loadRules(null) : core.parseRules(settings), 0, true);
    expectEqual(found.map((reason) => reason.code), codes, `check ${name}`);
    return { name, settings, document: textOf, enforce: true, reasons: found };
  });
  // Automatic mode: only the structure
  for (const [name, change, codes] of [
    ['automatic.rules_are_not_applied', { content: button({ type: 'web', url: 'https://anything.example/x?y=1' }), translations: { en: { body: 'Enter your PIN. Call 0803 123 4567' } } }, []],
    ['automatic.structure_still_is', { content: button({ type: 'clikgate_link', link_id: 'lnk_9' }) }, ['link_not_listed']],
    ['automatic.addresses_must_still_read', { content: button({ type: 'web', url: 'http://anything.example/' }) }, ['invalid_address']],
  ]) {
    const textOf = core.canonicalize(message({}, change));
    const found = core.checkMessage(core.readMessageDocument(textOf).document, core.loadRules({ mode: 'automatic' }), 0, false);
    expectEqual(found.map((reason) => reason.code), codes, `check ${name}`);
    out.push({ name, settings: 'mode: automatic\n', document: textOf, enforce: false, reasons: found });
  }
  return out;
}

export async function rules() {
  const files = settingsFiles();
  return {
    'text.json': text(),
    'addresses.json': addresses(),
    'rules.json': {
      description:
        'The settings file and the checks before signing (SPEC.md, "The settings file", "Checks before signing"). settings: reading `yaml` gives `settings` (the lists as read; word lists are in text.json). invalid_settings: reading `yaml` fails on `error.line` with `error.message` (line 0: no single line is at fault); one case holds a secret key text, stored in pieces (`yaml_parts`, join them). defaults: the built-in rules. checks: checking the message document `document` with the settings `settings` (null: the built-in rules) gives exactly `reasons`, in this order; an empty list means it may be signed. `enforce` false is the automatic mode: structure only.',
      settings: files.valid,
      invalid_settings: files.invalid,
      defaults: files.defaults,
      checks: checks(),
    },
  };
}
