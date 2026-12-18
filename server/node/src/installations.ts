import type { Core } from './core.js';
import { InvalidRequestError, localError } from './errors.js';
import { encodePathSegment, formatDate, requireId, type RequestOptions } from './http.js';
import { defined } from './pager.js';
import type { PushResultOutcome, PushResults, UninstallCheckRequest, UninstallTrackingSettings, UninstallTrackingStatus } from './models.js';

/**
 * Uninstalls reported by your server (`clikgate.installations`). Your server sends pushes with its own Apple push key and Firebase service account; when Apple
 * or Firebase answers that a device is gone, tell Clikgate. Clikgate never receives a device token here, and no
 * method takes one.
 *
 * @packageDocumentation
 */

/** What a provider's answer to one push says (`pushResultFromApns`, `pushResultFromFcm`). */
export const PushResult = {
  /** The app was uninstalled: report it with `reportUninstalled`. */
  Unregistered: 'unregistered',
  /** The push was delivered: report it with `reportStillInstalled`. */
  Delivered: 'delivered',
  /** Says nothing about the app (a bad token, a quota, a network problem): never report it. */
  Other: 'other',
} as const;
/** `unregistered`, `delivered` or `other`. */
export type PushResult = (typeof PushResult)[keyof typeof PushResult];

/** A push result to report: `unregistered`, `still_installed` or `no_push_token` (a string: values added later work). */
export type PushResultValue = 'unregistered' | 'still_installed' | 'no_push_token' | (string & {});

/** The push providers: Apple (`apns`) and Firebase (`fcm`). */
export const PushProvider = {
  /** Apple Push Notification service. */
  Apns: 'apns',
  /** Firebase Cloud Messaging. */
  Fcm: 'fcm',
} as const;
/** A push provider: `apns` or `fcm` (a string: values added later work). */
export type PushProvider = 'apns' | 'fcm' | (string & {});

/** The most items `reportPushResults` takes in one call. The SDK never splits a batch on its own. */
export const PUSH_RESULTS_MAX_ITEMS = 500;

/** Options of `reportUninstalled` and `reportStillInstalled`. */
export interface ReportPushResultParams {
  /** The Clikgate app the installation belongs to (`app_…`). */
  appId: string;
  /** When the provider answered: a `Date` or an RFC 3339 string. Default: now. */
  observedAt?: Date | string | null;
  /** `apns` or `fcm`. */
  provider?: PushProvider | null;
  /** The `id` of the `installation.uninstall_check_requested` request this answers. */
  checkRequestId?: string | null;
}

/** Options of `reportNoPushToken`. */
export interface ReportNoPushTokenParams {
  /** The Clikgate app the installation belongs to (`app_…`). */
  appId: string;
  /** When your server found there is no push token: a `Date` or an RFC 3339 string. Default: now. */
  observedAt?: Date | string | null;
  /** The `id` of the `installation.uninstall_check_requested` request this answers. */
  checkRequestId?: string | null;
}

/**
 * Who sends the silent pushes that check for uninstalls with your uploaded push keys: `on`, `off`, or `follow_keys`
 * (on while the app has push keys, the default).
 */
export type ClikgatePushChoice = 'on' | 'off' | 'follow_keys';

/** Options of `updateUninstallTracking`. Only the settings you give change; at least one is required. */
export interface UpdateUninstallTrackingParams {
  /** Uninstall tracking for the app, on or off. */
  enabled?: boolean | null;
  /** Your server reports what its own pushes tell it (`reportUninstalled`). */
  serverReports?: boolean | null;
  /** Clikgate asks your server to check (the `installation.uninstall_check_requested` webhook). */
  serverCheckRequests?: boolean | null;
  /** Clikgate sends silent pushes with your uploaded push keys: `on`, `off` or `follow_keys`. */
  clikgatePush?: ClikgatePushChoice | null;
}

const CLIKGATE_PUSH_WIRE: Record<string, boolean | null> = { on: true, off: false, follow_keys: null };

/** The `uninstall_tracking` body of `updateUninstallTracking` (exported for the tests). @internal */
export function uninstallTrackingBody(params: UpdateUninstallTrackingParams): Record<string, unknown> {
  const p = (asObject(params) ?? {}) as UpdateUninstallTrackingParams;
  const routes: Record<string, unknown> = {};
  if (p.serverReports != null) routes.server_reports = bool(p.serverReports, 'server_reports');
  if (p.serverCheckRequests != null) routes.server_check_requests = bool(p.serverCheckRequests, 'server_check_requests');
  if (p.clikgatePush != null) {
    if (typeof p.clikgatePush !== 'string' || !Object.prototype.hasOwnProperty.call(CLIKGATE_PUSH_WIRE, p.clikgatePush)) {
      throw localError('invalid_argument', 'clikgate_push must be on, off or follow_keys.', 'clikgate_push');
    }
    routes.clikgate_push = CLIKGATE_PUSH_WIRE[p.clikgatePush];
  }
  const tracking: Record<string, unknown> = {};
  if (p.enabled != null) tracking.enabled = bool(p.enabled, 'enabled');
  if (Object.keys(routes).length > 0) tracking.routes = routes;
  if (Object.keys(tracking).length === 0) throw localError('invalid_argument', 'Give at least one uninstall tracking setting.', 'settings');
  return tracking;
}

function bool(value: unknown, param: string): boolean {
  if (typeof value !== 'boolean') throw localError('invalid_argument', `${param} must be true or false.`, param);
  return value;
}

/** One item of `reportPushResults`. */
export interface PushResultItem {
  appId: string;
  installationId: string;
  result: PushResultValue;
  /** When the provider answered: a `Date` or an RFC 3339 string. Default: now. */
  observedAt?: Date | string | null;
  provider?: PushProvider | null;
  checkRequestId?: string | null;
}

/** @internal A time as SPEC section 4 sends it: a Date is formatted in UTC, a string goes as given; unset is the SDK clock's now. */
export function timeWire(value: Date | string | null | undefined, now: number, param: string): string {
  if (value == null) return formatDate(new Date(now));
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw localError('invalid_argument', `${param} is not a valid date.`, param);
    return formatDate(value);
  }
  if (typeof value !== 'string') throw localError('invalid_argument', `${param} must be a Date or an RFC 3339 string.`, param);
  // Strings go as given: the API checks them
  return value;
}

function nonEmpty(value: unknown, param: string, what: string): string {
  if (typeof value !== 'string' || value.length === 0) throw localError('invalid_argument', `${what} must be a non-empty string.`, param);
  return value;
}

/** @internal Set the item's index on a local error. */
export function atIndex(index: number, fn: () => Record<string, unknown>): Record<string, unknown> {
  try {
    return fn();
  } catch (err) {
    if (err instanceof InvalidRequestError) err.index = index;
    throw err;
  }
}

/** @internal */
export function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Uint8Array) ? (value as Record<string, unknown>) : null;
}

/**
 * Read Apple's answer to one push: `status` is the HTTP status, `body` the response body (a string, bytes, a parsed
 * object or `null`). `200` is `delivered`; `410` with reason `Unregistered` is `unregistered`; anything else is
 * `other`. Never throws.
 *
 * @example
 * if (installations.pushResultFromApns(res.status, body) === 'unregistered') await clikgate.installations.reportUninstalled(installationId, { appId, provider: 'apns' });
 */
export function pushResultFromApns(status: number, body?: string | Uint8Array | Record<string, unknown> | null): PushResult {
  if (status === 200) return PushResult.Delivered;
  if (status !== 410) return PushResult.Other;
  let parsed: unknown = body;
  try {
    if (body instanceof Uint8Array) parsed = JSON.parse(new TextDecoder().decode(body));
    else if (typeof body === 'string') parsed = JSON.parse(body);
  } catch {
    return PushResult.Other;
  }
  const o = asObject(parsed);
  return o && o.reason === 'Unregistered' ? PushResult.Unregistered : PushResult.Other;
}

const FCM_UNREGISTERED = new Set(['unregistered', 'not_found', 'registration-token-not-registered']);

function fcmCode(code: string): PushResult {
  const c = code.trim().toLowerCase().replace(/^messaging\//, '');
  return FCM_UNREGISTERED.has(c) ? PushResult.Unregistered : PushResult.Other;
}

/**
 * Read Firebase's answer to one push. `null`, `undefined` or `''` is a success (`delivered`). A string is an error
 * code: `UNREGISTERED`, `NOT_FOUND` (any case) or `messaging/registration-token-not-registered` is `unregistered`,
 * any other code is `other`. An object is the FCM HTTP v1 error body (`{ error: { status, details } }`). Never throws.
 *
 * @example
 * try { await getMessaging().send(message); await clikgate.installations.reportStillInstalled(installationId, { appId, provider: 'fcm' }); }
 * catch (e) { if (installations.pushResultFromFcm(e.code) === 'unregistered') await clikgate.installations.reportUninstalled(installationId, { appId, provider: 'fcm' }); }
 */
export function pushResultFromFcm(error?: string | Record<string, unknown> | null): PushResult {
  if (error == null || error === '') return PushResult.Delivered;
  if (typeof error === 'string') return fcmCode(error);
  const inner = asObject(asObject(error)?.error);
  if (!inner) return PushResult.Other;
  if (Array.isArray(inner.details)) {
    for (const d of inner.details) {
      const code = asObject(d)?.errorCode;
      if (typeof code === 'string') return fcmCode(code);
    }
  }
  return typeof inner.status === 'string' ? fcmCode(inner.status) : PushResult.Other;
}

/**
 * The static helpers, without a client: `installations.pushResultFromApns`, `installations.pushResultFromFcm`.
 *
 * @example
 * import { installations } from '@clikgate/node';
 * const result = installations.pushResultFromFcm(error?.code);
 */
export const installations = { pushResultFromApns, pushResultFromFcm } as const;

/** `clikgate.installations`: report what your own pushes tell you (scope `installs:write`). */
export class Installations {
  /** Read Apple's answer to one push (also `installations.pushResultFromApns` without a client). */
  readonly pushResultFromApns = pushResultFromApns;
  /** Read Firebase's answer to one push (also `installations.pushResultFromFcm` without a client). */
  readonly pushResultFromFcm = pushResultFromFcm;

  /** @internal */
  constructor(private readonly core: Core) {}

  /**
   * Report that the app was uninstalled: Apple or Firebase answered that the device is gone
   * (`POST /v1/installations/push-results`, `result: "unregistered"`). The same uninstall reported again is
   * `duplicate`, never a second uninstall.
   *
   * @example
   * const { outcome } = await clikgate.installations.reportUninstalled(installationId, { appId, provider: 'apns' });
   */
  reportUninstalled(installationId: string, params: ReportPushResultParams, requestOptions: RequestOptions = {}): Promise<PushResultOutcome> {
    return this.single(installationId, 'unregistered', params, requestOptions);
  }

  /**
   * Report that a push was delivered, so the app is still installed (`result: "still_installed"`).
   *
   * @example
   * await clikgate.installations.reportStillInstalled(installationId, { appId, provider: 'fcm', checkRequestId: request.id });
   */
  reportStillInstalled(installationId: string, params: ReportPushResultParams, requestOptions: RequestOptions = {}): Promise<PushResultOutcome> {
    return this.single(installationId, 'still_installed', params, requestOptions);
  }

  /**
   * Report that your server has no push token for this installation, so it can't check it (`result: "no_push_token"`).
   *
   * @example
   * await clikgate.installations.reportNoPushToken(installationId, { appId, checkRequestId: request.id });
   */
  reportNoPushToken(installationId: string, params: ReportNoPushTokenParams, requestOptions: RequestOptions = {}): Promise<PushResultOutcome> {
    const p = (params ?? {}) as ReportNoPushTokenParams;
    return this.single(installationId, 'no_push_token', { appId: p.appId, observedAt: p.observedAt, checkRequestId: p.checkRequestId }, requestOptions);
  }

  /**
   * Report up to 500 push results in one call (`POST /v1/installations/push-results`). One bad item never fails the
   * batch: each item's outcome says what happened, in order. The SDK never splits a batch.
   *
   * @example
   * const { results } = await clikgate.installations.reportPushResults([
   *   { appId, installationId: 'a1…', result: 'unregistered', provider: 'apns' },
   *   { appId, installationId: 'b2…', result: 'still_installed', provider: 'apns', checkRequestId: request.id },
   * ]);
   */
  async reportPushResults(items: readonly PushResultItem[], requestOptions: RequestOptions = {}): Promise<PushResults> {
    if (!Array.isArray(items) || items.length === 0) throw localError('invalid_argument', 'Send at least one push result.', 'items');
    if (items.length > PUSH_RESULTS_MAX_ITEMS) throw localError('too_many_items', `Send at most ${PUSH_RESULTS_MAX_ITEMS} push results per call.`, 'items');
    const now = this.core.clock.now();
    const results = items.map((item, i) =>
      atIndex(i, () => {
        const it = asObject(item) as Partial<PushResultItem> | null;
        if (!it) throw localError('invalid_argument', 'Each push result must be an object.', 'items');
        return defined({
          app_id: nonEmpty(it.appId, 'app_id', 'appId'),
          installation_id: nonEmpty(it.installationId, 'installation_id', 'installationId'),
          result: nonEmpty(it.result, 'result', 'result'),
          observed_at: timeWire(it.observedAt, now, 'observed_at'),
          provider: it.provider ?? undefined,
          check_request_id: it.checkRequestId ?? undefined,
        });
      }),
    );
    const { data } = await this.core.requester.request<PushResults>({ method: 'POST', path: '/v1/installations/push-results', body: { results }, ...requestOptions });
    return data;
  }

  /**
   * An uninstall check request, with its status and the answers so far (`GET /v1/uninstall-check-requests/{id}`).
   *
   * @example
   * const request = await clikgate.installations.getCheckRequest('ucr_01J…');
   * console.log(request.status, request.answered_count, request.installations_count);
   */
  async getCheckRequest(requestId: string, requestOptions: RequestOptions = {}): Promise<UninstallCheckRequest> {
    const path = `/v1/uninstall-check-requests/${encodePathSegment(requireId(requestId, 'request_id'))}`;
    const { data } = await this.core.requester.request<UninstallCheckRequest>({ method: 'GET', path, ...requestOptions });
    return data;
  }

  /**
   * The app's uninstall tracking status: the switch, each route, and what arrived (`GET /v1/apps/{app_id}/uninstall-tracking`,
   * scope `apps:read`).
   *
   * @example
   * const status = await clikgate.installations.getUninstallTracking(appId);
   * console.log(status.routes.server_reports, status.last_report_at);
   */
  async getUninstallTracking(appId: string, requestOptions: RequestOptions = {}): Promise<UninstallTrackingStatus> {
    const path = `/v1/apps/${encodePathSegment(requireId(appId, 'app_id'))}/uninstall-tracking`;
    const { data } = await this.core.requester.request<UninstallTrackingStatus>({ method: 'GET', path, ...requestOptions });
    return data;
  }

  /**
   * Turn uninstall tracking and its routes on or off for one app (`PATCH /v1/apps/{app_id}/sdk-settings`, scope
   * `apps:manage`). Only the settings you give change. Returns the stored settings.
   *
   * @example
   * await clikgate.installations.updateUninstallTracking(appId, { enabled: true, serverReports: true, clikgatePush: 'off' });
   */
  async updateUninstallTracking(appId: string, params: UpdateUninstallTrackingParams, requestOptions: RequestOptions = {}): Promise<UninstallTrackingSettings> {
    const path = `/v1/apps/${encodePathSegment(requireId(appId, 'app_id'))}/sdk-settings`;
    const body = { uninstall_tracking: uninstallTrackingBody(params) };
    const { data } = await this.core.requester.request<{ sdk_settings?: { uninstall_tracking?: UninstallTrackingSettings } }>({ method: 'PATCH', path, body, ...requestOptions });
    return (data?.sdk_settings?.uninstall_tracking ?? {}) as UninstallTrackingSettings;
  }

  private async single(installationId: string, result: PushResultValue, params: ReportPushResultParams, requestOptions: RequestOptions): Promise<PushResultOutcome> {
    const p = (params ?? {}) as Partial<ReportPushResultParams>;
    const installation = nonEmpty(installationId, 'installation_id', 'installationId');
    const item = defined({
      app_id: nonEmpty(p.appId, 'app_id', 'appId'),
      installation_id: installation,
      result,
      observed_at: timeWire(p.observedAt, this.core.clock.now(), 'observed_at'),
      provider: p.provider ?? undefined,
      check_request_id: p.checkRequestId ?? undefined,
    });
    const { data } = await this.core.requester.request<PushResults>({ method: 'POST', path: '/v1/installations/push-results', body: { results: [item] }, ...requestOptions });
    return data.results[0] as PushResultOutcome;
  }
}
