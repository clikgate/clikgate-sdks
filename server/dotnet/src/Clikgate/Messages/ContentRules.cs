using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using Clikgate.Signing;

namespace Clikgate.Messaging;

/// <summary>
/// The text rules on a message's content, before it is filled: with message signing on, a message that asks for a secret
/// or leads to a web address that isn't the organisation's isn't sent, whoever wrote it. The rules and their settings
/// are the signer's own.
/// </summary>
internal sealed class ContentRules
{
    private const int MaxDeclared = 200;
    private static readonly TextRules.ContactAllowances EveryAddress = TextRules.MakeContactAllowances([], []);
    private static readonly Regex Address = new("^[Hh][Tt][Tt][Pp][Ss]://([A-Za-z0-9.-]+)(?:[/?#][^\\u0000-\\u0020\\u007f\\\\]*)?\\z", RegexOptions.CultureInvariant);

    private readonly SigningRules _rules;

    private ContentRules(SigningRules rules) => _rules = rules;

    /// <summary>The checks of these rules; null in <c>automatic</c> mode.</summary>
    public static ContentRules? Of(SigningRules rules) => rules.Mode == "automatic" ? null : new ContentRules(rules);

    /// <summary><c>web.domains</c> of the settings.</summary>
    public List<string> Domains => Texts(_rules.WebDomains);

    /// <summary><c>web.link_domains</c> of the settings.</summary>
    public List<string> LinkDomains => Texts(_rules.WebLinkDomains);

    private static List<string> Texts(IEnumerable<DomainPattern> patterns) => patterns.Take(MaxDeclared).Select(pattern => pattern.ToString()).ToList();

    /// <summary><c>content_refused</c>, <c>link_not_allowed</c>, or null when the rules have nothing against it.</summary>
    public string? Refused(SendRequest request)
    {
        var variables = request.Variables;
        var index = new Dictionary<string, int>(StringComparer.Ordinal);
        for (var i = 0; i < variables.Count; i++)
        {
            index[variables[i].Name] = i;
        }
        string Mark(string content) => Marks.Replace(Marks.Without(content), request.Pattern, name =>
            !index.TryGetValue(name, out var at) ? null
            : variables[at].IsLink ? Marks.Link.ToString()
            : Marks.Text + at.ToString(CultureInfo.InvariantCulture) + Marks.Text);

        var texts = new List<string>();
        foreach (var field in request.Texts())
        {
            if (!string.IsNullOrEmpty(field))
            {
                texts.Add(Mark(field!));
            }
        }
        var badLink = false;
        if (!string.IsNullOrEmpty(request.Html))
        {
            var html = HtmlTexts.Read(Mark(request.Html!));
            texts.AddRange(html.Attributes);
            texts.Add(html.Body);
            badLink = !html.Hrefs.All(AddressAllowed);
        }
        if (request.DeepLink is { } deepLink && (MessageText.HasAt(deepLink, 0, "http:") || MessageText.HasAt(deepLink, 0, "https:")))
        {
            badLink |= !AddressAllowed(Mark(deepLink));
        }

        var readings = new List<string>();
        void Add(string reading)
        {
            if (!readings.Contains(reading))
            {
                readings.Add(reading);
            }
        }
        foreach (var text in texts)
        {
            badLink |= HasVariableInAddress(text);
            var plain = text.Replace(Marks.Link, ' ');
            Add(WithVariables(plain, variables, false));
            if (plain.IndexOf(Marks.Text) >= 0)
            {
                Add(WithVariables(plain, variables, true));
            }
        }
        foreach (var text in readings)
        {
            var prepared = TextRules.Prepare(text);
            if (prepared.Direction == "refused"
                || TextRules.SecretRequests(prepared, _rules.Requests, _rules.WordList).Count > 0
                || TextRules.BlockedWords(prepared, _rules.WordList).Count > 0)
            {
                return OutcomeCodes.ContentRefused;
            }
            badLink = badLink || HostsIn(prepared).Any(host => host is null || !HostAllowed(host)) || HasLookAlikeHost(text);
        }
        return badLink ? OutcomeCodes.LinkNotAllowed : null;
    }

    /// <summary>The text with a space for each variable, or with the value or fallback that is known by now.</summary>
    private static string WithVariables(string text, IReadOnlyList<FillVariable> variables, bool known)
    {
        var output = new StringBuilder(text.Length);
        var at = 0;
        for (var mark = text.IndexOf(Marks.Text); mark >= 0; mark = text.IndexOf(Marks.Text, at))
        {
            output.Append(text, at, mark - at);
            (var number, at) = Marks.Read(text, mark);
            var variable = variables[number];
            output.Append((known ? variable.Value ?? variable.Fallback : null) ?? " ");
        }
        return output.Append(text, at, text.Length - at).ToString();
    }

    /// <summary>A variable in a run without spaces after <c>://</c>.</summary>
    private static bool HasVariableInAddress(string text)
    {
        for (var at = text.IndexOf("://", StringComparison.Ordinal); at >= 0;)
        {
            var end = at + 3;
            for (; end < text.Length && !MessageText.IsGap(text[end]); end++)
            {
                if (text[end] is Marks.Text or Marks.Link)
                {
                    return true;
                }
            }
            at = end < text.Length ? text.IndexOf("://", end, StringComparison.Ordinal) : -1;
        }
        return false;
    }

    private bool AddressAllowed(string value)
    {
        int from = 0, to = value.Length;
        while (from < to && MessageText.IsBlank(value[from]))
        {
            from++;
        }
        while (to > from && MessageText.IsBlank(value[to - 1]))
        {
            to--;
        }
        var address = value.Substring(from, to - from);
        if (address.Length == 1 && address[0] == Marks.Link)
        {
            return true;
        }
        if (address.IndexOf(Marks.Text) >= 0 || address.IndexOf(Marks.Link) >= 0)
        {
            return false;
        }
        if ((address.Length > 0 && address[0] == '#') || MessageText.HasAt(address, 0, "mailto:") || MessageText.HasAt(address, 0, "tel:") || MessageText.HasAt(address, 0, "sms:"))
        {
            return true;
        }
        var match = Address.Match(address);
        return match.Success && HostAllowed(match.Groups[1].Value);
    }

    /// <summary>True for a host a link in a message may lead to: the organisation's own, or one Clikgate serves links on.</summary>
    private bool HostAllowed(string host)
    {
        var name = SigningText.AsciiLower(host);
        return Addresses.DomainAllowed(name, _rules.WebDomains) || Addresses.IsClikgateLinkHost(name) || _rules.WebLinkDomains.Any(item => Addresses.UnderDomain(name, item.Host));
    }

    /// <summary>The hosts of the web addresses in a text; null stands for one that can't be read as <c>https</c> on a plain host.</summary>
    private static List<string?> HostsIn(TextRules.PreparedText text) =>
        TextRules.ContactDetails(text, EveryAddress).Where(found => found.Kind == "web_address").Select(found => HostOf(found.Value)).ToList();

    /// <summary>The end of a host of two labels or more that starts at <paramref name="from"/>; -1 when there is none.</summary>
    private static int HostEnd(string text, int from)
    {
        var at = from;
        for (var labels = 0; ; at++)
        {
            var start = at;
            while (at < text.Length && text[at] is (>= 'a' and <= 'z') or (>= '0' and <= '9') or '-')
            {
                at++;
            }
            if (at == start)
            {
                return labels >= 2 ? at - 1 : -1; // the dot before it isn't part of the host
            }
            labels++;
            if (at >= text.Length || text[at] != '.')
            {
                return labels >= 2 ? at : -1;
            }
        }
    }

    private static string? HostOf(string address)
    {
        int end;
        for (var sign = address.IndexOf("://", StringComparison.Ordinal); sign >= 0; sign = address.IndexOf("://", sign + 1, StringComparison.Ordinal))
        {
            end = HostEnd(address, sign + 3);
            if (end >= 0)
            {
                return sign == 5 && address.StartsWith("https", StringComparison.Ordinal) && EndsThere(address, end) ? address.Substring(sign + 3, end - sign - 3) : null;
            }
        }
        end = HostEnd(address, 0);
        return end >= 0 && EndsThere(address, end) ? address.Substring(0, end) : null;
    }

    /// <summary>After the host there is nothing, a path, a query or a fragment, or the marks that end a sentence.</summary>
    private static bool EndsThere(string address, int end)
    {
        if (end == address.Length || address[end] is '/' or '?' or '#')
        {
            return true;
        }
        for (var i = end; i < address.Length; i++)
        {
            if (".,;:!?)]}'\"\u00bb\u201d\u2019".IndexOf(address[i]) < 0)
            {
                return false;
            }
        }
        return true;
    }

    /// <summary>
    /// True for a text with a host that only reads as it does because look-alike letters were taken for Latin ones: it
    /// looks like the organisation's host and is another one.
    /// </summary>
    private static bool HasLookAlikeHost(string text)
    {
        foreach (var word in text.Split(' ', '\t', '\r', '\n'))
        {
            if (word.All(c => c <= 0x7f) || TextRules.Fold(word).IndexOf('.') < 0)
            {
                continue;
            }
            var plain = new StringBuilder(word.Length);
            foreach (var c in word)
            {
                plain.Append(c > 0x7f ? ' ' : c);
            }
            var written = HostsIn(TextRules.Prepare(plain.ToString()));
            if (HostsIn(TextRules.Prepare(word)).Any(host => !written.Contains(host)))
            {
                return true;
            }
        }
        return false;
    }
}
