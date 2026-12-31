using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace Clikgate.Messaging;

/// <summary>
/// The rich push design of a push (a countdown, a big picture, a progress bar, a carousel, buttons), for the app's rich
/// push add-on to draw: <see cref="PushContent.Rich"/>, null for a plain push. Its values are your customer's own:
/// <see cref="ToString"/> shows none of it. <see cref="Data"/> gives what the push carries for the add-on.
/// </summary>
[DebuggerDisplay("{ToString(),nq}")]
public sealed class RichPush
{
    private static readonly Regex DesignShape = new("^iam_[0-9A-Za-z]{26}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex GroupShape = new("^pug_[0-9A-Za-z]{26}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex TemplateShape = new("^[a-z][a-z_]{0,39}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex VariantShape = new("^[a-e]\\z", RegexOptions.CultureInvariant);
    private static readonly Regex DigitsShape = new("^[0-9]{1,15}\\z", RegexOptions.CultureInvariant);
    private const long LastSecond = 253_402_300_799;
    private const long Largest = 9_007_199_254_740_991;

    /// <summary>The values written as <c>cg_x</c> hold no more than this many bytes of UTF-8.</summary>
    private const int MaxValuesBytes = 512;

    private static readonly string[] Texts = ["reward_amount", "campaign_name", "first_name_of_referrer", "partner_display_name"];

    internal RichPush(string designId, long version, string? variant, string group, string template, bool androidData, IDictionary<string, object> values, long? expiresAt)
    {
        DesignId = designId;
        Version = version;
        Variant = variant;
        Group = group;
        Template = template;
        AndroidData = androidData;
        Values = new ReadOnlyDictionary<string, object>(new SortedDictionary<string, object>(values, StringComparer.Ordinal));
        ExpiresAt = expiresAt;
    }

    /// <summary>The design's ID (<c>iam_…</c>).</summary>
    public string DesignId { get; }

    /// <summary>The design's version, 1 or more.</summary>
    public long Version { get; }

    /// <summary>The A/B version this person gets (<c>a</c> to <c>e</c>), null without an A/B test.</summary>
    public string? Variant { get; }

    /// <summary>The push's identity for a later clean-up (<c>pug_…</c>): the notification tag and the APNs collapse ID.</summary>
    public string Group { get; }

    /// <summary><c>big_image</c>, <c>countdown</c>, <c>progress</c> or <c>carousel</c>.</summary>
    public string Template { get; }

    /// <summary>True when every Android device of the person can draw it: then Android gets a data message.</summary>
    public bool AndroidData { get; }

    /// <summary>
    /// The values the design shows, filled and shaped, by name in ascending order: <c>ends_at</c> and <c>progress</c> are
    /// <see cref="long"/>, the others <see cref="string"/>. Empty when there are none.
    /// </summary>
    public IReadOnlyDictionary<string, object> Values { get; }

    /// <summary>When the phone no longer shows the design, in Unix seconds; null without one.</summary>
    public long? ExpiresAt { get; }

    /// <summary>Nothing of the design: this is what ends up in a log.</summary>
    public override string ToString() => "RichPush(…)";

    private static long? Whole(object? value, long low, long high) => value is long number && number >= low && number <= high ? number : null;

    private static object? Get(Dictionary<string, object?> map, string key) => map.TryGetValue(key, out var value) ? value : null;

    private static string? Shaped(Dictionary<string, object?> given, string name, Regex shape) => Get(given, name) is string text && shape.IsMatch(text) ? text : null;

    private static long? Range(string name, object? value) => name switch
    {
        "ends_at" => Whole(value, 0, LastSecond),
        "progress" => Whole(value, 0, 100),
        _ => null,
    };

    private static int CodePoints(string text) => text.Count(c => !char.IsLowSurrogate(c));

    /// <summary>
    /// The rich part of a push send request, its values filled (<paramref name="fill"/> fills one template, format line);
    /// null when there is none or one field can't be read: the plain push is sent then, as by an SDK that doesn't know it.
    /// </summary>
    internal static RichPush? Read(object? value, Func<string, string> fill)
    {
        if (value is not Dictionary<string, object?> given)
        {
            return null;
        }
        var designId = Shaped(given, "design_id", DesignShape);
        var group = Shaped(given, "group", GroupShape);
        var template = Shaped(given, "template", TemplateShape);
        var version = Whole(Get(given, "version"), 1, Largest);
        var variant = Get(given, "variant");
        var expiresAt = Get(given, "expires_at");
        var expires = Whole(expiresAt, 0, LastSecond);
        var fixedValues = Get(given, "fixed_values");
        var items = Get(given, "values");
        if (designId is null || group is null || template is null || version is null || Get(given, "android_data") is not bool androidData)
        {
            return null;
        }
        if (variant is not null && (variant is not string letter || !VariantShape.IsMatch(letter)))
        {
            return null;
        }
        if ((expiresAt is not null && expires is null) || fixedValues is not (null or Dictionary<string, object?>) || items is not (null or List<object?>))
        {
            return null;
        }
        var values = new SortedDictionary<string, object>(StringComparer.Ordinal);
        foreach (var name in new[] { "ends_at", "progress" })
        {
            if (fixedValues is Dictionary<string, object?> fixedMap && Range(name, Get(fixedMap, name)) is { } number)
            {
                values[name] = number;
            }
        }
        foreach (var item in items as List<object?> ?? [])
        {
            if (item is not Dictionary<string, object?> one || Get(one, "name") is not string { Length: > 0 } name || Get(one, "kind") is not ("number" or "text")
                || Get(one, "template") is not string { Length: > 0 } source || CodePoints(source) > 200)
            {
                continue;
            }
            var filled = fill(source);
            if (name is "ends_at" or "progress")
            {
                if (DigitsShape.IsMatch(filled) && Range(name, long.Parse(filled, NumberStyles.None, CultureInfo.InvariantCulture)) is { } number)
                {
                    values[name] = number;
                }
            }
            else if (Texts.Contains(name, StringComparer.Ordinal) && filled.Length > 0)
            {
                values[name] = filled;
            }
        }
        if (Encoding.UTF8.GetByteCount(ValuesJson(values)) > MaxValuesBytes)
        {
            values.Clear();
        }
        return new RichPush(designId, version.Value, (string?)variant, group, template, androidData, values, expires);
    }

    private static string Quoted(string text) => "\"" + text.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";

    /// <summary>
    /// <c>cg_x</c>: the names in ascending order, no spaces, a text with only <c>\</c> and <c>"</c> escaped. Not a JSON
    /// writer, which escapes other characters.
    /// </summary>
    internal static string ValuesJson(IEnumerable<KeyValuePair<string, object>> values)
    {
        var parts = values.OrderBy(pair => pair.Key, StringComparer.Ordinal)
            .Select(pair => Quoted(pair.Key) + ":" + (pair.Value is string text ? Quoted(text) : Convert.ToString(pair.Value, CultureInfo.InvariantCulture)));
        return "{" + string.Join(",", parts) + "}";
    }

    /// <summary>
    /// What a push of your own send function carries for the app's rich push add-on; null when the message isn't a rich
    /// push.
    /// </summary>
    /// <example>
    /// <code>
    /// var rich = RichPush.Data(message);
    /// if (rich is not null) foreach (var pair in rich.Data) data[pair.Key] = pair.Value; // send Android a data message only when rich.DataOnly
    /// </code>
    /// </example>
    /// <param name="message">The message your send function got.</param>
    public static RichPushData? Data(Message message)
    {
        if (message is not PushMessage { Push: { Rich: { } rich } push })
        {
            return null;
        }
        var cg = new Dictionary<string, object>(StringComparer.Ordinal) { ["t"] = "rp", ["d"] = message.Id, ["m"] = rich.DesignId, ["v"] = rich.Version };
        if (rich.Variant is { Length: > 0 } variant)
        {
            cg["a"] = variant;
        }
        cg["g"] = rich.Group;
        if (push.DeepLink is { Length: > 0 } link)
        {
            cg["l"] = link;
        }
        if (rich.Values.Count > 0)
        {
            cg["x"] = rich.Values;
        }
        if (rich.ExpiresAt is { } end and not 0)
        {
            cg["e"] = end;
        }
        var data = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var pair in cg)
        {
            data["cg_" + pair.Key] = pair.Key == "x" ? ValuesJson(rich.Values) : Convert.ToString(pair.Value, CultureInfo.InvariantCulture)!;
        }
        data["cg_ft"] = push.Title;
        data["cg_fb"] = push.Body;
        var aps = new Dictionary<string, object>(StringComparer.Ordinal) { ["mutable-content"] = 1, ["category"] = "cg_rp_" + rich.Template, ["thread-id"] = rich.Group };
        return new RichPushData(data, rich.AndroidData, aps, cg, rich.Group, rich.ExpiresAt);
    }

    /// <summary>The wire form (<c>message.push.rich</c>).</summary>
    internal Dictionary<string, object?> ToMap() => new(StringComparer.Ordinal)
    {
        ["design_id"] = DesignId,
        ["version"] = Version,
        ["variant"] = Variant,
        ["group"] = Group,
        ["template"] = Template,
        ["android_data"] = AndroidData,
        ["values"] = Values,
        ["expires_at"] = ExpiresAt,
    };
}

/// <summary>
/// What a rich push carries for the app's rich push add-on, from <see cref="RichPush.Data"/>. It holds your customer's
/// values: <see cref="ToString"/> shows none of it.
/// </summary>
[DebuggerDisplay("{ToString(),nq}")]
public sealed class RichPushData
{
    internal RichPushData(Dictionary<string, string> data, bool dataOnly, Dictionary<string, object> aps, Dictionary<string, object> cg, string collapseId, long? expiresAt)
    {
        Data = new ReadOnlyDictionary<string, string>(data);
        DataOnly = dataOnly;
        Aps = new ReadOnlyDictionary<string, object>(aps);
        Cg = new ReadOnlyDictionary<string, object>(cg);
        Apns = new ReadOnlyDictionary<string, object>(new Dictionary<string, object>(StringComparer.Ordinal) { ["aps"] = Aps, ["cg"] = Cg });
        CollapseId = collapseId;
        ExpiresAt = expiresAt;
    }

    /// <summary>The add-on's data fields, every value a text: add them to the push's data (FCM, and Android's).</summary>
    public IReadOnlyDictionary<string, string> Data { get; }

    /// <summary>
    /// True: send Android a data message (no notification), as every Android device of the person can draw the design.
    /// False: send Android the plain alert.
    /// </summary>
    public bool DataOnly { get; }

    /// <summary>The keys an APNs payload adds: <c>aps</c> (to merge into its <c>aps</c>) and <c>cg</c> (its <c>cg</c> object).</summary>
    public IReadOnlyDictionary<string, object> Apns { get; }

    /// <summary>The keys to add to an APNs payload's <c>aps</c>: <c>mutable-content</c>, <c>category</c> and <c>thread-id</c>.</summary>
    public IReadOnlyDictionary<string, object> Aps { get; }

    /// <summary>The APNs payload's <c>cg</c> object.</summary>
    public IReadOnlyDictionary<string, object> Cg { get; }

    /// <summary>The APNs collapse ID (the push's group): a later push of the same group replaces this one.</summary>
    public string CollapseId { get; }

    /// <summary>When the phone no longer shows the design, in Unix seconds; null without one.</summary>
    public long? ExpiresAt { get; }

    /// <summary>Nothing of the data: this is what ends up in a log.</summary>
    public override string ToString() => "RichPushData(…)";
}
