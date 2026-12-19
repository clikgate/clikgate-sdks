using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Messaging;
using Clikgate.Signing;
using Clikgate.Tests.Signing;
using Xunit;

namespace Clikgate.Tests.Messaging;

/// <summary>What the tests of this folder share: JSON, the vectors, a logger that keeps its lines, and send requests.</summary>
internal static class Wire
{
    public const string ApiKey = "cg_test_messagesunit00";

    public static Dictionary<string, object?> Json(params object?[] pairs)
    {
        var output = new Dictionary<string, object?>(StringComparer.Ordinal);
        for (var i = 0; i + 1 < pairs.Length; i += 2)
        {
            output[(string)pairs[i]!] = pairs[i + 1];
        }
        return output;
    }

    public static string Text(object? value) => JsonSerializer.Serialize(value);

    public static Dictionary<string, object?> Parse(string text) => (Dictionary<string, object?>)SigningJson.Parse(Encoding.UTF8.GetBytes(text))!;

    public static Dictionary<string, object?> Load(string name) => (Dictionary<string, object?>)SigningJson.Parse(File.ReadAllText(Path.Combine(Vectors.Dir, "..", name)), true)!;

    public static Dictionary<string, object?> FirstName() => Json("name", "first_name", "source", "server", "kind", "text", "fallback", "there");

    public static Dictionary<string, object?> Sms(string id) => Json(
        "object", "send_request", "id", id, "protocol", 1L, "livemode", false, "channel", "sms", "customer_id", "user_8841", "flow_id", "flw_1", "step_id", "stp_1", "purpose", "service",
        "created_at", "2026-10-26T11:59:00Z", "expires_at", "2099-01-01T00:00:00Z", "variable_style", "{{ }}", "variables", new List<object?> { FirstName() }, "sms", Json("text", "Hi {{first_name}}"));

    public static Dictionary<string, object?> Leased(params string[] ids) =>
        Json("requests", ids.Select((id, i) => (object?)Json("lease_id", "lease_" + (i + 1), "lease_seconds", 60, "request", Sms(id))).ToList());

    public static Dictionary<string, object?> Event(Dictionary<string, object?> request) =>
        Json("id", "evt_1", "object", "event", "type", "send_request.created", "livemode", false, "data", Json("object", new Dictionary<string, object?>(request, StringComparer.Ordinal) { ["lease_id"] = "lease_1" }));

    public static async Task UntilAsync(Func<bool> what, int millis = 10_000)
    {
        var end = DateTime.UtcNow.AddMilliseconds(millis);
        while (!what())
        {
            Assert.True(DateTime.UtcNow < end, "not in time");
            await Task.Delay(5);
        }
    }

    /// <summary>Deep equality, with both sides shown when they differ.</summary>
    public static void Same(object? expected, object? actual) => Assert.True(Vectors.Same(Round(expected), Round(actual)), "expected " + Text(expected) + " but got " + Text(actual));

    private static object? Round(object? value) => SigningJson.Parse(Encoding.UTF8.GetBytes(Text(value)));

    public static ClikgateClient Client(FakeMessages server, Lines? lines = null, Action<ClikgateOptions>? more = null)
    {
        var options = new ClikgateOptions { ApiKey = ApiKey, BaseUrl = "https://clikgate.test", HttpClient = new HttpClient(server) { Timeout = Timeout.InfiniteTimeSpan }, Logger = lines ?? new Lines(), ShutdownHooks = false, Random = () => 0 };
        options.Signing.Env = _ => null;
        more?.Invoke(options);
        return new ClikgateClient(options);
    }
}

/// <summary>Keeps every line.</summary>
internal sealed class Lines : IClikgateLogger
{
    private readonly List<(ClikgateLogLevel Level, string Code, string Message)> _lines = [];

    public void Log(ClikgateLogLevel level, string code, string message)
    {
        lock (_lines)
        {
            _lines.Add((level, code, message));
        }
    }

    public List<string> Codes()
    {
        lock (_lines)
        {
            return _lines.Where(line => line.Code.StartsWith("messages_", StringComparison.Ordinal)).Select(line => line.Code).ToList();
        }
    }

    public string All()
    {
        lock (_lines)
        {
            return string.Join("\n", _lines.Select(line => line.Level + " " + line.Code + " " + line.Message));
        }
    }
}

/// <summary>A stand-in for Clikgate's side of the messages connection. The test says what each poll is answered.</summary>
internal sealed class FakeMessages(Func<int, Task<FakeMessages.Answer>> lease) : HttpMessageHandler
{
    /// <summary>An answer; a null body holds the call open until the client gives up.</summary>
    public sealed record Answer(int Status, string? Body)
    {
        public static readonly Answer Never = new(0, null);

        public static Answer Ok(object body) => new(200, Wire.Text(body));

        public static Answer Error(int status, string code) => new(status, Wire.Text(Wire.Json("error", Wire.Json("type", "x", "code", code, "message", "No."))));
    }

    private readonly List<(string Path, Dictionary<string, object?> Body)> _calls = [];
    private int _polls;

    /// <summary>Answers a call that isn't a poll; null for the usual answer.</summary>
    public Func<string, Dictionary<string, object?>, Answer?> Other { get; set; } = (_, _) => null;

    public int Polls => Volatile.Read(ref _polls);

    /// <summary>The first polls get these answers, the next ones none.</summary>
    public static FakeMessages Of(params Answer[] answers) => new(poll => Task.FromResult(poll < answers.Length ? answers[poll] : Answer.Never));

    public static FakeMessages Offering(params string[] ids) => Of(Answer.Ok(Wire.Leased(ids)));

    public List<Dictionary<string, object?>> To(string end)
    {
        lock (_calls)
        {
            return _calls.Where(call => call.Path.EndsWith(end, StringComparison.Ordinal)).Select(call => call.Body).ToList();
        }
    }

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var path = request.RequestUri!.AbsolutePath;
        var raw = request.Content is null ? [] : await request.Content.ReadAsByteArrayAsync();
        var body = raw.Length == 0 ? [] : (Dictionary<string, object?>)SigningJson.Parse(raw)!;
        lock (_calls)
        {
            _calls.Add((path, body));
        }
        var answer = path.EndsWith("/send-requests/lease", StringComparison.Ordinal) ? await lease(Interlocked.Increment(ref _polls) - 1)
            : Other(path, body)
            ?? (path.EndsWith("/lease", StringComparison.Ordinal) ? Answer.Never // the connection of message signing
            : path.EndsWith("/server", StringComparison.Ordinal) ? Answer.Ok(Wire.Json("object", "send_server", "variable_style", "{{ }}", "variables", Wire.Json("accepted", 0, "refused", new List<object?>())))
            : Answer.Ok(Wire.Json("id", "srq", "status", "ok")));
        if (answer.Body is null)
        {
            await Task.Delay(Timeout.Infinite, cancellationToken);
        }
        return new HttpResponseMessage((HttpStatusCode)answer.Status) { Content = new StringContent(answer.Body!, Encoding.UTF8, "application/json") };
    }
}

/// <summary>A clock the test moves; its waits take no time.</summary>
internal sealed class TestClock(long now, long step = 0) : IClikgateClock
{
    private long _now = now;

    public long NowMilliseconds() => Interlocked.Add(ref _now, step);

    public void Move(long millis) => Interlocked.Add(ref _now, millis);

    public Task DelayAsync(TimeSpan delay, CancellationToken cancellationToken) => Task.CompletedTask;
}
