using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

namespace Clikgate.Signing;

/// <summary>
/// The checks a message goes through before it is signed. The structural checks always run; the organisation's rules
/// run unless the mode is <c>automatic</c>. A document is always walked in canonical key order, so every port finds the
/// same reasons in the same order.
/// </summary>
public static class MessageChecks
{
    /// <summary>The largest image variant, in bytes.</summary>
    public const long MaxAssetBytes = 10_485_760L;

    /// <summary>The most code points a text an action hands the app may hold.</summary>
    private const int MaxValueLength = 500;

    /// <summary>A folded text may be this many times as long as the limit for the text itself.</summary>
    private const int MaxFoldedGrowth = 2;

    private static readonly Regex Sha256Pattern = new("^[0-9a-f]{64}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex TranslationKey = new("^[A-Za-z0-9_.-]{1,120}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex AddressLike = new(
        "^([A-Za-z][A-Za-z0-9+.-]*://|//|([Jj][Aa][Vv][Aa][Ss][Cc][Rr][Ii][Pp][Tt]|[Dd][Aa][Tt][Aa]|[Vv][Bb][Ss][Cc][Rr][Ii][Pp][Tt]|[Ff][Ii][Ll][Ee]|[Bb][Ll][Oo][Bb]|[Aa][Bb][Oo][Uu][Tt]|[Ii][Nn][Tt][Ee][Nn][Tt]|[Tt][Ee][Ll]|[Ss][Mm][Ss]|[Ss][Mm][Ss][Tt][Oo]|[Mm][Aa][Ii][Ll][Tt][Oo]|[Gg][Ee][Oo]|[Mm][Aa][Rr][Kk][Ee][Tt]):)",
        RegexOptions.CultureInvariant);
    private static readonly Regex DataName = new("^[A-Za-z0-9._~-]{1,100}\\z", RegexOptions.CultureInvariant);

    private static readonly Dictionary<string, string[]> ActionFields = new(StringComparer.Ordinal)
    {
        ["deep_link"] = ["type", "path", "fallback"],
        ["clikgate_link"] = ["type", "link_id"],
        ["web"] = ["type", "url", "open_in", "add_utm"],
        ["message"] = ["type", "message_id"],
        ["referral_invite"] = ["type", "program_id"],
        ["custom"] = ["type", "key", "values"],
        ["close"] = ["type"],
    };

    private static object? Get(Dictionary<string, object?> map, string key) => map.TryGetValue(key, out var v) ? v : null;

    /// <summary>What a phone fills placeholders with when it is given no value: the fallback texts of a message, and the languages they are looked up by.</summary>
    internal sealed class Fills
    {
        private readonly Dictionary<string, Dictionary<string, string>> _fallbacks;

        private Fills(Dictionary<string, Dictionary<string, string>> fallbacks, string? defaultLanguage, List<string> languages)
        {
            _fallbacks = fallbacks;
            DefaultLanguage = defaultLanguage;
            Languages = languages;
        }

        /// <summary>The language a phone takes a fallback text from when the text's own language has none.</summary>
        public string? DefaultLanguage { get; }

        /// <summary>The languages of the message's texts, in canonical order.</summary>
        public List<string> Languages { get; }

        /// <summary>Reads the fallback texts of a message as a phone uses them.</summary>
        public static Fills Of(Dictionary<string, object?> message)
        {
            var fallbacks = new Dictionary<string, Dictionary<string, string>>(StringComparer.Ordinal);
            if (Get(message, "placeholder_fallbacks") is Dictionary<string, object?> given)
            {
                foreach (var e in Js.Entries(given))
                {
                    if (!TextData.Instance.Placeholders.Contains(e.Key) || e.Value is not Dictionary<string, object?> texts)
                    {
                        continue;
                    }
                    var byLanguage = new Dictionary<string, string>(StringComparer.Ordinal);
                    foreach (var t in Js.Entries(texts))
                    {
                        if (t.Value is string text)
                        {
                            byLanguage[t.Key] = text;
                        }
                    }
                    fallbacks[e.Key] = byLanguage;
                }
            }
            var languages = Get(message, "translations") is Dictionary<string, object?> translations
                ? Js.Entries(translations).Select(e => e.Key).Where(code => SigningRules.Language.IsMatch(code)).ToList()
                : [];
            return new Fills(fallbacks, Get(message, "default_language") as string, languages);
        }

        /// <summary>The fallback text of each placeholder for a text in <paramref name="language"/>, else for the default language.</summary>
        public Dictionary<string, string> FallbacksFor(string language)
        {
            var output = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var name in TextData.Instance.Placeholders)
            {
                if (!_fallbacks.TryGetValue(name, out var texts))
                {
                    continue;
                }
                if (texts.TryGetValue(language, out var text) || (DefaultLanguage is not null && texts.TryGetValue(DefaultLanguage, out text)))
                {
                    output[name] = text;
                }
            }
            return output;
        }
    }

    /// <summary>Thrown inside a check to stop it once it has as many reasons as an answer carries.</summary>
    private sealed class Enough : Exception
    {
    }

    private sealed class Checker(SigningRules rules, int document, bool enforce, IReadOnlyList<string> linkHosts)
    {
        private int _texts;
        private int _textCodePoints;
        private int _actions;
        private long _shownCodePoints;

        /// <summary>What a phone fills placeholders with when it has no value.</summary>
        private Fills _fills = Fills.Of(new Dictionary<string, object?>());

        /// <summary>Takes in what a phone fills placeholders with when it has no value: the fallback texts and their languages.</summary>
        public void FilledBy(Dictionary<string, object?> message) => _fills = Fills.Of(message);

        /// <summary>
        /// A text as a phone shows it when placeholders have no value: once for every choice of its placeholders that
        /// have a fallback text, with those replaced by it and the others left as they are.
        /// </summary>
        private List<string> Shown(string value, string? language)
        {
            var names = TextData.Instance.Placeholders.Where(name => value.IndexOf("{" + name + "}", StringComparison.Ordinal) >= 0).ToList();
            if (names.Count == 0)
            {
                return [];
            }
            var languages = language is not null ? [language] : _fills.Languages.Count > 0 ? _fills.Languages : _fills.DefaultLanguage is not null ? [_fills.DefaultLanguage] : new List<string>();
            var output = new List<string>();
            foreach (var code in languages)
            {
                var fallbacks = _fills.FallbacksFor(code);
                var resolved = names.Where(fallbacks.ContainsKey).Select(name => (Name: name, Text: fallbacks[name])).ToList();
                // Every choice but the empty one, counted up in binary with the first name as the lowest digit
                for (var mask = 1; mask < 1 << resolved.Count; mask++)
                {
                    var chosen = new Dictionary<string, string>(StringComparer.Ordinal);
                    for (var index = 0; index < resolved.Count; index++)
                    {
                        if ((mask & (1 << index)) != 0)
                        {
                            chosen[resolved[index].Name] = resolved[index].Text;
                        }
                    }
                    var filled = TextRules.WithFallbacks(value, chosen);
                    if (filled != value && !output.Contains(filled))
                    {
                        output.Add(filled);
                    }
                }
            }
            return output;
        }

        /// <summary>Applies the text rules to one text, reporting each finding once. Returns false when the text wasn't looked at to the end.</summary>
        private bool Read(string value, string path, string? language, bool joins, HashSet<string> found, bool filled)
        {
            var where = At(path, language);
            void Report(Reason reason)
            {
                if (found.Add(reason.Code + "\n" + (reason.Kind ?? string.Empty) + "\n" + (reason.Value ?? string.Empty)))
                {
                    Add(filled ? reason.AsShown() : reason);
                }
            }
            var prepared = TextRules.Prepare(value);
            if (!filled && prepared.FoldedLength > TextData.Instance.MaxTextCodePoints * MaxFoldedGrowth)
            {
                Report(Reason.InvalidDocument(At(path)));
                return false;
            }
            // A text that hides the order it is read in isn't looked at any further: what the rules read is not what is shown
            if (prepared.Direction == "refused")
            {
                Report(Reason.TextDirection(where));
                return false;
            }
            if (joins)
            {
                foreach (var name in TextRules.JoinedPlaceholders(prepared.Folded))
                {
                    Report(Reason.PlaceholderJoined(where, name));
                }
            }
            foreach (var words in TextRules.SecretRequests(prepared, rules.Requests, rules.WordList))
            {
                Report(Reason.SecretRequest(where, words));
            }
            foreach (var word in TextRules.BlockedWords(prepared, rules.WordList))
            {
                Report(Reason.BlockedWord(where, word));
            }
            foreach (var item in TextRules.ContactDetails(prepared, rules.Contacts))
            {
                Report(Reason.ContactDetails(where, item.Kind, item.Value));
            }
            return true;
        }

        public List<Reason> Found { get; } = [];

        private Reason.Where At(string path, string? language = null) => new(document, path, language);

        /// <summary>Adds a reason. A document's check ends when it has as many as an answer carries.</summary>
        private void Add(Reason reason)
        {
            Found.Add(reason);
            if (Found.Count >= Reason.MaxReasons)
            {
                throw new Enough();
            }
        }

        // TEXT

        public void Text(string value, string path, string? language, bool placeholders)
        {
            // What a text may cost is bounded before anything looks at it
            var data = TextData.Instance;
            _texts++;
            var length = SigningText.CodePointLength(value);
            _textCodePoints += length;
            if (_texts > data.MaxTexts || _textCodePoints > data.MaxDocumentTextCodePoints)
            {
                // The document as a whole holds more text than a signer looks at: that is its one reason, and its check ends
                Found.Add(Reason.InvalidDocument(At(path)));
                throw new Enough();
            }
            if (length > data.MaxTextCodePoints)
            {
                Add(Reason.InvalidDocument(At(path)));
                return;
            }
            if (!enforce)
            {
                return;
            }
            var where = At(path, language);
            // What this text has been refused for: one text gives a reason once
            var found = new HashSet<string>(StringComparer.Ordinal);
            if (placeholders)
            {
                foreach (var name in TextRules.PlaceholdersIn(value))
                {
                    if (rules.Placeholders.Contains(name))
                    {
                        continue;
                    }
                    var reason = Reason.PlaceholderNotAllowed(where, name);
                    if (found.Add(reason.Code + "\n" + (reason.Kind ?? string.Empty) + "\n" + (reason.Value ?? string.Empty)))
                    {
                        Add(reason);
                    }
                }
            }
            // The text as it is written: a placeholder in it stands for whatever a phone may be given to put there
            if (!Read(value, path, language, placeholders, found, false) || !placeholders)
            {
                return;
            }
            // And as a phone shows it when it is given nothing: with the fallback texts in their places
            foreach (var filled in Shown(value, language))
            {
                _shownCodePoints += SigningText.CodePointLength(filled);
                if (_shownCodePoints > data.MaxShownTextCodePoints)
                {
                    // More than a signer reads: one reason, and the document's check ends
                    Found.Add(Reason.InvalidDocument(At(path)));
                    throw new Enough();
                }
                Read(filled, path, language, false, found, true);
            }
        }

        private bool LanguageAllowed(string code)
        {
            if (rules.Languages is null)
            {
                return true;
            }
            var lower = SigningText.AsciiLower(code);
            return rules.Languages.Any(item => lower == item || lower.StartsWith(item + "-", StringComparison.Ordinal));
        }

        /// <summary><c>{language: {id: text}}</c> (translations) or <c>{name: {language: text}}</c> (placeholder fallbacks).</summary>
        public void TextGroups(object? value, string path, bool languageFirst)
        {
            if (!Js.IsObject(value))
            {
                Add(Reason.InvalidDocument(At(path)));
                return;
            }
            foreach (var outer in Js.Entries(Js.Obj(value)))
            {
                var groupPath = Documents.Pointer(path, outer.Key);
                if (!Js.IsObject(outer.Value) || (languageFirst && !SigningRules.Language.IsMatch(outer.Key)))
                {
                    Add(Reason.InvalidDocument(At(groupPath)));
                    continue;
                }
                if (languageFirst && enforce && !LanguageAllowed(outer.Key))
                {
                    Add(Reason.LanguageNotAllowed(At(groupPath, outer.Key), outer.Key));
                }
                foreach (var inner in Js.Entries(Js.Obj(outer.Value)))
                {
                    var textPath = Documents.Pointer(groupPath, inner.Key);
                    var language = languageFirst ? outer.Key : inner.Key;
                    if (inner.Value is not string text || !SigningRules.Language.IsMatch(language))
                    {
                        Add(Reason.InvalidDocument(At(textPath)));
                        continue;
                    }
                    // A fallback is shown as it is: it holds no placeholders of its own
                    Text(text, textPath, language, languageFirst);
                }
            }
        }

        // ADDRESSES

        private void Placeholders(IEnumerable<AddressParameter> parameters, string path)
        {
            foreach (var parameter in parameters)
            {
                foreach (var name in TextRules.PlaceholdersIn(parameter.Value))
                {
                    if (!rules.Placeholders.Contains(name))
                    {
                        Add(Reason.PlaceholderNotAllowed(At(path), name));
                    }
                }
            }
        }

        /// <summary>
        /// True for a host that Clikgate serves links on: one of Clikgate's own link domains, one the settings list under
        /// <c>web.link_domains</c>, or one this request names.
        /// </summary>
        private bool LinkHost(string host) =>
            Addresses.IsClikgateLinkHost(host)
            || rules.WebLinkDomains.Any(pattern => Addresses.UnderDomain(host, pattern.Host))
            || linkHosts.Any(item => Addresses.UnderDomain(host, item));

        /// <summary>
        /// The host of an app link in its web form (<c>https://host/page</c>): one of <c>web.domains</c>, or one of the
        /// organisation's own link domains for a page it listed under <c>app.paths</c>. Returns false after adding the reason.
        /// </summary>
        private bool AppLinkHost(string host, IReadOnlyList<string> segments, string path)
        {
            if (LinkHost(host))
            {
                if (rules.WebLinkDomains.Any(pattern => Addresses.UnderDomain(host, pattern.Host)) && Addresses.PathParameters(segments, rules.AppPaths) is not null)
                {
                    return true;
                }
                Add(Reason.AppLinkOnLinkDomain(At(path), host, "/" + string.Join("/", segments)));
                return false;
            }
            if (!Addresses.DomainAllowed(host, rules.WebDomains))
            {
                Add(Reason.DomainNotAllowed(At(path), host));
                return false;
            }
            return true;
        }

        /// <summary>The host of a web page must be one of the organisation's own. Returns false after adding the reason.</summary>
        private bool Host(string host, string path)
        {
            if (LinkHost(host))
            {
                Add(Reason.ClikgateLinkRequired(At(path), host));
                return false;
            }
            if (!Addresses.DomainAllowed(host, rules.WebDomains))
            {
                Add(Reason.DomainNotAllowed(At(path), host));
                return false;
            }
            return true;
        }

        public void Web(string address, string path)
        {
            var read = Addresses.ReadWebAddress(address);
            if (!read.Ok)
            {
                Add(Reason.InvalidWebAddress(At(path), address, read.Problem!));
                return;
            }
            var web = read.Value!;
            if (!enforce || !Host(web.Host, path))
            {
                return;
            }
            foreach (var parameter in web.Parameters)
            {
                if (!TextData.Instance.UtmParameters.Contains(parameter.Name) && !rules.WebParameters.Contains(parameter.Name))
                {
                    Add(Reason.WebParameterNotAllowed(At(path), web.Host, parameter.Name));
                }
            }
            Placeholders(web.Parameters, path);
        }

        private void AppPathCheck(IReadOnlyList<string> segments, List<AddressParameter> parameters, string path)
        {
            if (!enforce)
            {
                return;
            }
            var written = "/" + string.Join("/", segments);
            var names = Addresses.PathParameters(segments, rules.AppPaths);
            if (names is null)
            {
                if (rules.OtherPaths == "refuse")
                {
                    Add(Reason.PathNotAllowed(At(path), written));
                    return;
                }
                // Not listed: allowed as a plain page, with nothing that looks like a phone or account number in it,
                // counted over the whole path so that a number can't be spread over its segments
                if (Addresses.DigitCount(written) >= 7)
                {
                    Add(Reason.PathNumberNotAllowed(At(path), written));
                }
                foreach (var parameter in parameters)
                {
                    Add(Reason.PathParameterNotAllowed(At(path), written, parameter.Name));
                }
                return;
            }
            if (!names.Contains("*"))
            {
                foreach (var parameter in parameters)
                {
                    if (!names.Contains(parameter.Name))
                    {
                        Add(Reason.PathParameterNotAllowed(At(path), written, parameter.Name));
                    }
                }
            }
            Placeholders(parameters, path);
        }

        /// <summary>A deep link: an app path, an app link on the app's own scheme, or an https link on an allowed domain.</summary>
        public void DeepLink(string address, string path, List<AddressParameter> extra)
        {
            AddressRead<AppPath> read;
            // The host of an app link in its web form
            string? host = null;
            if (address.StartsWith("/", StringComparison.Ordinal))
            {
                read = Addresses.ReadAppPath(address);
            }
            else if (address.StartsWith("https://", StringComparison.Ordinal))
            {
                var web = Addresses.ReadWebAddress(address);
                if (!web.Ok)
                {
                    Add(Reason.InvalidWebAddress(At(path), address, web.Problem!));
                    return;
                }
                // A phone opens the page by the path and parameters of the address, and never asks anybody where the
                // address leads: so it must read as an app path, and it is checked as one
                var link = Addresses.ReadHttpsAppLink(address);
                read = link.Ok ? new AddressRead<AppPath>(link.Value!.App, null) : new AddressRead<AppPath>(null, link.Problem);
                host = web.Value!.Host;
            }
            else
            {
                var scheme = Addresses.SchemeOf(address);
                if (scheme is null)
                {
                    Add(Reason.InvalidAppAddress(At(path), address));
                    return;
                }
                if (enforce && !rules.AppSchemes.Contains(scheme))
                {
                    Add(Reason.SchemeNotAllowed(At(path), scheme));
                    return;
                }
                read = Addresses.ReadAppLink(address);
            }
            if (!read.Ok)
            {
                Add(Reason.InvalidAppAddress(At(path), address));
                return;
            }
            var all = new List<AddressParameter>(read.Value!.Parameters);
            foreach (var parameter in extra)
            {
                if (all.Any(p => p.Name == parameter.Name))
                {
                    Add(Reason.InvalidAppAddress(At(path), address));
                    return;
                }
                all.Add(parameter);
            }
            if (host is not null && enforce && !AppLinkHost(host, read.Value.Segments, path))
            {
                return;
            }
            AppPathCheck(read.Value.Segments, all, path);
        }

        // ACTIONS

        public void Action(object? value, string path, Dictionary<string, object?>? links)
        {
            _actions++;
            if (_actions > TextData.Instance.MaxActions)
            {
                // More actions than a signer looks at: one reason, and the document's check ends
                Found.Add(Reason.InvalidDocument(At(path)));
                throw new Enough();
            }
            if (!Js.IsObject(value))
            {
                Add(Reason.InvalidAction(At(path)));
                return;
            }
            var action = Js.Obj(value);
            if (Get(action, "type") is not string type)
            {
                Add(Reason.InvalidAction(At(path)));
                return;
            }
            if (!ActionFields.TryGetValue(type, out var fields))
            {
                Add(Reason.UnknownAction(At(Documents.Pointer(path, "type")), type));
                return;
            }
            if (action.Keys.Any(k => Array.IndexOf(fields, k) < 0))
            {
                Add(Reason.InvalidAction(At(path)));
                return;
            }
            switch (type)
            {
                case "deep_link":
                    if (Get(action, "path") is string target)
                    {
                        DeepLink(target, Documents.Pointer(path, "path"), []);
                    }
                    else
                    {
                        Add(Reason.InvalidAction(At(Documents.Pointer(path, "path"))));
                    }
                    var fallback = Get(action, "fallback");
                    if (fallback is not null)
                    {
                        var fallbackPath = Documents.Pointer(path, "fallback");
                        if (!Js.IsObject(fallback) || Js.Obj(fallback).Count != 1)
                        {
                            Add(Reason.InvalidAction(At(fallbackPath)));
                        }
                        else if (Get(Js.Obj(fallback), "path") is string fallbackTarget)
                        {
                            DeepLink(fallbackTarget, Documents.Pointer(fallbackPath, "path"), []);
                        }
                        else if (Get(Js.Obj(fallback), "url") is string url)
                        {
                            Web(url, Documents.Pointer(fallbackPath, "url"));
                        }
                        else
                        {
                            Add(Reason.InvalidAction(At(fallbackPath)));
                        }
                    }
                    break;
                case "web":
                    if (Get(action, "url") is string address)
                    {
                        Web(address, Documents.Pointer(path, "url"));
                    }
                    else
                    {
                        Add(Reason.InvalidAction(At(Documents.Pointer(path, "url"))));
                    }
                    if (action.ContainsKey("open_in") && !Equals(action["open_in"], "in_app") && !Equals(action["open_in"], "browser"))
                    {
                        Add(Reason.InvalidAction(At(Documents.Pointer(path, "open_in"))));
                    }
                    if (action.ContainsKey("add_utm") && action["add_utm"] is not bool)
                    {
                        Add(Reason.InvalidAction(At(Documents.Pointer(path, "add_utm"))));
                    }
                    break;
                case "clikgate_link":
                    var id = Get(action, "link_id");
                    if (!Documents.Matches(Documents.Id, id))
                    {
                        Add(Reason.InvalidAction(At(Documents.Pointer(path, "link_id"))));
                    }
                    else if (links is null || !Js.IsObject(Get(links, (string)id!)))
                    {
                        Add(Reason.LinkNotListed(At(Documents.Pointer(path, "link_id")), (string)id!));
                    }
                    break;
                case "message":
                    if (!Documents.Matches(Documents.Id, Get(action, "message_id")))
                    {
                        Add(Reason.InvalidAction(At(Documents.Pointer(path, "message_id"))));
                    }
                    break;
                case "referral_invite":
                    var program = Get(action, "program_id");
                    if (program is not null && !Documents.Matches(Documents.Id, program))
                    {
                        Add(Reason.InvalidAction(At(Documents.Pointer(path, "program_id"))));
                    }
                    break;
                case "custom":
                    Custom(action, path);
                    break;
            }
        }

        private void Custom(Dictionary<string, object?> value, string path)
        {
            if (Get(value, "key") is not string key || !Addresses.CustomActionKey.IsMatch(key))
            {
                Add(Reason.InvalidAction(At(Documents.Pointer(path, "key"))));
                return;
            }
            var values = Get(value, "values");
            if (values is not null && !Js.IsObject(values))
            {
                Add(Reason.InvalidAction(At(Documents.Pointer(path, "values"))));
                return;
            }
            var pattern = rules.CustomActions.FirstOrDefault(item => item.Key == key);
            if (enforce && pattern is null)
            {
                Add(Reason.CustomActionNotAllowed(At(Documents.Pointer(path, "key")), key));
                return;
            }
            if (values is null)
            {
                return;
            }
            foreach (var entry in Js.Entries(Js.Obj(values)))
            {
                var name = entry.Key;
                var item = entry.Value;
                var valuePath = Documents.Pointer(Documents.Pointer(path, "values"), name);
                var scalar = item is string || Js.IsNumber(item) || item is bool;
                if (!Addresses.CustomActionKey.IsMatch(name) || !scalar || (item is string s && SigningText.CodePointLength(s) > MaxValueLength))
                {
                    Add(Reason.InvalidAction(At(valuePath)));
                    continue;
                }
                if (enforce && pattern is not null && !pattern.Values.Contains("*") && !pattern.Values.Contains(name))
                {
                    Add(Reason.CustomValueNotAllowed(At(valuePath), key, name));
                    continue;
                }
                if (item is string text)
                {
                    Value(text, valuePath);
                }
            }
        }

        /// <summary>A text an action hands the app (a custom action's value, a Clikgate link's data): it follows the text rules.</summary>
        private void Value(string item, string path) => Text(item, path, null, true);

        private void TranslationKeyCheck(object? item, string path)
        {
            if (item is not string key || !TranslationKey.IsMatch(key))
            {
                Add(Reason.InvalidDocument(At(path)));
                return;
            }
            if (!enforce)
            {
                return;
            }
            // The app shows its own text for this key, which the signer never sees: only keys the organisation listed
            var listed = rules.TranslationKeys.Any(entry => entry.EndsWith("*", StringComparison.Ordinal)
                ? key.StartsWith(entry.Substring(0, entry.Length - 1), StringComparison.Ordinal)
                : key == entry);
            if (!listed)
            {
                Add(Reason.TranslationKeyNotAllowed(At(path), key));
            }
        }

        // THE REST OF THE MESSAGE

        /// <summary>Walks a part of the message: actions go to the action rules, any other text must not be an address.</summary>
        public void Walk(object? value, string path, Dictionary<string, object?>? links, List<(string Id, string Path)>? assets)
        {
            if (value is string text)
            {
                if (AddressLike.IsMatch(text))
                {
                    Add(Reason.AddressOutsideAction(At(path), text));
                }
                return;
            }
            if (Js.IsArray(value))
            {
                var list = Js.Arr(value);
                for (var i = 0; i < list.Count; i++)
                {
                    Walk(list[i], Documents.Pointer(path, i), links, assets);
                }
                return;
            }
            if (!Js.IsObject(value))
            {
                return;
            }
            foreach (var entry in Js.Entries(Js.Obj(value)))
            {
                var itemPath = Documents.Pointer(path, entry.Key);
                if (entry.Key is "action" or "tap_action")
                {
                    if (entry.Value is not null)
                    {
                        Action(entry.Value, itemPath, links);
                    }
                    continue;
                }
                if (entry.Key == "translation_key")
                {
                    if (entry.Value is not null)
                    {
                        TranslationKeyCheck(entry.Value, itemPath);
                    }
                    continue;
                }
                if (assets is not null && entry.Key is "asset_id" or "image" && entry.Value is string asset)
                {
                    assets.Add((asset, itemPath));
                }
                Walk(entry.Value, itemPath, links, assets);
            }
        }

        public void Assets(object? value, bool present, List<(string Id, string Path)> used)
        {
            var listed = Js.IsObject(value) ? Js.Obj(value) : null;
            if (present && listed is null)
            {
                Add(Reason.InvalidDocument(At("/message/assets")));
            }
            if (listed is not null)
            {
                foreach (var entry in Js.Entries(listed))
                {
                    var id = entry.Key;
                    var path = Documents.Pointer("/message/assets", id);
                    var variants = Js.IsObject(entry.Value) ? Get(Js.Obj(entry.Value), "variants") : null;
                    if (!Documents.Id.IsMatch(id) || !Js.IsObject(variants) || Js.Obj(variants).Count == 0)
                    {
                        Add(Reason.InvalidAsset(At(path), id));
                        continue;
                    }
                    foreach (var v in Js.Entries(Js.Obj(variants)))
                    {
                        var ok = Js.IsObject(v.Value)
                            && Get(Js.Obj(v.Value), "sha256") is string sha && Sha256Pattern.IsMatch(sha)
                            && Js.IsInteger(Get(Js.Obj(v.Value), "bytes"), 1, MaxAssetBytes);
                        if (!ok)
                        {
                            Add(Reason.InvalidAsset(At(Documents.Pointer(Documents.Pointer(path, "variants"), v.Key)), id));
                        }
                    }
                }
            }
            foreach (var (id, path) in used)
            {
                if (listed is null || !Documents.Id.IsMatch(id) || !Js.IsObject(Get(listed, id)))
                {
                    Add(Reason.AssetNotListed(At(path), id));
                }
            }
        }

        public Dictionary<string, object?>? Links(object? value, bool present)
        {
            if (!present)
            {
                return null;
            }
            if (!Js.IsObject(value))
            {
                Add(Reason.InvalidDocument(At("/message/links")));
                return null;
            }
            foreach (var entry in Js.Entries(Js.Obj(value)))
            {
                var id = entry.Key;
                var path = Documents.Pointer("/message/links", id);
                if (!Documents.Id.IsMatch(id) || !Js.IsObject(entry.Value) || Js.Obj(entry.Value).Count != 2 || !Js.Obj(entry.Value).ContainsKey("deep_link") || !Js.Obj(entry.Value).ContainsKey("web_url"))
                {
                    Add(Reason.InvalidLink(At(path), id));
                    continue;
                }
                var link = Js.Obj(entry.Value);
                var deep = link["deep_link"];
                var web = link["web_url"];
                if (deep is null && web is null)
                {
                    Add(Reason.InvalidLink(At(path), id));
                    continue;
                }
                if (web is not null)
                {
                    if (web is string address)
                    {
                        Web(address, Documents.Pointer(path, "web_url"));
                    }
                    else
                    {
                        Add(Reason.InvalidLink(At(Documents.Pointer(path, "web_url")), id));
                    }
                }
                if (deep is null)
                {
                    continue;
                }
                var deepPath = Documents.Pointer(path, "deep_link");
                var data = Js.IsObject(deep) ? Get(Js.Obj(deep), "data") : null;
                if (!(Js.IsObject(deep) && Js.Obj(deep).Count == 2 && Get(Js.Obj(deep), "path") is string && Js.IsObject(data)))
                {
                    Add(Reason.InvalidLink(At(deepPath), id));
                    continue;
                }
                // What the link hands the app besides the path counts as that path's parameters
                var extra = new List<AddressParameter>();
                var texts = new List<(string Text, string Path)>();
                var fine = true;
                foreach (var d in Js.Entries(Js.Obj(data)))
                {
                    var item = d.Value;
                    var scalar = item is null || Js.IsNumber(item) || item is bool || (item is string s && SigningText.CodePointLength(s) <= MaxValueLength);
                    if (!DataName.IsMatch(d.Key) || !scalar)
                    {
                        fine = false;
                    }
                    else
                    {
                        extra.Add(new AddressParameter(d.Key, item is string ? string.Empty : Js.Str(item)));
                        if (item is string text)
                        {
                            texts.Add((text, Documents.Pointer(Documents.Pointer(deepPath, "data"), d.Key)));
                        }
                    }
                }
                if (!fine)
                {
                    Add(Reason.InvalidLink(At(Documents.Pointer(deepPath, "data")), id));
                }
                else
                {
                    // What a Clikgate link opens in the app is a path of the app: never another link
                    var page = (string)Js.Obj(deep)["path"]!;
                    if (!page.StartsWith("/", StringComparison.Ordinal))
                    {
                        Add(Reason.InvalidAppAddress(At(Documents.Pointer(deepPath, "path")), page));
                    }
                    else
                    {
                        DeepLink(page, Documents.Pointer(deepPath, "path"), extra);
                    }
                    // The texts among them are read by the app like a custom action's values
                    foreach (var (text, textPath) in texts)
                    {
                        Value(text, textPath);
                    }
                }
            }
            return Js.Obj(value);
        }
    }

    /// <summary>
    /// Checks one message document. With <paramref name="enforce"/> false (the <c>automatic</c> mode) only the
    /// structure is checked: the layout version is known, addresses can be read, every image and every Clikgate link
    /// the message uses is listed, and nothing is larger than a signer will look at. <paramref name="linkDomains"/> are
    /// the organisation's Clikgate link domains as the request names them; they can only add refusals. Returns the
    /// reasons found, in document order, at most as many as an answer carries; an empty list means it may be signed.
    /// </summary>
    public static List<Reason> Check(MessageDocument document, SigningRules rules, int index, bool enforce, IReadOnlyList<string>? linkDomains = null)
    {
        var hosts = (linkDomains ?? []).Where(item => item is not null && Addresses.IsHost(item)).ToList();
        var check = new Checker(rules, index, enforce, hosts);
        var message = document.Message;
        var schema = Get(message, "schema_version");
        if (!TextData.Instance.SchemaVersions.Any(v => Js.Same(v, schema)))
        {
            return [Reason.UnsupportedSchemaVersion(Reason.Where.Of(index, "/message/schema_version"))];
        }
        try
        {
            check.FilledBy(message);
            var links = check.Links(Get(message, "links"), message.ContainsKey("links"));
            var used = new List<(string Id, string Path)>();
            foreach (var entry in Js.Entries(message))
            {
                var path = Documents.Pointer("/message", entry.Key);
                switch (entry.Key)
                {
                    case "links" or "assets":
                        continue;
                    case "translations":
                        check.TextGroups(entry.Value, path, true);
                        break;
                    case "placeholder_fallbacks":
                        check.TextGroups(entry.Value, path, false);
                        break;
                    case "image_overrides":
                        CollectOverrides(entry.Value, path, used);
                        break;
                    default:
                        check.Walk(entry.Value, path, links, entry.Key == "content" ? used : null);
                        break;
                }
            }
            check.Assets(Get(message, "assets"), message.ContainsKey("assets"), used);
        }
        catch (Enough)
        {
            // as many reasons as an answer carries
        }
        return check.Found;
    }

    /// <summary><c>{language: {block id: asset id}}</c>: every text at the leaves is an asset in use.</summary>
    private static void CollectOverrides(object? value, string path, List<(string Id, string Path)> used)
    {
        if (value is string text)
        {
            used.Add((text, path));
        }
        else if (Js.IsObject(value))
        {
            foreach (var entry in Js.Entries(Js.Obj(value)))
            {
                CollectOverrides(entry.Value, Documents.Pointer(path, entry.Key), used);
            }
        }
        else if (Js.IsArray(value))
        {
            var list = Js.Arr(value);
            for (var i = 0; i < list.Count; i++)
            {
                CollectOverrides(list[i], Documents.Pointer(path, i), used);
            }
        }
    }
}
