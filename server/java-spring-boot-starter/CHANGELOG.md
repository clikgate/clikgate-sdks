# Changelog: com.clikgate:clikgate-java (and the starter and Servlet filters)

All notable changes to these artifacts, which are released together. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the artifacts use [semantic versioning](https://semver.org/). Deprecations are announced at least 6 months ahead, and Java versions are dropped only after their end of life.

## [Unreleased]

- **Added:** `creatorProgramme()` on the `Clikgate` bean.

## [2.8.0] - 2027-01-01

- **Added:** the `Clikgate` bean has `referralCodes()`: custom referral codes (`create`, `list`, `listPage`, `get`, `update`, `disable`, `enable`, `check`, `suggest`) from `com.clikgate:clikgate-java` (see its changelog). Customer IDs and display names are never logged.
- **Changed:** needs `com.clikgate:clikgate-java` 2.8.0, which adds rich push from your own server (see its changelog). 2.7.0 was not published to Maven Central: 2.8.0 is the first release with its changes, listed under 2.7.0 below.

## [2.7.0] - 2026-12-29

### Signing: delivery settings, ended messages and renewals

- **Added:** your signer now signs your organisation's delivery settings: how many messages one person sees in a day, in a week and in one session, the screens where pop-ups stay quiet, and the web domains a message may open. An app that holds valid signed settings uses them whole, and nothing unsigned can replace or widen them. No code is needed: the signer answers the new request like any other.
- **Added:** `delivery` in the signing settings (file or object) is the most your server signs for those settings, in every mode: `max_per_day` (1 to 50), `max_per_week` (1 to 200), `max_overlays_per_session` (1 to 5) and `allow_quiet_defaults_off` (false when left out). Settings above a ceiling are refused with `limit_too_high`; settings that turn the built-in quiet words off without `allow_quiet_defaults_off: true` are refused with `quiet_defaults_required`; settings that open every web domain while your rules list domains are refused with `domain_not_allowed`.
- **Added:** your signer signs a withdrawal notice when a message is ended or archived, so an app that receives it refuses that message for good. It signs one only for a version it signed itself: the request carries that signed message as proof, and without it the answer is `withdrawal_not_proven`. `limits.withdrawals_per_hour` (60 when left out, 0 for no limit) is the most it signs in an hour; over it the answer is `rate_limited`. `approval.withdrawals: true` has a person see each one in `approval` mode.
- **Added:** in `approval` mode, a renewal of what your server already signed is signed without asking a person again, when nothing changed but the end date, the earlier signature hasn't run out and the text still passes your rules. Set `approval.renew_unchanged: false` to be asked for every renewal.
- **Changed:** the review page shows delivery settings (limits, quiet screens and words, web domains) the way it shows a message.
- **Note:** a signer older than this release answers the new requests as unknown. Messages keep being signed and shown as before, and the dashboard says the signer needs an update.

### In-app messages: ending, withdrawal state and flows

These methods need Clikgate API 1.10.0 or later.

- **Added:** `clikgate.api().inAppMessages().fetchInAppMessageWithdrawal(messageId)`: whether an ended or archived message's withdrawal notice is signed. `state` is `none`, `waiting_for_signature`, `waiting_for_approval`, `signed`, `refused` or `signer_needs_update`; a value this release doesn't list is kept as sent.
- **Added:** ending or archiving a message that running flows still use answers `409 inapp_message_used_in_flows` (a conflict error; the flows are in the error's raw body under `flows`). `endInAppMessage` and `archiveInAppMessage` have new overloads that take a `query` map with `confirm_used_in_flows`; the existing overloads are unchanged. Ending and archiving are permanent on phones once the withdrawal notice is signed; pausing is the one that can be undone.
- **Added:** a message's own limit above the organisation's is `422 limit_above_organisation` on create and update.
- **Added:** `clikgate.api().inbound()`: `rotateInboundEndpointToken(endpointId)`, `setInboundSigningSecret(endpointId)` and `removeInboundSigningSecret(endpointId)`.
- **Added:** require attestation for an app with `clikgate.api().apps().updateSdkSettings(appId, …)` with `attestation` `{"require": true}`: the API merges it into the app's other attestation settings.
- **Added:** generated types for goal trust (`goal_trust`, `goal_source`) on earnings and the customer trail, and for the app that sent a link open (`open_source_kind`). Values a release doesn't list are kept as sent.

### Hardening

- **Changed:** an idempotency key of your own must be 1 to 255 visible ASCII characters, with no space or line break. Any other key is refused with `invalid_argument` (param `idempotency_key`) before a request is sent. Keys the SDK makes itself already fit.
- **Changed:** an ID passed to a method can't be `.` or `..`: it is refused with `invalid_argument` before a request is sent, because an HTTP client or a proxy would resolve it to another endpoint.
- **Changed:** `toString()` of a client, its options and its parts never shows the API key, an identity secret or a proxy password.
- **Changed:** the built-in HTTP client refuses a header name or value with a line break or another control character, and reads an answer of at most 32 MB.
- **Fixed:** the Spring Boot starter's signing route joins a header that arrived on several lines (a proxy's own `X-Forwarded-For` line). Before, only the first line was read.
- **Docs:** put `cg_click_id` in the payment gateway's metadata when you start each payment, so the gateway's own confirmation names the click and a report from a website or an app can't claim someone else's payment. The end-to-end samples do this.

## [2.6.0] - 2026-12-21

### Messages your server sends

- **Added:** `clikgate.messages()`: a flow's email and SMS steps ask your own server to send; its push step can too, when you don't want Clikgate to hold your push keys. `setVariables(MessageVariable.of(name, description))`, `onValues(fn)`, `onContact(fn)` and `onSend(MessageChannel.EMAIL, fn)` set your functions; `connect()` asks Clikgate for messages over an outgoing connection, with no route and no open port, and `disconnect(timeout)` stops it; `handler(secret)` is the webhook route for serverless backends, and `handleEvent(event)` answers an event you verified yourself. Your variables are filled and your contacts are found on your server: addresses, phone numbers, names and values never go to Clikgate, and the SDK never logs them. Needs an API key with the scope `messages:send`.
- **Added:** `ClikgateMessagesServlet` (`clikgate-servlet-jakarta` and `clikgate-servlet-javax`): the webhook route as a servlet.
- **Added:** the Spring Boot starter: `ValuesFunction`, `ContactFunction` and `SendFunction<…>` beans, the properties `clikgate.messages.*`, the route at `clikgate.messages.path`, and `ClikgateMailSender`, which sends a flow's emails with the application's `JavaMailSender` when `clikgate.messages.mail.from` is set. The application connects when it starts and sends the messages in hand before it stops.
- **Added:** `SendOutcome`: what a send function returns: `accepted()`, `skipped(code)`, `failed(code)` or `retry(code, after)`. `null` is `accepted`; a function that throws or passes `sendTimeout` is `failed`, never sent again.
- **Added:** `messages().fill(content, values, format)`: fills variables in one pass, escaping them for `FillFormat.HTML`. Throws the new `MissingVariablesException` (`getNames()`). A value that holds a link (a bare domain or IPv4 address too), or makes one together with another value or the text next to it, counts as missing. So does one in HTML that isn't in the text or in a quoted `alt` or `title`.
- **Added:** `messages().optOut(customerId, channel)`, `optIn(…)`, `reportOptOuts(items)`, `getOptOuts(customerId)` and `reportDelivery(items)`; `declare()`, `start(id, leaseId)` and `result(id, leaseId, outcome, attemptId)` for applications that do a part themselves. Each `start` and `result` says which attempt it is (`start(…).getAttemptId()`), so a delivery that reaches two of your servers is sent once. An opt-out always has the time you called, so a late retry never undoes a newer choice.
- **Added:** with message signing on, the server also tells Clikgate the domains of its signing settings (`web.domains`, `web.link_domains`), so a message with a link it would refuse can't be published.
- **Added:** the client option `messages` (`variableStyle`, `valuesTimeout`, `sendTimeout`, `concurrency`).
- **Added:** `TransportRequest.isSingleAttempt()`: a transport of your own must not send such a request again by itself when a kept-open connection turns out to be closed. The built-in transport doesn't.
- **Added:** the `send_request.failed` webhook: `event.asSendRequestFailure()` (`SendRequestFailure`: the message's ID, its channel, flow and step, and `code`, why it wasn't sent); null for any other event. The event types `EventType.SEND_REQUEST_CREATED` and `EventType.SEND_REQUEST_FAILED`; `send_request.created` goes to the messages route or `handleEvent`.
- **Added:** `clikgate.api()`: the API's methods for sending messages, and the query parameter `version_id` on a flow's breakdown, A/B tests, A/B test breakdown and export.
- **Changed:** `close()` and the JVM's shutdown hook also wait, within their timeout, for the messages your server is sending. Message signing behaves as before.

### One version of a flow in every report

- **Added:** `flows().abTests`, `breakdown` and `export` with `FlowReportParams.versionId(…)`, and a new overload `flows().abTestBreakdown(flowId, stepId, category, versionId, options)`: the numbers of one version of a flow. Left out, a report covers every version, and existing calls work as before.

### Retention and revenue reports

- **Added:** `clikgate.api().analytics()`: `payingRetention` (how many new paying customers pay again in later months), `revenueSoFar` (revenue so far by join date) and `compareSources` (sources side by side).
- **Added:** `retention` takes the filters `platform`, `media_source` and `source_group`, and `uninstalls`; `cohortRevenue` takes `existing_users`. Uninstall rows carry the source group and the uninstalls before a payment.

### Segment sizes

- **Changed:** `Segment.getSize()`, `GroupMembersChange.getSize()` and a segment summary's sizes, `joined` and `left` are always the exact numbers the API sends, 0 to 9 too, and a segment's sample has up to 10 members at any size. The types are the same.

## [2.5.0] - 2026-12-19

### Push sent by Clikgate

- **Added:** `clikgate.push()`: `getSendingStatus(appId)` (`PushSendingStatus`: both switches, the stored keys as `PushCredentialState`, `canTurnOn()`, devices with a token, `getTokensDeleteAt()` and the last 7 days as `PushDeliveryCounts`), `updateSending(appId, UpdatePushSendingParams.builder().clikgateSends(true).build())` (only the settings you set are sent; returns the stored `PushSendingSettings`), `setApnsCredentials(appId, ApnsCredentialsParams)` (`keyId`, `teamId`, `topic`, `p8`, `environment`), `setFcmCredentials(appId, FcmCredentialsParams)` (`projectId`, `serviceAccountJson` as the file's text or a parsed `Map`, sent as given), `listCredentials(appId)` (`PushCredentialList`), `deleteCredentials(appId, provider)` and `testCredentials(appId, TestPushCredentialsParams)` (`provider`, `token`, `validateOnly`; returns `PushTestResult`). Clikgate sends the app's flow push messages with the uploaded keys once sending is on; the keys are never returned (`PushCredential` says which key is stored and whether it works). `PushProvider.APNS` and `PushProvider.FCM`; providers, statuses and results are plain strings.
- **Added:** `clikgate.flows().pushResults(flowId)` and `pushResults(flowId, stepId)`: delivery counts per push step (`FlowPushResults`, `FlowPushStepResult` with `getFailedByReason()`).
- **Added:** the `app.push_credentials_invalid` webhook: `event.asPushCredential()` (`PushCredential`, `status` `invalid` with `last_error`); null for any other event.
- **Added:** an empty `appId`, `flowId`, `provider`, `token`, `keyId`, `teamId`, `topic`, `p8`, `projectId` or `serviceAccountJson`, and `updateSending` with no setting (`settings`), throw `InvalidRequestException` (`invalid_argument`) before anything is sent. `updateSending` and `testCredentials` send a random idempotency key, reused across retries. The `.p8` key, the service account and the device token are never logged or put in the SDK's error messages, and `toString()` of the params leaves them out.

### Uninstalls reported by your server and cart events from your server

- **Added:** `clikgate.installations()`: `reportUninstalled(installationId, ReportPushResultParams)`, `reportStillInstalled(…)` and `reportNoPushToken(…)` (each sends a batch of one and returns its `PushResultOutcome`), `reportPushResults(List<PushResult>)` (up to 500 items built with `PushResult.builder()`, returns `PushResults`) and `getCheckRequest(requestId)` (`UninstallCheckRequest` with its `status` and the answers, `UninstallCheckInstallation`). Your server sends pushes with its own Apple and Firebase credentials and tells Clikgate what they answered: no push key or device token goes to Clikgate, and no method takes one. `observedAt` is an `Instant` or `OffsetDateTime` (sent in UTC) or an RFC 3339 string (sent as given); unset, it is now. No items, an empty installation ID, `appId` or `result` (`invalid_argument`, with `getIndex()` for items) and more than 500 items (`too_many_items`) are refused before anything is sent. Installation IDs are never logged or put in the SDK's error messages, and `toString()` leaves them out.
- **Added:** the static helpers `Installations.pushResultFromApns(status, body)` and `Installations.pushResultFromFcm(error)` read Apple's and Firebase's answer to one push: `unregistered`, `delivered` or `other` (`PushResult.UNREGISTERED`, `DELIVERED`, `OTHER`). Report `unregistered` with `reportUninstalled` and `delivered` with `reportStillInstalled`; never report `other`.
- **Added:** the `installation.uninstall_check_requested` webhook: `event.asUninstallCheckRequest()` (`UninstallCheckRequest`: installation IDs only, never device tokens or customer IDs) and `EventType.INSTALLATION_UNINSTALL_CHECK_REQUESTED` (110 event types). Answer each installation with the request's ID as `checkRequestId` before `getRespondBy()`.
- **Added:** `Install.getUninstallSource()` (`clikgate_push` or `server_report`).
- **Added:** `clikgate.carts()`: `reportEvents(ReportCartEventsParams)`, cart events from your server (`add_to_cart`, `remove_from_cart`, `cart_viewed`, `checkout_started`; `CartEvent.builder()` with `eventId`, `type`, `productId`, `quantity`, `unitAmountMinor`, `currency`, `occurredAt`), returning `CartEventsResult` (`accepted`, `duplicates`, `dropped`, `not_stored`). No events is `invalid_argument` before anything is sent. The customer ID is never logged.
- **Changed:** the generated `com.clikgate.api` classes follow the current public API (push results, uninstall check requests and server cart events).

## [2.4.0] - not published separately (included in 2.5.0)

### Flows, website messages, discount code lists and customer imports

- **Added:** `clikgate.flows()`: `list(ListFlowsParams)` (every page) and `listPage(…)` (`FlowPage`, with the period totals), `get`, `create(FlowParams)`, `update(id, FlowParams)`, `archive`, `check` and `publish` (`PublishFlowParams`), `approve`, `reject(id, reason)`, `pause`, `resume`, `duplicate`, `versions`, `getVersion`, `restoreVersion`, `addPeople(id, customerIds)`, `addSegment(id, segmentId)`, `removePeople`, `removeEveryone`, `results`, `performance`, `abTests` (`FlowReportParams`), `abTestBreakdown(id, stepId, category)`, `pickAbTestWinner(id, stepId, pathKey)`, `breakdown(id, category)` and `export` (CSV text). Customer IDs are sent in the request body only and never logged.
- **Added:** `clikgate.websiteMessages()`: `list` and `listPage` (`ListWebsiteMessagesParams`: `status`, `q` for a name search, `limit`), `get`, `create(WebsiteMessageParams)`, `update`, `archive`, `versions` (`WebsiteMessageVersionList` of `WebsiteMessageVersion`, each with the published `snapshot`), `checks` (`WebsiteMessageChecks`, its `problems` typed `WebsiteMessageProblem` with `path`, `code`, `message` and `severity`), `publish`, `approve`, `pause`, `end`, `duplicate`, `reject`, `pickWinner(id, variant)`, `results` and `abBreakdown(id, category)`.
- **Added:** `clikgate.discountCodeLists()`: `list`, `get`, `create(DiscountCodeListParams)`, `update`, `delete` and `addCodes(id, codes)` (`DiscountCodeUpload`: counts and row numbers, never codes). Codes are never logged.
- **Added:** `clikgate.customerImports()`: `importRows(List<ImportRow>)` (`ImportRow.builder()`, `ImportPayment.of(amountMinor, currency, paidAt)`), `list()` and `get(id)`.
- **Added:** typed models `FlowListItem`, `FlowPage`, `Flow`, `FlowApproval`, `FlowCheck`, `FlowProblem`, `FlowVersionList`, `FlowVersion`, `FlowPeopleResult`, `FlowResults`, `FlowTotals`, `ReasonCount`, `TrendPoint`, `FlowLift`, `FlowPerformance`, `StepPerformance`, `StepOutcomeCount`, `ArrowPerformance`, `FlowAbTests`, `AbTestResult`, `AbPathResult`, `AbTestBreakdown`, `AbCategoryRow`, `AbCategoryPath`, `FlowBreakdown`, `BreakdownRow`, `WebsiteMessage`, `WebsiteMessagePage`, `WebsiteMessageVersionList`, `WebsiteMessageVersion`, `WebsiteMessageChecks`, `WebsiteMessageProblem`, `WebsiteMessageResults`, `WebsiteResultTotals`, `WebsiteResultRow`, `WebsiteMessageAbBreakdown`, `WebsiteBreakdownRow`, `WebsiteBreakdownPath`, `DiscountCodeList`, `DiscountCodeListList`, `DiscountCodeUpload`, `CustomerImport` and `CustomerImportList`. Counts of people are `Integer` and null when 1 to 9 or hidden; `getHidden()` says why (`fewer_than_10` or `withheld`). Dates of reports are `LocalDate`.
- **Added:** webhook events `flow.entered`, `flow.exited`, `flow.converted`, `flow.step_failed` and `flow.action`: `event.asFlowEntry()`, `event.asFlowConversion()`, `event.asFlowStepFailure()` and `event.asFlowAction()` (`FlowEntry`, `FlowConversion`, `FlowStepFailure`, `FlowAction`), and `EventType.FLOW_ENTERED`, `FLOW_EXITED`, `FLOW_CONVERTED`, `FLOW_STEP_FAILED`, `FLOW_ACTION` (109 types in all). `flow.action` is what a flow's "Tell your server" step sends; `FlowAction` gives the event name, the flow, step and entry IDs, `getDetails()` (as the step sends them), `getInQuietHours()`, `getTest()` and the customer ID. The SDK never logs `details` or the customer ID, and `toString()` leaves them out.
- **Changed:** the generated `com.clikgate.api` classes are regenerated from the current API: they gain flows, website messages, discount code lists and customer imports.

## [2.3.0] - 2026-12-18

### Customers and segments

- **Added:** `customers().setTags(customerId, add, remove)` (`Customer.getTags()`) and `customers().export(ExportCustomersParams)`, which returns the Customer Trail CSV as text.
- **Added:** manual groups: `CreateSegmentParams.builder().kind("manual")` (no rules), `segments().addMembers(id, customerIds)` and `segments().removeMembers(id, customerIds)`, which return a `GroupMembersChange`. `Segment.getKind()` is `rules` or `manual`.
- **Added:** `clikgate.questionAnswers()`: `list(messageId, …)` and `listPage(messageId, questionId, limit, startingAfter)`, `lookup(customerId, …)`, `summary(messageId)` and `export(messageId)` (CSV text), with the `QuestionAnswer`, `QuestionAnswerPage`, `QuestionSummary`, `QuestionResult`, `OptionResult` and `AnonymousQuestionResult` models.
- **Added:** `customers().listTags()` (the tags in use, `TagList` of `TagCount`), `CustomerFilters.builder().tag(…)` on `list`, `listPage` and `export`, and `ExportCustomersParams.builder().columns(ExportColumn...)` with the generated `ExportColumn` enum.
- **Added:** `questionAnswers().lookup(customerId, …)` now walks every page (an `Iterable`); `questionAnswers().lookupPage(customerId, messageId, limit, startingAfter)` gives one page.
- **Added:** the README names the new error codes: `invalid_tag`, `tag_not_allowed`, `no_tags`, `too_many_tags`, `invalid_columns`, `manual_group_rules`, `not_a_manual_group`, `question_blocks_unavailable`, `tap_to_reveal_unavailable` and `invalid_cursor`.
- **Changed:** `SegmentSummary.getLast7Days()` and `getLast30Days()`: `joined` and `left` are null when 1 to 9.
- **Changed:** the generated `api` layer follows the current public API (also `hidden` and `previous_hidden` on the ad platform comparison rows).

## [2.2.0] - 2026-12-18

### Consent before the click-ID cookie

- **Changed:** the click-ID filter reads and writes the `_cg_<param>` cookie only when the visitor allowed attribution or doesn't need to (see `clikgate-java` 2.2.0): by default when the web script marked it (`_cg_ok=1`) or when the visitor's country is unknown or outside the EEA, the UK and Switzerland. With `"attribution": "allowed"` in the body the `/cg/keep` route also sets `_cg_ok=1`; without it (an older web script) the visitor's country decides, as for the cookie; any other value gets `400`.
- **Added:** the property `clikgate.cookie.consent` (`true` or `false` for every request) and the `ClikgateConsent` bean (`request -> boolean`), which decides per request and wins over the property.

### Customers and segments

- **Added:** the `Clikgate` bean carries the Customer Trail and segments of `clikgate-java` 2.2.0: `customers()` (`get`, `list`, `listPage`, `timeline`, `setAttributes`, `delete`, `getDeletion`), `segments()` (`list`, `get`, `create`, `update`, `delete`, `members`, `membersPage`, `summary`), `event.asCustomerStatusChange()` and `event.asSegmentMembership()`. Nothing changes in the auto-configuration or the properties.

### Message signing

- **Added:** message signing of in-app messages on the `Clikgate` bean: on by itself with `CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY` and `CLIKGATE_SIGNING_TEST_KEY`, or from `clikgate.signing.key`, `backup-key`, `test-key` (secret keys or key vault references), `rules`, `request-key`, `allowed-ips`, `trusted-proxies` and `enabled`.
- **Added:** an `ApprovalCallback` bean is the approval callback of approval mode (`signing.approve`).
- **Added:** `ClikgateSigningController`, the signing route at `clikgate.signing.path` (only when set), and the review page of approval links at `clikgate.signing.approvals-path`.
- **Added:** with Spring Boot Actuator on the classpath (optional), `/actuator/info` shows the signing status under `clikgate.signing` (key IDs, rules and mode; never a key).

### The default referral programme

- **Added:** the `Clikgate` bean carries the new referral methods of `clikgate-java` 2.2.0: `referrals().getOrCreateDefaultReferrer`, `archiveProgram`, `restoreProgram`, `pauseProgram`, `resumeProgram`, `makeDefaultProgram`, and `event.asAlreadyReferred()`. Nothing changes in the auto-configuration or the properties.
- **Note:** An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically.

### Your customer ID on confirmed payments

- **Added:** `clikgate.payments()` takes `customerId(...)` on `PaymentConfirmParams` and `PaymentHelperOptions` (from `clikgate-java` 2.2.0): your customer ID, so repeat payments from the same customer are recognised.

## [2.1.0] - 2026-11-21

### A typed surface

- **Added:** the `Clikgate` bean carries the new typed resources of `clikgate-java` 2.1.0: `referrals()`, `people()`, `installs()`, `codes()` and `privacy()`, typed `LinkCreateParams` / `LinkUpdateParams`, `links().archive/getByReference/pause/resume`, and the typed webhook accessors (`event.asReferral()`, …) with `EventType` constants. Nothing changes in the auto-configuration or the properties.
- **Docs:** an end-to-end controller that uses only typed methods: identity token, `@ClikgateInstallation`, goals, payments, a webhook with `asReferral()` and `EventType`, and `referrals().getOrCreateReferrer`.

## [2.0.3] - unreleased

### Identify users with the installation header

- **Added:** `IdentifyUserParams.Builder.installation(String)` takes the raw `Clikgate-Installation` header your app sends (`<app_id>:<installation_id>`, from the mobile SDK) and fills `appId` and `installationId` from it, so your server never needs to know which Clikgate app ID belongs to which platform. A missing or invalid header is ignored, never sent and never logged. `installationId` given explicitly wins over the header. `installation(Installation)` takes a parsed one.
- **Changed:** `appId` is optional with `installationId`: Clikgate finds the app. `appId` without `installationId` is still refused locally (`invalid_request`, param `installation_id`). Calls that send both behave as before.
- **Added:** `Installation.parseHeader(String)` → `Installation` (`getAppId()`, `getInstallationId()`) or `null` (strict: `app_…`, one colon, a lowercase UUID, at most 128 characters, ASCII whitespace trimmed; never throws) and `Installation.HEADER`.
- **Added:** `ClikgateInstallations.from(HttpServletRequest)` in `clikgate-servlet-jakarta` and `clikgate-servlet-javax` (Spring Boot 2/3, Jakarta EE, Java EE): null when the header is missing, invalid or sent more than once.
- **Added (starter):** `@ClikgateInstallation Installation installation` handler parameters, resolved from the header; null when missing or invalid, never a failed request.
- **Docs:** when the installation ID is active in several of your apps, the API answers `409 installation_in_several_apps` (a `ConflictException`, param `app_id`): send `appId` too. Call `identifyUser` only after your own sign-in check, with your signed-in user's ID; never read the customer ID from the request.

## [2.0.2] - unreleased

### Fixed

- **A null account date no longer throws.** `IdentityTokens.create(customerId, appId, customerSince)` and `clikgate.createIdentityToken(customerId, appId, customerSince)` accept a null `Instant`: the token is then version 1, the same as `create(customerId, appId)`. One call, `createIdentityToken(user.getId(), null, user.getCreatedAt())`, now works for every customer, including those with no stored account date. Before, a null date threw `NullPointerException`.

## [2.0.1] - unreleased

### Existing users

- **Changed:** depends on `clikgate-java` 2.0.1: the `Clikgate` bean gains version 2 identity tokens (`createIdentityToken(customerId, appId, Instant customerSince)`), `customerSince` on `identifyUser` and `knownCustomers()`.

## [2.0.0] - unreleased

### Breaking: track() removed in favour of goal()

- **Removed:** `track()` and app events are gone from Clikgate in favour of one method, `goal()`, for anything that happens in an app, website or server. A name that isn't set up as a goal yet still arrives (status `received`) and shows in the dashboard under "Seen from your app and website", ready to be counted. This starter now uses `clikgate-java` 2.0.0, which drops the generated app events resource: send goals with `goal()`.

### Identity tokens
- Properties `clikgate.identity-secret` and `clikgate.identity-secrets.<appId>` configure the bean's `createIdentityToken(customerId[, appId])` (default: `CLIKGATE_IDENTITY_SECRET` / `CLIKGATE_IDENTITY_SECRETS`). Guide: https://clikgate.com/docs/identify-users.

### Keeping the click ID

- **Added:** the `/cg/keep` route for the web script's `data-server-endpoint="/cg/keep"`. Safari, and every browser on iPhone, keeps a click ID saved by a script for up to 7 days (sometimes less); when your server saves it, it lasts as long as you choose, up to the browser's limit. Core: `clikgate.clickIds().keepRoute(CookieOptions)` returns a `KeepRoute` whose `respond(method, header, body)` gives a `KeepRoute.Response` (status and headers). Servlet: `ClikgateKeepServlet` in `clikgate-servlet-jakarta` and `clikgate-servlet-javax`. Spring Boot starter: `ClikgateKeepController` for `POST /cg/keep`, only with `clikgate.keep-route.enabled=true` (default false; also `clikgate.keep-route.path`, `clikgate.keep-route.secure`); with Spring Security, exclude the path from CSRF. Same-origin `POST` only (`Sec-Fetch-Site`, else `Origin` = host), a JSON body of at most 1 KB with matching `click_id` and `page_click_id`, `204` with `Cache-Control: no-store, private`; 400/403/405 otherwise; never a redirect, never echoed or logged. `days` must be a whole number from 1 to 400 (`invalid_argument`).
- **Added:** `clikgate.clickIds().context(url, header)` (and `ClikgateFilter.context(clikgate, request)`) returning `ClickContext`: the click ID, `getKeptBy()` (`server_cookie`, `script_cookie`, `form` or null), `getBrowserEngine()` and `getPlatform()`, parsed from the `User-Agent` in the SDK (the User-Agent is never sent). Also `ClickIds.browserEngine(ua)` and `ClickIds.platform(ua)`.
- **Added:** `Goal.Builder.keptBy()`, `browserEngine()`, `platform()` and `context(ClickContext)` (wire `kept_by`, `browser_engine`, `platform`), checked against their values locally (`invalid_argument`) and allowed by the private-mode guard.
- **Changed:** `persist()` (and the Servlet filters and the starter's filter) also adds the marker cookie `_cg_kept=s` after the click-ID cookie, with the same `Path`, `Max-Age`, `Domain`, `SameSite` and `Secure`, so the web script reports `kept_by: server_cookie`. New `markerHeader()`.
- Conformance ops `click_ids.keep` and `click_ids.context`.

### Breaking
- **Goal results:** `GoalEvent.getStatus()` now returns the call's outcome as `GoalStatus` (`COUNTED`, `WAITING`,
  `REFUSED`; null for a value this version doesn't know) instead of the attribution state string. The attribution
  state (`attributed`, `unattributed`, `rejected_bot`, …) moved to `getEventStatus()`.
- **`PaymentConfirmation.getProvider()`** returns a `Provider` (was a `String`; `getValue()` has the key).
- **Removed** `Goals.idempotencyKey(goal, reference)` (deprecated and unused since 1.1.0: goal calls send a random
  `Idempotency-Key`).
- **Removed** the unused generated `WordPressPluginApi` class (plugin-key operations; never reachable from `api()`).
- The goal object of the generated `api().goals()` operations has `kind` and `suggest_payment` instead of
  `confirmation`; `updateGoal` also takes `confirm_kind_change`.

### Added
- **Enums** generated from the API description: `GoalKind` (`STANDARD`, `PAYMENT`), `GoalStatus` (`COUNTED`,
  `WAITING`, `REFUSED`), each with `getValue()` and `fromValue(String)`, and `Provider` (`Provider.PAYSTACK`, …,
  `values()`, and `Provider.fromString("…")` for a gateway added after this release), all in `com.clikgate.model`.
- **`Goal.Builder.provider(Provider)` / `provider(String)`:** the payment provider of a goal call (wire field
  `provider`, allowed in private mode). A malformed key is refused locally with `invalid_provider`. A Payment goal
  sent by your server is a trusted confirmation: send it with `goals().send()` and the confirmed value.
- `GoalEvent.getGoalKind()`, `isValueIgnored()`, `getEventStatus()` and `getPayment()`.
- `PaymentConfirmParams.Builder.provider(Provider)`, next to `provider(String)`; the gateway helpers use the
  `Provider` constants.
- `PermissionException.getRequiredPlan()` is documented for `plan_feature_unavailable` (payment goals and
  confirmations need Starter or above).
- **Payments confirmed by your server (SPEC section 22):** `payments().confirm(PaymentConfirmParams)` (`POST /v1/payments/confirmations`), the gateway helpers `fromPaystack`, `fromFlutterwave`, `fromMonnify` and `fromStripe` (a `Map`, a Jackson `JsonNode` or the raw JSON; optional `PaymentHelperOptions` with `goal` and `clickId`) and the pure `buildFrom*` builders. The helpers read only the reference, aliases, status, amount, currency, time, test flag and `cg_click_id`, with exact decimals. New `PaymentConfirmation` model. The private-mode guard has a `payment_confirmation` allow-list. The Spring Boot starter's `Clikgate` bean exposes them as well. Conformance suite `payments`.

### Changed
- Conformance suite `compat`: unknown response fields and enum values are kept, never an error.
- **Fraud rules and the fraud test lab (backend, 2026-10-28):** the generated API layer is regenerated (757 operations; 461 kept). New fraud rules operation (`GET /v1/fraud/rules`, `FraudRulesDetailResponse`, plans with fraud insights). `FraudSampleResponse` (`createFraudSample`) no longer has `score` or `threshold`, `reasons` is `{rule, name}[]` (`FraudSampleReason`) and `FraudSamplePlanOutcome` has no `threshold`. These are removals from a response type.

## [1.1.0] - unreleased

### Added
- **Metadata filters:** `metadata` on the typed `api().links().listLinks`, `api().analytics().analyticsSummary`, `analyticsTimeseries`, `topLinks` and `openInAppAnalytics` methods and on `links().list` / `listPage`. A map such as `Map.of("seller_id", "sel_ada")` under the `"metadata"` key of the query map is sent as `metadata[seller_id]=sel_ada` (SPEC section 21). The backend reads these from the raw query string, so the codegen adds the parameter (`codegen/filter.mjs`).
- **Webhook `subscription.updated`:** documented on the webhook event type; it carries the subscription with `add_ons`, `change` and `add_on_key`. `type` stays a plain string, so nothing else changes. Conformance `webhooks.valid.subscription_updated`.
- `Link.getMetadata()` (empty map when none) and `Link.getExternalReference()`.
- The generated `api()` layer is regenerated from the final backend `openapi.json` (756 operations; 460 kept). `end_goal_value` comes back as decimal strings per currency next to `end_goal_value_minor`.
- `GoalEvent.getValueMinor()`, `getReversedValue()` and `getReversedValueMinor()`: the amounts in minor units (`Long`) next to the decimal strings, as the API returns them.

### Changed
- `goals().send` and `goal()` in sync mode send a random UUID v4 `Idempotency-Key` per call, reused across that call's retries, instead of `sha256(goal:reference)`. The API dedupes goal events by goal and reference itself, so a resend still never counts twice. `RequestOptions.idempotencyKey` still overrides the key.

## [1.0.0] - unreleased (first release)

### Added
- `Clikgate` (builder, `fromEnv()`):
  - `goal()` (background daemon thread with batching, or sync; never throws);
  - `goals().send`, `sendBatch` and `reverse`;
  - `flush`, `close`, and a JVM shutdown hook.
- `conversions()`, and `links()`: `create`, `get`, `update` (`LinkUpdateResult`, `LinkLockedException`), lazy `list`, `listPage` and `qr`. Also `clicks().get`.
- `ClickIds` (`fromRequest`, `isValid`, `cookieHeader`, `persist`, `fromPaymentMetadata`) and `Webhooks.verify` / `verifyAny`.
- The private-mode guard, typed unchecked exceptions, money as decimal strings (`BigDecimal`, `long`, `String`), retries with full jitter and `Retry-After`, and deterministic goal idempotency keys.
- `clikgate.api()`: every API-key operation, generated from openapi.json.
- A built-in HTTP/1.1 transport (PATCH on Java 8, a proxy with `Proxy-Authorization`, keep-alive), and the pluggable `Transport`, `Clock` and `ClikgateLogger`.
- `clikgate-spring-boot-starter` (Spring Boot 4), `clikgate-servlet-jakarta` and `clikgate-servlet-javax`.
