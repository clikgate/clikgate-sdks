// Vectors for the signed delivery settings and for withdrawal notices: the two documents, the signing requests
// that ask for them, and what an app does with them.
import { KEYS, core, expectEqual, sha256hex, sign, utf8 } from './common.mjs';
import { message } from './formats.mjs';

const NOW = 1796083260;
const ORG = 'org_01JE0000000000000000000000';
const MESSAGE = 'iam_01JE0000000000000000000010';

/** A settings document: the smallest one, with what a case changes in its header and in its settings. */
export const settingsDocument = (change = {}, settingsChange = {}) => ({
  v: 1,
  type: 'inapp_settings',
  org: ORG,
  mode: 'live',
  version: 7,
  not_after: NOW + 30 * 86400,
  settings: {
    limits: { per_day: 1, per_week: 3, overlays_per_session: 1 },
    quiet: { defaults: true, screens: ['checkout'], words: [] },
    web_domains: null,
    ...settingsChange,
  },
  ...change,
});

/** A withdrawal notice for the message of the other vectors, through its version 4. */
export const withdrawalNotice = (change = {}) => ({ v: 1, type: 'withdrawal', org: ORG, mode: 'live', message_id: MESSAGE, through_version: 4, issued_at: NOW - 60, ...change });

const text = (value) => core.canonicalize(value);
const signed = async (value, signers, purpose) => {
  const canonical = typeof value === 'string' ? value : text(value);
  const signatures = [];
  for (const name of signers) signatures.push(await sign(name, purpose, canonical));
  return { signed: canonical, signatures };
};
const signedSettings = (value, signers = ['ed25519 live key 1', 'ed25519 backup key 1']) => signed(value, signers, 'inapp-settings');
const signedWithdrawal = (value, signers = ['ed25519 live key 1', 'ed25519 backup key 1']) => signed(value, signers, 'withdrawal');
const drop = (document, key) => Object.fromEntries(Object.entries(document).filter(([name]) => name !== key));
const publicTexts = (names) => names.map((name) => KEYS[name].publicKey.text);

/**
 * The signing requests for settings and for a withdrawal, as cases of requests.json: name, signer, request, the
 * status of the answer and the codes of its reasons. `request` builds a request around documents.
 */
export async function deliveryRequests({ request, publisherRules }) {
  const live = { key: ['ed25519 live key 1'] };
  const all = { key: ['ed25519 live key 1'], backup_key: ['ed25519 backup key 1'], test_key: ['ed25519 test key 1'] };
  const settings = (documents, change = {}) => request(documents, { purpose: 'settings', info: {}, ...change });
  const withdraw = (documents, change = {}) => request(documents, { purpose: 'withdraw', info: {}, ...change });
  const good = text(settingsDocument());
  const testSettings = text(settingsDocument({ mode: 'test' }));
  const limits = (per_day, per_week, overlays_per_session) => text(settingsDocument({}, { limits: { per_day, per_week, overlays_per_session } }));
  const defaultsOff = text(settingsDocument({}, { quiet: { defaults: false, screens: [], words: [] } }));
  const ceilings = 'delivery:\n  max_per_day: 2\n  max_per_week: 5\n  max_overlays_per_session: 1\n';
  const notice = text(withdrawalNotice());
  const testNotice = text(withdrawalNotice({ mode: 'test' }));
  const stranger = { type: 'user', id: 'usr_01JE0000000000000000000020', email: 'ada@gmail.example', role: 'viewer' };
  // Renewals: the settings as they were signed, and the same with a later end
  const DAY = 86400;
  const before = text(settingsDocument({ not_after: NOW + 10 * DAY }));
  const after = text(settingsDocument({ not_after: NOW + 40 * DAY }));
  const by = (key, document = before, purpose = 'inapp-settings') => sign(key, purpose, document);
  const proof = { renews: { documents: [before], signatures: [[await by('ed25519 live key 1')]] } };
  const asked = (extra = '') => ({ ...live, settings: `mode: approval\n${extra}`, approve: 'pending' });
  const loose = (not_after) => text(settingsDocument({ not_after }, { limits: { per_day: 3, per_week: 5, overlays_per_session: 1 } }));
  const ended = text(settingsDocument({ not_after: NOW }));
  const testBefore = text(settingsDocument({ mode: 'test', not_after: NOW + 10 * DAY }));
  const testAfter = text(settingsDocument({ mode: 'test', not_after: NOW + 40 * DAY }));
  // Withdrawals: the message a notice takes away, as it was signed, and the signatures a withdrawal brings
  const v4 = text(message({ version: 4, not_after: NOW + 10 * DAY }));
  const v4B = text(message({ version: 4, variant: 'b', not_after: NOW + 10 * DAY }));
  const v4Ended = text(message({ version: 4, not_after: NOW - 200 * DAY }));
  const v4Endless = text(message({ version: 4 }));
  const v4Later = text(message({ version: 4, not_before: NOW + 5 * DAY, not_after: NOW + 10 * DAY }));
  const v4Test = text(message({ version: 4, mode: 'test', not_after: NOW + 10 * DAY }));
  const v4Other = text(message({ version: 4, org: 'org_other', not_after: NOW + 10 * DAY }));
  const v4Preview = text(message({ version: 4, preview: { device: 'pvd_01JE0000000000000000000060' }, not_after: NOW + 1800 }));
  const vMost = text(message({ version: 2147483646, not_after: NOW + 10 * DAY }));
  const other = text(message({ version: 4, message_id: 'iam_01JE0000000000000000000011', not_after: NOW + 10 * DAY }));
  const taken = (key, document = v4, purpose = 'inapp-message') => sign(key, purpose, document);
  const withdraws = async (document, signatures) => ({ withdraws: { documents: [document], signatures: [await Promise.all(signatures)] } });
  const shows = await withdraws(v4, [taken('ed25519 live key 1')]);
  const showsTest = await withdraws(v4Test, [taken('ed25519 test key 1', v4Test)]);
  const askedFor = (approve = 'pending') => ({ ...live, settings: 'mode: approval\napproval:\n  withdrawals: true\n', approve });
  const ID = request([notice]).id;
  const sixty = Array.from({ length: 60 }, (_, index) => `sgr_01JE00000000000000000001${String(index).padStart(2, '0')}`);
  return [
    // Settings: signed
    ['settings.signed', live, settings([good]), 'signed', []],
    ['settings.signed_with_the_backup_key_loaded', all, settings([good]), 'signed', []],
    ['settings.signed_for_test', all, settings([testSettings], { mode: 'test' }), 'signed', []],
    ['settings.signed_at_the_largest_limits_under_the_built_in_rules', live, settings([limits(50, 200, 5)]), 'signed', []],
    ['settings.signed_at_the_ceilings_of_the_settings_file', { ...live, settings: ceilings }, settings([limits(2, 5, 1)]), 'signed', []],
    ['settings.signed_quiet_defaults_off_where_the_settings_file_allows_it', { ...live, settings: 'delivery:\n  allow_quiet_defaults_off: true\n' }, settings([defaultsOff]), 'signed', []],
    ['settings.signed_web_domains_inside_the_rules', { ...live, settings: 'web:\n  domains: [payease.com, "*.payease.com"]\n  link_domains: []\n' }, settings([text(settingsDocument({}, { web_domains: ['payease.com', 'help.payease.com'] }))]), 'signed', []],
    ['settings.signed_web_domains_when_the_rules_list_none', live, settings([text(settingsDocument({}, { web_domains: ['payease.com'] }))]), 'signed', []],
    // 300 seconds are allowed for clocks that differ
    ['settings.signed_for_ninety_days', live, settings([text(settingsDocument({ not_after: NOW + 90 * 86400 + 300 }))]), 'signed', []],
    ['settings.signed_main_key_revoked_backup_takes_over', { ...all, revoked: ['ed25519 live key 1'] }, settings([good]), 'signed', []],
    // Settings: refused by the ceilings of the settings file
    ['settings.refused_more_a_day_than_the_ceiling', { ...live, settings: ceilings }, settings([limits(3, 5, 1)]), 'refused', ['limit_too_high']],
    ['settings.refused_more_a_week_than_the_ceiling', { ...live, settings: ceilings }, settings([limits(2, 6, 1)]), 'refused', ['limit_too_high']],
    ['settings.refused_more_in_a_session_than_the_ceiling', { ...live, settings: ceilings }, settings([limits(2, 5, 2)]), 'refused', ['limit_too_high']],
    ['settings.refused_every_limit_over_its_ceiling', { ...live, settings: ceilings }, settings([limits(3, 6, 2)]), 'refused', ['limit_too_high', 'limit_too_high', 'limit_too_high']],
    ['settings.refused_quiet_defaults_off_under_the_built_in_rules', live, settings([defaultsOff]), 'refused', ['quiet_defaults_required']],
    ['settings.refused_quiet_defaults_off_where_the_settings_file_says_false', { ...live, settings: 'delivery:\n  allow_quiet_defaults_off: false\n' }, settings([defaultsOff]), 'refused', ['quiet_defaults_required']],
    ['settings.refused_a_limit_and_the_quiet_defaults', { ...live, settings: ceilings }, settings([text(settingsDocument({}, { limits: { per_day: 3, per_week: 5, overlays_per_session: 1 }, quiet: { defaults: false, screens: [], words: [] } }))]), 'refused', ['limit_too_high', 'quiet_defaults_required']],
    ['settings.refused_a_web_domain_outside_the_rules', { ...live, settings: 'web:\n  domains: [payease.com]\n' }, settings([text(settingsDocument({}, { web_domains: ['payease.com', 'evil.example'] }))]), 'refused', ['domain_not_allowed']],
    // A wildcard covers the hosts under a name, not the name itself
    ['settings.refused_a_web_domain_a_wildcard_does_not_cover', { ...live, settings: 'web:\n  domains: ["*.payease.com"]\n  link_domains: []\n' }, settings([text(settingsDocument({}, { web_domains: ['payease.com'] }))]), 'refused', ['domain_not_allowed']],
    // Automatic mode checks no rule, and still keeps the ceilings
    ['settings.refused_over_a_ceiling_in_automatic_mode', { ...live, settings: `mode: automatic\n${ceilings}` }, settings([limits(3, 5, 1)]), 'refused', ['limit_too_high']],
    ['settings.refused_quiet_defaults_off_in_automatic_mode', { ...live, settings: 'mode: automatic\n' }, settings([defaultsOff]), 'refused', ['quiet_defaults_required']],
    ['settings.signed_in_automatic_mode_whatever_the_domains_and_the_end', { ...live, settings: 'mode: automatic\nweb:\n  domains: [payease.com]\n' }, settings([text(settingsDocument({ not_after: NOW + 365 * 86400 }, { web_domains: ['evil.example'] }))]), 'signed', []],
    // Settings: how long a signature is good for
    ['settings.refused_already_ended', live, settings([text(settingsDocument({ not_after: NOW }))]), 'refused', ['already_ended']],
    ['settings.refused_already_ended_in_automatic_mode', { ...live, settings: 'mode: automatic\n' }, settings([text(settingsDocument({ not_after: NOW - 1 }))]), 'refused', ['already_ended']],
    ['settings.refused_for_longer_than_ninety_days', live, settings([text(settingsDocument({ not_after: NOW + 90 * 86400 + 301 }))]), 'refused', ['window_too_long']],
    ['settings.refused_for_longer_than_max_days', { ...live, settings: 'limits:\n  max_days: 7\n' }, settings([good]), 'refused', ['window_too_long']],
    // Settings: the request and the document
    ['settings.refused_another_organisation_in_the_document', live, settings([text(settingsDocument({ org: 'org_other' }))]), 'refused', ['organization_mismatch']],
    ['settings.refused_test_settings_in_a_live_request', all, settings([testSettings]), 'refused', ['mode_mismatch']],
    ['settings.refused_two_documents', live, settings([good, text(settingsDocument({ version: 8 }))]), 'refused', ['invalid_request']],
    ['settings.refused_a_message_document', live, settings([text(message({ not_after: NOW + 30 * 86400 }))]), 'refused', ['unsupported_document']],
    ['settings.refused_a_document_with_another_key', live, settings([text({ ...settingsDocument(), apps: 'all' })]), 'refused', ['invalid_document']],
    ['settings.refused_a_limit_outside_its_range', live, settings([limits(51, 200, 5)]), 'refused', ['invalid_document']],
    ['settings.refused_without_an_end', live, settings([text(settingsDocument({ not_after: null }))]), 'refused', ['invalid_document']],
    ['settings.refused_not_canonical', live, settings([`${good} `]), 'refused', ['not_canonical']],
    ['settings.refused_publisher_not_allowed', { ...live, settings: publisherRules }, settings([good], { publisher: stranger }), 'refused', ['publisher_not_allowed']],
    ['settings.refused_no_test_key', live, settings([testSettings], { mode: 'test' }), 'refused', ['no_key_for_mode']],
    ['settings.refused_a_settings_document_where_a_message_belongs', live, request([good]), 'refused', ['unsupported_document']],
    // Settings: approval. Live settings wait for a person like a Live message; Test settings like a Test message
    ['settings.approval_live_settings_wait', { ...live, settings: 'mode: approval\n', approve: 'pending' }, settings([good]), 'held', []],
    ['settings.approval_approved', { ...live, settings: 'mode: approval\n', approve: 'approved' }, settings([good]), 'signed', []],
    ['settings.approval_refused', { ...live, settings: 'mode: approval\n', approve: 'refused' }, settings([good]), 'refused', ['refused_by_approver']],
    ['settings.approval_test_settings_do_not_wait', { ...all, settings: 'mode: approval\n', approve: 'pending' }, settings([testSettings], { mode: 'test' }), 'signed', []],
    ['settings.approval_test_settings_wait_when_test_messages_do', { ...all, settings: 'mode: approval\napproval:\n  test_messages: true\n', approve: 'pending' }, settings([testSettings], { mode: 'test' }), 'held', []],
    ['settings.approval_what_is_refused_never_reaches_a_person', { ...live, settings: 'mode: approval\n', approve: 'approved' }, settings([defaultsOff]), 'refused', ['quiet_defaults_required']],
    // Settings: a renewal of what was signed, with nothing changed but its end, doesn't wait
    ['settings.renewal_signed_without_waiting', asked(), settings([after], proof), 'signed', []],
    ['settings.renewal_nobody_is_asked', { ...asked(), approve: 'refused' }, settings([after], proof), 'signed', []],
    ['settings.renewal_of_test_settings_where_test_messages_wait', { ...all, settings: 'mode: approval\napproval:\n  test_messages: true\n', approve: 'pending' }, settings([testAfter], { mode: 'test', renews: { documents: [testBefore], signatures: [[await by('ed25519 test key 1', testBefore)]] } }), 'signed', []],
    ['settings.renewal_switched_off_waits', asked('approval:\n  renew_unchanged: false\n'), settings([after], proof), 'held', []],
    ['settings.renewal_with_another_limit_waits', asked(), settings([loose(NOW + 40 * DAY)], proof), 'held', []],
    ['settings.renewal_with_a_higher_version_waits', asked(), settings([text(settingsDocument({ not_after: NOW + 40 * DAY, version: 8 }))], proof), 'held', []],
    ['settings.renewal_with_quiet_words_changed_waits', asked(), settings([text(settingsDocument({ not_after: NOW + 40 * DAY }, { quiet: { defaults: true, screens: [], words: [] } }))], proof), 'held', []],
    ['settings.renewal_after_the_earlier_signature_ran_out_waits', asked(), settings([after], { renews: { documents: [ended], signatures: [[await by('ed25519 live key 1', ended)]] } }), 'held', []],
    ['settings.renewal_with_the_same_end_waits', asked(), settings([before], proof), 'held', []],
    ['settings.renewal_signed_as_a_message_waits', asked(), settings([after], { renews: { documents: [before], signatures: [[await by('ed25519 live key 1', before, 'inapp-message')]] } }), 'held', []],
    ['settings.renewal_signed_by_a_stranger_waits', asked(), settings([after], { renews: { documents: [before], signatures: [[await by('ed25519 live key 9')]] } }), 'held', []],
    ['settings.renewal_of_a_message_document_waits', asked(), settings([after], { renews: { documents: [text(message({ not_after: NOW + 10 * DAY }))], signatures: [[await by('ed25519 live key 1', text(message({ not_after: NOW + 10 * DAY })), 'inapp-message')]] } }), 'held', []],
    // The ceilings as they are now come first: what they refuse is refused, renewal or not
    ['settings.renewal_over_a_ceiling_set_since_is_refused', asked(ceilings), settings([loose(NOW + 40 * DAY)], { renews: { documents: [loose(NOW + 10 * DAY)], signatures: [[await by('ed25519 live key 1', loose(NOW + 10 * DAY))]] } }), 'refused', ['limit_too_high']],
    ['settings.renewal_for_too_long_is_refused_as_always', asked(), settings([text(settingsDocument({ not_after: NOW + 90 * DAY + 301 }))], proof), 'refused', ['window_too_long']],

    // Withdrawal: signed. Every one brings the message it takes away, as this signer signed it
    ['withdraw.signed', live, withdraw([notice], shows), 'signed', []],
    ['withdraw.signed_with_the_backup_key_loaded', all, withdraw([notice], shows), 'signed', []],
    ['withdraw.signed_for_test', all, withdraw([testNotice], { mode: 'test', ...showsTest }), 'signed', []],
    ['withdraw.signed_in_automatic_mode', { ...live, settings: 'mode: automatic\n' }, withdraw([notice], shows), 'signed', []],
    ['withdraw.signed_main_key_revoked_backup_takes_over', { ...all, revoked: ['ed25519 live key 1'] }, withdraw([notice], await withdraws(v4, [taken('ed25519 live key 1'), taken('ed25519 backup key 1')])), 'signed', []],
    // A withdrawal doesn't wait for a person unless the settings ask for it, and who may publish plays no part in it
    ['withdraw.signed_without_waiting_in_approval_mode', { ...live, settings: 'mode: approval\n', approve: 'pending' }, withdraw([notice], shows), 'signed', []],
    ['withdraw.signed_without_waiting_where_test_messages_wait', { ...all, settings: 'mode: approval\napproval:\n  test_messages: true\n', approve: 'refused' }, withdraw([testNotice], { mode: 'test', ...showsTest }), 'signed', []],
    ['withdraw.signed_whoever_asked', { ...live, settings: publisherRules }, withdraw([notice], { publisher: stranger, ...shows }), 'signed', []],
    ['withdraw.signed_through_the_largest_version', live, withdraw([text(withdrawalNotice({ through_version: 2147483646 }))], await withdraws(vMost, [taken('ed25519 live key 1', vMost)])), 'signed', []],
    ['withdraw.signed_through_an_earlier_version_than_the_one_shown', live, withdraw([text(withdrawalNotice({ through_version: 3 }))], shows), 'signed', []],
    ['withdraw.signed_through_the_first_version', live, withdraw([text(withdrawalNotice({ through_version: 1 }))], shows), 'signed', []],
    ['withdraw.signed_for_a_message_that_ended_long_ago', live, withdraw([notice], await withdraws(v4Ended, [taken('ed25519 live key 1', v4Ended)])), 'signed', []],
    ['withdraw.signed_for_a_message_signed_without_an_end', live, withdraw([notice], await withdraws(v4Endless, [taken('ed25519 live key 1', v4Endless)])), 'signed', []],
    ['withdraw.signed_for_a_message_that_has_not_started', live, withdraw([notice], await withdraws(v4Later, [taken('ed25519 live key 1', v4Later)])), 'signed', []],
    ['withdraw.signed_shown_by_one_variant', live, withdraw([notice], await withdraws(v4B, [taken('ed25519 live key 1', v4B)])), 'signed', []],
    ['withdraw.signed_shown_by_the_backup_keys_signature_alone', all, withdraw([notice], await withdraws(v4, [taken('ed25519 backup key 1')])), 'signed', []],
    ['withdraw.signed_one_signature_among_others_is_this_signers', live, withdraw([notice], await withdraws(v4, [taken('ed25519 live key 9'), { kid: KEYS['ed25519 live key 1'].publicKey.keyId, sig: 'A'.repeat(86) }, taken('ed25519 live key 1')])), 'signed', []],
    ['withdraw.signed_eight_signatures', live, withdraw([notice], await withdraws(v4, [...Array(7).fill(taken('ed25519 live key 9')), taken('ed25519 live key 1')])), 'signed', []],
    ['withdraw.signed_other_keys_of_withdraws_are_ignored', live, withdraw([notice], { withdraws: { documents: [v4], signatures: [[{ ...(await taken('ed25519 live key 1')), alg: 'ed25519' }]], note: 'kept for the record' } }), 'signed', []],
    ['withdraw.signed_p256_keys', { key: ['p256 live key 1'] }, withdraw([notice], await withdraws(v4, [taken('p256 live key 1')])), 'signed', []],
    ['withdraw.signed_renews_beside_it_is_ignored', live, withdraw([notice], { ...(await shows), renews: { documents: [v4], signatures: [[await taken('ed25519 live key 1')]] } }), 'signed', []],
    // Withdrawal: not shown to be a message this signer signed
    ['withdraw.refused_nothing_shown', live, withdraw([notice]), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_nothing_shown_in_automatic_mode', { ...live, settings: 'mode: automatic\n' }, withdraw([notice]), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_nothing_shown_in_approval_mode', { ...live, settings: 'mode: approval\n', approve: 'approved' }, withdraw([notice]), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_withdraws_null', live, withdraw([notice], { withdraws: null }), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_withdraws_that_is_a_text', live, withdraw([notice], { withdraws: 'yes' }), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_shown_under_renews_only', live, withdraw([notice], { renews: { documents: [v4], signatures: [[await taken('ed25519 live key 1')]] } }), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_a_later_version_than_the_one_shown', live, withdraw([text(withdrawalNotice({ through_version: 5 }))], shows), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_the_largest_version_for_a_message_at_version_four', live, withdraw([text(withdrawalNotice({ through_version: 2147483646 }))], shows), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_another_message_shown', live, withdraw([notice], await withdraws(other, [taken('ed25519 live key 1', other)])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_a_test_message_shown_for_a_live_notice', all, withdraw([notice], await withdraws(v4Test, [taken('ed25519 test key 1', v4Test)])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_a_live_message_shown_for_a_test_notice', all, withdraw([testNotice], { mode: 'test', ...(await shows) }), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_a_test_message_signed_by_the_live_key_shown', all, withdraw([notice], await withdraws(v4Test, [taken('ed25519 live key 1', v4Test)])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_another_organisations_message_shown', live, withdraw([notice], await withdraws(v4Other, [taken('ed25519 live key 1', v4Other)])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_a_preview_shown', live, withdraw([notice], await withdraws(v4Preview, [taken('ed25519 live key 1', v4Preview)])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_settings_shown', live, withdraw([notice], await withdraws(good, [taken('ed25519 live key 1', good, 'inapp-settings')])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_the_notice_itself_shown', live, withdraw([notice], await withdraws(notice, [taken('ed25519 live key 1', notice, 'withdrawal')])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_shown_text_not_canonical', live, withdraw([notice], await withdraws(`${v4} `, [taken('ed25519 live key 1', `${v4} `)])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_shown_text_that_is_a_number', live, withdraw([notice], { withdraws: { documents: [7], signatures: [[await taken('ed25519 live key 1')]] } }), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_signed_by_a_stranger', live, withdraw([notice], await withdraws(v4, [taken('ed25519 live key 9')])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_forged_signature', live, withdraw([notice], await withdraws(v4, [{ kid: KEYS['ed25519 live key 1'].publicKey.keyId, sig: 'A'.repeat(86) }])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_signature_of_another_document', live, withdraw([notice], await withdraws(v4, [taken('ed25519 live key 1', other)])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_signature_for_another_purpose', live, withdraw([notice], await withdraws(v4, [taken('ed25519 live key 1', v4, 'withdrawal')])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_signature_made_for_an_approval_token', live, withdraw([notice], await withdraws(v4, [taken('ed25519 live key 1', v4, 'approval')])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_signed_by_the_test_key', all, withdraw([notice], await withdraws(v4, [taken('ed25519 test key 1')])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_signed_by_a_revoked_key_alone', { ...all, revoked: ['ed25519 live key 1'] }, withdraw([notice], shows), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_signed_by_a_key_this_signer_no_longer_holds', { key: ['ed25519 live key 2'] }, withdraw([notice], shows), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_no_signatures', live, withdraw([notice], await withdraws(v4, [])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_signatures_missing', live, withdraw([notice], { withdraws: { documents: [v4] } }), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_nine_signatures', live, withdraw([notice], await withdraws(v4, [...Array(8).fill(taken('ed25519 live key 9')), taken('ed25519 live key 1')])), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_a_signature_without_a_key_id', live, withdraw([notice], { withdraws: { documents: [v4], signatures: [[{ sig: (await taken('ed25519 live key 1')).sig }]] } }), 'refused', ['withdrawal_not_proven']],
    ['withdraw.refused_two_documents_shown', live, withdraw([notice], { withdraws: { documents: [v4, v4B], signatures: [[await taken('ed25519 live key 1')], [await taken('ed25519 live key 1', v4B)]] } }), 'refused', ['withdrawal_not_proven']],
    // Withdrawal: so many an hour, counted apart from the other requests; 60 where the settings don't say
    ['withdraw.refused_too_many_withdrawals', { ...live, settings: 'limits:\n  withdrawals_per_hour: 1\n', earlier: ['sgr_01JE0000000000000000000031'] }, withdraw([notice], shows), 'refused', ['rate_limited']],
    ['withdraw.signed_two_within_a_limit_of_two', { ...live, settings: 'limits:\n  withdrawals_per_hour: 2\n', earlier: ['sgr_01JE0000000000000000000031'] }, withdraw([notice], shows), 'signed', []],
    ['withdraw.signed_the_same_withdrawal_offered_again_counts_once', { ...live, settings: 'limits:\n  withdrawals_per_hour: 1\n', earlier: [ID, ID] }, withdraw([notice], shows), 'signed', []],
    ['withdraw.signed_no_limit_where_the_settings_say_zero', { ...live, settings: 'limits:\n  withdrawals_per_hour: 0\n', earlier: sixty }, withdraw([notice], shows), 'signed', []],
    ['withdraw.signed_the_sixtieth_in_an_hour_under_the_built_in_rules', { ...live, earlier: sixty.slice(0, 59) }, withdraw([notice], shows), 'signed', []],
    ['withdraw.refused_the_sixty_first_in_an_hour_under_the_built_in_rules', { ...live, earlier: sixty }, withdraw([notice], shows), 'refused', ['rate_limited']],
    ['withdraw.refused_the_sixty_first_in_automatic_mode', { ...live, settings: 'mode: automatic\n', earlier: sixty }, withdraw([notice], shows), 'refused', ['rate_limited']],
    // Only a withdrawal that would be signed is counted
    ['withdraw.signed_a_withdrawal_that_is_refused_is_not_counted', { ...live, settings: 'limits:\n  withdrawals_per_hour: 1\n', earlier_documents: [[good]] }, withdraw([notice], shows), 'signed', []],
    // Withdrawal: waiting for a person, only where the settings ask for it
    ['withdraw.approval_waits_where_the_settings_ask', askedFor(), withdraw([notice], shows), 'held', []],
    ['withdraw.approval_approved', askedFor('approved'), withdraw([notice], shows), 'signed', []],
    ['withdraw.approval_refused_by_the_approver', askedFor('refused'), withdraw([notice], shows), 'refused', ['refused_by_approver']],
    ['withdraw.approval_switched_off_by_name_does_not_wait', { ...live, settings: 'mode: approval\napproval:\n  withdrawals: false\n', approve: 'pending' }, withdraw([notice], shows), 'signed', []],
    ['withdraw.approval_what_shows_nothing_never_reaches_a_person', askedFor('approved'), withdraw([notice]), 'refused', ['withdrawal_not_proven']],
    ['withdraw.approval_test_withdrawal_does_not_wait_unless_test_messages_do', { ...all, settings: 'mode: approval\napproval:\n  withdrawals: true\n', approve: 'pending' }, withdraw([testNotice], { mode: 'test', ...showsTest }), 'signed', []],
    ['withdraw.approval_test_withdrawal_waits_where_test_messages_wait', { ...all, settings: 'mode: approval\napproval:\n  withdrawals: true\n  test_messages: true\n', approve: 'pending' }, withdraw([testNotice], { mode: 'test', ...showsTest }), 'held', []],
    ['withdraw.approval_the_switch_plays_no_part_in_rules_mode', { ...live, settings: 'mode: rules\napproval:\n  withdrawals: true\n', approve: 'pending' }, withdraw([notice], shows), 'signed', []],
    // Withdrawal: refused
    ['withdraw.refused_request_too_old', { ...live, now: NOW + 1000 }, withdraw([notice], shows), 'refused', ['request_expired']],
    ['withdraw.refused_another_organisation_than_the_settings_name', { ...live, settings: 'organization: org_other\n' }, withdraw([notice], shows), 'refused', ['organization_mismatch']],
    ['withdraw.refused_live_request_on_a_test_connection', { ...all, modes: ['test'] }, withdraw([notice], shows), 'refused', ['mode_not_served']],
    ['withdraw.refused_too_many_requests', { ...live, settings: 'limits:\n  requests_per_hour: 1\n', earlier: ['sgr_01JE0000000000000000000031'] }, withdraw([notice], shows), 'refused', ['rate_limited']],
    ['withdraw.refused_no_test_key', live, withdraw([testNotice], { mode: 'test', ...showsTest }), 'refused', ['no_key_for_mode']],
    ['withdraw.refused_another_organisation_in_the_notice', live, withdraw([text(withdrawalNotice({ org: 'org_other' }))], shows), 'refused', ['organization_mismatch']],
    ['withdraw.refused_test_notice_in_a_live_request', all, withdraw([testNotice], shows), 'refused', ['mode_mismatch']],
    ['withdraw.refused_two_notices', live, withdraw([notice, text(withdrawalNotice({ through_version: 5 }))], shows), 'refused', ['invalid_request']],
    ['withdraw.refused_a_message_document', live, withdraw([text(message({ not_after: NOW + 30 * 86400 }))], shows), 'refused', ['unsupported_document']],
    ['withdraw.refused_a_version_of_zero', live, withdraw([text(withdrawalNotice({ through_version: 0 }))], shows), 'refused', ['invalid_document']],
    ['withdraw.refused_a_notice_with_another_key', live, withdraw([text({ ...withdrawalNotice(), reason: 'ended' })], shows), 'refused', ['invalid_document']],
    ['withdraw.refused_a_withdrawal_where_a_message_belongs', live, request([notice]), 'refused', ['unsupported_document']],
    // Settings where the file lists web domains: settings that name none would allow every domain
    ['settings.refused_every_web_domain_where_the_file_lists_them', { ...live, settings: 'web:\n  domains:\n    - payease.com\n' }, settings([good]), 'refused', ['domain_not_allowed']],
    ['settings.signed_no_web_domains_where_the_file_lists_them', { ...live, settings: 'web:\n  domains:\n    - payease.com\n' }, settings([text(settingsDocument({}, { web_domains: [] }))]), 'signed', []],
    ['settings.signed_every_web_domain_in_automatic_mode', { ...live, settings: 'mode: automatic\nweb:\n  domains:\n    - payease.com\n' }, settings([good]), 'signed', []],
    ['settings.signed_every_web_domain_where_the_file_lists_none', live, settings([good]), 'signed', []],
  ];
}

/** Manifests with withdrawals and signed settings, for the phone's life of verification.json. */
export async function deliveryManifests({ entryOf, v }) {
  // By this point of the story the main key is revoked: everything here is signed with the backup key
  const backup = ['ed25519 backup key 1'];
  const first = 'iam_01JE0000000000000000000041';
  const second = 'iam_01JE0000000000000000000042';
  const third = 'iam_01JE0000000000000000000043';
  const firstV5 = await entryOf(v(5, { message_id: first }), backup);
  const firstV6 = await entryOf(v(6, { message_id: first }), backup);
  const secondV3 = await entryOf(v(3, { message_id: second }), backup);
  const thirdV2 = await entryOf(v(2, { message_id: third }), backup);
  const thirdV3 = await entryOf(v(3, { message_id: third }), backup);
  const withdrawFirst = await signedWithdrawal(withdrawalNotice({ message_id: first, through_version: 5 }), backup);
  const settingsV7 = await signedSettings(settingsDocument({ not_after: NOW + 86400 }), backup);
  const settingsV6 = await signedSettings(settingsDocument({ version: 6, not_after: NOW + 86400 }, { limits: { per_day: 50, per_week: 200, overlays_per_session: 5 } }), backup);
  return [
    ['a_message_is_withdrawn', { withdrawals: [withdrawFirst], messages: [firstV5, secondV3] }, ['older_version', 'ok']],
    ['the_withdrawal_is_withheld_later', { messages: [firstV5, secondV3] }, ['older_version', 'ok']],
    ['a_version_signed_after_the_withdrawal', { withdrawals: [withdrawFirst], messages: [firstV6] }, ['ok']],
    // The key that signed it was revoked: the notice counts for nothing
    ['a_withdrawal_signed_with_the_revoked_key', { withdrawals: [await signedWithdrawal(withdrawalNotice({ message_id: second, through_version: 9 }), ['ed25519 live key 1'])], messages: [secondV3] }, ['ok']],
    ['a_withdrawal_signed_with_the_test_key', { withdrawals: [await signedWithdrawal(withdrawalNotice({ message_id: second, through_version: 9 }), ['ed25519 test key 1'])], messages: [secondV3] }, ['ok']],
    ['a_withdrawal_signed_as_a_message', { withdrawals: [await signed(withdrawalNotice({ message_id: second, through_version: 9 }), backup, 'inapp-message')], messages: [secondV3] }, ['ok']],
    // A message the phone never saw is withdrawn all the same
    ['a_withdrawal_for_a_message_never_seen', { withdrawals: [await signedWithdrawal(withdrawalNotice({ message_id: third, through_version: 2 }), backup)], messages: [thirdV2, thirdV3] }, ['older_version', 'ok']],
    // A notice for versions the phone is already past changes nothing
    ['a_withdrawal_for_versions_already_passed', { withdrawals: [await signedWithdrawal(withdrawalNotice({ message_id: first, through_version: 2 }), backup)], messages: [firstV6] }, ['ok']],
    ['signed_settings_arrive', { signed_settings: settingsV7, messages: [firstV6] }, ['ok']],
    ['older_signed_settings_come_back', { signed_settings: settingsV6, messages: [firstV6] }, ['ok']],
    ['the_signed_settings_are_withheld_later', { messages: [firstV6] }, ['ok']],
  ];
}

function settingsFile(examples) {
  const good = settingsDocument();
  const valid = [
    ['settings.smallest', good],
    ['settings.test', settingsDocument({ mode: 'test' })],
    ['settings.largest_limits_version_and_end', settingsDocument({ version: 2147483646, not_after: 253402300799 }, { limits: { per_day: 50, per_week: 200, overlays_per_session: 5 } })],
    ['settings.end_at_zero', settingsDocument({ not_after: 0 })],
    ['settings.quiet_defaults_off', settingsDocument({}, { quiet: { defaults: false, screens: [], words: [] } })],
    ['settings.quiet_screens_and_words', settingsDocument({}, { quiet: { defaults: true, screens: ['checkout', 'Transfer / confirm', 'écran de paiement', 'x'.repeat(100)], words: ['cvv', 'mot de passe', 'şifre', 'w'.repeat(40)] } })],
    ['settings.two_hundred_screens_and_fifty_words', settingsDocument({}, { quiet: { defaults: true, screens: Array.from({ length: 200 }, (_, index) => `screen_${index}`), words: Array.from({ length: 50 }, (_, index) => `word${index}`) } })],
    // A length is counted in code points
    ['settings.a_screen_of_a_hundred_code_points', settingsDocument({}, { quiet: { defaults: true, screens: [String.fromCodePoint(0x1f600).repeat(100)], words: [String.fromCodePoint(0x1f600).repeat(40)] } })],
    ['settings.the_same_screen_twice', settingsDocument({}, { quiet: { defaults: true, screens: ['checkout', 'checkout'], words: [] } })],
    ['settings.no_web_domains', settingsDocument({}, { web_domains: [] })],
    ['settings.web_domains', settingsDocument({}, { web_domains: ['payease.com', 'help.payease.com', 'xn--bcher-kva.example'] })],
    ['settings.two_hundred_web_domains', settingsDocument({}, { web_domains: Array.from({ length: 200 }, (_, index) => `h${index}.payease.com`) })],
  ].map(([name, document]) => {
    const canonical = text(document);
    expectEqual(core.readSettingsDocument(canonical).ok, true, `settings document ${name}`);
    return { name, text: canonical, sha256: sha256hex(utf8(canonical)) };
  });
  const quiet = (change) => ({ quiet: { defaults: true, screens: [], words: [], ...change } });
  const limits = (change) => ({ limits: { per_day: 1, per_week: 3, overlays_per_session: 1, ...change } });
  const invalid = [
    ['not_canonical_spaces', JSON.stringify(good, null, 1), { code: 'not_canonical', detail: 'unexpected_character' }],
    ['not_canonical_key_order', JSON.stringify(good), { code: 'not_canonical', detail: 'unsorted_keys' }],
    ['an_array', '[]', { code: 'invalid_document', path: '' }],
    ['version_two_of_the_format', text(settingsDocument({ v: 2 })), { code: 'unsupported_document', path: '/v' }],
    ['a_message_document', text(message()), { code: 'unsupported_document', path: '/type' }],
    ['a_withdrawal_notice', text(withdrawalNotice()), { code: 'unsupported_document', path: '/type' }],
    ['a_key_missing', text(drop(good, 'not_after')), { code: 'invalid_document', path: '' }],
    ['a_key_too_many', text({ ...good, apps: 'all' }), { code: 'invalid_document', path: '' }],
    ['org_not_an_id', text(settingsDocument({ org: 'org 1' })), { code: 'invalid_document', path: '/org' }],
    ['mode_unknown', text(settingsDocument({ mode: 'staging' })), { code: 'invalid_document', path: '/mode' }],
    ['version_zero', text(settingsDocument({ version: 0 })), { code: 'invalid_document', path: '/version' }],
    ['version_too_large', text(settingsDocument({ version: 2147483647 })), { code: 'invalid_document', path: '/version' }],
    ['version_not_whole', text(settingsDocument({ version: 1.5 })), { code: 'invalid_document', path: '/version' }],
    ['version_as_text', text(settingsDocument({ version: '7' })), { code: 'invalid_document', path: '/version' }],
    ['no_end', text(settingsDocument({ not_after: null })), { code: 'invalid_document', path: '/not_after' }],
    ['end_negative', text(settingsDocument({ not_after: -1 })), { code: 'invalid_document', path: '/not_after' }],
    ['end_too_large', text(settingsDocument({ not_after: 253402300800 })), { code: 'invalid_document', path: '/not_after' }],
    ['settings_not_an_object', text(settingsDocument({ settings: [] })), { code: 'invalid_document', path: '/settings' }],
    ['settings_with_another_key', text(settingsDocument({}, { text_scale: 2 })), { code: 'invalid_document', path: '/settings' }],
    ['settings_without_web_domains', text(settingsDocument({ settings: drop(good.settings, 'web_domains') })), { code: 'invalid_document', path: '/settings' }],
    ['limits_not_an_object', text(settingsDocument({}, { limits: null })), { code: 'invalid_document', path: '/settings/limits' }],
    ['limits_with_another_key', text(settingsDocument({}, limits({ per_month: 9 }))), { code: 'invalid_document', path: '/settings/limits' }],
    ['limits_with_a_key_missing', text(settingsDocument({}, { limits: { per_day: 1, per_week: 3 } })), { code: 'invalid_document', path: '/settings/limits' }],
    ['per_day_zero', text(settingsDocument({}, limits({ per_day: 0 }))), { code: 'invalid_document', path: '/settings/limits/per_day' }],
    ['per_day_fifty_one', text(settingsDocument({}, limits({ per_day: 51 }))), { code: 'invalid_document', path: '/settings/limits/per_day' }],
    ['per_day_as_text', text(settingsDocument({}, limits({ per_day: '1' }))), { code: 'invalid_document', path: '/settings/limits/per_day' }],
    ['per_week_two_hundred_and_one', text(settingsDocument({}, limits({ per_week: 201 }))), { code: 'invalid_document', path: '/settings/limits/per_week' }],
    ['per_week_not_whole', text(settingsDocument({}, limits({ per_week: 2.5 }))), { code: 'invalid_document', path: '/settings/limits/per_week' }],
    ['overlays_per_session_six', text(settingsDocument({}, limits({ overlays_per_session: 6 }))), { code: 'invalid_document', path: '/settings/limits/overlays_per_session' }],
    ['overlays_per_session_zero', text(settingsDocument({}, limits({ overlays_per_session: 0 }))), { code: 'invalid_document', path: '/settings/limits/overlays_per_session' }],
    ['quiet_not_an_object', text(settingsDocument({}, { quiet: true })), { code: 'invalid_document', path: '/settings/quiet' }],
    ['quiet_with_another_key', text(settingsDocument({}, quiet({ paths: [] }))), { code: 'invalid_document', path: '/settings/quiet' }],
    ['quiet_defaults_as_text', text(settingsDocument({}, quiet({ defaults: 'true' }))), { code: 'invalid_document', path: '/settings/quiet/defaults' }],
    ['quiet_defaults_null', text(settingsDocument({}, quiet({ defaults: null }))), { code: 'invalid_document', path: '/settings/quiet/defaults' }],
    ['quiet_screens_not_a_list', text(settingsDocument({}, quiet({ screens: 'checkout' }))), { code: 'invalid_document', path: '/settings/quiet/screens' }],
    ['two_hundred_and_one_quiet_screens', text(settingsDocument({}, quiet({ screens: Array.from({ length: 201 }, (_, index) => `s${index}`) }))), { code: 'invalid_document', path: '/settings/quiet/screens' }],
    ['a_quiet_screen_that_is_empty', text(settingsDocument({}, quiet({ screens: ['checkout', ''] }))), { code: 'invalid_document', path: '/settings/quiet/screens/1' }],
    ['a_quiet_screen_of_a_hundred_and_one_characters', text(settingsDocument({}, quiet({ screens: ['x'.repeat(101)] }))), { code: 'invalid_document', path: '/settings/quiet/screens/0' }],
    ['a_quiet_screen_of_a_hundred_and_one_code_points', text(settingsDocument({}, quiet({ screens: [String.fromCodePoint(0x1f600).repeat(101)] }))), { code: 'invalid_document', path: '/settings/quiet/screens/0' }],
    ['a_quiet_screen_with_a_line_break', text(settingsDocument({}, quiet({ screens: ['check\nout'] }))), { code: 'invalid_document', path: '/settings/quiet/screens/0' }],
    ['a_quiet_screen_that_is_a_number', text(settingsDocument({}, quiet({ screens: [7] }))), { code: 'invalid_document', path: '/settings/quiet/screens/0' }],
    ['quiet_words_not_a_list', text(settingsDocument({}, quiet({ words: null }))), { code: 'invalid_document', path: '/settings/quiet/words' }],
    ['fifty_one_quiet_words', text(settingsDocument({}, quiet({ words: Array.from({ length: 51 }, (_, index) => `w${index}`) }))), { code: 'invalid_document', path: '/settings/quiet/words' }],
    ['a_quiet_word_with_a_capital', text(settingsDocument({}, quiet({ words: ['cvv', 'Pin'] }))), { code: 'invalid_document', path: '/settings/quiet/words/1' }],
    ['a_quiet_word_of_forty_one_characters', text(settingsDocument({}, quiet({ words: ['w'.repeat(41)] }))), { code: 'invalid_document', path: '/settings/quiet/words/0' }],
    ['a_quiet_word_that_is_empty', text(settingsDocument({}, quiet({ words: [''] }))), { code: 'invalid_document', path: '/settings/quiet/words/0' }],
    ['a_quiet_word_with_a_tab', text(settingsDocument({}, quiet({ words: ['pin\tcode'] }))), { code: 'invalid_document', path: '/settings/quiet/words/0' }],
    ['web_domains_as_text', text(settingsDocument({}, { web_domains: 'payease.com' })), { code: 'invalid_document', path: '/settings/web_domains' }],
    ['two_hundred_and_one_web_domains', text(settingsDocument({}, { web_domains: Array.from({ length: 201 }, (_, index) => `h${index}.payease.com`) })), { code: 'invalid_document', path: '/settings/web_domains' }],
    ['a_web_domain_in_capitals', text(settingsDocument({}, { web_domains: ['PayEase.com'] })), { code: 'invalid_document', path: '/settings/web_domains/0' }],
    ['a_web_domain_with_a_wildcard', text(settingsDocument({}, { web_domains: ['*.payease.com'] })), { code: 'invalid_document', path: '/settings/web_domains/0' }],
    ['a_web_domain_that_is_an_address', text(settingsDocument({}, { web_domains: ['payease.com', 'https://payease.com'] })), { code: 'invalid_document', path: '/settings/web_domains/1' }],
    ['a_web_domain_of_one_label', text(settingsDocument({}, { web_domains: ['localhost'] })), { code: 'invalid_document', path: '/settings/web_domains/0' }],
    ['a_web_domain_not_in_punycode', text(settingsDocument({}, { web_domains: ['bücher.example'] })), { code: 'invalid_document', path: '/settings/web_domains/0' }],
  ].map(([name, canonical, problem]) => {
    const read = core.readSettingsDocument(canonical);
    expectEqual(read.ok ? 'accepted' : read.problem, problem, `invalid settings document ${name}`);
    return { name, text: canonical, problem };
  });
  return { valid, invalid, ...examples };
}

async function settingsOnThePhone() {
  const liveKeys = ['ed25519 live key 1', 'ed25519 backup key 1', 'ed25519 test key 1'];
  const live = { keys: liveKeys, mode: 'live' };
  const test = { keys: liveKeys, mode: 'test' };
  const good = await signedSettings(settingsDocument({}, { web_domains: ['payease.com', 'help.payease.com'] }));
  const v8 = await signedSettings(settingsDocument({ version: 8 }, { limits: { per_day: 2, per_week: 5, overlays_per_session: 1 }, quiet: { defaults: true, screens: ['checkout', 'transfer'], words: ['cvv'] } }));
  const defaultsOff = await signedSettings(settingsDocument({}, { quiet: { defaults: false, screens: [], words: ['cvv'] } }));
  const ended = await signedSettings(settingsDocument({ not_after: NOW - 10 }, { web_domains: ['payease.com', 'help.payease.com'] }));
  const endedNoList = await signedSettings(settingsDocument({ not_after: NOW - 10 }));
  const mainOnly = await signedSettings(settingsDocument(), ['ed25519 live key 1']);
  const loose = { limits: { per_day: 50, per_week: 200, overlays_per_session: 5 }, quiet_screens: ['home'], quiet_words: ['promo'], web_domains: ['payease.com', 'evil.example'] };
  const none = { limits: null, quiet_screens: [], quiet_words: [], web_domains: null };
  const strangers = [];
  for (let i = 0; i < 8; i += 1) strangers.push(await sign('ed25519 live key 9', 'inapp-settings', good.signed));
  const cases = [
    // The signed settings are used whole; nothing unsigned is
    ['accepted.first_settings', live, {}, NOW, good, loose, 'ok', 'signed'],
    ['accepted.quiet_defaults_off', live, {}, NOW, defaultsOff, loose, 'ok', 'signed'],
    ['accepted.the_same_version_again', live, { versions: { '~settings': 7 }, held: good }, NOW, good, loose, 'ok', 'signed'],
    ['accepted.a_newer_version', live, { versions: { '~settings': 7 }, held: good }, NOW, v8, loose, 'ok', 'signed'],
    ['accepted.one_second_before_the_end', live, {}, NOW - 11, ended, none, 'ok', 'signed'],
    ['accepted.main_key_revoked_backup_signature_counts', live, { revoked: ['ed25519 live key 1'] }, NOW, good, none, 'ok', 'signed'],
    ['accepted.test_settings_in_a_test_app', test, {}, NOW, await signedSettings(settingsDocument({ mode: 'test' }), ['ed25519 test key 1']), none, 'ok', 'signed'],
    ['accepted.p256', { keys: ['p256 live key 1', 'p256 backup key 1'], mode: 'live' }, {}, NOW, await signedSettings(settingsDocument(), ['p256 live key 1']), none, 'ok', 'signed'],
    ['accepted.signature_is_the_eighth', live, {}, NOW, { signed: good.signed, signatures: [...strangers.slice(0, 7), good.signatures[0]] }, none, 'ok', 'signed'],
    // Not accepted, and the settings the app holds stay in force
    ['kept.an_older_version', live, { versions: { '~settings': 8 }, held: v8 }, NOW, good, loose, 'older_version', 'signed'],
    ['kept.nothing_signed_arrives', live, { versions: { '~settings': 7 }, held: good }, NOW, null, loose, null, 'signed'],
    ['kept.the_text_was_changed', live, { versions: { '~settings': 7 }, held: good }, NOW, { ...v8, signed: v8.signed.replace('"per_day":2', '"per_day":9') }, loose, 'bad_signature', 'signed'],
    // The app held signed settings before and holds no valid ones now: the lowest limits, the built-in quiet
    // words, and the web domains only where the unsigned list narrows the last signed one
    ['floor.the_held_settings_ended', live, { versions: { '~settings': 7 }, held: ended }, NOW, null, loose, null, 'floor'],
    ['floor.the_held_settings_end_this_second', live, { versions: { '~settings': 7 }, held: ended }, NOW - 10, null, loose, null, 'floor'],
    ['floor.the_held_settings_ended_and_no_unsigned_list', live, { versions: { '~settings': 7 }, held: ended }, NOW, null, none, null, 'floor'],
    ['floor.the_held_settings_ended_and_had_no_list', live, { versions: { '~settings': 7 }, held: endedNoList }, NOW, null, loose, null, 'floor'],
    ['floor.ended_settings_arrive_again', live, { versions: { '~settings': 7 }, held: ended }, NOW, ended, loose, 'expired', 'floor'],
    ['floor.the_key_of_the_held_settings_was_revoked_since', live, { versions: { '~settings': 7 }, held: mainOnly, revoked: ['ed25519 live key 1'] }, NOW, null, loose, null, 'floor'],
    ['floor.a_version_was_seen_and_nothing_is_held', live, { versions: { '~settings': 7 } }, NOW, null, loose, null, 'floor'],
    ['floor.a_version_was_seen_and_an_older_one_arrives', live, { versions: { '~settings': 8 } }, NOW, good, loose, 'older_version', 'floor'],
    // The app has never held signed settings: the unsigned ones, with the built-in quiet words on and the limits capped
    ['unsigned.nothing_signed_ever', live, {}, NOW, null, loose, null, 'unsigned'],
    ['unsigned.limits_over_the_caps', live, {}, NOW, null, { ...loose, limits: { per_day: 80, per_week: 500, overlays_per_session: 10 } }, null, 'unsigned'],
    ['unsigned.limits_of_zero', live, {}, NOW, null, { ...none, limits: { per_day: 0, per_week: 0, overlays_per_session: 0 } }, null, 'unsigned'],
    ['unsigned.no_limits_given', live, {}, NOW, null, none, null, 'unsigned'],
    ['unsigned.first_settings_already_ended', live, {}, NOW, ended, loose, 'expired', 'unsigned'],
    ['unsigned.signed_for_another_purpose', live, {}, NOW, await signed(good.signed, ['ed25519 live key 1'], 'inapp-message'), loose, 'bad_signature', 'unsigned'],
    ['unsigned.signed_as_a_withdrawal', live, {}, NOW, await signed(good.signed, ['ed25519 live key 1'], 'withdrawal'), loose, 'bad_signature', 'unsigned'],
    ['unsigned.signed_by_a_stranger', live, {}, NOW, await signedSettings(settingsDocument(), ['ed25519 live key 9']), loose, 'unknown_key', 'unsigned'],
    ['unsigned.signature_is_the_ninth', live, {}, NOW, { signed: good.signed, signatures: [...strangers, good.signatures[0]] }, loose, 'unknown_key', 'unsigned'],
    ['unsigned.signed_only_by_a_revoked_key', live, { revoked: ['ed25519 live key 1'] }, NOW, mainOnly, loose, 'key_revoked', 'unsigned'],
    ['unsigned.signed_by_the_test_key_in_a_live_app', live, {}, NOW, await signedSettings(settingsDocument(), ['ed25519 test key 1']), loose, 'wrong_mode', 'unsigned'],
    ['unsigned.test_settings_signed_by_the_live_key_in_a_live_app', live, {}, NOW, await signedSettings(settingsDocument({ mode: 'test' }), ['ed25519 live key 1']), loose, 'wrong_mode', 'unsigned'],
    ['unsigned.live_settings_in_a_test_app', test, {}, NOW, good, loose, 'wrong_mode', 'unsigned'],
    ['unsigned.live_settings_signed_by_the_test_key_in_a_test_app', test, {}, NOW, await signedSettings(settingsDocument(), ['ed25519 test key 1']), loose, 'wrong_mode', 'unsigned'],
    ['unsigned.a_document_with_another_key', live, {}, NOW, await signedSettings({ ...settingsDocument(), apps: 'all' }), loose, 'malformed', 'unsigned'],
    ['unsigned.a_limit_outside_its_range', live, {}, NOW, await signedSettings(settingsDocument({}, { limits: { per_day: 51, per_week: 200, overlays_per_session: 5 } })), loose, 'malformed', 'unsigned'],
    ['unsigned.a_message_document_signed_as_settings', live, {}, NOW, await signedSettings(message()), loose, 'malformed', 'unsigned'],
    ['unsigned.signatures_not_a_list', live, {}, NOW, { signed: good.signed, signatures: null }, loose, 'malformed', 'unsigned'],
  ];
  const out = [];
  for (const [name, who, start, now, arrives, unsigned, expected, source] of cases) {
    const state = core.newAppState();
    for (const key of start.revoked ?? []) state.revoked.add(KEYS[key].publicKey.keyId);
    for (const [id, version] of Object.entries(start.versions ?? {})) state.versions.set(id, version);
    state.settings = start.held ?? null;
    const before = { revoked_key_ids: [...state.revoked], versions: Object.fromEntries(state.versions), held: state.settings };
    const app = { keys: core.trustedKeys(publicTexts(who.keys)), mode: who.mode, platform: 'android', identifier: 'com.payease.app' };
    const result = arrives === null ? null : core.acceptSettings(arrives, app, state, now);
    expectEqual(result === null ? null : result.ok ? 'ok' : result.failure, expected, `settings ${name}`);
    const inForce = core.settingsInForce(unsigned, app, state, now);
    expectEqual(inForce.source, source, `settings ${name}: in force`);
    // Taking the settings in through a manifest gives the same state
    const again = core.newAppState();
    for (const key of start.revoked ?? []) again.revoked.add(KEYS[key].publicKey.keyId);
    for (const [id, version] of Object.entries(start.versions ?? {})) again.versions.set(id, version);
    again.settings = start.held ?? null;
    core.verifyManifest({ signed_settings: arrives, messages: [] }, app, again, now);
    expectEqual([Object.fromEntries(again.versions), again.settings], [Object.fromEntries(state.versions), state.settings], `settings ${name}: through a manifest`);
    out.push({
      name,
      app: { signing_keys: publicTexts(who.keys), mode: who.mode },
      state: before,
      now,
      signed_settings: arrives,
      unsigned,
      result: result === null ? null : result.ok ? { ok: true, key_id: result.keyId, version: result.document.version } : { ok: false, failure: result.failure },
      in_force: inForce,
      state_after: { versions: Object.fromEntries(state.versions), held: state.settings },
    });
  }
  const find = (name) => out.find((item) => item.name === name);
  expectEqual(find('accepted.first_settings').in_force, { source: 'signed', limits: { overlays_per_session: 1, per_day: 1, per_week: 3 }, quiet_defaults: true, quiet_screens: ['checkout'], quiet_words: [], web_domains: ['payease.com', 'help.payease.com'] }, 'signed settings replace the unsigned ones');
  expectEqual(find('accepted.quiet_defaults_off').in_force.quiet_defaults, false, 'signed settings may turn the built-in quiet words off');
  expectEqual(find('kept.an_older_version').in_force.limits, { overlays_per_session: 1, per_day: 2, per_week: 5 }, 'an older version changes nothing');
  expectEqual(find('floor.the_held_settings_ended').in_force, { source: 'floor', limits: { per_day: 1, per_week: 3, overlays_per_session: 1 }, quiet_defaults: true, quiet_screens: ['home'], quiet_words: ['promo'], web_domains: ['payease.com'] }, 'the floor');
  expectEqual(find('floor.the_held_settings_ended_and_no_unsigned_list').in_force.web_domains, ['payease.com', 'help.payease.com'], 'the last signed list still narrows');
  expectEqual(find('floor.the_held_settings_ended_and_had_no_list').in_force.web_domains, ['payease.com', 'evil.example'], 'no signed list to narrow');
  expectEqual(find('unsigned.limits_over_the_caps').in_force.limits, { per_day: 50, per_week: 200, overlays_per_session: 5 }, 'unsigned limits are capped');
  expectEqual(find('unsigned.limits_of_zero').in_force.limits, { per_day: 1, per_week: 1, overlays_per_session: 1 }, 'an unsigned limit is at least one');
  expectEqual(find('unsigned.no_limits_given').in_force.limits, { per_day: 1, per_week: 3, overlays_per_session: 1 }, 'no unsigned limits');
  expectEqual(find('unsigned.nothing_signed_ever').in_force.quiet_defaults, true, 'unsigned settings never turn the built-in quiet words off');

  const messageLimits = [
    [null, 3, 3],
    [1, 3, 1],
    [3, 3, 3],
    [10, 3, 3],
    [0, 3, 3],
    [-1, 3, 3],
    [50, 50, 50],
  ].map(([own, organisation, limit]) => {
    expectEqual(core.messageLimit(own, organisation), limit, `message limit ${own} under ${organisation}`);
    return { own, organisation, limit };
  });
  return { cases: out, messageLimits, example: good };
}

async function withdrawalsFile() {
  const good = text(withdrawalNotice());
  expectEqual(core.writeWithdrawalNotice(ORG, 'live', MESSAGE, 4, NOW - 60), good, 'the withdrawal notice writer');
  const notices = [
    ['good', good, null],
    ['test', text(withdrawalNotice({ mode: 'test' })), null],
    ['largest_version_and_time', text(withdrawalNotice({ through_version: 2147483646, issued_at: 253402300799 })), null],
    ['not_canonical', `${good}\n`, { code: 'not_canonical', detail: 'unexpected_character' }],
    ['not_canonical_key_order', JSON.stringify(withdrawalNotice()), { code: 'not_canonical', detail: 'unsorted_keys' }],
    ['version_two_of_the_format', text(withdrawalNotice({ v: 2 })), { code: 'unsupported_document', path: '/v' }],
    ['a_message_document', text(message()), { code: 'unsupported_document', path: '/type' }],
    ['a_revocation_notice', core.writeRevocationNotice(ORG, KEYS['ed25519 live key 1'].publicKey.keyId, NOW), { code: 'unsupported_document', path: '/type' }],
    ['with_a_reason', text({ ...withdrawalNotice(), reason: 'ended' }), { code: 'invalid_document', path: '' }],
    ['without_a_mode', text(drop(withdrawalNotice(), 'mode')), { code: 'invalid_document', path: '' }],
    ['org_not_an_id', text(withdrawalNotice({ org: 'org 1' })), { code: 'invalid_document', path: '/org' }],
    ['mode_unknown', text(withdrawalNotice({ mode: 'all' })), { code: 'invalid_document', path: '/mode' }],
    ['message_id_empty', text(withdrawalNotice({ message_id: '' })), { code: 'invalid_document', path: '/message_id' }],
    ['message_id_with_a_tilde', text(withdrawalNotice({ message_id: '~settings' })), { code: 'invalid_document', path: '/message_id' }],
    ['version_zero', text(withdrawalNotice({ through_version: 0 })), { code: 'invalid_document', path: '/through_version' }],
    ['version_too_large', text(withdrawalNotice({ through_version: 2147483647 })), { code: 'invalid_document', path: '/through_version' }],
    ['version_not_whole', text(withdrawalNotice({ through_version: 4.5 })), { code: 'invalid_document', path: '/through_version' }],
    ['version_as_text', text(withdrawalNotice({ through_version: '4' })), { code: 'invalid_document', path: '/through_version' }],
    ['issued_at_negative', text(withdrawalNotice({ issued_at: -1 })), { code: 'invalid_document', path: '/issued_at' }],
    ['issued_at_as_text', text(withdrawalNotice({ issued_at: '2026-12-01T08:00:00Z' })), { code: 'invalid_document', path: '/issued_at' }],
  ].map(([name, canonical, problem]) => {
    const read = core.readWithdrawalNotice(canonical);
    expectEqual(read.ok ? null : read.problem, problem, `withdrawal notice ${name}`);
    return { name, text: canonical, problem };
  });

  const liveKeys = ['ed25519 live key 1', 'ed25519 backup key 1', 'ed25519 test key 1'];
  const live = { keys: liveKeys, mode: 'live' };
  const test = { keys: liveKeys, mode: 'test' };
  const example = await signedWithdrawal(withdrawalNotice());
  const strangers = [];
  for (let i = 0; i < 8; i += 1) strangers.push(await sign('ed25519 live key 9', 'withdrawal', example.signed));
  const accept = [];
  for (const [name, who, start, notice, expected] of [
    ['good', live, {}, example, 5],
    ['a_version_at_the_one_withdrawn_was_seen', live, { versions: { [MESSAGE]: 4 } }, example, 5],
    ['an_older_version_was_seen', live, { versions: { [MESSAGE]: 2 } }, example, 5],
    ['the_next_version_was_seen', live, { versions: { [MESSAGE]: 5 } }, example, 5],
    ['a_much_later_version_was_seen', live, { versions: { [MESSAGE]: 9 } }, example, 9],
    ['other_messages_are_left_alone', live, { versions: { iam_other: 2 } }, example, 5],
    ['signed_by_the_main_key_only', live, {}, await signedWithdrawal(withdrawalNotice(), ['ed25519 live key 1']), 5],
    ['signed_by_the_backup_key_only', live, {}, await signedWithdrawal(withdrawalNotice(), ['ed25519 backup key 1']), 5],
    ['main_key_revoked_backup_signature_counts', live, { revoked: ['ed25519 live key 1'] }, example, 5],
    ['test_notice_in_a_test_app', test, {}, await signedWithdrawal(withdrawalNotice({ mode: 'test' }), ['ed25519 test key 1']), 5],
    ['p256', { keys: ['p256 live key 1', 'p256 backup key 1'], mode: 'live' }, {}, await signedWithdrawal(withdrawalNotice(), ['p256 live key 1']), 5],
    ['through_the_largest_version', live, {}, await signedWithdrawal(withdrawalNotice({ through_version: 2147483646 })), 2147483647],
    ['signature_is_the_eighth', live, {}, { signed: example.signed, signatures: [...strangers.slice(0, 7), example.signatures[0]] }, 5],
    // No effect: the notice is ignored and nothing is remembered
    ['signature_is_the_ninth', live, {}, { signed: example.signed, signatures: [...strangers, example.signatures[0]] }, null],
    ['signed_by_a_stranger', live, {}, await signedWithdrawal(withdrawalNotice(), ['ed25519 live key 9']), null],
    ['signed_only_by_a_revoked_key', live, { revoked: ['ed25519 live key 1'] }, await signedWithdrawal(withdrawalNotice(), ['ed25519 live key 1']), null],
    ['signed_by_the_test_key_in_a_live_app', live, {}, await signedWithdrawal(withdrawalNotice(), ['ed25519 test key 1']), null],
    ['test_notice_signed_by_the_live_key_in_a_live_app', live, {}, await signedWithdrawal(withdrawalNotice({ mode: 'test' }), ['ed25519 live key 1']), null],
    ['live_notice_in_a_test_app', test, {}, example, null],
    ['live_notice_signed_by_the_test_key_in_a_test_app', test, {}, await signedWithdrawal(withdrawalNotice(), ['ed25519 test key 1']), null],
    ['signed_as_a_message', live, {}, await signed(example.signed, ['ed25519 live key 1'], 'inapp-message'), null],
    ['signed_as_a_revocation', live, {}, await signed(example.signed, ['ed25519 backup key 1'], 'revocation'), null],
    ['signed_as_settings', live, {}, await signed(example.signed, ['ed25519 live key 1'], 'inapp-settings'), null],
    ['notice_changed', live, {}, { ...example, signed: example.signed.replace('"through_version":4', '"through_version":9') }, null],
    ['a_notice_with_another_key_in_it', live, {}, await signedWithdrawal({ ...withdrawalNotice(), reason: 'ended' }), null],
    ['a_notice_of_a_later_version', live, {}, await signedWithdrawal(withdrawalNotice({ v: 2 })), null],
    ['a_message_document_signed_as_a_withdrawal', live, {}, await signedWithdrawal(message()), null],
    ['signatures_not_a_list', live, {}, { signed: example.signed, signatures: null }, null],
  ]) {
    const state = core.newAppState();
    for (const key of start.revoked ?? []) state.revoked.add(KEYS[key].publicKey.keyId);
    for (const [id, version] of Object.entries(start.versions ?? {})) state.versions.set(id, version);
    const before = { revoked_key_ids: [...state.revoked], versions: Object.fromEntries(state.versions) };
    const app = { keys: core.trustedKeys(publicTexts(who.keys)), mode: who.mode, platform: 'android', identifier: 'com.payease.app' };
    const withdrawn = core.acceptWithdrawal(notice, app, state);
    expectEqual(state.versions.get(MESSAGE) ?? null, expected, `withdrawal ${name}`);
    expectEqual(withdrawn !== null, expected !== null, `withdrawal ${name}: effect`);
    accept.push({ name, app: { signing_keys: publicTexts(who.keys), mode: who.mode }, state: before, notice, withdrawn, versions_after: Object.fromEntries(state.versions) });
  }

  // What a withdrawal does to the messages that follow it: a version it covers is never shown again, a later one is
  const after = [];
  const app = { keys: core.trustedKeys(publicTexts(liveKeys)), mode: 'live', platform: 'android', identifier: 'com.payease.app' };
  const entry = async (document) => {
    const canonical = text(document);
    return { id: document.message_id, version: document.version, variant: document.variant, signed: canonical, signatures: [await sign('ed25519 live key 1', 'inapp-message', canonical)] };
  };
  const DEVICE = 'pvd_01JE0000000000000000000060';
  for (const [name, document, options, expected] of [
    ['an_older_version', message({ version: 3, not_after: NOW + 86400 }), {}, 'older_version'],
    ['the_version_withdrawn', message({ version: 4, not_after: NOW + 86400 }), {}, 'older_version'],
    ['the_next_version', message({ version: 5, not_after: NOW + 86400 }), {}, 'ok'],
    ['another_variant_of_the_version_withdrawn', message({ version: 4, variant: 'b', not_after: NOW + 86400 }), {}, 'older_version'],
    ['another_message', message({ message_id: 'iam_01JE0000000000000000000011', version: 1, not_after: NOW + 86400 }), {}, 'ok'],
    // A preview is for one paired phone and keeps no version: a withdrawal doesn't touch it
    ['a_preview_of_the_version_withdrawn', message({ version: 4, preview: { device: DEVICE }, not_after: NOW + 1800 }), { previewId: DEVICE }, 'ok'],
  ]) {
    const state = core.newAppState();
    core.acceptWithdrawal(example, app, state);
    const item = await entry(document);
    const result = core.verifyMessage(item, app, state, NOW, options);
    expectEqual(result.ok ? 'ok' : result.failure, expected, `after a withdrawal: ${name}`);
    after.push({ name, entry: item, ...(options.previewId === undefined ? {} : { preview_id: options.previewId }), result: result.ok ? { ok: true, key_id: result.keyId } : { ok: false, failure: result.failure } });
  }
  return {
    description:
      'Withdrawal notices (SPEC.md, "Withdrawal"). notices: reading `text` as a withdrawal notice gives `problem` (null: it reads). signing_input: the bytes signed for `signed` with the key `key_id`, as text. accept: an app that trusts `app.signing_keys`, in `app.mode`, holding `state`, takes in `notice`: `withdrawn` is what it withdrew, or null when the notice has no effect and is ignored, and `versions_after` is the lowest version of each message it still accepts. Of a notice\'s signatures the first eight are looked at. after: an app in Live mode that trusts the three Ed25519 keys and has taken in `example` (and nothing else) checks `entry` at `now` (with `preview_id`, where given, as its own preview ID) and gets `result`.',
    now: NOW,
    notices,
    signing_input: { purpose: 'withdrawal', key_id: example.signatures[0].kid, text: example.signed, input: new TextDecoder().decode(core.signingInput('withdrawal', example.signatures[0].kid, utf8(example.signed))) },
    example,
    accept,
    after,
  };
}

export async function delivery() {
  const phone = await settingsOnThePhone();
  const { valid, invalid } = settingsFile({});
  const example = phone.example;
  return {
    'settings.json': {
      description:
        'The signed delivery settings (SPEC.md, "The settings document", "The settings in force"). documents: canonical texts that read as a settings document. invalid_documents: reading `text` fails with `problem`. signing_input: the bytes signed for `text` with the key `key_id`, as text. example: settings as a manifest carries them. cases: an app that trusts `app.signing_keys`, in `app.mode`, holding `state` (`held`: the signed settings it kept, or null; the version it remembers is under "~settings" in `versions`), at the time `now`, takes in `signed_settings` (null: the manifest carries none) and gets `result` (null when there was nothing to take in); with the unsigned settings `unsigned` the settings in force are then `in_force`, and its state is `state_after`. message_limits: a limit a message carries for itself (`own`; null: none) under the organisation\'s limit gives `limit`. Signing requests for settings are in requests.json (settings.*) and the ceilings of the settings file in rules.json (delivery_settings).',
      now: NOW,
      documents: valid,
      invalid_documents: invalid,
      signing_input: { purpose: 'inapp-settings', key_id: example.signatures[0].kid, text: example.signed, input: new TextDecoder().decode(core.signingInput('inapp-settings', example.signatures[0].kid, utf8(example.signed))) },
      example,
      cases: phone.cases,
      message_limits: phone.messageLimits,
    },
    'withdrawals.json': await withdrawalsFile(),
  };
}
