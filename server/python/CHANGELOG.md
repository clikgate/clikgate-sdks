# Changelog: clikgate (Python)

All notable changes to this package. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package uses [semantic versioning](https://semver.org/). Deprecations are announced at least 6 months ahead, and Python versions are dropped only after their end of life.


## [Unreleased]

### Creator programme decisions and rewards

- **Added:** `creator_programme.get_decision_settings`, `update_decision_settings`, `get_milestones`, `update_milestones`, `get_linked_user` and `list_statement_adjustments` (sync and async), with the models `CreatorDecisionSettings`, `CreatorMilestoneSetting`, `CreatorMilestoneList`, `CreatorMilestoneReward`, `CreatorMilestoneInput` and `CreatorStatementAdjustmentList`.
- **Added:** `clikgate.creator_programme` (`CreatorProgramme`, `AsyncCreatorProgramme`): `approve`, `reject`, `hold` and `reverse` an earning; `mark_delivered`, `mark_delivery_failed`, `retry_delivery` and `mark_given` for in-app rewards; `link_user` and `unlink_user`; `add_statement_adjustment`; `create_test_reward` (test keys); and the reads `list_earnings` / `list_earnings_page`, `list_creators` / `list_creators_page`, `get_creator` and `add_creator` (with `external_user_id`). External user IDs, emails and notes are never logged.
- **Added:** `RejectReason` and `DeliveryFailReason` (`str` enums), and the typed models `CreatorEarning`, `Creator`, `CreatorUserLink`, `CreatorStatementAdjustment`, `CreatorReward`, `CreatorCommission`, `CreatorMilestone` and their pages.
- **Added:** `event.as_creator_reward()`, `as_creator_commission()`, `as_creator()`, `as_creator_user_link()` and `as_creator_milestone()`, their members of `TypedWebhookEvent`, and nine `EventType` members (`PARTNER_EARNING_DECISION_NEEDED`, `PARTNER_EARNING_HOLD_EXTENDED`, `PARTNER_EARNING_REJECTED`, `PARTNER_REWARD_DELIVERY_REQUESTED`, `PARTNER_REWARD_DELIVERY_FAILED`, `PARTNER_REWARD_DELIVERY_OVERDUE`, `PARTNER_USER_LINKED`, `PARTNER_USER_UNLINKED`, `PARTNER_MILESTONE_REACHED`).

## [2.9.0] - 2027-01-01

### Custom referral codes

- **Added:** `clikgate.referral_codes` (`ReferralCodes`, `AsyncReferralCodes`): `create`, `list` (every page, lazily), `list_page`, `get`, `update`, `disable`, `enable`, `check` and `suggest`. Make a code by hand for one of your customers (by your customer ID, sent as `customer_user_id`), a referrer, a partner or a campaign, with its own short link and QR code, optional dates, a use limit, platforms, countries and a label. `update` sends only the arguments given, and `None` clears `valid_from`, `valid_until`, `max_uses` or `label`.
- **Added:** the typed models `ReferralCode`, `ReferralCodeOwnerInfo`, `ReferralCodeCreator`, `ReferralCodeStats`, `ReferralCodeRevenue`, `ReferralCodePage`, `ReferralCodeCheck`, `ReferralCodeSuggestion`, and `ReferralCodeOwner` for the owner you pass.
- **Added:** empty code IDs, a missing owner, an empty owner customer ID and an empty code for `check` are refused before anything is sent (`invalid_argument`). The SDK never logs customer IDs or owner display names.

### Rich push from your own server

- **Added:** `message.push.rich` (`RichPush`): the rich push design of a push your server sends, with the values your server filled for it; `None` for a plain push. `clikgate.rich_push_data(message)` gives the add-on's data fields, the APNs keys and the collapse ID for a send function of your own.
- **Changed:** the `fcm` and `apns` connectors send a rich push when `message.push.rich` is set: an Android data message when every Android device of the person can draw it (else the plain alert), and an alert with the add-on's keys on an iPhone, with the push's group as the APNs collapse ID. A plain push is sent exactly as before.

## [2.8.0] - 2026-12-29

### Analytics

- **Added:** `unknown_installs` in the uninstall report and the apps summary: checked installs whose last check came back Unknown (a wrong or expired push token, or your server saying it has no token). They are left out of the uninstall rates, so the rates now cover only installs a check could answer for.
- **Changed:** cohort revenue leaves existing users now tracked out by default; send `existing_users=include` to add them. With an app or country filter, spend reads `no_spend_for_filter` (ad spend can't be split that way); a campaign filter keeps that campaign's spend only.

### Signing: delivery settings, ended messages and renewals

- **Added:** your signer now signs your organisation's delivery settings: how many messages one person sees in a day, in a week and in one session, the screens where pop-ups stay quiet, and the web domains a message may open. An app that holds valid signed settings uses them whole, and nothing unsigned can replace or widen them. No code is needed: the signer answers the new request like any other.
- **Added:** `delivery` in the signing settings (file or object) is the most your server signs for those settings, in every mode: `max_per_day` (1 to 50), `max_per_week` (1 to 200), `max_overlays_per_session` (1 to 5) and `allow_quiet_defaults_off` (false when left out). Settings above a ceiling are refused with `limit_too_high`; settings that turn the built-in quiet words off without `allow_quiet_defaults_off: true` are refused with `quiet_defaults_required`; settings that open every web domain while your rules list domains are refused with `domain_not_allowed`.
- **Added:** your signer signs a withdrawal notice when a message is ended or archived, so an app that receives it refuses that message for good. It signs one only for a version it signed itself: the request carries that signed message as proof, and without it the answer is `withdrawal_not_proven`. `limits.withdrawals_per_hour` (60 when left out, 0 for no limit) is the most it signs in an hour; over it the answer is `rate_limited`. `approval.withdrawals: true` has a person see each one in `approval` mode.
- **Added:** in `approval` mode, a renewal of what your server already signed is signed without asking a person again, when nothing changed but the end date, the earlier signature hasn't run out and the text still passes your rules. Set `approval.renew_unchanged: false` to be asked for every renewal.
- **Changed:** the review page shows delivery settings (limits, quiet screens and words, web domains) the way it shows a message.
- **Note:** a signer older than this release answers the new requests as unknown. Messages keep being signed and shown as before, and the dashboard says the signer needs an update.

### In-app messages: ending, withdrawal state and flows

These methods need Clikgate API 1.10.0 or later.

- **Added:** `clikgate.api.in_app_messages.fetch_in_app_message_withdrawal(message_id)` (`MessageWithdrawalResponse`; sync and async): whether an ended or archived message's withdrawal notice is signed. `state` is `none`, `waiting_for_signature`, `waiting_for_approval`, `signed`, `refused` or `signer_needs_update`; a value this release doesn't list is kept as sent.
- **Added:** ending or archiving a message that running flows still use answers `409 inapp_message_used_in_flows` (a conflict error; the flows are in the error's raw body under `flows`). `end_in_app_message` and `archive_in_app_message` take the keyword `confirm_used_in_flows=True`. Ending and archiving are permanent on phones once the withdrawal notice is signed; pausing is the one that can be undone.
- **Added:** a message's own limit above the organisation's is `422 limit_above_organisation` on create and update.
- **Added:** `clikgate.api.inbound`: `rotate_inbound_endpoint_token(endpoint_id)`, `set_inbound_signing_secret(endpoint_id)` and `remove_inbound_signing_secret(endpoint_id)`.
- **Added:** require attestation for an app with `clikgate.api.apps.update_sdk_settings(app_id, {"attestation": {"require": True}})`: the API merges it into the app's other attestation settings.
- **Added:** generated types for goal trust (`goal_trust`, `goal_source`) on earnings and the customer trail, and for the app that sent a link open (`open_source_kind`). Values a release doesn't list are kept as sent.

### Hardening

- **Changed:** an idempotency key of your own must be 1 to 255 visible ASCII characters, with no space or line break. Any other key is refused with `invalid_argument` (param `idempotency_key`) before a request is sent. Keys the SDK makes itself already fit.
- **Changed:** an ID passed to a method can't be `.` or `..`: it is refused with `invalid_argument` before a request is sent, because an HTTP client or a proxy would resolve it to another endpoint.
- **Changed:** `repr()` and `str()` of a client and its parts never show the API key, an identity secret or a proxy URL's credentials.
- **Fixed:** the Starlette and FastAPI routes join a header that arrived on several lines (a proxy's own `X-Forwarded-For` line) in the order received. Before, only the first line was read.
- **Docs:** put `cg_click_id` in the payment gateway's metadata when you start each payment, so the gateway's own confirmation names the click and a report from a website or an app can't claim someone else's payment. The end-to-end samples do this.

## [2.7.0] - 2026-12-21

### Website visits from AI assistants

- **Added:** `clikgate.api`: the click sources report has `ai_website_visits` (`AiWebsiteVisitsResponse`): how many visits your website had from AI assistants such as ChatGPT, Gemini and Perplexity, in all and for each assistant (`visits`, `confirmed` by the referrer, `tagged` by the link tag). `counted` is false when no website visit was counted in the period, so nothing was measured. These visits come from the web script and are never added to link clicks. The field is empty when the report is filtered by link, campaign or post.

## [2.6.0] - 2026-12-21

### Messages your server sends

- **Added:** `clikgate.messages` (also on `AsyncClikgate`): a flow's email and SMS steps ask your own server to send; its push step can too, when you don't want Clikgate to hold your push keys. `set_variables([{"name", "description"}])`, `on_values(fn)`, `on_contact(fn)` and `on_send(channel, fn)` set your functions (each also works as a decorator); `connect()` asks Clikgate for messages over an outgoing connection, with no route and no open port; `handler(secret=...)` is the webhook route for serverless backends, and `handle_event(event)` answers an event you verified yourself. Your variables are filled and your contacts are found on your server: addresses, phone numbers, names and values never go to Clikgate, and the SDK never logs them. Needs an API key with the scope `messages:send`.
- **Added:** `clikgate.connectors`: ready-made send functions for `on_send`: `sendgrid`, `brevo`, `ses` and `smtp` (email), `termii`, `infobip`, `africas_talking` and `twilio` (SMS), `fcm` and `apns` (push, when Clikgate holds no push keys). They use your own account at the provider, and need no provider library. The push ones need the new extra `clikgate[push]` (`cryptography`, `h2`).
- **Added:** the webhook route for frameworks: `clikgate.django.messages_view`, `clikgate.flask.messages_view`, and `messages_endpoint` in `clikgate.starlette` and `clikgate.fastapi`.
- **Added:** `outcome`: what a send function returns: `outcome.accepted()`, `outcome.skipped(code)`, `outcome.failed(code)` or `outcome.retry(code, seconds)`. `None` is `accepted`; a function that returns `False`, raises or passes `send_timeout` is `failed`, never sent again.
- **Added:** `messages.fill(content, values, format=..., variables=..., style=...)`: fills variables in one pass, escaping them for `html`. Raises the new `MissingVariablesError` (`names`). A value that holds a link (a bare domain or IPv4 address too), or makes one together with another value or the text next to it, counts as missing. So does one in HTML that isn't in the text or in a quoted `alt` or `title`.
- **Added:** `messages.opt_out(customer_id, channel, at=...)`, `opt_in(...)`, `report_opt_outs(items)`, `get_opt_outs(customer_id)` and `report_delivery(items)`; `declare()`, `start(id, lease_id, attempt_id=None)` and `result(id, lease_id, outcome, attempt_id=None)` for applications that do a part themselves. Each `start` and `result` says which attempt it is (`start()` returns its `attempt_id`), so a delivery that reaches two of your processes is sent once. An opt-out always has the time you called, so a late retry never undoes a newer choice.
- **Added:** with message signing on, the server also tells Clikgate the domains of its signing settings (`web.domains`, `web.link_domains`), so a message with a link it would refuse can't be published.
- **Added:** the client option `messages` (`variable_style`, `values_timeout`, `send_timeout`, `concurrency`).
- **Added:** the types `EmailMessage`, `SmsMessage`, `PushMessage`, `ValuesRequest`, `ContactRequest`, `SendOutcome`, `MessagesOptions`, `MessageVariable`, `FillVariable`, `OptOutItem`, `OptOutStatus` and `DeliveryReport`.
- **Added:** the `send_request.failed` webhook: `event.as_send_request_failure()` (`SendRequestFailure`: the message's ID, its channel, flow and step, and `code`, why it wasn't sent) and its member of `event.typed()`; `None` for any other event. The event types `EventType.SEND_REQUEST_CREATED` and `EventType.SEND_REQUEST_FAILED`; `send_request.created` goes to the messages route or `handle_event`.
- **Added:** `clikgate.api`: the API's methods for sending messages, and the query parameter `version_id` on a flow's breakdown, A/B tests, A/B test breakdown and export.
- **Changed:** `close()` and a normal exit of the process also wait, within their timeout, for the messages your server is sending. Message signing behaves as before.

### One version of a flow in every report

- **Added:** `flows.ab_tests`, `ab_test_breakdown`, `breakdown` and `export` take `version_id` (also on `AsyncClikgate`): the numbers of one version of a flow. Left out, a report covers every version, and existing calls work as before.

### Retention and revenue reports

- **Added:** `clikgate.api.analytics`: `paying_retention` (how many new paying customers pay again in later months), `revenue_so_far` (revenue so far by join date) and `compare_sources` (sources side by side).
- **Added:** `retention` takes the filters `platform`, `media_source` and `source_group`, and `uninstalls`; `cohort_revenue` takes `existing_users`. Uninstall rows carry the source group and the uninstalls before a payment.

### Segment sizes

- **Changed:** `Segment["size"]`, `GroupMembersChange["size"]` and a segment summary's sizes, `joined` and `left` are always the exact numbers the API sends, 0 to 9 too, and a segment's sample has up to 10 members at any size. The types are the same.

## [2.5.0] - 2026-12-19

### Push sent by Clikgate

- **Added:** `clikgate.push` (also on `AsyncClikgate`): `get_sending_status(app_id)` (`PushSendingStatus`: both switches, the stored keys, devices with a token, `tokens_delete_at` and the last 7 days), `update_sending(app_id, clikgate_sends=...)` (only the settings you give are sent; returns the stored `PushSendingSettings`), `set_apns_credentials(app_id, key_id=..., team_id=..., topic=..., p8=..., environment=...)`, `set_fcm_credentials(app_id, project_id=..., service_account_json=...)` (the file's text or the parsed file, sent as given), `list_credentials(app_id)` (`PushCredentialList`), `delete_credentials(app_id, provider)` (returns `None`) and `test_credentials(app_id, provider=..., token=..., validate_only=...)` (`PushTestResult`). Keys are never returned: a `PushCredential` says which key is stored and whether it works. `update_sending` and `test_credentials` send a random idempotency key, reused across their retries; the key uploads (PUT), `delete_credentials` and the reads send none.
- **Added:** `clikgate.flows.push_results(flow_id, step_id=...)` (also on `AsyncClikgate`): delivery counts per push step of a flow (`FlowPushResults` of `FlowPushStepResult`: `delivered`, `failed`, `pending`, `opened`, `failed_by_reason`).
- **Added:** `PushProvider.APNS` and `PushProvider.FCM`; providers, statuses and results are plain strings, so a value added later works.
- **Added:** the `app.push_credentials_invalid` webhook: `event.as_push_credential()` (`PushCredential` with `status` `invalid` and `last_error`; the event's `provider_reason` and `http_status` stay in `event.data`) and its member of `event.typed()`.
- **Added:** `TypedDict`s `PushSendingStatus`, `PushCredentialState`, `PushDeliveryCounts`, `PushSendingSettings`, `PushCredential`, `PushCredentialList`, `PushTestResult`, `FlowPushResults` and `FlowPushStepResult`, and the type alias `ServiceAccountJson`.
- **Added:** an empty `app_id`, `flow_id`, `provider`, `token`, `key_id`, `team_id`, `topic`, `p8`, `project_id` or `service_account_json`, `update_sending` with no setting and a `clikgate_sends` that isn't a boolean are `invalid_argument` before anything is sent. The API's `push_credentials_missing`, `validate_only_not_supported`, `invalid_apns_key`, `topic_mismatch` and `invalid_service_account` are `InvalidRequestError`s. The SDK never logs the `p8` key, the service account or the device token, and never puts them in its errors.

### Uninstalls reported by your server and cart events from your server

- **Added:** `clikgate.installations` (also on `AsyncClikgate`): `report_uninstalled(installation_id, app_id=..., observed_at=..., provider=..., check_request_id=...)`, `report_still_installed(...)` and `report_no_push_token(installation_id, app_id=..., observed_at=..., check_request_id=...)` (each sends a batch of one and returns its `PushResultOutcome`), `report_push_results(items)` (up to 500 dicts `{app_id, installation_id, result, observed_at?, provider?, check_request_id?}`, returns `PushResults`) and `get_check_request(request_id)` (`UninstallCheckRequest` with its `status` and the answers). Your server sends pushes with its own Apple and Firebase credentials and tells Clikgate what they answered: no push key or device token goes to Clikgate, and no method takes one. `observed_at` is a timezone-aware `datetime` (sent in UTC) or an RFC 3339 string (sent as given); unset, it is now. No items, an empty `installation_id` or `app_id` (`invalid_argument`, with `index` for items) and more than 500 items (`too_many_items`) are refused before anything is sent. Installation IDs are never logged or put in the SDK's error messages.
- **Added:** the module `clikgate.installations` with `push_result_from_apns(status, body=None)` and `push_result_from_fcm(error=None)` (also on `clikgate.installations` of a client), which read Apple's and Firebase's answer to one push: `unregistered`, `delivered` or `other` (plain strings; `PushResult.UNREGISTERED`, `DELIVERED`, `OTHER`), and `PUSH_RESULTS_MAX_ITEMS`. Report `unregistered` with `report_uninstalled` and `delivered` with `report_still_installed`; never report `other`.
- **Added:** the `installation.uninstall_check_requested` webhook: `event.as_uninstall_check_request()` (`UninstallCheckRequest`: installation IDs only, never device tokens or customer IDs), its member of `event.typed()`, and `EventType.INSTALLATION_UNINSTALL_CHECK_REQUESTED` (110 event types). Answer each installation with the request's `id` as `check_request_id` before `respond_by`.
- **Added:** an install's `uninstall_source` (`clikgate_push` or `server_report`).
- **Added:** `clikgate.carts.report_events(customer_id=..., click_id=..., consent=..., events=[...])` (also on `AsyncClikgate`): cart events from your server (`add_to_cart`, `remove_from_cart`, `cart_viewed`, `checkout_started`; events `{event_id, type, product_id?, quantity?, unit_amount_minor?, currency?, occurred_at?}`), returning `CartEventsResult` (`accepted`, `duplicates`, `dropped`, `not_stored`). No events is `invalid_argument` before anything is sent. The customer ID is never logged.
- **Added:** `TypedDict`s `PushResultOutcome`, `PushResults`, `UninstallCheckRequest`, `UninstallCheckInstallation` and `CartEventsResult`.
- **Added:** `clikgate.installations.get_uninstall_tracking(app_id)` (`UninstallTrackingStatus`) and `update_uninstall_tracking(app_id, enabled=..., server_reports=..., server_check_requests=..., clikgate_push=...)` (`clikgate_push` is `"on"`, `"off"` or `"follow_keys"`: on while the app has push keys; only the settings you give change; returns the stored `UninstallTrackingSettings`), also on `AsyncClikgate`. No setting, or another `clikgate_push`, is `invalid_argument` before anything is sent.
- **Added:** an install's `uninstall_source` can also be `clikgate_message_push` (an "unregistered" answer to a flow push Clikgate sent for you).
- **Changed:** the generated `api` layer follows the current public API (push results, uninstall check requests and server cart events).

## [2.4.0] - not published separately (included in 2.5.0)

### Flows, website messages, discount codes and customer imports

- **Added:** `clikgate.flows` (also on `AsyncClikgate`): `list(...)` (every page, lazily) and `list_page(...)` (`status`, `q`, `from_`, `to`, paging), `get`, `create`, `update`, `archive`, `check`, `publish`, `approve`, `reject`, `pause`, `resume`, `duplicate`, `versions`, `get_version`, `restore_version`, `add_people(flow_id, customer_ids)`, `add_segment`, `remove_people`, `remove_everyone`, `results`, `performance`, `ab_tests`, `ab_test_breakdown`, `pick_ab_test_winner`, `breakdown` and `export` (the CSV text).
- **Added:** `clikgate.website_messages`: `list` and `list_page` (`status`, `q`, paging), `get`, `create`, `update`, `archive`, `versions`, `checks`, `publish`, `approve`, `pause`, `end`, `duplicate`, `reject`, `pick_winner`, `results` and `ab_breakdown`.
- **Added:** `clikgate.discount_code_lists`: `list`, `get`, `create`, `update`, `delete` and `add_codes(list_id, codes)`; and `clikgate.customer_imports`: `import_rows(rows)`, `list` and `get`.
- **Added:** periods (`from_`, `to`) take a `date` or a `YYYY-MM-DD` string; `customer_since` and `paid_at` in imported rows take a timezone-aware `datetime` or an RFC 3339 string. Empty IDs, empty `customer_ids`, `codes` and `rows`, and an empty `reason`, `path_key`, `variant` or `category` are refused before anything is sent (`invalid_argument`). Customer IDs, discount codes, imported rows and CSV exports are never logged.
- **Added:** `TypedDict`s `Flow`, `FlowListItem`, `FlowPage`, `FlowCheck`, `FlowVersion`, `FlowVersionList`, `FlowPeopleResult`, `FlowResults`, `FlowPerformance`, `FlowAbTests`, `AbTestBreakdown`, `FlowBreakdown`, `WebsiteMessage`, `WebsiteMessagePage`, `WebsiteMessageVersionList`, `WebsiteMessageVersion`, `WebsiteMessageChecks`, `WebsiteMessageProblem`, `WebsiteMessageResults`, `WebsiteMessageAbBreakdown`, `DiscountCodeList`, `DiscountCodeListList`, `DiscountCodeUpload`, `CustomerImport`, `CustomerImportList` and the rows inside them. Counts of people are `None` when 1 to 9 or held back, with `hidden` saying why.
- **Added:** webhook events `flow.entered`, `flow.exited`, `flow.converted`, `flow.step_failed` and `flow.action`: `event.as_flow_entry()`, `as_flow_conversion()`, `as_flow_step_failure()` and `as_flow_action()` (`FlowEntry`, `FlowConversion`, `FlowStepFailure`, `FlowAction`), members of `event.typed()`, and `EventType.FLOW_ENTERED`, `FLOW_EXITED`, `FLOW_CONVERTED`, `FLOW_STEP_FAILED`, `FLOW_ACTION`. `flow.action` is what a flow's "Tell your server" step sends (`event_name`, `details`, `in_quiet_hours`, `test`, `customer_id`); the SDK never logs `details` or `customer_id`.

## [2.3.0] - 2026-12-18

### Customers and segments

- **Added:** `customers.set_tags(customer_id, add=..., remove=...)` (the customer now has `tags`) and `customers.export(customer_id=..., filters=..., view_id=..., columns=...)`, which returns the Customer Trail CSV as text.
- **Added:** manual groups: `segments.create(name=..., kind="manual")` (no rules), `segments.add_members(id, customer_ids)` and `segments.remove_members(id, customer_ids)`, which return a `GroupMembersChange`. `Segment["kind"]` is `rules` or `manual`.
- **Added:** `clikgate.question_answers` (also on `AsyncClikgate`): `list(message_id, ...)` and `list_page(message_id, ...)`, `lookup(customer_id, ...)`, `summary(message_id)` and `export(message_id)` (CSV text), with the `QuestionAnswer`, `QuestionAnswerPage`, `QuestionSummary`, `QuestionResult`, `OptionResult` and `AnonymousQuestionResult` types.
- **Added:** `customers.list_tags()` (the tags in use, `TagList` of `TagCount`), the `tag` filter on `customers.list`, `list_page` and `export`, and the generated `ExportColumn` enum for `customers.export` columns (plain strings still work).
- **Added:** `question_answers.lookup(customer_id, ...)` now walks every page (an iterator, also async); `question_answers.lookup_page(customer_id, starting_after=..., ...)` gives one page.
- **Changed:** `SegmentSummary["last_7_days"]` and `["last_30_days"]`: `joined` and `left` are `None` when 1 to 9.
- **Changed:** the generated `api` layer follows the current public API (also `hidden` and `previous_hidden` on the ad platform comparison rows).

## [2.2.0] - 2026-12-18

### Consent before the click-ID cookie

- **Changed:** a website visit without consent never gets credit for a sale, so the SDK uses the `_cg_<param>` cookie only when the visitor allowed attribution or doesn't need to. Without the new `consent` option it follows the edge rule: the cookie is used when the web script marked it with `_cg_ok=1`, or when the visitor's country (from `CF-IPCountry`, `CloudFront-Viewer-Country` or `X-Vercel-IP-Country`) is unknown or outside the EEA, the UK and Switzerland. A visitor in Nigeria, or behind a server that adds no country header, is handled exactly as before. The query parameter and the `Clikgate-Click-Id` header are not affected.
- **Added:** an optional `consent` keyword on `click_ids.from_request`, `click_ids.context` and `click_ids.persist`: `True` the cookie may be used (and `persist` also writes `_cg_ok=1`), `False` it is never read or written. `persist` now returns `True` when it wrote the cookie (it returned `None`).
- **Added:** a `consent` option on every add-on, `True`/`False` or a function of the request: the Django setting `"consent"`, Flask `Clikgate(app, consent=…)` or `CLIKGATE_CONSENT`, and the Starlette / FastAPI `ClikgateMiddleware(…, consent=…)`. Without consent the add-ons neither read nor write the cookie; a click ID in the query string or the header is still exposed. `click_id_with(consent)` in `clikgate.fastapi` is the `click_id` dependency with the option, for apps without the middleware.
- **Added:** `cookie_consented(request, consent=None)`, `edge_country(request)`, `click_ids.cookie_allowed(request, consent=None)`, `CONSENT_COOKIE` and `CONSENT_COUNTRIES`.
- **Changed:** with `"attribution": "allowed"` in the body (the current web script sends it only when the visitor allowed attribution or doesn't need to) the `/cg/keep` route sets three cookies: the click ID, `_cg_kept=s` and `_cg_ok=1`. A web script from before this change sends no statement: consent is then unknown, and the edge rule decides on the request (the `_cg_ok=1` cookie, else the visitor's country): outside the EEA, the UK and Switzerland it keeps the click ID exactly as before (no `_cg_ok`); inside them it answers `400` and sets nothing. Any other value gets `400`.

### Customers and segments

- **Added:** `clikgate.customers`, the Customer Trail by your own customer ID: `get(customer_id)`, `list(...)` and `list_page(...)` (`filters`, a saved view, `sort`, paging), `timeline(customer_id, before=..., limit=...)`, `set_attributes(customer_id, attributes)`, `delete(customer_id)` and `get_deletion(deletion_id)`, on `Clikgate` and `AsyncClikgate`. Customer IDs are always sent in the request body, never in a URL, and the SDK never logs them or puts them in its own error messages.
- **Added:** `set_attributes` takes up to 50 attributes per customer; `None` removes one. The API refuses values that look like an email address, a phone number, a BVN or NIN, a card or bank account number, and names such as `name`, `email` or `phone` (`attribute_not_allowed`).
- **Added:** `clikgate.segments`: `list()`, `get(id)`, `create(name=..., rules=..., description=...)`, `update(id, ...)` (only the arguments given are sent; `description=None` clears it), `delete(id)`, `members(id)` and `members_page(id, ...)`, and `summary(id)`.
- **Added:** `TypedDict`s `Customer`, `CustomerPage`, `CustomerTimeline`, `TimelineEntry`, `CustomerDeletion`, `CustomerFilters`, `Segment`, `SegmentList`, `SegmentMember`, `SegmentMemberPage` and `SegmentSummary`.
- **Added:** webhook events `customer.status_changed`, `segment.entered` and `segment.left`: `event.as_customer_status_change()` and `event.as_segment_membership()`, members of `event.typed()`, and `EventType.CUSTOMER_STATUS_CHANGED`, `SEGMENT_ENTERED`, `SEGMENT_LEFT`. `EventType` also lists the in-app message events `INAPP_MESSAGE_PUBLISHED`, `INAPP_MESSAGE_PAUSED` and `INAPP_MESSAGE_ENDED`.
- **Changed:** `clikgate.api` is regenerated from the current API: it gains the Customer Trail, segments, in-app messages and message signing operations.

### Message signing

- **Added:** `clikgate.signing`: your own server signs every in-app message before it can be published, so your apps show only messages your server signed. It turns on by itself when `CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY` and `CLIKGATE_SIGNING_TEST_KEY` are set, and stays off without them. The outgoing connection runs on a background thread that never keeps your process alive (sync and async clients). A native port of the signing core (canonical JSON, keys, signatures, the rules and the settings file, signing requests, approval, key vaults); it passes every file of the shared signing vectors.
- **Added:** the `signing=` option: keys in code (`key`, `backup_key`, `test_key`), key vault references (`gcp-kms://`, `aws-kms://`, `azure-kv://`), `rules` (a settings file or a dict; default `CLIKGATE_SIGNING_RULES`, else the built-in rules), `request_key`, `allowed_ips`, `trusted_proxies`, `approve`, `on_decision`, `vault`, `enabled`.
- **Added:** the signing route for serverless backends: `clikgate.django.signing_view`, `clikgate.flask.signing_view`, `clikgate.starlette.signing_endpoint` (also in `clikgate.fastapi`), and `clikgate.signing.handler()` (framework-neutral, with `.wsgi`); the review page of approval links as `approvals_view` / `approvals_endpoint`.
- **Added:** `clikgate.signing.revoke("live")`: a revocation notice signed with the backup key, sent to Clikgate, after which this server signs with the backup key.
- **Added:** the optional extra `clikgate[signing]` (the `cryptography` package). Without it and with signing keys set, the constructor raises `ConfigurationError` `signing_unavailable`.
- **Changed:** the signing core follows the current signing specification and passes every case of all 15 signing vector files (`fold.json` is new): text is read with the shared folding table and never with Python's own Unicode data; hidden direction marks are refused; blocked words and requests for secrets are found through plurals, split words and look-alikes, and a threat is no longer excused as a warning; phone numbers in every spelling and every top-level domain; values filled in on the phone are checked with the shared tables; a preview is for one paired phone and, in a Live app, 30 minutes; a signature lasts at most `limits.max_days` (90 by default); a link on a Clikgate link domain is signed only as a Clikgate link (`web.link_domains`); an app's own texts must be listed (`text.translation_keys`); lengths are counted in code points and documents walked in canonical key order.
- **Changed:** an approval answer counts only for the exact documents it names: the `approve` callback answers `request.approve(documents_sha256, approver)` or `request.refuse(documents_sha256, approver)` with the hash its own tool stored when a person decided, which counts only when it is the hash of the documents in front of the signer; a bare `"approved"` stays pending. Approval tokens name the mode, the notify webhook's calls are signed (`approval.links.notify_secret_env`), links are sent once per request and at most `approval.links.max_per_hour`, and the review page shows everything that would be signed or offers no approval (pictures only from `approval.links.image_hosts`; `approver=` for who your sign-in says is deciding).
- **Changed:** `clikgate.signing.handler()` answers `503 signing_off` while signing is off (it was `signing_unavailable`), `500 internal_error` for a fault of its own, and refuses NaN, Infinity and an escape for half of a surrogate pair as `400 invalid_json`; `handler().before_body()` answers what needs no body. Settings in code skip `None` values and are named by the SHA-256 of their canonical JSON; a settings file is read as bytes and must be UTF-8.
- **Changed:** the outgoing connection decides one request after another, at most as many as it asked for, takes only the modes its API key covers (`mode_not_served`), bounds every answer it reads, and reports the tables in use (`tables`). Several keys in one text are split at commas, spaces, tabs and line breaks only.
- **Changed:** an https deep link is an app link: the phone opens the page its path names, and the signer checks that path as an app path, on the organisation's own web domains (or a listed page on its own link domains). Text is also read in the orders a screen shows it in and with every placeholder replaced by its fallback text; a placeholder must be a word of its own. A request body or lease answer that starts with a byte order mark is not JSON, and methods and header names are compared with A to Z only. The settings file is named by its whole path. A message is signed at most `limits.max_start_days` (30) before it starts (`start_too_far`); a preview is asked for without an end, which the signer writes when it signs (`signed_documents` in the answer); the hourly limit counts a request by its ID and its documents; a wildcard among `web.domains` needs `web.link_domains` in the same settings. The three start-up warnings are exported as `AUTOMATIC_WARNING`, `OPEN_PATHS_WARNING` and `WILDCARD_WARNING`.
- **Changed:** `revoke("live")` without an organisation uses `organization` of the settings, else the organisation of the API key (`GET /v1/server-sdk/config`). `CLIKGATE_SIGNING_TRUSTED_PROXIES` is read by the core when `trusted_proxies` isn't given.

### The default referral programme, programme archive and restore, one new user one programme

- **Added:** `referrals.get_or_create_default_referrer(customer_id=..., app_id=None, display_name=None, code=None, external_code=None)` (sync and async) gets or creates the referrer in your organisation's default programme without its ID (`POST /v1/referral-programs/default/referrers`). Every organisation has a default programme in Live and one in Test, covering the website and every app. With `app_id`, that app's own default programme is used when it has one, and the referrer's link opens that app.
- **Added:** `referrals.get_or_create_referrer` takes `app_id` (the app the referrer's link opens; one of the programme's apps).
- **Added:** `referrals.archive_program(program_id)` (the API's `DELETE`: a programme is never deleted), `restore_program` (back paused), `pause_program`, `resume_program` and `make_default_program(program_id, app_id=None)` (sync and async), each returning the typed `ReferralProgram` (`is_default`, `default_for_app_id`, `locked`, `archived_at`, `qualification` that is `None` while not set, `reward` with `amount`).
- **Added:** `Referral` gains status `already_referred` and `winning_referral_id` / `winning_program_id`: a new user is credited in the first programme whose link or code they used, and a later attempt elsewhere earns nothing.
- **Added:** the `referral.already_referred` webhook: `EventType.REFERRAL_ALREADY_REFERRED`, `event.as_already_referred()` → `ReferralAlreadyReferred` (the attempt's IDs and the referral and programme that got the credit), and its member of the `TypedWebhookEvent` union. An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically.
- **Added:** the new error codes `program_paused`, `program_archived`, `no_destination`, `default_program`, `default_program_apps`, `qualification_not_set` (all `ConflictError`), `owner_or_admin_required` (`PermissionError`) and `unknown_app` (`InvalidRequestError`) are documented.
- **Changed:** the generated `clikgate.api` layer is regenerated from the current public API, which adds the operations behind the methods above.

### Your own referral code

- **Added:** `referrals.get_or_create_referrer(program_id, customer_id=..., display_name=None, code=None, external_code=None)` (sync and async) takes `code`, sent as `code`: your own exact Clikgate code for a new referrer instead of a generated one. The API needs 3-32 letters, digits, `-` or `_` (else `invalid_code`), unique in your organisation whatever the case; a code in use raises `ConflictError` with code `code_taken`. It applies only when the referrer is created: an existing referrer is returned unchanged. `external_code` stays an extra code from an older referral system that keeps working alongside the Clikgate code.
- **Added:** `referrals.update_referrer(referrer_id, external_code=...)` (sync and async) replaces that extra code, as the Java and .NET SDKs already did. The Clikgate `code` can't be changed after creation.

### Your customer ID on confirmed payments

- **Added:** `payments.confirm(..., customer_id=...)` and the `customer_id=` option of `from_paystack` / `from_flutterwave` / `from_monnify` / `from_stripe` and their builders (sync and async): your customer ID, so repeat payments from the same customer are recognised and their first payment is counted once (1-128 characters; refused in private mode).

## [2.1.0] - 2026-11-21

### Typed referrals, webhook events, privacy, people, installs and codes

Additive: nothing is removed or renamed, and nothing changes on the wire.

- **Fixed:** `identify_user(installation=...)` also takes the parsed `Installation` the framework helpers return (`request.clikgate_installation`, `g.clikgate_installation`, `Depends(installation)`). Before, passing it was silently ignored. The same strict check applies.
- **Added:** `clikgate.referrals`: `get_or_create_referrer` (with `created`), `get_referrer`, `find_referrer` (`None` when there is none), `get`, `list` / `list_page`, `qualify`, `disqualify`, `complete_step` (`occurred_at` required), `import_referrers` (batches of 1000, one job per batch), `block_referrer`, `unblock_referrer` and `update_referrer`. Results are typed dicts (`Referrer`, `Referral`, `RewardInfo`, `Job`).
- **Added:** reward sides carry `amount`, the decimal string in normal units next to `amount_minor` (`50000` NGN is `"500.00"`), plus `currency_exponent()` and `minor_to_amount()`.
- **Added:** typed webhook events. `webhooks.verify` returns a `WebhookEvent`, still a `dict`, with attributes (`event.type`, `event.id`, …) and `as_referral()`, `as_referrer()`, `as_goal_event()`, `as_install()`, `as_payment()`, `as_conversion()`, `as_device_change()` (each `None` for other event types), `typed()` (the `TypedWebhookEvent` union) and the `EventType` enum of every event type.
- **Added:** `clikgate.privacy.create_request` / `get_request`, `clikgate.people.get` / `search` / `search_page` / `set_label`, `clikgate.installs.get_by_customer` / `get_by_installation` and `clikgate.codes.redeem` (with `subject`, `agent_id` and `location`), with typed results.
- **Added:** `links.archive`, `links.pause`, `links.resume` and `links.get_by_reference`. `links.create` / `links.update` also take a typed `LinkCreateParams` / `LinkUpdateParams` as the first argument (keyword arguments still work), and the `Link` type lists every field of the API's link.
- Everything is on `AsyncClikgate` too.

## [2.0.3] - unreleased

### Identify users with the installation header

- **Added:** `identify_user(installation=...)` takes the raw `Clikgate-Installation` header your app sends (`<app_id>:<installation_id>`, from the mobile SDK) and fills `app_id` and `installation_id` from it, so your server never needs to know which Clikgate app ID belongs to which platform. A missing or invalid header is ignored, never sent and never logged. `installation_id` given explicitly wins over the header. Sync and async.
- **Changed:** `app_id` is optional with `installation_id`: Clikgate finds the app. `app_id` without `installation_id` is still refused locally (`invalid_request`, param `installation_id`). Calls that send both behave as before.
- **Added:** `parse_installation_header(value)` → `Installation(app_id, installation_id)` or `None` (strict: `app_…`, one colon, a lowercase UUID, at most 128 characters, trimmed; never raises), `installation_from_request(request)` and `INSTALLATION_HEADER`.
- **Added:** `request.clikgate_installation` from the Django middleware, `g.clikgate_installation` from the Flask extension, and the `installation` dependency for FastAPI / Starlette (`Depends(installation)`).
- **Docs:** when the installation ID is active in several of your apps, the API answers `409 installation_in_several_apps` (a `ConflictError`, param `app_id`): send `app_id` too. Call `identify_user` only after your own sign-in check, with your signed-in user's ID; never read the customer ID from the request.

## [2.0.1] - unreleased

### Existing users

- **Added:** `create_identity_token(customer_id, customer_since=...)` (also on both clients): with an account date (`datetime`, `date` or Unix seconds) the token is version 2, `signature.issued_at.customer_since`, so Clikgate can tell a customer from before you added Clikgate from a new one (referrals, new customers). Account dates before 1990 or after the issue time are a local `invalid_argument` (param `customer_since`). Tested against the shared version 2 vectors.
- **Added:** `identify_user(customer_id=..., customer_since=..., customer_since_replace=True)`: the account date from your server (`"YYYY-MM-DD"`, an ISO 8601 date-time, `date`, `datetime` or Unix seconds). `PersonIdentified` gains `customer_since_ignored` and `customer_id_warning`.
- **Added:** `clikgate.known_customers.import_customers(customers)` (batches of 10,000, counts summed; refused rows counted by reason, never returned) and `known_customers.remove(customer_id)`, sync and async.
- **Added:** `canonical_customer_id()` and `customer_id_warning()`: the canonical customer ID (NFC, trimmed) and why an ID looks like an email, phone number or national ID, against the shared vectors.
- Refused in private mode: the guard refuses `customer_since`, and known customers raise a conflict with code `private_mode_conflict` before any request. Customer IDs and dates are never logged. Guide: https://clikgate.com/docs/identify-users.

## [2.0.0] - unreleased

### Breaking: track() removed in favour of goal()

- **Removed:** `track()` and app events are gone from Clikgate in favour of one method, `goal()`, for anything that happens in an app, website or server. A name that isn't set up as a goal yet still arrives (status `received`) and shows in the dashboard under "Seen from your app and website", ready to be counted. In this SDK that removes the generated app events resource (details under "Identity tokens, one goal() method" below): send `goal()` instead.

### Strict goal names
- With the organisation's "Allow unknown goal names" off, the API refuses a goal name that isn't set up with `422 unknown_goal`, and an archived goal with `422 goal_archived`. Both are `InvalidRequestError` (`ClikgateError.code` is the reason) and final: never retried, never re-queued; background `goal()` passes them to `onError` as dropped. The SDK never checks names itself and never remembers the refusal.
- A `422` answered with the refusal body `{"status": "refused", "reason": ...}` (no error envelope) now maps to that reason instead of `http_422`; the body is the error's raw object.
- With debug logging on (the `clikgate` logger at `DEBUG`), each refusal logs "Goal `{name}` isn't set up in Clikgate" with the goal name only.

### Identity tokens, one goal() method

- **Added:** `clikgate.create_identity_token(customer_id, *, app_id=None, secret=None, issued_at=None)` (no API key needed) and `Clikgate.create_identity_token(customer_id, *, app_id=None, issued_at=None)` (also a plain method on `AsyncClikgate`): `base64url_nopad(HMAC_SHA256(secret, customer_id + "." + issued_at)) + "." + issued_at`, the signer Clikgate verifies with, with no network call. The secret comes from `secret`, else (with `app_id`) that app's entry in the `identity_secrets` option / `CLIKGATE_IDENTITY_SECRETS` (a JSON object), else the `identity_secret` option / `CLIKGATE_IDENTITY_SECRET`. Errors: `ConfigurationError` (`missing_identity_secret`, `invalid_identity_secrets`), `InvalidRequestError` (`invalid_customer_id`: 1-255 characters; never echoed), and the new `ClikgateServerOnlyError` (`server_only`) in browser or mobile Python builds (Pyodide / Emscripten / WASI, CPython on iOS or Android). Tested against the shared vectors in `server/conformance/vectors/identity-token-vectors.json`. Guide: https://clikgate.com/docs/identify-users.
- **Docs:** `identify_user()` documents path B (no secret or token): your server calls `identify_user(app_id=…, installation_id=…, customer_id=…, label=…)` with the installation ID the app sends at sign-in and at every signed-in app open, and skips the call when there is none.
- **Added:** `GoalStatus.RECEIVED` `received`: `goal()` / `goals.send` with a name that isn't ticked as a goal yet (or an archived goal) answers `200` with `status: "received"` and `reason` `not_counted_yet` (or `goal_archived`). It is a result, like `waiting` and `refused`: never an error and never retried.
- **Removed (generated API):** the app events resource (`clikgate.api.app_events` and `AppEventsApi`): List App Events (`GET /v1/app-events`), Report App Events (`POST /v1/apps/{app_id}/events`) and the Event rules operations (`/v1/apps/{app_id}/event-rules`). Clikgate has one method for anything that happens in an app, website or server, `goal()`; names not ticked as goals yet show in the dashboard's "Seen from your app and website". No released version ever had them (the generator drops them through `server/codegen/removed.mjs` until the backend's public document no longer lists them).

### Hashed email and phone for ad network matching

- **Added:** `hash_for_ads(email=None, phone=None)` → `HashedIdentifiers` (`hashed_email`, `hashed_phone_e164`, `hashed_phone_digits`; only the fields given), to pass as `**kwargs` to `goal()`. Pure and offline: the email is trimmed and lowercased (must contain `@`); the phone must start with `+` or `00` and be 7-15 digits starting with 1-9 (E.164). Bad input is a local `invalid_argument` (`param` `email` / `phone`, never echoed).
- **Added:** goal options `hashed_email`, `hashed_phone_e164` and `hashed_phone_digits` (`goal()`, `goals.send`, batch events; sync and async); `conversions.create` takes the same fields. A value that isn't 64 lowercase hex characters is a local `invalid_hashed_identifier` (`param` = the field; the value is never echoed). The private-mode guard allows the three fields on goals and conversions; hashed values are never logged.

### Keep the click ID longer

- **Added:** `clikgate.click_ids.keep_route(days=30, secure=True, domain=None)`, the `/cg/keep` route for the web script's `data-server-endpoint="/cg/keep"`: the framework-neutral `handle_keep(method, headers, body)`, plus `clikgate.django.keep_view()`, `clikgate.flask.keep_view()` and `clikgate.starlette.keep_endpoint()` / `clikgate.fastapi.keep_endpoint()` (also as `route.django_view`, `route.flask_view`, `route.starlette_endpoint`). Same-origin `POST` only, a valid click ID matching the page URL's, `no-store`, empty bodies, never a redirect. `days` outside 1-400 is `invalid_argument`.
- **Added:** `clikgate.click_ids.context(request)` → `{"click_id", "kept_by", "browser_engine", "platform"}` for a goal's options (the User-Agent is parsed in the SDK, never sent).
- **Added:** goal options `kept_by`, `browser_engine` and `platform` (`goal()`, `goals.send`, batch events; sync and async; unknown values are a local `invalid_argument`), allowed by the private-mode guard.
- **Changed:** `persist()` and the Django, Flask and Starlette/FastAPI add-ons also write the `_cg_kept=s` marker cookie (same `Path`, `Max-Age`, `Domain`, `SameSite`, `Secure`), so the web script reports `kept_by: server_cookie`.

### identifyUser, goal labels, App banners

- **Added:** `clikgate.identify_user(click_id=… | app_id=… + installation_id=… | customer_id=…, label=…)` (sync and async) → `POST /v1/people/identify`: at least one reference (a click, an app installation or a customer ID; with a click or installation the customer ID links it). Always verified, so it also satisfies a referral program's `require_identity_token`. Local `invalid_request` without a reference or with half an installation. In private mode the guard refuses the customer ID; `label` passes (the API needs "Allow labels in private mode", else `422 labels_off_in_private_mode`).
- **Added:** goals take `label` (the person's label, 1-80 characters; Growth and up), allowed by the private-mode guard.
- **Removed (generated API):** the app server-identify operation (`POST /v1/apps/{app_id}/identify`); use `identifyUser`. The Journeys API is now the App banners API (`AppBannersApi`, `app_banner_id`, `AppBanner*` types, type `full_screen`, webhooks `app_banner.published` / `app_banner.paused`); IDs keep the `jrn_` prefix.
- **Regenerated** from the current public OpenAPI (523 operations), including the share events, QR, referral map, single sign-on, people, customer cost).

### Breaking
- **Goal results carry the goal call's outcome.** `GoalEvent["status"]` is now the `GoalStatus`: `counted`,
  `waiting` (a Payment goal waiting for its confirmation, or an event waiting for its click) or `refused` (with
  `reason`). The conversion state that `status` held before (`attributed`, `unattributed`, `rejected_bot`, …) is in
  the new `event_status`. Code that compared `status` with `"attributed"` must read `event_status`, or test
  `status == GoalStatus.COUNTED`.
- `goals.send` and `goals.send_batch` (sync and async) return `status` and `goal_kind` as `GoalStatus` / `GoalKind`
  members when the value is known (they are `str`, so JSON and string comparisons keep working).
- Goal management (`api.goals.*`): the goal object has `kind` (`GoalKind`) and `suggest_payment` instead of
  `confirmation`; `update_goal` takes `kind` and `confirm_kind_change`.
- There is no separate payment method in the web script or the app SDKs any more: a website or app reports a payment
  with `goal()` on a Payment goal. The server helpers below are unchanged.
- Payment confirmations need the Starter plan or above: Free gets `403 plan_feature_unavailable` (was
  `plan_upgrade_required`).

### Added
- **Private mode allows `consent`** (the four-purpose consent object) on goals, batch items and conversions, as the API does; it was refused locally before. Payment confirmations also allow the API's structural `refund_id` and `source_plugin` (through `extra`).
- `conversions.create` is typed `Conversion | GoalEvent`: on a Payment goal the API answers with the goal event (`object == "goal_event"`). Send `provider` and the payment reference there; a server Payment goal has no default provider (`422 payment_goal_needs_confirmation` with `missing`).
- `GoalKind`, `GoalStatus` and `Provider` enums (`from clikgate import GoalKind, GoalStatus, Provider`), generated
  from the API's OpenAPI document. `Provider` lists every payment gateway, plus `shopify`, `woocommerce` and `custom`.
- `provider` on `goal()`, `goals.send` and batch events: a `Provider` or a provider-key string (a newer gateway). A
  malformed one raises `InvalidRequestError` `invalid_provider` locally. Private mode allows it.
- `payments.confirm(provider=...)` takes a `Provider` or a string.
- `GoalEvent` keys `goal_kind`, `value_ignored`, `event_status` and `payment` (`GoalPaymentInfo`: a Payment goal sent
  by your server becomes a trusted confirmation).
- Conformance suite `compat`: unknown response fields and enum values are ignored and kept.
- **Payments confirmed by your server (SPEC section 22).** `payments.confirm(...)` posts
  `POST /v1/payments/confirmations`. `payments.from_paystack`, `from_flutterwave`, `from_monnify` and `from_stripe` (sync and async) read
  only the reference, status, amount, currency, time and `cg_click_id` from the gateway's verified response, and
  send them.
  - `build_from_*` (also exported as functions) return the body without sending it.
  - Amounts are exact decimals.
  - The private-mode guard has a new kind, `payment_confirmation`.
  - New warning code: `unrecognised_payment_response`.
  - New types: the `PaymentConfirmation` and `PaymentConfirmationBody` TypedDicts.
  - Conformance suite `payments`.

### Changed
- **Fraud rules and the fraud test lab (2026-10-28):** the generated `api.*` layer is regenerated (757 operations; 461 kept). New `api.ad_fraud.fetch_fraud_rules()` (`GET /v1/fraud/rules`, `FraudRulesDetailResponse`, plans with fraud insights). `FraudSampleResponse` (`create_fraud_sample`) no longer has `score` or `threshold`, `reasons` is `{rule, name}[]` (`FraudSampleReason`) and `FraudSamplePlanOutcome` has no `threshold`. These are removals from a response type.

## [1.1.0] - unreleased

### Added
- **Metadata filters:** `metadata` on the typed `api.links.list_links`, `api.analytics.analytics_summary`, `analytics_timeseries`, `top_links` and `open_in_app_analytics` methods and on `links.list` / `links.list_page`. A map such as `{"seller_id": "sel_ada"}` is sent as `metadata[seller_id]=sel_ada` (SPEC section 21). The API reads these from the raw query string, so the codegen adds the parameter (`codegen/filter.mjs`).
- **Webhook `subscription.updated`:** documented on the webhook event type; it carries the subscription with `add_ons`, `change` and `add_on_key`. `type` stays a plain string, so nothing else changes. Conformance `webhooks.valid.subscription_updated`.
- The generated `api.*` layer is regenerated from the final `openapi.json` (756 operations; 460 kept). `AnalyticsRowResponse.end_goal_value` is `Dict[str, str]` (decimal strings per currency) next to `end_goal_value_minor`.
- `GoalEvent["value_minor"]` and `["reversed_value_minor"]` (`int`): the amounts in minor units next to `value` and `reversed_value` (decimal strings), as the API returns them.

### Changed
- `goals.send` and `goal()` in sync mode send a random UUID v4 `Idempotency-Key` per call, reused across that call's retries, instead of `sha256(goal + ":" + reference)`. The API dedupes goal events by goal and reference itself, so a resend still never counts twice. The `idempotency_key` request option still overrides the key.

## [1.0.0] - unreleased (first release)

### Added
- `Clikgate` (sync, thread-safe) and `AsyncClikgate` (asyncio) clients:
  - `goal()` (background queue with batching on a daemon thread or event-loop task; never raises);
  - `goals.send`, `goals.send_batch` and `goals.reverse`;
  - `flush()`, `close()`, and flush at exit (`atexit`).
- `conversions.create` and `conversions.reverse` (older API).
- `links.create`, `get`, `update` (`202` → `{"applied": False, "change_request": …}`; `409 link_locked` → `LinkLockedError`), `list` (lazy iterator), `list_page` and `qr`.
- `clicks.get`.
- Click IDs: `click_ids.from_request`, `is_valid`, `cookie_header`, `persist` and `from_payment_metadata`.
- Webhooks: `clikgate.webhooks.verify` and `verify_any` (also without a client).
- The private-mode guard (`private_mode="auto" | True | False`), failing closed.
- Typed errors, money as decimal strings (`format_value`; `float` raises `TypeError`), retries with full jitter and `Retry-After`, deterministic goal idempotency keys.
- `clikgate.api.*`: every API-key operation, generated from openapi.json (sync and async).
- Add-ons (extras, no core dependencies): `clikgate.django`, `clikgate.flask`, `clikgate.fastapi` / `clikgate.starlette`.
