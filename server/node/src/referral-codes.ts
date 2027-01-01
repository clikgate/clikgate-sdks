import type { Core } from './core.js';
import { localError } from './errors.js';
import { encodePathSegment, formatDate, requireId, type RequestOptions } from './http.js';
import { defined, paginate, type PageIterator } from './pager.js';
import type { ReferralCode, ReferralCodeCheck, ReferralCodePage, ReferralCodeSuggestion } from './models.js';

/**
 * Who a custom referral code belongs to. Customer IDs only: an owner is never found by email or phone.
 *
 * - `{ type: 'person', customerId, displayName? }`: a person by your customer ID (sent as `customer_user_id`), found
 *   or made as a referrer of the programme.
 * - `{ type: 'person', referrerId }`: an existing referrer of the programme.
 * - `{ type: 'partner', partnerId }`: a partner (a creator or agent).
 * - `{ type: 'campaign', name }`: a new campaign owner (radio, events, posters: no person).
 * - `{ type: 'campaign', referrerId }`: an existing campaign owner.
 */
export type ReferralCodeOwner =
  | { type: 'person'; customerId: string; displayName?: string; referrerId?: undefined }
  | { type: 'person'; referrerId: string; customerId?: undefined; displayName?: undefined }
  | { type: 'partner'; partnerId: string }
  | { type: 'campaign'; name: string; referrerId?: undefined }
  | { type: 'campaign'; referrerId: string; name?: undefined };

/** Platforms a referral code works on. */
export type ReferralCodePlatform = 'ios' | 'android' | 'web' | (string & {});

/** Fields of `referralCodes.create`. Pass a `code` or `generate: true` (exactly one). */
export interface ReferralCodeCreateParams {
  programId: string;
  owner: ReferralCodeOwner;
  /** Your own code: 4-20 letters and digits, any case (kept in upper case). A code in use is `code_taken`. */
  code?: string;
  /** `true` for a generated 8-character code. */
  generate?: boolean;
  /** A `Date` or an RFC 3339 string. */
  validFrom?: Date | string;
  /** A `Date` or an RFC 3339 string. */
  validUntil?: Date | string;
  /** 1 to 10,000,000. */
  maxUses?: number;
  /** Empty: every platform. */
  platforms?: ReferralCodePlatform[];
  /** ISO 3166-1 alpha-2 codes; empty: every country. */
  countries?: string[];
  /** Up to 80 characters. */
  label?: string;
}

/**
 * Fields of `referralCodes.update`: only the fields given are sent. `null` clears `validFrom`, `validUntil`,
 * `maxUses` and `label`. `code` and `programId` change only before the code's first use (`code_locked`).
 */
export interface ReferralCodeUpdateParams {
  owner?: ReferralCodeOwner;
  validFrom?: Date | string | null;
  validUntil?: Date | string | null;
  maxUses?: number | null;
  platforms?: ReferralCodePlatform[];
  countries?: string[];
  label?: string | null;
  code?: string;
  programId?: string;
}

/** Filters of `referralCodes.list` / `listPage`. */
export interface ReferralCodeListParams {
  programId?: string;
  /** `custom` or `program`. */
  origin?: 'custom' | 'program' | (string & {});
  /** `active` or `disabled`. */
  status?: 'active' | 'disabled' | (string & {});
  /** `person`, `partner` or `campaign`. */
  ownerType?: 'person' | 'partner' | 'campaign' | (string & {});
  referrerId?: string;
  partnerId?: string;
  /** Search text. */
  q?: string;
  /** 1-100 per page. */
  limit?: number;
  startingAfter?: string;
  endingBefore?: string;
}

function codePath(codeId: string): string {
  return `/v1/referral-codes/${encodePathSegment(requireId(codeId, 'code_id'))}`;
}

function dateOrNull(value: Date | string | null | undefined): string | null | undefined {
  if (value === undefined || value === null) return value;
  return formatDate(value);
}

function ownerWire(owner: unknown): Record<string, unknown> {
  if (!owner || typeof owner !== 'object' || Array.isArray(owner)) throw localError('invalid_argument', 'owner is required: a person, partner or campaign.', 'owner');
  const o = owner as Record<string, unknown>;
  const customerId = o.customerId === undefined ? undefined : requireId(o.customerId, 'customer_id');
  return defined({ type: o.type, customer_user_id: customerId, display_name: o.displayName, referrer_id: o.referrerId, partner_id: o.partnerId, name: o.name });
}

/**
 * Custom referral codes: codes you make by hand in a referral programme, for a person (by your customer ID), a
 * partner or a campaign, each with its own short link and QR code. The programme's own codes are listed too
 * (`origin: "program"`) but are read-only here. Customer IDs and owner display names are never logged.
 */
export class ReferralCodes {
  /** @internal */
  constructor(private readonly core: Core) {}

  /**
   * Make a custom referral code. A code in use throws a `ConflictError` (`code_taken`, with 3 free codes in
   * `error.raw.suggestions`); `check` answers first without making anything.
   *
   * @example
   * const code = await clikgate.referralCodes.create({ programId: 'rpg_01J…', owner: { type: 'person', customerId: user.id }, code: 'LAGOSFAIR', maxUses: 500 });
   * console.log(code.code, code.url);
   */
  async create(params: ReferralCodeCreateParams, requestOptions: RequestOptions = {}): Promise<ReferralCode> {
    const programId = requireId(params?.programId, 'program_id');
    const owner = ownerWire(params.owner);
    const body = defined({
      program_id: programId,
      owner,
      code: params.code,
      generate: params.generate,
      valid_from: dateOrNull(params.validFrom),
      valid_until: dateOrNull(params.validUntil),
      max_uses: params.maxUses,
      platforms: params.platforms,
      countries: params.countries,
      label: params.label,
    });
    const { data } = await this.core.requester.request<ReferralCode>({ method: 'POST', path: '/v1/referral-codes', body, ...requestOptions });
    return data;
  }

  /**
   * Fetch one page of referral codes (custom and programme codes).
   *
   * @example
   * const page = await clikgate.referralCodes.listPage({ programId: 'rpg_01J…', status: 'active', limit: 100 });
   */
  async listPage(params: ReferralCodeListParams = {}, requestOptions: RequestOptions = {}): Promise<ReferralCodePage> {
    const query = defined({
      program_id: params.programId,
      origin: params.origin,
      status: params.status,
      owner_type: params.ownerType,
      referrer_id: params.referrerId,
      partner_id: params.partnerId,
      q: params.q,
      limit: params.limit,
      starting_after: params.startingAfter,
      ending_before: params.endingBefore,
    });
    const { data } = await this.core.requester.request<ReferralCodePage>({ method: 'GET', path: '/v1/referral-codes', query, ...requestOptions });
    return { ...data, data: data?.data ?? [] };
  }

  /**
   * Iterate over every referral code, fetching pages lazily.
   *
   * @example
   * for await (const code of clikgate.referralCodes.list({ programId: 'rpg_01J…', origin: 'custom' })) {
   *   console.log(code.code, code.uses);
   * }
   */
  list(params: ReferralCodeListParams = {}, requestOptions: RequestOptions = {}): PageIterator<ReferralCode> {
    return paginate((cursor) => this.listPage(cursor ? { ...params, startingAfter: cursor } : params, requestOptions));
  }

  /**
   * Fetch a referral code by ID.
   *
   * @example
   * const code = await clikgate.referralCodes.get('cod_01J…');
   * console.log(code.status, code.stats?.sign_ups);
   */
  async get(codeId: string, requestOptions: RequestOptions = {}): Promise<ReferralCode> {
    const { data } = await this.core.requester.request<ReferralCode>({ method: 'GET', path: codePath(codeId), ...requestOptions });
    return data;
  }

  /**
   * Change a custom referral code. Only the fields given are sent; `null` clears `validFrom`, `validUntil`,
   * `maxUses` and `label`. A programme code throws a `ConflictError` (`program_code_read_only`).
   *
   * @example
   * await clikgate.referralCodes.update('cod_01J…', { maxUses: 1000, validUntil: null });
   */
  async update(codeId: string, params: ReferralCodeUpdateParams, requestOptions: RequestOptions = {}): Promise<ReferralCode> {
    const path = codePath(codeId);
    const p = params ?? {};
    const body = defined({
      owner: p.owner === undefined || p.owner === null ? p.owner : ownerWire(p.owner),
      valid_from: dateOrNull(p.validFrom),
      valid_until: dateOrNull(p.validUntil),
      max_uses: p.maxUses,
      platforms: p.platforms,
      countries: p.countries,
      label: p.label,
      code: p.code,
      program_id: p.programId,
    });
    const { data } = await this.core.requester.request<ReferralCode>({ method: 'PATCH', path, body, ...requestOptions });
    return data;
  }

  /**
   * Disable a referral code (idempotent). A disabled code answers like an unknown code everywhere; it is never
   * deleted or given to anyone else.
   *
   * @example
   * await clikgate.referralCodes.disable('cod_01J…');
   */
  async disable(codeId: string, requestOptions: RequestOptions = {}): Promise<ReferralCode> {
    const { data } = await this.core.requester.request<ReferralCode>({ method: 'POST', path: `${codePath(codeId)}/disable`, ...requestOptions });
    return data;
  }

  /**
   * Enable a disabled referral code again (idempotent).
   *
   * @example
   * await clikgate.referralCodes.enable('cod_01J…');
   */
  async enable(codeId: string, requestOptions: RequestOptions = {}): Promise<ReferralCode> {
    const { data } = await this.core.requester.request<ReferralCode>({ method: 'POST', path: `${codePath(codeId)}/enable`, ...requestOptions });
    return data;
  }

  /**
   * Check whether a code is free, without making anything: `available`, a `reason` (`taken` or `invalid`) and
   * 3 free `suggestions` when it isn't.
   *
   * @example
   * const check = await clikgate.referralCodes.check('LAGOSFAIR');
   * if (!check.available) console.log(check.suggestions);
   */
  async check(code: string, requestOptions: RequestOptions = {}): Promise<ReferralCodeCheck> {
    if (typeof code !== 'string' || code.length === 0) throw localError('invalid_argument', 'code must be a non-empty string.', 'code');
    const { data } = await this.core.requester.request<ReferralCodeCheck>({ method: 'POST', path: '/v1/referral-codes/check', body: { code }, ...requestOptions });
    return data;
  }

  /**
   * Get one free 8-character code to offer.
   *
   * @example
   * const { code } = await clikgate.referralCodes.suggest();
   */
  async suggest(requestOptions: RequestOptions = {}): Promise<ReferralCodeSuggestion> {
    const { data } = await this.core.requester.request<ReferralCodeSuggestion>({ method: 'POST', path: '/v1/referral-codes/generate', ...requestOptions });
    return data;
  }
}
