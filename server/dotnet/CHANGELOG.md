# Changelog: Clikgate, Clikgate.AspNetCore and Clikgate.Signing (.NET)

All notable changes to these packages, which are released together. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the packages use [semantic versioning](https://semver.org/). Deprecations are announced at least 6 months ahead, and .NET versions are dropped only after their end of support.


## [Unreleased]

### Creator programme

- **Added:** `client.CreatorProgramme` to approve, reject, hold and reverse creator earnings, confirm in-app rewards, link creators to your app's users and add statement notes. Also lists earnings and creators.
- **Added:** settings and reads: `GetLinkedUserAsync`, `ListStatementAdjustmentsAsync`, `GetDecisionSettingsAsync` / `UpdateDecisionSettingsAsync`, `GetMilestonesAsync` / `UpdateMilestonesAsync`.
- **Added:** `RejectReason` and `DeliveryFailReason` constants, the parameter records and the `Creator…` records.
- **Added:** `AsCreatorReward()`, `AsCreatorCommission()`, `AsCreator()`, `AsCreatorUserLink()` and `AsCreatorMilestone()` on webhook events, plus nine new `EventType` constants.

## [2.8.0] - 2027-01-01

### Custom referral codes

- **Added:** `client.ReferralCodes`: `CreateAsync(CreateReferralCodeParams)`, `ListAsync(ListReferralCodesParams)` (every page, an `IAsyncEnumerable`) and `ListPageAsync`, `GetAsync`, `UpdateAsync(id, UpdateReferralCodeParams)`, `DisableAsync`, `EnableAsync`, `CheckAsync(code)` and `SuggestAsync()`. Codes you make by hand inside a referral programme, for a person, a partner or a campaign, each with its own short link and QR code, dates, a use limit, platforms and countries. On `IClikgateClient`.
- **Added:** `ReferralCodeOwner.Customer(customerId, displayName)` (sent as `customer_user_id`), `.Referrer(id)`, `.Partner(id)`, `.Campaign(name)` and `.CampaignReferrer(id)`. Customer IDs and owner names are never logged.
- **Added:** `UpdateReferralCodeParams` sends only the properties you set; `ValidFrom`, `ValidUntil`, `MaxUses` or `Label` set to null clears it. `ValidFrom` and `ValidUntil` take a `DateTimeOffset`, a `DateTime` or an RFC 3339 string.
- **Added:** records `ReferralCode`, `ReferralCodeOwnerInfo`, `ReferralCodeCreator`, `ReferralCodeStats`, `ReferralCodeRevenue`, `ReferralCodePage`, `ReferralCodeCheck` and `ReferralCodeSuggestion`. Revenue stays in minor units.

### Rich push from your own server

- **Added:** `message.Push.Rich` (`RichPush`): the rich push design of a push your server sends, with the values your server filled for it; null for a plain push. `RichPush.Data(message)` gives the add-on's data fields, the APNs keys and the collapse ID (a `RichPushData`) for your send function. A plain push is unchanged.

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

- **Added:** `clikgate.Api.InAppMessages.FetchInAppMessageWithdrawalAsync(messageId)`: whether an ended or archived message's withdrawal notice is signed. `state` is `none`, `waiting_for_signature`, `waiting_for_approval`, `signed`, `refused` or `signer_needs_update`; a value this release doesn't list is kept as sent.
- **Added:** ending or archiving a message that running flows still use answers `409 inapp_message_used_in_flows` (a conflict error; the flows are in the error's raw body under `flows`). `EndInAppMessageAsync` and `ArchiveInAppMessageAsync` take `query` (with `confirm_used_in_flows`) after the cancellation token, so existing calls are unchanged. Ending and archiving are permanent on phones once the withdrawal notice is signed; pausing is the one that can be undone.
- **Added:** a message's own limit above the organisation's is `422 limit_above_organisation` on create and update.
- **Added:** `clikgate.Api.Inbound`: `RotateInboundEndpointTokenAsync`, `SetInboundSigningSecretAsync` and `RemoveInboundSigningSecretAsync`.
- **Added:** require attestation for an app with `clikgate.Api.Apps.UpdateSdkSettingsAsync` with `attestation` `{"require": true}`: the API merges it into the app's other attestation settings.
- **Added:** generated types for goal trust (`goal_trust`, `goal_source`) on earnings and the customer trail, and for the app that sent a link open (`open_source_kind`). Values a release doesn't list are kept as sent.

### Hardening

- **Changed:** an idempotency key of your own must be 1 to 255 visible ASCII characters, with no space or line break. Any other key is refused with `invalid_argument` (param `idempotency_key`) before a request is sent. Keys the SDK makes itself already fit.
- **Changed:** an ID passed to a method can't be `.` or `..`: it is refused with `invalid_argument` before a request is sent, because an HTTP client or a proxy would resolve it to another endpoint.
- **Changed:** `ToString()`, a debugger's view and a JSON serialiser never show the API key or an identity secret of a client or its options.
- **Docs:** an `HttpClient` of your own must not follow redirects (`AllowAutoRedirect = false` on its handler): a followed 307 or 308 sends the request body to the new address. The built-in client never follows one.
- **Docs:** put `cg_click_id` in the payment gateway's metadata when you start each payment, so the gateway's own confirmation names the click and a report from a website or an app can't claim someone else's payment. The end-to-end samples do this.

## [2.6.0] - 2026-12-21

### Messages your server sends

- **Added:** `client.Messages` (on `IClikgateClient`, types in `Clikgate.Messaging`): a flow's email and SMS steps ask your own server to send; its push step can too, when you don't want Clikgate to hold your push keys. `SetVariables(new MessageVariable(name, description))`, `OnValues(fn)`, `OnContact(fn)` and `OnSend(MessageChannel.Email, fn)` set your functions; `Connect()` asks Clikgate for messages over an outgoing connection, with no route and no open port, and `DisconnectAsync(timeout)` stops it; `Handler(secret)` is the webhook route for serverless backends, and `HandleEventAsync(ev)` answers an event you verified yourself. Your variables are filled and your contacts are found on your server: addresses, phone numbers, names and values never go to Clikgate, and the SDK never logs them. Needs an API key with the scope `messages:send`.
- **Added:** `Clikgate.AspNetCore`: `AddClikgateMessages()` with the services `IMessageValues`, `IMessageContact` and `IMessageSender<TMessage>` (a scope per message), the settings `Clikgate:Messages:*`, and `MapClikgateMessages()` for the webhook route. The application connects when it starts and sends the messages in hand before it stops.
- **Added:** `SendOutcome`: what a send function returns: `Accepted()`, `Skipped(code)`, `Failed(code)` or `Retry(code, after)`, with the codes in `OutcomeCodes`. A send function may also return a `bool`, or nothing. One that throws or passes `SendTimeout` is `failed`, never sent again.
- **Added:** `Messages.Fill(content, values, format)`: fills variables in one pass, escaping them for `FillFormat.Html`. Throws the new `MissingVariablesException` (`Names`). A value that holds a link (a bare domain or IPv4 address too), or makes one together with another value or the text next to it, counts as missing. So does one that stands in an HTML tag, but for a quoted `alt` or `title`, or that could end an HTML comment.
- **Added:** `Messages.OptOutAsync(customerId, channel)`, `OptInAsync(…)`, `ReportOptOutsAsync(items)`, `GetOptOutsAsync(customerId)` and `ReportDeliveryAsync(items)`; `DeclareAsync()`, `StartAsync(id, leaseId)` and `ResultAsync(…)` for applications that do a part themselves. Each start says which attempt it is, so a delivery that reaches two of your servers is sent once.
- **Added:** with message signing on, the server also tells Clikgate the domains of its signing settings (`web.domains`, `web.link_domains`), so a message with a link it would refuse can't be published.
- **Added:** the client option `Messages` (`VariableStyle`, `ValuesTimeout`, `SendTimeout`, `Concurrency`).
- **Added:** the `send_request.failed` webhook: `ev.AsSendRequestFailure()` (`SendRequestFailure`: the message's ID, its channel, flow and step, and `code`, why it wasn't sent); null for any other event. The event types `EventType.SEND_REQUEST_CREATED` and `EventType.SEND_REQUEST_FAILED`; `send_request.created` goes to the messages route or `HandleEventAsync`.
- **Added:** `clikgate.Api`: the API's methods for sending messages, and the query parameter `version_id` on a flow's breakdown, A/B tests, A/B test breakdown and export.
- **Changed:** `CloseAsync`, disposing the client and the host's stop also wait, within their timeout, for the messages your server is sending. Message signing behaves as before.

### One version of a flow in every report

- **Added:** `Flows.AbTestsAsync` and `BreakdownAsync` take the `VersionId` of a `FlowReportParams` (until now it was left out), `FlowExportParams` has `VersionId`, and `AbTestBreakdownAsync` has an overload with `versionId`: the numbers of one version of a flow. Left out, a report covers every version, and existing calls work as before.

### Retention and revenue reports

- **Added:** `clikgate.Api.Analytics`: `PayingRetentionAsync` (how many new paying customers pay again in later months), `RevenueSoFarAsync` (revenue so far by join date) and `CompareSourcesAsync` (sources side by side).
- **Added:** `RetentionAsync` takes the filters `platform`, `media_source` and `source_group`, and `uninstalls`; `CohortRevenueAsync` takes `existing_users`. Uninstall rows carry the source group and the uninstalls before a payment.

### Segment sizes

- **Changed:** `Segment.Size`, `GroupMembersChange.Size` and a segment summary's sizes, `joined` and `left` are always the exact numbers the API sends, 0 to 9 too, and a segment's sample has up to 10 members at any size. The types are the same.

## [2.5.0] - 2026-12-19

### Push sent by Clikgate

- **Added:** `client.Push` (on `IClikgateClient`): `GetSendingStatusAsync(appId)` (`PushSendingStatus`: `ClikgateSends`, `UninstallChecks`, `Credentials` of `PushCredentialState`, `CanTurnOn`, `DevicesWithToken`, `TokensDeleteAt`, `Last7Days` as `PushDeliveryCounts`) and `UpdateSendingAsync(appId, new UpdatePushSendingParams { ClikgateSends })` (only the settings you set are sent; returns the stored `PushSendingSettings`). Sending is off until you turn it on, and turning it on needs a stored key that isn't marked invalid (`push_credentials_missing`).
- **Added:** the app's push keys: `SetApnsCredentialsAsync(appId, ApnsCredentialsParams)` (`KeyId`, `TeamId`, `Topic`, `P8`, and optionally `Environment`), `SetFcmCredentialsAsync(appId, FcmCredentialsParams)` (`ProjectId`, and `ServiceAccountJson` as the file's text or the parsed file: a `JsonObject`, a `JsonElement` or a dictionary, sent as given), `ListCredentialsAsync(appId)` (`PushCredentialList`), `DeleteCredentialsAsync(appId, provider)` and `TestCredentialsAsync(appId, TestPushCredentialsParams)` (`Provider`, `Token` of your own test device, and optionally `ValidateOnly`; returns `PushTestResult`). A `PushCredential` says which key is stored and whether it works, never the key. Providers are `PushProvider.Apns` and `PushProvider.Fcm`; providers, statuses and results are plain strings. `UpdateSendingAsync` and `TestCredentialsAsync` send a random idempotency key, reused across retries; the key uploads (PUT) and `DeleteCredentialsAsync` send none, like every PUT and DELETE. An empty app ID, field, provider or token is `invalid_argument` (param: the wire name) before anything is sent. The p8 key, the service account and the device token are never logged, never put in the SDK's error messages and never shown by the parameter records' `ToString()`.
- **Added:** `client.Flows.PushResultsAsync(flowId, stepId = null)`: delivery counts per push step (`FlowPushResults` of `FlowPushStepResult`: `Delivered`, `Failed`, `Pending`, `Opened`, `FailedByReason`).
- **Added:** the `app.push_credentials_invalid` webhook: `ev.AsPushCredential()` (`PushCredential` with `Status` `invalid` and `LastError`; `provider_reason` and `http_status` stay in `ev.Data`).

### Uninstalls reported by your server and cart events from your server

- **Added:** `client.Installations`: `ReportUninstalledAsync(installationId, ReportPushResultParams)`, `ReportStillInstalledAsync` and `ReportNoPushTokenAsync` (`AppId`, and optionally `ObservedAt`, `Provider`, `CheckRequestId`; each sends a batch of one and returns its `PushResultOutcome`), `ReportPushResultsAsync(items)` (up to 500 `PushResultItem` records: `AppId`, `InstallationId`, `Result`, and optionally `ObservedAt`, `Provider`, `CheckRequestId`; returns `PushResults`) and `GetCheckRequestAsync(requestId)` (`UninstallCheckRequest` with its `Status` and the answers). Your server sends pushes with its own Apple and Firebase credentials and tells Clikgate what they answered: no push key or device token goes to Clikgate, and no method takes one. `ObservedAt` is a `DateTimeOffset` or `DateTime` (sent in UTC) or an RFC 3339 string (sent as given); unset, it is now. No items, an empty installation ID or `AppId` (`invalid_argument`, with the `Index` for items) and more than 500 items (`too_many_items`) are refused before anything is sent. Installation IDs are never logged or put in the SDK's error messages. Both are on `IClikgateClient`.
- **Added:** the static helpers `Installations.PushResultFromApns(status, body)` and `Installations.PushResultFromFcm(error)` read Apple's and Firebase's answer to one push: `unregistered`, `delivered` or `other` (`PushResult.UNREGISTERED`, `DELIVERED`, `OTHER`). Report `unregistered` with `ReportUninstalledAsync` and `delivered` with `ReportStillInstalledAsync`; never report `other`.
- **Added:** the `installation.uninstall_check_requested` webhook: `ev.AsUninstallCheckRequest()` (`UninstallCheckRequest` with `UninstallCheckInstallation`s: installation IDs only, never device tokens or customer IDs) and `EventType.INSTALLATION_UNINSTALL_CHECK_REQUESTED` (110 event types). Answer each installation with the request's `Id` as `CheckRequestId` before `RespondBy`.
- **Added:** `Install.UninstallSource` (`clikgate_push` or `server_report`).
- **Added:** `client.Carts.ReportEventsAsync(ReportCartEventsParams)`: cart events from your server (`CustomerId` or `ClickId`, `Consent`, and `Events` of `CartEvent` records: `EventId`, `Type` (`add_to_cart`, `remove_from_cart`, `cart_viewed`, `checkout_started`), and optionally `ProductId`, `Quantity`, `UnitAmountMinor`, `Currency`, `OccurredAt`), returning `CartEventsResult` (`Accepted`, `Duplicates`, `Dropped`, `NotStored`). No events is `invalid_argument` before anything is sent; in private mode the API refuses `CustomerId` (`PrivateModeFieldRejectedException`). The customer ID is never logged.
- **Changed:** `client.Api` is regenerated from the current API: push results, uninstall check requests and server cart events.
- **Added:** `clikgate.Installations.GetUninstallTrackingAsync(appId)` (`UninstallTrackingStatus`) and `UpdateUninstallTrackingAsync(appId, new UpdateUninstallTrackingParams { Enabled, ServerReports, ServerCheckRequests, ClikgatePush })` (`ClikgatePush` is `ClikgatePushChoice.On`, `Off` or `FollowKeys`; only the settings you set change; returns the stored `UninstallTrackingSettings`). No setting, or another `ClikgatePush`, is `invalid_argument` before anything is sent.
- **Added:** an install's `uninstall_source` can also be `clikgate_message_push` (an "unregistered" answer to a flow push Clikgate sent for you).

### Signing

- **Fixed:** when several threads checked or made an Ed25519 signature as the very first one in a process, some of them could run before the `Clikgate.Signing` package was found: a good signature was then refused, or the keys were reported as needing the package. They now wait for the first one to find it.

## [2.4.0] - not published separately (included in 2.5.0)

### Flows, website messages, discount code lists and customer imports

- **Added:** `client.Flows`: `ListAsync(ListFlowsParams)` (every page, an `IAsyncEnumerable`) and `ListPageAsync`, `GetAsync`, `CreateAsync(CreateFlowParams)`, `UpdateAsync(id, UpdateFlowParams)`, `ArchiveAsync`, `CheckAsync` and `PublishAsync` (`PublishFlowParams`), `ApproveAsync`, `RejectAsync(id, reason)`, `PauseAsync`, `ResumeAsync`, `DuplicateAsync`, `VersionsAsync`, `GetVersionAsync`, `RestoreVersionAsync`, `AddPeopleAsync(id, customerIds)`, `AddSegmentAsync(id, segmentId)`, `RemovePeopleAsync`, `RemoveEveryoneAsync`, `ResultsAsync` and `PerformanceAsync` (`FlowReportParams`), `AbTestsAsync`, `AbTestBreakdownAsync`, `PickAbTestWinnerAsync`, `BreakdownAsync` (`ReportPeriod`) and `ExportAsync` (`FlowExportParams`; the CSV as text). Customer IDs go in the request body only and are never logged.
- **Added:** `client.WebsiteMessages`: `ListAsync`/`ListPageAsync` (`ListWebsiteMessagesParams`, with `Status` and `Q`: name contains, any case), `GetAsync`, `CreateAsync(CreateWebsiteMessageParams)`, `UpdateAsync(id, UpdateWebsiteMessageParams)`, `ArchiveAsync`, `VersionsAsync`, `ChecksAsync`, `PublishAsync`, `ApproveAsync`, `PauseAsync`, `EndAsync`, `DuplicateAsync`, `RejectAsync`, `PickWinnerAsync(id, variant)`, `ResultsAsync` and `AbBreakdownAsync`.
- **Added:** `client.DiscountCodeLists` (`ListAsync`, `GetAsync`, `CreateAsync`, `UpdateAsync`, `DeleteAsync`, `AddCodesAsync(id, codes)`; codes are never logged) and `client.CustomerImports` (`ImportRowsAsync(rows)` with the `ImportRow` and `ImportPayment` records, `ListAsync`, `GetAsync`). All four are on `IClikgateClient`.
- **Added:** periods (`From`, `To`) take a `YYYY-MM-DD` string, a `DateOnly` (.NET 6 and later) or a `DateTime`.
- **Added:** records `FlowListItem`, `FlowPage`, `Flow`, `FlowApproval`, `FlowCheck`, `FlowProblem`, `FlowVersionList`, `FlowVersion`, `FlowPeopleResult`, `FlowResults`, `FlowTotals`, `ReasonCount`, `TrendPoint`, `FlowLift`, `FlowPerformance`, `StepPerformance`, `StepOutcomeCount`, `ArrowPerformance`, `FlowAbTests`, `AbTestResult`, `AbPathResult`, `AbTestBreakdown`, `AbCategoryRow`, `AbCategoryPath`, `FlowBreakdown`, `BreakdownRow`, `WebsiteMessage`, `WebsiteMessagePage`, `WebsiteMessageVersionList`, `WebsiteMessageVersion`, `WebsiteMessageChecks`, `WebsiteMessageProblem`, `WebsiteMessageResults`, `WebsiteResultTotals`, `WebsiteResultRow`, `WebsiteMessageAbBreakdown`, `WebsiteBreakdownRow`, `WebsiteBreakdownPath`, `DiscountCodeList`, `DiscountCodeListList`, `DiscountCodeUpload`, `CustomerImport` and `CustomerImportList`. Counts of people are `int?` (null when 1 to 9 or hidden), rates `double?`, and `Hidden` maps each null number to `fewer_than_10` or `withheld`.
- **Added:** webhook events `flow.entered`, `flow.exited`, `flow.converted`, `flow.step_failed` and `flow.action`: `ev.AsFlowEntry()`, `ev.AsFlowConversion()`, `ev.AsFlowStepFailure()` and `ev.AsFlowAction()` (records `FlowEntry`, `FlowConversion`, `FlowStepFailure`, `FlowAction`), and `EventType.FLOW_ENTERED`, `FLOW_EXITED`, `FLOW_CONVERTED`, `FLOW_STEP_FAILED`, `FLOW_ACTION` (109 event types).
- **Added:** `WebsiteMessages.VersionsAsync` returns a typed `WebsiteMessageVersionList` (`WebsiteMessageVersion`: `Id`, `MessageId`, `Version`, `Snapshot`, `PublishedBy`, `ApprovedBy`, `CreatedAt`, `Livemode`) and `ChecksAsync` a typed `WebsiteMessageChecks` (`Ready`, `ApprovalRequired`, `Problems` of `WebsiteMessageProblem` with `Path`, `Code`, `Message`, `Severity`, `LanguageSummary`, `Livemode`).
- **Changed:** `client.Api` is regenerated from the current API: it gains the flow, website message, discount code list and customer import operations.

## [2.3.0] - 2026-12-18

### Customers and segments

- **Added:** `Customers.SetTagsAsync(customerId, add, remove)` (`Customer.Tags`) and `Customers.ExportAsync(ExportCustomersParams)`, which returns the Customer Trail CSV as text.
- **Added:** manual groups: `CreateSegmentParams.Kind = "manual"` (no rules), `Segments.AddMembersAsync(id, customerIds)` and `Segments.RemoveMembersAsync(id, customerIds)`, which return a `GroupMembersChange`. `Segment.Kind` is `rules` or `manual`.
- **Added:** `client.QuestionAnswers`: `ListAsync(messageId, …)` and `ListPageAsync(messageId, questionId, limit, startingAfter)`, `LookupAsync(customerId, …)`, `SummaryAsync(messageId)` and `ExportAsync(messageId)` (CSV text), with the `QuestionAnswer`, `QuestionAnswerPage`, `QuestionSummary`, `QuestionResult`, `OptionResult` and `AnonymousQuestionResult` models.
- **Added:** `Customers.ListTagsAsync()` (the tags in use, `TagList` of `TagCount`), `CustomerFilters.Tag` on `ListAsync`, `ListPageAsync` and `ExportAsync`, and `ExportCustomersParams.Columns` as the generated `ExportColumn` enum (`ColumnNames` for wire strings).
- **Added:** `QuestionAnswers.LookupAsync(customerId, …)` walks every page (an `IAsyncEnumerable`); `QuestionAnswers.LookupPageAsync(customerId, messageId, limit, startingAfter)` gives one page.
- **Added:** the README names the new error codes: `invalid_tag`, `tag_not_allowed`, `no_tags`, `too_many_tags`, `invalid_columns`, `manual_group_rules`, `not_a_manual_group`, `question_blocks_unavailable`, `tap_to_reveal_unavailable` and `invalid_cursor`.
- **Changed:** `SegmentSummary.Last7Days` and `Last30Days`: `joined` and `left` are null when 1 to 9.
- **Changed:** the generated `Api` layer follows the current public API (also `hidden` and `previous_hidden` on the ad platform comparison rows).

## [2.2.0] - 2026-12-18

### Consent before the click-ID cookie

- **Changed:** a website visit without consent never gets credit for a sale, so the SDK uses the `_cg_<param>` cookie only when the visitor allowed attribution or doesn't need to. Without a consent decision it follows the edge rule: the cookie is used when the web script marked it with `_cg_ok=1`, or when the visitor's country (from `CF-IPCountry`, `CloudFront-Viewer-Country` or `X-Vercel-IP-Country`) is unknown or outside the EEA, the UK and Switzerland. A visitor in Nigeria, or behind a server that adds no country header, is handled exactly as before. The query parameter and the `Clikgate-Click-Id` header are not affected.
- **Added:** overloads that take your consent decision (`bool? consent`: `true` the cookie may be used, `false` it is never read or written, `null` the edge rule): `ClickIds.FromRequest(url, header, consent)`, `ClickIds.Context(url, header, consent)` (each also with a header dictionary), and `ClickIds.Persist(appendHeader, clickId, options, consent)`, which returns `true` when it wrote the cookie and with `consent: true` also writes `_cg_ok=1`. The existing methods are unchanged.
- **Added:** `ClickIds.CookieAllowed(header, consent)`, `ClickIds.EdgeCountry(header)`, `ClickIds.ConsentMarkerHeader(options)`, `ClickIds.ConsentMarker` and `ClickIds.ConsentCountries`.
- **Added:** `ClickIdMiddlewareOptions.Consent`, a `Func<HttpContext, bool>`: without consent `UseClikgateClickId()` neither reads nor writes the cookie (a click ID in the query string or the header is still exposed), and with consent it also writes `_cg_ok=1`. `HttpContext.GetClikgateContext()` follows the middleware's decision; `GetClikgateClickId(consent)` and `GetClikgateContext(consent)` take one directly.
- **Changed:** with `"attribution": "allowed"` in the body (the current web script sends it only when the visitor allowed attribution or doesn't need to) the `/cg/keep` route sets three cookies: the click ID, `_cg_kept=s` and `_cg_ok=1`. A web script from before this change sends no statement: consent is then unknown, and the edge rule decides on the request (the `_cg_ok=1` cookie, else the visitor's country): outside the EEA, the UK and Switzerland it keeps the click ID exactly as before (no `_cg_ok`); inside them it answers `400` and sets nothing. Any other value gets `400`.

### Customers and segments

- **Added:** `client.Customers`, the Customer Trail by your own customer ID: `GetAsync(customerId)`, `ListAsync(ListCustomersParams)` and `ListPageAsync(…)` (filters with `CustomerFilters`, a saved view, sort, paging), `TimelineAsync(customerId, CustomerTimelineParams)`, `SetAttributesAsync(customerId, attributes)`, `DeleteAsync(customerId)` and `GetDeletionAsync(deletionId)`. Customer IDs are always sent in the request body, never in a URL, and the SDK never logs them or puts them in its own exception messages.
- **Added:** `SetAttributesAsync` takes up to 50 attributes per customer; a null value removes one. The API refuses values that look like an email address, a phone number, a BVN or NIN, a card or bank account number, and names such as `name`, `email` or `phone` (`attribute_not_allowed`).
- **Added:** `client.Segments`: `ListAsync()`, `GetAsync(id)`, `CreateAsync(CreateSegmentParams)`, `UpdateAsync(id, UpdateSegmentParams)` (only the properties you set are sent; null clears the description), `DeleteAsync(id)`, `MembersAsync(id)` and `MembersPageAsync(id, …)`, and `SummaryAsync(id)`. Both are on `IClikgateClient`, so `Clikgate.AspNetCore` gives them through DI.
- **Added:** records `Customer`, `CustomerPage`, `CustomerTimeline`, `TimelineEntry`, `CustomerDeletion`, `Segment`, `SegmentList`, `SegmentMember`, `SegmentMemberPage`, `SegmentSummary`, `CustomerStatusChange` and `SegmentMembership`.
- **Added:** webhook events `customer.status_changed`, `segment.entered` and `segment.left`: `ev.AsCustomerStatusChange()` and `ev.AsSegmentMembership()`, and `EventType.CUSTOMER_STATUS_CHANGED`, `SEGMENT_ENTERED`, `SEGMENT_LEFT`. `EventType` also lists the in-app message events `INAPP_MESSAGE_PUBLISHED`, `INAPP_MESSAGE_PAUSED` and `INAPP_MESSAGE_ENDED`.
- **Changed:** `client.Api` is regenerated from the current API: it gains the Customer Trail, segments, in-app messages and message signing operations.

### Message signing

Your own server signs every in-app message before it can be published; your app shows only messages that carry a signature from your keys. This SDK carries the signing core (`Clikgate.Signing` namespace) and passes every file of the shared signing vectors. The text rules use the fixed folding and character tables of the vectors (`fold.json`, `data.json`, embedded as they are), never the runtime's Unicode data, so a text gets the same answer on .NET Framework, .NET 8 and .NET 10. Texts are also checked as a phone shows them: in every order a screen sets a text with right-to-left letters, and with placeholders replaced by their fallback texts. The approval callback answers with the hash its own tool stored (`view.Approve(storedHash, approver)`); a preview is signed for half an hour from signing, and the answer carries the signed texts (`signed_documents`); `limits.max_start_days` and `start_too_far` bound how long before its start a message is signed.

- **Added:** signing turns on by itself when `CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY` and `CLIKGATE_SIGNING_TEST_KEY` are set: the client signs over an outgoing connection with its own API key and `HttpClient`, and each request is signed once with several servers running. Without keys nothing changes.
- **Added:** `ClikgateOptions.Signing`: `Key`, `BackupKey`, `TestKey` (secret keys or key vault references `gcp-kms://`, `aws-kms://`, `azure-kv://`), `Rules` (the settings file's path, a dictionary, or `SigningRules`), `RequestKey`, `AllowedIps`, `TrustedProxies`, `Approve`, `OnDecision` and `Enabled`. Keys in code win over the environment.
- **Added:** `ClikgateClient.Signing`: `Handler()` (the signing route; with signing off it answers `503 signing_off`), `ApprovalsHandler()`, `RevokeAsync(SigningKeyRole.Live)` (sends the notice; `SubmitRevocationAsync(notice)` sends it again), `Status()` and `IsOn`.
- **Added:** `Clikgate.AspNetCore`: `app.MapClikgateSigning("/clikgate/sign")` (mapped whether or not keys are set), `app.MapClikgateSigningApprovals(…)`, and the `Clikgate:Signing:*` configuration.
- **Added:** the `Clikgate.Signing` package: Ed25519 from Bouncy Castle (`BouncyCastle.Cryptography`), which the client finds by itself. The `Clikgate` package's own dependencies don't change; ECDSA P-256 uses `ECDsa`.
- **Added:** `ClikgateLogLevel.Info`, used only for the signing start-up line (`signing_on`, key IDs only); the default `Trace` logger writes it with `TraceInformation`. `ServerSdkConfig.OrganizationId`.

### The default referral programme, programme archive and restore, one new user one programme

- **Added:** `Referrals.GetOrCreateDefaultReferrerAsync(GetOrCreateReferrerParams)` gets or creates the referrer in your organisation's default programme without its ID (`POST /v1/referral-programs/default/referrers`). Every organisation has a default programme in Live and one in Test, covering the website and every app. With `AppId`, that app's own default programme is used when it has one, and the referrer's link opens that app.
- **Added:** `GetOrCreateReferrerParams.AppId`, also for `GetOrCreateReferrerAsync` (the app the referrer's link opens; one of the programme's apps).
- **Added:** `Referrals.ArchiveProgramAsync(programId)` (the API's `DELETE`: a programme is never deleted), `RestoreProgramAsync` (back paused), `PauseProgramAsync`, `ResumeProgramAsync` and `MakeDefaultProgramAsync(programId, appId: null)`, each returning the new record `ReferralProgram` (`IsDefault`, `DefaultForAppId`, `Locked`, `ArchivedAt`, `Qualification` that is null while not set, `Reward`).
- **Added:** `Referral.WinningReferralId` / `WinningProgramId` for status `already_referred`: a new user is credited in the first programme whose link or code they used, and a later attempt elsewhere earns nothing.
- **Added:** the `referral.already_referred` webhook: `EventType.REFERRAL_ALREADY_REFERRED` and `event.AsAlreadyReferred()` → `ReferralAlreadyReferred` (the attempt's IDs and the referral and programme that got the credit). An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically.
- **Added:** the new error codes `program_paused`, `program_archived`, `no_destination`, `default_program`, `default_program_apps`, `qualification_not_set` (all `ConflictException`), `owner_or_admin_required` (`PermissionException`) and `unknown_app` (`InvalidRequestException`) are documented.
- **Changed:** the generated `Api` layer is regenerated from the current public API, which adds the operations behind the methods above.
- **Changed:** `Clikgate` and `Clikgate.AspNetCore` move to 2.2.0, with the other server SDKs.

### Your customer ID on confirmed payments

- **Added:** `PaymentConfirmParams.CustomerId` and `PaymentHelperOptions.CustomerId`: your customer ID, so repeat payments from the same customer are recognised and their first payment is counted once (sent as `customer_id`, 1-128 characters; refused in private mode).

### Hashed email for ad network matching

- **Fixed:** `HashForAds.Hash` lowercases a capital sigma `Σ` at the end of a word to `ς`, as JavaScript, Python and the other Clikgate SDKs do (Unicode's Final_Sigma rule), so `ΟΔΟΣ@EXAMPLE.COM` gives the same `hashed_email` as `οδος@example.com` in every SDK. `ToLowerInvariant()` gave `σ`, so such an email hashed differently.
- **Fixed:** `HashForAds.Hash` lowercases `İ` (U+0130) to the two characters `i` + U+0307, as JavaScript, Python and the other Clikgate SDKs do, so `İSTANBUL@EXAMPLE.COM` gives the same `hashed_email` as `i̇stanbul@example.com` in every SDK. `ToLowerInvariant()` left `İ` as it was. Every email without `Σ` or `İ` hashes as before.

## [2.1.0] - 2026-11-21

### A typed surface for referrals, webhooks, privacy, people, installs and codes

Additive for callers: nothing is removed or renamed, and nothing changes on the wire. If you implement `IClikgateClient` yourself, it has new members (see **Changed**). The new results are records (equal when their JSON is equal; `Raw` keeps every field), every method takes a `CancellationToken`, and calls go through the same retries, idempotency keys, errors and logging as the rest of the SDK. Customer-owned data stays a `JsonObject` (link `Metadata` and `DeepLinkData`, referrer `Attributes`).

- **Added:** `clikgate.Referrals`: `GetOrCreateReferrerAsync(programId, GetOrCreateReferrerParams)` and the short form `GetOrCreateReferrerAsync(programId, customerId, ct)` → `Referrer` (`Created` is true when the API answered `201`), `GetReferrerAsync`, `FindReferrerAsync(programId, new FindReferrerParams { CustomerId | Code })` → `Referrer?` (null on `404`; exactly one of the two, else `invalid_argument`), `GetAsync` → `Referral`, `ListAsync(ListReferralsParams?)` (`IAsyncEnumerable<Referral>`, lazy) and `ListPageAsync` → `Page<Referral>`, `QualifyAsync` / `DisqualifyAsync(referralId, reason)`, `CompleteStepAsync(referralId, CompleteStepParams)` (`Goal` and `OccurredAt` are required, as the API needs both), `ImportReferrersAsync(programId, rows)` → `IReadOnlyList<Job>` (batches of 1,000, one request and job each), `BlockReferrerAsync`, `UnblockReferrerAsync`, `UpdateReferrerAsync`.
- **Added:** records `Referrer` (`CustomerId` reads `customer_user_id`, `Stats`, `Attributes`), `Referral` (`Program`, `Referrer`, `Referee`, `StepsCompleted`, `LinkId`, `Reward`), `RewardInfo` / `RewardSide` (`AmountMinor` and `Amount`, an exact `decimal` in normal units using the currency's ISO 4217 decimals), `Job` / `JobResult`, `Page<T>`, and the `WireRecord` base. Timestamps are `DateTimeOffset?`.
- **Added:** typed webhook accessors on `WebhookEvent`: `AsReferral()`, `AsReferrer()`, `AsGoalEvent()`, `AsInstall()`, `AsPayment()` (→ `PaymentReport`) and `AsConversion()`. Like the `as` operator, each returns null when the event belongs to another family. Also `ApiVersion`, `CreatedAt`, `OrganizationId` and `Livemode`.
- **Added:** `EventType`: a `const string` for every webhook event type (`EventType.REFERRAL_QUALIFIED`, …) and `EventType.All`, so they work with `==` and in `switch`.
- **Added:** `clikgate.Privacy`: `CreateRequestAsync(CreatePrivacyRequestParams)` and `GetRequestAsync(id)` → `PrivacyRequest` (`ExportResult`, `ErasedCounts`).
- **Added:** `LinkCreateParams` and `LinkUpdateParams` records with a property per API field (`Extra` for newer ones; a null in `LinkUpdateParams` clears the field), next to the existing dictionary overloads. `Link` gains a property for every field of the API's link. New `Links.ArchiveAsync(id)`, `GetByReferenceAsync(externalReference)`, `PauseAsync(id)` and `ResumeAsync(id)`, each → `Link`.
- **Added:** `clikgate.People`: `GetAsync(personId)` → `Person`, `SearchAsync(q)` (lazy) and `SearchPageAsync(q, cursor, limit)` → `Page<PersonSummary>`, `SetLabelAsync(personId, label)` → `Person`. `clikgate.Installs`: `GetByCustomerAsync(customerId, appId?)` and `GetByInstallationAsync(installationId, appId?)` → `Install`. `clikgate.Codes`: `RedeemAsync(RedeemCodeParams)` → `CodeRedemption` (`ExternalId`, `Code`, `Channel`, and the optional `AppId`, `OccurredAt`, `Metadata`, `Subject` (`OfflineSubject`), `AgentId`, `Location` (`OfflineLocation`)).
- **Added:** `WebhookEvent.AsDeviceChange()` → `DeviceChange?` (`person.device_changed` only: `DeviceChangeId`, `PersonId`, `CustomerId`, `AppId`, `Kind`, `From` / `To` with platform and device model, `FromLastSeenAt`, `ToFirstOpenAt`, `GapDays`). `Referral.History` and `FraudFlags`; every `JobResult` key; `PrivacyExportResult.Installs` / `GoalNameEvents`; `GoalEvent.Livemode` and the goal webhook fields (`ReceivedAs`, `IsFirstCustomer`, `ClickedAt`, `PersonId`, `Backfilled`).
- **Added:** `GoalEvent.LinkId` and `CampaignId` (`link.id` / `campaign.id` in goal webhooks, `attributed_to` in API answers). `GetOrCreateReferrerParams.Code`, `UpdateReferrerParams.ExternalCode` / `ClearExternalCode` / `LeaderboardOptOut`, `ListReferralsParams.Reason`, `ReferrerStats.RefereeUninstallRate7d`.
- **Added:** `Conversion.ExternalId`, `AmountMinor`, `Amount`, `Currency`, `ClickId`, `Goal`.
- **Changed:** `IClikgateClient` gains the members `Referrals`, `Privacy`, `People`, `Installs` and `Codes`, so they come through dependency injection (`Clikgate.AspNetCore`). A class of your own that implements `IClikgateClient` (a test double, for example) must add these five properties to compile.
- **Docs:** an end-to-end section that uses only typed methods: identity token, `GetClikgateInstallation()`, goals, payments, a webhook with `AsReferral()` and `EventType`, and `Referrals.GetOrCreateReferrerAsync`.

## [2.0.3] - unreleased

### Identify users with the installation header

- **Added:** `IdentifyUserParams.Installation` takes the raw `Clikgate-Installation` header your app sends (`<app_id>:<installation_id>`, from the mobile SDK) and fills `AppId` and `InstallationId` from it, so your server never needs to know which Clikgate app ID belongs to which platform. A missing or invalid header is ignored, never sent and never logged. `InstallationId` given explicitly wins over the header. `IdentifyUserParams.For(installation, customerId)` takes a parsed one.
- **Changed:** `AppId` is optional with `InstallationId`: Clikgate finds the app. `AppId` without `InstallationId` is still refused locally (`invalid_request`, param `installation_id`). Calls that send both behave as before.
- **Added:** `Installation.ParseHeader(string?)` → `Installation?` (`AppId`, `InstallationId`; strict: `app_…`, one colon, a lowercase UUID, at most 128 characters, ASCII whitespace trimmed; never throws) and `Installation.Header`.
- **Added (Clikgate.AspNetCore):** `HttpContext.GetClikgateInstallation()`: null when the header is missing, invalid or sent more than once; never throws.
- **Docs:** when the installation ID is active in several of your apps, the API answers `409 installation_in_several_apps` (a `ConflictException`, param `app_id`): send `AppId` too. Call `IdentifyUserAsync` only after your own sign-in check, with your signed-in user's ID; never read the customer ID from the request.

## [2.0.2] - unreleased

### Fixed

- **A null account date is accepted.** New overloads `IdentityTokens.Create(customerId, appId, DateTimeOffset? customerSince)` and `ClikgateClient.CreateIdentityToken(customerId, appId, DateTimeOffset?)` make a version 1 token when the date is null, the same as `Create(customerId, appId)`. One call, `CreateIdentityToken(user.Id, null, user.CreatedAt)`, now works for every customer, including those with no stored account date (a nullable `CreatedAt` column).
- **Changed:** `IClikgateClient.CreateIdentityToken(customerId, appId, customerSince)` now takes a `DateTimeOffset?`. Calls compile unchanged (a `DateTimeOffset` converts); your own implementations or hand-written fakes of `IClikgateClient` change the parameter type. Recompile against 2.0.2.

## [2.0.1] - unreleased

### Existing users

- **Added:** `IdentityTokens.Create(customerId, appId, DateTimeOffset customerSince)`, `Create(customerId, secret, issuedAtSeconds, customerSinceSeconds)` and `client.CreateIdentityToken(customerId, appId, DateTimeOffset)` (also on `IClikgateClient`): version 2 tokens, `signature.issuedAt.customerSince`, so Clikgate can tell a customer from before you added Clikgate from a new one (referrals, new customers). Account dates before 1990 or after the issue time are a local `invalid_argument` (param `customer_since`). Tested against the shared version 2 vectors.
- **Added:** `IdentifyUserParams.CustomerSince` (`DateTimeOffset?`) and `CustomerSinceReplace`; `PersonIdentified.CustomerSinceIgnored` and `CustomerIdWarning`.
- **Added:** `client.KnownCustomers.ImportAsync(IEnumerable<KnownCustomer>)` → `KnownCustomersImportResult` (batches of 10,000, counts summed; refused rows counted by reason, never returned) and `KnownCustomers.RemoveAsync(customerId)`.
- **Added:** `CustomerIds.Canonical()` and `CustomerIds.Warning()`: the canonical customer ID (NFC, trimmed) and why an ID looks like an email, phone number or national ID, against the shared vectors.
- Refused in private mode: the guard refuses `customer_since`, and known customers raise a conflict with code `private_mode_conflict` before any request. Customer IDs and dates are never logged. Guide: https://clikgate.com/docs/identify-users.

## [2.0.0] - unreleased

### Breaking: track() removed in favour of goal()

- **Removed:** `track()` and app events are gone from Clikgate in favour of one method, `goal()`, for anything that happens in an app, website or server. A name that isn't set up as a goal yet still arrives (status `received`) and shows in the dashboard under "Seen from your app and website", ready to be counted. In this SDK that removes the generated app events resource (details under "Identity tokens, one goal() method" below): send `goal()` instead.

### Strict goal names
- With the organisation's "Allow unknown goal names" off, the API refuses a goal name that isn't set up with `422 unknown_goal`, and an archived goal with `422 goal_archived`. Both are `InvalidRequestError` (`Code` is the reason) and final: never retried, never re-queued; background `goal()` passes them to `onError` as dropped. The SDK never checks names itself and never remembers the refusal.
- A `422` answered with the refusal body `{"status": "refused", "reason": ...}` (no error envelope) now maps to that reason instead of `http_422`; the body is the error's raw object.
- With debug logging on (`ClikgateLogLevel.Debug`), each refusal logs "Goal `{name}` isn't set up in Clikgate" with the goal name only.

### Identity tokens, one goal() method

- **Added:** `IdentityTokens.Create(customerId, appId = null)` and `IdentityTokens.Create(customerId, secret, issuedAtSeconds)` (no API key needed), and `client.CreateIdentityToken(customerId, appId = null)` (also on `IClikgateClient`, which now has `IdentifyUserAsync` too): `base64url_nopad(HMAC_SHA256(secret, customerId + "." + issuedAt)) + "." + issuedAt`, the signer Clikgate verifies with, with no network call. The secret comes from (with `appId`) that app's entry in `ClikgateOptions.IdentitySecrets` / `CLIKGATE_IDENTITY_SECRETS` (a JSON object), else `ClikgateOptions.IdentitySecret` / `CLIKGATE_IDENTITY_SECRET`; ASP.NET Core binds `Clikgate:IdentitySecret` and `Clikgate:IdentitySecrets:<appId>`. Errors: `ConfigurationException` (`missing_identity_secret`, `invalid_identity_secrets`), `InvalidRequestException` (`invalid_customer_id`: 1-255 code points; never echoed), and the new `ClikgateServerOnlyException` (`server_only`) under MAUI or Xamarin (Android, iOS, Mac Catalyst, tvOS, or their assemblies loaded) and in browser (WebAssembly) builds. Tested against the shared vectors in `server/conformance/vectors/identity-token-vectors.json`. Guide: https://clikgate.com/docs/identify-users.
- **Docs:** `IdentifyUserAsync()` documents path B (no secret or token): your server calls it with `AppId`, `InstallationId`, `CustomerId` and optionally `Label` from the installation ID the app sends at sign-in and at every signed-in app open, and skips the call when there is none.
- **Added:** `GoalStatus.RECEIVED` `received`: `goal()` / `goals.send` with a name that isn't ticked as a goal yet (or an archived goal) answers `200` with `status: "received"` and `reason` `not_counted_yet` (or `goal_archived`). It is a result, like `waiting` and `refused`: never an error and never retried.
- **Removed (generated API):** the app events resource (`clikgate.Api.AppEvents` and `AppEventsApi`): List App Events (`GET /v1/app-events`), Report App Events (`POST /v1/apps/{app_id}/events`) and the Event rules operations (`/v1/apps/{app_id}/event-rules`). Clikgate has one method for anything that happens in an app, website or server, `goal()`; names not ticked as goals yet show in the dashboard's "Seen from your app and website". No released version ever had them (the generator drops them through `server/codegen/removed.mjs` until the backend's public document no longer lists them).

### Hashed email and phone for ad networks

- **Added:** `HashForAds.Hash(string? email, string? phone)` returning `HashedIdentifiers` (`HashedEmail`, `HashedPhoneE164`, `HashedPhoneDigits`; null for an input not given). Pure and offline: the email is trimmed and lowercased and must contain `@`; the phone must start with `+` or `00` and have 7-15 digits after it. Otherwise `InvalidRequestException` `invalid_argument` (`Param` `email` or `phone`), never echoing the input.
- **Added:** `GoalOptions.HashedEmail`, `HashedPhoneE164`, `HashedPhoneDigits` and `WithHashed(HashedIdentifiers)` (wire `hashed_email`, `hashed_phone_e164`, `hashed_phone_digits`) for `Goal()`, `Goals.SendAsync` and batch events. A value that isn't 64 lowercase hex characters is refused locally (`invalid_hashed_identifier`, `Param` = the wire field); `Conversions.CreateAsync` checks the same fields in its parameters. The private-mode guard allows the three fields on goals and conversions. In private mode, hash on your own server: Clikgate never hashes for you there.
- Conformance op `hash_for_ads`.

### Keeping the click ID

- **Added:** `app.MapClikgateKeep("/cg/keep", new Clikgate.CookieOptions { Days = 30 })` in `Clikgate.AspNetCore`: the `/cg/keep` route for the web script's `data-server-endpoint="/cg/keep"` (also `ClikgateEndpointRouteBuilderExtensions.CreateClikgateKeepHandler(route)` as a `RequestDelegate`). Safari, and every browser on iPhone, keeps a click ID saved by a script for up to 7 days (sometimes less); when your server saves it, it lasts as long as you choose, up to the browser's limit. Core: `clikgate.ClickIds.KeepRoute(CookieOptions?)` returns a `ClikgateKeepRoute` whose `Respond(method, header, body)` gives a `KeepResponse`. Same-origin `POST` only (`Sec-Fetch-Site`, else `Origin` = host), a JSON body of at most 1 KB with matching `click_id` and `page_click_id`, `204` with `Cache-Control: no-store, private`; 400/403/405 otherwise; never a redirect, never echoed or logged. `Days` must be a whole number from 1 to 400 (`invalid_argument`). Antiforgery doesn't apply (a minimal-API JSON endpoint).
- **Added:** `clikgate.ClickIds.Context(url, header)` and `HttpContext.GetClikgateContext()` returning `ClickContext` (`ClickId`, `KeptBy`: `server_cookie`, `script_cookie`, `form` or null, `BrowserEngine`, `Platform`), parsed from the `User-Agent` in the SDK (the User-Agent is never sent). Also `ClickIds.ParseBrowserEngine()` and `ClickIds.ParsePlatform()`.
- **Added:** `GoalOptions.KeptBy`, `BrowserEngine`, `Platform` and `WithContext(ClickContext)` (wire `kept_by`, `browser_engine`, `platform`), checked against their values locally (`invalid_argument`) and allowed by the private-mode guard.
- **Changed:** `Persist()` and `UseClikgateClickId()` also add the marker cookie `_cg_kept=s` after the click-ID cookie, with the same `Path`, `Max-Age`, `Domain`, `SameSite` and `Secure`, so the web script reports `kept_by: server_cookie`. New `MarkerHeader()`.
- Conformance ops `click_ids.keep` (run through the ASP.NET Core handler on a `DefaultHttpContext`) and `click_ids.context`.

### identifyUser, goal labels, App banners

- **Added:** `await clikgate.IdentifyUserAsync(new IdentifyUserParams { … })` returning `PersonIdentified` → `POST /v1/people/identify`: at least one reference (a click, an app installation or a customer ID; with a click or installation the customer ID links it). Always verified, so it also satisfies a referral program's `require_identity_token`. Local `invalid_request` without a reference or with half an installation. In private mode the guard refuses the customer ID; `label` passes (the API needs "Allow labels in private mode", else `422 labels_off_in_private_mode`).
- **Added:** goals take `label` (the person's label, 1-80 characters; Growth and up), allowed by the private-mode guard.
- **Removed (generated API):** the app server-identify operation (`POST /v1/apps/{app_id}/identify`); use `identifyUser`. The Journeys API is now the App banners API (`AppBannersApi`, `app_banner_id`, `AppBanner*` types, type `full_screen`, webhooks `app_banner.published` / `app_banner.paused`); IDs keep the `jrn_` prefix.
- **Regenerated** from the current public OpenAPI (523 operations), including the share events, QR, referral map, single sign-on, people, customer cost).

### Breaking
- **Goal results:** `GoalEvent.Status` is now the call's outcome as `GoalStatus?` (`COUNTED`, `WAITING`, `REFUSED`;
  null for a value this version doesn't know) instead of the attribution state string, which moved to
  `GoalEvent.EventStatus`.
- **`PaymentConfirmParams.Provider`** is a `Provider?` (was `string?`). A string still converts implicitly
  (`Provider = "paystack"` compiles); `PaymentConfirmation.Provider` is a `Provider?` too.
- **Removed** `Goals.IdempotencyKey(goal, reference)` (obsolete and unused since 1.1.0: goal calls send a random
  `Idempotency-Key`).
- **Removed** the unused generated `WordPressPluginApi` class (plugin-key operations; never reachable from `Api`).
- The goal object of the generated `Api.Goals` operations has `kind` and `suggest_payment` instead of
  `confirmation`; `UpdateGoalAsync` also takes `confirm_kind_change`.

### Added
- **Private mode allows `consent`** (the four-purpose consent object) on goals, batch items and conversions, as the API does; it was refused locally before. Payment confirmations also allow the API's structural `refund_id` and `source_plugin` (through `extra`).
- Local builds use deterministic source paths (`PathMap` in `Directory.Build.props`), so a locally packed nupkg/snupkg embeds no absolute paths.
- `Conversion.IsGoalEvent` / `AsGoalEvent()` / `Object`: on a Payment goal `Conversions.CreateAsync` answers with the goal event. `Provider`, `GoalKind` and `GoalStatus` values in parameter dictionaries are sent as their wire strings. A server Payment goal needs `Provider` and `Reference` (`422 payment_goal_needs_confirmation` with `missing`; no default provider).
- **Enums** generated from the API description: `GoalKind` (`STANDARD`, `PAYMENT`) and `GoalStatus` (`COUNTED`,
  `WAITING`, `REFUSED`) with `ToWire()` and `ClikgateEnums.ParseGoalKind` / `ParseGoalStatus`, and the `Provider`
  struct (`Provider.PAYSTACK`, …, `Provider.Values`, and `Provider.FromString("…")` for a gateway added after this
  release).
- **`GoalOptions.Provider`:** the payment provider of a goal call (wire field `provider`, allowed in private mode). A
  malformed key is refused locally with `invalid_provider`. A Payment goal sent by your server is a trusted
  confirmation: send it with `Goals.SendAsync()` and the confirmed value.
- `GoalEvent.GoalKind`, `ValueIgnored`, `EventStatus` and `Payment`.
- `PermissionException.RequiredPlan` carries `starter` on `plan_feature_unavailable` (payment goals and
  confirmations need Starter or above).
- Conformance suite `compat`: unknown response fields and enum values are kept, never an error.
- **Payments confirmed by your server (SPEC section 22):** `client.Payments.ConfirmAsync(new PaymentConfirmParams { Provider, Reference, Status, Amount, … })` sends `POST /v1/payments/confirmations` and returns a `PaymentConfirmation`. The gateway helpers `FromPaystackAsync`, `FromFlutterwaveAsync`, `FromMonnifyAsync` and `FromStripeAsync` take your own verified gateway response (`JsonElement` or the raw JSON text). They read only the reference, aliases, status, amount, currency, time, test flag and `cg_click_id`, and return null when there is nothing to send (`unrecognised_payment_response` warning). Amounts are read from the raw JSON number text and sent as the shortest exact decimal, never through `double`. The pure builders are `PaymentHelpers.BuildFromPaystack(...)` (also on `client.Payments`). In private mode the guard allows only the confirmation fields, so `Extra` fields are refused before anything is sent. Call them right after your own verification, never with browser or app data.
- `IClikgateClient.Payments`. Classes that implement `IClikgateClient` themselves (test doubles) need the new property.

### Changed
- **Fraud rules and the fraud test lab (backend, 2026-10-28):** the generated API layer is regenerated (757 operations; 461 kept). New fraud rules operation (`GET /v1/fraud/rules`, `FraudRulesDetailResponse`, plans with fraud insights). `FraudSampleResponse` (`createFraudSample`) no longer has `score` or `threshold`, `reasons` is `{rule, name}[]` (`FraudSampleReason`) and `FraudSamplePlanOutcome` has no `threshold`. These are removals from a response type.

## [1.1.0] - unreleased

### Added
- **Metadata filters:** `metadata` on the typed `Api.Links.ListLinksAsync`, `Api.Analytics.AnalyticsSummaryAsync`, `AnalyticsTimeseriesAsync`, `TopLinksAsync` and `OpenInAppAnalyticsAsync` methods and on `Links.ListAsync` / `ListPageAsync`. A map such as a `Dictionary<string, string>` or `JsonObject` under the `"metadata"` key of the query dictionary is sent as `metadata[seller_id]=sel_ada` (SPEC section 21). The backend reads these from the raw query string, so the codegen adds the parameter (`codegen/filter.mjs`).
- **Webhook `subscription.updated`:** documented on the webhook event type; it carries the subscription with `add_ons`, `change` and `add_on_key`. `type` stays a plain string, so nothing else changes. Conformance `webhooks.valid.subscription_updated`.
- `Link.Metadata` (`JsonObject`, empty when none) and `Link.ExternalReference`.
- The generated `Api` layer is regenerated from the final backend `openapi.json` (756 operations; 460 kept). `end_goal_value` comes back as decimal strings per currency next to `end_goal_value_minor`.
- `GoalEvent.ValueMinor`, `ReversedValue` and `ReversedValueMinor`: the amounts in minor units (`long?`) next to the decimal strings, as the API returns them.

### Changed
- `Goals.SendAsync` and `Goal()`/`GoalAsync()` in sync mode send a random UUID v4 `Idempotency-Key` per call, reused across that call's retries, instead of `sha256(goal:reference)`. The API dedupes goal events by goal and reference itself, so a resend still never counts twice. `RequestOptions.IdempotencyKey` still overrides the key.

## [1.0.0] - unreleased (first release)

### Added
- `ClikgateClient` (`IClikgateClient`):
  - `Goal()` (background batching, never throws) and `GoalAsync()`;
  - `Goals.SendAsync`, `SendBatchAsync` and `ReverseAsync`;
  - `FlushAsync`, `CloseAsync`, `DisposeAsync`, and a flush on `ProcessExit`.
- `Conversions`, `Links` (`LinkUpdateResult`, `LinkLockedException`, `IAsyncEnumerable` listing, QR codes) and `Clicks`.
- `ClickIds` and the static `Webhooks.Verify` / `VerifyAny`.
- The private-mode guard, typed exceptions, `MoneyValue` (decimal, long and string; no floating point), retries with full jitter and `Retry-After`, and deterministic goal idempotency keys.
- `clikgate.Api`: every API-key operation, generated from openapi.json.
- `Clikgate.AspNetCore`: `AddClikgate()` (the `Clikgate` configuration section, `ILogger`, flush on host stop), `UseClikgateClickId()` and `HttpContext.GetClikgateClickId()`.
