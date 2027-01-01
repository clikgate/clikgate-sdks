# Changelog: com.clikgate:clikgate-java (and the starter and Servlet filters)

All notable changes to these artifacts, which are released together. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the artifacts use [semantic versioning](https://semver.org/). Deprecations are announced at least 6 months ahead, and Java versions are dropped only after their end of life.


## [Unreleased]

### Creator programme

- **Added:** `clikgate.creatorProgramme()` to approve, reject, hold and reverse creator earnings, confirm in-app rewards, link creators to your app's users and add statement notes. Also lists earnings and creators.
- **Added:** settings and reads: `getLinkedUser`, `listStatementAdjustments`, `getDecisionSettings` / `updateDecisionSettings`, `getMilestones` / `updateMilestones`.
- **Added:** `RejectReason` and `DeliveryFailReason` constants, the parameter builders and the `Creator…` models.
- **Added:** `asCreatorReward()`, `asCreatorCommission()`, `asCreator()`, `asCreatorUserLink()` and `asCreatorMilestone()` on webhook events, plus nine new `EventType` constants.

## [2.8.0] - 2027-01-01

2.7.0 was not published to Maven Central: 2.8.0 is the first release with its changes (listed under 2.7.0 below) and adds rich push from your own server.

### Custom referral codes

- **Added:** `clikgate.referralCodes()`: `create(CreateReferralCodeParams)`, `list(ListReferralCodesParams)` (every page) and `listPage(…)` (`ReferralCodePage`), `get`, `update(id, UpdateReferralCodeParams)`, `disable`, `enable`, `check(code)` and `suggest()`. Codes you make by hand inside a referral programme, for a person by your customer ID, a partner or a campaign, each with its own short link, dates, use limit, platforms and countries.
- **Added:** `ReferralCodeOwner.customer(customerId[, displayName])` (sent as `customer_user_id`), `referrer(id)`, `partner(id)`, `campaign(name)` and `campaignReferrer(id)`. Customer IDs and display names are never logged, and `toString()` leaves them out.
- **Added:** `UpdateReferralCodeParams` sends only the fields you set; `validFrom(null)`, `validUntil(null)`, `maxUses(null)` and `label(null)` send null and clear them.
- **Added:** typed models `ReferralCode`, `ReferralCodeOwnerInfo`, `ReferralCodeCreator`, `ReferralCodeStats`, `ReferralCodeRevenue` (minor units), `ReferralCodePage`, `ReferralCodeCheck` and `ReferralCodeSuggestion`. A code in use is `ConflictException` `code_taken`, with three free codes in `getRaw().get("suggestions")`.

### Rich push from your own server

- **Added:** `message.getPush().getRich()` (`RichPush`): the rich push design of a push your server sends, with the values your server filled for it; `null` for a plain push. `RichPush.data(message)` gives the add-on's data fields, the APNs keys and the collapse ID (a `RichPushData`) for your send function. A plain push is unchanged.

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
- **Added:** `clikgate.installations().getUninstallTracking(appId)` (`UninstallTrackingStatus`) and `updateUninstallTracking(appId, UpdateUninstallTrackingParams.builder()…build())` (`enabled`, `serverReports`, `serverCheckRequests`, and `clikgatePush` `on`, `off` or `follow_keys` (`UpdateUninstallTrackingParams.CLIKGATE_PUSH_…`); only the settings you set change; returns the stored `UninstallTrackingSettings`). No setting, or another `clikgatePush`, is `invalid_argument` before anything is sent.
- **Added:** an install's `uninstall_source` can also be `clikgate_message_push` (an "unregistered" answer to a flow push Clikgate sent for you).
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

- **Changed:** a website visit without consent never gets credit for a sale, so the `_cg_<param>` cookie is read (`fromRequest`, `context`) and written (`ClikgateFilter`) only when the visitor allowed attribution or doesn't need to. Without a consent argument, the cookie is used when the web script marked it (`_cg_ok=1`), or when the visitor's country (`CF-IPCountry`, `CloudFront-Viewer-Country`, `X-Vercel-IP-Country`) is unknown or outside the EEA, the UK and Switzerland. Visitors elsewhere, and servers behind no CDN country header, work as before. A click ID in the query string or the `Clikgate-Click-Id` header is not affected.
- **Added:** overloads with a trailing `@Nullable Boolean consent`: `fromRequest(url, header, consent)`, `context(url, header, consent)` (function or map of headers), and `persist(addHeader, clickId, options, consent)`, which returns false and writes nothing for `false`, and also writes `_cg_ok=1` for `true`. Existing methods keep their signatures.
- **Added:** `ClickIds.cookieAllowed(header, consent)`, `ClickIds.edgeCountry(header)`, `consentMarkerHeader(options)`, and the constants `ClickIds.CONSENT_COOKIE` and `ClickIds.CONSENT_COUNTRIES`.
- **Added:** `ClikgateFilter.consent(Predicate<HttpServletRequest>)` and `consent(boolean)` (and the `consent` init parameter) in both Servlet filters, and `ClikgateFilter.context(client, request, consent)`. Without consent the filter neither reads nor writes the cookie; a click ID in the query string or the header is still exposed.
- **Changed:** the `/cg/keep` route sets `_cg_ok=1` next to the click-ID cookie and `_cg_kept=s` when the body says `"attribution": "allowed"` (the current web script sends it when the visitor allowed attribution or doesn't need to). A web script from before this change sends no statement: consent is then unknown, and the edge rule decides on the request (the `_cg_ok=1` cookie, else the visitor's country): outside the EEA, the UK and Switzerland it keeps the click ID exactly as before (no `_cg_ok`); inside them it answers `400` and sets nothing. Any other value gets `400`.

### Customers and segments

- **Added:** `clikgate.customers()`, the Customer Trail by your own customer ID: `get(customerId)`, `list(ListCustomersParams)` and `listPage(…)` (typed `CustomerFilters`, a saved view, sort, paging), `timeline(customerId, CustomerTimelineParams)`, `setAttributes(customerId, attributes)`, `delete(customerId)` and `getDeletion(deletionId)`. Customer IDs are always sent in the request body, never in a URL, and the SDK never logs them or puts them in its own error messages.
- **Added:** `setAttributes` takes up to 50 attributes per customer; a null value removes one and is sent as null. The API refuses values that look like an email address, a phone number, a BVN or NIN, a card or bank account number, and names such as `name`, `email` or `phone` (`attribute_not_allowed`).
- **Added:** `clikgate.segments()`: `list()`, `get(id)`, `create(CreateSegmentParams)`, `update(id, UpdateSegmentParams)`, `delete(id)`, `members(id)` and `membersPage(id, limit, startingAfter)`, and `summary(id)`.
- **Added:** typed models `Customer`, `CustomerPage`, `CustomerTimeline`, `TimelineEntry`, `CustomerDeletion`, `Segment`, `SegmentList`, `SegmentMember`, `SegmentMemberPage`, `SegmentSummary`, `CustomerStatusChange` and `SegmentMembership`.
- **Added:** webhook events `customer.status_changed`, `segment.entered` and `segment.left`: `event.asCustomerStatusChange()` and `event.asSegmentMembership()`, and `EventType.CUSTOMER_STATUS_CHANGED`, `SEGMENT_ENTERED`, `SEGMENT_LEFT`. `EventType` also lists the in-app message events `INAPP_MESSAGE_PUBLISHED`, `INAPP_MESSAGE_PAUSED` and `INAPP_MESSAGE_ENDED`.
- **Changed:** the generated `com.clikgate.api` classes are regenerated from the current API: they gain the Customer Trail, segments, in-app messages and message signing operations.

### Message signing

Your own server signs every in-app message before it can be published; your app shows only messages that carry a signature from your keys. This SDK carries the signing core (`com.clikgate.signing`) and passes every file of the shared signing vectors.

- **Added:** signing turns on by itself when `CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY` and `CLIKGATE_SIGNING_TEST_KEY` are set: the client signs over an outgoing connection with its own API key, on a daemon thread that never keeps the JVM alive, and each request is signed once with several servers running. Without keys nothing changes.
- **Added:** `Clikgate.builder().signing(s -> …)`: `key`, `backupKey`, `testKey` (secret keys, key vault references `gcp-kms://`, `aws-kms://`, `azure-kv://`, or your own `SigningKey`), `rules` (the settings file's path, a map, or `SigningRules`), `requestKey`, `allowedIps`, `trustedProxies`, `approve`, `onDecision` and `enabled(false)`. Keys in code win over the environment.
- **Added:** `clikgate.signing()`: `handler()` (the signing route; without keys it answers `503 signing_off`), `approvalsHandler()` (the review page of approval links), `revoke(SigningKeyRole.LIVE)` and `submitRevocation(notice)`, `status()` and `isOn()`.
- **Added:** a preview is asked for without an end: the signer writes it, half an hour from when it signs, and the answer carries the signed text (`signed_documents`). `limits.max_start_days` (30) bounds how long before its start a message is signed (`start_too_far`).
- **Added:** an https deep link is an app link: the app opens the page its path names, so its path follows the app path rules and its host must be one of `web.domains` (or a link domain of yours, for a listed page).
- **Added:** the text rules read every text with the fixed folding table and character tables of the signing vectors (`fold.json`, `data.json`), never the JVM's own Unicode data, so every SDK gives the same answer for the same text.
- **Added:** `ClikgateSigningServlet` in `clikgate-servlet-jakarta` and `clikgate-servlet-javax`.
- **Added:** one start-up line per process at INFO (`signing_on`) with the key IDs, never a key; `ClikgateLogger.info(code, message)`, which by default goes to `warn` so a logger that only shows warnings still shows it.
- **Added:** `ServerSdkConfig.getOrganizationId()`.
- **Note:** ECDSA P-256 keys work on every Java version. Ed25519 keys use the JDK on Java 15 and later; on Java 8 to 14 they need Bouncy Castle (`org.bouncycastle:bcprov-jdk18on`, an optional dependency) on the classpath, and without it `build()` fails with `signing_unavailable`.

### The default referral programme, programme archive and restore, one new user one programme

- **Added:** `referrals().getOrCreateDefaultReferrer(GetOrCreateReferrerParams)` gets or creates the referrer in your organisation's default programme without its ID (`POST /v1/referral-programs/default/referrers`). Every organisation has a default programme in Live and one in Test, covering the website and every app. With `.appId(...)`, that app's own default programme is used when it has one, and the referrer's link opens that app.
- **Added:** `GetOrCreateReferrerParams.Builder.appId(...)`, also for `getOrCreateReferrer` (the app the referrer's link opens; one of the programme's apps).
- **Added:** `referrals().archiveProgram(programId)` (the API's `DELETE`: a programme is never deleted), `restoreProgram` (back paused), `pauseProgram`, `resumeProgram`, `makeDefaultProgram(programId)` and `makeDefaultProgram(programId, appId)`, each returning the new model `ReferralProgram` (`isDefault()`, `getDefaultForAppId()`, `isLocked()`, `getArchivedAt()`, `getQualification()` that is null while not set, `getReward()`).
- **Added:** `Referral.getWinningReferralId()` / `getWinningProgramId()` for status `already_referred`: a new user is credited in the first programme whose link or code they used, and a later attempt elsewhere earns nothing.
- **Added:** the `referral.already_referred` webhook: `EventType.REFERRAL_ALREADY_REFERRED` and `event.asAlreadyReferred()` → `ReferralAlreadyReferred` (the attempt's IDs and the referral and programme that got the credit). An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically.
- **Added:** the new error codes `program_paused`, `program_archived`, `no_destination`, `default_program`, `default_program_apps`, `qualification_not_set` (all `ConflictException`), `owner_or_admin_required` (`PermissionException`) and `unknown_app` (`InvalidRequestException`) are documented.
- **Changed:** the generated `api()` layer is regenerated from the current public API, which adds the operations behind the methods above.
- **Changed:** the Java SDK, the Servlet filters and the starter move to 2.2.0, with the Node, Python and PHP SDKs.

### Your customer ID on confirmed payments

- **Added:** `PaymentConfirmParams.Builder.customerId(...)` and `PaymentHelperOptions.Builder.customerId(...)`: your customer ID, so repeat payments from the same customer are recognised and their first payment is counted once (sent as `customer_id`, 1-128 characters; refused in private mode).

## [2.1.0] - 2026-11-21

### A typed surface for referrals, webhooks, privacy, people, installs and codes

Purely additive: nothing is removed or renamed, and nothing changes on the wire. Every new method returns an immutable model with getters (no `Map` results, no casts) and goes through the same retries, idempotency keys, errors and logging as the rest of the SDK. Customer-owned data stays a map (link `metadata` and `deep_link_data`, referrer `attributes`).

- **Added:** `clikgate.referrals()`: `getOrCreateReferrer(programId, GetOrCreateReferrerParams)` and the short form `getOrCreateReferrer(programId, customerId)` → `Referrer` (`isCreated()` is true when the API answered `201`), `getReferrer`, `findReferrer(programId, FindReferrerParams.byCustomerId(…) | byCode(…))` → `Referrer` or `null` on `404`, `get` → `Referral`, `list(ListReferralsParams)` (lazy `Iterable<Referral>`) and `listPage` → `Page<Referral>`, `qualify` / `disqualify(referralId, reason)`, `completeStep(referralId, CompleteStepParams)` (`goal` and `occurredAt` are required, as the API needs both), `importReferrers(programId, List<ReferrerImport>)` → `List<Job>` (batches of 1,000, one request and job each), `blockReferrer`, `unblockReferrer`, `updateReferrer(referrerId, UpdateReferrerParams)`.
- **Added:** models `Referrer` (`getCustomerId()` reads `customer_user_id`, `getStats()` → `ReferrerStats`, `getAttributes()`), `Referral` (`getProgram()`, `getReferrer()`, `getReferee()`, `getStepsCompleted()`, `getLinkId()`, `getReward()` → `RewardInfo`), `RewardInfo.Side` (`getAmountMinor()` and `getAmount()`, an exact `BigDecimal` in normal units using the currency's ISO 4217 decimals), `Job` (`getResults()` → `Job.Result`) and the generic `Page<T>`. Timestamps are `Instant`.
- **Added:** typed webhook accessors on `WebhookEvent`: `asReferral()`, `asReferrer()`, `asGoalEvent()`, `asInstall()`, `asPayment()` (→ `PaymentReport`) and `asConversion()`. Each is `@Nullable` and returns null when the event belongs to another family or `data.object` isn't an object, as in the other Clikgate SDKs. Also `getApiVersion()`, `getCreatedAt()` and `getOrganizationId()`.
- **Added:** `EventType`: a `String` constant for every webhook event type (`EventType.REFERRAL_QUALIFIED`, …) and `EventType.ALL`, so they work with `equals` and in a `switch`.
- **Added:** `clikgate.privacy()`: `createRequest(CreatePrivacyRequestParams)` and `getRequest(id)` → `PrivacyRequest` (`getExportResult()`, `getErasedCounts()`).
- **Added:** `LinkCreateParams` and `LinkUpdateParams` builders with a method per API field (`extra(field, value)` for newer ones; a null in `LinkUpdateParams` clears the field), next to the existing `Map` overloads. `Link` gains a getter for every field of the API's link. New `links().archive(id)`, `getByReference(externalReference)`, `pause(id)` and `resume(id)`, each → `Link`.
- **Added:** `clikgate.people()`: `get(personId)` → `Person`, `search(q)` (lazy) and `searchPage(q, cursor, limit)` → `Page<PersonSummary>`, `setLabel(personId, label)` → `Person`. `clikgate.installs()`: `getByCustomer(customerId[, appId])` and `getByInstallation(installationId[, appId])` → `Install`. `clikgate.codes()`: `redeem(RedeemCodeParams)` → `CodeRedemption` (`externalId`, `code`, `channel`, and the optional `appId`, `occurredAt`, `metadata`, `subject(type, id)`, `agentId`, `location(country, region, city, storeId)`).
- **Added:** `WebhookEvent.asDeviceChange()` → `@Nullable DeviceChange` (`person.device_changed` only, else null: `getDeviceChangeId()`, `getPersonId()`, `getCustomerId()`, `getAppId()`, `getKind()`, `getFrom()` / `getTo()` with platform and device model, `getFromLastSeenAt()`, `getToFirstOpenAt()`, `getGapDays()`). `Referral.getHistory()` and `getFraudFlags()`; every `Job.Result` key; `PrivacyRequest.ExportResult.getInstalls()` / `getGoalNameEvents()`; goal webhook fields on `GoalEvent` (`getReceivedAs()`, `getIsFirstCustomer()`, `getClickedAt()`, `getPersonId()`, `isBackfilled()`).
- **Added:** `GoalEvent.getLinkId()` and `getCampaignId()` (`link.id` / `campaign.id` in goal webhooks, `attributed_to` in API answers). `GetOrCreateReferrerParams.Builder.code(…)`, `UpdateReferrerParams.Builder.externalCode(…)` and `leaderboardOptOut(…)`, `ListReferralsParams.Builder.reason(…)`, `ReferrerStats.getRefereeUninstallRate7d()`.
- **Added:** `Conversion.getExternalId()`, `getAmountMinor()`, `getAmount()`, `getCurrency()`, `getClickId()`, `getGoal()`.
- **Fixed:** `IdentifyUserParams.Builder.installation(Installation)` follows the same rules as the raw header: an explicit `appId` or `installationId` wins whatever the call order, and a later `appId(null)` no longer clears the installation's app.
- **Added (starter):** every new resource is on the `Clikgate` bean.
- **Docs:** an end-to-end section that uses only typed methods: identity token, the installation header, goals, payments, a webhook with `asReferral()` and `EventType`, and `getOrCreateReferrer`.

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

- **Added:** `IdentityTokens.create(customerId, appId, Instant customerSince)`, `create(customerId, secret, issuedAtSeconds, customerSinceSeconds)` and `clikgate.createIdentityToken(customerId, appId, Instant)`: version 2 tokens, `signature.issuedAt.customerSince`, so Clikgate can tell a customer from before you added Clikgate from a new one (referrals, new customers). Account dates before 1990 or after the issue time are a local `invalid_argument` (param `customer_since`). Tested against the shared version 2 vectors.
- **Added:** `IdentifyUserParams.Builder.customerSince(Instant | LocalDate)` and `customerSinceReplace(boolean)`; `PersonIdentified.getCustomerSinceIgnored()` and `getCustomerIdWarning()`.
- **Added:** `clikgate.knownCustomers().importCustomers(List<KnownCustomer>)` → `KnownCustomersImportResult` (batches of 10,000, counts summed; refused rows counted by reason, never returned) and `knownCustomers().remove(customerId)`.
- **Added:** `CustomerIds.canonical()` and `CustomerIds.warning()`: the canonical customer ID (NFC, trimmed) and why an ID looks like an email, phone number or national ID, against the shared vectors.
- Refused in private mode: the guard refuses `customer_since`, and known customers raise a conflict with code `private_mode_conflict` before any request. Customer IDs and dates are never logged. Guide: https://clikgate.com/docs/identify-users.

## [2.0.0] - unreleased

### Breaking: track() removed in favour of goal()

- **Removed:** `track()` and app events are gone from Clikgate in favour of one method, `goal()`, for anything that happens in an app, website or server. A name that isn't set up as a goal yet still arrives (status `received`) and shows in the dashboard under "Seen from your app and website", ready to be counted. In this SDK that removes the generated app events resource (details under "Identity tokens, one goal() method" below): send `goal()` instead.

### Strict goal names
- With the organisation's "Allow unknown goal names" off, the API refuses a goal name that isn't set up with `422 unknown_goal`, and an archived goal with `422 goal_archived`. Both are `InvalidRequestError` (`getCode()` is the reason) and final: never retried, never re-queued; background `goal()` passes them to `onError` as dropped. The SDK never checks names itself and never remembers the refusal.
- A `422` answered with the refusal body `{"status": "refused", "reason": ...}` (no error envelope) now maps to that reason instead of `http_422`; the body is the error's raw object.
- With debug logging on (SLF4J debug or java.util.logging `FINE`; `ClikgateLogger` gains a `debug(code, message)` default method that does nothing), each refusal logs "Goal `{name}` isn't set up in Clikgate" with the goal name only.

### Identity tokens, one goal() method

- **Added:** `IdentityTokens.create(customerId)`, `IdentityTokens.create(customerId, appId)` and `IdentityTokens.create(customerId, secret, issuedAtSeconds)` (no API key needed), and `clikgate.createIdentityToken(customerId)` / `createIdentityToken(customerId, appId)`: `base64url_nopad(HMAC_SHA256(secret, customerId + "." + issuedAt)) + "." + issuedAt`, the signer Clikgate verifies with, with no network call. The secret comes from (with `appId`) that app's entry in the builder's `identitySecrets(...)` / `CLIKGATE_IDENTITY_SECRETS` (a JSON object), else `identitySecret(...)` / `CLIKGATE_IDENTITY_SECRET`. Errors: `ConfigurationException` (`missing_identity_secret`, `invalid_identity_secrets`), `InvalidRequestException` (`invalid_customer_id`: 1-255 code points; never echoed), and the new `ClikgateServerOnlyException` (`server_only`) when `android.os.Build` loads (an Android app). Tested against the shared vectors in `server/conformance/vectors/identity-token-vectors.json`. Guide: https://clikgate.com/docs/identify-users.
- **Docs:** `identifyUser()` documents path B (no secret or token): your server calls it with `appId`, `installationId`, `customerId` and optionally `label` from the installation ID the app sends at sign-in and at every signed-in app open, and skips the call when there is none.
- **Added:** `GoalStatus.RECEIVED` `received`: `goal()` / `goals.send` with a name that isn't ticked as a goal yet (or an archived goal) answers `200` with `status: "received"` and `reason` `not_counted_yet` (or `goal_archived`). It is a result, like `waiting` and `refused`: never an error and never retried.
- **Removed (generated API):** the app events resource (`clikgate.api().appEvents()` and `AppEventsApi`): List App Events (`GET /v1/app-events`), Report App Events (`POST /v1/apps/{app_id}/events`) and the Event rules operations (`/v1/apps/{app_id}/event-rules`). Clikgate has one method for anything that happens in an app, website or server, `goal()`; names not ticked as goals yet show in the dashboard's "Seen from your app and website". No released version ever had them (the generator drops them through `server/codegen/removed.mjs` until the backend's public document no longer lists them).

### Hashed email and phone for ad networks

- **Added:** `HashForAds.hash(String email, String phone)` returning `HashedIdentifiers` (`getHashedEmail()`, `getHashedPhoneE164()`, `getHashedPhoneDigits()`; null for an input not given). Pure and offline: the email is trimmed and lowercased and must contain `@`; the phone must start with `+` or `00` and have 7-15 digits after it. Otherwise `InvalidRequestException` `invalid_argument` (param `email` or `phone`), never echoing the input.
- **Added:** `Goal.Builder.hashedEmail()`, `hashedPhoneE164()`, `hashedPhoneDigits()` and `hashed(HashedIdentifiers)` (wire `hashed_email`, `hashed_phone_e164`, `hashed_phone_digits`) for `goal()`, `goals().send()` and batch events. A value that isn't 64 lowercase hex characters is refused locally (`invalid_hashed_identifier`, param = the wire field); `conversions().create()` checks the same fields in its params. The private-mode guard allows the three fields on goals and conversions. In private mode, hash on your own server: Clikgate never hashes for you there.
- Conformance op `hash_for_ads`.

### Keeping the click ID

- **Added:** the `/cg/keep` route for the web script's `data-server-endpoint="/cg/keep"`. Safari, and every browser on iPhone, keeps a click ID saved by a script for up to 7 days (sometimes less); when your server saves it, it lasts as long as you choose, up to the browser's limit. Core: `clikgate.clickIds().keepRoute(CookieOptions)` returns a `KeepRoute` whose `respond(method, header, body)` gives a `KeepRoute.Response` (status and headers). Servlet: `ClikgateKeepServlet` in `clikgate-servlet-jakarta` and `clikgate-servlet-javax`. Spring Boot starter: `ClikgateKeepController` for `POST /cg/keep`, only with `clikgate.keep-route.enabled=true` (default false; also `clikgate.keep-route.path`, `clikgate.keep-route.secure`); with Spring Security, exclude the path from CSRF. Same-origin `POST` only (`Sec-Fetch-Site`, else `Origin` = host), a JSON body of at most 1 KB with matching `click_id` and `page_click_id`, `204` with `Cache-Control: no-store, private`; 400/403/405 otherwise; never a redirect, never echoed or logged. `days` must be a whole number from 1 to 400 (`invalid_argument`).
- **Added:** `clikgate.clickIds().context(url, header)` (and `ClikgateFilter.context(clikgate, request)`) returning `ClickContext`: the click ID, `getKeptBy()` (`server_cookie`, `script_cookie`, `form` or null), `getBrowserEngine()` and `getPlatform()`, parsed from the `User-Agent` in the SDK (the User-Agent is never sent). Also `ClickIds.browserEngine(ua)` and `ClickIds.platform(ua)`.
- **Added:** `Goal.Builder.keptBy()`, `browserEngine()`, `platform()` and `context(ClickContext)` (wire `kept_by`, `browser_engine`, `platform`), checked against their values locally (`invalid_argument`) and allowed by the private-mode guard.
- **Changed:** `persist()` (and the Servlet filters and the starter's filter) also adds the marker cookie `_cg_kept=s` after the click-ID cookie, with the same `Path`, `Max-Age`, `Domain`, `SameSite` and `Secure`, so the web script reports `kept_by: server_cookie`. New `markerHeader()`.
- Conformance ops `click_ids.keep` and `click_ids.context`.

### identifyUser, goal labels, App banners

- **Added:** `clikgate.identifyUser(IdentifyUserParams.builder()….build())` returning `PersonIdentified` → `POST /v1/people/identify`: at least one reference (a click, an app installation or a customer ID; with a click or installation the customer ID links it). Always verified, so it also satisfies a referral program's `require_identity_token`. Local `invalid_request` without a reference or with half an installation. In private mode the guard refuses the customer ID; `label` passes (the API needs "Allow labels in private mode", else `422 labels_off_in_private_mode`).
- **Added:** goals take `label` (the person's label, 1-80 characters; Growth and up), allowed by the private-mode guard.
- **Removed (generated API):** the app server-identify operation (`POST /v1/apps/{app_id}/identify`); use `identifyUser`. The Journeys API is now the App banners API (`AppBannersApi`, `app_banner_id`, `AppBanner*` types, type `full_screen`, webhooks `app_banner.published` / `app_banner.paused`); IDs keep the `jrn_` prefix.
- **Regenerated** from the current public OpenAPI (523 operations), including the share events, QR, referral map, single sign-on, people, customer cost).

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
- **Private mode allows `consent`** (the four-purpose consent object) on goals, batch items and conversions, as the API does; it was refused locally before. Payment confirmations also allow the API's structural `refund_id` and `source_plugin` (through `extra`).
- `Conversion.isGoalEvent()` / `asGoalEvent()` / `getObject()`: on a Payment goal `conversions().create` answers with the goal event. `Provider`, `GoalKind` and `GoalStatus` values in params maps are sent as their wire strings. A server Payment goal needs `provider` and `reference` (`422 payment_goal_needs_confirmation` with `missing`; no default provider).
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
