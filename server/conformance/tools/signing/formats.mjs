// Vectors for the formats: canonical JSON, key text, signatures, documents, the browser key module and the tables.
import { KEYS, core, data, encodeValue, expectEqual, hex, keygen, otherS, parts, sha256hex, sign, utf8 } from './common.mjs';

const base32 = (bytes) => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(buffer >>> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) out += alphabet[(buffer << (5 - bits)) & 31];
  return out;
};
const checksum = (prefix, algorithm, key) => Buffer.from(sha256hex(Buffer.concat([Buffer.from(prefix), Buffer.from([algorithm]), Buffer.from(key)])), 'hex').subarray(0, 4);
/** A key text with a correct checksum, whatever is in it: for the cases that must fail for another reason. */
const craft = (prefix, algorithm, key) => prefix + base32(Buffer.concat([Buffer.from([algorithm]), Buffer.from(key), checksum(prefix, algorithm, key)]));

function canonical() {
  const nested = (depth) => {
    let value = [];
    for (let i = 1; i < depth; i += 1) value = [value];
    return value;
  };
  const valid = [
    ['empty_object', {}],
    ['empty_array', []],
    ['literals', { a: null, b: true, c: false }],
    ['keys_are_sorted', { b: 1, a: 2, c: { z: 1, y: 2 } }],
    ['key_order_is_by_code_point', { a: 1, B: 2, _: 3, 1: 4, 'a-b': 5, ab: 6, 'é': 7, z: 8, 'ẹ': 9 }],
    ['key_at_the_limit', { '퟿': 1 }],
    ['empty_key', { '': 1 }],
    ['string_escapes', { text: 'She said "hi"\\ \n next line \r\t tab' }],
    ['strings_are_written_as_they_are', { text: 'é ẹ̀ ɓ ₦ / \u007f     🦁 <b>&' }],
    ['precomposed_and_decomposed_stay_apart', ['café', 'café']],
    ['integers', [0, 1, -1, 42, 9007199254740991, -9007199254740991]],
    ['decimals', [1.5, -0.25, 0.1, 100.5, 0.000001, 123456789012.345, 0.95, -1234.5678]],
    ['arrays_keep_their_order', [3, 1, 2, [true, null], { b: 1, a: [] }]],
    ['deepest_nesting', nested(32)],
  ].map(([name, value]) => ({ name, value: encodeValue(value), text: core.canonicalize(value) }));
  for (const item of valid) core.parseCanonical(item.text);

  const invalid = [
    ['space_after_colon', '{"a": 1}', 'unexpected_character'],
    ['space_before', ' {}', 'unexpected_character'],
    ['newline_after', '{}\n', 'unexpected_character'],
    ['space_in_array', '[1, 2]', 'unexpected_character'],
    ['keys_out_of_order', '{"b":1,"a":2}', 'unsorted_keys'],
    ['key_twice', '{"a":1,"a":2}', 'duplicate_key'],
    ['number_trailing_zero', '{"a":1.0}', 'invalid_number'],
    ['number_exponent', '{"a":1e2}', 'invalid_number'],
    ['number_minus_zero', '{"a":-0}', 'invalid_number'],
    ['number_leading_zero', '{"a":01}', 'invalid_number'],
    ['number_plus_sign', '{"a":+1}', 'unexpected_character'],
    ['number_no_whole_part', '{"a":.5}', 'unexpected_character'],
    ['number_no_fraction', '{"a":1.}', 'invalid_number'],
    ['number_too_large', '{"a":9007199254740992}', 'invalid_number'],
    ['number_too_precise', '{"a":0.1234567890123456}', 'invalid_number'],
    ['number_too_small', '{"a":0.0000001}', 'invalid_number'],
    ['number_minus_alone', '[-]', 'invalid_number'],
    ['string_unicode_escape', '{"a":"\\u0041"}', 'invalid_string'],
    ['string_escaped_slash', '{"a":"\\/"}', 'invalid_string'],
    ['string_escaped_backspace', '{"a":"\\b"}', 'invalid_string'],
    ['string_escaped_nul', '{"a":"\\u0000"}', 'invalid_string'],
    ['string_raw_tab', '{"a":"\t"}', 'invalid_string'],
    ['string_raw_newline', '{"a":"\n"}', 'invalid_string'],
    ['key_private_use_character', '{"":1}', 'invalid_key'],
    ['key_outside_the_basic_plane', '{"🦁":1}', 'invalid_key'],
    ['string_not_closed', '{"a":"x', 'unexpected_end'],
    ['value_missing', '{"a":', 'unexpected_end'],
    ['object_not_closed', '{', 'unexpected_end'],
    ['empty_text', '', 'unexpected_end'],
    ['array_not_closed', '[1,', 'unexpected_end'],
    ['literal_cut_short', 'tru', 'unexpected_end'],
    ['literal_misspelt', 'nul1', 'unexpected_character'],
    ['literal_capitals', '{"a":True}', 'unexpected_character'],
    ['two_documents', '{}{}', 'unexpected_character'],
    ['trailing_comma_in_array', '[1,]', 'unexpected_character'],
    ['trailing_comma_in_object', '{"a":1,}', 'unexpected_character'],
    ['key_without_quotes', '{a:1}', 'unexpected_character'],
    ['single_quotes', "{'a':1}", 'unexpected_character'],
    ['comment', '{}//', 'unexpected_character'],
    ['nested_too_deep', JSON.stringify(nested(33)), 'too_deep'],
  ].map(([name, text, error]) => {
    let got = 'accepted';
    try {
      core.parseCanonical(text);
    } catch (problem) {
      got = problem.code;
    }
    expectEqual(got, error, `canonical invalid case ${name}`);
    return { name, text, error };
  });
  const bytes = [
    ['utf8_surrogate', Buffer.from([0x22, 0xed, 0xa0, 0x80, 0x22]), 'invalid_unicode'],
    ['utf8_overlong', Buffer.from([0x22, 0xc0, 0xaf, 0x22]), 'invalid_unicode'],
    ['utf8_cut_short', Buffer.from([0x22, 0xe2, 0x82, 0x22]), 'invalid_unicode'],
    ['byte_order_mark', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{}')]), 'unexpected_character'],
  ].map(([name, buffer, error]) => {
    let got = 'accepted';
    try {
      core.parseCanonical(new Uint8Array(buffer));
    } catch (problem) {
      got = problem.code;
    }
    expectEqual(got, error, `canonical bytes case ${name}`);
    return { name, bytes_base64: buffer.toString('base64'), error };
  });
  const sizes = [
    { name: 'largest_text', unit: 'a', times: 1048574, error: null },
    { name: 'one_byte_too_large', unit: 'a', times: 1048575, error: 'too_large' },
  ];
  for (const item of sizes) {
    let got = null;
    try {
      core.parseCanonical(`"${item.unit.repeat(item.times)}"`);
    } catch (problem) {
      got = problem.code;
    }
    expectEqual(got, item.error, `canonical size case ${item.name}`);
  }
  const numbers = [
    ['0', true], ['-1', true], ['9007199254740991', true], ['-9007199254740991', true], ['9007199254740992', false], ['10000000000000000', false],
    ['0.5', true], ['-0.5', true], ['0.000001', true], ['0.0000011', true], ['0.0000001', false], ['123456789012345.5', false], ['12345678901234.5', true],
    ['0.123456789012345', true], ['0.1234567890123456', false], ['1.0', false], ['1.10', false], ['01', false], ['-0', false], ['-0.0', false],
    ['1e5', false], ['1E5', false], ['+1', false], ['.5', false], ['5.', false], ['', false], ['-', false], ['0x10', false], ['1_000', false], ['NaN', false],
  ].map(([literal, expected]) => {
    expectEqual(core.isCanonicalNumber(literal), expected, `canonical number ${literal}`);
    return { literal, canonical: expected };
  });
  const refused = [
    ['not_a_number', { $special: 'NaN' }, Number.NaN],
    ['infinity', { $special: 'Infinity' }, Number.POSITIVE_INFINITY],
    ['minus_zero', { $special: '-0' }, -0],
    ['too_precise', { $special: '0.30000000000000004' }, 0.1 + 0.2],
    ['too_large', { $special: '9007199254740992' }, 9007199254740992],
    ['control_character', 'a\u0001b', 'a\u0001b'],
    ['nul', 'a\u0000b', 'a\u0000b'],
  ].map(([name, shown, value]) => {
    let got = 'written';
    try {
      core.canonicalize({ value });
    } catch (problem) {
      got = problem.code;
    }
    return { name, value: shown, error: got };
  });
  expectEqual(refused.map((item) => item.error), ['invalid_number', 'invalid_number', 'invalid_number', 'invalid_number', 'invalid_number', 'invalid_string', 'invalid_string'], 'canonical writer refusals');
  return {
    description:
      'Canonical JSON (SPEC.md, "Canonical JSON"). valid: writing `value` gives exactly `text`, and reading `text` succeeds. In `value`, a number that is not a whole number is written {"$decimal": "<text>"}: carry it as that decimal text, never as a float. invalid: reading `text` fails with `error` (the first problem from the left). invalid_bytes: the same for raw bytes (base64). sizes: the text is a JSON string of `unit` repeated `times` times, in quotes. numbers: whether a literal is a canonical number. writer_refuses: values the writer must refuse ({"$special": …} stands for a float no canonical text exists for).',
    valid,
    invalid,
    invalid_bytes: bytes,
    sizes,
    numbers,
    writer_refuses: refused,
  };
}

function keys() {
  const list = Object.values(KEYS).map((key) => ({
    name: key.name,
    role: key.role,
    algorithm: key.algorithm,
    secret_hex: hex(key.secretBytes),
    public_hex: hex(key.publicKey.bytes),
    secret_parts: parts(key.secretText),
    public: key.publicKey.text,
    key_id: key.publicKey.keyId,
  }));
  const ed = KEYS['ed25519 live key 1'];
  const ec = KEYS['p256 live key 1'];
  const secretBody = ed.secretText.slice('cgsk_live_'.length);
  // One character in the middle changed (the last one also carries padding bits, which is another error)
  const flip = (text) => `${text.slice(0, 30)}${text[30] === 'a' ? 'b' : 'a'}${text.slice(31)}`;
  const order = 'ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551';
  const offCurve = Buffer.from(ec.publicKey.bytes);
  offCurve[63] ^= 1;
  const invalidSecret = [
    ['empty', '', 'not_a_key'],
    ['no_prefix', secretBody, 'not_a_key'],
    ['unknown_role', `cgsk_prod_${secretBody}`, 'not_a_key'],
    ['capital_letters', `cgsk_live_${secretBody.toUpperCase()}`, 'not_a_key'],
    ['character_outside_base32', `cgsk_live_${secretBody.slice(0, -1)}1`, 'not_a_key'],
    ['space_at_the_end', `${ed.secretText} `, 'not_a_key'],
    ['a_public_key', ed.publicKey.text, 'secret_key_expected'],
    ['cut_short', ed.secretText.slice(0, -3), 'invalid_encoding'],
    ['too_short_to_hold_a_key', 'cgsk_live_aaaa', 'invalid_encoding'],
    ['one_character_changed', flip(ed.secretText), 'invalid_checksum'],
    ['two_characters_swapped', `cgsk_live_${secretBody.slice(0, 20)}${secretBody[21]}${secretBody[20]}${secretBody.slice(22)}`, secretBody[20] === secretBody[21] ? null : 'invalid_checksum'],
    ['test_relabelled_as_live', KEYS['ed25519 test key 1'].secretText.replace('cgsk_test_', 'cgsk_live_'), 'invalid_checksum'],
    ['unknown_algorithm', craft('cgsk_live_', 9, ed.secretBytes), 'unknown_algorithm'],
    ['wrong_length', craft('cgsk_live_', 1, ed.secretBytes.subarray(0, 31)), 'invalid_length'],
    ['p256_scalar_zero', craft('cgsk_live_', 2, Buffer.alloc(32)), 'invalid_key'],
    ['p256_scalar_is_the_group_order', craft('cgsk_live_', 2, Buffer.from(order, 'hex')), 'invalid_key'],
  ].filter(([, , error]) => error !== null);
  const invalidPublic = [
    ['a_secret_key', ed.secretText, 'public_key_expected'],
    ['one_character_changed', flip(ed.publicKey.text), 'invalid_checksum'],
    ['backup_relabelled_as_live', KEYS['ed25519 backup key 1'].publicKey.text.replace('cgpk_backup_', 'cgpk_live_'), 'invalid_checksum'],
    ['p256_point_not_on_the_curve', craft('cgpk_live_', 2, offCurve), 'invalid_key'],
    ['p256_key_with_ed25519_length', craft('cgpk_live_', 2, ed.publicKey.bytes), 'invalid_length'],
    ['ed25519_key_with_p256_length', craft('cgpk_live_', 1, ec.publicKey.bytes), 'invalid_length'],
    ['unknown_algorithm', craft('cgpk_test_', 0, ed.publicKey.bytes), 'unknown_algorithm'],
    ['cut_short', ec.publicKey.text.slice(0, -1), 'invalid_encoding'],
  ];
  const run = (cases, parse, kind) =>
    cases.map(([name, text, error]) => {
      let got = 'accepted';
      try {
        parse(text);
      } catch (problem) {
        got = problem.code;
        if (text !== '' && text.length > 20 && problem.message.includes(text.slice(10, 30))) expectEqual('key text in the message', 'no key text', `key error message of ${name}`);
      }
      expectEqual(got, error, `invalid ${kind} key ${name}`);
      return { name, text_parts: parts(text), error };
    });
  return {
    description:
      'Key text (SPEC.md, "Keys"). keys: from `secret_hex` (the Ed25519 seed or the P-256 scalar) come the public key bytes `public_hex`, the secret key text (join `secret_parts`), the public key text and the key ID. Every seed is SHA-256 of the ASCII text "clikgate signing vectors: <name>": these are not real keys. Secret key texts are stored in pieces so that secret scanners do not report vector data; join the pieces to get the text. invalid_secret and invalid_public: reading the text (join `text_parts`) fails with `error`.',
    secret_scanning_pattern: 'cgsk_(live|backup|test)_[a-z2-7]{60}',
    keys: list,
    invalid_secret: run(invalidSecret, core.parseSecretKey, 'secret'),
    invalid_public: run(invalidPublic, core.parsePublicKey, 'public'),
  };
}

export const EXAMPLE = {
  v: 1,
  type: 'inapp_message',
  org: 'org_01JE0000000000000000000000',
  mode: 'live',
  apps: [
    { id: 'app_01JE0000000000000000000001', platform: 'android', identifier: 'com.payease.app' },
    { id: 'app_01JE0000000000000000000002', platform: 'ios', identifier: 'com.payease.app' },
  ],
  message_id: 'iam_01JE0000000000000000000003',
  version: 4,
  variant: null,
  preview: false,
  not_before: 1796083200,
  not_after: 1798761600,
  message: {
    schema_version: 1,
    format: 'inline_card',
    place_key: 'home_top',
    screen: null,
    trigger: null,
    schedule: { starts_at: '2026-12-01T08:00:00Z', ends_at: '2027-01-01T08:00:00Z' },
    content: {
      schema_version: 1,
      design_mode: 'custom',
      root: {
        id: 'root',
        type: 'container',
        direction: 'vertical',
        style: { padding: [16, 12], opacity: 0.95 },
        children: [
          { id: 'h', type: 'heading', text: 'title' },
          { id: 'img', type: 'image', asset_id: 'ias_01JE0000000000000000000004', alt: 'alt' },
          { id: 'b1', type: 'button', text: 'cta', variant: 'primary', action: { type: 'deep_link', path: '/wallet/fund?amount=5000' } },
          { id: 'b2', type: 'button', text: 'more', variant: 'text', action: { type: 'clikgate_link', link_id: 'lnk_01JE0000000000000000000005' } },
        ],
      },
    },
    translations: {
      en: { title: 'Fund your wallet', alt: 'A wallet', cta: 'Add money', more: 'How it works' },
      yo: { title: 'Fi owó sí àpò rẹ', alt: 'Àpò owó', cta: 'Fi owó kún un', more: 'Bí ó ṣe ń ṣiṣẹ́' },
    },
    image_overrides: {},
    default_language: 'en',
    language_fallback: 'show_default',
    pcm_falls_back_to_english: false,
    placeholder_fallbacks: {},
    assets: {
      ias_01JE0000000000000000000004: {
        width: 320,
        height: 180,
        variants: { '2x': { sha256: sha256hex(utf8('example image bytes')), bytes: 48211, content_type: 'image/webp', width: 640, height: 360 } },
      },
    },
    links: { lnk_01JE0000000000000000000005: { deep_link: null, web_url: 'https://payease.example/how-it-works' } },
  },
};

/** A small message document, changed by `change`. */
export const message = (change = {}, messageChange = {}) => ({
  v: 1,
  type: 'inapp_message',
  org: 'org_01JE0000000000000000000000',
  mode: 'live',
  apps: 'all',
  message_id: 'iam_01JE0000000000000000000010',
  version: 1,
  variant: null,
  preview: false,
  not_before: null,
  not_after: null,
  ...change,
  message: { schema_version: 1, content: { schema_version: 1, root: { id: 'root', type: 'container', children: [] } }, translations: {}, assets: {}, links: {}, ...messageChange },
});

async function signatures() {
  const exampleText = core.canonicalize(EXAMPLE);
  expectEqual(sha256hex(utf8(exampleText)), 'e1fc7494be2ea114a1828de36e06084cf280a0dd6e218ca2ba9851193433b3e6', 'the worked example of the design');
  const small = core.canonicalize(message());
  const inputs = [
    ['inapp-message', 'ed25519 live key 1', exampleText],
    ['inapp-message', 'p256 live key 1', exampleText],
    ['revocation', 'ed25519 backup key 1', core.writeRevocationNotice('org_01JE0000000000000000000000', KEYS['ed25519 live key 1'].publicKey.keyId, 1796083200)],
    ['setup-check', 'ed25519 test key 1', '{"mode":"test","nonce":"0123456789abcdef0123456789abcdef","org":"org_01JE0000000000000000000000","type":"setup_check","v":1}'],
    ['approval', 'ed25519 live key 1', '{}'],
  ].map(([purpose, keyName, document]) => {
    const keyId = KEYS[keyName].publicKey.keyId;
    return { purpose, key_id: keyId, document, document_sha256: sha256hex(utf8(document)), signing_input: Buffer.from(core.signingInput(purpose, keyId, utf8(document))).toString('utf8') };
  });
  const signed = [];
  for (const keyName of ['ed25519 live key 1', 'ed25519 backup key 1', 'ed25519 test key 1', 'p256 live key 1', 'p256 backup key 1', 'p256 test key 1']) {
    for (const [purpose, document] of [['inapp-message', exampleText], ['inapp-message', small], ['revocation', inputs[2].document]]) {
      const signature = await sign(keyName, purpose, document);
      expectEqual(core.verifyDocument(KEYS[keyName].publicKey, purpose, utf8(document), signature), true, `signature by ${keyName}`);
      signed.push({ key: keyName, algorithm: KEYS[keyName].algorithm, purpose, document, signature, deterministic: KEYS[keyName].algorithm === 'ed25519' });
    }
  }
  expectEqual(signed[0].signature.sig, 'LciuR379noJ6x_9Z47T2cbvgcBBm0WhFSdhvCDbCKQd6E3LW6vjLMRpq3crj3aK7Jg3UeB2dbhqWtDHUwCc_AQ', 'the worked example signature');

  const ed = signed[0];
  const ec = signed.find((item) => item.key === 'p256 live key 1');
  const raw = (signature) => Buffer.from(signature.sig, 'base64url');
  const text = (bytes) => Buffer.from(bytes).toString('base64url');
  const highS = { kid: ec.signature.kid, sig: text(otherS(new Uint8Array(raw(ec.signature)))) };
  const edL = 0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3edn;
  const sPlusL = Buffer.from(raw(ed.signature));
  const s = BigInt(`0x${Buffer.from(sPlusL.subarray(32)).reverse().toString('hex')}`) + edL;
  Buffer.from(s.toString(16).padStart(64, '0'), 'hex').reverse().copy(sPlusL, 32);
  const zeroR = Buffer.concat([Buffer.alloc(32), raw(ec.signature).subarray(32)]);
  const orderS = Buffer.concat([raw(ec.signature).subarray(0, 32), Buffer.from('ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551', 'hex')]);
  const verify = [
    ['ed25519_good', ed.key, ed.purpose, ed.document, ed.signature, true],
    ['p256_good_low_s', ec.key, ec.purpose, ec.document, ec.signature, true],
    ['p256_good_high_s', ec.key, ec.purpose, ec.document, highS, true],
    ['another_purpose', ed.key, 'revocation', ed.document, ed.signature, false],
    ['document_changed_by_one_space', ed.key, ed.purpose, `${ed.document} `, ed.signature, false],
    ['another_key_of_the_same_algorithm', 'ed25519 live key 2', ed.purpose, ed.document, { kid: KEYS['ed25519 live key 2'].publicKey.keyId, sig: ed.signature.sig }, false],
    ['key_id_of_another_key', ed.key, ed.purpose, ed.document, { kid: KEYS['ed25519 live key 2'].publicKey.keyId, sig: ed.signature.sig }, false],
    ['signature_cut_short', ed.key, ed.purpose, ed.document, { kid: ed.signature.kid, sig: ed.signature.sig.slice(0, -2) }, false],
    ['signature_with_padding', ed.key, ed.purpose, ed.document, { kid: ed.signature.kid, sig: `${ed.signature.sig}==` }, false],
    ['signature_in_plain_base64', ed.key, ed.purpose, ed.document, { kid: ed.signature.kid, sig: raw(ed.signature).toString('base64') }, raw(ed.signature).toString('base64') === ed.signature.sig],
    ['signature_empty', ed.key, ed.purpose, ed.document, { kid: ed.signature.kid, sig: '' }, false],
    ['ed25519_s_not_reduced', ed.key, ed.purpose, ed.document, { kid: ed.signature.kid, sig: text(sPlusL) }, false],
    ['ed25519_signature_under_a_p256_key', ec.key, ed.purpose, ed.document, { kid: ec.signature.kid, sig: ed.signature.sig }, false],
    ['p256_r_is_zero', ec.key, ec.purpose, ec.document, { kid: ec.signature.kid, sig: text(zeroR) }, false],
    ['p256_s_is_the_group_order', ec.key, ec.purpose, ec.document, { kid: ec.signature.kid, sig: text(orderS) }, false],
  ].map(([name, keyName, purpose, document, signature, valid]) => {
    expectEqual(core.verifyDocument(KEYS[keyName].publicKey, purpose, utf8(document), signature), valid, `verification case ${name}`);
    return { name, public_key: KEYS[keyName].publicKey.text, purpose, document, signature, valid };
  });

  const der = [
    ['short_r_and_s', '3006020101020102'],
    ['r_needs_a_leading_zero', `3026022100${'ff'.repeat(32)}020101`],
    ['full_length', `3044${'0220' + '7f'.repeat(32)}${'0220' + '01'.repeat(32)}`],
    ['both_need_a_leading_zero', `3046${'022100' + '80'.repeat(32)}${'022100' + 'f0'.repeat(32)}`],
    ['leading_zero_not_needed', '300702020001020102'],
    ['negative_integer', '3006020180020102'],
    ['trailing_byte', '300602010102010200'],
    ['length_too_long', '3007020101020102'],
    ['not_a_sequence', '3106020101020102'],
    ['integer_tag_missing', '3006030101020102'],
    ['r_longer_than_33_bytes', `3027022200${'ff'.repeat(33)}020101`],
    ['empty_integer', '30050200020102'],
    ['long_form_length', '308106020101020102'],
    ['empty', ''],
  ].map(([name, derHex]) => {
    const out = core.ecdsaDerToRaw(new Uint8Array(Buffer.from(derHex, 'hex')));
    if (out !== null) expectEqual(hex(core.ecdsaRawToDer(out)), derHex, `DER round trip ${name}`);
    return { name, der_hex: derHex, raw_hex: out === null ? null : hex(out) };
  });
  expectEqual(der.map((item) => item.raw_hex !== null), [true, true, true, true, false, false, false, false, false, false, false, false, false, false], 'DER cases');
  const lowS = [raw(ec.signature), Buffer.from(otherS(new Uint8Array(raw(ec.signature))))].map((bytes) => ({ signature_hex: hex(bytes), low_s_hex: hex(core.lowS(new Uint8Array(bytes))) }));
  expectEqual(lowS[0].low_s_hex, lowS[1].low_s_hex, 'low-S forms');

  return {
    description:
      'Signatures (SPEC.md, "Signatures"). signing_inputs: the bytes a key signs for a document (as text; it is ASCII). signed: signatures made with the vector keys of keys.json; with `deterministic` true (Ed25519) a port must produce exactly this signature, otherwise (ECDSA) it must produce one that verifies, and must accept this one. verify: whether a signature of a document verifies under a public key for a purpose. raw_ed25519 and raw_p256: known answers for the primitives themselves (RFC 8032 section 7.1 test 1; RFC 6979 appendix A.2.5), to check a platform library before anything else. ecdsa_der: an ECDSA signature in DER to R then S (64 bytes), or null when the DER is not strict. low_s: the form signers write.',
    signing_inputs: inputs,
    signed,
    verify,
    raw_ed25519: {
      seed_hex: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
      public_hex: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
      message_hex: '',
      signature_hex: 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
    },
    raw_p256: {
      scalar_hex: 'c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721',
      public_hex: '60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb67903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299',
      message: 'sample',
      signature_hex: 'efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8',
    },
    ecdsa_der: der,
    low_s: lowS,
  };
}

function documents() {
  const valid = [
    ['message.inline_card_two_languages', EXAMPLE],
    ['message.smallest', message()],
    ['message.test_preview', message({ mode: 'test', preview: true, version: 7 })],
    ['message.variant_b', message({ variant: 'b', version: 3, not_after: 1798761600 })],
    ['message.largest_version_and_times', message({ version: 2147483647, not_before: 0, not_after: 253402300799 })],
    ['message.fifty_apps', message({ apps: Array.from({ length: 50 }, (_, index) => ({ id: `app_${index}`, platform: index % 2 === 0 ? 'android' : 'ios', identifier: `com.example.app${index}` })) })],
    ['message.extra_fields_in_message', message({}, { format: 'dialog', future_field: { a: [1, 2.5, 'x'] } })],
  ].map(([name, document]) => {
    const text = core.canonicalize(document);
    expectEqual(core.readMessageDocument(text).ok, true, `document ${name}`);
    return { name, document: encodeValue(document), text, sha256: sha256hex(utf8(text)) };
  });
  const drop = (document, key) => Object.fromEntries(Object.entries(document).filter(([name]) => name !== key));
  const invalid = [
    ['not_canonical_spaces', JSON.stringify(message(), null, 1), { code: 'not_canonical', detail: 'unexpected_character' }],
    ['not_canonical_key_order', JSON.stringify(message()), { code: 'not_canonical', detail: 'unsorted_keys' }],
    ['an_array', '[]', { code: 'invalid_document', path: '' }],
    ['version_two', core.canonicalize(message({ v: 2 })), { code: 'unsupported_document', path: '/v' }],
    ['version_as_text', core.canonicalize(message({ v: '1' })), { code: 'unsupported_document', path: '/v' }],
    ['another_type', core.canonicalize(message({ type: 'revocation' })), { code: 'unsupported_document', path: '/type' }],
    ['a_key_missing', core.canonicalize(drop(message(), 'preview')), { code: 'invalid_document', path: '' }],
    ['a_key_too_many', core.canonicalize({ ...message(), audience: {} }), { code: 'invalid_document', path: '' }],
    ['org_not_an_id', core.canonicalize(message({ org: 'org 1' })), { code: 'invalid_document', path: '/org' }],
    ['mode_unknown', core.canonicalize(message({ mode: 'staging' })), { code: 'invalid_document', path: '/mode' }],
    ['apps_empty_list', core.canonicalize(message({ apps: [] })), { code: 'invalid_document', path: '/apps' }],
    ['apps_another_word', core.canonicalize(message({ apps: 'any' })), { code: 'invalid_document', path: '/apps' }],
    ['apps_fifty_one', core.canonicalize(message({ apps: Array.from({ length: 51 }, (_, index) => ({ id: `a${index}`, platform: 'ios', identifier: 'a.b' })) })), { code: 'invalid_document', path: '/apps' }],
    ['app_with_an_extra_key', core.canonicalize(message({ apps: [{ id: 'app_1', platform: 'ios', identifier: 'a.b', team: 'x' }] })), { code: 'invalid_document', path: '/apps/0' }],
    ['app_platform_unknown', core.canonicalize(message({ apps: [{ id: 'app_1', platform: 'web', identifier: 'a.b' }] })), { code: 'invalid_document', path: '/apps/0/platform' }],
    ['app_identifier_with_a_space', core.canonicalize(message({ apps: [{ id: 'app_1', platform: 'ios', identifier: 'a b' }] })), { code: 'invalid_document', path: '/apps/0/identifier' }],
    ['message_id_empty', core.canonicalize(message({ message_id: '' })), { code: 'invalid_document', path: '/message_id' }],
    ['version_zero', core.canonicalize(message({ version: 0 })), { code: 'invalid_document', path: '/version' }],
    ['version_not_whole', core.canonicalize(message({ version: 1.5 })), { code: 'invalid_document', path: '/version' }],
    ['version_too_large', core.canonicalize(message({ version: 2147483648 })), { code: 'invalid_document', path: '/version' }],
    ['variant_capitals', core.canonicalize(message({ variant: 'B' })), { code: 'invalid_document', path: '/variant' }],
    ['preview_as_text', core.canonicalize(message({ preview: 'false' })), { code: 'invalid_document', path: '/preview' }],
    ['preview_in_live', core.canonicalize(message({ preview: true })), { code: 'invalid_document', path: '/preview' }],
    ['not_before_as_text', core.canonicalize(message({ not_before: '2026-12-01T08:00:00Z' })), { code: 'invalid_document', path: '/not_before' }],
    ['not_after_negative', core.canonicalize(message({ not_after: -1 })), { code: 'invalid_document', path: '/not_after' }],
    ['not_after_too_large', core.canonicalize(message({ not_after: 253402300800 })), { code: 'invalid_document', path: '/not_after' }],
    ['window_of_no_length', core.canonicalize(message({ not_before: 100, not_after: 100 })), { code: 'invalid_document', path: '/not_after' }],
    ['window_ends_before_it_starts', core.canonicalize(message({ not_before: 200, not_after: 100 })), { code: 'invalid_document', path: '/not_after' }],
    ['message_not_an_object', core.canonicalize({ ...message(), message: [] }), { code: 'invalid_document', path: '/message' }],
    ['schema_version_missing', core.canonicalize({ ...message(), message: { content: {} } }), { code: 'invalid_document', path: '/message/schema_version' }],
    ['schema_version_zero', core.canonicalize({ ...message(), message: { ...message().message, schema_version: 0 } }), { code: 'invalid_document', path: '/message/schema_version' }],
    ['version_as_true', core.canonicalize(message({ version: true })), { code: 'invalid_document', path: '/version' }],
  ].map(([name, text, problem]) => {
    const read = core.readMessageDocument(text);
    expectEqual(read.ok ? 'accepted' : read.problem, problem, `invalid document ${name}`);
    return { name, text, problem };
  });
  const kid = KEYS['ed25519 live key 1'].publicKey.keyId;
  const notice = core.writeRevocationNotice('org_01JE0000000000000000000000', kid, 1796083200);
  const revocations = [
    ['good', notice, null],
    ['with_a_reason', core.canonicalize({ v: 1, type: 'revocation', org: 'org_1', revoked_kid: kid, issued_at: 1, reason: 'lost' }), { code: 'invalid_document', path: '' }],
    ['key_id_not_sixteen_characters', core.canonicalize({ v: 1, type: 'revocation', org: 'org_1', revoked_kid: 'abc', issued_at: 1 }), { code: 'invalid_document', path: '/revoked_kid' }],
    ['a_message_document', core.canonicalize(message()), { code: 'unsupported_document', path: '/type' }],
    ['not_canonical', `${notice}\n`, { code: 'not_canonical', detail: 'unexpected_character' }],
  ].map(([name, text, problem]) => {
    const read = core.readRevocationNotice(text);
    expectEqual(read.ok ? null : read.problem, problem, `revocation notice ${name}`);
    return { name, text, problem };
  });
  const check = '{"mode":"live","nonce":"0123456789abcdef0123456789abcdef","org":"org_01JE0000000000000000000000","type":"setup_check","v":1}';
  const setupChecks = [
    ['good', check, null],
    ['nonce_too_short', check.replace('0123456789abcdef0123456789abcdef', 'abc'), { code: 'invalid_document', path: '/nonce' }],
    ['a_message_document', core.canonicalize(message()), { code: 'unsupported_document', path: '/type' }],
  ].map(([name, text, problem]) => {
    const read = core.readSetupCheck(text);
    expectEqual(read.ok ? null : read.problem, problem, `setup check ${name}`);
    return { name, text, problem };
  });
  const digests = [[valid[0].text], [valid[1].text, valid[3].text], [valid[3].text, valid[1].text]].map((list) => ({ documents: list, documents_sha256: core.documentsDigest(list) }));
  return {
    description:
      'Documents (SPEC.md, "The message document", "Revocation", "Setup check"). messages: writing `document` canonically gives `text`, whose SHA-256 is `sha256`, and reading `text` succeeds. invalid_messages: reading `text` as a message document fails with `problem` (checks run in the order of SPEC.md; the first problem is reported). revocations and setup_checks: `problem` is null when the text is a good notice or check. digests: the one hash for a request\'s documents, in order.',
    messages: valid,
    invalid_messages: invalid,
    revocations,
    setup_checks: setupChecks,
    digests,
  };
}

async function browserKeygen() {
  const encode = [];
  for (const key of Object.values(KEYS).slice(0, 6)) {
    const made = await keygen.encodeSigningKey(key.role, key.algorithm, key.secretBytes, key.publicKey.bytes);
    expectEqual([made.secret, made.public, made.keyId], [key.secretText, key.publicKey.text, key.publicKey.keyId], `browser module encoding of ${key.name}`);
    encode.push({ role: key.role, algorithm: key.algorithm, secret_hex: hex(key.secretBytes), public_hex: hex(key.publicKey.bytes), secret_parts: parts(made.secret), public: made.public, key_id: made.keyId });
  }
  const ed = KEYS['ed25519 live key 1'];
  const ec = KEYS['p256 backup key 1'];
  const offCurve = Buffer.from(ec.publicKey.bytes);
  offCurve[63] ^= 1;
  const flip = (text) => `${text.slice(0, 30)}${text[30] === 'a' ? 'b' : 'a'}${text.slice(31)}`;
  const read = [];
  for (const [name, text] of [
    ['ed25519_public_key', ed.publicKey.text],
    ['p256_public_key', ec.publicKey.text],
    ['a_secret_key', ed.secretText],
    ['one_character_changed', flip(ed.publicKey.text)],
    ['relabelled', ed.publicKey.text.replace('cgpk_live_', 'cgpk_test_')],
    ['space_at_the_end', `${ed.publicKey.text} `],
    ['capital_letters', ed.publicKey.text.toUpperCase()],
    ['p256_point_not_on_the_curve', craft('cgpk_backup_', 2, offCurve)],
    ['unknown_algorithm', craft('cgpk_live_', 3, ed.publicKey.bytes)],
    ['empty', ''],
  ]) {
    const result = await keygen.readPublicKey(text);
    let expected = null;
    try {
      const parsed = core.parsePublicKey(text);
      expected = { role: parsed.role, algorithm: parsed.algorithm, keyId: parsed.keyId };
    } catch {
      expected = null;
    }
    expectEqual(result, expected, `browser module reading ${name}`);
    read.push({ name, text_parts: parts(text), result: result === null ? null : { role: result.role, algorithm: result.algorithm, key_id: result.keyId } });
  }
  return {
    description:
      'The browser key module (SPEC.md, "Creating keys in the browser"). encode: encodeSigningKey(role, algorithm, secret bytes, public bytes) gives the secret key text (join `secret_parts`), the public key text and the key ID: the same as keys.json, from the module that runs in the browser. read_public_key: what readPublicKey answers for a pasted text (join `text_parts`); null when it is not a whole, correctly copied public key. Keys that generateSigningKeys() makes are random, so they are tested by reading them back with the core, not by vectors.',
    module: 'server/signing/browser/keygen-1.0.0.js',
    encode,
    read_public_key: read,
  };
}

function tables() {
  return {
    description:
      'The fixed tables of the text and address rules (SPEC.md, "Text rules"). Every port uses these, never its own runtime\'s Unicode data, so a text gets the same answer everywhere. Ranges are inclusive pairs of code points. In the word lists an entry in plain ASCII matches only plain ASCII words (with LEET applied), an entry with any other character matches with MARKS removed on both sides, and an entry that starts with "=" matches only with exactly its marks. The yo, ha and ig lists are starter lists.',
    ignorable: data.IGNORABLE,
    marks: data.MARKS,
    lowercase: data.LOWERCASE,
    digit_zeros: data.DIGIT_ZEROS,
    lookalikes: data.LOOKALIKES,
    leet: data.LEET,
    separators: data.SEPARATORS,
    unspaced_scripts: data.UNSPACED_SCRIPTS,
    clause_ends: Array.from(data.CLAUSE_ENDS),
    question_marks: Array.from(data.QUESTION_MARKS),
    commas: Array.from(data.COMMAS),
    request_reach: data.REQUEST_REACH,
    request_gap: data.REQUEST_GAP,
    report_reach: data.REPORT_REACH,
    secret_words: data.SECRET_WORDS,
    request_words: data.REQUEST_WORDS,
    request_languages: data.REQUEST_LANGUAGES,
    currency_signs: Array.from(data.CURRENCY_SIGNS),
    currency_words: data.CURRENCY_WORDS,
    top_level_domains: data.TOP_LEVEL_DOMAINS,
    word_like_domains: data.WORD_LIKE_DOMAINS,
    placeholders: data.PLACEHOLDERS,
    utm_parameters: data.UTM_PARAMETERS,
    schema_versions: data.SCHEMA_VERSIONS,
    language_names: data.LANGUAGE_NAMES,
  };
}

export async function formats() {
  return {
    'canonical.json': canonical(),
    'keys.json': keys(),
    'signatures.json': await signatures(),
    'documents.json': documents(),
    'browser-keygen.json': await browserKeygen(),
    'data.json': tables(),
  };
}
