// @clikgate/signing: the Clikgate message signing core. SPEC.md is the contract; this is its reference.
export { VERSION } from './version.js';
export {
  MAX_CANONICAL_BYTES,
  MAX_CANONICAL_DEPTH,
  MAX_CANONICAL_INTEGER,
  CanonicalError,
  canonicalBytes,
  canonicalNumber,
  canonicalize,
  isCanonicalNumber,
  isCanonicalObject,
  parseCanonical,
  type CanonicalErrorCode,
  type CanonicalObject,
  type CanonicalValue,
} from './canonical.js';
export {
  KEY_ROLES,
  KeyError,
  formatSecretKey,
  keyId,
  localSigningKey,
  lowS,
  makePublicKey,
  makeSecretKey,
  parsePublicKey,
  parseSecretKey,
  publicKeyOf,
  type KeyAlgorithm,
  type KeyErrorCode,
  type KeyRole,
  type PublicKey,
  type SecretKey,
  type SigningKey,
} from './keys.js';
export { SIGNATURE_PURPOSES, ecdsaDerToRaw, ecdsaRawToDer, signDocument, signingInput, verifyDocument, type Signature, type SignaturePurpose } from './signature.js';
export {
  documentType,
  documentsDigest,
  readMessageDocument,
  readRevocationNotice,
  readSetupCheck,
  writeRevocationNotice,
  type AppRef,
  type DocumentProblem,
  type MessageDocument,
  type Mode,
  type RevocationNotice,
  type SetupCheckDocument,
} from './document.js';
export { RulesError, defaultRules, loadRules, parseRules, redact, redactKeys, type Rules, type RulesInput, type RulesMode } from './rules-file.js';
export { checkMessage } from './rules.js';
export { reasons, languageName, MAX_REASONS, type Reason, type ReasonCode } from './reasons.js';
export { blockedWords, contactAllowances, contactDetails, fold, placeholdersIn, secretRequestRules, secretRequests, textDirection, valueSecretWords, wordList, type ContactFinding, type ContactKind, type TextDirection } from './text.js';
export { TABLE_VERSION, TLD_LIST_VERSION, UNICODE_VERSION } from './data.js';
export { domainAllowed, isClikgateLinkHost, isHost, isSharedSuffix, pathParameters, readActionPattern, readAppLink, readAppPath, readDomainPattern, readHttpsAppLink, readPathPattern, readServiceAddress, readWebAddress, schemeOf } from './address.js';
export {
  MAX_DOCUMENTS,
  MAX_REQUEST_BYTES,
  PROTOCOL,
  addressAllowed,
  addressInRange,
  checkRequestSignature,
  clientAddress,
  isEmail,
  isUnicodeJson,
  readAddressRange,
  readIpAddress,
  readRequest,
  requestSignature,
  type HeldResponse,
  type Person,
  type RefusedResponse,
  type SignedResponse,
  type SignerInfo,
  type SigningRequest,
  type SigningResponse,
} from './request.js';
export {
  AUTOMATIC_WARNING,
  OPEN_PATHS_WARNING,
  Signer,
  SigningConfigurationError,
  SigningUnavailableError,
  checkSignerOptions,
  createSigner,
  splitKeyList,
  type ConfigurationCode,
  type DecisionRecord,
  type HandleOptions,
  type KeyInput,
  type SignerOptions,
  type SignerStatus,
  type SigningLogger,
  type VaultResolver,
} from './engine.js';
export {
  chatText,
  decisionToken,
  makeToken,
  readSignedToken,
  readToken,
  reviewUrl,
  webhookSignature,
  type ApprovalAnswer,
  type ApprovalCallback,
  type ApprovalCallbackView,
  type ApprovalDecision,
  type ApprovalView,
  type FetchLike,
} from './approval.js';
export { approvalPage, type PageRequest } from './approval-page.js';
export { ApiError, createApi, nodeFetch, readLeaseAnswer, type ApiOptions, type ClikgateApi, type LeaseAnswer, type LeaseBody, type LeasedRequest, type ResultAnswer } from './api.js';
export { SigningWorker, backoffMs, type WorkerOptions } from './worker.js';
export { fetchRoute, nodeRoute, routeHandler, routePrecheck, type RouteRequest, type RouteResponse } from './handler.js';
export {
  MAX_SIGNATURES,
  MAX_TRUSTED_KEYS,
  acceptPlaceholderValue,
  acceptRevocation,
  deepLinkTarget,
  mayShowNow,
  newAppState,
  trustedKeys,
  valueLetterBase,
  verifyManifest,
  verifyMessage,
  type AppState,
  type AppTrust,
  type DeepLinkTarget,
  type SignedEntry,
  type SignedNotice,
  type VerificationFailure,
  type VerificationResult,
} from './verify.js';
export { VaultError, isVaultReference, readVaultReference, signAwsRequest, vaultResolver, type AwsCredentials, type VaultOptions, type VaultReference } from './vault/index.js';
