package com.clikgate.signing;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * A signing request from Clikgate: who published the message, which documents to sign, and what the signer said
 * before (approval). {@link #read(Object)} checks one from parsed JSON.
 */
public final class SigningRequest {
  public static final int PROTOCOL = 1;
  /** The largest request body, in bytes. */
  public static final int MAX_REQUEST_BYTES = 4_194_304;
  public static final int MAX_DOCUMENTS = 10;
  private static final int MAX_TOKEN_LENGTH = 4096;

  private static final Pattern ID = Documents.ID;
  private static final Pattern ROLE = Pattern.compile("[a-z][a-z0-9_]{0,39}");
  /** The most link domains a request names. */
  static final int MAX_LINK_DOMAINS = 50;

  /** The most code points an email address holds. */
  private static final int MAX_EMAIL_LENGTH = 254;
  private static final Pattern API_KEY_PREFIX = Pattern.compile("[A-Za-z0-9_]{1,40}");

  /** Who Clikgate says published or approved the message. A claim, never proof. */
  public static final class Person {
    final String type;
    final @Nullable String id;
    final @Nullable String email;
    final @Nullable String role;
    final @Nullable String apiKeyPrefix;

    Person(String type, @Nullable String id, @Nullable String email, @Nullable String role, @Nullable String apiKeyPrefix) {
      this.type = type;
      this.id = id;
      this.email = email;
      this.role = role;
      this.apiKeyPrefix = apiKeyPrefix;
    }

    /** {@code user} or {@code api_key}. */
    public String getType() {
      return type;
    }

    public @Nullable String getId() {
      return id;
    }

    public @Nullable String getEmail() {
      return email;
    }

    public @Nullable String getRole() {
      return role;
    }

    public @Nullable String getApiKeyPrefix() {
      return apiKeyPrefix;
    }

    Map<String, @Nullable Object> toMap() {
      Map<String, @Nullable Object> out = new LinkedHashMap<>();
      out.put("type", type);
      if (id != null) out.put("id", id);
      if (email != null) out.put("email", email);
      if (role != null) out.put("role", role);
      if (apiKeyPrefix != null) out.put("api_key_prefix", apiKeyPrefix);
      return out;
    }
  }

  final String id;
  final String purpose;
  final String organizationId;
  final String mode;
  final long createdAt;
  final long expiresAt;
  final Person publisher;
  final @Nullable Person approver;
  final List<String> documents;
  final Map<String, @Nullable Object> info;
  final List<String> approvals;
  final @Nullable String signerState;
  /** For a renewal: what it renews. Null when the request brought none, or one that doesn't read. */
  final @Nullable Renews renews;

  /**
   * For a withdrawal: the message it takes away, as it was signed, and its signatures (one document). Null when the
   * request brought none, or one that doesn't read.
   */
  final @Nullable Renews withdraws;

  /** The most signatures of one renewed document a signer looks at. */
  static final int MAX_RENEWED_SIGNATURES = 8;

  /**
   * What a renewal brings with it: the documents it renews, as they were signed, and their signatures.
   * {@code documents.get(i)} is what the request's document {@code i} renews; {@code signatures.get(i)} are
   * signatures of it.
   */
  static final class Renews {
    final List<String> documents;
    final List<List<DocumentSignature>> signatures;

    Renews(List<String> documents, List<List<DocumentSignature>> signatures) {
      this.documents = Collections.unmodifiableList(documents);
      this.signatures = Collections.unmodifiableList(signatures);
    }
  }

  /**
   * Reads {@code renews} of a request with {@code count} documents. Anything but the shape it must have is null:
   * what a renewal brings is never a reason to refuse it, and a request without it is an ordinary one.
   */
  static @Nullable Renews readRenews(@Nullable Object value, int count) {
    if (!Js.isObject(value)) return null;
    Object documents = Js.object(value).get("documents");
    Object signatures = Js.object(value).get("signatures");
    if (!Js.isArray(documents) || !Js.isArray(signatures) || Js.array(documents).size() != count || Js.array(signatures).size() != count) return null;
    List<String> texts = new ArrayList<>();
    List<List<DocumentSignature>> lists = new ArrayList<>();
    for (int index = 0; index < count; index++) {
      Object text = Js.array(documents).get(index);
      Object list = Js.array(signatures).get(index);
      if (!(text instanceof String) || !Js.isArray(list) || Js.array(list).isEmpty() || Js.array(list).size() > MAX_RENEWED_SIGNATURES) return null;
      List<DocumentSignature> read = new ArrayList<>();
      for (Object item : Js.array(list)) {
        DocumentSignature signature = DocumentSignature.from(item);
        if (signature == null) return null;
        read.add(signature);
      }
      texts.add((String) text);
      lists.add(Collections.unmodifiableList(read));
    }
    return new Renews(texts, lists);
  }

  private SigningRequest(
      String id,
      String purpose,
      String organizationId,
      String mode,
      long createdAt,
      long expiresAt,
      Person publisher,
      @Nullable Person approver,
      List<String> documents,
      Map<String, @Nullable Object> info,
      List<String> approvals,
      @Nullable String signerState,
      @Nullable Renews renews,
      @Nullable Renews withdraws) {
    this.id = id;
    this.purpose = purpose;
    this.organizationId = organizationId;
    this.mode = mode;
    this.createdAt = createdAt;
    this.expiresAt = expiresAt;
    this.publisher = publisher;
    this.approver = approver;
    this.documents = Collections.unmodifiableList(documents);
    this.info = info;
    this.approvals = Collections.unmodifiableList(approvals);
    this.signerState = signerState;
    this.renews = renews;
    this.withdraws = withdraws;
  }

  public String getId() {
    return id;
  }

  /** {@code publish}, {@code preview}, {@code setup_check}, {@code settings} or {@code withdraw}. */
  public String getPurpose() {
    return purpose;
  }

  public String getOrganizationId() {
    return organizationId;
  }

  /** {@code live} or {@code test}. */
  public String getMode() {
    return mode;
  }

  public Person getPublisher() {
    return publisher;
  }

  public @Nullable Person getApprover() {
    return approver;
  }

  /** The canonical text of each document. */
  public List<String> getDocuments() {
    return documents;
  }

  /** For people to read (the message's name); never used to decide. */
  public Map<String, @Nullable Object> getInfo() {
    return Collections.unmodifiableMap(info);
  }

  /** A request that was read, or the reason it can't be. */
  public static final class Read {
    final @Nullable SigningRequest request;
    final String id;
    final @Nullable Reason reason;

    Read(@Nullable SigningRequest request, String id, @Nullable Reason reason) {
      this.request = request;
      this.id = id;
      this.reason = reason;
    }

    public boolean isOk() {
      return request != null;
    }

    public @Nullable SigningRequest getRequest() {
      return request;
    }
  }

  private static boolean isTime(@Nullable Object value) {
    return Js.isInteger(value, 0, Documents.MAX_TIME);
  }

  /**
   * An email address as a request may carry it: 3 to 254 code points, one {@code @} with something on both sides, and
   * no character that a log, a chat message or a page can't show as it is: nothing below U+0021, nothing from U+007F
   * to U+009F, no other kind of space, and no invisible character. The tables decide, never the runtime.
   */
  public static boolean isEmail(String value) {
    if (!Bytes.isWellFormed(value)) return false;
    TextData data = TextData.get();
    int length = 0;
    int at = -1;
    for (int codePoint : TextRules.codePoints(value)) {
      if (codePoint < 0x21 || (codePoint >= 0x7f && codePoint <= 0x9f)) return false;
      if (codePoint >= 0x80 && (TextData.inRanges(codePoint, data.otherSpaces) || TextData.inRanges(codePoint, data.foldRemove))) return false;
      if (codePoint == 0x40) {
        if (at >= 0) return false;
        at = length;
      }
      length++;
    }
    return length <= MAX_EMAIL_LENGTH && at > 0 && at < length - 1;
  }

  /** True when every text in a parsed JSON value, keys included, is valid Unicode (no lone surrogate from an escape). */
  static boolean isUnicodeJson(@Nullable Object value, int depth) {
    if (value instanceof String) return Bytes.isWellFormed((String) value);
    if (value instanceof List) {
      if (depth > 64) return false;
      for (Object item : (List<?>) value) {
        if (!isUnicodeJson(item, depth + 1)) return false;
      }
      return true;
    }
    if (value instanceof Map) {
      if (depth > 64) return false;
      for (Map.Entry<?, ?> e : ((Map<?, ?>) value).entrySet()) {
        if (!Bytes.isWellFormed(String.valueOf(e.getKey())) || !isUnicodeJson(e.getValue(), depth + 1)) return false;
      }
      return true;
    }
    return true;
  }

  private static @Nullable Person readPerson(@Nullable Object value) {
    if (!Js.isObject(value)) return null;
    Map<String, @Nullable Object> v = Js.object(value);
    Object type = v.get("type");
    if (!"user".equals(type) && !"api_key".equals(type)) return null;
    String id = null;
    if (v.containsKey("id")) {
      Object raw = v.get("id");
      if (!(raw instanceof String) || !ID.matcher((String) raw).matches()) return null;
      id = (String) raw;
    }
    if ("user".equals(type)) {
      Object email = v.get("email");
      Object role = v.get("role");
      // Printable characters only: an email goes into logs, chat messages and pages
      if (!(email instanceof String) || !isEmail((String) email)) return null;
      if (!(role instanceof String) || !ROLE.matcher((String) role).matches()) return null;
      return new Person("user", id, (String) email, (String) role, null);
    }
    Object prefix = v.get("api_key_prefix");
    if (!(prefix instanceof String) || !API_KEY_PREFIX.matcher((String) prefix).matches()) return null;
    return new Person("api_key", id, null, null, (String) prefix);
  }

  /** Reads a signing request from parsed JSON. Anything missing or of the wrong type is {@code invalid_request}. */
  public static Read read(@Nullable Object value) {
    String id = "";
    if (Js.isObject(value)) {
      Object raw = Js.object(value).get("id");
      if (raw instanceof String && ID.matcher((String) raw).matches()) id = (String) raw;
    }
    Read invalid = new Read(null, id, Reason.invalidRequest());
    if (!Js.isObject(value) || id.isEmpty() || !isUnicodeJson(value, 0)) return invalid;
    // The organisation's link domains as Clikgate reports them: a list of at most 50, or nothing
    Object given = Js.object(value).get("info");
    Object linkDomains = Js.isObject(given) ? Js.object(given).get("link_domains") : null;
    if (linkDomains != null && (!Js.isArray(linkDomains) || Js.array(linkDomains).size() > MAX_LINK_DOMAINS)) return invalid;
    Map<String, @Nullable Object> v = Js.object(value);
    Object protocol = v.get("protocol");
    if (!Js.same(protocol, (long) PROTOCOL)) {
      return Js.isInteger(protocol) && Js.number(protocol) > PROTOCOL ? new Read(null, id, Reason.unsupportedProtocol()) : invalid;
    }
    Object purpose = v.get("purpose");
    if (!"publish".equals(purpose) && !"preview".equals(purpose) && !"setup_check".equals(purpose) && !"settings".equals(purpose) && !"withdraw".equals(purpose)) return invalid;
    Object organization = v.get("organization_id");
    if (!(organization instanceof String) || !ID.matcher((String) organization).matches()) return invalid;
    Object mode = v.get("mode");
    if (!"live".equals(mode) && !"test".equals(mode)) return invalid;
    Object created = v.get("created_at");
    Object expires = v.get("expires_at");
    if (!isTime(created) || !isTime(expires) || Js.number(created) > Js.number(expires)) return invalid;
    Person publisher = readPerson(v.get("publisher"));
    if (publisher == null) return invalid;
    Object approverRaw = v.get("approver");
    Person approver = approverRaw == null ? null : readPerson(approverRaw);
    if (approverRaw != null && approver == null) return invalid;
    Object documents = v.get("documents");
    if (!Js.isArray(documents) || Js.array(documents).isEmpty() || Js.array(documents).size() > MAX_DOCUMENTS) return invalid;
    List<String> texts = new ArrayList<>();
    for (Object text : Js.array(documents)) {
      // A longer text is refused later, as a document that isn't canonical; here only the type matters
      // Only the type matters here: a text that is too long is refused as a document that isn't canonical
      if (!(text instanceof String)) return invalid;
      texts.add((String) text);
    }
    if (v.containsKey("info") && !Js.isObject(v.get("info"))) return invalid;
    Object approvals = v.get("approvals");
    List<String> tokens = new ArrayList<>();
    if (approvals != null) {
      if (!Js.isArray(approvals) || Js.array(approvals).size() > 5) return invalid;
      for (Object token : Js.array(approvals)) {
        if (!(token instanceof String) || Js.codePoints((String) token) > MAX_TOKEN_LENGTH) return invalid;
        tokens.add((String) token);
      }
    }
    Object state = v.get("signer_state");
    if (state != null && (!(state instanceof String) || Js.codePoints((String) state) > MAX_TOKEN_LENGTH)) return invalid;
    Map<String, @Nullable Object> info = Js.isObject(v.get("info")) ? Js.object(v.get("info")) : new LinkedHashMap<String, @Nullable Object>();
    return new Read(
        new SigningRequest(
            id, (String) purpose, (String) organization, (String) mode, Js.whole(created), Js.whole(expires), publisher, approver, texts, info, tokens, (String) state, readRenews(v.get("renews"), texts.size()), "withdraw".equals(purpose) ? readRenews(v.get("withdraws"), 1) : null),
        id,
        null);
  }
}
