package com.clikgate.signing;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * The documents that get signed: the message document, the settings document, the revocation notice, the withdrawal
 * notice and the "Check my setup" document, read from canonical text. The same reader serves the signer (before any rule runs) and the check a phone makes.
 */
public final class Documents {
  public static final int MAX_APPS = 50;
  /** 9999-12-31T23:59:59Z */
  public static final long MAX_TIME = 253_402_300_799L;
  public static final long MAX_VERSION = 2_147_483_647L;
  /** The highest version of signed settings and of a withdrawal: an app remembers one above it. */
  public static final long MAX_SIGNED_VERSION = MAX_VERSION - 1;
  public static final int MAX_PER_DAY = 50;
  public static final int MAX_PER_WEEK = 200;
  public static final int MAX_OVERLAYS_PER_SESSION = 5;
  public static final int MAX_QUIET_SCREENS = 200;
  public static final int MAX_QUIET_SCREEN_LENGTH = 100;
  public static final int MAX_QUIET_WORDS = 50;
  public static final int MAX_QUIET_WORD_LENGTH = 40;
  public static final int MAX_WEB_DOMAINS = 200;

  static final Pattern ID = Pattern.compile("[A-Za-z0-9_-]{1,64}");
  private static final Pattern IDENTIFIER = Pattern.compile("[A-Za-z0-9._-]{1,255}");
  private static final Pattern VARIANT = Pattern.compile("[a-z0-9_]{1,20}");
  private static final Pattern KEY_ID = Pattern.compile("[a-z2-7]{16}");
  private static final Pattern PREVIEW_DEVICE = Pattern.compile("[A-Za-z0-9_-]{16,64}");
  /** How long a preview lasts from the moment it is signed, in seconds: the signer writes its end. */
  static final long PREVIEW_SECONDS = 1800;
  /** What a signer allows for clocks that differ, in seconds, on the limits of a window. */
  static final long CLOCK_SECONDS = 300;
  private static final Pattern NONCE = Pattern.compile("[A-Za-z0-9_-]{16,64}");

  private static final List<String> MESSAGE_KEYS = Arrays.asList("apps", "message", "message_id", "mode", "not_after", "not_before", "org", "preview", "type", "v", "variant", "version");
  private static final List<String> REVOCATION_KEYS = Arrays.asList("issued_at", "org", "revoked_kid", "type", "v");
  private static final List<String> SETUP_CHECK_KEYS = Arrays.asList("mode", "nonce", "org", "type", "v");
  private static final List<String> SETTINGS_KEYS = Arrays.asList("mode", "not_after", "org", "settings", "type", "v", "version");
  private static final List<String> SETTINGS_PARTS = Arrays.asList("limits", "quiet", "web_domains");
  private static final List<String> LIMIT_KEYS = Arrays.asList("overlays_per_session", "per_day", "per_week");
  private static final List<String> QUIET_KEYS = Arrays.asList("defaults", "screens", "words");
  private static final List<String> WITHDRAWAL_KEYS = Arrays.asList("issued_at", "message_id", "mode", "org", "through_version", "type", "v");
  private static final List<String> APP_KEYS = Arrays.asList("id", "identifier", "platform");

  private Documents() {}

  /** Why a document can't be read: {@code not_canonical}, {@code unsupported_document} or {@code invalid_document}. */
  public static final class Problem {
    private final String code;
    private final @Nullable String path;
    private final @Nullable String detail;

    Problem(String code, @Nullable String path, @Nullable String detail) {
      this.code = code;
      this.path = path;
      this.detail = detail;
    }

    public String getCode() {
      return code;
    }

    /** A JSON pointer to the part that is wrong, when there is one. */
    public @Nullable String getPath() {
      return path;
    }

    /** For {@code not_canonical}: the canonical reader's own code. */
    public @Nullable String getDetail() {
      return detail;
    }

    /** {@code {"code", "path"?, "detail"?}}. */
    public Map<String, @Nullable Object> toMap() {
      Map<String, @Nullable Object> out = new LinkedHashMap<>();
      out.put("code", code);
      if (path != null) out.put("path", path);
      if (detail != null) out.put("detail", detail);
      return out;
    }
  }

  /** A document that was read, or why not. */
  public static final class Read<T> {
    private final @Nullable T document;
    private final @Nullable Problem problem;

    private Read(@Nullable T document, @Nullable Problem problem) {
      this.document = document;
      this.problem = problem;
    }

    static <T> Read<T> ok(T document) {
      return new Read<>(document, null);
    }

    static <T> Read<T> fail(Problem problem) {
      return new Read<>(null, problem);
    }

    public boolean isOk() {
      return problem == null;
    }

    public T getDocument() {
      if (document == null) throw new IllegalStateException("the document was not read: " + (problem == null ? "" : problem.getCode()));
      return document;
    }

    public @Nullable Problem getProblem() {
      return problem;
    }
  }

  /** A platform and identifier a message is for. */
  public static final class AppRef {
    private final String id;
    private final String platform;
    private final String identifier;

    AppRef(String id, String platform, String identifier) {
      this.id = id;
      this.platform = platform;
      this.identifier = identifier;
    }

    public String getId() {
      return id;
    }

    /** {@code android} or {@code ios}. */
    public String getPlatform() {
      return platform;
    }

    /** The Android package name or the iOS bundle ID. */
    public String getIdentifier() {
      return identifier;
    }
  }

  /** A message as it is signed: who it is for, which version it is, when it may show, and the whole message. */
  public static final class MessageDocument {
    final Map<String, @Nullable Object> raw;

    MessageDocument(Map<String, @Nullable Object> raw) {
      this.raw = raw;
    }

    public String getOrg() {
      return (String) raw.get("org");
    }

    /** {@code live} or {@code test}. */
    public String getMode() {
      return (String) raw.get("mode");
    }

    /** True when the document is for every app of the organisation. */
    public boolean isAllApps() {
      return "all".equals(raw.get("apps"));
    }

    public List<AppRef> getApps() {
      if (isAllApps()) return Collections.emptyList();
      List<AppRef> out = new ArrayList<>();
      for (Object item : Js.array(raw.get("apps"))) {
        Map<String, @Nullable Object> app = Js.object(item);
        out.add(new AppRef((String) app.get("id"), (String) app.get("platform"), (String) app.get("identifier")));
      }
      return out;
    }

    public String getMessageId() {
      return (String) raw.get("message_id");
    }

    public long getVersion() {
      return Js.whole(raw.get("version"));
    }

    public @Nullable String getVariant() {
      return (String) raw.get("variant");
    }

    public boolean isPreview() {
      return !Boolean.FALSE.equals(raw.get("preview"));
    }

    /** For a preview, the preview ID of the one phone it is for; null for a published message. */
    public @Nullable String getPreviewDevice() {
      Object preview = raw.get("preview");
      if (!(preview instanceof Map)) return null;
      Object device = Js.object(preview).get("device");
      return device instanceof String ? (String) device : null;
    }

    public @Nullable Long getNotBefore() {
      Object value = raw.get("not_before");
      return value == null ? null : Js.whole(value);
    }

    public @Nullable Long getNotAfter() {
      Object value = raw.get("not_after");
      return value == null ? null : Js.whole(value);
    }

    /** Everything the app draws and does, as read. */
    public Map<String, @Nullable Object> getMessage() {
      return Js.object(raw.get("message"));
    }
  }

  /** A revocation notice: exactly {@code issued_at}, {@code org}, {@code revoked_kid}, {@code type}, {@code v}. */
  public static final class RevocationNotice {
    private final Map<String, @Nullable Object> raw;

    RevocationNotice(Map<String, @Nullable Object> raw) {
      this.raw = raw;
    }

    public String getOrg() {
      return (String) raw.get("org");
    }

    public String getRevokedKid() {
      return (String) raw.get("revoked_kid");
    }

    public long getIssuedAt() {
      return Js.whole(raw.get("issued_at"));
    }
  }

  /** A "Check my setup" document: exactly {@code mode}, {@code nonce}, {@code org}, {@code type}, {@code v}. */
  public static final class SetupCheck {
    private final Map<String, @Nullable Object> raw;

    SetupCheck(Map<String, @Nullable Object> raw) {
      this.raw = raw;
    }

    public String getOrg() {
      return (String) raw.get("org");
    }

    public String getMode() {
      return (String) raw.get("mode");
    }

    public String getNonce() {
      return (String) raw.get("nonce");
    }
  }

  /** The most messages and pop-ups an organisation's settings allow. */
  public static final class DeliveryLimits {
    private final long perDay;
    private final long perWeek;
    private final long overlaysPerSession;

    DeliveryLimits(long perDay, long perWeek, long overlaysPerSession) {
      this.perDay = perDay;
      this.perWeek = perWeek;
      this.overlaysPerSession = overlaysPerSession;
    }

    public long getPerDay() {
      return perDay;
    }

    public long getPerWeek() {
      return perWeek;
    }

    public long getOverlaysPerSession() {
      return overlaysPerSession;
    }

    /** {@code {"per_day", "per_week", "overlays_per_session"}}. */
    public Map<String, @Nullable Object> toMap() {
      Map<String, @Nullable Object> out = new LinkedHashMap<>();
      out.put("per_day", perDay);
      out.put("per_week", perWeek);
      out.put("overlays_per_session", overlaysPerSession);
      return out;
    }
  }

  /**
   * The delivery settings of an organisation as they are signed: how often messages may show, where they stay quiet
   * and which web domains they may open. One document serves every app of a mode.
   */
  public static final class SettingsDocument {
    private final Map<String, @Nullable Object> raw;

    SettingsDocument(Map<String, @Nullable Object> raw) {
      this.raw = raw;
    }

    private Map<String, @Nullable Object> part(String name) {
      return Js.object(Js.object(raw.get("settings")).get(name));
    }

    private static List<String> texts(@Nullable Object value) {
      List<String> out = new ArrayList<>();
      for (Object item : Js.array(value)) out.add((String) item);
      return out;
    }

    public String getOrg() {
      return (String) raw.get("org");
    }

    /** {@code live} or {@code test}. */
    public String getMode() {
      return (String) raw.get("mode");
    }

    public long getVersion() {
      return Js.whole(raw.get("version"));
    }

    /** Unix seconds. Signed settings always end. */
    public long getNotAfter() {
      return Js.whole(raw.get("not_after"));
    }

    public DeliveryLimits getLimits() {
      Map<String, @Nullable Object> limits = part("limits");
      return new DeliveryLimits(Js.whole(limits.get("per_day")), Js.whole(limits.get("per_week")), Js.whole(limits.get("overlays_per_session")));
    }

    /** Whether the quiet words built into the SDK apply. */
    public boolean isQuietDefaults() {
      return Boolean.TRUE.equals(part("quiet").get("defaults"));
    }

    public List<String> getQuietScreens() {
      return texts(part("quiet").get("screens"));
    }

    /** Words on top of the built-in ones. */
    public List<String> getQuietWords() {
      return texts(part("quiet").get("words"));
    }

    /** The hosts web pages may be on, or null when the settings give no list. */
    public @Nullable List<String> getWebDomains() {
      Object domains = Js.object(raw.get("settings")).get("web_domains");
      return domains == null ? null : texts(domains);
    }
  }

  /**
   * A withdrawal notice: exactly {@code issued_at}, {@code message_id}, {@code mode}, {@code org},
   * {@code through_version}, {@code type}, {@code v}.
   */
  public static final class WithdrawalNotice {
    private final Map<String, @Nullable Object> raw;

    WithdrawalNotice(Map<String, @Nullable Object> raw) {
      this.raw = raw;
    }

    public String getOrg() {
      return (String) raw.get("org");
    }

    /** {@code live} or {@code test}. */
    public String getMode() {
      return (String) raw.get("mode");
    }

    public String getMessageId() {
      return (String) raw.get("message_id");
    }

    /** Every version of the message up to this one is withdrawn. */
    public long getThroughVersion() {
      return Js.whole(raw.get("through_version"));
    }

    public long getIssuedAt() {
      return Js.whole(raw.get("issued_at"));
    }
  }

  private static <T> Read<T> bad(String path) {
    return Read.fail(new Problem("invalid_document", path, null));
  }

  private static boolean hasExactly(Map<String, @Nullable Object> object, List<String> keys) {
    return object.size() == keys.size() && object.keySet().containsAll(keys);
  }

  private static boolean matches(Pattern pattern, @Nullable Object value) {
    return value instanceof String && pattern.matcher((String) value).matches();
  }

  private static Read<Map<String, @Nullable Object>> parse(String text) {
    Object value;
    try {
      value = CanonicalJson.read(text);
    } catch (CanonicalException e) {
      return Read.fail(new Problem("not_canonical", null, e.getCode()));
    }
    if (!Js.isObject(value)) return bad("");
    return Read.ok(Js.object(value));
  }

  private static @Nullable Problem header(Map<String, @Nullable Object> object, String type) {
    // The version and type come first: a document of a later version or another kind is "unsupported"
    boolean version = Js.same(object.get("v"), 1L);
    if (!version || !type.equals(object.get("type"))) return new Problem("unsupported_document", !version ? "/v" : "/type", null);
    return null;
  }

  /** The type a canonical document says it is ({@code inapp_message}, {@code revocation}, …), or null. */
  public static @Nullable String documentType(String text) {
    Read<Map<String, @Nullable Object>> parsed = parse(text);
    if (!parsed.isOk()) return null;
    Object type = parsed.getDocument().get("type");
    return type instanceof String ? (String) type : null;
  }

  /**
   * Reads a message document from its canonical text. The header must have exactly the twelve keys, each of the
   * right type. {@code message} must be an object with an integer {@code schema_version}.
   */
  public static Read<MessageDocument> readMessage(String text) {
    return readMessage(text, false);
  }

  /**
   * Reads a message document. {@code request} true reads the form a signer is asked to sign: a preview there has no
   * end yet, because the signer writes it when it signs. The signed form of a preview always has an end.
   */
  public static Read<MessageDocument> readMessage(String text, boolean request) {
    Read<Map<String, @Nullable Object>> parsed = parse(text);
    if (!parsed.isOk()) return Read.fail(parsed.getProblem());
    Map<String, @Nullable Object> d = parsed.getDocument();
    Problem unsupported = header(d, "inapp_message");
    if (unsupported != null) return Read.fail(unsupported);
    if (!hasExactly(d, MESSAGE_KEYS)) return bad("");
    if (!matches(ID, d.get("org"))) return bad("/org");
    if (!"live".equals(d.get("mode")) && !"test".equals(d.get("mode"))) return bad("/mode");
    Object apps = d.get("apps");
    if (!"all".equals(apps)) {
      if (!Js.isArray(apps) || Js.array(apps).isEmpty() || Js.array(apps).size() > MAX_APPS) return bad("/apps");
      List<@Nullable Object> list = Js.array(apps);
      for (int i = 0; i < list.size(); i++) {
        Object app = list.get(i);
        if (!Js.isObject(app) || !hasExactly(Js.object(app), APP_KEYS)) return bad("/apps/" + i);
        Map<String, @Nullable Object> a = Js.object(app);
        if (!matches(ID, a.get("id"))) return bad("/apps/" + i + "/id");
        if (!"android".equals(a.get("platform")) && !"ios".equals(a.get("platform"))) return bad("/apps/" + i + "/platform");
        if (!matches(IDENTIFIER, a.get("identifier"))) return bad("/apps/" + i + "/identifier");
      }
    }
    if (!matches(ID, d.get("message_id"))) return bad("/message_id");
    if (!Js.isInteger(d.get("version"), 1, MAX_VERSION)) return bad("/version");
    Object variant = d.get("variant");
    if (variant != null && !matches(VARIANT, variant)) return bad("/variant");
    // false, or the one phone a preview is for
    boolean preview = !Boolean.FALSE.equals(d.get("preview"));
    if (preview) {
      if (!Js.isObject(d.get("preview")) || !hasExactly(Js.object(d.get("preview")), Collections.singletonList("device"))) return bad("/preview");
      if (!matches(PREVIEW_DEVICE, Js.object(d.get("preview")).get("device"))) return bad("/preview/device");
    }
    Object notBefore = d.get("not_before");
    Object notAfter = d.get("not_after");
    if (notBefore != null && !Js.isInteger(notBefore, 0, MAX_TIME)) return bad("/not_before");
    if (notAfter != null && !Js.isInteger(notAfter, 0, MAX_TIME)) return bad("/not_after");
    if (notBefore != null && notAfter != null && Js.number(notBefore) >= Js.number(notAfter)) return bad("/not_after");
    // A preview is shown at once and always ends: it has no start, and it has an end
    if (preview && notBefore != null) return bad("/not_before");
    if (preview && (notAfter == null) != request) return bad("/not_after");
    if (!Js.isObject(d.get("message"))) return bad("/message");
    if (!Js.isInteger(Js.object(d.get("message")).get("schema_version"), 1, MAX_VERSION)) return bad("/message/schema_version");
    return Read.ok(new MessageDocument(d));
  }

  /** Reads a revocation notice from its canonical text. */
  public static Read<RevocationNotice> readRevocation(String text) {
    Read<Map<String, @Nullable Object>> parsed = parse(text);
    if (!parsed.isOk()) return Read.fail(parsed.getProblem());
    Map<String, @Nullable Object> d = parsed.getDocument();
    Problem unsupported = header(d, "revocation");
    if (unsupported != null) return Read.fail(unsupported);
    if (!hasExactly(d, REVOCATION_KEYS)) return bad("");
    if (!matches(ID, d.get("org"))) return bad("/org");
    if (!matches(KEY_ID, d.get("revoked_kid"))) return bad("/revoked_kid");
    if (!Js.isInteger(d.get("issued_at"), 0, MAX_TIME)) return bad("/issued_at");
    return Read.ok(new RevocationNotice(d));
  }

  /** The canonical text of a revocation notice. */
  public static String writeRevocation(String org, String revokedKeyId, long issuedAt) {
    Map<String, @Nullable Object> notice = new LinkedHashMap<>();
    notice.put("v", 1L);
    notice.put("type", "revocation");
    notice.put("org", org);
    notice.put("revoked_kid", revokedKeyId);
    notice.put("issued_at", issuedAt);
    String text = CanonicalJson.write(notice);
    if (!readRevocation(text).isOk()) throw new IllegalArgumentException("not a valid revocation notice");
    return text;
  }

  /** A text of 1 to {@code most} code points with no control character (U+0000 to U+001F, U+007F). */
  private static boolean isName(@Nullable Object value, int most) {
    if (!(value instanceof String)) return false;
    String text = (String) value;
    if (text.isEmpty() || text.length() > most * 2) return false;
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (c <= 0x1f || c == 0x7f) return false;
    }
    return Js.codePoints(text) <= most;
  }

  private static boolean hasCapital(String text) {
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (c >= 'A' && c <= 'Z') return true;
    }
    return false;
  }

  /**
   * Reads a settings document from its canonical text: exactly the seven keys, the three limits inside their ranges,
   * the quiet screens and words, and the web domains as plain hosts. The first part that is wrong is reported.
   */
  public static Read<SettingsDocument> readSettings(String text) {
    Read<Map<String, @Nullable Object>> parsed = parse(text);
    if (!parsed.isOk()) return Read.fail(parsed.getProblem());
    Map<String, @Nullable Object> d = parsed.getDocument();
    Problem unsupported = header(d, "inapp_settings");
    if (unsupported != null) return Read.fail(unsupported);
    if (!hasExactly(d, SETTINGS_KEYS)) return bad("");
    if (!matches(ID, d.get("org"))) return bad("/org");
    if (!"live".equals(d.get("mode")) && !"test".equals(d.get("mode"))) return bad("/mode");
    if (!Js.isInteger(d.get("version"), 1, MAX_SIGNED_VERSION)) return bad("/version");
    if (!Js.isInteger(d.get("not_after"), 0, MAX_TIME)) return bad("/not_after");
    if (!Js.isObject(d.get("settings")) || !hasExactly(Js.object(d.get("settings")), SETTINGS_PARTS)) return bad("/settings");
    Map<String, @Nullable Object> settings = Js.object(d.get("settings"));
    if (!Js.isObject(settings.get("limits")) || !hasExactly(Js.object(settings.get("limits")), LIMIT_KEYS)) return bad("/settings/limits");
    Map<String, @Nullable Object> limits = Js.object(settings.get("limits"));
    if (!Js.isInteger(limits.get("per_day"), 1, MAX_PER_DAY)) return bad("/settings/limits/per_day");
    if (!Js.isInteger(limits.get("per_week"), 1, MAX_PER_WEEK)) return bad("/settings/limits/per_week");
    if (!Js.isInteger(limits.get("overlays_per_session"), 1, MAX_OVERLAYS_PER_SESSION)) return bad("/settings/limits/overlays_per_session");
    if (!Js.isObject(settings.get("quiet")) || !hasExactly(Js.object(settings.get("quiet")), QUIET_KEYS)) return bad("/settings/quiet");
    Map<String, @Nullable Object> quiet = Js.object(settings.get("quiet"));
    if (!Js.isBoolean(quiet.get("defaults"))) return bad("/settings/quiet/defaults");
    if (!Js.isArray(quiet.get("screens")) || Js.array(quiet.get("screens")).size() > MAX_QUIET_SCREENS) return bad("/settings/quiet/screens");
    List<@Nullable Object> screens = Js.array(quiet.get("screens"));
    for (int i = 0; i < screens.size(); i++) {
      if (!isName(screens.get(i), MAX_QUIET_SCREEN_LENGTH)) return bad("/settings/quiet/screens/" + i);
    }
    if (!Js.isArray(quiet.get("words")) || Js.array(quiet.get("words")).size() > MAX_QUIET_WORDS) return bad("/settings/quiet/words");
    List<@Nullable Object> words = Js.array(quiet.get("words"));
    for (int i = 0; i < words.size(); i++) {
      Object word = words.get(i);
      if (!isName(word, MAX_QUIET_WORD_LENGTH) || hasCapital((String) word)) return bad("/settings/quiet/words/" + i);
    }
    Object domains = settings.get("web_domains");
    if (domains != null) {
      if (!Js.isArray(domains) || Js.array(domains).size() > MAX_WEB_DOMAINS) return bad("/settings/web_domains");
      List<@Nullable Object> hosts = Js.array(domains);
      for (int i = 0; i < hosts.size(); i++) {
        Object host = hosts.get(i);
        if (!(host instanceof String) || !Addresses.isHost((String) host)) return bad("/settings/web_domains/" + i);
      }
    }
    return Read.ok(new SettingsDocument(d));
  }

  /** Reads a withdrawal notice from its canonical text. */
  public static Read<WithdrawalNotice> readWithdrawal(String text) {
    Read<Map<String, @Nullable Object>> parsed = parse(text);
    if (!parsed.isOk()) return Read.fail(parsed.getProblem());
    Map<String, @Nullable Object> d = parsed.getDocument();
    Problem unsupported = header(d, "withdrawal");
    if (unsupported != null) return Read.fail(unsupported);
    if (!hasExactly(d, WITHDRAWAL_KEYS)) return bad("");
    if (!matches(ID, d.get("org"))) return bad("/org");
    if (!"live".equals(d.get("mode")) && !"test".equals(d.get("mode"))) return bad("/mode");
    if (!matches(ID, d.get("message_id"))) return bad("/message_id");
    if (!Js.isInteger(d.get("through_version"), 1, MAX_SIGNED_VERSION)) return bad("/through_version");
    if (!Js.isInteger(d.get("issued_at"), 0, MAX_TIME)) return bad("/issued_at");
    return Read.ok(new WithdrawalNotice(d));
  }

  /** The canonical text of a withdrawal notice: every version of the message up to {@code throughVersion} is withdrawn. */
  public static String writeWithdrawal(String org, String mode, String messageId, long throughVersion, long issuedAt) {
    Map<String, @Nullable Object> notice = new LinkedHashMap<>();
    notice.put("v", 1L);
    notice.put("type", "withdrawal");
    notice.put("org", org);
    notice.put("mode", mode);
    notice.put("message_id", messageId);
    notice.put("through_version", throughVersion);
    notice.put("issued_at", issuedAt);
    String text = CanonicalJson.write(notice);
    if (!readWithdrawal(text).isOk()) throw new IllegalArgumentException("not a valid withdrawal notice");
    return text;
  }

  /** Reads a "Check my setup" document. */
  public static Read<SetupCheck> readSetupCheck(String text) {
    Read<Map<String, @Nullable Object>> parsed = parse(text);
    if (!parsed.isOk()) return Read.fail(parsed.getProblem());
    Map<String, @Nullable Object> d = parsed.getDocument();
    Problem unsupported = header(d, "setup_check");
    if (unsupported != null) return Read.fail(unsupported);
    if (!hasExactly(d, SETUP_CHECK_KEYS)) return bad("");
    if (!matches(ID, d.get("org"))) return bad("/org");
    if (!"live".equals(d.get("mode")) && !"test".equals(d.get("mode"))) return bad("/mode");
    if (!matches(NONCE, d.get("nonce"))) return bad("/nonce");
    return Read.ok(new SetupCheck(d));
  }

  /**
   * One hash for all the documents of a request, in order: SHA-256 over the SHA-256 of each document. An approval
   * names this hash, so it approves exactly these documents.
   */
  public static String documentsDigest(List<String> documents) {
    byte[][] hashes = new byte[documents.size()][];
    for (int i = 0; i < documents.size(); i++) hashes[i] = Bytes.sha256(Bytes.utf8(documents.get(i)));
    return Bytes.hexEncode(Bytes.sha256(hashes));
  }

  /** Escapes one step of a JSON pointer (RFC 6901). */
  static String pointer(String path, Object key) {
    return path + "/" + String.valueOf(key).replace("~", "~0").replace("/", "~1");
  }

  /**
   * A preview as it is signed: the document a signer was asked for, with its end written in. The answer carries this
   * text, because it is the one the signatures are for.
   */
  static String previewWithEnd(String text, long notAfter) {
    Object value = CanonicalJson.read(text);
    if (!Js.isObject(value)) throw new IllegalArgumentException("not a document");
    Map<String, @Nullable Object> copy = new java.util.LinkedHashMap<>(Js.object(value));
    copy.put("not_after", notAfter);
    String signed = CanonicalJson.write(copy);
    if (!readMessage(signed).isOk()) throw new IllegalArgumentException("not a valid preview");
    return signed;
  }
}
