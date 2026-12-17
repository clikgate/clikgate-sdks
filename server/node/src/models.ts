import type * as Gen from './generated/index.js';
import type { ListPage } from './types.js';

/**
 * Typed models of the referrals, privacy, people, installs, codes, customers and segments resources (SPEC sections 28-32, 34).
 * Keys are as the API sends them (snake_case); unknown keys are kept. `amount` (on reward sides) and `created`
 * (on `getOrCreateReferrer`) are added by the SDK.
 */

/** A referrer's counters, refreshed regularly (not live). */
export interface ReferrerStats {
  /** Human clicks on the referrer's link. */
  clicks: number;
  /** Referrals of any status. */
  installs: number;
  /** Referrals past their first qualification step (rejected ones excluded). */
  signups: number;
  /** Open referrals. */
  in_progress: number;
  qualified: number;
  disqualified: number;
  rejected: number;
  /** Share of referees (0 to 1) who uninstalled within 7 days; `null` when none is old enough yet. Absent until first refreshed. */
  referee_uninstall_rate_7d?: number | null;
  [key: string]: unknown;
}

/** A customer who refers others in a referral program. */
export interface Referrer {
  object: 'referrer';
  /** `rfr_…` */
  id: string;
  program_id: string;
  /** Your customer ID (the `customerId` you passed), as the API names it. */
  customer_user_id: string;
  /** The same customer ID (added by the SDK). */
  customerId: string;
  display_name: string | null;
  /** The referral code. */
  code: string;
  external_code: string | null;
  link_id: string | null;
  /** The code URL, else the short link. */
  url: string | null;
  short_url: string | null;
  /** `active` or `blocked` (a plain string: new values can appear). */
  status: 'active' | 'blocked' | (string & {});
  blocked_reason: string | null;
  blocked_at: string | null;
  stats: ReferrerStats;
  /** Your own free-form data about the referrer. */
  attributes: Record<string, unknown>;
  leaderboard_opt_out: boolean;
  quality_score: number | null;
  /** `good`, `watch` or `poor`; `null` until scored. */
  quality_band: string | null;
  last_activity_at: string | null;
  created_at: string;
  updated_at: string;
  livemode: boolean;
  [key: string]: unknown;
}

/** A referrer from `getOrCreateReferrer`: `created` is true when it was just created (the API answered 201). */
export interface ReferrerResult extends Referrer {
  created: boolean;
}

/** One side's reward. Keys without a value are absent. */
export interface RewardSide {
  /** The amount in the currency's minor units (kobo, cents), as the API sends it. */
  amount_minor?: number;
  /** ISO 4217 code, present with `amount_minor`. */
  currency?: string;
  /** The same amount in normal units as a decimal string with the currency's exponent (`"500.00"`). Added by the SDK. */
  amount?: string;
  /** The reward in words. */
  description?: string;
  [key: string]: unknown;
}

/** Reward information, for your records: Clikgate never pays rewards. */
export interface RewardInfo {
  /** What the referrer gets. */
  referrer?: RewardSide;
  /** What the referee gets. */
  referee?: RewardSide;
  note?: string;
  [key: string]: unknown;
}

/** A qualification step the referee completed. */
export interface ReferralStep {
  /** The step's position in the program's steps (0 is the first). */
  index: number;
  /** The step's goal key; absent for identify steps. */
  goal?: string;
  /** `true` for an identify step; absent for goal steps. */
  identify?: boolean;
  completed_at: string;
  source_id?: string | null;
  [key: string]: unknown;
}

/** A referral: an install matched to a referrer, and its progress through the program's steps. */
export interface Referral {
  object: 'referral';
  /** `ref_…` */
  id: string;
  program_id: string;
  referrer_id: string;
  /**
   * `installed`, `signed_up`, `in_progress`, `holding`, `qualified`, `disqualified`, `rejected` or `already_referred`
   * (credited in another programme first); a plain string, so new values can appear.
   */
  status: 'installed' | 'signed_up' | 'in_progress' | 'holding' | 'qualified' | 'disqualified' | 'rejected' | 'already_referred' | (string & {});
  source: string;
  match_type: string | null;
  current_step: number;
  steps_completed: ReferralStep[];
  step_deadline_at: string | null;
  hold_until: string | null;
  qualified_at: string | null;
  disqualified_at: string | null;
  rejected_at: string | null;
  reason: string | null;
  reason_detail?: string | null;
  reason_message?: string | null;
  fraud_flags: string[];
  referee_uninstalled_after_qualification: boolean;
  program: { id: string; name: string; [key: string]: unknown };
  /** The referrer; `customerId` (added by the SDK) equals `customer_user_id`. */
  referrer: { id: string; customer_user_id: string; customerId: string; code: string; [key: string]: unknown };
  /** The referee; `customerId` (added by the SDK) equals `customer_user_id` (`null` until identified). */
  referee: { install_id: string; installation_id: string; customer_user_id: string | null; customerId: string | null; [key: string]: unknown };
  link: { id: string; [key: string]: unknown } | null;
  click_id: string | null;
  /** The program's reward when the referral qualified; absent when there was none. */
  reward_snapshot?: RewardInfo | null;
  /** The referral's status changes, when the API includes them. */
  history?: ReferralStateChange[] | null;
  /** For an `already_referred` attempt: the referral (in another programme) that got the credit. Absent otherwise. */
  winning_referral_id?: string;
  /** For an `already_referred` attempt: the programme that got the credit. Absent otherwise. */
  winning_program_id?: string;
  created_at: string;
  updated_at: string;
  livemode: boolean;
  [key: string]: unknown;
}

/**
 * A new user's later referral attempt in another programme, as `referral.already_referred` webhooks show it: the IDs
 * only. A new user is credited in one programme only, the first whose link or code they used.
 */
export interface ReferralAlreadyReferred {
  object: 'referral';
  /** `ref_…`: this attempt (final, earns nothing). */
  id: string;
  program_id: string;
  referrer_id: string;
  status: 'already_referred';
  reason: 'already_referred';
  /** The referral that got the credit. */
  winning_referral_id: string;
  /** The programme that got the credit. */
  winning_program_id: string;
  created_at: string | null;
  [key: string]: unknown;
}

/**
 * A referral programme. Every organisation has a default one in Live and one in Test (`is_default`), covering the
 * website and every app. `reward` sides carry `amount` (normal units) next to `amount_minor`.
 */
export interface ReferralProgram extends Omit<Gen.ReferralProgramInfoResponse, 'reward' | 'status' | 'qualification'> {
  object: 'referral_program';
  /** `active`, `paused` or `archived` (a plain string: new values can appear). */
  status: 'active' | 'paused' | 'archived' | (string & {});
  /** The qualification rule; `null` while not set (referrals are recorded but never qualify). */
  qualification: Record<string, unknown> | null;
  /** Reward information for your records; absent or `null` when there is none. */
  reward?: RewardInfo | null;
  /** The organisation's default programme for this mode. It can't be archived. */
  is_default: boolean;
  /** The app this programme is the default for, if any. It can't be archived. */
  default_for_app_id: string | null;
  /** True while the organisation's plan doesn't include referrals. */
  locked: boolean;
  /** False while its links have nowhere to send people (no app or website): creating one answers `no_destination`. */
  has_destination: boolean;
  archived_at: string | null;
  [key: string]: unknown;
}

/** One status change of a referral. */
export interface ReferralStateChange {
  from_status: string | null;
  to_status: string;
  reason: string | null;
  actor: string;
  created_at: string;
  [key: string]: unknown;
}

/** One result of a job (only the keys that apply are present). */
export interface JobResult {
  index?: number;
  ok?: boolean;
  referrer_id?: string;
  link_id?: string;
  created?: boolean;
  /** Exports and downloads: a signed link to the file and when it stops working (Unix seconds). */
  url?: string;
  expires_at?: number;
  rows?: number;
  files?: number;
  run_id?: string;
  /** Test data resets: the kind of data deleted and how many rows. */
  table?: string;
  deleted?: number;
  error?: { type: string; code: string; message?: string; param?: string | null; [key: string]: unknown };
  [key: string]: unknown;
}

/** A background job, e.g. a referrer import. */
export interface Job {
  object: 'job';
  id: string;
  type: string;
  status: string;
  total: number;
  succeeded: number;
  failed: number;
  results: JobResult[];
  created_at: string;
  finished_at: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** A privacy request (access, export, delete or erasure). */
export interface PrivacyRequest {
  object: 'privacy_request';
  id: string;
  app_id: string | null;
  type: string;
  subject_type: string;
  /** `pending`, `running`, `completed` or `failed`. */
  status: string;
  /** Set once completed: an export's `{download_url, expires_at, installs, goal_name_events}`, or an erasure's counts. */
  result: Gen.PrivacyExportResult | Record<string, number> | null;
  error: string | null;
  created_at: string;
  completed_at: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** A person: one customer across clicks, installs and your customer ID. */
export interface Person extends Gen.PersonInfoResponse {
  object: 'person';
  [key: string]: unknown;
}

/** A person as `people.search` lists them. */
export interface PersonSummary extends Gen.PersonSummaryResponse {
  [key: string]: unknown;
}

/** An app install. */
export interface Install extends Gen.InstallInfoResponse {
  object: 'install';
  [key: string]: unknown;
}

/** A payment report decided by a trusted confirmation (`payment.*` webhooks). */
export interface PaymentReport extends Gen.PaymentReportInfoResponse {
  object: 'payment_report';
  [key: string]: unknown;
}

/** A conversion as `conversion.*` webhooks show it. */
export interface ConversionObject extends Gen.ConversionInfoResponse {
  object: 'conversion';
  [key: string]: unknown;
}

/** The answer of `codes.redeem`. */
export interface CodeRedemption {
  object: 'code_redemption';
  offline_touch_id: string;
  code: { code: string; kind: string; link_id: string | null; campaign_id: string | null; referrer_id: string | null; program_id: string | null; [key: string]: unknown };
  /** The referral the redemption created or found; `null` otherwise. */
  referral: Referral | null;
  /** True once the touch is tied to an install. */
  linked: boolean;
  /** Why a referral code didn't create a referral (e.g. `already_referred`); `null` otherwise. */
  referral_error?: { code: string; message: string; [key: string]: unknown } | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** A goal event as `goal.completed` and `goal.reversed` webhooks show it. */
export interface WebhookGoalEvent {
  object: 'goal_event';
  id: string;
  goal: string | null;
  /** Normal units as a decimal string. */
  value: string | null;
  value_minor: number | null;
  currency: string | null;
  first_for_click: boolean | null;
  is_first_customer: boolean | null;
  link: { id: string; [key: string]: unknown } | null;
  campaign: { id: string; [key: string]: unknown } | null;
  clicked_at: string | null;
  occurred_at: string;
  /** The attribution state, e.g. `attributed`. */
  status: string;
  received_as: string | null;
  goal_group: { id: string; name: string; [key: string]: unknown } | null;
  /** Your reference; absent in private mode. */
  reference?: string | null;
  /** `goal.completed` only: the event's person. */
  person?: { id: string; label?: string | null; [key: string]: unknown } | null;
  backfilled?: boolean | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** One phone of a device change (a coarse model only). */
export interface DeviceChangeSide {
  platform: string;
  device_model: string | null;
  [key: string]: unknown;
}

/** A customer moving to another phone (`kind: 'switch'`) or adding one (`second_device`): the `person.device_changed` object. */
export interface DeviceChange {
  object: 'device_change';
  /** `{device_change_id}:{kind}` */
  id: string;
  device_change_id: string;
  person_id: string;
  customer_id: string | null;
  app_id: string;
  kind: 'switch' | 'second_device' | (string & {});
  from: DeviceChangeSide;
  to: DeviceChangeSide;
  from_last_seen_at: string | null;
  to_first_open_at: string;
  /** Days between the two phones, for a switch; `null` for a second device. */
  gap_days: number | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** One page of `people.search`. */
export type PersonSearchPage = ListPage<PersonSummary>;

/** The fields of `links.create` (the API's `AddLinkSchema`). */
export type LinkCreateParams = Gen.AddLinkSchema;
/** The fields of `links.update` (the API's `UpdateLinkSchema`); `null` clears a field. */
export type LinkUpdateParams = Gen.UpdateLinkSchema;

// ---------------------------------------------------------------------------------------------
// Customers and segments (SPEC 34)

/** A customer status key. The organisation names them (`Customer.status.name`). */
export type CustomerStatusKey = 'new' | 'first_time_buyer' | 'repeat' | 'inactive';

/** How a customer first arrived. */
export interface FirstArrival {
  /** A channel word (`instagram`, `whatsapp`, …) or `direct`. */
  channel: string;
  campaign_id?: string | null;
  link_id?: string | null;
  /** The partner or agent whose link it was. */
  partner_id?: string | null;
  [key: string]: unknown;
}

/**
 * One customer of the Customer Trail, by your own customer ID. Amounts are confirmed payments so far (history, never
 * a forecast). `segments` and `attributes` are filled on `customers.get` and `customers.setAttributes`.
 */
export interface Customer {
  object: 'customer';
  /** The Customer Trail id (`ctm_…`). */
  id: string;
  /** Your customer ID (the one identify sent). `null` in private mode. */
  customer_id: string | null;
  /** `false` when the ID came without an identity token. */
  customer_id_verified: boolean;
  first_arrived_from: FirstArrival;
  referred: boolean;
  /** The referrer and their own customer ID (never a name). */
  referred_by: { referrer_id: string | null; customer_id: string | null; [key: string]: unknown } | null;
  first_seen_at: string | null;
  identified_at: string | null;
  /** `null` for organisations without an app. */
  app_installed: boolean | null;
  app_platform: string | null;
  app_language: string | null;
  country: string | null;
  confirmed_payments: number;
  /** Confirmed payments so far in the reporting currency (minor units). */
  paid_so_far: { amount_minor: number; currency: string | null; [key: string]: unknown };
  /** Confirmed payments so far per currency (minor units). */
  paid_by_currency?: Record<string, number>;
  first_payment_at: string | null;
  last_payment_at: string | null;
  average_payment_minor: number | null;
  goals_reached: number;
  friends_referred: number;
  friends_referred_paid: number;
  inapp_seen: number | null;
  inapp_tapped: number | null;
  last_activity: { type: string; at: string | null; goal_key?: string | null; link_id?: string | null; message_id?: string | null; platform?: string | null; [key: string]: unknown } | null;
  status: { key: CustomerStatusKey | (string & {}); name: string; changed_at: string | null; [key: string]: unknown };
  /** The segments the customer is in now. */
  segments?: Array<{ id: string; name: string; [key: string]: unknown }> | null;
  /** Your custom attributes. */
  attributes?: Record<string, string | number | boolean> | null;
  /** The customer's tags (`customers.setTags`). */
  tags?: string[] | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** One page of `customers.list`. */
export interface CustomerPage extends ListPage<Customer> {
  /** The columns this organisation has (no app columns without an app). */
  columns: string[];
  private_mode: boolean;
  [key: string]: unknown;
}

/** One entry of a customer's timeline. */
export interface TimelineEntry {
  /** `click`, `install`, `app_open`, `link_arrival`, `goal`, `payment`, `referred`, `referral_made`, `inapp_seen`, `inapp_tapped`, `signed_up`, `status_changed`, `segment_entered`, `segment_left`, `attributes_changed`, `tags_changed`, `custom_event`, or a newer type. */
  type: string;
  occurred_at: string;
  /** The day in the organisation's time zone (UTC when unset), for grouping. */
  day: string;
  source: 'app' | 'web' | 'server' | 'payment_provider' | 'clikgate' | (string & {});
  /** Anonymous activity that joined at sign-up. */
  before_sign_up: boolean;
  after_first_payment: boolean;
  /** IDs only. */
  details?: Record<string, unknown>;
  [key: string]: unknown;
}

/** One page of a customer's timeline, newest first. The next page: `timeline(customerId, { before: page.next_cursor })`. */
export interface CustomerTimeline {
  object: 'customer_timeline';
  /** The Customer Trail id (`ctm_…`). */
  customer: string;
  identified_at: string | null;
  /** Where the "first payment" divider goes. */
  first_payment_at: string | null;
  data: TimelineEntry[];
  has_more: boolean;
  next_cursor: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** The confirmation record of a customer deletion (never the customer ID). */
export interface CustomerDeletion {
  object: 'customer_deletion';
  id: string;
  status: 'pending' | 'done' | (string & {});
  requested_at: string;
  due_by: string;
  completed_at: string | null;
  backups_clear_by: string | null;
  /** What was removed, by kind. */
  removed: Record<string, number>;
  livemode: boolean;
  [key: string]: unknown;
}

/** A segment: a named group of customers defined by rules, or a manual group (`kind: 'manual'`). */
export interface Segment {
  object: 'segment';
  /** `seg_…` */
  id: string;
  name: string;
  description: string | null;
  /** `rules` (members follow the rules) or `manual` (people are added and removed by you). */
  kind?: SegmentKind | (string & {});
  /** `{match: 'all' | 'any', conditions: [...]}`; empty for a manual group. */
  rules: Record<string, unknown>;
  /** The ready-made segment this started as, or `null`. */
  ready_made: string | null;
  /** Rules that change with time alone; rechecked every hour. */
  time_based: boolean;
  /** Customers in it now; `null` when fewer than 10. */
  size: number | null;
  /** `"1,204 customers now"` or `"Fewer than 10"`. */
  size_text: string;
  size_updated_at: string | null;
  last_recount_at: string | null;
  created_at: string;
  updated_at: string;
  livemode: boolean;
  [key: string]: unknown;
}

/** Every segment, with the plan's limit. */
export interface SegmentList {
  object: 'list';
  data: Segment[];
  /** Segments the plan allows (ready-made ones don't count), or `null`. */
  limit: number | null;
  used: number;
  [key: string]: unknown;
}

/** A customer in a segment. */
export interface SegmentMember {
  object: 'segment_member';
  /** The Customer Trail id (`ctm_…`). */
  customer: string;
  customer_id: string | null;
  joined_at: string;
  livemode: boolean;
  [key: string]: unknown;
}

/** One page of `segments.members`, with the exact number of members. */
export interface SegmentMemberPage extends ListPage<SegmentMember> {
  total: number;
  [key: string]: unknown;
}

/** A segment's page: size history, movement, sample members and where it is used. */
export interface SegmentSummary {
  object: 'segment_page';
  segment: Segment;
  /** One point per day, oldest first; `size` is `null` under 10. */
  size_history: Array<{ day: string; size: number | null; [key: string]: unknown }>;
  /** Joined and left; each `null` when 1 to 9 ("Fewer than 10"). */
  last_7_days: { joined: number | null; left: number | null; [key: string]: unknown };
  last_30_days: { joined: number | null; left: number | null; [key: string]: unknown };
  /** Up to 10 members, newest first; empty when the segment has fewer than 10. */
  sample: Array<{ customer: string; customer_id: string | null; [key: string]: unknown }>;
  where_used: {
    inapp_messages: Array<Record<string, string>>;
    segments: Array<Record<string, string>>;
    export_schedules: Array<Record<string, string>>;
    webhook_endpoints: number;
    [key: string]: unknown;
  };
  livemode: boolean;
  [key: string]: unknown;
}

/** One tag in use and how many customers have it. */
export interface TagCount {
  tag: string;
  /** Customers with the tag; `null` when fewer than 10. */
  customers: number | null;
  /** `"1,204 customers"` or `"Fewer than 10"`. */
  customers_text: string;
  [key: string]: unknown;
}

/** The tags in use, most used first (up to 200). */
export interface TagList {
  object: 'list';
  data: TagCount[];
  [key: string]: unknown;
}

/** A segment's kind. */
export type SegmentKind = 'rules' | 'manual';

/** The result of `segments.addMembers` and `segments.removeMembers`. */
export interface GroupMembersChange {
  object: 'group_members_change';
  /** Added (or removed) now. */
  changed: number;
  /** Already in the group (or not in it). */
  unchanged: number;
  /** No customer with that ID in the Customer Trail. */
  not_found: number;
  /** Members now; `null` when fewer than 10. */
  size: number | null;
  size_text: string;
  livemode: boolean;
  [key: string]: unknown;
}

/** One answer to a question block of an in-app message. */
export interface QuestionAnswer {
  object: 'question_answer';
  /** `qan_…` */
  id: string;
  /** The message (`iam_…`). */
  message_id: string;
  /** The question block's id inside the message. */
  question_id: string;
  /** Chosen options (single or multiple choice); empty otherwise. */
  option_ids: string[];
  /** 1 to 5 for a rating question. */
  rating: number | null;
  /** A short-text answer, masked (`[phone]`, `[email]`, `[number]`); `null` when not allowed. */
  text: string | null;
  /** The person skipped this (optional) question. */
  skipped: boolean;
  channel: 'inapp' | 'web' | (string & {});
  /** The Customer Trail id (`ctm_…`) when the person has one. */
  customer: string | null;
  /** Your customer ID; `null` for anonymous people and in private mode. */
  customer_id: string | null;
  answered_at: string;
  livemode: boolean;
  [key: string]: unknown;
}

/** One page of question answers, newest first. */
export interface QuestionAnswerPage extends ListPage<QuestionAnswer> {
  [key: string]: unknown;
}

/** The count and share of one option (or one rating, `option_id` `"1"` to `"5"`). */
export interface OptionResult {
  option_id: string;
  /** `null` when fewer than 10 (or withheld). */
  count: number | null;
  /** `"1,204"`, `"Fewer than 10"` or `"Hidden"`. */
  count_text: string;
  /** Share of the question's responses, 0 to 1; `null` with `count`. */
  share: number | null;
  /** Hidden only so that a small group can't be worked out by subtraction (it may be 10 or more). */
  withheld?: boolean;
  [key: string]: unknown;
}

/** Answers from people Clikgate doesn't know: totals only, never their words. */
export interface AnonymousQuestionResult {
  responses: number | null;
  responses_text: string;
  responses_withheld?: boolean;
  skipped: number | null;
  options: OptionResult[];
  ratings: OptionResult[];
  [key: string]: unknown;
}

/** One question's results. Groups of 1 to 9 people are `null` ("Fewer than 10"). */
export interface QuestionResult {
  question_id: string;
  /** People who answered (not skipped); `null` when fewer than 10. */
  responses: number | null;
  responses_text: string;
  responses_withheld?: boolean;
  skipped: number | null;
  /** Choice questions. */
  options: OptionResult[];
  /** Rating questions, when 10 or more answered. */
  average_rating: number | null;
  /** Rating questions: `option_id` `"1"` to `"5"`. */
  ratings: OptionResult[];
  /** Short-text questions: answers with text; `null` when fewer than 10. */
  text_answers: number | null;
  anonymous: AnonymousQuestionResult;
  [key: string]: unknown;
}

/** The results of a message's questions. */
export interface QuestionSummary {
  object: 'question_summary';
  message_id: string;
  /** People who answered at least one question; `null` when fewer than 10. */
  people: number | null;
  people_text: string;
  questions: QuestionResult[];
  /** Reveals by people Clikgate doesn't know; `null` when 1 to 9. */
  anonymous_reveals?: number | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** `customer.status_changed`: a customer's status changed by your status rules. */
export interface CustomerStatusChange {
  object: 'customer_status_change';
  /** Your customer ID; `null` after the customer was deleted. */
  customer_id: string | null;
  status: CustomerStatusKey | (string & {});
  previous_status: CustomerStatusKey | (string & {}) | null;
  occurred_at: string;
  livemode: boolean;
  [key: string]: unknown;
}

/** `segment.entered` / `segment.left`: a customer joined or left a segment. */
export interface SegmentMembership {
  object: 'segment_membership';
  /** Your customer ID; `null` after the customer was deleted. */
  customer_id: string | null;
  segment_id: string;
  occurred_at: string;
  livemode: boolean;
  [key: string]: unknown;
}
