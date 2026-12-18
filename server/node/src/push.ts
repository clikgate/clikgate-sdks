import type { Core } from './core.js';
import { localError } from './errors.js';
import { encodePathSegment, requireId, type RequestOptions } from './http.js';
import type { PushProvider } from './installations.js';
import type { PushCredential, PushCredentialList, PushSendingSettings, PushSendingStatus, PushTestResult } from './models.js';

/**
 * Push sent by Clikgate (`clikgate.push`): upload the app's Apple push key or Firebase service account once, turn
 * sending on, and Clikgate sends the app's flow push messages. The keys are encrypted at rest and never returned. The
 * SDK never logs or puts in an error message the `.p8` key, the service account or a device token.
 *
 * @packageDocumentation
 */

/** Options of `updateSending`. Only the settings you give change; at least one is required. */
export interface UpdatePushSendingParams {
  /** Clikgate sends the app's flow push messages. Turning it on needs a stored key that isn't marked invalid. */
  clikgateSends?: boolean | null;
}

/** An Apple push key for `setApnsCredentials`. Sent as given; it replaces the app's stored Apple key. */
export interface ApnsCredentialsParams {
  /** Apple's 10-character key ID. */
  keyId: string;
  /** Apple's 10-character team ID. */
  teamId: string;
  /** The app's bundle ID. */
  topic: string;
  /** The private key text of the `.p8` file (`-----BEGIN PRIVATE KEY-----…`). Never logged. */
  p8: string;
  /** `production` or `sandbox`. Unset: `production` for live keys, `sandbox` for test keys. */
  environment?: 'production' | 'sandbox' | (string & {}) | null;
}

/** A Firebase service account for `setFcmCredentials`. Sent as given; it replaces the app's stored Firebase key. */
export interface FcmCredentialsParams {
  /** The Firebase project ID. */
  projectId: string;
  /** The service account file from the Firebase console: its text, or the parsed file. Never logged. */
  serviceAccountJson: string | Record<string, unknown>;
}

/** Options of `testCredentials`. */
export interface TestPushCredentialsParams {
  /** `apns` or `fcm`: which stored key to test. */
  provider: PushProvider;
  /** A device push token of your own test device. Never logged. */
  token: string;
  /** Firebase only: ask Firebase to check the push without delivering it. */
  validateOnly?: boolean | null;
}

function text(value: unknown, param: string): string {
  if (typeof value !== 'string' || value.length === 0) throw localError('invalid_argument', `${param} must be a non-empty string.`, param);
  return value;
}

function serviceAccount(value: unknown): string | Record<string, unknown> {
  if (typeof value === 'string' && value.length > 0) return value;
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0) return value as Record<string, unknown>;
  throw localError('invalid_argument', 'service_account_json must be the service account file: its text or the parsed object.', 'service_account_json');
}

/** The `push_sending` body of `updateSending` (exported for the tests). @internal */
export function pushSendingBody(params: UpdatePushSendingParams): Record<string, unknown> {
  const p = (params && typeof params === 'object' ? params : {}) as UpdatePushSendingParams;
  const body: Record<string, unknown> = {};
  if (p.clikgateSends != null) {
    if (typeof p.clikgateSends !== 'boolean') throw localError('invalid_argument', 'clikgate_sends must be true or false.', 'clikgate_sends');
    body.clikgate_sends = p.clikgateSends;
  }
  if (Object.keys(body).length === 0) throw localError('invalid_argument', 'Give at least one push sending setting.', 'settings');
  return body;
}

function appPath(appId: string, rest: string): string {
  return `/v1/apps/${encodePathSegment(requireId(appId, 'app_id'))}${rest}`;
}

/**
 * Push sent by Clikgate: `getSendingStatus`, `updateSending`, `setApnsCredentials`, `setFcmCredentials`,
 * `listCredentials`, `deleteCredentials`, `testCredentials`.
 */
export class Push {
  /** @internal */
  constructor(private readonly core: Core) {}

  /**
   * The app's push sending status: both switches, the stored keys, devices with a token and the last 7 days
   * (`GET /v1/apps/{app_id}/push-sending`, scope `apps:read`).
   *
   * @example
   * const status = await clikgate.push.getSendingStatus(appId);
   * console.log(status.clikgate_sends, status.can_turn_on, status.last_7_days.delivered);
   */
  async getSendingStatus(appId: string, requestOptions: RequestOptions = {}): Promise<PushSendingStatus> {
    const path = appPath(appId, '/push-sending');
    const { data } = await this.core.requester.request<PushSendingStatus>({ method: 'GET', path, ...requestOptions });
    return data;
  }

  /**
   * Turn sending of the app's flow push messages by Clikgate on or off (`PATCH /v1/apps/{app_id}/sdk-settings`, scope
   * `apps:manage`). Only the settings you give change. Returns the stored settings.
   *
   * @example
   * await clikgate.push.updateSending(appId, { clikgateSends: true });
   */
  async updateSending(appId: string, params: UpdatePushSendingParams, requestOptions: RequestOptions = {}): Promise<PushSendingSettings> {
    const path = appPath(appId, '/sdk-settings');
    const body = { push_sending: pushSendingBody(params) };
    const { data } = await this.core.requester.request<{ sdk_settings?: { push_sending?: PushSendingSettings } }>({ method: 'PATCH', path, body, ...requestOptions });
    return (data?.sdk_settings?.push_sending ?? {}) as PushSendingSettings;
  }

  /**
   * Upload the app's Apple push key (`PUT /v1/apps/{app_id}/push-credentials/apns`, scope `apps:manage`). It replaces
   * the stored Apple key. The key is never returned or logged.
   *
   * @example
   * await clikgate.push.setApnsCredentials(appId, { keyId, teamId, topic: 'com.shop.app', p8 });
   */
  async setApnsCredentials(appId: string, params: ApnsCredentialsParams, requestOptions: RequestOptions = {}): Promise<PushCredential> {
    const path = appPath(appId, '/push-credentials/apns');
    const p = (params ?? {}) as Partial<ApnsCredentialsParams>;
    const body: Record<string, unknown> = {
      key_id: text(p.keyId, 'key_id'),
      team_id: text(p.teamId, 'team_id'),
      topic: text(p.topic, 'topic'),
      p8: text(p.p8, 'p8'),
    };
    if (p.environment != null) body.environment = p.environment;
    const { data } = await this.core.requester.request<PushCredential>({ method: 'PUT', path, body, ...requestOptions });
    return data;
  }

  /**
   * Upload the app's Firebase service account (`PUT /v1/apps/{app_id}/push-credentials/fcm`, scope `apps:manage`).
   * It replaces the stored Firebase key. The service account is never returned or logged.
   *
   * @example
   * await clikgate.push.setFcmCredentials(appId, { projectId: 'shop-prod', serviceAccountJson: readFileSync('service-account.json', 'utf8') });
   */
  async setFcmCredentials(appId: string, params: FcmCredentialsParams, requestOptions: RequestOptions = {}): Promise<PushCredential> {
    const path = appPath(appId, '/push-credentials/fcm');
    const p = (params ?? {}) as Partial<FcmCredentialsParams>;
    const body = { project_id: text(p.projectId, 'project_id'), service_account_json: serviceAccount(p.serviceAccountJson) };
    const { data } = await this.core.requester.request<PushCredential>({ method: 'PUT', path, body, ...requestOptions });
    return data;
  }

  /**
   * The app's stored push keys, with their status (`GET /v1/apps/{app_id}/push-credentials`, scope `apps:manage`).
   * Never the keys themselves.
   *
   * @example
   * const { data } = await clikgate.push.listCredentials(appId);
   * for (const c of data) console.log(c.provider, c.status, c.last_error);
   */
  async listCredentials(appId: string, requestOptions: RequestOptions = {}): Promise<PushCredentialList> {
    const path = appPath(appId, '/push-credentials');
    const { data } = await this.core.requester.request<PushCredentialList>({ method: 'GET', path, ...requestOptions });
    return data;
  }

  /**
   * Delete one provider's stored key (`DELETE /v1/apps/{app_id}/push-credentials/{provider}`, scope `apps:manage`).
   * No stored key for the provider is a `NotFoundError`.
   *
   * @example
   * await clikgate.push.deleteCredentials(appId, PushProvider.Fcm);
   */
  async deleteCredentials(appId: string, provider: PushProvider, requestOptions: RequestOptions = {}): Promise<void> {
    const path = appPath(appId, `/push-credentials/${encodePathSegment(text(provider, 'provider'))}`);
    await this.core.requester.request<null>({ method: 'DELETE', path, ...requestOptions });
  }

  /**
   * Send one silent check push with the stored key to your own test device, and get Apple's or Firebase's answer
   * (`POST /v1/apps/{app_id}/push-credentials/test`, scope `apps:manage`). The token is never logged.
   *
   * @example
   * const r = await clikgate.push.testCredentials(appId, { provider: 'fcm', token: testDeviceToken });
   * console.log(r.result, r.provider_reason);
   */
  async testCredentials(appId: string, params: TestPushCredentialsParams, requestOptions: RequestOptions = {}): Promise<PushTestResult> {
    const path = appPath(appId, '/push-credentials/test');
    const p = (params ?? {}) as Partial<TestPushCredentialsParams>;
    const body: Record<string, unknown> = { provider: text(p.provider, 'provider'), token: text(p.token, 'token') };
    if (p.validateOnly != null) {
      if (typeof p.validateOnly !== 'boolean') throw localError('invalid_argument', 'validate_only must be true or false.', 'validate_only');
      body.validate_only = p.validateOnly;
    }
    const { data } = await this.core.requester.request<PushTestResult>({ method: 'POST', path, body, ...requestOptions });
    return data;
  }
}
