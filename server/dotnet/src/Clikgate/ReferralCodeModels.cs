using System;
using System.Collections.Generic;
using System.Text.Json.Nodes;

namespace Clikgate;

/// <summary>
/// A referral code (<c>object: "referral_code"</c>): a custom code you made (<c>origin: "custom"</c>) or a programme's
/// own code for a referrer (<c>origin: "program"</c>, read-only here).
/// </summary>
public sealed record ReferralCode : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public ReferralCode(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The code's ID (<c>cod_…</c>).</summary>
    public string? Id => Str("id");

    /// <summary>The code people type, in upper case.</summary>
    public string? Code => Str("code");

    /// <summary><c>custom</c> (made by hand) or <c>program</c> (the programme's own code for a referrer).</summary>
    public string? Origin => Str("origin");

    /// <summary><c>active</c> or <c>disabled</c>.</summary>
    public string? Status => Str("status");

    /// <summary>The referral programme.</summary>
    public string? ProgramId => Str("program_id");

    /// <summary>Who the code belongs to.</summary>
    public ReferralCodeOwnerInfo? Owner => Object("owner", o => new ReferralCodeOwnerInfo(o));

    /// <summary>Your own label, else null.</summary>
    public string? Label => Str("label");

    /// <summary>The code works from this time; null for no start.</summary>
    public DateTimeOffset? ValidFrom => Time("valid_from");

    /// <summary>The code works until this time; null for no end.</summary>
    public DateTimeOffset? ValidUntil => Time("valid_until");

    /// <summary>The most uses; null for no limit.</summary>
    public long? MaxUses => Long("max_uses");

    /// <summary>The platforms the code works on (<c>ios</c>, <c>android</c>, <c>web</c>); empty for every platform.</summary>
    public IReadOnlyList<string> Platforms => Strings("platforms");

    /// <summary>The countries the code works in (ISO 3166-1 alpha-2); empty for every country.</summary>
    public IReadOnlyList<string> Countries => Strings("countries");

    /// <summary>Times the code was used.</summary>
    public long? Uses => Long("uses");

    /// <summary>The first use, else null.</summary>
    public DateTimeOffset? FirstUsedAt => Time("first_used_at");

    /// <summary>True after the first use: the code and programme can't change any more.</summary>
    public bool? Locked => Bool("locked");

    /// <summary>The code's short link.</summary>
    public string? LinkId => Str("link_id");

    /// <summary>The short link URL.</summary>
    public string? Url => Str("url");

    /// <summary>The programme's code URL for this code, else null.</summary>
    public string? CodeUrl => Str("code_url");

    /// <summary>The API path of the code's QR image.</summary>
    public string? QrPath => Str("qr_path");

    /// <summary>Who made the code; null for programme codes.</summary>
    public ReferralCodeCreator? CreatedBy => Object("created_by", o => new ReferralCodeCreator(o));

    /// <summary>Created.</summary>
    public DateTimeOffset? CreatedAt => Time("created_at");

    /// <summary>Last changed.</summary>
    public DateTimeOffset? UpdatedAt => Time("updated_at");

    /// <summary>The code's numbers; null when not sent.</summary>
    public ReferralCodeStats? Stats => Object("stats", o => new ReferralCodeStats(o));

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>Who a referral code belongs to (<c>owner</c> on <see cref="ReferralCode"/>).</summary>
public sealed record ReferralCodeOwnerInfo : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public ReferralCodeOwnerInfo(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>person</c>, <c>partner</c> or <c>campaign</c>.</summary>
    public string? Type => Str("type");

    /// <summary>The owner's referrer in the programme.</summary>
    public string? ReferrerId => Str("referrer_id");

    /// <summary>The partner, for a partner's code; else null.</summary>
    public string? PartnerId => Str("partner_id");

    /// <summary>The owner's name.</summary>
    public string? DisplayName => Str("display_name");
}

/// <summary>Who made a referral code (<c>created_by</c>).</summary>
public sealed record ReferralCodeCreator : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public ReferralCodeCreator(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The kind of creator, as the API sends it (e.g. <c>user</c>).</summary>
    public string? Type => Str("type");

    /// <summary>The creator's ID.</summary>
    public string? Id => Str("id");
}

/// <summary>A referral code's numbers (<c>stats</c>). Absent counters read as 0.</summary>
public sealed record ReferralCodeStats : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public ReferralCodeStats(JsonObject? raw)
        : base(raw) => ConfirmedRevenue = Objects("confirmed_revenue", o => new ReferralCodeRevenue(o));

    /// <summary>Times the code was used.</summary>
    public long Uses => Long("uses") ?? 0;

    /// <summary>Sign-ups that came through the code.</summary>
    public long SignUps => Long("sign_ups") ?? 0;

    /// <summary>Goals reached by the people who came through the code.</summary>
    public long Goals => Long("goals") ?? 0;

    /// <summary>New paying customers that came through the code.</summary>
    public long NewPayingCustomers => Long("new_paying_customers") ?? 0;

    /// <summary>Revenue from confirmed payments, one entry per currency.</summary>
    public IReadOnlyList<ReferralCodeRevenue> ConfirmedRevenue { get; }

    /// <inheritdoc/>
    public bool Equals(ReferralCodeStats? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}

/// <summary>Confirmed revenue in one currency, in minor units as on the wire.</summary>
public sealed record ReferralCodeRevenue : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public ReferralCodeRevenue(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>ISO 4217.</summary>
    public string? Currency => Str("currency");

    /// <summary>The amount in minor units.</summary>
    public long? AmountMinor => Long("amount_minor");
}

/// <summary>One page of referral codes (<c>object: "list"</c>).</summary>
public sealed record ReferralCodePage : WireRecord
{
    /// <summary>Wraps the page.</summary>
    public ReferralCodePage(JsonObject? raw)
        : base(raw) => Data = Objects("data", o => new ReferralCode(o));

    /// <summary>This page's codes.</summary>
    public IReadOnlyList<ReferralCode> Data { get; }

    /// <summary>True when another page follows.</summary>
    public bool HasMore => Bool("has_more") ?? false;

    /// <summary>The next page's cursor; null on the last page.</summary>
    public string? NextCursor => Str("next_cursor");

    /// <inheritdoc/>
    public bool Equals(ReferralCodePage? other) => base.Equals(other);

    /// <inheritdoc/>
    public override int GetHashCode() => base.GetHashCode();
}

/// <summary>Whether a code is free to use (<c>object: "referral_code_check"</c>). Nothing is made.</summary>
public sealed record ReferralCodeCheck : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public ReferralCodeCheck(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The code checked, as the API keeps it.</summary>
    public string? Code => Str("code");

    /// <summary>True when the code can be used.</summary>
    public bool? Available => Bool("available");

    /// <summary><c>taken</c> or <c>invalid</c> when not available; else null.</summary>
    public string? Reason => Str("reason");

    /// <summary>Words to show.</summary>
    public string? Message => Str("message");

    /// <summary>Free codes to offer instead, when not available.</summary>
    public IReadOnlyList<string> Suggestions => Strings("suggestions");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>A free 8-character code (<c>object: "referral_code_suggestion"</c>).</summary>
public sealed record ReferralCodeSuggestion : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public ReferralCodeSuggestion(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The code.</summary>
    public string? Code => Str("code");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}
