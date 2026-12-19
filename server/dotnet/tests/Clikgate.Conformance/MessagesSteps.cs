using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Messaging;

namespace Clikgate.Conformance;

/// <summary>The <c>messages.*</c> calls of the runner.</summary>
internal static class MessagesSteps
{
    private static object? Get(Dictionary<string, object?> map, string key) => map.TryGetValue(key, out var value) ? value : null;

    private static string? Str(Dictionary<string, object?> map, string key) => Get(map, key) as string;

    private static Dictionary<string, object?> Map(object? value) => value as Dictionary<string, object?> ?? [];

    private static List<object?> List(object? value) => value as List<object?> ?? [];

    public static MessagesOptions Options(JsonObject? given)
    {
        var options = new MessagesOptions();
        if (given?["variable_style"] is { } style)
        {
            options.VariableStyle = style.GetValue<string>();
        }
        if (given?["values_timeout_ms"] is { } timeout)
        {
            options.ValuesTimeout = TimeSpan.FromMilliseconds(timeout.GetValue<double>());
        }
        return options;
    }

    private static FillVariable Variable(Dictionary<string, object?> v) => new(Str(v, "name")!)
    {
        IsLink = Str(v, "kind") == "link",
        Fallback = Str(v, "fallback"),
        FromClikgate = Str(v, "source") == "clikgate",
        Value = Filler.Plain(Get(v, "value")),
    };

    public static string Fill(Messages messages, Dictionary<string, object?> a)
    {
        var format = Str(a, "format") switch { "html" => FillFormat.Html, "text" => FillFormat.Text, "line" => FillFormat.Line, _ => default };
        var options = new FillOptions { Variables = a.ContainsKey("variables") ? List(a["variables"]).Select(v => Variable(Map(v))).ToList() : null, Style = Str(a, "style") };
        return messages.Fill(Str(a, "content")!, Map(Get(a, "values")), format, options);
    }

    private static SendOutcome Outcome(Dictionary<string, object?> o) => Str(o, "status") switch
    {
        "accepted" => SendOutcome.Accepted(),
        "skipped" => SendOutcome.Skipped(Str(o, "code")!),
        "failed" => SendOutcome.Failed(Str(o, "code")!),
        "retry" => SendOutcome.Retry(Str(o, "code")!, Get(o, "retry_after_seconds") is { } s ? TimeSpan.FromSeconds(Convert.ToDouble(s, CultureInfo.InvariantCulture)) : null),
        _ => throw new InvalidOperationException("runner: unknown status"),
    };

    private static async Task<object?> ActAsync(object? behaviour, CancellationToken ct)
    {
        var b = Map(behaviour);
        if (Get(b, "delay_ms") is long ms)
        {
            await Task.Delay((int)ms, ct).ConfigureAwait(false);
        }
        if (Str(b, "throw") is { } message)
        {
            throw new InvalidOperationException(message);
        }
        return Get(b, "outcome") is { } outcome ? Outcome(Map(outcome)) : Get(b, "return");
    }

    private static Dictionary<string, object?> Wire(Message m) => new()
    {
        ["id"] = m.Id,
        ["channel"] = m.Channel.Value,
        ["customer_id"] = m.CustomerId,
        ["livemode"] = m.Livemode,
        ["flow_id"] = m.FlowId,
        ["step_id"] = m.StepId,
        ["purpose"] = m.Purpose,
        ["expires_at"] = m.ExpiresAt,
        ["contact"] = m.Contact,
        [m.Channel.Value] = m.ContentMap(),
    };

    /// <summary>Registers the application a <c>messages.poll</c> or <c>messages.webhook</c> step describes, and notes what it gets.</summary>
    private static Dictionary<string, object?> Application(Messages messages, Dictionary<string, object?> a)
    {
        var sent = new List<object?>();
        var calls = new List<object?>();
        if (a.TryGetValue("values", out var values))
        {
            messages.OnValues(async (request, ct) =>
            {
                lock (calls)
                {
                    calls.Add(new Dictionary<string, object?> { ["customer_id"] = request.CustomerId, ["needed"] = request.Needed.Select(n => (object?)n).ToList(), ["channel"] = request.Channel.Value });
                }
                return Map(await ActAsync(values, ct).ConfigureAwait(false));
            });
        }
        if (a.TryGetValue("contact", out var contact))
        {
            messages.OnContact((_, ct) => ActAsync(contact, ct));
        }
        async Task<SendOutcome> Send(Message message, CancellationToken ct)
        {
            lock (sent)
            {
                sent.Add(Wire(message));
            }
            return (SendOutcome)(await ActAsync(Get(a, "send"), ct).ConfigureAwait(false))!;
        }
        foreach (var channel in List(Get(a, "channels")))
        {
            switch (MessageChannel.From(channel as string))
            {
                case MessageChannel<EmailMessage> email:
                    messages.OnSend(email, Send);
                    break;
                case MessageChannel<SmsMessage> sms:
                    messages.OnSend(sms, Send);
                    break;
                case MessageChannel<PushMessage> push:
                    messages.OnSend(push, Send);
                    break;
            }
        }
        return new() { ["sent"] = sent, ["values_calls"] = calls };
    }

    private static async Task<object?> WebhookAsync(Messages messages, Dictionary<string, object?> a)
    {
        var output = Application(messages, a);
        var headers = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);
        foreach (var header in Map(Get(a, "headers")))
        {
            headers[header.Key] = header.Value as string;
        }
        var secrets = Get(a, "secret") is List<object?> several ? several.Cast<string>().ToArray() : [Str(a, "secret") ?? string.Empty];
        var raw = Get(a, "raw_body");
        var body = raw as byte[] ?? Encoding.UTF8.GetBytes(raw as string ?? string.Empty);
        var answer = await messages.Handler(secrets).HandleAsync(Str(a, "method") ?? "POST", name => headers.TryGetValue(name, out var value) ? value : null, body).ConfigureAwait(false);
        output["status"] = answer.Status;
        output["body"] = answer.Body.Length == 0 ? null : JsonNode.Parse(answer.Body);
        return output;
    }

    private static DateTimeOffset? At(Dictionary<string, object?> a) => Get(a, "at") switch
    {
        null => null,
        DateTimeOffset at => at,
        var text => DateTimeOffset.Parse((string)text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal),
    };

    public static async Task<object?> StepAsync(ClikgateClient client, string call, Dictionary<string, object?> a, RequestOptions? ro)
    {
        var messages = client.Messages;
        switch (call)
        {
            case "messages.fill":
                return new Dictionary<string, object?> { ["value"] = Fill(messages, a) };
            case "messages.set_variables":
                messages.SetVariables(List(Get(a, "variables")).Select(Map).Select(v => new MessageVariable(Str(v, "name")!, Str(v, "description"))));
                return null;
            case "messages.declare":
                return await messages.DeclareAsync(ro).ConfigureAwait(false);
            case "messages.opt_out":
                await messages.OptOutAsync(Str(a, "customer_id")!, MessageChannel.From(Str(a, "channel")), At(a), ro).ConfigureAwait(false);
                return null;
            case "messages.opt_in":
                await messages.OptInAsync(Str(a, "customer_id")!, MessageChannel.From(Str(a, "channel")), At(a), ro).ConfigureAwait(false);
                return null;
            case "messages.report_opt_outs":
                return await messages.ReportOptOutsAsync(
                    List(Get(a, "opt_outs")).Select(Map).Select(o => new OptOutItem { CustomerId = Str(o, "customer_id"), Channel = MessageChannel.Find(Get(o, "channel")), OptedOut = Get(o, "opted_out") as bool? ?? true, At = Get(o, "at") }), ro).ConfigureAwait(false);
            case "messages.get_opt_outs":
                return await messages.GetOptOutsAsync(Str(a, "customer_id")!, ro).ConfigureAwait(false);
            case "messages.report_delivery":
                return await messages.ReportDeliveryAsync(List(Get(a, "reports")).Select(Map).Select(r => new DeliveryReport { Id = Str(r, "id"), Status = Str(r, "status"), At = Get(r, "at") }), ro).ConfigureAwait(false);
            case "messages.start":
                return await messages.StartAsync(Str(a, "id")!, Str(a, "lease_id")!, Str(a, "attempt_id"), ro).ConfigureAwait(false);
            case "messages.result":
                return await messages.ResultAsync(Str(a, "id")!, Str(a, "lease_id")!, Outcome(Get(a, "outcome") is { } outcome ? Map(outcome) : a), Str(a, "attempt_id"), ro).ConfigureAwait(false);
            case "messages.poll":
                {
                    var application = Application(messages, a);
                    await messages.PollOnceAsync().ConfigureAwait(false);
                    return application;
                }
            case "messages.webhook":
                return await WebhookAsync(messages, a).ConfigureAwait(false);
            default:
                throw new InvalidOperationException("runner: unknown call " + call);
        }
    }
}
