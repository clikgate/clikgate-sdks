using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Xunit;

namespace Clikgate.Tests;

public class PushTests
{
    private const string Key = "cg_test_unit000000000000";
    private const string AppId = "app_01JCK8Z9V7Q4M2N6P8R0S2T4AP";
    private const string P8 = "-----BEGIN PRIVATE KEY-----\nPUSHSECRETP8KEYTEXT\n-----END PRIVATE KEY-----";
    private const string Account = "{\"type\":\"service_account\",\"project_id\":\"shop-prod\",\"private_key\":\"SERVICEACCOUNTSECRETKEY\",\"client_email\":\"clikgate@shop-prod.iam.gserviceaccount.com\"}";
    private const string Token = "fcm-test-device-token-7Hq2KxP0aZ";
    private const string Credential = "{\"id\":\"pcr_1\",\"object\":\"push_credential\",\"app_id\":\"" + AppId + "\",\"provider\":\"apns\",\"status\":\"untested\",\"apns_key_id\":\"ABC123DEFG\",\"apns_team_id\":\"DEF123GHIJ\",\"apns_topic\":\"com.shop.app\",\"apns_environment\":\"production\",\"fcm_project_id\":null,\"fcm_client_email\":null,\"last_tested_at\":null,\"last_error\":null,\"created_at\":\"2026-10-26T11:00:00Z\",\"updated_at\":\"2026-10-26T11:00:00Z\",\"livemode\":false,\"rotation\":\"later\"}";

    private sealed class Clock : IClikgateClock
    {
        public long NowMilliseconds() => DateTimeOffset.Parse("2026-10-26T12:00:00Z", CultureInfo.InvariantCulture).ToUnixTimeMilliseconds();

        public Task DelayAsync(TimeSpan delay, CancellationToken cancellationToken) => Task.CompletedTask;
    }

    private sealed class Logs : IClikgateLogger
    {
        public List<string> Lines { get; } = [];

        public void Log(ClikgateLogLevel level, string code, string message) => Lines.Add(code + " " + message);
    }

    private sealed class Scripted : HttpMessageHandler
    {
        private readonly Queue<(int Status, string Body)> _answers = new();

        public List<(HttpRequestMessage Request, string? Body)> Requests { get; } = [];

        public Scripted Then(int status, string body)
        {
            _answers.Enqueue((status, body));
            return this;
        }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
#if NET472
            var body = request.Content is null ? null : await request.Content.ReadAsStringAsync().ConfigureAwait(false);
#else
            var body = request.Content is null ? null : await request.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);
#endif
            Requests.Add((request, body));
            var (status, text) = _answers.Count > 0 ? _answers.Dequeue() : (500, "{}");
            return new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(text, Encoding.UTF8, "application/json") };
        }
    }

    private static ClikgateClient Client(Scripted s, IClikgateLogger? logger = null, int maxRetries = 0) => new(new ClikgateOptions
    {
        ApiKey = Key,
        HttpClient = new HttpClient(s),
        PrivateMode = PrivateMode.Off,
        MaxRetries = maxRetries,
        ShutdownHooks = false,
        Logger = logger,
        Clock = new Clock(),
    });

    private static bool Same(string expected, string? actual) => JsonNode.DeepEquals(JsonNode.Parse(expected), actual is null ? null : JsonNode.Parse(actual));

    private static string? Header(HttpRequestMessage r, string name) => r.Headers.TryGetValues(name, out var v) ? v.Single() : null;

    [Fact]
    public async Task GetSendingStatusReadsEveryFieldAndKeepsUnknownOnes()
    {
        var s = new Scripted().Then(200, "{\"object\":\"push_sending_status\",\"app_id\":\"" + AppId + "\",\"clikgate_sends\":false,\"uninstall_checks\":true,\"credentials\":[{\"provider\":\"fcm\",\"status\":\"valid\"},{\"provider\":\"huawei\",\"status\":\"checking\"}],\"can_turn_on\":true,\"devices_with_token\":1204,\"tokens_delete_at\":\"2026-11-25T12:00:00Z\",\"last_7_days\":{\"delivered\":3810,\"failed\":22,\"pending\":3,\"opened\":640},\"livemode\":false,\"daily_cap\":200000}");
        using var c = Client(s);
        var status = await c.Push.GetSendingStatusAsync("app/1");
        Assert.Equal("/v1/apps/app%2F1/push-sending", s.Requests[0].Request.RequestUri!.AbsolutePath);
        Assert.Equal(HttpMethod.Get, s.Requests[0].Request.Method);
        Assert.Null(Header(s.Requests[0].Request, "Idempotency-Key"));
        Assert.Equal(("push_sending_status", AppId, (bool?)false, (bool?)true, (bool?)true), (status.Object, status.AppId, status.ClikgateSends, status.UninstallChecks, status.CanTurnOn));
        Assert.Equal([("fcm", "valid"), ("huawei", "checking")], status.Credentials.Select(x => (x.Provider!, x.Status!)).ToArray());
        Assert.Equal(1204L, status.DevicesWithToken);
        Assert.Equal(DateTimeOffset.Parse("2026-11-25T12:00:00Z", CultureInfo.InvariantCulture), status.TokensDeleteAt);
        Assert.Equal((3810L, 22L, 3L, 640L), (status.Last7Days.Delivered!.Value, status.Last7Days.Failed!.Value, status.Last7Days.Pending!.Value, status.Last7Days.Opened!.Value));
        Assert.False(status.Livemode);
        Assert.Equal(200000, status.Raw["daily_cap"]!.GetValue<int>());
    }

    [Fact]
    public async Task UpdateSendingSendsOnlyTheSwitchWithAKeyAndReturnsTheStoredSettings()
    {
        var app = "{\"id\":\"" + AppId + "\",\"object\":\"app\",\"sdk_settings\":{\"uninstall_tracking\":{\"enabled\":false},\"push_sending\":{\"clikgate_sends\":true,\"since\":\"2026-10-26\"}}}";
        var s = new Scripted().Then(503, "{\"error\":{\"type\":\"server\",\"code\":\"unavailable\",\"message\":\"Try again.\"}}").Then(200, app).Then(200, app);
        using var c = Client(s, maxRetries: 1);
        var stored = await c.Push.UpdateSendingAsync(AppId, new UpdatePushSendingParams { ClikgateSends = true });
        Assert.True(stored.ClikgateSends);
        Assert.Equal("2026-10-26", stored.Raw["since"]!.GetValue<string>());
        Assert.Equal(2, s.Requests.Count);
        Assert.Equal("PATCH", s.Requests[0].Request.Method.Method);
        Assert.Equal("/v1/apps/" + AppId + "/sdk-settings", s.Requests[0].Request.RequestUri!.AbsolutePath);
        Assert.True(Same("{\"push_sending\":{\"clikgate_sends\":true}}", s.Requests[0].Body));
        Assert.True(Guid.TryParse(Header(s.Requests[0].Request, "Idempotency-Key"), out _));
        Assert.Equal(Header(s.Requests[0].Request, "Idempotency-Key"), Header(s.Requests[1].Request, "Idempotency-Key"));
        await c.Push.UpdateSendingAsync(AppId, new UpdatePushSendingParams { ClikgateSends = false });
        Assert.True(Same("{\"push_sending\":{\"clikgate_sends\":false}}", s.Requests[2].Body));
        Assert.NotEqual(Header(s.Requests[0].Request, "Idempotency-Key"), Header(s.Requests[2].Request, "Idempotency-Key"));
    }

    [Fact]
    public async Task SetApnsCredentialsPutsTheKeyAsGivenWithoutAnIdempotencyKey()
    {
        var s = new Scripted().Then(200, Credential).Then(200, Credential);
        using var c = Client(s);
        var key = await c.Push.SetApnsCredentialsAsync(AppId, new ApnsCredentialsParams { KeyId = "ABC123DEFG", TeamId = "DEF123GHIJ", Topic = "com.shop.app", P8 = P8 });
        Assert.Equal("PUT", s.Requests[0].Request.Method.Method);
        Assert.Equal("/v1/apps/" + AppId + "/push-credentials/apns", s.Requests[0].Request.RequestUri!.AbsolutePath);
        Assert.True(Same("{\"key_id\":\"ABC123DEFG\",\"team_id\":\"DEF123GHIJ\",\"topic\":\"com.shop.app\",\"p8\":" + JsonSerializer.Serialize(P8) + "}", s.Requests[0].Body));
        Assert.Null(Header(s.Requests[0].Request, "Idempotency-Key"));
        Assert.Equal(("pcr_1", "push_credential", PushProvider.Apns, "untested"), (key.Id, key.Object, key.Provider, key.Status));
        Assert.Equal(("ABC123DEFG", "DEF123GHIJ", "com.shop.app", "production"), (key.ApnsKeyId, key.ApnsTeamId, key.ApnsTopic, key.ApnsEnvironment));
        Assert.Null(key.FcmProjectId);
        Assert.Null(key.LastTestedAt);
        Assert.Equal(DateTimeOffset.Parse("2026-10-26T11:00:00Z", CultureInfo.InvariantCulture), key.CreatedAt);
        Assert.Equal("later", key.Raw["rotation"]!.GetValue<string>());
        await c.Push.SetApnsCredentialsAsync(AppId, new ApnsCredentialsParams { KeyId = "ABC123DEFG", TeamId = "DEF123GHIJ", Topic = "com.shop.app", P8 = P8, Environment = "sandbox" });
        Assert.Equal("sandbox", JsonNode.Parse(s.Requests[1].Body!)!["environment"]!.GetValue<string>());
        Assert.Null(Header(s.Requests[1].Request, "Idempotency-Key"));
    }

    [Fact]
    public async Task SetFcmCredentialsSendsTheServiceAccountAsGiven()
    {
        var s = new Scripted().Then(200, Credential).Then(200, Credential).Then(200, Credential).Then(200, Credential);
        using var c = Client(s);
        await c.Push.SetFcmCredentialsAsync(AppId, new FcmCredentialsParams { ProjectId = "shop-prod", ServiceAccountJson = Account });
        Assert.Equal("/v1/apps/" + AppId + "/push-credentials/fcm", s.Requests[0].Request.RequestUri!.AbsolutePath);
        Assert.True(Same("{\"project_id\":\"shop-prod\",\"service_account_json\":" + JsonSerializer.Serialize(Account) + "}", s.Requests[0].Body));
        Assert.Null(Header(s.Requests[0].Request, "Idempotency-Key"));
        var parsed = "{\"project_id\":\"shop-prod\",\"service_account_json\":" + Account + "}";
        await c.Push.SetFcmCredentialsAsync(AppId, new FcmCredentialsParams { ProjectId = "shop-prod", ServiceAccountJson = JsonNode.Parse(Account) });
        using var doc = JsonDocument.Parse(Account);
        await c.Push.SetFcmCredentialsAsync(AppId, new FcmCredentialsParams { ProjectId = "shop-prod", ServiceAccountJson = doc.RootElement });
        await c.Push.SetFcmCredentialsAsync(AppId, new FcmCredentialsParams
        {
            ProjectId = "shop-prod",
            ServiceAccountJson = new Dictionary<string, object?> { ["type"] = "service_account", ["project_id"] = "shop-prod", ["private_key"] = "SERVICEACCOUNTSECRETKEY", ["client_email"] = "clikgate@shop-prod.iam.gserviceaccount.com" },
        });
        Assert.All(s.Requests.Skip(1), r => Assert.True(Same(parsed, r.Body)));
    }

    [Fact]
    public async Task ListDeleteAndTestCredentials()
    {
        var s = new Scripted()
            .Then(200, "{\"object\":\"list\",\"data\":[" + Credential + "]}")
            .Then(204, string.Empty)
            .Then(200, "{\"object\":\"push_test_result\",\"provider\":\"fcm\",\"result\":\"quota_exceeded\",\"http_status\":429,\"provider_reason\":\"QUOTA_EXCEEDED\",\"latency_ms\":95,\"livemode\":false}")
            .Then(200, "{\"object\":\"push_test_result\",\"provider\":\"apns\",\"result\":\"accepted\",\"http_status\":200}");
        using var c = Client(s);
        var list = await c.Push.ListCredentialsAsync(AppId);
        Assert.Equal(("list", "pcr_1"), (list.Object, list.Data.Single().Id));
        Assert.Equal("/v1/apps/" + AppId + "/push-credentials", s.Requests[0].Request.RequestUri!.AbsolutePath);
        Assert.Null(Header(s.Requests[0].Request, "Idempotency-Key"));
        await c.Push.DeleteCredentialsAsync(AppId, PushProvider.Fcm);
        Assert.Equal(HttpMethod.Delete, s.Requests[1].Request.Method);
        Assert.Equal("/v1/apps/" + AppId + "/push-credentials/fcm", s.Requests[1].Request.RequestUri!.AbsolutePath);
        Assert.Null(s.Requests[1].Body);
        Assert.Null(Header(s.Requests[1].Request, "Idempotency-Key"));
        var test = await c.Push.TestCredentialsAsync(AppId, new TestPushCredentialsParams { Provider = PushProvider.Fcm, Token = Token, ValidateOnly = true });
        Assert.Equal("POST", s.Requests[2].Request.Method.Method);
        Assert.Equal("/v1/apps/" + AppId + "/push-credentials/test", s.Requests[2].Request.RequestUri!.AbsolutePath);
        Assert.True(Same("{\"provider\":\"fcm\",\"token\":\"" + Token + "\",\"validate_only\":true}", s.Requests[2].Body));
        Assert.True(Guid.TryParse(Header(s.Requests[2].Request, "Idempotency-Key"), out _));
        Assert.Equal(("push_test_result", "fcm", "quota_exceeded", (int?)429, "QUOTA_EXCEEDED", (long?)95), (test.Object, test.Provider, test.Result, test.HttpStatus, test.ProviderReason, test.LatencyMs));
        await c.Push.TestCredentialsAsync(AppId, new TestPushCredentialsParams { Provider = PushProvider.Apns, Token = Token });
        Assert.True(Same("{\"provider\":\"apns\",\"token\":\"" + Token + "\"}", s.Requests[3].Body));
    }

    [Fact]
    public async Task FlowPushResultsSendTheStepInTheQueryOnlyWhenGiven()
    {
        var page = "{\"object\":\"list\",\"flow_id\":\"flw_1\",\"data\":[{\"step_id\":\"stp_push_1\",\"delivered\":120,\"failed\":4,\"pending\":1,\"opened\":30,\"failed_by_reason\":{\"unregistered\":3,\"bad_token\":1}}]}";
        var s = new Scripted().Then(200, page).Then(200, page);
        using var c = Client(s);
        var results = await c.Flows.PushResultsAsync("flw_1");
        Assert.Equal("/v1/flows/flw_1/push-results", s.Requests[0].Request.RequestUri!.AbsolutePath);
        Assert.Equal(string.Empty, s.Requests[0].Request.RequestUri!.Query);
        Assert.Null(Header(s.Requests[0].Request, "Idempotency-Key"));
        var step = results.Data.Single();
        Assert.Equal(("flw_1", "stp_push_1", (long?)120, (long?)4, (long?)1, (long?)30), (results.FlowId, step.StepId, step.Delivered, step.Failed, step.Pending, step.Opened));
        Assert.Equal(3L, step.FailedByReason["unregistered"]);
        await c.Flows.PushResultsAsync("flw_1", "stp_push_1");
        Assert.Equal("?step_id=stp_push_1", s.Requests[1].Request.RequestUri!.Query);
    }

    [Fact]
    public async Task LocalChecksSendNothingAndNeverShowTheSecrets()
    {
        var s = new Scripted();
        using var c = Client(s);
        async Task<InvalidRequestException> Refused(Func<Task> call)
        {
            var e = await Assert.ThrowsAsync<InvalidRequestException>(call);
            Assert.Equal(("invalid_argument", (int?)null), (e.Code, e.HttpStatus));
            foreach (var secret in new[] { "PUSHSECRETP8KEYTEXT", "SERVICEACCOUNTSECRETKEY", Token })
            {
                Assert.DoesNotContain(secret, e.Message, StringComparison.Ordinal);
            }
            return e;
        }
        var apns = new ApnsCredentialsParams { KeyId = "ABC123DEFG", TeamId = "DEF123GHIJ", Topic = "com.shop.app", P8 = P8 };
        var fcm = new FcmCredentialsParams { ProjectId = "shop-prod", ServiceAccountJson = Account };
        var test = new TestPushCredentialsParams { Provider = PushProvider.Fcm, Token = Token };
        Assert.Equal("settings", (await Refused(() => c.Push.UpdateSendingAsync(AppId, new UpdatePushSendingParams()))).Param);
        Assert.Equal("settings", (await Refused(() => c.Push.UpdateSendingAsync(AppId, null!))).Param);
        Assert.Equal("app_id", (await Refused(() => c.Push.UpdateSendingAsync(string.Empty, new UpdatePushSendingParams { ClikgateSends = true }))).Param);
        Assert.Equal("app_id", (await Refused(() => c.Push.GetSendingStatusAsync(string.Empty))).Param);
        Assert.Equal("key_id", (await Refused(() => c.Push.SetApnsCredentialsAsync(AppId, apns with { KeyId = string.Empty }))).Param);
        Assert.Equal("team_id", (await Refused(() => c.Push.SetApnsCredentialsAsync(AppId, apns with { TeamId = null }))).Param);
        Assert.Equal("topic", (await Refused(() => c.Push.SetApnsCredentialsAsync(AppId, apns with { Topic = string.Empty }))).Param);
        Assert.Equal("p8", (await Refused(() => c.Push.SetApnsCredentialsAsync(AppId, apns with { P8 = string.Empty }))).Param);
        Assert.Equal("project_id", (await Refused(() => c.Push.SetFcmCredentialsAsync(AppId, fcm with { ProjectId = string.Empty }))).Param);
        Assert.Equal("service_account_json", (await Refused(() => c.Push.SetFcmCredentialsAsync(AppId, fcm with { ServiceAccountJson = string.Empty }))).Param);
        Assert.Equal("service_account_json", (await Refused(() => c.Push.SetFcmCredentialsAsync(AppId, fcm with { ServiceAccountJson = new JsonObject() }))).Param);
        Assert.Equal("service_account_json", (await Refused(() => c.Push.SetFcmCredentialsAsync(AppId, fcm with { ServiceAccountJson = 42 }))).Param);
        Assert.Equal("provider", (await Refused(() => c.Push.DeleteCredentialsAsync(AppId, string.Empty))).Param);
        Assert.Equal("provider", (await Refused(() => c.Push.TestCredentialsAsync(AppId, test with { Provider = string.Empty }))).Param);
        Assert.Equal("token", (await Refused(() => c.Push.TestCredentialsAsync(AppId, test with { Token = string.Empty }))).Param);
        Assert.Equal("flow_id", (await Refused(() => c.Flows.PushResultsAsync(string.Empty))).Param);
        Assert.Empty(s.Requests);
        Assert.DoesNotContain("PUSHSECRETP8KEYTEXT", apns.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain("SERVICEACCOUNTSECRETKEY", fcm.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(Token, test.ToString(), StringComparison.Ordinal);
        Assert.Contains("ABC123DEFG", apns.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task ApiErrorsAndLogsNeverCarryTheSecrets()
    {
        var logs = new Logs();
        var s = new Scripted()
            .Then(422, "{\"error\":{\"type\":\"invalid_request\",\"code\":\"invalid_apns_key\",\"message\":\"p8 is not a readable PKCS#8 EC private key.\",\"param\":\"p8\"}}")
            .Then(422, "{\"error\":{\"type\":\"invalid_request\",\"code\":\"invalid_service_account\",\"message\":\"The service account can't be used.\",\"param\":\"service_account_json\"}}")
            .Then(400, "{\"error\":{\"type\":\"invalid_request\",\"code\":\"validate_only_not_supported\",\"message\":\"validate_only is for fcm.\",\"param\":\"validate_only\"}}")
            .Then(400, "{\"error\":{\"type\":\"invalid_request\",\"code\":\"push_credentials_missing\",\"message\":\"Upload a push key first.\",\"param\":\"push_sending.clikgate_sends\"}}")
            .Then(404, "{\"error\":{\"type\":\"not_found\",\"code\":\"resource_missing\",\"message\":\"No such key.\"}}");
        using var c = Client(s, logs);
        var badKey = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Push.SetApnsCredentialsAsync(AppId, new ApnsCredentialsParams { KeyId = "ABC123DEFG", TeamId = "DEF123GHIJ", Topic = "com.shop.app", P8 = P8 }));
        Assert.Equal(("invalid_apns_key", "p8", (int?)422), (badKey.Code, badKey.Param, badKey.HttpStatus));
        var badAccount = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Push.SetFcmCredentialsAsync(AppId, new FcmCredentialsParams { ProjectId = "shop-prod", ServiceAccountJson = Account }));
        Assert.Equal(("invalid_service_account", "service_account_json"), (badAccount.Code, badAccount.Param));
        var validateOnly = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Push.TestCredentialsAsync(AppId, new TestPushCredentialsParams { Provider = PushProvider.Apns, Token = Token, ValidateOnly = true }));
        Assert.Equal(("validate_only_not_supported", "validate_only"), (validateOnly.Code, validateOnly.Param));
        var missing = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Push.UpdateSendingAsync(AppId, new UpdatePushSendingParams { ClikgateSends = true }));
        Assert.Equal(("push_credentials_missing", "push_sending.clikgate_sends", (int?)400), (missing.Code, missing.Param, missing.HttpStatus));
        await Assert.ThrowsAsync<NotFoundException>(() => c.Push.DeleteCredentialsAsync(AppId, PushProvider.Apns));
        foreach (var secret in new[] { "PUSHSECRETP8KEYTEXT", "SERVICEACCOUNTSECRETKEY", Token })
        {
            Assert.DoesNotContain(logs.Lines, l => l.Contains(secret, StringComparison.Ordinal));
            Assert.DoesNotContain(secret, badKey.Message + badAccount.Message + validateOnly.Message, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void PushCredentialWebhook()
    {
        static WebhookEvent Event(string type, string obj) => new(JsonNode.Parse("{\"id\":\"evt_1\",\"type\":\"" + type + "\",\"data\":{\"object\":" + obj + ",\"provider_reason\":\"InvalidProviderToken\",\"http_status\":403}}") as JsonObject);
        var ev = Event(EventType.APP_PUSH_CREDENTIALS_INVALID, Credential.Replace("\"untested\"", "\"invalid\"").Replace("\"last_error\":null", "\"last_error\":\"InvalidProviderToken\""));
        var key = ev.AsPushCredential()!;
        Assert.Equal(("pcr_1", "invalid", "InvalidProviderToken"), (key.Id, key.Status, key.LastError));
        Assert.Equal("InvalidProviderToken", ev.Data!["provider_reason"]!.GetValue<string>());
        Assert.Null(ev.AsInstall());
        Assert.Null(Event(EventType.APP_REENGAGED, "{\"object\":\"install\",\"id\":\"ins_1\"}").AsPushCredential());
        Assert.Null(Event(EventType.APP_PUSH_CREDENTIALS_INVALID, "\"nope\"").AsPushCredential());
        Assert.Equal("app.push_credentials_invalid", EventType.APP_PUSH_CREDENTIALS_INVALID);
    }
}
