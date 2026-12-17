using System;
using System.Collections.Generic;
using System.Text.Json.Nodes;

namespace Clikgate;

/// <summary>
/// One customer of the Customer Trail, by your own customer ID: how they first arrived, what they did since and what
/// they have paid so far (confirmed payments only, never a forecast). <see cref="Segments"/> and
/// <see cref="Attributes"/> are filled by <see cref="Customers.GetAsync"/> and <see cref="Customers.SetAttributesAsync"/>.
/// </summary>
public sealed record Customer : WireRecord
{
    /// <summary>Wraps a customer object.</summary>
    public Customer(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The Customer Trail ID (<c>ctm_…</c>).</summary>
    public string? Id => Str("id");

    /// <summary>Your customer ID (the one identify sent); null in private mode.</summary>
    public string? CustomerId => Str("customer_id");

    /// <summary>False when the ID came without an identity token.</summary>
    public bool CustomerIdVerified => Bool("customer_id_verified") ?? false;

    /// <summary>How they first arrived.</summary>
    public FirstArrival? FirstArrivedFrom => Object("first_arrived_from", o => new FirstArrival(o));

    /// <summary>True when a referral brought them.</summary>
    public bool Referred => Bool("referred") ?? false;

    /// <summary>The referrer ID (<c>ReferrerId</c>) and the referrer's own customer ID (<c>CustomerId</c>), or null.</summary>
    public CustomerReferredBy? ReferredBy => Object("referred_by", o => new CustomerReferredBy(o));

    /// <summary>When they were first seen.</summary>
    public DateTimeOffset? FirstSeenAt => Time("first_seen_at");

    /// <summary>When they were identified.</summary>
    public DateTimeOffset? IdentifiedAt => Time("identified_at");

    /// <summary>True when they have your app; null for organisations without an app.</summary>
    public bool? AppInstalled => Bool("app_installed");

    /// <summary>The app's platform (<c>ios</c>, <c>android</c>).</summary>
    public string? AppPlatform => Str("app_platform");

    /// <summary>The app's language.</summary>
    public string? AppLanguage => Str("app_language");

    /// <summary>ISO country code.</summary>
    public string? Country => Str("country");

    /// <summary>Confirmed payments so far.</summary>
    public long ConfirmedPayments => Long("confirmed_payments") ?? 0;

    /// <summary>Confirmed payments so far in the reporting currency.</summary>
    public PaidSoFar? PaidSoFar => Object("paid_so_far", o => new PaidSoFar(o));

    /// <summary>Confirmed payments so far per currency (minor units).</summary>
    public IReadOnlyDictionary<string, long> PaidByCurrency => Longs("paid_by_currency");

    /// <summary>The first confirmed payment.</summary>
    public DateTimeOffset? FirstPaymentAt => Time("first_payment_at");

    /// <summary>The latest confirmed payment.</summary>
    public DateTimeOffset? LastPaymentAt => Time("last_payment_at");

    /// <summary>Paid so far divided by confirmed payments (minor units), or null.</summary>
    public long? AveragePaymentMinor => Long("average_payment_minor");

    /// <summary>Goals reached.</summary>
    public long GoalsReached => Long("goals_reached") ?? 0;

    /// <summary>Friends they referred.</summary>
    public long FriendsReferred => Long("friends_referred") ?? 0;

    /// <summary>Friends they referred who paid.</summary>
    public long FriendsReferredPaid => Long("friends_referred_paid") ?? 0;

    /// <summary>In-app messages seen, or null.</summary>
    public long? InappSeen => Long("inapp_seen");

    /// <summary>In-app messages tapped, or null.</summary>
    public long? InappTapped => Long("inapp_tapped");

    /// <summary>The last thing they did, or null.</summary>
    public CustomerLastActivity? LastActivity => Object("last_activity", o => new CustomerLastActivity(o));

    /// <summary>The status (<c>Key</c>: <c>new</c>, <c>first_time_buyer</c>, <c>repeat</c> or <c>inactive</c>; <c>Name</c>: your name for it).</summary>
    public CustomerStatus? Status => Object("status", o => new CustomerStatus(o));

    /// <summary>The segments they are in now (empty when the answer doesn't list them).</summary>
    public IReadOnlyList<SegmentRef> Segments => Objects("segments", o => new SegmentRef(o));

    /// <summary>Your custom attributes, or null when the answer doesn't carry them.</summary>
    public JsonObject? Attributes => Raw["attributes"] as JsonObject;

    /// <summary>The customer's tags (<see cref="Customers.SetTagsAsync"/>); empty when none or not included.</summary>
    public IReadOnlyList<string> Tags => Strings("tags");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>How a customer first arrived.</summary>
public sealed record FirstArrival : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FirstArrival(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>A channel word (<c>instagram</c>, <c>whatsapp</c>, …) or <c>direct</c>.</summary>
    public string? Channel => Str("channel");

    /// <summary>The campaign, or null.</summary>
    public string? CampaignId => Str("campaign_id");

    /// <summary>The link, or null.</summary>
    public string? LinkId => Str("link_id");

    /// <summary>The partner or agent whose link it was, or null.</summary>
    public string? PartnerId => Str("partner_id");
}

/// <summary>Who referred a customer (never a name).</summary>
public sealed record CustomerReferredBy : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CustomerReferredBy(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The referrer (<c>rfr_…</c>).</summary>
    public string? ReferrerId => Str("referrer_id");

    /// <summary>The referrer's own customer ID.</summary>
    public string? CustomerId => Str("customer_id");
}

/// <summary>An amount of confirmed payments so far.</summary>
public sealed record PaidSoFar : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public PaidSoFar(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>Minor units.</summary>
    public long AmountMinor => Long("amount_minor") ?? 0;

    /// <summary>ISO 4217, or null.</summary>
    public string? Currency => Str("currency");
}

/// <summary>A customer's last activity.</summary>
public sealed record CustomerLastActivity : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CustomerLastActivity(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>What it was (<c>payment</c>, <c>goal</c>, <c>app_open</c>, …).</summary>
    public string? Type => Str("type");

    /// <summary>When.</summary>
    public DateTimeOffset? At => Time("at");

    /// <summary>The goal, for a goal.</summary>
    public string? GoalKey => Str("goal_key");

    /// <summary>The link, for a click.</summary>
    public string? LinkId => Str("link_id");

    /// <summary>The in-app message, for a message.</summary>
    public string? MessageId => Str("message_id");

    /// <summary>The platform.</summary>
    public string? Platform => Str("platform");
}

/// <summary>A customer's status.</summary>
public sealed record CustomerStatus : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CustomerStatus(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>new</c>, <c>first_time_buyer</c>, <c>repeat</c> or <c>inactive</c>.</summary>
    public string? Key => Str("key");

    /// <summary>Your organisation's name for the status.</summary>
    public string? Name => Str("name");

    /// <summary>When it last changed, or null.</summary>
    public DateTimeOffset? ChangedAt => Time("changed_at");
}

/// <summary>A segment's ID and name.</summary>
public sealed record SegmentRef : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public SegmentRef(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The segment (<c>seg_…</c>).</summary>
    public string? Id => Str("id");

    /// <summary>Its name.</summary>
    public string? Name => Str("name");
}

/// <summary>One page of <see cref="Customers.ListPageAsync"/>.</summary>
public sealed record CustomerPage : WireRecord
{
    /// <summary>Wraps the page.</summary>
    public CustomerPage(JsonObject? raw)
        : base(raw) => Data = Objects("data", o => new Customer(o));

    /// <summary>This page's customers.</summary>
    public IReadOnlyList<Customer> Data { get; }

    /// <summary>True when another page follows.</summary>
    public bool HasMore => Bool("has_more") ?? false;

    /// <summary>The next page's cursor; null on the last page.</summary>
    public string? NextCursor => Str("next_cursor");

    /// <summary>The columns your organisation has (no app columns without an app).</summary>
    public IReadOnlyList<string> Columns => Strings("columns");

    /// <summary>True in private mode (visitors only, no customer IDs).</summary>
    public bool PrivateMode => Bool("private_mode") ?? false;

    /// <inheritdoc/>
    public bool Equals(CustomerPage? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}

/// <summary>One page of a customer's timeline, newest first. The next page: <c>TimelineAsync(customerId, new CustomerTimelineParams { Before = page.NextCursor })</c>.</summary>
public sealed record CustomerTimeline : WireRecord
{
    /// <summary>Wraps the page.</summary>
    public CustomerTimeline(JsonObject? raw)
        : base(raw) => Data = Objects("data", o => new TimelineEntry(o));

    /// <summary>The Customer Trail ID (<c>ctm_…</c>).</summary>
    public string? Customer => Str("customer");

    /// <summary>When they were identified.</summary>
    public DateTimeOffset? IdentifiedAt => Time("identified_at");

    /// <summary>Where the "first payment" divider goes.</summary>
    public DateTimeOffset? FirstPaymentAt => Time("first_payment_at");

    /// <summary>The entries, newest first.</summary>
    public IReadOnlyList<TimelineEntry> Data { get; }

    /// <summary>True when older entries follow.</summary>
    public bool HasMore => Bool("has_more") ?? false;

    /// <summary>Pass it as <see cref="CustomerTimelineParams.Before"/> for the next page; null on the last page.</summary>
    public string? NextCursor => Str("next_cursor");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");

    /// <inheritdoc/>
    public bool Equals(CustomerTimeline? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}

/// <summary>One entry of a customer's timeline.</summary>
public sealed record TimelineEntry : WireRecord
{
    /// <summary>Wraps the entry.</summary>
    public TimelineEntry(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>click</c>, <c>install</c>, <c>app_open</c>, <c>goal</c>, <c>payment</c>, <c>status_changed</c>, <c>segment_entered</c>, … (a plain string: newer types may appear).</summary>
    public string? Type => Str("type");

    /// <summary>When it happened.</summary>
    public DateTimeOffset? OccurredAt => Time("occurred_at");

    /// <summary>The UTC day (<c>YYYY-MM-DD</c>), for grouping.</summary>
    public string? Day => Str("day");

    /// <summary><c>app</c>, <c>web</c>, <c>server</c>, <c>payment_provider</c> or <c>clikgate</c>.</summary>
    public string? Source => Str("source");

    /// <summary>Anonymous activity that joined at sign-up.</summary>
    public bool BeforeSignUp => Bool("before_sign_up") ?? false;

    /// <summary>After the first confirmed payment.</summary>
    public bool AfterFirstPayment => Bool("after_first_payment") ?? false;

    /// <summary>Details (IDs only).</summary>
    public JsonObject? Details => Raw["details"] as JsonObject;
}

/// <summary>The confirmation record of a customer deletion (never the customer ID).</summary>
public sealed record CustomerDeletion : WireRecord
{
    /// <summary>Wraps the record.</summary>
    public CustomerDeletion(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The deletion (<c>ctd_…</c>).</summary>
    public string? Id => Str("id");

    /// <summary><c>pending</c> or <c>done</c>.</summary>
    public string? Status => Str("status");

    /// <summary>When it was asked for.</summary>
    public DateTimeOffset? RequestedAt => Time("requested_at");

    /// <summary>When it will be done at the latest.</summary>
    public DateTimeOffset? DueBy => Time("due_by");

    /// <summary>When it was done, or null.</summary>
    public DateTimeOffset? CompletedAt => Time("completed_at");

    /// <summary>When backups no longer hold the data, or null.</summary>
    public DateTimeOffset? BackupsClearBy => Time("backups_clear_by");

    /// <summary>What was removed, by kind.</summary>
    public IReadOnlyDictionary<string, long> Removed => Longs("removed");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>A segment: a named group of customers defined by rules, whose membership updates by itself.</summary>
public sealed record Segment : WireRecord
{
    /// <summary>Wraps the segment.</summary>
    public Segment(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The segment (<c>seg_…</c>).</summary>
    public string? Id => Str("id");

    /// <summary>Its name.</summary>
    public string? Name => Str("name");

    /// <summary>Its description, or null.</summary>
    public string? Description => Str("description");

    /// <summary>The rules: <c>{match, conditions}</c>.</summary>
    public JsonObject? Rules => Raw["rules"] as JsonObject;

    /// <summary><c>rules</c> (members follow the rules) or <c>manual</c> (people are added and removed by you); <c>rules</c> when absent.</summary>
    public string Kind => Str("kind") ?? "rules";

    /// <summary>The ready-made segment it started as, or null.</summary>
    public string? ReadyMade => Str("ready_made");

    /// <summary>True when the rules change with time alone (rechecked every hour).</summary>
    public bool TimeBased => Bool("time_based") ?? false;

    /// <summary>Customers in it now; null when fewer than 10.</summary>
    public long? Size => Long("size");

    /// <summary><c>"1,204 customers now"</c> or <c>"Fewer than 10"</c>.</summary>
    public string? SizeText => Str("size_text");

    /// <summary>When the size was last updated.</summary>
    public DateTimeOffset? SizeUpdatedAt => Time("size_updated_at");

    /// <summary>The last full recount.</summary>
    public DateTimeOffset? LastRecountAt => Time("last_recount_at");

    /// <summary>When it was created.</summary>
    public DateTimeOffset? CreatedAt => Time("created_at");

    /// <summary>When it was last changed.</summary>
    public DateTimeOffset? UpdatedAt => Time("updated_at");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>Every segment, with the plan's limit.</summary>
public sealed record SegmentList : WireRecord
{
    /// <summary>Wraps the list.</summary>
    public SegmentList(JsonObject? raw)
        : base(raw) => Data = Objects("data", o => new Segment(o));

    /// <summary>The segments.</summary>
    public IReadOnlyList<Segment> Data { get; }

    /// <summary>Segments the plan allows (ready-made ones don't count), or null.</summary>
    public long? Limit => Long("limit");

    /// <summary>Segments used.</summary>
    public long Used => Long("used") ?? 0;

    /// <inheritdoc/>
    public bool Equals(SegmentList? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}

/// <summary>A customer in a segment.</summary>
public sealed record SegmentMember : WireRecord
{
    /// <summary>Wraps the member.</summary>
    public SegmentMember(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The Customer Trail ID (<c>ctm_…</c>).</summary>
    public string? Customer => Str("customer");

    /// <summary>Your customer ID, or null in private mode.</summary>
    public string? CustomerId => Str("customer_id");

    /// <summary>When they joined.</summary>
    public DateTimeOffset? JoinedAt => Time("joined_at");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>One page of <see cref="Segments.MembersPageAsync"/>, with the exact number of members.</summary>
public sealed record SegmentMemberPage : WireRecord
{
    /// <summary>Wraps the page.</summary>
    public SegmentMemberPage(JsonObject? raw)
        : base(raw) => Data = Objects("data", o => new SegmentMember(o));

    /// <summary>This page's members.</summary>
    public IReadOnlyList<SegmentMember> Data { get; }

    /// <summary>True when another page follows.</summary>
    public bool HasMore => Bool("has_more") ?? false;

    /// <summary>The next page's cursor; null on the last page.</summary>
    public string? NextCursor => Str("next_cursor");

    /// <summary>The exact number of members.</summary>
    public long Total => Long("total") ?? 0;

    /// <inheritdoc/>
    public bool Equals(SegmentMemberPage? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}

/// <summary>A segment's page: size history, joined and left, sample members and where it is used.</summary>
public sealed record SegmentSummary : WireRecord
{
    /// <summary>Wraps the summary.</summary>
    public SegmentSummary(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The segment.</summary>
    public Segment? Segment => Object("segment", o => new Segment(o));

    /// <summary>One point per day, oldest first (<c>size</c> null under 10).</summary>
    public JsonArray? SizeHistory => Raw["size_history"] as JsonArray;

    /// <summary>Joined and left in the last 7 days (<c>joined</c>, <c>left</c>; each null when 1 to 9).</summary>
    public JsonObject? Last7Days => Raw["last_7_days"] as JsonObject;

    /// <summary>Joined and left in the last 30 days (<c>joined</c>, <c>left</c>; each null when 1 to 9).</summary>
    public JsonObject? Last30Days => Raw["last_30_days"] as JsonObject;

    /// <summary>Up to 10 members, newest first; empty when the segment has fewer than 10.</summary>
    public IReadOnlyList<SegmentMember> Sample => Objects("sample", o => new SegmentMember(o));

    /// <summary>Where it is used: <c>inapp_messages</c>, <c>segments</c>, <c>export_schedules</c>, <c>webhook_endpoints</c>.</summary>
    public JsonObject? WhereUsed => Raw["where_used"] as JsonObject;

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>A <c>customer.status_changed</c> webhook's object (<see cref="WebhookEvent.AsCustomerStatusChange"/>).</summary>
public sealed record CustomerStatusChange : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CustomerStatusChange(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>Your customer ID; null after the customer was deleted.</summary>
    public string? CustomerId => Str("customer_id");

    /// <summary>The new status.</summary>
    public string? Status => Str("status");

    /// <summary>The previous status, or null.</summary>
    public string? PreviousStatus => Str("previous_status");

    /// <summary>When it changed.</summary>
    public DateTimeOffset? OccurredAt => Time("occurred_at");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>A <c>segment.entered</c> or <c>segment.left</c> webhook's object (<see cref="WebhookEvent.AsSegmentMembership"/>).</summary>
public sealed record SegmentMembership : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public SegmentMembership(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>Your customer ID; null after the customer was deleted.</summary>
    public string? CustomerId => Str("customer_id");

    /// <summary>The segment (<c>seg_…</c>).</summary>
    public string? SegmentId => Str("segment_id");

    /// <summary>When they joined or left.</summary>
    public DateTimeOffset? OccurredAt => Time("occurred_at");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>The result of <see cref="Segments.AddMembersAsync"/> and <see cref="Segments.RemoveMembersAsync"/>.</summary>
public sealed record GroupMembersChange : WireRecord
{
    /// <summary>Wraps the result.</summary>
    public GroupMembersChange(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>Added (or removed) now.</summary>
    public long Changed => Long("changed") ?? 0;

    /// <summary>Already in the group (or not in it).</summary>
    public long Unchanged => Long("unchanged") ?? 0;

    /// <summary>No customer with that ID in the Customer Trail.</summary>
    public long NotFound => Long("not_found") ?? 0;

    /// <summary>Members now; null when fewer than 10.</summary>
    public long? Size => Long("size");

    /// <summary><c>"14 customers now"</c> or <c>"Fewer than 10"</c>.</summary>
    public string? SizeText => Str("size_text");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>One answer to a question block of an in-app message.</summary>
public sealed record QuestionAnswer : WireRecord
{
    /// <summary>Wraps the answer.</summary>
    public QuestionAnswer(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>qan_…</c></summary>
    public string? Id => Str("id");

    /// <summary>The message (<c>iam_…</c>).</summary>
    public string? MessageId => Str("message_id");

    /// <summary>The question block's ID inside the message.</summary>
    public string? QuestionId => Str("question_id");

    /// <summary>Chosen options (single or multiple choice); empty otherwise.</summary>
    public IReadOnlyList<string> OptionIds => Strings("option_ids");

    /// <summary>1 to 5 for a rating question, else null.</summary>
    public int? Rating => Long("rating") is long r ? (int?)r : null;

    /// <summary>A short-text answer, masked (<c>[phone]</c>, <c>[email]</c>, <c>[number]</c>); null when not allowed.</summary>
    public string? Text => Str("text");

    /// <summary>The person skipped this (optional) question.</summary>
    public bool Skipped => Bool("skipped") ?? false;

    /// <summary><c>inapp</c> or <c>web</c>.</summary>
    public string? Channel => Str("channel");

    /// <summary>The Customer Trail ID (<c>ctm_…</c>) when the person has one.</summary>
    public string? Customer => Str("customer");

    /// <summary>Your customer ID; null for anonymous people and in private mode.</summary>
    public string? CustomerId => Str("customer_id");

    /// <summary>When it was answered.</summary>
    public DateTimeOffset? AnsweredAt => Time("answered_at");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>One page of question answers, newest first.</summary>
public sealed record QuestionAnswerPage : WireRecord
{
    /// <summary>Wraps the page.</summary>
    public QuestionAnswerPage(JsonObject? raw)
        : base(raw) => Data = Objects("data", o => new QuestionAnswer(o));

    /// <summary>This page's answers.</summary>
    public IReadOnlyList<QuestionAnswer> Data { get; }

    /// <summary>True when there are more.</summary>
    public bool HasMore => Bool("has_more") ?? false;

    /// <summary>The next page's <c>startingAfter</c>; null on the last page.</summary>
    public string? NextCursor => Str("next_cursor");

    /// <inheritdoc/>
    public bool Equals(QuestionAnswerPage? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}

/// <summary>The count and share of one option (or one rating, <c>option_id</c> <c>"1"</c> to <c>"5"</c>).</summary>
public sealed record OptionResult : WireRecord
{
    /// <summary>Wraps the result.</summary>
    public OptionResult(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The option (or the rating).</summary>
    public string? OptionId => Str("option_id");

    /// <summary>Null when fewer than 10 (or withheld).</summary>
    public long? Count => Long("count");

    /// <summary><c>"1,204"</c>, <c>"Fewer than 10"</c> or <c>"Hidden"</c>.</summary>
    public string? CountText => Str("count_text");

    /// <summary>Share of the question's responses, 0 to 1; null with the count.</summary>
    public double? Share => Double("share");

    /// <summary>Hidden only so that a small group can't be worked out by subtraction (it may be 10 or more).</summary>
    public bool Withheld => Bool("withheld") ?? false;
}

/// <summary>Answers from people Clikgate doesn't know: totals only, never their words.</summary>
public sealed record AnonymousQuestionResult : WireRecord
{
    /// <summary>Wraps the result.</summary>
    public AnonymousQuestionResult(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>Null when fewer than 10.</summary>
    public long? Responses => Long("responses");

    /// <summary>The responses as shown.</summary>
    public string? ResponsesText => Str("responses_text");

    /// <summary>Responses hidden only so that a small group can't be worked out by subtraction.</summary>
    public bool ResponsesWithheld => Bool("responses_withheld") ?? false;

    /// <summary>Null when fewer than 10.</summary>
    public long? Skipped => Long("skipped");

    /// <summary>Choice questions.</summary>
    public IReadOnlyList<OptionResult> Options => Objects("options", o => new OptionResult(o));

    /// <summary>Rating questions.</summary>
    public IReadOnlyList<OptionResult> Ratings => Objects("ratings", o => new OptionResult(o));
}

/// <summary>One question's results. Groups of 1 to 9 people are null ("Fewer than 10").</summary>
public sealed record QuestionResult : WireRecord
{
    /// <summary>Wraps the result.</summary>
    public QuestionResult(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The question block's ID.</summary>
    public string? QuestionId => Str("question_id");

    /// <summary>People who answered (not skipped); null when fewer than 10.</summary>
    public long? Responses => Long("responses");

    /// <summary>The responses as shown.</summary>
    public string? ResponsesText => Str("responses_text");

    /// <summary>Responses hidden only so that a small group can't be worked out by subtraction.</summary>
    public bool ResponsesWithheld => Bool("responses_withheld") ?? false;

    /// <summary>Null when fewer than 10.</summary>
    public long? Skipped => Long("skipped");

    /// <summary>Choice questions.</summary>
    public IReadOnlyList<OptionResult> Options => Objects("options", o => new OptionResult(o));

    /// <summary>Rating questions, when 10 or more answered.</summary>
    public double? AverageRating => Double("average_rating");

    /// <summary>Rating questions: <c>option_id</c> <c>"1"</c> to <c>"5"</c>.</summary>
    public IReadOnlyList<OptionResult> Ratings => Objects("ratings", o => new OptionResult(o));

    /// <summary>Short-text questions: answers with text; null when fewer than 10.</summary>
    public long? TextAnswers => Long("text_answers");

    /// <summary>Answers from people Clikgate doesn't know, as totals only.</summary>
    public AnonymousQuestionResult? Anonymous => Object("anonymous", o => new AnonymousQuestionResult(o));
}

/// <summary>The results of a message's questions.</summary>
public sealed record QuestionSummary : WireRecord
{
    /// <summary>Wraps the summary.</summary>
    public QuestionSummary(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The message (<c>iam_…</c>).</summary>
    public string? MessageId => Str("message_id");

    /// <summary>People who answered at least one question; null when fewer than 10.</summary>
    public long? People => Long("people");

    /// <summary>The people as shown.</summary>
    public string? PeopleText => Str("people_text");

    /// <summary>The results per question.</summary>
    public IReadOnlyList<QuestionResult> Questions => Objects("questions", o => new QuestionResult(o));

    /// <summary>Reveals by people Clikgate doesn't know; null when 1 to 9.</summary>
    public long? AnonymousReveals => Long("anonymous_reveals");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>One tag in use and how many customers have it.</summary>
public sealed record TagCount : WireRecord
{
    /// <summary>Wraps the tag.</summary>
    public TagCount(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The tag.</summary>
    public string? Tag => Str("tag");

    /// <summary>Customers with the tag; null when fewer than 10.</summary>
    public long? Customers => Long("customers");

    /// <summary><c>"1,204 customers"</c> or <c>"Fewer than 10"</c>.</summary>
    public string? CustomersText => Str("customers_text");
}

/// <summary>The tags in use, most used first (up to 200).</summary>
public sealed record TagList : WireRecord
{
    /// <summary>Wraps the list.</summary>
    public TagList(JsonObject? raw)
        : base(raw) => Data = Objects("data", o => new TagCount(o));

    /// <summary>The tags.</summary>
    public IReadOnlyList<TagCount> Data { get; }

    /// <inheritdoc/>
    public bool Equals(TagList? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}
