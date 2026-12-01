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
export { RulesError, defaultRules, loadRules, parseRules, type Rules, type RulesInput, type RulesMode } from './rules-file.js';
export { checkMessage } from './rules.js';
export { reasons, languageName, MAX_REASONS, type Reason, type ReasonCode } from './reasons.js';
export { blockedWords, contactAllowances, contactDetails, fold, placeholdersIn, secretRequestRules, secretRequests, wordList, type ContactFinding, type ContactKind } from './text.js';
export { domainAllowed, isHost, pathParameters, readActionPattern, readAppLink, readAppPath, readDomainPattern, readPathPattern, readWebAddress, schemeOf } from './address.js';
export {
  MAX_DOCUMENTS,
  MAX_REQUEST_BYTES,
  PROTOCOL,
  addressAllowed,
  addressInRange,
  checkRequestSignature,
  clientAddress,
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
  Signer,
  SigningConfigurationError,
  SigningUnavailableError,
  checkSignerOptions,
  createSigner,
  type ConfigurationCode,
  type DecisionRecord,
  type KeyInput,
  type SignerOptions,
  type SignerStatus,
  type SigningLogger,
  type VaultResolver,
} from './engine.js';
export { decisionToken, makeToken, readToken, reviewUrl, webhookSignature, type ApprovalAnswer, type ApprovalCallback, type ApprovalDecision, type ApprovalView, type FetchLike } from './approval.js';
export { approvalPage } from './approval-page.js';
export { ApiError, createApi, nodeFetch, type ApiOptions, type ClikgateApi, type LeaseAnswer, type LeaseBody, type LeasedRequest, type ResultAnswer } from './api.js';
export { SigningWorker, backoffMs, type WorkerOptions } from './worker.js';
export { fetchRoute, nodeRoute, routeHandler, type RouteRequest, type RouteResponse } from './handler.js';
export {
  MAX_SIGNATURES,
  MAX_TRUSTED_KEYS,
  acceptPlaceholderValue,
  acceptRevocation,
  newAppState,
  trustedKeys,
  verifyManifest,
  verifyMessage,
  type AppState,
  type AppTrust,
  type SignedEntry,
  type SignedNotice,
  type VerificationFailure,
  type VerificationResult,
} from './verify.js';
export { VaultError, isVaultReference, readVaultReference, signAwsRequest, vaultResolver, type AwsCredentials, type VaultOptions, type VaultReference } from './vault/index.js';
