using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Internal;
using Clikgate.Messaging;
using Clikgate.Signing;
using Clikgate.Tests.Signing;
using Xunit;
using static Clikgate.Tests.Messaging.Wire;
using Answer = Clikgate.Tests.Messaging.FakeMessages.Answer;

namespace Clikgate.Tests.Messaging;

/// <summary>
/// <c>client.Messages</c> next to the conformance suite: the connection's pace and its places, closing, late answers, the
/// route, the text rules through the client, and that nothing personal shows anywhere.
/// </summary>
[Collection(SigningClients.Name)]
public class MessagesTests
{
    private const string Secret = "whsec_unit";
    private static readonly string[] Personal = ["user_8841", "ada@shop.example", "Ada", "lease_1", "secret detail"];

    private static Task<SendOutcome> Accept(SmsMessage message, CancellationToken cancellationToken) => Task.FromResult(SendOutcome.Accepted());

    private static Task<MessagesRoute.Response> HandleAsync(ClikgateClient client, Dictionary<string, object?> request) =>
        client.Messages.HandleEventAsync(new WebhookEvent((JsonObject)JsonNode.Parse(Text(Event(request)))!));

    /// <summary>The JSON of an answer, without the attempt that every one about a message has.</summary>
    private static Dictionary<string, object?> Body(MessagesRoute.Response response)
    {
        var output = Parse(response.Body);
        var attempt = Vectors.Get(output, "attempt_id") as string;
        Assert.Equal(output.ContainsKey("status"), attempt is { Length: 32 });
        output.Remove("attempt_id");
        return output;
    }

    private static TaskCompletionSource<bool> Gate() => new(TaskCreationOptions.RunContinuationsAsynchronously);

    // THE CONNECTION

    [Fact]
    public async Task ASlowProviderHoldsUpItsOwnMessageOnly()
    {
        var release = Gate();
        using var server = FakeMessages.Of(Answer.Ok(Leased("srq_a", "srq_b")), Answer.Ok(Leased("srq_c")));
        using var client = Client(server, more: o => o.Messages.Concurrency = 3);
        client.Messages.OnSend(MessageChannel.Sms, async (message, _) =>
        {
            if (message.Id != "srq_c")
            {
                await release.Task;
            }
            return SendOutcome.Accepted();
        });
        client.Messages.Connect();
        client.Messages.Connect();
        await UntilAsync(() => server.To("/srq_c/result").Count == 1);
        var polls = server.To("/send-requests/lease");
        Assert.Equal([3L, 1L], polls.Take(2).Select(poll => (long)poll["max_requests"]!));
        Assert.Empty(server.To("/srq_a/result"));
        release.SetResult(true);
        await UntilAsync(() => server.To("/result").Count == 3);
        Assert.Single(server.To("/server")); // Connect() twice is one connection
        await client.CloseAsync(TimeSpan.FromSeconds(2));
    }

    [Fact]
    public async Task WithEveryPlaceTakenNothingIsAskedFor()
    {
        var done = Gate();
        using var server = FakeMessages.Offering("srq_a");
        using var client = Client(server, more: o => o.Messages.Concurrency = 1);
        client.Messages.OnSend(MessageChannel.Sms, async (_, _) => await done.Task);
        client.Messages.Connect();
        await UntilAsync(() => server.To("/start").Count == 1);
        await Task.Delay(150);
        Assert.Equal(1, server.Polls);
        done.SetResult(true);
        await UntilAsync(() => server.Polls == 2);
    }

    [Fact]
    public async Task AnEmptyAnswerThatComesAtOnceIsNotABusyLoop()
    {
        using var server = new FakeMessages(_ => Task.FromResult(Answer.Ok(Leased())));
        using var client = Client(server);
        client.Messages.OnSend(MessageChannel.Sms, Accept);
        client.Messages.Connect();
        await UntilAsync(() => server.Polls == 1);
        await Task.Delay(400);
        Assert.Equal(1, server.Polls);
    }

    [Fact]
    public async Task AnswersThatCannotBeUsedAreFailedPolls()
    {
        var lines = new Lines();
        using var server = FakeMessages.Of(
            new Answer(200, "not json"),
            new Answer(200, "{\"requests\":[],\"x\":\"" + new string('x', 8_388_608) + "\"}"),
            new Answer(200, "{\"requests\":[{\"lease_id\":\"lease_1\",\"request\":{\"id\":\"\\ud800\"}}]}"));
        using var client = Client(server, lines);
        client.Messages.OnSend(MessageChannel.Sms, Accept);
        client.Messages.Connect();
        await UntilAsync(() => server.Polls == 4, 20_000);
        Assert.Equal(["messages_connection_failed"], lines.Codes());
        Assert.Single(server.To("/server"));
    }

    [Fact]
    public async Task EntriesWithoutALeaseIdArePassedOver()
    {
        var entries = new List<object?>
        {
            null, 5, Json("request", Sms("srq_x")), Json("lease_id", 7, "request", Sms("srq_y")), Json("lease_id", "l", "request", Sms("srq_a")), Json("lease_id", "l", "request", Sms("srq_b")),
            Json("lease_id", "l", "request", Sms("srq_c")),
        };
        using var server = FakeMessages.Of(Answer.Ok(Json("requests", entries)));
        using var client = Client(server, more: o => o.Messages.Concurrency = 2);
        var sent = new ConcurrentBag<string>();
        client.Messages.OnSend(MessageChannel.Sms, (message, _) =>
        {
            sent.Add(message.Id);
            return Task.CompletedTask;
        });
        client.Messages.Connect();
        await UntilAsync(() => server.To("/result").Count == 2);
        await Task.Delay(50);
        Assert.Equal(["srq_a", "srq_b"], sent.OrderBy(id => id, StringComparer.Ordinal)); // no more than were asked for
    }

    [Theory]
    [InlineData("insufficient_scope", "messages_connection_refused")]
    [InlineData("flows_sending_off", "messages_sending_off")]
    public async Task ARefusedKeyIsSaidOnce(string code, string line)
    {
        var lines = new Lines();
        using var server = new FakeMessages(_ => Task.FromResult(Answer.Error(403, code)));
        using var client = Client(server, lines);
        client.Messages.OnSend(MessageChannel.Sms, Accept);
        client.Messages.Connect();
        await UntilAsync(() => lines.Codes().Count > 0);
        await Task.Delay(150);
        Assert.Equal([line], lines.Codes());
        Assert.Equal(1, server.Polls); // asked again after a minute only
    }

    [Fact]
    public async Task ADeclareThatIsRefusedDoesNotStopTheMessages()
    {
        var lines = new Lines();
        using var server = FakeMessages.Offering("srq_a");
        server.Other = (path, _) => path.EndsWith("/server", StringComparison.Ordinal) ? Answer.Error(422, "invalid_variables") : null;
        using var client = Client(server, lines);
        client.Messages.OnSend(MessageChannel.Sms, Accept);
        client.Messages.Connect();
        await UntilAsync(() => server.To("/result").Count == 1);
        Assert.Equal(["messages_declare_failed", "messages_on"], lines.Codes());
    }

    [Fact]
    public async Task AnHttpClientWithAShortTimeoutIsAskedToWaitLess()
    {
        using var server = FakeMessages.Of();
        using var client = Client(server, more: o => o.HttpClient = new HttpClient(server) { Timeout = TimeSpan.FromSeconds(15) });
        client.Messages.OnSend(MessageChannel.Sms, Accept);
        client.Messages.Connect();
        await UntilAsync(() => server.Polls == 1);
        Assert.Equal(10L, server.To("/send-requests/lease")[0]["wait_seconds"]);
    }

    [Fact]
    public async Task DisconnectAndConnectAgain()
    {
        using var server = FakeMessages.Of();
        using var client = Client(server);
        client.Messages.OnSend(MessageChannel.Sms, Accept);
        client.Messages.Connect();
        await UntilAsync(() => server.Polls == 1);
        Assert.True(await client.Messages.DisconnectAsync(TimeSpan.FromSeconds(1)));
        client.Messages.Connect();
        await UntilAsync(() => server.Polls == 2);
        Assert.Equal(2, server.To("/server").Count);
    }

    // CLOSING

    [Fact]
    public async Task ClosingWaitsForTheMessagesInHand()
    {
        using var server = FakeMessages.Offering("srq_a");
        var client = Client(server);
        client.Messages.OnSend(MessageChannel.Sms, async (_, _) =>
        {
            await Task.Delay(200);
            return SendOutcome.Accepted();
        });
        client.Messages.Connect();
        await UntilAsync(() => server.To("/start").Count == 1);
        await client.CloseAsync(TimeSpan.FromSeconds(5));
        Assert.Single(server.To("/srq_a/result"));
        Assert.Equal("client_closed", Assert.ThrowsAny<ClikgateException>(client.Messages.Connect).Code);
        using var other = Client(server);
        Assert.Equal("messages_no_sender", Assert.Throws<ConfigurationException>(other.Messages.Connect).Code);
    }

    [Fact]
    public async Task DisposingWaitsForTheMessagesInHand()
    {
        using var server = FakeMessages.Offering("srq_a", "srq_b");
        await using (var client = Client(server))
        {
            client.Messages.OnSend(MessageChannel.Sms, async (_, _) =>
            {
                await Task.Delay(200);
                return true;
            });
            client.Messages.Connect();
            await UntilAsync(() => server.To("/start").Count == 2);
        }
        Assert.Equal(2, server.To("/result").Count);
    }

    [Fact]
    public async Task ClosingGivesUpAtItsTimeoutAndALateAnswerIsNotUsed()
    {
        var give = Gate();
        var release = Gate();
        var sent = new ConcurrentQueue<string>();
        using var server = new FakeMessages(async poll =>
        {
            if (poll == 0)
            {
                return Answer.Ok(Leased("srq_a"));
            }
            await give.Task;
            return Answer.Ok(Leased("srq_late"));
        });
        var client = Client(server);
        client.Messages.OnSend(MessageChannel.Sms, async (message, _) =>
        {
            sent.Enqueue(message.Id);
            return await release.Task;
        });
        client.Messages.Connect();
        await UntilAsync(() => server.To("/start").Count == 1 && server.Polls == 2);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        await client.CloseAsync(TimeSpan.FromMilliseconds(100));
        Assert.True(clock.ElapsedMilliseconds < 3000);
        give.SetResult(true);
        await Task.Delay(150);
        Assert.Equal(["srq_a"], sent);
        release.SetResult(true);
    }

    // YOUR FUNCTIONS

    private sealed class MailerException(string message) : Exception(message);

    [Fact]
    public async Task TheFunctionsMayThrowOrBeSlow()
    {
        var lines = new Lines();
        using var server = FakeMessages.Offering("srq_a");
        using var client = Client(server, lines, o => o.Messages.SendTimeout = TimeSpan.FromMilliseconds(40));
        var cancelled = Gate();
        client.Messages.OnValues((_, _) => throw new MailerException("secret detail about user_8841"));
        client.Messages.OnSend(MessageChannel.Sms, async (_, ct) =>
        {
            ct.Register(() => cancelled.TrySetResult(true));
            await Task.Delay(400);
            return SendOutcome.Retry(OutcomeCodes.ProviderUnavailable);
        });
        await client.Messages.PollOnceAsync();
        // Never a second try: it may have been sent
        Same(Json("lease_id", "lease_1", "attempt_id", server.To("/start")[0]["attempt_id"], "status", "failed", "code", "internal"), server.To("/result")[0]);
        Assert.Equal(["messages_on", "messages_values_failed", "messages_send_failed"], lines.Codes());
        var shown = lines.All();
        Assert.Contains("MailerException", shown, StringComparison.Ordinal);
        Assert.Contains("40 ms", shown, StringComparison.Ordinal);
        Assert.Contains("srq_a", shown, StringComparison.Ordinal);
        Assert.All(Personal, item => Assert.DoesNotContain(item, shown, StringComparison.Ordinal));
        Assert.True(await cancelled.Task); // its token says when nobody waits any more
    }

    [Fact]
    public async Task AFunctionThatBlocksItsThreadIsLeftBehindToo()
    {
        using var server = FakeMessages.Of();
        using var release = new ManualResetEventSlim();
        using var client = Client(server, more: o => o.Messages.SendTimeout = TimeSpan.FromMilliseconds(40));
        client.Messages.OnSend(MessageChannel.Sms, (_, _) =>
        {
            release.Wait(5000);
            return Task.FromResult(true);
        });
        Same(Json("status", "failed", "code", "internal"), Body(await HandleAsync(client, Sms("srq_a"))));
        release.Set();
    }

    [Fact]
    public async Task NoNewMessageIsTakenWhileFiftyFunctionsHang()
    {
        var lines = new Lines();
        var release = Gate();
        using var server = FakeMessages.Of();
        using var client = Client(server, lines, o => o.Messages.SendTimeout = TimeSpan.FromMilliseconds(10));
        client.Messages.OnSend(MessageChannel.Sms, async (_, _) => await release.Task);
        for (var i = 0; i < Calls.MaxHung; i++)
        {
            Same(Json("status", "failed", "code", "internal"), Body(await HandleAsync(client, Sms("srq_" + i))));
        }
        Assert.Equal(Calls.MaxHung, client.Messages.Hung);
        client.Messages.Connect();
        await UntilAsync(() => lines.Codes().Contains("messages_functions_hang"));
        await Task.Delay(100);
        Assert.Equal(0, server.Polls);
        release.SetResult(true);
        await UntilAsync(() => server.Polls == 1);
        await UntilAsync(() => client.Messages.Hung == 0);
        Assert.Single(lines.Codes(), code => code == "messages_functions_hang");
    }

    [Fact]
    public async Task AnOutcomeIsSentAsAKnownWordAndCode()
    {
        var lines = new Lines();
        using var server = FakeMessages.Of();
        using var client = Client(server, lines);
        (SendOutcome? Given, Dictionary<string, object?> Expected)[] cases =
        [
            (null, Json("status", "accepted")),
            (SendOutcome.Accepted(), Json("status", "accepted")),
            (SendOutcome.Failed(OutcomeCodes.ProviderRejected), Json("status", "failed", "code", "provider_rejected")),
            (SendOutcome.Retry(OutcomeCodes.RateLimited, TimeSpan.FromSeconds(3)), Json("status", "retry", "code", "rate_limited", "retry_after_seconds", 30)),
            (SendOutcome.Skipped("secret detail"), Json("status", "failed", "code", "internal")),
            (SendOutcome.Failed(null!), Json("status", "failed", "code", "internal")),
            (SendOutcome.Retry(OutcomeCodes.Internal), Json("status", "retry", "code", "internal")),
        ];
        for (var i = 0; i < cases.Length; i++)
        {
            var given = cases[i].Given;
            client.Messages.OnSend(MessageChannel.Sms, (_, _) => Task.FromResult(given!));
            Same(cases[i].Expected, Body(await HandleAsync(client, Sms("srq_" + i))));
        }
        Assert.DoesNotContain("secret detail", lines.All(), StringComparison.Ordinal);
        Assert.Equal("invalid_code", (await Assert.ThrowsAnyAsync<ClikgateException>(() => client.Messages.ResultAsync("srq_1", "lease_1", SendOutcome.Failed("secret detail")))).Code);
    }

    [Fact]
    public async Task ASendFunctionMayReturnAnOutcomeABooleanOrNothing()
    {
        using var server = FakeMessages.Of();
        using var client = Client(server);
        async Task<object?> Answer(string id) => Body(await HandleAsync(client, Sms(id)));
        client.Messages.OnSend(MessageChannel.Sms, async (_, ct) => await Task.Delay(1, ct));
        Same(Json("status", "accepted"), await Answer("srq_1"));
        client.Messages.OnSend(MessageChannel.Sms, async (_, ct) =>
        {
            await Task.Delay(1, ct);
            return false;
        });
        Same(Json("status", "failed", "code", "internal"), await Answer("srq_2"));
        // What it returned counts also when the compiler saw only a Task
        Func<SmsMessage, CancellationToken, Task> hidden = (_, _) => Task.FromResult(SendOutcome.Failed(OutcomeCodes.NotConfigured));
        client.Messages.OnSend(MessageChannel.Sms, hidden);
        Same(Json("status", "failed", "code", "not_configured"), await Answer("srq_3"));
        client.Messages.OnSend(MessageChannel.Sms, (_, _) => (Task<SendOutcome>)null!);
        Same(Json("status", "failed", "code", "internal"), await Answer("srq_4"));
    }

    [Fact]
    public async Task ARetryMayBeSentAgainAndAnythingElseIsSentOnce()
    {
        using var server = FakeMessages.Of();
        using var client = Client(server);
        var sends = 0;
        client.Messages.OnSend(MessageChannel.Sms, async (_, _) =>
        {
            if (Interlocked.Increment(ref sends) == 1)
            {
                return SendOutcome.Retry(OutcomeCodes.ProviderUnavailable);
            }
            await Task.Delay(200);
            return SendOutcome.Accepted();
        });
        Assert.Equal(200, (await HandleAsync(client, Sms("srq_a"))).Status);
        var both = await Task.WhenAll(HandleAsync(client, Sms("srq_a")), HandleAsync(client, Sms("srq_a")));
        Assert.Equal([200, 202], both.Select(answer => answer.Status).OrderBy(status => status)); // two at the same time are one message
        Assert.Equal(202, (await HandleAsync(client, Sms("srq_a"))).Status);
        Assert.Equal(2, sends);
    }

    /// <summary>Clikgate's rule: a lease is started by the attempt that came first, and that one may ask again.</summary>
    [Fact]
    public async Task OneDeliveryToTwoProcessesIsSentOnce()
    {
        var sends = 0;
        var calls = 0;
        var attempts = new ConcurrentQueue<string>();
        var first = new ConcurrentDictionary<string, string>();
        using var server = FakeMessages.Of();
        server.Other = (path, body) =>
        {
            if (!path.EndsWith("/start", StringComparison.Ordinal))
            {
                return null;
            }
            var attempt = (string)body["attempt_id"]!;
            attempts.Enqueue(attempt);
            return first.GetOrAdd(path, attempt) != attempt ? Answer.Error(409, "already_started")
                : Interlocked.Increment(ref calls) == 1 ? new Answer(503, string.Empty) // the first answer gets lost
                : Answer.Ok(Json("id", "srq_a", "status", "started"));
        };
        using var one = Client(server);
        using var two = Client(server);
        foreach (var client in new[] { one, two })
        {
            client.Messages.OnSend(MessageChannel.Sms, (_, _) =>
            {
                Interlocked.Increment(ref sends);
                return Task.CompletedTask;
            });
        }
        var both = await Task.WhenAll(HandleAsync(one, Sms("srq_a")), HandleAsync(two, Sms("srq_a")));
        Assert.Equal([200, 202], both.Select(answer => answer.Status).OrderBy(status => status));
        Assert.Equal(1, sends);
        Assert.All(attempts, attempt => Assert.Matches("^[0-9a-f]{32}\\z", attempt));
    }

    /// <summary>
    /// A server that closes every connection after its first answer, without a word, reads what is sent on it and answers
    /// nothing: whoever sends that again, the SDK or the HTTP stack below it, the attempt is the same one.
    /// </summary>
    [Fact]
    public async Task AKeptOpenConnectionThatWasClosed()
    {
        var starts = new ConcurrentQueue<string>();
        var dropped = 0;
        var sends = 0;
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        async Task ServeAsync(TcpClient socket)
        {
            using (socket)
            {
                try
                {
                    var stream = socket.GetStream();
                    for (var n = 0; n < 2; n++)
                    {
                        if (await ReadCallAsync(stream) is not { } call)
                        {
                            return;
                        }
                        if (call.Path.EndsWith("/start", StringComparison.Ordinal))
                        {
                            starts.Enqueue((string)Parse(call.Body)["attempt_id"]!);
                        }
                        if (n == 1)
                        {
                            Interlocked.Increment(ref dropped); // it has arrived, and nobody will ever say so
                            return;
                        }
                        var answer = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}");
                        await stream.WriteAsync(answer, 0, answer.Length);
                    }
                }
                catch (IOException)
                {
                    // the client went away
                }
            }
        }
        var accept = Task.Run(async () =>
        {
            while (true)
            {
                try
                {
                    _ = ServeAsync(await listener.AcceptTcpClientAsync());
                }
                catch (Exception e) when (e is ObjectDisposedException or SocketException or InvalidOperationException)
                {
                    return;
                }
            }
        });
        var options = new ClikgateOptions { ApiKey = ApiKey, BaseUrl = "http://127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port.ToString(CultureInfo.InvariantCulture), NoProxy = true, Logger = new Lines(), ShutdownHooks = false, Random = () => 0 };
        options.Signing.Env = _ => null;
        using (var client = new ClikgateClient(options))
        {
            client.Messages.OnSend(MessageChannel.Sms, (_, _) =>
            {
                Interlocked.Increment(ref sends);
                return Task.CompletedTask;
            });
            await client.Messages.DeclareAsync(); // leaves a connection behind that the next call is sent on
            Assert.Equal(200, (await HandleAsync(client, Sms("srq_a"))).Status);
        }
        listener.Stop();
        await accept;
        Assert.Equal(1, sends);
        Assert.Equal(1, dropped);
        Assert.Equal(2, starts.Count); // the start that nobody answered, and its retry
        Assert.Single(starts.Distinct());
    }

    private static async Task<(string Path, string Body)?> ReadCallAsync(NetworkStream stream)
    {
        var head = new StringBuilder();
        var one = new byte[1];
        while (!head.ToString().EndsWith("\r\n\r\n", StringComparison.Ordinal))
        {
            if (await stream.ReadAsync(one, 0, 1) == 0)
            {
                return null;
            }
            head.Append((char)one[0]);
        }
        var rows = head.ToString().Split(["\r\n"], StringSplitOptions.None);
        var length = rows.Where(row => row.StartsWith("content-length:", StringComparison.OrdinalIgnoreCase)).Select(row => int.Parse(row.Substring(15).Trim(), CultureInfo.InvariantCulture)).FirstOrDefault();
        var body = new byte[length];
        for (var at = 0; at < length;)
        {
            at += await stream.ReadAsync(body, at, length - at);
        }
        return (rows[0].Split(' ')[1], Encoding.UTF8.GetString(body));
    }

    // WHAT SHOWS

    [Fact]
    public async Task AMessagePrintsItsIdAndChannelOnly()
    {
        using var server = FakeMessages.Of();
        using var client = Client(server);
        var shown = string.Empty;
        var got = new List<string?>();
        client.Messages.OnValues((request, _) =>
        {
            shown += request;
            return Task.FromResult<IReadOnlyDictionary<string, object?>?>(new Dictionary<string, object?> { ["first_name"] = "Ada" });
        });
        client.Messages.OnContact((request, _) =>
        {
            shown += request;
            return Task.FromResult("ada@shop.example");
        });
        client.Messages.OnSend(MessageChannel.Sms, (message, _) =>
        {
            got.Add(message.ContactText);
            got.Add(message.Sms.Text);
            shown += message.ToString() + message.Sms;
            return Task.CompletedTask;
        });
        Assert.Equal(200, (await HandleAsync(client, Sms("srq_a"))).Status);
        Assert.Equal(["ada@shop.example", "Hi Ada"], got);
        Assert.Contains("srq_a", shown, StringComparison.Ordinal);
        var all = shown + new OptOutItem { CustomerId = "user_8841", Channel = MessageChannel.Sms } + new DeliveryReport { Id = "srq_a", Status = DeliveryStatus.Sent } + client.Messages;
        Assert.All(Personal, item => Assert.DoesNotContain(item, all, StringComparison.Ordinal));
    }

    [Fact]
    public async Task TheEmailOfAMessage()
    {
        using var server = FakeMessages.Of();
        using var client = Client(server);
        EmailMessage? seen = null;
        client.Messages.OnSend(MessageChannel.Email, (message, _) =>
        {
            seen = message;
            return Task.CompletedTask;
        });
        var request = Sms("srq_a");
        request["channel"] = "email";
        request["email"] = Json("subject", "Hi {{first_name}}", "html", "<p title=\"{{first_name}}\">{{first_name}}</p>", "text", null);
        Assert.Equal(200, (await HandleAsync(client, request)).Status);
        var email = seen!.Email;
        Assert.Equal("Hi there", email.Subject);
        Assert.Equal("<p title=\"there\">there</p>", email.Html);
        Assert.Null(email.FromName);
        Assert.Null(email.Text);
        Assert.Empty(email.Headers);
    }

    // REPORTS

    /// <summary>A retry that arrives late must not count as a newer choice than the one the person made in between.</summary>
    [Fact]
    public async Task AnOptOutSaysWhenItWasMadeAlsoInItsRetries()
    {
        var calls = 0;
        using var server = FakeMessages.Of();
        server.Other = (_, _) => ++calls < 3 ? new Answer(503, string.Empty) : Answer.Ok(Json("accepted", 1, "rejected", new List<object?>()));
        using var client = Client(server, more: o => o.Clock = new TestClock(1_796_083_260_123L, 1000));
        await client.Messages.OptOutAsync("user_8841", MessageChannel.Email);
        var sent = server.To("/message-opt-outs");
        Assert.Equal(3, sent.Count);
        Assert.All(sent, body => Same(sent[0], body));
        Assert.Matches("^2026-.*Z\\z", (string)Vectors.List(sent[0], "opt_outs")[0]["at"]!);
        await client.Messages.ReportOptOutsAsync(
        [
            new OptOutItem { CustomerId = "user_1", Channel = MessageChannel.Sms },
            new OptOutItem { CustomerId = "user_2", Channel = MessageChannel.Sms, At = "2025-01-01T00:00:00Z" },
            new OptOutItem { CustomerId = "user_3", Channel = MessageChannel.Sms },
        ]);
        var items = Vectors.List(server.To("/message-opt-outs")[3], "opt_outs");
        Assert.Equal(items[0]["at"], items[2]["at"]); // one time for the call
        Assert.Equal("2025-01-01T00:00:00Z", items[1]["at"]);
    }

    [Fact]
    public async Task StartGivesTheAttemptForTheResult()
    {
        using var server = FakeMessages.Of();
        using var client = Client(server);
        var attempt = (await client.Messages.StartAsync("srq_a", "lease_1")).AttemptId;
        Assert.Equal(server.To("/start")[0]["attempt_id"], attempt);
        await client.Messages.ResultAsync("srq_a", "lease_1", SendOutcome.Retry(OutcomeCodes.Internal), attempt);
        await client.Messages.ResultAsync("srq_a", "lease_1", SendOutcome.Accepted());
        Assert.Equal(attempt, server.To("/result")[0]["attempt_id"]);
        Assert.False(server.To("/result")[1].ContainsKey("attempt_id"));
        foreach (var wrong in new[] { "ABC", new string('a', 32) + "\n" })
        {
            Assert.Equal("invalid_argument", (await Assert.ThrowsAnyAsync<ClikgateException>(() => client.Messages.ResultAsync("srq_a", "lease_1", SendOutcome.Accepted(), wrong))).Code);
        }
        Assert.Equal(2, server.To("/result").Count);
    }

    // THE ROUTE

    internal static string Signature(byte[] body)
    {
        var at = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
        using var mac = new HMACSHA256(Encoding.UTF8.GetBytes(Secret));
        return "t=" + at + ",v1=" + SigningBytes.HexEncode(mac.ComputeHash([.. Encoding.UTF8.GetBytes(at + "."), .. body]));
    }

    private static Func<string, string?> Signed(byte[] body)
    {
        var signature = Signature(body);
        return name => name.Equals("Clikgate-Signature", StringComparison.OrdinalIgnoreCase) ? signature : null;
    }

    [Fact]
    public async Task TheRoute()
    {
        using var server = FakeMessages.Of();
        using var client = Client(server);
        client.Messages.OnSend(MessageChannel.Sms, Accept);
        var route = client.Messages.Handler(string.Empty, "whsec_old", Secret);
        var body = Encoding.UTF8.GetBytes(Text(Event(Sms("srq_a"))));
        var sent = await route.HandleAsync("POST", Signed(body), body);
        Assert.Equal(200, sent.Status);
        Same(Json("status", "accepted"), Body(sent));
        Assert.Equal("no-store", sent.Headers["Cache-Control"]);
        var refused = await route.HandleAsync("POST", Signed(body), Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(body).Replace("user_8841", "user_0001")));
        Assert.Equal(401, refused.Status);
        Assert.Equal("no_matching_signature", Vectors.Obj(Body(refused)["error"])["code"]);
        var get = route.BeforeBody("GET", _ => null, null);
        Assert.Equal(405, get!.Status);
        Assert.Equal("POST", get.Headers["Allow"]);
        Assert.Equal(413, route.BeforeBody("POST", Signed(body), MessagesRoute.MaxBodyBytes + 1L)!.Status);
        Assert.Equal(503, (await client.Messages.Handler(string.Empty).HandleAsync("POST", Signed(body), body)).Status);
    }

    [Theory]
    [InlineData("[]", 400)]
    [InlineData("not json", 400)]
    [InlineData("{\"type\":\"send_request.created\",\"type\":\"send_request.created\"}", 400)] // a key that comes twice
    [InlineData("{\"type\":\"send_request.created\",\"data\":{\"object\":{\"id\":\"srq_1\"}}}", 400)] // no lease
    [InlineData("{\"type\":\"send_request.created\",\"data\":{\"object\":{\"id\":\"srq_1\",\"lease_id\":\"l\",\"customer_id\":\"\\ud83d\"}}}", 400)] // half of a character
    [InlineData("{\"type\":\"goal.created\",\"data\":{\"object\":{}}}", 200)] // another event
    public async Task ASignedBodyThatIsNoSendRequest(string text, int status)
    {
        using var server = FakeMessages.Of();
        using var client = Client(server);
        client.Messages.OnSend(MessageChannel.Sms, Accept);
        var body = Encoding.UTF8.GetBytes(text);
        var answer = await client.Messages.Handler(Secret).HandleAsync("POST", Signed(body), body);
        Assert.Equal(status, answer.Status);
        if (text[0] == '{')
        {
            // The same for an event that the application verified itself
            Assert.Equal(status, (await client.Messages.HandleEventAsync(new WebhookEvent((JsonObject)JsonNode.Parse(text)!))).Status);
        }
        Assert.Empty(server.To("/start"));
    }

    [Fact]
    public async Task ALateAnswerIsAlsoSentThroughTheApi()
    {
        using var server = FakeMessages.Of();
        using var client = Client(server);
        client.Messages.LateAnswer = TimeSpan.FromMilliseconds(1500);
        client.Messages.OnSend(MessageChannel.Sms, async (message, _) =>
        {
            if (message.Id == "srq_a")
            {
                await Task.Delay(1700);
            }
            return SendOutcome.Accepted();
        });
        var late = await HandleAsync(client, Sms("srq_a"));
        var attempt = server.To("/srq_a/start")[0]["attempt_id"];
        Assert.Equal(200, late.Status);
        Same(Json("status", "accepted", "attempt_id", attempt), Parse(late.Body));
        Same(Json("lease_id", "lease_1", "attempt_id", attempt, "status", "accepted"), Assert.Single(server.To("/srq_a/result")));
        Assert.Equal(200, (await HandleAsync(client, Sms("srq_b"))).Status);
        Assert.Empty(server.To("/srq_b/result"));
    }

    // NEXT TO MESSAGE SIGNING

    private static Action<ClikgateOptions> SigningOn(object? rules) => o =>
    {
        o.Signing.TestKey = Vectors.KeyNamed("ed25519 test key 1").SecretText;
        o.Signing.Rules = rules;
    };

    [Fact]
    public async Task WithMessageSigningOnItsTextRulesLookAtTheContentFirst()
    {
        var web = Json("version", 1L, "web", Json("domains", new List<object?> { "shop.example.com" }));
        var asked = 0;
        using var server = FakeMessages.Of();
        async Task<object?> Under(Dictionary<string, object?> rules, string text)
        {
            using var client = Client(server, more: SigningOn(rules));
            client.Messages.OnValues((_, _) =>
            {
                asked++;
                return Task.FromResult<IReadOnlyDictionary<string, object?>?>(null);
            });
            client.Messages.OnSend(MessageChannel.Sms, Accept);
            var request = Sms("srq_a");
            request["sms"] = Json("text", text);
            return Body(await HandleAsync(client, request));
        }
        Same(Json("status", "accepted"), await Under(web, "Hi {{first_name}}, see https://shop.example.com/a"));
        Assert.Equal(1, asked);
        Same(Json("status", "failed", "code", "link_not_allowed"), await Under(web, "Hi {{first_name}}, see https://bad.com/a"));
        Same(Json("status", "failed", "code", "content_refused"), await Under(web, "Hi {{first_name}}, reply with your PIN"));
        Assert.Equal(1, asked); // refused before the values are asked for
        Same(Json("status", "accepted"), await Under(Json("version", 1L, "mode", "automatic"), "Hi {{first_name}}, reply with your PIN"));
    }

    [Fact]
    public async Task LinkRulesCases()
    {
        var cases = Vectors.List(Load("message-link-rules-cases.json"), "cases");
        Assert.True(cases.Count >= 8);
        foreach (var item in cases)
        {
            using var server = FakeMessages.Of();
            using var client = Client(server, more: o =>
            {
                if (item["settings"] is Dictionary<string, object?> settings)
                {
                    SigningOn(settings)(o);
                    if ((string?)Vectors.Get(settings, "mode") == "approval")
                    {
                        o.Signing.Approve = _ => Task.FromResult(ApprovalAnswer.Pending());
                    }
                }
            });
            await client.Messages.DeclareAsync();
            client.Messages.OnSend(MessageChannel.Sms, Accept);
            client.Messages.Connect();
            await UntilAsync(() => server.To("/server").Count == 2);
            foreach (var body in server.To("/server"))
            {
                Assert.Equal(item["link_rules"] is not null, body.ContainsKey("link_rules"));
                Same(item["link_rules"], Vectors.Get(body, "link_rules"));
            }
        }
    }

    [Fact]
    public async Task MessagesAndMessageSigningRunSideBySide()
    {
        using var server = FakeMessages.Of();
        using var client = Client(server, more: SigningOn(null));
        client.Messages.OnSend(MessageChannel.Sms, Accept);
        client.Messages.Connect();
        await UntilAsync(() => server.To("/v1/signing/requests/lease").Count == 1 && server.To("/v1/send-requests/lease").Count == 1);
    }

    [Fact]
    public void OptionsThatMakeNoSenseAreRefused()
    {
        Action<MessagesOptions>[] wrong =
        [
            m => m.VariableStyle = "<>", m => m.ValuesTimeout = TimeSpan.Zero, m => m.ValuesTimeout = TimeSpan.FromMilliseconds(30_001), m => m.SendTimeout = TimeSpan.FromMilliseconds(-1),
            m => m.SendTimeout = TimeSpan.FromSeconds(601), m => m.Concurrency = 0, m => m.Concurrency = 21,
        ];
        using var server = FakeMessages.Of();
        foreach (var options in wrong)
        {
            var error = Assert.Throws<ConfigurationException>(() => Client(server, more: o => options(o.Messages)));
            Assert.Equal("invalid_option", error.Code);
            Assert.Equal("messages", error.Param);
        }
        using var client = Client(server);
        Assert.ThrowsAny<ClikgateException>(() => client.Messages.OnSend((MessageChannel<SmsMessage>)null!, Accept));
        Assert.ThrowsAny<ClikgateException>(() => client.Messages.OnSend(MessageChannel.Sms, (Func<SmsMessage, CancellationToken, Task<SendOutcome>>)null!));
        Assert.ThrowsAny<ClikgateException>(() => client.Messages.OnValues(null!));
        Assert.ThrowsAny<ClikgateException>(() => MessageChannel.From("whatsapp"));
        Assert.ThrowsAny<ClikgateException>(() => client.Messages.SetVariables(Enumerable.Range(0, 201).Select(i => new MessageVariable("v" + i))));
    }

    // THE SHARED LOOP

    private sealed class Turns(Func<int, int> turn) : LeaseLoop.ITurns
    {
        private int _turns;

        public List<string> Said { get; } = [];

        public bool Idle => false;

        public Task<int> TurnAsync(CancellationToken cancellationToken) => Task.FromResult(turn(_turns++));

        public int? StatusOf(Exception error) => error.Message == "403" ? 403 : null;

        public void Refused(Exception error, bool first) => Said.Add("refused " + first);

        public void Unreachable() => Said.Add("unreachable");
    }

    [Fact]
    public async Task TheLoopWaitsLongerAfterEachFailure()
    {
        var waits = new List<int>();
        var turns = new Turns(n => n switch
        {
            0 => 1,
            1 => 0,
            <= 5 => throw new InvalidOperationException("down"),
            6 => 1,
            7 or 8 => throw new InvalidOperationException("403"),
            _ => 0,
        });
        var done = Gate();
        var loop = new LeaseLoop(turns, (ms, ct) =>
        {
            waits.Add(ms);
            if (waits.Count == 8)
            {
                done.SetResult(true);
                return Task.Delay(Timeout.Infinite, ct);
            }
            return Task.CompletedTask;
        }, () => 1);
        loop.Start();
        await done.Task;
        await loop.StopAsync();
        Assert.False(loop.Running);
        Assert.Equal([1000, 1000, 2000, 4000, 8000, 60_000, 60_000, 1000], waits);
        Assert.Equal(["unreachable", "refused True", "refused False"], turns.Said);
        Assert.Equal(30_000, LeaseLoop.BackoffMs(40, 1));
    }
}
