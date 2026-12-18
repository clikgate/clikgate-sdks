using System;
using System.Collections;
using System.Collections.Generic;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Internal;

namespace Clikgate;

/// <summary>
/// The push providers (<see cref="PushCredential.Provider"/>, <see cref="Push.DeleteCredentialsAsync"/>,
/// <see cref="TestPushCredentialsParams.Provider"/>). Providers are plain strings, so a value added later works too.
/// </summary>
public static class PushProvider
{
    /// <summary>Apple Push Notification service (an APNs <c>.p8</c> key).</summary>
    public const string Apns = "apns";

    /// <summary>Firebase Cloud Messaging (a service account).</summary>
    public const string Fcm = "fcm";
}

/// <summary>Options of <see cref="Push.UpdateSendingAsync"/>: only the settings you set change; at least one is required.</summary>
/// <example><code>new UpdatePushSendingParams { ClikgateSends = true }</code></example>
public sealed record UpdatePushSendingParams
{
    /// <summary>Clikgate sends the app's flow push messages with the uploaded push keys.</summary>
    public bool? ClikgateSends { get; init; }
}

/// <summary>
/// The app's Apple push key for <see cref="Push.SetApnsCredentialsAsync"/>. Sent as given. <see cref="P8"/> is never
/// logged, never put in an error message and never shown by <see cref="ToString"/>.
/// </summary>
/// <example><code>new ApnsCredentialsParams { KeyId = "ABC123DEFG", TeamId = "DEF123GHIJ", Topic = "com.shop.app", P8 = File.ReadAllText("AuthKey_ABC123DEFG.p8") }</code></example>
public sealed record ApnsCredentialsParams
{
    /// <summary>Apple's 10-character key ID (required).</summary>
    public string? KeyId { get; init; }

    /// <summary>Apple's 10-character team ID (required).</summary>
    public string? TeamId { get; init; }

    /// <summary>The app's bundle ID (required).</summary>
    public string? Topic { get; init; }

    /// <summary>The private key text, <c>-----BEGIN PRIVATE KEY-----…</c> (required).</summary>
    public string? P8 { get; init; }

    /// <summary><c>production</c> or <c>sandbox</c>; unset, the API picks <c>production</c> for live keys and <c>sandbox</c> for test keys.</summary>
    public string? Environment { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("KeyId = ").Append(KeyId).Append(", TeamId = ").Append(TeamId).Append(", Topic = ").Append(Topic)
            .Append(", P8 = ").Append(P8 is null ? string.Empty : "[hidden]").Append(", Environment = ").Append(Environment);
        return true;
    }
}

/// <summary>
/// The app's Firebase service account for <see cref="Push.SetFcmCredentialsAsync"/>. Sent as given.
/// <see cref="ServiceAccountJson"/> is never logged, never put in an error message and never shown by <see cref="ToString"/>.
/// </summary>
/// <example><code>new FcmCredentialsParams { ProjectId = "shop-prod", ServiceAccountJson = File.ReadAllText("service-account.json") }</code></example>
public sealed record FcmCredentialsParams
{
    /// <summary>The Firebase project ID (required).</summary>
    public string? ProjectId { get; init; }

    /// <summary>
    /// The service account file from the Firebase console (required): its text (a <see cref="string"/>) or the parsed file
    /// (a <see cref="JsonObject"/>, a <see cref="JsonElement"/> or a dictionary).
    /// </summary>
    public object? ServiceAccountJson { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("ProjectId = ").Append(ProjectId).Append(", ServiceAccountJson = ").Append(ServiceAccountJson is null ? string.Empty : "[hidden]");
        return true;
    }
}

/// <summary>
/// A test send for <see cref="Push.TestCredentialsAsync"/>. <see cref="Token"/> is never logged, never put in an error
/// message and never shown by <see cref="ToString"/>.
/// </summary>
/// <example><code>new TestPushCredentialsParams { Provider = PushProvider.Fcm, Token = myTestDeviceToken, ValidateOnly = true }</code></example>
public sealed record TestPushCredentialsParams
{
    /// <summary><c>apns</c> or <c>fcm</c> (<see cref="PushProvider"/>; required).</summary>
    public string? Provider { get; init; }

    /// <summary>A device push token of your own test device (required).</summary>
    public string? Token { get; init; }

    /// <summary>Firebase only: check the push without delivering it (the API refuses it for <c>apns</c>).</summary>
    public bool? ValidateOnly { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Provider = ").Append(Provider).Append(", Token = ").Append(Token is null ? string.Empty : "[hidden]")
            .Append(", ValidateOnly = ").Append(ValidateOnly);
        return true;
    }
}

/// <summary>
/// Push sent by Clikgate: the app's Apple push key or Firebase service account (uploaded once; the same keys serve
/// Clikgate's uninstall checks), the switch that lets Clikgate send the app's flow push messages, and test sends.
/// Sending is off until you turn it on; while it is off, a flow's push step can't be published. The keys are encrypted
/// at rest and never returned. The SDK never logs the p8 key, the service account or the device token, and never puts
/// them in its error messages.
/// </summary>
public sealed class Push
{
    private readonly Core _core;

    internal Push(Core core) => _core = core;

    private static string AppPath(string appId) => "/v1/apps/" + Requester.EncodePathSegment(Requester.RequireId(appId, "app_id"));

    private async Task<JsonObject?> CallAsync(ApiRequest req, CancellationToken ct)
    {
        var (_, data, _) = await _core.Requester.RequestAsync(req, ct).ConfigureAwait(false);
        return data as JsonObject;
    }

    /// <summary>The app's push sending status: both switches, the keys, devices with a token and the last 7 days (scope <c>apps:read</c>).</summary>
    /// <example><code>var status = await clikgate.Push.GetSendingStatusAsync(appId);
    /// // status.ClikgateSends, status.CanTurnOn, status.Credentials, status.Last7Days.Delivered</code></example>
    public async Task<PushSendingStatus> GetSendingStatusAsync(string appId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = AppPath(appId) + "/push-sending";
        return new(await CallAsync(new ApiRequest("GET", path).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Turns sending of the app's flow push messages by Clikgate on or off (scope <c>apps:manage</c>). Only the settings
    /// you set change. Turning it on needs a stored key that isn't marked invalid (<c>push_credentials_missing</c>
    /// otherwise). Turning it off keeps the keys. Returns the stored settings.
    /// </summary>
    /// <example><code>await clikgate.Push.UpdateSendingAsync(appId, new UpdatePushSendingParams { ClikgateSends = true });</code></example>
    /// <exception cref="InvalidRequestException">No setting or an empty app ID (<c>invalid_argument</c>, nothing sent), or a 4xx such as <c>push_credentials_missing</c>.</exception>
    public async Task<PushSendingSettings> UpdateSendingAsync(string appId, UpdatePushSendingParams settings, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = AppPath(appId) + "/sdk-settings";
        var sending = new JsonObject();
        if (settings?.ClikgateSends is bool sends)
        {
            sending["clikgate_sends"] = sends;
        }
        if (sending.Count == 0)
        {
            throw Errors.Local("invalid_argument", "Give at least one push sending setting.", "settings");
        }
        var body = new JsonObject { ["push_sending"] = sending };
        var data = await CallAsync(new ApiRequest("PATCH", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false);
        return new PushSendingSettings((data?["sdk_settings"] as JsonObject)?["push_sending"] as JsonObject);
    }

    /// <summary>
    /// Stores the app's Apple push key (scope <c>apps:manage</c>); a key is replaced, never added twice. The API refuses a
    /// key it can't read (<c>invalid_apns_key</c>) and an iOS app's topic that isn't its bundle ID (<c>topic_mismatch</c>).
    /// </summary>
    /// <example><code>var key = await clikgate.Push.SetApnsCredentialsAsync(appId, new ApnsCredentialsParams { KeyId = keyId, TeamId = teamId, Topic = "com.shop.app", P8 = p8 });</code></example>
    /// <exception cref="InvalidRequestException">An empty app ID, key ID, team ID, topic or p8 (<c>invalid_argument</c>, nothing sent), or a 4xx.</exception>
    public async Task<PushCredential> SetApnsCredentialsAsync(string appId, ApnsCredentialsParams credentials, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = AppPath(appId) + "/push-credentials/apns";
        var c = credentials ?? new ApnsCredentialsParams();
        var body = new JsonObject
        {
            ["key_id"] = Requester.RequireId(c.KeyId, "key_id"),
            ["team_id"] = Requester.RequireId(c.TeamId, "team_id"),
            ["topic"] = Requester.RequireId(c.Topic, "topic"),
            ["p8"] = Requester.RequireId(c.P8, "p8"),
        };
        if (c.Environment is not null)
        {
            body["environment"] = c.Environment;
        }
        return new(await CallAsync(new ApiRequest("PUT", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// Stores the app's Firebase service account (scope <c>apps:manage</c>), sent as given; a key is replaced, never added
    /// twice. The API refuses one it can't use (<c>invalid_service_account</c>).
    /// </summary>
    /// <example><code>var key = await clikgate.Push.SetFcmCredentialsAsync(appId, new FcmCredentialsParams { ProjectId = "shop-prod", ServiceAccountJson = File.ReadAllText("service-account.json") });</code></example>
    /// <exception cref="InvalidRequestException">An empty app ID, project ID or service account (<c>invalid_argument</c>, nothing sent), or a 4xx.</exception>
    public async Task<PushCredential> SetFcmCredentialsAsync(string appId, FcmCredentialsParams credentials, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = AppPath(appId) + "/push-credentials/fcm";
        var c = credentials ?? new FcmCredentialsParams();
        var body = new JsonObject
        {
            ["project_id"] = Requester.RequireId(c.ProjectId, "project_id"),
            ["service_account_json"] = ServiceAccount(c.ServiceAccountJson),
        };
        return new(await CallAsync(new ApiRequest("PUT", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>The service account as given: a non-empty string or a non-empty object.</summary>
    internal static JsonNode ServiceAccount(object? value)
    {
        var node = value switch
        {
            string s when s.Length > 0 => JsonValue.Create(s),
            JsonObject o when o.Count > 0 => o.DeepClone(),
            JsonElement { ValueKind: JsonValueKind.Object } e => Json.ToNode(e) is JsonObject eo && eo.Count > 0 ? eo : null,
            JsonElement { ValueKind: JsonValueKind.String } e => e.GetString() is { Length: > 0 } es ? JsonValue.Create(es) : null,
            IDictionary or IEnumerable<KeyValuePair<string, object?>> => Json.ToNode(value) is JsonObject m && m.Count > 0 ? m : null,
            _ => null,
        };
        return node ?? throw Errors.Local("invalid_argument", "service_account_json must be the service account file's text or its parsed object.", "service_account_json");
    }

    /// <summary>The app's stored push keys: which key is stored and whether it works (never the key; scope <c>apps:manage</c>).</summary>
    /// <example><code>var keys = await clikgate.Push.ListCredentialsAsync(appId);
    /// foreach (var key in keys.Data) Console.WriteLine($"{key.Provider} {key.Status} {key.LastError}");</code></example>
    public async Task<PushCredentialList> ListCredentialsAsync(string appId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = AppPath(appId) + "/push-credentials";
        return new(await CallAsync(new ApiRequest("GET", path).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Deletes one provider's stored key (scope <c>apps:manage</c>). No stored key for the provider is a <see cref="NotFoundException"/>.</summary>
    /// <example><code>await clikgate.Push.DeleteCredentialsAsync(appId, PushProvider.Fcm);</code></example>
    /// <exception cref="InvalidRequestException">An empty app ID or provider (<c>invalid_argument</c>, nothing sent), or a 4xx.</exception>
    public async Task DeleteCredentialsAsync(string appId, string provider, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = AppPath(appId) + "/push-credentials/" + Requester.EncodePathSegment(Requester.RequireId(provider, "provider"));
        await _core.Requester.SendAsync(new ApiRequest("DELETE", path).With(requestOptions), cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Sends one silent check push with the stored key to your own test device and gives Apple's or Firebase's answer
    /// (scope <c>apps:manage</c>). <see cref="TestPushCredentialsParams.ValidateOnly"/> (Firebase only) checks the push
    /// without delivering it.
    /// </summary>
    /// <example><code>var test = await clikgate.Push.TestCredentialsAsync(appId, new TestPushCredentialsParams { Provider = PushProvider.Apns, Token = testDeviceToken });
    /// // test.Result: accepted, unregistered, bad_token, auth_error, rate_limited, error, …</code></example>
    /// <exception cref="InvalidRequestException">An empty app ID, provider or token (<c>invalid_argument</c>, nothing sent), or a 4xx such as <c>validate_only_not_supported</c>.</exception>
    public async Task<PushTestResult> TestCredentialsAsync(string appId, TestPushCredentialsParams test, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var path = AppPath(appId) + "/push-credentials/test";
        var t = test ?? new TestPushCredentialsParams();
        var body = new JsonObject
        {
            ["provider"] = Requester.RequireId(t.Provider, "provider"),
            ["token"] = Requester.RequireId(t.Token, "token"),
        };
        if (t.ValidateOnly is bool validateOnly)
        {
            body["validate_only"] = validateOnly;
        }
        return new(await CallAsync(new ApiRequest("POST", path).WithBody(body).With(requestOptions), cancellationToken).ConfigureAwait(false));
    }
}

/// <summary>Delivery counts of push messages.</summary>
public sealed record PushDeliveryCounts : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public PushDeliveryCounts(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>Accepted by Apple or Firebase.</summary>
    public long? Delivered => Long("delivered");

    /// <summary>Refused or not sent.</summary>
    public long? Failed => Long("failed");

    /// <summary>Not sent yet.</summary>
    public long? Pending => Long("pending");

    /// <summary>Opened on the device.</summary>
    public long? Opened => Long("opened");
}

/// <summary>One stored push key in <see cref="PushSendingStatus.Credentials"/>.</summary>
public sealed record PushCredentialState : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public PushCredentialState(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>apns</c> or <c>fcm</c> (<see cref="PushProvider"/>; a string: new values may be added).</summary>
    public string? Provider => Str("provider");

    /// <summary><c>untested</c>, <c>valid</c> or <c>invalid</c> (a string: new values may be added).</summary>
    public string? Status => Str("status");
}

/// <summary>An app's push sending status (<see cref="Push.GetSendingStatusAsync"/>).</summary>
public sealed record PushSendingStatus : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public PushSendingStatus(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>push_sending_status</c>.</summary>
    public string? Object => Str("object");

    /// <summary>The Clikgate app.</summary>
    public string? AppId => Str("app_id");

    /// <summary>Clikgate sends the app's flow push messages.</summary>
    public bool? ClikgateSends => Bool("clikgate_sends");

    /// <summary>Clikgate's uninstall checks use the same keys.</summary>
    public bool? UninstallChecks => Bool("uninstall_checks");

    /// <summary>The stored keys and their status.</summary>
    public IReadOnlyList<PushCredentialState> Credentials => Objects("credentials", o => new PushCredentialState(o));

    /// <summary>The app has a key for this mode that isn't marked invalid, so sending can be turned on.</summary>
    public bool? CanTurnOn => Bool("can_turn_on");

    /// <summary>Devices with a stored push token.</summary>
    public long? DevicesWithToken => Long("devices_with_token");

    /// <summary>When the stored device tokens are deleted; null while a switch is on.</summary>
    public DateTimeOffset? TokensDeleteAt => Time("tokens_delete_at");

    /// <summary>The flow push messages of the last 7 days.</summary>
    public PushDeliveryCounts Last7Days => new(Map("last_7_days"));

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>An app's push sending settings, as stored (<see cref="Push.UpdateSendingAsync"/>).</summary>
public sealed record PushSendingSettings : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public PushSendingSettings(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>Clikgate sends the app's flow push messages.</summary>
    public bool? ClikgateSends => Bool("clikgate_sends");
}

/// <summary>
/// A stored push key: which key it is and whether it works, never the key (<see cref="Push.SetApnsCredentialsAsync"/>,
/// <see cref="Push.SetFcmCredentialsAsync"/>, <see cref="Push.ListCredentialsAsync"/>, the <c>app.push_credentials_invalid</c> webhook).
/// </summary>
public sealed record PushCredential : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public PushCredential(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>push_credential</c>.</summary>
    public string? Object => Str("object");

    /// <summary>The key's ID (<c>pcr_…</c>).</summary>
    public string? Id => Str("id");

    /// <summary>The Clikgate app.</summary>
    public string? AppId => Str("app_id");

    /// <summary><c>apns</c> or <c>fcm</c> (<see cref="PushProvider"/>; a string: new values may be added).</summary>
    public string? Provider => Str("provider");

    /// <summary><c>untested</c>, <c>valid</c> or <c>invalid</c> (a string: new values may be added).</summary>
    public string? Status => Str("status");

    /// <summary>APNs: Apple's key ID.</summary>
    public string? ApnsKeyId => Str("apns_key_id");

    /// <summary>APNs: Apple's team ID.</summary>
    public string? ApnsTeamId => Str("apns_team_id");

    /// <summary>APNs: the app's bundle ID.</summary>
    public string? ApnsTopic => Str("apns_topic");

    /// <summary>APNs: <c>production</c> or <c>sandbox</c>.</summary>
    public string? ApnsEnvironment => Str("apns_environment");

    /// <summary>FCM: the Firebase project ID.</summary>
    public string? FcmProjectId => Str("fcm_project_id");

    /// <summary>FCM: the service account's address (never a person's).</summary>
    public string? FcmClientEmail => Str("fcm_client_email");

    /// <summary>When the key was last used or tested.</summary>
    public DateTimeOffset? LastTestedAt => Time("last_tested_at");

    /// <summary>What Apple or Firebase last answered when they refused the key.</summary>
    public string? LastError => Str("last_error");

    /// <summary>When the key was uploaded.</summary>
    public DateTimeOffset? CreatedAt => Time("created_at");

    /// <summary>When the key was last changed.</summary>
    public DateTimeOffset? UpdatedAt => Time("updated_at");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>An app's stored push keys (<see cref="Push.ListCredentialsAsync"/>).</summary>
public sealed record PushCredentialList : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public PushCredentialList(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>list</c>.</summary>
    public string? Object => Str("object");

    /// <summary>The keys.</summary>
    public IReadOnlyList<PushCredential> Data => Objects("data", o => new PushCredential(o));
}

/// <summary>Apple's or Firebase's answer to a test push (<see cref="Push.TestCredentialsAsync"/>).</summary>
public sealed record PushTestResult : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public PushTestResult(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>push_test_result</c>.</summary>
    public string? Object => Str("object");

    /// <summary><c>apns</c> or <c>fcm</c>.</summary>
    public string? Provider => Str("provider");

    /// <summary><c>accepted</c>, <c>unregistered</c>, <c>bad_token</c>, <c>auth_error</c>, <c>rate_limited</c> or <c>error</c> (a string: new values may be added).</summary>
    public string? Result => Str("result");

    /// <summary>The provider's HTTP status.</summary>
    public int? HttpStatus => Int("http_status");

    /// <summary>The provider's reason, as it sent it.</summary>
    public string? ProviderReason => Str("provider_reason");

    /// <summary>How long the provider took to answer, in milliseconds.</summary>
    public long? LatencyMs => Long("latency_ms");

    /// <summary>True in live mode.</summary>
    public bool? Livemode => Bool("livemode");
}

/// <summary>Delivery counts of one push step of a flow (<see cref="FlowPushResults"/>).</summary>
public sealed record FlowPushStepResult : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowPushStepResult(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The push step.</summary>
    public string? StepId => Str("step_id");

    /// <summary>Accepted by Apple or Firebase.</summary>
    public long? Delivered => Long("delivered");

    /// <summary>Refused or not sent.</summary>
    public long? Failed => Long("failed");

    /// <summary>Not sent yet.</summary>
    public long? Pending => Long("pending");

    /// <summary>Opened on the device.</summary>
    public long? Opened => Long("opened");

    /// <summary>Failures by reason (<c>unregistered</c>, <c>bad_token</c>, <c>credentials_rejected</c>, <c>provider_error</c>, <c>no_credentials</c>, …).</summary>
    public IReadOnlyDictionary<string, long> FailedByReason => Longs("failed_by_reason");
}

/// <summary>A flow's delivery counts per push step (<see cref="Flows.PushResultsAsync"/>).</summary>
public sealed record FlowPushResults : WireRecord
{
    /// <summary>Wraps the object.</summary>
    public FlowPushResults(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary><c>list</c>.</summary>
    public string? Object => Str("object");

    /// <summary>The flow.</summary>
    public string? FlowId => Str("flow_id");

    /// <summary>One entry per push step.</summary>
    public IReadOnlyList<FlowPushStepResult> Data => Objects("data", o => new FlowPushStepResult(o));
}
