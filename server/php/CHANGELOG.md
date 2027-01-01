# Changelog: clikgate/clikgate-php

All notable changes to this package. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package uses [semantic versioning](https://semver.org/). Deprecations are announced at least 6 months ahead, and PHP versions are dropped only after their end of life.


## [Unreleased]

### Creator programme

- **Added:** `$clikgate->creatorProgramme` to approve, reject, hold and reverse creator earnings, confirm in-app rewards, link creators to your app's users and add statement notes. Also lists earnings and creators.
- **Added:** settings and reads: `getLinkedUser()`, `listStatementAdjustments()`, `getDecisionSettings()` / `updateDecisionSettings()`, `getMilestones()` / `updateMilestones()`.
- **Added:** `RejectReason` and `DeliveryFailReason` constants, and the `Creator…` models.
- **Added:** `asCreatorReward()`, `asCreatorCommission()`, `asCreator()`, `asCreatorUserLink()` and `asCreatorMilestone()` on webhook events, plus nine new `EventType` constants.

## [2.8.0] - 2027-01-01

### Custom referral codes

- **Added:** `$clikgate->referralCodes`: `create()`, `list()` (a generator over every page), `listPage()`, `get()`, `update()`, `disable()`, `enable()`, `check()` and `suggest()`. The owner is a person by your customer ID (sent as `customer_user_id`), an existing referrer, a partner or a campaign; `update()` sends only the keys given, and `null` for `validFrom`, `validUntil`, `maxUses` or `label` clears it. Customer IDs and owner display names are never logged.
- **Added:** typed models in `Clikgate\Model`: `ReferralCode`, `ReferralCodeOwnerInfo`, `ReferralCodeCreator`, `ReferralCodeStats`, `ReferralCodeRevenue`, `ReferralCodePage`, `ReferralCodeCheck` and `ReferralCodeSuggestion`.
- **Changed:** an empty code ID, programme ID, owner, owner `customerId` or code to check is refused before anything is sent (`InvalidRequestException`, `invalid_argument`).

### Rich push from your own server

- **Added:** `$message->push->rich` (`Clikgate\Messages\RichPush`): the rich push design of a push your server sends, with the values your server filled for it; null for a plain push. `RichPush::data($message)` gives the add-on's data fields, the APNs keys and the collapse ID (a `RichPushData`) for a send function of your own.
- **Changed:** the `fcm` and `apns` connectors send a rich push when `$message->push->rich` is set: an Android data message when every Android device of the person can draw it (else the plain alert), and an alert with the add-on's keys on an iPhone, with the push's group as the APNs collapse ID. A plain push is sent exactly as before.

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

- **Added:** `$clikgate->api->inAppMessages->fetchInAppMessageWithdrawal($messageId)`: whether an ended or archived message's withdrawal notice is signed. `state` is `none`, `waiting_for_signature`, `waiting_for_approval`, `signed`, `refused` or `signer_needs_update`; a value this release doesn't list is kept as sent.
- **Added:** ending or archiving a message that running flows still use answers `409 inapp_message_used_in_flows` (a conflict error; the flows are in the error's raw body under `flows`). `endInAppMessage` and `archiveInAppMessage` take `$confirmUsedInFlows` after `$options`, so existing calls are unchanged. Ending and archiving are permanent on phones once the withdrawal notice is signed; pausing is the one that can be undone.
- **Added:** a message's own limit above the organisation's is `422 limit_above_organisation` on create and update.
- **Added:** `$clikgate->api->inbound`: `rotateInboundEndpointToken($endpointId)`, `setInboundSigningSecret($endpointId)` and `removeInboundSigningSecret($endpointId)`.
- **Added:** require attestation for an app with `$clikgate->api->apps->updateSdkSettings($appId, ['attestation' => ['require' => true]])`: the API merges it into the app's other attestation settings.
- **Added:** generated types for goal trust (`goal_trust`, `goal_source`) on earnings and the customer trail, and for the app that sent a link open (`open_source_kind`). Values a release doesn't list are kept as sent.

### Hardening

- **Changed:** an idempotency key of your own must be 1 to 255 visible ASCII characters, with no space or line break. Any other key is refused with `invalid_argument` (param `idempotency_key`) before a request is sent. Keys the SDK makes itself already fit.
- **Changed:** an ID passed to a method can't be `.` or `..`: it is refused with `invalid_argument` before a request is sent, because an HTTP client or a proxy would resolve it to another endpoint.
- **Changed:** `var_dump`, `print_r`, `var_export` and `json_encode` of a client never show the API key, an identity secret or a proxy URL's credentials, and `serialize` of a client is refused.
- **Changed:** a PSR-18 `httpClient` of your own must not follow redirects (Guzzle: `'allow_redirects' => false`; Symfony: `'max_redirects' => 0`): a followed 307 or 308 sends the request body to the new address. The built-in client never follows one and refuses a header name or value with a line break or another control character.
- **Docs:** put `cg_click_id` in the payment gateway's metadata when you start each payment, so the gateway's own confirmation names the click and a report from a website or an app can't claim someone else's payment. The end-to-end samples do this.

## [2.6.0] - 2026-12-21

### Messages your server sends

- **Added:** `$clikgate->messages`: a flow's email and SMS steps ask your own server to send; its push step can too, when you don't want Clikgate to hold your push keys. `setVariables([['name' => …, 'description' => …]])`, `onValues($fn)`, `onContact($fn)` and `onSend($channel, $fn)` set your functions. Your variables are filled and your contacts are found on your server: addresses, phone numbers, names and values never go to Clikgate, and the SDK never logs them. Needs an API key with the scope `messages:send`.
- **Added:** `vendor/bin/clikgate-messages [FILE] [--once] [--wait=25]`, the worker that asks Clikgate for messages over an outgoing connection, with no route and no open port; `worker()` runs it in a script of your own. One worker sends its messages one after another.
- **Added:** the webhook route for serverless backends: `handler($secret)` (PSR-15), `route($secret)` (any framework), and `handleEvent($event)` for an event you verified yourself. The secret defaults to `CLIKGATE_WEBHOOK_SECRET`.
- **Added:** `Clikgate\Messages\SendOutcome`: what a send function returns: `accepted()`, `skipped($code)`, `failed($code)` or `retry($code, $seconds)`. Returning nothing is `accepted`; a function that throws, returns `false` or passes `sendTimeout` is `failed`, never sent again.
- **Added:** `messages->fill($content, $values, ['format' => …, 'variables' => …, 'style' => …])`: fills variables in one pass, escaping them for `html`. Throws the new `MissingVariablesException` (`getNames()`). A value that holds a link (a bare domain or IPv4 address too), or makes one together with another value or the text next to it, counts as missing. So does one in HTML that isn't in the text or in a quoted `alt` or `title`.
- **Added:** `messages->optOut($customerId, $channel, ['at' => …])`, `optIn(…)`, `reportOptOuts($items)`, `getOptOuts($customerId)` and `reportDelivery($items)`; `declare()`, `start($id, $leaseId, $attemptId)` and `result()` for applications that do a part themselves. Each `start` and each result say which attempt they belong to, so a delivery that reaches two of your processes is sent once. An opt-out always says when the person chose (`at`, default: now), so one that arrives late never undoes a newer choice.
- **Added:** `Clikgate\Connectors`: ready-made send functions for `onSend()`: `sendgrid`, `brevo`, `ses` and `smtp` (email), `termii`, `infobip`, `africasTalking` and `twilio` (SMS), `fcm` and `apns` (push, when Clikgate holds no push keys). They use your own account at the provider, and need no provider library (`ext-curl`, and `ext-openssl` for push and a secure `smtp`).
- **Added:** the client option `messages` (`variableStyle`, `valuesTimeout`, `sendTimeout`, `concurrency`).
- **Added:** with message signing on, the server also tells Clikgate the domains of its signing settings (`web.domains`, `web.link_domains`), so a message with a link it would refuse can't be published.
- **Added:** the `send_request.failed` webhook: `$event->asSendRequestFailure()` (`SendRequestFailure`: the message's ID, its channel, flow and step, and `code`, why it wasn't sent); null for any other event. The event types `EventType::SendRequestCreated` and `EventType::SendRequestFailed`; `send_request.created` goes to the messages route or `handleEvent`.
- **Added:** `$clikgate->api`: the API's methods for sending messages, and the query parameter `version_id` on a flow's breakdown, A/B tests, A/B test breakdown and export (the last argument, `versionId`, so calls with arguments by position keep their meaning).
- **Fixed:** a process that forks after a call (`pcntl_fork`) no longer shares its connection to Clikgate with the child.
- Message signing behaves as before.

### One version of a flow in every report

- **Added:** `flows->abTests()`, `breakdown()` and `export()` take `versionId` in their options, and `flows->abTestBreakdown()` has a last argument `$options` with `versionId`: the numbers of one version of a flow. Left out, a report covers every version, and existing calls work as before.

### Retention and revenue reports

- **Added:** `$clikgate->api->analytics`: `payingRetention` (how many new paying customers pay again in later months), `revenueSoFar` (revenue so far by join date) and `compareSources` (sources side by side).
- **Added:** `retention` takes the filters `platform`, `media_source` and `source_group`, and `uninstalls`; `cohortRevenue` takes `existing_users`. The new filters come after the existing arguments, before `$options`. Uninstall rows carry the source group and the uninstalls before a payment.

### Segment sizes

- **Changed:** `Segment->size`, `GroupMembersChange->size` and a segment summary's sizes, `joined` and `left` are always the exact numbers the API sends, 0 to 9 too, and a segment's sample has up to 10 members at any size. The types are the same.

## [2.5.0] - 2026-12-19

### Push sent by Clikgate

- **Added:** `$clikgate->push`: `getSendingStatus($appId)` (`PushSendingStatus`: `clikgateSends`, `uninstallChecks`, `credentials` of `PushCredentialState`, `canTurnOn`, `devicesWithToken`, `tokensDeleteAt`, `last7Days` as `PushDeliveryCounts`), `updateSending($appId, ['clikgateSends' => …])` (only the settings you give change; returns the stored `PushSendingSettings`), `setApnsCredentials($appId, ['keyId' => …, 'teamId' => …, 'topic' => …, 'p8' => …, 'environment' => …])` and `setFcmCredentials($appId, ['projectId' => …, 'serviceAccountJson' => …])` (a string or an array, sent as given; both return a `PushCredential`, never the key), `listCredentials($appId)` (`PushCredentialList`), `deleteCredentials($appId, $provider)` (returns nothing) and `testCredentials($appId, ['provider' => …, 'token' => …, 'validateOnly' => …])` (`PushTestResult`). Clikgate sends your app's flow push messages with the keys you upload; the switch is off until you turn it on.
- **Added:** `$clikgate->flows->pushResults($flowId, ['stepId' => …])`: delivery counts per push step (`FlowPushResults` of `FlowPushStepResult`: `delivered`, `failed`, `pending`, `opened`, `failedByReason`); an empty `failedByReason` stays `{}` in `toArray()`.
- **Added:** the `app.push_credentials_invalid` webhook: `$event->asPushCredential()` (`PushCredential` with `status` `invalid` and `lastError`; `provider_reason` and `http_status` stay in `data`).
- **Added:** `Clikgate\Enum\PushProvider::Apns` and `Fcm`. Providers, statuses and results are plain strings, so a value added later works.
- **Added:** an empty `appId`, `flowId`, `provider`, `token`, `keyId`, `teamId`, `topic`, `p8`, `projectId` or `serviceAccountJson`, no setting in `updateSending()` and a `clikgateSends` that isn't a boolean are `invalid_argument` before anything is sent, with the field's wire name as `param`. The API's `push_credentials_missing`, `validate_only_not_supported`, `invalid_apns_key`, `topic_mismatch` and `invalid_service_account` are `InvalidRequestException`s. `updateSending()` and `testCredentials()` send a random `Idempotency-Key`, reused across retries; the key uploads (`PUT`) and `deleteCredentials()` (`DELETE`) send none, like every `PUT` and `DELETE`. The `p8` key, the service account and device tokens are never logged or put in the SDK's error messages.

### Uninstalls reported by your server and cart events from your server

- **Added:** `$clikgate->installations`: `reportUninstalled($installationId, ['appId' => …, 'observedAt' => …, 'provider' => …, 'checkRequestId' => …])`, `reportStillInstalled(…)` and `reportNoPushToken($installationId, ['appId' => …, 'observedAt' => …, 'checkRequestId' => …])` (each sends a batch of one and returns its `PushResultOutcome`), `reportPushResults($items)` (up to 500 items `appId`, `installationId`, `result`, and optionally `observedAt`, `provider`, `checkRequestId`; returns `PushResults`) and `getCheckRequest($requestId)` (`UninstallCheckRequest` with its `status` and the answers). Your server sends pushes with its own Apple and Firebase credentials and tells Clikgate what they answered: no push key or device token goes to Clikgate, and no method takes one. `observedAt` is a `DateTimeInterface` (sent in UTC) or an RFC 3339 string (sent as given); unset, it is now. No items, an empty `installationId` or `appId` (`invalid_argument`, with the index for items) and more than 500 items (`too_many_items`) are refused before anything is sent. Installation IDs are never logged or put in the SDK's error messages.
- **Added:** the static helpers `Installations::pushResultFromApns($status, $body)` and `Installations::pushResultFromFcm($error)` read Apple's and Firebase's answer to one push: `unregistered`, `delivered` or `other` (`Clikgate\Enum\PushResult::Unregistered`, `Delivered`, `Other`). Report `unregistered` with `reportUninstalled()` and `delivered` with `reportStillInstalled()`; never report `other`.
- **Added:** the `installation.uninstall_check_requested` webhook: `$event->asUninstallCheckRequest()` (`UninstallCheckRequest` with `UninstallCheckInstallation`s: installation IDs only, never device tokens or customer IDs) and `EventType::InstallationUninstallCheckRequested` (110 event types). Answer each installation with the request's `id` as `checkRequestId` before `respondBy`.
- **Added:** `Install->uninstallSource` (`clikgate_push` or `server_report`).
- **Added:** `$clikgate->carts->reportEvents(['customerId' => …, 'clickId' => …, 'consent' => …, 'events' => […]])`: cart events from your server (`add_to_cart`, `remove_from_cart`, `cart_viewed`, `checkout_started`; events `eventId`, `type`, and optionally `productId`, `quantity`, `unitAmountMinor`, `currency`, `occurredAt`), returning `CartEventsResult` (`accepted`, `duplicates`, `dropped`, `notStored`). No events is `invalid_argument` before anything is sent; in private mode the API refuses `customerId` (`PrivateModeFieldRejectedException`). The customer ID is never logged.
- **Added:** `$clikgate->installations->getUninstallTracking($appId)` (`UninstallTrackingStatus`) and `updateUninstallTracking($appId, ['enabled' => …, 'serverReports' => …, 'serverCheckRequests' => …, 'clikgatePush' => 'on'|'off'|'follow_keys'])` (only the settings you give change; returns the stored `UninstallTrackingSettings`). No setting, or another `clikgatePush`, is `invalid_argument` before anything is sent.
- **Added:** an install's `uninstall_source` can also be `clikgate_message_push` (an "unregistered" answer to a flow push Clikgate sent for you).
- **Changed:** the generated `Clikgate\Generated` layer follows the current public API (push results, uninstall check requests and server cart events).

## [2.4.0] - not published separately (included in 2.5.0)

### Flows, website messages, discount code lists and customer imports

- **Added:** `$clikgate->flows`: `list()` (a generator over every page) and `listPage()` (with the period totals), `get()`, `create()`, `update()`, `archive()`, `check()`, `publish()`, `approve()`, `reject()`, `pause()`, `resume()`, `duplicate()`, `versions()`, `getVersion()`, `restoreVersion()`, `addPeople()`, `addSegment()`, `removePeople()`, `removeEveryone()`, `results()`, `performance()`, `abTests()`, `abTestBreakdown()`, `pickAbTestWinner()`, `breakdown()` and `export()` (CSV text). Customer IDs are sent in the request body only and never logged.
- **Added:** `$clikgate->websiteMessages`: `list()`, `listPage()`, `get()`, `create()`, `update()`, `archive()`, `versions()`, `checks()`, `publish()`, `approve()`, `reject()`, `pause()`, `end()`, `duplicate()`, `pickWinner()`, `results()` and `abBreakdown()`.
- **Added:** `$clikgate->discountCodeLists`: `list()`, `get()`, `create()`, `update()`, `delete()` and `addCodes()` (counts and row numbers back, never the codes; codes are never logged).
- **Added:** `$clikgate->customerImports`: `importRows($rows)`, `list()` and `get($importId)`. `customer_since` and `paid_at` take a `DateTimeInterface` or an RFC 3339 string; rows are never logged.
- **Added:** typed models in `Clikgate\Model`: `Flow`, `FlowListItem`, `FlowPage`, `FlowApproval`, `FlowCheck`, `FlowProblem`, `FlowVersion`, `FlowVersionList`, `FlowPeopleResult`, `FlowResults`, `FlowTotals`, `ReasonCount`, `TrendPoint`, `FlowLift`, `FlowPerformance`, `StepPerformance`, `StepOutcomeCount`, `ArrowPerformance`, `FlowAbTests`, `AbTestResult`, `AbPathResult`, `AbTestBreakdown`, `AbCategoryRow`, `AbCategoryPath`, `FlowBreakdown`, `BreakdownRow`, `WebsiteMessage`, `WebsiteMessagePage`, `WebsiteMessageVersionList`, `WebsiteMessageVersion`, `WebsiteMessageChecks`, `WebsiteMessageProblem`, `WebsiteMessageResults`, `WebsiteResultTotals`, `WebsiteResultRow`, `WebsiteMessageAbBreakdown`, `WebsiteBreakdownRow`, `WebsiteBreakdownPath`, `DiscountCodeList`, `DiscountCodeListList`, `DiscountCodeUpload`, `CustomerImport` and `CustomerImportList`. Counts of 1 to 9 people are `null`, and `hidden` says why each is `null` (`fewer_than_10` or `withheld`); empty maps stay `{}` in `toArray()`.
- **Added:** webhook events `flow.entered`, `flow.exited`, `flow.converted`, `flow.step_failed` and `flow.action`: `$event->asFlowEntry()`, `asFlowConversion()`, `asFlowStepFailure()` and `asFlowAction()` (`FlowEntry`, `FlowConversion`, `FlowStepFailure`, `FlowAction`), and `EventType::FlowEntered`, `FlowExited`, `FlowConverted`, `FlowStepFailed`, `FlowAction` (109 event types). `FlowAction` is what a flow's "Tell your server" step sends; its `details` and `customerId` are never logged.
- **Added:** `q` on `websiteMessages->list()` and `listPage()`: the messages whose name contains the text, in any case.
- **Added:** `websiteMessages->versions()` returns a `WebsiteMessageVersionList` (of `WebsiteMessageVersion`), and `websiteMessages->checks()` a `WebsiteMessageChecks` (of `WebsiteMessageProblem`: `path`, `code`, `message`, `severity`).
- **Changed:** empty IDs, an empty `customer_ids`, `codes` or `rows`, and an empty `reason`, `path_key`, `variant` or `category` are refused before anything is sent (`InvalidRequestException`, `invalid_argument`).

## [2.3.0] - 2026-12-18

### Customers and segments

- **Added:** `customers->setTags($customerId, ['add' => […], 'remove' => […]])` (the customer now has `tags`) and `customers->export(['customerId' => …, 'filters' => …, 'viewId' => …, 'columns' => […]])`, which returns the Customer Trail CSV as text.
- **Added:** manual groups: `segments->create(['name' => …, 'kind' => 'manual'])` (no rules), `segments->addMembers($id, $customerIds)` and `segments->removeMembers($id, $customerIds)`, which return a `GroupMembersChange`. `Segment->kind` is `rules` or `manual`; a manual group's empty `rules` stays `{}` in `toArray()`.
- **Added:** `$clikgate->questionAnswers`: `list($messageId, …)` and `listPage($messageId, …)`, `lookup($customerId, …)`, `summary($messageId)` and `export($messageId)` (CSV text), with the `QuestionAnswer`, `QuestionAnswerPage`, `QuestionSummary`, `QuestionResult`, `OptionResult` and `AnonymousQuestionResult` models.
- **Added:** `customers->listTags()` (the tags in use, `TagList` of `TagCount`), the `tag` filter on `customers->list()`, `listPage()` and `export()`, and the generated `Clikgate\Enum\ExportColumn` enum for `customers->export()` columns (plain strings still work).
- **Added:** `questionAnswers->lookup($customerId, …)` now walks every page (a generator); `questionAnswers->lookupPage($customerId, ['startingAfter' => …])` gives one page.
- **Changed:** `SegmentSummary->last7Days` and `last30Days`: `joined` and `left` are `null` when 1 to 9.
- **Changed:** the generated `api()` layer follows the current public API (also `hidden` and `previous_hidden` on the ad platform comparison rows).

## [2.2.0] - 2026-12-18

### Consent before the click-ID cookie

- **Changed:** a website visit without consent never gets credit for a sale, so the `_cg_<param>` cookie is read (`fromRequest()`, `context()`) and written (`ClikgateMiddleware`) only when the visitor allowed attribution or doesn't need to. Without a `consent` option, the cookie is used when the web script marked it (`_cg_ok=1`), or when the visitor's country (`CF-IPCountry`, `CloudFront-Viewer-Country`, `X-Vercel-IP-Country`) is unknown or outside the EEA, the UK and Switzerland. Visitors elsewhere, and servers behind no CDN country header, work as before. A click ID in the query string or the `Clikgate-Click-Id` header is not affected.
- **Added:** an optional `consent` option: `fromRequest($request, ['consent' => $allowed])`, `context($request, ['consent' => $allowed])`, `persist($response, $id, ['consent' => $allowed])` (false writes nothing; true also writes `_cg_ok=1`), and `new ClikgateMiddleware($clikgate, ['consent' => fn (ServerRequestInterface $r): bool => …])` (a bool or a callable). Existing calls keep their signatures.
- **Added:** `ClickIds::cookieAllowed($request, $consent)`, `ClickIds::edgeCountry($request)`, `consentMarkerHeader()`, and the constants `ClickIds::CONSENT_MARKER` and `ClickIds::CONSENT_COUNTRIES`.
- **Changed:** the `/cg/keep` route sets `_cg_ok=1` next to the click-ID cookie and `_cg_kept=s` when the body says `"attribution": "allowed"` (the current web script sends it when the visitor allowed attribution or doesn't need to). A web script from before this change sends no statement: consent is then unknown, and the edge rule decides on the request (the `_cg_ok=1` cookie, else the visitor's country): outside the EEA, the UK and Switzerland it keeps the click ID exactly as before (no `_cg_ok`); inside them it answers `400` and sets nothing. Any other value gets `400`.

### Customers and segments

- **Added:** `$clikgate->customers`, the Customer Trail by your own customer ID: `get($customerId)`, `list($params)` and `listPage($params)` (filters, a saved view, sort, paging), `timeline($customerId, ['before' => …, 'limit' => …])`, `setAttributes($customerId, $attributes)`, `delete($customerId)` and `getDeletion($deletionId)`. Customer IDs are always sent in the request body, never in a URL, and the SDK never logs them or puts them in its own error messages.
- **Added:** `setAttributes` takes up to 50 attributes per customer; `null` removes one. The API refuses values that look like an email address, a phone number, a BVN or NIN, a card or bank account number, and names such as `name`, `email` or `phone` (`attribute_not_allowed`).
- **Added:** `$clikgate->segments`: `list()`, `get($id)`, `create(['name' => …, 'rules' => …, 'description' => …])`, `update($id, […])`, `delete($id)`, `members($id)` and `membersPage($id, …)`, and `summary($id)`.
- **Added:** typed models `Customer`, `CustomerPage`, `CustomerTimeline`, `TimelineEntry`, `CustomerDeletion`, `Segment`, `SegmentList`, `SegmentMember`, `SegmentMemberPage`, `SegmentSummary`, `CustomerStatusChange` and `SegmentMembership` in `Clikgate\Model`.
- **Added:** webhook events `customer.status_changed`, `segment.entered` and `segment.left`: `$event->asCustomerStatusChange()` and `$event->asSegmentMembership()`, and `EventType::CustomerStatusChanged`, `SegmentEntered`, `SegmentLeft`. `EventType` also lists the in-app message events `InappMessagePublished`, `InappMessagePaused` and `InappMessageEnded`.
- **Changed:** `$clikgate->api` is regenerated from the current API: it gains the Customer Trail, segments, in-app messages and message signing operations.

### Message signing

- **Added:** `$clikgate->signing`: your own server signs every in-app message before it can be published, so your apps show only messages your server signed. It turns on by itself when `CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY` and `CLIKGATE_SIGNING_TEST_KEY` are set, and stays off without them. A native port of the signing core in `Clikgate\Signing` (canonical JSON, keys, signatures, the rules and the settings file, signing requests, approval, key vaults), using `ext-sodium` and `ext-openssl`; it passes every file of the shared signing vectors.
- **Added:** the `signing` option: keys in code (`key`, `backupKey`, `testKey`), key vault references (`gcp-kms://`, `aws-kms://`, `azure-kv://`), `rules` (a settings file or an array; default `CLIKGATE_SIGNING_RULES`, else the built-in rules), `requestKey`, `allowedIps`, `trustedProxies`, `approve`, `onDecision`, `enabled`.
- **Added:** `vendor/bin/clikgate-signer`, the worker that runs the outgoing connection (`--once`, `--wait=`), and `$clikgate->signing->handler()`, the signing route as a PSR-15 handler for serverless backends; `approvalsHandler()` serves the review page of approval links.
- **Added:** `$clikgate->signing->revoke('live')` (and `clikgate-signer revoke live`): a revocation notice signed with the backup key, sent to Clikgate.
- **Added:** one start-up line when signing is on, naming the key IDs, where they came from and the rules, never a key. The default logger shows it.
- **Changed:** the signing core follows the current signing specification and passes every case of all 16 vector files, the corpus of texts and values included. The text rules read text with fixed tables (`fold.json`, `data.json`) and nothing of the runtime's, so `ext-intl` is no longer used for signing; they find hidden direction marks, plurals, split and joined words, threats and warnings, and contact details in every spelling. Lengths are counted in code points and objects are walked in canonical key order.
- **Changed:** a preview is `{"device": …}` for one paired phone and is asked for without an end: the signer writes the end, half an hour after it signs, and the answer carries the signed text (`signed_documents`). One signature lets a message show for at most `limits.max_days` (90), and a message is signed at most `limits.max_start_days` (30) before it starts (`start_too_far`). An https deep link is an app link: the page its path names. A text is checked as written and as a phone shows it with its fallback texts, a placeholder must stand as a word of its own, and the hourly limit counts a request by its ID and its documents. The settings path is shown whole in the start-up line, and a body or lease answer that starts with a byte order mark is not JSON. The new settings `web.link_domains` (needed beside a wildcard in `web.domains`), `text.translation_keys`, `limits.max_days`, `limits.max_start_days`, `approval.live_previews` and `approval.links.notify_secret_env`, `image_hosts`, `max_per_hour` are read; a settings file that isn't UTF-8 stops the load, and settings in code are named by the SHA-256 of their canonical JSON.
- **Changed:** the `approve` callback gets a `Clikgate\Signing\ApprovalRequest` and answers `$request->approve($storedHash)`, `$request->refuse($storedHash)` or `'pending'`, with the hash of the documents your tool kept when the person decided: every decision names the documents it is for, and a bare `'approved'` no longer counts. The review page shows everything that would be signed and offers no approval when part of it can't be shown; `approvalsHandler()` takes a callable that names who is signed in.
- **Changed:** the worker refuses a request for a mode its API key doesn't cover (`mode_not_served`) and answers at most the requests it asked for, one after another. The signing route answers `503 signing_off` while signing is off instead of failing, and `500 internal_error` for its own faults. `CLIKGATE_SIGNING_TRUSTED_PROXIES` is read when `trustedProxies` isn't given, and `revoke('live')` takes the organisation from the settings, then from Clikgate, when none is passed.
- **Changed:** the start-up line is logged once per process, however many clients the process makes. Answers are read up to their bound and no further: the curl transport stops receiving, and a PSR-18 client's body stream is read in chunks.

### The default referral programme, programme archive and restore, one new user one programme

- **Added:** `$clikgate->referrals->getOrCreateDefaultReferrer(['customerId' => …, 'appId' => …])` gets or creates the referrer in your organisation's default programme without its ID (`POST /v1/referral-programs/default/referrers`). Every organisation has a default programme in Live and one in Test, covering the website and every app. With `appId`, that app's own default programme is used when it has one, and the referrer's link opens that app.
- **Added:** `getOrCreateReferrer()` takes `appId` (the app the referrer's link opens; one of the programme's apps).
- **Added:** `archiveProgram($programId)` (the API's `DELETE`: a programme is never deleted), `restoreProgram()` (back paused), `pauseProgram()`, `resumeProgram()` and `makeDefaultProgram($programId, ['appId' => …])`, each returning `Clikgate\Model\ReferralProgram` (`isDefault`, `defaultForAppId`, `locked`, `archivedAt`, `qualification` that is `null` while not set, `reward` with `amount`).
- **Added:** `Referral` gains status `already_referred` and `winningReferralId` / `winningProgramId`: a new user is credited in the first programme whose link or code they used, and a later attempt elsewhere earns nothing.
- **Added:** the `referral.already_referred` webhook: `EventType::ReferralAlreadyReferred` and `$event->asAlreadyReferred()` → `Clikgate\Model\ReferralAlreadyReferred` (the attempt's IDs and the referral and programme that got the credit). An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically.
- **Added:** the new error codes `program_paused`, `program_archived`, `no_destination`, `default_program`, `default_program_apps`, `qualification_not_set` (all `ConflictException`), `owner_or_admin_required` (`PermissionException`) and `unknown_app` (`InvalidRequestException`) are documented.
- **Changed:** the generated `$clikgate->api` layer is regenerated from the current public API, which adds the operations behind the methods above.

### Your own referral code

- **Added:** `$clikgate->referrals->getOrCreateReferrer($programId, ['customerId' => …, 'code' => …])` takes `code`, sent as `code`: your own exact Clikgate code for a new referrer instead of a generated one. The API needs 3-32 letters, digits, `-` or `_` (else `invalid_code`), unique in your organisation whatever the case; a code in use throws `ConflictException` with error code `code_taken`. It applies only when the referrer is created: an existing referrer is returned unchanged. `externalCode` stays an extra code from an older referral system that keeps working alongside the Clikgate code.
- **Added:** `$clikgate->referrals->updateReferrer($referrerId, ['externalCode' => …])` replaces that extra code (`null` removes it), as the Java and .NET SDKs already did. The Clikgate `code` can't be changed after creation.

### Your customer ID on confirmed payments

- **Added:** the `customerId` option of `$clikgate->payments->confirm()` and of the `fromPaystack()` / `fromFlutterwave()` / `fromMonnify()` / `fromStripe()` helpers and builders: your customer ID, so repeat payments from the same customer are recognised and their first payment is counted once (sent as `customer_id`, 1-128 characters; refused in private mode).

### Hashed email for ad network matching

- **Fixed:** `HashForAds::hash` lowercases a capital sigma `Σ` at the end of a word to `ς` on every supported PHP version, as JavaScript, Python and the other Clikgate SDKs do (Unicode's Final_Sigma rule), so `ΟΔΟΣ@EXAMPLE.COM` gives the same `hashed_email` as `οδος@example.com` in every SDK. `mb_strtolower` applies this rule only from PHP 8.3, so on PHP 8.1 and 8.2 such an email hashed differently. Every other email hashes as before.

## [2.1.0] - 2026-11-21

### Typed models for referrals, webhooks, privacy, people, installs and codes

Nothing was removed or renamed and nothing changes on the wire, but link methods now return objects instead of arrays (see **Changed**).

- **Fixed:** `identifyUser(['installation' => ...])` also takes an `Installation` (from `Installation::fromRequest()`, the PSR-15 attribute or Laravel's `$request->clikgateInstallation()`). Before, passing it was silently ignored. The same strict check applies; `Installation::from()` accepts either form.
- **Added:** `$clikgate->referrals`: `getOrCreateReferrer()` (`->created` is true when the referrer is new), `getReferrer()`, `findReferrer()` (null when there is none), `get()`, `list()` (lazy) and `listPage()`, `qualify()`, `disqualify()`, `completeStep()` (`occurredAt` required), `importReferrers()` (batches of 1000, one job per batch), `blockReferrer()`, `unblockReferrer()` and `updateReferrer()`.
- **Added:** typed models in `Clikgate\Model` (`Referrer`, `Referral`, `RewardInfo`, `Job`, `PrivacyRequest`, `Person`, `PersonSummary`, `Install`, `CodeRedemption`, `Link`, …) with readonly camelCase properties (`$referrer->customerId`, `$referral->reward`, `$referral->linkId`). Reward sides add `amount`, the amount in normal units as an exact decimal string (`'500.00'`), next to `amountMinor`.
- **Added:** `Webhooks::verify()` returns a `Clikgate\Model\WebhookEvent` with `asReferral()`, `asReferrer()`, `asGoalEvent()`, `asInstall()`, `asPayment()`, `asConversion()` and `asDeviceChange()` (`person.device_changed`) (null for an event of another family). `Clikgate\Enum\EventType` holds every webhook event type as a string constant (`EventType::ReferralQualified === $event->type`). `$event['type']` and `$event['data']` keep working.
- **Added:** `$clikgate->privacy` (`createRequest()`, `getRequest()`), `$clikgate->people` (`get()`, `search()`, `searchPage()`, `setLabel()`), `$clikgate->installs` (`getByCustomer()`, `getByInstallation()`) and `$clikgate->codes` (`redeem()`, with `subject`, `agentId` and `location`).
- **Added:** `links->archive()`, `getByReference()`, `pause()` and `resume()`.
- **Changed:** link methods return `Link`, `LinkUpdateResult` and `Page` objects with every field of the API's link, not arrays. They implement `ArrayAccess`, `JsonSerializable` and `toArray()`, so `$link['short_url']` and `$result['change_request']['id']` keep working. `is_array()` on a link result is now `false`, so code that checks it breaks: call `->toArray()` to get the array.
- **Added:** `Clikgate\Currency::minorToAmount()` and `::exponent()`.

## [2.0.3] - unreleased

### Identify users with the installation header

- **Added:** `identifyUser(['installation' => …])` takes the raw `Clikgate-Installation` header your app sends (`<app_id>:<installation_id>`, from the mobile SDK) and fills `appId` and `installationId` from it, so your server never needs to know which Clikgate app ID belongs to which platform. A missing or invalid header is ignored, never sent and never logged. `installationId` given explicitly wins over the header.
- **Changed:** `appId` is optional with `installationId`: Clikgate finds the app. `appId` without `installationId` is still refused locally (`invalid_request`, param `installation_id`). Calls that send both behave as before.
- **Added:** `Installation::parseHeader($value)` → `?Installation` (`->appId`, `->installationId`, `->toArray()`; strict: `app_…`, one colon, a lowercase UUID, at most 128 characters, trimmed; never throws), `Installation::fromRequest($request)` and `Installation::HEADER`.
- **Added:** the PSR-15 middleware sets the request attribute `clikgate.installation` (`ClikgateMiddleware::INSTALLATION_ATTRIBUTE`).
- **Docs:** when the installation ID is active in several of your apps, the API answers `409 installation_in_several_apps` (a `ConflictException`, param `app_id`): send `appId` too. Call `identifyUser` only after your own sign-in check, with your signed-in user's ID; never read the customer ID from the request.

## [2.0.1] - unreleased

### Existing users

- **Added:** `IdentityToken::create($customerId, ['customerSince' => ...])` (also `$clikgate->createIdentityToken`): with an account date (`DateTimeInterface` or Unix seconds) the token is version 2, `signature.issuedAt.customerSince`, so Clikgate can tell a customer from before you added Clikgate from a new one (referrals, new customers). Account dates before 1990 or after the issue time are a local `invalid_argument` (param `customer_since`). Non-ASCII customer IDs in version 2 need the `intl` extension (now suggested). Tested against the shared version 2 vectors.
- **Added:** `identifyUser(['customerId' => ..., 'customerSince' => ..., 'customerSinceReplace' => true])`: the account date from your server (`'YYYY-MM-DD'`, an ISO 8601 date-time, a `DateTimeInterface` or Unix seconds). The answer may carry `customer_since_ignored` and `customer_id_warning`.
- **Added:** `$clikgate->knownCustomers->import($customers)` (batches of 10,000, counts summed; refused rows counted by reason, never returned) and `->remove($customerId)`.
- **Added:** `Clikgate\CustomerId::canonical()` and `::warning()`: the canonical customer ID (NFC, trimmed) and why an ID looks like an email, phone number or national ID, against the shared vectors.
- Refused in private mode: the guard refuses `customer_since`, and known customers raise a conflict with code `private_mode_conflict` before any request. Customer IDs and dates are never logged. Guide: https://clikgate.com/docs/identify-users.

## [2.0.0] - unreleased

### Breaking: track() removed in favour of goal()

- **Removed:** `track()` and app events are gone from Clikgate in favour of one method, `goal()`, for anything that happens in an app, website or server. A name that isn't set up as a goal yet still arrives (status `received`) and shows in the dashboard under "Seen from your app and website", ready to be counted. In this SDK that removes the generated app events resource (details under "Identity tokens, one goal() method" below): send `goal()` instead.

### Strict goal names
- With the organisation's "Allow unknown goal names" off, the API refuses a goal name that isn't set up with `422 unknown_goal`, and an archived goal with `422 goal_archived`. Both are `InvalidRequestError` (`getErrorCode()` is the reason) and final: never retried, never re-queued; background `goal()` passes them to `onError` as dropped. The SDK never checks names itself and never remembers the refusal.
- A `422` answered with the refusal body `{"status": "refused", "reason": ...}` (no error envelope) now maps to that reason instead of `http_422`; the body is the error's raw object.
- With debug logging on (the PSR-3 logger's `debug()`), each refusal logs "Goal `{name}` isn't set up in Clikgate" with the goal name only.

### Identity tokens, one goal() method

- **Added:** `\Clikgate\IdentityToken::create($customerId, ['appId' => …, 'secret' => …, 'issuedAt' => …])` (no API key needed) and `$clikgate->createIdentityToken($customerId, ['appId' => …])`: `base64url_nopad(HMAC_SHA256(secret, customerId . "." . issuedAt)) . "." . issuedAt`, the signer Clikgate verifies with, with no network call. The secret comes from `secret`, else (with `appId`) that app's entry in the `identitySecrets` option / `CLIKGATE_IDENTITY_SECRETS` (a JSON object), else the `identitySecret` option / `CLIKGATE_IDENTITY_SECRET`. Errors: `ConfigurationException` (`missing_identity_secret`, `invalid_identity_secrets`) and `InvalidRequestException` (`invalid_customer_id`: 1-255 characters of UTF-8; never echoed). PHP has no browser or mobile build, so there is no server-only check. Tested against the shared vectors in `server/conformance/vectors/identity-token-vectors.json`. Guide: https://clikgate.com/docs/identify-users.
- **Docs:** `identifyUser()` documents path B (no secret or token): your server calls `identifyUser(['appId' => …, 'installationId' => …, 'customerId' => …, 'label' => …])` with the installation ID the app sends at sign-in and at every signed-in app open, and skips the call when there is none.
- **Added:** `GoalStatus::Received` `received`: `goal()` / `goals.send` with a name that isn't ticked as a goal yet (or an archived goal) answers `200` with `status: "received"` and `reason` `not_counted_yet` (or `goal_archived`). It is a result, like `waiting` and `refused`: never an error and never retried.
- **Removed (generated API):** the app events resource (`$clikgate->api->appEvents` and `AppEventsApi`): List App Events (`GET /v1/app-events`), Report App Events (`POST /v1/apps/{app_id}/events`) and the Event rules operations (`/v1/apps/{app_id}/event-rules`). Clikgate has one method for anything that happens in an app, website or server, `goal()`; names not ticked as goals yet show in the dashboard's "Seen from your app and website". No released version ever had them (the generator drops them through `server/codegen/removed.mjs` until the backend's public document no longer lists them).

### Hashed email and phone for ad network matching

- **Added:** `Clikgate\HashForAds::hash(?string $email = null, ?string $phone = null)` → the goal options `hashedEmail`, `hashedPhoneE164`, `hashedPhoneDigits` (only those given), to merge into a goal's options. Pure and offline: the email is trimmed and lowercased (must contain `@`); the phone must start with `+` or `00` and be 7-15 digits starting with 1-9 (E.164). Bad input is a local `invalid_argument` (`param` `email` / `phone`, never echoed).
- **Added:** goal options `hashedEmail`, `hashedPhoneE164` and `hashedPhoneDigits` (wire `hashed_email`, `hashed_phone_e164`, `hashed_phone_digits`; `goal()`, `goals->send()`, batch events); `conversions->create()` takes the same wire fields. A value that isn't 64 lowercase hex characters is a local `invalid_hashed_identifier` (`param` = the wire field; the value is never echoed). The private-mode guard allows the three fields on goals and conversions; hashed values are never logged.
- Conformance op `hash_for_ads`.

### Keeping the click ID

- **Added:** `$clikgate->clickIds->keepRoute(['days' => 30, 'secure' => true, 'domain' => …])`: the `/cg/keep` route as a PSR-15 handler (`Clikgate\Psr15\KeepRouteHandler`) for the web script's `data-server-endpoint="/cg/keep"`. Safari, and every browser on iPhone, keeps a click ID saved by a script for up to 7 days (sometimes less); when your server saves it, it lasts as long as you choose, up to the browser's limit. Same-origin `POST` only (`Sec-Fetch-Site`, else `Origin` = host), a JSON body of at most 1 KB with matching `click_id` and `page_click_id`, `204` with `Cache-Control: no-store, private`; 400/403/405 otherwise; never a redirect, never echoed or logged. `days` must be 1-400 (`invalid_argument`). The framework-neutral core is `keepRouteCore()->respond($method, $headers, $body)`.
- **Added:** `$clikgate->clickIds->context($request)`: `clickId`, `keptBy` (`server_cookie`, `script_cookie`, `form` or null), `browserEngine` and `platform`, parsed from the `User-Agent` in the SDK (the User-Agent is never sent). Also `ClickIds::browserEngine()` and `ClickIds::platform()`.
- **Added:** goal options `keptBy`, `browserEngine` and `platform` (wire `kept_by`, `browser_engine`, `platform`), checked against their values locally (`invalid_argument`) and allowed by the private-mode guard.
- **Changed:** `persist()` (and `ClikgateMiddleware`) also sets the marker cookie `_cg_kept=s` after the click-ID cookie, with the same `Path`, `Max-Age`, `Domain`, `SameSite` and `Secure`, so the web script reports `kept_by: server_cookie`. New `markerHeader()`.
- Conformance ops `click_ids.keep` and `click_ids.context`.

### identifyUser, goal labels, App banners

- **Added:** `$clikgate->identifyUser(['clickId' => …, 'customerId' => …, 'label' => …])` → `POST /v1/people/identify`: at least one reference (a click, an app installation or a customer ID; with a click or installation the customer ID links it). Always verified, so it also satisfies a referral program's `require_identity_token`. Local `invalid_request` without a reference or with half an installation. In private mode the guard refuses the customer ID; `label` passes (the API needs "Allow labels in private mode", else `422 labels_off_in_private_mode`).
- **Added:** goals take `label` (the person's label, 1-80 characters; Growth and up), allowed by the private-mode guard.
- **Removed (generated API):** the app server-identify operation (`POST /v1/apps/{app_id}/identify`); use `identifyUser`. The Journeys API is now the App banners API (`AppBannersApi`, `app_banner_id`, `AppBanner*` types, type `full_screen`, webhooks `app_banner.published` / `app_banner.paused`); IDs keep the `jrn_` prefix.
- **Regenerated** from the current public OpenAPI (523 operations), including the share events, QR, referral map, single sign-on, people, customer cost).

### Breaking
- **Goal results carry the goal call's outcome.** A goal event's `status` is now a `GoalStatus` value: `counted`,
  `waiting` (a Payment goal waiting for its confirmation, or an event waiting for its click) or `refused` (with
  `reason`). The conversion state that `status` held before (`attributed`, `unattributed`, `rejected_bot`, …) is in
  the new `event_status`. Code that compared `$event['status']` with `'attributed'` must read `event_status`, or test
  `GoalStatus::tryFrom($event['status']) === GoalStatus::Counted`.
- Goal management (`api->goals->*`): the goal object has `kind` and `suggest_payment` instead of `confirmation`;
  `updateGoal` takes `kind` and `confirm_kind_change`.
- Removed `Goals::idempotencyKey()` (deprecated and unused since 1.1.0).
- There is no separate payment method in the web script or the app SDKs any more: a website or app reports a payment
  with `goal()` on a Payment goal. The server helpers below are unchanged.
- Payment confirmations need the Starter plan or above: Free gets `403 plan_feature_unavailable` (was
  `plan_upgrade_required`).

### Added
- **Private mode allows `consent`** (the four-purpose consent object) on goals, batch items and conversions, as the API does; it was refused locally before. Payment confirmations also allow the API's structural `refund_id` and `source_plugin` (through `extra`).
- `conversions->create()` on a Payment goal returns the goal event array (`'object' => 'goal_event'`). Send `provider` and the payment reference there; a server Payment goal has no default provider (`422 payment_goal_needs_confirmation` with `missing`).
- Backed enums `Clikgate\Enum\GoalKind` (`GoalKind::Payment`), `GoalStatus` (`GoalStatus::Counted`) and `Provider`
  (`Provider::Paystack`), generated from the API's OpenAPI document. `Provider` lists every payment gateway, plus
  `shopify`, `woocommerce` and `custom`.
- The `provider` goal option (`goal()`, `goals->send()`, batch events): a `Provider` or a provider-key string (a newer
  gateway). A malformed one throws `InvalidRequestException` `invalid_provider` locally. Private mode allows it.
- `payments->confirm(['provider' => Provider::Paystack, ...])` takes a `Provider` or a string.
- Goal events carry `goal_kind`, `value_ignored`, `event_status` and `payment` (a Payment goal sent by your server
  becomes a trusted confirmation).
- Conformance suite `compat`: unknown response fields and enum values are ignored and kept.
- **Payments confirmed by your server (SPEC section 22):** `$clikgate->payments->confirm([...])` (`POST /v1/payments/confirmations`). There are also helpers that build the body from a gateway's verified response: `fromPaystack()`, `fromFlutterwave()`, `fromMonnify()` and `fromStripe()`, with pure `buildFrom*()` variants. They read only the reference, status, amount, currency, time, test flag and `cg_click_id`. Amounts are exact decimals and never floats, and raw JSON text is parsed without losing digits. Local validation, the private-mode guard (kind `payment_confirmation`) and the `unrecognised_payment_response` warning are included. Conformance suite `payments`.

### Changed
- **Fraud rules and the fraud test lab (2026-10-28):** the generated API layer is regenerated (757 operations; 461 kept). New fraud rules operation (`GET /v1/fraud/rules`, `FraudRulesDetailResponse`, plans with fraud insights). `FraudSampleResponse` (`createFraudSample`) no longer has `score` or `threshold`, `reasons` is `{rule, name}[]` (`FraudSampleReason`) and `FraudSamplePlanOutcome` has no `threshold`. These are removals from a response type.

## [1.1.0] - unreleased

### Added
- **Metadata filters:** `metadata` on the typed `api->links->listLinks`, `api->analytics->analyticsSummary`, `analyticsTimeseries`, `topLinks` and `openInAppAnalytics` methods and on `links->list` / `listPage`. A map such as `['seller_id' => 'sel_ada']` is sent as `metadata[seller_id]=sel_ada` (SPEC section 21). The API reads these from the raw query string, so the codegen adds the parameter (`codegen/filter.mjs`).
- **Webhook `subscription.updated`:** documented in SPEC section 20; it carries the subscription with `add_ons`, `change` and `add_on_key`. `type` stays a plain string, so nothing else changes. Conformance `webhooks.valid.subscription_updated`.
- The generated `api->*` layer is regenerated from the final `openapi.json` (756 operations; 460 kept). `end_goal_value` comes back as decimal strings per currency next to `end_goal_value_minor`.
- Goal events returned by `goals->send()` and the batch carry `value_minor` and `reversed_value_minor` (int) next to `value` and `reversed_value` (decimal strings), as the API returns them; nothing is converted to float.

### Changed
- `goals->send()` and `goal()` in sync mode send a random UUID v4 `Idempotency-Key` per call, reused across that call's retries, instead of `sha256(goal:reference)`. The API dedupes goal events by goal and reference itself, so a resend still never counts twice. The `idempotencyKey` request option still overrides the key.

## [1.0.0] - unreleased (first release)

### Added
- `Clikgate\Clikgate`: `goal()` (never throws; `sync`, `after_response` and `background` modes), `goals->send()`, `sendBatch()`, `reverse()`, `flush()`, `close()`.
- `conversions->create()` / `reverse()`, `links->create()`, `get()`, `update()` (`202` change requests, `LinkLockedException`), `list()` (lazy generator), `listPage()`, `qr()`, `clicks->get()`.
- Click IDs: `clickIds->fromRequest()` (PSR-7, Symfony/Laravel or globals), `isValid()`, `cookieHeader()`, `persist()`, `fromPaymentMetadata()`.
- `Webhooks::verify()` and `verifyAny()`.
- The private-mode guard, typed exceptions, decimal-string money, retries with full jitter and `Retry-After`, deterministic goal idempotency keys.
- `$clikgate->api->*`: every API-key operation, generated from openapi.json.
- `Clikgate\Psr15\ClikgateMiddleware`.
- Transports: ext-curl (timeouts, proxies) or any PSR-18 client via `php-http/discovery`.
