using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using Clikgate.Signing;
using Xunit;
using static Clikgate.Tests.Signing.Vectors;

namespace Clikgate.Tests.Signing;

/// <summary>
/// Renewing what was approved: in approval mode a renewal of what this signer signed, with nothing changed but its end,
/// is signed without a second approval. Anything else about it waits for a person like any request.
/// </summary>
public class RenewalTests
{
    private const string Org = "org_01JE0000000000000000000000";
    private const long Now = 1796083260L;
    private const long Day = 86400L;
    private const string Live = "ed25519 live key 1";

    private static readonly string Before = Document(Now + (10 * Day));
    private static readonly string After = Document(Now + (40 * Day));

    private static Dictionary<string, object?> Map(params (string Key, object? Value)[] pairs) => pairs.ToDictionary(p => p.Key, p => p.Value, StringComparer.Ordinal);

    private static List<object?> Items(params object?[] items) => [.. items];

    private static string Document(long notAfter) => CanonicalJson.Write(Map(
        ("v", 1L), ("type", "inapp_message"), ("org", Org), ("mode", "live"), ("apps", "all"), ("message_id", "iam_1"), ("version", 3L), ("variant", null), ("preview", false),
        ("not_before", null), ("not_after", notAfter), ("message", Map(("schema_version", 1L)))));

    private static Dictionary<string, object?> Request(string id, object? renews, string purpose = "publish")
    {
        var request = Map(
            ("protocol", 1L), ("id", id), ("purpose", purpose), ("organization_id", Org), ("mode", "live"), ("created_at", Now), ("expires_at", Now + (20 * Day)),
            ("publisher", Map(("type", "user"), ("email", "ada@payease.com"), ("role", "marketing"))), ("approver", null), ("documents", Items(After)));
        if (renews is not null)
        {
            request["renews"] = renews;
        }
        return request;
    }

    private static async Task<Dictionary<string, object?>> ProofAsync()
    {
        var signature = await Signatures.SignAsync(KeyNamed(Live).SigningKey, "inapp-message", Encoding.UTF8.GetBytes(Before));
        return Map(("documents", Items(Before)), ("signatures", Items(Items(Map(("kid", signature.Kid), ("sig", signature.Sig))))));
    }

    private sealed class Lines : ISigningLogger
    {
        public List<(string Level, string Code, string Message)> Told { get; } = [];

        public void Log(string level, string code, string message) => Told.Add((level, code, message));
    }

    private sealed class Counter
    {
        public int Asked { get; set; }

        public long Clock { get; set; } = Now;
    }

    private static async Task<Signer> SignerOf(bool? renewUnchanged, Counter counter, ISigningLogger? logger = null)
    {
        var rules = Map(("mode", "approval"));
        if (renewUnchanged is not null)
        {
            rules["approval"] = Map(("renew_unchanged", renewUnchanged.Value));
        }
        var options = new SigningOptions
        {
            LiveSigningKeys = [KeyNamed(Live).SigningKey],
            Env = _ => null,
            Now = () => counter.Clock * 1000,
            Rules = rules,
            Logger = logger,
            Approve = _ =>
            {
                counter.Asked++;
                return Task.FromResult(ApprovalAnswer.Pending());
            },
        };
        return (await Signer.CreateAsync(options))!;
    }

    [Fact]
    public async Task ARenewalOfUnchangedContentIsSignedWithoutTheApprover()
    {
        var counter = new Counter();
        var logger = new Lines();
        var signer = await SignerOf(null, counter, logger);
        Assert.Equal("signed", (await signer.HandleAsync(Request("sgr_1", await ProofAsync()))).Status);
        Assert.Equal(0, counter.Asked);
        var told = logger.Told.Where(line => line.Code == "signing_renewed_unchanged").ToList();
        Assert.Single(told);
        Assert.Equal("info", told[0].Level);
        Assert.Contains("sgr_1", told[0].Message, StringComparison.Ordinal);
        foreach (var line in logger.Told)
        {
            Assert.DoesNotContain("inapp_message", line.Message, StringComparison.Ordinal);
            Assert.DoesNotContain(KeyNamed(Live).PublicKey.KeyId, line.Message, StringComparison.Ordinal);
        }
        // The same request without what it renews waits, and then the approver is asked
        Assert.Equal("held", (await signer.HandleAsync(Request("sgr_1", null))).Status);
        Assert.Equal(1, counter.Asked);
    }

    [Fact]
    public async Task TheSwitchInSettingsGivenInCode()
    {
        foreach (var given in new bool?[] { false, true, null })
        {
            var signer = await SignerOf(given, new Counter());
            Assert.Equal(given ?? true ? "signed" : "held", (await signer.HandleAsync(Request("sgr_1", await ProofAsync()))).Status);
            Assert.Equal(given ?? true, signer.Rules.ApprovalRenewUnchanged);
        }
        var wrong = new SigningOptions
        {
            LiveSigningKeys = [KeyNamed(Live).SigningKey],
            Env = _ => null,
            Rules = Map(("mode", "approval"), ("approval", Map(("renew_unchanged", "no")))),
        };
        await Assert.ThrowsAsync<SigningConfigurationException>(() => Signer.CreateAsync(wrong));
    }

    [Fact]
    public async Task ASignatureThatRanOutASecondAgoRenewsNothing()
    {
        var counter = new Counter { Clock = Now + (10 * Day) - 1 };
        var signer = await SignerOf(null, counter);
        Assert.Equal("signed", (await signer.HandleAsync(Request("sgr_a", await ProofAsync()))).Status);
        counter.Clock = Now + (10 * Day);
        Assert.Equal("held", (await signer.HandleAsync(Request("sgr_b", await ProofAsync()))).Status);
    }

    [Fact]
    public void WhatARenewalBringsIsReadStrictlyAndNeverRefusesTheRequest()
    {
        var signature = Map(("kid", "k"), ("sig", "s"));
        var good = SigningRequest.ReadRenews(Map(("documents", Items("a")), ("signatures", Items(Items(signature)))), 1);
        Assert.NotNull(good);
        Assert.Equal(["a"], good.Documents);
        Assert.Equal(new DocumentSignature("k", "s"), good.Signatures[0][0]);
        var wrong = new object?[]
        {
            null,
            7L,
            "x",
            Items(),
            Map(),
            Map(("documents", Items("a"))),
            Map(("documents", "a"), ("signatures", Items(Items(signature)))),
            Map(("documents", Items("a")), ("signatures", Items(signature))),
            Map(("documents", Items("a")), ("signatures", Items(Items()))),
            Map(("documents", Items("a")), ("signatures", Items(Items(Map(("kid", 1L), ("sig", "s")))))),
            Map(("documents", Items("a", "b")), ("signatures", Items(Items(signature), Items(signature)))),
            Map(("documents", Items("a")), ("signatures", Items(Enumerable.Repeat<object?>(signature, 9).ToList()))),
        };
        foreach (var value in wrong)
        {
            Assert.Null(SigningRequest.ReadRenews(value, 1));
        }
        var read = SigningRequest.Read(Request("sgr_1", Map(("documents", 7L))));
        Assert.NotNull(read.Request);
        Assert.Null(read.Request.Renews);
    }

    [Fact]
    public async Task TheProofIsHeldToTheKeysThePurposeAndTheClock()
    {
        var request = SigningRequest.Read(Request("sgr_1", await ProofAsync())).Request!;
        SigningPublicKey[] mine = [KeyNamed(Live).PublicKey];
        Assert.True(Approval.RenewsWhatWasSigned(request, mine, Now));
        Assert.False(Approval.RenewsWhatWasSigned(request, [], Now));
        Assert.False(Approval.RenewsWhatWasSigned(request, [KeyNamed("ed25519 live key 2").PublicKey], Now));
        Assert.False(Approval.RenewsWhatWasSigned(request, mine, Now + (10 * Day)));
        Assert.False(Approval.RenewsWhatWasSigned(SigningRequest.Read(Request("sgr_1", null)).Request!, mine, Now));
        foreach (var purpose in new[] { "preview", "withdraw", "settings", "setup_check" })
        {
            Assert.False(Approval.RenewsWhatWasSigned(SigningRequest.Read(Request("sgr_1", await ProofAsync(), purpose)).Request!, mine, Now));
        }
    }
}
