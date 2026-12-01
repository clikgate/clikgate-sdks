using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

namespace Clikgate.Signing;

/// <summary>
/// The checks a message goes through before it is signed. The structural checks always run; the organisation's rules
/// run unless the mode is <c>automatic</c>.
/// </summary>
public static class MessageChecks
{
    /// <summary>The largest image variant, in bytes.</summary>
    public const long MaxAssetBytes = 10_485_760L;

    private const int MaxValueLength = 500;
    private static readonly Regex Sha256Pattern = new("^[0-9a-f]{64}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex AddressLike = new(
        "^([A-Za-z][A-Za-z0-9+.-]*://|//|(javascript|data|vbscript|file|blob|about|intent|tel|sms|smsto|mailto|geo|market):)",
        RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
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

    private sealed class Checker(SigningRules rules, int document, bool enforce)
    {
        public List<Reason> Found { get; } = [];

        private Reason.Where At(string path, string? language = null) => new(document, path, language);

        public void Text(string value, string path, string? language, bool placeholders)
        {
            if (!enforce)
            {
                return;
            }
            var where = At(path, language);
            if (placeholders)
            {
                foreach (var name in TextRules.PlaceholdersIn(value).Where(n => !rules.Placeholders.Contains(n)))
                {
                    Found.Add(Reason.PlaceholderNotAllowed(where, name));
                }
            }
            Found.AddRange(TextRules.SecretRequests(value, rules.Requests, rules.WordList).Select(w => Reason.SecretRequest(where, w)));
            Found.AddRange(TextRules.BlockedWords(value, rules.WordList).Select(w => Reason.BlockedWord(where, w)));
            Found.AddRange(TextRules.ContactDetails(value, rules.Contacts).Select(item => Reason.ContactDetails(where, item.Kind, item.Value)));
        }

        private bool LanguageAllowed(string code)
        {
            if (rules.Languages is null)
            {
                return true;
            }
            var lower = code.ToLowerInvariant();
            return rules.Languages.Any(item => lower == item || lower.StartsWith(item + "-", StringComparison.Ordinal));
        }

        public void Texts(object? value, string path, bool languageFirst)
        {
            if (!Js.IsObject(value))
            {
                Found.Add(Reason.InvalidDocument(At(path)));
                return;
            }
            foreach (var outer in Js.Entries(Js.Obj(value)))
            {
                var groupPath = Documents.Pointer(path, outer.Key);
                if (!Js.IsObject(outer.Value) || (languageFirst && !SigningRules.Language.IsMatch(outer.Key)))
                {
                    Found.Add(Reason.InvalidDocument(At(groupPath)));
                    continue;
                }
                if (languageFirst && enforce && !LanguageAllowed(outer.Key))
                {
                    Found.Add(Reason.LanguageNotAllowed(At(groupPath, outer.Key), outer.Key));
                }
                foreach (var inner in Js.Entries(Js.Obj(outer.Value)))
                {
                    var textPath = Documents.Pointer(groupPath, inner.Key);
                    var language = languageFirst ? outer.Key : inner.Key;
                    if (inner.Value is not string text || !SigningRules.Language.IsMatch(language))
                    {
                        Found.Add(Reason.InvalidDocument(At(textPath)));
                        continue;
                    }
                    // A fallback is shown as it is: it holds no placeholders of its own
                    Text(text, textPath, language, languageFirst);
                }
            }
        }

        private void Placeholders(IEnumerable<AddressParameter> parameters, string path)
        {
            foreach (var parameter in parameters)
            {
                foreach (var name in TextRules.PlaceholdersIn(parameter.Value).Where(n => !rules.Placeholders.Contains(n)))
                {
                    Found.Add(Reason.PlaceholderNotAllowed(At(path), name));
                }
            }
        }

        public void Web(string address, string path)
        {
            var read = Addresses.ReadWebAddress(address);
            if (!read.Ok)
            {
                Found.Add(Reason.InvalidWebAddress(At(path), address, read.Problem!));
                return;
            }
            if (!enforce)
            {
                return;
            }
            var web = read.Value!;
            if (!Addresses.DomainAllowed(web.Host, rules.WebDomains))
            {
                Found.Add(Reason.DomainNotAllowed(At(path), web.Host));
                return;
            }
            foreach (var parameter in web.Parameters)
            {
                if (!TextData.Instance.UtmParameters.Contains(parameter.Name) && !rules.WebParameters.Contains(parameter.Name))
                {
                    Found.Add(Reason.WebParameterNotAllowed(At(path), web.Host, parameter.Name));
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
                    Found.Add(Reason.PathNotAllowed(At(path), written));
                    return;
                }
                if (segments.Any(s => Addresses.DigitCount(s) >= 7))
                {
                    Found.Add(Reason.PathNumberNotAllowed(At(path), written));
                }
                Found.AddRange(parameters.Select(p => Reason.PathParameterNotAllowed(At(path), written, p.Name)));
                return;
            }
            if (!names.Contains("*"))
            {
                Found.AddRange(parameters.Where(p => !names.Contains(p.Name)).Select(p => Reason.PathParameterNotAllowed(At(path), written, p.Name)));
            }
            Placeholders(parameters, path);
        }

        public void DeepLink(string address, string path, List<AddressParameter> extra)
        {
            AddressRead<AppPath> read;
            if (address.StartsWith("/", StringComparison.Ordinal))
            {
                read = Addresses.ReadAppPath(address);
            }
            else if (address.StartsWith("https://", StringComparison.Ordinal))
            {
                var web = Addresses.ReadWebAddress(address);
                if (!web.Ok)
                {
                    Found.Add(Reason.InvalidWebAddress(At(path), address, web.Problem!));
                    return;
                }
                var value = web.Value!;
                if (enforce && !Addresses.DomainAllowed(value.Host, rules.WebDomains))
                {
                    Found.Add(Reason.DomainNotAllowed(At(path), value.Host));
                    return;
                }
                if (value.Fragment is not null)
                {
                    Found.Add(Reason.InvalidAppAddress(At(path), address));
                    return;
                }
                // The phone hands the link to the app, so its path and parameters follow the app path rules too
                var query = string.Join("&", value.Parameters.Select(p => p.Name + "=" + p.Value));
                read = Addresses.ReadAppPath((value.Path.Length == 0 ? "/" : value.Path) + (query.Length == 0 ? string.Empty : "?" + query));
            }
            else
            {
                var scheme = Addresses.SchemeOf(address);
                if (scheme is null)
                {
                    Found.Add(Reason.InvalidAppAddress(At(path), address));
                    return;
                }
                if (enforce && !rules.AppSchemes.Contains(scheme))
                {
                    Found.Add(Reason.SchemeNotAllowed(At(path), scheme));
                    return;
                }
                read = Addresses.ReadAppLink(address);
            }
            if (!read.Ok)
            {
                Found.Add(Reason.InvalidAppAddress(At(path), address));
                return;
            }
            var all = new List<AddressParameter>(read.Value!.Parameters);
            foreach (var parameter in extra)
            {
                if (all.Any(p => p.Name == parameter.Name))
                {
                    Found.Add(Reason.InvalidAppAddress(At(path), address));
                    return;
                }
                all.Add(parameter);
            }
            AppPathCheck(read.Value.Segments, all, path);
        }

        public void Action(object? value, string path, Dictionary<string, object?>? links)
        {
            if (!Js.IsObject(value))
            {
                Found.Add(Reason.InvalidAction(At(path)));
                return;
            }
            var action = Js.Obj(value);
            if (Get(action, "type") is not string type)
            {
                Found.Add(Reason.InvalidAction(At(path)));
                return;
            }
            if (!ActionFields.TryGetValue(type, out var fields))
            {
                Found.Add(Reason.UnknownAction(At(Documents.Pointer(path, "type")), type));
                return;
            }
            if (action.Keys.Any(k => Array.IndexOf(fields, k) < 0))
            {
                Found.Add(Reason.InvalidAction(At(path)));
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
                        Found.Add(Reason.InvalidAction(At(Documents.Pointer(path, "path"))));
                    }
                    var fallback = Get(action, "fallback");
                    if (fallback is not null)
                    {
                        var fallbackPath = Documents.Pointer(path, "fallback");
                        if (!Js.IsObject(fallback) || Js.Obj(fallback).Count != 1)
                        {
                            Found.Add(Reason.InvalidAction(At(fallbackPath)));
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
                            Found.Add(Reason.InvalidAction(At(fallbackPath)));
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
                        Found.Add(Reason.InvalidAction(At(Documents.Pointer(path, "url"))));
                    }
                    if (action.ContainsKey("open_in") && !Equals(action["open_in"], "in_app") && !Equals(action["open_in"], "browser"))
                    {
                        Found.Add(Reason.InvalidAction(At(Documents.Pointer(path, "open_in"))));
                    }
                    if (action.ContainsKey("add_utm") && action["add_utm"] is not bool)
                    {
                        Found.Add(Reason.InvalidAction(At(Documents.Pointer(path, "add_utm"))));
                    }
                    break;
                case "clikgate_link":
                    var id = Get(action, "link_id");
                    if (!Documents.Matches(Documents.Id, id))
                    {
                        Found.Add(Reason.InvalidAction(At(Documents.Pointer(path, "link_id"))));
                    }
                    else if (links is null || !Js.IsObject(Get(links, (string)id!)))
                    {
                        Found.Add(Reason.LinkNotListed(At(Documents.Pointer(path, "link_id")), (string)id!));
                    }
                    break;
                case "message":
                    if (!Documents.Matches(Documents.Id, Get(action, "message_id")))
                    {
                        Found.Add(Reason.InvalidAction(At(Documents.Pointer(path, "message_id"))));
                    }
                    break;
                case "referral_invite":
                    var program = Get(action, "program_id");
                    if (program is not null && !Documents.Matches(Documents.Id, program))
                    {
                        Found.Add(Reason.InvalidAction(At(Documents.Pointer(path, "program_id"))));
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
                Found.Add(Reason.InvalidAction(At(Documents.Pointer(path, "key"))));
                return;
            }
            var values = Get(value, "values");
            if (values is not null && !Js.IsObject(values))
            {
                Found.Add(Reason.InvalidAction(At(Documents.Pointer(path, "values"))));
                return;
            }
            var pattern = rules.CustomActions.FirstOrDefault(item => item.Key == key);
            if (enforce && pattern is null)
            {
                Found.Add(Reason.CustomActionNotAllowed(At(Documents.Pointer(path, "key")), key));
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
                if (!Addresses.CustomActionKey.IsMatch(name) || !scalar || (item is string s && s.Length > MaxValueLength))
                {
                    Found.Add(Reason.InvalidAction(At(valuePath)));
                    continue;
                }
                if (enforce && pattern is not null && !pattern.Values.Contains("*") && !pattern.Values.Contains(name))
                {
                    Found.Add(Reason.CustomValueNotAllowed(At(valuePath), key, name));
                    continue;
                }
                if (item is string text)
                {
                    Text(text, valuePath, null, true);
                }
            }
        }

        public void Walk(object? value, string path, Dictionary<string, object?>? links, ICollection<string>? assets)
        {
            if (value is string text)
            {
                if (AddressLike.IsMatch(text))
                {
                    Found.Add(Reason.AddressOutsideAction(At(path), text));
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
                if (assets is not null && entry.Key is "asset_id" or "image" && entry.Value is string asset)
                {
                    Use(assets, asset + "\n" + itemPath);
                }
                Walk(entry.Value, itemPath, links, assets);
            }
        }

        public void Assets(object? value, bool present, List<string> used)
        {
            var listed = Js.IsObject(value) ? Js.Obj(value) : null;
            if (present && listed is null)
            {
                Found.Add(Reason.InvalidDocument(At("/message/assets")));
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
                        Found.Add(Reason.InvalidAsset(At(path), id));
                        continue;
                    }
                    foreach (var v in Js.Entries(Js.Obj(variants)))
                    {
                        var ok = Js.IsObject(v.Value)
                            && Get(Js.Obj(v.Value), "sha256") is string sha && Sha256Pattern.IsMatch(sha)
                            && Js.IsInteger(Get(Js.Obj(v.Value), "bytes"), 1, MaxAssetBytes);
                        if (!ok)
                        {
                            Found.Add(Reason.InvalidAsset(At(Documents.Pointer(Documents.Pointer(path, "variants"), v.Key)), id));
                        }
                    }
                }
            }
            foreach (var entry in used)
            {
                var split = entry.IndexOf('\n');
                var id = entry.Substring(0, split);
                if (listed is null || !Js.IsObject(Get(listed, id)))
                {
                    Found.Add(Reason.AssetNotListed(At(entry.Substring(split + 1)), id));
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
                Found.Add(Reason.InvalidDocument(At("/message/links")));
                return null;
            }
            foreach (var entry in Js.Entries(Js.Obj(value)))
            {
                var id = entry.Key;
                var path = Documents.Pointer("/message/links", id);
                if (!Documents.Id.IsMatch(id) || !Js.IsObject(entry.Value) || Js.Obj(entry.Value).Count != 2 || !Js.Obj(entry.Value).ContainsKey("deep_link") || !Js.Obj(entry.Value).ContainsKey("web_url"))
                {
                    Found.Add(Reason.InvalidLink(At(path), id));
                    continue;
                }
                var link = Js.Obj(entry.Value);
                var deep = link["deep_link"];
                var web = link["web_url"];
                if (deep is null && web is null)
                {
                    Found.Add(Reason.InvalidLink(At(path), id));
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
                        Found.Add(Reason.InvalidLink(At(Documents.Pointer(path, "web_url")), id));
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
                    Found.Add(Reason.InvalidLink(At(deepPath), id));
                    continue;
                }
                // What the link hands the app besides the path counts as that path's parameters
                var extra = new List<AddressParameter>();
                var fine = true;
                foreach (var d in Js.Entries(Js.Obj(data)))
                {
                    var item = d.Value;
                    var scalar = item is null || Js.IsNumber(item) || item is bool || (item is string s && s.Length <= MaxValueLength);
                    if (!DataName.IsMatch(d.Key) || !scalar)
                    {
                        fine = false;
                    }
                    else
                    {
                        extra.Add(new AddressParameter(d.Key, item is string ? string.Empty : Js.Str(item)));
                    }
                }
                if (!fine)
                {
                    Found.Add(Reason.InvalidLink(At(Documents.Pointer(deepPath, "data")), id));
                }
                else
                {
                    DeepLink((string)Js.Obj(deep)["path"]!, Documents.Pointer(deepPath, "path"), extra);
                }
            }
            return Js.Obj(value);
        }
    }

    private static void Use(ICollection<string> used, string entry)
    {
        if (!used.Contains(entry))
        {
            used.Add(entry);
        }
    }

    /// <summary>
    /// Checks one message document. With <paramref name="enforce"/> false (the <c>automatic</c> mode) only the
    /// structure is checked. Returns every reason found, in document order; an empty list means it may be signed.
    /// </summary>
    public static List<Reason> Check(MessageDocument document, SigningRules rules, int index, bool enforce)
    {
        var check = new Checker(rules, index, enforce);
        var message = document.Message;
        var schema = Get(message, "schema_version");
        if (!TextData.Instance.SchemaVersions.Any(v => Js.Same(v, schema)))
        {
            return [Reason.UnsupportedSchemaVersion(Reason.Where.Of(index, "/message/schema_version"))];
        }
        var links = check.Links(Get(message, "links"), message.ContainsKey("links"));
        var used = new List<string>();
        foreach (var entry in Js.Entries(message))
        {
            var path = Documents.Pointer("/message", entry.Key);
            switch (entry.Key)
            {
                case "links" or "assets":
                    continue;
                case "translations":
                    check.Texts(entry.Value, path, true);
                    break;
                case "placeholder_fallbacks":
                    check.Texts(entry.Value, path, false);
                    break;
                default:
                    check.Walk(entry.Value, path, links, entry.Key is "content" or "image_overrides" ? used : null);
                    break;
            }
        }
        if (Js.IsObject(Get(message, "image_overrides")))
        {
            CollectOverrides(message["image_overrides"], "/message/image_overrides", used);
        }
        check.Assets(Get(message, "assets"), message.ContainsKey("assets"), used);
        return check.Found;
    }

    private static void CollectOverrides(object? value, string path, List<string> used)
    {
        if (value is string text)
        {
            Use(used, text + "\n" + path);
        }
        else if (Js.IsObject(value))
        {
            foreach (var entry in Js.Entries(Js.Obj(value)))
            {
                CollectOverrides(entry.Value, Documents.Pointer(path, entry.Key), used);
            }
        }
    }
}
