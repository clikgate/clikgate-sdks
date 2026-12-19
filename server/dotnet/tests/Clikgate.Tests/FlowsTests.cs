using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Xunit;

namespace Clikgate.Tests;

public class FlowsTests
{
    private const string Key = "cg_test_unit000000000000";
    private const string CustomerId = "CUS-77-secret";
    private const string FlowJson = "{\"object\":\"flow\",\"id\":\"flw_1\",\"name\":\"Welcome\",\"status\":\"live\",\"definition\":{\"steps\":[]},\"people_in_flow\":null,\"people_in_flow_text\":\"Fewer than 10\",\"approval\":{\"required\":true,\"rejection_reason\":null}}";

    private sealed class Logs : IClikgateLogger
    {
        public List<string> Lines { get; } = [];

        public void Log(ClikgateLogLevel level, string code, string message) => Lines.Add(code + " " + message);
    }

    private sealed class Scripted : HttpMessageHandler
    {
        private readonly Queue<(int Status, string Body, string Type)> _answers = new();

        public List<(HttpRequestMessage Request, string? Body)> Requests { get; } = [];

        public Scripted Then(int status, string body, string type = "application/json")
        {
            _answers.Enqueue((status, body, type));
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
            var (status, text, type) = _answers.Count > 0 ? _answers.Dequeue() : (500, "{}", "application/json");
            return new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(text, Encoding.UTF8, type) };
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

    private static bool Same(string expected, string? actual) => JsonNode.DeepEquals(JsonNode.Parse(expected), actual is null ? null : JsonNode.Parse(actual));

    [Fact]
    public async Task PeopleGoInTheBodyAndAreNeverLogged()
    {
        var logs = new Logs();
        var s = new Scripted()
            .Then(200, "{\"object\":\"flow_people_request\",\"accepted\":2,\"unknown\":1,\"livemode\":false}")
            .Then(200, "{\"object\":\"flow_people_request\",\"accepted\":1,\"unknown\":0}")
            .Then(200, "{\"object\":\"flow_people_request\",\"accepted\":40,\"unknown\":0}")
            .Then(200, "{\"object\":\"flow_people_request\",\"accepted\":0,\"unknown\":0}");
        using var c = Client(s, logs);
        var added = await c.Flows.AddPeopleAsync("flw_1", [CustomerId, "CUS-2"]);
        Assert.Equal((2, 1), (added.Accepted, added.Unknown));
        await c.Flows.RemovePeopleAsync("flw_1", [CustomerId]);
        await c.Flows.AddSegmentAsync("flw_1", "seg_1");
        await c.Flows.RemoveEveryoneAsync("flw_1");
        Assert.Equal(["/v1/flows/flw_1/people", "/v1/flows/flw_1/people/remove", "/v1/flows/flw_1/people", "/v1/flows/flw_1/people/remove"], s.Requests.Select(r => r.Request.RequestUri!.AbsolutePath).ToArray());
        Assert.True(Same("{\"customer_ids\":[\"CUS-77-secret\",\"CUS-2\"]}", s.Requests[0].Body));
        Assert.True(Same("{\"segment_id\":\"seg_1\"}", s.Requests[2].Body));
        Assert.True(Same("{\"everyone\":true}", s.Requests[3].Body));
        Assert.All(s.Requests, r => Assert.DoesNotContain(CustomerId, r.Request.RequestUri!.ToString(), StringComparison.Ordinal));
        Assert.DoesNotContain(logs.Lines, l => l.Contains(CustomerId, StringComparison.Ordinal));
    }

    [Fact]
    public async Task FlowsListPagesWithTheFiltersAndDates()
    {
        var s = new Scripted()
            .Then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"flow\",\"id\":\"flw_1\",\"conversions\":null,\"hidden\":{\"conversions\":\"fewer_than_10\"}}],\"has_more\":true,\"next_cursor\":\"cur_2\",\"live_flow_limit\":null}")
            .Then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"flow\",\"id\":\"flw_2\",\"people_in_flow\":1204}],\"has_more\":false,\"next_cursor\":null}");
        using var c = Client(s);
        var items = new List<FlowListItem>();
        await foreach (var f in c.Flows.ListAsync(new ListFlowsParams { Status = "live", Q = "welcome", From = new DateTime(2026, 11, 17, 0, 0, 0, DateTimeKind.Utc), To = "2026-12-16", Limit = 1 }))
        {
            items.Add(f);
        }
        Assert.Equal(["flw_1", "flw_2"], items.Select(i => i.Id).ToArray());
        Assert.Null(items[0].Conversions);
        Assert.Equal("fewer_than_10", items[0].Hidden["conversions"]);
        Assert.Equal(1204, items[1].PeopleInFlow);
        Assert.Equal("?status=live&q=welcome&from=2026-11-17&to=2026-12-16&limit=1", s.Requests[0].Request.RequestUri!.Query);
        Assert.Equal("?status=live&q=welcome&from=2026-11-17&to=2026-12-16&limit=1&starting_after=cur_2", s.Requests[1].Request.RequestUri!.Query);
        Assert.All(s.Requests, r => Assert.Null(r.Body));
    }

    [Fact]
    public async Task FlowCallsSendTheRightRequests()
    {
        var s = new Scripted()
            .Then(201, FlowJson)
            .Then(200, FlowJson)
            .Then(200, "{\"object\":\"flow_check\",\"ok\":false,\"needs_approval\":true,\"problems\":[{\"code\":\"step_empty\",\"severity\":\"error\",\"step_id\":\"stp_1\"}],\"people_at_removed_steps\":null}")
            .Then(200, FlowJson)
            .Then(200, FlowJson)
            .Then(200, FlowJson)
            .Then(200, "{\"object\":\"flow_results\",\"totals\":{\"entered\":40,\"converted\":null,\"conversion_rate\":null,\"hidden\":{\"converted\":\"fewer_than_10\"}},\"lift\":{\"available\":false,\"verdict\":\"not_enough_people\"}}")
            .Then(200, "{\"object\":\"flow_breakdown\",\"rows\":[{\"value\":\"NG\",\"entered\":12,\"rate\":0.25}]}")
            .Then(200, "day,entered\n2026-12-15,40\n", "text/csv");
        using var c = Client(s);
        var flow = await c.Flows.CreateAsync(new CreateFlowParams { Name = "Welcome", TemplateKey = "welcome" });
        Assert.Equal("flw_1", flow.Id);
        Assert.Null(flow.PeopleInFlow);
        Assert.True(flow.Approval?.Required);
        Assert.NotNull(flow.Definition);
        await c.Flows.UpdateAsync("flw_1", new UpdateFlowParams { Canvas = new Dictionary<string, object?> { ["zoom"] = 1 } });
        var check = await c.Flows.CheckAsync("flw_1");
        Assert.Equal("step_empty", check.Problems.Single().Code);
        Assert.Null(check.PeopleAtRemovedSteps);
        await c.Flows.PublishAsync("flw_1", new PublishFlowParams { MovePolicy = "stay", Note = "Shorter" });
        await c.Flows.ApproveAsync("flw_1");
        await c.Flows.RejectAsync("flw_1", "Wrong discount");
        var results = await c.Flows.ResultsAsync("flw_1", new FlowReportParams { VersionId = "flv_1", From = "2026-11-17" });
        Assert.Equal(40, results.Totals?.Entered);
        Assert.Null(results.Totals?.Converted);
        Assert.Null(results.Totals?.ConversionRate);
        Assert.Equal("not_enough_people", results.Lift?.Verdict);
        var breakdown = await c.Flows.BreakdownAsync("flw_1", "country", new ReportPeriod { To = "2026-12-16" });
        Assert.Equal(0.25, breakdown.Rows.Single().Rate);
        var csv = await c.Flows.ExportAsync("flw_1", new FlowExportParams { Report = "steps" });
        Assert.Equal("day,entered\n2026-12-15,40\n", csv);

        var r = s.Requests;
        Assert.Equal(("POST", "/v1/flows"), (r[0].Request.Method.Method, r[0].Request.RequestUri!.AbsolutePath));
        Assert.True(Same("{\"name\":\"Welcome\",\"template_key\":\"welcome\"}", r[0].Body));
        Assert.Equal("PATCH", r[1].Request.Method.Method);
        Assert.True(Same("{\"canvas\":{\"zoom\":1}}", r[1].Body));
        Assert.True(Same("{}", r[2].Body));
        Assert.True(Same("{\"move_policy\":\"stay\",\"note\":\"Shorter\"}", r[3].Body));
        Assert.Null(r[4].Body);
        Assert.Equal("/v1/flows/flw_1/approve", r[4].Request.RequestUri!.AbsolutePath);
        Assert.True(Same("{\"reason\":\"Wrong discount\"}", r[5].Body));
        Assert.Equal("?from=2026-11-17&version_id=flv_1", r[6].Request.RequestUri!.Query);
        Assert.Equal("?category=country&to=2026-12-16", r[7].Request.RequestUri!.Query);
        Assert.Equal("/v1/flows/flw_1/export?report=steps", r[8].Request.RequestUri!.PathAndQuery);
    }

    [Fact]
    public async Task LocalChecksNameTheArgumentAndSendNothing()
    {
        var s = new Scripted();
        using var c = Client(s);
        async Task Check(Func<Task> call, string param)
        {
            var e = await Assert.ThrowsAsync<InvalidRequestException>(call);
            Assert.Equal(("invalid_argument", param, (int?)null), (e.Code, e.Param, e.HttpStatus));
            Assert.DoesNotContain(CustomerId, e.Message, StringComparison.Ordinal);
        }
        await Check(() => c.Flows.GetAsync(""), "flow_id");
        await Check(() => c.Flows.GetVersionAsync("flw_1", ""), "version_id");
        await Check(() => c.Flows.AddPeopleAsync("", [CustomerId]), "flow_id");
        await Check(() => c.Flows.AddPeopleAsync("flw_1", []), "customer_ids");
        await Check(() => c.Flows.RemovePeopleAsync("flw_1", null!), "customer_ids");
        await Check(() => c.Flows.AddSegmentAsync("flw_1", ""), "segment_id");
        await Check(() => c.Flows.RejectAsync("flw_1", ""), "reason");
        await Check(() => c.Flows.AbTestBreakdownAsync("flw_1", "", "platform"), "step_id");
        await Check(() => c.Flows.PickAbTestWinnerAsync("flw_1", "stp_1", ""), "path_key");
        await Check(() => c.Flows.BreakdownAsync("flw_1", ""), "category");
        await Check(() => c.WebsiteMessages.GetAsync(""), "message_id");
        await Check(() => c.WebsiteMessages.PickWinnerAsync("iam_1", ""), "variant");
        await Check(() => c.WebsiteMessages.AbBreakdownAsync("iam_1", ""), "category");
        await Check(() => c.DiscountCodeLists.GetAsync(""), "list_id");
        await Check(() => c.DiscountCodeLists.AddCodesAsync("dcl_1", []), "codes");
        await Check(() => c.CustomerImports.ImportRowsAsync([]), "rows");
        await Check(() => c.CustomerImports.GetAsync(""), "import_id");
        Assert.Empty(s.Requests);
    }

    [Fact]
    public async Task WebsiteMessagesSendOnlyTheFieldsSet()
    {
        var s = new Scripted()
            .Then(201, "{\"object\":\"website_message\",\"id\":\"iam_1\",\"format\":\"top_bar\",\"content\":{\"blocks\":[]},\"domains\":[\"shop.example.ng\"],\"used_in_flows\":[{\"flow_id\":\"flw_1\"}]}")
            .Then(200, "{\"object\":\"website_message\",\"id\":\"iam_1\",\"show_on_checkout\":true}")
            .Then(200, "{\"object\":\"website_message\",\"id\":\"iam_1\",\"status\":\"ended\"}")
            .Then(200, "{\"object\":\"website_message_results\",\"totals\":{\"views\":1200,\"people\":null,\"click_rate\":0.05},\"variants\":[{\"key\":\"a\",\"views\":600}]}");
        using var c = Client(s);
        var m = await c.WebsiteMessages.CreateAsync(new CreateWebsiteMessageParams
        {
            Name = "Free delivery bar",
            Format = "top_bar",
            Content = new Dictionary<string, object?> { ["blocks"] = new List<object?>() },
            Domains = ["shop.example.ng"],
            DesignMode = "match_site",
        });
        Assert.Equal(["shop.example.ng"], m.Domains.ToArray());
        Assert.Equal("flw_1", m.UsedInFlows.Single()["flow_id"]!.GetValue<string>());
        var updated = await c.WebsiteMessages.UpdateAsync("iam_1", new UpdateWebsiteMessageParams { ShowOnCheckout = true });
        Assert.True(updated.ShowOnCheckout);
        var ended = await c.WebsiteMessages.EndAsync("iam_1");
        Assert.Equal("ended", ended.Status);
        var results = await c.WebsiteMessages.ResultsAsync("iam_1", new ReportPeriod { From = "2026-11-17" });
        Assert.Equal(1200, results.Totals?.Views);
        Assert.Null(results.Totals?.People);
        Assert.Equal("a", results.Variants.Single().Key);

        Assert.True(Same("{\"name\":\"Free delivery bar\",\"format\":\"top_bar\",\"content\":{\"blocks\":[]},\"domains\":[\"shop.example.ng\"],\"design_mode\":\"match_site\"}", s.Requests[0].Body));
        Assert.True(Same("{\"show_on_checkout\":true}", s.Requests[1].Body));
        Assert.Equal(("POST", "/v1/website-messages/iam_1/end"), (s.Requests[2].Request.Method.Method, s.Requests[2].Request.RequestUri!.AbsolutePath));
        Assert.Null(s.Requests[2].Body);
        Assert.Equal("?from=2026-11-17", s.Requests[3].Request.RequestUri!.Query);

        var e = await Assert.ThrowsAsync<InvalidRequestException>(() => c.WebsiteMessages.CreateAsync(new CreateWebsiteMessageParams { Name = "x" }));
        Assert.Equal("format", e.Param);
    }

    [Fact]
    public async Task DiscountCodesAndCustomerImports()
    {
        var logs = new Logs();
        var s = new Scripted()
            .Then(200, "{\"object\":\"discount_code_upload\",\"added\":2,\"duplicates\":1,\"refused\":1,\"refused_by_reason\":{\"looks_personal\":1},\"refused_rows\":{\"looks_personal\":[4]},\"list\":{\"object\":\"discount_code_list\",\"id\":\"dcl_1\",\"available\":2}}")
            .Then(204, string.Empty)
            .Then(200, "{\"object\":\"customer_import\",\"id\":\"cim_1\",\"status\":\"queued\",\"total_rows\":2}");
        using var c = Client(s, logs);
        var upload = await c.DiscountCodeLists.AddCodesAsync("dcl_1", ["XMAS-1", "XMAS-2", "XMAS-1", "08031234567"]);
        Assert.Equal((2, 1, 1), (upload.Added, upload.Duplicates, upload.Refused));
        Assert.Equal(1, upload.RefusedByReason["looks_personal"]);
        Assert.Equal(2, upload.List?.Available);
        await c.DiscountCodeLists.DeleteAsync("dcl_1");
        var import = await c.CustomerImports.ImportRowsAsync(
        [
            new ImportRow(CustomerId)
            {
                CustomerSince = new DateTimeOffset(2024, 3, 1, 0, 0, 0, TimeSpan.Zero),
                Attributes = new Dictionary<string, object?> { ["plan"] = "gold" },
                Payments = [new ImportPayment(250000, "NGN", "2026-11-02T10:00:00Z")],
            },
            new ImportRow("CUS-2"),
        ]);
        Assert.Equal(("cim_1", "queued", 2), (import.Id, import.Status, import.TotalRows));
        Assert.Equal("DELETE", s.Requests[1].Request.Method.Method);
        Assert.True(Same(
            "{\"rows\":[{\"customer_id\":\"CUS-77-secret\",\"customer_since\":\"2024-03-01T00:00:00Z\",\"attributes\":{\"plan\":\"gold\"},\"payments\":[{\"amount_minor\":250000,\"currency\":\"NGN\",\"paid_at\":\"2026-11-02T10:00:00Z\"}]},{\"customer_id\":\"CUS-2\"}]}",
            s.Requests[2].Body));
        Assert.DoesNotContain(logs.Lines, l => l.Contains(CustomerId, StringComparison.Ordinal) || l.Contains("XMAS", StringComparison.Ordinal) || l.Contains("gold", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ReportsForOneVersionAndTheOldCalls()
    {
        var s = new Scripted().Then(200, "{\"tests\":[]}").Then(200, "{\"rows\":[]}").Then(200, "{\"rows\":[]}").Then(200, "{\"rows\":[]}").Then(200, "{\"rows\":[]}").Then(200, "day\n", "text/csv");
        using var c = Client(s);
        await c.Flows.AbTestsAsync("flw_1", new FlowReportParams { VersionId = "flv_1" });
        await c.Flows.BreakdownAsync("flw_1", "country", new FlowReportParams { VersionId = "flv_1", From = "2026-11-01" });
        await c.Flows.AbTestBreakdownAsync("flw_1", "stp_1", "platform", "flv_1", null, CancellationToken.None);
        await c.Flows.AbTestBreakdownAsync("flw_1", "stp_1", "platform", null, default);
        await c.Flows.AbTestsAsync("flw_1", new() { From = "2026-11-01" }, null, default);
        await c.Flows.ExportAsync("flw_1", new FlowExportParams { Report = "steps", VersionId = "flv_1" });
        Assert.Equal(
            [
                "/v1/flows/flw_1/ab-tests?version_id=flv_1",
                "/v1/flows/flw_1/breakdown?category=country&from=2026-11-01&version_id=flv_1",
                "/v1/flows/flw_1/ab-tests/stp_1/breakdown?category=platform&version_id=flv_1",
                "/v1/flows/flw_1/ab-tests/stp_1/breakdown?category=platform",
                "/v1/flows/flw_1/ab-tests?from=2026-11-01",
                "/v1/flows/flw_1/export?report=steps&version_id=flv_1",
            ],
            s.Requests.Select(r => r.Request.RequestUri!.PathAndQuery).ToArray());
    }

#if NET6_0_OR_GREATER
    [Fact]
    public async Task PeriodsTakeDateOnly()
    {
        var s = new Scripted().Then(200, "{\"object\":\"flow_ab_results\",\"tests\":[{\"step_id\":\"stp_1\",\"paths\":[{\"key\":\"a\",\"people\":null,\"hidden\":{\"people\":\"withheld\"}}]}]}");
        using var c = Client(s);
        var tests = await c.Flows.AbTestsAsync("flw_1", new ReportPeriod { From = new DateOnly(2026, 11, 17), To = new DateOnly(2026, 12, 16) });
        Assert.Equal("withheld", tests.Tests.Single().Paths.Single().Hidden["people"]);
        Assert.Equal("?from=2026-11-17&to=2026-12-16", s.Requests[0].Request.RequestUri!.Query);
    }
#endif

    [Fact]
    public void FlowWebhooksHaveTypedAccessors()
    {
        static WebhookEvent Event(string type, string obj) => new(JsonNode.Parse("{\"id\":\"evt_1\",\"type\":\"" + type + "\",\"data\":{\"object\":" + obj + "}}") as JsonObject);
        var entered = Event(EventType.FLOW_ENTERED, "{\"object\":\"flow_entry\",\"flow_id\":\"flw_1\",\"entry_id\":\"fle_1\",\"how\":\"api\",\"control\":false}");
        Assert.Equal(("flw_1", "fle_1", "api", (bool?)false), (entered.AsFlowEntry()!.FlowId, entered.AsFlowEntry()!.EntryId, entered.AsFlowEntry()!.How, entered.AsFlowEntry()!.Control));
        Assert.Null(entered.AsFlowEntry()!.ExitReason);
        Assert.Null(entered.AsFlowConversion());
        var exited = Event(EventType.FLOW_EXITED, "{\"object\":\"flow_entry\",\"customer_id\":null,\"exit_reason\":\"reached_goal\",\"ended_at\":\"2026-10-28T08:00:00Z\"}");
        Assert.Equal("reached_goal", exited.AsFlowEntry()!.ExitReason);
        Assert.NotNull(exited.AsFlowEntry()!.EndedAt);
        var converted = Event(EventType.FLOW_CONVERTED, "{\"object\":\"flow_conversion\",\"amount_minor\":750000,\"currency\":\"NGN\"}");
        Assert.Equal(750000, converted.AsFlowConversion()!.AmountMinor);
        Assert.Null(converted.AsFlowEntry());
        Assert.Null(converted.AsFlowStepFailure());
        var failed = Event(EventType.FLOW_STEP_FAILED, "{\"object\":\"flow_step_result\",\"step_type\":\"webhook\",\"attempts\":3}");
        Assert.Equal(3, failed.AsFlowStepFailure()!.Attempts);
        Assert.Null(failed.AsFlowEntry());
        Assert.Null(failed.AsFlowAction());
        Assert.Contains(EventType.FLOW_STEP_FAILED, EventType.All);
        Assert.Contains(EventType.FLOW_ACTION, EventType.All);
        Assert.Equal("flow.action", EventType.FLOW_ACTION);
        var unsent = Event(EventType.SEND_REQUEST_FAILED, "{\"object\":\"send_request\",\"id\":\"srq_1\",\"channel\":\"sms\",\"code\":\"no_contact\"}").AsSendRequestFailure()!;
        Assert.Equal("no_contact", unsent.Code);
        Assert.Null(unsent.CustomerId);
        Assert.Null(Event(EventType.SEND_REQUEST_CREATED, "{\"object\":\"send_request\"}").AsSendRequestFailure());
        Assert.Equal(112, EventType.All.Count);
    }

    [Fact]
    public void FlowActionIsTypedAndKeepsDetailsAsGiven()
    {
        static WebhookEvent Event(string type, string obj) => new(JsonNode.Parse("{\"id\":\"evt_1\",\"type\":\"" + type + "\",\"data\":{\"object\":" + obj + "}}") as JsonObject);
        var action = Event(EventType.FLOW_ACTION, "{\"object\":\"flow_action\",\"event_name\":\"loan_due\",\"flow_id\":\"flw_1\",\"step_id\":\"stp_tell_1\",\"entry_id\":\"fle_1\",\"details\":{\"amount\":\"5000\",\"nested\":{\"code\":\"SAVE10\"}},\"in_quiet_hours\":true,\"test\":false,\"customer_id\":\"CUS-77-secret\",\"livemode\":true,\"later_field\":1}");
        var a = action.AsFlowAction()!;
        Assert.Equal(("loan_due", "flw_1", "stp_tell_1", "fle_1"), (a.EventName, a.FlowId, a.StepId, a.EntryId));
        Assert.True(Same("{\"amount\":\"5000\",\"nested\":{\"code\":\"SAVE10\"}}", a.Details!.ToJsonString()));
        Assert.Equal((true, false, "CUS-77-secret", (bool?)true), (a.InQuietHours, a.Test, a.CustomerId, a.Livemode));
        Assert.Equal(1, a.Raw["later_field"]!.GetValue<int>());
        Assert.Null(action.AsFlowEntry());
        Assert.Null(action.AsFlowStepFailure());
        var test = Event(EventType.FLOW_ACTION, "{\"object\":\"flow_action\",\"event_name\":null,\"details\":{},\"in_quiet_hours\":false,\"test\":true}").AsFlowAction()!;
        Assert.Null(test.EventName);
        Assert.Null(test.CustomerId);
        Assert.True(test.Test);
        Assert.Empty(test.Details!);
        Assert.Null(Event(EventType.FLOW_ENTERED, "{\"object\":\"flow_entry\"}").AsFlowAction());
    }

    [Fact]
    public async Task WebsiteMessagesSendQAndReadTypedVersionsAndChecks()
    {
        var s = new Scripted()
            .Then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"website_message\",\"id\":\"iam_1\"}],\"has_more\":true,\"next_cursor\":\"cur_2\"}")
            .Then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"website_message\",\"id\":\"iam_2\"}],\"has_more\":false,\"next_cursor\":null}")
            .Then(200, "{\"object\":\"list\",\"data\":[],\"has_more\":false,\"next_cursor\":null}")
            .Then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"website_message_version\",\"id\":\"iav_1\",\"message_id\":\"iam_1\",\"version\":3,\"snapshot\":{\"format\":\"top_bar\"},\"published_by\":\"usr_1\",\"approved_by\":null,\"created_at\":\"2026-12-05T10:00:00Z\",\"livemode\":false}]}")
            .Then(200, "{\"object\":\"website_message_checks\",\"ready\":false,\"approval_required\":true,\"problems\":[{\"path\":\"content.en.headline\",\"code\":\"placeholder_unfilled\",\"severity\":\"error\",\"message\":\"Fill in {{amount}}.\"},{\"path\":\"translations.fr\",\"code\":\"translation_missing\",\"severity\":\"warning\",\"message\":\"French has no headline.\"}],\"language_summary\":\"English, French\",\"livemode\":false}");
        using var c = Client(s);
        var ids = new List<string?>();
        await foreach (var m in c.WebsiteMessages.ListAsync(new ListWebsiteMessagesParams { Status = "live", Q = "Spring Sale" }))
        {
            ids.Add(m.Id);
        }
        Assert.Equal(["iam_1", "iam_2"], ids.ToArray());
        await c.WebsiteMessages.ListPageAsync(new ListWebsiteMessagesParams { Q = "50%_off", Limit = 5 });
        Assert.Equal("?status=live&q=Spring%20Sale", s.Requests[0].Request.RequestUri!.Query);
        Assert.Equal("?status=live&q=Spring%20Sale&starting_after=cur_2", s.Requests[1].Request.RequestUri!.Query);
        Assert.Equal("?q=50%25_off&limit=5", s.Requests[2].Request.RequestUri!.Query);

        var versions = await c.WebsiteMessages.VersionsAsync("iam_1");
        var v = versions.Data.Single();
        Assert.Equal(("iav_1", "iam_1", (int?)3, "usr_1"), (v.Id, v.MessageId, v.Version, v.PublishedBy));
        Assert.Null(v.ApprovedBy);
        Assert.Equal("top_bar", v.Snapshot!["format"]!.GetValue<string>());
        Assert.NotNull(v.CreatedAt);
        Assert.Equal("website_message_version", v.Raw["object"]!.GetValue<string>());

        var checks = await c.WebsiteMessages.ChecksAsync("iam_1");
        Assert.Equal((false, true, "English, French", (bool?)false), (checks.Ready, checks.ApprovalRequired, checks.LanguageSummary, checks.Livemode));
        Assert.Equal(["content.en.headline", "translations.fr"], checks.Problems.Select(p => p.Path).ToArray());
        Assert.Equal(("placeholder_unfilled", "error", "Fill in {{amount}}."), (checks.Problems[0].Code, checks.Problems[0].Severity, checks.Problems[0].Message));
        Assert.Equal("warning", checks.Problems[1].Severity);
        Assert.Equal(["/v1/website-messages/iam_1/versions", "/v1/website-messages/iam_1/checks"], s.Requests.Skip(3).Select(r => r.Request.RequestUri!.AbsolutePath).ToArray());
    }
}
