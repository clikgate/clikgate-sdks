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
 * The documents that get signed: the message document, the revocation notice and the "Check my setup" document, read
 * from canonical text. The same reader serves the signer (before any rule runs) and the check a phone makes.
 */
public final class Documents {
  public static final int MAX_APPS = 50;
  /** 9999-12-31T23:59:59Z */
  public static final long MAX_TIME = 253_402_300_799L;
  public static final long MAX_VERSION = 2_147_483_647L;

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
