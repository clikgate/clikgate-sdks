using System;
using System.Collections.Generic;
using System.Text.Json.Nodes;

namespace Clikgate;

// Counts of people are null when 1 to 9 ("Fewer than 10") or hidden so that a small group can't be worked out by
// subtraction ("Hidden"); Hidden maps each such field to why (fewer_than_10 or withheld) and the *Text fields give the
// words to show.

/// <summary>A flow in the list (<c>object: "flow"</c>), with its numbers for the period.</summary>
public sealed record FlowListItem : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowListItem(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The flow (<c>flw_…</c>).</summary>
    public string? Id => Str("id");

    /// <summary>The name.</summary>
    public string? Name => Str("name");

    /// <summary><c>draft</c>, <c>waiting_for_approval</c>, <c>live</c>, <c>paused</c> or <c>archived</c>.</summary>
    public string? Status => Str("status");

    /// <summary>True when Clikgate stopped the flow.</summary>
    public bool Stopped => Bool("stopped") ?? false;

    /// <summary>How people enter (<c>manual</c>, an event, a segment, …).</summary>
    public string? TriggerType => Str("trigger_type");

    /// <summary>The live version number, or null.</summary>
    public int? LiveVersion => Int("live_version");

    /// <summary>True when the draft differs from the live version.</summary>
    public bool HasUnpublishedChanges => Bool("has_unpublished_changes") ?? false;

    /// <summary>People in the flow now; null when 1 to 9 or hidden.</summary>
    public int? PeopleInFlow => Int("people_in_flow");

    /// <summary>The words to show for <see cref="PeopleInFlow"/>.</summary>
    public string? PeopleInFlowText => Str("people_in_flow_text");

    /// <summary>Conversions in the period; null when 1 to 9 or hidden.</summary>
    public int? Conversions => Int("conversions");

    /// <summary>Confirmed revenue in the period (minor units).</summary>
    public long? ConfirmedRevenueMinor => Long("confirmed_revenue_minor");

    /// <summary>ISO 4217.</summary>
    public string? Currency => Str("currency");

    /// <summary>Last change.</summary>
    public DateTimeOffset? UpdatedAt => Time("updated_at");

    /// <summary>Field name to <c>fewer_than_10</c> or <c>withheld</c> for each null number.</summary>
    public IReadOnlyDictionary<string, string> Hidden => Texts("hidden");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>One page of flows with the period totals.</summary>
public sealed record FlowPage : WireRecord
{
    /// <summary>Wraps the page.</summary>
    public FlowPage(JsonObject? raw)
        : base(raw) => Data = Objects("data", o => new FlowListItem(o));

    /// <summary>This page's flows.</summary>
    public IReadOnlyList<FlowListItem> Data { get; }

    /// <summary>True when there are more.</summary>
    public bool HasMore => Bool("has_more") ?? false;

    /// <summary>The next page's <c>StartingAfter</c>; null on the last page.</summary>
    public string? NextCursor => Str("next_cursor");

    /// <summary>Live flows now.</summary>
    public int? LiveFlows => Int("live_flows");

    /// <summary>The plan's limit of live flows; null when agreed with you.</summary>
    public int? LiveFlowLimit => Int("live_flow_limit");

    /// <summary>True when Clikgate stopped your flows.</summary>
    public bool Stopped => Bool("stopped") ?? false;

    /// <summary>The period's first day (<c>YYYY-MM-DD</c>).</summary>
    public string? PeriodFrom => Str("period_from");

    /// <summary>The period's last day (<c>YYYY-MM-DD</c>).</summary>
    public string? PeriodTo => Str("period_to");

    /// <summary>Conversions in the period; null when 1 to 9 or hidden.</summary>
    public int? Conversions => Int("conversions");

    /// <summary>The words to show for <see cref="Conversions"/>.</summary>
    public string? ConversionsText => Str("conversions_text");

    /// <summary>Confirmed revenue in the period (minor units).</summary>
    public long? Revenue => Long("revenue");

    /// <summary>ISO 4217.</summary>
    public string? Currency => Str("currency");

    /// <summary>Field name to <c>fewer_than_10</c> or <c>withheld</c> for each null number.</summary>
    public IReadOnlyDictionary<string, string> Hidden => Texts("hidden");

    /// <inheritdoc/>
    public bool Equals(FlowPage? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}

/// <summary>A flow (<c>object: "flow"</c>): its draft and live versions, definition and approval.</summary>
public sealed record Flow : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public Flow(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The flow (<c>flw_…</c>).</summary>
    public string? Id => Str("id");

    /// <summary>The name.</summary>
    public string? Name => Str("name");

    /// <summary>The description.</summary>
    public string? Description => Str("description");

    /// <summary><c>draft</c>, <c>waiting_for_approval</c>, <c>live</c>, <c>paused</c> or <c>archived</c>.</summary>
    public string? Status => Str("status");

    /// <summary>True when Clikgate stopped the flow.</summary>
    public bool Stopped => Bool("stopped") ?? false;

    /// <summary>How people enter.</summary>
    public string? TriggerType => Str("trigger_type");

    /// <summary>The live version (<c>flv_…</c>), or null.</summary>
    public string? LiveVersionId => Str("live_version_id");

    /// <summary>The live version number, or null.</summary>
    public int? LiveVersion => Int("live_version");

    /// <summary>The draft version (<c>flv_…</c>), or null.</summary>
    public string? DraftVersionId => Str("draft_version_id");

    /// <summary>The draft version number, or null.</summary>
    public int? DraftVersion => Int("draft_version");

    /// <summary>True when the draft differs from the live version.</summary>
    public bool HasUnpublishedChanges => Bool("has_unpublished_changes") ?? false;

    /// <summary>The steps and the trigger, as the flow editor builds them.</summary>
    public JsonObject? Definition => Map("definition");

    /// <summary>Where each step sits on the editor's canvas.</summary>
    public JsonObject? Canvas => Map("canvas");

    /// <summary>People in the flow now; null when 1 to 9 or hidden.</summary>
    public int? PeopleInFlow => Int("people_in_flow");

    /// <summary>The words to show for <see cref="PeopleInFlow"/>.</summary>
    public string? PeopleInFlowText => Str("people_in_flow_text");

    /// <summary>Who asked for approval and who gave it.</summary>
    public FlowApproval? Approval => Object("approval", o => new FlowApproval(o));

    /// <summary>The template it was made from, or null.</summary>
    public string? TemplateKey => Str("template_key");

    /// <summary>Who made it.</summary>
    public string? CreatedBy => Str("created_by");

    /// <summary>When it was made.</summary>
    public DateTimeOffset? CreatedAt => Time("created_at");

    /// <summary>Last change.</summary>
    public DateTimeOffset? UpdatedAt => Time("updated_at");

    /// <summary>When it was last published.</summary>
    public DateTimeOffset? PublishedAt => Time("published_at");

    /// <summary>When it was paused.</summary>
    public DateTimeOffset? PausedAt => Time("paused_at");

    /// <summary>When it was archived.</summary>
    public DateTimeOffset? ArchivedAt => Time("archived_at");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>A flow's approval.</summary>
public sealed record FlowApproval : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowApproval(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>True when publishing needs an approval.</summary>
    public bool Required => Bool("required") ?? false;

    /// <summary>Who asked for approval.</summary>
    public string? SubmittedBy => Str("submitted_by");

    /// <summary>When.</summary>
    public DateTimeOffset? SubmittedAt => Time("submitted_at");

    /// <summary>Who approved.</summary>
    public string? ApprovedBy => Str("approved_by");

    /// <summary>When.</summary>
    public DateTimeOffset? ApprovedAt => Time("approved_at");

    /// <summary>Why it was rejected, or null.</summary>
    public string? RejectionReason => Str("rejection_reason");
}

/// <summary>The check of a flow before publishing (<c>object: "flow_check"</c>).</summary>
public sealed record FlowCheck : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowCheck(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>True when the flow can be published.</summary>
    public bool Ok => Bool("ok") ?? false;

    /// <summary>True when publishing needs an approval.</summary>
    public bool NeedsApproval => Bool("needs_approval") ?? false;

    /// <summary>Errors and warnings.</summary>
    public IReadOnlyList<FlowProblem> Problems => Objects("problems", o => new FlowProblem(o));

    /// <summary>People waiting at steps the new version removes; null when 1 to 9.</summary>
    public int? PeopleAtRemovedSteps => Int("people_at_removed_steps");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>One problem of a flow check.</summary>
public sealed record FlowProblem : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowProblem(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The problem's code.</summary>
    public string? Code => Str("code");

    /// <summary><c>error</c> or <c>warning</c>.</summary>
    public string? Severity => Str("severity");

    /// <summary>The step, or null.</summary>
    public string? StepId => Str("step_id");

    /// <summary>The step's field, or null.</summary>
    public string? Field => Str("field");

    /// <summary>The words to show.</summary>
    public string? Message => Str("message");
}

/// <summary>Every version of a flow (not paged).</summary>
public sealed record FlowVersionList : WireRecord
{
    /// <summary>Wraps the list.</summary>
    public FlowVersionList(JsonObject? raw)
        : base(raw) => Data = Objects("data", o => new FlowVersion(o));

    /// <summary>The versions.</summary>
    public IReadOnlyList<FlowVersion> Data { get; }

    /// <inheritdoc/>
    public bool Equals(FlowVersionList? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}

/// <summary>A version of a flow (<c>object: "flow_version"</c>).</summary>
public sealed record FlowVersion : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowVersion(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The version (<c>flv_…</c>).</summary>
    public string? Id => Str("id");

    /// <summary>The flow.</summary>
    public string? FlowId => Str("flow_id");

    /// <summary>The version number.</summary>
    public int? Version => Int("version");

    /// <summary><c>draft</c>, <c>waiting_for_approval</c>, <c>live</c> or <c>retired</c>.</summary>
    public string? Status => Str("status");

    /// <summary>The steps and the trigger.</summary>
    public JsonObject? Definition => Map("definition");

    /// <summary><c>stay</c> or <c>move_at_next_step</c>.</summary>
    public string? MovePolicy => Str("move_policy");

    /// <summary>The publisher's note.</summary>
    public string? Note => Str("note");

    /// <summary>People on this version; null when 1 to 9.</summary>
    public int? PeopleOnVersion => Int("people_on_version");

    /// <summary>Who made it.</summary>
    public string? CreatedBy => Str("created_by");

    /// <summary>When.</summary>
    public DateTimeOffset? CreatedAt => Time("created_at");

    /// <summary>Who published it.</summary>
    public string? PublishedBy => Str("published_by");

    /// <summary>When.</summary>
    public DateTimeOffset? PublishedAt => Time("published_at");

    /// <summary>Who approved it.</summary>
    public string? ApprovedBy => Str("approved_by");

    /// <summary>When a newer version replaced it.</summary>
    public DateTimeOffset? RetiredAt => Time("retired_at");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>The answer to adding or removing people (<c>object: "flow_people_request"</c>). Never lists customer IDs.</summary>
public sealed record FlowPeopleResult : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowPeopleResult(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The people asked for.</summary>
    public int? Accepted => Int("accepted");

    /// <summary>Customer IDs Clikgate doesn't know (never listed back).</summary>
    public int? Unknown => Int("unknown");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>A flow's results for a period (<c>object: "flow_results"</c>).</summary>
public sealed record FlowResults : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowResults(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The flow.</summary>
    public string? FlowId => Str("flow_id");

    /// <summary>The version, or null for every version.</summary>
    public string? VersionId => Str("version_id");

    /// <summary>The period's first day.</summary>
    public string? DateFrom => Str("date_from");

    /// <summary>The period's last day.</summary>
    public string? DateTo => Str("date_to");

    /// <summary>The organisation's time zone.</summary>
    public string? Timezone => Str("timezone");

    /// <summary>The totals.</summary>
    public FlowTotals? Totals => Object("totals", o => new FlowTotals(o));

    /// <summary>Why people left.</summary>
    public IReadOnlyList<ReasonCount> EndedByReason => Objects("ended_by_reason", o => new ReasonCount(o));

    /// <summary>Why people didn't enter.</summary>
    public IReadOnlyList<ReasonCount> NotEnteredByReason => Objects("not_entered_by_reason", o => new ReasonCount(o));

    /// <summary>Day by day.</summary>
    public IReadOnlyList<TrendPoint> Trend => Objects("trend", o => new TrendPoint(o));

    /// <summary>The flow against its control group.</summary>
    public FlowLift? Lift => Object("lift", o => new FlowLift(o));

    /// <summary>How conversions are credited, in words.</summary>
    public string? CreditNote => Str("credit_note");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>A flow's totals for the period.</summary>
public sealed record FlowTotals : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowTotals(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>People who entered.</summary>
    public int? Entered => Int("entered");

    /// <summary>People in the flow now.</summary>
    public int? ActiveNow => Int("active_now");

    /// <summary>People who reached the end.</summary>
    public int? Completed => Int("completed");

    /// <summary>People who reached the goal.</summary>
    public int? ReachedGoal => Int("reached_goal");

    /// <summary>People who left early.</summary>
    public int? LeftEarly => Int("left_early");

    /// <summary>People held back as the control group.</summary>
    public int? Control => Int("control");

    /// <summary>People who converted.</summary>
    public int? Converted => Int("converted");

    /// <summary>People who paid for the first time.</summary>
    public int? NewPayingCustomers => Int("new_paying_customers");

    /// <summary>Confirmed revenue (minor units).</summary>
    public long? ConfirmedRevenueMinor => Long("confirmed_revenue_minor");

    /// <summary>ISO 4217.</summary>
    public string? Currency => Str("currency");

    /// <summary>Converted divided by entered, 0 to 1; null when made from a hidden count.</summary>
    public double? ConversionRate => Double("conversion_rate");

    /// <summary>People skipped by the flow's limits.</summary>
    public int? SkippedByLimit => Int("skipped_by_limit");

    /// <summary>Field name to <c>fewer_than_10</c> or <c>withheld</c> for each null number.</summary>
    public IReadOnlyDictionary<string, string> Hidden => Texts("hidden");
}

/// <summary>A count of people by reason.</summary>
public sealed record ReasonCount : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public ReasonCount(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The reason.</summary>
    public string? Reason => Str("reason");

    /// <summary>People; null when 1 to 9 or hidden.</summary>
    public int? Count => Int("count");

    /// <summary>The words to show.</summary>
    public string? Text => Str("text");

    /// <summary>Field name to <c>fewer_than_10</c> or <c>withheld</c> for each null number.</summary>
    public IReadOnlyDictionary<string, string> Hidden => Texts("hidden");
}

/// <summary>One day of a flow's results.</summary>
public sealed record TrendPoint : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public TrendPoint(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The day (<c>YYYY-MM-DD</c>).</summary>
    public string? Day => Str("day");

    /// <summary>People who entered.</summary>
    public int? Entered => Int("entered");

    /// <summary>People who converted.</summary>
    public int? Converted => Int("converted");

    /// <summary>Confirmed revenue (minor units).</summary>
    public long? ConfirmedRevenueMinor => Long("confirmed_revenue_minor");

    /// <summary>Field name to <c>fewer_than_10</c> or <c>withheld</c> for each null number.</summary>
    public IReadOnlyDictionary<string, string> Hidden => Texts("hidden");
}

/// <summary>A flow against its control group.</summary>
public sealed record FlowLift : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowLift(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>False when the flow has no control group.</summary>
    public bool Available => Bool("available") ?? false;

    /// <summary>People in the flow.</summary>
    public int? FlowPeople => Int("flow_people");

    /// <summary>People in the control group.</summary>
    public int? ControlPeople => Int("control_people");

    /// <summary>The flow's conversion rate, 0 to 1.</summary>
    public double? FlowRate => Double("flow_rate");

    /// <summary>The control group's conversion rate, 0 to 1.</summary>
    public double? ControlRate => Double("control_rate");

    /// <summary>Conversions the flow added.</summary>
    public double? ExtraConversions => Double("extra_conversions");

    /// <summary>Revenue the flow added (minor units).</summary>
    public long? ExtraRevenueMinor => Long("extra_revenue_minor");

    /// <summary><c>clear_difference</c>, <c>not_clear_yet</c>, <c>not_enough_people</c> or <c>fewer_than_10</c>.</summary>
    public string? Verdict => Str("verdict");

    /// <summary>Field name to <c>fewer_than_10</c> or <c>withheld</c> for each null number.</summary>
    public IReadOnlyDictionary<string, string> Hidden => Texts("hidden");
}

/// <summary>The flow map: each step's numbers and the arrows between them (<c>object: "flow_performance"</c>).</summary>
public sealed record FlowPerformance : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowPerformance(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The flow.</summary>
    public string? FlowId => Str("flow_id");

    /// <summary>The version, or null.</summary>
    public string? VersionId => Str("version_id");

    /// <summary>The period's first day.</summary>
    public string? DateFrom => Str("date_from");

    /// <summary>The period's last day.</summary>
    public string? DateTo => Str("date_to");

    /// <summary>The steps.</summary>
    public IReadOnlyList<StepPerformance> Steps => Objects("steps", o => new StepPerformance(o));

    /// <summary>The arrows.</summary>
    public IReadOnlyList<ArrowPerformance> Arrows => Objects("arrows", o => new ArrowPerformance(o));

    /// <summary>The step that loses the most people, or null.</summary>
    public string? BiggestDropStepId => Str("biggest_drop_step_id");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>One step on the flow map.</summary>
public sealed record StepPerformance : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public StepPerformance(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The step.</summary>
    public string? StepId => Str("step_id");

    /// <summary>The step's type (<c>wait</c>, <c>message</c>, <c>split</c>, …).</summary>
    public string? StepType => Str("step_type");

    /// <summary>The step's name.</summary>
    public string? Name => Str("name");

    /// <summary>People who reached it.</summary>
    public int? Reached => Int("reached");

    /// <summary>People who moved on.</summary>
    public int? MovedOn => Int("moved_on");

    /// <summary>People who left here.</summary>
    public int? Left => Int("left");

    /// <summary>People who converted after it.</summary>
    public int? Converted => Int("converted");

    /// <summary>People waiting here now.</summary>
    public int? WaitingNow => Int("waiting_now");

    /// <summary>People late here.</summary>
    public int? Late => Int("late");

    /// <summary>What happened at the step.</summary>
    public IReadOnlyList<StepOutcomeCount> Outcomes => Objects("outcomes", o => new StepOutcomeCount(o));

    /// <summary>Median minutes to the next step.</summary>
    public double? MedianMinutesToNext => Double("median_minutes_to_next");

    /// <summary>Messages shown.</summary>
    public int? Shown => Int("shown");

    /// <summary>Messages tapped.</summary>
    public int? Tapped => Int("tapped");

    /// <summary>False when the step is no longer in the present version.</summary>
    public bool InPresentVersion => Bool("in_present_version") ?? false;

    /// <summary>Field name to <c>fewer_than_10</c> or <c>withheld</c> for each null number.</summary>
    public IReadOnlyDictionary<string, string> Hidden => Texts("hidden");
}

/// <summary>A count of one outcome at a step.</summary>
public sealed record StepOutcomeCount : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public StepOutcomeCount(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The outcome.</summary>
    public string? Outcome => Str("outcome");

    /// <summary>The reason, or null.</summary>
    public string? Reason => Str("reason");

    /// <summary>People; null when 1 to 9 or hidden.</summary>
    public int? Count => Int("count");

    /// <summary>The words to show.</summary>
    public string? Text => Str("text");

    /// <summary>Field name to <c>fewer_than_10</c> or <c>withheld</c> for each null number.</summary>
    public IReadOnlyDictionary<string, string> Hidden => Texts("hidden");
}

/// <summary>One arrow on the flow map.</summary>
public sealed record ArrowPerformance : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public ArrowPerformance(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>From this step.</summary>
    public string? FromStepId => Str("from_step_id");

    /// <summary>The path out of the step (for splits), or null.</summary>
    public string? Path => Str("path");

    /// <summary>To this step.</summary>
    public string? ToStepId => Str("to_step_id");

    /// <summary>People; null when 1 to 9 or hidden.</summary>
    public int? People => Int("people");

    /// <summary>The words to show.</summary>
    public string? Text => Str("text");

    /// <summary>Field name to <c>fewer_than_10</c> or <c>withheld</c> for each null number.</summary>
    public IReadOnlyDictionary<string, string> Hidden => Texts("hidden");
}

/// <summary>A flow's A/B tests (<c>object: "flow_ab_results"</c>).</summary>
public sealed record FlowAbTests : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowAbTests(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The flow.</summary>
    public string? FlowId => Str("flow_id");

    /// <summary>The period's first day.</summary>
    public string? DateFrom => Str("date_from");

    /// <summary>The period's last day.</summary>
    public string? DateTo => Str("date_to");

    /// <summary>One per split or variants step.</summary>
    public IReadOnlyList<AbTestResult> Tests => Objects("tests", o => new AbTestResult(o));

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>The result of one A/B test step.</summary>
public sealed record AbTestResult : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public AbTestResult(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The step.</summary>
    public string? StepId => Str("step_id");

    /// <summary><c>split</c> or <c>variants</c>.</summary>
    public string? Kind => Str("kind");

    /// <summary>What counts as a conversion.</summary>
    public string? Measure => Str("measure");

    /// <summary>Days after entering that a conversion counts.</summary>
    public int? WindowDays => Int("window_days");

    /// <summary>People needed per path before a verdict.</summary>
    public int? MinPeople => Int("min_people");

    /// <summary>Days needed before a verdict.</summary>
    public int? MinDays => Int("min_days");

    /// <summary>Days running so far.</summary>
    public int? DaysRunning => Int("days_running");

    /// <summary><c>clear_difference</c>, <c>not_clear_yet</c>, <c>not_enough_people</c> or <c>fewer_than_10</c>.</summary>
    public string? Verdict => Str("verdict");

    /// <summary>The path in the lead, or null.</summary>
    public string? LeaderKey => Str("leader_key");

    /// <summary>True when the winner is picked by itself.</summary>
    public bool AutoWinner => Bool("auto_winner") ?? false;

    /// <summary>The picked winner, or null.</summary>
    public string? WinnerKey => Str("winner_key");

    /// <summary>The paths.</summary>
    public IReadOnlyList<AbPathResult> Paths => Objects("paths", o => new AbPathResult(o));
}

/// <summary>One path of an A/B test.</summary>
public sealed record AbPathResult : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public AbPathResult(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The path.</summary>
    public string? Key => Str("key");

    /// <summary>The path's name.</summary>
    public string? Name => Str("name");

    /// <summary>True for the control path.</summary>
    public bool Control => Bool("control") ?? false;

    /// <summary>The share of people sent down the path (0 to 100).</summary>
    public double? Percent => Double("percent");

    /// <summary>People; null when 1 to 9 or hidden.</summary>
    public int? People => Int("people");

    /// <summary>The words to show for <see cref="People"/>.</summary>
    public string? PeopleText => Str("people_text");

    /// <summary>Conversions; null when 1 to 9 or hidden.</summary>
    public int? Conversions => Int("conversions");

    /// <summary>Conversion rate, 0 to 1.</summary>
    public double? Rate => Double("rate");

    /// <summary>Confirmed revenue (minor units).</summary>
    public long? ConfirmedRevenueMinor => Long("confirmed_revenue_minor");

    /// <summary>ISO 4217.</summary>
    public string? Currency => Str("currency");

    /// <summary>The rate's difference against the control path.</summary>
    public double? DifferenceVsControl => Double("difference_vs_control");

    /// <summary>The p-value against the control path.</summary>
    public double? PValue => Double("p_value");

    /// <summary>Other counts by name.</summary>
    public JsonObject? Secondary => Map("secondary");

    /// <summary>Field name to <c>fewer_than_10</c> or <c>withheld</c> for each null number.</summary>
    public IReadOnlyDictionary<string, string> Hidden => Texts("hidden");
}

/// <summary>An A/B test's paths by category (<c>object: "ab_breakdown"</c>).</summary>
public sealed record AbTestBreakdown : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public AbTestBreakdown(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The flow.</summary>
    public string? FlowId => Str("flow_id");

    /// <summary>The step.</summary>
    public string? StepId => Str("step_id");

    /// <summary>The category.</summary>
    public string? Category => Str("category");

    /// <summary>One per value of the category.</summary>
    public IReadOnlyList<AbCategoryRow> Rows => Objects("rows", o => new AbCategoryRow(o));

    /// <summary>A note to show, or null.</summary>
    public string? Note => Str("note");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>One value of an A/B breakdown.</summary>
public sealed record AbCategoryRow : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public AbCategoryRow(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The value.</summary>
    public string? Value => Str("value");

    /// <summary>The words to show.</summary>
    public string? Label => Str("label");

    /// <summary>The verdict for this value.</summary>
    public string? Verdict => Str("verdict");

    /// <summary>The paths.</summary>
    public IReadOnlyList<AbCategoryPath> Paths => Objects("paths", o => new AbCategoryPath(o));
}

/// <summary>One path in one value of an A/B breakdown.</summary>
public sealed record AbCategoryPath : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public AbCategoryPath(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The path.</summary>
    public string? Key => Str("key");

    /// <summary>People; null when 1 to 9 or hidden.</summary>
    public int? People => Int("people");

    /// <summary>The words to show for <see cref="People"/>.</summary>
    public string? PeopleText => Str("people_text");

    /// <summary>Conversions; null when 1 to 9 or hidden.</summary>
    public int? Conversions => Int("conversions");

    /// <summary>Conversion rate, 0 to 1.</summary>
    public double? Rate => Double("rate");

    /// <summary>Confirmed revenue (minor units).</summary>
    public long? ConfirmedRevenueMinor => Long("confirmed_revenue_minor");

    /// <summary>ISO 4217.</summary>
    public string? Currency => Str("currency");

    /// <summary>Field name to <c>fewer_than_10</c> or <c>withheld</c> for each null number.</summary>
    public IReadOnlyDictionary<string, string> Hidden => Texts("hidden");
}

/// <summary>A flow's results by category (<c>object: "flow_breakdown"</c>).</summary>
public sealed record FlowBreakdown : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowBreakdown(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The flow.</summary>
    public string? FlowId => Str("flow_id");

    /// <summary>The category.</summary>
    public string? Category => Str("category");

    /// <summary>The period's first day.</summary>
    public string? DateFrom => Str("date_from");

    /// <summary>The period's last day.</summary>
    public string? DateTo => Str("date_to");

    /// <summary>One per value of the category.</summary>
    public IReadOnlyList<BreakdownRow> Rows => Objects("rows", o => new BreakdownRow(o));

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>One value of a flow breakdown.</summary>
public sealed record BreakdownRow : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public BreakdownRow(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The value.</summary>
    public string? Value => Str("value");

    /// <summary>The words to show.</summary>
    public string? Label => Str("label");

    /// <summary>People who entered.</summary>
    public int? Entered => Int("entered");

    /// <summary>People who converted.</summary>
    public int? Converted => Int("converted");

    /// <summary>Conversion rate, 0 to 1.</summary>
    public double? Rate => Double("rate");

    /// <summary>Confirmed revenue (minor units).</summary>
    public long? ConfirmedRevenueMinor => Long("confirmed_revenue_minor");

    /// <summary>ISO 4217.</summary>
    public string? Currency => Str("currency");

    /// <summary>Field name to <c>fewer_than_10</c> or <c>withheld</c> for each null number.</summary>
    public IReadOnlyDictionary<string, string> Hidden => Texts("hidden");
}

/// <summary>
/// A website message (<c>object: "website_message"</c>, <c>iam_…</c>): a bar, pop-up, corner or inline message the web
/// script shows on your website. <c>Content</c>, <c>Trigger</c>, <c>Audience</c>, <c>Schedule</c>, <c>Limits</c> and
/// <c>Experiment</c> are maps as sent.
/// </summary>
public sealed record WebsiteMessage : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public WebsiteMessage(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The message (<c>iam_…</c>).</summary>
    public string? Id => Str("id");

    /// <summary>The name.</summary>
    public string? Name => Str("name");

    /// <summary>The channel (<c>web</c>).</summary>
    public string? Channel => Str("channel");

    /// <summary><c>draft</c>, <c>waiting_for_approval</c>, <c>scheduled</c>, <c>live</c>, <c>paused</c>, <c>ended</c> or <c>archived</c>.</summary>
    public string? Status => Str("status");

    /// <summary><c>top_bar</c>, <c>bottom_bar</c>, <c>popup</c>, <c>corner</c>, <c>inline</c> or <c>inline_carousel</c>.</summary>
    public string? Format => Str("format");

    /// <summary>The place on the page for inline formats.</summary>
    public string? PlaceKey => Str("place_key");

    /// <summary>The layout.</summary>
    public JsonObject? Content => Map("content");

    /// <summary>Translations by language.</summary>
    public JsonObject? Translations => Map("translations");

    /// <summary>The default language.</summary>
    public string? DefaultLanguage => Str("default_language");

    /// <summary>Words used when a placeholder has no value.</summary>
    public JsonObject? PlaceholderFallbacks => Map("placeholder_fallbacks");

    /// <summary>When it shows.</summary>
    public JsonObject? Trigger => Map("trigger");

    /// <summary>Who sees it.</summary>
    public JsonObject? Audience => Map("audience");

    /// <summary>When it runs.</summary>
    public JsonObject? Schedule => Map("schedule");

    /// <summary>How often it shows.</summary>
    public JsonObject? Limits => Map("limits");

    /// <summary>The A/B test.</summary>
    public JsonObject? Experiment => Map("experiment");

    /// <summary>True when it also shows on checkout pages.</summary>
    public bool ShowOnCheckout => Bool("show_on_checkout") ?? false;

    /// <summary>The domains it shows on.</summary>
    public IReadOnlyList<string> Domains => Strings("domains");

    /// <summary>True when it is aimed at known people.</summary>
    public bool PersonAimed => Bool("person_aimed") ?? false;

    /// <summary>The flows that use it.</summary>
    public IReadOnlyList<JsonObject> UsedInFlows => Maps("used_in_flows");

    /// <summary>True when the "powered by" mark shows.</summary>
    public bool PoweredByMark => Bool("powered_by_mark") ?? false;

    /// <summary>The blocks the web script needs.</summary>
    public IReadOnlyList<string> NeedsBlocks => Strings("needs_blocks");

    /// <summary>The message signing state.</summary>
    public JsonObject? Signing => Map("signing");

    /// <summary>The template it was made from.</summary>
    public string? TemplateId => Str("template_id");

    /// <summary>The version number.</summary>
    public int? Version => Int("version");

    /// <summary>True when the draft differs from the live version.</summary>
    public bool HasUnpublishedChanges => Bool("has_unpublished_changes") ?? false;

    /// <summary>Who asked for approval.</summary>
    public string? SubmittedBy => Str("submitted_by");

    /// <summary>When.</summary>
    public DateTimeOffset? SubmittedAt => Time("submitted_at");

    /// <summary>Who approved.</summary>
    public string? ApprovedBy => Str("approved_by");

    /// <summary>When.</summary>
    public DateTimeOffset? ApprovedAt => Time("approved_at");

    /// <summary>Why it was rejected, or null.</summary>
    public string? RejectionReason => Str("rejection_reason");

    /// <summary>When it was published.</summary>
    public DateTimeOffset? PublishedAt => Time("published_at");

    /// <summary>When it was paused.</summary>
    public DateTimeOffset? PausedAt => Time("paused_at");

    /// <summary>When it ended.</summary>
    public DateTimeOffset? EndedAt => Time("ended_at");

    /// <summary>When it was archived.</summary>
    public DateTimeOffset? ArchivedAt => Time("archived_at");

    /// <summary>Who made it.</summary>
    public string? CreatedBy => Str("created_by");

    /// <summary>When it was made.</summary>
    public DateTimeOffset? CreatedAt => Time("created_at");

    /// <summary>Last change.</summary>
    public DateTimeOffset? UpdatedAt => Time("updated_at");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>One page of website messages.</summary>
public sealed record WebsiteMessagePage : WireRecord
{
    /// <summary>Wraps the page.</summary>
    public WebsiteMessagePage(JsonObject? raw)
        : base(raw) => Data = Objects("data", o => new WebsiteMessage(o));

    /// <summary>This page's messages.</summary>
    public IReadOnlyList<WebsiteMessage> Data { get; }

    /// <summary>True when there are more.</summary>
    public bool HasMore => Bool("has_more") ?? false;

    /// <summary>The next page's <c>StartingAfter</c>; null on the last page.</summary>
    public string? NextCursor => Str("next_cursor");

    /// <summary>Live website messages now.</summary>
    public int? LiveMessages => Int("live_messages");

    /// <summary>The plan's limit of live messages; null when there is none.</summary>
    public int? LiveMessageLimit => Int("live_message_limit");

    /// <inheritdoc/>
    public bool Equals(WebsiteMessagePage? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}

/// <summary>A website message's published versions (<c>object: "list"</c>, not paged).</summary>
public sealed record WebsiteMessageVersionList : WireRecord
{
    /// <summary>Wraps the list.</summary>
    public WebsiteMessageVersionList(JsonObject? raw)
        : base(raw) => Data = Objects("data", o => new WebsiteMessageVersion(o));

    /// <summary>The versions.</summary>
    public IReadOnlyList<WebsiteMessageVersion> Data { get; }

    /// <inheritdoc/>
    public bool Equals(WebsiteMessageVersionList? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}

/// <summary>One published version of a website message (<c>object: "website_message_version"</c>).</summary>
public sealed record WebsiteMessageVersion : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public WebsiteMessageVersion(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The version (<c>iav_…</c>).</summary>
    public string? Id => Str("id");

    /// <summary>The website message.</summary>
    public string? MessageId => Str("message_id");

    /// <summary>The version number.</summary>
    public int? Version => Int("version");

    /// <summary>The message as it was published.</summary>
    public JsonObject? Snapshot => Map("snapshot");

    /// <summary>Who published it.</summary>
    public string? PublishedBy => Str("published_by");

    /// <summary>Who approved it, or null.</summary>
    public string? ApprovedBy => Str("approved_by");

    /// <summary>When it was published.</summary>
    public DateTimeOffset? CreatedAt => Time("created_at");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>What stands in the way of publishing a website message (<c>object: "website_message_checks"</c>).</summary>
public sealed record WebsiteMessageChecks : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public WebsiteMessageChecks(JsonObject? raw)
        : base(raw) => Problems = Objects("problems", o => new WebsiteMessageProblem(o));

    /// <summary>True when it can be published.</summary>
    public bool Ready => Bool("ready") ?? false;

    /// <summary>True when publishing needs an approval.</summary>
    public bool ApprovalRequired => Bool("approval_required") ?? false;

    /// <summary>The problems; errors block publishing, warnings don't.</summary>
    public IReadOnlyList<WebsiteMessageProblem> Problems { get; }

    /// <summary>The translations' state.</summary>
    public string? LanguageSummary => Str("language_summary");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");

    /// <inheritdoc/>
    public bool Equals(WebsiteMessageChecks? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}

/// <summary>One problem found by <see cref="WebsiteMessages.ChecksAsync"/>.</summary>
public sealed record WebsiteMessageProblem : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public WebsiteMessageProblem(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>Where the problem is (for example <c>content.en.headline</c>).</summary>
    public string? Path => Str("path");

    /// <summary>The problem's code.</summary>
    public string? Code => Str("code");

    /// <summary>The words to show.</summary>
    public string? Message => Str("message");

    /// <summary><c>error</c> (blocks publishing) or <c>warning</c>.</summary>
    public string? Severity => Str("severity");
}

/// <summary>A website message's results (<c>object: "website_message_results"</c>).</summary>
public sealed record WebsiteMessageResults : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public WebsiteMessageResults(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The message.</summary>
    public string? MessageId => Str("message_id");

    /// <summary>The period's first day.</summary>
    public string? DateFrom => Str("date_from");

    /// <summary>The period's last day.</summary>
    public string? DateTo => Str("date_to");

    /// <summary>The totals.</summary>
    public WebsiteResultTotals? Totals => Object("totals", o => new WebsiteResultTotals(o));

    /// <summary>By variant.</summary>
    public IReadOnlyList<WebsiteResultRow> Variants => Objects("variants", o => new WebsiteResultRow(o));

    /// <summary>By page.</summary>
    public IReadOnlyList<WebsiteResultRow> Pages => Objects("pages", o => new WebsiteResultRow(o));

    /// <summary>The A/B verdict, or null.</summary>
    public string? Verdict => Str("verdict");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>A website message's totals. Counts of people are null when 1 to 9 or hidden.</summary>
public sealed record WebsiteResultTotals : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public WebsiteResultTotals(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>Times shown.</summary>
    public int? Views => Int("views");

    /// <summary>People who saw it.</summary>
    public int? People => Int("people");

    /// <summary>Times closed.</summary>
    public int? Closes => Int("closes");

    /// <summary>Clicks.</summary>
    public int? Clicks => Int("clicks");

    /// <summary>Clicks divided by views, 0 to 1.</summary>
    public double? ClickRate => Double("click_rate");

    /// <summary>Answers to question blocks.</summary>
    public int? Answers => Int("answers");

    /// <summary>Answers from people Clikgate doesn't know.</summary>
    public int? AnonymousAnswers => Int("anonymous_answers");

    /// <summary>Reveals.</summary>
    public int? Reveals => Int("reveals");

    /// <summary>Goals reached after it.</summary>
    public int? Goals => Int("goals");

    /// <summary>People who paid for the first time.</summary>
    public int? NewPayingCustomers => Int("new_paying_customers");

    /// <summary>Confirmed revenue (minor units).</summary>
    public long? ConfirmedRevenueMinor => Long("confirmed_revenue_minor");

    /// <summary>ISO 4217.</summary>
    public string? Currency => Str("currency");

    /// <summary>Visits not tracked (no consent).</summary>
    public int? NotTrackedVisits => Int("not_tracked_visits");
}

/// <summary>A website message's results for one variant or page.</summary>
public sealed record WebsiteResultRow : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public WebsiteResultRow(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The variant or the page.</summary>
    public string? Key => Str("key");

    /// <summary>Times shown.</summary>
    public int? Views => Int("views");

    /// <summary>People who saw it.</summary>
    public int? People => Int("people");

    /// <summary>Clicks.</summary>
    public int? Clicks => Int("clicks");

    /// <summary>Clicks divided by views, 0 to 1.</summary>
    public double? ClickRate => Double("click_rate");

    /// <summary>Goals reached after it.</summary>
    public int? Goals => Int("goals");

    /// <summary>People who paid for the first time.</summary>
    public int? NewPayingCustomers => Int("new_paying_customers");

    /// <summary>Confirmed revenue (minor units).</summary>
    public long? ConfirmedRevenueMinor => Long("confirmed_revenue_minor");
}

/// <summary>A website message's A/B test by category (<c>object: "website_message_ab_breakdown"</c>).</summary>
public sealed record WebsiteMessageAbBreakdown : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public WebsiteMessageAbBreakdown(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The message.</summary>
    public string? MessageId => Str("message_id");

    /// <summary>The category.</summary>
    public string? Category => Str("category");

    /// <summary>ISO 4217.</summary>
    public string? Currency => Str("currency");

    /// <summary>One per value of the category.</summary>
    public IReadOnlyList<WebsiteBreakdownRow> Rows => Objects("rows", o => new WebsiteBreakdownRow(o));

    /// <summary>A note to show, or null.</summary>
    public string? Note => Str("note");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>One value of a website message's A/B breakdown.</summary>
public sealed record WebsiteBreakdownRow : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public WebsiteBreakdownRow(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The value.</summary>
    public string? Value => Str("value");

    /// <summary>The words to show.</summary>
    public string? Label => Str("label");

    /// <summary>The verdict for this value.</summary>
    public string? Verdict => Str("verdict");

    /// <summary>The variants.</summary>
    public IReadOnlyList<WebsiteBreakdownPath> Paths => Objects("paths", o => new WebsiteBreakdownPath(o));
}

/// <summary>One variant in one value of a website message's A/B breakdown.</summary>
public sealed record WebsiteBreakdownPath : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public WebsiteBreakdownPath(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The variant.</summary>
    public string? Key => Str("key");

    /// <summary>People; null when 1 to 9 or hidden.</summary>
    public int? People => Int("people");

    /// <summary>The words to show for <see cref="People"/>.</summary>
    public string? PeopleText => Str("people_text");

    /// <summary>Conversions; null when 1 to 9 or hidden.</summary>
    public int? Conversions => Int("conversions");

    /// <summary>Conversion rate, 0 to 1.</summary>
    public double? Rate => Double("rate");

    /// <summary>Confirmed revenue (minor units).</summary>
    public long? ConfirmedRevenueMinor => Long("confirmed_revenue_minor");
}

/// <summary>A list of discount codes a flow step gives out, each once (<c>object: "discount_code_list"</c>).</summary>
public sealed record DiscountCodeList : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public DiscountCodeList(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The list (<c>dcl_…</c>).</summary>
    public string? Id => Str("id");

    /// <summary>The name.</summary>
    public string? Name => Str("name");

    /// <summary>Codes in the list.</summary>
    public int? Total => Int("total");

    /// <summary>Codes not given out yet.</summary>
    public int? Available => Int("available");

    /// <summary>Codes given out.</summary>
    public int? Assigned => Int("assigned");

    /// <summary>The alert fires when fewer codes than this are left.</summary>
    public int? LowCodesAlert => Int("low_codes_alert");

    /// <summary><c>active</c>, <c>low</c> or <c>empty</c>.</summary>
    public string? Status => Str("status");

    /// <summary>When it was made.</summary>
    public DateTimeOffset? CreatedAt => Time("created_at");

    /// <summary>Last change.</summary>
    public DateTimeOffset? UpdatedAt => Time("updated_at");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>Every discount code list (not paged).</summary>
public sealed record DiscountCodeListList : WireRecord
{
    /// <summary>Wraps the list.</summary>
    public DiscountCodeListList(JsonObject? raw)
        : base(raw) => Data = Objects("data", o => new DiscountCodeList(o));

    /// <summary>The lists.</summary>
    public IReadOnlyList<DiscountCodeList> Data { get; }

    /// <inheritdoc/>
    public bool Equals(DiscountCodeListList? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}

/// <summary>The answer to adding codes (<c>object: "discount_code_upload"</c>). Gives row numbers, never codes.</summary>
public sealed record DiscountCodeUpload : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public DiscountCodeUpload(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>Codes added.</summary>
    public int? Added => Int("added");

    /// <summary>Duplicates skipped.</summary>
    public int? Duplicates => Int("duplicates");

    /// <summary>Codes refused.</summary>
    public int? Refused => Int("refused");

    /// <summary>Refused codes by reason (<c>looks_personal</c>, …).</summary>
    public IReadOnlyDictionary<string, long> RefusedByReason => Longs("refused_by_reason");

    /// <summary>Row numbers (from 1) of refused codes by reason.</summary>
    public JsonObject? RefusedRows => Map("refused_rows");

    /// <summary>The list after the upload.</summary>
    public DiscountCodeList? List => Object("list", o => new DiscountCodeList(o));

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>An import of existing customers and their past payments (<c>object: "customer_import"</c>).</summary>
public sealed record CustomerImport : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CustomerImport(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The import (<c>cim_…</c>).</summary>
    public string? Id => Str("id");

    /// <summary><c>csv</c>, <c>api</c> or <c>wordpress</c>.</summary>
    public string? Source => Str("source");

    /// <summary><c>queued</c>, <c>running</c>, <c>done</c>, <c>failed</c> or <c>refused</c>.</summary>
    public string? Status => Str("status");

    /// <summary>Rows sent.</summary>
    public int? TotalRows => Int("total_rows");

    /// <summary>Rows done so far.</summary>
    public int? ProcessedRows => Int("processed_rows");

    /// <summary>New customers.</summary>
    public int? CustomersAdded => Int("customers_added");

    /// <summary>Customers already known and updated.</summary>
    public int? CustomersUpdated => Int("customers_updated");

    /// <summary>Payments added.</summary>
    public int? PaymentsAdded => Int("payments_added");

    /// <summary>Rows refused.</summary>
    public int? Refused => Int("refused");

    /// <summary>Refused rows by reason.</summary>
    public IReadOnlyDictionary<string, long> RefusedByReason => Longs("refused_by_reason");

    /// <summary>Row numbers (from 1) of refused rows by reason.</summary>
    public JsonObject? RefusedRows => Map("refused_rows");

    /// <summary>Why the whole import was refused, in words, or null.</summary>
    public string? Refusal => Str("refusal");

    /// <summary>The refusal's code, or null.</summary>
    public string? RefusalCode => Str("refusal_code");

    /// <summary>When it was sent.</summary>
    public DateTimeOffset? CreatedAt => Time("created_at");

    /// <summary>When it finished, or null.</summary>
    public DateTimeOffset? FinishedAt => Time("finished_at");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>The 20 newest customer imports (not paged).</summary>
public sealed record CustomerImportList : WireRecord
{
    /// <summary>Wraps the list.</summary>
    public CustomerImportList(JsonObject? raw)
        : base(raw) => Data = Objects("data", o => new CustomerImport(o));

    /// <summary>The imports, newest first.</summary>
    public IReadOnlyList<CustomerImport> Data { get; }

    /// <inheritdoc/>
    public bool Equals(CustomerImportList? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}

/// <summary>
/// Someone entering or leaving a flow (<c>object: "flow_entry"</c>), from a <c>flow.entered</c> or <c>flow.exited</c>
/// webhook. <see cref="Control"/> is set on <c>flow.entered</c>; <see cref="ExitReason"/> and <see cref="EndedAt"/> on
/// <c>flow.exited</c>.
/// </summary>
public sealed record FlowEntry : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowEntry(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The flow.</summary>
    public string? FlowId => Str("flow_id");

    /// <summary>The version they entered.</summary>
    public string? VersionId => Str("version_id");

    /// <summary>The entry (<c>fle_…</c>).</summary>
    public string? EntryId => Str("entry_id");

    /// <summary>Your customer ID; null for people Clikgate doesn't know by customer ID, and in private mode.</summary>
    public string? CustomerId => Str("customer_id");

    /// <summary>When they entered.</summary>
    public DateTimeOffset? EnteredAt => Time("entered_at");

    /// <summary><c>trigger</c>, <c>manual</c>, <c>api</c> or <c>csv</c>.</summary>
    public string? How => Str("how");

    /// <summary>True when held back as the control group (<c>flow.entered</c>).</summary>
    public bool? Control => Bool("control");

    /// <summary>Why they left (<c>flow.exited</c>).</summary>
    public string? ExitReason => Str("exit_reason");

    /// <summary>When they left (<c>flow.exited</c>).</summary>
    public DateTimeOffset? EndedAt => Time("ended_at");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>A conversion credited to a flow (<c>object: "flow_conversion"</c>), from a <c>flow.converted</c> webhook.</summary>
public sealed record FlowConversion : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowConversion(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The flow.</summary>
    public string? FlowId => Str("flow_id");

    /// <summary>The entry (<c>fle_…</c>).</summary>
    public string? EntryId => Str("entry_id");

    /// <summary>The conversion.</summary>
    public string? ConversionId => Str("conversion_id");

    /// <summary>What counted as the conversion.</summary>
    public string? Measure => Str("measure");

    /// <summary>The amount (minor units), or null.</summary>
    public long? AmountMinor => Long("amount_minor");

    /// <summary>ISO 4217, or null.</summary>
    public string? Currency => Str("currency");

    /// <summary>When.</summary>
    public DateTimeOffset? ConvertedAt => Time("converted_at");

    /// <summary>Your customer ID, or null.</summary>
    public string? CustomerId => Str("customer_id");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>A flow step that failed for someone (<c>object: "flow_step_result"</c>), from a <c>flow.step_failed</c> webhook.</summary>
public sealed record FlowStepFailure : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowStepFailure(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The flow.</summary>
    public string? FlowId => Str("flow_id");

    /// <summary>The version.</summary>
    public string? VersionId => Str("version_id");

    /// <summary>The entry (<c>fle_…</c>).</summary>
    public string? EntryId => Str("entry_id");

    /// <summary>The step.</summary>
    public string? StepId => Str("step_id");

    /// <summary>The step's type.</summary>
    public string? StepType => Str("step_type");

    /// <summary>Why it failed.</summary>
    public string? Reason => Str("reason");

    /// <summary>Attempts made.</summary>
    public int? Attempts => Int("attempts");

    /// <summary>Your customer ID, or null.</summary>
    public string? CustomerId => Str("customer_id");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>
/// A message for your own server that wasn't sent, and won't be tried again (<c>object: "send_request"</c>), from a
/// <c>send_request.failed</c> webhook.
/// </summary>
public sealed record SendRequestFailure : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public SendRequestFailure(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The message's ID (<c>srq_…</c>): the ID your send function got.</summary>
    public string? Id => Str("id");

    /// <summary><c>email</c>, <c>sms</c> or <c>push</c>.</summary>
    public string? Channel => Str("channel");

    /// <summary><c>failed</c>.</summary>
    public string? Status => Str("status");

    /// <summary>Why: <c>provider_rejected</c>, <c>missing_variable</c>, <c>no_contact</c>, …</summary>
    public string? Code => Str("code");

    /// <summary>The flow.</summary>
    public string? FlowId => Str("flow_id");

    /// <summary>The step.</summary>
    public string? StepId => Str("step_id");

    /// <summary>When it failed.</summary>
    public DateTimeOffset? FailedAt => Time("failed_at");

    /// <summary>Your customer ID; null for a person without one, and in private mode. Never log it.</summary>
    public string? CustomerId => Str("customer_id");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>
/// What a flow's "Tell your server" step sends (<c>object: "flow_action"</c>), from a <c>flow.action</c> webhook.
/// <see cref="Details"/> and <see cref="CustomerId"/> are personal data: don't log them.
/// </summary>
public sealed record FlowAction : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowAction(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The name the step gives the request, or null.</summary>
    public string? EventName => Str("event_name");

    /// <summary>The flow.</summary>
    public string? FlowId => Str("flow_id");

    /// <summary>The step.</summary>
    public string? StepId => Str("step_id");

    /// <summary>The entry (<c>fle_…</c>).</summary>
    public string? EntryId => Str("entry_id");

    /// <summary>The values the step sends, as given.</summary>
    public JsonObject? Details => Map("details");

    /// <summary>True when sent during the person's quiet hours.</summary>
    public bool InQuietHours => Bool("in_quiet_hours") ?? false;

    /// <summary>True when sent from a test-mode flow.</summary>
    public bool Test => Bool("test") ?? false;

    /// <summary>Your customer ID; null when the person isn't an identified customer, and in private mode.</summary>
    public string? CustomerId => Str("customer_id");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}
