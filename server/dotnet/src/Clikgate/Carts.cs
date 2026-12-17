using System.Collections.Generic;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Internal;

namespace Clikgate;

/// <summary>One cart event of <see cref="ReportCartEventsParams.Events"/>. Unset optional properties are not sent.</summary>
/// <example><code>new CartEvent { EventId = "cart-7f3a9c21", Type = "add_to_cart", ProductId = "sku_123", Quantity = 2, UnitAmountMinor = 450000, Currency = "NGN" }</code></example>
public sealed record CartEvent
{
    /// <summary>Your own ID for the event (8 to 64 letters, digits, <c>-</c> or <c>_</c>): an event sent again is applied once.</summary>
    public string? EventId { get; init; }

    /// <summary><c>add_to_cart</c>, <c>remove_from_cart</c>, <c>cart_viewed</c> or <c>checkout_started</c>.</summary>
    public string? Type { get; init; }

    /// <summary>Your product ID; needed for <c>add_to_cart</c> and <c>remove_from_cart</c>.</summary>
    public string? ProductId { get; init; }

    /// <summary>How many: 1 when not sent for <c>add_to_cart</c>, all of the product for <c>remove_from_cart</c>.</summary>
    public int? Quantity { get; init; }

    /// <summary>The price of one unit in minor units, with <see cref="Currency"/>.</summary>
    public long? UnitAmountMinor { get; init; }

    /// <summary>ISO 4217.</summary>
    public string? Currency { get; init; }

    /// <summary>
    /// When it happened: a <see cref="System.DateTimeOffset"/>, a <see cref="System.DateTime"/> (UTC or local; sent in
    /// UTC) or an RFC 3339 string (sent as given). Unset, it is now. Events older than 7 days are dropped.
    /// </summary>
    public object? OccurredAt { get; init; }

    internal JsonObject Wire(long nowMs)
    {
        var o = new JsonObject();
        Put(o, "event_id", EventId);
        Put(o, "type", Type);
        Put(o, "product_id", ProductId);
        if (Quantity is int q)
        {
            o["quantity"] = q;
        }
        if (UnitAmountMinor is long amount)
        {
            o["unit_amount_minor"] = amount;
        }
        Put(o, "currency", Currency);
        o["occurred_at"] = Installations.TimeWire(OccurredAt, nowMs, "occurred_at");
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

/// <summary>The fields of <see cref="Carts.ReportEventsAsync"/>. Unset properties are not sent.</summary>
/// <example><code>new ReportCartEventsParams { CustomerId = user.Id, Events = new[] { new CartEvent { EventId = eventId, Type = "add_to_cart", ProductId = "sku_123" } } }</code></example>
public sealed record ReportCartEventsParams
{
    /// <summary>Your customer ID for the signed-in customer (the one you identify users with). Never logged; refused in private mode.</summary>
    public string? CustomerId { get; init; }

    /// <summary>The click ID, when there is no customer ID (and in private mode).</summary>
    public string? ClickId { get; init; }

    /// <summary>The four-purpose consent object (<c>analytics</c>, <c>attribution</c>, <c>ad_user_data</c>, <c>ad_personalization</c>), as on goals.</summary>
    public IReadOnlyDictionary<string, object?>? Consent { get; init; }

    /// <summary>1 to 50 cart events.</summary>
    public IReadOnlyList<CartEvent>? Events { get; init; }
}

/// <summary>
/// Cart events from your server (scope <c>conversions:write</c>). They go to the same place as the website's cart
/// events: the customer's Customer Trail, their cart (what is in it now) and the flows that start on cart events. Cart
/// events are never goals, never charged and never on a meter. The customer ID is never logged.
/// </summary>
public sealed class Carts
{
    private readonly Core _core;

    internal Carts(Core core) => _core = core;

    /// <summary>
    /// Sends cart events. Send <see cref="ReportCartEventsParams.CustomerId"/> or <see cref="ReportCartEventsParams.ClickId"/>;
    /// in private mode the API refuses the customer ID (<see cref="PrivateModeFieldRejectedException"/>), so send the
    /// click ID there. Everything but "no events" is checked by the API.
    /// </summary>
    /// <example><code>var result = await clikgate.Carts.ReportEventsAsync(new ReportCartEventsParams
    /// {
    ///     CustomerId = user.Id,
    ///     Events = new[] { new CartEvent { EventId = eventId, Type = "add_to_cart", ProductId = "sku_123", Quantity = 2, UnitAmountMinor = 450000, Currency = "NGN" } },
    /// });
    /// // result.Accepted, result.NotStored</code></example>
    /// <exception cref="InvalidRequestException">No events (<c>invalid_argument</c>, nothing sent), or a 4xx.</exception>
    public async Task<CartEventsResult> ReportEventsAsync(ReportCartEventsParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var events = parameters?.Events;
        if (parameters is null || events is null || events.Count == 0)
        {
            throw Errors.Local("invalid_argument", "Send at least one cart event.", "events");
        }
        var now = _core.Requester.Clock.NowMilliseconds();
        var wire = new JsonArray();
        for (var i = 0; i < events.Count; i++)
        {
            var e = events[i];
            wire.Add((JsonNode)Installations.AtIndex(i, () => e is null ? throw Errors.Local("invalid_argument", "Each cart event must be a CartEvent.", "events") : e.Wire(now)));
        }
        var body = new JsonObject();
        if (parameters.CustomerId is not null)
        {
            body["customer_id"] = parameters.CustomerId;
        }
        if (parameters.ClickId is not null)
        {
            body["click_id"] = parameters.ClickId;
        }
        if (parameters.Consent is not null)
        {
            body["consent"] = Json.ToNode(parameters.Consent);
        }
        body["events"] = wire;
        var req = new ApiRequest("POST", "/v1/carts/events").WithBody(body).With(requestOptions);
        var (_, data, _) = await _core.Requester.RequestAsync(req, cancellationToken).ConfigureAwait(false);
        return new CartEventsResult(data as JsonObject);
    }
}

/// <summary>The answer of <see cref="Carts.ReportEventsAsync"/> (<c>object: "cart_events"</c>).</summary>
public sealed record CartEventsResult : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public CartEventsResult(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>cart_events</c>.</summary>
    public string? Object => Str("object");

    /// <summary>Events applied to the customer's cart and Customer Trail.</summary>
    public int? Accepted => Int("accepted");

    /// <summary>Events already applied (the same event ID).</summary>
    public int? Duplicates => Int("duplicates");

    /// <summary>Events not applied (too old, or missing what their type needs).</summary>
    public int? Dropped => Int("dropped");

    /// <summary>
    /// Why nothing was stored (<c>cart_signals_off</c>, <c>no_person</c>, <c>unknown_person</c>, <c>consent_denied</c>),
    /// or null. A string: new values may be added.
    /// </summary>
    public string? NotStored => Str("not_stored");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}
