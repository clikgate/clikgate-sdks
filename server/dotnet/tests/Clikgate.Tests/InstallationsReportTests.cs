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

public class InstallationsReportTests
{
    private const string Key = "cg_test_unit000000000000";
    private const string AppId = "app_01JCK8Z9V7Q4M2N6P8R0S2T4AP";
    private const string InstallationId = "6a1f0c2e-0000-4000-8000-000000000001";
    private const string CustomerId = "CUS-CART-secret";
    private const string Outcome = "{\"object\":\"push_results\",\"results\":[{\"index\":0,\"installation_id\":\"6a1f0c2e-0000-4000-8000-000000000001\",\"outcome\":\"applied\",\"later\":1}],\"livemode\":false}";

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
    public async Task SingleReportsSendABatchOfOneAndReturnItsOutcome()
    {
        var s = new Scripted().Then(200, Outcome).Then(200, Outcome).Then(200, Outcome);
        using var c = Client(s);
        var outcome = await c.Installations.ReportUninstalledAsync(InstallationId, new ReportPushResultParams { AppId = AppId, Provider = "apns" });
        Assert.Equal((0, InstallationId, "applied"), (outcome.Index, outcome.InstallationId, outcome.Outcome));
        Assert.Equal(1, outcome.Raw["later"]!.GetValue<int>());
        await c.Installations.ReportStillInstalledAsync(InstallationId, new ReportPushResultParams { AppId = AppId, ObservedAt = "2026-10-26T11:58:00+01:00", Provider = "fcm", CheckRequestId = "ucr_1" });
        await c.Installations.ReportNoPushTokenAsync(InstallationId, new ReportPushResultParams { AppId = AppId, ObservedAt = new DateTimeOffset(2026, 10, 26, 12, 58, 0, TimeSpan.FromHours(1)), Provider = "apns", CheckRequestId = "ucr_1" });
        Assert.All(s.Requests, r => Assert.Equal("/v1/installations/push-results", r.Request.RequestUri!.AbsolutePath));
        Assert.True(Same("{\"results\":[{\"app_id\":\"" + AppId + "\",\"installation_id\":\"" + InstallationId + "\",\"result\":\"unregistered\",\"observed_at\":\"2026-10-26T12:00:00Z\",\"provider\":\"apns\"}]}", s.Requests[0].Body));
        Assert.True(Same("{\"results\":[{\"app_id\":\"" + AppId + "\",\"installation_id\":\"" + InstallationId + "\",\"result\":\"still_installed\",\"observed_at\":\"2026-10-26T11:58:00+01:00\",\"provider\":\"fcm\",\"check_request_id\":\"ucr_1\"}]}", s.Requests[1].Body));
        Assert.True(Same("{\"results\":[{\"app_id\":\"" + AppId + "\",\"installation_id\":\"" + InstallationId + "\",\"result\":\"no_push_token\",\"observed_at\":\"2026-10-26T11:58:00Z\",\"check_request_id\":\"ucr_1\"}]}", s.Requests[2].Body));
        var keys = s.Requests.Select(r => Header(r.Request, "Idempotency-Key")).ToList();
        Assert.All(keys, k => Assert.True(Guid.TryParse(k, out _)));
        Assert.Equal(3, keys.Distinct().Count());
    }

    [Fact]
    public async Task ARetryReusesTheKeyAndTheBody()
    {
        var s = new Scripted().Then(503, "{\"error\":{\"type\":\"server\",\"code\":\"unavailable\",\"message\":\"Try again.\"}}").Then(200, Outcome);
        using var c = Client(s, maxRetries: 2);
        await c.Installations.ReportUninstalledAsync(InstallationId, new ReportPushResultParams { AppId = AppId });
        Assert.Equal(2, s.Requests.Count);
        Assert.Equal(Header(s.Requests[0].Request, "Idempotency-Key"), Header(s.Requests[1].Request, "Idempotency-Key"));
        Assert.Equal(s.Requests[0].Body, s.Requests[1].Body);
    }

    [Fact]
    public async Task BatchSendsItemsInOrderAndReadsEveryOutcome()
    {
        var s = new Scripted().Then(200, "{\"object\":\"push_results\",\"results\":[{\"index\":0,\"outcome\":\"duplicate\"},{\"index\":1,\"outcome\":\"queued_for_review\"}],\"livemode\":true}");
        using var c = Client(s);
        var results = await c.Installations.ReportPushResultsAsync(
        [
            new PushResultItem { AppId = AppId, InstallationId = InstallationId, Result = "unregistered", Provider = "apns" },
            new PushResultItem { AppId = AppId, InstallationId = "6a1f0c2e-0000-4000-8000-000000000002", Result = "later_result", ObservedAt = new DateTime(2026, 10, 26, 11, 0, 0, DateTimeKind.Utc) },
        ]);
        Assert.Equal("push_results", results.Object);
        Assert.Equal(["duplicate", "queued_for_review"], results.Results.Select(r => r.Outcome).ToArray());
        Assert.True(results.Livemode);
        Assert.True(Same("{\"results\":[{\"app_id\":\"" + AppId + "\",\"installation_id\":\"" + InstallationId + "\",\"result\":\"unregistered\",\"observed_at\":\"2026-10-26T12:00:00Z\",\"provider\":\"apns\"},{\"app_id\":\"" + AppId + "\",\"installation_id\":\"6a1f0c2e-0000-4000-8000-000000000002\",\"result\":\"later_result\",\"observed_at\":\"2026-10-26T11:00:00Z\"}]}", s.Requests[0].Body));
    }

    [Fact]
    public async Task LocalChecksSendNothingAndNeverShowTheInstallationId()
    {
        var s = new Scripted();
        using var c = Client(s);
        var noItems = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Installations.ReportPushResultsAsync([]));
        Assert.Equal(("invalid_argument", "items", (int?)null), (noItems.Code, noItems.Param, noItems.HttpStatus));
        var many = Enumerable.Range(0, 501).Select(_ => new PushResultItem { AppId = AppId, InstallationId = InstallationId, Result = "unregistered" }).ToList();
        var tooMany = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Installations.ReportPushResultsAsync(many));
        Assert.Equal(("too_many_items", "items"), (tooMany.Code, tooMany.Param));
        var emptyId = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Installations.ReportUninstalledAsync(string.Empty, new ReportPushResultParams { AppId = AppId }));
        Assert.Equal(("invalid_argument", "installation_id", (int?)null), (emptyId.Code, emptyId.Param, emptyId.Index));
        var emptyApp = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Installations.ReportStillInstalledAsync(InstallationId, new ReportPushResultParams { AppId = string.Empty }));
        Assert.Equal(("invalid_argument", "app_id"), (emptyApp.Code, emptyApp.Param));
        Assert.DoesNotContain(InstallationId, emptyApp.Message, StringComparison.Ordinal);
        var second = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Installations.ReportPushResultsAsync(
        [
            new PushResultItem { AppId = AppId, InstallationId = InstallationId, Result = "unregistered" },
            new PushResultItem { AppId = null, InstallationId = InstallationId, Result = "unregistered" },
        ]));
        Assert.Equal(("invalid_argument", "app_id", (int?)1), (second.Code, second.Param, second.Index));
        var noResult = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Installations.ReportPushResultsAsync([new PushResultItem { AppId = AppId, InstallationId = InstallationId }]));
        Assert.Equal(("result", (int?)0), (noResult.Param, noResult.Index));
        var unspecified = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Installations.ReportUninstalledAsync(InstallationId, new ReportPushResultParams { AppId = AppId, ObservedAt = new DateTime(2026, 10, 26) }));
        Assert.Equal("observed_at", unspecified.Param);
        var notADate = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Installations.ReportUninstalledAsync(InstallationId, new ReportPushResultParams { AppId = AppId, ObservedAt = 42 }));
        Assert.Equal("observed_at", notADate.Param);
        Assert.Empty(s.Requests);
    }

    [Fact]
    public async Task ApiErrorsAndLogsNeverCarryTheInstallationId()
    {
        var logs = new Logs();
        var s = new Scripted()
            .Then(422, "{\"error\":{\"type\":\"invalid_request\",\"code\":\"unknown_field\",\"message\":\"This field is not accepted.\",\"param\":\"results.0.token\"}}")
            .Then(403, "{\"error\":{\"type\":\"permission\",\"code\":\"insufficient_scope\",\"message\":\"The key needs installs:write.\"}}");
        using var c = Client(s, logs);
        var unknown = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Installations.ReportUninstalledAsync(InstallationId, new ReportPushResultParams { AppId = AppId }));
        Assert.Equal(("unknown_field", (int?)422), (unknown.Code, unknown.HttpStatus));
        Assert.DoesNotContain(InstallationId, unknown.Message, StringComparison.Ordinal);
        await Assert.ThrowsAsync<PermissionException>(() => c.Installations.ReportUninstalledAsync(InstallationId, new ReportPushResultParams { AppId = AppId }));
        Assert.DoesNotContain(logs.Lines, l => l.Contains(InstallationId, StringComparison.Ordinal));
    }

    [Fact]
    public async Task GetCheckRequestReadsTheAnswers()
    {
        var s = new Scripted().Then(200, "{\"object\":\"uninstall_check_request\",\"id\":\"ucr_1\",\"app_id\":\"" + AppId + "\",\"platform\":\"ios\",\"status\":\"partly_answered\",\"reason\":\"schedule\",\"sent_at\":\"2026-10-26T10:00:00Z\",\"respond_by\":\"2026-10-27T10:00:00Z\",\"installations_count\":2,\"answered_count\":1,\"installations\":[{\"installation_id\":\"" + InstallationId + "\",\"answered\":true,\"result\":\"unregistered\"},{\"installation_id\":\"i2\",\"answered\":false,\"result\":null}],\"livemode\":false}");
        using var c = Client(s);
        var r = await c.Installations.GetCheckRequestAsync("ucr_1");
        Assert.Equal("/v1/uninstall-check-requests/ucr_1", s.Requests[0].Request.RequestUri!.AbsolutePath);
        Assert.Equal(HttpMethod.Get, s.Requests[0].Request.Method);
        Assert.Null(Header(s.Requests[0].Request, "Idempotency-Key"));
        Assert.Equal(("partly_answered", "schedule", (int?)2, (int?)1), (r.Status, r.Reason, r.InstallationsCount, r.AnsweredCount));
        Assert.Equal(DateTimeOffset.Parse("2026-10-27T10:00:00Z", CultureInfo.InvariantCulture), r.RespondBy);
        Assert.Equal((true, "unregistered"), (r.Installations[0].Answered, r.Installations[0].Result));
        Assert.Equal((false, (string?)null), (r.Installations[1].Answered, r.Installations[1].Result));
        await Assert.ThrowsAsync<InvalidRequestException>(() => c.Installations.GetCheckRequestAsync(string.Empty));
    }

    [Theory]
    [InlineData(200, null, "delivered")]
    [InlineData(410, "{\"reason\":\"Unregistered\",\"timestamp\":1793015880000}", "unregistered")]
    [InlineData(410, "{\"reason\":\"ExpiredToken\"}", "other")]
    [InlineData(410, "Unregistered", "other")]
    [InlineData(410, null, "other")]
    [InlineData(400, "{\"reason\":\"BadDeviceToken\"}", "other")]
    [InlineData(400, "{\"reason\":\"DeviceTokenNotForTopic\"}", "other")]
    [InlineData(500, "{\"reason\":\"InternalServerError\"}", "other")]
    public void ApnsAnswers(int status, string? body, string expected) => Assert.Equal(expected, Installations.PushResultFromApns(status, body));

    [Fact]
    public void ApnsBodiesInEveryShape()
    {
        Assert.Equal(PushResult.UNREGISTERED, Installations.PushResultFromApns(410, new Dictionary<string, object?> { ["reason"] = "Unregistered" }));
        Assert.Equal(PushResult.UNREGISTERED, Installations.PushResultFromApns(410, Encoding.UTF8.GetBytes("{\"reason\":\"Unregistered\"}")));
        Assert.Equal(PushResult.UNREGISTERED, Installations.PushResultFromApns(410, JsonNode.Parse("{\"reason\":\"Unregistered\"}")));
        Assert.Equal(PushResult.UNREGISTERED, Installations.PushResultFromApns(410, JsonDocument.Parse("{\"reason\":\"Unregistered\"}").RootElement));
        Assert.Equal(PushResult.OTHER, Installations.PushResultFromApns(410, "[1,2]"));
        Assert.Equal(PushResult.OTHER, Installations.PushResultFromApns(410, new byte[] { 0xff, 0x00 }));
    }

    [Theory]
    [InlineData(null, "delivered")]
    [InlineData("", "delivered")]
    [InlineData("UNREGISTERED", "unregistered")]
    [InlineData("not_found", "unregistered")]
    [InlineData("messaging/registration-token-not-registered", "unregistered")]
    [InlineData("registration-token-not-registered", "unregistered")]
    [InlineData("Unregistered", "unregistered")]
    [InlineData("INVALID_ARGUMENT", "other")]
    [InlineData("QUOTA_EXCEEDED", "other")]
    [InlineData("UNAVAILABLE", "other")]
    [InlineData("SENDER_ID_MISMATCH", "other")]
    public void FcmCodes(string? error, string expected) => Assert.Equal(expected, Installations.PushResultFromFcm(error));

    [Fact]
    public void FcmV1Bodies()
    {
        Assert.Equal(PushResult.UNREGISTERED, Installations.PushResultFromFcm(JsonNode.Parse("{\"error\":{\"code\":404,\"status\":\"NOT_FOUND\",\"details\":[{\"@type\":\"x\"},{\"errorCode\":\"UNREGISTERED\"}]}}")));
        Assert.Equal(PushResult.UNREGISTERED, Installations.PushResultFromFcm(JsonNode.Parse("{\"error\":{\"code\":404,\"status\":\"NOT_FOUND\"}}")));
        Assert.Equal(PushResult.OTHER, Installations.PushResultFromFcm(JsonNode.Parse("{\"error\":{\"status\":\"RESOURCE_EXHAUSTED\",\"details\":[{\"errorCode\":\"QUOTA_EXCEEDED\"}]}}")));
        Assert.Equal(PushResult.OTHER, Installations.PushResultFromFcm(JsonNode.Parse("{\"error\":{\"code\":500}}")));
        Assert.Equal(PushResult.OTHER, Installations.PushResultFromFcm(JsonNode.Parse("{}")));
        Assert.Equal(PushResult.UNREGISTERED, Installations.PushResultFromFcm(new Dictionary<string, object?> { ["error"] = new Dictionary<string, object?> { ["status"] = "NOT_FOUND" } }));
        Assert.Equal(PushResult.OTHER, Installations.PushResultFromFcm(42));
    }

    [Fact]
    public void UninstallCheckRequestWebhookAndUninstallSource()
    {
        static WebhookEvent Event(string type, string obj) => new(JsonNode.Parse("{\"id\":\"evt_1\",\"type\":\"" + type + "\",\"data\":{\"object\":" + obj + "}}") as JsonObject);
        var ev = Event(EventType.INSTALLATION_UNINSTALL_CHECK_REQUESTED, "{\"object\":\"uninstall_check_request\",\"id\":\"ucr_1\",\"app_id\":\"" + AppId + "\",\"platform\":\"android\",\"respond_by\":\"2026-10-27T12:00:00Z\",\"installations\":[{\"installation_id\":\"" + InstallationId + "\"}]}");
        var request = ev.AsUninstallCheckRequest()!;
        Assert.Equal(("ucr_1", AppId, "android"), (request.Id, request.AppId, request.Platform));
        Assert.Equal([InstallationId], request.Installations.Select(i => i.InstallationId).ToArray());
        Assert.Null(request.Status);
        Assert.Null(request.AnsweredCount);
        Assert.Null(request.Installations[0].Answered);
        Assert.Null(ev.AsInstall());
        Assert.Equal("installation.uninstall_check_requested", EventType.INSTALLATION_UNINSTALL_CHECK_REQUESTED);
        Assert.Contains(EventType.INSTALLATION_UNINSTALL_CHECK_REQUESTED, EventType.All);
        Assert.Equal(112, EventType.All.Count);
        var uninstalled = Event(EventType.INSTALL_UNINSTALLED, "{\"object\":\"install\",\"id\":\"ins_1\",\"uninstall_status\":\"uninstalled\",\"uninstall_source\":\"server_report\"}");
        Assert.Null(uninstalled.AsUninstallCheckRequest());
        Assert.Equal("server_report", uninstalled.AsInstall()!.UninstallSource);
        Assert.Null(Event(EventType.INSTALL_ATTRIBUTED, "{\"object\":\"install\"}").AsInstall()!.UninstallSource);
    }

    [Fact]
    public async Task CartEventsAreSentAsGivenAndTheCustomerIdIsNeverLogged()
    {
        var logs = new Logs();
        var s = new Scripted()
            .Then(200, "{\"object\":\"cart_events\",\"accepted\":2,\"duplicates\":0,\"dropped\":0,\"not_stored\":null,\"livemode\":false}")
            .Then(200, "{\"object\":\"cart_events\",\"accepted\":0,\"duplicates\":0,\"dropped\":0,\"not_stored\":\"consent_denied\",\"livemode\":false}")
            .Then(422, "{\"error\":{\"type\":\"invalid_request\",\"code\":\"private_mode_field_rejected\",\"message\":\"customer_id is not accepted in private mode.\",\"param\":\"customer_id\"}}");
        using var c = Client(s, logs);
        var result = await c.Carts.ReportEventsAsync(new ReportCartEventsParams
        {
            CustomerId = CustomerId,
            Events =
            [
                new CartEvent { EventId = "cart-7f3a9c21", Type = "add_to_cart", ProductId = "sku_123", Quantity = 2, UnitAmountMinor = 450000, Currency = "NGN", OccurredAt = "2026-10-26T11:30:00+01:00" },
                new CartEvent { EventId = "cart-7f3a9c22", Type = "checkout_started" },
            ],
        });
        Assert.Equal(("cart_events", (int?)2, (int?)0, (int?)0, (string?)null), (result.Object, result.Accepted, result.Duplicates, result.Dropped, result.NotStored));
        Assert.Equal("/v1/carts/events", s.Requests[0].Request.RequestUri!.AbsolutePath);
        Assert.True(Guid.TryParse(Header(s.Requests[0].Request, "Idempotency-Key"), out _));
        Assert.True(Same("{\"customer_id\":\"" + CustomerId + "\",\"events\":[{\"event_id\":\"cart-7f3a9c21\",\"type\":\"add_to_cart\",\"product_id\":\"sku_123\",\"quantity\":2,\"unit_amount_minor\":450000,\"currency\":\"NGN\",\"occurred_at\":\"2026-10-26T11:30:00+01:00\"},{\"event_id\":\"cart-7f3a9c22\",\"type\":\"checkout_started\",\"occurred_at\":\"2026-10-26T12:00:00Z\"}]}", s.Requests[0].Body));
        var denied = await c.Carts.ReportEventsAsync(new ReportCartEventsParams
        {
            ClickId = "clk_1",
            Consent = new Dictionary<string, object?> { ["analytics"] = "denied" },
            Events = [new CartEvent { EventId = "cart-viewed-001", Type = "cart_viewed" }],
        });
        Assert.Equal("consent_denied", denied.NotStored);
        Assert.True(Same("{\"click_id\":\"clk_1\",\"consent\":{\"analytics\":\"denied\"},\"events\":[{\"event_id\":\"cart-viewed-001\",\"type\":\"cart_viewed\",\"occurred_at\":\"2026-10-26T12:00:00Z\"}]}", s.Requests[1].Body));
        var refused = await Assert.ThrowsAsync<PrivateModeFieldRejectedException>(() => c.Carts.ReportEventsAsync(new ReportCartEventsParams { CustomerId = CustomerId, Events = [new CartEvent { EventId = "cart-7f3a9c21", Type = "cart_viewed" }] }));
        Assert.Equal(("customer_id", (int?)422), (refused.Field, refused.HttpStatus));
        Assert.DoesNotContain(CustomerId, refused.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(logs.Lines, l => l.Contains(CustomerId, StringComparison.Ordinal));
    }

    [Fact]
    public async Task NoCartEventsIsRefusedLocally()
    {
        var s = new Scripted();
        using var c = Client(s);
        var none = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Carts.ReportEventsAsync(new ReportCartEventsParams { CustomerId = CustomerId, Events = [] }));
        Assert.Equal(("invalid_argument", "events", (int?)null), (none.Code, none.Param, none.HttpStatus));
        Assert.DoesNotContain(CustomerId, none.Message, StringComparison.Ordinal);
        await Assert.ThrowsAsync<InvalidRequestException>(() => c.Carts.ReportEventsAsync(new ReportCartEventsParams { CustomerId = CustomerId }));
        var nullEvent = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Carts.ReportEventsAsync(new ReportCartEventsParams { Events = [new CartEvent { EventId = "cart-1234", Type = "cart_viewed" }, null!] }));
        Assert.Equal(("events", (int?)1), (nullEvent.Param, nullEvent.Index));
        Assert.Empty(s.Requests);
    }
}
