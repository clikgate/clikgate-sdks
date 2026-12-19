#if !NET472
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.AspNetCore;
using Clikgate.Messaging;
using Clikgate.Tests.Signing;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Xunit;
using static Clikgate.Tests.Messaging.Wire;

namespace Clikgate.Tests.Messaging;

/// <summary>Messages in ASP.NET Core: services per message, the configuration, the hosted service and MapClikgateMessages.</summary>
[Collection(SigningClients.Name)]
public class MessagesAspNetCoreTests
{
    private sealed class Seen
    {
        public ConcurrentQueue<string> Texts { get; } = new();

        public int Disposed;

        public TimeSpan Slow { get; set; }
    }

    /// <summary>What one message's services share, as a database context would be.</summary>
    private sealed class Scoped(Seen seen) : IDisposable
    {
        public string Id { get; } = Guid.NewGuid().ToString("N");

        public void Dispose() => Interlocked.Increment(ref seen.Disposed);
    }

    private sealed class Values(Scoped scoped) : IMessageValues
    {
        public Task<IReadOnlyDictionary<string, object?>?> GetAsync(ValuesRequest request, CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlyDictionary<string, object?>?>(new Dictionary<string, object?> { ["first_name"] = scoped.Id.Length == 32 ? "Ada" : null });
    }

    private sealed class Contact : IMessageContact
    {
        public Task<object?> FindAsync(ContactRequest request, CancellationToken cancellationToken) => Task.FromResult<object?>("+2348000000000");
    }

    private sealed class Sender(Seen seen, Scoped scoped) : IMessageSender<SmsMessage>
    {
        public async Task<SendOutcome> SendAsync(SmsMessage message, CancellationToken cancellationToken)
        {
            await Task.Delay(seen.Slow, cancellationToken);
            seen.Texts.Enqueue(message.ContactText + " " + message.Sms.Text + " " + scoped.Id.Length);
            return SendOutcome.Accepted();
        }
    }

    private static ServiceProvider Build(FakeMessages server, Seen seen, Dictionary<string, string?>? settings = null, Action<IServiceCollection>? more = null)
    {
        var all = new Dictionary<string, string?>(settings ?? []) { ["Clikgate:ApiKey"] = ApiKey, ["Clikgate:PrivateMode"] = "false", ["Clikgate:BaseUrl"] = "https://clikgate.test" };
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(new ConfigurationBuilder().AddInMemoryCollection(all).Build());
        services.AddLogging();
        services.AddRouting();
        services.AddSingleton(new System.Diagnostics.DiagnosticListener("Clikgate.Tests"));
        services.AddSingleton(seen);
        services.AddScoped<Scoped>();
        services.AddScoped<IMessageValues, Values>();
        services.AddScoped<IMessageContact, Contact>();
        services.AddScoped<IMessageSender<SmsMessage>, Sender>();
        services.AddClikgate(o =>
        {
            o.HttpClient = new HttpClient(server) { Timeout = Timeout.InfiniteTimeSpan };
            o.ShutdownHooks = false;
            o.Signing.Env = _ => null;
        });
        (more ?? (s => s.AddClikgateMessages()))(services);
        return services.BuildServiceProvider(new ServiceProviderOptions { ValidateScopes = true });
    }

    private static async Task StartAsync(ServiceProvider sp)
    {
        foreach (var service in sp.GetServices<IHostedService>())
        {
            await service.StartAsync(CancellationToken.None);
        }
    }

    private static async Task StopAsync(ServiceProvider sp)
    {
        foreach (var service in sp.GetServices<IHostedService>().Reverse())
        {
            await service.StopAsync(CancellationToken.None);
        }
    }

    [Fact]
    public async Task EachMessageHasItsOwnServicesAndStoppingWaitsForIt()
    {
        var seen = new Seen { Slow = TimeSpan.FromMilliseconds(200) };
        using var server = FakeMessages.Offering("srq_a", "srq_b");
        await using var sp = Build(server, seen, new() { ["Clikgate:Messages:Variables:first_name"] = "The customer's first name", ["Clikgate:Messages:Concurrency"] = "4" });
        await StartAsync(sp);
        await UntilAsync(() => server.To("/start").Count == 2);
        await StopAsync(sp);
        Assert.Equal(2, server.To("/result").Count);
        Assert.Equal(["+2348000000000 Hi Ada 32", "+2348000000000 Hi Ada 32"], seen.Texts);
        Assert.Equal(4, seen.Disposed); // a scope for the values, and one for the sending, of each message (the contact needs none of it)
        var declared = server.To("/server")[0];
        Same(Json("first_name", "The customer's first name"), Vectors.List(declared, "variables").ToDictionary(v => (string)v["name"]!, v => v["description"]));
        Assert.Equal(["sms"], Vectors.Strings(declared["channels"]));
        Assert.Equal(4L, server.To("/send-requests/lease")[0]["max_requests"]);
        Assert.False(sp.GetRequiredService<ClikgateClient>().Messages.IsConnected);
    }

    [Fact]
    public async Task AddClikgateMessagesRegistersTheClientToo()
    {
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Clikgate:ApiKey"] = ApiKey, ["Clikgate:Messages:Connect"] = "false", ["Clikgate:Messages:SendTimeout"] = "00:01:30" }).Build());
        services.AddLogging();
        services.AddClikgateMessages(o => o.Variables.Add(new MessageVariable("plan")));
        await using var sp = services.BuildServiceProvider();
        Assert.Equal(TimeSpan.FromSeconds(90), sp.GetRequiredService<IOptions<ClikgateOptions>>().Value.Messages.SendTimeout);
        Assert.Equal("plan", Assert.Single(sp.GetRequiredService<IOptions<ClikgateMessagesOptions>>().Value.Variables).Name);
        await StartAsync(sp); // nothing to send with, and nothing connects
        Assert.False(sp.GetRequiredService<ClikgateClient>().Messages.IsConnected);
        await StopAsync(sp);
    }

    [Fact]
    public async Task ConnectingWithoutASenderFailsTheStart()
    {
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Clikgate:ApiKey"] = ApiKey }).Build());
        services.AddLogging();
        services.AddClikgateMessages();
        await using var sp = services.BuildServiceProvider();
        Assert.Equal("messages_no_sender", (await Assert.ThrowsAsync<ConfigurationException>(() => StartAsync(sp))).Code);
    }

    [Theory]
    [InlineData("SendTimeout", "ninety")]
    [InlineData("Concurrency", "4.5")]
    [InlineData("Concurrency", "99")]
    [InlineData("VariableStyle", "<>")]
    [InlineData("Connect", "perhaps")]
    public async Task ASettingThatCannotBeReadIsAnError(string name, string value)
    {
        using var server = FakeMessages.Of();
        await using var sp = Build(server, new Seen(), new() { ["Clikgate:Messages:" + name] = value });
        var error = await Assert.ThrowsAsync<ConfigurationException>(() => StartAsync(sp));
        Assert.Equal("invalid_option", error.Code);
    }

    private static async Task<(int Status, string Body, HttpContext Context)> CallAsync(ServiceProvider sp, string method, byte[] body, string? signature, Action<HttpContext>? more = null)
    {
        var app = new ApplicationBuilder(sp);
        app.UseRouting();
        app.UseEndpoints(e => e.MapClikgateMessages());
        var ctx = new DefaultHttpContext { RequestServices = sp };
        ctx.Request.Method = method;
        ctx.Request.Path = "/clikgate/messages";
        ctx.Request.ContentLength = body.Length;
        if (signature is not null)
        {
            ctx.Request.Headers["Clikgate-Signature"] = signature;
        }
        ctx.Request.Body = new MemoryStream(body);
        var output = new MemoryStream();
        ctx.Response.Body = output;
        more?.Invoke(ctx);
        await app.Build()(ctx);
        return (ctx.Response.StatusCode, Encoding.UTF8.GetString(output.ToArray()), ctx);
    }

    private sealed class OneWay(byte[] content) : MemoryStream(content)
    {
        public override bool CanSeek => false;
    }

    [Fact]
    public async Task TheRoute()
    {
        var seen = new Seen();
        using var server = FakeMessages.Of();
        await using var sp = Build(server, seen, new() { ["Clikgate:Messages:Connect"] = "false", ["Clikgate:Messages:WebhookSecret"] = "whsec_unit" });
        await StartAsync(sp);
        byte[] Event(string id) => Encoding.UTF8.GetBytes(Text(Wire.Event(Sms(id))));
        var body = Event("srq_a");
        var (status, text, context) = await CallAsync(sp, "POST", body, MessagesTests.Signature(body));
        Assert.Equal(200, status);
        Assert.Equal("accepted", Parse(text)["status"]);
        Assert.Equal("no-store", context.Response.Headers.CacheControl.ToString());
        Assert.StartsWith("application/json", context.Response.ContentType, StringComparison.Ordinal);
        Assert.Single(seen.Texts);

        (status, text, context) = await CallAsync(sp, "GET", [], null);
        Assert.Equal(405, status);
        Assert.Equal("POST", context.Response.Headers.Allow.ToString());
        Assert.Equal(401, (await CallAsync(sp, "POST", body, "t=1,v1=00")).Status);

        // A body that was read before: one that is buffered is read again, another one is gone
        body = Event("srq_b");
        Assert.Equal(200, (await CallAsync(sp, "POST", body, MessagesTests.Signature(body), c => c.Request.Body.Position = c.Request.Body.Length)).Status);
        body = Event("srq_c");
        (status, text, _) = await CallAsync(sp, "POST", body, MessagesTests.Signature(body), c => c.Request.Body = new OneWay([]));
        Assert.Equal(400, status);
        Assert.Contains("raw_body_required", text, StringComparison.Ordinal);

        // Without a declared length the limit holds all the same
        var large = new byte[MessagesRoute.MaxBodyBytes + 1];
        Assert.Equal(413, (await CallAsync(sp, "POST", large, MessagesTests.Signature(body), c => c.Request.ContentLength = null)).Status);

        // A caller that hangs up doesn't stop a message that is being sent
        seen.Slow = TimeSpan.FromMilliseconds(100);
        body = Event("srq_d");
        using var gone = new CancellationTokenSource();
        var call = CallAsync(sp, "POST", body, MessagesTests.Signature(body), c => c.RequestAborted = gone.Token);
        await UntilAsync(() => server.To("/srq_d/start").Count == 1);
        gone.Cancel();
        await call;
        Assert.Equal(3, seen.Texts.Count);
        await StopAsync(sp);
    }
}
#endif
