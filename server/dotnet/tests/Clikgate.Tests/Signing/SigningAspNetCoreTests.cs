#if !NET472
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using Clikgate.Signing;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Xunit;

namespace Clikgate.Tests.Signing;

/// <summary>The test classes that make clients with signing on run one after another: the start-up line is per process.</summary>
[CollectionDefinition(Name)]
public sealed class SigningClients
{
    /// <summary>The collection's name.</summary>
    public const string Name = "signing clients";
}

/// <summary>Message signing in ASP.NET Core: configuration, the start-up line through ILogger, and MapClikgateSigning.</summary>
[Collection(SigningClients.Name)]
public class SigningAspNetCoreTests
{
    /// <summary>Each test starts as a fresh process would.</summary>
    public SigningAspNetCoreTests() => ClikgateSigning.ForgetAnnouncement();

    private const string RequestKey = "cgrk_kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk";

    private sealed class Captured : ILoggerProvider, ILogger
    {
        public List<(LogLevel Level, string Message)> Lines { get; } = [];

        public ILogger CreateLogger(string categoryName) => this;

        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            lock (Lines)
            {
                Lines.Add((logLevel, formatter(state, exception)));
            }
        }

        public void Dispose()
        {
        }
    }

    private static (ServiceProvider Services, Captured Logs) Build(Dictionary<string, string?> settings)
    {
        var all = new Dictionary<string, string?>(settings) { ["Clikgate:ApiKey"] = "cg_test_aspnet000", ["Clikgate:PrivateMode"] = "false" };
        var config = new ConfigurationBuilder().AddInMemoryCollection(all).Build();
        var logs = new Captured();
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(config);
        services.AddLogging(b => b.AddProvider(logs).SetMinimumLevel(LogLevel.Debug));
        services.AddClikgate(o => o.Signing.Env = _ => null);
        services.AddRouting();
        services.AddSingleton(new System.Diagnostics.DiagnosticListener("Clikgate.Tests"));
        return (services.BuildServiceProvider(), logs);
    }

    private const string Body =
        "{\"protocol\":1,\"id\":\"sgr_aspnet_1\",\"purpose\":\"setup_check\",\"organization_id\":\"org_01JE0000000000000000000000\",\"mode\":\"live\","
        + "\"created_at\":1796083255,\"expires_at\":4102444800,\"publisher\":{\"type\":\"user\",\"email\":\"ada@payease.com\",\"role\":\"owner\"},\"approver\":null,"
        + "\"documents\":[\"{\\\"mode\\\":\\\"live\\\",\\\"nonce\\\":\\\"0123456789abcdef0123456789abcdef\\\",\\\"org\\\":\\\"org_01JE0000000000000000000000\\\",\\\"type\\\":\\\"setup_check\\\",\\\"v\\\":1}\"],"
        + "\"info\":{},\"approvals\":[],\"signer_state\":null}";

    [Fact]
    public async Task ConfigurationTurnsSigningOnAndMapsTheRoute()
    {
        // A test API key with only a live key: the outgoing connection has nothing to ask for
        var (sp, logs) = Build(new Dictionary<string, string?>
        {
            ["Clikgate:Signing:Key"] = Vectors.KeyNamed("ed25519 live key 1").SecretText,
            ["Clikgate:Signing:RequestKey"] = RequestKey,
            ["Clikgate:Signing:AllowedIps:0"] = "203.0.113.0/24",
        });
        using (sp)
        {
            var client = sp.GetRequiredService<ClikgateClient>();
            Assert.True(client.Signing.IsOn);
            Assert.Equal("code", client.Signing.Status()!.KeysFrom);
            var line = Assert.Single(logs.Lines, l => l.Message.StartsWith("Clikgate signing is on", StringComparison.Ordinal));
            Assert.Equal(LogLevel.Information, line.Level);
            Assert.DoesNotContain(logs.Lines, l => l.Message.Contains("cgsk_", StringComparison.Ordinal));

            var app = new ApplicationBuilder(sp);
            app.UseRouting();
            app.UseEndpoints(e => e.MapClikgateSigning("/clikgate/sign"));
            var pipeline = app.Build();
            async Task<(int Status, string Body, HttpContext Context)> Call(string method, string? signature, string remote)
            {
                var ctx = new DefaultHttpContext { RequestServices = sp };
                ctx.Request.Method = method;
                ctx.Request.Path = "/clikgate/sign";
                ctx.Connection.RemoteIpAddress = System.Net.IPAddress.Parse(remote);
                if (signature is not null)
                {
                    ctx.Request.Headers["Clikgate-Signature"] = signature;
                }
                ctx.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(Body));
                var output = new MemoryStream();
                ctx.Response.Body = output;
                await pipeline(ctx);
                return (ctx.Response.StatusCode, Encoding.UTF8.GetString(output.ToArray()), ctx);
            }
            var signature = RouteChecks.RequestSignature(Encoding.UTF8.GetBytes(Body), RequestKey, DateTimeOffset.UtcNow.ToUnixTimeSeconds());
            var ok = await Call("POST", signature, "203.0.113.9");
            Assert.Equal(200, ok.Status);
            Assert.Contains("\"status\":\"signed\"", ok.Body, StringComparison.Ordinal);
            Assert.Equal("no-store", ok.Context.Response.Headers.CacheControl.ToString());
            Assert.Equal(401, (await Call("POST", null, "203.0.113.9")).Status);
            Assert.Equal(403, (await Call("POST", signature, "198.51.100.7")).Status);
            Assert.Equal(405, (await Call("GET", signature, "203.0.113.9")).Status);
        }
    }

    [Fact]
    public async Task WithoutKeysSigningIsOffAndTheRouteSaysSo()
    {
        var (sp, logs) = Build(new Dictionary<string, string?>());
        using (sp)
        {
            var client = sp.GetRequiredService<ClikgateClient>();
            Assert.False(client.Signing.IsOn);
            var app = new ApplicationBuilder(sp);
            app.UseRouting();
            // Mounting the route never fails because the keys aren't there: it answers 503 signing_off
            app.UseEndpoints(e => e.MapClikgateSigning());
            var pipeline = app.Build();
            var ctx = new DefaultHttpContext { RequestServices = sp };
            ctx.Request.Method = "POST";
            ctx.Request.Path = "/clikgate/sign";
            ctx.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(Body));
            var output = new MemoryStream();
            ctx.Response.Body = output;
            await pipeline(ctx);
            Assert.Equal(503, ctx.Response.StatusCode);
            Assert.Contains("\"signing_off\"", Encoding.UTF8.GetString(output.ToArray()), StringComparison.Ordinal);
            // No log line of Clikgate's own: signing is off
            Assert.DoesNotContain(logs.Lines, l => l.Message.StartsWith("Clikgate signing", StringComparison.Ordinal));
        }
    }
}
#endif
