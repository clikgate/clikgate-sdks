using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Numerics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Clikgate.Signing;

namespace Clikgate.Messaging;

/// <summary>
/// Filling a message's variables. A pure function with one job that must not go wrong: a customer's text stays text
/// wherever it is put. One object holds one set of variables and values, for one or several contents; each value is read
/// and judged once. No error here holds the content or a value.
/// </summary>
internal sealed class Filler
{
    private const int MaxText = 1000;
    private const int MaxLink = 2048;

    /// <summary>How often a content is judged before it counts as one that never settles.</summary>
    private const int MaxPasses = 20;

    // Classes of ASCII letters are written out: RegexOptions.IgnoreCase would take other letters for them too
    private static readonly Regex Link = new("^https://[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::[0-9]{1,5})?(?:[/?#][!-~]*)?\\z", RegexOptions.CultureInvariant);
    private static readonly char[] LinkRefused = ['"', '\'', '<', '>', '\\', '`', '{', '}', '|', '^'];
    private const string Octet = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])";

    /// <summary><c>192.0.2.7</c>, also with a port or a path. Not <c>2.5</c>, <c>1.250.000.000</c>, <c>v1.2.3.4</c> or five groups. Read in a folded text.</summary>
    private static readonly Regex Ipv4 = new("(?<![0-9a-z])(?<![0-9a-z]\\.)" + Octet + "(?:\\." + Octet + "){3}(?![0-9a-z]|\\.[0-9])", RegexOptions.CultureInvariant);
    private static readonly Regex LinkStart = new("://|[Ww][Ww][Ww]\\.", RegexOptions.CultureInvariant);

    private readonly Regex _pattern;
    private readonly List<FillVariable> _listed = [];
    private readonly Dictionary<string, int> _index = new(StringComparer.Ordinal);
    private readonly IReadOnlyDictionary<string, object?>? _values;

    /// <summary>The usable value of each variable looked at so far; null for one that has none.</summary>
    private readonly Dictionary<string, string?> _read = new(StringComparer.Ordinal);
    private readonly List<string> _missing = [];

    public Filler(IEnumerable<FillVariable> variables, IReadOnlyDictionary<string, object?>? values, Regex pattern)
    {
        _pattern = pattern;
        _values = values;
        foreach (var item in variables)
        {
            if (_index.TryGetValue(item.Name, out var at))
            {
                _listed[at] = item;
            }
            else
            {
                _index[item.Name] = _listed.Count;
                _listed.Add(item);
            }
        }
    }

    /// <summary>The names whose value is missing, in order of first use.</summary>
    public IReadOnlyList<string> Missing => _missing;

    /// <summary>
    /// A value as a text, however it is held: its plain text, taken once. "Already safe" HTML counts as the text it is,
    /// and is escaped like any other. Null when it is neither a text nor a whole number.
    /// </summary>
    public static string? Plain(object? value)
    {
        switch (value)
        {
            case null:
                return null;
            case string text:
                return SigningBytes.IsWellFormed(text) ? text : null;
            case long or int or short or sbyte or byte or ushort or uint or ulong:
                return Convert.ToString(value, CultureInfo.InvariantCulture);
            case BigInteger big:
                return big.ToString(CultureInfo.InvariantCulture);
            case JsonElement element:
                return Plain(element);
            case JsonValue node:
                return node.TryGetValue(out JsonElement held) ? Plain(held) : node.TryGetValue(out string? s) ? Plain(s) : Whole(node.ToJsonString());
            default:
                return IsMarkup(value.GetType()) ? Plain(value.ToString()) : null;
        }
    }

    private static string? Plain(JsonElement element)
    {
        switch (element.ValueKind)
        {
            case JsonValueKind.Number:
                return Whole(element.GetRawText());
            case JsonValueKind.String:
                try
                {
                    return Plain(element.GetString());
                }
                catch (InvalidOperationException)
                {
                    return null; // half of a surrogate pair
                }
            default:
                return null;
        }
    }

    /// <summary>A JSON number that is written as a whole one.</summary>
    private static string? Whole(string number)
    {
        var digits = number.StartsWith("-", StringComparison.Ordinal) ? number.Substring(1) : number;
        return SigningText.AllDigits(digits) ? (digits == "0" ? digits : number) : null;
    }

    /// <summary>The types ASP.NET and Blazor hold "already safe" HTML in, by name: this package references neither.</summary>
    private static bool IsMarkup(Type? type)
    {
        for (; type is not null; type = type.BaseType)
        {
            if (type.FullName is "Microsoft.AspNetCore.Html.HtmlString" or "System.Web.HtmlString" or "Microsoft.AspNetCore.Components.MarkupString")
            {
                return true;
            }
        }
        return false;
    }

    private static bool IsDirection(char c) => c is (>= '\u202a' and <= '\u202e') or (>= '\u2066' and <= '\u2069');

    private static bool IsControl(char c) => c is <= '\u001f' or (>= '\u007f' and <= '\u009f') or '\u2028' or '\u2029';

    /// <summary>A value or fallback as it is written in <paramref name="format"/>.</summary>
    private static string Written(string value, FillFormat format)
    {
        var output = new StringBuilder(value.Length);
        if (format == FillFormat.Line)
        {
            var inRun = false;
            foreach (var c in value)
            {
                if (IsDirection(c))
                {
                    continue;
                }
                if (!IsControl(c))
                {
                    output.Append(c);
                    inRun = false;
                }
                else if (!inRun)
                {
                    output.Append(' '); // one for a whole run of controls
                    inRun = true;
                }
            }
            return MessageText.Trimmed(output.ToString());
        }
        foreach (var c in value)
        {
            if (!IsDirection(c))
            {
                output.Append(c);
            }
        }
        var lines = output.ToString().Replace("\r\n", "\n").Replace('\r', '\n');
        output.Clear();
        foreach (var c in lines)
        {
            if (IsControl(c) && c != '\t' && c != '\n')
            {
                continue;
            }
            if (format != FillFormat.Html)
            {
                output.Append(c);
                continue;
            }
            switch (c)
            {
                case '&':
                    output.Append("&amp;");
                    break;
                case '<':
                    output.Append("&lt;");
                    break;
                case '>':
                    output.Append("&gt;");
                    break;
                case '"':
                    output.Append("&quot;");
                    break;
                case '\'':
                    output.Append("&#39;");
                    break;
                default:
                    output.Append(c);
                    break;
            }
        }
        return output.ToString();
    }

    private static bool HoldsLink(string text)
    {
        if (LinkStart.IsMatch(text))
        {
            return true;
        }
        // What the cleaning takes away must not have hidden a link ("www", a direction mark, ".")
        var bare = new StringBuilder(text.Length);
        foreach (var c in text)
        {
            if (!IsDirection(c) && !IsControl(c))
            {
                bare.Append(c);
            }
        }
        if ((bare.Length < text.Length && LinkStart.IsMatch(bare.ToString())) || HasWebAddress(text))
        {
            return true;
        }
        var cleaned = Written(text, FillFormat.Text);
        return cleaned != text && HasWebAddress(cleaned);
    }

    /// <summary>True when a mail or phone program would make a link of a part of it, also with look-alike letters or another full stop.</summary>
    private static bool HasWebAddress(string text)
    {
        if (!text.Any(c => c == '.' || c > 0x7f))
        {
            return false;
        }
        // Many programs end a link where another script begins: "bad.com" in "bad.com" and a Cyrillic letter
        var latin = TextRules.AsciiOnly(text);
        return Ipv4.IsMatch(latin) || TextRules.HoldsWebAddress(text) || (latin != text && TextRules.HoldsWebAddress(latin));
    }

    /// <summary>
    /// The content's HTML right before a variable, so that the value can't finish what it began: a tag (<c>&lt;</c>) or a
    /// character reference (<c>&amp;</c>, <c>&amp;#4</c>).
    /// </summary>
    private static string Shut(string html)
    {
        var tag = html.EndsWith("</", StringComparison.Ordinal) ? html.Length - 2 : html.Length - 1;
        if (tag >= 0 && html[tag] == '<')
        {
            return html.Substring(0, tag) + "&lt;" + html.Substring(tag + 1);
        }
        var at = html.Length - 1;
        while (at >= 0 && html[at] is '#' or (>= '0' and <= '9') or (>= 'A' and <= 'Z') or (>= 'a' and <= 'z'))
        {
            at--;
        }
        return at >= 0 && html[at] == '&' ? html.Substring(0, at) + "&amp;" + html.Substring(at + 1) : html;
    }

    /// <summary>
    /// A value that could end the HTML comment it stands in, alone or with what is next to it: <c>--></c> and <c>--!></c>
    /// do, and <c>&lt;!--></c> and <c>&lt;!---></c> are whole ones.
    /// </summary>
    private static bool EndsComment(string value)
    {
        var text = Written(value, FillFormat.Text);
        return text.Length > 0 && (text[0] is '-' or '!' || text[text.Length - 1] == '-' || text.IndexOf("--", StringComparison.Ordinal) >= 0);
    }

    /// <summary>A value that can be used, trimmed; null when it counts as missing.</summary>
    private static string? Usable(object? value, bool link)
    {
        if (Plain(value) is not { } given)
        {
            return null;
        }
        var text = MessageText.Trimmed(given);
        if (text.Length == 0)
        {
            return null;
        }
        if (link)
        {
            return text.Length <= MaxLink && Link.IsMatch(text) && text.IndexOfAny(LinkRefused) < 0 ? text : null;
        }
        return MessageText.LongerThan(text, MaxText) || HoldsLink(text) || Written(text, FillFormat.Line).Length == 0 ? null : text;
    }

    private string? ValueOf(FillVariable variable)
    {
        if (!_read.TryGetValue(variable.Name, out var value))
        {
            object? given = variable.Value;
            if (!variable.FromClikgate)
            {
                given = _values is not null && _values.TryGetValue(variable.Name, out var found) ? found : null;
            }
            value = Usable(given, variable.IsLink);
            _read[variable.Name] = value;
        }
        return value;
    }

    /// <summary>What is put in for a variable: its value, unless that is refused here, or its fallback; null when it has neither.</summary>
    private string? Chosen(FillVariable variable, HashSet<string>? refused) =>
        (refused?.Contains(variable.Name) == true ? null : ValueOf(variable)) ?? (variable.IsLink ? null : variable.Fallback);

    private string Put(FillVariable variable, FillFormat format, HashSet<string>? refused)
    {
        if (Chosen(variable, refused) is { } value)
        {
            return Written(value, format);
        }
        if (!_missing.Contains(variable.Name))
        {
            _missing.Add(variable.Name);
        }
        return string.Empty;
    }

    /// <summary>The content with its variables filled. What is missing is noted, and left empty.</summary>
    public string Fill(string content, FillFormat format)
    {
        // Text and variables by turns: the variables are the odd ones. What is put in is never read again
        var texts = new List<string>();
        var used = new List<int>();
        var from = 0;
        for (var match = _pattern.Match(content); match.Success; match = match.NextMatch())
        {
            if (!_index.TryGetValue(match.Groups[1].Value, out var at))
            {
                continue;
            }
            var before = content.Substring(from, match.Index - from);
            texts.Add(format == FillFormat.Html ? Shut(before) : before);
            used.Add(at);
            from = match.Index + match.Length;
        }
        texts.Add(content.Substring(from));
        var refused = Refused(texts, used, format);
        return Joined(texts, used, text => text, at => Put(_listed[at], format, refused));
    }

    private static string Joined(List<string> texts, List<int> used, Func<string, string> text, Func<int, string> variable)
    {
        var output = new StringBuilder();
        for (var i = 0; i < used.Count; i++)
        {
            output.Append(text(texts[i])).Append(variable(used[i]));
        }
        return output.Append(text(texts[used.Count])).ToString();
    }

    /// <summary>Every variable by name, each as one line.</summary>
    public Dictionary<string, string> All() => _listed.ToDictionary(variable => variable.Name, variable => Put(variable, FillFormat.Line, null), StringComparer.Ordinal);

    /// <summary>One variable, as one line.</summary>
    public string Value(string name) => Put(_listed[_index[name]], FillFormat.Line, null);

    // LINKS THAT VALUES MAKE TOGETHER, OR WITH THE TEXT NEXT TO THEM

    /// <summary>A part of a content without a space in it: its texts, and the variables between them.</summary>
    private sealed class Piece
    {
        /// <summary>A text, or a <see cref="FillVariable"/>.</summary>
        public List<object> Parts { get; } = [];

        /// <summary>Its text variables with a value.</summary>
        public HashSet<string> Given { get; } = new(StringComparer.Ordinal);

        /// <summary>To be looked at, because a value in it changed.</summary>
        public bool Due { get; set; } = true;
    }

    /// <summary>
    /// The text variables whose values can't be used in this content: those that make a link, together or with the text next
    /// to them ("bad" and ".com" in <c>{{a}}{{b}}</c>), and in HTML those that don't stand in text or a quoted <c>alt</c> or
    /// <c>title</c>, or could end a comment. Their fallbacks take their place in all of it.
    /// </summary>
    private HashSet<string> Refused(List<string> texts, List<int> used, FillFormat format)
    {
        var refused = new HashSet<string>(StringComparer.Ordinal);
        var given = new HashSet<string>(used.Select(at => _listed[at]).Where(variable => !variable.IsLink && ValueOf(variable) is not null).Select(variable => variable.Name), StringComparer.Ordinal);
        if (given.Count == 0)
        {
            return refused;
        }
        var shown = Joined(texts, used, Marks.Without, at => Marks.Text + at.ToString(CultureInfo.InvariantCulture) + Marks.Text);
        if (format == FillFormat.Html)
        {
            var hidden = new HtmlTexts.Hidden();
            shown = HtmlTexts.Read(shown, hidden).Body;
            refused.UnionWith(NamesIn(hidden.Elsewhere).Where(given.Contains));
            refused.UnionWith(NamesIn(hidden.Comments).Where(name => given.Contains(name) && EndsComment(_read[name]!)));
        }
        var pieces = Pieces(shown);
        var holding = new Dictionary<string, List<Piece>>(StringComparer.Ordinal);
        foreach (var piece in pieces)
        {
            foreach (var name in piece.Given)
            {
                if (!holding.TryGetValue(name, out var places))
                {
                    holding[name] = places = [];
                }
                places.Add(piece);
            }
        }
        // In order, then again from the first, until nothing changes; a piece is read again only when a value in it changed
        for (var pass = 1; pass <= MaxPasses; pass++)
        {
            var changed = false;
            foreach (var piece in pieces)
            {
                if (!piece.Due)
                {
                    continue;
                }
                piece.Due = false;
                if (piece.Given.All(refused.Contains) || !HoldsLink(Filled(piece, refused)))
                {
                    continue;
                }
                foreach (var name in piece.Given)
                {
                    if (!refused.Add(name))
                    {
                        continue;
                    }
                    foreach (var place in holding[name])
                    {
                        place.Due = true;
                    }
                }
                changed = true;
            }
            if (!changed)
            {
                return refused;
            }
        }
        return given; // it never settles: no value in it is used
    }

    /// <summary>The variables that are marked in these texts.</summary>
    private HashSet<string> NamesIn(List<string> texts)
    {
        var output = new HashSet<string>(StringComparer.Ordinal);
        foreach (var text in texts)
        {
            var at = 0;
            for (var mark = text.IndexOf(Marks.Text); mark >= 0; mark = text.IndexOf(Marks.Text, at))
            {
                (var number, at) = Marks.Read(text, mark);
                output.Add(_listed[number].Name);
            }
        }
        return output;
    }

    private string Filled(Piece piece, HashSet<string> refused)
    {
        var output = new StringBuilder();
        foreach (var part in piece.Parts)
        {
            if (part is not FillVariable variable)
            {
                output.Append((string)part);
            }
            else if (variable.IsLink)
            {
                output.Append("https://");
            }
            else if (Chosen(variable, refused) is { } value)
            {
                output.Append(Written(value, FillFormat.Text));
            }
        }
        return output.ToString();
    }

    /// <summary>The pieces of a content, as a reader sees it, that have a text variable with a value in them.</summary>
    private List<Piece> Pieces(string shown)
    {
        var output = new List<Piece>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var from = 0;
        while (from < shown.Length)
        {
            var mark = shown.IndexOf(Marks.Text, from);
            if (mark < 0)
            {
                break; // no variable in what is left
            }
            var start = mark;
            while (start > from && !MessageText.IsGap(shown[start - 1]))
            {
                start--;
            }
            var end = mark;
            while (end < shown.Length && !MessageText.IsGap(shown[end]))
            {
                end++;
            }
            from = end + 1;
            var text = shown.Substring(start, end - start);
            if (!seen.Add(text))
            {
                continue; // one that comes twice is read once
            }
            var piece = PieceOf(text);
            if (piece.Given.Count > 0)
            {
                output.Add(piece);
            }
        }
        return output;
    }

    private Piece PieceOf(string text)
    {
        var piece = new Piece();
        var at = 0;
        for (var mark = text.IndexOf(Marks.Text); mark >= 0; mark = text.IndexOf(Marks.Text, at))
        {
            piece.Parts.Add(text.Substring(at, mark - at));
            (var number, at) = Marks.Read(text, mark);
            var variable = _listed[number];
            piece.Parts.Add(variable);
            if (!variable.IsLink && ValueOf(variable) is not null)
            {
                piece.Given.Add(variable.Name);
            }
        }
        piece.Parts.Add(text.Substring(at));
        return piece;
    }
}
