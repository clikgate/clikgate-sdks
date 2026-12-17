"""Typed models of the referrals, privacy, people, installs, codes, customers and segments resources (SPEC 28-32, 34).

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
    #: Customers in it now; ``None`` when fewer than 10.
    size: Optional[int]
    #: ``"1,204 customers now"`` or ``"Fewer than 10"``.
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
    #: ``None`` under 10.
    size: Optional[int]


class MovementCounts(TypedDict, total=False):
    #: ``None`` when 1 to 9 ("Fewer than 10").
    joined: Optional[int]
    #: ``None`` when 1 to 9 ("Fewer than 10").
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
    #: Members now; ``None`` when fewer than 10.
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
