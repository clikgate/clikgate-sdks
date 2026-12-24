using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Text.Json;
using System.Threading.Tasks;
using Xunit;

namespace Clikgate.Tests;

/// <summary>No API key, identity secret or proxy password shows in a text form or a serialisation of the client or its options.</summary>
public class NoSecretLeaksTests
{
    private const string ApiKey = "cg_test_leakcheck000000";
    private const string IdentitySecret = "cgis_leakcheck_secret_000000000000";
    private const string OtherSecret = "cgis_leakcheck_other_0000000000000";
    private const string ProxyPassword = "leakcheck-proxy-password";
    private const string WebhookSecret = "whsec_leakcheck_secret_0000000000";

    private static void AssertClean(string? text, string what)
    {
        foreach (var secret in new[] { ApiKey, IdentitySecret, OtherSecret, ProxyPassword, WebhookSecret })
        {
            Assert.False(text is not null && text.IndexOf(secret, StringComparison.Ordinal) >= 0, what + " shows a secret");
        }
    }

    /// <summary>What a serialiser or an object dumper reads: every public property, followed into the SDK's own objects.</summary>
    private static List<string> Shown(object root)
    {
        var shown = new List<string>();
        var seen = new HashSet<object>(new ByReference());
        var todo = new Stack<object?>();
        todo.Push(root);
        while (todo.Count > 0)
        {
            var item = todo.Pop();
            if (item is null || !seen.Add(item))
            {
                continue;
            }
            shown.Add(item.ToString() ?? string.Empty);
            if (item is string)
            {
                continue;
            }
            if (item is IEnumerable many)
            {
                foreach (var inner in many)
                {
                    todo.Push(inner);
                }
                continue;
            }
            var type = item.GetType();
            if (type.Namespace is null || !type.Namespace.StartsWith("Clikgate", StringComparison.Ordinal))
            {
                continue; // the framework's own objects are not walked
            }
            foreach (var property in type.GetProperties(BindingFlags.Instance | BindingFlags.Public))
            {
                if (property.GetIndexParameters().Length > 0
                    || property.GetCustomAttribute<System.Text.Json.Serialization.JsonIgnoreAttribute>() is not null)
                {
                    continue;
                }
                try
                {
                    todo.Push(property.GetValue(item));
                }
                catch (TargetInvocationException)
                {
                    // a property that can't be read can't leak this way
                }
            }
        }
        return shown;
    }

    private sealed class ByReference : IEqualityComparer<object>
    {
        public new bool Equals(object? x, object? y) => ReferenceEquals(x, y);

        public int GetHashCode(object obj) => System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(obj);
    }

    private static ClikgateOptions Options(Recorder recorder) => new()
    {
        ApiKey = ApiKey,
        IdentitySecret = IdentitySecret,
        IdentitySecrets = new Dictionary<string, string> { ["app_1"] = OtherSecret },
        Proxy = "http://user:" + ProxyPassword + "@127.0.0.1:9",
        HttpClient = new HttpClient(recorder),
        PrivateMode = PrivateMode.Off,
        SendMode = SendMode.Sync,
        ShutdownHooks = false,
    };

    [Fact]
    public async Task DumpingTheWholeClientNeverShowsASecret()
    {
        var options = Options(new Recorder());
        var clikgate = new ClikgateClient(options);
        try
        {
            AssertClean(clikgate.ToString(), "ToString() of the client");
            AssertClean(options.ToString(), "ToString() of the options");
            var all = Shown(clikgate);
            Assert.True(all.Count > 20, "the walk went below the top level");
            foreach (var text in all)
            {
                AssertClean(text, "a part of the client");
            }
            foreach (var text in Shown(options))
            {
                AssertClean(text, "the options");
            }
            // System.Text.Json on options without an HttpClient: what it writes has no secret (it may also refuse a member's type)
            var plain = new ClikgateOptions { ApiKey = ApiKey, IdentitySecret = IdentitySecret, IdentitySecrets = options.IdentitySecrets, Proxy = options.Proxy };
            try
            {
                var json = JsonSerializer.Serialize(plain);
                Assert.True(json.IndexOf("MaxRetries", StringComparison.Ordinal) >= 0);
                AssertClean(json, "JSON of the options");
            }
            catch (NotSupportedException)
            {
                // nothing was written
            }
            // The secrets still work
            Assert.NotEmpty(clikgate.CreateIdentityToken("user-1"));
            Assert.NotEmpty(clikgate.CreateIdentityToken("user-1", "app_1"));
        }
        finally
        {
            await clikgate.DisposeAsync();
        }
    }

    /// <summary>The members of the options that can hold a secret carry the attributes serialisers honour.</summary>
    [Theory]
    [InlineData(typeof(ClikgateOptions), nameof(ClikgateOptions.ApiKey))]
    [InlineData(typeof(ClikgateOptions), nameof(ClikgateOptions.IdentitySecret))]
    [InlineData(typeof(ClikgateOptions), nameof(ClikgateOptions.IdentitySecrets))]
    [InlineData(typeof(ClikgateOptions), nameof(ClikgateOptions.Proxy))]
    public void SecretOptionsAreLeftOutBySerialisers(Type type, string name)
    {
        var property = type.GetProperty(name)!;
        Assert.NotNull(property.GetCustomAttribute<System.Text.Json.Serialization.JsonIgnoreAttribute>());
        Assert.NotNull(property.GetCustomAttribute<System.Runtime.Serialization.IgnoreDataMemberAttribute>());
    }

    public static TheoryData<string> BadKeys() => new()
    {
        string.Empty, "two words", "line\r\nbreak", "new\nline", "tab\there", "nul\0", "del\u007f", "caf\u00e9", new string('k', 256), "key\n",
    };

    [Theory]
    [MemberData(nameof(BadKeys))]
    public async Task ABadIdempotencyKeyIsRefusedBeforeAnythingIsSent(string key)
    {
        var recorder = new Recorder { Body = "{\"object\":\"link\",\"id\":\"lnk_1\"}" };
        var clikgate = new ClikgateClient(new ClikgateOptions { ApiKey = ApiKey, HttpClient = new HttpClient(recorder), PrivateMode = PrivateMode.Off, ShutdownHooks = false });
        try
        {
            var parameters = new Dictionary<string, object?> { ["destination_url"] = "https://example.com/a" };
            var e = await Assert.ThrowsAsync<InvalidRequestException>(() => clikgate.Links.CreateAsync(parameters, new RequestOptions { IdempotencyKey = key }));
            Assert.Equal("invalid_argument", e.Code);
            Assert.Equal("idempotency_key", e.Param);
            Assert.Null(e.HttpStatus);
            Assert.Empty(recorder.Requests);
        }
        finally
        {
            await clikgate.DisposeAsync();
        }
    }

    [Fact]
    public async Task TheLongestIdempotencyKeyIsSentAsGiven()
    {
        var recorder = new Recorder { Body = "{\"object\":\"link\",\"id\":\"lnk_1\"}" };
        var clikgate = new ClikgateClient(new ClikgateOptions { ApiKey = ApiKey, HttpClient = new HttpClient(recorder), PrivateMode = PrivateMode.Off, ShutdownHooks = false });
        try
        {
            var longest = new string('k', 255);
            await clikgate.Links.CreateAsync(new Dictionary<string, object?> { ["destination_url"] = "https://example.com/a" }, new RequestOptions { IdempotencyKey = longest });
            Assert.True(recorder.Requests.TryPeek(out var sent));
            Assert.Equal(longest, sent.Request.Headers.GetValues("Idempotency-Key").Single());
        }
        finally
        {
            await clikgate.DisposeAsync();
        }
    }

    [Theory]
    [InlineData(".")]
    [InlineData("..")]
    public async Task ADotPathIdIsRefusedBeforeAnythingIsSent(string id)
    {
        var recorder = new Recorder { Status = HttpStatusCode.OK, Body = "{\"object\":\"link\",\"id\":\"lnk_1\"}" };
        var clikgate = new ClikgateClient(new ClikgateOptions { ApiKey = ApiKey, HttpClient = new HttpClient(recorder), PrivateMode = PrivateMode.Off, ShutdownHooks = false });
        try
        {
            Assert.Equal("invalid_argument", (await Assert.ThrowsAsync<InvalidRequestException>(() => clikgate.Links.GetAsync(id))).Code);
            Assert.Equal("invalid_argument", (await Assert.ThrowsAsync<InvalidRequestException>(() => clikgate.Api.AdConnections.DeleteAdConnectionAsync(id))).Code);
            Assert.Empty(recorder.Requests);
            await clikgate.Links.GetAsync("...");
            Assert.Single(recorder.Requests);
        }
        finally
        {
            await clikgate.DisposeAsync();
        }
    }

    [Theory]
    [InlineData("cg_test_unit000000000000\n")]
    [InlineData("cg_live_unit000000000000\n")]
    public void AnApiKeyWithALineBreakAtItsEndIsRefused(string key)
    {
        var e = Assert.Throws<ConfigurationException>(() => new ClikgateClient(new ClikgateOptions { ApiKey = key, ShutdownHooks = false }));
        Assert.Equal("invalid_api_key", e.Code);
    }
}
