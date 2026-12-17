using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Internal;

namespace Clikgate;

/// <summary>
/// What a provider's answer to one push says (<see cref="Installations.PushResultFromApns"/>,
/// <see cref="Installations.PushResultFromFcm"/>). The helpers return plain strings, so compare with these constants.
/// </summary>
/// <example><code>if (Installations.PushResultFromApns(status, body) == PushResult.UNREGISTERED) { … }</code></example>
public static class PushResult
{
    /// <summary>The app was uninstalled: report it with <see cref="Installations.ReportUninstalledAsync"/>.</summary>
    public const string UNREGISTERED = "unregistered";

    /// <summary>The push was delivered: report it with <see cref="Installations.ReportStillInstalledAsync"/>.</summary>
    public const string DELIVERED = "delivered";

    /// <summary>Says nothing about the app (a bad token, a quota, a network problem): never report it.</summary>
    public const string OTHER = "other";
}

/// <summary>
/// The fields of <see cref="Installations.ReportUninstalledAsync"/>, <see cref="Installations.ReportStillInstalledAsync"/>
/// and <see cref="Installations.ReportNoPushTokenAsync"/>. Unset properties are not sent.
/// </summary>
/// <example><code>new ReportPushResultParams { AppId = appId, Provider = "apns" }</code></example>
public sealed record ReportPushResultParams
{
    /// <summary>The Clikgate app (<c>app_…</c>). Required.</summary>
    public string? AppId { get; init; }

    /// <summary>
    /// When the provider answered: a <see cref="DateTimeOffset"/>, a <see cref="DateTime"/> (UTC or local; sent in UTC)
    /// or an RFC 3339 string (sent as given). Unset, it is now.
    /// </summary>
    public object? ObservedAt { get; init; }

    /// <summary><c>apns</c> or <c>fcm</c> (not sent by <see cref="Installations.ReportNoPushTokenAsync"/>).</summary>
    public string? Provider { get; init; }

    /// <summary>The <c>id</c> (<c>ucr_…</c>) of the uninstall check request this answers.</summary>
    public string? CheckRequestId { get; init; }
}

/// <summary>
/// Options of <see cref="Installations.UpdateUninstallTrackingAsync"/>: only the settings you set change; at least one
/// is required.
/// </summary>
/// <example><code>new UpdateUninstallTrackingParams { Enabled = true, ServerReports = true, ClikgatePush = ClikgatePushChoice.Off }</code></example>
public sealed record UpdateUninstallTrackingParams
{
    /// <summary>Uninstall tracking for the app, on or off.</summary>
    public bool? Enabled { get; init; }

    /// <summary>Your server reports what its own pushes tell it.</summary>
    public bool? ServerReports { get; init; }

    /// <summary>Clikgate asks your server to check (the <c>installation.uninstall_check_requested</c> webhook).</summary>
    public bool? ServerCheckRequests { get; init; }

    /// <summary><c>on</c>, <c>off</c> or <c>follow_keys</c> (<see cref="ClikgatePushChoice"/>): Clikgate sends silent pushes with your uploaded push keys.</summary>
    public string? ClikgatePush { get; init; }
}

/// <summary>Who sends the silent pushes that check for uninstalls with your uploaded push keys.</summary>
public static class ClikgatePushChoice
{
    /// <summary>Clikgate sends them.</summary>
    public const string On = "on";

    /// <summary>Clikgate never sends them for this app.</summary>
    public const string Off = "off";

    /// <summary>On while the app has push keys (the default).</summary>
    public const string FollowKeys = "follow_keys";
}

/// <summary>One item of <see cref="Installations.ReportPushResultsAsync"/>. Unset optional properties are not sent.</summary>
/// <example><code>new PushResultItem { AppId = appId, InstallationId = installationId, Result = "unregistered", Provider = "apns" }</code></example>
public sealed record PushResultItem
{
    /// <summary>The Clikgate app (<c>app_…</c>). Required.</summary>
    public string? AppId { get; init; }

    /// <summary>The installation ID your server stored next to the device token. Required; never logged.</summary>
    public string? InstallationId { get; init; }

    /// <summary><c>unregistered</c>, <c>still_installed</c> or <c>no_push_token</c>, sent as given. Required.</summary>
    public string? Result { get; init; }

    /// <summary>When the provider answered (as <see cref="ReportPushResultParams.ObservedAt"/>). Unset, it is now.</summary>
    public object? ObservedAt { get; init; }

    /// <summary><c>apns</c> or <c>fcm</c>.</summary>
    public string? Provider { get; init; }

    /// <summary>The <c>id</c> (<c>ucr_…</c>) of the uninstall check request this answers.</summary>
    public string? CheckRequestId { get; init; }
}

/// <summary>
/// Uninstalls reported by your server (scope <c>installs:write</c>). Your server sends pushes with its own Apple push key
/// and Firebase service account; when Apple or Firebase answers that a device is gone, tell Clikgate. Clikgate never
/// receives a device token here, and no method takes one. Installation IDs are never logged and never put in the SDK's
/// error messages.
/// <para>
/// Store the installation ID next to each device token: read the <c>Clikgate-Installation</c> header
/// (<see cref="Installation.ParseHeader"/>) on the call where your app registers its push token.
/// </para>
/// </summary>
/// <example><code>
/// if (Installations.PushResultFromApns(status, body) == PushResult.UNREGISTERED)
/// {
///     await clikgate.Installations.ReportUninstalledAsync(installationId, new ReportPushResultParams { AppId = appId, Provider = "apns" });
/// }
/// </code></example>
public sealed class Installations
{
    /// <summary>The most items <see cref="ReportPushResultsAsync"/> takes in one call. The SDK never splits a batch on its own.</summary>
    public const int MaxItems = 500;

    private const string PushResultsPath = "/v1/installations/push-results";
    private static readonly string[] FcmUnregistered = ["unregistered", "not_found", "registration-token-not-registered"];
    private readonly Core _core;

    internal Installations(Core core) => _core = core;

    /// <summary>
    /// Reports that the app was uninstalled: Apple or Firebase answered that the device is gone (<c>result:
    /// "unregistered"</c>). The same uninstall reported again is <c>duplicate</c>, never a second uninstall.
    /// </summary>
    /// <example><code>var outcome = await clikgate.Installations.ReportUninstalledAsync(installationId, new ReportPushResultParams { AppId = appId, Provider = "apns" });
    /// // outcome.Outcome: applied, duplicate, stale, unknown_installation or route_off</code></example>
    /// <exception cref="InvalidRequestException">An empty installation ID or <c>AppId</c> (<c>invalid_argument</c>, nothing sent), or a 4xx.</exception>
    public Task<PushResultOutcome> ReportUninstalledAsync(string installationId, ReportPushResultParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        SingleAsync(installationId, "unregistered", parameters, withProvider: true, requestOptions, cancellationToken);

    /// <summary>Reports that a push was delivered, so the app is still installed (<c>result: "still_installed"</c>).</summary>
    /// <example><code>await clikgate.Installations.ReportStillInstalledAsync(installationId, new ReportPushResultParams { AppId = appId, Provider = "fcm", CheckRequestId = request.Id });</code></example>
    public Task<PushResultOutcome> ReportStillInstalledAsync(string installationId, ReportPushResultParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        SingleAsync(installationId, "still_installed", parameters, withProvider: true, requestOptions, cancellationToken);

    /// <summary>
    /// Reports that your server has no push token for this installation, so it can't check it (<c>result:
    /// "no_push_token"</c>). <see cref="ReportPushResultParams.Provider"/> is not sent.
    /// </summary>
    /// <example><code>await clikgate.Installations.ReportNoPushTokenAsync(installationId, new ReportPushResultParams { AppId = appId, CheckRequestId = request.Id });</code></example>
    public Task<PushResultOutcome> ReportNoPushTokenAsync(string installationId, ReportPushResultParams parameters, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        SingleAsync(installationId, "no_push_token", parameters, withProvider: false, requestOptions, cancellationToken);

    /// <summary>
    /// Reports up to 500 push results in one call. One bad item never fails the batch: each item's outcome says what
    /// happened, in order.
    /// </summary>
    /// <example><code>var results = await clikgate.Installations.ReportPushResultsAsync(new[]
    /// {
    ///     new PushResultItem { AppId = appId, InstallationId = a, Result = "unregistered", Provider = "apns" },
    ///     new PushResultItem { AppId = appId, InstallationId = b, Result = "still_installed", Provider = "apns", CheckRequestId = request.Id },
    /// });</code></example>
    /// <exception cref="InvalidRequestException">No items, an empty field (<c>invalid_argument</c>, with <see cref="InvalidRequestException.Index"/>) or more than 500 items (<c>too_many_items</c>); nothing is sent.</exception>
    public async Task<PushResults> ReportPushResultsAsync(IReadOnlyList<PushResultItem> items, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        if (items is null || items.Count == 0)
        {
            throw Errors.Local("invalid_argument", "Send at least one push result.", "items");
        }
        if (items.Count > MaxItems)
        {
            throw Errors.Local("too_many_items", "Send at most " + MaxItems.ToString(CultureInfo.InvariantCulture) + " push results per call.", "items");
        }
        var now = _core.Requester.Clock.NowMilliseconds();
        var wire = new JsonArray();
        for (var i = 0; i < items.Count; i++)
        {
            var item = items[i];
            wire.Add((JsonNode)AtIndex(i, () => item is null
                ? throw Errors.Local("invalid_argument", "Each push result must be a PushResultItem.", "items")
                : Item(item.InstallationId, item.Result, item.AppId, item.ObservedAt, item.Provider, item.CheckRequestId, now)));
        }
        return new PushResults(await SendAsync(wire, requestOptions, cancellationToken).ConfigureAwait(false));
    }

    /// <summary>An uninstall check request, with its status and the answers so far.</summary>
    /// <example><code>var request = await clikgate.Installations.GetCheckRequestAsync("ucr_01J…");
    /// // request.Status, request.AnsweredCount, request.InstallationsCount</code></example>
    public async Task<UninstallCheckRequest> GetCheckRequestAsync(string requestId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = "/v1/uninstall-check-requests/" + Requester.EncodePathSegment(Requester.RequireId(requestId, "request_id"));
        var (_, data, _) = await _core.Requester.RequestAsync(new ApiRequest("GET", path).With(requestOptions), cancellationToken).ConfigureAwait(false);
        return new UninstallCheckRequest(data as JsonObject);
    }

    /// <summary>The app's uninstall tracking status: the switch, each route and what arrived (scope <c>apps:read</c>).</summary>
    /// <example><code>var status = await clikgate.Installations.GetUninstallTrackingAsync(appId);
    /// // status.Routes.ServerReports, status.LastReportAt</code></example>
    public async Task<UninstallTrackingStatus> GetUninstallTrackingAsync(string appId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = "/v1/apps/" + Requester.EncodePathSegment(Requester.RequireId(appId, "app_id")) + "/uninstall-tracking";
        var (_, data, _) = await _core.Requester.RequestAsync(new ApiRequest("GET", path).With(requestOptions), cancellationToken).ConfigureAwait(false);
        return new UninstallTrackingStatus(data as JsonObject);
    }

    /// <summary>
    /// Turn uninstall tracking and its routes on or off for one app (scope <c>apps:manage</c>). Only the settings you set
    /// change. Returns the stored settings.
    /// </summary>
    /// <example><code>await clikgate.Installations.UpdateUninstallTrackingAsync(appId, new UpdateUninstallTrackingParams { Enabled = true, ServerReports = true });</code></example>
    /// <exception cref="InvalidRequestException">No setting, an empty app ID or a <c>ClikgatePush</c> other than on, off or follow_keys (<c>invalid_argument</c>, nothing sent), or a 4xx.</exception>
    public async Task<UninstallTrackingSettings> UpdateUninstallTrackingAsync(string appId, UpdateUninstallTrackingParams settings, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = "/v1/apps/" + Requester.EncodePathSegment(Requester.RequireId(appId, "app_id")) + "/sdk-settings";
        var body = new JsonObject { ["uninstall_tracking"] = TrackingBody(settings ?? new UpdateUninstallTrackingParams()) };
        var (_, data, _) = await _core.Requester.RequestAsync(new ApiRequest("PATCH", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false);
        var tracking = ((data as JsonObject)?["sdk_settings"] as JsonObject)?["uninstall_tracking"] as JsonObject;
        return new UninstallTrackingSettings(tracking);
    }

    internal static JsonObject TrackingBody(UpdateUninstallTrackingParams p)
    {
        var routes = new JsonObject();
        if (p.ServerReports is bool reports)
        {
            routes["server_reports"] = reports;
        }
        if (p.ServerCheckRequests is bool requests)
        {
            routes["server_check_requests"] = requests;
        }
        if (p.ClikgatePush is not null)
        {
            routes["clikgate_push"] = p.ClikgatePush switch
            {
                ClikgatePushChoice.On => JsonValue.Create(true),
                ClikgatePushChoice.Off => JsonValue.Create(false),
                ClikgatePushChoice.FollowKeys => null,
                _ => throw Errors.Local("invalid_argument", "clikgate_push must be on, off or follow_keys.", "clikgate_push"),
            };
        }
        var tracking = new JsonObject();
        if (p.Enabled is bool enabled)
        {
            tracking["enabled"] = enabled;
        }
        if (routes.Count > 0)
        {
            tracking["routes"] = routes;
        }
        if (tracking.Count == 0)
        {
            throw Errors.Local("invalid_argument", "Give at least one uninstall tracking setting.", "settings");
        }
        return tracking;
    }

    /// <summary>
    /// Reads Apple's answer to one push: <paramref name="status"/> is the HTTP status, <paramref name="body"/> the response
    /// body (a string, UTF-8 bytes, a <see cref="JsonNode"/>, a <see cref="JsonElement"/>, a dictionary, or null).
    /// <c>200</c> is <c>delivered</c>; <c>410</c> with reason <c>Unregistered</c> is <c>unregistered</c>; anything else (a
    /// <c>BadDeviceToken</c>, another reason, a body that isn't JSON) is <c>other</c>. Never throws.
    /// </summary>
    /// <example><code>if (Installations.PushResultFromApns((int)response.StatusCode, await response.Content.ReadAsStringAsync()) == PushResult.UNREGISTERED) { … }</code></example>
    public static string PushResultFromApns(int status, object? body = null)
    {
        if (status == 200)
        {
            return PushResult.DELIVERED;
        }
        if (status != 410)
        {
            return PushResult.OTHER;
        }
        return JsonOf(body) is JsonObject o && Json.Str(o["reason"]) == "Unregistered" ? PushResult.UNREGISTERED : PushResult.OTHER;
    }

    /// <summary>
    /// Reads Firebase's answer to one push. Null or <c>""</c> is a success (<c>delivered</c>). A string is an error code:
    /// <c>UNREGISTERED</c>, <c>NOT_FOUND</c> (any case) or <c>messaging/registration-token-not-registered</c> (with or
    /// without the <c>messaging/</c> prefix) is <c>unregistered</c>, any other code is <c>other</c>. A
    /// <see cref="JsonNode"/>, <see cref="JsonElement"/> or dictionary is the FCM HTTP v1 error body
    /// (<c>{"error": {"status": …, "details": [{"errorCode": …}]}}</c>). Never throws.
    /// </summary>
    /// <example><code>try
    /// {
    ///     await FirebaseMessaging.DefaultInstance.SendAsync(message);
    ///     await clikgate.Installations.ReportStillInstalledAsync(installationId, new ReportPushResultParams { AppId = appId, Provider = "fcm" });
    /// }
    /// catch (FirebaseMessagingException e) when (Installations.PushResultFromFcm(e.MessagingErrorCode?.ToString()) == PushResult.UNREGISTERED)
    /// {
    ///     await clikgate.Installations.ReportUninstalledAsync(installationId, new ReportPushResultParams { AppId = appId, Provider = "fcm" });
    /// }</code></example>
    public static string PushResultFromFcm(object? error = null)
    {
        switch (error)
        {
            case null:
                return PushResult.DELIVERED;
            case string s:
                return s.Length == 0 ? PushResult.DELIVERED : FcmCode(s);
        }
        if (JsonOf(error) is not JsonObject body)
        {
            return PushResult.OTHER;
        }
        if (body["error"] is not JsonObject inner)
        {
            return PushResult.OTHER;
        }
        if (inner["details"] is JsonArray details)
        {
            foreach (var detail in details)
            {
                if (detail is JsonObject d && Json.Str(d["errorCode"]) is string code)
                {
                    return FcmCode(code);
                }
            }
        }
        return Json.Str(inner["status"]) is string st ? FcmCode(st) : PushResult.OTHER;
    }

    /// <summary>A time as the API takes it: a date in UTC, a string as given; unset is the SDK clock's now.</summary>
    internal static string TimeWire(object? value, long nowMs, string param) => value switch
    {
        null => Dates.Format(DateTimeOffset.FromUnixTimeMilliseconds(nowMs)),
        string s => s,
        DateTimeOffset d => Dates.Format(d),
        DateTime d when d.Kind != DateTimeKind.Unspecified => Dates.Format(d),
        DateTime => throw Errors.Local("invalid_argument", param + ": DateTime values must have DateTimeKind.Utc or Local (or use DateTimeOffset).", param),
        _ => throw Errors.Local("invalid_argument", param + " must be a DateTimeOffset, a DateTime or an RFC 3339 string.", param),
    };

    /// <summary>Runs <paramref name="make"/>, setting the item's index on a local error.</summary>
    internal static T AtIndex<T>(int index, Func<T> make)
    {
        try
        {
            return make();
        }
        catch (InvalidRequestException e) when (e.HttpStatus is null)
        {
            e.Index = index;
            throw;
        }
    }

    private async Task<PushResultOutcome> SingleAsync(string installationId, string result, ReportPushResultParams parameters, bool withProvider, RequestOptions? requestOptions, CancellationToken ct)
    {
        var p = parameters ?? new ReportPushResultParams();
        var item = Item(installationId, result, p.AppId, p.ObservedAt, withProvider ? p.Provider : null, p.CheckRequestId, _core.Requester.Clock.NowMilliseconds());
        var results = new PushResults(await SendAsync(new JsonArray(item), requestOptions, ct).ConfigureAwait(false));
        return results.Results.Count > 0 ? results.Results[0] : new PushResultOutcome(null);
    }

    /// <summary>The wire item: the installation ID is checked first, then the app ID and the result.</summary>
    private static JsonObject Item(string? installationId, string? result, string? appId, object? observedAt, string? provider, string? checkRequestId, long nowMs)
    {
        var installation = NonEmpty(installationId, "installation_id");
        var app = NonEmpty(appId, "app_id");
        var o = new JsonObject
        {
            ["app_id"] = app,
            ["installation_id"] = installation,
            ["result"] = NonEmpty(result, "result"),
            ["observed_at"] = TimeWire(observedAt, nowMs, "observed_at"),
        };
        if (provider is not null)
        {
            o["provider"] = provider;
        }
        if (checkRequestId is not null)
        {
            o["check_request_id"] = checkRequestId;
        }
        return o;
    }

    private static string NonEmpty(string? value, string param) =>
        string.IsNullOrEmpty(value) ? throw Errors.Local("invalid_argument", param + " must be a non-empty string.", param) : value!;

    private static string FcmCode(string code)
    {
        var c = code.Trim().ToLowerInvariant();
        if (c.StartsWith("messaging/", StringComparison.Ordinal))
        {
            c = c.Substring("messaging/".Length);
        }
        return Array.IndexOf(FcmUnregistered, c) >= 0 ? PushResult.UNREGISTERED : PushResult.OTHER;
    }

    /// <summary>A body as JSON, or null when it isn't JSON.</summary>
    private static JsonNode? JsonOf(object? body)
    {
        try
        {
            return body switch
            {
                null => null,
                string s => JsonNode.Parse(s),
                byte[] bytes => JsonNode.Parse(Encoding.UTF8.GetString(bytes)),
                _ => Json.ToNode(body),
            };
        }
        catch (JsonException)
        {
            return null;
        }
        catch (ArgumentException)
        {
            return null;
        }
    }

    private async Task<JsonObject?> SendAsync(JsonArray results, RequestOptions? requestOptions, CancellationToken ct)
    {
        var req = new ApiRequest("POST", PushResultsPath).WithBody(new JsonObject { ["results"] = results }).With(requestOptions);
        var (_, data, _) = await _core.Requester.RequestAsync(req, ct).ConfigureAwait(false);
        return data as JsonObject;
    }
}

/// <summary>What happened to one reported push result. Never log <see cref="InstallationId"/>.</summary>
public sealed record PushResultOutcome : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public PushResultOutcome(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The item's position in the batch.</summary>
    public int? Index => Int("index");

    /// <summary>The installation ID as sent.</summary>
    public string? InstallationId => Str("installation_id");

    /// <summary><c>applied</c>, <c>duplicate</c>, <c>stale</c>, <c>unknown_installation</c> or <c>route_off</c>. A string: new values may be added.</summary>
    public string? Outcome => Str("outcome");
}

/// <summary>The answer of <see cref="Installations.ReportPushResultsAsync"/> (<c>object: "push_results"</c>): one outcome per item, in order.</summary>
public sealed record PushResults : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public PushResults(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>push_results</c>.</summary>
    public string? Object => Str("object");

    /// <summary>One outcome per item, in order.</summary>
    public IReadOnlyList<PushResultOutcome> Results => Objects("results", o => new PushResultOutcome(o));

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>
/// Installations for your server to check with its own silent push (<c>object: "uninstall_check_request"</c>), from
/// the <c>installation.uninstall_check_requested</c> webhook (<see cref="WebhookEvent.AsUninstallCheckRequest"/>) or
/// <see cref="Installations.GetCheckRequestAsync"/>. Installation IDs only: never device tokens or customer IDs. Fields
/// the webhook doesn't carry (<see cref="Status"/>, <see cref="Reason"/>, <see cref="SentAt"/>,
/// <see cref="InstallationsCount"/>, <see cref="AnsweredCount"/>) are null there.
/// </summary>
public sealed record UninstallCheckRequest : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public UninstallCheckRequest(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>uninstall_check_request</c>.</summary>
    public string? Object => Str("object");

    /// <summary>The request (<c>ucr_…</c>): send it as <c>CheckRequestId</c> with each answer.</summary>
    public string? Id => Str("id");

    /// <summary>The Clikgate app.</summary>
    public string? AppId => Str("app_id");

    /// <summary><c>ios</c> or <c>android</c>.</summary>
    public string? Platform => Str("platform");

    /// <summary>Answer before this time (24 hours after it was sent).</summary>
    public DateTimeOffset? RespondBy => Time("respond_by");

    /// <summary>The installations to check.</summary>
    public IReadOnlyList<UninstallCheckInstallation> Installations => Objects("installations", o => new UninstallCheckInstallation(o));

    /// <summary><c>open</c>, <c>answered</c>, <c>partly_answered</c> or <c>unanswered</c>; null in the webhook.</summary>
    public string? Status => Str("status");

    /// <summary><c>schedule</c> or <c>referral_hold</c>; null in the webhook.</summary>
    public string? Reason => Str("reason");

    /// <summary>When it was sent; null in the webhook.</summary>
    public DateTimeOffset? SentAt => Time("sent_at");

    /// <summary>How many installations it asks about; null in the webhook.</summary>
    public int? InstallationsCount => Int("installations_count");

    /// <summary>How many your server answered; null in the webhook.</summary>
    public int? AnsweredCount => Int("answered_count");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>The routes that find uninstalls (results merge: one uninstall per installation, the earliest time wins).</summary>
public sealed record UninstallRoutes : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public UninstallRoutes(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>Your server reports what its own pushes tell it.</summary>
    public bool? ServerReports => Bool("server_reports");

    /// <summary>Clikgate asks your server to check (the <c>installation.uninstall_check_requested</c> webhook).</summary>
    public bool? ServerCheckRequests => Bool("server_check_requests");

    /// <summary>
    /// Clikgate sends the silent pushes with your uploaded push keys. In settings: true, false, or null (never chosen: on
    /// while the app has push keys). In the status: whether it is on now.
    /// </summary>
    public bool? ClikgatePush => Bool("clikgate_push");

    /// <summary>Status only: the stored choice (null when never chosen).</summary>
    public bool? ClikgatePushChoice => Bool("clikgate_push_choice");
}

/// <summary>An app's uninstall tracking settings, as stored (<see cref="Installations.UpdateUninstallTrackingAsync"/>).</summary>
public sealed record UninstallTrackingSettings : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public UninstallTrackingSettings(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>Uninstall tracking is on.</summary>
    public bool? Enabled => Bool("enabled");

    /// <summary>The routes.</summary>
    public UninstallRoutes Routes => new(Map("routes"));
}

/// <summary>An app's uninstall tracking status (<see cref="Installations.GetUninstallTrackingAsync"/>).</summary>
public sealed record UninstallTrackingStatus : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public UninstallTrackingStatus(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>uninstall_tracking_status</c>.</summary>
    public string? Object => Str("object");

    /// <summary>The Clikgate app.</summary>
    public string? AppId => Str("app_id");

    /// <summary>Uninstall tracking is on.</summary>
    public bool? Enabled => Bool("enabled");

    /// <summary>Each route, and whether Clikgate's own pushes are on now.</summary>
    public UninstallRoutes Routes => new(Map("routes"));

    /// <summary>The app has push keys in this mode.</summary>
    public bool? HasPushCredentials => Bool("has_push_credentials");

    /// <summary>A webhook endpoint names <c>installation.uninstall_check_requested</c>.</summary>
    public bool? WebhookSubscribed => Bool("webhook_subscribed");

    /// <summary>When your server last reported.</summary>
    public DateTimeOffset? LastReportAt => Time("last_report_at");

    /// <summary>When Clikgate last asked your server.</summary>
    public DateTimeOffset? LastRequestAt => Time("last_request_at");

    /// <summary>Requests are paused after 3 unanswered in a row.</summary>
    public bool? RequestsPaused => Bool("requests_paused");

    /// <summary>Requests still waiting for answers.</summary>
    public int? OpenRequests => Int("open_requests");

    /// <summary>The share of asked installations answered in the last 7 days; null when none were asked.</summary>
    public double? AnswerRate7d => Double("answer_rate_7d");

    /// <summary>Uninstalls of the last 30 days by the route that found them.</summary>
    public IReadOnlyDictionary<string, long> UninstallsBySource30d => Longs("uninstalls_by_source_30d");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>One installation of an <see cref="UninstallCheckRequest"/>. <see cref="Answered"/> and <see cref="Result"/> come from <see cref="Installations.GetCheckRequestAsync"/>.</summary>
public sealed record UninstallCheckInstallation : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public UninstallCheckInstallation(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The installation ID. Never log it.</summary>
    public string? InstallationId => Str("installation_id");

    /// <summary>Whether your server answered for it; null in the webhook.</summary>
    public bool? Answered => Bool("answered");

    /// <summary><c>unregistered</c>, <c>still_installed</c>, <c>no_push_token</c> or <c>no_answer</c>; null while waiting and in the webhook.</summary>
    public string? Result => Str("result");
}
