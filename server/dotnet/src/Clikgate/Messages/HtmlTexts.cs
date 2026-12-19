using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Clikgate.Signing;

namespace Clikgate.Messaging;

/// <summary>The texts and the <c>href</c>s of an HTML document, read the way a browser splits it into tags and text.</summary>
internal sealed class HtmlTexts
{
    private static readonly Regex Reference = new("&(?:#([0-9]{1,8});?|#[xX]([0-9A-Fa-f]{1,7});?|(amp|lt|gt|quot|apos|nbsp|shy|zwnj|zwj);)", RegexOptions.CultureInvariant);

    private static readonly Dictionary<string, string> Named = new(StringComparer.Ordinal)
    {
        ["amp"] = "&",
        ["lt"] = "<",
        ["gt"] = ">",
        ["quot"] = "\"",
        ["apos"] = "'",
        ["nbsp"] = "\u00a0",
        ["shy"] = "\u00ad",
        ["zwnj"] = "\u200c",
        ["zwj"] = "\u200d",
    };

    private static readonly HashSet<string> Inline = new(
        ["a", "abbr", "b", "bdi", "bdo", "big", "code", "em", "font", "i", "mark", "s", "small", "span", "strong", "sub", "sup", "tt", "u", "wbr"],
        StringComparer.Ordinal);

    private HtmlTexts(string body, List<string> attributes, List<string> hrefs)
    {
        Body = body;
        Attributes = attributes;
        Hrefs = hrefs;
    }

    /// <summary>The text between the tags: an inline tag joins what is around it, any other is a line break.</summary>
    public string Body { get; }

    /// <summary>Each <c>alt</c> and <c>title</c>.</summary>
    public List<string> Attributes { get; }

    public List<string> Hrefs { get; }

    private static string ReadReferences(string text) => text.IndexOf('&') < 0 ? text : Reference.Replace(text, match =>
    {
        if (match.Groups[3].Success)
        {
            return Named[match.Groups[3].Value];
        }
        var point = match.Groups[1].Success
            ? int.Parse(match.Groups[1].Value, NumberStyles.None, CultureInfo.InvariantCulture)
            : int.Parse(match.Groups[2].Value, NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture);
        if (point is 9 or 10 or 13)
        {
            return ((char)point).ToString();
        }
        return point is < 0x20 or > 0x10ffff or (>= 0xd800 and <= 0xdfff) ? "\ufffd" : char.ConvertFromUtf32(point);
    });

    private static bool IsLetter(string text, int at) => at < text.Length && text[at] is (>= 'A' and <= 'Z') or (>= 'a' and <= 'z');

    private static bool IsAt(string text, int at, char what) => at < text.Length && text[at] == what;

    private static int Find(string text, char what, int from)
    {
        var at = from < text.Length ? text.IndexOf(what, from) : -1;
        return at < 0 ? text.Length : at;
    }

    /// <summary>Where a comment that starts at <paramref name="open"/> ends: <c>&lt;!--></c> and <c>&lt;!---></c> are whole ones, and <c>--!></c> ends one too.</summary>
    private static int CommentEnd(string html, int open)
    {
        if (IsAt(html, open + 4, '>'))
        {
            return open + 5;
        }
        if (IsAt(html, open + 4, '-') && IsAt(html, open + 5, '>'))
        {
            return open + 6;
        }
        for (var at = open + 4; at + 2 < html.Length; at++)
        {
            at = Find(html, '-', at);
            if (!IsAt(html, at + 1, '-'))
            {
                continue;
            }
            if (IsAt(html, at + 2, '>'))
            {
                return at + 3;
            }
            if (IsAt(html, at + 2, '!') && IsAt(html, at + 3, '>'))
            {
                return at + 4;
            }
        }
        return html.Length;
    }

    /// <summary>The place of the tag that ends a <c>style</c> or <c>script</c>, from <paramref name="at"/> on.</summary>
    private static int RawEnd(string html, int at, string name)
    {
        for (at = Find(html, '<', at); at < html.Length; at = Find(html, '<', at + 1))
        {
            var after = at + 2 + name.Length;
            if (IsAt(html, at + 1, '/') && MessageText.HasAt(html, at + 2, name) && after < html.Length && (MessageText.IsBlank(html[after]) || html[after] is '/' or '>'))
            {
                return at;
            }
        }
        return html.Length;
    }

    /// <summary>What a reader doesn't see.</summary>
    internal sealed class Hidden
    {
        /// <summary>Every tag without its quoted <c>alt</c> and <c>title</c> (a closing tag whole), and what stands in a <c>style</c> or <c>script</c>.</summary>
        public List<string> Elsewhere { get; } = [];

        public List<string> Comments { get; } = [];
    }

    /// <summary>Reads a document; <paramref name="hidden"/> gets the rest of it.</summary>
    public static HtmlTexts Read(string html, Hidden? hidden = null)
    {
        var body = new StringBuilder(html.Length);
        var attributes = new List<string>();
        var hrefs = new List<string>();
        var length = html.Length;
        var at = 0;
        while (at < length)
        {
            var open = Find(html, '<', at);
            if (open > at)
            {
                body.Append(ReadReferences(html.Substring(at, open - at)));
            }
            if (open >= length)
            {
                break;
            }
            if (MessageText.HasAt(html, open, "<!--"))
            {
                at = CommentEnd(html, open);
                hidden?.Comments.Add(html.Substring(open, at - open));
                continue;
            }
            var closing = IsAt(html, open + 1, '/');
            if (IsAt(html, open + 1, '!') || IsAt(html, open + 1, '?') || (closing && !IsLetter(html, open + 2)))
            {
                at = Math.Min(Find(html, '>', open + 1) + 1, length);
                hidden?.Elsewhere.Add(html.Substring(open, at - open));
                continue;
            }
            if (!closing && !IsLetter(html, open + 1))
            {
                body.Append('<');
                at = open + 1;
                continue;
            }
            var i = open + (closing ? 2 : 1);
            var nameFrom = i;
            while (i < length && !MessageText.IsBlank(html[i]) && html[i] != '/' && html[i] != '>')
            {
                i++;
            }
            var name = SigningText.AsciiLower(html.Substring(nameFrom, i - nameFrom));
            var seen = new HashSet<string>(StringComparer.Ordinal);
            var rest = open;
            while (true)
            {
                while (i < length && (MessageText.IsBlank(html[i]) || html[i] == '/'))
                {
                    i++;
                }
                if (i >= length || html[i] == '>')
                {
                    break;
                }
                var from = i;
                i++; // a "=" in the first place belongs to the name
                while (i < length && !MessageText.IsBlank(html[i]) && html[i] != '/' && html[i] != '>' && html[i] != '=')
                {
                    i++;
                }
                var attribute = SigningText.AsciiLower(html.Substring(from, i - from));
                while (i < length && MessageText.IsBlank(html[i]))
                {
                    i++;
                }
                var value = string.Empty;
                if (IsAt(html, i, '='))
                {
                    i++;
                    while (i < length && MessageText.IsBlank(html[i]))
                    {
                        i++;
                    }
                    if (IsAt(html, i, '"') || IsAt(html, i, '\''))
                    {
                        var end = Find(html, html[i], i + 1);
                        value = html.Substring(i + 1, end - i - 1);
                        if (!closing && attribute is "alt" or "title")
                        {
                            hidden?.Elsewhere.Add(html.Substring(rest, i - rest));
                            rest = end;
                        }
                        i = end + 1;
                    }
                    else
                    {
                        var start = i;
                        while (i < length && !MessageText.IsBlank(html[i]) && html[i] != '>')
                        {
                            i++;
                        }
                        value = html.Substring(start, i - start);
                    }
                }
                // Only the first of two attributes with one name counts
                if (closing || !seen.Add(attribute))
                {
                    continue;
                }
                if (attribute == "href")
                {
                    hrefs.Add(ReadReferences(value));
                }
                else if (attribute is "alt" or "title")
                {
                    attributes.Add(ReadReferences(value));
                }
            }
            hidden?.Elsewhere.Add(html.Substring(Math.Min(rest, length), Math.Max(0, Math.Min(i, length) - rest)));
            at = i + 1;
            if (!Inline.Contains(name))
            {
                body.Append('\n');
            }
            if (!closing && name is "style" or "script" && at < length)
            {
                var raw = at;
                at = RawEnd(html, at, name);
                hidden?.Elsewhere.Add(html.Substring(raw, at - raw));
            }
        }
        return new HtmlTexts(body.ToString(), attributes, hrefs);
    }
}
