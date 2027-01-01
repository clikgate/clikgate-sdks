# Server SDK conformance suite

Language-neutral cases (`cases/*.json`) and a local mock server that **judges** them. Every server
SDK (Node, Python, PHP, Java, .NET, Go) has a thin runner that executes the cases' steps with its own
client and reports what happened. The mock server compares the result with the expectations, so the
matching rules live in one place (`mock-server/judge.mjs`).

**A case that passes in one SDK must pass in all six.** The only exceptions are cases with a
`languages` list. Those cover language-specific money types (SPEC section 8).

```
conformance/
  cases/*.json            the cases (generated; do not edit by hand)
  tools/build-cases.mjs   the authoring source: edit, then run it (also computes hashes and HMACs)
  mock-server/server.mjs  the mock + judge (Node 18+, zero dependencies)
  mock-server/judge.mjs   matching rules
  schema/case.schema.json JSON Schema of a case file
  vectors/payment-helper-vectors.json  copy of the backend's docs/payment-helper-vectors.json (helper vectors; --check fails on drift)
  vectors/identity-token-vectors.json  createIdentityToken() vectors made by the backend's sign_identity_token (
                                       tools/build_identity_token_vectors.py [--check]); each SDK's unit tests read it.
                                       It also has version 2 tokens (`v2`, `v2_invalid_customer_since`, `forgeries`)
  vectors/customer-id-vectors.json     canonical customer ID and validator warnings
                                       (tools/build_customer_id_vectors.py [--check]); copied to the backend's test fixtures
  vectors/message-fill-cases.json      messages.fill() cases, the same file the backend runs; build-cases.mjs makes a case of each
  vectors/message-content-cases.json   the text rules on a send request's content (SPEC section 40.9); each SDK's unit tests read it
  vectors/message-link-rules-cases.json  the `link_rules` a server declares, by its signing settings (SPEC section 40.6); the same
  vectors/message-connector-cases.json  the provider connectors: options, requests, answers and outcomes (SPEC section 41;
                                       tools/build-connector-cases.mjs [--check]); run by the unit tests of each SDK that has them
  vectors/rich-push-cases.json         rich push from the server's own sender: send request → message.push.rich → rich_push_data (SPEC section 42;
                                       tools/build-rich-push-vectors.mjs [--check]); run by each SDK's unit tests
  mock-server/smtp.mjs                 the stand-in mail server of the `smtp` cases
  vectors/signing/*.json               message signing: canonical JSON, keys, signatures, documents, the fixed tables of
                                       the text rules (fold.json, data.json), rules, a generated corpus with a case at
                                       every edge of the rules (corpus.json), requests, the check in the app,
                                       revocation, key vaults, the browser key module
                                       (tools/build-signing-vectors.mjs [--check], from the reference in server/signing;
                                       run it with `npm run vectors` there). Every server SDK's unit tests, the mobile
                                       SDKs and the backend read these files. See server/signing/SPEC.md, section 20.
                                       The Unicode tables are made by tools/signing/build-unicode-tables.mjs
                                       (--ucd <folder> | --download, --check) from files whose checksums it names.
                                       tools/signing/check-edges.mjs makes small changes to a copy of the compiled
                                       reference, one at a time, and fails when one of them passes every case
```

Commands:

```bash
node server/conformance/tools/build-cases.mjs           # regenerate cases/*.json after editing the builder
node server/conformance/tools/build-cases.mjs --check   # CI: fail if cases/*.json are stale
node server/conformance/mock-server/server.mjs --port 0 # start the mock (prints CLIKGATE_MOCK_READY {...})
CLIKGATE_CONFORMANCE_SUITES=flows_web_messages,webhook_events <runner>  # serve only these suites (local runs; CI runs all)
```

The Node runner is `server/node/test/conformance/runner.ts` (`npm run test:conformance`). Use it as
the reference when writing another runner.
The Go runner is `server/go/internal/conformance` (`go run ./internal/conformance` from `server/go`).

---

## Runner protocol

A runner MUST:

1. **Clear the environment.** Unset `CLIKGATE_API_KEY`, `CLIKGATE_BASE_URL`, `HTTPS_PROXY`, `HTTP_PROXY` (and their lowercase forms) in its own process before constructing any client.
2. **Start the mock.** Run `node <repo>/server/conformance/mock-server/server.mjs --port 0`.
   - Read stdout until a line `CLIKGATE_MOCK_READY {"port":<n>,"cases":<total>}` appears.
   - The base URL is `http://127.0.0.1:<n>`.
   - Node 18+ must be on the PATH. CI installs it in every language job.
3. **List the cases.** `GET /__control/cases?language=<lang>` → `{"cases": [RunnerCase, …]}`. `<lang>` is `node`, `python`, `php`, `java`, `dotnet` or `go`. The list already excludes cases whose `languages` doesn't include `<lang>`.
4. **For each case, in order:**
   1. `POST /__control/start` with `{"case_id": "<id>"}`. This resets the mock, loads the case's scripted responses and returns the RunnerCase again.
   2. **Construct a client** from `client` (below) with the test seams (SPEC section 18).
      - **Fake clock:** `now()` returns a variable that starts at `now_ms`. `sleep(ms)` appends `ms` to a list and returns at once, without real waiting.
      - **Random source:** returns `random[i % len]` for the i-th draw.
      - **Capturing logger:** for each `warn`, record the warning **code**. For every log line, record the full text.
      - **`on_error` callback:** records each call.
      - **Shutdown hooks:** off.

      If construction throws, skip the steps and report `construct_error`.
   3. **Execute `steps` in order** (vocabulary below). For each step, record `{"result": <canonical JSON>}` or `{"error": <ErrorOutcome>}`. A step that returns nothing records `{"result": null}`.
   4. `POST /__control/finish` with the Outcome (below). The answer is `{"case_id", "ok": bool, "failures": [string, …]}`.
   5. Close the client (flush timeout ≤ 1 s) **after** `finish`.
5. **Report.** Print each failing case with its failures, then a summary line `conformance (<lang>): P passed, F failed, T total`. Exit non-zero if any case failed or none ran.
6. **Stop the mock.** Kill the mock process, or `POST /__control/shutdown`.

The mock serves one case at a time. Run cases **sequentially**.

### RunnerCase (what the mock sends)

```json
{
  "id": "retries.503_then_success",
  "suite": "retries",
  "description": "…",
  "languages": null,
  "client": {
    "api_key": "cg_test_conformance0000000000",
    "base_url": "http://127.0.0.1:53121",
    "timeout_ms": 2000,
    "max_retries": 3,
    "send_mode": "sync",
    "private_mode": false,
    "click_id_param": null,
    "batch_size": 100,
    "flush_interval_ms": 3600000,
    "max_queue_size": 10000,
    "shutdown_hooks": false
  },
  "random": [0.5],
  "now_ms": 1793016000000,
  "steps": [{"call": "goals.send", "args": {"key": "account_opened", "reference": "APP-55231", "click_id": "clk_…", "value": "2000000"}}]
}
```

**Client fields** (map to your language's option names, SPEC section 3):

- `api_key: null` means "not given". Construction MUST then fail with `ConfigurationError missing_api_key`, because the environment was cleared.
- `click_id_param: null` means "not given".
- `private_mode` is `true`, `false` or `"auto"`.
- Durations are milliseconds. Convert them to your language's unit.
- `messages` (only when the case has it): `{"variable_style"?, "values_timeout_ms"?}`, the client's `messages` option (SPEC section 40.1).
- `base_url` is always set. Use it as given, even when it is invalid on purpose (configuration-error cases) or has a trailing `/`.

### Argument encodings

Step `args` are JSON. These single-key objects stand for native values:

| Encoding | Node | Python | PHP | Java | .NET | Go |
|---|---|---|---|---|---|---|
| `{"$decimal": "1500.50"}` | the string | `Decimal("1500.50")` | the string | `new BigDecimal("1500.50")` | `decimal.Parse("1500.50", NumberStyles.Float, CultureInfo.InvariantCulture)` | the string (`clikgate.Money`) |
| `{"$float": 0.1}` (also `"NaN"`, `"Infinity"`) | `number` | `float` | `float` | n/a | n/a | n/a |
| `{"$bigint": "9007199254740993"}` | `BigInt` | `int` | `int` (64-bit) | `long` | n/a | `*big.Int` |
| `{"$datetime": "2026-10-23T09:12:00Z"}` | `Date` | aware `datetime` (UTC) | `DateTimeImmutable` | `Instant` / `OffsetDateTime` | `DateTimeOffset` | `time.Time` (passed as `clikgate.Time(t)`) |
| `{"$bytes_base64": "…"}` | `Buffer` | `bytes` | binary string | `byte[]` | `byte[]` | `[]byte` |

- **Gateway responses** (`payments.*` `response`) are passed as your helper's input type with numbers unchanged: a JSON `1500.25` must reach the helper as that exact decimal (SPEC 22.5).
- **Plain JSON values:**
  - A JSON integer is your language's integer.
  - A JSON string is a string. For a money `value` in Java and .NET, convert it to `BigDecimal`/`decimal` from the string.
  - Objects are maps.
- **`null` arguments** are passed as null (`metadata: null` must behave as "unset").

### Step vocabulary

Result shapes are canonical JSON, the wire objects with `snake_case` keys. Typed SDKs serialise their models back to wire JSON.

The `messages.*` calls, and the application a `messages.poll` or `messages.webhook` step describes, are in SPEC section 40.10.

| `call` | `args` | Canonical result |
|---|---|---|
| `client.mode` | — | `{"value": "live" \| "test"}` |
| `goal` | `key` + goal options (`reference`, `click_id`, `code`, `value`, `currency`, `is_first`, `occurred_at`, `metadata`, `consent`, `label`, `kept_by`, `browser_engine`, `platform`, `hashed_email`, `hashed_phone_e164`, `hashed_phone_digits`, `extra`) | `null` (never an error) |
| `goals.send` | as `goal` (+ optional `idempotency_key`) | the goal event |
| `goals.send_batch` | `events`: list of `{goal, …options}` | the batch response |
| `goals.reverse` | `key`, `reference`, `value?`, `reason?` | the goal event |
| `flush` | `timeout_ms?` (default 10 000) | `{"value": bool}` |
| `close` | `timeout_ms?` | `{"value": bool}` |
| `advance_clock` | `ms` | `null` (add `ms` to the fake clock) |
| `new_process` | — | `null`. The steps after it use another client, made from the same `client` options, clock, random source and loggers, as another server process of the same application would have. Nothing the first one remembers may reach it. Close both after `finish` |
| `config.get` | — | the config object (or `null`) |
| `conversions.create` | `params` (wire fields), `idempotency_key?` | the conversion |
| `conversions.reverse` | `id`, `params?` | the conversion |
| `links.create` | `params`, `idempotency_key?` | the link |
| `links.get` | `id` | the link |
| `links.update` | `id`, `params` | `{"applied", "link", "change_request", "warnings"}` |
| `links.list` | `params?`, `max_items?` | `{"items": [link, …]}` (iterate lazily; stop after `max_items`) |
| `links.list_page` | `params?` | the page `{object, data, has_more, next_cursor}` |
| `links.qr` | `id`, `format?`, `size?`, … | `{"content_type": string, "bytes_length": int}` |
| `clicks.get` | `id` | the click |
| `webhooks.verify` | `raw_body` (string or `$bytes_base64`), `header` (string or null), `secret`, `tolerance`, `now` (unix s) | the event |
| `webhooks.verify_any` | as above with `secrets` | the event |
| `click_ids.is_valid` | `id` (any JSON) | `{"value": bool}` |
| `click_ids.from_request` | `request: {url, headers}`. Build your framework-neutral request: `url` may be a path; header names are in any case | `{"value": id \| null}` |
| `click_ids.cookie_header` | `id`, `days?`, `secure?`, `domain?` | `{"value": "<Set-Cookie value>"}` |
| `click_ids.persist` | `id`, `secure?`, `days?`, `domain?`, `existing_set_cookie: [..]` (on a fake response that already carries these) | `{"set_cookie": [all Set-Cookie values, in order]}` |
| `click_ids.from_payment_metadata` | `payload` (any JSON) | `{"value": id \| null}` |
| `click_ids.context` | `request: {url, headers}` | `{"click_id": id \| null, "kept_by": string \| null, "browser_engine": string, "platform": string}` (SPEC 13.1) |
| `click_ids.keep` | `request: {method, url, headers, body}` (body a string), `days?`, `secure?`, `domain?`. Call the SDK's keep handler (`click_ids.keep_route()` or the framework equivalent) on a native request built from these; `click_id_param` comes from `client` | `{"status": int, "cache_control": "<Cache-Control>", "set_cookie": [all Set-Cookie values, in order], "body": "<response body, \"\" when empty>", "location": <Location header or null>}`, plus `"allow"` when the response has an `Allow` header |
| `hash_for_ads` | `email?`, `phone?` (strings; absent = not given). Call the SDK's pure helper (SPEC 25) | the helper's fields in wire names: `{"hashed_email"?, "hashed_phone_e164"?, "hashed_phone_digits"?}` (only those given) |
| `identify_user` | `click_id?`, `installation?` (the raw `Clikgate-Installation` header, or `{app_id, installation_id}` for the parsed form), `app_id?`, `installation_id?`, `customer_id?`, `label?` | the identify response (SPEC 24) |
| `installations.parse_header` | `value` (the header value) | `{"value": {"app_id", "installation_id"} \| null}` (SPEC 24.1) |
| `installations.from_request` | `request: {url, headers}` | as `installations.parse_header` |
| `money.format` | `value` | `{"value": "<wire string>"}`. If your formatter has no logger, record `inexact_number` when it signals inexactness |
| `payments.confirm` | the SPEC 22.2 fields in `snake_case` (`provider`, `reference`, `status`, `amount`, `amount_minor`, `currency`, `occurred_at`, `aliases`, `click_id`, `goal`, `test`, `customer_id`, `extra`) + `idempotency_key?` | the `payment_confirmation` |
| `payments.from` | `gateway` (`paystack` \| `flutterwave` \| `monnify` \| `stripe`), `response` (any JSON), `goal?`, `click_id?`, `customer_id?`. Call the matching `from_*` helper | the confirmation, or `null` |
| `payments.build` | as `payments.from`. Call the matching pure `build_from_*` | `{"value": body \| null}` (exact) |
| `referrals.get_or_create_referrer` | `program_id`, `customer_id`, `app_id?`, `display_name?`, `code?`, `external_code?` | the referrer + `created` (SPEC 28) |
| `referrals.get_referrer` | `id` | the referrer |
| `referrals.find_referrer` | `program_id`, `customer_id?`, `code?` | the referrer, or `null` on 404 |
| `referrals.get` | `id` | the referral (reward sides gain `amount`) |
| `referrals.list` | `params?` (`program_id`, `referrer_id`, `referee_customer_id`, `status`, `from`, `to`, `limit`), `max_items?` | `{"items": [referral, …]}` |
| `referrals.list_page` | `params?` | the page |
| `referrals.qualify`, `referrals.disqualify` | `id`, `reason` | the referral |
| `referrals.complete_step` | `id`, `goal`, `occurred_at` (missing: `invalid_argument`), `value?`, `currency?` | the referral |
| `referrals.import_referrers` | `program_id`, `rows: [{customer_id, external_code?, display_name?}]` | the list of jobs |
| `referrals.block_referrer` / `unblock_referrer` / `update_referrer` | `id` (+ `reason?` / `display_name?`, `external_code?`, `attributes?`) | the referrer |
| `referrals.get_or_create_default_referrer` | `customer_id`, `app_id?`, `display_name?`, `code?`, `external_code?` | the referrer + `created` (the default programme, `default` in the path) |
| `referrals.pause_program` / `resume_program` / `archive_program` / `restore_program` | `id` | the programme (`reward` sides gain `amount`) |
| `referrals.make_default_program` | `id`, `app_id?` | the programme |
| `privacy.create_request` | `type`, `subject_type`, `subject_id`, `app_id?` | the privacy request (SPEC 30) |
| `privacy.get_request` | `id` | the privacy request |
| `links.archive`, `links.pause`, `links.resume` | `id` | the link (SPEC 31) |
| `links.get_by_reference` | `reference` | the link |
| `people.get` | `id` | the person (SPEC 32) |
| `people.set_label` | `id`, `label` | the person |
| `people.search` | `q`, `max_items?` | `{"items": [person summary, …]}` (iterate lazily) |
| `people.search_page` | `q`, `cursor?`, `limit?` | the page |
| `installs.get_by_customer` | `customer_id`, `app_id?` | the install |
| `installs.get_by_installation` | `installation_id`, `app_id?` | the install |
| `codes.redeem` | `external_id`, `code`, `channel`, `app_id?`, `occurred_at?`, `metadata?`, `subject?`, `agent_id?`, `location?` | the redemption |
| `customers.get` | `customer_id` | the customer (SPEC 34) |
| `customers.list` | `params?` (`customer_id`, `filters`, `view_id`, `sort`, `limit`), `max_items?` | `{"items": [customer, …]}` (iterate lazily) |
| `customers.list_page` | `params?` (the same plus `cursor`) | the page |
| `customers.timeline` | `customer_id`, `before?` (a string or `$datetime`), `limit?` | the timeline page |
| `customers.set_attributes` | `customer_id`, `attributes` (a `null` value is sent as null; `attributes: null` itself must be refused locally) | the customer |
| `customers.delete` | `customer_id` | the deletion |
| `customers.get_deletion` | `id` | the deletion |
| `segments.list` | — | the segment list |
| `segments.get`, `segments.summary` | `id` | the segment, the summary |
| `segments.create` | `name`, `rules?`, `description?`, `kind?` (`rules` \| `manual`) | the segment |
| `segments.update` | `id`, `name?`, `description?`, `rules?`. Pass only the keys present; **a `description: null` here is an explicit null and must be sent as null** | the segment |
| `segments.delete` | `id` | `null` |
| `segments.members` | `id`, `limit?`, `max_items?` | `{"items": [member, …]}` (iterate lazily) |
| `segments.members_page` | `id`, `limit?`, `starting_after?` | the page |
| `customers.set_tags` | `customer_id`, `add?`, `remove?` (lists of strings; absent = not given) | the customer (SPEC 35) |
| `customers.export` | `params?` (`customer_id`, `filters` (with `tag`), `view_id`, `columns` (wire strings: pass them as your `ExportColumn` or as strings)) | `{"value": "<the CSV text>"}` |
| `segments.add_members`, `segments.remove_members` | `id`, `customer_ids` (`null` or `[]` must be refused locally) | the change |
| `question_answers.list` | `message_id`, `question_id?`, `limit?`, `max_items?` | `{"items": [answer, …]}` (iterate lazily) |
| `question_answers.list_page` | `message_id`, `question_id?`, `limit?`, `starting_after?` | the page |
| `question_answers.lookup` | `customer_id`, `message_id?`, `limit?`, `max_items?` | `{"items": [answer, …]}` (iterate lazily; `starting_after` in the body) |
| `question_answers.lookup_page` | `customer_id`, `message_id?`, `limit?`, `starting_after?` | the page |
| `customers.list_tags` | — | the tag list |
| `question_answers.summary` | `message_id` | the summary |
| `question_answers.export` | `message_id` | `{"value": "<the CSV text>"}` |
| `webhooks.typed` | the `webhooks.verify` args + `as` (`referral` \| `referrer` \| `goal_event` \| `install` \| `payment` \| `conversion` \| `device_change` \| `already_referred` \| `customer_status_change` \| `segment_membership` \| … \| `creator_reward` \| `creator_commission` \| `creator` \| `creator_milestone`) | the typed object as wire JSON, or `null` on a type mismatch (SPEC 29, 34.3, 44.3) |
| `referral_codes.create` | `params` (`program_id`, `owner` (`type`, `customer_id?` (sent as `customer_user_id`), `display_name?`, `referrer_id?`, `partner_id?`, `name?`), `code?`, `generate?`, `valid_from?`, `valid_until?` (a string or `$datetime`), `max_uses?`, `platforms?`, `countries?`, `label?`) | the referral code (SPEC 43) |
| `referral_codes.list` | `params?` (`program_id`, `origin`, `status`, `owner_type`, `referrer_id`, `partner_id`, `q`, `limit`), `max_items?` | `{"items": [code, …]}` (iterate lazily) |
| `referral_codes.list_page` | `params?` (the same plus `starting_after`, `ending_before`) | the page |
| `referral_codes.get`, `referral_codes.disable`, `referral_codes.enable` | `code_id` | the code |
| `referral_codes.update` | `code_id`, `params` (only the keys present; **a `null` `valid_from`, `valid_until`, `max_uses` or `label` must be sent as `null`**) | the code |
| `referral_codes.check` | `code` | the check |
| `referral_codes.suggest` | — | the suggestion |
| `creator_programme.list_earnings` / `list_creators` | `program_id`, `params?` (`status`, `partner_id`, `reward_type`, `limit` / `status`, `search`, `group_id`, `limit`), `max_items?` | `{"items": [...]}` (iterate lazily; SPEC 44) |
| `creator_programme.list_earnings_page` / `list_creators_page` | `program_id`, `params?` (the same plus `starting_after`, `ending_before`) | the page |
| `creator_programme.get_creator`, `creator_programme.unlink_user` | `program_id`, `partner_id` | the creator / the link |
| `creator_programme.add_creator` | `program_id`, `params` (`display_name`, `email`, `handles?`, `code?`, `send_invitation?`, `group_id?`, `external_user_id?`) | the creator |
| `creator_programme.approve`, `creator_programme.retry_delivery` | `program_id`, `earning_id` (no body is sent) | the earning |
| `creator_programme.reject`, `creator_programme.reverse`, `creator_programme.hold` | `program_id`, `earning_id`, `params` (`reason_code`, `note?`; `hold` also `days`) | the earning |
| `creator_programme.mark_delivered`, `creator_programme.mark_given` | `program_id`, `earning_id`, `params?` (`reference?`; **without one the body is `{}`**) | the earning |
| `creator_programme.mark_delivery_failed` | `program_id`, `earning_id`, `params` (`reason`, `note?`) | the earning |
| `creator_programme.link_user` | `program_id`, `partner_id`, `params` (`external_user_id`, `person_id?`) | the link |
| `creator_programme.add_statement_adjustment` | `program_id`, `partner_id`, `params` (`month` (in the path), `text`, `amount_minor?`) | the adjustment |
| `creator_programme.get_linked_user` | `program_id`, `partner_id` | the link |
| `creator_programme.list_statement_adjustments` | `program_id`, `partner_id`, `month` | `{"object": "list", "data": [...]}` |
| `creator_programme.get_decision_settings`, `creator_programme.get_milestones` | `program_id` | the settings / `{"object": "list", "data": [...]}` |
| `creator_programme.update_decision_settings` | `program_id`, `params` (`decision_mode?`, `decision_timeout_days?`, `decision_timeout_action?`, `delivery_overdue_hours?`; only the ones given are sent) | the settings |
| `creator_programme.update_milestones` | `program_id`, `milestones` (a list in wire form, sent as given; `null` = not given) | `{"object": "list", "data": [...]}` |
| `creator_programme.create_test_reward` | `program_id` (no body is sent) | the earning |
| `creator_programme.reason_codes` | — | `{"reject": [RejectReason values], "delivery_failed": [DeliveryFailReason values]}` in SPEC 44.1 order |
| `webhooks.event_types` | — | `{"value": [every EventType wire string, sorted]}` |

### ErrorOutcome

```json
{"class": "RateLimitError", "code": "rate_limit_exceeded", "http_status": 429, "param": null, "request_id": "req_…",
 "type": "rate_limited", "retry_after": 7, "field": null, "index": null,
 "allowed": null, "doc_url": null, "required_plan": null, "limit": null, "message": "…"}
```

- **`class`** is the **canonical** (Node) class name: `PHP RateLimitException` → `RateLimitError`; `ClikgateTimeoutException` → `TimeoutError`; Python's built-in `TypeError` → `TypeError`.
- **Absent fields:** report fields your error doesn't have as `null`. The judge treats a missing field as `null`.

### Outcome (what the runner sends to `/finish`)

```json
{
  "case_id": "…",
  "language": "python",
  "construct_error": null,
  "steps": [{"result": {…}}, {"error": {…}}],
  "sleeps_ms": [250, 500],
  "warnings": ["inexact_number"],
  "logs": ["every log line, as text"],
  "on_error": [{…ErrorOutcome, "events": [{"goal": "…", "reference": "…"}], "dropped": true, "operation": "goal"}]
}
```

### What the judge checks

- **Default checks on every HTTP request** (skipped only if a case sets `skip_default_header_checks`):
  - `Authorization: Bearer <api_key>`.
  - A `User-Agent` matching SPEC section 4. Its sdk token MUST equal `language`, and its runtime token MUST equal the sdk token.
  - `Accept: application/json`.
  - `Content-Type: application/json` when there is a body.
  - An `Idempotency-Key` on POST/PATCH, and none on GET/DELETE.
- **Requests:**
  - The exact number of requests, in order.
  - Per request: `method`, `path` (raw, still percent-encoded), the exact `query` map, header matchers, `absent_headers`, `json` (**exact** deep equality: no extra keys, so unset fields must be omitted), `json_subset`, `no_body`, `idempotency_key_same_as: i`, `idempotency_key_differs_from: i`, and `attempt_id_same_as: i` and `attempt_id_differs_from: i` (the body's `attempt_id` against request `i`'s).
- **Steps:**
  - Each step's `result` (subset match) or `error` (each listed field must match).
  - `message_excludes` strings must not appear in the error message.
- **Case-level expectations** (when present):
  - `sleeps_ms`: exact.
  - `warnings`: the same multiset of codes.
  - `on_error`: count, plus a subset match per call.
  - `logs_exclude`: strings that must not appear in logs or `on_error`. This is how private-mode redaction is checked.
- **Unused responses:** every scripted response must be consumed.

### Matchers

Inside expectations:

- `{"$any": true}`: any value, but present.
- `{"$absent": true}`: the key must be missing.
- `{"$regex": "…"}`
- `{"$uuid4": true}`
- `{"$one_of": [...]}`
- `{"$len": n}`
- `{"$attempt_id_of": n}`: in a step's `result`, the `attempt_id` that request `n` of the case had.

Objects are subset-matched, except request `json`, which is exact. Arrays need the same length.

### Mock responses (in case files)

`responses` is a queue consumed in request order. Each entry is one of:

- `{"status", "headers"?, "json"?}`
- `{"status", "body_text"}`
- `{"status", "body_base64"}`
- Any of the above plus `"delay_ms"`. The mock waits before answering; cases set `timeout_ms` below this to produce timeouts.
- `{"action": "start", "lost"?: true}`: answers `/v1/send-requests/{id}/start` as Clikgate does. The first `attempt_id` of a lease has it and gets 200, also when it asks again; another one gets `409 already_started`; a missing one, or one that isn't 32 lower-case hex digits, 422. With `lost` the start counts, but the socket is destroyed instead of an answer.
- `{"action": "result", "lost"?: true}`: answers `/v1/send-requests/{id}/result` as Clikgate does, after a `start` that was answered with the action above. Another `attempt_id` than that of the start, or a `retry` without one, gets `409 already_started`.
- `{"action": "reset"}`: the socket is destroyed, which gives a network error.
- Any of the above plus `"for": "/v1/…"`: it answers only a request to that path. For requests that run at the same time, together with `expect.unordered: true`, which compares the requests without their order.

A request with no scripted response gets `500 mock_unexpected_request`, and is counted against the case.

### Adding a case

1. Edit `tools/build-cases.mjs`, then run it.
2. Run every SDK's runner. A new case must pass in all of them, or it needs a `languages` list with a reason in its description.
3. If the case changes behaviour, update `SPEC.md` in the same change.

### Control API reference

| Route | Purpose |
|---|---|
| `GET /__control/cases?language=` | the cases for a language |
| `POST /__control/start` `{case_id}` | reset and load a case |
| `POST /__control/finish` `{case_id, …Outcome}` | judge it |
| `GET /__control/requests` | the requests recorded so far, for debugging |
| `GET /__control/report` | totals for this server's run |
| `POST /__control/shutdown` | stop the server |
