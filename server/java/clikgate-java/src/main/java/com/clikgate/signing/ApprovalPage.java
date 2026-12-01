package com.clikgate.signing;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The review page: the page an approver opens from the link the signer sent ({@code approval.links}). It is served by
 * the organisation's own server, shows the whole message as it would be signed (each image only after its bytes
 * matched the checksum to be signed), and turns the approver's decision into a token for Clikgate to carry back to a
 * signer. Opening the link never decides anything: only the form's POST does, so link previews and scanners are
 * harmless.
 */
public final class ApprovalPage {
  private static final List<String> IMAGE_TYPES = Arrays.asList("image/png", "image/webp", "image/jpeg", "image/gif");
  private static final String STYLE =
      "body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:760px;padding:16px;color:#111;background:#fff}h1{font-size:22px}h2{font-size:18px;margin-top:28px}"
          + "table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top;word-break:break-word}"
          + "code{font-size:14px}img{max-width:240px;max-height:240px;display:block}.warn{color:#a40000}button{font-size:16px;padding:10px 18px;margin-right:12px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box}";

  private final Signer signer;
  private final SigningApi api;
  private final @Nullable HttpFetch fetch;

  public ApprovalPage(Signer signer, SigningApi api, @Nullable HttpFetch fetch) {
    this.signer = signer;
    this.api = api;
    this.fetch = fetch;
  }

  private static String escape(String value) {
    return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&#39;");
  }

  private static Map<String, String> headers() {
    Map<String, String> out = new LinkedHashMap<>();
    out.put("Content-Type", "text/html; charset=utf-8");
    out.put("Cache-Control", "no-store");
    out.put("Content-Security-Policy", "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
    out.put("X-Content-Type-Options", "nosniff");
    // The link holds a token: it must not travel on in a Referer header
    out.put("Referrer-Policy", "no-referrer");
    return out;
  }

  private static SigningRoute.Response page(int status, String title, String body) {
    return new SigningRoute.Response(
        status,
        headers(),
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>"
            + escape(title)
            + "</title><style>"
            + STYLE
            + "</style></head><body><h1>"
            + escape(title)
            + "</h1>"
            + body
            + "</body></html>");
  }

  private static String time(@Nullable Long seconds) {
    return seconds == null ? "none" : DateTimeFormatter.ISO_INSTANT.format(Instant.ofEpochSecond(seconds));
  }

  private static void actions(@Nullable Object value, String path, List<Object[]> out) {
    if (Js.isArray(value)) {
      List<@Nullable Object> list = Js.array(value);
      for (int i = 0; i < list.size(); i++) actions(list.get(i), path + "/" + i, out);
    } else if (Js.isObject(value)) {
      for (Map.Entry<String, @Nullable Object> e : Js.entries(Js.object(value))) {
        if ((e.getKey().equals("action") || e.getKey().equals("tap_action")) && Js.isObject(e.getValue())) out.add(new Object[] {path + "/" + e.getKey(), Js.object(e.getValue())});
        else actions(e.getValue(), path + "/" + e.getKey(), out);
      }
    }
  }

  private static String describe(Map<String, @Nullable Object> action, @Nullable Object links) {
    String type = Js.string(action.get("type"));
    if (type.equals("deep_link")) {
      Object fallback = action.get("fallback");
      String extra = "";
      if (Js.isObject(fallback)) {
        Object target = Js.object(fallback).get("path") != null ? Js.object(fallback).get("path") : Js.object(fallback).get("url");
        extra = " (if the app doesn't know it: " + (target == null ? "undefined" : Js.string(target)) + ")";
      }
      return "Opens the app page " + Js.string(action.get("path")) + extra;
    }
    if (type.equals("web")) return "Opens the web page " + Js.string(action.get("url"));
    if (type.equals("clikgate_link")) {
      Object link = Js.isObject(links) ? Js.object(links).get(Js.string(action.get("link_id"))) : null;
      List<String> parts = new ArrayList<>();
      if (Js.isObject(link) && Js.isObject(Js.object(link).get("deep_link"))) {
        Map<String, @Nullable Object> deep = Js.object(Js.object(link).get("deep_link"));
        parts.add("the app page " + Js.string(deep.get("path")) + " with " + Json.stringify(deep.get("data")));
      }
      if (Js.isObject(link) && Js.object(link).get("web_url") instanceof String) parts.add("the web page " + Js.object(link).get("web_url"));
      return "Opens a Clikgate link: " + (parts.isEmpty() ? "no destination listed" : String.join(", or ", parts));
    }
    if (type.equals("custom")) return "Runs your app's own action " + Js.string(action.get("key")) + " with " + Json.stringify(action.get("values") == null ? new LinkedHashMap<String, Object>() : action.get("values"));
    if (type.equals("message")) return "Shows another in-app message (" + Js.string(action.get("message_id")) + ")";
    if (type.equals("referral_invite")) return "Opens the referral share sheet";
    if (type.equals("close")) return "Closes the message";
    return "Unknown action: " + type;
  }

  private String images(Documents.MessageDocument document, @Nullable Object urls) {
    Object assets = document.getMessage().get("assets");
    if (!Js.isObject(assets) || Js.object(assets).isEmpty()) return "<p>No images.</p>";
    StringBuilder rows = new StringBuilder();
    int shown = 0;
    for (Map.Entry<String, @Nullable Object> entry : Js.entries(Js.object(assets))) {
      String id = entry.getKey();
      Object asset = entry.getValue();
      List<Map.Entry<String, @Nullable Object>> variants =
          Js.isObject(asset) && Js.isObject(Js.object(asset).get("variants")) ? new ArrayList<>(Js.entries(Js.object(Js.object(asset).get("variants")))) : new ArrayList<Map.Entry<String, @Nullable Object>>();
      // The largest variant is the one to look at
      variants.sort((a, b) -> Double.compare(bytesOf(b.getValue()), bytesOf(a.getValue())));
      Map<String, @Nullable Object> variant = !variants.isEmpty() && Js.isObject(variants.get(0).getValue()) ? Js.object(variants.get(0).getValue()) : null;
      String checksum = variant != null && variant.get("sha256") instanceof String ? (String) variant.get("sha256") : "";
      String address = Js.isObject(urls) && Js.object(urls).get(checksum) instanceof String ? (String) Js.object(urls).get(checksum) : null;
      String picture = "<span class=\"warn\">Not shown: no address was given for this image.</span>";
      if (address != null && fetch != null && shown < 12 && address.startsWith("https://")) {
        shown++;
        try {
          HttpFetch.Response response = fetch.fetch("GET", address, new LinkedHashMap<String, String>(), null, Duration.ofSeconds(10));
          byte[] bytes = response.getStatus() == 200 ? response.getBody() : null;
          String type = variant != null && variant.get("content_type") instanceof String && IMAGE_TYPES.contains(variant.get("content_type")) ? (String) variant.get("content_type") : null;
          // Only the bytes with the signed checksum are the image phones will show
          if (bytes != null && type != null && bytes.length <= 1_048_576 && Bytes.hexEncode(Bytes.sha256(bytes)).equals(checksum)) {
            picture = "<img alt=\"\" src=\"data:" + type + ";base64," + Base64.getEncoder().encodeToString(bytes) + "\">";
          } else {
            picture = "<span class=\"warn\">Not shown: what Clikgate served for this image does not match the checksum that would be signed.</span>";
          }
        } catch (Exception e) {
          picture = "<span class=\"warn\">Not shown: the image couldn't be fetched.</span>";
        }
      }
      rows.append("<tr><td><code>").append(escape(id)).append("</code><br><code>").append(escape(checksum)).append("</code></td><td>").append(picture).append("</td></tr>");
    }
    return "<table><tr><th>Image and checksum</th><th>Picture</th></tr>" + rows + "</table>";
  }

  private static double bytesOf(@Nullable Object variant) {
    if (!Js.isObject(variant)) return 0;
    Object bytes = Js.object(variant).get("bytes");
    return bytes instanceof Number ? ((Number) bytes).doubleValue() : 0;
  }

  private String summary(SigningRequest request) {
    SigningRequest.Person publisher = request.publisher;
    String who = publisher.type.equals("user") ? orEmpty(publisher.email) + " (" + orEmpty(publisher.role) + ")" : "API key " + orEmpty(publisher.apiKeyPrefix);
    SigningRequest.Person approver = request.approver;
    String approved = approver == null ? "nobody" : (approver.email != null ? approver.email : orEmpty(approver.apiKeyPrefix)) + " (" + orEmpty(approver.role) + ")";
    String name = request.info.get("message_name") instanceof String ? (String) request.info.get("message_name") : request.id;
    StringBuilder html = new StringBuilder();
    html.append("<table><tr><th>Message</th><td>").append(escape(name)).append("</td></tr><tr><th>Mode</th><td>").append(escape(request.mode));
    html.append("</td></tr><tr><th>Published in Clikgate by</th><td>").append(escape(who)).append("</td></tr><tr><th>Approved in Clikgate by</th><td>").append(escape(approved));
    html.append("</td></tr></table><p>The names above are what Clikgate reports. Everything below is exactly what would be signed.</p>");
    for (int index = 0; index < request.documents.size(); index++) {
      Documents.Read<Documents.MessageDocument> read = Documents.readMessage(request.documents.get(index));
      if (!read.isOk()) {
        html.append("<h2>Version ").append(index + 1).append("</h2><p class=\"warn\">This part can't be read and would not be signed.</p>");
        continue;
      }
      Documents.MessageDocument d = read.getDocument();
      String apps;
      if (d.isAllApps()) {
        apps = "every app";
      } else {
        List<String> list = new ArrayList<>();
        for (Documents.AppRef app : d.getApps()) list.add(app.getIdentifier() + " (" + app.getPlatform() + ")");
        apps = String.join(", ", list);
      }
      Map<String, @Nullable Object> message = d.getMessage();
      Object place = message.get("place_key") != null ? message.get("place_key") : message.get("screen") != null ? message.get("screen") : "";
      html.append("<h2>").append(escape(d.getVariant() == null ? "The message" : "Variant " + d.getVariant())).append("</h2><table><tr><th>Shows in</th><td>").append(escape(apps));
      html.append("</td></tr><tr><th>From</th><td>").append(escape(time(d.getNotBefore()))).append("</td></tr><tr><th>Until</th><td>").append(escape(time(d.getNotAfter())));
      html.append("</td></tr><tr><th>Format and place</th><td>").append(escape(Js.string(message.get("format") == null ? "" : message.get("format")))).append(' ').append(escape(Js.string(place))).append("</td></tr></table>");
      Object translations = message.get("translations");
      if (Js.isObject(translations)) {
        for (Map.Entry<String, @Nullable Object> language : Js.entries(Js.object(translations))) {
          StringBuilder rows = new StringBuilder();
          if (Js.isObject(language.getValue())) {
            for (Map.Entry<String, @Nullable Object> text : Js.entries(Js.object(language.getValue()))) {
              rows.append("<tr><td><code>").append(escape(text.getKey())).append("</code></td><td>").append(escape(Js.string(text.getValue()))).append("</td></tr>");
            }
          }
          html.append("<h2>Text: ").append(escape(language.getKey())).append("</h2><table>").append(rows).append("</table>");
        }
      }
      List<Object[]> found = new ArrayList<>();
      actions(message.get("content"), "", found);
      html.append("<h2>Buttons and taps</h2>");
      if (found.isEmpty()) {
        html.append("<p>None.</p>");
      } else {
        html.append("<table>");
        for (Object[] item : found) html.append("<tr><td><code>").append(escape((String) item[0])).append("</code></td><td>").append(escape(describe(Js.object(item[1]), message.get("links")))).append("</td></tr>");
        html.append("</table>");
      }
      html.append("<h2>Images</h2>").append(images(d, request.info.get("asset_urls")));
    }
    return html.toString();
  }

  private static String orEmpty(@Nullable String value) {
    return value == null ? "" : value;
  }

  private static Map<String, String> query(String text) {
    Map<String, String> out = new LinkedHashMap<>();
    for (String pair : text.split("&", -1)) {
      if (pair.isEmpty()) continue;
      int eq = pair.indexOf('=');
      String name = decode(eq < 0 ? pair : pair.substring(0, eq));
      String value = eq < 0 ? "" : decode(pair.substring(eq + 1));
      out.put(name, value);
    }
    return out;
  }

  private static String decode(String text) {
    try {
      return URLDecoder.decode(text, "UTF-8");
    } catch (java.io.UnsupportedEncodingException | IllegalArgumentException e) {
      return text;
    }
  }

  /**
   * Handles a request to the review page. GET with {@code ?token=} shows the request; POST (the page's own form)
   * records the decision. {@code url} is the request's path and query.
   */
  public SigningRoute.Response handle(String method, String url, byte[] body) {
    String verb = method.toUpperCase(java.util.Locale.ROOT);
    if (!verb.equals("GET") && !verb.equals("POST")) {
      SigningRoute.Response none = page(405, "Not available", "");
      Map<String, String> h = new LinkedHashMap<>(none.getHeaders());
      h.put("Allow", "GET, POST");
      return new SigningRoute.Response(405, h, none.getBody());
    }
    Map<String, String> form = verb.equals("POST") ? query(new String(body, 0, Math.min(body.length, 16_384), StandardCharsets.UTF_8)) : new LinkedHashMap<String, String>();
    String token = verb.equals("POST") ? form.get("token") : query(url.contains("?") ? url.substring(url.indexOf('?') + 1) : "").get("token");
    Map<String, @Nullable Object> link = token == null ? null : Approval.readToken(token, signer.publicKeys());
    if (link == null || !"approval_link".equals(link.get("type")) || !(link.get("request_id") instanceof String) || !Js.isNumber(link.get("expires_at"))) {
      return page(403, "This link is not valid", "<p>Ask for a new approval link.</p>");
    }
    if (Js.number(link.get("expires_at")) < signer.nowSeconds()) return page(403, "This link has expired", "<p>Ask the publisher to publish the message again.</p>");
    SigningRequest.Read read;
    try {
      read = SigningRequest.read(api.getRequest((String) link.get("request_id")));
    } catch (Exception e) {
      return page(502, "The message couldn't be loaded", "<p>Clikgate did not return the request. It may already be signed, refused or cancelled.</p>");
    }
    SigningRequest request = read.request;
    if (request == null) return page(502, "The message couldn't be loaded", "<p>Clikgate returned a request that cannot be read.</p>");
    String digest = Documents.documentsDigest(request.documents);
    // The link was made for one exact content. Anything else is not what was sent for approval
    if (!digest.equals(link.get("documents_sha256"))) {
      return page(409, "The message has changed", "<p class=\"warn\">What Clikgate holds now is not what this link was made for. Nothing was approved.</p>");
    }
    if (verb.equals("GET")) {
      String html =
          summary(request)
              + "<h2>Your decision</h2><form method=\"post\"><input type=\"hidden\" name=\"token\" value=\""
              + escape(token)
              + "\"><p><label>Your name or email, for your organisation's records<br><input name=\"approver\" maxlength=\"200\" required></label></p><p><button name=\"decision\" value=\"approved\">Approve and sign</button><button name=\"decision\" value=\"refused\">Refuse</button></p></form>";
      return page(200, "Approve an in-app message", html);
    }
    String decision = "approved".equals(form.get("decision")) ? "approved" : "refused".equals(form.get("decision")) ? "refused" : null;
    List<SigningKey> keys = signer.signingKeys(request.mode);
    if (decision == null || keys.isEmpty()) return page(400, "Nothing was recorded", "<p>Choose Approve or Refuse.</p>");
    try {
      api.submitApproval(request.id, Approval.decisionToken(keys.get(0), request.id, digest, decision, form.get("approver") == null ? "" : form.get("approver"), signer.nowSeconds()));
    } catch (Exception e) {
      return page(502, "Your decision was not recorded", "<p>Clikgate could not be reached. Try again.</p>");
    }
    return page(200, decision.equals("approved") ? "Approved" : "Refused", decision.equals("approved") ? "<p>Your signing service will now sign the message.</p>" : "<p>The message will not be signed.</p>");
  }
}
