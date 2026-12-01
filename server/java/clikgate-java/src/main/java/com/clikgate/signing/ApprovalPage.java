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
 * the organisation's own server, shows everything that would be signed (each picture only after its bytes matched the
 * checksum, and only from the hosts listed under {@code approval.links.image_hosts}), and turns the approver's decision
 * into a token for Clikgate to carry back to a signer. Opening the link never decides anything: only the form's POST
 * does, so link previews and scanners are harmless. When something that would be signed can't be shown, the page says
 * so and offers no approval. Serve it behind your own sign-in and pass who is signed in as the approver.
 */
public final class ApprovalPage {
  private static final List<String> IMAGE_TYPES = Arrays.asList("image/png", "image/webp", "image/jpeg", "image/gif");
  private static final List<String> KNOWN_PARTS = Arrays.asList("assets", "content", "image_overrides", "links", "placeholder_fallbacks", "translations");
  /** The most pictures one page fetches, and the most bytes it reads for each. */
  private static final int MAX_PICTURES = 12;
  private static final long MAX_PICTURE_BYTES = 1_048_576;
  /** The most characters of a document's own text the page prints. */
  private static final int MAX_RAW_CHARACTERS = 200_000;
  private static final String STYLE =
      "body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:760px;padding:16px;color:#111;background:#fff}h1{font-size:22px}h2{font-size:18px;margin-top:28px}"
          + "table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top;word-break:break-word}"
          + "code,pre{font-size:14px}pre{white-space:pre-wrap;word-break:break-all}img{max-width:240px;max-height:240px;display:block}.warn{color:#a40000}button{font-size:16px;padding:10px 18px;margin-right:12px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box}";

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

  private static String row(String name, String value) {
    return "<tr><th>" + escape(name) + "</th><td>" + value + "</td></tr>";
  }

  private static String code(String value) {
    return "<code>" + escape(value) + "</code>";
  }

  /** Every text of the app's own that a layout names ({@code translation_key}), with where it is. */
  private static void translationKeys(@Nullable Object value, String path, List<String[]> out) {
    if (Js.isArray(value)) {
      List<@Nullable Object> list = Js.array(value);
      for (int i = 0; i < list.size(); i++) translationKeys(list.get(i), path + "/" + i, out);
    } else if (Js.isObject(value)) {
      for (Map.Entry<String, @Nullable Object> e : Js.entries(Js.object(value))) {
        if (e.getKey().equals("translation_key") && e.getValue() instanceof String) out.add(new String[] {path + "/" + e.getKey(), (String) e.getValue()});
        else translationKeys(e.getValue(), path + "/" + e.getKey(), out);
      }
    }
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
        parts.add("the app page " + Js.string(deep.get("path")) + " with " + (deep.containsKey("data") ? Json.stringify(deep.get("data")) : ""));
      }
      if (Js.isObject(link) && Js.object(link).get("web_url") instanceof String) parts.add("the web page " + Js.object(link).get("web_url"));
      return "Opens a Clikgate link: " + (parts.isEmpty() ? "no destination listed" : String.join(", or ", parts));
    }
    if (type.equals("custom")) return "Runs your app's own action " + Js.string(action.get("key")) + " with " + Json.stringify(action.get("values") == null ? new LinkedHashMap<String, Object>() : action.get("values"));
    if (type.equals("message")) return "Shows another in-app message (" + Js.string(action.get("message_id")) + ")";
    if (type.equals("referral_invite")) return "Opens the referral share sheet. What it shares is decided by Clikgate when it is tapped, and is not signed";
    if (type.equals("close")) return "Closes the message";
    return "Unknown action: " + type;
  }

  /** Fetches and checks pictures for a page: each distinct checksum once, only from the hosts the settings list. */
  private static final class Pictures {
    private final Signer signer;
    private final @Nullable Object urls;
    private final HttpFetch fetch;
    private final Map<String, String> done = new LinkedHashMap<>();
    private int fetched;
    boolean complete = true;

    Pictures(Signer signer, @Nullable Object urls, HttpFetch fetch) {
      this.signer = signer;
      this.urls = urls;
      this.fetch = fetch;
    }

    private String missing(String why) {
      complete = false;
      return "<span class=\"warn\">Not shown: " + escape(why) + "</span>";
    }

    private String load(String checksum, @Nullable String type) {
      String address = Js.isObject(urls) && Js.object(urls).get(checksum) instanceof String ? (String) Js.object(urls).get(checksum) : null;
      if (type == null) return missing("this is not a kind of picture the page can show.");
      if (address == null) return missing("Clikgate gave no address for this picture.");
      Addresses.Read<Addresses.WebAddress> read = Addresses.readWebAddress(address);
      if (!read.ok() || !Addresses.domainAllowed(read.value().host, signer.getRules().linksImageHosts)) {
        return missing("its address is not on a host listed under approval.links.image_hosts in your signing settings" + (read.ok() ? " (" + read.value().host + ")" : "") + ".");
      }
      if (fetched >= MAX_PICTURES) return missing("this page shows at most " + MAX_PICTURES + " pictures.");
      fetched++;
      try {
        HttpFetch.Response response = Approval.bounded(fetch, "GET", address, new LinkedHashMap<String, String>(), null, Duration.ofSeconds(10), MAX_PICTURE_BYTES);
        byte[] bytes = response.getStatus() == 200 ? response.getBody() : null;
        // Only the bytes with the signed checksum are the picture phones will show
        if (bytes == null || bytes.length > MAX_PICTURE_BYTES || !Bytes.hexEncode(Bytes.sha256(bytes)).equals(checksum)) {
          return missing("what was served for this picture does not match the checksum that would be signed.");
        }
        return "<img alt=\"\" src=\"data:" + type + ";base64," + Base64.getEncoder().encodeToString(bytes) + "\">";
      } catch (Exception e) {
        return missing("the picture couldn't be fetched, or is larger than 1 MB.");
      }
    }

    String show(String checksum, @Nullable String type) {
      String earlier = done.get(checksum);
      if (earlier != null) return earlier;
      String html = load(checksum, type);
      done.put(checksum, html);
      return html;
    }
  }

  /** Every variant of every image: one picture for each distinct checksum, with the sizes that use it. */
  private static String images(Documents.MessageDocument document, Pictures pictures) {
    Object assets = document.getMessage().get("assets");
    if (!Js.isObject(assets) || Js.object(assets).isEmpty()) return "<p>No images.</p>";
    StringBuilder rows = new StringBuilder();
    for (Map.Entry<String, @Nullable Object> entry : Js.entries(Js.object(assets))) {
      Object asset = entry.getValue();
      List<Map.Entry<String, @Nullable Object>> variants =
          Js.isObject(asset) && Js.isObject(Js.object(asset).get("variants")) ? Js.entries(Js.object(Js.object(asset).get("variants"))) : new ArrayList<Map.Entry<String, @Nullable Object>>();
      // checksum -> [type, sizes]
      Map<String, Object[]> byChecksum = new LinkedHashMap<>();
      for (Map.Entry<String, @Nullable Object> v : variants) {
        Map<String, @Nullable Object> variant = Js.isObject(v.getValue()) ? Js.object(v.getValue()) : null;
        String checksum = variant != null && variant.get("sha256") instanceof String ? (String) variant.get("sha256") : "";
        String type = variant != null && variant.get("content_type") instanceof String && IMAGE_TYPES.contains(variant.get("content_type")) ? (String) variant.get("content_type") : null;
        Object[] found = byChecksum.get(checksum);
        if (found == null) {
          List<String> sizes = new ArrayList<>();
          sizes.add(v.getKey());
          byChecksum.put(checksum, new Object[] {type, sizes});
        } else {
          @SuppressWarnings("unchecked")
          List<String> sizes = (List<String>) found[1];
          sizes.add(v.getKey());
        }
      }
      if (byChecksum.isEmpty()) {
        pictures.complete = false;
        rows.append("<tr><td>").append(code(entry.getKey())).append("</td><td><span class=\"warn\">Not shown: this image lists no picture.</span></td></tr>");
      }
      for (Map.Entry<String, Object[]> item : byChecksum.entrySet()) {
        @SuppressWarnings("unchecked")
        List<String> sizes = (List<String>) item.getValue()[1];
        rows.append("<tr><td>").append(code(entry.getKey())).append("<br>Sizes: ").append(escape(String.join(", ", sizes))).append("<br>").append(code(item.getKey()));
        rows.append("</td><td>").append(pictures.show(item.getKey(), (String) item.getValue()[0])).append("</td></tr>");
      }
    }
    return "<table><tr><th>Image, the sizes that show this picture, and its checksum</th><th>Picture</th></tr>" + rows + "</table>";
  }

  /** The page's account of a request, and whether everything that would be signed could be shown. */
  private static final class Shown {
    final String html;
    final boolean complete;

    Shown(String html, boolean complete) {
      this.html = html;
      this.complete = complete;
    }
  }

  private static Shown summary(SigningRequest request, String mode, Pictures pictures) {
    SigningRequest.Person publisher = request.publisher;
    String who = publisher.type.equals("user") ? orEmpty(publisher.email) + " (" + orEmpty(publisher.role) + ")" : "API key " + orEmpty(publisher.apiKeyPrefix);
    SigningRequest.Person approver = request.approver;
    String approved = approver == null ? "nobody" : (approver.email != null ? approver.email : orEmpty(approver.apiKeyPrefix)) + " (" + orEmpty(approver.role) + ")";
    String name = request.info.get("message_name") instanceof String ? (String) request.info.get("message_name") : request.id;
    boolean complete = true;
    StringBuilder html = new StringBuilder();
    html.append("<table>").append(row("Message, as Clikgate names it", escape(name))).append(row("Published in Clikgate by", escape(who))).append(row("Approved in Clikgate by", escape(approved)));
    html.append("</table><p>The three lines above are what Clikgate reports. Everything below is read from what would be signed.</p>");
    for (int index = 0; index < request.documents.size(); index++) {
      String text = request.documents.get(index);
      Documents.Read<Documents.MessageDocument> read = Documents.readMessage(text);
      if (!read.isOk() || !read.getDocument().getMode().equals(mode)) {
        complete = false;
        html.append("<h2>Part ").append(index + 1).append("</h2><p class=\"warn\">This part can't be read, or isn't a ").append(escape(mode)).append(" message. It would not be signed.</p>");
        continue;
      }
      Documents.MessageDocument d = read.getDocument();
      Map<String, @Nullable Object> message = d.getMessage();
      String apps;
      if (d.isAllApps()) {
        apps = "every app of the organisation";
      } else {
        List<String> list = new ArrayList<>();
        for (Documents.AppRef app : d.getApps()) list.add(app.getIdentifier() + " (" + app.getPlatform() + ")");
        apps = String.join(", ", list);
      }
      html.append("<h2>").append(escape(d.getVariant() == null ? "The message" : "Variant " + d.getVariant())).append("</h2><table>");
      html.append(row("Message ID", code(d.getMessageId()))).append(row("Version", escape(String.valueOf(d.getVersion())))).append(row("Mode", escape(d.getMode())));
      html.append(row("Shows in", escape(apps))).append(row("From", escape(time(d.getNotBefore())))).append(row("Until", escape(time(d.getNotAfter()))));
      html.append(row("Preview", d.isPreview() ? "yes, on the one paired phone " + code(orEmpty(d.getPreviewDevice())) : "no")).append("</table>");
      StringBuilder other = new StringBuilder();
      for (Map.Entry<String, @Nullable Object> e : Js.entries(message)) {
        if (!KNOWN_PARTS.contains(e.getKey())) other.append(row(e.getKey(), code(Json.stringify(e.getValue()))));
      }
      html.append("<h2>Format, place and timing</h2>").append(other.length() == 0 ? "<p>None.</p>" : "<table>" + other + "</table>");
      Object translations = message.get("translations");
      if (Js.isObject(translations)) {
        for (Map.Entry<String, @Nullable Object> language : Js.entries(Js.object(translations))) {
          StringBuilder rows = new StringBuilder();
          if (Js.isObject(language.getValue())) {
            for (Map.Entry<String, @Nullable Object> t : Js.entries(Js.object(language.getValue()))) {
              rows.append("<tr><td>").append(code(t.getKey())).append("</td><td>").append(escape(Js.string(t.getValue()))).append("</td></tr>");
            }
          }
          html.append("<h2>Text: ").append(escape(language.getKey())).append("</h2><table>").append(rows).append("</table>");
        }
      }
      Object fallbacks = message.get("placeholder_fallbacks");
      html.append("<h2>Shown when a value can&#39;t be filled in</h2>");
      if (!Js.isObject(fallbacks) || Js.object(fallbacks).isEmpty()) {
        html.append("<p>Nothing.</p>");
      } else {
        html.append("<table><tr><th>In place of</th><th>Language</th><th>Text</th></tr>");
        for (Map.Entry<String, @Nullable Object> fallback : Js.entries(Js.object(fallbacks))) {
          if (!Js.isObject(fallback.getValue())) continue;
          for (Map.Entry<String, @Nullable Object> item : Js.entries(Js.object(fallback.getValue()))) {
            html.append("<tr><td>").append(code("{" + fallback.getKey() + "}")).append("</td><td>").append(escape(item.getKey())).append("</td><td>").append(escape(Js.string(item.getValue()))).append("</td></tr>");
          }
        }
        html.append("</table>");
      }
      List<String[]> keys = new ArrayList<>();
      translationKeys(message.get("content"), "", keys);
      if (!keys.isEmpty()) {
        html.append("<h2>Texts of your own app</h2><p>These blocks show a text that is built into your app. It is not part of the message and is not shown here.</p><table>");
        for (String[] k : keys) html.append("<tr><td>").append(code(k[0])).append("</td><td>").append(code(k[1])).append("</td></tr>");
        html.append("</table>");
      }
      List<Object[]> found = new ArrayList<>();
      actions(message.get("content"), "", found);
      html.append("<h2>Buttons and taps</h2>");
      if (found.isEmpty()) {
        html.append("<p>None.</p>");
      } else {
        html.append("<table>");
        for (Object[] item : found) html.append("<tr><td>").append(code((String) item[0])).append("</td><td>").append(escape(describe(Js.object(item[1]), message.get("links")))).append("</td></tr>");
        html.append("</table>");
      }
      html.append("<h2>Images</h2>").append(images(d, pictures));
      Object overrides = message.get("image_overrides");
      if (Js.isObject(overrides) && !Js.object(overrides).isEmpty()) {
        html.append("<h2>Images that differ by language</h2><table><tr><th>Language</th><th>Block</th><th>Image</th></tr>");
        for (Map.Entry<String, @Nullable Object> language : Js.entries(Js.object(overrides))) {
          if (!Js.isObject(language.getValue())) continue;
          for (Map.Entry<String, @Nullable Object> block : Js.entries(Js.object(language.getValue()))) {
            html.append("<tr><td>").append(escape(language.getKey())).append("</td><td>").append(code(block.getKey())).append("</td><td>").append(code(Js.string(block.getValue()))).append("</td></tr>");
          }
        }
        html.append("</table>");
      }
      boolean cut = text.length() > MAX_RAW_CHARACTERS;
      html.append("<details><summary>The exact text that would be signed").append(cut ? " (the first part)" : "").append("</summary><pre>");
      html.append(escape(cut ? Js.firstCodePoints(text, MAX_RAW_CHARACTERS) : text)).append("</pre></details>");
    }
    return new Shown(html.toString(), complete && pictures.complete);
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
    return handle(method, url, body, null);
  }

  /**
   * Handles a request to the review page, as {@link #handle(String, String, byte[])}. {@code approver} is who is signed
   * in, when the page stands behind your own sign-in (it should): that name goes into the decision, and the page asks
   * for none.
   */
  public SigningRoute.Response handle(String method, String url, byte[] body, @Nullable String approver) {
    String lower = Js.asciiLower(method);
    String verb = lower.equals("get") ? "GET" : lower.equals("post") ? "POST" : null;
    if (verb == null) {
      SigningRoute.Response none = page(405, "Not available", "");
      Map<String, String> h = new LinkedHashMap<>(none.getHeaders());
      h.put("Allow", "GET, POST");
      return new SigningRoute.Response(405, h, none.getBody());
    }
    String knownApprover = approver == null || approver.isEmpty() ? null : approver;
    Map<String, String> form = verb.equals("POST") ? query(new String(body, 0, Math.min(body.length, 16_384), StandardCharsets.UTF_8)) : new LinkedHashMap<String, String>();
    String token = verb.equals("POST") ? form.get("token") : query(url.contains("?") ? url.substring(url.indexOf('?') + 1) : "").get("token");
    Approval.Signed signed = token == null ? null : Approval.readSignedToken(token, signer.publicKeys());
    Map<String, @Nullable Object> link = signed == null ? null : signed.payload;
    String mode = link != null && ("live".equals(link.get("mode")) || "test".equals(link.get("mode"))) ? (String) link.get("mode") : null;
    // A link counts only when a key that signs this mode made it: a test key can never open the door to a Live message
    boolean byRightKey = false;
    if (signed != null && mode != null) {
      for (SigningKey key : signer.signingKeys(mode)) byRightKey |= key.publicKey().getKeyId().equals(signed.keyId);
    }
    if (link == null || mode == null || !byRightKey || !"approval_link".equals(link.get("type")) || !(link.get("request_id") instanceof String) || !Js.isNumber(link.get("expires_at"))) {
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
    // The link was made for one exact content and one mode. Anything else is not what was sent for approval
    if (!digest.equals(link.get("documents_sha256")) || !request.mode.equals(mode) || !request.id.equals(link.get("request_id"))) {
      return page(409, "The message has changed", "<p class=\"warn\">What Clikgate holds now is not what this link was made for. Nothing was approved.</p>");
    }
    Shown shown = summary(request, mode, new Pictures(signer, request.info.get("asset_urls"), fetch != null ? fetch : signer.fetch()));
    if (verb.equals("GET")) {
      String warning = shown.complete ? "" : "<p class=\"warn\">Part of this message could not be shown, so it can&#39;t be approved here. You can refuse it, or fix what is missing and open the link again.</p>";
      String approve = shown.complete ? "<button name=\"decision\" value=\"approved\">Approve and sign</button>" : "";
      String who =
          knownApprover == null
              ? "<p><label>Your name or email, for your organisation&#39;s records<br><input name=\"approver\" maxlength=\"200\" required></label></p>"
              : "<p>Deciding as " + escape(knownApprover) + ".</p>";
      String html =
          shown.html + "<h2>Your decision</h2>" + warning + "<form method=\"post\"><input type=\"hidden\" name=\"token\" value=\"" + escape(token) + "\">" + who + "<p>" + approve
              + "<button name=\"decision\" value=\"refused\">Refuse</button></p></form>";
      return page(200, "Approve an in-app message", html);
    }
    String decision = "approved".equals(form.get("decision")) ? "approved" : "refused".equals(form.get("decision")) ? "refused" : null;
    List<SigningKey> keys = signer.signingKeys(mode);
    if (decision == null || keys.isEmpty()) return page(400, "Nothing was recorded", "<p>Choose Approve or Refuse.</p>");
    if (decision.equals("approved") && !shown.complete) {
      return page(409, "Nothing was approved", "<p class=\"warn\">Part of this message could not be shown, so it can&#39;t be approved here.</p>");
    }
    try {
      String typed = form.get("approver");
      String name = knownApprover != null ? knownApprover : typed != null ? typed : "";
      api.submitApproval(request.id, Approval.decisionToken(keys.get(0), request.id, mode, digest, decision, name, signer.nowSeconds()));
    } catch (Exception e) {
      return page(502, "Your decision was not recorded", "<p>Clikgate could not be reached. Try again.</p>");
    }
    return page(200, decision.equals("approved") ? "Approved" : "Refused", decision.equals("approved") ? "<p>Your signing service will now sign the message.</p>" : "<p>The message will not be signed.</p>");
  }
}
