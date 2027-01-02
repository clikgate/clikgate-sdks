# Clikgate server SDKs: the shared contract

Version 1.0 (2026-10-26), with the additions of 2026-10-28 (section 23). This document is normative for `@clikgate/node`, `clikgate` (Python),
`clikgate/clikgate-php`, `com.clikgate:clikgate-java`, `Clikgate` (.NET) and `github.com/clikgate/clikgate-go`. Node is the reference
implementation. When an SDK and this file disagree, the SDK is wrong. When this file and the
conformance cases (`conformance/cases/*.json`) disagree, fix one of them in the same change.

The words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

Contents:

1. [Packages and runtimes](#1-packages-and-runtimes)
2. [Naming per language](#2-naming-per-language)
3. [Client options](#3-client-options)
4. [Requests: headers, User-Agent, bodies](#4-requests-headers-user-agent-bodies)
5. [Errors](#5-errors)
6. [Retries and backoff](#6-retries-and-backoff)
7. [Idempotency keys](#7-idempotency-keys)
8. [Money](#8-money)
9. [Goals and sending modes](#9-goals-and-sending-modes)
10. [Conversions (older API)](#10-conversions-older-api)
11. [Links, clicks and pagination](#11-links-clicks-and-pagination)
12. [Server SDK config and the private-mode guard](#12-server-sdk-config-and-the-private-mode-guard)
13. [Click IDs](#13-click-ids)
14. [Webhook verification](#14-webhook-verification)
15. [Logging and warnings](#15-logging-and-warnings)
16. [Generated API layer](#16-generated-api-layer)
17. [Framework add-ons](#17-framework-add-ons)
18. [Test seams (for the conformance runner)](#18-test-seams-for-the-conformance-runner)
19. [Quality bar, versioning and release](#19-quality-bar-versioning-and-release)
20. [Backend facts this contract relies on](#20-backend-facts-this-contract-relies-on)
21. [Metadata filters and link metadata](#21-metadata-filters-and-link-metadata)
22. [Payments confirmed by the business's server](#22-payments-confirmed-by-the-businesss-server)
23. [Goal kinds, goal status and the shared enums](#23-goal-kinds-goal-status-and-the-shared-enums)
24. [People: `identifyUser` and goal labels](#24-people-identifyuser-and-goal-labels)
25. [Hashed email and phone for ad network matching](#25-hashed-email-and-phone-for-ad-network-matching)
26. [Identity tokens: `createIdentityToken`](#26-identity-tokens-createidentitytoken)
27. [Existing customers: account dates and known customers](#27-existing-customers-account-dates-and-known-customers)
28. [Typed models and referrals: `clikgate.referrals`](#28-typed-models-and-referrals-clikgatereferrals)
29. [Typed webhook events](#29-typed-webhook-events)
30. [Privacy requests: `clikgate.privacy`](#30-privacy-requests-clikgateprivacy)
31. [Links: typed inputs, the full model and more methods](#31-links-typed-inputs-the-full-model-and-more-methods)
32. [People, installs and codes](#32-people-installs-and-codes)
33. [Message signing: `clikgate.signing`](#33-message-signing-clikgatesigning)
34. [Customers and segments: `clikgate.customers`, `clikgate.segments`](#34-customers-and-segments-clikgatecustomers-clikgatesegments)
35. [Tags, manual groups, exports and question answers](#35-tags-manual-groups-exports-and-question-answers)
36. [Flows, website messages, discount code lists and customer imports](#36-flows-website-messages-discount-code-lists-and-customer-imports)
37. [Uninstalls reported by your server: `clikgate.installations`](#37-uninstalls-reported-by-your-server-clikgateinstallations)
38. [Cart events from your server: `clikgate.carts`](#38-cart-events-from-your-server-clikgatecarts)
39. [Push sent by Clikgate: `clikgate.push`](#39-push-sent-by-clikgate-clikgatepush)
40. [Messages your server sends: `clikgate.messages`](#40-messages-your-server-sends-clikgatemessages)
41. [Provider connectors: `clikgate.connectors`](#41-provider-connectors-clikgateconnectors)
42. [Rich push from your own server](#42-rich-push-from-your-own-server)
43. [Custom referral codes: `clikgate.referral_codes`](#43-custom-referral-codes-clikgatereferral_codes)
44. [Creator programme decisions and rewards: `clikgate.creator_programme`](#44-creator-programme-decisions-and-rewards-clikgatecreator_programme)

---

## 1. Packages and runtimes

| Language | Package | Directory | Minimum runtime | `sdk` token (User-Agent) | Runtime token |
|---|---|---|---|---|---|
| Node.js / TypeScript | `@clikgate/node` | `server/node/` | Node 18 | `node` | `node` |
| Python | `clikgate` | `server/python/` | Python 3.9 | `python` | `python` |
| PHP | `clikgate/clikgate-php` (+ `clikgate/clikgate-laravel`) | `server/php/`, `server/php-laravel/` | PHP 8.1 | `php` | `php` |
| Java / Kotlin | `com.clikgate:clikgate-java` (+ `clikgate-spring-boot-starter`) | `server/java/`, `server/java-spring-boot-starter/` | Java 8 (bytecode 52) | `java` | `java` |
| C# / .NET | `Clikgate` (+ `Clikgate.AspNetCore`) | `server/dotnet/` | .NET Standard 2.0 and .NET 8 | `dotnet` | `dotnet` |
| Go | `github.com/clikgate/clikgate-go` | `server/go/` | Go 1.22 | `go` | `go` |

- Licence: MIT, everywhere.
- Runtime dependencies:
  - Node: none.
  - Python: `httpx` only.
  - PHP: PSR interfaces + `php-http/discovery`.
  - Java: Jackson databind only (declared, not shaded).
  - .NET: none on .NET 8; `System.Text.Json` on .NET Standard 2.0.
  - Go: none (standard library only).
- One client per process. Clients MUST be safe to share between threads, requests and async tasks. The docs say "create one client and reuse it".

## 2. Naming per language

The contract below uses **canonical names**: `snake_case` for options, arguments and wire fields, and
dotted method paths (`goals.send`). Each SDK maps them with its language's convention:

| Canonical | Node / TypeScript | Python | PHP | Java | .NET | Go |
|---|---|---|---|---|---|---|
| option `api_key` | `apiKey` | `api_key` | `apiKey` | `apiKey(...)` builder | `ApiKey` | `WithAPIKey(...)` option |
| method `goals.send` | `goals.send()` | `goals.send()` | `goals->send()` | `goals().send()` | `Goals.SendAsync()` | `Goals.Send(ctx, …)` |
| method `goals.send_batch` | `goals.sendBatch()` | `goals.send_batch()` | `goals->sendBatch()` | `goals().sendBatch()` | `Goals.SendBatchAsync()` | `Goals.SendBatch(ctx, …)` |
| method `goal` | `goal()` | `goal()` | `goal()` | `goal()` | `Goal()` (enqueues, sync) / `GoalAsync()` (sync mode) | `Goal(ctx, …)` (enqueues; returns an error, section 9.3) |
| error `RateLimitError` | `RateLimitError` | `RateLimitError` | `RateLimitException` | `RateLimitException` | `RateLimitException` | `*Error` with `Kind` `KindRateLimit` (`errors.Is(err, ErrRateLimit)`) |
| enum member `GoalKind.payment` (section 23) | `GoalKind.Payment` | `GoalKind.PAYMENT` | `GoalKind::Payment` | `GoalKind.PAYMENT` | `GoalKind.PAYMENT` | `GoalKindPayment` |

- **Error classes:**
  - Node and Python keep the `…Error` suffix.
  - PHP, Java and .NET use `…Exception`.
  - Java and .NET rename the two that clash with platform types: `ClikgateTimeoutException` and `ClikgateNetworkException`. PHP does the same for symmetry.
  - Go returns one `*Error` type whose `Kind` is the canonical name (`KindRateLimit` is `"RateLimitError"`); code tests the class with `errors.Is` and the `Err…` sentinels.
  - Conformance runners report the **canonical** (Node) name; see the table in section 5.
- **Results:**
  - Results are the wire objects. Node and Python return the JSON with its `snake_case` keys (typed as interfaces or TypedDicts).
  - Java, .NET, PHP and Go MAY return typed models. Their conformance runner serialises them back to the wire JSON.
  - The resources of sections 28-32 and 34 return typed models in every SDK (section 28).
- **Options:** argument objects use the language's case (`clickId` in Node, `click_id` in Python). SDKs convert to `snake_case` on the wire.

## 3. Client options

| Option | Default | Rules |
|---|---|---|
| `api_key` | env `CLIKGATE_API_KEY` | MUST start with `cg_live_` or `cg_test_`. The mode (`live`/`test`) comes from the prefix and is exposed as `client.mode`. Missing, or another key type (`cg_sdk_*` mobile keys, `cg_site_*` web keys, `cg_cli_*`): `ConfigurationError` at construction. The message names the key **type**, never the key. |
| `base_url` | env `CLIKGATE_BASE_URL`, else `https://api.clikgate.com` | Trailing `/` removed. MUST be `https://`, except `http://localhost`, `http://127.0.0.1` and `http://[::1]` (any port), which are allowed for local development and the conformance mock. Anything else: `ConfigurationError`. |
| `timeout` | 10 s (PHP 3 s) | Per attempt, covering connect, send and receive. The unit is the language's idiom: Node ms (`10_000`), Python seconds (`10.0`), PHP seconds, Java `Duration`, .NET `TimeSpan`. It MUST be > 0. |
| `max_retries` | 3 | 0–10. With 3 there are up to 4 attempts. |
| `send_mode` | `background` (Node, Python, Java, .NET); `sync` (PHP) | `background` \| `sync`; PHP adds `after_response`. See section 9. |
| `private_mode` | `auto` | `auto` \| `true` \| `false`. See section 12. |
| `click_id_param` | from config, else `cgid` | `^[A-Za-z0-9_]{1,32}$`, else `ConfigurationError`. |
| `logger` | the language's standard logger, warnings and above | Node: console-compatible (`warn`, `error`, optional `info` and `debug`). Python: `logging.getLogger("clikgate")`. PHP: PSR-3. Java: SLF4J if present, else `java.util.logging`. .NET: `ILogger`. |
| `on_error` | none | Called for failures that can't throw (background sends; `goal()` in every mode). Signature `(error, context)`, see 9.5. An exception thrown inside it is caught and logged. |
| `http_client` | built-in | Node: a `fetch`-compatible function. Python: an `httpx.Client` / `AsyncClient`. PHP: PSR-18. Java: a `Transport`. .NET: `HttpClient` / `IHttpClientFactory`. |
| `proxy` | system settings | An explicit `http://` or `https://` proxy URL for HTTPS CONNECT tunnelling, or `false` to ignore system settings. "System settings" means the language's usual source: env `HTTPS_PROXY` / `https_proxy` / `HTTP_PROXY` / `http_proxy` plus `NO_PROXY` for Node, Python and PHP; JVM `https.proxyHost`; the .NET default proxy. Credentials in the proxy URL are sent as `Proxy-Authorization: Basic …` and never logged. |
| `batch_size` | 100 | 1–500. Background batch size. |
| `flush_interval` | 1 s | Background timer. |
| `max_queue_size` | 10,000 | Background queue bound. |
| `shutdown_hooks` | `true` | Flush on process exit (section 9.4). `false` opts out. |
| `messages` | none | Email, SMS and push your own server sends: `variable_style` and three limits. See section 40.1. |

- **Unknown options:** typed languages reject them at compile time. Python and PHP raise `ConfigurationError` for an unknown option name.
- **Configuration errors** are thrown at construction, never later.
- **No secret in any form of the client.** The API key, the identity secrets, a webhook secret and a proxy URL's credentials are kept where no string form or serialisation of the client, its parts or its options reaches them: not a debugger's or an inspector's output, `toString`, `repr`, `console.log`, `var_dump`, JSON, or a serialiser. The same rule as for signing keys (section 33.3). Each SDK has a test that dumps the whole client and looks for each secret.
- **Redirects with your own HTTP client.** The built-in transports never follow a redirect, and a `3xx` is `ServerError` `unexpected_status` (section 5). An `http_client` you pass in must not follow redirects either: a followed `307` or `308` sends the request body to the new address. Where the SDK can turn redirects off on that client for its own calls, it does (Python, Node, Go). Where it can't (.NET `HttpClient`, PHP PSR-18, a Java `Transport` of your own), configure the client without redirects: .NET `AllowAutoRedirect = false` on the handler, Guzzle `'allow_redirects' => false`, Symfony `'max_redirects' => 0`. Each SDK's README says so next to the option.
- **Answer size.** A transport that reads the answer itself puts a bound on it and refuses a longer one (`NetworkError`) instead of allocating what `Content-Length` says.

## 4. Requests: headers, User-Agent, bodies

Every request carries these headers:

| Header | Value |
|---|---|
| `Authorization` | `Bearer <api_key>` |
| `User-Agent` | see below |
| `Accept` | `application/json` |
| `Content-Type` | `application/json` (only when there is a body) |
| `Idempotency-Key` | on POST and PATCH only (section 7) |

- **User-Agent** (the backend parses it; nothing else is sent, no telemetry):

  ```
  clikgate-<sdk>/<sdk version> (<runtime> <runtime version>; <os> <arch>)
  clikgate-node/1.0.0 (node 24.11.0; linux x64)
  clikgate-python/1.0.0 (python 3.12.4; windows x64)
  ```

  - `<runtime version>` has no leading `v`. For Java it is `java.version`; for .NET, `Environment.Version`.
  - **Sanitising (required by the backend parser):** `<sdk version>` and `<runtime version>` MUST match `^[0-9][0-9A-Za-z.+-]{0,39}$`. Replace any other character with `-` and truncate to 40 characters, so Java `1.8.0_402` becomes `1.8.0-402`. The backend keeps `sdk`, `sdk_version`, `runtime` and `runtime_version` (shown in Developers › SDKs and `GET /v1/developers/sdks`, with `latest_version`, `update_available` and `below_minimum`). A runtime version that fails the regex is silently stored as part of the runtime name.
  - The runtime token is the lowercase SDK token (`node`, `python`, `php`, `java`, `dotnet`, `go`), never `.NET` or `OpenJDK`.
  - `<os>` is lowercase: `linux`, `darwin`, `windows`, `freebsd`, … (Node `win32` becomes `windows`).
  - `<arch>` is normalised to `x64`, `arm64`, `x86` or `arm`. Anything else is passed through, lowercased, with spaces removed.
  - Regex the conformance judge enforces: `^clikgate-(node|python|php|java|dotnet|go)/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?) \(([a-z]+) ([0-9][0-9A-Za-z.+-]{0,39}); ([^ ]+) ([^)]+)\)( .*)?$`.
  - SDKs MAY append ` <framework>/<version>` after the closing parenthesis (for example ` express/5.3.0`), but only when the add-on knows it cheaply. The backend ignores anything after `)`.
- **JSON bodies:**
  - UTF-8.
  - **Unset optional fields are omitted, never sent as `null`.** An explicit `null` given by the caller in a raw `params` map (links, conversions, `api.*`) is sent as `null`, because PATCH uses it to clear a field.
  - Dates are sent as RFC 3339 UTC strings: `YYYY-MM-DDTHH:MM:SSZ`, with `.sss` only when the milliseconds are not zero. Strings given by the caller are passed through unchanged.
- **Paths:** path parameters are percent-encoded (RFC 3986 unreserved characters kept).
  - A path parameter that is exactly `.` or `..` is refused before anything is sent: `InvalidRequestError`, code `invalid_argument`. Percent-encoding keeps a dot, and an HTTP client or a proxy resolves such a segment to another endpoint. The shared request layer checks every segment of the path, so generated methods are covered too.
- **Header values:** a transport that writes header lines itself refuses a header name or value with a control character (CR, LF, NUL and the rest of `0x00`–`0x1F`, `0x7F`) instead of sending it.
- **Query values:** booleans become `true`/`false`, `null`/unset are omitted, arrays repeat the key, and dates use the format above.
- **Responses:**
  - A `2xx` with a JSON body is parsed and returned.
  - A `2xx` with an empty body returns an empty result (`null`/`None`).
  - Binary endpoints (`links.qr`) return bytes and the content type.
  - CSV endpoints (`customers.export`, `question_answers.export`, section 35) return the file's text, decoded as UTF-8.

## 5. Errors

Every error extends `ClikgateError`, which exposes `http_status` (int or null), `code` (string), `message`, `request_id` (string or null), `param` (string or null) and `type` (the envelope's type, or null for local errors). The raw error object is available as `body`/`raw` (Node `error.raw`).

The backend's error envelope:

```json
{"error": {"type": "invalid_request", "code": "invalid_value", "message": "…", "param": "value", "request_id": "req_…"}}
```

- `type` is one of `invalid_request`, `authentication`, `permission`, `not_found`, `conflict`, `rate_limited`, `idempotency` or `server`.
- Extra keys (`details`, `required_plan`, …) MAY be present and are kept in `raw`.
- `request_id` comes from the body, else from the `X-Request-Id` response header.

**Mapping.** Evaluate the rules top to bottom. The first rule that matches wins.

| # | Condition | Class (canonical) | `code` |
|---|---|---|---|
| 1 | could not connect / connection reset / DNS / TLS failure | `NetworkError` | `network_error` |
| 2 | the per-attempt timeout elapsed | `TimeoutError` | `timeout` |
| 3 | status 429 | `RateLimitError` (`retry_after`: seconds from `Retry-After`, else null) | body code, else `rate_limit_exceeded` |
| 4 | status ≥ 500 | `ServerError` | body code, else `http_<status>` |
| 5 | body `error.code` = `private_mode_field_rejected` | `PrivateModeFieldRejectedError` (`field` = `param`) | `private_mode_field_rejected` |
| 6 | status 401 | `AuthenticationError` | body code |
| 7 | status 403 | `PermissionError` | body code |
| 8 | status 404 | `NotFoundError` | body code |
| 9 | status 409 and (`type` = `idempotency` or code starts with `idempotency_`) | `IdempotencyError` | body code |
| 10 | status 409 and code = `link_locked` | `LinkLockedError` (extends `ConflictError`) | `link_locked` |
| 11 | status 409 | `ConflictError` | body code |
| 12 | any other status ≥ 400 (400, 410, 422, 428, …) | `InvalidRequestError` | body code, else `http_<status>` |
| 13 | status 1xx/3xx (redirects are never followed) | `ServerError` | `unexpected_status` |

- When an error body isn't JSON, or has no `error` object (a proxy's HTML 502, for example), the class still follows the status. `code` is then `http_<status>`, and `message` is `"HTTP <status>"` plus at most the first 200 characters of the body, with control characters stripped.
- **A goal refusal body**: a response with no `error` object whose body is a JSON object with `status: "refused"` and a non-empty string `reason` (`422 {"status": "refused", "reason": "unknown_goal", "counted": false, "goal_kind": null}`) takes `code` = that `reason`. The body is the `raw` object; `param` and `type` are null; `message` follows the rule above. The class still follows the status.

**Hierarchy:**

```
ClikgateError
├── ConfigurationError            (construction; code missing_api_key | invalid_api_key | invalid_option)
├── AuthenticationError           (401)
├── PermissionError               (403)
├── InvalidRequestError           (400/410/422/…, and local validation: http_status null)
│   └── PrivateModeFieldRejectedError   (local guard or server 422; `field`)
├── NotFoundError                 (404)
├── ConflictError                 (409)
│   └── LinkLockedError
├── IdempotencyError              (409 idempotency_*)
├── RateLimitError                (429; retry_after)
├── ServerError                   (5xx, unexpected status)
├── NetworkError
├── TimeoutError
├── SignatureVerificationError    (webhooks; code below)
└── MissingVariablesError         (messages.fill, section 40.4; code missing_variable; names)
```

- **Known codes with extra fields.** These come from the backend (checked 2026-10-26). SDKs MUST expose the extra fields as typed properties, and `null` when absent:

  | Code | Status → class | Extra fields (wire → Node) | Source |
  |---|---|---|---|
  | `test_destination_not_allowed` | 422 → `InvalidRequestError` | `allowed` (list: `clikgate_test_page`, `verified_site`, `local_address`, `verified_tunnel`) → `allowed`; `doc_url` → `docUrl` | backend |
  | `test_link_limit_reached` | 403 → `PermissionError` | `limit` → `limit` | backend |
  | `domain_mode_mismatch` | 422 → `InvalidRequestError` (param `domain`) | — | backend |
  | `plan_limit_reached` | 403 → `PermissionError` (`param` = the allowance key) | `required_plan` → `requiredPlan` | backend |
  | `plan_upgrade_required`, `feature_disabled` | 403 → `PermissionError` | `required_plan` → `requiredPlan` | feature gates such as exports and summaries |
  | `plan_feature_unavailable` | 403 → `PermissionError` | `required_plan` → `requiredPlan` (`starter`); `feature` (`payment_goals`) stays in `raw` | Payment goals, payment reports and `payments.confirm` need Starter or above |
  | `cli_scope` | 403 → `PermissionError` | — (a setup-command token was used; server SDKs need an API key) | backend |
  | `link_locked` | 409 → `LinkLockedError` (`param` = the first locked field) | — | backend |
  | `https_required` | 422 → `InvalidRequestError` (`param` = the URL field) | — (the organisation allows only `https://` destinations; live links) | backend |
  | `destination_not_allowlisted` | 422 → `InvalidRequestError` (`param` = the URL field) | — (the organisation requires its destination allowlist; live links) | backend |
  | `private_mode_field_rejected` | 422 → `PrivateModeFieldRejectedError` | `param` → `field` | backend |
  | `unknown_provider` | 422 → `InvalidRequestError` (param `provider`) | — (a well-formed provider the API doesn't know) | |
  | `value_required`, `invalid_value`, `code_not_supported` | 422 → `InvalidRequestError` (param `value` / `code`) | — (a Payment goal sent by the server needs a value above 0 and takes `click_id`, not `code`) | backend |
  | `payment_goal_needs_confirmation` | 422 → `InvalidRequestError` (param `provider` or `reference`) | `missing` (list) stays in `raw` | a Payment goal without `provider` or `reference`, from any sender (also `goals.send` and `conversions.create`) |
  | `unknown_goal` | 422 → `InvalidRequestError` (param `goal`, or null for a refusal body) | `status`, `reason`, `counted`, `goal_kind` stay in `raw` | "Allow unknown goal names" is off and no goal (or alias) has this name. Final: never retried (section 23.2) |
  | `goal_archived` | 422 → `InvalidRequestError` | — | the goal is archived and "Allow unknown goal names" is off (with the setting on it is a `received` result, never `410`) |
  | `code_taken` | 409 → `ConflictError` (param `code`) | `suggestions` (3 free codes) stays in `raw` for `referral_codes.create` / `update` | a referrer `code` or a custom referral code already used in the organisation (sections 28, 43) |
  | `custom_referral_codes_unavailable` | 403 → `PermissionError` | — | custom referral codes are not turned on for the organisation (section 43) |
  | `code_or_generate`, `invalid_owner`, `invalid_validity`, `invalid_platforms`, `invalid_countries`, `invalid_update` | 422 → `InvalidRequestError` | — | a custom referral code request the API refuses (section 43) |
  | `owner_code_limit`, `code_locked`, `partner_in_other_program`, `program_code_read_only` | 409 → `ConflictError` | — | custom referral code limits and locks (section 43) |
  | `daily_code_limit` | 429 → `RateLimitError` | — | the organisation made the most new custom referral codes for one day (section 43) |
  | `creator_rewards_automation_unavailable` | 403 → `PermissionError` | — | creator rewards automation is not turned on for the organisation (section 44) |
  | `live_mode_required` | 403 → `PermissionError` | — | a test key on a creator programme call that is live only: user links, statement adjustments and settings (section 44) |
  | `hold_extension_limit`, `test_mode_required` | 422 → `InvalidRequestError` | — | more than 90 extra hold days in all (param `days`); a test reward made with a live key (section 44) |
  | `clikgate_checks_flagged`, `earning_not_decidable`, `earning_approved_use_reverse`, `earning_not_approved_use_reject`, `earning_not_reversible`, `earning_not_holdable`, `earning_not_approved`, `reward_given`, `settled_use_adjustment` | 409 → `ConflictError` | — | Clikgate's own checks flagged or are holding the earning; it was rejected or reversed; approved (reverse it instead); not approved yet (reject it instead); already reversed; can't be held; a delivery call on an earning that isn't approved; a reward already confirmed as given; reversing after paid or given (section 44) |
  | `program_paused`, `program_archived` | 409 → `ConflictError` | — | a paused or archived referral programme takes no new referrers (section 28) |
  | `no_destination` | 409 → `ConflictError` | — | the organisation has neither a website nor an app, so a referral link has nowhere to send people (section 28) |
  | `default_program` | 409 → `ConflictError` (param `id`) | — | the organisation's default programme, or an app's default, can't be archived (section 28) |
  | `default_program_apps` | 409 → `ConflictError` | — | the default programme's apps follow the organisation's apps and can't be set |
  | `qualification_not_set` | 409 → `ConflictError` | — | a referral of a programme without a qualification rule can't be qualified by hand |
  | `owner_or_admin_required` | 403 → `PermissionError` | — | pausing, resuming, archiving, restoring or moving the default, by a dashboard member who isn't an Owner or Admin (API keys need `links:write`) |
  | `unknown_app` | 422 → `InvalidRequestError` (param `app_id`) | — | an `app_id` that isn't one of the organisation's apps, or isn't in the programme's apps |
  | `plan_required`, `customer_trail_unavailable`, `segments_unavailable` | 403 → `PermissionError` | — | the Customer Trail and segments need Growth or above and are turned on per organisation (section 34) |
  | `segment_limit_reached` | 403 → `PermissionError` | — | the plan's number of segments is used up (section 34) |
  | `customer_not_found` | 404 → `NotFoundError` | — | no customer with this customer ID (section 34); the message never contains the ID |
  | `private_mode` | 422 → `InvalidRequestError` | — | searching by customer ID in private mode (section 34) |
  | `attribute_not_allowed`, `too_many_attributes` | 422 → `InvalidRequestError` (param `attributes.<name>` / `attributes`) | — | a customer attribute that looks like personal data, or more than 50 (section 34) |
  | `personal_data_not_allowed` | 422 → `InvalidRequestError` | — | a segment rule's attribute value that looks like personal data (section 34) |
  | `segment_in_use` | 409 → `ConflictError` | — | a segment that another segment uses can't be deleted (section 34) |
  | `invalid_tag`, `tag_not_allowed` | 422 → `InvalidRequestError` | — | a malformed tag, or one that looks like a contact detail, in `customers.set_tags` or `filters.tag` (section 35) |
  | `no_tags`, `too_many_tags` | 422 → `InvalidRequestError` | — | `customers.set_tags` with nothing to add or remove, or more than 50 tags on the customer |
  | `invalid_columns` | 422 → `InvalidRequestError` (param `columns`) | — | an export column that isn't an `ExportColumn`, or one listed twice |
  | `manual_group_rules` | 422 → `InvalidRequestError` (param `rules`) | — | rules sent for a manual group (`segments.create` / `update`) |
  | `not_a_manual_group` | 409 → `ConflictError` | — | `segments.add_members` / `remove_members` on a rules segment |
  | `question_blocks_unavailable`, `tap_to_reveal_unavailable` | 403 → `PermissionError` | — | question blocks (or the Reveal block) are off for the organisation |
  | `invalid_cursor` | 422 → `InvalidRequestError` | — | a `starting_after` the API can't read (`question_answers.list_page`, `lookup_page`) |
  | `push_credentials_missing`, `validate_only_not_supported` | 400 → `InvalidRequestError` | — | turning on push sending without a usable push key; `validate_only` for an APNs test (section 39) |
  | `invalid_apns_key`, `topic_mismatch`, `invalid_service_account` | 422 → `InvalidRequestError` (param `p8`, `topic`, `service_account_json`) | — | a push key the API can't use (section 39); the message never contains the key |

  Node also exports the `KnownErrorCode` union of these codes, plus every local code in this section.
- `PrivateModeFieldRejectedError` exposes `field`, the field **name** only. Its message MUST NOT contain the rejected value, and SDKs MUST NOT log the value either.
- **Local validation** throws `InvalidRequestError` with `http_status` null. Codes:
  - `invalid_goal_key`: the key doesn't match `^[a-z][a-z0-9_]{1,39}$`.
  - `invalid_reference`: missing, empty, or more than 128 characters.
  - `invalid_value`: section 8.
  - `click_id_and_code`: both were given.
  - `batch_too_large`: more than 500 events.
  - `batch_empty`: no events.
  - `invalid_argument`: a required argument such as an id is empty.
  - `invalid_provider`: a `provider` (goals, section 9.1; `payments.confirm`, section 22.2) that isn't a provider key, `^[a-z][a-z0-9_]{1,29}$`.

  These use the **same codes as the backend**, so handling code works whether the check ran locally or on the server.
- **Who throws:**
  - Sync calls (`goals.send`, `links.*`, `api.*`, …) throw.
  - `goal()` **never throws**, in any mode. Its failures go to `logger` (`error` level) and `on_error`.
  - Constructors throw `ConfigurationError`.
- **Canonical class names for conformance:** `ClikgateError`, `ConfigurationError`, `AuthenticationError`, `PermissionError`, `InvalidRequestError`, `PrivateModeFieldRejectedError`, `NotFoundError`, `ConflictError`, `LinkLockedError`, `IdempotencyError`, `RateLimitError`, `ServerError`, `NetworkError`, `TimeoutError`, `SignatureVerificationError`, `MissingVariablesError` (section 40.4).

## 6. Retries and backoff

- **Retryable:**
  - `NetworkError`.
  - `TimeoutError`.
  - HTTP `429`, `500`, `502`, `503` and `504`.
  - **Nothing else.** That includes no other 4xx, `409 idempotency_request_in_progress` and `501`.
- **Attempts:** at most `1 + max_retries`. Every retry of one logical call reuses the **same** `Idempotency-Key` and the same body bytes.
- **Delay before retry `n`** (n = 0 for the first retry):
  - Backoff is **full jitter**: `delay_ms = floor(random() * min(20000, 500 * 2^n))`, with `random()` in `[0, 1)`. With `random() = 0.5` the delays are 250, 500, 1000, 2000, 4000, 8000, 10000, 10000, …
  - If a 429 or 503 response carries **`Retry-After`** (delta-seconds, or an HTTP-date measured against the SDK clock), `delay_ms = retry_after_seconds * 1000` exactly, with no jitter. If that is **more than 60 s**, the SDK does not retry and throws the `RateLimitError`/`ServerError` at once (with `retry_after`). An unparseable `Retry-After` is ignored, and backoff is used instead.
- **Exhaustion:** when retries are used up, the error of the **last** attempt is thrown.
- **Sleeping:** sleeping MUST use the injectable sleep (section 18). Async SDKs MUST NOT block a thread.
- **No retry for the config request:** `GET /v1/server-sdk/config` is a single attempt (section 12).

## 7. Idempotency keys

| Call | `Idempotency-Key` |
|---|---|
| `goals.send`, and each single goal sent by `goal()` in sync mode | a random UUID v4 per call, reused across its retries (never a hash of the reference) |
| `goals.send_batch` and background batches | a random UUID v4 per batch request, reused across its retries |
| `goals.reverse`, `conversions.*`, `links.create`, `links.update`, every other POST/PATCH (including `api.*`) | a random UUID v4 per logical call, reused across its retries |
| GET, DELETE | none |

- Every POST/PATCH method takes an optional `idempotency_key` request option, which overrides the default.
  - The key must match `^[\x21-\x7E]{1,255}$`: 1 to 255 visible ASCII characters, with no space, line break or other control character. Any other key is refused before anything is sent: `InvalidRequestError`, code `invalid_argument`, param `idempotency_key`. Every SDK checks this itself, in the shared request layer, whatever its HTTP library does with such a header.
  - Build a key from your own values (an order ID, a job ID). When part of it comes from a request, check that part first.
- **Why goal keys are random (since 1.1.0):** the backend dedupes goal events by `(organization, goal, reference_hash)` itself, in every mode, so a resend after a crash, with a new key, returns `200` with the stored event and is never counted twice. A Payment goal sent by the server (section 23) is deduplicated by `(provider, reference)` the same way. The key only makes the retries of one call safe. Versions before 1.1.0 (never released) sent `sha256_hex(goal + ":" + reference)`; no SDK computes that key any more.
- **Same goal and reference, different body:** the backend returns the stored event (`200`); a goal can't be "corrected" by resending. Use `goals.reverse`. Batch items say the same with `status: 200` on the item.
- **Reversals use random keys** because two identical partial refunds are legitimate.
- **Backend behaviour**:
  - The same key with the same request replays the stored response, with `Idempotent-Replayed: true`.
  - The same key with a different request is `409 idempotency_key_reused` (`IdempotencyError`, not retried).
  - 4xx answers are stored too, so a retry gets the same answer; 5xx responses are not stored.
  - While the first request still runs, the backend answers `409 idempotency_request_in_progress`. That is not retried; for goals it is safe to resend later.

## 8. Money

`value` is always in **normal units** (₦2,000,000 is `2000000`, never kobo) and is always sent on the wire as a **JSON string** holding a plain decimal: `"2000000"`, `"1500.50"`.

**Accepted input types:**

| Language | Accepted | Refused |
|---|---|---|
| Node | `string`, `number`, `bigint` | anything else: `InvalidRequestError invalid_value` |
| Python | `Decimal`, `int`, `str` | `float`: `TypeError`; `bool`: `TypeError` |
| PHP | `string`, `int` | `float`: `InvalidArgumentException` under `declare(strict_types=1)`, otherwise an `inexact_number` warning and conversion as Node does |
| Java | `BigDecimal`, `long` (and `int`) | `double` / `float` overloads do not exist |
| .NET | `decimal` | `double` / `float` overloads do not exist |

**Conversion to the wire string:**

- **String:**
  - Leading and trailing whitespace is trimmed.
  - It MUST match `^[0-9]+(\.[0-9]+)?$`, otherwise `InvalidRequestError invalid_value`. Signs, exponents, thousands separators and a lone `.` are all refused.
  - It is sent as given after trimming. Trailing zeros (`"1500.50"`) and leading zeros are kept, and the server validates digits and the currency exponent.
- **Integer** (`int`, `long`, `bigint`, a safe-integer `number`): sent as its base-10 digits. A negative value raises `invalid_value`.
- **Decimal** (Python `Decimal`, Java `BigDecimal`, .NET `decimal`): sent in plain notation, never exponent notation. Python uses `format(d, "f")`, Java `toPlainString()`, and .NET `ToString(CultureInfo.InvariantCulture)`. The scale is kept, so `Decimal("1500.50")` becomes `"1500.50"`. Negative values, NaN and infinity raise `invalid_value`.
- **Node `number`:**
  - NaN, ±Infinity and negative numbers raise `invalid_value`.
  - A safe integer (`Number.isSafeInteger`) is sent as `String(n)`.
  - An integer above `2^53 - 1` is sent as `BigInt(n).toString()` with an `inexact_number` warning.
  - A non-integer is sent as the shortest round-trip decimal (`String(n)`; when that uses exponent notation, plain notation via `toFixed(20)` with the trailing zeros stripped), and an **`inexact_number` warning** is logged once per call: "pass a decimal string, like '1500.50', for exact values".
- **Absent value:** a `null`/absent value is omitted from the body.
- **Formatter:** each SDK exposes the formatter publicly as `format_value(value) -> string` (Node `formatValue`) so applications and the conformance runner can use it.

**Responses:** they carry `value` as a decimal string (or `null`), and also `value_minor` (and `reversed_value_minor`), the same amount as an integer in the currency's minor units (or `null`). SDKs MUST NOT convert `value` to a float, and pass both fields through. Node and Python return the string. Java and .NET MAY expose `BigDecimal` / `decimal` getters next to the raw string.

## 9. Goals and sending modes

### 9.1 Goal options

| Canonical (wire) | Node | Type | Notes |
|---|---|---|---|
| `goal` | first argument `key` | string | `^[a-z][a-z0-9_]{1,39}$` |
| `reference` | `reference` | string, 1–128 | **required** |
| `click_id` | `clickId` | string | |
| `code` | `code` | string | offline or creator code; not together with `click_id` |
| `value` | `value` | money (section 8) | |
| `currency` | `currency` | ISO 4217 string | only sent when given |
| `provider` | `provider` | `Provider` (section 23) or a provider-key string | the gateway of a payment; `^[a-z][a-z0-9_]{1,29}$` locally (`invalid_provider`), the API checks the value (`422 unknown_provider`). A string lets you name a gateway added after your SDK release |
| `is_first` | `isFirst` | boolean | |
| `occurred_at` | `occurredAt` | datetime or RFC 3339 string | |
| `metadata` | `metadata` | object ≤ 8 KB | refused in private mode |
| `kept_by` | `keptBy` | `server_cookie\|script_cookie\|form\|payment_metadata\|unknown` | how the click ID was kept (`click_ids.context`, 13.1); unknown values are a local `invalid_request` |
| `browser_engine` | `browserEngine` | `webkit_ios\|safari_mac\|chromium\|gecko\|other` | from `click_ids.context` |
| `platform` | `platform` | `ios\|android\|macos\|windows\|linux\|other` | from `click_ids.context` |
| `consent` | `consent` | object | the four-purpose consent object; allowed in private mode (no identity in it) |
| `hashed_email`, `hashed_phone_e164`, `hashed_phone_digits` | `hashedEmail`, `hashedPhoneE164`, `hashedPhoneDigits` | 64 lowercase hex | your own SHA-256 hashes for ad network matching (section 25); `hash_for_ads` makes them; other values are a local `invalid_hashed_identifier` |
| (any) | `extra` | map | additional wire fields, merged last, for forward compatibility; subject to the private-mode guard |

- **Order of checks before anything is sent:**
  1. Local validation (section 5), including money formatting (section 8).
  2. Config-based warnings (section 12.3).
  3. The private-mode guard (section 12).

  In background mode step 1 runs inside `goal()`, and steps 2 and 3 run in the sender (9.3).

### 9.2 Methods

| Canonical | HTTP | Returns |
|---|---|---|
| `goal(key, options)` | depends on `send_mode` | nothing (void); never throws |
| `goals.send(key, options)` | `POST /v1/goals/events` | the `goal_event` object: `status` (`GoalStatus`: `counted`, `waiting`, `refused`), `reason`, `goal_kind`, `counted`, `value_ignored`, `event_status`, `attributed_to`, `first_for_click`, `payment`, … (section 23). Status `201` (new) and `200` (already received) both succeed; `waiting` and `refused` are results, not errors |
| `goals.send_batch(events)` | `POST /v1/goals/events/batch` with `{"events": [...]}` | the response `{"object": "list", "data": [{index, ok, status, goal_event \| error}]}`; per-item failures are **not** thrown |
| `goals.reverse(key, reference, {value?, reason?})` | `POST /v1/goals/events/reverse` with `{goal, reference, value?, reason?}` | the `goal_event` |
| `flush(timeout = 10 s)` | | waits until everything queued **or in flight** at call time has been attempted (sent, failed or re-queued); returns whether it finished before the timeout. Never throws |
| `close(timeout = 10 s)` | | stops timers and hooks, then flushes. Later `goal()` calls are refused with an `InvalidRequestError client_closed` passed to `on_error` |

- **Batch events** use the same options as `goals.send`, with the key in a `goal` field (Node: `{ goal: 'order_paid', reference, … }`).
- **Batch checks:** each event is validated and guarded before the request. The first failing event throws (with `index` set on the error), and nothing is sent.

### 9.3 Sending modes

- **`background`** (default in Node, Python, Java, .NET and Go):
  - **Enqueueing:** `goal()` validates, then appends the event to an in-memory FIFO queue, and returns.
  - **When the queue is full** (`max_queue_size`), the **oldest** event is dropped. The SDK warns `queue_full_dropped`, and `on_error` gets `InvalidRequestError queue_full` for the dropped event.
    In Go, `Goal` also returns that same `queue_full` error (the failure of the dropped event, as `on_error` gets it). Don't retry Goal on queue_full. The goal you passed is already queued; an older one was dropped.
    An accidental retry is still safe: Clikgate counts a goal once per organisation, goal and reference (section 7), so sending the same `reference` again never counts it twice.
  - **The sender** sends `POST /v1/goals/events/batch` when the queue reaches `batch_size`, when the `flush_interval` timer fires, on `flush()` and on shutdown. **At most one batch request is in flight per client**, so requests leave in queue order.
  - **The guard and config checks** (section 12) run in the sender, **before** each batch is built, so `privateMode: auto` can fetch config without blocking `goal()`. An event refused by the guard is dropped and passed to `on_error`; the rest of the batch goes on.
  - **Batch results:**
    - Items with `ok: false` go to `on_error`, mapped through section 5 using the item's `status` and `error`.
    - Items are never retried on their own.
    - `200` duplicates are success.
  - **Whole-batch failure after the retries in section 6:**
    - Retryable failures (network, timeout, 429, 5xx): the events are **re-queued at the front** and tried again on the next timer or flush. Each event counts its failed rounds; after **3 failed rounds** it is dropped and passed to `on_error`.
    - Non-retryable failures (401, 403, 400/422 for the whole request): the events are dropped and passed to `on_error` at once.
  - **Timers** MUST NOT keep the process alive (Node `unref()`, daemon threads, …).
- **`sync`:** `goal()` sends one `POST /v1/goals/events` per call, with a random key reused across that call's retries. Node and Python start the request without waiting (the promise or task is tracked, so `flush()` waits for it). PHP blocks. Failures go to `on_error`; `goal()` still never throws.
- **PHP `after_response`:** events are collected and sent after `fastcgi_finish_request()` when it exists, else at shutdown (`register_shutdown_function`). Laravel MAY send through a queued job (`CLIKGATE_QUEUE=redis`).
- **Serverless:** the docs say to `await clikgate.flush()` before returning, or to use `send_mode: sync` with `goals.send`.

### 9.4 Shutdown hooks (`shutdown_hooks: true`)

| Language | Hook |
|---|---|
| Node | `process.on('beforeExit')` (flush when the queue isn't empty), and `SIGTERM`/`SIGINT`. On a signal: flush with a 5 s timeout, remove the SDK's listener, and if no other listener remains, re-raise the signal (`process.kill(process.pid, signal)`) so the default exit still happens. One process-wide registry for all clients, so no `MaxListeners` warnings |
| Python | `atexit` |
| Java | `Runtime.addShutdownHook`; Spring `SmartLifecycle` / `DisposableBean` |
| .NET | `IHostedService.StopAsync` with ASP.NET Core; `DisposeAsync` / `Dispose` |
| PHP | `register_shutdown_function` (for `after_response`) |
| Go | none: Go has no exit hooks. The docs say to call `client.Close(ctx)` when the program stops and `client.Flush(ctx)` before a serverless function returns |

### 9.5 `on_error(error, context)`

- **`context` fields:**
  - `operation` is `goal`, `goals.batch` or `config`.
  - `events` is a list of `{goal, reference}`. In private mode the reference is replaced by `"[redacted]"`.
  - `dropped` is a boolean.
- **The callback MUST NOT** receive event values, metadata or consent.

## 10. Conversions (older API)

| Canonical | HTTP |
|---|---|
| `conversions.create(params)` | `POST /v1/conversions` (`params`: wire fields, e.g. `external_id`, `click_id`, `type`, `amount_minor`, `value`, `currency`, `goal`, `metadata`, …) |
| `conversions.reverse(id, params?)` | `POST /v1/conversions/{id}/reverse` (`amount_minor?`, `reason?`, `external_id?`) |

- **Money:** a `value` in `params` is formatted by section 8.
- **The private-mode guard** applies (section 12). Its allow-list for conversions also contains `external_id`.
- **Payment goals:** with `goal` set to a Payment goal, `conversions.create` is the same
  call as a server Payment goal (section 23): `provider` (a `Provider`, also accepted in `params`) and the payment
  reference (`external_id` or `reference`) are required. The answer is then the **goal event** (`object:
  "goal_event"`) instead of the conversion: the result is `Conversion | GoalEvent`, told apart by `object` (Node and
  Python type it as the union; PHP returns the array; Java `Conversion.isGoalEvent()` / `asGoalEvent()`, .NET
  `Conversion.IsGoalEvent` / `AsGoalEvent()`). Enum values in `params` (`Provider.PAYSTACK`) are sent as their wire
  strings. Conformance `conversions.create.payment_goal*`.
- **Reversal guard:** for `conversions.reverse` and `goals.reverse` the allow-list is `goal`, `reference`, `value`, `external_id`, `amount_minor`. So `reason` (free text) is refused in private mode, as the backend does.
- **`amount_minor` on `conversions.create`** is not on the allow-list, so it is refused in private mode, matching the backend (send `value` instead).

## 11. Links, clicks and pagination

| Canonical | HTTP | Returns |
|---|---|---|
| `links.create(params)` | `POST /v1/links` | the `link` (includes `warnings: [{code, message, param?}]`, e.g. `no_preview`) |
| `links.get(id)` | `GET /v1/links/{id}` | the `link` |
| `links.update(id, params)` | `PATCH /v1/links/{id}` | a **`LinkUpdateResult`** (below) |
| `links.list(params?)` | `GET /v1/links` | an auto-paginating iterator of `link` objects |
| `links.list_page(params?)` | `GET /v1/links` | one page `{object: "list", data, has_more, next_cursor}` |
| `links.qr(id, {format?, size?, margin?, dark?, light?})` | `GET /v1/links/{id}/qr` | `{content_type, data (bytes)}` |
| `clicks.get(click_id)` | `GET /v1/clicks/{id}` | the `click` |

- **Link fields the SDK relies on:**
  - `warnings[]`.
  - `domain_badge`: `"premium"` on `ciz.to` links, else `null`.
  - `locked`, `locked_by`, `locked_at`. Locking is `POST /v1/links/{id}/lock` (`links:write`, generated `api.links.*`); unlocking needs `org:manage`.
- **Test links** (test-mode keys only):
  - The destination may be a full URL or the shorthand `clikgate-test:<inspect|checkout|app-open|store>`. The SDK sends it unchanged and never validates destinations locally.
  - The domain is always `dev.ciz.to`. A live domain gives `422 domain_mode_mismatch`.
  - `expires_at` is capped by the server at 30 days after creation. The SDK sends what the caller gives and returns what the server stores.
  - The errors are in the table in section 5.
- **`LinkUpdateResult`:**

  ```json
  {"applied": true,  "link": { … }, "change_request": null, "warnings": [ … ]}
  {"applied": false, "link": null,  "change_request": { … }, "warnings": []}
  ```

  - `200`: `applied: true`, `link` is the body, and `warnings` is `link.warnings` (or `[]`).
  - `202` (two-person approval): `applied: false`, and `change_request` is the body:

    ```json
    {"object": "link_change_request", "id": "lcr_…", "link_id": "lnk_…", "status": "pending", "from_url": "https://old", "to_url": "https://new",
     "requested_by": "…", "requested_by_type": "api_key", "decided_by": null, "decided_at": null, "decision_note": null,
     "expires_at": "…", "created_at": "…", "livemode": true}
    ```

    This is the backend's `LinkChangeRequestInfoResponse`. `status` is `pending`, `approved`, `rejected` or `expired`. Approving or rejecting needs a dashboard user (`403 approval_requires_user` for API keys; the generated `api.linkChangeRequests.*` calls exist but answer that for keys).

  - `409 link_locked`: throws `LinkLockedError`, which is never retried. Unlocking needs `org:manage` in the dashboard.
- **Pagination:**
  - The backend uses cursors: `limit` (1–100, default 25), `starting_after`, `ending_before`. The response has `has_more` and `next_cursor`.
  - The iterator requests the next page with `starting_after = next_cursor` and keeps the caller's other params.
  - It stops when `has_more` is false or `next_cursor` is null.
  - Pages are fetched lazily, one request at a time.
  - Node: `for await (const link of clikgate.links.list({ limit: 100 }))`. Python: `for link in clikgate.links.list()`. Java: `Iterable<Link>`. .NET: `IAsyncEnumerable<Link>`.

## 12. Server SDK config and the private-mode guard

### 12.1 Config

`GET /v1/server-sdk/config` (any valid API key):

```json
{"mode": "live", "organization_id": "org_…", "private_mode": false, "click_id_param": "cgid",
 "goals": [{"key": "account_opened", "value_mode": "optional", "default_currency": "NGN"}],
 "minimum_sdk_versions": {"node": "1.0.0", "python": "1.0.0", "php": "1.0.0", "java": "1.0.0", "dotnet": "1.0.0"}}
```

- **When it is fetched:** only when `private_mode` is `auto`, lazily, before the first goal, goal batch, reversal or conversion is sent, or when the application calls `config()` (Node `clikgate.config()`).
- **Caching:** it is cached for **10 minutes** from the SDK clock. Concurrent callers share one in-flight request.
- **Single attempt:** no retries, with a timeout of `min(timeout, 5 s)`.
- **Failure** (network, timeout, any non-2xx including 404 from an older backend, or an unparseable body):
  - The guard is **on** (fail closed).
  - The SDK warns `config_unavailable` once per failure.
  - It tries again after **60 s** (negative cache).
  - The goal itself is still sent if it passes the guard.
- **What it is used for:**
  - The guard (12.2).
  - `click_id_param` (section 13), when the option isn't set.
  - Goal warnings (12.3).
  - The version check: if `minimum_sdk_versions.<sdk>` is greater than the SDK version (semver), the SDK warns `sdk_below_minimum_version` once per client.

### 12.2 The guard

The guard is **on** when `private_mode` is `true`, when it is `auto` and config says `"private_mode": true`, or when it is `auto` and config is unavailable. It is **off** when `private_mode` is `false` (the server still enforces).

When on, before the HTTP layer sees anything, the SDK checks every wire field of the payload whose value is not null:

| Payload | Allowed wire fields |
|---|---|
| goal event (`goals.send`, `goal()`, batch items) | `goal`, `click_id`, `code`, `reference`, `value`, `currency`, `is_first`, `occurred_at`, `consent` (the four-purpose consent object), `provider`, `kept_by`, `browser_engine`, `platform` (13.1), `label`, `hashed_email`, `hashed_phone_e164`, `hashed_phone_digits` (section 25) |
| conversion (`conversions.create`) | the above + `external_id` |
| reversal (`goals.reverse`, `conversions.reverse`) | `goal`, `reference`, `value`, `external_id`, `amount_minor` |

- **Source of truth:** these lists match the backend's private-mode field lists for goals, conversions and
  confirmations, re-checked 2026-10-28. The reversal list is stricter than the backend's on purpose (free-text
  `reason` stays local).
- **A refused field** raises `PrivateModeFieldRejectedError` with `field` = the first refused wire field, in this order: `metadata`, `consent`, then the others in alphabetical order. Nothing is sent. For batches, the error has `index`.
- **`goal()`** passes the error to `on_error`.
- **References in logs:** while the guard is on, references are written as `[redacted]` in every SDK log line and `on_error` context.
- **Tests** MUST assert that nothing refused reaches the transport. The conformance cases check that no request is made.

### 12.3 Goal warnings (warn-only, `auto` mode with config loaded)

| Warning code | When |
|---|---|
| `unknown_goal` | the key isn't in `config.goals` |
| `value_not_allowed` | a value was given and the goal's `value_mode` is `none` |
| `value_required` | there is no value and `value_mode` is `required` |

- **Once only:** each (code, goal key) pair is warned once per client.
- **The event is still sent.** The server is the source of truth, and config can be up to 10 minutes old. With "Allow unknown goal names" off the server may then refuse it (`422 unknown_goal`, section 23.2): the warning never blocks, and the SDK never remembers the setting.

## 13. Click IDs

- **Valid ID:** `^clk_[0-9A-Z]{26}$` (prefixed ULID, Crockford base32, uppercase).
- **Parameter:** `param` is `click_id_param`, from the option, else the loaded config, else `cgid`.
- **Cookie name:** `_cg_<param>`, the same first-party cookie the web script writes.

| Canonical | Behaviour |
|---|---|
| `click_ids.is_valid(id)` | regex test; non-strings are false |
| `click_ids.from_request(request)` | 1. the query parameter `param` (the first occurrence whose value is valid); 2. the cookie `_cg_<param>` (cookie value URL-decoded); 3. the header `Clikgate-Click-Id` (case-insensitive, trimmed). The first **valid** value wins; invalid values are skipped. Returns the ID or null |
| `click_ids.cookie_header(id, {days = 30, secure = true, domain?})` | the `Set-Cookie` value, attribute order exact: `_cg_<param>=<id>; Path=/; Max-Age=<days*86400>[; Domain=<domain>]; SameSite=Lax[; Secure]`. **Not** `HttpOnly`, because the web script reads it. An invalid ID raises `InvalidRequestError invalid_click_id` |
| `click_ids.persist(response, id, options)` | appends that header to the framework's response, **keeping** existing `Set-Cookie` headers, then the marker `_cg_kept=s` with the same `Path`, `Max-Age`, `Domain`, `SameSite` and `Secure` (so the web script reports `kept_by: server_cookie`). If `secure` isn't given, it is true when the request is HTTPS (TLS socket, or `X-Forwarded-Proto: https`), and true when unknown |
| `click_ids.keep_route(options)` | the `/cg/keep` handler (13.1) |
| `click_ids.from_payment_metadata(payload)` | below |

**`from_payment_metadata(payload)`** matching the backend:

1. If `payload` is a string, parse it as JSON. If that fails, return null.
2. Candidates, in order: `payload`, then `payload.data` (Paystack and Flutterwave webhook envelopes), when it is an object.
3. For each candidate, the containers in order are: the candidate itself, then `metadata`, `meta`, `meta_data`, `note_attributes`, `attributes`, `custom_attributes`, `customAttributes`.
   - An object container is used as is.
   - A string container is parsed as JSON.
   - A list container of `{name | key | variable_name | display_name, value}` items becomes a map.
4. In each container, check the keys `cg_click_id`, `cgid`, `clikgate_click_id` in that order. Then, if the container has a `custom_fields` list, check it the same way (Paystack).
5. The first value that is a string and `is_valid` wins. Otherwise return null.

**Framework neutrality:** `from_request` and `persist` accept the language's common request and response types. The conformance cases describe a request as `{url, headers}` and the runner builds the native object.

### 13.1 `/cg/keep`

The web script's optional `data-server-endpoint="/cg/keep"` makes one `POST` to the business's **own** server (the
host that serves the page) when a click ID arrives in the page URL, so the server sets the cookie. Safari, and every
browser on iPhone, keeps a click ID saved by a script for up to 7 days (sometimes less). When your server saves it,
it lasts as long as you choose, up to the browser's limit.

`click_ids.keep_route({days = 30, secure = true, domain?})` returns the framework's handler (Node: a Fetch handler
`(Request) => Response` plus `.express` / `.node` adapters; Python: a WSGI/ASGI-neutral `handle_keep(method, headers,
body)` plus Django view / Flask view / Starlette endpoint; PHP: PSR-15 handler and a Laravel route macro; Java: a
servlet and a Spring controller in the starter; .NET: `app.MapClikgateKeep("/cg/keep")`; Go: the `http.Handler` from
`client.ClickIDs.KeepHandler(opts)`). Every adapter calls one
core function that implements exactly:

1. **Method:** anything but `POST` → `405` with `Allow: POST`. The query string is never read.
2. **Same site:** `Sec-Fetch-Site` (case-insensitive name) present → it must be `same-origin`, else `403`. Absent →
   an `Origin` header must be present and equal `<scheme>://<host>` where host is the request's `Host` (or the first
   `X-Forwarded-Host` value), compared case-insensitively including the port; scheme `https` or `http`; otherwise
   (`null`, missing, other host or port) `403`.
3. **Body:** at most 1024 bytes of JSON object `{"click_id": "...", "page_click_id": "...", "attribution": "allowed"}`
   (other keys ignored). Not JSON, not an object, too large, either value not a string matching `^clk_[0-9A-Z]{26}$`,
   the two not equal → `400`. `attribution` is the script's consent statement (13.2): the web script sends
   `"allowed"` only when the visitor allowed attribution, or the organisation's consent mode doesn't require consent
   for the visitor's region. Present with any other value (`"denied"`, `true`, …) → `400`. **Absent** (a web script
   from before 13.2) means consent unknown: the edge rule of 13.2 decides on this request's own headers (the
   `_cg_ok=1` cookie, else the country headers). Allowed → the two cookies of before (no `_cg_ok`); not allowed →
   `400`, nothing set.
4. **Cookies:** the name is `_cg_<click_id_param>` from configuration (option, else loaded config, else `cgid`),
   **never** from the request. With the statement, three `Set-Cookie` headers in this order (without it, the first
   two):
   `_cg_<param>=<id>; Path=/; Max-Age=<days*86400>[; Domain=<domain>]; SameSite=Lax[; Secure]`,
   `_cg_kept=s; Path=/; Max-Age=<days*86400>[; Domain=<domain>]; SameSite=Lax[; Secure]` and the consent marker
   `_cg_ok=1` with the same attributes (13.2). Not `HttpOnly` (the web script reads them). `secure` defaults to
   **true** here (not auto-detected).
5. **Response:** `204` with an empty body. Every response (204, 400, 403, 405) carries `Cache-Control: no-store,
   private`, an empty body, no `Location`; never a redirect; the input is never echoed or logged.

`days` must be 1–400 (browsers cap cookie lifetimes at 400 days); otherwise construction throws `InvalidRequestError
invalid_argument`. Conformance: `conformance/cases/click_ids.json`, ids `click_ids.keep.*`.

### 13.2 Consent before the click-ID cookie

The rule: a website visit without consent never gets credit for a sale. A click ID kept in a cookie is a visitor
tracked across visits, so the SDK uses the `_cg_<param>` cookie (reads it, or writes it from an add-on) only when
the visitor allowed attribution or doesn't need to. The query parameter (this request only, nothing stored) and the
`Clikgate-Click-Id` header (sent by the page, where the web script already applied consent) are not affected.

- **The marker `_cg_ok=1`.** The web script writes it next to the click-ID cookie whenever it keeps a click ID with
  attribution allowed (granted, or not required for the visitor's region under the organisation's consent mode),
  and deletes both when attribution is withdrawn. `/cg/keep` (13.1) and `persist` with `consent: true` write it too.
- **The `consent` option** (an addition: no existing signature changes). `from_request(request, {consent})`,
  `context(request, {consent})` and `persist(response, id, {consent})` take an optional boolean; every add-on
  (section 17) takes an optional `consent` that is a boolean or a function of the request returning a boolean (Node
  `(req) => boolean`, Python `Callable[[request], bool]`, PHP `callable(ServerRequestInterface|Request): bool`, Java
  `Predicate<HttpServletRequest>`, .NET `Func<HttpContext, bool>`, Go `func(*http.Request) bool`).
  - `true`: the cookie may be used. `persist` and add-ons also write `_cg_ok=1` (same attributes as the click ID).
  - `false`: the cookie is never read (`from_request` goes on to the header) and never written (`persist` writes
    nothing and answers false where the language returns a value).
- **Without the option: the edge rule.** The cookie may be used when the request carries `_cg_ok=1`, or when the
  visitor's country is unknown or outside the default consent regions (the EEA, the UK and Switzerland). The country
  is the first of the headers `CF-IPCountry`, `CloudFront-Viewer-Country`, `X-Vercel-IP-Country` (names in any case)
  whose trimmed value is two letters; `XX` and `T1` are unknown. The default consent regions are `AT BE BG HR CY CZ
  DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB CH` (case-insensitive). So a visitor in
  Germany is used only with the marker; a visitor in Nigeria, or behind a server that adds no country header, is
  used as before. `persist` called directly without the option keeps writing as before (the application chose to
  keep the click ID); it adds no marker.
- **Organisations with another consent mode** (`required_everywhere`, other regions) or their own consent banner on
  the server pass `consent` (for example from their consent cookie). Clikgate also checks consent on its side: a
  goal or conversion whose `consent` doesn't allow `attribution` is never credited to its click.
- Conformance: `conformance/cases/click_ids.json`, ids `click_ids.consent.*`; the runner passes `consent` from the
  step's `args.consent` when present.

**Visitor context for goals:** goals the business's server sends MAY carry `kept_by`
(`server_cookie|script_cookie|form|payment_metadata|unknown`), `browser_engine`
(`webkit_ios|safari_mac|chromium|gecko|other`) and `platform` (`ios|android|macos|windows|linux|other`). The
`click_ids.context(request)` helper returns `{click_id, kept_by, browser_engine, platform}` for a goal's options:
`kept_by` is `server_cookie` when the click ID came from the cookie and the `_cg_kept=s` marker is present,
`script_cookie` when it came from the cookie without the marker, `form` when it came from a form field or the
`Clikgate-Click-Id` header, and absent otherwise; the engine and platform are parsed from the request's
`User-Agent` in the SDK (the User-Agent itself is never sent). These three fields are on the private-mode allow-list
(coarse, nothing personal).

| `User-Agent` contains (checked in order) | `browser_engine` |
|---|---|
| `iPhone`, `iPad` or `iPod` | `webkit_ios` (every iPhone browser, including `CriOS`, `FxiOS`, `EdgiOS`) |
| `Firefox/` | `gecko` |
| `Chrome/`, `Chromium/`, `Edg/`, `OPR/`, `SamsungBrowser/` | `chromium` |
| `Macintosh` and `Safari/` and `Version/` | `safari_mac` |
| anything else | `other` |

| `User-Agent` contains (in order) | `platform` |
|---|---|
| `iPhone`, `iPad`, `iPod` | `ios` |
| `Android` | `android` |
| `Macintosh` or `Mac OS X` | `macos` |
| `Windows` | `windows` |
| `Linux` or `X11` | `linux` |
| else | `other` |

## 14. Webhook verification

The header:

```
Clikgate-Signature: t=<unix seconds>,v1=<hex>[,v1=<hex>]
hex = lowercase hex HMAC-SHA256(key = UTF-8 bytes of the whole secret including "whsec_", message = "<t>." + raw body bytes)
```

| Canonical | Behaviour |
|---|---|
| `webhooks.verify(raw_body, signature_header, secret, {tolerance = 300, now?})` | returns the parsed event (`{id, object: "event", type, api_version, created_at, organization_id, livemode, data}`) or throws `SignatureVerificationError` |
| `webhooks.verify_any(raw_body, signature_header, secrets[], {tolerance = 300, now?})` | the same; succeeds if **any** secret matches any `v1` (used during your own secret rotation) |

**Algorithm:**

1. `raw_body` MUST be the exact bytes received: a string (encoded as UTF-8) or a byte buffer. A parsed object is refused with `invalid_payload`, because re-serialising changes the bytes.
2. If the header is missing or empty: `missing_signature`.
3. Split on `,`, trim each part, then split each part at the first `=`.
   - `t` is the timestamp: decimal digits only, else `malformed_signature`.
   - Every `v1` value is a candidate.
   - Other schemes (`v0`, …) are ignored.
   - No `t`, or no `v1`: `malformed_signature`.
4. If `tolerance > 0` and `|now - t| > tolerance`: `timestamp_outside_tolerance`. This applies in both directions. `now` defaults to the SDK clock in seconds.
5. Compute the expected hex for each secret. Compare it with each candidate using a **constant-time** comparison over equal-length values. A different length is a mismatch, not an error. No match: `no_matching_signature`.
6. Parse the body as JSON. If that fails, or it isn't an object: `invalid_payload`.

- **Error messages** never include the secret, the expected signature or the body.
- **No API key or client is needed.** Each SDK MUST offer verification without constructing a client (Node: `import { webhooks } from '@clikgate/node'`), as well as `client.webhooks`.
- `tolerance = 0` disables the time check. It is for tests only, and the docs say so.

## 15. Logging and warnings

- **Signature:** every warning is logged at `warn` level with a stable code, `logger.warn(message, {code, ...context})`. Python passes `extra={"clikgate_code": code}`; Java uses an SLF4J marker or MDC key `clikgate_code`; .NET uses an `EventId` name. Conformance runners capture the codes.
- **Warning codes:** `inexact_number`, `unknown_goal`, `value_not_allowed`, `value_required`, `config_unavailable`, `sdk_below_minimum_version`, `queue_full_dropped`, and those of section 40.8.
- **Debug lines:** a goal refused with `unknown_goal` (section 23.2) logs ``Goal `{name}` isn't set up in Clikgate`` at **debug** level, code `unknown_goal`, so it shows only when debug logging is on: Node, a `logger` with a `debug` method; Python, the `clikgate` logger enabled for `DEBUG`; PHP, the PSR-3 logger's `debug()`; Java, SLF4J debug or java.util.logging `FINE` (`ClikgateLogger.debug`, a default method that does nothing, so existing loggers keep compiling); .NET, `ClikgateLogLevel.Debug`. The goal name only.
- **Errors** in background or `goal()` sends are logged at `error` level with the error's class, code and request ID, plus `on_error`.
- **Never logged:** API keys (at most the first 8 characters, `cg_live_` style, and only at debug level), webhook secrets, bodies, values, metadata, and (in private mode) references.
- **Default level:** warnings and above, so the defaults produce no info or debug output.

## 16. Generated API layer

- **Surface:** `client.api.<resource>.<operation>(…)` exposes every API-key operation in `openapi.json`. Resources come from the OpenAPI tag (`Ad Spend` becomes Node `adSpend`, Python `ad_spend`). Operations come from the summary (`List Links` becomes `listLinks` / `list_links`).
- **One code path:** generated code MUST call the SDK's own request function, so the transport, User-Agent, retries, idempotency keys, errors and logging are the hand-written ones. There is no second HTTP stack.
- **Scope:** the generator (`server/codegen/`) keeps the operations the backend marks `x-clikgate-auth: api_key`. It drops `dashboard_session`, `staff`, `public`, `sdk_key` and `cli` operations. The filter is shared by all languages, so every SDK exposes the same operations.
- **Status:** the hand-written areas (goals, conversions, links, clicks, click IDs, webhooks, the private-mode guard, referrals, privacy, people, installs, codes, customers, segments, question answers) are what the docs teach. `api.*` is "advanced".
- **Guard and goal keys:** the private-mode guard (section 12) and the goal key rules (section 7) belong to the hand-written goal and conversion methods. `api.goals.recordGoalEvent` sends what it is given (the server still enforces private mode). The docs point to `goals.send`.
- **Regeneration:** one command, `node server/codegen/generate.mjs`. CI fails on drift (`--check`).
- **A query parameter added later:** a query parameter the API adds to a published operation never moves that method's arguments. PHP takes it after `$options`. When the operation took no query parameters before, Node and .NET take `query` after the options (.NET after the cancellation token), Java keeps the overloads without `query` and adds the ones with it, Go keeps the method and adds `<Name>WithParams`, and Python takes it by keyword (`server/codegen/filter.mjs`, `LATE_QUERY`).
- **In-app messages, ending and withdrawal** (`api.inAppMessages.*`, scope `links:write`; reads need `links:read`):
  - `endInAppMessage` and `archiveInAppMessage` are permanent on phones once the withdrawal notice is signed; `pauseInAppMessage` is the reversible one. A message that running flows still use answers `409 inapp_message_used_in_flows` (`ConflictError`; the flows are in the error's raw body under `flows`, each `{id, name}`); the same call with the query parameter `confirm_used_in_flows` set to true ends or archives it anyway.
  - `fetchInAppMessageWithdrawal(messageId)` gives `MessageWithdrawalResponse`: `state` (`none` \| `waiting_for_signature` \| `waiting_for_approval` \| `signed` \| `refused` \| `signer_needs_update`; a value this release doesn't list is kept as sent), `through_version`, `requested_at`, `signed_at`, `served_until`, `message` and `reasons` (the signing service's refusal codes, such as `withdrawal_not_proven`, `rate_limited`, `refused_by_approver` and `approval_timed_out`).
  - A message's own limit above the organisation's is `422 limit_above_organisation` (`InvalidRequestError`) on create and update.
  - The organisation's delivery settings and their signing state are dashboard operations, so they are not in `api.*`.
- **Require attestation for an app:** `api.apps.updateSdkSettings(appId, { attestation: { require: true } })` (scope `apps:manage`); `attestation` is a map sent as given, and the API merges it into the stored one, so the app's other attestation settings stay as they are.

## 17. Framework add-ons

Each add-on reads the click ID with `click_ids.from_request`. When the ID came from the **query string**, it also persists it with `click_ids.persist` ("last click wins", like the web script; option `persist`, default true). Both follow section 13.2: the add-on's optional `consent` option (a boolean or a function of the request), else the edge rule; without consent the cookie is neither read nor written, and the query or header ID is still exposed. It exposes the ID:

| Framework | Usage | Exposes |
|---|---|---|
| Express / Connect | `app.use(clikgateMiddleware(clikgate))` from `@clikgate/node/express` | `req.clikgate.clickId` |
| Fastify | `fastify.register(clikgatePlugin, { client })` from `@clikgate/node/fastify` | `request.clikgate.clickId` |
| Next.js | `export { clikgateProxy as proxy } from '@clikgate/node/next'` (Next 16+, `proxy.ts`); `clikgateMiddleware` for the deprecated `middleware.ts`; `getClickId(await cookies())` | — |
| Django | `clikgate.django.ClikgateMiddleware` | `request.clikgate_click_id` |
| Flask | `Clikgate(app)` | `g.clikgate_click_id` |
| FastAPI / Starlette | `app.add_middleware(ClikgateMiddleware)`; `Depends(click_id)` | — |
| Laravel | auto-discovered provider, `clikgate` middleware alias, `Clikgate` facade, `config/clikgate.php` | `$request->clikgateClickId()` |
| PSR-15 | `ClikgateMiddleware` | attribute `clikgate.click_id` |
| Spring Boot | starter, `clikgate.*` properties, servlet filter | `@ClikgateClickId String clickId`, `ClikgateContext.currentClickId()` |
| Servlet | `ClikgateFilter` (`javax` and `jakarta` artifacts) | request attribute `clikgate.click_id` |
| ASP.NET Core | `builder.Services.AddClikgate(…)`; `app.UseClikgateClickId()` | `HttpContext.GetClikgateClickId()`, `IClikgateClient` via DI |
| Go `net/http` (chi, gorilla/mux, any `http.Handler` router) | `clikgate.Middleware(client)(mux)` (chi: `r.Use(clikgate.Middleware(client))`) | `clikgate.ClickIDFromContext(r.Context())`, `clikgate.InstallationFromContext(r.Context())` |

- **The app's installation:** every add-on also exposes the `Clikgate-Installation` header, parsed (section 24.1).
- **No hard dependency:** add-ons MUST NOT add runtime dependencies to the core package. Framework packages are optional peer dependencies or extras.
- **No blocking:** an add-on MAY start a background config load (in `auto` mode) so the organisation's `click_id_param` is known, but MUST NOT block the request on it.

## 18. Test seams (for the conformance runner)

Each SDK MUST let a test replace these, through a documented "advanced" option, not a private hack:

| Seam | Node option | Used for |
|---|---|---|
| clock `now()` (ms since epoch) | `clock.now` | config cache, `Retry-After` HTTP-dates, webhook `now` default |
| `sleep(ms)` | `clock.sleep` | retry delays (the runner records them and returns at once) |
| `random()` in `[0,1)` | `random` | backoff jitter |
| logger | `logger` | captures warning codes |

- **Timeouts** use real time, because the mock server delays its response.
- **`random` is only for backoff jitter.** Idempotency UUIDs MUST come from a cryptographic source, never the seam.

## 19. Quality bar, versioning and release

- **Typing:**
  - Node: TypeScript-first, ESM + CJS + `.d.ts`, strict.
  - Python: full hints, `py.typed`, mypy strict.
  - PHP: `strict_types`, PHPStan max.
  - Java: nullability annotations, Kotlin-friendly.
  - .NET: nullable reference types, async-first.
- **Docs in code:** doc comments with an example on every public method.
- **Tests:**
  - Unit tests.
  - The **conformance suite** (all cases pass, section 18).
  - A capturing-transport test for the guard.
  - Nightly live contract tests with a `cg_test_` key.
- **CI matrix:** every supported runtime plus the minimum, on Linux and Windows.
- **Releases:**
  - Tags `server-<lang>-v<semver>`.
  - Trusted publishing or signing per registry.
  - A CycloneDX SBOM per release.
  - `SECURITY.md` with the disclosure address `support@clikgate.com` (trust centre: https://clikgate.com/trust).
- **Versioning:** semantic versioning and a `CHANGELOG.md` per SDK. Deprecations are announced ≥ 6 months ahead. Runtime support is dropped only after that runtime's end of life.
- **Examples:** in `server/<lang>/examples/`, showing capture → save → `goal` → verify webhook.

## 20. Backend facts this contract relies on

These were checked in the backend on 2026-10-26:

- **Goal events:**
  - `POST /v1/goals/events` → `201` new / `200` already received. Re-checked 2026-10-28: the body is `GoalEventInfoResponse` with `status` (`GoalStatus`), `reason`, `goal_kind`, `counted`, `value_ignored`, `event_status` (the conversion state that `status` held before) and `payment` (section 23).
  - `POST /v1/goals/events/batch` → `200 {object: "list", data: [{index, ok, status, goal_event, error}]}` (≤ 500 events).
  - `POST /v1/goals/events/reverse` → `200 goal_event`.
  - Errors are listed in `docs/GOALS.md`.
- **Conversions:** `POST /v1/conversions` returns `201` (new) or `200` (existing `external_id`). `POST /v1/conversions/{id}/reverse` takes `{amount_minor?, reason?, external_id?}`.
- **Links** (re-checked against the built backend, 2026-10-26):
  - `POST /v1/links` → `201`.
  - `PATCH /v1/links/{id}` → `200` link, or `202` `LinkChangeRequestInfoResponse` (two-person approval), or `409 link_locked`. Live links on organisations with link safety can also get `422 https_required` / `422 destination_not_allowlisted`.
  - `warnings[]` on `link` (`LinkWarningResponse {code, message, param}`) includes `no_preview` on create and update when both `og_title` and `og_image_url` are empty.
  - `GET /v1/links/{id}/qr?format=svg|png&size&margin&dark&light`.
- **Clicks:** `GET /v1/clicks/{id}`.
- **Being added:** `GET /v1/server-sdk/config` is coded to the spec shape. Until it is deployed, a 404 triggers the fail-closed path in 12.1.
- **Webhook `link.destination_changed`:** `data.object` is the link; `data` also carries `from`, `to`, `actor {type, id, api_key_prefix, requested_by?, change_request_id?}`, `actor_type` and `api_key_prefix`. SDKs return it as any other event.
- **Webhook `subscription.updated`:** sent when a Growth add-on is activated, set to end at renewal, or kept. `data.object` is the subscription with `add_ons[]` (`key`, `name`, `status`, `amount_minor`, `ends_at`, `remove_at_renewal`); `data` also carries `previous_attributes`, `change` (`add_on.activated` or `add_on.remove_at_renewal`, the second also when "Remove at renewal" is undone: read `add_ons[].remove_at_renewal`) and `add_on_key`. Endpoints subscribe to it like the other `subscription.*` events. Webhook `type` stays a plain string in every SDK, so no type changes; conformance `webhooks.valid.subscription_updated`.
- **Plumbing:**
  - Errors: the envelope above.
  - Idempotency: keys are kept for the backend's idempotency window (see Idempotency above).
  - Request IDs come back as `X-Request-Id`. Rate-limit headers are `RateLimit-Limit` / `-Remaining` / `-Reset` and `Retry-After` on 429.
- **Webhook signatures:** the scheme under Webhooks above.
- **Click IDs:** prefixed ULIDs. The web script cookie is `_cg_<param>`, `path=/`, `SameSite=Lax`, `Secure` on HTTPS (the web script's default lifetime is 7 days; the server SDK default is 30 days).

## 21. Metadata filters and link metadata

- **Wire:** the backend filters by link metadata with one query parameter per key: `?metadata[seller_id]=sel_ada`.
  The backend reads them from the raw query string,
  so `openapi.json` doesn't declare them.
- **Operations:** `GET /v1/links`, `GET /v1/analytics/summary`, `/timeseries`, `/top-links` and `/open-in-app`.
  `codegen/filter.mjs` (`METADATA_FILTER_OPERATIONS`) adds a `metadata` map parameter (deepObject) to these, so the
  generated methods take it: Node `{ metadata: { seller_id: 'sel_ada' } }`, Python `metadata={"seller_id": "sel_ada"}`,
  PHP `metadata: ['seller_id' => 'sel_ada']`, Java and .NET a `"metadata"` entry holding a map in the query map. The
  hand-written `links.list` / `list_page` take it the same way.
- **Transport:** every SDK sends a map value in the query as `<name>[<key>]=<value>` (keys and values
  percent-encoded, null values skipped), lists as repeated parameters, scalars as before. Conformance
  `links.list.metadata_filter`.
- **Link metadata:** `Link.getMetadata()` (Java) and `Link.Metadata` (.NET) return the link's `metadata` (empty when
  none), next to `getExternalReference()` / `ExternalReference`. Node, Python and PHP links are plain objects
  (`link.metadata`, `link["metadata"]`).
- **`end_goal_value`** in analytics rows is a map of decimal strings per currency (`{"NGN": "18500.00"}`), next to
  `end_goal_value_minor` (`{"NGN": 1850000}`), the backend's convention. Node and Python type it so; PHP, Java and .NET
  return the JSON as parsed (strings stay strings).

## 22. Payments confirmed by the business's server

The website or app **reports** a payment by
sending a **Payment goal** with `goal()` (`provider` and `reference`, never an amount; the separate
`payment()` methods were removed and their routes). The business's server **confirms** it right after its own verification with
the gateway, with these methods, or by sending the same Payment goal with `goals.send` and the value (section 23).
Clikgate counts the goal with the confirmed amount when the two match. The server SDKs never talk to a gateway and
never take a gateway key.

### 22.1 Methods

| Canonical | HTTP | Returns |
|---|---|---|
| `payments.confirm(params)` | `POST /v1/payments/confirmations` | the `payment_confirmation` object (`200`, new or repeat; `duplicate` says which) |
| `payments.from_paystack(response, options?)` | as `confirm` | the confirmation, or `null` when there is nothing to send |
| `payments.from_flutterwave(response, options?)` | as `confirm` | as above |
| `payments.from_monnify(response, options?)` | as `confirm` | as above |
| `payments.from_stripe(object, options?)` | as `confirm` | as above |
| `payments.build_from_paystack(response, options?)` (and `_flutterwave`, `_monnify`, `_stripe`) | none | the wire body the matching `from_*` would send, or `null`. Pure: no request, no config, no guard |

| Language | `confirm` | helpers | builders |
|---|---|---|---|
| Node | `payments.confirm({...})` | `payments.fromPaystack(res, {goal, clickId})` | `payments.buildFromPaystack(res)` |
| Python | `payments.confirm(provider=..., ...)` (also async) | `payments.from_paystack(res, goal=..., click_id=...)` | `payments.build_from_paystack(res)` |
| PHP | `payments->confirm([...])` | `payments->fromPaystack($res, ['goal' => ...])` | `payments->buildFromPaystack($res)` |
| Java | `payments().confirm(PaymentConfirmParams)` | `payments().fromPaystack(res, PaymentHelperOptions)` | `payments().buildFromPaystack(res)` |
| .NET | `Payments.ConfirmAsync(PaymentConfirmParams)` | `Payments.FromPaystackAsync(res, options)` | `Payments.BuildFromPaystack(res)` |

`response` is the gateway's parsed JSON in the language's usual form (Node object, Python `dict`, PHP array, Java
`Map` or Jackson `JsonNode`, .NET `JsonElement`) or the raw JSON text. Raw text is parsed with exact decimals
(Python `parse_float=Decimal`, PHP `JSON_BIGINT_AS_STRING`, Java `BigDecimal`, .NET the raw number text).

`options`: `goal` (a payment goal key), `click_id` (wins over the `cg_click_id` in the gateway metadata) and
`customer_id` (section 22.2). All optional.

### 22.2 `confirm` parameters (wire fields, section 2 casing in each language)

| Field | Rules (checked locally; failures throw `InvalidRequestError`, `http_status` null, nothing is sent) |
|---|---|
| `provider` | required: a `Provider` (section 23) or a provider-key string, `^[a-z][a-z0-9_]{1,29}$` → else `invalid_provider`. The helpers send their own `Provider` value |
| `reference` | required string, 1–128 characters → else `invalid_reference` |
| `status` | required, `success` \| `partial` \| `pending` \| `failed` \| `refunded` \| `reversed` → else `invalid_status` |
| `amount` | optional money (section 8 input types and formatting; an invalid value is `invalid_amount`, param `amount`) |
| `amount_minor` | optional non-negative integer → else `invalid_amount` (param `amount_minor`). Both `amount` and `amount_minor` → `amount_and_amount_minor` (param `amount`) |
| `currency` | optional, `^[A-Za-z]{3}$` (sent as given; the API upper-cases) → else `invalid_currency` |
| `occurred_at` | optional datetime or RFC 3339 string, formatted as for goals |
| `aliases` | optional list of strings, at most 5 → else `invalid_aliases` |
| `click_id`, `goal` (`^[a-z][a-z0-9_]{1,39}$` → else `invalid_goal_key`), `test` (boolean) | optional |
| `customer_id` | optional string: your customer ID for the customer who paid, as sent to `identifyUser` (section 24), so repeat payments from the same customer are recognised and their first payment is counted once. Sent as given; the API checks 1–128 characters (`422`, param `customer_id`) and keeps only a keyed hash. Not on the private-mode allow-list: refused locally while the guard is on, and by the API in private mode |
| `extra` | additional wire fields merged last (forward compatibility), subject to the guard |

- `null` means unset; unset fields are omitted. `aliases: []` is omitted.
- **Private-mode guard** (section 12.2), kind `payment_confirmation`. Allowed wire fields: `provider`, `reference`,
  `status`, `amount`, `amount_minor`, `currency`, `occurred_at`, `aliases`, `click_id`, `goal`, `test`, and the
  structural `refund_id` and `source_plugin` (through `extra`), as the backend allows. Anything else (`customer_id`,
  or a field sent through `extra`, e.g. `order_id`) is refused with `PrivateModeFieldRejectedError` before anything is sent. In `auto`
  mode the config is loaded first, as for conversions. References are redacted in logs while the guard is on.
- One random `Idempotency-Key` per call, reused by its retries (section 7); retries as section 6. The `200` repeat
  (same provider, reference, status and amount) is success.
- API errors map as section 5: `403 plan_feature_unavailable` (`required_plan: "starter"`, `feature:
  "payment_goals"`: payment confirmations need Starter or above; this plan gate replaced the earlier `sales_tracking`
  feature gate), `422 unknown_provider`, `invalid_status`, `invalid_amount`, `invalid_currency`,
  `amount_and_amount_minor`, `environment_mismatch`, `private_mode_field_rejected`.

### 22.3 The helpers (B2.3): extraction rules

A helper reads **only** the fields below and builds a `confirm` body. It never reads or sends customer details
(email, phone, card, authorization, IP, logs) and never sends the whole response.

| Helper | Unwraps | `reference` | `aliases` | `status` | `amount` (normal units) | `currency` | `occurred_at` | `test` | `click_id` |
|---|---|---|---|---|---|---|---|---|---|
| `from_paystack` | `data` when it is an object, else the root | `data.reference` | — | `success`→`success`; `failed`, `abandoned`→`failed`; `reversed`→`reversed`; `ongoing`, `pending`, `processing`, `queued`→`pending`; other → **null** | `data.amount` ÷ 100, every currency (XOF too) | `data.currency` | `paid_at`, else `paidAt`, else `created_at` | `domain` `"test"`→`true`, other string → `false` | `metadata.cg_click_id` |
| `from_flutterwave` | `data` when it is an object | `tx_ref`, else `reference` | `String(id)`, `flw_ref` | `successful`, `succeeded`→`success`; `failed`, `voided`→`failed`; anything else → `pending` | `amount` as is | `currency` | `created_at`, else `created_datetime` | — | `meta.cg_click_id`, else `meta_data.cg_click_id` |
| `from_monnify` | `responseBody` when it is an object, then `eventData` when it is an object | `paymentReference` | `transactionReference` | `PAID`, `OVERPAID`→`success`; `PARTIALLY_PAID`→`partial`; `FAILED`, `CANCELLED`, `ABANDONED`, `EXPIRED`→`failed`; `PENDING`→`pending`; `REVERSED`→`reversed`; other → **null** (compared upper-case) | `amountPaid` as is | `currency`, else `currencyCode` | `paidOn` only when ISO 8601 (else omitted) | — | `metaData.cg_click_id` |
| `from_stripe` | none | PaymentIntent (`object: "payment_intent"`): `id`. Checkout Session (`object: "checkout.session"`): `payment_intent` (its `id` when expanded), else `id` | Session: `id`, `client_reference_id` | PI: `succeeded`→`success`, `canceled`→`failed`, `processing` and `requires_*`→`pending`, other → **null**. Session: `payment_status` `paid`→`success`; `no_payment_required` → **null**; otherwise `failed` when `status` is `expired`, else `pending` | PI `amount_received` when > 0, else `amount`; Session `amount_total`. ÷ 100 unless zero-decimal (`BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF VND VUV XAF XOF XPF`); ISK and UGX are ÷ 100 | upper-cased | `created` (Unix seconds) | `!livemode` | `metadata.cg_click_id` |

Common rules:

- **Status matching:** Paystack, Flutterwave and Stripe compare lower-case; Monnify upper-case.
- **Null result:**
  - A helper returns `null` (and `from_*` sends nothing) when the input isn't an object (or JSON text of one), when
    there is no reference, or when the status maps to **null** above.
  - `from_*` then warns `unrecognised_payment_response` once per call. A Stripe `no_payment_required` session
    returns `null` without a warning.
- **Strings:** string fields are trimmed. Empty strings count as absent. A numeric reference or id is converted
  with its base-10 digits.
- **Amounts are exact decimals, never floats:**
  - Read the amount from an integer, a decimal string, a native decimal, or a float through its shortest round-trip
    text (Python `repr`, Java `BigDecimal.valueOf`, .NET `"R"` / the raw JSON text, PHP `json_encode`).
  - Divide by 100 by moving the decimal point.
  - Send the shortest exact decimal: no exponent, no trailing fractional zeros, no trailing `.`. So `750000`
    Paystack NGN is `"7500"`, `"10.70"` is `"10.7"`, and `"100.00"` is `"100"`.
  - A missing, empty or unparsable amount (or a negative one) is omitted, and the API decides.
  - `amount_minor` is never sent by a helper.
- **Currency:** trimmed and upper-cased. Omitted when absent.
- **Times:**
  - A number is Unix seconds, or milliseconds when above 10^11.
  - A string must be ISO 8601: `YYYY-MM-DD`, then `T` or a space, then `HH:MM[:SS[.fraction]]`, then an optional
    `Z`, `±HH:MM` or `±HHMM` (no zone means UTC).
  - The time is sent in UTC, formatted as for goals (`2026-10-28T10:00:00Z`, with milliseconds only when they are
    not zero; finer digits are truncated).
  - Anything else (Monnify's `dd/MM/yyyy hh:mm:ss a`) is omitted.
- **Click IDs:**
  - The metadata may be an object or JSON text of one.
  - Only `cg_click_id` is read, and it is sent only when it is a valid click ID (section 13).
- **Aliases:** trimmed, empty ones dropped, duplicates and the reference itself removed, first 5 kept. Omitted when
  none are left.
- **Key order** doesn't matter. The conformance judge compares the JSON body exactly (no extra keys).
- **Vectors:** the extraction vectors live in `conformance/vectors/payment-helper-vectors.json`, a copy of
  the backend's `docs/payment-helper-vectors.json`. `build-cases.mjs --check` fails when the two differ.

### 22.4 Where to call them

Call `from_*` (or `confirm`) **right after your own server has verified the payment with the gateway** (Paystack
`GET /transaction/verify/{reference}`, Flutterwave `GET /v3/transactions/{id}/verify`, Monnify
`GET /api/v2/transactions/{transactionReference}`, Stripe `paymentIntents.retrieve` or the
`checkout.session.completed` webhook you already verify). Never call them with data from the browser or the app.
Also call them for refunds (`status: refunded`, `amount` = the refunded amount).

### 22.5 Conformance

| `call` | `args` | Canonical result |
|---|---|---|
| `payments.confirm` | the 22.2 fields in `snake_case` (+ `extra`, `idempotency_key?`) | the confirmation |
| `payments.from` | `gateway` (`paystack` \| `flutterwave` \| `monnify` \| `stripe`), `response` (any JSON), `goal?`, `click_id?` | the confirmation, or `null` |
| `payments.build` | as `payments.from` | `{"value": body \| null}` (compared exactly) |

Runners convert `response` to the type their helper takes (section 22.1) without changing numbers: JSON floats such
as `1500.25` must reach the helper as the same decimal.

## 23. Goal kinds, goal status and the shared enums

Backend contract (final). Every goal is **Standard** or **Payment** (`kind`, set only in the goal's
settings: never in a goal call). `goal()` is the only goal method; there is no `payment()` method in any SDK.

### 23.1 The enums

| Enum | Values (wire) | Node | Python | PHP | Java | .NET | Go |
|---|---|---|---|---|---|---|---|
| `GoalKind` | `standard`, `payment` | `GoalKind.Payment` (type `'standard' \| 'payment'`) | `GoalKind.PAYMENT` | `GoalKind::Payment` | `GoalKind.PAYMENT` | `GoalKind.PAYMENT` | `GoalKindPayment` |
| `GoalStatus` | `counted`, `waiting`, `refused`, `received` | `GoalStatus.Counted` | `GoalStatus.COUNTED` | `GoalStatus::Counted` | `GoalStatus.COUNTED` | `GoalStatus.COUNTED` | `GoalStatusCounted` |
| `Provider` | every provider in `GET /v1/payment-gateways`, plus `shopify`, `woocommerce`, `custom` | `Provider.Paystack` | `Provider.PAYSTACK` | `Provider::Paystack` | `Provider.PAYSTACK` | `Provider.PAYSTACK` | `ProviderPaystack` |
| `ExportColumn` | the Customer Trail export columns (section 35), from `ExportCustomersSchema.columns` | `ExportColumn.CustomerId` | `ExportColumn.CUSTOMER_ID` | `ExportColumn::CustomerId` | `ExportColumn.CUSTOMER_ID` | `ExportColumn.CUSTOMER_ID` | `ExportColumnCustomerId` |

- **Generated, never hand-written:** `node server/codegen/generate.mjs` writes them from `openapi.json`'s
  `components.schemas` (`GoalKind`, `GoalStatus`, `Provider`, and `ExportColumn` from the export's inline `columns`
  enum) into `node/src/enums.ts`, `python/src/clikgate/_enums.py`,
  `php/src/Enum/*.php`, `java/.../com/clikgate/model/{GoalKind,GoalStatus,Provider,ExportColumn}.java` and
  `dotnet/src/Clikgate/Enums.cs` and `go/enums_gen.go`. `--check` fails when the backend's gateway list changes and the SDKs weren't
  regenerated.
- **Wire values:** Python members are `str` (`GoalStatus.COUNTED == "counted"`). PHP enums are backed by the wire
  string. Java has `getValue()` / `fromValue()`, .NET `ToWire()` / `ClikgateEnums.ParseGoalStatus()`. Go enums are
  string types, so the member is the wire string (`GoalStatusCounted == "counted"`).
- **`Provider` takes newer gateways:** every input that takes a `Provider` also takes the provider-key string (Node
  `Provider | string`, Python `Provider | str`, PHP `Provider|string`, Java an overload and `Provider.fromString("…")`,
  .NET `Provider.FromString("…")` or a string, converted implicitly, Go `clikgate.Provider("…")`). The API validates it (`422 unknown_provider`).

### 23.2 Goal results

Every goal call returns (batch items: in `goal_event`) the `goal_event` with:

| Field | Values |
|---|---|
| `status` | `GoalStatus` (Node and Python: the wire string, which equals the enum member; Java `getStatus()` and .NET `Status` return the enum, or null for a value this SDK doesn't know; Go's `Status` is a `GoalStatus`, the wire string) |
| `reason` | `null` when counted; else `waiting_for_confirmation`, `pending_click`, `already_counted_for_click`, `unattributed`, `rejected_bot`, `outside_window`, `already_counted`, … (a plain string: new reasons can appear) |
| `goal_kind` | `GoalKind` of the goal |
| `counted` | `status == "counted"` (kept) |
| `value_ignored` | `true` when the value was dropped (browser and app senders of a Payment goal) |
| `event_status` | the conversion state that `status` held before (`attributed`, `unattributed`, `rejected_bot`, …), or null while a Payment goal waits |
| `payment` | for a Payment goal sent by the server: `{confirmation_id, match_status, report_id, provider}`; else null |

- `waiting`, `refused` and `received` are **results**, not errors: `goals.send` returns them, background `goal()`
  doesn't pass them to `on_error`, and none is retried. 4xx errors stay errors (section 5).
- **`received`:** a name that isn't ticked as a goal yet answers `200 {status: "received", reason:
  "not_counted_yet"}`; an archived goal answers `received` with reason `goal_archived` (no longer `410 goal_archived`).
  The event is stored for 30 days, not counted, not metered and not sent to ad networks. Conformance:
  `goals.send.status.received_not_counted_yet` and `goals.background.received_not_counted_yet`.
- **Strict goal names:** with the organisation's "Allow unknown goal names" off, a name with
  no goal (or alias) behind it answers `422 unknown_goal` and an archived goal `422 goal_archived` (an error envelope,
  like `payment_goal_needs_confirmation`, or the refusal body of section 5; both map to `InvalidRequestError` with that
  code). Both are **final**: `goals.send` throws once (422 is never retried); background and sync `goal()` pass it to
  `on_error` with `dropped: true` and never re-queue it; a batch item is a per-item failure. The SDK **never checks names
  itself and never caches the setting** (the section 12.3 `unknown_goal` warning stays warn-only and the event is still
  sent): a refused name is sent again next time. Each refusal logs the section 15 debug line with the goal name only,
  never the reference, customer ID, values or labels. Conformance: `goals.send.refused.*`,
  `goals.background.refused.*`, `goals.batch.refused.unknown_goal_item`.
- **A Payment goal from the business's server** is a trusted confirmation (route D): send it with `goals.send`/`goal()`
  and the confirmed `value` (required, above 0), `currency`, `provider` and `reference` (both required: `422
  payment_goal_needs_confirmation` with `missing` otherwise; there is no default provider) (the payment
  reference; deduplicated by `(provider, reference)`). With a `click_id` (not `code`, `422 code_not_supported`) it is
  counted at once; without one it is `waiting` (its `id` is then the confirmation id, `pcf_…`) until the browser's or
  app's report arrives or the confirmation wait ends. `payments.confirm` and the helpers (section 22) remain the way
  to confirm from a gateway's verified response.
- **Goal management** (`api.goals.*`, generated): the goal object has `kind` (`GoalKind`) and `suggest_payment`, and
  no `confirmation`; `createGoal` / `updateGoal` take `kind`, `updateGoal` also `confirm_kind_change` (`409
  kind_change_needs_confirmation`, `422 invalid_goal_kind`, `403 plan_feature_unavailable`).

### 23.3 Forward compatibility

An SDK released today MUST keep working against a newer API:

- Unknown response fields are ignored and kept: Node, Python and PHP return the wire JSON as is; Java and .NET models
  keep the raw JSON (`raw` / `Raw`), and their conformance runners serialise it back.
- An enum value this SDK release doesn't know (a new `GoalStatus`, `GoalKind`, `reason` or `Provider`) is never an
  error: the wire string is kept; typed getters return null.
- Unknown keys in an error envelope are kept in `raw`; the class still follows section 5.
- Conformance suite `compat` checks this for goal events, batches, background sending, config, payment confirmations,
  links, errors and webhooks; suite `goals` checks every `status` value and the B2 error codes.


## 24. People: `identifyUser` and goal labels

- **Method** (section 2 casing): Node `identifyUser(params, requestOptions?)`, Python `identify_user(*, click_id,
  installation, app_id, installation_id, customer_id, label, request_options)` (sync and async), PHP
  `identifyUser(array $params, array $requestOptions = [])`, Java `identifyUser(IdentifyUserParams[, RequestOptions])` →
  `PersonIdentified`, .NET `IdentifyUserAsync(IdentifyUserParams, RequestOptions?, CancellationToken)` →
  `PersonIdentified`.
- **Wire:** `POST /v1/people/identify` `{click_id?, app_id?, installation_id?, customer_id?, label?}` (nulls omitted),
  answer `{object: "person_identified", person_id, label_ignored: "plan" | "lower_rank" | null}` returned as is.
- **`installation` argument** (canonical; Node `installation`, Python `installation`, PHP `'installation'`, Java
  `IdentifyUserParams.Builder.installation(String | Installation)`, .NET `IdentifyUserParams.Installation` /
  `IdentifyUserParams.For(installation, …)`): **either** the raw `Clikgate-Installation` header value (24.1) **or** the
  parsed installation the framework add-ons return (Node `string | Installation`, Python `str | Installation`, PHP
  `string|Installation|null`), so `req.clikgate.installation`, `request.clikgate_installation`,
  `$request->clikgateInstallation()` and the like can be passed as they are. A string is parsed with
  `installations.parse_header`; a parsed installation goes through the same strict check (its `app_id` and
  `installation_id` joined with `:` and parsed). When valid and `installation_id` isn't given, it fills
  `installation_id`, and `app_id` unless `app_id` is given. A missing or invalid value (either form) is ignored: never
  an error, never sent, never logged. The raw value never reaches the wire. Conformance
  `people.identify.parsed_installation` passes the parsed form as `{app_id, installation_id}` (all five SDKs; Java
  and .NET runners build their `Installation` from it).
- **Local checks** (before any request, after `installation` is applied): `app_id` without `installation_id`
  (`invalid_request`, param `installation_id`); at least one of `click_id`, the installation, `customer_id`
  (`invalid_request`, param `click_id`). `installation_id` without `app_id` is sent as is: the API finds the app.
- **Several apps:** when the installation ID is active in several of the organisation's apps (same environment, last
  7 days), the API answers `409 installation_in_several_apps` (`param: app_id`), a `ConflictError` (section 5); the
  caller sends `app_id`. The body never names the apps. Without `app_id`, an unknown installation is `404` and one
  inactive for more than 7 days `422 installation_inactive`, as with `app_id`.
- **Guard** (section 12.2): kind `identify` allows `click_id`, `app_id`, `installation_id`, `label`; `customer_id` is
  refused (`private_mode_field_rejected`). Goals allow `label` too. The server SDK config has no labels switch, so the
  API decides (`422 labels_off_in_private_mode`, an `InvalidRequestError`).
- **Goals:** optional `label` (wire `label`) on `goal`, `goals.send` and batch events; `is_first` is unchanged (from the
  server it is what counts a new customer).
- The removed `POST /v1/apps/{app_id}/identify` is gone from the generated layer. Conformance: suite `people` (13
  cases: the original 6, `installation_id` without `app_id`, the header, explicit IDs winning, bad headers ignored,
  the 409, `installations.parse_header` and `installations.from_request`).
- **Path B:** the app sends the `Clikgate-Installation` header (24.1) to its own server with its sign-in request and
  signed-in requests. After the server's own sign-in check succeeds, and at every signed-in app open, the server calls
  `identifyUser` with `installation` (the header) and `customer_id` (and `label`), and skips the call when the header
  is missing or invalid (tracking off). No identity secret or token is needed; the API accepts installations active in
  the last 7 days, and the call satisfies `require_identity_token`. Each SDK's `identifyUser` doc comment and README
  show this path next to path A (section 26), the 409, and link to https://clikgate.com/docs/identify-users.
- **The customer ID never comes from the request.** The header only supplies `app_id` and `installation_id`.
  `customer_id` is always the server's own authenticated user. Every README and the `identifyUser` doc comment say:
  call `identifyUser` only after your own sign-in check succeeds, and never read the customer ID from the request.

### 24.1 The `Clikgate-Installation` header

- **Contract** (produced by the mobile SDKs): header name `Clikgate-Installation`, value `<app_id>:<installation_id>`,
  e.g. `app_01JCK8Z9V7Q4M2N6P8R0S2T4AP:6a1f0c2e-0000-4000-8000-000000000001`. Not a secret.
- **Parsing** (`installations.parse_header(value)`), strict, the same in every SDK:
  1. Not a string, or longer than **128** characters (before trimming) → null.
  2. Trim leading and trailing ASCII whitespace (space, tab, CR, LF, form feed, vertical tab), nothing else.
  3. Match `^(app_[0-9A-Z]{26}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$`: the app ID
     (prefixed ULID, uppercase), exactly one colon, a **lowercase** UUID. Anything else → null.
  4. Never throws, never logs the value, never passes a malformed value on.
- **Result:** an installation with `app_id` and `installation_id` (section 2 casing), or null.
- **`installations.from_request(request)`:** the header from the framework's request (case-insensitive name). Missing,
  invalid, or sent more than once → null. Never throws.

| Canonical | Node | Python | PHP | Java | .NET |
|---|---|---|---|---|---|
| `installations.parse_header(value)` | `parseInstallationHeader(value)` → `{ appId, installationId }` \| `null` | `parse_installation_header(value)` → `Installation(app_id, installation_id)` \| `None` | `Installation::parseHeader($value)` → `?Installation` (`->appId`, `->installationId`) | `Installation.parseHeader(String)` → `Installation` (`getAppId()`, `getInstallationId()`) or `null` | `Installation.ParseHeader(string?)` → `Installation?` (`AppId`, `InstallationId`) |
| `installations.from_request(request)` | `installationFromRequest(req)` | `installation_from_request(request)` | `Installation::fromRequest(ServerRequestInterface)` | `ClikgateInstallations.from(HttpServletRequest)` (servlet modules) | `HttpContext.GetClikgateInstallation()` (`Clikgate.AspNetCore`) |
| header constant | `INSTALLATION_HEADER` | `INSTALLATION_HEADER` | `Installation::HEADER` | `Installation.HEADER` | `Installation.Header` |

- **Framework add-ons** expose it next to the click ID (section 17): Express `req.clikgate.installation`, Fastify
  `request.clikgate.installation`, Next.js `getInstallation(await headers())`, Django `request.clikgate_installation`,
  Flask `g.clikgate_installation`, FastAPI / Starlette `Depends(installation)`, PSR-15 attribute
  `clikgate.installation`, Laravel `$request->clikgateInstallation()`, Spring Boot `@ClikgateInstallation Installation`
  (null when missing or invalid; never fails the request), Servlet `ClikgateInstallations.from(request)`, ASP.NET Core
  `HttpContext.GetClikgateInstallation()`. Each value can be passed straight to `identifyUser` as `installation`.


## 26. Identity tokens: `createIdentityToken`

The default way for an app to prove which of the business's users is signed in (path A of
https://clikgate.com/docs/identify-users): the business's server signs a token and returns it in responses the app
already calls (sign-in, "current user"); the app passes it to the mobile SDK's `identifyUser(label?, customerId,
identityToken)`.

- **Token** (SDK spec 8.5, the backend's `sign_identity_token`):
  `base64url_nopad(HMAC_SHA256(secret, customer_id + "." + issued_at)) + "." + issued_at`, with `secret` and the message
  encoded as UTF-8, no Unicode normalisation, and `issued_at` in whole Unix seconds (now, by default). No network call
  and no API key.
- **Names** (section 2 casing):

  | | Function (no client) | Client method | Options / config |
  |---|---|---|---|
  | Node | `createIdentityToken(customerId, { appId?, secret?, issuedAt? })` | `clikgate.createIdentityToken(customerId, { appId? })` | `identitySecret`, `identitySecrets` |
  | Python | `create_identity_token(customer_id, *, app_id=None, secret=None, issued_at=None)` | `Clikgate.create_identity_token(customer_id, *, app_id=None, issued_at=None)` (plain method on `AsyncClikgate` too) | `identity_secret`, `identity_secrets` |
  | PHP | `Clikgate\IdentityToken::create(string $customerId, array{appId?, secret?, issuedAt?} $options = [])` | `$clikgate->createIdentityToken($customerId, ['appId' => …])` | `identitySecret`, `identitySecrets` |
  | Laravel | | `Clikgate::createIdentityToken($customerId, ['appId' => …])` | `clikgate.identity_secret`, `clikgate.identity_secrets` |
  | Java | `IdentityTokens.create(customerId)`, `create(customerId, appId)`, `create(customerId, secret, issuedAtSeconds)` | `clikgate.createIdentityToken(customerId[, appId])` | builder `identitySecret(...)`, `identitySecrets(Map)` |
  | Spring Boot | | the bean's `createIdentityToken` | `clikgate.identity-secret`, `clikgate.identity-secrets.<appId>` |
  | .NET | `IdentityTokens.Create(customerId, appId = null)`, `Create(customerId, secret, issuedAtSeconds)` | `client.CreateIdentityToken(customerId, appId = null)` (also on `IClikgateClient`) | `IdentitySecret`, `IdentitySecrets`; ASP.NET Core `Clikgate:IdentitySecret`, `Clikgate:IdentitySecrets:<appId>` |

- **Which secret:** an explicit `secret` (function form only); else, with `app_id`, that app's entry in the client's
  `identity_secrets` or the `CLIKGATE_IDENTITY_SECRETS` environment variable (a JSON object `{"app_…": "cgis_…"}`);
  else the client's `identity_secret` or `CLIKGATE_IDENTITY_SECRET`. With several apps' secrets and no `app_id` and no
  single secret: `ConfigurationError` `missing_identity_secret` (param `app_id`). No secret at all:
  `ConfigurationError` `missing_identity_secret`. A malformed `CLIKGATE_IDENTITY_SECRETS`: `ConfigurationError`
  `invalid_identity_secrets` (the value is never echoed). Laravel reports a malformed `identity_secrets` only when a
  token is created, so the rest of the client keeps working.
- **Customer ID:** 1-255 characters, counted as Unicode code points (as the backend's identify schema); else
  `InvalidRequestError` `invalid_customer_id` (param `customer_id`), never echoed. PHP also refuses invalid UTF-8.
- **Server only**: `ClikgateServerOnlyError` (code `server_only`; PHP, Java and .NET `ClikgateServerOnlyException`)
  - Node: when `window`, `document` or React Native (`navigator.product === "ReactNative"`) is detected;
  - Java: when `android.os.Build` loads;
  - .NET: under MAUI or Xamarin (OS platform Android, iOS, tvOS, Mac Catalyst or watchOS, or `Microsoft.Maui`,
    `Microsoft.Maui.Controls`, `Xamarin.*`, `Mono.Android`, `Microsoft.iOS`/`Android`/`MacCatalyst`/`tvOS` loaded; not
    `Microsoft.Maui.Graphics` alone, which also runs on servers) and in browser (WebAssembly) or WASI builds;
  - Python: in Pyodide / Emscripten / WASI builds and CPython on iOS or Android (`sys.platform` `emscripten`, `wasi`,
    `ios`, `android`). A regular Python process can't be bundled into an app or website, so that is the whole risk;
  - PHP: not applicable (PHP has no browser or mobile build); no check and no exception class.
- **Never logged:** the secret, the token and the customer ID appear in no log line or error message.
- **Vectors:** `server/conformance/vectors/identity-token-vectors.json` (built by
  `server/conformance/tools/build_identity_token_vectors.py` from the backend's `sign_identity_token`; `--check` fails when
  stale). Every language's unit tests check every vector (ASCII, dots, combining marks, precomposed vs decomposed é,
  CJK, an emoji outside the BMP, Arabic, 255 characters, `issued_at` 0 and after 2038, a second app's secret, a
  non-ASCII secret) and refuse every `invalid_customer_ids` entry.
- **Verification reasons** (backend) the docs list: `expired`, `bad_signature`, `secret_rotated`, `no_secret_set`,
  `not_yet_valid` (issued more than 5 minutes ahead). The SDKs never verify tokens.
- **Version 2: the account date**. An optional `customer_since` (when the person became the
  business's customer) makes a three-part token `signature.issued_at.customer_since`; without it the token is version 1,
  unchanged. Both dates are whole UTC Unix seconds.
  - MAC input: `"v2\n" + utf8_byte_length(cid) + ":" + cid + "\n" + issued_at + "\n" + customer_since`, where `cid` is
    the **canonical** customer ID (section 27: NFC, trimmed). It can never equal a version 1 input (the forgery vectors
    check both directions).
  - Local check: `customer_since` from 631152000 (1990-01-01) to `issued_at + 300`; else `InvalidRequestError`
    `invalid_argument`, param `customer_since`. An ID that is empty after canonicalisation is `invalid_customer_id`.
  - Names (section 2 casing): Node `createIdentityToken(customerId, { customerSince })` (`Date` or Unix seconds);
    Python `create_identity_token(customer_id, customer_since=…)` (`datetime`, `date` = midnight UTC, or Unix seconds;
    also on both clients); PHP and Laravel `['customerSince' => DateTimeInterface|int]`; Java
    `IdentityTokens.create(customerId, appId, Instant)`, `create(customerId, secret, issuedAtSeconds,
    customerSinceSeconds)`, client `createIdentityToken(customerId, appId, Instant)`; .NET
    `IdentityTokens.Create(customerId, appId, DateTimeOffset)`, `Create(customerId, secret, issuedAtSeconds,
    customerSinceSeconds)`, client `CreateIdentityToken(customerId, appId, DateTimeOffset)` (also on `IClikgateClient`).
  - **A missing account date is not an error.** Every SDK's version 2 call accepts "no date" (`undefined`/`null`, `None`,
    a missing option, Java's null `Instant`, .NET's `DateTimeOffset?` null) and then makes a version 1 token, so a
    business can pass its nullable `created_at` column for every customer. It never throws for a missing date.
  - Vectors: `v2`, `v2_invalid_customer_since` and `forgeries` in `identity-token-vectors.json` (the builder's reference
    signer, cross-checked against the backend's `sign_identity_token_v2` when it exists). PHP needs the `intl` extension
    only for non-ASCII customer IDs in version 2 (`ConfigurationException` `intl_required` otherwise).

## 27. Existing customers: account dates and known customers

Clikgate tells people who were already the business's customers before it added Clikgate from new ones (referrals, new
customers). The server SDKs send two kinds of evidence, both refused in private mode.

- **The canonical customer ID**, one form everywhere: Unicode NFC, then trimmed of Unicode White_Space
  characters and U+FEFF at both ends, case kept. Helpers (pure, offline): Node `canonicalCustomerId(id)`,
  `customerIdWarning(id, { allow11DigitIds })`; Python `canonical_customer_id`, `customer_id_warning(id, *,
  allow_11_digit_ids=False)`; PHP `Clikgate\CustomerId::canonical`, `::warning($id, $allow11DigitIds = false)`; Java
  `CustomerIds.canonical`, `CustomerIds.warning(id[, allow11DigitIds])`; .NET `CustomerIds.Canonical`,
  `CustomerIds.Warning(id, allow11DigitIds = false)`. Warnings, first match wins: `empty`; `too_long` (more than 128 code
  points); `looks_like_email` (an `@` with a `.` after the first `@`); `looks_like_national_id` (exactly 11 ASCII digits,
  unless allowed); `looks_like_phone` (after removing spaces and `-`, an optional `+` then 10-15 ASCII digits). Vectors:
  `server/conformance/vectors/customer-id-vectors.json` (`tools/build_customer_id_vectors.py [--check]`), also copied to
  the backend's test fixtures. The SDKs never refuse an ID locally with these: the API decides and answers counts.
- **`identifyUser` account date**: wire `customer_since` (`YYYY-MM-DD`, or an RFC 3339 UTC date-time
  `YYYY-MM-DDTHH:MM:SSZ` made from a date-time value or Unix seconds; strings are passed through when they look like
  either) and `customer_since_replace: true` (sent only when true; lets a wrong date move later, audit-logged). Local
  check: `customer_since` needs `customer_id` (`invalid_request`, param `customer_since`); a malformed value is
  `invalid_argument`. The answer may carry `customer_since_ignored` (`unverified` | `invalid`) and
  `customer_id_warning` (`looks_like_email` | `looks_like_phone` | `looks_like_national_id`). Names: Node
  `customerSince`, `customerSinceReplace`; Python `customer_since`, `customer_since_replace`; PHP `customerSince`,
  `customerSinceReplace`; Java builder `customerSince(Instant | LocalDate)`, `customerSinceReplace(boolean)`, answer
  `getCustomerSinceIgnored()`, `getCustomerIdWarning()`; .NET `CustomerSince` (`DateTimeOffset?`),
  `CustomerSinceReplace`, answer `CustomerSinceIgnored`, `CustomerIdWarning`.
- **Known customers**, scope `people:write`:
  - `import`: `POST /v1/known-customers/import {customers: [{customer_id, customer_since?: "YYYY-MM-DD"}]}`, at most
    10,000 per call → `{accepted, refused, refused_by_reason: {reason: count}}`. The SDK splits any list into batches of
    10,000 in order and sums the answers. A caller's idempotency key gets `-<batch index>` appended when there are
    several batches (one batch keeps it as is). An empty list sends nothing and answers zeros. Dates are sent as the
    UTC day. Names: Node `clikgate.knownCustomers.import(customers)` (`{customerId, customerSince?}`), Python
    `known_customers.import_customers(customers)` (`import` is a keyword; dicts `{"customer_id", "customer_since"?}`;
    sync and async), PHP `$clikgate->knownCustomers->import(iterable)` (`['customerId', 'customerSince'?]`; Laravel
    `Clikgate::knownCustomers()`), Java `knownCustomers().importCustomers(List<KnownCustomer>)` →
    `KnownCustomersImportResult` (`import` is a keyword), .NET `KnownCustomers.ImportAsync(IEnumerable<KnownCustomer>)`.
  - `remove`: `POST /v1/known-customers/remove {customer_id}` (the ID only in the body) → `{removed}`. Node and Python
    and PHP return the answer object; Java `remove(id)` and .NET `RemoveAsync(id)` return the boolean.
- **Private mode**: `customer_since` and `customer_since_replace` are not in the `identify` allow-list, so the
  guard refuses them (`PrivateModeFieldRejectedError`, as the API's `422 private_mode_field_rejected`). Known customers
  are a switched-off feature: with the guard on, `import` and `remove` raise `ConflictError` (PHP, Java, .NET
  `ConflictException`) with code `private_mode_conflict` and no HTTP status, before any request (the API answers
  `409 private_mode_conflict`).
- **Never logged:** customer IDs, account dates and imported rows appear in no log line or error message.
- **Generated layer:** the operations appear in `clikgate.api.*` once the backend's `openapi.json` has them and the
  generator runs (section 16); the hand-written methods above don't wait for that.


## 25. Hashed email and phone for ad network matching

Backend behaviour, checked 2026-11-04: a business
that turned on "match by hashed email or phone" for an ad network destination can send its own SHA-256 hashes with a
goal. Clikgate never hashes on the business's behalf in private mode: **hash on your own server**, with the helper.

- **Goal options** (section 9.1; on `goal`, `goals.send` and batch events), all optional:

  | Canonical (wire) | Node | What it is |
  |---|---|---|
  | `hashed_email` | `hashedEmail` | SHA-256, 64 lowercase hex characters, of the email trimmed and lowercased |
  | `hashed_phone_e164` | `hashedPhoneE164` | SHA-256 of the phone in E.164 **with** the `+` (`+2348031234567`) |
  | `hashed_phone_digits` | `hashedPhoneDigits` | SHA-256 of the phone digits with the country code, no `+` (`2348031234567`) |

  Conversions (`conversions.create`) take the same wire fields in `params`. The API sends each ad network only the
  form it documents (LinkedIn takes no phone), so send both phone forms when you have a phone.
- **Local check** (section 5, before anything is sent): a non-null value that isn't `^[0-9a-f]{64}$` is an
  `InvalidRequestError` with code `invalid_hashed_identifier` (the backend's code) and `param` = the wire field. The
  value is never echoed in the message or logs. Uppercase hex is refused, not lowercased (it is not what the helper
  makes, so it points at a different normalisation).
- **Guard** (section 12.2): the three fields are allowed for `goal` and `conversion` payloads. The API decides the
  rest: in private mode they are accepted only while a destination matches by hashed identifiers, and only from a
  server API key (every server SDK uses one); raw values are refused (`422 private_mode_field_rejected`).
- **The helper** `hash_for_ads(email?, phone?)` (section 2 casing: Node `hashForAds({ email, phone })`, Python
  `hash_for_ads(email=None, phone=None)`, PHP `Clikgate\HashForAds::hash(?string $email, ?string $phone)`, Java
  `HashForAds.hash(String email, String phone)` → `HashedIdentifiers`, .NET `HashForAds.Hash(string? email, string?
  phone)` → `HashedIdentifiers`). Pure, offline, no client needed. It returns the goal options for the values given
  (absent or null inputs give no field), ready to pass to `goal()`:
  - **email:** trimmed (Unicode whitespace at both ends) and lowercased (locale-independent); it must contain `@`.
    `hashed_email` = SHA-256 (UTF-8, lowercase hex) of that. Lowercasing is the Unicode full lowercase mapping
    with its two context-free and context rules, as JavaScript `toLowerCase()` and Python `lower()` apply them:
    `İ` (U+0130) becomes `i` + U+0307, and a capital sigma `Σ` becomes the final `ς` when Unicode's `Final_Sigma`
    condition holds (a cased letter before it and none after it, skipping case-ignorable characters such as `.`
    and combining marks), else `σ`. So `ΟΔΟΣ@EXAMPLE.COM` → `οδος@example.com` and `ΣΑΣ.ΒΑΣ@EXAMPLE.GR` →
    `σασ.βας@example.gr` (case `ads_matching.hash_for_ads.final_sigma`), and `İSTANBUL@EXAMPLE.COM` →
    `i̇stanbul@example.com` (case `ads_matching.hash_for_ads.dotted_capital_i`). A runtime whose lowercasing skips
    `Final_Sigma` applies it itself.
  - **phone:** must include its country code: after trimming it starts with `+` or `00`. Every non-digit is removed,
    a leading `00` is dropped, and the rest must be 7 to 15 digits starting with 1-9 (E.164, as the backend's
    `^\+[1-9]\d{6,14}$`). `hashed_phone_digits` = SHA-256 of the digits; `hashed_phone_e164` = SHA-256 of `+` and the
    digits. A national number (`0803 123 4567`) is refused: add the country code yourself, the SDK never guesses it.
  - **Errors:** `InvalidRequestError` `invalid_argument` with `param` `email` or `phone`; the input is never echoed.
  - **Vectors** (the same as the website's `samples/ads-hashing/`): `"  Ada.Obi@Example.com "` →
    `0f096d5de5ccb3a1e50f34246aab7d9c539de7bd63498d5fae420ecfba31aaed`; `"+234 803 123 4567"` → e164
    `6b39248188406864f30420963a3e793bf8571e2fa733f767889f9fa882b5d14c`, digits
    `fe144b034b54f22ea55473f479fe83b2ccbc55af8cdb280ef65ef280bcd4bf17`; `"00234 803 123 4567"` gives the same phone
    hashes.
- **Never logged:** hashed values are left out of every SDK log line and `on_error` context, like values (9.5).
- **Docs:** each README's goals section shows `hashForAds` with a goal and says "in private mode, hash on your own
  server; Clikgate never hashes for you there".
- **Generated layer:** `api.goals.*` and `api.conversions.*` request types gain the three fields when the generated
  layer is regenerated from an `openapi.json` that has them (section 16); the hand-written options above don't wait for
  that.
- Conformance: suite `ads_matching` (call `hash_for_ads`, and goal / conversion / guard cases).


## 28. Typed models and referrals: `clikgate.referrals`

Every method in sections 28-32 and 34 returns a **typed model**. Customer-owned free-form data stays a map: link
`metadata`, referrer `attributes`, deep-link `deep_link_data`, code `metadata`.

| Language | Models | Optional arguments |
|---|---|---|
| Node | interfaces over the wire JSON (`snake_case` keys, as section 2), exported from the package root | an options object (`{ customerId, displayName }`) |
| Python | `TypedDict`s over the wire JSON (`snake_case` keys), exported from `clikgate` | keyword arguments (`customer_id=...`) |
| PHP | `final` readonly classes in `Clikgate\Model` with camelCase properties (`$referrer->customerId`). They implement `ArrayAccess` (reads the wire keys: `$referrer['customer_user_id']`), `JsonSerializable` and `toArray()` (the wire JSON plus the derived fields) | an array (`['customerId' => …]`) |
| Java | immutable classes with getters (`getCustomerId()`), `getRaw()` | builders |
| .NET | records (`CustomerId`), `Raw` | params records |

- **Same pipeline:** every method uses the hand-written request function: retries (section 6), idempotency keys on POST
  and PATCH (section 7), errors (section 5) and logging. Nothing changes on the wire.
- **Forward compatibility** (section 23.3): unknown fields are kept (Node and Python: the JSON as is; PHP: `toArray()`
  and `ArrayAccess`; Java and .NET: the raw JSON).
- **Typed names:** the wire field `customer_user_id` is the **customer ID** (canonical `customer_id`): Java
  `getCustomerId()`, .NET `CustomerId`, PHP `customerId`. A referral's `reward_snapshot` is `reward`
  (`getReward()`, `Reward`, `->reward`) and its `link.id` is `link_id` (`getLinkId()`, `LinkId`, `->linkId`). Node
  and Python keep the wire keys (`customer_user_id`, `reward_snapshot`, `link`) and **add** the customer ID under the
  typed name on a referrer and on a referral's `referrer` and `referee`: Node `referrer.customerId`,
  `referral.referrer.customerId`, `referral.referee.customerId` (null until the referee is identified); Python
  `customer_id` in the same places. Java `getReferrer().getCustomerId()`, .NET `Referrer.CustomerId`, PHP
  `->referrer->customerId`. These added keys are not part of the canonical conformance results.
- **Reward amounts** (section 8 rules for responses): a reward side's `amount_minor` (integer, minor units) stays as on
  the wire. When it has both `amount_minor` and `currency`, the SDK adds **`amount`**, the same amount in normal units
  as a decimal string with exactly the currency's ISO 4217 exponent of fraction digits: `50000 NGN` → `"500.00"`,
  `1500 JPY` → `"1500"`, `12345 KWD` → `"12.345"`. The currency is matched case-insensitively. Exponents other than 2:
  0 for `BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF`, 3 for `BHD IQD JOD KWD LYD OMR TND`, 4 for
  `CLF UYW` (the backend's ISO 4217 list); every other code has 2. No float is ever involved. Java and .NET expose
  `amount` as `BigDecimal` / `decimal` with that scale; their runners serialise it as the string above.

### 28.1 Methods

| Canonical | HTTP | Returns |
|---|---|---|
| `referrals.get_or_create_referrer(program_id, {customer_id, app_id?, display_name?, code?, external_code?})` | `POST /v1/referral-programs/{program_id}/referrers` `{customer_user_id, app_id?, display_name?, code?, external_code?}` | `Referrer` with **`created`**: `true` when the API answered `201`, `false` for `200` |
| `referrals.get_or_create_default_referrer({customer_id, app_id?, display_name?, code?, external_code?})` | `POST /v1/referral-programs/default/referrers` (same body) | the same `Referrer` with `created`, in the default programme |
| `referrals.get_referrer(referrer_id)` | `GET /v1/referrers/{id}` | `Referrer` |
| `referrals.find_referrer(program_id, {customer_id} \| {code})` | `GET …/referrers/by-user/{customer_id}` or `GET …/referrers/by-code/{code}` | `Referrer`, or **null on 404**; every other error throws |
| `referrals.get(referral_id)` | `GET /v1/referrals/{id}` | `Referral` |
| `referrals.list({program_id?, referrer_id?, referee_customer_id?, status?, from?, to?, limit?})` | `GET /v1/referrals` | an auto-paging iterator of `Referral` (section 11 pagination) |
| `referrals.list_page(same)` | `GET /v1/referrals` | one page `{object, data: Referral[], has_more, next_cursor}` |
| `referrals.qualify(referral_id, {reason})` / `referrals.disqualify(referral_id, {reason})` | `POST /v1/referrals/{id}/override` `{action: "qualify" \| "disqualify", reason}` | `Referral` |
| `referrals.complete_step(referral_id, {goal, occurred_at, value?, currency?})` | `POST /v1/referrals/{id}/steps` | `Referral` |
| `referrals.import_referrers(program_id, rows[{customer_id, external_code?, display_name?}])` | `POST …/referrers/import` `{referrers: [{customer_user_id, …}]}` | `Job[]`, one per batch |
| `referrals.block_referrer(referrer_id, {reason?})` | `POST /v1/referrers/{id}/block` (`{reason}` or `{}`) | `Referrer` |
| `referrals.unblock_referrer(referrer_id)` | `POST /v1/referrers/{id}/unblock` (no body) | `Referrer` |
| `referrals.update_referrer(referrer_id, {display_name?, external_code?, attributes?})` | `PATCH /v1/referrers/{id}` | `Referrer` |
| `referrals.pause_program(program_id)` / `referrals.resume_program(program_id)` | `POST /v1/referral-programs/{id}/pause` / `…/resume` (no body) | `ReferralProgram` |
| `referrals.archive_program(program_id)` | `DELETE /v1/referral-programs/{id}` (no body) | `ReferralProgram` (`status: "archived"`) |
| `referrals.restore_program(program_id)` | `POST /v1/referral-programs/{id}/restore` (no body) | `ReferralProgram` (`status: "paused"`) |
| `referrals.make_default_program(program_id, {app_id?})` | `POST /v1/referral-programs/{id}/make-default` (`{app_id}` or `{}`) | `ReferralProgram` |

| Language | Example |
|---|---|
| Node | `await clikgate.referrals.getOrCreateReferrer(programId, { customerId: user.id, displayName: user.name })` |
| Python | `clikgate.referrals.get_or_create_referrer(program_id, customer_id=user.id, display_name=user.name)` (also async) |
| PHP | `$clikgate->referrals->getOrCreateReferrer($programId, ['customerId' => $user->id, 'displayName' => $user->name])` |
| Laravel | `Clikgate::referrals()->getOrCreateReferrer(...)` |
| Java | `clikgate.referrals().getOrCreateReferrer(programId, GetOrCreateReferrerParams.builder().customerId(id).build())` |
| .NET | `await clikgate.Referrals.GetOrCreateReferrerAsync(programId, new GetOrCreateReferrerParams { CustomerId = id })` |

- **Java and .NET parameter types:** `GetOrCreateReferrerParams` (also for `get_or_create_default_referrer`),
  `UpdateReferrerParams` (section 28), `CreatePrivacyRequestParams` (section 30) and `RedeemCodeParams` (section 32).
  The other methods take plain arguments: `make_default_program` takes the programme ID and an optional app ID (Java
  `makeDefaultProgram(programId)` and `makeDefaultProgram(programId, appId)`, .NET `MakeDefaultProgramAsync(programId,
  appId: null)`).

- **The default programme.** Every organisation has a default programme in Live and one in Test (`is_default`
  true). It covers the website and every app, so it works before any programme is set up.
  - `get_or_create_default_referrer` puts the referrer in it without knowing its ID: the API reads `default` in place
    of the programme ID. With `app_id`, that app's own default programme is used when it has one (else the
    organisation default), and the referrer's link opens that app. `get_or_create_referrer` takes `app_id` too: it must
    be one of the programme's apps (`422 unknown_app`, param `app_id`).
  - Refusals (section 5): `404` when there is no default; `409 program_paused` or `409 program_archived` for a new
    referrer in a paused or archived programme (an existing referrer is still returned); `409 no_destination` while
    the organisation has neither a website nor an app; `422 unknown_app`.
  - A programme's `qualification` is null until a rule is chosen ("not set"): its referrals are recorded and reach
    `signed_up`, but never qualify, and `qualify` answers `409 qualification_not_set`.
- **Archive, restore and the default.** A programme is never deleted: `archive_program` (the API's `DELETE`) keeps
  its links and codes working, takes no new referrers or referrals and lets in-flight referrals finish.
  `restore_program` brings it back **paused** (`resume_program` makes it take referrals again), and never makes it
  the default. A paused programme keeps its links and codes working but takes no new referrers or referrals. `make_default_program` makes the programme the organisation's default for its mode, or with `app_id`
  that app's own default (the app must be in the programme's apps, else `422 unknown_app`); the previous default keeps
  running as a normal programme. The default (the organisation's or an app's) can't be archived: `409
  default_program`. Archived programmes can't be made the default (`409 program_archived`). Dashboard members need the
  Owner or Admin role (`403 owner_or_admin_required`); API keys need `links:write`.
- **One new user, one programme.** A new user is credited in one programme of the organisation only, the first whose
  link or code they used. A later attempt in another programme is a referral with status `already_referred` (final),
  `reason` `already_referred`, and `winning_referral_id` and `winning_program_id`, the referral and programme that
  got the credit. It earns nothing, and its webhook is `referral.already_referred` (section 29).

- **`get_or_create_referrer` codes:**
  - `code` is your own exact Clikgate code for a **new** referrer instead of a generated one, kept as sent. The API
    needs 3-32 letters, digits, `-` or `_` (otherwise `422 invalid_code`, an `InvalidRequestError`). It must be unique
    in the organisation whatever the case (other referrers' codes and external codes, and link codes): otherwise
    `409 code_taken` (param `code`), a `ConflictError` by section 5 (rule 11). A code that is 3-20 letters and digits
    once case, spaces, `-` and `_` are ignored can also be redeemed with `codes.redeem` (section 32).
  - `code` applies **only when the referrer is created**. An existing referrer is returned unchanged (`created`
    false), whatever `code` says.
  - `external_code` is an extra code from an older referral system. It keeps working alongside the Clikgate code
    (generated or `code`), and must differ from it. `update_referrer` can replace it later; the Clikgate `code` can't
    be changed after creation (the API's `PATCH` doesn't take it).
  - SDKs check neither locally: the API answers, and section 5 maps the error. Java `.code(...)`, .NET `Code`, Node
    `code`, Python `code=`, PHP `'code' => …`.
- **Arguments:** `customer_id` is sent as `customer_user_id` everywhere (the referrer rows of `import_referrers`, the
  `referee_customer_id` filter as `referee_customer_user_id`). Unset optional fields are omitted (section 4).
- **Local checks** (`InvalidRequestError`, `http_status` null, nothing sent): an empty `program_id`, `referrer_id`,
  `referral_id` or `customer_id` is `invalid_argument` (param the argument). An `app_id` given as an empty string is
  `invalid_argument` (param `app_id`). `find_referrer` needs exactly one of
  `customer_id` and `code` (`invalid_argument`, param `customer_id`). `complete_step` formats `value` as section 8
  (`invalid_value`).
- **`complete_step`:** `occurred_at` is **required**, because the API requires it: missing (null, absent or an empty
  string) it is a local `invalid_argument` with param `occurred_at`, and nothing is sent. It takes a datetime or an RFC
  3339 string, formatted as section 4. `goal` follows the goal key rule of the API (`^[a-z][a-z0-9_]{1,39}$`, checked
  by the server).
- **`list` dates:** `from` and `to` take a datetime or an RFC 3339 string, sent as section 4 query values.
- **`import_referrers` batches:** rows are sent in order in batches of **1000** (the API's limit), one request per
  batch, each with its own `Idempotency-Key` (a caller's key gets `-<batch index>` appended when there are several
  batches; one batch keeps it as is). The result is the list of `Job`s in order. An empty list sends nothing and
  returns `[]`. A failing batch throws; earlier batches stay submitted.
- **Never logged:** customer IDs, display names and attributes.

### 28.2 Models

**`Referrer`** (`object: "referrer"`): `id`, `program_id`, `customer_user_id` (the customer ID), `display_name`, `code`,
`external_code`, `link_id`, `url` (the code URL, else the short link), `short_url`, `status` (`active` \| `blocked`),
`blocked_reason`, `blocked_at`, `stats` (**`ReferrerStats`**: `clicks`, `installs`, `signups`, `in_progress`,
`qualified`, `disqualified`, `rejected`, and `referee_uninstall_rate_7d` (0 to 1, or null; absent until first
refreshed)), `attributes` (map), `leaderboard_opt_out`, `quality_score`, `quality_band`, `last_activity_at`,
`created_at`, `updated_at`, `livemode`; plus `created` on `get_or_create_referrer` results.

**`Referral`** (`object: "referral"`): `id`, `program_id`, `referrer_id`, `status`, `source`, `match_type`,
`current_step`, `steps_completed` (`[{index, goal?, identify?, completed_at, source_id?}]`), `step_deadline_at`,
`hold_until`, `qualified_at`, `disqualified_at`, `rejected_at`, `reason`, `reason_detail`, `reason_message`,
`fraud_flags`, `referee_uninstalled_after_qualification`, `program` `{id, name}`, `referrer` `{id, customer_user_id,
code}`, `referee` `{install_id, installation_id, customer_user_id}`, `link` (`{id}` or null), `click_id`,
`reward_snapshot` (**`RewardInfo`**, absent or null when the program had no reward information), `history?` (`[{from_status,
to_status, reason, actor, created_at}]`, when the API includes it), `winning_referral_id?` and `winning_program_id?`
(present only for status `already_referred`), `created_at`, `updated_at`, `livemode`. `status` is a plain string:
`installed`, `signed_up`, `in_progress`, `holding`, `qualified`, `disqualified`, `rejected` or `already_referred`.

**`ReferralProgram`** (`object: "referral_program"`): `id`, `name`, `status` (`active` \| `paused` \| `archived`),
`app_ids`, `link_domain`, `link_domain_id`, `link_defaults` (map), `code_format` (map), `code_url_patterns`,
`allow_manual_code_entry`, `manual_code_entry_window_days`, `client_link_creation`, `require_identity_token`,
`allow_probabilistic`, `attribution_window_days`, `qualification` (map, or **null** while not set), `fraud` (map),
`has_referrers`, `has_destination` (false while its links have nowhere to send people: `no_destination`), `reward`
(**`RewardInfo`** with amounts, absent or null), `is_default`, `default_for_app_id` (the
app this programme is the default for, or null), `locked` (true while the plan doesn't include referrals),
`archived_at`, `created_at`, `updated_at`, `livemode`. Java `isDefault()`, .NET `IsDefault`, PHP `->isDefault`.

**`RewardInfo`**: `referrer` and `referee` (each a **`RewardSide`** `{amount_minor?, currency?, description?,
amount?}`, absent when not set) and `note?`. Clikgate never pays rewards; this is for your records.

**`Job`** (`object: "job"`): `id`, `type`, `status`, `total`, `succeeded`, `failed`, `results` (`[{index?, ok?,
referrer_id?, link_id?, created?, url?, expires_at?, rows?, files?, run_id?, table?, deleted?, error?: {type, code, message?,
param?}}]`, only the keys that apply), `created_at`, `finished_at`, `livemode`.

### 28.3 Conformance

Suite `referrals`. Results are the wire objects plus `created` and `amount`:

| `call` | `args` | Canonical result |
|---|---|---|
| `referrals.get_or_create_referrer` | `program_id`, `customer_id`, `app_id?`, `display_name?`, `code?`, `external_code?` | the referrer + `created` |
| `referrals.get_or_create_default_referrer` | `customer_id`, `app_id?`, `display_name?`, `code?`, `external_code?` | the referrer + `created` |
| `referrals.get_referrer` | `id` | the referrer |
| `referrals.find_referrer` | `program_id`, `customer_id?`, `code?` | the referrer or `null` |
| `referrals.get` | `id` | the referral |
| `referrals.list` | `params?` (`program_id`, `referrer_id`, `referee_customer_id`, `status`, `from`, `to`, `limit`), `max_items?` | `{"items": [referral, …]}` |
| `referrals.list_page` | `params?` | the page |
| `referrals.qualify`, `referrals.disqualify` | `id`, `reason` | the referral |
| `referrals.complete_step` | `id`, `goal`, `occurred_at`, `value?`, `currency?` | the referral |
| `referrals.import_referrers` | `program_id`, `rows` (`[{customer_id, external_code?, display_name?}]`) | the list of jobs |
| `referrals.block_referrer` | `id`, `reason?` | the referrer |
| `referrals.unblock_referrer` | `id` | the referrer |
| `referrals.update_referrer` | `id`, `display_name?`, `external_code?`, `attributes?` | the referrer |
| `referrals.pause_program`, `referrals.resume_program`, `referrals.archive_program`, `referrals.restore_program` | `id` | the programme (`reward` with `amount`) |
| `referrals.make_default_program` | `id`, `app_id?` | the programme |

## 29. Typed webhook events

`webhooks.verify` / `verify_any` (section 14, with and without a client) return a **`WebhookEvent`**: `id`, `type`,
`api_version`, `created_at`, `organization_id`, `livemode` and `data` (the raw map, unchanged, so existing code keeps
working). It gains typed accessors that read `data.object`:

| Canonical | Event types | Gives |
|---|---|---|
| `as_referral()` | `referral.*` | `Referral` (section 28.2, with reward amounts) |
| `as_already_referred()` | `referral.already_referred` only | `ReferralAlreadyReferred` (`object: "referral"`): `id`, `program_id`, `referrer_id`, `status` and `reason` (both `already_referred`), `winning_referral_id`, `winning_program_id`, `created_at`. The event carries these IDs only, not the full referral; fetch it with `referrals.get` when you need more |
| `as_referrer()` | `referrer.*` | `Referrer` |
| `as_goal_event()` | `goal.completed`, `goal.reversed` (`goal.*`) | the goal event as webhooks show it: `object`, `id`, `goal`, `value`, `value_minor`, `currency`, `first_for_click`, `is_first_customer`, `link` `{id}`, `campaign` `{id}`, `clicked_at`, `occurred_at`, `status` (the attribution state), `received_as`, `goal_group` `{id, name}`, `reference` (absent in private mode), `person` `{id, label}` and `backfilled` (`goal.completed`) |
| `as_install()` | `install.*` | `Install` (section 32) |
| `as_payment()` | `payment.*` | `PaymentReport`: the payment report (`object: "payment_report"`, `id`, `provider`, `reference`, `source`, `goal`, `status`, `status_reason`, `click_id`, `installation_id`, `link_id`, `channel`, `confirmation`, `counted`, `goal_event_id`, `refunded_amount_minor`, `occurred_at`, `created_at`, `decided_at`, `expires_at`, `livemode`, …) |
| `as_device_change()` | `person.device_changed` | `DeviceChange` (`object: "device_change"`): `id` (`{device_change_id}:{kind}`), `device_change_id`, `person_id`, `customer_id`, `app_id`, `kind` (`switch` \| `second_device`), `from` and `to` (each `{platform, device_model}`; PHP `->from` / `->to`, Java `getFrom()` / `getTo()`, .NET `From` / `To`), `from_last_seen_at`, `to_first_open_at`, `gap_days` (null for a second device), `livemode` |
| `as_conversion()` | `conversion.*` | `Conversion` (`id`, `external_id`, `status`, `type`, `amount_minor`, `currency`, `reversed_amount_minor`, `click_id`, `link`, `campaign`, `metadata`, `goal`, `value`, `occurred_at`, `received_at`, `created_at`, `livemode`, …) |
| `as_customer_status_change()`, `as_segment_membership()` | `customer.status_changed`; `segment.entered`, `segment.left` | `CustomerStatusChange`, `SegmentMembership` (section 34.3) |
| `as_flow_entry()`, `as_flow_conversion()`, `as_flow_step_failure()`, `as_flow_action()` | `flow.entered`, `flow.exited`; `flow.converted`; `flow.step_failed`; `flow.action` | `FlowEntry`, `FlowConversion`, `FlowStepFailure`, `FlowAction` (section 36.3) |
| `as_uninstall_check_request()` | `installation.uninstall_check_requested` | `UninstallCheckRequest` (section 37.3) |
| `as_push_credential()` | `app.push_credentials_invalid` | `PushCredential` (section 39.3) |
| `as_send_request_failure()` | `send_request.failed` | `SendRequestFailure` (section 40.7) |
| `as_creator_reward()`, `as_creator_commission()`, `as_creator()`, `as_creator_user_link()`, `as_creator_milestone()` | `partner_reward.*`; `partner_earning.*`; `partner.*` except `partner.user_linked` and `partner.user_unlinked`; exactly those two; `partner_milestone.*` | `CreatorReward`, `CreatorCommission`, `Creator`, `CreatorUserLink`, `CreatorMilestone` (section 44.3) |

- **Matching** is by the type's family prefix (`referral.`, `referrer.`, `goal.`, `install.`, `payment.`,
  `conversion.`), so a newer type in a family (one this SDK release doesn't list) still gives the object. `app.reengaged`
  is not `install.*`. `as_device_change()` matches the one type `person.device_changed` (its object is a device change,
  not a person), and `as_already_referred()` the one type `referral.already_referred`. `as_referral()` also gives that
  event's object (it is a `referral.*` type), with only the fields above set. An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically.
- **A mismatch** (another family, or `data.object` not an object) gives **null** in Node, Python and PHP (`?Referral`,
  `Referral | null`, `Optional[Referral]`). Java and .NET also return `null` (`@Nullable`, nullable reference types), so
  the same `if` works everywhere and nothing throws for an event you didn't expect.
- **Names** (section 2 casing): Node `event.asReferral()`; Python `event.as_referral()`; PHP `$event->asReferral()`;
  Java `event.asReferral()`; .NET `event.AsReferral()`. The same for the other seven.
- **Shape:** Node returns a plain event object with the accessors as non-enumerable methods (so `JSON.stringify(event)` is
  unchanged). Python returns a `WebhookEvent`, a `dict` subclass (so `event["type"]` keeps working) with the accessors
  and read-only attributes `id`, `type`, `api_version`, `created_at`, `organization_id`, `livemode`, `data`. PHP
  returns `Clikgate\Model\WebhookEvent` with readonly properties (`->id`, `->type`, `->apiVersion`, …), `ArrayAccess`
  for the wire keys (`$event['type']`, `$event['data']['object']` keep working) and `toArray()`; the docs use
  `$event->type`.
- **Discriminated union** (Node and Python): `event.typed()` returns the same event typed as `TypedWebhookEvent`, a
  union discriminated by `type` whose `data.object` is typed per family (Node: `const e = event.typed(); if (e.type ===
  EventType.ReferralQualified) e.data.object.referrer`; Python: `e = event.typed()` narrowed by `e["type"] ==
  "referral.qualified"`). `referral.already_referred` has its own member, whose `data.object` is a
  `ReferralAlreadyReferred`. The union describes the raw `data`; the accessors add the derived fields (`amount`).

### 29.1 `EventType`

Every webhook event type the API sends, as **plain string constants** holding the wire string (`referral.qualified`),
never language enums that need unwrapping, so `event.type === EventType.ReferralQualified` (and the same comparison in
every language) is true for a `referral.qualified` event:

| Language | Constant | Kind |
|---|---|---|
| Node | `EventType.ReferralQualified` | PascalCase keys on a `const` object with string values; type `EventTypeValue` |
| Python | `EventType.REFERRAL_QUALIFIED` | a `str`-valued enum whose members compare equal to the string (`EventType.REFERRAL_QUALIFIED == "referral.qualified"`) |
| PHP | `EventType::ReferralQualified` | class constants holding strings (`final class Clikgate\Enum\EventType`; `EventType::all()` lists them) |
| Java | `EventType.REFERRAL_QUALIFIED` | `public static final String` |
| .NET | `EventType.REFERRAL_QUALIFIED` | `const string` |

 Names are the type
upper-cased with `.` and `_` as word breaks (`link.stats.hourly` → `LINK_STATS_HOURLY` / `LinkStatsHourly`). `type`
itself stays a plain string (PHP `$event->type`, Python `event.type` and `event["type"]`), so an event type added later
is never an error.

The list (121 types: the 112 webhooks of the vendored public OpenAPI, where `build-cases.mjs` fails on any difference, plus the nine creator rewards automation types of section 44.3, which it checks are not yet published there): `ab_test.likely_winner`, `alert.resolved`, `alert.triggered`, `app.push_credentials_invalid`,
`app.reengaged`, `app_banner.paused`, `app_banner.published`, `campaign.paused`, `campaign.resumed`,
`challenge.cancelled`, `challenge.ended`, `challenge.finalized`, `challenge.scheduled`, `challenge.started`,
`click.created`, `code.redeemed`, `conversion.attributed`, `conversion.reversed`, `conversion.unattributed`,
`credit_note.issued`, `customer.status_changed`, `domain.group_changed`, `domain.settings_updated`, `domain.status_changed`,
`flow.action`, `flow.converted`, `flow.entered`, `flow.exited`, `flow.step_failed`, `fraud.install_flagged`, `funnel.stuck`, `goal.completed`, `goal.reversed`, `identity.duplicate_detected`, `inapp_message.ended`, `inapp_message.paused`, `inapp_message.published`,
`install.attributed`, `install.attribution_updated`, `install.organic`, `install.uninstall_reverted`,
`install.uninstalled`, `installation.uninstall_check_requested`, `invoice.issued`, `invoice.paid`, `invoice.voided`, `job.completed`,
`leaderboard.period_closed`, `leaderboard.period_finalized`, `leaderboard.rank_changed`, `leaderboard.target_reached`,
`leaderboard.target_revoked`, `link.archived`, `link.created`, `link.destination_changed`, `link.expired`,
`link.flagged`, `link.paused`, `link.resumed`, `link.stats.hourly`, `link.updated`, `organization.deleted`,
`organization.feature_changed`, `organization.feature_data_purged`, `partner.approved`, `partner.user_linked`,
`partner.user_unlinked`, `partner_earning.approved`, `partner_earning.decision_needed`, `partner_earning.hold_extended`,
`partner_earning.rejected`, `partner_milestone.reached`, `partner_payout.paid`, `partner_reward.applied`,
`partner_reward.approved`, `partner_reward.delivery_failed`, `partner_reward.delivery_overdue`,
`partner_reward.delivery_requested`, `partner_reward.removed`, `partner_reward.reversed`, `payment.not_confirmed`, `payment.refunded`, `payment.rejected`, `payment.verified`,
`person.device_changed`, `privacy.request_completed`, `receipt.issued`, `referral.already_referred`, `referral.created`, `referral.disqualified`,
`referral.holding`, `referral.qualified`, `referral.referee_uninstalled`, `referral.rejected`,
`referral.step_completed`, `referrer.blocked`, `referrer.created`, `referrer.quality_changed`, `referrer.unblocked`,
`sale.matched`, `sale.refunded`, `segment.entered`, `segment.left`, `send_request.created`, `send_request.failed`, `skan.postback_received`, `subscription.activated`, `subscription.cancelled`,
`subscription.changed`, `subscription.expired`, `subscription.grace_started`, `subscription.renewed`,
`subscription.trial_converted`, `subscription.trial_ended`, `subscription.trial_extended`, `subscription.trial_started`,
`subscription.updated`, `usage.threshold_reached`, `webhook.test`, `webhook_endpoint.disabled`,
`whatsapp.conversation_attributed`.

### 29.2 Conformance

Suite `webhook_events`:

| `call` | `args` | Canonical result |
|---|---|---|
| `webhooks.typed` | the `webhooks.verify` args + `as` (`referral` \| `referrer` \| `goal_event` \| `install` \| `payment` \| `conversion` \| `device_change` \| `already_referred` \| `customer_status_change` \| `segment_membership` \| `flow_entry` \| `flow_conversion` \| `flow_step_failure` \| `flow_action` \| `uninstall_check_request` \| `push_credential` \| `send_request_failure` \| `creator_reward` \| `creator_commission` \| `creator` \| `creator_user_link` \| `creator_milestone`) | the typed object as wire JSON (with `amount`), or `null` on a mismatch |
| `webhooks.event_types` | — | `{"value": [every EventType wire string, sorted]}` |

## 30. Privacy requests: `clikgate.privacy`

| Canonical | HTTP | Returns |
|---|---|---|
| `privacy.create_request({type, subject_type, subject_id, app_id?})` | `POST /v1/privacy/requests` | `PrivacyRequest` (`202`); Java and .NET take `CreatePrivacyRequestParams` |
| `privacy.get_request(request_id)` | `GET /v1/privacy/requests/{id}` | `PrivacyRequest` |

- `type`: `access` \| `export` \| `delete` \| `erasure`. `subject_type`: `installation` \| `customer_user` \| `email` \|
  `phone` \| `person` \| `click`. The SDK sends them as given (a typed language offers the values as a string union or
  constants); the API validates.
- **`PrivacyRequest`** (`object: "privacy_request"`): `id`, `app_id`, `type`, `subject_type`, `status`, `result` (null
  until completed; an export's `{download_url, expires_at, installs, goal_name_events}`, or an erasure's counts per
  kind), `error`, `created_at`, `completed_at`, `livemode`.
- **Never logged:** the subject ID.
- Conformance suite `privacy`: `privacy.create_request` (`type`, `subject_type`, `subject_id`, `app_id?`) and
  `privacy.get_request` (`id`), each giving the request.

## 31. Links: typed inputs, the full model and more methods

- **Typed inputs:** `LinkCreateParams` (the API's `AddLinkSchema`) and `LinkUpdateParams` (`UpdateLinkSchema`). Node
  exports them as types (aliases of the generated ones); Python as `TypedDict`s taken as the first positional argument
  (`clikgate.links.create({"destination_url": …})`); PHP as array shapes. The existing map inputs keep working (Node
  `Record<string, unknown>` overloads, Python keyword arguments, PHP arrays, Java and .NET map overloads).
- **`Link`** has every `LinkInfoResponse` field (`urls`, `domain_group_id`, `click_id_param`, `utm_template`,
  `attribution_window_days`, `external_reference`, `campaign_id`, `end_goal_key`, `og_description`, `expires_at`,
  `paused_reason`, `kind`, `app_ids`, `deep_link_path`, `deep_link_data`, `app_behavior`, `ios_interstitial`,
  `referral_program_id`, `referrer_id`, `locked`, `locked_by`, `locked_at`, `open_in_app`, …). Existing fields and
  getters are unchanged.
- **PHP** link methods return `Clikgate\Model\Link` (and `LinkUpdateResult`, `LinkChangeRequest`, `LinkPage`) instead
  of arrays. They implement `ArrayAccess`, so `$link['short_url']` and `$result['change_request']['id']` keep working.

| Canonical | HTTP | Returns |
|---|---|---|
| `links.archive(id)` | `DELETE /v1/links/{id}` | `Link` (status `archived`) |
| `links.get_by_reference(reference)` | `GET /v1/links/by-reference/{reference}` | `Link` |
| `links.pause(id)` | `POST /v1/links/{id}/pause` (no body) | `Link` |
| `links.resume(id)` | `POST /v1/links/{id}/resume` (no body) | `Link` |

Conformance suite `links_more`: `links.archive` / `links.pause` / `links.resume` (`id`) and `links.get_by_reference`
(`reference`), each giving the link.

## 32. People, installs and codes

| Canonical | HTTP | Returns |
|---|---|---|
| `people.get(person_id)` | `GET /v1/people/{id}` | `Person` |
| `people.search(q)` | `POST /v1/people/search` `{q, cursor?}` | an auto-paging iterator of `PersonSummary` |
| `people.search_page(q, {cursor?, limit?})` | `POST /v1/people/search` `{q, cursor?, limit?}` | one page `{object, data: PersonSummary[], has_more, next_cursor}` |
| `people.set_label(person_id, label)` | `PATCH /v1/people/{id}` `{label}` | `Person` |
| `installs.get_by_customer(customer_id, {app_id?})` | `GET /v1/installs/by-customer-user/{customer_id}?app_id=` | `Install` |
| `installs.get_by_installation(installation_id, {app_id?})` | `GET /v1/installs/by-installation/{installation_id}?app_id=` | `Install` |
| `codes.redeem({external_id, code, channel, app_id?, occurred_at?, metadata?, subject?, agent_id?, location?})` | `POST /v1/codes/redeem` | `CodeRedemption` (`201`) |

- **`people.search` pages** use the body's `cursor` (not `starting_after`): the iterator sends `cursor = next_cursor`
  and stops when `has_more` is false or `next_cursor` is null. The search text goes in the body, never in the URL, and
  is never logged. Each page is a POST with its own idempotency key.
- **`app_id`** for installs: the API currently requires it (`422` otherwise). The SDK sends it when given and lets the
  API decide when it isn't.
- **`codes.redeem`:** `channel` is `ussd`, `sms_keyword`, `agent`, `pos`, `in_store`, `call_center`, `event`, `print`,
  `radio` or `other` (sent as given); `occurred_at` is formatted as section 4; `metadata` is a free-form map;
  `subject` (`{type, id?}`, the redeeming subject), `agent_id` (Node and PHP `agentId`) and `location` (`{country?,
  region?, city?, store_id?}`) are sent as given when present. Java and .NET take them on `RedeemCodeParams`.
- **.NET** people methods: `People.GetAsync`, `People.SearchAsync` (an `IAsyncEnumerable<PersonSummary>`),
  `People.SearchPageAsync` and `People.SetLabelAsync`.
- **`Person`** (`object: "person"`): `id`, `label`, `label_source`, `label_updated_at`, `customer_user_id`,
  `customer_user_id_hint`, `click_id`, `merged_into`, `created_at`, `last_seen_at`, `links`, `label_history`,
  `timeline`, `can_unmerge`, `progress?`, `livemode`. **`PersonSummary`**: `id`, `label`, `click_id`,
  `customer_user_id`, `last_seen_at`, `goals`, `goal_value_minor` (map of currency to minor units), `matched_on`,
  `app?`, `joined_via?`, `referrer?`, `referred_by?`, `livemode`.
- **`Install`** (`object: "install"`): the API's install (`id`, `app_id`, `installation_id`, `platform`,
  `first_open_at`, `attribution_status`, `match_type`, `click_id`, `link`, `customer_user_id`, `uninstall_status`,
  `uninstall_source` (`clikgate_push` \| `server_report`, or null; section 37), `person`, `livemode`, …).
- **`CodeRedemption`** (`object: "code_redemption"`): `offline_touch_id`, `code` `{code, kind, link_id, campaign_id,
  referrer_id, program_id}`, `referral` (a `Referral`, or null), `linked`, `referral_error` (`{code, message}` or
  null), `livemode`.
- Conformance suite `people_installs_codes`: `people.get` (`id`), `people.set_label` (`id`, `label`), `people.search`
  (`q`, `max_items?`; `{"items": […]}`), `people.search_page` (`q`, `cursor?`, `limit?`), `installs.get_by_customer`
  (`customer_id`, `app_id?`), `installs.get_by_installation` (`installation_id`, `app_id?`), `codes.redeem` (the fields
  above, `agent_id` in snake case).

## 33. Message signing: `clikgate.signing`

A business's own server signs every in-app message before it can be published; its app shows only messages that
server signed. The formats, the rules, the request checks and the vectors are **[`signing/SPEC.md`](signing/SPEC.md)**
(the reference is `@clikgate/signing`, in `server/signing/`). This section is what every server SDK adds on top: the
same seven options, with the same names in each language's style. Section numbers in brackets are of
`signing/SPEC.md` unless they say otherwise.

### 33.1 The seven options

| # | Option | Canonical name | Environment |
|---|---|---|---|
| 1 | Signing turns on by itself when keys are set | | `CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY`, `CLIKGATE_SIGNING_TEST_KEY` |
| 2 | Keys in code or configuration | `signing.key`, `signing.backup_key`, `signing.test_key` | |
| 3 | Key vault references in place of keys | the same three, holding `gcp-kms://…`, `aws-kms://…`, `azure-kv://…` | the same three variables |
| 4 | Rules | `signing.rules`: the path of the settings file or the settings as an object; none: the built-in rules | `CLIKGATE_SIGNING_RULES`, only when `rules` isn't given |
| 5 | The signing route | `signing.handler()`; `signing.request_key`, `signing.allowed_ips`, `signing.trusted_proxies` | `CLIKGATE_SIGNING_REQUEST_KEY`, `CLIKGATE_SIGNING_ALLOWED_IPS`, `CLIKGATE_SIGNING_TRUSTED_PROXIES`, each only when its option isn't given |
| 6 | Revocation | `signing.revoke('live')` | |
| 7 | One start-up line | | |

- **Environment variables are used only when no key is passed in code.** If any of `key`, `backup_key`, `test_key`
  is given, none of the three variables is read. The order is: the options, then the settings file's `keys`, then
  the environment; the first that has any key provides all of them (13). A framework's own configuration layer that
  is filled from the three variables (Laravel's config, Spring's properties) counts as the environment, and the
  start-up line says so.
- **A key option** takes one key as a text, several keys in one text (separated by commas, spaces, tabs or line
  breaks, as in the variables), or a list of such texts. Where a language's options are typed, the text form is the
  plain option and a list or a signing key of the application's own is a second, typed option.
- **Without keys, signing stays off:** no connection and no log line above debug level. `signing.handler()` still
  returns a route, in every SDK: it answers `503 signing_off` (15). Mounting the route never fails because the keys
  aren't there.
- **With keys, signing is on with no other code:** the client opens the outgoing connection (14) with its own API
  key, base URL, proxy, User-Agent and logger. It opens no port and adds no route.
- `signing.enabled: false` keeps signing off whatever is set.
- **Settings as an object** (`signing.rules`): a value that is null (`None`, `nil`, `undefined`) is a setting that
  wasn't given. The name of such settings, in `signing.status()` and in every answer, is `sha256:` and the SHA-256 of
  their canonical JSON (9).
- **`signing.revoke('live', organization?)`** makes the notice, sends it to Clikgate
  (`POST /v1/signing/revocations`) and returns it with `sent`. When sending fails, the error is logged, `sent` is
  false, and `signing.submit_revocation(notice)` sends the same notice again. The organisation is the first of: the
  argument, `organization` of the settings, `organization_id` of `GET /v1/server-sdk/config` (section 12 of this
  document).
- **Delivery settings and withdrawals need no code.** A signer answers the purposes `settings` and `withdraw`
  (`signing/SPEC.md` 4a, 5a, 7.5) like any other request: the organisation's limits, quiet screens and web
  domains are signed inside the ceilings of `delivery` in its settings (file or object), and a withdrawal is
  signed at once. An SDK adds no option and no method for either.
- Also: `signing.approve` (the approval callback, 12), `signing.on_decision`, `signing.status()` (key IDs, the
  mode, the rules; never a key), `signing.approvals.handler()` (the review page, 12).
- **The approval callback's two answers take the hash the caller kept.** The request a callback is given has
  `approve(documents_sha256, approver?)` and `refuse(documents_sha256, approver?)`, in each language's own
  spelling. The first argument is required, and is the value the organisation's own tool stored when a person
  decided. An SDK never fills it in from the request in front of it: an answer counts only when the two are
  the same (12).

### 33.2 Names per language

| Canonical | Node / TypeScript | Python | PHP | Laravel | Java | Spring Boot | .NET | Go |
|---|---|---|---|---|---|---|---|---|
| `signing.key` | `signing: { key }` | `signing={"key": …}` | `'signing' => ['key' => …]` | `clikgate.signing.key` | `.signing(s -> s.key(…))` | `clikgate.signing.key` | `Signing.Key` | `clikgate.WithSigning(signing.Options{Key: …})` |
| `signing.backup_key` | `backupKey` | `backup_key` | `backupKey` | `backup_key` | `backupKey(…)` | `backup-key` | `BackupKey` | `BackupKey` |
| `signing.test_key` | `testKey` | `test_key` | `testKey` | `test_key` | `testKey(…)` | `test-key` | `TestKey` | `TestKey` |
| `signing.rules` | `rules` | `rules` | `rules` | `rules` | `rules(…)` | `rules` | `Rules` | `Rules` |
| `signing.request_key` | `requestKey` | `request_key` | `requestKey` | `request_key` | `requestKey(…)` | `request-key` | `RequestKey` | `RequestKey` |
| `signing.allowed_ips` | `allowedIps` | `allowed_ips` | `allowedIps` | `allowed_ips` | `allowedIps(…)` | `allowed-ips` | `AllowedIps` | `AllowedIPs` |
| `signing.trusted_proxies` | `trustedProxies` | `trusted_proxies` | `trustedProxies` | `trusted_proxies` | `trustedProxies(…)` | `trusted-proxies` | `TrustedProxies` | `TrustedProxies` |
| `signing.handler()` | `clikgate.signing.handler()` (Fetch handler, with `.express` and `.node`) | `clikgate.signing.handler()` (plus Django, Flask and Starlette views) | `$clikgate->signing->handler()` (PSR-15) | `Route::clikgateSigning('/clikgate/sign')` | `clikgate.signing().handler()` (a servlet) | a controller at `clikgate.signing.path` | `app.MapClikgateSigning("/clikgate/sign")` | `client.Signing.Handler()` (an `http.Handler`) |
| `signing.revoke('live')` | `clikgate.signing.revoke('live')` | `clikgate.signing.revoke("live")` | `$clikgate->signing->revoke('live')` | `Clikgate::signing()->revoke('live')` | `clikgate.signing().revoke(SigningKeyRole.LIVE)` | the bean's `signing().revoke(…)` | `client.Signing.RevokeAsync(SigningKeyRole.Live)` | `client.Signing.Revoke(ctx, "live", "")` |

```ts
// Node: nothing to write when the three variables are set. To change the rules:
const clikgate = new Clikgate({ signing: { rules: './clikgate-signing.yaml' } });
// A backend without a long-lived process uses the route instead:
app.post('/clikgate/sign', clikgate.signing.handler().express);
```

### 33.3 Rules for every port

- **Port the core as it is.** Canonical JSON, key text, signatures, documents, the settings file reader, the rules,
  the request checks and the refusal sentences behave exactly as the reference, and the port runs **every** vector
  file of `conformance/vectors/signing/` in its unit tests (`signing/SPEC.md` 20; `signing/test/vectors.test.ts` is
  the runner to copy). The same cases pass in every SDK and in the standalone service.
- **Never the runtime's Unicode.** Folding, lowercasing, what a space, a digit or a letter is, and what a phone
  accepts as a name come from `fold.json` and `data.json`. A port uses no normalisation, case mapping, locale or
  character class of its runtime in anything that decides (`signing/SPEC.md`, "Conventions"), so two versions of
  one runtime can't disagree about a text. A port's regular expressions match ASCII only where the reference's do.
- **Lengths are counted in code points,** and objects are walked in canonical key order, whatever the language's
  own strings and maps do.
- **A request is JSON read by value** (7.1): `1.0` is the integer 1, the last of two equal keys counts, and `NaN`,
  `Infinity`, an escape for half of a surrogate pair and a byte order mark before the text are refused. A port
  whose JSON library differs on any of these puts its own reader in front. The method and header names of the
  route are compared with `A` to `Z` read as `a` to `z` only (15), never with the runtime's own case mapping.
- **Keep it apart.** The signing code depends on nothing else in the SDK except the HTTP transport, the logger and
  the clock, so it can be read and audited on its own.
- **Use the platform's own audited crypto**, never a hand-written signer: Node `node:crypto`; Python the
  `cryptography` package (the extra `clikgate[signing]`); PHP `ext-sodium` and `ext-openssl`; Java the JDK
  (Ed25519 from Java 15; on Java 8 to 14, Bouncy Castle when it is on the classpath); .NET `ECDsa` for P-256 and a
  maintained library for Ed25519, in a signing assembly of its own. When the library a key needs is missing,
  construction fails with `ConfigurationError` `signing_unavailable`, which names what to install.
- **Errors** are `ConfigurationError` at construction (section 5 of this document), with these codes:
  `signing_key_invalid`, `signing_key_wrong_slot`, `signing_key_not_listed`, `signing_rules_invalid`,
  `signing_approval_not_set_up`, `signing_request_key_invalid`, `signing_allowed_ips_invalid`,
  `signing_vault_unavailable`, `signing_unavailable`, and `signing_no_keys` from `revoke` when there is no backup
  key or no main key to revoke. Everything that can be checked without the network is checked in the constructor.
- **A key in a vault** is read when signing starts. An SDK whose constructor can wait for that call raises
  `signing_vault_unavailable` from the constructor (Python, PHP, Java, .NET). An SDK whose constructor can't
  (Node) makes the client, logs the error, and fails `signing.ready()` with it. Either way that process signs
  nothing: it doesn't connect out, and its route answers `503 signing_unavailable` (13).
- **No key in any form.** Secret keys, the request key, the API key and vault credentials are kept where no string
  form or serialisation of the client, the signer, a key or an options object reaches them: not a debugger's or an
  inspector's output, `toString`, `repr`, `var_dump`, JSON, a serialiser, a copy, or the values an error reporter
  captures from a stack. Every configuration error goes through the redaction rule of 9. Each port tests this.
- **Never logged:** secret keys, the request key, vault credentials, documents, message text, and a publisher's
  email (a decision's log line names the publisher by ID).
- **The outgoing connection** uses the SDK's request function (section 16 of this document), so there is no second
  HTTP stack; a poll never keeps the process alive (section 9.3 of this document); `close()` stops it. Every call
  has a deadline for the whole call and a bound on the answer (14), requests are decided one after another, and a
  request for a mode the API key doesn't cover is refused (`mode_not_served`).
- **PHP** has no long-lived process under FPM: the outgoing connection runs from a worker command
  (`vendor/bin/clikgate-signer`, `php artisan clikgate:signer`) that polls, by default without waiting and with a
  second between empty polls (`--wait=0..25`); the route is the other way.
- **The route** needs the bytes of the body. An adapter for a framework that has already parsed the body answers
  `400 raw_body_required` and says where to mount the route (15).
- **A signed preview comes back as text.** The answer to a request with the purpose `preview` carries
  `signed_documents`, the documents with the end the signer wrote into them (7.2). An SDK passes the answer on
  as the core made it, on the outgoing connection and on the route, and never rebuilds it from the request.
- **The start-up line** (13) is logged once per process at info level, and the SDK's default logger shows it even
  though it otherwise shows warnings and above (section 15 of this document): it is the proof that signing is on.
  It is logged when the process first starts taking requests: when the client starts to poll, or, in a process
  that doesn't poll (PHP under FPM), when the route's handler is first made. Its last part is `outgoing connection`,
  `outgoing connection and signing route` (the process polls and a request key is set) or `signing route` (it
  doesn't poll).
- **The warnings** that follow the start-up line are the three of 13, with their codes
  (`signing_automatic_mode`, `signing_app_paths_open`, `signing_wildcard_without_link_domains`).
- **Key vaults:** an SDK may call the vault through the cloud's own client library as an optional dependency, or
  through its REST API as the reference does; either way the adapter passes `vaults.json` and verifies every
  signature it gets back.

## 34. Customers and segments: `clikgate.customers`, `clikgate.segments`

The Customer Trail: for each of your customers, how they first arrived, what they did since and what they have paid so
far (confirmed payments only, never a forecast), by **your own customer ID** (the one `identifyUser` and the app SDKs
send). Segments are named groups of customers defined by rules; membership updates by itself. Both need the Growth plan
or above and are turned on per organisation. Every method returns a typed model (section 28) and uses the hand-written
request function (retries, idempotency keys on POST and PATCH, errors, logging).

### 34.1 Methods

| Canonical | HTTP | Returns |
|---|---|---|
| `customers.get(customer_id)` | `POST /v1/customers/lookup` `{customer_id}` | `Customer` |
| `customers.list({customer_id?, filters?, view_id?, sort?, limit?})` | `POST /v1/customers/search` (same body, plus `cursor`) | an auto-paging iterator of `Customer` |
| `customers.list_page({customer_id?, filters?, view_id?, sort?, limit?, cursor?})` | `POST /v1/customers/search` | one page, `CustomerPage` |
| `customers.timeline(customer_id, {before?, limit?})` | `POST /v1/customers/timeline` `{customer_id, before?, limit?}` | one page, `CustomerTimeline` |
| `customers.set_attributes(customer_id, attributes)` | `POST /v1/customers/attributes` `{customer_id, attributes}` | `Customer` |
| `customers.delete(customer_id)` | `POST /v1/customer-deletions` `{customer_id}` | `CustomerDeletion` (`201`) |
| `customers.get_deletion(deletion_id)` | `GET /v1/customer-deletions/{deletion_id}` | `CustomerDeletion` |
| `segments.list()` | `GET /v1/segments` | `SegmentList` (every segment; not paged) |
| `segments.get(segment_id)` | `GET /v1/segments/{segment_id}` | `Segment` |
| `segments.create({name, rules?, description?, kind?})` | `POST /v1/segments` | `Segment` (`201`) |
| `segments.update(segment_id, {name?, description?, rules?})` | `PATCH /v1/segments/{segment_id}` | `Segment` |
| `segments.delete(segment_id)` | `DELETE /v1/segments/{segment_id}` | nothing (`204`): Node `void`, Python `None`, PHP `void`, Java `void`, .NET `Task` |
| `segments.members(segment_id, {limit?})` | `GET /v1/segments/{segment_id}/members` | an auto-paging iterator of `SegmentMember` (section 11 pagination: `starting_after = next_cursor`) |
| `segments.members_page(segment_id, {limit?, starting_after?})` | `GET /v1/segments/{segment_id}/members` | one page, `SegmentMemberPage` |
| `segments.summary(segment_id)` | `GET /v1/segments/{segment_id}/summary` | `SegmentSummary` |

| Language | Example |
|---|---|
| Node | `const customer = await clikgate.customers.get(user.id)` |
| Python | `customer = clikgate.customers.get(user.id)` (also async) |
| PHP | `$customer = $clikgate->customers->get($user->id)` |
| Laravel | `Clikgate::customers()->get($user->id)` |
| Java | `Customer customer = clikgate.customers().get(user.getId())` |
| .NET | `var customer = await clikgate.Customers.GetAsync(user.Id)` |

- **Customer IDs go in request bodies only.** Every method that takes a customer ID sends it in the JSON body, never in
  a path or a query string, so it never reaches access logs, proxies or URLs. The SDKs never write a customer ID to a
  log line, an error message or an exception text of their own; local errors name the **argument**
  (`customer_id`), never its value. Results carry the IDs (they are your own data).
- **Paging:**
  - `customers.list` pages with the body's `cursor` (as `people.search`, section 32): the iterator sends
    `cursor = next_cursor`, keeps the other fields, and stops when `has_more` is false or `next_cursor` is null. Each
    page is a POST with its own idempotency key. `limit` is 1-100 (default 25).
  - `customers.timeline` returns one page, newest first; the next page is `timeline(customer_id, {before:
    page.next_cursor})`. `before` takes a datetime or an RFC 3339 string (section 4); `limit` is 1-500 (default 100).
  - `segments.members` follows section 11 (`limit` 1-100, `starting_after`). `total` on each page is the exact
    number of members.
- **`customers.list` fields:** `customer_id` (an exact match, the only search), `filters`, `view_id` (a saved view,
  `ctv_…`), `sort` (`-last_activity_at` by default; also `last_activity_at`, `-first_seen_at`, `first_seen_at`,
  `-paid_minor`, `paid_minor`, `-payments_count`, `payments_count`), `limit`. Unset fields are omitted.
- **Filters** (`CustomerFilters`, every field optional, sent with its wire name): `status` (list of `new`,
  `first_time_buyer`, `repeat`, `inactive`), `first_channel`, `campaign_id`, `link_id`, `partner_id`, `referrer_id`,
  `country` (lists of strings, up to 50 each), `platform` (list of `ios`, `android`, `web`), `referred`,
  `app_installed` (booleans), `tag` (list of up to 20 tags, 1 to 40 characters each: customers with any of them, compared
  without case; a malformed tag is `422 invalid_tag`, one that looks like a contact detail `422 tag_not_allowed`),
  `segment_id`, `first_seen_from`, `first_seen_to`, `last_activity_from`,
  `last_activity_to` (dates, `YYYY-MM-DD`), `payments_min`, `payments_max`, `paid_min_minor`, `paid_max_minor`
  (integers ≥ 0). Node, Python and PHP take a map with the wire keys (typed as `CustomerFilters` in Node and Python,
  an array shape in PHP); Java takes `CustomerFilters.builder()` (`status(…)`, `firstSeenFrom(…)`, …) and .NET a
  `CustomerFilters` record (`Status`, `FirstSeenFrom`, …). Dates given as date objects (`LocalDate`, `DateOnly`,
  Python `date`) are sent as `YYYY-MM-DD`; strings are passed through.
- **`customers.set_attributes`:** `attributes` is a map of up to **50** attributes per customer; a `null` value
  removes that attribute and is **sent as `null`** (an explicit null, section 4). Names are short code names
  (`^[a-z][a-z0-9_]{0,39}$`); values are text up to 100 characters, numbers or true/false. The API refuses, with
  `422 attribute_not_allowed` (`InvalidRequestError`, `param` `attributes.<name>`; the message never repeats the
  value): values that look like an email address, a phone number, a BVN or NIN (11 digits), a card number (13 to 19
  digits passing the Luhn check) or a bank account number (10 digits), and names that name a person or contact
  details (`name`, `first_name`, `email`, `phone`, `address`, `bvn`, `dob`, …). More than 50 is
  `422 too_many_attributes`. The SDK checks neither locally: the API answers. The timeline records which attributes
  changed, never their values. Never store names or contact details as attributes.
- **`customers.delete`** removes the customer's trail row, events, attributes and segment memberships at once and
  keeps a confirmation record (`CustomerDeletion`, without the ID). Their earlier `customer.status_changed` and
  `segment.*` events lose the ID (`customer_id: null`). To erase the underlying clicks, installs and goal events too,
  use a privacy request (section 30).
- **`segments.create` / `update`:** `rules` is a map, `{"match": "all" | "any", "conditions": [...]}`, groups one
  level deep, up to 30 conditions (the API's Segments guide lists the condition types). It is sent as given. In
  `update`, unset fields are omitted and an explicit `null` `description` is sent as `null` (clears it). Java
  `UpdateSegmentParams.builder()` (`.description(null)` sends null), .NET `UpdateSegmentParams` (a property set to
  `null` is sent as null; unset properties are omitted), Node and Python `null` / `None`, PHP `null` in the array.
  Java and .NET take `CreateSegmentParams` for `create`.
- **Local checks** (`InvalidRequestError`, `http_status` null, nothing sent): an empty `customer_id`, `deletion_id` or
  `segment_id` is `invalid_argument` (param the argument); `attributes` that isn't a map (null, a list) is
  `invalid_argument` (param `attributes`); `segments.create` without `name`, or without `rules` for a rules segment (`kind` unset or `rules`), is
  `invalid_argument` (param that field). A manual group (`kind: "manual"`, section 35) takes no rules.
- **Errors from the API** (section 5): `403 plan_required`, `403 customer_trail_unavailable`,
  `403 segments_unavailable` (the feature is off for the organisation) and `403 segment_limit_reached` are
  `PermissionError`s; `404 customer_not_found` is a `NotFoundError`; `422 private_mode` (searching by customer ID in
  private mode), `422 attribute_not_allowed`, `422 too_many_attributes` and `422 personal_data_not_allowed` (a
  segment rule's attribute value that looks like personal data) are `InvalidRequestError`s; `409 segment_in_use` (a
  segment another segment uses) is a `ConflictError`.
- **Never logged:** customer IDs, attribute names and values, segment rules.

### 34.2 Models

**`Customer`** (`object: "customer"`): `id` (the Customer Trail id, `ctm_…`), `customer_id` (your customer ID; null in
private mode), `customer_id_verified`, `first_arrived_from` (`{channel, campaign_id, link_id, partner_id}`),
`referred`, `referred_by` (`{referrer_id, customer_id}` or null), `first_seen_at`, `identified_at`, `app_installed`
(null without an app), `app_platform`, `app_language`, `country`, `confirmed_payments`, `paid_so_far`
(`{amount_minor, currency}`: confirmed payments so far in the reporting currency), `paid_by_currency` (map of currency
to minor units), `first_payment_at`, `last_payment_at`, `average_payment_minor`, `goals_reached`, `friends_referred`,
`friends_referred_paid`, `inapp_seen`, `inapp_tapped`, `last_activity` (`{type, at, goal_key?, link_id?, message_id?,
platform?}` or null), `status` (`{key, name, changed_at}`; `key` is `new`, `first_time_buyer`, `repeat` or
`inactive`, `name` the organisation's own name for it), `segments` (`[{id, name}]`, on `get` and `set_attributes`),
`attributes` (map, on `get` and `set_attributes`), `tags` (list of strings, or null; section 35), `livemode`. Java `getCustomerId()`, .NET `CustomerId`, PHP
`->customerId`.

**`CustomerPage`** (`object: "list"`): `data` (`Customer[]`), `has_more`, `next_cursor`, `columns` (the columns this
organisation has) and `private_mode`.

**`CustomerTimeline`** (`object: "customer_timeline"`): `customer` (the `ctm_` id), `identified_at`,
`first_payment_at` (where the "first payment" divider goes), `data` (**`TimelineEntry`**: `type`, `occurred_at`, `day`
(the day in the organisation's time zone, its `timezone` setting; UTC when unset), `source` (`app`, `web`, `server`, `payment_provider` or `clikgate`), `before_sign_up`,
`after_first_payment`, `details` (map, IDs only)), `has_more`, `next_cursor`, `livemode`. Entry types are plain
strings: `click`, `install`, `app_open`, `link_arrival`, `goal`, `payment`, `referred`, `referral_made`, `inapp_seen`,
`inapp_tapped`, `signed_up`, `status_changed`, `segment_entered`, `segment_left`, `attributes_changed`,
`tags_changed`, `custom_event`, and any added later.

**`CustomerDeletion`** (`object: "customer_deletion"`): `id`, `status` (`pending` \| `done`), `requested_at`, `due_by`,
`completed_at`, `backups_clear_by`, `removed` (map of kind to count), `livemode`.

**`Segment`** (`object: "segment"`): `id` (`seg_…`), `name`, `description`, `kind` (`rules` or `manual`, section 35;
`rules` when absent), `rules` (map; empty for a manual group), `ready_made` (the ready-made
segment it started as, or null), `time_based` (rechecked every hour), `size` (customers in it now, **always the exact
number**, 0 to 9 too), `size_text` (`"1,204 customers now"` or `"3 customers now"`), `size_updated_at`, `last_recount_at`,
`created_at`, `updated_at`, `livemode`.

**`SegmentList`** (`object: "list"`): `data` (`Segment[]`), `limit` (segments the plan allows, or null) and `used`.

**`SegmentMember`** (`object: "segment_member"`): `customer` (the `ctm_` id), `customer_id`, `joined_at`, `livemode`.
**`SegmentMemberPage`** (`object: "list"`): `data`, `has_more`, `next_cursor`, `total`.

**`SegmentSummary`** (`object: "segment_page"`): `segment` (`Segment`), `size_history` (`[{day, size}]`, oldest first;
`size` is the exact number), `last_7_days` and `last_30_days` (`{joined, left, withheld}`; the exact numbers, and `withheld` is always empty), `sample` (up to
10 `{customer, customer_id}`, whatever the size), `where_used` (`{inapp_messages: [{id, name, as}], segments: [{id, name}], export_schedules: [{id,
name}], webhook_endpoints}`), `livemode`.

`size`, `joined` and `left` keep their nullable types so existing code still compiles; the API sends a number.

Unknown fields are kept (section 23.3).

### 34.3 Webhook events

Three typed events (section 29), with accessors on `WebhookEvent`:

| Canonical | Event types | Gives |
|---|---|---|
| `as_customer_status_change()` | `customer.status_changed` only | **`CustomerStatusChange`** (`object: "customer_status_change"`): `customer_id`, `status`, `previous_status` (null for the first change), `occurred_at`, `livemode` |
| `as_segment_membership()` | `segment.entered` and `segment.left` only | **`SegmentMembership`** (`object: "segment_membership"`): `customer_id`, `segment_id`, `occurred_at`, `livemode` |

- They match their exact types (not the family prefix), so a later `customer.*` or `segment.*` event about something
  else never gives a wrong object; another type, or a `data.object` that isn't an object, gives null.
- `customer_id` is null after the customer was deleted (`customers.delete`), also on a retry of an earlier delivery.
- `customer.status_changed` is not sent in private mode. A customer's first status isn't a change.
- Names: Node `event.asCustomerStatusChange()`, `event.asSegmentMembership()`; Python `as_customer_status_change()`,
  `as_segment_membership()`; PHP `$event->asCustomerStatusChange()`; Java `event.asCustomerStatusChange()`; .NET
  `event.AsCustomerStatusChange()`. The discriminated union (Node and Python `event.typed()`) has a member for
  `customer.status_changed` and one for `segment.entered` / `segment.left`.
- `EventType` gains `CUSTOMER_STATUS_CHANGED`, `SEGMENT_ENTERED`, `SEGMENT_LEFT` (and the in-app message events
  `INAPP_MESSAGE_PUBLISHED`, `INAPP_MESSAGE_PAUSED`, `INAPP_MESSAGE_ENDED`, which stay untyped maps).
- An existing webhook endpoint receives these only once you add them to its subscribed events (Developers › Webhooks
  in the dashboard); endpoints subscribed to every event get them automatically.

### 34.4 Conformance

Suite `customers_segments` (and `webhook_events` for the accessors). Results are the wire objects:

| `call` | `args` | Canonical result |
|---|---|---|
| `customers.get` | `customer_id` | the customer |
| `customers.list` | `params?` (`customer_id`, `filters`, `view_id`, `sort`, `limit`), `max_items?` | `{"items": [customer, …]}` |
| `customers.list_page` | `params?` (the same plus `cursor`) | the page |
| `customers.timeline` | `customer_id`, `before?` (a string or `{"$datetime": …}`), `limit?` | the timeline page |
| `customers.set_attributes` | `customer_id`, `attributes` | the customer |
| `customers.delete` | `customer_id` | the deletion |
| `customers.get_deletion` | `id` | the deletion |
| `segments.list` | — | the segment list |
| `segments.get`, `segments.summary` | `id` | the segment, the summary |
| `segments.create` | `name`, `rules?`, `description?`, `kind?` | the segment |
| `segments.update` | `id`, `name?`, `description?` (a `null` here is sent as null), `rules?` | the segment |
| `segments.delete` | `id` | `null` |
| `segments.members` | `id`, `limit?`, `max_items?` | `{"items": [member, …]}` |
| `segments.members_page` | `id`, `limit?`, `starting_after?` | the page |
| `webhooks.typed` | `as`: `customer_status_change` \| `segment_membership` | the object or `null` |

---

## 35. Tags, manual groups, exports and question answers

Four additions to the Customer Trail and segments (section 34), and a new resource for the answers people give to the
question blocks of in-app messages. Every method returns a typed model (section 28) or the CSV text (section 4), and
uses the hand-written request function (retries, idempotency keys on POST, errors, logging). Customer IDs go in request
bodies only, never in a path or a query string, and the SDKs never log them (section 34.1).

### 35.1 Methods

| Canonical | HTTP | Returns |
|---|---|---|
| `customers.set_tags(customer_id, {add?, remove?})` | `POST /v1/customers/tags` `{customer_id, add?, remove?}` | `Customer` |
| `customers.list_tags()` | `GET /v1/customers/tags` | `TagList` (up to 200, most used first; not paged) |
| `customers.export({customer_id?, filters?, view_id?, columns?})` | `POST /v1/customers/export` | the CSV text |
| `segments.create({name, kind: "manual", description?})` | `POST /v1/segments` | `Segment` (`201`), a manual group |
| `segments.add_members(segment_id, customer_ids)` | `POST /v1/segments/{segment_id}/members` `{customer_ids}` | `GroupMembersChange` |
| `segments.remove_members(segment_id, customer_ids)` | `POST /v1/segments/{segment_id}/members/remove` `{customer_ids}` | `GroupMembersChange` |
| `question_answers.list(message_id, {question_id?, limit?})` | `GET /v1/question-answers?message_id=…` | an auto-paging iterator of `QuestionAnswer` (section 11 pagination: `starting_after = next_cursor`) |
| `question_answers.list_page(message_id, {question_id?, limit?, starting_after?})` | `GET /v1/question-answers?message_id=…` | one page, `QuestionAnswerPage` |
| `question_answers.lookup(customer_id, {message_id?, limit?})` | `POST /v1/question-answers/lookup` `{customer_id, message_id?, limit?, starting_after?}` | an auto-paging iterator of `QuestionAnswer` (the body's `starting_after = next_cursor`) |
| `question_answers.lookup_page(customer_id, {message_id?, limit?, starting_after?})` | `POST /v1/question-answers/lookup` | one page, `QuestionAnswerPage` |
| `question_answers.summary(message_id)` | `GET /v1/question-answers/summary?message_id=…` | `QuestionSummary` |
| `question_answers.export(message_id)` | `GET /v1/question-answers/export?message_id=…` | the CSV text |

| Language | Example |
|---|---|
| Node | `await clikgate.segments.addMembers(groupId, [user.id])`, `clikgate.questionAnswers.summary(messageId)` |
| Python | `clikgate.segments.add_members(group_id, [user.id])`, `clikgate.question_answers.summary(message_id)` |
| PHP | `$clikgate->segments->addMembers($groupId, [$user->id])`, `$clikgate->questionAnswers->summary($messageId)` |
| Laravel | `Clikgate::segments()->addMembers($groupId, [$user->id])`, `Clikgate::questionAnswers()->summary($messageId)` |
| Java | `clikgate.segments().addMembers(groupId, List.of(user.getId()))`, `clikgate.questionAnswers().summary(messageId)` |
| .NET | `await clikgate.Segments.AddMembersAsync(groupId, new[] { user.Id })`, `await clikgate.QuestionAnswers.SummaryAsync(messageId)` |
| Go | `client.Segments.AddMembers(ctx, groupID, []string{user.ID})`, `client.QuestionAnswers.Summary(ctx, messageID)` |

- **Tags:** `customers.set_tags` adds and removes tags in one call (up to 20 each per call, up to 50 per customer, up to
  40 characters each: letters, digits, spaces and `-_.:`). Unset lists are omitted. The answer is the customer, with
  `tags`. The timeline records a `tags_changed` entry. The API refuses: no tags at all (`422 no_tags`), a malformed tag
  (`422 invalid_tag`), a tag that looks like an email address, a phone number or another contact detail
  (`422 tag_not_allowed`), more than 50 tags (`422 too_many_tags`), and private mode (`422 private_mode`). The SDK
  checks none of these locally. Never store names or contact details as tags. `customers.list_tags` gives the tags in
  use (**`TagList`**, `object: "list"`, `data`: **`TagCount`** `{tag, customers, customers_text}`, `customers` null when
  fewer than 10), most used first, up to 200, without customer IDs. `filters.tag` (section 34.1) finds the customers
  with a tag in `customers.list`, `customers.export` and saved views.
- **Exports:** `customers.export` gives the Customer Trail CSV of the list as the dashboard shows it: a saved view's
  filters (`view_id`, `ctv_…`) with `filters` on top, the customer ID search if any, and `columns` in order (1 to 30;
  default `customer_id`, `status`, `first_channel`, `confirmed_payments`, `paid_so_far_minor`, `currency`). The
  columns are the shared enum **`ExportColumn`** (section 23), generated from the public document's `columns` enum
  (21 values, `customer_id` to `last_activity_at`); every SDK also takes the plain wire string. An unknown or repeated
  column is `422 invalid_columns`. Unset fields are
  omitted; `filters` is sent as in `customers.list`. `question_answers.export` gives the CSV of a message's answers; its
  `text` column is filled only for Owners and Admins. Both exports are recorded in the organisation's audit log (never
  the customer ID). The SDKs return the whole file as text and never log it.
- **Manual groups:** a segment with `kind: "manual"` has no rules; people are added and removed by your server (or by
  hand, or by a flow step). `segments.create` sends `kind` only when given; with `kind: "manual"`, `rules` may be left
  out, and `rules` given with it are sent as given (the API answers `422 manual_group_rules`). `add_members` and
  `remove_members` take your own customer IDs (1 to 1000 per call, as `identify` sent them) and answer with counts.
  A rules segment answers `409 not_a_manual_group` (`ConflictError`). Customer IDs not in the Customer Trail are
  counted in `not_found`, not refused. Membership changes send the usual `segment.entered` / `segment.left` webhooks
  (section 34.3).
- **Question answers:** what people answered in the question blocks of an in-app message (`iam_…`): single and
  multiple choice (`option_ids`), ratings 1 to 5 (`rating`), short text (`text`, masked, `[phone]`, `[email]`,
  `[number]`; null when the caller may not see it) and skips (`skipped`). `list` and `list_page` are newest first;
  `limit` is 1-500 (default 100); `question_id` keeps one question. `lookup` and `lookup_page` give one customer's
  answers, newest first (`message_id` keeps one message); the next page sends the previous `next_cursor` as
  `starting_after` in the body (up to 300 characters; each page is a POST with its own idempotency key). A cursor the
  API can't read is `422 invalid_cursor` (also on `list_page`). `summary`
  gives the results per question; groups of 1 to 9 people are null and shown as "Fewer than 10", and a number hidden only
  so that a small group can't be worked out by subtraction is marked `withheld` ("Hidden"). Answers from people
  Clikgate doesn't know are counted apart, as totals only (`anonymous`).
- **Local checks** (`InvalidRequestError`, `http_status` null, nothing sent): an empty `customer_id`, `segment_id` or
  `message_id` is `invalid_argument` (param the argument); `customer_ids` that isn't a list of strings, or is empty, is
  `invalid_argument` (param `customer_ids`).
- **Errors from the API** (section 5): `403 question_blocks_unavailable` (question blocks are off for the organisation),
  `403 customer_trail_unavailable`, `403 segments_unavailable` and `403 plan_required` are `PermissionError`s
  (`403 tap_to_reveal_unavailable` is the same for the Reveal block, from the in-app message operations of `api.*`);
  `404 customer_not_found` (`set_tags`) is a `NotFoundError`; `409 not_a_manual_group` is a `ConflictError`;
  `422 private_mode` (`set_tags` and `lookup` in private mode) and the `422` codes above are `InvalidRequestError`s.
- **Never logged:** customer IDs, tags, answers and CSV contents.

### 35.2 Models

**`Customer`** gains `tags` (list of strings, or null). **`Segment`** gains `kind` (`rules` \| `manual`; `rules` when
absent). **`SegmentSummary`**: `last_7_days.joined` and `.left` (and `last_30_days`) are always the exact numbers.

**`GroupMembersChange`** (`object: "group_members_change"`): `changed` (added or removed now), `unchanged` (already in
the group, or not in it), `not_found` (no customer with that ID in the Customer Trail), `size` (members now, always the
exact number), `size_text`, `livemode`.

**`QuestionAnswer`** (`object: "question_answer"`): `id` (`qan_…`), `message_id`, `question_id` (the question block's id
inside the message), `option_ids` (list; empty unless a choice question), `rating` (1 to 5, or null), `text` (masked,
or null), `skipped`, `channel` (`inapp` \| `web`), `customer` (the `ctm_` id, or null), `customer_id` (null for
anonymous people and in private mode), `answered_at`, `livemode`.

**`QuestionAnswerPage`** (`object: "list"`): `data` (`QuestionAnswer[]`), `has_more`, `next_cursor`.

**`QuestionSummary`** (`object: "question_summary"`): `message_id`, `people` (people who answered at least one
question; null when fewer than 10), `people_text`, `questions` (**`QuestionResult[]`**), `anonymous_reveals` (null
when 1 to 9), `livemode`.

**`QuestionResult`**: `question_id`, `responses` (null when fewer than 10), `responses_text`, `responses_withheld`,
`skipped` (null when fewer than 10), `options` (**`OptionResult[]`**, choice questions), `average_rating` (rating
questions, when 10 or more answered), `ratings` (`OptionResult[]`, `option_id` `"1"` to `"5"`), `text_answers` (null
when fewer than 10), `anonymous` (**`AnonymousQuestionResult`**: `responses`, `responses_text`, `responses_withheld`,
`skipped`, `options`, `ratings`).

**`OptionResult`**: `option_id`, `count` (null when fewer than 10), `count_text` (`"1,204"`, `"Fewer than 10"` or
`"Hidden"`), `share` (0 to 1 of the question's responses; null with `count`), `withheld`.

Numbers that may be null are nullable in every language (Java `Integer`/`Double`, .NET `int?`/`double?`). Unknown
fields are kept (section 23.3).

### 35.3 Conformance

Suite `tags_groups_answers`. Results are the wire objects:

| `call` | `args` | Canonical result |
|---|---|---|
| `customers.set_tags` | `customer_id`, `add?`, `remove?` | the customer |
| `customers.export` | `params?` (`customer_id`, `filters`, `view_id`, `columns`) | `{"value": "<the CSV text>"}` |
| `segments.add_members`, `segments.remove_members` | `id`, `customer_ids` | the change |
| `question_answers.list` | `message_id`, `question_id?`, `limit?`, `max_items?` | `{"items": [answer, …]}` |
| `question_answers.list_page` | `message_id`, `question_id?`, `limit?`, `starting_after?` | the page |
| `customers.list_tags` | — | the tag list |
| `question_answers.lookup` | `customer_id`, `message_id?`, `limit?`, `max_items?` | `{"items": [answer, …]}` |
| `question_answers.lookup_page` | `customer_id`, `message_id?`, `limit?`, `starting_after?` | the page |
| `question_answers.summary` | `message_id` | the summary |
| `question_answers.export` | `message_id` | `{"value": "<the CSV text>"}` |

`segments.create` (section 34.4) also takes `kind`.

## 36. Flows, website messages, discount code lists and customer imports

Four resources for the parts of the dashboard a server works with: **flows** (journeys people move through: waits,
messages, splits, actions), **website messages** (bars, pop-ups, corners and inline messages the web script shows on
your website), **discount code lists** (codes a flow step gives out, each once) and **customer imports** (your
existing customers and their past payments, sent from your server). Flows and website messages need the plan that
includes them and are turned on per organisation. Every method returns a typed model (section 28) or the CSV text
(section 4), and uses the hand-written request function (retries, idempotency keys on POST and PATCH, errors,
logging). Customer IDs go in request bodies only, never in a path or a query string, and the SDKs never log them
(section 34.1).

### 36.1 Methods

**Flows** (`clikgate.flows`):

| Canonical | HTTP | Returns |
|---|---|---|
| `flows.list({status?, q?, from?, to?, limit?})` | `GET /v1/flows` | an auto-paging iterator of `FlowListItem` (section 11 pagination: `starting_after = next_cursor`) |
| `flows.list_page({status?, q?, from?, to?, limit?, starting_after?, ending_before?})` | `GET /v1/flows` | one page, `FlowPage` |
| `flows.get(flow_id)` | `GET /v1/flows/{flow_id}` | `Flow` |
| `flows.create({name, description?, definition?, template_key?})` | `POST /v1/flows` | `Flow` (`201`) |
| `flows.update(flow_id, {name?, description?, definition?, canvas?})` | `PATCH /v1/flows/{flow_id}` | `Flow` |
| `flows.archive(flow_id)` | `DELETE /v1/flows/{flow_id}` (no body) | `Flow` (`status: "archived"`) |
| `flows.check(flow_id, {move_policy?, note?})` | `POST /v1/flows/{flow_id}/check` (the given fields; `{}` when none) | `FlowCheck` |
| `flows.publish(flow_id, {move_policy?, note?})` | `POST /v1/flows/{flow_id}/publish` (the given fields; `{}` when none) | `Flow` |
| `flows.approve(flow_id)` | `POST /v1/flows/{flow_id}/approve` (no body) | `Flow` |
| `flows.reject(flow_id, reason)` | `POST /v1/flows/{flow_id}/reject` `{reason}` | `Flow` |
| `flows.pause(flow_id)` / `flows.resume(flow_id)` | `POST /v1/flows/{flow_id}/pause` / `…/resume` (no body) | `Flow` |
| `flows.duplicate(flow_id)` | `POST /v1/flows/{flow_id}/duplicate` (no body) | `Flow` (`201`), the copy |
| `flows.versions(flow_id)` | `GET /v1/flows/{flow_id}/versions` | `FlowVersionList` (not paged) |
| `flows.get_version(flow_id, version_id)` | `GET /v1/flows/{flow_id}/versions/{version_id}` | `FlowVersion` |
| `flows.restore_version(flow_id, version_id)` | `POST /v1/flows/{flow_id}/versions/{version_id}/restore` (no body) | `Flow` |
| `flows.add_people(flow_id, customer_ids)` | `POST /v1/flows/{flow_id}/people` `{customer_ids}` | `FlowPeopleResult` |
| `flows.add_segment(flow_id, segment_id)` | `POST /v1/flows/{flow_id}/people` `{segment_id}` | `FlowPeopleResult` |
| `flows.remove_people(flow_id, customer_ids)` | `POST /v1/flows/{flow_id}/people/remove` `{customer_ids}` | `FlowPeopleResult` |
| `flows.remove_everyone(flow_id)` | `POST /v1/flows/{flow_id}/people/remove` `{everyone: true}` | `FlowPeopleResult` |
| `flows.results(flow_id, {version_id?, from?, to?})` | `GET /v1/flows/{flow_id}/results` | `FlowResults` |
| `flows.performance(flow_id, {version_id?, from?, to?})` | `GET /v1/flows/{flow_id}/performance` | `FlowPerformance` (the flow map: steps and arrows) |
| `flows.ab_tests(flow_id, {version_id?, from?, to?})` | `GET /v1/flows/{flow_id}/ab-tests` | `FlowAbTests` |
| `flows.ab_test_breakdown(flow_id, step_id, category, {version_id?})` | `GET /v1/flows/{flow_id}/ab-tests/{step_id}/breakdown?category=…` | `AbTestBreakdown` |
| `flows.pick_ab_test_winner(flow_id, step_id, path_key)` | `POST /v1/flows/{flow_id}/ab-tests/{step_id}/winner` `{path_key}` | `Flow` |
| `flows.breakdown(flow_id, category, {version_id?, from?, to?})` | `GET /v1/flows/{flow_id}/breakdown?category=…` | `FlowBreakdown` |
| `flows.export(flow_id, {report?, version_id?, from?, to?})` | `GET /v1/flows/{flow_id}/export` | the CSV text |

**Website messages** (`clikgate.website_messages`):

| Canonical | HTTP | Returns |
|---|---|---|
| `website_messages.list({status?, q?, limit?})` | `GET /v1/website-messages` | an auto-paging iterator of `WebsiteMessage` (section 11 pagination) |
| `website_messages.list_page({status?, q?, limit?, starting_after?, ending_before?})` | `GET /v1/website-messages` | one page, `WebsiteMessagePage` |
| `website_messages.get(message_id)` | `GET /v1/website-messages/{message_id}` | `WebsiteMessage` |
| `website_messages.create({name, format, …})` | `POST /v1/website-messages` | `WebsiteMessage` (`201`) |
| `website_messages.update(message_id, {…})` | `PATCH /v1/website-messages/{message_id}` | `WebsiteMessage` |
| `website_messages.archive(message_id)` | `DELETE /v1/website-messages/{message_id}` (no body) | `WebsiteMessage` |
| `website_messages.versions(message_id)` | `GET /v1/website-messages/{message_id}/versions` | `WebsiteMessageVersionList` (not paged) |
| `website_messages.checks(message_id)` | `GET /v1/website-messages/{message_id}/checks` | `WebsiteMessageChecks` |
| `website_messages.publish(message_id)`, `.approve`, `.pause`, `.end`, `.duplicate` | `POST /v1/website-messages/{message_id}/publish` (and `/approve`, `/pause`, `/end`, `/duplicate`; no body) | `WebsiteMessage` (`duplicate`: `201`, the copy) |
| `website_messages.reject(message_id, reason)` | `POST /v1/website-messages/{message_id}/reject` `{reason}` | `WebsiteMessage` |
| `website_messages.pick_winner(message_id, variant)` | `POST /v1/website-messages/{message_id}/winner` `{variant}` | `WebsiteMessage` |
| `website_messages.results(message_id, {from?, to?})` | `GET /v1/website-messages/{message_id}/results` | `WebsiteMessageResults` |
| `website_messages.ab_breakdown(message_id, category, {from?, to?})` | `GET /v1/website-messages/{message_id}/results/breakdown?category=…` | `WebsiteMessageAbBreakdown` |

`create` and `update` take the wire fields: `name`, `format` (`top_bar`, `bottom_bar`, `popup`, `corner`, `inline`,
`inline_carousel`), `place_key`, `content`, `translations`, `default_language`, `placeholder_fallbacks`, `trigger`,
`audience`, `schedule`, `limits`, `experiment`, `show_on_checkout`, `domains`, and on `create` also `template_id` and
`design_mode` (`match_site`, `custom`, `image_banner`). `content`, `trigger`, `audience`, `schedule`, `limits` and
`experiment` are maps sent as given (the layout description is the one in-app messages use); unset fields are
omitted.

**Discount code lists** (`clikgate.discount_code_lists`):

| Canonical | HTTP | Returns |
|---|---|---|
| `discount_code_lists.list()` | `GET /v1/discount-code-lists` | `DiscountCodeListList` (every list; not paged) |
| `discount_code_lists.get(list_id)` | `GET /v1/discount-code-lists/{list_id}` | `DiscountCodeList` |
| `discount_code_lists.create({name, low_codes_alert?})` | `POST /v1/discount-code-lists` | `DiscountCodeList` (`201`) |
| `discount_code_lists.update(list_id, {name?, low_codes_alert?})` | `PATCH /v1/discount-code-lists/{list_id}` | `DiscountCodeList` |
| `discount_code_lists.delete(list_id)` | `DELETE /v1/discount-code-lists/{list_id}` | nothing (`204`), as `segments.delete` |
| `discount_code_lists.add_codes(list_id, codes)` | `POST /v1/discount-code-lists/{list_id}/codes` `{codes}` | `DiscountCodeUpload` |

**Customer imports** (`clikgate.customer_imports`):

| Canonical | HTTP | Returns |
|---|---|---|
| `customer_imports.import_rows(rows)` | `POST /v1/customer-imports/rows` `{rows}` | `CustomerImport` |
| `customer_imports.list()` | `GET /v1/customer-imports` | `CustomerImportList` (the 20 newest; not paged) |
| `customer_imports.get(import_id)` | `GET /v1/customer-imports/{import_id}` | `CustomerImport` |

A row is `{customer_id, customer_since?, attributes?, payments?}`; a payment is `{amount_minor, currency, paid_at}`
(Java `ImportRow.builder()` and `ImportPayment`, .NET `ImportRow` and `ImportPayment` records, Go `clikgate.ImportRow`
and `clikgate.ImportPayment`; Node, Python and PHP take maps with the wire keys). `customer_since` and `paid_at` take a
datetime or an RFC 3339 string (section 4).

| Language | Example |
|---|---|
| Node | `await clikgate.flows.addPeople(flowId, [user.id])`, `await clikgate.websiteMessages.results(messageId)` |
| Python | `clikgate.flows.add_people(flow_id, [user.id])`, `clikgate.website_messages.results(message_id)` |
| PHP | `$clikgate->flows->addPeople($flowId, [$user->id])`, `$clikgate->websiteMessages->results($messageId)` |
| Laravel | `Clikgate::flows()->addPeople($flowId, [$user->id])`, `Clikgate::websiteMessages()->results($messageId)` |
| Java | `clikgate.flows().addPeople(flowId, List.of(user.getId()))`, `clikgate.websiteMessages().results(messageId)` |
| .NET | `await clikgate.Flows.AddPeopleAsync(flowId, new[] { user.Id })`, `await clikgate.WebsiteMessages.ResultsAsync(messageId)` |
| Go | `client.Flows.AddPeople(ctx, flowID, []string{user.ID})`, `client.WebsiteMessages.Results(ctx, messageID, nil)` |

Names follow section 2: Node `listPage`, `getVersion`, `restoreVersion`, `addPeople`, `addSegment`, `removePeople`,
`removeEveryone`, `abTests`, `abTestBreakdown`, `pickAbTestWinner`, `pickWinner`, `abBreakdown`, `addCodes`,
`importRows`; .NET adds `Async`; Go takes a `context.Context` first and a pointer to a params struct (`nil` for none)
for the optional fields (`FlowListParams`, `FlowPublishParams`, `FlowReportParams`, `FlowExportParams`,
`WebsiteMessageListParams`, `ReportPeriod`, …).

- **Paging:** `flows.list` and `website_messages.list` follow section 11 (`limit` 1-100, default 25). The flows page
  also carries the period totals (`live_flows`, `live_flow_limit`, `stopped`, `period_from`, `period_to`,
  `conversions`, `conversions_text`, `revenue`, `currency`, `hidden`).
- **`q`** (flows and website messages): the ones whose name contains the text, in any case (1 to 100 characters;
  `%` and `_` are plain characters). **`status`**: flows
  `draft`, `waiting_for_approval`, `live`, `paused`, `archived`; website messages also `scheduled` and `ended`.
- **Periods:** `from` and `to` are dates (`YYYY-MM-DD`, or the language's date type: `LocalDate`, `DateOnly`,
  `date`, Go `string`), in the organisation's time zone; the default is the last 30 days. A period the API refuses
  is `422 period_invalid` or `422 period_too_long`.
- **Versions:** `version_id` (`flv_…`) keeps one version of the flow; left out, a report covers every version. It is sent
  only when given. An SDK that had `ab_tests`, `breakdown`, `ab_test_breakdown` or `export` without it adds it without
  changing what an existing call means: Node and PHP take the options of `abTestBreakdown` after the request options;
  Java and .NET have one more overload of it; in .NET a `FlowReportParams` is a `ReportPeriod`, so `AbTestsAsync` and
  `BreakdownAsync` take one; Go has `AbTestsWithOptions`, `BreakdownWithOptions` and `AbTestBreakdownWithOptions`.
- **Categories** (`breakdown`, `ab_test_breakdown`, `ab_breakdown`): `source`, `campaign`, `partner`, `agent`,
  `segment`, `platform`, `app_language`, `country`, `has_app`, `paid_before`, `customer_kind`. The SDK sends the
  string as given.
- **`export` reports:** `results` (default), `steps`, `ab_tests`. The SDK returns the whole file as text and never
  logs it.
- **People in flows:** `add_people` and `remove_people` take your own customer IDs (1 to 10,000 per call, as
  `identify` sent them); `add_segment` adds the members of a segment (`seg_…`). People are added only to live flows
  that start by hand (`409 flow_not_live`, `409 flow_not_manual`); the flow's entry checks still apply.
  `accepted` counts the people asked for, `unknown` the customer IDs Clikgate doesn't know (never listed back).
  `remove_everyone` takes everyone out of the flow.
- **Small numbers:** every count of people in flows and website message results is **null** when it is 1 to 9 (shown
  as "Fewer than 10"), and a number hidden only so that a small group can't be worked out by subtraction is null
  too ("Hidden"). Rates made from a hidden count are null. `hidden` maps each such field to why it is null:
  `fewer_than_10` or `withheld`. The `*_text` fields give the words to show. Every such number is nullable in every
  language (Java `Integer`/`Double`, .NET `int?`/`double?`, Go `*int`/`*float64`).
- **Flow definitions:** `definition` and `canvas` (on `Flow`, `FlowVersion`, `create` and `update`) are maps, sent
  and returned as given: the steps are built in the dashboard's flow editor, and a server rarely writes them. A
  step sent without an ID gets a new one.
- **Discount codes:** 1 to 10,000 codes per call, 1 to 64 characters each (letters, digits, `-`, `_`, `.`).
  Duplicates are skipped and counted; codes that look like an email address or a phone number are refused
  (`refused_by_reason.looks_personal`). The answer gives row numbers, never codes. The SDKs never log codes.
- **Customer imports:** 1 to 10,000 rows per call; `attributes` follow the Customer Trail rules (no names or contact
  details: `422 attribute_not_allowed`). The import runs in the background; `get` gives its progress.
- **Local checks** (`InvalidRequestError`, `http_status` null, nothing sent): an empty `flow_id`, `version_id`,
  `step_id`, `segment_id`, `message_id`, `list_id` or `import_id` is `invalid_argument` (param the argument);
  `customer_ids` that isn't a list of strings, or is empty, is `invalid_argument` (param `customer_ids`); an empty
  `codes` is `invalid_argument` (param `codes`); an empty `rows` is `invalid_argument` (param `rows`); an empty
  `reason`, `path_key`, `variant` or `category` is `invalid_argument` (param the argument).
- **Errors from the API** (section 5): `403 flows_unavailable`, `403 website_messages_unavailable`,
  `403 publish_not_allowed` and `403 plan_required` are `PermissionError`s; `409 flow_not_live`,
  `409 flow_not_manual`, `409 flow_not_paused`, `409 live_flow_limit` and `409 not_waiting_for_approval` are
  `ConflictError`s; `422 people_missing`, `422 period_invalid`, `422 period_too_long`, `422 too_many_codes`,
  `422 attribute_not_allowed` are `InvalidRequestError`s.
- **Never logged:** customer IDs, discount codes, attributes, payment amounts of imported rows and CSV contents.

### 36.2 Models

Every model keeps unknown fields (section 23.3). `hidden` is a map of field name to `fewer_than_10` \| `withheld`
(empty or absent when nothing is hidden).

**`FlowListItem`** (`object: "flow"`): `id` (`flw_…`), `name`, `status` (`draft` \| `waiting_for_approval` \| `live`
\| `paused` \| `archived`), `stopped`, `trigger_type`, `live_version`, `has_unpublished_changes`, `people_in_flow`
(null when 1 to 9), `people_in_flow_text`, `conversions` (in the period; null when 1 to 9), `confirmed_revenue_minor`,
`currency`, `updated_at`, `hidden`, `livemode`.

**`FlowPage`** (`object: "list"`): `data` (`FlowListItem[]`), `has_more`, `next_cursor`, `live_flows`,
`live_flow_limit` (null: agreed), `stopped`, `period_from`, `period_to`, `conversions`, `conversions_text`, `revenue`,
`currency`, `hidden`.

**`Flow`** (`object: "flow"`): `id`, `name`, `description`, `status`, `stopped`, `trigger_type`, `live_version_id`,
`live_version`, `draft_version_id`, `draft_version`, `has_unpublished_changes`, `definition` (map), `canvas` (map),
`people_in_flow`, `people_in_flow_text`, `approval` (**`FlowApproval`**: `required`, `submitted_by`, `submitted_at`,
`approved_by`, `approved_at`, `rejection_reason`), `template_key`, `created_by`, `created_at`, `updated_at`,
`published_at`, `paused_at`, `archived_at`, `livemode`.

**`FlowCheck`** (`object: "flow_check"`): `ok`, `needs_approval`, `problems` (**`FlowProblem[]`**: `code`, `severity`
`error` \| `warning`, `step_id`, `field`, `message`), `people_at_removed_steps`, `livemode`.

**`FlowVersionList`** (`object: "list"`): `data` (**`FlowVersion[]`**). **`FlowVersion`** (`object: "flow_version"`):
`id` (`flv_…`), `flow_id`, `version`, `status` (`draft` \| `waiting_for_approval` \| `live` \| `retired`),
`definition` (map), `move_policy` (`stay` \| `move_at_next_step`), `note`, `people_on_version`, `created_by`,
`created_at`, `published_by`, `published_at`, `approved_by`, `retired_at`, `livemode`.

**`FlowPeopleResult`** (`object: "flow_people_request"`): `accepted`, `unknown`, `livemode`.

**`FlowResults`** (`object: "flow_results"`): `flow_id`, `version_id`, `date_from`, `date_to`, `timezone`, `totals`
(**`FlowTotals`**: `entered`, `active_now`, `completed`, `reached_goal`, `left_early`, `control`, `converted`,
`new_paying_customers`, `confirmed_revenue_minor`, `currency`, `conversion_rate`, `skipped_by_limit`, `hidden`),
`ended_by_reason` and `not_entered_by_reason` (**`ReasonCount[]`**: `reason`, `count`, `text`, `hidden`), `trend`
(**`TrendPoint[]`**: `day`, `entered`, `converted`, `confirmed_revenue_minor`, `hidden`), `lift` (**`FlowLift`**:
`available`, `flow_people`, `control_people`, `flow_rate`, `control_rate`, `extra_conversions`, `extra_revenue_minor`,
`verdict`, `hidden`), `credit_note`, `livemode`.

**`FlowPerformance`** (`object: "flow_performance"`): `flow_id`, `version_id`, `date_from`, `date_to`, `steps`
(**`StepPerformance[]`**: `step_id`, `step_type`, `name`, `reached`, `moved_on`, `left`, `converted`, `waiting_now`,
`late`, `outcomes` (**`StepOutcomeCount[]`**: `outcome`, `reason`, `count`, `text`, `hidden`),
`median_minutes_to_next`, `shown`, `tapped`, `in_present_version`, `hidden`), `arrows` (**`ArrowPerformance[]`**:
`from_step_id`, `path`, `to_step_id`, `people`, `text`, `hidden`), `biggest_drop_step_id`, `livemode`.

**`FlowAbTests`** (`object: "flow_ab_results"`): `flow_id`, `date_from`, `date_to`, `tests` (**`AbTestResult[]`**:
`step_id`, `kind` (`split` \| `variants`), `measure`, `window_days`, `min_people`, `min_days`, `days_running`,
`verdict`, `leader_key`, `auto_winner`, `winner_key`, `paths` (**`AbPathResult[]`**: `key`, `name`, `control`,
`percent`, `people`, `people_text`, `conversions`, `rate`, `confirmed_revenue_minor`, `currency`,
`difference_vs_control`, `p_value`, `secondary` (map of counts), `hidden`)), `livemode`. `verdict` everywhere is
`clear_difference` \| `not_clear_yet` \| `not_enough_people` \| `fewer_than_10`.

**`AbTestBreakdown`** (`object: "ab_breakdown"`): `flow_id`, `step_id`, `category`, `rows` (**`AbCategoryRow[]`**:
`value`, `label`, `verdict`, `paths` (**`AbCategoryPath[]`**: `key`, `people`, `people_text`, `conversions`, `rate`,
`confirmed_revenue_minor`, `currency`, `hidden`)), `note`, `livemode`.

**`FlowBreakdown`** (`object: "flow_breakdown"`): `flow_id`, `category`, `date_from`, `date_to`, `rows`
(**`BreakdownRow[]`**: `value`, `label`, `entered`, `converted`, `rate`, `confirmed_revenue_minor`, `currency`,
`hidden`), `livemode`.

**`WebsiteMessage`** (`object: "website_message"`): `id` (`iam_…`, the same ID family as in-app messages), `name`, `channel`, `status` (`draft` \|
`waiting_for_approval` \| `scheduled` \| `live` \| `paused` \| `ended` \| `archived`), `format`, `place_key`,
`content`, `translations`, `default_language`, `placeholder_fallbacks`, `trigger`, `audience`, `schedule`, `limits`,
`experiment` (maps), `show_on_checkout`, `domains`, `person_aimed`, `used_in_flows` (list of maps), `powered_by_mark`,
`needs_blocks`, `signing` (map), `template_id`, `version`, `has_unpublished_changes`, `submitted_by`,
`submitted_at`, `approved_by`, `approved_at`, `rejection_reason`, `published_at`, `paused_at`, `ended_at`,
`archived_at`, `created_by`, `created_at`, `updated_at`, `livemode`.

**`WebsiteMessagePage`** (`object: "list"`): `data` (`WebsiteMessage[]`), `has_more`, `next_cursor`,
`live_messages`, `live_message_limit` (null: no limit).

**`WebsiteMessageVersionList`** (`object: "list"`): `data` (**`WebsiteMessageVersion[]`**).
**`WebsiteMessageVersion`** (`object: "website_message_version"`): `id` (`iav_…`), `message_id`, `version`, `snapshot`
(map: the message as it was published), `published_by`, `approved_by`, `created_at`, `livemode`.
**`WebsiteMessageChecks`** (`object: "website_message_checks"`): `ready`, `approval_required`, `problems`
(**`WebsiteMessageProblem[]`**: `path`, `code`, `message`, `severity` `error` \| `warning`; errors block publishing),
`language_summary`, `livemode`.

**`WebsiteMessageResults`** (`object: "website_message_results"`): `message_id`, `date_from`, `date_to`, `totals`
(**`WebsiteResultTotals`**: `views`, `people`, `closes`, `clicks`, `click_rate`, `answers`, `anonymous_answers`,
`reveals`, `goals`, `new_paying_customers`, `confirmed_revenue_minor`, `currency`, `not_tracked_visits`), `variants`
and `pages` (**`WebsiteResultRow[]`**: `key`, `views`, `people`, `clicks`, `click_rate`, `goals`,
`new_paying_customers`, `confirmed_revenue_minor`), `verdict` (or null), `livemode`.

**`WebsiteMessageAbBreakdown`** (`object: "website_message_ab_breakdown"`): `message_id`, `category`, `currency`,
`rows` (**`WebsiteBreakdownRow[]`**: `value`, `label`, `verdict`, `paths` (**`WebsiteBreakdownPath[]`**: `key`,
`people`, `people_text`, `conversions`, `rate`, `confirmed_revenue_minor`)), `note`, `livemode`.

**`DiscountCodeList`** (`object: "discount_code_list"`): `id` (`dcl_…`), `name`, `total`, `available`, `assigned`,
`low_codes_alert`, `status` (`active` \| `low` \| `empty`), `created_at`, `updated_at`, `livemode`.
**`DiscountCodeListList`** (`object: "list"`): `data`. **`DiscountCodeUpload`** (`object: "discount_code_upload"`):
`added`, `duplicates`, `refused`, `refused_by_reason` (map of counts), `refused_rows` (map of row-number lists),
`list` (`DiscountCodeList`), `livemode`.

**`CustomerImport`** (`object: "customer_import"`): `id` (`cim_…`), `source` (`csv` \| `api` \| `wordpress`),
`status` (`queued` \| `running` \| `done` \| `failed` \| `refused`), `total_rows`, `processed_rows`,
`customers_added`, `customers_updated`, `payments_added`, `refused`, `refused_by_reason`, `refused_rows`, `refusal`,
`refusal_code`, `created_at`, `finished_at`, `livemode`. **`CustomerImportList`** (`object: "list"`): `data`.

Typed `object` values are what the API sends; a runner serialises a model back to the wire JSON it was read from.

### 36.3 Webhook events

Five flow events (section 29): `flow.entered`, `flow.exited`, `flow.converted`, `flow.step_failed` and `flow.action`. Typed accessors:

| Canonical | Event types | Gives |
|---|---|---|
| `as_flow_entry()` | `flow.entered`, `flow.exited` | **`FlowEntry`** (`object: "flow_entry"`): `flow_id`, `version_id`, `entry_id` (`fle_…`), `customer_id` (null for people Clikgate doesn't know by customer ID, and in private mode), `entered_at`, `how` (`trigger` \| `manual` \| `api` \| `csv`), `control` (`flow.entered`), `exit_reason`, `ended_at` (`flow.exited`), `livemode` |
| `as_flow_conversion()` | `flow.converted` | **`FlowConversion`** (`object: "flow_conversion"`): `flow_id`, `entry_id`, `conversion_id`, `measure`, `amount_minor`, `currency`, `converted_at`, `customer_id`, `livemode` |
| `as_flow_step_failure()` | `flow.step_failed` | **`FlowStepFailure`** (`object: "flow_step_result"`): `flow_id`, `version_id`, `entry_id`, `step_id`, `step_type`, `reason`, `attempts`, `customer_id`, `livemode` |
| `as_flow_action()` | `flow.action` | **`FlowAction`** (`object: "flow_action"`): `event_name` (the name the step gives the request, or null), `flow_id`, `step_id`, `entry_id`, `details` (map: the values the step sends), `in_quiet_hours`, `test` (sent from a test-mode flow), `customer_id` (null when the person isn't an identified customer, and in private mode), `livemode` |

Each accessor matches only its listed types (not every `flow.*` type) and gives null otherwise. The fields of the
other event type are null (`FlowEntry.exit_reason` on `flow.entered`). Test runs of a flow send no events.

`flow.action` is what a flow's "Tell your server" step sends. It goes only to the webhook endpoint the step names,
signed like every other event (section 14), with the same envelope (`id`, `type`, `api_version`, `created_at`,
`organization_id`, `livemode`, `data.object`). Answer with a 2xx status; the flow retries other answers, then sends
`flow.step_failed`. The SDKs never log `details` or `customer_id`.

### 36.4 Conformance

Suite `flows_web_messages`. Results are the wire objects:

| `call` | `args` | Canonical result |
|---|---|---|
| `flows.list` | `params?` (`status`, `q`, `from`, `to`, `limit`), `max_items?` | `{"items": [item, …]}` |
| `flows.list_page` | `params?` (also `starting_after`, `ending_before`) | the page |
| `flows.get`, `flows.archive`, `flows.approve`, `flows.pause`, `flows.resume`, `flows.duplicate`, `flows.versions` | `flow_id` | the flow (versions: the list) |
| `flows.create` | `params` (`name`, `description`, `definition`, `template_key`) | the flow |
| `flows.update` | `flow_id`, `params` | the flow |
| `flows.check`, `flows.publish` | `flow_id`, `params?` (`move_policy`, `note`) | the check, the flow |
| `flows.reject` | `flow_id`, `reason` | the flow |
| `flows.get_version`, `flows.restore_version` | `flow_id`, `version_id` | the version, the flow |
| `flows.add_people`, `flows.remove_people` | `flow_id`, `customer_ids` | the result |
| `flows.add_segment` | `flow_id`, `segment_id` | the result |
| `flows.remove_everyone` | `flow_id` | the result |
| `flows.results`, `flows.performance` | `flow_id`, `params?` (`version_id`, `from`, `to`) | the report |
| `flows.ab_tests` | `flow_id`, `params?` (`version_id`, `from`, `to`) | the report |
| `flows.ab_test_breakdown` | `flow_id`, `step_id`, `category`, `params?` (`version_id`) | the breakdown |
| `flows.pick_ab_test_winner` | `flow_id`, `step_id`, `path_key` | the flow |
| `flows.breakdown` | `flow_id`, `category`, `params?` (`version_id`, `from`, `to`) | the breakdown |
| `flows.export` | `flow_id`, `params?` (`report`, `version_id`, `from`, `to`) | `{"value": "<the CSV text>"}` |
| `website_messages.list` | `params?` (`status`, `q`, `limit`), `max_items?` | `{"items": [message, …]}` |
| `website_messages.list_page` | `params?` (also `starting_after`, `ending_before`) | the page |
| `website_messages.get`, `.archive`, `.versions`, `.checks`, `.publish`, `.approve`, `.pause`, `.end`, `.duplicate` | `message_id` | the message (versions: the list; checks: the checks) |
| `website_messages.create` | `params` | the message |
| `website_messages.update` | `message_id`, `params` | the message |
| `website_messages.reject` | `message_id`, `reason` | the message |
| `website_messages.pick_winner` | `message_id`, `variant` | the message |
| `website_messages.results` | `message_id`, `params?` (`from`, `to`) | the results |
| `website_messages.ab_breakdown` | `message_id`, `category`, `params?` (`from`, `to`) | the breakdown |
| `discount_code_lists.list` | — | the list |
| `discount_code_lists.get`, `discount_code_lists.delete` | `list_id` | the list (delete: `null`) |
| `discount_code_lists.create` | `params` (`name`, `low_codes_alert`) | the list |
| `discount_code_lists.update` | `list_id`, `params` | the list |
| `discount_code_lists.add_codes` | `list_id`, `codes` | the upload |
| `customer_imports.import_rows` | `rows` (wire maps) | the import |
| `customer_imports.list` | — | the list |
| `customer_imports.get` | `import_id` | the import |

`webhook_events` gains `webhooks.typed` with `as` `flow_entry`, `flow_conversion`, `flow_step_failure` and
`flow_action`; those cases are in the suite `webhook_events` (ids `webhook_events.flow_*`).

## 37. Uninstalls reported by your server: `clikgate.installations`

Your server already sends pushes with its own Apple push key and Firebase service account. When Apple or Firebase
answers that a device is gone, the app was uninstalled. These methods tell Clikgate, so uninstall tracking works
without giving Clikgate your push keys or device tokens. Clikgate never receives a device token on this route, and no
method here takes one.

- **Passive:** report what your own pushes already tell you (`report_uninstalled`, `report_push_results`).
- **Asked:** for installations your pushes don't reach, Clikgate sends the webhook
  `installation.uninstall_check_requested` with up to 500 installation IDs. Your server sends its own silent push to
  each and reports every answer with the request's `id` as `check_request_id` before `respond_by` (24 hours).

Your server needs the installation ID next to each device token: read the `Clikgate-Installation` header (section
24.1, `installations.from_request`) on the call where your app registers its push token, and store the installation
ID with the token.

### 37.1 Methods

| Canonical | HTTP | Returns |
|---|---|---|
| `installations.report_uninstalled(installation_id, {app_id, observed_at?, provider?, check_request_id?})` | `POST /v1/installations/push-results` `{results: [{app_id, installation_id, result: "unregistered", observed_at, provider?, check_request_id?}]}` | `PushResultOutcome` |
| `installations.report_still_installed(installation_id, {app_id, observed_at?, provider?, check_request_id?})` | the same, `result: "still_installed"` | `PushResultOutcome` |
| `installations.report_no_push_token(installation_id, {app_id, observed_at?, check_request_id?})` | the same, `result: "no_push_token"` | `PushResultOutcome` |
| `installations.report_push_results(items)` | `POST /v1/installations/push-results` `{results: items}` | `PushResults` |
| `installations.get_check_request(request_id)` | `GET /v1/uninstall-check-requests/{request_id}` | `UninstallCheckRequest` (with `status` and the answers) |
| `installations.get_uninstall_tracking(app_id)` | `GET /v1/apps/{app_id}/uninstall-tracking` | `UninstallTrackingStatus` |
| `installations.update_uninstall_tracking(app_id, {enabled?, server_reports?, server_check_requests?, clikgate_push?})` | `PATCH /v1/apps/{app_id}/sdk-settings` `{uninstall_tracking: {enabled?, routes?: {server_reports?, server_check_requests?, clikgate_push?}}}` | `UninstallTrackingSettings` (the response's `sdk_settings.uninstall_tracking`) |
| `installations.push_result_from_apns(status, body?)` | none (local) | `"unregistered"` \| `"delivered"` \| `"other"` |
| `installations.push_result_from_fcm(error?)` | none (local) | `"unregistered"` \| `"delivered"` \| `"other"` |

- **Items** of `report_push_results`: `{app_id, installation_id, result, observed_at?, provider?, check_request_id?}`
  (Java `PushResult.builder()`, .NET `PushResultItem` record, Go `clikgate.PushResultItem`; Node, Python and PHP take
  maps with section 2 casing: Node and PHP `appId`, `installationId`, `observedAt`, `checkRequestId`). `result` is
  `unregistered` \| `still_installed` \| `no_push_token`, sent as given (a string, so a value added later works).
  `provider` is `apns` \| `fcm`.
- **`observed_at`:** when the provider answered, a datetime or an RFC 3339 string formatted as section 4. Unset, it is
  the SDK clock's now. The API calls a time in the future (more than 5 minutes) or before the app was last seen
  `stale`.
- **Local checks** (`InvalidRequestError`, `http_status` null, nothing is sent): an empty `installation_id` or
  `app_id` is `invalid_argument` (param the argument; for items, `index` set); `report_push_results` with no items is
  `invalid_argument` (param `items`); more than **500** items is `too_many_items` (param `items`). The SDK never
  splits a batch on its own.
- **The single methods** send a batch of one and return its one outcome.
- **Idempotency:** a random key per call, reused across its retries (section 7). The API applies a report once
  anyway: the same uninstall reported again is `duplicate`, never a second uninstall.
- **Errors:** a body field the API doesn't know is `422 unknown_field`; the key needs the `installs:write` scope
  (`403`, `PermissionError`). One bad item never fails the batch: its outcome says what happened.
- **Never logged:** installation IDs (debug logs show `[redacted]`), check request IDs are allowed. Error messages and
  `on_error` context never contain installation IDs or anything the caller passed in an item.

**Uninstall tracking settings.** `update_uninstall_tracking` turns uninstall tracking and its routes on or off for one
app (scope `apps:manage`; `get_uninstall_tracking` needs `apps:read`). Only the settings given are sent; `routes` is
sent only when a route is given. `clikgate_push` is a choice, not a boolean, so every language can say "never
chosen": `on` (sent `true`), `off` (sent `false`) or `follow_keys` (sent `null`: on while the app has push keys, the
default). Local checks (`InvalidRequestError`, nothing sent): an empty `app_id` is `invalid_argument` (param `app_id`);
no setting at all is `invalid_argument` (param `settings`); a `clikgate_push` other than the three values is
`invalid_argument` (param `clikgate_push`); a non-boolean switch is `invalid_argument` (param its wire name). A
random idempotency key per call, like every write.

| Language | Example |
|---|---|
| Node | `await clikgate.installations.updateUninstallTracking(appId, { enabled: true, serverReports: true, clikgatePush: 'off' })` |
| Python | `clikgate.installations.update_uninstall_tracking(app_id, enabled=True, server_reports=True, clikgate_push="off")` |
| PHP | `$clikgate->installations->updateUninstallTracking($appId, ['enabled' => true, 'serverReports' => true, 'clikgatePush' => 'off'])` |
| Java | `clikgate.installations().updateUninstallTracking(appId, UpdateUninstallTrackingParams.builder().enabled(true).serverReports(true).clikgatePush(UpdateUninstallTrackingParams.CLIKGATE_PUSH_OFF).build())` |
| .NET | `await clikgate.Installations.UpdateUninstallTrackingAsync(appId, new UpdateUninstallTrackingParams { Enabled = true, ServerReports = true, ClikgatePush = ClikgatePushChoice.Off })` |
| Go | `client.Installations.UpdateUninstallTracking(ctx, appID, clikgate.UpdateUninstallTrackingParams{Enabled: clikgate.Bool(true), ServerReports: clikgate.Bool(true), ClikgatePush: clikgate.ClikgatePushOff})` |

**`push_result_from_apns(status, body?)`** reads Apple's answer to one push: `status` is the HTTP status (integer),
`body` the response body (a string, bytes, a parsed map, or null).

| Answer | Result |
|---|---|
| 200 | `delivered` |
| 410 with `reason` `Unregistered` | `unregistered` |
| 400 with `reason` `BadDeviceToken` or `DeviceTokenNotForTopic`, 410 with another reason, any other status, a body that isn't JSON | `other` |

**`push_result_from_fcm(error?)`** reads Firebase's answer: null or an empty string is a success (`delivered`). A
string is an error code: `UNREGISTERED` or `NOT_FOUND` (any case), or the Firebase Admin SDK code
`messaging/registration-token-not-registered` (with or without the `messaging/` prefix), is `unregistered`; any other
code (`INVALID_ARGUMENT`, `QUOTA_EXCEEDED`, `UNAVAILABLE`, `SENDER_ID_MISMATCH`, …) is `other`. A map is the FCM HTTP
v1 error body: the first `error.details[].errorCode`, else `error.status`, read as a code (a map without either is
`other`).

Report `unregistered` with `report_uninstalled` and `delivered` with `report_still_installed`. Never report `other`:
it says nothing about the app (a bad token, a quota, a network problem).

| Language | Example |
|---|---|
| Node | `if (installations.pushResultFromApns(res.status, body) === 'unregistered') await clikgate.installations.reportUninstalled(installationId, { appId, provider: 'apns' })` |
| Python | `clikgate.installations.report_uninstalled(installation_id, app_id=app_id, provider="apns")` |
| PHP | `$clikgate->installations->reportUninstalled($installationId, ['appId' => $appId, 'provider' => 'apns'])` |
| Laravel | `Clikgate::installations()->reportUninstalled($installationId, ['appId' => $appId, 'provider' => 'apns'])` |
| Java | `clikgate.installations().reportUninstalled(installationId, ReportPushResultParams.builder().appId(appId).provider("apns").build())` |
| .NET | `await clikgate.Installations.ReportUninstalledAsync(installationId, new ReportPushResultParams { AppId = appId, Provider = "apns" })` |
| Go | `client.Installations.ReportUninstalled(ctx, installationID, clikgate.ReportPushResultParams{AppID: appID, Provider: "apns"})` |

The helpers are static: Node `installations.pushResultFromApns` (a named export `installations` with the two helpers,
also on `clikgate.installations`), Python `clikgate.installations.push_result_from_apns` (module functions, also on the
client resource), PHP `Installations::pushResultFromApns`, Java `Installations.pushResultFromApns`, .NET
`Installations.PushResultFromApns` (static), Go `clikgate.PushResultFromAPNs(status, body)` and
`clikgate.PushResultFromFCM(err)` (package functions). Results are plain strings (constants `PushResult.UNREGISTERED`,
`DELIVERED`, `OTHER` where the language has constants).

### 37.2 Models

Every model keeps unknown fields (section 23.3).

**`PushResultOutcome`**: `index` (the item's position), `installation_id`, `outcome` (`applied` \| `duplicate` \|
`stale` \| `unknown_installation` \| `route_off`, a string: new values may be added).
**`PushResults`** (`object: "push_results"`): `results` (`PushResultOutcome[]`), `livemode`.

**`UninstallCheckRequest`** (`object: "uninstall_check_request"`): `id` (`ucr_…`), `app_id`, `platform` (`ios` \|
`android`), `respond_by`, `installations` (**`UninstallCheckInstallation[]`**: `installation_id`, and from
`get_check_request` also `answered`, `result` (`unregistered` \| `still_installed` \| `no_push_token` \| `no_answer`,
or null while waiting)), and from `get_check_request` also `status` (`open` \| `answered` \| `partly_answered` \|
`unanswered`), `reason` (`schedule` \| `referral_hold`), `sent_at`, `installations_count`, `answered_count`,
`livemode`. Fields the webhook doesn't carry are null.

**`UninstallRoutes`**: `server_reports`, `server_check_requests`, `clikgate_push` (in settings `true` \| `false` \|
null when never chosen; in the status, whether it is on now), and in the status `clikgate_push_choice` (the stored
choice).
**`UninstallTrackingSettings`**: `enabled`, `routes` (`UninstallRoutes`); other stored fields are kept.
**`UninstallTrackingStatus`** (`object: "uninstall_tracking_status"`): `app_id`, `enabled`, `routes`,
`has_push_credentials`, `webhook_subscribed` (an endpoint names `installation.uninstall_check_requested`),
`last_report_at`, `last_request_at`, `requests_paused`, `open_requests`, `answer_rate_7d` (null when none were asked),
`uninstalls_by_source_30d` (a map of source to count), `livemode`.

### 37.3 Webhook event

`installation.uninstall_check_requested` (section 29): `as_uninstall_check_request()` gives the request
(`UninstallCheckRequest`: `object`, `id`, `app_id`, `platform`, `respond_by`, `installations` with
`installation_id`). It matches only that type. The event carries installation IDs only, never device tokens or
customer IDs. Answer each installation before `respond_by`; installations left unanswered count as "no answer" and
are asked again at their next check, and after 3 requests in a row get no answer at all Clikgate stops asking and
raises an alert.

`install.uninstalled` gains `uninstall_source` (`clikgate_push` \| `server_report` \| `clikgate_message_push`, the
last for an "unregistered" answer to a flow push Clikgate sent for the app) and the evidence values
`server_apns_unregistered` and `server_fcm_unregistered`. An installation is uninstalled once, whichever route saw it
first; a later report is `duplicate`.

### 37.4 Conformance

Suite `uninstall_reports`:

| `call` | `args` | Canonical result |
|---|---|---|
| `installations.report_uninstalled`, `installations.report_still_installed` | `installation_id`, `app_id`, `observed_at?`, `provider?`, `check_request_id?` | the outcome |
| `installations.report_no_push_token` | `installation_id`, `app_id`, `observed_at?`, `check_request_id?` | the outcome |
| `installations.report_push_results` | `items` (wire maps) | the results |
| `installations.get_check_request` | `request_id` | the request |
| `installations.get_uninstall_tracking` | `app_id` | the status |
| `installations.update_uninstall_tracking` | `app_id`, `enabled?`, `server_reports?`, `server_check_requests?`, `clikgate_push?` (`on` \| `off` \| `follow_keys`) | the stored settings |
| `installations.push_result_from_apns` | `status`, `body?` (a string or a map) | `{"value": "<result>"}` |
| `installations.push_result_from_fcm` | `error?` (a string, a map or null) | `{"value": "<result>"}` |

`webhook_events` gains `webhooks.typed` with `as` `uninstall_check_request` (id `webhook_events.uninstall_check_request`).

## 38. Cart events from your server: `clikgate.carts`

When people add to cart on your app or website, your server can send the cart events itself. They go to the same place
as the website's cart events: the customer's Customer Trail, their cart (what is in it now) and the flows that start on
cart events ("Added to cart", "Left a cart", "Started checkout"). Cart events are never goals, never charged and never
on a meter.

### 38.1 Method

| Canonical | HTTP | Returns |
|---|---|---|
| `carts.report_events({customer_id?, click_id?, consent?, events})` | `POST /v1/carts/events` | `CartEventsResult` |

- **Who:** `customer_id` (your customer ID for the signed-in customer, the one sent to `identifyUser`, section 24) or
  `click_id` (section 13, when there is no customer ID). The customer ID is sealed by the API and never returned; the
  SDKs never log it. In private mode the API refuses `customer_id` (`422`); send `click_id` there. The private-mode
  guard (section 12.2) doesn't run for carts: the API decides.
- **`consent`:** the four-purpose consent object, as on goals (section 9). Where your consent settings need consent
  and `analytics` isn't granted, nothing is stored (`not_stored: "consent_denied"`).
- **Events** (at most 50): `{event_id, type, product_id?, quantity?, unit_amount_minor?, currency?, occurred_at?}`
  (Java `CartEvent.builder()`, .NET `CartEvent` record, Go `clikgate.CartEvent`; Node, Python and PHP maps with
  section 2 casing). `type` is `add_to_cart` \| `remove_from_cart` \| `cart_viewed` \| `checkout_started`.
  `product_id` is needed for `add_to_cart` and `remove_from_cart`. `quantity`: 1 when not sent for `add_to_cart`, all
  of the product for `remove_from_cart`. `unit_amount_minor` is the price of one unit in minor units, with `currency`.
  `event_id` is your own ID for the event (8 to 64 letters, digits, `-` or `_`): an event sent again is applied once.
  `occurred_at` is formatted as section 4; unset, it is the SDK clock's now. Events older than 7 days are dropped.
- **Local checks** (`InvalidRequestError`, nothing sent): no events is `invalid_argument` (param `events`). Everything
  else is checked by the API (`422`, section 5).
- **Scope:** `conversions:write`. Idempotency: a random key per call (section 7); `event_id` makes a resend safe.

**`CartEventsResult`** (`object: "cart_events"`): `accepted`, `duplicates`, `dropped` (too old, or missing what the
type needs), `not_stored` (null, or why nothing was stored: `cart_signals_off`, `no_person`, `unknown_person`,
`consent_denied`; a string, new values may be added), `livemode`.

| Language | Example |
|---|---|
| Node | `await clikgate.carts.reportEvents({ customerId: user.id, events: [{ eventId, type: 'add_to_cart', productId: 'sku_123', quantity: 2, unitAmountMinor: 450000, currency: 'NGN' }] })` |
| Python | `clikgate.carts.report_events(customer_id=user.id, events=[{"event_id": event_id, "type": "add_to_cart", "product_id": "sku_123"}])` |
| PHP | `$clikgate->carts->reportEvents(['customerId' => $user->id, 'events' => [['eventId' => $eventId, 'type' => 'add_to_cart', 'productId' => 'sku_123']]])` |
| Laravel | `Clikgate::carts()->reportEvents([...])` |
| Java | `clikgate.carts().reportEvents(ReportCartEventsParams.builder().customerId(user.getId()).event(CartEvent.builder().eventId(eventId).type("add_to_cart").productId("sku_123").build()).build())` |
| .NET | `await clikgate.Carts.ReportEventsAsync(new ReportCartEventsParams { CustomerId = user.Id, Events = new[] { new CartEvent { EventId = eventId, Type = "add_to_cart", ProductId = "sku_123" } } })` |
| Go | `client.Carts.ReportEvents(ctx, clikgate.ReportCartEventsParams{CustomerID: user.ID, Events: []clikgate.CartEvent{{EventID: eventID, Type: "add_to_cart", ProductID: "sku_123"}}})` |

### 38.2 Conformance

Suite `cart_events`:

| `call` | `args` | Canonical result |
|---|---|---|
| `carts.report_events` | `customer_id?`, `click_id?`, `consent?`, `events` (wire maps) | the result |

## 39. Push sent by Clikgate: `clikgate.push`

An app can let Clikgate send its flow push messages. The business uploads the app's Apple push key (APNs `.p8`) or
Firebase service account once; the same upload serves Clikgate's uninstall checks (section 37). Two separate switches
decide what the keys are used for: `installations.update_uninstall_tracking(…, clikgate_push)` for uninstall checks
(section 37), and `push.update_sending(…, clikgate_sends)` for flow push messages. Sending is off until the business
turns it on; while it is off, a flow's push step can't be published.

Clikgate never stores names, emails or phone numbers for this: only the device push token the app's SDK registers. The
keys are encrypted at rest and never returned (a `PushCredential` says which key is stored and whether it works).

### 39.1 Methods

| Canonical | HTTP | Returns |
|---|---|---|
| `push.get_sending_status(app_id)` | `GET /v1/apps/{app_id}/push-sending` | `PushSendingStatus` |
| `push.update_sending(app_id, {clikgate_sends})` | `PATCH /v1/apps/{app_id}/sdk-settings` `{push_sending: {clikgate_sends}}` | `PushSendingSettings` (the response's `sdk_settings.push_sending`) |
| `push.set_apns_credentials(app_id, {key_id, team_id, topic, p8, environment?})` | `PUT /v1/apps/{app_id}/push-credentials/apns` | `PushCredential` |
| `push.set_fcm_credentials(app_id, {project_id, service_account_json})` | `PUT /v1/apps/{app_id}/push-credentials/fcm` | `PushCredential` |
| `push.list_credentials(app_id)` | `GET /v1/apps/{app_id}/push-credentials` | `PushCredentialList` |
| `push.delete_credentials(app_id, provider)` | `DELETE /v1/apps/{app_id}/push-credentials/{provider}` | nothing (`204`) |
| `push.test_credentials(app_id, {provider, token, validate_only?})` | `POST /v1/apps/{app_id}/push-credentials/test` | `PushTestResult` |
| `flows.push_results(flow_id, {step_id?})` | `GET /v1/flows/{flow_id}/push-results` (`step_id` in the query when given) | `FlowPushResults` |

- **Scopes:** `get_sending_status` needs `apps:read`; `update_sending` and the credential methods need `apps:manage`
  (`403`, `PermissionError`); `flows.push_results` needs `flows:read`.
- **`update_sending`:** only the settings given are sent (today the one switch, `clikgate_sends`, a boolean). Turning
  it on needs a stored key that isn't marked invalid: otherwise the API answers `400 push_credentials_missing`
  (`InvalidRequestError`, param `push_sending.clikgate_sends`). Turning it off keeps the keys; device tokens are
  deleted 30 days after both switches are off (`tokens_delete_at` in the status).
- **`set_apns_credentials`:** `key_id` and `team_id` are Apple's 10-character IDs; `topic` is the app's bundle ID;
  `p8` is the private key text (`-----BEGIN PRIVATE KEY-----…`); `environment` is `production` \| `sandbox` (unset:
  the API picks `production` for live keys and `sandbox` for test keys). Sent as given; a key is replaced, never
  added twice. The API refuses a key it can't read (`422 invalid_apns_key`, param `p8`) and an iOS app's topic that
  isn't its bundle ID (`422 topic_mismatch`, param `topic`).
- **`set_fcm_credentials`:** `service_account_json` is the service account file from the Firebase console: a string
  (the file's text) or a map (the parsed file), sent as given. The API refuses one it can't use
  (`422 invalid_service_account`, param `service_account_json`).
- **`test_credentials`:** sends one silent check push with the stored key to `token`, a device push token of your own
  test device, and gives Apple's or Firebase's answer. `validate_only` (Firebase only; the API refuses it for `apns`
  with `400 validate_only_not_supported`) asks Firebase to check the push without delivering it.
- **`flows.push_results`:** delivery counts per push step of the flow, newest data included (`step_id` narrows it to
  one step).
- **Local checks** (`InvalidRequestError`, `http_status` null, nothing is sent): an empty `app_id`, `flow_id`,
  `provider` or `token` is `invalid_argument` (param the argument); `update_sending` with no setting is
  `invalid_argument` (param `settings`), and a `clikgate_sends` that isn't a boolean is `invalid_argument` (param
  `clikgate_sends`); an empty `key_id`, `team_id`, `topic`, `p8`, `project_id` or `service_account_json` is
  `invalid_argument` (param its wire name). Everything else is checked by the API.
- **Idempotency** (section 7): a random key per call on `update_sending` (PATCH) and `test_credentials` (POST),
  reused across its retries. The two `set_*_credentials` (PUT) and `delete_credentials` (DELETE) send none, like every
  PUT and DELETE: the API honours the key on POST and PATCH only, a PUT replaces the stored key (sending it again is
  safe) and deleting a key that is already gone is `404`. Reads send none.
- **Never logged, never in an error message or `on_error` context made by the SDK:** the `p8` key, the service account,
  and the device token. (Bodies are never logged anyway, section 15.)
- **Errors from the API** (section 5): `400 push_credentials_missing` and `400 validate_only_not_supported`, `422
  invalid_apns_key`, `422 topic_mismatch` and `422 invalid_service_account` are `InvalidRequestError`s; an unknown app,
  flow or provider key is `404` (`NotFoundError`).

| Language | Example |
|---|---|
| Node | `await clikgate.push.setApnsCredentials(appId, { keyId, teamId, topic: 'com.shop.app', p8 }); await clikgate.push.updateSending(appId, { clikgateSends: true })` |
| Python | `clikgate.push.set_apns_credentials(app_id, key_id=key_id, team_id=team_id, topic="com.shop.app", p8=p8); clikgate.push.update_sending(app_id, clikgate_sends=True)` |
| PHP | `$clikgate->push->setApnsCredentials($appId, ['keyId' => $keyId, 'teamId' => $teamId, 'topic' => 'com.shop.app', 'p8' => $p8]); $clikgate->push->updateSending($appId, ['clikgateSends' => true])` |
| Laravel | `Clikgate::push()->updateSending($appId, ['clikgateSends' => true])` |
| Java | `clikgate.push().setApnsCredentials(appId, ApnsCredentialsParams.builder().keyId(keyId).teamId(teamId).topic("com.shop.app").p8(p8).build()); clikgate.push().updateSending(appId, UpdatePushSendingParams.builder().clikgateSends(true).build())` |
| .NET | `await clikgate.Push.SetApnsCredentialsAsync(appId, new ApnsCredentialsParams { KeyId = keyId, TeamId = teamId, Topic = "com.shop.app", P8 = p8 }); await clikgate.Push.UpdateSendingAsync(appId, new UpdatePushSendingParams { ClikgateSends = true })` |
| Go | `client.Push.SetAPNsCredentials(ctx, appID, clikgate.APNsCredentialsParams{KeyID: keyID, TeamID: teamID, Topic: "com.shop.app", P8: p8}); client.Push.UpdateSending(ctx, appID, clikgate.UpdatePushSendingParams{ClikgateSends: clikgate.Bool(true)})` |

Names per language (section 2 casing):

| Canonical | Node / PHP | Python | Java | .NET | Go |
|---|---|---|---|---|---|
| `push.get_sending_status` | `getSendingStatus` | `get_sending_status` | `getSendingStatus` | `GetSendingStatusAsync` | `GetSendingStatus` |
| `push.update_sending` | `updateSending(appId, {clikgateSends})` | `update_sending(app_id, clikgate_sends=)` | `updateSending(appId, UpdatePushSendingParams)` | `UpdateSendingAsync(appId, UpdatePushSendingParams)` | `UpdateSending(ctx, appID, UpdatePushSendingParams)` |
| `push.set_apns_credentials` | `setApnsCredentials(appId, {keyId, teamId, topic, p8, environment?})` | `set_apns_credentials(app_id, key_id=, team_id=, topic=, p8=, environment=)` | `setApnsCredentials(appId, ApnsCredentialsParams)` | `SetApnsCredentialsAsync(appId, ApnsCredentialsParams)` | `SetAPNsCredentials(ctx, appID, APNsCredentialsParams)` |
| `push.set_fcm_credentials` | `setFcmCredentials(appId, {projectId, serviceAccountJson})` | `set_fcm_credentials(app_id, project_id=, service_account_json=)` | `setFcmCredentials(appId, FcmCredentialsParams)` | `SetFcmCredentialsAsync(appId, FcmCredentialsParams)` | `SetFCMCredentials(ctx, appID, FCMCredentialsParams)` |
| `push.list_credentials` | `listCredentials` | `list_credentials` | `listCredentials` | `ListCredentialsAsync` | `ListCredentials` |
| `push.delete_credentials` | `deleteCredentials(appId, provider)` | `delete_credentials(app_id, provider)` | `deleteCredentials(appId, provider)` | `DeleteCredentialsAsync(appId, provider)` | `DeleteCredentials(ctx, appID, provider)` |
| `push.test_credentials` | `testCredentials(appId, {provider, token, validateOnly?})` | `test_credentials(app_id, provider=, token=, validate_only=)` | `testCredentials(appId, TestPushCredentialsParams)` | `TestCredentialsAsync(appId, TestPushCredentialsParams)` | `TestCredentials(ctx, appID, TestPushCredentialsParams)` |
| `flows.push_results` | `pushResults(flowId, {stepId?})` | `push_results(flow_id, step_id=)` | `pushResults(flowId)`, `pushResults(flowId, stepId)` | `PushResultsAsync(flowId, stepId = null)` | `PushResults(ctx, flowID, FlowPushResultsParams{StepID})` |

Python has the same methods on the async client (`await`). Laravel: `Clikgate::push()` and the container's
`Clikgate\Push` like the other resources. Provider constants where the language has constants: `apns`, `fcm`
(Java `PushProvider.APNS`, .NET `PushProvider.Apns`, Go `clikgate.PushProviderAPNs`, `PushProviderFCM`); providers and
results are plain strings, so a value added later works.

### 39.2 Models

Every model keeps unknown fields (section 23.3).

**`PushSendingStatus`** (`object: "push_sending_status"`): `app_id`, `clikgate_sends` (Clikgate sends the app's flow
push messages), `uninstall_checks` (Clikgate's uninstall checks use the same keys), `credentials`
(**`PushCredentialState[]`**: `provider` `apns` \| `fcm`, `status` `untested` \| `valid` \| `invalid`), `can_turn_on`
(a key for this mode that isn't marked invalid), `devices_with_token`, `tokens_delete_at` (when stored device tokens
are deleted, null while a switch is on), `last_7_days` (**`PushDeliveryCounts`**: `delivered`, `failed`, `pending`,
`opened`), `livemode`.
**`PushSendingSettings`**: `clikgate_sends`; other stored fields are kept.
**`PushCredential`** (`object: "push_credential"`): `id`, `app_id`, `provider`, `status`, `apns_key_id`,
`apns_team_id`, `apns_topic`, `apns_environment`, `fcm_project_id`, `fcm_client_email` (the service account's
address, never a person's), `last_tested_at`, `last_error`, `created_at`, `updated_at`, `livemode`. Never the key.
**`PushCredentialList`** (`object: "list"`): `data` (`PushCredential[]`).
**`PushTestResult`** (`object: "push_test_result"`): `provider`, `result` (`accepted` \| `unregistered` \|
`bad_token` \| `auth_error` \| `rate_limited` \| `error`, a string), `http_status`, `provider_reason`, `latency_ms`,
`livemode`.
**`FlowPushResults`** (`object: "list"`): `flow_id`, `data` (**`FlowPushStepResult[]`**: `step_id`, `delivered`,
`failed`, `pending`, `opened`, `failed_by_reason`, a map of reason (`unregistered`, `bad_token`,
`credentials_rejected`, `provider_error`, `no_credentials`, …) to count).

### 39.3 Webhook event

`app.push_credentials_invalid` (section 29): Apple or Firebase refused the app's stored key. `as_push_credential()`
gives the key's `PushCredential` (`status` `invalid`, `last_error`); the event's `provider_reason` and `http_status`
stay in `data`. It matches only that type. Upload a new key with `set_apns_credentials` / `set_fcm_credentials`.

### 39.4 Conformance

Suite `push_sending`:

| `call` | `args` | Canonical result |
|---|---|---|
| `push.get_sending_status` | `app_id` | the status |
| `push.update_sending` | `app_id`, `clikgate_sends?` | the stored settings |
| `push.set_apns_credentials` | `app_id`, `key_id`, `team_id`, `topic`, `p8`, `environment?` | the credential |
| `push.set_fcm_credentials` | `app_id`, `project_id`, `service_account_json` (a string or a map) | the credential |
| `push.list_credentials` | `app_id` | the list |
| `push.delete_credentials` | `app_id`, `provider` | `null` |
| `push.test_credentials` | `app_id`, `provider`, `token`, `validate_only?` | the test result |
| `flows.push_results` | `flow_id`, `step_id?` | the results |

`webhook_events` gains `webhooks.typed` with `as` `push_credential` (ids `webhook_events.push_credential` and
`webhook_events.push_credential.mismatch`).

## 40. Messages your server sends: `clikgate.messages`

A flow's email and SMS steps ask the business's own server to send, and its push step can. Clikgate makes one **send request**; the
SDK takes it in, fills the business's variables here, finds the contact here, sends through the business's own provider
and answers with a fixed word. **An address, a phone number, a name or a filled value never goes to Clikgate:** no call
below has a field for one, and none is ever in a log line, an error or an answer.

**Push has two routes.** Clikgate sends it, with the keys the business uploaded (section 39); or the business's own server does, as here: the option for a business that doesn't want
Clikgate to hold its push keys. READMEs and examples show email and SMS first, then push, and say which route is which.

### 40.1 Options

The client option `messages` (typed languages: an options type; Python and PHP: a dict/array whose unknown names are
`ConfigurationError invalid_option`):

| Canonical | Default | Rules |
|---|---|---|
| `variable_style` | `{{ }}` | `{{ }}`, `{ }`, `*\| \|*` or `% %`; anything else is `ConfigurationError invalid_option` (param `messages`) |
| `values_timeout` | 2 s | how long `on_values` may take; more than 0, at most 30 s |
| `send_timeout` | 60 s | how long a send function may take; more than 0, at most 600 s |
| `concurrency` | 5 | requests handled at the same time on the connection, 1 to 20 |

### 40.2 Methods

| Canonical | What it does |
|---|---|
| `messages.set_variables([{name, description?}])` | The variables this server fills: names and descriptions only. Kept, and declared by `connect` and `declare` |
| `messages.on_values(fn)` | `fn({customer_id, needed, channel})` returns name → value |
| `messages.on_contact(fn)` | Optional. `fn({customer_id, channel})` returns the address, number or tokens the send function gets as `contact`; nothing (or an empty text or list) means `skipped`, `no_contact`; an outcome (40.5) is the answer |
| `messages.on_send(channel, fn)` | The send function of `email`, `sms` or `push`: `fn(message)` sends, and returns an outcome or nothing (`accepted`). A second call for a channel replaces the first |
| `messages.connect()` | Opens the outgoing connection (40.6). Without a send function: `ConfigurationError` `messages_no_sender`. Calling it again does nothing |
| `messages.handler({secret?})` | The webhook route (40.7), in the forms of `signing.handler()` |
| `messages.handle_event(event)` | The same for an event the application already verified: returns the HTTP status and body to answer with |
| `messages.declare()` | `POST /v1/send-requests/server`: says which variables, style and channels this server has. `connect` does it by itself; a server that only uses the webhook route calls it once per deployment |
| `messages.fill(content, values, {format, variables?, style?})` | Section 40.4 |
| `messages.opt_out(customer_id, channel, {at?})`, `messages.opt_in(…)` | `POST /v1/message-opt-outs` with one item. A refused item is raised: `InvalidRequestError` with the item's code, never silently lost |
| `messages.report_opt_outs([{customer_id, channel, opted_out?, at?}])` | The same for 1 to 500 items; returns `{accepted, rejected: [{index, code}]}` |
| `messages.get_opt_outs(customer_id)` | `POST /v1/message-opt-outs/lookup`: `{object: "message_opt_out_status", email, sms, push}` |
| `messages.report_delivery([{id, status, at?}])` | `POST /v1/send-requests/reports`: 1 to 500 of `sent`, `delivered`, `opened`, `clicked`, `bounced`, `failed`, `unsubscribed`; returns `{accepted, rejected}` |
| `messages.start(id, lease_id, attempt_id?)`, `messages.result(id, lease_id, outcome, attempt_id?)` | `POST /v1/send-requests/{id}/start` and `/result`, for an application that takes requests in without the SDK's handler. Without an `attempt_id`, `start` makes a fresh one (40.5). `start` returns the API's answer with the `attempt_id` it sent added: the application gives it to `result`, which sends it when given. Without it a `retry` is refused |

- **Scope:** every call needs an API key with `messages:send`. The key's mode is the requests' mode: a test key gets Test requests only.
- **`at` is always sent** with an opt-out or opt-in. When the application gives none, it is the SDK clock's time (section 4's format) at the moment the application calls, taken once, before the first try: every retry sends the same body,
  and one that arrives late never counts as a newer choice than the one the person made in between. Items of one `report_opt_outs` call share that time. An `at` that is given is sent as it is.
- **The customer ID is in a body only,** never in a path, a query or a log line.
- **Private mode:** the local guard (section 12) doesn't apply here: an opt-out must always reach Clikgate, which keeps a keyed hash only.
- **Local checks** (`InvalidRequestError`, `http_status` null, nothing is sent): an empty or non-text `customer_id`, `id` or
  `lease_id`, or an `attempt_id` that is given and isn't 32 lower-case hex digits, is `invalid_argument`; a channel that isn't one of the three is `invalid_channel` (param `channel`); no item is
  `batch_empty`, more than 500 `batch_too_large`; more than 200 variables, or a variable without a text `name`, is
  `invalid_argument` (param `variables`); an outcome whose status or code isn't in 40.5 is `invalid_code` (param `code`).
- **`set_variables` sends nothing but `name` and `description`.** Every other field of an item is dropped. A description is cut
  to 120 code points and a name to 41, so that a name that is too long is still refused by name. What the API refuses
  (`refused: [{name, code}]`) is logged as one warning, `messages_variable_refused`; a name that doesn't match
  `[A-Za-z][A-Za-z0-9_]{0,39}` is not shown in it.
- **Idempotency:** the calls send a random key like every POST (section 7); the API ignores it on `/v1/send-requests/*`, where the request's `id` does that job.

Names per language (section 2 casing; Python's async client has the same names):

| Canonical | Node / PHP | Python | Java | .NET | Go |
|---|---|---|---|---|---|
| `messages.set_variables` | `setVariables` | `set_variables` | `setVariables` | `SetVariables` | `SetVariables` |
| `messages.on_values` | `onValues` | `on_values` | `onValues` | `OnValues` | `OnValues` |
| `messages.on_contact` | `onContact` | `on_contact` | `onContact` | `OnContact` | `OnContact` |
| `messages.on_send` | `onSend` | `on_send` | `onSend` | `OnSend` | `OnSend` |
| `messages.connect` | `connect` (PHP: a worker command) | `connect` | `connect` | `Connect` | `Connect` |
| `messages.handler` | `handler` | `handler` | `handler` | `MapClikgateMessages` | `Handler` |
| `messages.handle_event` | `handleEvent` | `handle_event` | `handleEvent` | `HandleEventAsync` | `HandleEvent` |
| `messages.fill` | `fill` | `fill` | `fill` | `Fill` | `Fill` |
| `messages.opt_out` | `optOut` | `opt_out` | `optOut` | `OptOutAsync` | `OptOut` |
| `messages.get_opt_outs` | `getOptOuts` | `get_opt_outs` | `getOptOuts` | `GetOptOutsAsync` | `GetOptOuts` |
| `messages.report_delivery` | `reportDelivery` | `report_delivery` | `reportDelivery` | `ReportDeliveryAsync` | `ReportDelivery` |

### 40.3 The send request

```json
{"object": "send_request", "id": "srq_…", "protocol": 1, "livemode": true, "channel": "email", "customer_id": "user_8841",
 "flow_id": "flw_…", "step_id": "stp_…", "purpose": "marketing",
 "created_at": "2026-12-19T09:00:00Z", "expires_at": "2026-12-20T09:00:00Z", "variable_style": "{{ }}",
 "variables": [{"name": "first_name", "source": "server", "kind": "text", "fallback": "there"},
               {"name": "coupon_code", "source": "clikgate", "kind": "text", "fallback": null, "value": "SAVE10"},
               {"name": "unsubscribe_url", "source": "server", "kind": "link", "fallback": null}],
 "email": {"subject": "…", "from_name": null, "html": "…", "text": "…", "provider_template_id": null}}
```

- `variable_style` is the style of **this** request's content: use it, not the option.
- `variables` lists every variable the content uses, once each, in order of first use. `fallback: null` means the message must
  not be sent without a value; `""` means leave it blank. `value` comes with `source: "clikgate"` only.
- `id` never changes for one message: hand it to a provider that takes an idempotency key.

What the send function gets (`message`): `id`, `channel`, `customer_id`, `livemode`, `flow_id`, `step_id`, `purpose`, `expires_at`,
`contact` (what `on_contact` returned, else null) and the channel's filled content:

| Channel | Fields, and the `fill` format of each |
|---|---|
| `email` | `subject` and `from_name` (`line`), `html` (`html`), `text` (`text`), `provider_template_id` (as given), `template_data` and `headers` |
| `sms` | `text` (`text`) |
| `push` | `app_id`, `title` (`line`), `body` (`text`), `image_url` and `deep_link` (as given: they never hold variables) |

- **`template_data`** (with a `provider_template_id`, else null): every variable of the request by name, each filled with format
  `line`. The provider's template escapes it.
- **`headers`**: `{"List-Unsubscribe": "<https://…>"}` when `variables` has `unsubscribe_url`, else empty. Set them on the email.
- `from_name`, `html`, `text`, `image_url`, `deep_link` can be null. The sender's address, reply-to and SMS sender ID are the server's own.
- The printed form of a `message` (`inspect`, `repr`, `toString`, a debugger's dump) shows its `id` and `channel` only.

### 40.4 `fill()`

`fill(content, values, variables, style, format)`, a pure function. **`format` has no default:** `html` escapes, `text` and `line`
don't, and a forgotten one must not send a customer's text as HTML. `style` defaults to the option; `variables` defaults to the
declared ones (`source: server`, `kind: text`, no fallback) and `unsubscribe_url` (`kind: link`). An unknown format or style
is `invalid_argument`.

A name is `[A-Za-z][A-Za-z0-9_]{0,39}`, ASCII, case-sensitive.

| Style | Looks like | Spaces or tabs inside |
|---|---|---|
| `{{ }}` | `{{first_name}}` | allowed |
| `{ }` | `{first_name}` | allowed |
| `*\| \|*` | `*\|first_name\|*` | allowed |
| `% %` | `%first_name%` | not allowed |

In this order:

1. Read the content **once**, left to right, finding variables of `style`. What was filled in is never read again.
2. A name that isn't in `variables` stays exactly as written.
3. The value is `variable.value` for `source: clikgate`, else `values[name]`: an entry of the map itself, never something the
   language's object inherits (`constructor` is a possible name). It is **missing** when it is absent or null; when it isn't a
   text or a whole number (true, decimals, lists and objects aren't text); and when nothing is left after trimming spaces, tabs,
   CR and LF from its ends. The trimmed text is used.
   - `kind: text`: also missing when it is longer than 1,000 code points; when it **holds a link** (below); or when nothing is left of
     it in format `line`. A fallback is the team's own words, and isn't judged.
   - `kind: link`: also missing when longer than 2,048 or not exactly `https://`, a host (1 to 253 of `A-Z a-z 0-9 . -`, the
     first and last a letter or digit), optionally `:` and 1 to 5 digits, optionally `/`, `?` or `#` and printable ASCII
     (`!` to `~`) without ``" ' < > \ ` { } | ^``. A user name is not possible.
4. A missing value takes the variable's `fallback`. With a `link`, or a null fallback, the content can't be filled:
   `MissingVariablesError`, `code` `missing_variable`, `names` = **every** such name once, in order of first use.
5. The value or fallback is cleaned. All formats: U+202A to U+202E and U+2066 to U+2069 are removed. `line`: each run of U+0000 to
   U+001F, U+007F to U+009F, U+2028 and U+2029 becomes one space, then the ends are trimmed. `text` and `html`: CR LF, then CR, become LF,
   and the others of that list are removed except tab and LF.
6. `html`: `&`, `<`, `>`, `"`, `'` become `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&#39;`, `&` first. Nothing else is escaped, and a text
   that already looks escaped is escaped again.
   **What the content begins, a value must not finish.** For `html`, look at the text right before each variable of `variables`, back to the variable before it or to the start. When it ends in `<` or `</`, that `<` is
   written `&lt;`. When it ends in `&` followed by nothing but `#`, ASCII letters and digits (or by nothing), that `&` is written `&amp;`. So `bad&{{b}}` with `#46;com` is `bad&amp;#46;com`, and `<{{b}}` with `!--` is `&lt;!--`. This is
   done for either `kind`, also when the fallback is used, and before the content is judged (below).
7. It is put in as plain text: `$1`, `\1`, `$&` and the like mean nothing.

**Links made by values.** Nobody but the team puts a link in a message: a customer who signs up as `bad.com` must not have it sent to anybody.

A text **holds a link** when one of these is true:

- it has `://` or `www.` (ASCII letters of either case), as it is or with every character of step 5 (directions and controls) taken out;
- it has a `web_address` of `signing/SPEC.md` 11.6, as it is or cleaned for the format `text`: the text is folded and its marks are taken out as
  there, nothing is allowed, and email addresses are found first and are no links. Only the text as it stands is read, not the other
  orders of a right-to-left text. `bad.com`, `bad。com` and `pay.bad.com/x` are links; `J.P. Morgan`, `2.5`, `10.30`, `10.pm` and
  `ada@example.com` aren't;
- the same once more with **every character that is still not ASCII replaced by a space**, after folding and without the marks: many programs end a link where another script begins.
  `bad.comж`, `bad.com中` and `中bad.com` are links. This second reading is for `fill` only: 11.6 itself doesn't change;
- that second reading, as it is or cleaned, has an **IPv4 address**: four groups of digits from 0 to 255, no leading zero, joined by full stops, whatever port or path follows. Before it stands no ASCII letter or digit, nor one and
  a full stop; after it no letter or digit, nor a full stop and a digit. `192.0.2.7`, `192.0.2.7:8080` and `192.0.2.7/pay` are links; `2.5`, `10.30`, `1.2.3`, `v1.2.3.4`, `1.2.3.4.5`, `256.1.1.1` and `1.250.000.000` aren't.

**Where a text goes in HTML.** In `html`, a `text` variable stands in the text between tags or in a **quoted** `alt` or `title`. One that is anywhere else counts as missing, **everywhere in this content**: in an `alt` or `title` without
quotes, in another attribute, in the name of an attribute or a tag, anywhere in a closing tag (in a quoted `title` of one too), in a `<!…>` or `<?…>`, or in a `style` or `script`. Tags are read as in 40.9 point 1, the variables still unfilled. A `link`
isn't looked at. This comes first, before the pieces below are read.

**Inside a comment** (`<!-- … -->`, read in the same way; one without an end goes to the end of the content) a `text` variable may stand: the comments for Outlook hold names. But its value must not end the comment. HTML ends one at `-->`
and at `--!>`, and takes `<!-->` and `<!--->` for whole ones. So a value that, cleaned for `text`, has `--` in it, starts with `-` or `!`, or ends with `-` counts as missing, **everywhere in this content**. No value that is left can make
these ends, also not with the text or a value next to it: the `>` of a value is always `&gt;`. A name like `Ada-Lu` can stand. A fallback isn't judged.

Values that are harmless alone can make a link together (`{{a}}{{b}}` with `bad` and `.com`), or with the text next to them. So, after step 3 and **before anything
is put in**, for each content by itself:

1. Take its texts as a reader sees them. `text` and `line`: the content. `html`: the text between tags, read as in 40.9 point 1 (inline tags join what is
   around them, every other tag is a line break, character references are read); `alt` and `title` are left out, step 3 has judged what goes there.
2. Cut them, the variables still unfilled, at spaces, tabs, CR, LF, U+00A0, U+2028 and U+2029. Spaces inside a variable's own brackets don't cut. (An SDK that
   marks the variables with a character takes that character out of the content first; this is for judging only.)
3. Look at each piece that has a `text` variable **with a value** in it, not its fallback. Put in every value and fallback, cleaned for `text` and not escaped, and
   `https://` for a variable of kind `link`. When the result holds a link, every `text` value in that piece counts as missing, **everywhere in this content**.
4. The pieces are looked at in the order they first appear, and a value that counts as missing does so for the pieces after it. Then again from the first one, with the
   fallbacks in place, until a pass changes nothing. Then fill; a null fallback is `missing_variable` as ever.
5. **At most 20 passes.** A pass looks at every piece once. When the 20th still changed something, every `text` value in the content (one in an `alt` or `title` too) counts as missing and nothing more is looked
   at: without the limit a long chain of variables takes time that grows with its square. The pass that finds nothing to change counts: 19 that change something are fine, 20 aren't.

- Each content of a message is judged alone: a value refused in the `html` can stand in the `subject`. An entry of `template_data` is a content of one variable.
- It is close to linear in the size of the filled text: a piece is read again only when a value in it changed, and a piece that comes twice is read once.

- `MissingVariablesError` holds names only. No error or log line of `fill` holds the content or a value.
- A language whose text type has subclasses or wrappers takes their plain text first (Python `str.__str__`), so that no
  override (an "already safe" HTML text, for example) changes what `replace` does.
- A variable of `kind: link` is written as a whole quoted `href`: the API promises it for `email.html`. An application that calls `fill` on HTML of its own keeps to the same place.

Cases: `conformance/vectors/message-fill-cases.json` (`filled` is the exact text, `missing` the exact names) and more in the suite.

### 40.5 What happens to one request

The first line that applies ends it. "Nothing" is no answer on the connection, and an empty `202` on the webhook route.

| | Step | Answer |
|---|---|---|
| 1 | It can't be read: no `id` of 1 to 64 of `A-Z a-z 0-9 _ -` (the whole text, no line end after it), another `protocol`, an unknown channel or style, an unreadable `expires_at`, a part missing, or a text in it that isn't valid Unicode (half of a surrogate pair; see below) | `failed`, `internal` (nothing without such an `id`: it would go into a path and a provider's fields) |
| 2 | Its `livemode` isn't the API key's mode | `failed`, `not_configured` |
| 3 | `expires_at` has passed | nothing |
| 4 | This process has the request in hand, or has started it | nothing |
| 5 | No send function for its channel | `failed`, `not_configured` |
| 6 | The text rules refuse its content (40.9) | `failed`, `content_refused` or `link_not_allowed`; `retry`, `internal` when the rules can't be read now |
| 7 | `on_values` is asked for the names with `source: server` (not called when there are none), and the content is filled. Something is missing: | `retry`, `values_unavailable` when `on_values` failed or was too slow and a missing name is the server's; else `skipped`, `missing_variable` |
| 8 | `on_contact`, when there is one: no contact, or an outcome | `skipped`, `no_contact`, or the outcome; `retry`, `internal` when it failed or took longer than 10 s |
| 9 | `expires_at` has passed | nothing |
| 10 | **`start`** with the lease and a fresh `attempt_id`. `409` (`already_started` among them): | nothing |
| | it never answered (network, timeout, 429, 5xx, after the retries of section 6): **don't send** | `retry`, `internal` |
| | any other answer: **don't send** | nothing (webhook: `503 start_refused`), one error line |
| 11 | The send function | its outcome |

**Half of a surrogate pair** (`"\ud83d"` alone) in one request of a lease: where the SDK can tell that request apart, row 1 is the rule and the other requests go on. Where the language's JSON reader refuses the whole
body, the answer to the lease counts as a failed poll (40.6): nothing in it is handled, and Clikgate offers the requests again when the leases are over. On the webhook route such a body is one that isn't JSON: 400 `invalid_payload` (40.7).
**Never** is a send function called for that request, in either case.

**Outcomes** (`status`, `code`, `retry_after_seconds`):

| `status` | `code` |
|---|---|
| `accepted` | none |
| `skipped` | `customer_not_found`, `no_contact`, `opted_out`, `missing_variable` |
| `failed` | `content_refused`, `link_not_allowed`, `provider_rejected`, `not_configured`, `internal` |
| `retry`: **certain that nothing was sent** | `rate_limited`, `provider_unavailable`, `values_unavailable`, `internal` |

- The send function returns an outcome, or nothing for `accepted`. Where a language returns any value, a value whose `status` is one of
  the four words is an outcome, **the value `false` is `failed`, `internal`** (many mail functions return it when they couldn't send; one error line,
  `messages_send_failed`), and every other value (true, a provider's answer) is `accepted`. Only the boolean itself: 0 and an empty text are `accepted`. An outcome with a code
  that isn't in its row is sent as `failed`, `internal`, with the warning `messages_invalid_outcome`.
- A typed language either requires an outcome (or nothing), or also takes a send function that returns a boolean: then `false` is `failed`, `internal` as above, and `true` is `accepted`. It never takes a boolean and ignores it.
- Where a send function can give back **an error and an outcome together** (Go), an explicit outcome counts and the error is only logged: the application knows
  best what its provider said. Unless `send_timeout` had passed: then it is `failed`, `internal`. An error alone is `failed`, `internal`.
- **A send function that throws, or passes `send_timeout`, is `failed`, `internal`, never `retry`:** the provider may have taken the message.
- `retry_after_seconds` goes with `retry` only, as a whole number held between 30 and 21,600; left out when not given (the API then chooses). The API holds
  it there too, and never refuses one.
- `skipped`, `opted_out` also records the opt-out.
- **Once per process.** The SDK remembers the IDs it has started (the newest 10,000), and those in hand, and doesn't send one again
  unless the outcome was `retry`.
- **Once for all processes: `attempt_id`.** 32 lower-case hex digits from the language's secure random source, made fresh for **each handling** of a
  request and sent with its `start`. The first one has the lease. The same lease with the same `attempt_id` is 200 again; with another one it is
  `409 already_started`, and nothing is sent. So the retries of section 6 for **that one call** MUST send the same `attempt_id` (a start whose answer was lost is
  still this handler's), and nothing else may reuse it: a webhook delivered twice to two processes is sent once. It is never derived from the
  request, the lease or the worker. What Clikgate answers to `start` (the mock server does the same):

  | Already started with | Answer |
  |---|---|
  | nothing, or its result was `retry` | 200, and this lease and `attempt_id` have it |
  | this lease and this `attempt_id` | 200 |
  | this lease and another `attempt_id` | `409 already_started` |
  | this lease, and only one of the two has an `attempt_id` | `409 already_started` |
  | this lease, and neither has one | 200 |
  | another lease | `409 already_started` |

  The SDKs always send one. Only an application that calls the API itself can leave it out, and then nothing protects it from a webhook that arrives twice.
- **Every answer of a handling has its `attempt_id`,** also one that never reached `start`: it is made when the handling begins, and goes into the `result` body and into the JSON of the webhook route. `retry` opens a
  started request again, so a process that lost the race must not be able to open it for the one that won. What Clikgate answers to `result` while the request is started:

  | Started with | `result` has | Answer |
  |---|---|---|
  | an `attempt_id` | the same one | taken |
  | an `attempt_id` | another one | `409 already_started`, nothing changes |
  | an `attempt_id` | none, `status` `retry` | `409 already_started`, nothing changes |
  | an `attempt_id` | none, another `status` | taken |
  | none | one | `409 already_started`, nothing changes |
  | none | none | taken |

  When the request isn't started, it is ignored. A 409 is final: the result is not sent again.
- **A function that passed its time limit** can't always be stopped. Where a language leaves it running (a thread), what it returns later
  is not used, and with 50 of them still running the connection takes nothing new in until some end, with one error line, `messages_functions_hang`.
- An application's exception is logged by its class name, never with its message or stack: either can hold an address.

### 40.6 The connection

The loop of `signing/SPEC.md` section 14 (lease, hand out, pace), as **one general leased-request loop** that signing and
messages both use: the pacing is the loop's; what to ask and how to handle an answer is each kind's. **A client with both runs
two loops, and neither waits for the other.**

```
POST /v1/send-requests/server   {"protocol":1,"worker_id":"<32 hex>","sdk":{"name":"node","version":"2.6.0"},
                                 "variable_style":"{{ }}","channels":["email","sms"],"variables":[{"name":"…","description":"…"}],
                                 "link_rules":{"domains":["shop.example.com","*.help.example.com"],"link_domains":["go.example.com"]}}
POST /v1/send-requests/lease    {"protocol":1,"worker_id":"<32 hex>","wait_seconds":25,"max_requests":5,"channels":["email","sms"]}
→ {"requests":[{"lease_id":"…","lease_seconds":60,"request":{…}}]}
POST /v1/send-requests/{id}/start    {"lease_id":"…","attempt_id":"<32 hex>"}
POST /v1/send-requests/{id}/result   {"lease_id":"…","attempt_id":"<the one of start>","status":"failed","code":"provider_rejected"}
```

- **One turn:** declare when it is due (the first turn, after `set_variables` or `on_send`, and every 12 hours), wait until a place is free,
  lease, hand each request out. `max_requests` is the number of free places, so a leased request never waits here for
  another one, and a slow provider doesn't hold up the rest. `channels` are those with a send function, in the order `email`, `sms`, `push`.
- **Declaring:** a network error, 401, 403, 429 or 5xx is a failed turn. Any other refusal is one warning (`messages_declare_failed`), and
  the next try is 12 hours later: a server whose variables aren't taken still sends. The API judges each variable by itself and never refuses the
  call for one; what it didn't take is in the answer's `variables.refused`. Names belong to the key's mode: a server that runs with a test and a live key has a client for each, and both declare.
- **`link_rules`: exactly when 40.9 applies** (message signing on, mode not `automatic`), also with two empty lists; left out otherwise, which clears what an earlier
  declaration said. `domains` and `link_domains` are `web.domains` and `web.link_domains` of the settings, in their order, a wildcard as `*.host`, the first 200 of each.
  Clikgate then refuses at publish what this server would refuse to send. When the settings can't be read now, nothing is declared: on the
  connection a failed turn, and `declare()` raises the error. Cases: `conformance/vectors/message-link-rules-cases.json` (settings, or null for signing off, and the `link_rules`, or null for none).
- **Lease:** one attempt, no retries of section 6; a deadline of `wait_seconds` and 10 seconds for the whole call; an answer of at most 8,388,608 bytes.
  It is read as in `signing/SPEC.md` section 14 (an unreadable answer is a failed poll; entries without a text `lease_id` are passed over).
- **Pacing:** that of `signing/SPEC.md` section 14. A 403 with `flows_sending_off` is one line of its own, `messages_sending_off`, and is asked again once a minute.
- A turn, and every wait between turns, MUST NOT keep a process alive. The calls that follow a lease (`start`, `result`) are ordinary calls.
- **`result`** goes through section 6 (retries). `409` is final: not needed, not repeated, and logged at debug level; any other failure is one error line, `messages_result_failed`.
- **`close()`** stops asking, then waits for the requests in hand within its timeout, so that a message that was sent is also answered. The
  shutdown hooks (section 9.4) do the same within their 5 seconds.
- **After a fork** (a pre-forking server) each child opens its own connection with a new `worker_id`.
- A runtime without a long-lived process (PHP under FPM) runs the loop from a worker command, or uses the webhook route.

### 40.7 The webhook route

For a serverless backend. Clikgate posts the event `send_request.created` to one webhook endpoint of the organisation, signed as every
webhook (section 14); `data.object` is the send request with `lease_id` added. The secret is the endpoint's (`whsec_…`): the option
`secret` (one, or a list during a rotation), else the environment's `CLIKGATE_WEBHOOK_SECRET`. The handler, in this order:

| | Answer |
|---|---|
| not `POST` | 405 `method_not_allowed`, `Allow: POST` |
| no secret is set | 503 `secret_not_set` |
| no `Clikgate-Signature`, or an empty one | 401 `missing_signature` |
| more than 4,194,304 bytes | 413 `request_too_large` |
| the signature is unreadable, more than 300 seconds off, or not this secret's | 401 and the code of section 14 |
| the body isn't a JSON object | 400 `invalid_payload` |
| another event type | 200, empty: nothing is done, one warning (`messages_other_event`). An endpoint that gets other events verifies them itself and calls `handle_event` for this type |
| no text `lease_id`, or no object | 400 `invalid_payload` |
| otherwise | 40.5: `200 {"status", "code"?, "retry_after_seconds"?, "attempt_id"}`, an empty `202`, or `503 start_refused` |

- Errors are `{"error": {"code", "message"}}`. Every answer has `Cache-Control: no-store`. Nothing of the body is echoed or logged.
- The method and header names are compared as on the signing route (`signing/SPEC.md` section 15), and an adapter whose framework
  has already parsed the body answers 400 `raw_body_required`.
- **Never plain text.** To Clikgate a 202 says that the result comes later, whatever its body. Any other 2xx that is empty, or is JSON without a `status`, counts as sent. JSON with an unknown `status`, and a body that isn't JSON
  (a sign-in page, "ok") or is longer than 16 KB, is `failed`, `internal` for a started request, and is tried again for another one. So an adapter answers with the status, headers and body above and nothing of its framework's.
- **Clikgate waits 10 seconds.** An answer that took longer than 8 is also sent with `result`, so a message that was sent late is still recorded.
- `handle_event` is for an event that was verified. It MUST NOT be given anything else.
- `send_request.created` has no accessor (section 29): the route above, or `handle_event(event)`, fills it, sends it once and answers. `send_request.failed` goes to any endpoint that asks for it, when a message wasn't sent and won't be tried again;
  `as_send_request_failure()` gives a **`SendRequestFailure`** (`object: "send_request"`): `id` (`srq_…`), `channel`, `status` (`failed`), `code`, `flow_id`, `step_id`, `failed_at`, `customer_id` (null when the event leaves it out: the person isn't known by a customer ID, or private mode is on), `livemode`. It holds no address and no text.

### 40.8 Logging

Never in a log line, an error or `on_error`: a customer ID, a contact, a value, content, a lease ID, an application's error message.
A line has a request's `id`, its channel, a status and a code. Codes: `messages_on` (info: the connection opened),
`messages_connection_refused` (error, once: 401 or 403), `messages_sending_off` (warn, once), `messages_connection_failed` (warn, after
the third failure in a row), `messages_declare_failed`, `messages_variable_refused`, `messages_invalid_outcome`, `messages_other_event`,
`messages_values_failed`, `messages_contact_failed` (warn), `messages_send_failed`, `messages_start_failed`, `messages_result_failed`, `messages_functions_hang` (error),
`messages_result_not_needed` (debug).

### 40.9 Text rules

When message signing is on in this client (section 33) and its mode isn't `automatic`, the content is checked **before** it is filled, with
the same settings:

1. **The texts**: every text of the channel's object (40.3) except the IDs and `image_url`. A `deep_link` is an address, not a text. Of `html`:
   the text between tags, each `alt` and each `title`; `style` and `script` elements and comments are left out (a comment ends where a browser ends it: `<!-->` is one); a tag that is never closed still counts; tags of `a`, `abbr`, `b`, `bdi`,
   `bdo`, `big`, `code`, `em`, `font`, `i`, `mark`, `s`, `small`, `span`, `strong`, `sub`, `sup`, `tt`, `u`, `wbr` join what is around them, and every other tag is a line break. Character
   references are read: numeric ones (with or without `;`) and, with `;`, `amp`, `lt`, `gt`, `quot`, `apos`, `nbsp`, `shy`, `zwnj`, `zwj`.
2. Each text is read twice: with a space for each listed variable, and with each `text` variable's Clikgate value or fallback in its place (a space when it has
   neither, and for a `link` variable: `unsubscribe_url` and `referral_link` aren't checked).
3. `content_refused`: the text's direction is `refused` (`signing/SPEC.md` 11.2), it asks for a secret (11.4), or it holds a blocked word (11.5).
   The rules on contact details and placeholders are not applied: a business's SMS may hold its phone number.
4. `link_not_allowed`: an address whose host isn't allowed. Allowed hosts: `web.domains`, `web.link_domains` (the host or one under
   it) and Clikgate's own link domains, because links in content are Clikgate links by then.
   - In a text: each `web_address` of the contact rule (11.6) with nothing allowed, judged here. It is allowed when it has no scheme or `https`, its host is an
     allowed one, and nothing follows the host but `/`, `?` or `#` with anything after it, or the marks ``. , ; : ! ? ) ] } ' " » ” ’`` alone.
     A host counts as it is written: one that is only an allowed host once look-alike letters are read as Latin ones is refused.
   - An `href`, its character references read and the spaces at its ends dropped, is allowed when it is exactly one `link` variable, starts with `#`, `mailto:`, `tel:` or
     `sms:` (contact details, which aren't judged here), or is `https://` with an allowed host followed by nothing, `/`, `?` or `#` (so no user name and no port)
     and no space, control character or `\`. Anything else is refused.
   - A `deep_link` that starts with `http:` or `https:` (either case) is judged as an `href`. Other schemes and paths are the app's own.
   - Any other variable inside an address is refused, whatever its value: in a text, one that stands in a run without spaces after `://`.
5. `content_refused` is said when both apply.

The variables' values are the business's own and are not checked. It is a second look at what Clikgate sends, next to the checks made when the
flow was published, and not a sanitiser for HTML.

Cases: `conformance/vectors/message-content-cases.json` (settings, a request's channel object and variables, and the code or null).

### 40.10 Conformance

Suite `messages`:

| `call` | `args` | Canonical result |
|---|---|---|
| `messages.fill` | `content`, `values`, `format`, `variables?`, `style?` | `{"value"}`; `MissingVariablesError` has `names` |
| `messages.set_variables` | `variables` | `null` |
| `messages.declare` | — | the answer |
| `messages.opt_out`, `messages.opt_in` | `customer_id`, `channel`, `at?` | `null` |
| `messages.report_opt_outs` | `opt_outs` | `{accepted, rejected}` |
| `messages.get_opt_outs` | `customer_id` | the status |
| `messages.report_delivery` | `reports` | `{accepted, rejected}` |
| `messages.start` | `id`, `lease_id`, `attempt_id?` | `{id, status, attempt_id}` |
| `messages.result` | `id`, `lease_id`, `status`, `code?`, `retry_after_seconds?`, `attempt_id?` | `{id, status}` |
| `messages.poll` | the application (below) | one turn of the connection, and its requests handled: `{"sent", "values_calls"}` |
| `messages.webhook` | the application, `method?` (`POST`), `headers`, `raw_body`, `secret` (a text, a list or null) | `{"status", "body" (JSON, null when empty), "sent", "values_calls"}` |

**The application** a `poll` or `webhook` step describes; the runner registers it before the step:

| Arg | Meaning |
|---|---|
| `channels` | the channels that get a send function |
| `values` | absent: no `on_values`. `{"return": {…}}` returns that; `{"throw": "text"}` throws an error with that text; `delay_ms` waits (real time) first |
| `contact` | absent: no `on_contact`. `return`, `throw` as above; `{"outcome": {…}}` returns an outcome |
| `send` | absent: returns nothing. `return`, `outcome`, `throw` as above |

`sent` is what the send functions got, in order, as wire JSON: the fields of `message` in 40.3 with the channel's object under its name.
`values_calls` is what `on_values` got: `{customer_id, needed, channel}`. The case's client can have `messages: {variable_style, values_timeout_ms}`.

Two parts of the case format exist for requests handled at the same time: a scripted response with `for` (a path) answers only a request to that
path, and `expect.unordered` compares the requests without their order.

## 41. Provider connectors: `clikgate.connectors`

Ready-made send functions for `messages.on_send` (section 40), in Node, Python, PHP and Go. A connector sends one message through the business's own account, from the
business's own server, and turns the provider's answer into an outcome of 40.5. Clikgate never gets the credentials, the recipient or anything the provider said.
The other SDKs have `on_send` with a function of one's own.

```python
clikgate.messages.on_contact(lambda request: customers.email(request.customer_id))
clikgate.messages.on_send("email", connectors.sendgrid(api_key=os.environ["SENDGRID_API_KEY"], from_email="hello@shop.example"))
```

| Channel | Connectors |
|---|---|
| `email` | `sendgrid`, `brevo`, `ses` (Amazon SES), `smtp` |
| `sms` | `termii`, `infobip`, `africas_talking`, `twilio` |
| `push`, when Clikgate holds no push keys | `fcm` (Firebase Cloud Messaging), `apns` (Apple Push Notification service) |

Names: `africasTalking` in Node and PHP, `AfricasTalking` and the like in Go. They are a module of their own (`@clikgate/node/connectors`, `clikgate.connectors`), so that a server
without them loads nothing. No provider's library is a dependency. What comes back is a plain function: an application can wrap it, or call it for one channel of several apps.

### 41.1 Options

Wrong options are found when the connector is made: `ConfigurationError`, `code` `invalid_option`, `param` the option's name. So are a missing one and one that isn't known.
A message never holds an option's value.

| Connector | Required | Optional |
|---|---|---|
| all | | `timeout` (10 s, at most 15, for each call) |
| every email | `from_email` | `from_name`, `reply_to` |
| `sendgrid` | `api_key` | `region` (`global`, or `eu`) |
| `brevo` | `api_key` | |
| `ses` | `region` | `credentials` (`access_key_id`, `secret_access_key`, `session_token?`, or a function that returns them), `configuration_set` |
| `smtp` | `host` | `port` (465 for `tls`, 587 for `starttls`, 25 for `none`), `security` (`starttls`, or `tls`, `none`), `username` and `password` (both or neither) |
| `termii` | `api_key`, `sender`, `base_url` (the account's own, from the Termii dashboard) | `channel` (`generic`, or `dnd`) |
| `infobip` | `api_key`, `sender`, `base_url` (the account's own) | |
| `africas_talking` | `api_key`, `username` | `sender` |
| `twilio` | `account_sid`; `auth_token`, or `api_key` and `api_key_secret`; `sender` or `messaging_service_sid` (one of the two) | |
| `fcm` | `service_account` (Google's JSON file: its text, or read: `project_id`, `client_email`, `private_key`) | `on_invalid_token` |
| `apns` | `key_id`, `team_id`, `p8` (the key file's text), `topic` (the app's bundle ID) | `environment` (`production`, or `sandbox`), `on_invalid_token` |

- `base_url` is `https` with a host and nothing else; without `https://` in front it is added. `http` only for `localhost`, `127.0.0.1` and `[::1]`.
- `ses` without `credentials` finds them where the process runs, as the AWS key vault does (`signing/SPEC.md`, "Key vaults").
- `smtp` with `security: none` and a `username` is refused, unless the host is `localhost`, `127.0.0.1` or `::1`: a password never goes over the network unprotected.
- The printed form of an option, a connector or an error never shows a credential.

### 41.2 Who gets it

`message.contact` is what `on_contact` returned; a connector needs it.

| | Taken as | Not usable |
|---|---|---|
| nothing (no `on_contact`), or not a text | | `failed`, `not_configured` |
| `email` | one address, without spaces at its ends: `local@domain`, at most 254 characters, the local part 1 to 64 of printable ASCII without space and ``" ( ) , : ; < > @ [ \ ]``, the domain of letters, digits, `.` and `-` with a letter or digit at each end | `skipped`, `no_contact` |
| `sms` | one number with its country code. Spaces, `-`, `.`, `(` and `)` are dropped, then a `+` or `00` in front; 8 to 15 digits are left, the first not 0 | `skipped`, `no_contact`: a local number (`0803…`) is never guessed |
| `push` | one device token, or a list of up to 20: `apns` 1 to 200 hex digits (an even number), `fcm` 1 to 4,096 printable ASCII characters without a space. The same one twice is one | `skipped`, `no_contact` when none is left |

**Several devices** are sent one after another; no new one is begun 30 seconds after the first. One outcome for all, the first line that applies: one was accepted: `accepted`; one is
unsure (`failed`, `internal`): that; one is a `retry`: that one; one is another `failed`: the first of them; every token is gone: `skipped`, `no_contact`. So a device that has the message never gets it again.

**`on_invalid_token`** is called with `{token, customer_id, app_id}` when the provider says that a token is gone for good (FCM `UNREGISTERED`, APNs 410), so that the application deletes it. What it
returns or raises changes nothing. Clikgate isn't told the token. An APNs `BadDeviceToken` is **not** such an answer: it is also what a token of the other environment gets.

### 41.3 What an answer means

`retry` is for one thing: it is certain that nothing was sent. The provider's own rules (41.4 to 41.6) come first, then this table:

| What happened | Outcome |
|---|---|
| No connection was made: the name wasn't found, it was refused, TLS failed, or the time was over before there was one | `retry`, `provider_unavailable` |
| The connection was lost, the time was over or the answer can't be read **after** the connection was made | `failed`, `internal` |
| 2xx | `accepted` |
| 429 | `retry`, `rate_limited`, with `Retry-After` when it is a whole number of seconds |
| 401, 402, 403, 404, 3xx (a redirect is never followed) | `failed`, `not_configured` |
| 408, 5xx | `failed`, `internal`: the provider may have taken it |
| any other 4xx | `failed`, `provider_rejected` |

- **One call for one message.** A connector never repeats a call that can send, with the one exception in 41.6. Nor does its HTTP client: each call has a **connection of its own**, because a kept one
  may be closed by the other side just as a message is written to it, and nobody can tell then. (`apns` keeps its one HTTP/2 connection, as Apple asks, and opens a new one after 5 minutes without use.)
- At most 1,048,576 bytes of an answer are read. The proxy of the environment is used as in section 6 (not for `smtp` and `apns`).
- A call that only gets an access token (`fcm`, `ses` credentials) sends nothing. Its failure is a `retry`, `provider_unavailable`, also at a 5xx and a timeout; 429 is `retry`, `rate_limited`; another 4xx is `failed`, `not_configured`.
- **The log.** When the outcome isn't `accepted`, the SDK writes one warning, `messages_provider_answer`: the outcome, the request's ID and a **note**, `{connector}: {status}`, then a space and the provider's **code** when
  it gave one that matches `[A-Za-z0-9_.-]{1,60}`: `twilio: 400 21610`. `smtp` has the step in its place: `smtp: 550 rcpt` (`greeting`, `ehlo`, `starttls`, `auth`, `mail`, `rcpt`, `data`, `body`), and the access token's call is `fcm: token 400 invalid_grant`.
  Without an answer the status is a word: `not_connected`, `lost`, `timeout`, `unreadable`, and before any call `contact_missing`, `contact_unusable`, `content_empty`, `template`, `credentials`, `starttls_missing`, `auth_missing`. Never the provider's text, an address, a number, a token, a template's data or a credential: a provider's error text often repeats the recipient.
  The same goes for exceptions.
- **The request's ID** (`srq_…`) is given to the provider wherever it has a place, below. Where the provider compares it, the same message is never sent twice. *UUID of the ID*: the first 16 bytes of the SHA-256 of its UTF-8
  text, with the version (4) and variant bits set, in lower-case hex with hyphens.
- **Delivery reports** aren't read by the connectors. The provider's webhook goes to the application, which finds the request's ID in it where the provider returns it, and calls `messages.report_delivery`.
  An opt-out a provider tells there goes to `messages.opt_out`.

### 41.4 Email

`from_name` is the message's, else the option's. `text` and `html` are sent when they aren't null or empty. `headers` of the message (`List-Unsubscribe`) are always passed on. With a
`provider_template_id` the template is used and `template_data` is its data. A message with no text, no html and no template is `failed`, `not_configured`.

| | Call | The request's ID | Its own answers |
|---|---|---|---|
| `sendgrid` | `POST https://api.sendgrid.com/v3/mail/send` (`api.eu.sendgrid.com`), `Authorization: Bearer`: `personalizations[{to, custom_args, dynamic_template_data?}]`, `from`, `reply_to?`, `subject`, `content[{type, value}]` (`text/plain` first) or `template_id`, `headers?` | `custom_args.clikgate_message_id` (comes back in its event webhook) | |
| `brevo` | `POST https://api.brevo.com/v3/smtp/email`, `api-key`: `sender`, `to`, `replyTo?`, `subject`, `textContent?`, `htmlContent?` or `templateId` (a whole number; else `failed`, `not_configured`) and `params?`, `headers` | `headers.idempotencyKey` (the UUID of the ID) and `headers.X-Mailin-custom` (the ID, comes back in its webhook) | 400 `duplicate_parameter`: `accepted`, it has this message |
| `ses` | `POST https://email.{region}.amazonaws.com/v2/email/outbound-emails` (`amazonaws.com.cn` for `cn-` regions), Signature Version 4, service `ses`: `FromEmailAddress`, `Destination.ToAddresses`, `ReplyToAddresses?`, `Content.Simple{Subject, Body{Text?, Html?}, Headers?}` or `Content.Template{TemplateName, TemplateData (JSON text), Headers?}`, `EmailTags`, `ConfigurationSetName?` | the tag `clikgate_message_id` (comes back in its events) | by the error's type, from `x-amzn-ErrorType` (up to a `:`) or the body's `__type` (after a `#`), without an `Exception` at its end: `Throttling`, `TooManyRequests`: `retry`, `rate_limited`; `AccountSuspended`, `SendingPaused`, `MailFromDomainNotVerified`, `LimitExceeded`: `failed`, `not_configured` |

**`brevo` reads its template language in a content too**, without any `templateId`: `{{params.x}}` in `htmlContent`, `textContent` and `subject` is replaced. A customer's text must not be read that way, so in the sender's name, `subject`, `textContent` and `htmlContent`
a space is put after every `{` that another `{`, a `%` or a `#` follows directly: `{{x}}` is sent as `{ {x}}`, `{{{` as `{ { {`. `params` stay as they are: they are data.

Texts in `ses` have `Charset` `UTF-8`. A name is `"Name" <address>` with `"` and `\` escaped, or for other than printable ASCII an RFC 2047 encoded word (`=?UTF-8?B?…?=`, split at 45 bytes of UTF-8, never inside a character).

**`smtp`**: one connection for one email. `EHLO`, `STARTTLS` and `EHLO` again with `security: starttls`, `AUTH PLAIN` (else `LOGIN`) with a `username`, `MAIL FROM`, `RCPT TO`, `DATA`. The certificate is checked, and a server that doesn't offer `STARTTLS`
gets nothing more: `failed`, `not_configured`. The email: `From`, `To`, `Reply-To`, `Subject`, `Date` (in UTC, `+0000`), `Message-ID` (`<{id}@{domain of from_email}>`), `MIME-Version`, then the message's headers;
`multipart/alternative` (text first) when there are both, UTF-8, `quoted-printable` or `base64`. A line break in a header value is never written. A header of the message is written whole when it is printable ASCII, else as encoded words; **everything that is
written to the connection is ASCII**, and no character is ever cut to one byte (U+010A would become a line end). A `provider_template_id` is `failed`, `not_configured`.

| Where it stopped | Outcome |
|---|---|
| no connection, TLS failed, or the connection was lost or the time over before the server's 354 to `DATA` | `retry`, `provider_unavailable` |
| a 4xx answer at any point (also to the email itself: the server says it didn't take it) | `retry`, `provider_unavailable` |
| a 5xx to `AUTH`, or no way to sign in that both know; 530 and 535 anywhere | `failed`, `not_configured` |
| any other 5xx | `failed`, `provider_rejected` |
| the connection was lost or the time over once the first byte of the email was written | `failed`, `internal` |
| 2xx to the email | `accepted`, whatever happens to `QUIT` |

### 41.5 SMS

| | Call | The request's ID | Its own answers |
|---|---|---|---|
| `termii` | `POST {base_url}/api/sms/send`, JSON `api_key`, `to` (digits), `from`, `sms`, `type` (`plain`, or `unicode` for a text with a character that isn't in the GSM alphabet), `channel` | no place for it | 2xx is `accepted` when the body has a `message_id` or `code` `ok`, else it can't be read |
| `infobip` | `POST {base_url}/sms/3/messages`, `Authorization: App`, `messages[{sender, destinations[{to (digits), messageId}], content{text}}]` | `messageId` (comes back in its reports, and refused a second time when the account has that on) | 2xx by `messages[0].status`: `id` 23 (duplicate) `accepted`; 21 `retry`, `provider_unavailable`; 6, 11, 12, 13, 17, 18, 19 (account, credit, sender, route) `failed`, `not_configured`; else `groupId` 1 and 3 `accepted`, 2, 4 and 5 `failed`, `provider_rejected`; no status can't be read |
| `africas_talking` | `POST https://api.africastalking.com/version1/messaging` (`api.sandbox.africastalking.com` for the username `sandbox`), `apiKey`, `Accept: application/json`, a form: `username`, `to` (`+` and digits), `message`, `bulkSMSMode=1`, `from?` | no place for it | 2xx by `SMSMessageData.Recipients[0].statusCode`: 100, 101, 102 `accepted`; 402, 405 (sender, balance) `failed`, `not_configured`; 500, 501 `failed`, `internal`; another `failed`, `provider_rejected`. No recipient: `SMSMessageData.Message` `InvalidSenderId` is `not_configured`, another text `provider_rejected` (its code is `no_recipient`); neither can't be read |
| `twilio` | `POST https://api.twilio.com/2010-04-01/Accounts/{account_sid}/Messages.json`, `Authorization: Basic` (`account_sid:auth_token`, or `api_key:api_key_secret`), a form: `To` (`+` and digits), `From` or `MessagingServiceSid`, `Body` | no place for it | by the error's `code`: 21610 (the person answered STOP) `skipped`, `opted_out`; 20429, 21611 `retry`, `rate_limited`; 21212, 21408, 21603, 21606, 21608, 21659, 21703, 21705 (sender, region, account) `failed`, `not_configured` |

The GSM alphabet: ``@£$¥èéùìòÇ LF Øø CR ÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ space !"#¤%&'()*+,-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà`` and, two places each, ``FF ^{}\[~]|€``.

### 41.6 Push

The message's `deep_link` goes to the app as the data field `deep_link`, for the app to open when the notification is tapped, and the request's ID as `clikgate_message_id`, for a report that it was opened.

**`fcm`**: `POST https://fcm.googleapis.com/v1/projects/{project_id}/messages:send`, `Authorization: Bearer`, one call for each token:

```json
{"message": {"token": "…", "notification": {"title": "…", "body": "…", "image": "…"},
  "data": {"clikgate_message_id": "srq_…", "deep_link": "…"},
  "android": {"priority": "high", "ttl": "86399s", "notification": {"tag": "srq_…"}},
  "apns": {"headers": {"apns-priority": "10", "apns-expiration": "1793101140", "apns-collapse-id": "srq_…"},
           "payload": {"aps": {"sound": "default", "mutable-content": 1}}, "fcm_options": {"image": "…"}}}}
```

`image`, `fcm_options` and `mutable-content` only with an `image_url`. `ttl` is the whole seconds until `expires_at` (0 to 2,419,200) and `apns-expiration` its seconds since 1970. The tag and the collapse ID make a second copy replace the first on the phone.

The access token: `POST https://oauth2.googleapis.com/token`, a form with `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer` and `assertion`, a JWT (`RS256`, `iss` the `client_email`, `scope`
`https://www.googleapis.com/auth/firebase.messaging`, `aud` that address, `iat` now, `exp` an hour later). It is kept until 5 minutes before `expires_in` is over, and dropped at a 401
(unless a newer one took its place). Before **each** device's call the SDK makes sure there is one, and gets it when there isn't: a call never goes out with an empty one. When that fails, no further device is tried, and the failure counts as one more result when the devices become one outcome (41.2).

By the `errorCode` in `error.details`: `UNREGISTERED`: the token is gone; `QUOTA_EXCEEDED`: `retry`, `rate_limited`, 60 seconds when no `Retry-After` is given; `SENDER_ID_MISMATCH`, `THIRD_PARTY_AUTH_ERROR`: `failed`, `not_configured`;
`UNAVAILABLE`, and any 503: `retry`, `provider_unavailable`, with `Retry-After`. `INVALID_ARGUMENT` is `provider_rejected` by the table: it can be the content as well as the token.

**`apns`**: `POST https://api.push.apple.com/3/device/{token}` (`api.sandbox.push.apple.com`) over HTTP/2, the headers `authorization: bearer {JWT}`, `apns-push-type: alert`, `apns-topic`, `apns-priority: 10`, `apns-expiration`
(`expires_at`), `apns-collapse-id` (the request's ID) and `apns-id` (the UUID of the request's ID, a LF and the token):

```json
{"aps": {"alert": {"title": "…", "body": "…"}, "sound": "default", "mutable-content": 1}, "clikgate_message_id": "srq_…", "deep_link": "…", "image_url": "…"}
```

The JWT: `ES256`, `kid` the `key_id`, `iss` the `team_id`, `iat`. One is used for 50 minutes: Apple refuses one older than an hour, and more than one in 20 minutes.

Any answer but 200 says that Apple didn't take it. By status and `reason`: 410: the token is gone; `TooManyProviderTokenUpdates`: `retry`, `rate_limited`, 1,200 seconds; another 429: `retry`, `rate_limited`; 5xx: `retry`, `provider_unavailable`, 900 seconds;
`DeviceTokenNotForTopic`, `BadTopic`, `MissingTopic`, `TopicDisallowed`: `failed`, `not_configured`; the rest by the table. A 403 `ExpiredProviderToken` is **the one answer after which the same call is made again**, once, with a new JWT.
A stream that HTTP/2 says was never worked on (`REFUSED_STREAM`, or above the last stream of a `GOAWAY`) counts as no connection.

### 41.7 Conformance

`conformance/vectors/message-connector-cases.json`, run by each SDK's unit tests against a stand-in for its HTTP client. Nothing is ever sent, and every key in it is made up.

- `options`: cases that make a connector: `connector`, `options`, and `error` (the `param` of the `invalid_option`) or null.
- `cases`: `connector`, `options`, `message` (the wire form of 40.10 `sent`), `exchanges`, `outcome`, `log` (the note of 41.3, or null), and `invalid_tokens` when there are any. `send` (1 when absent) says how many times the message is sent by the same connector.
- An exchange is the request the SDK must make (`method`, `url`, `headers`: those named, `json` or `form`: all of it) and what it gets: `answer` (`status`, `headers?`, `json?` or `text?`), or `fail`: `not_connected`, `lost`, `timeout` (the two after the connection was made).
- In an expected value `{"$regex": "…"}` is a text that matches, and `{"$jwt": {"header", "claims"}}` a JWT with exactly these, signed by the key below. `json_text` is a text that holds that JSON.
- In options `{"$key": "rsa"}` and `{"$key": "p256"}` stand for the PEM (PKCS #8) of a private key the test makes for itself. The clock stands at `now_ms`.
- `smtp`: cases against `conformance/mock-server/smtp.mjs`, a stand-in mail server without TLS on this machine: `node smtp.mjs` prints `CLIKGATE_SMTP_READY {"port", "control"}`; `POST {control}/script` sets how it behaves (the case's `server`), and
  `GET {control}/session` gives what it got, its email decoded (`session`: what is named in it must be there, and the headers in `mail.absent` must not).
- `timeout` is in seconds here, as in `clikgate.messages`' options each language uses its own unit.

## 42. Rich push from your own server

A flow's push step can name a **rich push design** (a countdown, a big picture, a progress bar, a carousel, buttons). When the business's own server sends that push (section 40), the
send request carries the design's IDs in `push.rich`, and the app's rich push add-on draws the design, which it fetches signed from Clikgate. The push itself carries IDs and a few
values, never the design. `push.title` and `push.body` stay the plain push: an SDK that doesn't know `rich` sends them as before, and every phone without the add-on shows them.

Nothing here changes a push without `rich`: its message, and the requests of `fcm` and `apns`, are byte for byte those of sections 40 and 41.

### 42.1 `message.push.rich`

The send request (40.3) of a rich push step:

```json
"push": {"app_id": "app_…", "title": "Your bill is due", "body": "…", "image_url": null, "deep_link": "https://go.shop.example/pay",
  "rich": {"design_id": "iam_…", "version": 3, "variant": "b", "group": "pug_…", "template": "countdown", "android_data": true,
           "values": [{"name": "ends_at", "kind": "number", "template": "{{due_at}}"}, {"name": "reward_amount", "kind": "text", "template": "{{amount_due}}"}],
           "fixed_values": {"progress": 40}, "expires_at": 1798761600}}
```

The send function's `message.push` gets `rich`: **null** when the request has none (or `null`), else this object:

| Field | Type | Read from the request |
|---|---|---|
| `design_id` | text | `design_id`, `iam_` and 26 of `0-9 A-Z a-z` |
| `version` | whole number | `version`, a whole number of at least 1 (a JSON number: `"3"` is not one) |
| `variant` | text or null | `variant`: null, or one letter `a` to `e` (the A/B version this person gets) |
| `group` | text | `group`, `pug_` and 26 of `0-9 A-Z a-z`: the push's identity for a later clean-up |
| `template` | text | `template`, `[a-z][a-z_]{0,39}` (`big_image`, `countdown`, `progress`, `carousel`) |
| `android_data` | boolean | `android_data`, `true` or `false`: whether every Android device of this person can draw it |
| `values` | name → whole number or text | `fixed_values` and `values`, filled and shaped (below); `{}` when there are none |
| `expires_at` | whole number or null | `expires_at`: null, or Unix seconds from 0 to 253402300799. After it the phone doesn't show the design |

**One field that can't be read** (missing, another type, another shape, `rich` that isn't an object) makes `rich` null: the plain push is sent, as an SDK without this section sends it. No
warning, nothing logged. The request itself is handled as before (40.5): a `rich` never makes it unreadable.

**Values.** The design shows a few values per person. Only these names are known, and each has its type; `kind` doesn't change it:

| Name | Type | Taken when |
|---|---|---|
| `ends_at` | whole number | 0 to 253402300799 (Unix seconds) |
| `progress` | whole number | 0 to 100 |
| `reward_amount`, `campaign_name`, `first_name_of_referrer`, `partner_display_name` | text | not empty |

1. `fixed_values` first: the step's own values, the same for everyone. An entry is taken when its name is `ends_at` or `progress` and its value is a JSON whole number in range; others are left out.
2. Then each item of `values`, in order. An item without a `name`, a `kind` of `number` or `text`, and a `template` text of 1 to 200 characters is left out. Its `template` is filled with
   `fill()` (40.4) in format `line`, with the request's `variables` and the values `on_values` gave, like the title. Its variables are in the request's `variables`, so a missing one
   without a fallback makes the whole message `skipped`, `missing_variable` (40.5 row 7), as in any other field. The filled text is then taken by its name's type: for a whole number it
   must be 1 to 15 ASCII digits (`" 1798761600 "` is trimmed by `fill`; `-5`, `1.5` and `soon` are not taken) and in range; a text must not be empty. One that isn't taken is left out, and
   a fixed value of the same name stays. One that is taken replaces it. An unknown name is left out.
3. **More than 512 bytes**: when the values written as in 42.2 (`cg_x`) are more than 512 bytes of UTF-8, `values` is `{}`. The phone then uses the design's own.

The wire form (40.10 `sent`) has `rich` in `push`: null, or the object above with `values` as a JSON object.

### 42.2 `rich_push_data(message)`

A pure function of the message: null when `message.push` or `message.push.rich` is null, else what a push needs to carry for the add-on. A send function of one's own (any
provider, the SDKs without connectors) uses it; the `fcm` and `apns` connectors use it themselves.

| Canonical | Node | Python | PHP | Java | .NET | Go |
|---|---|---|---|---|---|---|
| `rich_push_data(message)` | `richPushData(message)` (from `@clikgate/node`) | `clikgate.rich_push_data(message)` | `\Clikgate\Messages\RichPush::data($message)` | `RichPush.data(message)` | `RichPush.Data(message)` | `clikgate.RichPushData(message)` |

```json
{"data": {"cg_t": "rp", "cg_d": "srq_…", "cg_m": "iam_…", "cg_v": "3", "cg_a": "b", "cg_g": "pug_…", "cg_l": "https://go.shop.example/pay",
          "cg_x": "{\"ends_at\":1798761600,\"progress\":40}", "cg_e": "1798761600", "cg_ft": "Your bill is due", "cg_fb": "Pay before …"},
 "data_only": true,
 "apns": {"aps": {"mutable-content": 1, "category": "cg_rp_countdown", "thread-id": "pug_…"},
          "cg": {"t": "rp", "d": "srq_…", "m": "iam_…", "v": 3, "a": "b", "g": "pug_…", "l": "https://go.shop.example/pay", "x": {"ends_at": 1798761600, "progress": 40}, "e": 1798761600}},
 "collapse_id": "pug_…",
 "expires_at": 1798761600}
```

- **`data`**: the add-on's data fields, every value a text (FCM data, and Android's). `cg_t` is `rp`. `cg_d` is the **message's `id`** (`srq_…`): the add-on sends it back with every
  event, and that is how Clikgate counts who saw a push the business's server sent. `cg_m` `design_id`, `cg_v` `version` in decimal, `cg_a` `variant` (absent when null), `cg_g` `group`,
  `cg_l` the message's `deep_link` (absent when null or empty), `cg_x` the values (absent when `{}`), `cg_e` `expires_at` in decimal (absent when null or 0), `cg_ft` the filled title
  and `cg_fb` the filled body (the add-on's plain fallback).
- **`cg_x`** is written by hand, the same in every language: `{`, the names in ascending order, each `"name":value` joined by `,`, then `}`. No spaces. A whole number in decimal.
  A text in `"`, with `\` written `\\` and `"` written `\"` and every other character as it is, in UTF-8 (`fill` in format `line` leaves no control character to escape). Not the
  language's JSON writer: those escape other characters (`<`, `&`, `/`, non-ASCII) in different ways.
- **`data_only`** is `android_data`.
- **`apns`**: the keys an APNs payload adds for the add-on. `aps` has `mutable-content` 1 (the service extension draws the design), `category` `cg_rp_` + `template` (it routes
  a carousel to the content extension; buttons come from the signed design, never from the push) and `thread-id` the group. `cg` holds the same as `data`, with `v` and `e` as
  numbers, `x` as an object and no `ft` / `fb` (the alert has them).
- **`collapse_id`** is the group: a later push of the same group (a clean-up) replaces this one.
- **`expires_at`** is `rich.expires_at`. **The push's end** (`until` below) is the earlier of the message's `expires_at` (in whole seconds) and this one, when it isn't null or 0.

### 42.3 `fcm` with `rich`

One call for each token, as in 41.6 (the access token, the answers, several devices and `on_invalid_token` are unchanged). The message's `image_url` isn't part of a rich push, except
in the Android alert below. `ttl` is the whole seconds from now until `until`, held between 0 and 2,419,200; `apns-expiration` is `until`.

`data_only` true: a **data message** for Android (no `notification`, so it reaches the add-on in the background) that is an alert on an iPhone:

```json
{"message": {"token": "…",
  "data": {"clikgate_message_id": "srq_…", "deep_link": "…", "cg_t": "rp", "cg_d": "srq_…", …every field of data},
  "android": {"priority": "high", "ttl": "86340s"},
  "apns": {"headers": {"apns-push-type": "alert", "apns-priority": "10", "apns-expiration": "…", "apns-collapse-id": "pug_…"},
           "payload": {"aps": {"alert": {"title": "…", "body": "…"}, "sound": "default", "mutable-content": 1, "category": "cg_rp_countdown", "thread-id": "pug_…"},
                       "cg": {…apns.cg}}}}}
```

`data_only` false: some Android device of this person can't draw it, so Android gets **the plain alert** (the `notification`, `data` and `android` of 41.6 as they are, with `image`
when there is an `image_url`), and an iPhone still the rich alert:

```json
{"message": {"token": "…", "notification": {"title": "…", "body": "…"},
  "data": {"clikgate_message_id": "srq_…", "deep_link": "…"},
  "android": {"priority": "high", "ttl": "86340s", "notification": {"tag": "srq_…"}},
  "apns": {"headers": {"apns-push-type": "alert", "apns-priority": "10", "apns-expiration": "…", "apns-collapse-id": "pug_…"},
           "payload": {"aps": {"sound": "default", "mutable-content": 1, "category": "cg_rp_countdown", "thread-id": "pug_…"}, "cg": {…apns.cg}}}}}
```

`deep_link` is in `data` only when it isn't null or empty, as in 41.6. There is no `fcm_options` in a rich push.

### 42.4 `apns` with `rich`

As in 41.6, with `apns-expiration` `until` and **`apns-collapse-id` the group** (not the request's ID; `apns-id` stays the UUID of the request's ID and the token):

```json
{"aps": {"alert": {"title": "…", "body": "…"}, "sound": "default", "mutable-content": 1, "category": "cg_rp_countdown", "thread-id": "pug_…"},
 "cg": {"t": "rp", "d": "srq_…", "m": "iam_…", "v": 3, "g": "pug_…", "l": "…", "x": {…}}, "clikgate_message_id": "srq_…", "deep_link": "…"}
```

No `image_url`. Without the add-on's extensions the iPhone shows the alert as a plain push.

### 42.5 Logging

Values are a person's own (an amount due, a name): they are never in a log line, an error or the printed form of a message, as the other filled fields (40.8).

### 42.6 Conformance

- `conformance/vectors/rich-push-cases.json` (`tools/build-rich-push-vectors.mjs [--check]`): `cases` of `request` (a push send request as Clikgate makes it), `values` (what `on_values`
  returns), `rich` (the expected `message.push.rich`, wire form, or null) and `helper` (the expected `rich_push_data` of that message, or null). Each SDK's unit tests read it. `data`, `apns`
  and `collapse_id` are those of the backend's own rich push builder for the same design, except that the backend writes `cg_x` with `\u` escapes (its own values are numbers only).
- `conformance/vectors/message-connector-cases.json`: the cases `fcm.rich.*` and `apns.rich.*` (their `message` has `push.rich`), and `*.rich.null_is_the_plain_push`.
- Suite `messages`: `messages.poll.push_rich*`, and `rich: null` in `messages.poll.push`.

## 43. Custom referral codes: `clikgate.referral_codes`

A **custom referral code** is a code the business makes by hand inside a referral programme: a code for a person
(by the business's own customer ID), for a partner (a creator or agent), or for a campaign with no person (radio,
events, posters). Each has its own short link and QR code, optional dates, a use limit, platforms and countries.
The programme's own codes (the ones it makes for its referrers) are listed too (`origin: "program"`) but are
read-only here: change them through the referrer (section 28).

Every call needs custom referral codes turned on for the organisation (else `403 custom_referral_codes_unavailable`,
a `PermissionError`). API keys need `links:read` to read and `links:write` to write.

### 43.1 Methods

| Canonical | HTTP | Returns |
|---|---|---|
| `referral_codes.create({program_id, owner, code?, generate?, valid_from?, valid_until?, max_uses?, platforms?, countries?, label?})` | `POST /v1/referral-codes` | `ReferralCode` (`201`) |
| `referral_codes.list({program_id?, origin?, status?, owner_type?, referrer_id?, partner_id?, q?, limit?})` | `GET /v1/referral-codes` | an auto-paging iterator of `ReferralCode` (section 11 pagination: `starting_after = next_cursor`) |
| `referral_codes.list_page(same, plus starting_after?, ending_before?)` | `GET /v1/referral-codes` | one page, `ReferralCodePage` |
| `referral_codes.get(code_id)` | `GET /v1/referral-codes/{code_id}` | `ReferralCode` |
| `referral_codes.update(code_id, {owner?, valid_from?, valid_until?, max_uses?, platforms?, countries?, label?, code?, program_id?})` | `PATCH /v1/referral-codes/{code_id}` | `ReferralCode` |
| `referral_codes.disable(code_id)` / `referral_codes.enable(code_id)` | `POST /v1/referral-codes/{code_id}/disable` / `…/enable` (no body) | `ReferralCode` |
| `referral_codes.check(code)` | `POST /v1/referral-codes/check` `{code}` | `ReferralCodeCheck` |
| `referral_codes.suggest()` | `POST /v1/referral-codes/generate` (no body) | `ReferralCodeSuggestion` |

| Language | Example |
|---|---|
| Node | `await clikgate.referralCodes.create({ programId, owner: { type: 'person', customerId: user.id }, code: 'LAGOSFAIR', maxUses: 500 })` |
| Python | `clikgate.referral_codes.create(program_id=program_id, owner={"type": "person", "customer_id": user.id}, code="LAGOSFAIR", max_uses=500)` (also async) |
| PHP | `$clikgate->referralCodes->create(['programId' => $programId, 'owner' => ['type' => 'person', 'customerId' => $user->id], 'code' => 'LAGOSFAIR'])` |
| Laravel | `Clikgate::referralCodes()->create([...])` |
| Java | `clikgate.referralCodes().create(CreateReferralCodeParams.builder().programId(programId).owner(ReferralCodeOwner.customer(id)).code("LAGOSFAIR").build())` |
| .NET | `await clikgate.ReferralCodes.CreateAsync(new CreateReferralCodeParams { ProgramId = programId, Owner = ReferralCodeOwner.Customer(id), Code = "LAGOSFAIR" })` |
| Go | `client.ReferralCodes.Create(ctx, clikgate.ReferralCodeCreateParams{ProgramID: programID, Owner: clikgate.ReferralCodeOwnerCustomer(id, ""), Code: "LAGOSFAIR"})` |

- **The owner** is one of five shapes. On the wire the customer ID is `customer_user_id` (section 28 typed names):

  | Owner | Canonical | Wire | Java / .NET / Go |
  |---|---|---|---|
  | a person by the business's customer ID (found or made as a referrer of the programme) | `{type: "person", customer_id, display_name?}` | `{type: "person", customer_user_id, display_name?}` | `ReferralCodeOwner.customer(id[, displayName])` / `.Customer(id, displayName: null)` / `ReferralCodeOwnerCustomer(id, displayName)` |
  | an existing referrer of the programme | `{type: "person", referrer_id}` | the same | `.referrer(id)` / `.Referrer(id)` / `ReferralCodeOwnerReferrer(id)` |
  | a partner | `{type: "partner", partner_id}` | the same | `.partner(id)` / `.Partner(id)` / `ReferralCodeOwnerPartner(id)` |
  | a new campaign owner | `{type: "campaign", name}` | the same | `.campaign(name)` / `.Campaign(name)` / `ReferralCodeOwnerCampaign(name)` |
  | an existing campaign owner | `{type: "campaign", referrer_id}` | the same | `.campaignReferrer(id)` / `.CampaignReferrer(id)` / `ReferralCodeOwnerCampaignReferrer(id)` |

  Node and PHP take a map with camelCase keys (`{ type: 'person', customerId, displayName }`,
  `['type' => 'campaign', 'name' => 'Radio Lagos']`), Python the canonical keys. Customer IDs only: an owner is never
  found by email or phone.
- **`code` or `generate`:** a typed `code` (4-20 letters and digits, any case; the API keeps it in upper case), or
  `generate: true` for an 8-character one. Neither or both is `422 code_or_generate`; a typed code the API can't take
  is `422 invalid_code` (param `code`); a code in use is `409 code_taken` (param `code`, `suggestions` in `raw`).
  `check(code)` answers first without making anything (`available`, `reason` `taken` \| `invalid` \| null,
  `message`, and 3 `suggestions` when not available), and `suggest()` gives one free 8-character code. The SDK
  checks neither locally.
- **Limits:** `valid_from` / `valid_until` take the language's date-time type or an RFC 3339 string and are sent as
  RFC 3339 (as `referrals.list` `from`). `max_uses` is 1 to 10,000,000. `platforms` are `ios`, `android`, `web`
  (empty: every platform); `countries` are ISO 3166-1 alpha-2 codes (empty: every country). `label` is up to 80
  characters.
- **`update`** sends only the fields given. An explicit `null` `valid_from`, `valid_until`, `max_uses` or `label` is
  sent as `null` and clears it (as `segments.update` `description`, section 34: Java `.validUntil(null)` on
  `UpdateReferralCodeParams.builder()`, .NET a property set to `null` on `UpdateReferralCodeParams`, Go
  `ClearValidFrom`, `ClearValidUntil`, `ClearMaxUses` and `ClearLabel` on `ReferralCodeUpdateParams` (as `SegmentUpdateParams.ClearDescription`), Node and Python `null` / `None`, PHP `null` in the array).
  `code` and `program_id` change only before the code's first use (`409 code_locked`); a new `program_id` needs the
  owner in that programme too (`422 invalid_owner`). A programme code is `409 program_code_read_only`. An update
  with no fields is the API's `400 empty_update`.
- **`disable` / `enable`** are idempotent. A disabled code answers like an unknown code everywhere it is used; it is
  never deleted or given to anyone else.
- **Other refusals** (section 5): `404 not_found` (programme, referrer, partner or code not in this organisation and
  mode), `409 program_paused` / `program_archived`, `409 partner_in_other_program`, `409 owner_code_limit` (the
  person already owns the most custom codes the programme allows), `429 daily_code_limit` (the organisation made
  the most new custom codes for one day: a `RateLimitError` without `Retry-After`, retried as section 6 says, then
  thrown), `422 invalid_validity` (`valid_from` not before `valid_until`), `422 invalid_platforms`,
  `422 invalid_countries`, `422 invalid_update` (a `null` `code`, `program_id`, `owner`, `platforms` or `countries`).
- **Local checks** (`InvalidRequestError` `invalid_argument`, `http_status` null, nothing sent): an empty `code_id`
  (param `code_id`); `create` with an empty `program_id` (param `program_id`) or without `owner` (param `owner`); an
  owner `customer_id` that is empty (param `customer_id`); `check` with an empty `code` (param `code`).
- **Never logged:** customer IDs and owner display names.
- **Java and .NET parameter types:** `CreateReferralCodeParams`, `UpdateReferralCodeParams` and
  `ListReferralCodesParams` (also for `list_page`, with `startingAfter` / `endingBefore`). Go:
  `ReferralCodeCreateParams`, `ReferralCodeUpdateParams` and `ReferralCodeListParams` (its pointer and `Clear…` fields as its
  neighbours).

### 43.2 Models

**`ReferralCode`** (`object: "referral_code"`): `id` (`cod_…`), `code`, `origin` (`custom` \| `program`), `status`
(`active` \| `disabled`), `program_id`, `owner` (**`ReferralCodeOwnerInfo`**: `type` (`person` \| `partner` \|
`campaign`), `referrer_id`, `partner_id`, `display_name`), `label`, `valid_from`, `valid_until`, `max_uses`,
`platforms`, `countries`, `uses`, `first_used_at`, `locked` (true after the first use), `link_id`, `url` (the short
link), `code_url` (the programme's code URL for this code, or null), `qr_path`, `created_by`
(**`ReferralCodeCreator`**: `type`, `id`; null for programme codes), `created_at`, `updated_at`, `stats` (null when
not sent; **`ReferralCodeStats`**: `uses`, `sign_ups`, `goals`, `new_paying_customers`, `confirmed_revenue`
(**`ReferralCodeRevenue[]`**: `currency`, `amount_minor`), confirmed payments only), `livemode`.

**`ReferralCodePage`** (`object: "list"`): `data` (`ReferralCode[]`), `has_more`, `next_cursor`.
**`ReferralCodeCheck`** (`object: "referral_code_check"`): `code`, `available`, `reason`, `message`, `suggestions`,
`livemode`. **`ReferralCodeSuggestion`** (`object: "referral_code_suggestion"`): `code`, `livemode`.

Revenue stays in minor units as on the wire (as `confirmed_revenue_minor` in section 36). Unknown fields are kept
(section 28).

### 43.3 Conformance

Suite `referral_codes`:

| Call | Args | Result |
|---|---|---|
| `referral_codes.create` | `params` (`program_id`, `owner` (`type`, `customer_id?`, `display_name?`, `referrer_id?`, `partner_id?`, `name?`), `code?`, `generate?`, `valid_from?`, `valid_until?`, `max_uses?`, `platforms?`, `countries?`, `label?`) | the code |
| `referral_codes.list` | `params?` (`program_id`, `origin`, `status`, `owner_type`, `referrer_id`, `partner_id`, `q`, `limit`), `max_items?` | `{"items": [code, …]}` |
| `referral_codes.list_page` | `params?` (the same plus `starting_after`, `ending_before`) | the page |
| `referral_codes.get`, `referral_codes.disable`, `referral_codes.enable` | `code_id` | the code |
| `referral_codes.update` | `code_id`, `params` (the update fields; a `null` value is sent as `null`) | the code |
| `referral_codes.check` | `code` | the check |
| `referral_codes.suggest` | — | the suggestion |

## 44. Creator programme decisions and rewards: `clikgate.creator_programme`

A business with a creator programme can let its own server take part: read the creators and what they earned,
**approve, reject or hold** an earning when the programme's decision mode is "Business decides", **confirm an in-app
reward** it has given (or say it couldn't), **link a creator to a user** of its own app, and add an **adjustment note**
to a creator's next statement. Clikgate records; the business gives: nothing here moves money, issues credit or holds
value.

Wire names stay as the API's (`/v1/partner-programs`, `partner_id`, `partner_earning`). The SDK calls the resource
`creator_programme` and its objects `Creator…`, as the dashboard and the docs do.

**Who may call.** The reads need API scope `partners`. The decision, delivery, link and adjustment writes need
`partners` **and** `partners:decide`. Every call except `list_earnings`, `list_creators`, `get_creator` and
`add_creator` needs creator rewards automation turned on for the organisation, else
`403 creator_rewards_automation_unavailable` (a `PermissionError`). Decisions and delivery calls act on the key's
own environment; user links and statement adjustments take live keys only (`403 live_mode_required`).

### 44.1 Methods

Base path `/v1/partner-programs/{program_id}`:

| Canonical | HTTP | Returns |
|---|---|---|
| `creator_programme.list_earnings(program_id, {status?, partner_id?, reward_type?, limit?})` | `GET /earnings` | an auto-paging iterator of `CreatorEarning` (section 11 pagination: `starting_after = next_cursor`) |
| `creator_programme.list_earnings_page(program_id, same, plus starting_after?, ending_before?)` | `GET /earnings` | one page, `CreatorEarningPage` |
| `creator_programme.list_creators(program_id, {status?, search?, group_id?, limit?})` | `GET /partners` | an auto-paging iterator of `Creator` |
| `creator_programme.list_creators_page(program_id, same, plus starting_after?, ending_before?)` | `GET /partners` | one page, `CreatorPage` |
| `creator_programme.get_creator(program_id, partner_id)` | `GET /partners/{partner_id}` | `Creator` |
| `creator_programme.add_creator(program_id, {display_name, email, handles?, code?, send_invitation?, group_id?, external_user_id?})` | `POST /partners` | `Creator` (`201`) |
| `creator_programme.approve(program_id, earning_id)` | `POST /earnings/{earning_id}/approve` (no body) | `CreatorEarning` |
| `creator_programme.reject(program_id, earning_id, {reason_code, note?})` | `POST /earnings/{earning_id}/reject` | `CreatorEarning` |
| `creator_programme.hold(program_id, earning_id, {days, reason_code, note?})` | `POST /earnings/{earning_id}/hold` | `CreatorEarning` |
| `creator_programme.reverse(program_id, earning_id, {reason_code, note?})` | `POST /earnings/{earning_id}/reverse` | `CreatorEarning` |
| `creator_programme.mark_delivered(program_id, earning_id, {reference?})` | `POST /earnings/{earning_id}/delivered` (body `{}` without a reference) | `CreatorEarning` |
| `creator_programme.mark_delivery_failed(program_id, earning_id, {reason, note?})` | `POST /earnings/{earning_id}/delivery-failed` | `CreatorEarning` |
| `creator_programme.retry_delivery(program_id, earning_id)` | `POST /earnings/{earning_id}/retry-delivery` (no body) | `CreatorEarning` |
| `creator_programme.mark_given(program_id, earning_id, {reference?})` | `POST /earnings/{earning_id}/mark-given` (body `{}` without a reference) | `CreatorEarning` |
| `creator_programme.link_user(program_id, partner_id, {external_user_id, person_id?})` | `PUT /partners/{partner_id}/external-user` | `CreatorUserLink` |
| `creator_programme.unlink_user(program_id, partner_id)` | `DELETE /partners/{partner_id}/external-user` | `CreatorUserLink` (`linked: false`) |
| `creator_programme.add_statement_adjustment(program_id, partner_id, {month, text, amount_minor?})` | `POST /statements/{month}/partners/{partner_id}/adjustments` `{text, amount_minor?}` | `CreatorStatementAdjustment` (`201`) |
| `creator_programme.create_test_reward(program_id)` | `POST /test-reward` (no body; test keys only) | `CreatorEarning` (`201`, `livemode: false`) |
| `creator_programme.get_linked_user(program_id, partner_id)` | `GET /partners/{partner_id}/external-user` | `CreatorUserLink` (`linked: false` when none) |
| `creator_programme.list_statement_adjustments(program_id, partner_id, month)` | `GET /statements/{month}/partners/{partner_id}/adjustments` | `CreatorStatementAdjustmentList` (`data`; not paged) |
| `creator_programme.get_decision_settings(program_id)` | `GET /decision-settings` | `CreatorDecisionSettings` |
| `creator_programme.update_decision_settings(program_id, {decision_mode?, decision_timeout_days?, decision_timeout_action?, delivery_overdue_hours?})` | `PUT /decision-settings` (only the fields given) | `CreatorDecisionSettings` |
| `creator_programme.get_milestones(program_id)` | `GET /milestones` | `CreatorMilestoneList` (`data` of `CreatorMilestoneSetting`) |
| `creator_programme.update_milestones(program_id, milestones)` | `PUT /milestones` `{milestones: [...]}` (replaces the whole list; `[]` removes them all) | `CreatorMilestoneList` |

| Language | Example |
|---|---|
| Node | `await clikgate.creatorProgramme.reject(programId, earningId, { reasonCode: 'not_eligible', note: 'KYC not passed' })` |
| Python | `clikgate.creator_programme.reject(program_id, earning_id, reason_code="not_eligible", note="KYC not passed")` (also async) |
| PHP | `$clikgate->creatorProgramme->reject($programId, $earningId, ['reasonCode' => 'not_eligible', 'note' => 'KYC not passed'])` |
| Laravel | `Clikgate::creatorProgramme()->reject($programId, $earningId, [...])` |
| Java | `clikgate.creatorProgramme().reject(programId, earningId, RejectEarningParams.builder().reasonCode("not_eligible").note("KYC not passed").build())` |
| .NET | `await clikgate.CreatorProgramme.RejectAsync(programId, earningId, new RejectEarningParams { ReasonCode = "not_eligible", Note = "KYC not passed" })` |
| Go | `client.CreatorProgramme.Reject(ctx, programID, earningID, clikgate.CreatorRejectParams{ReasonCode: "not_eligible", Note: "KYC not passed"})` |

- **Statuses.** `list_earnings` `status` takes the earning statuses (`on_hold`, `earned`, `needs_decision`,
  `approved`, `paid`, `applied`, `removed`, `reversed`) and the work lists `awaiting_decision`, `waiting_for_link`,
  `delivery_failed` and `delivery_overdue`. `reward_type` is `money`, `credit`, `gift` or `in_app`. The SDK sends
  them as given and checks none; newer values pass through. `list_creators` `status` is `invited`, `applied`,
  `active`, `paused` or `removed`.
- **Reason codes** (`reject`, `hold`, `reverse`): `duplicate_customer`, `refunded`, `account_closed`, `terms_broken`,
  `not_eligible`, `other`. The `note` is up to 300 characters and stays with the business: creators never see it.
  **Delivery failure reasons** (`mark_delivery_failed`): `user_not_found`, `account_closed`, `not_eligible`, `other`.
  Each SDK offers both lists as plain string constants (as `EventType`, section 29.1): Node `RejectReason.NotEligible`
  / `DeliveryFailReason.UserNotFound`, Python `RejectReason.NOT_ELIGIBLE` (a `str` enum), PHP
  `RejectReason::NotEligible`, Java and .NET `RejectReason.NOT_ELIGIBLE`, Go `clikgate.RejectReasonNotEligible` /
  `clikgate.DeliveryFailReasonUserNotFound` (untyped string constants). The parameters stay plain strings, so a code
  added later is never an SDK error.
- **`hold`** pushes the end of the hold back by `days` (1 to 90; an integer). An earning can be held at most 90 extra
  days in all (`422 hold_extension_limit`, param `days`).
- **Clikgate's own checks come first.** An earning Clikgate's checks flagged or are holding can't be approved or held
  here (`409 clikgate_checks_flagged`). A rejected or reversed earning can't be approved or rejected again (`409
  earning_not_decidable`). An approved earning is reversed, not rejected (`409 earning_approved_use_reverse`), and
  `reverse` needs an approved one (`409 earning_not_approved_use_reject`; already reversed: `409
  earning_not_reversible`). After an earning is marked paid or its reward given, `reject` and `reverse` are `409
  settled_use_adjustment`: add an adjustment note instead. Delivery calls need an approved earning (`409
  earning_not_approved`); `mark_delivery_failed` on a reward already given is `409 reward_given`.
- **Environments.** Decisions and delivery calls act on the key's own environment (a test key on test earnings).
  User links and statement adjustments are live only (`403 live_mode_required`); `create_test_reward` is test only
  (`422 test_mode_required`).
- **Delivery.** An in-app reward the server should give arrives as `partner_reward.delivery_requested` (section
  44.3). `mark_delivered` confirms it (idempotent: a second call answers `200` with the same earning);
  `mark_delivery_failed` says why it couldn't; `retry_delivery` asks Clikgate to send the same request again, with
  the same `idempotency_key`; `mark_given` records a reward the business gave by hand. `reference` is up to 100
  characters (your own voucher or grant ID).
- **Linking** a creator to a user of the business's app: `external_user_id` is the business's own user ID (1 to 128
  characters), never an email or phone number. `person_id` (`per_…`, optional) ties it to a person Clikgate knows. One
  link per creator: `link_user` replaces it. Without a link, the delivery webhook carries the creator's ID, code,
  name and email so the server can match the creator itself.
- **Adjustment notes** (`add_statement_adjustment`): `month` is the statement month (`YYYY-MM`) the note is about;
  `text` is up to 300 characters; `amount_minor` (optional, signed, minor units of the programme currency) is shown
  on the statement only: nothing is collected or paid.
- **Decision settings** (`update_decision_settings`): `decision_mode` `manual` (a person approves in the dashboard),
  `automatic` (approved when the hold ends and Clikgate's checks pass) or `business` (Business decides: the
  business's server or a person decides); `decision_timeout_days` 1 to 90 and `decision_timeout_action`
  (`keep_waiting`, `approve`, `reject`) say what happens without a decision; `delivery_overdue_hours` 1 to 720. Only
  the fields given are sent; none at all is `422 empty_update` from the API.
- **Milestones** (`update_milestones`): up to 20, each `{id?, trigger, goal_key?, count, amount_minor?, reward?}`:
  after `count` approved actions of `trigger` (`paid_order`, `new_paying_customer`, `goal` with its `goal_key`,
  `install`), give money (`amount_minor`) or a reward beyond cash (`reward`: **`CreatorMilestoneReward`** `type`
  (`in_app` \| `gift`), `label`, `reward_key` (in-app), `quantity`, `value_minor` (cost reports only), `delivery`
  (`server` \| `manual`)), once per creator. Give exactly one of `amount_minor` and `reward`. `id` keeps an unchanged
  milestone; an unknown `id` is `422 unknown_milestone`. The SDK sends the list as given (keys in wire form) and
  checks only that a list was given.
- **Who may change settings:** `update_decision_settings` and `update_milestones` need API scope `partners` with
  manage rights (`partners:manage`) and a live key (`403 live_mode_required`); the reads need `partners`.
- **`add_creator`** takes the creator's name, email, handles, code and group, plus `external_user_id`, which links
  the user as it adds the creator.
  `send_invitation` defaults to true on the API.
- **Other refusals** (section 5): `404 not_found` (programme, creator or earning not in this organisation and mode),
  `403 live_mode_required`, `422` for a value the API can't take (`invalid_days`, `invalid_external_user_id`,
  `external_user_id_too_long`, `contact_details_not_allowed`, `person_has_no_user_id`, `statement_month_closed`, …).
- **Local checks** (`InvalidRequestError` `invalid_argument`, `http_status` null, nothing sent): an empty
  `program_id`, `earning_id` or `partner_id` (that param); `reject`, `hold` or `reverse` without a `reason_code`
  (param `reason_code`); `hold` without `days` (param `days`); `mark_delivery_failed` without a `reason` (param
  `reason`); `link_user` with an empty `external_user_id` (param `external_user_id`); `add_statement_adjustment` with
  an empty `month` (param `month`) or `text` (param `text`); `list_statement_adjustments` with an empty `month`
  (param `month`); `update_milestones` without a list (param `milestones`; Go sends `[]` for a nil slice).
- **Never logged:** external user IDs, customer IDs, emails, notes and adjustment texts.
- **Java and .NET parameter types:** `ListCreatorEarningsParams`, `ListCreatorsParams` (also for the `_page` calls,
  with `startingAfter` / `endingBefore`), `AddCreatorParams`, `RejectEarningParams`, `HoldEarningParams`,
  `ReverseEarningParams`, `MarkDeliveredParams`, `MarkDeliveryFailedParams`, `LinkCreatorUserParams`,
  `AddStatementAdjustmentParams`, `UpdateDecisionSettingsParams`, `CreatorMilestoneInput` (with
  `CreatorMilestoneRewardInput`). Go: `CreatorEarningListParams`, `CreatorListParams`, `CreatorAddParams`,
  `CreatorRejectParams`, `CreatorHoldParams`, `CreatorReverseParams`, `CreatorDeliveredParams`,
  `CreatorDeliveryFailedParams`, `CreatorLinkUserParams`, `CreatorAdjustmentParams`,
  `CreatorDecisionSettingsParams`, `CreatorMilestoneInput` (with `CreatorMilestoneRewardInput`). PHP and Node take a map with
  camelCase keys, Python keyword arguments with the canonical names.

### 44.2 Models

**`CreatorEarning`** (`object: "partner_earning"`): `id`, `program_id`, `partner_id`, `kind` (`rule`, `bonus`,
`deduction`, `clawback`, `milestone`, …), `status`, `reward_type` (`money`, `credit`, `gift`, `in_app`),
`amount_minor`, `currency`, `reward_label`, `reward_key`, `quantity`, `value_minor` (the value the business entered,
for reports only), `gift_name`, `goal_key`, `goal_event_id`, `link_id`, `reason_code`, `decision_note`, `hold_until`,
`hold_extended_days`, `decision_due_at`, `delivery` (`server` \| `manual`), `delivery_status` (`requested` \|
`delivered` \| `failed` \| `overdue`, null for money and gifts), `delivery_requested_at`, `delivery_reference`,
`delivery_fail_reason`, `delivery_overdue_at`, `milestone_id`, `counted_at`, `approved_at`, `paid_at`, `applied_at`,
`created_at`, `partner_display_name` (the creator's name), `livemode`. Every other field the API sends is kept
(section 28).

**`Creator`** (`object: "partner"`): `id`, `program_id`, `group_id`, `status`, `display_name`, `email`, `handle`,
`external_ref` (the business's accounting reference, not the linked user), `code`, `link_url`, `external_user_id`
(the linked user, or null), `joined_at`, `created_at`, `livemode`. Other fields are kept.

**`CreatorUserLink`** (`object: "partner_user_link"`): `partner_id`, `program_id`, `linked`, `external_user_id`,
`person_id`, `linked_at`, `linked_by`, `livemode`. The `partner.user_linked` / `partner.user_unlinked` events carry
`partner_id`, `program_id`, `external_user_id`, `linked_at` and `livemode`.

**`CreatorStatementAdjustment`** (`object: "partner_statement_adjustment"`): `id` (`psa_…`), `program_id`,
`partner_id`, `month`, `text`, `amount_minor`, `currency`, `created_at`, `livemode`.

**`CreatorEarningPage`**, **`CreatorPage`** (`object: "list"`): `data`, `has_more`, `next_cursor`.

**`CreatorStatementAdjustmentList`** (`object: "list"`): `data` (`CreatorStatementAdjustment`, with `created_by`).

**`CreatorDecisionSettings`** (`object: "partner_decision_settings"`): `program_id`, `decision_mode`,
`decision_timeout_days`, `decision_timeout_action`, `delivery_overdue_hours`, `decision_mode_changed_at` (when the
decision mode or timeout action last changed, or null; a change applies only to earnings whose hold ends after it),
`waiting_earnings_count` (live commissions and rewards awaiting a decision now; a change doesn't apply to them),
`livemode`.

**`CreatorMilestoneSetting`** (`object: "partner_milestone"`, the milestones setting): `id` (`pml_…`), `program_id`,
`trigger`, `goal_key`, `count`, `amount_minor` (money, else null), `reward` (`CreatorMilestoneReward`, else null),
`created_at`, `livemode`. **`CreatorMilestoneList`** (`object: "list"`): `data`.

Amounts stay in minor units as on the wire. `status` and the other enumerations stay plain strings.

### 44.3 Webhook events

| Event | `data.object` | Accessor (section 29) |
|---|---|---|
| `partner_earning.decision_needed`, `partner_earning.hold_extended`, `partner_earning.rejected` (and every `partner_earning.*`; `partner_earning.approved` sends `partner_earning`) | `partner_commission` | `as_creator_commission()` → **`CreatorCommission`** |
| `partner_reward.delivery_requested`, `partner_reward.delivery_failed`, `partner_reward.delivery_overdue`, and the earlier `partner_reward.approved`, `.applied` (= delivered), `.removed`, `.reversed` | `partner_reward` | `as_creator_reward()` → **`CreatorReward`** |
| `partner.user_linked`, `partner.user_unlinked` | `partner_user_link` | `as_creator_user_link()` → **`CreatorUserLink`** (`partner_id`, `program_id`, `external_user_id` (null on unlink), `linked_at`, `livemode`) |
| every other `partner.*` (`partner.approved`, …) | `partner` | `as_creator()` → **`Creator`** (the fields the event carries) |
| `partner_milestone.reached` (every `partner_milestone.*`) | `partner_milestone_award` | `as_creator_milestone()` → **`CreatorMilestone`** |

- **`CreatorReward`** (`object: "partner_reward"`): `earning_id`, `idempotency_key` (the same on every retry and
  `retry_delivery` of one delivery request: store it and give the reward once), `program_id`, `partner_id`,
  `partner_reference`, `reward_type` (`money`, `in_app`, `gift`, `credit`), `amount_minor` (money only, else null),
  `reward_label`, `reward_key`, `quantity` (null for money), `value_minor` (the value the business entered, for its
  cost reports only), `currency`, `status`, `trigger`, `external_user_id` (the linked user, or null), `partner` (only
  when no user is linked: **`CreatorContact`** `id`, `code`, `display_name`, `email`; else null), `action`
  (**`CreatorAction`**: `kind` (`order` \| `goal` \| `install` \| `milestone`), `order_id`, `amount_minor`,
  `goal_key`, `goal_event_id`, `install_id`, `milestone_id`), `customer_id` (the business's customer ID when it sent
  one, else null), `checks` (**`CreatorChecks`**: `result` (`passed` \| `flagged`), `category`), `reason_code`,
  `decision_note`, `counted_at`, `hold_until`, `decision_due_at`, `delivery_status`, `delivery_fail_reason`,
  `livemode`. The earlier `partner_reward.*` events carry `gift_name`, `gift_value_minor`, `goal_key`,
  `goal_event_id` and `reward_batch_id` instead of the delivery fields; every field is optional in the model.
- **`CreatorCommission`**: the decision events send `object: "partner_commission"` with the `CreatorReward` fields
  above (`earning_id`, `idempotency_key` `{event type}:{earning id}`, …, `delivery_fail_reason`, `livemode`);
  `partner_earning.approved` sends `object: "partner_earning"` with `id` (the earning ID), `program_id`,
  `partner_id`, `partner_reference`, `partner_display_name`, `kind`, `amount_minor`, `currency`, `goal_key`,
  `goal_event_id`, `link_id`, `post_tag_id`, `counted_at`, `approved_at`, `status`, `livemode`. The model has every
  field of both, all optional.
- **`CreatorMilestone`** (`object: "partner_milestone_award"`): `id` (the award, `pma_…`), `milestone_id` (`pml_…`),
  `program_id`, `partner_id`, `trigger`, `goal_key` (null = any goal), `count`, `earning_id` (the milestone reward's
  earning, or null), `reached_at`, `livemode`. (`partner_milestone` is the milestones setting,
  `CreatorMilestoneSetting`, section 44.2.)
- **Matching** is by family prefix (`partner_earning.`, `partner_reward.`, `partner.`, `partner_milestone.`), as
  section 29 says; `partner.` never matches `partner_reward.*` or `partner_earning.*`. `as_creator_user_link()`
  matches exactly `partner.user_linked` and `partner.user_unlinked`, and `as_creator()` gives null on those two. A
  mismatch gives null.
- **Names:** Node `event.asCreatorReward()`, Python `event.as_creator_reward()`, PHP `$event->asCreatorReward()`,
  Java `event.asCreatorReward()`, .NET `event.AsCreatorReward()`, Go `event.AsCreatorReward()` (`*CreatorReward`, nil on
  a mismatch). The same for the other four.
- The nine new event types are in `EventType` (section 29.1). They are sent only while creator rewards automation is
  on for the organisation, and the public OpenAPI lists them once they are published for everyone, so
  `build-cases.mjs` holds them in its own list until then.

### 44.4 Conformance

Suite `creator_programme`:

| Call | Args | Result |
|---|---|---|
| `creator_programme.list_earnings` | `program_id`, `params?` (`status`, `partner_id`, `reward_type`, `limit`), `max_items?` | `{"items": [earning, …]}` |
| `creator_programme.list_earnings_page` | `program_id`, `params?` (the same plus `starting_after`, `ending_before`) | the page |
| `creator_programme.list_creators` | `program_id`, `params?` (`status`, `search`, `group_id`, `limit`), `max_items?` | `{"items": [creator, …]}` |
| `creator_programme.list_creators_page` | `program_id`, `params?` (the same plus `starting_after`, `ending_before`) | the page |
| `creator_programme.get_creator` | `program_id`, `partner_id` | the creator |
| `creator_programme.add_creator` | `program_id`, `params` (`display_name`, `email`, `handles?`, `code?`, `send_invitation?`, `group_id?`, `external_user_id?`) | the creator |
| `creator_programme.approve`, `creator_programme.retry_delivery` | `program_id`, `earning_id` | the earning |
| `creator_programme.reject`, `creator_programme.reverse` | `program_id`, `earning_id`, `params` (`reason_code`, `note?`) | the earning |
| `creator_programme.hold` | `program_id`, `earning_id`, `params` (`days`, `reason_code`, `note?`) | the earning |
| `creator_programme.mark_delivered`, `creator_programme.mark_given` | `program_id`, `earning_id`, `params?` (`reference?`) | the earning |
| `creator_programme.mark_delivery_failed` | `program_id`, `earning_id`, `params` (`reason`, `note?`) | the earning |
| `creator_programme.link_user` | `program_id`, `partner_id`, `params` (`external_user_id`, `person_id?`) | the link |
| `creator_programme.unlink_user` | `program_id`, `partner_id` | the link |
| `creator_programme.add_statement_adjustment` | `program_id`, `partner_id`, `params` (`month`, `text`, `amount_minor?`) | the adjustment |
| `creator_programme.create_test_reward` | `program_id` | the earning |
| `creator_programme.reason_codes` | — | `{"reject": [RejectReason values], "delivery_failed": [DeliveryFailReason values]}` (in the order of 44.1) |

Suite `webhook_events` gains `as` values `creator_reward`, `creator_commission`, `creator`, `creator_user_link` and
`creator_milestone`.
