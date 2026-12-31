using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;
using Clikgate.Signing;

namespace Clikgate.Messaging;

/// <summary>A send request of this protocol, as read, and the message a send function gets out of it.</summary>
internal sealed class SendRequest
{
    private static readonly Regex Time = new("^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})(?:\\.([0-9]+))?(?:Z|([+-])([0-9]{2}):([0-9]{2}))\\z", RegexOptions.CultureInvariant);

    /// <summary>The content fields of each channel; true for one that must be a text.</summary>
    private static readonly Dictionary<string, (string Name, bool Required)[]> Fields = new(StringComparer.Ordinal)
    {
        ["email"] = [("subject", true), ("from_name", false), ("html", false), ("text", false), ("provider_template_id", false)],
        ["sms"] = [("text", true)],
        ["push"] = [("app_id", false), ("title", true), ("body", true), ("image_url", false), ("deep_link", false)],
    };

    private readonly Dictionary<string, string?> _content;

    /// <summary>A push's <c>rich</c> as it was sent; null without one.</summary>
    private readonly object? _rich;

    private SendRequest(string id, MessageChannel channel, Regex pattern, Dictionary<string, object?> given, long expires, List<FillVariable> variables, Dictionary<string, string?> content, object? rich)
    {
        _rich = rich;
        Id = id;
        Channel = channel;
        Pattern = pattern;
        CustomerId = (string)given["customer_id"]!;
        Livemode = (bool)given["livemode"]!;
        ExpiresAt = (string)given["expires_at"]!;
        FlowId = Get(given, "flow_id") as string;
        StepId = Get(given, "step_id") as string;
        Purpose = Get(given, "purpose") as string;
        ExpiresMilliseconds = expires;
        Variables = variables;
        _content = content;
    }

    public string Id { get; }

    public MessageChannel Channel { get; }

    /// <summary>What finds the variables in this content.</summary>
    public Regex Pattern { get; }

    public string CustomerId { get; }

    public bool Livemode { get; }

    public string? FlowId { get; }

    public string? StepId { get; }

    public string? Purpose { get; }

    public string ExpiresAt { get; }

    public long ExpiresMilliseconds { get; }

    public IReadOnlyList<FillVariable> Variables { get; }

    private static object? Get(Dictionary<string, object?> map, string key) => map.TryGetValue(key, out var value) ? value : null;

    /// <summary>The ID of a request, however unreadable the rest is. It goes into a path, a log and a provider's fields: anything else than an ID is none.</summary>
    public static string? IdOf(object? value) =>
        value is Dictionary<string, object?> map && Get(map, "id") is string id && MessageText.IsId(id) ? id : null;

    private static long? Milliseconds(object? value)
    {
        var match = value is string text ? Time.Match(text) : Match.Empty;
        if (!match.Success || !DateTime.TryParseExact(match.Groups[1].Value, "yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var time))
        {
            return null;
        }
        var output = new DateTimeOffset(time).ToUnixTimeMilliseconds();
        if (match.Groups[2].Success)
        {
            output += int.Parse(match.Groups[2].Value.PadRight(3, '0').Substring(0, 3), NumberStyles.None, CultureInfo.InvariantCulture);
        }
        if (match.Groups[3].Success)
        {
            var hours = int.Parse(match.Groups[4].Value, NumberStyles.None, CultureInfo.InvariantCulture);
            var minutes = int.Parse(match.Groups[5].Value, NumberStyles.None, CultureInfo.InvariantCulture);
            if (hours > 23 || minutes > 59)
            {
                return null;
            }
            output -= (match.Groups[3].Value == "-" ? -1 : 1) * (hours * 60L + minutes) * 60_000;
        }
        return output;
    }

    private static List<FillVariable>? ReadVariables(object? value)
    {
        if (value is not List<object?> list)
        {
            return null;
        }
        var output = new List<FillVariable>();
        foreach (var item in list)
        {
            if (item is not Dictionary<string, object?> given || Get(given, "name") is not string { Length: > 0 } name)
            {
                return null;
            }
            var fallback = Get(given, "fallback");
            var source = Get(given, "source") as string;
            var kind = Get(given, "kind") as string;
            if (fallback is not (null or string) || source is not ("server" or "clikgate") || kind is not ("text" or "link"))
            {
                return null;
            }
            var ours = source == "clikgate";
            output.Add(new FillVariable(name) { IsLink = kind == "link", Fallback = (string?)fallback, FromClikgate = ours, Value = ours ? Filler.Plain(Get(given, "value")) : null });
        }
        return output;
    }

    /// <summary>Reads a request; null when something it needs is missing or unknown.</summary>
    public static SendRequest? Read(object? value)
    {
        if (IdOf(value) is not { } id)
        {
            return null;
        }
        var given = (Dictionary<string, object?>)value!;
        // The number 1, however it is written
        var protocol = Get(given, "protocol") is 1L or 1.0;
        var channel = MessageChannel.Find(Get(given, "channel"));
        var pattern = VariableStyles.Find(Get(given, "variable_style") as string);
        if (!protocol || channel is null || pattern is null)
        {
            return null;
        }
        // Half of a surrogate pair is no character: what a provider makes of it is anyone's guess
        if (!SigningRequest.IsUnicodeJson(value))
        {
            return null;
        }
        var variables = ReadVariables(Get(given, "variables"));
        if (Get(given, "livemode") is not bool || Get(given, "customer_id") is not string { Length: > 0 }
            || Milliseconds(Get(given, "expires_at")) is not { } expires || variables is null || Get(given, channel.Value) is not Dictionary<string, object?> part)
        {
            return null;
        }
        var content = new Dictionary<string, string?>(StringComparer.Ordinal);
        foreach (var (name, required) in Fields[channel.Value])
        {
            var text = Get(part, name);
            if (text is null ? required : text is not string)
            {
                return null;
            }
            content[name] = (string?)text;
        }
        return new SendRequest(id, channel, pattern, given, expires, variables, content, channel == MessageChannel.Push ? Get(part, "rich") : null);
    }

    /// <summary>What the text rules read as texts.</summary>
    public IEnumerable<string?> Texts() =>
        Channel == MessageChannel.Email ? [_content["subject"], _content["from_name"], _content["text"]]
        : Channel == MessageChannel.Sms ? [_content["text"]]
        : [_content["title"], _content["body"]];

    public string? Html => _content.TryGetValue("html", out var html) ? html : null;

    /// <summary>The address a push opens.</summary>
    public string? DeepLink => _content.TryGetValue("deep_link", out var link) ? link : null;

    /// <summary>The names that the application's values are asked for.</summary>
    public IReadOnlyList<string> Needed() => Variables.Where(variable => !variable.FromClikgate).Select(variable => variable.Name).ToList().AsReadOnly();

    private string? Optional(Filler filler, string name, FillFormat format) => _content[name] is { } text ? filler.Fill(text, format) : null;

    /// <summary>The channel's content with its variables filled; the filler notes what is missing.</summary>
    public object Fill(Filler filler)
    {
        string Filled(string name, FillFormat format) => filler.Fill(_content[name]!, format);
        if (Channel == MessageChannel.Sms)
        {
            return new SmsContent(Filled("text", FillFormat.Text));
        }
        if (Channel == MessageChannel.Push)
        {
            var title = Filled("title", FillFormat.Line);
            var body = Filled("body", FillFormat.Text);
            var rich = RichPush.Read(_rich, template => filler.Fill(template, FillFormat.Line));
            return new PushContent(_content["app_id"], title, body, _content["image_url"], _content["deep_link"], rich);
        }
        var subject = Filled("subject", FillFormat.Line);
        var fromName = Optional(filler, "from_name", FillFormat.Line);
        var html = Optional(filler, "html", FillFormat.Html);
        var text = Optional(filler, "text", FillFormat.Text);
        var headers = new Dictionary<string, string>(StringComparer.Ordinal);
        if (Variables.Any(variable => variable.IsLink && variable.Name == "unsubscribe_url") && filler.Value("unsubscribe_url") is { Length: > 0 } link)
        {
            headers["List-Unsubscribe"] = "<" + link + ">";
        }
        var template = _content["provider_template_id"];
        return new EmailContent(subject, fromName, html, text, template, template is null ? null : filler.All(), headers);
    }

    public Message Message(object? contact, object filled) => filled switch
    {
        SmsContent sms => new SmsMessage(this, contact, sms),
        PushContent push => new PushMessage(this, contact, push),
        _ => new EmailMessage(this, contact, (EmailContent)filled),
    };
}
