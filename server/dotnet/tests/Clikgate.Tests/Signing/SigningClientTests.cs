using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Signing;
using Xunit;
using static Clikgate.Tests.Signing.Vectors;

namespace Clikgate.Tests.Signing;

/// <summary>
/// A stand-in for Clikgate's side of the outgoing connection: a queue of signing requests, each leased to one worker at
/// a time (one atomic step), one stored answer per request (the first valid one), signatures checked against the
/// registered public keys, revocations recorded.
/// </summary>
internal sealed class FakeLeaseServer : HttpMessageHandler
{
    public const string ApiKey = "cg_live_fakeserverkey000000000000";
    private readonly object _gate = new();
    private readonly Dictionary<string, Dictionary<string, object?>> _requests = new(StringComparer.Ordinal);
    private readonly Dictionary<string, (string Lease, string Worker)> _leases = new(StringComparer.Ordinal);
    private readonly List<string> _pending = [];
    private int _leaseCounter;

    public List<SigningPublicKey> Registered { get; } = [];

    public List<string> Revoked { get; } = [];

    public List<Dictionary<string, object?>> Revocations { get; } = [];

    public List<Dictionary<string, object?>> LeaseBodies { get; } = [];

    public HashSet<string> WorkerIds { get; } = new(StringComparer.Ordinal);

    public Dictionary<string, int> TimesLeased { get; } = new(StringComparer.Ordinal);

    public Dictionary<string, Dictionary<string, object?>> Results { get; } = new(StringComparer.Ordinal);

    public int AlreadyCompleted { get; private set; }

    public int Rejected { get; private set; }

    public int LeaseCalls { get; private set; }

    public void Add(Dictionary<string, object?> request)
    {
        lock (_gate)
        {
            var id = (string)request["id"]!;
            _requests[id] = request;
            _pending.Add(id);
            Monitor.PulseAll(_gate);
        }
    }

    public bool AwaitResults(int count, int millis)
    {
        var until = DateTime.UtcNow.AddMilliseconds(millis);
        lock (_gate)
        {
            while (Results.Count < count && DateTime.UtcNow < until)
            {
                Monitor.Wait(_gate, 50);
            }
            return Results.Count >= count;
        }
    }

    private static HttpResponseMessage Json(int status, object? body) =>
        new((HttpStatusCode)status) { Content = new ByteArrayContent(SigningJson.Bytes(body)) };

    private static Dictionary<string, object?> Error(string code) => new(StringComparer.Ordinal) { ["error"] = new Dictionary<string, object?>(StringComparer.Ordinal) { ["code"] = code } };

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (request.Headers.Authorization?.ToString() != "Bearer " + ApiKey)
        {
            return Json(401, Error("invalid_api_key"));
        }
        var path = request.RequestUri!.AbsolutePath;
        var raw = request.Content is null ? [] : await request.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
        var body = raw.Length == 0 ? null : SigningJson.Parse(raw);
        var parts = path.Split('/');
        if (request.Method == HttpMethod.Post && path == "/v1/signing/requests/lease")
        {
            return Json(200, await LeaseAsync(Obj(body), cancellationToken).ConfigureAwait(false));
        }
        if (request.Method == HttpMethod.Post && parts.Length == 6 && parts[5] == "result")
        {
            var (status, answer) = Result(parts[4], Obj(body));
            return Json(status, answer);
        }
        if (request.Method == HttpMethod.Post && path == "/v1/signing/revocations")
        {
            lock (_gate)
            {
                Revocations.Add(Obj(body));
            }
            return Json(200, new Dictionary<string, object?>());
        }
        if (request.Method == HttpMethod.Get && path == "/v1/server-sdk/config")
        {
            return Json(200, new Dictionary<string, object?>(StringComparer.Ordinal) { ["mode"] = "live", ["organization_id"] = "org_01JE0000000000000000000000", ["private_mode"] = false });
        }
        return Json(404, Error("not_found"));
    }

    private async Task<Dictionary<string, object?>> LeaseAsync(Dictionary<string, object?> body, CancellationToken ct)
    {
        var until = DateTime.UtcNow.AddMilliseconds(Math.Min(1500, (long)body["wait_seconds"]! * 1000));
        while (true)
        {
            lock (_gate)
            {
                if (_pending.Count > 0 || DateTime.UtcNow >= until)
                {
                    LeaseCalls++;
                    LeaseBodies.Add(body);
                    var worker = (string)body["worker_id"]!;
                    WorkerIds.Add(worker);
                    var given = new List<object?>();
                    while (_pending.Count > 0 && given.Count < (long)body["max_requests"]!)
                    {
                        // One atomic step: the request leaves the queue and is leased to this worker only
                        var id = _pending[0];
                        _pending.RemoveAt(0);
                        var lease = "lse_" + (++_leaseCounter).ToString(System.Globalization.CultureInfo.InvariantCulture);
                        _leases[id] = (lease, worker);
                        TimesLeased[id] = TimesLeased.TryGetValue(id, out var n) ? n + 1 : 1;
                        given.Add(new Dictionary<string, object?>(StringComparer.Ordinal) { ["lease_id"] = lease, ["lease_seconds"] = 30L, ["request"] = _requests[id] });
                    }
                    return new Dictionary<string, object?>(StringComparer.Ordinal) { ["requests"] = given, ["revoked_key_ids"] = Revoked.Cast<object?>().ToList() };
                }
            }
            await Task.Delay(20, ct).ConfigureAwait(false);
        }
    }

    private (int, object?) Result(string id, Dictionary<string, object?> body)
    {
        lock (_gate)
        {
            var response = Obj(body["response"]);
            if (Results.ContainsKey(id))
            {
                AlreadyCompleted++;
                return (409, Error("already_completed"));
            }
            if (!_leases.TryGetValue(id, out var lease) || lease.Lease != (string)body["lease_id"]!)
            {
                return (409, Error("lease_expired"));
            }
            if (Equals(response["status"], "signed"))
            {
                var documents = Strings(_requests[id]["documents"]);
                var perDocument = Arr(response["signatures"]);
                for (var i = 0; i < documents.Count; i++)
                {
                    foreach (var one in Arr(perDocument[i]))
                    {
                        var s = DocumentSignature.From(one);
                        var key = Registered.FirstOrDefault(k => k.KeyId == s?.Kid);
                        if (key is null || !Signatures.Verify(key, "inapp-message", Encoding.UTF8.GetBytes(documents[i]), s))
                        {
                            Rejected++;
                            return (422, Error("signature_rejected"));
                        }
                    }
                }
            }
            Results[id] = response;
            Monitor.PulseAll(_gate);
            return (200, new Dictionary<string, object?>());
        }
    }
}

/// <summary>The seven options through the client, against the stand-in for Clikgate.</summary>
[Collection(SigningClients.Name)]
public class SigningClientTests
{
    /// <summary>The start-up line is logged once per process: each test here starts as a fresh process would.</summary>
    public SigningClientTests() => ClikgateSigning.ForgetAnnouncement();

    private const long Now = 1796083260L;
    private const string Settings = "web:\n  domains: [payease.example]\napp:\n  paths:\n    - /wallet/fund?amount=\n";

    private sealed class Lines : IClikgateLogger
    {
        public List<(ClikgateLogLevel Level, string Code, string Message)> All { get; } = [];

        public void Log(ClikgateLogLevel level, string code, string message)
        {
            lock (All)
            {
                All.Add((level, code, message));
            }
        }

        public List<(ClikgateLogLevel Level, string Code, string Message)> With(string code)
        {
            lock (All)
            {
                return All.Where(l => l.Code == code).ToList();
            }
        }

        public string Text()
        {
            lock (All)
            {
                return string.Join("\n", All.Select(l => l.Level + " " + l.Code + " " + l.Message));
            }
        }
    }

    private sealed class FixedClock : IClikgateClock
    {
        public long NowMilliseconds() => Now * 1000;

        public Task DelayAsync(TimeSpan delay, CancellationToken cancellationToken) => Task.CompletedTask;
    }

    private static string Secret(string name) => KeyNamed(name).SecretText;

    private static ClikgateClient Client(FakeLeaseServer server, Lines lines, Action<SigningOptions> signing)
    {
        var options = new ClikgateOptions { ApiKey = FakeLeaseServer.ApiKey, HttpClient = new HttpClient(server), Clock = new FixedClock(), Logger = lines, ShutdownHooks = false };
        options.Signing.Env = _ => null;
        signing(options.Signing);
        return new ClikgateClient(options);
    }

    private static Dictionary<string, object?> Request(string id)
    {
        var item = List(Load("requests.json"), "cases").First(c => Equals(c["name"], "signed.the_worked_example"));
        return new Dictionary<string, object?>(Obj(item["request"]), StringComparer.Ordinal) { ["id"] = id };
    }

    private static void Register(FakeLeaseServer server, params string[] names) => server.Registered.AddRange(names.Select(n => KeyNamed(n).PublicKey));

    [Fact]
    public async Task OnByItselfFromTheEnvironment()
    {
        var server = new FakeLeaseServer();
        Register(server, "ed25519 live key 1", "ed25519 backup key 1", "ed25519 test key 1");
        var lines = new Lines();
        var rules = Path.GetTempFileName();
        File.WriteAllText(rules, Settings);
        var vars = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["CLIKGATE_SIGNING_KEY"] = Secret("ed25519 live key 1"),
            ["CLIKGATE_SIGNING_BACKUP_KEY"] = Secret("ed25519 backup key 1"),
            ["CLIKGATE_SIGNING_TEST_KEY"] = Secret("ed25519 test key 1"),
            ["CLIKGATE_SIGNING_RULES"] = rules,
        };
        await using (var clikgate = Client(server, lines, s => s.Env = name => vars.TryGetValue(name, out var v) ? v : null))
        {
            Assert.True(clikgate.Signing.IsOn);
            var status = clikgate.Signing.Status()!;
            Assert.Equal("the environment", status.KeysFrom);
            // A path that was read is shown whole; only a text in it that could be a key is replaced
            Assert.Equal(SigningRules.RedactKeys(rules), status.Rules);
            server.Add(Request("sgr_env_1"));
            Assert.True(server.AwaitResults(1, 10_000), lines.Text());
            Assert.Equal("signed", server.Results["sgr_env_1"]["status"]);
            Assert.Equal(0, server.Rejected);
        }
        var on = lines.With("signing_on");
        Assert.Single(on);
        Assert.Equal(ClikgateLogLevel.Info, on[0].Level);
        Assert.Equal(
            "Clikgate signing is on: live key njqwrd5z7c3fhqdz (secret key), backup key j4ifijqjvixs2b3h (secret key), test key 2hiyfhg5v3ttnvud (secret key); keys from the environment; rules " + SigningRules.RedactKeys(rules) + "; mode rules; outgoing connection",
            on[0].Message);
        Assert.DoesNotContain("cgsk_", lines.Text(), StringComparison.Ordinal);
        Assert.Equal(new List<object?> { "live", "test" }, Arr(server.LeaseBodies[0]["modes"]));
        Assert.DoesNotContain("cgsk_", SigningJson.Stringify(server.LeaseBodies[0]), StringComparison.Ordinal);
    }

    [Fact]
    public async Task KeysInCodeWinOverTheEnvironment()
    {
        var server = new FakeLeaseServer();
        var vars = new Dictionary<string, string>(StringComparer.Ordinal) { ["CLIKGATE_SIGNING_KEY"] = Secret("ed25519 live key 1"), ["CLIKGATE_SIGNING_TEST_KEY"] = Secret("ed25519 test key 1") };
        await using var clikgate = Client(server, new Lines(), s =>
        {
            s.Env = name => vars.TryGetValue(name, out var v) ? v : null;
            s.Key = Secret("ed25519 live key 2");
            s.Rules = new Dictionary<string, object?> { ["web"] = new Dictionary<string, object?> { ["domains"] = new[] { "payease.example" } } };
        });
        var status = clikgate.Signing.Status()!;
        Assert.Equal("code", status.KeysFrom);
        Assert.Single(status.Keys);
        Assert.Equal(KeyNamed("ed25519 live key 2").PublicKey.KeyId, status.Keys[0].KeyId);
        Assert.Equal("code", status.Rules);
        Assert.DoesNotContain("cgsk_", new SigningOptions { Key = Secret("ed25519 live key 1") }.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain("cgsk_", System.Text.Json.JsonSerializer.Serialize(new SigningOptions { Key = Secret("ed25519 live key 1"), RequestKey = "cgrk_x" }), StringComparison.Ordinal);
    }

    [Fact]
    public async Task OffWithoutKeysAndWhenDisabled()
    {
        var server = new FakeLeaseServer();
        var lines = new Lines();
        await using (var off = Client(server, lines, _ => { }))
        {
            Assert.False(off.Signing.IsOn);
            Assert.Null(off.Signing.Status());
            // The route still exists, and says signing is off to every caller
            var answer = await off.Signing.Handler().HandleAsync("POST", _ => null, Encoding.UTF8.GetBytes("{}"), "203.0.113.9");
            Assert.Equal(503, answer.Status);
            Assert.Contains("\"signing_off\"", answer.Body, StringComparison.Ordinal);
        }
        await using (var disabled = Client(server, lines, s =>
        {
            s.Key = Secret("ed25519 live key 1");
            s.Enabled = false;
        }))
        {
            Assert.False(disabled.Signing.IsOn);
        }
        await Task.Delay(200);
        Assert.Equal(0, server.LeaseCalls);
        Assert.Empty(lines.All);
    }

    [Fact]
    public async Task EachRequestIsSignedOnceWithThreeServers()
    {
        var server = new FakeLeaseServer();
        Register(server, "ed25519 live key 1", "ed25519 backup key 1");
        var decisions = 0;
        var clients = new List<ClikgateClient>();
        try
        {
            for (var i = 0; i < 3; i++)
            {
                clients.Add(Client(server, new Lines(), s =>
                {
                    s.Key = Secret("ed25519 live key 1");
                    s.BackupKey = Secret("ed25519 backup key 1");
                    s.Rules = SigningRules.Parse(Settings);
                    s.OnDecision = _ => Interlocked.Increment(ref decisions);
                }));
            }
            for (var i = 0; i < 30; i++)
            {
                server.Add(Request("sgr_once_" + i.ToString(System.Globalization.CultureInfo.InvariantCulture)));
            }
            Assert.True(server.AwaitResults(30, 20_000), "all 30 answered");
        }
        finally
        {
            foreach (var c in clients)
            {
                await c.CloseAsync();
            }
        }
        Assert.Equal(3, server.WorkerIds.Count);
        Assert.Equal(30, server.Results.Count);
        Assert.All(server.TimesLeased.Values, n => Assert.Equal(1, n));
        Assert.Equal(30, decisions);
        Assert.Equal(0, server.AlreadyCompleted);
        Assert.All(server.Results.Values, r => Assert.Equal(2, Arr(Arr(r["signatures"])[0]).Count));
    }

    [Fact]
    public async Task TheSigningRoute()
    {
        var server = new FakeLeaseServer();
        var requestKey = (string)Load("requests.json")["route_request_key"]!;
        await using (var clikgate = Client(server, new Lines(), s =>
        {
            s.Key = Secret("ed25519 live key 1");
            s.Rules = SigningRules.Parse(Settings);
            s.RequestKey = requestKey;
        }))
        {
            var route = clikgate.Signing.Handler();
            var body = SigningJson.Bytes(Request("sgr_route_1"));
            var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) { ["Clikgate-Signature"] = RouteChecks.RequestSignature(body, requestKey, Now) };
            var ok = await route.HandleAsync("POST", n => headers.TryGetValue(n, out var v) ? v : null, body, "203.0.113.9");
            Assert.Equal(200, ok.Status);
            Assert.Equal("signed", Obj(SigningJson.Parse(ok.Body))["status"]);
            var stranger = await route.HandleAsync("POST", _ => null, body, "203.0.113.9");
            Assert.Equal(401, stranger.Status);
            Assert.Equal("no-store", stranger.Headers["Cache-Control"]);
            Assert.DoesNotContain("sgr_route_1", stranger.Body, StringComparison.Ordinal);
        }
        var bad = Assert.Throws<SigningConfigurationException>(() => Client(server, new Lines(), s =>
        {
            s.Key = Secret("ed25519 live key 1");
            s.RequestKey = "not-a-request-key";
        }));
        Assert.Equal("signing_request_key_invalid", bad.Code);
    }

    [Fact]
    public async Task RevokeTheMainKey()
    {
        var server = new FakeLeaseServer();
        Register(server, "ed25519 live key 1", "ed25519 backup key 1");
        var lines = new Lines();
        await using var clikgate = Client(server, lines, s =>
        {
            s.Key = Secret("ed25519 live key 1");
            s.BackupKey = Secret("ed25519 backup key 1");
            s.Rules = SigningRules.Parse(Settings);
        });
        var notice = await clikgate.Signing.RevokeAsync(SigningKeyRole.Live);
        Assert.True(notice.Sent);
        Assert.Equal(KeyNamed("ed25519 live key 1").PublicKey.KeyId, notice.RevokedKid);
        Assert.Single(server.Revocations);
        var trust = new AppTrust([KeyNamed("ed25519 live key 1").PublicKey, KeyNamed("ed25519 backup key 1").PublicKey], "live", "android", "com.payease.app");
        Assert.Equal(notice.RevokedKid, AppCheck.AcceptRevocation(server.Revocations[0], trust, new AppState()));
        Assert.Equal("org_01JE0000000000000000000000", Documents.ReadRevocation(notice.Signed).Document!.Org);
        server.Add(Request("sgr_after_revoke"));
        Assert.True(server.AwaitResults(1, 10_000), lines.Text());
        var signatures = Arr(Arr(server.Results["sgr_after_revoke"]["signatures"])[0]);
        Assert.Single(signatures);
        Assert.Equal(KeyNamed("ed25519 backup key 1").PublicKey.KeyId, Obj(signatures[0])["kid"]);
    }

    [Fact]
    public void ConfigurationErrorsNeverShowAKey()
    {
        var server = new FakeLeaseServer();
        var test = Secret("ed25519 test key 1");
        var slot = Assert.Throws<SigningConfigurationException>(() => Client(server, new Lines(), s => s.Key = test));
        Assert.Equal("signing_key_wrong_slot", slot.Code);
        Assert.DoesNotContain(test.Substring(10), slot.Message, StringComparison.Ordinal);
        var broken = test.Substring(0, test.Length - 1) + (test.EndsWith("a", StringComparison.Ordinal) ? "b" : "a");
        var invalid = Assert.Throws<SigningConfigurationException>(() => Client(server, new Lines(), s => s.TestKey = broken));
        Assert.Equal("signing_key_invalid", invalid.Code);
        Assert.DoesNotContain(broken.Substring(10), invalid.Message, StringComparison.Ordinal);
        Assert.Equal("signing_rules_invalid", Assert.Throws<SigningConfigurationException>(() => Client(server, new Lines(), s =>
        {
            s.Key = Secret("ed25519 live key 1");
            s.Rules = new Dictionary<string, object?> { ["mode"] = "yes" };
        })).Code);
        Assert.Equal("signing_approval_not_set_up", Assert.Throws<SigningConfigurationException>(() => Client(server, new Lines(), s =>
        {
            s.Key = Secret("ed25519 live key 1");
            s.Rules = new Dictionary<string, object?> { ["mode"] = "approval" };
        })).Code);
        Assert.Equal("signing_allowed_ips_invalid", Assert.Throws<SigningConfigurationException>(() => Client(server, new Lines(), s =>
        {
            s.Key = Secret("ed25519 live key 1");
            s.AllowedIps = ["203.0.113.0/33"];
        })).Code);
        Assert.Equal("signing_vault_unavailable", Assert.Throws<SigningConfigurationException>(() => Client(server, new Lines(), s =>
        {
            s.Key = "aws-kms://eu-west-1/alias/live";
            s.Vault = (_, _, _) => throw new InvalidOperationException("AWS KMS answered 403 (AccessDeniedException)");
        })).Code);
    }

    [Fact]
    public async Task AutomaticModeWarns()
    {
        var server = new FakeLeaseServer();
        var lines = new Lines();
        await using (var clikgate = Client(server, lines, s =>
        {
            s.Key = Secret("ed25519 live key 1");
            s.Rules = new Dictionary<string, object?> { ["mode"] = "automatic" };
        }))
        {
            Assert.True(clikgate.Signing.IsOn);
        }
        var warning = Assert.Single(lines.With("signing_automatic_mode"));
        Assert.Equal(ClikgateLogLevel.Warning, warning.Level);
        Assert.Equal(Signer.AutomaticWarning, warning.Message);
    }

    [Fact]
    public async Task NoKeyInAnyStringFormAndTheRouteKeyStaysInside()
    {
        const string requestKey = "cgrk_kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk";
        var signer = (await Signer.CreateAsync(new SigningOptions
        {
            Key = Secret("ed25519 live key 1") + "," + Secret("ed25519 live key 2"),
            RequestKey = requestKey,
            Env = name => name == "CLIKGATE_SIGNING_TRUSTED_PROXIES" ? "2" : null,
        }))!;
        Assert.True(signer.HasRequestKey);
        Assert.Equal(2, signer.TrustedProxies);
        Assert.Equal(2, signer.Status().Keys.Count);
        foreach (var shown in new[] { signer.ToString(), System.Text.Json.JsonSerializer.Serialize(signer), System.Text.Json.JsonSerializer.Serialize(signer.Status()) })
        {
            Assert.DoesNotContain("cgsk_", shown, StringComparison.Ordinal);
            Assert.DoesNotContain("cgrk_", shown, StringComparison.Ordinal);
        }
        var body = Encoding.UTF8.GetBytes("{}");
        Assert.Null(signer.RouteSignatureProblem(body, RouteChecks.RequestSignature(body, requestKey, signer.NowSeconds())));
        Assert.Equal("no_matching_signature", signer.RouteSignatureProblem(body, RouteChecks.RequestSignature(body, "cgrk_" + new string('a', 52), signer.NowSeconds())));
        Assert.Equal("Clikgate signing is on", signer.StartupLine(null).Substring(0, 22));

        // A key put into the wrong option is never repeated in the error
        var wrong = await Assert.ThrowsAsync<SigningConfigurationException>(() => Signer.CreateAsync(new SigningOptions { Key = Secret("ed25519 live key 1"), RequestKey = Secret("ed25519 backup key 1"), Env = _ => null }));
        Assert.Equal("signing_request_key_invalid", wrong.Code);
        Assert.DoesNotContain(Secret("ed25519 backup key 1"), wrong.Message, StringComparison.Ordinal);
        var rules = await Assert.ThrowsAsync<SigningConfigurationException>(() => Signer.CreateAsync(new SigningOptions
        {
            Key = Secret("ed25519 live key 1"),
            Rules = new Dictionary<string, object?> { ["web"] = new Dictionary<string, object?> { ["domains"] = new List<object?> { Secret("ed25519 backup key 1") } } },
            Env = _ => null,
        }));
        Assert.Equal("signing_rules_invalid", rules.Code);
        Assert.DoesNotContain(Secret("ed25519 backup key 1"), rules.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task TheStartUpLineNamesTheRouteWhenARequestKeyIsSet()
    {
        var server = new FakeLeaseServer();
        var lines = new Lines();
        await using (var clikgate = Client(server, lines, s =>
        {
            s.Key = Secret("ed25519 live key 1");
            s.RequestKey = "cgrk_kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk";
        }))
        {
            Assert.True(clikgate.Signing.IsOn);
        }
        var on = Assert.Single(lines.With("signing_on"));
        Assert.EndsWith("; outgoing connection and signing route", on.Message, StringComparison.Ordinal);
        // No app pages listed and other pages allowed: the start carries the warning
        Assert.Equal(Signer.OpenPathsWarning, Assert.Single(lines.With("signing_app_paths_open")).Message);
    }
}
