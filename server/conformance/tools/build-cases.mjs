#!/usr/bin/env node
// Authoring source for the conformance cases. Writes ../cases/*.json (the language-neutral artefact
// every runner reads). Hashes and webhook signatures are computed here so they are always right.
//
//   node server/conformance/tools/build-cases.mjs          # write the JSON files
//   node server/conformance/tools/build-cases.mjs --check  # fail if the JSON files are out of date
//
// Edit this file, run it, commit both. See ../README.md for the case format.

import { createHmac } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'cases');
const check = process.argv.includes('--check');

const NOW_MS = 1_793_016_000_000; // 2026-10-26T12:00:00Z
const NOW_S = NOW_MS / 1000;
const KEY = 'cg_test_conformance0000000000';
const LIVE_KEY = 'cg_live_conformance0000000000';

const CLICK = 'clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6';
const CLICK2 = 'clk_01JCK8Z9V7Q4M2N6P8R0S2T4W7';
const LINK = 'lnk_01JCK8Z9V7Q4M2N6P8R0S2T4AA';

// `status` is the GoalStatus (counted | waiting | refused, and received); the conversion state that
// was in `status` is `event_status`; plus goal_kind, value_ignored and payment.
const goalEvent = (over = {}) => ({
  object: 'goal_event',
  id: 'cnv_01JCK8Z9V7Q4M2N6P8R0S2T4GE',
  status: 'counted',
  reason: null,
  goal_kind: 'standard',
  counted: true,
  value_ignored: false,
  event_status: 'attributed',
  goal: 'account_opened',
  reference: 'APP-55231',
  value: '2000000',
  currency: 'NGN',
  reversed_value: null,
  first_for_click: true,
  is_first: true,
  unattributed_reason: null,
  duplicate_of_id: null,
  attributed_to: { link_id: LINK, campaign_id: 'cmp_01JCK8Z9V7Q4M2N6P8R0S2T4CP', clicked_at: '2026-10-22T18:01:12Z' },
  occurred_at: '2026-10-23T09:12:00Z',
  received_at: '2026-10-23T09:12:01Z',
  livemode: false,
  payment: null,
  ...over,
});
const link = (over = {}) => ({
  object: 'link',
  id: LINK,
  short_url: 'https://dev.ciz.to/spring',
  domain: 'dev.ciz.to',
  slug: 'spring',
  status: 'active',
  destination_url: 'https://example.com/spring',
  fallback_url: null,
  title: 'Spring sale',
  og_title: null,
  og_image_url: null,
  tags: [],
  metadata: {},
  warnings: [],
  created_at: '2026-10-26T11:00:00Z',
  updated_at: '2026-10-26T11:00:00Z',
  livemode: false,
  ...over,
});
const NO_PREVIEW = { code: 'no_preview', message: 'Add a preview title and image. In WhatsApp and social apps, people look at the preview more than the link.', param: null };
const changeRequest = {
  object: 'link_change_request',
  id: 'lcr_01JCK8Z9V7Q4M2N6P8R0S2T4CR',
  link_id: LINK,
  status: 'pending',
  from_url: 'https://example.com/spring',
  to_url: 'https://example.com/summer',
  requested_by: 'key_01JCK8Z9V7Q4M2N6P8R0S2T4KY',
  requested_by_type: 'api_key',
  decided_by: null,
  decided_at: null,
  decision_note: null,
  expires_at: '2026-11-02T12:00:00Z',
  created_at: '2026-10-26T12:00:00Z',
  livemode: false,
}; // backend LinkChangeRequestInfoResponse
const click = {
  object: 'click',
  id: CLICK,
  pending: false,
  occurred_at: '2026-10-22T18:01:12Z',
  link: { id: LINK },
  campaign: null,
  country: 'NG',
  device_type: 'mobile',
  is_suspected_bot: false,
  livemode: false,
};
const config = (over = {}) => ({
  mode: 'test',
  organization_id: 'org_01JCK8Z9V7Q4M2N6P8R0S2T4OR',
  private_mode: false,
  click_id_param: 'cgid',
  goals: [
    { key: 'account_opened', value_mode: 'optional', default_currency: 'NGN' },
    { key: 'signup', value_mode: 'none', default_currency: 'NGN' },
    { key: 'loan_disbursed', value_mode: 'required', default_currency: 'NGN' },
    { key: 'order_paid', value_mode: 'optional', default_currency: 'NGN' },
  ],
  minimum_sdk_versions: { node: '1.0.0', python: '1.0.0', php: '1.0.0', java: '1.0.0', dotnet: '1.0.0', go: '1.0.0' },
  ...over,
});
const err = (status, type, code, message, param = null, request_id = 'req_01JCK8Z9V7Q4M2N6P8R0S2T4RQ', extra = {}) => ({
  status,
  headers: { 'x-request-id': request_id || 'req_header' },
  json: { error: { type, code, message, param, request_id, ...extra } },
});
const ok = (json, status = 200, headers = {}) => ({ status, json, headers: { 'x-request-id': 'req_ok', ...headers } });

const GOAL_POST = { method: 'POST', path: '/v1/goals/events' };
const BATCH_POST = { method: 'POST', path: '/v1/goals/events/batch' };
const CONFIG_GET = { method: 'GET', path: '/v1/server-sdk/config', query: {} };

const files = {};
const add = (suite, description, list) => {
  files[suite] = { suite, description, cases: list };
};

// ---------------------------------------------------------------------------------------------
add('client', 'Construction, configuration errors, default headers, paths and request IDs (SPEC 3, 4, 5)', [
  {
    id: 'client.headers.get',
    description: 'A GET carries Authorization, User-Agent and Accept, and no Idempotency-Key or Content-Type',
    responses: [ok(click)],
    steps: [{ call: 'clicks.get', args: { id: CLICK }, expect: { result: { id: CLICK, object: 'click' } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/clicks/${CLICK}`, query: {}, absent_headers: ['idempotency-key', 'content-type'], no_body: true }] },
  },
  {
    id: 'client.base_url.trailing_slash',
    description: 'A trailing slash on base_url is removed',
    base_url_suffix: '/',
    responses: [ok(click)],
    steps: [{ call: 'clicks.get', args: { id: CLICK } }],
    expect: { requests: [{ method: 'GET', path: `/v1/clicks/${CLICK}` }] },
  },
  {
    id: 'client.mode.test',
    description: 'The mode comes from the key prefix: cg_test_ is test',
    steps: [{ call: 'client.mode', expect: { result: { value: 'test' } } }],
    expect: { requests: [] },
  },
  {
    id: 'client.mode.live',
    description: 'The mode comes from the key prefix: cg_live_ is live',
    client: { api_key: LIVE_KEY },
    steps: [{ call: 'client.mode', expect: { result: { value: 'live' } } }],
    expect: { requests: [] },
  },
  {
    id: 'client.config_error.missing_api_key',
    description: 'No api_key and no CLIKGATE_API_KEY: ConfigurationError at construction',
    client: { api_key: null },
    steps: [],
    expect: { construct_error: { class: 'ConfigurationError', code: 'missing_api_key', http_status: null }, requests: [] },
  },
  ...[
    ['mobile_sdk_key', 'cg_sdk_live_abc123'],
    ['site_key', 'cg_site_live_abc123'],
    ['cli_token', 'cg_cli_abc123'],
    ['foreign_key', 'sk_live_abc123'],
  ].map(([name, k]) => ({
    id: `client.config_error.${name}`,
    description: `A ${name.replace(/_/g, ' ')} is not a server API key: ConfigurationError, and the message never contains the key`,
    client: { api_key: k },
    steps: [],
    expect: { construct_error: { class: 'ConfigurationError', code: 'invalid_api_key', message_excludes: [k] }, requests: [] },
  })),
  {
    id: 'client.config_error.insecure_base_url',
    description: 'http:// is refused except for localhost, 127.0.0.1 and [::1]',
    client: { base_url: 'http://api.example.com' },
    steps: [],
    expect: { construct_error: { class: 'ConfigurationError', code: 'invalid_option' }, requests: [] },
  },
  {
    id: 'client.config_error.max_retries',
    description: 'max_retries must be 0-10',
    client: { max_retries: 11 },
    steps: [],
    expect: { construct_error: { class: 'ConfigurationError', code: 'invalid_option' }, requests: [] },
  },
  {
    id: 'client.config_error.click_id_param',
    description: 'click_id_param must match ^[A-Za-z0-9_]{1,32}$',
    client: { click_id_param: 'bad-param!' },
    steps: [],
    expect: { construct_error: { class: 'ConfigurationError', code: 'invalid_option' }, requests: [] },
  },
  {
    id: 'client.path.encoding',
    description: 'Path parameters are percent-encoded',
    responses: [ok(link())],
    steps: [{ call: 'links.get', args: { id: 'lnk_a/b c' } }],
    expect: { requests: [{ method: 'GET', path: '/v1/links/lnk_a%2Fb%20c' }] },
  },
  {
    id: 'client.request_id.from_header',
    description: 'request_id falls back to the X-Request-Id header when the body has none',
    client: { max_retries: 0 },
    responses: [{ status: 404, headers: { 'x-request-id': 'req_from_header' }, json: { error: { type: 'not_found', code: 'resource_missing', message: 'No such click.', param: 'click_id', request_id: null } } }],
    steps: [{ call: 'clicks.get', args: { id: CLICK }, expect: { error: { class: 'NotFoundError', request_id: 'req_from_header', http_status: 404 } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/clicks/${CLICK}` }] },
  },
  {
    id: 'client.idempotency_key.override',
    description: 'An explicit idempotency_key request option is sent as given',
    responses: [ok(link(), 201)],
    steps: [{ call: 'links.create', args: { params: { destination_url: 'https://example.com/spring' }, idempotency_key: 'my-own-key-1' } }],
    expect: { requests: [{ method: 'POST', path: '/v1/links', headers: { 'idempotency-key': 'my-own-key-1' }, json: { destination_url: 'https://example.com/spring' } }] },
  },
  {
    id: 'client.idempotency_key.refused',
    description: 'An idempotency_key that is not 1 to 255 visible ASCII characters (a space, a line break, a control character, a non-ASCII letter, too long) is refused locally with invalid_argument; nothing is sent',
    steps: ['two words', 'line\r\nbreak', 'new\nline', 'tab\there', 'nul\u0000', 'del\u007f', 'caf\u00e9', 'k'.repeat(256)].map((key) => (
      { call: 'links.create', args: { params: { destination_url: 'https://example.com/spring' }, idempotency_key: key }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'idempotency_key', http_status: null } } }
    )),
    expect: { requests: [] },
  },
  {
    id: 'client.idempotency_key.longest',
    description: 'An idempotency_key of 255 visible ASCII characters is sent as given',
    responses: [ok(link(), 201)],
    steps: [{ call: 'links.create', args: { params: { destination_url: 'https://example.com/spring' }, idempotency_key: '!~'.repeat(127) + 'k' } }],
    expect: { requests: [{ method: 'POST', path: '/v1/links', headers: { 'idempotency-key': '!~'.repeat(127) + 'k' } }] },
  },
  {
    id: 'client.dot_id',
    description: 'An id of "." or ".." would change the path, so it is refused locally with invalid_argument; nothing is sent',
    steps: ['.', '..'].map((id) => ({ call: 'links.get', args: { id }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', http_status: null } } })),
    expect: { requests: [] },
  },
  {
    id: 'client.dots_in_id',
    description: 'An id that only contains dots among other characters is sent as given',
    responses: [ok(link())],
    steps: [{ call: 'links.get', args: { id: '...' } }],
    expect: { requests: [{ method: 'GET', path: '/v1/links/...' }] },
  },
  {
    id: 'client.empty_id',
    description: 'An empty id is refused locally with invalid_argument',
    steps: [{ call: 'links.get', args: { id: '' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', http_status: null } } }],
    expect: { requests: [] },
  },
]);

// ---------------------------------------------------------------------------------------------
const errCase = (id, description, response, expectError, { call = 'clicks.get', args = { id: CLICK }, max_retries = 0, requests = 1 } = {}) => ({
  id: `errors.${id}`,
  description,
  client: { max_retries },
  responses: Array.from({ length: requests }, () => response),
  steps: [{ call, args, expect: { error: expectError } }],
  expect: { requests: Array.from({ length: requests }, () => ({})) },
});
add('errors', 'Error envelope → typed errors (SPEC 5)', [
  errCase('400', '400 → InvalidRequestError', err(400, 'invalid_request', 'bad_request', 'Bad request.', 'limit'), { class: 'InvalidRequestError', code: 'bad_request', http_status: 400, param: 'limit', type: 'invalid_request', request_id: 'req_01JCK8Z9V7Q4M2N6P8R0S2T4RQ' }),
  errCase('401', '401 → AuthenticationError', err(401, 'authentication', 'invalid_credentials', 'Invalid credentials.'), { class: 'AuthenticationError', code: 'invalid_credentials', http_status: 401 }),
  errCase('403', '403 → PermissionError (extra envelope keys are kept in raw)', err(403, 'permission', 'plan_upgrade_required', 'Upgrade to use this.', null, 'req_1', { required_plan: 'growth' }), { class: 'PermissionError', code: 'plan_upgrade_required', http_status: 403 }),
  errCase('404', '404 → NotFoundError with param and request_id', err(404, 'not_found', 'resource_missing', 'No such click.', 'click_id', 'req_404'), { class: 'NotFoundError', code: 'resource_missing', param: 'click_id', request_id: 'req_404' }),
  errCase('409.conflict', '409 → ConflictError', err(409, 'conflict', 'slug_conflict', 'That slug is taken.', 'slug'), { class: 'ConflictError', code: 'slug_conflict', http_status: 409 }, { call: 'links.create', args: { params: { destination_url: 'https://example.com', slug: 'spring' } } }),
  errCase('409.link_locked', '409 link_locked → LinkLockedError (a ConflictError), never retried', err(409, 'conflict', 'link_locked', 'This link is locked.', 'destination_url'), { class: 'LinkLockedError', code: 'link_locked', http_status: 409 }, { call: 'links.update', args: { id: LINK, params: { destination_url: 'https://example.com/new' } }, max_retries: 3 }),
  errCase('409.idempotency_reused', '409 type idempotency → IdempotencyError', err(409, 'idempotency', 'idempotency_key_reused', 'This Idempotency-Key was already used with a different request.'), { class: 'IdempotencyError', code: 'idempotency_key_reused' }, { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-55231', value: '2000000' }, max_retries: 3 }),
  errCase('409.idempotency_in_progress', '409 idempotency_request_in_progress is not retried', err(409, 'idempotency', 'idempotency_request_in_progress', 'A request with this Idempotency-Key is still being processed.'), { class: 'IdempotencyError', code: 'idempotency_request_in_progress' }, { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-55231' }, max_retries: 3 }),
  errCase('410.goal_archived', '410 goal_archived → InvalidRequestError', err(410, 'invalid_request', 'goal_archived', 'This goal is archived and no longer accepts events.', 'goal'), { class: 'InvalidRequestError', code: 'goal_archived', http_status: 410, param: 'goal' }, { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1' }, max_retries: 3 }),
  errCase('422.invalid_value', '422 → InvalidRequestError with param', err(422, 'invalid_request', 'invalid_value', 'Too many decimal places for NGN.', 'value'), { class: 'InvalidRequestError', code: 'invalid_value', http_status: 422, param: 'value' }, { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', value: '1.005' }, max_retries: 3 }),
  errCase('422.private_mode_field_rejected', 'The server-side private-mode refusal → PrivateModeFieldRejectedError with field', err(422, 'invalid_request', 'private_mode_field_rejected', 'Private mode is on: metadata is not accepted.', 'metadata'), { class: 'PrivateModeFieldRejectedError', code: 'private_mode_field_rejected', field: 'metadata', param: 'metadata', http_status: 422 }, { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', metadata: { plan: 'gold' } }, max_retries: 3 }),
  errCase('429', '429 → RateLimitError with retry_after (no retries left)', { ...err(429, 'rate_limited', 'rate_limit_exceeded', 'Too many requests. Retry later.'), headers: { 'retry-after': '7', 'x-request-id': 'req_429' } }, { class: 'RateLimitError', code: 'rate_limit_exceeded', retry_after: 7, http_status: 429 }),
  errCase('500', '500 → ServerError', err(500, 'server', 'internal_error', 'Something went wrong.'), { class: 'ServerError', code: 'internal_error', http_status: 500 }),
  errCase('502.html', 'A non-JSON 502 → ServerError code http_502', { status: 502, headers: { 'content-type': 'text/html' }, body_text: '<html><body>Bad gateway</body></html>' }, { class: 'ServerError', code: 'http_502', http_status: 502, message: { $regex: '^HTTP 502' }, request_id: null }),
  errCase('501.not_retried', '501 is not retryable', err(501, 'server', 'not_implemented', 'Not implemented.'), { class: 'ServerError', code: 'not_implemented', http_status: 501 }, { max_retries: 3 }),
  // Only 429, 500, 502, 503 and 504 are retried (SPEC 6): every other 5xx is a ServerError at once.
  ...[505, 507, 508, 511, 599].map((status) =>
    errCase(`${status}.not_retried`, `${status} is not retryable (only 429, 500, 502, 503 and 504 are)`, err(status, 'server', `http_${status}`, 'Server error.'), { class: 'ServerError', code: `http_${status}`, http_status: status }, { max_retries: 3 }),
  ),
  errCase('418.text', 'An unknown 4xx with a text body → InvalidRequestError code http_418', { status: 418, headers: { 'content-type': 'text/plain' }, body_text: "I'm a teapot" }, { class: 'InvalidRequestError', code: 'http_418', http_status: 418 }, { max_retries: 3 }),
  errCase('302.not_followed', 'Redirects are never followed → ServerError unexpected_status', { status: 302, headers: { location: 'https://example.com/elsewhere' }, body_text: '' }, { class: 'ServerError', code: 'unexpected_status', http_status: 302 }, { max_retries: 3 }),
  errCase('422.test_destination_not_allowed', 'Test link to a stranger\'s site → InvalidRequestError with allowed and doc_url', err(422, 'invalid_request', 'test_destination_not_allowed', 'Test links can point to Clikgate\'s test pages, your verified websites, your own computer or Wi-Fi, or a verified tunnel.', 'destination_url', 'req_tl', { allowed: ['clikgate_test_page', 'verified_site', 'local_address', 'verified_tunnel'], doc_url: 'https://clikgate.com/docs/test-mode#test-links' }), { class: 'InvalidRequestError', code: 'test_destination_not_allowed', http_status: 422, param: 'destination_url', allowed: ['clikgate_test_page', 'verified_site', 'local_address', 'verified_tunnel'], doc_url: 'https://clikgate.com/docs/test-mode#test-links' }, { call: 'links.create', args: { params: { destination_url: 'https://someone-else.example/' } }, max_retries: 3 }),
  errCase('403.test_link_limit_reached', 'Too many active test links → PermissionError with limit', err(403, 'permission', 'test_link_limit_reached', 'Test mode allows 200 active test links. Archive some before creating more.', null, 'req_tl2', { limit: 200 }), { class: 'PermissionError', code: 'test_link_limit_reached', http_status: 403, limit: 200 }, { call: 'links.create', args: { params: { destination_url: 'clikgate-test:inspect' } }, max_retries: 3 }),
  errCase('422.https_required', 'Link safety: an http:// destination on an HTTPS-only organisation → InvalidRequestError https_required', err(422, 'invalid_request', 'https_required', "This organisation's links point only to https:// destinations.", 'destination_url'), { class: 'InvalidRequestError', code: 'https_required', http_status: 422, param: 'destination_url' }, { call: 'links.create', args: { params: { destination_url: 'http://example.com/spring' } }, max_retries: 3 }),
  errCase('422.destination_not_allowlisted', 'Link safety: a destination outside the allowlist → InvalidRequestError destination_not_allowlisted', err(422, 'invalid_request', 'destination_not_allowlisted', 'other.example is not on your destination allowlist.', 'destination_url'), { class: 'InvalidRequestError', code: 'destination_not_allowlisted', http_status: 422, param: 'destination_url' }, { call: 'links.update', args: { id: LINK, params: { destination_url: 'https://other.example/' } }, max_retries: 3 }),
  errCase('422.domain_mode_mismatch', 'A live domain on a test link → InvalidRequestError domain_mode_mismatch', err(422, 'invalid_request', 'domain_mode_mismatch', 'Test-mode links always use dev.ciz.to.', 'domain'), { class: 'InvalidRequestError', code: 'domain_mode_mismatch', param: 'domain', allowed: null, doc_url: null }, { call: 'links.create', args: { params: { destination_url: 'clikgate-test:inspect', domain: 'ciz.to' } }, max_retries: 3 }),
  errCase('403.plan_limit_reached', 'Plan allowance used up → PermissionError with required_plan', err(403, 'permission', 'plan_limit_reached', 'Your Starter plan includes 1 custom domain. Upgrade to add more.', 'custom_domains', 'req_pl', { required_plan: 'growth' }), { class: 'PermissionError', code: 'plan_limit_reached', param: 'custom_domains', required_plan: 'growth' }, { call: 'links.create', args: { params: { destination_url: 'https://example.com', domain: 'go.example.com' } }, max_retries: 3 }),
  errCase('403.cli_scope', 'A setup-command token used on an API-key endpoint → PermissionError cli_scope', err(403, 'permission', 'cli_scope', 'Setup command tokens can only set up apps: this endpoint needs a dashboard session or an API key.'), { class: 'PermissionError', code: 'cli_scope', http_status: 403, required_plan: null, limit: null }, { max_retries: 3 }),
  errCase('network', 'A reset connection → NetworkError', { action: 'reset' }, { class: 'NetworkError', code: 'network_error', http_status: null }),
  {
    id: 'errors.timeout',
    description: 'A response slower than the timeout → TimeoutError',
    client: { max_retries: 0, timeout_ms: 300 },
    responses: [{ ...ok(click), delay_ms: 1500 }],
    steps: [{ call: 'clicks.get', args: { id: CLICK }, expect: { error: { class: 'TimeoutError', code: 'timeout', http_status: null } } }],
    expect: { requests: [{}] },
  },
]);

// ---------------------------------------------------------------------------------------------
const created = ok(goalEvent(), 201);
const created_minor = ok(goalEvent({ value: '2000000', value_minor: 200000000, currency: 'NGN' }), 201);
const send = { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-55231', click_id: CLICK, value: '2000000' } };
// Goal keys are a random UUID v4 per call (never a hash of the reference).
const k55231 = { $uuid4: true };
const srv = (code = 'unavailable', status = 503, headers = {}) => ({ ...err(status, 'server', code, 'Try again.'), headers: { 'x-request-id': 'req_5xx', ...headers } });
add('retries', 'Retries, full-jitter backoff and Retry-After (SPEC 6)', [
  {
    id: 'retries.503_then_success',
    description: 'Two 503s then 201: three requests with the same Idempotency-Key and body; sleeps 250, 500 with random 0.5',
    responses: [srv(), srv(), created],
    steps: [{ ...send, expect: { result: { counted: true } } }],
    expect: {
      requests: [
        { ...GOAL_POST, headers: { 'idempotency-key': k55231 } },
        { ...GOAL_POST, idempotency_key_same_as: 0 },
        { ...GOAL_POST, idempotency_key_same_as: 0 },
      ],
      sleeps_ms: [250, 500],
    },
  },
  {
    id: 'retries.jitter.zero',
    description: 'random() = 0 gives zero delays',
    random: [0],
    responses: [srv(), srv(), created],
    steps: [send],
    expect: { requests: [{}, {}, {}], sleeps_ms: [0, 0] },
  },
  {
    id: 'retries.jitter.high',
    description: 'random() = 0.999 gives floor(0.999 * 500 * 2^n)',
    random: [0.999],
    responses: [srv(), srv(), created],
    steps: [send],
    expect: { requests: [{}, {}, {}], sleeps_ms: [499, 999] },
  },
  {
    id: 'retries.jitter.sequence',
    description: 'Each retry draws a new random value',
    random: [0.1, 0.9, 0.5],
    responses: [srv(), srv(), srv(), created],
    steps: [send],
    expect: { requests: [{}, {}, {}, {}], sleeps_ms: [50, 900, 1000] },
  },
  {
    id: 'retries.exhausted',
    description: 'max_retries 3: four attempts, then the last error is thrown',
    responses: [srv(), srv(), srv(), srv('internal_error', 500)],
    steps: [{ ...send, expect: { error: { class: 'ServerError', code: 'internal_error', http_status: 500 } } }],
    expect: { requests: [{}, {}, {}, {}], sleeps_ms: [250, 500, 1000] },
  },
  {
    id: 'retries.cap',
    description: 'Backoff is capped at 20 s before jitter: with random 0.5 the 7th delay is 10000',
    client: { max_retries: 7 },
    responses: [srv(), srv(), srv(), srv(), srv(), srv(), srv(), created],
    steps: [send],
    expect: { requests: Array.from({ length: 8 }, () => ({})), sleeps_ms: [250, 500, 1000, 2000, 4000, 8000, 10000] },
  },
  {
    id: 'retries.disabled',
    description: 'max_retries 0: one attempt',
    client: { max_retries: 0 },
    responses: [srv()],
    steps: [{ ...send, expect: { error: { class: 'ServerError', http_status: 503 } } }],
    expect: { requests: [{}], sleeps_ms: [] },
  },
  ...[500, 502, 504].map((status) => ({
    id: `retries.${status}`,
    description: `${status} is retried`,
    responses: [srv('upstream', status), created],
    steps: [send],
    expect: { requests: [{}, { idempotency_key_same_as: 0 }], sleeps_ms: [250] },
  })),
  {
    id: 'retries.429.retry_after_seconds',
    description: '429 with Retry-After: 2 waits exactly 2000 ms (no jitter)',
    responses: [{ ...err(429, 'rate_limited', 'rate_limit_exceeded', 'Too many requests.'), headers: { 'retry-after': '2' } }, created],
    steps: [send],
    expect: { requests: [{}, { idempotency_key_same_as: 0 }], sleeps_ms: [2000] },
  },
  {
    id: 'retries.429.retry_after_too_long',
    description: 'Retry-After above 60 s: no retry, RateLimitError with retry_after',
    responses: [{ ...err(429, 'rate_limited', 'rate_limit_exceeded', 'Too many requests.'), headers: { 'retry-after': '120' } }],
    steps: [{ ...send, expect: { error: { class: 'RateLimitError', retry_after: 120 } } }],
    expect: { requests: [{}], sleeps_ms: [] },
  },
  {
    id: 'retries.429.retry_after_date',
    description: 'Retry-After as an HTTP-date is measured against the SDK clock (now 12:00:00 → 12:00:03 = 3000 ms)',
    responses: [{ ...err(429, 'rate_limited', 'rate_limit_exceeded', 'Too many requests.'), headers: { 'retry-after': 'Mon, 26 Oct 2026 12:00:03 GMT' } }, created],
    steps: [send],
    expect: { requests: [{}, {}], sleeps_ms: [3000] },
  },
  {
    id: 'retries.429.retry_after_invalid',
    description: 'An unparseable Retry-After is ignored: normal backoff',
    responses: [{ ...err(429, 'rate_limited', 'rate_limit_exceeded', 'Too many requests.'), headers: { 'retry-after': 'soon' } }, created],
    steps: [send],
    expect: { requests: [{}, {}], sleeps_ms: [250] },
  },
  {
    id: 'retries.429.no_retry_after',
    description: '429 without Retry-After uses backoff',
    responses: [err(429, 'rate_limited', 'rate_limit_exceeded', 'Too many requests.'), created],
    steps: [send],
    expect: { requests: [{}, {}], sleeps_ms: [250] },
  },
  {
    id: 'retries.503.retry_after',
    description: '503 with Retry-After: 1 waits 1000 ms',
    responses: [srv('unavailable', 503, { 'retry-after': '1' }), created],
    steps: [send],
    expect: { requests: [{}, {}], sleeps_ms: [1000] },
  },
  ...[
    [400, 'invalid_request', 'bad_request', 'InvalidRequestError'],
    [401, 'authentication', 'invalid_credentials', 'AuthenticationError'],
    [403, 'permission', 'insufficient_scope', 'PermissionError'],
    [404, 'not_found', 'goal_not_found', 'NotFoundError'],
    [422, 'invalid_request', 'invalid_value', 'InvalidRequestError'],
  ].map(([status, type, code, cls]) => ({
    id: `retries.no_retry.${status}`,
    description: `${status} is never retried`,
    responses: [err(status, type, code, 'No.')],
    steps: [{ ...send, expect: { error: { class: cls, code, http_status: status } } }],
    expect: { requests: [{}], sleeps_ms: [] },
  })),
  {
    id: 'retries.network_then_success',
    description: 'A reset connection is retried with the same key',
    responses: [{ action: 'reset' }, created],
    steps: [{ ...send, expect: { result: { counted: true } } }],
    expect: { requests: [{ headers: { 'idempotency-key': k55231 } }, { idempotency_key_same_as: 0 }], sleeps_ms: [250] },
  },
  {
    id: 'retries.timeout_then_success',
    description: 'A timeout is retried with the same key and body',
    client: { timeout_ms: 300 },
    responses: [{ ...created, delay_ms: 1500 }, created],
    steps: [{ ...send, expect: { result: { counted: true } } }],
    expect: { requests: [{ headers: { 'idempotency-key': k55231 } }, { idempotency_key_same_as: 0 }], sleeps_ms: [250] },
  },
  {
    id: 'retries.get',
    description: 'GETs are retried too (no Idempotency-Key)',
    responses: [srv('upstream', 502), ok(click)],
    steps: [{ call: 'clicks.get', args: { id: CLICK }, expect: { result: { id: CLICK } } }],
    expect: { requests: [{ method: 'GET' }, { method: 'GET' }], sleeps_ms: [250] },
  },
  {
    id: 'retries.random_key_reused',
    description: 'links.create retries reuse its random UUID v4 key',
    responses: [srv(), ok(link(), 201)],
    steps: [{ call: 'links.create', args: { params: { destination_url: 'https://example.com/spring' } } }],
    expect: { requests: [{ headers: { 'idempotency-key': { $uuid4: true } } }, { idempotency_key_same_as: 0 }], sleeps_ms: [250] },
  },
]);

// ---------------------------------------------------------------------------------------------
add('idempotency', 'Idempotency keys (SPEC 7)', [
  {
    id: 'idempotency.goal.random',
    description: 'goals.send: Idempotency-Key is a random UUID v4, not a hash of the reference',
    responses: [created],
    steps: [send],
    expect: { requests: [{ ...GOAL_POST, headers: { 'idempotency-key': { $uuid4: true } } }] },
  },
  {
    id: 'idempotency.goal.not_hash',
    description: 'The key is never sha256_hex(goal:reference), also for non-ASCII references',
    responses: [ok(goalEvent({ reference: 'ORD-ñ-東京-1' }), 201)],
    steps: [{ call: 'goals.send', args: { key: 'order_paid', reference: 'ORD-ñ-東京-1' } }],
    expect: { requests: [{ headers: { 'idempotency-key': { $uuid4: true } }, json: { goal: 'order_paid', reference: 'ORD-ñ-東京-1' } }] },
  },
  {
    id: 'idempotency.goal.same_twice',
    description: 'Sending the same goal and reference twice sends two different keys; the API answers 200 with the stored event, a success',
    responses: [created, ok(goalEvent({ counted: true }), 200)],
    steps: [send, { ...send, expect: { result: { id: 'cnv_01JCK8Z9V7Q4M2N6P8R0S2T4GE' } } }],
    expect: { requests: [{ headers: { 'idempotency-key': { $uuid4: true } } }, { headers: { 'idempotency-key': { $uuid4: true } }, idempotency_key_differs_from: 0 }] },
  },
  {
    id: 'idempotency.goal.retry_reuses_key',
    description: 'A 503 then 201: the retry of one goals.send call reuses its random key and body',
    responses: [srv(), created],
    steps: [{ ...send, expect: { result: { counted: true } } }],
    expect: { requests: [{ ...GOAL_POST, headers: { 'idempotency-key': { $uuid4: true } } }, { ...GOAL_POST, idempotency_key_same_as: 0 }], sleeps_ms: [250] },
  },
  {
    id: 'idempotency.goal.override',
    description: 'The idempotency_key request option overrides the random goal key',
    responses: [created],
    steps: [{ ...send, args: { ...send.args, idempotency_key: 'my-goal-key-1' } }],
    expect: { requests: [{ ...GOAL_POST, headers: { 'idempotency-key': 'my-goal-key-1' } }] },
  },
  {
    id: 'idempotency.reverse.random',
    description: 'Reversals use a random key per call (two identical partial refunds are legitimate)',
    responses: [ok(goalEvent()), ok(goalEvent())],
    steps: [
      { call: 'goals.reverse', args: { key: 'order_paid', reference: 'ORD-1', value: '500' } },
      { call: 'goals.reverse', args: { key: 'order_paid', reference: 'ORD-1', value: '500' } },
    ],
    expect: { requests: [{ headers: { 'idempotency-key': { $uuid4: true } } }, { headers: { 'idempotency-key': { $uuid4: true } }, idempotency_key_differs_from: 0 }] },
  },
  {
    id: 'idempotency.batch.random',
    description: 'goals.send_batch uses a random UUID v4',
    responses: [ok({ object: 'list', data: [{ index: 0, ok: true, status: 201, goal_event: goalEvent() }] })],
    steps: [{ call: 'goals.send_batch', args: { events: [{ goal: 'account_opened', reference: 'APP-55231' }] } }],
    expect: { requests: [{ ...BATCH_POST, headers: { 'idempotency-key': { $uuid4: true } } }] },
  },
  {
    id: 'idempotency.patch.random',
    description: 'PATCH sends a random UUID v4',
    responses: [ok(link())],
    steps: [{ call: 'links.update', args: { id: LINK, params: { title: 'Spring' } } }],
    expect: { requests: [{ method: 'PATCH', headers: { 'idempotency-key': { $uuid4: true } } }] },
  },
  {
    id: 'idempotency.conversion.random',
    description: 'conversions.create sends a random UUID v4',
    responses: [ok({ object: 'conversion', id: 'cnv_1' }, 201)],
    steps: [{ call: 'conversions.create', args: { params: { external_id: 'ORD-9', click_id: CLICK } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/conversions', headers: { 'idempotency-key': { $uuid4: true } } }] },
  },
  {
    id: 'idempotency.goal.sync_mode',
    description: 'goal() in sync mode sends one POST /v1/goals/events with a random UUID v4 key',
    client: { send_mode: 'sync' },
    responses: [created],
    steps: [{ call: 'goal', args: { key: 'account_opened', reference: 'APP-55231', click_id: CLICK } }, { call: 'flush', expect: { result: { value: true } } }],
    expect: { requests: [{ ...GOAL_POST, headers: { 'idempotency-key': k55231 }, json: { goal: 'account_opened', reference: 'APP-55231', click_id: CLICK } }], on_error: [] },
  },
]);

// ---------------------------------------------------------------------------------------------
const fmt = (id, value, expected, extra = {}) => ({
  id: `money.format.${id}`,
  description: `format_value(${JSON.stringify(value)}) → ${expected.error ? expected.error.code || expected.error.class : JSON.stringify(expected.value)}`,
  steps: [{ call: 'money.format', args: { value }, expect: expected.error ? { error: expected.error } : { result: { value: expected.value } } }],
  expect: { requests: [], ...(extra.warnings ? { warnings: extra.warnings } : { warnings: [] }) },
  ...(extra.languages ? { languages: extra.languages } : {}),
});
const invalid = { error: { class: 'InvalidRequestError', code: 'invalid_value', http_status: null } };
add('money', 'Money is always a decimal string on the wire (SPEC 8)', [
  fmt('string.integer', '2000000', { value: '2000000' }),
  fmt('string.decimal', '1500.50', { value: '1500.50' }),
  fmt('string.trimmed', ' 12 ', { value: '12' }),
  fmt('string.zero', '0', { value: '0' }),
  fmt('string.leading_zeros', '007', { value: '007' }),
  fmt('string.many_places', '0.125', { value: '0.125' }),
  ...['-5', '1e3', '1,000', '', '.5', '5.', 'abc', 'NaN', '+5', '१२'].map((s, i) => fmt(`string.invalid_${i}`, s, invalid)),
  fmt('integer', 2000000, { value: '2000000' }),
  fmt('integer.zero', 0, { value: '0' }),
  fmt('integer.negative', -1, invalid),
  fmt('decimal', { $decimal: '1500.50' }, { value: '1500.50' }),
  fmt('decimal.integer', { $decimal: '2000000' }, { value: '2000000' }),
  fmt('decimal.exponent', { $decimal: '1E+3' }, { value: '1000' }, { languages: ['python', 'java', 'dotnet'] }),
  fmt('decimal.negative', { $decimal: '-1.50' }, invalid),
  fmt('bigint', { $bigint: '9007199254740993' }, { value: '9007199254740993' }, { languages: ['node', 'python', 'java', 'php', 'go'] }),
  fmt('float.node', { $float: 1500.5 }, { value: '1500.5' }, { languages: ['node'], warnings: ['inexact_number'] }),
  fmt('float.node.tenth', { $float: 0.1 }, { value: '0.1' }, { languages: ['node'], warnings: ['inexact_number'] }),
  fmt('float.node.large', { $float: 1e21 }, { value: '1000000000000000000000' }, { languages: ['node'], warnings: ['inexact_number'] }),
  fmt('float.node.tiny', { $float: 1e-7 }, { value: '0.0000001' }, { languages: ['node'], warnings: ['inexact_number'] }),
  fmt('float.node.nan', { $float: 'NaN' }, invalid, { languages: ['node'] }),
  fmt('float.node.infinity', { $float: 'Infinity' }, invalid, { languages: ['node'] }),
  fmt('float.python', { $float: 1500.5 }, { error: { class: 'TypeError' } }, { languages: ['python'] }),
  {
    id: 'money.wire.string',
    description: 'A string value is sent as a JSON string',
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'order_paid', reference: 'ORD-1', value: '1500.50', currency: 'NGN' } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'order_paid', reference: 'ORD-1', value: '1500.50', currency: 'NGN' } }] },
  },
  {
    id: 'money.wire.integer',
    description: 'An integer value is sent as a JSON string, never a number',
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', value: 2000000 } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'account_opened', reference: 'APP-1', value: '2000000' } }] },
  },
  {
    id: 'money.wire.decimal',
    description: 'A decimal value keeps its scale',
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'order_paid', reference: 'ORD-2', value: { $decimal: '99.90' }, currency: 'USD' } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'order_paid', reference: 'ORD-2', value: '99.90', currency: 'USD' } }] },
  },
  {
    id: 'money.wire.absent',
    description: 'No value: no value key (and currency only when given)',
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'signup', reference: 'SU-1' } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'signup', reference: 'SU-1' } }] },
  },
  {
    id: 'money.wire.invalid_no_request',
    description: 'An invalid value is refused locally; nothing is sent',
    steps: [{ call: 'goals.send', args: { key: 'order_paid', reference: 'ORD-3', value: '1,500' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_value', param: 'value', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'money.wire.response_string',
    description: 'Response values stay decimal strings',
    responses: [ok(goalEvent({ value: '1500.50', currency: 'NGN' }), 201)],
    steps: [{ call: 'goals.send', args: { key: 'order_paid', reference: 'ORD-4', value: '1500.50' }, expect: { result: { value: '1500.50' } } }],
    expect: { requests: [{}] },
  },
  {
    id: 'money.wire.conversion',
    description: 'conversions.create formats value too',
    responses: [ok({ object: 'conversion', id: 'cnv_2' }, 201)],
    steps: [{ call: 'conversions.create', args: { params: { external_id: 'ORD-5', goal: 'order_paid', value: 2000 } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/conversions', json: { external_id: 'ORD-5', goal: 'order_paid', value: '2000' } }] },
  },
  {
    id: 'money.wire.reverse',
    description: 'goals.reverse formats a partial value',
    responses: [ok(goalEvent({ reversed_value: '500.25' }))],
    steps: [{ call: 'goals.reverse', args: { key: 'order_paid', reference: 'ORD-6', value: '500.25', reason: 'partial refund' } }],
    expect: { requests: [{ method: 'POST', path: '/v1/goals/events/reverse', json: { goal: 'order_paid', reference: 'ORD-6', value: '500.25', reason: 'partial refund' } }] },
  },
  {
    id: 'money.wire.float_warns',
    description: 'Node: a float value is sent as a string and warns inexact_number',
    languages: ['node'],
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'order_paid', reference: 'ORD-7', value: { $float: 19.99 } } }],
    expect: { requests: [{ json: { goal: 'order_paid', reference: 'ORD-7', value: '19.99' } }], warnings: ['inexact_number'] },
  },
]);

// ---------------------------------------------------------------------------------------------
const batchOk = (n, start = 0) => ok({ object: 'list', data: Array.from({ length: n }, (_, i) => ({ index: i, ok: true, status: 201, goal_event: goalEvent({ reference: `R-${start + i}` }), error: null })) });
const ev = (i) => ({ goal: 'order_paid', reference: `R-${i}` });
const bg = { send_mode: 'background' };
// One goal endpoint per sender. A goal call may carry `provider` (a Provider value) and
// `reference`; the goal's kind (never in the call) decides. From the business's server a Payment goal is a trusted
// confirmation (route D): counted with a click ID, else waiting for the browser's or app's report.
const PCF = 'pcf_01JCK8Z9V7Q4M2N6P8R0S2T4PC';
const PRP = 'prp_01JCK8Z9V7Q4M2N6P8R0S2T4PR';
const payGoal = (over = {}) =>
  goalEvent({ goal: 'order_paid', reference: 'T123456', value: '7500', value_minor: 750000, currency: 'NGN', goal_kind: 'payment', ...over });
const paySend = { call: 'goals.send', args: { key: 'order_paid', reference: 'T123456', value: '7500', currency: 'NGN', provider: 'paystack' } };
const PAY_WIRE = { goal: 'order_paid', reference: 'T123456', value: '7500', currency: 'NGN', provider: 'paystack' };
const paymentWaiting = payGoal({
  id: PCF,
  status: 'waiting',
  reason: 'waiting_for_confirmation',
  counted: false,
  event_status: null,
  first_for_click: null,
  is_first: null,
  attributed_to: null,
  payment: { confirmation_id: PCF, match_status: 'waiting_for_report', report_id: null, provider: 'paystack' },
});
const goalErr = (status, type, code, message, param, extra = {}) => err(status, type, code, message, param, 'req_01JCK8Z9V7Q4M2N6P8R0S2T4RQ', extra);
const C12_GOAL_CASES = [
  {
    id: 'goals.send.status.counted',
    description: 'A counted standard goal returns status counted, goal_kind standard, and the conversion state in event_status',
    responses: [created],
    steps: [{ ...send, expect: { result: { status: 'counted', reason: null, goal_kind: 'standard', counted: true, value_ignored: false, event_status: 'attributed', payment: null } } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'account_opened', reference: 'APP-55231', click_id: CLICK, value: '2000000' } }] },
  },
  {
    id: 'goals.send.status.refused_bot',
    description: 'A goal on a bot click is refused (201): status refused, reason rejected_bot; not an error',
    responses: [ok(goalEvent({ status: 'refused', reason: 'rejected_bot', counted: false, event_status: 'rejected_bot' }), 201)],
    steps: [{ ...send, expect: { result: { status: 'refused', reason: 'rejected_bot', counted: false, event_status: 'rejected_bot' } } }],
    expect: { requests: [GOAL_POST] },
  },
  {
    id: 'goals.send.status.refused_outside_window',
    description: 'Outside the goal window → status refused, reason outside_window',
    responses: [ok(goalEvent({ status: 'refused', reason: 'outside_window', counted: false, event_status: 'unattributed', attributed_to: null }), 201)],
    steps: [{ ...send, expect: { result: { status: 'refused', reason: 'outside_window', counted: false } } }],
    expect: { requests: [GOAL_POST] },
  },
  {
    id: 'goals.send.status.waiting_pending_click',
    description: 'Recorded after an outage, waiting for its click → status waiting, reason pending_click',
    responses: [ok(goalEvent({ status: 'waiting', reason: 'pending_click', counted: false, event_status: 'pending_click', attributed_to: null }), 201)],
    steps: [{ ...send, expect: { result: { status: 'waiting', reason: 'pending_click', counted: false } } }],
    expect: { requests: [GOAL_POST] },
  },
  {
    id: 'goals.send.status.received_not_counted_yet',
    description: 'A name not ticked as a goal yet is stored (200): status received, reason not_counted_yet; a success, sent once, never retried',
    responses: [ok(goalEvent({ status: 'received', reason: 'not_counted_yet', counted: false, event_status: 'unattributed', attributed_to: null }), 200)],
    steps: [{ ...send, expect: { result: { status: 'received', reason: 'not_counted_yet', counted: false } } }],
    expect: { requests: [GOAL_POST] },
  },
  {
    id: 'goals.background.received_not_counted_yet',
    description: 'Background goal() answered with status received (ok item) is a success: one batch, nothing re-queued, on_error stays empty',
    client: { send_mode: 'background' },
    responses: [ok({ object: 'list', data: [{ index: 0, ok: true, status: 200, goal_event: goalEvent({ status: 'received', reason: 'not_counted_yet', counted: false, event_status: 'unattributed', attributed_to: null }), error: null }] })],
    steps: [{ call: 'goal', args: { key: 'account_opened', reference: 'APP-55231', click_id: CLICK } }, { call: 'flush', expect: { result: { value: true } } }, { call: 'flush', expect: { result: { value: true } } }],
    expect: { requests: [BATCH_POST], on_error: [] },
  },
  {
    id: 'goals.send.provider',
    description: 'provider is a wire field of every goal call (a standard goal checks it and otherwise ignores it)',
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-9', provider: 'flutterwave' }, expect: { result: { status: 'counted', goal_kind: 'standard' } } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'account_opened', reference: 'APP-9', provider: 'flutterwave' } }] },
  },
  {
    id: 'goals.send.provider_newer_gateway',
    description: 'A provider this SDK release does not know (a newer gateway) is sent as given; the API validates it',
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'order_paid', reference: 'T-77', value: '10', provider: 'acme_pay' } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'order_paid', reference: 'T-77', value: '10', provider: 'acme_pay' } }] },
  },
  ...[
    ['upper_case', 'Paystack'],
    ['dash', 'mtn-momo'],
    ['empty', ''],
  ].map(([name, provider]) => ({
    id: `goals.send.invalid_provider.${name}`,
    description: `provider ${JSON.stringify(provider)} is refused locally (a provider key is lower-case snake_case)`,
    steps: [{ call: 'goals.send', args: { key: 'order_paid', reference: 'T-78', provider }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_provider', param: 'provider', http_status: null } } }],
    expect: { requests: [] },
  })),
  {
    id: 'goals.send.payment.waiting',
    description: 'A Payment goal sent by the server without a click ID waits for its report: status waiting, the confirmation id, payment details',
    responses: [ok(paymentWaiting, 201)],
    steps: [
      {
        ...paySend,
        expect: {
          result: {
            id: PCF,
            status: 'waiting',
            reason: 'waiting_for_confirmation',
            goal_kind: 'payment',
            counted: false,
            event_status: null,
            value: '7500',
            value_minor: 750000,
            payment: { confirmation_id: PCF, match_status: 'waiting_for_report', report_id: null, provider: 'paystack' },
          },
        },
      },
    ],
    expect: { requests: [{ ...GOAL_POST, json: PAY_WIRE }] },
  },
  {
    id: 'goals.send.payment.counted',
    description: 'A Payment goal sent by the server with a click ID is counted at once with the value sent',
    responses: [ok(payGoal({ payment: { confirmation_id: PCF, match_status: 'matched', report_id: PRP, provider: 'paystack' } }), 201)],
    steps: [
      {
        call: 'goals.send',
        args: { ...paySend.args, click_id: CLICK },
        expect: { result: { status: 'counted', goal_kind: 'payment', counted: true, event_status: 'attributed', value: '7500', payment: { match_status: 'matched', report_id: PRP } } },
      },
    ],
    expect: { requests: [{ ...GOAL_POST, json: { ...PAY_WIRE, click_id: CLICK } }] },
  },
  {
    id: 'goals.send.payment.already_counted',
    description: 'A payment reference already counted (200) is refused with reason already_counted; a success, not an error',
    responses: [ok(payGoal({ ...paymentWaiting, status: 'refused', reason: 'already_counted', payment: { confirmation_id: PCF, match_status: 'duplicate', report_id: null, provider: 'paystack' } }))],
    steps: [{ ...paySend, expect: { result: { status: 'refused', reason: 'already_counted', counted: false, goal_kind: 'payment', payment: { match_status: 'duplicate' } } } }],
    expect: { requests: [GOAL_POST] },
  },
  {
    id: 'goals.send.payment.missing_provider',
    description: 'A server Payment goal needs provider and reference (no default provider): the SDK sends what it is given (it never knows the kind) and the API answers 422 payment_goal_needs_confirmation with missing',
    responses: [goalErr(422, 'invalid_request', 'payment_goal_needs_confirmation', 'order_paid is a Payment goal: send provider and reference so your payment provider or server can confirm it.', 'provider', { missing: ['provider'] })],
    steps: [{ call: 'goals.send', args: { key: 'order_paid', reference: 'T123456', value: '7500', click_id: CLICK }, expect: { error: { class: 'InvalidRequestError', code: 'payment_goal_needs_confirmation', param: 'provider', http_status: 422 } } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'order_paid', reference: 'T123456', value: '7500', click_id: CLICK } }] },
  },
  // Goal error codes: plain API errors, mapped by SPEC 5 and never retried
  ...[
    ['unknown_provider', 422, 'invalid_request', 'Unknown provider "acme_pay". Use a provider from GET /v1/payment-gateways.', 'provider', {}, { ...paySend.args, provider: 'acme_pay' }],
    ['value_required', 422, 'invalid_request', 'A Payment goal sent by your server needs a value.', 'value', {}, { key: 'order_paid', reference: 'T123456', provider: 'paystack' }],
    ['invalid_value', 422, 'invalid_request', "A payment's value must be more than 0.", 'value', {}, { ...paySend.args, value: '0' }],
    ['code_not_supported', 422, 'invalid_request', 'Payment goals take click_id, not code: send the click ID.', 'code', {}, { ...paySend.args, code: 'TOLU20' }],
    [
      'payment_goal_needs_confirmation',
      422,
      'invalid_request',
      'order_paid is a Payment goal: send provider and reference so your payment provider or server can confirm it.',
      'provider',
      { missing: ['provider'] },
      { key: 'order_paid', reference: 'T123456', value: '7500' },
    ],
    ['validation_error', 422, 'invalid_request', 'kind is not a goal call field: the kind lives in the goal settings.', 'kind', {}, { ...paySend.args, extra: { kind: 'standard' } }],
  ].map(([code, status, type, message, param, extra, args]) => ({
    id: `goals.send.error.${code}`,
    description: `${status} ${code} is an InvalidRequestError with its param; not retried`,
    responses: [goalErr(status, type, code, message, param, extra)],
    steps: [{ call: 'goals.send', args, expect: { error: { class: 'InvalidRequestError', code, param, http_status: status } } }],
    expect: { requests: [GOAL_POST] },
  })),
  {
    id: 'goals.send.error.plan_feature_unavailable',
    description: 'A Payment goal on Free → 403 plan_feature_unavailable, a PermissionError with required_plan starter',
    client: { max_retries: 3 },
    responses: [goalErr(403, 'permission', 'plan_feature_unavailable', "You're on Free. Payment goals are included from Starter. Upgrade to Starter to use them.", null, { feature: 'payment_goals', required_plan: 'starter' })],
    steps: [{ ...paySend, expect: { error: { class: 'PermissionError', code: 'plan_feature_unavailable', http_status: 403, required_plan: 'starter' } } }],
    expect: { requests: [GOAL_POST] },
  },
  {
    id: 'goals.batch.status_values',
    description: 'Batch items carry the GoalStatus in goal_event.status (counted, waiting, refused) and errors per item',
    responses: [
      ok({
        object: 'list',
        data: [
          { index: 0, ok: true, status: 201, goal_event: goalEvent({ reference: 'R-0' }), error: null },
          { index: 1, ok: true, status: 201, goal_event: paymentWaiting, error: null },
          { index: 2, ok: true, status: 200, goal_event: goalEvent({ reference: 'R-2', status: 'refused', reason: 'already_counted_for_click', counted: false }), error: null },
          { index: 3, ok: false, status: 422, goal_event: null, error: { type: 'invalid_request', code: 'unknown_provider', message: 'Unknown provider.', param: 'provider' } },
        ],
      }),
    ],
    steps: [
      {
        call: 'goals.send_batch',
        args: {
          events: [
            { goal: 'account_opened', reference: 'R-0' },
            { goal: 'order_paid', reference: 'T123456', value: '7500', currency: 'NGN', provider: 'paystack' },
            { goal: 'account_opened', reference: 'R-2', click_id: CLICK },
            { goal: 'order_paid', reference: 'T-3', value: '10', provider: 'acme_pay' },
          ],
        },
        expect: {
          result: {
            object: 'list',
            data: [
              { index: 0, ok: true, goal_event: { status: 'counted', goal_kind: 'standard' } },
              { index: 1, ok: true, goal_event: { status: 'waiting', reason: 'waiting_for_confirmation', goal_kind: 'payment', payment: { confirmation_id: PCF } } },
              { index: 2, ok: true, status: 200, goal_event: { status: 'refused', reason: 'already_counted_for_click' } },
              { index: 3, ok: false, status: 422, error: { code: 'unknown_provider', param: 'provider' } },
            ],
          },
        },
      },
    ],
    expect: {
      requests: [
        {
          ...BATCH_POST,
          json: {
            events: [
              { goal: 'account_opened', reference: 'R-0' },
              { goal: 'order_paid', reference: 'T123456', value: '7500', currency: 'NGN', provider: 'paystack' },
              { goal: 'account_opened', reference: 'R-2', click_id: CLICK },
              { goal: 'order_paid', reference: 'T-3', value: '10', provider: 'acme_pay' },
            ],
          },
        },
      ],
    },
  },
  {
    id: 'goals.batch.invalid_provider',
    description: 'A batch event with a malformed provider throws with its index; nothing is sent',
    steps: [{ call: 'goals.send_batch', args: { events: [ev(0), { goal: 'order_paid', reference: 'R-1', provider: 'PayStack' }] }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_provider', param: 'provider', index: 1 } } }],
    expect: { requests: [] },
  },
  {
    id: 'goals.background.payment_waiting',
    description: 'Background goal() with provider; a waiting Payment goal (ok item) is not an error: on_error stays empty',
    client: { send_mode: 'background' },
    responses: [ok({ object: 'list', data: [{ index: 0, ok: true, status: 201, goal_event: paymentWaiting, error: null }] })],
    steps: [{ call: 'goal', args: { key: 'order_paid', reference: 'T123456', value: '7500', currency: 'NGN', provider: 'paystack' } }, { call: 'flush', expect: { result: { value: true } } }],
    expect: { requests: [{ ...BATCH_POST, json: { events: [PAY_WIRE] } }], on_error: [] },
  },
  {
    id: 'goals.background.payment_item_error',
    description: 'A batch item refused with value_required (a server Payment goal without a value) goes to on_error',
    client: { send_mode: 'background' },
    responses: [ok({ object: 'list', data: [{ index: 0, ok: false, status: 422, goal_event: null, error: { type: 'invalid_request', code: 'value_required', message: 'A Payment goal sent by your server needs a value.', param: 'value' } }] })],
    steps: [{ call: 'goal', args: { key: 'order_paid', reference: 'T123456', provider: 'paystack' } }, { call: 'flush' }],
    expect: { requests: [{ ...BATCH_POST, json: { events: [{ goal: 'order_paid', reference: 'T123456', provider: 'paystack' }] } }], on_error: [{ class: 'InvalidRequestError', code: 'value_required', http_status: 422, events: [{ goal: 'order_paid', reference: 'T123456' }] }] },
  },
  {
    id: 'goals.background.invalid_provider',
    description: 'goal() with a malformed provider never throws: on_error invalid_provider, nothing queued',
    client: { send_mode: 'background' },
    steps: [{ call: 'goal', args: { key: 'order_paid', reference: 'T-1', provider: 'Paystack' } }, { call: 'flush' }],
    expect: { requests: [], on_error: [{ class: 'InvalidRequestError', code: 'invalid_provider', events: [{ goal: 'order_paid', reference: 'T-1' }] }] },
  },
];
// "Allow unknown goal names" off. The API refuses a name with no goal behind it with
// `422 unknown_goal` (an archived goal with `422 goal_archived`), as an error envelope like
// payment_goal_needs_confirmation or as the refusal body {status: "refused", reason, counted: false, goal_kind: null}.
// Final: never retried, never re-queued, and the SDK never checks names or remembers the refusal.
const UNKNOWN_MSG = "This goal isn't set up in Clikgate.";
const unknownGoalErr = () => goalErr(422, 'invalid_request', 'unknown_goal', UNKNOWN_MSG, 'goal', { status: 'refused', reason: 'unknown_goal', counted: false, goal_kind: null });
const refusalBody = (reason, over = {}) => ok({ status: 'refused', reason, ...over }, 422);
const strictSend = { call: 'goals.send', args: { key: 'level_complete', reference: 'APP-77120', click_id: CLICK, value: '2500' } };
const STRICT_WIRE = { goal: 'level_complete', reference: 'APP-77120', click_id: CLICK, value: '2500' };
const STRICT_HIDDEN = ['APP-77120', '2500'];
const STRICT_GOAL_CASES = [
  {
    id: 'goals.send.refused.unknown_goal',
    description: 'Strict mode refuses a name that is not set up: 422 unknown_goal is an InvalidRequestError (param goal), sent once, never retried; the reference and value are never logged',
    client: { max_retries: 3 },
    responses: [unknownGoalErr()],
    steps: [{ ...strictSend, expect: { error: { class: 'InvalidRequestError', code: 'unknown_goal', param: 'goal', http_status: 422 } } }],
    expect: { requests: [{ ...GOAL_POST, json: STRICT_WIRE }], logs_exclude: STRICT_HIDDEN },
  },
  {
    id: 'goals.send.refused.unknown_goal_refusal_body',
    description: 'A 422 answered with the refusal body {status: refused, reason: unknown_goal} and no error envelope maps to code unknown_goal (the reason), not http_422; never retried',
    client: { max_retries: 3 },
    responses: [refusalBody('unknown_goal', { counted: false, goal_kind: null })],
    steps: [{ ...strictSend, expect: { error: { class: 'InvalidRequestError', code: 'unknown_goal', param: null, http_status: 422 } } }],
    expect: { requests: [GOAL_POST], logs_exclude: STRICT_HIDDEN },
  },
  {
    id: 'goals.send.refused.goal_archived',
    description: 'In strict mode an archived goal is 422 goal_archived (never 410): an InvalidRequestError, never retried',
    client: { max_retries: 3 },
    responses: [refusalBody('goal_archived')],
    steps: [{ call: 'goals.send', args: { key: 'old_signup', reference: 'APP-77121' }, expect: { error: { class: 'InvalidRequestError', code: 'goal_archived', http_status: 422 } } }],
    expect: { requests: [GOAL_POST] },
  },
  {
    id: 'goals.send.refused.not_remembered',
    description: 'The SDK never checks names or caches the setting: after an unknown_goal refusal the same name is sent again (the goal may have been set up since)',
    responses: [unknownGoalErr(), created],
    steps: [
      { ...strictSend, expect: { error: { class: 'InvalidRequestError', code: 'unknown_goal', http_status: 422 } } },
      { call: 'goals.send', args: { key: 'level_complete', reference: 'APP-77122' }, expect: { result: { status: 'counted' } } },
    ],
    expect: { requests: [{ ...GOAL_POST, json: STRICT_WIRE }, { ...GOAL_POST, json: { goal: 'level_complete', reference: 'APP-77122' } }] },
  },
  {
    id: 'goals.background.refused.unknown_goal_item',
    description: 'A background batch item refused with 422 unknown_goal goes to on_error and is dropped, never re-queued: a second flush sends nothing',
    client: { send_mode: 'background' },
    responses: [ok({ object: 'list', data: [{ index: 0, ok: false, status: 422, goal_event: null, error: { type: 'invalid_request', code: 'unknown_goal', message: UNKNOWN_MSG, param: 'goal' } }] })],
    steps: [{ call: 'goal', args: { key: 'level_complete', reference: 'APP-77120', value: '2500' } }, { call: 'flush', expect: { result: { value: true } } }, { call: 'flush', expect: { result: { value: true } } }],
    expect: {
      requests: [{ ...BATCH_POST, json: { events: [{ goal: 'level_complete', reference: 'APP-77120', value: '2500' }] } }],
      on_error: [{ class: 'InvalidRequestError', code: 'unknown_goal', http_status: 422, dropped: true, events: [{ goal: 'level_complete', reference: 'APP-77120' }] }],
      logs_exclude: ['2500'],
    },
  },
  {
    id: 'goals.background.refused.goal_archived_item',
    description: 'A background batch item refused with 422 goal_archived goes to on_error and is dropped; the other item is a success',
    client: { send_mode: 'background' },
    responses: [ok({ object: 'list', data: [{ index: 0, ok: true, status: 201, goal_event: goalEvent({ reference: 'R-0' }), error: null }, { index: 1, ok: false, status: 422, goal_event: null, error: { type: 'invalid_request', code: 'goal_archived', message: 'This goal is archived.', param: 'goal' } }] })],
    steps: [{ call: 'goal', args: { key: 'order_paid', reference: 'R-0' } }, { call: 'goal', args: { key: 'old_signup', reference: 'APP-77121' } }, { call: 'flush' }, { call: 'flush' }],
    expect: { requests: [BATCH_POST], on_error: [{ class: 'InvalidRequestError', code: 'goal_archived', http_status: 422, dropped: true, events: [{ goal: 'old_signup', reference: 'APP-77121' }] }] },
  },
  {
    id: 'goals.background.refused.whole_batch_refusal_body',
    description: 'A whole batch answered 422 with the refusal body is not retried: the events are dropped and on_error gets code unknown_goal once',
    client: { send_mode: 'background', max_retries: 3 },
    responses: [refusalBody('unknown_goal', { counted: false, goal_kind: null })],
    steps: [{ call: 'goal', args: { key: 'level_complete', reference: 'APP-77120' } }, { call: 'flush' }, { call: 'flush' }],
    expect: { requests: [BATCH_POST], on_error: [{ class: 'InvalidRequestError', code: 'unknown_goal', http_status: 422, dropped: true, events: [{ goal: 'level_complete', reference: 'APP-77120' }] }] },
  },
  {
    id: 'goals.batch.refused.unknown_goal_item',
    description: 'goals.sendBatch returns an unknown_goal item as a per-item failure (not thrown) next to a counted one',
    responses: [ok({ object: 'list', data: [{ index: 0, ok: true, status: 201, goal_event: goalEvent({ reference: 'R-0' }), error: null }, { index: 1, ok: false, status: 422, goal_event: null, error: { type: 'invalid_request', code: 'unknown_goal', message: UNKNOWN_MSG, param: 'goal' } }] })],
    steps: [
      {
        call: 'goals.send_batch',
        args: { events: [ev(0), { goal: 'level_complete', reference: 'APP-77120' }] },
        expect: { result: { object: 'list', data: [{ index: 0, ok: true }, { index: 1, ok: false, status: 422, error: { code: 'unknown_goal' } }] } },
      },
    ],
    expect: { requests: [BATCH_POST] },
  },
];
add('goals', 'Goals: send, batch, reverse, background queueing and flush (SPEC 9)', [
  {
    id: 'goals.send.full',
    description: 'All options map to wire fields; the goal_event is returned',
    responses: [created],
    steps: [
      {
        call: 'goals.send',
        args: { key: 'account_opened', click_id: CLICK, reference: 'APP-55231', value: '2000000', currency: 'NGN', is_first: true, occurred_at: { $datetime: '2026-10-23T09:12:00Z' } },
        expect: { result: { object: 'goal_event', counted: true, status: 'counted', reason: null, goal_kind: 'standard', event_status: 'attributed', first_for_click: true, attributed_to: { link_id: LINK } } },
      },
    ],
    expect: { requests: [{ ...GOAL_POST, query: {}, json: { goal: 'account_opened', click_id: CLICK, reference: 'APP-55231', value: '2000000', currency: 'NGN', is_first: true, occurred_at: '2026-10-23T09:12:00Z' } }] },
  },
  {
    id: 'goals.send.minimal',
    description: 'Only goal and reference: unattributed events are allowed (the server stores no_click)',
    responses: [ok(goalEvent({ status: 'refused', reason: 'unattributed', event_status: 'unattributed', attributed_to: null, counted: false, unattributed_reason: 'no_click' }), 201)],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-2' }, expect: { result: { status: 'refused', reason: 'unattributed', event_status: 'unattributed', attributed_to: null } } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'account_opened', reference: 'APP-2' } }] },
  },
  {
    id: 'goals.send.code',
    description: 'An offline or creator code instead of a click ID',
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-3', code: 'TOLU20' } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'account_opened', reference: 'APP-3', code: 'TOLU20' } }] },
  },
  {
    id: 'goals.send.is_first_false',
    description: 'is_first false is sent (false is not "unset")',
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-4', is_first: false } }],
    expect: { requests: [{ json: { goal: 'account_opened', reference: 'APP-4', is_first: false } }] },
  },
  {
    id: 'goals.send.occurred_at_ms',
    description: 'A datetime with milliseconds keeps them',
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-5', occurred_at: { $datetime: '2026-10-23T09:12:00.123Z' } } }],
    expect: { requests: [{ json: { goal: 'account_opened', reference: 'APP-5', occurred_at: '2026-10-23T09:12:00.123Z' } }] },
  },
  {
    id: 'goals.send.occurred_at_string',
    description: 'A string occurred_at is passed through unchanged',
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-6', occurred_at: '2026-10-23T10:12:00+01:00' } }],
    expect: { requests: [{ json: { goal: 'account_opened', reference: 'APP-6', occurred_at: '2026-10-23T10:12:00+01:00' } }] },
  },
  {
    id: 'goals.send.metadata_consent_extra',
    description: 'Outside private mode metadata, consent and extra fields are sent',
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'order_paid', reference: 'ORD-8', metadata: { plan: 'gold' }, consent: { attribution: 'granted' }, extra: { future_field: 1 } } }],
    expect: { requests: [{ json: { goal: 'order_paid', reference: 'ORD-8', metadata: { plan: 'gold' }, consent: { attribution: 'granted' }, future_field: 1 } }] },
  },
  {
    id: 'goals.send.duplicate_200',
    description: 'A 200 (already received) is a success, not an error',
    responses: [ok(goalEvent({ status: 'refused', counted: false, reason: 'already_counted_for_click' }))],
    steps: [{ ...send, expect: { result: { status: 'refused', counted: false, reason: 'already_counted_for_click' } } }],
    expect: { requests: [{}] },
  },
  ...C12_GOAL_CASES,
  ...STRICT_GOAL_CASES,
  {
    id: 'goals.send.value_minor',
    description: 'The result keeps value as a decimal string and value_minor as an integer',
    responses: [created_minor],
    steps: [{ ...send, expect: { result: { value: '2000000', value_minor: 200000000, currency: 'NGN' } } }],
    expect: { requests: [{}] },
  },
  {
    id: 'goals.send.click_id_and_code',
    description: 'click_id and code together are refused locally',
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-7', click_id: CLICK, code: 'TOLU20' }, expect: { error: { class: 'InvalidRequestError', code: 'click_id_and_code', http_status: null } } }],
    expect: { requests: [] },
  },
  ...[
    ['uppercase', 'Account_Opened'],
    ['dash', 'account-opened'],
    ['too_short', 'a'],
    ['too_long', `a${'b'.repeat(40)}`],
    ['digit_first', '1goal'],
  ].map(([name, key]) => ({
    id: `goals.send.invalid_key.${name}`,
    description: `Goal key ${JSON.stringify(key)} is refused locally`,
    steps: [{ call: 'goals.send', args: { key, reference: 'APP-8' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_goal_key', param: 'goal', http_status: null } } }],
    expect: { requests: [] },
  })),
  {
    id: 'goals.send.missing_reference',
    description: 'A reference is required',
    steps: [{ call: 'goals.send', args: { key: 'account_opened' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_reference', param: 'reference' } } }],
    expect: { requests: [] },
  },
  {
    id: 'goals.send.long_reference',
    description: 'A reference over 128 characters is refused',
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'R'.repeat(129) }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_reference', param: 'reference' } } }],
    expect: { requests: [] },
  },
  {
    id: 'goals.send.reference_128',
    description: 'A 128-character reference is fine',
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'R'.repeat(128) } }],
    expect: { requests: [{ headers: { 'idempotency-key': { $uuid4: true } }, json: { goal: 'account_opened', reference: 'R'.repeat(128) } }] },
  },
  {
    id: 'goals.batch.basic',
    description: 'send_batch posts {events} and returns per-item results without throwing',
    responses: [ok({ object: 'list', data: [{ index: 0, ok: true, status: 201, goal_event: goalEvent({ reference: 'R-0' }), error: null }, { index: 1, ok: false, status: 422, goal_event: null, error: { type: 'invalid_request', code: 'invalid_value', message: 'Bad value.', param: 'value' } }] })],
    steps: [
      {
        call: 'goals.send_batch',
        args: { events: [{ goal: 'order_paid', reference: 'R-0', value: 100 }, { goal: 'order_paid', reference: 'R-1', click_id: CLICK2, value: '1.005' }] },
        expect: { result: { object: 'list', data: [{ index: 0, ok: true }, { index: 1, ok: false, status: 422, error: { code: 'invalid_value' } }] } },
      },
    ],
    expect: { requests: [{ ...BATCH_POST, json: { events: [{ goal: 'order_paid', reference: 'R-0', value: '100' }, { goal: 'order_paid', reference: 'R-1', click_id: CLICK2, value: '1.005' }] } }] },
  },
  {
    id: 'goals.batch.empty',
    description: 'An empty batch is refused locally',
    steps: [{ call: 'goals.send_batch', args: { events: [] }, expect: { error: { class: 'InvalidRequestError', code: 'batch_empty' } } }],
    expect: { requests: [] },
  },
  {
    id: 'goals.batch.too_large',
    description: 'More than 500 events are refused locally',
    steps: [{ call: 'goals.send_batch', args: { events: Array.from({ length: 501 }, (_, i) => ev(i)) }, expect: { error: { class: 'InvalidRequestError', code: 'batch_too_large' } } }],
    expect: { requests: [] },
  },
  {
    id: 'goals.batch.invalid_item',
    description: 'A locally invalid event throws with its index and nothing is sent',
    steps: [{ call: 'goals.send_batch', args: { events: [ev(0), { goal: 'Bad-Key', reference: 'R-1' }] }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_goal_key', index: 1 } } }],
    expect: { requests: [] },
  },
  {
    id: 'goals.reverse.full',
    description: 'A full reversal sends goal and reference only',
    responses: [ok(goalEvent({ reversed_value: '2000000' }))],
    steps: [{ call: 'goals.reverse', args: { key: 'loan_disbursed', reference: 'LN-2201' }, expect: { result: { reversed_value: '2000000' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/goals/events/reverse', json: { goal: 'loan_disbursed', reference: 'LN-2201' } }] },
  },
  {
    id: 'goals.reverse.missing_reference',
    description: 'A reversal needs a reference',
    steps: [{ call: 'goals.reverse', args: { key: 'loan_disbursed', reference: '' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_reference' } } }],
    expect: { requests: [] },
  },
  {
    id: 'goals.background.batch',
    description: 'Background: three goal() calls and flush → one batch request, in order',
    client: bg,
    responses: [batchOk(3)],
    steps: [
      { call: 'goal', args: { key: 'order_paid', reference: 'R-0', value: '10' } },
      { call: 'goal', args: { key: 'order_paid', reference: 'R-1', click_id: CLICK } },
      { call: 'goal', args: { key: 'signup', reference: 'R-2' } },
      { call: 'flush', expect: { result: { value: true } } },
    ],
    expect: {
      requests: [{ ...BATCH_POST, headers: { 'idempotency-key': { $uuid4: true } }, json: { events: [{ goal: 'order_paid', reference: 'R-0', value: '10' }, { goal: 'order_paid', reference: 'R-1', click_id: CLICK }, { goal: 'signup', reference: 'R-2' }] } }],
      on_error: [],
    },
  },
  {
    id: 'goals.background.batch_size',
    description: 'Background: batch_size 2 and five goals → batches of 2, 2 and 1',
    client: { ...bg, batch_size: 2 },
    responses: [batchOk(2), batchOk(2, 2), batchOk(1, 4)],
    steps: [...[0, 1, 2, 3, 4].map((i) => ({ call: 'goal', args: { key: 'order_paid', reference: `R-${i}` } })), { call: 'flush' }],
    expect: {
      requests: [
        { ...BATCH_POST, json: { events: [ev(0), ev(1)] } },
        { ...BATCH_POST, json: { events: [ev(2), ev(3)] } },
        { ...BATCH_POST, json: { events: [ev(4)] } },
      ],
      on_error: [],
    },
  },
  {
    id: 'goals.background.flush_empty',
    description: 'flush with nothing queued sends nothing and returns true',
    client: bg,
    steps: [{ call: 'flush', expect: { result: { value: true } } }],
    expect: { requests: [] },
  },
  {
    id: 'goals.background.item_error',
    description: 'A failed batch item goes to on_error (mapped by its status and error); goal() never throws',
    client: bg,
    responses: [ok({ object: 'list', data: [{ index: 0, ok: true, status: 201, goal_event: goalEvent(), error: null }, { index: 1, ok: false, status: 422, goal_event: null, error: { type: 'invalid_request', code: 'value_required', message: 'This goal needs a value.', param: 'value' } }] })],
    steps: [{ call: 'goal', args: { key: 'order_paid', reference: 'R-0' } }, { call: 'goal', args: { key: 'loan_disbursed', reference: 'LN-1' } }, { call: 'flush' }],
    expect: { requests: [BATCH_POST], on_error: [{ class: 'InvalidRequestError', code: 'value_required', http_status: 422, events: [{ goal: 'loan_disbursed', reference: 'LN-1' }] }] },
  },
  {
    id: 'goals.background.auth_failure',
    description: 'A non-retryable whole-batch failure drops the events and calls on_error once',
    client: bg,
    responses: [err(401, 'authentication', 'invalid_credentials', 'Invalid credentials.')],
    steps: [{ call: 'goal', args: { key: 'order_paid', reference: 'R-0' } }, { call: 'goal', args: { key: 'order_paid', reference: 'R-1' } }, { call: 'flush' }, { call: 'flush' }],
    expect: { requests: [BATCH_POST], on_error: [{ class: 'AuthenticationError', code: 'invalid_credentials', dropped: true, events: [ev(0), ev(1)] }] },
  },
  {
    id: 'goals.background.requeue',
    description: 'A retryable whole-batch failure re-queues the events; after 3 failed rounds they are dropped',
    client: { ...bg, max_retries: 0 },
    responses: [srv(), srv(), srv()],
    steps: [{ call: 'goal', args: { key: 'order_paid', reference: 'R-0' } }, { call: 'flush' }, { call: 'flush' }, { call: 'flush' }, { call: 'flush' }],
    expect: {
      requests: [
        { ...BATCH_POST, json: { events: [ev(0)] } },
        { ...BATCH_POST, json: { events: [ev(0)] }, idempotency_key_differs_from: 0 },
        { ...BATCH_POST, json: { events: [ev(0)] } },
      ],
      on_error: [{ class: 'ServerError', http_status: 503, dropped: true, events: [ev(0)] }],
    },
  },
  {
    id: 'goals.background.501_dropped',
    description: 'A whole-batch 501 is not retryable: one request, the events are dropped and passed to on_error at once',
    client: { ...bg, max_retries: 3 },
    responses: [srv('not_implemented', 501)],
    steps: [{ call: 'goal', args: { key: 'order_paid', reference: 'R-0' } }, { call: 'flush' }, { call: 'flush' }],
    expect: { requests: [{ ...BATCH_POST, json: { events: [ev(0)] } }], on_error: [{ class: 'ServerError', code: 'not_implemented', http_status: 501, dropped: true, events: [ev(0)] }] },
  },
  {
    id: 'goals.background.requeue_then_success',
    description: 'Re-queued events are sent on the next flush, ahead of newer ones',
    client: { ...bg, max_retries: 0 },
    responses: [srv(), batchOk(2)],
    steps: [{ call: 'goal', args: { key: 'order_paid', reference: 'R-0' } }, { call: 'flush' }, { call: 'goal', args: { key: 'order_paid', reference: 'R-1' } }, { call: 'flush' }],
    expect: { requests: [{ json: { events: [ev(0)] } }, { json: { events: [ev(0), ev(1)] } }], on_error: [] },
  },
  {
    id: 'goals.background.queue_full',
    description: 'When the queue is full the oldest event is dropped (warning + on_error queue_full)',
    client: { ...bg, max_queue_size: 2 },
    responses: [batchOk(2, 1)],
    steps: [0, 1, 2].map((i) => ({ call: 'goal', args: { key: 'order_paid', reference: `R-${i}` } })).concat([{ call: 'flush' }]),
    expect: { requests: [{ json: { events: [ev(1), ev(2)] } }], warnings: ['queue_full_dropped'], on_error: [{ class: 'InvalidRequestError', code: 'queue_full', dropped: true, events: [ev(0)] }] },
  },
  {
    id: 'goals.background.invalid_never_throws',
    description: 'goal() with an invalid key never throws: on_error, nothing queued',
    client: bg,
    steps: [{ call: 'goal', args: { key: 'Bad Key', reference: 'R-0' } }, { call: 'flush' }],
    expect: { requests: [], on_error: [{ class: 'InvalidRequestError', code: 'invalid_goal_key', events: [{ goal: 'Bad Key', reference: 'R-0' }] }] },
  },
  {
    id: 'goals.background.close',
    description: 'close() flushes; goal() after close goes to on_error client_closed',
    client: bg,
    responses: [batchOk(1)],
    steps: [{ call: 'goal', args: { key: 'order_paid', reference: 'R-0' } }, { call: 'close', expect: { result: { value: true } } }, { call: 'goal', args: { key: 'order_paid', reference: 'R-1' } }],
    expect: { requests: [{ json: { events: [ev(0)] } }], on_error: [{ class: 'InvalidRequestError', code: 'client_closed', events: [ev(1)] }] },
  },
  {
    id: 'goals.sync.error_to_on_error',
    description: 'goal() in sync mode: a 422 goes to on_error, never thrown',
    client: { send_mode: 'sync' },
    responses: [err(422, 'invalid_request', 'value_not_allowed', 'This goal takes no value.', 'value')],
    steps: [{ call: 'goal', args: { key: 'signup', reference: 'SU-9', value: '5' } }, { call: 'flush' }],
    expect: { requests: [GOAL_POST], on_error: [{ class: 'InvalidRequestError', code: 'value_not_allowed', events: [{ goal: 'signup', reference: 'SU-9' }] }] },
  },
]);

// ---------------------------------------------------------------------------------------------
const PM = 'secret@example.com';
const guardErr = (field, extra = {}) => ({ class: 'PrivateModeFieldRejectedError', code: 'private_mode_field_rejected', field, param: field, http_status: null, message_excludes: [PM], ...extra });
const auto = { private_mode: 'auto' };
add('private_mode', 'Server SDK config and the private-mode guard (SPEC 12)', [
  {
    id: 'private_mode.on.metadata',
    description: 'private_mode true: metadata is refused locally and nothing reaches HTTP',
    client: { private_mode: true },
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', metadata: { email: PM } }, expect: { error: guardErr('metadata') } }],
    expect: { requests: [], logs_exclude: [PM] },
  },
  {
    id: 'private_mode.on.consent',
    description: 'consent (the four-purpose consent object) is allowed in private mode, as the backend allows it',
    client: { private_mode: true },
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', consent: { attribution: 'granted', analytics: 'denied' } } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'account_opened', reference: 'APP-1', consent: { attribution: 'granted', analytics: 'denied' } } }] },
  },
  {
    id: 'private_mode.on.consent_batch_background_conversion',
    description: 'consent is allowed on batch items, background goal() and conversions in private mode',
    client: { private_mode: true, send_mode: 'background' },
    responses: [batchOk(1), batchOk(1), ok({ object: 'conversion', id: 'cnv_7' }, 201)],
    steps: [
      { call: 'goals.send_batch', args: { events: [{ goal: 'order_paid', reference: 'R-0', consent: { attribution: 'granted' } }] } },
      { call: 'goal', args: { key: 'order_paid', reference: 'R-1', consent: { ad_user_data: 'granted' } } },
      { call: 'flush' },
      { call: 'conversions.create', args: { params: { external_id: 'ORD-3', goal: 'order_paid', consent: { attribution: 'granted' } } } },
    ],
    expect: {
      requests: [
        { ...BATCH_POST, json: { events: [{ goal: 'order_paid', reference: 'R-0', consent: { attribution: 'granted' } }] } },
        { ...BATCH_POST, json: { events: [{ goal: 'order_paid', reference: 'R-1', consent: { ad_user_data: 'granted' } }] } },
        { method: 'POST', path: '/v1/conversions', json: { external_id: 'ORD-3', goal: 'order_paid', consent: { attribution: 'granted' } } },
      ],
      on_error: [],
    },
  },
  {
    id: 'private_mode.on.metadata_still_refused_with_consent',
    description: 'metadata is still refused when consent is sent alongside it',
    client: { private_mode: true },
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', consent: { attribution: 'granted' }, metadata: { email: PM } }, expect: { error: guardErr('metadata') } }],
    expect: { requests: [], logs_exclude: [PM] },
  },
  {
    id: 'private_mode.on.extra_email',
    description: 'An extra email field is refused by name',
    client: { private_mode: true },
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', extra: { email: PM } }, expect: { error: guardErr('email') } }],
    expect: { requests: [], logs_exclude: [PM] },
  },
  {
    id: 'private_mode.on.order',
    description: 'The first refused field is metadata, then consent, then alphabetical',
    client: { private_mode: true },
    steps: [
      { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', metadata: { a: 1 }, extra: { hashed_phone: 'abc' } }, expect: { error: guardErr('metadata') } },
      { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', extra: { zeta: 1, alpha: 2 } }, expect: { error: guardErr('alpha') } },
    ],
    expect: { requests: [] },
  },
  {
    id: 'private_mode.on.allowed',
    description: 'The allow-list fields are sent',
    client: { private_mode: true },
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-55231', click_id: CLICK, value: '2000000', currency: 'NGN', is_first: true, occurred_at: '2026-10-23T09:12:00Z' } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'account_opened', reference: 'APP-55231', click_id: CLICK, value: '2000000', currency: 'NGN', is_first: true, occurred_at: '2026-10-23T09:12:00Z' } }] },
  },
  {
    id: 'private_mode.on.provider_allowed',
    description: 'provider is on the goal allow-list (a gateway name, not personal data)',
    client: { private_mode: true },
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'order_paid', reference: 'T123456', click_id: CLICK, value: '7500', currency: 'NGN', provider: 'paystack' } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'order_paid', reference: 'T123456', click_id: CLICK, value: '7500', currency: 'NGN', provider: 'paystack' } }] },
  },
  {
    id: 'private_mode.on.provider_batch_and_conversion',
    description: 'provider is allowed on batch items and conversions in private mode too',
    client: { private_mode: true },
    responses: [batchOk(1), ok({ object: 'conversion', id: 'cnv_5' }, 201)],
    steps: [
      { call: 'goals.send_batch', args: { events: [{ goal: 'order_paid', reference: 'R-0', provider: 'stripe' }] } },
      { call: 'conversions.create', args: { params: { external_id: 'ORD-2', goal: 'order_paid', value: '10', provider: 'stripe' } } },
    ],
    expect: {
      requests: [
        { ...BATCH_POST, json: { events: [{ goal: 'order_paid', reference: 'R-0', provider: 'stripe' }] } },
        { method: 'POST', path: '/v1/conversions', json: { external_id: 'ORD-2', goal: 'order_paid', value: '10', provider: 'stripe' } },
      ],
    },
  },
  {
    id: 'private_mode.on.null_is_unset',
    description: 'A null metadata is "unset", not refused',
    client: { private_mode: true },
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-2', metadata: null } }],
    expect: { requests: [{ json: { goal: 'account_opened', reference: 'APP-2' } }] },
  },
  {
    id: 'private_mode.on.reverse_reason',
    description: 'Free-text reason on a reversal is refused',
    client: { private_mode: true },
    steps: [{ call: 'goals.reverse', args: { key: 'loan_disbursed', reference: 'LN-1', reason: 'customer Ada asked' }, expect: { error: guardErr('reason') } }],
    expect: { requests: [] },
  },
  {
    id: 'private_mode.on.reverse_value',
    description: 'A partial reversal value is allowed',
    client: { private_mode: true },
    responses: [ok(goalEvent())],
    steps: [{ call: 'goals.reverse', args: { key: 'loan_disbursed', reference: 'LN-1', value: '1000' } }],
    expect: { requests: [{ json: { goal: 'loan_disbursed', reference: 'LN-1', value: '1000' } }] },
  },
  {
    id: 'private_mode.on.conversion_allowed',
    description: 'conversions.create allows external_id with the goal fields',
    client: { private_mode: true },
    responses: [ok({ object: 'conversion', id: 'cnv_3' }, 201)],
    steps: [{ call: 'conversions.create', args: { params: { external_id: 'ORD-1', click_id: CLICK, goal: 'order_paid', value: '1500.50', currency: 'NGN' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/conversions', json: { external_id: 'ORD-1', click_id: CLICK, goal: 'order_paid', value: '1500.50', currency: 'NGN' } }] },
  },
  ...[
    ['type', { type: 'purchase' }],
    ['amount_minor', { amount_minor: 150050 }],
    ['customer', { customer: { email: PM } }],
  ].map(([field, extra]) => ({
    id: `private_mode.on.conversion_${field}`,
    description: `conversions.create refuses ${field}`,
    client: { private_mode: true },
    steps: [{ call: 'conversions.create', args: { params: { external_id: 'ORD-1', click_id: CLICK, ...extra } }, expect: { error: guardErr(field) } }],
    expect: { requests: [], logs_exclude: [PM] },
  })),
  {
    id: 'private_mode.on.batch',
    description: 'A refused field in a batch throws with the index; nothing is sent',
    client: { private_mode: true },
    steps: [{ call: 'goals.send_batch', args: { events: [ev(0), { ...ev(1), metadata: { email: PM } }] }, expect: { error: guardErr('metadata', { index: 1 }) } }],
    expect: { requests: [] },
  },
  {
    id: 'private_mode.on.background_redacts',
    description: 'Background: a refused event goes to on_error with the reference redacted; the others are sent',
    client: { ...bg, private_mode: true },
    responses: [batchOk(1)],
    steps: [
      { call: 'goal', args: { key: 'account_opened', reference: 'APP-SECRET-77', metadata: { email: PM } } },
      { call: 'goal', args: { key: 'account_opened', reference: 'APP-OK-1' } },
      { call: 'flush' },
    ],
    expect: {
      requests: [{ json: { events: [{ goal: 'account_opened', reference: 'APP-OK-1' }] } }],
      on_error: [{ class: 'PrivateModeFieldRejectedError', field: 'metadata', events: [{ goal: 'account_opened', reference: '[redacted]' }] }],
      logs_exclude: ['APP-SECRET-77', 'APP-OK-1', PM],
    },
  },
  {
    id: 'private_mode.off.no_config',
    description: 'private_mode false never fetches config and sends metadata',
    client: { private_mode: false },
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', metadata: { plan: 'gold' } } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'account_opened', reference: 'APP-1', metadata: { plan: 'gold' } } }] },
  },
  {
    id: 'private_mode.auto.on',
    description: 'auto + config private_mode true: config is fetched, then metadata is refused locally',
    client: auto,
    responses: [ok(config({ private_mode: true }))],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', metadata: { email: PM } }, expect: { error: guardErr('metadata') } }],
    expect: { requests: [CONFIG_GET] },
  },
  {
    id: 'private_mode.auto.off',
    description: 'auto + config private_mode false: metadata is sent',
    client: auto,
    responses: [ok(config()), created],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', metadata: { plan: 'gold' } } }],
    expect: { requests: [CONFIG_GET, { ...GOAL_POST, json: { goal: 'account_opened', reference: 'APP-1', metadata: { plan: 'gold' } } }], warnings: [] },
  },
  {
    id: 'private_mode.auto.cached',
    description: 'Config is cached: two sends, one config request',
    client: auto,
    responses: [ok(config()), created, created],
    steps: [send, { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-2' } }],
    expect: { requests: [CONFIG_GET, GOAL_POST, GOAL_POST] },
  },
  {
    id: 'private_mode.auto.cache_fresh_at_599999',
    description: 'Still cached 599,999 ms later',
    client: auto,
    responses: [ok(config()), created, created],
    steps: [send, { call: 'advance_clock', args: { ms: 599_999 } }, { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-2' } }],
    expect: { requests: [CONFIG_GET, GOAL_POST, GOAL_POST] },
  },
  {
    id: 'private_mode.auto.cache_expires',
    description: 'Refetched once 10 minutes have passed, and the new answer applies',
    client: auto,
    responses: [ok(config()), created, ok(config({ private_mode: true }))],
    steps: [
      send,
      { call: 'advance_clock', args: { ms: 600_000 } },
      { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-2', metadata: { a: 1 } }, expect: { error: guardErr('metadata') } },
    ],
    expect: { requests: [CONFIG_GET, GOAL_POST, CONFIG_GET] },
  },
  {
    id: 'private_mode.auto.config_404_fails_closed',
    description: 'Config unavailable (404 from an older backend): the guard is on, warning config_unavailable',
    client: auto,
    responses: [err(404, 'not_found', 'resource_missing', 'Not found.')],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', metadata: { email: PM } }, expect: { error: guardErr('metadata') } }],
    expect: { requests: [CONFIG_GET], warnings: ['config_unavailable'] },
  },
  {
    id: 'private_mode.auto.config_500_single_attempt',
    description: 'The config request is never retried; an allowed goal is still sent',
    client: { ...auto, max_retries: 3 },
    responses: [srv('internal_error', 500), created],
    steps: [send],
    expect: { requests: [CONFIG_GET, GOAL_POST], warnings: ['config_unavailable'], sleeps_ms: [] },
  },
  {
    id: 'private_mode.auto.config_timeout',
    description: 'A config timeout fails closed too',
    client: { ...auto, timeout_ms: 300 },
    responses: [{ ...ok(config()), delay_ms: 1500 }],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', metadata: { plan: 'gold' } }, expect: { error: guardErr('metadata') } }],
    expect: { requests: [CONFIG_GET], warnings: ['config_unavailable'] },
  },
  {
    id: 'private_mode.auto.negative_cache',
    description: 'After a config failure the SDK waits 60 s before asking again',
    client: auto,
    responses: [srv(), created, created, ok(config()), created],
    steps: [
      send,
      { call: 'advance_clock', args: { ms: 30_000 } },
      { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-2' } },
      { call: 'advance_clock', args: { ms: 30_000 } },
      { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-3' } },
    ],
    expect: { requests: [CONFIG_GET, GOAL_POST, GOAL_POST, CONFIG_GET, GOAL_POST], warnings: ['config_unavailable'] },
  },
  {
    id: 'private_mode.auto.minimum_version',
    description: 'Below the minimum SDK version: one warning per client',
    client: auto,
    responses: [ok(config({ minimum_sdk_versions: { node: '99.0.0', python: '99.0.0', php: '99.0.0', java: '99.0.0', dotnet: '99.0.0', go: '99.0.0' } })), created, created],
    steps: [send, { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-2' } }],
    expect: { requests: [CONFIG_GET, GOAL_POST, GOAL_POST], warnings: ['sdk_below_minimum_version'] },
  },
  {
    id: 'private_mode.auto.unknown_goal',
    description: 'An unknown goal warns once per key and is still sent',
    client: auto,
    responses: [ok(config()), created, created],
    steps: [{ call: 'goals.send', args: { key: 'mystery_goal', reference: 'M-1' } }, { call: 'goals.send', args: { key: 'mystery_goal', reference: 'M-2' } }],
    expect: { requests: [CONFIG_GET, GOAL_POST, GOAL_POST], warnings: ['unknown_goal'] },
  },
  {
    id: 'private_mode.auto.value_rules',
    description: 'value_not_allowed and value_required warn (the server decides)',
    client: auto,
    responses: [ok(config()), created, created],
    steps: [{ call: 'goals.send', args: { key: 'signup', reference: 'S-1', value: '5' } }, { call: 'goals.send', args: { key: 'loan_disbursed', reference: 'L-1' } }],
    expect: { requests: [CONFIG_GET, GOAL_POST, GOAL_POST], warnings: ['value_not_allowed', 'value_required'] },
  },
  {
    id: 'private_mode.auto.config_call',
    description: 'config() returns the cached config',
    client: auto,
    responses: [ok(config({ click_id_param: 'ref' }))],
    steps: [{ call: 'config.get', expect: { result: { private_mode: false, click_id_param: 'ref', organization_id: { $regex: '^org_' } } } }, { call: 'config.get', expect: { result: { click_id_param: 'ref' } } }],
    expect: { requests: [CONFIG_GET] },
  },
  {
    id: 'private_mode.auto.links_skip_config',
    description: 'Link calls never fetch config',
    client: auto,
    responses: [ok(link(), 201)],
    steps: [{ call: 'links.create', args: { params: { destination_url: 'https://example.com/spring' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/links' }] },
  },
  {
    id: 'private_mode.auto.background',
    description: 'Background + auto: the sender fetches config before the first batch',
    client: { ...bg, ...auto },
    responses: [ok(config()), batchOk(1)],
    steps: [{ call: 'goal', args: { key: 'order_paid', reference: 'R-0' } }, { call: 'flush' }],
    expect: { requests: [CONFIG_GET, { ...BATCH_POST, json: { events: [ev(0)] } }], on_error: [] },
  },
]);

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
// ---------------------------------------------------------------------------------------------
add('links', 'Links: create, get, update (202 change requests, 409 locked), list, QR; clicks (SPEC 11)', [
  {
    id: 'links.create',
    description: 'create posts the params and returns the link with its warnings',
    responses: [ok(link({ warnings: [NO_PREVIEW] }), 201)],
    steps: [{ call: 'links.create', args: { params: { destination_url: 'https://example.com/spring', slug: 'spring', tags: ['promo'] } }, expect: { result: { id: LINK, warnings: [{ code: 'no_preview' }] } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/links', query: {}, json: { destination_url: 'https://example.com/spring', slug: 'spring', tags: ['promo'] } }] },
  },
  {
    id: 'links.create.test_page_shorthand',
    description: 'Test links: the clikgate-test:<page> shorthand is sent unchanged; the server stores dev.ciz.to and caps expires_at at 30 days',
    responses: [ok(link({ destination_url: 'https://dev.ciz.to/_t/checkout', domain: 'dev.ciz.to', domain_badge: null, expires_at: '2026-11-25T12:00:00Z' }), 201)],
    steps: [{ call: 'links.create', args: { params: { destination_url: 'clikgate-test:checkout', expires_at: '2027-06-01T00:00:00Z' } }, expect: { result: { domain: 'dev.ciz.to', domain_badge: null, expires_at: '2026-11-25T12:00:00Z' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/links', json: { destination_url: 'clikgate-test:checkout', expires_at: '2027-06-01T00:00:00Z' } }] },
  },
  ...['inspect', 'app-open', 'store'].map((page) => ({
    id: `links.create.test_page_${page}`,
    description: `clikgate-test:${page} is passed through (no local destination validation)`,
    responses: [ok(link({ destination_url: `https://dev.ciz.to/_t/${page}`, domain: 'dev.ciz.to', domain_badge: null }), 201)],
    steps: [{ call: 'links.create', args: { params: { destination_url: `clikgate-test:${page}` } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/links', json: { destination_url: `clikgate-test:${page}` } }] },
  })),
  {
    id: 'links.create.premium_badge',
    description: 'A paid ciz.to link carries domain_badge "premium"',
    client: { api_key: LIVE_KEY },
    responses: [ok(link({ domain: 'ciz.to', short_url: 'https://ciz.to/spring', domain_badge: 'premium', livemode: true }), 201)],
    steps: [{ call: 'links.create', args: { params: { destination_url: 'https://example.com/spring' } }, expect: { result: { domain: 'ciz.to', domain_badge: 'premium' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/links' }] },
  },
  {
    id: 'links.get',
    description: 'get fetches one link',
    responses: [ok(link())],
    steps: [{ call: 'links.get', args: { id: LINK }, expect: { result: { id: LINK, object: 'link' } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/links/${LINK}`, no_body: true }] },
  },
  {
    id: 'links.update.applied',
    description: '200: applied true with the link',
    responses: [ok(link({ title: 'Summer' }))],
    steps: [{ call: 'links.update', args: { id: LINK, params: { title: 'Summer' } }, expect: { result: { applied: true, link: { title: 'Summer' }, change_request: null, warnings: [] } } }],
    expect: { requests: [{ method: 'PATCH', path: `/v1/links/${LINK}`, json: { title: 'Summer' } }] },
  },
  {
    id: 'links.update.warnings',
    description: "200 with warnings: the result's warnings are the link's",
    responses: [ok(link({ warnings: [NO_PREVIEW] }))],
    steps: [{ call: 'links.update', args: { id: LINK, params: { og_title: null } }, expect: { result: { applied: true, warnings: [{ code: 'no_preview', message: { $any: true } }] } } }],
    expect: { requests: [{ method: 'PATCH', json: { og_title: null } }] },
  },
  {
    id: 'links.update.change_request',
    description: '202: the destination change awaits a second person; applied false with change_request',
    responses: [ok(changeRequest, 202)],
    steps: [
      {
        call: 'links.update',
        args: { id: LINK, params: { destination_url: 'https://example.com/summer' } },
        expect: { result: { applied: false, link: null, change_request: { object: 'link_change_request', id: changeRequest.id, status: 'pending', from_url: 'https://example.com/spring', to_url: 'https://example.com/summer', requested_by_type: 'api_key', decision_note: null }, warnings: [] } },
      },
    ],
    expect: { requests: [{ method: 'PATCH', json: { destination_url: 'https://example.com/summer' } }] },
  },
  {
    id: 'links.update.locked',
    description: '409 link_locked → LinkLockedError, one request',
    responses: [err(409, 'conflict', 'link_locked', 'This link is locked. Unlock it in the dashboard first.', 'destination_url')],
    steps: [{ call: 'links.update', args: { id: LINK, params: { destination_url: 'https://example.com/x' } }, expect: { error: { class: 'LinkLockedError', code: 'link_locked', param: 'destination_url' } } }],
    expect: { requests: [{ method: 'PATCH' }], sleeps_ms: [] },
  },
  {
    id: 'links.update.null_clears',
    description: 'An explicit null in params is sent (PATCH clears the field)',
    responses: [ok(link())],
    steps: [{ call: 'links.update', args: { id: LINK, params: { fallback_url: null, expires_at: null } } }],
    expect: { requests: [{ method: 'PATCH', json: { fallback_url: null, expires_at: null } }] },
  },
  {
    id: 'links.list.paginates',
    description: 'list follows next_cursor with starting_after, keeping the other params',
    responses: [
      ok({ object: 'list', data: [link({ id: 'lnk_1' }), link({ id: 'lnk_2' })], has_more: true, next_cursor: 'lnk_2' }),
      ok({ object: 'list', data: [link({ id: 'lnk_3' })], has_more: false, next_cursor: null }),
    ],
    steps: [{ call: 'links.list', args: { params: { limit: 2, status: 'active' } }, expect: { result: { items: [{ id: 'lnk_1' }, { id: 'lnk_2' }, { id: 'lnk_3' }] } } }],
    expect: {
      requests: [
        { method: 'GET', path: '/v1/links', query: { limit: '2', status: 'active' } },
        { method: 'GET', path: '/v1/links', query: { limit: '2', status: 'active', starting_after: 'lnk_2' } },
      ],
    },
  },
  {
    id: 'links.list.metadata_filter',
    description: 'A metadata map is sent as metadata[<key>]=<value> query parameters (SPEC section 21)',
    responses: [ok({ object: 'list', data: [link({ id: 'lnk_1', metadata: { seller_id: 'sel_ada' } })], has_more: false, next_cursor: null })],
    steps: [{ call: 'links.list', args: { params: { status: 'active', metadata: { seller_id: 'sel_ada', product_id: 'prd_ankara_6y' } } }, expect: { result: { items: [{ id: 'lnk_1', metadata: { seller_id: 'sel_ada' } }] } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/links', query: { status: 'active', 'metadata[seller_id]': 'sel_ada', 'metadata[product_id]': 'prd_ankara_6y' } }] },
  },
  {
    id: 'links.list.null_cursor_stops',
    description: 'has_more true with a null next_cursor stops',
    responses: [ok({ object: 'list', data: [link({ id: 'lnk_1' })], has_more: true, next_cursor: null })],
    steps: [{ call: 'links.list', args: {}, expect: { result: { items: [{ id: 'lnk_1' }] } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/links', query: {} }] },
  },
  {
    id: 'links.list.lazy',
    description: 'Pages are fetched lazily: taking 1 item makes 1 request',
    responses: [ok({ object: 'list', data: [link({ id: 'lnk_1' }), link({ id: 'lnk_2' })], has_more: true, next_cursor: 'lnk_2' })],
    steps: [{ call: 'links.list', args: { params: { limit: 2 }, max_items: 1 }, expect: { result: { items: [{ id: 'lnk_1' }] } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/links', query: { limit: '2' } }] },
  },
  {
    id: 'links.list_page',
    description: 'list_page returns one page as is',
    responses: [ok({ object: 'list', data: [link({ id: 'lnk_1' })], has_more: true, next_cursor: 'lnk_1' })],
    steps: [{ call: 'links.list_page', args: { params: { tag: 'promo', limit: 1 } }, expect: { result: { object: 'list', has_more: true, next_cursor: 'lnk_1', data: [{ id: 'lnk_1' }] } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/links', query: { tag: 'promo', limit: '1' } }] },
  },
  {
    id: 'links.qr.svg',
    description: 'qr returns bytes and the content type',
    responses: [{ status: 200, headers: { 'content-type': 'image/svg+xml' }, body_text: SVG }],
    steps: [{ call: 'links.qr', args: { id: LINK, format: 'svg', size: 512 }, expect: { result: { content_type: 'image/svg+xml', bytes_length: Buffer.byteLength(SVG) } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/links/${LINK}/qr`, query: { format: 'svg', size: '512' } }] },
  },
  {
    id: 'links.qr.png',
    description: 'Binary bodies are returned unchanged',
    responses: [{ status: 200, headers: { 'content-type': 'image/png' }, body_base64: PNG }],
    steps: [{ call: 'links.qr', args: { id: LINK, format: 'png' }, expect: { result: { content_type: 'image/png', bytes_length: Buffer.from(PNG, 'base64').length } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/links/${LINK}/qr`, query: { format: 'png' } }] },
  },
  {
    id: 'clicks.get',
    description: 'clicks.get fetches one click',
    responses: [ok(click)],
    steps: [{ call: 'clicks.get', args: { id: CLICK }, expect: { result: { id: CLICK, country: 'NG', is_suspected_bot: false } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/clicks/${CLICK}` }] },
  },
  {
    id: 'conversions.create',
    description: 'conversions.create posts the wire params',
    responses: [ok({ object: 'conversion', id: 'cnv_4', status: 'attributed' }, 201)],
    steps: [{ call: 'conversions.create', args: { params: { external_id: 'shopify:5512093', click_id: CLICK, type: 'purchase', amount_minor: 5000000, currency: 'NGN' } }, expect: { result: { id: 'cnv_4' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/conversions', json: { external_id: 'shopify:5512093', click_id: CLICK, type: 'purchase', amount_minor: 5000000, currency: 'NGN' } }] },
  },
  {
    id: 'conversions.reverse',
    description: 'conversions.reverse posts to /reverse',
    responses: [ok({ object: 'conversion', id: 'cnv_4', status: 'reversed' })],
    steps: [{ call: 'conversions.reverse', args: { id: 'cnv_4', params: { amount_minor: 2000000, reason: 'partial refund' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/conversions/cnv_4/reverse', json: { amount_minor: 2000000, reason: 'partial refund' } }] },
  },
  {
    id: 'conversions.create.payment_goal',
    description: 'conversions.create on a Payment goal sends provider and answers with the goal event (object goal_event), returned as is',
    responses: [ok(payGoal({ reference: 'ORD-77', payment: { confirmation_id: PCF, match_status: 'matched', report_id: PRP, provider: 'paystack' } }), 201)],
    steps: [
      {
        call: 'conversions.create',
        args: { params: { external_id: 'ORD-77', goal: 'order_paid', click_id: CLICK, value: '7500', currency: 'NGN', provider: 'paystack' } },
        expect: { result: { object: 'goal_event', status: 'counted', goal_kind: 'payment', counted: true, payment: { provider: 'paystack', match_status: 'matched' } } },
      },
    ],
    expect: { requests: [{ method: 'POST', path: '/v1/conversions', json: { external_id: 'ORD-77', goal: 'order_paid', click_id: CLICK, value: '7500', currency: 'NGN', provider: 'paystack' } }] },
  },
  {
    id: 'conversions.create.payment_goal_waiting',
    description: 'Without a click ID the Payment goal conversion waits for its report (status waiting, the confirmation id)',
    responses: [ok({ ...paymentWaiting, reference: 'ORD-78' }, 201)],
    steps: [{ call: 'conversions.create', args: { params: { external_id: 'ORD-78', goal: 'order_paid', amount_minor: 750000, currency: 'NGN', provider: 'paystack' } }, expect: { result: { object: 'goal_event', id: PCF, status: 'waiting', reason: 'waiting_for_confirmation' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/conversions', json: { external_id: 'ORD-78', goal: 'order_paid', amount_minor: 750000, currency: 'NGN', provider: 'paystack' } }] },
  },
  {
    id: 'conversions.create.payment_goal_missing_provider',
    description: 'A Payment goal conversion without provider → 422 payment_goal_needs_confirmation (not retried)',
    responses: [goalErr(422, 'invalid_request', 'payment_goal_needs_confirmation', 'order_paid is a Payment goal: send provider and reference so your payment provider or server can confirm it.', 'provider', { missing: ['provider'] })],
    steps: [{ call: 'conversions.create', args: { params: { external_id: 'ORD-79', goal: 'order_paid', value: '10' } }, expect: { error: { class: 'InvalidRequestError', code: 'payment_goal_needs_confirmation', param: 'provider', http_status: 422 } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/conversions' }] },
  },
  {
    id: 'conversions.create.standard_unchanged',
    description: 'A conversion for a Standard goal still answers with the conversion object',
    responses: [ok({ object: 'conversion', id: 'cnv_6', status: 'attributed' }, 201)],
    steps: [{ call: 'conversions.create', args: { params: { external_id: 'ORD-80', goal: 'account_opened', provider: 'paystack' } }, expect: { result: { object: 'conversion', id: 'cnv_6' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/conversions', json: { external_id: 'ORD-80', goal: 'account_opened', provider: 'paystack' } }] },
  },
  {
    id: 'conversions.reverse.no_params',
    description: 'Without params the body is {}',
    responses: [ok({ object: 'conversion', id: 'cnv_4', status: 'reversed' })],
    steps: [{ call: 'conversions.reverse', args: { id: 'cnv_4' } }],
    expect: { requests: [{ method: 'POST', path: '/v1/conversions/cnv_4/reverse', json: {} }] },
  },
]);

// ---------------------------------------------------------------------------------------------
const SECRET = 'whsec_test_5f2bc1d0a9e84f7b';
const OLD_SECRET = 'whsec_test_old_7a1d33e2c0';
const event = {
  id: 'evt_01JCK8Z9V7Q4M2N6P8R0S2T4EV',
  object: 'event',
  type: 'goal.completed',
  api_version: '2026-10-01',
  created_at: '2026-10-26T12:00:00Z',
  organization_id: 'org_01JCK8Z9V7Q4M2N6P8R0S2T4OR',
  livemode: false,
  data: { object: { object: 'goal_event', id: 'cnv_1', goal: 'account_opened', value: '2000000', currency: 'NGN' }, previous_attributes: null },
};
const BODY = JSON.stringify(event);
const sig = (secret, t, body = BODY) => createHmac('sha256', secret).update(`${t}.`).update(Buffer.from(body, 'utf8')).digest('hex');
const hdr = (t, ...sigs) => [`t=${t}`, ...sigs.map((s) => `v1=${s}`)].join(',');
const wh = (id, description, args, expectation, call = 'webhooks.verify') => ({
  id: `webhooks.${id}`,
  description,
  steps: [{ call, args: { now: NOW_S, tolerance: 300, ...args }, expect: expectation }],
  expect: { requests: [] },
});
const verified = { result: { id: event.id, type: 'goal.completed', data: { object: { goal: 'account_opened' } } } };
const sigErr = (code) => ({ error: { class: 'SignatureVerificationError', code, message_excludes: [SECRET, sig(SECRET, NOW_S)] } });
const UNICODE = JSON.stringify({ ...event, data: { object: { note: 'Ọjà ₦ 東京 😀' } } });
// subscription.updated : sent when a Growth add-on is activated, set to end at renewal, or kept.
// data.object is the subscription with add_ons[]; data.change is add_on.activated | add_on.remove_at_renewal.
const SUB_EVENT = JSON.stringify({
  id: 'evt_01JCK8Z9V7Q4M2N6P8R0S2T4SU',
  object: 'event',
  type: 'subscription.updated',
  api_version: '2026-10-01',
  created_at: '2026-10-27T09:00:00Z',
  organization_id: 'org_01JCK8Z9V7Q4M2N6P8R0S2T4OR',
  livemode: true,
  data: {
    object: {
      object: 'subscription',
      id: 'sub_01JCK8Z9V7Q4M2N6P8R0S2T4SB',
      plan_key: 'growth',
      add_ons: [{ key: 'domains_pack', name: 'Domains pack', status: 'active', amount_minor: 4000000, ends_at: null, remove_at_renewal: false }],
    },
    previous_attributes: null,
    change: 'add_on.activated',
    add_on_key: 'domains_pack',
  },
});
// link.destination_changed: data.object is the link,
// plus from, to, actor {type, id, api_key_prefix, requested_by?, change_request_id?}, actor_type and api_key_prefix
const DEST_EVENT = JSON.stringify({
  id: 'evt_01JCK8Z9V7Q4M2N6P8R0S2T4DC',
  object: 'event',
  type: 'link.destination_changed',
  api_version: '2026-10-01',
  created_at: '2026-10-26T12:05:00Z',
  organization_id: 'org_01JCK8Z9V7Q4M2N6P8R0S2T4OR',
  livemode: true,
  data: {
    object: { object: 'link', id: 'lnk_01JCK8Z9V7Q4M2N6P8R0S2T4AA', destination_url: 'https://example.com/summer', locked: false },
    previous_attributes: null,
    from: 'https://example.com/spring',
    to: 'https://example.com/summer',
    actor: { type: 'user', id: 'usr_01JCK8Z9V7Q4M2N6P8R0S2T4US', api_key_prefix: null, requested_by: 'key_01JCK8Z9V7Q4M2N6P8R0S2T4KY', change_request_id: 'lcr_01JCK8Z9V7Q4M2N6P8R0S2T4CR' },
    actor_type: 'user',
    api_key_prefix: null,
  },
});
add('webhooks', 'Webhook signature verification (SPEC 14)', [
  wh('valid', 'A valid signature returns the parsed event', { raw_body: BODY, header: hdr(NOW_S, sig(SECRET, NOW_S)), secret: SECRET }, verified),
  wh('valid.bytes', 'A byte buffer body works the same', { raw_body: { $bytes_base64: Buffer.from(BODY).toString('base64') }, header: hdr(NOW_S, sig(SECRET, NOW_S)), secret: SECRET }, verified),
  wh('valid.unicode', 'Multi-byte UTF-8 is signed over its bytes', { raw_body: UNICODE, header: hdr(NOW_S, sig(SECRET, NOW_S, UNICODE)), secret: SECRET }, { result: { id: event.id, data: { object: { note: 'Ọjà ₦ 東京 😀' } } } }),
  wh('valid.whitespace', 'Spaces around parts are trimmed', { raw_body: BODY, header: ` t=${NOW_S} ,  v1=${sig(SECRET, NOW_S)} `, secret: SECRET }, verified),
  wh('valid.rotation_second', 'During rotation the header has two v1 values (new first); the old secret matches the second', { raw_body: BODY, header: hdr(NOW_S, sig('whsec_new_rotated_9', NOW_S), sig(SECRET, NOW_S)), secret: SECRET }, verified),
  wh('valid.v0_ignored', 'Unknown schemes are ignored', { raw_body: BODY, header: `t=${NOW_S},v0=deadbeef,v1=${sig(SECRET, NOW_S)}`, secret: SECRET }, verified),
  wh('valid.edge_of_tolerance', 'Exactly 300 s old is accepted', { raw_body: BODY, header: hdr(NOW_S - 300, sig(SECRET, NOW_S - 300)), secret: SECRET }, verified),
  wh('valid.tolerance_zero', 'tolerance 0 disables the time check (tests only)', { raw_body: BODY, header: hdr(NOW_S - 86400, sig(SECRET, NOW_S - 86400)), secret: SECRET, tolerance: 0 }, verified),
  wh('valid.custom_tolerance', 'A custom tolerance of 600 s accepts 500 s old', { raw_body: BODY, header: hdr(NOW_S - 500, sig(SECRET, NOW_S - 500)), secret: SECRET, tolerance: 600 }, verified),
  wh('valid.subscription_updated', 'subscription.updated carries the subscription with add_ons, change and add_on_key', { raw_body: SUB_EVENT, header: hdr(NOW_S, sig(SECRET, NOW_S, SUB_EVENT)), secret: SECRET }, { result: { type: 'subscription.updated', data: { object: { object: 'subscription', plan_key: 'growth', add_ons: [{ key: 'domains_pack', status: 'active', amount_minor: 4000000, remove_at_renewal: false }] }, change: 'add_on.activated', add_on_key: 'domains_pack' } } }),
  wh('valid.link_destination_changed', 'link.destination_changed carries the link, from, to and the actor', { raw_body: DEST_EVENT, header: hdr(NOW_S, sig(SECRET, NOW_S, DEST_EVENT)), secret: SECRET }, { result: { type: 'link.destination_changed', data: { object: { object: 'link' }, from: 'https://example.com/spring', to: 'https://example.com/summer', actor: { type: 'user', change_request_id: 'lcr_01JCK8Z9V7Q4M2N6P8R0S2T4CR' }, actor_type: 'user' } } }),
  wh('expired', '301 s old is refused', { raw_body: BODY, header: hdr(NOW_S - 301, sig(SECRET, NOW_S - 301)), secret: SECRET }, sigErr('timestamp_outside_tolerance')),
  wh('future', '301 s in the future is refused', { raw_body: BODY, header: hdr(NOW_S + 301, sig(SECRET, NOW_S + 301)), secret: SECRET }, sigErr('timestamp_outside_tolerance')),
  wh('tampered', 'A changed body fails', { raw_body: BODY.replace('2000000', '9000000'), header: hdr(NOW_S, sig(SECRET, NOW_S)), secret: SECRET }, sigErr('no_matching_signature')),
  wh('tampered_timestamp', 'A changed timestamp fails', { raw_body: BODY, header: hdr(NOW_S - 1, sig(SECRET, NOW_S)), secret: SECRET }, sigErr('no_matching_signature')),
  wh('wrong_secret', 'The wrong secret fails', { raw_body: BODY, header: hdr(NOW_S, sig(SECRET, NOW_S)), secret: 'whsec_wrong' }, sigErr('no_matching_signature')),
  wh('secret_without_prefix', 'The key is the whole secret including whsec_', { raw_body: BODY, header: hdr(NOW_S, sig(SECRET.slice(6), NOW_S)), secret: SECRET }, sigErr('no_matching_signature')),
  wh('uppercase_hex', 'Signatures are lowercase hex; uppercase does not match', { raw_body: BODY, header: hdr(NOW_S, sig(SECRET, NOW_S).toUpperCase()), secret: SECRET }, sigErr('no_matching_signature')),
  wh('short_signature', 'A truncated signature is a mismatch, not a crash', { raw_body: BODY, header: hdr(NOW_S, sig(SECRET, NOW_S).slice(0, 20)), secret: SECRET }, sigErr('no_matching_signature')),
  wh('missing_header', 'An empty header', { raw_body: BODY, header: '', secret: SECRET }, sigErr('missing_signature')),
  wh('missing_header_null', 'A missing (null) header', { raw_body: BODY, header: null, secret: SECRET }, sigErr('missing_signature')),
  wh('no_v1', 'No v1 value', { raw_body: BODY, header: `t=${NOW_S}`, secret: SECRET }, sigErr('malformed_signature')),
  wh('no_t', 'No timestamp', { raw_body: BODY, header: `v1=${sig(SECRET, NOW_S)}`, secret: SECRET }, sigErr('malformed_signature')),
  wh('bad_t', 'A non-numeric timestamp', { raw_body: BODY, header: `t=abc,v1=${sig(SECRET, NOW_S)}`, secret: SECRET }, sigErr('malformed_signature')),
  wh('only_v0', 'Only an unknown scheme', { raw_body: BODY, header: `t=${NOW_S},v0=${sig(SECRET, NOW_S)}`, secret: SECRET }, sigErr('malformed_signature')),
  wh('not_json', 'A correctly signed body that is not JSON', { raw_body: 'hello', header: hdr(NOW_S, sig(SECRET, NOW_S, 'hello')), secret: SECRET }, sigErr('invalid_payload')),
  wh('json_array', 'A correctly signed JSON array is not an event', { raw_body: '[1,2]', header: hdr(NOW_S, sig(SECRET, NOW_S, '[1,2]')), secret: SECRET }, sigErr('invalid_payload')),
  wh('any.second_secret', 'verify_any: the second secret matches', { raw_body: BODY, header: hdr(NOW_S, sig(SECRET, NOW_S)), secrets: [OLD_SECRET, SECRET] }, verified, 'webhooks.verify_any'),
  wh('any.first_secret', 'verify_any: the first secret matches the second v1', { raw_body: BODY, header: hdr(NOW_S, sig('whsec_other', NOW_S), sig(OLD_SECRET, NOW_S)), secrets: [OLD_SECRET, SECRET] }, verified, 'webhooks.verify_any'),
  wh('any.none', 'verify_any: no secret matches', { raw_body: BODY, header: hdr(NOW_S, sig('whsec_other', NOW_S)), secrets: [OLD_SECRET, SECRET] }, sigErr('no_matching_signature'), 'webhooks.verify_any'),
  wh('any.expired', 'verify_any still checks the timestamp', { raw_body: BODY, header: hdr(NOW_S - 400, sig(SECRET, NOW_S - 400)), secrets: [SECRET] }, sigErr('timestamp_outside_tolerance'), 'webhooks.verify_any'),
  wh('any.empty', 'verify_any with no secrets is an argument error', { raw_body: BODY, header: hdr(NOW_S, sig(SECRET, NOW_S)), secrets: [] }, { error: { class: 'InvalidRequestError', code: 'invalid_argument' } }, 'webhooks.verify_any'),
]);

// ---------------------------------------------------------------------------------------------
const req = (url, headers = {}) => ({ request: { url, headers } });
const fr = (id, description, request, value, { pre = [], requests = [], ...extra } = {}) => ({
  id: `click_ids.from_request.${id}`,
  description,
  ...extra,
  steps: [...pre, { call: 'click_ids.from_request', args: request, expect: { result: { value } } }],
  expect: { requests },
});
const pm = (id, description, payload, value) => ({
  id: `click_ids.payment_metadata.${id}`,
  description,
  steps: [{ call: 'click_ids.from_payment_metadata', args: { payload }, expect: { result: { value } } }],
  expect: { requests: [] },
});
const ch = (id, description, args, value, client = {}) => ({
  id: `click_ids.cookie_header.${id}`,
  description,
  client,
  steps: [{ call: 'click_ids.cookie_header', args, expect: typeof value === 'string' ? { result: { value } } : value }],
  expect: { requests: [] },
});
const iv = (id, value, expected) => ({
  id: `click_ids.is_valid.${id}`,
  description: `is_valid(${JSON.stringify(value)}) is ${expected}`,
  steps: [{ call: 'click_ids.is_valid', args: { id: value }, expect: { result: { value: expected } } }],
  expect: { requests: [] },
});
// click_ids.keep, the /cg/keep route on the business's own server
const KEEP_URL = 'https://shop.example.com/cg/keep';
const KEEP_NO_STORE = 'no-store, private';
const keepReq = (headers, body, method = 'POST', url = KEEP_URL) => ({ method, url, headers: { host: 'shop.example.com', ...headers }, body });
// SPEC 13.2: the web script states attribution "allowed" (it calls /cg/keep only then)
const keepBody = (clickId, pageClickId = clickId) => JSON.stringify({ click_id: clickId, page_click_id: pageClickId, attribution: 'allowed' });
const SAME = { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const kept = (id, days = 30, param = 'cgid') => [
  `_cg_${param}=${id}; Path=/; Max-Age=${days * 86400}; SameSite=Lax; Secure`,
  `_cg_kept=s; Path=/; Max-Age=${days * 86400}; SameSite=Lax; Secure`,
  `_cg_ok=1; Path=/; Max-Age=${days * 86400}; SameSite=Lax; Secure`,
];
const keep = (id, description, request, status, setCookie, { options = {}, client = {}, extraHeaders } = {}) => ({
  id: `click_ids.keep.${id}`,
  description,
  client,
  steps: [{
    call: 'click_ids.keep',
    args: { request, ...options },
    expect: {
      exact: true,
      result: { status, cache_control: KEEP_NO_STORE, set_cookie: setCookie, body: '', location: null, ...(extraHeaders ?? {}) },
    },
  }],
  expect: { requests: [] },
});
function keepCases() {
  return [
    keep('same_origin', 'Sec-Fetch-Site same-origin, matching IDs: 204 with the cookie and the marker', keepReq(SAME, keepBody(CLICK)), 204, kept(CLICK)),
    keep('origin_matches_host', 'No Sec-Fetch-Site; an Origin matching Host is accepted', keepReq({ origin: 'https://shop.example.com', 'content-type': 'application/json' }, keepBody(CLICK)), 204, kept(CLICK)),
    keep('header_case', 'Header names in any case', keepReq({ 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' }, keepBody(CLICK)), 204, kept(CLICK)),
    keep('cross_site', 'Sec-Fetch-Site cross-site is refused (403), nothing set', keepReq({ 'sec-fetch-site': 'cross-site', origin: 'https://evil.example.net' }, keepBody(CLICK)), 403, []),
    keep('same_site_subdomain', 'Sec-Fetch-Site same-site (another subdomain) is refused', keepReq({ 'sec-fetch-site': 'same-site', origin: 'https://blog.example.com' }, keepBody(CLICK)), 403, []),
    keep('cross_site_even_with_matching_origin', 'A Sec-Fetch-Site other than same-origin wins over the Origin', keepReq({ 'sec-fetch-site': 'cross-site', origin: 'https://shop.example.com' }, keepBody(CLICK)), 403, []),
    keep('origin_mismatch', 'An Origin for another host is refused', keepReq({ origin: 'https://evil.example.net' }, keepBody(CLICK)), 403, []),
    keep('origin_other_port', 'An Origin with another port is refused', keepReq({ origin: 'https://shop.example.com:8443' }, keepBody(CLICK)), 403, []),
    keep('no_origin', 'Neither Sec-Fetch-Site nor Origin: refused', keepReq({ 'content-type': 'application/json' }, keepBody(CLICK)), 403, []),
    keep('origin_null', 'Origin "null" is refused', keepReq({ origin: 'null' }, keepBody(CLICK)), 403, []),
    keep('get', 'GET is refused (405, Allow: POST); the query is never read', keepReq(SAME, '', 'GET', `${KEEP_URL}?click_id=${CLICK}&page_click_id=${CLICK}`), 405, [], { extraHeaders: { allow: 'POST' } }),
    keep('mismatch', 'The click ID must equal the page URL click ID (400)', keepReq(SAME, keepBody(CLICK, CLICK2)), 400, []),
    keep('page_missing', 'Without page_click_id: 400', keepReq(SAME, JSON.stringify({ click_id: CLICK, attribution: 'allowed' })), 400, []),
    keep('invalid', 'An invalid click ID: 400', keepReq(SAME, keepBody('clk_bad')), 400, []),
    keep('lowercase', 'A lowercase click ID: 400', keepReq(SAME, keepBody(CLICK.toLowerCase())), 400, []),
    keep('script_in_value', 'Markup in the value is refused and never echoed', keepReq(SAME, keepBody('<script>alert(1)</script>')), 400, []),
    keep('not_json', 'A body that is not JSON: 400', keepReq(SAME, 'click_id=' + CLICK), 400, []),
    keep('array_body', 'A JSON array body: 400', keepReq(SAME, '[]'), 400, []),
    keep('too_large', 'A body over 1 KB: 400', keepReq(SAME, JSON.stringify({ click_id: CLICK, page_click_id: CLICK, pad: 'x'.repeat(1100) })), 400, []),
    keep('name_from_config', 'A cookie name sent in the request is ignored; the name comes from configuration', keepReq(SAME, JSON.stringify({ click_id: CLICK, page_click_id: CLICK, attribution: 'allowed', name: 'session', param: 'evil', cookie: 'x' })), 204, kept(CLICK)),
    keep('custom_param', 'click_id_param "ref": the cookie is _cg_ref', keepReq(SAME, keepBody(CLICK)), 204, kept(CLICK, 30, 'ref'), { client: { click_id_param: 'ref' } }),
    keep('days', 'days 90: Max-Age 7776000 on every cookie', keepReq(SAME, keepBody(CLICK)), 204, kept(CLICK, 90), { options: { days: 90 } }),
  ];
}

// SPEC 13.2: consent before the click-ID cookie (the _cg_ok marker, the consent option and the edge rule)
const UA_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0';
const consentFr = (id, description, headers, value, { url = 'https://shop.example.com/checkout', consent } = {}) => ({
  id: `click_ids.consent.${id}`,
  description,
  steps: [{ call: 'click_ids.from_request', args: { request: { url, headers }, ...(consent === undefined ? {} : { consent }) }, expect: { result: { value } } }],
  expect: { requests: [] },
});
function consentCases() {
  const keepConsent = (id, description, body, { headers = {}, status = 400, setCookie = [] } = {}) => ({
    ...keep('x', description, keepReq({ ...SAME, ...headers }, body), status, setCookie),
    id: `click_ids.consent.${id}`,
  });
  // An older web script sends no statement: consent unknown, so the edge rule decides on the keep request itself
  const OLD_BODY = JSON.stringify({ click_id: CLICK, page_click_id: CLICK });
  const keptAsBefore = kept(CLICK).slice(0, 2);
  const persisted = (consent, existing, setCookie) => [{ call: 'click_ids.persist', args: { id: CLICK, secure: true, consent, existing_set_cookie: existing }, expect: { result: { set_cookie: setCookie } } }];
  const ctxConsent = (consent, result) => [{
    call: 'click_ids.context',
    args: { request: { url: 'https://shop.example.com/checkout', headers: { cookie: `_cg_cgid=${CLICK}; _cg_kept=s`, 'CF-IPCountry': 'DE', 'user-agent': UA_LINUX } }, ...(consent === undefined ? {} : { consent }) },
    expect: { exact: true, result },
  }];
  return [
    consentFr('eea_cookie_without_marker', 'CF-IPCountry DE without the _cg_ok marker: the cookie is not read', { cookie: `_cg_cgid=${CLICK}`, 'CF-IPCountry': 'DE' }, null),
    consentFr('eea_cookie_with_marker', 'CF-IPCountry DE (any case) with _cg_ok=1, kept with attribution allowed: read', { cookie: `_cg_cgid=${CLICK}; _cg_ok=1`, 'cf-ipcountry': 'de' }, CLICK),
    consentFr('eea_marker_other_value', '_cg_ok=0 is not the marker', { cookie: `_cg_cgid=${CLICK}; _cg_ok=0`, 'CF-IPCountry': 'FR' }, null),
    consentFr('eea_falls_to_header', 'No consent for the cookie: the Clikgate-Click-Id header (sent by the page) still counts', { cookie: `_cg_cgid=${CLICK}`, 'CF-IPCountry': 'DE', 'Clikgate-Click-Id': CLICK2 }, CLICK2),
    consentFr('eea_query_unaffected', 'The query parameter (this request only, nothing stored) is used without consent', { cookie: `_cg_cgid=${CLICK2}`, 'CF-IPCountry': 'DE' }, CLICK, { url: `https://shop.example.com/landing?cgid=${CLICK}` }),
    consentFr('uk_cloudfront', 'CloudFront-Viewer-Country GB: the UK is a consent region', { cookie: `_cg_cgid=${CLICK}`, 'CloudFront-Viewer-Country': 'GB' }, null),
    consentFr('switzerland_vercel', 'X-Vercel-IP-Country CH: Switzerland is a consent region', { cookie: `_cg_cgid=${CLICK}`, 'X-Vercel-IP-Country': 'CH' }, null),
    consentFr('nigeria', 'CF-IPCountry NG, outside the default consent regions: read as before', { cookie: `_cg_cgid=${CLICK}`, 'CF-IPCountry': 'NG' }, CLICK),
    consentFr('unknown_country', 'CF-IPCountry XX (unknown): read as before', { cookie: `_cg_cgid=${CLICK}`, 'CF-IPCountry': 'XX' }, CLICK),
    consentFr('first_country_header_wins', 'CF-IPCountry NG comes before CloudFront-Viewer-Country DE', { cookie: `_cg_cgid=${CLICK}`, 'CF-IPCountry': 'NG', 'CloudFront-Viewer-Country': 'DE' }, CLICK),
    consentFr('option_true', 'consent: true in Germany without the marker: read', { cookie: `_cg_cgid=${CLICK}`, 'CF-IPCountry': 'DE' }, CLICK, { consent: true }),
    consentFr('option_false', 'consent: false in Nigeria, even with the marker: the cookie is never read', { cookie: `_cg_cgid=${CLICK}; _cg_ok=1`, 'CF-IPCountry': 'NG' }, null, { consent: false }),
    { id: 'click_ids.consent.context_eea_without_marker', description: 'context(): no consent for the cookie in Germany: no click ID, not kept', steps: ctxConsent(undefined, { click_id: null, kept_by: null, browser_engine: 'gecko', platform: 'linux' }), expect: { requests: [] } },
    { id: 'click_ids.consent.context_option_true', description: 'context() with consent: true: the cookie and its marker as before', steps: ctxConsent(true, { click_id: CLICK, kept_by: 'server_cookie', browser_engine: 'gecko', platform: 'linux' }), expect: { requests: [] } },
    { id: 'click_ids.consent.persist_option_true', description: 'persist with consent: true also writes the _cg_ok marker', steps: persisted(true, [], [`_cg_cgid=${CLICK}; Path=/; Max-Age=2592000; SameSite=Lax; Secure`, '_cg_kept=s; Path=/; Max-Age=2592000; SameSite=Lax; Secure', '_cg_ok=1; Path=/; Max-Age=2592000; SameSite=Lax; Secure']), expect: { requests: [] } },
    { id: 'click_ids.consent.persist_option_false', description: 'persist with consent: false writes nothing', steps: persisted(false, ['session=abc; Path=/; HttpOnly'], ['session=abc; Path=/; HttpOnly']), expect: { requests: [] } },
    keepConsent('keep_without_statement', '/cg/keep without a statement (an older web script), no country header: kept as before (two cookies, no _cg_ok)', OLD_BODY, { status: 204, setCookie: keptAsBefore }),
    keepConsent('keep_without_statement_nigeria', '/cg/keep without a statement, CF-IPCountry NG: kept as before', OLD_BODY, { headers: { 'cf-ipcountry': 'NG' }, status: 204, setCookie: keptAsBefore }),
    keepConsent('keep_without_statement_eea', '/cg/keep without a statement, CF-IPCountry DE: consent unknown in a consent region, 400 and nothing set', OLD_BODY, { headers: { 'cf-ipcountry': 'DE' } }),
    keepConsent('keep_without_statement_eea_marker', '/cg/keep without a statement, CF-IPCountry DE with the _cg_ok=1 marker: kept as before', OLD_BODY, { headers: { 'cf-ipcountry': 'DE', cookie: '_cg_ok=1' }, status: 204, setCookie: keptAsBefore }),
    keepConsent('keep_statement_in_eea', '/cg/keep with attribution "allowed", CF-IPCountry DE: the statement wins, three cookies', keepBody(CLICK), { headers: { 'cf-ipcountry': 'DE' }, status: 204, setCookie: kept(CLICK) }),
    keepConsent('keep_attribution_denied', '/cg/keep with attribution other than "allowed": 400, no cookies', JSON.stringify({ click_id: CLICK, page_click_id: CLICK, attribution: 'denied' })),
    keepConsent('keep_attribution_not_string', '/cg/keep with attribution true (not the string "allowed"): 400, no cookies', JSON.stringify({ click_id: CLICK, page_click_id: CLICK, attribution: true }), { headers: { 'cf-ipcountry': 'NG' } }),
  ];
}

const UA_IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/124.0.6367.88 Mobile/15E148 Safari/604.1';
const UA_IPAD_SAFARI = 'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const UA_MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
const UA_MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const UA_ANDROID_SAMSUNG = 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/24.0 Chrome/117.0.0.0 Mobile Safari/537.36';
const UA_WIN_FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0';
const UA_WIN_EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0';
const UA_LINUX_FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0';
const ctx = (id, description, request, result, client = {}) => ({
  id: `click_ids.context.${id}`,
  description,
  client,
  steps: [{ call: 'click_ids.context', args: { request }, expect: { exact: true, result } }],
  expect: { requests: [] },
});
function contextCases() {
  const r = (headers, url = 'https://shop.example.com/checkout') => ({ url, headers });
  return [
    ctx('server_cookie', 'Cookie plus the _cg_kept=s marker: server_cookie; iPhone Chrome is webkit_ios', r({ cookie: `_cg_cgid=${CLICK}; _cg_kept=s`, 'user-agent': UA_IPHONE_CHROME }), { click_id: CLICK, kept_by: 'server_cookie', browser_engine: 'webkit_ios', platform: 'ios' }),
    ctx('script_cookie', 'Cookie without the marker: script_cookie; Mac Safari', r({ cookie: `_cg_cgid=${CLICK}`, 'user-agent': UA_MAC_SAFARI }), { click_id: CLICK, kept_by: 'script_cookie', browser_engine: 'safari_mac', platform: 'macos' }),
    ctx('marker_other_value', 'A marker other than "s" does not count', r({ cookie: `_cg_cgid=${CLICK}; _cg_kept=x`, 'user-agent': UA_MAC_CHROME }), { click_id: CLICK, kept_by: 'script_cookie', browser_engine: 'chromium', platform: 'macos' }),
    ctx('header_is_form', 'The Clikgate-Click-Id header (a form or app field): form', r({ 'clikgate-click-id': CLICK, 'user-agent': UA_WIN_FIREFOX }), { click_id: CLICK, kept_by: 'form', browser_engine: 'gecko', platform: 'windows' }),
    ctx('query_not_kept', 'From the URL: not kept yet (kept_by null)', r({ 'user-agent': UA_ANDROID_SAMSUNG }, `https://shop.example.com/?cgid=${CLICK}`), { click_id: CLICK, kept_by: null, browser_engine: 'chromium', platform: 'android' }),
    ctx('none', 'No click ID: nulls; iPad Safari', r({ 'user-agent': UA_IPAD_SAFARI }), { click_id: null, kept_by: null, browser_engine: 'webkit_ios', platform: 'ios' }),
    ctx('edge_windows', 'Edge on Windows: chromium', r({ 'user-agent': UA_WIN_EDGE }), { click_id: null, kept_by: null, browser_engine: 'chromium', platform: 'windows' }),
    ctx('linux_firefox', 'Firefox on Linux: gecko', r({ 'user-agent': UA_LINUX_FIREFOX }), { click_id: null, kept_by: null, browser_engine: 'gecko', platform: 'linux' }),
    ctx('no_user_agent', 'No User-Agent: other/other', r({}), { click_id: null, kept_by: null, browser_engine: 'other', platform: 'other' }),
    ctx('custom_param', 'click_id_param "ref": _cg_ref and the marker', r({ cookie: `_cg_ref=${CLICK}; _cg_kept=s`, 'user-agent': UA_MAC_SAFARI }), { click_id: CLICK, kept_by: 'server_cookie', browser_engine: 'safari_mac', platform: 'macos' }, { click_id_param: 'ref' }),
  ];
}

add('click_ids', 'Keeping the click ID: validation, extraction, cookies, payment metadata (SPEC 13)', [
  iv('valid', CLICK, true),
  iv('lowercase', CLICK.toLowerCase(), false),
  iv('wrong_prefix', CLICK.replace('clk_', 'lnk_'), false),
  iv('short', CLICK.slice(0, -1), false),
  iv('long', `${CLICK}X`, false),
  iv('whitespace', ` ${CLICK}`, false),
  iv('any_uppercase_letter', `${CLICK.slice(0, -1)}U`, true),
  iv('symbol', `${CLICK.slice(0, -1)}-`, false),
  iv('number', 123, false),
  iv('null', null, false),
  fr('query', 'The query parameter cgid', req(`https://shop.example.com/landing?utm_source=x&cgid=${CLICK}`), CLICK),
  fr('query_invalid_falls_to_cookie', 'An invalid query value is skipped; the cookie is used', req('https://shop.example.com/?cgid=garbage', { cookie: `a=1; _cg_cgid=${CLICK2}; b=2` }), CLICK2),
  fr('cookie', 'The _cg_cgid cookie', req('https://shop.example.com/', { cookie: `_cg_cgid=${CLICK}` }), CLICK),
  fr('cookie_encoded', 'Cookie values are URL-decoded', req('https://shop.example.com/', { cookie: `_cg_cgid=${encodeURIComponent(CLICK).replace('_', '%5F')}` }), CLICK),
  fr('header', 'The Clikgate-Click-Id header', req('https://api.example.com/signup', { 'Clikgate-Click-Id': CLICK }), CLICK),
  fr('header_case_and_space', 'The header name is case-insensitive and the value trimmed', req('https://api.example.com/signup', { 'clikgate-click-id': `  ${CLICK} ` }), CLICK),
  fr('precedence', 'Query wins over cookie, cookie over header', req(`https://shop.example.com/?cgid=${CLICK}`, { cookie: `_cg_cgid=${CLICK2}`, 'Clikgate-Click-Id': CLICK2 }), CLICK),
  fr('cookie_over_header', 'Cookie wins over header', req('https://shop.example.com/', { cookie: `_cg_cgid=${CLICK}`, 'Clikgate-Click-Id': CLICK2 }), CLICK),
  fr('repeated_query', 'The first valid occurrence of a repeated parameter', req(`https://shop.example.com/?cgid=bad&cgid=${CLICK2}`), CLICK2),
  fr('none', 'Nothing present → null', req('https://shop.example.com/?utm_source=x'), null),
  fr('all_invalid', 'Only invalid values → null', req('https://shop.example.com/?cgid=clk_bad', { cookie: '_cg_cgid=nope', 'Clikgate-Click-Id': 'nope' }), null),
  fr('path_only', 'A path without host is accepted', req(`/landing?cgid=${CLICK}`), CLICK),
  fr('custom_param', 'click_id_param "ref": query ref and cookie _cg_ref', req(`https://shop.example.com/?cgid=${CLICK2}&ref=${CLICK}`), CLICK, { client: { click_id_param: 'ref' } }),
  fr('custom_param_cookie', 'click_id_param "ref" reads _cg_ref, not _cg_cgid', req('https://shop.example.com/', { cookie: `_cg_cgid=${CLICK2}; _cg_ref=${CLICK}` }), CLICK, { client: { click_id_param: 'ref' } }),
  fr('custom_param_ignores_cgid', 'With click_id_param "ref", cgid is not read', req(`https://shop.example.com/?cgid=${CLICK}`), null, { client: { click_id_param: 'ref' } }),
  fr('param_from_config', 'auto mode: after config loads, its click_id_param is used', req(`https://shop.example.com/?dcid=${CLICK}`), CLICK, {
    client: auto,
    responses: [ok(config({ click_id_param: 'dcid' }))],
    pre: [{ call: 'config.get' }],
    requests: [CONFIG_GET],
  }),
  ch('default', 'Default: 30 days, Secure, SameSite=Lax, not HttpOnly', { id: CLICK, secure: true }, `_cg_cgid=${CLICK}; Path=/; Max-Age=2592000; SameSite=Lax; Secure`),
  ch('days_insecure', '7 days over plain HTTP (local development)', { id: CLICK, days: 7, secure: false }, `_cg_cgid=${CLICK}; Path=/; Max-Age=604800; SameSite=Lax`),
  ch('domain', 'With a domain', { id: CLICK, secure: true, domain: '.example.com' }, `_cg_cgid=${CLICK}; Path=/; Max-Age=2592000; Domain=.example.com; SameSite=Lax; Secure`),
  ch('custom_param', 'The cookie name follows click_id_param', { id: CLICK, secure: true }, `_cg_ref=${CLICK}; Path=/; Max-Age=2592000; SameSite=Lax; Secure`, { click_id_param: 'ref' }),
  ch('invalid', 'An invalid ID is refused', { id: 'clk_nope', secure: true }, { error: { class: 'InvalidRequestError', code: 'invalid_click_id' } }),
  {
    id: 'click_ids.persist.keeps_existing',
    description: 'persist appends Set-Cookie and keeps existing ones',
    steps: [{ call: 'click_ids.persist', args: { id: CLICK, secure: true, existing_set_cookie: ['session=abc; Path=/; HttpOnly'] }, expect: { result: { set_cookie: ['session=abc; Path=/; HttpOnly', `_cg_cgid=${CLICK}; Path=/; Max-Age=2592000; SameSite=Lax; Secure`, '_cg_kept=s; Path=/; Max-Age=2592000; SameSite=Lax; Secure'] } } }],
    expect: { requests: [] },
  },
  {
    id: 'click_ids.persist.marker_days',
    description: 'persist: the _cg_kept=s marker follows days, domain and secure',
    steps: [{ call: 'click_ids.persist', args: { id: CLICK, days: 90, secure: false, domain: '.example.com', existing_set_cookie: [] }, expect: { result: { set_cookie: [`_cg_cgid=${CLICK}; Path=/; Max-Age=7776000; Domain=.example.com; SameSite=Lax`, '_cg_kept=s; Path=/; Max-Age=7776000; Domain=.example.com; SameSite=Lax'] } } }],
    expect: { requests: [] },
  },
  ...keepCases(),
  ...contextCases(),
  ...consentCases(),
  pm('paystack_object', 'Paystack charge.success: data.metadata object', { event: 'charge.success', data: { reference: 'T1', metadata: { cg_click_id: CLICK } } }, CLICK),
  pm('paystack_string', 'Paystack metadata as a JSON string', { event: 'charge.success', data: { reference: 'T1', metadata: JSON.stringify({ cg_click_id: CLICK }) } }, CLICK),
  pm('paystack_custom_fields', 'Paystack custom_fields (variable_name/value)', { data: { metadata: { custom_fields: [{ display_name: 'Ref', variable_name: 'cg_click_id', value: CLICK }] } } }, CLICK),
  pm('paystack_transaction_object', 'A Paystack transaction object (no envelope)', { reference: 'T1', metadata: { cg_click_id: CLICK } }, CLICK),
  pm('flutterwave_meta', 'Flutterwave charge.completed: data.meta', { event: 'charge.completed', data: { tx_ref: 'F1', meta: { cg_click_id: CLICK } } }, CLICK),
  pm('flutterwave_meta_data', 'Flutterwave meta_data', { data: { tx_ref: 'F1', meta_data: { cgid: CLICK } } }, CLICK),
  pm('shopify_note_attributes', 'Shopify note_attributes (name/value)', { id: 5512093, note_attributes: [{ name: 'gift', value: 'no' }, { name: 'cg_click_id', value: CLICK }] }, CLICK),
  pm('shopify_custom_attributes', 'Shopify GraphQL customAttributes (key/value)', { customAttributes: [{ key: 'cg_click_id', value: CLICK }] }, CLICK),
  pm('woocommerce_meta_data', 'WooCommerce order meta_data (key/value)', { id: 77, meta_data: [{ id: 1, key: '_billing_x', value: 'y' }, { id: 2, key: 'cg_click_id', value: CLICK }] }, CLICK),
  pm('top_level', 'A custom webhook with cg_click_id at the top level', { cg_click_id: CLICK, amount: 1000 }, CLICK),
  pm('clikgate_click_id', 'The clikgate_click_id key', { metadata: { clikgate_click_id: CLICK } }, CLICK),
  pm('key_precedence', 'cg_click_id wins over cgid in the same container', { metadata: { cgid: CLICK2, cg_click_id: CLICK } }, CLICK),
  pm('candidate_precedence', 'The payload is checked before payload.data', { cg_click_id: CLICK, data: { metadata: { cg_click_id: CLICK2 } } }, CLICK),
  pm('invalid_skipped', 'An invalid value is skipped for the next valid one', { metadata: { cg_click_id: 'clk_bad', cgid: CLICK } }, CLICK),
  pm('json_string_payload', 'The payload itself as a JSON string', JSON.stringify({ data: { metadata: { cg_click_id: CLICK } } }), CLICK),
  pm('not_json', 'A non-JSON string → null', 'not json', null),
  pm('nothing', 'No click ID → null', { data: { metadata: { order: 1 } } }, null),
]);

// ---------------------------------------------------------------------------------------------
// payments.confirm and the gateway helpers (SPEC 22).
// The helper vectors are a copy of the backend's docs/payment-helper-vectors.json (../vectors/).
const VECTORS = JSON.parse(readFileSync(join(here, '..', 'vectors', 'payment-helper-vectors.json'), 'utf8'));
// --check also fails when the copy drifts from the backend's file, when CLIKGATE_BACKEND_PAYMENT_VECTORS names it.
const BACKEND_VECTORS = process.env.CLIKGATE_BACKEND_PAYMENT_VECTORS || '';
if (check && BACKEND_VECTORS && existsSync(BACKEND_VECTORS) && readFileSync(BACKEND_VECTORS, 'utf8') !== readFileSync(join(here, '..', 'vectors', 'payment-helper-vectors.json'), 'utf8')) {
  console.error(`server/conformance/vectors/payment-helper-vectors.json differs from ${BACKEND_VECTORS}: copy it over and rebuild the cases.`);
  process.exit(1);
}
const CONFIRM_POST = { method: 'POST', path: '/v1/payments/confirmations' };
const confirmation = (over = {}) => ({
  object: 'payment_confirmation',
  id: 'pcf_01JCK8Z9V7Q4M2N6P8R0S2T4PC',
  provider: 'paystack',
  reference: 'T_ref_001',
  status: 'success',
  amount: '7500',
  amount_minor: 750000,
  currency: 'NGN',
  occurred_at: '2026-10-28T10:00:00Z',
  route: 'server_verified',
  connection_id: null,
  match_status: 'matched',
  report_id: 'prp_01JCK8Z9V7Q4M2N6P8R0S2T4PR',
  goal_event_id: 'cnv_01JCK8Z9V7Q4M2N6P8R0S2T4GE',
  source_plugin: null,
  order_id: null,
  test: true,
  received_at: '2026-10-28T10:00:01Z',
  duplicate: false,
  ...over,
});
const confirmed = (over = {}) => ok(confirmation(over));
const payErr = (code, param = null) => ({ error: { class: 'InvalidRequestError', code, param, http_status: null } });
const HELPER_CALL = { fromPaystack: 'paystack', fromFlutterwave: 'flutterwave', fromMonnify: 'monnify', fromStripe: 'stripe' };
// The wire body a helper sends for a vector: null fields and empty aliases are omitted; `test` comes from
// Paystack `domain` and Stripe `livemode` (helper_rules in the vectors file).
const helperBody = (v) => {
  const body = {};
  for (const [k, val] of Object.entries(v.expected)) {
    if (val === null || (Array.isArray(val) && val.length === 0)) continue;
    body[k] = val;
  }
  const d = v.input.data ?? v.input;
  if (v.helper === 'fromPaystack' && typeof d.domain === 'string') body.test = d.domain === 'test';
  if (v.helper === 'fromStripe' && typeof v.input.livemode === 'boolean') body.test = !v.input.livemode;
  return body;
};
// A minimal verify response carrying one amount vector.
const amountInput = (a) => {
  if (a.provider === 'paystack') return { status: true, data: { reference: 'T_amt', status: 'success', amount: a.input_amount, currency: a.currency } };
  if (a.provider === 'flutterwave') return { status: 'success', data: { tx_ref: 'F_amt', status: 'successful', amount: a.input_amount, currency: a.currency } };
  if (a.provider === 'monnify') return { requestSuccessful: true, responseBody: { paymentReference: 'M_amt', paymentStatus: 'PAID', amountPaid: a.input_amount, currency: a.currency } };
  return { id: 'pi_amt', object: 'payment_intent', status: 'succeeded', amount: a.input_amount, amount_received: a.input_amount, currency: a.currency };
};
const amountRef = { paystack: 'T_amt', flutterwave: 'F_amt', monnify: 'M_amt', stripe: 'pi_amt' };
const build = (id, description, gateway, response, value, extra = {}) => ({
  id: `payments.build.${id}`,
  description,
  steps: [{ call: 'payments.build', args: { gateway, response, ...extra }, expect: { result: { value }, exact: true } }],
  expect: { requests: [] },
});
const ps = (data) => ({ status: true, data: { reference: 'T_1', amount: 500000, currency: 'NGN', ...data } });
const fw = (data) => ({ status: 'success', data: { tx_ref: 'F_1', amount: 100, currency: 'NGN', ...data } });
const mn = (body) => ({ requestSuccessful: true, responseBody: { paymentReference: 'M_1', amountPaid: '100.00', currency: 'NGN', ...body } });
const pi = (over) => ({ id: 'pi_1', object: 'payment_intent', amount: 2000, amount_received: 2000, currency: 'usd', status: 'succeeded', ...over });
const cs = (over) => ({ id: 'cs_test_1', object: 'checkout.session', amount_total: 2000, currency: 'usd', payment_status: 'paid', status: 'complete', payment_intent: 'pi_1', ...over });
const body = (provider, reference, status, over = {}) => ({ provider, reference, status, ...over });
const paystackVector = VECTORS.helpers.find((v) => v.helper === 'fromPaystack');
const stripeVector = VECTORS.helpers.find((v) => v.helper === 'fromStripe');

add('payments', 'Payments confirmed by the business server: payments.confirm and the gateway helpers (SPEC 22)', [
  // payments.confirm ---------------------------------------------------------------------------
  {
    id: 'payments.confirm.full',
    description: 'Every B2.2 field maps to the wire; the confirmation object is returned',
    responses: [confirmed()],
    steps: [
      {
        call: 'payments.confirm',
        args: { provider: 'paystack', reference: 'T_ref_001', status: 'success', amount: '7500.00', currency: 'NGN', occurred_at: '2026-10-28T10:00:00Z', aliases: ['T_alias_1'], click_id: CLICK, goal: 'order_paid', test: true },
        expect: { result: { object: 'payment_confirmation', match_status: 'matched', duplicate: false, amount_minor: 750000 } },
      },
    ],
    expect: {
      requests: [
        {
          ...CONFIRM_POST,
          query: {},
          headers: { 'idempotency-key': { $uuid4: true } },
          json: { provider: 'paystack', reference: 'T_ref_001', status: 'success', amount: '7500.00', currency: 'NGN', occurred_at: '2026-10-28T10:00:00Z', aliases: ['T_alias_1'], click_id: CLICK, goal: 'order_paid', test: true },
        },
      ],
    },
  },
  {
    id: 'payments.confirm.customer_id',
    description: 'customer_id (your customer ID, so repeat payments from the same customer are recognised) is sent as given',
    responses: [confirmed()],
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_cust_1', status: 'success', amount: '7500.00', currency: 'NGN', customer_id: 'u_10482' } }],
    expect: { requests: [{ ...CONFIRM_POST, json: { provider: 'paystack', reference: 'T_cust_1', status: 'success', amount: '7500.00', currency: 'NGN', customer_id: 'u_10482' } }] },
  },
  {
    id: 'payments.confirm.customer_id_server_422',
    description: 'A customer_id the API refuses (more than 128 characters) is its 422, an InvalidRequestError with param customer_id',
    client: { max_retries: 3 },
    responses: [err(422, 'invalid_request', 'invalid_value', 'customer_id must be 1-128 characters.', 'customer_id')],
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_cust_2', status: 'success', amount: '50', currency: 'NGN', customer_id: 'u'.repeat(129) }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_value', param: 'customer_id', http_status: 422 } } }],
    expect: { requests: [{ ...CONFIRM_POST, json: { provider: 'paystack', reference: 'T_cust_2', status: 'success', amount: '50', currency: 'NGN', customer_id: 'u'.repeat(129) } }] },
  },
  {
    id: 'payments.confirm.minimal_pending',
    description: 'pending and failed may omit amount and currency; unset options are omitted',
    responses: [confirmed({ status: 'pending', amount: null, amount_minor: null, currency: null, match_status: 'waiting_for_report' })],
    steps: [{ call: 'payments.confirm', args: { provider: 'flutterwave', reference: 'F_1', status: 'pending', goal: null, aliases: null } }],
    expect: { requests: [{ ...CONFIRM_POST, json: { provider: 'flutterwave', reference: 'F_1', status: 'pending' } }] },
  },
  {
    id: 'payments.confirm.amount_minor',
    description: 'amount_minor is sent as an integer instead of amount',
    responses: [confirmed()],
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_2', status: 'success', amount_minor: 750000, currency: 'NGN' } }],
    expect: { requests: [{ ...CONFIRM_POST, json: { provider: 'paystack', reference: 'T_2', status: 'success', amount_minor: 750000, currency: 'NGN' } }] },
  },
  {
    id: 'payments.confirm.amount_decimal',
    description: 'A native decimal amount keeps its scale (SPEC 8)',
    responses: [confirmed()],
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_3', status: 'success', amount: { $decimal: '1500.50' }, currency: 'NGN' } }],
    expect: { requests: [{ ...CONFIRM_POST, json: { provider: 'paystack', reference: 'T_3', status: 'success', amount: '1500.50', currency: 'NGN' } }] },
  },
  {
    id: 'payments.confirm.amount_integer',
    description: 'An integer amount is sent as its digits, in a string',
    responses: [confirmed()],
    steps: [{ call: 'payments.confirm', args: { provider: 'stripe', reference: 'pi_4', status: 'refunded', amount: 20, currency: 'usd' } }],
    expect: { requests: [{ ...CONFIRM_POST, json: { provider: 'stripe', reference: 'pi_4', status: 'refunded', amount: '20', currency: 'usd' } }] },
  },
  {
    id: 'payments.confirm.occurred_at_datetime',
    description: 'A native datetime is sent as RFC 3339 UTC',
    responses: [confirmed()],
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_5', status: 'success', amount: '10', currency: 'NGN', occurred_at: { $datetime: '2026-10-28T10:00:00Z' } } }],
    expect: { requests: [{ ...CONFIRM_POST, json: { provider: 'paystack', reference: 'T_5', status: 'success', amount: '10', currency: 'NGN', occurred_at: '2026-10-28T10:00:00Z' } }] },
  },
  {
    id: 'payments.confirm.duplicate',
    description: 'A repeat answers 200 with duplicate true: success, not an error',
    responses: [confirmed({ duplicate: true })],
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_ref_001', status: 'success', amount: '7500', currency: 'NGN' }, expect: { result: { duplicate: true } } }],
    expect: { requests: [CONFIRM_POST] },
  },
  {
    id: 'payments.confirm.retry_same_key',
    description: 'A 503 is retried with the same Idempotency-Key and body',
    responses: [srv(), confirmed()],
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_6', status: 'success', amount: '50', currency: 'NGN' }, expect: { result: { object: 'payment_confirmation' } } }],
    expect: { requests: [{ ...CONFIRM_POST, headers: { 'idempotency-key': { $uuid4: true } } }, { ...CONFIRM_POST, idempotency_key_same_as: 0 }], sleeps_ms: [250] },
  },
  {
    id: 'payments.confirm.idempotency_key',
    description: 'A caller-supplied Idempotency-Key is used as given',
    responses: [confirmed()],
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_7', status: 'success', amount: '50', currency: 'NGN', idempotency_key: 'pay-T_7' } }],
    expect: { requests: [{ ...CONFIRM_POST, headers: { 'idempotency-key': 'pay-T_7' } }] },
  },
  {
    id: 'payments.confirm.server_422',
    description: 'A 422 from the API is an InvalidRequestError with its code and param, not retried',
    responses: [err(422, 'invalid_request', 'environment_mismatch', 'This is a test payment and the key is live.', 'test')],
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_8', status: 'success', amount: '50', currency: 'NGN', test: true }, expect: { error: { class: 'InvalidRequestError', code: 'environment_mismatch', param: 'test', http_status: 422 } } }],
    expect: { requests: [CONFIRM_POST] },
  },
  {
    id: 'payments.confirm.plan_feature_unavailable',
    description: 'Payments need Starter or above; Free gets 403 plan_feature_unavailable, a PermissionError with required_plan',
    responses: [err(403, 'permission', 'plan_feature_unavailable', "You're on Free. Payment goals are included from Starter. Upgrade to Starter to use them.", null, 'req_01JCK8Z9V7Q4M2N6P8R0S2T4RQ', { feature: 'payment_goals', required_plan: 'starter' })],
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_9', status: 'success', amount: '50', currency: 'NGN' }, expect: { error: { class: 'PermissionError', code: 'plan_feature_unavailable', http_status: 403, required_plan: 'starter' } } }],
    expect: { requests: [CONFIRM_POST] },
  },
  {
    id: 'payments.confirm.unknown_provider',
    description: 'A well-formed provider this SDK does not know is sent; the API answers 422 unknown_provider (not retried)',
    responses: [err(422, 'invalid_request', 'unknown_provider', 'Unknown provider "acme_pay". Use a provider from GET /v1/payment-gateways.', 'provider')],
    steps: [{ call: 'payments.confirm', args: { provider: 'acme_pay', reference: 'T_10', status: 'success', amount: '50', currency: 'NGN' }, expect: { error: { class: 'InvalidRequestError', code: 'unknown_provider', param: 'provider', http_status: 422 } } }],
    expect: { requests: [{ ...CONFIRM_POST, json: { provider: 'acme_pay', reference: 'T_10', status: 'success', amount: '50', currency: 'NGN' } }] },
  },
  // local validation: nothing is sent
  ...[
    ['missing_provider', { provider: null }, 'invalid_provider', 'provider'],
    ['provider_format', { provider: 'Paystack' }, 'invalid_provider', 'provider'],
    ['missing_reference', { reference: null }, 'invalid_reference', 'reference'],
    ['empty_reference', { reference: '' }, 'invalid_reference', 'reference'],
    ['long_reference', { reference: 'R'.repeat(129) }, 'invalid_reference', 'reference'],
    ['missing_status', { status: null }, 'invalid_status', 'status'],
    ['unknown_status', { status: 'paid' }, 'invalid_status', 'status'],
    ['amount_and_amount_minor', { amount: '50', amount_minor: 5000 }, 'amount_and_amount_minor', 'amount'],
    ['amount_format', { amount: '1,500' }, 'invalid_amount', 'amount'],
    ['amount_negative', { amount: '-5' }, 'invalid_amount', 'amount'],
    ['amount_minor_negative', { amount: null, amount_minor: -1 }, 'invalid_amount', 'amount_minor'],
    ['currency_format', { currency: 'NAIRA' }, 'invalid_currency', 'currency'],
    ['too_many_aliases', { aliases: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'] }, 'invalid_aliases', 'aliases'],
    ['goal_format', { goal: 'Order Paid' }, 'invalid_goal_key', 'goal'],
  ].map(([id, over, code, param]) => ({
    id: `payments.confirm.local.${id}`,
    description: `Local validation: ${id.replaceAll('_', ' ')} → ${code}; nothing is sent`,
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_10', status: 'success', amount: '50', currency: 'NGN', ...over }, expect: payErr(code, param) }],
    expect: { requests: [] },
  })),
  // private mode ---------------------------------------------------------------------------
  {
    id: 'payments.confirm.private.allowed',
    description: 'Private mode: every B2.2 field is on the allow-list (click_id included)',
    client: { private_mode: true },
    responses: [confirmed({ reference: 'h:9f2c' })],
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_11', status: 'success', amount: '50', currency: 'NGN', occurred_at: '2026-10-28T10:00:00Z', aliases: ['A_1'], click_id: CLICK, goal: 'order_paid', test: true } }],
    expect: { requests: [{ ...CONFIRM_POST, json: { provider: 'paystack', reference: 'T_11', status: 'success', amount: '50', currency: 'NGN', occurred_at: '2026-10-28T10:00:00Z', aliases: ['A_1'], click_id: CLICK, goal: 'order_paid', test: true } }] },
  },
  {
    id: 'payments.confirm.private.extra_email',
    description: 'Private mode: an extra email field is refused by name and nothing is sent',
    client: { private_mode: true },
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_12', status: 'success', amount: '50', currency: 'NGN', extra: { email: PM } }, expect: { error: guardErr('email') } }],
    expect: { requests: [], logs_exclude: [PM, 'T_12'] },
  },
  {
    id: 'payments.confirm.private.extra_order',
    description: 'Private mode: the first refused extra field is reported alphabetically',
    client: { private_mode: true },
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_13', status: 'success', extra: { phone: '+2348000000000', customer: { email: PM } } }, expect: { error: guardErr('customer') } }],
    expect: { requests: [], logs_exclude: [PM] },
  },
  {
    id: 'payments.confirm.private.customer_id',
    description: 'Private mode: customer_id is refused by name before sending (the API refuses it too)',
    client: { private_mode: true },
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_16', status: 'success', amount: '50', currency: 'NGN', customer_id: 'u_10482' }, expect: { error: guardErr('customer_id') } }],
    expect: { requests: [], logs_exclude: ['u_10482'] },
  },
  {
    id: 'payments.confirm.extra_off',
    description: 'Private mode off: extra fields are merged last and sent (the API decides)',
    client: { private_mode: false },
    responses: [confirmed()],
    steps: [{ call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_14', status: 'success', amount: '50', currency: 'NGN', extra: { future_field: 1 } } }],
    expect: { requests: [{ ...CONFIRM_POST, json: { provider: 'paystack', reference: 'T_14', status: 'success', amount: '50', currency: 'NGN', future_field: 1 } }] },
  },
  {
    id: 'payments.confirm.private.auto_config',
    description: 'private_mode auto: config is fetched before the first confirmation and the guard follows it',
    client: auto,
    responses: [ok(config({ private_mode: true })), confirmed()],
    steps: [
      { call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_15', status: 'success', amount: '50', currency: 'NGN', extra: { email: PM } }, expect: { error: guardErr('email') } },
      { call: 'payments.confirm', args: { provider: 'paystack', reference: 'T_15', status: 'success', amount: '50', currency: 'NGN' } },
    ],
    expect: { requests: [CONFIG_GET, { ...CONFIRM_POST, json: { provider: 'paystack', reference: 'T_15', status: 'success', amount: '50', currency: 'NGN' } }], logs_exclude: [PM] },
  },
  // helpers that send (payments.from) -------------------------------------------------------
  ...VECTORS.helpers.map((v, i) => ({
    id: `payments.from.vector_${i}_${HELPER_CALL[v.helper]}`,
    description: `${v.helper} sends only the extracted fields (${v.source})`,
    responses: [confirmed({ provider: v.expected.provider, reference: v.expected.reference })],
    steps: [{ call: 'payments.from', args: { gateway: HELPER_CALL[v.helper], response: v.input }, expect: { result: { object: 'payment_confirmation', reference: v.expected.reference } } }],
    expect: { requests: [{ ...CONFIRM_POST, headers: { 'idempotency-key': { $uuid4: true } }, json: helperBody(v) }] },
  })),
  {
    id: 'payments.from.options',
    description: 'goal and click_id options are added; the click_id option wins over the metadata',
    responses: [confirmed({ provider: 'stripe' })],
    steps: [{ call: 'payments.from', args: { gateway: 'stripe', response: stripeVector.input, goal: 'order_paid', click_id: CLICK2 } }],
    expect: { requests: [{ ...CONFIRM_POST, json: { ...helperBody(stripeVector), goal: 'order_paid', click_id: CLICK2 } }] },
  },
  {
    id: 'payments.from.customer_id',
    description: 'The customer_id option of the gateway helpers is sent as customer_id',
    responses: [confirmed({ provider: 'paystack' })],
    steps: [{ call: 'payments.from', args: { gateway: 'paystack', response: paystackVector.input, customer_id: 'u_10482' } }],
    expect: { requests: [{ ...CONFIRM_POST, json: { ...helperBody(paystackVector), customer_id: 'u_10482' } }] },
  },
  {
    id: 'payments.from.nothing_to_send',
    description: 'A Checkout Session with no_payment_required: nothing is sent and the result is null',
    steps: [{ call: 'payments.from', args: { gateway: 'stripe', response: cs({ payment_status: 'no_payment_required', amount_total: 0 }) }, expect: { result: null } }],
    expect: { requests: [] },
  },
  {
    id: 'payments.from.unrecognised',
    description: 'A response the helper does not recognise: nothing is sent, the result is null, unrecognised_payment_response is warned',
    steps: [{ call: 'payments.from', args: { gateway: 'paystack', response: { status: false, message: 'Transaction reference not found' } }, expect: { result: null } }],
    expect: { requests: [], warnings: ['unrecognised_payment_response'] },
  },
  {
    id: 'payments.from.private',
    description: 'Private mode: the helper body is all allow-listed and is sent; the reference is not logged',
    client: { private_mode: true },
    responses: [confirmed({ reference: 'h:9f2c' })],
    steps: [{ call: 'payments.from', args: { gateway: 'paystack', response: paystackVector.input } }],
    expect: { requests: [{ ...CONFIRM_POST, json: helperBody(paystackVector) }], logs_exclude: [paystackVector.expected.reference] },
  },
  {
    id: 'payments.from.json_string',
    description: 'The verify response may be passed as the raw JSON text',
    responses: [confirmed()],
    steps: [{ call: 'payments.from', args: { gateway: 'paystack', response: JSON.stringify(paystackVector.input) } }],
    expect: { requests: [{ ...CONFIRM_POST, json: helperBody(paystackVector) }] },
  },
  // helpers that only build (payments.build): the vectors ------------------------------------
  ...VECTORS.helpers.map((v, i) => build(`vector_${i}_${HELPER_CALL[v.helper]}`, `${v.helper}: ${v.source}`, HELPER_CALL[v.helper], v.input, helperBody(v))),
  ...VECTORS.amounts.map((a, i) => {
    const currency = a.currency.toUpperCase();
    return build(
      `amount_${i}_${a.provider}_${a.currency.toLowerCase()}`,
      `${a.provider} amount ${JSON.stringify(a.input_amount)} ${a.currency} → "${a.amount}" (exact decimal, never a float)`,
      a.provider,
      amountInput(a),
      body(a.provider, amountRef[a.provider], 'success', { amount: a.amount, currency }),
    );
  }),
  // statuses
  ...[
    ['success', 'success'], ['failed', 'failed'], ['abandoned', 'failed'], ['reversed', 'reversed'],
    ['ongoing', 'pending'], ['pending', 'pending'], ['processing', 'pending'], ['queued', 'pending'],
  ].map(([s, n]) => build(`paystack_status_${s}`, `Paystack status ${s} → ${n}`, 'paystack', ps({ status: s }), body('paystack', 'T_1', n, { amount: '5000', currency: 'NGN' }))),
  build('paystack_status_unknown', 'Paystack: an unknown status → null (nothing to send)', 'paystack', ps({ status: 'mystery' }), null),
  ...[
    ['successful', 'success'], ['succeeded', 'success'], ['failed', 'failed'], ['voided', 'failed'], ['pending', 'pending'], ['new_status', 'pending'],
  ].map(([s, n]) => build(`flutterwave_status_${s}`, `Flutterwave status ${s} → ${n}`, 'flutterwave', fw({ status: s }), body('flutterwave', 'F_1', n, { amount: '100', currency: 'NGN' }))),
  ...[
    ['PAID', 'success'], ['OVERPAID', 'success'], ['PARTIALLY_PAID', 'partial'], ['FAILED', 'failed'], ['CANCELLED', 'failed'],
    ['ABANDONED', 'failed'], ['EXPIRED', 'failed'], ['PENDING', 'pending'], ['REVERSED', 'reversed'],
  ].map(([s, n]) => build(`monnify_status_${s.toLowerCase()}`, `Monnify paymentStatus ${s} → ${n}`, 'monnify', mn({ paymentStatus: s }), body('monnify', 'M_1', n, { amount: '100', currency: 'NGN' }))),
  build('monnify_status_unknown', 'Monnify: an unknown paymentStatus → null', 'monnify', mn({ paymentStatus: 'MYSTERY' }), null),
  ...[
    ['succeeded', 'success'], ['canceled', 'failed'], ['processing', 'pending'], ['requires_payment_method', 'pending'],
    ['requires_confirmation', 'pending'], ['requires_action', 'pending'], ['requires_capture', 'pending'],
  ].map(([s, n]) => build(`stripe_pi_status_${s}`, `Stripe PaymentIntent status ${s} → ${n}`, 'stripe', pi({ status: s }), body('stripe', 'pi_1', n, { amount: '20', currency: 'USD' }))),
  build('stripe_session_unpaid', 'Stripe Session payment_status unpaid → pending', 'stripe', cs({ payment_status: 'unpaid', status: 'open' }), body('stripe', 'pi_1', 'pending', { aliases: ['cs_test_1'], amount: '20', currency: 'USD' })),
  build('stripe_session_expired', 'Stripe Session unpaid and expired → failed', 'stripe', cs({ payment_status: 'unpaid', status: 'expired', payment_intent: null }), body('stripe', 'cs_test_1', 'failed', { amount: '20', currency: 'USD' })),
  build('stripe_session_no_payment_required', 'Stripe Session no_payment_required → null', 'stripe', cs({ payment_status: 'no_payment_required' }), null),
  // shapes, references, aliases, times and click IDs
  build('paystack_bare_data', 'Paystack: the data object alone (no envelope) works too', 'paystack', ps({ status: 'success' }).data, body('paystack', 'T_1', 'success', { amount: '5000', currency: 'NGN' })),
  build('paystack_paidAt', 'Paystack: paidAt (camelCase) is read when paid_at is absent', 'paystack', ps({ status: 'success', paidAt: '2026-10-28T10:00:00.000Z' }), body('paystack', 'T_1', 'success', { amount: '5000', currency: 'NGN', occurred_at: '2026-10-28T10:00:00Z' })),
  build('paystack_time_offset', 'An ISO time with an offset is converted to UTC; milliseconds are kept when not zero', 'paystack', ps({ status: 'success', paid_at: '2026-10-28T11:00:00.250+01:00' }), body('paystack', 'T_1', 'success', { amount: '5000', currency: 'NGN', occurred_at: '2026-10-28T10:00:00.250Z' })),
  build('paystack_metadata_object', 'Paystack: metadata.cg_click_id', 'paystack', ps({ status: 'success', metadata: { cg_click_id: CLICK } }), body('paystack', 'T_1', 'success', { amount: '5000', currency: 'NGN', click_id: CLICK })),
  build('paystack_metadata_string', 'Paystack: metadata as a JSON string', 'paystack', ps({ status: 'success', metadata: JSON.stringify({ cg_click_id: CLICK }) }), body('paystack', 'T_1', 'success', { amount: '5000', currency: 'NGN', click_id: CLICK })),
  build('paystack_metadata_invalid_click', 'An invalid cg_click_id is not sent', 'paystack', ps({ status: 'success', metadata: { cg_click_id: 'clk_nope' } }), body('paystack', 'T_1', 'success', { amount: '5000', currency: 'NGN' })),
  build('paystack_no_customer_data', 'Customer email, phone, authorization and log are never read', 'paystack', ps({ status: 'success', customer: { email: PM, phone: '+2348000000000' }, authorization: { last4: '4081', bin: '408408' }, log: { history: [] }, ip_address: '203.0.113.9', domain: 'live' }), body('paystack', 'T_1', 'success', { amount: '5000', currency: 'NGN', test: false })),
  build('paystack_missing_reference', 'Paystack: no reference → null', 'paystack', ps({ status: 'success', reference: null }), null),
  build('flutterwave_reference_fallback', 'Flutterwave: tx_ref missing, data.reference is used', 'flutterwave', fw({ status: 'successful', tx_ref: null, reference: 'F_ref' }), body('flutterwave', 'F_ref', 'success', { amount: '100', currency: 'NGN' })),
  build('flutterwave_meta_data', 'Flutterwave: meta_data.cg_click_id when meta is absent', 'flutterwave', fw({ status: 'successful', meta_data: { cg_click_id: CLICK } }), body('flutterwave', 'F_1', 'success', { amount: '100', currency: 'NGN', click_id: CLICK })),
  build('flutterwave_pending_no_amount', 'A pending response without an amount: amount and currency are omitted', 'flutterwave', { data: { tx_ref: 'F_2', status: 'pending' } }, body('flutterwave', 'F_2', 'pending')),
  build('monnify_iso_time', 'Monnify: an ISO paidOn is sent in UTC', 'monnify', mn({ paymentStatus: 'PAID', paidOn: '2026-10-28T11:00:00+01:00' }), body('monnify', 'M_1', 'success', { amount: '100', currency: 'NGN', occurred_at: '2026-10-28T10:00:00Z' })),
  build('monnify_local_time_omitted', 'Monnify: dd/MM/yyyy paidOn is omitted', 'monnify', mn({ paymentStatus: 'PAID', paidOn: '28/10/2026 10:00:00 AM' }), body('monnify', 'M_1', 'success', { amount: '100', currency: 'NGN' })),
  build('monnify_currency_code', 'Monnify: currencyCode when currency is absent', 'monnify', mn({ paymentStatus: 'PAID', currency: null, currencyCode: 'NGN' }), body('monnify', 'M_1', 'success', { amount: '100', currency: 'NGN' })),
  build('monnify_alias_same_as_reference', 'Monnify: a transactionReference equal to the reference is not an alias', 'monnify', mn({ paymentStatus: 'PAID', transactionReference: 'M_1' }), body('monnify', 'M_1', 'success', { amount: '100', currency: 'NGN' })),
  build('monnify_event_data', 'Monnify: a webhook eventData object works too', 'monnify', { eventType: 'SUCCESSFUL_TRANSACTION', eventData: { paymentReference: 'M_3', transactionReference: 'MNFY|1', paymentStatus: 'PAID', amountPaid: 250, currency: 'NGN' } }, body('monnify', 'M_3', 'success', { aliases: ['MNFY|1'], amount: '250', currency: 'NGN' })),
  build('stripe_pi_amount_fallback', 'Stripe: amount_received 0 falls back to amount', 'stripe', pi({ status: 'processing', amount_received: 0 }), body('stripe', 'pi_1', 'pending', { amount: '20', currency: 'USD' })),
  build('stripe_pi_livemode', 'Stripe: livemode true → test false; created → occurred_at', 'stripe', pi({ livemode: true, created: 1793016000 }), body('stripe', 'pi_1', 'success', { amount: '20', currency: 'USD', occurred_at: '2026-10-26T12:00:00Z', test: false })),
  build('stripe_session_expanded_intent', 'Stripe Session: an expanded payment_intent object gives its id', 'stripe', cs({ payment_intent: { id: 'pi_9', object: 'payment_intent' }, client_reference_id: 'cart-1' }), body('stripe', 'pi_9', 'success', { aliases: ['cs_test_1', 'cart-1'], amount: '20', currency: 'USD' })),
  build('stripe_unknown_object', 'Stripe: an object that is neither a PaymentIntent nor a Checkout Session → null', 'stripe', { id: 'ch_1', object: 'charge', amount: 2000, currency: 'usd', status: 'succeeded' }, null),
  build('not_an_object', 'A response that is not an object or JSON text → null', 'paystack', 'not json', null),
  build('array', 'An array → null', 'flutterwave', [1, 2], null),
]);

// ---------------------------------------------------------------------------------------------
// An SDK released today must keep working against a newer API. Unknown response fields,
// unknown enum values (a future GoalStatus, GoalKind or Provider) and unknown error keys are ignored, never
// an error; the wire object is still returned with every field (typed SDKs keep them in the raw JSON).
const FUTURE = { future_field: { nested: [1, 'two', null], flag: true }, future_list: ['a'] };
const FUTURE_EVENT = JSON.stringify({ ...event, type: 'goal.future_event', future_field: 1, data: { ...event.data, object: { ...event.data.object, status: 'deferred', goal_kind: 'subscription', future_field: true } } });
add('compat', 'Forward compatibility: older SDK versions ignore unknown fields and enum values', [
  {
    id: 'compat.goal_event.unknown_fields',
    description: 'A goal_event with fields this SDK does not know is returned as usual, unknown fields kept',
    responses: [ok(goalEvent(FUTURE), 201)],
    steps: [{ ...send, expect: { result: { status: 'counted', counted: true, goal_kind: 'standard', ...FUTURE } } }],
    expect: { requests: [GOAL_POST] },
  },
  {
    id: 'compat.goal_event.unknown_enum_values',
    description: 'A GoalStatus, GoalKind or Provider this SDK does not know is kept as its string, not an error',
    responses: [ok(goalEvent({ status: 'deferred', reason: 'future_reason', goal_kind: 'subscription', counted: false, event_status: 'future_state', payment: { confirmation_id: PCF, match_status: 'future_match', report_id: null, provider: 'acme_pay' } }), 201)],
    steps: [{ ...send, expect: { result: { status: 'deferred', reason: 'future_reason', goal_kind: 'subscription', counted: false, event_status: 'future_state', payment: { provider: 'acme_pay', match_status: 'future_match' } } } }],
    expect: { requests: [GOAL_POST] },
  },
  {
    id: 'compat.goal_event.missing_new_fields',
    description: 'A goal_event from an older API (no goal_kind, value_ignored, event_status or payment) still works',
    responses: [ok({ object: 'goal_event', id: 'cnv_01JCK8Z9V7Q4M2N6P8R0S2T4GE', status: 'counted', goal: 'account_opened', reference: 'APP-55231', value: '2000000', currency: 'NGN', counted: true, reason: null, attributed_to: null, occurred_at: '2026-10-23T09:12:00Z', received_at: '2026-10-23T09:12:01Z', livemode: false }, 201)],
    steps: [{ ...send, expect: { result: { status: 'counted', counted: true, goal: 'account_opened' } } }],
    expect: { requests: [GOAL_POST] },
  },
  {
    id: 'compat.batch.unknown_fields',
    description: 'Batch responses and items with unknown fields are returned as usual',
    responses: [ok({ object: 'list', ...FUTURE, data: [{ index: 0, ok: true, status: 201, future_item: 'x', goal_event: goalEvent({ reference: 'R-0', status: 'deferred', ...FUTURE }), error: null }] })],
    steps: [{ call: 'goals.send_batch', args: { events: [ev(0)] }, expect: { result: { object: 'list', future_field: FUTURE.future_field, data: [{ index: 0, ok: true, future_item: 'x', goal_event: { status: 'deferred', future_list: ['a'] } }] } } }],
    expect: { requests: [BATCH_POST] },
  },
  {
    id: 'compat.background.unknown_fields',
    description: 'Background sending ignores unknown fields and status values in batch results: no on_error',
    client: { send_mode: 'background' },
    responses: [ok({ object: 'list', ...FUTURE, data: [{ index: 0, ok: true, status: 201, goal_event: goalEvent({ reference: 'R-0', status: 'deferred', goal_kind: 'subscription', ...FUTURE }), error: null }] })],
    steps: [{ call: 'goal', args: { key: 'order_paid', reference: 'R-0' } }, { call: 'flush', expect: { result: { value: true } } }],
    expect: { requests: [BATCH_POST], on_error: [] },
  },
  {
    id: 'compat.config.unknown_fields',
    description: 'A server SDK config with unknown fields (also on goals) is used as usual: warnings and guard unchanged',
    client: { private_mode: 'auto' },
    responses: [ok(config({ ...FUTURE, goals: [{ key: 'order_paid', value_mode: 'required', default_currency: 'NGN', kind: 'payment', future_field: 1 }] })), created],
    steps: [{ call: 'goals.send', args: { key: 'order_paid', reference: 'T-1', provider: 'paystack' }, expect: { result: { status: 'counted' } } }],
    expect: { requests: [CONFIG_GET, { ...GOAL_POST, json: { goal: 'order_paid', reference: 'T-1', provider: 'paystack' } }], warnings: ['value_required'] },
  },
  {
    id: 'compat.payment_confirmation.unknown_fields',
    description: 'A payment_confirmation with unknown fields and a newer provider value is returned as usual',
    responses: [ok(confirmation({ provider: 'acme_pay', match_status: 'future_match', ...FUTURE }))],
    steps: [{ call: 'payments.confirm', args: { provider: 'acme_pay', reference: 'T_ref_001', status: 'success', amount: '7500', currency: 'NGN' }, expect: { result: { provider: 'acme_pay', match_status: 'future_match', ...FUTURE } } }],
    expect: { requests: [CONFIRM_POST] },
  },
  {
    id: 'compat.link.unknown_fields',
    description: 'A link with unknown fields is returned as usual',
    responses: [ok(link(FUTURE))],
    steps: [{ call: 'links.get', args: { id: LINK }, expect: { result: { id: LINK, ...FUTURE } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/links/${LINK}` }] },
  },
  {
    id: 'compat.error.unknown_keys',
    description: 'An error envelope with unknown keys maps by status and code as usual',
    responses: [goalErr(422, 'invalid_request', 'future_error_code', 'Something new.', 'future_param', { future_field: { a: 1 }, missing: ['provider'] })],
    steps: [{ ...send, expect: { error: { class: 'InvalidRequestError', code: 'future_error_code', param: 'future_param', http_status: 422 } } }],
    expect: { requests: [GOAL_POST] },
  },
  {
    id: 'compat.error.unknown_type',
    description: 'An error envelope with an unknown type maps by status (403 → PermissionError)',
    responses: [goalErr(403, 'future_type', 'future_gate', 'Something new.', null)],
    steps: [{ ...send, expect: { error: { class: 'PermissionError', code: 'future_gate', http_status: 403 } } }],
    expect: { requests: [GOAL_POST] },
  },
  {
    id: 'compat.webhook.unknown_fields',
    description: 'A signed webhook event of an unknown type with unknown fields verifies and is returned with them',
    steps: [{ call: 'webhooks.verify', args: { raw_body: FUTURE_EVENT, header: hdr(NOW_S, sig(SECRET, NOW_S, FUTURE_EVENT)), secret: SECRET, tolerance: 300, now: NOW_S }, expect: { result: { type: 'goal.future_event', future_field: 1, data: { object: { status: 'deferred', goal_kind: 'subscription', future_field: true } } } } }],
    expect: { requests: [] },
  },
]);

// ---------------------------------------------------------------------------------------------
// Structural validation against schema/case.schema.json (keys and step calls; no dependency needed)
const schema = JSON.parse(readFileSync(join(here, '..', 'schema', 'case.schema.json'), 'utf8')).$defs;

// ---------------------------------------------------------------------------------------------
// identifyUser() and goal labels (SPEC 24; backend POST /v1/people/identify).
const IDENTIFY_POST = { method: 'POST', path: '/v1/people/identify' };
const APP_ID = 'app_01JCK8Z9V7Q4M2N6P8R0S2T4AP';
const INSTALLATION_ID = '6a1f0c2e-0000-4000-8000-000000000001';
const OTHER_INSTALLATION_ID = '6a1f0c2e-0000-4000-8000-000000000002';
// The Clikgate-Installation header the mobile SDKs produce: `<app_id>:<installation_id>`
const INSTALLATION_HEADER = `${APP_ID}:${INSTALLATION_ID}`;
const identified = (labelIgnored = null) => ok({ object: 'person_identified', person_id: 'per_01JCK8Z9V7Q4M2N6P8R0S2T4PE', label_ignored: labelIgnored }, 200);
add('people', 'identifyUser() and goal labels (SPEC 24)', [
  {
    id: 'people.identify.click_customer_label',
    description: 'A click, a customer ID and a label map to the wire; the person is returned',
    responses: [identified()],
    steps: [{ call: 'identify_user', args: { click_id: CLICK, customer_id: 'user_42', label: 'Ada (VIP)' }, expect: { result: { object: 'person_identified', person_id: 'per_01JCK8Z9V7Q4M2N6P8R0S2T4PE', label_ignored: null } } }],
    expect: { requests: [{ ...IDENTIFY_POST, json: { click_id: CLICK, customer_id: 'user_42', label: 'Ada (VIP)' } }] },
  },
  {
    id: 'people.identify.installation_plan',
    description: 'An app installation (both IDs) with a label; label_ignored "plan" is returned as is',
    responses: [identified('plan')],
    steps: [{ call: 'identify_user', args: { app_id: 'app_01JCK8Z9V7Q4M2N6P8R0S2T4AP', installation_id: '6a1f0c2e-0000-4000-8000-000000000001', label: 'Ada' }, expect: { result: { label_ignored: 'plan' } } }],
    expect: { requests: [{ ...IDENTIFY_POST, json: { app_id: 'app_01JCK8Z9V7Q4M2N6P8R0S2T4AP', installation_id: '6a1f0c2e-0000-4000-8000-000000000001', label: 'Ada' } }] },
  },
  {
    id: 'people.identify.needs_a_reference',
    description: 'Without a click, an installation or a customer ID nothing is sent (local invalid_request)',
    steps: [
      { call: 'identify_user', args: { label: 'Ada' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_request', param: 'click_id', http_status: null } } },
      { call: 'identify_user', args: { app_id: 'app_01JCK8Z9V7Q4M2N6P8R0S2T4AP' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_request', param: 'installation_id', http_status: null } } },
    ],
    expect: { requests: [] },
  },
  {
    id: 'people.identify.private_mode_customer_refused',
    description: 'In private mode the customer ID is refused by the guard; a label is allowed (the API checks the switch)',
    client: { private_mode: true },
    responses: [identified()],
    steps: [
      { call: 'identify_user', args: { click_id: CLICK, customer_id: PM }, expect: { error: guardErr('customer_id') } },
      { call: 'identify_user', args: { click_id: CLICK, label: 'Ada' } },
    ],
    expect: { requests: [{ ...IDENTIFY_POST, json: { click_id: CLICK, label: 'Ada' } }], logs_exclude: [PM] },
  },
  {
    id: 'people.goal.label_and_is_first',
    description: 'goals.send carries label and is_first; label is allowed by the private-mode guard',
    client: { private_mode: true },
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', click_id: CLICK, is_first: true, label: 'Ada' } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'account_opened', reference: 'APP-1', click_id: CLICK, is_first: true, label: 'Ada' } }] },
  },
  {
    id: 'people.identify.installation_id_without_app_id',
    description: 'installationId alone is sent as is: the API finds the app (appId is optional)',
    responses: [identified()],
    steps: [{ call: 'identify_user', args: { installation_id: INSTALLATION_ID, customer_id: 'user_42' }, expect: { result: { object: 'person_identified' } } }],
    expect: { requests: [{ ...IDENTIFY_POST, json: { installation_id: INSTALLATION_ID, customer_id: 'user_42' } }] },
  },
  {
    id: 'people.identify.installation_header',
    description: 'The raw Clikgate-Installation header value (trimmed) becomes app_id + installation_id; the raw value is never sent',
    responses: [identified()],
    steps: [{ call: 'identify_user', args: { installation: ` ${INSTALLATION_HEADER} `, customer_id: 'user_42' }, expect: { result: { object: 'person_identified' } } }],
    expect: { requests: [{ ...IDENTIFY_POST, json: { app_id: APP_ID, installation_id: INSTALLATION_ID, customer_id: 'user_42' } }] },
  },
  {
    id: 'people.identify.parsed_installation',
    description: 'The parsed installation the framework helpers return ({app_id, installation_id} here, the language\'s Installation in the runner) works like the header; one that fails the same strict check is ignored',
    responses: [identified(), identified()],
    steps: [
      { call: 'identify_user', args: { installation: { app_id: APP_ID, installation_id: INSTALLATION_ID }, customer_id: 'user_42' }, expect: { result: { object: 'person_identified' } } },
      { call: 'identify_user', args: { installation: { app_id: APP_ID, installation_id: INSTALLATION_ID.toUpperCase() }, click_id: CLICK } },
    ],
    expect: {
      requests: [
        { ...IDENTIFY_POST, json: { app_id: APP_ID, installation_id: INSTALLATION_ID, customer_id: 'user_42' } },
        { ...IDENTIFY_POST, json: { click_id: CLICK } },
      ],
      logs_exclude: [INSTALLATION_ID.toUpperCase()],
    },
  },
  {
    id: 'people.identify.explicit_ids_win_over_the_header',
    description: 'When installationId is given, the installation header is not used',
    responses: [identified()],
    steps: [{ call: 'identify_user', args: { installation: INSTALLATION_HEADER, installation_id: OTHER_INSTALLATION_ID, customer_id: 'user_42' } }],
    expect: { requests: [{ ...IDENTIFY_POST, json: { installation_id: OTHER_INSTALLATION_ID, customer_id: 'user_42' } }] },
  },
  {
    id: 'people.identify.bad_installation_header_ignored',
    description: 'An invalid installation header is ignored (never an error, never sent, never logged); without another reference the local check applies',
    responses: [identified()],
    steps: [
      { call: 'identify_user', args: { installation: `${APP_ID}:${INSTALLATION_ID.toUpperCase()}`, click_id: CLICK } },
      { call: 'identify_user', args: { installation: 'secret-header-value' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_request', param: 'click_id', http_status: null, message_excludes: ['secret-header-value'] } } },
    ],
    expect: { requests: [{ ...IDENTIFY_POST, json: { click_id: CLICK } }], logs_exclude: ['secret-header-value', INSTALLATION_ID.toUpperCase()] },
  },
  {
    id: 'people.identify.installation_in_several_apps',
    description: 'The API answers 409 installation_in_several_apps (param app_id) when the installation ID is in several apps: a ConflictError',
    responses: [err(409, 'conflict', 'installation_in_several_apps', 'This installation ID was active in several of your apps. Send app_id to say which app it belongs to.', 'app_id')],
    steps: [{ call: 'identify_user', args: { installation_id: INSTALLATION_ID, customer_id: 'user_42' }, expect: { error: { class: 'ConflictError', code: 'installation_in_several_apps', param: 'app_id', http_status: 409 } } }],
    expect: { requests: [{ ...IDENTIFY_POST, json: { installation_id: INSTALLATION_ID, customer_id: 'user_42' } }] },
  },
  {
    id: 'people.installations.parse_header',
    description: 'parse_header: `<app_id>:<installation_id>` with a lowercase UUID, ASCII whitespace trimmed, at most 128 characters; anything else is null',
    steps: [
      ...[
        [INSTALLATION_HEADER, { app_id: APP_ID, installation_id: INSTALLATION_ID }],
        [`\t${INSTALLATION_HEADER}  `, { app_id: APP_ID, installation_id: INSTALLATION_ID }],
        [`\r\n\v${INSTALLATION_HEADER}\f`, { app_id: APP_ID, installation_id: INSTALLATION_ID }],
        [`\u00a0${INSTALLATION_HEADER}`, null],
        [`${INSTALLATION_HEADER}\u2003`, null],
        [`${APP_ID}:${INSTALLATION_ID.toUpperCase()}`, null],
        [`${APP_ID.toLowerCase()}:${INSTALLATION_ID}`, null],
        [`${APP_ID}:${INSTALLATION_ID}:x`, null],
        [`${APP_ID}::${INSTALLATION_ID}`, null],
        [`${APP_ID}${INSTALLATION_ID}`, null],
        [`${APP_ID}:`, null],
        [`:${INSTALLATION_ID}`, null],
        [`cli_01JCK8Z9V7Q4M2N6P8R0S2T4AP:${INSTALLATION_ID}`, null],
        [`${APP_ID}:6a1f0c2e00004000800000000000000a`, null],
        [`${APP_ID}:${INSTALLATION_ID}${' '.repeat(40)}x`, null],
        [`${' '.repeat(70)}${INSTALLATION_HEADER}`, null],
        ['', null],
        ['   ', null],
        [null, null],
        [42, null],
      ].map(([value, expected]) => ({ call: 'installations.parse_header', args: { value }, expect: { result: { value: expected } } })),
    ],
    expect: { requests: [] },
  },
  {
    id: 'people.installations.from_request',
    description: 'from_request reads the Clikgate-Installation header (any case); missing or invalid is null',
    steps: [
      { call: 'installations.from_request', args: { request: { url: 'https://api.example.com/me', headers: { 'clikgate-installation': INSTALLATION_HEADER } } }, expect: { result: { value: { app_id: APP_ID, installation_id: INSTALLATION_ID } } } },
      { call: 'installations.from_request', args: { request: { url: 'https://api.example.com/me', headers: { 'Clikgate-Installation': INSTALLATION_HEADER } } }, expect: { result: { value: { app_id: APP_ID, installation_id: INSTALLATION_ID } } } },
      { call: 'installations.from_request', args: { request: { url: 'https://api.example.com/me', headers: { 'clikgate-installation': 'not-an-installation' } } }, expect: { result: { value: null } } },
      { call: 'installations.from_request', args: { request: { url: 'https://api.example.com/me', headers: {} } }, expect: { result: { value: null } } },
    ],
    expect: { requests: [] },
  },
  {
    id: 'people.identify.labels_off_in_private_mode',
    description: 'The API error labels_off_in_private_mode (422) is an InvalidRequestError',
    responses: [err(422, 'invalid_request', 'labels_off_in_private_mode', 'Labels are off in private mode.')],
    steps: [{ call: 'identify_user', args: { click_id: CLICK, label: 'Ada' }, expect: { error: { class: 'InvalidRequestError', code: 'labels_off_in_private_mode', http_status: 422 } } }],
    expect: { requests: [{ ...IDENTIFY_POST, json: { click_id: CLICK, label: 'Ada' } }] },
  },
]);

// ---------------------------------------------------------------------------------------------
// Hashed email and phone for ad network matching (SPEC 25; backend
// goal_event_schemas.py / report_conversion_schema.py). Vectors: the website's ads-hashing samples.
const H_EMAIL = '0f096d5de5ccb3a1e50f34246aab7d9c539de7bd63498d5fae420ecfba31aaed'; // "  Ada.Obi@Example.com "
const H_E164 = '6b39248188406864f30420963a3e793bf8571e2fa733f767889f9fa882b5d14c'; // "+2348031234567"
const H_DIGITS = 'fe144b034b54f22ea55473f479fe83b2ccbc55af8cdb280ef65ef280bcd4bf17'; // "2348031234567"
const HASHED = { hashed_email: H_EMAIL, hashed_phone_e164: H_E164, hashed_phone_digits: H_DIGITS };
const badHash = (param) => ({ class: 'InvalidRequestError', code: 'invalid_hashed_identifier', param, http_status: null });
const badInput = (param, input) => ({ class: 'InvalidRequestError', code: 'invalid_argument', param, http_status: null, message_excludes: [input] });
add('ads_matching', 'Hashed email and phone for ad network matching: hash_for_ads and the goal options (SPEC 25)', [
  {
    id: 'ads_matching.hash_for_ads.vectors',
    description: 'hash_for_ads trims and lowercases the email and hashes the phone with and without the +; 00 works like +',
    steps: [
      { call: 'hash_for_ads', args: { email: '  Ada.Obi@Example.com ', phone: '+234 803 123 4567' }, expect: { result: HASHED } },
      { call: 'hash_for_ads', args: { phone: '00234 (803) 123-4567' }, expect: { result: { hashed_phone_e164: H_E164, hashed_phone_digits: H_DIGITS } } },
      { call: 'hash_for_ads', args: { email: 'ada.obi@example.com' }, expect: { result: { hashed_email: H_EMAIL } } },
    ],
    expect: { requests: [] },
  },
  {
    id: 'ads_matching.hash_for_ads.final_sigma',
    description: 'A capital sigma lowercases as Unicode Final_Sigma says (JavaScript toLowerCase, Python lower): ς at the end of a word, σ before a letter, also across a "."',
    steps: [
      // "οδος@example.com"
      { call: 'hash_for_ads', args: { email: 'ΟΔΟΣ@EXAMPLE.COM' }, expect: { result: { hashed_email: '5275af8a7ea0dd27f22f530f43cbfb3b7c9b884852d9e5feb27369c2aaac5df5' } } },
      // "σασ.βας@example.gr"
      { call: 'hash_for_ads', args: { email: 'ΣΑΣ.ΒΑΣ@EXAMPLE.GR' }, expect: { result: { hashed_email: 'b9d231ae398776181c7ed7b21aa220050a51ef881d5e48a638805995d35269e5' } } },
    ],
    expect: { requests: [] },
  },
  {
    id: 'ads_matching.hash_for_ads.dotted_capital_i',
    description: 'A capital I with dot above (U+0130) lowercases to two characters, i and U+0307, as JavaScript toLowerCase and Python lower do; a sigma after it is final',
    steps: [
      // "i\u0307stanbul@example.com"
      { call: 'hash_for_ads', args: { email: 'İSTANBUL@EXAMPLE.COM' }, expect: { result: { hashed_email: '21b3d4ad954ffe193659bcdcff92053ab646244b3898969a09265d00b2af7ba4' } } },
      // "i\u0307ς@example.com"
      { call: 'hash_for_ads', args: { email: 'İΣ@EXAMPLE.COM' }, expect: { result: { hashed_email: '7aa9679736a8573a924d89e7dcc0ccbc16be1a1ce3ffa31431d08735aff7859c' } } },
    ],
    expect: { requests: [] },
  },
  {
    id: 'ads_matching.hash_for_ads.refused',
    description: 'A phone without its country code, a too short phone or an email without @ is invalid_argument; the input is never echoed',
    steps: [
      { call: 'hash_for_ads', args: { phone: '0803 123 4567' }, expect: { error: badInput('phone', '0803 123 4567') } },
      { call: 'hash_for_ads', args: { phone: '+12345' }, expect: { error: badInput('phone', '+12345') } },
      { call: 'hash_for_ads', args: { phone: '+0803 123 4567' }, expect: { error: badInput('phone', '+0803 123 4567') } },
      { call: 'hash_for_ads', args: { email: 'ada.obi.example.com' }, expect: { error: badInput('email', 'ada.obi.example.com') } },
    ],
    expect: { requests: [] },
  },
  {
    id: 'ads_matching.goal.hashed_fields',
    description: 'goals.send carries hashed_email, hashed_phone_e164 and hashed_phone_digits on the wire',
    responses: [created],
    steps: [{ call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', click_id: CLICK, ...HASHED } }],
    expect: { requests: [{ ...GOAL_POST, json: { goal: 'account_opened', reference: 'APP-1', click_id: CLICK, ...HASHED } }] },
  },
  {
    id: 'ads_matching.goal.invalid_hash',
    description: 'A value that is not 64 lowercase hex characters is refused locally (invalid_hashed_identifier); nothing is sent',
    steps: [
      { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', hashed_email: H_EMAIL.toUpperCase() }, expect: { error: badHash('hashed_email') } },
      { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', hashed_phone_e164: '+2348031234567' }, expect: { error: { ...badHash('hashed_phone_e164'), message_excludes: ['+2348031234567'] } } },
      { call: 'goals.send_batch', args: { events: [{ goal: 'account_opened', reference: 'APP-1' }, { goal: 'account_opened', reference: 'APP-2', hashed_phone_digits: 'abc' }] }, expect: { error: { ...badHash('hashed_phone_digits'), index: 1 } } },
    ],
    expect: { requests: [] },
  },
  {
    id: 'ads_matching.private_mode.goal_and_batch_allowed',
    description: 'The private-mode guard allows the three hashed fields on goals and batch events (the API decides the rest)',
    client: { private_mode: true },
    responses: [created, ok({ object: 'list', data: [{ index: 0, ok: true, status: 201, goal_event: goalEvent() }] })],
    steps: [
      { call: 'goals.send', args: { key: 'account_opened', reference: 'APP-1', click_id: CLICK, hashed_email: H_EMAIL } },
      { call: 'goals.send_batch', args: { events: [{ goal: 'account_opened', reference: 'APP-2', hashed_phone_e164: H_E164, hashed_phone_digits: H_DIGITS }] } },
    ],
    expect: {
      requests: [
        { ...GOAL_POST, json: { goal: 'account_opened', reference: 'APP-1', click_id: CLICK, hashed_email: H_EMAIL } },
        { ...BATCH_POST, json: { events: [{ goal: 'account_opened', reference: 'APP-2', hashed_phone_e164: H_E164, hashed_phone_digits: H_DIGITS }] } },
      ],
      logs_exclude: [H_EMAIL, H_E164, H_DIGITS],
    },
  },
  {
    id: 'ads_matching.private_mode.conversion_allowed',
    description: 'conversions.create passes the hashed fields in private mode; raw customer details stay refused',
    client: { private_mode: true },
    responses: [ok({ object: 'conversion', id: 'cnv_5' }, 201)],
    steps: [
      { call: 'conversions.create', args: { params: { external_id: 'ORD-1', click_id: CLICK, goal: 'order_paid', ...HASHED } } },
      { call: 'conversions.create', args: { params: { external_id: 'ORD-2', click_id: CLICK, customer: { email: PM } } }, expect: { error: guardErr('customer') } },
    ],
    expect: { requests: [{ method: 'POST', path: '/v1/conversions', json: { external_id: 'ORD-1', click_id: CLICK, goal: 'order_paid', ...HASHED } }], logs_exclude: [PM] },
  },
  {
    id: 'ads_matching.conversion.invalid_hash',
    description: 'conversions.create refuses a malformed hashed field locally (invalid_hashed_identifier)',
    steps: [{ call: 'conversions.create', args: { params: { external_id: 'ORD-1', hashed_email: 'ada.obi@example.com' } }, expect: { error: { ...badHash('hashed_email'), message_excludes: ['ada.obi@example.com'] } } }],
    expect: { requests: [] },
  },
]);

// ---------------------------------------------------------------------------------------------
// Typed surface: referrals, typed webhook events, privacy, people, installs and codes (SPEC 28-32).
// Results are the wire objects with snake_case keys, plus the derived fields the SDKs add:
// `created` on get_or_create_referrer and `amount` (normal units) next to every reward `amount_minor`.

const PROGRAM = 'rpg_01JCK8Z9V7Q4M2N6P8R0S2T4RP';
const REFERRER = 'rfr_01JCK8Z9V7Q4M2N6P8R0S2T4RR';
const REFERRAL = 'ref_01JCK8Z9V7Q4M2N6P8R0S2T4RL';
const PERSON = 'per_01JCK8Z9V7Q4M2N6P8R0S2T4PE';
const INSTALL = 'ins_01JCK8Z9V7Q4M2N6P8R0S2T4IN';
const PRIVACY = 'prq_01JCK8Z9V7Q4M2N6P8R0S2T4PQ';
const JOB = 'job_01JCK8Z9V7Q4M2N6P8R0S2T4JB';

const referrerWire = (over = {}) => ({
  id: REFERRER,
  object: 'referrer',
  program_id: PROGRAM,
  customer_user_id: 'user-42',
  display_name: 'Ada',
  code: 'ADA42',
  external_code: null,
  link_id: LINK,
  url: 'https://ciz.to/r/ADA42',
  short_url: 'https://ciz.to/a',
  status: 'active',
  blocked_reason: null,
  blocked_at: null,
  stats: { installs: 4, signups: 3, in_progress: 1, qualified: 2, disqualified: 1, rejected: 0, clicks: 9, referee_uninstall_rate_7d: 0.25 },
  attributes: { tier: 'gold' },
  leaderboard_opt_out: false,
  quality_score: null,
  quality_band: null,
  last_activity_at: '2026-10-25T10:00:00Z',
  created_at: '2026-10-20T09:30:00Z',
  updated_at: '2026-10-25T10:00:00Z',
  livemode: false,
  ...over,
});
const REWARD_WIRE = { referrer: { amount_minor: 50000, currency: 'NGN' }, referee: { description: 'A free month' }, note: 'Paid in app' };
const REWARD_TYPED = { referrer: { amount_minor: 50000, currency: 'NGN', amount: '500.00' }, referee: { description: 'A free month', amount: { $absent: true } }, note: 'Paid in app' };
const referralWire = (over = {}) => ({
  id: REFERRAL,
  object: 'referral',
  program_id: PROGRAM,
  referrer_id: REFERRER,
  status: 'qualified',
  source: 'link',
  match_type: 'deterministic',
  current_step: 2,
  steps_completed: [
    { index: 0, goal: 'signup', completed_at: '2026-10-21T10:00:00Z', source_id: 'goal:cnv_1' },
    { index: 1, identify: true, completed_at: '2026-10-21T11:00:00Z', source_id: 'identify:user-77' },
  ],
  step_deadline_at: null,
  hold_until: null,
  qualified_at: '2026-10-22T10:00:00Z',
  disqualified_at: null,
  rejected_at: null,
  reason: null,
  reason_detail: null,
  reason_message: null,
  fraud_flags: [],
  referee_uninstalled_after_qualification: false,
  program: { id: PROGRAM, name: 'Invite friends' },
  referrer: { id: REFERRER, customer_user_id: 'user-42', code: 'ADA42' },
  referee: { install_id: INSTALL, installation_id: INSTALLATION_ID, customer_user_id: 'user-77' },
  link: { id: LINK },
  click_id: CLICK,
  reward_snapshot: REWARD_WIRE,
  created_at: '2026-10-21T09:30:00Z',
  updated_at: '2026-10-22T10:00:00Z',
  livemode: false,
  ...over,
});
const PROGRAM_DEFAULT = 'rpg_01JCK8Z9V7Q4M2N6P8R0S2T4DF';
const programWire = (over = {}) => ({
  id: PROGRAM,
  object: 'referral_program',
  name: 'Invite friends',
  status: 'active',
  app_ids: [APP_ID],
  link_domain: 'inv.example.com',
  link_domain_id: 'dom_01JCK8Z9V7Q4M2N6P8R0S2T4DM',
  link_defaults: { deep_link_path: '/welcome' },
  code_format: { length: 6, prefix: '' },
  code_url_patterns: ['/r/{code}'],
  allow_manual_code_entry: true,
  manual_code_entry_window_days: 7,
  client_link_creation: true,
  require_identity_token: false,
  allow_probabilistic: true,
  attribution_window_days: 7,
  qualification: { steps: [{ goal: 'first_order', within_days: 14 }], hold: { days: 7 } },
  fraud: { block_self_referral: true },
  has_referrers: true,
  has_destination: true,
  reward: REWARD_WIRE,
  is_default: false,
  default_for_app_id: null,
  locked: false,
  archived_at: null,
  created_at: '2026-10-20T09:00:00Z',
  updated_at: '2026-10-25T10:00:00Z',
  livemode: false,
  ...over,
});
const ALREADY_REFERRED = 'ref_01JCK8Z9V7Q4M2N6P8R0S2T4AR';
const alreadyReferredObject = {
  id: ALREADY_REFERRED,
  object: 'referral',
  program_id: PROGRAM_DEFAULT,
  referrer_id: REFERRER,
  status: 'already_referred',
  reason: 'already_referred',
  winning_referral_id: REFERRAL,
  winning_program_id: PROGRAM,
  created_at: '2026-11-24T09:00:00Z',
};
const jobWire = (over = {}) => ({
  id: JOB,
  object: 'job',
  type: 'referrers.import',
  status: 'queued',
  total: 2,
  succeeded: 0,
  failed: 0,
  results: [],
  created_at: '2026-10-26T12:00:00Z',
  finished_at: null,
  livemode: false,
  ...over,
});
const privacyWire = (over = {}) => ({
  id: PRIVACY,
  object: 'privacy_request',
  app_id: null,
  type: 'erasure',
  subject_type: 'customer_user',
  status: 'pending',
  result: null,
  error: null,
  created_at: '2026-10-26T12:00:00Z',
  completed_at: null,
  livemode: false,
  ...over,
});
const personWire = (over = {}) => ({
  object: 'person',
  id: PERSON,
  label: 'Ada (VIP)',
  label_source: 'api',
  label_updated_at: '2026-10-25T10:00:00Z',
  customer_user_id: 'user-42',
  customer_user_id_hint: null,
  click_id: CLICK,
  merged_into: null,
  created_at: '2026-10-20T09:30:00Z',
  last_seen_at: '2026-10-25T10:00:00Z',
  links: [{ kind: 'installation', ref: INSTALLATION_ID, linked_by: 'identify', verified: true, linked_at: '2026-10-20T09:30:00Z', ended_at: null }],
  label_history: [{ label: 'Ada (VIP)', source: 'api', set_at: '2026-10-25T10:00:00Z', applied: true }],
  timeline: [],
  can_unmerge: false,
  livemode: false,
  ...over,
});
const personSummaryWire = (id, over = {}) => ({
  object: 'person_summary',
  id,
  label: 'Ada',
  click_id: null,
  customer_user_id: 'user-42',
  last_seen_at: '2026-10-25T10:00:00Z',
  goals: 2,
  goal_value_minor: { NGN: 750000 },
  matched_on: 'label',
  livemode: false,
  ...over,
});
const installWire = (over = {}) => ({
  id: INSTALL,
  object: 'install',
  app_id: APP_ID,
  installation_id: INSTALLATION_ID,
  platform: 'android',
  first_open_at: '2026-10-20T09:30:00Z',
  app_version: '3.2.0',
  sdk_version: '2.4.0',
  os_version: '15',
  device_model: 'Pixel 9',
  country: 'NG',
  installer_package: 'com.android.vending',
  is_reinstall: false,
  previous_install_id: null,
  attribution_status: 'attributed',
  install_kind: 'new',
  new_phone_of_existing_customer: false,
  match_type: 'deterministic',
  confidence: 1,
  click_id: CLICK,
  clicked_at: '2026-10-20T09:28:00Z',
  attributed_at: '2026-10-20T09:30:01Z',
  link: { id: LINK, kind: 'standard', external_reference: null, campaign_id: null, metadata: {} },
  campaign_id: null,
  attestation_status: 'verified',
  fraud_flags: [],
  customer_user_id: 'user-42',
  identity_verified: true,
  last_seen_at: '2026-10-25T10:00:00Z',
  active_days_count: 4,
  opt_out: false,
  push_provider: null,
  has_push_token: false,
  uninstall_status: 'installed',
  uninstalled_detected_at: null,
  uninstall_evidence: null,
  uninstall_reverted_at: null,
  created_at: '2026-10-20T09:30:00Z',
  is_paid_ad: false,
  person: { id: PERSON, label: null },
  livemode: false,
  ...over,
});
const redemptionWire = (over = {}) => ({
  object: 'code_redemption',
  offline_touch_id: 'oft_01JCK8Z9V7Q4M2N6P8R0S2T4OT',
  code: { code: 'ADA42', kind: 'referral', link_id: LINK, campaign_id: null, referrer_id: REFERRER, program_id: PROGRAM },
  referral: referralWire({ status: 'installed', source: 'code_entry', match_type: 'code_entry', current_step: 0, steps_completed: [], qualified_at: null, reward_snapshot: undefined, link: null, click_id: null }),
  linked: true,
  referral_error: null,
  livemode: false,
  ...over,
});
const paymentReportWire = {
  object: 'payment_report',
  id: PRP,
  provider: 'paystack',
  reference: 'T123456',
  source: 'app',
  goal: 'order_paid',
  status: 'verified',
  status_reason: null,
  click_id: CLICK,
  installation_id: null,
  link_id: LINK,
  channel: null,
  confirmation: null,
  counted: true,
  goal_event_id: 'cnv_7',
  refunded_amount_minor: 0,
  resolution: null,
  occurred_at: '2026-10-26T11:00:00Z',
  created_at: '2026-10-26T11:00:01Z',
  decided_at: '2026-10-26T11:00:05Z',
  expires_at: '2026-10-27T11:00:01Z',
  livemode: false,
};
const conversionWire = {
  id: 'cnv_01JCK8Z9V7Q4M2N6P8R0S2T4CV',
  object: 'conversion',
  external_id: 'ORD-1001',
  status: 'attributed',
  unattributed_reason: null,
  source: 'api',
  type: 'purchase',
  custom_type: null,
  amount_minor: 150050,
  currency: 'NGN',
  reversed_amount_minor: 0,
  click_id: CLICK,
  clicked_at: '2026-10-26T10:00:00Z',
  occurred_at: '2026-10-26T11:00:00Z',
  received_at: '2026-10-26T11:00:01Z',
  link: null,
  campaign: null,
  metadata: {},
  created_at: '2026-10-26T11:00:01Z',
  livemode: false,
};
const goalWebhookObject = {
  object: 'goal_event',
  id: 'cnv_01JCK8Z9V7Q4M2N6P8R0S2T4GE',
  goal: 'order_paid',
  value: '7500.00',
  value_minor: 750000,
  currency: 'NGN',
  first_for_click: true,
  is_first_customer: true,
  link: { id: LINK },
  campaign: null,
  clicked_at: '2026-10-26T10:00:00Z',
  occurred_at: '2026-10-26T11:00:00Z',
  status: 'attributed',
  received_as: null,
  goal_group: null,
  reference: 'T123456',
  person: { id: PERSON, label: null },
};

const deviceChangeWire = {
  object: 'device_change',
  id: 'dvc_01JCK8Z9V7Q4M2N6P8R0S2T4DV:switch',
  device_change_id: 'dvc_01JCK8Z9V7Q4M2N6P8R0S2T4DV',
  person_id: PERSON,
  customer_id: 'user-42',
  app_id: APP_ID,
  kind: 'switch',
  from: { platform: 'android', device_model: 'Pixel 7' },
  to: { platform: 'ios', device_model: 'iPhone 16' },
  from_last_seen_at: '2026-10-24T08:00:00Z',
  to_first_open_at: '2026-10-26T09:00:00Z',
  gap_days: 2,
  livemode: false,
};
const RFP = `/v1/referral-programs/${PROGRAM}`;
const listOf = (data, has_more = false, next_cursor = null) => ({ object: 'list', data, has_more, next_cursor });

add('referrals', 'Referrals: referrers, referrals, overrides, steps, imports; typed models and reward amounts (SPEC 28)', [
  {
    id: 'referrals.get_or_create_referrer.created',
    description: 'get_or_create_referrer posts customer_user_id (the customer ID) and the optional fields; 201 gives created true',
    responses: [ok(referrerWire(), 201)],
    steps: [
      {
        call: 'referrals.get_or_create_referrer',
        args: { program_id: PROGRAM, customer_id: 'user-42', display_name: 'Ada' },
        expect: { result: { id: REFERRER, object: 'referrer', customer_user_id: 'user-42', code: 'ADA42', stats: { clicks: 9, in_progress: 1 }, attributes: { tier: 'gold' }, created: true } },
      },
    ],
    expect: { requests: [{ method: 'POST', path: `${RFP}/referrers`, query: {}, json: { customer_user_id: 'user-42', display_name: 'Ada' } }] },
  },
  {
    id: 'referrals.get_or_create_referrer.existing',
    description: 'An existing referrer answers 200: created false; external_code is sent when given',
    responses: [ok(referrerWire({ external_code: 'ADA-OLD' }))],
    steps: [{ call: 'referrals.get_or_create_referrer', args: { program_id: PROGRAM, customer_id: 'user-42', external_code: 'ADA-OLD' }, expect: { result: { id: REFERRER, external_code: 'ADA-OLD', created: false } } }],
    expect: { requests: [{ method: 'POST', path: `${RFP}/referrers`, json: { customer_user_id: 'user-42', external_code: 'ADA-OLD' } }] },
  },
  {
    id: 'referrals.get_or_create_referrer.custom_code',
    description: 'code (your own Clikgate code for a new referrer) is sent as code, next to external_code',
    responses: [ok(referrerWire({ code: 'ADA2026', external_code: 'ada-old' }), 201)],
    steps: [
      {
        call: 'referrals.get_or_create_referrer',
        args: { program_id: PROGRAM, customer_id: 'user-42', display_name: 'Ada', code: 'ADA2026', external_code: 'ada-old' },
        expect: { result: { id: REFERRER, code: 'ADA2026', external_code: 'ada-old', created: true } },
      },
    ],
    expect: { requests: [{ method: 'POST', path: `${RFP}/referrers`, query: {}, json: { customer_user_id: 'user-42', display_name: 'Ada', code: 'ADA2026', external_code: 'ada-old' } }] },
  },
  {
    id: 'referrals.get_or_create_referrer.code_taken',
    description: 'A code already used in the organisation answers 409 code_taken: a ConflictError with param code, never retried',
    client: { max_retries: 3 },
    responses: [err(409, 'conflict', 'code_taken', 'Another referrer or link in this organisation has this code.', 'code')],
    steps: [{ call: 'referrals.get_or_create_referrer', args: { program_id: PROGRAM, customer_id: 'user-42', code: 'ADA2026' }, expect: { error: { class: 'ConflictError', code: 'code_taken', param: 'code', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: `${RFP}/referrers`, json: { customer_user_id: 'user-42', code: 'ADA2026' } }] },
  },
  {
    id: 'referrals.get_or_create_referrer.app_id',
    description: 'app_id (the app the referrer link opens) is sent as app_id',
    responses: [ok(referrerWire(), 201)],
    steps: [{ call: 'referrals.get_or_create_referrer', args: { program_id: PROGRAM, customer_id: 'user-42', app_id: APP_ID }, expect: { result: { id: REFERRER, created: true } } }],
    expect: { requests: [{ method: 'POST', path: `${RFP}/referrers`, json: { customer_user_id: 'user-42', app_id: APP_ID } }] },
  },
  {
    id: 'referrals.get_or_create_referrer.unknown_app',
    description: 'An app outside the programme answers 422 unknown_app: an InvalidRequestError with param app_id',
    client: { max_retries: 3 },
    responses: [err(422, 'invalid_request', 'unknown_app', "This app isn't part of the programme.", 'app_id')],
    steps: [{ call: 'referrals.get_or_create_referrer', args: { program_id: PROGRAM, customer_id: 'user-42', app_id: 'app_other' }, expect: { error: { class: 'InvalidRequestError', code: 'unknown_app', param: 'app_id', http_status: 422 } } }],
    expect: { requests: [{ method: 'POST', path: `${RFP}/referrers`, json: { customer_user_id: 'user-42', app_id: 'app_other' } }] },
  },
  {
    id: 'referrals.get_or_create_referrer.program_paused',
    description: 'A paused programme takes no new referrers: 409 program_paused is a ConflictError, never retried',
    client: { max_retries: 3 },
    responses: [err(409, 'conflict', 'program_paused', 'This referral program is paused.', 'program_id')],
    steps: [{ call: 'referrals.get_or_create_referrer', args: { program_id: PROGRAM, customer_id: 'user-42' }, expect: { error: { class: 'ConflictError', code: 'program_paused', param: 'program_id', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: `${RFP}/referrers`, json: { customer_user_id: 'user-42' } }] },
  },
  {
    id: 'referrals.get_or_create_referrer.program_archived',
    description: 'An archived programme takes no new referrers: 409 program_archived is a ConflictError',
    client: { max_retries: 3 },
    responses: [err(409, 'conflict', 'program_archived', 'This referral program is archived.')],
    steps: [{ call: 'referrals.get_or_create_referrer', args: { program_id: PROGRAM, customer_id: 'user-42' }, expect: { error: { class: 'ConflictError', code: 'program_archived', param: null, http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: `${RFP}/referrers` }] },
  },
  {
    id: 'referrals.get_or_create_default_referrer',
    description: 'get_or_create_default_referrer posts to the default programme (default in place of the ID) and returns the referrer + created',
    responses: [ok(referrerWire({ program_id: PROGRAM_DEFAULT }), 201)],
    steps: [
      {
        call: 'referrals.get_or_create_default_referrer',
        args: { customer_id: 'user-42', display_name: 'Ada' },
        expect: { result: { id: REFERRER, program_id: PROGRAM_DEFAULT, code: 'ADA42', created: true, stats: { clicks: 9 } } },
      },
    ],
    expect: { requests: [{ method: 'POST', path: '/v1/referral-programs/default/referrers', query: {}, json: { customer_user_id: 'user-42', display_name: 'Ada' } }] },
  },
  {
    id: 'referrals.get_or_create_default_referrer.app_id',
    description: 'With app_id, the default referrer call sends app_id (that app\'s own default programme, and the app the link opens); 200 gives created false',
    responses: [ok(referrerWire({ program_id: PROGRAM_DEFAULT }))],
    steps: [{ call: 'referrals.get_or_create_default_referrer', args: { customer_id: 'user-42', app_id: APP_ID, code: 'ADA2026' }, expect: { result: { program_id: PROGRAM_DEFAULT, created: false } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/referral-programs/default/referrers', json: { customer_user_id: 'user-42', app_id: APP_ID, code: 'ADA2026' } }] },
  },
  {
    id: 'referrals.get_or_create_default_referrer.no_destination',
    description: 'With neither a website nor an app, 409 no_destination is a ConflictError',
    client: { max_retries: 3 },
    responses: [err(409, 'conflict', 'no_destination', 'Add your website or app to start sharing referral links.', 'program_id')],
    steps: [{ call: 'referrals.get_or_create_default_referrer', args: { customer_id: 'user-42' }, expect: { error: { class: 'ConflictError', code: 'no_destination', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/referral-programs/default/referrers' }] },
  },
  {
    id: 'referrals.get_or_create_default_referrer.empty_customer_id',
    description: 'An empty customer ID is refused locally with invalid_argument',
    steps: [{ call: 'referrals.get_or_create_default_referrer', args: { customer_id: '' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'customer_id', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'referrals.get_or_create_default_referrer.empty_app_id',
    description: 'An app_id given as an empty string is refused locally with invalid_argument',
    steps: [{ call: 'referrals.get_or_create_default_referrer', args: { customer_id: 'user-42', app_id: '' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'app_id', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'referrals.get_or_create_referrer.empty_customer_id',
    description: 'An empty customer ID is refused locally with invalid_argument',
    steps: [{ call: 'referrals.get_or_create_referrer', args: { program_id: PROGRAM, customer_id: '' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'customer_id', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'referrals.get_referrer',
    description: 'get_referrer fetches one referrer',
    responses: [ok(referrerWire())],
    steps: [{ call: 'referrals.get_referrer', args: { id: REFERRER }, expect: { result: { id: REFERRER, status: 'active', link_id: LINK, livemode: false } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/referrers/${REFERRER}`, query: {}, no_body: true }] },
  },
  {
    id: 'referrals.get_referrer.not_found',
    description: 'get_referrer maps 404 to NotFoundError',
    client: { max_retries: 0 },
    responses: [err(404, 'not_found', 'resource_missing', 'No such referrer.', 'referrer_id')],
    steps: [{ call: 'referrals.get_referrer', args: { id: REFERRER }, expect: { error: { class: 'NotFoundError', code: 'resource_missing', http_status: 404 } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/referrers/${REFERRER}` }] },
  },
  {
    id: 'referrals.find_referrer.by_customer',
    description: 'find_referrer with a customer ID uses the by-user route',
    responses: [ok(referrerWire())],
    steps: [{ call: 'referrals.find_referrer', args: { program_id: PROGRAM, customer_id: 'user-42' }, expect: { result: { id: REFERRER, customer_user_id: 'user-42' } } }],
    expect: { requests: [{ method: 'GET', path: `${RFP}/referrers/by-user/user-42`, query: {} }] },
  },
  {
    id: 'referrals.find_referrer.by_code',
    description: 'find_referrer with a code uses the by-code route; the path is percent-encoded',
    responses: [ok(referrerWire({ code: 'ADA 42/x' }))],
    steps: [{ call: 'referrals.find_referrer', args: { program_id: PROGRAM, code: 'ADA 42/x' }, expect: { result: { code: 'ADA 42/x' } } }],
    expect: { requests: [{ method: 'GET', path: `${RFP}/referrers/by-code/ADA%2042%2Fx` }] },
  },
  {
    id: 'referrals.find_referrer.not_found_is_null',
    description: 'find_referrer returns null on 404 instead of throwing',
    client: { max_retries: 0 },
    responses: [err(404, 'not_found', 'resource_missing', 'No such referrer.', 'customer_user_id')],
    steps: [{ call: 'referrals.find_referrer', args: { program_id: PROGRAM, customer_id: 'user-404' }, expect: { result: null } }],
    expect: { requests: [{ method: 'GET', path: `${RFP}/referrers/by-user/user-404` }] },
  },
  {
    id: 'referrals.find_referrer.other_errors_throw',
    description: 'Only 404 becomes null: a 401 still throws AuthenticationError',
    client: { max_retries: 0 },
    responses: [err(401, 'authentication', 'invalid_api_key', 'Invalid API key.')],
    steps: [{ call: 'referrals.find_referrer', args: { program_id: PROGRAM, code: 'ADA42' }, expect: { error: { class: 'AuthenticationError', code: 'invalid_api_key', http_status: 401 } } }],
    expect: { requests: [{ method: 'GET', path: `${RFP}/referrers/by-code/ADA42` }] },
  },
  {
    id: 'referrals.find_referrer.needs_exactly_one',
    description: 'find_referrer needs exactly one of customer_id and code (invalid_argument, nothing sent)',
    steps: [
      { call: 'referrals.find_referrer', args: { program_id: PROGRAM, customer_id: 'user-42', code: 'ADA42' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', http_status: null } } },
      { call: 'referrals.find_referrer', args: { program_id: PROGRAM }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', http_status: null } } },
    ],
    expect: { requests: [] },
  },
  {
    id: 'referrals.get',
    description: 'get fetches a referral; every reward side with amount_minor and currency gains amount in normal units',
    responses: [ok(referralWire())],
    steps: [
      {
        call: 'referrals.get',
        args: { id: REFERRAL },
        expect: { result: { id: REFERRAL, object: 'referral', status: 'qualified', referrer: { customer_user_id: 'user-42' }, referee: { installation_id: INSTALLATION_ID }, link: { id: LINK }, reward_snapshot: REWARD_TYPED, steps_completed: [{ goal: 'signup' }, { identify: true }] } },
      },
    ],
    expect: { requests: [{ method: 'GET', path: `/v1/referrals/${REFERRAL}`, query: {}, no_body: true }] },
  },
  {
    id: 'referrals.money.exponents',
    description: 'amount uses the currency exponent: JPY has no minor digits, KWD three; the currency is matched case-insensitively',
    responses: [ok(referralWire({ reward_snapshot: { referrer: { amount_minor: 1500, currency: 'JPY' }, referee: { amount_minor: 12345, currency: 'kwd' } } }))],
    steps: [{ call: 'referrals.get', args: { id: REFERRAL }, expect: { result: { reward_snapshot: { referrer: { amount_minor: 1500, amount: '1500' }, referee: { amount_minor: 12345, amount: '12.345' } } } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/referrals/${REFERRAL}` }] },
  },
  {
    id: 'referrals.money.no_reward',
    description: 'A referral without reward information has no reward_snapshot',
    responses: [ok(referralWire({ reward_snapshot: undefined }))],
    steps: [{ call: 'referrals.get', args: { id: REFERRAL }, expect: { result: { id: REFERRAL, reward_snapshot: { $absent: true } } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/referrals/${REFERRAL}` }] },
  },
  {
    id: 'referrals.list.paginates',
    description: 'list follows next_cursor with starting_after; referee_customer_id is sent as referee_customer_user_id and dates as RFC 3339',
    responses: [
      ok(listOf([referralWire({ id: 'ref_1' }), referralWire({ id: 'ref_2' })], true, 'ref_2')),
      ok(listOf([referralWire({ id: 'ref_3' })])),
    ],
    steps: [
      {
        call: 'referrals.list',
        args: { params: { program_id: PROGRAM, referee_customer_id: 'user-77', status: 'qualified', from: { $datetime: '2026-10-01T00:00:00Z' }, limit: 2 } },
        expect: { result: { items: [{ id: 'ref_1', reward_snapshot: { referrer: { amount: '500.00' } } }, { id: 'ref_2' }, { id: 'ref_3' }] } },
      },
    ],
    expect: {
      requests: [
        { method: 'GET', path: '/v1/referrals', query: { program_id: PROGRAM, referee_customer_user_id: 'user-77', status: 'qualified', from: '2026-10-01T00:00:00Z', limit: '2' } },
        { method: 'GET', path: '/v1/referrals', query: { program_id: PROGRAM, referee_customer_user_id: 'user-77', status: 'qualified', from: '2026-10-01T00:00:00Z', limit: '2', starting_after: 'ref_2' } },
      ],
    },
  },
  {
    id: 'referrals.list.lazy',
    description: 'Pages are fetched lazily: taking 1 referral makes 1 request',
    responses: [ok(listOf([referralWire({ id: 'ref_1' }), referralWire({ id: 'ref_2' })], true, 'ref_2'))],
    steps: [{ call: 'referrals.list', args: { params: { referrer_id: REFERRER, to: '2026-10-31T00:00:00Z' }, max_items: 1 }, expect: { result: { items: [{ id: 'ref_1' }] } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/referrals', query: { referrer_id: REFERRER, to: '2026-10-31T00:00:00Z' } }] },
  },
  {
    id: 'referrals.list_page',
    description: 'list_page returns one page with typed referrals',
    responses: [ok(listOf([referralWire({ id: 'ref_1' })], true, 'ref_1'))],
    steps: [{ call: 'referrals.list_page', args: { params: { status: 'qualified', limit: 1 } }, expect: { result: { object: 'list', has_more: true, next_cursor: 'ref_1', data: [{ id: 'ref_1', reward_snapshot: { referrer: { amount: '500.00' } } }] } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/referrals', query: { status: 'qualified', limit: '1' } }] },
  },
  {
    id: 'referrals.qualify',
    description: 'qualify posts the override with action qualify and the reason',
    responses: [ok(referralWire())],
    steps: [{ call: 'referrals.qualify', args: { id: REFERRAL, reason: 'Checked by support' }, expect: { result: { id: REFERRAL, status: 'qualified' } } }],
    expect: { requests: [{ method: 'POST', path: `/v1/referrals/${REFERRAL}/override`, json: { action: 'qualify', reason: 'Checked by support' } }] },
  },
  {
    id: 'referrals.disqualify',
    description: 'disqualify posts the override with action disqualify and the reason',
    responses: [ok(referralWire({ status: 'disqualified', qualified_at: null, disqualified_at: '2026-10-26T12:00:00Z', reason: 'manual', reward_snapshot: undefined }))],
    steps: [{ call: 'referrals.disqualify', args: { id: REFERRAL, reason: 'Same household' }, expect: { result: { status: 'disqualified', reason: 'manual' } } }],
    expect: { requests: [{ method: 'POST', path: `/v1/referrals/${REFERRAL}/override`, json: { action: 'disqualify', reason: 'Same household' } }] },
  },
  {
    id: 'referrals.complete_step',
    description: 'complete_step sends the goal, occurred_at (RFC 3339 UTC), the value as a decimal string and the currency',
    responses: [ok(referralWire())],
    steps: [{ call: 'referrals.complete_step', args: { id: REFERRAL, goal: 'first_order', occurred_at: '2026-10-26T11:00:00Z', value: '1500.50', currency: 'NGN' }, expect: { result: { id: REFERRAL } } }],
    expect: { requests: [{ method: 'POST', path: `/v1/referrals/${REFERRAL}/steps`, json: { goal: 'first_order', occurred_at: '2026-10-26T11:00:00Z', value: '1500.50', currency: 'NGN' } }] },
  },
  {
    id: 'referrals.complete_step.occurred_at_required',
    description: 'occurred_at is required (the API requires it): missing, it is refused locally with invalid_argument and nothing is sent',
    steps: [{ call: 'referrals.complete_step', args: { id: REFERRAL, goal: 'first_order' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'occurred_at', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'referrals.complete_step.occurred_at',
    description: 'An explicit occurred_at is formatted as RFC 3339 UTC',
    responses: [ok(referralWire())],
    steps: [{ call: 'referrals.complete_step', args: { id: REFERRAL, goal: 'first_order', occurred_at: { $datetime: '2026-10-25T08:15:00Z' } } }],
    expect: { requests: [{ method: 'POST', path: `/v1/referrals/${REFERRAL}/steps`, json: { goal: 'first_order', occurred_at: '2026-10-25T08:15:00Z' } }] },
  },
  {
    id: 'referrals.complete_step.invalid_value',
    description: 'A negative value is refused locally (invalid_value, SPEC 8)',
    steps: [{ call: 'referrals.complete_step', args: { id: REFERRAL, goal: 'first_order', occurred_at: '2026-10-26T11:00:00Z', value: '-5' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_value', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'referrals.import_referrers.batches',
    description: 'import_referrers splits rows into batches of 1000, one request each with its own idempotency key, and returns the jobs in order',
    responses: [ok(jobWire({ total: 1000 }), 202), ok(jobWire({ id: 'job_2', total: 1 }), 202)],
    steps: [
      {
        call: 'referrals.import_referrers',
        args: { program_id: PROGRAM, rows: Array.from({ length: 1001 }, (_, i) => (i === 0 ? { customer_id: 'u-0', external_code: 'OLD-0', display_name: 'Ada' } : { customer_id: `u-${i}` })) },
        expect: { result: [{ id: JOB, object: 'job', total: 1000 }, { id: 'job_2', total: 1 }] },
      },
    ],
    expect: {
      requests: [
        { method: 'POST', path: `${RFP}/referrers/import`, json: { referrers: Array.from({ length: 1000 }, (_, i) => (i === 0 ? { customer_user_id: 'u-0', external_code: 'OLD-0', display_name: 'Ada' } : { customer_user_id: `u-${i}` })) } },
        { method: 'POST', path: `${RFP}/referrers/import`, json: { referrers: [{ customer_user_id: 'u-1000' }] }, idempotency_key_differs_from: 0 },
      ],
    },
  },
  {
    id: 'referrals.import_referrers.empty',
    description: 'An empty list sends nothing and returns no jobs',
    steps: [{ call: 'referrals.import_referrers', args: { program_id: PROGRAM, rows: [] }, expect: { result: [] } }],
    expect: { requests: [] },
  },
  {
    id: 'referrals.block_referrer',
    description: 'block_referrer posts the reason; without one the body is an empty object',
    responses: [ok(referrerWire({ status: 'blocked', blocked_reason: 'Fake installs', blocked_at: '2026-10-26T12:00:00Z' })), ok(referrerWire({ status: 'blocked' }))],
    steps: [
      { call: 'referrals.block_referrer', args: { id: REFERRER, reason: 'Fake installs' }, expect: { result: { status: 'blocked', blocked_reason: 'Fake installs' } } },
      { call: 'referrals.block_referrer', args: { id: REFERRER }, expect: { result: { status: 'blocked' } } },
    ],
    expect: {
      requests: [
        { method: 'POST', path: `/v1/referrers/${REFERRER}/block`, json: { reason: 'Fake installs' } },
        { method: 'POST', path: `/v1/referrers/${REFERRER}/block`, json: {} },
      ],
    },
  },
  {
    id: 'referrals.unblock_referrer',
    description: 'unblock_referrer posts without a body',
    responses: [ok(referrerWire())],
    steps: [{ call: 'referrals.unblock_referrer', args: { id: REFERRER }, expect: { result: { status: 'active' } } }],
    expect: { requests: [{ method: 'POST', path: `/v1/referrers/${REFERRER}/unblock`, no_body: true }] },
  },
  {
    id: 'referrals.update_referrer',
    description: 'update_referrer patches display_name and attributes (a free-form map)',
    responses: [ok(referrerWire({ display_name: 'Ada O.', attributes: { tier: 'platinum', city: 'Lagos' } }))],
    steps: [{ call: 'referrals.update_referrer', args: { id: REFERRER, display_name: 'Ada O.', attributes: { tier: 'platinum', city: 'Lagos' } }, expect: { result: { display_name: 'Ada O.', attributes: { tier: 'platinum', city: 'Lagos' } } } }],
    expect: { requests: [{ method: 'PATCH', path: `/v1/referrers/${REFERRER}`, json: { display_name: 'Ada O.', attributes: { tier: 'platinum', city: 'Lagos' } } }] },
  },
  {
    id: 'referrals.update_referrer.external_code',
    description: 'update_referrer sends external_code (the extra code from an older system); the Clikgate code stays',
    responses: [ok(referrerWire({ external_code: 'ADA-NEW' }))],
    steps: [{ call: 'referrals.update_referrer', args: { id: REFERRER, external_code: 'ADA-NEW' }, expect: { result: { code: 'ADA42', external_code: 'ADA-NEW' } } }],
    expect: { requests: [{ method: 'PATCH', path: `/v1/referrers/${REFERRER}`, json: { external_code: 'ADA-NEW' } }] },
  },
  {
    id: 'referrals.retry_reuses_key',
    description: 'Writes use the shared retry and idempotency rules: a 503 is retried with the same key',
    responses: [srv(), ok(referrerWire(), 201)],
    steps: [{ call: 'referrals.get_or_create_referrer', args: { program_id: PROGRAM, customer_id: 'user-42' }, expect: { result: { created: true } } }],
    expect: {
      sleeps_ms: [250],
      requests: [
        { method: 'POST', path: `${RFP}/referrers`, json: { customer_user_id: 'user-42' } },
        { method: 'POST', path: `${RFP}/referrers`, idempotency_key_same_as: 0 },
      ],
    },
  },
  {
    id: 'referrals.pause_program',
    description: 'pause_program posts without a body and returns the paused programme',
    responses: [ok(programWire({ status: 'paused' }))],
    steps: [{ call: 'referrals.pause_program', args: { id: PROGRAM }, expect: { result: { id: PROGRAM, object: 'referral_program', status: 'paused' } } }],
    expect: { requests: [{ method: 'POST', path: `${RFP}/pause`, no_body: true }] },
  },
  {
    id: 'referrals.resume_program',
    description: 'resume_program posts without a body and returns the active programme',
    responses: [ok(programWire())],
    steps: [{ call: 'referrals.resume_program', args: { id: PROGRAM }, expect: { result: { status: 'active' } } }],
    expect: { requests: [{ method: 'POST', path: `${RFP}/resume`, no_body: true }] },
  },
  {
    id: 'referrals.archive_program',
    description: 'archive_program is the API\'s DELETE (a programme is never deleted) and returns the archived programme, reward with amounts',
    responses: [ok(programWire({ status: 'archived', archived_at: '2026-11-24T10:00:00Z' }))],
    steps: [
      {
        call: 'referrals.archive_program',
        args: { id: PROGRAM },
        expect: { result: { id: PROGRAM, status: 'archived', archived_at: '2026-11-24T10:00:00Z', is_default: false, default_for_app_id: null, locked: false, has_referrers: true, reward: REWARD_TYPED } },
      },
    ],
    expect: { requests: [{ method: 'DELETE', path: RFP, query: {}, no_body: true }] },
  },
  {
    id: 'referrals.archive_program.default_program',
    description: 'The default programme cannot be archived: 409 default_program is a ConflictError, never retried',
    client: { max_retries: 3 },
    responses: [err(409, 'conflict', 'default_program', 'This is your default programme. Make another programme the default first, or pause it to stop new referrals.', 'id')],
    steps: [{ call: 'referrals.archive_program', args: { id: PROGRAM_DEFAULT }, expect: { error: { class: 'ConflictError', code: 'default_program', param: 'id', http_status: 409 } } }],
    expect: { requests: [{ method: 'DELETE', path: `/v1/referral-programs/${PROGRAM_DEFAULT}` }] },
  },
  {
    id: 'referrals.archive_program.owner_or_admin_required',
    description: '403 owner_or_admin_required is a PermissionError',
    responses: [err(403, 'permission', 'owner_or_admin_required', 'Only Owners and Admins can archive a referral programme.')],
    steps: [{ call: 'referrals.archive_program', args: { id: PROGRAM }, expect: { error: { class: 'PermissionError', code: 'owner_or_admin_required', http_status: 403 } } }],
    expect: { requests: [{ method: 'DELETE', path: RFP }] },
  },
  {
    id: 'referrals.archive_program.empty_id',
    description: 'An empty programme ID is refused locally with invalid_argument',
    steps: [{ call: 'referrals.archive_program', args: { id: '' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'program_id', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'referrals.restore_program',
    description: 'restore_program posts without a body; the programme comes back paused and not the default',
    responses: [ok(programWire({ status: 'paused', archived_at: null }))],
    steps: [{ call: 'referrals.restore_program', args: { id: PROGRAM }, expect: { result: { status: 'paused', archived_at: null, is_default: false } } }],
    expect: { requests: [{ method: 'POST', path: `${RFP}/restore`, no_body: true }] },
  },
  {
    id: 'referrals.make_default_program',
    description: 'make_default_program without app_id sends {} and returns the organisation default (qualification may be null: not set)',
    responses: [ok(programWire({ is_default: true, qualification: null, reward: undefined }))],
    steps: [{ call: 'referrals.make_default_program', args: { id: PROGRAM }, expect: { result: { id: PROGRAM, is_default: true, qualification: null, reward: { $absent: true } } } }],
    expect: { requests: [{ method: 'POST', path: `${RFP}/make-default`, json: {} }] },
  },
  {
    id: 'referrals.make_default_program.no_destination_yet',
    description: 'A default programme without a website or app has has_destination false (its links answer no_destination)',
    responses: [ok(programWire({ id: PROGRAM_DEFAULT, is_default: true, has_destination: false, app_ids: [], qualification: null }))],
    steps: [{ call: 'referrals.make_default_program', args: { id: PROGRAM_DEFAULT }, expect: { result: { is_default: true, has_destination: false, app_ids: [] } } }],
    expect: { requests: [{ method: 'POST', path: `/v1/referral-programs/${PROGRAM_DEFAULT}/make-default`, json: {} }] },
  },
  {
    id: 'referrals.make_default_program.app_id',
    description: 'make_default_program with app_id makes the programme that app\'s own default',
    responses: [ok(programWire({ default_for_app_id: APP_ID }))],
    steps: [{ call: 'referrals.make_default_program', args: { id: PROGRAM, app_id: APP_ID }, expect: { result: { is_default: false, default_for_app_id: APP_ID } } }],
    expect: { requests: [{ method: 'POST', path: `${RFP}/make-default`, json: { app_id: APP_ID } }] },
  },
  {
    id: 'referrals.make_default_program.program_archived',
    description: 'An archived programme cannot be made the default: 409 program_archived',
    responses: [err(409, 'conflict', 'program_archived', 'Restore this referral program before making it the default.')],
    steps: [{ call: 'referrals.make_default_program', args: { id: PROGRAM }, expect: { error: { class: 'ConflictError', code: 'program_archived', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: `${RFP}/make-default` }] },
  },
  {
    id: 'referrals.qualify.qualification_not_set',
    description: 'A referral of a programme without a qualification rule cannot be qualified: 409 qualification_not_set',
    responses: [err(409, 'conflict', 'qualification_not_set', 'Choose a qualification rule first.')],
    steps: [{ call: 'referrals.qualify', args: { id: REFERRAL, reason: 'Checked by support' }, expect: { error: { class: 'ConflictError', code: 'qualification_not_set', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: `/v1/referrals/${REFERRAL}/override`, json: { action: 'qualify', reason: 'Checked by support' } }] },
  },
  {
    id: 'referrals.get.already_referred',
    description: 'A referral credited in another programme first has status already_referred with winning_referral_id and winning_program_id',
    responses: [ok(referralWire({ id: ALREADY_REFERRED, program_id: PROGRAM_DEFAULT, status: 'already_referred', reason: 'already_referred', qualified_at: null, current_step: 0, steps_completed: [], reward_snapshot: undefined, winning_referral_id: REFERRAL, winning_program_id: PROGRAM }))],
    steps: [{ call: 'referrals.get', args: { id: ALREADY_REFERRED }, expect: { result: { id: ALREADY_REFERRED, status: 'already_referred', reason: 'already_referred', winning_referral_id: REFERRAL, winning_program_id: PROGRAM, reward_snapshot: { $absent: true } } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/referrals/${ALREADY_REFERRED}` }] },
  },
  {
    id: 'referrals.compat.unknown_fields_kept',
    description: 'Unknown referrer and referral fields are kept (forward compatibility)',
    responses: [ok(referrerWire({ future_field: { a: 1 } }))],
    steps: [{ call: 'referrals.get_referrer', args: { id: REFERRER }, expect: { result: { future_field: { a: 1 } } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/referrers/${REFERRER}` }] },
  },
]);

add('privacy', 'Privacy requests: create and fetch (SPEC 30)', [
  {
    id: 'privacy.create_request',
    description: 'create_request posts type, subject_type and subject_id; 202 returns the request',
    responses: [ok(privacyWire(), 202)],
    steps: [{ call: 'privacy.create_request', args: { type: 'erasure', subject_type: 'customer_user', subject_id: 'user-42' }, expect: { result: { id: PRIVACY, object: 'privacy_request', status: 'pending', result: null } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/privacy/requests', query: {}, json: { type: 'erasure', subject_type: 'customer_user', subject_id: 'user-42' } }] },
  },
  {
    id: 'privacy.create_request.app_id',
    description: 'app_id is sent when given',
    responses: [ok(privacyWire({ type: 'export', subject_type: 'installation', app_id: APP_ID }), 202)],
    steps: [{ call: 'privacy.create_request', args: { type: 'export', subject_type: 'installation', subject_id: INSTALLATION_ID, app_id: APP_ID }, expect: { result: { type: 'export', app_id: APP_ID } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/privacy/requests', json: { type: 'export', subject_type: 'installation', subject_id: INSTALLATION_ID, app_id: APP_ID } }] },
  },
  {
    id: 'privacy.get_request.export',
    description: 'get_request returns the request; a completed export carries its download link',
    responses: [ok(privacyWire({ type: 'export', status: 'completed', result: { download_url: 'https://api.clikgate.com/v1/exports/download?key=p', expires_at: 1793520000, installs: 2, goal_name_events: 5 }, completed_at: '2026-10-26T12:05:00Z' }))],
    steps: [{ call: 'privacy.get_request', args: { id: PRIVACY }, expect: { result: { status: 'completed', result: { download_url: { $any: true }, installs: 2 } } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/privacy/requests/${PRIVACY}`, query: {}, no_body: true }] },
  },
  {
    id: 'privacy.get_request.not_found',
    description: 'get_request maps 404 to NotFoundError',
    client: { max_retries: 0 },
    responses: [err(404, 'not_found', 'resource_missing', 'No such privacy request.', 'request_id')],
    steps: [{ call: 'privacy.get_request', args: { id: PRIVACY }, expect: { error: { class: 'NotFoundError', http_status: 404 } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/privacy/requests/${PRIVACY}` }] },
  },
]);

add('people_installs_codes', 'People lookups and labels, installs by customer or installation, code redemption (SPEC 31)', [
  {
    id: 'people.get',
    description: 'people.get fetches a person',
    responses: [ok(personWire())],
    steps: [{ call: 'people.get', args: { id: PERSON }, expect: { result: { id: PERSON, label: 'Ada (VIP)', customer_user_id: 'user-42', links: [{ kind: 'installation' }] } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/people/${PERSON}`, query: {}, no_body: true }] },
  },
  {
    id: 'people.set_label',
    description: 'people.set_label patches the label',
    responses: [ok(personWire({ label: 'Ada' }))],
    steps: [{ call: 'people.set_label', args: { id: PERSON, label: 'Ada' }, expect: { result: { label: 'Ada' } } }],
    expect: { requests: [{ method: 'PATCH', path: `/v1/people/${PERSON}`, json: { label: 'Ada' } }] },
  },
  {
    id: 'people.search.paginates',
    description: 'people.search posts the text in the body and follows next_cursor with cursor',
    responses: [
      ok({ object: 'list', data: [personSummaryWire('per_1'), personSummaryWire('per_2')], has_more: true, next_cursor: 'cur_2' }),
      ok({ object: 'list', data: [personSummaryWire('per_3')], has_more: false, next_cursor: null }),
    ],
    steps: [{ call: 'people.search', args: { q: 'Ada' }, expect: { result: { items: [{ id: 'per_1', goal_value_minor: { NGN: 750000 } }, { id: 'per_2' }, { id: 'per_3' }] } } }],
    expect: {
      requests: [
        { method: 'POST', path: '/v1/people/search', query: {}, json: { q: 'Ada' } },
        { method: 'POST', path: '/v1/people/search', json: { q: 'Ada', cursor: 'cur_2' }, idempotency_key_differs_from: 0 },
      ],
    },
  },
  {
    id: 'people.search.lazy',
    description: 'people.search is lazy: taking 1 person makes 1 request',
    responses: [ok({ object: 'list', data: [personSummaryWire('per_1'), personSummaryWire('per_2')], has_more: true, next_cursor: 'cur_2' })],
    steps: [{ call: 'people.search', args: { q: 'Ada', max_items: 1 }, expect: { result: { items: [{ id: 'per_1' }] } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/people/search', json: { q: 'Ada' } }] },
  },
  {
    id: 'people.search_page',
    description: 'people.search_page returns one page; limit and cursor are sent when given',
    responses: [ok({ object: 'list', data: [personSummaryWire('per_9')], has_more: false, next_cursor: null })],
    steps: [{ call: 'people.search_page', args: { q: 'Ada', cursor: 'cur_9', limit: 10 }, expect: { result: { has_more: false, next_cursor: null, data: [{ id: 'per_9' }] } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/people/search', json: { q: 'Ada', cursor: 'cur_9', limit: 10 } }] },
  },
  {
    id: 'installs.get_by_customer',
    description: 'installs.get_by_customer uses the by-customer-user route with app_id in the query',
    responses: [ok(installWire())],
    steps: [{ call: 'installs.get_by_customer', args: { customer_id: 'user 42', app_id: APP_ID }, expect: { result: { id: INSTALL, object: 'install', customer_user_id: 'user-42', person: { id: PERSON } } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/installs/by-customer-user/user%2042', query: { app_id: APP_ID } }] },
  },
  {
    id: 'installs.get_by_installation',
    description: 'installs.get_by_installation uses the by-installation route; without app_id the query is empty and the API decides',
    responses: [ok(installWire()), err(422, 'invalid_request', 'validation_error', 'app_id is required.', 'app_id')],
    client: { max_retries: 0 },
    steps: [
      { call: 'installs.get_by_installation', args: { installation_id: INSTALLATION_ID, app_id: APP_ID }, expect: { result: { installation_id: INSTALLATION_ID } } },
      { call: 'installs.get_by_installation', args: { installation_id: INSTALLATION_ID }, expect: { error: { class: 'InvalidRequestError', code: 'validation_error', param: 'app_id', http_status: 422 } } },
    ],
    expect: {
      requests: [
        { method: 'GET', path: `/v1/installs/by-installation/${INSTALLATION_ID}`, query: { app_id: APP_ID } },
        { method: 'GET', path: `/v1/installs/by-installation/${INSTALLATION_ID}`, query: {} },
      ],
    },
  },
  {
    id: 'installs.not_found',
    description: 'installs lookups map 404 to NotFoundError',
    client: { max_retries: 0 },
    responses: [err(404, 'not_found', 'resource_missing', 'No such install.', 'customer_user_id')],
    steps: [{ call: 'installs.get_by_customer', args: { customer_id: 'user-404', app_id: APP_ID }, expect: { error: { class: 'NotFoundError', http_status: 404 } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/installs/by-customer-user/user-404' }] },
  },
  {
    id: 'codes.redeem',
    description: 'codes.redeem posts the redemption; the answer carries the typed referral',
    responses: [ok(redemptionWire(), 201)],
    steps: [
      {
        call: 'codes.redeem',
        args: { external_id: 'POS-991', code: 'ADA42', channel: 'pos', app_id: APP_ID, occurred_at: { $datetime: '2026-10-26T11:30:00Z' }, metadata: { till: 4 } },
        expect: { result: { object: 'code_redemption', offline_touch_id: 'oft_01JCK8Z9V7Q4M2N6P8R0S2T4OT', code: { code: 'ADA42', kind: 'referral' }, referral: { id: REFERRAL, status: 'installed' }, linked: true, referral_error: null } },
      },
    ],
    expect: { requests: [{ method: 'POST', path: '/v1/codes/redeem', json: { external_id: 'POS-991', code: 'ADA42', channel: 'pos', app_id: APP_ID, occurred_at: '2026-10-26T11:30:00Z', metadata: { till: 4 } } }] },
  },
  {
    id: 'codes.redeem.subject_agent_location',
    description: 'codes.redeem sends subject, agent_id and location when given (subject and location as given)',
    responses: [ok(redemptionWire(), 201)],
    steps: [
      {
        call: 'codes.redeem',
        args: { external_id: 'AGT-17', code: 'ADA42', channel: 'agent', subject: { type: 'customer_user', id: 'user-77' }, agent_id: 'agent-9', location: { country: 'NG', city: 'Lagos', store_id: 'ikeja-2' } },
        expect: { result: { linked: true } },
      },
    ],
    expect: { requests: [{ method: 'POST', path: '/v1/codes/redeem', json: { external_id: 'AGT-17', code: 'ADA42', channel: 'agent', subject: { type: 'customer_user', id: 'user-77' }, agent_id: 'agent-9', location: { country: 'NG', city: 'Lagos', store_id: 'ikeja-2' } } }] },
  },
  {
    id: 'codes.redeem.referral_error',
    description: 'A referral code that did not create a referral answers referral null and referral_error',
    responses: [ok(redemptionWire({ referral: null, linked: false, referral_error: { code: 'already_referred', message: 'Already referred.' } }), 201)],
    steps: [{ call: 'codes.redeem', args: { external_id: 'POS-992', code: 'ADA42', channel: 'agent' }, expect: { result: { referral: null, linked: false, referral_error: { code: 'already_referred' } } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/codes/redeem', json: { external_id: 'POS-992', code: 'ADA42', channel: 'agent' } }] },
  },
]);

add('links_more', 'Links: archive, pause, resume, fetch by reference, the full link model (SPEC 29)', [
  {
    id: 'links.archive',
    description: 'archive deletes the link and returns it archived',
    responses: [ok(link({ status: 'archived' }))],
    steps: [{ call: 'links.archive', args: { id: LINK }, expect: { result: { id: LINK, status: 'archived' } } }],
    expect: { requests: [{ method: 'DELETE', path: `/v1/links/${LINK}`, query: {}, no_body: true }] },
  },
  {
    id: 'links.pause',
    description: 'pause posts without a body and returns the paused link',
    responses: [ok(link({ status: 'paused' }))],
    steps: [{ call: 'links.pause', args: { id: LINK }, expect: { result: { status: 'paused' } } }],
    expect: { requests: [{ method: 'POST', path: `/v1/links/${LINK}/pause`, no_body: true }] },
  },
  {
    id: 'links.resume',
    description: 'resume posts without a body and returns the active link',
    responses: [ok(link({ status: 'active' }))],
    steps: [{ call: 'links.resume', args: { id: LINK }, expect: { result: { status: 'active' } } }],
    expect: { requests: [{ method: 'POST', path: `/v1/links/${LINK}/resume`, no_body: true }] },
  },
  {
    id: 'links.get_by_reference',
    description: 'get_by_reference fetches a link by your external reference; the path is percent-encoded',
    responses: [ok(link({ external_reference: 'order 1001/a' }))],
    steps: [{ call: 'links.get_by_reference', args: { reference: 'order 1001/a' }, expect: { result: { external_reference: 'order 1001/a' } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/links/by-reference/order%201001%2Fa', no_body: true }] },
  },
  {
    id: 'links.get_by_reference.not_found',
    description: 'get_by_reference maps 404 to NotFoundError',
    client: { max_retries: 0 },
    responses: [err(404, 'not_found', 'resource_missing', 'No such link.', 'external_reference')],
    steps: [{ call: 'links.get_by_reference', args: { reference: 'missing' }, expect: { error: { class: 'NotFoundError', http_status: 404 } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/links/by-reference/missing' }] },
  },
  {
    id: 'links.get.full_model',
    description: 'Every link field is returned, including the ones added to the typed model',
    responses: [
      ok(
        link({
          urls: [{ domain: 'dev.ciz.to', url: 'https://dev.ciz.to/spring', role: 'primary' }],
          kind: 'standard',
          app_ids: [APP_ID],
          deep_link_path: '/products/42',
          deep_link_data: { product_id: 42 },
          external_reference: 'order-1001',
          campaign_id: null,
          attribution_window_days: 7,
          click_id_param: 'cgid',
          locked: false,
          locked_by: null,
          locked_at: null,
        }),
      ),
    ],
    steps: [{ call: 'links.get', args: { id: LINK }, expect: { result: { urls: [{ role: 'primary' }], kind: 'standard', deep_link_data: { product_id: 42 }, external_reference: 'order-1001', attribution_window_days: 7 } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/links/${LINK}` }] },
  },
]);

// Customers and segments (SPEC 34)
const CTM = 'ctm_01JCK8Z9V7Q4M2N6P8R0S2T4CT';
const SEG = 'seg_01JCK8Z9V7Q4M2N6P8R0S2T4SG';
const SEG2 = 'seg_01JCK8Z9V7Q4M2N6P8R0S2T4S2';
const CTD = 'ctd_01JCK8Z9V7Q4M2N6P8R0S2T4CD';
const VIEW = 'ctv_01JCK8Z9V7Q4M2N6P8R0S2T4VW';
const CUSTOMER_ID = 'CUS-1042';
const customerWire = (over = {}) => ({
  object: 'customer',
  id: CTM,
  customer_id: CUSTOMER_ID,
  customer_id_verified: true,
  first_arrived_from: { channel: 'instagram', campaign_id: 'cmp_01JCK8Z9V7Q4M2N6P8R0S2T4CP', link_id: LINK, partner_id: null },
  referred: false,
  referred_by: null,
  first_seen_at: '2026-09-02T08:15:00Z',
  identified_at: '2026-09-02T08:20:00Z',
  app_installed: true,
  app_platform: 'android',
  app_language: 'yo-NG',
  country: 'NG',
  confirmed_payments: 3,
  paid_so_far: { amount_minor: 4500000, currency: 'NGN' },
  paid_by_currency: { NGN: 4500000 },
  first_payment_at: '2026-09-03T10:00:00Z',
  last_payment_at: '2026-10-20T19:30:00Z',
  average_payment_minor: 1500000,
  goals_reached: 7,
  friends_referred: 1,
  friends_referred_paid: 0,
  inapp_seen: 4,
  inapp_tapped: 1,
  last_activity: { type: 'payment', at: '2026-10-20T19:30:00Z', goal_key: null, link_id: null, message_id: null, platform: 'android' },
  status: { key: 'repeat', name: 'Repeat customer', changed_at: '2026-09-15T12:00:00Z' },
  segments: [{ id: SEG, name: 'Paid more than three times' }],
  attributes: { plan: 'gold', orders_this_year: 3 },
  livemode: false,
  ...over,
});
const customerRow = (n, over = {}) => customerWire({ id: `ctm_${n}`, customer_id: `CUS-${n}`, segments: null, attributes: null, ...over });
const timelineWire = (over = {}) => ({
  object: 'customer_timeline',
  customer: CTM,
  identified_at: '2026-09-02T08:20:00Z',
  first_payment_at: '2026-09-03T10:00:00Z',
  data: [
    { type: 'payment', occurred_at: '2026-10-20T19:30:00Z', day: '2026-10-20', source: 'payment_provider', before_sign_up: false, after_first_payment: true, details: { amount_minor: 1500000, currency: 'NGN', goal_event_id: 'gev_1' } },
    { type: 'click', occurred_at: '2026-09-02T08:15:00Z', day: '2026-09-02', source: 'web', before_sign_up: true, after_first_payment: false, details: { link_id: LINK, channel: 'instagram' } },
  ],
  has_more: true,
  next_cursor: '2026-09-02T08:15:00Z',
  livemode: false,
  ...over,
});
const deletionWire = (over = {}) => ({
  object: 'customer_deletion',
  id: CTD,
  status: 'done',
  requested_at: '2026-10-26T12:00:00Z',
  due_by: '2026-10-26T12:05:00Z',
  completed_at: '2026-10-26T12:00:01Z',
  backups_clear_by: '2027-01-24T12:00:00Z',
  removed: { trail_events: 14, attributes: 2, segment_memberships: 1 },
  livemode: false,
  ...over,
});
const RULES = {
  match: 'all',
  conditions: [
    { type: 'status', values: ['first_time_buyer'] },
    { type: 'group', match: 'any', conditions: [{ type: 'goal', goal_key: 'added_to_cart', when: { type: 'last_days', days: 30 }, how_often: { op: 'at_least', count: 2 } }, { type: 'paid_so_far', op: 'gte', amount_minor: 5000000 }] },
  ],
};
const segmentWire = (over = {}) => ({
  object: 'segment',
  id: SEG,
  name: 'Ready to buy again',
  description: 'First-time buyers who keep adding to cart',
  rules: RULES,
  ready_made: null,
  time_based: true,
  size: 1204,
  size_text: '1,204 customers now',
  size_updated_at: '2026-10-26T11:59:00Z',
  last_recount_at: '2026-10-26T01:50:00Z',
  created_at: '2026-10-01T09:00:00Z',
  updated_at: '2026-10-20T09:00:00Z',
  livemode: false,
  ...over,
});
const memberWire = (n) => ({ object: 'segment_member', customer: `ctm_${n}`, customer_id: `CUS-${n}`, joined_at: '2026-10-25T09:00:00Z', livemode: false });
const summaryWire = {
  object: 'segment_page',
  segment: segmentWire({ size: 3, size_text: '3 customers now' }),
  size_history: [{ day: '2026-10-24', size: 3 }, { day: '2026-10-25', size: 12 }],
  last_7_days: { joined: 14, left: 2, withheld: [] },
  last_30_days: { joined: 40, left: 0, withheld: [] },
  sample: [{ customer: CTM, customer_id: CUSTOMER_ID }],
  where_used: { inapp_messages: [{ id: 'iam_01JCK8Z9V7Q4M2N6P8R0S2T4IM', name: 'Come back offer', as: 'audience' }], segments: [], export_schedules: [], webhook_endpoints: 1 },
  livemode: false,
};
const LOOKUP = { method: 'POST', path: '/v1/customers/lookup', query: {} };
const SEARCH = { method: 'POST', path: '/v1/customers/search', query: {} };
const noId = (call, args, param) => ({
  id: `${call}.empty_${param}`,
  description: `${call}: an empty ${param} is refused locally with invalid_argument (param ${param}); nothing is sent`,
  steps: [{ call, args, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param, http_status: null } } }],
  expect: { requests: [] },
});

add('customers_segments', 'Customer Trail and segments: look up, list, timeline, attributes, deletion, segments and members (SPEC 34)', [
  {
    id: 'customers.get',
    description: 'customers.get posts the customer ID in the body to /v1/customers/lookup (never in the URL) and returns the customer',
    responses: [ok(customerWire())],
    steps: [
      {
        call: 'customers.get',
        args: { customer_id: CUSTOMER_ID },
        expect: { result: { object: 'customer', id: CTM, customer_id: CUSTOMER_ID, status: { key: 'repeat', name: 'Repeat customer' }, paid_so_far: { amount_minor: 4500000, currency: 'NGN' }, first_arrived_from: { channel: 'instagram' }, segments: [{ id: SEG }], attributes: { plan: 'gold' } } },
      },
    ],
    expect: { requests: [{ ...LOOKUP, json: { customer_id: CUSTOMER_ID } }], logs_exclude: [CUSTOMER_ID] },
  },
  {
    id: 'customers.get.not_found',
    description: 'A customer ID nobody identified is a NotFoundError (customer_not_found); the SDK never adds the ID to the message or the logs',
    client: { max_retries: 0 },
    responses: [err(404, 'not_found', 'customer_not_found', 'No customer with this customer ID.', 'customer_id')],
    steps: [{ call: 'customers.get', args: { customer_id: 'CUS-404-ZZ' }, expect: { error: { class: 'NotFoundError', code: 'customer_not_found', http_status: 404, message_excludes: ['CUS-404-ZZ'] } } }],
    expect: { requests: [{ ...LOOKUP, json: { customer_id: 'CUS-404-ZZ' } }], logs_exclude: ['CUS-404-ZZ'] },
  },
  {
    id: 'customers.get.unavailable',
    description: 'The Customer Trail turned off for the organisation is a PermissionError (customer_trail_unavailable)',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'customer_trail_unavailable', 'The Customer Trail is not turned on for this organisation.')],
    steps: [{ call: 'customers.get', args: { customer_id: CUSTOMER_ID }, expect: { error: { class: 'PermissionError', code: 'customer_trail_unavailable', http_status: 403, message_excludes: [CUSTOMER_ID] } } }],
    expect: { requests: [{ ...LOOKUP }] },
  },
  {
    id: 'customers.get.unknown_fields_kept',
    description: 'Unknown customer fields are kept (forward compatibility)',
    responses: [ok(customerWire({ future_field: { a: 1 } }))],
    steps: [{ call: 'customers.get', args: { customer_id: CUSTOMER_ID }, expect: { result: { future_field: { a: 1 } } } }],
    expect: { requests: [{ ...LOOKUP }] },
  },
  noId('customers.get', { customer_id: '' }, 'customer_id'),
  {
    id: 'customers.list.paginates',
    description: 'customers.list posts the filters and follows next_cursor with the body cursor, keeping the other fields; each page has its own idempotency key',
    responses: [
      ok({ object: 'list', data: [customerRow(1), customerRow(2)], has_more: true, next_cursor: 'cur_2', columns: ['customer_id', 'status'], private_mode: false }),
      ok({ object: 'list', data: [customerRow(3)], has_more: false, next_cursor: null, columns: ['customer_id', 'status'], private_mode: false }),
    ],
    steps: [
      {
        call: 'customers.list',
        args: { params: { filters: { status: ['repeat', 'first_time_buyer'], first_seen_from: '2026-09-01', paid_min_minor: 100000, app_installed: true }, limit: 2 } },
        expect: { result: { items: [{ id: 'ctm_1', customer_id: 'CUS-1' }, { id: 'ctm_2' }, { id: 'ctm_3' }] } },
      },
    ],
    expect: {
      requests: [
        { ...SEARCH, json: { filters: { status: ['repeat', 'first_time_buyer'], first_seen_from: '2026-09-01', paid_min_minor: 100000, app_installed: true }, limit: 2 } },
        { ...SEARCH, json: { filters: { status: ['repeat', 'first_time_buyer'], first_seen_from: '2026-09-01', paid_min_minor: 100000, app_installed: true }, limit: 2, cursor: 'cur_2' }, idempotency_key_differs_from: 0 },
      ],
    },
  },
  {
    id: 'customers.list.lazy',
    description: 'customers.list is lazy: taking 1 customer makes 1 request; with no params the body is {}',
    responses: [ok({ object: 'list', data: [customerRow(1), customerRow(2)], has_more: true, next_cursor: 'cur_2', columns: ['customer_id'], private_mode: false })],
    steps: [{ call: 'customers.list', args: { max_items: 1 }, expect: { result: { items: [{ id: 'ctm_1' }] } } }],
    expect: { requests: [{ ...SEARCH, json: {} }] },
  },
  {
    id: 'customers.list_page',
    description: 'customers.list_page returns one page with columns and private_mode; customer_id (exact match), view_id, sort, limit and cursor are sent in the body',
    responses: [ok({ object: 'list', data: [customerWire({ segments: null, attributes: null })], has_more: false, next_cursor: null, columns: ['customer_id', 'first_arrived_from', 'status'], private_mode: false })],
    steps: [
      {
        call: 'customers.list_page',
        args: { params: { customer_id: CUSTOMER_ID, view_id: VIEW, sort: '-paid_minor', limit: 10, cursor: 'cur_9' } },
        expect: { result: { object: 'list', has_more: false, next_cursor: null, columns: ['customer_id', 'first_arrived_from', 'status'], private_mode: false, data: [{ id: CTM, customer_id: CUSTOMER_ID }] } },
      },
    ],
    expect: { requests: [{ ...SEARCH, json: { customer_id: CUSTOMER_ID, view_id: VIEW, sort: '-paid_minor', limit: 10, cursor: 'cur_9' } }], logs_exclude: [CUSTOMER_ID] },
  },
  {
    id: 'customers.list_page.private_mode',
    description: 'Searching by customer ID in private mode is an InvalidRequestError (private_mode)',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'private_mode', 'Private mode keeps visitors only: search by customer ID is off.', 'customer_id')],
    steps: [{ call: 'customers.list_page', args: { params: { customer_id: CUSTOMER_ID } }, expect: { error: { class: 'InvalidRequestError', code: 'private_mode', http_status: 422, message_excludes: [CUSTOMER_ID] } } }],
    expect: { requests: [{ ...SEARCH, json: { customer_id: CUSTOMER_ID } }] },
  },
  {
    id: 'customers.timeline',
    description: 'customers.timeline posts the customer ID, before (formatted as RFC 3339 UTC) and limit; one page, newest first',
    responses: [ok(timelineWire())],
    steps: [
      {
        call: 'customers.timeline',
        args: { customer_id: CUSTOMER_ID, before: { $datetime: '2026-10-26T11:00:00Z' }, limit: 50 },
        expect: { result: { object: 'customer_timeline', customer: CTM, first_payment_at: '2026-09-03T10:00:00Z', has_more: true, next_cursor: '2026-09-02T08:15:00Z', data: [{ type: 'payment', source: 'payment_provider', after_first_payment: true, details: { amount_minor: 1500000 } }, { type: 'click', before_sign_up: true }] } },
      },
    ],
    expect: { requests: [{ method: 'POST', path: '/v1/customers/timeline', query: {}, json: { customer_id: CUSTOMER_ID, before: '2026-10-26T11:00:00Z', limit: 50 } }], logs_exclude: [CUSTOMER_ID] },
  },
  {
    id: 'customers.timeline.next_page',
    description: 'The next page passes the previous next_cursor as before (a string is sent unchanged); unset fields are omitted',
    responses: [ok(timelineWire({ data: [], has_more: false, next_cursor: null })), ok(timelineWire({ has_more: false, next_cursor: null }))],
    steps: [
      { call: 'customers.timeline', args: { customer_id: CUSTOMER_ID, before: '2026-09-02T08:15:00Z' }, expect: { result: { data: [], has_more: false, next_cursor: null } } },
      { call: 'customers.timeline', args: { customer_id: CUSTOMER_ID }, expect: { result: { has_more: false } } },
    ],
    expect: {
      requests: [
        { method: 'POST', path: '/v1/customers/timeline', json: { customer_id: CUSTOMER_ID, before: '2026-09-02T08:15:00Z' } },
        { method: 'POST', path: '/v1/customers/timeline', json: { customer_id: CUSTOMER_ID } },
      ],
    },
  },
  {
    id: 'customers.timeline.goal_trust',
    description: 'Goal and payment entries say who confirmed them (trust) and where the goal came from (goal_source); both are kept, whatever their values, and other entries carry null',
    responses: [ok(timelineWire({ data: [
      { type: 'goal', occurred_at: '2026-10-21T09:00:00Z', day: '2026-10-21', source: 'app', trust: 'app', goal_source: 'sdk', before_sign_up: false, after_first_payment: true, details: { goal_key: 'order_paid' } },
      { type: 'payment', occurred_at: '2026-10-20T19:30:00Z', day: '2026-10-20', source: 'payment_provider', trust: 'a_newer_value', goal_source: 'a_newer_source', before_sign_up: false, after_first_payment: true, details: { amount_minor: 1500000, currency: 'NGN' } },
      { type: 'click', occurred_at: '2026-09-02T08:15:00Z', day: '2026-09-02', source: 'web', trust: null, goal_source: null, before_sign_up: true, after_first_payment: false, details: { link_id: LINK } },
    ], has_more: false, next_cursor: null }))],
    steps: [
      {
        call: 'customers.timeline',
        args: { customer_id: CUSTOMER_ID },
        expect: { result: { object: 'customer_timeline', data: [{ type: 'goal', source: 'app', trust: 'app', goal_source: 'sdk' }, { type: 'payment', trust: 'a_newer_value', goal_source: 'a_newer_source' }, { type: 'click', source: 'web' }] } },
      },
    ],
    expect: { requests: [{ method: 'POST', path: '/v1/customers/timeline', json: { customer_id: CUSTOMER_ID } }], logs_exclude: [CUSTOMER_ID] },
  },
  noId('customers.timeline', { customer_id: '' }, 'customer_id'),
  {
    id: 'customers.set_attributes',
    description: 'customers.set_attributes posts the customer ID and the attributes; a null value (remove it) is sent as null',
    responses: [ok(customerWire({ attributes: { plan: 'gold', orders_this_year: 3, vip: true } }))],
    steps: [
      {
        call: 'customers.set_attributes',
        args: { customer_id: CUSTOMER_ID, attributes: { plan: 'gold', orders_this_year: 3, vip: true, trial_source: null } },
        expect: { result: { id: CTM, attributes: { plan: 'gold', orders_this_year: 3, vip: true } } },
      },
    ],
    expect: { requests: [{ method: 'POST', path: '/v1/customers/attributes', query: {}, json: { customer_id: CUSTOMER_ID, attributes: { plan: 'gold', orders_this_year: 3, vip: true, trial_source: null } } }], logs_exclude: [CUSTOMER_ID, 'gold'] },
  },
  {
    id: 'customers.set_attributes.not_allowed',
    description: 'An attribute that looks like personal data is refused by the API (422 attribute_not_allowed): InvalidRequestError with the attribute name as param; the value is never in the message or the logs',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'attribute_not_allowed', 'This looks like an email address. Attributes never hold contact details.', 'attributes.contact')],
    steps: [
      {
        call: 'customers.set_attributes',
        args: { customer_id: CUSTOMER_ID, attributes: { contact: 'ada.obi@example.com' } },
        expect: { error: { class: 'InvalidRequestError', code: 'attribute_not_allowed', param: 'attributes.contact', http_status: 422, message_excludes: ['ada.obi@example.com', CUSTOMER_ID] } },
      },
    ],
    expect: { requests: [{ method: 'POST', path: '/v1/customers/attributes', json: { customer_id: CUSTOMER_ID, attributes: { contact: 'ada.obi@example.com' } } }], logs_exclude: ['ada.obi@example.com', CUSTOMER_ID] },
  },
  noId('customers.set_attributes', { customer_id: '', attributes: { plan: 'gold' } }, 'customer_id'),
  {
    id: 'customers.set_attributes.not_a_map',
    description: 'customers.set_attributes without an attributes map is refused locally (invalid_argument, param attributes); nothing is sent',
    steps: [{ call: 'customers.set_attributes', args: { customer_id: CUSTOMER_ID, attributes: null }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'attributes', http_status: null, message_excludes: [CUSTOMER_ID] } } }],
    expect: { requests: [] },
  },
  {
    id: 'customers.delete',
    description: 'customers.delete posts the customer ID to /v1/customer-deletions; 201 returns the confirmation record (without the ID)',
    responses: [ok(deletionWire(), 201)],
    steps: [{ call: 'customers.delete', args: { customer_id: CUSTOMER_ID }, expect: { result: { object: 'customer_deletion', id: CTD, status: 'done', removed: { trail_events: 14 } } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/customer-deletions', query: {}, json: { customer_id: CUSTOMER_ID } }], logs_exclude: [CUSTOMER_ID] },
  },
  noId('customers.delete', { customer_id: '' }, 'customer_id'),
  {
    id: 'customers.get_deletion',
    description: 'customers.get_deletion fetches the confirmation record by its id',
    responses: [ok(deletionWire({ status: 'pending', completed_at: null }))],
    steps: [{ call: 'customers.get_deletion', args: { id: CTD }, expect: { result: { id: CTD, status: 'pending', completed_at: null } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/customer-deletions/${CTD}`, query: {}, no_body: true }] },
  },
  noId('customers.get_deletion', { id: '' }, 'deletion_id'),
  {
    id: 'segments.list',
    description: 'segments.list returns every segment with the plan limit and how many are used',
    responses: [ok({ object: 'list', data: [segmentWire(), segmentWire({ id: SEG2, name: 'Came through referrals', ready_made: 'came_through_referrals', time_based: false, size: 0, size_text: '0 customers now' })], limit: 20, used: 1 })],
    steps: [{ call: 'segments.list', args: {}, expect: { result: { object: 'list', limit: 20, used: 1, data: [{ id: SEG, size: 1204 }, { id: SEG2, size: 0, size_text: '0 customers now', ready_made: 'came_through_referrals' }] } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/segments', query: {}, no_body: true }] },
  },
  {
    id: 'segments.get',
    description: 'segments.get fetches a segment',
    responses: [ok(segmentWire())],
    steps: [{ call: 'segments.get', args: { id: SEG }, expect: { result: { object: 'segment', id: SEG, rules: RULES, time_based: true, size_text: '1,204 customers now' } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/segments/${SEG}`, query: {}, no_body: true }] },
  },
  noId('segments.get', { id: '' }, 'segment_id'),
  {
    id: 'segments.create',
    description: 'segments.create posts the name, the rules as given and the description; 201 returns the segment',
    responses: [ok(segmentWire(), 201)],
    steps: [{ call: 'segments.create', args: { name: 'Ready to buy again', rules: RULES, description: 'First-time buyers who keep adding to cart' }, expect: { result: { id: SEG, name: 'Ready to buy again' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/segments', query: {}, json: { name: 'Ready to buy again', rules: RULES, description: 'First-time buyers who keep adding to cart' } }] },
  },
  {
    id: 'segments.create.limit_reached',
    description: 'A plan whose segments are used up answers 403 segment_limit_reached: PermissionError',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'segment_limit_reached', 'Your plan has up to 20 segments. Delete one or upgrade.')],
    steps: [{ call: 'segments.create', args: { name: 'One more', rules: { match: 'all', conditions: [{ type: 'referred', value: true }] } }, expect: { error: { class: 'PermissionError', code: 'segment_limit_reached', http_status: 403 } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/segments', json: { name: 'One more', rules: { match: 'all', conditions: [{ type: 'referred', value: true }] } } }] },
  },
  {
    id: 'segments.create.personal_data',
    description: 'A rule whose attribute value looks like personal data is refused by the API (422 personal_data_not_allowed)',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'personal_data_not_allowed', 'This value looks like a phone number.', 'rules.conditions.0.value')],
    steps: [
      {
        call: 'segments.create',
        args: { name: 'Bad rule', rules: { match: 'all', conditions: [{ type: 'attribute', name: 'ref', op: 'eq', value: '+2348031234567' }] } },
        expect: { error: { class: 'InvalidRequestError', code: 'personal_data_not_allowed', http_status: 422, message_excludes: ['+2348031234567'] } },
      },
    ],
    expect: { requests: [{ method: 'POST', path: '/v1/segments' }], logs_exclude: ['+2348031234567'] },
  },
  {
    id: 'segments.create.missing_rules',
    description: 'segments.create without rules is refused locally (invalid_argument, param rules)',
    steps: [{ call: 'segments.create', args: { name: 'No rules' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'rules', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'segments.update',
    description: 'segments.update patches only the fields given',
    responses: [ok(segmentWire({ name: 'Buying again soon' }))],
    steps: [{ call: 'segments.update', args: { id: SEG, name: 'Buying again soon' }, expect: { result: { id: SEG, name: 'Buying again soon' } } }],
    expect: { requests: [{ method: 'PATCH', path: `/v1/segments/${SEG}`, query: {}, json: { name: 'Buying again soon' } }] },
  },
  {
    id: 'segments.update.clear_description',
    description: 'segments.update sends an explicit null description as null (clears it), with the new rules',
    responses: [ok(segmentWire({ description: null, rules: { match: 'any', conditions: [{ type: 'status', values: ['repeat'] }] } }))],
    steps: [
      {
        call: 'segments.update',
        args: { id: SEG, description: null, rules: { match: 'any', conditions: [{ type: 'status', values: ['repeat'] }] } },
        expect: { result: { description: null, rules: { match: 'any' } } },
      },
    ],
    expect: { requests: [{ method: 'PATCH', path: `/v1/segments/${SEG}`, json: { description: null, rules: { match: 'any', conditions: [{ type: 'status', values: ['repeat'] }] } } }] },
  },
  {
    id: 'segments.delete',
    description: 'segments.delete sends DELETE without a body; 204 gives null',
    responses: [{ status: 204, headers: { 'x-request-id': 'req_ok' } }],
    steps: [{ call: 'segments.delete', args: { id: SEG }, expect: { result: null } }],
    expect: { requests: [{ method: 'DELETE', path: `/v1/segments/${SEG}`, query: {}, no_body: true }] },
  },
  {
    id: 'segments.delete.in_use',
    description: 'A segment another segment uses answers 409 segment_in_use: ConflictError',
    client: { max_retries: 0 },
    responses: [err(409, 'conflict', 'segment_in_use', 'Another segment uses this one.')],
    steps: [{ call: 'segments.delete', args: { id: SEG }, expect: { error: { class: 'ConflictError', code: 'segment_in_use', http_status: 409 } } }],
    expect: { requests: [{ method: 'DELETE', path: `/v1/segments/${SEG}` }] },
  },
  {
    id: 'segments.members.paginates',
    description: 'segments.members follows next_cursor with starting_after and keeps limit',
    responses: [
      ok({ object: 'list', data: [memberWire(1), memberWire(2)], has_more: true, next_cursor: 'ctm_2', total: 3 }),
      ok({ object: 'list', data: [memberWire(3)], has_more: false, next_cursor: null, total: 3 }),
    ],
    steps: [{ call: 'segments.members', args: { id: SEG, limit: 2 }, expect: { result: { items: [{ object: 'segment_member', customer: 'ctm_1', customer_id: 'CUS-1' }, { customer: 'ctm_2' }, { customer: 'ctm_3' }] } } }],
    expect: {
      requests: [
        { method: 'GET', path: `/v1/segments/${SEG}/members`, query: { limit: '2' }, no_body: true },
        { method: 'GET', path: `/v1/segments/${SEG}/members`, query: { limit: '2', starting_after: 'ctm_2' }, no_body: true },
      ],
    },
  },
  {
    id: 'segments.members.lazy',
    description: 'segments.members is lazy: taking 1 member makes 1 request',
    responses: [ok({ object: 'list', data: [memberWire(1), memberWire(2)], has_more: true, next_cursor: 'ctm_2', total: 9 })],
    steps: [{ call: 'segments.members', args: { id: SEG, max_items: 1 }, expect: { result: { items: [{ customer: 'ctm_1' }] } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/segments/${SEG}/members`, query: {} }] },
  },
  {
    id: 'segments.members_page',
    description: 'segments.members_page returns one page with the exact total; limit and starting_after are sent when given',
    responses: [ok({ object: 'list', data: [memberWire(7)], has_more: false, next_cursor: null, total: 7 })],
    steps: [{ call: 'segments.members_page', args: { id: SEG, limit: 5, starting_after: 'ctm_6' }, expect: { result: { object: 'list', total: 7, has_more: false, next_cursor: null, data: [{ customer: 'ctm_7' }] } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/segments/${SEG}/members`, query: { limit: '5', starting_after: 'ctm_6' } }] },
  },
  noId('segments.members_page', { id: '' }, 'segment_id'),
  {
    id: 'segments.summary',
    description: 'segments.summary gives the size history, joined and left, sample members and where the segment is used',
    responses: [ok(summaryWire)],
    steps: [
      {
        call: 'segments.summary',
        args: { id: SEG },
        expect: { result: { object: 'segment_page', segment: { id: SEG, size: 3, size_text: '3 customers now' }, size_history: [{ size: 3 }, { size: 12 }], last_7_days: { joined: 14, left: 2 }, last_30_days: { joined: 40, left: 0 }, sample: [{ customer: CTM, customer_id: CUSTOMER_ID }], where_used: { webhook_endpoints: 1, inapp_messages: [{ as: 'audience' }] } } },
      },
    ],
    expect: { requests: [{ method: 'GET', path: `/v1/segments/${SEG}/summary`, query: {}, no_body: true }] },
  },
]);

// Tags, manual groups, exports and question answers (SPEC 35)
const GROUP = 'seg_01JCK8Z9V7Q4M2N6P8R0S2T4GR';
const IAM = 'iam_01JCK8Z9V7Q4M2N6P8R0S2T4QM';
const CUSTOMERS_CSV = 'customer_id,status,first_channel\r\nCUS-1042,repeat,instagram\r\nCUS-1043,new,"whatsapp, direct"\r\n';
const ANSWERS_CSV = 'answered_at,question_id,option_ids,rating,text,customer_id\r\n2026-10-25T09:00:00Z,q_size,opt_m,,,CUS-1042\r\n';
const csv = (text) => ({ status: 200, headers: { 'x-request-id': 'req_ok', 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="export.csv"' }, body_text: text });
const changeWire = (over = {}) => ({ object: 'group_members_change', changed: 2, unchanged: 1, not_found: 1, size: 3, size_text: '3 customers now', livemode: false, ...over });
const answerWire = (n, over = {}) => ({
  object: 'question_answer',
  id: `qan_${n}`,
  message_id: IAM,
  question_id: 'q_size',
  option_ids: ['opt_m'],
  rating: null,
  text: null,
  skipped: false,
  channel: 'inapp',
  customer: CTM,
  customer_id: CUSTOMER_ID,
  answered_at: '2026-10-25T09:00:00Z',
  livemode: false,
  ...over,
});
const optionResult = (option_id, count, share, over = {}) => ({ option_id, count, count_text: count === null ? 'Fewer than 10' : String(count), share, withheld: false, ...over });
const questionSummaryWire = {
  object: 'question_summary',
  message_id: IAM,
  people: 240,
  people_text: '240',
  questions: [
    {
      question_id: 'q_size',
      responses: 220,
      responses_text: '220',
      responses_withheld: false,
      skipped: 20,
      options: [optionResult('opt_s', 120, 0.545), optionResult('opt_m', 100, 0.455), optionResult('opt_l', null, null)],
      average_rating: null,
      ratings: [],
      text_answers: null,
      anonymous: { responses: 30, responses_text: '30', responses_withheld: false, skipped: null, options: [optionResult('opt_s', 18, 0.6), optionResult('opt_m', 12, 0.4)], ratings: [] },
    },
    {
      question_id: 'q_rate',
      responses: 200,
      responses_text: '200',
      responses_withheld: false,
      skipped: null,
      options: [],
      average_rating: 4.2,
      ratings: [optionResult('5', 110, 0.55), optionResult('4', 60, 0.3), optionResult('3', null, null, { count_text: 'Hidden', withheld: true })],
      text_answers: null,
      anonymous: { responses: null, responses_text: 'Fewer than 10', responses_withheld: false, skipped: null, options: [], ratings: [] },
    },
  ],
  anonymous_reveals: null,
  livemode: false,
};
const TAGS = { method: 'POST', path: '/v1/customers/tags', query: {} };
const EXPORT = { method: 'POST', path: '/v1/customers/export', query: {} };
const ANSWERS = { method: 'GET', path: '/v1/question-answers' };

add('tags_groups_answers', 'Customer tags, CSV exports, manual groups and question answers (SPEC 35)', [
  {
    id: 'customers.set_tags',
    description: 'customers.set_tags posts the customer ID with the tags to add and remove, and returns the customer with its tags',
    responses: [ok(customerWire({ tags: ['vip', 'early-access'] }))],
    steps: [{ call: 'customers.set_tags', args: { customer_id: CUSTOMER_ID, add: ['vip', 'early-access'], remove: ['trial'] }, expect: { result: { object: 'customer', id: CTM, tags: ['vip', 'early-access'] } } }],
    expect: { requests: [{ ...TAGS, json: { customer_id: CUSTOMER_ID, add: ['vip', 'early-access'], remove: ['trial'] } }], logs_exclude: [CUSTOMER_ID, 'early-access'] },
  },
  {
    id: 'customers.set_tags.remove_only',
    description: 'An unset list is omitted (only remove is sent)',
    responses: [ok(customerWire({ tags: [] }))],
    steps: [{ call: 'customers.set_tags', args: { customer_id: CUSTOMER_ID, remove: ['vip'] }, expect: { result: { tags: [] } } }],
    expect: { requests: [{ ...TAGS, json: { customer_id: CUSTOMER_ID, remove: ['vip'] } }] },
  },
  {
    id: 'customers.set_tags.not_allowed',
    description: 'A tag that looks like a contact detail is refused by the API (422 tag_not_allowed); the tag is never in the message or the logs',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'tag_not_allowed', 'Tags never hold contact details.', 'add')],
    steps: [
      {
        call: 'customers.set_tags',
        args: { customer_id: CUSTOMER_ID, add: ['ada.obi@example.com'] },
        expect: { error: { class: 'InvalidRequestError', code: 'tag_not_allowed', param: 'add', http_status: 422, message_excludes: ['ada.obi@example.com', CUSTOMER_ID] } },
      },
    ],
    expect: { requests: [{ ...TAGS, json: { customer_id: CUSTOMER_ID, add: ['ada.obi@example.com'] } }], logs_exclude: ['ada.obi@example.com', CUSTOMER_ID] },
  },
  {
    id: 'customers.set_tags.not_found',
    description: 'A customer ID nobody identified is a NotFoundError (customer_not_found)',
    client: { max_retries: 0 },
    responses: [err(404, 'not_found', 'customer_not_found', 'No customer with this customer ID.', 'customer_id')],
    steps: [{ call: 'customers.set_tags', args: { customer_id: 'CUS-404-ZZ', add: ['vip'] }, expect: { error: { class: 'NotFoundError', code: 'customer_not_found', http_status: 404, message_excludes: ['CUS-404-ZZ'] } } }],
    expect: { requests: [{ ...TAGS }], logs_exclude: ['CUS-404-ZZ'] },
  },
  noId('customers.set_tags', { customer_id: '', add: ['vip'] }, 'customer_id'),
  {
    id: 'customers.set_tags.no_tags',
    description: 'Nothing to add or remove is refused by the API (422 no_tags); the SDK sends it as given',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'no_tags', 'Send tags to add or remove.', 'add')],
    steps: [{ call: 'customers.set_tags', args: { customer_id: CUSTOMER_ID }, expect: { error: { class: 'InvalidRequestError', code: 'no_tags', param: 'add', http_status: 422 } } }],
    expect: { requests: [{ ...TAGS, json: { customer_id: CUSTOMER_ID } }] },
  },
  {
    id: 'customers.set_tags.too_many',
    description: 'More than 50 tags on a customer is refused by the API (422 too_many_tags)',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'too_many_tags', 'A customer has at most 50 tags; remove some first.', 'add')],
    steps: [{ call: 'customers.set_tags', args: { customer_id: CUSTOMER_ID, add: ['one-more'] }, expect: { error: { class: 'InvalidRequestError', code: 'too_many_tags', http_status: 422 } } }],
    expect: { requests: [{ ...TAGS, json: { customer_id: CUSTOMER_ID, add: ['one-more'] } }] },
  },
  {
    id: 'customers.list_tags',
    description: 'customers.list_tags gets the tags in use, most used first; a count under 10 is null',
    responses: [ok({ object: 'list', data: [{ tag: 'vip', customers: 1204, customers_text: '1,204 customers' }, { tag: 'beta', customers: null, customers_text: 'Fewer than 10' }] })],
    steps: [{ call: 'customers.list_tags', args: {}, expect: { result: { object: 'list', data: [{ tag: 'vip', customers: 1204, customers_text: '1,204 customers' }, { tag: 'beta', customers: null, customers_text: 'Fewer than 10' }] } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/customers/tags', query: {}, no_body: true }] },
  },
  {
    id: 'customers.list_tags.unavailable',
    description: 'The Customer Trail turned off is a PermissionError (customer_trail_unavailable)',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'customer_trail_unavailable', 'The Customer Trail is not turned on for this organisation.')],
    steps: [{ call: 'customers.list_tags', args: {}, expect: { error: { class: 'PermissionError', code: 'customer_trail_unavailable', http_status: 403 } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/customers/tags' }] },
  },
  {
    id: 'customers.list_page.tag_filter',
    description: 'filters.tag is sent as given in customers.list_page (customers with any of the tags)',
    responses: [ok({ object: 'list', data: [customerRow(1, { tags: ['vip'] })], has_more: false, next_cursor: null, columns: ['customer_id'], private_mode: false })],
    steps: [{ call: 'customers.list_page', args: { params: { filters: { tag: ['vip', 'Early-Access'], status: ['repeat'] } } }, expect: { result: { data: [{ id: 'ctm_1', tags: ['vip'] }] } } }],
    expect: { requests: [{ ...SEARCH, json: { filters: { tag: ['vip', 'Early-Access'], status: ['repeat'] } } }] },
  },
  {
    id: 'customers.list_page.invalid_tag',
    description: 'A filter tag that looks like a contact detail is refused by the API (422 tag_not_allowed); never in the message or the logs',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'tag_not_allowed', 'Tags never hold contact details.', 'filters.tag')],
    steps: [{ call: 'customers.list_page', args: { params: { filters: { tag: ['ada.obi@example.com'] } } }, expect: { error: { class: 'InvalidRequestError', code: 'tag_not_allowed', http_status: 422, message_excludes: ['ada.obi@example.com'] } } }],
    expect: { requests: [{ ...SEARCH, json: { filters: { tag: ['ada.obi@example.com'] } } }], logs_exclude: ['ada.obi@example.com'] },
  },
  {
    id: 'customers.export.tag_filter',
    description: 'customers.export sends filters.tag with the columns',
    responses: [csv(CUSTOMERS_CSV)],
    steps: [{ call: 'customers.export', args: { params: { filters: { tag: ['vip'] }, columns: ['customer_id', 'last_activity_at'] } }, expect: { result: { value: CUSTOMERS_CSV } } }],
    expect: { requests: [{ ...EXPORT, json: { filters: { tag: ['vip'] }, columns: ['customer_id', 'last_activity_at'] } }] },
  },
  {
    id: 'customers.export',
    description: 'customers.export posts the view, the filters, the customer ID search and the columns, and returns the CSV text unchanged',
    responses: [csv(CUSTOMERS_CSV)],
    steps: [
      {
        call: 'customers.export',
        args: { params: { customer_id: CUSTOMER_ID, view_id: VIEW, filters: { status: ['repeat'], first_seen_from: '2026-09-01' }, columns: ['customer_id', 'status', 'first_channel'] } },
        expect: { result: { value: CUSTOMERS_CSV } },
      },
    ],
    expect: {
      requests: [{ ...EXPORT, json: { customer_id: CUSTOMER_ID, view_id: VIEW, filters: { status: ['repeat'], first_seen_from: '2026-09-01' }, columns: ['customer_id', 'status', 'first_channel'] } }],
      logs_exclude: [CUSTOMER_ID, 'CUS-1043'],
    },
  },
  {
    id: 'customers.export.defaults',
    description: 'customers.export with no params posts {} (the standard columns)',
    responses: [csv(CUSTOMERS_CSV)],
    steps: [{ call: 'customers.export', args: {}, expect: { result: { value: CUSTOMERS_CSV } } }],
    expect: { requests: [{ ...EXPORT, json: {} }] },
  },
  {
    id: 'customers.export.invalid_columns',
    description: 'An unknown column is refused by the API (422 invalid_columns)',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'invalid_columns', 'Unknown columns: email.', 'columns')],
    steps: [{ call: 'customers.export', args: { params: { columns: ['email'] } }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_columns', param: 'columns', http_status: 422 } } }],
    expect: { requests: [{ ...EXPORT, json: { columns: ['email'] } }] },
  },
  {
    id: 'segments.create.manual',
    description: 'segments.create with kind manual sends the kind and no rules; 201 returns the manual group',
    responses: [ok(segmentWire({ id: GROUP, name: 'Beta testers', description: null, kind: 'manual', rules: {}, time_based: false, size: 0, size_text: '0 customers now' }), 201)],
    steps: [{ call: 'segments.create', args: { name: 'Beta testers', kind: 'manual' }, expect: { result: { object: 'segment', id: GROUP, kind: 'manual', rules: {}, size: 0, size_text: '0 customers now' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/segments', query: {}, json: { name: 'Beta testers', kind: 'manual' } }] },
  },
  {
    id: 'segments.create.rules_kind',
    description: 'segments.create with kind rules sends the kind with the rules',
    responses: [ok(segmentWire({ kind: 'rules' }), 201)],
    steps: [{ call: 'segments.create', args: { name: 'Ready to buy again', rules: RULES, kind: 'rules' }, expect: { result: { id: SEG, kind: 'rules' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/segments', json: { name: 'Ready to buy again', rules: RULES, kind: 'rules' } }] },
  },
  {
    id: 'segments.create.manual_with_rules',
    description: 'A manual group with rules is sent as given; the API refuses it (422 manual_group_rules)',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'manual_group_rules', 'A manual group has no rules.', 'rules')],
    steps: [{ call: 'segments.create', args: { name: 'Beta testers', kind: 'manual', rules: RULES }, expect: { error: { class: 'InvalidRequestError', code: 'manual_group_rules', param: 'rules', http_status: 422 } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/segments', json: { name: 'Beta testers', rules: RULES, kind: 'manual' } }] },
  },
  {
    id: 'segments.add_members',
    description: 'segments.add_members posts the customer IDs to the group and returns the counts; the IDs are never logged',
    responses: [ok(changeWire())],
    steps: [{ call: 'segments.add_members', args: { id: GROUP, customer_ids: [CUSTOMER_ID, 'CUS-1043', 'CUS-1044', 'CUS-404'] }, expect: { result: { object: 'group_members_change', changed: 2, unchanged: 1, not_found: 1, size: 3, size_text: '3 customers now' } } }],
    expect: { requests: [{ method: 'POST', path: `/v1/segments/${GROUP}/members`, query: {}, json: { customer_ids: [CUSTOMER_ID, 'CUS-1043', 'CUS-1044', 'CUS-404'] } }], logs_exclude: [CUSTOMER_ID, 'CUS-1043'] },
  },
  {
    id: 'segments.remove_members',
    description: 'segments.remove_members posts the customer IDs to /members/remove',
    responses: [ok(changeWire({ changed: 1, unchanged: 0, not_found: 0, size: 14, size_text: '14 customers now' }))],
    steps: [{ call: 'segments.remove_members', args: { id: GROUP, customer_ids: [CUSTOMER_ID] }, expect: { result: { changed: 1, unchanged: 0, not_found: 0, size: 14 } } }],
    expect: { requests: [{ method: 'POST', path: `/v1/segments/${GROUP}/members/remove`, query: {}, json: { customer_ids: [CUSTOMER_ID] } }], logs_exclude: [CUSTOMER_ID] },
  },
  {
    id: 'segments.add_members.not_manual',
    description: 'A rules segment takes no members by hand (409 not_a_manual_group): ConflictError',
    client: { max_retries: 0 },
    responses: [err(409, 'conflict', 'not_a_manual_group', 'This segment follows its rules. Only a manual group takes people added by hand.')],
    steps: [{ call: 'segments.add_members', args: { id: SEG, customer_ids: [CUSTOMER_ID] }, expect: { error: { class: 'ConflictError', code: 'not_a_manual_group', http_status: 409, message_excludes: [CUSTOMER_ID] } } }],
    expect: { requests: [{ method: 'POST', path: `/v1/segments/${SEG}/members` }], logs_exclude: [CUSTOMER_ID] },
  },
  noId('segments.add_members', { id: '', customer_ids: [CUSTOMER_ID] }, 'segment_id'),
  {
    id: 'segments.update.manual_group_rules',
    description: 'Rules sent for a manual group are refused by the API (422 manual_group_rules)',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'manual_group_rules', 'A manual group has no rules.', 'rules')],
    steps: [{ call: 'segments.update', args: { id: GROUP, rules: RULES }, expect: { error: { class: 'InvalidRequestError', code: 'manual_group_rules', param: 'rules', http_status: 422 } } }],
    expect: { requests: [{ method: 'PATCH', path: `/v1/segments/${GROUP}`, json: { rules: RULES } }] },
  },
  noId('segments.remove_members', { id: '', customer_ids: [CUSTOMER_ID] }, 'segment_id'),
  {
    id: 'segments.add_members.empty_list',
    description: 'segments.add_members with an empty list is refused locally (invalid_argument, param customer_ids); nothing is sent',
    steps: [{ call: 'segments.add_members', args: { id: GROUP, customer_ids: [] }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'customer_ids', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'segments.remove_members.not_a_list',
    description: 'segments.remove_members without a list is refused locally (invalid_argument, param customer_ids); nothing is sent',
    steps: [{ call: 'segments.remove_members', args: { id: GROUP, customer_ids: null }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'customer_ids', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'question_answers.list.paginates',
    description: 'question_answers.list sends the message and question, follows next_cursor with starting_after and keeps limit',
    responses: [
      ok({ object: 'list', data: [answerWire(1), answerWire(2, { option_ids: [], skipped: true, customer: null, customer_id: null })], has_more: true, next_cursor: 'cur_2' }),
      ok({ object: 'list', data: [answerWire(3, { channel: 'web' })], has_more: false, next_cursor: null }),
    ],
    steps: [
      {
        call: 'question_answers.list',
        args: { message_id: IAM, question_id: 'q_size', limit: 2 },
        expect: { result: { items: [{ object: 'question_answer', id: 'qan_1', option_ids: ['opt_m'], customer_id: CUSTOMER_ID }, { id: 'qan_2', skipped: true, customer_id: null }, { id: 'qan_3', channel: 'web' }] } },
      },
    ],
    expect: {
      requests: [
        { ...ANSWERS, query: { message_id: IAM, question_id: 'q_size', limit: '2' }, no_body: true },
        { ...ANSWERS, query: { message_id: IAM, question_id: 'q_size', limit: '2', starting_after: 'cur_2' }, no_body: true },
      ],
    },
  },
  {
    id: 'question_answers.list.lazy',
    description: 'question_answers.list is lazy: taking 1 answer makes 1 request',
    responses: [ok({ object: 'list', data: [answerWire(1), answerWire(2)], has_more: true, next_cursor: 'cur_2' })],
    steps: [{ call: 'question_answers.list', args: { message_id: IAM, max_items: 1 }, expect: { result: { items: [{ id: 'qan_1' }] } } }],
    expect: { requests: [{ ...ANSWERS, query: { message_id: IAM } }] },
  },
  {
    id: 'question_answers.list_page',
    description: 'question_answers.list_page returns one page; a rating and a masked text answer come through unchanged',
    responses: [ok({ object: 'list', data: [answerWire(7, { question_id: 'q_rate', option_ids: [], rating: 5 }), answerWire(8, { question_id: 'q_note', option_ids: [], text: 'Call me on [phone]' })], has_more: false, next_cursor: null })],
    steps: [
      {
        call: 'question_answers.list_page',
        args: { message_id: IAM, limit: 50, starting_after: 'cur_6' },
        expect: { result: { object: 'list', has_more: false, next_cursor: null, data: [{ id: 'qan_7', rating: 5, option_ids: [] }, { id: 'qan_8', text: 'Call me on [phone]' }] } },
      },
    ],
    expect: { requests: [{ ...ANSWERS, query: { message_id: IAM, limit: '50', starting_after: 'cur_6' }, no_body: true }], logs_exclude: ['Call me on'] },
  },
  {
    id: 'question_answers.list.unavailable',
    description: 'Question blocks turned off for the organisation is a PermissionError (question_blocks_unavailable)',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'question_blocks_unavailable', 'Question blocks are not turned on for this organisation.')],
    steps: [{ call: 'question_answers.list_page', args: { message_id: IAM }, expect: { error: { class: 'PermissionError', code: 'question_blocks_unavailable', http_status: 403 } } }],
    expect: { requests: [{ ...ANSWERS, query: { message_id: IAM } }] },
  },
  noId('question_answers.list_page', { message_id: '' }, 'message_id'),
  {
    id: 'question_answers.lookup_page',
    description: 'question_answers.lookup_page posts the customer ID in the body (never in the URL) with the message and limit',
    responses: [ok({ object: 'list', data: [answerWire(1)], has_more: false, next_cursor: null })],
    steps: [{ call: 'question_answers.lookup_page', args: { customer_id: CUSTOMER_ID, message_id: IAM, limit: 20 }, expect: { result: { object: 'list', has_more: false, data: [{ id: 'qan_1', customer_id: CUSTOMER_ID }] } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/question-answers/lookup', query: {}, json: { customer_id: CUSTOMER_ID, message_id: IAM, limit: 20 } }], logs_exclude: [CUSTOMER_ID] },
  },
  {
    id: 'question_answers.lookup_page.private_mode',
    description: 'Looking up a customer in private mode is an InvalidRequestError (private_mode)',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'private_mode', "Customer IDs aren't kept in private mode (visitor level only).", 'customer_id')],
    steps: [{ call: 'question_answers.lookup_page', args: { customer_id: CUSTOMER_ID }, expect: { error: { class: 'InvalidRequestError', code: 'private_mode', http_status: 422, message_excludes: [CUSTOMER_ID] } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/question-answers/lookup', json: { customer_id: CUSTOMER_ID } }], logs_exclude: [CUSTOMER_ID] },
  },
  noId('question_answers.lookup_page', { customer_id: '' }, 'customer_id'),
  noId('question_answers.lookup', { customer_id: '' }, 'customer_id'),
  {
    id: 'question_answers.lookup.paginates',
    description: 'question_answers.lookup follows next_cursor with starting_after in the body, keeping the other fields; each page has its own idempotency key',
    responses: [
      ok({ object: 'list', data: [answerWire(1), answerWire(2)], has_more: true, next_cursor: 'cur_2' }),
      ok({ object: 'list', data: [answerWire(3)], has_more: false, next_cursor: null }),
    ],
    steps: [{ call: 'question_answers.lookup', args: { customer_id: CUSTOMER_ID, message_id: IAM, limit: 2 }, expect: { result: { items: [{ id: 'qan_1' }, { id: 'qan_2' }, { id: 'qan_3' }] } } }],
    expect: {
      requests: [
        { method: 'POST', path: '/v1/question-answers/lookup', query: {}, json: { customer_id: CUSTOMER_ID, message_id: IAM, limit: 2 } },
        { method: 'POST', path: '/v1/question-answers/lookup', query: {}, json: { customer_id: CUSTOMER_ID, message_id: IAM, limit: 2, starting_after: 'cur_2' }, idempotency_key_differs_from: 0 },
      ],
      logs_exclude: [CUSTOMER_ID],
    },
  },
  {
    id: 'question_answers.lookup.lazy',
    description: 'question_answers.lookup is lazy: taking 1 answer makes 1 request; unset fields are omitted',
    responses: [ok({ object: 'list', data: [answerWire(1), answerWire(2)], has_more: true, next_cursor: 'cur_2' })],
    steps: [{ call: 'question_answers.lookup', args: { customer_id: CUSTOMER_ID, max_items: 1 }, expect: { result: { items: [{ id: 'qan_1' }] } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/question-answers/lookup', json: { customer_id: CUSTOMER_ID } }] },
  },
  {
    id: 'question_answers.lookup_page.starting_after',
    description: 'question_answers.lookup_page sends starting_after in the body',
    responses: [ok({ object: 'list', data: [answerWire(3)], has_more: false, next_cursor: null })],
    steps: [{ call: 'question_answers.lookup_page', args: { customer_id: CUSTOMER_ID, starting_after: 'cur_2' }, expect: { result: { has_more: false, data: [{ id: 'qan_3' }] } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/question-answers/lookup', query: {}, json: { customer_id: CUSTOMER_ID, starting_after: 'cur_2' } }] },
  },
  {
    id: 'question_answers.lookup_page.invalid_cursor',
    description: 'A cursor the API can not read is an InvalidRequestError (invalid_cursor)',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'invalid_cursor', 'This cursor is not valid. Start again from the first page.', 'starting_after')],
    steps: [{ call: 'question_answers.lookup_page', args: { customer_id: CUSTOMER_ID, starting_after: 'bogus' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_cursor', param: 'starting_after', http_status: 422, message_excludes: [CUSTOMER_ID] } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/question-answers/lookup' }], logs_exclude: [CUSTOMER_ID] },
  },
  {
    id: 'question_answers.list_page.invalid_cursor',
    description: 'list_page with a cursor the API can not read is an InvalidRequestError (invalid_cursor)',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'invalid_cursor', 'This cursor is not valid. Start again from the first page.', 'starting_after')],
    steps: [{ call: 'question_answers.list_page', args: { message_id: IAM, starting_after: 'bogus' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_cursor', http_status: 422 } } }],
    expect: { requests: [{ ...ANSWERS, query: { message_id: IAM, starting_after: 'bogus' } }] },
  },
  {
    id: 'question_answers.summary',
    description: 'question_answers.summary gives the results per question: nulls for groups under 10, withheld numbers and the anonymous totals',
    responses: [ok(questionSummaryWire)],
    steps: [
      {
        call: 'question_answers.summary',
        args: { message_id: IAM },
        expect: {
          result: {
            object: 'question_summary',
            message_id: IAM,
            people: 240,
            anonymous_reveals: null,
            questions: [
              { question_id: 'q_size', responses: 220, options: [{ option_id: 'opt_s', count: 120, share: 0.545 }, { option_id: 'opt_m' }, { option_id: 'opt_l', count: null, count_text: 'Fewer than 10', share: null }], anonymous: { responses: 30, skipped: null } },
              { question_id: 'q_rate', skipped: null, average_rating: 4.2, ratings: [{ option_id: '5', count: 110 }, { option_id: '4' }, { option_id: '3', count: null, count_text: 'Hidden', withheld: true }], anonymous: { responses: null, responses_text: 'Fewer than 10' } },
            ],
          },
        },
      },
    ],
    expect: { requests: [{ method: 'GET', path: '/v1/question-answers/summary', query: { message_id: IAM }, no_body: true }] },
  },
  noId('question_answers.summary', { message_id: '' }, 'message_id'),
  {
    id: 'question_answers.export',
    description: 'question_answers.export returns the CSV text unchanged and never logs it',
    responses: [csv(ANSWERS_CSV)],
    steps: [{ call: 'question_answers.export', args: { message_id: IAM }, expect: { result: { value: ANSWERS_CSV } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/question-answers/export', query: { message_id: IAM }, no_body: true }], logs_exclude: ['CUS-1042', 'q_size,opt_m'] },
  },
  noId('question_answers.export', { message_id: '' }, 'message_id'),
  {
    id: 'question_answers.export.unavailable',
    description: 'question_answers.export with question blocks off is a PermissionError (question_blocks_unavailable), not CSV text',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'question_blocks_unavailable', 'Question blocks are not turned on for this organisation.')],
    steps: [{ call: 'question_answers.export', args: { message_id: IAM }, expect: { error: { class: 'PermissionError', code: 'question_blocks_unavailable', http_status: 403 } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/question-answers/export', query: { message_id: IAM } }] },
  },
]);

// Flows, website messages, discount code lists and customer imports (SPEC 36)
const FLW = 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL';
const FLV = 'flv_01JCK8Z9V7Q4M2N6P8R0S2T4FV';
const STP = 'stp_split_1';
const WMS = 'iam_01JCK8Z9V7Q4M2N6P8R0S2T4WM';
const DCL = 'dcl_01JCK8Z9V7Q4M2N6P8R0S2T4DC';
const CIM = 'cim_01JCK8Z9V7Q4M2N6P8R0S2T4CI';
const FLOWS = `/v1/flows/${FLW}`;
const WMSP = `/v1/website-messages/${WMS}`;
const DCLP = `/v1/discount-code-lists/${DCL}`;
const HIDDEN = { conversions: 'fewer_than_10' };
const flowDefinition = { trigger: { type: 'manual' }, steps: [{ id: 'stp_wait_1', type: 'wait', days: 2 }, { id: 'stp_end_1', type: 'end' }] };
const flowListItem = (n, extra = {}) => ({
  object: 'flow', id: `flw_${n}`, name: `Welcome ${n}`, status: 'live', stopped: false, trigger_type: 'manual', live_version: 2,
  has_unpublished_changes: false, people_in_flow: 1204, people_in_flow_text: '1,204', conversions: null, confirmed_revenue_minor: 450000,
  currency: 'NGN', updated_at: '2026-12-10T09:00:00Z', hidden: HIDDEN, livemode: false, ...extra,
});
const flowPage = (data, has_more, next_cursor) => ({
  object: 'list', data, has_more, next_cursor, live_flows: 3, live_flow_limit: 10, stopped: false, period_from: '2026-11-17', period_to: '2026-12-16',
  conversions: 212, conversions_text: '212', revenue: 9_800_000, currency: 'NGN', hidden: {},
});
const flowWire = (extra = {}) => ({
  object: 'flow', id: FLW, name: 'Welcome series', description: null, status: 'live', stopped: false, trigger_type: 'manual',
  live_version_id: FLV, live_version: 2, draft_version_id: null, draft_version: null, has_unpublished_changes: false,
  definition: flowDefinition, canvas: { positions: {} }, people_in_flow: null, people_in_flow_text: 'Fewer than 10',
  approval: { required: false, submitted_by: null, submitted_at: null, approved_by: null, approved_at: null, rejection_reason: null },
  template_key: null, created_by: 'usr_1', created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-10T09:00:00Z',
  published_at: '2026-12-02T09:00:00Z', paused_at: null, archived_at: null, livemode: false, ...extra,
});
const flowVersionWire = (extra = {}) => ({
  object: 'flow_version', id: FLV, flow_id: FLW, version: 2, status: 'live', definition: flowDefinition, move_policy: 'stay', note: 'Shorter wait',
  people_on_version: 48, created_by: 'usr_1', created_at: '2026-12-02T08:00:00Z', published_by: 'usr_1', published_at: '2026-12-02T09:00:00Z',
  approved_by: null, retired_at: null, livemode: false, ...extra,
});
const peopleResult = (accepted, unknown) => ({ object: 'flow_people_request', accepted, unknown, livemode: false });
const flowResultsWire = {
  object: 'flow_results', flow_id: FLW, version_id: null, date_from: '2026-11-17', date_to: '2026-12-16', timezone: 'Africa/Lagos',
  totals: {
    entered: 1204, active_now: 310, completed: 640, reached_goal: 212, left_early: 42, control: null, converted: 212, new_paying_customers: null,
    confirmed_revenue_minor: 9_800_000, currency: 'NGN', conversion_rate: 0.176, skipped_by_limit: 0, hidden: { control: 'fewer_than_10', new_paying_customers: 'withheld' },
  },
  ended_by_reason: [{ reason: 'completed', count: 640, text: '640' }, { reason: 'unsubscribed', count: null, text: 'Fewer than 10', hidden: { count: 'fewer_than_10' } }],
  not_entered_by_reason: [{ reason: 'already_in_flow', count: null, text: 'Hidden', hidden: { count: 'withheld' } }],
  trend: [{ day: '2026-12-15', entered: 40, converted: null, confirmed_revenue_minor: 120000, hidden: { converted: 'fewer_than_10' } }],
  lift: { available: false, flow_people: null, control_people: null, flow_rate: null, control_rate: null, extra_conversions: null, extra_revenue_minor: null, verdict: 'fewer_than_10', hidden: {} },
  credit_note: 'A conversion is credited to the flow for 7 days after a person leaves it.',
  livemode: false,
};
const flowPerformanceWire = {
  object: 'flow_performance', flow_id: FLW, version_id: FLV, date_from: '2026-11-17', date_to: '2026-12-16',
  steps: [
    { step_id: 'stp_wait_1', step_type: 'wait', name: null, reached: 1204, moved_on: 1100, left: 104, converted: 30, waiting_now: 70, late: 0, outcomes: [{ outcome: 'moved_on', reason: null, count: 1100, text: '1,100' }], median_minutes_to_next: 2880, shown: null, tapped: null, in_present_version: true, hidden: {} },
    { step_id: 'stp_msg_1', step_type: 'show_website_message', name: 'Offer', reached: 1100, moved_on: 1095, left: null, converted: null, waiting_now: 0, late: null, outcomes: [], median_minutes_to_next: null, shown: 900, tapped: 120, in_present_version: false, hidden: { left: 'fewer_than_10', converted: 'withheld', late: 'fewer_than_10' } },
  ],
  arrows: [{ from_step_id: 'stp_wait_1', path: 'next', to_step_id: 'stp_msg_1', people: 1100, text: '1,100' }, { from_step_id: 'stp_msg_1', path: 'next', to_step_id: null, people: null, text: 'Fewer than 10', hidden: { people: 'fewer_than_10' } }],
  biggest_drop_step_id: 'stp_wait_1', livemode: false,
};
const abPath = (key, extra = {}) => ({ key, name: null, control: false, percent: 50, people: 600, people_text: '600', conversions: 90, rate: 0.15, confirmed_revenue_minor: 400000, currency: 'NGN', difference_vs_control: null, p_value: null, secondary: { taps: 210 }, hidden: {}, ...extra });
const flowAbWire = {
  object: 'flow_ab_results', flow_id: FLW, date_from: '2026-11-17', date_to: '2026-12-16',
  tests: [{ step_id: STP, kind: 'split', measure: 'order_paid', window_days: 7, min_people: 100, min_days: 7, days_running: 12, verdict: 'not_clear_yet', leader_key: null, auto_winner: false, winner_key: null, paths: [abPath('a', { control: true }), abPath('b', { conversions: null, rate: null, difference_vs_control: null, hidden: { conversions: 'fewer_than_10', rate: 'fewer_than_10' } })] }],
  livemode: false,
};
const abBreakdownWire = {
  object: 'ab_breakdown', flow_id: FLW, step_id: STP, category: 'platform',
  rows: [{ value: 'ios', label: 'iOS', verdict: 'fewer_than_10', paths: [{ key: 'a', people: 300, people_text: '300', conversions: null, rate: null, confirmed_revenue_minor: 0, currency: 'NGN', hidden: { conversions: 'fewer_than_10' } }] }],
  note: 'Splitting by a category is for looking, not deciding.', livemode: false,
};
const flowBreakdownWire = {
  object: 'flow_breakdown', flow_id: FLW, category: 'country', date_from: '2026-11-17', date_to: '2026-12-16',
  rows: [{ value: 'NG', label: 'Nigeria', entered: 1100, converted: 200, rate: 0.182, confirmed_revenue_minor: 9_000_000, currency: 'NGN', hidden: {} }, { value: 'GH', label: 'Ghana', entered: null, converted: null, rate: null, confirmed_revenue_minor: 0, currency: 'NGN', hidden: { entered: 'fewer_than_10', converted: 'withheld' } }],
  livemode: false,
};
const FLOW_CSV = 'day,entered,converted,confirmed_revenue_minor\n2026-12-15,40,Fewer than 10,120000\n';
const wmWire = (extra = {}) => ({
  object: 'website_message', id: WMS, name: 'Free delivery bar', channel: 'web', status: 'live', format: 'top_bar', place_key: null,
  content: { blocks: [{ type: 'text', text: 'Free delivery over {{amount}}' }] }, translations: {}, default_language: 'en', placeholder_fallbacks: {},
  trigger: { type: 'page_load' }, audience: { all: true }, schedule: {}, limits: { per_visit: 1 }, experiment: null, show_on_checkout: false,
  domains: ['shop.example.ng'], person_aimed: false, used_in_flows: [], powered_by_mark: false, needs_blocks: [], signing: null, template_id: null,
  version: 3, has_unpublished_changes: false, submitted_by: null, submitted_at: null, approved_by: null, approved_at: null, rejection_reason: null,
  published_at: '2026-12-05T10:00:00Z', paused_at: null, ended_at: null, archived_at: null, created_by: 'usr_1', created_at: '2026-12-04T10:00:00Z',
  updated_at: '2026-12-05T10:00:00Z', livemode: false, ...extra,
});
const wmPage = (data, has_more, next_cursor) => ({ object: 'list', data, has_more, next_cursor, live_messages: 1, live_message_limit: 2 });
const wmResultsWire = {
  object: 'website_message_results', message_id: WMS, date_from: '2026-11-17', date_to: '2026-12-16',
  totals: { views: 15400, people: 9800, closes: 1200, clicks: 640, click_rate: 0.042, answers: null, anonymous_answers: null, reveals: 0, goals: 88, new_paying_customers: null, confirmed_revenue_minor: 2_400_000, currency: 'NGN', not_tracked_visits: 2100 },
  variants: [{ key: 'a', views: 7700, people: 4900, clicks: 330, click_rate: 0.043, goals: 45, new_paying_customers: null, confirmed_revenue_minor: 1_200_000 }],
  pages: [{ key: '/products', views: 9000, people: 6000, clicks: 400, click_rate: 0.044, goals: 50, new_paying_customers: 12, confirmed_revenue_minor: 1_500_000 }],
  verdict: 'not_enough_people', livemode: false,
};
const wmBreakdownWire = {
  object: 'website_message_ab_breakdown', message_id: WMS, category: 'source', currency: 'NGN',
  rows: [{ value: 'instagram', label: 'Instagram', verdict: 'fewer_than_10', paths: [{ key: 'a', people: 120, people_text: '120', conversions: null, rate: null, confirmed_revenue_minor: 0 }] }],
  note: 'Splitting by a category is for looking, not deciding.', livemode: false,
};
const dclWire = (extra = {}) => ({ object: 'discount_code_list', id: DCL, name: 'December 10% off', total: 500, available: 480, assigned: 20, low_codes_alert: 50, status: 'active', created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-10T09:00:00Z', livemode: false, ...extra });
const cimWire = (extra = {}) => ({
  object: 'customer_import', id: CIM, source: 'api', status: 'queued', total_rows: 2, processed_rows: 0, customers_added: 0, customers_updated: 0, payments_added: 0,
  refused: 0, refused_by_reason: {}, refused_rows: {}, refusal: null, refusal_code: null, created_at: '2026-12-16T09:00:00Z', finished_at: null, livemode: false, ...extra,
});
const noArg = (call, args, param) => ({ ...noId(call, args, param) });
const simple = (call, method, path, response, args, result, extra = {}) => ({
  id: call,
  description: `${call} calls ${method} ${path} and returns the typed result`,
  responses: [response],
  steps: [{ call, args, expect: { result } }],
  expect: { requests: [{ method, path, ...(method === 'GET' || method === 'DELETE' ? { query: {}, no_body: true } : {}), ...extra }] },
});

add('flows_web_messages', 'Flows, website messages, discount code lists and customer imports (SPEC 36)', [
  // Flows: listing
  {
    id: 'flows.list',
    description: 'flows.list pages with starting_after = next_cursor and keeps status, q, from, to and limit',
    responses: [ok(flowPage([flowListItem(1), flowListItem(2)], true, 'cur_2')), ok(flowPage([flowListItem(3, { status: 'paused' })], false, null))],
    steps: [{ call: 'flows.list', args: { params: { status: 'live', q: 'welcome', from: '2026-11-17', to: '2026-12-16', limit: 2 } }, expect: { result: { items: [{ object: 'flow', id: 'flw_1', conversions: null, hidden: HIDDEN }, { id: 'flw_2' }, { id: 'flw_3', status: 'paused' }] } } }],
    expect: {
      requests: [
        { method: 'GET', path: '/v1/flows', query: { status: 'live', q: 'welcome', from: '2026-11-17', to: '2026-12-16', limit: '2' }, no_body: true },
        { method: 'GET', path: '/v1/flows', query: { status: 'live', q: 'welcome', from: '2026-11-17', to: '2026-12-16', limit: '2', starting_after: 'cur_2' }, no_body: true },
      ],
    },
  },
  {
    id: 'flows.list.lazy',
    description: 'flows.list is lazy: taking 1 flow makes 1 request',
    responses: [ok(flowPage([flowListItem(1), flowListItem(2)], true, 'cur_2'))],
    steps: [{ call: 'flows.list', args: { max_items: 1 }, expect: { result: { items: [{ id: 'flw_1' }] } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/flows', query: {} }] },
  },
  {
    id: 'flows.list_page',
    description: 'flows.list_page gives one page with the period totals (live flows, the limit, conversions, revenue)',
    responses: [ok(flowPage([flowListItem(1)], false, null))],
    steps: [{ call: 'flows.list_page', args: { params: { q: 'Welcome', starting_after: 'cur_1' } }, expect: { result: { object: 'list', has_more: false, next_cursor: null, live_flows: 3, live_flow_limit: 10, conversions: 212, conversions_text: '212', revenue: 9800000, data: [{ id: 'flw_1', people_in_flow: 1204, people_in_flow_text: '1,204' }] } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/flows', query: { q: 'Welcome', starting_after: 'cur_1' }, no_body: true }] },
  },
  {
    id: 'flows.list_page.unavailable',
    description: 'Flows turned off is a PermissionError (flows_unavailable)',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'flows_unavailable', 'Flows are not turned on for this organisation.')],
    steps: [{ call: 'flows.list_page', args: {}, expect: { error: { class: 'PermissionError', code: 'flows_unavailable', http_status: 403 } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/flows' }] },
  },
  {
    id: 'flows.list_page.period_invalid',
    description: 'A period the API refuses is an InvalidRequestError (period_invalid)',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'period_invalid', 'from must be on or before to.', 'from')],
    steps: [{ call: 'flows.list_page', args: { params: { from: '2026-12-16', to: '2026-12-01' } }, expect: { error: { class: 'InvalidRequestError', code: 'period_invalid', param: 'from', http_status: 422 } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/flows', query: { from: '2026-12-16', to: '2026-12-01' } }] },
  },
  // Flows: one flow
  simple('flows.get', 'GET', FLOWS, ok(flowWire()), { flow_id: FLW }, { object: 'flow', id: FLW, people_in_flow: null, people_in_flow_text: 'Fewer than 10', definition: flowDefinition, approval: { required: false } }),
  noArg('flows.get', { flow_id: '' }, 'flow_id'),
  {
    id: 'flows.get.not_found',
    description: 'An unknown flow is a NotFoundError',
    client: { max_retries: 0 },
    responses: [err(404, 'not_found', 'resource_not_found', 'No flow with this ID.')],
    steps: [{ call: 'flows.get', args: { flow_id: FLW }, expect: { error: { class: 'NotFoundError', http_status: 404 } } }],
    expect: { requests: [{ method: 'GET', path: FLOWS }] },
  },
  {
    id: 'flows.create',
    description: 'flows.create posts the name, description and definition as given (the definition is a map) and returns the draft flow',
    responses: [ok(flowWire({ status: 'draft', live_version_id: null, live_version: null, draft_version_id: FLV, draft_version: 1, published_at: null }), 201)],
    steps: [{ call: 'flows.create', args: { params: { name: 'Welcome series', description: 'New customers', definition: flowDefinition } }, expect: { result: { id: FLW, status: 'draft', draft_version: 1, definition: flowDefinition } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/flows', query: {}, json: { name: 'Welcome series', description: 'New customers', definition: flowDefinition } }] },
  },
  {
    id: 'flows.create.template',
    description: 'flows.create with a template key sends only the given fields',
    responses: [ok(flowWire({ status: 'draft', template_key: 'welcome' }), 201)],
    steps: [{ call: 'flows.create', args: { params: { name: 'From a template', template_key: 'welcome' } }, expect: { result: { template_key: 'welcome' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/flows', json: { name: 'From a template', template_key: 'welcome' } }] },
  },
  {
    id: 'flows.update',
    description: 'flows.update patches the given fields only',
    responses: [ok(flowWire({ name: 'Welcome, shorter', has_unpublished_changes: true }))],
    steps: [{ call: 'flows.update', args: { flow_id: FLW, params: { name: 'Welcome, shorter', canvas: { positions: { stp_wait_1: { x: 10, y: 20 } } } } }, expect: { result: { name: 'Welcome, shorter', has_unpublished_changes: true } } }],
    expect: { requests: [{ method: 'PATCH', path: FLOWS, query: {}, json: { name: 'Welcome, shorter', canvas: { positions: { stp_wait_1: { x: 10, y: 20 } } } } }] },
  },
  noArg('flows.update', { flow_id: '', params: { name: 'x' } }, 'flow_id'),
  simple('flows.archive', 'DELETE', FLOWS, ok(flowWire({ status: 'archived', archived_at: '2026-12-16T09:00:00Z' })), { flow_id: FLW }, { status: 'archived' }),
  {
    id: 'flows.check',
    description: 'flows.check posts the move policy and gives the problems that block publishing',
    responses: [ok({ object: 'flow_check', ok: false, needs_approval: true, problems: [{ code: 'path_without_end', severity: 'error', step_id: 'stp_wait_1', field: null, message: 'This path has no end.' }], people_at_removed_steps: null, livemode: false })],
    steps: [{ call: 'flows.check', args: { flow_id: FLW, params: { move_policy: 'move_at_next_step' } }, expect: { result: { object: 'flow_check', ok: false, needs_approval: true, problems: [{ code: 'path_without_end', severity: 'error', step_id: 'stp_wait_1' }], people_at_removed_steps: null } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/check`, json: { move_policy: 'move_at_next_step' } }] },
  },
  {
    id: 'flows.check.no_params',
    description: 'flows.check without options posts an empty object',
    responses: [ok({ object: 'flow_check', ok: true, needs_approval: false, problems: [], people_at_removed_steps: null, livemode: false })],
    steps: [{ call: 'flows.check', args: { flow_id: FLW }, expect: { result: { ok: true, problems: [] } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/check`, json: {} }] },
  },
  {
    id: 'flows.publish',
    description: 'flows.publish posts the move policy and the note',
    responses: [ok(flowWire({ live_version: 3 }))],
    steps: [{ call: 'flows.publish', args: { flow_id: FLW, params: { move_policy: 'stay', note: 'Shorter wait' } }, expect: { result: { live_version: 3 } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/publish`, json: { move_policy: 'stay', note: 'Shorter wait' } }] },
  },
  {
    id: 'flows.publish.live_flow_limit',
    description: 'Publishing past the plan\'s live flows is a ConflictError (live_flow_limit)',
    client: { max_retries: 0 },
    responses: [err(409, 'conflict', 'live_flow_limit', 'Your plan allows 3 live flows.')],
    steps: [{ call: 'flows.publish', args: { flow_id: FLW }, expect: { error: { class: 'ConflictError', code: 'live_flow_limit', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/publish`, json: {} }] },
  },
  {
    id: 'flows.publish.not_allowed',
    description: 'A role that may not publish is a PermissionError (publish_not_allowed)',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'publish_not_allowed', 'Your role can\'t publish flows.')],
    steps: [{ call: 'flows.publish', args: { flow_id: FLW }, expect: { error: { class: 'PermissionError', code: 'publish_not_allowed', http_status: 403 } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/publish` }] },
  },
  { ...simple('flows.approve', 'POST', `${FLOWS}/approve`, ok(flowWire({ approval: { required: true, submitted_by: 'usr_2', submitted_at: '2026-12-15T09:00:00Z', approved_by: 'usr_1', approved_at: '2026-12-16T09:00:00Z', rejection_reason: null } })), { flow_id: FLW }, { approval: { approved_by: 'usr_1' } }, { no_body: true }) },
  {
    id: 'flows.reject',
    description: 'flows.reject posts the reason',
    responses: [ok(flowWire({ status: 'draft', approval: { required: true, submitted_by: 'usr_2', submitted_at: '2026-12-15T09:00:00Z', approved_by: null, approved_at: null, rejection_reason: 'Wrong discount' } }))],
    steps: [{ call: 'flows.reject', args: { flow_id: FLW, reason: 'Wrong discount' }, expect: { result: { status: 'draft', approval: { rejection_reason: 'Wrong discount' } } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/reject`, json: { reason: 'Wrong discount' } }] },
  },
  noArg('flows.reject', { flow_id: FLW, reason: '' }, 'reason'),
  {
    id: 'flows.reject.not_waiting',
    description: 'Rejecting a flow nobody submitted is a ConflictError (not_waiting_for_approval)',
    client: { max_retries: 0 },
    responses: [err(409, 'conflict', 'not_waiting_for_approval', 'This flow is not waiting for approval.')],
    steps: [{ call: 'flows.reject', args: { flow_id: FLW, reason: 'No' }, expect: { error: { class: 'ConflictError', code: 'not_waiting_for_approval', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/reject` }] },
  },
  { ...simple('flows.pause', 'POST', `${FLOWS}/pause`, ok(flowWire({ status: 'paused', paused_at: '2026-12-16T09:00:00Z' })), { flow_id: FLW }, { status: 'paused' }, { no_body: true }) },
  {
    id: 'flows.pause.not_live',
    description: 'Pausing a flow that is not live is a ConflictError (flow_not_live)',
    client: { max_retries: 0 },
    responses: [err(409, 'conflict', 'flow_not_live', 'Only live flows can be paused.')],
    steps: [{ call: 'flows.pause', args: { flow_id: FLW }, expect: { error: { class: 'ConflictError', code: 'flow_not_live', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/pause` }] },
  },
  { ...simple('flows.resume', 'POST', `${FLOWS}/resume`, ok(flowWire()), { flow_id: FLW }, { status: 'live' }, { no_body: true }) },
  { ...simple('flows.duplicate', 'POST', `${FLOWS}/duplicate`, ok(flowWire({ id: 'flw_copy', name: 'Welcome series (copy)', status: 'draft' }), 201), { flow_id: FLW }, { id: 'flw_copy', status: 'draft' }, { no_body: true }) },
  simple('flows.versions', 'GET', `${FLOWS}/versions`, ok({ object: 'list', data: [flowVersionWire(), flowVersionWire({ id: 'flv_1', version: 1, status: 'retired', people_on_version: null, retired_at: '2026-12-02T09:00:00Z' })] }), { flow_id: FLW }, { object: 'list', data: [{ id: FLV, version: 2, move_policy: 'stay' }, { id: 'flv_1', status: 'retired', people_on_version: null }] }),
  simple('flows.get_version', 'GET', `${FLOWS}/versions/${FLV}`, ok(flowVersionWire()), { flow_id: FLW, version_id: FLV }, { object: 'flow_version', id: FLV, flow_id: FLW, note: 'Shorter wait', definition: flowDefinition }),
  noArg('flows.get_version', { flow_id: FLW, version_id: '' }, 'version_id'),
  { ...simple('flows.restore_version', 'POST', `${FLOWS}/versions/${FLV}/restore`, ok(flowWire({ has_unpublished_changes: true, draft_version: 3 })), { flow_id: FLW, version_id: FLV }, { draft_version: 3 }, { no_body: true }) },
  // Flows: people
  {
    id: 'flows.add_people',
    description: 'flows.add_people posts your customer IDs in the body (never the URL) and never logs them',
    responses: [ok(peopleResult(2, 1))],
    steps: [{ call: 'flows.add_people', args: { flow_id: FLW, customer_ids: [CUSTOMER_ID, 'CUS-2077', 'CUS-404-ZZ'] }, expect: { result: { object: 'flow_people_request', accepted: 2, unknown: 1, livemode: false } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/people`, query: {}, json: { customer_ids: [CUSTOMER_ID, 'CUS-2077', 'CUS-404-ZZ'] } }], logs_exclude: [CUSTOMER_ID, 'CUS-2077', 'CUS-404-ZZ'] },
  },
  {
    id: 'flows.add_people.not_manual',
    description: 'Adding people to a flow that starts on a trigger is a ConflictError (flow_not_manual); the customer ID is never in the message',
    client: { max_retries: 0 },
    responses: [err(409, 'conflict', 'flow_not_manual', 'People can be added by hand only to flows started by hand.')],
    steps: [{ call: 'flows.add_people', args: { flow_id: FLW, customer_ids: [CUSTOMER_ID] }, expect: { error: { class: 'ConflictError', code: 'flow_not_manual', http_status: 409, message_excludes: [CUSTOMER_ID] } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/people` }], logs_exclude: [CUSTOMER_ID] },
  },
  {
    id: 'flows.add_people.not_live',
    description: 'Adding people to a flow that is not live is a ConflictError (flow_not_live)',
    client: { max_retries: 0 },
    responses: [err(409, 'conflict', 'flow_not_live', 'People can be added to live flows only.')],
    steps: [{ call: 'flows.add_people', args: { flow_id: FLW, customer_ids: [CUSTOMER_ID] }, expect: { error: { class: 'ConflictError', code: 'flow_not_live', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/people` }] },
  },
  {
    id: 'flows.add_people.empty_customer_ids',
    description: 'An empty customer_ids list is refused locally (invalid_argument, param customer_ids); nothing is sent',
    steps: [{ call: 'flows.add_people', args: { flow_id: FLW, customer_ids: [] }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'customer_ids', http_status: null } } }],
    expect: { requests: [] },
  },
  noArg('flows.add_people', { flow_id: '', customer_ids: [CUSTOMER_ID] }, 'flow_id'),
  {
    id: 'flows.add_segment',
    description: 'flows.add_segment posts the segment ID',
    responses: [ok(peopleResult(1204, 0))],
    steps: [{ call: 'flows.add_segment', args: { flow_id: FLW, segment_id: SEG }, expect: { result: { accepted: 1204, unknown: 0 } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/people`, json: { segment_id: SEG } }] },
  },
  noArg('flows.add_segment', { flow_id: FLW, segment_id: '' }, 'segment_id'),
  {
    id: 'flows.remove_people',
    description: 'flows.remove_people posts your customer IDs to people/remove',
    responses: [ok(peopleResult(1, 0))],
    steps: [{ call: 'flows.remove_people', args: { flow_id: FLW, customer_ids: [CUSTOMER_ID] }, expect: { result: { accepted: 1, unknown: 0 } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/people/remove`, json: { customer_ids: [CUSTOMER_ID] } }], logs_exclude: [CUSTOMER_ID] },
  },
  {
    id: 'flows.remove_people.empty_customer_ids',
    description: 'flows.remove_people with an empty list is refused locally',
    steps: [{ call: 'flows.remove_people', args: { flow_id: FLW, customer_ids: [] }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'customer_ids', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'flows.remove_everyone',
    description: 'flows.remove_everyone posts everyone: true',
    responses: [ok(peopleResult(310, 0))],
    steps: [{ call: 'flows.remove_everyone', args: { flow_id: FLW }, expect: { result: { accepted: 310 } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/people/remove`, json: { everyone: true } }] },
  },
  // Flows: reports
  {
    id: 'flows.results',
    description: 'flows.results gives the totals, reasons, trend and lift; counts of 1 to 9 and withheld numbers are null with hidden saying why',
    responses: [ok(flowResultsWire)],
    steps: [{ call: 'flows.results', args: { flow_id: FLW, params: { from: '2026-11-17', to: '2026-12-16' } }, expect: { result: { object: 'flow_results', timezone: 'Africa/Lagos', totals: { entered: 1204, control: null, new_paying_customers: null, conversion_rate: 0.176, hidden: { control: 'fewer_than_10', new_paying_customers: 'withheld' } }, ended_by_reason: [{ reason: 'completed', count: 640 }, { count: null, text: 'Fewer than 10' }], not_entered_by_reason: [{ count: null, text: 'Hidden', hidden: { count: 'withheld' } }], trend: [{ converted: null }], lift: { available: false, verdict: 'fewer_than_10' } } } }],
    expect: { requests: [{ method: 'GET', path: `${FLOWS}/results`, query: { from: '2026-11-17', to: '2026-12-16' }, no_body: true }] },
  },
  {
    id: 'flows.results.version',
    description: 'flows.results for one version sends version_id',
    responses: [ok({ ...flowResultsWire, version_id: FLV })],
    steps: [{ call: 'flows.results', args: { flow_id: FLW, params: { version_id: FLV } }, expect: { result: { version_id: FLV } } }],
    expect: { requests: [{ method: 'GET', path: `${FLOWS}/results`, query: { version_id: FLV } }] },
  },
  {
    id: 'flows.performance.version',
    description: 'flows.performance for one version sends version_id with the period',
    responses: [ok({ ...flowPerformanceWire, version_id: FLV })],
    steps: [{ call: 'flows.performance', args: { flow_id: FLW, params: { version_id: FLV, from: '2026-11-17' } }, expect: { result: { version_id: FLV } } }],
    expect: { requests: [{ method: 'GET', path: `${FLOWS}/performance`, query: { version_id: FLV, from: '2026-11-17' }, no_body: true }] },
  },
  simple('flows.performance', 'GET', `${FLOWS}/performance`, ok(flowPerformanceWire), { flow_id: FLW }, { object: 'flow_performance', biggest_drop_step_id: 'stp_wait_1', steps: [{ step_id: 'stp_wait_1', reached: 1204, median_minutes_to_next: 2880, outcomes: [{ outcome: 'moved_on', count: 1100 }] }, { step_id: 'stp_msg_1', left: null, shown: 900, in_present_version: false, hidden: { converted: 'withheld' } }], arrows: [{ people: 1100 }, { to_step_id: null, people: null, text: 'Fewer than 10' }] }),
  {
    id: 'flows.ab_tests',
    description: 'flows.ab_tests gives each split and its paths; small counts are null',
    responses: [ok(flowAbWire)],
    steps: [{ call: 'flows.ab_tests', args: { flow_id: FLW, params: { from: '2026-11-17' } }, expect: { result: { object: 'flow_ab_results', tests: [{ step_id: STP, kind: 'split', verdict: 'not_clear_yet', leader_key: null, paths: [{ key: 'a', control: true, secondary: { taps: 210 } }, { key: 'b', conversions: null, rate: null }] }] } } }],
    expect: { requests: [{ method: 'GET', path: `${FLOWS}/ab-tests`, query: { from: '2026-11-17' }, no_body: true }] },
  },
  {
    id: 'flows.ab_tests.version',
    description: 'flows.ab_tests for one version sends version_id with the period',
    responses: [ok(flowAbWire)],
    steps: [{ call: 'flows.ab_tests', args: { flow_id: FLW, params: { version_id: FLV, from: '2026-11-17', to: '2026-12-16' } }, expect: { result: { object: 'flow_ab_results' } } }],
    expect: { requests: [{ method: 'GET', path: `${FLOWS}/ab-tests`, query: { version_id: FLV, from: '2026-11-17', to: '2026-12-16' }, no_body: true }] },
  },
  {
    id: 'flows.ab_test_breakdown',
    description: 'flows.ab_test_breakdown sends the category in the query',
    responses: [ok(abBreakdownWire)],
    steps: [{ call: 'flows.ab_test_breakdown', args: { flow_id: FLW, step_id: STP, category: 'platform' }, expect: { result: { object: 'ab_breakdown', category: 'platform', rows: [{ value: 'ios', verdict: 'fewer_than_10', paths: [{ key: 'a', conversions: null }] }] } } }],
    expect: { requests: [{ method: 'GET', path: `${FLOWS}/ab-tests/${STP}/breakdown`, query: { category: 'platform' }, no_body: true }] },
  },
  {
    id: 'flows.ab_test_breakdown.version',
    description: 'flows.ab_test_breakdown for one version sends version_id next to the category',
    responses: [ok(abBreakdownWire)],
    steps: [{ call: 'flows.ab_test_breakdown', args: { flow_id: FLW, step_id: STP, category: 'platform', params: { version_id: FLV } }, expect: { result: { object: 'ab_breakdown' } } }],
    expect: { requests: [{ method: 'GET', path: `${FLOWS}/ab-tests/${STP}/breakdown`, query: { category: 'platform', version_id: FLV }, no_body: true }] },
  },
  noArg('flows.ab_test_breakdown', { flow_id: FLW, step_id: '', category: 'platform' }, 'step_id'),
  {
    id: 'flows.pick_ab_test_winner',
    description: 'flows.pick_ab_test_winner posts the path key',
    responses: [ok(flowWire())],
    steps: [{ call: 'flows.pick_ab_test_winner', args: { flow_id: FLW, step_id: STP, path_key: 'b' }, expect: { result: { id: FLW } } }],
    expect: { requests: [{ method: 'POST', path: `${FLOWS}/ab-tests/${STP}/winner`, json: { path_key: 'b' } }] },
  },
  noArg('flows.pick_ab_test_winner', { flow_id: FLW, step_id: STP, path_key: '' }, 'path_key'),
  {
    id: 'flows.breakdown',
    description: 'flows.breakdown sends the category and the period',
    responses: [ok(flowBreakdownWire)],
    steps: [{ call: 'flows.breakdown', args: { flow_id: FLW, category: 'country', params: { to: '2026-12-16' } }, expect: { result: { object: 'flow_breakdown', rows: [{ value: 'NG', rate: 0.182 }, { value: 'GH', entered: null, hidden: { converted: 'withheld' } }] } } }],
    expect: { requests: [{ method: 'GET', path: `${FLOWS}/breakdown`, query: { category: 'country', to: '2026-12-16' }, no_body: true }] },
  },
  {
    id: 'flows.breakdown.version',
    description: 'flows.breakdown for one version sends version_id with the category and the period',
    responses: [ok(flowBreakdownWire)],
    steps: [{ call: 'flows.breakdown', args: { flow_id: FLW, category: 'country', params: { version_id: FLV, to: '2026-12-16' } }, expect: { result: { object: 'flow_breakdown' } } }],
    expect: { requests: [{ method: 'GET', path: `${FLOWS}/breakdown`, query: { category: 'country', version_id: FLV, to: '2026-12-16' }, no_body: true }] },
  },
  noArg('flows.breakdown', { flow_id: FLW, category: '' }, 'category'),
  {
    id: 'flows.export',
    description: 'flows.export returns the CSV text unchanged and never logs it',
    responses: [csv(FLOW_CSV)],
    steps: [{ call: 'flows.export', args: { flow_id: FLW, params: { report: 'steps' } }, expect: { result: { value: FLOW_CSV } } }],
    expect: { requests: [{ method: 'GET', path: `${FLOWS}/export`, query: { report: 'steps' }, no_body: true }], logs_exclude: ['2026-12-15,40'] },
  },
  {
    id: 'flows.export.version',
    description: 'flows.export for one version sends version_id with the report and the period',
    responses: [csv(FLOW_CSV)],
    steps: [{ call: 'flows.export', args: { flow_id: FLW, params: { report: 'ab_tests', version_id: FLV, from: '2026-11-17' } }, expect: { result: { value: FLOW_CSV } } }],
    expect: { requests: [{ method: 'GET', path: `${FLOWS}/export`, query: { report: 'ab_tests', version_id: FLV, from: '2026-11-17' }, no_body: true }] },
  },
  {
    id: 'flows.export.period_too_long',
    description: 'A period the API refuses is an InvalidRequestError, not CSV text',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'period_too_long', 'Choose a period of at most 366 days.', 'from')],
    steps: [{ call: 'flows.export', args: { flow_id: FLW, params: { from: '2024-01-01' } }, expect: { error: { class: 'InvalidRequestError', code: 'period_too_long', http_status: 422 } } }],
    expect: { requests: [{ method: 'GET', path: `${FLOWS}/export`, query: { from: '2024-01-01' } }] },
  },
  // Website messages
  {
    id: 'website_messages.list',
    description: 'website_messages.list pages with starting_after = next_cursor and keeps status and limit',
    responses: [ok(wmPage([wmWire()], true, 'cur_2')), ok(wmPage([wmWire({ id: 'iam_2', status: 'live' })], false, null))],
    steps: [{ call: 'website_messages.list', args: { params: { status: 'live', limit: 1 } }, expect: { result: { items: [{ object: 'website_message', id: WMS, format: 'top_bar' }, { id: 'iam_2' }] } } }],
    expect: {
      requests: [
        { method: 'GET', path: '/v1/website-messages', query: { status: 'live', limit: '1' }, no_body: true },
        { method: 'GET', path: '/v1/website-messages', query: { status: 'live', limit: '1', starting_after: 'cur_2' }, no_body: true },
      ],
    },
  },
  simple('website_messages.list_page', 'GET', '/v1/website-messages', ok(wmPage([wmWire()], false, null)), {}, { object: 'list', has_more: false, live_messages: 1, live_message_limit: 2, data: [{ id: WMS }] }),
  {
    id: 'website_messages.list.q',
    description: 'website_messages.list sends q (name contains, any case) with status on every page',
    responses: [ok(wmPage([wmWire()], true, 'cur_2')), ok(wmPage([wmWire({ id: 'iam_2' })], false, null))],
    steps: [{ call: 'website_messages.list', args: { params: { q: 'Spring Sale', status: 'live' } }, expect: { result: { items: [{ id: WMS }, { id: 'iam_2' }] } } }],
    expect: {
      requests: [
        { method: 'GET', path: '/v1/website-messages', query: { q: 'Spring Sale', status: 'live' }, no_body: true },
        { method: 'GET', path: '/v1/website-messages', query: { q: 'Spring Sale', status: 'live', starting_after: 'cur_2' }, no_body: true },
      ],
    },
  },
  {
    id: 'website_messages.list_page.q',
    description: 'website_messages.list_page sends q as given (percent and underscore are plain characters)',
    responses: [ok(wmPage([], false, null))],
    steps: [{ call: 'website_messages.list_page', args: { params: { q: '50%_off', limit: 5 } }, expect: { result: { object: 'list', has_more: false, data: [] } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/website-messages', query: { q: '50%_off', limit: '5' }, no_body: true }] },
  },
  {
    id: 'website_messages.list_page.unavailable',
    description: 'Website messages turned off is a PermissionError (website_messages_unavailable)',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'website_messages_unavailable', 'Website messages are not turned on for this organisation.')],
    steps: [{ call: 'website_messages.list_page', args: {}, expect: { error: { class: 'PermissionError', code: 'website_messages_unavailable', http_status: 403 } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/website-messages' }] },
  },
  simple('website_messages.get', 'GET', WMSP, ok(wmWire()), { message_id: WMS }, { object: 'website_message', id: WMS, channel: 'web', domains: ['shop.example.ng'], content: { blocks: [{ type: 'text' }] } }),
  noArg('website_messages.get', { message_id: '' }, 'message_id'),
  {
    id: 'website_messages.create',
    description: 'website_messages.create posts the given fields as given (content, trigger and limits are maps)',
    responses: [ok(wmWire({ status: 'draft', published_at: null }), 201)],
    steps: [{ call: 'website_messages.create', args: { params: { name: 'Free delivery bar', format: 'top_bar', content: { blocks: [{ type: 'text', text: 'Free delivery over {{amount}}' }] }, trigger: { type: 'page_load' }, limits: { per_visit: 1 }, domains: ['shop.example.ng'] } }, expect: { result: { id: WMS, status: 'draft' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/website-messages', query: {}, json: { name: 'Free delivery bar', format: 'top_bar', content: { blocks: [{ type: 'text', text: 'Free delivery over {{amount}}' }] }, trigger: { type: 'page_load' }, limits: { per_visit: 1 }, domains: ['shop.example.ng'] } }] },
  },
  {
    id: 'website_messages.update',
    description: 'website_messages.update patches the given fields only',
    responses: [ok(wmWire({ show_on_checkout: true, has_unpublished_changes: true }))],
    steps: [{ call: 'website_messages.update', args: { message_id: WMS, params: { show_on_checkout: true } }, expect: { result: { show_on_checkout: true, has_unpublished_changes: true } } }],
    expect: { requests: [{ method: 'PATCH', path: WMSP, json: { show_on_checkout: true } }] },
  },
  simple('website_messages.archive', 'DELETE', WMSP, ok(wmWire({ status: 'archived', archived_at: '2026-12-16T09:00:00Z' })), { message_id: WMS }, { status: 'archived' }),
  simple('website_messages.versions', 'GET', `${WMSP}/versions`, ok({ object: 'list', data: [{ object: 'website_message_version', id: 'iav_1', message_id: WMS, version: 3, snapshot: { format: 'top_bar', content: { headline: 'Spring sale' } }, published_by: 'usr_1', approved_by: null, created_at: '2026-12-05T10:00:00Z', livemode: false }] }), { message_id: WMS }, { object: 'list', data: [{ object: 'website_message_version', id: 'iav_1', message_id: WMS, version: 3, snapshot: { format: 'top_bar' }, published_by: 'usr_1', approved_by: null, created_at: '2026-12-05T10:00:00Z', livemode: false }] }),
  simple('website_messages.checks', 'GET', `${WMSP}/checks`, ok({ object: 'website_message_checks', ready: false, approval_required: true, problems: [{ path: 'content.en.headline', code: 'placeholder_unfilled', severity: 'error', message: 'Fill in {{amount}}.' }, { path: 'translations.fr', code: 'translation_missing', severity: 'warning', message: 'French has no headline.' }], language_summary: 'English, French', livemode: false }), { message_id: WMS }, { object: 'website_message_checks', ready: false, approval_required: true, problems: [{ path: 'content.en.headline', code: 'placeholder_unfilled', severity: 'error', message: 'Fill in {{amount}}.' }, { path: 'translations.fr', severity: 'warning' }], language_summary: 'English, French', livemode: false }),
  { ...simple('website_messages.publish', 'POST', `${WMSP}/publish`, ok(wmWire()), { message_id: WMS }, { status: 'live' }, { no_body: true }) },
  { ...simple('website_messages.approve', 'POST', `${WMSP}/approve`, ok(wmWire({ approved_by: 'usr_1' })), { message_id: WMS }, { approved_by: 'usr_1' }, { no_body: true }) },
  { ...simple('website_messages.pause', 'POST', `${WMSP}/pause`, ok(wmWire({ status: 'paused' })), { message_id: WMS }, { status: 'paused' }, { no_body: true }) },
  { ...simple('website_messages.end', 'POST', `${WMSP}/end`, ok(wmWire({ status: 'ended', ended_at: '2026-12-16T09:00:00Z' })), { message_id: WMS }, { status: 'ended' }, { no_body: true }) },
  { ...simple('website_messages.duplicate', 'POST', `${WMSP}/duplicate`, ok(wmWire({ id: 'iam_copy', status: 'draft' }), 201), { message_id: WMS }, { id: 'iam_copy' }, { no_body: true }) },
  {
    id: 'website_messages.reject',
    description: 'website_messages.reject posts the reason',
    responses: [ok(wmWire({ status: 'draft', rejection_reason: 'Typo' }))],
    steps: [{ call: 'website_messages.reject', args: { message_id: WMS, reason: 'Typo' }, expect: { result: { rejection_reason: 'Typo' } } }],
    expect: { requests: [{ method: 'POST', path: `${WMSP}/reject`, json: { reason: 'Typo' } }] },
  },
  {
    id: 'website_messages.pick_winner',
    description: 'website_messages.pick_winner posts the variant',
    responses: [ok(wmWire({ experiment: { winner: 'b' } }))],
    steps: [{ call: 'website_messages.pick_winner', args: { message_id: WMS, variant: 'b' }, expect: { result: { experiment: { winner: 'b' } } } }],
    expect: { requests: [{ method: 'POST', path: `${WMSP}/winner`, json: { variant: 'b' } }] },
  },
  noArg('website_messages.pick_winner', { message_id: WMS, variant: '' }, 'variant'),
  {
    id: 'website_messages.results',
    description: 'website_messages.results gives the totals, versions and pages; counts of people under 10 are null',
    responses: [ok(wmResultsWire)],
    steps: [{ call: 'website_messages.results', args: { message_id: WMS, params: { from: '2026-11-17', to: '2026-12-16' } }, expect: { result: { object: 'website_message_results', totals: { views: 15400, answers: null, new_paying_customers: null, not_tracked_visits: 2100 }, variants: [{ key: 'a' }], pages: [{ key: '/products', new_paying_customers: 12 }], verdict: 'not_enough_people' } } }],
    expect: { requests: [{ method: 'GET', path: `${WMSP}/results`, query: { from: '2026-11-17', to: '2026-12-16' }, no_body: true }] },
  },
  {
    id: 'website_messages.ab_breakdown',
    description: 'website_messages.ab_breakdown sends the category',
    responses: [ok(wmBreakdownWire)],
    steps: [{ call: 'website_messages.ab_breakdown', args: { message_id: WMS, category: 'source' }, expect: { result: { object: 'website_message_ab_breakdown', rows: [{ value: 'instagram', paths: [{ key: 'a', conversions: null, rate: null }] }] } } }],
    expect: { requests: [{ method: 'GET', path: `${WMSP}/results/breakdown`, query: { category: 'source' }, no_body: true }] },
  },
  // Discount code lists
  simple('discount_code_lists.list', 'GET', '/v1/discount-code-lists', ok({ object: 'list', data: [dclWire(), dclWire({ id: 'dcl_2', status: 'empty', available: 0 })] }), {}, { object: 'list', data: [{ id: DCL, status: 'active' }, { id: 'dcl_2', status: 'empty' }] }),
  simple('discount_code_lists.get', 'GET', DCLP, ok(dclWire()), { list_id: DCL }, { object: 'discount_code_list', id: DCL, available: 480, low_codes_alert: 50 }),
  noArg('discount_code_lists.get', { list_id: '' }, 'list_id'),
  {
    id: 'discount_code_lists.create',
    description: 'discount_code_lists.create posts the name and the alert level',
    responses: [ok(dclWire({ total: 0, available: 0, assigned: 0, status: 'empty' }), 201)],
    steps: [{ call: 'discount_code_lists.create', args: { params: { name: 'December 10% off', low_codes_alert: 50 } }, expect: { result: { id: DCL, status: 'empty' } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/discount-code-lists', json: { name: 'December 10% off', low_codes_alert: 50 } }] },
  },
  {
    id: 'discount_code_lists.update',
    description: 'discount_code_lists.update patches the given fields only',
    responses: [ok(dclWire({ low_codes_alert: 20 }))],
    steps: [{ call: 'discount_code_lists.update', args: { list_id: DCL, params: { low_codes_alert: 20 } }, expect: { result: { low_codes_alert: 20 } } }],
    expect: { requests: [{ method: 'PATCH', path: DCLP, json: { low_codes_alert: 20 } }] },
  },
  {
    id: 'discount_code_lists.delete',
    description: 'discount_code_lists.delete returns nothing on 204',
    responses: [{ status: 204, headers: { 'x-request-id': 'req_ok' } }],
    steps: [{ call: 'discount_code_lists.delete', args: { list_id: DCL }, expect: { result: null } }],
    expect: { requests: [{ method: 'DELETE', path: DCLP, query: {}, no_body: true }] },
  },
  {
    id: 'discount_code_lists.add_codes',
    description: 'discount_code_lists.add_codes posts the codes and gives counts and row numbers, never codes; the codes are never logged',
    responses: [ok({ object: 'discount_code_upload', added: 2, duplicates: 1, refused: 1, refused_by_reason: { looks_personal: 1 }, refused_rows: { looks_personal: [4] }, list: dclWire({ total: 502, available: 482 }), livemode: false })],
    steps: [{ call: 'discount_code_lists.add_codes', args: { list_id: DCL, codes: ['XMAS-7Q2A', 'XMAS-9KD3', 'XMAS-7Q2A', '08031234567'] }, expect: { result: { object: 'discount_code_upload', added: 2, duplicates: 1, refused: 1, refused_by_reason: { looks_personal: 1 }, refused_rows: { looks_personal: [4] }, list: { id: DCL, total: 502 } } } }],
    expect: { requests: [{ method: 'POST', path: `${DCLP}/codes`, json: { codes: ['XMAS-7Q2A', 'XMAS-9KD3', 'XMAS-7Q2A', '08031234567'] } }], logs_exclude: ['XMAS-7Q2A', '08031234567'] },
  },
  {
    id: 'discount_code_lists.add_codes.empty_codes',
    description: 'An empty codes list is refused locally (invalid_argument, param codes); nothing is sent',
    steps: [{ call: 'discount_code_lists.add_codes', args: { list_id: DCL, codes: [] }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'codes', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'discount_code_lists.add_codes.too_many',
    description: 'Past the list\'s limit is an InvalidRequestError (too_many_codes)',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'too_many_codes', 'A list holds at most 100,000 codes.', 'codes')],
    steps: [{ call: 'discount_code_lists.add_codes', args: { list_id: DCL, codes: ['XMAS-1'] }, expect: { error: { class: 'InvalidRequestError', code: 'too_many_codes', param: 'codes', http_status: 422, message_excludes: ['XMAS-1'] } } }],
    expect: { requests: [{ method: 'POST', path: `${DCLP}/codes` }], logs_exclude: ['XMAS-1'] },
  },
  // Customer imports
  {
    id: 'customer_imports.import_rows',
    description: 'customer_imports.import_rows posts the rows (customer IDs, dates, attributes, payments) in the body and never logs them',
    responses: [ok(cimWire())],
    steps: [{ call: 'customer_imports.import_rows', args: { rows: [{ customer_id: CUSTOMER_ID, customer_since: '2024-03-01T00:00:00Z', attributes: { plan: 'gold' }, payments: [{ amount_minor: 250000, currency: 'NGN', paid_at: '2026-11-02T10:00:00Z' }] }, { customer_id: 'CUS-2077' }] }, expect: { result: { object: 'customer_import', id: CIM, source: 'api', status: 'queued', total_rows: 2 } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/customer-imports/rows', query: {}, json: { rows: [{ customer_id: CUSTOMER_ID, customer_since: '2024-03-01T00:00:00Z', attributes: { plan: 'gold' }, payments: [{ amount_minor: 250000, currency: 'NGN', paid_at: '2026-11-02T10:00:00Z' }] }, { customer_id: 'CUS-2077' }] } }], logs_exclude: [CUSTOMER_ID, 'CUS-2077', 'gold'] },
  },
  {
    id: 'customer_imports.import_rows.empty_rows',
    description: 'An empty rows list is refused locally (invalid_argument, param rows); nothing is sent',
    steps: [{ call: 'customer_imports.import_rows', args: { rows: [] }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'rows', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'customer_imports.import_rows.attribute_not_allowed',
    description: 'An attribute holding a contact detail is refused by the API (attribute_not_allowed); never in the message or the logs',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'attribute_not_allowed', 'Attributes never hold names or contact details.', 'rows')],
    steps: [{ call: 'customer_imports.import_rows', args: { rows: [{ customer_id: CUSTOMER_ID, attributes: { contact: 'ada.obi@example.com' } }] }, expect: { error: { class: 'InvalidRequestError', code: 'attribute_not_allowed', http_status: 422, message_excludes: ['ada.obi@example.com', CUSTOMER_ID] } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/customer-imports/rows' }], logs_exclude: ['ada.obi@example.com', CUSTOMER_ID] },
  },
  simple('customer_imports.list', 'GET', '/v1/customer-imports', ok({ object: 'list', data: [cimWire({ status: 'done', processed_rows: 2, customers_added: 1, customers_updated: 1, payments_added: 1, finished_at: '2026-12-16T09:01:00Z' }), cimWire({ id: 'cim_2', source: 'wordpress', status: 'refused', refusal: 'The file has an email column.', refusal_code: 'contact_details_column' })] }), {}, { object: 'list', data: [{ id: CIM, status: 'done', customers_added: 1 }, { id: 'cim_2', source: 'wordpress', refusal_code: 'contact_details_column' }] }),
  simple('customer_imports.get', 'GET', `/v1/customer-imports/${CIM}`, ok(cimWire({ status: 'running', processed_rows: 1, refused: 1, refused_by_reason: { bad_date: 1 }, refused_rows: { bad_date: [2] } })), { import_id: CIM }, { status: 'running', refused_by_reason: { bad_date: 1 }, refused_rows: { bad_date: [2] } }),
  noArg('customer_imports.get', { import_id: '' }, 'import_id'),
]);

// ---------------------------------------------------------------------------------------------
// Uninstalls reported by the business's server (SPEC 37) and cart events from it (SPEC 38)
const APP = 'app_01JCK8Z9V7Q4M2N6P8R0S2T4AP';
const INST = '6a1f0c2e-0000-4000-8000-000000000001';
const INST2 = '6a1f0c2e-0000-4000-8000-000000000002';
const UCR = 'ucr_01JCK8Z9V7Q4M2N6P8R0S2T4UC';
const PUSH_POST = { method: 'POST', path: '/v1/installations/push-results' };
const pushOut = (outcomes) => ok({ object: 'push_results', results: outcomes.map(([installation_id, outcome], index) => ({ index, installation_id, outcome })), livemode: false });
const pushItem = (over = {}) => ({ app_id: APP, installation_id: INST, result: 'unregistered', observed_at: '2026-10-26T11:58:00Z', ...over });
const checkRequestWire = (over = {}) => ({
  object: 'uninstall_check_request',
  id: UCR,
  app_id: APP,
  platform: 'ios',
  status: 'partly_answered',
  reason: 'schedule',
  sent_at: '2026-10-26T10:00:00Z',
  respond_by: '2026-10-27T10:00:00Z',
  installations_count: 2,
  answered_count: 1,
  installations: [
    { installation_id: INST, answered: true, result: 'unregistered' },
    { installation_id: INST2, answered: false, result: null },
  ],
  livemode: false,
  ...over,
});
const SETTINGS_PATCH = { method: 'PATCH', path: `/v1/apps/${APP}/sdk-settings` };
const trackingStatusWire = (over = {}) => ({
  object: 'uninstall_tracking_status',
  app_id: APP,
  enabled: true,
  routes: { server_reports: true, server_check_requests: false, clikgate_push: false, clikgate_push_choice: false },
  has_push_credentials: false,
  webhook_subscribed: true,
  last_report_at: '2026-10-26T11:58:00Z',
  last_request_at: null,
  requests_paused: false,
  open_requests: 0,
  answer_rate_7d: null,
  uninstalls_by_source_30d: { server_report: 12 },
  livemode: false,
  ...over,
});
const appWithTracking = (tracking) => ({
  id: APP,
  object: 'app',
  platform: 'android',
  name: 'Shop',
  sdk_settings: { deferred_deep_linking: true, uninstall_tracking: { ...tracking, confirm_after_consecutive_unregistered: 1, check_existing_users: true }, push_sending: { clikgate_sends: false } },
  livemode: false,
});
const helper = (call, id, description, args, value) => ({
  id: `uninstall_reports.${id}`,
  description,
  steps: [{ call, args, expect: { result: { value } } }],
  expect: { requests: [] },
});
add('uninstall_reports', 'Uninstalls reported by the business server: push results, check requests, the provider helpers and the app\'s uninstall tracking settings (SPEC 37)', [
  {
    id: 'uninstall_reports.report_uninstalled',
    description: 'reportUninstalled sends one unregistered item (an observed_at string passed through unchanged) with a random idempotency key, and returns its outcome',
    responses: [pushOut([[INST, 'applied']])],
    steps: [{ call: 'installations.report_uninstalled', args: { installation_id: INST, app_id: APP, observed_at: '2026-10-26T11:58:00Z', provider: 'apns' }, expect: { result: { index: 0, installation_id: INST, outcome: 'applied' } } }],
    expect: { requests: [{ ...PUSH_POST, query: {}, headers: { 'idempotency-key': { $uuid4: true } }, json: { results: [pushItem({ provider: 'apns' })] } }] },
  },
  {
    id: 'uninstall_reports.observed_at_defaults_to_now',
    description: 'Without observed_at the SDK clock\'s now is sent; unset optional fields are omitted',
    responses: [pushOut([[INST, 'applied']])],
    steps: [{ call: 'installations.report_uninstalled', args: { installation_id: INST, app_id: APP } }],
    expect: { requests: [{ ...PUSH_POST, json: { results: [pushItem({ observed_at: '2026-10-26T12:00:00Z' })] } }] },
  },
  {
    id: 'uninstall_reports.still_installed_answers_a_request',
    description: 'reportStillInstalled sends still_installed with the check request ID',
    responses: [pushOut([[INST, 'applied']])],
    steps: [{ call: 'installations.report_still_installed', args: { installation_id: INST, app_id: APP, observed_at: '2026-10-26T11:58:00Z', provider: 'fcm', check_request_id: UCR }, expect: { result: { outcome: 'applied' } } }],
    expect: { requests: [{ ...PUSH_POST, json: { results: [pushItem({ result: 'still_installed', provider: 'fcm', check_request_id: UCR })] } }] },
  },
  {
    id: 'uninstall_reports.no_push_token',
    description: 'reportNoPushToken sends no_push_token with the check request ID',
    responses: [pushOut([[INST, 'applied']])],
    steps: [{ call: 'installations.report_no_push_token', args: { installation_id: INST, app_id: APP, check_request_id: UCR } }],
    expect: { requests: [{ ...PUSH_POST, json: { results: [pushItem({ result: 'no_push_token', observed_at: '2026-10-26T12:00:00Z', check_request_id: UCR })] } }] },
  },
  {
    id: 'uninstall_reports.batch_outcomes',
    description: 'reportPushResults sends the items as given and returns every outcome typed; one bad item does not throw',
    responses: [pushOut([[INST, 'applied'], [INST2, 'stale'], ['6a1f0c2e-0000-4000-8000-000000000003', 'unknown_installation'], ['6a1f0c2e-0000-4000-8000-000000000004', 'duplicate'], ['6a1f0c2e-0000-4000-8000-000000000005', 'route_off']])],
    steps: [
      {
        call: 'installations.report_push_results',
        args: {
          items: [
            pushItem({ provider: 'apns' }),
            pushItem({ installation_id: INST2, result: 'still_installed' }),
            pushItem({ installation_id: '6a1f0c2e-0000-4000-8000-000000000003' }),
            pushItem({ installation_id: '6a1f0c2e-0000-4000-8000-000000000004' }),
            pushItem({ installation_id: '6a1f0c2e-0000-4000-8000-000000000005' }),
          ],
        },
        expect: {
          result: {
            object: 'push_results',
            results: [
              { index: 0, installation_id: INST, outcome: 'applied' },
              { index: 1, installation_id: INST2, outcome: 'stale' },
              { index: 2, outcome: 'unknown_installation' },
              { index: 3, outcome: 'duplicate' },
              { index: 4, outcome: 'route_off' },
            ],
          },
        },
      },
    ],
    expect: {
      requests: [
        {
          ...PUSH_POST,
          json: {
            results: [
              pushItem({ provider: 'apns' }),
              pushItem({ installation_id: INST2, result: 'still_installed' }),
              pushItem({ installation_id: '6a1f0c2e-0000-4000-8000-000000000003' }),
              pushItem({ installation_id: '6a1f0c2e-0000-4000-8000-000000000004' }),
              pushItem({ installation_id: '6a1f0c2e-0000-4000-8000-000000000005' }),
            ],
          },
        },
      ],
    },
  },
  {
    id: 'uninstall_reports.too_many_items',
    description: 'More than 500 items is refused locally (too_many_items, param items); nothing is sent and nothing is split',
    steps: [{ call: 'installations.report_push_results', args: { items: Array.from({ length: 501 }, () => pushItem()) }, expect: { error: { class: 'InvalidRequestError', code: 'too_many_items', param: 'items', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'uninstall_reports.five_hundred_items',
    description: '500 items are sent in one request',
    responses: [pushOut(Array.from({ length: 500 }, () => [INST, 'duplicate']))],
    steps: [{ call: 'installations.report_push_results', args: { items: Array.from({ length: 500 }, () => pushItem()) } }],
    expect: { requests: [{ ...PUSH_POST, json: { results: Array.from({ length: 500 }, () => pushItem()) } }] },
  },
  {
    id: 'uninstall_reports.no_items',
    description: 'No items is invalid_argument (param items); nothing is sent',
    steps: [{ call: 'installations.report_push_results', args: { items: [] }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'items', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'uninstall_reports.empty_installation_id',
    description: 'An empty installation ID is invalid_argument (param installation_id); nothing is sent',
    steps: [{ call: 'installations.report_uninstalled', args: { installation_id: '', app_id: APP }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'installation_id', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'uninstall_reports.empty_app_id',
    description: 'An empty app ID is invalid_argument (param app_id); nothing is sent',
    steps: [{ call: 'installations.report_still_installed', args: { installation_id: INST, app_id: '' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'app_id', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'uninstall_reports.retry_reuses_key',
    description: 'A 503 then 200: the retry reuses the idempotency key and body (SPEC 6, 7)',
    responses: [srv(), pushOut([[INST, 'applied']])],
    steps: [{ call: 'installations.report_uninstalled', args: { installation_id: INST, app_id: APP, observed_at: '2026-10-26T11:58:00Z' }, expect: { result: { outcome: 'applied' } } }],
    expect: { requests: [{ ...PUSH_POST, headers: { 'idempotency-key': { $uuid4: true } }, json: { results: [pushItem()] } }, { ...PUSH_POST, idempotency_key_same_as: 0, json: { results: [pushItem()] } }], sleeps_ms: [250] },
  },
  {
    id: 'uninstall_reports.unknown_field',
    description: 'The API\'s 422 unknown_field is an InvalidRequestError; the installation ID and the planted values never reach the error message, on_error or the logs',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'unknown_field', 'This field is not accepted.', 'results.0.token')],
    steps: [{ call: 'installations.report_uninstalled', args: { installation_id: INST, app_id: APP, observed_at: '2026-10-26T11:58:00Z' }, expect: { error: { class: 'InvalidRequestError', code: 'unknown_field', http_status: 422, message_excludes: [INST] } } }],
    expect: { requests: [{ ...PUSH_POST, json: { results: [pushItem()] } }], logs_exclude: [INST] },
  },
  {
    id: 'uninstall_reports.permission',
    description: 'A key without installs:write gets 403, a PermissionError',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'insufficient_scope', 'This API key needs the installs:write scope.')],
    steps: [{ call: 'installations.report_uninstalled', args: { installation_id: INST, app_id: APP }, expect: { error: { class: 'PermissionError', code: 'insufficient_scope', http_status: 403 } } }],
    expect: { requests: [PUSH_POST] },
  },
  {
    id: 'uninstall_reports.forward_compatible',
    description: 'An outcome value this SDK release does not know, and unknown fields, parse without failing (SPEC 23.3)',
    responses: [ok({ object: 'push_results', results: [{ index: 0, installation_id: INST, outcome: 'queued_for_review', note: 'new' }], livemode: false, extra: true })],
    steps: [{ call: 'installations.report_uninstalled', args: { installation_id: INST, app_id: APP }, expect: { result: { index: 0, installation_id: INST, outcome: 'queued_for_review' } } }],
    expect: { requests: [PUSH_POST] },
  },
  {
    id: 'uninstall_reports.get_check_request',
    description: 'getCheckRequest fetches a request with its answers',
    responses: [ok(checkRequestWire())],
    steps: [{ call: 'installations.get_check_request', args: { request_id: UCR }, expect: { result: { id: UCR, status: 'partly_answered', reason: 'schedule', answered_count: 1, installations: [{ installation_id: INST, answered: true, result: 'unregistered' }, { installation_id: INST2, answered: false, result: null }] } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/uninstall-check-requests/${UCR}`, query: {}, no_body: true, absent_headers: ['idempotency-key'] }] },
  },
  {
    id: 'uninstall_reports.get_uninstall_tracking',
    description: 'getUninstallTracking fetches the app\'s uninstall tracking status: the switch, each route and what arrived',
    responses: [ok(trackingStatusWire())],
    steps: [{ call: 'installations.get_uninstall_tracking', args: { app_id: APP }, expect: { result: { object: 'uninstall_tracking_status', app_id: APP, enabled: true, routes: { server_reports: true, server_check_requests: false, clikgate_push: false, clikgate_push_choice: false }, webhook_subscribed: true, open_requests: 0, uninstalls_by_source_30d: { server_report: 12 } } } }],
    expect: { requests: [{ method: 'GET', path: `/v1/apps/${APP}/uninstall-tracking`, query: {}, no_body: true, absent_headers: ['idempotency-key'] }] },
  },
  {
    id: 'uninstall_reports.update_uninstall_tracking',
    description: 'updateUninstallTracking sends only the given settings under uninstall_tracking (routes nested, off as false) with a random idempotency key, and returns the stored settings',
    responses: [ok(appWithTracking({ enabled: true, routes: { server_reports: true, server_check_requests: false, clikgate_push: false } }))],
    steps: [{ call: 'installations.update_uninstall_tracking', args: { app_id: APP, enabled: true, server_reports: true, server_check_requests: false, clikgate_push: 'off' }, expect: { result: { enabled: true, routes: { server_reports: true, server_check_requests: false, clikgate_push: false } } } }],
    expect: { requests: [{ ...SETTINGS_PATCH, query: {}, headers: { 'idempotency-key': { $uuid4: true } }, json: { uninstall_tracking: { enabled: true, routes: { server_reports: true, server_check_requests: false, clikgate_push: false } } } }] },
  },
  {
    id: 'uninstall_reports.update_uninstall_tracking_follow_keys',
    description: 'clikgate_push follow_keys is sent as null (on while the app has push keys); unset settings are omitted',
    responses: [ok(appWithTracking({ enabled: true, routes: { server_reports: true, server_check_requests: true, clikgate_push: null } }))],
    steps: [{ call: 'installations.update_uninstall_tracking', args: { app_id: APP, clikgate_push: 'follow_keys' }, expect: { result: { enabled: true, routes: { clikgate_push: null } } } }],
    expect: { requests: [{ ...SETTINGS_PATCH, json: { uninstall_tracking: { routes: { clikgate_push: null } } } }] },
  },
  {
    id: 'uninstall_reports.update_uninstall_tracking_on',
    description: 'clikgate_push on is sent as true',
    responses: [ok(appWithTracking({ enabled: true, routes: { server_reports: false, server_check_requests: false, clikgate_push: true } }))],
    steps: [{ call: 'installations.update_uninstall_tracking', args: { app_id: APP, clikgate_push: 'on' }, expect: { result: { routes: { clikgate_push: true } } } }],
    expect: { requests: [{ ...SETTINGS_PATCH, json: { uninstall_tracking: { routes: { clikgate_push: true } } } }] },
  },
  {
    id: 'uninstall_reports.update_uninstall_tracking_switch_only',
    description: 'Only the switch: no routes object is sent',
    responses: [ok(appWithTracking({ enabled: false, routes: { server_reports: true, server_check_requests: true, clikgate_push: null } }))],
    steps: [{ call: 'installations.update_uninstall_tracking', args: { app_id: APP, enabled: false }, expect: { result: { enabled: false } } }],
    expect: { requests: [{ ...SETTINGS_PATCH, json: { uninstall_tracking: { enabled: false } } }] },
  },
  {
    id: 'uninstall_reports.update_uninstall_tracking_nothing',
    description: 'No setting given is invalid_argument (param settings); nothing is sent',
    steps: [{ call: 'installations.update_uninstall_tracking', args: { app_id: APP }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'settings', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'uninstall_reports.update_uninstall_tracking_bad_choice',
    description: 'A clikgate_push other than on, off or follow_keys is invalid_argument (param clikgate_push); nothing is sent',
    steps: [{ call: 'installations.update_uninstall_tracking', args: { app_id: APP, clikgate_push: 'maybe' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'clikgate_push', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'uninstall_reports.update_uninstall_tracking_empty_app_id',
    description: 'An empty app ID is invalid_argument (param app_id); nothing is sent',
    steps: [{ call: 'installations.update_uninstall_tracking', args: { app_id: '', enabled: true }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'app_id', http_status: null } } }],
    expect: { requests: [] },
  },
  {
    id: 'uninstall_reports.update_uninstall_tracking_permission',
    description: 'A key without apps:manage gets 403, a PermissionError',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'insufficient_scope', 'This API key needs the apps:manage scope.')],
    steps: [{ call: 'installations.update_uninstall_tracking', args: { app_id: APP, enabled: true }, expect: { error: { class: 'PermissionError', code: 'insufficient_scope', http_status: 403 } } }],
    expect: { requests: [SETTINGS_PATCH] },
  },
  helper('installations.push_result_from_apns', 'apns.unregistered', 'APNs 410 with reason Unregistered is unregistered', { status: 410, body: '{"reason":"Unregistered","timestamp":1793015880000}' }, 'unregistered'),
  helper('installations.push_result_from_apns', 'apns.unregistered_map', 'A parsed APNs body works the same', { status: 410, body: { reason: 'Unregistered' } }, 'unregistered'),
  helper('installations.push_result_from_apns', 'apns.410_other_reason', 'APNs 410 with another reason is other', { status: 410, body: '{"reason":"ExpiredToken"}' }, 'other'),
  helper('installations.push_result_from_apns', 'apns.delivered', 'APNs 200 is delivered', { status: 200, body: null }, 'delivered'),
  helper('installations.push_result_from_apns', 'apns.bad_device_token', 'APNs 400 BadDeviceToken is other (never reported as an uninstall)', { status: 400, body: '{"reason":"BadDeviceToken"}' }, 'other'),
  helper('installations.push_result_from_apns', 'apns.not_json', 'A body that is not JSON is other', { status: 410, body: 'Unregistered' }, 'other'),
  helper('installations.push_result_from_apns', 'apns.server_error', 'APNs 500 is other', { status: 500, body: '{"reason":"InternalServerError"}' }, 'other'),
  helper('installations.push_result_from_fcm', 'fcm.unregistered', 'FCM UNREGISTERED is unregistered', { error: 'UNREGISTERED' }, 'unregistered'),
  helper('installations.push_result_from_fcm', 'fcm.not_found', 'FCM NOT_FOUND is unregistered (any case)', { error: 'not_found' }, 'unregistered'),
  helper('installations.push_result_from_fcm', 'fcm.admin_code', 'The Firebase Admin SDK code is unregistered, with or without the messaging/ prefix', { error: 'messaging/registration-token-not-registered' }, 'unregistered'),
  helper('installations.push_result_from_fcm', 'fcm.admin_code_bare', 'The Firebase Admin SDK code without its prefix is unregistered', { error: 'registration-token-not-registered' }, 'unregistered'),
  helper('installations.push_result_from_fcm', 'fcm.v1_body', 'An FCM HTTP v1 error body: the errorCode in details wins', { error: { error: { code: 404, status: 'NOT_FOUND', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }] } } }, 'unregistered'),
  helper('installations.push_result_from_fcm', 'fcm.v1_body_status', 'An FCM HTTP v1 error body without details: error.status is read', { error: { error: { code: 404, status: 'NOT_FOUND' } } }, 'unregistered'),
  helper('installations.push_result_from_fcm', 'fcm.v1_body_other', 'An FCM HTTP v1 error body for a quota is other', { error: { error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'QUOTA_EXCEEDED' }] } } }, 'other'),
  helper('installations.push_result_from_fcm', 'fcm.invalid_argument', 'INVALID_ARGUMENT is other', { error: 'INVALID_ARGUMENT' }, 'other'),
  helper('installations.push_result_from_fcm', 'fcm.quota', 'QUOTA_EXCEEDED is other', { error: 'QUOTA_EXCEEDED' }, 'other'),
  helper('installations.push_result_from_fcm', 'fcm.unavailable', 'UNAVAILABLE is other', { error: 'UNAVAILABLE' }, 'other'),
  helper('installations.push_result_from_fcm', 'fcm.success', 'No error is delivered', { error: null }, 'delivered'),
  helper('installations.push_result_from_fcm', 'fcm.success_empty', 'An empty string is delivered', { error: '' }, 'delivered'),
  helper('installations.push_result_from_fcm', 'fcm.empty_map', 'A map with neither errorCode nor status is other', { error: { error: { code: 500 } } }, 'other'),
]);

const CART_POST = { method: 'POST', path: '/v1/carts/events' };
const cartOut = (over = {}) => ok({ object: 'cart_events', accepted: 1, duplicates: 0, dropped: 0, not_stored: null, livemode: false, ...over });
const cartEvent = (over = {}) => ({ event_id: 'cart-7f3a9c21', type: 'add_to_cart', product_id: 'sku_123', quantity: 2, unit_amount_minor: 450000, currency: 'NGN', occurred_at: '2026-10-26T11:30:00Z', ...over });
const CART_CUSTOMER = 'CUS-CART-1042';
add('cart_events', 'Cart events from the business server (SPEC 38)', [
  {
    id: 'cart_events.report',
    description: 'reportEvents sends the customer ID and the events as given, with a random idempotency key, and returns the typed result',
    responses: [cartOut({ accepted: 2 })],
    steps: [
      {
        call: 'carts.report_events',
        args: { customer_id: CART_CUSTOMER, events: [cartEvent(), cartEvent({ event_id: 'cart-7f3a9c22', type: 'checkout_started', product_id: null, quantity: null, unit_amount_minor: null, currency: null })] },
        expect: { result: { object: 'cart_events', accepted: 2, duplicates: 0, dropped: 0, not_stored: null } },
      },
    ],
    expect: {
      requests: [
        {
          ...CART_POST,
          query: {},
          headers: { 'idempotency-key': { $uuid4: true } },
          json: { customer_id: CART_CUSTOMER, events: [cartEvent(), { event_id: 'cart-7f3a9c22', type: 'checkout_started', occurred_at: '2026-10-26T11:30:00Z' }] },
        },
      ],
      logs_exclude: [CART_CUSTOMER],
    },
  },
  {
    id: 'cart_events.click_id_and_consent',
    description: 'With a click ID and consent; occurred_at defaults to the SDK clock\'s now',
    responses: [cartOut()],
    steps: [{ call: 'carts.report_events', args: { click_id: CLICK, consent: { analytics: 'granted', attribution: 'granted', ad_user_data: 'denied', ad_personalization: 'denied' }, events: [{ event_id: 'cart-viewed-001', type: 'cart_viewed' }] } }],
    expect: { requests: [{ ...CART_POST, json: { click_id: CLICK, consent: { analytics: 'granted', attribution: 'granted', ad_user_data: 'denied', ad_personalization: 'denied' }, events: [{ event_id: 'cart-viewed-001', type: 'cart_viewed', occurred_at: '2026-10-26T12:00:00Z' }] } }] },
  },
  {
    id: 'cart_events.not_stored',
    description: 'not_stored is returned as a string; a value this SDK release does not know parses (SPEC 23.3)',
    responses: [cartOut({ accepted: 0, not_stored: 'consent_denied' }), cartOut({ accepted: 0, not_stored: 'paused_for_review' })],
    steps: [
      { call: 'carts.report_events', args: { customer_id: CART_CUSTOMER, events: [cartEvent()] }, expect: { result: { accepted: 0, not_stored: 'consent_denied' } } },
      { call: 'carts.report_events', args: { customer_id: CART_CUSTOMER, events: [cartEvent()] }, expect: { result: { not_stored: 'paused_for_review' } } },
    ],
    expect: { requests: [CART_POST, CART_POST], logs_exclude: [CART_CUSTOMER] },
  },
  {
    id: 'cart_events.no_events',
    description: 'No events is invalid_argument (param events); nothing is sent',
    steps: [{ call: 'carts.report_events', args: { customer_id: CART_CUSTOMER, events: [] }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'events', http_status: null, message_excludes: [CART_CUSTOMER] } } }],
    expect: { requests: [], logs_exclude: [CART_CUSTOMER] },
  },
  {
    id: 'cart_events.server_422',
    description: 'The API\'s 422 (customer IDs refused in private mode) is a PrivateModeFieldRejectedError (SPEC 5); the customer ID is never in the message or the logs',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'private_mode_field_rejected', 'customer_id is not accepted in private mode.', 'customer_id')],
    steps: [{ call: 'carts.report_events', args: { customer_id: CART_CUSTOMER, events: [cartEvent()] }, expect: { error: { class: 'PrivateModeFieldRejectedError', code: 'private_mode_field_rejected', param: 'customer_id', field: 'customer_id', http_status: 422, message_excludes: [CART_CUSTOMER] } } }],
    expect: { requests: [CART_POST], logs_exclude: [CART_CUSTOMER] },
  },
  {
    id: 'cart_events.retry_reuses_key',
    description: 'A 503 then 200: the retry reuses the idempotency key and body',
    responses: [srv(), cartOut()],
    steps: [{ call: 'carts.report_events', args: { customer_id: CART_CUSTOMER, events: [cartEvent()] } }],
    expect: { requests: [{ ...CART_POST, headers: { 'idempotency-key': { $uuid4: true } } }, { ...CART_POST, idempotency_key_same_as: 0, json: { customer_id: CART_CUSTOMER, events: [cartEvent()] } }], sleeps_ms: [250], logs_exclude: [CART_CUSTOMER] },
  },
]);

// Typed webhook events
const PUSH_STATUS = `/v1/apps/${APP}/push-sending`;
const CREDS = `/v1/apps/${APP}/push-credentials`;
const P8 = '-----BEGIN PRIVATE KEY-----\nMIGTAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBHkwdwIBAQQgPUSHSECRETP8KEYTEXT0000000000000000000000000000oAoGCCqGSM49AwEHoUQDQgAE0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000\n-----END PRIVATE KEY-----';
const SA_KEY = '-----BEGIN PRIVATE KEY-----\nSERVICEACCOUNTSECRETKEY000000\n-----END PRIVATE KEY-----\n';
const SERVICE_ACCOUNT = { type: 'service_account', project_id: 'shop-prod', private_key_id: 'k1', private_key: SA_KEY, client_email: 'clikgate@shop-prod.iam.gserviceaccount.com' };
const DEVICE_TOKEN = 'fcm-test-device-token-7Hq2KxP0aZ';
const PUSH_HIDDEN = ['PUSHSECRETP8KEYTEXT', 'SERVICEACCOUNTSECRETKEY', DEVICE_TOKEN];
const pushStatusWire = (over = {}) => ({
  object: 'push_sending_status',
  app_id: APP,
  clikgate_sends: true,
  uninstall_checks: false,
  credentials: [{ provider: 'fcm', status: 'valid' }],
  can_turn_on: true,
  devices_with_token: 1204,
  tokens_delete_at: null,
  last_7_days: { delivered: 3810, failed: 22, pending: 3, opened: 640 },
  livemode: false,
  ...over,
});
const credentialWire = (over = {}) => ({
  id: 'pcr_01JCK8Z9V7Q4M2N6P8R0S2T4PC',
  object: 'push_credential',
  app_id: APP,
  provider: 'apns',
  status: 'untested',
  apns_key_id: 'ABC123DEFG',
  apns_team_id: 'DEF123GHIJ',
  apns_topic: 'com.shop.app',
  apns_environment: 'production',
  fcm_project_id: null,
  fcm_client_email: null,
  last_tested_at: null,
  last_error: null,
  created_at: '2026-10-26T11:00:00Z',
  updated_at: '2026-10-26T11:00:00Z',
  livemode: false,
  ...over,
});
const fcmCredentialWire = (over = {}) => credentialWire({ id: 'pcr_01JCK8Z9V7Q4M2N6P8R0S2T4FC', provider: 'fcm', apns_key_id: null, apns_team_id: null, apns_topic: null, apns_environment: null, fcm_project_id: 'shop-prod', fcm_client_email: 'clikgate@shop-prod.iam.gserviceaccount.com', ...over });
const appWithPushSending = (sending) => ({
  id: APP,
  object: 'app',
  platform: 'android',
  name: 'Shop',
  sdk_settings: { deferred_deep_linking: true, uninstall_tracking: { enabled: false, routes: { server_reports: false, server_check_requests: false, clikgate_push: null } }, push_sending: sending },
  livemode: false,
});
const localErr = (param) => ({ error: { class: 'InvalidRequestError', code: 'invalid_argument', param, http_status: null } });
const APNS_ARGS = { app_id: APP, key_id: 'ABC123DEFG', team_id: 'DEF123GHIJ', topic: 'com.shop.app', p8: P8 };
add('push_sending', 'Push sent by Clikgate: the sending switch and status, the app\'s push keys, test sends and flow push results (SPEC 39)', [
  {
    id: 'push_sending.get_sending_status',
    description: 'getSendingStatus fetches the app\'s push sending status: both switches, the keys, devices and the last 7 days',
    responses: [ok(pushStatusWire())],
    steps: [{ call: 'push.get_sending_status', args: { app_id: APP }, expect: { result: { object: 'push_sending_status', app_id: APP, clikgate_sends: true, uninstall_checks: false, credentials: [{ provider: 'fcm', status: 'valid' }], can_turn_on: true, devices_with_token: 1204, tokens_delete_at: null, last_7_days: { delivered: 3810, failed: 22, pending: 3, opened: 640 } } } }],
    expect: { requests: [{ method: 'GET', path: PUSH_STATUS, query: {}, no_body: true, absent_headers: ['idempotency-key'] }] },
  },
  {
    id: 'push_sending.get_sending_status.tokens_delete_at',
    description: 'With both switches off the status says when the device tokens are deleted; unknown fields are kept',
    responses: [ok(pushStatusWire({ clikgate_sends: false, tokens_delete_at: '2026-11-25T12:00:00Z', credentials: [], can_turn_on: false, daily_cap: 200000 }))],
    steps: [{ call: 'push.get_sending_status', args: { app_id: APP }, expect: { result: { clikgate_sends: false, tokens_delete_at: '2026-11-25T12:00:00Z', credentials: [], can_turn_on: false, daily_cap: 200000 } } }],
    expect: { requests: [{ method: 'GET', path: PUSH_STATUS }] },
  },
  {
    id: 'push_sending.update_sending',
    description: 'updateSending sends only push_sending.clikgate_sends with a random idempotency key, and returns the stored settings',
    responses: [ok(appWithPushSending({ clikgate_sends: true }))],
    steps: [{ call: 'push.update_sending', args: { app_id: APP, clikgate_sends: true }, expect: { result: { clikgate_sends: true } } }],
    expect: { requests: [{ ...SETTINGS_PATCH, query: {}, headers: { 'idempotency-key': { $uuid4: true } }, json: { push_sending: { clikgate_sends: true } } }] },
  },
  {
    id: 'push_sending.update_sending.off',
    description: 'Turning sending off sends false (never omitted)',
    responses: [ok(appWithPushSending({ clikgate_sends: false }))],
    steps: [{ call: 'push.update_sending', args: { app_id: APP, clikgate_sends: false }, expect: { result: { clikgate_sends: false } } }],
    expect: { requests: [{ ...SETTINGS_PATCH, json: { push_sending: { clikgate_sends: false } } }] },
  },
  {
    id: 'push_sending.update_sending.nothing',
    description: 'No setting given is invalid_argument (param settings); nothing is sent',
    steps: [{ call: 'push.update_sending', args: { app_id: APP }, expect: localErr('settings') }],
    expect: { requests: [] },
  },
  {
    id: 'push_sending.update_sending.empty_app_id',
    description: 'An empty app ID is invalid_argument (param app_id); nothing is sent',
    steps: [{ call: 'push.update_sending', args: { app_id: '', clikgate_sends: true }, expect: localErr('app_id') }],
    expect: { requests: [] },
  },
  {
    id: 'push_sending.update_sending.no_keys',
    description: 'Turning sending on without a usable push key is 400 push_credentials_missing, an InvalidRequestError with the API\'s param',
    client: { max_retries: 0 },
    responses: [err(400, 'invalid_request', 'push_credentials_missing', 'Upload the app\'s Apple (APNs) or Firebase (FCM) push key before letting Clikgate send push for you.', 'push_sending.clikgate_sends')],
    steps: [{ call: 'push.update_sending', args: { app_id: APP, clikgate_sends: true }, expect: { error: { class: 'InvalidRequestError', code: 'push_credentials_missing', param: 'push_sending.clikgate_sends', http_status: 400 } } }],
    expect: { requests: [SETTINGS_PATCH] },
  },
  {
    id: 'push_sending.update_sending.permission',
    description: 'A key without apps:manage gets 403, a PermissionError',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'insufficient_scope', 'This API key needs the apps:manage scope.')],
    steps: [{ call: 'push.update_sending', args: { app_id: APP, clikgate_sends: true }, expect: { error: { class: 'PermissionError', code: 'insufficient_scope', http_status: 403 } } }],
    expect: { requests: [SETTINGS_PATCH] },
  },
  {
    id: 'push_sending.set_apns_credentials',
    description: 'setApnsCredentials PUTs the key as given (environment omitted when unset, no idempotency key: a PUT replaces); the key is never logged',
    responses: [ok(credentialWire())],
    steps: [{ call: 'push.set_apns_credentials', args: APNS_ARGS, expect: { result: { object: 'push_credential', provider: 'apns', status: 'untested', apns_key_id: 'ABC123DEFG', apns_topic: 'com.shop.app', apns_environment: 'production', fcm_project_id: null } } }],
    expect: { requests: [{ method: 'PUT', path: `${CREDS}/apns`, query: {}, absent_headers: ['idempotency-key'], json: { key_id: 'ABC123DEFG', team_id: 'DEF123GHIJ', topic: 'com.shop.app', p8: P8 } }], logs_exclude: PUSH_HIDDEN },
  },
  {
    id: 'push_sending.set_apns_credentials.sandbox',
    description: 'environment is sent when given',
    responses: [ok(credentialWire({ apns_environment: 'sandbox' }))],
    steps: [{ call: 'push.set_apns_credentials', args: { ...APNS_ARGS, environment: 'sandbox' }, expect: { result: { apns_environment: 'sandbox' } } }],
    expect: { requests: [{ method: 'PUT', path: `${CREDS}/apns`, json: { key_id: 'ABC123DEFG', team_id: 'DEF123GHIJ', topic: 'com.shop.app', p8: P8, environment: 'sandbox' } }] },
  },
  {
    id: 'push_sending.set_apns_credentials.empty_p8',
    description: 'An empty p8 is invalid_argument (param p8); nothing is sent',
    steps: [{ call: 'push.set_apns_credentials', args: { ...APNS_ARGS, p8: '' }, expect: localErr('p8') }],
    expect: { requests: [] },
  },
  {
    id: 'push_sending.set_apns_credentials.empty_key_id',
    description: 'An empty key_id is invalid_argument (param key_id); nothing is sent, and the key is not in the error',
    steps: [{ call: 'push.set_apns_credentials', args: { ...APNS_ARGS, key_id: '' }, expect: localErr('key_id') }],
    expect: { requests: [], logs_exclude: PUSH_HIDDEN },
  },
  {
    id: 'push_sending.set_apns_credentials.invalid_key',
    description: 'A key the API can\'t read is 422 invalid_apns_key (param p8); the key is never in a log or on_error',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'invalid_apns_key', 'p8 is not a readable PKCS#8 EC private key.', 'p8')],
    steps: [{ call: 'push.set_apns_credentials', args: APNS_ARGS, expect: { error: { class: 'InvalidRequestError', code: 'invalid_apns_key', param: 'p8', http_status: 422 } } }],
    expect: { requests: [{ method: 'PUT', path: `${CREDS}/apns` }], logs_exclude: PUSH_HIDDEN },
  },
  {
    id: 'push_sending.set_fcm_credentials',
    description: 'setFcmCredentials PUTs the project and the parsed service account as given, with no idempotency key; the service account is never logged',
    responses: [ok(fcmCredentialWire())],
    steps: [{ call: 'push.set_fcm_credentials', args: { app_id: APP, project_id: 'shop-prod', service_account_json: SERVICE_ACCOUNT }, expect: { result: { object: 'push_credential', provider: 'fcm', fcm_project_id: 'shop-prod', fcm_client_email: 'clikgate@shop-prod.iam.gserviceaccount.com', apns_key_id: null } } }],
    expect: { requests: [{ method: 'PUT', path: `${CREDS}/fcm`, query: {}, absent_headers: ['idempotency-key'], json: { project_id: 'shop-prod', service_account_json: SERVICE_ACCOUNT } }], logs_exclude: PUSH_HIDDEN },
  },
  {
    id: 'push_sending.set_fcm_credentials.text',
    description: 'The service account file\'s text is sent as a string, unchanged',
    responses: [ok(fcmCredentialWire())],
    steps: [{ call: 'push.set_fcm_credentials', args: { app_id: APP, project_id: 'shop-prod', service_account_json: JSON.stringify(SERVICE_ACCOUNT) }, expect: { result: { provider: 'fcm' } } }],
    expect: { requests: [{ method: 'PUT', path: `${CREDS}/fcm`, json: { project_id: 'shop-prod', service_account_json: JSON.stringify(SERVICE_ACCOUNT) } }], logs_exclude: PUSH_HIDDEN },
  },
  {
    id: 'push_sending.set_fcm_credentials.empty_service_account',
    description: 'An empty service account is invalid_argument (param service_account_json); nothing is sent',
    steps: [{ call: 'push.set_fcm_credentials', args: { app_id: APP, project_id: 'shop-prod', service_account_json: '' }, expect: localErr('service_account_json') }],
    expect: { requests: [] },
  },
  {
    id: 'push_sending.set_fcm_credentials.empty_project',
    description: 'An empty project_id is invalid_argument (param project_id); nothing is sent',
    steps: [{ call: 'push.set_fcm_credentials', args: { app_id: APP, project_id: '', service_account_json: SERVICE_ACCOUNT }, expect: localErr('project_id') }],
    expect: { requests: [], logs_exclude: PUSH_HIDDEN },
  },
  {
    id: 'push_sending.list_credentials',
    description: 'listCredentials gives the app\'s stored keys, status only (never the key)',
    responses: [ok({ object: 'list', data: [credentialWire({ status: 'valid', last_tested_at: '2026-10-26T11:05:00Z' }), fcmCredentialWire({ status: 'invalid', last_error: 'SENDER_ID_MISMATCH' })] })],
    steps: [{ call: 'push.list_credentials', args: { app_id: APP }, expect: { result: { object: 'list', data: [{ provider: 'apns', status: 'valid', last_tested_at: '2026-10-26T11:05:00Z' }, { provider: 'fcm', status: 'invalid', last_error: 'SENDER_ID_MISMATCH' }] } } }],
    expect: { requests: [{ method: 'GET', path: CREDS, query: {}, no_body: true, absent_headers: ['idempotency-key'] }] },
  },
  {
    id: 'push_sending.delete_credentials',
    description: 'deleteCredentials removes one provider\'s key (no idempotency key, like every DELETE) and returns nothing on 204',
    responses: [{ status: 204, headers: { 'x-request-id': 'req_ok' } }],
    steps: [{ call: 'push.delete_credentials', args: { app_id: APP, provider: 'fcm' }, expect: { result: null } }],
    expect: { requests: [{ method: 'DELETE', path: `${CREDS}/fcm`, query: {}, no_body: true, absent_headers: ['idempotency-key'] }] },
  },
  {
    id: 'push_sending.delete_credentials.not_found',
    description: 'No stored key for the provider is 404, a NotFoundError',
    client: { max_retries: 0 },
    responses: [err(404, 'not_found', 'resource_missing', 'No such push_credential.', 'provider')],
    steps: [{ call: 'push.delete_credentials', args: { app_id: APP, provider: 'apns' }, expect: { error: { class: 'NotFoundError', code: 'resource_missing', http_status: 404 } } }],
    expect: { requests: [{ method: 'DELETE', path: `${CREDS}/apns` }] },
  },
  {
    id: 'push_sending.delete_credentials.empty_provider',
    description: 'An empty provider is invalid_argument (param provider); nothing is sent',
    steps: [{ call: 'push.delete_credentials', args: { app_id: APP, provider: '' }, expect: localErr('provider') }],
    expect: { requests: [] },
  },
  {
    id: 'push_sending.test_credentials',
    description: 'testCredentials sends the provider and the test device token (validate_only omitted when unset) and returns the provider\'s answer; the token is never logged',
    responses: [ok({ object: 'push_test_result', provider: 'fcm', result: 'accepted', http_status: 200, provider_reason: null, latency_ms: 182, livemode: false })],
    steps: [{ call: 'push.test_credentials', args: { app_id: APP, provider: 'fcm', token: DEVICE_TOKEN }, expect: { result: { object: 'push_test_result', provider: 'fcm', result: 'accepted', http_status: 200, provider_reason: null, latency_ms: 182 } } }],
    expect: { requests: [{ method: 'POST', path: `${CREDS}/test`, query: {}, headers: { 'idempotency-key': { $uuid4: true } }, json: { provider: 'fcm', token: DEVICE_TOKEN } }], logs_exclude: PUSH_HIDDEN },
  },
  {
    id: 'push_sending.test_credentials.validate_only',
    description: 'validate_only is sent when given; a result this SDK release does not list passes through as a string',
    responses: [ok({ object: 'push_test_result', provider: 'fcm', result: 'quota_exceeded', http_status: 429, provider_reason: 'QUOTA_EXCEEDED', latency_ms: 95, livemode: false })],
    steps: [{ call: 'push.test_credentials', args: { app_id: APP, provider: 'fcm', token: DEVICE_TOKEN, validate_only: true }, expect: { result: { result: 'quota_exceeded', http_status: 429, provider_reason: 'QUOTA_EXCEEDED' } } }],
    expect: { requests: [{ method: 'POST', path: `${CREDS}/test`, json: { provider: 'fcm', token: DEVICE_TOKEN, validate_only: true } }], logs_exclude: PUSH_HIDDEN },
  },
  {
    id: 'push_sending.test_credentials.validate_only_apns',
    description: 'validate_only for APNs is 400 validate_only_not_supported (param validate_only)',
    client: { max_retries: 0 },
    responses: [err(400, 'invalid_request', 'validate_only_not_supported', 'Only FCM has a validate-only send.', 'validate_only')],
    steps: [{ call: 'push.test_credentials', args: { app_id: APP, provider: 'apns', token: DEVICE_TOKEN, validate_only: true }, expect: { error: { class: 'InvalidRequestError', code: 'validate_only_not_supported', param: 'validate_only', http_status: 400 } } }],
    expect: { requests: [{ method: 'POST', path: `${CREDS}/test` }], logs_exclude: PUSH_HIDDEN },
  },
  {
    id: 'push_sending.test_credentials.empty_token',
    description: 'An empty token is invalid_argument (param token); nothing is sent',
    steps: [{ call: 'push.test_credentials', args: { app_id: APP, provider: 'fcm', token: '' }, expect: localErr('token') }],
    expect: { requests: [] },
  },
  {
    id: 'push_sending.flow_push_results',
    description: 'flows.pushResults gives the delivery counts per push step, with the failure reasons',
    responses: [ok({ object: 'list', flow_id: FLW, data: [{ step_id: 'stp_push_1', delivered: 912, failed: 14, pending: 2, opened: 180, failed_by_reason: { unregistered: 11, bad_token: 3 } }] })],
    steps: [{ call: 'flows.push_results', args: { flow_id: FLW }, expect: { result: { object: 'list', flow_id: FLW, data: [{ step_id: 'stp_push_1', delivered: 912, failed: 14, pending: 2, opened: 180, failed_by_reason: { unregistered: 11, bad_token: 3 } }] } } }],
    expect: { requests: [{ method: 'GET', path: `${FLOWS}/push-results`, query: {}, no_body: true, absent_headers: ['idempotency-key'] }] },
  },
  {
    id: 'push_sending.flow_push_results.step',
    description: 'step_id narrows the results to one step (in the query)',
    responses: [ok({ object: 'list', flow_id: FLW, data: [{ step_id: 'stp_push_2', delivered: 0, failed: 0, pending: 0, opened: 0, failed_by_reason: {} }] })],
    steps: [{ call: 'flows.push_results', args: { flow_id: FLW, step_id: 'stp_push_2' }, expect: { result: { flow_id: FLW, data: [{ step_id: 'stp_push_2', failed_by_reason: {} }] } } }],
    expect: { requests: [{ method: 'GET', path: `${FLOWS}/push-results`, query: { step_id: 'stp_push_2' }, no_body: true }] },
  },
  {
    id: 'push_sending.flow_push_results.empty_flow_id',
    description: 'An empty flow ID is invalid_argument (param flow_id); nothing is sent',
    steps: [{ call: 'flows.push_results', args: { flow_id: '' }, expect: localErr('flow_id') }],
    expect: { requests: [] },
  },
]);

const EVENT_TYPES = [
  'ab_test.likely_winner', 'alert.resolved', 'alert.triggered', 'app.push_credentials_invalid', 'app.reengaged', 'app_banner.paused', 'app_banner.published',
  'campaign.paused', 'campaign.resumed', 'challenge.cancelled', 'challenge.ended', 'challenge.finalized', 'challenge.scheduled', 'challenge.started',
  'click.created', 'code.redeemed', 'conversion.attributed', 'conversion.reversed', 'conversion.unattributed', 'credit_note.issued', 'customer.status_changed',
  'domain.group_changed', 'domain.settings_updated', 'domain.status_changed', 'flow.action', 'flow.converted', 'flow.entered', 'flow.exited', 'flow.step_failed', 'fraud.install_flagged', 'funnel.stuck', 'goal.completed', 'goal.reversed',
  'identity.duplicate_detected', 'inapp_message.ended', 'inapp_message.paused', 'inapp_message.published', 'install.attributed', 'install.attribution_updated', 'install.organic', 'install.uninstall_reverted', 'install.uninstalled',
  'installation.uninstall_check_requested', 'invoice.issued', 'invoice.paid', 'invoice.voided', 'job.completed', 'leaderboard.period_closed', 'leaderboard.period_finalized', 'leaderboard.rank_changed',
  'leaderboard.target_reached', 'leaderboard.target_revoked', 'link.archived', 'link.created', 'link.destination_changed', 'link.expired', 'link.flagged',
  'link.paused', 'link.resumed', 'link.stats.hourly', 'link.updated', 'organization.deleted', 'organization.feature_changed', 'organization.feature_data_purged',
  'partner.approved', 'partner.user_linked', 'partner.user_unlinked', 'partner_earning.approved', 'partner_earning.decision_needed', 'partner_earning.hold_extended',
  'partner_earning.rejected', 'partner_milestone.reached', 'partner_payout.paid', 'partner_reward.applied', 'partner_reward.approved', 'partner_reward.delivery_failed',
  'partner_reward.delivery_overdue', 'partner_reward.delivery_requested', 'partner_reward.removed', 'partner_reward.reversed', 'payment.not_confirmed', 'payment.refunded', 'payment.rejected', 'payment.verified', 'person.device_changed',
  'privacy.request_completed', 'receipt.issued', 'referral.already_referred', 'referral.created', 'referral.disqualified', 'referral.holding', 'referral.qualified',
  'referral.referee_uninstalled', 'referral.rejected', 'referral.step_completed', 'referrer.blocked', 'referrer.created', 'referrer.quality_changed',
  'referrer.unblocked', 'sale.matched', 'sale.refunded', 'segment.entered', 'segment.left', 'send_request.created', 'send_request.failed', 'skan.postback_received', 'subscription.activated', 'subscription.cancelled', 'subscription.changed',
  'subscription.expired', 'subscription.grace_started', 'subscription.renewed', 'subscription.trial_converted', 'subscription.trial_ended',
  'subscription.trial_extended', 'subscription.trial_started', 'subscription.updated', 'usage.threshold_reached', 'webhook.test', 'webhook_endpoint.disabled',
  'whatsapp.conversation_attributed',
];
const SWITCHED_EVENT_TYPES = [
  'partner.user_linked', 'partner.user_unlinked', 'partner_earning.decision_needed', 'partner_earning.hold_extended', 'partner_earning.rejected',
  'partner_milestone.reached', 'partner_reward.delivery_failed', 'partner_reward.delivery_overdue', 'partner_reward.delivery_requested',
];
{
  // EVENT_TYPES must equal the webhooks the vendored public OpenAPI publishes (fails on drift), plus the creator
  // rewards automation types (SPEC 44.3), which are sent only while that is on for the organisation and must not be
  // published yet: once the public OpenAPI lists them, move them out of SWITCHED_EVENT_TYPES.
  const published = Object.keys(JSON.parse(readFileSync(join(here, '..', '..', 'openapi', 'openapi-public.json'), 'utf8')).webhooks ?? {}).sort();
  const early = SWITCHED_EVENT_TYPES.filter((t) => published.includes(t) || !EVENT_TYPES.includes(t));
  if (early.length) {
    console.error(`SWITCHED_EVENT_TYPES must be in EVENT_TYPES and not yet in server/openapi/openapi-public.json: ${early.join(', ')}`);
    process.exit(1);
  }
  if (published.length && JSON.stringify(published) !== JSON.stringify(EVENT_TYPES.filter((t) => !SWITCHED_EVENT_TYPES.includes(t)).sort())) {
    console.error('EVENT_TYPES differs from the webhooks in server/openapi/openapi-public.json; update it, SPEC 29.1 and every SDK\'s EventType.');
    process.exit(1);
  }
}
const typedEvent = (type, object, extra = {}) =>
  JSON.stringify({ id: 'evt_01JCK8Z9V7Q4M2N6P8R0S2T4EV', object: 'event', type, api_version: '2026-10-01', created_at: '2026-10-26T12:00:00Z', organization_id: 'org_01JCK8Z9V7Q4M2N6P8R0S2T4OR', livemode: false, data: { object, previous_attributes: null, ...extra } });
const typed = (id, description, body, as, expectation) => ({
  id: `webhook_events.${id}`,
  description,
  steps: [{ call: 'webhooks.typed', args: { raw_body: body, header: hdr(NOW_S, sig(SECRET, NOW_S, body)), secret: SECRET, now: NOW_S, tolerance: 300, as }, expect: expectation }],
  expect: { requests: [] },
});
const SEND_FAILURE = { object: 'send_request', id: 'srq_01JCK8Z9V7Q4M2N6P8R0S2T4SR', channel: 'email', status: 'failed', code: 'provider_rejected', flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', step_id: 'stp_mail_1', failed_at: '2026-10-26T12:00:00Z', livemode: false };
const CREATOR_REWARD = {
  object: 'partner_reward', earning_id: 'pen_01JCK8Z9V7Q4M2N6P8R0S2T4CE', idempotency_key: 'pen_01JCK8Z9V7Q4M2N6P8R0S2T4CE', program_id: 'ppg_01JCK8Z9V7Q4M2N6P8R0S2T4CP',
  partner_id: 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR', partner_reference: 'ACC-0042', reward_type: 'in_app', reward_label: '1 month Premium', reward_key: 'premium_1m', quantity: 1,
  value_minor: 250000, amount_minor: null, currency: 'NGN', status: 'approved', trigger: 'goal',
  external_user_id: 'app-user-7781', partner: null,
  action: { kind: 'goal', order_id: null, amount_minor: null, goal_key: 'signed_up', goal_event_id: 'gev_01JCK8Z9V7Q4M2N6P8R0S2T4GE', install_id: null },
  customer_id: null, checks: { result: 'passed', category: null }, reason_code: null, decision_note: null, counted_at: '2026-12-31T09:00:00Z', hold_until: '2027-01-10T00:00:00Z', decision_due_at: null,
  delivery_status: 'requested', delivery_fail_reason: null, livemode: true,
};
const CREATOR_COMMISSION = {
  object: 'partner_commission', earning_id: 'pen_01JCK8Z9V7Q4M2N6P8R0S2T4CE', idempotency_key: 'partner_earning.decision_needed:pen_01JCK8Z9V7Q4M2N6P8R0S2T4CE', program_id: 'ppg_01JCK8Z9V7Q4M2N6P8R0S2T4CP',
  partner_id: 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR', partner_reference: 'ACC-0042', reward_type: 'money', amount_minor: 450000, reward_label: null, reward_key: null, quantity: null,
  value_minor: null, currency: 'NGN', status: 'awaiting_decision', trigger: 'paid_order', external_user_id: null, partner: null,
  action: { kind: 'order', order_id: '#1042', amount_minor: 4500000, goal_key: 'order_paid', goal_event_id: 'gev_01JCK8Z9V7Q4M2N6P8R0S2T4GE' }, customer_id: 'CUS-1042',
  checks: { result: 'passed', category: null }, reason_code: null, decision_note: null, counted_at: '2026-12-31T09:00:00Z', hold_until: '2027-01-10T00:00:00Z',
  decision_due_at: '2027-02-09T00:00:00Z', delivery_status: null, delivery_fail_reason: null, livemode: true,
};
add('webhook_events', 'Typed webhook events: asReferral, asReferrer, asGoalEvent, asInstall, asPayment, asConversion, asDeviceChange, asAlreadyReferred, asCustomerStatusChange, asSegmentMembership, asFlowEntry, asFlowConversion, asFlowStepFailure, asFlowAction, asUninstallCheckRequest, asPushCredential, asSendRequestFailure, asCreatorReward, asCreatorCommission, asCreator, asCreatorUserLink, asCreatorMilestone and EventType (SPEC 29, 34.3, 36.3, 37.3, 39.3, 40.7, 44.3)', [
  typed('referral', 'asReferral on referral.qualified gives the typed referral, with reward amounts', typedEvent('referral.qualified', referralWire()), 'referral', {
    result: { id: REFERRAL, object: 'referral', status: 'qualified', referrer: { customer_user_id: 'user-42' }, reward_snapshot: REWARD_TYPED },
  }),
  typed('referral.step_completed', 'asReferral works for every referral.* event (data.object is the referral)', typedEvent('referral.step_completed', referralWire({ status: 'in_progress', reward_snapshot: undefined }), { step_index: 1, identify: true }), 'referral', {
    result: { id: REFERRAL, status: 'in_progress' },
  }),
  typed('referral.newer_type', 'A referral.* type this SDK release does not list still gives the referral (forward compatibility)', typedEvent('referral.paused', referralWire()), 'referral', { result: { id: REFERRAL } }),
  typed('mismatch.null', 'An accessor for another family gives null on a type mismatch (never a wrong object)', typedEvent('referral.qualified', referralWire()), 'referrer', { result: null }),
  typed('mismatch.goal_on_referral', 'asGoalEvent on a referral event gives null', typedEvent('referral.created', referralWire()), 'goal_event', { result: null }),
  typed('referrer', 'asReferrer on referrer.blocked gives the typed referrer', typedEvent('referrer.blocked', referrerWire({ status: 'blocked', blocked_reason: 'Fake installs' })), 'referrer', {
    result: { id: REFERRER, status: 'blocked', blocked_reason: 'Fake installs', stats: { clicks: 9 } },
  }),
  typed('goal_event.completed', 'asGoalEvent on goal.completed gives the goal event as webhooks show it', typedEvent('goal.completed', goalWebhookObject), 'goal_event', {
    result: { object: 'goal_event', goal: 'order_paid', value: '7500.00', value_minor: 750000, reference: 'T123456', person: { id: PERSON } },
  }),
  typed('goal_event.source_and_trust', 'A goal event that says where it came from (source) and who confirmed it (trust) still gives the goal event, with both fields kept, whatever their values', typedEvent('goal.completed', { ...goalWebhookObject, source: 'sdk', trust: 'a_newer_value' }), 'goal_event', {
    result: { object: 'goal_event', goal: 'order_paid', value_minor: 750000, source: 'sdk', trust: 'a_newer_value' },
  }),
  typed('goal_event.reversed', 'asGoalEvent on goal.reversed', typedEvent('goal.reversed', goalWebhookObject, { reversal: { id: 'rev_1', value: '2500.00', value_minor: 250000, reason: 'refund', remaining_value: '5000.00' } }), 'goal_event', {
    result: { id: goalWebhookObject.id, goal: 'order_paid' },
  }),
  typed('install', 'asInstall on install.attributed gives the typed install', typedEvent('install.attributed', installWire()), 'install', { result: { id: INSTALL, installation_id: INSTALLATION_ID, attribution_status: 'attributed' } }),
  typed('install.mismatch', 'asInstall on app.reengaged gives null (only install.* events)', typedEvent('app.reengaged', installWire(), { click_id: CLICK }), 'install', { result: null }),
  typed('payment', 'asPayment on payment.verified gives the payment report', typedEvent('payment.verified', paymentReportWire), 'payment', { result: { id: PRP, provider: 'paystack', status: 'verified' } }),
  typed('conversion', 'asConversion on conversion.attributed gives the typed conversion', typedEvent('conversion.attributed', conversionWire), 'conversion', { result: { object: 'conversion', external_id: 'ORD-1001', amount_minor: 150050 } }),
  typed('device_change', 'asDeviceChange on person.device_changed gives the device change (from and to keep their wire names)', typedEvent('person.device_changed', deviceChangeWire), 'device_change', {
    result: { object: 'device_change', person_id: PERSON, customer_id: 'user-42', kind: 'switch', from: { platform: 'android', device_model: 'Pixel 7' }, to: { platform: 'ios' }, gap_days: 2 },
  }),
  typed('device_change.mismatch', 'asDeviceChange on another event gives null', typedEvent('install.attributed', installWire()), 'device_change', { result: null }),
  typed('already_referred', 'asAlreadyReferred on referral.already_referred gives the IDs of the attempt and of the referral and programme that got the credit', typedEvent('referral.already_referred', alreadyReferredObject), 'already_referred', {
    result: { ...alreadyReferredObject },
  }),
  typed('already_referred.as_referral', 'asReferral also gives the already_referred object (a referral.* type), with only its fields', typedEvent('referral.already_referred', alreadyReferredObject), 'referral', {
    result: { id: ALREADY_REFERRED, status: 'already_referred', winning_program_id: PROGRAM },
  }),
  typed('already_referred.mismatch', 'asAlreadyReferred on another referral event gives null', typedEvent('referral.qualified', referralWire()), 'already_referred', { result: null }),
  typed('customer_status_change', 'asCustomerStatusChange on customer.status_changed gives the status change (customer ID, statuses, time)', typedEvent('customer.status_changed', { object: 'customer_status_change', customer_id: 'CUS-1042', status: 'repeat', previous_status: 'first_time_buyer', occurred_at: '2026-10-26T11:58:00Z', livemode: false }), 'customer_status_change', {
    result: { object: 'customer_status_change', customer_id: 'CUS-1042', status: 'repeat', previous_status: 'first_time_buyer', occurred_at: '2026-10-26T11:58:00Z', livemode: false },
  }),
  typed('customer_status_change.deleted_customer', 'After the customer was deleted the event carries customer_id null', typedEvent('customer.status_changed', { object: 'customer_status_change', customer_id: null, status: 'inactive', previous_status: 'repeat', occurred_at: '2026-10-26T11:58:00Z', livemode: false }), 'customer_status_change', {
    result: { customer_id: null, status: 'inactive', previous_status: 'repeat' },
  }),
  typed('customer_status_change.mismatch', 'asCustomerStatusChange on a segment event gives null', typedEvent('segment.entered', { object: 'segment_membership', customer_id: 'CUS-1042', segment_id: 'seg_01JCK8Z9V7Q4M2N6P8R0S2T4SG', occurred_at: '2026-10-26T11:58:00Z', livemode: false }), 'customer_status_change', { result: null }),
  typed('segment_membership.entered', 'asSegmentMembership on segment.entered gives the customer ID, segment ID and time', typedEvent('segment.entered', { object: 'segment_membership', customer_id: 'CUS-1042', segment_id: 'seg_01JCK8Z9V7Q4M2N6P8R0S2T4SG', occurred_at: '2026-10-26T11:58:00Z', livemode: false }), 'segment_membership', {
    result: { object: 'segment_membership', customer_id: 'CUS-1042', segment_id: 'seg_01JCK8Z9V7Q4M2N6P8R0S2T4SG', occurred_at: '2026-10-26T11:58:00Z', livemode: false },
  }),
  typed('segment_membership.left', 'asSegmentMembership on segment.left', typedEvent('segment.left', { object: 'segment_membership', customer_id: 'CUS-1042', segment_id: 'seg_01JCK8Z9V7Q4M2N6P8R0S2T4SG', occurred_at: '2026-10-27T03:00:00Z', livemode: true }), 'segment_membership', {
    result: { segment_id: 'seg_01JCK8Z9V7Q4M2N6P8R0S2T4SG', occurred_at: '2026-10-27T03:00:00Z', livemode: true },
  }),
  typed('segment_membership.other_segment_type', 'asSegmentMembership matches segment.entered and segment.left only, not any segment.* type', typedEvent('segment.recounted', { object: 'segment', id: 'seg_01JCK8Z9V7Q4M2N6P8R0S2T4SG' }), 'segment_membership', { result: null }),
  typed('segment_membership.mismatch', 'asSegmentMembership on customer.status_changed gives null', typedEvent('customer.status_changed', { object: 'customer_status_change', customer_id: 'CUS-1042', status: 'repeat', previous_status: 'new', occurred_at: '2026-10-26T11:58:00Z', livemode: false }), 'segment_membership', { result: null }),
  typed('flow_entry.entered', 'asFlowEntry on flow.entered gives the entry (IDs, time, how, control); the exit fields are null', typedEvent('flow.entered', { object: 'flow_entry', flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', version_id: 'flv_01JCK8Z9V7Q4M2N6P8R0S2T4FV', entry_id: 'fle_01JCK8Z9V7Q4M2N6P8R0S2T4FE', customer_id: 'CUS-1042', entered_at: '2026-10-26T11:58:00Z', how: 'api', control: false, livemode: false }), 'flow_entry', {
    result: { object: 'flow_entry', flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', version_id: 'flv_01JCK8Z9V7Q4M2N6P8R0S2T4FV', entry_id: 'fle_01JCK8Z9V7Q4M2N6P8R0S2T4FE', customer_id: 'CUS-1042', entered_at: '2026-10-26T11:58:00Z', how: 'api', control: false, livemode: false },
  }),
  typed('flow_entry.exited', 'asFlowEntry on flow.exited gives the exit reason and time; customer_id is null for a person not known by customer ID', typedEvent('flow.exited', { object: 'flow_entry', flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', version_id: 'flv_01JCK8Z9V7Q4M2N6P8R0S2T4FV', entry_id: 'fle_01JCK8Z9V7Q4M2N6P8R0S2T4FE', customer_id: null, exit_reason: 'reached_goal', ended_at: '2026-10-28T08:00:00Z', livemode: true }), 'flow_entry', {
    result: { object: 'flow_entry', customer_id: null, exit_reason: 'reached_goal', ended_at: '2026-10-28T08:00:00Z', livemode: true },
  }),
  typed('flow_entry.mismatch', 'asFlowEntry on flow.converted gives null (only flow.entered and flow.exited)', typedEvent('flow.converted', { object: 'flow_conversion', flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', entry_id: 'fle_01JCK8Z9V7Q4M2N6P8R0S2T4FE', conversion_id: 'gev_1', measure: 'order_paid', amount_minor: 750000, currency: 'NGN', converted_at: '2026-10-27T10:00:00Z', customer_id: 'CUS-1042', livemode: false }), 'flow_entry', { result: null }),
  typed('flow_conversion', 'asFlowConversion on flow.converted gives the conversion credited to the flow, with its amount', typedEvent('flow.converted', { object: 'flow_conversion', flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', entry_id: 'fle_01JCK8Z9V7Q4M2N6P8R0S2T4FE', conversion_id: 'gev_1', measure: 'order_paid', amount_minor: 750000, currency: 'NGN', converted_at: '2026-10-27T10:00:00Z', customer_id: 'CUS-1042', livemode: false }), 'flow_conversion', {
    result: { object: 'flow_conversion', flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', entry_id: 'fle_01JCK8Z9V7Q4M2N6P8R0S2T4FE', conversion_id: 'gev_1', measure: 'order_paid', amount_minor: 750000, currency: 'NGN', converted_at: '2026-10-27T10:00:00Z', customer_id: 'CUS-1042', livemode: false },
  }),
  typed('flow_conversion.mismatch', 'asFlowConversion on flow.entered gives null', typedEvent('flow.entered', { object: 'flow_entry', flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', version_id: 'flv_01JCK8Z9V7Q4M2N6P8R0S2T4FV', entry_id: 'fle_01JCK8Z9V7Q4M2N6P8R0S2T4FE', customer_id: null, entered_at: '2026-10-26T11:58:00Z', how: 'trigger', control: true, livemode: false }), 'flow_conversion', { result: null }),
  typed('flow_step_failure', 'asFlowStepFailure on flow.step_failed gives the step, the reason and the tries', typedEvent('flow.step_failed', { object: 'flow_step_result', flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', version_id: 'flv_01JCK8Z9V7Q4M2N6P8R0S2T4FV', entry_id: 'fle_01JCK8Z9V7Q4M2N6P8R0S2T4FE', step_id: 'stp_hook_1', step_type: 'webhook', reason: 'endpoint_error', attempts: 3, customer_id: null, livemode: false }), 'flow_step_failure', {
    result: { object: 'flow_step_result', step_id: 'stp_hook_1', step_type: 'webhook', reason: 'endpoint_error', attempts: 3, customer_id: null, livemode: false },
  }),
  typed('flow_step_failure.mismatch', 'asFlowStepFailure on flow.exited gives null', typedEvent('flow.exited', { object: 'flow_entry', flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', version_id: 'flv_01JCK8Z9V7Q4M2N6P8R0S2T4FV', entry_id: 'fle_01JCK8Z9V7Q4M2N6P8R0S2T4FE', customer_id: null, exit_reason: 'removed', ended_at: null, livemode: false }), 'flow_step_failure', { result: null }),
  typed('flow_action', 'asFlowAction on flow.action gives what a "Tell your server" step sends: the event name, details, quiet hours and the customer ID', typedEvent('flow.action', { object: 'flow_action', event_name: 'loan_due', flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', step_id: 'stp_tell_1', entry_id: 'fle_01JCK8Z9V7Q4M2N6P8R0S2T4FE', details: { amount: '5000', due: '2026-12-20', code: 'SAVE10' }, in_quiet_hours: false, test: false, customer_id: 'CUS-1042', livemode: true }), 'flow_action', {
    result: { object: 'flow_action', event_name: 'loan_due', flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', step_id: 'stp_tell_1', entry_id: 'fle_01JCK8Z9V7Q4M2N6P8R0S2T4FE', details: { amount: '5000', due: '2026-12-20', code: 'SAVE10' }, in_quiet_hours: false, test: false, customer_id: 'CUS-1042', livemode: true },
  }),
  typed('flow_action.test_mode', 'asFlowAction from a test-mode flow: test is true, and event_name and customer_id may be null', typedEvent('flow.action', { object: 'flow_action', event_name: null, flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', step_id: 'stp_tell_1', entry_id: 'fle_01JCK8Z9V7Q4M2N6P8R0S2T4FE', details: {}, in_quiet_hours: true, test: true, livemode: false }), 'flow_action', {
    result: { object: 'flow_action', event_name: null, details: {}, in_quiet_hours: true, test: true, customer_id: null, livemode: false },
  }),
  typed('flow_action.mismatch', 'asFlowAction on flow.step_failed gives null (only flow.action)', typedEvent('flow.step_failed', { object: 'flow_step_result', flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', version_id: 'flv_01JCK8Z9V7Q4M2N6P8R0S2T4FV', entry_id: 'fle_01JCK8Z9V7Q4M2N6P8R0S2T4FE', step_id: 'stp_hook_1', step_type: 'webhook', reason: 'endpoint_error', attempts: 3, customer_id: null, livemode: false }), 'flow_action', { result: null }),
  typed('flow_entry.not_flow_action', 'asFlowEntry on flow.action gives null', typedEvent('flow.action', { object: 'flow_action', event_name: 'loan_due', flow_id: 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL', step_id: 'stp_tell_1', entry_id: 'fle_01JCK8Z9V7Q4M2N6P8R0S2T4FE', details: {}, in_quiet_hours: false, test: false, customer_id: null, livemode: false }), 'flow_entry', { result: null }),
  typed('uninstall_check_request', 'asUninstallCheckRequest on installation.uninstall_check_requested gives the request: installation IDs only', typedEvent('installation.uninstall_check_requested', { object: 'uninstall_check_request', id: UCR, app_id: APP, platform: 'android', respond_by: '2026-10-27T12:00:00Z', installations: [{ installation_id: INST }, { installation_id: INST2 }] }), 'uninstall_check_request', {
    result: { object: 'uninstall_check_request', id: UCR, app_id: APP, platform: 'android', respond_by: '2026-10-27T12:00:00Z', installations: [{ installation_id: INST }, { installation_id: INST2 }] },
  }),
  typed('uninstall_check_request.mismatch', 'asUninstallCheckRequest on install.uninstalled gives null (only installation.uninstall_check_requested)', typedEvent('install.uninstalled', { object: 'install', id: 'ins_01JCK8Z9V7Q4M2N6P8R0S2T4IN', app_id: APP, installation_id: INST, uninstall_status: 'uninstalled', uninstall_source: 'server_report', livemode: false }), 'uninstall_check_request', { result: null }),
  typed('push_credential', 'asPushCredential on app.push_credentials_invalid gives the app\'s push key status (never the key); provider_reason stays in data', typedEvent('app.push_credentials_invalid', credentialWire({ status: 'invalid', last_error: 'InvalidProviderToken', last_tested_at: '2026-10-26T11:55:00Z' }), { provider_reason: 'InvalidProviderToken', http_status: 403 }), 'push_credential', {
    result: { object: 'push_credential', id: 'pcr_01JCK8Z9V7Q4M2N6P8R0S2T4PC', app_id: APP, provider: 'apns', status: 'invalid', last_error: 'InvalidProviderToken', apns_key_id: 'ABC123DEFG' },
  }),
  typed('push_credential.mismatch', 'asPushCredential on app.reengaged gives null (only app.push_credentials_invalid)', typedEvent('app.reengaged', { object: 'install', id: 'ins_01JCK8Z9V7Q4M2N6P8R0S2T4IN', app_id: APP, installation_id: INST, livemode: false }), 'push_credential', { result: null }),
  typed('send_request_failure', 'asSendRequestFailure on send_request.failed gives the message that was not sent, and why', typedEvent('send_request.failed', { ...SEND_FAILURE, customer_id: CUSTOMER_ID }), 'send_request_failure', {
    result: { ...SEND_FAILURE, customer_id: CUSTOMER_ID },
  }),
  typed('send_request_failure.no_customer_id', 'asSendRequestFailure on an event without a customer ID (private mode, or a person without one) still gives the message', typedEvent('send_request.failed', SEND_FAILURE), 'send_request_failure', { result: SEND_FAILURE }),
  typed('send_request_failure.mismatch', 'asSendRequestFailure on send_request.created gives null (only send_request.failed)', typedEvent('send_request.created', { object: 'send_request', id: SEND_FAILURE.id, channel: 'email', livemode: false }), 'send_request_failure', { result: null }),
  typed('install.uninstall_source', 'asInstall on install.uninstalled keeps uninstall_source', typedEvent('install.uninstalled', { object: 'install', id: 'ins_01JCK8Z9V7Q4M2N6P8R0S2T4IN', app_id: APP, installation_id: INST, uninstall_status: 'uninstalled', uninstall_source: 'server_report', livemode: false }), 'install', { result: { id: 'ins_01JCK8Z9V7Q4M2N6P8R0S2T4IN', uninstall_status: 'uninstalled', uninstall_source: 'server_report' } }),
  typed('creator_reward.delivery_requested', 'asCreatorReward on partner_reward.delivery_requested gives the in-app reward to give, with its idempotency key, the linked user and the action', typedEvent('partner_reward.delivery_requested', CREATOR_REWARD), 'creator_reward', {
    result: { object: 'partner_reward', earning_id: 'pen_01JCK8Z9V7Q4M2N6P8R0S2T4CE', idempotency_key: 'pen_01JCK8Z9V7Q4M2N6P8R0S2T4CE', reward_key: 'premium_1m', quantity: 1, external_user_id: 'app-user-7781', partner: null, action: { kind: 'goal', goal_key: 'signed_up' }, checks: { result: 'passed', category: null }, delivery_status: 'requested' },
  }),
  typed('creator_reward.unlinked', 'asCreatorReward without a linked user gives the creator\'s ID, code, name and email to match', typedEvent('partner_reward.delivery_requested', { ...CREATOR_REWARD, external_user_id: null, partner: { id: 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR', code: 'TOLA', display_name: 'Tola Styles', email: 'tola@example.com' } }), 'creator_reward', {
    result: { external_user_id: null, partner: { id: 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR', code: 'TOLA', display_name: 'Tola Styles', email: 'tola@example.com' } },
  }),
  typed('creator_reward.applied', 'asCreatorReward works for the earlier partner_reward.* events too (applied = delivered)', typedEvent('partner_reward.applied', { object: 'partner_reward', earning_id: 'pen_9', program_id: 'ppg_01JCK8Z9V7Q4M2N6P8R0S2T4CP', partner_id: 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR', partner_reference: 'ACC-0042', reward_type: 'gift', amount_minor: null, reward_label: 'Hamper', reward_key: null, quantity: null, currency: 'NGN', gift_name: 'Hamper', gift_value_minor: 1500000, status: 'applied', reason_code: null, goal_key: 'order_paid', goal_event_id: 'gev_9', counted_at: '2026-12-20T10:00:00Z', reward_batch_id: null, livemode: true, idempotency_key: 'partner_reward.applied:pen_9' }), 'creator_reward', {
    result: { earning_id: 'pen_9', reward_type: 'gift', reward_label: 'Hamper', reward_key: null, quantity: null, gift_name: 'Hamper', gift_value_minor: 1500000, status: 'applied', idempotency_key: 'partner_reward.applied:pen_9' },
  }),
  typed('creator_reward.mismatch', 'asCreatorReward on a partner_earning event gives null', typedEvent('partner_earning.decision_needed', CREATOR_COMMISSION), 'creator_reward', { result: null }),
  typed('creator_commission.decision_needed', 'asCreatorCommission on partner_earning.decision_needed gives the earning to decide on, with its due date, checks and reward', typedEvent('partner_earning.decision_needed', CREATOR_COMMISSION), 'creator_commission', {
    result: { object: 'partner_commission', earning_id: 'pen_01JCK8Z9V7Q4M2N6P8R0S2T4CE', status: 'awaiting_decision', amount_minor: 450000, decision_due_at: '2027-02-09T00:00:00Z', customer_id: 'CUS-1042', checks: { result: 'passed' }, action: { kind: 'order', order_id: '#1042', amount_minor: 4500000 }, reward_type: 'money', reward_label: null },
  }),
  typed('creator_commission.approved', 'asCreatorCommission works for partner_earning.approved too (object partner_earning, with id and kind)', typedEvent('partner_earning.approved', { object: 'partner_earning', id: 'pen_8', program_id: 'ppg_01JCK8Z9V7Q4M2N6P8R0S2T4CP', partner_id: 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR', partner_reference: 'ACC-0042', partner_display_name: 'Tola Styles', kind: 'rule', amount_minor: 450000, currency: 'NGN', goal_key: 'order_paid', goal_event_id: 'gev_8', link_id: 'lnk_01JCK8Z9V7Q4M2N6P8R0S2T4AA', post_tag_id: null, counted_at: '2026-12-20T10:00:00Z', approved_at: '2026-12-30T10:00:00Z', status: 'approved', livemode: true }), 'creator_commission', {
    result: { object: 'partner_earning', id: 'pen_8', kind: 'rule', amount_minor: 450000, approved_at: '2026-12-30T10:00:00Z', status: 'approved' },
  }),
  typed('creator_commission.rejected', 'asCreatorCommission on partner_earning.rejected keeps the reason code and the note', typedEvent('partner_earning.rejected', { ...CREATOR_COMMISSION, status: 'rejected', reason_code: 'not_eligible', decision_note: 'KYC not passed yet' }), 'creator_commission', {
    result: { status: 'rejected', reason_code: 'not_eligible', decision_note: 'KYC not passed yet' },
  }),
  typed('creator_commission.mismatch', 'asCreatorCommission on partner_reward.* gives null', typedEvent('partner_reward.delivery_requested', CREATOR_REWARD), 'creator_commission', { result: null }),
  typed('creator_user_link.linked', 'asCreatorUserLink on partner.user_linked gives the creator and the linked user ID', typedEvent('partner.user_linked', { object: 'partner_user_link', partner_id: 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR', program_id: 'ppg_01JCK8Z9V7Q4M2N6P8R0S2T4CP', external_user_id: 'app-user-7781', linked_at: '2027-01-02T09:00:00Z', livemode: true }), 'creator_user_link', {
    result: { object: 'partner_user_link', partner_id: 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR', program_id: 'ppg_01JCK8Z9V7Q4M2N6P8R0S2T4CP', external_user_id: 'app-user-7781', linked_at: '2027-01-02T09:00:00Z' },
  }),
  typed('creator_user_link.unlinked', 'asCreatorUserLink on partner.user_unlinked: external_user_id is null', typedEvent('partner.user_unlinked', { object: 'partner_user_link', partner_id: 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR', program_id: 'ppg_01JCK8Z9V7Q4M2N6P8R0S2T4CP', external_user_id: null, linked_at: null, livemode: true }), 'creator_user_link', {
    result: { partner_id: 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR', external_user_id: null },
  }),
  typed('creator.not_user_link', 'asCreator on partner.user_linked gives null (use asCreatorUserLink)', typedEvent('partner.user_linked', { object: 'partner_user_link', partner_id: 'prt_1', program_id: 'ppg_1', external_user_id: 'app-user-7781', linked_at: '2027-01-02T09:00:00Z', livemode: true }), 'creator', { result: null }),
  typed('creator_user_link.mismatch', 'asCreatorUserLink on partner.approved gives null', typedEvent('partner.approved', { object: 'partner', id: 'prt_1' }), 'creator_user_link', { result: null }),
  typed('creator.approved', 'asCreator works for every partner.* event (partner.approved)', typedEvent('partner.approved', { object: 'partner', id: 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR', program_id: 'ppg_01JCK8Z9V7Q4M2N6P8R0S2T4CP', display_name: 'Tola Styles', status: 'active' }), 'creator', { result: { id: 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR', display_name: 'Tola Styles' } }),
  typed('creator.not_partner_reward', 'asCreator on partner_reward.* gives null (the family is partner., not partner_)', typedEvent('partner_reward.delivery_requested', CREATOR_REWARD), 'creator', { result: null }),
  typed('creator_milestone', 'asCreatorMilestone on partner_milestone.reached gives the award, its milestone and the reward\'s earning', typedEvent('partner_milestone.reached', { object: 'partner_milestone_award', id: 'pma_01JCK8Z9V7Q4M2N6P8R0S2T4MA', milestone_id: 'pml_01JCK8Z9V7Q4M2N6P8R0S2T4ML', program_id: 'ppg_01JCK8Z9V7Q4M2N6P8R0S2T4CP', partner_id: 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR', trigger: 'goal', goal_key: 'signed_up', count: 10, earning_id: 'pen_m1', reached_at: '2027-01-02T09:00:00Z', livemode: true }), 'creator_milestone', {
    result: { object: 'partner_milestone_award', id: 'pma_01JCK8Z9V7Q4M2N6P8R0S2T4MA', milestone_id: 'pml_01JCK8Z9V7Q4M2N6P8R0S2T4ML', trigger: 'goal', goal_key: 'signed_up', count: 10, earning_id: 'pen_m1', reached_at: '2027-01-02T09:00:00Z' },
  }),
  typed('creator_milestone.any_goal', 'asCreatorMilestone keeps a null goal_key (any goal) and a null earning_id', typedEvent('partner_milestone.reached', { object: 'partner_milestone_award', id: 'pma_01JCK8Z9V7Q4M2N6P8R0S2T4MB', milestone_id: 'pml_01JCK8Z9V7Q4M2N6P8R0S2T4ML', program_id: 'ppg_01JCK8Z9V7Q4M2N6P8R0S2T4CP', partner_id: 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR', trigger: 'goal', goal_key: null, count: 25, earning_id: null, reached_at: '2026-10-26T12:00:00Z', livemode: false }), 'creator_milestone', {
    result: { id: 'pma_01JCK8Z9V7Q4M2N6P8R0S2T4MB', goal_key: null, count: 25, earning_id: null },
  }),
  typed('creator_milestone.mismatch', 'asCreatorMilestone on partner.approved gives null', typedEvent('partner.approved', { object: 'partner', id: 'prt_1' }), 'creator_milestone', { result: null }),
  typed('data_object_not_an_object', 'An accessor gives null when data.object is not an object', typedEvent('referral.created', 'ref_1'), 'referral', { result: null }),
  {
    id: 'webhook_events.event_types',
    description: 'EventType lists every webhook event type the API sends, as wire strings',
    steps: [{ call: 'webhooks.event_types', args: {}, expect: { result: { value: EVENT_TYPES } } }],
    expect: { requests: [] },
  },
]);

// ---------------------------------------------------------------------------------------------
// Messages the business's own server sends (SPEC 40). The fill cases are the ones the backend runs too
// (../vectors/message-fill-cases.json); the rest of the rules are pinned by the list after them.
const FILL = JSON.parse(readFileSync(join(here, '..', 'vectors', 'message-fill-cases.json'), 'utf8')).cases;
const serverVar = (name, fallback = null, kind = 'text') => ({ name, source: 'server', kind, fallback });
const clikgateVar = (name, value, kind = 'text', fallback = null) => ({ name, source: 'clikgate', kind, fallback, value });
const FIRST = serverVar('first_name', 'there');
const UNSUB = serverVar('unsubscribe_url', null, 'link');
const moreFill = (id, content, values, expected, { variables = [FIRST], style = '{{ }}', format = 'text' } = {}) => ({ id, style, format, content, variables, values, ...(Array.isArray(expected) ? { missing: expected } : { filled: expected }) });
const AB = [serverVar('a', 'x'), serverVar('b', 'y')];
const ABC = [...AB, serverVar('c', 'z')];
const BAD_COM = { a: 'bad', b: '.com' };
// Each pass finds one more link, from the last pair to the first: n passes that change something
const chained = (n) => ({
  content: [...Array.from({ length: n - 1 }, (_, i) => `{{v${i + 1}}}.{{v${i + 2}}}`), `x{{v${n}}}.com`].join(' '),
  filled: [...Array.from({ length: n - 1 }, () => 'com.com'), 'xcom.com'].join(' '),
  variables: Array.from({ length: n }, (_, i) => serverVar(`v${i + 1}`, 'com')),
  values: Object.fromEntries(Array.from({ length: n }, (_, i) => [`v${i + 1}`, 'zq'])),
});
const CHAIN19 = chained(19);
const CHAIN20 = chained(20);
const ALT = (chain) => `<img alt="{{z}}"><p>{{c}}</p><p>${chain}</p><a href="{{unsubscribe_url}}">Stop</a>`;
const ALT_VARS = [serverVar('z', 'friend'), clikgateVar('c', 'Spring', 'text', 'now'), UNSUB];
const ALT_VALUES = { z: 'Ada', unsubscribe_url: 'https://shop.example/u' };
const FILL_MORE = [
  moreFill('www_hidden_by_a_direction_mark', 'Hi {{first_name}}', { first_name: 'www\u202e.bad.example' }, 'Hi there'),
  moreFill('scheme_hidden_by_a_control', 'Hi {{first_name}}', { first_name: 'https:\u0000//bad.example' }, 'Hi there'),
  moreFill('link_hidden_by_a_direction_mark_in_a_line', 'Hi {{first_name}}', { first_name: 'https:/\u2066/bad.example' }, 'Hi there', { format: 'line' }),
  moreFill('link_hidden_by_a_control_in_html', '<p>{{first_name}}</p>', { first_name: 'ww\u0007w.bad.example' }, '<p>there</p>', { format: 'html' }),
  moreFill('nineteen_passes_in_html', ALT(CHAIN19.content), { ...ALT_VALUES, ...CHAIN19.values }, `<img alt="Ada"><p>Spring</p><p>${CHAIN19.filled}</p><a href="https://shop.example/u">Stop</a>`, { variables: [...ALT_VARS, ...CHAIN19.variables], format: 'html' }),
  moreFill('twenty_passes_in_html', ALT(CHAIN20.content), { ...ALT_VALUES, ...CHAIN20.values }, `<img alt="friend"><p>now</p><p>${CHAIN20.filled}</p><a href="https://shop.example/u">Stop</a>`, { variables: [...ALT_VARS, ...CHAIN20.variables], format: 'html' }),
  moreFill('twenty_passes_without_a_fallback', `{{z}} ${CHAIN20.content}`, { z: 'Ada', ...CHAIN20.values }, ['z'], { variables: [serverVar('z'), ...CHAIN20.variables] }),
  moreFill('www_without_a_dot_is_text', '{{first_name}}', { first_name: 'www' }, 'www'),
  moreFill('inherited_members_are_not_values', '{{constructor}} {{toString}}', {}, ['constructor', 'toString'], { variables: [serverVar('constructor'), serverVar('toString')] }),
  moreFill('object_is_not_text', '{{first_name}}', { first_name: { a: 'b' } }, 'there'),
  moreFill('negative_number', '{{n}}', { n: -5 }, '-5', { variables: [serverVar('n')] }),
  moreFill('large_whole_number', '{{n}}', { n: 9007199254740991 }, '9007199254740991', { variables: [serverVar('n')] }),
  moreFill('value_is_trimmed', '[{{first_name}}]', { first_name: ' \t\r\n Ada \n' }, '[Ada]'),
  moreFill('only_four_characters_are_trimmed', '[{{first_name}}]', { first_name: '\u00a0Ada\u00a0' }, '[\u00a0Ada\u00a0]'),
  moreFill('fallback_is_cleaned', '{{first_name}}', {}, 'a b', { variables: [serverVar('first_name', 'a\r\nb')], format: 'line' }),
  moreFill('fallback_is_not_read_again', '{{first_name}}', { plan: 'Gold' }, '{{plan}}', { variables: [serverVar('first_name', '{{plan}}'), serverVar('plan')] }),
  moreFill('fallback_is_used_for_a_clikgate_variable', 'From {{campaign_name}}', {}, 'From us', { variables: [clikgateVar('campaign_name', null, 'text', 'us')] }),
  moreFill('clikgate_value_is_escaped', '<p>{{campaign_name}}</p>', {}, '<p>Ada &amp; &lt;i&gt;</p>', { variables: [clikgateVar('campaign_name', 'Ada & <i>')], format: 'html' }),
  moreFill('html_keeps_new_lines_and_tabs', '{{first_name}}', { first_name: 'a\r\nb\rc\td\u0085e' }, 'a\nb\nc\tde', { format: 'html' }),
  moreFill('html_quotes_in_a_title', '<img alt="{{first_name}}">', { first_name: '" onload="x' }, '<img alt="&quot; onload=&quot;x">', { format: 'html' }),
  moreFill('three_braces', '{{{first_name}}}', { first_name: 'Ada' }, '{Ada}'),
  moreFill('two_braces_in_the_single_style', '{{first_name}}', { first_name: 'Ada' }, '{Ada}', { style: '{ }' }),
  moreFill('a_new_line_inside_is_no_variable', '{{ first_name\n}}', { first_name: 'Ada' }, '{{ first_name\n}}'),
  moreFill('a_fallback_in_the_content_is_no_variable', '{{first_name|there}}', { first_name: 'Ada' }, '{{first_name|there}}'),
  moreFill('a_name_of_41_characters_is_no_variable', `{{${'a'.repeat(41)}}}`, { [`${'a'.repeat(41)}`]: 'x' }, `{{${'a'.repeat(41)}}}`, { variables: [serverVar('a'.repeat(41))] }),
  moreFill('a_name_of_40_characters', `{{${'a'.repeat(40)}}}`, { [`${'a'.repeat(40)}`]: 'x' }, 'x', { variables: [serverVar('a'.repeat(40))] }),
  moreFill('percent_after_a_number', '100%first_name%', { first_name: 'Ada' }, '100Ada', { style: '% %' }),
  moreFill('percent_is_read_left_to_right', '50%off%first_name%', { first_name: 'Ada' }, '50%off%first_name%', { style: '% %' }),
  moreFill('percent_takes_no_spaces', '% first_name %', { first_name: 'Ada' }, '% first_name %', { style: '% %' }),
  moreFill('star_with_spaces', '*| first_name |*', { first_name: 'Ada' }, 'Ada', { style: '*| |*' }),
  moreFill('link_is_not_escaped_in_text', 'Stop: {{unsubscribe_url}}', { unsubscribe_url: ' https://shop.example:8443/u?a=1&b=2#x ' }, 'Stop: https://shop.example:8443/u?a=1&b=2#x', { variables: [UNSUB] }),
  moreFill('link_host_only', '{{unsubscribe_url}}', { unsubscribe_url: 'https://shop.example' }, 'https://shop.example', { variables: [UNSUB] }),
  moreFill('link_2048_characters', '{{unsubscribe_url}}', { unsubscribe_url: `https://shop.example/${'a'.repeat(2027)}` }, `https://shop.example/${'a'.repeat(2027)}`, { variables: [UNSUB] }),
  ...[
    ['2049_characters', `https://shop.example/${'a'.repeat(2028)}`],
    ['with_upper_case_scheme', 'HTTPS://shop.example/'],
    ['without_a_host', 'https:///u'],
    ['host_ends_with_a_hyphen', 'https://shop-/u'],
    ['with_a_long_port', 'https://shop.example:123456/'],
    ['with_another_script', 'https://shop.example/\u00e9'],
    ['with_a_new_line', 'https://shop.example/a\nb'],
    ['with_braces', 'https://shop.example/{{plan}}'],
    ['with_a_password', 'https://a:b@shop.example/'],
    ['as_a_number', 7],
  ].map(([id, value]) => moreFill(`link_${id}`, '<a href="{{unsubscribe_url}}">Stop</a>', { unsubscribe_url: value }, ['unsubscribe_url'], { variables: [UNSUB], format: 'html' })),
  moreFill('clikgate_link', '<a href="{{referral_link}}">Share</a>', { referral_link: 'https://bad.example/' }, '<a href="https://go.shop.example/ada">Share</a>', { variables: [clikgateVar('referral_link', 'https://go.shop.example/ada', 'link')], format: 'html' }),
  moreFill('every_missing_name_once_in_order', '{{plan}} {{unsubscribe_url}} {{first_name}} {{plan}} {{city}}', { city: '' }, ['plan', 'unsubscribe_url', 'city'], { variables: [serverVar('city'), FIRST, UNSUB, serverVar('plan')] }),
  // Links that values make
  moreFill('two_values_make_a_link_in_a_line', '{{a}}{{b}}', BAD_COM, 'xy', { variables: AB, format: 'line' }),
  moreFill('a_value_after_typed_text_makes_a_link', 'Go to shop.{{a}} now', { a: 'com' }, 'Go to shop.x now', { variables: AB }),
  moreFill('a_number_makes_a_link', '{{a}}.com', { a: 5 }, 'x.com', { variables: AB }),
  moreFill('an_email_address_of_two_values_is_no_link', '{{a}}@{{b}}', { a: 'ada', b: 'shop' }, 'ada@shop', { variables: AB }),
  moreFill('an_email_address_with_a_typed_end_is_no_link', '{{a}}@example.com', { a: 'ada' }, 'ada@example.com', { variables: AB }),
  moreFill('a_value_next_to_a_typed_link_is_not_put_in', 'https://shop.example/{{a}}', { a: 'ada' }, 'https://shop.example/x', { variables: AB }),
  moreFill('a_piece_judged_first_spares_a_later_one', '{{a}}{{b}} {{c}}{{b}}', { ...BAD_COM, c: 'worse' }, 'xy worsey', { variables: ABC }),
  moreFill('the_same_pieces_the_other_way_round', '{{c}}{{b}} {{a}}{{b}}', { ...BAD_COM, c: 'worse' }, 'zy bady', { variables: ABC }),
  moreFill('a_fallback_put_in_makes_a_link_with_an_earlier_value', '{{a}}{{c}} {{a}}{{b}}', { a: 'go', b: '.com', c: 'om' }, 'bad.c8 bad.c9', { variables: [serverVar('a', 'bad.c'), serverVar('b', '9'), serverVar('c', '8')] }),
  moreFill('a_fallback_without_a_value_is_not_judged', 'bad{{b}}', {}, 'bad.com', { variables: [serverVar('b', '.com')] }),
  moreFill('a_mark_in_the_content_parts_nothing', '{{a}}\u0001{{b}}', BAD_COM, 'x\u0001y', { variables: AB }),
  moreFill('a_control_in_the_content_parts_nothing', '{{a}}\u0007{{b}}', BAD_COM, 'x\u0007y', { variables: AB }),
  moreFill('a_direction_mark_in_the_content_parts_nothing', '{{a}}\u202e{{b}}', BAD_COM, 'x\u202ey', { variables: AB }),
  moreFill('an_invisible_character_in_the_content_parts_nothing', '{{a}}\u200b{{b}}', BAD_COM, 'x\u200by', { variables: AB }),
  moreFill('only_the_text_as_it_stands_is_read', '{{a}}', { a: '\u05d0 com\u200f.\u200fbad' }, '\u05d0 com\u200f.\u200fbad', { variables: AB }),
  moreFill('a_no_break_space_parts', '{{a}}\u00a0{{b}}', BAD_COM, 'bad\u00a0.com', { variables: AB }),
  moreFill('a_no_break_space_reference_parts', '{{a}}&nbsp;{{b}}', BAD_COM, 'bad&nbsp;.com', { variables: AB, format: 'html' }),
  moreFill('a_line_break_tag_parts', '{{a}}<br>{{b}}', BAD_COM, 'bad<br>.com', { variables: AB, format: 'html' }),
  moreFill('a_comment_parts_nothing', '{{a}}<!-- > -->{{b}}', BAD_COM, 'x<!-- > -->y', { variables: AB, format: 'html' }),
  moreFill('tags_are_text_in_format_text', '<b>{{a}}</b>{{b}}', BAD_COM, '<b>bad</b>.com', { variables: AB }),
  moreFill('alt_and_title_are_judged_by_value_only', '<img alt="{{a}}{{b}}" title="{{a}}{{b}}">', BAD_COM, '<img alt="bad.com" title="bad.com">', { variables: AB, format: 'html' }),
  moreFill('a_value_refused_in_the_text_is_refused_in_the_alt', '<img alt="{{a}}"><i>{{a}}</i>{{b}}', BAD_COM, '<img alt="x"><i>x</i>y', { variables: AB, format: 'html' }),
  // A link that ends where another script begins
  ...[['cyrillic', 'bad.com\u0436'], ['han', 'bad.com\u4e2d'], ['hebrew', 'bad.com\u05d0'], ['a_sign', 'bad.com\u2192'], ['in_front', '\u4e2dbad.com'], ['both_sides', '\u4e2dbad.com\u4e2d'], ['a_wide_full_stop', 'bad\u3002com\u4e2d']].map(([id, a]) => moreFill(`a_link_next_to_another_script.${id}`, '{{a}}', { a }, 'x', { variables: AB })),
  moreFill('a_link_next_to_another_script.of_two_values', '{{a}}{{b}}', { a: 'bad.c', b: 'om\u0436' }, 'xy', { variables: AB }),
  moreFill('a_link_next_to_another_script.typed', '{{a}}\u4e2d', { a: 'bad.com' }, 'x\u4e2d', { variables: AB }),
  moreFill('a_link_next_to_another_script.after_the_value', 'bad.{{a}}\u4e2d', { a: 'com' }, 'bad.x\u4e2d', { variables: AB }),
  ...[['accents', '\u1eccj\u00e0 \u1eb8\u0300k\u1ecd\u0301'], ['another_script', '\u4e2d\u6587.\u4e2d'], ['an_initial', 'J.\u4e2d'], ['an_email_address', 'ada@example.com\u4e2d']].map(([id, a]) => moreFill(`no_link_next_to_another_script.${id}`, '{{a}}', { a }, a, { variables: AB })),
  // IPv4 addresses
  ...[['alone', '192.0.2.7'], ['port', '192.0.2.7:8080'], ['path', '192.0.2.7/pay'], ['sentence', 'see 192.0.2.7.'], ['brackets', '(192.0.2.7)'], ['wide_digits', '\uff11\uff19\uff12.0.2.7'], ['wide_full_stops', '192\u30020\u30022\u30027'], ['another_script', '192.0.2.7\u4e2d'], ['limits', '255.255.255.255']].map(([id, a]) => moreFill(`an_ipv4_address.${id}`, '{{a}}', { a }, 'x', { variables: AB })),
  moreFill('an_ipv4_address.of_two_values', '{{a}}.{{b}}', { a: '192.0', b: '2.7' }, 'x.y', { variables: AB }),
  ...[['2.5'], ['10.30'], ['1.2.3'], ['v1.2.3.4'], ['1.2.3.4.5'], ['256.1.1.1'], ['1.1.1.256'], ['1.250.000.000'], ['01.02.03.04'], ['192.0.2.7a'], ['12.345.678.90']].map(([a]) => moreFill(`no_ipv4_address.${a.replace(/\./g, '_')}`, '{{a}}', { a }, a, { variables: AB })),
  // What the team's HTML begins right before a variable is not finished by its value
  moreFill('an_ampersand_before_a_value.name', '<p>{{a}}&{{b}}</p>', { a: 'bad', b: 'period;com' }, '<p>bad&amp;period;com</p>', { variables: AB, format: 'html' }),
  moreFill('an_ampersand_before_a_value.number', '<p>{{a}}&{{b}}</p>', { a: 'bad', b: '#46;com' }, '<p>bad&amp;#46;com</p>', { variables: AB, format: 'html' }),
  moreFill('an_ampersand_before_a_value.direction', '<p>Tom&{{b}}</p>', { b: '#x202e;gnp.exe' }, '<p>Tom&amp;#x202e;gnp.exe</p>', { variables: AB, format: 'html' }),
  moreFill('an_ampersand_before_a_value.half_a_number', '<p>bad&#{{a}}</p>', { a: '46;com' }, '<p>bad&amp;#46;com</p>', { variables: AB, format: 'html' }),
  moreFill('an_ampersand_before_a_value.half_a_name', '<p>bad&per{{a}}</p>', { a: 'iod;com' }, '<p>bad&amp;period;com</p>', { variables: AB, format: 'html' }),
  moreFill('an_ampersand_before_a_value.two_values', '<p>&{{a}}{{b}}</p>', { a: '#4', b: '6;' }, '<p>&amp;#46;</p>', { variables: AB, format: 'html' }),
  moreFill('an_ampersand_before_a_value.alt', '<img alt="a&{{a}}">', { a: 'quot; x' }, '<img alt="a&amp;quot; x">', { variables: AB, format: 'html' }),
  moreFill('an_ampersand_before_a_value.fallback', '<p>&{{a}}</p>', {}, '<p>&amp;x</p>', { variables: AB, format: 'html' }),
  moreFill('an_ampersand_before_a_value.whole_reference', '<p>&amp;{{a}}&nbsp;{{a}}& {{a}}</p>', { a: 'lt;' }, '<p>&amp;lt;&nbsp;lt;& lt;</p>', { variables: AB, format: 'html' }),
  moreFill('an_ampersand_before_a_value.another_variable', '<p>&{{other}}{{a}}</p>', { a: 'lt;' }, '<p>&{{other}}lt;</p>', { variables: AB, format: 'html' }),
  moreFill('an_ampersand_before_a_value.text', 'R&{{a}} <{{b}}', { a: 'D', b: 'c' }, 'R&D <c', { variables: AB }),
  moreFill('a_tag_begun_before_a_value.comment', '<p>x <{{b}} y</p>', { b: '!--' }, '<p>x &lt;!-- y</p>', { variables: AB, format: 'html' }),
  moreFill('a_tag_begun_before_a_value.name', '<p>x <{{b}} y</p>', { b: 'style' }, '<p>x &lt;style y</p>', { variables: AB, format: 'html' }),
  moreFill('a_tag_begun_before_a_value.closing', '<p>x </{{b}}> y</p>', { b: 'p' }, '<p>x &lt;/p> y</p>', { variables: AB, format: 'html' }),
  moreFill('a_tag_begun_before_a_value.no_gap_for_a_link', '<p>{{a}}.<{{b}}>com</p>', { a: 'bad', b: 'b' }, '<p>bad.&lt;b>com</p>', { variables: AB, format: 'html' }),
  // Inside a tag, a text variable stands in a quoted alt or title only
  moreFill('in_a_tag.quoted', '<img alt="{{a}}" title = \'{{b}}\'>', { a: 'Ada onload=x', b: 'Bo' }, '<img alt="Ada onload=x" title = \'Bo\'>', { variables: AB, format: 'html' }),
  ...[
    ['unquoted_alt', '<img alt={{a}}>'],
    ['unquoted_title', '<p title= {{a}}>b</p>'],
    ['a_name', '<p {{a}}>b</p>'],
    ['a_half_name', '<p on{{a}}="b">b</p>'],
    ['the_tag', '<p{{a}}>b</p>'],
    ['a_closing_tag', '<p>b</p {{a}}>'],
    ['a_quoted_title_of_a_closing_tag', '<p>b</p title="{{a}}">'],
    ['a_quoted_alt_of_a_closing_tag', '<p>b</p alt=\'{{a}}\'>'],
    ['another_attribute', '<p class="{{a}}">b</p>'],
    ['an_href', '<a href="https://shop.example/?n={{a}}">b</a>'],
    ['after_a_quoted_alt', '<img alt="b" {{a}}>'],
    ['a_style', '<style>p{color:{{a}}}</style>'],
    ['a_script', '<script>{{a}}</script>'],
    ['a_declaration', '<!doctype {{a}}>'],
  ].map(([id, content]) => moreFill(`in_a_tag.${id}`, content, { a: 'zq' }, content.replace('{{a}}', 'x'), { variables: AB, format: 'html' })),
  moreFill('in_a_tag.everywhere_in_the_content', '<p>{{a}} {{b}}</p><img alt={{a}}>', { a: 'zq', b: 'Bo' }, '<p>x Bo</p><img alt=x>', { variables: AB, format: 'html' }),
  moreFill('in_a_tag.without_a_fallback', '<img alt={{a}}>', { a: 'zq' }, ['a'], { variables: [serverVar('a')], format: 'html' }),
  moreFill('in_a_tag.a_link', '<a class="b" href="{{unsubscribe_url}}">Stop</a>', { unsubscribe_url: 'https://shop.example/u' }, '<a class="b" href="https://shop.example/u">Stop</a>', { variables: [UNSUB], format: 'html' }),
  moreFill('in_a_tag.a_comment', '<!-- {{a}} --><p>{{a}}</p>', { a: 'zq' }, '<!-- zq --><p>zq</p>', { variables: AB, format: 'html' }),
  // In a comment, a value must not be able to end it: "-->" and "--!>" do, and "<!-->" and "<!--->" are whole ones
  ...[
    ['two_hyphens_at_its_end', '<!-- {{a}}> b -->', 'zq--'],
    ['two_hyphens_and_a_mark', '<!-- {{a}}> b -->', 'zq--!'],
    ['two_hyphens_inside', '<!-- {{a}} -->', 'z--q'],
    ['two_hyphens_at_its_start', '<!-- {{a}} -->', '--zq'],
    ['two_hyphens_alone', '<!-- {{a}}> b -->', '--'],
    ['two_hyphens_after_the_cleaning', '<!-- {{a}} -->', 'z-\u202e-q'],
    ['two_hyphens_after_a_control', '<!-- {{a}} -->', 'z-\u0007-q'],
    ['a_hyphen_after_a_direction_mark', '<!-- -{{a}}> b -->', '\u2066-'],
    ['a_hyphen_at_its_end', '<!-- {{a}}-> b -->', 'zq-'],
    ['a_hyphen_at_its_start', '<!-- -{{a}} -->', '-zq'],
    ['a_hyphen_alone', '<!--{{a}}> b -->', '-'],
    ['a_mark_at_its_start', '<!-- --{{a}}> b -->', '!'],
    ['a_mark_after_another_beginning', '<!-- <!--{{a}}> b -->', '!'],
    ['a_comment_without_an_end', '<p>b</p><!-- {{a}}', 'zq--'],
    ['a_conditional_comment', '<!--[if mso]><p>{{a}}</p><![endif]-->', 'zq--'],
  ].map(([id, content, a]) => moreFill(`in_a_comment.${id}`, content, { a }, content.replace('{{a}}', 'x'), { variables: AB, format: 'html' })),
  moreFill('in_a_comment.two_values', '<!-- {{a}}{{b}}> c -->', { a: 'zq-', b: '-' }, '<!-- xy> c -->', { variables: AB, format: 'html' }),
  moreFill('in_a_comment.two_values_and_a_mark', '<!-- {{a}}{{b}}> c -->', { a: 'zq-', b: '-!' }, '<!-- xy> c -->', { variables: AB, format: 'html' }),
  moreFill('in_a_comment.everywhere_in_the_content', '<!-- {{a}} --><p>{{a}} {{b}}</p>', { a: 'zq--', b: 'Bo' }, '<!-- x --><p>x Bo</p>', { variables: AB, format: 'html' }),
  moreFill('in_a_comment.without_a_fallback', '<!-- {{a}} -->', { a: 'zq--' }, ['a'], { variables: [serverVar('a')], format: 'html' }),
  moreFill('in_a_comment.not_a_comment', '<p>{{a}}</p>', { a: '-- zq --!' }, '<p>-- zq --!</p>', { variables: AB, format: 'html' }),
  moreFill('in_a_comment.after_one', '<!-- b --><p>{{a}}</p><!-->{{a}}<!--->{{a}}', { a: 'zq--' }, '<!-- b --><p>zq--</p><!-->zq--<!--->zq--', { variables: AB, format: 'html' }),
  moreFill('in_a_comment.text', '<!-- {{a}} -->', { a: 'zq--' }, '<!-- zq-- -->', { variables: AB }),
  ...[
    ['a_name', 'Ada', 'Ada'],
    ['a_hyphen_inside', 'Ada-Lu Bo', 'Ada-Lu Bo'],
    ['hyphens_apart', 'A - b-c', 'A - b-c'],
    ['a_mark_at_its_end', 'Ada!', 'Ada!'],
    ['a_dash', '\u2014Ada\u2014', '\u2014Ada\u2014'],
    ['an_angle_bracket', '>Ada', '&gt;Ada'],
    ['a_whole_end', 'Ada - ->', 'Ada - -&gt;'],
  ].map(([id, a, shown]) => moreFill(`in_a_comment.allowed.${id}`, '<!--[if mso]><p>Hi {{a}}</p><![endif]--><!--{{a}}-->', { a }, `<!--[if mso]><p>Hi ${shown}</p><![endif]--><!--${shown}-->`, { variables: AB, format: 'html' })),
  moreFill('in_a_tag.text', '<img alt={{a}}>', { a: 'zq' }, '<img alt=zq>', { variables: AB }),
  moreFill('every_missing_name_in_order_of_first_use', '{{c}} {{a}}{{b}} {{plan}}', BAD_COM, ['c', 'a', 'b', 'plan'], { variables: [serverVar('a'), serverVar('b'), serverVar('c'), serverVar('plan')] }),
];
const fillCase = (c) => ({
  id: `messages.fill.${c.id}`,
  description: `fill(): ${c.id.replace(/_/g, ' ')}`,
  steps: [{
    call: 'messages.fill',
    args: { content: c.content, values: c.values, variables: c.variables, style: c.style, format: c.format },
    expect: c.missing ? { error: { class: 'MissingVariablesError', code: 'missing_variable', http_status: null, names: c.missing } } : { result: { value: c.filled }, exact: true },
  }],
  expect: { requests: [] },
});

const SRQ = 'srq_01JCK8Z9V7Q4M2N6P8R0S2T4SR';
const SRQ2 = 'srq_01JCK8Z9V7Q4M2N6P8R0S2T4SS';
const LEASE = 'a1'.repeat(16);
const LEASE2 = 'b2'.repeat(16);
const MSG_PERSON = 'user_8841';
const ADDRESS = 'ada@shop.example';
const STOP = 'https://shop.example/stop?u=8841&c=email';
const MSG_FLW = 'flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL';
const MSG_STP = 'stp_email_1';
const sendRequest = (over = {}) => ({
  object: 'send_request',
  id: SRQ,
  protocol: 1,
  livemode: false,
  channel: 'email',
  customer_id: MSG_PERSON,
  flow_id: MSG_FLW,
  step_id: MSG_STP,
  purpose: 'marketing',
  created_at: '2026-10-26T11:59:00Z',
  expires_at: '2026-10-27T11:59:00Z',
  variable_style: '{{ }}',
  variables: [FIRST, clikgateVar('coupon_code', 'SAVE10'), UNSUB],
  email: {
    subject: 'A gift for {{first_name}}',
    from_name: null,
    html: '<p>Hi {{first_name}}, use {{coupon_code}}. <a href="{{unsubscribe_url}}">Stop</a></p>',
    text: 'Hi {{first_name}}, use {{coupon_code}}. Stop: {{unsubscribe_url}}',
    provider_template_id: null,
  },
  ...over,
});
const smsRequest = (over = {}) => {
  const { email: _, ...rest } = sendRequest();
  return { ...rest, channel: 'sms', purpose: null, variables: [FIRST], sms: { text: 'Hi {{first_name}}' }, ...over };
};
const offered = (...requests) => ok({ requests: requests.map((request, i) => ({ lease_id: i === 0 ? LEASE : LEASE2, lease_seconds: 60, request })) });
const DECLARED = ok({ object: 'send_server', variable_style: '{{ }}', variables: { accepted: 0, refused: [] } });
const STARTED = ok({ id: SRQ, status: 'started' });
const answered = (status) => ok({ id: SRQ, status });
const HEX32 = { $regex: '^[0-9a-f]{32}$' };
const declareRequest = (over = {}) => ({
  method: 'POST',
  path: '/v1/send-requests/server',
  json: { protocol: 1, worker_id: HEX32, sdk: { name: { $regex: '^(node|python|php|java|dotnet|go)$' }, version: { $regex: '^[0-9]+\\.[0-9]+\\.[0-9]+' } }, variable_style: '{{ }}', channels: ['email'], variables: [], ...over },
});
const leaseRequest = (channels = ['email']) => ({ method: 'POST', path: '/v1/send-requests/lease', json: { protocol: 1, worker_id: HEX32, wait_seconds: 25, max_requests: 5, channels } });
// Made fresh for each handling of a request
const ATTEMPT = { $regex: '^[0-9a-f]{32}$' };
const C3 = 'c3'.repeat(16);
/** `start` and `result` as Clikgate answers them, by lease and attempt_id */
const REAL_START = { action: 'start' };
const startRequest = (id = SRQ, lease_id = LEASE) => ({ method: 'POST', path: `/v1/send-requests/${id}/start`, json: { lease_id, attempt_id: ATTEMPT } });
const sameStart = (as) => ({ ...startRequest(), attempt_id_same_as: as });
const otherStart = (than, ...of) => ({ ...startRequest(...of), attempt_id_differs_from: than });
const REAL_RESULT = { action: 'result' };
/** A result of the SDK's own: always with the attempt_id of its handling */
const resultRequest = (outcome, id = SRQ, lease_id = LEASE) => ({ method: 'POST', path: `/v1/send-requests/${id}/result`, json: { lease_id, attempt_id: ATTEMPT, ...outcome } });
const resultOf = (start, ...of) => ({ ...resultRequest(...of), attempt_id_same_as: start });
const handResult = (outcome, attempt_id) => ({ ...resultRequest(outcome), json: { lease_id: LEASE, ...(attempt_id === undefined ? {} : { attempt_id }), ...outcome } });
const VALUES = { return: { first_name: 'Ada <b>', unsubscribe_url: STOP } };
const sentBase = { id: SRQ, channel: 'email', customer_id: MSG_PERSON, livemode: false, flow_id: MSG_FLW, step_id: MSG_STP, purpose: 'marketing', expires_at: '2026-10-27T11:59:00Z', contact: ADDRESS };
const SENT_EMAIL = {
  ...sentBase,
  email: {
    subject: 'A gift for Ada <b>',
    from_name: null,
    html: '<p>Hi Ada &lt;b&gt;, use SAVE10. <a href="https://shop.example/stop?u=8841&amp;c=email">Stop</a></p>',
    text: `Hi Ada <b>, use SAVE10. Stop: ${STOP}`,
    provider_template_id: null,
    template_data: null,
    headers: { 'List-Unsubscribe': `<${STOP}>` },
  },
};
const ASKED = { customer_id: MSG_PERSON, needed: ['first_name', 'unsubscribe_url'], channel: 'email' };
/** What must never be in a log line, whatever happens. */
const PRIVATE = [MSG_PERSON, ADDRESS, 'Ada', STOP, LEASE, 'SAVE10', '+2348030000000', 'secret detail'];
const EMAIL_APP = { channels: ['email'], values: VALUES, contact: { return: ADDRESS } };
/** One turn of the connection that is given one request: the answers after the lease, and what is expected after it. */
const turn = (id, description, { app = EMAIL_APP, request = sendRequest(), then = [], requests = [], sent = [], asked = [ASKED], warnings = [], client, languages, more = {} }) => ({
  id: `messages.poll.${id}`,
  description,
  ...(languages ? { languages } : {}),
  ...(client ? { client } : {}),
  responses: [DECLARED, offered(request), ...then],
  steps: [{ call: 'messages.poll', args: app, expect: { result: { sent, values_calls: asked }, exact: true } }],
  expect: { requests: [declareRequest({ channels: app.channels }), leaseRequest(app.channels), ...requests], warnings, logs_exclude: PRIVATE, ...more },
});
const sentOnce = (outcome, sentStatus = outcome.status) => ({ then: [STARTED, answered(sentStatus)], requests: [startRequest(), resultOf(2, outcome)], sent: [SENT_EMAIL] });
const notStarted = (outcome) => ({ then: [answered(outcome.status)], requests: [resultRequest(outcome)] });

const RICH_PUSH = { design_id: 'iam_01JCK8Z9V7Q4M2N6P8R0S2T4RP', version: 3, variant: 'b', group: 'pug_yYW9QB9aUaVwXaonkkk5kYTewl', template: 'countdown', android_data: true, expires_at: 1793037600 };
const richPushRequest = (over = {}) => {
  const { sms: _, ...rest } = smsRequest();
  return {
    ...rest, channel: 'push', variables: [FIRST, { name: 'due_at', source: 'server', kind: 'text', fallback: null }, { name: 'amount_due', source: 'server', kind: 'text', fallback: null }],
    push: {
      app_id: APP, title: 'Hi {{first_name}}', body: 'Your bill is due', image_url: null, deep_link: 'https://go.shop.example/pay',
      rich: { ...RICH_PUSH, values: [{ name: 'ends_at', kind: 'number', template: '{{due_at}}' }, { name: 'reward_amount', kind: 'text', template: '{{amount_due}}' }], fixed_values: { progress: 40, ends_at: 1798000000 }, ...over },
    },
  };
};

const sendEvent = (object, over = {}) => JSON.stringify({ id: 'evt_01JCK8Z9V7Q4M2N6P8R0S2T4EV', object: 'event', type: 'send_request.created', api_version: '2026-10-01', created_at: '2026-10-26T12:00:00Z', organization_id: 'org_01JCK8Z9V7Q4M2N6P8R0S2T4OR', livemode: false, data: { object, previous_attributes: null }, ...over });
const delivery = (raw_body, app = EMAIL_APP, over = {}) => ({ ...app, headers: { 'Clikgate-Signature': hdr(NOW_S, sig(SECRET, NOW_S, raw_body)) }, raw_body, secret: SECRET, ...over });
const hook = (id, description, args, result, { client, responses = [], requests = [], warnings = [], sent = [], asked = [] } = {}) => ({
  id: `messages.webhook.${id}`,
  description,
  ...(client ? { client } : {}),
  responses,
  steps: [{ call: 'messages.webhook', args, expect: { result: { ...result, sent, values_calls: asked }, exact: true } }],
  expect: { requests, warnings, logs_exclude: [...PRIVATE, SECRET] },
});
const EVENT = sendEvent({ ...sendRequest(), lease_id: LEASE });
const hookError = (code) => ({ error: { code, message: { $any: true } } });
const NOW_AT = '2026-10-26T12:00:00Z';
const OPT_OUT = { method: 'POST', path: '/v1/message-opt-outs' };
const refusedItem = (code) => ok({ accepted: 0, rejected: [{ index: 0, code }] });

add('messages', 'Messages the business server sends: fill, variables, opt-outs, reports, the outgoing connection and the webhook route (SPEC 40)', [
  ...FILL.map(fillCase),
  ...FILL_MORE.map(fillCase),
  {
    id: 'messages.fill.declared_variables',
    description: 'Without variables, fill uses the declared ones and unsubscribe_url; another name stays as written; without a style, the client\'s',
    client: { messages: { variable_style: '{ }' } },
    steps: [
      { call: 'messages.set_variables', args: { variables: [{ name: 'first_name', description: 'The first name' }, { name: 'plan' }] }, expect: { result: null } },
      { call: 'messages.fill', args: { content: '{first_name} {nickname} {unsubscribe_url}', values: { first_name: 'A&B', nickname: 'x', unsubscribe_url: STOP }, format: 'html' }, expect: { result: { value: 'A&amp;B {nickname} https://shop.example/stop?u=8841&amp;c=email' }, exact: true } },
      { call: 'messages.fill', args: { content: '{first_name} {plan}', values: {}, format: 'text' }, expect: { error: { class: 'MissingVariablesError', names: ['first_name', 'plan'] } } },
    ],
    expect: { requests: [] },
  },
  {
    id: 'messages.fill.unknown_format_and_style',
    description: 'A format or style that does not exist is refused, and the message never holds the content or a value',
    steps: [
      { call: 'messages.fill', args: { content: 'secret detail', values: { first_name: ADDRESS }, format: 'markdown' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'format', message_excludes: ['secret detail', ADDRESS] } } },
      { call: 'messages.fill', args: { content: 'secret detail', values: { first_name: ADDRESS }, format: 'text', style: '[ ]' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'style', message_excludes: ['secret detail', ADDRESS] } } },
    ],
    expect: { requests: [] },
  },
  {
    id: 'messages.config_error.variable_style',
    description: 'A variable style that does not exist: ConfigurationError at construction',
    client: { messages: { variable_style: '[ ]' } },
    steps: [],
    expect: { construct_error: { class: 'ConfigurationError', code: 'invalid_option', param: 'messages' }, requests: [] },
  },

  // Opt-outs
  {
    id: 'messages.opt_out',
    description: 'opt_out sends one item, the customer ID in the body only, with the time it was called',
    responses: [ok({ accepted: 1, rejected: [] })],
    steps: [{ call: 'messages.opt_out', args: { customer_id: MSG_PERSON, channel: 'sms' }, expect: { result: null } }],
    expect: { requests: [{ ...OPT_OUT, query: {}, json: { opt_outs: [{ customer_id: MSG_PERSON, channel: 'sms', opted_out: true, at: NOW_AT }] } }], logs_exclude: PRIVATE },
  },
  {
    id: 'messages.opt_out.at',
    description: 'opt_out with the time the person chose',
    responses: [ok({ accepted: 1, rejected: [] })],
    steps: [{ call: 'messages.opt_out', args: { customer_id: MSG_PERSON, channel: 'email', at: { $datetime: '2026-10-26T09:00:00Z' } } }],
    expect: { requests: [{ ...OPT_OUT, json: { opt_outs: [{ customer_id: MSG_PERSON, channel: 'email', opted_out: true, at: '2026-10-26T09:00:00Z' }] } }] },
  },
  {
    id: 'messages.opt_in',
    description: 'opt_in sends opted_out false, with the time it was called',
    responses: [ok({ accepted: 1, rejected: [] })],
    steps: [{ call: 'messages.opt_in', args: { customer_id: MSG_PERSON, channel: 'push' }, expect: { result: null } }],
    expect: { requests: [{ ...OPT_OUT, json: { opt_outs: [{ customer_id: MSG_PERSON, channel: 'push', opted_out: false, at: NOW_AT }] } }] },
  },
  {
    id: 'messages.opt_out.tried_again',
    description: 'The time of an opt-out is taken once, before the first try; another call has a time of its own',
    responses: [err(503, 'server', 'unavailable', 'x'), ok({ accepted: 1, rejected: [] }), ok({ accepted: 1, rejected: [] })],
    steps: [
      { call: 'messages.opt_out', args: { customer_id: MSG_PERSON, channel: 'sms' }, expect: { result: null } },
      { call: 'advance_clock', args: { ms: 61_500 } },
      { call: 'messages.opt_in', args: { customer_id: MSG_PERSON, channel: 'sms' }, expect: { result: null } },
    ],
    expect: {
      requests: [
        { ...OPT_OUT, json: { opt_outs: [{ customer_id: MSG_PERSON, channel: 'sms', opted_out: true, at: NOW_AT }] } },
        { ...OPT_OUT, json: { opt_outs: [{ customer_id: MSG_PERSON, channel: 'sms', opted_out: true, at: NOW_AT }] }, idempotency_key_same_as: 0 },
        { ...OPT_OUT, json: { opt_outs: [{ customer_id: MSG_PERSON, channel: 'sms', opted_out: false, at: { $regex: '^2026-10-26T12:01:0[0-9]' } }] } },
      ],
    },
  },
  {
    id: 'messages.opt_out.refused',
    description: 'An opt-out the API refuses is raised with its code, never lost; the message has no customer ID',
    responses: [refusedItem('invalid_customer_id')],
    steps: [{ call: 'messages.opt_out', args: { customer_id: MSG_PERSON, channel: 'sms' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_customer_id', http_status: null, message_excludes: [MSG_PERSON] } } }],
    expect: { requests: [OPT_OUT] },
  },
  {
    id: 'messages.opt_out.private_mode',
    description: 'The private-mode guard does not stop an opt-out',
    client: { private_mode: true },
    responses: [ok({ accepted: 1, rejected: [] })],
    steps: [{ call: 'messages.opt_out', args: { customer_id: MSG_PERSON, channel: 'sms' }, expect: { result: null } }],
    expect: { requests: [OPT_OUT] },
  },
  {
    id: 'messages.opt_out.local_checks',
    description: 'An empty customer ID and an unknown channel are refused before anything is sent',
    steps: [
      { call: 'messages.opt_out', args: { customer_id: '', channel: 'sms' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'customer_id', http_status: null } } },
      { call: 'messages.opt_in', args: { customer_id: MSG_PERSON, channel: 'whatsapp' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_channel', param: 'channel', http_status: null, message_excludes: [MSG_PERSON] } } },
      { call: 'messages.report_opt_outs', args: { opt_outs: [] }, expect: { error: { class: 'InvalidRequestError', code: 'batch_empty' } } },
      { call: 'messages.get_opt_outs', args: { customer_id: '' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'customer_id' } } },
      { call: 'messages.report_delivery', args: { reports: [] }, expect: { error: { class: 'InvalidRequestError', code: 'batch_empty' } } },
      { call: 'messages.start', args: { id: '', lease_id: LEASE }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'id' } } },
      { call: 'messages.result', args: { id: SRQ, lease_id: LEASE, status: 'accepted', attempt_id: 'C3'.repeat(16) }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'attempt_id', http_status: null } } },
      { call: 'messages.result', args: { id: SRQ, lease_id: LEASE, status: 'failed', code: 'secret detail' }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_code', param: 'code', message_excludes: ['secret detail'] } } },
    ],
    expect: { requests: [] },
  },
  {
    id: 'messages.report_opt_outs',
    description: 'report_opt_outs sends the items and returns what was refused, by position; opted_out is true and the time is now when not given',
    responses: [ok({ accepted: 1, rejected: [{ index: 1, code: 'invalid_time' }] })],
    steps: [{ call: 'messages.report_opt_outs', args: { opt_outs: [{ customer_id: MSG_PERSON, channel: 'sms' }, { customer_id: 'user_2', channel: 'email', opted_out: false, at: '2030-01-01T00:00:00Z' }] }, expect: { result: { accepted: 1, rejected: [{ index: 1, code: 'invalid_time' }] } } }],
    expect: { requests: [{ ...OPT_OUT, json: { opt_outs: [{ customer_id: MSG_PERSON, channel: 'sms', opted_out: true, at: NOW_AT }, { customer_id: 'user_2', channel: 'email', opted_out: false, at: '2030-01-01T00:00:00Z' }] } }] },
  },
  {
    id: 'messages.get_opt_outs',
    description: 'get_opt_outs asks with the customer ID in the body',
    responses: [ok({ object: 'message_opt_out_status', email: false, sms: true, push: false })],
    steps: [{ call: 'messages.get_opt_outs', args: { customer_id: MSG_PERSON }, expect: { result: { object: 'message_opt_out_status', email: false, sms: true, push: false } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/message-opt-outs/lookup', query: {}, json: { customer_id: MSG_PERSON } }] },
  },

  // Reports, start and result by hand
  {
    id: 'messages.report_delivery',
    description: 'report_delivery sends id, status and time, and nothing else an item holds',
    responses: [ok({ accepted: 1, rejected: [{ index: 1, code: 'not_found' }] })],
    steps: [{ call: 'messages.report_delivery', args: { reports: [{ id: SRQ, status: 'delivered', at: '2026-10-26T12:00:04Z', email: ADDRESS }, { id: SRQ2, status: 'bounced' }] }, expect: { result: { accepted: 1, rejected: [{ index: 1, code: 'not_found' }] } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/send-requests/reports', json: { reports: [{ id: SRQ, status: 'delivered', at: '2026-10-26T12:00:04Z' }, { id: SRQ2, status: 'bounced' }] } }] },
  },
  {
    id: 'messages.start_and_result',
    description: 'start and result by hand; start says which attempt_id it made, result sends one only when given; a 409 is a ConflictError',
    responses: [STARTED, answered('retry'), err(409, 'conflict', 'already_completed', 'This request has its result.')],
    steps: [
      { call: 'messages.start', args: { id: SRQ, lease_id: LEASE }, expect: { result: { id: SRQ, status: 'started', attempt_id: { $attempt_id_of: 0 } }, exact: true } },
      { call: 'messages.result', args: { id: SRQ, lease_id: LEASE, status: 'retry', code: 'rate_limited', retry_after_seconds: 120, attempt_id: C3 }, expect: { result: { id: SRQ, status: 'retry' } } },
      { call: 'messages.result', args: { id: SRQ, lease_id: LEASE, status: 'accepted' }, expect: { error: { class: 'ConflictError', code: 'already_completed', http_status: 409 } } },
    ],
    expect: { requests: [startRequest(), handResult({ status: 'retry', code: 'rate_limited', retry_after_seconds: 120 }, C3), handResult({ status: 'accepted' })] },
  },

  {
    id: 'messages.start.attempt_id',
    description: 'start by hand takes an attempt_id; without one it makes another for each call, which Clikgate refuses for a lease that is started',
    responses: [REAL_START, REAL_START, REAL_START],
    steps: [
      { call: 'messages.start', args: { id: SRQ, lease_id: LEASE, attempt_id: C3 }, expect: { result: { id: SRQ, status: 'started' } } },
      { call: 'messages.start', args: { id: SRQ, lease_id: LEASE, attempt_id: C3 }, expect: { result: { id: SRQ, status: 'started' } } },
      { call: 'messages.start', args: { id: SRQ, lease_id: LEASE }, expect: { error: { class: 'ConflictError', code: 'already_started', http_status: 409 } } },
      { call: 'messages.start', args: { id: SRQ, lease_id: LEASE, attempt_id: 'C3'.repeat(16) }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'attempt_id', http_status: null } } },
    ],
    expect: { requests: [{ ...startRequest(), json: { lease_id: LEASE, attempt_id: C3 } }, { ...startRequest(), json: { lease_id: LEASE, attempt_id: C3 } }, otherStart(0)] },
  },
  {
    id: 'messages.start.another_lease',
    description: 'A request that was started is refused to another lease, until its result is retry',
    responses: [REAL_START, REAL_START, REAL_RESULT, REAL_START],
    steps: [
      { call: 'messages.start', args: { id: SRQ, lease_id: LEASE, attempt_id: C3 }, expect: { result: { id: SRQ, status: 'started' } } },
      { call: 'messages.start', args: { id: SRQ, lease_id: LEASE2, attempt_id: C3 }, expect: { error: { class: 'ConflictError', code: 'already_started', http_status: 409 } } },
      { call: 'messages.result', args: { id: SRQ, lease_id: LEASE, status: 'retry', code: 'rate_limited', attempt_id: C3 }, expect: { result: { id: SRQ, status: 'retry' } } },
      { call: 'messages.start', args: { id: SRQ, lease_id: LEASE2 }, expect: { result: { id: SRQ, status: 'started' } } },
    ],
    expect: { requests: [{ ...startRequest(), json: { lease_id: LEASE, attempt_id: C3 } }, { ...startRequest(SRQ, LEASE2), json: { lease_id: LEASE2, attempt_id: C3 } }, handResult({ status: 'retry', code: 'rate_limited' }, C3), startRequest(SRQ, LEASE2)] },
  },
  {
    id: 'messages.result.attempt_id',
    description: 'Only the attempt that started a request may give it back: a retry with another attempt_id, or none, is refused; a final result without one is taken',
    responses: [REAL_START, REAL_RESULT, REAL_RESULT, REAL_RESULT, REAL_RESULT],
    steps: [
      { call: 'messages.start', args: { id: SRQ, lease_id: LEASE, attempt_id: C3 }, expect: { result: { id: SRQ, status: 'started', attempt_id: C3 }, exact: true } },
      { call: 'messages.result', args: { id: SRQ, lease_id: LEASE, status: 'retry', code: 'internal', attempt_id: 'd4'.repeat(16) }, expect: { error: { class: 'ConflictError', code: 'already_started', http_status: 409 } } },
      { call: 'messages.result', args: { id: SRQ, lease_id: LEASE, status: 'accepted', attempt_id: 'd4'.repeat(16) }, expect: { error: { class: 'ConflictError', code: 'already_started', http_status: 409 } } },
      { call: 'messages.result', args: { id: SRQ, lease_id: LEASE, status: 'retry', code: 'internal' }, expect: { error: { class: 'ConflictError', code: 'already_started', http_status: 409 } } },
      { call: 'messages.result', args: { id: SRQ, lease_id: LEASE, status: 'accepted' }, expect: { result: { id: SRQ, status: 'accepted' } } },
    ],
    expect: { requests: [{ ...startRequest(), json: { lease_id: LEASE, attempt_id: C3 } }, handResult({ status: 'retry', code: 'internal' }, 'd4'.repeat(16)), handResult({ status: 'accepted' }, 'd4'.repeat(16)), handResult({ status: 'retry', code: 'internal' }), handResult({ status: 'accepted' })] },
  },

  // Declaring
  {
    id: 'messages.declare',
    description: 'declare sends names and descriptions only (a value next to them is dropped), cut to their limits; refused names are one warning',
    client: { messages: { variable_style: '*| |*' } },
    responses: [ok({ object: 'send_server', variable_style: '*| |*', variables: { accepted: 1, refused: [{ name: ADDRESS, code: 'invalid_name' }, { name: 'coupon_code', code: 'reserved_name' }] } })],
    steps: [
      { call: 'messages.set_variables', args: { variables: [{ name: 'first_name', description: 'd'.repeat(130), value: 'Ada', sample: 'Ada' }, { name: 'n'.repeat(60) }, { name: ADDRESS }, { name: 'coupon_code' }] } },
      { call: 'messages.declare', expect: { result: { object: 'send_server', variables: { accepted: 1 } } } },
    ],
    expect: {
      requests: [declareRequest({ variable_style: '*| |*', channels: [], variables: [{ name: 'first_name', description: 'd'.repeat(120) }, { name: 'n'.repeat(41) }, { name: ADDRESS }, { name: 'coupon_code' }] })],
      warnings: ['messages_variable_refused'],
      logs_exclude: [ADDRESS, 'Ada'],
    },
  },
  {
    id: 'messages.set_variables.local_checks',
    description: 'More than 200 variables, or one without a name, is refused at once',
    steps: [
      { call: 'messages.set_variables', args: { variables: Array.from({ length: 201 }, (_, i) => ({ name: `v${i}` })) }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'variables' } } },
      { call: 'messages.set_variables', args: { variables: [{ description: 'no name' }] }, expect: { error: { class: 'InvalidRequestError', code: 'invalid_argument', param: 'variables' } } },
    ],
    expect: { requests: [] },
  },
  {
    id: 'messages.poll.declares_when_due',
    description: 'The connection declares on its first turn, not again on the next, and again after set_variables and after 12 hours; a refused declaration does not stop the lease',
    responses: [err(422, 'invalid_request', 'invalid_value', 'No.'), offered(), offered(), DECLARED, offered(), DECLARED, offered()],
    steps: [
      { call: 'messages.poll', args: { channels: ['email'] }, expect: { result: { sent: [], values_calls: [] } } },
      { call: 'messages.poll', args: { channels: ['email'] } },
      { call: 'messages.set_variables', args: { variables: [{ name: 'plan', description: 'The plan' }] } },
      { call: 'messages.poll', args: { channels: ['email'] } },
      { call: 'advance_clock', args: { ms: 43_200_000 } },
      { call: 'messages.poll', args: { channels: ['email'] } },
    ],
    expect: {
      requests: [declareRequest(), leaseRequest(), leaseRequest(), declareRequest({ variables: [{ name: 'plan', description: 'The plan' }] }), leaseRequest(), declareRequest({ variables: [{ name: 'plan', description: 'The plan' }] }), leaseRequest()],
      warnings: ['messages_declare_failed'],
    },
  },
  {
    id: 'messages.poll.lease_has_no_retries',
    description: 'A lease that fails is one attempt: the loop, not the retries, decides when to ask again',
    responses: [DECLARED, err(503, 'server', 'unavailable', 'Later.')],
    steps: [{ call: 'messages.poll', args: { channels: ['email'] }, expect: { error: { class: 'ServerError', code: 'unavailable' } } }],
    expect: { requests: [declareRequest(), leaseRequest()], sleeps_ms: [] },
  },
  {
    id: 'messages.poll.sending_off',
    description: 'While sending is off for the organisation, a turn fails with flows_sending_off',
    responses: [err(403, 'permission', 'flows_sending_off', 'Sending is off.')],
    steps: [{ call: 'messages.poll', args: { channels: ['email'] }, expect: { error: { class: 'PermissionError', code: 'flows_sending_off' } } }],
    expect: { requests: [declareRequest()] },
  },

  // One request on the connection
  turn('email', 'An email: values asked for, filled per format, the contact found, start, the send function, accepted. Nothing personal goes to Clikgate', sentOnce({ status: 'accepted' })),
  turn('live', 'A live key takes live requests', { ...sentOnce({ status: 'accepted' }), client: { api_key: LIVE_KEY }, request: sendRequest({ livemode: true }), sent: [{ ...SENT_EMAIL, livemode: true }] }),
  turn('sms_in_the_requests_style', "An SMS, filled in the request's style, not the client's", {
    ...sentOnce({ status: 'accepted' }),
    app: { channels: ['sms'], values: { return: { first_name: 'Ada' } }, contact: { return: '+2348030000000' } },
    request: smsRequest({ variable_style: '% %', sms: { text: 'Hi %first_name%, {{first_name}}' } }),
    sent: [{ ...sentBase, channel: 'sms', purpose: null, contact: '+2348030000000', sms: { text: 'Hi Ada, {{first_name}}' } }],
    asked: [{ customer_id: MSG_PERSON, needed: ['first_name'], channel: 'sms' }],
  }),
  turn('push', 'A push: the title is one line, the body keeps its lines, the image and deep link are as given', {
    ...sentOnce({ status: 'accepted' }),
    app: { channels: ['push'], values: { return: { first_name: 'Ada\nB' } } },
    request: (() => { const { sms: _, ...rest } = smsRequest(); return { ...rest, channel: 'push', push: { app_id: APP, title: 'Hi {{first_name}}', body: 'Hi {{first_name}}', image_url: 'https://img.shop.example/a.png', deep_link: '/gifts/{{first_name}}' } }; })(),
    sent: [{ ...sentBase, channel: 'push', purpose: null, contact: null, push: { app_id: APP, title: 'Hi Ada B', body: 'Hi Ada\nB', image_url: 'https://img.shop.example/a.png', deep_link: '/gifts/{{first_name}}', rich: null } }],
    asked: [{ customer_id: MSG_PERSON, needed: ['first_name'], channel: 'push' }],
  }),
  turn('push_rich', "A rich push (SPEC 42): rich is read, its values filled from the server's own and shaped, the fixed one kept", {
    ...sentOnce({ status: 'accepted' }),
    app: { channels: ['push'], values: { return: { first_name: 'Ada', due_at: '1798761600', amount_due: '₦5,000' } } },
    request: richPushRequest(),
    sent: [{ ...sentBase, channel: 'push', purpose: null, contact: null, push: { app_id: APP, title: 'Hi Ada', body: 'Your bill is due', image_url: null, deep_link: 'https://go.shop.example/pay', rich: { ...RICH_PUSH, values: { ends_at: 1798761600, progress: 40, reward_amount: '₦5,000' } } } }],
    asked: [{ customer_id: MSG_PERSON, needed: ['first_name', 'due_at', 'amount_due'], channel: 'push' }],
  }),
  turn('push_rich.value_missing', 'A value of a rich push whose variable has no fallback and no value: skipped, like any other variable', {
    ...notStarted({ status: 'skipped', code: 'missing_variable' }),
    app: { channels: ['push'], values: { return: { first_name: 'Ada', due_at: '1798761600' } } },
    request: richPushRequest(),
    asked: [{ customer_id: MSG_PERSON, needed: ['first_name', 'due_at', 'amount_due'], channel: 'push' }],
  }),
  turn('push_rich.unreadable', 'A rich part that can\'t be read is left out: the plain push is sent, as an older SDK does', {
    ...sentOnce({ status: 'accepted' }),
    app: { channels: ['push'], values: { return: { first_name: 'Ada', due_at: '1798761600', amount_due: '₦5,000' } } },
    request: richPushRequest({ version: 'three' }),
    sent: [{ ...sentBase, channel: 'push', purpose: null, contact: null, push: { app_id: APP, title: 'Hi Ada', body: 'Your bill is due', image_url: null, deep_link: 'https://go.shop.example/pay', rich: null } }],
    asked: [{ customer_id: MSG_PERSON, needed: ['first_name', 'due_at', 'amount_due'], channel: 'push' }],
  }),
  turn('provider_template', "A provider's template: every variable is filled as a line for its data; html and text are null", {
    ...sentOnce({ status: 'accepted' }),
    request: sendRequest({ email: { subject: 'Hi {{first_name}}', from_name: 'Shop for {{first_name}}', html: null, text: null, provider_template_id: 'd-123' } }),
    sent: [{ ...sentBase, email: { subject: 'Hi Ada <b>', from_name: 'Shop for Ada <b>', html: null, text: null, provider_template_id: 'd-123', template_data: { first_name: 'Ada <b>', coupon_code: 'SAVE10', unsubscribe_url: STOP }, headers: { 'List-Unsubscribe': `<${STOP}>` } } }],
  }),
  turn('links_made_by_values', 'Two values that make a link together are refused in that content alone: the fallbacks stand in the subject, the values in the text', {
    ...sentOnce({ status: 'accepted' }),
    app: { ...EMAIL_APP, values: { return: BAD_COM } },
    request: sendRequest({ variables: AB, email: { subject: 'Hi {{a}}{{b}}', from_name: null, html: '<p>{{a}}</p><p>{{b}}</p>', text: '{{a}} {{b}}', provider_template_id: null } }),
    sent: [{ ...sentBase, email: { subject: 'Hi xy', from_name: null, html: '<p>bad</p><p>.com</p>', text: 'bad .com', provider_template_id: null, template_data: null, headers: {} } }],
    asked: [{ ...ASKED, needed: ['a', 'b'] }],
  }),
  turn('links_made_by_values.template_data', 'Each entry of template_data is judged alone, and a value that is a link takes its fallback', {
    ...sentOnce({ status: 'accepted' }),
    app: { ...EMAIL_APP, values: { return: { ...BAD_COM, c: 'bad.com' } } },
    request: sendRequest({ variables: ABC, email: { subject: 'Hi', from_name: null, html: null, text: null, provider_template_id: 'd-123' } }),
    sent: [{ ...sentBase, email: { subject: 'Hi', from_name: null, html: null, text: null, provider_template_id: 'd-123', template_data: { a: 'bad', b: '.com', c: 'z' }, headers: {} } }],
    asked: [{ ...ASKED, needed: ['a', 'b', 'c'] }],
  }),
  turn('links_made_by_values.no_fallback', 'A link made by values without fallbacks: skipped, and nothing is sent', {
    ...notStarted({ status: 'skipped', code: 'missing_variable' }),
    app: { channels: ['sms'], values: { return: BAD_COM } },
    request: smsRequest({ variables: [serverVar('a'), serverVar('b')], sms: { text: '{{a}}{{b}}' } }),
    asked: [{ ...ASKED, needed: ['a', 'b'], channel: 'sms' }],
  }),
  turn('no_server_variables', 'on_values is not called when the server has nothing to fill', {
    ...sentOnce({ status: 'accepted' }),
    app: { channels: ['sms'], values: VALUES, contact: { return: ADDRESS } },
    request: smsRequest({ variables: [clikgateVar('coupon_code', 'SAVE10')], sms: { text: 'Use {{coupon_code}}' } }),
    sent: [{ ...sentBase, channel: 'sms', purpose: null, sms: { text: 'Use SAVE10' } }],
    asked: [],
  }),
  turn('missing_variable', 'on_values answered without a variable that has no fallback: skipped, and start is never called', { ...notStarted({ status: 'skipped', code: 'missing_variable' }), app: { ...EMAIL_APP, values: { return: { first_name: 'Ada' } } } }),
  turn('missing_variable.no_on_values', 'Without on_values, a variable with no fallback is missing_variable', { ...notStarted({ status: 'skipped', code: 'missing_variable' }), app: { channels: ['email'] }, asked: [] }),
  turn('values_failed', 'on_values threw and a variable has no fallback: retry. The thrown text is never logged', { ...notStarted({ status: 'retry', code: 'values_unavailable' }), app: { ...EMAIL_APP, values: { throw: 'secret detail' } }, warnings: ['messages_values_failed'] }),
  turn('values_slow', 'on_values was too slow: the same', { ...notStarted({ status: 'retry', code: 'values_unavailable' }), client: { messages: { values_timeout_ms: 50 } }, app: { ...EMAIL_APP, values: { ...VALUES, delay_ms: 600 } }, warnings: ['messages_values_failed'] }),
  turn('values_failed.fallbacks', 'on_values threw and every variable has a fallback: sent with the fallbacks', {
    ...sentOnce({ status: 'accepted' }),
    app: { channels: ['sms'], values: { throw: 'secret detail' }, contact: { return: ADDRESS } },
    request: smsRequest(),
    sent: [{ ...sentBase, channel: 'sms', purpose: null, sms: { text: 'Hi there' } }],
    asked: [{ customer_id: MSG_PERSON, needed: ['first_name'], channel: 'sms' }],
    warnings: ['messages_values_failed'],
  }),
  turn('values_failed.clikgate_value_missing', "on_values threw, but only a value of Clikgate's is missing: trying again would not help", {
    ...notStarted({ status: 'skipped', code: 'missing_variable' }),
    app: { channels: ['sms'], values: { throw: 'secret detail' } },
    request: smsRequest({ variables: [FIRST, clikgateVar('coupon_code', null)], sms: { text: 'Hi {{first_name}}, use {{coupon_code}}' } }),
    asked: [{ customer_id: MSG_PERSON, needed: ['first_name'], channel: 'sms' }],
    warnings: ['messages_values_failed'],
  }),
  turn('no_contact', 'on_contact found nothing: skipped, and start is never called', { ...notStarted({ status: 'skipped', code: 'no_contact' }), app: { ...EMAIL_APP, contact: { return: null } } }),
  turn('contact_outcome', 'on_contact answers with an outcome of its own', { ...notStarted({ status: 'skipped', code: 'customer_not_found' }), app: { ...EMAIL_APP, contact: { outcome: { status: 'skipped', code: 'customer_not_found' } } } }),
  turn('contact_failed', 'on_contact threw: nothing was sent, so retry', { ...notStarted({ status: 'retry', code: 'internal' }), app: { ...EMAIL_APP, contact: { throw: 'secret detail' } }, warnings: ['messages_contact_failed'] }),
  turn('start_refused', 'start answers 409: nothing is sent and nothing more is said', { then: [err(409, 'conflict', 'request_closed', 'Closed.')], requests: [startRequest()] }),
  turn('start_forbidden', 'start answers 403: nothing is sent', { then: [err(403, 'permission', 'flows_sending_off', 'Off.')], requests: [startRequest()] }),
  turn('start_tried_again', 'A start whose answer was lost is called again with the same lease and attempt_id: Clikgate says yes again, and the message is sent once', { then: [{ ...REAL_START, lost: true }, REAL_START, answered('accepted')], requests: [startRequest(), sameStart(2), resultOf(2, { status: 'accepted' })], sent: [SENT_EMAIL], more: { sleeps_ms: [250] } }),
  turn('start_never_answers', 'start never answers: nothing is sent, and the request is given back', { client: { max_retries: 1 }, then: [err(503, 'server', 'unavailable', 'x'), err(503, 'server', 'unavailable', 'x'), answered('retry')], requests: [startRequest(), sameStart(2), resultOf(2, { status: 'retry', code: 'internal' })], more: { sleeps_ms: [250] } }),
  turn('send_outcome', 'The send function answers with an outcome; the wait is held to at least 30 seconds', { ...sentOnce({ status: 'retry', code: 'rate_limited', retry_after_seconds: 30 }), app: { ...EMAIL_APP, send: { outcome: { status: 'retry', code: 'rate_limited', retry_after_seconds: 5 } } } }),
  turn('send_outcome.longest_wait', 'and to at most 6 hours', { ...sentOnce({ status: 'retry', code: 'provider_unavailable', retry_after_seconds: 21600 }), app: { ...EMAIL_APP, send: { outcome: { status: 'retry', code: 'provider_unavailable', retry_after_seconds: 99999 } } } }),
  turn('send_outcome.opted_out', 'opted_out after start', { ...sentOnce({ status: 'skipped', code: 'opted_out' }), app: { ...EMAIL_APP, send: { outcome: { status: 'skipped', code: 'opted_out' } } } }),
  turn('send_outcome.unknown_code', "A code that isn't one of the fixed words never goes to Clikgate", { ...sentOnce({ status: 'failed', code: 'internal' }), app: { ...EMAIL_APP, send: { outcome: { status: 'failed', code: 'secret detail' } } }, warnings: ['messages_invalid_outcome'] }),
  turn('send_threw', 'The send function threw: the provider may have the message, so failed and never retry; the thrown text is never logged', { ...sentOnce({ status: 'failed', code: 'internal' }), app: { ...EMAIL_APP, send: { throw: 'secret detail' } } }),
  turn('send_returned_false', 'The send function returned false, as many mail functions do when they could not send: failed, never accepted', { ...sentOnce({ status: 'failed', code: 'internal' }), languages: ['node', 'python', 'php'], app: { ...EMAIL_APP, send: { return: false } } }),
  ...[['true', true], ['zero', 0], ['answer', { status: 'queued', id: 'x1' }]].map(([id, value]) => turn(`send_returned.${id}`, `Any other value the send function returns (${id}) is accepted`, { ...sentOnce({ status: 'accepted' }), languages: ['node', 'python', 'php'], app: { ...EMAIL_APP, send: { return: value } } })),
  turn('result_not_needed', 'A result that comes back 409 is no problem', { then: [STARTED, err(409, 'conflict', 'already_completed', 'x')], requests: [startRequest(), resultOf(2, { status: 'accepted' })], sent: [SENT_EMAIL] }),
  turn('result_refused', 'A result refused because another attempt has the request is final: one call, no warning', { then: [STARTED, err(409, 'conflict', 'already_started', 'x')], requests: [startRequest(), resultOf(2, { status: 'retry', code: 'rate_limited' })], sent: [SENT_EMAIL], app: { ...EMAIL_APP, send: { outcome: { status: 'retry', code: 'rate_limited' } } } }),
  turn('other_mode', "A request of the other mode than the key's is never sent", { ...notStarted({ status: 'failed', code: 'not_configured' }), request: sendRequest({ livemode: true }), asked: [] }),
  turn('expired', 'A request past its expires_at is left alone', { request: sendRequest({ expires_at: '2026-10-26T12:00:00Z' }), asked: [] }),
  turn('no_send_function', 'A request for a channel without a send function', { ...notStarted({ status: 'failed', code: 'not_configured' }), request: smsRequest(), asked: [] }),
  ...[
    ['unknown_protocol', sendRequest({ protocol: 2 })],
    ['unknown_style', sendRequest({ variable_style: '[ ]' })],
    ['unknown_channel', sendRequest({ channel: 'whatsapp' })],
    ['no_content', sendRequest({ email: null })],
    ['no_expiry', sendRequest({ expires_at: 'soon' })],
  ].map(([id, request]) => turn(`unreadable.${id}`, `A request this SDK can't read (${id.replace(/_/g, ' ')}) is failed, never guessed at`, { ...notStarted({ status: 'failed', code: 'internal' }), request, asked: [] })),
  ...[
    ['a_path', '../../v1/links'],
    ['a_line', 'srq_1>\r\nBcc: eve@shop.example'],
    ['a_new_line_at_its_end', 'srq_1\n'],
    ['another_digit', 'srq_\u0661'],
    ['65_characters', 'a'.repeat(65)],
    ['empty', ''],
  ].map(([id, value]) => turn(`unreadable_id.${id}`, `An id that is not 1 to 64 of A-Z a-z 0-9 _ - (${id.replace(/_/g, ' ')}): nothing is sent and nothing answered`, { request: sendRequest({ id: value }), asked: [] })),
  turn('id_of_64_characters', 'The longest id', { ...notStarted({ status: 'failed', code: 'not_configured' }), request: smsRequest({ id: 'a'.repeat(64) }), asked: [], requests: [resultRequest({ status: 'failed', code: 'not_configured' }, 'a'.repeat(64))] }),
  {
    id: 'messages.poll.two_at_once',
    description: 'Two requests of one lease are handled at the same time, each with its own lease and result',
    responses: [
      { ...DECLARED, for: '/v1/send-requests/server' },
      { ...offered(smsRequest({ variables: [], sms: { text: 'one' } }), smsRequest({ id: SRQ2, variables: [], sms: { text: 'one' } })), for: '/v1/send-requests/lease' },
      ...[SRQ, SRQ2].flatMap((id) => [{ ...STARTED, for: `/v1/send-requests/${id}/start` }, { ...answered('accepted'), for: `/v1/send-requests/${id}/result` }]),
    ],
    steps: [{ call: 'messages.poll', args: { channels: ['sms'] }, expect: { result: { sent: { $len: 2 }, values_calls: [] } } }],
    expect: {
      unordered: true,
      requests: [declareRequest({ channels: ['sms'] }), leaseRequest(['sms']), startRequest(), startRequest(SRQ2, LEASE2), resultOf(startRequest().path, { status: 'accepted' }), resultOf(startRequest(SRQ2).path, { status: 'accepted' }, SRQ2, LEASE2)],
    },
  },
  {
    id: 'messages.poll.once_per_process',
    description: 'A request that was started here is not sent again when it is offered again; one given back with retry is',
    responses: [DECLARED, offered(smsRequest()), STARTED, answered('accepted'), offered(smsRequest()), offered(smsRequest({ id: SRQ2 })), REAL_START, REAL_RESULT, offered(smsRequest({ id: SRQ2 })), REAL_START, REAL_RESULT],
    steps: [
      { call: 'messages.poll', args: { channels: ['sms'] }, expect: { result: { sent: { $len: 1 }, values_calls: [] } } },
      { call: 'messages.poll', args: { channels: ['sms'] }, expect: { result: { sent: [], values_calls: [] } } },
      { call: 'messages.poll', args: { channels: ['sms'], send: { outcome: { status: 'retry', code: 'rate_limited' } } }, expect: { result: { sent: { $len: 1 }, values_calls: [] } } },
      { call: 'messages.poll', args: { channels: ['sms'] }, expect: { result: { sent: { $len: 1 }, values_calls: [] } } },
    ],
    expect: {
      requests: [
        declareRequest({ channels: ['sms'] }), leaseRequest(['sms']), startRequest(), resultOf(2, { status: 'accepted' }),
        leaseRequest(['sms']),
        leaseRequest(['sms']), startRequest(SRQ2), resultOf(6, { status: 'retry', code: 'rate_limited' }, SRQ2),
        leaseRequest(['sms']), otherStart(6, SRQ2), resultOf(9, { status: 'accepted' }, SRQ2),
      ],
    },
  },

  // The webhook route
  hook('accepted', 'A signed delivery: start with its lease, the message, and the answer in the body', delivery(EVENT), { status: 200, body: { status: 'accepted', attempt_id: { $attempt_id_of: 0 } } }, { responses: [STARTED], requests: [startRequest()], sent: [SENT_EMAIL], asked: [ASKED] }),
  hook('rotated_secret', 'Any of several secrets, while one is rotated', delivery(EVENT, EMAIL_APP, { secret: ['whsec_other', SECRET] }), { status: 200, body: { status: 'accepted', attempt_id: { $attempt_id_of: 0 } } }, { responses: [STARTED], requests: [startRequest()], sent: [SENT_EMAIL], asked: [ASKED] }),
  hook('retry', 'A retry is answered with its wait', delivery(EVENT, { ...EMAIL_APP, send: { outcome: { status: 'retry', code: 'rate_limited', retry_after_seconds: 120 } } }), { status: 200, body: { status: 'retry', code: 'rate_limited', retry_after_seconds: 120, attempt_id: { $attempt_id_of: 0 } } }, { responses: [STARTED], requests: [startRequest()], sent: [SENT_EMAIL], asked: [ASKED] }),
  hook('skipped', 'A skipped message is answered without start', delivery(EVENT, { ...EMAIL_APP, contact: { return: null } }), { status: 200, body: { status: 'skipped', code: 'no_contact', attempt_id: ATTEMPT } }, { asked: [ASKED] }),
  hook('start_never_answers', 'start never answers: a retry in the body, with the attempt_id that may have started it', delivery(EVENT), { status: 200, body: { status: 'retry', code: 'internal', attempt_id: { $attempt_id_of: 0 } } }, { client: { max_retries: 0 }, responses: [err(503, 'server', 'unavailable', 'x')], requests: [startRequest()], asked: [ASKED] }),
  hook('unreadable_id', 'A request whose id is not 1 to 64 of A-Z a-z 0-9 _ -: an empty 202, and nothing is sent', delivery(sendEvent({ ...sendRequest({ id: '../../v1/links' }), lease_id: LEASE })), { status: 202, body: null }),
  hook('start_refused', 'start answers 409: an empty 202, so nothing is recorded as sent', delivery(EVENT), { status: 202, body: null }, { responses: [err(409, 'conflict', 'already_started', 'x')], requests: [startRequest()], asked: [ASKED] }),
  hook('start_forbidden', 'start answers 403: 503, so Clikgate tries again later', delivery(EVENT), { status: 503, body: hookError('start_refused') }, { responses: [err(403, 'permission', 'insufficient_scope', 'x')], requests: [startRequest()], asked: [ASKED] }),
  {
    id: 'messages.webhook.repeated_delivery',
    description: 'The same delivery twice to one process: the second is stopped before start',
    responses: [REAL_START],
    steps: [
      { call: 'messages.webhook', args: delivery(EVENT), expect: { result: { status: 200, body: { status: 'accepted', attempt_id: { $attempt_id_of: 0 } }, sent: { $len: 1 }, values_calls: { $len: 1 } } } },
      { call: 'messages.webhook', args: delivery(EVENT), expect: { result: { status: 202, body: null, sent: [], values_calls: [] }, exact: true } },
    ],
    expect: { requests: [startRequest()] },
  },
  {
    id: 'messages.webhook.two_processes',
    description: 'The same delivery to two processes: each makes its own attempt_id, so Clikgate refuses the second start and the message is sent once',
    responses: [REAL_START, REAL_START],
    steps: [
      { call: 'messages.webhook', args: delivery(EVENT), expect: { result: { status: 200, body: { status: 'accepted', attempt_id: { $attempt_id_of: 0 } }, sent: { $len: 1 }, values_calls: { $len: 1 } } } },
      { call: 'new_process' },
      { call: 'messages.webhook', args: delivery(EVENT), expect: { result: { status: 202, body: null, sent: [], values_calls: [ASKED] }, exact: true } },
    ],
    expect: { requests: [startRequest(), otherStart(0)], warnings: [], logs_exclude: PRIVATE },
  },
  {
    id: 'messages.webhook.start_answer_lost',
    description: 'On the webhook route too, a start whose answer was lost is called again with the same attempt_id, and the message is sent once',
    responses: [{ ...REAL_START, lost: true }, REAL_START],
    steps: [{ call: 'messages.webhook', args: delivery(EVENT), expect: { result: { status: 200, body: { status: 'accepted', attempt_id: { $attempt_id_of: 0 } }, sent: { $len: 1 }, values_calls: { $len: 1 } } } }],
    expect: { requests: [startRequest(), sameStart(0)], sleeps_ms: [250] },
  },
  ...[
    ['no_signature', 'No signature', { headers: {} }, 401, 'missing_signature'],
    ['bad_signature', "Another secret's signature", { headers: { 'Clikgate-Signature': hdr(NOW_S, sig('whsec_other', NOW_S, EVENT)) } }, 401, 'no_matching_signature'],
    ['changed_body', 'A body that was changed', { raw_body: EVENT.replace(MSG_PERSON, 'user_9999') }, 401, 'no_matching_signature'],
    ['old_signature', 'A signature from 301 seconds ago', { headers: { 'Clikgate-Signature': hdr(NOW_S - 301, sig(SECRET, NOW_S - 301, EVENT)) } }, 401, 'timestamp_outside_tolerance'],
    ['malformed_signature', 'An unreadable signature', { headers: { 'clikgate-signature': 'v1=00' } }, 401, 'malformed_signature'],
    ['not_post', 'Only POST', { method: 'GET' }, 405, 'method_not_allowed'],
    ['no_secret', 'No secret is set: no delivery is believed', { secret: null }, 503, 'secret_not_set'],
  ].map(([id, description, over, status, code]) => hook(id, `${description}: nothing is read or sent`, delivery(EVENT, EMAIL_APP, over), { status, body: hookError(code) })),
  hook('not_json', 'A signed body that is not JSON', delivery('nope'), { status: 400, body: hookError('invalid_payload') }),
  hook('no_lease', 'A request without a lease', delivery(sendEvent(sendRequest())), { status: 400, body: hookError('invalid_payload') }),
  hook('other_event', 'Another event type is answered 200 and does nothing', delivery(sendEvent({ object: 'send_request', id: SRQ }, { type: 'send_request.failed' })), { status: 200, body: null }, { warnings: ['messages_other_event'] }),
]);

// ---------------------------------------------------------------------------------------------
// Custom referral codes (SPEC 43)
const RCODE = 'cod_01JCK8Z9V7Q4M2N6P8R0S2T4RC';
const RCP = `/v1/referral-codes/${RCODE}`;
const PARTNER_RC = 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4PT';
const rcWire = (extra = {}) => ({
  object: 'referral_code', id: RCODE, code: 'LAGOSFAIR', origin: 'custom', status: 'active', program_id: PROGRAM,
  owner: { type: 'person', referrer_id: REFERRER, partner_id: null, display_name: 'Ada' },
  label: 'Lagos trade fair', valid_from: null, valid_until: '2027-02-01T00:00:00Z', max_uses: 500, platforms: ['ios', 'android'], countries: ['NG'],
  uses: 12, first_used_at: '2026-12-20T10:00:00Z', locked: true, link_id: LINK, url: 'https://ciz.to/abc123', code_url: 'https://inv.example.ng/r/LAGOSFAIR',
  qr_path: `/v1/links/${LINK}/qr`, created_by: { type: 'user', id: 'usr_1' }, created_at: '2026-12-18T09:00:00Z', updated_at: '2026-12-20T10:00:00Z',
  stats: { uses: 12, sign_ups: 7, goals: 15, new_paying_customers: 3, confirmed_revenue: [{ currency: 'NGN', amount_minor: 1250000 }] },
  livemode: false, ...extra,
});
const rcNew = (extra = {}) => rcWire({ uses: 0, first_used_at: null, locked: false, stats: null, ...extra });

add('referral_codes', 'Custom referral codes: create, list, fetch, update, disable, enable, check and suggest (SPEC 43)', [
  {
    id: 'referral_codes.create.person_customer_id',
    description: 'create posts the owner with the customer ID as customer_user_id, the typed code and the limits (dates as RFC 3339); 201 gives the code',
    responses: [ok(rcNew(), 201)],
    steps: [
      {
        call: 'referral_codes.create',
        args: { params: { program_id: PROGRAM, owner: { type: 'person', customer_id: 'user-42', display_name: 'Ada' }, code: 'lagosfair', valid_until: { $datetime: '2027-02-01T00:00:00Z' }, max_uses: 500, platforms: ['ios', 'android'], countries: ['NG'], label: 'Lagos trade fair' } },
        expect: { result: { object: 'referral_code', id: RCODE, code: 'LAGOSFAIR', origin: 'custom', status: 'active', owner: { type: 'person', referrer_id: REFERRER, display_name: 'Ada' }, locked: false, stats: null, platforms: ['ios', 'android'] } },
      },
    ],
    expect: {
      requests: [{
        method: 'POST', path: '/v1/referral-codes', query: {},
        json: { program_id: PROGRAM, owner: { type: 'person', customer_user_id: 'user-42', display_name: 'Ada' }, code: 'lagosfair', valid_until: '2027-02-01T00:00:00Z', max_uses: 500, platforms: ['ios', 'android'], countries: ['NG'], label: 'Lagos trade fair' },
      }],
      logs_exclude: ['user-42'],
    },
  },
  {
    id: 'referral_codes.create.generate_partner',
    description: 'create with generate true and a partner owner sends no code',
    responses: [ok(rcNew({ code: 'K7M2QX9A', owner: { type: 'partner', referrer_id: REFERRER, partner_id: PARTNER_RC, display_name: 'Tola Styles' }, label: null, valid_until: null, max_uses: null, platforms: [], countries: [] }), 201)],
    steps: [{ call: 'referral_codes.create', args: { params: { program_id: PROGRAM, owner: { type: 'partner', partner_id: PARTNER_RC }, generate: true } }, expect: { result: { code: 'K7M2QX9A', owner: { type: 'partner', partner_id: PARTNER_RC }, max_uses: null, platforms: [] } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/referral-codes', json: { program_id: PROGRAM, owner: { type: 'partner', partner_id: PARTNER_RC }, generate: true } }] },
  },
  {
    id: 'referral_codes.create.campaign',
    description: 'create with a new campaign owner sends its name',
    responses: [ok(rcNew({ code: 'RADIOLAGOS', owner: { type: 'campaign', referrer_id: 'rfr_campaign', partner_id: null, display_name: 'Radio Lagos' } }), 201)],
    steps: [{ call: 'referral_codes.create', args: { params: { program_id: PROGRAM, owner: { type: 'campaign', name: 'Radio Lagos' }, code: 'RADIOLAGOS' } }, expect: { result: { owner: { type: 'campaign', referrer_id: 'rfr_campaign', display_name: 'Radio Lagos' } } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/referral-codes', json: { program_id: PROGRAM, owner: { type: 'campaign', name: 'Radio Lagos' }, code: 'RADIOLAGOS' } }] },
  },
  {
    id: 'referral_codes.create.existing_referrer',
    description: 'create with an existing referrer (person or campaign owner) sends referrer_id',
    responses: [ok(rcNew(), 201)],
    steps: [{ call: 'referral_codes.create', args: { params: { program_id: PROGRAM, owner: { type: 'person', referrer_id: REFERRER }, code: 'LAGOSFAIR', valid_from: '2026-12-24T00:00:00Z' } }, expect: { result: { id: RCODE } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/referral-codes', json: { program_id: PROGRAM, owner: { type: 'person', referrer_id: REFERRER }, code: 'LAGOSFAIR', valid_from: '2026-12-24T00:00:00Z' } }] },
  },
  {
    id: 'referral_codes.create.code_taken',
    description: 'A code in use is a ConflictError (code_taken, param code)',
    client: { max_retries: 0 },
    responses: [err(409, 'conflict', 'code_taken', 'This code is already in use', 'code', undefined, { suggestions: ['K7M2QX9A', 'P4N8RT2W', 'H6J9VB3C'] })],
    steps: [{ call: 'referral_codes.create', args: { params: { program_id: PROGRAM, owner: { type: 'campaign', name: 'Radio Lagos' }, code: 'LAGOSFAIR' } }, expect: { error: { class: 'ConflictError', code: 'code_taken', param: 'code', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/referral-codes' }] },
  },
  {
    id: 'referral_codes.create.unavailable',
    description: 'Custom codes not turned on for the organisation is a PermissionError (custom_referral_codes_unavailable)',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'custom_referral_codes_unavailable', 'Custom referral codes are not turned on for your organization.')],
    steps: [{ call: 'referral_codes.create', args: { params: { program_id: PROGRAM, owner: { type: 'partner', partner_id: PARTNER_RC }, generate: true } }, expect: { error: { class: 'PermissionError', code: 'custom_referral_codes_unavailable', http_status: 403 } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/referral-codes' }] },
  },
  {
    id: 'referral_codes.create.owner_code_limit',
    description: 'A person with the most custom codes the programme allows is a ConflictError (owner_code_limit)',
    client: { max_retries: 0 },
    responses: [err(409, 'conflict', 'owner_code_limit', 'This person already has 5 custom codes in this program.', 'owner')],
    steps: [{ call: 'referral_codes.create', args: { params: { program_id: PROGRAM, owner: { type: 'person', customer_id: 'user-42' }, generate: true } }, expect: { error: { class: 'ConflictError', code: 'owner_code_limit', param: 'owner', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/referral-codes' }], logs_exclude: ['user-42'] },
  },
  {
    id: 'referral_codes.create.retry_reuses_key',
    description: 'create uses the shared retry and idempotency rules: a 503 is retried with the same key',
    responses: [srv(), ok(rcNew(), 201)],
    steps: [{ call: 'referral_codes.create', args: { params: { program_id: PROGRAM, owner: { type: 'person', referrer_id: REFERRER }, code: 'LAGOSFAIR' } }, expect: { result: { id: RCODE } } }],
    expect: { sleeps_ms: [250], requests: [{ method: 'POST', path: '/v1/referral-codes' }, { method: 'POST', path: '/v1/referral-codes', idempotency_key_same_as: 0 }] },
  },
  noArg('referral_codes.create', { params: { program_id: '', owner: { type: 'person', referrer_id: REFERRER }, generate: true } }, 'program_id'),
  noArg('referral_codes.create', { params: { program_id: PROGRAM, generate: true } }, 'owner'),
  noArg('referral_codes.create', { params: { program_id: PROGRAM, owner: { type: 'person', customer_id: '' }, generate: true } }, 'customer_id'),
  {
    id: 'referral_codes.list',
    description: 'list pages with starting_after = next_cursor and keeps the filters on every page',
    responses: [ok(listOf([rcWire(), rcWire({ id: 'cod_2', code: 'ADA42', origin: 'program', created_by: null })], true, 'cod_2')), ok(listOf([rcWire({ id: 'cod_3', status: 'disabled' })]))],
    steps: [{ call: 'referral_codes.list', args: { params: { program_id: PROGRAM, status: 'active', owner_type: 'person', q: 'lagos', limit: 2 } }, expect: { result: { items: [{ object: 'referral_code', id: RCODE, stats: { sign_ups: 7, confirmed_revenue: [{ currency: 'NGN', amount_minor: 1250000 }] } }, { id: 'cod_2', origin: 'program', created_by: null }, { id: 'cod_3', status: 'disabled' }] } } }],
    expect: {
      requests: [
        { method: 'GET', path: '/v1/referral-codes', query: { program_id: PROGRAM, status: 'active', owner_type: 'person', q: 'lagos', limit: '2' }, no_body: true },
        { method: 'GET', path: '/v1/referral-codes', query: { program_id: PROGRAM, status: 'active', owner_type: 'person', q: 'lagos', limit: '2', starting_after: 'cod_2' }, no_body: true },
      ],
    },
  },
  {
    id: 'referral_codes.list.lazy',
    description: 'Pages are fetched lazily: taking 1 code makes 1 request; origin, referrer_id and partner_id are sent',
    responses: [ok(listOf([rcWire(), rcWire({ id: 'cod_2' })], true, 'cod_2'))],
    steps: [{ call: 'referral_codes.list', args: { params: { origin: 'custom', referrer_id: REFERRER, partner_id: PARTNER_RC }, max_items: 1 }, expect: { result: { items: [{ id: RCODE }] } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/referral-codes', query: { origin: 'custom', referrer_id: REFERRER, partner_id: PARTNER_RC } }] },
  },
  {
    id: 'referral_codes.list_page',
    description: 'list_page returns one page and sends starting_after as given',
    responses: [ok(listOf([rcWire()], true, RCODE))],
    steps: [{ call: 'referral_codes.list_page', args: { params: { status: 'disabled', limit: 1, starting_after: 'cod_0' } }, expect: { result: { object: 'list', has_more: true, next_cursor: RCODE, data: [{ id: RCODE, code: 'LAGOSFAIR' }] } } }],
    expect: { requests: [{ method: 'GET', path: '/v1/referral-codes', query: { status: 'disabled', limit: '1', starting_after: 'cod_0' }, no_body: true }] },
  },
  simple('referral_codes.get', 'GET', RCP, ok(rcWire()), { code_id: RCODE }, { object: 'referral_code', id: RCODE, uses: 12, locked: true, url: 'https://ciz.to/abc123', code_url: 'https://inv.example.ng/r/LAGOSFAIR', created_by: { type: 'user', id: 'usr_1' }, stats: { new_paying_customers: 3 } }),
  noArg('referral_codes.get', { code_id: '' }, 'code_id'),
  {
    id: 'referral_codes.get.unknown_fields',
    description: 'Unknown fields in the answer are kept',
    responses: [ok(rcWire({ future_field: { a: 1 } }))],
    steps: [{ call: 'referral_codes.get', args: { code_id: RCODE }, expect: { result: { id: RCODE, future_field: { a: 1 } } } }],
    expect: { requests: [{ method: 'GET', path: RCP, query: {}, no_body: true }] },
  },
  {
    id: 'referral_codes.update',
    description: 'update patches only the given fields; a null valid_until and label are sent as null (cleared)',
    responses: [ok(rcWire({ max_uses: 1000, valid_until: null, label: null }))],
    steps: [{ call: 'referral_codes.update', args: { code_id: RCODE, params: { max_uses: 1000, valid_until: null, label: null } }, expect: { result: { max_uses: 1000, valid_until: null, label: null } } }],
    expect: { requests: [{ method: 'PATCH', path: RCP, json: { max_uses: 1000, valid_until: null, label: null } }] },
  },
  {
    id: 'referral_codes.update.owner_and_code',
    description: 'update sends a new owner (customer ID as customer_user_id), code and platforms',
    responses: [ok(rcNew({ code: 'LAGOS2027', platforms: ['web'] }))],
    steps: [{ call: 'referral_codes.update', args: { code_id: RCODE, params: { owner: { type: 'person', customer_id: 'user-77' }, code: 'LAGOS2027', platforms: ['web'], valid_from: { $datetime: '2027-01-01T00:00:00Z' } } }, expect: { result: { code: 'LAGOS2027', platforms: ['web'] } } }],
    expect: { requests: [{ method: 'PATCH', path: RCP, json: { owner: { type: 'person', customer_user_id: 'user-77' }, code: 'LAGOS2027', platforms: ['web'], valid_from: '2027-01-01T00:00:00Z' } }], logs_exclude: ['user-77'] },
  },
  {
    id: 'referral_codes.update.code_locked',
    description: 'Changing the code after its first use is a ConflictError (code_locked)',
    client: { max_retries: 0 },
    responses: [err(409, 'conflict', 'code_locked', "This code was already used, so its text and program can't change. Create a new code instead.", 'code')],
    steps: [{ call: 'referral_codes.update', args: { code_id: RCODE, params: { code: 'LAGOS2027' } }, expect: { error: { class: 'ConflictError', code: 'code_locked', param: 'code', http_status: 409 } } }],
    expect: { requests: [{ method: 'PATCH', path: RCP, json: { code: 'LAGOS2027' } }] },
  },
  noArg('referral_codes.update', { code_id: '', params: { label: 'x' } }, 'code_id'),
  { ...simple('referral_codes.disable', 'POST', `${RCP}/disable`, ok(rcWire({ status: 'disabled' })), { code_id: RCODE }, { id: RCODE, status: 'disabled' }, { no_body: true }) },
  { ...simple('referral_codes.enable', 'POST', `${RCP}/enable`, ok(rcWire({ status: 'active' })), { code_id: RCODE }, { id: RCODE, status: 'active' }, { no_body: true }) },
  noArg('referral_codes.disable', { code_id: '' }, 'code_id'),
  {
    id: 'referral_codes.check',
    description: 'check posts the code and gives the answer with suggestions',
    responses: [ok({ object: 'referral_code_check', code: 'LAGOSFAIR', available: false, reason: 'taken', message: 'This code is already in use', suggestions: ['K7M2QX9A', 'P4N8RT2W', 'H6J9VB3C'], livemode: false })],
    steps: [{ call: 'referral_codes.check', args: { code: 'lagosfair' }, expect: { result: { object: 'referral_code_check', code: 'LAGOSFAIR', available: false, reason: 'taken', suggestions: ['K7M2QX9A', 'P4N8RT2W', 'H6J9VB3C'] } } }],
    expect: { requests: [{ method: 'POST', path: '/v1/referral-codes/check', query: {}, json: { code: 'lagosfair' } }] },
  },
  noArg('referral_codes.check', { code: '' }, 'code'),
  { ...simple('referral_codes.suggest', 'POST', '/v1/referral-codes/generate', ok({ object: 'referral_code_suggestion', code: 'K7M2QX9A', livemode: false }), {}, { object: 'referral_code_suggestion', code: 'K7M2QX9A' }, { no_body: true }) },
]);

// ---------------------------------------------------------------------------------------------
// Creator programme decisions and rewards (SPEC 44)
const CPG = 'ppg_01JCK8Z9V7Q4M2N6P8R0S2T4CP';
const CPRT = 'prt_01JCK8Z9V7Q4M2N6P8R0S2T4CR';
const CEARN = 'pen_01JCK8Z9V7Q4M2N6P8R0S2T4CE';
const CBASE = `/v1/partner-programs/${CPG}`;
const CEP = `${CBASE}/earnings/${CEARN}`;
const CUSER = 'app-user-7781';
const CNOTE = 'KYC not passed yet';
const earningWire = (extra = {}) => ({
  object: 'partner_earning', id: CEARN, program_id: CPG, partner_id: CPRT, kind: 'rule', status: 'earned', reward_type: 'in_app',
  amount_minor: 0, currency: 'NGN', reward_label: '1 month Premium', reward_key: 'premium_1m', quantity: 1, value_minor: 250000, gift_name: null,
  goal_key: 'signed_up', goal_event_id: 'gev_01JCK8Z9V7Q4M2N6P8R0S2T4GE', link_id: LINK, reason_code: null, decision_note: null,
  hold_until: '2027-01-10T00:00:00Z', hold_extended_days: 0, decision_due_at: '2027-02-09T00:00:00Z', delivery: 'server', delivery_status: null,
  delivery_requested_at: null, delivery_reference: null, delivery_fail_reason: null, delivery_overdue_at: null, milestone_id: null,
  counted_at: '2026-12-31T09:00:00Z', approved_at: null, paid_at: null, applied_at: null, created_at: '2026-12-31T09:00:00Z', partner_display_name: 'Tola Styles', livemode: true, ...extra,
});
const creatorWire = (extra = {}) => ({
  object: 'partner', id: CPRT, program_id: CPG, group_id: 'pgr_01JCK8Z9V7Q4M2N6P8R0S2T4GR', status: 'active', display_name: 'Tola Styles',
  email: 'tola@example.com', handle: 'tolastyles', external_ref: 'ACC-0042', code: 'TOLA', link_url: 'https://ciz.to/tola', external_user_id: null,
  joined_at: '2026-12-01T10:00:00Z', created_at: '2026-12-01T09:00:00Z', livemode: true, ...extra,
});
const linkWire = (extra = {}) => ({ object: 'partner_user_link', partner_id: CPRT, program_id: CPG, linked: true, external_user_id: CUSER, person_id: PERSON, linked_at: '2027-01-02T09:00:00Z', livemode: true, ...extra });
const decisionSettingsWire = (extra = {}) => ({ object: 'partner_decision_settings', program_id: CPG, decision_mode: 'automatic', decision_timeout_days: 30, decision_timeout_action: 'keep_waiting', delivery_overdue_hours: 72, decision_mode_changed_at: null, waiting_earnings_count: 0, livemode: true, ...extra });
const milestoneSettingWire = (extra = {}) => ({ object: 'partner_milestone', id: 'pml_01JCK8Z9V7Q4M2N6P8R0S2T4ML', program_id: CPG, trigger: 'goal', goal_key: 'first_deposit', count: 50, amount_minor: null, reward: { type: 'gift', label: 'Branded hoodie', reward_key: null, quantity: null, value_minor: 1500000, delivery: 'manual' }, created_at: '2027-01-02T09:00:00Z', livemode: true, ...extra });
const adjWire = { object: 'partner_statement_adjustment', id: 'psa_01JCK8Z9V7Q4M2N6P8R0S2T4SA', program_id: CPG, partner_id: CPRT, month: '2026-12', text: 'December sign-up bonus was counted twice; corrected here.', amount_minor: -500000, currency: 'NGN', created_at: '2027-01-02T09:00:00Z', livemode: true };

add('creator_programme', 'Creator programme: earnings and creators, decisions, reward delivery, user links, statement adjustments and test rewards (SPEC 44)', [
  {
    id: 'creator_programme.list_earnings',
    description: 'list_earnings pages with starting_after = next_cursor and keeps status, partner_id, reward_type and limit on every page',
    responses: [ok(listOf([earningWire(), earningWire({ id: 'pen_2' })], true, 'pen_2')), ok(listOf([earningWire({ id: 'pen_3', reward_type: 'money', amount_minor: 150000, reward_label: null, reward_key: null, quantity: null, delivery: null })]))],
    steps: [{ call: 'creator_programme.list_earnings', args: { program_id: CPG, params: { status: 'awaiting_decision', partner_id: CPRT, reward_type: 'in_app', limit: 2 } }, expect: { result: { items: [{ object: 'partner_earning', id: CEARN, partner_display_name: 'Tola Styles', reward_key: 'premium_1m', quantity: 1, value_minor: 250000, decision_due_at: '2027-02-09T00:00:00Z' }, { id: 'pen_2' }, { id: 'pen_3', reward_type: 'money', amount_minor: 150000 }] } } }],
    expect: {
      requests: [
        { method: 'GET', path: `${CBASE}/earnings`, query: { status: 'awaiting_decision', partner_id: CPRT, reward_type: 'in_app', limit: '2' }, no_body: true },
        { method: 'GET', path: `${CBASE}/earnings`, query: { status: 'awaiting_decision', partner_id: CPRT, reward_type: 'in_app', limit: '2', starting_after: 'pen_2' }, no_body: true },
      ],
    },
  },
  {
    id: 'creator_programme.list_earnings.lazy',
    description: 'Pages are fetched lazily: taking 1 earning makes 1 request',
    responses: [ok(listOf([earningWire(), earningWire({ id: 'pen_2' })], true, 'pen_2'))],
    steps: [{ call: 'creator_programme.list_earnings', args: { program_id: CPG, params: { status: 'delivery_failed' }, max_items: 1 }, expect: { result: { items: [{ id: CEARN }] } } }],
    expect: { requests: [{ method: 'GET', path: `${CBASE}/earnings`, query: { status: 'delivery_failed' }, no_body: true }] },
  },
  {
    id: 'creator_programme.list_earnings_page',
    description: 'list_earnings_page returns one page and sends starting_after and ending_before as given',
    responses: [ok(listOf([earningWire({ status: 'approved', delivery_status: 'overdue', delivery_overdue_at: '2027-01-05T09:00:00Z' })], true, CEARN))],
    steps: [{ call: 'creator_programme.list_earnings_page', args: { program_id: CPG, params: { status: 'delivery_overdue', limit: 1, starting_after: 'pen_0' } }, expect: { result: { object: 'list', has_more: true, next_cursor: CEARN, data: [{ id: CEARN, delivery_status: 'overdue' }] } } }],
    expect: { requests: [{ method: 'GET', path: `${CBASE}/earnings`, query: { status: 'delivery_overdue', limit: '1', starting_after: 'pen_0' }, no_body: true }] },
  },
  noArg('creator_programme.list_earnings_page', { program_id: '' }, 'program_id'),
  {
    id: 'creator_programme.list_creators',
    description: 'list_creators pages with starting_after = next_cursor and keeps status, search and group_id',
    responses: [ok(listOf([creatorWire()], true, CPRT)), ok(listOf([creatorWire({ id: 'prt_2', external_user_id: CUSER })]))],
    steps: [{ call: 'creator_programme.list_creators', args: { program_id: CPG, params: { status: 'active', search: 'tola', group_id: 'pgr_01JCK8Z9V7Q4M2N6P8R0S2T4GR', limit: 1 } }, expect: { result: { items: [{ object: 'partner', id: CPRT, code: 'TOLA', external_user_id: null }, { id: 'prt_2', external_user_id: CUSER }] } } }],
    expect: {
      requests: [
        { method: 'GET', path: `${CBASE}/partners`, query: { status: 'active', search: 'tola', group_id: 'pgr_01JCK8Z9V7Q4M2N6P8R0S2T4GR', limit: '1' }, no_body: true },
        { method: 'GET', path: `${CBASE}/partners`, query: { status: 'active', search: 'tola', group_id: 'pgr_01JCK8Z9V7Q4M2N6P8R0S2T4GR', limit: '1', starting_after: CPRT }, no_body: true },
      ],
      logs_exclude: [CUSER, 'tola@example.com'],
    },
  },
  {
    id: 'creator_programme.list_creators_page',
    description: 'list_creators_page returns one page',
    responses: [ok(listOf([creatorWire()]))],
    steps: [{ call: 'creator_programme.list_creators_page', args: { program_id: CPG, params: { ending_before: 'prt_9' } }, expect: { result: { object: 'list', has_more: false, next_cursor: null, data: [{ id: CPRT }] } } }],
    expect: { requests: [{ method: 'GET', path: `${CBASE}/partners`, query: { ending_before: 'prt_9' }, no_body: true }] },
  },
  simple('creator_programme.get_creator', 'GET', `${CBASE}/partners/${CPRT}`, ok(creatorWire({ external_user_id: CUSER, future_field: { a: 1 } })), { program_id: CPG, partner_id: CPRT }, { object: 'partner', id: CPRT, display_name: 'Tola Styles', external_ref: 'ACC-0042', external_user_id: CUSER, future_field: { a: 1 } }),
  noArg('creator_programme.get_creator', { program_id: CPG, partner_id: '' }, 'partner_id'),
  {
    id: 'creator_programme.add_creator',
    description: 'add_creator posts the creator with external_user_id (linked as it is added); 201 gives the creator; the user ID and email are never logged',
    responses: [ok(creatorWire({ status: 'invited', external_user_id: CUSER, joined_at: null }), 201)],
    steps: [{ call: 'creator_programme.add_creator', args: { program_id: CPG, params: { display_name: 'Tola Styles', email: 'tola@example.com', handles: ['@tolastyles'], code: 'TOLA', send_invitation: false, external_user_id: CUSER } }, expect: { result: { object: 'partner', id: CPRT, status: 'invited', external_user_id: CUSER } } }],
    expect: {
      requests: [{ method: 'POST', path: `${CBASE}/partners`, query: {}, json: { display_name: 'Tola Styles', email: 'tola@example.com', handles: ['@tolastyles'], code: 'TOLA', send_invitation: false, external_user_id: CUSER } }],
      logs_exclude: [CUSER, 'tola@example.com'],
    },
  },
  noArg('creator_programme.add_creator', { program_id: '', params: { display_name: 'Tola Styles', email: 'tola@example.com' } }, 'program_id'),
  { ...simple('creator_programme.approve', 'POST', `${CEP}/approve`, ok(earningWire({ status: 'approved', approved_at: '2027-01-02T09:00:00Z', delivery_status: 'requested', delivery_requested_at: '2027-01-02T09:00:00Z' })), { program_id: CPG, earning_id: CEARN }, { id: CEARN, status: 'approved', delivery_status: 'requested' }, { no_body: true }) },
  noArg('creator_programme.approve', { program_id: CPG, earning_id: '' }, 'earning_id'),
  noArg('creator_programme.approve', { program_id: '', earning_id: CEARN }, 'program_id'),
  {
    id: 'creator_programme.approve.unavailable',
    description: 'Creator rewards automation not turned on is a PermissionError (creator_rewards_automation_unavailable)',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'creator_rewards_automation_unavailable', 'Creator rewards automation is not turned on for your organization.')],
    steps: [{ call: 'creator_programme.approve', args: { program_id: CPG, earning_id: CEARN }, expect: { error: { class: 'PermissionError', code: 'creator_rewards_automation_unavailable', http_status: 403 } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/approve`, no_body: true }] },
  },
  {
    id: 'creator_programme.approve.flagged',
    description: 'An earning Clikgate\'s own checks flagged can\'t be approved here: a ConflictError (clikgate_checks_flagged)',
    client: { max_retries: 0 },
    responses: [err(409, 'conflict', 'clikgate_checks_flagged', 'Clikgate\'s checks flagged this. Review it in the dashboard, or reject it.')],
    steps: [{ call: 'creator_programme.approve', args: { program_id: CPG, earning_id: CEARN }, expect: { error: { class: 'ConflictError', code: 'clikgate_checks_flagged', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/approve` }] },
  },
  {
    id: 'creator_programme.approve.not_decidable',
    description: 'A rejected or reversed earning can\'t be approved: a ConflictError (earning_not_decidable)',
    client: { max_retries: 0 },
    responses: [err(409, 'conflict', 'earning_not_decidable', 'This was rejected or reversed and can\'t be approved.')],
    steps: [{ call: 'creator_programme.approve', args: { program_id: CPG, earning_id: CEARN }, expect: { error: { class: 'ConflictError', code: 'earning_not_decidable', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/approve` }] },
  },
  {
    id: 'creator_programme.reject.approved',
    description: 'An approved earning is reversed, not rejected: a ConflictError (earning_approved_use_reverse)',
    client: { max_retries: 0 },
    responses: [err(409, 'conflict', 'earning_approved_use_reverse', 'This is approved already. Reverse it instead.')],
    steps: [{ call: 'creator_programme.reject', args: { program_id: CPG, earning_id: CEARN, params: { reason_code: 'other' } }, expect: { error: { class: 'ConflictError', code: 'earning_approved_use_reverse', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/reject`, json: { reason_code: 'other' } }] },
  },
  {
    id: 'creator_programme.approve.retry_reuses_key',
    description: 'approve uses the shared retry and idempotency rules: a 503 is retried with the same key',
    responses: [srv(), ok(earningWire({ status: 'approved' }))],
    steps: [{ call: 'creator_programme.approve', args: { program_id: CPG, earning_id: CEARN }, expect: { result: { status: 'approved' } } }],
    expect: { sleeps_ms: [250], requests: [{ method: 'POST', path: `${CEP}/approve` }, { method: 'POST', path: `${CEP}/approve`, idempotency_key_same_as: 0 }] },
  },
  {
    id: 'creator_programme.reject',
    description: 'reject posts the reason code and the note; the note is never logged',
    responses: [ok(earningWire({ status: 'removed', reason_code: 'not_eligible', decision_note: CNOTE }))],
    steps: [{ call: 'creator_programme.reject', args: { program_id: CPG, earning_id: CEARN, params: { reason_code: 'not_eligible', note: CNOTE } }, expect: { result: { status: 'removed', reason_code: 'not_eligible', decision_note: CNOTE } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/reject`, query: {}, json: { reason_code: 'not_eligible', note: CNOTE } }], logs_exclude: [CNOTE] },
  },
  {
    id: 'creator_programme.reject.no_note',
    description: 'reject without a note sends the reason code only',
    responses: [ok(earningWire({ status: 'removed', reason_code: 'duplicate_customer' }))],
    steps: [{ call: 'creator_programme.reject', args: { program_id: CPG, earning_id: CEARN, params: { reason_code: 'duplicate_customer' } }, expect: { result: { reason_code: 'duplicate_customer' } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/reject`, json: { reason_code: 'duplicate_customer' } }] },
  },
  noArg('creator_programme.reject', { program_id: CPG, earning_id: CEARN, params: {} }, 'reason_code'),
  noArg('creator_programme.reject', { program_id: CPG, earning_id: '', params: { reason_code: 'other' } }, 'earning_id'),
  {
    id: 'creator_programme.hold',
    description: 'hold posts the extra days, the reason code and the note',
    responses: [ok(earningWire({ status: 'on_hold', hold_until: '2027-02-09T00:00:00Z', hold_extended_days: 30, reason_code: 'other', decision_note: 'Waiting for the first repayment' }))],
    steps: [{ call: 'creator_programme.hold', args: { program_id: CPG, earning_id: CEARN, params: { days: 30, reason_code: 'other', note: 'Waiting for the first repayment' } }, expect: { result: { status: 'on_hold', hold_until: '2027-02-09T00:00:00Z', hold_extended_days: 30 } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/hold`, json: { days: 30, reason_code: 'other', note: 'Waiting for the first repayment' } }], logs_exclude: ['Waiting for the first repayment'] },
  },
  {
    id: 'creator_programme.hold.limit',
    description: 'More than 90 extra days in all is an InvalidRequestError (hold_extension_limit)',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'hold_extension_limit', 'A commission or reward can be held at most 90 extra days in total.', 'days')],
    steps: [{ call: 'creator_programme.hold', args: { program_id: CPG, earning_id: CEARN, params: { days: 10, reason_code: 'other' } }, expect: { error: { class: 'InvalidRequestError', code: 'hold_extension_limit', param: 'days', http_status: 422 } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/hold`, json: { days: 10, reason_code: 'other' } }] },
  },
  noArg('creator_programme.hold', { program_id: CPG, earning_id: CEARN, params: { reason_code: 'other' } }, 'days'),
  noArg('creator_programme.hold', { program_id: CPG, earning_id: CEARN, params: { days: 30 } }, 'reason_code'),
  {
    id: 'creator_programme.reverse',
    description: 'reverse posts the reason code and the note',
    responses: [ok(earningWire({ status: 'reversed', reason_code: 'refunded' }))],
    steps: [{ call: 'creator_programme.reverse', args: { program_id: CPG, earning_id: CEARN, params: { reason_code: 'refunded', note: 'Order refunded' } }, expect: { result: { status: 'reversed', reason_code: 'refunded' } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/reverse`, json: { reason_code: 'refunded', note: 'Order refunded' } }] },
  },
  {
    id: 'creator_programme.reverse.settled',
    description: 'Reversing after paid or given is a ConflictError (settled_use_adjustment)',
    client: { max_retries: 0 },
    responses: [err(409, 'conflict', 'settled_use_adjustment', 'This reward was already given. Add an adjustment note to the next statement instead.')],
    steps: [{ call: 'creator_programme.reverse', args: { program_id: CPG, earning_id: CEARN, params: { reason_code: 'refunded' } }, expect: { error: { class: 'ConflictError', code: 'settled_use_adjustment', http_status: 409 } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/reverse`, json: { reason_code: 'refunded' } }] },
  },
  noArg('creator_programme.reverse', { program_id: CPG, earning_id: CEARN, params: { reason_code: '' } }, 'reason_code'),
  {
    id: 'creator_programme.mark_delivered',
    description: 'mark_delivered posts the reference and gives the earning as delivered',
    responses: [ok(earningWire({ status: 'applied', delivery_status: 'delivered', delivery_reference: 'GRANT-991', applied_at: '2027-01-02T09:05:00Z' }))],
    steps: [{ call: 'creator_programme.mark_delivered', args: { program_id: CPG, earning_id: CEARN, params: { reference: 'GRANT-991' } }, expect: { result: { status: 'applied', delivery_status: 'delivered', delivery_reference: 'GRANT-991' } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/delivered`, query: {}, json: { reference: 'GRANT-991' } }] },
  },
  {
    id: 'creator_programme.mark_delivered.no_reference',
    description: 'mark_delivered without a reference sends an empty JSON object',
    responses: [ok(earningWire({ status: 'applied', delivery_status: 'delivered' }))],
    steps: [{ call: 'creator_programme.mark_delivered', args: { program_id: CPG, earning_id: CEARN }, expect: { result: { delivery_status: 'delivered' } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/delivered`, json: {} }] },
  },
  noArg('creator_programme.mark_delivered', { program_id: CPG, earning_id: '' }, 'earning_id'),
  {
    id: 'creator_programme.mark_delivery_failed',
    description: 'mark_delivery_failed posts the reason and the note',
    responses: [ok(earningWire({ status: 'approved', delivery_status: 'failed', delivery_fail_reason: 'user_not_found' }))],
    steps: [{ call: 'creator_programme.mark_delivery_failed', args: { program_id: CPG, earning_id: CEARN, params: { reason: 'user_not_found', note: 'No account for this creator' } }, expect: { result: { delivery_status: 'failed', delivery_fail_reason: 'user_not_found' } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/delivery-failed`, json: { reason: 'user_not_found', note: 'No account for this creator' } }], logs_exclude: ['No account for this creator'] },
  },
  noArg('creator_programme.mark_delivery_failed', { program_id: CPG, earning_id: CEARN, params: {} }, 'reason'),
  { ...simple('creator_programme.retry_delivery', 'POST', `${CEP}/retry-delivery`, ok(earningWire({ status: 'approved', delivery_status: 'requested' })), { program_id: CPG, earning_id: CEARN }, { delivery_status: 'requested' }, { no_body: true }) },
  noArg('creator_programme.retry_delivery', { program_id: CPG, earning_id: '' }, 'earning_id'),
  {
    id: 'creator_programme.mark_given',
    description: 'mark_given posts the reference (a reward given by hand)',
    responses: [ok(earningWire({ status: 'applied', delivery: 'manual', delivery_reference: 'HAND-12' }))],
    steps: [{ call: 'creator_programme.mark_given', args: { program_id: CPG, earning_id: CEARN, params: { reference: 'HAND-12' } }, expect: { result: { status: 'applied', delivery: 'manual' } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/mark-given`, json: { reference: 'HAND-12' } }] },
  },
  {
    id: 'creator_programme.mark_given.no_reference',
    description: 'mark_given without a reference sends an empty JSON object',
    responses: [ok(earningWire({ status: 'applied' }))],
    steps: [{ call: 'creator_programme.mark_given', args: { program_id: CPG, earning_id: CEARN, params: {} }, expect: { result: { status: 'applied' } } }],
    expect: { requests: [{ method: 'POST', path: `${CEP}/mark-given`, json: {} }] },
  },
  {
    id: 'creator_programme.link_user',
    description: 'link_user puts the external user ID and the person ID; the user ID is never logged',
    responses: [ok(linkWire())],
    steps: [{ call: 'creator_programme.link_user', args: { program_id: CPG, partner_id: CPRT, params: { external_user_id: CUSER, person_id: PERSON } }, expect: { result: { object: 'partner_user_link', partner_id: CPRT, linked: true, external_user_id: CUSER, person_id: PERSON } } }],
    expect: { requests: [{ method: 'PUT', path: `${CBASE}/partners/${CPRT}/external-user`, query: {}, json: { external_user_id: CUSER, person_id: PERSON } }], logs_exclude: [CUSER] },
  },
  {
    id: 'creator_programme.link_user.id_only',
    description: 'link_user without a person ID sends the external user ID only',
    responses: [ok(linkWire({ person_id: null }))],
    steps: [{ call: 'creator_programme.link_user', args: { program_id: CPG, partner_id: CPRT, params: { external_user_id: CUSER } }, expect: { result: { linked: true, person_id: null } } }],
    expect: { requests: [{ method: 'PUT', path: `${CBASE}/partners/${CPRT}/external-user`, json: { external_user_id: CUSER } }], logs_exclude: [CUSER] },
  },
  noArg('creator_programme.link_user', { program_id: CPG, partner_id: CPRT, params: { external_user_id: '' } }, 'external_user_id'),
  noArg('creator_programme.link_user', { program_id: CPG, partner_id: '', params: { external_user_id: CUSER } }, 'partner_id'),
  simple('creator_programme.unlink_user', 'DELETE', `${CBASE}/partners/${CPRT}/external-user`, ok(linkWire({ linked: false, external_user_id: null, person_id: null, linked_at: null })), { program_id: CPG, partner_id: CPRT }, { object: 'partner_user_link', linked: false, external_user_id: null }),
  noArg('creator_programme.unlink_user', { program_id: CPG, partner_id: '' }, 'partner_id'),
  {
    id: 'creator_programme.add_statement_adjustment',
    description: 'add_statement_adjustment posts the text and the signed amount under the statement month; the text is never logged',
    responses: [ok(adjWire, 201)],
    steps: [{ call: 'creator_programme.add_statement_adjustment', args: { program_id: CPG, partner_id: CPRT, params: { month: '2026-12', text: adjWire.text, amount_minor: -500000 } }, expect: { result: { object: 'partner_statement_adjustment', id: adjWire.id, month: '2026-12', amount_minor: -500000 } } }],
    expect: { requests: [{ method: 'POST', path: `${CBASE}/statements/2026-12/partners/${CPRT}/adjustments`, query: {}, json: { text: adjWire.text, amount_minor: -500000 } }], logs_exclude: [adjWire.text] },
  },
  {
    id: 'creator_programme.add_statement_adjustment.text_only',
    description: 'add_statement_adjustment without an amount sends the text only',
    responses: [ok({ ...adjWire, amount_minor: null }, 201)],
    steps: [{ call: 'creator_programme.add_statement_adjustment', args: { program_id: CPG, partner_id: CPRT, params: { month: '2026-12', text: 'Premium month given on 3 January.' } }, expect: { result: { amount_minor: null } } }],
    expect: { requests: [{ method: 'POST', path: `${CBASE}/statements/2026-12/partners/${CPRT}/adjustments`, json: { text: 'Premium month given on 3 January.' } }] },
  },
  noArg('creator_programme.add_statement_adjustment', { program_id: CPG, partner_id: CPRT, params: { month: '', text: 'x' } }, 'month'),
  noArg('creator_programme.add_statement_adjustment', { program_id: CPG, partner_id: CPRT, params: { month: '2026-12', text: '' } }, 'text'),
  { ...simple('creator_programme.get_linked_user', 'GET', `${CBASE}/partners/${CPRT}/external-user`, ok(linkWire({ linked_by: 'usr_01JCK8Z9V7Q4M2N6P8R0S2T4US' })), { program_id: CPG, partner_id: CPRT }, { object: 'partner_user_link', linked: true, external_user_id: CUSER, person_id: PERSON, linked_by: 'usr_01JCK8Z9V7Q4M2N6P8R0S2T4US' }), expect: { requests: [{ method: 'GET', path: `${CBASE}/partners/${CPRT}/external-user`, query: {}, no_body: true }], logs_exclude: [CUSER] } },
  { ...simple('creator_programme.get_linked_user', 'GET', `${CBASE}/partners/${CPRT}/external-user`, ok(linkWire({ linked: false, external_user_id: null, person_id: null, linked_at: null })), { program_id: CPG, partner_id: CPRT }, { linked: false, external_user_id: null }), id: 'creator_programme.get_linked_user.none', description: 'get_linked_user for a creator with no linked user gives linked false' },
  noArg('creator_programme.get_linked_user', { program_id: CPG, partner_id: '' }, 'partner_id'),
  simple('creator_programme.list_statement_adjustments', 'GET', `${CBASE}/statements/2026-12/partners/${CPRT}/adjustments`, ok({ object: 'list', data: [{ ...adjWire, created_by: 'usr_01JCK8Z9V7Q4M2N6P8R0S2T4US' }] }), { program_id: CPG, partner_id: CPRT, month: '2026-12' }, { object: 'list', data: [{ object: 'partner_statement_adjustment', id: adjWire.id, month: '2026-12', amount_minor: -500000, created_by: 'usr_01JCK8Z9V7Q4M2N6P8R0S2T4US' }] }),
  noArg('creator_programme.list_statement_adjustments', { program_id: CPG, partner_id: CPRT, month: '' }, 'month'),
  noArg('creator_programme.list_statement_adjustments', { program_id: CPG, partner_id: '', month: '2026-12' }, 'partner_id'),
  simple('creator_programme.get_decision_settings', 'GET', `${CBASE}/decision-settings`, ok(decisionSettingsWire()), { program_id: CPG }, { object: 'partner_decision_settings', program_id: CPG, decision_mode: 'automatic', decision_timeout_days: 30, decision_timeout_action: 'keep_waiting', delivery_overdue_hours: 72, decision_mode_changed_at: null, waiting_earnings_count: 0 }),
  noArg('creator_programme.get_decision_settings', { program_id: '' }, 'program_id'),
  {
    id: 'creator_programme.update_decision_settings',
    description: 'update_decision_settings sends only the fields given (PUT) and returns the settings',
    responses: [ok(decisionSettingsWire({ decision_mode: 'business', decision_timeout_days: 14, decision_timeout_action: 'reject', decision_mode_changed_at: '2027-01-02T09:00:00Z', waiting_earnings_count: 3 }))],
    steps: [{ call: 'creator_programme.update_decision_settings', args: { program_id: CPG, params: { decision_mode: 'business', decision_timeout_days: 14, decision_timeout_action: 'reject' } }, expect: { result: { decision_mode: 'business', decision_timeout_days: 14, decision_timeout_action: 'reject', delivery_overdue_hours: 72, decision_mode_changed_at: '2027-01-02T09:00:00Z', waiting_earnings_count: 3 } } }],
    expect: { requests: [{ method: 'PUT', path: `${CBASE}/decision-settings`, query: {}, json: { decision_mode: 'business', decision_timeout_days: 14, decision_timeout_action: 'reject' } }] },
  },
  {
    id: 'creator_programme.update_decision_settings.overdue_only',
    description: 'update_decision_settings with one field sends just that field',
    responses: [ok(decisionSettingsWire({ delivery_overdue_hours: 24 }))],
    steps: [{ call: 'creator_programme.update_decision_settings', args: { program_id: CPG, params: { delivery_overdue_hours: 24 } }, expect: { result: { delivery_overdue_hours: 24 } } }],
    expect: { requests: [{ method: 'PUT', path: `${CBASE}/decision-settings`, json: { delivery_overdue_hours: 24 } }] },
  },
  {
    id: 'creator_programme.update_decision_settings.test_key',
    description: 'Settings are changed with a live key only: a PermissionError (live_mode_required)',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'live_mode_required', 'Creator programmes are live only. Use a live key, or switch the dashboard to Live.')],
    steps: [{ call: 'creator_programme.update_decision_settings', args: { program_id: CPG, params: { decision_mode: 'automatic' } }, expect: { error: { class: 'PermissionError', code: 'live_mode_required', http_status: 403 } } }],
    expect: { requests: [{ method: 'PUT', path: `${CBASE}/decision-settings`, json: { decision_mode: 'automatic' } }] },
  },
  noArg('creator_programme.update_decision_settings', { program_id: '', params: { decision_mode: 'automatic' } }, 'program_id'),
  simple('creator_programme.get_milestones', 'GET', `${CBASE}/milestones`, ok({ object: 'list', data: [milestoneSettingWire(), milestoneSettingWire({ id: 'pml_2', trigger: 'paid_order', goal_key: null, count: 10, amount_minor: 1000000, reward: null })] }), { program_id: CPG }, { object: 'list', data: [{ object: 'partner_milestone', id: 'pml_01JCK8Z9V7Q4M2N6P8R0S2T4ML', trigger: 'goal', goal_key: 'first_deposit', count: 50, amount_minor: null, reward: { type: 'gift', label: 'Branded hoodie', value_minor: 1500000 } }, { id: 'pml_2', amount_minor: 1000000, reward: null }] }),
  noArg('creator_programme.get_milestones', { program_id: '' }, 'program_id'),
  {
    id: 'creator_programme.update_milestones',
    description: 'update_milestones replaces the whole list (PUT {milestones}) with the milestones as given, money or a reward beyond cash',
    responses: [ok({ object: 'list', data: [milestoneSettingWire(), milestoneSettingWire({ id: 'pml_3', trigger: 'install', goal_key: null, count: 100, reward: { type: 'in_app', label: '1 month Premium', reward_key: 'premium_1m', quantity: 1, value_minor: 250000, delivery: 'server' } })] })],
    steps: [{ call: 'creator_programme.update_milestones', args: { program_id: CPG, milestones: [
      { id: 'pml_01JCK8Z9V7Q4M2N6P8R0S2T4ML', trigger: 'goal', goal_key: 'first_deposit', count: 50, reward: { type: 'gift', label: 'Branded hoodie', value_minor: 1500000 } },
      { trigger: 'install', count: 100, reward: { type: 'in_app', label: '1 month Premium', reward_key: 'premium_1m', quantity: 1, value_minor: 250000, delivery: 'server' } },
    ] }, expect: { result: { object: 'list', data: [{ id: 'pml_01JCK8Z9V7Q4M2N6P8R0S2T4ML' }, { id: 'pml_3', trigger: 'install', reward: { type: 'in_app', reward_key: 'premium_1m', delivery: 'server' } }] } } }],
    expect: { requests: [{ method: 'PUT', path: `${CBASE}/milestones`, query: {}, json: { milestones: [
      { id: 'pml_01JCK8Z9V7Q4M2N6P8R0S2T4ML', trigger: 'goal', goal_key: 'first_deposit', count: 50, reward: { type: 'gift', label: 'Branded hoodie', value_minor: 1500000 } },
      { trigger: 'install', count: 100, reward: { type: 'in_app', label: '1 month Premium', reward_key: 'premium_1m', quantity: 1, value_minor: 250000, delivery: 'server' } },
    ] } }] },
  },
  {
    id: 'creator_programme.update_milestones.money',
    description: 'A money milestone sends amount_minor and no reward',
    responses: [ok({ object: 'list', data: [milestoneSettingWire({ id: 'pml_2', trigger: 'paid_order', goal_key: null, count: 10, amount_minor: 1000000, reward: null })] })],
    steps: [{ call: 'creator_programme.update_milestones', args: { program_id: CPG, milestones: [{ trigger: 'paid_order', count: 10, amount_minor: 1000000 }] }, expect: { result: { data: [{ id: 'pml_2', amount_minor: 1000000, reward: null }] } } }],
    expect: { requests: [{ method: 'PUT', path: `${CBASE}/milestones`, json: { milestones: [{ trigger: 'paid_order', count: 10, amount_minor: 1000000 }] } }] },
  },
  {
    id: 'creator_programme.update_milestones.empty',
    description: 'An empty list removes every milestone (PUT {milestones: []})',
    responses: [ok({ object: 'list', data: [] })],
    steps: [{ call: 'creator_programme.update_milestones', args: { program_id: CPG, milestones: [] }, expect: { result: { object: 'list', data: [] } } }],
    expect: { requests: [{ method: 'PUT', path: `${CBASE}/milestones`, json: { milestones: [] } }] },
  },
  {
    id: 'creator_programme.update_milestones.unknown',
    description: 'An id the programme doesn\'t have is an InvalidRequestError (unknown_milestone)',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'unknown_milestone', 'That milestone isn\'t in this programme.', 'milestones')],
    steps: [{ call: 'creator_programme.update_milestones', args: { program_id: CPG, milestones: [{ id: 'pml_x', trigger: 'install', count: 5, amount_minor: 100000 }] }, expect: { error: { class: 'InvalidRequestError', code: 'unknown_milestone', http_status: 422 } } }],
    expect: { requests: [{ method: 'PUT', path: `${CBASE}/milestones`, json: { milestones: [{ id: 'pml_x', trigger: 'install', count: 5, amount_minor: 100000 }] } }] },
  },
  { ...noArg('creator_programme.update_milestones', { program_id: CPG, milestones: null }, 'milestones'), languages: ['node', 'python', 'php', 'java', 'dotnet'] },
  noArg('creator_programme.update_milestones', { program_id: '', milestones: [] }, 'program_id'),
  { ...simple('creator_programme.create_test_reward', 'POST', `${CBASE}/test-reward`, ok(earningWire({ livemode: false, status: 'earned' }), 201), { program_id: CPG }, { id: CEARN, livemode: false, reward_type: 'in_app' }, { no_body: true }) },
  {
    id: 'creator_programme.create_test_reward.live_key',
    description: 'The test reward call with a live key is refused by the API: an InvalidRequestError (test_mode_required)',
    client: { max_retries: 0 },
    responses: [err(422, 'invalid_request', 'test_mode_required', 'Sample rewards are made in Test mode only. Use a test key.')],
    steps: [{ call: 'creator_programme.create_test_reward', args: { program_id: CPG }, expect: { error: { class: 'InvalidRequestError', code: 'test_mode_required', http_status: 422 } } }],
    expect: { requests: [{ method: 'POST', path: `${CBASE}/test-reward` }] },
  },
  {
    id: 'creator_programme.link_user.test_key',
    description: 'Links are live only: a test key is refused with a PermissionError (live_mode_required)',
    client: { max_retries: 0 },
    responses: [err(403, 'permission', 'live_mode_required', 'Creator programmes are live only. Use a live key, or switch the dashboard to Live.')],
    steps: [{ call: 'creator_programme.link_user', args: { program_id: CPG, partner_id: CPRT, params: { external_user_id: CUSER } }, expect: { error: { class: 'PermissionError', code: 'live_mode_required', http_status: 403 } } }],
    expect: { requests: [{ method: 'PUT', path: `${CBASE}/partners/${CPRT}/external-user`, json: { external_user_id: CUSER } }], logs_exclude: [CUSER] },
  },
  {
    id: 'creator_programme.reason_codes',
    description: 'RejectReason and DeliveryFailReason list the reason codes as plain strings',
    steps: [{ call: 'creator_programme.reason_codes', args: {}, expect: { result: { reject: ['duplicate_customer', 'refunded', 'account_closed', 'terms_broken', 'not_eligible', 'other'], delivery_failed: ['user_not_found', 'account_closed', 'not_eligible', 'other'] } } }],
    expect: { requests: [] },
  },
]);

const problems = [];
const keysOk = (obj, def, where) => {
  for (const k of Object.keys(obj ?? {})) if (!(k in schema[def].properties)) problems.push(`${where}: unknown key ${k}`);
};
for (const doc of Object.values(files)) {
  for (const c of doc.cases) {
    keysOk(c, 'case', c.id);
    for (const k of Object.keys(c.client ?? {})) if (!(k in schema.case.properties.client.properties)) problems.push(`${c.id}: unknown client option ${k}`);
    (c.responses ?? []).forEach((r, i) => keysOk(r, 'response', `${c.id} responses[${i}]`));
    c.steps.forEach((st, i) => {
      keysOk(st, 'step', `${c.id} steps[${i}]`);
      if (!schema.step.properties.call.enum.includes(st.call)) problems.push(`${c.id} steps[${i}]: unknown call ${st.call}`);
    });
    keysOk(c.expect, 'expect', `${c.id} expect`);
    (c.expect.requests ?? []).forEach((r, i) => keysOk(r, 'request', `${c.id} requests[${i}]`));
  }
}
if (problems.length) {
  console.error(`Invalid cases:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
let stale = [];
let total = 0;
const expectedFiles = new Set();
for (const [suite, doc] of Object.entries(files)) {
  for (const c of doc.cases) c.now_ms = c.now_ms ?? NOW_MS;
  total += doc.cases.length;
  const file = join(outDir, `${suite}.json`);
  expectedFiles.add(`${suite}.json`);
  const text = `${JSON.stringify({ $schema: '../schema/case.schema.json', ...doc }, null, 2)}\n`;
  if (check) {
    if (!existsSync(file) || readFileSync(file, 'utf8') !== text) stale.push(file);
  } else writeFileSync(file, text);
}
for (const f of readdirSync(outDir)) if (f.endsWith('.json') && !expectedFiles.has(f)) stale.push(join(outDir, f));
if (check && stale.length) {
  console.error(`Conformance cases are out of date (run node server/conformance/tools/build-cases.mjs):\n  ${stale.join('\n  ')}`);
  process.exit(1);
}
console.log(`${check ? 'Checked' : 'Wrote'} ${Object.keys(files).length} files, ${total} cases.`);
