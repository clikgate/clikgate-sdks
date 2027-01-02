using System;
using System.Collections.Generic;
using System.Text.Json.Nodes;

namespace Clikgate;

/// <summary>An earning of a creator (<c>object</c> <c>partner_earning</c>): money, credit, a gift or an in-app reward, with its decision and delivery state. Amounts are in minor units; unknown fields are kept.</summary>
public sealed record CreatorEarning : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorEarning(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>pen_…</c></summary>
    public string? Id => Str("id");

    /// <summary>The <c>program_id</c> field.</summary>
    public string? ProgramId => Str("program_id");

    /// <summary>The creator (<c>prt_…</c>).</summary>
    public string? PartnerId => Str("partner_id");

    /// <summary><c>rule</c>, <c>bonus</c>, <c>deduction</c>, <c>clawback</c>, <c>milestone</c>, …</summary>
    public string? Kind => Str("kind");

    /// <summary><c>on_hold</c>, <c>earned</c>, <c>needs_decision</c>, <c>approved</c>, <c>paid</c>, <c>applied</c>, <c>removed</c>, <c>reversed</c>, …</summary>
    public string? Status => Str("status");

    /// <summary><c>money</c>, <c>credit</c>, <c>gift</c> or <c>in_app</c>.</summary>
    public string? RewardType => Str("reward_type");

    /// <summary>The <c>amount_minor</c> field.</summary>
    public long? AmountMinor => Long("amount_minor");

    /// <summary>The <c>currency</c> field.</summary>
    public string? Currency => Str("currency");

    /// <summary>The in-app reward's label, e.g. "1 month Premium".</summary>
    public string? RewardLabel => Str("reward_label");

    /// <summary>The in-app reward's key in your app.</summary>
    public string? RewardKey => Str("reward_key");

    /// <summary>The <c>quantity</c> field.</summary>
    public long? Quantity => Long("quantity");

    /// <summary>The value you entered, for reports only.</summary>
    public long? ValueMinor => Long("value_minor");

    /// <summary>The <c>gift_name</c> field.</summary>
    public string? GiftName => Str("gift_name");

    /// <summary>The <c>goal_key</c> field.</summary>
    public string? GoalKey => Str("goal_key");

    /// <summary>The <c>goal_event_id</c> field.</summary>
    public string? GoalEventId => Str("goal_event_id");

    /// <summary>The <c>link_id</c> field.</summary>
    public string? LinkId => Str("link_id");

    /// <summary>The <c>reason_code</c> field.</summary>
    public string? ReasonCode => Str("reason_code");

    /// <summary>Your own note; creators never see it.</summary>
    public string? DecisionNote => Str("decision_note");

    /// <summary>The <c>hold_until</c> field.</summary>
    public DateTimeOffset? HoldUntil => Time("hold_until");

    /// <summary>Extra hold days so far (at most 90 in all).</summary>
    public int? HoldExtendedDays => Int("hold_extended_days");

    /// <summary>The <c>decision_due_at</c> field.</summary>
    public DateTimeOffset? DecisionDueAt => Time("decision_due_at");

    /// <summary><c>server</c> or <c>manual</c>.</summary>
    public string? Delivery => Str("delivery");

    /// <summary><c>requested</c>, <c>delivered</c>, <c>failed</c> or <c>overdue</c>; null for money and gifts.</summary>
    public string? DeliveryStatus => Str("delivery_status");

    /// <summary>The <c>delivery_requested_at</c> field.</summary>
    public DateTimeOffset? DeliveryRequestedAt => Time("delivery_requested_at");

    /// <summary>Your own voucher or grant ID.</summary>
    public string? DeliveryReference => Str("delivery_reference");

    /// <summary>The <c>delivery_fail_reason</c> field.</summary>
    public string? DeliveryFailReason => Str("delivery_fail_reason");

    /// <summary>The <c>delivery_overdue_at</c> field.</summary>
    public DateTimeOffset? DeliveryOverdueAt => Time("delivery_overdue_at");

    /// <summary>The <c>milestone_id</c> field.</summary>
    public string? MilestoneId => Str("milestone_id");

    /// <summary>The <c>counted_at</c> field.</summary>
    public DateTimeOffset? CountedAt => Time("counted_at");

    /// <summary>The <c>approved_at</c> field.</summary>
    public DateTimeOffset? ApprovedAt => Time("approved_at");

    /// <summary>The <c>paid_at</c> field.</summary>
    public DateTimeOffset? PaidAt => Time("paid_at");

    /// <summary>The <c>applied_at</c> field.</summary>
    public DateTimeOffset? AppliedAt => Time("applied_at");

    /// <summary>The <c>created_at</c> field.</summary>
    public DateTimeOffset? CreatedAt => Time("created_at");

    /// <summary>The creator's name.</summary>
    public string? PartnerDisplayName => Str("partner_display_name");

    /// <summary>The <c>livemode</c> field.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>A creator of a creator programme (<c>object</c> <c>partner</c>). Unknown fields are kept.</summary>
public sealed record Creator : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public Creator(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>prt_…</c></summary>
    public string? Id => Str("id");

    /// <summary>The <c>program_id</c> field.</summary>
    public string? ProgramId => Str("program_id");

    /// <summary>The <c>group_id</c> field.</summary>
    public string? GroupId => Str("group_id");

    /// <summary><c>invited</c>, <c>applied</c>, <c>active</c>, <c>paused</c> or <c>removed</c>.</summary>
    public string? Status => Str("status");

    /// <summary>The <c>display_name</c> field.</summary>
    public string? DisplayName => Str("display_name");

    /// <summary>The <c>email</c> field.</summary>
    public string? Email => Str("email");

    /// <summary>The <c>handle</c> field.</summary>
    public string? Handle => Str("handle");

    /// <summary>Your accounting reference, not the linked user.</summary>
    public string? ExternalRef => Str("external_ref");

    /// <summary>The <c>code</c> field.</summary>
    public string? Code => Str("code");

    /// <summary>The <c>link_url</c> field.</summary>
    public string? LinkUrl => Str("link_url");

    /// <summary>The linked user of your app (your own user ID), or null.</summary>
    public string? ExternalUserId => Str("external_user_id");

    /// <summary>The <c>joined_at</c> field.</summary>
    public DateTimeOffset? JoinedAt => Time("joined_at");

    /// <summary>The <c>created_at</c> field.</summary>
    public DateTimeOffset? CreatedAt => Time("created_at");

    /// <summary>The <c>livemode</c> field.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>The link between a creator and a user of your app (<c>object</c> <c>partner_user_link</c>). The <c>partner.user_linked</c> and <c>partner.user_unlinked</c> events carry <c>partner_id</c>, <c>program_id</c>, <c>external_user_id</c> (null on unlink), <c>linked_at</c> and <c>livemode</c>.</summary>
public sealed record CreatorUserLink : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorUserLink(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The <c>partner_id</c> field.</summary>
    public string? PartnerId => Str("partner_id");

    /// <summary>The <c>program_id</c> field.</summary>
    public string? ProgramId => Str("program_id");

    /// <summary>The <c>linked</c> field.</summary>
    public bool? Linked => Bool("linked");

    /// <summary>Your own user ID, or null when unlinked.</summary>
    public string? ExternalUserId => Str("external_user_id");

    /// <summary><c>per_…</c>, or null.</summary>
    public string? PersonId => Str("person_id");

    /// <summary>The <c>linked_at</c> field.</summary>
    public DateTimeOffset? LinkedAt => Time("linked_at");

    /// <summary>The <c>linked_by</c> field.</summary>
    public string? LinkedBy => Str("linked_by");

    /// <summary>The <c>livemode</c> field.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>An adjustment note on a creator's statement (<c>object</c> <c>partner_statement_adjustment</c>). The amount is shown only: nothing is collected or paid.</summary>
public sealed record CreatorStatementAdjustment : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorStatementAdjustment(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>psa_…</c></summary>
    public string? Id => Str("id");

    /// <summary>The <c>program_id</c> field.</summary>
    public string? ProgramId => Str("program_id");

    /// <summary>The <c>partner_id</c> field.</summary>
    public string? PartnerId => Str("partner_id");

    /// <summary><c>YYYY-MM</c></summary>
    public string? Month => Str("month");

    /// <summary>The <c>text</c> field.</summary>
    public string? Text => Str("text");

    /// <summary>Signed, minor units; null when not given.</summary>
    public long? AmountMinor => Long("amount_minor");

    /// <summary>The <c>currency</c> field.</summary>
    public string? Currency => Str("currency");

    /// <summary>The <c>created_at</c> field.</summary>
    public DateTimeOffset? CreatedAt => Time("created_at");

    /// <summary>Who added the note (in a list).</summary>
    public string? CreatedBy => Str("created_by");

    /// <summary>The <c>livemode</c> field.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>The creator's contact details in a reward event, sent only when no user of your app is linked, so your server can match the creator itself.</summary>
public sealed record CreatorContact : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorContact(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The <c>id</c> field.</summary>
    public string? Id => Str("id");

    /// <summary>The <c>code</c> field.</summary>
    public string? Code => Str("code");

    /// <summary>The <c>display_name</c> field.</summary>
    public string? DisplayName => Str("display_name");

    /// <summary>The <c>email</c> field.</summary>
    public string? Email => Str("email");
}

/// <summary>What the creator's customer did to earn the reward, or the milestone behind a milestone reward.</summary>
public sealed record CreatorAction : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorAction(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>order</c>, <c>goal</c>, <c>install</c> or <c>milestone</c>.</summary>
    public string? Kind => Str("kind");

    /// <summary>The <c>order_id</c> field.</summary>
    public string? OrderId => Str("order_id");

    /// <summary>The <c>amount_minor</c> field.</summary>
    public long? AmountMinor => Long("amount_minor");

    /// <summary>The <c>goal_key</c> field.</summary>
    public string? GoalKey => Str("goal_key");

    /// <summary>The <c>goal_event_id</c> field.</summary>
    public string? GoalEventId => Str("goal_event_id");

    /// <summary>The <c>install_id</c> field.</summary>
    public string? InstallId => Str("install_id");

    /// <summary>The <c>milestone_id</c> field.</summary>
    public string? MilestoneId => Str("milestone_id");
}

/// <summary>The result of Clikgate's own checks, which always run first.</summary>
public sealed record CreatorChecks : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorChecks(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>passed</c> or <c>flagged</c>.</summary>
    public string? Result => Str("result");

    /// <summary>The <c>category</c> field.</summary>
    public string? Category => Str("category");
}

/// <summary>The <c>data.object</c> of a <c>partner_reward.*</c> event (<c>object</c> <c>partner_reward</c>): a reward to give or that changed. Store <c>idempotency_key</c> and give the reward once. The earlier <c>partner_reward.*</c> events carry the gift fields and <c>reward_batch_id</c>; every field is optional.</summary>
public sealed record CreatorReward : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorReward(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The <c>earning_id</c> field.</summary>
    public string? EarningId => Str("earning_id");

    /// <summary>Give an in-app reward once per key: the same on every retry of one delivery request.</summary>
    public string? IdempotencyKey => Str("idempotency_key");

    /// <summary>The <c>program_id</c> field.</summary>
    public string? ProgramId => Str("program_id");

    /// <summary>The <c>partner_id</c> field.</summary>
    public string? PartnerId => Str("partner_id");

    /// <summary>The <c>partner_reference</c> field.</summary>
    public string? PartnerReference => Str("partner_reference");

    /// <summary><c>money</c>, <c>in_app</c>, <c>gift</c> or <c>credit</c>.</summary>
    public string? RewardType => Str("reward_type");

    /// <summary>Money only, else null.</summary>
    public long? AmountMinor => Long("amount_minor");

    /// <summary>The <c>reward_label</c> field.</summary>
    public string? RewardLabel => Str("reward_label");

    /// <summary>The <c>reward_key</c> field.</summary>
    public string? RewardKey => Str("reward_key");

    /// <summary>Null for money.</summary>
    public long? Quantity => Long("quantity");

    /// <summary>The value you entered, for your cost reports only.</summary>
    public long? ValueMinor => Long("value_minor");

    /// <summary>The <c>currency</c> field.</summary>
    public string? Currency => Str("currency");

    /// <summary>The <c>status</c> field.</summary>
    public string? Status => Str("status");

    /// <summary>The <c>trigger</c> field.</summary>
    public string? Trigger => Str("trigger");

    /// <summary>The linked user of your app, or null.</summary>
    public string? ExternalUserId => Str("external_user_id");

    /// <summary>Only when no user is linked, else null.</summary>
    public CreatorContact? Partner => Object("partner", o => new CreatorContact(o));

    /// <summary>The <c>action</c> field.</summary>
    public CreatorAction? Action => Object("action", o => new CreatorAction(o));

    /// <summary>Your customer ID when you sent one, else null.</summary>
    public string? CustomerId => Str("customer_id");

    /// <summary>The <c>checks</c> field.</summary>
    public CreatorChecks? Checks => Object("checks", o => new CreatorChecks(o));

    /// <summary>The <c>reason_code</c> field.</summary>
    public string? ReasonCode => Str("reason_code");

    /// <summary>Your own note; creators never see it.</summary>
    public string? DecisionNote => Str("decision_note");

    /// <summary>The <c>counted_at</c> field.</summary>
    public DateTimeOffset? CountedAt => Time("counted_at");

    /// <summary>The <c>hold_until</c> field.</summary>
    public DateTimeOffset? HoldUntil => Time("hold_until");

    /// <summary>The <c>decision_due_at</c> field.</summary>
    public DateTimeOffset? DecisionDueAt => Time("decision_due_at");

    /// <summary>The <c>delivery_status</c> field.</summary>
    public string? DeliveryStatus => Str("delivery_status");

    /// <summary>The <c>delivery_fail_reason</c> field.</summary>
    public string? DeliveryFailReason => Str("delivery_fail_reason");

    /// <summary>The <c>livemode</c> field.</summary>
    public bool? Livemode => Bool("livemode");

    /// <summary>The <c>gift_name</c> field.</summary>
    public string? GiftName => Str("gift_name");

    /// <summary>The <c>gift_value_minor</c> field.</summary>
    public long? GiftValueMinor => Long("gift_value_minor");

    /// <summary>The <c>goal_key</c> field.</summary>
    public string? GoalKey => Str("goal_key");

    /// <summary>The <c>goal_event_id</c> field.</summary>
    public string? GoalEventId => Str("goal_event_id");

    /// <summary>The <c>reward_batch_id</c> field.</summary>
    public string? RewardBatchId => Str("reward_batch_id");
}

/// <summary>The <c>data.object</c> of a <c>partner_earning.*</c> event: <c>partner_commission</c> on the decision events, <c>partner_earning</c> (with <c>id</c>, <c>kind</c> and <c>approved_at</c>) on <c>partner_earning.approved</c>. Every field is optional.</summary>
public sealed record CreatorCommission : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorCommission(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The <c>earning_id</c> field.</summary>
    public string? EarningId => Str("earning_id");

    /// <summary>Give an in-app reward once per key: the same on every retry of one delivery request.</summary>
    public string? IdempotencyKey => Str("idempotency_key");

    /// <summary>The <c>program_id</c> field.</summary>
    public string? ProgramId => Str("program_id");

    /// <summary>The <c>partner_id</c> field.</summary>
    public string? PartnerId => Str("partner_id");

    /// <summary>The <c>partner_reference</c> field.</summary>
    public string? PartnerReference => Str("partner_reference");

    /// <summary><c>money</c>, <c>in_app</c>, <c>gift</c> or <c>credit</c>.</summary>
    public string? RewardType => Str("reward_type");

    /// <summary>Money only, else null.</summary>
    public long? AmountMinor => Long("amount_minor");

    /// <summary>The <c>reward_label</c> field.</summary>
    public string? RewardLabel => Str("reward_label");

    /// <summary>The <c>reward_key</c> field.</summary>
    public string? RewardKey => Str("reward_key");

    /// <summary>Null for money.</summary>
    public long? Quantity => Long("quantity");

    /// <summary>The value you entered, for your cost reports only.</summary>
    public long? ValueMinor => Long("value_minor");

    /// <summary>The <c>currency</c> field.</summary>
    public string? Currency => Str("currency");

    /// <summary>The <c>status</c> field.</summary>
    public string? Status => Str("status");

    /// <summary>The <c>trigger</c> field.</summary>
    public string? Trigger => Str("trigger");

    /// <summary>The linked user of your app, or null.</summary>
    public string? ExternalUserId => Str("external_user_id");

    /// <summary>Only when no user is linked, else null.</summary>
    public CreatorContact? Partner => Object("partner", o => new CreatorContact(o));

    /// <summary>The <c>action</c> field.</summary>
    public CreatorAction? Action => Object("action", o => new CreatorAction(o));

    /// <summary>Your customer ID when you sent one, else null.</summary>
    public string? CustomerId => Str("customer_id");

    /// <summary>The <c>checks</c> field.</summary>
    public CreatorChecks? Checks => Object("checks", o => new CreatorChecks(o));

    /// <summary>The <c>reason_code</c> field.</summary>
    public string? ReasonCode => Str("reason_code");

    /// <summary>Your own note; creators never see it.</summary>
    public string? DecisionNote => Str("decision_note");

    /// <summary>The <c>counted_at</c> field.</summary>
    public DateTimeOffset? CountedAt => Time("counted_at");

    /// <summary>The <c>hold_until</c> field.</summary>
    public DateTimeOffset? HoldUntil => Time("hold_until");

    /// <summary>The <c>decision_due_at</c> field.</summary>
    public DateTimeOffset? DecisionDueAt => Time("decision_due_at");

    /// <summary>The <c>delivery_status</c> field.</summary>
    public string? DeliveryStatus => Str("delivery_status");

    /// <summary>The <c>delivery_fail_reason</c> field.</summary>
    public string? DeliveryFailReason => Str("delivery_fail_reason");

    /// <summary>The <c>livemode</c> field.</summary>
    public bool? Livemode => Bool("livemode");

    /// <summary>The earning ID (<c>partner_earning.approved</c>).</summary>
    public string? Id => Str("id");

    /// <summary>The <c>partner_display_name</c> field.</summary>
    public string? PartnerDisplayName => Str("partner_display_name");

    /// <summary>The <c>kind</c> field.</summary>
    public string? Kind => Str("kind");

    /// <summary>The <c>goal_key</c> field.</summary>
    public string? GoalKey => Str("goal_key");

    /// <summary>The <c>goal_event_id</c> field.</summary>
    public string? GoalEventId => Str("goal_event_id");

    /// <summary>The <c>link_id</c> field.</summary>
    public string? LinkId => Str("link_id");

    /// <summary>The <c>post_tag_id</c> field.</summary>
    public string? PostTagId => Str("post_tag_id");

    /// <summary>The <c>approved_at</c> field.</summary>
    public DateTimeOffset? ApprovedAt => Time("approved_at");
}

/// <summary>The <c>data.object</c> of a <c>partner_milestone.*</c> event (<c>object</c> <c>partner_milestone_award</c>): a creator reached a milestone once.</summary>
public sealed record CreatorMilestone : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorMilestone(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The award (<c>pma_…</c>).</summary>
    public string? Id => Str("id");

    /// <summary><c>pml_…</c></summary>
    public string? MilestoneId => Str("milestone_id");

    /// <summary>The <c>program_id</c> field.</summary>
    public string? ProgramId => Str("program_id");

    /// <summary>The <c>partner_id</c> field.</summary>
    public string? PartnerId => Str("partner_id");

    /// <summary>The <c>trigger</c> field.</summary>
    public string? Trigger => Str("trigger");

    /// <summary>Null means any goal.</summary>
    public string? GoalKey => Str("goal_key");

    /// <summary>The <c>count</c> field.</summary>
    public long? Count => Long("count");

    /// <summary>The milestone reward's earning, or null.</summary>
    public string? EarningId => Str("earning_id");

    /// <summary>The <c>reached_at</c> field.</summary>
    public DateTimeOffset? ReachedAt => Time("reached_at");

    /// <summary>The <c>livemode</c> field.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>A creator programme's decision settings (<c>object</c> <c>partner_decision_settings</c>).</summary>
public sealed record CreatorDecisionSettings : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorDecisionSettings(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The <c>program_id</c> field.</summary>
    public string? ProgramId => Str("program_id");

    /// <summary><c>manual</c>, <c>automatic</c> or <c>business</c> (Business decides).</summary>
    public string? DecisionMode => Str("decision_mode");

    /// <summary>Business decides: days to decide (1 to 90).</summary>
    public int? DecisionTimeoutDays => Int("decision_timeout_days");

    /// <summary>Without a decision in time: <c>keep_waiting</c>, <c>approve</c> or <c>reject</c>.</summary>
    public string? DecisionTimeoutAction => Str("decision_timeout_action");

    /// <summary>Hours before an unconfirmed in-app reward shows as overdue (1 to 720).</summary>
    public int? DeliveryOverdueHours => Int("delivery_overdue_hours");

    /// <summary>When the decision mode or timeout action last changed (null: never); a change applies only to earnings whose hold ends after it.</summary>
    public DateTimeOffset? DecisionModeChangedAt => Time("decision_mode_changed_at");

    /// <summary>Live commissions and rewards awaiting a decision now; a change doesn't apply to them.</summary>
    public int? WaitingEarningsCount => Int("waiting_earnings_count");

    /// <summary>The <c>livemode</c> field.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>A milestone's reward beyond cash.</summary>
public sealed record CreatorMilestoneReward : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorMilestoneReward(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>in_app</c> or <c>gift</c>.</summary>
    public string? Type => Str("type");

    /// <summary>The <c>label</c> field.</summary>
    public string? Label => Str("label");

    /// <summary>In-app: your key for it.</summary>
    public string? RewardKey => Str("reward_key");

    /// <summary>The <c>quantity</c> field.</summary>
    public long? Quantity => Long("quantity");

    /// <summary>For your cost reports only.</summary>
    public long? ValueMinor => Long("value_minor");

    /// <summary><c>server</c> or <c>manual</c>.</summary>
    public string? Delivery => Str("delivery");
}

/// <summary>A milestone of a creator programme's settings (<c>object</c> <c>partner_milestone</c>): after <c>count</c> approved actions of <c>trigger</c>, money or a reward beyond cash, once per creator.</summary>
public sealed record CreatorMilestoneSetting : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorMilestoneSetting(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>pml_…</c></summary>
    public string? Id => Str("id");

    /// <summary>The <c>program_id</c> field.</summary>
    public string? ProgramId => Str("program_id");

    /// <summary><c>paid_order</c>, <c>new_paying_customer</c>, <c>goal</c> or <c>install</c>.</summary>
    public string? Trigger => Str("trigger");

    /// <summary>The <c>goal_key</c> field.</summary>
    public string? GoalKey => Str("goal_key");

    /// <summary>The <c>count</c> field.</summary>
    public long? Count => Long("count");

    /// <summary>Money, else null.</summary>
    public long? AmountMinor => Long("amount_minor");

    /// <summary>A reward beyond cash, else null.</summary>
    public CreatorMilestoneReward? Reward => Object("reward", o => new CreatorMilestoneReward(o));

    /// <summary>The <c>created_at</c> field.</summary>
    public DateTimeOffset? CreatedAt => Time("created_at");

    /// <summary>The <c>livemode</c> field.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>One page of <c>ListEarningsPageAsync</c> (<c>object: "list"</c>).</summary>
public sealed record CreatorEarningPage : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorEarningPage(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The items of this page.</summary>
    public IReadOnlyList<CreatorEarning> Data => Objects("data", o => new CreatorEarning(o));

    /// <summary>Whether another page follows.</summary>
    public bool HasMore => Bool("has_more") ?? false;

    /// <summary>The cursor of the next page (<c>starting_after</c>).</summary>
    public string? NextCursor => Str("next_cursor");
}

/// <summary>One page of <c>ListCreatorsPageAsync</c> (<c>object: "list"</c>).</summary>
public sealed record CreatorPage : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorPage(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The items of this page.</summary>
    public IReadOnlyList<Creator> Data => Objects("data", o => new Creator(o));

    /// <summary>Whether another page follows.</summary>
    public bool HasMore => Bool("has_more") ?? false;

    /// <summary>The cursor of the next page (<c>starting_after</c>).</summary>
    public string? NextCursor => Str("next_cursor");
}

/// <summary>The result of <c>ListStatementAdjustmentsAsync</c> (<c>object: "list"</c>, not paged).</summary>
public sealed record CreatorStatementAdjustmentList : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorStatementAdjustmentList(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The items.</summary>
    public IReadOnlyList<CreatorStatementAdjustment> Data => Objects("data", o => new CreatorStatementAdjustment(o));
}

/// <summary>The result of <c>GetMilestonesAsync</c> (<c>object: "list"</c>, not paged).</summary>
public sealed record CreatorMilestoneList : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CreatorMilestoneList(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The items.</summary>
    public IReadOnlyList<CreatorMilestoneSetting> Data => Objects("data", o => new CreatorMilestoneSetting(o));
}
