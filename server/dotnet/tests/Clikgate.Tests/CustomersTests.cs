using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Xunit;

namespace Clikgate.Tests;

public class CustomersTests
{
    private const string Key = "cg_test_unit000000000000";
    private const string CustomerId = "CUS-77-secret";
    private const string CustomerJson = "{\"object\":\"customer\",\"id\":\"ctm_1\",\"customer_id\":\"CUS-77-secret\",\"status\":{\"key\":\"repeat\",\"name\":\"Repeat\",\"changed_at\":null},"
        + "\"paid_so_far\":{\"amount_minor\":4500000,\"currency\":\"NGN\"},\"segments\":[{\"id\":\"seg_1\",\"name\":\"A\"}],\"attributes\":{\"plan\":\"gold\"}}";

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

    private static ClikgateClient Client(Scripted s, IClikgateLogger? logger = null) => new(new ClikgateOptions
    {
        ApiKey = Key,
        HttpClient = new HttpClient(s),
        PrivateMode = PrivateMode.Off,
        MaxRetries = 0,
        ShutdownHooks = false,
        Logger = logger,
    });

    [Fact]
    public async Task CustomerIdsGoInTheBodyNeverInTheUrl()
    {
        var s = new Scripted()
            .Then(200, CustomerJson)
            .Then(200, "{\"object\":\"customer_timeline\",\"customer\":\"ctm_1\",\"data\":[],\"has_more\":false,\"next_cursor\":null}")
            .Then(200, CustomerJson)
            .Then(201, "{\"object\":\"customer_deletion\",\"id\":\"ctd_1\",\"status\":\"done\",\"removed\":{\"trail_events\":3}}");
        using var c = Client(s);
        var customer = await c.Customers.GetAsync(CustomerId);
        Assert.Equal("repeat", customer.Status?.Key);
        Assert.Equal(4500000, customer.PaidSoFar?.AmountMinor);
        Assert.Equal("seg_1", customer.Segments.Single().Id);
        await c.Customers.TimelineAsync(CustomerId, new CustomerTimelineParams { Before = DateTimeOffset.Parse("2026-10-26T11:00:00Z", System.Globalization.CultureInfo.InvariantCulture), Limit = 20 });
        await c.Customers.SetAttributesAsync(CustomerId, new Dictionary<string, object?> { ["plan"] = "gold", ["trial_source"] = null });
        var deletion = await c.Customers.DeleteAsync(CustomerId);
        Assert.Equal("ctd_1", deletion.Id);
        Assert.Equal(3, deletion.Removed["trail_events"]);
        foreach (var (req, body) in s.Requests)
        {
            Assert.Equal(HttpMethod.Post, req.Method);
            Assert.DoesNotContain(CustomerId, req.RequestUri!.ToString(), StringComparison.Ordinal);
            Assert.Equal(CustomerId, JsonNode.Parse(body!)!["customer_id"]!.GetValue<string>());
        }
        Assert.Equal(["/v1/customers/lookup", "/v1/customers/timeline", "/v1/customers/attributes", "/v1/customer-deletions"], s.Requests.Select(r => r.Request.RequestUri!.AbsolutePath).ToArray());
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse("{\"customer_id\":\"CUS-77-secret\",\"before\":\"2026-10-26T11:00:00Z\",\"limit\":20}"), JsonNode.Parse(s.Requests[1].Body!)));
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse("{\"customer_id\":\"CUS-77-secret\",\"attributes\":{\"plan\":\"gold\",\"trial_source\":null}}"), JsonNode.Parse(s.Requests[2].Body!)));
    }

    [Fact]
    public async Task LocalChecksNameTheArgumentNeverTheValue()
    {
        var s = new Scripted();
        using var c = Client(s);
        var e = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Customers.GetAsync(""));
        Assert.Equal(("invalid_argument", "customer_id", (int?)null), (e.Code, e.Param, e.HttpStatus));
        e = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Customers.SetAttributesAsync(CustomerId, null!));
        Assert.Equal("attributes", e.Param);
        Assert.DoesNotContain(CustomerId, e.Message, StringComparison.Ordinal);
        e = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Customers.GetDeletionAsync(""));
        Assert.Equal("deletion_id", e.Param);
        e = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Segments.GetAsync(""));
        Assert.Equal("segment_id", e.Param);
        e = await Assert.ThrowsAsync<InvalidRequestException>(() => c.Segments.CreateAsync(new CreateSegmentParams { Name = "A" }));
        Assert.Equal("rules", e.Param);
        e = Assert.Throws<InvalidRequestException>(() => c.Segments.MembersAsync(""));
        Assert.Equal("segment_id", e.Param);
        Assert.Empty(s.Requests);
    }

    [Fact]
    public async Task NotFoundNeverCarriesTheId()
    {
        var logs = new Logs();
        var s = new Scripted().Then(404, "{\"error\":{\"type\":\"not_found\",\"code\":\"customer_not_found\",\"message\":\"No customer with this customer ID.\",\"param\":\"customer_id\",\"request_id\":\"req_1\"}}");
        using var c = Client(s, logs);
        var e = await Assert.ThrowsAsync<NotFoundException>(() => c.Customers.GetAsync(CustomerId));
        Assert.Equal("customer_not_found", e.Code);
        Assert.DoesNotContain(CustomerId, e.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(CustomerId, e.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(logs.Lines, l => l.IndexOf(CustomerId, StringComparison.Ordinal) >= 0);
    }

    [Fact]
    public async Task ListFollowsTheBodyCursorAndKeepsTheFilters()
    {
        var s = new Scripted()
            .Then(200, "{\"object\":\"list\",\"data\":[{\"id\":\"ctm_1\"}],\"has_more\":true,\"next_cursor\":\"c2\",\"columns\":[],\"private_mode\":false}")
            .Then(200, "{\"object\":\"list\",\"data\":[{\"id\":\"ctm_2\"}],\"has_more\":false,\"next_cursor\":null,\"columns\":[\"customer_id\"],\"private_mode\":false}");
        using var c = Client(s);
        var ids = new List<string?>();
        await foreach (var x in c.Customers.ListAsync(new ListCustomersParams { Filters = new CustomerFilters { Status = ["repeat"], AppInstalled = false, FirstSeenFrom = new DateTime(2026, 9, 1) }, Sort = "-paid_minor" }))
        {
            ids.Add(x.Id);
        }
        Assert.Equal(["ctm_1", "ctm_2"], ids);
        Assert.True(JsonNode.DeepEquals(
            JsonNode.Parse("{\"filters\":{\"status\":[\"repeat\"],\"app_installed\":false,\"first_seen_from\":\"2026-09-01\"},\"sort\":\"-paid_minor\",\"cursor\":\"c2\"}"),
            JsonNode.Parse(s.Requests[1].Body!)));
        Assert.NotEqual(s.Requests[0].Request.Headers.GetValues("Idempotency-Key").Single(), s.Requests[1].Request.Headers.GetValues("Idempotency-Key").Single());
    }

    [Fact]
    public async Task SegmentsCreateUpdateDeleteMembersSummary()
    {
        const string Seg = "{\"object\":\"segment\",\"id\":\"seg_1\",\"name\":\"A\",\"rules\":{\"match\":\"all\",\"conditions\":[]},\"size\":null,\"size_text\":\"Fewer than 10\"}";
        var s = new Scripted()
            .Then(201, Seg)
            .Then(200, Seg)
            .Then(204, "")
            .Then(200, "{\"object\":\"list\",\"data\":[{\"customer\":\"ctm_1\"}],\"has_more\":true,\"next_cursor\":\"ctm_1\",\"total\":2}")
            .Then(200, "{\"object\":\"list\",\"data\":[{\"customer\":\"ctm_2\"}],\"has_more\":false,\"next_cursor\":null,\"total\":2}")
            .Then(200, "{\"object\":\"segment_page\",\"segment\":" + Seg + ",\"sample\":[]}")
            .Then(200, "{\"object\":\"list\",\"data\":[" + Seg + "],\"limit\":20,\"used\":1}");
        using var c = Client(s);
        var created = await c.Segments.CreateAsync(new CreateSegmentParams { Name = "A", Rules = new Dictionary<string, object?> { ["match"] = "all", ["conditions"] = new List<object?>() } });
        Assert.Null(created.Size);
        await c.Segments.UpdateAsync("seg_1", new UpdateSegmentParams { Description = null });
        await c.Segments.DeleteAsync("seg_1");
        var members = new List<string?>();
        await foreach (var m in c.Segments.MembersAsync("seg_1", limit: 1))
        {
            members.Add(m.Customer);
        }
        Assert.Equal(["ctm_1", "ctm_2"], members);
        Assert.Equal("seg_1", (await c.Segments.SummaryAsync("seg_1")).Segment?.Id);
        var list = await c.Segments.ListAsync();
        Assert.Equal(1, list.Used);
        Assert.Equal(20, list.Limit);
        Assert.Equal("{\"description\":null}", s.Requests[1].Body);
        Assert.Equal(HttpMethod.Delete, s.Requests[2].Request.Method);
        Assert.Null(s.Requests[2].Body);
        Assert.Equal("?limit=1&starting_after=ctm_1", s.Requests[4].Request.RequestUri!.Query);
    }

    [Fact]
    public async Task UpdateSegmentSendsOnlyWhatWasSet()
    {
        var s = new Scripted().Then(200, "{\"object\":\"segment\",\"id\":\"seg_1\"}");
        using var c = Client(s);
        await c.Segments.UpdateAsync("seg_1", new UpdateSegmentParams { Name = "B" });
        Assert.Equal("{\"name\":\"B\"}", s.Requests[0].Body);
    }

    [Fact]
    public void WebhookAccessorsForCustomerAndSegmentEvents()
    {
        const string Secret = "whsec_unit_customers";
        static WebhookEvent Verify(string type, string obj)
        {
            var body = "{\"id\":\"evt_1\",\"object\":\"event\",\"type\":\"" + type + "\",\"api_version\":\"2026-10-01\",\"created_at\":\"2026-10-26T12:00:00Z\",\"organization_id\":\"org_1\",\"livemode\":false,\"data\":{\"object\":" + obj + "}}";
            const long T = 1_793_016_000;
            using var h = new HMACSHA256(Encoding.UTF8.GetBytes(Secret));
            var hex = string.Concat(h.ComputeHash(Encoding.UTF8.GetBytes(T + "." + body)).Select(b => b.ToString("x2", System.Globalization.CultureInfo.InvariantCulture)));
            return Webhooks.Verify(body, "t=" + T + ",v1=" + hex, Secret, 300, T);
        }
        var change = Verify(EventType.CUSTOMER_STATUS_CHANGED, "{\"object\":\"customer_status_change\",\"customer_id\":null,\"status\":\"inactive\",\"previous_status\":\"repeat\",\"occurred_at\":\"2026-10-26T11:00:00Z\",\"livemode\":false}");
        Assert.Equal("inactive", change.AsCustomerStatusChange()?.Status);
        Assert.Equal("repeat", change.AsCustomerStatusChange()?.PreviousStatus);
        Assert.Null(change.AsCustomerStatusChange()?.CustomerId);
        Assert.Null(change.AsSegmentMembership());
        foreach (var type in new[] { EventType.SEGMENT_ENTERED, EventType.SEGMENT_LEFT })
        {
            var ev = Verify(type, "{\"object\":\"segment_membership\",\"customer_id\":\"CUS-1\",\"segment_id\":\"seg_1\",\"occurred_at\":\"2026-10-26T11:00:00Z\",\"livemode\":false}");
            Assert.Equal("seg_1", ev.AsSegmentMembership()?.SegmentId);
            Assert.Equal("CUS-1", ev.AsSegmentMembership()?.CustomerId);
            Assert.Null(ev.AsCustomerStatusChange());
        }
        Assert.Null(Verify("segment.recounted", "{\"object\":\"segment\",\"id\":\"seg_1\"}").AsSegmentMembership());
        Assert.Null(Verify("customer.status_changed", "\"nope\"").AsCustomerStatusChange());
        Assert.Equal(104, EventType.All.Count);
        Assert.Contains("inapp_message.published", EventType.All);
    }
}
