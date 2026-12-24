// Runs every message signing vector file against the signing core built into this SDK, reading every section of
// every file, as the core's own runner does. The same files run in every Clikgate server SDK.
/* eslint-disable @typescript-eslint/no-explicit-any -- vector files are untyped JSON */
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import { test } from 'node:test';
import {
  CanonicalError,
  KeyError,
  RulesError,
  SigningWorker,
  TABLE_VERSION,
  UNICODE_VERSION,
  acceptPlaceholderValue,
  acceptRevocation,
  acceptSettings,
  acceptWithdrawal,
  addressAllowed,
  backoffMs,
  blockedWords,
  canonicalize,
  chatText,
  checkMessage,
  checkRequestSignature,
  clientAddress,
  contactAllowances,
  contactDetails,
  createApi,
  createSigner,
  vaultResolver,
  type FetchLike,
  deepLinkTarget,
  displayOrders,
  documentsDigest,
  domainAllowed,
  ecdsaDerToRaw,
  ecdsaRawToDer,
  capitalsApart,
  fold,
  isCanonicalNumber,
  isClikgateLinkHost,
  isEmail,
  isSharedSuffix,
  joinedPlaceholders,
  loadRules,
  lowS,
  localSigningKey,
  makePublicKey,
  makeSecretKey,
  formatSecretKey,
  mayShowNow,
  messageLimit,
  newAppState,
  parseCanonical,
  parsePublicKey,
  parseRules,
  parseSecretKey,
  pathParameters,
  placeholdersIn,
  previewWithEnd,
  publicKeyOf,
  readActionPattern,
  readAddressRange,
  readAppLink,
  readAppPath,
  readDomainPattern,
  readLeaseAnswer,
  readMessageDocument,
  readPathPattern,
  readRevocationNotice,
  readServiceAddress,
  readSettingsDocument,
  readSetupCheck,
  readVaultReference,
  readWebAddress,
  readWithdrawalNotice,
  redact,
  routeHandler,
  schemeOf,
  secretRequestRules,
  secretRequests,
  settingsInForce,
  signAwsRequest,
  signDocument,
  signingInput,
  splitKeyList,
  textDirection,
  trustedKeys,
  valueLetterBase,
  valueContactWords,
  valueRequestWords,
  valueSecretWords,
  verifyDocument,
  verifyManifest,
  verifyMessage,
  withFallbacks,
  wordList,
  type CanonicalValue,
} from '../../../src/signing/core/index.js';
import { sha256 } from '../../../src/signing/core/bytes.js';
import * as data from '../../../src/signing/core/data.js';
import { KEYS, key, vectors } from './helpers.js';

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const fromHex = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'hex'));
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** {"$decimal": "1.5"} back to the number it stands for. */
function decode(value: any): CanonicalValue {
  if (Array.isArray(value)) return value.map(decode);
  if (typeof value === 'object' && value !== null) {
    if (typeof value.$decimal === 'string') return Number(value.$decimal);
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, decode(item)]));
  }
  return value as CanonicalValue;
}
const codeOf = (run: () => unknown): string => {
  try {
    run();
    return 'accepted';
  } catch (error) {
    return error instanceof CanonicalError || error instanceof KeyError ? error.code : 'threw';
  }
};

test('canonical.json', () => {
  const file = vectors('canonical.json');
  for (const item of file.valid) {
    assert.equal(canonicalize(decode(item.value)), item.text, item.name);
    assert.deepEqual(plain(parseCanonical(item.text)), plain(decode(item.value)), item.name);
    assert.deepEqual(plain(parseCanonical(utf8(item.text))), plain(decode(item.value)), item.name);
  }
  for (const item of file.invalid) assert.equal(codeOf(() => parseCanonical(item.text)), item.error, item.name);
  for (const item of file.invalid_bytes) assert.equal(codeOf(() => parseCanonical(new Uint8Array(Buffer.from(item.bytes_base64, 'base64')))), item.error, item.name);
  for (const item of file.sizes) assert.equal(codeOf(() => parseCanonical(`"${item.unit.repeat(item.times)}"`)), item.error ?? 'accepted', item.name);
  for (const item of file.byte_sizes) assert.equal(codeOf(() => parseCanonical(new Uint8Array(item.times).fill(item.byte))), item.error, item.name);
  for (const item of file.numbers) assert.equal(isCanonicalNumber(item.literal), item.canonical, item.literal);
  const special: Record<string, number> = { NaN: Number.NaN, Infinity: Number.POSITIVE_INFINITY, '-0': -0, '0.30000000000000004': 0.1 + 0.2, '9007199254740992': 9007199254740992 };
  for (const item of file.writer_refuses) {
    const value = typeof item.value === 'string' ? item.value : special[item.value.$special];
    assert.equal(codeOf(() => canonicalize({ value })), item.error, item.name);
  }
});

test('keys.json', () => {
  const file = vectors('keys.json');
  for (const item of file.keys) {
    const secret = makeSecretKey(item.role, item.algorithm, fromHex(item.secret_hex));
    const text = item.secret_parts.join('');
    assert.match(text, new RegExp(`^${file.secret_scanning_pattern}$`), item.name);
    assert.equal(formatSecretKey(secret), text, item.name);
    assert.deepEqual(parseSecretKey(text), secret, item.name);
    const publicKey = publicKeyOf(secret);
    assert.equal(hex(publicKey.bytes), item.public_hex, item.name);
    assert.equal(publicKey.text, item.public, item.name);
    assert.equal(publicKey.keyId, item.key_id, item.name);
    assert.deepEqual(parsePublicKey(item.public), makePublicKey(item.role, item.algorithm, fromHex(item.public_hex)), item.name);
  }
  for (const item of file.invalid_secret) assert.equal(codeOf(() => parseSecretKey(item.text_parts.join(''))), item.error, item.name);
  for (const item of file.invalid_public) assert.equal(codeOf(() => parsePublicKey(item.text_parts.join(''))), item.error, item.name);
});

test('signatures.json', async () => {
  const file = vectors('signatures.json');
  for (const item of file.signing_inputs) {
    assert.equal(Buffer.from(signingInput(item.purpose, item.key_id, utf8(item.document))).toString('utf8'), item.signing_input);
  }
  for (const item of file.signed) {
    const made = await signDocument(key(item.key).signingKey, item.purpose, utf8(item.document));
    if (item.deterministic) assert.deepEqual(made, item.signature, item.key);
    assert.equal(verifyDocument(key(item.key).publicKey, item.purpose, utf8(item.document), made), true, item.key);
    assert.equal(verifyDocument(key(item.key).publicKey, item.purpose, utf8(item.document), item.signature), true, item.key);
  }
  for (const item of file.verify) assert.equal(verifyDocument(parsePublicKey(item.public_key), item.purpose, utf8(item.document), item.signature), item.valid, item.name);
  for (const item of file.ecdsa_der) {
    const raw = ecdsaDerToRaw(fromHex(item.der_hex));
    assert.equal(raw === null ? null : hex(raw), item.raw_hex, item.name);
    if (raw !== null) assert.equal(hex(ecdsaRawToDer(raw)), item.der_hex, item.name);
  }
  for (const item of file.low_s) assert.equal(hex(lowS(fromHex(item.signature_hex))), item.low_s_hex);
  // The known answers of the primitives: check the platform's library with these before anything else
  const ed = localSigningKey(makeSecretKey('live', 'ed25519', fromHex(file.raw_ed25519.seed_hex)));
  assert.equal(hex(ed.publicKey.bytes), file.raw_ed25519.public_hex);
  assert.equal(hex(await ed.sign(fromHex(file.raw_ed25519.message_hex))), file.raw_ed25519.signature_hex);
  const ec = publicKeyOf(makeSecretKey('live', 'p256', fromHex(file.raw_p256.scalar_hex)));
  assert.equal(hex(ec.bytes), file.raw_p256.public_hex);
  // The same known answers through node:crypto, as the core uses it
  const seed = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(file.raw_ed25519.seed_hex, 'hex')]), format: 'der', type: 'pkcs8' });
  assert.equal(hex(cryptoSign(null, fromHex(file.raw_ed25519.message_hex), seed)), file.raw_ed25519.signature_hex);
  const spki = createPublicKey({ key: Buffer.concat([Buffer.from('3059301306072a8648ce3d020106082a8648ce3d03010703420004', 'hex'), Buffer.from(ec.bytes)]), format: 'der', type: 'spki' });
  assert.ok(cryptoVerify('sha256', utf8(file.raw_p256.message), { key: spki, dsaEncoding: 'ieee-p1363' }, fromHex(file.raw_p256.signature_hex)));
});

test('documents.json', () => {
  const file = vectors('documents.json');
  for (const item of file.messages) {
    assert.equal(canonicalize(decode(item.document)), item.text, item.name);
    assert.equal(readMessageDocument(item.text).ok, true, item.name);
  }
  for (const item of file.invalid_messages) {
    const read = readMessageDocument(item.text);
    assert.deepEqual(read.ok ? null : read.problem, item.problem, item.name);
  }
  for (const item of file.request_messages) {
    const read = readMessageDocument(item.text, 'request');
    assert.deepEqual(read.ok ? null : read.problem, item.problem, item.name);
  }
  for (const item of file.signed_previews) assert.equal(previewWithEnd(item.text, item.not_after), item.signed);
  for (const item of file.revocations) {
    const read = readRevocationNotice(item.text);
    assert.deepEqual(read.ok ? null : read.problem, item.problem, item.name);
  }
  for (const item of file.setup_checks) {
    const read = readSetupCheck(item.text);
    assert.deepEqual(read.ok ? null : read.problem, item.problem, item.name);
  }
  for (const item of file.digests) assert.equal(documentsDigest(item.documents), item.documents_sha256);
});

test('browser-keygen.json', () => {
  // The browser key module isn't part of a server SDK; its answers must come out of the core's own key functions
  const file = vectors('browser-keygen.json');
  for (const item of file.encode) {
    const secret = makeSecretKey(item.role, item.algorithm, fromHex(item.secret_hex));
    const publicKey = publicKeyOf(secret);
    assert.equal(hex(publicKey.bytes), item.public_hex, item.name);
    assert.deepEqual([formatSecretKey(secret), publicKey.text, publicKey.keyId], [item.secret_parts.join(''), item.public, item.key_id], item.name);
  }
  for (const item of file.read_public_key) {
    let read: { role: string; algorithm: string; key_id: string } | null;
    try {
      const parsed = parsePublicKey(item.text_parts.join(''));
      read = { role: parsed.role, algorithm: parsed.algorithm, key_id: parsed.keyId };
    } catch {
      read = null;
    }
    assert.deepEqual(read, item.result, item.name);
  }
});

test('data.json and fold.json', () => {
  // The tables a port uses are these files. Here the reference's own tables are held to them, one by one
  const file = vectors('data.json');
  const foldFile = vectors('fold.json');
  assert.equal(file.unicode_version, UNICODE_VERSION);
  assert.equal(file.table_version, TABLE_VERSION);
  assert.equal(foldFile.unicode_version, UNICODE_VERSION);
  assert.equal(foldFile.table_version, TABLE_VERSION);
  assert.deepEqual(foldFile.remove, data.FOLD_REMOVE);
  assert.equal(Object.keys(foldFile.map).length, data.FOLD_MAP.size);
  for (const [from, to] of Object.entries(foldFile.map as Record<string, string>)) {
    const expected = String.fromCodePoint(...to.split(' ').map((item) => parseInt(item, 16)));
    assert.equal(data.FOLD_MAP.get(parseInt(from, 16)), expected, from);
    // Folding a folded text changes nothing
    assert.equal(fold(expected), expected, from);
  }
  for (const item of foldFile.samples) assert.equal(fold(item.text), item.folded);
  const same: Array<[unknown, unknown]> = [
    [file.marks, data.MARKS],
    [file.separators, data.SEPARATORS],
    [file.right_to_left, data.RIGHT_TO_LEFT],
    [file.left_to_right, data.LEFT_TO_RIGHT],
    [file.european_numbers, data.EUROPEAN_NUMBERS],
    [file.nonspacing_marks, data.NONSPACING_MARKS],
    [file.capitals, data.CAPITALS],
    [file.small_letters, data.SMALL_LETTERS],
    [file.line_controls, data.LINE_CONTROLS],
    [file.pauses, Array.from(data.PAUSES)],
    [file.quotes, Array.from(data.QUOTES)],
    [file.word_joiners, Array.from(data.WORD_JOINERS)],
    [file.open_words, data.OPEN_WORDS],
    [file.direction_overrides, data.DIRECTION_OVERRIDES],
    [file.direction_marks, data.DIRECTION_MARKS],
    [file.right_to_left_marks, data.RIGHT_TO_LEFT_MARKS],
    [file.left_to_right_mark, data.LEFT_TO_RIGHT_MARK],
    [file.line_ends, Array.from(data.LINE_ENDS)],
    [file.number_joiners, Array.from(data.NUMBER_JOINERS)],
    [file.number_signs, data.NUMBER_SIGNS],
    [file.number_dashes, Array.from(data.NUMBER_DASHES)],
    [file.skeleton, data.SKELETON],
    [file.inner_signs, Array.from(data.INNER_SIGNS)],
    [file.joined_middle, data.JOINED_MIDDLE],
    [file.unspaced_scripts, data.UNSPACED_SCRIPTS],
    [file.clause_ends, Array.from(data.CLAUSE_ENDS)],
    [file.question_marks, Array.from(data.QUESTION_MARKS)],
    [file.commas, Array.from(data.COMMAS)],
    [file.line_breaks, Array.from(data.LINE_BREAKS)],
    [file.spaces, Array.from(data.SPACES)],
    [file.other_spaces, data.OTHER_SPACES],
    [[file.request_reach, file.request_gap, file.report_reach, file.negation_reach, file.condition_reach, file.warning_reach], [data.REQUEST_REACH, data.REQUEST_GAP, data.REPORT_REACH, data.NEGATION_REACH, data.CONDITION_REACH, data.WARNING_REACH]],
    [file.secret_words, data.SECRET_WORDS],
    [file.request_words, data.REQUEST_WORDS],
    [file.request_languages, data.REQUEST_LANGUAGES],
    [file.currency_signs, Array.from(data.CURRENCY_SIGNS)],
    [file.currency_words, data.CURRENCY_WORDS],
    [file.currency_prefixes, data.CURRENCY_PREFIXES],
    [file.digit_letters, data.DIGIT_LETTERS],
    [file.tld_list_version, data.TLD_LIST_VERSION],
    [file.top_level_domains, data.TOP_LEVEL_DOMAINS],
    [file.unicode_top_level_domains, data.UNICODE_TOP_LEVEL_DOMAINS],
    [file.clikgate_link_domains, data.CLIKGATE_LINK_DOMAINS],
    [file.shared_suffixes, data.SHARED_SUFFIXES],
    [file.shared_second_levels, data.SHARED_SECOND_LEVELS],
    [file.unsafe_schemes, data.UNSAFE_SCHEMES],
    [file.placeholders, data.PLACEHOLDERS],
    [file.placeholder_values, data.PLACEHOLDER_VALUES],
    [file.placeholder_signs, Array.from(data.PLACEHOLDER_SIGNS)],
    [file.placeholder_soft_signs, Array.from(data.PLACEHOLDER_SOFT_SIGNS)],
    [file.max_shown_text_code_points, data.MAX_SHOWN_TEXT_CODE_POINTS],
    [file.utm_parameters, data.UTM_PARAMETERS],
    [file.schema_versions, data.SCHEMA_VERSIONS],
    [file.language_names, data.LANGUAGE_NAMES],
    [[file.max_text_code_points, file.max_document_text_code_points, file.max_texts, file.max_actions], [data.MAX_TEXT_CODE_POINTS, data.MAX_DOCUMENT_TEXT_CODE_POINTS, data.MAX_TEXTS, data.MAX_ACTIONS]],
    [file.value_marks, data.VALUE_MARKS],
    [file.value_max_marks, data.VALUE_MAX_MARKS],
    [file.value_secret_words, valueSecretWords()],
    [file.value_request_words, valueRequestWords()],
    [file.value_held_words, data.VALUE_HELD_WORDS],
    [file.value_contact_words, valueContactWords()],
    [file.value_years, data.VALUE_YEARS],
    [file.value_abbreviations, data.VALUE_ABBREVIATIONS],
  ];
  for (const [fromFile, fromCore] of same) assert.deepEqual(fromFile, plain(fromCore));
  for (const [name, shape] of Object.entries(data.VALUE_SHAPES)) {
    assert.deepEqual(file.value_shapes[name], { max_characters: shape.maxCharacters, max_words: shape.maxWords, max_digits: shape.maxDigits, year: shape.year, phrase: shape.phrase, punctuation: Array.from(shape.punctuation) });
  }
  // What a phone reads each letter of a value as
  file.value_letters.forEach((script: any, index: number) => {
    const own = data.VALUE_SCRIPTS[index];
    assert.ok(own !== undefined && own.name === script.script);
    assert.deepEqual(script.marks, own.marks);
    assert.deepEqual(script.ranges.map((range: any) => [range.from, range.to]), own.ranges);
    for (const range of script.ranges) {
      for (let point = range.from; point <= range.to; point += 1) assert.equal(valueLetterBase(point), range.bases === undefined ? '.' : range.bases[point - range.from], `U+${point.toString(16)}`);
    }
  });
});

test('text.json', () => {
  const file = vectors('text.json');
  for (const item of file.fold) assert.equal(fold(item.text), item.folded);
  for (const item of file.set_apart) {
    assert.equal(capitalsApart(item.text), item.apart, item.text);
    assert.equal(fold(item.apart, true), item.folded, item.text);
  }
  for (const item of file.directions) assert.equal(textDirection(item.text), item.direction, JSON.stringify(item.text));
  for (const item of file.display_orders) {
    const orders = displayOrders(item.text);
    assert.deepEqual({ from_left: orders.fromLeft, from_right: orders.fromRight }, { from_left: item.from_left, from_right: item.from_right }, JSON.stringify(item.text));
  }
  const everything = secretRequestRules(vectors('data.json').request_languages);
  const none = wordList([], []);
  for (const item of file.secret_requests) assert.deepEqual(secretRequests(item.text, everything, none), item.found, item.text);
  for (const item of file.secret_requests_tuned) {
    assert.deepEqual(secretRequests(item.text, secretRequestRules(item.languages, item.secret_words, item.request_words), wordList([], item.allowed_phrases)), item.found, item.name);
  }
  for (const item of file.blocked_words) assert.deepEqual(blockedWords(item.text, wordList(item.blocked_words, item.allowed_phrases)), item.found, item.text);
  for (const item of file.contact_details) assert.deepEqual(contactDetails(item.text, contactAllowances(item.allow, item.domains)), item.found, item.text);
  for (const item of file.placeholders) assert.deepEqual(placeholdersIn(item.text), item.found);
  for (const item of file.joined_placeholders) assert.deepEqual(joinedPlaceholders(fold(item.text)), item.joined, item.text);
  for (const item of file.filled_in) assert.equal(withFallbacks(item.text, new Map(Object.entries(item.fallbacks as Record<string, string>))), item.shown, item.text);
});

test('corpus.json', () => {
  const file = vectors('corpus.json');
  const settings = file.settings;
  const requests = secretRequestRules(settings.languages, settings.secret_words, settings.request_words);
  const lists = wordList(settings.blocked_words, settings.allowed_phrases);
  const allow = contactAllowances(settings.contact_details, settings.domains);
  for (const item of file.texts) {
    const direction = textDirection(item.text);
    assert.equal(direction, item.direction, JSON.stringify(item.text));
    assert.deepEqual(joinedPlaceholders(fold(item.text)), item.joined_placeholders, JSON.stringify(item.text));
    // A text that hides the order it is read in is refused, and no other rule looks at it
    if (direction === 'refused') continue;
    assert.deepEqual(secretRequests(item.text, requests, lists), item.secret_requests, JSON.stringify(item.text));
    assert.deepEqual(blockedWords(item.text, lists), item.blocked_words, JSON.stringify(item.text));
    assert.deepEqual(contactDetails(item.text, allow), item.contact_details, JSON.stringify(item.text));
  }
  for (const item of file.values) assert.equal(acceptPlaceholderValue(item.name, item.value), item.accepted, `${item.name} ${JSON.stringify(item.value)}`);
  const everything = secretRequestRules(vectors('data.json').request_languages);
  const none = wordList([], []);
  const nothing = contactAllowances([], []);
  for (const item of file.edges) {
    if (item.rule === 'secret_requests') assert.deepEqual(secretRequests(item.text, everything, none), item.found, item.name);
    else if (item.rule === 'blocked_words') assert.deepEqual(blockedWords(item.text, wordList(item.blocked_words, [])), item.found, item.name);
    else if (item.rule === 'contact_details') assert.deepEqual(contactDetails(item.text, nothing), item.found, item.name);
    else assert.fail(`an edge of an unknown rule: ${item.rule}`);
  }
});

test('addresses.json', () => {
  const file = vectors('addresses.json');
  for (const item of file.web) {
    const read = readWebAddress(item.address);
    assert.deepEqual(read.ok ? read.value : read.problem, item.read ?? item.problem, item.address);
  }
  for (const item of file.app_paths) {
    const read = readAppPath(item.path);
    assert.deepEqual(read.ok ? read.value : read.problem, item.read ?? item.problem, item.path);
  }
  for (const item of file.app_links) {
    assert.equal(schemeOf(item.link), item.scheme, item.link);
    const read = readAppLink(item.link);
    assert.deepEqual(read.ok ? read.value : read.problem, item.read ?? item.problem, item.link);
  }
  const domains = file.domain_patterns.map((item: string) => readDomainPattern(item));
  for (const item of file.domains) assert.equal(domainAllowed(item.host, domains), item.allowed, item.host);
  for (const item of file.invalid_domain_patterns) assert.equal(readDomainPattern(item), null, item);
  const patterns = file.path_patterns.map((item: string) => readPathPattern(item));
  for (const item of file.path_matches) {
    const read = readAppPath(item.path);
    assert.ok(read.ok);
    assert.deepEqual(pathParameters(read.value.segments, patterns), item.parameters, item.path);
  }
  for (const item of file.invalid_path_patterns) assert.equal(readPathPattern(item), null, item);
  for (const item of file.action_patterns) assert.deepEqual(readActionPattern(item.pattern), item.read, item.pattern);
  for (const item of file.service_addresses) {
    const read = readServiceAddress(item.address);
    assert.deepEqual(read.ok ? { host: read.value.host, port: read.value.port, path: read.value.path } : null, item.read, item.address);
  }
  for (const item of file.shared_suffixes) assert.equal(isSharedSuffix(item.host), item.shared, item.host);
  for (const item of file.clikgate_link_hosts) assert.equal(isClikgateLinkHost(item.host), item.clikgate_link_host, item.host);
});

/** The settings as the vectors write them out. */
const summary = (settings: ReturnType<typeof loadRules>) => {
  const domain = (item: { host: string; subdomains: boolean }): string => (item.subdomains ? `*.${item.host}` : item.host);
  return {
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
    public_keys: settings.publicKeys.map((item) => item.text),
  };
};

test('rules.json', () => {
  const file = vectors('rules.json');
  for (const item of file.settings) assert.deepEqual(plain(summary(parseRules(item.yaml))), item.settings, item.name);
  assert.deepEqual(plain(summary(loadRules(null))), file.defaults);
  for (const item of file.invalid_settings_bytes) {
    let line: number | null = null;
    try {
      parseRules(new Uint8Array(Buffer.from(item.bytes_base64, 'base64')));
    } catch (error) {
      line = error instanceof RulesError ? error.line : -1;
    }
    assert.equal(line, item.error_line, item.name);
  }
  for (const item of file.settings_in_code) {
    const read = loadRules(item.settings);
    assert.equal(read.source, item.digest, item.name);
    assert.deepEqual(plain(summary(read)), item.read, item.name);
  }
  for (const item of file.invalid_settings_in_code) {
    const settings = item.settings.keys?.live_parts === undefined ? item.settings : { keys: { live: item.settings.keys.live_parts.join('') } };
    assert.throws(() => loadRules(settings), (error: unknown) => error instanceof RulesError && error.message === item.error, item.name);
  }
  for (const item of file.redacted_messages) assert.equal(redact(item.message_parts.join('')), item.redacted);
  for (const item of file.invalid_settings) {
    const yaml = item.yaml ?? item.yaml_parts.join('');
    assert.throws(
      () => parseRules(yaml),
      (error: unknown) => error instanceof RulesError && error.line === item.error.line && error.message === item.error.message,
      item.name,
    );
  }
  for (const item of file.delivery_settings) {
    for (const read of [parseRules(item.yaml), loadRules(item.settings_in_code)]) {
      const delivery = { max_per_day: read.delivery.maxPerDay, max_per_week: read.delivery.maxPerWeek, max_overlays_per_session: read.delivery.maxOverlaysPerSession, allow_quiet_defaults_off: read.delivery.allowQuietDefaultsOff };
      assert.deepEqual(delivery, item.delivery, item.name);
    }
  }
  for (const item of file.checks) {
    const read = readMessageDocument(item.document);
    assert.ok(read.ok, item.name);
    const rules = item.settings === null ? loadRules(null) : parseRules(item.settings);
    assert.deepEqual(plain(checkMessage(read.document, rules, 0, item.enforce, { linkDomains: item.link_domains })), item.reasons, item.name);
  }
});

test('requests.json', async () => {
  const file = vectors('requests.json');
  for (const item of file.cases) {
    const pick = (names: string[]) => names.map((name) => key(name).signingKey);
    // The clock of the case: `now`, and from the moment the approver is asked `now_at_signing`, where a case has one
    let clock: number = item.signer.now;
    const signer = await createSigner({
      key: pick(item.signer.key),
      backupKey: pick(item.signer.backup_key),
      testKey: pick(item.signer.test_key),
      ...(item.signer.settings === null ? {} : { rules: parseRules(item.signer.settings) }),
      ...(item.signer.approve === null
        ? {}
        : {
            approve: (view) => {
              if (item.signer.now_at_signing !== undefined) clock = item.signer.now_at_signing;
              return approvalAnswer(item.signer.approve, view);
            },
          }),
      now: () => clock * 1000,
      env: {},
      logger: { warn() {}, error() {} },
      sdk: 'vectors',
    });
    assert.ok(signer !== null, item.name);
    signer.noteRevoked(item.signer.revoked_key_ids);
    const options = item.signer.modes === null ? {} : { modes: item.signer.modes };
    for (const id of item.signer.earlier_request_ids) await signer.handle({ ...item.request, id }, options);
    for (const documents of item.signer.earlier_documents) await signer.handle({ ...item.request, documents }, options);
    const response = plain(await signer.handle(item.request, options)) as any;
    if (item.deterministic) {
      assert.deepEqual(response, item.response, item.name);
    } else {
      // ECDSA: the signatures differ every time; everything else is the same, and both sets verify
      assert.deepEqual({ ...response, signatures: null }, { ...item.response, signatures: null }, item.name);
      for (const signatures of [response.signatures, item.response.signatures]) {
        signatures.forEach((list: any[], index: number) => {
          for (const signature of list) {
            const publicKey = signer.publicKeys().find((candidate) => candidate.keyId === signature.kid);
            // For a preview the signatures are for the text the answer carries: the document with its end written in
            const signedText = (response.signed_documents ?? item.request.documents)[index];
            const purpose = item.request.purpose === 'setup_check' ? 'setup-check' : item.request.purpose === 'settings' ? 'inapp-settings' : item.request.purpose === 'withdraw' ? 'withdrawal' : 'inapp-message';
            assert.ok(publicKey !== undefined && verifyDocument(publicKey, purpose, utf8(signedText), signature), item.name);
          }
        });
      }
    }
  }
  for (const item of file.startup_lines) {
    const pick = (names: string[]) => names.map((name) => key(name).signingKey);
    // Settings read from a file are named by the file's path; settings given as text here stand for settings in code
    const rules = item.signer.settings === null ? {} : item.signer.settings_path === undefined ? { rules: parseRules(item.signer.settings) } : { rules: item.signer.settings_path as string, readFile: () => item.signer.settings as string };
    const signer = await createSigner({ key: pick(item.signer.key), backupKey: pick(item.signer.backup_key), testKey: pick(item.signer.test_key), ...rules, env: {}, logger: { warn() {}, error() {} } });
    assert.equal(signer?.startupLine(item.transport ?? undefined), item.line);
  }
  assert.match(file.route_request_key, new RegExp(`^${file.request_key_pattern}$`));
  for (const item of file.route_signatures) assert.equal(checkRequestSignature(utf8(item.body), item.header, item.request_key, item.now), item.problem, item.name);
  const base = { key: [key('ed25519 live key 1').signingKey], now: () => file.now * 1000, env: {}, logger: { warn() {}, error() {} }, sdk: 'vectors' };
  const routes: Record<string, Awaited<ReturnType<typeof createSigner>>> = {
    open: await createSigner({ ...base, requestKey: file.route_request_key }),
    address_list: await createSigner({ ...base, requestKey: file.route_request_key, allowedIps: ['203.0.113.0/24', '2001:db8::/32'], trustedProxies: 1 }),
    no_request_key: await createSigner(base),
    // Signing is off: no keys anywhere
    off: await createSigner({ env: {}, logger: { warn() {}, error() {} } }),
  };
  assert.equal(routes.off, null);
  for (const item of file.route) {
    const signer = routes[item.route];
    assert.ok(signer !== undefined, item.name);
    const bytes = item.request.body_filler !== undefined ? new Uint8Array(item.request.body_filler.times).fill(item.request.body_filler.byte) : item.request.body_base64 !== undefined ? new Uint8Array(Buffer.from(item.request.body_base64, 'base64')) : utf8(item.request.body);
    const answer = await routeHandler(signer)({ method: item.request.method, headers: item.request.headers, body: bytes, remoteAddress: item.request.remote_address });
    const body = JSON.parse(answer.body);
    assert.deepEqual([answer.status, body.error?.code ?? null, answer.status === 200 ? body.status : null], [item.status, item.error, item.response_status], item.name);
    assert.equal(answer.headers['Cache-Control'], 'no-store');
  }
  const ranges = file.address_ranges.map((item: string) => readAddressRange(item));
  for (const item of file.addresses) assert.equal(addressAllowed(item.address, ranges), item.allowed, item.address);
  for (const item of file.invalid_address_ranges) assert.equal(readAddressRange(item), null, item);
  for (const item of file.client_addresses) assert.equal(clientAddress(item.remote_address, item.forwarded_for ?? undefined, item.trusted_proxies), item.address);
  for (const item of file.key_lists) assert.deepEqual(splitKeyList(item.value), item.items, JSON.stringify(item.value));
  for (const item of file.emails) assert.equal(isEmail(item.email), item.accepted, JSON.stringify(item.email));
  for (const item of file.chat_texts) assert.equal(chatText(item.text), item.chat, JSON.stringify(item.text));
});

/** What the approval callback of a case answers: see the description of requests.json. */
function approvalAnswer(answer: string, view: { documents_sha256: string; approve(documentsSha256: string, approver?: string): unknown; refuse(documentsSha256: string, approver?: string): unknown }): any {
  if (answer === 'approved') return view.approve(view.documents_sha256, 'ngozi@payease.com');
  if (answer === 'refused') return view.refuse(view.documents_sha256, 'ngozi@payease.com');
  if (answer === 'approved_earlier_for_other_documents') return view.approve('0'.repeat(64), 'ngozi@payease.com');
  if (answer === 'approved_with_no_hash') return view.approve(undefined as unknown as string, 'ngozi@payease.com');
  if (answer === 'approved_without_the_documents') return 'approved';
  if (answer === 'approved_for_other_documents') return { decision: 'approved', documents_sha256: '0'.repeat(64) };
  return answer;
}

const stateOf = (state: { revoked_key_ids: string[]; versions: Record<string, number> }) => {
  const made = newAppState();
  for (const id of state.revoked_key_ids) made.revoked.add(id);
  for (const [id, version] of Object.entries(state.versions)) made.versions.set(id, version);
  return made;
};
const stateAs = (state: ReturnType<typeof newAppState>) => ({ revoked_key_ids: [...state.revoked], versions: Object.fromEntries(state.versions) });
const resultAs = (result: ReturnType<typeof verifyMessage>) => (result.ok ? { ok: true, key_id: result.keyId } : { ok: false, failure: result.failure });

test('verification.json and revocations.json', () => {
  const file = vectors('verification.json');
  for (const item of file.cases) {
    const state = stateOf(item.state);
    const app = { keys: trustedKeys(item.app.signing_keys), mode: item.app.mode, platform: item.app.platform, identifier: item.app.identifier };
    const options = { paired: item.paired, previewId: item.preview_id };
    const result = verifyMessage(item.entry, app, state, item.now, options);
    assert.deepEqual(resultAs(result), item.result, item.name);
    assert.equal(result.ok ? mayShowNow(result.document, app, item.now, options) : false, item.may_show, item.name);
    assert.deepEqual(stateAs(state), item.state_after, item.name);
  }
  const app = { keys: trustedKeys(['ed25519 live key 1', 'ed25519 backup key 1', 'ed25519 test key 1'].map((name) => key(name).publicKey.text)), mode: 'live' as const, platform: 'android' as const, identifier: 'com.payease.app' };
  const state = newAppState();
  for (const item of file.manifests) {
    assert.deepEqual(verifyManifest(item.manifest, app, state, item.now).map(resultAs), item.results, item.name);
    // From the first manifest that carried signed settings, the state names the ones the app holds
    assert.deepEqual(state.versions.has('~settings') ? { ...stateAs(state), signed_settings: state.settings } : stateAs(state), item.state_after, item.name);
  }
  for (const item of file.placeholder_values) assert.equal(acceptPlaceholderValue(item.name, item.value), item.accepted, `${item.name}: ${item.value}`);
  for (const item of file.deep_links) assert.deepEqual(plain(deepLinkTarget(item.path, item.app_schemes)), item.open, item.path);
  for (const item of vectors('revocations.json').notices) {
    const fresh = newAppState();
    const trust = { keys: trustedKeys(item.signing_keys), mode: 'live' as const, platform: 'android' as const, identifier: 'com.payease.app' };
    assert.equal(acceptRevocation(item.notice, trust, fresh), item.revoked_key_id, item.name);
    assert.deepEqual([...fresh.revoked], item.revoked_key_id === null ? [] : [item.revoked_key_id], item.name);
  }
});

test('settings.json', () => {
  const file = vectors('settings.json');
  for (const item of file.documents) {
    assert.ok(readSettingsDocument(item.text).ok, item.name);
    assert.equal(hex(sha256(utf8(item.text))), item.sha256, item.name);
  }
  for (const item of file.invalid_documents) {
    const read = readSettingsDocument(item.text);
    assert.deepEqual(read.ok ? 'accepted' : read.problem, item.problem, item.name);
  }
  assert.equal(new TextDecoder().decode(signingInput(file.signing_input.purpose, file.signing_input.key_id, utf8(file.signing_input.text))), file.signing_input.input);
  for (const item of file.cases) {
    const state = stateOf(item.state);
    state.settings = item.state.held;
    const app = { keys: trustedKeys(item.app.signing_keys), mode: item.app.mode, platform: 'android' as const, identifier: 'com.payease.app' };
    const result = item.signed_settings === null ? null : acceptSettings(item.signed_settings, app, state, item.now);
    assert.deepEqual(result === null ? null : result.ok ? { ok: true, key_id: result.keyId, version: result.document.version } : { ok: false, failure: result.failure }, item.result, item.name);
    assert.deepEqual(settingsInForce(item.unsigned, app, state, item.now), item.in_force, item.name);
    assert.deepEqual({ versions: Object.fromEntries(state.versions), held: state.settings }, item.state_after, item.name);
    // The same through a manifest
    const again = stateOf(item.state);
    again.settings = item.state.held;
    verifyManifest({ signed_settings: item.signed_settings, messages: [] }, app, again, item.now);
    assert.deepEqual({ versions: Object.fromEntries(again.versions), held: again.settings }, item.state_after, item.name);
  }
  for (const item of file.message_limits) assert.equal(messageLimit(item.own, item.organisation), item.limit);
});

test('withdrawals.json', () => {
  const file = vectors('withdrawals.json');
  for (const item of file.notices) {
    const read = readWithdrawalNotice(item.text);
    assert.deepEqual(read.ok ? null : read.problem, item.problem, item.name);
  }
  assert.equal(new TextDecoder().decode(signingInput(file.signing_input.purpose, file.signing_input.key_id, utf8(file.signing_input.text))), file.signing_input.input);
  for (const item of file.accept) {
    const state = stateOf(item.state);
    const app = { keys: trustedKeys(item.app.signing_keys), mode: item.app.mode, platform: 'android' as const, identifier: 'com.payease.app' };
    assert.deepEqual(acceptWithdrawal(item.notice, app, state), item.withdrawn, item.name);
    assert.deepEqual(Object.fromEntries(state.versions), item.versions_after, item.name);
    // The same through a manifest
    const again = stateOf(item.state);
    verifyManifest({ withdrawals: [item.notice], messages: [] }, app, again, file.now);
    assert.deepEqual(Object.fromEntries(again.versions), item.versions_after, item.name);
  }
  const app = { keys: trustedKeys(['ed25519 live key 1', 'ed25519 backup key 1', 'ed25519 test key 1'].map((name) => key(name).publicKey.text)), mode: 'live' as const, platform: 'android' as const, identifier: 'com.payease.app' };
  for (const item of file.after) {
    const state = newAppState();
    assert.ok(acceptWithdrawal(file.example, app, state) !== null);
    assert.deepEqual(resultAs(verifyMessage(item.entry, app, state, file.now, { previewId: item.preview_id })), item.result, item.name);
  }
});

test('transport.json', async () => {
  const file = vectors('transport.json');
  for (const item of file.result_answers) {
    const sent: string[] = [];
    const api = createApi({
      apiKey: 'cg_live_vectors',
      fetch: (url, init) => {
        sent.push(`${init.method} ${url}`);
        const body = item.code === null ? '{"status":"accepted"}' : JSON.stringify({ error: { code: item.code, message: 'x' } });
        return Promise.resolve({ status: item.status, text: () => Promise.resolve(body) });
      },
    });
    assert.equal(await api.result('sgr_x', 'lse_x', { protocol: 1, id: 'sgr_x', status: 'refused', reasons: [], signer: { core: '', sdk: '', mode: 'rules', rules: 'built-in', tables: '' } }), item.code ?? 'accepted');
    assert.deepEqual(sent, ['POST https://api.clikgate.com/v1/signing/requests/sgr_x/result']);
  }
  for (const item of file.backoff) assert.equal(backoffMs(item.failures_in_a_row, item.random), item.wait_ms);
  for (const item of file.lease_answers) assert.deepEqual(plain(readLeaseAnswer(item.body, item.max_requests)), item.read, item.name);
  const signer = await createSigner({ key: [key('ed25519 live key 1').signingKey], backupKey: [key('ed25519 backup key 1').signingKey], testKey: [key('ed25519 test key 1').signingKey], env: {}, logger: { warn() {}, error() {} }, sdk: 'vectors' });
  assert.ok(signer);
  for (const item of file.lease_bodies) {
    let sent: any = null;
    const worker = new SigningWorker(
      signer,
      {
        mode: item.api_key_mode,
        lease: (body) => {
          sent = body;
          return Promise.resolve({ requests: [], revoked_key_ids: [] });
        },
        result: () => Promise.resolve('accepted' as const),
        getRequest: () => Promise.resolve(null),
        submitApproval: () => Promise.resolve(),
        submitRevocation: () => Promise.resolve(),
      },
      { sdk: 'vectors' },
    );
    await worker.pollOnce();
    assert.match(sent.worker_id, /^[0-9a-f]{32}$/);
    assert.deepEqual({ ...sent, worker_id: item.body.worker_id }, item.body);
  }
  const clocked = await createSigner({ key: [key('ed25519 live key 1').signingKey], backupKey: [key('ed25519 backup key 1').signingKey], testKey: [key('ed25519 test key 1').signingKey], now: () => vectors('requests.json').now * 1000, env: {}, logger: { warn() {}, error() {} }, sdk: 'vectors' });
  assert.ok(clocked);
  for (const item of file.polls) {
    const answers: Array<{ id: string; status: string; reason: string | null }> = [];
    const worker = new SigningWorker(
      clocked,
      {
        mode: item.api_key_mode,
        lease: () => Promise.resolve({ requests: item.offered.map((request: unknown, index: number) => ({ lease_id: `lse_${index}`, lease_seconds: 30, request })), revoked_key_ids: [] }),
        result: (id, _lease, response) => {
          answers.push({ id, status: response.status, reason: response.status === 'refused' ? (response.reasons[0]?.code ?? null) : null });
          return Promise.resolve('accepted' as const);
        },
        getRequest: () => Promise.resolve(null),
        submitApproval: () => Promise.resolve(),
        submitRevocation: () => Promise.resolve(),
      },
      { sdk: 'vectors', waitSeconds: 0, maxRequests: item.max_requests },
    );
    await worker.pollOnce();
    assert.deepEqual(answers, item.answers, item.name);
  }
});

test('vaults.json', () => {
  const file = vectors('vaults.json');
  for (const item of file.references) assert.deepEqual(readVaultReference(item.reference), item.read, item.reference);
  const signed = signAwsRequest({
    method: file.sigv4.request.method,
    url: file.sigv4.request.url,
    headers: {},
    body: '',
    region: file.sigv4.request.region,
    service: file.sigv4.request.service,
    credentials: { accessKeyId: file.sigv4.request.access_key_id, secretAccessKey: file.sigv4.request.secret_access_key_parts.join('') },
    now: Date.parse(file.sigv4.request.time),
  });
  assert.equal(signed.authorization, file.sigv4.authorization);
  assert.equal(signed['x-amz-date'], file.sigv4.x_amz_date);
  assert.ok(Object.keys(KEYS).length >= 8);
});

const REFERENCES: Record<string, string> = {
  'gcp-kms': 'gcp-kms://projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live',
  'aws-kms': 'aws-kms://eu-west-1/1234abcd-12ab-34cd-56ef-1234567890ab',
  'azure-kv': 'azure-kv://payease/clikgate-live/0123456789abcdef0123456789abcdef',
};

test('vaults.json exchanges', async () => {
  // Each vault holds one vector key and answers its sign call as the vector says
  for (const item of vectors('vaults.json').exchanges) {
    const publicKey = key(item.algorithm === 'ed25519' ? 'ed25519 live key 1' : 'p256 live key 1').publicKey;
    const spki = Buffer.concat([Buffer.from(item.algorithm === 'ed25519' ? '302a300506032b6570032100' : '3059301306072a8648ce3d020106082a8648ce3d03010703420004', 'hex'), Buffer.from(publicKey.bytes)]);
    let signCall: { method: string; url: string; headers: Record<string, string>; body: string } | null = null;
    const fetch: FetchLike = (url, init) => {
      const headers = Object.fromEntries(Object.entries(init.headers).map(([name, value]) => [name.toLowerCase(), value]));
      const json = (value: unknown) => Promise.resolve({ status: 200, text: () => Promise.resolve(JSON.stringify(value)) });
      if (url.includes(':asymmetricSign') || url.includes('/sign?') || headers['x-amz-target'] === 'TrentService.Sign') {
        signCall = { method: init.method, url, headers, body: init.body ?? '' };
        return json(item.sign_response);
      }
      if (item.vault === 'gcp-kms') return json({ algorithm: item.algorithm === 'ed25519' ? 'EC_SIGN_ED25519' : 'EC_SIGN_P256_SHA256', pem: `-----BEGIN PUBLIC KEY-----\n${spki.toString('base64')}\n-----END PUBLIC KEY-----\n` });
      if (item.vault === 'aws-kms') return json({ KeySpec: item.algorithm === 'ed25519' ? 'ECC_NIST_EDWARDS25519' : 'ECC_NIST_P256', KeyUsage: 'SIGN_VERIFY', PublicKey: spki.toString('base64') });
      return json({ key: { kty: 'EC', crv: 'P-256', x: Buffer.from(publicKey.bytes.subarray(0, 32)).toString('base64url'), y: Buffer.from(publicKey.bytes.subarray(32)).toString('base64url') } });
    };
    const resolve = vaultResolver({
      fetch,
      env: { AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE', AWS_SECRET_ACCESS_KEY: 'vectors' },
      now: () => 1_796_083_260_000,
      gcpAccessToken: () => Promise.resolve('token'),
      azureAccessToken: () => Promise.resolve('token'),
    });
    const signingKey = await resolve(REFERENCES[item.vault] as string, 'live');
    assert.equal(hex(await signingKey.sign(utf8(item.signing_input))), item.signature_hex, item.name);
    const sent = signCall as { method: string; url: string; headers: Record<string, string>; body: string } | null;
    assert.ok(sent !== null, item.name);
    assert.deepEqual([sent.method, sent.url, JSON.parse(sent.body)], [item.sign_request.method, item.sign_request.url, item.sign_request.body], item.name);
    if (item.sign_request.target !== undefined) assert.equal(sent.headers['x-amz-target'], item.sign_request.target, item.name);
  }
});
