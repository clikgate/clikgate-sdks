/**
 * The official Clikgate server SDK for Node.js and TypeScript.
 *
 * @example
 * import { Clikgate, Provider } from '@clikgate/node';
 * const clikgate = new Clikgate();                       // reads CLIKGATE_API_KEY
 * clikgate.goal('account_opened', { clickId, reference: 'APP-55231', value: '2000000' });
 * clikgate.goal('order_paid', { clickId, reference: 'T123456', provider: Provider.Paystack, value: '7500' }); // a Payment goal
 *
 * @packageDocumentation
 */
export { Clikgate, type ClikgateOptions, type IdentifyUserParams, type PersonIdentified } from './client.js';
export {
  ClickIds,
  clickIds,
  isValid as isValidClickId,
  CLICK_ID_PATTERN,
  CLICK_ID_HEADER,
  KEPT_COOKIE,
  KEPT_BY,
  BROWSER_ENGINES,
  PLATFORMS,
  type PersistOptions,
  type RequestLike,
  type ResponseLike,
  type KeptBy,
  type BrowserEngine,
  type Platform,
  type ClickContext,
  type KeepRoute,
  type KeepRouteOptions,
  type KeepInput,
  type KeepResult,
  type ConsentOption,
  CONSENT_COOKIE,
  CONSENT_COUNTRIES,
  edgeCountry,
  cookieConsented,
} from './click-ids.js';
export { webhooks, type VerifyOptions, type RawBody } from './webhooks.js';
export {
  parseInstallationHeader,
  installationFromRequest,
  INSTALLATION_HEADER,
  INSTALLATION_HEADER_MAX_LENGTH,
  INSTALLATION_PATTERN,
  type Installation,
  type HeadersLike,
} from './installation.js';
export { canonicalCustomerId, customerIdWarning, CUSTOMER_ID_MAX_LENGTH, type CustomerIdWarning } from './customer-id.js';
export { KNOWN_CUSTOMERS_BATCH, type KnownCustomers, type KnownCustomer, type KnownCustomerRefusal, type KnownCustomersImportResult } from './known-customers.js';
export { createIdentityToken, IDENTITY_SECRET_ENV, IDENTITY_SECRETS_ENV, type IdentityTokenOptions } from './identity.js';
export { formatValue, type MoneyInput } from './money.js';
export { hashForAds, type HashForAdsInput, type HashedIdentifiers } from './ads-hashing.js';
export { GoalKind, GoalStatus, Provider, ExportColumn } from './enums.js';
export type { GoalOptions, GoalBatchEvent, ReverseOptions } from './goals.js';
export type { ErrorContext, OnError } from './core.js';
export type { Logger, WarningCode } from './logger.js';
export type { Clock, RequestOptions } from './http.js';
export type { FetchLike } from './transport.js';
export {
  ClikgateSigning,
  type SigningOptions,
  type SigningHandler,
  type ApprovalsHandler,
  type RevocationNotice,
  type DecisionRecord,
  type KeyInput,
  type SignerStatus,
  type VaultResolver,
  type ApprovalCallback,
  type RulesInput,
} from './signing/index.js';
export type { QrOptions, LinkIterator, Conversions, Links, Clicks } from './resources.js';
export { REFERRER_IMPORT_BATCH } from './referrals.js';
export type {
  Referrals,
  ReferrerCreateParams,
  ReferrerLookup,
  ReferralListParams,
  CompleteStepParams,
  ReferrerImportRow,
  ReferrerUpdateParams,
  DefaultReferrerCreateParams,
} from './referrals.js';
export type { Privacy, PrivacyRequestParams, People, PeopleSearchOptions, Installs, Codes, CodeRedeemParams } from './lookups.js';
export type {
  Customers,
  CustomerFilters,
  CustomerSort,
  CustomerListParams,
  CustomerListPageParams,
  CustomerTimelineOptions,
  CustomerAttributeValue,
  Segments,
  SegmentCreateParams,
  SegmentUpdateParams,
  SegmentMembersOptions,
  CustomerTagsParams,
  CustomerExportParams,
  CustomerExportColumn,
  QuestionAnswers,
  QuestionAnswerListOptions,
  QuestionAnswerLookupOptions,
  QuestionAnswerLookupPageOptions,
} from './customers.js';
export type { PageIterator } from './pager.js';
export { EventType, type EventTypeValue } from './event-types.js';
export { currencyExponent, minorToAmount } from './currency.js';
export type {
  Referrer,
  ReferrerResult,
  ReferrerStats,
  Referral,
  ReferralStep,
  ReferralProgram,
  ReferralAlreadyReferred,
  RewardInfo,
  RewardSide,
  Job,
  JobResult,
  PrivacyRequest,
  Person,
  PersonSummary,
  PersonSearchPage,
  Customer,
  CustomerPage,
  CustomerStatusKey,
  CustomerTimeline,
  TimelineEntry,
  CustomerDeletion,
  FirstArrival,
  Segment,
  SegmentList,
  SegmentMember,
  SegmentMemberPage,
  SegmentSummary,
  SegmentKind,
  GroupMembersChange,
  QuestionAnswer,
  QuestionAnswerPage,
  QuestionSummary,
  QuestionResult,
  OptionResult,
  AnonymousQuestionResult,
  TagCount,
  TagList,
  CustomerStatusChange,
  SegmentMembership,
  Install,
  PaymentReport,
  ConversionObject,
  CodeRedemption,
  WebhookGoalEvent,
  DeviceChange,
  DeviceChangeSide,
  ReferralStateChange,
  LinkCreateParams,
  LinkUpdateParams,
} from './models.js';
export type { Goals } from './goals.js';
export {
  buildFromPaystack,
  buildFromFlutterwave,
  buildFromMonnify,
  buildFromStripe,
  type Payments,
  type PaymentStatus,
  type PaymentConfirmParams,
  type PaymentConfirmation,
  type PaymentConfirmationBody,
  type PaymentHelperOptions,
} from './payments.js';
export type {
  GoalEvent,
  GoalAttribution,
  GoalPayment,
  GoalBatchItem,
  GoalBatchResult,
  Link,
  LinkWarning,
  LinkChangeRequest,
  LinkUpdateResult,
  Click,
  Conversion,
  ListPage,
  ServerSdkConfig,
  ConfigGoal,
  WebhookEvent,
  WebhookEventAccessors,
  WebhookEventData,
  WebhookEventOf,
  TypedWebhookEvent,
  QrCode,
} from './types.js';
export {
  ClikgateError,
  ConfigurationError,
  AuthenticationError,
  PermissionError,
  InvalidRequestError,
  PrivateModeFieldRejectedError,
  NotFoundError,
  ConflictError,
  LinkLockedError,
  IdempotencyError,
  RateLimitError,
  ServerError,
  NetworkError,
  TimeoutError,
  SignatureVerificationError,
  ClikgateServerOnlyError,
  type KnownErrorCode,
} from './errors.js';
export { VERSION } from './version.js';
/** Types of the generated `clikgate.api.*` layer (request bodies and responses, as in openapi.json). */
export type * as ApiTypes from './generated/index.js';
export type { ApiClient } from './generated/index.js';
