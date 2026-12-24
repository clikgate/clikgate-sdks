using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Clikgate.Signing;

/// <summary>
/// The review page an approver opens from the link the signer sent (<c>approval.links</c>). It shows everything that
/// would be signed (each picture only after its bytes matched the checksum, and only from the hosts listed under
/// <c>approval.links.image_hosts</c>) and turns the decision into a token for Clikgate to carry back. Opening the link
/// never decides anything: only the form's POST does. When something that would be signed can't be shown, the page says
/// so and offers no approval. Serve it behind your own sign-in and pass who is signed in as the approver.
/// </summary>
public sealed class ApprovalPage(Signer signer, ISigningApi api, IHttpFetch? fetch)
{
    private static readonly string[] ImageTypes = ["image/png", "image/webp", "image/jpeg", "image/gif"];
    private static readonly string[] KnownParts = ["assets", "content", "image_overrides", "links", "placeholder_fallbacks", "translations"];

    /// <summary>The most pictures one page fetches, the most bytes it reads for each, and for all of them together.</summary>
    private const int MaxPictures = 60;
    private const long MaxPictureBytes = 1_048_576;
    private const long MaxPagePictureBytes = 20_971_520;

    /// <summary>The most characters of a document's own text the page prints.</summary>
    private const int MaxRawCharacters = 200_000;

    private const string Style =
        "body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:760px;padding:16px;color:#111;background:#fff}h1{font-size:22px}h2{font-size:18px;margin-top:28px}"
        + "table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top;word-break:break-word}"
        + "code,pre{font-size:14px}pre{white-space:pre-wrap;word-break:break-all}img{max-width:240px;max-height:240px;display:block}.warn{color:#a40000}button{font-size:16px;padding:10px 18px;margin-right:12px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box}"
        // A text of the message is set as a phone sets it: every line from its first letter, with its line breaks
        + ".t{unicode-bidi:plaintext;white-space:pre-wrap;text-align:start;margin:0 0 4px}.l{color:#555;font-size:13px;margin-top:6px}.n{color:#555;font-size:14px;margin:0 0 6px}";

    private static string Escape(string value) => value.Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;").Replace("\"", "&quot;").Replace("'", "&#39;");

    private static Dictionary<string, string> Headers() => new(StringComparer.Ordinal)
    {
        ["Content-Type"] = "text/html; charset=utf-8",
        ["Cache-Control"] = "no-store",
        ["Content-Security-Policy"] = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
        ["X-Content-Type-Options"] = "nosniff",
        // The link holds a token: it must not travel on in a Referer header
        ["Referrer-Policy"] = "no-referrer",
    };

    private static SigningRoute.Response Page(int status, string title, string body) => new(
        status,
        Headers(),
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>" + Escape(title)
        + "</title><style>" + Style + "</style></head><body><h1>" + Escape(title) + "</h1>" + body + "</body></html>");

    private static string Time(long? seconds) => seconds is null ? "none" : DateTimeOffset.FromUnixTimeSeconds(seconds.Value).UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);

    private static string Row(string name, string value) => "<tr><th>" + Escape(name) + "</th><td>" + value + "</td></tr>";

    private static string Code(string value) => "<code>" + Escape(value) + "</code>";

    private static string Json(object? value) => SigningJson.Stringify(value);

    private static object? Get(Dictionary<string, object?> map, string key) => map.TryGetValue(key, out var v) ? v : null;

    /// <summary>A part of an action as the page prints it: the text itself, and never the word a missing value turns into.</summary>
    private static string Said(object? value) => value as string ?? "(not given)";

    /// <summary>A page of the app as a button names it. An app link in its web form opens the page its path and parameters name.</summary>
    private static string AppPage(object? value)
    {
        if (value is not string text)
        {
            return "an app page (not given)";
        }
        if (text.StartsWith("https://", StringComparison.Ordinal))
        {
            var link = Addresses.ReadHttpsAppLink(text);
            return link.Ok ? "the app page " + link.Value!.Path + " (written as the app link " + text + ")" : "the app link " + text;
        }
        return "the app page " + text;
    }

    private static string Describe(Dictionary<string, object?> action, object? links)
    {
        var type = Said(Get(action, "type"));
        switch (type)
        {
            case "deep_link":
                var other = Get(action, "fallback") as Dictionary<string, object?>;
                var fallback = other is null ? string.Empty : " (if the app doesn't know it: " + (Get(other, "url") is string url ? "the web page " + url : AppPage(Get(other, "path"))) + ")";
                return "Opens " + AppPage(Get(action, "path")) + fallback;
            case "web":
                return "Opens the web page " + Said(Get(action, "url"));
            case "clikgate_link":
                var link = Js.IsObject(links) ? Get(Js.Obj(links), Said(Get(action, "link_id"))) : null;
                var parts = new List<string>();
                if (Js.IsObject(link) && Get(Js.Obj(link), "deep_link") is Dictionary<string, object?> deep)
                {
                    var data = Get(deep, "data") as Dictionary<string, object?>;
                    parts.Add(AppPage(Get(deep, "path")) + (data is null || data.Count == 0 ? string.Empty : " with " + Json(data)));
                }
                if (Js.IsObject(link) && Get(Js.Obj(link), "web_url") is string web)
                {
                    parts.Add("the web page " + web);
                }
                return "Opens a Clikgate link: " + (parts.Count == 0 ? "no destination listed" : string.Join(", or ", parts));
            case "custom":
                return "Runs your app's own action " + Said(Get(action, "key")) + " with " + Json(Get(action, "values") ?? new Dictionary<string, object?>());
            case "message":
                return "Shows another in-app message (" + Said(Get(action, "message_id")) + ")";
            case "referral_invite":
                return "Opens the referral share sheet. What it shares is decided by Clikgate when it is tapped, and is not signed";
            case "close":
                return "Closes the message";
            default:
                return "Unknown action: " + type;
        }
    }

    /// <summary>A text of the message in a cell: set as a phone sets it, each line from its first letter.</summary>
    private static string Cell(string value) => "<div class=\"t\" dir=\"auto\">" + Escape(value) + "</div>";

    /// <summary>
    /// One text as the page shows it: the way a phone draws it when it is given no values, the text as it is written when
    /// that differs, and, for a text that mixes writing directions, the order a phone shows it in.
    /// </summary>
    private static string Words(string value, MessageChecks.Fills fills, string? language)
    {
        var names = TextRules.PlaceholdersIn(value);
        var shown = language is null ? value : TextRules.WithFallbacks(value, fills.FallbacksFor(language));
        var html = Cell(shown);
        if (shown != value)
        {
            html += "<div class=\"n\">As it is written: " + Code(value) + "</div>";
        }
        var left = TextRules.PlaceholdersIn(shown).Where(names.Contains).ToList();
        if (left.Count > 0)
        {
            html += "<div class=\"n\">" + string.Join(", ", left.Select(name => Code("{" + name + "}"))) + ": filled in on the phone with a value that Clikgate sends when the message is delivered. Nobody signs that value.</div>";
        }
        else if (shown != value)
        {
            html += "<div class=\"n\">Shown here with its fallback texts. On a phone each name in braces may instead be a value that Clikgate sends when the message is delivered. Nobody signs that value.</div>";
        }
        if (TextRules.TextDirection(shown) == "mixed")
        {
            var orders = TextRules.ShownOrders(shown).FromLeft;
            var order = orders.Count > 0 ? orders[0] : shown;
            html += "<div class=\"n\">This text holds both writing directions, so a phone may show its parts in another order than they were typed in. Read from the left, it shows: <bdo dir=\"ltr\">" + Escape(order) + "</bdo></div>";
        }
        return html;
    }

    private sealed class OutlineRow
    {
        public int Depth { get; set; }

        public string Label { get; set; } = string.Empty;

        public List<(string Field, string Id)> Texts { get; } = [];

        public string? Image { get; set; }

        public List<(string Field, Dictionary<string, object?> Action)> Taps { get; } = [];

        public string? OwnText { get; set; }
    }

    /// <summary>The layout as an outline, in its own order: every block, and every other part that shows a text, an image or does something when tapped.</summary>
    private static void Outline(object? value, string path, int depth, HashSet<string> textIds, List<OutlineRow> rows)
    {
        if (value is List<object?> list)
        {
            for (var i = 0; i < list.Count; i++)
            {
                Outline(list[i], path + "/" + i.ToString(CultureInfo.InvariantCulture), depth, textIds, rows);
            }
            return;
        }
        if (value is not Dictionary<string, object?> map)
        {
            return;
        }
        var block = Get(map, "type") is string;
        var row = new OutlineRow
        {
            Depth = depth,
            Label = block ? Said(Get(map, "type")) + (Get(map, "id") is string id ? " " + id : string.Empty) : path.Length == 0 ? "the whole message" : path,
        };
        foreach (var e in Js.Entries(map))
        {
            if (e.Key is "action" or "tap_action" && e.Value is Dictionary<string, object?> action)
            {
                row.Taps.Add((e.Key, action));
            }
            else if (e.Key is "asset_id" or "image" && e.Value is string image)
            {
                row.Image = image;
            }
            else if (e.Key == "translation_key" && e.Value is string own)
            {
                row.OwnText = own;
            }
            else if (e.Key is not ("type" or "id") && e.Value is string text && textIds.Contains(text))
            {
                row.Texts.Add((e.Key, text));
            }
        }
        if (block || row.Texts.Count > 0 || row.Image is not null || row.Taps.Count > 0 || row.OwnText is not null)
        {
            rows.Add(row);
        }
        foreach (var e in Js.Entries(map))
        {
            if (e.Key is not ("action" or "tap_action"))
            {
                Outline(e.Value, path + "/" + e.Key, block ? depth + 1 : depth, textIds, rows);
            }
        }
    }

    /// <summary>Fetches and checks pictures for a page: each distinct checksum once, only from the hosts the settings list.</summary>
    private sealed class Pictures(Signer signer, object? urls, IHttpFetch fetch)
    {
        private readonly Dictionary<string, string> _done = new(StringComparer.Ordinal);
        private int _fetched;
        private long _bytes;

        public bool Complete { get; set; } = true;

        private string Missing(string why)
        {
            Complete = false;
            return "<span class=\"warn\">Not shown: " + Escape(why) + "</span>";
        }

        private async Task<string> LoadAsync(string checksum, string? type, CancellationToken ct)
        {
            var address = Js.IsObject(urls) && Get(Js.Obj(urls), checksum) is string a ? a : null;
            if (type is null)
            {
                return Missing("this is not a kind of picture the page can show.");
            }
            if (address is null)
            {
                return Missing("Clikgate gave no address for this picture.");
            }
            var read = Addresses.ReadWebAddress(address);
            if (!read.Ok || !Addresses.DomainAllowed(read.Value!.Host, signer.Rules.LinksImageHosts))
            {
                return Missing("its address is not on a host listed under approval.links.image_hosts in your signing settings" + (read.Ok ? " (" + read.Value!.Host + ")" : string.Empty) + ".");
            }
            if (_fetched >= MaxPictures || _bytes >= MaxPagePictureBytes)
            {
                return Missing("this page shows at most " + MaxPictures.ToString(CultureInfo.InvariantCulture) + " pictures, of 20 MB together.");
            }
            _fetched++;
            try
            {
                var response = await Fetches.BoundedAsync(fetch, "GET", address, new Dictionary<string, string>(), null, TimeSpan.FromSeconds(10), MaxPictureBytes, ct).ConfigureAwait(false);
                var bytes = response.Status == 200 ? response.Body : null;
                _bytes += bytes?.LongLength ?? 0;
                // Only the bytes with the signed checksum are the picture phones will show
                if (bytes is null || bytes.Length > MaxPictureBytes || SigningBytes.HexEncode(SigningBytes.Sha256(bytes)) != checksum)
                {
                    return Missing("what was served for this picture does not match the checksum that would be signed.");
                }
                return "<img alt=\"\" src=\"data:" + type + ";base64," + Convert.ToBase64String(bytes) + "\">";
            }
            catch (Exception)
            {
                return Missing("the picture couldn't be fetched, or is larger than 1 MB.");
            }
        }

        public async Task<string> ShowAsync(string checksum, string? type, CancellationToken ct)
        {
            if (_done.TryGetValue(checksum, out var earlier))
            {
                return earlier;
            }
            var html = await LoadAsync(checksum, type, ct).ConfigureAwait(false);
            _done[checksum] = html;
            return html;
        }
    }

    /// <summary>Every variant of every image: one picture for each distinct checksum, with the sizes that use it.</summary>
    private static async Task<string> ImagesAsync(MessageDocument document, Pictures pictures, CancellationToken ct)
    {
        var assets = Get(document.Message, "assets");
        if (!Js.IsObject(assets) || Js.Obj(assets).Count == 0)
        {
            return "<p>No images.</p>";
        }
        var rows = new StringBuilder();
        foreach (var entry in Js.Entries(Js.Obj(assets)))
        {
            var variants = Js.IsObject(entry.Value) && Js.IsObject(Get(Js.Obj(entry.Value), "variants")) ? Js.Entries(Js.Obj(Js.Obj(entry.Value)["variants"])) : [];
            var byChecksum = new List<(string Checksum, string? Type, List<string> Sizes)>();
            foreach (var v in variants)
            {
                var checksum = Js.IsObject(v.Value) && Get(Js.Obj(v.Value), "sha256") is string sha ? sha : string.Empty;
                var type = Js.IsObject(v.Value) && Get(Js.Obj(v.Value), "content_type") is string t && ImageTypes.Contains(t) ? t : null;
                var found = byChecksum.FindIndex(item => item.Checksum == checksum);
                if (found < 0)
                {
                    byChecksum.Add((checksum, type, [v.Key]));
                }
                else
                {
                    byChecksum[found].Sizes.Add(v.Key);
                }
            }
            if (byChecksum.Count == 0)
            {
                pictures.Complete = false;
                rows.Append("<tr><td>").Append(Code(entry.Key)).Append("</td><td><span class=\"warn\">Not shown: this image lists no picture.</span></td></tr>");
            }
            foreach (var (checksum, type, sizes) in byChecksum)
            {
                rows.Append("<tr><td>").Append(Code(entry.Key)).Append("<br>Sizes: ").Append(Escape(string.Join(", ", sizes))).Append("<br>").Append(Code(checksum))
                    .Append("</td><td>").Append(await pictures.ShowAsync(checksum, type, ct).ConfigureAwait(false)).Append("</td></tr>");
            }
        }
        return "<table><tr><th>Image, the sizes that show this picture, and its checksum</th><th>Picture</th></tr>" + rows + "</table>";
    }

    private static string Items(IReadOnlyList<string> items) => items.Count == 0 ? "none" : string.Join(", ", items.Select(Code));

    /// <summary>What a withdrawal request would sign: which message is taken away, and up to which version.</summary>
    private static (string Html, bool Complete) WithdrawalSummary(SigningRequest request, string mode, string name, string who)
    {
        var html = new StringBuilder();
        html.Append("<table>").Append(Row("What this is", "Taking an in-app message away, for good")).Append(Row("Message, as Clikgate names it", Escape(name))).Append(Row("Ended in Clikgate by", Escape(who)))
            .Append("</table><p>The lines above are what Clikgate reports. Everything below is read from what would be signed.</p>");
        var read = request.Documents.Count == 1 ? Documents.ReadWithdrawal(request.Documents[0]) : null;
        if (read is null || !read.Ok || read.Document!.Mode != mode)
        {
            html.Append("<p class=\"warn\">This notice can't be read, or isn't a ").Append(Escape(mode)).Append(" notice. It would not be signed.</p>");
            return (html.ToString(), false);
        }
        var text = request.Documents[0];
        var d = read.Document;
        html.Append("<h2>The notice</h2><table>").Append(Row("Message ID", Code(d.MessageId)))
            .Append(Row("Takes away", Escape("every version up to " + d.ThroughVersion.ToString(CultureInfo.InvariantCulture))))
            .Append(Row("Mode", Escape(d.Mode))).Append(Row("Written", Escape(Time(d.IssuedAt))))
            .Append("</table><p>Phones that receive this notice never show these versions again. It can't be undone; a later version can still be published.</p>");
        html.Append("<details><summary>The exact text that would be signed</summary><pre>").Append(Escape(text)).Append("</pre></details>");
        return (html.ToString(), true);
    }

    /// <summary>What a settings request would sign: the limits, the quiet screens and the web domains, for every app of the organisation.</summary>
    private static (string Html, bool Complete) SettingsSummary(SigningRequest request, string mode, string who, string approved)
    {
        var html = new StringBuilder();
        html.Append("<table>").Append(Row("What this is", "The delivery settings of your in-app messages")).Append(Row("Changed in Clikgate by", Escape(who))).Append(Row("Approved in Clikgate by", Escape(approved)))
            .Append("</table><p>The lines above are what Clikgate reports. Everything below is read from what would be signed.</p>");
        var d = request.Documents.Count == 1 ? Documents.ReadSettings(request.Documents[0]).Document : null;
        if (d is null || d.Mode != mode)
        {
            html.Append("<p class=\"warn\">These settings can't be read, or aren't ").Append(Escape(mode)).Append(" settings. They would not be signed.</p>");
            return (html.ToString(), false);
        }
        var text = request.Documents[0];
        string Whole(long value) => Escape(value.ToString(CultureInfo.InvariantCulture));
        html.Append("<h2>The settings</h2><table>")
            .Append(Row("Version", Whole(d.Version)))
            .Append(Row("Mode", Escape(d.Mode)))
            .Append(Row("Apply to", "every app of the organisation"))
            .Append(Row("Until", Escape(Time(d.NotAfter))))
            .Append(Row("Messages a day, at most", Whole(d.Limits.PerDay)))
            .Append(Row("Messages a week, at most", Whole(d.Limits.PerWeek)))
            .Append(Row("Pop-ups in one session, at most", Whole(d.Limits.OverlaysPerSession)))
            .Append(Row("Built-in quiet screens (sign-in, PIN, one-time code, password, payment)", d.QuietDefaults ? "on" : "<span class=\"warn\">off</span>"))
            .Append(Row("More quiet screens", Items(d.QuietScreens)))
            .Append(Row("More quiet words", Items(d.QuietWords)))
            .Append(Row("Web pages may be on", d.WebDomains is null ? "any domain your signing rules allow" : Items(d.WebDomains)))
            .Append("</table>");
        var cut = text.Length > MaxRawCharacters;
        html.Append("<details><summary>The exact text that would be signed").Append(cut ? " (the first part)" : string.Empty).Append("</summary><pre>")
            .Append(Escape(cut ? SigningText.FirstCodePoints(text, MaxRawCharacters) : text)).Append("</pre></details>");
        return (html.ToString(), true);
    }

    private static async Task<(string Html, bool Complete)> SummaryAsync(SigningRequest request, string mode, Pictures pictures, CancellationToken ct)
    {
        var p = request.Publisher;
        var who = p.Type == "user" ? (p.Email ?? string.Empty) + " (" + (p.Role ?? string.Empty) + ")" : "API key " + (p.ApiKeyPrefix ?? string.Empty);
        var a = request.Approver;
        var approved = a is null ? "nobody" : (a.Email ?? a.ApiKeyPrefix ?? string.Empty) + " (" + (a.Role ?? string.Empty) + ")";
        if (request.Purpose == "settings")
        {
            return SettingsSummary(request, mode, who, approved);
        }
        var name = Get(request.Info, "message_name") as string ?? request.Id;
        if (request.Purpose == "withdraw")
        {
            return WithdrawalSummary(request, mode, name, who);
        }
        var complete = true;
        var html = new StringBuilder();
        html.Append("<table>").Append(Row("Message, as Clikgate names it", Escape(name))).Append(Row("Published in Clikgate by", Escape(who))).Append(Row("Approved in Clikgate by", Escape(approved)))
            .Append("</table><p>The three lines above are what Clikgate reports. Everything below is read from what would be signed.</p>");
        for (var index = 0; index < request.Documents.Count; index++)
        {
            var text = request.Documents[index];
            var read = Documents.ReadMessage(text, true);
            if (!read.Ok || read.Document!.Mode != mode)
            {
                complete = false;
                html.Append("<h2>Part ").Append(index + 1).Append("</h2><p class=\"warn\">This part can't be read, or isn't a ").Append(Escape(mode)).Append(" message. It would not be signed.</p>");
                continue;
            }
            var d = read.Document!;
            var message = d.Message;
            var apps = d.AllApps ? "every app of the organisation" : string.Join(", ", d.Apps.Select(app => app.Identifier + " (" + app.Platform + ")"));
            html.Append("<h2>").Append(Escape(d.Variant is null ? "The message" : "Variant " + d.Variant)).Append("</h2><table>")
                .Append(Row("Message ID", Code(d.MessageId))).Append(Row("Version", Escape(d.Version.ToString(CultureInfo.InvariantCulture)))).Append(Row("Mode", Escape(d.Mode)))
                .Append(Row("Shows in", Escape(apps))).Append(Row("From", Escape(Time(d.NotBefore)))).Append(Row("Until", Escape(d.Preview ? "half an hour after it is signed" : Time(d.NotAfter))))
                .Append(Row("Preview", d.Preview ? "yes, on the one paired phone " + Code(d.PreviewDevice ?? string.Empty) : "no")).Append("</table>");
            var other = Js.Entries(message).Where(e => !KnownParts.Contains(e.Key)).ToList();
            html.Append("<h2>Format, place and timing</h2>").Append(other.Count == 0 ? "<p>None.</p>" : "<table>" + string.Concat(other.Select(e => Row(e.Key, Code(Json(e.Value))))) + "</table>");
            // The layout, block by block: its words in every language, its image, and what a tap does
            var fills = MessageChecks.Fills.Of(message);
            var languages = Get(message, "translations") is Dictionary<string, object?> translations
                ? Js.Entries(translations).Where(e => e.Value is Dictionary<string, object?>).Select(e => (Language: e.Key, Texts: Js.Obj(e.Value))).ToList()
                : [];
            var textIds = new HashSet<string>(languages.SelectMany(l => l.Texts.Keys), StringComparer.Ordinal);
            var rows = new List<OutlineRow>();
            Outline(Get(message, "content"), string.Empty, 0, textIds, rows);
            var used = new HashSet<string>(StringComparer.Ordinal);
            var assets = Get(message, "assets") as Dictionary<string, object?>;
            var lines = new List<string>();
            foreach (var item in rows)
            {
                var parts = new StringBuilder();
                foreach (var (field, id) in item.Texts)
                {
                    used.Add(id);
                    parts.Append("<div class=\"l\">").Append(field == "text" ? "Words" : "Words (" + Escape(field) + ")").Append(", text ").Append(Code(id)).Append("</div>");
                    foreach (var (language, texts) in languages)
                    {
                        parts.Append("<div class=\"l\">").Append(Escape(language)).Append("</div>")
                            .Append(Get(texts, id) is string value ? Words(value, fills, language) : "<div class=\"n\">No text in this language.</div>");
                    }
                }
                if (item.OwnText is not null)
                {
                    parts.Append("<div class=\"l\">A text of your own app</div><div class=\"n\">").Append(Code(item.OwnText)).Append(": built into your app. It is not part of the message and is not shown here.</div>");
                }
                if (item.Image is not null)
                {
                    // The picture of the first size here; every size is under "Images"
                    var asset = assets is null ? null : Get(assets, item.Image);
                    var variants = asset is Dictionary<string, object?> found && Get(found, "variants") is Dictionary<string, object?> v ? Js.Entries(v) : [];
                    var first = variants.Count > 0 ? variants[0].Value as Dictionary<string, object?> : null;
                    var checksum = first is not null && Get(first, "sha256") is string sha ? sha : null;
                    var type = first is not null && Get(first, "content_type") is string t && ImageTypes.Contains(t) ? t : null;
                    parts.Append("<div class=\"l\">Image ").Append(Code(item.Image)).Append("</div>")
                        .Append(checksum is null ? "<div class=\"n\">Not among the images of this message.</div>" : await pictures.ShowAsync(checksum, type, ct).ConfigureAwait(false));
                }
                foreach (var (field, action) in item.Taps)
                {
                    parts.Append("<div class=\"l\">").Append(field == "action" ? "When it is tapped" : "When the message is tapped").Append("</div><div class=\"n\">").Append(Escape(Describe(action, Get(message, "links")))).Append("</div>");
                }
                var indent = string.Concat(Enumerable.Repeat("&nbsp;&nbsp;&nbsp;", Math.Min(item.Depth, 12)));
                lines.Add("<tr><td>" + indent + Code(item.Label) + "</td><td>" + (parts.Length == 0 ? "<div class=\"n\">Shows nothing of its own.</div>" : parts.ToString()) + "</td></tr>");
            }
            html.Append("<h2>What people see and can tap, block by block</h2>")
                .Append(lines.Count == 0 ? "<p>The layout has no blocks.</p>" : "<table><tr><th>Block</th><th>Its words, its image and what a tap does</th></tr>" + string.Concat(lines) + "</table>");

            // Every other text of the message: signed too, though no block names it
            var unused = new List<string>();
            foreach (var (language, texts) in languages)
            {
                foreach (var e in Js.Entries(texts))
                {
                    if (!used.Contains(e.Key))
                    {
                        unused.Add("<tr><td>" + Escape(language) + "</td><td>" + Code(e.Key) + "</td><td>" + (e.Value is string value ? Words(value, fills, language) : Escape(Json(e.Value))) + "</td></tr>");
                    }
                }
            }
            if (unused.Count > 0)
            {
                html.Append("<h2>Texts that no block names</h2><table><tr><th>Language</th><th>Text</th><th>Words</th></tr>").Append(string.Concat(unused)).Append("</table>");
            }

            var fallbacks = Js.IsObject(Get(message, "placeholder_fallbacks")) ? Js.Entries(Js.Obj(message["placeholder_fallbacks"])) : [];
            html.Append("<h2>Shown when a value can&#39;t be filled in</h2>");
            if (fallbacks.Count == 0)
            {
                html.Append("<p>Nothing.</p>");
            }
            else
            {
                html.Append("<table><tr><th>In place of</th><th>Language</th><th>Text</th></tr>");
                foreach (var fallback in fallbacks)
                {
                    foreach (var item in Js.IsObject(fallback.Value) ? Js.Entries(Js.Obj(fallback.Value)) : [])
                    {
                        html.Append("<tr><td>").Append(Code("{" + fallback.Key + "}")).Append("</td><td>").Append(Escape(item.Key)).Append("</td><td>").Append(item.Value is string fallbackText ? Words(fallbackText, fills, null) : Escape(Json(item.Value))).Append("</td></tr>");
                    }
                }
                html.Append("</table>");
            }
            html.Append("<h2>Images</h2>").Append(await ImagesAsync(d, pictures, ct).ConfigureAwait(false));
            if (Js.IsObject(Get(message, "image_overrides")) && Js.Obj(message["image_overrides"]).Count > 0)
            {
                html.Append("<h2>Images that differ by language</h2><table><tr><th>Language</th><th>Block</th><th>Image</th></tr>");
                foreach (var language in Js.Entries(Js.Obj(message["image_overrides"])))
                {
                    foreach (var block in Js.IsObject(language.Value) ? Js.Entries(Js.Obj(language.Value)) : [])
                    {
                        html.Append("<tr><td>").Append(Escape(language.Key)).Append("</td><td>").Append(Code(block.Key)).Append("</td><td>").Append(Code(Js.Str(block.Value))).Append("</td></tr>");
                    }
                }
                html.Append("</table>");
            }
            var cut = text.Length > MaxRawCharacters;
            html.Append("<details><summary>The exact text that would be signed").Append(cut ? " (the first part)" : string.Empty).Append("</summary><pre>")
                .Append(Escape(cut ? SigningText.FirstCodePoints(text, MaxRawCharacters) : text)).Append("</pre></details>");
        }
        return (html.ToString(), complete && pictures.Complete);
    }

    private static Dictionary<string, string> Query(string text)
    {
        var output = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var pair in text.Split('&'))
        {
            if (pair.Length == 0)
            {
                continue;
            }
            var eq = pair.IndexOf('=');
            output[Decode(eq < 0 ? pair : pair.Substring(0, eq))] = eq < 0 ? string.Empty : Decode(pair.Substring(eq + 1));
        }
        return output;
    }

    private static string Decode(string text)
    {
        try
        {
            return Uri.UnescapeDataString(text.Replace('+', ' '));
        }
        catch (Exception)
        {
            return text;
        }
    }

    /// <summary>
    /// Handles a request to the review page. GET with <c>?token=</c> shows it; POST records the decision.
    /// <paramref name="url"/> is the path and query. <paramref name="approver"/> is who is signed in, when the page stands
    /// behind your own sign-in (it should): that name goes into the decision, and the page asks for none.
    /// </summary>
    public async Task<SigningRoute.Response> HandleAsync(string method, string url, byte[] body, CancellationToken cancellationToken = default, string? approver = null)
    {
        var verb = SigningText.AsciiLower(method) switch
        {
            "get" => "GET",
            "post" => "POST",
            _ => null,
        };
        if (verb is null)
        {
            var none = Page(405, "Not available", string.Empty);
            var headers = new Dictionary<string, string>(none.Headers.ToDictionary(h => h.Key, h => h.Value), StringComparer.Ordinal) { ["Allow"] = "GET, POST" };
            return new SigningRoute.Response(405, headers, none.Body);
        }
        var knownApprover = string.IsNullOrEmpty(approver) ? null : approver;
        var form = verb == "POST" ? Query(Encoding.UTF8.GetString(body, 0, Math.Min(body.Length, 16_384))) : new Dictionary<string, string>();
        string? token;
        if (verb == "POST")
        {
            form.TryGetValue("token", out token);
        }
        else
        {
            Query(url.IndexOf('?') >= 0 ? url.Substring(url.IndexOf('?') + 1) : string.Empty).TryGetValue("token", out token);
        }
        var signed = token is null ? null : Approval.ReadSignedToken(token, signer.PublicKeys());
        var link = signed?.Payload;
        var mode = link is not null && Get(link, "mode") is "live" or "test" ? (string)link["mode"]! : null;
        // A link counts only when a key that signs this mode made it: a test key can never open the door to a Live message
        var byRightKey = signed is not null && mode is not null && signer.SigningKeys(mode).Any(k => k.PublicKey.KeyId == signed.Value.KeyId);
        if (link is null || mode is null || !byRightKey || !Equals(Get(link, "type"), "approval_link") || Get(link, "request_id") is not string requestId || !Js.IsNumber(Get(link, "expires_at")))
        {
            return Page(403, "This link is not valid", "<p>Ask for a new approval link.</p>");
        }
        if (Js.Number(link["expires_at"]) < signer.NowSeconds())
        {
            return Page(403, "This link has expired", "<p>Ask the publisher to publish the message again.</p>");
        }
        SigningRequest.ReadResult read;
        try
        {
            read = SigningRequest.Read(await api.GetRequestAsync(requestId, cancellationToken).ConfigureAwait(false));
        }
        catch (Exception)
        {
            return Page(502, "The message couldn't be loaded", "<p>Clikgate did not return the request. It may already be signed, refused or cancelled.</p>");
        }
        var request = read.Request;
        if (request is null)
        {
            return Page(502, "The message couldn't be loaded", "<p>Clikgate returned a request that cannot be read.</p>");
        }
        var digest = Documents.DocumentsDigest(request.Documents);
        // The link was made for one exact content and one mode. Anything else is not what was sent for approval
        if (!Equals(Get(link, "documents_sha256"), digest) || request.Mode != mode || request.Id != requestId)
        {
            return Page(409, "The message has changed", "<p class=\"warn\">What Clikgate holds now is not what this link was made for. Nothing was approved.</p>");
        }
        var shown = await SummaryAsync(request, mode, new Pictures(signer, Get(request.Info, "asset_urls"), fetch ?? signer.FetchOf), cancellationToken).ConfigureAwait(false);
        if (verb == "GET")
        {
            var warning = shown.Complete ? string.Empty : "<p class=\"warn\">Part of this message could not be shown, so it can&#39;t be approved here. You can refuse it, or fix what is missing and open the link again.</p>";
            var approve = shown.Complete ? "<button name=\"decision\" value=\"approved\">Approve and sign</button>" : string.Empty;
            var who = knownApprover is null
                ? "<p><label>Your name or email, for your organisation&#39;s records<br><input name=\"approver\" maxlength=\"200\" required></label></p>"
                : "<p>Deciding as " + Escape(knownApprover) + ".</p>";
            var html = shown.Html + "<h2>Your decision</h2>" + warning + "<form method=\"post\"><input type=\"hidden\" name=\"token\" value=\"" + Escape(token!) + "\">" + who + "<p>" + approve + "<button name=\"decision\" value=\"refused\">Refuse</button></p></form>";
            return Page(200, "Approve an in-app message", html);
        }
        form.TryGetValue("decision", out var raw);
        var decision = raw is "approved" or "refused" ? raw : null;
        var keys = signer.SigningKeys(mode);
        if (decision is null || keys.Count == 0)
        {
            return Page(400, "Nothing was recorded", "<p>Choose Approve or Refuse.</p>");
        }
        if (decision == "approved" && !shown.Complete)
        {
            return Page(409, "Nothing was approved", "<p class=\"warn\">Part of this message could not be shown, so it can&#39;t be approved here.</p>");
        }
        try
        {
            form.TryGetValue("approver", out var typed);
            var decided = await Approval.DecisionTokenAsync(keys[0], request.Id, mode, digest, decision, knownApprover ?? typed ?? string.Empty, signer.NowSeconds(), cancellationToken).ConfigureAwait(false);
            await api.SubmitApprovalAsync(request.Id, decided, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception)
        {
            return Page(502, "Your decision was not recorded", "<p>Clikgate could not be reached. Try again.</p>");
        }
        return Page(200, decision == "approved" ? "Approved" : "Refused", decision == "approved" ? "<p>Your signing service will now sign the message.</p>" : "<p>The message will not be signed.</p>");
    }
}
