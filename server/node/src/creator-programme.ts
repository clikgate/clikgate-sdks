import type { Core } from './core.js';
import { localError } from './errors.js';
import { encodePathSegment, requireId, type RequestOptions } from './http.js';
import { defined, paginate, type PageIterator } from './pager.js';
import type {
  Creator,
  CreatorDecisionSettings,
  CreatorEarning,
  CreatorEarningPage,
  CreatorMilestoneList,
  CreatorPage,
  CreatorStatementAdjustment,
  CreatorStatementAdjustmentList,
  CreatorUserLink,
} from './models.js';

/**
 * Reason codes for `reject`, `hold` and `reverse` (SPEC 44.1), as plain strings.
 *
 * @example
 * await clikgate.creatorProgramme.reject(programId, earningId, { reasonCode: RejectReason.NotEligible });
 */
export const RejectReason = {
  DuplicateCustomer: 'duplicate_customer',
  Refunded: 'refunded',
  AccountClosed: 'account_closed',
  TermsBroken: 'terms_broken',
  NotEligible: 'not_eligible',
  Other: 'other',
} as const;
/** One of {@link RejectReason}, or a code added later. */
export type RejectReasonValue = (typeof RejectReason)[keyof typeof RejectReason] | (string & {});

/** Why your server couldn't give an in-app reward (`markDeliveryFailed`), as plain strings. */
export const DeliveryFailReason = {
  UserNotFound: 'user_not_found',
  AccountClosed: 'account_closed',
  NotEligible: 'not_eligible',
  Other: 'other',
} as const;
/** One of {@link DeliveryFailReason}, or a reason added later. */
export type DeliveryFailReasonValue = (typeof DeliveryFailReason)[keyof typeof DeliveryFailReason] | (string & {});

/** Filters of `creatorProgramme.listEarnings` / `listEarningsPage`. */
export interface CreatorEarningListParams {
  /**
   * An earning status (`on_hold`, `earned`, `needs_decision`, `approved`, `paid`, `applied`, `removed`,
   * `reversed`) or a work list (`awaiting_decision`, `waiting_for_link`, `delivery_failed`, `delivery_overdue`).
   */
  status?: string;
  partnerId?: string;
  /** `money`, `credit`, `gift` or `in_app`. */
  rewardType?: 'money' | 'credit' | 'gift' | 'in_app' | (string & {});
  /** 1-100 per page. */
  limit?: number;
  startingAfter?: string;
  endingBefore?: string;
}

/** Filters of `creatorProgramme.listCreators` / `listCreatorsPage`. */
export interface CreatorListParams {
  /** `invited`, `applied`, `active`, `paused` or `removed`. */
  status?: 'invited' | 'applied' | 'active' | 'paused' | 'removed' | (string & {});
  /** Search text (name, handle, code). */
  search?: string;
  groupId?: string;
  /** 1-100 per page. */
  limit?: number;
  startingAfter?: string;
  endingBefore?: string;
}

/** Fields of `creatorProgramme.addCreator`. */
export interface CreatorAddParams {
  displayName: string;
  /** The creator's email (never logged). */
  email: string;
  handles?: string[];
  /** 4-20 letters and digits. */
  code?: string;
  /** Defaults to true on the API. */
  sendInvitation?: boolean;
  groupId?: string;
  /** Your own user ID for this creator, linked as the creator is added (never an email or phone number). */
  externalUserId?: string;
}

/** Fields of `reject` and `reverse`. */
export interface CreatorDecisionParams {
  reasonCode: RejectReasonValue;
  /** Up to 300 characters; creators never see it. */
  note?: string;
}

/** Fields of `hold`. */
export interface CreatorHoldParams extends CreatorDecisionParams {
  /** 1 to 90 extra days (at most 90 in all per earning). */
  days: number;
}

/** Fields of `markDelivered` and `markGiven`. */
export interface CreatorDeliveredParams {
  /** Your own voucher or grant ID, up to 100 characters. */
  reference?: string;
}

/** Fields of `markDeliveryFailed`. */
export interface CreatorDeliveryFailedParams {
  reason: DeliveryFailReasonValue;
  note?: string;
}

/** Fields of `linkUser`. */
export interface CreatorLinkUserParams {
  /** Your own user ID, 1 to 128 characters (never an email or phone number). */
  externalUserId: string;
  /** `per_…`, a person Clikgate knows. */
  personId?: string;
}

/** Fields of `addStatementAdjustment`. */
export interface CreatorAdjustmentParams {
  /** The statement month the note is about, `YYYY-MM`. */
  month: string;
  /** Up to 300 characters. */
  text: string;
  /** Signed, minor units of the programme currency; shown on the statement only. */
  amountMinor?: number;
}

/** Fields of `updateDecisionSettings`; only the ones given are sent. */
export interface CreatorDecisionSettingsParams {
  /** `manual`, `automatic` or `business` (Business decides). */
  decisionMode?: 'manual' | 'automatic' | 'business' | (string & {});
  /** Business decides: 1 to 90 days to decide. */
  decisionTimeoutDays?: number;
  /** Business decides, with no decision in time: `keep_waiting`, `approve` or `reject`. */
  decisionTimeoutAction?: 'keep_waiting' | 'approve' | 'reject' | (string & {});
  /** 1 to 720: an in-app reward your server hasn't confirmed by then shows as overdue. */
  deliveryOverdueHours?: number;
}

/** A milestone's reward beyond cash, in wire form (SPEC 44.1). */
export interface CreatorMilestoneRewardInput {
  /** `in_app` or `gift` (an other reward). */
  type: 'in_app' | 'gift' | (string & {});
  /** The label creators see, up to 80 characters. */
  label: string;
  /** In-app: your machine name for it. */
  reward_key?: string;
  quantity?: number;
  /** For your cost reports only. */
  value_minor?: number;
  /** `server` or `manual`. */
  delivery?: 'server' | 'manual' | (string & {});
}

/**
 * One milestone for `updateMilestones`, in wire form: after `count` approved actions of `trigger`, give
 * `amount_minor` (money) or `reward`, once per creator. `id` keeps an unchanged milestone.
 */
export interface CreatorMilestoneInput {
  id?: string;
  /** `paid_order`, `new_paying_customer`, `goal` (with `goal_key`) or `install`. */
  trigger: string;
  goal_key?: string;
  count: number;
  amount_minor?: number;
  reward?: CreatorMilestoneRewardInput;
}

function programPath(programId: string): string {
  return `/v1/partner-programs/${encodePathSegment(requireId(programId, 'program_id'))}`;
}

function earningPath(programId: string, earningId: string): string {
  const base = programPath(programId);
  return `${base}/earnings/${encodePathSegment(requireId(earningId, 'earning_id'))}`;
}

function partnerPath(programId: string, partnerId: string): string {
  const base = programPath(programId);
  return `${base}/partners/${encodePathSegment(requireId(partnerId, 'partner_id'))}`;
}

function required(value: unknown, param: string): void {
  if (typeof value !== 'string' || value.length === 0) throw localError('invalid_argument', `${param} is required.`, param);
}

function decisionBody(p: Partial<CreatorDecisionParams> | undefined): Record<string, unknown> {
  required(p?.reasonCode, 'reason_code');
  return defined({ reason_code: p!.reasonCode, note: p!.note });
}

/**
 * The creator programme from your server: read earnings and creators, approve, reject or hold an earning, confirm an
 * in-app reward you gave (or say you couldn't), link a creator to a user of your app and add a statement adjustment
 * note. Clikgate records; you give: nothing here moves money. External user IDs, emails and notes are never logged.
 */
export class CreatorProgramme {
  /** @internal */
  constructor(private readonly core: Core) {}

  private async post<T>(path: string, body: unknown, requestOptions: RequestOptions): Promise<T> {
    const { data } = await this.core.requester.request<T>({ method: 'POST', path, ...(body === undefined ? {} : { body }), ...requestOptions });
    return data;
  }

  /**
   * Fetch one page of earnings.
   *
   * @example
   * const page = await clikgate.creatorProgramme.listEarningsPage(programId, { status: 'awaiting_decision' });
   */
  async listEarningsPage(programId: string, params: CreatorEarningListParams = {}, requestOptions: RequestOptions = {}): Promise<CreatorEarningPage> {
    const path = `${programPath(programId)}/earnings`;
    const query = defined({ status: params.status, partner_id: params.partnerId, reward_type: params.rewardType, limit: params.limit, starting_after: params.startingAfter, ending_before: params.endingBefore });
    const { data } = await this.core.requester.request<CreatorEarningPage>({ method: 'GET', path, query, ...requestOptions });
    return { ...data, data: data?.data ?? [] };
  }

  /**
   * Iterate over every earning, fetching pages lazily.
   *
   * @example
   * for await (const earning of clikgate.creatorProgramme.listEarnings(programId, { status: 'delivery_failed' })) {
   *   console.log(earning.id, earning.delivery_fail_reason);
   * }
   */
  listEarnings(programId: string, params: CreatorEarningListParams = {}, requestOptions: RequestOptions = {}): PageIterator<CreatorEarning> {
    programPath(programId);
    return paginate((cursor) => this.listEarningsPage(programId, cursor ? { ...params, startingAfter: cursor } : params, requestOptions));
  }

  /**
   * Fetch one page of creators.
   *
   * @example
   * const page = await clikgate.creatorProgramme.listCreatorsPage(programId, { status: 'active' });
   */
  async listCreatorsPage(programId: string, params: CreatorListParams = {}, requestOptions: RequestOptions = {}): Promise<CreatorPage> {
    const path = `${programPath(programId)}/partners`;
    const query = defined({ status: params.status, search: params.search, group_id: params.groupId, limit: params.limit, starting_after: params.startingAfter, ending_before: params.endingBefore });
    const { data } = await this.core.requester.request<CreatorPage>({ method: 'GET', path, query, ...requestOptions });
    return { ...data, data: data?.data ?? [] };
  }

  /**
   * Iterate over every creator, fetching pages lazily.
   *
   * @example
   * for await (const creator of clikgate.creatorProgramme.listCreators(programId)) console.log(creator.code);
   */
  listCreators(programId: string, params: CreatorListParams = {}, requestOptions: RequestOptions = {}): PageIterator<Creator> {
    programPath(programId);
    return paginate((cursor) => this.listCreatorsPage(programId, cursor ? { ...params, startingAfter: cursor } : params, requestOptions));
  }

  /**
   * Fetch a creator.
   *
   * @example
   * const creator = await clikgate.creatorProgramme.getCreator(programId, partnerId);
   */
  async getCreator(programId: string, partnerId: string, requestOptions: RequestOptions = {}): Promise<Creator> {
    const { data } = await this.core.requester.request<Creator>({ method: 'GET', path: partnerPath(programId, partnerId), ...requestOptions });
    return data;
  }

  /**
   * Add a creator, optionally linked to your own user ID.
   *
   * @example
   * await clikgate.creatorProgramme.addCreator(programId, { displayName: 'Tola Styles', email: 'tola@example.com', externalUserId: user.id });
   */
  async addCreator(programId: string, params: CreatorAddParams, requestOptions: RequestOptions = {}): Promise<Creator> {
    const path = `${programPath(programId)}/partners`;
    const p = params ?? ({} as CreatorAddParams);
    const body = defined({ display_name: p.displayName, email: p.email, handles: p.handles, code: p.code, send_invitation: p.sendInvitation, group_id: p.groupId, external_user_id: p.externalUserId });
    return this.post<Creator>(path, body, requestOptions);
  }

  /**
   * Approve an earning now (Business decides, or before its hold ends). Clikgate's own checks still apply.
   *
   * @example
   * await clikgate.creatorProgramme.approve(programId, earningId);
   */
  async approve(programId: string, earningId: string, requestOptions: RequestOptions = {}): Promise<CreatorEarning> {
    return this.post<CreatorEarning>(`${earningPath(programId, earningId)}/approve`, undefined, requestOptions);
  }

  /**
   * Reject an earning with a reason code and an optional note (creators never see the note).
   *
   * @example
   * await clikgate.creatorProgramme.reject(programId, earningId, { reasonCode: RejectReason.NotEligible, note: 'KYC not passed' });
   */
  async reject(programId: string, earningId: string, params: CreatorDecisionParams, requestOptions: RequestOptions = {}): Promise<CreatorEarning> {
    const path = `${earningPath(programId, earningId)}/reject`;
    return this.post<CreatorEarning>(path, decisionBody(params), requestOptions);
  }

  /**
   * Hold an earning for more days (1 to 90; at most 90 extra in all).
   *
   * @example
   * await clikgate.creatorProgramme.hold(programId, earningId, { days: 30, reasonCode: 'other', note: 'Waiting for the first repayment' });
   */
  async hold(programId: string, earningId: string, params: CreatorHoldParams, requestOptions: RequestOptions = {}): Promise<CreatorEarning> {
    const path = `${earningPath(programId, earningId)}/hold`;
    if (typeof params?.days !== 'number' || !Number.isFinite(params.days)) throw localError('invalid_argument', 'days is required: 1 to 90.', 'days');
    const body = decisionBody(params);
    return this.post<CreatorEarning>(path, { days: params.days, ...body }, requestOptions);
  }

  /**
   * Reverse an earning before it is paid or given. After that the API answers `settled_use_adjustment`: add a
   * statement adjustment note instead.
   *
   * @example
   * await clikgate.creatorProgramme.reverse(programId, earningId, { reasonCode: RejectReason.Refunded });
   */
  async reverse(programId: string, earningId: string, params: CreatorDecisionParams, requestOptions: RequestOptions = {}): Promise<CreatorEarning> {
    const path = `${earningPath(programId, earningId)}/reverse`;
    return this.post<CreatorEarning>(path, decisionBody(params), requestOptions);
  }

  /**
   * Confirm you gave an in-app reward (idempotent).
   *
   * @example
   * await clikgate.creatorProgramme.markDelivered(programId, reward.earning_id, { reference: grant.id });
   */
  async markDelivered(programId: string, earningId: string, params: CreatorDeliveredParams = {}, requestOptions: RequestOptions = {}): Promise<CreatorEarning> {
    const path = `${earningPath(programId, earningId)}/delivered`;
    return this.post<CreatorEarning>(path, defined({ reference: params?.reference }), requestOptions);
  }

  /**
   * Say you couldn't give an in-app reward, and why.
   *
   * @example
   * await clikgate.creatorProgramme.markDeliveryFailed(programId, earningId, { reason: DeliveryFailReason.UserNotFound });
   */
  async markDeliveryFailed(programId: string, earningId: string, params: CreatorDeliveryFailedParams, requestOptions: RequestOptions = {}): Promise<CreatorEarning> {
    const path = `${earningPath(programId, earningId)}/delivery-failed`;
    required(params?.reason, 'reason');
    return this.post<CreatorEarning>(path, defined({ reason: params.reason, note: params.note }), requestOptions);
  }

  /**
   * Ask Clikgate to send the delivery request again (same idempotency key).
   *
   * @example
   * await clikgate.creatorProgramme.retryDelivery(programId, earningId);
   */
  async retryDelivery(programId: string, earningId: string, requestOptions: RequestOptions = {}): Promise<CreatorEarning> {
    return this.post<CreatorEarning>(`${earningPath(programId, earningId)}/retry-delivery`, undefined, requestOptions);
  }

  /**
   * Record a reward you gave by hand.
   *
   * @example
   * await clikgate.creatorProgramme.markGiven(programId, earningId, { reference: 'HAND-12' });
   */
  async markGiven(programId: string, earningId: string, params: CreatorDeliveredParams = {}, requestOptions: RequestOptions = {}): Promise<CreatorEarning> {
    const path = `${earningPath(programId, earningId)}/mark-given`;
    return this.post<CreatorEarning>(path, defined({ reference: params?.reference }), requestOptions);
  }

  /**
   * Link a creator to a user of your app (replaces an earlier link).
   *
   * @example
   * await clikgate.creatorProgramme.linkUser(programId, partnerId, { externalUserId: user.id });
   */
  async linkUser(programId: string, partnerId: string, params: CreatorLinkUserParams, requestOptions: RequestOptions = {}): Promise<CreatorUserLink> {
    const path = `${partnerPath(programId, partnerId)}/external-user`;
    required(params?.externalUserId, 'external_user_id');
    const body = defined({ external_user_id: params.externalUserId, person_id: params.personId });
    const { data } = await this.core.requester.request<CreatorUserLink>({ method: 'PUT', path, body, ...requestOptions });
    return data;
  }

  /**
   * Remove a creator's link to a user of your app.
   *
   * @example
   * await clikgate.creatorProgramme.unlinkUser(programId, partnerId);
   */
  async unlinkUser(programId: string, partnerId: string, requestOptions: RequestOptions = {}): Promise<CreatorUserLink> {
    const path = `${partnerPath(programId, partnerId)}/external-user`;
    const { data } = await this.core.requester.request<CreatorUserLink>({ method: 'DELETE', path, ...requestOptions });
    return data;
  }

  /**
   * Add an adjustment note to a creator's statement. Nothing is collected or paid.
   *
   * @example
   * await clikgate.creatorProgramme.addStatementAdjustment(programId, partnerId, { month: '2026-12', text: 'Bonus counted twice; corrected.', amountMinor: -500000 });
   */
  async addStatementAdjustment(programId: string, partnerId: string, params: CreatorAdjustmentParams, requestOptions: RequestOptions = {}): Promise<CreatorStatementAdjustment> {
    const base = programPath(programId);
    const partner = encodePathSegment(requireId(partnerId, 'partner_id'));
    required(params?.month, 'month');
    required(params.text, 'text');
    const path = `${base}/statements/${encodePathSegment(params.month)}/partners/${partner}/adjustments`;
    return this.post<CreatorStatementAdjustment>(path, defined({ text: params.text, amount_minor: params.amountMinor }), requestOptions);
  }

  /**
   * Make a test in-app reward your server can approve and confirm (test keys only; never counted).
   *
   * @example
   * const earning = await testClient.creatorProgramme.createTestReward(programId);
   */
  async createTestReward(programId: string, requestOptions: RequestOptions = {}): Promise<CreatorEarning> {
    return this.post<CreatorEarning>(`${programPath(programId)}/test-reward`, undefined, requestOptions);
  }

  /**
   * The user of your app a creator is linked to (`linked: false` when none). Never log `external_user_id`.
   *
   * @example
   * const link = await clikgate.creatorProgramme.getLinkedUser(programId, partnerId);
   */
  async getLinkedUser(programId: string, partnerId: string, requestOptions: RequestOptions = {}): Promise<CreatorUserLink> {
    return this.get<CreatorUserLink>(`${partnerPath(programId, partnerId)}/external-user`, requestOptions);
  }

  /**
   * The adjustment notes on a creator's statement for one month (`YYYY-MM`).
   *
   * @example
   * const { data } = await clikgate.creatorProgramme.listStatementAdjustments(programId, partnerId, '2026-12');
   */
  async listStatementAdjustments(programId: string, partnerId: string, month: string, requestOptions: RequestOptions = {}): Promise<CreatorStatementAdjustmentList> {
    const base = programPath(programId);
    const partner = encodePathSegment(requireId(partnerId, 'partner_id'));
    required(month, 'month');
    return this.get<CreatorStatementAdjustmentList>(`${base}/statements/${encodePathSegment(month)}/partners/${partner}/adjustments`, requestOptions);
  }

  /** The programme's decision settings: the decision mode, the decision time and the overdue hours. */
  async getDecisionSettings(programId: string, requestOptions: RequestOptions = {}): Promise<CreatorDecisionSettings> {
    return this.get<CreatorDecisionSettings>(`${programPath(programId)}/decision-settings`, requestOptions);
  }

  /**
   * Change the decision settings (live keys only); only the fields given are sent.
   *
   * @example
   * await clikgate.creatorProgramme.updateDecisionSettings(programId, { decisionMode: 'business', decisionTimeoutDays: 14 });
   */
  async updateDecisionSettings(programId: string, params: CreatorDecisionSettingsParams, requestOptions: RequestOptions = {}): Promise<CreatorDecisionSettings> {
    const path = `${programPath(programId)}/decision-settings`;
    const p = params ?? {};
    const body = defined({ decision_mode: p.decisionMode, decision_timeout_days: p.decisionTimeoutDays, decision_timeout_action: p.decisionTimeoutAction, delivery_overdue_hours: p.deliveryOverdueHours });
    const { data } = await this.core.requester.request<CreatorDecisionSettings>({ method: 'PUT', path, body, ...requestOptions });
    return data;
  }

  /** The programme's milestones. */
  async getMilestones(programId: string, requestOptions: RequestOptions = {}): Promise<CreatorMilestoneList> {
    return this.get<CreatorMilestoneList>(`${programPath(programId)}/milestones`, requestOptions);
  }

  /**
   * Replace the programme's milestones (live keys only; up to 20; `[]` removes them all).
   *
   * @example
   * await clikgate.creatorProgramme.updateMilestones(programId, [{ trigger: 'paid_order', count: 10, amount_minor: 1000000 }]);
   */
  async updateMilestones(programId: string, milestones: CreatorMilestoneInput[], requestOptions: RequestOptions = {}): Promise<CreatorMilestoneList> {
    const path = `${programPath(programId)}/milestones`;
    if (!Array.isArray(milestones)) throw localError('invalid_argument', 'milestones is required (a list; [] removes them all).', 'milestones');
    const { data } = await this.core.requester.request<CreatorMilestoneList>({ method: 'PUT', path, body: { milestones }, ...requestOptions });
    return data;
  }

  private async get<T>(path: string, requestOptions: RequestOptions): Promise<T> {
    const { data } = await this.core.requester.request<T>({ method: 'GET', path, ...requestOptions });
    return data;
  }
}
