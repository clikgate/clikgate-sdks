# Changelog: @clikgate/node

All notable changes to this package. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package uses [semantic versioning](https://semver.org/). Deprecations are announced at least 6 months ahead, and Node versions are dropped only after their end of life.


## [Unreleased]

### Creator programme decisions and rewards

- **Added:** `creatorProgramme.getDecisionSettings`, `updateDecisionSettings`, `getMilestones`, `updateMilestones`, `getLinkedUser` and `listStatementAdjustments`, with the models `CreatorDecisionSettings`, `CreatorMilestoneSetting`, `CreatorMilestoneList`, `CreatorMilestoneReward` and `CreatorStatementAdjustmentList`.
- **Added:** `clikgate.creatorProgramme`: `approve`, `reject`, `hold` and `reverse` an earning; `markDelivered`, `markDeliveryFailed`, `retryDelivery` and `markGiven` for in-app rewards; `linkUser` and `unlinkUser` (your own user ID for a creator); `addStatementAdjustment`; `createTestReward` (test keys); and the reads `listEarnings` / `listEarningsPage`, `listCreators` / `listCreatorsPage`, `getCreator` and `addCreator` (with `externalUserId`). External user IDs, emails and notes are never logged.
- **Added:** `RejectReason` and `DeliveryFailReason` (plain string constants), the models `CreatorEarning`, `Creator`, `CreatorUserLink`, `CreatorStatementAdjustment`, `CreatorReward`, `CreatorCommission`, `CreatorMilestone` and their pages.
- **Added:** `event.asCreatorReward()`, `asCreatorCommission()`, `asCreator()`, `asCreatorUserLink()` and `asCreatorMilestone()`, and the `EventType` constants `PartnerEarningDecisionNeeded`, `PartnerEarningHoldExtended`, `PartnerEarningRejected`, `PartnerRewardDeliveryRequested`, `PartnerRewardDeliveryFailed`, `PartnerRewardDeliveryOverdue`, `PartnerUserLinked`, `PartnerUserUnlinked` and `PartnerMilestoneReached`.
- **Added:** `KnownErrorCode` gains `creator_rewards_automation_unavailable`, `live_mode_required`, `hold_extension_limit`, `test_mode_required`, `clikgate_checks_flagged`, `earning_not_decidable`, `earning_approved_use_reverse`, `earning_not_approved_use_reject`, `earning_not_approved` and `settled_use_adjustment`.

## [2.9.0] - 2027-01-01

### Custom referral codes

- **Added:** `clikgate.referralCodes`: `create`, `list` (auto-paging) and `listPage`, `get`, `update`, `disable`, `enable`, `check` and `suggest`. Make a code by hand in a referral programme for a person (by your customer ID, sent as `customer_user_id`), an existing referrer, a partner or a campaign, with your own code or a generated one, optional dates (`Date` or RFC 3339), a use limit, platforms, countries and a label. `update` sends only the fields given, and `null` clears `validFrom`, `validUntil`, `maxUses` and `label`. Customer IDs and owner display names are never logged.
- **Added:** typed models `ReferralCode`, `ReferralCodeOwnerInfo`, `ReferralCodeCreator`, `ReferralCodeStats`, `ReferralCodeRevenue`, `ReferralCodePage`, `ReferralCodeCheck` and `ReferralCodeSuggestion`, and the option types `ReferralCodeOwner`, `ReferralCodeCreateParams`, `ReferralCodeUpdateParams` and `ReferralCodeListParams`.
- **Added:** `KnownErrorCode` gains `custom_referral_codes_unavailable`, `code_or_generate`, `invalid_owner`, `invalid_validity`, `invalid_platforms`, `invalid_countries`, `invalid_update`, `owner_code_limit`, `code_locked`, `partner_in_other_program`, `program_code_read_only` and `daily_code_limit`.

### Rich push from your own server

- **Added:** `message.push.rich` (`RichPush`): the rich push design of a push your server sends, with the values your server filled for it; `null` for a plain push. `richPushData(message)` gives the add-on's data fields, the APNs keys and the collapse ID for a send function of your own.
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

- **Added:** `clikgate.api.inAppMessages.fetchInAppMessageWithdrawal(messageId)` (`MessageWithdrawalResponse`): whether an ended or archived message's withdrawal notice is signed. `state` is `none`, `waiting_for_signature`, `waiting_for_approval`, `signed`, `refused` or `signer_needs_update`; a value this release doesn't list is kept as sent.
- **Added:** ending or archiving a message that running flows still use answers `409 inapp_message_used_in_flows` (a conflict error; the flows are in the error's raw body under `flows`). `endInAppMessage` and `archiveInAppMessage` take `{ confirm_used_in_flows: true }` as a third argument, after the options, so existing calls are unchanged. Ending and archiving are permanent on phones once the withdrawal notice is signed; pausing is the one that can be undone.
- **Added:** a message's own limit above the organisation's is `422 limit_above_organisation` on create and update.
- **Added:** `clikgate.api.inbound`: `rotateInboundEndpointToken(endpointId)`, `setInboundSigningSecret(endpointId)` and `removeInboundSigningSecret(endpointId)`.
- **Added:** require attestation for an app with `clikgate.api.apps.updateSdkSettings(appId, { attestation: { require: true } })`: the API merges it into the app's other attestation settings.
- **Added:** generated types for goal trust (`goal_trust`, `goal_source`) on earnings and the customer trail, and for the app that sent a link open (`open_source_kind`). Values a release doesn't list are kept as sent.

### Hardening

- **Changed:** an idempotency key of your own must be 1 to 255 visible ASCII characters, with no space or line break. Any other key is refused with `invalid_argument` (param `idempotency_key`) before a request is sent. Keys the SDK makes itself already fit.
- **Changed:** an ID passed to a method can't be `.` or `..`: it is refused with `invalid_argument` before a request is sent, because an HTTP client or a proxy would resolve it to another endpoint.
- **Changed:** `console.log`, `util.inspect` and `JSON.stringify` of a client show its mode only. The API key and the identity secrets are in private fields, so no inspection, JSON or spread of the client reaches them.
- **Docs:** put `cg_click_id` in the payment gateway's metadata when you start each payment, so the gateway's own confirmation names the click and a report from a website or an app can't claim someone else's payment. The end-to-end samples do this.

## [2.7.0] - 2026-12-21

### Website visits from AI assistants

- **Added:** `clikgate.api`: the click sources report has `ai_website_visits` (`AiWebsiteVisitsResponse`): how many visits your website had from AI assistants such as ChatGPT, Gemini and Perplexity, in all and for each assistant (`visits`, `confirmed` by the referrer, `tagged` by the link tag). `counted` is false when no website visit was counted in the period, so nothing was measured. These visits come from the web script and are never added to link clicks. The field is empty when the report is filtered by link, campaign or post.

## [2.6.0] - 2026-12-21

### Messages your server sends

- **Added:** `clikgate.messages`: a flow's email and SMS steps ask your own server to send; its push step can too, when you don't want Clikgate to hold your push keys. `setVariables([{ name, description? }])`, `onValues(fn)`, `onContact(fn)` and `onSend(channel, fn)` set your functions; `connect()` asks Clikgate for messages over an outgoing connection, with no route and no open port; `handler({ secret? })` is the webhook route for serverless backends (a Fetch handler, with `.express` and `.node`), and `handleEvent(event)` answers an event you verified yourself. Your variables are filled and your contacts are found on your server: addresses, phone numbers, names and values never go to Clikgate, and the SDK never logs them. Needs an API key with the scope `messages:send`.
- **Added:** `outcome`: what a send function returns: `outcome.accepted()`, `outcome.skipped(code)`, `outcome.failed(code)` or `outcome.retry(code, seconds?)`. Nothing returned is `accepted`; a function that returns `false`, throws or passes `sendTimeout` is `failed`, never sent again.
- **Added:** `messages.fill(content, values, { format, variables?, style? })`: fills variables in one pass, escaping them for `html`. Throws the new `MissingVariablesError` (`names`). A value that holds a link (a bare domain or IPv4 address too), or makes one together with another value or the text next to it, counts as missing. So does one in HTML that isn't in the text or in a quoted `alt` or `title`.
- **Added:** `messages.optOut(customerId, channel, { at? })`, `optIn(…)`, `reportOptOuts(items)`, `getOptOuts(customerId)` and `reportDelivery(items)`; `declare()`, `start(id, leaseId, attemptId?)` and `result(id, leaseId, outcome, attemptId?)` for applications that do a part themselves. Each `start` and `result` says which attempt it is (`start()` returns its `attempt_id`), so a delivery that reaches two of your processes is sent once. An opt-out always has the time you called, so a late retry never undoes a newer choice.
- **Added:** with message signing on, the server also tells Clikgate the domains of its signing settings (`web.domains`, `web.link_domains`), so a message with a link it would refuse can't be published.
- **Added:** `@clikgate/node/connectors`: ready-made send functions for `onSend`: `sendgrid`, `brevo`, `ses` and `smtp` (email), `termii`, `infobip`, `africasTalking` and `twilio` (SMS), `fcm` and `apns` (push, when Clikgate holds no push keys). They use your own account at the provider, and need no provider library.
- **Added:** the client option `messages` (`variableStyle`, `valuesTimeout`, `sendTimeout`, `concurrency`).
- **Added:** `KnownErrorCode` gains `missing_variable`, `messages_no_sender`, `invalid_channel`, `invalid_code` and `flows_sending_off`.
- **Added:** the `send_request.failed` webhook: `event.asSendRequestFailure()` (`SendRequestFailure`: the message's ID, its channel, flow and step, and `code`, why it wasn't sent) and its member of `event.typed()`; null for any other event. The event types `EventType.SendRequestCreated` and `EventType.SendRequestFailed`; `send_request.created` goes to the messages route or `handleEvent`.
- **Added:** `clikgate.api`: the API's methods for sending messages, and the query parameter `version_id` on a flow's breakdown, A/B tests, A/B test breakdown and export.
- **Changed:** `close()` also waits, within its timeout, for the messages your server is sending. Message signing behaves as before.

### One version of a flow in every report

- **Added:** `flows.abTests`, `breakdown` and `export` take `versionId`, and `flows.abTestBreakdown` takes `{ versionId }` after the request options: the numbers of one version of a flow. Left out, a report covers every version, and existing calls work as before.

### Retention and revenue reports

- **Added:** `clikgate.api.analytics`: `payingRetention` (how many new paying customers pay again in later months), `revenueSoFar` (revenue so far by join date) and `compareSources` (sources side by side).
- **Added:** `retention` takes the filters `platform`, `media_source` and `source_group`, and `uninstalls`; `cohortRevenue` takes `existing_users`. Uninstall rows carry the source group and the uninstalls before a payment.

### Segment sizes

- **Changed:** `Segment.size`, `GroupMembersChange.size` and a segment summary's sizes, `joined` and `left` are always the exact numbers the API sends, 0 to 9 too, and a segment's sample has up to 10 members at any size. The types are the same.

## [2.5.0] - 2026-12-19

### Push sent by Clikgate

- **Added:** `clikgate.push`: `getSendingStatus(appId)` (`PushSendingStatus`: both switches, the stored keys' `PushCredentialState`, `can_turn_on`, `devices_with_token`, `tokens_delete_at` and the last 7 days' `PushDeliveryCounts`), `updateSending(appId, { clikgateSends })` (only the settings you give are sent; returns the stored `PushSendingSettings`), `setApnsCredentials(appId, { keyId, teamId, topic, p8, environment? })` and `setFcmCredentials(appId, { projectId, serviceAccountJson })` (the service account file's text or the parsed file, sent as given; each returns the stored `PushCredential`, never the key), `listCredentials(appId)` (`PushCredentialList`), `deleteCredentials(appId, provider)` and `testCredentials(appId, { provider, token, validateOnly? })` (`PushTestResult`: Apple's or Firebase's answer to one silent push to your own test device). `PushProvider.Apns` and `PushProvider.Fcm` name the providers; providers and results are plain strings, so a value added later works. An empty `appId`, `provider`, `token`, `keyId`, `teamId`, `topic`, `p8`, `projectId` or `serviceAccountJson`, no setting, or a `clikgateSends` that isn't a boolean is `invalid_argument` before anything is sent. The `.p8` key, the service account and device tokens are never logged or put in the SDK's error messages.
- **Added:** `clikgate.flows.pushResults(flowId, { stepId? })` (`FlowPushResults`: delivered, failed, pending and opened per push step, with `failed_by_reason`).
- **Added:** the `app.push_credentials_invalid` webhook: `event.asPushCredential()` (`PushCredential`, `status` `invalid` with `last_error`; the event's `provider_reason` and `http_status` stay in `event.data`) and its member of `event.typed()`.
- **Added:** `KnownErrorCode` gains `push_credentials_missing`, `validate_only_not_supported`, `invalid_apns_key`, `topic_mismatch` and `invalid_service_account`.

### Uninstalls reported by your server and cart events from your server

- **Added:** `clikgate.installations`: `reportUninstalled(installationId, { appId, observedAt?, provider?, checkRequestId? })`, `reportStillInstalled(…)` and `reportNoPushToken(installationId, { appId, observedAt?, checkRequestId? })` (each sends a batch of one and returns its `PushResultOutcome`), `reportPushResults(items)` (up to 500 items `{ appId, installationId, result, observedAt?, provider?, checkRequestId? }`, returns `PushResults`) and `getCheckRequest(requestId)` (`UninstallCheckRequest` with its `status` and the answers). Your server sends pushes with its own Apple and Firebase credentials and tells Clikgate what they answered: no push key or device token goes to Clikgate, and no method takes one. `observedAt` is a `Date` (sent in UTC) or an RFC 3339 string (sent as given); unset, it is now. No items, an empty `installationId` or `appId` (`invalid_argument`, with `index` for items) and more than 500 items (`too_many_items`) are refused before anything is sent. Installation IDs are never logged or put in the SDK's error messages.
- **Added:** the helpers `installations.pushResultFromApns(status, body?)` and `installations.pushResultFromFcm(error?)` (a named export `installations`, also on `clikgate.installations`) read Apple's and Firebase's answer to one push: `unregistered`, `delivered` or `other` (`PushResult.Unregistered`, `Delivered`, `Other`). Report `unregistered` with `reportUninstalled` and `delivered` with `reportStillInstalled`; never report `other`.
- **Added:** the `installation.uninstall_check_requested` webhook: `event.asUninstallCheckRequest()` (`UninstallCheckRequest`: installation IDs only, never device tokens or customer IDs), its member of `event.typed()`, and `EventType.InstallationUninstallCheckRequested` (110 event types). Answer each installation with the request's `id` as `checkRequestId` before `respond_by`.
- **Added:** `Install.uninstall_source` (`clikgate_push` or `server_report`).
- **Added:** `clikgate.carts.reportEvents({ customerId?, clickId?, consent?, events })`: cart events from your server (`add_to_cart`, `remove_from_cart`, `cart_viewed`, `checkout_started`; items `{ eventId, type, productId?, quantity?, unitAmountMinor?, currency?, occurredAt? }`), returning `CartEventsResult` (`accepted`, `duplicates`, `dropped`, `not_stored`). No events is `invalid_argument` before anything is sent. The customer ID is never logged.
- **Added:** `clikgate.installations.getUninstallTracking(appId)` (`UninstallTrackingStatus`: the switch, each route, whether a webhook endpoint asks for check requests, the last report and request, open requests, the 7-day answer rate and the last 30 days' uninstalls by route) and `updateUninstallTracking(appId, { enabled?, serverReports?, serverCheckRequests?, clikgatePush? })` (`clikgatePush` is `'on'`, `'off'` or `'follow_keys'`: on while the app has push keys; only the settings you give change; returns the stored `UninstallTrackingSettings`). No setting, or another `clikgatePush`, is `invalid_argument` before anything is sent.
- **Added:** `Install.uninstall_source` can also be `clikgate_message_push` (an "unregistered" answer to a flow push Clikgate sent for you).
- **Changed:** the generated `api.*` layer follows the current public API (push results, uninstall check requests and server cart events).

### Closing

- **Fixed:** with message signing on, a script that awaited `clikgate.close()` with nothing else running could end before `close()` did, with exit code 13 and queued goals not sent. `close()` now always finishes, and it still takes no longer than before.

## [2.4.0] - not published separately (included in 2.5.0)

### Flows, website messages, discount code lists and customer imports

- **Added:** `clikgate.flows`: `list` and `listPage` (with the period totals), `get`, `create`, `update`, `archive`, `check`, `publish`, `approve`, `reject`, `pause`, `resume`, `duplicate`, `versions`, `getVersion`, `restoreVersion`, `addPeople`, `addSegment`, `removePeople`, `removeEveryone`, `results`, `performance`, `abTests`, `abTestBreakdown`, `pickAbTestWinner`, `breakdown` and `export` (CSV text). Customer IDs are sent in the request body only and never logged.
- **Added:** `clikgate.websiteMessages`: `list`, `listPage`, `get`, `create`, `update`, `archive`, `versions`, `checks`, `publish`, `approve`, `reject`, `pause`, `end`, `duplicate`, `pickWinner`, `results` and `abBreakdown`. `list` and `listPage` take `q` (messages whose name contains the text). `versions` gives `WebsiteMessageVersionList` and `checks` gives `WebsiteMessageChecks` (problems with `path`, `code`, `message` and `severity`).
- **Added:** `clikgate.discountCodeLists`: `list`, `get`, `create`, `update`, `delete` and `addCodes` (counts and row numbers back, never codes; codes are never logged).
- **Added:** `clikgate.customerImports`: `importRows(rows)` (a `Date` or RFC 3339 string for `customer_since` and `paid_at`), `list` and `get`.
- **Added:** typed models `Flow`, `FlowListItem`, `FlowPage`, `FlowCheck`, `FlowVersion`, `FlowVersionList`, `FlowPeopleResult`, `FlowResults`, `FlowPerformance`, `FlowAbTests`, `AbTestBreakdown`, `FlowBreakdown`, `WebsiteMessage`, `WebsiteMessagePage`, `WebsiteMessageVersionList`, `WebsiteMessageVersion`, `WebsiteMessageChecks`, `WebsiteMessageProblem`, `WebsiteMessageResults`, `WebsiteMessageAbBreakdown`, `DiscountCodeList`, `DiscountCodeListList`, `DiscountCodeUpload`, `CustomerImport`, `CustomerImportList` and their parts. Counts of 1 to 9 people, and numbers withheld so a small group can't be worked out, are `null`, with `hidden` saying why.
- **Added:** webhook events `flow.entered`, `flow.exited`, `flow.converted`, `flow.step_failed` and `flow.action`: `event.asFlowEntry()`, `event.asFlowConversion()`, `event.asFlowStepFailure()` and `event.asFlowAction()` (`FlowEntry`, `FlowConversion`, `FlowStepFailure`, `FlowAction`), members of `event.typed()`, and `EventType.FlowEntered`, `FlowExited`, `FlowConverted`, `FlowStepFailed`, `FlowAction`. `flow.action` is what a flow's "Tell your server" step sends; the SDK never logs its `details` or `customer_id`.
- **Added:** `KnownErrorCode` gains `flows_unavailable`, `website_messages_unavailable`, `publish_not_allowed`, `flow_not_live`, `flow_not_manual`, `flow_not_paused`, `live_flow_limit`, `not_waiting_for_approval`, `people_missing`, `period_invalid`, `period_too_long` and `too_many_codes`.

## [2.3.0] - 2026-12-18

### Customers and segments

- **Added:** `customers.setTags(customerId, { add, remove })` (the customer now has `tags`) and `customers.export({ customerId, filters, viewId, columns })`, which returns the Customer Trail CSV as text.
- **Added:** manual groups: `segments.create({ name, kind: 'manual' })` (no rules), `segments.addMembers(id, customerIds)` and `segments.removeMembers(id, customerIds)`, which return a `GroupMembersChange`. `Segment.kind` is `rules` or `manual`.
- **Added:** `clikgate.questionAnswers`: `list(messageId, …)` and `listPage(messageId, …)`, `lookup(customerId, …)`, `summary(messageId)` and `export(messageId)` (CSV text), with the `QuestionAnswer`, `QuestionAnswerPage`, `QuestionSummary`, `QuestionResult`, `OptionResult` and `AnonymousQuestionResult` types.
- **Added:** `customers.listTags()` (the tags in use, `TagList` of `TagCount`), `filters.tag` on `customers.list`, `listPage` and `export`, and the generated `ExportColumn` enum for `customers.export` columns.
- **Added:** `questionAnswers.lookup(customerId, …)` now walks every page (an auto-paging iterator); `questionAnswers.lookupPage(customerId, { startingAfter, … })` gives one page.
- **Added:** `KnownErrorCode` gains the Customer Trail, segment, tag, export, question-block and cursor codes (`invalid_tag`, `tag_not_allowed`, `no_tags`, `too_many_tags`, `invalid_columns`, `manual_group_rules`, `not_a_manual_group`, `question_blocks_unavailable`, `tap_to_reveal_unavailable`, `invalid_cursor`, and the section 34 codes).
- **Changed:** `SegmentSummary.last_7_days` and `last_30_days`: `joined` and `left` are `null` when 1 to 9.
- **Changed:** the generated `api.*` layer follows the current public API (also `hidden` and `previous_hidden` on the ad platform comparison rows).

## [2.2.0] - 2026-12-18

### Consent before the click-ID cookie

- **Changed:** a website visit without consent never gets credit for a sale, so the SDK uses the `_cg_<param>` cookie only when the visitor allowed attribution or doesn't need to. Without the new `consent` option it follows the edge rule: the cookie is used when the web script marked it with `_cg_ok=1`, or when the visitor's country (from `CF-IPCountry`, `CloudFront-Viewer-Country` or `X-Vercel-IP-Country`) is unknown or outside the EEA, the UK and Switzerland. A visitor in Nigeria, or behind a server that adds no country header, is handled exactly as before. The query parameter and the `Clikgate-Click-Id` header are not affected.
- **Added:** an optional `consent` on `clickIds.fromRequest`, `clickIds.context` and `clickIds.persist`: `true` the cookie may be used (and `persist` also writes `_cg_ok=1`), `false` it is never read or written. `persist` now returns `true` when it wrote the cookie.
- **Added:** a `consent` option on the Express middleware, the Fastify plugin and the Next.js `applyClikgate` / `getClickId`, a boolean or a function of the request. Without consent the add-ons neither read nor write the cookie; a click ID in the query string or the header is still exposed. New helpers `cookieAllowed`, `cookieConsented`, `edgeCountry`, `consentMarkerHeader` and the constants `CONSENT_COOKIE`, `CONSENT_COUNTRIES`.
- **Changed:** with `"attribution": "allowed"` in the body (the web script sends it when the visitor allowed attribution or doesn't need to) the keep route also sets `_cg_ok=1`. A web script from before this change sends no statement: consent is then unknown, and the edge rule decides on the request (the `_cg_ok=1` cookie, else the visitor's country): outside the EEA, the UK and Switzerland it keeps the click ID exactly as before (no `_cg_ok`); inside them it answers `400` and sets nothing. Any other value gets `400`.

### Customers and segments

- **Added:** `clikgate.customers`, the Customer Trail by your own customer ID: `get(customerId)`, `list(params)` and `listPage(params)` (filters, a saved view, sort, paging), `timeline(customerId, { before, limit })`, `setAttributes(customerId, attributes)`, `delete(customerId)` and `getDeletion(deletionId)`. Customer IDs are always sent in the request body, never in a URL, and the SDK never logs them or puts them in its own error messages.
- **Added:** `setAttributes` takes up to 50 attributes per customer; `null` removes one. The API refuses values that look like an email address, a phone number, a BVN or NIN, a card or bank account number, and names such as `name`, `email` or `phone` (`attribute_not_allowed`).
- **Added:** `clikgate.segments`: `list()`, `get(id)`, `create({ name, rules, description })`, `update(id, …)`, `delete(id)`, `members(id)` and `membersPage(id, …)`, and `summary(id)`.
- **Added:** typed models `Customer`, `CustomerPage`, `CustomerTimeline`, `TimelineEntry`, `CustomerDeletion`, `Segment`, `SegmentList`, `SegmentMember`, `SegmentMemberPage`, `SegmentSummary`, and the inputs `CustomerFilters`, `CustomerListParams`, `SegmentCreateParams`, `SegmentUpdateParams`.
- **Added:** webhook events `customer.status_changed`, `segment.entered` and `segment.left`: `event.asCustomerStatusChange()` and `event.asSegmentMembership()`, members of `event.typed()`, and `EventType.CustomerStatusChanged`, `SegmentEntered`, `SegmentLeft`. `EventType` also lists the in-app message events `InappMessagePublished`, `InappMessagePaused` and `InappMessageEnded`.
- **Changed:** `clikgate.api.*` is regenerated from the current API: it gains the Customer Trail, segments, in-app messages and message signing operations.

### Message signing

- **Added:** `clikgate.signing`. Your own server signs every in-app message before it can be published, and your apps show only messages your server signed. Set `CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY` and `CLIKGATE_SIGNING_TEST_KEY` and signing turns on by itself, over an outgoing connection with the client's API key and HTTP transport: no route and no open port. The connection never keeps the process alive; `close()` stops it.
- **Added:** the `signing` option: `key`, `backupKey`, `testKey` (secret keys or `gcp-kms://`, `aws-kms://`, `azure-kv://` key vault references; keys in code win over the environment), `rules` (a settings file or an object; `CLIKGATE_SIGNING_RULES`; else the built-in rules), `requestKey`, `allowedIps`, `trustedProxies`, `approve`, `onDecision`, `enabled`.
- **Added:** `clikgate.signing.handler()`, the signing route for serverless backends: a Fetch handler with `.express` and `.node`. `clikgate.signing.approvals.handler()` serves the review page of approval links.
- **Added:** `clikgate.signing.revoke('live')`, `submitRevocation()`, `status()`, `ready()` and `enabled`. One start-up line says signing is on and which keys (by key ID) and rules are loaded; the default logger shows it.
- **Added:** set-up problems are `ConfigurationError`s from the constructor with the codes `signing_key_invalid`, `signing_key_wrong_slot`, `signing_key_not_listed`, `signing_rules_invalid`, `signing_approval_not_set_up`, `signing_request_key_invalid`, `signing_allowed_ips_invalid` and `signing_vault_unavailable`. No key appears in an error, a log line, `console.log` or `JSON.stringify`.
- The signing code is the `@clikgate/signing` core, built in: no new dependency. Every message signing vector file runs in this package's tests.
- The text rules read a text with fixed tables and never the runtime's Unicode data; a preview is for one paired phone; a signature lets a message show for at most `limits.max_days` days; a link on a Clikgate link domain is signed only as a Clikgate link; a server connected with a test API key never signs a Live message.
- `approve` answers with `request.approve(documentsSha256)` or `request.refuse(documentsSha256)`, given the hash your approval tool stored with the decision; it counts only for those exact documents, and a bare word counts as pending.
- A preview's end is written by the signer when it signs; `limits.max_start_days` bounds how long before its start a message is signed; an https deep link opens the app page its path names. Answers from Clikgate, approval tools and image hosts are read only up to their bound. `approvals.handler({ approver })` takes the person your own sign-in let through.
- `handler()` answers `503 signing_off` while signing is off, and `500 internal_error` for its own faults. `revoke('live')` falls back to the organisation of the API key when neither the argument nor the settings name one.

### The default referral programme, programme archive and restore, one new user one programme

- **Added:** `referrals.getOrCreateDefaultReferrer({ customerId, appId?, displayName?, code?, externalCode? })` gets or creates the referrer in your organisation's default programme without its ID (`POST /v1/referral-programs/default/referrers`). Every organisation has a default programme in Live and one in Test, covering the website and every app. With `appId`, that app's own default programme is used when it has one, and the referrer's link opens that app.
- **Added:** `referrals.getOrCreateReferrer` takes `appId` (the app the referrer's link opens; one of the programme's apps).
- **Added:** `referrals.archiveProgram(programId)` (the API's `DELETE`: a programme is never deleted), `restoreProgram` (back paused), `pauseProgram`, `resumeProgram` and `makeDefaultProgram(programId, { appId? })`, each returning the typed `ReferralProgram` (`is_default`, `default_for_app_id`, `locked`, `archived_at`, `qualification` that is `null` while not set, `reward` with `amount`).
- **Added:** `Referral` gains status `already_referred` and `winning_referral_id` / `winning_program_id`: a new user is credited in the first programme whose link or code they used, and a later attempt elsewhere earns nothing.
- **Added:** the `referral.already_referred` webhook: `EventType.ReferralAlreadyReferred`, `event.asAlreadyReferred()` → `ReferralAlreadyReferred` (the attempt's IDs and the referral and programme that got the credit), and its member of the `TypedWebhookEvent` union. An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically.
- **Added:** `KnownErrorCode` lists `code_taken`, `program_paused`, `program_archived`, `no_destination`, `default_program`, `default_program_apps`, `qualification_not_set`, `owner_or_admin_required` and `unknown_app`. They map to the existing classes (`ConflictError` for the 409s, `PermissionError`, `InvalidRequestError`).
- **Changed:** the generated `api.*` layer is regenerated from the current public API, which adds the operations behind the methods above.

### Your own referral code

- **Added:** `referrals.getOrCreateReferrer(programId, { customerId, displayName?, code?, externalCode? })` takes `code`, sent as `code`: your own exact Clikgate code for a new referrer instead of a generated one. The API needs 3-32 letters, digits, `-` or `_` (else `invalid_code`), unique in your organisation whatever the case; a code in use is a `ConflictError` with code `code_taken`. It applies only when the referrer is created: an existing referrer is returned unchanged. `externalCode` stays an extra code from an older referral system that keeps working alongside the Clikgate code.
- **Added:** `referrals.updateReferrer(referrerId, { externalCode })` replaces that extra code (`null` removes it), as the Java and .NET SDKs already did. The Clikgate `code` can't be changed after creation.

### Your customer ID on confirmed payments

- **Added:** `payments.confirm({ …, customerId })` and the `customerId` option of `fromPaystack` / `fromFlutterwave` / `fromMonnify` / `fromStripe` (and their builders): your customer ID, so repeat payments from the same customer are recognised and their first payment is counted once. Sent as `customer_id` (1-128 characters); refused in private mode.

## [2.1.0] - 2026-11-21

### Typed referrals, webhook events, privacy, people, installs and codes

Additive: nothing is removed or renamed, and nothing changes on the wire.

- **Added:** `identifyUser({ installation })` also takes the parsed `Installation` the framework helpers return (`req.clikgate.installation`, `getInstallation(...)`), not only the raw header string, with the same strict check.
- **Added:** `clikgate.referrals`: `getOrCreateReferrer(programId, { customerId, displayName?, externalCode? })` (`created` is true when the referrer is new), `getReferrer`, `findReferrer(programId, { customerId } | { code })` (`null` when there is none), `get`, `list` (auto-paging) and `listPage`, `qualify`, `disqualify`, `completeStep` (`occurredAt` is required), `importReferrers` (1000 rows per request, one job per request), `blockReferrer`, `unblockReferrer` and `updateReferrer`. Results are typed: `Referrer`, `Referral`, `RewardInfo`, `Job`.
- **Added:** reward sides keep `amount_minor` and gain `amount`, the same value in normal units as a decimal string with the currency's digits (`50000` NGN is `"500.00"`). `minorToAmount()` and `currencyExponent()` are exported.
- **Added:** `customerId` next to `customer_user_id` on referrers and on a referral's `referrer` and `referee`.
- **Added:** verified webhook events have `asReferral()`, `asReferrer()`, `asGoalEvent()`, `asInstall()`, `asPayment()`, `asConversion()` and `asDeviceChange()` (`person.device_changed`) (each `null` for an event of another family) and `typed()`, which gives the event as `TypedWebhookEvent`, a union narrowed by `type`. The accessors are non-enumerable, so `JSON.stringify(event)` and `event.data` are unchanged.
- **Added:** `EventType`, every webhook event type as a string constant (`EventType.ReferralQualified === 'referral.qualified'`).
- **Added:** `clikgate.privacy` (`createRequest`, `getRequest`), `clikgate.people` (`get`, `search` (auto-paging) and `searchPage`, `setLabel`), `clikgate.installs` (`getByCustomer`, `getByInstallation`) and `clikgate.codes.redeem` (with `subject`, `agentId` and `location`), with typed results.
- **Added:** `links.archive`, `links.pause`, `links.resume` and `links.getByReference`. `links.create` and `links.update` take the typed `LinkCreateParams` / `LinkUpdateParams`; plain objects still work. `Link` has every field of the API's link.

## [2.0.3] - unreleased

### Identify users with the installation header

- **Added:** `identifyUser({ installation })` takes the raw `Clikgate-Installation` header your app sends (`<app_id>:<installation_id>`, from the mobile SDK) and fills `appId` and `installationId` from it, so your server never needs to know which Clikgate app ID belongs to which platform. A missing or invalid header is ignored, never sent and never logged. `installationId` given explicitly wins over the header.
- **Changed:** `appId` is optional with `installationId`: Clikgate finds the app. `appId` without `installationId` is still refused locally (`invalid_request`, param `installation_id`). Calls that send both behave as before.
- **Added:** `parseInstallationHeader(value)` → `{ appId, installationId }` or `null` (strict: `app_…`, one colon, a lowercase UUID, at most 128 characters, trimmed; never throws), `installationFromRequest(req)` and `INSTALLATION_HEADER`.
- **Added:** `req.clikgate.installation` from the Express middleware, `request.clikgate.installation` from the Fastify plugin, and `getInstallation(await headers())` from `@clikgate/node/next`.
- **Docs:** when the installation ID is active in several of your apps, the API answers `409 installation_in_several_apps` (a `ConflictError`, param `app_id`): send `appId` too. Call `identifyUser` only after your own sign-in check, with your signed-in user's ID; never read the customer ID from the request.

## [2.0.1] - unreleased

### Existing users

- **Added:** `createIdentityToken(customerId, { customerSince })` (also `clikgate.createIdentityToken`): with an account date (`Date` or Unix seconds) the token is version 2, `signature.issuedAt.customerSince`, so Clikgate can tell a customer from before you added Clikgate from a new one (referrals, new customers). Account dates before 1990 or after the issue time are a local `invalid_argument` (param `customer_since`). Tested against the shared version 2 vectors.
- **Added:** `identifyUser({ customerId, customerSince, customerSinceReplace })`: the account date from your server (`'YYYY-MM-DD'`, an ISO 8601 date-time, a `Date` or Unix seconds). `PersonIdentified` gains `customer_since_ignored` and `customer_id_warning`.
- **Added:** `clikgate.knownCustomers.import(customers)` (batches of 10,000, counts summed; refused rows counted by reason, never returned) and `clikgate.knownCustomers.remove(customerId)`.
- **Added:** `canonicalCustomerId()` and `customerIdWarning()`: the canonical customer ID (NFC, trimmed) and why an ID looks like an email, phone number or national ID, against the shared vectors.
- Refused in private mode: the guard refuses `customer_since`, and known customers raise a conflict with code `private_mode_conflict` before any request. Customer IDs and dates are never logged. Guide: https://clikgate.com/docs/identify-users.

## [2.0.0] - unreleased

### Breaking: track() removed in favour of goal()

- **Removed:** `track()` and app events are gone from Clikgate in favour of one method, `goal()`, for anything that happens in an app, website or server. A name that isn't set up as a goal yet still arrives (status `received`) and shows in the dashboard under "Seen from your app and website", ready to be counted. In this SDK that removes the generated app events resource (details under "Identity tokens, one goal() method" below): send `goal()` instead.

### Strict goal names
- With the organisation's "Allow unknown goal names" off, the API refuses a goal name that isn't set up with `422 unknown_goal`, and an archived goal with `422 goal_archived`. Both are `InvalidRequestError` (`ClikgateError.code` is the reason) and final: never retried, never re-queued; background `goal()` passes them to `onError` as dropped. The SDK never checks names itself and never remembers the refusal.
- A `422` answered with the refusal body `{"status": "refused", "reason": ...}` (no error envelope) now maps to that reason instead of `http_422`; the body is the error's raw object. `KnownErrorCode` gains `unknown_goal`.
- With debug logging on (a `logger` with a `debug` method), each refusal logs "Goal `{name}` isn't set up in Clikgate" with the goal name only.

### Identity tokens, one goal() method

- **Added:** `createIdentityToken(customerId, { appId?, secret?, issuedAt? })` (top-level export, no API key needed) and `clikgate.createIdentityToken(customerId, { appId? })`: `base64url_nopad(HMAC_SHA256(secret, customerId + "." + issuedAt)) + "." + issuedAt`, the signer Clikgate verifies with, with no network call. The secret comes from `secret`, else (with `appId`) that app's entry in the `identitySecrets` option / `CLIKGATE_IDENTITY_SECRETS` (a JSON object), else the `identitySecret` option / `CLIKGATE_IDENTITY_SECRET`. Errors: `ConfigurationError` (`missing_identity_secret`, `invalid_identity_secrets`), `InvalidRequestError` (`invalid_customer_id`: 1-255 characters; never echoed), and the new `ClikgateServerOnlyError` (`server_only`) when `window`, `document` or React Native (`navigator.product === "ReactNative"`) is detected. Tested against the shared vectors in `server/conformance/vectors/identity-token-vectors.json`. Guide: https://clikgate.com/docs/identify-users.
- **Docs:** `identifyUser()` documents path B (no secret or token): your server calls `identifyUser({ appId, installationId, customerId, label? })` with the installation ID the app sends at sign-in and at every signed-in app open, and skips the call when there is none.
- **Added:** `GoalStatus.Received` `received`: `goal()` / `goals.send` with a name that isn't ticked as a goal yet (or an archived goal) answers `200` with `status: "received"` and `reason` `not_counted_yet` (or `goal_archived`). It is a result, like `waiting` and `refused`: never an error and never retried.
- **Removed (generated API):** the app events resource (`clikgate.api.appEvents`, `AppEventsApi` and its `AppEvent*` / `*EventRule*` types): List App Events (`GET /v1/app-events`), Report App Events (`POST /v1/apps/{app_id}/events`) and the Event rules operations (`/v1/apps/{app_id}/event-rules`). Clikgate has one method for anything that happens in an app, website or server, `goal()`; names not ticked as goals yet show in the dashboard's "Seen from your app and website". No released version ever had them (the generator drops them through `server/codegen/removed.mjs` until the backend's public document no longer lists them).

### Hashed email and phone for ad network matching

- **Added:** `hashForAds({ email, phone })` → `HashedIdentifiers` (`hashedEmail`, `hashedPhoneE164`, `hashedPhoneDigits`; only the fields given), to spread into goal options. Pure and offline: the email is trimmed and lowercased (must contain `@`); the phone must start with `+` or `00` and be 7-15 digits starting with 1-9 (E.164). Bad input is a local `invalid_argument` (`param` `email` / `phone`, never echoed).
- **Added:** goal options `hashedEmail`, `hashedPhoneE164`, `hashedPhoneDigits` (wire `hashed_email`, `hashed_phone_e164`, `hashed_phone_digits`) on `goal()`, `goals.send` and batch events; `conversions.create` takes the same wire fields. A value that isn't 64 lowercase hex characters is a local `invalid_hashed_identifier`. The private-mode guard allows the three fields on goals and conversions (the API accepts them there only while a destination matches by hashed identifiers). In private mode, hash on your own server.

### Keep the click ID longer

- **Added:** `clikgate.clickIds.keepRoute({ days = 30, secure = true, domain? })`, the `/cg/keep` route for the web script's `data-server-endpoint="/cg/keep"`: a Fetch handler (`export const POST = clikgate.clickIds.keepRoute()` in a Next.js App Router route) with `.express`, `.node` and `.handle` adapters, and `keepRoute()` from `@clikgate/node/next`. Same-origin `POST` only, a valid click ID matching the page URL's, `no-store`, empty bodies, never a redirect. `days` outside 1-400 is `invalid_argument`.
- **Added:** `clikgate.clickIds.context(req)` → `{ clickId, keptBy, browserEngine, platform }` for a goal's options (the User-Agent is parsed in the SDK, never sent).
- **Added:** goal options `keptBy`, `browserEngine` and `platform` (sent as `kept_by`, `browser_engine`, `platform`; unknown values are a local `invalid_argument`), allowed by the private-mode guard. Types `KeptBy`, `BrowserEngine`, `Platform`.
- **Changed:** `persist()`, the Express/Fastify add-ons and the Next.js proxy also write the `_cg_kept=s` marker cookie (same `Path`, `Max-Age`, `Domain`, `SameSite`, `Secure`), so the web script reports `kept_by: server_cookie`.

### identifyUser, goal labels, App banners

- **Added:** `clikgate.identifyUser({ clickId | appId + installationId | customerId, label })` → `POST /v1/people/identify`: at least one reference (a click, an app installation or a customer ID; with a click or installation the customer ID links it). Always verified, so it also satisfies a referral program's `require_identity_token`. Local `invalid_request` without a reference or with half an installation. In private mode the guard refuses the customer ID; `label` passes (the API needs "Allow labels in private mode", else `422 labels_off_in_private_mode`).
- **Added:** goals take `label` (the person's label, 1-80 characters; Growth and up), allowed by the private-mode guard.
- **Removed (generated API):** the app server-identify operation (`POST /v1/apps/{app_id}/identify`); use `identifyUser`. The Journeys API is now the App banners API (`AppBannersApi`, `app_banner_id`, `AppBanner*` types, type `full_screen`, webhooks `app_banner.published` / `app_banner.paused`); IDs keep the `jrn_` prefix.
- **Regenerated** from the current public OpenAPI (523 operations), including the share events, QR, referral map, single sign-on, people, customer cost).

### Breaking
- **`GoalEvent.status` is now the goal call's outcome**, a `GoalStatus`: `counted`, `waiting` (a Payment goal
  waiting for its confirmation) or `refused`. The attribution state it used to hold (`attributed`, `unattributed`,
  `rejected_bot`, …) moved to the new `event_status`. Check `status === GoalStatus.Counted` (or `counted`) instead of
  `status === 'attributed'`.
- **Goal kinds replace the goal's `confirmation` setting** in the generated `api.goals.*` types: the goal object has
  `kind` (`GoalKind`) and `suggest_payment` instead of `confirmation`; `createGoal` / `updateGoal` take `kind`, and
  `updateGoal` also `confirm_kind_change` (`409 kind_change_needs_confirmation`). `ApiTypes.GoalStatus` is now the
  goal call's outcome; a goal's lifecycle (`active` / `archived`) is `ApiTypes.GoalState`.
- Payment features (Payment goals, `payments.confirm` and the helpers) need a Starter plan or above: Free gets
  `PermissionError` `plan_feature_unavailable` (it was `plan_upgrade_required` on the `sales_tracking` feature).
- `PaymentConfirmParams.provider`, `PaymentConfirmationBody.provider` and `PaymentConfirmation.provider` are typed
  `Provider | string` (was `string`; existing strings still compile).

### Added
- **Private mode allows `consent`** (the four-purpose consent object) on goals, batch items and conversions, as the API does; it was refused locally before. Payment confirmations also allow the API's structural `refund_id` and `source_plugin` (through `extra`).
- `conversions.create` returns `Conversion | GoalEvent`: on a Payment goal the API answers with the goal event (`object: 'goal_event'`). Send `provider` and the payment reference there; a server Payment goal has no default provider any more (`422 payment_goal_needs_confirmation` with `missing`).
- **`GoalKind`, `GoalStatus` and `Provider`**, exported as constants and types (`GoalKind.Payment`,
  `GoalStatus.Counted`, `Provider.Paystack`). They are generated from the API's OpenAPI description, so a new gateway
  shows up as `Provider.<Name>` when the SDK is regenerated.
- **`provider`** on `goal()`, `goals.send` and batch events: the payment provider of a Payment goal. A provider key
  string works too, for a gateway added after your SDK release. A malformed key is refused locally
  (`invalid_provider`). Private mode allows it.
- `GoalEvent` gains `goal_kind`, `value_ignored`, `event_status` and `payment` (the confirmation a Payment goal sent
  by your server became), and a `GoalPayment` type.
- `KnownErrorCode` gains `plan_feature_unavailable`, `invalid_provider`, `unknown_provider`, `code_not_supported` and
  `payment_goal_needs_confirmation`.
- The generated `api.*` layer is regenerated (473 operations kept): onboarding (`api.onboarding.*`), checklist
  skip and unskip, a link's first click, payment report fields (`primary`, `late_report`, `flags`, `hint`).
- Forward compatibility: unknown response fields and enum values are kept and never an error (conformance suite
  `compat`).

- **Payments confirmed by your server (SPEC section 22).** `payments.confirm({...})` posts
  `POST /v1/payments/confirmations`. `payments.fromPaystack`, `fromFlutterwave`, `fromMonnify` and `fromStripe` read
  only the reference, status, amount, currency, time and `cg_click_id` from the gateway's verified response, and
  send them.
  - `buildFrom*` (also exported as functions) return the body without sending it.
  - Amounts are exact decimals.
  - The private-mode guard has a new kind, `payment_confirmation`.
  - New warning code: `unrecognised_payment_response`.
  - New types: `PaymentConfirmParams`, `PaymentConfirmation`, `PaymentConfirmationBody`, `PaymentHelperOptions`
    and `PaymentStatus`.
  - Conformance suite `payments`.

### Removed
- Internal planning references in doc comments and in the generated types' descriptions.

### Changed
- **Fraud rules and the fraud test lab:** the generated `api.*` layer is regenerated (757 operations; 461 kept). New `api.adFraud.fetchFraudRules()` (`GET /v1/fraud/rules`, `FraudRulesDetailResponse`, plans with fraud insights). `FraudSampleResponse` (`createFraudSample`) no longer has `score` or `threshold`, `reasons` is `{rule, name}[]` (`FraudSampleReason`) and `FraudSamplePlanOutcome` has no `threshold`. These are removals from a response type.

## [1.1.0] - unreleased

### Added
- **Metadata filters:** `metadata` on the typed `api.links.listLinks`, `api.analytics.analyticsSummary`, `analyticsTimeseries`, `topLinks` and `openInAppAnalytics` methods and on `links.list` / `links.listPage`. A map such as `{ seller_id: 'sel_ada' }` is sent as `metadata[seller_id]=sel_ada` (SPEC section 21). The backend reads these from the raw query string, so the codegen adds the parameter (`codegen/filter.mjs`).
- **Webhook `subscription.updated`:** documented on the webhook event type; it carries the subscription with `add_ons`, `change` and `add_on_key`. `type` stays a plain string, so nothing else changes. Conformance `webhooks.valid.subscription_updated`.
- The generated `api.*` layer is regenerated from the final backend `openapi.json` (756 operations; 460 kept). `AnalyticsRowResponse.end_goal_value` is a map of decimal strings per currency next to `end_goal_value_minor`.
- `GoalEvent.value_minor` and `reversed_value_minor`: the amounts in minor units next to `value` and `reversed_value` (decimal strings), as the API returns them.

### Changed
- `goals.send` and `goal()` in sync mode send a random UUID v4 `Idempotency-Key` per call, reused across that call's retries, instead of `sha256(goal + ":" + reference)`. The API dedupes goal events by goal and reference itself, so a resend still never counts twice. The `idempotencyKey` request option still overrides the key.

## [1.0.0] - unreleased (first release)

### Added
- `Clikgate` client:
  - `goal()` (background queue with batching, never throws);
  - `goals.send`, `goals.sendBatch` and `goals.reverse`;
  - `flush()`, `close()`, and flush on `beforeExit`, `SIGTERM` and `SIGINT`.
- `conversions.create` and `conversions.reverse` (older API).
- `links.create`, `get`, `update` (`202` change requests become `{ applied: false, change_request }`; `409 link_locked` becomes `LinkLockedError`), `list` (auto-paginating) and `listPage`, `qr`, and `domain_badge` and `warnings` on links.
- `clicks.get`.
- Click IDs: `clickIds.fromRequest`, `isValid`, `cookieHeader`, `persist` and `fromPaymentMetadata` (Paystack, Flutterwave, Shopify, WooCommerce).
- Webhooks: `webhooks.verify` and `webhooks.verifyAny`, with a 300 s tolerance and constant-time comparison.
- The private-mode guard: `privateMode: 'auto' | true | false`; `auto` reads `GET /v1/server-sdk/config`, caches it for 10 minutes and fails closed.
- Typed errors (SPEC section 5), with `allowed` and `docUrl` (test links), and `requiredPlan` and `limit` (plan and test-link limits).
- Retries with full-jitter backoff and `Retry-After`. Idempotency keys: `sha256(goal + ":" + reference)` for goals, and a random UUID reused across retries for other calls.
- Money is always sent as a decimal string, with `formatValue`; numbers that may be inexact log a warning.
- `clikgate.api.*`: every API-key operation, generated from openapi.json.
- Add-ons:
  - `@clikgate/node/express` (Express 5 and Connect);
  - `@clikgate/node/fastify` (Fastify 5);
  - `@clikgate/node/next` (Next.js 16 `proxy.ts`, plus legacy `middleware.ts`).
- Builds: ESM, CJS and `.d.ts`; zero runtime dependencies; Node 18+.
- Types: `LinkChangeRequest` carries `requested_by_type`, `decision_note` and `livemode` (as the backend's `LinkChangeRequestInfoResponse`), and `KnownErrorCode` includes `https_required` and `destination_not_allowlisted` (link-safety `422`s).
