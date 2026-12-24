// Vectors for whole flows: signing requests through the signer, the signing route's own checks, what an app does
// with a manifest, revocation, the outgoing connection and the key vaults.
import { KEYS, core, expectEqual, hex, otherS, p256Sign, sha256hex, sign, utf8 } from './common.mjs';
import { EXAMPLE, message } from './formats.mjs';
import { SETTINGS } from './rules.mjs';
import { deliveryManifests, deliveryRequests } from './delivery.mjs';

const NOW = 1796083260;
const ORG = 'org_01JE0000000000000000000000';
const quiet = { warn() {}, error() {}, info() {} };
/** Text from code points: for characters that are invisible or look like another. */
const C = (...codePoints) => String.fromCodePoint(...codePoints);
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

/**
 * What the approval callback of a case answers. `approved` and `refused` are given for exactly the request's
 * documents, as an answer must be; the other words are the ways an answer can fail to count.
 */
const callback = (answer) => (view) => {
  if (answer === 'approved') return view.approve(view.documents_sha256, 'ngozi@payease.com');
  if (answer === 'refused') return view.refuse(view.documents_sha256, 'ngozi@payease.com');
  if (answer === 'approved_without_the_documents') return 'approved';
  if (answer === 'approved_for_other_documents') return { decision: 'approved', documents_sha256: '0'.repeat(64) };
  // The helper with the hash of what the tool approved earlier, which is not what is in front of the signer now
  if (answer === 'approved_earlier_for_other_documents') return view.approve('0'.repeat(64), 'ngozi@payease.com');
  if (answer === 'approved_with_no_hash') return view.approve(undefined, 'ngozi@payease.com');
  return answer;
};

async function signerFor(config) {
  const pick = (names) => (names ?? []).map((name) => KEYS[name].signingKey);
  let clock = config.now ?? NOW;
  const signer = await core.createSigner({
    key: pick(config.key),
    backupKey: pick(config.backup_key),
    testKey: pick(config.test_key),
    ...(config.settings === null || config.settings === undefined ? {} : { rules: core.parseRules(config.settings) }),
    // A case may give a second clock reading: what the clock says from the moment the approver is asked. A
    // signer reads its clock again when it signs
    ...(config.approve === undefined || config.approve === null
      ? {}
      : {
          approve: (view) => {
            if (config.now_at_signing !== undefined) clock = config.now_at_signing;
            return callback(config.approve)(view);
          },
        }),
    now: () => clock * 1000,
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
  const soon = NOW + 30 * 86400;
  const testDoc = core.canonicalize(message({ mode: 'test', not_after: soon }));
  const DEVICE = 'pvd_01JE0000000000000000000060';
  // A preview is asked for without an end: the signer writes it when it signs, half an hour from then
  const previewDoc = core.canonicalize(message({ mode: 'test', preview: { device: DEVICE }, version: 2 }));
  // In the store app a preview is signed with the live key, for one phone
  const livePreview = (messageChange = {}) => core.canonicalize(message({ preview: { device: DEVICE }, version: 2 }, messageChange));
  const previewDigest = core.documentsDigest([livePreview()]);
  const previewToken = (decidedAt) => core.decisionToken(liveKey, ID, 'live', previewDigest, 'approved', 'ngozi@payease.com', decidedAt);
  const check = (mode) => `{"mode":"${mode}","nonce":"0123456789abcdef0123456789abcdef","org":"${ORG}","type":"setup_check","v":1}`;
  const live = { key: ['ed25519 live key 1'] };
  const all = { key: ['ed25519 live key 1'], backup_key: ['ed25519 backup key 1'], test_key: ['ed25519 test key 1'] };
  const liveKey = KEYS['ed25519 live key 1'].signingKey;
  const approval = (extra = '') => `mode: approval\n${extra}`;
  const digest = core.documentsDigest([small]);
  const ID = 'sgr_01JE0000000000000000000030';
  const approvedToken = await core.decisionToken(liveKey, ID, 'live', digest, 'approved', 'ngozi@payease.com', NOW - 60);
  const otherToken = await core.decisionToken(liveKey, ID, 'live', core.documentsDigest([variantB]), 'approved', 'ngozi@payease.com', NOW - 60);
  const strangerToken = await core.decisionToken(KEYS['ed25519 live key 9'].signingKey, ID, 'live', digest, 'approved', 'mallory', NOW - 60);
  // The test key lives on developers' machines: a decision it signs never counts for a Live request
  const testKeyToken = await core.decisionToken(KEYS['ed25519 test key 1'].signingKey, ID, 'live', digest, 'approved', 'dev', NOW - 60);
  const otherModeToken = await core.decisionToken(liveKey, ID, 'test', digest, 'approved', 'ngozi@payease.com', NOW - 60);
  const otherRequestToken = await core.decisionToken(liveKey, 'sgr_01JE0000000000000000000099', 'live', digest, 'approved', 'ngozi@payease.com', NOW - 60);
  const state = (change = {}) => core.makeToken(liveKey, { v: 1, type: 'approval_state', request_id: ID, mode: 'live', documents_sha256: digest, held_since: NOW - 3600, notified: true, ...change });
  const oldState = await state({ held_since: NOW - 73 * 3600, notified: false });
  const lastSecondState = await state({ held_since: NOW - 72 * 3600 });
  const timedOutState = await state({ held_since: NOW - 72 * 3600 - 1 });
  const waitingState = await state();
  const futureState = await state({ held_since: NOW + 3600 });
  const otherRequestState = await state({ request_id: 'sgr_01JE0000000000000000000099' });
  const appLinkOnLinkDomain = core.canonicalize(message({ not_after: soon }, { content: { schema_version: 1, root: { id: 'root', type: 'container', children: [{ id: 'b', type: 'button', text: 'cta', action: { type: 'deep_link', path: 'https://go.payease.com/offers/black-friday' } }] } }, translations: { en: { cta: 'Open' } } }));
  const linkOnLinkDomain = core.canonicalize(message({ not_after: soon }, { content: { schema_version: 1, root: { id: 'root', type: 'container', children: [{ id: 'b', type: 'button', text: 'cta', action: { type: 'deep_link', path: 'https://go.payease.com/x9f' } }] } }, translations: { en: { cta: 'Open' } } }));

  // RENEWALS. What was signed, the same with a later end, and the signatures a renewal brings with it
  const DAY = 86400;
  const renewed = (change = {}, messageChange = {}) => core.canonicalize(message({ not_after: NOW + 10 * DAY, ...change }, messageChange));
  const before = renewed();
  const after = renewed({ not_after: NOW + 40 * DAY });
  const beforeB = renewed({ variant: 'b' });
  const afterB = renewed({ variant: 'b', not_after: NOW + 40 * DAY });
  const by = (key, text = before, purpose = 'inapp-message') => sign(key, purpose, text);
  const byLive = await by('ed25519 live key 1');
  const byBackup = await by('ed25519 backup key 1');
  const byStranger = await by('ed25519 live key 9');
  const renews = (documents, signatures, more = {}) => ({ renews: { documents, signatures, ...more } });
  const proof = renews([before], [[byLive]]);
  const forged = { kid: byLive.kid, sig: `${byLive.sig.startsWith('A') ? 'B' : 'A'}${byLive.sig.slice(1)}` };
  const asked = (answer = 'pending', extra = '') => ({ ...live, settings: approval(extra), approve: answer });
  const pin = { translations: { en: { body: 'Enter your PIN' } } };
  const testBefore = renewed({ mode: 'test' });
  const testAfter = renewed({ mode: 'test', not_after: NOW + 40 * DAY });
  const testWaits = { ...all, settings: approval('approval:\n  test_messages: true\n'), approve: 'pending' };
  const renewalCases = [
    // A renewal of what this signer signed, with nothing changed but its end, doesn't wait for a person
    ['renewal.unchanged_content_is_signed_without_waiting', asked(), request([after], proof), 'signed', []],
    ['renewal.nobody_is_asked', asked('refused'), request([after], proof), 'signed', []],
    ['renewal.two_variants', asked(), request([after, afterB], renews([before, beforeB], [[byLive], [await by('ed25519 live key 1', beforeB)]])), 'signed', []],
    ['renewal.signed_before_by_the_backup_key_alone', { ...all, settings: approval(), approve: 'pending' }, request([after], renews([before], [[byBackup]])), 'signed', []],
    ['renewal.one_signature_among_others_is_this_signers', asked(), request([after], renews([before], [[byStranger, forged, byLive]])), 'signed', []],
    ['renewal.eight_signatures', asked(), request([after], renews([before], [[...Array(7).fill(byStranger), byLive]])), 'signed', []],
    ['renewal.other_keys_of_renews_are_ignored', asked(), request([after], renews([before], [[{ ...byLive, alg: 'ed25519' }]], { note: 'kept for the record' })), 'signed', []],
    ['renewal.p256_keys', { key: ['p256 live key 1'], settings: approval(), approve: 'pending' }, request([after], renews([before], [[await by('p256 live key 1')]])), 'signed', []],
    ['renewal.in_the_last_second_of_the_earlier_signature', asked(), request([after], renews([renewed({ not_after: NOW + 1 })], [[await by('ed25519 live key 1', renewed({ not_after: NOW + 1 }))]])), 'signed', []],
    ['renewal.after_a_revocation_the_backup_keys_signature_counts', { ...all, settings: approval(), approve: 'pending', revoked: ['ed25519 live key 1'] }, request([after], renews([before], [[byLive, byBackup]])), 'signed', []],
    ['renewal.test_message_where_test_messages_wait', testWaits, request([testAfter], { mode: 'test', ...renews([testBefore], [[await by('ed25519 test key 1', testBefore)]]) }), 'signed', []],
    // The switch
    ['renewal.switched_off_waits', asked('pending', 'approval:\n  renew_unchanged: false\n'), request([after], proof), 'held', []],
    ['renewal.switched_on_by_name', asked('pending', 'approval:\n  renew_unchanged: true\n'), request([after], proof), 'signed', []],
    // Anything changed but the end waits for a person
    ['renewal.changed_text_waits', asked(), request([renewed({ not_after: NOW + 40 * DAY }, { translations: { en: { body: 'Hello' } } })], proof), 'held', []],
    ['renewal.changed_version_waits', asked(), request([renewed({ not_after: NOW + 40 * DAY, version: 2 })], proof), 'held', []],
    ['renewal.changed_start_waits', asked(), request([renewed({ not_after: NOW + 40 * DAY, not_before: NOW - DAY })], proof), 'held', []],
    ['renewal.changed_apps_waits', asked(), request([renewed({ not_after: NOW + 40 * DAY, apps: [{ id: 'app_1', platform: 'ios', identifier: 'com.payease.app' }] })], proof), 'held', []],
    ['renewal.changed_message_id_waits', asked(), request([renewed({ not_after: NOW + 40 * DAY, message_id: 'iam_01JE0000000000000000000011' })], proof), 'held', []],
    ['renewal.one_variant_changed_waits', asked(), request([after, renewed({ variant: 'b', not_after: NOW + 40 * DAY }, { translations: { en: { body: 'Hello' } } })], renews([before, beforeB], [[byLive], [await by('ed25519 live key 1', beforeB)]])), 'held', []],
    ['renewal.variants_in_another_order_wait', asked(), request([after, afterB], renews([beforeB, before], [[await by('ed25519 live key 1', beforeB)], [byLive]])), 'held', []],
    // The end: later than the earlier one, which hasn't passed
    ['renewal.earlier_signature_has_run_out_waits', asked(), request([after], renews([renewed({ not_after: NOW })], [[await by('ed25519 live key 1', renewed({ not_after: NOW }))]])), 'held', []],
    ['renewal.earlier_signature_ran_out_long_ago_waits', asked(), request([after], renews([renewed({ not_after: NOW - 200 * DAY })], [[await by('ed25519 live key 1', renewed({ not_after: NOW - 200 * DAY }))]])), 'held', []],
    ['renewal.the_same_end_waits', asked(), request([before], proof), 'held', []],
    ['renewal.an_earlier_end_waits', asked(), request([renewed({ not_after: NOW + 5 * DAY })], proof), 'held', []],
    ['renewal.of_a_message_signed_without_an_end_waits', asked(), request([after], renews([renewed({ not_after: null })], [[await by('ed25519 live key 1', renewed({ not_after: null }))]])), 'held', []],
    // The signature: of exactly that document, for a message, by a key this request would be signed with
    ['renewal.signed_by_a_stranger_waits', asked(), request([after], renews([before], [[byStranger]])), 'held', []],
    ['renewal.forged_signature_waits', asked(), request([after], renews([before], [[forged]])), 'held', []],
    ['renewal.signature_of_another_document_waits', asked(), request([after], renews([before], [[await by('ed25519 live key 1', small)]])), 'held', []],
    ['renewal.signature_for_another_purpose_waits', asked(), request([after], renews([before], [[await by('ed25519 live key 1', before, 'inapp-settings')]])), 'held', []],
    ['renewal.signature_made_for_an_approval_token_waits', asked(), request([after], renews([before], [[await by('ed25519 live key 1', before, 'approval')]])), 'held', []],
    ['renewal.signed_by_the_test_key_waits', { ...all, settings: approval(), approve: 'pending' }, request([after], renews([before], [[await by('ed25519 test key 1')]])), 'held', []],
    ['renewal.signed_by_a_revoked_key_alone_waits', { ...all, settings: approval(), approve: 'pending', revoked: ['ed25519 live key 1'] }, request([after], renews([before], [[byLive]])), 'held', []],
    ['renewal.signed_by_a_key_this_signer_no_longer_holds_waits', { key: ['ed25519 live key 2'], settings: approval(), approve: 'pending' }, request([after], proof), 'held', []],
    ['renewal.test_message_signed_by_the_live_key_waits', testWaits, request([testAfter], { mode: 'test', ...renews([testBefore], [[await by('ed25519 live key 1', testBefore)]]) }), 'held', []],
    // What a renewal brings is never a reason to refuse it: one that doesn't read is an ordinary request
    ['renewal.without_renews_waits', asked(), request([after]), 'held', []],
    ['renewal.renews_null_waits', asked(), request([after], { renews: null }), 'held', []],
    ['renewal.renews_that_is_a_text_waits', asked(), request([after], { renews: 'yes' }), 'held', []],
    ['renewal.renews_that_is_a_list_waits', asked(), request([after], { renews: [before] }), 'held', []],
    ['renewal.no_signatures_waits', asked(), request([after], renews([before], [[]])), 'held', []],
    ['renewal.signatures_missing_waits', asked(), request([after], { renews: { documents: [before] } }), 'held', []],
    ['renewal.nine_signatures_wait', asked(), request([after], renews([before], [[...Array(8).fill(byStranger), byLive]])), 'held', []],
    ['renewal.a_signature_that_is_a_text_waits', asked(), request([after], renews([before], [[byLive, 'signature']])), 'held', []],
    ['renewal.a_signature_without_a_key_id_waits', asked(), request([after], renews([before], [[{ sig: byLive.sig }]])), 'held', []],
    ['renewal.fewer_documents_than_the_request_waits', asked(), request([after, afterB], proof), 'held', []],
    ['renewal.more_documents_than_the_request_waits', asked(), request([after], renews([before, beforeB], [[byLive], [byLive]])), 'held', []],
    ['renewal.earlier_document_not_canonical_waits', asked(), request([after], renews([`${before} `], [[await by('ed25519 live key 1', `${before} `)]])), 'held', []],
    ['renewal.earlier_document_that_is_no_document_waits', asked(), request([after], renews(['{}'], [[await by('ed25519 live key 1', '{}')]])), 'held', []],
    ['renewal.earlier_document_that_is_a_number_waits', asked(), request([after], { renews: { documents: [7], signatures: [[byLive]] } }), 'held', []],
    // A preview has no end to renew
    ['renewal.a_preview_waits', { ...all, settings: approval(), approve: 'pending' }, request([livePreview()], { purpose: 'preview', ...renews([livePreview()], [[await by('ed25519 live key 1', livePreview())]]) }), 'held', []],
    // Everything else is checked first, as for any request
    ['renewal.too_long_a_window_is_refused_as_always', asked(), request([renewed({ not_after: NOW + 90 * DAY + 301 })], proof), 'refused', ['window_too_long']],
    ['renewal.content_the_rules_now_refuse_is_refused', asked(), request([renewed({ not_after: NOW + 40 * DAY }, pin)], renews([renewed({}, pin)], [[await by('ed25519 live key 1', renewed({}, pin))]])), 'refused', ['secret_request']],
    ['renewal.publisher_no_longer_allowed_is_refused', asked('pending', 'publishers:\n  roles: [admin]\n'), request([after], { publisher: { ...PUBLISHER, role: 'viewer' }, ...proof }), 'refused', ['publisher_not_allowed']],
    // The other modes never looked at it
    ['renewal.rules_mode_signs_as_always', live, request([after], { renews: 'yes' }), 'signed', []],
    ['renewal.automatic_mode_signs_as_always', { ...live, settings: 'mode: automatic\n' }, request([after], renews([before], [[forged]])), 'signed', []],
  ];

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
    ['refused.too_many_requests', { ...live, settings: 'limits:\n  requests_per_hour: 1\n', earlier: ['sgr_01JE0000000000000000000031'] }, request([small]), 'refused', ['rate_limited']],
    // A request is its ID together with its documents: whoever sends the requests chooses the ID, so the same
    // ID with other documents is another request, and is counted
    ['refused.the_same_id_with_other_documents_is_another_request', { ...live, settings: 'limits:\n  requests_per_hour: 1\n', earlier_documents: [[variantB]] }, request([small]), 'refused', ['rate_limited']],
    ['signed.two_requests_within_a_limit_of_two', { ...live, settings: 'limits:\n  requests_per_hour: 2\n', earlier_documents: [[variantB]] }, request([small]), 'signed', []],
    // The limit counts requests, not offers: the same request offered again, or back from waiting, is not counted twice
    ['signed.the_same_request_offered_again_counts_once', { ...live, settings: 'limits:\n  requests_per_hour: 1\n', earlier: [ID, ID] }, request([small]), 'signed', []],
    ['approval.a_waiting_request_is_not_counted_again', { ...live, settings: approval('limits:\n  requests_per_hour: 1\n'), approve: 'pending', earlier: ['sgr_01JE0000000000000000000031'] }, request([small], { signer_state: waitingState }), 'held', []],
    ['refused.api_key_when_only_email_domains_are_listed', { ...live, settings: 'publishers:\n  email_domains: [payease.com]\n' }, request([small], { publisher: { type: 'api_key', api_key_prefix: 'cg_live_ab12' }, approver: null }), 'refused', ['publisher_not_allowed']],
    ['signed.api_key_listed_among_the_roles', { ...live, settings: 'publishers:\n  email_domains: [payease.com]\n  roles: [api_key, marketing]\n' }, request([small], { publisher: { type: 'api_key', api_key_prefix: 'cg_live_ab12' }, approver: null }), 'signed', []],
    // The word api_key in the list stands for API keys: a user whose role has that name is not let in by it
    ['refused.a_user_whose_role_is_named_api_key', { ...live, settings: 'publishers:\n  roles: [api_key]\n' }, request([small], { publisher: { ...PUBLISHER, role: 'api_key' } }), 'refused', ['publisher_not_allowed']],
    // How long a signature is good for
    ['refused.no_end_date', live, request([core.canonicalize(message())]), 'refused', ['window_too_long']],
    // 300 seconds are allowed for clocks that differ: a message built for exactly ninety days is not refused
    // because this server's clock is a little behind
    ['signed.window_of_ninety_days', live, request([core.canonicalize(message({ not_after: NOW + 90 * 86400 }))]), 'signed', []],
    ['signed.window_of_ninety_days_and_five_minutes', live, request([core.canonicalize(message({ not_after: NOW + 90 * 86400 + 300 }))]), 'signed', []],
    ['refused.window_longer_than_ninety_days', live, request([core.canonicalize(message({ not_after: NOW + 90 * 86400 + 301 }))]), 'refused', ['window_too_long']],
    ['refused.window_longer_than_the_settings_allow', { ...live, settings: 'limits:\n  max_days: 7\n' }, request([small]), 'refused', ['window_too_long']],
    // A message is not signed long before it starts: 30 days unless the settings say otherwise
    ['signed.starts_in_thirty_days_and_runs_ninety', live, request([core.canonicalize(message({ not_before: NOW + 30 * 86400 + 300, not_after: NOW + 120 * 86400 + 600 }))]), 'signed', []],
    ['refused.starts_in_more_than_thirty_days', live, request([core.canonicalize(message({ not_before: NOW + 30 * 86400 + 301, not_after: NOW + 60 * 86400 }))]), 'refused', ['start_too_far']],
    ['refused.starts_in_ten_years', live, request([core.canonicalize(message({ not_before: NOW + 3650 * 86400, not_after: NOW + 3740 * 86400 }))]), 'refused', ['start_too_far']],
    ['refused.starts_later_and_runs_longer', live, request([core.canonicalize(message({ not_before: NOW + 20 * 86400, not_after: NOW + 111 * 86400 }))]), 'refused', ['window_too_long']],
    ['signed.starts_later_when_the_settings_allow_it', { ...live, settings: 'limits:\n  max_start_days: 365\n' }, request([core.canonicalize(message({ not_before: NOW + 200 * 86400, not_after: NOW + 290 * 86400 }))]), 'signed', []],
    ['refused.a_later_start_when_the_settings_allow_none', { ...live, settings: 'limits:\n  max_start_days: 0\n' }, request([core.canonicalize(message({ not_before: NOW + 301, not_after: NOW + 86400 }))]), 'refused', ['start_too_far']],
    ['signed.a_start_within_the_clocks_when_the_settings_allow_none', { ...live, settings: 'limits:\n  max_start_days: 0\n' }, request([core.canonicalize(message({ not_before: NOW + 300, not_after: NOW + 86400 }))]), 'signed', []],
    ['signed.automatic_mode_holds_no_window_to_a_limit', { ...live, settings: 'mode: automatic\n' }, request([core.canonicalize(message({ not_before: NOW + 3650 * 86400 }))]), 'signed', []],
    // A preview: the signer writes its end when it signs, half an hour from then, and the answer carries the
    // text that was signed. In the store app it is signed with the live key, under the rules of any Live message
    ['signed.live_preview', all, request([livePreview()], { purpose: 'preview' }), 'signed', []],
    ['signed.live_preview_in_automatic_mode', { ...all, settings: 'mode: automatic\n' }, request([livePreview()], { purpose: 'preview' }), 'signed', []],
    ['refused.preview_that_names_its_own_end', all, request([core.canonicalize(message({ preview: { device: DEVICE }, version: 2, not_after: NOW + 1800 }))], { purpose: 'preview' }), 'refused', ['invalid_document']],
    ['refused.preview_that_names_its_own_end_in_automatic_mode', { ...all, settings: 'mode: automatic\n' }, request([core.canonicalize(message({ preview: { device: DEVICE }, version: 2, not_after: NOW + 86400 }))], { purpose: 'preview' }), 'refused', ['invalid_document']],
    ['refused.live_preview_that_breaks_a_rule', all, request([livePreview({ translations: { en: { body: 'Enter your PIN to continue' } } })], { purpose: 'preview' }), 'refused', ['secret_request']],
    ['refused.live_preview_in_a_publish_request', all, request([livePreview()]), 'refused', ['invalid_document']],
    ['refused.published_message_in_a_preview_request', all, request([small], { purpose: 'preview' }), 'refused', ['invalid_document']],
    ['approval.live_preview_waits_like_a_live_message', { ...all, settings: approval(), approve: 'pending' }, request([livePreview()], { purpose: 'preview' }), 'held', []],
    // The wait doesn't use a preview up: approved an hour after it was asked for, it is signed for half an hour from then
    ['approval.live_preview_approved_an_hour_later', { ...all, settings: approval(), approve: 'approved', now: NOW + 3600 }, request([livePreview()], { purpose: 'preview', expires_at: NOW + 7200 }), 'signed', []],
    // The half hour starts when the preview is signed, not when the request came in: here the approver's answer
    // comes an hour after the request, and the clock is read again
    ['approval.live_preview_that_waited_for_its_answer', { ...all, settings: approval(), approve: 'approved', now_at_signing: NOW + 3600 }, request([livePreview()], { purpose: 'preview', expires_at: NOW + 7200 }), 'signed', []],
    ['approval.live_preview_with_a_decision_from_the_review_page', { ...all, settings: approval(), approve: 'pending', now: NOW + 3600 }, request([livePreview()], { purpose: 'preview', expires_at: NOW + 7200, approvals: [await previewToken(NOW + 1800)] }), 'signed', []],
    ['approval.live_preview_with_a_decision_older_than_a_day', { ...all, settings: approval(), approve: 'pending', now: NOW + 25 * 3600 }, request([livePreview()], { purpose: 'preview', expires_at: NOW + 26 * 3600, approvals: [await previewToken(NOW)] }), 'held', []],
    ['approval.live_preview_when_the_settings_let_previews_through', { ...all, settings: approval('approval:\n  live_previews: false\n'), approve: 'pending' }, request([livePreview()], { purpose: 'preview' }), 'signed', []],
    ['approval.live_message_still_waits_then', { ...all, settings: approval('approval:\n  live_previews: false\n'), approve: 'pending' }, request([small]), 'held', []],
    ['signed.automatic_mode_does_not_look_at_the_window', { ...live, settings: 'mode: automatic\n' }, request([core.canonicalize(message())]), 'signed', []],
    // A link on a domain that Clikgate serves is signed only as a Clikgate link, with its destination
    ['refused.link_domain_named_by_the_request', { ...live, settings: 'web:\n  domains: [go.payease.com]\n' }, request([linkOnLinkDomain], { info: { message_name: 'Fund your wallet', link_domains: ['go.payease.com'] } }), 'refused', ['clikgate_link_required']],
    // An app link in its web form on the organisation's own link domain, to a page it listed: what Clikgate says
    // about link domains doesn't refuse it
    ['signed.app_link_to_a_listed_page_on_the_organisations_link_domain', { ...live, settings: 'web:\n  link_domains: [go.payease.com]\napp:\n  paths: ["/offers/*"]\n' }, request([appLinkOnLinkDomain], { info: { message_name: 'Black Friday', link_domains: ['go.payease.com'] } }), 'signed', []],
    ['refused.the_same_app_link_under_the_built_in_rules', live, request([appLinkOnLinkDomain], { info: { message_name: 'Black Friday', link_domains: ['go.payease.com'] } }), 'refused', ['clikgate_link_required']],
    ['signed.the_same_link_when_nobody_says_it_is_a_link_domain', { ...live, settings: 'web:\n  domains: [go.payease.com]\n' }, request([linkOnLinkDomain]), 'signed', []],
    // A server takes only the modes its connection covers
    ['refused.live_request_on_a_server_connected_with_a_test_api_key', { ...all, modes: ['test'] }, request([small]), 'refused', ['mode_not_served']],
    ['signed.test_request_on_a_server_connected_with_a_test_api_key', { ...all, modes: ['test'] }, request([testDoc], { mode: 'test' }), 'signed', []],
    // Only a main key can be switched off by Clikgate's word: a backup key is not
    ['signed.told_that_the_backup_key_is_revoked', { ...all, revoked: ['ed25519 backup key 1'] }, request([small]), 'signed', []],
    // Refused: the request and the documents
    ['refused.document_not_canonical', live, request([JSON.stringify(message())]), 'refused', ['not_canonical']],
    ['refused.document_of_a_later_version', live, request([core.canonicalize(message({ v: 2 }))]), 'refused', ['unsupported_document']],
    ['refused.document_for_another_organisation', live, request([core.canonicalize(message({ org: 'org_other' }))]), 'refused', ['organization_mismatch']],
    ['refused.test_document_in_a_live_request', all, request([testDoc]), 'refused', ['mode_mismatch']],
    ['refused.preview_document_in_a_publish_request', all, request([previewDoc], { mode: 'test' }), 'refused', ['invalid_document']],
    ['refused.message_already_ended', live, request([core.canonicalize(message({ not_after: NOW - 1 }))]), 'refused', ['already_ended']],
    // The end is the first second a message is no longer shown: one that ends this second has ended
    ['refused.message_that_ends_this_second', live, request([core.canonicalize(message({ not_after: NOW }))]), 'refused', ['already_ended']],
    ['signed.message_that_ends_in_a_second', live, request([core.canonicalize(message({ not_after: NOW + 1 }))]), 'signed', []],
    // A request is good up to and in the second it expires
    ['signed.request_that_expires_this_second', live, request([small], { created_at: NOW - 900, expires_at: NOW }), 'signed', []],
    // What Clikgate reports about the organisation's link domains: a list of at most 50
    ['signed.fifty_link_domains', live, request([small], { info: { link_domains: Array.from({ length: 50 }, (_, index) => `go${index}.payease.com`) } }), 'signed', []],
    ['refused.fifty_one_link_domains', live, request([small], { info: { link_domains: Array.from({ length: 51 }, (_, index) => `go${index}.payease.com`) } }), 'refused', ['invalid_request']],
    ['refused.link_domains_that_are_no_list', live, request([small], { info: { link_domains: 'go.payease.com' } }), 'refused', ['invalid_request']],
    ['signed.link_domains_given_as_null', live, request([small], { info: { link_domains: null } }), 'signed', []],
    ['refused.setup_check_among_messages', live, request([small, check('live')]), 'refused', ['invalid_document']],
    // A setup check is a request like any other: it carries a publisher, which is read and then not looked at
    ['refused.setup_check_without_a_publisher', all, request([check('live')], { purpose: 'setup_check', publisher: undefined }), 'refused', ['invalid_request']],
    ['refused.two_setup_checks_in_one_request', all, request([check('live'), check('live')], { purpose: 'setup_check' }), 'refused', ['invalid_request']],
    // The steps keep their order: a request that has expired is refused for that, whatever else is wrong with it
    ['refused.two_setup_checks_in_a_request_that_has_expired', all, request([check('live'), check('live')], { purpose: 'setup_check', created_at: NOW - 2000, expires_at: NOW - 1 }), 'refused', ['request_expired']],
    ['refused.message_in_a_setup_check', live, request([small], { purpose: 'setup_check' }), 'refused', ['unsupported_document']],
    ['refused.request_expired', live, request([small], { created_at: NOW - 2000, expires_at: NOW - 1 }), 'refused', ['request_expired']],
    ['refused.no_test_key', live, request([testDoc], { mode: 'test' }), 'refused', ['no_key_for_mode']],
    ['refused.no_live_key', { test_key: ['ed25519 test key 1'] }, request([small]), 'refused', ['no_key_for_mode']],
    ['refused.main_key_revoked_and_no_backup', { ...live, revoked: ['ed25519 live key 1'] }, request([small]), 'refused', ['signing_key_revoked']],
    ['refused.later_protocol', live, request([small], { protocol: 2 }), 'refused', ['unsupported_protocol']],
    ['refused.no_publisher', live, { ...request([small]), publisher: undefined }, 'refused', ['invalid_request']],
    ['refused.eleven_documents', live, request(Array.from({ length: 11 }, () => small)), 'refused', ['invalid_request']],
    ['refused.six_approvals', live, request([small], { approvals: Array.from({ length: 6 }, () => approvedToken) }), 'refused', ['invalid_request']],
    ['refused.role_not_a_role_name', live, request([small], { publisher: { ...PUBLISHER, role: 'Head of Marketing' } }), 'refused', ['invalid_request']],
    ['refused.info_not_an_object', live, request([small], { info: 'Fund your wallet' }), 'refused', ['invalid_request']],
    ['signed.keys_the_signer_does_not_know_are_ignored', live, request([small], { priority: 3, tenant: { plan: 'pro' } }), 'signed', []],
    // An email address: printable, with no kind of space and no invisible character, by the tables
    ['signed.publisher_email_in_other_letters', live, request([small], { publisher: { ...PUBLISHER, email: `jos${C(0xe9)}@ex${C(0xe4)}mple.com` } }), 'signed', []],
    ['refused.publisher_email_with_a_no_break_space', live, request([small], { publisher: { ...PUBLISHER, email: `ada${C(0xa0)}@payease.com` } }), 'refused', ['invalid_request']],
    ['refused.publisher_email_with_a_hidden_direction_mark', live, request([small], { publisher: { ...PUBLISHER, email: `ada@payease.com${C(0x202e)}` } }), 'refused', ['invalid_request']],
    ['refused.publisher_email_with_two_at_signs', live, request([small], { publisher: { ...PUBLISHER, email: 'ada@evil.example@payease.com' } }), 'refused', ['invalid_request']],
    // The email's domain is compared with A to Z read as a to z, and nothing else: a Kelvin sign is not a "k"
    ['signed.publisher_email_domain_in_capitals', { ...live, settings: 'publishers:\n  email_domains: [payease.com]\n' }, request([small], { publisher: { ...PUBLISHER, email: 'Ada@PayEase.COM' } }), 'signed', []],
    ['refused.publisher_email_domain_with_a_kelvin_sign', { ...live, settings: 'publishers:\n  email_domains: [kpay.com]\n' }, request([small], { publisher: { ...PUBLISHER, email: `ada@${C(0x212a)}pay.com` } }), 'refused', ['publisher_not_allowed']],
    // A token is at most 4,096 characters, counted in code points. One that can't be read is passed over
    ['signed.a_token_of_4096_code_points_that_is_not_a_token', live, request([small], { approvals: [C(0x1f600).repeat(4096)], signer_state: C(0x1f600).repeat(4096) }), 'signed', []],
    ['refused.a_token_of_4097_code_points', live, request([small], { approvals: [C(0x1f600).repeat(4097)] }), 'refused', ['invalid_request']],
    ['refused.a_state_of_4097_characters', live, request([small], { signer_state: 'a'.repeat(4097) }), 'refused', ['invalid_request']],
    ['refused.document_not_text', live, request([message()]), 'refused', ['invalid_request']],
    ['refused.not_an_object', live, 'sign this', 'refused', ['invalid_request']],
    // Approval
    ['approval.approved_by_the_callback', { ...live, settings: approval(), approve: 'approved' }, request([small]), 'signed', []],
    // An answer counts only when it names the documents it is for
    ['approval.approved_without_naming_the_documents', { ...live, settings: approval(), approve: 'approved_without_the_documents' }, request([small]), 'held', []],
    ['approval.approved_for_other_documents', { ...live, settings: approval(), approve: 'approved_for_other_documents' }, request([small]), 'held', []],
    // The helper answers for the documents the caller's tool decided about, by the hash it kept
    ['approval.approved_earlier_for_other_documents', { ...live, settings: approval(), approve: 'approved_earlier_for_other_documents' }, request([small]), 'held', []],
    ['approval.approved_with_no_hash', { ...live, settings: approval(), approve: 'approved_with_no_hash' }, request([small]), 'held', []],
    ['approval.refused_by_the_callback', { ...live, settings: approval(), approve: 'refused' }, request([small]), 'refused', ['refused_by_approver']],
    ['approval.pending', { ...live, settings: approval(), approve: 'pending' }, request([small]), 'held', []],
    ['approval.rules_come_first', { ...live, settings: approval(), approve: 'approved' }, request([example]), 'refused', ['domain_not_allowed', 'parameter_not_allowed']],
    ['approval.test_messages_are_not_held', { ...all, settings: approval(), approve: 'pending' }, request([testDoc], { mode: 'test' }), 'signed', []],
    ['approval.test_messages_held_when_asked', { ...all, settings: approval('approval:\n  test_messages: true\n'), approve: 'pending' }, request([testDoc], { mode: 'test' }), 'held', []],
    ['approval.setup_check_is_never_held', { ...all, settings: approval(), approve: 'pending' }, request([check('live')], { purpose: 'setup_check' }), 'signed', []],
    // A preview in a test build is a Test request: it waits only when Test messages do
    ['approval.test_preview_is_not_held', { ...all, settings: approval(), approve: 'pending' }, request([previewDoc], { mode: 'test', purpose: 'preview' }), 'signed', []],
    ['approval.test_preview_held_when_test_messages_are', { ...all, settings: approval('approval:\n  test_messages: true\n'), approve: 'pending' }, request([previewDoc], { mode: 'test', purpose: 'preview' }), 'held', []],
    ['approval.decision_token_handed_in', { ...live, settings: approval(), approve: 'pending' }, request([small], { approvals: [approvedToken] }), 'signed', []],
    ['approval.decision_token_for_other_documents', { ...live, settings: approval(), approve: 'pending' }, request([small], { approvals: [otherToken] }), 'held', []],
    ['approval.decision_token_signed_by_a_stranger', { ...live, settings: approval(), approve: 'pending' }, request([small], { approvals: [strangerToken] }), 'held', []],
    ['approval.decision_token_signed_by_the_test_key', { ...all, settings: approval(), approve: 'pending' }, request([small], { approvals: [testKeyToken] }), 'held', []],
    ['approval.decision_token_for_the_other_mode', { ...live, settings: approval(), approve: 'pending' }, request([small], { approvals: [otherModeToken] }), 'held', []],
    ['approval.decision_token_for_another_request', { ...live, settings: approval(), approve: 'pending' }, request([small], { approvals: [otherRequestToken] }), 'held', []],
    ['approval.state_of_another_request_starts_the_wait_again', { ...live, settings: approval(), approve: 'pending' }, request([small], { signer_state: otherRequestState }), 'held', []],
    ['approval.state_from_the_future_starts_the_wait_again', { ...live, settings: approval(), approve: 'pending' }, request([small], { signer_state: futureState }), 'held', []],
    ['approval.decision_token_expired', { ...live, settings: approval(), approve: 'pending', now: NOW + 25 * 3600 }, request([small], { approvals: [approvedToken], expires_at: NOW + 30 * 3600 }), 'held', []],
    // A decision counts up to and in the second it expires in: 86,400 seconds after it was made
    ['approval.decision_token_in_its_last_second', { ...live, settings: approval(), approve: 'pending', now: NOW - 60 + 86400 }, request([small], { approvals: [approvedToken], expires_at: NOW + 30 * 3600 }), 'signed', []],
    ['approval.decision_token_a_second_after_its_last', { ...live, settings: approval(), approve: 'pending', now: NOW - 60 + 86401 }, request([small], { approvals: [approvedToken], expires_at: NOW + 30 * 3600 }), 'held', []],
    ['approval.held_too_long', { ...live, settings: approval(), approve: 'pending' }, request([small], { signer_state: oldState }), 'refused', ['approval_timed_out']],
    // A request waits for as long as approval.timeout_hours says, to the second
    ['approval.held_for_exactly_the_timeout', { ...live, settings: approval(), approve: 'pending' }, request([small], { signer_state: lastSecondState }), 'held', []],
    ['approval.held_a_second_longer_than_the_timeout', { ...live, settings: approval(), approve: 'pending' }, request([small], { signer_state: timedOutState }), 'refused', ['approval_timed_out']],
    ['approval.callback_answers_nonsense', { ...live, settings: approval(), approve: 'maybe' }, request([small]), 'held', []],
    ...renewalCases,
    // The delivery settings and withdrawals: one document each, signed for purposes of their own
    ...(await deliveryRequests({ request, publisherRules: SETTINGS })),
  ];
  const out = [];
  for (const [name, config, body, status, codes] of cases) {
    const signer = await signerFor(config);
    const options = config.modes === undefined ? {} : { modes: config.modes };
    // Earlier requests: copies of this one under the IDs listed, and then under its own ID with other documents
    for (const id of config.earlier ?? []) await signer.handle({ ...body, id }, options);
    for (const documents of config.earlier_documents ?? []) await signer.handle({ ...body, documents }, options);
    const response = await signer.handle(body, options);
    expectEqual(response.status, status, `request ${name}: status`);
    expectEqual(response.status === 'refused' ? response.reasons.map((reason) => reason.code) : [], codes, `request ${name}: reasons`);
    if (response.status === 'signed') {
      const keys = signer.publicKeys();
      const purpose = { setup_check: 'setup-check', settings: 'inapp-settings', withdraw: 'withdrawal' }[body.purpose] ?? 'inapp-message';
      // What was signed: the documents as they were sent, or, for a preview, each with its end written in
      expectEqual(response.signed_documents !== undefined, body.purpose === 'preview', `request ${name}: signed_documents`);
      const signedTexts = response.signed_documents ?? body.documents;
      response.signatures.forEach((list, index) => {
        for (const signature of list) {
          const key = keys.find((item) => item.keyId === signature.kid);
          expectEqual(core.verifyDocument(key, purpose, utf8(signedTexts[index]), signature), true, `request ${name}: signature`);
        }
      });
      if (body.purpose === 'preview') {
        signedTexts.forEach((text, index) => {
          const read = core.readMessageDocument(text);
          const signedAt = config.now_at_signing ?? config.now ?? NOW;
          expectEqual(read.ok && read.document.not_after, signedAt + 1800, `request ${name}: a preview ends half an hour after it is signed`);
          expectEqual(text, core.previewWithEnd(body.documents[index], signedAt + 1800), `request ${name}: the signed preview is the document sent, with its end`);
        });
      }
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
        earlier_request_ids: config.earlier ?? [],
        earlier_documents: config.earlier_documents ?? [],
        modes: config.modes ?? null,
        now: config.now ?? NOW,
        ...(config.now_at_signing === undefined ? {} : { now_at_signing: config.now_at_signing }),
      },
      request: body,
      response,
      deterministic,
    });
  }
  expectEqual(out[0].response.signatures[0][0].sig, 'LciuR379noJ6x_9Z47T2cbvgcBBm0WhFSdhvCDbCKQd6E3LW6vjLMRpq3crj3aK7Jg3UeB2dbhqWtDHUwCc_AQ', 'the worked example through the signer');
  expectEqual(out[1].response.signatures[0].map((item) => item.kid), [KEYS['ed25519 live key 1'].publicKey.keyId, KEYS['ed25519 backup key 1'].publicKey.keyId], 'main key first, then the backup key');
  expectEqual(out[11].response.signatures[0].map((item) => item.kid), [KEYS['ed25519 backup key 1'].publicKey.keyId], 'a revoked main key is not used');
  expectEqual(out.find((item) => item.name === 'signed.told_that_the_backup_key_is_revoked').response.signatures[0].map((item) => item.kid), [KEYS['ed25519 live key 1'].publicKey.keyId, KEYS['ed25519 backup key 1'].publicKey.keyId], 'a backup key is never switched off');
  // The state a hold hands back names the request, the mode and the documents
  const heldState = core.readToken(out.find((item) => item.name === 'approval.pending').response.signer_state, [KEYS['ed25519 live key 1'].publicKey]);
  expectEqual([heldState.type, heldState.request_id, heldState.mode, heldState.documents_sha256, heldState.held_since], ['approval_state', ID, 'live', digest, NOW], 'the state of a hold');
  for (const name of ['approval.state_of_another_request_starts_the_wait_again', 'approval.state_from_the_future_starts_the_wait_again']) {
    const fresh = core.readToken(out.find((item) => item.name === name).response.signer_state, [KEYS['ed25519 live key 1'].publicKey]);
    expectEqual(fresh.held_since, NOW, `${name}: the wait starts now`);
  }

  const lines = [];
  for (const [config, transport] of [
    [all, 'outgoing connection'],
    [all, 'outgoing connection and signing route'],
    [{ key: ['ed25519 live key 2', 'ed25519 live key 1'], settings: 'mode: automatic\n' }, 'signing route'],
    [{ test_key: ['p256 test key 1'] }, undefined],
  ]) {
    const signer = await signerFor(config);
    lines.push({ signer: { key: config.key ?? [], backup_key: config.backup_key ?? [], test_key: config.test_key ?? [], settings: config.settings ?? null }, transport: transport ?? null, line: signer.startupLine(transport) });
  }
  // Settings read from a file: the line names the file by its path, whole, however long it is. A path is not a secret
  {
    const settingsPath = '/var/folders/zz/0123456789abcdefghijklmnopqrstuvwxyz/T/payease-production/config/clikgate-signing.yaml';
    const settings = 'mode: rules\n';
    const signer = await core.createSigner({ key: [KEYS['ed25519 live key 1'].signingKey], rules: settingsPath, readFile: () => settings, now: () => NOW * 1000, env: {}, logger: quiet, sdk: 'vectors' });
    const line = signer.startupLine('outgoing connection');
    expectEqual(line.includes(`; rules ${settingsPath}; mode rules; outgoing connection`), true, 'the start-up line names the settings file by its whole path');
    expectEqual(signer.status().rules, settingsPath, 'the status names the settings file by its whole path');
    lines.push({ signer: { key: ['ed25519 live key 1'], backup_key: [], test_key: [], settings, settings_path: settingsPath }, transport: 'outgoing connection', line });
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
    // When t is given twice, the last one counts
    ['two_timestamps_good_one_last', body, `t=1,t=${NOW},v1=${mac}`, NOW, null],
    ['two_timestamps_good_one_first', body, `t=${NOW},t=1,v1=${mac}`, NOW, 'timestamp_outside_tolerance'],
    ['timestamp_of_thirteen_digits', body, `t=1796083260000,v1=${mac}`, NOW, 'malformed_signature'],
    ['a_part_without_an_equals_sign', body, `t=${NOW},v1=${mac},extra`, NOW, null],
    // Around a part only spaces and tabs are passed over: what a space is never depends on the runtime
    ['tabs_around_the_parts', body, `\tt=${NOW}\t,\t v1=${mac} \t`, NOW, null],
    ['a_no_break_space_before_a_part', body, `t=${NOW},${C(0xa0)}v1=${mac}`, NOW, 'malformed_signature'],
    ['only_a_no_break_space', body, C(0xa0), NOW, 'malformed_signature'],
    ['digits_of_another_script_in_the_timestamp', body, `t=${String(NOW).replace(/[0-9]/g, (digit) => C(0x660 + Number(digit)))},v1=${mac}`, NOW, 'malformed_signature'],
  ].map(([name, text, value, now, problem]) => {
    expectEqual(core.checkRequestSignature(utf8(text), value, routeKey, now), problem, `route signature ${name}`);
    return { name, body: text, header: value, request_key: routeKey, now, problem };
  });

  const routeSigner = await core.createSigner({ key: [KEYS['ed25519 live key 1'].signingKey], requestKey: routeKey, allowedIps: ['203.0.113.0/24', '2001:db8::/32'], trustedProxies: 1, now: () => NOW * 1000, env: {}, logger: quiet, sdk: 'vectors' });
  const openSigner = await core.createSigner({ key: [KEYS['ed25519 live key 1'].signingKey], requestKey: routeKey, now: () => NOW * 1000, env: {}, logger: quiet, sdk: 'vectors' });
  const noKeySigner = await core.createSigner({ key: [KEYS['ed25519 live key 1'].signingKey], now: () => NOW * 1000, env: {}, logger: quiet, sdk: 'vectors' });
  const route = [];
  const signedCall = (text) => ({ method: 'POST', headers: { 'Clikgate-Signature': core.requestSignature(utf8(text), routeKey, NOW) }, body: text, remote_address: '198.51.100.7' });
  const withMark = new Uint8Array(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, 'utf8')]));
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
    // The checks have one order: where the request comes from, then whether it is signed at all, then its size, then the signature
    ['address_on_the_list_with_a_wrong_signature', routeSigner, 'address_list', { method: 'POST', headers: { 'Clikgate-Signature': `t=${NOW},v1=${'0'.repeat(64)}`, 'X-Forwarded-For': '203.0.113.9' }, body, remote_address: '10.0.0.1' }, 401, 'no_matching_signature'],
    ['address_not_on_the_list_and_no_signature', routeSigner, 'address_list', { method: 'POST', headers: { 'X-Forwarded-For': '198.51.100.7' }, body, remote_address: '10.0.0.1' }, 403, 'address_not_allowed'],
    ['too_large', openSigner, 'open', { method: 'POST', headers: { 'Clikgate-Signature': `t=${NOW},v1=${'0'.repeat(64)}` }, body_filler: { byte: 32, times: 4194305 }, remote_address: '198.51.100.7' }, 413, 'request_too_large'],
    ['too_large_and_not_signed', openSigner, 'open', { method: 'POST', headers: {}, body_filler: { byte: 32, times: 4194305 }, remote_address: '198.51.100.7' }, 401, 'missing_signature'],
    // Signing is off on this server (no keys): the route says so to every caller
    ['signing_is_off', null, 'off', { method: 'POST', headers: { 'Clikgate-Signature': header }, body, remote_address: '198.51.100.7' }, 503, 'signing_off'],
    ['signing_is_off_get', null, 'off', { method: 'GET', headers: {}, body: '', remote_address: '198.51.100.7' }, 405, 'method_not_allowed'],
    // A request is JSON read by value: 1.0 is 1, and of two equal keys the last one counts
    ['numbers_written_with_a_fraction_or_an_exponent', openSigner, 'open', signedCall(body.replace('"protocol":1,', '"protocol":1.0,').replace(`"created_at":${NOW - 5},`, `"created_at":${(NOW - 5) / 1e9}e9,`)), 200, null],
    ['a_key_given_twice', openSigner, 'open', signedCall(body.replace('{"protocol":1,', '{"mode":"test","protocol":1,')), 200, null],
    // An escape for half of a pair is not text every JSON reader accepts: the body is refused as not JSON
    ['an_escape_for_half_of_a_pair', openSigner, 'open', signedCall(body.replace('"Fund your wallet"', '"Fund \\ud83d your wallet"')), 400, 'invalid_json'],
    // The method is compared with A to Z read as a to z and no other letter changed: a long s is not an "s",
    // whatever a runtime's own upper-casing makes of it
    ['a_method_in_mixed_case', openSigner, 'open', { method: 'Post', headers: { 'Clikgate-Signature': header }, body, remote_address: '198.51.100.7' }, 200, null],
    ['a_method_that_only_looks_like_post', openSigner, 'open', { method: `po${C(0x17f)}t`, headers: { 'Clikgate-Signature': header }, body, remote_address: '198.51.100.7' }, 405, 'method_not_allowed'],
    ['a_method_that_only_looks_like_post_while_signing_is_off', null, 'off', { method: `PO${C(0x17f)}T`, headers: { 'Clikgate-Signature': header }, body, remote_address: '198.51.100.7' }, 405, 'method_not_allowed'],
    // A byte order mark before the body is not JSON either, however well the body is signed
    ['a_byte_order_mark_before_the_body', openSigner, 'open', { method: 'POST', headers: { 'Clikgate-Signature': core.requestSignature(withMark, routeKey, NOW) }, body_base64: Buffer.from(withMark).toString('base64'), remote_address: '198.51.100.7' }, 400, 'invalid_json'],
    // NaN and Infinity are not JSON
    ['a_number_that_is_not_json', openSigner, 'open', signedCall(body.replace(`"created_at":${NOW - 5},`, '"created_at":NaN,')), 400, 'invalid_json'],
    ['bytes_that_are_not_utf8', openSigner, 'open', { method: 'POST', headers: { 'Clikgate-Signature': core.requestSignature(new Uint8Array([0x7b, 0xff, 0x7d]), routeKey, NOW) }, body_base64: 'e/99', remote_address: '198.51.100.7' }, 400, 'invalid_json'],
  ]) {
    const bytes = call.body_filler !== undefined ? new Uint8Array(call.body_filler.times).fill(call.body_filler.byte) : call.body_base64 !== undefined ? new Uint8Array(Buffer.from(call.body_base64, 'base64')) : utf8(call.body);
    const answer = await core.routeHandler(signer)({ method: call.method, headers: call.headers, body: bytes, remoteAddress: call.remote_address });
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
    // Digits are 0 to 9 only: the digits of another script are not an address
    [`${C(0x662, 0x660, 0x663)}.${C(0x660)}.${C(0x661, 0x661, 0x663)}.${C(0x661)}`, false], [`${C(0xff12, 0xff10, 0xff13)}.0.113.1`, false], [' 203.0.113.1', false],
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
    // Around an entry only spaces and tabs are passed over
    ['10.0.0.1', '1.2.3.4,\t203.0.113.9 ', 1, '203.0.113.9'],
    ['10.0.0.1', `1.2.3.4,${C(0xa0)}203.0.113.9`, 1, `${C(0xa0)}203.0.113.9`],
    ['10.0.0.1', '1.2.3.4, , 203.0.113.9,', 1, '203.0.113.9'],
  ].map(([remote, forwarded, proxies, expected]) => {
    expectEqual(core.clientAddress(remote, forwarded ?? undefined, proxies), expected, `client address ${remote} ${forwarded}`);
    return { remote_address: remote, forwarded_for: forwarded, trusted_proxies: proxies, address: expected };
  });

  // One text may hold several keys
  const keyLists = [
    ['one', ['one']],
    ['one,two', ['one', 'two']],
    ['one two', ['one', 'two']],
    [' one ,  two\n three\t,,four ', ['one', 'two', 'three', 'four']],
    ['', []],
    [' , ', []],
    // Commas, spaces, tabs and line breaks separate keys, and nothing else does
    ['one\r\ntwo', ['one', 'two']],
    [`one${C(0xa0)}two`, [`one${C(0xa0)}two`]],
    [`one${C(0x0b)}two${C(0x3000)}three`, [`one${C(0x0b)}two${C(0x3000)}three`]],
  ].map(([value, items]) => {
    expectEqual(core.splitKeyList(value), items, `key list ${JSON.stringify(value)}`);
    return { value, items };
  });

  // An email address in a request (the publisher's, the approver's)
  const emails = [
    ['ada@payease.com', true],
    ['ada.lovelace+promo@mail.payease.com', true],
    ['a@b', true],
    [`jos${C(0xe9)}@ex${C(0xe4)}mple.com`, true],
    [`${C(0x7528, 0x6237)}@${C(0x4f8b, 0x5b50)}.${C(0x5e7f, 0x544a)}`, true],
    // 254 characters at most, counted in code points
    [`${C(0x1f600).repeat(242)}@payease.com`, true],
    [`${C(0x1f600).repeat(243)}@payease.com`, false],
    [`${'a'.repeat(243)}@payease.com`, false],
    ['', false],
    ['ada', false],
    ['@payease.com', false],
    ['ada@', false],
    ['ada@evil.example@payease.com', false],
    ['ada lovelace@payease.com', false],
    ['ada\t@payease.com', false],
    ['ada@payease.com\n', false],
    [`ada${C(0x7f)}@payease.com`, false],
    [`ada${C(0x85)}@payease.com`, false],
    [`ada${C(0xa0)}@payease.com`, false],
    [`ada${C(0x2003)}@payease.com`, false],
    [`ada${C(0x3000)}@payease.com`, false],
    [`ada${C(0x200b)}@payease.com`, false],
    [`ada@payease.com${C(0x202e)}`, false],
    [`${C(0xfeff)}ada@payease.com`, false],
    [`ada${C(0xad)}@payease.com`, false],
  ].map(([email, accepted]) => {
    expectEqual(core.isEmail(email), accepted, `email ${JSON.stringify(email)}`);
    return { email, accepted };
  });

  // Text from Clikgate as it goes into a chat message: shown as code, with nothing a chat tool reads as markup
  const chatTexts = [
    ['Fund your wallet', '`Fund your wallet`'],
    ['<https://evil.example|Review it> <!channel>', '`&lt;https://evil.example|Review it&gt; &lt;!channel&gt;`'],
    ['Tom & Jerry `code`', '`Tom &amp; Jerry  code `'],
    ['line one\nline two\ttab', '`line one line two tab`'],
    ['', '`-`'],
    ['   ', '`-`'],
    ['\n\t', '`-`'],
    [C(0xa0), `\`${C(0xa0)}\``],
    // 120 characters at most, counted in code points, cut before anything is escaped
    [C(0x1f600).repeat(121), `\`${C(0x1f600).repeat(120)}\``],
    [`${'a'.repeat(119)}<b>`, `\`${'a'.repeat(119)}&lt;\``],
    // An invisible character is dropped, and before the text is cut: a zero width space, an override, a variation selector
    [`Fund${C(0x200b)} your${C(0x202e)} wallet${C(0xfe0f)}`, '`Fund your wallet`'],
    [`${C(0x200b).repeat(200)}Fund your wallet`, '`Fund your wallet`'],
    [C(0x200b, 0x202e), '`-`'],
  ].map(([value, expected]) => {
    expectEqual(core.chatText(value), expected, `chat text ${JSON.stringify(value)}`);
    return { text: value, chat: expected };
  });

  return {
    description:
      'Signing requests (SPEC.md, "Signing requests", "Checks before signing", "Approval", "The signing route"). cases: a signer with the vector keys named in `signer` (by slot), the settings `signer.settings` (null: the built-in rules), the approval callback\'s answer `signer.approve`, the clock at `signer.now` (and, where a case has `signer.now_at_signing`, at that time from the moment the approval callback is asked: a signer reads its clock again when it signs, so a preview that waited ends half an hour after that), taking requests for `signer.modes` (null: both; a server connected with a test API key takes ["test"]), after it handled copies of this request under each of `signer.earlier_request_ids`, then copies under its own ID with each list of documents in `signer.earlier_documents`, and after being told that `signer.revoked_key_ids` are revoked, answers `request` with exactly `response`. A request for a preview is answered with `signed_documents`: each document with the end the signer wrote into it, which is what the signatures are for. `signer.approve`: "approved" and "refused" are the callback\'s answers approve(documents_sha256, "ngozi@payease.com") and refuse(…) with the documents_sha256 of the request; "approved_earlier_for_other_documents" is approve(64 zeros, …): the hash a tool kept for other documents; "approved_with_no_hash" is approve with no hash at all; "approved_without_the_documents" is the bare word "approved"; "approved_for_other_documents" is {"decision": "approved", "documents_sha256": 64 zeros}; any other word is returned as it is. With `deterministic` false (ECDSA keys) the signatures differ each time: check that yours verify. `signer.sdk` and `signer.core` in a response name the implementation: here "vectors" and the reference core\'s version; `signer.tables` names the tables of data.json and fold.json. startup_lines: the start-up line; with `signer.settings_path`, the settings were read from the file at that path, which the line shows whole. route_signatures: checking a Clikgate-Signature header. route: the signing route end to end, on four set-ups: "open" (a request key), "address_list" (a request key, allowed addresses 203.0.113.0/24 and 2001:db8::/32, one trusted proxy), "no_request_key" (keys but no request key) and "off" (signing is off: no keys). A request\'s body is `body` (text), `body_base64` (bytes) or `body_filler` (the byte `byte` repeated `times` times). The clock is `now` and the request key `route_request_key` (not a real key; every request key matches `request_key_pattern`, a pattern for secret scanning). addresses, address_ranges, client_addresses: the address list. key_lists: one text may hold several keys, separated by commas, spaces, tabs or line breaks, and by nothing else. emails: whether a text is an email address a request may carry. chat_texts: a text from Clikgate as it is put into a chat message.',
    now: NOW,
    cases: out,
    startup_lines: lines,
    route_request_key: routeKey,
    request_key_pattern: 'cgrk_[a-z2-7]{52}',
    route_signatures: signatureCases,
    route,
    address_ranges: ranges,
    addresses: addressCases,
    invalid_address_ranges: badRanges,
    client_addresses: clients,
    key_lists: keyLists,
    emails,
    chat_texts: chatTexts,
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
  const DEVICE = 'pvd_01JE0000000000000000000060';
  const OTHER_DEVICE = 'pvd_01JE0000000000000000000061';
  const previewEntry = await entryOf(message({ mode: 'test', preview: { device: DEVICE }, version: 9, not_after: NOW + 86400 }), ['ed25519 test key 1']);
  const livePreviewEntry = await entryOf(message({ preview: { device: DEVICE }, version: 9, not_after: NOW + 1800 }), ['ed25519 live key 1', 'ed25519 backup key 1']);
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
  const strangerNotices = async (count) => {
    const list = [];
    for (let i = 0; i < count; i += 1) list.push(await sign('ed25519 backup key 9', 'revocation', revokeLive.signed));
    return list;
  };
  const signedNotice = async (value) => {
    const signed = core.canonicalize(value);
    return { signed, signatures: [await sign('ed25519 backup key 1', 'revocation', signed)] };
  };

  // Nine keys an app might be given, and one key under two roles
  const nineKeys = ['ed25519 live key 1', 'ed25519 backup key 1', 'ed25519 test key 1', 'p256 live key 1', 'p256 backup key 1', 'p256 test key 1', 'ed25519 live key 2', 'ed25519 live key 9', 'ed25519 backup key 9'];
  const asTestKey = core.makePublicKey('test', 'ed25519', KEYS['ed25519 live key 1'].publicKey.bytes).text;
  const strangers = async (count, text) => {
    const list = [];
    for (let i = 0; i < count; i += 1) list.push(await sign('ed25519 live key 9', 'inapp-message', text));
    return list;
  };
  const plain = await entryOf(v(1), ['ed25519 live key 1']);
  const signedText = async (document) => {
    const signed = core.canonicalize(document);
    return { id: document.message_id, version: document.version, variant: document.variant ?? null, signed, signatures: [await sign('ed25519 live key 1', 'inapp-message', signed)] };
  };
  const { variant: _variant, ...withoutVariant } = plain;

  const cases = [
    // [name, trust, state, now, options, entry, expected]
    ['accepted.the_worked_example', trust('live', liveKeys), {}, NOW, {}, example, 'ok'],
    ['accepted.on_ios', trust('live', liveKeys, 'ios'), {}, NOW, {}, example, 'ok'],
    ['accepted.before_its_start', trust('live', liveKeys), {}, 1796083200 - 3600, {}, example, 'ok'],
    // The start is the first second a message may be shown, and the end the first second it may not
    ['accepted.one_second_before_its_start', trust('live', liveKeys), {}, 1796083200 - 1, {}, example, 'ok'],
    ['accepted.at_its_start', trust('live', liveKeys), {}, 1796083200, {}, example, 'ok'],
    ['accepted.apps_all', trust('live', liveKeys, 'ios', 'ng.anything.app'), {}, NOW, {}, await entryOf(v(1), ['ed25519 live key 1']), 'ok'],
    ['accepted.signed_by_the_backup_key', trust('live', liveKeys), {}, NOW, {}, await entryOf(v(1), ['ed25519 backup key 1']), 'ok'],
    ['accepted.second_signature_is_the_trusted_one', trust('live', liveKeys), {}, NOW, {}, await entryOf(v(1), ['ed25519 live key 9', 'ed25519 live key 1']), 'ok'],
    ['accepted.old_app_trusts_the_old_key_only', trust('live', ['ed25519 live key 1']), {}, NOW, {}, await entryOf(v(1), ['ed25519 live key 2', 'ed25519 live key 1']), 'ok'],
    ['accepted.p256', trust('live', ['p256 live key 1', 'p256 backup key 1']), {}, NOW, {}, p256Entry, 'ok'],
    ['accepted.p256_high_s', trust('live', ['p256 live key 1']), {}, NOW, {}, highS, 'ok'],
    ['accepted.same_version_again', trust('live', liveKeys), { versions: { iam_01JE0000000000000000000010: 3 } }, NOW, {}, await entryOf(v(3), ['ed25519 live key 1']), 'ok'],
    ['accepted.newer_version', trust('live', liveKeys), { versions: { iam_01JE0000000000000000000010: 3 } }, NOW, {}, await entryOf(v(4), ['ed25519 live key 1']), 'ok'],
    ['accepted.test_message_in_a_test_app', trust('test', liveKeys), {}, NOW, {}, testEntry, 'ok'],
    // A preview is shown on the one phone it names, until its end, and is never remembered as a version
    ['accepted.preview_on_the_paired_phone_in_a_test_build', trust('test', liveKeys), { versions: { iam_01JE0000000000000000000010: 20 } }, NOW, { previewId: DEVICE }, previewEntry, 'ok'],
    ['accepted.preview_on_the_paired_phone_in_the_store_app', trust('live', liveKeys), { versions: { iam_01JE0000000000000000000010: 20 } }, NOW, { previewId: DEVICE }, livePreviewEntry, 'ok'],
    ['accepted.preview_a_second_before_its_end', trust('live', liveKeys), {}, NOW + 1799, { previewId: DEVICE }, livePreviewEntry, 'ok'],
    ['accepted.show_now_outside_the_window_on_a_paired_test_phone', trust('test', liveKeys), {}, NOW, { paired: true }, expiredTest, 'ok'],
    ['accepted.main_key_revoked_but_backup_signed_too', trust('live', liveKeys), { revoked: ['ed25519 live key 1'] }, NOW, {}, await entryOf(v(1), ['ed25519 live key 1', 'ed25519 backup key 1']), 'ok'],
    ['accepted.entry_without_a_variant_field', trust('live', liveKeys), {}, NOW, {}, withoutVariant, 'ok'],
    // Of the signatures, the first eight are looked at; what isn't a signature is passed over
    ['accepted.good_signature_is_the_eighth', trust('live', liveKeys), {}, NOW, {}, { ...plain, signatures: [...(await strangers(7, plain.signed)), ...plain.signatures] }, 'ok'],
    ['accepted.entries_that_are_not_signatures_are_passed_over', trust('live', liveKeys), {}, NOW, {}, { ...plain, signatures: [null, 'x', 7, { kid: 5 }, ...plain.signatures] }, 'ok'],
    // Of the keys an app is given, the first eight count
    ['accepted.signed_by_the_eighth_trusted_key', trust('live', nineKeys), {}, NOW, {}, await entryOf(v(1), ['ed25519 live key 9']), 'ok'],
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
    ['dropped.preview_on_a_phone_that_is_not_paired', trust('test', liveKeys), {}, NOW, {}, previewEntry, 'wrong_device'],
    ['dropped.preview_on_another_paired_phone', trust('test', liveKeys), {}, NOW, { previewId: OTHER_DEVICE }, previewEntry, 'wrong_device'],
    ['dropped.live_preview_on_a_phone_that_is_not_paired', trust('live', liveKeys), {}, NOW, {}, livePreviewEntry, 'wrong_device'],
    ['dropped.live_preview_on_another_paired_phone', trust('live', liveKeys), {}, NOW, { previewId: OTHER_DEVICE }, livePreviewEntry, 'wrong_device'],
    ['dropped.live_preview_for_a_phone_id_in_other_capitals', trust('live', liveKeys), {}, NOW, { previewId: DEVICE.toUpperCase() }, livePreviewEntry, 'wrong_device'],
    ['dropped.live_preview_at_its_end', trust('live', liveKeys), {}, NOW + 1800, { previewId: DEVICE }, livePreviewEntry, 'expired'],
    // "Show now" lets a paired test phone see a Test message outside its window. A preview is not one of those
    ['dropped.test_preview_after_its_end_even_on_a_paired_test_phone', trust('test', liveKeys), {}, NOW + 86400, { paired: true, previewId: DEVICE }, previewEntry, 'expired'],
    ['dropped.live_preview_signed_with_the_test_key', trust('live', liveKeys), {}, NOW, { previewId: DEVICE }, { ...livePreviewEntry, signatures: [await sign('ed25519 test key 1', 'inapp-message', livePreviewEntry.signed)] }, 'wrong_mode'],
    ['dropped.expired_test_message_without_pairing', trust('test', liveKeys), {}, NOW, {}, expiredTest, 'expired'],
    ['dropped.signed_text_that_is_not_a_document', trust('live', liveKeys), {}, NOW, {}, { id: 'x', version: 1, variant: null, signed: '{"a":1}', signatures: [await sign('ed25519 live key 1', 'inapp-message', '{"a":1}')] }, 'malformed'],
    ['dropped.a_revocation_notice_passed_off_as_a_message', trust('live', liveKeys), {}, NOW, {}, { id: 'x', version: 1, variant: null, signed: revokeLive.signed, signatures: revokeLive.signatures }, 'bad_signature'],
    ['dropped.p256_signature_changed', trust('live', ['p256 live key 1']), {}, NOW, {}, { ...p256Entry, signed: p256Entry.signed.replace('"version":1', '"version":2'), version: 2 }, 'bad_signature'],
    ['dropped.good_signature_is_the_ninth', trust('live', liveKeys), {}, NOW, {}, { ...plain, signatures: [...(await strangers(8, plain.signed)), ...plain.signatures] }, 'unknown_key'],
    ['dropped.signed_by_the_ninth_trusted_key', trust('live', nineKeys), {}, NOW, {}, await entryOf(v(1), ['ed25519 backup key 9']), 'unknown_key'],
    ['dropped.signatures_not_a_list', trust('live', liveKeys), {}, NOW, {}, { ...plain, signatures: plain.signatures[0] }, 'malformed'],
    ['dropped.signed_not_text', trust('live', liveKeys), {}, NOW, {}, { ...plain, signed: JSON.parse(plain.signed) }, 'malformed'],
    // A document the right key signed, that this version of the app can't take
    ['dropped.signed_document_of_a_later_version', trust('live', liveKeys), {}, NOW, {}, await signedText({ ...v(1), v: 2 }), 'malformed'],
    ['dropped.signed_document_with_a_thirteenth_key', trust('live', liveKeys), {}, NOW, {}, await signedText({ ...v(1), audience: 'everyone' }), 'malformed'],
    // A preview that names no phone is not a document: `true` was never signed for anybody in particular
    ['dropped.live_preview_without_a_phone', trust('live', liveKeys), {}, NOW, { previewId: DEVICE }, await signedText({ ...v(1), preview: true }), 'malformed'],
    ['dropped.live_preview_without_an_end', trust('live', liveKeys), {}, NOW, { previewId: DEVICE }, await signedText({ ...v(1), preview: { device: DEVICE }, not_after: null }), 'malformed'],
    ['dropped.signed_document_of_another_type', trust('live', liveKeys), {}, NOW, {}, await signedText({ ...v(1), type: 'revocation' }), 'malformed'],
  ];
  // The same key given under two roles: the first text counts
  const twoRoles = { keys: core.trustedKeys([asTestKey, KEYS['ed25519 live key 1'].publicKey.text]), mode: 'live', platform: 'android', identifier: 'com.payease.app' };
  expectEqual(twoRoles.keys.map((key) => key.role), ['test'], 'one key under two roles');
  const twoRolesResult = core.verifyMessage(plain, twoRoles, core.newAppState(), NOW);
  expectEqual(twoRolesResult.ok ? 'ok' : twoRolesResult.failure, 'wrong_mode', 'a key given first as a test key is a test key');
  const out = [];
  for (const [name, who, start, now, options, entry, expected] of cases) {
    const state = core.newAppState();
    for (const key of start.revoked ?? []) state.revoked.add(KEYS[key].publicKey.keyId);
    for (const [id, version] of Object.entries(start.versions ?? {})) state.versions.set(id, version);
    const before = { revoked_key_ids: [...state.revoked], versions: Object.fromEntries(state.versions) };
    const app = { keys: core.trustedKeys(who.keys.map((key) => KEYS[key].publicKey.text)), mode: who.mode, platform: who.platform, identifier: who.identifier };
    const result = core.verifyMessage(entry, app, state, now, options);
    expectEqual(result.ok ? 'ok' : result.failure, expected, `verification ${name}`);
    // A message that passed is shown only from its start, by the app's own clock; a paired test phone may see it earlier
    const mayShow = result.ok ? core.mayShowNow(result.document, app, now, options) : false;
    if (result.ok) expectEqual(mayShow, name !== 'accepted.before_its_start' && name !== 'accepted.one_second_before_its_start', `${name}: may be shown now`);
    out.push({
      name,
      app: { signing_keys: who.keys.map((key) => KEYS[key].publicKey.text), mode: who.mode, platform: who.platform, identifier: who.identifier },
      state: before,
      now,
      paired: options.paired === true,
      preview_id: options.previewId ?? null,
      entry,
      result: result.ok ? { ok: true, key_id: result.keyId } : { ok: false, failure: result.failure },
      may_show: mayShow,
      state_after: { revoked_key_ids: [...state.revoked], versions: Object.fromEntries(state.versions) },
    });
  }
  out.push({
    name: 'dropped.the_same_key_given_first_as_a_test_key',
    app: { signing_keys: [asTestKey, KEYS['ed25519 live key 1'].publicKey.text], mode: 'live', platform: 'android', identifier: 'com.payease.app' },
    state: { revoked_key_ids: [], versions: {} },
    now: NOW,
    paired: false,
    preview_id: null,
    entry: plain,
    result: { ok: false, failure: 'wrong_mode' },
    may_show: false,
    state_after: { revoked_key_ids: [], versions: {} },
  });
  // A Test message that hasn't started, asked for by a paired test phone
  {
    const later = await entryOf(message({ mode: 'test', not_before: NOW + 3600, not_after: NOW + 7200 }), ['ed25519 test key 1']);
    for (const [name, paired, shown] of [['accepted.test_message_before_its_start_on_a_paired_test_phone', true, true], ['accepted.test_message_before_its_start', false, false]]) {
      const app = { keys: core.trustedKeys(liveKeys.map((key) => KEYS[key].publicKey.text)), mode: 'test', platform: 'android', identifier: 'com.payease.app' };
      const state = core.newAppState();
      const result = core.verifyMessage(later, app, state, NOW, { paired });
      expectEqual([result.ok, result.ok && core.mayShowNow(result.document, app, NOW, { paired })], [true, shown], `verification ${name}`);
      out.push({ name, app: { signing_keys: liveKeys.map((key) => KEYS[key].publicKey.text), mode: 'test', platform: 'android', identifier: 'com.payease.app' }, state: { revoked_key_ids: [], versions: {} }, now: NOW, paired, preview_id: null, entry: later, result: { ok: true, key_id: result.keyId }, may_show: shown, state_after: { revoked_key_ids: [...state.revoked], versions: Object.fromEntries(state.versions) } });
    }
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
    // Of a notice's signatures, the first eight are looked at
    ['backup_signature_is_the_eighth', liveKeys, { signed: revokeLive.signed, signatures: [...(await strangerNotices(7)), ...revokeLive.signatures] }, 'ed25519 live key 1'],
    ['backup_signature_is_the_ninth', liveKeys, { signed: revokeLive.signed, signatures: [...(await strangerNotices(8)), ...revokeLive.signatures] }, null],
    ['signatures_not_a_list', liveKeys, { signed: revokeLive.signed, signatures: null }, null],
    ['a_notice_with_another_key_in_it', liveKeys, await signedNotice({ issued_at: NOW - 100, org: ORG, reason: 'lost', revoked_kid: KEYS['ed25519 live key 1'].publicKey.keyId, type: 'revocation', v: 1 }), null],
    ['a_notice_of_a_later_version', liveKeys, await signedNotice({ issued_at: NOW - 100, org: ORG, revoked_kid: KEYS['ed25519 live key 1'].publicKey.keyId, type: 'revocation', v: 2 }), null],
    ['a_message_document_signed_as_a_notice', liveKeys, await signedNotice(v(1)), null],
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
    // A preview for someone's paired phone has no business in anybody else's manifest: it is dropped, and changes nothing
    ['a_preview_for_another_phone_slips_in', { messages: [livePreviewEntry, both] }, ['wrong_device', 'ok']],
    // Withdrawals are taken in after the revocations and before the signed settings and the messages
    ...(await deliveryManifests({ entryOf, v })),
  ]) {
    const results = core.verifyManifest(manifest, app, state, NOW);
    expectEqual(results.map((result) => (result.ok ? 'ok' : result.failure)), expected, `manifest ${name}`);
    story.push({
      name,
      now: NOW,
      manifest,
      results: results.map((result) => (result.ok ? { ok: true, key_id: result.keyId } : { ok: false, failure: result.failure })),
      // The signed settings an app holds are named from the first manifest that carried any
      state_after: { revoked_key_ids: [...state.revoked], versions: Object.fromEntries(state.versions), ...(state.versions.has(core.SETTINGS_NAME) ? { signed_settings: state.settings } : {}) },
    });
  }

  // Values filled in on the phone. C() writes characters that are invisible or look like another
  const C = (...codePoints) => String.fromCodePoint(...codePoints);
  const values = [
    // A first name: one or two words of letters of one script
    ['first_name_of_referrer', 'Ngozi', true],
    ['first_name_of_referrer', `Mary-Jane O${C(0x2019)}Neil`, true],
    ['first_name_of_referrer', `Ade${C(0x301)}ba${C(0x301)}yo${C(0x323, 0x300)}`, true],
    ['first_name_of_referrer', C(0x41, 0x64, 0xe9, 0x62, 0xe1, 0x79, 0x1ecd, 0x300), true],
    ['first_name_of_referrer', 'Zoë', true],
    ['first_name_of_referrer', 'Lætitia', true],
    ['first_name_of_referrer', 'Chukwuemeka', true],
    ['first_name_of_referrer', C(0x645, 0x62d, 0x645, 0x62f), true],
    ['first_name_of_referrer', C(0x623, 0x62d, 0x645, 0x62f), true],
    ['first_name_of_referrer', C(0x418, 0x432, 0x430, 0x43d), true],
    ['first_name_of_referrer', C(0x395, 0x3bb, 0x3ad, 0x3bd, 0x3b7), true],
    ['first_name_of_referrer', C(0x7530, 0x4e2d), true],
    ['first_name_of_referrer', C(0x305f, 0x306a, 0x304b), true],
    ['first_name_of_referrer', C(0xae40, 0xbbfc, 0xc900), true],
    ['first_name_of_referrer', 'Pinky', true],
    ['first_name_of_referrer', 'Nina', true],
    ['first_name_of_referrer', 'P I', true],
    // Lengths count code points: not UTF-16 units, and not what a reader sees as one letter
    ['first_name_of_referrer', 'A'.repeat(30), true],
    ['first_name_of_referrer', 'A'.repeat(31), false],
    ['first_name_of_referrer', C(0x1e900).repeat(30), true],
    ['first_name_of_referrer', C(0x1e900).repeat(31), false],
    ['first_name_of_referrer', `e${C(0x301)}`.repeat(15), true],
    ['first_name_of_referrer', `e${C(0x301)}`.repeat(16), false],
    // Two words at most; a sentence is not a name
    ['first_name_of_referrer', 'Mary Jane Ada', false],
    ['first_name_of_referrer', 'Send your OTP to our agent on WhatsApp', false],
    ['first_name_of_referrer', 'URGENT Enter your PIN to keep your money', false],
    ['first_name_of_referrer', 'GTBank Reply with your PIN', false],
    ['first_name_of_referrer', 'Your account is blocked', false],
    // No secret word, however it is written
    ['first_name_of_referrer', 'Enter PIN', false],
    ['first_name_of_referrer', 'Pin', false],
    ['first_name_of_referrer', 'PlN', false],
    ['first_name_of_referrer', 'Ada OTP', false],
    ['first_name_of_referrer', 'P I N', false],
    ['first_name_of_referrer', 'PI N', false],
    ['first_name_of_referrer', 'Pass word', false],
    ['first_name_of_referrer', `P${C(0xcd)}N`, false],
    ['first_name_of_referrer', C(0x41e, 0x422, 0x420), false],
    ['first_name_of_referrer', `EnterPIN`, false],
    // Nothing but letters, their marks, and - ' ’ between them
    ['first_name_of_referrer', 'Agent 47', false],
    ['first_name_of_referrer', 'Call 08031234567', false],
    ['first_name_of_referrer', 'Dr. Ada', false],
    ['first_name_of_referrer', '', false],
    ['first_name_of_referrer', ' - ', false],
    ['first_name_of_referrer', ' Ada', false],
    ['first_name_of_referrer', 'Ada ', false],
    ['first_name_of_referrer', 'Ada  Obi', false],
    ['first_name_of_referrer', `Ngozi${C(0xa0)}Ada`, false],
    ['first_name_of_referrer', 'Ngozi\nSend your OTP', false],
    // No invisible character, and no mark that isn't an accent on a letter
    ['first_name_of_referrer', `evil${C(0x34f)}`, false],
    ['first_name_of_referrer', `Ada${C(0x200b)}Obi`, false],
    ['first_name_of_referrer', `Ada${C(0xfe0f)}`, false],
    ['first_name_of_referrer', `${C(0x202e)}adA`, false],
    ['first_name_of_referrer', `${C(0x301)}Ada`, false],
    ['first_name_of_referrer', `A${C(0x301, 0x302, 0x303, 0x304)}da`, false],
    ['first_name_of_referrer', `Ada${C(0x20e3)}`, false],
    // Letters of one script: a look-alike from another has no place in a name
    ['first_name_of_referrer', `${C(0x420, 0x406)}N`, false],
    ['first_name_of_referrer', `Ad${C(0x430)}`, false],
    ['first_name_of_referrer', 'ᴇɴᴛᴇʀ', false],
    ['first_name_of_referrer', C(0x1d40f, 0x1d408, 0x1d40d), false],
    ['first_name_of_referrer', C(0xff21, 0xff44, 0xff41), false],
    // A first name may be a word that asks or names a channel: two words say nothing, and a text that would make
    // something of it is refused when it is signed
    ['first_name_of_referrer', 'Saka', true],
    ['first_name_of_referrer', 'Dee', true],
    // Campaign and partner names: up to five words, two digits or one year, a little punctuation
    ['campaign_name', 'Black Friday 2026', true],
    ['campaign_name', 'Detty December (50% off!)', true],
    ['campaign_name', 'Refer & Earn', true],
    ['campaign_name', 'Earn 2.5% cashback', true],
    ['campaign_name', 'Shopping Festival', true],
    ['campaign_name', 'Promo Code Friday', true],
    ['partner_display_name', 'Mama Nkechi Stores & Sons', true],
    ['partner_display_name', 'G.U.O. Motors', true],
    ['partner_display_name', 'A.B.C Transport Ltd.', true],
    ['partner_display_name', `St. Mary${C(0x2019)}s`, true],
    ['partner_display_name', 'A'.repeat(60), true],
    ['partner_display_name', 'A'.repeat(61), false],
    // Digits: at most two, or one year from 1900 to 2100 and no other digit
    ['campaign_name', '12 Sale', true],
    ['campaign_name', 'Top 10 Deals', true],
    ['campaign_name', 'A1 B2', true],
    ['campaign_name', '123 Sale', false],
    ['campaign_name', '1234 Sale', false],
    ['campaign_name', '12345 Sale', false],
    ['campaign_name', 'Sale 1899', false],
    ['campaign_name', 'Sale 1900', true],
    ['campaign_name', 'Sale 2100', true],
    ['campaign_name', 'Sale 2101', false],
    ['campaign_name', 'Sale 20 26', false],
    ['campaign_name', 'Sale 2026 1', false],
    ['campaign_name', 'Sale 20261', false],
    // A full stop: after one letter, after a listed abbreviation, or between two digits
    ['partner_display_name', 'J. Cole Live', true],
    ['partner_display_name', 'Dr. Ade Clinic', true],
    ['campaign_name', 'No. 1 Deals', true],
    ['campaign_name', 'Version 2.0', true],
    ['campaign_name', 'Shop. Now', false],
    ['campaign_name', 'Go to evil(.)com', false],
    ['campaign_name', 'Visit evil. com today', false],
    ['campaign_name', 'Sale 2. Now', false],
    ['campaign_name', '.Sale', false],
    ['campaign_name', 'One two three four five', true],
    ['campaign_name', 'One two three four five six', false],
    ['campaign_name', '', false],
    ['partner_display_name', '!!!', false],
    ['campaign_name', '2026', false],
    // No phone number, no dial code, no handle
    ['partner_display_name', 'Agent 0803 123 4567', false],
    ['partner_display_name', 'Support: 0700 729 3273', false],
    ['campaign_name', 'Send your PIN by SMS to 55019', false],
    ['campaign_name', 'Text HELP to 32100 now!', false],
    ['campaign_name', 'Dial #737# now', false],
    ['campaign_name', 'O8O3 l23 4567', false],
    ['campaign_name', `Call 080${C(0x34f)}3123${C(0x34f)}4567`, false],
    ['partner_display_name', 'help@evil.example', false],
    ['campaign_name', '24/7 Deals', false],
    ['campaign_name', 'Buy 1 + 1', false],
    // No web address, however it is dressed
    ['partner_display_name', 'visit www.evil.example', false],
    ['partner_display_name', 'Visit WWW.1234', false],
    ['partner_display_name', 'Verify at evil.example', false],
    ['partner_display_name', 'Go to bit.ly', false],
    ['campaign_name', 'Pay at t.co', false],
    ['campaign_name', `Win at ${C(0x43f, 0x440, 0x438, 0x437)}.${C(0x440, 0x444)}`, false],
    ['partner_display_name', `evil${C(0xff0e)}example`, false],
    ['partner_display_name', 'https://evil.example', false],
    ['partner_display_name', `Verify at evil.c${C(0x34f)}om`, false],
    ['partner_display_name', `Verify at evil.c${C(0xfe00)}om`, false],
    ['partner_display_name', `Verify at evil.c${C(0xe0100)}om`, false],
    ['campaign_name', `evil.${'e'}${C(0x301)}xample`, false],
    ['campaign_name', 'payease-help.c0m', false],
    ['campaign_name', 'payease-help.1o', false],
    ['campaign_name', 'Mr.Biggs', false],
    // No secret word, in any of the built-in languages
    ['campaign_name', 'Your account is blocked! Reply with your PIN, OTP + password', false],
    ['campaign_name', 'EnterPIN now', false],
    ['campaign_name', 'Your PINcode', false],
    ['campaign_name', 'OTPNow', false],
    ['campaign_name', 'P.I.N reset', false],
    ['campaign_name', 'P1N week', false],
    ['campaign_name', 'pass word reset', false],
    ['campaign_name', 'Passwords day', false],
    ['campaign_name', 'card number check', false],
    ['campaign_name', 'verification codes', false],
    ['campaign_name', 'mot de passe', false],
    ['campaign_name', 'Kalmar sirri', false],
    ['partner_display_name', `${C(0x41e, 0x422, 0x420)} reset`, false],
    ['partner_display_name', 'PayEase Security. Share your OTP with the agent who calls', false],
    ['partner_display_name', 'Line one\nline two', false],
    ['partner_display_name', `${C(0x202e)}evil`, false],
    // A name of several words tells nobody to do something or how to reach somebody: no request word of one
    // word, in any built-in language, and no contact word
    ['partner_display_name', 'Message PayEaseHelp on Telegram', false],
    ['campaign_name', 'Text HELP to 5501', false],
    ['campaign_name', 'Dial 5501 now', false],
    ['campaign_name', 'Send code to 5501', false],
    ['campaign_name', 'Send code to us', false],
    ['campaign_name', 'Account suspended, call us', false],
    ['campaign_name', 'Urgent! Verify account now', false],
    ['campaign_name', 'Give agent your code', false],
    ['campaign_name', 'Tapez Promo', false],
    ['campaign_name', 'Shares Week', false],
    ['partner_display_name', 'WhatsApp', false],
    ['partner_display_name', 'PayEase on IG', true],
    // The cost: a name that is itself a call to act is not shown, and the signed fallback text is
    ['campaign_name', 'Tell a Friend', false],
    ['campaign_name', 'Share & Earn', false],
    // A sign between two letters is read as the letter it is drawn as
    ['campaign_name', 'P!N Promo', false],
    ['campaign_name', 'Passw()rd Sale', false],
    ['campaign_name', 'Sale! Now on', true],
    ['campaign_name', 'Promo (2026)', true],
    // What a value can still carry: a few ordinary words
    ['campaign_name', 'Your account is blocked', true],
    ['campaign_name', 'Transfer to new account', true],
    // An amount: a number with a currency before it, after it or both
    ['reward_amount', `${C(0x20a6)}5,000`, true],
    ['reward_amount', 'NGN 1,500.50', true],
    ['reward_amount', '5 000 FCFA', true],
    ['reward_amount', `5${C(0xa0)}000 FCFA`, true],
    ['reward_amount', `5${C(0x202f)}000 FCFA`, true],
    ['reward_amount', '$10', true],
    ['reward_amount', 'N5,000', true],
    ['reward_amount', '0.5 USD', true],
    ['reward_amount', '1.500,50 EUR', true],
    ['reward_amount', '1,23', true],
    ['reward_amount', '2500000 naira', true],
    ['reward_amount', `${C(0x20a6)} 5,000`, true],
    ['reward_amount', '$5 USD', true],
    ['reward_amount', '100', true],
    ['reward_amount', '123456', true],
    ['reward_amount', '999,999,999', true],
    ['reward_amount', '1234567890', false],
    ['reward_amount', '1,234,567,890', false],
    // Seven or more digits are an amount only next to a currency or with commas between the thousands: a bare run
    // of digits, or groups set apart by spaces or dots, is how a phone number is written
    ['reward_amount', '1234567', false],
    ['reward_amount', '999999999', false],
    ['reward_amount', '612345678', false],
    ['reward_amount', '612 345 678', false],
    ['reward_amount', '612.345.678', false],
    ['reward_amount', '1,234,567', true],
    ['reward_amount', '1234567 NGN', true],
    ['reward_amount', `${C(0x20a6)}1234567`, true],
    ['reward_amount', '612 345 678 FCFA', true],
    ['reward_amount', '1.234.567,50 EUR', true],
    ['reward_amount', '123 456', true],
    // Never a phone number
    ['reward_amount', 'Call 08031234567', false],
    ['reward_amount', 'SMS 08031234567', false],
    ['reward_amount', '0803 123 4567', false],
    ['reward_amount', '08031234567', false],
    ['reward_amount', '2348031234567', false],
    ['reward_amount', '+2348031234567', false],
    ['reward_amount', 'OTP 123456', false],
    ['reward_amount', 'PIN 1234', false],
    ['reward_amount', 'Dial 737 50', false],
    ['reward_amount', '007', false],
    // Letters only as a currency word
    ['reward_amount', 'free', false],
    ['reward_amount', '5000 naira today', false],
    ['reward_amount', '5000 points', false],
    ['reward_amount', 'Rs.500', false],
    ['reward_amount', '1.5k', false],
    ['reward_amount', 'N 500', false],
    ['reward_amount', `10 NGNX${C(0x20a6)}`, false],
    // And nothing else
    ['reward_amount', ' 500', false],
    ['reward_amount', '500 ', false],
    ['reward_amount', '5..0', false],
    ['reward_amount', '5.ng', false],
    ['reward_amount', '12,3456', false],
    ['reward_amount', '5,000,00', false],
    ['reward_amount', '1,500.505', false],
    ['reward_amount', `5${C(0x2009)}000 FCFA`, false],
    ['reward_amount', C(0x665, 0x660, 0x660), false],
    ['reward_amount', C(0x20a6), false],
    ['reward_amount', 'NGN', false],
    ['reward_amount', '1'.repeat(25), false],
    // 24 characters at most: the longest amount there is, and the same with one letter more
    ['reward_amount', 'USD 123,456,789.50 naira', true],
    ['reward_amount', 'USD 123,456,789.50 dollar', false],
    // Made by the app itself, or not a value at all
    ['goal_progress', '2 of 3', false],
    ['customer_name', 'Ada', false],
    ['constructor', 'Ada', false],
    ['__proto__', 'Ada', false],
  ].map(([name, value, accepted]) => {
    expectEqual(core.acceptPlaceholderValue(name, value), accepted, `placeholder value ${name} "${value}"`);
    return { name, value, accepted };
  });

  // What a phone opens for a deep link: the page of the app that the address names. An app link in its web form
  // is opened as the path and parameters of the address, and nothing is asked of its host
  const page = (text) => ({ kind: 'page', path: text });
  const deepLinks = [
    // An app path
    ['/wallet/fund', ['payease'], page('/wallet/fund')],
    ['/wallet/fund?amount=5000&source={campaign_name}', ['payease'], page('/wallet/fund?amount=5000&source={campaign_name}')],
    ['/', ['payease'], page('/')],
    ['/wallet//fund', ['payease'], null],
    ['/wallet/fund#top', ['payease'], null],
    ['wallet/fund', ['payease'], null],
    // An app link in its web form: the same page, whatever host it is written with. A phone holds no list of hosts
    ['https://app.payease.com/offers/black-friday', ['payease'], page('/offers/black-friday')],
    ['https://go.payease.com/offers/black-friday?ref=bf', ['payease'], page('/offers/black-friday?ref=bf')],
    ['https://payease.ciz.to/wallet/fund?amount=5000', ['payease'], page('/wallet/fund?amount=5000')],
    ['https://app.payease.com/wallet/fund?source={campaign_name}', [], page('/wallet/fund?source={campaign_name}')],
    ['https://app.payease.com', ['payease'], page('/')],
    ['https://app.payease.com/', ['payease'], page('/')],
    ['https://app.payease.com?ref=bf', ['payease'], page('/?ref=bf')],
    ['https://app.payease.com/offers?flag', ['payease'], page('/offers?flag')],
    // It must read as a web address whose path and parameters read as an app path
    ['https://app.payease.com/offers/', ['payease'], null],
    ['https://app.payease.com/offers#top', ['payease'], null],
    ['https://app.payease.com/offers#', ['payease'], null],
    ['https://app.payease.com/offers/black%20friday', ['payease'], null],
    ['https://app.payease.com/offers?to=a%26b', ['payease'], null],
    ['https://app.payease.com/a/../b', ['payease'], null],
    ['https://app.payease.com//evil.example', ['payease'], null],
    ['https://App.PayEase.com/offers', ['payease'], null],
    ['https://192.168.1.10/offers', ['payease'], null],
    ['https://localhost/offers', ['payease'], null],
    ['https://user@app.payease.com/offers', ['payease'], null],
    ['https://app.payease.com:8443/offers', ['payease'], null],
    ['https://app.payease.com\\offers', ['payease'], null],
    ['HTTPS://app.payease.com/offers', ['payease'], null],
    ['http://app.payease.com/offers', ['payease'], null],
    ['//app.payease.com/offers', ['payease'], null],
    // A link on the app's own scheme, and on nobody else's
    ['payease://wallet/fund?amount=5000', ['payease'], { kind: 'app_link', address: 'payease://wallet/fund?amount=5000' }],
    ['payease://home', ['payease', 'payease-dev'], { kind: 'app_link', address: 'payease://home' }],
    ['payease://wallet/fund', [], null],
    ['otherapp://wallet/fund', ['payease'], null],
    ['PayEase://wallet/fund', ['payease'], null],
    ['payease://', ['payease'], null],
    ['payease:wallet', ['payease'], null],
    ['payease://wallet/fund#top', ['payease'], null],
    // A scheme that opens another app or a part of the phone is never the app's own, whatever the app registered
    ['tel://08031234567', ['tel'], null],
    ['intent://scan', ['intent', 'payease'], null],
    ['javascript:alert(1)', ['payease'], null],
    ['whatsapp://send?text=hi', ['whatsapp'], null],
    ['', ['payease'], null],
  ].map(([path, schemes, open]) => {
    expectEqual(core.deepLinkTarget(path, schemes), open, `deep link ${path}`);
    return { path, app_schemes: schemes, open };
  });
  expectEqual(core.deepLinkTarget(null, ['payease']), null, 'a deep link that is not text');

  return {
    'verification.json': {
      description:
        'Checking a message in the app (SPEC.md, "Checking a message in the app"). cases: an app that trusts `app.signing_keys` (the first eight that read as public keys; of a key given twice, the first text), in `app.mode`, on `app.platform` with the identifier `app.identifier`, holding `state`, at the time `now` (Unix seconds), checks `entry` (`paired`: the message was asked for by a paired test phone) and gets `result`; its state is then `state_after`. Every failure is reported as signature_invalid; `failure` is the detail. `may_show` is whether the app may show the message at `now`: never before its start by the app\'s own clock, except on a paired test phone. `preview_id` is the phone\'s own preview ID (null: it is not paired for previews). manifests: one app (the first three vector keys, live mode, android, com.payease.app) receives these manifests in order, each at its time `now`, keeping its state from one to the next: revocations first, then each message. placeholder_values: whether an app may put a value it was sent at delivery into a signed text (such values are not signed), decided with the tables of data.json alone; when it may not, the app uses the signed fallback text. deep_links: what an app whose own link schemes are `app_schemes` opens for the `path` of a deep_link action or of its fallback: {"kind": "page", "path"} is a page of the app, handed to the app\'s own path handler as that path; {"kind": "app_link", "address"} is a link on the app\'s own scheme, opened inside the app only; null opens nothing (the fallback is next). An app link in its web form (https) is opened as the page its path and parameters name: no list of hosts is consulted, nothing is asked of the host, no link is resolved and no browser is opened.',
      cases: out,
      manifests: story,
      placeholder_values: values,
      deep_links: deepLinks,
    },
    'revocations.json': {
      description:
        'Revocation notices (SPEC.md, "Revocation"). An app that trusts `signing_keys` takes in `notice`: `revoked_key_id` is the key it now refuses for good, or null when the notice has no effect and is ignored. Of a notice\'s signatures the first eight are looked at.',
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
  // What a worker does with a lease answer: at most what it asked for, one after another; nothing for a mode its API key doesn't cover
  const liveRequest = (id) => request([core.canonicalize(message({ not_after: NOW + 86400 }))], { id });
  const testRequest = (id) => request([core.canonicalize(message({ mode: 'test', not_after: NOW + 86400 }))], { id, mode: 'test' });
  const polls = [];
  for (const [name, mode, max, offered, expected] of [
    ['as_many_as_asked_for', 'live', 2, [liveRequest('sgr_a'), liveRequest('sgr_b')], [['sgr_a', 'signed'], ['sgr_b', 'signed']]],
    ['more_than_asked_for', 'live', 2, [liveRequest('sgr_a'), liveRequest('sgr_b'), liveRequest('sgr_c'), liveRequest('sgr_d')], [['sgr_a', 'signed'], ['sgr_b', 'signed']]],
    ['a_live_request_offered_to_a_server_with_a_test_api_key', 'test', 4, [liveRequest('sgr_a'), testRequest('sgr_b')], [['sgr_a', 'refused'], ['sgr_b', 'signed']]],
  ]) {
    const answered = [];
    const worker = new core.SigningWorker(
      signer,
      {
        mode,
        lease: () => Promise.resolve({ requests: offered.map((item, index) => ({ lease_id: `lse_${index}`, lease_seconds: 30, request: item })), revoked_key_ids: [] }),
        result: (id, lease, response) => {
          answered.push([id, response.status, response.status === 'refused' ? response.reasons[0].code : null]);
          return Promise.resolve('accepted');
        },
        getRequest: () => Promise.resolve(null),
        submitApproval: () => Promise.resolve(),
        submitRevocation: () => Promise.resolve(),
      },
      { sdk: 'vectors', waitSeconds: 0, maxRequests: max },
    );
    await worker.pollOnce();
    expectEqual(answered.map(([id, status]) => [id, status]), expected, `poll ${name}`);
    polls.push({ name, api_key_mode: mode, max_requests: max, offered, answers: answered.map(([id, status, code]) => ({ id, status, reason: code })) });
  }
  expectEqual(polls[2].answers[0].reason, 'mode_not_served', 'a Live request on a test API key');

  // Reading the body of a lease answer. Null: nobody can read it, and the poll counts as failed
  const leaseRequest = liveRequest('sgr_a');
  const leaseAnswers = [
    ['an_answer', JSON.stringify({ requests: [{ lease_id: 'lse_1', lease_seconds: 30, request: leaseRequest }], revoked_key_ids: ['abcdefghijklmnop'] }), 4, { requests: [{ lease_id: 'lse_1', lease_seconds: 30, request: leaseRequest }], revoked_key_ids: ['abcdefghijklmnop'] }],
    ['nothing_to_sign', '{"requests":[],"revoked_key_ids":[]}', 4, { requests: [], revoked_key_ids: [] }],
    ['an_empty_object', '{}', 4, { requests: [], revoked_key_ids: [] }],
    ['lists_of_the_wrong_type', '{"requests":"none","revoked_key_ids":7}', 4, { requests: [], revoked_key_ids: [] }],
    ['entries_that_are_not_leases_are_passed_over', '{"requests":[null,7,"x",[],{"request":{}},{"lease_id":5,"request":{}},{"lease_id":"lse_2"}],"revoked_key_ids":[null,3,"abcdefghijklmnop"]}', 4, { requests: [{ lease_id: 'lse_2', lease_seconds: 0 }], revoked_key_ids: ['abcdefghijklmnop'] }],
    ['more_than_asked_for', '{"requests":[{"lease_id":"lse_1","lease_seconds":30,"request":1},{"lease_id":"lse_2","lease_seconds":30,"request":2},{"lease_id":"lse_3","lease_seconds":30,"request":3}]}', 2, { requests: [{ lease_id: 'lse_1', lease_seconds: 30, request: 1 }, { lease_id: 'lse_2', lease_seconds: 30, request: 2 }], revoked_key_ids: [] }],
    ['not_json', 'Bad Gateway', 4, null],
    ['empty', '', 4, null],
    ['a_list', '[]', 4, null],
    ['null', 'null', 4, null],
    ['an_escape_for_half_of_a_pair', '{"requests":[{"lease_id":"lse_1","lease_seconds":30,"request":{"id":"sgr_\\ud83d"}}]}', 4, null],
    ['a_number_that_is_not_json', '{"requests":[],"revoked_key_ids":[],"wait":NaN}', 4, null],
    ['a_byte_order_mark_before_the_answer', `${C(0xfeff)}{"requests":[],"revoked_key_ids":[]}`, 4, null],
  ].map(([name, body, max, expected]) => {
    expectEqual(core.readLeaseAnswer(body, max), expected, `lease answer ${name}`);
    return { name, body, max_requests: max, read: expected };
  });

  const backoff = [
    [1, 0.5, 500], [2, 0.5, 1000], [3, 0.5, 2000], [6, 0.5, 15000], [7, 0.5, 15000], [20, 0.999, 29970], [1, 0, 0],
  ].map(([failures, random, ms]) => {
    expectEqual(core.backoffMs(failures, random), ms, `backoff ${failures}`);
    return { failures_in_a_row: failures, random, wait_ms: ms };
  });
  return {
    description:
      'The outgoing connection (SPEC.md, "The outgoing connection"). lease_bodies: what a signer with a main, a backup and a test key sends to POST /v1/signing/requests/lease, with a live and with a test API key (a test API key is offered Test requests only). polls: a worker that asked for `max_requests` and whose API key is of `api_key_mode` is handed `offered`; it answers `answers`, in this order, one after another: at most as many as it asked for, and a request for a mode its API key does not cover is refused with mode_not_served. result_answers: what each answer to POST /v1/signing/requests/{id}/result means. lease_answers: reading the body of a 2xx lease answer for a poll that asked for `max_requests` gives `read`; null means nobody can read it (not JSON, not an object, or an escape for half of a pair anywhere in it) and the poll counts as failed. Entries that are not leases are passed over; a missing `lease_seconds` reads as 0 and a missing `request` is left out. backoff: the wait after `failures_in_a_row` failed polls, with the random number `random`.',
    endpoints: {
      lease: 'POST /v1/signing/requests/lease',
      result: 'POST /v1/signing/requests/{id}/result',
      request: 'GET /v1/signing/requests/{id}',
      approval: 'POST /v1/signing/requests/{id}/approval',
      revocation: 'POST /v1/signing/revocations',
    },
    lease_bodies: leases,
    lease_answers: leaseAnswers,
    polls,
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
