using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace Clikgate.Signing;

/// <summary>A problem in the signing settings: what is wrong and on which line (0 when they came from code).</summary>
public sealed class RulesException(string message, int line = 0)
    : Exception(SigningRules.Redact(line > 0 ? "signing settings, line " + line.ToString(CultureInfo.InvariantCulture) + ": " + message : "signing settings: " + message))
{
    /// <summary>The line, or 0.</summary>
    public int Line { get; } = line;
}

/// <summary>
/// The settings file, <c>clikgate-signing.yaml</c>: a small, strict subset of YAML read by this parser and no other,
/// then checked against the one schema. An unknown setting or a construct outside the subset stops the load, with the
/// line. Make it with <see cref="Parse(string)"/>, <see cref="FromMap"/> or <see cref="BuiltIn"/>.
/// </summary>
public sealed class SigningRules
{
    private sealed class Node
    {
        public string Kind = "scalar";
        public string? Value;
        public List<Node> Items = [];
        public List<KeyValuePair<string, Node>> Entries = [];
        public int Line;

        public static Node Scalar(string value, int line) => new() { Kind = "scalar", Value = value, Line = line };

        public static Node List(List<Node> items, int line) => new() { Kind = "list", Items = items, Line = line };

        public static Node Map(List<KeyValuePair<string, Node>> entries, int line) => new() { Kind = "map", Entries = entries, Line = line };

        public Node? Get(string key) => Kind == "map" ? Entries.FirstOrDefault(e => e.Key == key).Value : null;
    }

    private sealed record Line(int Indent, string Text, int Number);

    private static readonly Regex BeforeQuote = new("[:,\\[-]\\z", RegexOptions.CultureInvariant);

    /// <summary>Without the spaces and tabs at its end.</summary>
    private static string TrimEnd(string text)
    {
        var end = text.Length;
        while (end > 0 && text[end - 1] is ' ' or '\t')
        {
            end--;
        }
        return text.Substring(0, end);
    }

    private static readonly Regex KeyText = new("cg(sk|rk)_[A-Za-z0-9_]*", RegexOptions.CultureInvariant);
    private static readonly Regex KeyBody = new("[a-z2-7]{40,}", RegexOptions.CultureInvariant);

    /// <summary>
    /// The first half of <see cref="Redact"/>: a secret key or a request key, whole or in part, becomes its prefix and
    /// <c>…</c>. For a text that is known not to be a key, such as the path of a settings file that was read.
    /// </summary>
    public static string RedactKeys(string text) => KeyText.Replace(text, m => "cg" + m.Groups[1].Value + "_\u2026");

    /// <summary>
    /// Takes anything that could be a key out of a message: a secret key or a request key, whole or in part, and any
    /// unbroken run of more than 60 characters (counted in code points; a run ends at a space, a tab, a line break or a
    /// quote mark). Every configuration error goes through this, so a key put into the wrong setting or variable is never
    /// repeated in an error, a log line or a crash report.
    /// </summary>
    public static string Redact(string message)
    {
        // The body of a key that was parted from its prefix: a run of 40 or more of the characters a key is written in
        var text = KeyBody.Replace(RedactKeys(message), m => m.Value.Substring(0, 4) + "\u2026");
        var output = new StringBuilder(text.Length);
        for (var i = 0; i < text.Length;)
        {
            if (text[i] is ' ' or '\t' or '\r' or '\n' or '"' or '\'' or '`')
            {
                output.Append(text[i]);
                i++;
                continue;
            }
            var start = i;
            while (i < text.Length && text[i] is not (' ' or '\t' or '\r' or '\n' or '"' or '\'' or '`'))
            {
                i++;
            }
            var run = text.Substring(start, i - start);
            output.Append(SigningText.CodePointLength(run) > 60 ? SigningText.FirstCodePoints(run, 12) + "\u2026" : run);
        }
        return output.ToString();
    }

    private static string WithoutComment(string text, int number)
    {
        var quote = '\0';
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (quote == '"')
            {
                if (c == '\\')
                {
                    i++;
                }
                else if (c == '"')
                {
                    quote = '\0';
                }
            }
            else if (quote == '\'')
            {
                if (c == '\'')
                {
                    if (i + 1 < text.Length && text[i + 1] == '\'')
                    {
                        i++;
                    }
                    else
                    {
                        quote = '\0';
                    }
                }
            }
            else if (c is '"' or '\'')
            {
                var before = TrimEnd(text.Substring(0, i));
                if (before.Length == 0 || BeforeQuote.IsMatch(before))
                {
                    quote = c;
                }
            }
            else if (c == '#' && (i == 0 || text[i - 1] == ' '))
            {
                return text.Substring(0, i);
            }
        }
        if (quote != '\0')
        {
            throw new RulesException("a quoted value has no closing quote", number);
        }
        return text;
    }

    private static List<Line> Lines(string source)
    {
        var output = new List<Line>();
        var text = source.StartsWith("\ufeff", StringComparison.Ordinal) ? source.Substring(1) : source;
        var raw = text.Split('\n');
        for (var i = 0; i < raw.Length; i++)
        {
            var number = i + 1;
            var whole = raw[i].EndsWith("\r", StringComparison.Ordinal) ? raw[i].Substring(0, raw[i].Length - 1) : raw[i];
            var indent = 0;
            while (indent < whole.Length && whole[indent] == ' ')
            {
                indent++;
            }
            var content = TrimEnd(WithoutComment(whole.Substring(indent), number));
            if (content.Length == 0)
            {
                continue;
            }
            // Only U+0020 indents. A tab, or any other kind of space, at the start of a line stops the load
            var first = char.IsHighSurrogate(content[0]) && content.Length > 1 && char.IsLowSurrogate(content[1]) ? char.ConvertToUtf32(content[0], content[1]) : content[0];
            if (first == 0x09 || TextData.InRanges(first, TextData.Instance.OtherSpaces))
            {
                throw new RulesException("indent with spaces, not tabs or other kinds of space", number);
            }
            if (content == "---")
            {
                if (output.Count > 0)
                {
                    throw new RulesException("only one document per file", number);
                }
                continue;
            }
            if (content == "...")
            {
                throw new RulesException("only one document per file", number);
            }
            output.Add(new Line(indent, content, number));
        }
        return output;
    }

    private static bool IsHex4(string text) => text.Length == 4 && text.All(c => (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'));

    private static string Quoted(string text, int number)
    {
        if (text.StartsWith("'", StringComparison.Ordinal))
        {
            var end = text.Length - 1;
            var body = end >= 1 ? text.Substring(1, end - 1) : string.Empty;
            if (text[end] != '\'' || end == 0 || body.Replace("''", string.Empty).IndexOf('\'') >= 0)
            {
                throw new RulesException("a quoted value must end with its quote and nothing after it", number);
            }
            return body.Replace("''", "'");
        }
        var output = new StringBuilder();
        var i = 1;
        for (; i < text.Length; i++)
        {
            var c = text[i];
            if (c == '"')
            {
                break;
            }
            if (c != '\\')
            {
                output.Append(c);
                continue;
            }
            var next = i + 1 < text.Length ? text[i + 1] : '\0';
            if (next is '"' or '\\' or '/')
            {
                output.Append(next);
            }
            else if (next == 'n')
            {
                output.Append('\n');
            }
            else if (next == 't')
            {
                output.Append('\t');
            }
            else if (next == 'u' && i + 6 <= text.Length && IsHex4(text.Substring(i + 2, 4)))
            {
                output.Append((char)int.Parse(text.Substring(i + 2, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture));
                i += 4;
            }
            else
            {
                throw new RulesException("in double quotes use only \\\" \\\\ \\/ \\n \\t and \\uXXXX", number);
            }
            i++;
        }
        if (i != text.Length - 1)
        {
            throw new RulesException("a quoted value must end with its quote and nothing after it", number);
        }
        if (!SigningBytes.IsWellFormed(output.ToString()))
        {
            throw new RulesException("a \\uXXXX escape for half of a pair needs its other half", number);
        }
        return output.ToString();
    }

    private static readonly Regex Indicator = new("^[-?:]( |\\z)", RegexOptions.CultureInvariant);
    private static readonly Regex ColonSpace = new(": |:\\z", RegexOptions.CultureInvariant);
    private static readonly Regex FlowCharacters = new("[\\[\\]{},]", RegexOptions.CultureInvariant);

    private static Node Scalar(string text, int number, bool inFlow)
    {
        var first = text[0];
        if (first is '"' or '\'')
        {
            return Node.Scalar(Quoted(text, number), number);
        }
        if (first is '&' or '*' or '!')
        {
            throw new RulesException("anchors, aliases and tags aren't supported; put quotes around a value that starts with " + first, number);
        }
        if (first is '|' or '>')
        {
            throw new RulesException("text over several lines isn't supported; write the value on one line", number);
        }
        if (first == '{')
        {
            throw new RulesException("mappings in braces aren't supported; use indented lines (or quotes, for a value that starts with {)", number);
        }
        if ("[]},#%@`".IndexOf(first) >= 0 || Indicator.IsMatch(text))
        {
            throw new RulesException("put quotes around a value that starts with " + first, number);
        }
        if (ColonSpace.IsMatch(text))
        {
            throw new RulesException("put quotes around a value that has a colon followed by a space", number);
        }
        if (inFlow && FlowCharacters.IsMatch(text))
        {
            throw new RulesException("put quotes around a list value that has a comma or a bracket in it", number);
        }
        return Node.Scalar(text, number);
    }

    private static Node FlowList(string text, int number)
    {
        if (!text.EndsWith("]", StringComparison.Ordinal))
        {
            throw new RulesException("a list in brackets must close on the same line", number);
        }
        var inner = SigningText.TrimSpaces(text.Substring(1, text.Length - 2));
        var items = new List<Node>();
        if (inner.Length == 0)
        {
            return Node.List(items, number);
        }
        var at = 0;
        while (at <= inner.Length)
        {
            while (at < inner.Length && inner[at] == ' ')
            {
                at++;
            }
            int end;
            var first = at < inner.Length ? inner[at] : '\0';
            if (first is '"' or '\'')
            {
                end = at + 1;
                for (; end < inner.Length; end++)
                {
                    if (first == '"' && inner[end] == '\\')
                    {
                        end++;
                    }
                    else if (end < inner.Length && inner[end] == first)
                    {
                        if (first == '\'' && end + 1 < inner.Length && inner[end + 1] == '\'')
                        {
                            end++;
                        }
                        else
                        {
                            break;
                        }
                    }
                }
                end++;
                var after = -1;
                for (var k = Math.Min(end, inner.Length); k < inner.Length; k++)
                {
                    if (inner[k] != ' ')
                    {
                        after = k - end;
                        break;
                    }
                }
                if (after >= 0 && inner[end + after] != ',')
                {
                    throw new RulesException("a quoted value must end with its quote and nothing after it", number);
                }
                items.Add(Scalar(inner.Substring(at, Math.Min(end, inner.Length) - at), number, true));
                end = after < 0 ? inner.Length : end + after;
            }
            else
            {
                end = inner.IndexOf(',', at);
                if (end < 0)
                {
                    end = inner.Length;
                }
                var item = SigningText.TrimSpaces(inner.Substring(at, end - at));
                if (item.Length == 0)
                {
                    throw new RulesException("a list has an empty value", number);
                }
                items.Add(Scalar(item, number, true));
            }
            if (end >= inner.Length)
            {
                break;
            }
            at = end + 1;
            if (SigningText.TrimSpaces(inner.Substring(at)).Length == 0)
            {
                throw new RulesException("a list has an empty value", number);
            }
        }
        return Node.List(items, number);
    }

    private static readonly Regex Key = new("^([A-Za-z_][A-Za-z0-9_]*):(?: ([^\\n\\r\\u2028\\u2029]*))?\\z", RegexOptions.CultureInvariant);

    private sealed class YamlParser(List<Line> all)
    {
        private int _at;

        public Node Document()
        {
            if (all.Count == 0)
            {
                return Node.Map([], 0);
            }
            if (all[0].Indent != 0)
            {
                throw new RulesException("the first setting can't be indented", all[0].Number);
            }
            var node = Block(0);
            if (_at < all.Count)
            {
                throw new RulesException("this line is indented less than the lines above it allow", all[_at].Number);
            }
            return node;
        }

        private static bool IsItem(Line line) => line.Text == "-" || line.Text.StartsWith("- ", StringComparison.Ordinal);

        private Node Block(int indent) => IsItem(all[_at]) ? List(indent) : Map(indent);

        private Node List(int indent)
        {
            var items = new List<Node>();
            var start = all[_at].Number;
            while (_at < all.Count)
            {
                var line = all[_at];
                if (line.Indent < indent)
                {
                    break;
                }
                if (line.Indent > indent)
                {
                    throw new RulesException("this line is indented more than the list it is in", line.Number);
                }
                if (!IsItem(line))
                {
                    break;
                }
                var value = SigningText.TrimSpaces(line.Text.Substring(1));
                if (value.Length == 0)
                {
                    throw new RulesException("a list has an empty value", line.Number);
                }
                if (Key.IsMatch(value) || value.StartsWith("- ", StringComparison.Ordinal) || value.StartsWith("[", StringComparison.Ordinal))
                {
                    throw new RulesException("lists hold plain values, one per line", line.Number);
                }
                items.Add(Scalar(value, line.Number, false));
                _at++;
            }
            return Node.List(items, start);
        }

        private Node Map(int indent)
        {
            var entries = new List<KeyValuePair<string, Node>>();
            var start = all[_at].Number;
            while (_at < all.Count)
            {
                var line = all[_at];
                if (line.Indent < indent)
                {
                    break;
                }
                if (line.Indent > indent)
                {
                    throw new RulesException("this line is indented more than the lines above it", line.Number);
                }
                var match = Key.Match(line.Text);
                if (!match.Success)
                {
                    if (IsItem(line))
                    {
                        throw new RulesException("a list item where a setting was expected", line.Number);
                    }
                    throw new RulesException("expected \"name: value\"", line.Number);
                }
                var key = match.Groups[1].Value;
                if (entries.Any(e => e.Key == key))
                {
                    throw new RulesException("\"" + key + "\" is set twice", line.Number);
                }
                var value = SigningText.TrimSpaces(match.Groups[2].Success ? match.Groups[2].Value : string.Empty);
                _at++;
                if (value.Length > 0)
                {
                    entries.Add(new(key, value.StartsWith("[", StringComparison.Ordinal) ? FlowList(value, line.Number) : Scalar(value, line.Number, false)));
                    continue;
                }
                var next = _at < all.Count ? all[_at] : null;
                if (next is not null && next.Indent > indent)
                {
                    entries.Add(new(key, Block(next.Indent)));
                }
                else if (next is not null && next.Indent == indent && IsItem(next))
                {
                    entries.Add(new(key, List(indent)));
                }
                else
                {
                    throw new RulesException("\"" + key + "\" has no value", line.Number);
                }
            }
            return Node.Map(entries, start);
        }
    }

    private static Node FromObject(object? value, string path)
    {
        switch (value)
        {
            case string s:
                return Node.Scalar(s, 0);
            case bool b:
                return Node.Scalar(b ? "true" : "false", 0);
            case IDictionary map:
                var entries = new List<KeyValuePair<string, Node>>();
                foreach (DictionaryEntry e in map)
                {
                    var key = Convert.ToString(e.Key, CultureInfo.InvariantCulture) ?? string.Empty;
                    // A setting that is null or missing is a setting that wasn't given
                    if (e.Value is not null)
                    {
                        entries.Add(new(key, FromObject(e.Value, path.Length == 0 ? key : path + "." + key)));
                    }
                }
                return Node.Map(entries, 0);
            case IEnumerable list:
                var items = new List<Node>();
                var i = 0;
                foreach (var item in list)
                {
                    if (item is null)
                    {
                        continue;
                    }
                    items.Add(FromObject(item, path + "[" + i.ToString(CultureInfo.InvariantCulture) + "]"));
                    i++;
                }
                return Node.List(items, 0);
        }
        if (Js.IsNumber(value) && Js.IsInteger(value) && Math.Abs(Js.Number(value)) <= CanonicalJson.MaxInteger)
        {
            return Node.Scalar(Js.Whole(value).ToString(CultureInfo.InvariantCulture), 0);
        }
        throw new RulesException("\"" + path + "\" must be text, a whole number, true or false, a list or an object");
    }

    private static readonly Regex VaultReference = new("^(gcp-kms|aws-kms|azure-kv)://[\\x21-\\x7e]+\\z", RegexOptions.CultureInvariant);
    private static readonly Regex TranslationKey = new("^[A-Za-z0-9_.-]{1,120}\\*?\\z", RegexOptions.CultureInvariant);
    internal static readonly Regex Language = new("^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*\\z", RegexOptions.CultureInvariant);
    private static readonly Regex ParameterName = new("^[A-Za-z0-9._~-]{1,100}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex EnvName = new("^[A-Z][A-Z0-9_]{0,99}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex OrganizationPattern = new("^[A-Za-z0-9_-]{1,64}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex AppScheme = new("^[a-z][a-z0-9+.-]{0,31}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex RoleName = new("^[a-z][a-z0-9_]{0,39}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex Whole = new("^(0|[1-9][0-9]{0,8})\\z", RegexOptions.CultureInvariant);

    private sealed record Found(string Value, int Line);

    private sealed class Reader
    {
        private readonly Node _node;
        private readonly string _where;

        private Reader(Node node, string where)
        {
            _node = node;
            _where = where;
        }

        private string Name(string key) => _where.Length == 0 ? key : _where + "." + key;

        public static Reader Map(Node node, string where, string[] known)
        {
            if (node.Kind != "map")
            {
                throw new RulesException("\"" + where + "\" must be a group of settings", node.Line);
            }
            foreach (var e in node.Entries)
            {
                if (Array.IndexOf(known, e.Key) >= 0)
                {
                    continue;
                }
                var plain = SigningText.AsciiLower(e.Key.Replace("_", string.Empty).Replace("-", string.Empty));
                var near = known.FirstOrDefault(item => item.Replace("_", string.Empty) == plain);
                throw new RulesException("unknown setting \"" + (where.Length == 0 ? e.Key : where + "." + e.Key) + "\"" + (near is null ? string.Empty : " (did you mean \"" + near + "\"?)"), e.Value.Line != 0 ? e.Value.Line : node.Line);
            }
            return new Reader(node, where);
        }

        public Found? Text(string key)
        {
            var found = _node.Get(key);
            if (found is null)
            {
                return null;
            }
            if (found.Kind != "scalar")
            {
                throw new RulesException("\"" + Name(key) + "\" must be a single value", found.Line);
            }
            return new Found(found.Value ?? string.Empty, found.Line);
        }

        public string OneOf(string key, string[] values, string fallback)
        {
            var found = Text(key);
            if (found is null)
            {
                return fallback;
            }
            if (Array.IndexOf(values, found.Value) < 0)
            {
                throw new RulesException("\"" + Name(key) + "\" must be one of: " + string.Join(", ", values), found.Line);
            }
            return found.Value;
        }

        public bool Flag(string key, bool fallback)
        {
            var found = Text(key);
            if (found is null)
            {
                return fallback;
            }
            if (found.Value is not ("true" or "false"))
            {
                throw new RulesException("\"" + Name(key) + "\" must be true or false", found.Line);
            }
            return found.Value == "true";
        }

        public int WholeNumber(string key, int low, int high, int fallback)
        {
            var found = Text(key);
            if (found is null)
            {
                return fallback;
            }
            long value = Whole.IsMatch(found.Value) ? long.Parse(found.Value, CultureInfo.InvariantCulture) : -1;
            if (!(value >= low && value <= high))
            {
                throw new RulesException("\"" + Name(key) + "\" must be a whole number from " + low.ToString(CultureInfo.InvariantCulture) + " to " + high.ToString(CultureInfo.InvariantCulture), found.Line);
            }
            return (int)value;
        }

        public List<T>? List<T>(string key, Func<string, int, string, T> each)
        {
            var found = _node.Get(key);
            if (found is null)
            {
                return null;
            }
            var items = found.Kind switch
            {
                "list" => found.Items,
                "scalar" => [found],
                _ => throw new RulesException("\"" + Name(key) + "\" must be a list", found.Line),
            };
            var output = new List<T>();
            foreach (var item in items)
            {
                if (item.Kind != "scalar")
                {
                    throw new RulesException("\"" + Name(key) + "\" must be a list of plain values", item.Line);
                }
                output.Add(each(item.Value ?? string.Empty, item.Line, Name(key)));
            }
            return output;
        }

        public Reader? Group(string key, string[] known)
        {
            var found = _node.Get(key);
            return found is null ? null : Map(found, Name(key), known);
        }
    }

    private static string Words(string value, int line, string name)
    {
        if (SigningText.TrimSpaces(value).Length == 0 || SigningText.CodePointLength(value) > 200)
        {
            throw new RulesException("\"" + name + "\" entries are 1 to 200 characters", line);
        }
        return value;
    }

    private static string HttpsUrl(string value, int line, string name)
    {
        // The core's own address reader, so every SDK accepts and refuses the same addresses
        if (!Addresses.ReadServiceAddress(value).Ok)
        {
            throw new RulesException("\"" + name + "\" must be an https address: a host name, an optional port and a path, without a user name", line);
        }
        return value;
    }

    private static Found Required(Reader group, string key, string where) => group.Text(key) ?? throw new RulesException("\"" + where + "." + key + "\" is needed");

    private static string EnvironmentName(Found found, string name) =>
        EnvName.IsMatch(found.Value) ? found.Value : throw new RulesException("\"" + name + "\" must be the name of an environment variable (the secret itself never goes in this file)", found.Line);

    internal string Mode { get; }

    internal string? OrganizationId { get; }

    internal List<DomainPattern> WebDomains { get; }

    internal List<DomainPattern> WebLinkDomains { get; }

    internal List<string> WebParameters { get; }

    internal List<string> AppSchemes { get; }

    internal List<PathPattern> AppPaths { get; }

    internal string OtherPaths { get; }

    internal List<ActionPattern> CustomActions { get; }

    internal TextRules.SecretRequestRules Requests { get; }

    internal TextRules.WordList WordList { get; }

    internal TextRules.ContactAllowances Contacts { get; }

    internal List<string> Placeholders { get; }

    /// <summary>The app's own text keys a message may show: exact, or a start followed by <c>*</c>.</summary>
    internal List<string> TranslationKeys { get; }

    internal List<string>? Languages { get; }

    internal List<string>? EmailDomains { get; }

    internal List<string>? Roles { get; }

    internal bool ApprovalTestMessages { get; }

    /// <summary>Whether a preview in a Live app waits for approval like a Live message.</summary>
    internal bool ApprovalLivePreviews { get; }

    /// <summary>Whether a renewal of what this signer signed, with nothing changed but its end, is signed without a second approval.</summary>
    internal bool ApprovalRenewUnchanged { get; }

    /// <summary>Whether taking a message away waits for a person like publishing one.</summary>
    internal bool ApprovalWithdrawals { get; }

    internal int ApprovalTimeoutHours { get; }

    internal string? WebhookUrl { get; }

    internal string? WebhookSecretEnv { get; }

    internal string? LinksBaseUrl { get; }

    internal string? LinksSlackWebhookEnv { get; }

    internal string? LinksNotifyWebhook { get; }

    /// <summary>The variable that holds the secret the notify webhook's call is signed with.</summary>
    internal string? LinksNotifySecretEnv { get; }

    /// <summary>The hosts the review page may fetch a message's images from.</summary>
    internal List<DomainPattern> LinksImageHosts { get; } = [];

    /// <summary>The most links one process sends in an hour.</summary>
    internal int LinksMaxPerHour { get; } = 30;

    internal int RequestsPerHour { get; }

    /// <summary>How many withdrawal notices a signer signs in an hour when the settings don't say. 0 in the settings: no limit.</summary>
    internal const int DefaultWithdrawalsPerHour = 60;

    /// <summary>How many withdrawal notices are signed in an hour; 0: no limit.</summary>
    internal int WithdrawalsPerHour { get; }

    /// <summary>The longest time a message is signed for at once, in days.</summary>
    internal int MaxDays { get; }

    /// <summary>The longest time before its start a message is signed, in days.</summary>
    internal int MaxStartDays { get; }

    /// <summary><c>delivery.max_per_day</c>: the most messages a day the signed delivery settings may allow.</summary>
    public int MaxPerDay { get; }

    /// <summary><c>delivery.max_per_week</c>.</summary>
    public int MaxPerWeek { get; }

    /// <summary><c>delivery.max_overlays_per_session</c>.</summary>
    public int MaxOverlaysPerSession { get; }

    /// <summary><c>delivery.allow_quiet_defaults_off</c>: whether signed settings may turn the built-in quiet words off.</summary>
    public bool AllowQuietDefaultsOff { get; }

    internal Dictionary<SigningKeyRole, List<string>>? Keys { get; }

    internal List<SigningPublicKey> PublicKeys { get; }

    private SigningRules(Node root, string source)
    {
        var data = TextData.Instance;
        var top = Reader.Map(root, string.Empty, ["version", "mode", "organization", "web", "app", "custom_actions", "text", "languages", "publishers", "approval", "limits", "delivery", "keys", "public_keys"]);
        var version = top.Text("version");
        if (version is not null && version.Value != "1")
        {
            throw new RulesException("\"version\" must be 1; a newer file needs a newer Clikgate SDK", version.Line);
        }
        Mode = top.OneOf("mode", ["rules", "approval", "automatic"], "rules");
        var org = top.Text("organization");
        if (org is not null && !OrganizationPattern.IsMatch(org.Value))
        {
            throw new RulesException("\"organization\" must be your organisation ID (org_…)", org.Line);
        }
        OrganizationId = org?.Value;

        var web = top.Group("web", ["domains", "link_domains", "parameters"]);
        DomainPattern ReadPattern(string value, int line, string name)
        {
            var pattern = Addresses.ReadDomainPattern(value)
                ?? throw new RulesException("\"" + value + "\" isn't a domain: write it in lowercase, like payease.com or \"*.payease.com\" (punycode for other scripts)", line);
            if (pattern.Subdomains && Addresses.IsSharedSuffix(pattern.Host))
            {
                throw new RulesException("\"" + value + "\" would cover every site under " + pattern.Host + ", which anybody can get a name on. List the hosts themselves", line);
            }
            return pattern;
        }
        var listedLinkDomains = web?.List("link_domains", ReadPattern);
        var linkDomains = listedLinkDomains ?? [];
        WebLinkDomains = linkDomains;
        WebDomains = web?.List("domains", (value, line, name) =>
        {
            var pattern = ReadPattern(value, line, name);
            // A wildcard covers hosts nobody named. One of them may be a host that Clikgate serves links on, so whoever
            // writes a wildcard says which those are, in the same file, even when the answer is none
            if (pattern.Subdomains && listedLinkDomains is null)
            {
                throw new RulesException("\"" + value + "\" allows every host under " + pattern.Host + ". Say which of your domains Clikgate serves links on: add \"link_domains\" under \"web\" (link_domains: [] when there is none)", line);
            }
            // Where a link on a Clikgate link domain leads is decided by Clikgate when it is opened
            if (Addresses.IsClikgateLinkHost(pattern.Host))
            {
                throw new RulesException("\"" + value + "\" is a Clikgate link domain. Its links go into a message as Clikgate link buttons, whose destination is signed; it can't be an allowed web domain", line);
            }
            // The same host can't be both. A wildcard may reach over a link domain: the link domain then wins
            if (linkDomains.Any(item => item.Host == pattern.Host && item.Subdomains == pattern.Subdomains))
            {
                throw new RulesException("\"" + value + "\" is in \"web.link_domains\" too. A domain is either one whose pages you serve yourself or one that Clikgate serves links on", line);
            }
            return pattern;
        }) ?? [];
        WebParameters = web?.List("parameters", (value, line, _) => ParameterName.IsMatch(value) ? value : throw new RulesException("\"" + value + "\" isn't a parameter name", line)) ?? [];

        var app = top.Group("app", ["schemes", "paths", "other_paths"]);
        AppSchemes = app?.List("schemes", (value, line, _) =>
        {
            if (!AppScheme.IsMatch(value))
            {
                throw new RulesException("\"" + value + "\" isn't an app link scheme: write it like payease", line);
            }
            if (data.UnsafeSchemes.Contains(value))
            {
                throw new RulesException("\"" + value + "\" can't be listed as your app's scheme", line);
            }
            return value;
        }) ?? [];
        AppPaths = app?.List("paths", (value, line, _) => Addresses.ReadPathPattern(value)
            ?? throw new RulesException("\"" + value + "\" isn't an app path: write it like /wallet/fund?amount= or /offers/*", line)) ?? [];
        OtherPaths = app?.OneOf("other_paths", ["allow", "refuse"], "allow") ?? "allow";

        CustomActions = top.List("custom_actions", (value, line, _) => Addresses.ReadActionPattern(value)
            ?? throw new RulesException("\"" + value + "\" isn't a custom action: write it like open_kyc or open_offer?offer_id=", line)) ?? [];

        var text = top.Group("text", ["secret_requests", "blocked_words", "allowed_phrases", "contact_details", "placeholders", "translation_keys"]);
        var requests = text?.Group("secret_requests", ["languages", "secret_words", "request_words"]);
        var requestLanguages = requests?.List("languages", (value, line, _) => data.RequestLanguages.Contains(value)
            ? value
            : throw new RulesException("there are no built-in lists for \"" + value + "\" (" + string.Join(", ", data.RequestLanguages) + "): use \"blocked_words\" for other languages", line)) ?? [.. data.RequestLanguages];
        var secretWords = requests?.List("secret_words", Words) ?? [];
        var requestWords = requests?.List("request_words", Words) ?? [];
        var blocked = text?.List("blocked_words", Words) ?? [];
        var allowedPhrases = text?.List("allowed_phrases", Words) ?? [];
        var contacts = text?.List("contact_details", (value, line, name) =>
        {
            var entry = Words(value, line, name);
            // A domain that Clikgate serves links on can't be allowed in text either
            var host = SigningText.AsciiLower(SigningText.TrimSpaces(entry));
            if (Addresses.IsHost(host) && (Addresses.IsClikgateLinkHost(host) || linkDomains.Any(item => Addresses.UnderDomain(host, item.Host))))
            {
                throw new RulesException("\"" + value + "\" is a domain that Clikgate serves links on. A link on it goes into a message as a Clikgate link button, whose destination is signed; it can't be allowed in text", line);
            }
            return entry;
        }) ?? [];
        Placeholders = text?.List("placeholders", (value, line, _) => data.Placeholders.Contains(value)
            ? value
            : throw new RulesException("\"" + value + "\" isn't a placeholder (" + string.Join(", ", data.Placeholders) + ")", line)) ?? [.. data.Placeholders];
        TranslationKeys = text?.List("translation_keys", (value, line, _) => TranslationKey.IsMatch(value)
            ? value
            : throw new RulesException("\"" + value + "\" isn't a text key of your app: write it like onboarding.title, or onboarding.* for every key that starts so", line)) ?? [];

        Languages = top.List("languages", (value, line, _) => Language.IsMatch(value) ? SigningText.AsciiLower(value) : throw new RulesException("\"" + value + "\" isn't a language code: write it like en, yo or en-NG", line));

        var publishers = top.Group("publishers", ["email_domains", "roles"]);
        EmailDomains = publishers?.List("email_domains", (value, line, _) => Addresses.IsHost(value) ? value : throw new RulesException("\"" + value + "\" isn't an email domain: write it in lowercase, like payease.com", line));
        Roles = publishers?.List("roles", (value, line, _) => RoleName.IsMatch(value) ? value : throw new RulesException("\"" + value + "\" isn't a role name", line));

        var approval = top.Group("approval", ["test_messages", "live_previews", "renew_unchanged", "withdrawals", "timeout_hours", "webhook", "links"]);
        var webhookGroup = approval?.Group("webhook", ["url", "secret_env"]);
        var linksGroup = approval?.Group("links", ["base_url", "slack_webhook_env", "notify_webhook", "notify_secret_env", "image_hosts", "max_per_hour"]);
        if (webhookGroup is not null)
        {
            var url = Required(webhookGroup, "url", "approval.webhook");
            WebhookUrl = HttpsUrl(url.Value, url.Line, "approval.webhook.url");
            WebhookSecretEnv = EnvironmentName(Required(webhookGroup, "secret_env", "approval.webhook"), "approval.webhook.secret_env");
        }
        if (linksGroup is not null)
        {
            var baseUrl = Required(linksGroup, "base_url", "approval.links");
            var slack = linksGroup.Text("slack_webhook_env");
            var notify = linksGroup.Text("notify_webhook");
            var notifySecret = linksGroup.Text("notify_secret_env");
            if (slack is null && notify is null)
            {
                throw new RulesException("\"approval.links\" needs \"slack_webhook_env\" or \"notify_webhook\": where the links are sent");
            }
            if (notify is not null && notifySecret is null)
            {
                throw new RulesException("\"approval.links.notify_webhook\" needs \"notify_secret_env\": the variable that holds the secret its calls are signed with", notify.Line);
            }
            LinksBaseUrl = HttpsUrl(baseUrl.Value, baseUrl.Line, "approval.links.base_url");
            LinksSlackWebhookEnv = slack is null ? null : EnvironmentName(slack, "approval.links.slack_webhook_env");
            LinksNotifyWebhook = notify is null ? null : HttpsUrl(notify.Value, notify.Line, "approval.links.notify_webhook");
            LinksNotifySecretEnv = notifySecret is null ? null : EnvironmentName(notifySecret, "approval.links.notify_secret_env");
            LinksImageHosts = linksGroup.List("image_hosts", ReadPattern) ?? [];
            LinksMaxPerHour = linksGroup.WholeNumber("max_per_hour", 1, 1000, 30);
        }
        if (WebhookUrl is not null && LinksBaseUrl is not null)
        {
            throw new RulesException("\"approval\" takes \"webhook\" or \"links\", not both");
        }

        var limits = top.Group("limits", ["requests_per_hour", "withdrawals_per_hour", "max_days", "max_start_days"]);
        var delivery = top.Group("delivery", ["max_per_day", "max_per_week", "max_overlays_per_session", "allow_quiet_defaults_off"]);
        var keysGroup = top.Group("keys", ["live", "backup", "test"]);
        string Reference(string value, int line, string name)
        {
            if (value.StartsWith("cgsk_", StringComparison.Ordinal))
            {
                throw new RulesException("\"" + name + "\" holds a secret key. Never put a secret key in this file: use the environment or your secrets manager, and replace this key", line);
            }
            return VaultReference.IsMatch(value) ? value : throw new RulesException("\"" + name + "\" must be a key vault reference (gcp-kms://, aws-kms:// or azure-kv://)", line);
        }
        if (keysGroup is not null)
        {
            Keys = new Dictionary<SigningKeyRole, List<string>>
            {
                [SigningKeyRole.Live] = keysGroup.List("live", Reference) ?? [],
                [SigningKeyRole.Backup] = keysGroup.List("backup", Reference) ?? [],
                [SigningKeyRole.Test] = keysGroup.List("test", Reference) ?? [],
            };
        }
        PublicKeys = top.List("public_keys", (value, line, _) =>
        {
            try
            {
                return SigningKeys.ParsePublicKey(value);
            }
            catch (KeyException e)
            {
                throw new RulesException("\"public_keys\": " + e.Message, line);
            }
        }) ?? [];

        Requests = TextRules.MakeSecretRequestRules(requestLanguages, secretWords, requestWords);
        WordList = TextRules.MakeWordList(blocked, allowedPhrases);
        Contacts = TextRules.MakeContactAllowances(contacts, WebDomains.Select(p => p.ToString()));
        ApprovalTestMessages = approval?.Flag("test_messages", false) ?? false;
        ApprovalLivePreviews = approval?.Flag("live_previews", true) ?? true;
        ApprovalRenewUnchanged = approval?.Flag("renew_unchanged", true) ?? true;
        ApprovalWithdrawals = approval?.Flag("withdrawals", false) ?? false;
        ApprovalTimeoutHours = approval?.WholeNumber("timeout_hours", 1, 720, 72) ?? 72;
        RequestsPerHour = limits?.WholeNumber("requests_per_hour", 0, 1_000_000, 0) ?? 0;
        WithdrawalsPerHour = limits?.WholeNumber("withdrawals_per_hour", 0, 1_000_000, DefaultWithdrawalsPerHour) ?? DefaultWithdrawalsPerHour;
        MaxDays = limits?.WholeNumber("max_days", 1, 90, 90) ?? 90;
        MaxStartDays = limits?.WholeNumber("max_start_days", 0, 365, 30) ?? 30;
        MaxPerDay = delivery?.WholeNumber("max_per_day", 1, Documents.MaxPerDay, Documents.MaxPerDay) ?? Documents.MaxPerDay;
        MaxPerWeek = delivery?.WholeNumber("max_per_week", 1, Documents.MaxPerWeek, Documents.MaxPerWeek) ?? Documents.MaxPerWeek;
        MaxOverlaysPerSession = delivery?.WholeNumber("max_overlays_per_session", 1, Documents.MaxOverlaysPerSession, Documents.MaxOverlaysPerSession) ?? Documents.MaxOverlaysPerSession;
        AllowQuietDefaultsOff = delivery?.Flag("allow_quiet_defaults_off", false) ?? false;
        Source = source;
    }

    /// <summary>Parses the text of a settings file. Throws <see cref="RulesException"/> with the line of the first problem.</summary>
    public static SigningRules Parse(string yaml)
    {
        if (!SigningBytes.IsWellFormed(yaml))
        {
            throw new RulesException("the settings must be UTF-8 text");
        }
        return new(new YamlParser(Lines(yaml)).Document(), "sha256:" + SigningBytes.HexEncode(SigningBytes.Sha256(SigningBytes.Utf8(yaml))));
    }

    /// <summary>Parses the bytes of a settings file. Bytes that aren't valid UTF-8 stop the load.</summary>
    public static SigningRules Parse(byte[] yaml)
    {
        var text = SigningBytes.Utf8Decode(yaml) ?? throw new RulesException("the settings must be UTF-8 text");
        return new(new YamlParser(Lines(text)).Document(), "sha256:" + SigningBytes.HexEncode(SigningBytes.Sha256(yaml)));
    }

    /// <summary>
    /// Settings given in code, in the shape of the file. A null value is a setting that wasn't given. They are named by
    /// <c>sha256:</c> and the SHA-256 of the canonical JSON of what was given.
    /// </summary>
    public static SigningRules FromMap(IDictionary settings)
    {
        // Checked first, so that the digest is only ever made of settings that read
        var tree = FromObject(settings, string.Empty);
        _ = new SigningRules(tree, string.Empty);
        string written;
        try
        {
            written = CanonicalJson.Write(Given(settings));
        }
        catch (CanonicalException)
        {
            throw new RulesException("the settings hold a value that has no canonical form (a control character, or half of a pair)");
        }
        return new(tree, "sha256:" + SigningBytes.HexEncode(SigningBytes.Sha256(SigningBytes.Utf8(written))));
    }

    /// <summary>Settings given in code as plain JSON values, without what wasn't given.</summary>
    private static object? Given(object? value)
    {
        switch (value)
        {
            case string or bool:
                return value;
            case IDictionary map:
                var output = new Dictionary<string, object?>(StringComparer.Ordinal);
                foreach (DictionaryEntry e in map)
                {
                    if (e.Value is not null)
                    {
                        output[Convert.ToString(e.Key, CultureInfo.InvariantCulture) ?? string.Empty] = Given(e.Value);
                    }
                }
                return output;
            case IEnumerable list:
                var items = new List<object?>();
                foreach (var item in list)
                {
                    if (item is not null)
                    {
                        items.Add(Given(item));
                    }
                }
                return items;
            default:
                return Js.Whole(value);
        }
    }

    /// <summary>The built-in rules: what applies when no settings file is given.</summary>
    public static SigningRules BuiltIn() => new(Node.Map([], 0), "built-in");

    /// <summary><c>built-in</c>, or <c>sha256:&lt;hex&gt;</c> of the settings as given.</summary>
    public string Source { get; }

    /// <summary><c>rules</c>, <c>approval</c> or <c>automatic</c>.</summary>
    public string RulesMode => Mode;

    /// <summary>The organisation the settings name, or null.</summary>
    public string? Organization => OrganizationId;

    internal bool HasApprovalChannel => WebhookUrl is not null || LinksBaseUrl is not null;

    private static List<object?> Objects<T>(IEnumerable<T> items) => items.Select(i => (object?)i).ToList();

    /// <summary>The settings as plain data, in the shape of the file, with every default filled in.</summary>
    public Dictionary<string, object?> Summary() => new(StringComparer.Ordinal)
    {
        ["mode"] = Mode,
        ["organization"] = OrganizationId,
        ["web"] = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["domains"] = Objects(WebDomains.Select(d => d.ToString())),
            ["link_domains"] = Objects(WebLinkDomains.Select(d => d.ToString())),
            ["parameters"] = Objects(WebParameters),
        },
        ["app"] = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["schemes"] = Objects(AppSchemes),
            ["paths"] = AppPaths.Select(p => (object?)new Dictionary<string, object?>(StringComparer.Ordinal) { ["segments"] = Objects(p.Segments), ["parameters"] = Objects(p.Parameters) }).ToList(),
            ["other_paths"] = OtherPaths,
        },
        ["custom_actions"] = CustomActions.Select(a => (object?)a.ToMap()).ToList(),
        ["placeholders"] = Objects(Placeholders),
        ["translation_keys"] = Objects(TranslationKeys),
        ["languages"] = Languages is null ? null : Objects(Languages),
        ["publishers"] = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["email_domains"] = EmailDomains is null ? null : Objects(EmailDomains),
            ["roles"] = Roles is null ? null : Objects(Roles),
        },
        ["approval"] = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["test_messages"] = ApprovalTestMessages,
            ["live_previews"] = ApprovalLivePreviews,
            ["timeout_hours"] = (long)ApprovalTimeoutHours,
            ["webhook"] = WebhookUrl is null ? null : new Dictionary<string, object?>(StringComparer.Ordinal) { ["url"] = WebhookUrl, ["secret_env"] = WebhookSecretEnv },
            ["links"] = LinksBaseUrl is null ? null : new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["base_url"] = LinksBaseUrl,
                ["slack_webhook_env"] = LinksSlackWebhookEnv,
                ["notify_webhook"] = LinksNotifyWebhook,
                ["notify_secret_env"] = LinksNotifySecretEnv,
                ["image_hosts"] = Objects(LinksImageHosts.Select(d => d.ToString())),
                ["max_per_hour"] = (long)LinksMaxPerHour,
            },
        },
        ["limits"] = new Dictionary<string, object?>(StringComparer.Ordinal) { ["requests_per_hour"] = (long)RequestsPerHour, ["max_days"] = (long)MaxDays, ["max_start_days"] = (long)MaxStartDays },
        ["keys"] = Keys is null ? null : new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["live"] = Objects(Keys[SigningKeyRole.Live]),
            ["backup"] = Objects(Keys[SigningKeyRole.Backup]),
            ["test"] = Objects(Keys[SigningKeyRole.Test]),
        },
        ["public_keys"] = Objects(PublicKeys.Select(k => k.Text)),
    };
}
