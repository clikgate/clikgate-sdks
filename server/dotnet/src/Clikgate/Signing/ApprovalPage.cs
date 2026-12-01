using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Clikgate.Signing;

/// <summary>
/// The review page an approver opens from the link the signer sent (<c>approval.links</c>). It shows the whole message
/// as it would be signed (each image only after its bytes matched the checksum) and turns the decision into a token for
/// Clikgate to carry back. Opening the link never decides anything: only the form's POST does.
/// </summary>
public sealed class ApprovalPage(Signer signer, ISigningApi api, IHttpFetch? fetch)
{
    private static readonly string[] ImageTypes = ["image/png", "image/webp", "image/jpeg", "image/gif"];
    private const string Style =
        "body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:760px;padding:16px;color:#111;background:#fff}h1{font-size:22px}h2{font-size:18px;margin-top:28px}"
        + "table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top;word-break:break-word}"
        + "code{font-size:14px}img{max-width:240px;max-height:240px;display:block}.warn{color:#a40000}button{font-size:16px;padding:10px 18px;margin-right:12px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box}";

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
                    parts.Add("the app page " + Js.Str(Get(deep, "path")) + " with " + SigningJson.Stringify(Get(deep, "data")));
                }
                if (Js.IsObject(link) && Get(Js.Obj(link), "web_url") is string web)
                {
                    parts.Add("the web page " + web);
                }
                return "Opens a Clikgate link: " + (parts.Count == 0 ? "no destination listed" : string.Join(", or ", parts));
            case "custom":
                return "Runs your app's own action " + Js.Str(Get(action, "key")) + " with " + SigningJson.Stringify(Get(action, "values") ?? new Dictionary<string, object?>());
            case "message":
                return "Shows another in-app message (" + Js.Str(Get(action, "message_id")) + ")";
            case "referral_invite":
                return "Opens the referral share sheet";
            case "close":
                return "Closes the message";
            default:
                return "Unknown action: " + type;
        }
    }

    private async Task<string> ImagesAsync(MessageDocument document, object? urls, CancellationToken ct)
    {
        var assets = Get(document.Message, "assets");
        if (!Js.IsObject(assets) || Js.Obj(assets).Count == 0)
        {
            return "<p>No images.</p>";
        }
        var rows = new StringBuilder();
        var shown = 0;
        foreach (var entry in Js.Entries(Js.Obj(assets)))
        {
            var variants = Js.IsObject(entry.Value) && Js.IsObject(Get(Js.Obj(entry.Value), "variants")) ? Js.Entries(Js.Obj(Js.Obj(entry.Value)["variants"])) : [];
            // The largest variant is the one to look at
            var best = variants.OrderByDescending(v => Js.IsObject(v.Value) && Js.IsNumber(Get(Js.Obj(v.Value), "bytes")) ? Js.Number(Js.Obj(v.Value)["bytes"]) : 0).FirstOrDefault();
            var variant = best.Value is not null && Js.IsObject(best.Value) ? Js.Obj(best.Value) : null;
            var checksum = variant is not null && Get(variant, "sha256") is string sha ? sha : string.Empty;
            var address = Js.IsObject(urls) && Get(Js.Obj(urls), checksum) is string a ? a : null;
            var picture = "<span class=\"warn\">Not shown: no address was given for this image.</span>";
            if (address is not null && fetch is not null && shown < 12 && address.StartsWith("https://", StringComparison.Ordinal))
            {
                shown++;
                try
                {
                    var response = await fetch.FetchAsync("GET", address, new Dictionary<string, string>(), null, TimeSpan.FromSeconds(10), ct).ConfigureAwait(false);
                    var bytes = response.Status == 200 ? response.Body : null;
                    var type = variant is not null && Get(variant, "content_type") is string t && ImageTypes.Contains(t) ? t : null;
                    // Only the bytes with the signed checksum are the image phones will show
                    picture = bytes is not null && type is not null && bytes.Length <= 1_048_576 && SigningBytes.HexEncode(SigningBytes.Sha256(bytes)) == checksum
                        ? "<img alt=\"\" src=\"data:" + type + ";base64," + Convert.ToBase64String(bytes) + "\">"
                        : "<span class=\"warn\">Not shown: what Clikgate served for this image does not match the checksum that would be signed.</span>";
                }
                catch (Exception)
                {
                    picture = "<span class=\"warn\">Not shown: the image couldn't be fetched.</span>";
                }
            }
            rows.Append("<tr><td><code>").Append(Escape(entry.Key)).Append("</code><br><code>").Append(Escape(checksum)).Append("</code></td><td>").Append(picture).Append("</td></tr>");
        }
        return "<table><tr><th>Image and checksum</th><th>Picture</th></tr>" + rows + "</table>";
    }

    private async Task<string> SummaryAsync(SigningRequest request, CancellationToken ct)
    {
        var p = request.Publisher;
        var who = p.Type == "user" ? (p.Email ?? string.Empty) + " (" + (p.Role ?? string.Empty) + ")" : "API key " + (p.ApiKeyPrefix ?? string.Empty);
        var a = request.Approver;
        var approved = a is null ? "nobody" : (a.Email ?? a.ApiKeyPrefix ?? string.Empty) + " (" + (a.Role ?? string.Empty) + ")";
        var name = Get(request.Info, "message_name") as string ?? request.Id;
        var html = new StringBuilder();
        html.Append("<table><tr><th>Message</th><td>").Append(Escape(name)).Append("</td></tr><tr><th>Mode</th><td>").Append(Escape(request.Mode))
            .Append("</td></tr><tr><th>Published in Clikgate by</th><td>").Append(Escape(who)).Append("</td></tr><tr><th>Approved in Clikgate by</th><td>").Append(Escape(approved))
            .Append("</td></tr></table><p>The names above are what Clikgate reports. Everything below is exactly what would be signed.</p>");
        for (var index = 0; index < request.Documents.Count; index++)
        {
            var read = Documents.ReadMessage(request.Documents[index]);
            if (!read.Ok)
            {
                html.Append("<h2>Version ").Append(index + 1).Append("</h2><p class=\"warn\">This part can't be read and would not be signed.</p>");
                continue;
            }
            var d = read.Document!;
            var apps = d.AllApps ? "every app" : string.Join(", ", d.Apps.Select(app => app.Identifier + " (" + app.Platform + ")"));
            var message = d.Message;
            var place = Get(message, "place_key") ?? Get(message, "screen") ?? string.Empty;
            html.Append("<h2>").Append(Escape(d.Variant is null ? "The message" : "Variant " + d.Variant)).Append("</h2><table><tr><th>Shows in</th><td>").Append(Escape(apps))
                .Append("</td></tr><tr><th>From</th><td>").Append(Escape(Time(d.NotBefore))).Append("</td></tr><tr><th>Until</th><td>").Append(Escape(Time(d.NotAfter)))
                .Append("</td></tr><tr><th>Format and place</th><td>").Append(Escape(Js.Str(Get(message, "format") ?? string.Empty))).Append(' ').Append(Escape(Js.Str(place))).Append("</td></tr></table>");
            if (Js.IsObject(Get(message, "translations")))
            {
                foreach (var language in Js.Entries(Js.Obj(message["translations"])))
                {
                    var rows = Js.IsObject(language.Value)
                        ? string.Concat(Js.Entries(Js.Obj(language.Value)).Select(t => "<tr><td><code>" + Escape(t.Key) + "</code></td><td>" + Escape(Js.Str(t.Value)) + "</td></tr>"))
                        : string.Empty;
                    html.Append("<h2>Text: ").Append(Escape(language.Key)).Append("</h2><table>").Append(rows).Append("</table>");
                }
            }
            var found = new List<(string Path, Dictionary<string, object?> Action)>();
            Actions(Get(message, "content"), string.Empty, found);
            html.Append("<h2>Buttons and taps</h2>").Append(found.Count == 0
                ? "<p>None.</p>"
                : "<table>" + string.Concat(found.Select(f => "<tr><td><code>" + Escape(f.Path) + "</code></td><td>" + Escape(Describe(f.Action, Get(message, "links"))) + "</td></tr>")) + "</table>");
            html.Append("<h2>Images</h2>").Append(await ImagesAsync(d, Get(request.Info, "asset_urls"), ct).ConfigureAwait(false));
        }
        return html.ToString();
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

    /// <summary>Handles a request to the review page. GET with <c>?token=</c> shows it; POST records the decision. <paramref name="url"/> is the path and query.</summary>
    public async Task<SigningRoute.Response> HandleAsync(string method, string url, byte[] body, CancellationToken cancellationToken = default)
    {
        var verb = method.ToUpperInvariant();
        if (verb is not ("GET" or "POST"))
        {
            var none = Page(405, "Not available", string.Empty);
            var headers = new Dictionary<string, string>(none.Headers.ToDictionary(h => h.Key, h => h.Value), StringComparer.Ordinal) { ["Allow"] = "GET, POST" };
            return new SigningRoute.Response(405, headers, none.Body);
        }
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
        var link = token is null ? null : Approval.ReadToken(token, signer.PublicKeys());
        if (link is null || !Equals(Get(link, "type"), "approval_link") || Get(link, "request_id") is not string requestId || !Js.IsNumber(Get(link, "expires_at")))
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
        // The link was made for one exact content. Anything else is not what was sent for approval
        if (!Equals(Get(link, "documents_sha256"), digest))
        {
            return Page(409, "The message has changed", "<p class=\"warn\">What Clikgate holds now is not what this link was made for. Nothing was approved.</p>");
        }
        if (verb == "GET")
        {
            var html = await SummaryAsync(request, cancellationToken).ConfigureAwait(false)
                + "<h2>Your decision</h2><form method=\"post\"><input type=\"hidden\" name=\"token\" value=\"" + Escape(token!)
                + "\"><p><label>Your name or email, for your organisation's records<br><input name=\"approver\" maxlength=\"200\" required></label></p><p><button name=\"decision\" value=\"approved\">Approve and sign</button><button name=\"decision\" value=\"refused\">Refuse</button></p></form>";
            return Page(200, "Approve an in-app message", html);
        }
        form.TryGetValue("decision", out var raw);
        var decision = raw is "approved" or "refused" ? raw : null;
        var keys = signer.SigningKeys(request.Mode);
        if (decision is null || keys.Count == 0)
        {
            return Page(400, "Nothing was recorded", "<p>Choose Approve or Refuse.</p>");
        }
        try
        {
            form.TryGetValue("approver", out var approver);
            var decided = await Approval.DecisionTokenAsync(keys[0], request.Id, digest, decision, approver ?? string.Empty, signer.NowSeconds(), cancellationToken).ConfigureAwait(false);
            await api.SubmitApprovalAsync(request.Id, decided, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception)
        {
            return Page(502, "Your decision was not recorded", "<p>Clikgate could not be reached. Try again.</p>");
        }
        return Page(200, decision == "approved" ? "Approved" : "Refused", decision == "approved" ? "<p>Your signing service will now sign the message.</p>" : "<p>The message will not be signed.</p>");
    }
}
