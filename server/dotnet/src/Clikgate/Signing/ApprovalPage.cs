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

    /// <summary>The most pictures one page fetches, and the most bytes it reads for each.</summary>
    private const int MaxPictures = 12;
    private const long MaxPictureBytes = 1_048_576;

    /// <summary>The most characters of a document's own text the page prints.</summary>
    private const int MaxRawCharacters = 200_000;

    private const string Style =
        "body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:760px;padding:16px;color:#111;background:#fff}h1{font-size:22px}h2{font-size:18px;margin-top:28px}"
        + "table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top;word-break:break-word}"
        + "code,pre{font-size:14px}pre{white-space:pre-wrap;word-break:break-all}img{max-width:240px;max-height:240px;display:block}.warn{color:#a40000}button{font-size:16px;padding:10px 18px;margin-right:12px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box}";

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

    private static void Actions(object? value, string path, List<(string Path, Dictionary<string, object?> Action)> output)
    {
        if (Js.IsArray(value))
        {
            var list = Js.Arr(value);
            for (var i = 0; i < list.Count; i++)
            {
                Actions(list[i], path + "/" + i.ToString(CultureInfo.InvariantCulture), output);
            }
        }
        else if (Js.IsObject(value))
        {
            foreach (var e in Js.Entries(Js.Obj(value)))
            {
                if (e.Key is "action" or "tap_action" && Js.IsObject(e.Value))
                {
                    output.Add((path + "/" + e.Key, Js.Obj(e.Value)));
                }
                else
                {
                    Actions(e.Value, path + "/" + e.Key, output);
                }
            }
        }
    }

    /// <summary>Every text of the app's own that a layout names (<c>translation_key</c>), with where it is.</summary>
    private static void TranslationKeys(object? value, string path, List<(string Path, string Key)> output)
    {
        if (Js.IsArray(value))
        {
            var list = Js.Arr(value);
            for (var i = 0; i < list.Count; i++)
            {
                TranslationKeys(list[i], path + "/" + i.ToString(CultureInfo.InvariantCulture), output);
            }
        }
        else if (Js.IsObject(value))
        {
            foreach (var e in Js.Entries(Js.Obj(value)))
            {
                if (e.Key == "translation_key" && e.Value is string key)
                {
                    output.Add((path + "/" + e.Key, key));
                }
                else
                {
                    TranslationKeys(e.Value, path + "/" + e.Key, output);
                }
            }
        }
    }

    private static string Describe(Dictionary<string, object?> action, object? links)
    {
        var type = Js.Str(Get(action, "type"));
        switch (type)
        {
            case "deep_link":
                var fallback = Get(action, "fallback");
                var extra = Js.IsObject(fallback) ? " (if the app doesn't know it: " + Js.Str(Get(Js.Obj(fallback), "path") ?? Get(Js.Obj(fallback), "url")) + ")" : string.Empty;
                return "Opens the app page " + Js.Str(Get(action, "path")) + extra;
            case "web":
                return "Opens the web page " + Js.Str(Get(action, "url"));
            case "clikgate_link":
                var link = Js.IsObject(links) ? Get(Js.Obj(links), Js.Str(Get(action, "link_id"))) : null;
                var parts = new List<string>();
                if (Js.IsObject(link) && Js.IsObject(Get(Js.Obj(link), "deep_link")))
                {
                    var deep = Js.Obj(Js.Obj(link)["deep_link"]);
                    parts.Add("the app page " + Js.Str(Get(deep, "path")) + " with " + (deep.TryGetValue("data", out var data) ? Json(data) : string.Empty));
                }
                if (Js.IsObject(link) && Get(Js.Obj(link), "web_url") is string web)
                {
                    parts.Add("the web page " + web);
                }
                return "Opens a Clikgate link: " + (parts.Count == 0 ? "no destination listed" : string.Join(", or ", parts));
            case "custom":
                return "Runs your app's own action " + Js.Str(Get(action, "key")) + " with " + Json(Get(action, "values") ?? new Dictionary<string, object?>());
            case "message":
                return "Shows another in-app message (" + Js.Str(Get(action, "message_id")) + ")";
            case "referral_invite":
                return "Opens the referral share sheet. What it shares is decided by Clikgate when it is tapped, and is not signed";
            case "close":
                return "Closes the message";
            default:
                return "Unknown action: " + type;
        }
    }

    /// <summary>Fetches and checks pictures for a page: each distinct checksum once, only from the hosts the settings list.</summary>
    private sealed class Pictures(Signer signer, object? urls, IHttpFetch fetch)
    {
        private readonly Dictionary<string, string> _done = new(StringComparer.Ordinal);
        private int _fetched;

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
            if (_fetched >= MaxPictures)
            {
                return Missing("this page shows at most " + MaxPictures.ToString(CultureInfo.InvariantCulture) + " pictures.");
            }
            _fetched++;
            try
            {
                var response = await Fetches.BoundedAsync(fetch, "GET", address, new Dictionary<string, string>(), null, TimeSpan.FromSeconds(10), MaxPictureBytes, ct).ConfigureAwait(false);
                var bytes = response.Status == 200 ? response.Body : null;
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

    private static async Task<(string Html, bool Complete)> SummaryAsync(SigningRequest request, string mode, Pictures pictures, CancellationToken ct)
    {
        var p = request.Publisher;
        var who = p.Type == "user" ? (p.Email ?? string.Empty) + " (" + (p.Role ?? string.Empty) + ")" : "API key " + (p.ApiKeyPrefix ?? string.Empty);
        var a = request.Approver;
        var approved = a is null ? "nobody" : (a.Email ?? a.ApiKeyPrefix ?? string.Empty) + " (" + (a.Role ?? string.Empty) + ")";
        var name = Get(request.Info, "message_name") as string ?? request.Id;
        var complete = true;
        var html = new StringBuilder();
        html.Append("<table>").Append(Row("Message, as Clikgate names it", Escape(name))).Append(Row("Published in Clikgate by", Escape(who))).Append(Row("Approved in Clikgate by", Escape(approved)))
            .Append("</table><p>The three lines above are what Clikgate reports. Everything below is read from what would be signed.</p>");
        for (var index = 0; index < request.Documents.Count; index++)
        {
            var text = request.Documents[index];
            var read = Documents.ReadMessage(text);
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
                .Append(Row("Shows in", Escape(apps))).Append(Row("From", Escape(Time(d.NotBefore)))).Append(Row("Until", Escape(Time(d.NotAfter))))
                .Append(Row("Preview", d.Preview ? "yes, on the one paired phone " + Code(d.PreviewDevice ?? string.Empty) : "no")).Append("</table>");
            var other = Js.Entries(message).Where(e => !KnownParts.Contains(e.Key)).ToList();
            html.Append("<h2>Format, place and timing</h2>").Append(other.Count == 0 ? "<p>None.</p>" : "<table>" + string.Concat(other.Select(e => Row(e.Key, Code(Json(e.Value))))) + "</table>");
            if (Js.IsObject(Get(message, "translations")))
            {
                foreach (var language in Js.Entries(Js.Obj(message["translations"])))
                {
                    var rows = Js.IsObject(language.Value)
                        ? string.Concat(Js.Entries(Js.Obj(language.Value)).Select(t => "<tr><td>" + Code(t.Key) + "</td><td>" + Escape(Js.Str(t.Value)) + "</td></tr>"))
                        : string.Empty;
                    html.Append("<h2>Text: ").Append(Escape(language.Key)).Append("</h2><table>").Append(rows).Append("</table>");
                }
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
                        html.Append("<tr><td>").Append(Code("{" + fallback.Key + "}")).Append("</td><td>").Append(Escape(item.Key)).Append("</td><td>").Append(Escape(Js.Str(item.Value))).Append("</td></tr>");
                    }
                }
                html.Append("</table>");
            }
            var keys = new List<(string Path, string Key)>();
            TranslationKeys(Get(message, "content"), string.Empty, keys);
            if (keys.Count > 0)
            {
                html.Append("<h2>Texts of your own app</h2><p>These blocks show a text that is built into your app. It is not part of the message and is not shown here.</p><table>")
                    .Append(string.Concat(keys.Select(k => "<tr><td>" + Code(k.Path) + "</td><td>" + Code(k.Key) + "</td></tr>"))).Append("</table>");
            }
            var found = new List<(string Path, Dictionary<string, object?> Action)>();
            Actions(Get(message, "content"), string.Empty, found);
            html.Append("<h2>Buttons and taps</h2>").Append(found.Count == 0
                ? "<p>None.</p>"
                : "<table>" + string.Concat(found.Select(f => "<tr><td>" + Code(f.Path) + "</td><td>" + Escape(Describe(f.Action, Get(message, "links"))) + "</td></tr>")) + "</table>");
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
