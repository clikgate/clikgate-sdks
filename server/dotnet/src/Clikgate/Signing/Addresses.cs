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

/// <summary>The address of a service the settings name: a web address with an optional port and no fragment.</summary>
public sealed record ServiceAddress(string Host, int? Port, string Path, IReadOnlyList<AddressParameter> Parameters);

/// <summary>An app link in its web form: its host, the path handed to the app, and that path as read.</summary>
public sealed record HttpsAppLink(string Host, string Path, AppPath App);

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

    private static List<AddressParameter>? Parameters(string query, string plainValue, string notEscaped)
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
            if (!Name.IsMatch(name) || output.Any(p => p.Name == name) || !Component(value, plainValue, true, notEscaped))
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
        // Printable ASCII only. Checked before the length, so that the length is counted of ASCII characters
        if (!Printable(text) || text.IndexOf('\\') >= 0)
        {
            return Fail<WebAddress>("characters");
        }
        if (text.Length > MaxLength)
        {
            return Fail<WebAddress>("too_long");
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
            var parsed = Parameters(tail.Substring(question + 1), WebValueChars, string.Empty);
            if (parsed is null)
            {
                return Fail<WebAddress>("parameters");
            }
            list = parsed;
            tail = tail.Substring(0, question);
        }
        if (tail.Length > 0)
        {
            var segments = tail.Split('/');
            // No empty segment but a first or last one: "//host" at the start of a path is how an open redirect is written
            if (!Component(tail, WebPathChars, false, "/\\.") || segments.Where((segment, index) => segment is "." or ".." || (segment.Length == 0 && index != 0 && index != segments.Length - 1)).Any())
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
            var parsed = Parameters(text.Substring(question + 1), AppValueChars, "&=#?/%");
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
        if (!Printable(text) || text.IndexOf('\\') >= 0 || text.IndexOf('#') >= 0)
        {
            return Fail<AppPath>("characters");
        }
        if (text.Length > MaxLength)
        {
            return Fail<AppPath>("too_long");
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
        if (!Printable(text) || text.IndexOf('\\') >= 0 || text.IndexOf('#') >= 0)
        {
            return Fail<AppPath>("characters");
        }
        if (text.Length > MaxLength)
        {
            return Fail<AppPath>("too_long");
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

    /// <summary>
    /// Reads an app link in its web form, <c>https://host/a/b?x=1</c>: a page of the app, named by the path and
    /// parameters of the address. The path handed to the app is the address after its host (<c>/</c> when nothing
    /// stands there, and <c>/</c> before the parameters when only parameters do); it must read as an app path.
    /// </summary>
    public static AddressRead<HttpsAppLink> ReadHttpsAppLink(string text)
    {
        var web = ReadWebAddress(text);
        if (!web.Ok)
        {
            return Fail<HttpsAppLink>(web.Problem!);
        }
        if (web.Value!.Fragment is not null)
        {
            return Fail<HttpsAppLink>("fragment");
        }
        var rest = text.Substring("https://".Length + web.Value.Host.Length);
        var path = rest.Length == 0 ? "/" : rest.StartsWith("?", StringComparison.Ordinal) ? "/" + rest : rest;
        var app = ReadAppPath(path);
        if (!app.Ok)
        {
            return Fail<HttpsAppLink>(app.Problem!);
        }
        return new AddressRead<HttpsAppLink>(new HttpsAppLink(web.Value.Host, path, app.Value!), null);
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

    internal static int DigitCount(string text) => text.Count(c => c >= '0' && c <= '9');

    /// <summary>True when <paramref name="host"/> is <paramref name="domain"/> or a host under it.</summary>
    internal static bool UnderDomain(string host, string domain) => host == domain || host.EndsWith("." + domain, StringComparison.Ordinal);

    /// <summary>
    /// True for a name under which anybody can get a host of their own: a hosting service's domain, or a second level
    /// that a country hands out (<c>co.uk</c>, <c>com.ng</c>). A wildcard over one would allow every site there.
    /// </summary>
    public static bool IsSharedSuffix(string host)
    {
        var data = TextData.Instance;
        if (data.SharedSuffixes.Contains(host))
        {
            return true;
        }
        var labels = host.Split('.');
        return labels.Length == 2 && labels[1].Length == 2 && data.SharedSecondLevels.Contains(labels[0]);
    }

    /// <summary>True for a host on one of the domains Clikgate itself serves links on.</summary>
    public static bool IsClikgateLinkHost(string host) => TextData.Instance.ClikgateLinkDomains.Any(domain => UnderDomain(host, domain));

    private static readonly Regex ServicePattern = new("^(https://[^/?#:]*)(?::([0-9]{1,5}))?([/?#][\\s\\S]*)?\\z", RegexOptions.CultureInvariant);

    /// <summary>
    /// Reads the address of a service the settings name (an approval webhook, the review page): <c>https://</c>, a host,
    /// an optional port from 1 to 65535, then a path and parameters as in a web address. No user name, no fragment.
    /// </summary>
    public static AddressRead<ServiceAddress> ReadServiceAddress(string text)
    {
        var match = ServicePattern.Match(text);
        if (!match.Success)
        {
            var whole = ReadWebAddress(text);
            return Fail<ServiceAddress>(whole.Ok ? "host" : whole.Problem!);
        }
        int? port = null;
        if (match.Groups[2].Success)
        {
            var digits = match.Groups[2].Value;
            var number = int.Parse(digits, CultureInfo.InvariantCulture);
            if (number < 1 || number > 65535 || digits.StartsWith("0", StringComparison.Ordinal))
            {
                return Fail<ServiceAddress>("port");
            }
            port = number;
        }
        var read = ReadWebAddress(match.Groups[1].Value + (match.Groups[3].Success ? match.Groups[3].Value : string.Empty));
        if (!read.Ok)
        {
            return Fail<ServiceAddress>(read.Problem!);
        }
        if (read.Value!.Fragment is not null)
        {
            return Fail<ServiceAddress>("fragment");
        }
        return new AddressRead<ServiceAddress>(new ServiceAddress(read.Value.Host, port, read.Value.Path, read.Value.Parameters), null);
    }
}
