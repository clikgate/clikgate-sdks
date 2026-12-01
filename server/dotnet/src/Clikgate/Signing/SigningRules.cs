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
    : Exception(line > 0 ? "signing settings, line " + line.ToString(CultureInfo.InvariantCulture) + ": " + message : "signing settings: " + message)
{
    /// <summary>The line, or 0.</summary>
    public int Line { get; } = line;
}

/// <summary>
/// The settings file, <c>clikgate-signing.yaml</c>: a small, strict subset of YAML read by this parser and no other,
/// then checked against the one schema. An unknown setting or a construct outside the subset stops the load, with the
/// line. Make it with <see cref="Parse"/>, <see cref="FromMap"/> or <see cref="BuiltIn"/>.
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

    private static string TrimEnd(string text)
    {
        var end = text.Length;
        while (end > 0 && Js.IsJsSpace(text[end - 1]))
        {
            end--;
        }
        return text.Substring(0, end);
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
            while (indent < whole.Length && Js.IsJsSpace(whole[indent]))
            {
                indent++;
            }
            if (whole.Substring(0, indent).IndexOf('\t') >= 0)
            {
                throw new RulesException("indent with spaces, not tabs", number);
            }
            var content = TrimEnd(WithoutComment(whole.Substring(indent), number));
            if (content.Length == 0)
            {
                continue;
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
        var inner = Js.Trim(text.Substring(1, text.Length - 2));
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
                var item = Js.Trim(inner.Substring(at, end - at));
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
            if (Js.Trim(inner.Substring(at)).Length == 0)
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
                var value = Js.Trim(line.Text.Substring(1));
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
                var value = Js.Trim(match.Groups[2].Success ? match.Groups[2].Value : string.Empty);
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

    private static readonly Regex VaultReference = new("^(gcp-kms|aws-kms|azure-kv)://\\S+\\z", RegexOptions.CultureInvariant);
    private static readonly string[] UnsafeSchemes = ["http", "https", "javascript", "data", "file", "vbscript", "about", "blob", "content", "intent", "tel", "sms", "smsto", "mailto", "geo", "market", "itms", "itms-apps", "ws", "wss", "ftp"];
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
                var plain = Regex.Replace(e.Key, "[_-]", string.Empty).ToLowerInvariant();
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
        if (Js.Trim(value).Length == 0 || value.Length > 200)
        {
            throw new RulesException("\"" + name + "\" entries are 1 to 200 characters", line);
        }
        return value;
    }

    private static string HttpsUrl(string value, int line, string name)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri))
        {
            throw new RulesException("\"" + name + "\" must be an https address", line);
        }
        if (uri.Scheme != "https" || uri.UserInfo.Length > 0)
        {
            throw new RulesException("\"" + name + "\" must be an https address without a user name", line);
        }
        return value;
    }

    private static Found Required(Reader group, string key, string where) => group.Text(key) ?? throw new RulesException("\"" + where + "." + key + "\" is needed");

    private static string EnvironmentName(Found found, string name) =>
        EnvName.IsMatch(found.Value) ? found.Value : throw new RulesException("\"" + name + "\" must be the name of an environment variable (the secret itself never goes in this file)", found.Line);

    internal string Mode { get; }

    internal string? OrganizationId { get; }

    internal List<DomainPattern> WebDomains { get; }

    internal List<string> WebParameters { get; }

    internal List<string> AppSchemes { get; }

    internal List<PathPattern> AppPaths { get; }

    internal string OtherPaths { get; }

    internal List<ActionPattern> CustomActions { get; }

    internal TextRules.SecretRequestRules Requests { get; }

    internal TextRules.WordList WordList { get; }

    internal TextRules.ContactAllowances Contacts { get; }

    internal List<string> Placeholders { get; }

    internal List<string>? Languages { get; }

    internal List<string>? EmailDomains { get; }

    internal List<string>? Roles { get; }

    internal bool ApprovalTestMessages { get; }

    internal int ApprovalTimeoutHours { get; }

    internal string? WebhookUrl { get; }

    internal string? WebhookSecretEnv { get; }

    internal string? LinksBaseUrl { get; }

    internal string? LinksSlackWebhookEnv { get; }

    internal string? LinksNotifyWebhook { get; }

    internal int RequestsPerHour { get; }

    internal Dictionary<SigningKeyRole, List<string>>? Keys { get; }

    internal List<SigningPublicKey> PublicKeys { get; }

    private SigningRules(Node root, string source)
    {
        var data = TextData.Instance;
        var top = Reader.Map(root, string.Empty, ["version", "mode", "organization", "web", "app", "custom_actions", "text", "languages", "publishers", "approval", "limits", "keys", "public_keys"]);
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

        var web = top.Group("web", ["domains", "parameters"]);
        WebDomains = web?.List("domains", (value, line, _) => Addresses.ReadDomainPattern(value)
            ?? throw new RulesException("\"" + value + "\" isn't a domain: write it in lowercase, like payease.com or \"*.payease.com\" (punycode for other scripts)", line)) ?? [];
        WebParameters = web?.List("parameters", (value, line, _) => ParameterName.IsMatch(value) ? value : throw new RulesException("\"" + value + "\" isn't a parameter name", line)) ?? [];

        var app = top.Group("app", ["schemes", "paths", "other_paths"]);
        AppSchemes = app?.List("schemes", (value, line, _) =>
        {
            if (!AppScheme.IsMatch(value))
            {
                throw new RulesException("\"" + value + "\" isn't an app link scheme: write it like payease", line);
            }
            if (Array.IndexOf(UnsafeSchemes, value) >= 0)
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

        var text = top.Group("text", ["secret_requests", "blocked_words", "allowed_phrases", "contact_details", "placeholders"]);
        var requests = text?.Group("secret_requests", ["languages", "secret_words", "request_words"]);
        var requestLanguages = requests?.List("languages", (value, line, _) => data.RequestLanguages.Contains(value)
            ? value
            : throw new RulesException("there are no built-in lists for \"" + value + "\" (" + string.Join(", ", data.RequestLanguages) + "): use \"blocked_words\" for other languages", line)) ?? [.. data.RequestLanguages];
        var secretWords = requests?.List("secret_words", Words) ?? [];
        var requestWords = requests?.List("request_words", Words) ?? [];
        var blocked = text?.List("blocked_words", Words) ?? [];
        var allowedPhrases = text?.List("allowed_phrases", Words) ?? [];
        var contacts = text?.List("contact_details", Words) ?? [];
        Placeholders = text?.List("placeholders", (value, line, _) => data.Placeholders.Contains(value)
            ? value
            : throw new RulesException("\"" + value + "\" isn't a placeholder (" + string.Join(", ", data.Placeholders) + ")", line)) ?? [.. data.Placeholders];

        Languages = top.List("languages", (value, line, _) => Language.IsMatch(value) ? value.ToLowerInvariant() : throw new RulesException("\"" + value + "\" isn't a language code: write it like en, yo or en-NG", line));

        var publishers = top.Group("publishers", ["email_domains", "roles"]);
        EmailDomains = publishers?.List("email_domains", (value, line, _) => Addresses.IsHost(value) ? value : throw new RulesException("\"" + value + "\" isn't an email domain: write it in lowercase, like payease.com", line));
        Roles = publishers?.List("roles", (value, line, _) => RoleName.IsMatch(value) ? value : throw new RulesException("\"" + value + "\" isn't a role name", line));

        var approval = top.Group("approval", ["test_messages", "timeout_hours", "webhook", "links"]);
        var webhookGroup = approval?.Group("webhook", ["url", "secret_env"]);
        var linksGroup = approval?.Group("links", ["base_url", "slack_webhook_env", "notify_webhook"]);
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
            if (slack is null && notify is null)
            {
                throw new RulesException("\"approval.links\" needs \"slack_webhook_env\" or \"notify_webhook\": where the links are sent");
            }
            LinksBaseUrl = HttpsUrl(baseUrl.Value, baseUrl.Line, "approval.links.base_url");
            LinksSlackWebhookEnv = slack is null ? null : EnvironmentName(slack, "approval.links.slack_webhook_env");
            LinksNotifyWebhook = notify is null ? null : HttpsUrl(notify.Value, notify.Line, "approval.links.notify_webhook");
        }
        if (WebhookUrl is not null && LinksBaseUrl is not null)
        {
            throw new RulesException("\"approval\" takes \"webhook\" or \"links\", not both");
        }

        var limits = top.Group("limits", ["requests_per_hour"]);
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
        ApprovalTimeoutHours = approval?.WholeNumber("timeout_hours", 1, 720, 72) ?? 72;
        RequestsPerHour = limits?.WholeNumber("requests_per_hour", 0, 1_000_000, 0) ?? 0;
        Source = source;
    }

    /// <summary>Parses the text of a settings file. Throws <see cref="RulesException"/> with the line of the first problem.</summary>
    public static SigningRules Parse(string yaml) =>
        new(new YamlParser(Lines(yaml)).Document(), "sha256:" + SigningBytes.HexEncode(SigningBytes.Sha256(SigningBytes.Utf8(yaml))));

    /// <summary>Settings given in code, in the shape of the file.</summary>
    public static SigningRules FromMap(IDictionary settings) =>
        new(FromObject(settings, string.Empty), "sha256:" + SigningBytes.HexEncode(SigningBytes.Sha256(SigningBytes.Utf8(SigningJson.Stringify(settings)))));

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
        ["web"] = new Dictionary<string, object?>(StringComparer.Ordinal) { ["domains"] = Objects(WebDomains.Select(d => d.ToString())), ["parameters"] = Objects(WebParameters) },
        ["app"] = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["schemes"] = Objects(AppSchemes),
            ["paths"] = AppPaths.Select(p => (object?)new Dictionary<string, object?>(StringComparer.Ordinal) { ["segments"] = Objects(p.Segments), ["parameters"] = Objects(p.Parameters) }).ToList(),
            ["other_paths"] = OtherPaths,
        },
        ["custom_actions"] = CustomActions.Select(a => (object?)a.ToMap()).ToList(),
        ["placeholders"] = Objects(Placeholders),
        ["languages"] = Languages is null ? null : Objects(Languages),
        ["publishers"] = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["email_domains"] = EmailDomains is null ? null : Objects(EmailDomains),
            ["roles"] = Roles is null ? null : Objects(Roles),
        },
        ["approval"] = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["test_messages"] = ApprovalTestMessages,
            ["timeout_hours"] = (long)ApprovalTimeoutHours,
            ["webhook"] = WebhookUrl is null ? null : new Dictionary<string, object?>(StringComparer.Ordinal) { ["url"] = WebhookUrl, ["secret_env"] = WebhookSecretEnv },
            ["links"] = LinksBaseUrl is null ? null : new Dictionary<string, object?>(StringComparer.Ordinal) { ["base_url"] = LinksBaseUrl, ["slack_webhook_env"] = LinksSlackWebhookEnv, ["notify_webhook"] = LinksNotifyWebhook },
        },
        ["limits"] = new Dictionary<string, object?>(StringComparer.Ordinal) { ["requests_per_hour"] = (long)RequestsPerHour },
        ["keys"] = Keys is null ? null : new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["live"] = Objects(Keys[SigningKeyRole.Live]),
            ["backup"] = Objects(Keys[SigningKeyRole.Backup]),
            ["test"] = Objects(Keys[SigningKeyRole.Test]),
        },
        ["public_keys"] = Objects(PublicKeys.Select(k => k.Text)),
    };
}
