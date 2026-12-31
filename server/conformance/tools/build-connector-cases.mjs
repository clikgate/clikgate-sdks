#!/usr/bin/env node
// Writes conformance/vectors/message-connector-cases.json (SPEC section 41.7), or checks it with --check.
// The requests and answers are those of each provider's documentation; every key, number and address is made up.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'vectors', 'message-connector-cases.json');
const NOW = Date.parse('2026-10-26T12:00:00Z');
const EXPIRES = '2026-10-27T11:59:00Z';
const EXPIRES_S = Date.parse(EXPIRES) / 1000;
const ID = 'srq_01JCK8Z9V7Q4M2N6P8R0S2T4SR';
const STOP = '<https://shop.example/stop?u=8841&c=email>';

const uuidOf = (text) => {
  const bytes = createHash('sha256').update(text, 'utf8').digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
};

const base = { id: ID, customer_id: 'user_8841', livemode: false, flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', step_id: 'stp_1', purpose: 'marketing', expires_at: EXPIRES };
const email = (over = {}, contact = 'ada@shop.example') => ({
  ...base, channel: 'email', contact,
  email: { subject: 'A gift for Ada', from_name: null, html: '<p>Hi Ada &lt;3</p>', text: 'Hi Ada <3', provider_template_id: null, template_data: null, headers: { 'List-Unsubscribe': STOP }, ...over },
});
const template = (id, over = {}) => email({ html: null, text: null, provider_template_id: id, template_data: { first_name: 'Ada <b>', coupon_code: 'SAVE10' }, ...over });
const sms = (contact = '+234 803 000 0000', text = 'Hi Ada, use SAVE10') => ({ ...base, channel: 'sms', contact, sms: { text } });
const push = (contact, over = {}) => ({ ...base, channel: 'push', contact, push: { app_id: 'app_1', title: 'Hi Ada', body: 'Your cart is waiting', image_url: null, deep_link: 'https://go.shop.example/cart', ...over } });

const OK = { status: 'accepted' };
const failed = (code) => ({ status: 'failed', code });
const skipped = (code) => ({ status: 'skipped', code });
const retry = (code, after) => ({ status: 'retry', code, ...(after === undefined ? {} : { retry_after_seconds: after }) });
const UNAVAILABLE = retry('provider_unavailable');

/** The same answers for every connector that speaks plain HTTP (41.3): `ask` is its request, `text` a body that repeats the recipient. */
const common = (connector, options, message, ask, skip = []) =>
  [
    ['not_connected', { fail: 'not_connected' }, UNAVAILABLE, 'not_connected'],
    ['lost', { fail: 'lost' }, failed('internal'), 'lost'],
    ['timeout', { fail: 'timeout' }, failed('internal'), 'timeout'],
    ['429', { answer: { status: 429, headers: { 'Retry-After': '120' }, text: 'too many for ada@shop.example +2348030000000' } }, retry('rate_limited', 120), '429'],
    ['429_without_a_time', { answer: { status: 429, text: '' } }, retry('rate_limited'), '429'],
    ['429_with_a_date', { answer: { status: 429, headers: { 'Retry-After': 'Mon, 26 Oct 2026 12:05:00 GMT' }, text: '' } }, retry('rate_limited'), '429'],
    ['401', { answer: { status: 401, text: 'ada@shop.example' } }, failed('not_configured'), '401'],
    ['402', { answer: { status: 402, text: '' } }, failed('not_configured'), '402'],
    ['403', { answer: { status: 403, text: '<html>' } }, failed('not_configured'), '403'],
    ['404', { answer: { status: 404, text: '' } }, failed('not_configured'), '404'],
    ['302', { answer: { status: 302, headers: { Location: 'https://other.example/' }, text: '' } }, failed('not_configured'), '302'],
    ['400', { answer: { status: 400, json: { message: 'bad recipient ada@shop.example' } } }, failed('provider_rejected'), '400'],
    ['400_with_a_code_that_is_text', { answer: { status: 400, json: { code: 'ada@shop.example is bad', errorCode: 'ada@shop.example', message: 'x' } } }, failed('provider_rejected'), '400'],
    ['422', { answer: { status: 422, text: '[]' } }, failed('provider_rejected'), '422'],
    ['408', { answer: { status: 408, text: '' } }, failed('internal'), '408'],
    ['500', { answer: { status: 500, headers: { 'Retry-After': '60' }, text: '' } }, failed('internal'), '500'],
    ['503', { answer: { status: 503, text: '' } }, failed('internal'), '503'],
  ]
    .filter(([id]) => !skip.includes(id))
    .map(([id, got, outcome, log]) => ({ id: `${connector}.answer.${id}`, connector, options, message, exchanges: [{ request: ask, ...got }], outcome, log: `${connector}: ${log}` }));

/** Cases before any call: who gets it. */
const contacts = (connector, options, make, cases) => cases.map(([id, contact, outcome, log]) => ({ id: `${connector}.contact.${id}`, connector, options, message: make(contact), exchanges: [], outcome, log: `${connector}: ${log}` }));
const NO_CONTACT = skipped('no_contact');

// EMAIL
const FROM = { from_email: 'hello@shop.example', from_name: 'Shop' };
const bothParts = [{ type: 'text/plain', value: 'Hi Ada <3' }, { type: 'text/html', value: '<p>Hi Ada &lt;3</p>' }];

const SG = { api_key: 'SG.made-up', ...FROM };
const sgAsk = (json = {}, url = 'https://api.sendgrid.com/v3/mail/send') => ({
  method: 'POST', url, headers: { authorization: 'Bearer SG.made-up', 'content-type': 'application/json' },
  json: { personalizations: [{ to: [{ email: 'ada@shop.example' }], custom_args: { clikgate_message_id: ID } }], from: { email: 'hello@shop.example', name: 'Shop' }, subject: 'A gift for Ada', content: bothParts, headers: { 'List-Unsubscribe': STOP }, ...json },
});
const without = (ask, ...names) => ({ ...ask, json: Object.fromEntries(Object.entries(ask.json).filter(([name]) => !names.includes(name))) });
const accepted202 = { answer: { status: 202, text: '' } };
const sendgrid = [
  { id: 'sendgrid.sent', connector: 'sendgrid', options: SG, message: email(), exchanges: [{ request: sgAsk(), ...accepted202 }], outcome: OK, log: null },
  { id: 'sendgrid.eu_and_reply_to', connector: 'sendgrid', options: { api_key: 'SG.made-up', from_email: 'hello@shop.example', region: 'eu', reply_to: 'help@shop.example' }, message: email({ headers: {}, html: null }), exchanges: [{ request: without(sgAsk({ from: { email: 'hello@shop.example' }, reply_to: { email: 'help@shop.example' }, content: [bothParts[0]] }, 'https://api.eu.sendgrid.com/v3/mail/send'), 'headers'), ...accepted202 }], outcome: OK, log: null },
  { id: 'sendgrid.from_name_of_the_message', connector: 'sendgrid', options: SG, message: email({ from_name: 'Adá’s "Shop"' }), exchanges: [{ request: sgAsk({ from: { email: 'hello@shop.example', name: 'Adá’s "Shop"' } }), ...accepted202 }], outcome: OK, log: null },
  { id: 'sendgrid.template', connector: 'sendgrid', options: SG, message: template('d-123'), exchanges: [{ request: without(sgAsk({ personalizations: [{ to: [{ email: 'ada@shop.example' }], custom_args: { clikgate_message_id: ID }, dynamic_template_data: { first_name: 'Ada <b>', coupon_code: 'SAVE10' } }], template_id: 'd-123' }), 'content'), ...accepted202 }], outcome: OK, log: null },
  { id: 'sendgrid.413', connector: 'sendgrid', options: SG, message: email(), exchanges: [{ request: sgAsk(), answer: { status: 413, text: '' } }], outcome: failed('provider_rejected'), log: 'sendgrid: 413' },
  { id: 'sendgrid.nothing_to_send', connector: 'sendgrid', options: SG, message: email({ html: null, text: '' }), exchanges: [], outcome: failed('not_configured'), log: 'sendgrid: content_empty' },
  ...common('sendgrid', SG, email(), sgAsk()),
  ...contacts('sendgrid', SG, (contact) => email({}, contact), [
    ['missing', null, failed('not_configured'), 'contact_missing'],
    ['a_list', ['ada@shop.example'], failed('not_configured'), 'contact_missing'],
    ['a_number', 8841, failed('not_configured'), 'contact_missing'],
    ['no_at', 'ada.shop.example', NO_CONTACT, 'contact_unusable'],
    ['two', 'ada@shop.example, eve@shop.example', NO_CONTACT, 'contact_unusable'],
    ['with_a_name', 'Ada <ada@shop.example>', NO_CONTACT, 'contact_unusable'],
    ['with_a_line_break', 'ada@shop.example\r\nBcc: eve@shop.example', NO_CONTACT, 'contact_unusable'],
    ['two_at', 'ada@eve@shop.example', NO_CONTACT, 'contact_unusable'],
    ['domain_ends_with_a_hyphen', 'ada@shop.example-', NO_CONTACT, 'contact_unusable'],
    ['not_ascii', 'adá@shop.example', NO_CONTACT, 'contact_unusable'],
    ['local_of_65', `${'a'.repeat(65)}@shop.example`, NO_CONTACT, 'contact_unusable'],
    ['255_characters', `ada@${'a'.repeat(243)}.example`, NO_CONTACT, 'contact_unusable'],
  ]),
  { id: 'sendgrid.contact.spaces_at_the_ends', connector: 'sendgrid', options: SG, message: email({}, ' ada@shop.example \n'), exchanges: [{ request: sgAsk(), ...accepted202 }], outcome: OK, log: null },
  { id: 'sendgrid.contact.plus_and_quote', connector: 'sendgrid', options: SG, message: email({}, "a.d'a+x_1@shop.example"), exchanges: [{ request: sgAsk({ personalizations: [{ to: [{ email: "a.d'a+x_1@shop.example" }], custom_args: { clikgate_message_id: ID } }] }), ...accepted202 }], outcome: OK, log: null },
];

const BR = { api_key: 'xkeysib-made-up', ...FROM };
const brAsk = (json = {}) => ({
  method: 'POST', url: 'https://api.brevo.com/v3/smtp/email', headers: { 'api-key': 'xkeysib-made-up', 'content-type': 'application/json' },
  json: { sender: { email: 'hello@shop.example', name: 'Shop' }, to: [{ email: 'ada@shop.example' }], subject: 'A gift for Ada', textContent: 'Hi Ada <3', htmlContent: '<p>Hi Ada &lt;3</p>', headers: { 'List-Unsubscribe': STOP, idempotencyKey: uuidOf(ID), 'X-Mailin-custom': ID }, ...json },
});
const brevo = [
  { id: 'brevo.sent', connector: 'brevo', options: BR, message: email(), exchanges: [{ request: brAsk(), answer: { status: 201, json: { messageId: '<1@smtp-relay.example>' } } }], outcome: OK, log: null },
  { id: 'brevo.reply_to', connector: 'brevo', options: { ...BR, reply_to: 'help@shop.example' }, message: email(), exchanges: [{ request: brAsk({ replyTo: { email: 'help@shop.example' } }), answer: { status: 202, json: {} } }], outcome: OK, log: null },
  { id: 'brevo.template', connector: 'brevo', options: BR, message: template('12'), exchanges: [{ request: without(brAsk({ templateId: 12, params: { first_name: 'Ada <b>', coupon_code: 'SAVE10' } }), 'textContent', 'htmlContent'), answer: { status: 201, json: {} } }], outcome: OK, log: null },
  { id: 'brevo.template_without_data', connector: 'brevo', options: BR, message: template('12', { template_data: {} }), exchanges: [{ request: without(brAsk({ templateId: 12 }), 'textContent', 'htmlContent'), answer: { status: 201, json: {} } }], outcome: OK, log: null },
  { id: 'brevo.template_that_is_no_number', connector: 'brevo', options: BR, message: template('d-123'), exchanges: [], outcome: failed('not_configured'), log: 'brevo: template' },
  { id: 'brevo.duplicate', connector: 'brevo', options: BR, message: email(), exchanges: [{ request: brAsk(), answer: { status: 400, json: { code: 'duplicate_parameter', message: 'x' } } }], outcome: OK, log: null },
  { id: 'brevo.code', connector: 'brevo', options: BR, message: email(), exchanges: [{ request: brAsk(), answer: { status: 400, json: { code: 'invalid_parameter', message: 'ada@shop.example is not valid' } } }], outcome: failed('provider_rejected'), log: 'brevo: 400 invalid_parameter' },
  { id: 'brevo.no_credits', connector: 'brevo', options: BR, message: email(), exchanges: [{ request: brAsk(), answer: { status: 402, json: { code: 'not_enough_credits', message: 'x' } } }], outcome: failed('not_configured'), log: 'brevo: 402 not_enough_credits' },
  {
    id: 'brevo.template_language_in_a_content', connector: 'brevo', options: BR,
    message: email({ from_name: 'Shop {{{x}}}', subject: 'Hi {{ contact.EMAIL }}', text: '{% if x %}{{a}} {b} {', html: '<style>@media all{#a{top:0}}</style><p>{{{params.x}}} {# y #}</p>' }),
    exchanges: [{ request: brAsk({ sender: { email: 'hello@shop.example', name: 'Shop { { {x}}}' }, subject: 'Hi { { contact.EMAIL }}', textContent: '{ % if x %}{ {a}} {b} {', htmlContent: '<style>@media all{ #a{top:0}}</style><p>{ { {params.x}}} { # y #}</p>' }), answer: { status: 201, json: {} } }], outcome: OK, log: null,
  },
  ...common('brevo', BR, email(), brAsk()),
];

const AWS = { access_key_id: 'AKIAMADEUP', secret_access_key: 'made-up' };
const SES = { region: 'eu-west-1', credentials: AWS, ...FROM };
const utf8 = (Data) => ({ Data, Charset: 'UTF-8' });
const sesAuth = (region = 'eu-west-1', more = '') => ({ $regex: `^AWS4-HMAC-SHA256 Credential=AKIAMADEUP/20261026/${region}/ses/aws4_request, SignedHeaders=content-type;host;x-amz-date${more}, Signature=[0-9a-f]{64}$` });
const sesAsk = (json = {}, { url = 'https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails', authorization = sesAuth(), headers = {} } = {}) => ({
  method: 'POST', url, headers: { authorization, 'content-type': 'application/json', 'x-amz-date': '20261026T120000Z', ...headers },
  json: {
    FromEmailAddress: '"Shop" <hello@shop.example>', Destination: { ToAddresses: ['ada@shop.example'] },
    Content: { Simple: { Subject: utf8('A gift for Ada'), Body: { Text: utf8('Hi Ada <3'), Html: utf8('<p>Hi Ada &lt;3</p>') }, Headers: [{ Name: 'List-Unsubscribe', Value: STOP }] } },
    EmailTags: [{ Name: 'clikgate_message_id', Value: ID }], ...json,
  },
});
const sesError = (id, status, type, outcome, how = 'header') => ({
  id: `ses.${id}`, connector: 'ses', options: SES, message: email(),
  exchanges: [{ request: sesAsk(), answer: { status, ...(how === 'header' ? { headers: { 'x-amzn-ErrorType': type } } : {}), json: how === 'header' ? { message: 'ada@shop.example' } : { __type: type, message: 'x' } } }],
  outcome, log: `ses: ${status} ${type.replace(/^.*#/, '').replace(/:.*$/, '').replace(/Exception$/, '')}`,
});
const sesSent = { answer: { status: 200, json: { MessageId: '0100' } } };
const ses = [
  { id: 'ses.sent', connector: 'ses', options: SES, message: email(), exchanges: [{ request: sesAsk(), ...sesSent }], outcome: OK, log: null },
  { id: 'ses.every_option', connector: 'ses', options: { region: 'cn-north-1', credentials: { ...AWS, session_token: 'session' }, from_email: 'hello@shop.example', reply_to: 'help@shop.example', configuration_set: 'flows' }, message: email({ headers: {}, text: null }), exchanges: [{ request: sesAsk({ FromEmailAddress: 'hello@shop.example', ReplyToAddresses: ['help@shop.example'], ConfigurationSetName: 'flows', Content: { Simple: { Subject: utf8('A gift for Ada'), Body: { Html: utf8('<p>Hi Ada &lt;3</p>') } } } }, { url: 'https://email.cn-north-1.amazonaws.com.cn/v2/email/outbound-emails', authorization: sesAuth('cn-north-1', ';x-amz-security-token'), headers: { 'x-amz-security-token': 'session' } }), ...sesSent }], outcome: OK, log: null },
  { id: 'ses.template', connector: 'ses', options: SES, message: template('welcome'), exchanges: [{ request: sesAsk({ Content: { Template: { TemplateName: 'welcome', TemplateData: { json_text: { first_name: 'Ada <b>', coupon_code: 'SAVE10' } }, Headers: [{ Name: 'List-Unsubscribe', Value: STOP }] } } }), ...sesSent }], outcome: OK, log: null },
  { id: 'ses.name_with_quotes', connector: 'ses', options: SES, message: email({ from_name: 'A "B" \\ C, D' }), exchanges: [{ request: sesAsk({ FromEmailAddress: '"A \\"B\\" \\\\ C, D" <hello@shop.example>' }), ...sesSent }], outcome: OK, log: null },
  { id: 'ses.name_in_another_script', connector: 'ses', options: SES, message: email({ from_name: 'Ọjà Ada' }), exchanges: [{ request: sesAsk({ FromEmailAddress: `=?UTF-8?B?${Buffer.from('Ọjà Ada').toString('base64')}?= <hello@shop.example>` }), ...sesSent }], outcome: OK, log: null },
  { id: 'ses.long_name', connector: 'ses', options: SES, message: email({ from_name: 'ọ'.repeat(20) }), exchanges: [{ request: sesAsk({ FromEmailAddress: `=?UTF-8?B?${Buffer.from('ọ'.repeat(15)).toString('base64')}?= =?UTF-8?B?${Buffer.from('ọ'.repeat(5)).toString('base64')}?= <hello@shop.example>` }), ...sesSent }], outcome: OK, log: null },
  sesError('throttling', 400, 'ThrottlingException', retry('rate_limited')),
  sesError('too_many', 429, 'TooManyRequestsException:http://internal.amazon.com/coral/com.amazonaws/', retry('rate_limited')),
  sesError('type_in_the_body', 400, 'com.amazonaws.sesv2#SendingPausedException', failed('not_configured'), 'body'),
  sesError('account_suspended', 400, 'AccountSuspendedException', failed('not_configured')),
  sesError('mail_from', 400, 'MailFromDomainNotVerifiedException', failed('not_configured')),
  sesError('limit', 400, 'LimitExceededException', failed('not_configured')),
  sesError('rejected', 400, 'MessageRejected', failed('provider_rejected')),
  sesError('bad_request', 400, 'BadRequestException', failed('provider_rejected')),
  ...common('ses', SES, email(), sesAsk()),
];

// SMS
const TERMII = { api_key: 'TLmadeup', sender: 'Shop', base_url: 'https://v3.api.termii.example' };
const termiiAsk = (json = {}) => ({ method: 'POST', url: 'https://v3.api.termii.example/api/sms/send', headers: { 'content-type': 'application/json' }, json: { api_key: 'TLmadeup', to: '2348030000000', from: 'Shop', sms: 'Hi Ada, use SAVE10', type: 'plain', channel: 'generic', ...json } });
const termiiOk = { answer: { status: 200, json: { code: 'ok', balance: 1, message_id: '301712', message: 'Successfully Sent', user: 'x' } } };
const unreadable = (connector, options, message, request) =>
  [['html', { text: '<html>' }], ['empty', { text: '' }], ['another_shape', { json: [] }], ['null', { json: null }]].map(([id, answer]) => ({ id: `${connector}.unreadable.${id}`, connector, options, message, exchanges: [{ request, answer: { status: 200, ...answer } }], outcome: failed('internal'), log: `${connector}: unreadable` }));
const GSM = '@£$¥èéùìòÇ\nØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0-9:;<=>?¡AZÄÖÑÜ§¿azäöñüà^{}\\[~]|€';
const numbers = [
  ['missing', null, failed('not_configured'), 'contact_missing'],
  ['a_number', 2348030000000, failed('not_configured'), 'contact_missing'],
  ['local', '08030000000', NO_CONTACT, 'contact_unusable'],
  ['seven_digits', '+2348030', NO_CONTACT, 'contact_unusable'],
  ['sixteen_digits', '+2348030000000000', NO_CONTACT, 'contact_unusable'],
  ['letters', '+234803CALLNOW', NO_CONTACT, 'contact_unusable'],
  ['digits_of_another_script', '+٢٣٤٨٠٣٠٠٠٠٠٠٠', NO_CONTACT, 'contact_unusable'],
  ['two', '+2348030000000,+2348030000001', NO_CONTACT, 'contact_unusable'],
];
const termii = [
  { id: 'termii.sent', connector: 'termii', options: TERMII, message: sms(), exchanges: [{ request: termiiAsk(), ...termiiOk }], outcome: OK, log: null },
  { id: 'termii.unicode_dnd', connector: 'termii', options: { ...TERMII, channel: 'dnd', base_url: 'v3.api.termii.example/' }, message: sms('002348030000000', 'Báwo, ₦500'), exchanges: [{ request: termiiAsk({ sms: 'Báwo, ₦500', type: 'unicode', channel: 'dnd' }), ...termiiOk }], outcome: OK, log: null },
  { id: 'termii.gsm_alphabet', connector: 'termii', options: TERMII, message: sms('(234) 803-000.0000', GSM), exchanges: [{ request: termiiAsk({ sms: GSM }), ...termiiOk }], outcome: OK, log: null },
  { id: 'termii.code_only', connector: 'termii', options: TERMII, message: sms(), exchanges: [{ request: termiiAsk(), answer: { status: 200, json: { code: 'ok' } } }], outcome: OK, log: null },
  ...unreadable('termii', TERMII, sms(), termiiAsk()),
  ...common('termii', TERMII, sms(), termiiAsk()),
  ...contacts('termii', TERMII, (contact) => sms(contact), numbers),
];

const INFOBIP = { api_key: 'made-up', sender: 'Shop', base_url: 'https://xyz.api.infobip.example' };
const infobipAsk = { method: 'POST', url: 'https://xyz.api.infobip.example/sms/3/messages', headers: { authorization: 'App made-up', accept: 'application/json', 'content-type': 'application/json' }, json: { messages: [{ sender: 'Shop', destinations: [{ to: '2348030000000', messageId: ID }], content: { text: 'Hi Ada, use SAVE10' } }] } };
const infobipSays = (id, groupId, statusId, outcome) => ({
  id: `infobip.${id}`, connector: 'infobip', options: INFOBIP, message: sms(),
  exchanges: [{ request: infobipAsk, answer: { status: 200, json: { messages: [{ messageId: ID, status: { groupId, groupName: 'X', id: statusId, name: 'X', description: 'x' }, destination: '2348030000000' }] } } }],
  outcome, log: outcome === OK ? null : `infobip: 200 ${statusId}`,
});
const infobip = [
  infobipSays('sent', 1, 26, OK),
  infobipSays('delivered', 3, 5, OK),
  infobipSays('duplicate', 5, 23, OK),
  infobipSays('system_error', 5, 21, UNAVAILABLE),
  ...[6, 11, 12, 13, 17, 18, 19].map((id) => infobipSays(`status_${id}`, 5, id, failed('not_configured'))),
  infobipSays('undeliverable', 2, 9, failed('provider_rejected')),
  infobipSays('expired', 4, 15, failed('provider_rejected')),
  infobipSays('rejected', 5, 51, failed('provider_rejected')),
  { id: 'infobip.error_code', connector: 'infobip', options: INFOBIP, message: sms(), exchanges: [{ request: infobipAsk, answer: { status: 400, json: { errorCode: 'E400', description: '+2348030000000', action: 'x', violations: [] } } }], outcome: failed('provider_rejected'), log: 'infobip: 400 E400' },
  { id: 'infobip.older_error', connector: 'infobip', options: INFOBIP, message: sms(), exchanges: [{ request: infobipAsk, answer: { status: 401, json: { requestError: { serviceException: { messageId: 'UNAUTHORIZED', text: 'Invalid login details' } } } } }], outcome: failed('not_configured'), log: 'infobip: 401 UNAUTHORIZED' },
  { id: 'infobip.unreadable.no_status', connector: 'infobip', options: INFOBIP, message: sms(), exchanges: [{ request: infobipAsk, answer: { status: 200, json: { messages: [{}] } } }], outcome: failed('internal'), log: 'infobip: unreadable' },
  ...unreadable('infobip', INFOBIP, sms(), infobipAsk),
  ...common('infobip', INFOBIP, sms(), infobipAsk),
];

const AT = { api_key: 'atsk_made-up', username: 'shop', sender: 'Shop' };
const atAsk = (form = {}, url = 'https://api.africastalking.com/version1/messaging') => ({ method: 'POST', url, headers: { apikey: 'atsk_made-up', accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, form: { username: 'shop', to: '+2348030000000', message: 'Hi Ada, use SAVE10', bulkSMSMode: '1', from: 'Shop', ...form } });
const atAnswer = (Recipients, Message = 'Sent to 1/1') => ({ answer: { status: 201, json: { SMSMessageData: { Message, Recipients } } } });
const atSays = (id, statusCode, outcome) => ({ id: `africas_talking.${id}`, connector: 'africas_talking', options: AT, message: sms(), exchanges: [{ request: atAsk(), ...atAnswer([{ statusCode, number: '+2348030000000', status: 'x', cost: '0', messageId: 'None' }]) }], outcome, log: outcome === OK ? null : `africas_talking: 201 ${statusCode}` });
const africasTalking = [
  ...[100, 101, 102].map((code) => atSays(`sent_${code}`, code, OK)),
  { id: 'africas_talking.sandbox', connector: 'africas_talking', options: { api_key: 'atsk_made-up', username: 'sandbox' }, message: sms('+2348030000000', 'A&B = 50% + é'), exchanges: [{ request: (({ from: _, ...form }) => ({ ...atAsk({}, 'https://api.sandbox.africastalking.com/version1/messaging'), form }))({ ...atAsk().form, username: 'sandbox', message: 'A&B = 50% + é' }), ...atAnswer([{ statusCode: 101 }]) }], outcome: OK, log: null },
  atSays('invalid_sender', 402, failed('not_configured')),
  atSays('no_balance', 405, failed('not_configured')),
  ...[401, 403, 404, 406, 407, 409, 502].map((code) => atSays(`status_${code}`, code, failed('provider_rejected'))),
  ...[500, 501].map((code) => atSays(`status_${code}`, code, failed('internal'))),
  { id: 'africas_talking.no_recipient_sender', connector: 'africas_talking', options: AT, message: sms(), exchanges: [{ request: atAsk(), ...atAnswer([], 'InvalidSenderId') }], outcome: failed('not_configured'), log: 'africas_talking: 201 no_recipient' },
  { id: 'africas_talking.no_recipient', connector: 'africas_talking', options: AT, message: sms(), exchanges: [{ request: atAsk(), ...atAnswer([], 'Invalid +2348030000000') }], outcome: failed('provider_rejected'), log: 'africas_talking: 201 no_recipient' },
  { id: 'africas_talking.unreadable.no_message', connector: 'africas_talking', options: AT, message: sms(), exchanges: [{ request: atAsk(), answer: { status: 201, json: { SMSMessageData: { Recipients: [] } } } }], outcome: failed('internal'), log: 'africas_talking: unreadable' },
  ...unreadable('africas_talking', AT, sms(), atAsk()),
  ...common('africas_talking', AT, sms(), atAsk()),
];

const SID = `AC${'0'.repeat(32)}`;
const TWILIO = { account_sid: SID, auth_token: 'made-up', sender: '+15005550006' };
const basic = (text) => `Basic ${Buffer.from(text).toString('base64')}`;
const twAsk = (form = { To: '+2348030000000', From: '+15005550006', Body: 'Hi Ada, use SAVE10' }, authorization = basic(`${SID}:made-up`)) => ({ method: 'POST', url: `https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`, headers: { authorization, 'content-type': 'application/x-www-form-urlencoded' }, form });
const twSays = (code, status, outcome) => ({ id: `twilio.code_${code}`, connector: 'twilio', options: TWILIO, message: sms(), exchanges: [{ request: twAsk(), answer: { status, json: { code, message: 'for +2348030000000', more_info: 'https://www.twilio.com/docs/errors', status } } }], outcome, log: `twilio: ${status} ${code}` });
const twSent = { answer: { status: 201, json: { sid: 'SM1', status: 'queued', error_code: null } } };
const twilio = [
  { id: 'twilio.sent', connector: 'twilio', options: TWILIO, message: sms(), exchanges: [{ request: twAsk(), ...twSent }], outcome: OK, log: null },
  { id: 'twilio.service_and_key', connector: 'twilio', options: { account_sid: SID, api_key: 'SKmadeup', api_key_secret: 'made-up-2', messaging_service_sid: `MG${'0'.repeat(32)}` }, message: sms('+2348030000000', 'A&B = 50% + é\nx'), exchanges: [{ request: twAsk({ To: '+2348030000000', MessagingServiceSid: `MG${'0'.repeat(32)}`, Body: 'A&B = 50% + é\nx' }, basic('SKmadeup:made-up-2')), ...twSent }], outcome: OK, log: null },
  twSays(21610, 400, skipped('opted_out')),
  twSays(21611, 400, retry('rate_limited')),
  twSays(20429, 429, retry('rate_limited')),
  ...[21212, 21408, 21603, 21606, 21608, 21659, 21703, 21705].map((code) => twSays(code, 400, failed('not_configured'))),
  ...[21211, 21614, 21617].map((code) => twSays(code, 400, failed('provider_rejected'))),
  twSays(20003, 401, failed('not_configured')),
  ...common('twilio', TWILIO, sms(), twAsk()),
  ...contacts('twilio', TWILIO, (contact) => sms(contact), numbers),
];

// PUSH
const ACCOUNT = { type: 'service_account', project_id: 'shop-1', client_email: 'push@shop-1.iam.example', private_key: { $key: 'rsa' } };
const FCM = { service_account: ACCOUNT };
const tokenAsk = {
  method: 'POST', url: 'https://oauth2.googleapis.com/token', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  form: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: { $jwt: { header: { alg: 'RS256', typ: 'JWT' }, claims: { iss: 'push@shop-1.iam.example', scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: NOW / 1000, exp: NOW / 1000 + 3600 } } } },
};
const signIn = (token = 'ya29.made-up', expires_in = 3599) => ({ request: tokenAsk, answer: { status: 200, json: { access_token: token, expires_in, token_type: 'Bearer' } } });
const fcmAsk = (token = 'tok:1', { data = {}, image, bearer = 'ya29.made-up' } = {}) => ({
  method: 'POST', url: 'https://fcm.googleapis.com/v1/projects/shop-1/messages:send', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
  json: {
    message: {
      token, notification: { title: 'Hi Ada', body: 'Your cart is waiting', ...(image ? { image } : {}) }, data: { clikgate_message_id: ID, deep_link: 'https://go.shop.example/cart', ...data },
      android: { priority: 'high', ttl: `${EXPIRES_S - NOW / 1000}s`, notification: { tag: ID } },
      apns: { headers: { 'apns-priority': '10', 'apns-expiration': String(EXPIRES_S), 'apns-collapse-id': ID }, payload: { aps: { sound: 'default', ...(image ? { 'mutable-content': 1 } : {}) } }, ...(image ? { fcm_options: { image } } : {}) },
    },
  },
});
const fcmSent = { answer: { status: 200, json: { name: 'projects/shop-1/messages/1' } } };
const fcmError = (status, errorCode, { headers, googleStatus = 'X' } = {}) => ({ answer: { status, ...(headers ? { headers } : {}), json: { error: { code: status, message: 'tok:1', status: googleStatus, ...(errorCode ? { details: [{ '@type': 'type.googleapis.com/google.rpc.BadRequest' }, { '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode }] } : {}) } } } });
const fcmCase = (id, exchanges, outcome, log, { contact = 'tok:1', over, options = FCM, ...more } = {}) => ({ id: `fcm.${id}`, connector: 'fcm', options, message: push(contact, over), exchanges, outcome, log: log === null ? null : `fcm: ${log}`, ...more });
const toFcm = (got, token) => ({ request: fcmAsk(token), ...got });
const GONE = fcmError(404, 'UNREGISTERED');
const fcm = [
  fcmCase('sent', [signIn(), toFcm(fcmSent)], OK, null),
  fcmCase('account_as_text', [signIn(), toFcm(fcmSent)], OK, null, { options: { service_account: { json_text: ACCOUNT } } }),
  fcmCase('image_and_no_link', [signIn(), { request: ((ask) => { delete ask.json.message.data.deep_link; return ask; })(fcmAsk('tok:1', { image: 'https://shop.example/a.png' })), ...fcmSent }], OK, null, { over: { image_url: 'https://shop.example/a.png', deep_link: null } }),
  fcmCase('access_token_is_kept', [signIn(), toFcm(fcmSent), toFcm(fcmSent)], OK, null, { send: 2 }),
  fcmCase('access_token_that_is_almost_over', [signIn('ya29.made-up', 300), toFcm(fcmSent), signIn('ya29.made-up', 300), toFcm(fcmSent)], OK, null, { send: 2 }),
  fcmCase('access_token_refused_between_two_devices', [signIn(), toFcm(fcmError(401, null, { googleStatus: 'UNAUTHENTICATED' })), signIn('ya29.second'), { request: fcmAsk('tok:2', { bearer: 'ya29.second' }), ...fcmSent }], OK, null, { contact: ['tok:1', 'tok:2'] }),
  fcmCase('no_second_access_token', [signIn(), toFcm(fcmError(401, null, { googleStatus: 'UNAUTHENTICATED' })), { request: tokenAsk, answer: { status: 500, text: '' } }], UNAVAILABLE, 'token 500', { contact: ['tok:1', 'tok:2', 'tok:3'] }),
  fcmCase('no_second_access_token_after_a_sent_one', [signIn('ya29.made-up', 300), toFcm(fcmSent), { request: tokenAsk, answer: { status: 500, text: '' } }], OK, null, { contact: ['tok:1', 'tok:2'] }),
  fcmCase('access_token_refused_is_dropped', [signIn(), toFcm(fcmError(401, null, { googleStatus: 'UNAUTHENTICATED' })), signIn(), toFcm(fcmError(401, null, { googleStatus: 'UNAUTHENTICATED' }))], failed('not_configured'), '401 UNAUTHENTICATED', { send: 2 }),
  ...[['500', { answer: { status: 500, text: '' } }, UNAVAILABLE, 'token 500'], ['not_connected', { fail: 'not_connected' }, UNAVAILABLE, 'token not_connected'], ['lost', { fail: 'lost' }, UNAVAILABLE, 'token lost'], ['timeout', { fail: 'timeout' }, UNAVAILABLE, 'token timeout'], ['429', { answer: { status: 429, headers: { 'Retry-After': '90' }, text: '' } }, retry('rate_limited', 90), 'token 429'], ['400', { answer: { status: 400, json: { error: 'invalid_grant', error_description: 'x' } } }, failed('not_configured'), 'token 400 invalid_grant'], ['unreadable', { answer: { status: 200, text: '<html>' } }, UNAVAILABLE, 'token unreadable']].map(([id, got, outcome, log]) => fcmCase(`token_call.${id}`, [{ request: tokenAsk, ...got }], outcome, log)),
  fcmCase('unregistered', [signIn(), toFcm(GONE)], NO_CONTACT, '404 UNREGISTERED', { invalid_tokens: ['tok:1'] }),
  fcmCase('quota', [signIn(), toFcm(fcmError(429, 'QUOTA_EXCEEDED'))], retry('rate_limited', 60), '429 QUOTA_EXCEEDED'),
  fcmCase('quota_with_a_time', [signIn(), toFcm(fcmError(429, 'QUOTA_EXCEEDED', { headers: { 'Retry-After': '300' } }))], retry('rate_limited', 300), '429 QUOTA_EXCEEDED'),
  fcmCase('unavailable', [signIn(), toFcm(fcmError(503, 'UNAVAILABLE', { headers: { 'Retry-After': '45' } }))], retry('provider_unavailable', 45), '503 UNAVAILABLE'),
  fcmCase('503', [signIn(), toFcm({ answer: { status: 503, text: '' } })], UNAVAILABLE, '503'),
  fcmCase('internal', [signIn(), toFcm(fcmError(500, 'INTERNAL'))], failed('internal'), '500 INTERNAL'),
  fcmCase('sender_mismatch', [signIn(), toFcm(fcmError(403, 'SENDER_ID_MISMATCH'))], failed('not_configured'), '403 SENDER_ID_MISMATCH'),
  fcmCase('apple_key', [signIn(), toFcm(fcmError(401, 'THIRD_PARTY_AUTH_ERROR'))], failed('not_configured'), '401 THIRD_PARTY_AUTH_ERROR'),
  fcmCase('invalid_argument', [signIn(), toFcm(fcmError(400, 'INVALID_ARGUMENT'))], failed('provider_rejected'), '400 INVALID_ARGUMENT'),
  fcmCase('not_found_project', [signIn(), toFcm(fcmError(404, null, { googleStatus: 'NOT_FOUND' }))], failed('not_configured'), '404 NOT_FOUND'),
  ...['not_connected', 'lost', 'timeout'].map((fail) => fcmCase(fail, [signIn(), toFcm({ fail })], fail === 'not_connected' ? UNAVAILABLE : failed('internal'), fail)),
  fcmCase('two_devices', [signIn(), toFcm(fcmSent, 'tok:1'), toFcm(fcmSent, 'tok:2')], OK, null, { contact: ['tok:1', 'tok:2', 'tok:1', 'not a token', 5] }),
  fcmCase('one_of_two_is_gone', [signIn(), toFcm(GONE, 'tok:1'), toFcm(fcmSent, 'tok:2')], OK, null, { contact: ['tok:1', 'tok:2'], invalid_tokens: ['tok:1'] }),
  fcmCase('one_sent_one_unavailable', [signIn(), toFcm(fcmSent, 'tok:1'), toFcm(fcmError(503, 'UNAVAILABLE'), 'tok:2')], OK, null, { contact: ['tok:1', 'tok:2'] }),
  fcmCase('one_unavailable_one_unsure', [signIn(), toFcm(fcmError(503, 'UNAVAILABLE'), 'tok:1'), toFcm({ fail: 'lost' }, 'tok:2')], failed('internal'), 'lost', { contact: ['tok:1', 'tok:2'] }),
  fcmCase('one_rejected_one_unavailable', [signIn(), toFcm(fcmError(400, 'INVALID_ARGUMENT'), 'tok:1'), toFcm(fcmError(503, 'UNAVAILABLE'), 'tok:2')], UNAVAILABLE, '503 UNAVAILABLE', { contact: ['tok:1', 'tok:2'] }),
  fcmCase('one_gone_one_rejected', [signIn(), toFcm(GONE, 'tok:1'), toFcm(fcmError(400, 'INVALID_ARGUMENT'), 'tok:2')], failed('provider_rejected'), '400 INVALID_ARGUMENT', { contact: ['tok:1', 'tok:2'], invalid_tokens: ['tok:1'] }),
  ...contacts('fcm', FCM, (contact) => push(contact), [
    ['missing', null, failed('not_configured'), 'contact_missing'],
    ['an_object', { token: 'tok:1' }, failed('not_configured'), 'contact_missing'],
    ['with_a_space', 'tok 1', NO_CONTACT, 'contact_unusable'],
    ['too_many', Array.from({ length: 21 }, (_, i) => `tok:${i}`), failed('not_configured'), 'contact_missing'],
    ['none_usable', ['', 'a b'], NO_CONTACT, 'contact_unusable'],
  ]),
];

const DEVICE = 'a1'.repeat(32);
const DEVICE2 = 'b2'.repeat(32);
const APNS = { key_id: 'ABC123DEFG', team_id: 'TEAM123456', topic: 'com.shop.app', p8: { $key: 'p256' } };
const apnsAsk = (device = DEVICE, { json = {}, host = 'api.push.apple.com', iat = NOW / 1000 } = {}) => ({
  method: 'POST', url: `https://${host}/3/device/${device}`,
  headers: { authorization: { $jwt: { prefix: 'bearer ', header: { alg: 'ES256', kid: 'ABC123DEFG' }, claims: { iss: 'TEAM123456', iat } } }, 'apns-push-type': 'alert', 'apns-topic': 'com.shop.app', 'apns-priority': '10', 'apns-expiration': String(EXPIRES_S), 'apns-collapse-id': ID, 'apns-id': uuidOf(`${ID}\n${device}`) },
  json: { aps: { alert: { title: 'Hi Ada', body: 'Your cart is waiting' }, sound: 'default' }, clikgate_message_id: ID, deep_link: 'https://go.shop.example/cart', ...json },
});
const apnsSays = (status, reason, headers) => ({ answer: { status, ...(headers ? { headers } : {}), ...(reason ? { json: { reason } } : { text: '' }) } });
const apnsCase = (id, exchanges, outcome, log, { contact = DEVICE, over, options = APNS, ...more } = {}) => ({ id: `apns.${id}`, connector: 'apns', options, message: push(contact, over), exchanges, outcome, log: log === null ? null : `apns: ${log}`, ...more });
const one = (id, status, reason, outcome, more) => apnsCase(id, [{ request: apnsAsk(), ...apnsSays(status, reason) }], outcome, `${status}${reason ? ` ${reason}` : ''}`, more);
const apns = [
  apnsCase('sent', [{ request: apnsAsk(), ...apnsSays(200) }], OK, null),
  apnsCase('sandbox_image', [{ request: apnsAsk(DEVICE, { host: 'api.sandbox.push.apple.com', json: { aps: { alert: { title: 'Hi Ada', body: 'Your cart is waiting' }, sound: 'default', 'mutable-content': 1 }, image_url: 'https://shop.example/a.png' } }), ...apnsSays(200) }], OK, null, { options: { ...APNS, environment: 'sandbox' }, over: { image_url: 'https://shop.example/a.png' } }),
  apnsCase('two_devices', [{ request: apnsAsk(DEVICE), ...apnsSays(410, 'Unregistered') }, { request: apnsAsk(DEVICE2), ...apnsSays(200) }], OK, null, { contact: [DEVICE, DEVICE2, 'zz'], invalid_tokens: [DEVICE] }),
  one('unregistered', 410, 'Unregistered', NO_CONTACT, { invalid_tokens: [DEVICE] }),
  one('expired_token', 410, 'ExpiredToken', NO_CONTACT, { invalid_tokens: [DEVICE] }),
  one('bad_device_token', 400, 'BadDeviceToken', failed('provider_rejected')),
  ...['DeviceTokenNotForTopic', 'BadTopic', 'MissingTopic', 'TopicDisallowed'].map((reason) => one(reason.toLowerCase(), 400, reason, failed('not_configured'))),
  one('too_large', 413, 'PayloadTooLarge', failed('provider_rejected')),
  one('invalid_provider_token', 403, 'InvalidProviderToken', failed('not_configured')),
  one('too_many', 429, 'TooManyRequests', retry('rate_limited')),
  one('too_many_token_updates', 429, 'TooManyProviderTokenUpdates', retry('rate_limited', 1200)),
  one('internal', 500, 'InternalServerError', retry('provider_unavailable', 900)),
  one('shutdown', 503, 'Shutdown', retry('provider_unavailable', 900)),
  one('503', 503, null, retry('provider_unavailable', 900)),
  apnsCase('expired_provider_token', [{ request: apnsAsk(), ...apnsSays(403, 'ExpiredProviderToken') }, { request: apnsAsk(), ...apnsSays(200) }], OK, null),
  apnsCase('expired_provider_token_twice', [{ request: apnsAsk(), ...apnsSays(403, 'ExpiredProviderToken') }, { request: apnsAsk(), ...apnsSays(403, 'ExpiredProviderToken') }], failed('not_configured'), '403 ExpiredProviderToken'),
  ...['not_connected', 'lost', 'timeout'].map((fail) => apnsCase(fail, [{ request: apnsAsk(), fail }], fail === 'not_connected' ? UNAVAILABLE : failed('internal'), fail)),
  ...contacts('apns', APNS, (contact) => push(contact), [
    ['not_hex', 'tok:1', NO_CONTACT, 'contact_unusable'],
    ['odd', 'abc', NO_CONTACT, 'contact_unusable'],
    ['missing', null, failed('not_configured'), 'contact_missing'],
  ]),
];

// RICH PUSH (SPEC 42): `message.push.rich` set. Plain pushes (rich null) are exactly the cases above
const GROUP = 'pug_yYW9QB9aUaVwXaonkkk5kYTewl';
const DESIGN = 'iam_01JCK8Z9V7Q4M2N6P8R0S2T4RP';
const ENDS = Date.parse('2026-10-26T18:00:00Z') / 1000;
const RICH = { design_id: DESIGN, version: 3, variant: null, group: GROUP, template: 'countdown', android_data: true, values: { ends_at: 1798761600, reward_amount: '₦5,000' }, expires_at: null };
const richOf = (over = {}) => ({ rich: { ...RICH, ...over } });
const cgOf = (rich, link = 'https://go.shop.example/cart') => ({ t: 'rp', d: ID, m: rich.design_id, v: rich.version, ...(rich.variant ? { a: rich.variant } : {}), g: rich.group, ...(link ? { l: link } : {}), ...(Object.keys(rich.values).length ? { x: rich.values } : {}), ...(rich.expires_at ? { e: rich.expires_at } : {}) });
const sorted = (values) => JSON.stringify(Object.fromEntries(Object.keys(values).sort().map((k) => [k, values[k]])));
const dataOf = (cg) => ({ ...Object.fromEntries(Object.entries(cg).map(([k, v]) => [`cg_${k}`, k === 'x' ? sorted(v) : String(v)])), cg_ft: 'Hi Ada', cg_fb: 'Your cart is waiting' });
const richAps = (rich, alert = true) => ({ ...(alert ? { alert: { title: 'Hi Ada', body: 'Your cart is waiting' } } : {}), sound: 'default', 'mutable-content': 1, category: `cg_rp_${rich.template}`, 'thread-id': rich.group });
const until = (rich) => Math.min(EXPIRES_S, rich.expires_at || Infinity);
const fcmRichAsk = (rich, { token = 'tok:1', link = 'https://go.shop.example/cart', image } = {}) => {
  const plainData = { clikgate_message_id: ID, ...(link ? { deep_link: link } : {}) };
  const apns = { headers: { 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-expiration': String(until(rich)), 'apns-collapse-id': rich.group }, payload: { aps: richAps(rich, rich.android_data), cg: cgOf(rich, link) } };
  const ttl = `${Math.max(0, until(rich) - NOW / 1000)}s`;
  const message = rich.android_data
    ? { token, data: { ...plainData, ...dataOf(cgOf(rich, link)) }, android: { priority: 'high', ttl }, apns }
    : { token, notification: { title: 'Hi Ada', body: 'Your cart is waiting', ...(image ? { image } : {}) }, data: plainData, android: { priority: 'high', ttl, notification: { tag: ID } }, apns };
  return { method: 'POST', url: 'https://fcm.googleapis.com/v1/projects/shop-1/messages:send', headers: { authorization: 'Bearer ya29.made-up', 'content-type': 'application/json' }, json: { message } };
};
const fcmRich = [
  fcmCase('rich.data_only', [signIn(), { request: fcmRichAsk(RICH), ...fcmSent }], OK, null, { over: richOf() }),
  fcmCase('rich.alert_for_android', [signIn(), { request: fcmRichAsk({ ...RICH, android_data: false }, { image: 'https://shop.example/a.png' }), ...fcmSent }], OK, null, { over: { image_url: 'https://shop.example/a.png', ...richOf({ android_data: false }) } }),
  fcmCase('rich.ends_before_the_request', [signIn(), { request: fcmRichAsk({ ...RICH, expires_at: ENDS, variant: 'b', values: {} }, { link: null }), ...fcmSent }], OK, null, { over: { deep_link: null, ...richOf({ expires_at: ENDS, variant: 'b', values: {} }) } }),
  fcmCase('rich.ended', [signIn(), { request: fcmRichAsk({ ...RICH, expires_at: NOW / 1000 - 60 }), ...fcmSent }], OK, null, { over: richOf({ expires_at: NOW / 1000 - 60 }) }),
  fcmCase('rich.two_devices', [signIn(), { request: fcmRichAsk(RICH, { token: 'tok:1' }), ...GONE }, { request: fcmRichAsk(RICH, { token: 'tok:2' }), ...fcmSent }], OK, null, { contact: ['tok:1', 'tok:2'], invalid_tokens: ['tok:1'], over: richOf() }),
  fcmCase('rich.null_is_the_plain_push', [signIn(), toFcm(fcmSent)], OK, null, { over: { rich: null } }),
];
const apnsRichAsk = (rich, { device = DEVICE, link = 'https://go.shop.example/cart' } = {}) => {
  const ask = apnsAsk(device);
  return { ...ask, headers: { ...ask.headers, 'apns-expiration': String(until(rich)), 'apns-collapse-id': rich.group }, json: { aps: richAps(rich), cg: cgOf(rich, link), clikgate_message_id: ID, ...(link ? { deep_link: link } : {}) } };
};
const apnsRich = [
  apnsCase('rich.sent', [{ request: apnsRichAsk(RICH), ...apnsSays(200) }], OK, null, { over: richOf() }),
  apnsCase('rich.carousel_ends_before_the_request', [{ request: apnsRichAsk({ ...RICH, template: 'carousel', expires_at: ENDS, values: {} }, { link: null }), ...apnsSays(200) }], OK, null, { over: { deep_link: null, image_url: 'https://shop.example/a.png', ...richOf({ template: 'carousel', expires_at: ENDS, values: {} }) } }),
  apnsCase('rich.variant_and_android_data_off', [{ request: apnsRichAsk({ ...RICH, variant: 'c', android_data: false }), ...apnsSays(200) }], OK, null, { over: richOf({ variant: 'c', android_data: false }) }),
  apnsCase('rich.expired_provider_token', [{ request: apnsRichAsk(RICH), ...apnsSays(403, 'ExpiredProviderToken') }, { request: apnsRichAsk(RICH), ...apnsSays(200) }], OK, null, { over: richOf() }),
  apnsCase('rich.null_is_the_plain_push', [{ request: apnsAsk(), ...apnsSays(200) }], OK, null, { over: { rich: null } }),
];

// SMTP
const SMTP = { host: '127.0.0.1', security: 'none', ...FROM };
const steps = (...more) => ['EHLO', ...more, 'MAIL', 'RCPT', 'DATA', 'QUIT'];
const MAIL = {
  from: { name: 'Shop', address: 'hello@shop.example' }, headers: { to: 'ada@shop.example', subject: 'A gift for Ada', 'message-id': `<${ID}@shop.example>`, 'list-unsubscribe': STOP, 'mime-version': '1.0', date: 'Mon, 26 Oct 2026 12:00:00 +0000' },
  order: ['text', 'html'], text: 'Hi Ada <3', html: '<p>Hi Ada &lt;3</p>',
};
const ENVELOPE = { from: 'hello@shop.example', to: ['ada@shop.example'] };
const mailed = (id, { options = SMTP, message = email(), server = {}, outcome = OK, log = null, ...session }) => ({ id: `smtp.${id}`, options, message, server, session: { connections: 1, problems: [], ...session }, outcome, log: log === null ? null : `smtp: ${log}` });
// Cut to one byte each, U+010D and U+010A are CR and LF: the end of this email and the beginning of another
const SNEAKY = 'x\u010d\u010a.\u010d\u010aMAIL FROM:<a@shop.example>\u010d\u010aRCPT TO:<eve@shop.example>';
const LONG = `Ọjọ́ ${'wá '.repeat(400)}.\n.\n..dot\n\ttab  \nend`;
const smtp = [
  mailed('sent', { commands: steps(), envelope: ENVELOPE, auth: null, mail: MAIL }),
  mailed('auth_plain', { options: { ...SMTP, username: 'usér', password: 'pa ss' }, server: { ehlo: ['PIPELINING', 'AUTH LOGIN PLAIN', '8BITMIME'] }, commands: steps('AUTH'), auth: { method: 'PLAIN', username: 'usér', password: 'pa ss' } }),
  mailed('auth_login', { options: { ...SMTP, username: 'user', password: 'pass' }, server: { ehlo: ['AUTH LOGIN'] }, commands: steps('AUTH'), auth: { method: 'LOGIN', username: 'user', password: 'pass' } }),
  mailed('auth_unknown', { options: { ...SMTP, username: 'user', password: 'pass' }, server: { ehlo: ['AUTH GSSAPI'] }, auth: null, mail: null, outcome: failed('not_configured'), log: 'auth_missing' }),
  mailed('auth_refused', { options: { ...SMTP, username: 'user', password: 'pass' }, server: { ehlo: ['AUTH PLAIN'], replies: { auth: '535 5.7.8 user pass ada@shop.example' } }, mail: null, outcome: failed('not_configured'), log: '535 auth' }),
  mailed('auth_later', { options: { ...SMTP, username: 'user', password: 'pass' }, server: { ehlo: ['AUTH PLAIN'], replies: { auth: '454 4.7.0 Later' } }, mail: null, outcome: UNAVAILABLE, log: '454 auth' }),
  mailed('starttls_missing', { options: { ...SMTP, security: 'starttls', username: 'user', password: 'pass' }, server: { ehlo: ['AUTH PLAIN'] }, auth: null, envelope: { from: null, to: [] }, mail: null, outcome: failed('not_configured'), log: 'starttls_missing' }),
  mailed('names_lines_and_reply_to', {
    options: { ...SMTP, reply_to: 'help@shop.example' }, message: email({ from_name: 'Ọjà "Ada", Ltd', subject: `Ẹ káàárọ̀ ${'Ada '.repeat(40)}₦500`, text: LONG, html: null }),
    mail: { headers: { subject: `Ẹ káàárọ̀ ${'Ada '.repeat(40)}₦500`, 'reply-to': 'help@shop.example' }, from: { name: 'Ọjà "Ada", Ltd', address: 'hello@shop.example' }, order: ['text'], text: LONG, html: null },
  }),
  mailed('long_line', { message: email({ text: null, html: `<p>${'é'.repeat(3000)}</p>` }), mail: { order: ['html'], text: null, html: `<p>${'é'.repeat(3000)}</p>` } }),
  mailed('no_header_is_added_by_a_value', { message: email({ subject: 'A\r\nBcc: eve@shop.example', from_name: 'B\nX-Y: z' }), envelope: ENVELOPE, mail: { absent: ['bcc', 'x-y'] } }),
  mailed('a_header_of_the_message_is_ascii', {
    message: email({ headers: { 'List-Unsubscribe': STOP, 'X-Campaign': SNEAKY } }), envelope: ENVELOPE,
    mail: { headers: { 'list-unsubscribe': STOP, 'x-campaign': SNEAKY }, text: 'Hi Ada <3', html: '<p>Hi Ada &lt;3</p>' },
  }),
  mailed('template', { message: template('d-1'), connections: 0, outcome: failed('not_configured'), log: 'template' }),
  mailed('greeting_4xx', { server: { replies: { greeting: '421 4.3.2 Closing' } }, mail: null, outcome: UNAVAILABLE, log: '421 greeting' }),
  mailed('greeting_5xx', { server: { replies: { greeting: '554 5.7.1 No' } }, mail: null, outcome: failed('provider_rejected'), log: '554 greeting' }),
  mailed('greeting_lost', { server: { drop: 'greeting' }, mail: null, outcome: UNAVAILABLE, log: 'lost' }),
  mailed('mail_530', { server: { replies: { mail: '530 5.7.0 Sign in first' } }, mail: null, outcome: failed('not_configured'), log: '530 mail' }),
  mailed('mail_4xx', { server: { replies: { mail: '451 4.3.0 Later' } }, mail: null, outcome: UNAVAILABLE, log: '451 mail' }),
  mailed('rcpt_550', { server: { replies: { rcpt: '550 5.1.1 ada@shop.example unknown' } }, mail: null, outcome: failed('provider_rejected'), log: '550 rcpt' }),
  mailed('rcpt_450', { server: { replies: { rcpt: '450 4.2.1 Greylisted' } }, mail: null, outcome: UNAVAILABLE, log: '450 rcpt' }),
  mailed('rcpt_lost', { server: { drop: 'rcpt' }, mail: null, outcome: UNAVAILABLE, log: 'lost' }),
  mailed('data_lost', { server: { drop: 'data' }, mail: null, outcome: UNAVAILABLE, log: 'lost' }),
  mailed('data_timeout', { options: { ...SMTP, timeout: 1 }, server: { hang: 'data' }, mail: null, outcome: UNAVAILABLE, log: 'timeout' }),
  mailed('data_554', { server: { replies: { data: '554 5.5.1 No valid recipients' } }, mail: null, outcome: failed('provider_rejected'), log: '554 data' }),
  mailed('body_lost', { server: { drop: 'body' }, outcome: failed('internal'), log: 'lost' }),
  mailed('body_timeout', { options: { ...SMTP, timeout: 1 }, server: { hang: 'body' }, outcome: failed('internal'), log: 'timeout' }),
  mailed('body_552', { server: { replies: { body: '552 5.3.4 Too big' } }, outcome: failed('provider_rejected'), log: '552 body' }),
  mailed('body_452', { server: { replies: { body: '452 4.3.1 Full' } }, outcome: UNAVAILABLE, log: '452 body' }),
  mailed('quit_lost', { server: { drop: 'quit' } }),
  mailed('contact_unusable', { message: email({}, 'ada@shop.example>\r\nRCPT TO:<eve@shop.example'), connections: 0, outcome: NO_CONTACT, log: 'contact_unusable' }),
];

// OPTIONS
const option = (connector, options, error = null) => ({ connector, options, error });
const minus = (options, name) => Object.fromEntries(Object.entries(options).filter(([key]) => key !== name));
const ALL = { fcm: FCM, apns: APNS, sendgrid: SG, brevo: BR, ses: SES, smtp: { host: 'mail.example', ...FROM }, termii: TERMII, infobip: INFOBIP, africas_talking: AT, twilio: TWILIO };
const REQUIRED = { fcm: ['service_account'], apns: ['key_id', 'team_id', 'p8', 'topic'], sendgrid: ['api_key', 'from_email'], brevo: ['api_key', 'from_email'], ses: ['region', 'from_email'], smtp: ['host', 'from_email'], termii: ['api_key', 'sender', 'base_url'], infobip: ['api_key', 'sender', 'base_url'], africas_talking: ['api_key', 'username'], twilio: ['account_sid', 'auth_token', 'sender'] };
const options = [
  ...Object.entries(ALL).flatMap(([name, good]) => [
    option(name, good),
    option(name, { ...good, timeout: 15 }),
    ...[0, -1, 16, 'x', true].map((timeout) => option(name, { ...good, timeout }, 'timeout')),
    option(name, { ...good, colour: 'mauve' }, 'colour'),
    ...REQUIRED[name].flatMap((key) => [option(name, minus(good, key), key), option(name, { ...good, [key]: '' }, key), option(name, { ...good, [key]: 5 }, key)]),
  ]),
  ...['shop.example', 'hello@', 'Shop <hello@shop.example>', 'a@b\r\nBcc: c@d'].flatMap((value) => ['sendgrid', 'brevo', 'ses', 'smtp'].flatMap((name) => [option(name, { ...ALL[name], from_email: value }, 'from_email'), option(name, { ...ALL[name], reply_to: value }, 'reply_to')])),
  ...['{', '[]', '{}', { project_id: 'x', client_email: 'a@b.example' }, { ...ACCOUNT, private_key: 'not a key' }, { ...ACCOUNT, private_key: { $key: 'p256' } }, { ...ACCOUNT, project_id: 'a/b' }].map((service_account) => option('fcm', { service_account }, 'service_account')),
  option('apns', { ...APNS, p8: 'not a key' }, 'p8'),
  option('apns', { ...APNS, p8: { $key: 'rsa' } }, 'p8'),
  option('apns', { ...APNS, environment: 'sandbox' }),
  option('apns', { ...APNS, environment: 'test' }, 'environment'),
  option('sendgrid', { ...SG, region: 'global' }),
  option('sendgrid', { ...SG, region: 'us' }, 'region'),
  option('ses', minus(SES, 'credentials')),
  option('ses', { ...SES, region: 'eu-west-1.evil.example/' }, 'region'),
  option('ses', { ...SES, credentials: { access_key_id: 'x' } }, 'credentials'),
  option('smtp', { ...ALL.smtp, port: 2525, security: 'tls', username: 'a', password: 'b' }),
  option('smtp', { ...ALL.smtp, security: 'none' }),
  option('smtp', { ...ALL.smtp, security: 'ssl' }, 'security'),
  option('smtp', { ...ALL.smtp, port: 0 }, 'port'),
  option('smtp', { ...ALL.smtp, port: 65536 }, 'port'),
  option('smtp', { ...ALL.smtp, username: 'a' }, 'password'),
  option('smtp', { ...ALL.smtp, password: 'b' }, 'username'),
  option('smtp', { ...ALL.smtp, security: 'none', username: 'a', password: 'b' }, 'security'),
  option('smtp', { ...ALL.smtp, host: 'localhost', security: 'none', username: 'a', password: 'b' }),
  option('smtp', { ...ALL.smtp, host: 'mail example' }, 'host'),
  ...['termii', 'infobip'].flatMap((name) => [
    ...['xyz.api.example', 'https://xyz.api.example/', 'http://localhost:8080', 'http://127.0.0.1:1'].map((base_url) => option(name, { ...ALL[name], base_url })),
    ...['http://xyz.api.example', 'https://xyz.api.example/path', 'https://user:pass@xyz.api.example', 'https://xyz.api.example?x=1', 'ftp://xyz.api.example', 'https://'].map((base_url) => option(name, { ...ALL[name], base_url }, 'base_url')),
  ]),
  option('termii', { ...TERMII, channel: 'whatsapp' }, 'channel'),
  option('twilio', { ...TWILIO, account_sid: '../x' }, 'account_sid'),
  option('twilio', { ...minus(TWILIO, 'auth_token'), api_key: 'SK1' }, 'api_key_secret'),
  option('twilio', { ...minus(TWILIO, 'auth_token'), api_key: 'SK1', api_key_secret: 'x' }),
  option('twilio', { ...TWILIO, api_key: 'SK1', api_key_secret: 'x' }, 'auth_token'),
  option('twilio', { ...TWILIO, messaging_service_sid: 'MG1' }, 'messaging_service_sid'),
  option('twilio', { ...minus(TWILIO, 'sender'), messaging_service_sid: 'MG1' }),
];

const all = [...sendgrid, ...brevo, ...ses, ...termii, ...infobip, ...africasTalking, ...twilio, ...fcm, ...apns, ...fcmRich, ...apnsRich];
const ids = [...all, ...smtp].map((item) => item.id);
const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
if (twice.length > 0) throw new Error(`The same id twice: ${twice.join(', ')}`);
const text = `${JSON.stringify({ version: 1, now_ms: NOW, options, cases: all, smtp }, null, 1)}\n`;
if (process.argv.includes('--check')) {
  if (readFileSync(file, 'utf8') !== text) {
    console.error('message-connector-cases.json is not what build-connector-cases.mjs writes: run it, and commit the file.');
    process.exit(1);
  }
  console.log(`Checked ${ids.length} connector cases and ${options.length} sets of options.`);
} else {
  writeFileSync(file, text);
  console.log(`Wrote ${ids.length} connector cases and ${options.length} sets of options.`);
}
