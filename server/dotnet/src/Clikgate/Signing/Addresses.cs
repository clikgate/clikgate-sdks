using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;

namespace Clikgate.Signing;

/// <summary>A parameter of an address: <c>name=value</c>.</summary>
public sealed record AddressParameter(string Name, string Value)
{
    internal Dictionary<string, object?> ToMap() => new(StringComparer.Ordinal) { ["name"] = Name, ["value"] = Value };
}

/// <summary>A web address as read.</summary>
public sealed record WebAddress(string Host, string Path, IReadOnlyList<AddressParameter> Parameters, string? Fragment)
{
    internal Dictionary<string, object?> ToMap() => new(StringComparer.Ordinal)
    {
        ["host"] = Host,
        ["path"] = Path,
        ["parameters"] = Parameters.Select(p => (object?)p.ToMap()).ToList(),
        ["fragment"] = Fragment,
    };
}

/// <summary>An app path as read: segments and parameters.</summary>
public sealed record AppPath(IReadOnlyList<string> Segments, IReadOnlyList<AddressParameter> Parameters)
{
    internal Dictionary<string, object?> ToMap() => new(StringComparer.Ordinal)
    {
        ["segments"] = Segments.Select(s => (object?)s).ToList(),
        ["parameters"] = Parameters.Select(p => (object?)p.ToMap()).ToList(),
    };
}

/// <summary>An address that was read, or why not.</summary>
public sealed class AddressRead<T>
    where T : class
{
    internal AddressRead(T? value, string? problem)
    {
        Value = value;
        Problem = problem;
    }

    /// <summary>True when it was read.</summary>
    public bool Ok => Problem is null;

    /// <summary>The address.</summary>
    public T? Value { get; }

    /// <summary><c>too_long</c>, <c>characters</c>, <c>not_https</c>, <c>user</c>, <c>port</c>, <c>host</c>, <c>path</c>, <c>parameters</c>, <c>fragment</c> or <c>scheme</c>.</summary>
    public string? Problem { get; }
}

/// <summary><c>payease.com</c> (that host only) or <c>*.payease.com</c> (every host under it).</summary>
public sealed record DomainPattern(string Host, bool Subdomains)
{
    /// <inheritdoc/>
    public override string ToString() => Subdomains ? "*." + Host : Host;
}

/// <summary>A listed app path: <c>/wallet/fund?amount=&amp;source=</c>.</summary>
public sealed record PathPattern(IReadOnlyList<string> Segments, IReadOnlyList<string> Parameters);

/// <summary>A listed custom action: <c>open_kyc</c> or <c>open_offer?offer_id=</c>.</summary>
public sealed record ActionPattern(string Key, IReadOnlyList<string> Values)
{
    internal Dictionary<string, object?> ToMap() => new(StringComparer.Ordinal) { ["key"] = Key, ["values"] = Values.Select(v => (object?)v).ToList() };
}

/// <summary>One strict reader for web addresses, app paths and app links, and the patterns the rules file lists.</summary>
public static class Addresses
{
    /// <summary>The longest address.</summary>
    public const int MaxLength = 2000;

    private static readonly Regex Unreserved = new("^[A-Za-z0-9._~-]+\\z", RegexOptions.CultureInvariant);
    private static readonly Regex Placeholder = new("^\\{[a-z_]{1,40}\\}", RegexOptions.CultureInvariant);
    private static readonly Regex Label = new("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\z", RegexOptions.CultureInvariant);
    private static readonly Regex LastLabel = new("^[a-z]([a-z0-9-]{0,61}[a-z0-9])?\\z", RegexOptions.CultureInvariant);
    private static readonly Regex Name = new("^[A-Za-z0-9._~-]{1,100}\\z", RegexOptions.CultureInvariant);
    private const string WebPathChars = "._~!$&'()*+,;=:@/-";
    private const string WebValueChars = "._~!$'()*+,;:@/?-";
    private const string AppValueChars = "._~+-";
    private static readonly Regex Scheme = new("^([a-z][a-z0-9+.-]{0,31})://", RegexOptions.CultureInvariant);
    internal static readonly Regex CustomActionKey = new("^[a-z][a-z0-9_]{0,59}\\z", RegexOptions.CultureInvariant);

    private static AddressRead<T> Fail<T>(string problem)
        where T : class => new(null, problem);

    /// <summary>A host name: lowercase ASCII labels joined by dots, at least two, the last one not a number.</summary>
    public static bool IsHost(string host)
    {
        if (host.Length < 1 || host.Length > 253)
        {
            return false;
        }
        var labels = host.Split('.');
        if (labels.Length < 2)
        {
            return false;
        }
        for (var i = 0; i < labels.Length; i++)
        {
            if (!(i == labels.Length - 1 ? LastLabel : Label).IsMatch(labels[i]))
            {
                return false;
            }
        }
        return true;
    }

    private static bool IsHex(char c) => (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');

    private static bool AlphaNumeric(char c) => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');

    private static bool Component(string text, string plain, bool placeholders, string notEscaped)
    {
        var bytes = new List<byte>();
        for (var i = 0; i < text.Length;)
        {
            var c = text[i];
            if (c == '%')
            {
                if (i + 3 > text.Length || !IsHex(text[i + 1]) || !IsHex(text[i + 2]))
                {
                    return false;
                }
                var value = int.Parse(text.Substring(i + 1, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                if (value < 0x20 || value == 0x7f || (value < 0x80 && notEscaped.IndexOf((char)value) >= 0))
                {
                    return false;
                }
                bytes.Add((byte)value);
                i += 3;
            }
            else if (c == '{' && placeholders)
            {
                var match = Placeholder.Match(text.Substring(i));
                if (!match.Success)
                {
                    return false;
                }
                bytes.Add(0x78);
                i += match.Length;
            }
            else if (AlphaNumeric(c) || plain.IndexOf(c) >= 0)
            {
                bytes.Add((byte)c);
                i++;
            }
            else
            {
                return false;
            }
        }
        return SigningBytes.Utf8Decode(bytes.ToArray()) is not null;
    }

    private static List<AddressParameter>? Parameters(string query, string plainValue)
    {
        if (query.Length == 0)
        {
            return null;
        }
        var output = new List<AddressParameter>();
        foreach (var pair in query.Split('&'))
        {
            var equals = pair.IndexOf('=');
            var name = equals < 0 ? pair : pair.Substring(0, equals);
            var value = equals < 0 ? string.Empty : pair.Substring(equals + 1);
            if (!Name.IsMatch(name) || output.Any(p => p.Name == name) || !Component(value, plainValue, true, string.Empty))
            {
                return null;
            }
            output.Add(new AddressParameter(name, value));
        }
        return output;
    }

    private static bool Printable(string text) => text.All(c => c >= 0x21 && c <= 0x7e);

    /// <summary>Reads a web address: <c>https://</c>, a host, optional path, parameters and fragment.</summary>
    public static AddressRead<WebAddress> ReadWebAddress(string text)
    {
        if (text.Length > MaxLength)
        {
            return Fail<WebAddress>("too_long");
        }
        if (!Printable(text) || text.IndexOf('\\') >= 0)
        {
            return Fail<WebAddress>("characters");
        }
        if (!text.StartsWith("https://", StringComparison.Ordinal))
        {
            return Fail<WebAddress>("not_https");
        }
        var rest = text.Substring(8);
        var hostEnd = rest.IndexOfAny(['/', '?', '#']);
        var authority = hostEnd < 0 ? rest : rest.Substring(0, hostEnd);
        if (authority.IndexOf('@') >= 0)
        {
            return Fail<WebAddress>("user");
        }
        if (authority.IndexOf(':') >= 0)
        {
            return Fail<WebAddress>("port");
        }
        if (!IsHost(authority))
        {
            return Fail<WebAddress>("host");
        }
        var tail = hostEnd < 0 ? string.Empty : rest.Substring(hostEnd);
        string? fragment = null;
        var hash = tail.IndexOf('#');
        if (hash >= 0)
        {
            fragment = tail.Substring(hash + 1);
            tail = tail.Substring(0, hash);
            if (fragment.Length > 0 && !Unreserved.IsMatch(fragment))
            {
                return Fail<WebAddress>("fragment");
            }
        }
        var list = new List<AddressParameter>();
        var question = tail.IndexOf('?');
        if (question >= 0)
        {
            var parsed = Parameters(tail.Substring(question + 1), WebValueChars);
            if (parsed is null)
            {
                return Fail<WebAddress>("parameters");
            }
            list = parsed;
            tail = tail.Substring(0, question);
        }
        if (tail.Length > 0)
        {
            if (!Component(tail, WebPathChars, false, "/\\.") || tail.Split('/').Any(s => s is "." or ".."))
            {
                return Fail<WebAddress>("path");
            }
        }
        return new AddressRead<WebAddress>(new WebAddress(authority, tail, list, fragment), null);
    }

    private static AddressRead<AppPath> ReadPathAndQuery(string text)
    {
        var question = text.IndexOf('?');
        var path = question < 0 ? text : text.Substring(0, question);
        var list = new List<AddressParameter>();
        if (question >= 0)
        {
            var parsed = Parameters(text.Substring(question + 1), AppValueChars);
            if (parsed is null)
            {
                return Fail<AppPath>("parameters");
            }
            list = parsed;
        }
        if (!path.StartsWith("/", StringComparison.Ordinal))
        {
            return Fail<AppPath>("path");
        }
        var segments = path == "/" ? [] : path.Substring(1).Split('/');
        if (segments.Any(s => !Unreserved.IsMatch(s) || s is "." or ".."))
        {
            return Fail<AppPath>("path");
        }
        return new AddressRead<AppPath>(new AppPath(segments, list), null);
    }

    /// <summary>Reads an app path: <c>/segment/segment?name=value&amp;…</c>.</summary>
    public static AddressRead<AppPath> ReadAppPath(string text)
    {
        if (text.Length > MaxLength)
        {
            return Fail<AppPath>("too_long");
        }
        if (!Printable(text) || text.IndexOf('\\') >= 0 || text.IndexOf('#') >= 0)
        {
            return Fail<AppPath>("characters");
        }
        return ReadPathAndQuery(text);
    }

    /// <summary>The scheme of <c>scheme://…</c>, or null.</summary>
    public static string? SchemeOf(string text)
    {
        var match = Scheme.Match(text);
        return match.Success ? match.Groups[1].Value : null;
    }

    /// <summary>Reads an app link <c>scheme://a/b?x=1</c> as the app path <c>/a/b?x=1</c>.</summary>
    public static AddressRead<AppPath> ReadAppLink(string text)
    {
        if (text.Length > MaxLength)
        {
            return Fail<AppPath>("too_long");
        }
        if (!Printable(text) || text.IndexOf('\\') >= 0 || text.IndexOf('#') >= 0)
        {
            return Fail<AppPath>("characters");
        }
        var scheme = SchemeOf(text);
        if (scheme is null)
        {
            return Fail<AppPath>("scheme");
        }
        var rest = text.Substring(scheme.Length + 3);
        if (rest.Length == 0 || rest.StartsWith("/", StringComparison.Ordinal) || rest.StartsWith("?", StringComparison.Ordinal))
        {
            return Fail<AppPath>("path");
        }
        return ReadPathAndQuery("/" + rest);
    }

    /// <summary>Reads a domain pattern, or null.</summary>
    public static DomainPattern? ReadDomainPattern(string text)
    {
        var subdomains = text.StartsWith("*.", StringComparison.Ordinal);
        var host = subdomains ? text.Substring(2) : text;
        return IsHost(host) ? new DomainPattern(host, subdomains) : null;
    }

    /// <summary>True when a host matches one of the patterns.</summary>
    public static bool DomainAllowed(string host, IEnumerable<DomainPattern> patterns) =>
        patterns.Any(p => p.Subdomains ? host.EndsWith("." + p.Host, StringComparison.Ordinal) : host == p.Host);

    private static List<string>? ReadNames(string text)
    {
        if (text == "*")
        {
            return ["*"];
        }
        var names = new List<string>();
        foreach (var part in text.Split('&'))
        {
            var name = part.EndsWith("=", StringComparison.Ordinal) ? part.Substring(0, part.Length - 1) : part;
            if (!Name.IsMatch(name) || names.Contains(name))
            {
                return null;
            }
            names.Add(name);
        }
        return names;
    }

    /// <summary>Reads a path pattern, or null.</summary>
    public static PathPattern? ReadPathPattern(string text)
    {
        var question = text.IndexOf('?');
        var path = question < 0 ? text : text.Substring(0, question);
        var names = question < 0 ? [] : ReadNames(text.Substring(question + 1));
        if (names is null || !path.StartsWith("/", StringComparison.Ordinal))
        {
            return null;
        }
        var segments = path == "/" ? [] : path.Substring(1).Split('/');
        for (var i = 0; i < segments.Length; i++)
        {
            var segment = segments[i];
            if (segment == "**")
            {
                if (i != segments.Length - 1)
                {
                    return null;
                }
            }
            else if (segment != "*" && (!Unreserved.IsMatch(segment) || segment is "." or ".."))
            {
                return null;
            }
        }
        return new PathPattern(segments, names);
    }

    private static bool PathMatches(IReadOnlyList<string> segments, PathPattern pattern)
    {
        var last = pattern.Segments.Count == 0 ? null : pattern.Segments[pattern.Segments.Count - 1];
        if (last == "**")
        {
            if (segments.Count < pattern.Segments.Count)
            {
                return false;
            }
        }
        else if (segments.Count != pattern.Segments.Count)
        {
            return false;
        }
        for (var i = 0; i < pattern.Segments.Count; i++)
        {
            var expected = pattern.Segments[i];
            if (expected == "**")
            {
                return true;
            }
            if (expected != "*" && expected != segments[i])
            {
                return false;
            }
        }
        return true;
    }

    /// <summary>The parameter names a path may carry, from every pattern it matches; null when it matches none.</summary>
    public static List<string>? PathParameters(IReadOnlyList<string> segments, IEnumerable<PathPattern> patterns)
    {
        List<string>? names = null;
        foreach (var pattern in patterns)
        {
            if (!PathMatches(segments, pattern))
            {
                continue;
            }
            names ??= [];
            foreach (var name in pattern.Parameters)
            {
                if (!names.Contains(name))
                {
                    names.Add(name);
                }
            }
        }
        return names;
    }

    /// <summary>Reads a custom action entry, or null.</summary>
    public static ActionPattern? ReadActionPattern(string text)
    {
        var question = text.IndexOf('?');
        var key = question < 0 ? text : text.Substring(0, question);
        var values = question < 0 ? [] : ReadNames(text.Substring(question + 1));
        return values is null || !CustomActionKey.IsMatch(key) ? null : new ActionPattern(key, values);
    }

    internal static int DigitCount(string segment) => segment.Count(c => c >= '0' && c <= '9');
}
