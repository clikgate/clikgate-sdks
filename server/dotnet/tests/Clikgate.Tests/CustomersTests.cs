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
        const string Seg = "{\"object\":\"segment\",\"id\":\"seg_1\",\"name\":\"A\",\"rules\":{\"match\":\"all\",\"conditions\":[]},\"size\":3,\"size_text\":\"3 customers now\"}";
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
        Assert.Equal(3, created.Size);
        Assert.Equal("3 customers now", created.SizeText);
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
        Assert.Equal(112, EventType.All.Count);
        Assert.Contains("inapp_message.published", EventType.All);
    }

    [Fact]
    public async Task TagsManualGroupsAndQuestionAnswersKeepCustomerIdsInBodiesAndReturnCsvText()
    {
        const string csv = "customer_id,status\r\nCUS-1,repeat\r\n\"Ọjà, ₦\",new\r\n";
        var s = new Scripted()
            .Then(200, CustomerJson.Replace("\"attributes\":{\"plan\":\"gold\"}", "\"attributes\":{\"plan\":\"gold\"},\"tags\":[\"vip\"]"))
            .Then(200, csv)
            .Then(201, "{\"object\":\"segment\",\"id\":\"seg_1\",\"kind\":\"manual\",\"rules\":{}}")
            .Then(200, "{\"object\":\"group_members_change\",\"changed\":1,\"unchanged\":0,\"not_found\":0,\"size\":3,\"size_text\":\"3 customers now\",\"livemode\":false}")
            .Then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"question_answer\",\"id\":\"qan_1\",\"option_ids\":[],\"rating\":5}],\"has_more\":false,\"next_cursor\":null}")
            .Then(200, csv);
        using var c = Client(s);
        Assert.Equal(new[] { "vip" }, (await c.Customers.SetTagsAsync(CustomerId, add: ["vip"])).Tags);
        Assert.Equal(csv, await c.Customers.ExportAsync(new ExportCustomersParams { Columns = [ExportColumn.CUSTOMER_ID, ExportColumn.STATUS] }));
        Assert.Equal("manual", (await c.Segments.CreateAsync(new CreateSegmentParams { Name = "Beta testers", Kind = "manual" })).Kind);
        var change = await c.Segments.AddMembersAsync("seg_1", [CustomerId]);
        Assert.Equal(1, change.Changed);
        Assert.Equal(3, change.Size);
        Assert.Equal("3 customers now", change.SizeText);
        Assert.Equal(5, (await c.QuestionAnswers.LookupPageAsync(CustomerId)).Data.Single().Rating);
        Assert.Equal(csv, await c.QuestionAnswers.ExportAsync("iam_1"));
        Assert.All(s.Requests, r => Assert.DoesNotContain(CustomerId, r.Request.RequestUri!.ToString(), StringComparison.Ordinal));
        var tags = JsonNode.Parse(s.Requests[0].Body!)!.AsObject();
        Assert.Equal(CustomerId, (string?)tags["customer_id"]);
        Assert.Equal("vip", (string?)tags["add"]![0]);
        Assert.False(tags.ContainsKey("remove"));
        Assert.Equal("status", (string?)JsonNode.Parse(s.Requests[1].Body!)!["columns"]![1]);
        var created = JsonNode.Parse(s.Requests[2].Body!)!.AsObject();
        Assert.Equal("manual", (string?)created["kind"]);
        Assert.False(created.ContainsKey("rules"));
        Assert.Equal(CustomerId, (string?)JsonNode.Parse(s.Requests[3].Body!)!["customer_ids"]![0]);
        Assert.Equal("/v1/question-answers/export?message_id=iam_1", s.Requests[5].Request.RequestUri!.PathAndQuery);
    }

    [Fact]
    public async Task TagsManualGroupsAndQuestionAnswersLocalChecks()
    {
        var s = new Scripted();
        using var c = Client(s);
        Assert.Equal("customer_id", (await Assert.ThrowsAsync<InvalidRequestException>(() => c.Customers.SetTagsAsync("", add: ["vip"]))).Param);
        Assert.Equal("rules", (await Assert.ThrowsAsync<InvalidRequestException>(() => c.Segments.CreateAsync(new CreateSegmentParams { Name = "Rules without rules" }))).Param);
        Assert.Equal("customer_ids", (await Assert.ThrowsAsync<InvalidRequestException>(() => c.Segments.AddMembersAsync("seg_1", Array.Empty<string>()))).Param);
        Assert.Equal("customer_ids", (await Assert.ThrowsAsync<InvalidRequestException>(() => c.Segments.RemoveMembersAsync("seg_1", null!))).Param);
        Assert.Equal("customer_ids", (await Assert.ThrowsAsync<InvalidRequestException>(() => c.Segments.AddMembersAsync("seg_1", new[] { "CUS-1", null! }))).Param);
        Assert.Equal("segment_id", (await Assert.ThrowsAsync<InvalidRequestException>(() => c.Segments.AddMembersAsync("", ["CUS-1"]))).Param);
        Assert.Equal("message_id", (await Assert.ThrowsAsync<InvalidRequestException>(() => c.QuestionAnswers.ListPageAsync(""))).Param);
        Assert.Equal("message_id", Assert.Throws<InvalidRequestException>(() => c.QuestionAnswers.ListAsync("")).Param);
        Assert.Equal("message_id", (await Assert.ThrowsAsync<InvalidRequestException>(() => c.QuestionAnswers.SummaryAsync(""))).Param);
        Assert.Equal("message_id", (await Assert.ThrowsAsync<InvalidRequestException>(() => c.QuestionAnswers.ExportAsync(""))).Param);
        Assert.Equal("customer_id", Assert.Throws<InvalidRequestException>(() => c.QuestionAnswers.LookupAsync("")).Param);
        Assert.Equal("customer_id", (await Assert.ThrowsAsync<InvalidRequestException>(() => c.QuestionAnswers.LookupPageAsync(""))).Param);
        Assert.Empty(s.Requests);
    }

    [Fact]
    public async Task TagsInUseTagFilterExportColumnsAndPagedAnswerLookups()
    {
        var s = new Scripted()
            .Then(200, "{\"object\":\"list\",\"data\":[{\"tag\":\"vip\",\"customers\":1204,\"customers_text\":\"1,204 customers\"},{\"tag\":\"beta\",\"customers\":null,\"customers_text\":\"Fewer than 10\"}]}")
            .Then(200, "a,b\r\n")
            .Then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"question_answer\",\"id\":\"qan_1\"}],\"has_more\":true,\"next_cursor\":\"cur_2\"}")
            .Then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"question_answer\",\"id\":\"qan_2\"}],\"has_more\":false,\"next_cursor\":null}");
        using var c = Client(s);
        var tags = await c.Customers.ListTagsAsync();
        Assert.Equal("vip", tags.Data[0].Tag);
        Assert.Equal(1204, tags.Data[0].Customers);
        Assert.Null(tags.Data[1].Customers);
        Assert.Equal(HttpMethod.Get, s.Requests[0].Request.Method);
        Assert.Equal("/v1/customers/tags", s.Requests[0].Request.RequestUri!.AbsolutePath);
        await c.Customers.ExportAsync(new ExportCustomersParams { Filters = new CustomerFilters { Tag = ["vip", "beta"] }, Columns = [ExportColumn.CUSTOMER_ID, ExportColumn.PAID_SO_FAR_MINOR] });
        var export = JsonNode.Parse(s.Requests[1].Body!)!;
        Assert.Equal("paid_so_far_minor", (string?)export["columns"]![1]);
        Assert.Equal("beta", (string?)export["filters"]!["tag"]![1]);
        var ids = new List<string?>();
        await foreach (var a in c.QuestionAnswers.LookupAsync(CustomerId, limit: 1))
        {
            ids.Add(a.Id);
        }
        Assert.Equal(new[] { "qan_1", "qan_2" }, ids);
        Assert.False(JsonNode.Parse(s.Requests[2].Body!)!.AsObject().ContainsKey("starting_after"));
        var second = JsonNode.Parse(s.Requests[3].Body!)!;
        Assert.Equal("cur_2", (string?)second["starting_after"]);
        Assert.Equal(CustomerId, (string?)second["customer_id"]);
        Assert.NotEqual(s.Requests[2].Request.Headers.GetValues("Idempotency-Key").Single(), s.Requests[3].Request.Headers.GetValues("Idempotency-Key").Single());
        Assert.DoesNotContain(CustomerId, s.Requests[3].Request.RequestUri!.ToString(), StringComparison.Ordinal);
    }
}
