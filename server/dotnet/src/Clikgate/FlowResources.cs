using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Internal;

namespace Clikgate;

/// <summary>Shared helpers of the flow, website message, discount code list and customer import resources.</summary>
internal static class FlowWire
{
    /// <summary>A day as <c>YYYY-MM-DD</c>: a string (sent as given), a <c>DateOnly</c>, a <see cref="DateTime"/> or a <see cref="DateTimeOffset"/> (its date).</summary>
    public static string? Day(object? v) => v switch
    {
        null => null,
        string s => s,
#if NET6_0_OR_GREATER
        DateOnly d => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
#endif
        DateTime d => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
        DateTimeOffset d => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
        _ => throw Errors.Local("invalid_argument", "A date must be a YYYY-MM-DD string, a DateOnly, a DateTime or a DateTimeOffset.", "from"),
    };

    public static void Put(Dictionary<string, object?> query, string key, object? value)
    {
        if (value is not null)
        {
            query[key] = value;
        }
    }

    public static void Period(Dictionary<string, object?> query, object? from, object? to)
    {
        Put(query, "from", Day(from));
        Put(query, "to", Day(to));
    }

    public static JsonArray Strings(IEnumerable<string> values) => new(values.Select(x => (JsonNode?)JsonValue.Create(x)).ToArray());

    public static JsonObject? MapOf(IReadOnlyDictionary<string, object?>? map) => map is null ? null : Json.ToNode(map) as JsonObject;

    public static string Require(string? value, string name) => Requester.RequireId(value, name);

    public static JsonArray CustomerIds(IReadOnlyList<string>? customerIds)
    {
        if (customerIds is null || customerIds.Count == 0 || customerIds.Any(id => id is null))
        {
            throw Errors.Local("invalid_argument", "customer_ids must be a non-empty list of customer IDs.", "customer_ids");
        }
        return Strings(customerIds);
    }
}

/// <summary>The filters of <see cref="Flows.ListAsync"/> and <see cref="Flows.ListPageAsync"/>. Unset properties are not sent.</summary>
/// <example><code>new ListFlowsParams { Status = "live", Q = "welcome", From = "2026-11-17", To = "2026-12-16", Limit = 50 }</code></example>
public sealed record ListFlowsParams
{
    /// <summary><c>draft</c>, <c>waiting_for_approval</c>, <c>live</c>, <c>paused</c> or <c>archived</c>.</summary>
    public string? Status { get; init; }

    /// <summary>Flows whose name contains this text, in any case (1 to 100 characters).</summary>
    public string? Q { get; init; }

    /// <summary>The period's first day for the numbers: a <c>YYYY-MM-DD</c> string, a <c>DateOnly</c> or a <see cref="DateTime"/> (default: the last 30 days).</summary>
    public object? From { get; init; }

    /// <summary>The period's last day (as <see cref="From"/>).</summary>
    public object? To { get; init; }

    /// <summary>1-100 per page (default 25).</summary>
    public int? Limit { get; init; }

    /// <summary>The previous page's <c>NextCursor</c>.</summary>
    public string? StartingAfter { get; init; }

    /// <summary>The page before this cursor (<see cref="Flows.ListPageAsync"/> only).</summary>
    public string? EndingBefore { get; init; }

    internal Dictionary<string, object?> Query(string? startingAfter, bool endingBefore)
    {
        var q = new Dictionary<string, object?>();
        FlowWire.Put(q, "status", Status);
        FlowWire.Put(q, "q", Q);
        FlowWire.Period(q, From, To);
        FlowWire.Put(q, "limit", Limit);
        FlowWire.Put(q, "starting_after", startingAfter);
        if (endingBefore)
        {
            FlowWire.Put(q, "ending_before", EndingBefore);
        }
        return q;
    }
}

/// <summary>The fields of <see cref="Flows.CreateAsync"/>.</summary>
/// <example><code>new CreateFlowParams { Name = "Welcome series", TemplateKey = "welcome" }</code></example>
public sealed record CreateFlowParams
{
    /// <summary>Required.</summary>
    public string Name { get; init; } = string.Empty;

    /// <summary>A description.</summary>
    public string? Description { get; init; }

    /// <summary>The trigger and the steps, sent as given (the flow editor usually builds them). A step sent without an ID gets a new one.</summary>
    public IReadOnlyDictionary<string, object?>? Definition { get; init; }

    /// <summary>Start from a template.</summary>
    public string? TemplateKey { get; init; }

    internal JsonObject Wire()
    {
        var o = new JsonObject { ["name"] = FlowWire.Require(Name, "name") };
        if (Description is not null)
        {
            o["description"] = Description;
        }
        if (Definition is not null)
        {
            o["definition"] = FlowWire.MapOf(Definition);
        }
        if (TemplateKey is not null)
        {
            o["template_key"] = TemplateKey;
        }
        return o;
    }
}

/// <summary>The changes of <see cref="Flows.UpdateAsync"/>. Unset properties are not sent.</summary>
/// <example><code>new UpdateFlowParams { Name = "Welcome, shorter" }</code></example>
public sealed record UpdateFlowParams
{
    /// <summary>The new name.</summary>
    public string? Name { get; init; }

    /// <summary>The new description.</summary>
    public string? Description { get; init; }

    /// <summary>The new definition, sent as given.</summary>
    public IReadOnlyDictionary<string, object?>? Definition { get; init; }

    /// <summary>Where each step sits on the editor's canvas, sent as given.</summary>
    public IReadOnlyDictionary<string, object?>? Canvas { get; init; }

    internal JsonObject Wire()
    {
        var o = new JsonObject();
        if (Name is not null)
        {
            o["name"] = Name;
        }
        if (Description is not null)
        {
            o["description"] = Description;
        }
        if (Definition is not null)
        {
            o["definition"] = FlowWire.MapOf(Definition);
        }
        if (Canvas is not null)
        {
            o["canvas"] = FlowWire.MapOf(Canvas);
        }
        return o;
    }
}

/// <summary>The options of <see cref="Flows.CheckAsync"/> and <see cref="Flows.PublishAsync"/>.</summary>
/// <example><code>new PublishFlowParams { MovePolicy = "move_at_next_step", Note = "Shorter wait" }</code></example>
public sealed record PublishFlowParams
{
    /// <summary><c>stay</c> (people stay on their version) or <c>move_at_next_step</c>.</summary>
    public string? MovePolicy { get; init; }

    /// <summary>A note kept with the version.</summary>
    public string? Note { get; init; }

    internal JsonObject Wire()
    {
        var o = new JsonObject();
        if (MovePolicy is not null)
        {
            o["move_policy"] = MovePolicy;
        }
        if (Note is not null)
        {
            o["note"] = Note;
        }
        return o;
    }
}

/// <summary>
/// A period: <c>From</c> and <c>To</c> are days (a <c>YYYY-MM-DD</c> string, a <c>DateOnly</c> or a
/// <see cref="DateTime"/>) in the organisation's time zone; the default is the last 30 days.
/// </summary>
/// <example><code>new ReportPeriod { From = new DateOnly(2026, 11, 17), To = "2026-12-16" }</code></example>
public record ReportPeriod
{
    /// <summary>The first day.</summary>
    public object? From { get; init; }

    /// <summary>The last day.</summary>
    public object? To { get; init; }

    internal Dictionary<string, object?> Query()
    {
        var q = new Dictionary<string, object?>();
        FlowWire.Period(q, From, To);
        return q;
    }
}

/// <summary>
/// The options of <see cref="Flows.ResultsAsync"/> and <see cref="Flows.PerformanceAsync"/>, and of
/// <see cref="Flows.AbTestsAsync"/> and <see cref="Flows.BreakdownAsync"/> for one version: a period and a version.
/// </summary>
/// <example><code>new FlowReportParams { VersionId = "flv_01J…", From = "2026-11-17" }</code></example>
public sealed record FlowReportParams : ReportPeriod
{
    /// <summary>One version (<c>flv_…</c>); every version when unset.</summary>
    public string? VersionId { get; init; }
}

/// <summary>The options of <see cref="Flows.ExportAsync"/>.</summary>
/// <example><code>new FlowExportParams { Report = "steps", From = "2026-11-01" }</code></example>
public sealed record FlowExportParams : ReportPeriod
{
    /// <summary><c>results</c> (the default), <c>steps</c> or <c>ab_tests</c>.</summary>
    public string? Report { get; init; }

    /// <summary>One version (<c>flv_…</c>); every version when unset.</summary>
    public string? VersionId { get; init; }
}

/// <summary>The filters of <see cref="WebsiteMessages.ListAsync"/> and <see cref="WebsiteMessages.ListPageAsync"/>.</summary>
/// <example><code>new ListWebsiteMessagesParams { Status = "live", Q = "spring", Limit = 50 }</code></example>
public sealed record ListWebsiteMessagesParams
{
    /// <summary><c>draft</c>, <c>waiting_for_approval</c>, <c>scheduled</c>, <c>live</c>, <c>paused</c>, <c>ended</c> or <c>archived</c>.</summary>
    public string? Status { get; init; }

    /// <summary>Messages whose name contains this text, in any case (1 to 100 characters; <c>%</c> and <c>_</c> are plain characters).</summary>
    public string? Q { get; init; }

    /// <summary>1-100 per page (default 25).</summary>
    public int? Limit { get; init; }

    /// <summary>The previous page's <c>NextCursor</c>.</summary>
    public string? StartingAfter { get; init; }

    /// <summary>The page before this cursor (<see cref="WebsiteMessages.ListPageAsync"/> only).</summary>
    public string? EndingBefore { get; init; }

    internal Dictionary<string, object?> Query(string? startingAfter, bool endingBefore)
    {
        var q = new Dictionary<string, object?>();
        FlowWire.Put(q, "status", Status);
        FlowWire.Put(q, "q", Q);
        FlowWire.Put(q, "limit", Limit);
        FlowWire.Put(q, "starting_after", startingAfter);
        if (endingBefore)
        {
            FlowWire.Put(q, "ending_before", EndingBefore);
        }
        return q;
    }
}

/// <summary>
/// The fields of a website message, for <see cref="WebsiteMessages.UpdateAsync"/> (and, with the template and design
/// mode, <see cref="CreateWebsiteMessageParams"/>). Maps are sent as given (the layout description is the one in-app
/// messages use); unset properties are not sent.
/// </summary>
/// <example><code>new UpdateWebsiteMessageParams { ShowOnCheckout = true }</code></example>
public record UpdateWebsiteMessageParams
{
    /// <summary>The name.</summary>
    public string? Name { get; init; }

    /// <summary><c>top_bar</c>, <c>bottom_bar</c>, <c>popup</c>, <c>corner</c>, <c>inline</c> or <c>inline_carousel</c>.</summary>
    public string? Format { get; init; }

    /// <summary>The place on the page for inline formats.</summary>
    public string? PlaceKey { get; init; }

    /// <summary>The layout.</summary>
    public IReadOnlyDictionary<string, object?>? Content { get; init; }

    /// <summary>Translations by language.</summary>
    public IReadOnlyDictionary<string, object?>? Translations { get; init; }

    /// <summary>The default language.</summary>
    public string? DefaultLanguage { get; init; }

    /// <summary>Words used when a placeholder has no value.</summary>
    public IReadOnlyDictionary<string, object?>? PlaceholderFallbacks { get; init; }

    /// <summary>When it shows.</summary>
    public IReadOnlyDictionary<string, object?>? Trigger { get; init; }

    /// <summary>Who sees it.</summary>
    public IReadOnlyDictionary<string, object?>? Audience { get; init; }

    /// <summary>When it runs.</summary>
    public IReadOnlyDictionary<string, object?>? Schedule { get; init; }

    /// <summary>How often it shows.</summary>
    public IReadOnlyDictionary<string, object?>? Limits { get; init; }

    /// <summary>The A/B test.</summary>
    public IReadOnlyDictionary<string, object?>? Experiment { get; init; }

    /// <summary>Also show on checkout pages.</summary>
    public bool? ShowOnCheckout { get; init; }

    /// <summary>The domains it shows on.</summary>
    public IReadOnlyList<string>? Domains { get; init; }

    internal virtual JsonObject Wire()
    {
        var o = new JsonObject();
        void Text(string key, string? v)
        {
            if (v is not null)
            {
                o[key] = v;
            }
        }
        void Obj(string key, IReadOnlyDictionary<string, object?>? v)
        {
            if (v is not null)
            {
                o[key] = FlowWire.MapOf(v);
            }
        }
        Text("name", Name);
        Text("format", Format);
        Text("place_key", PlaceKey);
        Obj("content", Content);
        Obj("translations", Translations);
        Text("default_language", DefaultLanguage);
        Obj("placeholder_fallbacks", PlaceholderFallbacks);
        Obj("trigger", Trigger);
        Obj("audience", Audience);
        Obj("schedule", Schedule);
        Obj("limits", Limits);
        Obj("experiment", Experiment);
        if (ShowOnCheckout is bool show)
        {
            o["show_on_checkout"] = show;
        }
        if (Domains is not null)
        {
            o["domains"] = FlowWire.Strings(Domains);
        }
        return o;
    }
}

/// <summary>The fields of <see cref="WebsiteMessages.CreateAsync"/>: <c>Name</c> and <c>Format</c> are required.</summary>
/// <example><code>new CreateWebsiteMessageParams { Name = "Free delivery bar", Format = "top_bar", Content = content, Domains = ["shop.example.ng"] }</code></example>
public sealed record CreateWebsiteMessageParams : UpdateWebsiteMessageParams
{
    /// <summary>Start from a template.</summary>
    public string? TemplateId { get; init; }

    /// <summary><c>match_site</c>, <c>custom</c> or <c>image_banner</c>.</summary>
    public string? DesignMode { get; init; }

    internal override JsonObject Wire()
    {
        FlowWire.Require(Name, "name");
        FlowWire.Require(Format, "format");
        var o = base.Wire();
        if (TemplateId is not null)
        {
            o["template_id"] = TemplateId;
        }
        if (DesignMode is not null)
        {
            o["design_mode"] = DesignMode;
        }
        return o;
    }
}

/// <summary>The fields of <see cref="DiscountCodeLists.CreateAsync"/> and <see cref="DiscountCodeLists.UpdateAsync"/>. Unset properties are not sent.</summary>
/// <example><code>new DiscountCodeListParams { Name = "December 10% off", LowCodesAlert = 50 }</code></example>
public sealed record DiscountCodeListParams
{
    /// <summary>The name (required to create).</summary>
    public string? Name { get; init; }

    /// <summary>Alert when fewer codes than this are left.</summary>
    public int? LowCodesAlert { get; init; }

    internal JsonObject Wire()
    {
        var o = new JsonObject();
        if (Name is not null)
        {
            o["name"] = Name;
        }
        if (LowCodesAlert is int alert)
        {
            o["low_codes_alert"] = alert;
        }
        return o;
    }
}

/// <summary>A past payment of an imported customer.</summary>
/// <example><code>new ImportPayment(250000, "NGN", DateTimeOffset.Parse("2026-11-02T10:00:00Z"))</code></example>
/// <param name="AmountMinor">The amount in minor units.</param>
/// <param name="Currency">ISO 4217.</param>
/// <param name="PaidAt">When it was paid: a <see cref="DateTimeOffset"/>, a <see cref="DateTime"/> (UTC or local) or an RFC 3339 string.</param>
public sealed record ImportPayment(long AmountMinor, string Currency, object PaidAt)
{
    internal JsonObject Wire() => new()
    {
        ["amount_minor"] = AmountMinor,
        ["currency"] = Currency,
        ["paid_at"] = Dates.Format(PaidAt ?? throw Errors.Local("invalid_argument", "paid_at is required.", "paid_at")),
    };
}

/// <summary>
/// One existing customer for <see cref="CustomerImports.ImportRowsAsync"/>. Attributes follow the Customer Trail rules:
/// no names or contact details (<c>attribute_not_allowed</c>).
/// </summary>
/// <example><code>new ImportRow(user.Id) { CustomerSince = user.CreatedAt, Attributes = new Dictionary&lt;string, object?&gt; { ["plan"] = "gold" }, Payments = [new ImportPayment(250000, "NGN", paidAt)] }</code></example>
/// <param name="CustomerId">Your own customer ID (sent in the body, never logged).</param>
public sealed record ImportRow(string CustomerId)
{
    /// <summary>Since when they are your customer: a <see cref="DateTimeOffset"/>, a <see cref="DateTime"/> or an RFC 3339 string.</summary>
    public object? CustomerSince { get; init; }

    /// <summary>Custom attributes.</summary>
    public IReadOnlyDictionary<string, object?>? Attributes { get; init; }

    /// <summary>Past payments.</summary>
    public IReadOnlyList<ImportPayment>? Payments { get; init; }

    internal JsonObject Wire()
    {
        var o = new JsonObject { ["customer_id"] = CustomerId };
        if (CustomerSince is not null)
        {
            o["customer_since"] = Dates.Format(CustomerSince);
        }
        if (Attributes is not null)
        {
            o["attributes"] = FlowWire.MapOf(Attributes);
        }
        if (Payments is not null)
        {
            o["payments"] = new JsonArray(Payments.Select(p => (JsonNode?)p.Wire()).ToArray());
        }
        return o;
    }
}

/// <summary>
/// Flows: journeys people move through (waits, messages, splits, actions). Build them in the dashboard's flow editor;
/// from your server, add and remove people by your own customer ID, publish, pause and read the results. Needs the plan
/// that includes flows (<see cref="PermissionException"/> <c>flows_unavailable</c> otherwise). Customer IDs are sent in
/// the request body only and never logged. Counts of 1 to 9 people are null ("Fewer than 10").
/// </summary>
public sealed class Flows
{
    private const string BasePath = "/v1/flows";
    private readonly Core _core;

    internal Flows(Core core) => _core = core;

    private static string PathOf(string flowId) => BasePath + "/" + Requester.EncodePathSegment(Requester.RequireId(flowId, "flow_id"));

    private async Task<JsonObject?> CallAsync(ApiRequest req, CancellationToken ct)
    {
        var (_, data, _) = await _core.Requester.RequestAsync(req, ct).ConfigureAwait(false);
        return data as JsonObject;
    }

    private async Task<Flow> FlowAsync(ApiRequest req, CancellationToken ct) => new(await CallAsync(req, ct).ConfigureAwait(false));

    /// <summary>One page of flows with the period totals. The next page: <c>StartingAfter = page.NextCursor</c>.</summary>
    /// <example><code>var page = await clikgate.Flows.ListPageAsync(new ListFlowsParams { Status = "live" });</code></example>
    public async Task<FlowPage> ListPageAsync(ListFlowsParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var p = parameters ?? new ListFlowsParams();
        return new(await CallAsync(new ApiRequest("GET", BasePath, p.Query(p.StartingAfter, true)).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Every flow matching the filters, fetching pages lazily.</summary>
    /// <example><code>await foreach (var flow in clikgate.Flows.ListAsync(new ListFlowsParams { Status = "live" })) Console.WriteLine($"{flow.Name} {flow.PeopleInFlowText}");</code></example>
    public async IAsyncEnumerable<FlowListItem> ListAsync(ListFlowsParams? parameters = null, RequestOptions? requestOptions = null, [EnumeratorCancellation] CancellationToken cancellationToken = default)
    {
        var p = parameters ?? new ListFlowsParams();
        var cursor = p.StartingAfter;
        while (true)
        {
            var page = new FlowPage(await CallAsync(new ApiRequest("GET", BasePath, p.Query(cursor, false)).With(requestOptions), cancellationToken).ConfigureAwait(false));
            foreach (var f in page.Data)
            {
                yield return f;
            }
            if (!page.HasMore || string.IsNullOrEmpty(page.NextCursor))
            {
                yield break;
            }
            cursor = page.NextCursor;
        }
    }

    /// <summary>A flow, with its definition and approval.</summary>
    /// <example><code>var flow = await clikgate.Flows.GetAsync("flw_01J…");</code></example>
    public Task<Flow> GetAsync(string flowId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        FlowAsync(new ApiRequest("GET", PathOf(flowId)).With(requestOptions), cancellationToken);

    /// <summary>Creates a draft flow, empty, from a definition or from a template.</summary>
    /// <example><code>var flow = await clikgate.Flows.CreateAsync(new CreateFlowParams { Name = "Welcome series", TemplateKey = "welcome" });</code></example>
    public Task<Flow> CreateAsync(CreateFlowParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var p = parameters ?? throw Errors.Local("invalid_argument", "The flow's parameters are required.", "name");
        return FlowAsync(new ApiRequest("POST", BasePath).WithBody(p.Wire()).With(requestOptions), cancellationToken);
    }

    /// <summary>Changes a flow's draft (only the properties you set).</summary>
    /// <example><code>await clikgate.Flows.UpdateAsync("flw_01J…", new UpdateFlowParams { Name = "Welcome, shorter" });</code></example>
    public Task<Flow> UpdateAsync(string flowId, UpdateFlowParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId);
        return FlowAsync(new ApiRequest("PATCH", path).WithBody((parameters ?? new UpdateFlowParams()).Wire()).With(requestOptions), cancellationToken);
    }

    /// <summary>Archives a flow (<c>Status</c> <c>archived</c>).</summary>
    /// <example><code>await clikgate.Flows.ArchiveAsync("flw_01J…");</code></example>
    public Task<Flow> ArchiveAsync(string flowId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        FlowAsync(new ApiRequest("DELETE", PathOf(flowId)).With(requestOptions), cancellationToken);

    /// <summary>Checks the draft before publishing: problems, whether it needs approval, people at removed steps.</summary>
    /// <example><code>var check = await clikgate.Flows.CheckAsync("flw_01J…");
    /// if (!check.Ok) foreach (var p in check.Problems) Console.WriteLine(p.Message);</code></example>
    public async Task<FlowCheck> CheckAsync(string flowId, PublishFlowParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/check";
        return new(await CallAsync(new ApiRequest("POST", path).WithBody((parameters ?? new PublishFlowParams()).Wire()).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Publishes the draft (or asks for approval when your organisation needs one). <see cref="ConflictException"/>
    /// <c>live_flow_limit</c> when the plan's live flows are used up; <see cref="PermissionException"/>
    /// <c>publish_not_allowed</c> for a key that may not publish.
    /// </summary>
    /// <example><code>await clikgate.Flows.PublishAsync("flw_01J…", new PublishFlowParams { MovePolicy = "stay", Note = "Shorter wait" });</code></example>
    public Task<Flow> PublishAsync(string flowId, PublishFlowParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/publish";
        return FlowAsync(new ApiRequest("POST", path).WithBody((parameters ?? new PublishFlowParams()).Wire()).With(requestOptions), cancellationToken);
    }

    /// <summary>Approves a flow waiting for approval (<see cref="ConflictException"/> <c>not_waiting_for_approval</c> otherwise).</summary>
    /// <example><code>await clikgate.Flows.ApproveAsync("flw_01J…");</code></example>
    public Task<Flow> ApproveAsync(string flowId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        FlowAsync(new ApiRequest("POST", PathOf(flowId) + "/approve").With(requestOptions), cancellationToken);

    /// <summary>Rejects a flow waiting for approval, with the reason.</summary>
    /// <example><code>await clikgate.Flows.RejectAsync("flw_01J…", "Wrong discount");</code></example>
    public Task<Flow> RejectAsync(string flowId, string reason, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/reject";
        var body = new JsonObject { ["reason"] = FlowWire.Require(reason, "reason") };
        return FlowAsync(new ApiRequest("POST", path).WithBody(body).With(requestOptions), cancellationToken);
    }

    /// <summary>Pauses a live flow (<see cref="ConflictException"/> <c>flow_not_live</c> otherwise).</summary>
    /// <example><code>await clikgate.Flows.PauseAsync("flw_01J…");</code></example>
    public Task<Flow> PauseAsync(string flowId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        FlowAsync(new ApiRequest("POST", PathOf(flowId) + "/pause").With(requestOptions), cancellationToken);

    /// <summary>Resumes a paused flow (<see cref="ConflictException"/> <c>flow_not_paused</c> otherwise).</summary>
    /// <example><code>await clikgate.Flows.ResumeAsync("flw_01J…");</code></example>
    public Task<Flow> ResumeAsync(string flowId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        FlowAsync(new ApiRequest("POST", PathOf(flowId) + "/resume").With(requestOptions), cancellationToken);

    /// <summary>Copies a flow as a new draft; returns the copy.</summary>
    /// <example><code>var copy = await clikgate.Flows.DuplicateAsync("flw_01J…");</code></example>
    public Task<Flow> DuplicateAsync(string flowId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        FlowAsync(new ApiRequest("POST", PathOf(flowId) + "/duplicate").With(requestOptions), cancellationToken);

    /// <summary>Every version of a flow, newest first.</summary>
    /// <example><code>var versions = await clikgate.Flows.VersionsAsync("flw_01J…");</code></example>
    public async Task<FlowVersionList> VersionsAsync(string flowId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", PathOf(flowId) + "/versions").With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>One version of a flow, with its definition.</summary>
    /// <example><code>var version = await clikgate.Flows.GetVersionAsync("flw_01J…", "flv_01J…");</code></example>
    public async Task<FlowVersion> GetVersionAsync(string flowId, string versionId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/versions/" + Requester.EncodePathSegment(Requester.RequireId(versionId, "version_id"));
        return new(await CallAsync(new ApiRequest("GET", path).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Makes an older version the draft again.</summary>
    /// <example><code>await clikgate.Flows.RestoreVersionAsync("flw_01J…", "flv_01J…");</code></example>
    public Task<Flow> RestoreVersionAsync(string flowId, string versionId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/versions/" + Requester.EncodePathSegment(Requester.RequireId(versionId, "version_id")) + "/restore";
        return FlowAsync(new ApiRequest("POST", path).With(requestOptions), cancellationToken);
    }

    /// <summary>
    /// Adds people to a live flow that starts by hand, by your own customer IDs (1 to 10,000 per call, as identify sent
    /// them). The flow's entry checks still apply. <see cref="FlowPeopleResult.Unknown"/> counts the IDs Clikgate doesn't
    /// know. <see cref="ConflictException"/> <c>flow_not_live</c> or <c>flow_not_manual</c> otherwise.
    /// </summary>
    /// <example><code>var result = await clikgate.Flows.AddPeopleAsync("flw_01J…", new[] { user.Id });</code></example>
    public async Task<FlowPeopleResult> AddPeopleAsync(string flowId, IReadOnlyList<string> customerIds, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/people";
        var body = new JsonObject { ["customer_ids"] = FlowWire.CustomerIds(customerIds) };
        return new(await CallAsync(new ApiRequest("POST", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Adds the members of a segment (<c>seg_…</c>) to a live flow that starts by hand.</summary>
    /// <example><code>await clikgate.Flows.AddSegmentAsync("flw_01J…", "seg_01J…");</code></example>
    public async Task<FlowPeopleResult> AddSegmentAsync(string flowId, string segmentId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/people";
        var body = new JsonObject { ["segment_id"] = FlowWire.Require(segmentId, "segment_id") };
        return new(await CallAsync(new ApiRequest("POST", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Takes people out of a flow by your own customer IDs (1 to 10,000 per call).</summary>
    /// <example><code>await clikgate.Flows.RemovePeopleAsync("flw_01J…", new[] { user.Id });</code></example>
    public async Task<FlowPeopleResult> RemovePeopleAsync(string flowId, IReadOnlyList<string> customerIds, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/people/remove";
        var body = new JsonObject { ["customer_ids"] = FlowWire.CustomerIds(customerIds) };
        return new(await CallAsync(new ApiRequest("POST", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Takes everyone out of a flow.</summary>
    /// <example><code>await clikgate.Flows.RemoveEveryoneAsync("flw_01J…");</code></example>
    public async Task<FlowPeopleResult> RemoveEveryoneAsync(string flowId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/people/remove";
        return new(await CallAsync(new ApiRequest("POST", path).WithBody(new JsonObject { ["everyone"] = true }).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    // A FlowReportParams is a ReportPeriod with a version
    private static Dictionary<string, object?> ReportQuery(ReportPeriod? p)
    {
        var q = (p ?? new ReportPeriod()).Query();
        FlowWire.Put(q, "version_id", (p as FlowReportParams)?.VersionId);
        return q;
    }

    /// <summary>A flow's results for a period: totals, reasons, the trend and the lift against the control group.</summary>
    /// <example><code>var results = await clikgate.Flows.ResultsAsync("flw_01J…", new FlowReportParams { From = "2026-11-17", To = "2026-12-16" });
    /// Console.WriteLine($"{results.Totals?.Converted} {results.Lift?.Verdict}");</code></example>
    public async Task<FlowResults> ResultsAsync(string flowId, FlowReportParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/results";
        return new(await CallAsync(new ApiRequest("GET", path, ReportQuery(parameters)).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>The flow map for a period: each step's numbers and the arrows between steps.</summary>
    /// <example><code>var map = await clikgate.Flows.PerformanceAsync("flw_01J…");</code></example>
    public async Task<FlowPerformance> PerformanceAsync(string flowId, FlowReportParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/performance";
        return new(await CallAsync(new ApiRequest("GET", path, ReportQuery(parameters)).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Delivery counts per push step of the flow (sent by Clikgate), newest data included, with failures by reason.
    /// <paramref name="stepId"/> narrows it to one step.
    /// </summary>
    /// <example><code>var push = await clikgate.Flows.PushResultsAsync("flw_01J…");
    /// foreach (var step in push.Data) Console.WriteLine($"{step.StepId} {step.Delivered} {step.Opened}");</code></example>
    public async Task<FlowPushResults> PushResultsAsync(string flowId, string? stepId = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/push-results";
        var query = new Dictionary<string, object?>();
        FlowWire.Put(query, "step_id", stepId);
        return new(await CallAsync(new ApiRequest("GET", path, query).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// The flow's A/B tests (split and variants steps) for a period. Give a <see cref="FlowReportParams"/> as the period for
    /// one version of the flow.
    /// </summary>
    /// <example><code>var tests = await clikgate.Flows.AbTestsAsync("flw_01J…");</code></example>
    public async Task<FlowAbTests> AbTestsAsync(string flowId, ReportPeriod? period = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/ab-tests";
        return new(await CallAsync(new ApiRequest("GET", path, ReportQuery(period)).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>One A/B test's paths by a category (<c>source</c>, <c>campaign</c>, <c>platform</c>, <c>country</c>, …).</summary>
    /// <example><code>var rows = await clikgate.Flows.AbTestBreakdownAsync("flw_01J…", "stp_split_1", "platform");</code></example>
    public Task<AbTestBreakdown> AbTestBreakdownAsync(string flowId, string stepId, string category, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
        => AbTestBreakdownAsync(flowId, stepId, category, null, requestOptions, cancellationToken);

    /// <summary>One A/B test's paths by a category, for one version of the flow (<c>flv_…</c>; null for every version).</summary>
    /// <example><code>var rows = await clikgate.Flows.AbTestBreakdownAsync("flw_01J…", "stp_split_1", "platform", "flv_01J…", null, cancellationToken);</code></example>
    public async Task<AbTestBreakdown> AbTestBreakdownAsync(string flowId, string stepId, string category, string? versionId, RequestOptions? requestOptions, CancellationToken cancellationToken)
    {
        var path = PathOf(flowId) + "/ab-tests/" + Requester.EncodePathSegment(Requester.RequireId(stepId, "step_id")) + "/breakdown";
        var query = new Dictionary<string, object?> { ["category"] = FlowWire.Require(category, "category") };
        FlowWire.Put(query, "version_id", versionId);
        return new(await CallAsync(new ApiRequest("GET", path, query).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Picks the winning path of an A/B test step; everyone takes it from now on.</summary>
    /// <example><code>await clikgate.Flows.PickAbTestWinnerAsync("flw_01J…", "stp_split_1", "b");</code></example>
    public Task<Flow> PickAbTestWinnerAsync(string flowId, string stepId, string pathKey, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/ab-tests/" + Requester.EncodePathSegment(Requester.RequireId(stepId, "step_id")) + "/winner";
        var body = new JsonObject { ["path_key"] = FlowWire.Require(pathKey, "path_key") };
        return FlowAsync(new ApiRequest("POST", path).WithBody(body).With(requestOptions), cancellationToken);
    }

    /// <summary>A flow's results by a category for a period. Give a <see cref="FlowReportParams"/> as the period for one version.</summary>
    /// <example><code>var byCountry = await clikgate.Flows.BreakdownAsync("flw_01J…", "country");</code></example>
    public async Task<FlowBreakdown> BreakdownAsync(string flowId, string category, ReportPeriod? period = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/breakdown";
        var query = new Dictionary<string, object?> { ["category"] = FlowWire.Require(category, "category") };
        foreach (var kv in ReportQuery(period))
        {
            query[kv.Key] = kv.Value;
        }
        return new(await CallAsync(new ApiRequest("GET", path, query).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>A flow report as a CSV file (<c>results</c>, <c>steps</c> or <c>ab_tests</c>); returns the file's text. Never logged.</summary>
    /// <example><code>await File.WriteAllTextAsync("flow.csv", await clikgate.Flows.ExportAsync("flw_01J…", new FlowExportParams { Report = "steps" }));</code></example>
    public async Task<string> ExportAsync(string flowId, FlowExportParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(flowId) + "/export";
        var query = new Dictionary<string, object?>();
        FlowWire.Put(query, "report", parameters?.Report);
        FlowWire.Put(query, "version_id", parameters?.VersionId);
        foreach (var kv in (parameters ?? new FlowExportParams()).Query())
        {
            query[kv.Key] = kv.Value;
        }
        var res = await _core.Requester.SendAsync(new ApiRequest("GET", path, query).With(requestOptions), cancellationToken).ConfigureAwait(false);
        return Encoding.UTF8.GetString(res.Body);
    }
}

/// <summary>
/// Website messages: bars, pop-ups, corners and inline messages the web script shows on your website. Needs the plan
/// that includes them (<see cref="PermissionException"/> <c>website_messages_unavailable</c> otherwise). Counts of 1
/// to 9 people are null ("Fewer than 10").
/// </summary>
public sealed class WebsiteMessages
{
    private const string BasePath = "/v1/website-messages";
    private readonly Core _core;

    internal WebsiteMessages(Core core) => _core = core;

    private static string PathOf(string messageId) => BasePath + "/" + Requester.EncodePathSegment(Requester.RequireId(messageId, "message_id"));

    private async Task<JsonObject?> CallAsync(ApiRequest req, CancellationToken ct)
    {
        var (_, data, _) = await _core.Requester.RequestAsync(req, ct).ConfigureAwait(false);
        return data as JsonObject;
    }

    private async Task<WebsiteMessage> MessageAsync(ApiRequest req, CancellationToken ct) => new(await CallAsync(req, ct).ConfigureAwait(false));

    /// <summary>One page of website messages. The next page: <c>StartingAfter = page.NextCursor</c>.</summary>
    /// <example><code>var page = await clikgate.WebsiteMessages.ListPageAsync(new ListWebsiteMessagesParams { Status = "live" });</code></example>
    public async Task<WebsiteMessagePage> ListPageAsync(ListWebsiteMessagesParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var p = parameters ?? new ListWebsiteMessagesParams();
        return new(await CallAsync(new ApiRequest("GET", BasePath, p.Query(p.StartingAfter, true)).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Every website message matching the filters, fetching pages lazily.</summary>
    /// <example><code>await foreach (var m in clikgate.WebsiteMessages.ListAsync()) Console.WriteLine($"{m.Name} {m.Status}");</code></example>
    public async IAsyncEnumerable<WebsiteMessage> ListAsync(ListWebsiteMessagesParams? parameters = null, RequestOptions? requestOptions = null, [EnumeratorCancellation] CancellationToken cancellationToken = default)
    {
        var p = parameters ?? new ListWebsiteMessagesParams();
        var cursor = p.StartingAfter;
        while (true)
        {
            var page = new WebsiteMessagePage(await CallAsync(new ApiRequest("GET", BasePath, p.Query(cursor, false)).With(requestOptions), cancellationToken).ConfigureAwait(false));
            foreach (var m in page.Data)
            {
                yield return m;
            }
            if (!page.HasMore || string.IsNullOrEmpty(page.NextCursor))
            {
                yield break;
            }
            cursor = page.NextCursor;
        }
    }

    /// <summary>A website message.</summary>
    /// <example><code>var message = await clikgate.WebsiteMessages.GetAsync("iam_01J…");</code></example>
    public Task<WebsiteMessage> GetAsync(string messageId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        MessageAsync(new ApiRequest("GET", PathOf(messageId)).With(requestOptions), cancellationToken);

    /// <summary>Creates a draft website message.</summary>
    /// <example><code>var bar = await clikgate.WebsiteMessages.CreateAsync(new CreateWebsiteMessageParams { Name = "Free delivery bar", Format = "top_bar", Content = content });</code></example>
    public Task<WebsiteMessage> CreateAsync(CreateWebsiteMessageParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var p = parameters ?? throw Errors.Local("invalid_argument", "The message's parameters are required.", "name");
        return MessageAsync(new ApiRequest("POST", BasePath).WithBody(p.Wire()).With(requestOptions), cancellationToken);
    }

    /// <summary>Changes a website message (only the properties you set).</summary>
    /// <example><code>await clikgate.WebsiteMessages.UpdateAsync("iam_01J…", new UpdateWebsiteMessageParams { ShowOnCheckout = true });</code></example>
    public Task<WebsiteMessage> UpdateAsync(string messageId, UpdateWebsiteMessageParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(messageId);
        return MessageAsync(new ApiRequest("PATCH", path).WithBody((parameters ?? new UpdateWebsiteMessageParams()).Wire()).With(requestOptions), cancellationToken);
    }

    /// <summary>Archives a website message.</summary>
    /// <example><code>await clikgate.WebsiteMessages.ArchiveAsync("iam_01J…");</code></example>
    public Task<WebsiteMessage> ArchiveAsync(string messageId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        MessageAsync(new ApiRequest("DELETE", PathOf(messageId)).With(requestOptions), cancellationToken);

    /// <summary>Every published version of a website message, each with its snapshot.</summary>
    /// <example><code>var versions = await clikgate.WebsiteMessages.VersionsAsync("iam_01J…");</code></example>
    public async Task<WebsiteMessageVersionList> VersionsAsync(string messageId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", PathOf(messageId) + "/versions").With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>What stands in the way of publishing (errors block it; warnings don't).</summary>
    /// <example><code>var checks = await clikgate.WebsiteMessages.ChecksAsync("iam_01J…");</code></example>
    public async Task<WebsiteMessageChecks> ChecksAsync(string messageId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", PathOf(messageId) + "/checks").With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>Publishes (or asks for approval when your organisation needs one).</summary>
    /// <example><code>await clikgate.WebsiteMessages.PublishAsync("iam_01J…");</code></example>
    public Task<WebsiteMessage> PublishAsync(string messageId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) => ActionAsync(messageId, "publish", requestOptions, cancellationToken);

    /// <summary>Approves a message waiting for approval.</summary>
    /// <example><code>await clikgate.WebsiteMessages.ApproveAsync("iam_01J…");</code></example>
    public Task<WebsiteMessage> ApproveAsync(string messageId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) => ActionAsync(messageId, "approve", requestOptions, cancellationToken);

    /// <summary>Pauses a live message.</summary>
    /// <example><code>await clikgate.WebsiteMessages.PauseAsync("iam_01J…");</code></example>
    public Task<WebsiteMessage> PauseAsync(string messageId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) => ActionAsync(messageId, "pause", requestOptions, cancellationToken);

    /// <summary>Ends a message for good.</summary>
    /// <example><code>await clikgate.WebsiteMessages.EndAsync("iam_01J…");</code></example>
    public Task<WebsiteMessage> EndAsync(string messageId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) => ActionAsync(messageId, "end", requestOptions, cancellationToken);

    /// <summary>Copies a message as a new draft; returns the copy.</summary>
    /// <example><code>var copy = await clikgate.WebsiteMessages.DuplicateAsync("iam_01J…");</code></example>
    public Task<WebsiteMessage> DuplicateAsync(string messageId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) => ActionAsync(messageId, "duplicate", requestOptions, cancellationToken);

    private Task<WebsiteMessage> ActionAsync(string messageId, string action, RequestOptions? requestOptions, CancellationToken cancellationToken) =>
        MessageAsync(new ApiRequest("POST", PathOf(messageId) + "/" + action).With(requestOptions), cancellationToken);

    /// <summary>Rejects a message waiting for approval, with the reason.</summary>
    /// <example><code>await clikgate.WebsiteMessages.RejectAsync("iam_01J…", "Typo");</code></example>
    public Task<WebsiteMessage> RejectAsync(string messageId, string reason, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(messageId) + "/reject";
        var body = new JsonObject { ["reason"] = FlowWire.Require(reason, "reason") };
        return MessageAsync(new ApiRequest("POST", path).WithBody(body).With(requestOptions), cancellationToken);
    }

    /// <summary>Picks the winning variant of the message's A/B test.</summary>
    /// <example><code>await clikgate.WebsiteMessages.PickWinnerAsync("iam_01J…", "b");</code></example>
    public Task<WebsiteMessage> PickWinnerAsync(string messageId, string variant, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(messageId) + "/winner";
        var body = new JsonObject { ["variant"] = FlowWire.Require(variant, "variant") };
        return MessageAsync(new ApiRequest("POST", path).WithBody(body).With(requestOptions), cancellationToken);
    }

    /// <summary>A message's results for a period: totals, by variant and by page.</summary>
    /// <example><code>var results = await clikgate.WebsiteMessages.ResultsAsync("iam_01J…");
    /// Console.WriteLine($"{results.Totals?.Views} {results.Totals?.ClickRate}");</code></example>
    public async Task<WebsiteMessageResults> ResultsAsync(string messageId, ReportPeriod? period = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(messageId) + "/results";
        return new(await CallAsync(new ApiRequest("GET", path, (period ?? new ReportPeriod()).Query()).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>The message's A/B test by a category for a period.</summary>
    /// <example><code>var bySource = await clikgate.WebsiteMessages.AbBreakdownAsync("iam_01J…", "source");</code></example>
    public async Task<WebsiteMessageAbBreakdown> AbBreakdownAsync(string messageId, string category, ReportPeriod? period = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(messageId) + "/results/breakdown";
        var query = new Dictionary<string, object?> { ["category"] = FlowWire.Require(category, "category") };
        foreach (var kv in (period ?? new ReportPeriod()).Query())
        {
            query[kv.Key] = kv.Value;
        }
        return new(await CallAsync(new ApiRequest("GET", path, query).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }
}

/// <summary>
/// Discount code lists: codes a flow step gives out, each once. Answers give row numbers, never codes, and the SDK
/// never logs codes.
/// </summary>
public sealed class DiscountCodeLists
{
    private const string BasePath = "/v1/discount-code-lists";
    private readonly Core _core;

    internal DiscountCodeLists(Core core) => _core = core;

    private static string PathOf(string listId) => BasePath + "/" + Requester.EncodePathSegment(Requester.RequireId(listId, "list_id"));

    private async Task<JsonObject?> CallAsync(ApiRequest req, CancellationToken ct)
    {
        var (_, data, _) = await _core.Requester.RequestAsync(req, ct).ConfigureAwait(false);
        return data as JsonObject;
    }

    /// <summary>Every discount code list (not paged).</summary>
    /// <example><code>var lists = await clikgate.DiscountCodeLists.ListAsync();</code></example>
    public async Task<DiscountCodeListList> ListAsync(RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", BasePath).With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>A discount code list with its counts.</summary>
    /// <example><code>var list = await clikgate.DiscountCodeLists.GetAsync("dcl_01J…");</code></example>
    public async Task<DiscountCodeList> GetAsync(string listId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", PathOf(listId)).With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>Creates an empty discount code list (<c>Name</c> is required).</summary>
    /// <example><code>var list = await clikgate.DiscountCodeLists.CreateAsync(new DiscountCodeListParams { Name = "December 10% off", LowCodesAlert = 50 });</code></example>
    public async Task<DiscountCodeList> CreateAsync(DiscountCodeListParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        FlowWire.Require(parameters?.Name, "name");
        return new(await CallAsync(new ApiRequest("POST", BasePath).WithBody(parameters!.Wire()).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Changes a list's name or low-codes alert (only the properties you set).</summary>
    /// <example><code>await clikgate.DiscountCodeLists.UpdateAsync("dcl_01J…", new DiscountCodeListParams { LowCodesAlert = 20 });</code></example>
    public async Task<DiscountCodeList> UpdateAsync(string listId, DiscountCodeListParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(listId);
        return new(await CallAsync(new ApiRequest("PATCH", path).WithBody((parameters ?? new DiscountCodeListParams()).Wire()).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Deletes a discount code list.</summary>
    /// <example><code>await clikgate.DiscountCodeLists.DeleteAsync("dcl_01J…");</code></example>
    public async Task DeleteAsync(string listId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        await CallAsync(new ApiRequest("DELETE", PathOf(listId)).With(requestOptions), cancellationToken).ConfigureAwait(false);

    /// <summary>
    /// Adds codes to a list (1 to 10,000 per call, 1 to 64 characters each: letters, digits, <c>-</c>, <c>_</c>,
    /// <c>.</c>). Duplicates are skipped and counted; codes that look like an email address or a phone number are
    /// refused (<c>looks_personal</c>). Never logged.
    /// </summary>
    /// <example><code>var upload = await clikgate.DiscountCodeLists.AddCodesAsync("dcl_01J…", codes);
    /// Console.WriteLine($"{upload.Added} added, {upload.Duplicates} duplicates, {upload.Refused} refused");</code></example>
    public async Task<DiscountCodeUpload> AddCodesAsync(string listId, IReadOnlyList<string> codes, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(listId) + "/codes";
        if (codes is null || codes.Count == 0 || codes.Any(c => c is null))
        {
            throw Errors.Local("invalid_argument", "codes must be a non-empty list of codes.", "codes");
        }
        var body = new JsonObject { ["codes"] = FlowWire.Strings(codes) };
        return new(await CallAsync(new ApiRequest("POST", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }
}

/// <summary>
/// Customer imports: your existing customers and their past payments, sent from your server. The import runs in the
/// background; <see cref="GetAsync"/> gives its progress. Customer IDs, attributes and amounts are never logged.
/// </summary>
public sealed class CustomerImports
{
    private const string BasePath = "/v1/customer-imports";
    private readonly Core _core;

    internal CustomerImports(Core core) => _core = core;

    private async Task<JsonObject?> CallAsync(ApiRequest req, CancellationToken ct)
    {
        var (_, data, _) = await _core.Requester.RequestAsync(req, ct).ConfigureAwait(false);
        return data as JsonObject;
    }

    /// <summary>
    /// Imports 1 to 10,000 customers (with past payments) in one call. Attributes follow the Customer Trail rules: no
    /// names or contact details (<see cref="InvalidRequestException"/> <c>attribute_not_allowed</c>).
    /// </summary>
    /// <example><code>var import = await clikgate.CustomerImports.ImportRowsAsync(new[]
    /// {
    ///     new ImportRow(user.Id) { CustomerSince = user.CreatedAt, Payments = [new ImportPayment(250000, "NGN", paidAt)] },
    /// });</code></example>
    public async Task<CustomerImport> ImportRowsAsync(IReadOnlyList<ImportRow> rows, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        if (rows is null || rows.Count == 0 || rows.Any(r => r is null))
        {
            throw Errors.Local("invalid_argument", "rows must be a non-empty list of rows.", "rows");
        }
        var body = new JsonObject { ["rows"] = new JsonArray(rows.Select(r => (JsonNode?)r.Wire()).ToArray()) };
        return new(await CallAsync(new ApiRequest("POST", BasePath + "/rows").WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>The 20 newest imports (not paged).</summary>
    /// <example><code>var imports = await clikgate.CustomerImports.ListAsync();</code></example>
    public async Task<CustomerImportList> ListAsync(RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", BasePath).With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>An import and its progress.</summary>
    /// <example><code>var import = await clikgate.CustomerImports.GetAsync("cim_01J…");</code></example>
    public async Task<CustomerImport> GetAsync(string importId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = BasePath + "/" + Requester.EncodePathSegment(Requester.RequireId(importId, "import_id"));
        return new(await CallAsync(new ApiRequest("GET", path).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }
}
