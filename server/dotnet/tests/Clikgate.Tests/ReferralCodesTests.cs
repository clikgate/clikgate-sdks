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

public class ReferralCodesTests
{
    private const string Key = "cg_test_unit000000000000";
    private const string CustomerId = "CUS-77-secret";
    private const string OwnerName = "Ada Secretname";

    private const string CodeJson =
        "{\"object\":\"referral_code\",\"id\":\"cod_1\",\"code\":\"LAGOSFAIR\",\"origin\":\"custom\",\"status\":\"active\",\"program_id\":\"rpg_1\","
        + "\"owner\":{\"type\":\"person\",\"referrer_id\":\"rfr_1\",\"partner_id\":null,\"display_name\":\"Ada\"},\"label\":\"Lagos trade fair\","
        + "\"valid_from\":null,\"valid_until\":\"2027-02-01T00:00:00Z\",\"max_uses\":500,\"platforms\":[\"ios\",\"android\"],\"countries\":[\"NG\"],"
        + "\"uses\":3,\"first_used_at\":\"2026-12-20T10:00:00Z\",\"locked\":true,\"link_id\":\"lnk_1\",\"url\":\"https://ciz.to/abc123\","
        + "\"code_url\":\"https://inv.example.ng/r/LAGOSFAIR\",\"qr_path\":\"/v1/links/lnk_1/qr\",\"created_by\":{\"type\":\"user\",\"id\":\"usr_1\"},"
        + "\"created_at\":\"2026-12-18T09:00:00Z\",\"updated_at\":\"2026-12-20T10:00:00Z\",\"stats\":{\"uses\":3,\"sign_ups\":2,\"goals\":1,"
        + "\"new_paying_customers\":1,\"confirmed_revenue\":[{\"currency\":\"NGN\",\"amount_minor\":250000}]},\"livemode\":false,\"future_field\":\"kept\"}";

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

    private static string Page(string item, bool hasMore, string? next) =>
        "{\"object\":\"list\",\"data\":[" + item + "],\"has_more\":" + (hasMore ? "true" : "false") + ",\"next_cursor\":" + (next is null ? "null" : "\"" + next + "\"") + "}";

    [Fact]
    public async Task CreateSendsTheOwnerByCustomerIdAndReadsTheTypedCode()
    {
        var logs = new Logs();
        var s = new Scripted().Then(201, CodeJson);
        using var c = Client(s, logs);
        var code = await c.ReferralCodes.CreateAsync(new CreateReferralCodeParams
        {
            ProgramId = "rpg_1",
            Owner = ReferralCodeOwner.Customer(CustomerId, OwnerName),
            Code = "lagosfair",
            ValidFrom = "2026-12-24T00:00:00Z",
            ValidUntil = new DateTimeOffset(2027, 2, 1, 1, 0, 0, TimeSpan.FromHours(1)),
            MaxUses = 500,
            Platforms = ["ios", "android"],
            Countries = ["NG"],
            Label = "Lagos trade fair",
        });
        Assert.Equal("/v1/referral-codes", s.Path(0));
        Assert.Equal("POST", s.Requests[0].Request.Method.Method);
        Assert.True(Same(
            "{\"program_id\":\"rpg_1\",\"owner\":{\"type\":\"person\",\"customer_user_id\":\"CUS-77-secret\",\"display_name\":\"Ada Secretname\"},\"code\":\"lagosfair\","
            + "\"valid_from\":\"2026-12-24T00:00:00Z\",\"valid_until\":\"2027-02-01T00:00:00Z\",\"max_uses\":500,\"platforms\":[\"ios\",\"android\"],\"countries\":[\"NG\"],\"label\":\"Lagos trade fair\"}",
            s.Requests[0].Body));
        Assert.Equal(("cod_1", "LAGOSFAIR", "custom", "active"), (code.Id, code.Code, code.Origin, code.Status));
        Assert.Equal(("person", "rfr_1", null, "Ada"), (code.Owner!.Type, code.Owner.ReferrerId, code.Owner.PartnerId, code.Owner.DisplayName));
        Assert.Null(code.ValidFrom);
        Assert.Equal(new DateTimeOffset(2027, 2, 1, 0, 0, 0, TimeSpan.Zero), code.ValidUntil);
        Assert.Equal((500L, 3L, true), (code.MaxUses!.Value, code.Uses!.Value, code.Locked!.Value));
        Assert.Equal(["ios", "android"], code.Platforms.ToArray());
        Assert.Equal(["NG"], code.Countries.ToArray());
        Assert.Equal(("user", "usr_1"), (code.CreatedBy!.Type, code.CreatedBy.Id));
        Assert.Equal("https://inv.example.ng/r/LAGOSFAIR", code.CodeUrl);
        Assert.Equal((3L, 2L, 1L, 1L), (code.Stats!.Uses, code.Stats.SignUps, code.Stats.Goals, code.Stats.NewPayingCustomers));
        Assert.Equal(("NGN", 250000L), (code.Stats.ConfirmedRevenue.Single().Currency, code.Stats.ConfirmedRevenue.Single().AmountMinor!.Value));
        Assert.Equal("kept", code.Raw["future_field"]!.GetValue<string>());
        Assert.Equal(new ReferralCode(JsonNode.Parse(CodeJson) as JsonObject), code);
        Assert.DoesNotContain(logs.Lines, l => l.Contains(CustomerId, StringComparison.Ordinal) || l.Contains(OwnerName, StringComparison.Ordinal));
    }

    [Fact]
    public async Task EveryOwnerShapeGoesOnTheWire()
    {
        var s = new Scripted().Then(201, CodeJson).Then(201, CodeJson).Then(201, CodeJson).Then(201, CodeJson);
        using var c = Client(s);
        await c.ReferralCodes.CreateAsync(new CreateReferralCodeParams { ProgramId = "rpg_1", Owner = ReferralCodeOwner.Referrer("rfr_1"), Generate = true });
        await c.ReferralCodes.CreateAsync(new CreateReferralCodeParams { ProgramId = "rpg_1", Owner = ReferralCodeOwner.Partner("prt_1"), Generate = true });
        await c.ReferralCodes.CreateAsync(new CreateReferralCodeParams { ProgramId = "rpg_1", Owner = ReferralCodeOwner.Campaign("Radio Lagos"), Code = "RADIOLAGOS" });
        await c.ReferralCodes.CreateAsync(new CreateReferralCodeParams { ProgramId = "rpg_1", Owner = ReferralCodeOwner.CampaignReferrer("rfr_9"), Code = "RADIO2" });
        Assert.True(Same("{\"program_id\":\"rpg_1\",\"owner\":{\"type\":\"person\",\"referrer_id\":\"rfr_1\"},\"generate\":true}", s.Requests[0].Body));
        Assert.True(Same("{\"program_id\":\"rpg_1\",\"owner\":{\"type\":\"partner\",\"partner_id\":\"prt_1\"},\"generate\":true}", s.Requests[1].Body));
        Assert.True(Same("{\"program_id\":\"rpg_1\",\"owner\":{\"type\":\"campaign\",\"name\":\"Radio Lagos\"},\"code\":\"RADIOLAGOS\"}", s.Requests[2].Body));
        Assert.True(Same("{\"program_id\":\"rpg_1\",\"owner\":{\"type\":\"campaign\",\"referrer_id\":\"rfr_9\"},\"code\":\"RADIO2\"}", s.Requests[3].Body));
        var owner = ReferralCodeOwner.Customer(CustomerId, OwnerName);
        Assert.DoesNotContain(CustomerId, owner.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(OwnerName, owner.ToString(), StringComparison.Ordinal);
        Assert.Equal(owner, ReferralCodeOwner.Customer(CustomerId, OwnerName));
    }

    [Fact]
    public async Task UpdateSendsOnlyTheFieldsSetAndNullClears()
    {
        var s = new Scripted().Then(200, CodeJson).Then(200, CodeJson).Then(200, CodeJson);
        using var c = Client(s);
        await c.ReferralCodes.UpdateAsync("cod_1", new UpdateReferralCodeParams { MaxUses = 1000, ValidUntil = null, Label = null });
        await c.ReferralCodes.UpdateAsync("cod_1", new UpdateReferralCodeParams
        {
            Owner = ReferralCodeOwner.Customer(CustomerId),
            Code = "LAGOS2027",
            Platforms = ["web"],
            ValidFrom = new DateTimeOffset(2027, 1, 1, 0, 0, 0, TimeSpan.Zero),
        });
        await c.ReferralCodes.UpdateAsync("cod_1", new UpdateReferralCodeParams { ValidFrom = null, MaxUses = null, Countries = [], ProgramId = "rpg_2" });
        Assert.Equal("PATCH", s.Requests[0].Request.Method.Method);
        Assert.Equal("/v1/referral-codes/cod_1", s.Path(0));
        Assert.True(Same("{\"max_uses\":1000,\"valid_until\":null,\"label\":null}", s.Requests[0].Body));
        Assert.True(Same("{\"owner\":{\"type\":\"person\",\"customer_user_id\":\"CUS-77-secret\"},\"code\":\"LAGOS2027\",\"platforms\":[\"web\"],\"valid_from\":\"2027-01-01T00:00:00Z\"}", s.Requests[1].Body));
        Assert.True(Same("{\"valid_from\":null,\"max_uses\":null,\"countries\":[],\"program_id\":\"rpg_2\"}", s.Requests[2].Body));
    }

    [Fact]
    public async Task ListPagesLazilyWithTheCursorAndListPageSendsTheCursors()
    {
        var s = new Scripted().Then(200, Page(CodeJson, true, "cod_1")).Then(200, Page(CodeJson, false, null)).Then(200, Page(CodeJson, false, null));
        using var c = Client(s);
        var all = new List<ReferralCode>();
        await foreach (var code in c.ReferralCodes.ListAsync(new ListReferralCodesParams { ProgramId = "rpg_1", Origin = "custom", Status = "active", OwnerType = "person", Q = "lagos", Limit = 1 }))
        {
            all.Add(code);
        }
        Assert.Equal(2, all.Count);
        Assert.Equal("/v1/referral-codes?program_id=rpg_1&origin=custom&status=active&owner_type=person&q=lagos&limit=1", s.Path(0));
        Assert.Equal("/v1/referral-codes?program_id=rpg_1&origin=custom&status=active&owner_type=person&q=lagos&limit=1&starting_after=cod_1", s.Path(1));
        var page = await c.ReferralCodes.ListPageAsync(new ListReferralCodesParams { ReferrerId = "rfr_1", PartnerId = "prt_1", EndingBefore = "cod_9" });
        Assert.Equal("/v1/referral-codes?referrer_id=rfr_1&partner_id=prt_1&ending_before=cod_9", s.Path(2));
        Assert.False(page.HasMore);
        Assert.Null(page.NextCursor);
        Assert.Equal("cod_1", page.Data.Single().Id);
    }

    [Fact]
    public async Task GetDisableEnableCheckAndSuggest()
    {
        var s = new Scripted()
            .Then(200, CodeJson)
            .Then(200, CodeJson.Replace("\"status\":\"active\"", "\"status\":\"disabled\""))
            .Then(200, CodeJson)
            .Then(200, "{\"object\":\"referral_code_check\",\"code\":\"LAGOSFAIR\",\"available\":false,\"reason\":\"taken\",\"message\":\"In use\",\"suggestions\":[\"LAGOSFAIR1\",\"LAGOSFAIR2\",\"LAGOSFAIR3\"],\"livemode\":false}")
            .Then(200, "{\"object\":\"referral_code_suggestion\",\"code\":\"K7M2QX9A\",\"livemode\":false}");
        using var c = Client(s);
        Assert.Equal("cod_1", (await c.ReferralCodes.GetAsync("cod_1")).Id);
        Assert.Equal("disabled", (await c.ReferralCodes.DisableAsync("cod_1")).Status);
        await c.ReferralCodes.EnableAsync("cod_1");
        var check = await c.ReferralCodes.CheckAsync("lagosfair");
        var suggestion = await c.ReferralCodes.SuggestAsync();
        Assert.Equal(("GET", "/v1/referral-codes/cod_1"), (s.Requests[0].Request.Method.Method, s.Path(0)));
        Assert.Equal(("POST", "/v1/referral-codes/cod_1/disable", (string?)null), (s.Requests[1].Request.Method.Method, s.Path(1), s.Requests[1].Body));
        Assert.Equal(("POST", "/v1/referral-codes/cod_1/enable", (string?)null), (s.Requests[2].Request.Method.Method, s.Path(2), s.Requests[2].Body));
        Assert.Equal("/v1/referral-codes/check", s.Path(3));
        Assert.True(Same("{\"code\":\"lagosfair\"}", s.Requests[3].Body));
        Assert.Equal((false, "taken", "In use"), (check.Available!.Value, check.Reason, check.Message));
        Assert.Equal(3, check.Suggestions.Count);
        Assert.Equal(("/v1/referral-codes/generate", (string?)null), (s.Path(4), s.Requests[4].Body));
        Assert.Equal("K7M2QX9A", suggestion.Code);
    }

    [Fact]
    public async Task ErrorsKeepTheirCodeParamAndSuggestions()
    {
        var s = new Scripted()
            .Then(409, "{\"error\":{\"type\":\"conflict\",\"code\":\"code_taken\",\"message\":\"That code is in use.\",\"param\":\"code\",\"suggestions\":[\"LAGOSFAIR1\"]}}")
            .Then(403, "{\"error\":{\"type\":\"permission\",\"code\":\"custom_referral_codes_unavailable\",\"message\":\"Not on.\"}}");
        using var c = Client(s);
        var taken = await Assert.ThrowsAsync<ConflictException>(() => c.ReferralCodes.CreateAsync(new CreateReferralCodeParams { ProgramId = "rpg_1", Owner = ReferralCodeOwner.Campaign("Radio Lagos"), Code = "LAGOSFAIR" }));
        Assert.Equal(("code_taken", "code", (int?)409), (taken.Code, taken.Param, taken.HttpStatus));
        var off = await Assert.ThrowsAsync<PermissionException>(() => c.ReferralCodes.SuggestAsync());
        Assert.Equal("custom_referral_codes_unavailable", off.Code);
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
        await Check(() => c.ReferralCodes.GetAsync(""), "code_id");
        await Check(() => c.ReferralCodes.UpdateAsync("", new UpdateReferralCodeParams { Label = "x" }), "code_id");
        await Check(() => c.ReferralCodes.DisableAsync(""), "code_id");
        await Check(() => c.ReferralCodes.EnableAsync(""), "code_id");
        await Check(() => c.ReferralCodes.CheckAsync(""), "code");
        await Check(() => c.ReferralCodes.CreateAsync(new CreateReferralCodeParams { ProgramId = "", Owner = ReferralCodeOwner.Referrer("rfr_1"), Generate = true }), "program_id");
        await Check(() => c.ReferralCodes.CreateAsync(new CreateReferralCodeParams { ProgramId = "rpg_1", Generate = true }), "owner");
        await Check(() => c.ReferralCodes.CreateAsync(new CreateReferralCodeParams { ProgramId = "rpg_1", Owner = ReferralCodeOwner.Customer(""), Generate = true }), "customer_id");
        await Check(() => c.ReferralCodes.UpdateAsync("cod_1", new UpdateReferralCodeParams { Owner = ReferralCodeOwner.Customer("") }), "customer_id");
        await Check(() => c.ReferralCodes.CreateAsync(new CreateReferralCodeParams { ProgramId = "rpg_1", Owner = ReferralCodeOwner.Referrer("rfr_1"), Generate = true, ValidUntil = 42 }), "valid_until");
        Assert.Empty(s.Requests);
    }
}
