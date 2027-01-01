using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Internal;

namespace Clikgate;

/// <summary>
/// Your creator programme from your own server: read the creators and what they earned, approve, reject or hold an
/// earning when the programme's decision mode is "Business decides", confirm an in-app reward you gave (or say you
/// couldn't), link a creator to a user of your app, and add an adjustment note to a creator's next statement.
/// Clikgate records; you give: nothing here moves money, issues credit or holds value.
/// </summary>
/// <remarks>
/// The reads need API scope <c>partners</c>; the writes need <c>partners</c> and <c>partners:decide</c>. Every call
/// except <see cref="ListEarningsAsync"/>, <see cref="ListCreatorsAsync"/>, <see cref="GetCreatorAsync"/> and
/// <see cref="AddCreatorAsync"/> needs creator rewards automation turned on for your organisation (else a
/// <see cref="PermissionException"/> with <c>creator_rewards_automation_unavailable</c>). Decisions and delivery calls
/// act on your key's own environment (a test key on test earnings); user links and statement adjustments take live keys
/// only (<c>live_mode_required</c>), and <see cref="CreateTestRewardAsync"/> takes test keys only
/// (<c>test_mode_required</c>). External user IDs, customer IDs, emails, notes and adjustment texts are never logged.
/// </remarks>
public sealed class CreatorProgramme
{
    private readonly Core _core;

    internal CreatorProgramme(Core core) => _core = core;

    private static string BaseOf(string programId) => "/v1/partner-programs/" + Requester.EncodePathSegment(Requester.RequireId(programId, "program_id"));

    private static string EarningOf(string programId, string earningId)
    {
        var b = BaseOf(programId);
        return b + "/earnings/" + Requester.EncodePathSegment(Requester.RequireId(earningId, "earning_id"));
    }

    private static string PartnerOf(string programId, string partnerId)
    {
        var b = BaseOf(programId);
        return b + "/partners/" + Requester.EncodePathSegment(Requester.RequireId(partnerId, "partner_id"));
    }

    private async Task<JsonObject?> CallAsync(ApiRequest req, CancellationToken ct)
    {
        var (_, data, _) = await _core.Requester.RequestAsync(req, ct).ConfigureAwait(false);
        return data as JsonObject;
    }

    private async Task<CreatorEarning> EarningAsync(ApiRequest req, CancellationToken ct) => new(await CallAsync(req, ct).ConfigureAwait(false));

    /// <summary>
    /// One page of a programme's earnings. <see cref="ListCreatorEarningsParams.Status"/> takes the earning statuses and
    /// the work lists <c>awaiting_decision</c>, <c>waiting_for_link</c>, <c>delivery_failed</c> and <c>delivery_overdue</c>.
    /// </summary>
    /// <example><code>var page = await clikgate.CreatorProgramme.ListEarningsPageAsync(programId, new ListCreatorEarningsParams { Status = "awaiting_decision", Limit = 50 });</code></example>
    public async Task<CreatorEarningPage> ListEarningsPageAsync(string programId, ListCreatorEarningsParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = BaseOf(programId) + "/earnings";
        var query = (parameters ?? new ListCreatorEarningsParams()).Query();
        return new(await CallAsync(new ApiRequest("GET", path, query).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Every earning of a programme matching the filters, fetching pages lazily.</summary>
    /// <example><code>await foreach (var e in clikgate.CreatorProgramme.ListEarningsAsync(programId, new ListCreatorEarningsParams { Status = "delivery_failed" })) Console.WriteLine(e.Id);</code></example>
    public async IAsyncEnumerable<CreatorEarning> ListEarningsAsync(string programId, ListCreatorEarningsParams? parameters = null, RequestOptions? requestOptions = null, [EnumeratorCancellation] CancellationToken cancellationToken = default)
    {
        var path = BaseOf(programId) + "/earnings";
        var baseQuery = (parameters ?? new ListCreatorEarningsParams()).Query();
        string? cursor = null;
        while (true)
        {
            var q = new Dictionary<string, object?>(baseQuery);
            if (cursor is not null)
            {
                q["starting_after"] = cursor;
            }
            var page = new CreatorEarningPage(await CallAsync(new ApiRequest("GET", path, q).With(requestOptions), cancellationToken).ConfigureAwait(false));
            foreach (var item in page.Data)
            {
                yield return item;
            }
            if (!page.HasMore || string.IsNullOrEmpty(page.NextCursor))
            {
                yield break;
            }
            cursor = page.NextCursor;
        }
    }

    /// <summary>One page of a programme's creators.</summary>
    /// <example><code>var page = await clikgate.CreatorProgramme.ListCreatorsPageAsync(programId, new ListCreatorsParams { Status = "active", Search = "tola" });</code></example>
    public async Task<CreatorPage> ListCreatorsPageAsync(string programId, ListCreatorsParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = BaseOf(programId) + "/partners";
        var query = (parameters ?? new ListCreatorsParams()).Query();
        return new(await CallAsync(new ApiRequest("GET", path, query).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Every creator of a programme matching the filters, fetching pages lazily.</summary>
    /// <example><code>await foreach (var c in clikgate.CreatorProgramme.ListCreatorsAsync(programId)) Console.WriteLine(c.Code);</code></example>
    public async IAsyncEnumerable<Creator> ListCreatorsAsync(string programId, ListCreatorsParams? parameters = null, RequestOptions? requestOptions = null, [EnumeratorCancellation] CancellationToken cancellationToken = default)
    {
        var path = BaseOf(programId) + "/partners";
        var baseQuery = (parameters ?? new ListCreatorsParams()).Query();
        string? cursor = null;
        while (true)
        {
            var q = new Dictionary<string, object?>(baseQuery);
            if (cursor is not null)
            {
                q["starting_after"] = cursor;
            }
            var page = new CreatorPage(await CallAsync(new ApiRequest("GET", path, q).With(requestOptions), cancellationToken).ConfigureAwait(false));
            foreach (var item in page.Data)
            {
                yield return item;
            }
            if (!page.HasMore || string.IsNullOrEmpty(page.NextCursor))
            {
                yield break;
            }
            cursor = page.NextCursor;
        }
    }

    /// <summary>A creator by ID.</summary>
    /// <example><code>var creator = await clikgate.CreatorProgramme.GetCreatorAsync(programId, "prt_01J…");</code></example>
    public async Task<Creator> GetCreatorAsync(string programId, string partnerId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", PartnerOf(programId, partnerId)).With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>
    /// Adds a creator to the programme. <see cref="AddCreatorParams.ExternalUserId"/> (your own user ID) links the creator
    /// to that user of your app as it adds them. <see cref="AddCreatorParams.SendInvitation"/> defaults to true on the API.
    /// </summary>
    /// <example><code>var creator = await clikgate.CreatorProgramme.AddCreatorAsync(programId, new AddCreatorParams { DisplayName = "Tola Styles", Email = "tola@example.com", ExternalUserId = user.Id });</code></example>
    public async Task<Creator> AddCreatorAsync(string programId, AddCreatorParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = BaseOf(programId) + "/partners";
        var p = parameters ?? throw new ArgumentNullException(nameof(parameters));
        return new(await CallAsync(new ApiRequest("POST", path).WithBody(p.Wire()).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Approves an earning early (decision mode "Business decides"). Clikgate's own checks come first: an earning they
    /// flagged or are holding throws a <see cref="ConflictException"/> (<c>clikgate_checks_flagged</c>); a rejected or
    /// reversed one <c>earning_not_decidable</c>.
    /// </summary>
    /// <example><code>var earning = await clikgate.CreatorProgramme.ApproveAsync(programId, earningId);</code></example>
    public Task<CreatorEarning> ApproveAsync(string programId, string earningId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        EarningAsync(new ApiRequest("POST", EarningOf(programId, earningId) + "/approve").With(requestOptions), cancellationToken);

    /// <summary>
    /// Rejects an earning with a reason code (<see cref="RejectReason"/>) and an optional note (up to 300 characters;
    /// creators never see it). An approved earning is reversed instead (<see cref="ConflictException"/>
    /// <c>earning_approved_use_reverse</c>); a rejected or reversed one is <c>earning_not_decidable</c>.
    /// </summary>
    /// <example><code>await clikgate.CreatorProgramme.RejectAsync(programId, earningId, new RejectEarningParams { ReasonCode = RejectReason.NOT_ELIGIBLE, Note = "KYC not passed" });</code></example>
    public Task<CreatorEarning> RejectAsync(string programId, string earningId, RejectEarningParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = EarningOf(programId, earningId) + "/reject";
        var p = parameters ?? throw new ArgumentNullException(nameof(parameters));
        return EarningAsync(new ApiRequest("POST", path).WithBody(CreatorWire.Reason(p.ReasonCode, p.Note)).With(requestOptions), cancellationToken);
    }

    /// <summary>
    /// Holds an earning longer: pushes the end of the hold back by <see cref="HoldEarningParams.Days"/> (1 to 90). An
    /// earning can be held at most 90 extra days in all (<see cref="InvalidRequestException"/>
    /// <c>hold_extension_limit</c>, param <c>days</c>). An earning Clikgate's checks flagged is
    /// <see cref="ConflictException"/> <c>clikgate_checks_flagged</c>.
    /// </summary>
    /// <example><code>await clikgate.CreatorProgramme.HoldAsync(programId, earningId, new HoldEarningParams { Days = 30, ReasonCode = RejectReason.OTHER, Note = "Waiting for the first repayment" });</code></example>
    public Task<CreatorEarning> HoldAsync(string programId, string earningId, HoldEarningParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = EarningOf(programId, earningId) + "/hold";
        var p = parameters ?? throw new ArgumentNullException(nameof(parameters));
        var days = p.Days ?? throw Errors.Local("invalid_argument", "Days is required: the extra hold days (1 to 90).", "days");
        var reason = CreatorWire.Reason(p.ReasonCode, p.Note);
        var body = new JsonObject { ["days"] = days };
        foreach (var kv in reason)
        {
            body[kv.Key] = kv.Value?.DeepClone();
        }
        return EarningAsync(new ApiRequest("POST", path).WithBody(body).With(requestOptions), cancellationToken);
    }

    /// <summary>
    /// Reverses an approved earning before it is paid or its reward given (not approved yet:
    /// <see cref="ConflictException"/> <c>earning_not_approved_use_reject</c>; already reversed:
    /// <c>earning_not_reversible</c>). After it is paid or given it throws <c>settled_use_adjustment</c>: add a
    /// statement adjustment note instead.
    /// </summary>
    /// <example><code>await clikgate.CreatorProgramme.ReverseAsync(programId, earningId, new ReverseEarningParams { ReasonCode = RejectReason.REFUNDED });</code></example>
    public Task<CreatorEarning> ReverseAsync(string programId, string earningId, ReverseEarningParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = EarningOf(programId, earningId) + "/reverse";
        var p = parameters ?? throw new ArgumentNullException(nameof(parameters));
        return EarningAsync(new ApiRequest("POST", path).WithBody(CreatorWire.Reason(p.ReasonCode, p.Note)).With(requestOptions), cancellationToken);
    }

    /// <summary>
    /// Confirms you gave an in-app reward (after <c>partner_reward.delivery_requested</c>). Idempotent: a second call
    /// answers with the same earning. <see cref="MarkDeliveredParams.Reference"/> is your own voucher or grant ID.
    /// Delivery calls need an approved earning (<see cref="ConflictException"/> <c>earning_not_approved</c>).
    /// </summary>
    /// <example><code>await clikgate.CreatorProgramme.MarkDeliveredAsync(reward.ProgramId!, reward.EarningId!, new MarkDeliveredParams { Reference = grant.Id });</code></example>
    public Task<CreatorEarning> MarkDeliveredAsync(string programId, string earningId, MarkDeliveredParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        EarningAsync(new ApiRequest("POST", EarningOf(programId, earningId) + "/delivered").WithBody(CreatorWire.Reference(parameters?.Reference)).With(requestOptions), cancellationToken);

    /// <summary>
    /// Says an in-app reward couldn't be given, with a reason (<see cref="DeliveryFailReason"/>) and an optional note.
    /// A reward already confirmed as given is <see cref="ConflictException"/> <c>reward_given</c>.
    /// </summary>
    /// <example><code>await clikgate.CreatorProgramme.MarkDeliveryFailedAsync(programId, earningId, new MarkDeliveryFailedParams { Reason = DeliveryFailReason.USER_NOT_FOUND });</code></example>
    public Task<CreatorEarning> MarkDeliveryFailedAsync(string programId, string earningId, MarkDeliveryFailedParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = EarningOf(programId, earningId) + "/delivery-failed";
        var p = parameters ?? throw new ArgumentNullException(nameof(parameters));
        if (string.IsNullOrEmpty(p.Reason))
        {
            throw Errors.Local("invalid_argument", "Reason is required: user_not_found, account_closed, not_eligible or other.", "reason");
        }
        var body = new JsonObject { ["reason"] = p.Reason };
        if (p.Note is not null)
        {
            body["note"] = p.Note;
        }
        return EarningAsync(new ApiRequest("POST", path).WithBody(body).With(requestOptions), cancellationToken);
    }

    /// <summary>Asks Clikgate to send the delivery request again, with the same <c>idempotency_key</c>.</summary>
    /// <example><code>await clikgate.CreatorProgramme.RetryDeliveryAsync(programId, earningId);</code></example>
    public Task<CreatorEarning> RetryDeliveryAsync(string programId, string earningId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        EarningAsync(new ApiRequest("POST", EarningOf(programId, earningId) + "/retry-delivery").With(requestOptions), cancellationToken);

    /// <summary>Records a reward you gave by hand.</summary>
    /// <example><code>await clikgate.CreatorProgramme.MarkGivenAsync(programId, earningId, new MarkDeliveredParams { Reference = "HAMPER-42" });</code></example>
    public Task<CreatorEarning> MarkGivenAsync(string programId, string earningId, MarkDeliveredParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        EarningAsync(new ApiRequest("POST", EarningOf(programId, earningId) + "/mark-given").WithBody(CreatorWire.Reference(parameters?.Reference)).With(requestOptions), cancellationToken);

    /// <summary>
    /// Links a creator to a user of your app by your own user ID (1 to 128 characters; never an email or phone number).
    /// One link per creator: a new link replaces the old one.
    /// </summary>
    /// <example><code>var link = await clikgate.CreatorProgramme.LinkUserAsync(programId, partnerId, new LinkCreatorUserParams { ExternalUserId = user.Id });</code></example>
    public async Task<CreatorUserLink> LinkUserAsync(string programId, string partnerId, LinkCreatorUserParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PartnerOf(programId, partnerId) + "/external-user";
        var p = parameters ?? throw new ArgumentNullException(nameof(parameters));
        var body = new JsonObject { ["external_user_id"] = Requester.RequireId(p.ExternalUserId, "external_user_id") };
        if (p.PersonId is not null)
        {
            body["person_id"] = p.PersonId;
        }
        return new(await CallAsync(new ApiRequest("PUT", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Removes a creator's link to a user of your app (<c>linked</c> false).</summary>
    /// <example><code>await clikgate.CreatorProgramme.UnlinkUserAsync(programId, partnerId);</code></example>
    public async Task<CreatorUserLink> UnlinkUserAsync(string programId, string partnerId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("DELETE", PartnerOf(programId, partnerId) + "/external-user").With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>
    /// Adds an adjustment note to a creator's statement. <see cref="AddStatementAdjustmentParams.Month"/> is the statement
    /// month (<c>YYYY-MM</c>); the text is up to 300 characters; the signed amount in minor units is shown on the
    /// statement only: nothing is collected or paid.
    /// </summary>
    /// <example><code>await clikgate.CreatorProgramme.AddStatementAdjustmentAsync(programId, partnerId, new AddStatementAdjustmentParams { Month = "2026-12", Text = "Bonus counted twice; corrected here.", AmountMinor = -500000 });</code></example>
    public async Task<CreatorStatementAdjustment> AddStatementAdjustmentAsync(string programId, string partnerId, AddStatementAdjustmentParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var b = BaseOf(programId);
        var partner = Requester.EncodePathSegment(Requester.RequireId(partnerId, "partner_id"));
        var p = parameters ?? throw new ArgumentNullException(nameof(parameters));
        var month = Requester.EncodePathSegment(Requester.RequireId(p.Month, "month"));
        if (string.IsNullOrEmpty(p.Text))
        {
            throw Errors.Local("invalid_argument", "Text is required (up to 300 characters).", "text");
        }
        var body = new JsonObject { ["text"] = p.Text };
        if (p.AmountMinor is long amount)
        {
            body["amount_minor"] = amount;
        }
        var path = b + "/statements/" + month + "/partners/" + partner + "/adjustments";
        return new(await CallAsync(new ApiRequest("POST", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Makes one test in-app reward (test keys only, else <see cref="InvalidRequestException"/>
    /// <c>test_mode_required</c>; <c>livemode</c> false, never counted) that your webhook handler can approve and confirm.
    /// </summary>
    /// <example><code>var earning = await testClient.CreatorProgramme.CreateTestRewardAsync(programId);</code></example>
    public Task<CreatorEarning> CreateTestRewardAsync(string programId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        EarningAsync(new ApiRequest("POST", BaseOf(programId) + "/test-reward").With(requestOptions), cancellationToken);

    /// <summary>The user of your app a creator is linked to (<see cref="CreatorUserLink.Linked"/> false when none). Never log the external user ID.</summary>
    /// <example><code>var link = await clikgate.CreatorProgramme.GetLinkedUserAsync(programId, partnerId);</code></example>
    public async Task<CreatorUserLink> GetLinkedUserAsync(string programId, string partnerId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", PartnerOf(programId, partnerId) + "/external-user").With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>The adjustment notes on a creator's statement for one month (<c>YYYY-MM</c>). Not paged.</summary>
    /// <example><code>var notes = await clikgate.CreatorProgramme.ListStatementAdjustmentsAsync(programId, partnerId, "2026-12");</code></example>
    public async Task<CreatorStatementAdjustmentList> ListStatementAdjustmentsAsync(string programId, string partnerId, string month, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var b = BaseOf(programId);
        var partner = Requester.EncodePathSegment(Requester.RequireId(partnerId, "partner_id"));
        var m = Requester.EncodePathSegment(Requester.RequireId(month, "month"));
        var path = b + "/statements/" + m + "/partners/" + partner + "/adjustments";
        return new(await CallAsync(new ApiRequest("GET", path).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// The programme's decision settings: the decision mode, the time to decide and what happens without a decision,
    /// and the hours before an unconfirmed in-app reward shows as overdue.
    /// </summary>
    public async Task<CreatorDecisionSettings> GetDecisionSettingsAsync(string programId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", BaseOf(programId) + "/decision-settings").With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>Changes the decision settings (live keys and API scope <c>partners:manage</c>). Only the fields you set are sent.</summary>
    /// <example><code>await clikgate.CreatorProgramme.UpdateDecisionSettingsAsync(programId, new UpdateDecisionSettingsParams { DecisionMode = "business", DecisionTimeoutDays = 14 });</code></example>
    public async Task<CreatorDecisionSettings> UpdateDecisionSettingsAsync(string programId, UpdateDecisionSettingsParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = BaseOf(programId) + "/decision-settings";
        var p = parameters ?? throw new ArgumentNullException(nameof(parameters));
        var body = new JsonObject();
        if (p.DecisionMode is not null)
        {
            body["decision_mode"] = p.DecisionMode;
        }
        if (p.DecisionTimeoutDays is int days)
        {
            body["decision_timeout_days"] = days;
        }
        if (p.DecisionTimeoutAction is not null)
        {
            body["decision_timeout_action"] = p.DecisionTimeoutAction;
        }
        if (p.DeliveryOverdueHours is int hours)
        {
            body["delivery_overdue_hours"] = hours;
        }
        return new(await CallAsync(new ApiRequest("PUT", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>The programme's milestones.</summary>
    public async Task<CreatorMilestoneList> GetMilestonesAsync(string programId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", BaseOf(programId) + "/milestones").With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>
    /// Replaces the programme's milestones (live keys and API scope <c>partners:manage</c>; up to 20; an empty list
    /// removes them all). Give each one <see cref="CreatorMilestoneInput.AmountMinor"/> or a
    /// <see cref="CreatorMilestoneInput.Reward"/>.
    /// </summary>
    /// <example><code>await clikgate.CreatorProgramme.UpdateMilestonesAsync(programId, [new CreatorMilestoneInput { Trigger = "paid_order", Count = 10, AmountMinor = 1000000 }]);</code></example>
    public async Task<CreatorMilestoneList> UpdateMilestonesAsync(string programId, IReadOnlyList<CreatorMilestoneInput>? milestones, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = BaseOf(programId) + "/milestones";
        if (milestones is null)
        {
            throw Errors.Local("invalid_argument", "milestones is required (a list; an empty list removes them all).", "milestones");
        }
        var list = new JsonArray();
        foreach (var m in milestones)
        {
            list.Add((JsonNode?)CreatorWire.Milestone(m));
        }
        var body = new JsonObject { ["milestones"] = list };
        return new(await CallAsync(new ApiRequest("PUT", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }
}

/// <summary>The reason codes of <see cref="CreatorProgramme.RejectAsync"/>, <see cref="CreatorProgramme.HoldAsync"/> and <see cref="CreatorProgramme.ReverseAsync"/>, as plain strings (a code added later is never an error).</summary>
public static class RejectReason
{
    /// <summary><c>duplicate_customer</c></summary>
    public const string DUPLICATE_CUSTOMER = "duplicate_customer";

    /// <summary><c>refunded</c></summary>
    public const string REFUNDED = "refunded";

    /// <summary><c>account_closed</c></summary>
    public const string ACCOUNT_CLOSED = "account_closed";

    /// <summary><c>terms_broken</c></summary>
    public const string TERMS_BROKEN = "terms_broken";

    /// <summary><c>not_eligible</c></summary>
    public const string NOT_ELIGIBLE = "not_eligible";

    /// <summary><c>other</c></summary>
    public const string OTHER = "other";

    /// <summary>Every reason code, in the documented order.</summary>
    public static IReadOnlyList<string> All { get; } = [DUPLICATE_CUSTOMER, REFUNDED, ACCOUNT_CLOSED, TERMS_BROKEN, NOT_ELIGIBLE, OTHER];
}

/// <summary>The reasons of <see cref="CreatorProgramme.MarkDeliveryFailedAsync"/>, as plain strings (a reason added later is never an error).</summary>
public static class DeliveryFailReason
{
    /// <summary><c>user_not_found</c></summary>
    public const string USER_NOT_FOUND = "user_not_found";

    /// <summary><c>account_closed</c></summary>
    public const string ACCOUNT_CLOSED = "account_closed";

    /// <summary><c>not_eligible</c></summary>
    public const string NOT_ELIGIBLE = "not_eligible";

    /// <summary><c>other</c></summary>
    public const string OTHER = "other";

    /// <summary>Every reason, in the documented order.</summary>
    public static IReadOnlyList<string> All { get; } = [USER_NOT_FOUND, ACCOUNT_CLOSED, NOT_ELIGIBLE, OTHER];
}

/// <summary>Filters for <see cref="CreatorProgramme.ListEarningsAsync"/> and <see cref="CreatorProgramme.ListEarningsPageAsync"/>. Unset properties are not sent.</summary>
/// <example><code>new ListCreatorEarningsParams { Status = "awaiting_decision", RewardType = "in_app", Limit = 50 }</code></example>
public sealed record ListCreatorEarningsParams
{
    /// <summary>An earning status (<c>on_hold</c>, <c>earned</c>, <c>approved</c>, …) or a work list (<c>awaiting_decision</c>, <c>waiting_for_link</c>, <c>delivery_failed</c>, <c>delivery_overdue</c>).</summary>
    public string? Status { get; init; }

    /// <summary>One creator (<c>prt_…</c>).</summary>
    public string? PartnerId { get; init; }

    /// <summary><c>money</c>, <c>credit</c>, <c>gift</c> or <c>in_app</c>.</summary>
    public string? RewardType { get; init; }

    /// <summary>Page size.</summary>
    public int? Limit { get; init; }

    /// <summary><see cref="CreatorProgramme.ListEarningsPageAsync"/> only: the cursor of the page to fetch.</summary>
    public string? StartingAfter { get; init; }

    /// <summary><see cref="CreatorProgramme.ListEarningsPageAsync"/> only: fetch the page before this cursor.</summary>
    public string? EndingBefore { get; init; }

    internal Dictionary<string, object?> Query()
    {
        var q = new Dictionary<string, object?>();
        FlowWire.Put(q, "status", Status);
        FlowWire.Put(q, "partner_id", PartnerId);
        FlowWire.Put(q, "reward_type", RewardType);
        FlowWire.Put(q, "limit", Limit);
        FlowWire.Put(q, "starting_after", StartingAfter);
        FlowWire.Put(q, "ending_before", EndingBefore);
        return q;
    }
}

/// <summary>Filters for <see cref="CreatorProgramme.ListCreatorsAsync"/> and <see cref="CreatorProgramme.ListCreatorsPageAsync"/>. Unset properties are not sent.</summary>
/// <example><code>new ListCreatorsParams { Status = "active", Search = "tola" }</code></example>
public sealed record ListCreatorsParams
{
    /// <summary><c>invited</c>, <c>applied</c>, <c>active</c>, <c>paused</c> or <c>removed</c>.</summary>
    public string? Status { get; init; }

    /// <summary>Creators whose name, email, handle or code contains this text.</summary>
    public string? Search { get; init; }

    /// <summary>One creator group.</summary>
    public string? GroupId { get; init; }

    /// <summary>Page size.</summary>
    public int? Limit { get; init; }

    /// <summary><see cref="CreatorProgramme.ListCreatorsPageAsync"/> only: the cursor of the page to fetch.</summary>
    public string? StartingAfter { get; init; }

    /// <summary><see cref="CreatorProgramme.ListCreatorsPageAsync"/> only: fetch the page before this cursor.</summary>
    public string? EndingBefore { get; init; }

    internal Dictionary<string, object?> Query()
    {
        var q = new Dictionary<string, object?>();
        FlowWire.Put(q, "status", Status);
        FlowWire.Put(q, "search", Search);
        FlowWire.Put(q, "group_id", GroupId);
        FlowWire.Put(q, "limit", Limit);
        FlowWire.Put(q, "starting_after", StartingAfter);
        FlowWire.Put(q, "ending_before", EndingBefore);
        return q;
    }
}

/// <summary>The parameters of <see cref="CreatorProgramme.AddCreatorAsync"/>.</summary>
public sealed record AddCreatorParams
{
    /// <summary>The creator's name.</summary>
    public string? DisplayName { get; init; }

    /// <summary>The creator's email (never logged).</summary>
    public string? Email { get; init; }

    /// <summary>The creator's social handles.</summary>
    public IReadOnlyList<string>? Handles { get; init; }

    /// <summary>The creator's code.</summary>
    public string? Code { get; init; }

    /// <summary>Whether Clikgate emails the invitation (true on the API when unset).</summary>
    public bool? SendInvitation { get; init; }

    /// <summary>The creator group.</summary>
    public string? GroupId { get; init; }

    /// <summary>Your own user ID: links the creator to that user of your app as it adds them (never logged).</summary>
    public string? ExternalUserId { get; init; }

    internal JsonObject Wire()
    {
        var o = new JsonObject();
        if (DisplayName is not null)
        {
            o["display_name"] = DisplayName;
        }
        if (Email is not null)
        {
            o["email"] = Email;
        }
        if (Handles is not null)
        {
            var a = new JsonArray();
            foreach (var h in Handles)
            {
                a.Add((JsonNode?)JsonValue.Create(h));
            }
            o["handles"] = a;
        }
        if (Code is not null)
        {
            o["code"] = Code;
        }
        if (SendInvitation is bool s)
        {
            o["send_invitation"] = s;
        }
        if (GroupId is not null)
        {
            o["group_id"] = GroupId;
        }
        if (ExternalUserId is not null)
        {
            o["external_user_id"] = ExternalUserId;
        }
        return o;
    }
}

/// <summary>The parameters of <see cref="CreatorProgramme.RejectAsync"/>.</summary>
public sealed record RejectEarningParams
{
    /// <summary>Required: a <see cref="RejectReason"/> value.</summary>
    public string? ReasonCode { get; init; }

    /// <summary>Your own note, up to 300 characters (creators never see it; never logged).</summary>
    public string? Note { get; init; }
}

/// <summary>The parameters of <see cref="CreatorProgramme.ReverseAsync"/>.</summary>
public sealed record ReverseEarningParams
{
    /// <summary>Required: a <see cref="RejectReason"/> value.</summary>
    public string? ReasonCode { get; init; }

    /// <summary>Your own note, up to 300 characters (creators never see it; never logged).</summary>
    public string? Note { get; init; }
}

/// <summary>The parameters of <see cref="CreatorProgramme.HoldAsync"/>.</summary>
public sealed record HoldEarningParams
{
    /// <summary>Required: the extra hold days, 1 to 90 (at most 90 extra days in all).</summary>
    public int? Days { get; init; }

    /// <summary>Required: a <see cref="RejectReason"/> value.</summary>
    public string? ReasonCode { get; init; }

    /// <summary>Your own note, up to 300 characters (creators never see it; never logged).</summary>
    public string? Note { get; init; }
}

/// <summary>The parameters of <see cref="CreatorProgramme.MarkDeliveredAsync"/> and <see cref="CreatorProgramme.MarkGivenAsync"/>.</summary>
public sealed record MarkDeliveredParams
{
    /// <summary>Your own voucher or grant ID, up to 100 characters.</summary>
    public string? Reference { get; init; }
}

/// <summary>The parameters of <see cref="CreatorProgramme.MarkDeliveryFailedAsync"/>.</summary>
public sealed record MarkDeliveryFailedParams
{
    /// <summary>Required: a <see cref="DeliveryFailReason"/> value.</summary>
    public string? Reason { get; init; }

    /// <summary>Your own note (never logged).</summary>
    public string? Note { get; init; }
}

/// <summary>The parameters of <see cref="CreatorProgramme.LinkUserAsync"/>.</summary>
public sealed record LinkCreatorUserParams
{
    /// <summary>Required: your own user ID, 1 to 128 characters (never an email or phone number; never logged).</summary>
    public string? ExternalUserId { get; init; }

    /// <summary>A person Clikgate knows (<c>per_…</c>).</summary>
    public string? PersonId { get; init; }
}

/// <summary>The parameters of <see cref="CreatorProgramme.AddStatementAdjustmentAsync"/>.</summary>
public sealed record AddStatementAdjustmentParams
{
    /// <summary>Required: the statement month, <c>YYYY-MM</c>.</summary>
    public string? Month { get; init; }

    /// <summary>Required: the note, up to 300 characters (never logged).</summary>
    public string? Text { get; init; }

    /// <summary>A signed amount in minor units of the programme currency, shown on the statement only.</summary>
    public long? AmountMinor { get; init; }
}

/// <summary>The parameters of <see cref="CreatorProgramme.UpdateDecisionSettingsAsync"/>. Only the fields you set are sent.</summary>
public sealed record UpdateDecisionSettingsParams
{
    /// <summary><c>manual</c>, <c>automatic</c> or <c>business</c> (Business decides).</summary>
    public string? DecisionMode { get; init; }

    /// <summary>Business decides: days to decide, 1 to 90.</summary>
    public int? DecisionTimeoutDays { get; init; }

    /// <summary>Without a decision in time: <c>keep_waiting</c>, <c>approve</c> or <c>reject</c>.</summary>
    public string? DecisionTimeoutAction { get; init; }

    /// <summary>1 to 720: an in-app reward your server hasn't confirmed by then shows as overdue.</summary>
    public int? DeliveryOverdueHours { get; init; }
}

/// <summary>A milestone's reward beyond cash, for <see cref="CreatorMilestoneInput"/>.</summary>
public sealed record CreatorMilestoneRewardInput
{
    /// <summary>Required: <c>in_app</c> or <c>gift</c>.</summary>
    public string? Type { get; init; }

    /// <summary>Required: the label creators see, up to 80 characters.</summary>
    public string? Label { get; init; }

    /// <summary>In-app: your key for it.</summary>
    public string? RewardKey { get; init; }

    /// <summary>How many.</summary>
    public long? Quantity { get; init; }

    /// <summary>For your cost reports only.</summary>
    public long? ValueMinor { get; init; }

    /// <summary><c>server</c> or <c>manual</c>.</summary>
    public string? Delivery { get; init; }
}

/// <summary>
/// One milestone for <see cref="CreatorProgramme.UpdateMilestonesAsync"/>: after <see cref="Count"/> approved actions
/// of <see cref="Trigger"/>, give <see cref="AmountMinor"/> (money) or a <see cref="Reward"/> beyond cash, once per
/// creator. <see cref="Id"/> keeps an unchanged milestone.
/// </summary>
public sealed record CreatorMilestoneInput
{
    /// <summary>Keeps an unchanged milestone (<c>pml_…</c>).</summary>
    public string? Id { get; init; }

    /// <summary>Required: <c>paid_order</c>, <c>new_paying_customer</c>, <c>goal</c> (with <see cref="GoalKey"/>) or <c>install</c>.</summary>
    public string? Trigger { get; init; }

    /// <summary>With <c>goal</c>: the goal's key.</summary>
    public string? GoalKey { get; init; }

    /// <summary>Required: the number of approved actions.</summary>
    public long? Count { get; init; }

    /// <summary>Money, in minor units. Give this or <see cref="Reward"/>.</summary>
    public long? AmountMinor { get; init; }

    /// <summary>A reward beyond cash. Give this or <see cref="AmountMinor"/>.</summary>
    public CreatorMilestoneRewardInput? Reward { get; init; }
}

internal static class CreatorWire
{
    public static JsonObject Reason(string? code, string? note)
    {
        if (string.IsNullOrEmpty(code))
        {
            throw Errors.Local("invalid_argument", "ReasonCode is required: duplicate_customer, refunded, account_closed, terms_broken, not_eligible or other.", "reason_code");
        }
        var o = new JsonObject { ["reason_code"] = code };
        if (note is not null)
        {
            o["note"] = note;
        }
        return o;
    }

    public static JsonObject Reference(string? reference)
    {
        var o = new JsonObject();
        if (reference is not null)
        {
            o["reference"] = reference;
        }
        return o;
    }

    public static JsonObject Milestone(CreatorMilestoneInput m)
    {
        var o = new JsonObject();
        Put(o, "id", m.Id);
        Put(o, "trigger", m.Trigger);
        Put(o, "goal_key", m.GoalKey);
        if (m.Count is long count)
        {
            o["count"] = count;
        }
        if (m.AmountMinor is long amount)
        {
            o["amount_minor"] = amount;
        }
        if (m.Reward is { } r)
        {
            var ro = new JsonObject();
            Put(ro, "type", r.Type);
            Put(ro, "label", r.Label);
            Put(ro, "reward_key", r.RewardKey);
            if (r.Quantity is long q)
            {
                ro["quantity"] = q;
            }
            if (r.ValueMinor is long v)
            {
                ro["value_minor"] = v;
            }
            Put(ro, "delivery", r.Delivery);
            o["reward"] = ro;
        }
        return o;
    }

    private static void Put(JsonObject o, string key, string? value)
    {
        if (value is not null)
        {
            o[key] = value;
        }
    }
}
