# Changelog: github.com/clikgate/clikgate-go

All notable changes to this module. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the module uses [semantic versioning](https://semver.org/). Breaking changes come only in a new major version, and each change is listed here. Go versions are dropped only after the Go project stops supporting them.


## [Unreleased]

### Creator programme decisions and rewards

- **Added:** `CreatorProgramme.GetDecisionSettings`, `UpdateDecisionSettings`, `GetMilestones`, `UpdateMilestones`, `GetLinkedUser` and `ListStatementAdjustments`, with `CreatorDecisionSettingsParams`, `CreatorMilestoneInput`, `CreatorMilestoneRewardInput` and the models `CreatorDecisionSettings`, `CreatorMilestoneSetting`, `CreatorMilestoneList`, `CreatorMilestoneReward` and `CreatorStatementAdjustmentList`.
- **Added:** `client.CreatorProgramme`: `Approve`, `Reject`, `Hold` and `Reverse` an earning; `MarkDelivered`, `MarkDeliveryFailed`, `RetryDelivery` and `MarkGiven` for in-app rewards; `LinkUser` and `UnlinkUser`; `AddStatementAdjustment`; `CreateTestReward` (test keys); and the reads `ListEarnings` / `ListEarningsPage`, `ListCreators` / `ListCreatorsPage`, `GetCreator` and `AddCreator` (with `ExternalUserID`). External user IDs, emails and notes are never logged.
- **Added:** the `RejectReason…` and `DeliveryFailReason…` constants with `RejectReasons()` and `DeliveryFailReasons()`, the models `CreatorEarning`, `Creator`, `CreatorUserLink`, `CreatorStatementAdjustment`, `CreatorReward`, `CreatorCommission`, `CreatorMilestone` and their pages, and the sentinels `ErrCreatorRewardsAutomationUnavailable`, `ErrLiveModeRequired`, `ErrHoldExtensionLimit`, `ErrTestModeRequired`, `ErrClikgateChecksFlagged`, `ErrEarningNotDecidable`, `ErrEarningApprovedUseReverse`, `ErrEarningNotApprovedUseReject`, `ErrEarningNotApproved` and `ErrSettledUseAdjustment`.
- **Added:** `event.AsCreatorReward()`, `AsCreatorCommission()`, `AsCreator()`, `AsCreatorUserLink()` and `AsCreatorMilestone()`, and nine event types (`EventTypePartnerEarningDecisionNeeded`, `EventTypePartnerEarningHoldExtended`, `EventTypePartnerEarningRejected`, `EventTypePartnerRewardDeliveryRequested`, `EventTypePartnerRewardDeliveryFailed`, `EventTypePartnerRewardDeliveryOverdue`, `EventTypePartnerUserLinked`, `EventTypePartnerUserUnlinked`, `EventTypePartnerMilestoneReached`).

## [1.7.0] - 2027-01-01

### Custom referral codes

- **Added:** `client.ReferralCodes`: `Create` (`ReferralCodeCreateParams`), `List` and `ListPage` (`ReferralCodeListParams`, `*ReferralCodePage`), `Get`, `Update` (`ReferralCodeUpdateParams`, with `ClearValidFrom`, `ClearValidUntil`, `ClearMaxUses` and `ClearLabel` to send JSON null), `Disable`, `Enable`, `Check` and `Suggest`: codes you make by hand for a person, a partner or a campaign, each with its own short link and QR code.
- **Added:** the owner constructors `ReferralCodeOwnerCustomer` (your customer ID, sent as `customer_user_id`), `ReferralCodeOwnerReferrer`, `ReferralCodeOwnerPartner`, `ReferralCodeOwnerCampaign` and `ReferralCodeOwnerCampaignReferrer`. An owner prints without its customer ID or display name, and neither is ever logged.
- **Added:** the typed models `ReferralCode`, `ReferralCodeOwnerInfo`, `ReferralCodeCreator`, `ReferralCodeStats`, `ReferralCodeRevenue` (minor units), `ReferralCodeCheck` and `ReferralCodeSuggestion`.
- **Added:** error code sentinels `ErrCustomReferralCodesUnavailable`, `ErrCodeTaken`, `ErrCodeOrGenerate`, `ErrInvalidOwner`, `ErrInvalidValidity`, `ErrInvalidPlatforms`, `ErrInvalidCountries`, `ErrInvalidUpdate`, `ErrOwnerCodeLimit`, `ErrCodeLocked`, `ErrPartnerInOtherProgram`, `ErrProgramCodeReadOnly` and `ErrDailyCodeLimit`.

### Rich push from your own server

- **Added:** `Message.Push.Rich` (`*RichPush`): the rich push design of a push your server sends, with the values your server filled for it; nil for a plain push. `RichPushData(message)` gives the add-on's data fields, the APNs keys and the collapse ID for a send function of your own.
- **Changed:** the `FCM` and `APNs` connectors send a rich push when `Message.Push.Rich` is set: an Android data message when every Android device of the person can draw it (else the plain alert), and an alert with the add-on's keys on an iPhone, with the push's group as the APNs collapse ID. A plain push is sent exactly as before.

### Signing Service

- **Added:** `cmd/clikgate-signing-service`, the Clikgate Signing Service as one program for Linux, macOS and Windows (amd64 and arm64) and as a container image. It connects out to Clikgate with your server API key, signs with this module's signing code (so its signatures are the same as every server SDK's) and opens no port. Commands: `run`, `check` (loads keys and rules without connecting), `rules-example` and `version`. Releases carry an archive per system and `SHA256SUMS`; builds are reproducible with `go run ./internal/servicebuild`.
- **Changed:** the Signing Service names itself `clikgate-signing-service-go/<version>` in its User-Agent and signer status, so the dashboard can tell it from this SDK. The SDK itself still sends `clikgate-go/<version>`.

## [1.6.0] - 2026-12-29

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

- **Added:** `client.API.InAppMessages.FetchInAppMessageWithdrawal(ctx, messageID)` (`*MessageWithdrawalResponse`): whether an ended or archived message's withdrawal notice is signed. `state` is `none`, `waiting_for_signature`, `waiting_for_approval`, `signed`, `refused` or `signer_needs_update`; a value this release doesn't list is kept as sent.
- **Added:** ending or archiving a message that running flows still use answers `409 inapp_message_used_in_flows` (a conflict error; the flows are in the error's raw body under `flows`). `EndInAppMessageWithParams` and `ArchiveInAppMessageWithParams` take `ConfirmUsedInFlows`; `EndInAppMessage` and `ArchiveInAppMessage` are unchanged. Ending and archiving are permanent on phones once the withdrawal notice is signed; pausing is the one that can be undone.
- **Added:** a message's own limit above the organisation's is `422 limit_above_organisation` on create and update.
- **Added:** `client.API.Inbound`: `RotateInboundEndpointToken`, `SetInboundSigningSecret` and `RemoveInboundSigningSecret`.
- **Added:** require attestation for an app with `client.API.Apps.UpdateSdkSettings` with `attestation` `{"require": true}`: the API merges it into the app's other attestation settings.
- **Added:** generated types for goal trust (`goal_trust`, `goal_source`) on earnings and the customer trail, and for the app that sent a link open (`open_source_kind`). Values a release doesn't list are kept as sent.

### Hardening

- **Changed:** an idempotency key of your own must be 1 to 255 visible ASCII characters, with no space or line break. Any other key is refused with `invalid_argument` (param `idempotency_key`) before a request is sent. Keys the SDK makes itself already fit.
- **Changed:** an ID passed to a method can't be `.` or `..`: it is refused with `invalid_argument` before a request is sent, because an HTTP client or a proxy would resolve it to another endpoint.
- **Docs:** put `cg_click_id` in the payment gateway's metadata when you start each payment, so the gateway's own confirmation names the click and a report from a website or an app can't claim someone else's payment. The end-to-end samples do this.

## [1.5.0] - 2026-12-21

### Website visits from AI assistants

- **Added:** `client.API`: the click sources report has `AiWebsiteVisits` (`*AiWebsiteVisitsResponse`): how many visits your website had from AI assistants such as ChatGPT, Gemini and Perplexity, in all and for each assistant (`Visits`, `Confirmed` by the referrer, `Tagged` by the link tag). `Counted` is false when no website visit was counted in the period, so nothing was measured. These visits come from the web script and are never added to link clicks. The field is empty when the report is filtered by link, campaign or post.

## [1.4.0] - 2026-12-21

### Messages your server sends

- **Added:** `client.Messages`: a flow's email and SMS steps ask your own server to send; its push step can too, when you don't want Clikgate to hold your push keys. `SetVariables`, `OnValues`, `OnContact` and `OnSend(channel, fn)` set your functions (each gets a `context.Context` that ends with its time limit); `Connect()` asks Clikgate for messages over an outgoing connection, with no route and no open port; `Handler(secrets...)` is the webhook route for serverless backends (an `http.Handler`), and `HandleEvent(ctx, event)` answers an event you verified yourself (a `MessagesAnswer`, also an `http.Handler`). Your variables are filled and your contacts are found on your server: addresses, phone numbers, names and values never go to Clikgate, and the SDK never logs them. A printed `Message` shows its ID and channel only. Needs an API key with the scope `messages:send`.
- **Added:** `SendOutcome` and `OutcomeAccepted()`, `OutcomeSkipped(code)`, `OutcomeFailed(code)` and `OutcomeRetry(code, after)`: what a send function returns. The zero value is accepted; an error, a panic or a function that passes `SendTimeout` is `failed`, never sent again. An outcome you name counts even next to an error.
- **Added:** `Messages.Fill(content, values, FillOptions{Format, Variables, Style})`: fills variables in one pass, escaping them for `FormatHTML`. Returns the new `MissingVariablesError` (`ErrMissingVariables`, `Error.Names`). A value that holds a link (a bare domain or an IPv4 address too), or makes one together with another value or the text next to it, counts as missing; in HTML, so does a text anywhere but between tags or in a quoted `alt` or `title`, and a value in a comment that could end it.
- **Added:** `Messages.OptOut`, `OptIn`, `ReportOptOuts`, `GetOptOuts` and `ReportDelivery`; `Declare`, `Start` and `Result(ctx, id, leaseID, outcome, ResultParams{AttemptID})` for applications that do a part themselves. Each `Start` and `Result` says which attempt it is (`Start` returns its `AttemptID`), so a delivery that reaches two of your processes is sent once. An opt-out always has the time you called, so a late retry never undoes a newer choice.
- **Added:** with message signing on, the server also tells Clikgate the domains of its signing settings (`web.domains`, `web.link_domains`), so a message with a link it would refuse can't be published.
- **Added:** the package `connectors`: ready-made send functions for `OnSend`: `SendGrid`, `Brevo`, `SES` and `SMTP` (email), `Termii`, `Infobip`, `AfricasTalking` and `Twilio` (SMS), `FCM` and `APNs` (push, when Clikgate holds no push keys). They use your own account at the provider, and need no provider library.
- **Added:** the client option `WithMessages(MessagesOptions{VariableStyle, ValuesTimeout, SendTimeout, Concurrency})`.
- **Added:** the sentinels `ErrNoSender`, `ErrFlowsSendingOff` and `ErrAlreadyStarted`.
- **Added:** the `send_request.failed` webhook: `event.AsSendRequestFailure()` (`*SendRequestFailure`: the message's ID, its channel, flow and step, and `code`, why it wasn't sent); `nil` for any other event. The event types `EventTypeSendRequestCreated` and `EventTypeSendRequestFailed`; `send_request.created` goes to the messages route or `HandleEvent`.
- **Added:** `client.API`: the API's methods for sending messages, and the query parameter `version_id` on a flow's breakdown, A/B tests, A/B test breakdown and export.
- **Changed:** `Close` also waits, within its deadline, for the messages your server is sending, and `ErrStillRunning` also says that one of your messages functions is still running past its time limit. Message signing behaves as before.

### One version of a flow in every report

- **Added:** `Flows.AbTestsWithOptions`, `BreakdownWithOptions` and `AbTestBreakdownWithOptions`, and the field `VersionID` in `FlowExportParams`: the numbers of one version of a flow. Left out, a report covers every version, and existing calls work as before.

### Retention and revenue reports

- **Added:** `client.API.Analytics`: `PayingRetention` (how many new paying customers pay again in later months), `RevenueSoFar` (revenue so far by join date) and `CompareSources` (sources side by side).
- **Added:** `Retention` takes the filters `platform`, `media_source` and `source_group`, and `uninstalls`; `CohortRevenue` takes `existing_users`. Uninstall rows carry the source group and the uninstalls before a payment.

### Segment sizes

- **Changed:** `Segment.Size`, `GroupMembersChange.Size`, `SegmentSizeDay.Size` and `SegmentMovement.Joined` and `Left` are always the exact numbers the API sends, 0 to 9 too, and a segment's sample has up to 10 members at any size. The types are the same; `JoinedFewerThan10` and `LeftFewerThan10` stay and are false.

## [1.3.0] - 2026-12-19

### Push sent by Clikgate

- **Added:** `client.Push`: `GetSendingStatus` (`*PushSendingStatus`: both switches, the stored keys' `Credentials`, `CanTurnOn`, `DevicesWithToken`, `TokensDeleteAt` and `Last7Days`), `UpdateSending` (`clikgate.UpdatePushSendingParams{ClikgateSends}`; only the settings you set are sent; returns the stored `*PushSendingSettings`), `SetAPNsCredentials` (`APNsCredentialsParams`: `KeyID`, `TeamID`, `Topic`, `P8`, `Environment`), `SetFCMCredentials` (`FCMCredentialsParams`: `ProjectID` and `ServiceAccountJSON`, the file's text or the parsed file, sent as given), `ListCredentials` (`*PushCredentialList`), `DeleteCredentials(ctx, appID, provider)` and `TestCredentials` (`TestPushCredentialsParams`: `Provider`, `Token`, `ValidateOnly`; returns `*PushTestResult`). A `*PushCredential` never holds the key.
- **Added:** `client.Flows.PushResults(ctx, flowID, clikgate.FlowPushResultsParams{StepID})`, returning `*FlowPushResults` (per push step: `Delivered`, `Failed`, `Pending`, `Opened` and `FailedByReason`).
- **Added:** the typed accessor `AsPushCredential` for `app.push_credentials_invalid` (Apple or Firebase refused the app's stored key), and the constants `APNsEnvironmentProduction` and `APNsEnvironmentSandbox`. Providers, statuses and results are plain strings (`PushProviderAPNs`, `PushProviderFCM`).
- **Added:** error code sentinels `ErrPushCredentialsMissing`, `ErrValidateOnlyNotSupported`, `ErrInvalidAPNsKey`, `ErrTopicMismatch` and `ErrInvalidServiceAccount`.
- **Added:** `UpdateSending` and `TestCredentials` each send a random idempotency key, reused across retries (`WithIdempotencyKey` sets it); the key uploads (PUT) and `DeleteCredentials` send none, like every PUT and DELETE. An empty app ID, flow ID, provider, token, key field, project ID or service account is an `InvalidRequestError` (`invalid_argument`, `Param` the field) before anything is sent. The p8 key, the service account and device tokens are never logged and never in the errors the SDK makes.

### Uninstalls reported by your server and cart events from your server

- **Added:** `client.Installations`: `ReportUninstalled`, `ReportStillInstalled` and `ReportNoPushToken` (`ReportPushResultParams`; a batch of one, returning its `*PushResultOutcome`), `ReportPushResults` (up to 500 `clikgate.PushResultItem`, returning `*PushResults`) and `GetCheckRequest` (`*UninstallCheckRequest` with its status and answers). `ObservedAt` unset is the client clock's now. Installation IDs are never logged and never in the errors the SDK makes; no method takes a device token.
- **Added:** the package functions `clikgate.PushResultFromAPNs(status, body)` and `clikgate.PushResultFromFCM(err)`, which read Apple's and Firebase's answer to one push as `PushResultUnregistered`, `PushResultDelivered` or `PushResultOther`.
- **Added:** `client.Carts.ReportEvents` (`ReportCartEventsParams` with `CustomerID` or `ClickID`, `Consent` and `[]clikgate.CartEvent`), returning `*CartEventsResult` (`Accepted`, `Duplicates`, `Dropped`, `NotStored`). Customer IDs are never logged.
- **Added:** the webhook event `installation.uninstall_check_requested` (`EventTypeInstallationUninstallCheckRequested`; `EventTypes()` now lists 110 types) and the typed accessor `AsUninstallCheckRequest`. `Install.UninstallSource` is `clikgate_push` or `server_report`.
- **Added:** error code sentinels `ErrTooManyItems` and `ErrUnknownField`.
- **Added:** `client.Installations.GetUninstallTracking(ctx, appID)` (`*UninstallTrackingStatus`) and `UpdateUninstallTracking(ctx, appID, clikgate.UpdateUninstallTrackingParams{Enabled, ServerReports, ServerCheckRequests, ClikgatePush})` (`ClikgatePush` is `clikgate.ClikgatePushOn`, `ClikgatePushOff` or `ClikgatePushFollowKeys`; only the settings you set change; returns the stored `*UninstallTrackingSettings`). No setting, or another `ClikgatePush`, is `invalid_argument` before anything is sent.
- **Added:** an install's `uninstall_source` can also be `clikgate_message_push` (an "unregistered" answer to a flow push Clikgate sent for you).
- **Changed:** the generated `api` package follows the current public API (uninstall push results, uninstall check requests and server cart events).

## [1.2.0] - not published separately (included in 1.3.0)

### Flows, website messages, discount code lists and customer imports

- **Added:** `client.Flows`: `List` and `ListPage` (`FlowListParams`, `*FlowPage` with the period totals), `Get`, `Create`, `Update`, `Archive`, `Check`, `Publish` (`FlowPublishParams`), `Approve`, `Reject`, `Pause`, `Resume`, `Duplicate`, `Versions`, `GetVersion`, `RestoreVersion`, `AddPeople`, `AddSegment`, `RemovePeople`, `RemoveEveryone`, `Results`, `Performance` (`FlowReportParams`), `AbTests`, `AbTestBreakdown`, `PickAbTestWinner`, `Breakdown` (`ReportPeriod`) and `Export` (CSV text, `FlowExportParams`). Customer IDs go in the body only and are never logged.
- **Added:** `client.WebsiteMessages`: `List`, `ListPage`, `Get`, `Create`, `Update`, `Archive`, `Versions`, `Checks`, `Publish`, `Approve`, `Pause`, `End`, `Duplicate`, `Reject`, `PickWinner`, `Results` and `AbBreakdown`. `WebsiteMessageListParams.Q` keeps the messages whose name contains the text (sent as the query `q`).
- **Added:** `WebsiteMessages.Versions` returns `*WebsiteMessageVersionList` (`Data` of `*WebsiteMessageVersion`: `ID`, `MessageID`, `Version`, `Snapshot`, `PublishedBy`, `ApprovedBy`, `CreatedAt`) and `WebsiteMessages.Checks` returns `*WebsiteMessageChecks` (`Ready`, `ApprovalRequired`, `Problems` of `*WebsiteMessageProblem` with `Path`, `Code`, `Message`, `Severity`, `LanguageSummary`).
- **Added:** `client.DiscountCodeLists` (`List`, `Get`, `Create`, `Update`, `Delete`, `AddCodes`) and `client.CustomerImports` (`ImportRows` with `clikgate.ImportRow` and `clikgate.ImportPayment`, `List`, `Get`).
- **Added:** the typed models (`Flow`, `FlowListItem`, `FlowCheck`, `FlowVersion`, `FlowPeopleResult`, `FlowResults`, `FlowPerformance`, `FlowAbTests`, `AbTestBreakdown`, `FlowBreakdown`, `WebsiteMessage`, `WebsiteMessageVersion`, `WebsiteMessageChecks`, `WebsiteMessageResults`, `WebsiteMessageAbBreakdown`, `DiscountCodeList`, `DiscountCodeUpload`, `CustomerImport`, …). Counts of people that are 1 to 9 or withheld are `nil` (`*int`, rates `*float64`), with `Hidden` saying why (`HiddenFewerThan10`, `HiddenWithheld`).
- **Added:** the flow webhook events `flow.entered`, `flow.exited`, `flow.converted`, `flow.step_failed` and `flow.action` (`EventTypeFlow…`; `EventTypes()` now lists 109 types) and the typed accessors `AsFlowEntry`, `AsFlowConversion`, `AsFlowStepFailure` and `AsFlowAction` (`*FlowAction`: what a flow's "Tell your server" step sends; `Details` and `CustomerID` are never logged).
- **Added:** error code sentinels `ErrFlowsUnavailable`, `ErrWebsiteMessagesUnavailable`, `ErrPublishNotAllowed`, `ErrPlanRequired`, `ErrFlowNotLive`, `ErrFlowNotManual`, `ErrFlowNotPaused`, `ErrLiveFlowLimit`, `ErrNotWaitingForApproval`, `ErrPeopleMissing`, `ErrPeriodInvalid`, `ErrPeriodTooLong`, `ErrTooManyCodes` and `ErrAttributeNotAllowed`.
- **Changed:** the generated `api` package follows the current public API (flows, website messages, discount code lists, customer imports and the flow webhooks).

## [1.1.0] - 2026-12-18

### Customers and segments

- **Added:** `client.Customers.SetTags(ctx, customerID, CustomerTagsParams{Add, Remove})` (the customer now has `Tags`) and `client.Customers.Export(ctx, CustomerExportParams{...})`, which returns the Customer Trail CSV as text, with the generated `ExportColumn` constants.
- **Added:** manual groups: `SegmentCreateParams.Kind` (`SegmentKindRules`, `SegmentKindManual`; a manual group takes no rules), `client.Segments.AddMembers(ctx, id, customerIDs)` and `RemoveMembers`, which return a `*GroupMembersChange`. `Segment.Kind` is `rules` or `manual`.
- **Added:** `client.QuestionAnswers`: `List`, `ListPage`, `Lookup`, `Summary` and `Export` (CSV text), with `QuestionAnswer`, `QuestionAnswerPage`, `QuestionSummary`, `QuestionResult`, `OptionResult` and `AnonymousQuestionResult`.
- **Added:** `client.Customers.ListTags(ctx)` (the tags in use, `*TagList` of `TagCount`), `CustomerFilters.Tag` (search, export and saved views), and the generated `ExportColumn` type and constants for `CustomerExportParams.Columns`.
- **Added:** `client.QuestionAnswers.Lookup(customerID, opts)` walks every page of one customer's answers (an `*Iter`); `LookupPage(ctx, customerID, opts)` gives one page (`StartingAfter`).
- **Added:** error code sentinels for `errors.Is`: `ErrInvalidTag`, `ErrTagNotAllowed`, `ErrNoTags`, `ErrTooManyTags`, `ErrInvalidColumns`, `ErrManualGroupRules`, `ErrNotAManualGroup`, `ErrQuestionBlocksUnavailable`, `ErrTapToRevealUnavailable` and `ErrInvalidCursor`.
- **Added:** `SegmentMovement.JoinedFewerThan10` and `LeftFewerThan10`: the API now sends null for 1 to 9; `Joined` and `Left` read 0 then.
- **Changed:** the generated `api` package follows the current public API (also `hidden` and `previous_hidden` on the ad platform comparison rows).

## [1.0.0] - 2026-12-18 (first release)

The first release of the Clikgate server SDK for Go. It follows the same contract as the other Clikgate server SDKs (`server/SPEC.md`) and passes the shared conformance suite. Go 1.22 or later; the standard library only, with no dependencies.

### Added

- **The client:** `clikgate.New(opts...)` with functional options (`WithAPIKey`, `WithBaseURL`, `WithTimeout`, `WithMaxRetries`, `WithSendMode`, `WithPrivateMode`, `WithClickIDParam`, `WithLogger`, `WithOnError`, `WithHTTPClient`, `WithProxy`, `WithoutProxy`, `WithBatchSize`, `WithFlushInterval`, `WithMaxQueueSize`, `WithIdentitySecret`, `WithIdentitySecrets`, `WithSigning`, `WithClock`, `WithRandom`). A wrong option is a `ConfigurationError` from `New`, never later. One client is safe to share between goroutines. Every method that calls the network takes a `context.Context` first.
- **Goals:**
  - `client.Goal(ctx, key, opts)` queues a goal and sends it in batches from one background goroutine. It never waits for the network; it returns an error for a goal that fails a local check, a full queue (`ErrQueueFull`) or a closed client (`ErrClientClosed`), and the same failure goes to `OnError` and the log. With `WithSendMode(clikgate.Sync)` it sends at once and waits.
  - The background queue holds 10,000 goals by default, as in the other SDKs. When it is full, the oldest goal is dropped to make room, and that is reported (returned, passed to `OnError`, logged): never silent.
  - `client.Goals.Send`, `SendBatch` (up to 500 events, all checked before anything is sent) and `Reverse`.
  - `client.Flush(ctx)` and `client.Close(ctx)`. Go has no exit hooks, so call `Close` when your program stops and `Flush` before a serverless function returns.
  - `GoalOptions` with `IsFirst`, `Label`, `KeptBy`, `BrowserEngine`, `Platform`, the three hashed identifiers, and `Extra` for wire fields added later. `clikgate.HashForAds(email, phone)` hashes an email and a phone on your server, offline.
- **Money:** `clikgate.Money`, a decimal string type, so an amount can never be a `float64`; `MoneyInt`, `MoneyBig` and `FormatValue`. Returned amounts are decimal strings and minor units: no exported type has a float field.
- **Payments confirmed by your server:** `client.Payments.Confirm` and the helpers `FromPaystack`, `FromFlutterwave`, `FromMonnify` and `FromStripe` (plus the `Build…` methods that return the body without sending it). The gateway response may be JSON bytes, a string or a decoded value.
- **Identity:** `clikgate.CreateIdentityToken` and `client.CreateIdentityToken` (versions 1 and 2, with `CustomerSince`), `client.IdentifyUser` (a click, an installation or your customer ID, with a label), and the `Clikgate-Installation` header: `ParseInstallationHeader`, `InstallationFromRequest` and `InstallationFromContext`. `client.KnownCustomers.Import` and `Remove` for customers you had before Clikgate.
- **Click IDs:** `clikgate.Middleware(client)`, a plain `func(http.Handler) http.Handler` for `net/http`, chi and gorilla/mux, which reads the click ID and the installation header into the request's context and keeps the click ID in the web script's first-party cookie. `client.ClickIDs` (`FromRequest`, `Persist`, `CookieHeader`, `Context`, `FromPaymentMetadata`, `IsValid`) and the `/cg/keep` handler (`KeepHandler`) that keeps a click ID longer in Safari.
- **Consent before the click-ID cookie:** the `_cg_<param>` cookie is read and written only when the visitor allowed attribution or doesn't need to: the web script's `_cg_ok=1` marker, or a visitor country (from the CDN's header) that is unknown or outside the EEA, the UK and Switzerland. `clikgate.WithConsent(func(*http.Request) bool)` for the middleware, `FromRequestWithConsent`, `ContextWithConsent` and `PersistWithConsent` on `client.ClickIDs`, and `clikgate.EdgeCountry` / `clikgate.CookieAllowed` let your own consent decide. With `"attribution": "allowed"` in the body the `/cg/keep` handler also sets `_cg_ok=1`; without it (an older web script) the visitor's country decides, as for the cookie; any other value gets `400`.
- **Webhooks:** `clikgate.VerifyWebhook` and `VerifyWebhookWithOptions` (several secrets while you rotate them), HMAC-SHA256 with a constant-time comparison and a 5-minute window, and the typed accessors `AsReferral`, `AsReferrer`, `AsGoalEvent`, `AsInstall`, `AsPayment`, `AsConversion`, `AsDeviceChange`, `AsAlreadyReferred`, `AsCustomerStatusChange` and `AsSegmentMembership`. The `EventType…` constants and `EventTypes()` list every event type; `event.Type` stays a plain string.
- **Resources:** `client.Links` (create, get, update with two-person approval, archive, pause, resume, lists, QR codes), `Clicks`, `Conversions` (the older API), `Referrals` (referrers, referrals, programmes, the default programme, imports), `Privacy`, `People`, `Installs`, `Codes`, `Customers` (the Customer Trail) and `Segments`. Lists return an `*Iter[T]` that fetches pages as you call `Next`, with `Collect` and, on Go 1.23 and newer, a range-over-function form through `All`.
- **Message signing:** package `signing` and `client.Signing`. With the signing keys set, the client connects out to Clikgate, signs in-app messages with your rules and sends the signatures back; `Handler()` is the signing route for serverless backends and `ApprovalsHandler()` the review page of approval links; `Revoke` revokes a lost main key. Keys are shown only as key IDs, in every error, log line, `fmt` verb, `slog` attribute and JSON form. The connection's calls carry no `Idempotency-Key`, and its long poll isn't cut by your `http.Client`'s `Timeout`. `Close` lets a request in hand send its answer.
- **Printing:** a `*Client` prints, logs and marshals as its mode and signing status only (`String`, `GoString`, `Format`, `MarshalJSON`, `LogValue`), never the API key or an identity secret, in every `fmt` verb, also as a value or inside your own structs. Secrets given in code have the type `Secret` (`clikgate.SecretText`, `signing.SecretText`): `IdentityTokenOptions.Secret` and the key fields of `signing.Options`. A `Secret` shows only `Secret(set)`, even in a field of yours that isn't exported.
- **Close:** `Close(ctx)` returns `ErrStillRunning` when a signing callback of yours is still running after its deadline (nil means nothing more will be sent and nothing of the client still runs).
- **Errors:** one type, `*clikgate.Error` (`Kind`, `Code`, `Message`, `HTTPStatus`, `RequestID`, `Param`, `Type`, `RetryAfter`, `Field`, `Index`, `Raw`), read with `errors.As`, and one sentinel per class (`ErrRateLimit`, `ErrNotFound`, `ErrConflict`, …) for `errors.Is`. Background failures reach `OnError` as a `*SendFailure`.
- **Private mode:** `PrivateAuto` (the default) reads your organisation's setting and keeps it for 10 minutes, and assumes private mode is on while it can't be read; fields outside the allow-list are refused before sending.
- **Transport:** retries with full-jitter backoff and `Retry-After` for network errors, timeouts and HTTP 429, 500, 502, 503 and 504; a random `Idempotency-Key` per call, reused across its retries; HTTPS only, with redirects never followed; proxies from the environment or `WithProxy`; logging with `log/slog`, warnings and above by default.
- **`client.API`:** every API-key operation, generated from Clikgate's OpenAPI document into package `api`, with the same transport, retries and errors.
- Releases attach a CycloneDX SBOM.
