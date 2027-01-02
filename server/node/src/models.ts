import type * as Gen from './generated/index.js';
import type { ListPage } from './types.js';

/**
 * Typed models of the referrals, privacy, people, installs, codes, customers, segments, flows, website messages,
 * discount code lists, customer imports, installations, carts and referral codes resources (SPEC sections 28-32,
 * 34-38, 43).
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
  /**
   * Which route saw the uninstall: `clikgate_push` (Clikgate's own push check) or `server_report` (your server,
   * `installations.reportUninstalled`); `null` while installed. A string: new values may be added.
   */
  uninstall_source?: 'clikgate_push' | 'server_report' | (string & {}) | null;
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
  /** Customers in it now: always the exact number. */
  size: number | null;
  /** `"1,204 customers now"` or `"3 customers now"`. */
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
  /** One point per day, oldest first; `size` is the exact number. */
  size_history: Array<{ day: string; size: number | null; [key: string]: unknown }>;
  /** Joined and left: always the exact numbers. */
  last_7_days: { joined: number | null; left: number | null; [key: string]: unknown };
  last_30_days: { joined: number | null; left: number | null; [key: string]: unknown };
  /** Up to 10 members, newest first. */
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

// ---------------------------------------------------------------------------------------------------------------------
// Flows, website messages, discount code lists and customer imports.
// Every count of people is `null` when it is 1 to 9 ("Fewer than 10") or withheld so a small group can't be worked out
// by subtraction ("Hidden"); `hidden` maps each such field to why.
// ---------------------------------------------------------------------------------------------------------------------

/** Why a number is `null`: 1 to 9 people, or withheld so a small group can't be worked out by subtraction. */
export type HiddenReason = 'fewer_than_10' | 'withheld' | (string & {});

/** Field name → why it is `null`. Empty or absent when nothing is hidden. */
export type HiddenFields = Record<string, HiddenReason>;

/** A flow's status. */
export type FlowStatus = 'draft' | 'waiting_for_approval' | 'live' | 'paused' | 'archived' | (string & {});

/** A website message's status. */
export type WebsiteMessageStatus = 'draft' | 'waiting_for_approval' | 'scheduled' | 'live' | 'paused' | 'ended' | 'archived' | (string & {});

/** How a result compares the paths: `clear_difference`, `not_clear_yet`, `not_enough_people` or `fewer_than_10`. */
export type AbVerdict = 'clear_difference' | 'not_clear_yet' | 'not_enough_people' | 'fewer_than_10' | (string & {});

/** One flow in `flows.list`. */
export interface FlowListItem {
  object: 'flow';
  /** `flw_…` */
  id: string;
  name: string;
  status: FlowStatus;
  stopped: boolean;
  trigger_type: string | null;
  live_version: number | null;
  has_unpublished_changes: boolean;
  /** `null` when 1 to 9. */
  people_in_flow: number | null;
  people_in_flow_text: string;
  /** In the period; `null` when 1 to 9. */
  conversions: number | null;
  confirmed_revenue_minor: number | null;
  currency: string | null;
  updated_at: string;
  hidden?: HiddenFields;
  livemode: boolean;
  [key: string]: unknown;
}

/** One page of flows, with the period totals. */
export interface FlowPage extends ListPage<FlowListItem> {
  live_flows: number;
  /** `null`: the limit agreed with you. */
  live_flow_limit: number | null;
  /** Flows stopped by a problem. */
  stopped: boolean;
  period_from: string | null;
  period_to: string | null;
  conversions: number | null;
  conversions_text: string;
  revenue: number | null;
  currency: string | null;
  hidden?: HiddenFields;
  [key: string]: unknown;
}

/** Who submitted and approved a flow, or why it was rejected. */
export interface FlowApproval {
  required: boolean;
  submitted_by: string | null;
  submitted_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  rejection_reason: string | null;
  [key: string]: unknown;
}

/** A flow: a journey people move through (waits, messages, splits, actions). */
export interface Flow {
  object: 'flow';
  /** `flw_…` */
  id: string;
  name: string;
  description: string | null;
  status: FlowStatus;
  stopped: boolean;
  trigger_type: string | null;
  live_version_id: string | null;
  live_version: number | null;
  draft_version_id: string | null;
  draft_version: number | null;
  has_unpublished_changes: boolean;
  /** The steps, as the dashboard's flow editor builds them. Sent and returned as given. */
  definition: Record<string, unknown>;
  canvas: Record<string, unknown> | null;
  people_in_flow: number | null;
  people_in_flow_text: string;
  approval: FlowApproval | null;
  template_key: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  published_at: string | null;
  paused_at: string | null;
  archived_at: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** One problem `flows.check` found. */
export interface FlowProblem {
  code: string;
  severity: 'error' | 'warning' | (string & {});
  step_id: string | null;
  field: string | null;
  message: string;
  [key: string]: unknown;
}

/** What publishing a flow would do: problems that block it and whether it needs approval. */
export interface FlowCheck {
  object: 'flow_check';
  ok: boolean;
  needs_approval: boolean;
  problems: FlowProblem[];
  people_at_removed_steps: number | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** One published (or draft) version of a flow. */
export interface FlowVersion {
  object: 'flow_version';
  /** `flv_…` */
  id: string;
  flow_id: string;
  version: number;
  status: 'draft' | 'waiting_for_approval' | 'live' | 'retired' | (string & {});
  definition: Record<string, unknown>;
  move_policy: 'stay' | 'move_at_next_step' | (string & {}) | null;
  note: string | null;
  people_on_version: number | null;
  created_by: string | null;
  created_at: string;
  published_by: string | null;
  published_at: string | null;
  approved_by: string | null;
  retired_at: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** A flow's versions (not paged). */
export interface FlowVersionList {
  object: 'list';
  data: FlowVersion[];
  [key: string]: unknown;
}

/** The answer to adding people to (or removing them from) a flow. Never lists customer IDs. */
export interface FlowPeopleResult {
  object: 'flow_people_request';
  /** The people asked for. */
  accepted: number;
  /** Customer IDs Clikgate doesn't know. */
  unknown: number;
  livemode: boolean;
  [key: string]: unknown;
}

/** A flow's totals over the period. */
export interface FlowTotals {
  entered: number | null;
  active_now: number | null;
  completed: number | null;
  reached_goal: number | null;
  left_early: number | null;
  control: number | null;
  converted: number | null;
  new_paying_customers: number | null;
  confirmed_revenue_minor: number | null;
  currency: string | null;
  conversion_rate: number | null;
  skipped_by_limit: number | null;
  hidden?: HiddenFields;
  [key: string]: unknown;
}

/** A count by reason (why people left, or why they did not enter). */
export interface ReasonCount {
  reason: string;
  count: number | null;
  text: string;
  hidden?: HiddenFields;
  [key: string]: unknown;
}

/** One day of a flow's trend. */
export interface TrendPoint {
  day: string;
  entered: number | null;
  converted: number | null;
  confirmed_revenue_minor: number | null;
  hidden?: HiddenFields;
  [key: string]: unknown;
}

/** What the flow added over its control group. */
export interface FlowLift {
  available: boolean;
  flow_people: number | null;
  control_people: number | null;
  flow_rate: number | null;
  control_rate: number | null;
  extra_conversions: number | null;
  extra_revenue_minor: number | null;
  verdict: AbVerdict | null;
  hidden?: HiddenFields;
  [key: string]: unknown;
}

/** A flow's results over a period. */
export interface FlowResults {
  object: 'flow_results';
  flow_id: string;
  version_id: string | null;
  date_from: string;
  date_to: string;
  timezone: string;
  totals: FlowTotals;
  ended_by_reason: ReasonCount[];
  not_entered_by_reason: ReasonCount[];
  trend: TrendPoint[];
  lift: FlowLift | null;
  credit_note: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** How many people a step ended with one outcome. */
export interface StepOutcomeCount {
  outcome: string;
  reason: string | null;
  count: number | null;
  text: string;
  hidden?: HiddenFields;
  [key: string]: unknown;
}

/** One step on the flow map. */
export interface StepPerformance {
  step_id: string;
  step_type: string;
  name: string | null;
  reached: number | null;
  moved_on: number | null;
  left: number | null;
  converted: number | null;
  waiting_now: number | null;
  late: number | null;
  outcomes: StepOutcomeCount[];
  median_minutes_to_next: number | null;
  shown: number | null;
  tapped: number | null;
  in_present_version: boolean;
  hidden?: HiddenFields;
  [key: string]: unknown;
}

/** One arrow on the flow map: how many people went from one step to the next. */
export interface ArrowPerformance {
  from_step_id: string;
  path: string;
  to_step_id: string | null;
  people: number | null;
  text: string;
  hidden?: HiddenFields;
  [key: string]: unknown;
}

/** The flow map: every step and arrow with its numbers. */
export interface FlowPerformance {
  object: 'flow_performance';
  flow_id: string;
  version_id: string | null;
  date_from: string;
  date_to: string;
  steps: StepPerformance[];
  arrows: ArrowPerformance[];
  biggest_drop_step_id: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** One path of a split or variants step. */
export interface AbPathResult {
  key: string;
  name: string | null;
  control: boolean;
  percent: number | null;
  people: number | null;
  people_text: string;
  conversions: number | null;
  rate: number | null;
  confirmed_revenue_minor: number | null;
  currency: string | null;
  difference_vs_control: number | null;
  p_value: number | null;
  /** Counts of the secondary measures. */
  secondary: Record<string, number | null>;
  hidden?: HiddenFields;
  [key: string]: unknown;
}

/** One split or variants step's results. */
export interface AbTestResult {
  step_id: string;
  kind: 'split' | 'variants' | (string & {});
  measure: string;
  window_days: number;
  min_people: number;
  min_days: number;
  days_running: number;
  verdict: AbVerdict;
  leader_key: string | null;
  auto_winner: boolean;
  winner_key: string | null;
  paths: AbPathResult[];
  [key: string]: unknown;
}

/** Every split and variants step of a flow. */
export interface FlowAbTests {
  object: 'flow_ab_results';
  flow_id: string;
  date_from: string;
  date_to: string;
  tests: AbTestResult[];
  livemode: boolean;
  [key: string]: unknown;
}

/** One path in a category row of an A/B breakdown. */
export interface AbCategoryPath {
  key: string;
  people: number | null;
  people_text: string;
  conversions: number | null;
  rate: number | null;
  confirmed_revenue_minor: number | null;
  currency: string | null;
  hidden?: HiddenFields;
  [key: string]: unknown;
}

/** One value of the category (one country, one platform, …) in an A/B breakdown. */
export interface AbCategoryRow {
  value: string;
  label: string;
  verdict: AbVerdict;
  paths: AbCategoryPath[];
  [key: string]: unknown;
}

/** A split step's paths broken down by one category. */
export interface AbTestBreakdown {
  object: 'ab_breakdown';
  flow_id: string;
  step_id: string;
  category: string;
  rows: AbCategoryRow[];
  note: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** One value of the category in a flow breakdown. */
export interface BreakdownRow {
  value: string;
  label: string;
  entered: number | null;
  converted: number | null;
  rate: number | null;
  confirmed_revenue_minor: number | null;
  currency: string | null;
  hidden?: HiddenFields;
  [key: string]: unknown;
}

/** A flow's results broken down by one category. */
export interface FlowBreakdown {
  object: 'flow_breakdown';
  flow_id: string;
  category: string;
  date_from: string;
  date_to: string;
  rows: BreakdownRow[];
  livemode: boolean;
  [key: string]: unknown;
}

/** A website message format. */
export type WebsiteMessageFormat = 'top_bar' | 'bottom_bar' | 'popup' | 'corner' | 'inline' | 'inline_carousel' | (string & {});

/** A website message: a bar, pop-up, corner or inline message the web script shows on your website. */
export interface WebsiteMessage {
  object: 'website_message';
  /** `iam_…` (the same ID family as in-app messages). */
  id: string;
  name: string;
  channel: string;
  status: WebsiteMessageStatus;
  format: WebsiteMessageFormat;
  place_key: string | null;
  content: Record<string, unknown>;
  translations: Record<string, unknown> | null;
  default_language: string | null;
  placeholder_fallbacks: Record<string, unknown> | null;
  trigger: Record<string, unknown> | null;
  audience: Record<string, unknown> | null;
  schedule: Record<string, unknown> | null;
  limits: Record<string, unknown> | null;
  experiment: Record<string, unknown> | null;
  show_on_checkout: boolean;
  domains: string[];
  person_aimed: boolean;
  used_in_flows: Array<Record<string, unknown>>;
  powered_by_mark: boolean;
  needs_blocks?: Array<'question' | 'reveal' | (string & {})>;
  signing: Record<string, unknown> | null;
  template_id: string | null;
  version: number | null;
  has_unpublished_changes: boolean;
  submitted_by: string | null;
  submitted_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  rejection_reason: string | null;
  published_at: string | null;
  paused_at: string | null;
  ended_at: string | null;
  archived_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  livemode: boolean;
  [key: string]: unknown;
}

/** One page of website messages. */
export interface WebsiteMessagePage extends ListPage<WebsiteMessage> {
  live_messages: number;
  /** `null`: no limit. */
  live_message_limit: number | null;
  [key: string]: unknown;
}

/** One published version of a website message. */
export interface WebsiteMessageVersion {
  object: 'website_message_version';
  /** `iav_…` */
  id: string;
  message_id: string;
  version: number;
  /** The message as it was published. */
  snapshot: Record<string, unknown>;
  published_by: string | null;
  approved_by: string | null;
  created_at: string;
  livemode: boolean;
  [key: string]: unknown;
}

/** A website message's versions (not paged). */
export interface WebsiteMessageVersionList {
  object: 'list';
  data: WebsiteMessageVersion[];
  [key: string]: unknown;
}

/** One problem found by `websiteMessages.checks`. Errors block publishing. */
export interface WebsiteMessageProblem {
  path: string;
  code: string;
  message: string;
  severity: 'error' | 'warning' | (string & {});
  [key: string]: unknown;
}

/** What publishing a website message needs. */
export interface WebsiteMessageChecks {
  object: 'website_message_checks';
  ready: boolean;
  approval_required: boolean;
  problems: WebsiteMessageProblem[];
  language_summary: unknown;
  livemode: boolean;
  [key: string]: unknown;
}

/** A website message's totals over the period. */
export interface WebsiteResultTotals {
  views: number | null;
  people: number | null;
  closes: number | null;
  clicks: number | null;
  click_rate: number | null;
  answers: number | null;
  anonymous_answers: number | null;
  reveals: number | null;
  goals: number | null;
  new_paying_customers: number | null;
  confirmed_revenue_minor: number | null;
  currency: string | null;
  not_tracked_visits: number | null;
  [key: string]: unknown;
}

/** One variant or page of a website message's results. */
export interface WebsiteResultRow {
  key: string;
  views: number | null;
  people: number | null;
  clicks: number | null;
  click_rate: number | null;
  goals: number | null;
  new_paying_customers: number | null;
  confirmed_revenue_minor: number | null;
  [key: string]: unknown;
}

/** A website message's results over a period. */
export interface WebsiteMessageResults {
  object: 'website_message_results';
  message_id: string;
  date_from: string;
  date_to: string;
  totals: WebsiteResultTotals;
  variants: WebsiteResultRow[];
  pages: WebsiteResultRow[];
  verdict: AbVerdict | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** One variant in a category row of a website message breakdown. */
export interface WebsiteBreakdownPath {
  key: string;
  people: number | null;
  people_text: string;
  conversions: number | null;
  rate: number | null;
  confirmed_revenue_minor: number | null;
  [key: string]: unknown;
}

/** One value of the category in a website message breakdown. */
export interface WebsiteBreakdownRow {
  value: string;
  label: string;
  verdict: AbVerdict;
  paths: WebsiteBreakdownPath[];
  [key: string]: unknown;
}

/** A website message's variants broken down by one category. */
export interface WebsiteMessageAbBreakdown {
  object: 'website_message_ab_breakdown';
  message_id: string;
  category: string;
  currency: string | null;
  rows: WebsiteBreakdownRow[];
  note: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** A list of discount codes a flow step gives out, each once. */
export interface DiscountCodeList {
  object: 'discount_code_list';
  /** `dcl_…` */
  id: string;
  name: string;
  total: number;
  available: number;
  assigned: number;
  low_codes_alert: number | null;
  status: 'active' | 'low' | 'empty' | (string & {});
  created_at: string;
  updated_at: string;
  livemode: boolean;
  [key: string]: unknown;
}

/** Every discount code list (not paged). */
export interface DiscountCodeListList {
  object: 'list';
  data: DiscountCodeList[];
  [key: string]: unknown;
}

/** The answer to `discountCodeLists.addCodes`: counts and row numbers, never codes. */
export interface DiscountCodeUpload {
  object: 'discount_code_upload';
  added: number;
  duplicates: number;
  refused: number;
  /** Reason (e.g. `looks_personal`) → count. */
  refused_by_reason: Record<string, number>;
  /** Reason → row numbers (1-based). */
  refused_rows: Record<string, number[]>;
  list: DiscountCodeList;
  livemode: boolean;
  [key: string]: unknown;
}

/** An import of your existing customers and their past payments. */
export interface CustomerImport {
  object: 'customer_import';
  /** `cim_…` */
  id: string;
  source: 'csv' | 'api' | 'wordpress' | (string & {});
  status: 'queued' | 'running' | 'done' | 'failed' | 'refused' | (string & {});
  total_rows: number;
  processed_rows: number;
  customers_added: number;
  customers_updated: number;
  payments_added: number;
  refused: number;
  refused_by_reason: Record<string, number>;
  refused_rows: Record<string, number[]>;
  refusal: string | null;
  refusal_code: string | null;
  created_at: string;
  finished_at: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** The 20 newest customer imports (not paged). */
export interface CustomerImportList {
  object: 'list';
  data: CustomerImport[];
  [key: string]: unknown;
}

/** `flow.entered` / `flow.exited`: someone entered or left a flow. */
export interface FlowEntry {
  object: 'flow_entry';
  flow_id: string;
  version_id: string | null;
  /** `fle_…` */
  entry_id: string;
  /** Your customer ID; `null` for people Clikgate doesn't know by customer ID, and in private mode. */
  customer_id: string | null;
  entered_at: string;
  how: 'trigger' | 'manual' | 'api' | 'csv' | (string & {});
  /** `flow.entered`: in the control group. */
  control: boolean | null;
  /** `flow.exited`. */
  exit_reason: string | null;
  /** `flow.exited`. */
  ended_at: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** `flow.converted`: someone in a flow converted. */
export interface FlowConversion {
  object: 'flow_conversion';
  flow_id: string;
  entry_id: string;
  conversion_id: string | null;
  measure: string;
  amount_minor: number | null;
  currency: string | null;
  converted_at: string;
  customer_id: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** `flow.step_failed`: a step could not run for someone. */
export interface FlowStepFailure {
  object: 'flow_step_result';
  flow_id: string;
  version_id: string | null;
  entry_id: string;
  step_id: string;
  step_type: string;
  reason: string;
  attempts: number;
  customer_id: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** `send_request.failed`: a message for your own server wasn't sent, and won't be tried again. Never log `customer_id`. */
export interface SendRequestFailure {
  object: 'send_request';
  /** The message's ID (`srq_…`): `message.id` in your send function. */
  id: string;
  /** `email`, `sms` or `push`. */
  channel: string;
  status: string;
  /** Why: `provider_rejected`, `missing_variable`, `no_contact`, … */
  code: string;
  flow_id: string;
  step_id: string;
  failed_at: string;
  /** `null` for a person without a customer ID, and in private mode. */
  customer_id: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** `flow.action`: a flow's "Tell your server" step sent a request. Never log `details` or `customer_id`. */
export interface FlowAction {
  object: 'flow_action';
  /** The name the step gives the request, or `null`. */
  event_name: string | null;
  flow_id: string;
  step_id: string;
  entry_id: string;
  /** The values the step sends, as given. */
  details: Record<string, unknown>;
  in_quiet_hours: boolean;
  /** Sent from a test-mode flow. */
  test: boolean;
  /** `null` when the person isn't an identified customer, and in private mode. */
  customer_id: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** What happened to one reported push result. Never log `installation_id`. */
export interface PushResultOutcome {
  /** The item's position in the batch. */
  index: number;
  installation_id: string;
  /** `applied`, `duplicate`, `stale`, `unknown_installation` or `route_off`. A string: new values may be added. */
  outcome: 'applied' | 'duplicate' | 'stale' | 'unknown_installation' | 'route_off' | (string & {});
  [key: string]: unknown;
}

/** The answer of `installations.reportPushResults`: one outcome per item, in order. */
export interface PushResults {
  object: 'push_results';
  results: PushResultOutcome[];
  livemode: boolean;
  [key: string]: unknown;
}

/** One installation of an uninstall check request. `answered` and `result` come from `installations.getCheckRequest`. */
export interface UninstallCheckInstallation {
  installation_id: string;
  answered?: boolean;
  /** `unregistered`, `still_installed`, `no_push_token` or `no_answer`; `null` while waiting. */
  result?: 'unregistered' | 'still_installed' | 'no_push_token' | 'no_answer' | (string & {}) | null;
  [key: string]: unknown;
}

/**
 * Installations for your server to check with its own silent push (`installation.uninstall_check_requested`, or
 * `installations.getCheckRequest`). Installation IDs only: never device tokens or customer IDs. Fields the webhook
 * doesn't carry (`status`, `reason`, `sent_at`, `installations_count`, `answered_count`) are `null` there.
 */
export interface UninstallCheckRequest {
  object: 'uninstall_check_request';
  /** `ucr_…`: send it as `checkRequestId` with each answer. */
  id: string;
  app_id: string;
  /** `ios` or `android`. */
  platform: 'ios' | 'android' | (string & {});
  /** Answer before this time (24 hours after it was sent). */
  respond_by: string;
  installations: UninstallCheckInstallation[];
  /** `open`, `answered`, `partly_answered` or `unanswered`. */
  status: 'open' | 'answered' | 'partly_answered' | 'unanswered' | (string & {}) | null;
  /** `schedule` or `referral_hold`. */
  reason: 'schedule' | 'referral_hold' | (string & {}) | null;
  sent_at: string | null;
  installations_count: number | null;
  answered_count: number | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** The routes that find uninstalls (results merge: one uninstall per installation, the earliest time wins). */
export interface UninstallRoutes {
  /** Your server reports what its own pushes tell it (`installations.reportUninstalled`). */
  server_reports: boolean;
  /** Clikgate asks your server to check (the `installation.uninstall_check_requested` webhook). */
  server_check_requests: boolean;
  /**
   * Clikgate sends the silent pushes with your uploaded push keys. In settings: `true`, `false`, or `null` (never
   * chosen: on while the app has push keys). In the status: whether it is on now.
   */
  clikgate_push: boolean | null;
  /** Status only: the stored choice (`true`, `false`, or `null` when never chosen). */
  clikgate_push_choice?: boolean | null;
  [key: string]: unknown;
}

/** An app's uninstall tracking settings, as stored (the answer of `installations.updateUninstallTracking`). */
export interface UninstallTrackingSettings {
  enabled: boolean;
  routes: UninstallRoutes;
  [key: string]: unknown;
}

/** An app's uninstall tracking status (`installations.getUninstallTracking`). */
export interface UninstallTrackingStatus {
  object: 'uninstall_tracking_status';
  app_id: string;
  enabled: boolean;
  routes: UninstallRoutes;
  has_push_credentials: boolean;
  /** A webhook endpoint names `installation.uninstall_check_requested`. */
  webhook_subscribed: boolean;
  last_report_at: string | null;
  last_request_at: string | null;
  requests_paused: boolean;
  open_requests: number;
  answer_rate_7d: number | null;
  /** Uninstalls of the last 30 days by the route that found them (`clikgate_push`, `server_report`, …). */
  uninstalls_by_source_30d: Record<string, number>;
  livemode: boolean;
  [key: string]: unknown;
}

/** One stored push key in a `PushSendingStatus`. */
export interface PushCredentialState {
  /** `apns` or `fcm`. */
  provider: string;
  /** `untested`, `valid` or `invalid`. */
  status: string;
  [key: string]: unknown;
}

/** Push messages of the last 7 days (`PushSendingStatus.last_7_days`). */
export interface PushDeliveryCounts {
  delivered: number;
  failed: number;
  pending: number;
  opened: number;
  [key: string]: unknown;
}

/** An app's push sending status (`push.getSendingStatus`). */
export interface PushSendingStatus {
  object: 'push_sending_status';
  app_id: string;
  /** Clikgate sends the app's flow push messages. */
  clikgate_sends: boolean;
  /** Clikgate's uninstall checks use the same keys. */
  uninstall_checks: boolean;
  credentials: PushCredentialState[];
  /** A key for this mode that isn't marked invalid is stored, so sending can be turned on. */
  can_turn_on: boolean;
  devices_with_token: number;
  /** When the stored device tokens are deleted; null while a switch is on. */
  tokens_delete_at: string | null;
  last_7_days: PushDeliveryCounts;
  livemode: boolean;
  [key: string]: unknown;
}

/** An app's push sending settings, as stored (the answer of `push.updateSending`). */
export interface PushSendingSettings {
  clikgate_sends: boolean;
  [key: string]: unknown;
}

/** A stored push key: which key it is and whether it works. Never the key itself. */
export interface PushCredential {
  object: 'push_credential';
  id: string;
  app_id: string;
  /** `apns` or `fcm`. */
  provider: string;
  /** `untested`, `valid` or `invalid`. */
  status: string;
  apns_key_id: string | null;
  apns_team_id: string | null;
  apns_topic: string | null;
  /** `production` or `sandbox`. */
  apns_environment: string | null;
  fcm_project_id: string | null;
  /** The service account's address (never a person's). */
  fcm_client_email: string | null;
  last_tested_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  livemode: boolean;
  [key: string]: unknown;
}

/** An app's stored push keys (`push.listCredentials`). */
export interface PushCredentialList {
  object: 'list';
  data: PushCredential[];
  [key: string]: unknown;
}

/** Apple's or Firebase's answer to a test push (`push.testCredentials`). */
export interface PushTestResult {
  object: 'push_test_result';
  /** `apns` or `fcm`. */
  provider: string;
  /** `accepted`, `unregistered`, `bad_token`, `auth_error`, `rate_limited` or `error` (a string: values added later work). */
  result: string;
  http_status: number | null;
  provider_reason: string | null;
  latency_ms: number | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** Delivery counts of one push step of a flow. */
export interface FlowPushStepResult {
  step_id: string;
  delivered: number;
  failed: number;
  pending: number;
  opened: number;
  /** Failed pushes by reason (`unregistered`, `bad_token`, `credentials_rejected`, `provider_error`, `no_credentials`, …). */
  failed_by_reason: Record<string, number>;
  [key: string]: unknown;
}

/** Delivery counts per push step of a flow (`flows.pushResults`). */
export interface FlowPushResults {
  object: 'list';
  flow_id: string;
  data: FlowPushStepResult[];
  [key: string]: unknown;
}

/** The answer of `carts.reportEvents`. Cart events are never goals, never charged and never on a meter. */
export interface CartEventsResult {
  object: 'cart_events';
  /** Events applied to the customer's cart and Customer Trail. */
  accepted: number;
  /** Events already applied (the same `eventId`). */
  duplicates: number;
  /** Events not applied (too old, or missing what their type needs). */
  dropped: number;
  /**
   * Why nothing was stored (`cart_signals_off`, `no_person`, `unknown_person`, `consent_denied`), or `null`.
   * A string: new values may be added.
   */
  not_stored: 'cart_signals_off' | 'no_person' | 'unknown_person' | 'consent_denied' | (string & {}) | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** Who a custom referral code belongs to, as the API sends it. */
export interface ReferralCodeOwnerInfo {
  /** `person`, `partner` or `campaign` (a plain string: new values can appear). */
  type: 'person' | 'partner' | 'campaign' | (string & {});
  /** The referrer behind a person or campaign owner (`rfr_…`). */
  referrer_id: string | null;
  /** The partner (`prt_…`). */
  partner_id: string | null;
  display_name: string | null;
  [key: string]: unknown;
}

/** Who made a custom referral code. */
export interface ReferralCodeCreator {
  /** e.g. `user` or `api_key`. */
  type: string;
  id: string;
  [key: string]: unknown;
}

/** Confirmed revenue in one currency, in minor units as on the wire. */
export interface ReferralCodeRevenue {
  currency: string;
  amount_minor: number;
  [key: string]: unknown;
}

/** What a referral code brought in (confirmed payments only). */
export interface ReferralCodeStats {
  uses: number;
  sign_ups: number;
  goals: number;
  new_paying_customers: number;
  confirmed_revenue: ReferralCodeRevenue[];
  [key: string]: unknown;
}

/**
 * A referral code: a custom code made by hand (`origin: "custom"`), or one of the programme's own codes for its
 * referrers (`origin: "program"`, read-only here).
 */
export interface ReferralCode {
  object: 'referral_code';
  /** `cod_…` */
  id: string;
  /** The code, in upper case. */
  code: string;
  origin: 'custom' | 'program' | (string & {});
  status: 'active' | 'disabled' | (string & {});
  program_id: string | null;
  owner: ReferralCodeOwnerInfo;
  label: string | null;
  valid_from: string | null;
  valid_until: string | null;
  max_uses: number | null;
  /** `ios`, `android`, `web`; empty: every platform. */
  platforms: string[];
  /** ISO 3166-1 alpha-2 codes; empty: every country. */
  countries: string[];
  uses: number;
  first_used_at: string | null;
  /** True after the first use: `code` and `program_id` can't change any more. */
  locked: boolean;
  link_id: string | null;
  /** The code's short link. */
  url: string | null;
  /** The programme's code URL for this code, or `null`. */
  code_url: string | null;
  /** The path of the link's QR code. */
  qr_path: string | null;
  /** `null` for programme codes. */
  created_by: ReferralCodeCreator | null;
  created_at: string;
  updated_at: string;
  /** `null` when not sent. */
  stats: ReferralCodeStats | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** One page of referral codes. */
export interface ReferralCodePage extends ListPage<ReferralCode> {
  [key: string]: unknown;
}

/** The answer of `referralCodes.check`: whether a code is free, without making anything. */
export interface ReferralCodeCheck {
  object: 'referral_code_check';
  code: string;
  available: boolean;
  /** `taken`, `invalid` or `null` when available. */
  reason: 'taken' | 'invalid' | (string & {}) | null;
  message: string | null;
  /** 3 free codes when not available. */
  suggestions: string[];
  livemode: boolean;
  [key: string]: unknown;
}

/** One free 8-character code (`referralCodes.suggest`). */
export interface ReferralCodeSuggestion {
  object: 'referral_code_suggestion';
  code: string;
  livemode: boolean;
  [key: string]: unknown;
}

/** An earning in a creator programme (`object: "partner_earning"`, SPEC 44.2). Other fields the API sends are kept. */
export interface CreatorEarning {
  object: 'partner_earning';
  /** The earning ID. */
  id: string;
  program_id: string;
  partner_id: string;
  /** The creator's name. */
  partner_display_name?: string | null;
  /** `rule`, `bonus`, `deduction`, `clawback`, `milestone`, … */
  kind: string;
  status: string;
  /** `money`, `credit`, `gift` or `in_app`. */
  reward_type: 'money' | 'credit' | 'gift' | 'in_app' | (string & {});
  amount_minor: number;
  currency: string;
  reward_label?: string | null;
  reward_key?: string | null;
  quantity?: number | null;
  /** The value the business entered, for reports only. */
  value_minor?: number | null;
  gift_name?: string | null;
  goal_key?: string | null;
  goal_event_id?: string | null;
  link_id?: string | null;
  reason_code?: string | null;
  /** Business only: creators never see it. */
  decision_note?: string | null;
  hold_until?: string | null;
  hold_extended_days?: number | null;
  decision_due_at?: string | null;
  /** `server` or `manual`. */
  delivery?: 'server' | 'manual' | (string & {}) | null;
  /** `requested`, `delivered`, `failed` or `overdue`; null for money and gifts. */
  delivery_status?: 'requested' | 'delivered' | 'failed' | 'overdue' | (string & {}) | null;
  delivery_requested_at?: string | null;
  delivery_reference?: string | null;
  delivery_fail_reason?: string | null;
  delivery_overdue_at?: string | null;
  milestone_id?: string | null;
  counted_at?: string | null;
  approved_at?: string | null;
  paid_at?: string | null;
  applied_at?: string | null;
  created_at?: string;
  livemode: boolean;
  [key: string]: unknown;
}

/** A creator (`object: "partner"`, SPEC 44.2). Webhook events carry some of these fields. */
export interface Creator {
  object: 'partner';
  id: string;
  program_id: string;
  group_id?: string | null;
  status: string;
  display_name: string;
  email?: string | null;
  handle?: string | null;
  /** Your accounting reference for the creator (not the linked user). */
  external_ref?: string | null;
  code?: string | null;
  link_url?: string | null;
  /** The linked user of your app, or null. */
  external_user_id?: string | null;
  joined_at?: string | null;
  created_at?: string;
  livemode?: boolean;
  [key: string]: unknown;
}

/** A creator's link to a user of your app (`object: "partner_user_link"`). */
export interface CreatorUserLink {
  object: 'partner_user_link';
  partner_id: string;
  program_id: string;
  /** Not on the `partner.user_linked` / `partner.user_unlinked` events. */
  linked?: boolean;
  external_user_id: string | null;
  person_id?: string | null;
  linked_at: string | null;
  linked_by?: string | null;
  livemode: boolean;
  [key: string]: unknown;
}

/** An adjustment note on a creator's statement (`object: "partner_statement_adjustment"`). */
export interface CreatorStatementAdjustment {
  object: 'partner_statement_adjustment';
  /** `psa_…` */
  id: string;
  program_id: string;
  partner_id: string;
  /** `YYYY-MM` */
  month: string;
  text: string;
  amount_minor: number | null;
  currency: string | null;
  created_at: string;
  livemode: boolean;
  [key: string]: unknown;
}

/** A creator's statement adjustments for one month (`object: "list"`, not paged). */
export interface CreatorStatementAdjustmentList {
  object: 'list';
  data: CreatorStatementAdjustment[];
  [key: string]: unknown;
}

/** A programme's decision settings (`object: "partner_decision_settings"`). */
export interface CreatorDecisionSettings {
  object: 'partner_decision_settings';
  program_id: string;
  /** `manual`, `automatic` or `business`. */
  decision_mode: string;
  decision_timeout_days: number;
  /** `keep_waiting`, `approve` or `reject`. */
  decision_timeout_action: string;
  delivery_overdue_hours: number;
  /** When the decision mode or timeout action last changed (null: never); a change applies only to earnings whose hold ends after it. */
  decision_mode_changed_at: string | null;
  /** Live commissions and rewards awaiting a decision now; a change doesn't apply to them. */
  waiting_earnings_count: number;
  livemode: boolean;
  [key: string]: unknown;
}

/** A milestone's reward beyond cash. */
export interface CreatorMilestoneReward {
  /** `in_app` or `gift`. */
  type: string;
  label: string;
  reward_key?: string | null;
  quantity?: number | null;
  value_minor?: number | null;
  /** `server` or `manual`. */
  delivery?: string | null;
  [key: string]: unknown;
}

/** A milestone setting (`object: "partner_milestone"`): after `count` approved actions, give its reward once. */
export interface CreatorMilestoneSetting {
  object: 'partner_milestone';
  /** `pml_…` */
  id: string;
  program_id: string;
  trigger: string;
  goal_key: string | null;
  count: number;
  /** Money, else null. */
  amount_minor: number | null;
  /** A reward beyond cash, else null. */
  reward: CreatorMilestoneReward | null;
  created_at: string;
  livemode: boolean;
  [key: string]: unknown;
}

/** A programme's milestones (`object: "list"`). */
export interface CreatorMilestoneList {
  object: 'list';
  data: CreatorMilestoneSetting[];
  [key: string]: unknown;
}

/** One page of earnings. */
export interface CreatorEarningPage {
  object: 'list';
  data: CreatorEarning[];
  has_more: boolean;
  next_cursor: string | null;
  [key: string]: unknown;
}

/** One page of creators. */
export interface CreatorPage {
  object: 'list';
  data: Creator[];
  has_more: boolean;
  next_cursor: string | null;
  [key: string]: unknown;
}

/** The creator to match when no user is linked (only on your own webhook endpoints). */
export interface CreatorContact {
  id: string;
  code: string | null;
  display_name: string | null;
  email: string | null;
  [key: string]: unknown;
}

/** What the creator's customer did, or the milestone behind a milestone reward. */
export interface CreatorAction {
  /** `order`, `goal`, `install` or `milestone`. */
  kind: 'order' | 'goal' | 'install' | 'milestone' | (string & {});
  order_id?: string | null;
  amount_minor?: number | null;
  goal_key?: string | null;
  goal_event_id?: string | null;
  install_id?: string | null;
  milestone_id?: string | null;
  [key: string]: unknown;
}

/** Clikgate's own checks on the earning. */
export interface CreatorChecks {
  /** `passed` or `flagged`. */
  result: 'passed' | 'flagged' | (string & {});
  category?: string | null;
  [key: string]: unknown;
}

/** The fields of a commission or reward the business's server decides on or delivers (SPEC 44.3). */
export interface CreatorDecisionFields {
  earning_id?: string;
  /** Give an in-app reward once per key. */
  idempotency_key?: string;
  program_id?: string;
  partner_id?: string;
  partner_reference?: string | null;
  /** `money`, `in_app`, `gift` or `credit`. */
  reward_type?: 'money' | 'credit' | 'gift' | 'in_app' | (string & {});
  /** Money only; null otherwise. */
  amount_minor?: number | null;
  reward_label?: string | null;
  reward_key?: string | null;
  /** Null for money. */
  quantity?: number | null;
  /** The value you entered, for your cost reports only. */
  value_minor?: number | null;
  currency?: string | null;
  status?: string;
  trigger?: string | null;
  /** The linked user of your app, or null. Never log it. */
  external_user_id?: string | null;
  /** Only when no user is linked. */
  partner?: CreatorContact | null;
  action?: CreatorAction | null;
  /** Your customer ID, when you sent one. Never log it. */
  customer_id?: string | null;
  checks?: CreatorChecks | null;
  reason_code?: string | null;
  /** Your own note (only ever sent to you). Never log it. */
  decision_note?: string | null;
  counted_at?: string | null;
  hold_until?: string | null;
  decision_due_at?: string | null;
  delivery_status?: string | null;
  delivery_fail_reason?: string | null;
  livemode?: boolean;
  [key: string]: unknown;
}

/**
 * A reward event's object (`partner_reward.*`, `object: "partner_reward"`, SPEC 44.3). Give an in-app reward once
 * per `idempotency_key`. The earlier `partner_reward.*` events carry the gift fields and `reward_batch_id`.
 */
export interface CreatorReward extends CreatorDecisionFields {
  object: 'partner_reward';
  gift_name?: string | null;
  gift_value_minor?: number | null;
  goal_key?: string | null;
  goal_event_id?: string | null;
  reward_batch_id?: string | null;
}

/**
 * An earning event's object (`partner_earning.*`, SPEC 44.3): `partner_commission` on the decision events,
 * `partner_earning` (with `id`, `kind` and `approved_at`) on `partner_earning.approved`.
 */
export interface CreatorCommission extends CreatorDecisionFields {
  object: 'partner_commission' | 'partner_earning';
  /** The earning ID (`partner_earning.approved`). */
  id?: string;
  partner_display_name?: string | null;
  kind?: string;
  goal_key?: string | null;
  goal_event_id?: string | null;
  link_id?: string | null;
  post_tag_id?: string | null;
  approved_at?: string | null;
}

/** A milestone award (`partner_milestone.reached`, `object: "partner_milestone_award"`). */
export interface CreatorMilestone {
  object: 'partner_milestone_award';
  /** The award, `pma_…` */
  id: string;
  /** `pml_…` */
  milestone_id: string;
  program_id: string;
  partner_id: string;
  trigger: string;
  /** Null = any goal. */
  goal_key: string | null;
  count: number;
  /** The milestone reward's earning. */
  earning_id: string | null;
  reached_at: string;
  livemode: boolean;
  [key: string]: unknown;
}
