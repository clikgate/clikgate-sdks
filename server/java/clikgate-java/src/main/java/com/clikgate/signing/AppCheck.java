package com.clikgate.signing;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * What an app does with a signed message, written out as a reference: the mobile SDKs, Clikgate's delivery and the
 * vectors are all held to it. A server SDK uses it to check what it signed and in its tests. Nothing here signs.
 */
public final class AppCheck {
  /** The most signatures a message or a notice carries. */
  public static final int MAX_SIGNATURES = 8;
  /** The most keys an app trusts. */
  public static final int MAX_TRUSTED_KEYS = 8;

  private AppCheck() {}

  /** What the app is and what it trusts: known for certain, none of it from Clikgate. */
  public static final class Trust {
    final List<SigningPublicKey> keys;
    final String mode;
    final String platform;
    final String identifier;

    public Trust(List<SigningPublicKey> keys, String mode, String platform, String identifier) {
      this.keys = Collections.unmodifiableList(new ArrayList<>(keys));
      this.mode = mode;
      this.platform = platform;
      this.identifier = identifier;
    }

    @Nullable SigningPublicKey find(@Nullable String keyId) {
      for (SigningPublicKey key : keys) {
        if (key.getKeyId().equals(keyId)) return key;
      }
      return null;
    }
  }

  /** What the app remembers between runs. Both are kept for good. */
  public static final class State {
    /** Key IDs revoked by a notice. Never cleared. */
    public final Set<String> revoked = new LinkedHashSet<>();
    /** The highest version seen of each message. */
    public final Map<String, Long> versions = new LinkedHashMap<>();
  }

  /** The outcome of checking one message: accepted with the key that verified, or the failure. */
  public static final class Result {
    private final boolean ok;
    private final @Nullable String keyId;
    private final @Nullable String failure;
    private final Documents.@Nullable MessageDocument document;

    private Result(boolean ok, @Nullable String keyId, @Nullable String failure, Documents.@Nullable MessageDocument document) {
      this.ok = ok;
      this.keyId = keyId;
      this.failure = failure;
      this.document = document;
    }

    public boolean isOk() {
      return ok;
    }

    public @Nullable String getKeyId() {
      return keyId;
    }

    /**
     * {@code malformed}, {@code unknown_key}, {@code key_revoked}, {@code wrong_mode}, {@code bad_signature},
     * {@code wrong_app}, {@code expired} or {@code older_version}.
     */
    public @Nullable String getFailure() {
      return failure;
    }

    public Documents.@Nullable MessageDocument getDocument() {
      return document;
    }
  }

  private static Result fail(String failure) {
    return new Result(false, null, failure, null);
  }

  /** Reads the keys given at setup. A text that isn't a public key is left out; at most eight are kept. */
  public static List<SigningPublicKey> trustedKeys(List<String> texts) {
    List<SigningPublicKey> out = new ArrayList<>();
    for (String text : texts) {
      try {
        SigningPublicKey key = SigningKeys.parsePublicKey(text);
        boolean seen = false;
        for (SigningPublicKey item : out) seen |= item.getKeyId().equals(key.getKeyId());
        if (!seen && out.size() < MAX_TRUSTED_KEYS) out.add(key);
      } catch (KeyException e) {
        // Not a key: ignored
      }
    }
    return out;
  }

  private static boolean fitsMode(SigningPublicKey key, String mode) {
    return "live".equals(mode) ? key.getRole() == SigningKeyRole.LIVE || key.getRole() == SigningKeyRole.BACKUP : key.getRole() == SigningKeyRole.TEST;
  }

  private static List<@Nullable DocumentSignature> signatures(@Nullable Object value) {
    List<@Nullable DocumentSignature> out = new ArrayList<>();
    List<@Nullable Object> list = Js.array(value);
    for (int i = 0; i < list.size() && i < MAX_SIGNATURES; i++) out.add(DocumentSignature.from(list.get(i)));
    return out;
  }

  private static @Nullable String kid(@Nullable DocumentSignature signature) {
    return signature == null ? null : signature.getKid();
  }

  /**
   * Takes in one revocation notice ({@code {"signed", "signatures"}}). It counts only when a backup key the app trusts
   * signed it and it names a live key the app trusts; then that key is revoked for good. Returns the revoked key ID,
   * or null when the notice has no effect.
   */
  public static @Nullable String acceptRevocation(@Nullable Object notice, Trust trust, State state) {
    if (!Js.isObject(notice)) return null;
    Map<String, @Nullable Object> n = Js.object(notice);
    if (!(n.get("signed") instanceof String) || !Js.isArray(n.get("signatures"))) return null;
    String signed = (String) n.get("signed");
    byte[] bytes = Bytes.utf8(signed);
    if (bytes.length > CanonicalJson.MAX_BYTES) return null;
    boolean signer = false;
    for (DocumentSignature signature : signatures(n.get("signatures"))) {
      SigningPublicKey key = trust.find(kid(signature));
      if (key != null && key.getRole() == SigningKeyRole.BACKUP && Signatures.verify(key, "revocation", bytes, signature)) {
        signer = true;
        break;
      }
    }
    if (!signer) return null;
    Documents.Read<Documents.RevocationNotice> read = Documents.readRevocation(signed);
    if (!read.isOk()) return null;
    SigningPublicKey target = trust.find(read.getDocument().getRevokedKid());
    if (target == null || target.getRole() != SigningKeyRole.LIVE) return null;
    state.revoked.add(target.getKeyId());
    return target.getKeyId();
  }

  /**
   * Checks one message of a manifest ({@code {"id", "version", "variant", "signed", "signatures"}}), in the order
   * every app follows. On success the version is remembered (previews aren't). Never throws.
   *
   * @param paired the message was asked for by a paired test phone ("Preview on my phone", "Show now")
   */
  public static Result verifyMessage(@Nullable Object entry, Trust trust, State state, long nowSeconds, boolean paired) {
    if (!Js.isObject(entry)) return fail("malformed");
    Map<String, @Nullable Object> e = Js.object(entry);
    if (!(e.get("signed") instanceof String) || !Js.isArray(e.get("signatures"))) return fail("malformed");
    String signed = (String) e.get("signed");
    byte[] bytes = Bytes.utf8(signed);
    if (bytes.length > CanonicalJson.MAX_BYTES) return fail("malformed");

    List<@Nullable DocumentSignature> list = signatures(e.get("signatures"));
    String keyId = null;
    boolean sawKnown = false;
    boolean sawRevoked = false;
    boolean sawOtherMode = false;
    for (DocumentSignature signature : list) {
      SigningPublicKey key = trust.find(kid(signature));
      if (key == null) continue;
      sawKnown = true;
      if (state.revoked.contains(key.getKeyId())) {
        sawRevoked = true;
        continue;
      }
      if (!fitsMode(key, trust.mode)) {
        sawOtherMode = true;
        continue;
      }
      if (Signatures.verify(key, "inapp-message", bytes, signature)) {
        keyId = key.getKeyId();
        break;
      }
    }
    if (keyId == null) {
      if (!sawKnown) return fail("unknown_key");
      for (DocumentSignature signature : list) {
        SigningPublicKey key = trust.find(kid(signature));
        if (key != null && !state.revoked.contains(key.getKeyId()) && fitsMode(key, trust.mode)) return fail("bad_signature");
      }
      return fail(sawRevoked ? "key_revoked" : sawOtherMode ? "wrong_mode" : "bad_signature");
    }

    Documents.Read<Documents.MessageDocument> read = Documents.readMessage(signed);
    if (!read.isOk()) return fail("malformed");
    Documents.MessageDocument document = read.getDocument();
    if (!document.getMode().equals(trust.mode)) return fail("wrong_mode");
    if (!document.isAllApps()) {
      boolean mine = false;
      for (Documents.AppRef app : document.getApps()) mine |= app.getPlatform().equals(trust.platform) && app.getIdentifier().equals(trust.identifier);
      if (!mine) return fail("wrong_app");
    }
    Object variant = e.get("variant");
    if (!Js.same(document.getMessageId(), e.get("id")) || !Js.same(document.getVersion(), e.get("version")) || !Js.same(document.getVariant(), variant)) return fail("malformed");
    if (document.isPreview() && (!"test".equals(trust.mode) || !paired)) return fail("malformed");
    boolean outsideWindowAllowed = "test".equals(trust.mode) && paired;
    Long notAfter = document.getNotAfter();
    if (!outsideWindowAllowed && notAfter != null && nowSeconds >= notAfter) return fail("expired");
    if (!document.isPreview()) {
      Long seen = state.versions.get(document.getMessageId());
      if (seen != null && document.getVersion() < seen) return fail("older_version");
      state.versions.put(document.getMessageId(), document.getVersion());
    }
    return new Result(true, keyId, null, document);
  }

  /** One manifest: the revocations first, then every message, in order. */
  public static List<Result> verifyManifest(Map<String, @Nullable Object> manifest, Trust trust, State state, long nowSeconds) {
    Object revocations = manifest.get("revocations");
    if (Js.isArray(revocations)) {
      for (Object notice : Js.array(revocations)) acceptRevocation(notice, trust, state);
    }
    List<Result> out = new ArrayList<>();
    for (Object entry : Js.array(manifest.get("messages"))) out.add(verifyMessage(entry, trust, state, nowSeconds, false));
    return out;
  }

  private static final Pattern LETTERS_ONLY = Pattern.compile("[\\p{L}\\p{M} '’-]+");
  private static final Pattern NAME_CHARACTERS = Pattern.compile("[\\p{L}\\p{M}0-9 '’.,&()/+!%#-]+");
  private static final Pattern AMOUNT_CHARACTERS = Pattern.compile("[\\p{L}\\p{Sc}0-9., \u00a0\u202f]+");
  private static final Pattern LETTER = Pattern.compile("\\p{L}");
  private static final Pattern LETTER_OR_DIGIT = Pattern.compile("[\\p{L}0-9]");
  private static final Pattern LETTER_OR_CURRENCY = Pattern.compile("[\\p{L}\\p{Sc}]");
  private static final Pattern WWW = Pattern.compile("www\\.", Pattern.CASE_INSENSITIVE);
  // A dot with two letters straight after it: how every web address ends ("example.com", "bit.ly")
  private static final Pattern ADDRESS_LIKE = Pattern.compile("\\.\\p{L}{2}");

  /**
   * Whether an app may put a value it got from Clikgate at delivery into a signed text. Such values aren't signed,
   * so only narrow shapes are let through. {@code goal_progress} is made by the app and never accepted from outside.
   * Lengths count code points.
   */
  public static boolean acceptPlaceholderValue(String name, @Nullable String value) {
    if (value == null) return false;
    int length = Js.codePoints(value);
    int digits = 0;
    for (int i = 0; i < value.length(); i++) {
      if (value.charAt(i) >= '0' && value.charAt(i) <= '9') digits++;
    }
    if (name.equals("first_name_of_referrer")) {
      return length >= 1 && length <= 40 && LETTERS_ONLY.matcher(value).matches() && LETTER.matcher(value).find();
    }
    if (name.equals("campaign_name") || name.equals("partner_display_name")) {
      return length >= 1
          && length <= 60
          && NAME_CHARACTERS.matcher(value).matches()
          && LETTER_OR_DIGIT.matcher(value).find()
          && digits < 7
          && !WWW.matcher(value).find()
          && !ADDRESS_LIKE.matcher(value).find();
    }
    if (name.equals("reward_amount")) {
      int others = 0;
      for (String c : Js.chars(value)) {
        if (LETTER_OR_CURRENCY.matcher(c).matches()) others++;
      }
      return length >= 1 && length <= 24 && AMOUNT_CHARACTERS.matcher(value).matches() && digits >= 1 && others <= 4 && !ADDRESS_LIKE.matcher(value).find();
    }
    return false;
  }
}
