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

/// <summary>
/// Filters of <see cref="Customers.ListAsync"/>. Every property is optional; unset ones are not sent. Dates are
/// <c>YYYY-MM-DD</c> strings (or a <see cref="DateTime"/>, sent as its date).
/// </summary>
/// <example><code>new CustomerFilters { Status = ["repeat"], FirstSeenFrom = "2026-09-01", AppInstalled = true }</code></example>
public sealed record CustomerFilters
{
    /// <summary><c>new</c>, <c>first_time_buyer</c>, <c>repeat</c>, <c>inactive</c>.</summary>
    public IReadOnlyList<string>? Status { get; init; }

    /// <summary>Channel words (<c>instagram</c>, <c>whatsapp</c>, <c>direct</c>, …).</summary>
    public IReadOnlyList<string>? FirstChannel { get; init; }

    /// <summary>Campaigns of the first arrival.</summary>
    public IReadOnlyList<string>? CampaignId { get; init; }

    /// <summary>Links of the first arrival.</summary>
    public IReadOnlyList<string>? LinkId { get; init; }

    /// <summary>Partners or agents of the first arrival.</summary>
    public IReadOnlyList<string>? PartnerId { get; init; }

    /// <summary>Referred or not.</summary>
    public bool? Referred { get; init; }

    /// <summary>Referred by these referrers.</summary>
    public IReadOnlyList<string>? ReferrerId { get; init; }

    /// <summary>With your app (true) or without it (false).</summary>
    public bool? AppInstalled { get; init; }

    /// <summary><c>ios</c>, <c>android</c>, <c>web</c>.</summary>
    public IReadOnlyList<string>? Platform { get; init; }

    /// <summary>ISO country codes.</summary>
    public IReadOnlyList<string>? Country { get; init; }

    /// <summary>In this segment now (<c>seg_…</c>).</summary>
    public string? SegmentId { get; init; }

    /// <summary>With any of these tags (up to 20; compared without case).</summary>
    public IReadOnlyList<string>? Tag { get; init; }

    /// <summary>First seen on or after this day.</summary>
    public object? FirstSeenFrom { get; init; }

    /// <summary>First seen on or before this day.</summary>
    public object? FirstSeenTo { get; init; }

    /// <summary>Last active on or after this day.</summary>
    public object? LastActivityFrom { get; init; }

    /// <summary>Last active on or before this day.</summary>
    public object? LastActivityTo { get; init; }

    /// <summary>At least this many confirmed payments.</summary>
    public long? PaymentsMin { get; init; }

    /// <summary>At most this many confirmed payments.</summary>
    public long? PaymentsMax { get; init; }

    /// <summary>Paid so far at least this much (minor units).</summary>
    public long? PaidMinMinor { get; init; }

    /// <summary>Paid so far at most this much (minor units).</summary>
    public long? PaidMaxMinor { get; init; }

    internal JsonObject Wire()
    {
        var o = new JsonObject();
        void List(string key, IReadOnlyList<string>? v)
        {
            if (v is not null)
            {
                o[key] = new JsonArray(v.Select(x => (JsonNode?)JsonValue.Create(x)).ToArray());
            }
        }
        void Day(string key, object? v)
        {
            if (v is not null)
            {
                o[key] = v switch
                {
                    string s => s,
                    DateTime d => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    DateTimeOffset d => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    _ => Convert.ToString(v, CultureInfo.InvariantCulture),
                };
            }
        }
        void Num(string key, long? v)
        {
            if (v is long l)
            {
                o[key] = l;
            }
        }
        List("status", Status);
        List("first_channel", FirstChannel);
        List("campaign_id", CampaignId);
        List("link_id", LinkId);
        List("partner_id", PartnerId);
        if (Referred is bool referred)
        {
            o["referred"] = referred;
        }
        List("referrer_id", ReferrerId);
        if (AppInstalled is bool app)
        {
            o["app_installed"] = app;
        }
        List("platform", Platform);
        List("country", Country);
        if (SegmentId is not null)
        {
            o["segment_id"] = SegmentId;
        }
        List("tag", Tag);
        Day("first_seen_from", FirstSeenFrom);
        Day("first_seen_to", FirstSeenTo);
        Day("last_activity_from", LastActivityFrom);
        Day("last_activity_to", LastActivityTo);
        Num("payments_min", PaymentsMin);
        Num("payments_max", PaymentsMax);
        Num("paid_min_minor", PaidMinMinor);
        Num("paid_max_minor", PaidMaxMinor);
        return o;
    }
}

/// <summary>The parameters of <see cref="Customers.ListAsync"/> and <see cref="Customers.ListPageAsync"/>.</summary>
/// <example><code>new ListCustomersParams { Filters = new CustomerFilters { Status = ["repeat"] }, Sort = "-paid_minor", Limit = 50 }</code></example>
public sealed record ListCustomersParams
{
    /// <summary>One customer by your customer ID (an exact match; the only search). Sent in the body.</summary>
    public string? CustomerId { get; init; }

    /// <summary>The filters.</summary>
    public CustomerFilters? Filters { get; init; }

    /// <summary>Start from a saved view (<c>ctv_…</c>).</summary>
    public string? ViewId { get; init; }

    /// <summary><c>-last_activity_at</c> (default), <c>last_activity_at</c>, <c>-first_seen_at</c>, <c>first_seen_at</c>, <c>-paid_minor</c>, <c>paid_minor</c>, <c>-payments_count</c>, <c>payments_count</c>.</summary>
    public string? Sort { get; init; }

    /// <summary>1-100 per page (default 25).</summary>
    public int? Limit { get; init; }

    /// <summary>The previous page's <c>NextCursor</c> (<see cref="Customers.ListPageAsync"/> only).</summary>
    public string? Cursor { get; init; }

    internal JsonObject Wire(string? cursor)
    {
        var o = new JsonObject();
        if (CustomerId is not null)
        {
            o["customer_id"] = CustomerId;
        }
        if (Filters is not null)
        {
            o["filters"] = Filters.Wire();
        }
        if (ViewId is not null)
        {
            o["view_id"] = ViewId;
        }
        if (Sort is not null)
        {
            o["sort"] = Sort;
        }
        if (Limit is int l)
        {
            o["limit"] = l;
        }
        if (cursor is not null)
        {
            o["cursor"] = cursor;
        }
        return o;
    }
}

/// <summary>
/// The fields of <see cref="Customers.ExportAsync"/>: the list as the Customer Trail shows it. Unset properties are
/// not sent.
/// </summary>
/// <example><code>new ExportCustomersParams { Filters = new CustomerFilters { Status = ["repeat"], Tag = ["vip"] }, Columns = [ExportColumn.CUSTOMER_ID, ExportColumn.STATUS, ExportColumn.PAID_SO_FAR_MINOR, ExportColumn.CURRENCY] }</code></example>
public sealed record ExportCustomersParams
{
    /// <summary>One customer by your customer ID (an exact match). Sent in the body.</summary>
    public string? CustomerId { get; init; }

    /// <summary>On top of the saved view's filters.</summary>
    public CustomerFilters? Filters { get; init; }

    /// <summary>Start from a saved view (<c>ctv_…</c>).</summary>
    public string? ViewId { get; init; }

    /// <summary>
    /// 1-30 columns, in order (default <c>customer_id</c>, <c>status</c>, <c>first_channel</c>,
    /// <c>confirmed_payments</c>, <c>paid_so_far_minor</c>, <c>currency</c>), each sent as its wire value. Wins over
    /// <see cref="ColumnNames"/> when both are set.
    /// </summary>
    public IReadOnlyList<ExportColumn>? Columns { get; init; }

    /// <summary>Columns as wire strings, for a column this SDK version doesn't list in <see cref="ExportColumn"/> yet.</summary>
    public IReadOnlyList<string>? ColumnNames { get; init; }

    internal JsonObject Wire()
    {
        var o = new JsonObject();
        if (CustomerId is not null)
        {
            o["customer_id"] = CustomerId;
        }
        if (Filters is not null)
        {
            o["filters"] = Filters.Wire();
        }
        if (ViewId is not null)
        {
            o["view_id"] = ViewId;
        }
        if (Columns is not null)
        {
            o["columns"] = new JsonArray(Columns.Select(x => (JsonNode?)JsonValue.Create(x.ToWire())).ToArray());
        }
        else if (ColumnNames is not null)
        {
            o["columns"] = new JsonArray(ColumnNames.Select(x => (JsonNode?)JsonValue.Create(x)).ToArray());
        }
        return o;
    }
}

/// <summary>The options of <see cref="Customers.TimelineAsync"/>.</summary>
public sealed record CustomerTimelineParams
{
    /// <summary>Entries before this time: the previous page's <c>NextCursor</c> (a string), or a <see cref="DateTimeOffset"/>.</summary>
    public object? Before { get; init; }

    /// <summary>1-500 (default 100).</summary>
    public int? Limit { get; init; }
}

/// <summary>The parameters of <see cref="Segments.CreateAsync"/>.</summary>
/// <example><code>new CreateSegmentParams { Name = "Came through referrals", Rules = new Dictionary&lt;string, object?&gt; { ["match"] = "all", ["conditions"] = new[] { new Dictionary&lt;string, object?&gt; { ["type"] = "referred", ["value"] = true } } } }
/// new CreateSegmentParams { Name = "Beta testers", Kind = "manual" }   // a manual group: no rules</code></example>
public sealed record CreateSegmentParams
{
    /// <summary>Required: up to 80 characters.</summary>
    public string Name { get; init; } = string.Empty;

    /// <summary>
    /// <c>{match: "all" | "any", conditions: [...]}</c>, groups one level deep, up to 30 conditions. Sent as given.
    /// Required for a rules segment; leave it out for a manual group.
    /// </summary>
    public IReadOnlyDictionary<string, object?>? Rules { get; init; }

    /// <summary>Up to 300 characters.</summary>
    public string? Description { get; init; }

    /// <summary>
    /// <c>rules</c> (the default: members follow the rules) or <c>manual</c> (a group you add people to with
    /// <see cref="Segments.AddMembersAsync"/>). Not sent when null.
    /// </summary>
    public string? Kind { get; init; }

    internal JsonObject Wire()
    {
        var name = Requester.RequireId(Name, "name");
        if (Rules is null && Kind != "manual")
        {
            throw Errors.Local("invalid_argument", "Rules is required ({match, conditions}).", "rules");
        }
        var o = new JsonObject { ["name"] = name };
        if (Rules is not null)
        {
            o["rules"] = Json.ToNode(Rules);
        }
        if (Description is not null)
        {
            o["description"] = Description;
        }
        if (Kind is not null)
        {
            o["kind"] = Kind;
        }
        return o;
    }
}

/// <summary>
/// The changes of <see cref="Segments.UpdateAsync"/>. Only the properties you set are sent; a property set to null is
/// sent as null (<c>Description = null</c> clears the description).
/// </summary>
/// <example><code>new UpdateSegmentParams { Name = "Buying again soon" }</code></example>
public sealed record UpdateSegmentParams
{
    private readonly string? _name;
    private readonly string? _description;
    private readonly IReadOnlyDictionary<string, object?>? _rules;
    private readonly bool _hasName;
    private readonly bool _hasDescription;
    private readonly bool _hasRules;

    /// <summary>The new name.</summary>
    public string? Name
    {
        get => _name;
        init
        {
            _name = value;
            _hasName = true;
        }
    }

    /// <summary>The new description; null clears it.</summary>
    public string? Description
    {
        get => _description;
        init
        {
            _description = value;
            _hasDescription = true;
        }
    }

    /// <summary>The new rules.</summary>
    public IReadOnlyDictionary<string, object?>? Rules
    {
        get => _rules;
        init
        {
            _rules = value;
            _hasRules = true;
        }
    }

    internal JsonObject Wire()
    {
        var o = new JsonObject();
        if (_hasName)
        {
            o["name"] = _name;
        }
        if (_hasDescription)
        {
            o["description"] = _description;
        }
        if (_hasRules)
        {
            o["rules"] = Json.ToNode(_rules);
        }
        return o;
    }
}

/// <summary>
/// The Customer Trail: each customer's first arrival, everything they did since and what they have paid so far, by
/// your own customer ID. Customer IDs are always sent in the request body, never in a URL, and the SDK never logs them
/// or puts them in its own error messages. Growth plan and above.
/// </summary>
public sealed class Customers
{
    private readonly Core _core;

    internal Customers(Core core) => _core = core;

    private async Task<JsonObject?> CallAsync(ApiRequest req, CancellationToken ct)
    {
        var (_, data, _) = await _core.Requester.RequestAsync(req, ct).ConfigureAwait(false);
        return data as JsonObject;
    }

    private static JsonObject Body(string customerId) => new() { ["customer_id"] = Requester.RequireId(customerId, "customer_id") };

    /// <summary>
    /// Looks a customer up by your own customer ID (the one identify sent): their first arrival, status, payments so
    /// far, segments and attributes. Throws <see cref="NotFoundException"/> (<c>customer_not_found</c>) for an ID nobody
    /// identified.
    /// </summary>
    /// <example><code>var customer = await clikgate.Customers.GetAsync(user.Id);
    /// Console.WriteLine($"{customer.Status?.Name} {customer.PaidSoFar?.AmountMinor}");</code></example>
    public async Task<Customer> GetAsync(string customerId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("POST", "/v1/customers/lookup").WithBody(Body(customerId)).With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>One page of customers, filtered and sorted. The next page: the same parameters with <c>Cursor = page.NextCursor</c>.</summary>
    /// <example><code>var page = await clikgate.Customers.ListPageAsync(new ListCustomersParams { Filters = new CustomerFilters { Status = ["repeat"] }, Limit = 50 });</code></example>
    public async Task<CustomerPage> ListPageAsync(ListCustomersParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var p = parameters ?? new ListCustomersParams();
        return new(await CallAsync(new ApiRequest("POST", "/v1/customers/search").WithBody(p.Wire(p.Cursor)).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Every customer matching the filters, fetching pages lazily (each page is its own request).</summary>
    /// <example><code>await foreach (var c in clikgate.Customers.ListAsync(new ListCustomersParams { Filters = new CustomerFilters { SegmentId = "seg_01J…" } })) Console.WriteLine(c.CustomerId);</code></example>
    public async IAsyncEnumerable<Customer> ListAsync(ListCustomersParams? parameters = null, RequestOptions? requestOptions = null, [EnumeratorCancellation] CancellationToken cancellationToken = default)
    {
        var p = parameters ?? new ListCustomersParams();
        string? cursor = null;
        while (true)
        {
            var page = new CustomerPage(await CallAsync(new ApiRequest("POST", "/v1/customers/search").WithBody(p.Wire(cursor)).With(requestOptions), cancellationToken).ConfigureAwait(false));
            foreach (var c in page.Data)
            {
                yield return c;
            }
            if (!page.HasMore || string.IsNullOrEmpty(page.NextCursor))
            {
                yield break;
            }
            cursor = page.NextCursor;
        }
    }

    /// <summary>One page of a customer's timeline, newest first. The next page: <c>Before = page.NextCursor</c>.</summary>
    /// <example><code>var timeline = await clikgate.Customers.TimelineAsync(user.Id, new CustomerTimelineParams { Limit = 50 });
    /// foreach (var entry in timeline.Data) Console.WriteLine($"{entry.Day} {entry.Type}");</code></example>
    public async Task<CustomerTimeline> TimelineAsync(string customerId, CustomerTimelineParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var body = Body(customerId);
        if (parameters?.Before is { } before)
        {
            body["before"] = Dates.Format(before);
        }
        if (parameters?.Limit is int limit)
        {
            body["limit"] = limit;
        }
        return new(await CallAsync(new ApiRequest("POST", "/v1/customers/timeline").WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Sets up to 50 custom attributes on a customer; a null value removes one (it is sent as null). Names are short code
    /// names (<c>^[a-z][a-z0-9_]{0,39}$</c>); values are text up to 100 characters, numbers or true/false. The API
    /// refuses (<see cref="InvalidRequestException"/>, <c>attribute_not_allowed</c>) values that look like an email
    /// address, a phone number, a BVN or NIN, a card or bank account number, and names that name a person or contact
    /// details (<c>name</c>, <c>email</c>, <c>phone</c>, <c>address</c>, …). Never store names or contact details here.
    /// </summary>
    /// <example><code>await clikgate.Customers.SetAttributesAsync(user.Id, new Dictionary&lt;string, object?&gt; { ["plan"] = "gold", ["orders_this_year"] = 3, ["trial_source"] = null });</code></example>
    public async Task<Customer> SetAttributesAsync(string customerId, IReadOnlyDictionary<string, object?> attributes, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var body = Body(customerId);
        if (attributes is null)
        {
            throw Errors.Local("invalid_argument", "attributes must be a dictionary of attribute names to values.", "attributes");
        }
        var map = new JsonObject();
        foreach (var kv in attributes)
        {
            map[kv.Key] = Json.ToNode(kv.Value);
        }
        body["attributes"] = map;
        return new(await CallAsync(new ApiRequest("POST", "/v1/customers/attributes").WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Adds and removes a customer's tags in one call (up to 20 each per call, up to 50 per customer, 40 characters
    /// each). The API refuses (<see cref="InvalidRequestException"/>, <c>tag_not_allowed</c>) tags that look like an
    /// email address, a phone number or another contact detail. Never store names or contact details as tags.
    /// </summary>
    /// <example><code>var customer = await clikgate.Customers.SetTagsAsync(user.Id, add: ["vip"], remove: ["trial"]);
    /// Console.WriteLine(string.Join(", ", customer.Tags));</code></example>
    public async Task<Customer> SetTagsAsync(string customerId, IReadOnlyList<string>? add = null, IReadOnlyList<string>? remove = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var body = Body(customerId);
        if (add is not null)
        {
            body["add"] = new JsonArray(add.Select(x => (JsonNode?)JsonValue.Create(x)).ToArray());
        }
        if (remove is not null)
        {
            body["remove"] = new JsonArray(remove.Select(x => (JsonNode?)JsonValue.Create(x)).ToArray());
        }
        return new(await CallAsync(new ApiRequest("POST", "/v1/customers/tags").WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// The tags your customers have, most used first (up to 200), with how many customers have each (null when fewer
    /// than 10). No customer IDs. Find the customers with a tag with <see cref="CustomerFilters.Tag"/>.
    /// </summary>
    /// <example><code>var tags = await clikgate.Customers.ListTagsAsync();
    /// foreach (var t in tags.Data) Console.WriteLine($"{t.Tag} {t.CustomersText}");</code></example>
    public async Task<TagList> ListTagsAsync(RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", "/v1/customers/tags").With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>
    /// The Customer Trail as a CSV file: a saved view's filters with <c>Filters</c> on top, the customer ID search if
    /// any, and the columns in order. Returns the file's text. Recorded in your organisation's audit log (never the
    /// customer ID).
    /// </summary>
    /// <example><code>var csv = await clikgate.Customers.ExportAsync(new ExportCustomersParams { Columns = [ExportColumn.CUSTOMER_ID, ExportColumn.STATUS] });
    /// await File.WriteAllTextAsync("customers.csv", csv);</code></example>
    public async Task<string> ExportAsync(ExportCustomersParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var body = (parameters ?? new ExportCustomersParams()).Wire();
        var res = await _core.Requester.SendAsync(new ApiRequest("POST", "/v1/customers/export").WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false);
        return Encoding.UTF8.GetString(res.Body);
    }

    /// <summary>
    /// Deletes a customer from the Customer Trail: their trail, attributes and segment memberships go at once, and a
    /// confirmation record (without the ID) is kept. To erase their clicks, installs and goal events too, use
    /// <see cref="Privacy.CreateRequestAsync"/>.
    /// </summary>
    /// <example><code>var deletion = await clikgate.Customers.DeleteAsync(user.Id);</code></example>
    public async Task<CustomerDeletion> DeleteAsync(string customerId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("POST", "/v1/customer-deletions").WithBody(Body(customerId)).With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>A deletion's confirmation record.</summary>
    /// <example><code>var deletion = await clikgate.Customers.GetDeletionAsync("ctd_01J…");</code></example>
    public async Task<CustomerDeletion> GetDeletionAsync(string deletionId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = "/v1/customer-deletions/" + Requester.EncodePathSegment(Requester.RequireId(deletionId, "deletion_id"));
        return new(await CallAsync(new ApiRequest("GET", path).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }
}

/// <summary>
/// Segments: named groups of customers defined by rules, whose membership updates by itself, and manual groups you add
/// people to. Growth plan and above.
/// </summary>
public sealed class Segments
{
    private readonly Core _core;

    internal Segments(Core core) => _core = core;

    private static string PathOf(string segmentId) => "/v1/segments/" + Requester.EncodePathSegment(Requester.RequireId(segmentId, "segment_id"));

    private async Task<JsonObject?> CallAsync(ApiRequest req, CancellationToken ct)
    {
        var (_, data, _) = await _core.Requester.RequestAsync(req, ct).ConfigureAwait(false);
        return data as JsonObject;
    }

    /// <summary>Every segment, with the plan's limit and how many are used.</summary>
    /// <example><code>var segments = await clikgate.Segments.ListAsync();</code></example>
    public async Task<SegmentList> ListAsync(RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", "/v1/segments").With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>A segment. <see cref="Segment.Size"/> is null when fewer than 10 customers are in it.</summary>
    /// <example><code>var segment = await clikgate.Segments.GetAsync("seg_01J…");</code></example>
    public async Task<Segment> GetAsync(string segmentId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", PathOf(segmentId)).With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>Creates a segment from rules, or a manual group (<c>Kind = "manual"</c>, no rules) that you add people to.</summary>
    /// <example><code>var segment = await clikgate.Segments.CreateAsync(new CreateSegmentParams { Name = "Came through referrals", Rules = rules });
    /// var group = await clikgate.Segments.CreateAsync(new CreateSegmentParams { Name = "Beta testers", Kind = "manual" });</code></example>
    public async Task<Segment> CreateAsync(CreateSegmentParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var p = parameters ?? throw Errors.Local("invalid_argument", "The segment's parameters are required.", "name");
        return new(await CallAsync(new ApiRequest("POST", "/v1/segments").WithBody(p.Wire()).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Changes a segment's name, description or rules (only the properties you set).</summary>
    /// <example><code>await clikgate.Segments.UpdateAsync("seg_01J…", new UpdateSegmentParams { Description = null });</code></example>
    public async Task<Segment> UpdateAsync(string segmentId, UpdateSegmentParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(segmentId);
        var body = (parameters ?? new UpdateSegmentParams()).Wire();
        return new(await CallAsync(new ApiRequest("PATCH", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Deletes a segment. One that another segment uses can't be deleted (<see cref="ConflictException"/>, <c>segment_in_use</c>).</summary>
    /// <example><code>await clikgate.Segments.DeleteAsync("seg_01J…");</code></example>
    public async Task DeleteAsync(string segmentId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        await CallAsync(new ApiRequest("DELETE", PathOf(segmentId)).With(requestOptions), cancellationToken).ConfigureAwait(false);

    /// <summary>One page of a segment's members, newest first, with the exact <see cref="SegmentMemberPage.Total"/>.</summary>
    /// <example><code>var page = await clikgate.Segments.MembersPageAsync("seg_01J…", limit: 100);</code></example>
    public async Task<SegmentMemberPage> MembersPageAsync(string segmentId, int? limit = null, string? startingAfter = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(segmentId) + "/members";
        var query = new Dictionary<string, object?>();
        if (limit is int l)
        {
            query["limit"] = l;
        }
        if (startingAfter is not null)
        {
            query["starting_after"] = startingAfter;
        }
        return new(await CallAsync(new ApiRequest("GET", path, query).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Every member of a segment, fetching pages lazily.</summary>
    /// <example><code>await foreach (var m in clikgate.Segments.MembersAsync("seg_01J…")) Console.WriteLine(m.CustomerId);</code></example>
    public IAsyncEnumerable<SegmentMember> MembersAsync(string segmentId, int? limit = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        PathOf(segmentId);
        return Iterate(segmentId, limit, requestOptions, cancellationToken);
    }

    private async IAsyncEnumerable<SegmentMember> Iterate(string segmentId, int? limit, RequestOptions? requestOptions, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        string? cursor = null;
        while (true)
        {
            var page = await MembersPageAsync(segmentId, limit, cursor, requestOptions, cancellationToken).ConfigureAwait(false);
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

    /// <summary>
    /// Adds people to a manual group by your own customer IDs (1 to 1000 per call). IDs not in the Customer Trail are
    /// counted in <see cref="GroupMembersChange.NotFound"/>. A rules segment answers <see cref="ConflictException"/>
    /// (<c>not_a_manual_group</c>).
    /// </summary>
    /// <example><code>var change = await clikgate.Segments.AddMembersAsync("seg_01J…", new[] { user.Id });</code></example>
    public Task<GroupMembersChange> AddMembersAsync(string segmentId, IReadOnlyList<string> customerIds, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        ChangeMembersAsync(PathOf(segmentId) + "/members", customerIds, requestOptions, cancellationToken);

    /// <summary>Removes people from a manual group by your own customer IDs (1 to 1000 per call).</summary>
    /// <example><code>await clikgate.Segments.RemoveMembersAsync("seg_01J…", new[] { user.Id });</code></example>
    public Task<GroupMembersChange> RemoveMembersAsync(string segmentId, IReadOnlyList<string> customerIds, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        ChangeMembersAsync(PathOf(segmentId) + "/members/remove", customerIds, requestOptions, cancellationToken);

    private async Task<GroupMembersChange> ChangeMembersAsync(string path, IReadOnlyList<string>? customerIds, RequestOptions? requestOptions, CancellationToken cancellationToken)
    {
        if (customerIds is null || customerIds.Count == 0 || customerIds.Any(id => id is null))
        {
            throw Errors.Local("invalid_argument", "customer_ids must be a non-empty list of customer IDs.", "customer_ids");
        }
        var body = new JsonObject { ["customer_ids"] = new JsonArray(customerIds.Select(x => (JsonNode?)JsonValue.Create(x)).ToArray()) };
        return new(await CallAsync(new ApiRequest("POST", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>A segment's page: size history, joined and left in the last 7 and 30 days, sample members and where it is used.</summary>
    /// <example><code>var summary = await clikgate.Segments.SummaryAsync("seg_01J…");</code></example>
    public async Task<SegmentSummary> SummaryAsync(string segmentId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", PathOf(segmentId) + "/summary").With(requestOptions), cancellationToken).ConfigureAwait(false));
}

/// <summary>
/// Answers to the question blocks of your in-app messages: choices, ratings, short text (masked) and skips, by message
/// or by your own customer ID, and the results per question. Groups of 1 to 9 people are never shown as numbers.
/// </summary>
public sealed class QuestionAnswers
{
    private const string BasePath = "/v1/question-answers";
    private readonly Core _core;

    internal QuestionAnswers(Core core) => _core = core;

    private async Task<JsonObject?> CallAsync(ApiRequest req, CancellationToken ct)
    {
        var (_, data, _) = await _core.Requester.RequestAsync(req, ct).ConfigureAwait(false);
        return data as JsonObject;
    }

    private static Dictionary<string, object?> MessageQuery(string messageId) => new() { ["message_id"] = Requester.RequireId(messageId, "message_id") };

    /// <summary>One page of a message's answers, newest first. The next page: <c>startingAfter: page.NextCursor</c>.</summary>
    /// <example><code>var page = await clikgate.QuestionAnswers.ListPageAsync("iam_01J…", questionId: "q_size", limit: 200);</code></example>
    public async Task<QuestionAnswerPage> ListPageAsync(string messageId, string? questionId = null, int? limit = null, string? startingAfter = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var query = MessageQuery(messageId);
        if (questionId is not null)
        {
            query["question_id"] = questionId;
        }
        if (limit is int l)
        {
            query["limit"] = l;
        }
        if (startingAfter is not null)
        {
            query["starting_after"] = startingAfter;
        }
        return new(await CallAsync(new ApiRequest("GET", BasePath, query).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Every answer to a message, newest first, fetching pages lazily.</summary>
    /// <example><code>await foreach (var a in clikgate.QuestionAnswers.ListAsync("iam_01J…")) Console.WriteLine($"{a.QuestionId} {a.Rating}");</code></example>
    public IAsyncEnumerable<QuestionAnswer> ListAsync(string messageId, string? questionId = null, int? limit = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        MessageQuery(messageId);
        return Iterate(messageId, questionId, limit, requestOptions, cancellationToken);
    }

    private async IAsyncEnumerable<QuestionAnswer> Iterate(string messageId, string? questionId, int? limit, RequestOptions? requestOptions, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        string? cursor = null;
        while (true)
        {
            var page = await ListPageAsync(messageId, questionId, limit, cursor, requestOptions, cancellationToken).ConfigureAwait(false);
            foreach (var a in page.Data)
            {
                yield return a;
            }
            if (!page.HasMore || string.IsNullOrEmpty(page.NextCursor))
            {
                yield break;
            }
            cursor = page.NextCursor;
        }
    }

    /// <summary>
    /// One page of a customer's answers by your own customer ID (sent in the body, never in a URL), newest first. The
    /// next page: <c>startingAfter: page.NextCursor</c>.
    /// </summary>
    /// <example><code>var page = await clikgate.QuestionAnswers.LookupPageAsync(user.Id, messageId: "iam_01J…", limit: 50);</code></example>
    public async Task<QuestionAnswerPage> LookupPageAsync(string customerId, string? messageId = null, int? limit = null, string? startingAfter = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var body = new JsonObject { ["customer_id"] = Requester.RequireId(customerId, "customer_id") };
        if (messageId is not null)
        {
            body["message_id"] = messageId;
        }
        if (limit is int l)
        {
            body["limit"] = l;
        }
        if (startingAfter is not null)
        {
            body["starting_after"] = startingAfter;
        }
        return new(await CallAsync(new ApiRequest("POST", BasePath + "/lookup").WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Every answer of one customer, newest first, fetching pages lazily (each page is a POST with the previous page's
    /// cursor in the body).
    /// </summary>
    /// <example><code>await foreach (var a in clikgate.QuestionAnswers.LookupAsync(user.Id)) Console.WriteLine(a.MessageId);</code></example>
    public IAsyncEnumerable<QuestionAnswer> LookupAsync(string customerId, string? messageId = null, int? limit = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        Requester.RequireId(customerId, "customer_id");
        return IterateLookup(customerId, messageId, limit, requestOptions, cancellationToken);
    }

    private async IAsyncEnumerable<QuestionAnswer> IterateLookup(string customerId, string? messageId, int? limit, RequestOptions? requestOptions, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        string? cursor = null;
        while (true)
        {
            var page = await LookupPageAsync(customerId, messageId, limit, cursor, requestOptions, cancellationToken).ConfigureAwait(false);
            foreach (var a in page.Data)
            {
                yield return a;
            }
            if (!page.HasMore || string.IsNullOrEmpty(page.NextCursor))
            {
                yield break;
            }
            cursor = page.NextCursor;
        }
    }

    /// <summary>
    /// The results of a message's questions: responses, count and share per option, average rating, and the anonymous
    /// totals. Groups of 1 to 9 are null ("Fewer than 10").
    /// </summary>
    /// <example><code>var summary = await clikgate.QuestionAnswers.SummaryAsync("iam_01J…");
    /// foreach (var q in summary.Questions) Console.WriteLine($"{q.QuestionId} {q.ResponsesText}");</code></example>
    public async Task<QuestionSummary> SummaryAsync(string messageId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", BasePath + "/summary", MessageQuery(messageId)).With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>
    /// A message's answers as a CSV file; returns the file's text. The <c>text</c> column is filled only for Owners
    /// and Admins. Recorded in your organisation's audit log.
    /// </summary>
    /// <example><code>await File.WriteAllTextAsync("answers.csv", await clikgate.QuestionAnswers.ExportAsync("iam_01J…"));</code></example>
    public async Task<string> ExportAsync(string messageId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var res = await _core.Requester.SendAsync(new ApiRequest("GET", BasePath + "/export", MessageQuery(messageId)).With(requestOptions), cancellationToken).ConfigureAwait(false);
        return Encoding.UTF8.GetString(res.Body);
    }
}
