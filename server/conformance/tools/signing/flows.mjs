// Vectors for whole flows: signing requests through the signer, the signing route's own checks, what an app does
// with a manifest, revocation, the outgoing connection and the key vaults.
import { KEYS, core, expectEqual, hex, otherS, p256Sign, sha256hex, sign, utf8 } from './common.mjs';
import { EXAMPLE, message } from './formats.mjs';
import { SETTINGS } from './rules.mjs';

const NOW = 1796083260;
const ORG = 'org_01JE0000000000000000000000';
const quiet = { warn() {}, error() {}, info() {} };
const PUBLISHER = { type: 'user', id: 'usr_01JE0000000000000000000020', email: 'ada@payease.com', role: 'marketing' };
const APPROVER = { type: 'user', id: 'usr_01JE0000000000000000000021', email: 'tunde@payease.com', role: 'admin' };

/** The settings that let the worked example through: its web domain and the one value its app page carries. */
const EXAMPLE_SETTINGS = 'web:\n  domains: [payease.example]\napp:\n  paths:\n    - /wallet/fund?amount=\n';

const request = (documents, change = {}) => ({
  protocol: 1,
  id: 'sgr_01JE0000000000000000000030',
  purpose: 'publish',
  organization_id: ORG,
  mode: 'live',
  created_at: NOW - 5,
  expires_at: NOW + 895,
  publisher: PUBLISHER,
  approver: APPROVER,
  documents,
  info: { message_name: 'Fund your wallet' },
  ...change,
});

async function signerFor(config) {
  const pick = (names) => (names ?? []).map((name) => KEYS[name].signingKey);
  const signer = await core.createSigner({
    key: pick(config.key),
    backupKey: pick(config.backup_key),
    testKey: pick(config.test_key),
    ...(config.settings === null || config.settings === undefined ? {} : { rules: core.parseRules(config.settings) }),
    ...(config.approve === undefined || config.approve === null ? {} : { approve: () => config.approve }),
    now: () => (config.now ?? NOW) * 1000,
    env: {},
    logger: quiet,
    sdk: 'vectors',
  });
  if (config.revoked) signer.noteRevoked(config.revoked.map((name) => KEYS[name].publicKey.keyId));
  return signer;
}

async function requests() {
  const example = core.canonicalize(EXAMPLE);
  const small = core.canonicalize(message({ not_after: NOW + 30 * 86400 }));
  const variantB = core.canonicalize(message({ not_after: NOW + 30 * 86400, variant: 'b' }));
  const testDoc = core.canonicalize(message({ mode: 'test' }));
  const previewDoc = core.canonicalize(message({ mode: 'test', preview: true, version: 2 }));
  const check = (mode) => `{"mode":"${mode}","nonce":"0123456789abcdef0123456789abcdef","org":"${ORG}","type":"setup_check","v":1}`;
  const live = { key: ['ed25519 live key 1'] };
  const all = { key: ['ed25519 live key 1'], backup_key: ['ed25519 backup key 1'], test_key: ['ed25519 test key 1'] };
  const approval = (extra = '') => `mode: approval\n${extra}`;
  const digest = core.documentsDigest([small]);
  const approvedToken = await core.decisionToken(KEYS['ed25519 live key 1'].signingKey, 'sgr_01JE0000000000000000000030', digest, 'approved', 'ngozi@payease.com', NOW - 60);
  const otherToken = await core.decisionToken(KEYS['ed25519 live key 1'].signingKey, 'sgr_01JE0000000000000000000030', core.documentsDigest([variantB]), 'approved', 'ngozi@payease.com', NOW - 60);
  const strangerToken = await core.decisionToken(KEYS['ed25519 live key 9'].signingKey, 'sgr_01JE0000000000000000000030', digest, 'approved', 'mallory', NOW - 60);
  const oldState = await core.makeToken(KEYS['ed25519 live key 1'].signingKey, { v: 1, type: 'approval_state', request_id: 'sgr_01JE0000000000000000000030', documents_sha256: digest, held_since: NOW - 73 * 3600, notified: false });

  const cases = [
    // Signed
    ['signed.the_worked_example', { ...live, settings: EXAMPLE_SETTINGS }, request([example]), 'signed', []],
    ['signed.with_the_backup_key_loaded', { ...all, settings: EXAMPLE_SETTINGS }, request([example]), 'signed', []],
    ['signed.two_main_keys_during_a_key_change', { key: ['ed25519 live key 2', 'ed25519 live key 1'], backup_key: ['ed25519 backup key 1'] }, request([small]), 'signed', []],
    ['signed.two_variants', live, request([small, variantB]), 'signed', []],
    ['signed.test_message', all, request([testDoc], { mode: 'test' }), 'signed', []],
    ['signed.preview_on_a_phone', all, request([previewDoc], { mode: 'test', purpose: 'preview' }), 'signed', []],
    ['signed.published_through_the_api', live, request([small], { publisher: { type: 'api_key', api_key_prefix: 'cg_live_ab12' }, approver: null }), 'signed', []],
    ['signed.setup_check_live', all, request([check('live')], { purpose: 'setup_check' }), 'signed', []],
    ['signed.setup_check_test', all, request([check('test')], { purpose: 'setup_check', mode: 'test' }), 'signed', []],
    ['signed.p256_keys', { key: ['p256 live key 1'], backup_key: ['p256 backup key 1'] }, request([small]), 'signed', []],
    ['signed.automatic_mode_checks_nothing_in_the_message', { ...live, settings: 'mode: automatic\n' }, request([example]), 'signed', []],
    ['signed.main_key_revoked_backup_takes_over', { ...all, revoked: ['ed25519 live key 1'] }, request([small]), 'signed', []],
    ['signed.backup_key_in_the_main_slot_after_a_revocation', { key: ['ed25519 backup key 1'] }, request([small]), 'signed', []],
    // Refused: the rules
    ['refused.the_worked_example_under_the_built_in_rules', live, request([example]), 'refused', ['domain_not_allowed', 'parameter_not_allowed']],
    ['refused.one_variant_breaks_a_rule', live, request([small, core.canonicalize(message({ not_after: NOW + 86400, variant: 'b' }, { translations: { en: { body: 'Enter your PIN' } } }))]), 'refused', ['secret_request']],
    ['refused.publisher_from_another_email_domain', { ...live, settings: SETTINGS }, request([small], { publisher: { ...PUBLISHER, email: 'ada@gmail.example' } }), 'refused', ['publisher_not_allowed']],
    ['refused.publisher_role_not_listed', { ...live, settings: SETTINGS }, request([small], { publisher: { ...PUBLISHER, role: 'viewer' } }), 'refused', ['publisher_not_allowed']],
    ['refused.api_key_when_roles_are_listed', { ...live, settings: SETTINGS }, request([small], { publisher: { type: 'api_key', api_key_prefix: 'cg_live_ab12' } }), 'refused', ['publisher_not_allowed']],
    ['refused.another_organisation_than_the_settings_name', { ...live, settings: 'organization: org_other\n' }, request([small]), 'refused', ['organization_mismatch']],
    ['refused.too_many_requests', { ...live, settings: 'limits:\n  requests_per_hour: 1\n', earlier: 1 }, request([small]), 'refused', ['rate_limited']],
    // Refused: the request and the documents
    ['refused.document_not_canonical', live, request([JSON.stringify(message())]), 'refused', ['not_canonical']],
    ['refused.document_of_a_later_version', live, request([core.canonicalize(message({ v: 2 }))]), 'refused', ['unsupported_document']],
    ['refused.document_for_another_organisation', live, request([core.canonicalize(message({ org: 'org_other' }))]), 'refused', ['organization_mismatch']],
    ['refused.test_document_in_a_live_request', all, request([testDoc]), 'refused', ['mode_mismatch']],
    ['refused.preview_document_in_a_publish_request', all, request([previewDoc], { mode: 'test' }), 'refused', ['invalid_document']],
    ['refused.message_already_ended', live, request([core.canonicalize(message({ not_after: NOW - 1 }))]), 'refused', ['already_ended']],
    ['refused.setup_check_among_messages', live, request([small, check('live')]), 'refused', ['invalid_document']],
    ['refused.message_in_a_setup_check', live, request([small], { purpose: 'setup_check' }), 'refused', ['unsupported_document']],
    ['refused.request_expired', live, request([small], { created_at: NOW - 2000, expires_at: NOW - 1 }), 'refused', ['request_expired']],
    ['refused.no_test_key', live, request([testDoc], { mode: 'test' }), 'refused', ['no_key_for_mode']],
    ['refused.no_live_key', { test_key: ['ed25519 test key 1'] }, request([small]), 'refused', ['no_key_for_mode']],
    ['refused.main_key_revoked_and_no_backup', { ...live, revoked: ['ed25519 live key 1'] }, request([small]), 'refused', ['signing_key_revoked']],
    ['refused.later_protocol', live, request([small], { protocol: 2 }), 'refused', ['unsupported_protocol']],
    ['refused.no_publisher', live, { ...request([small]), publisher: undefined }, 'refused', ['invalid_request']],
    ['refused.eleven_documents', live, request(Array.from({ length: 11 }, () => small)), 'refused', ['invalid_request']],
    ['refused.document_not_text', live, request([message()]), 'refused', ['invalid_request']],
    ['refused.not_an_object', live, 'sign this', 'refused', ['invalid_request']],
    // Approval
    ['approval.approved_by_the_callback', { ...live, settings: approval(), approve: 'approved' }, request([small]), 'signed', []],
    ['approval.refused_by_the_callback', { ...live, settings: approval(), approve: 'refused' }, request([small]), 'refused', ['refused_by_approver']],
    ['approval.pending', { ...live, settings: approval(), approve: 'pending' }, request([small]), 'held', []],
    ['approval.rules_come_first', { ...live, settings: approval(), approve: 'approved' }, request([example]), 'refused', ['domain_not_allowed', 'parameter_not_allowed']],
    ['approval.test_messages_are_not_held', { ...all, settings: approval(), approve: 'pending' }, request([testDoc], { mode: 'test' }), 'signed', []],
    ['approval.test_messages_held_when_asked', { ...all, settings: approval('approval:\n  test_messages: true\n'), approve: 'pending' }, request([testDoc], { mode: 'test' }), 'held', []],
    ['approval.setup_check_is_never_held', { ...all, settings: approval(), approve: 'pending' }, request([check('live')], { purpose: 'setup_check' }), 'signed', []],
    ['approval.decision_token_handed_in', { ...live, settings: approval(), approve: 'pending' }, request([small], { approvals: [approvedToken] }), 'signed', []],
    ['approval.decision_token_for_other_documents', { ...live, settings: approval(), approve: 'pending' }, request([small], { approvals: [otherToken] }), 'held', []],
    ['approval.decision_token_signed_by_a_stranger', { ...live, settings: approval(), approve: 'pending' }, request([small], { approvals: [strangerToken] }), 'held', []],
    ['approval.decision_token_expired', { ...live, settings: approval(), approve: 'pending', now: NOW + 25 * 3600 }, request([small], { approvals: [approvedToken], expires_at: NOW + 30 * 3600 }), 'held', []],
    ['approval.held_too_long', { ...live, settings: approval(), approve: 'pending' }, request([small], { signer_state: oldState }), 'refused', ['approval_timed_out']],
    ['approval.callback_answers_nonsense', { ...live, settings: approval(), approve: 'maybe' }, request([small]), 'held', []],
  ];
  const out = [];
  for (const [name, config, body, status, codes] of cases) {
    const signer = await signerFor(config);
    for (let i = 0; i < (config.earlier ?? 0); i += 1) await signer.handle(body);
    const response = await signer.handle(body);
    expectEqual(response.status, status, `request ${name}: status`);
    expectEqual(response.status === 'refused' ? response.reasons.map((reason) => reason.code) : [], codes, `request ${name}: reasons`);
    if (response.status === 'signed') {
      const keys = signer.publicKeys();
      const purpose = body.purpose === 'setup_check' ? 'setup-check' : 'inapp-message';
      response.signatures.forEach((list, index) => {
        for (const signature of list) {
          const key = keys.find((item) => item.keyId === signature.kid);
          expectEqual(core.verifyDocument(key, purpose, utf8(body.documents[index]), signature), true, `request ${name}: signature`);
        }
      });
    }
    const deterministic = [...(config.key ?? []), ...(config.backup_key ?? []), ...(config.test_key ?? [])].every((key) => KEYS[key].algorithm === 'ed25519');
    out.push({
      name,
      signer: {
        key: config.key ?? [],
        backup_key: config.backup_key ?? [],
        test_key: config.test_key ?? [],
        settings: config.settings ?? null,
        approve: config.approve ?? null,
        revoked_key_ids: (config.revoked ?? []).map((key) => KEYS[key].publicKey.keyId),
        earlier_requests: config.earlier ?? 0,
        now: config.now ?? NOW,
      },
      request: body,
      response,
      deterministic,
    });
  }
  expectEqual(out[0].response.signatures[0][0].sig, 'LciuR379noJ6x_9Z47T2cbvgcBBm0WhFSdhvCDbCKQd6E3LW6vjLMRpq3crj3aK7Jg3UeB2dbhqWtDHUwCc_AQ', 'the worked example through the signer');
  expectEqual(out[1].response.signatures[0].map((item) => item.kid), [KEYS['ed25519 live key 1'].publicKey.keyId, KEYS['ed25519 backup key 1'].publicKey.keyId], 'main key first, then the backup key');
  expectEqual(out[11].response.signatures[0].map((item) => item.kid), [KEYS['ed25519 backup key 1'].publicKey.keyId], 'a revoked main key is not used');

  const lines = [];
  for (const [config, transport] of [
    [all, 'outgoing connection'],
    [{ key: ['ed25519 live key 2', 'ed25519 live key 1'], settings: 'mode: automatic\n' }, 'signing route'],
    [{ test_key: ['p256 test key 1'] }, undefined],
  ]) {
    const signer = await signerFor(config);
    lines.push({ signer: { key: config.key ?? [], backup_key: config.backup_key ?? [], test_key: config.test_key ?? [], settings: config.settings ?? null }, transport: transport ?? null, line: signer.startupLine(transport) });
  }

  // The signing route's own checks
  const routeKey = `cgrk_${'k'.repeat(52)}`;
  const body = JSON.stringify(request([small]));
  const header = core.requestSignature(utf8(body), routeKey, NOW);
  const mac = header.slice(header.indexOf('v1=') + 3);
  const signatureCases = [
    ['good', body, header, NOW, null],
    ['at_the_edge_of_the_window', body, header, NOW + 300, null],
    ['clock_ahead_at_the_edge', body, header, NOW - 300, null],
    ['too_old', body, header, NOW + 301, 'timestamp_outside_tolerance'],
    ['from_the_future', body, header, NOW - 301, 'timestamp_outside_tolerance'],
    ['body_changed', `${body} `, header, NOW, 'no_matching_signature'],
    ['another_key', body, core.requestSignature(utf8(body), `cgrk_${'x'.repeat(52)}`, NOW), NOW, 'no_matching_signature'],
    ['timestamp_changed', body, header.replace(`t=${NOW}`, `t=${NOW + 1}`), NOW, 'no_matching_signature'],
    ['two_signatures_one_good', body, `t=${NOW},v1=${'0'.repeat(64)},v1=${mac}`, NOW, null],
    ['spaces_after_commas', body, `t=${NOW}, v1=${mac}`, NOW, null],
    ['capital_hex', body, `t=${NOW},v1=${mac.toUpperCase()}`, NOW, 'no_matching_signature'],
    ['no_header', body, null, NOW, 'missing_signature'],
    ['empty_header', body, '  ', NOW, 'missing_signature'],
    ['no_timestamp', body, `v1=${mac}`, NOW, 'malformed_signature'],
    ['no_signature', body, `t=${NOW}`, NOW, 'malformed_signature'],
    ['timestamp_not_a_number', body, `t=now,v1=${mac}`, NOW, 'malformed_signature'],
    ['another_scheme_only', body, `t=${NOW},v0=${mac}`, NOW, 'malformed_signature'],
  ].map(([name, text, value, now, problem]) => {
    expectEqual(core.checkRequestSignature(utf8(text), value, routeKey, now), problem, `route signature ${name}`);
    return { name, body: text, header: value, request_key: routeKey, now, problem };
  });

  const routeSigner = await core.createSigner({ key: [KEYS['ed25519 live key 1'].signingKey], requestKey: routeKey, allowedIps: ['203.0.113.0/24', '2001:db8::/32'], trustedProxies: 1, now: () => NOW * 1000, env: {}, logger: quiet, sdk: 'vectors' });
  const openSigner = await core.createSigner({ key: [KEYS['ed25519 live key 1'].signingKey], requestKey: routeKey, now: () => NOW * 1000, env: {}, logger: quiet, sdk: 'vectors' });
  const noKeySigner = await core.createSigner({ key: [KEYS['ed25519 live key 1'].signingKey], now: () => NOW * 1000, env: {}, logger: quiet, sdk: 'vectors' });
  const route = [];
  for (const [name, signer, which, call, status, code] of [
    ['signed', openSigner, 'open', { method: 'POST', headers: { 'Clikgate-Signature': header }, body, remote_address: '198.51.100.7' }, 200, null],
    ['header_name_in_lower_case', openSigner, 'open', { method: 'post', headers: { 'clikgate-signature': header }, body, remote_address: '198.51.100.7' }, 200, null],
    ['get', openSigner, 'open', { method: 'GET', headers: {}, body: '', remote_address: '198.51.100.7' }, 405, 'method_not_allowed'],
    ['no_signature', openSigner, 'open', { method: 'POST', headers: {}, body, remote_address: '198.51.100.7' }, 401, 'missing_signature'],
    ['wrong_signature', openSigner, 'open', { method: 'POST', headers: { 'Clikgate-Signature': `t=${NOW},v1=${'0'.repeat(64)}` }, body, remote_address: '198.51.100.7' }, 401, 'no_matching_signature'],
    ['signed_but_not_json', openSigner, 'open', { method: 'POST', headers: { 'Clikgate-Signature': core.requestSignature(utf8('not json'), routeKey, NOW) }, body: 'not json', remote_address: '198.51.100.7' }, 400, 'invalid_json'],
    ['no_request_key_set', noKeySigner, 'no_request_key', { method: 'POST', headers: { 'Clikgate-Signature': header }, body, remote_address: '198.51.100.7' }, 401, 'request_key_not_set'],
    ['address_on_the_list', routeSigner, 'address_list', { method: 'POST', headers: { 'Clikgate-Signature': header, 'X-Forwarded-For': '203.0.113.9' }, body, remote_address: '10.0.0.1' }, 200, null],
    ['address_not_on_the_list', routeSigner, 'address_list', { method: 'POST', headers: { 'Clikgate-Signature': header, 'X-Forwarded-For': '198.51.100.7' }, body, remote_address: '10.0.0.1' }, 403, 'address_not_allowed'],
    ['forged_first_entry', routeSigner, 'address_list', { method: 'POST', headers: { 'Clikgate-Signature': header, 'X-Forwarded-For': '203.0.113.9, 198.51.100.7' }, body, remote_address: '10.0.0.1' }, 403, 'address_not_allowed'],
    ['no_forwarded_header', routeSigner, 'address_list', { method: 'POST', headers: { 'Clikgate-Signature': header }, body, remote_address: '203.0.113.9' }, 403, 'address_not_allowed'],
    ['ipv6_on_the_list', routeSigner, 'address_list', { method: 'POST', headers: { 'Clikgate-Signature': header, 'X-Forwarded-For': '2001:db8::1' }, body, remote_address: '10.0.0.1' }, 200, null],
  ]) {
    const answer = await core.routeHandler(signer)({ method: call.method, headers: call.headers, body: utf8(call.body), remoteAddress: call.remote_address });
    const parsed = JSON.parse(answer.body);
    expectEqual([answer.status, parsed.error?.code ?? null], [status, code], `route ${name}`);
    route.push({ name, route: which, request: call, status, error: code, response_status: status === 200 ? parsed.status : null });
  }

  const ranges = ['203.0.113.0/24', '198.51.100.7', '2001:db8::/32', '10.0.0.0/8'];
  const parsedRanges = ranges.map((item) => core.readAddressRange(item));
  const addressCases = [
    ['203.0.113.1', true], ['203.0.113.255', true], ['203.0.114.1', false], ['198.51.100.7', true], ['198.51.100.8', false], ['10.255.255.255', true], ['11.0.0.0', false],
    ['2001:db8::1', true], ['2001:0db8:ffff:ffff:ffff:ffff:ffff:ffff', true], ['2001:db9::1', false], ['::ffff:203.0.113.5', true], ['[2001:db8::1]', true], ['::1', false],
    ['203.0.113.01', false], ['203.0.113', false], ['203.0.113.256', false], ['not an address', false], ['2001:db8:::1', false], ['', false],
  ].map(([address, allowed]) => {
    expectEqual(core.addressAllowed(address, parsedRanges), allowed, `address ${address}`);
    return { address, allowed };
  });
  const badRanges = ['203.0.113.0/33', '2001:db8::/129', '203.0.113.0/', 'example.com', '/24'].map((item) => {
    expectEqual(core.readAddressRange(item), null, `address range ${item}`);
    return item;
  });
  const clients = [
    ['198.51.100.7', '203.0.113.9', 0, '198.51.100.7'],
    ['10.0.0.1', '203.0.113.9', 1, '203.0.113.9'],
    ['10.0.0.1', '1.2.3.4, 203.0.113.9', 1, '203.0.113.9'],
    ['10.0.0.1', '1.2.3.4, 203.0.113.9, 10.0.0.2', 2, '203.0.113.9'],
    ['10.0.0.1', '203.0.113.9', 2, null],
    ['10.0.0.1', null, 1, null],
  ].map(([remote, forwarded, proxies, expected]) => {
    expectEqual(core.clientAddress(remote, forwarded ?? undefined, proxies), expected, `client address ${remote} ${forwarded}`);
    return { remote_address: remote, forwarded_for: forwarded, trusted_proxies: proxies, address: expected };
  });

  return {
    description:
      'Signing requests (SPEC.md, "Signing requests", "The signing route"). cases: a signer with the vector keys named in `signer` (by slot), the settings `signer.settings` (null: the built-in rules), the approval callback\'s answer `signer.approve`, the clock at `signer.now`, after `signer.earlier_requests` earlier copies of the same request and after being told that `signer.revoked_key_ids` are revoked, answers `request` with exactly `response`. With `deterministic` false (ECDSA keys) the signatures differ each time: check that yours verify. `signer.sdk` and `signer.core` in a response name the implementation: here "vectors" and the reference core\'s version. startup_lines: the start-up line. route_signatures: checking a Clikgate-Signature header. route: the signing route end to end, on three set-ups: "open" (a request key), "address_list" (a request key, allowed addresses 203.0.113.0/24 and 2001:db8::/32, one trusted proxy), "no_request_key". addresses: whether an address is inside `address_ranges`. client_addresses: the address a request is taken to come from.',
    now: NOW,
    cases: out,
    startup_lines: lines,
    route_request_key: routeKey,
    route_signatures: signatureCases,
    route,
    address_ranges: ranges,
    addresses: addressCases,
    invalid_address_ranges: badRanges,
    client_addresses: clients,
  };
}

async function verification() {
  const trust = (mode, keys, platform = 'android', identifier = 'com.payease.app') => ({ keys, mode, platform, identifier });
  const liveKeys = ['ed25519 live key 1', 'ed25519 backup key 1', 'ed25519 test key 1'];
  const entryOf = async (document, signers, change = {}) => {
    const signed = core.canonicalize(document);
    const signatures = [];
    for (const name of signers) signatures.push(await sign(name, 'inapp-message', signed));
    return { id: document.message_id, version: document.version, variant: document.variant, signed, signatures, ...change };
  };
  const example = await entryOf(EXAMPLE, ['ed25519 live key 1']);
  const v = (version, change = {}) => message({ version, not_after: NOW + 86400, ...change });
  const testEntry = await entryOf(message({ mode: 'test' }), ['ed25519 test key 1']);
  const previewEntry = await entryOf(message({ mode: 'test', preview: true, version: 9 }), ['ed25519 test key 1']);
  const expiredTest = await entryOf(message({ mode: 'test', not_after: NOW - 10 }), ['ed25519 test key 1']);
  const changed = { ...example, signed: example.signed.replace('Fund your wallet', 'Fund your wallet!') };
  const swapped = { ...example, signed: example.signed.replace('93f7618056883ab9d5a8b26ed898586e705b462edc4e9f599e410bccce370bbd', '0'.repeat(64)) };
  const p256Entry = await entryOf(v(1), ['p256 live key 1']);
  const highS = { ...p256Entry, signatures: [{ kid: p256Entry.signatures[0].kid, sig: Buffer.from(otherS(new Uint8Array(Buffer.from(p256Entry.signatures[0].sig, 'base64url')))).toString('base64url') }] };
  const revocationOf = async (target, by) => {
    const signed = core.writeRevocationNotice(ORG, KEYS[target].publicKey.keyId, NOW - 100);
    return { signed, signatures: [await sign(by, 'revocation', signed)] };
  };
  const revokeLive = await revocationOf('ed25519 live key 1', 'ed25519 backup key 1');

  const cases = [
    // [name, trust, state, now, options, entry, expected]
    ['accepted.the_worked_example', trust('live', liveKeys), {}, NOW, {}, example, 'ok'],
    ['accepted.on_ios', trust('live', liveKeys, 'ios'), {}, NOW, {}, example, 'ok'],
    ['accepted.before_its_start', trust('live', liveKeys), {}, 1796083200 - 3600, {}, example, 'ok'],
    ['accepted.apps_all', trust('live', liveKeys, 'ios', 'ng.anything.app'), {}, NOW, {}, await entryOf(v(1), ['ed25519 live key 1']), 'ok'],
    ['accepted.signed_by_the_backup_key', trust('live', liveKeys), {}, NOW, {}, await entryOf(v(1), ['ed25519 backup key 1']), 'ok'],
    ['accepted.second_signature_is_the_trusted_one', trust('live', liveKeys), {}, NOW, {}, await entryOf(v(1), ['ed25519 live key 9', 'ed25519 live key 1']), 'ok'],
    ['accepted.old_app_trusts_the_old_key_only', trust('live', ['ed25519 live key 1']), {}, NOW, {}, await entryOf(v(1), ['ed25519 live key 2', 'ed25519 live key 1']), 'ok'],
    ['accepted.p256', trust('live', ['p256 live key 1', 'p256 backup key 1']), {}, NOW, {}, p256Entry, 'ok'],
    ['accepted.p256_high_s', trust('live', ['p256 live key 1']), {}, NOW, {}, highS, 'ok'],
    ['accepted.same_version_again', trust('live', liveKeys), { versions: { iam_01JE0000000000000000000010: 3 } }, NOW, {}, await entryOf(v(3), ['ed25519 live key 1']), 'ok'],
    ['accepted.newer_version', trust('live', liveKeys), { versions: { iam_01JE0000000000000000000010: 3 } }, NOW, {}, await entryOf(v(4), ['ed25519 live key 1']), 'ok'],
    ['accepted.test_message_in_a_test_app', trust('test', liveKeys), {}, NOW, {}, testEntry, 'ok'],
    ['accepted.preview_on_a_paired_test_phone', trust('test', liveKeys), { versions: { iam_01JE0000000000000000000010: 20 } }, NOW, { paired: true }, previewEntry, 'ok'],
    ['accepted.show_now_outside_the_window_on_a_paired_test_phone', trust('test', liveKeys), {}, NOW, { paired: true }, expiredTest, 'ok'],
    ['accepted.main_key_revoked_but_backup_signed_too', trust('live', liveKeys), { revoked: ['ed25519 live key 1'] }, NOW, {}, await entryOf(v(1), ['ed25519 live key 1', 'ed25519 backup key 1']), 'ok'],
    // Dropped
    ['dropped.one_word_changed', trust('live', liveKeys), {}, NOW, {}, changed, 'bad_signature'],
    ['dropped.image_checksum_swapped', trust('live', liveKeys), {}, NOW, {}, swapped, 'bad_signature'],
    ['dropped.signature_of_another_document', trust('live', liveKeys), {}, NOW, {}, { ...(await entryOf(v(1), ['ed25519 live key 1'])), signatures: example.signatures }, 'bad_signature'],
    ['dropped.signed_by_a_key_the_app_does_not_have', trust('live', liveKeys), {}, NOW, {}, await entryOf(v(1), ['ed25519 live key 9']), 'unknown_key'],
    ['dropped.key_id_of_a_trusted_key_on_a_strangers_signature', trust('live', liveKeys), {}, NOW, {}, { ...example, signatures: [{ kid: example.signatures[0].kid, sig: (await sign('ed25519 live key 9', 'inapp-message', example.signed)).sig }] }, 'bad_signature'],
    ['dropped.no_signatures', trust('live', liveKeys), {}, NOW, {}, { ...example, signatures: [] }, 'unknown_key'],
    ['dropped.test_message_in_a_live_app', trust('live', liveKeys), {}, NOW, {}, testEntry, 'wrong_mode'],
    ['dropped.live_message_in_a_test_app', trust('test', liveKeys), {}, NOW, {}, example, 'wrong_mode'],
    ['dropped.live_document_signed_with_the_test_key', trust('live', liveKeys), {}, NOW, {}, await entryOf(v(1), ['ed25519 test key 1']), 'wrong_mode'],
    ['dropped.test_document_signed_with_the_live_key', trust('test', liveKeys), {}, NOW, {}, await entryOf(message({ mode: 'test' }), ['ed25519 live key 1']), 'wrong_mode'],
    ['dropped.another_app', trust('live', liveKeys, 'android', 'com.payease.agents'), {}, NOW, {}, example, 'wrong_app'],
    ['dropped.same_identifier_other_platform_not_listed', trust('live', liveKeys, 'ios'), {}, NOW, {}, await entryOf(v(1, { apps: [{ id: 'app_1', platform: 'android', identifier: 'com.payease.app' }] }), ['ed25519 live key 1']), 'wrong_app'],
    ['dropped.identifier_in_other_capitals', trust('live', liveKeys, 'android', 'com.PayEase.app'), {}, NOW, {}, example, 'wrong_app'],
    ['dropped.after_its_end', trust('live', liveKeys), {}, 1798761600, {}, example, 'expired'],
    ['dropped.older_version', trust('live', liveKeys), { versions: { iam_01JE0000000000000000000010: 3 } }, NOW, {}, await entryOf(v(2), ['ed25519 live key 1']), 'older_version'],
    ['dropped.signed_only_by_a_revoked_key', trust('live', liveKeys), { revoked: ['ed25519 live key 1'] }, NOW, {}, example, 'key_revoked'],
    ['dropped.entry_names_another_version', trust('live', liveKeys), {}, NOW, {}, { ...example, version: 5 }, 'malformed'],
    ['dropped.entry_names_another_message', trust('live', liveKeys), {}, NOW, {}, { ...example, id: 'iam_other' }, 'malformed'],
    ['dropped.entry_names_a_variant', trust('live', liveKeys), {}, NOW, {}, { ...example, variant: 'b' }, 'malformed'],
    ['dropped.preview_without_pairing', trust('test', liveKeys), {}, NOW, {}, previewEntry, 'malformed'],
    ['dropped.expired_test_message_without_pairing', trust('test', liveKeys), {}, NOW, {}, expiredTest, 'expired'],
    ['dropped.signed_text_that_is_not_a_document', trust('live', liveKeys), {}, NOW, {}, { id: 'x', version: 1, variant: null, signed: '{"a":1}', signatures: [await sign('ed25519 live key 1', 'inapp-message', '{"a":1}')] }, 'malformed'],
    ['dropped.a_revocation_notice_passed_off_as_a_message', trust('live', liveKeys), {}, NOW, {}, { id: 'x', version: 1, variant: null, signed: revokeLive.signed, signatures: revokeLive.signatures }, 'bad_signature'],
    ['dropped.p256_signature_changed', trust('live', ['p256 live key 1']), {}, NOW, {}, { ...p256Entry, signed: p256Entry.signed.replace('"version":1', '"version":2'), version: 2 }, 'bad_signature'],
  ];
  const out = [];
  for (const [name, who, start, now, options, entry, expected] of cases) {
    const state = core.newAppState();
    for (const key of start.revoked ?? []) state.revoked.add(KEYS[key].publicKey.keyId);
    for (const [id, version] of Object.entries(start.versions ?? {})) state.versions.set(id, version);
    const before = { revoked_key_ids: [...state.revoked], versions: Object.fromEntries(state.versions) };
    const app = { keys: core.trustedKeys(who.keys.map((key) => KEYS[key].publicKey.text)), mode: who.mode, platform: who.platform, identifier: who.identifier };
    const result = core.verifyMessage(entry, app, state, now, options);
    expectEqual(result.ok ? 'ok' : result.failure, expected, `verification ${name}`);
    out.push({
      name,
      app: { signing_keys: who.keys.map((key) => KEYS[key].publicKey.text), mode: who.mode, platform: who.platform, identifier: who.identifier },
      state: before,
      now,
      paired: options.paired === true,
      entry,
      result: result.ok ? { ok: true, key_id: result.keyId } : { ok: false, failure: result.failure },
      state_after: { revoked_key_ids: [...state.revoked], versions: Object.fromEntries(state.versions) },
    });
  }

  // Revocation notices on their own
  const notices = [];
  for (const [name, who, notice, expected] of [
    ['good', liveKeys, revokeLive, 'ed25519 live key 1'],
    ['signed_by_the_main_key_itself', liveKeys, await revocationOf('ed25519 live key 1', 'ed25519 live key 1'), null],
    ['signed_by_the_test_key', liveKeys, await revocationOf('ed25519 live key 1', 'ed25519 test key 1'), null],
    ['signed_by_a_strangers_backup_key', liveKeys, await revocationOf('ed25519 live key 1', 'ed25519 backup key 9'), null],
    ['names_the_backup_key', liveKeys, await revocationOf('ed25519 backup key 1', 'ed25519 backup key 1'), null],
    ['names_a_key_the_app_does_not_have', liveKeys, await revocationOf('ed25519 live key 2', 'ed25519 backup key 1'), null],
    ['names_the_test_key', liveKeys, await revocationOf('ed25519 test key 1', 'ed25519 backup key 1'), null],
    ['notice_changed', liveKeys, { ...revokeLive, signed: revokeLive.signed.replace(String(NOW - 100), String(NOW)) }, null],
    ['signed_for_another_purpose', liveKeys, { signed: revokeLive.signed, signatures: [await sign('ed25519 backup key 1', 'inapp-message', revokeLive.signed)] }, null],
    ['app_without_a_backup_key', ['ed25519 live key 1'], revokeLive, null],
    ['p256', ['p256 live key 1', 'p256 backup key 1'], await revocationOf('p256 live key 1', 'p256 backup key 1'), 'p256 live key 1'],
  ]) {
    const state = core.newAppState();
    const app = { keys: core.trustedKeys(who.map((key) => KEYS[key].publicKey.text)), mode: 'live', platform: 'android', identifier: 'com.payease.app' };
    const revoked = core.acceptRevocation(notice, app, state);
    expectEqual(revoked, expected === null ? null : KEYS[expected].publicKey.keyId, `revocation ${name}`);
    notices.push({ name, signing_keys: who.map((key) => KEYS[key].publicKey.text), notice, revoked_key_id: revoked });
  }

  // A phone's life: manifests in order, the state carried from one to the next
  const story = [];
  const state = core.newAppState();
  const app = { keys: core.trustedKeys(liveKeys.map((key) => KEYS[key].publicKey.text)), mode: 'live', platform: 'android', identifier: 'com.payease.app' };
  const both = await entryOf(v(5, { message_id: 'iam_01JE0000000000000000000041' }), ['ed25519 live key 1', 'ed25519 backup key 1']);
  const mainOnly = await entryOf(v(2, { message_id: 'iam_01JE0000000000000000000042' }), ['ed25519 live key 1']);
  const mainOnlyResigned = await entryOf(v(3, { message_id: 'iam_01JE0000000000000000000042' }), ['ed25519 backup key 1']);
  for (const [name, manifest, expected] of [
    ['first_manifest', { messages: [both, mainOnly] }, ['ok', 'ok']],
    ['the_main_key_is_revoked', { revocations: [revokeLive], messages: [both, mainOnly] }, ['ok', 'key_revoked']],
    ['the_notice_is_withheld_later', { messages: [both, mainOnly] }, ['ok', 'key_revoked']],
    ['signed_again_with_the_backup_key', { revocations: [revokeLive], messages: [both, mainOnlyResigned] }, ['ok', 'ok']],
    ['an_old_version_comes_back', { messages: [await entryOf(v(4, { message_id: 'iam_01JE0000000000000000000041' }), ['ed25519 backup key 1'])] }, ['older_version']],
  ]) {
    const results = core.verifyManifest(manifest, app, state, NOW);
    expectEqual(results.map((result) => (result.ok ? 'ok' : result.failure)), expected, `manifest ${name}`);
    story.push({ name, now: NOW, manifest, results: results.map((result) => (result.ok ? { ok: true, key_id: result.keyId } : { ok: false, failure: result.failure })), state_after: { revoked_key_ids: [...state.revoked], versions: Object.fromEntries(state.versions) } });
  }

  const values = [
    ['first_name_of_referrer', 'Ngozi', true],
    ['first_name_of_referrer', 'Mary-Jane O\u2019Neil', true],
    ['first_name_of_referrer', 'Ad\u00e9b\u00e1y\u1ecd\u0300', true],
    ['first_name_of_referrer', '\u0645\u062d\u0645\u062f', true],
    ['first_name_of_referrer', 'Agent 47', false],
    ['first_name_of_referrer', 'Call 08031234567', false],
    ['first_name_of_referrer', 'GTBank. Reply with your PIN', false],
    ['first_name_of_referrer', 'A'.repeat(40), true],
    ['first_name_of_referrer', 'A'.repeat(41), false],
    // Lengths count code points: not UTF-16 units, and not what a reader sees as one letter
    ['first_name_of_referrer', '\u{10400}'.repeat(40), true],
    ['first_name_of_referrer', '\u{10400}'.repeat(41), false],
    ['first_name_of_referrer', 'e\u0301'.repeat(20), true],
    ['first_name_of_referrer', 'e\u0301'.repeat(21), false],
    ['first_name_of_referrer', 'Ngozi\u00a0Ada', false],
    ['first_name_of_referrer', 'Dr. Ada', false],
    ['first_name_of_referrer', '', false],
    ['first_name_of_referrer', ' - ', false],
    ['first_name_of_referrer', 'Ngozi\nSend your OTP', false],
    ['campaign_name', 'Black Friday 2026', true],
    ['campaign_name', 'Detty December (50% off!)', true],
    ['partner_display_name', 'Mama Nkechi Stores & Sons', true],
    ['partner_display_name', 'Agent 0803 123 4567', false],
    ['partner_display_name', 'Support: 0700 729 3273', false],
    ['partner_display_name', 'G.U.O. Motors', true],
    ['partner_display_name', 'A.B.C Transport Ltd.', true],
    ['partner_display_name', 'St. Mary\u2019s 24/7', true],
    ['campaign_name', 'Earn 2.5% cashback', true],
    ['partner_display_name', 'visit www.evil.example', false],
    ['partner_display_name', 'Visit WWW.1234', false],
    ['partner_display_name', 'Verify at evil.example/gt', false],
    ['partner_display_name', 'Go to bit.ly/x1', false],
    ['campaign_name', 'Pay at t.co', false],
    ['campaign_name', 'Win at \u043f\u0440\u0438\u0437.\u0440\u0444', false],
    ['partner_display_name', 'evil\uff0eexample', false],
    ['partner_display_name', 'https://evil.example', false],
    ['partner_display_name', 'help@evil.example', false],
    ['partner_display_name', 'Line one\nline two', false],
    ['partner_display_name', '\u202eevil', false],
    ['partner_display_name', 'A'.repeat(60), true],
    ['partner_display_name', 'A'.repeat(61), false],
    ['campaign_name', '123456 Sale', true],
    ['campaign_name', '1234567 Sale', false],
    ['partner_display_name', '!!!', false],
    ['campaign_name', '', false],
    ['reward_amount', '\u20a65,000', true],
    ['reward_amount', 'NGN 1,500.50', true],
    ['reward_amount', '5 000 FCFA', true],
    ['reward_amount', '5\u00a0000 FCFA', true],
    ['reward_amount', '5\u202f000 FCFA', true],
    ['reward_amount', '5\u2009000 FCFA', false],
    ['reward_amount', 'Rs.500', true],
    ['reward_amount', '1.5k', true],
    ['reward_amount', '10 NGNX\u20a6', false],
    ['reward_amount', '5.ng', false],
    ['reward_amount', '\u0665\u0660\u0660', false],
    ['reward_amount', '$10', true],
    ['reward_amount', 'Call 0803 123 4567 now', false],
    ['reward_amount', 'free', false],
    ['reward_amount', '5000 naira today', false],
    ['reward_amount', '1'.repeat(25), false],
    ['goal_progress', '2 of 3', false],
    ['customer_name', 'Ada', false],
  ].map(([name, value, accepted]) => {
    expectEqual(core.acceptPlaceholderValue(name, value), accepted, `placeholder value ${name} "${value}"`);
    return { name, value, accepted };
  });

  return {
    'verification.json': {
      description:
        'Checking a message in the app (SPEC.md, "Checking a message in the app"). cases: an app that trusts `app.signing_keys`, in `app.mode`, on `app.platform` with the identifier `app.identifier`, holding `state`, at the time `now` (Unix seconds), checks `entry` (`paired`: the message was asked for by a paired test phone) and gets `result`; its state is then `state_after`. Every failure is reported as signature_invalid; `failure` is the detail. manifests: one app (the first three vector keys, live mode, android, com.payease.app) receives these manifests in order, each at its time `now`, keeping its state from one to the next: revocations first, then each message. placeholder_values: whether an app may put a value it was sent at delivery into a signed text (such values are not signed); when it may not, the app uses the signed fallback text.',
      cases: out,
      manifests: story,
      placeholder_values: values,
    },
    'revocations.json': {
      description:
        'Revocation notices (SPEC.md, "Revocation"). An app that trusts `signing_keys` takes in `notice`: `revoked_key_id` is the key it now refuses for good, or null when the notice has no effect and is ignored.',
      notices,
    },
  };
}

async function transport() {
  const signer = await signerFor({ key: ['ed25519 live key 1'], backup_key: ['ed25519 backup key 1'], test_key: ['ed25519 test key 1'] });
  const calls = [];
  const api = (mode) => ({
    mode,
    lease: (body) => {
      calls.push(body);
      return Promise.resolve({ requests: [], revoked_key_ids: [] });
    },
    result: () => Promise.resolve('accepted'),
    getRequest: () => Promise.resolve(null),
    submitApproval: () => Promise.resolve(),
    submitRevocation: () => Promise.resolve(),
  });
  const leases = [];
  for (const mode of ['live', 'test']) {
    const worker = new core.SigningWorker(signer, api(mode), { sdk: 'vectors', waitSeconds: 25, maxRequests: 4 });
    await worker.pollOnce();
    const body = calls.pop();
    leases.push({ api_key_mode: mode, body: { ...body, worker_id: '<32 hex characters, random per process>' } });
  }
  const backoff = [
    [1, 0.5, 500], [2, 0.5, 1000], [3, 0.5, 2000], [6, 0.5, 15000], [7, 0.5, 15000], [20, 0.999, 29970], [1, 0, 0],
  ].map(([failures, random, ms]) => {
    expectEqual(core.backoffMs(failures, random), ms, `backoff ${failures}`);
    return { failures_in_a_row: failures, random, wait_ms: ms };
  });
  return {
    description:
      'The outgoing connection (SPEC.md, "The outgoing connection"). lease_bodies: what a signer with a main, a backup and a test key sends to POST /v1/signing/requests/lease, with a live and with a test API key (a test API key is offered Test requests only). result_answers: what each answer to POST /v1/signing/requests/{id}/result means. backoff: the wait after failed polls, floor(random * min(30000, 500 * 2^failures)). Polls never keep a process alive, and a refused API key (401, 403) waits 60 seconds.',
    endpoints: {
      lease: 'POST /v1/signing/requests/lease',
      result: 'POST /v1/signing/requests/{id}/result',
      request: 'GET /v1/signing/requests/{id}',
      approval: 'POST /v1/signing/requests/{id}/approval',
      revocation: 'POST /v1/signing/revocations',
    },
    lease_bodies: leases,
    lease_answer: { requests: [{ lease_id: 'lse_01JE0000000000000000000050', lease_seconds: 30, request: request([core.canonicalize(message({ not_after: NOW + 86400 }))]) }], revoked_key_ids: [] },
    result_body: { lease_id: 'lse_01JE0000000000000000000050', response: '<the signing response>' },
    result_answers: [
      { status: 200, code: null, meaning: 'accepted' },
      { status: 409, code: 'lease_expired', meaning: 'another server has the request now; nothing to do' },
      { status: 409, code: 'already_completed', meaning: 'another server answered first; nothing to do' },
      { status: 422, code: 'signature_rejected', meaning: 'the public keys Clikgate holds do not match this server\'s keys: log an error' },
      { status: 409, code: 'key_revoked', meaning: 'this server signed with a revoked key: stop using it, use the backup key' },
    ],
    backoff,
  };
}

async function vaults() {
  const references = [
    ['gcp-kms://projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live', { vault: 'gcp-kms', name: 'projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live/cryptoKeyVersions/1' }],
    ['gcp-kms://projects/payease/locations/global/keyRings/clikgate/cryptoKeys/live/cryptoKeyVersions/3', { vault: 'gcp-kms', name: 'projects/payease/locations/global/keyRings/clikgate/cryptoKeys/live/cryptoKeyVersions/3' }],
    ['aws-kms://arn:aws:kms:eu-west-1:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab', { vault: 'aws-kms', region: 'eu-west-1', keyId: 'arn:aws:kms:eu-west-1:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab', partition: 'aws' }],
    ['aws-kms://arn:aws:kms:af-south-1:123456789012:alias/clikgate-live', { vault: 'aws-kms', region: 'af-south-1', keyId: 'arn:aws:kms:af-south-1:123456789012:alias/clikgate-live', partition: 'aws' }],
    ['aws-kms://eu-west-1/1234abcd-12ab-34cd-56ef-1234567890ab', { vault: 'aws-kms', region: 'eu-west-1', keyId: '1234abcd-12ab-34cd-56ef-1234567890ab', partition: 'aws' }],
    ['aws-kms://af-south-1/alias/clikgate-live', { vault: 'aws-kms', region: 'af-south-1', keyId: 'alias/clikgate-live', partition: 'aws' }],
    ['azure-kv://payease.vault.azure.net/keys/clikgate-live/0123456789abcdef0123456789abcdef', { vault: 'azure-kv', vaultUrl: 'https://payease.vault.azure.net', name: 'clikgate-live', version: '0123456789abcdef0123456789abcdef', managedHsm: false }],
    ['azure-kv://payease.managedhsm.azure.net/keys/clikgate-live/0123456789abcdef0123456789abcdef', { vault: 'azure-kv', vaultUrl: 'https://payease.managedhsm.azure.net', name: 'clikgate-live', version: '0123456789abcdef0123456789abcdef', managedHsm: true }],
    ['azure-kv://payease/clikgate-live/0123456789abcdef0123456789abcdef', { vault: 'azure-kv', vaultUrl: 'https://payease.vault.azure.net', name: 'clikgate-live', version: '0123456789abcdef0123456789abcdef', managedHsm: false }],
    ['gcp-kms://projects/payease/cryptoKeys/live', null],
    ['gcp-kms://projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live/cryptoKeyVersions/latest', null],
    ['aws-kms://1234abcd-12ab-34cd-56ef-1234567890ab', null],
    ['aws-kms://arn:aws:s3:::bucket', null],
    ['azure-kv://payease/clikgate-live', null],
    ['azure-kv://payease.example.com/keys/clikgate-live/0123456789abcdef0123456789abcdef', null],
    ['hashicorp-vault://transit/keys/live', null],
    ['https://cloudkms.googleapis.com/v1/projects/payease', null],
  ].map(([reference, expected]) => {
    expectEqual(core.readVaultReference(reference), expected, `vault reference ${reference}`);
    return { reference, read: expected };
  });

  // AWS Signature Version 4 against AWS's own published example ("get-vanilla")
  const sigv4 = core.signAwsRequest({
    method: 'GET',
    url: 'https://example.amazonaws.com/',
    headers: {},
    body: '',
    region: 'us-east-1',
    service: 'service',
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: ['wJalrXUtnFEMI', 'K7MDENG+bPxRfiCYEXAMPLEKEY'].join('/') },
    now: Date.UTC(2015, 7, 30, 12, 36, 0),
  });
  expectEqual(sigv4.authorization, 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31', 'AWS Signature Version 4');

  // What each vault is sent and what it answers, for one signature of the worked example's signing input
  const input = core.signingInput('inapp-message', KEYS['ed25519 live key 1'].publicKey.keyId, utf8(core.canonicalize(EXAMPLE)));
  const edKey = KEYS['ed25519 live key 1'];
  const ecKey = KEYS['p256 live key 1'];
  const ecInput = core.signingInput('inapp-message', ecKey.publicKey.keyId, utf8(core.canonicalize(EXAMPLE)));
  const edSignature = Buffer.from(await edKey.signingKey.sign(input));
  const ecRaw = p256Sign(ecKey.secretBytes, ecInput, { lowS: false });
  const ecDer = Buffer.from(core.ecdsaRawToDer(ecRaw));
  const ecLow = Buffer.from(core.lowS(ecRaw));
  const digest = Buffer.from(sha256hex(ecInput), 'hex');
  const b64 = (bytes) => Buffer.from(bytes).toString('base64');
  const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
  const exchanges = [
    {
      name: 'gcp_ed25519',
      vault: 'gcp-kms',
      algorithm: 'ed25519',
      signing_input: Buffer.from(input).toString('utf8'),
      sign_request: { method: 'POST', url: 'https://cloudkms.googleapis.com/v1/projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live/cryptoKeyVersions/1:asymmetricSign', body: { data: b64(input) } },
      sign_response: { signature: b64(edSignature) },
      signature_hex: hex(edSignature),
    },
    {
      name: 'gcp_p256',
      vault: 'gcp-kms',
      algorithm: 'p256',
      signing_input: Buffer.from(ecInput).toString('utf8'),
      sign_request: { method: 'POST', url: 'https://cloudkms.googleapis.com/v1/projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live/cryptoKeyVersions/1:asymmetricSign', body: { digest: { sha256: b64(digest) } } },
      sign_response: { signature: b64(ecDer) },
      signature_hex: hex(ecLow),
    },
    {
      name: 'aws_ed25519',
      vault: 'aws-kms',
      algorithm: 'ed25519',
      signing_input: Buffer.from(input).toString('utf8'),
      sign_request: { method: 'POST', url: 'https://kms.eu-west-1.amazonaws.com/', target: 'TrentService.Sign', body: { KeyId: '1234abcd-12ab-34cd-56ef-1234567890ab', Message: b64(input), MessageType: 'RAW', SigningAlgorithm: 'ED25519_SHA_512' } },
      sign_response: { Signature: b64(edSignature) },
      signature_hex: hex(edSignature),
    },
    {
      name: 'aws_p256',
      vault: 'aws-kms',
      algorithm: 'p256',
      signing_input: Buffer.from(ecInput).toString('utf8'),
      sign_request: { method: 'POST', url: 'https://kms.eu-west-1.amazonaws.com/', target: 'TrentService.Sign', body: { KeyId: '1234abcd-12ab-34cd-56ef-1234567890ab', Message: b64(digest), MessageType: 'DIGEST', SigningAlgorithm: 'ECDSA_SHA_256' } },
      sign_response: { Signature: b64(ecDer) },
      signature_hex: hex(ecLow),
    },
    {
      name: 'azure_p256',
      vault: 'azure-kv',
      algorithm: 'p256',
      signing_input: Buffer.from(ecInput).toString('utf8'),
      sign_request: { method: 'POST', url: 'https://payease.vault.azure.net/keys/clikgate-live/0123456789abcdef0123456789abcdef/sign?api-version=7.4', body: { alg: 'ES256', value: b64url(digest) } },
      sign_response: { value: b64url(ecRaw) },
      signature_hex: hex(ecLow),
    },
  ];
  return {
    description:
      'Key vaults (SPEC.md, "Key vaults"). references: reading a key vault reference; null when it is not one. sigv4: AWS Signature Version 4 on AWS\'s own published example. exchanges: for one signature of a signing input, what the adapter sends the vault (`sign_request`: Ed25519 gets the signing input itself, P-256 its SHA-256) and, for the vault\'s answer `sign_response`, the 64 signature bytes the adapter returns (`signature_hex`: ECDSA answers are taken out of DER where the vault uses it and written with the smaller S). The keys are the vector keys "ed25519 live key 1" and "p256 live key 1". An adapter checks every signature a vault returns with the key\'s public half before using it.',
    references,
    sigv4: {
      request: { method: 'GET', url: 'https://example.amazonaws.com/', region: 'us-east-1', service: 'service', access_key_id: 'AKIDEXAMPLE', secret_access_key_parts: ['wJalrXUtnFEMI', '/K7MDENG+bPxRfiCYEXAMPLEKEY'], time: '2015-08-30T12:36:00Z' },
      authorization: sigv4.authorization,
      x_amz_date: sigv4['x-amz-date'],
    },
    exchanges,
  };
}

export async function flows() {
  return {
    'requests.json': await requests(),
    ...(await verification()),
    'transport.json': await transport(),
    'vaults.json': await vaults(),
  };
}
