using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Signing;
using Xunit;
using static Clikgate.Tests.Signing.Vectors;

namespace Clikgate.Tests.Signing;

/// <summary>
/// The signed delivery settings and withdrawal notices: what the signer signs and refuses, what waits for a person, and
/// what an app does with them.
/// </summary>
public class DeliveryTests
{
    private const string Org = "org_01JE0000000000000000000000";
    private const long Now = 1796083260L;
    private const string MessageId = "iam_01JE0000000000000000000010";
    private const string Live = "ed25519 live key 1";

    private static Dictionary<string, object?> Map(params (string Key, object? Value)[] pairs) => pairs.ToDictionary(p => p.Key, p => p.Value, StringComparer.Ordinal);

    private static List<object?> Items(params object?[] items) => [.. items];

    private static byte[] Utf8(string text) => Encoding.UTF8.GetBytes(text);

    private static string Settings(Dictionary<string, object?>? change = null, Dictionary<string, object?>? inner = null)
    {
        var inside = Map(
            ("limits", Map(("per_day", 1L), ("per_week", 3L), ("overlays_per_session", 1L))),
            ("quiet", Map(("defaults", true), ("screens", Items("checkout")), ("words", Items()))),
            ("web_domains", null));
        foreach (var e in inner ?? [])
        {
            inside[e.Key] = e.Value;
        }
        var d = Map(("v", 1L), ("type", "inapp_settings"), ("org", Org), ("mode", "live"), ("version", 7L), ("not_after", Now + (30 * 86400)), ("settings", inside));
        foreach (var e in change ?? [])
        {
            d[e.Key] = e.Value;
        }
        return CanonicalJson.Write(d);
    }

    private static string Message(long version) => CanonicalJson.Write(Map(
        ("v", 1L), ("type", "inapp_message"), ("org", Org), ("mode", "live"), ("apps", "all"), ("message_id", MessageId), ("version", version), ("variant", null), ("preview", false),
        ("not_before", null), ("not_after", Now + 86400), ("message", Map(("schema_version", 1L)))));

    private static Dictionary<string, object?> Request(string purpose, params string[] documents) => Map(
        ("protocol", 1L), ("id", "sgr_01JE0000000000000000000061"), ("purpose", purpose), ("organization_id", Org), ("mode", "live"), ("created_at", Now), ("expires_at", Now + 900),
        ("publisher", Map(("type", "user"), ("email", "ada@payease.com"), ("role", "marketing"))), ("approver", null), ("documents", documents.Cast<object?>().ToList()));

    /// <summary>A withdrawal request that brings the message it takes away, as the live key signed it.</summary>
    private static async Task<Dictionary<string, object?>> WithdrawalAsync(string notice, string? shown = null, string keyName = Live, string purpose = "inapp-message")
    {
        var text = shown ?? Message(4);
        var signature = await Signatures.SignAsync(KeyNamed(keyName).SigningKey, purpose, Utf8(text));
        var request = Request("withdraw", notice);
        request["withdraws"] = Map(("documents", Items(text)), ("signatures", Items(Items(Map(("kid", signature.Kid), ("sig", signature.Sig))))));
        return request;
    }

    private static SigningOptions Base(object? rules = null) => new()
    {
        LiveSigningKeys = [KeyNamed(Live).SigningKey],
        Env = _ => null,
        Now = () => Now * 1000,
        Rules = rules,
    };

    private static async Task<Signer> SignerOf(SigningOptions options) => (await Signer.CreateAsync(options))!;

    private static List<string> Codes(SigningResponse response) =>
        response.Body.TryGetValue("reasons", out var reasons) && reasons is List<object?> list ? list.Select(r => (string)Obj(r)["code"]!).ToList() : [];

    private static async Task<List<string>> CodesAsync(Signer signer, string purpose, params string[] documents) => Codes(await signer.HandleAsync(Request(purpose, documents)));

    private static DocumentSignature FirstSignature(SigningResponse response) => DocumentSignature.From(Arr(Arr(response.Body["signatures"])[0])[0])!;

    private static async Task<Dictionary<string, object?>> SignedAsync(string text, string purpose, string keyName = Live)
    {
        var signature = await Signatures.SignAsync(KeyNamed(keyName).SigningKey, purpose, Utf8(text));
        return Map(("signed", text), ("signatures", Items(Map(("kid", signature.Kid), ("sig", signature.Sig)))));
    }

    private static AppTrust App() => new(
        AppCheck.TrustedKeys(new[] { Live, "ed25519 backup key 1", "ed25519 test key 1" }.Select(n => KeyNamed(n).PublicKey.Text)), "live", "android", "com.payease.app");

    [Fact]
    public async Task TheTwoPurposesArePurposesOfTheirOwn()
    {
        var text = Utf8(Settings());
        var live = KeyNamed(Live).PublicKey;
        var signature = await Signatures.SignAsync(KeyNamed(Live).SigningKey, "inapp-settings", text);
        Assert.True(Signatures.Verify(live, "inapp-settings", text, signature));
        foreach (var other in new[] { "inapp-message", "withdrawal", "revocation", "setup-check", "approval" })
        {
            Assert.False(Signatures.Verify(live, other, text, signature), other);
        }
    }

    [Fact]
    public async Task SettingsAreSignedForTheirOwnPurposeWithEveryKeyOfTheMode()
    {
        var options = Base();
        options.BackupSigningKeys = [KeyNamed("ed25519 backup key 1").SigningKey];
        var signer = await SignerOf(options);
        var text = Settings();
        var response = await signer.HandleAsync(Request("settings", text));
        Assert.Equal("signed", response.Status);
        var live = KeyNamed(Live).PublicKey;
        Assert.Equal([live.KeyId, KeyNamed("ed25519 backup key 1").PublicKey.KeyId], Arr(Arr(response.Body["signatures"])[0]).Select(s => (string)Obj(s)["kid"]!).ToList());
        Assert.True(Signatures.Verify(live, "inapp-settings", Utf8(text), FirstSignature(response)));
        Assert.False(Signatures.Verify(live, "inapp-message", Utf8(text), FirstSignature(response)));
        Assert.False(response.Body.ContainsKey("signed_documents"));
    }

    [Fact]
    public async Task TheCeilingsOfTheSettingsFileBoundTheSignedSettingsInEveryMode()
    {
        foreach (var mode in new[] { "rules", "approval", "automatic" })
        {
            var options = Base(Map(("mode", mode), ("delivery", Map(("max_per_day", 2L), ("max_per_week", 5L), ("max_overlays_per_session", 1L)))));
            options.Approve = view => Task.FromResult(view.Approve(view.DocumentsSha256, "ngozi"));
            var signer = await SignerOf(options);
            var over = await signer.HandleAsync(Request("settings", Settings(null, Map(("limits", Map(("per_day", 3L), ("per_week", 6L), ("overlays_per_session", 2L)))))));
            var expected = Items(
                Map(("code", "limit_too_high"), ("message", "Your signing rules allow at most 2 a day"), ("document", 0L), ("path", "/settings/limits/per_day"), ("value", "2")),
                Map(("code", "limit_too_high"), ("message", "Your signing rules allow at most 5 a week"), ("document", 0L), ("path", "/settings/limits/per_week"), ("value", "5")),
                Map(("code", "limit_too_high"), ("message", "Your signing rules allow at most 1 a session"), ("document", 0L), ("path", "/settings/limits/overlays_per_session"), ("value", "1")));
            Assert.True(Same(expected, SigningJson.Parse(Utf8(over.ToJson())) is Dictionary<string, object?> body ? Get(body, "reasons") : null), mode);
            var inside = await signer.HandleAsync(Request("settings", Settings(null, Map(("limits", Map(("per_day", 2L), ("per_week", 5L), ("overlays_per_session", 1L)))))));
            Assert.Equal("signed", inside.Status);
        }
    }

    [Fact]
    public async Task TheBuiltInQuietWordsStayOnUnlessTheSettingsFileSaysOtherwise()
    {
        var off = Settings(null, Map(("quiet", Map(("defaults", false), ("screens", Items()), ("words", Items())))));
        foreach (var rules in new object?[] { null, Map(("delivery", Map(("allow_quiet_defaults_off", false)))), Map(("mode", "automatic")) })
        {
            var refused = await (await SignerOf(Base(rules))).HandleAsync(Request("settings", off));
            Assert.Equal(["quiet_defaults_required"], Codes(refused));
            var reason = Obj(Arr(SigningJson.Parse(Utf8(refused.ToJson())) is Dictionary<string, object?> body ? body["reasons"] : null)[0]);
            Assert.Equal("Your signing rules keep the built-in quiet screens on", reason["message"]);
            Assert.Equal("/settings/quiet/defaults", reason["path"]);
        }
        var allowed = await SignerOf(Base(Map(("delivery", Map(("allow_quiet_defaults_off", true))))));
        Assert.Equal("signed", (await allowed.HandleAsync(Request("settings", off))).Status);
    }

    [Fact]
    public void TheDeliveryCeilingsReadFromAFileAndFromCode()
    {
        var none = SigningRules.BuiltIn();
        Assert.Equal((50, 200, 5, false), (none.MaxPerDay, none.MaxPerWeek, none.MaxOverlaysPerSession, none.AllowQuietDefaultsOff));
        var some = SigningRules.Parse("delivery:\n  max_per_day: 2\n  allow_quiet_defaults_off: true\n");
        Assert.Equal((2, 200, 5, true), (some.MaxPerDay, some.MaxPerWeek, some.MaxOverlaysPerSession, some.AllowQuietDefaultsOff));
        Assert.Equal(9, SigningRules.FromMap(Map(("delivery", Map(("max_per_week", 9L))))).MaxPerWeek);
        foreach (var yaml in new[] { "delivery:\n  max_per_day: 51\n", "delivery:\n  max_per_week: 0\n", "delivery:\n  max_overlays_per_session: 6\n", "delivery:\n  allow_quiet_defaults_off: maybe\n", "delivery:\n  per_day: 1\n" })
        {
            Assert.Throws<RulesException>(() => SigningRules.Parse(yaml));
        }
    }

    [Fact]
    public async Task LiveSettingsWaitForAPersonAndAWithdrawalNeverDoes()
    {
        var asked = 0;
        var options = Base(Map(("mode", "approval")));
        options.TestSigningKeys = [KeyNamed("ed25519 test key 1").SigningKey];
        options.Approve = _ =>
        {
            asked++;
            return Task.FromResult(ApprovalAnswer.Pending());
        };
        var signer = await SignerOf(options);
        Assert.Equal("held", (await signer.HandleAsync(Request("settings", Settings()))).Status);
        Assert.Equal(1, asked);
        // Test settings wait only when Test messages do
        var test = Request("settings", Settings(Map(("mode", "test"))));
        test["mode"] = "test";
        Assert.Equal("signed", (await signer.HandleAsync(test)).Status);
        Assert.Equal(1, asked);
        var notice = Documents.WriteWithdrawal(Org, "live", MessageId, 4, Now);
        var response = await signer.HandleAsync(await WithdrawalAsync(notice));
        Assert.Equal("signed", response.Status);
        Assert.Equal(1, asked);
        Assert.True(Signatures.Verify(KeyNamed(Live).PublicKey, "withdrawal", Utf8(notice), FirstSignature(response)));
    }

    [Fact]
    public async Task AWithdrawalMustShowTheMessageThisSignerSigned()
    {
        var signer = await SignerOf(Base());
        var notice = Documents.WriteWithdrawal(Org, "live", MessageId, 4, Now);
        Assert.Equal(["withdrawal_not_proven"], Codes(await signer.HandleAsync(Request("withdraw", notice))));
        // Another key's signature, another purpose, and a later version than the one shown
        Assert.Equal(["withdrawal_not_proven"], Codes(await signer.HandleAsync(await WithdrawalAsync(notice, keyName: "ed25519 live key 2"))));
        Assert.Equal(["withdrawal_not_proven"], Codes(await signer.HandleAsync(await WithdrawalAsync(notice, purpose: "withdrawal"))));
        Assert.Equal(["withdrawal_not_proven"], Codes(await signer.HandleAsync(await WithdrawalAsync(Documents.WriteWithdrawal(Org, "live", MessageId, 5, Now)))));
        Assert.Equal(["withdrawal_not_proven"], Codes(await signer.HandleAsync(await WithdrawalAsync(Documents.WriteWithdrawal(Org, "live", "iam_01JE0000000000000000000099", 4, Now)))));
        Assert.Equal("signed", (await signer.HandleAsync(await WithdrawalAsync(Documents.WriteWithdrawal(Org, "live", MessageId, 3, Now)))).Status);
        Assert.Equal("signed", (await signer.HandleAsync(await WithdrawalAsync(notice))).Status);
    }

    [Fact]
    public async Task WithdrawalsHaveAnHourlyCeilingAndCanWaitForAPerson()
    {
        var notice = Documents.WriteWithdrawal(Org, "live", MessageId, 4, Now);
        var limited = await SignerOf(Base(Map(("limits", Map(("withdrawals_per_hour", 1L))))));
        Assert.Equal(60, (await SignerOf(Base())).Rules.WithdrawalsPerHour);
        Assert.Equal("signed", (await limited.HandleAsync(await WithdrawalAsync(notice))).Status);
        var second = await WithdrawalAsync(Documents.WriteWithdrawal(Org, "live", MessageId, 3, Now));
        second["id"] = "sgr_01JE0000000000000000000062";
        Assert.Equal(["rate_limited"], Codes(await limited.HandleAsync(second)));
        // Settings are still signed: the ceiling counts withdrawals only
        Assert.Equal("signed", (await limited.HandleAsync(Request("settings", Settings()))).Status);
        var asked = 0;
        var options = Base(Map(("mode", "approval"), ("approval", Map(("withdrawals", true)))));
        options.Approve = _ =>
        {
            asked++;
            return Task.FromResult(ApprovalAnswer.Pending());
        };
        var waits = await SignerOf(options);
        Assert.Equal("held", (await waits.HandleAsync(await WithdrawalAsync(notice))).Status);
        Assert.Equal(1, asked);
        // Without what it takes away it is refused and nobody is asked
        Assert.Equal(["withdrawal_not_proven"], Codes(await waits.HandleAsync(Request("withdraw", notice))));
        Assert.Equal(1, asked);
    }

    [Fact]
    public async Task SettingsThatAllowEveryDomainAreRefusedWhenTheRulesListDomains()
    {
        var signer = await SignerOf(Base(Map(("mode", "rules"), ("web", Map(("domains", Items("payease.com")))))));
        Assert.Equal(["domain_not_allowed"], await CodesAsync(signer, "settings", Settings()));
        Assert.Equal("signed", (await signer.HandleAsync(Request("settings", Settings(inner: Map(("web_domains", Items("payease.com"))))))).Status);
        Assert.Equal("signed", (await signer.HandleAsync(Request("settings", Settings(inner: Map(("web_domains", Items())))))).Status);
        // With no domains listed the rules have nothing to say
        Assert.Equal("signed", (await (await SignerOf(Base(Map(("mode", "rules"))))).HandleAsync(Request("settings", Settings()))).Status);
    }

    [Fact]
    public async Task AWithdrawalIsSignedWhoeverAskedAndRefusedOnlyForWhatItIs()
    {
        var signer = await SignerOf(Base(Map(("publishers", Map(("email_domains", Items("payease.com")), ("roles", Items("admin")))))));
        var notice = Documents.WriteWithdrawal(Org, "live", MessageId, 4, Now);
        // The same account may not publish a message or settings
        Assert.Equal(["publisher_not_allowed"], await CodesAsync(signer, "settings", Settings()));
        Assert.Equal("signed", (await signer.HandleAsync(await WithdrawalAsync(notice))).Status);
        Assert.Equal(["invalid_request"], await CodesAsync(signer, "withdraw", notice, notice));
        Assert.Equal(["organization_mismatch"], await CodesAsync(signer, "withdraw", Documents.WriteWithdrawal("org_other", "live", MessageId, 4, Now)));
        Assert.Equal(["mode_mismatch"], await CodesAsync(signer, "withdraw", Documents.WriteWithdrawal(Org, "test", MessageId, 4, Now)));
        Assert.Equal(["unsupported_document"], await CodesAsync(signer, "withdraw", Message(4)));
        var late = Request("withdraw", notice);
        late["created_at"] = Now - 10;
        late["expires_at"] = Now - 1;
        Assert.Equal(["request_expired"], Codes(await signer.HandleAsync(late)));
        Assert.Throws<ArgumentException>(() => Documents.WriteWithdrawal(Org, "live", MessageId, Documents.MaxSignedVersion + 1, Now));
    }

    [Fact]
    public async Task ADocumentOfOneKindIsNeverSignedAsAnother()
    {
        var signer = await SignerOf(Base());
        var notice = Documents.WriteWithdrawal(Org, "live", MessageId, 4, Now);
        Assert.Equal(["unsupported_document"], await CodesAsync(signer, "publish", Settings()));
        Assert.Equal(["unsupported_document"], await CodesAsync(signer, "publish", notice));
        Assert.Equal(["unsupported_document"], await CodesAsync(signer, "settings", notice));
        Assert.Equal(["unsupported_document"], await CodesAsync(signer, "settings", Message(1)));
        Assert.Equal(["unsupported_document"], await CodesAsync(signer, "withdraw", Settings()));
        Assert.Equal(["unsupported_document"], await CodesAsync(signer, "setup_check", Settings()));
        // A purpose the signer doesn't know is a request it can't read
        Assert.Equal(["invalid_request"], await CodesAsync(signer, "unpublish", notice));
        Assert.True(Documents.ReadSettings(Settings()).Ok && Documents.ReadWithdrawal(notice).Ok);
    }

    private static async Task<Dictionary<string, object?>> EntryAsync(long version)
    {
        var entry = await SignedAsync(Message(version), "inapp-message");
        entry["id"] = MessageId;
        entry["version"] = version;
        entry["variant"] = null;
        return entry;
    }

    [Fact]
    public async Task AWithdrawnVersionIsNeverShownAgainAndALaterOneIs()
    {
        var app = App();
        var state = new AppState();
        Assert.True(AppCheck.VerifyMessage(await EntryAsync(4), app, state, Now).Ok);
        var notice = await SignedAsync(Documents.WriteWithdrawal(Org, "live", MessageId, 4, Now), "withdrawal");
        // Through a manifest: the withdrawal is taken in before the messages beside it
        var results = AppCheck.VerifyManifest(Map(("withdrawals", Items(notice)), ("messages", Items(await EntryAsync(4), await EntryAsync(3)))), app, state, Now);
        Assert.Equal(["older_version", "older_version"], results.Select(r => r.Ok ? "ok" : r.Failure).ToList());
        // Withheld later, it still counts
        Assert.False(AppCheck.VerifyMessage(await EntryAsync(4), app, state, Now).Ok);
        Assert.True(AppCheck.VerifyMessage(await EntryAsync(5), app, state, Now).Ok);
        // A notice signed as a message, or by a key of the other mode, counts for nothing
        var fresh = new AppState();
        var text = (string)notice["signed"]!;
        Assert.Null(AppCheck.AcceptWithdrawal(await SignedAsync(text, "inapp-message"), app, fresh));
        Assert.Null(AppCheck.AcceptWithdrawal(await SignedAsync(text, "withdrawal", "ed25519 test key 1"), app, fresh));
        Assert.Empty(fresh.Versions);
    }

    [Fact]
    public async Task SignedSettingsReplaceTheUnsignedOnesAndLeaveAFloorWhenTheyEnd()
    {
        var loose = new UnsignedSettings(Map(("per_day", 50L), ("per_week", 200L), ("overlays_per_session", 5L)), [], ["promo"], null);
        var app = App();
        var state = new AppState();
        Assert.Equal("unsigned", AppCheck.SettingsInForceOf(loose, app, state, Now).Source);
        Assert.True(AppCheck.SettingsInForceOf(loose, app, state, Now).QuietDefaults);
        Assert.True(AppCheck.AcceptSettings(await SignedAsync(Settings(Map(("not_after", Now + 100))), "inapp-settings"), app, state, Now).Ok);
        Assert.Equal(7, state.Versions[AppCheck.SettingsName]);
        Assert.Equal(new DeliveryLimits(1, 3, 1), AppCheck.SettingsInForceOf(loose, app, state, Now).Limits);
        var older = Settings(Map(("version", 6L)), Map(("limits", Map(("per_day", 50L), ("per_week", 200L), ("overlays_per_session", 5L)))));
        Assert.Equal("older_version", AppCheck.AcceptSettings(await SignedAsync(older, "inapp-settings"), app, state, Now).Failure);
        Assert.Equal("signed", AppCheck.SettingsInForceOf(loose, app, state, Now).Source);
        // Once they end, and nothing newer came, the unsigned settings don't come back
        var later = AppCheck.SettingsInForceOf(loose, app, state, Now + 100);
        Assert.Equal(("floor", AppCheck.FloorLimits, true), (later.Source, later.Limits, later.QuietDefaults));
    }

    private sealed class RecordingFetch(List<string> posts) : IHttpFetch
    {
        public Task<HttpFetchResponse> FetchAsync(string method, string url, IReadOnlyDictionary<string, string> headers, byte[]? body, TimeSpan timeout, CancellationToken cancellationToken)
        {
            posts.Add(body is null ? string.Empty : Encoding.UTF8.GetString(body));
            return Task.FromResult(new HttpFetchResponse(200, new Dictionary<string, string>(StringComparer.Ordinal), Encoding.UTF8.GetBytes("ok")));
        }
    }

    private sealed class OneRequestApi(object? request) : ISigningApi
    {
        public string Mode => "live";

        public Task<LeaseAnswer> LeaseAsync(Dictionary<string, object?> body, CancellationToken cancellationToken) => Task.FromResult(new LeaseAnswer([], []));

        public Task<string> ResultAsync(string requestId, string leaseId, SigningResponse response, CancellationToken cancellationToken) => Task.FromResult("accepted");

        public Task<object?> GetRequestAsync(string requestId, CancellationToken cancellationToken) => Task.FromResult(request);

        public Task SubmitApprovalAsync(string requestId, string token, CancellationToken cancellationToken) => Task.CompletedTask;

        public Task SubmitRevocationAsync(Dictionary<string, object?> notice, CancellationToken cancellationToken) => Task.CompletedTask;
    }

    [Fact]
    public async Task TheReviewPageShowsSettingsAsWhatTheyAre()
    {
        var posts = new List<string>();
        var fetch = new RecordingFetch(posts);
        var options = Base(SigningRules.Parse("mode: approval\napproval:\n  links:\n    base_url: https://admin.payease.example/clikgate/approvals\n    slack_webhook_env: SLACK_HOOK\n"));
        options.Env = name => name == "SLACK_HOOK" ? "https://hooks.slack.example/T1/B1/x" : null;
        options.Fetch = fetch;
        var signer = await SignerOf(options);
        var text = Settings(null, Map(("quiet", Map(("defaults", true), ("screens", Items("<b>checkout</b>")), ("words", Items()))), ("web_domains", Items("payease.com"))));
        var asked = Request("settings", text);
        Assert.Equal("held", (await signer.HandleAsync(asked)).Status);
        var chat = (string)Obj(SigningJson.Parse(Utf8(posts[0])))["text"]!;
        Assert.StartsWith("The delivery settings of your in-app messages (live) are waiting for your approval", chat, StringComparison.Ordinal);
        var link = Regex.Match(chat, "https://admin\\.payease\\.example(/clikgate/approvals\\?token=\\S+)");
        Assert.True(link.Success);
        var shown = await new ApprovalPage(signer, new OneRequestApi(asked), fetch).HandleAsync("GET", link.Groups[1].Value, []);
        Assert.Equal(200, shown.Status);
        foreach (var part in new[] { "<th>Version</th><td>7</td>", "<th>Messages a day, at most</th><td>1</td>", "&lt;b&gt;checkout&lt;/b&gt;", "<code>payease.com</code>", "Approve and sign" })
        {
            Assert.Contains(part, shown.Body, StringComparison.Ordinal);
        }
        Assert.DoesNotContain("<b>checkout</b>", shown.Body, StringComparison.Ordinal);
    }
}
