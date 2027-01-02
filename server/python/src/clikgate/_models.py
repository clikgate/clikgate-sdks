"""Typed models of the referrals, privacy, people, installs, codes, customers, segments, flows, website messages,
discount code lists, customer imports, installations, carts, push and referral codes resources (SPEC 28-32, 34-39, 43).

They are ``TypedDict``\\ s over the wire JSON (``snake_case`` keys): results are plain ``dict``\\ s, typed for editors and
mypy. Unknown keys are kept. ``amount`` (on reward sides) and ``created`` (on ``get_or_create_referrer``) are added by
the SDK.
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional, TypedDict

from .api import (
    AddLinkSchema,
    ConversionInfoResponse,
    InstallInfoResponse,
    PaymentReportInfoResponse,
    PersonInfoResponse,
    PersonSummaryResponse,
    UpdateLinkSchema,
)

__all__ = [
    "Customer",
    "CustomerDeletion",
    "CustomerFilters",
    "CustomerPage",
    "CustomerStatusChange",
    "CustomerTimeline",
    "FirstArrival",
    "Segment",
    "SegmentList",
    "SegmentMember",
    "SegmentMemberPage",
    "SegmentMembership",
    "SegmentSummary",
    "TimelineEntry",
    "AnonymousQuestionResult",
    "GroupMembersChange",
    "TagCount",
    "TagList",
    "OptionResult",
    "QuestionAnswer",
    "QuestionAnswerPage",
    "QuestionResult",
    "QuestionSummary",
    "CodeRedemption",
    "ConversionObject",
    "DeviceChange",
    "DeviceChangeSide",
    "Install",
    "Job",
    "JobResult",
    "LinkCreateParams",
    "LinkUpdateParams",
    "PaymentReport",
    "Person",
    "PersonSearchPage",
    "PersonSummary",
    "PrivacyRequest",
    "Referral",
    "ReferralAlreadyReferred",
    "ReferralPage",
    "ReferralProgram",
    "ReferralStep",
    "Referrer",
    "ReferrerImportRow",
    "ReferrerResult",
    "ReferrerStats",
    "RewardInfo",
    "RewardSide",
    "WebhookGoalEvent",
    "AbCategoryPath",
    "AbCategoryRow",
    "AbPathResult",
    "AbTestBreakdown",
    "AbTestResult",
    "ArrowPerformance",
    "BreakdownRow",
    "CustomerImport",
    "CustomerImportList",
    "DiscountCodeList",
    "DiscountCodeListList",
    "DiscountCodeUpload",
    "Flow",
    "FlowAbTests",
    "FlowAction",
    "FlowApproval",
    "FlowBreakdown",
    "FlowCheck",
    "FlowConversion",
    "FlowEntry",
    "FlowLift",
    "FlowListItem",
    "FlowPage",
    "FlowPeopleResult",
    "FlowPerformance",
    "FlowProblem",
    "FlowResults",
    "FlowStepFailure",
    "SendRequestFailure",
    "FlowTotals",
    "FlowVersion",
    "FlowVersionList",
    "Hidden",
    "ReasonCount",
    "StepOutcomeCount",
    "StepPerformance",
    "TrendPoint",
    "WebsiteBreakdownPath",
    "WebsiteBreakdownRow",
    "WebsiteMessage",
    "WebsiteMessageAbBreakdown",
    "WebsiteMessageChecks",
    "WebsiteMessagePage",
    "WebsiteMessageProblem",
    "WebsiteMessageResults",
    "WebsiteMessageVersion",
    "WebsiteMessageVersionList",
    "WebsiteResultRow",
    "WebsiteResultTotals",
    "CartEventsResult",
    "PushResultOutcome",
    "PushResults",
    "UninstallCheckInstallation",
    "UninstallCheckRequest",
    "UninstallRoutes",
    "UninstallTrackingSettings",
    "UninstallTrackingStatus",
    "FlowPushResults",
    "FlowPushStepResult",
    "PushCredential",
    "PushCredentialList",
    "PushCredentialState",
    "PushDeliveryCounts",
    "PushSendingSettings",
    "PushSendingStatus",
    "PushTestResult",
    "ReferralCode",
    "ReferralCodeCheck",
    "ReferralCodeCreator",
    "ReferralCodeOwner",
    "ReferralCodeOwnerInfo",
    "ReferralCodePage",
    "ReferralCodeRevenue",
    "ReferralCodeStats",
    "ReferralCodeSuggestion",
    "Creator",
    "CreatorAction",
    "CreatorChecks",
    "CreatorCommission",
    "CreatorContact",
    "CreatorEarning",
    "CreatorEarningPage",
    "CreatorDecisionSettings",
    "CreatorMilestone",
    "CreatorMilestoneInput",
    "CreatorMilestoneList",
    "CreatorMilestoneReward",
    "CreatorMilestoneSetting",
    "CreatorStatementAdjustmentList",
    "CreatorDecisionFields",
    "CreatorPage",
    "CreatorReward",
    "CreatorStatementAdjustment",
    "CreatorUserLink",
]

#: A person: one customer across clicks, installs and your customer ID (``people.get``).
Person = PersonInfoResponse
#: A person as ``people.search`` lists them.
PersonSummary = PersonSummaryResponse
#: An app install.
Install = InstallInfoResponse
#: A payment report decided by a trusted confirmation (``payment.*`` webhooks).
PaymentReport = PaymentReportInfoResponse
#: A conversion as ``conversion.*`` webhooks show it.
ConversionObject = ConversionInfoResponse
#: The fields of ``links.create`` (the API's ``AddLinkSchema``).
LinkCreateParams = AddLinkSchema
#: The fields of ``links.update`` (the API's ``UpdateLinkSchema``); ``None`` clears a field.
LinkUpdateParams = UpdateLinkSchema


class ReferrerStats(TypedDict, total=False):
    """A referrer's counters, refreshed regularly (not live)."""

    clicks: int
    #: Referrals of any status.
    installs: int
    signups: int
    in_progress: int
    qualified: int
    disqualified: int
    rejected: int
    #: Share of referees (0 to 1) who uninstalled within 7 days; ``None`` when none is old enough yet.
    referee_uninstall_rate_7d: Optional[float]


class Referrer(TypedDict, total=False):
    """A customer who refers others in a referral program."""

    object: Literal["referrer"]
    id: str
    program_id: str
    #: Your customer ID (the ``customer_id`` you passed), as the API names it.
    customer_user_id: str
    #: The same customer ID (added by the SDK).
    customer_id: str
    display_name: Optional[str]
    code: str
    external_code: Optional[str]
    link_id: Optional[str]
    #: The code URL, else the short link.
    url: Optional[str]
    short_url: Optional[str]
    #: ``active`` or ``blocked``.
    status: str
    blocked_reason: Optional[str]
    blocked_at: Optional[str]
    stats: ReferrerStats
    #: Your own free-form data about the referrer.
    attributes: Dict[str, Any]
    leaderboard_opt_out: bool
    quality_score: Optional[int]
    quality_band: Optional[str]
    last_activity_at: Optional[str]
    created_at: str
    updated_at: str
    livemode: bool


class ReferrerResult(Referrer, total=False):
    """A referrer from ``get_or_create_referrer``: ``created`` is true when it was just created (the API answered 201)."""

    created: bool


class RewardSide(TypedDict, total=False):
    """One side's reward. Keys without a value are absent."""

    #: The amount in the currency's minor units, as the API sends it.
    amount_minor: int
    currency: str
    #: The same amount in normal units, a decimal string with the currency's exponent (``"500.00"``). Added by the SDK.
    amount: str
    description: str


class RewardInfo(TypedDict, total=False):
    """Reward information, for your records: Clikgate never pays rewards."""

    referrer: RewardSide
    referee: RewardSide
    note: str


class ReferralStep(TypedDict, total=False):
    """A qualification step the referee completed."""

    index: int
    #: The step's goal key; absent for identify steps.
    goal: str
    #: True for an identify step; absent for goal steps.
    identify: bool
    completed_at: str
    source_id: Optional[str]


class ReferralProgramRef(TypedDict, total=False):
    id: str
    name: str


class ReferralReferrerRef(TypedDict, total=False):
    id: str
    customer_user_id: str
    #: The same customer ID (added by the SDK).
    customer_id: str
    code: str


class ReferralReferee(TypedDict, total=False):
    install_id: str
    installation_id: str
    customer_user_id: Optional[str]
    #: The same customer ID (added by the SDK); ``None`` until identified.
    customer_id: Optional[str]


class IdRef(TypedDict, total=False):
    id: str


class ReferralStateChange(TypedDict, total=False):
    """One status change of a referral."""

    from_status: Optional[str]
    to_status: str
    reason: Optional[str]
    actor: str
    created_at: str


class Referral(TypedDict, total=False):
    """A referral: an install matched to a referrer, and its progress through the program's steps."""

    object: Literal["referral"]
    id: str
    program_id: str
    referrer_id: str
    #: ``installed``, ``signed_up``, ``in_progress``, ``holding``, ``qualified``, ``disqualified``, ``rejected`` or
    #: ``already_referred`` (credited in another programme first); a plain string, so new values can appear.
    status: str
    source: str
    match_type: Optional[str]
    current_step: int
    steps_completed: List[ReferralStep]
    step_deadline_at: Optional[str]
    hold_until: Optional[str]
    qualified_at: Optional[str]
    disqualified_at: Optional[str]
    rejected_at: Optional[str]
    reason: Optional[str]
    reason_detail: Optional[str]
    reason_message: Optional[str]
    fraud_flags: List[str]
    referee_uninstalled_after_qualification: bool
    program: ReferralProgramRef
    referrer: ReferralReferrerRef
    referee: ReferralReferee
    link: Optional[IdRef]
    click_id: Optional[str]
    #: The program's reward when the referral qualified; absent when there was none.
    reward_snapshot: Optional[RewardInfo]
    #: The referral's status changes, when the API includes them.
    history: Optional[List[ReferralStateChange]]
    #: For an ``already_referred`` attempt: the referral (in another programme) that got the credit. Absent otherwise.
    winning_referral_id: str
    #: For an ``already_referred`` attempt: the programme that got the credit. Absent otherwise.
    winning_program_id: str
    created_at: str
    updated_at: str
    livemode: bool


class ReferralAlreadyReferred(TypedDict, total=False):
    """A new user's later referral attempt in another programme, as ``referral.already_referred`` webhooks show it.

    The IDs only. A new user is credited in one programme only, the first whose link or code they used.
    """

    object: Literal["referral"]
    #: This attempt (final, earns nothing).
    id: str
    program_id: str
    referrer_id: str
    status: Literal["already_referred"]
    reason: Literal["already_referred"]
    #: The referral that got the credit.
    winning_referral_id: str
    #: The programme that got the credit.
    winning_program_id: str
    created_at: Optional[str]


class ReferralProgram(TypedDict, total=False):
    """A referral programme. Every organisation has a default one in Live and one in Test (``is_default``).

    ``reward`` sides carry ``amount`` (normal units) next to ``amount_minor``.
    """

    object: Literal["referral_program"]
    id: str
    name: str
    #: ``active``, ``paused`` or ``archived`` (a plain string).
    status: str
    app_ids: List[str]
    link_domain: str
    link_domain_id: str
    link_defaults: Dict[str, Any]
    code_format: Dict[str, Any]
    code_url_patterns: List[str]
    allow_manual_code_entry: bool
    manual_code_entry_window_days: int
    client_link_creation: bool
    require_identity_token: bool
    allow_probabilistic: bool
    attribution_window_days: int
    #: The qualification rule; ``None`` while not set (referrals are recorded but never qualify).
    qualification: Optional[Dict[str, Any]]
    fraud: Dict[str, Any]
    #: True once the programme has a referrer (``app_ids`` and ``link_domain`` can't change after that).
    has_referrers: bool
    #: Reward information for your records; absent or ``None`` when there is none.
    reward: Optional[RewardInfo]
    #: The organisation's default programme for this mode. It can't be archived.
    is_default: bool
    #: The app this programme is the default for, if any. It can't be archived.
    default_for_app_id: Optional[str]
    #: True while the organisation's plan doesn't include referrals.
    locked: bool
    #: False while its links have nowhere to send people (no app or website): creating one answers ``no_destination``.
    has_destination: bool
    archived_at: Optional[str]
    created_at: str
    updated_at: str
    livemode: bool


class ReferralPage(TypedDict):
    """One page of referrals."""

    object: Literal["list"]
    data: List[Referral]
    has_more: bool
    next_cursor: Optional[str]


class JobError(TypedDict, total=False):
    type: str
    code: str
    message: str
    param: Optional[str]


class JobResult(TypedDict, total=False):
    """One result of a job (only the keys that apply are present)."""

    index: int
    ok: bool
    referrer_id: str
    link_id: str
    created: bool
    #: Exports and downloads: a signed link to the file, when it stops working (Unix seconds), rows or files.
    url: str
    expires_at: int
    rows: int
    files: int
    run_id: str
    #: Test data resets: the kind of data deleted and how many rows.
    table: str
    deleted: int
    error: JobError


class Job(TypedDict, total=False):
    """A background job, e.g. a referrer import."""

    object: Literal["job"]
    id: str
    type: str
    status: str
    total: int
    succeeded: int
    failed: int
    results: List[JobResult]
    created_at: str
    finished_at: Optional[str]
    livemode: bool


class ReferrerImportRow(TypedDict, total=False):
    """One row of ``referrals.import_referrers`` (``customer_id`` is required)."""

    customer_id: str
    external_code: str
    display_name: str


class PrivacyRequest(TypedDict, total=False):
    """A privacy request (access, export, delete or erasure)."""

    object: Literal["privacy_request"]
    id: str
    app_id: Optional[str]
    type: str
    subject_type: str
    #: ``pending``, ``running``, ``completed`` or ``failed``.
    status: str
    #: Set once completed: an export's ``{download_url, expires_at, installs, goal_name_events}``, or an erasure's counts.
    result: Optional[Dict[str, Any]]
    error: Optional[str]
    created_at: str
    completed_at: Optional[str]
    livemode: bool


class PersonSearchPage(TypedDict):
    """One page of ``people.search``."""

    object: Literal["list"]
    data: List[PersonSummary]
    has_more: bool
    next_cursor: Optional[str]


class RedemptionCode(TypedDict, total=False):
    code: str
    kind: str
    link_id: Optional[str]
    campaign_id: Optional[str]
    referrer_id: Optional[str]
    program_id: Optional[str]


class ReferralError(TypedDict, total=False):
    code: str
    message: str


class CodeRedemption(TypedDict, total=False):
    """The answer of ``codes.redeem``."""

    object: Literal["code_redemption"]
    offline_touch_id: str
    code: RedemptionCode
    #: The referral the redemption created or found; ``None`` otherwise.
    referral: Optional[Referral]
    #: True once the touch is tied to an install.
    linked: bool
    #: Why a referral code didn't create a referral (e.g. ``already_referred``); ``None`` otherwise.
    referral_error: Optional[ReferralError]
    livemode: bool


class GoalGroupRef(TypedDict, total=False):
    id: str
    name: str


class PersonRef(TypedDict, total=False):
    id: str
    label: Optional[str]


class WebhookGoalEvent(TypedDict, total=False):
    """A goal event as ``goal.completed`` and ``goal.reversed`` webhooks show it."""

    object: Literal["goal_event"]
    id: str
    goal: Optional[str]
    #: Normal units as a decimal string.
    value: Optional[str]
    value_minor: Optional[int]
    currency: Optional[str]
    first_for_click: Optional[bool]
    is_first_customer: Optional[bool]
    link: Optional[IdRef]
    campaign: Optional[IdRef]
    clicked_at: Optional[str]
    occurred_at: str
    #: The attribution state, e.g. ``attributed``.
    status: str
    received_as: Optional[str]
    goal_group: Optional[GoalGroupRef]
    #: Your reference; absent in private mode.
    reference: Optional[str]
    person: Optional[PersonRef]
    backfilled: Optional[bool]
    livemode: bool


class DeviceChangeSide(TypedDict, total=False):
    """One phone of a device change (a coarse model only)."""

    platform: str
    device_model: Optional[str]


#: A customer moving to another phone (``kind`` ``switch``) or adding one (``second_device``): the
#: ``person.device_changed`` webhook's object. ``from`` is a Python keyword, so this is the functional form.
DeviceChange = TypedDict(
    "DeviceChange",
    {
        "object": Literal["device_change"],
        "id": str,
        "device_change_id": str,
        "person_id": str,
        "customer_id": Optional[str],
        "app_id": str,
        "kind": str,
        "from": DeviceChangeSide,
        "to": DeviceChangeSide,
        "from_last_seen_at": Optional[str],
        "to_first_open_at": str,
        "gap_days": Optional[int],
        "livemode": bool,
    },
    total=False,
)


# ---------------------------------------------------------------------------------------------
# Customers and segments (SPEC 34)


class FirstArrival(TypedDict, total=False):
    """How a customer first arrived."""

    #: A channel word (``instagram``, ``whatsapp``, ...) or ``direct``.
    channel: str
    campaign_id: Optional[str]
    link_id: Optional[str]
    #: The partner or agent whose link it was.
    partner_id: Optional[str]


class ReferredBy(TypedDict, total=False):
    referrer_id: Optional[str]
    #: The referrer's own customer ID (never a name).
    customer_id: Optional[str]


class PaidSoFar(TypedDict, total=False):
    amount_minor: int
    currency: Optional[str]


class LastActivity(TypedDict, total=False):
    type: str
    at: Optional[str]
    goal_key: Optional[str]
    link_id: Optional[str]
    message_id: Optional[str]
    platform: Optional[str]


class CustomerStatus(TypedDict, total=False):
    #: ``new``, ``first_time_buyer``, ``repeat`` or ``inactive``.
    key: str
    #: The organisation's own name for the status.
    name: str
    changed_at: Optional[str]


class SegmentRef(TypedDict, total=False):
    id: str
    name: str


class Customer(TypedDict, total=False):
    """One customer of the Customer Trail, by your own customer ID. Amounts are confirmed payments so far (history,
    never a forecast). ``segments`` and ``attributes`` are filled on ``customers.get`` and ``set_attributes``."""

    object: Literal["customer"]
    #: The Customer Trail id (``ctm_…``).
    id: str
    #: Your customer ID; ``None`` in private mode.
    customer_id: Optional[str]
    customer_id_verified: bool
    first_arrived_from: FirstArrival
    referred: bool
    referred_by: Optional[ReferredBy]
    first_seen_at: Optional[str]
    identified_at: Optional[str]
    #: ``None`` for organisations without an app.
    app_installed: Optional[bool]
    app_platform: Optional[str]
    app_language: Optional[str]
    country: Optional[str]
    confirmed_payments: int
    #: Confirmed payments so far in the reporting currency (minor units).
    paid_so_far: PaidSoFar
    paid_by_currency: Dict[str, int]
    first_payment_at: Optional[str]
    last_payment_at: Optional[str]
    average_payment_minor: Optional[int]
    goals_reached: int
    friends_referred: int
    friends_referred_paid: int
    inapp_seen: Optional[int]
    inapp_tapped: Optional[int]
    last_activity: Optional[LastActivity]
    status: CustomerStatus
    segments: Optional[List[SegmentRef]]
    attributes: Optional[Dict[str, Any]]
    #: The customer's tags (``customers.set_tags``).
    tags: Optional[List[str]]
    livemode: bool


class CustomerPage(TypedDict, total=False):
    """One page of ``customers.list``."""

    object: Literal["list"]
    data: List[Customer]
    has_more: bool
    next_cursor: Optional[str]
    #: The columns this organisation has (no app columns without an app).
    columns: List[str]
    private_mode: bool


class CustomerFilters(TypedDict, total=False):
    """Filters of ``customers.list``, with the API's wire names. Dates are ``YYYY-MM-DD`` strings or ``date`` objects."""

    status: List[str]
    first_channel: List[str]
    campaign_id: List[str]
    link_id: List[str]
    partner_id: List[str]
    referred: bool
    referrer_id: List[str]
    app_installed: bool
    platform: List[str]
    country: List[str]
    segment_id: str
    #: Customers with any of these tags (up to 20; compared without case).
    tag: List[str]
    first_seen_from: Any
    first_seen_to: Any
    last_activity_from: Any
    last_activity_to: Any
    payments_min: int
    payments_max: int
    paid_min_minor: int
    paid_max_minor: int


class TimelineEntry(TypedDict, total=False):
    """One entry of a customer's timeline. ``type`` is a plain string (``click``, ``install``, ``payment``,
    ``tags_changed``, ...)."""

    type: str
    occurred_at: str
    #: The day in the organisation's time zone (UTC when unset), for grouping.
    day: str
    #: ``app``, ``web``, ``server``, ``payment_provider`` or ``clikgate``.
    source: str
    before_sign_up: bool
    after_first_payment: bool
    #: IDs only.
    details: Dict[str, Any]


class CustomerTimeline(TypedDict, total=False):
    """One page of a customer's timeline, newest first; the next page: ``timeline(customer_id, before=page["next_cursor"])``."""

    object: Literal["customer_timeline"]
    #: The Customer Trail id (``ctm_…``).
    customer: str
    identified_at: Optional[str]
    #: Where the "first payment" divider goes.
    first_payment_at: Optional[str]
    data: List[TimelineEntry]
    has_more: bool
    next_cursor: Optional[str]
    livemode: bool


class CustomerDeletion(TypedDict, total=False):
    """The confirmation record of a customer deletion (never the customer ID)."""

    object: Literal["customer_deletion"]
    id: str
    #: ``pending`` or ``done``.
    status: str
    requested_at: str
    due_by: str
    completed_at: Optional[str]
    backups_clear_by: Optional[str]
    #: What was removed, by kind.
    removed: Dict[str, int]
    livemode: bool


class Segment(TypedDict, total=False):
    """A segment: a named group of customers defined by rules, or a manual group (``kind`` ``manual``)."""

    object: Literal["segment"]
    id: str
    name: str
    description: Optional[str]
    #: ``rules`` (members follow the rules) or ``manual`` (people are added and removed by you).
    kind: str
    #: ``{"match": "all" | "any", "conditions": [...]}``; empty for a manual group.
    rules: Dict[str, Any]
    ready_made: Optional[str]
    #: Rules that change with time alone; rechecked every hour.
    time_based: bool
    #: Customers in it now: always the exact number.
    size: Optional[int]
    #: ``"1,204 customers now"`` or ``"3 customers now"``.
    size_text: str
    size_updated_at: Optional[str]
    last_recount_at: Optional[str]
    created_at: str
    updated_at: str
    livemode: bool


class SegmentList(TypedDict, total=False):
    """Every segment, with the plan's limit."""

    object: Literal["list"]
    data: List[Segment]
    #: Segments the plan allows (ready-made ones don't count), or ``None``.
    limit: Optional[int]
    used: int


class SegmentMember(TypedDict, total=False):
    """A customer in a segment."""

    object: Literal["segment_member"]
    #: The Customer Trail id (``ctm_…``).
    customer: str
    customer_id: Optional[str]
    joined_at: str
    livemode: bool


class SegmentMemberPage(TypedDict, total=False):
    """One page of ``segments.members``, with the exact number of members."""

    object: Literal["list"]
    data: List[SegmentMember]
    has_more: bool
    next_cursor: Optional[str]
    total: int


class SizePoint(TypedDict, total=False):
    day: str
    #: Members that night: always the exact number.
    size: Optional[int]


class MovementCounts(TypedDict, total=False):
    #: Always the exact number.
    joined: Optional[int]
    #: Always the exact number.
    left: Optional[int]


class SampleMember(TypedDict, total=False):
    customer: str
    customer_id: Optional[str]


class WhereUsed(TypedDict, total=False):
    inapp_messages: List[Dict[str, str]]
    segments: List[Dict[str, str]]
    export_schedules: List[Dict[str, str]]
    webhook_endpoints: int


class SegmentSummary(TypedDict, total=False):
    """A segment's page: size history, movement, sample members and where it is used."""

    object: Literal["segment_page"]
    segment: Segment
    size_history: List[SizePoint]
    last_7_days: MovementCounts
    last_30_days: MovementCounts
    sample: List[SampleMember]
    where_used: WhereUsed
    livemode: bool


class TagCount(TypedDict, total=False):
    """One tag in use and how many customers have it."""

    tag: str
    #: Customers with the tag; ``None`` when fewer than 10.
    customers: Optional[int]
    #: ``"1,204 customers"`` or ``"Fewer than 10"``.
    customers_text: str


class TagList(TypedDict, total=False):
    """The tags in use, most used first (up to 200)."""

    object: Literal["list"]
    data: List[TagCount]


class GroupMembersChange(TypedDict, total=False):
    """The result of ``segments.add_members`` and ``segments.remove_members``."""

    object: Literal["group_members_change"]
    #: Added (or removed) now.
    changed: int
    #: Already in the group (or not in it).
    unchanged: int
    #: No customer with that ID in the Customer Trail.
    not_found: int
    #: Members now: always the exact number.
    size: Optional[int]
    size_text: str
    livemode: bool


class QuestionAnswer(TypedDict, total=False):
    """One answer to a question block of an in-app message."""

    object: Literal["question_answer"]
    #: ``qan_…``
    id: str
    #: The message (``iam_…``).
    message_id: str
    #: The question block's id inside the message.
    question_id: str
    #: Chosen options (single or multiple choice); empty otherwise.
    option_ids: List[str]
    #: 1 to 5 for a rating question.
    rating: Optional[int]
    #: A short-text answer, masked (``[phone]``, ``[email]``, ``[number]``); ``None`` when not allowed.
    text: Optional[str]
    #: The person skipped this (optional) question.
    skipped: bool
    #: ``inapp`` or ``web``.
    channel: str
    #: The Customer Trail id (``ctm_…``) when the person has one.
    customer: Optional[str]
    #: Your customer ID; ``None`` for anonymous people and in private mode.
    customer_id: Optional[str]
    answered_at: str
    livemode: bool


class QuestionAnswerPage(TypedDict, total=False):
    """One page of question answers, newest first."""

    object: Literal["list"]
    data: List[QuestionAnswer]
    has_more: bool
    next_cursor: Optional[str]


class OptionResult(TypedDict, total=False):
    """The count and share of one option (or one rating, ``option_id`` ``"1"`` to ``"5"``)."""

    option_id: str
    #: ``None`` when fewer than 10 (or withheld).
    count: Optional[int]
    #: ``"1,204"``, ``"Fewer than 10"`` or ``"Hidden"``.
    count_text: str
    #: Share of the question's responses, 0 to 1; ``None`` with ``count``.
    share: Optional[float]
    #: Hidden only so that a small group can't be worked out by subtraction (it may be 10 or more).
    withheld: bool


class AnonymousQuestionResult(TypedDict, total=False):
    """Answers from people Clikgate doesn't know: totals only, never their words."""

    responses: Optional[int]
    responses_text: str
    responses_withheld: bool
    skipped: Optional[int]
    options: List[OptionResult]
    ratings: List[OptionResult]


class QuestionResult(TypedDict, total=False):
    """One question's results. Groups of 1 to 9 people are ``None`` ("Fewer than 10")."""

    question_id: str
    #: People who answered (not skipped); ``None`` when fewer than 10.
    responses: Optional[int]
    responses_text: str
    responses_withheld: bool
    skipped: Optional[int]
    #: Choice questions.
    options: List[OptionResult]
    #: Rating questions, when 10 or more answered.
    average_rating: Optional[float]
    #: Rating questions: ``option_id`` ``"1"`` to ``"5"``.
    ratings: List[OptionResult]
    #: Short-text questions: answers with text; ``None`` when fewer than 10.
    text_answers: Optional[int]
    anonymous: AnonymousQuestionResult


class QuestionSummary(TypedDict, total=False):
    """The results of a message's questions."""

    object: Literal["question_summary"]
    message_id: str
    #: People who answered at least one question; ``None`` when fewer than 10.
    people: Optional[int]
    people_text: str
    questions: List[QuestionResult]
    #: Reveals by people Clikgate doesn't know; ``None`` when 1 to 9.
    anonymous_reveals: Optional[int]
    livemode: bool


class CustomerStatusChange(TypedDict, total=False):
    """``customer.status_changed``: a customer's status changed by your status rules."""

    object: Literal["customer_status_change"]
    #: Your customer ID; ``None`` after the customer was deleted.
    customer_id: Optional[str]
    status: str
    previous_status: Optional[str]
    occurred_at: str
    livemode: bool


class SegmentMembership(TypedDict, total=False):
    """``segment.entered`` / ``segment.left``: a customer joined or left a segment."""

    object: Literal["segment_membership"]
    #: Your customer ID; ``None`` after the customer was deleted.
    customer_id: Optional[str]
    segment_id: str
    occurred_at: str
    livemode: bool


# Flows, website messages, discount code lists and customer imports. Every count of people is ``None`` when it is 1 to
# 9 ("Fewer than 10") or when it is held back so a small group can't be worked out by subtraction ("Hidden");
# ``hidden`` maps each such field to why (``fewer_than_10`` or ``withheld``).

#: Field name to why it is ``None``: ``fewer_than_10`` or ``withheld``.
Hidden = Dict[str, str]


class FlowListItem(TypedDict, total=False):
    """A flow as ``flows.list`` shows it."""

    object: Literal["flow"]
    #: ``flw_…``
    id: str
    name: str
    #: ``draft``, ``waiting_for_approval``, ``live``, ``paused`` or ``archived``.
    status: str
    stopped: bool
    trigger_type: Optional[str]
    live_version: Optional[int]
    has_unpublished_changes: bool
    #: ``None`` when 1 to 9.
    people_in_flow: Optional[int]
    people_in_flow_text: str
    #: Conversions in the period; ``None`` when 1 to 9.
    conversions: Optional[int]
    confirmed_revenue_minor: Optional[int]
    currency: Optional[str]
    updated_at: str
    hidden: Hidden
    livemode: bool


class FlowPage(TypedDict, total=False):
    """One page of flows, with the period totals."""

    object: Literal["list"]
    data: List[FlowListItem]
    has_more: bool
    next_cursor: Optional[str]
    live_flows: int
    #: ``None``: as agreed with Clikgate.
    live_flow_limit: Optional[int]
    stopped: bool
    period_from: str
    period_to: str
    conversions: Optional[int]
    conversions_text: str
    revenue: Optional[int]
    currency: Optional[str]
    hidden: Hidden


class FlowApproval(TypedDict, total=False):
    """Where a flow is in the approval steps."""

    required: bool
    submitted_by: Optional[str]
    submitted_at: Optional[str]
    approved_by: Optional[str]
    approved_at: Optional[str]
    rejection_reason: Optional[str]


class Flow(TypedDict, total=False):
    """A flow: a journey people move through (waits, messages, splits, actions)."""

    object: Literal["flow"]
    #: ``flw_…``
    id: str
    name: str
    description: Optional[str]
    #: ``draft``, ``waiting_for_approval``, ``live``, ``paused`` or ``archived``.
    status: str
    stopped: bool
    trigger_type: Optional[str]
    live_version_id: Optional[str]
    live_version: Optional[int]
    draft_version_id: Optional[str]
    draft_version: Optional[int]
    has_unpublished_changes: bool
    #: The steps, as the dashboard's flow editor builds them.
    definition: Dict[str, Any]
    canvas: Dict[str, Any]
    #: ``None`` when 1 to 9.
    people_in_flow: Optional[int]
    people_in_flow_text: str
    approval: FlowApproval
    template_key: Optional[str]
    created_by: Optional[str]
    created_at: str
    updated_at: str
    published_at: Optional[str]
    paused_at: Optional[str]
    archived_at: Optional[str]
    livemode: bool


class FlowProblem(TypedDict, total=False):
    """A problem ``flows.check`` found."""

    code: str
    #: ``error`` or ``warning``.
    severity: str
    step_id: Optional[str]
    field: Optional[str]
    message: str


class FlowCheck(TypedDict, total=False):
    """The result of ``flows.check``."""

    object: Literal["flow_check"]
    ok: bool
    needs_approval: bool
    problems: List[FlowProblem]
    people_at_removed_steps: Optional[int]
    livemode: bool


class FlowVersion(TypedDict, total=False):
    """A version of a flow."""

    object: Literal["flow_version"]
    #: ``flv_…``
    id: str
    flow_id: str
    version: int
    #: ``draft``, ``waiting_for_approval``, ``live`` or ``retired``.
    status: str
    definition: Dict[str, Any]
    #: ``stay`` or ``move_at_next_step``.
    move_policy: Optional[str]
    note: Optional[str]
    people_on_version: Optional[int]
    created_by: Optional[str]
    created_at: str
    published_by: Optional[str]
    published_at: Optional[str]
    approved_by: Optional[str]
    retired_at: Optional[str]
    livemode: bool


class FlowVersionList(TypedDict, total=False):
    """Every version of a flow (not paged)."""

    object: Literal["list"]
    data: List[FlowVersion]


class FlowPeopleResult(TypedDict, total=False):
    """The result of ``flows.add_people``, ``add_segment``, ``remove_people`` and ``remove_everyone``."""

    object: Literal["flow_people_request"]
    #: The people asked for.
    accepted: int
    #: Customer IDs Clikgate doesn't know (never listed back).
    unknown: int
    livemode: bool


class FlowTotals(TypedDict, total=False):
    entered: Optional[int]
    active_now: Optional[int]
    completed: Optional[int]
    reached_goal: Optional[int]
    left_early: Optional[int]
    control: Optional[int]
    converted: Optional[int]
    new_paying_customers: Optional[int]
    confirmed_revenue_minor: Optional[int]
    currency: Optional[str]
    conversion_rate: Optional[float]
    skipped_by_limit: Optional[int]
    hidden: Hidden


class ReasonCount(TypedDict, total=False):
    reason: str
    count: Optional[int]
    text: str
    hidden: Hidden


class TrendPoint(TypedDict, total=False):
    day: str
    entered: Optional[int]
    converted: Optional[int]
    confirmed_revenue_minor: Optional[int]
    hidden: Hidden


class FlowLift(TypedDict, total=False):
    """The flow's people against its control group."""

    available: bool
    flow_people: Optional[int]
    control_people: Optional[int]
    flow_rate: Optional[float]
    control_rate: Optional[float]
    extra_conversions: Optional[float]
    extra_revenue_minor: Optional[int]
    verdict: Optional[str]
    hidden: Hidden


class FlowResults(TypedDict, total=False):
    """A flow's results over a period."""

    object: Literal["flow_results"]
    flow_id: str
    version_id: Optional[str]
    date_from: str
    date_to: str
    timezone: str
    totals: FlowTotals
    ended_by_reason: List[ReasonCount]
    not_entered_by_reason: List[ReasonCount]
    trend: List[TrendPoint]
    lift: FlowLift
    credit_note: Optional[str]
    livemode: bool


class StepOutcomeCount(TypedDict, total=False):
    outcome: str
    reason: Optional[str]
    count: Optional[int]
    text: str
    hidden: Hidden


class StepPerformance(TypedDict, total=False):
    step_id: str
    step_type: str
    name: Optional[str]
    reached: Optional[int]
    moved_on: Optional[int]
    left: Optional[int]
    converted: Optional[int]
    waiting_now: Optional[int]
    late: Optional[int]
    outcomes: List[StepOutcomeCount]
    median_minutes_to_next: Optional[float]
    shown: Optional[int]
    tapped: Optional[int]
    in_present_version: bool
    hidden: Hidden


class ArrowPerformance(TypedDict, total=False):
    from_step_id: str
    path: Optional[str]
    to_step_id: str
    people: Optional[int]
    text: str
    hidden: Hidden


class FlowPerformance(TypedDict, total=False):
    """The flow map: people per step and per arrow."""

    object: Literal["flow_performance"]
    flow_id: str
    version_id: Optional[str]
    date_from: str
    date_to: str
    steps: List[StepPerformance]
    arrows: List[ArrowPerformance]
    biggest_drop_step_id: Optional[str]
    livemode: bool


class AbPathResult(TypedDict, total=False):
    key: str
    name: Optional[str]
    control: bool
    percent: Optional[float]
    people: Optional[int]
    people_text: str
    conversions: Optional[int]
    rate: Optional[float]
    confirmed_revenue_minor: Optional[int]
    currency: Optional[str]
    difference_vs_control: Optional[float]
    p_value: Optional[float]
    secondary: Dict[str, Optional[int]]
    hidden: Hidden


class AbTestResult(TypedDict, total=False):
    step_id: str
    #: ``split`` or ``variants``.
    kind: str
    measure: Optional[str]
    window_days: Optional[int]
    min_people: Optional[int]
    min_days: Optional[int]
    days_running: Optional[int]
    #: ``clear_difference``, ``not_clear_yet``, ``not_enough_people`` or ``fewer_than_10``.
    verdict: Optional[str]
    leader_key: Optional[str]
    auto_winner: bool
    winner_key: Optional[str]
    paths: List[AbPathResult]


class FlowAbTests(TypedDict, total=False):
    """The A/B tests of a flow's split and variant steps."""

    object: Literal["flow_ab_results"]
    flow_id: str
    date_from: str
    date_to: str
    tests: List[AbTestResult]
    livemode: bool


class AbCategoryPath(TypedDict, total=False):
    key: str
    people: Optional[int]
    people_text: str
    conversions: Optional[int]
    rate: Optional[float]
    confirmed_revenue_minor: Optional[int]
    currency: Optional[str]
    hidden: Hidden


class AbCategoryRow(TypedDict, total=False):
    value: str
    label: str
    verdict: Optional[str]
    paths: List[AbCategoryPath]


class AbTestBreakdown(TypedDict, total=False):
    """An A/B test's paths per value of a category."""

    object: Literal["ab_breakdown"]
    flow_id: str
    step_id: str
    category: str
    rows: List[AbCategoryRow]
    note: Optional[str]
    livemode: bool


class BreakdownRow(TypedDict, total=False):
    value: str
    label: str
    entered: Optional[int]
    converted: Optional[int]
    rate: Optional[float]
    confirmed_revenue_minor: Optional[int]
    currency: Optional[str]
    hidden: Hidden


class FlowBreakdown(TypedDict, total=False):
    """A flow's results per value of a category."""

    object: Literal["flow_breakdown"]
    flow_id: str
    category: str
    date_from: str
    date_to: str
    rows: List[BreakdownRow]
    livemode: bool


class WebsiteMessage(TypedDict, total=False):
    """A bar, pop-up, corner or inline message the web script shows on your website."""

    object: Literal["website_message"]
    #: ``iam_…`` (the same ID family as in-app messages).
    id: str
    name: str
    channel: str
    #: ``draft``, ``waiting_for_approval``, ``scheduled``, ``live``, ``paused``, ``ended`` or ``archived``.
    status: str
    #: ``top_bar``, ``bottom_bar``, ``popup``, ``corner``, ``inline`` or ``inline_carousel``.
    format: str
    place_key: Optional[str]
    content: Dict[str, Any]
    translations: Dict[str, Any]
    default_language: Optional[str]
    placeholder_fallbacks: Dict[str, Any]
    trigger: Dict[str, Any]
    audience: Dict[str, Any]
    schedule: Dict[str, Any]
    limits: Dict[str, Any]
    experiment: Optional[Dict[str, Any]]
    show_on_checkout: bool
    domains: List[str]
    person_aimed: bool
    used_in_flows: List[Dict[str, Any]]
    powered_by_mark: bool
    needs_blocks: List[str]
    signing: Optional[Dict[str, Any]]
    template_id: Optional[str]
    version: int
    has_unpublished_changes: bool
    submitted_by: Optional[str]
    submitted_at: Optional[str]
    approved_by: Optional[str]
    approved_at: Optional[str]
    rejection_reason: Optional[str]
    published_at: Optional[str]
    paused_at: Optional[str]
    ended_at: Optional[str]
    archived_at: Optional[str]
    created_by: Optional[str]
    created_at: str
    updated_at: str
    livemode: bool


class WebsiteMessagePage(TypedDict, total=False):
    """One page of website messages."""

    object: Literal["list"]
    data: List[WebsiteMessage]
    has_more: bool
    next_cursor: Optional[str]
    live_messages: int
    #: ``None``: no limit.
    live_message_limit: Optional[int]


class WebsiteMessageVersion(TypedDict, total=False):
    """One published version of a website message."""

    object: Literal["website_message_version"]
    #: ``iav_…``
    id: str
    message_id: str
    version: int
    #: The message as it was published.
    snapshot: Dict[str, Any]
    published_by: Optional[str]
    approved_by: Optional[str]
    created_at: str
    livemode: bool


class WebsiteMessageVersionList(TypedDict, total=False):
    """A website message's versions (not paged)."""

    object: Literal["list"]
    data: List[WebsiteMessageVersion]


class WebsiteMessageProblem(TypedDict, total=False):
    """One thing to fix before a website message can be published."""

    path: Optional[str]
    code: str
    message: str
    #: ``error`` (blocks publishing) or ``warning``.
    severity: str


class WebsiteMessageChecks(TypedDict, total=False):
    """What stands between a website message and publishing it."""

    object: Literal["website_message_checks"]
    ready: bool
    approval_required: bool
    problems: List[WebsiteMessageProblem]
    language_summary: Any
    livemode: bool


class WebsiteResultTotals(TypedDict, total=False):
    views: Optional[int]
    people: Optional[int]
    closes: Optional[int]
    clicks: Optional[int]
    click_rate: Optional[float]
    answers: Optional[int]
    anonymous_answers: Optional[int]
    reveals: Optional[int]
    goals: Optional[int]
    new_paying_customers: Optional[int]
    confirmed_revenue_minor: Optional[int]
    currency: Optional[str]
    not_tracked_visits: Optional[int]


class WebsiteResultRow(TypedDict, total=False):
    key: str
    views: Optional[int]
    people: Optional[int]
    clicks: Optional[int]
    click_rate: Optional[float]
    goals: Optional[int]
    new_paying_customers: Optional[int]
    confirmed_revenue_minor: Optional[int]


class WebsiteMessageResults(TypedDict, total=False):
    """A website message's results over a period."""

    object: Literal["website_message_results"]
    message_id: str
    date_from: str
    date_to: str
    totals: WebsiteResultTotals
    variants: List[WebsiteResultRow]
    pages: List[WebsiteResultRow]
    verdict: Optional[str]
    livemode: bool


class WebsiteBreakdownPath(TypedDict, total=False):
    key: str
    people: Optional[int]
    people_text: str
    conversions: Optional[int]
    rate: Optional[float]
    confirmed_revenue_minor: Optional[int]


class WebsiteBreakdownRow(TypedDict, total=False):
    value: str
    label: str
    verdict: Optional[str]
    paths: List[WebsiteBreakdownPath]


class WebsiteMessageAbBreakdown(TypedDict, total=False):
    """A website message's variants per value of a category."""

    object: Literal["website_message_ab_breakdown"]
    message_id: str
    category: str
    currency: Optional[str]
    rows: List[WebsiteBreakdownRow]
    note: Optional[str]
    livemode: bool


class DiscountCodeList(TypedDict, total=False):
    """A list of discount codes a flow step gives out, each once."""

    object: Literal["discount_code_list"]
    #: ``dcl_…``
    id: str
    name: str
    total: int
    available: int
    assigned: int
    low_codes_alert: Optional[int]
    #: ``active``, ``low`` or ``empty``.
    status: str
    created_at: str
    updated_at: str
    livemode: bool


class DiscountCodeListList(TypedDict, total=False):
    """Every discount code list (not paged)."""

    object: Literal["list"]
    data: List[DiscountCodeList]


class DiscountCodeUpload(TypedDict, total=False):
    """The result of ``discount_code_lists.add_codes``: counts and row numbers, never codes."""

    object: Literal["discount_code_upload"]
    added: int
    duplicates: int
    refused: int
    refused_by_reason: Dict[str, int]
    refused_rows: Dict[str, List[int]]
    list: DiscountCodeList
    livemode: bool


class CustomerImport(TypedDict, total=False):
    """An import of existing customers and their past payments."""

    object: Literal["customer_import"]
    #: ``cim_…``
    id: str
    #: ``csv``, ``api`` or ``wordpress``.
    source: str
    #: ``queued``, ``running``, ``done``, ``failed`` or ``refused``.
    status: str
    total_rows: int
    processed_rows: int
    customers_added: int
    customers_updated: int
    payments_added: int
    refused: int
    refused_by_reason: Dict[str, int]
    refused_rows: Dict[str, List[int]]
    refusal: Optional[str]
    refusal_code: Optional[str]
    created_at: str
    finished_at: Optional[str]
    livemode: bool


class CustomerImportList(TypedDict, total=False):
    """The 20 newest customer imports."""

    object: Literal["list"]
    data: List[CustomerImport]


class FlowEntry(TypedDict, total=False):
    """``flow.entered`` / ``flow.exited``: a person entered or left a flow."""

    object: Literal["flow_entry"]
    flow_id: str
    version_id: str
    #: ``fle_…``
    entry_id: str
    #: Your customer ID; ``None`` for people Clikgate doesn't know by customer ID, and in private mode.
    customer_id: Optional[str]
    entered_at: str
    #: ``trigger``, ``manual``, ``api`` or ``csv``.
    how: str
    #: In the control group (``flow.entered``).
    control: Optional[bool]
    #: Why they left (``flow.exited``).
    exit_reason: Optional[str]
    ended_at: Optional[str]
    livemode: bool


class FlowConversion(TypedDict, total=False):
    """``flow.converted``: a person in a flow converted."""

    object: Literal["flow_conversion"]
    flow_id: str
    entry_id: str
    conversion_id: str
    measure: str
    amount_minor: Optional[int]
    currency: Optional[str]
    converted_at: str
    customer_id: Optional[str]
    livemode: bool


class FlowStepFailure(TypedDict, total=False):
    """``flow.step_failed``: a flow step could not be done for a person."""

    object: Literal["flow_step_result"]
    flow_id: str
    version_id: str
    entry_id: str
    step_id: str
    step_type: str
    reason: str
    attempts: int
    customer_id: Optional[str]
    livemode: bool


class SendRequestFailure(TypedDict, total=False):
    """``send_request.failed``: a message for your own server that wasn't sent, and won't be tried again. Never log
    ``customer_id``."""

    object: Literal["send_request"]
    #: The message's ID (``srq_…``): ``message.id`` in your send function.
    id: str
    #: ``email``, ``sms`` or ``push``.
    channel: str
    status: str
    #: Why: ``provider_rejected``, ``missing_variable``, ``no_contact``, ...
    code: str
    flow_id: str
    step_id: str
    failed_at: str
    #: ``None`` for a person without a customer ID, and in private mode.
    customer_id: Optional[str]
    livemode: bool


class FlowAction(TypedDict, total=False):
    """``flow.action``: what a flow's "Tell your server" step sends. Never log ``details`` or ``customer_id``."""

    object: Literal["flow_action"]
    #: The name the step gives the request, or ``None``.
    event_name: Optional[str]
    flow_id: str
    step_id: str
    entry_id: str
    #: The values the step sends, as given.
    details: Dict[str, Any]
    in_quiet_hours: bool
    #: Sent from a test-mode flow.
    test: bool
    #: ``None`` when the person isn't an identified customer, and in private mode.
    customer_id: Optional[str]
    livemode: bool


class PushResultOutcome(TypedDict, total=False):
    """What happened to one reported push result. Never log ``installation_id``."""

    #: The item's position in the batch.
    index: int
    installation_id: str
    #: ``applied``, ``duplicate``, ``stale``, ``unknown_installation`` or ``route_off`` (a string: new values may be added).
    outcome: str


class PushResults(TypedDict, total=False):
    """The answer of ``installations.report_push_results``: one outcome per item, in order."""

    object: Literal["push_results"]
    results: List[PushResultOutcome]
    livemode: bool


class UninstallCheckInstallation(TypedDict, total=False):
    """One installation of an uninstall check request. ``answered`` and ``result`` come from ``get_check_request``."""

    installation_id: str
    answered: bool
    #: ``unregistered``, ``still_installed``, ``no_push_token`` or ``no_answer``; ``None`` while waiting.
    result: Optional[str]


class UninstallRoutes(TypedDict, total=False):
    """The routes that find uninstalls (results merge: one uninstall per installation, the earliest time wins)."""

    #: Your server reports what its own pushes tell it (``installations.report_uninstalled``).
    server_reports: bool
    #: Clikgate asks your server to check (the ``installation.uninstall_check_requested`` webhook).
    server_check_requests: bool
    #: Clikgate sends the silent pushes with your uploaded push keys. In settings ``True``, ``False`` or ``None`` (never
    #: chosen: on while the app has push keys); in the status, whether it is on now.
    clikgate_push: Optional[bool]
    #: Status only: the stored choice (``None`` when never chosen).
    clikgate_push_choice: Optional[bool]


class UninstallTrackingSettings(TypedDict, total=False):
    """An app's uninstall tracking settings, as stored (``installations.update_uninstall_tracking``)."""

    enabled: bool
    routes: UninstallRoutes


class UninstallTrackingStatus(TypedDict, total=False):
    """An app's uninstall tracking status (``installations.get_uninstall_tracking``)."""

    object: Literal["uninstall_tracking_status"]
    app_id: str
    enabled: bool
    routes: UninstallRoutes
    has_push_credentials: bool
    #: A webhook endpoint names ``installation.uninstall_check_requested``.
    webhook_subscribed: bool
    last_report_at: Optional[str]
    last_request_at: Optional[str]
    requests_paused: bool
    open_requests: int
    answer_rate_7d: Optional[float]
    #: Uninstalls of the last 30 days by the route that found them (``clikgate_push``, ``server_report``, …).
    uninstalls_by_source_30d: Dict[str, int]
    livemode: bool


class UninstallCheckRequest(TypedDict, total=False):
    """Installations for your server to check with its own silent push (``installation.uninstall_check_requested``,
    or ``installations.get_check_request``). Installation IDs only: never device tokens or customer IDs. Fields the
    webhook doesn't carry (``status``, ``reason``, ``sent_at``, ``installations_count``, ``answered_count``) are
    ``None`` there."""

    object: Literal["uninstall_check_request"]
    #: ``ucr_…``: send it as ``check_request_id`` with each answer.
    id: str
    app_id: str
    #: ``ios`` or ``android``.
    platform: str
    #: Answer before this time (24 hours after it was sent).
    respond_by: str
    installations: List[UninstallCheckInstallation]
    #: ``open``, ``answered``, ``partly_answered`` or ``unanswered``.
    status: Optional[str]
    #: ``schedule`` or ``referral_hold``.
    reason: Optional[str]
    sent_at: Optional[str]
    installations_count: Optional[int]
    answered_count: Optional[int]
    livemode: bool


class CartEventsResult(TypedDict, total=False):
    """The answer of ``carts.report_events``. Cart events are never goals, never charged and never on a meter."""

    object: Literal["cart_events"]
    #: Events applied to the customer's cart and Customer Trail.
    accepted: int
    #: Events already applied (the same ``event_id``).
    duplicates: int
    #: Events not applied (too old, or missing what their type needs).
    dropped: int
    #: Why nothing was stored (``cart_signals_off``, ``no_person``, ``unknown_person``, ``consent_denied``), or ``None``.
    #: A string: new values may be added.
    not_stored: Optional[str]
    livemode: bool


class PushCredentialState(TypedDict, total=False):
    """One stored push key in :class:`PushSendingStatus`."""

    #: ``apns`` or ``fcm`` (a string: new values may be added).
    provider: str
    #: ``untested``, ``valid`` or ``invalid`` (a string).
    status: str


class PushDeliveryCounts(TypedDict, total=False):
    """Push messages Clikgate sent, by what happened to them."""

    delivered: int
    failed: int
    pending: int
    opened: int


class PushSendingStatus(TypedDict, total=False):
    """An app's push sending status (``push.get_sending_status``)."""

    object: Literal["push_sending_status"]
    app_id: str
    #: Clikgate sends the app's flow push messages.
    clikgate_sends: bool
    #: Clikgate's uninstall checks use the same keys.
    uninstall_checks: bool
    credentials: List[PushCredentialState]
    #: The app has a key for this mode that isn't marked invalid, so sending can be turned on.
    can_turn_on: bool
    devices_with_token: int
    #: When the stored device tokens are deleted (both switches off); ``None`` while a switch is on.
    tokens_delete_at: Optional[str]
    last_7_days: PushDeliveryCounts
    livemode: bool


class PushSendingSettings(TypedDict, total=False):
    """An app's push sending settings, as stored (``push.update_sending``). Other stored fields are kept."""

    clikgate_sends: bool


class PushCredential(TypedDict, total=False):
    """A stored push key: which key and whether it works (``push.set_apns_credentials``, ``set_fcm_credentials``,
    ``list_credentials``, the ``app.push_credentials_invalid`` webhook). Never the key itself."""

    object: Literal["push_credential"]
    id: str
    app_id: str
    #: ``apns`` or ``fcm`` (a string).
    provider: str
    #: ``untested``, ``valid`` or ``invalid`` (a string).
    status: str
    apns_key_id: Optional[str]
    apns_team_id: Optional[str]
    apns_topic: Optional[str]
    #: ``production`` or ``sandbox``.
    apns_environment: Optional[str]
    fcm_project_id: Optional[str]
    #: The service account's address (never a person's).
    fcm_client_email: Optional[str]
    last_tested_at: Optional[str]
    #: What Apple or Firebase answered when they refused the key.
    last_error: Optional[str]
    created_at: str
    updated_at: str
    livemode: bool


class PushCredentialList(TypedDict, total=False):
    """The app's stored push keys (``push.list_credentials``)."""

    object: Literal["list"]
    data: List[PushCredential]


class PushTestResult(TypedDict, total=False):
    """Apple's or Firebase's answer to a test push (``push.test_credentials``)."""

    object: Literal["push_test_result"]
    provider: str
    #: ``accepted``, ``unregistered``, ``bad_token``, ``auth_error``, ``rate_limited`` or ``error`` (a string: new values
    #: may be added).
    result: str
    http_status: Optional[int]
    provider_reason: Optional[str]
    latency_ms: Optional[int]
    livemode: bool


class FlowPushStepResult(TypedDict, total=False):
    """Delivery counts of one push step of a flow."""

    step_id: str
    delivered: int
    failed: int
    pending: int
    opened: int
    #: Failures by reason (``unregistered``, ``bad_token``, ``credentials_rejected``, ``provider_error``,
    #: ``no_credentials``, …) to count.
    failed_by_reason: Dict[str, int]


class FlowPushResults(TypedDict, total=False):
    """Delivery counts per push step of a flow (``flows.push_results``)."""

    object: Literal["list"]
    flow_id: str
    data: List[FlowPushStepResult]


class ReferralCodeOwner(TypedDict, total=False):
    """The owner of a custom referral code, as ``referral_codes.create`` and ``update`` take it: one of
    ``{"type": "person", "customer_id", "display_name"?}`` (your customer ID, sent as ``customer_user_id``),
    ``{"type": "person", "referrer_id"}``, ``{"type": "partner", "partner_id"}``, ``{"type": "campaign", "name"}`` or
    ``{"type": "campaign", "referrer_id"}``. Never an email address or a phone number."""

    #: ``person``, ``partner`` or ``campaign``.
    type: str
    customer_id: str
    display_name: str
    referrer_id: str
    partner_id: str
    name: str


class ReferralCodeOwnerInfo(TypedDict, total=False):
    """Who a referral code belongs to."""

    #: ``person``, ``partner`` or ``campaign``.
    type: str
    referrer_id: Optional[str]
    partner_id: Optional[str]
    display_name: Optional[str]


class ReferralCodeCreator(TypedDict, total=False):
    """Who made a custom referral code."""

    type: str
    id: str


class ReferralCodeRevenue(TypedDict, total=False):
    """Confirmed revenue in one currency, in the currency's minor units as the API sends it."""

    currency: str
    amount_minor: int


class ReferralCodeStats(TypedDict, total=False):
    """A referral code's results (confirmed payments only for revenue)."""

    uses: int
    sign_ups: int
    goals: int
    new_paying_customers: int
    confirmed_revenue: List[ReferralCodeRevenue]


class ReferralCode(TypedDict, total=False):
    """A referral code: a custom one, or one the programme made for a referrer (``origin``)."""

    object: Literal["referral_code"]
    #: ``cod_…``
    id: str
    code: str
    #: ``custom`` or ``program`` (read-only here: change it through the referrer).
    origin: str
    #: ``active`` or ``disabled``.
    status: str
    program_id: str
    owner: ReferralCodeOwnerInfo
    label: Optional[str]
    valid_from: Optional[str]
    valid_until: Optional[str]
    max_uses: Optional[int]
    #: ``ios``, ``android``, ``web``; empty: every platform.
    platforms: List[str]
    #: ISO 3166-1 alpha-2 codes; empty: every country.
    countries: List[str]
    uses: int
    first_used_at: Optional[str]
    #: True after the first use: ``code`` and ``program_id`` can't change any more.
    locked: bool
    link_id: Optional[str]
    #: The short link.
    url: Optional[str]
    #: The programme's code URL for this code, or ``None``.
    code_url: Optional[str]
    qr_path: Optional[str]
    #: ``None`` for programme codes.
    created_by: Optional[ReferralCodeCreator]
    created_at: str
    updated_at: str
    #: ``None`` when not sent.
    stats: Optional[ReferralCodeStats]
    livemode: bool


class ReferralCodePage(TypedDict, total=False):
    """One page of referral codes."""

    object: Literal["list"]
    data: List[ReferralCode]
    has_more: bool
    next_cursor: Optional[str]


class ReferralCodeCheck(TypedDict, total=False):
    """Whether a code is free (``referral_codes.check``)."""

    object: Literal["referral_code_check"]
    code: str
    available: bool
    #: ``taken``, ``invalid`` or ``None``.
    reason: Optional[str]
    message: Optional[str]
    #: Three free codes when this one isn't available.
    suggestions: List[str]
    livemode: bool


class ReferralCodeSuggestion(TypedDict, total=False):
    """One free 8-character code (``referral_codes.suggest``)."""

    object: Literal["referral_code_suggestion"]
    code: str
    livemode: bool


class CreatorEarning(TypedDict, total=False):
    """An earning in a creator programme (``object: "partner_earning"``, SPEC 44.2). Other fields are kept."""

    object: Literal["partner_earning"]
    id: str
    program_id: str
    partner_id: str
    #: The creator's name.
    partner_display_name: Optional[str]
    #: ``rule``, ``bonus``, ``deduction``, ``clawback``, ``milestone``, …
    kind: str
    status: str
    #: ``money``, ``credit``, ``gift`` or ``in_app``.
    reward_type: str
    amount_minor: int
    currency: str
    reward_label: Optional[str]
    reward_key: Optional[str]
    quantity: Optional[int]
    #: The value the business entered, for reports only.
    value_minor: Optional[int]
    gift_name: Optional[str]
    goal_key: Optional[str]
    goal_event_id: Optional[str]
    link_id: Optional[str]
    reason_code: Optional[str]
    #: Business only: creators never see it. Never log it.
    decision_note: Optional[str]
    hold_until: Optional[str]
    hold_extended_days: Optional[int]
    decision_due_at: Optional[str]
    #: ``server`` or ``manual``.
    delivery: Optional[str]
    #: ``requested``, ``delivered``, ``failed`` or ``overdue``; ``None`` for money and gifts.
    delivery_status: Optional[str]
    delivery_requested_at: Optional[str]
    delivery_reference: Optional[str]
    delivery_fail_reason: Optional[str]
    delivery_overdue_at: Optional[str]
    milestone_id: Optional[str]
    counted_at: Optional[str]
    approved_at: Optional[str]
    paid_at: Optional[str]
    applied_at: Optional[str]
    created_at: str
    livemode: bool


class Creator(TypedDict, total=False):
    """A creator (``object: "partner"``, SPEC 44.2). Webhook events carry some of these fields."""

    object: Literal["partner"]
    id: str
    program_id: str
    group_id: Optional[str]
    status: str
    display_name: str
    email: Optional[str]
    handle: Optional[str]
    #: Your accounting reference for the creator (not the linked user).
    external_ref: Optional[str]
    code: Optional[str]
    link_url: Optional[str]
    #: The linked user of your app, or ``None``. Never log it.
    external_user_id: Optional[str]
    joined_at: Optional[str]
    created_at: str
    livemode: bool


class CreatorUserLink(TypedDict, total=False):
    """A creator's link to a user of your app (``object: "partner_user_link"``). The ``partner.user_linked`` /
    ``partner.user_unlinked`` events carry ``partner_id``, ``program_id``, ``external_user_id``, ``linked_at`` and
    ``livemode``."""

    object: Literal["partner_user_link"]
    partner_id: str
    program_id: str
    linked: bool
    external_user_id: Optional[str]
    person_id: Optional[str]
    linked_at: Optional[str]
    linked_by: Optional[str]
    livemode: bool


class CreatorStatementAdjustment(TypedDict, total=False):
    """An adjustment note on a creator's statement (``object: "partner_statement_adjustment"``)."""

    object: Literal["partner_statement_adjustment"]
    id: str
    program_id: str
    partner_id: str
    #: ``YYYY-MM``
    month: str
    text: str
    amount_minor: Optional[int]
    currency: Optional[str]
    created_at: str
    livemode: bool


class CreatorEarningPage(TypedDict, total=False):
    """One page of earnings."""

    object: Literal["list"]
    data: List[CreatorEarning]
    has_more: bool
    next_cursor: Optional[str]


class CreatorPage(TypedDict, total=False):
    """One page of creators."""

    object: Literal["list"]
    data: List[Creator]
    has_more: bool
    next_cursor: Optional[str]


class CreatorContact(TypedDict, total=False):
    """The creator to match when no user is linked (only on your own webhook endpoints)."""

    id: str
    code: Optional[str]
    display_name: Optional[str]
    email: Optional[str]


class CreatorAction(TypedDict, total=False):
    """What the creator's customer did, or the milestone behind a milestone reward (``kind``: ``order``, ``goal``,
    ``install`` or ``milestone``)."""

    kind: str
    order_id: Optional[str]
    amount_minor: Optional[int]
    goal_key: Optional[str]
    goal_event_id: Optional[str]
    install_id: Optional[str]
    milestone_id: Optional[str]


class CreatorChecks(TypedDict, total=False):
    """Clikgate's own checks (``result``: ``passed`` or ``flagged``)."""

    result: str
    category: Optional[str]


class CreatorDecisionFields(TypedDict, total=False):
    """The fields of a commission or reward your server decides on or delivers (SPEC 44.3). Never log
    ``external_user_id``, ``partner``, ``customer_id`` or ``decision_note``."""

    earning_id: str
    #: Give an in-app reward once per key.
    idempotency_key: str
    program_id: str
    partner_id: str
    partner_reference: Optional[str]
    #: ``money``, ``in_app``, ``gift`` or ``credit``.
    reward_type: str
    #: Money only; ``None`` otherwise.
    amount_minor: Optional[int]
    reward_label: Optional[str]
    reward_key: Optional[str]
    #: ``None`` for money.
    quantity: Optional[int]
    #: The value you entered, for your cost reports only.
    value_minor: Optional[int]
    currency: Optional[str]
    status: str
    trigger: Optional[str]
    #: The linked user of your app, or ``None``.
    external_user_id: Optional[str]
    #: Only when no user is linked.
    partner: Optional[CreatorContact]
    action: Optional[CreatorAction]
    #: Your customer ID when you sent one.
    customer_id: Optional[str]
    checks: Optional[CreatorChecks]
    reason_code: Optional[str]
    #: Your own note (only ever sent to you).
    decision_note: Optional[str]
    counted_at: Optional[str]
    hold_until: Optional[str]
    decision_due_at: Optional[str]
    delivery_status: Optional[str]
    delivery_fail_reason: Optional[str]
    livemode: bool


class CreatorReward(CreatorDecisionFields, total=False):
    """A reward event's object (``partner_reward.*``, SPEC 44.3). Give an in-app reward once per ``idempotency_key``.
    The earlier ``partner_reward.*`` events carry the gift fields and ``reward_batch_id``."""

    object: Literal["partner_reward"]
    gift_name: Optional[str]
    gift_value_minor: Optional[int]
    goal_key: Optional[str]
    goal_event_id: Optional[str]
    reward_batch_id: Optional[str]


class CreatorCommission(CreatorDecisionFields, total=False):
    """An earning event's object (``partner_earning.*``, SPEC 44.3): ``partner_commission`` on the decision events,
    ``partner_earning`` (with ``id``, ``kind`` and ``approved_at``) on ``partner_earning.approved``."""

    object: Literal["partner_commission", "partner_earning"]
    #: The earning ID (``partner_earning.approved``).
    id: str
    partner_display_name: Optional[str]
    kind: str
    goal_key: Optional[str]
    goal_event_id: Optional[str]
    link_id: Optional[str]
    post_tag_id: Optional[str]
    approved_at: Optional[str]


class CreatorMilestone(TypedDict, total=False):
    """A milestone award (``partner_milestone.reached``, ``object: "partner_milestone_award"``)."""

    object: Literal["partner_milestone_award"]
    #: The award, ``pma_…``.
    id: str
    milestone_id: str
    program_id: str
    partner_id: str
    trigger: str
    #: ``None`` = any goal.
    goal_key: Optional[str]
    count: int
    #: The milestone reward's earning.
    earning_id: Optional[str]
    reached_at: str
    livemode: bool


class CreatorStatementAdjustmentList(TypedDict, total=False):
    """A creator's statement adjustments for one month (``object: "list"``, not paged)."""

    object: Literal["list"]
    data: List[CreatorStatementAdjustment]


class CreatorDecisionSettings(TypedDict, total=False):
    """A programme's decision settings (``object: "partner_decision_settings"``)."""

    object: Literal["partner_decision_settings"]
    program_id: str
    #: ``manual``, ``automatic`` or ``business``.
    decision_mode: str
    decision_timeout_days: int
    #: ``keep_waiting``, ``approve`` or ``reject``.
    decision_timeout_action: str
    delivery_overdue_hours: int
    #: When the decision mode or timeout action last changed (``None``: never); a change applies only to earnings
    #: whose hold ends after it.
    decision_mode_changed_at: Optional[str]
    #: Live commissions and rewards awaiting a decision now; a change doesn't apply to them.
    waiting_earnings_count: int
    livemode: bool


class CreatorMilestoneReward(TypedDict, total=False):
    """A milestone's reward beyond cash (``type``: ``in_app`` or ``gift``); also the input form."""

    type: str
    label: str
    reward_key: Optional[str]
    quantity: Optional[int]
    #: For your cost reports only.
    value_minor: Optional[int]
    #: ``server`` or ``manual``.
    delivery: Optional[str]


class CreatorMilestoneSetting(TypedDict, total=False):
    """A milestone setting (``object: "partner_milestone"``): after ``count`` approved actions, give its reward once."""

    object: Literal["partner_milestone"]
    id: str
    program_id: str
    trigger: str
    goal_key: Optional[str]
    count: int
    #: Money, else ``None``.
    amount_minor: Optional[int]
    #: A reward beyond cash, else ``None``.
    reward: Optional[CreatorMilestoneReward]
    created_at: str
    livemode: bool


class CreatorMilestoneList(TypedDict, total=False):
    """A programme's milestones (``object: "list"``)."""

    object: Literal["list"]
    data: List[CreatorMilestoneSetting]


class CreatorMilestoneInput(TypedDict, total=False):
    """One milestone for ``update_milestones`` (wire form): ``trigger`` and ``count``, ``goal_key`` for a goal
    trigger, and ``amount_minor`` (money) or ``reward``. ``id`` keeps an unchanged milestone."""

    id: str
    trigger: str
    goal_key: str
    count: int
    amount_minor: int
    reward: CreatorMilestoneReward
