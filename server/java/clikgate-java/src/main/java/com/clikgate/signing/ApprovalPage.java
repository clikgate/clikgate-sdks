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
  /**
   * The most pictures one page fetches, and the most bytes for all of them together. They bound what a page costs and
   * are far above what a message holds (a carousel of eight slides in three sizes is 24 pictures).
   */
  private static final int MAX_PICTURES = 60;
  private static final long MAX_PAGE_PICTURE_BYTES = 20_971_520;
  private static final long MAX_PICTURE_BYTES = 1_048_576;
  /** The most characters of a document's own text the page prints. */
  private static final int MAX_RAW_CHARACTERS = 200_000;
  private static final String STYLE =
      "body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:760px;padding:16px;color:#111;background:#fff}h1{font-size:22px}h2{font-size:18px;margin-top:28px}"
          + "table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top;word-break:break-word}"
          + "code,pre{font-size:14px}pre{white-space:pre-wrap;word-break:break-all}img{max-width:240px;max-height:240px;display:block}.warn{color:#a40000}button{font-size:16px;padding:10px 18px;margin-right:12px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box}"
          // A text of the message is set as a phone sets it: every line from its first letter, with its line breaks
          + ".t{unicode-bidi:plaintext;white-space:pre-wrap;text-align:start;margin:0 0 4px}.l{color:#555;font-size:13px;margin-top:6px}.n{color:#555;font-size:14px;margin:0 0 6px}";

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

  /** A part of an action as the page prints it: the text itself, and never the word a missing value turns into. */
  private static String said(@Nullable Object value) {
    return value instanceof String ? (String) value : "(not given)";
  }

  /**
   * A page of the app as a button names it. An app link in its web form opens the page that its path and parameters
   * name, whatever its host: the page says both, so nobody takes it for a web page.
   */
  private static String appPage(@Nullable Object value) {
    if (!(value instanceof String)) return "an app page (not given)";
    String text = (String) value;
    if (text.startsWith("https://")) {
      Addresses.Read<Addresses.HttpsAppLink> link = Addresses.readHttpsAppLink(text);
      return link.ok() ? "the app page " + link.value().path + " (written as the app link " + text + ")" : "the app link " + text;
    }
    return "the app page " + text;
  }

  private static String describe(Map<String, @Nullable Object> action, @Nullable Object links) {
    String type = said(action.get("type"));
    if (type.equals("deep_link")) {
      Object fallback = action.get("fallback");
      String extra = "";
      if (Js.isObject(fallback)) {
        Map<String, @Nullable Object> other = Js.object(fallback);
        extra = " (if the app doesn't know it: " + (other.get("url") instanceof String ? "the web page " + other.get("url") : appPage(other.get("path"))) + ")";
      }
      return "Opens " + appPage(action.get("path")) + extra;
    }
    if (type.equals("web")) return "Opens the web page " + said(action.get("url"));
    if (type.equals("clikgate_link")) {
      Object link = Js.isObject(links) ? Js.object(links).get(said(action.get("link_id"))) : null;
      List<String> parts = new ArrayList<>();
      if (Js.isObject(link) && Js.isObject(Js.object(link).get("deep_link"))) {
        Map<String, @Nullable Object> deep = Js.object(Js.object(link).get("deep_link"));
        Object data = deep.get("data");
        boolean none = !Js.isObject(data) || Js.object(data).isEmpty();
        parts.add(appPage(deep.get("path")) + (none ? "" : " with " + Json.stringify(data)));
      }
      if (Js.isObject(link) && Js.object(link).get("web_url") instanceof String) parts.add("the web page " + Js.object(link).get("web_url"));
      return "Opens a Clikgate link: " + (parts.isEmpty() ? "no destination listed" : String.join(", or ", parts));
    }
    if (type.equals("custom")) return "Runs your app's own action " + said(action.get("key")) + " with " + Json.stringify(action.get("values") == null ? new LinkedHashMap<String, Object>() : action.get("values"));
    if (type.equals("message")) return "Shows another in-app message (" + said(action.get("message_id")) + ")";
    if (type.equals("referral_invite")) return "Opens the referral share sheet. What it shares is decided by Clikgate when it is tapped, and is not signed";
    if (type.equals("close")) return "Closes the message";
    return "Unknown action: " + type;
  }

  /** A text of the message in a cell: set as a phone sets it, each line from its first letter. */
  private static String cell(String value) {
    return "<div class=\"t\" dir=\"auto\">" + escape(value) + "</div>";
  }

  /**
   * One text as the page shows it: the way a phone draws it when it is given no values (its placeholders replaced by
   * the fallback texts of its language), the text as it is written when that differs, and, for a text that mixes
   * writing directions, the order a phone shows it in.
   */
  private static String words(String value, MessageChecks.Fills fills, @Nullable String language) {
    List<String> names = TextRules.placeholdersIn(value);
    String shown = language == null ? value : TextRules.withFallbacks(value, MessageChecks.fallbacksFor(fills, language));
    StringBuilder html = new StringBuilder(cell(shown));
    if (!shown.equals(value)) html.append("<div class=\"n\">As it is written: ").append(code(value)).append("</div>");
    List<String> left = new ArrayList<>();
    for (String name : TextRules.placeholdersIn(shown)) {
      if (names.contains(name)) left.add(code("{" + name + "}"));
    }
    if (!left.isEmpty()) {
      html.append("<div class=\"n\">").append(String.join(", ", left)).append(": filled in on the phone with a value that Clikgate sends when the message is delivered. Nobody signs that value.</div>");
    } else if (!shown.equals(value)) {
      html.append("<div class=\"n\">Shown here with its fallback texts. On a phone each name in braces may instead be a value that Clikgate sends when the message is delivered. Nobody signs that value.</div>");
    }
    if (TextRules.textDirection(shown).equals("mixed")) {
      List<String> orders = TextRules.displayOrders(shown).fromLeft;
      String order = orders.isEmpty() ? shown : orders.get(0);
      html.append("<div class=\"n\">This text holds both writing directions, so a phone may show its parts in another order than they were typed in. Read from the left, it shows: <bdo dir=\"ltr\">")
          .append(escape(order))
          .append("</bdo></div>");
    }
    return html.toString();
  }

  /** One part of the layout outline: a block, or another part that shows a text, an image or does something when tapped. */
  private static final class OutlineRow {
    int depth;
    String label = "";
    /** The texts the part shows: the field that names each, and the text's ID. */
    final List<String[]> texts = new ArrayList<>();
    @Nullable String image;
    final List<Object[]> taps = new ArrayList<>();
    @Nullable String ownText;
  }

  /**
   * The layout as an outline, in its own order: every block, and every other part that shows a text, an image or does
   * something when it is tapped. A field of a part names a text when its value is the ID of a text of the message.
   */
  private static void outline(@Nullable Object value, String path, int depth, java.util.Set<String> textIds, List<OutlineRow> rows) {
    if (Js.isArray(value)) {
      List<@Nullable Object> list = Js.array(value);
      for (int i = 0; i < list.size(); i++) outline(list.get(i), path + "/" + i, depth, textIds, rows);
      return;
    }
    if (!Js.isObject(value)) return;
    Map<String, @Nullable Object> object = Js.object(value);
    boolean block = object.get("type") instanceof String;
    OutlineRow row = new OutlineRow();
    row.depth = depth;
    row.label = block ? said(object.get("type")) + (object.get("id") instanceof String ? " " + object.get("id") : "") : path.isEmpty() ? "the whole message" : path;
    for (Map.Entry<String, @Nullable Object> e : Js.entries(object)) {
      String key = e.getKey();
      Object item = e.getValue();
      if ((key.equals("action") || key.equals("tap_action")) && Js.isObject(item)) row.taps.add(new Object[] {key, Js.object(item)});
      else if ((key.equals("asset_id") || key.equals("image")) && item instanceof String) row.image = (String) item;
      else if (key.equals("translation_key") && item instanceof String) row.ownText = (String) item;
      else if (!key.equals("type") && !key.equals("id") && item instanceof String && textIds.contains(item)) row.texts.add(new String[] {key, (String) item});
    }
    if (block || !row.texts.isEmpty() || row.image != null || !row.taps.isEmpty() || row.ownText != null) rows.add(row);
    for (Map.Entry<String, @Nullable Object> e : Js.entries(object)) {
      if (!e.getKey().equals("action") && !e.getKey().equals("tap_action")) outline(e.getValue(), path + "/" + e.getKey(), block ? depth + 1 : depth, textIds, rows);
    }
  }

  /** Fetches and checks pictures for a page: each distinct checksum once, only from the hosts the settings list. */
  private static final class Pictures {
    private final Signer signer;
    private final @Nullable Object urls;
    private final HttpFetch fetch;
    private final Map<String, String> done = new LinkedHashMap<>();
    private int fetched;
    private long bytes;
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
      if (fetched >= MAX_PICTURES || bytes >= MAX_PAGE_PICTURE_BYTES) return missing("this page shows at most " + MAX_PICTURES + " pictures, of 20 MB together.");
      fetched++;
      try {
        HttpFetch.Response response = Approval.bounded(fetch, "GET", address, new LinkedHashMap<String, String>(), null, Duration.ofSeconds(10), MAX_PICTURE_BYTES);
        byte[] body = response.getStatus() == 200 ? response.getBody() : null;
        bytes += body == null ? 0 : body.length;
        // Only the bytes with the signed checksum are the picture phones will show
        if (body == null || body.length > MAX_PICTURE_BYTES || !Bytes.hexEncode(Bytes.sha256(body)).equals(checksum)) {
          return missing("what was served for this picture does not match the checksum that would be signed.");
        }
        return "<img alt=\"\" src=\"data:" + type + ";base64," + Base64.getEncoder().encodeToString(body) + "\">";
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

  private static String list(List<String> items) {
    if (items.isEmpty()) return "none";
    StringBuilder out = new StringBuilder();
    for (String item : items) out.append(out.length() == 0 ? "" : ", ").append(code(item));
    return out.toString();
  }

  /** What a settings request would sign: the limits, the quiet screens and the web domains, for every app of the organisation. */
  private static Shown settingsSummary(SigningRequest request, String mode, String who, String approved) {
    StringBuilder html = new StringBuilder();
    html.append("<table>").append(row("What this is", "The delivery settings of your in-app messages")).append(row("Changed in Clikgate by", escape(who))).append(row("Approved in Clikgate by", escape(approved)));
    html.append("</table><p>The lines above are what Clikgate reports. Everything below is read from what would be signed.</p>");
    Documents.Read<Documents.SettingsDocument> read = request.documents.size() == 1 ? Documents.readSettings(request.documents.get(0)) : null;
    if (read == null || !read.isOk() || !read.getDocument().getMode().equals(mode)) {
      html.append("<p class=\"warn\">These settings can't be read, or aren't ").append(escape(mode)).append(" settings. They would not be signed.</p>");
      return new Shown(html.toString(), false);
    }
    String text = request.documents.get(0);
    Documents.SettingsDocument d = read.getDocument();
    Documents.DeliveryLimits limits = d.getLimits();
    List<String> domains = d.getWebDomains();
    html.append("<h2>The settings</h2><table>");
    html.append(row("Version", escape(Long.toString(d.getVersion()))));
    html.append(row("Mode", escape(d.getMode())));
    html.append(row("Apply to", "every app of the organisation"));
    html.append(row("Until", escape(time(d.getNotAfter()))));
    html.append(row("Messages a day, at most", escape(Long.toString(limits.getPerDay()))));
    html.append(row("Messages a week, at most", escape(Long.toString(limits.getPerWeek()))));
    html.append(row("Pop-ups in one session, at most", escape(Long.toString(limits.getOverlaysPerSession()))));
    html.append(row("Built-in quiet screens (sign-in, PIN, one-time code, password, payment)", d.isQuietDefaults() ? "on" : "<span class=\"warn\">off</span>"));
    html.append(row("More quiet screens", list(d.getQuietScreens())));
    html.append(row("More quiet words", list(d.getQuietWords())));
    html.append(row("Web pages may be on", domains == null ? "any domain your signing rules allow" : list(domains)));
    html.append("</table>");
    boolean cut = text.length() > MAX_RAW_CHARACTERS;
    html.append("<details><summary>The exact text that would be signed").append(cut ? " (the first part)" : "").append("</summary><pre>");
    html.append(escape(cut ? Js.firstCodePoints(text, MAX_RAW_CHARACTERS) : text)).append("</pre></details>");
    return new Shown(html.toString(), true);
  }

  /** What a withdrawal request would sign: which message is taken away, and up to which version. */
  private static Shown withdrawalSummary(SigningRequest request, String mode, String name, String who) {
    StringBuilder html = new StringBuilder();
    html.append("<table>").append(row("What this is", "Taking an in-app message away, for good")).append(row("Message, as Clikgate names it", escape(name))).append(row("Ended in Clikgate by", escape(who)));
    html.append("</table><p>The lines above are what Clikgate reports. Everything below is read from what would be signed.</p>");
    Documents.Read<Documents.WithdrawalNotice> read = request.documents.size() == 1 ? Documents.readWithdrawal(request.documents.get(0)) : null;
    if (read == null || !read.isOk() || !read.getDocument().getMode().equals(mode)) {
      html.append("<p class=\"warn\">This notice can't be read, or isn't a ").append(escape(mode)).append(" notice. It would not be signed.</p>");
      return new Shown(html.toString(), false);
    }
    String text = request.documents.get(0);
    Documents.WithdrawalNotice d = read.getDocument();
    html.append("<h2>The notice</h2><table>").append(row("Message ID", code(d.getMessageId()))).append(row("Takes away", escape("every version up to " + d.getThroughVersion())));
    html.append(row("Mode", escape(d.getMode()))).append(row("Written", escape(time(d.getIssuedAt()))));
    html.append("</table><p>Phones that receive this notice never show these versions again. It can't be undone; a later version can still be published.</p>");
    html.append("<details><summary>The exact text that would be signed</summary><pre>").append(escape(text)).append("</pre></details>");
    return new Shown(html.toString(), true);
  }

  private static Shown summary(SigningRequest request, String mode, Pictures pictures) {
    SigningRequest.Person publisher = request.publisher;
    String who = publisher.type.equals("user") ? orEmpty(publisher.email) + " (" + orEmpty(publisher.role) + ")" : "API key " + orEmpty(publisher.apiKeyPrefix);
    SigningRequest.Person approver = request.approver;
    String approved = approver == null ? "nobody" : (approver.email != null ? approver.email : orEmpty(approver.apiKeyPrefix)) + " (" + orEmpty(approver.role) + ")";
    if (request.purpose.equals("settings")) return settingsSummary(request, mode, who, approved);
    String name = request.info.get("message_name") instanceof String ? (String) request.info.get("message_name") : request.id;
    if (request.purpose.equals("withdraw")) return withdrawalSummary(request, mode, name, who);
    boolean complete = true;
    StringBuilder html = new StringBuilder();
    html.append("<table>").append(row("Message, as Clikgate names it", escape(name))).append(row("Published in Clikgate by", escape(who))).append(row("Approved in Clikgate by", escape(approved)));
    html.append("</table><p>The three lines above are what Clikgate reports. Everything below is read from what would be signed.</p>");
    for (int index = 0; index < request.documents.size(); index++) {
      String text = request.documents.get(index);
      Documents.Read<Documents.MessageDocument> read = Documents.readMessage(text, true);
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
      html.append(row("Shows in", escape(apps))).append(row("From", escape(time(d.getNotBefore())))).append(row("Until", escape(d.isPreview() ? "half an hour after it is signed" : time(d.getNotAfter()))));
      html.append(row("Preview", d.isPreview() ? "yes, on the one paired phone " + code(orEmpty(d.getPreviewDevice())) : "no")).append("</table>");
      StringBuilder other = new StringBuilder();
      for (Map.Entry<String, @Nullable Object> e : Js.entries(message)) {
        if (!KNOWN_PARTS.contains(e.getKey())) other.append(row(e.getKey(), code(Json.stringify(e.getValue()))));
      }
      html.append("<h2>Format, place and timing</h2>").append(other.length() == 0 ? "<p>None.</p>" : "<table>" + other + "</table>");
      // The layout, block by block: its words in every language, its image, and what a tap does
      MessageChecks.Fills fills = MessageChecks.fillsOf(message);
      Object translations = message.get("translations");
      List<Map.Entry<String, @Nullable Object>> languages = new ArrayList<>();
      if (Js.isObject(translations)) {
        for (Map.Entry<String, @Nullable Object> e : Js.entries(Js.object(translations))) {
          if (Js.isObject(e.getValue())) languages.add(e);
        }
      }
      java.util.Set<String> textIds = new java.util.HashSet<>();
      for (Map.Entry<String, @Nullable Object> language : languages) textIds.addAll(Js.object(language.getValue()).keySet());
      List<OutlineRow> rows = new ArrayList<>();
      outline(message.get("content"), "", 0, textIds, rows);
      java.util.Set<String> used = new java.util.HashSet<>();
      Map<String, @Nullable Object> assets = Js.isObject(message.get("assets")) ? Js.object(message.get("assets")) : null;
      StringBuilder lines = new StringBuilder();
      for (OutlineRow item : rows) {
        StringBuilder parts = new StringBuilder();
        for (String[] shown : item.texts) {
          used.add(shown[1]);
          parts.append("<div class=\"l\">").append(shown[0].equals("text") ? "Words" : "Words (" + escape(shown[0]) + ")").append(", text ").append(code(shown[1])).append("</div>");
          for (Map.Entry<String, @Nullable Object> language : languages) {
            Object value = Js.object(language.getValue()).get(shown[1]);
            parts.append("<div class=\"l\">").append(escape(language.getKey())).append("</div>");
            parts.append(value instanceof String ? words((String) value, fills, language.getKey()) : "<div class=\"n\">No text in this language.</div>");
          }
        }
        if (item.ownText != null) parts.append("<div class=\"l\">A text of your own app</div><div class=\"n\">").append(code(item.ownText)).append(": built into your app. It is not part of the message and is not shown here.</div>");
        if (item.image != null) {
          // The picture of the first size here; every size is under "Images"
          Object asset = assets == null ? null : assets.get(item.image);
          List<Map.Entry<String, @Nullable Object>> variants =
              Js.isObject(asset) && Js.isObject(Js.object(asset).get("variants")) ? Js.entries(Js.object(Js.object(asset).get("variants"))) : new ArrayList<Map.Entry<String, @Nullable Object>>();
          Object first = variants.isEmpty() ? null : variants.get(0).getValue();
          String checksum = Js.isObject(first) && Js.object(first).get("sha256") instanceof String ? (String) Js.object(first).get("sha256") : null;
          Object contentType = Js.isObject(first) ? Js.object(first).get("content_type") : null;
          String type = contentType instanceof String && IMAGE_TYPES.contains(contentType) ? (String) contentType : null;
          parts.append("<div class=\"l\">Image ").append(code(item.image)).append("</div>").append(checksum == null ? "<div class=\"n\">Not among the images of this message.</div>" : pictures.show(checksum, type));
        }
        for (Object[] tap : item.taps) {
          parts.append("<div class=\"l\">").append(tap[0].equals("action") ? "When it is tapped" : "When the message is tapped").append("</div><div class=\"n\">").append(escape(describe(Js.object(tap[1]), message.get("links")))).append("</div>");
        }
        StringBuilder indent = new StringBuilder();
        for (int i = 0; i < Math.min(item.depth, 12); i++) indent.append("&nbsp;&nbsp;&nbsp;");
        lines.append("<tr><td>").append(indent).append(code(item.label)).append("</td><td>").append(parts.length() == 0 ? "<div class=\"n\">Shows nothing of its own.</div>" : parts).append("</td></tr>");
      }
      html.append("<h2>What people see and can tap, block by block</h2>")
          .append(lines.length() == 0 ? "<p>The layout has no blocks.</p>" : "<table><tr><th>Block</th><th>Its words, its image and what a tap does</th></tr>" + lines + "</table>");

      // Every other text of the message: signed too, though no block names it
      StringBuilder unused = new StringBuilder();
      for (Map.Entry<String, @Nullable Object> language : languages) {
        for (Map.Entry<String, @Nullable Object> e : Js.entries(Js.object(language.getValue()))) {
          if (used.contains(e.getKey())) continue;
          unused.append("<tr><td>").append(escape(language.getKey())).append("</td><td>").append(code(e.getKey())).append("</td><td>")
              .append(e.getValue() instanceof String ? words((String) e.getValue(), fills, language.getKey()) : escape(Json.stringify(e.getValue()))).append("</td></tr>");
        }
      }
      if (unused.length() > 0) html.append("<h2>Texts that no block names</h2><table><tr><th>Language</th><th>Text</th><th>Words</th></tr>").append(unused).append("</table>");

      Object fallbacks = message.get("placeholder_fallbacks");
      html.append("<h2>Shown when a value can&#39;t be filled in</h2>");
      if (!Js.isObject(fallbacks) || Js.object(fallbacks).isEmpty()) {
        html.append("<p>Nothing.</p>");
      } else {
        html.append("<table><tr><th>In place of</th><th>Language</th><th>Text</th></tr>");
        for (Map.Entry<String, @Nullable Object> fallback : Js.entries(Js.object(fallbacks))) {
          if (!Js.isObject(fallback.getValue())) continue;
          for (Map.Entry<String, @Nullable Object> item : Js.entries(Js.object(fallback.getValue()))) {
            html.append("<tr><td>").append(code("{" + fallback.getKey() + "}")).append("</td><td>").append(escape(item.getKey())).append("</td><td>")
                .append(item.getValue() instanceof String ? words((String) item.getValue(), fills, null) : escape(Json.stringify(item.getValue()))).append("</td></tr>");
          }
        }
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
