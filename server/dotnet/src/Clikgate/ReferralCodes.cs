using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Internal;

namespace Clikgate;

/// <summary>
/// Custom referral codes: codes you make by hand inside a referral programme, for a person (by your own customer ID),
/// a partner, or a campaign with no person. Each has its own short link and QR code, optional dates, a use limit,
/// platforms and countries. The programme's own codes are listed too (<c>origin: "program"</c>) but are read-only here.
/// Every call needs custom referral codes turned on for your organisation (else a <see cref="PermissionException"/>
/// with <c>custom_referral_codes_unavailable</c>). Customer IDs and owner names are never logged.
/// </summary>
public sealed class ReferralCodes
{
    private const string BasePath = "/v1/referral-codes";
    private readonly Core _core;

    internal ReferralCodes(Core core) => _core = core;

    private static string PathOf(string codeId) => BasePath + "/" + Requester.EncodePathSegment(Requester.RequireId(codeId, "code_id"));

    private async Task<JsonObject?> CallAsync(ApiRequest req, CancellationToken ct)
    {
        var (_, data, _) = await _core.Requester.RequestAsync(req, ct).ConfigureAwait(false);
        return data as JsonObject;
    }

    /// <summary>
    /// Makes a custom referral code. Give a typed <see cref="CreateReferralCodeParams.Code"/> (4-20 letters and digits,
    /// kept in upper case) or <see cref="CreateReferralCodeParams.Generate"/> for an 8-character one. A code in use throws
    /// a <see cref="ConflictException"/> with <c>code_taken</c> (suggestions in <c>Raw</c>).
    /// </summary>
    /// <example><code>var code = await clikgate.ReferralCodes.CreateAsync(new CreateReferralCodeParams { ProgramId = programId, Owner = ReferralCodeOwner.Customer(user.Id), Code = "LAGOSFAIR", MaxUses = 500 });</code></example>
    public async Task<ReferralCode> CreateAsync(CreateReferralCodeParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var p = parameters ?? throw new ArgumentNullException(nameof(parameters));
        return new(await CallAsync(new ApiRequest("POST", BasePath).WithBody(p.Wire()).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>One page of referral codes.</summary>
    /// <example><code>var page = await clikgate.ReferralCodes.ListPageAsync(new ListReferralCodesParams { Status = "disabled", Limit = 50 });</code></example>
    public Task<ReferralCodePage> ListPageAsync(ListReferralCodesParams? parameters = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        PageAsync((parameters ?? new ListReferralCodesParams()).Query(), requestOptions, cancellationToken);

    private async Task<ReferralCodePage> PageAsync(Dictionary<string, object?> query, RequestOptions? requestOptions, CancellationToken ct) =>
        new(await CallAsync(new ApiRequest("GET", BasePath, query).With(requestOptions), ct).ConfigureAwait(false));

    /// <summary>Every referral code matching the filters, fetching pages lazily.</summary>
    /// <example><code>await foreach (var code in clikgate.ReferralCodes.ListAsync(new ListReferralCodesParams { ProgramId = programId, Origin = "custom" })) Console.WriteLine(code.Code);</code></example>
    public async IAsyncEnumerable<ReferralCode> ListAsync(ListReferralCodesParams? parameters = null, RequestOptions? requestOptions = null, [EnumeratorCancellation] CancellationToken cancellationToken = default)
    {
        var baseQuery = (parameters ?? new ListReferralCodesParams()).Query();
        string? cursor = null;
        while (true)
        {
            var q = new Dictionary<string, object?>(baseQuery);
            if (cursor is not null)
            {
                q["starting_after"] = cursor;
            }
            var page = await PageAsync(q, requestOptions, cancellationToken).ConfigureAwait(false);
            foreach (var code in page.Data)
            {
                yield return code;
            }
            if (!page.HasMore || string.IsNullOrEmpty(page.NextCursor))
            {
                yield break;
            }
            cursor = page.NextCursor;
        }
    }

    /// <summary>A referral code by ID.</summary>
    /// <example><code>var code = await clikgate.ReferralCodes.GetAsync("cod_01J…");</code></example>
    public async Task<ReferralCode> GetAsync(string codeId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("GET", PathOf(codeId)).With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>
    /// Changes a custom code. Only the properties you set are sent; <c>ValidFrom</c>, <c>ValidUntil</c>, <c>MaxUses</c>
    /// or <c>Label</c> set to null clears it. <c>Code</c> and <c>ProgramId</c> change only before the first use
    /// (<c>code_locked</c>), and a programme's own code can't change here (<c>program_code_read_only</c>).
    /// </summary>
    /// <example><code>await clikgate.ReferralCodes.UpdateAsync("cod_01J…", new UpdateReferralCodeParams { MaxUses = 1000, ValidUntil = null });</code></example>
    public async Task<ReferralCode> UpdateAsync(string codeId, UpdateReferralCodeParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = PathOf(codeId);
        var p = parameters ?? throw new ArgumentNullException(nameof(parameters));
        return new(await CallAsync(new ApiRequest("PATCH", path).WithBody(p.Wire()).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Disables a code (idempotent): it then answers like an unknown code everywhere. It is never deleted or given to anyone else.</summary>
    /// <example><code>await clikgate.ReferralCodes.DisableAsync("cod_01J…");</code></example>
    public async Task<ReferralCode> DisableAsync(string codeId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("POST", PathOf(codeId) + "/disable").With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>Enables a disabled code again (idempotent).</summary>
    /// <example><code>await clikgate.ReferralCodes.EnableAsync("cod_01J…");</code></example>
    public async Task<ReferralCode> EnableAsync(string codeId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("POST", PathOf(codeId) + "/enable").With(requestOptions), cancellationToken).ConfigureAwait(false));

    /// <summary>Whether a code is free to use, without making anything (3 suggestions when it isn't).</summary>
    /// <example><code>var check = await clikgate.ReferralCodes.CheckAsync("LAGOSFAIR");
    /// if (check.Available != true) Console.WriteLine(string.Join(", ", check.Suggestions));</code></example>
    public async Task<ReferralCodeCheck> CheckAsync(string code, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrEmpty(code))
        {
            throw Errors.Local("invalid_argument", "code must be a non-empty string.", "code");
        }
        var body = new JsonObject { ["code"] = code };
        return new(await CallAsync(new ApiRequest("POST", BasePath + "/check").WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>One free 8-character code to offer.</summary>
    /// <example><code>var suggestion = await clikgate.ReferralCodes.SuggestAsync();</code></example>
    public async Task<ReferralCodeSuggestion> SuggestAsync(RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        new(await CallAsync(new ApiRequest("POST", BasePath + "/generate").With(requestOptions), cancellationToken).ConfigureAwait(false));
}

/// <summary>
/// Who a referral code belongs to. Make one with <see cref="Customer"/>, <see cref="Referrer"/>, <see cref="Partner"/>,
/// <see cref="Campaign"/> or <see cref="CampaignReferrer"/>. An owner is found by your customer ID only, never by email
/// or phone. <see cref="ToString"/> never shows the customer ID or the display name.
/// </summary>
/// <example><code>ReferralCodeOwner.Customer(user.Id, "Ada")
/// ReferralCodeOwner.Campaign("Radio Lagos")</code></example>
public sealed record ReferralCodeOwner
{
    private ReferralCodeOwner(string type) => Type = type;

    /// <summary><c>person</c>, <c>partner</c> or <c>campaign</c>.</summary>
    public string Type { get; }

    /// <summary>Your customer ID (wire <c>customer_user_id</c>), for <see cref="Customer"/>.</summary>
    public string? CustomerId { get; private init; }

    /// <summary>The name shown for a new person, for <see cref="Customer"/>.</summary>
    public string? DisplayName { get; private init; }

    /// <summary>An existing referrer of the programme, for <see cref="Referrer"/> and <see cref="CampaignReferrer"/>.</summary>
    public string? ReferrerId { get; private init; }

    /// <summary>The partner, for <see cref="Partner"/>.</summary>
    public string? PartnerId { get; private init; }

    /// <summary>The new campaign owner's name, for <see cref="Campaign"/>.</summary>
    public string? Name { get; private init; }

    /// <summary>A person by your customer ID, found or made as a referrer of the programme.</summary>
    public static ReferralCodeOwner Customer(string customerId, string? displayName = null) => new("person") { CustomerId = customerId, DisplayName = displayName };

    /// <summary>An existing referrer of the programme.</summary>
    public static ReferralCodeOwner Referrer(string referrerId) => new("person") { ReferrerId = referrerId };

    /// <summary>A partner (a creator or agent).</summary>
    public static ReferralCodeOwner Partner(string partnerId) => new("partner") { PartnerId = partnerId };

    /// <summary>A new campaign owner with no person (radio, events, posters).</summary>
    public static ReferralCodeOwner Campaign(string name) => new("campaign") { Name = name };

    /// <summary>An existing campaign owner (its referrer ID).</summary>
    public static ReferralCodeOwner CampaignReferrer(string referrerId) => new("campaign") { ReferrerId = referrerId };

    /// <summary>The owner's kind only: customer IDs and names are never shown.</summary>
    public override string ToString() => "ReferralCodeOwner { Type = " + Type + " }";

    internal JsonObject Wire()
    {
        var o = new JsonObject { ["type"] = Type };
        if (CustomerId is not null || (Type == "person" && ReferrerId is null))
        {
            if (string.IsNullOrEmpty(CustomerId))
            {
                throw Errors.Local("invalid_argument", "The owner's customer ID must be a non-empty string.", "customer_id");
            }
            o["customer_user_id"] = CustomerId;
        }
        if (DisplayName is not null)
        {
            o["display_name"] = DisplayName;
        }
        if (ReferrerId is not null)
        {
            o["referrer_id"] = ReferrerId;
        }
        if (PartnerId is not null)
        {
            o["partner_id"] = PartnerId;
        }
        if (Name is not null)
        {
            o["name"] = Name;
        }
        return o;
    }
}

/// <summary>The parameters of <see cref="ReferralCodes.CreateAsync"/>. Set <see cref="Code"/> or <see cref="Generate"/>.</summary>
/// <example><code>new CreateReferralCodeParams { ProgramId = programId, Owner = ReferralCodeOwner.Customer(user.Id), Code = "LAGOSFAIR", ValidUntil = new DateTimeOffset(2027, 2, 1, 0, 0, 0, TimeSpan.Zero), MaxUses = 500 }</code></example>
public sealed record CreateReferralCodeParams
{
    /// <summary>Required: the referral programme.</summary>
    public string ProgramId { get; init; } = string.Empty;

    /// <summary>Required: who the code belongs to.</summary>
    public ReferralCodeOwner? Owner { get; init; }

    /// <summary>The code people type: 4-20 letters and digits, any case (the API keeps it in upper case).</summary>
    public string? Code { get; init; }

    /// <summary>True for an 8-character code Clikgate makes up (instead of <see cref="Code"/>).</summary>
    public bool? Generate { get; init; }

    /// <summary>The code works from this time: a <see cref="DateTimeOffset"/>, a <see cref="DateTime"/> (UTC or local) or an RFC 3339 string.</summary>
    public object? ValidFrom { get; init; }

    /// <summary>The code works until this time (as <see cref="ValidFrom"/>).</summary>
    public object? ValidUntil { get; init; }

    /// <summary>The most uses, 1 to 10,000,000.</summary>
    public int? MaxUses { get; init; }

    /// <summary><c>ios</c>, <c>android</c>, <c>web</c>; empty for every platform.</summary>
    public IReadOnlyList<string>? Platforms { get; init; }

    /// <summary>ISO 3166-1 alpha-2 codes; empty for every country.</summary>
    public IReadOnlyList<string>? Countries { get; init; }

    /// <summary>Your own label, up to 80 characters.</summary>
    public string? Label { get; init; }

    internal JsonObject Wire()
    {
        var programId = Requester.RequireId(ProgramId, "program_id");
        var owner = Owner ?? throw Errors.Local("invalid_argument", "owner is required.", "owner");
        var o = new JsonObject { ["program_id"] = programId, ["owner"] = owner.Wire() };
        if (Code is not null)
        {
            o["code"] = Code;
        }
        if (Generate is bool g)
        {
            o["generate"] = g;
        }
        if (ValidFrom is not null)
        {
            o["valid_from"] = ReferralCodeWire.Time(ValidFrom, "valid_from");
        }
        if (ValidUntil is not null)
        {
            o["valid_until"] = ReferralCodeWire.Time(ValidUntil, "valid_until");
        }
        if (MaxUses is int m)
        {
            o["max_uses"] = m;
        }
        if (Platforms is not null)
        {
            o["platforms"] = FlowWire.Strings(Platforms);
        }
        if (Countries is not null)
        {
            o["countries"] = FlowWire.Strings(Countries);
        }
        if (Label is not null)
        {
            o["label"] = Label;
        }
        return o;
    }
}

/// <summary>
/// The changes of <see cref="ReferralCodes.UpdateAsync"/>. Only the properties you set are sent; a property set to null
/// is sent as null (<c>ValidUntil = null</c> clears the end date; <c>ValidFrom</c>, <c>MaxUses</c> and <c>Label</c>
/// clear the same way).
/// </summary>
/// <example><code>new UpdateReferralCodeParams { MaxUses = 1000, Label = null }</code></example>
public sealed record UpdateReferralCodeParams
{
    private readonly ReferralCodeOwner? _owner;
    private readonly object? _validFrom;
    private readonly object? _validUntil;
    private readonly int? _maxUses;
    private readonly IReadOnlyList<string>? _platforms;
    private readonly IReadOnlyList<string>? _countries;
    private readonly string? _label;
    private readonly string? _code;
    private readonly string? _programId;
    private readonly bool _hasOwner;
    private readonly bool _hasValidFrom;
    private readonly bool _hasValidUntil;
    private readonly bool _hasMaxUses;
    private readonly bool _hasPlatforms;
    private readonly bool _hasCountries;
    private readonly bool _hasLabel;
    private readonly bool _hasCode;
    private readonly bool _hasProgramId;

    /// <summary>The new owner.</summary>
    public ReferralCodeOwner? Owner
    {
        get => _owner;
        init
        {
            _owner = value;
            _hasOwner = true;
        }
    }

    /// <summary>The new start (as <see cref="CreateReferralCodeParams.ValidFrom"/>); null clears it.</summary>
    public object? ValidFrom
    {
        get => _validFrom;
        init
        {
            _validFrom = value;
            _hasValidFrom = true;
        }
    }

    /// <summary>The new end; null clears it.</summary>
    public object? ValidUntil
    {
        get => _validUntil;
        init
        {
            _validUntil = value;
            _hasValidUntil = true;
        }
    }

    /// <summary>The new use limit, 1 to 10,000,000; null clears it.</summary>
    public int? MaxUses
    {
        get => _maxUses;
        init
        {
            _maxUses = value;
            _hasMaxUses = true;
        }
    }

    /// <summary>The new platforms; empty for every platform.</summary>
    public IReadOnlyList<string>? Platforms
    {
        get => _platforms;
        init
        {
            _platforms = value;
            _hasPlatforms = true;
        }
    }

    /// <summary>The new countries; empty for every country.</summary>
    public IReadOnlyList<string>? Countries
    {
        get => _countries;
        init
        {
            _countries = value;
            _hasCountries = true;
        }
    }

    /// <summary>The new label; null clears it.</summary>
    public string? Label
    {
        get => _label;
        init
        {
            _label = value;
            _hasLabel = true;
        }
    }

    /// <summary>The new code, before its first use only.</summary>
    public string? Code
    {
        get => _code;
        init
        {
            _code = value;
            _hasCode = true;
        }
    }

    /// <summary>The new programme, before the code's first use only (the owner must be in it too).</summary>
    public string? ProgramId
    {
        get => _programId;
        init
        {
            _programId = value;
            _hasProgramId = true;
        }
    }

    internal JsonObject Wire()
    {
        var o = new JsonObject();
        if (_hasOwner)
        {
            o["owner"] = _owner?.Wire();
        }
        if (_hasValidFrom)
        {
            o["valid_from"] = _validFrom is null ? null : ReferralCodeWire.Time(_validFrom, "valid_from");
        }
        if (_hasValidUntil)
        {
            o["valid_until"] = _validUntil is null ? null : ReferralCodeWire.Time(_validUntil, "valid_until");
        }
        if (_hasMaxUses)
        {
            o["max_uses"] = _maxUses;
        }
        if (_hasPlatforms)
        {
            o["platforms"] = _platforms is null ? null : FlowWire.Strings(_platforms);
        }
        if (_hasCountries)
        {
            o["countries"] = _countries is null ? null : FlowWire.Strings(_countries);
        }
        if (_hasLabel)
        {
            o["label"] = _label;
        }
        if (_hasCode)
        {
            o["code"] = _code;
        }
        if (_hasProgramId)
        {
            o["program_id"] = _programId;
        }
        return o;
    }
}

/// <summary>Filters for <see cref="ReferralCodes.ListAsync"/> and <see cref="ReferralCodes.ListPageAsync"/>. Unset properties are not sent.</summary>
/// <example><code>new ListReferralCodesParams { ProgramId = programId, Origin = "custom", Status = "active", Q = "lagos", Limit = 50 }</code></example>
public sealed record ListReferralCodesParams
{
    /// <summary>The referral programme.</summary>
    public string? ProgramId { get; init; }

    /// <summary><c>custom</c> or <c>program</c>.</summary>
    public string? Origin { get; init; }

    /// <summary><c>active</c> or <c>disabled</c>.</summary>
    public string? Status { get; init; }

    /// <summary><c>person</c>, <c>partner</c> or <c>campaign</c>.</summary>
    public string? OwnerType { get; init; }

    /// <summary>The owner's referrer.</summary>
    public string? ReferrerId { get; init; }

    /// <summary>The partner.</summary>
    public string? PartnerId { get; init; }

    /// <summary>Codes, labels or owner names containing this text.</summary>
    public string? Q { get; init; }

    /// <summary>Page size, 1-100.</summary>
    public int? Limit { get; init; }

    /// <summary><see cref="ReferralCodes.ListPageAsync"/> only: the cursor of the page to fetch.</summary>
    public string? StartingAfter { get; init; }

    /// <summary><see cref="ReferralCodes.ListPageAsync"/> only: fetch the page before this cursor.</summary>
    public string? EndingBefore { get; init; }

    internal Dictionary<string, object?> Query()
    {
        var q = new Dictionary<string, object?>();
        FlowWire.Put(q, "program_id", ProgramId);
        FlowWire.Put(q, "origin", Origin);
        FlowWire.Put(q, "status", Status);
        FlowWire.Put(q, "owner_type", OwnerType);
        FlowWire.Put(q, "referrer_id", ReferrerId);
        FlowWire.Put(q, "partner_id", PartnerId);
        FlowWire.Put(q, "q", Q);
        FlowWire.Put(q, "limit", Limit);
        FlowWire.Put(q, "starting_after", StartingAfter);
        FlowWire.Put(q, "ending_before", EndingBefore);
        return q;
    }
}

internal static class ReferralCodeWire
{
    /// <summary>A time as RFC 3339: a string as given, a date in UTC.</summary>
    public static string Time(object value, string param) => value switch
    {
        string s => s,
        DateTimeOffset d => Dates.Format(d),
        DateTime d when d.Kind != DateTimeKind.Unspecified => Dates.Format(d),
        DateTime => throw Errors.Local("invalid_argument", param + ": DateTime values must have DateTimeKind.Utc or Local (or use DateTimeOffset).", param),
        _ => throw Errors.Local("invalid_argument", param + " must be a DateTimeOffset, a DateTime or an RFC 3339 string.", param),
    };
}
