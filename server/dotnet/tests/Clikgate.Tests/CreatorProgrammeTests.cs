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

public class CreatorProgrammeTests
{
    private const string Key = "cg_live_unit000000000000";
    private const string ExternalUserId = "app-user-secret-7781";
    private const string Note = "KYC secret note";
    private const string Email = "tola-secret@example.com";

    private const string EarningJson =
        "{\"object\":\"partner_earning\",\"id\":\"pen_1\",\"program_id\":\"ppg_1\",\"partner_id\":\"prt_1\",\"kind\":\"rule\",\"status\":\"approved\","
        + "\"reward_type\":\"in_app\",\"amount_minor\":0,\"currency\":\"NGN\",\"reward_label\":\"1 month Premium\",\"reward_key\":\"premium_1m\",\"quantity\":1,"
        + "\"value_minor\":250000,\"hold_until\":\"2027-01-10T00:00:00Z\",\"hold_extended_days\":30,\"delivery\":\"server\",\"delivery_status\":\"requested\","
        + "\"livemode\":true,\"future_field\":\"kept\"}";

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

        public string Path(int i) => Requests[i].Request.RequestUri!.PathAndQuery;

        public string Method(int i) => Requests[i].Request.Method.Method;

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

    private static bool Same(string expected, string? actual) => JsonNode.DeepEquals(JsonNode.Parse(expected), actual is null ? null : JsonNode.Parse(actual));

    [Fact]
    public async Task DecisionsCallTheEarningRoutesAndNeverLogTheNote()
    {
        var s = new Scripted().Then(200, EarningJson).Then(200, EarningJson).Then(200, EarningJson).Then(200, EarningJson);
        var logs = new Logs();
        using var c = Client(s, logs);
        var approved = await c.CreatorProgramme.ApproveAsync("ppg_1", "pen_1");
        Assert.Equal(("POST", "/v1/partner-programs/ppg_1/earnings/pen_1/approve", (string?)null), (s.Method(0), s.Path(0), s.Requests[0].Body));
        Assert.True(s.Requests[0].Request.Headers.Contains("Idempotency-Key"));
        Assert.Equal(("approved", "1 month Premium", 250000L, 30), (approved.Status, approved.RewardLabel, approved.ValueMinor, approved.HoldExtendedDays));
        Assert.Equal(new DateTimeOffset(2027, 1, 10, 0, 0, 0, TimeSpan.Zero), approved.HoldUntil);
        Assert.Equal("kept", approved.Raw["future_field"]!.GetValue<string>());

        await c.CreatorProgramme.RejectAsync("ppg_1", "pen_1", new RejectEarningParams { ReasonCode = RejectReason.NOT_ELIGIBLE, Note = Note });
        Assert.Equal("/v1/partner-programs/ppg_1/earnings/pen_1/reject", s.Path(1));
        Assert.True(Same("{\"reason_code\":\"not_eligible\",\"note\":\"KYC secret note\"}", s.Requests[1].Body));

        await c.CreatorProgramme.HoldAsync("ppg_1", "pen_1", new HoldEarningParams { Days = 30, ReasonCode = RejectReason.OTHER });
        Assert.True(Same("{\"days\":30,\"reason_code\":\"other\"}", s.Requests[2].Body));

        await c.CreatorProgramme.ReverseAsync("ppg_1", "pen_1", new ReverseEarningParams { ReasonCode = RejectReason.REFUNDED });
        Assert.Equal("/v1/partner-programs/ppg_1/earnings/pen_1/reverse", s.Path(3));
        Assert.True(Same("{\"reason_code\":\"refunded\"}", s.Requests[3].Body));
        Assert.DoesNotContain(logs.Lines, l => l.Contains(Note, StringComparison.Ordinal));
    }

    [Fact]
    public async Task DeliveryCalls()
    {
        var s = new Scripted().Then(200, EarningJson).Then(200, EarningJson).Then(200, EarningJson).Then(200, EarningJson).Then(200, EarningJson);
        using var c = Client(s);
        await c.CreatorProgramme.MarkDeliveredAsync("ppg_1", "pen_1", new MarkDeliveredParams { Reference = "GRANT-1" });
        Assert.Equal("/v1/partner-programs/ppg_1/earnings/pen_1/delivered", s.Path(0));
        Assert.True(Same("{\"reference\":\"GRANT-1\"}", s.Requests[0].Body));
        await c.CreatorProgramme.MarkDeliveredAsync("ppg_1", "pen_1");
        Assert.True(Same("{}", s.Requests[1].Body));
        await c.CreatorProgramme.MarkDeliveryFailedAsync("ppg_1", "pen_1", new MarkDeliveryFailedParams { Reason = DeliveryFailReason.USER_NOT_FOUND });
        Assert.Equal("/v1/partner-programs/ppg_1/earnings/pen_1/delivery-failed", s.Path(2));
        Assert.True(Same("{\"reason\":\"user_not_found\"}", s.Requests[2].Body));
        await c.CreatorProgramme.RetryDeliveryAsync("ppg_1", "pen_1");
        Assert.Equal(("/v1/partner-programs/ppg_1/earnings/pen_1/retry-delivery", (string?)null), (s.Path(3), s.Requests[3].Body));
        await c.CreatorProgramme.MarkGivenAsync("ppg_1", "pen_1");
        Assert.Equal("/v1/partner-programs/ppg_1/earnings/pen_1/mark-given", s.Path(4));
        Assert.True(Same("{}", s.Requests[4].Body));
    }

    [Fact]
    public async Task LinksAndAdjustmentsNeverLogTheValues()
    {
        var s = new Scripted()
            .Then(200, "{\"object\":\"partner_user_link\",\"partner_id\":\"prt_1\",\"program_id\":\"ppg_1\",\"linked\":true,\"external_user_id\":\"" + ExternalUserId + "\",\"person_id\":\"per_1\",\"linked_at\":\"2027-01-02T09:00:00Z\",\"livemode\":true}")
            .Then(200, "{\"object\":\"partner_user_link\",\"partner_id\":\"prt_1\",\"program_id\":\"ppg_1\",\"linked\":false,\"external_user_id\":null,\"person_id\":null,\"linked_at\":null,\"livemode\":true}")
            .Then(201, "{\"object\":\"partner_statement_adjustment\",\"id\":\"psa_1\",\"month\":\"2026-12\",\"text\":\"" + Note + "\",\"amount_minor\":-500000,\"currency\":\"NGN\",\"livemode\":true}");
        var logs = new Logs();
        using var c = Client(s, logs);
        var link = await c.CreatorProgramme.LinkUserAsync("ppg_1", "prt_1", new LinkCreatorUserParams { ExternalUserId = ExternalUserId, PersonId = "per_1" });
        Assert.Equal(("PUT", "/v1/partner-programs/ppg_1/partners/prt_1/external-user"), (s.Method(0), s.Path(0)));
        Assert.True(Same("{\"external_user_id\":\"" + ExternalUserId + "\",\"person_id\":\"per_1\"}", s.Requests[0].Body));
        Assert.Equal((true, ExternalUserId), (link.Linked!.Value, link.ExternalUserId));
        var unlinked = await c.CreatorProgramme.UnlinkUserAsync("ppg_1", "prt_1");
        Assert.Equal(("DELETE", (string?)null), (s.Method(1), s.Requests[1].Body));
        Assert.Equal((false, (string?)null), (unlinked.Linked!.Value, unlinked.ExternalUserId));
        var adj = await c.CreatorProgramme.AddStatementAdjustmentAsync("ppg_1", "prt_1", new AddStatementAdjustmentParams { Month = "2026-12", Text = Note, AmountMinor = -500000 });
        Assert.Equal("/v1/partner-programs/ppg_1/statements/2026-12/partners/prt_1/adjustments", s.Path(2));
        Assert.True(Same("{\"text\":\"" + Note + "\",\"amount_minor\":-500000}", s.Requests[2].Body));
        Assert.Equal(("psa_1", -500000L), (adj.Id, adj.AmountMinor));
        Assert.DoesNotContain(logs.Lines, l => l.Contains(ExternalUserId, StringComparison.Ordinal) || l.Contains(Note, StringComparison.Ordinal));
    }

    [Fact]
    public async Task ListsPageLazilyAndCreatorsAreTyped()
    {
        const string Creator = "{\"object\":\"partner\",\"id\":\"prt_1\",\"program_id\":\"ppg_1\",\"status\":\"active\",\"display_name\":\"Tola\",\"email\":\"" + Email + "\",\"code\":\"TOLA\",\"external_user_id\":null,\"livemode\":true}";
        var s = new Scripted()
            .Then(200, "{\"object\":\"list\",\"data\":[" + EarningJson + "],\"has_more\":true,\"next_cursor\":\"pen_1\"}")
            .Then(200, "{\"object\":\"list\",\"data\":[" + EarningJson.Replace("\"pen_1\"", "\"pen_2\"") + "],\"has_more\":false,\"next_cursor\":null}")
            .Then(200, "{\"object\":\"list\",\"data\":[" + Creator + "],\"has_more\":false,\"next_cursor\":null}")
            .Then(200, Creator)
            .Then(201, Creator);
        using var c = Client(s);
        var ids = new List<string?>();
        await foreach (var e in c.CreatorProgramme.ListEarningsAsync("ppg_1", new ListCreatorEarningsParams { Status = "awaiting_decision", RewardType = "in_app" }))
        {
            ids.Add(e.Id);
        }
        Assert.Equal(["pen_1", "pen_2"], ids);
        Assert.Equal("/v1/partner-programs/ppg_1/earnings?status=awaiting_decision&reward_type=in_app", s.Path(0));
        Assert.Equal("/v1/partner-programs/ppg_1/earnings?status=awaiting_decision&reward_type=in_app&starting_after=pen_1", s.Path(1));
        var page = await c.CreatorProgramme.ListCreatorsPageAsync("ppg_1", new ListCreatorsParams { Search = "tola", GroupId = "pgr_1" });
        Assert.Equal("/v1/partner-programs/ppg_1/partners?search=tola&group_id=pgr_1", s.Path(2));
        Assert.Equal(("TOLA", false), (page.Data[0].Code, page.HasMore));
        Assert.Equal("prt_1", (await c.CreatorProgramme.GetCreatorAsync("ppg_1", "prt_1")).Id);
        Assert.Equal("/v1/partner-programs/ppg_1/partners/prt_1", s.Path(3));
        await c.CreatorProgramme.AddCreatorAsync("ppg_1", new AddCreatorParams { DisplayName = "Tola", Email = Email, Handles = ["@tola"], SendInvitation = false, ExternalUserId = ExternalUserId });
        Assert.True(Same("{\"display_name\":\"Tola\",\"email\":\"" + Email + "\",\"handles\":[\"@tola\"],\"send_invitation\":false,\"external_user_id\":\"" + ExternalUserId + "\"}", s.Requests[4].Body));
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
        }
        await Check(() => c.CreatorProgramme.ApproveAsync("", "pen_1"), "program_id");
        await Check(() => c.CreatorProgramme.ApproveAsync("ppg_1", ""), "earning_id");
        await Check(() => c.CreatorProgramme.GetCreatorAsync("ppg_1", ""), "partner_id");
        await Check(() => c.CreatorProgramme.RejectAsync("ppg_1", "pen_1", new RejectEarningParams()), "reason_code");
        await Check(() => c.CreatorProgramme.HoldAsync("ppg_1", "pen_1", new HoldEarningParams { ReasonCode = "other" }), "days");
        await Check(() => c.CreatorProgramme.HoldAsync("ppg_1", "pen_1", new HoldEarningParams { Days = 30 }), "reason_code");
        await Check(() => c.CreatorProgramme.MarkDeliveryFailedAsync("ppg_1", "pen_1", new MarkDeliveryFailedParams()), "reason");
        await Check(() => c.CreatorProgramme.LinkUserAsync("ppg_1", "prt_1", new LinkCreatorUserParams { ExternalUserId = "" }), "external_user_id");
        await Check(() => c.CreatorProgramme.AddStatementAdjustmentAsync("ppg_1", "prt_1", new AddStatementAdjustmentParams { Month = "", Text = "x" }), "month");
        await Check(() => c.CreatorProgramme.AddStatementAdjustmentAsync("ppg_1", "prt_1", new AddStatementAdjustmentParams { Month = "2026-12", Text = "" }), "text");
        Assert.Empty(s.Requests);
    }

    [Fact]
    public async Task SettingsLinkedUserAndAdjustmentList()
    {
        const string Milestone = "{\"object\":\"partner_milestone\",\"id\":\"pml_1\",\"program_id\":\"ppg_1\",\"trigger\":\"install\",\"goal_key\":null,\"count\":100,\"amount_minor\":null,\"reward\":{\"type\":\"in_app\",\"label\":\"1 month Premium\",\"reward_key\":\"premium_1m\",\"quantity\":1,\"value_minor\":250000,\"delivery\":\"server\"},\"created_at\":\"2027-01-02T09:00:00Z\",\"livemode\":true}";
        const string Settings = "{\"object\":\"partner_decision_settings\",\"program_id\":\"ppg_1\",\"decision_mode\":\"business\",\"decision_timeout_days\":14,\"decision_timeout_action\":\"reject\",\"delivery_overdue_hours\":72,\"livemode\":true}";
        var s = new Scripted()
            .Then(200, "{\"object\":\"partner_user_link\",\"partner_id\":\"prt_1\",\"program_id\":\"ppg_1\",\"linked\":true,\"external_user_id\":\"" + ExternalUserId + "\",\"linked_by\":\"usr_1\",\"livemode\":true}")
            .Then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"partner_statement_adjustment\",\"id\":\"psa_1\",\"month\":\"2026-12\",\"text\":\"" + Note + "\",\"amount_minor\":-500000,\"created_by\":\"usr_1\"}]}")
            .Then(200, Settings)
            .Then(200, Settings)
            .Then(200, "{\"object\":\"list\",\"data\":[" + Milestone + "]}")
            .Then(200, "{\"object\":\"list\",\"data\":[" + Milestone + "]}")
            .Then(200, "{\"object\":\"list\",\"data\":[]}");
        var logs = new Logs();
        using var c = Client(s, logs);
        var cp = c.CreatorProgramme;

        var link = await cp.GetLinkedUserAsync("ppg_1", "prt_1");
        Assert.Equal(("GET", "/v1/partner-programs/ppg_1/partners/prt_1/external-user", "usr_1"), (s.Method(0), s.Path(0), link.LinkedBy));

        var notes = await cp.ListStatementAdjustmentsAsync("ppg_1", "prt_1", "2026-12");
        Assert.Equal(("GET", "/v1/partner-programs/ppg_1/statements/2026-12/partners/prt_1/adjustments", "usr_1"), (s.Method(1), s.Path(1), notes.Data[0].CreatedBy));

        Assert.Equal("business", (await cp.GetDecisionSettingsAsync("ppg_1")).DecisionMode);
        Assert.Equal("/v1/partner-programs/ppg_1/decision-settings", s.Path(2));

        var updated = await cp.UpdateDecisionSettingsAsync("ppg_1", new UpdateDecisionSettingsParams { DecisionMode = "business", DeliveryOverdueHours = 24 });
        Assert.Equal("PUT", s.Method(3));
        Assert.True(Same("{\"decision_mode\":\"business\",\"delivery_overdue_hours\":24}", s.Requests[3].Body));
        Assert.Equal(14, updated.DecisionTimeoutDays);

        var list = await cp.GetMilestonesAsync("ppg_1");
        Assert.Equal("/v1/partner-programs/ppg_1/milestones", s.Path(4));
        Assert.Equal(("premium_1m", 100L, (long?)null), (list.Data[0].Reward?.RewardKey, list.Data[0].Count, list.Data[0].AmountMinor));

        await cp.UpdateMilestonesAsync("ppg_1", [new CreatorMilestoneInput { Id = "pml_1", Trigger = "install", Count = 100, Reward = new CreatorMilestoneRewardInput { Type = "in_app", Label = "1 month Premium", RewardKey = "premium_1m", Quantity = 1 } }]);
        Assert.Equal("PUT", s.Method(5));
        Assert.True(Same("{\"milestones\":[{\"id\":\"pml_1\",\"trigger\":\"install\",\"count\":100,\"reward\":{\"type\":\"in_app\",\"label\":\"1 month Premium\",\"reward_key\":\"premium_1m\",\"quantity\":1}}]}", s.Requests[5].Body));
        Assert.Empty((await cp.UpdateMilestonesAsync("ppg_1", [])).Data);
        Assert.True(Same("{\"milestones\":[]}", s.Requests[6].Body));

        Assert.Equal("milestones", (await Assert.ThrowsAsync<InvalidRequestException>(() => cp.UpdateMilestonesAsync("ppg_1", null))).Param);
        Assert.Equal("month", (await Assert.ThrowsAsync<InvalidRequestException>(() => cp.ListStatementAdjustmentsAsync("ppg_1", "prt_1", ""))).Param);
        Assert.Equal(7, s.Requests.Count);
        Assert.DoesNotContain(logs.Lines, l => l.Contains(ExternalUserId, StringComparison.Ordinal));
    }

    [Fact]
    public async Task RefusalsAreTypedErrors()
    {
        var s = new Scripted()
            .Then(403, "{\"error\":{\"type\":\"permission\",\"code\":\"creator_rewards_automation_unavailable\",\"message\":\"Not on.\"}}")
            .Then(409, "{\"error\":{\"type\":\"conflict\",\"code\":\"clikgate_checks_flagged\",\"message\":\"Flagged.\"}}")
            .Then(409, "{\"error\":{\"type\":\"conflict\",\"code\":\"settled_use_adjustment\",\"message\":\"Paid.\"}}")
            .Then(422, "{\"error\":{\"type\":\"invalid_request\",\"code\":\"hold_extension_limit\",\"param\":\"days\",\"message\":\"Too long.\"}}")
            .Then(422, "{\"error\":{\"type\":\"invalid_request\",\"code\":\"test_mode_required\",\"message\":\"Test keys only.\"}}")
            .Then(403, "{\"error\":{\"type\":\"permission\",\"code\":\"live_mode_required\",\"message\":\"Live keys only.\"}}");
        using var c = Client(s);
        Assert.Equal("creator_rewards_automation_unavailable", (await Assert.ThrowsAsync<PermissionException>(() => c.CreatorProgramme.ApproveAsync("ppg_1", "pen_1"))).Code);
        Assert.Equal("clikgate_checks_flagged", (await Assert.ThrowsAsync<ConflictException>(() => c.CreatorProgramme.ApproveAsync("ppg_1", "pen_1"))).Code);
        Assert.Equal("settled_use_adjustment", (await Assert.ThrowsAsync<ConflictException>(() => c.CreatorProgramme.ReverseAsync("ppg_1", "pen_1", new ReverseEarningParams { ReasonCode = "refunded" }))).Code);
        var hold = await Assert.ThrowsAsync<InvalidRequestException>(() => c.CreatorProgramme.HoldAsync("ppg_1", "pen_1", new HoldEarningParams { Days = 30, ReasonCode = "other" }));
        Assert.Equal(("hold_extension_limit", "days"), (hold.Code, hold.Param));
        Assert.Equal("test_mode_required", (await Assert.ThrowsAsync<InvalidRequestException>(() => c.CreatorProgramme.CreateTestRewardAsync("ppg_1"))).Code);
        var live = await Assert.ThrowsAsync<PermissionException>(() => c.CreatorProgramme.LinkUserAsync("ppg_1", "prt_1", new LinkCreatorUserParams { ExternalUserId = ExternalUserId }));
        Assert.Equal("live_mode_required", live.Code);
        Assert.DoesNotContain(ExternalUserId, live.Message, StringComparison.Ordinal);
        Assert.Equal("/v1/partner-programs/ppg_1/test-reward", s.Path(4));
    }

    [Fact]
    public void ReasonCodeConstants()
    {
        Assert.Equal(["duplicate_customer", "refunded", "account_closed", "terms_broken", "not_eligible", "other"], RejectReason.All);
        Assert.Equal(["user_not_found", "account_closed", "not_eligible", "other"], DeliveryFailReason.All);
    }

    [Fact]
    public void TypedWebhookAccessorsMatchByFamily()
    {
        const string Secret = "whsec_unit_creators";
        static WebhookEvent Verify(string type, string obj)
        {
            var body = "{\"id\":\"evt_1\",\"object\":\"event\",\"type\":\"" + type + "\",\"api_version\":\"2026-10-01\",\"created_at\":\"2027-01-02T09:00:00Z\",\"organization_id\":\"org_1\",\"livemode\":true,\"data\":{\"object\":" + obj + "}}";
            const long T = 1_793_016_000;
            using var h = new HMACSHA256(Encoding.UTF8.GetBytes(Secret));
            var hex = string.Concat(h.ComputeHash(Encoding.UTF8.GetBytes(T + "." + body)).Select(b => b.ToString("x2", System.Globalization.CultureInfo.InvariantCulture)));
            return Webhooks.Verify(body, "t=" + T + ",v1=" + hex, Secret, 300, T);
        }
        var reward = Verify(EventType.PARTNER_REWARD_DELIVERY_REQUESTED, "{\"object\":\"partner_reward\",\"earning_id\":\"pen_1\",\"idempotency_key\":\"pen_1\",\"quantity\":1,\"external_user_id\":null,"
            + "\"partner\":{\"id\":\"prt_1\",\"code\":\"TOLA\",\"display_name\":\"Tola\",\"email\":\"" + Email + "\"},\"action\":{\"kind\":\"goal\",\"goal_key\":\"signed_up\"},\"checks\":{\"result\":\"passed\"},\"livemode\":true}");
        var r = reward.AsCreatorReward();
        Assert.NotNull(r);
        Assert.Equal(("pen_1", "TOLA", "goal", "passed", 1L), (r!.IdempotencyKey, r.Partner?.Code, r.Action?.Kind, r.Checks?.Result, r.Quantity));
        Assert.Null(reward.AsCreator());
        Assert.Null(reward.AsCreatorCommission());

        var commission = Verify(EventType.PARTNER_EARNING_DECISION_NEEDED, "{\"object\":\"partner_commission\",\"earning_id\":\"pen_1\",\"idempotency_key\":\"partner_earning.decision_needed:pen_1\",\"status\":\"needs_decision\",\"action\":{\"kind\":\"order\",\"order_id\":\"#1\",\"amount_minor\":4500000},\"delivery_fail_reason\":null}");
        var cm = commission.AsCreatorCommission();
        Assert.Equal(("pen_1", "#1", (string?)null), (cm?.EarningId, cm?.Action?.OrderId, cm?.Id));
        Assert.Null(commission.AsCreatorReward());

        var approved = Verify(EventType.PARTNER_EARNING_APPROVED, "{\"object\":\"partner_earning\",\"id\":\"pen_2\",\"kind\":\"rule\",\"post_tag_id\":\"ptg_1\",\"approved_at\":\"2027-01-02T09:00:00Z\"}");
        Assert.Equal(("pen_2", "ptg_1"), (approved.AsCreatorCommission()?.Id, approved.AsCreatorCommission()?.PostTagId));

        var linked = Verify(EventType.PARTNER_USER_LINKED, "{\"object\":\"partner_user_link\",\"partner_id\":\"prt_1\",\"program_id\":\"ppg_1\",\"external_user_id\":\"u1\",\"linked_at\":\"2027-01-02T09:00:00Z\",\"livemode\":true}");
        Assert.Equal("u1", linked.AsCreatorUserLink()?.ExternalUserId);
        Assert.Null(linked.AsCreator());
        Assert.Null(linked.AsCreatorMilestone());
        var unlinked = Verify(EventType.PARTNER_USER_UNLINKED, "{\"object\":\"partner_user_link\",\"partner_id\":\"prt_1\",\"program_id\":\"ppg_1\",\"external_user_id\":null,\"linked_at\":null,\"livemode\":true}");
        Assert.Equal(("prt_1", (string?)null), (unlinked.AsCreatorUserLink()?.PartnerId, unlinked.AsCreatorUserLink()?.ExternalUserId));
        Assert.Null(unlinked.AsCreator());
        var partner = Verify("partner.approved", "{\"object\":\"partner\",\"id\":\"prt_1\"}");
        Assert.Equal("prt_1", partner.AsCreator()?.Id);
        Assert.Null(partner.AsCreatorUserLink());

        var milestone = Verify(EventType.PARTNER_MILESTONE_REACHED, "{\"object\":\"partner_milestone_award\",\"id\":\"pma_1\",\"milestone_id\":\"pml_1\",\"trigger\":\"goal\",\"goal_key\":null,\"count\":10,\"earning_id\":null,\"reached_at\":\"2027-01-02T09:00:00Z\"}");
        var ma = milestone.AsCreatorMilestone();
        Assert.Equal((10L, "goal", (string?)null, "pma_1", "pml_1"), (ma?.Count, ma?.Trigger, ma?.GoalKey, ma?.Id, ma?.MilestoneId));
        Assert.Equal(DateTimeOffset.Parse("2027-01-02T09:00:00Z", System.Globalization.CultureInfo.InvariantCulture), ma?.ReachedAt);
        Assert.Null(milestone.AsCreator());
    }
}
