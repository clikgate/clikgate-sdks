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
  /** The name the version of the signed settings is remembered under. No message ID can be this. */
  public static final String SETTINGS_NAME = "~settings";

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

  /** What the app remembers between runs. All of it is kept for good. */
  public static final class State {
    /** Key IDs revoked by a notice. Never cleared. */
    public final Set<String> revoked = new LinkedHashSet<>();
    /**
     * The lowest version of each message the app still accepts: the highest one it has seen, or one above the version
     * a withdrawal covers. The version of the signed settings is kept here too, under {@link AppCheck#SETTINGS_NAME}.
     */
    public final Map<String, Long> versions = new LinkedHashMap<>();
    /**
     * The last signed settings that passed every check, as they arrived ({@code {"signed", "signatures"}}), or null.
     * Replaced only by newer ones.
     */
    public @Nullable Map<String, @Nullable Object> settings;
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
   * @param paired the message was asked for by a paired test phone ("Show now"). Test mode only
   */
  public static Result verifyMessage(@Nullable Object entry, Trust trust, State state, long nowSeconds, boolean paired) {
    return verifyMessage(entry, trust, state, nowSeconds, paired, null);
  }

  /**
   * Checks one message of a manifest, in the order every app follows. Never throws.
   *
   * @param paired the message was asked for by a paired test phone ("Show now"). Test mode only
   * @param previewId this phone's own preview ID, when it is paired as a preview phone. A preview is shown only on the
   *     phone it names
   */
  public static Result verifyMessage(@Nullable Object entry, Trust trust, State state, long nowSeconds, boolean paired, @Nullable String previewId) {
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
    // A preview is for one phone: the one whose preview ID it names
    if (document.isPreview() && (previewId == null || !previewId.equals(document.getPreviewDevice()))) return fail("wrong_device");
    // A paired test phone may be shown a Test message outside its window ("Show now"); a preview, and anything in a
    // Live app, never
    boolean outsideWindowAllowed = "test".equals(trust.mode) && paired && !document.isPreview();
    Long notAfter = document.getNotAfter();
    if (!outsideWindowAllowed && notAfter != null && nowSeconds >= notAfter) return fail("expired");
    if (!document.isPreview()) {
      Long seen = state.versions.get(document.getMessageId());
      if (seen != null && document.getVersion() < seen) return fail("older_version");
      state.versions.put(document.getMessageId(), document.getVersion());
    }
    return new Result(true, keyId, null, document);
  }

  /** A signature that was looked for: the key that made it, or why none counts. */
  private static final class Found {
    final @Nullable String keyId;
    final @Nullable String failure;

    Found(@Nullable String keyId, @Nullable String failure) {
      this.keyId = keyId;
      this.failure = failure;
    }
  }

  /**
   * The key that signed a notice for {@code purpose}: the first of up to eight signatures made by a trusted key that
   * isn't revoked and fits the app's mode. The same search as for a message.
   */
  private static Found signerOf(@Nullable Object notice, String purpose, Trust trust, State state) {
    if (!Js.isObject(notice)) return new Found(null, "malformed");
    Map<String, @Nullable Object> n = Js.object(notice);
    if (!(n.get("signed") instanceof String) || !Js.isArray(n.get("signatures"))) return new Found(null, "malformed");
    byte[] bytes = Bytes.utf8((String) n.get("signed"));
    if (bytes.length > CanonicalJson.MAX_BYTES) return new Found(null, "malformed");
    boolean sawKnown = false;
    boolean sawRevoked = false;
    boolean sawOtherMode = false;
    boolean tried = false;
    for (DocumentSignature signature : signatures(n.get("signatures"))) {
      SigningPublicKey key = trust.find(kid(signature));
      if (key == null) continue;
      sawKnown = true;
      if (state.revoked.contains(key.getKeyId())) sawRevoked = true;
      else if (!fitsMode(key, trust.mode)) sawOtherMode = true;
      else if (Signatures.verify(key, purpose, bytes, signature)) return new Found(key.getKeyId(), null);
      else tried = true;
    }
    if (!sawKnown) return new Found(null, "unknown_key");
    // A signature that was tried and failed outranks the reasons for not trying the others
    if (tried) return new Found(null, "bad_signature");
    return new Found(null, sawRevoked ? "key_revoked" : sawOtherMode ? "wrong_mode" : "bad_signature");
  }

  /**
   * Takes in one withdrawal notice ({@code {"signed", "signatures"}}). It counts only when a key the app trusts for
   * its mode signed it, for the purpose {@code withdrawal}, and the notice is for the app's mode. From then on no
   * version of that message up to {@code through_version} is shown: the app remembers the next version as the lowest
   * it accepts, for good. A later version, signed after the notice, is shown as usual. Returns what was withdrawn, or
   * null when the notice has no effect. Previews are not affected.
   */
  public static Documents.@Nullable WithdrawalNotice acceptWithdrawal(@Nullable Object notice, Trust trust, State state) {
    if (signerOf(notice, "withdrawal", trust, state).keyId == null) return null;
    Documents.Read<Documents.WithdrawalNotice> read = Documents.readWithdrawal((String) Js.object(notice).get("signed"));
    if (!read.isOk() || !read.getDocument().getMode().equals(trust.mode)) return null;
    Documents.WithdrawalNotice document = read.getDocument();
    Long seen = state.versions.get(document.getMessageId());
    if (seen == null || seen <= document.getThroughVersion()) state.versions.put(document.getMessageId(), document.getThroughVersion() + 1);
    return document;
  }

  /** The outcome of checking signed settings: accepted with the key that verified, or the failure. */
  public static final class SettingsResult {
    private final @Nullable String keyId;
    private final @Nullable String failure;
    private final Documents.@Nullable SettingsDocument document;

    private SettingsResult(@Nullable String keyId, @Nullable String failure, Documents.@Nullable SettingsDocument document) {
      this.keyId = keyId;
      this.failure = failure;
      this.document = document;
    }

    public boolean isOk() {
      return failure == null;
    }

    public @Nullable String getKeyId() {
      return keyId;
    }

    /**
     * {@code malformed}, {@code unknown_key}, {@code key_revoked}, {@code wrong_mode}, {@code bad_signature},
     * {@code expired} or {@code older_version}.
     */
    public @Nullable String getFailure() {
      return failure;
    }

    public Documents.@Nullable SettingsDocument getDocument() {
      return document;
    }
  }

  /** Checks signed settings without remembering anything: signature, shape, mode, end and version. */
  private static SettingsResult checkSettings(@Nullable Object notice, Trust trust, State state, long nowSeconds) {
    Found signer = signerOf(notice, "inapp-settings", trust, state);
    if (signer.keyId == null) return new SettingsResult(null, signer.failure, null);
    Documents.Read<Documents.SettingsDocument> read = Documents.readSettings((String) Js.object(notice).get("signed"));
    if (!read.isOk()) return new SettingsResult(null, "malformed", null);
    Documents.SettingsDocument document = read.getDocument();
    if (!document.getMode().equals(trust.mode)) return new SettingsResult(null, "wrong_mode", null);
    if (nowSeconds >= document.getNotAfter()) return new SettingsResult(null, "expired", null);
    Long seen = state.versions.get(SETTINGS_NAME);
    if (seen != null && document.getVersion() < seen) return new SettingsResult(null, "older_version", null);
    return new SettingsResult(signer.keyId, null, document);
  }

  /**
   * Takes in the signed settings of a manifest. When they pass every check the app remembers their version and keeps
   * them, in place of the ones it held. When they don't, nothing changes: what the app held stays. Never throws.
   */
  public static SettingsResult acceptSettings(@Nullable Object notice, Trust trust, State state, long nowSeconds) {
    SettingsResult result = checkSettings(notice, trust, state, nowSeconds);
    Documents.SettingsDocument document = result.getDocument();
    if (document != null) {
      Map<String, @Nullable Object> given = Js.object(notice);
      List<@Nullable Object> all = Js.array(given.get("signatures"));
      Map<String, @Nullable Object> held = new LinkedHashMap<>();
      held.put("signed", given.get("signed"));
      held.put("signatures", new ArrayList<>(all.subList(0, Math.min(all.size(), MAX_SIGNATURES))));
      state.versions.put(SETTINGS_NAME, document.getVersion());
      state.settings = held;
    }
    return result;
  }

  /** The settings a manifest carries without a signature, as far as the signed ones can replace them. */
  public static final class UnsignedSettings {
    final @Nullable Map<String, @Nullable Object> limits;
    final List<String> quietScreens;
    final List<String> quietWords;
    final @Nullable List<String> webDomains;

    /**
     * @param limits {@code per_day}, {@code per_week} and {@code overlays_per_session} as the manifest gives them, or
     *     null when it gives none
     * @param webDomains null when the manifest gives no list
     */
    public UnsignedSettings(@Nullable Map<String, @Nullable Object> limits, List<String> quietScreens, List<String> quietWords, @Nullable List<String> webDomains) {
      this.limits = limits;
      this.quietScreens = quietScreens;
      this.quietWords = quietWords;
      this.webDomains = webDomains;
    }
  }

  /** The settings an app works with. */
  public static final class SettingsInForce {
    private final String source;
    private final Documents.DeliveryLimits limits;
    private final boolean quietDefaults;
    private final List<String> quietScreens;
    private final List<String> quietWords;
    private final @Nullable List<String> webDomains;

    SettingsInForce(String source, Documents.DeliveryLimits limits, boolean quietDefaults, List<String> quietScreens, List<String> quietWords, @Nullable List<String> webDomains) {
      this.source = source;
      this.limits = limits;
      this.quietDefaults = quietDefaults;
      this.quietScreens = Collections.unmodifiableList(new ArrayList<>(quietScreens));
      this.quietWords = Collections.unmodifiableList(new ArrayList<>(quietWords));
      this.webDomains = webDomains == null ? null : Collections.unmodifiableList(new ArrayList<>(webDomains));
    }

    /**
     * {@code signed}: the signed settings the app holds. {@code floor}: the app has held signed settings before and
     * holds no valid ones now. {@code unsigned}: the app has never held signed settings.
     */
    public String getSource() {
      return source;
    }

    public Documents.DeliveryLimits getLimits() {
      return limits;
    }

    /** Whether the built-in quiet words apply. Only signed settings can turn them off. */
    public boolean isQuietDefaults() {
      return quietDefaults;
    }

    public List<String> getQuietScreens() {
      return quietScreens;
    }

    /** Words on top of the built-in ones. */
    public List<String> getQuietWords() {
      return quietWords;
    }

    public @Nullable List<String> getWebDomains() {
      return webDomains;
    }

    /** {@code {"source", "limits", "quiet_defaults", "quiet_screens", "quiet_words", "web_domains"}}. */
    public Map<String, @Nullable Object> toMap() {
      Map<String, @Nullable Object> out = new LinkedHashMap<>();
      out.put("source", source);
      out.put("limits", limits.toMap());
      out.put("quiet_defaults", quietDefaults);
      out.put("quiet_screens", new ArrayList<Object>(quietScreens));
      out.put("quiet_words", new ArrayList<Object>(quietWords));
      out.put("web_domains", webDomains == null ? null : new ArrayList<Object>(webDomains));
      return out;
    }
  }

  /** The limits of an app that holds no settings it can trust: 1 a day, 3 a week, 1 pop-up in a session. */
  public static Documents.DeliveryLimits floorLimits() {
    return new Documents.DeliveryLimits(1, 3, 1);
  }

  private static long capped(@Nullable Object value, int most) {
    return Js.isInteger(value) && Js.number(value) >= 1 ? (long) Math.min(Js.number(value), most) : 1;
  }

  /**
   * The settings in force after a manifest was taken in:
   *
   * <ol>
   *   <li>signed settings the app holds that still pass every check: used whole, and nothing unsigned is;
   *   <li>otherwise, when the app has held signed settings before: the built-in quiet words, the lowest limits, and
   *       the unsigned web domains only where they narrow the last signed ones;
   *   <li>otherwise the unsigned settings, with the built-in quiet words always on and the limits capped.
   * </ol>
   */
  public static SettingsInForce settingsInForce(UnsignedSettings unsigned, Trust trust, State state, long nowSeconds) {
    Map<String, @Nullable Object> holds = state.settings;
    Documents.SettingsDocument held = null;
    if (holds != null && holds.get("signed") instanceof String) {
      Documents.Read<Documents.SettingsDocument> read = Documents.readSettings((String) holds.get("signed"));
      if (read.isOk()) held = read.getDocument();
    }
    if (held != null && checkSettings(holds, trust, state, nowSeconds).isOk()) {
      return new SettingsInForce("signed", held.getLimits(), held.isQuietDefaults(), held.getQuietScreens(), held.getQuietWords(), held.getWebDomains());
    }
    if (state.versions.containsKey(SETTINGS_NAME)) {
      // The last signed list still narrows, though its other settings ended with it
      List<String> last = held == null ? null : held.getWebDomains();
      List<String> given = unsigned.webDomains;
      List<String> domains;
      if (last == null) domains = given;
      else if (given == null) domains = last;
      else {
        domains = new ArrayList<>();
        for (String host : given) {
          if (last.contains(host)) domains.add(host);
        }
      }
      return new SettingsInForce("floor", floorLimits(), true, unsigned.quietScreens, unsigned.quietWords, domains);
    }
    Map<String, @Nullable Object> own = unsigned.limits;
    Documents.DeliveryLimits limits =
        own == null
            ? floorLimits()
            : new Documents.DeliveryLimits(
                capped(own.get("per_day"), Documents.MAX_PER_DAY), capped(own.get("per_week"), Documents.MAX_PER_WEEK), capped(own.get("overlays_per_session"), Documents.MAX_OVERLAYS_PER_SESSION));
    return new SettingsInForce("unsigned", limits, true, unsigned.quietScreens, unsigned.quietWords, unsigned.webDomains);
  }

  /**
   * A limit a message carries for itself only ever narrows the organisation's: the lower of the two counts. A missing
   * limit, or one that isn't a whole number of at least 1, is no limit of its own.
   */
  public static long messageLimit(@Nullable Object own, long organisation) {
    return Js.isInteger(own) && Js.number(own) >= 1 ? (long) Math.min(Js.number(own), (double) organisation) : organisation;
  }

  /** One manifest: the revocations first, then the withdrawals, then the signed settings, then every message, in order. */
  public static List<Result> verifyManifest(Map<String, @Nullable Object> manifest, Trust trust, State state, long nowSeconds) {
    return verifyManifest(manifest, trust, state, nowSeconds, false, null);
  }

  /** One manifest, on a paired phone and with this phone's preview ID. */
  public static List<Result> verifyManifest(Map<String, @Nullable Object> manifest, Trust trust, State state, long nowSeconds, boolean paired, @Nullable String previewId) {
    Object revocations = manifest.get("revocations");
    if (Js.isArray(revocations)) {
      for (Object notice : Js.array(revocations)) acceptRevocation(notice, trust, state);
    }
    Object withdrawals = manifest.get("withdrawals");
    if (Js.isArray(withdrawals)) {
      for (Object notice : Js.array(withdrawals)) acceptWithdrawal(notice, trust, state);
    }
    if (manifest.get("signed_settings") != null) acceptSettings(manifest.get("signed_settings"), trust, state, nowSeconds);
    List<Result> out = new ArrayList<>();
    for (Object entry : Js.array(manifest.get("messages"))) out.add(verifyMessage(entry, trust, state, nowSeconds, paired, previewId));
    return out;
  }

  // OPENING A DEEP LINK

  /**
   * What a phone opens for the {@code path} of a {@code deep_link} action or of its fallback, or null when it opens
   * nothing and goes on to the fallback: {@code ["page", path]} for a page of the app, handed to the app's own path
   * handler, or {@code ["app_link", address]} for a link on the app's own scheme. {@code appSchemes} are the link
   * schemes this app itself registered. An app link in its web form ({@code https://host/page}) is opened as the page
   * it names; nothing is asked of the host.
   */
  public static @Nullable String[] deepLinkTarget(@Nullable Object path, List<String> appSchemes) {
    if (!(path instanceof String)) return null;
    String text = (String) path;
    if (text.startsWith("/")) return Addresses.readAppPath(text).ok() ? new String[] {"page", text} : null;
    if (text.startsWith("https://")) {
      Addresses.Read<Addresses.HttpsAppLink> link = Addresses.readHttpsAppLink(text);
      return link.ok() ? new String[] {"page", link.value().path} : null;
    }
    String scheme = Addresses.schemeOf(text);
    if (scheme == null || data().unsafeSchemes.contains(scheme) || !appSchemes.contains(scheme) || !Addresses.readAppLink(text).ok()) return null;
    return new String[] {"app_link", text};
  }

  // VALUES FILLED IN ON THE PHONE

  private static TextData data() {
    return TextData.get();
  }

  /** The script a value's letter belongs to, or null when the code point isn't a letter a value may hold. */
  private static TextData.@Nullable ValueScript scriptOf(int codePoint) {
    for (TextData.ValueScript script : data().valueScripts) {
      if (TextData.inRanges(codePoint, script.letters)) return script;
    }
    return null;
  }

  /**
   * What a letter of a value is read as when the value is searched for secret words: its Latin letter or letters, or
   * {@code .} for a letter with no Latin reading. The {@code value_letters} table of data.json is made with this.
   */
  public static String valueLetterBase(int codePoint) {
    StringBuilder letters = new StringBuilder();
    String folded = TextRules.fold(new String(Character.toChars(codePoint)));
    for (int i = 0; i < folded.length(); i++) {
      char c = folded.charAt(i);
      if (c >= 'a' && c <= 'z') letters.append(c);
    }
    return letters.length() == 0 ? "." : letters.toString();
  }

  private static volatile @Nullable List<String[]> valueSecrets;
  private static volatile @Nullable List<String[]> valuePhraseWords;

  /** The secret words a value may not hold, from the tables: each a list of one or more words. */
  private static List<String[]> valueSecrets() {
    List<String[]> found = valueSecrets;
    if (found == null) {
      found = new ArrayList<>();
      for (String item : data().valueSecretWords) found.add(item.split(" ", -1));
      valueSecrets = found;
    }
    return found;
  }

  /** What a name of several words may not hold: the request words of one word and the contact words. */
  private static List<String[]> valuePhraseWords() {
    List<String[]> found = valuePhraseWords;
    if (found == null) {
      found = new ArrayList<>();
      for (String item : data().valueRequestWords) found.add(new String[] {item});
      for (String item : data().valueContactWords) found.add(new String[] {item});
      valuePhraseWords = found;
    }
    return found;
  }

  private static boolean isValueSpace(int p) {
    return p == 0x20 || p == 0xa0 || p == 0x202f;
  }

  private static boolean isAsciiDigit(int p) {
    return p >= 0x30 && p <= 0x39;
  }

  private static boolean isAsciiLetter(int p) {
    return (p >= 0x41 && p <= 0x5a) || (p >= 0x61 && p <= 0x7a);
  }

  private static boolean sameOrPlural(String unit, String word) {
    return unit.equals(word) || unit.equals(word + "s") || unit.equals(word + "es");
  }

  private static String skeleton(String c) {
    String replaced = data().skeleton.get(c);
    return replaced != null ? replaced : c;
  }

  /** True when the words of a value, as a phone reads them, hold one of {@code words} (each a list of one or more words). */
  private static boolean holdsWord(List<String> units, List<String[]> words) {
    for (int i = 0; i < units.size(); i++) {
      String unit = units.get(i);
      String pair = i + 1 < units.size() ? unit + units.get(i + 1) : null;
      // A run of single characters reads as one word: "P I N", "O.T.P"
      StringBuilder run = new StringBuilder();
      if (unit.length() == 1 && (i == 0 || units.get(i - 1).length() != 1)) {
        for (int j = i; j < units.size() && units.get(j).length() == 1; j++) run.append(units.get(j));
      }
      for (String[] secret : words) {
        if (secret.length == 1) {
          String word = secret[0];
          if (sameOrPlural(unit, word) || (pair != null && sameOrPlural(pair, word)) || (run.length() >= 2 && sameOrPlural(run.toString(), word))) return true;
        } else if (i + secret.length <= units.size()) {
          boolean all = true;
          for (int k = 0; k < secret.length; k++) {
            if (!sameOrPlural(units.get(i + k), secret[k])) all = false;
          }
          if (all) return true;
        }
      }
    }
    return false;
  }

  private static final Pattern DOT_TWO_LETTERS = Pattern.compile("\\.[a-z]{2}");
  private static final Pattern LETTER_DOT_TWO = Pattern.compile("[a-z]\\.[a-z013457]{2}");

  /** The words of a value as a phone reads them: a word also ends where its case changes. */
  private static final class Units {
    final List<String> units = new ArrayList<>();
    String unit = "";
    int capitals;
    String lastCase = "none";

    void end() {
      if (!unit.isEmpty()) units.add(unit);
      unit = "";
      capitals = 0;
      lastCase = "none";
    }
  }

  /** A name: letters of one script with their marks, spaces between words, and the punctuation its kind allows. */
  private static boolean acceptName(String value, TextData.ValueShape shape) {
    int[] points = TextRules.codePoints(value);
    if (points.length < 1 || points.length > shape.maxCharacters) return false;
    TextData.ValueScript script = null;
    int letters = 0;
    int words = 1;
    // The runs of digits, for the limit on digits and the one year
    List<StringBuilder> runs = new ArrayList<>();
    // The letters since the last character that wasn't a letter or a mark: how many, and what they are read as
    int run = 0;
    StringBuilder runBase = new StringBuilder();
    int marks = 0;
    String previous = "start";
    // For the address shapes: one character per code point, marks left out
    StringBuilder plain = new StringBuilder();
    Units u = new Units();
    for (int i = 0; i < points.length; i++) {
      int point = points[i];
      String c = new String(Character.toChars(point));
      if (point == 0x20) {
        if (previous.equals("start") || previous.equals("space")) return false;
        words++;
        plain.append(' ');
        u.end();
        previous = "space";
      } else if (isAsciiDigit(point)) {
        if (previous.equals("digit")) runs.get(runs.size() - 1).append(c);
        else runs.add(new StringBuilder(c));
        plain.append(c);
        u.unit += skeleton(c);
        u.capitals = 0;
        u.lastCase = "none";
        previous = "digit";
      } else if (shape.punctuation.contains(c)) {
        // A sign between two letters or digits is read as the letter it is drawn as: "P!N", "passw()rd"
        int end = i;
        while (end < points.length && innerSign(points[end]) && shape.punctuation.contains(new String(Character.toChars(points[end])))) end++;
        if (end > i && (previous.equals("letter") || previous.equals("mark") || previous.equals("digit")) && end < points.length && isLetterOrDigit(points[end])) {
          for (int j = i; j < end; j++) {
            String sign = new String(Character.toChars(points[j]));
            String read = data().skeleton.get(sign);
            u.unit += read != null ? read : "";
            plain.append(sign);
          }
          u.capitals = 0;
          u.lastCase = "none";
          previous = "punctuation";
          i = end - 1;
        } else {
          // A full stop ends an abbreviation or stands inside a number: after one letter ("J."), after a listed
          // abbreviation ("Ltd."), or between two digits ("2.5")
          if (c.equals(".")) {
            boolean decimal = previous.equals("digit") && i + 1 < points.length && isAsciiDigit(points[i + 1]);
            boolean shortened = (previous.equals("letter") || previous.equals("mark")) && (run == 1 || data().valueAbbreviations.contains(runBase.toString()));
            if (!decimal && !shortened) return false;
          }
          plain.append(c);
          u.end();
          previous = "punctuation";
        }
      } else if (TextData.inRanges(point, data().valueMarks) || (script != null && TextData.inRanges(point, script.marks))) {
        // A mark stands on a letter, and a letter carries only a few
        if (!previous.equals("letter") && !previous.equals("mark")) return false;
        marks++;
        if (marks > data().valueMaxMarks) return false;
        previous = "mark";
      } else {
        TextData.ValueScript own = scriptOf(point);
        // Every letter of a value is of one script: a look-alike from another script has no place in it
        if (own == null || (script != null && own != script)) return false;
        script = own;
        letters++;
        marks = 0;
        String letterBase = valueLetterBase(point);
        String letterCase = point >= 0x41 && point <= 0x5a ? "upper" : point >= 0x61 && point <= 0x7a ? "lower" : "none";
        if (u.lastCase.equals("lower") && letterCase.equals("upper")) {
          // A capital after a small letter starts a word: "EnterPIN" is "Enter", "PIN"
          u.end();
        } else if (letterCase.equals("lower") && u.capitals >= 2) {
          // After a run of capitals, the last capital may end that word or start the next, so it stands alone
          String last = u.unit.substring(u.unit.length() - 1);
          u.unit = u.unit.substring(0, u.unit.length() - 1);
          u.end();
          u.units.add(last);
        }
        StringBuilder read = new StringBuilder();
        for (int k = 0; k < letterBase.length(); k++) read.append(skeleton(String.valueOf(letterBase.charAt(k))));
        u.unit += read.toString();
        u.capitals = letterCase.equals("upper") ? u.capitals + 1 : 0;
        u.lastCase = letterCase;
        plain.append(letterBase.equals(".") ? 'x' : letterBase.charAt(0));
        if (!previous.equals("letter") && !previous.equals("mark")) {
          run = 0;
          runBase.setLength(0);
        }
        run++;
        runBase.append(letterBase);
        previous = "letter";
      }
    }
    u.end();
    if (previous.equals("space") || letters < 1 || words > shape.maxWords) return false;
    // Digits: a few, or one year and nothing else
    StringBuilder allDigits = new StringBuilder();
    for (StringBuilder item : runs) allDigits.append(item);
    int digits = allDigits.length();
    boolean year = shape.year && runs.size() == 1 && digits == 4 && Integer.parseInt(runs.get(0).toString()) >= data().valueYears[0] && Integer.parseInt(runs.get(0).toString()) <= data().valueYears[1];
    if (digits > shape.maxDigits && !year) return false;
    // How a web address is written: "www." in any case; a "." with two letters straight after it; or a "." between a
    // letter and two characters that read as letters ("help.c0m", "help.1o")
    String written = plain.toString();
    if (written.contains("www.") || DOT_TWO_LETTERS.matcher(written).find() || LETTER_DOT_TWO.matcher(written).find()) return false;
    if (holdsWord(u.units, valueSecrets())) return false;
    // A name of several words may not tell the reader to do something, or how to reach somebody
    return !(shape.phrase && holdsWord(u.units, valuePhraseWords()));
  }

  private static boolean innerSign(int point) {
    return data().innerSigns.contains(new String(Character.toChars(point)));
  }

  private static boolean isLetterOrDigit(int point) {
    return isAsciiDigit(point) || scriptOf(point) != null;
  }

  private static boolean currencyWord(String word) {
    return data().currencyWords.contains(Js.asciiLower(word));
  }

  /** From this many digits on, a number could be a phone or account number (the same count the text rules use). */
  private static final int LONG_NUMBER_DIGITS = 7;

  /** Reads an amount from left to right. */
  private static final class AmountReader {
    final int[] points;
    int at;

    AmountReader(int[] points) {
      this.points = points;
    }

    int point(int index) {
      return index >= 0 && index < points.length ? points[index] : -1;
    }

    boolean sign() {
      int p = point(at);
      if (p >= 0 && data().currencySigns.contains(new String(Character.toChars(p)))) {
        at++;
        return true;
      }
      return false;
    }

    String word() {
      int end = at;
      while (isAsciiLetter(point(end))) end++;
      StringBuilder text = new StringBuilder();
      for (int i = at; i < end; i++) text.append((char) points[i]);
      at = end;
      return text.toString();
    }

    boolean space() {
      if (isValueSpace(point(at))) {
        at++;
        return true;
      }
      return false;
    }

    boolean three(int from) {
      return isAsciiDigit(point(from)) && isAsciiDigit(point(from + 1)) && isAsciiDigit(point(from + 2)) && !isAsciiDigit(point(from + 3));
    }
  }

  /**
   * An amount: a number, with a currency before it, after it or both. The number has no leading zero, at most nine
   * digits before its decimal mark, thousands in threes when it is grouped, and at most two digits after the mark.
   * Letters appear only as a currency word. Seven or more digits are an amount only next to a currency or with their
   * thousands grouped by commas.
   */
  private static boolean acceptAmount(String value) {
    int[] points = TextRules.codePoints(value);
    if (points.length < 1 || points.length > 24) return false;
    AmountReader r = new AmountReader(points);
    // Before the number: a sign, a currency word, or a prefix letter straight before the digits ("N5,000")
    boolean currency = false;
    if (r.sign()) {
      r.space();
      currency = true;
    } else if (isAsciiLetter(r.point(r.at))) {
      String text = r.word();
      boolean spacedBefore = r.space();
      if (!(currencyWord(text) || (!spacedBefore && data().currencyPrefixes.contains(Js.asciiLower(text))))) return false;
      currency = true;
    }
    // The number
    int digitsFrom = r.at;
    while (isAsciiDigit(r.point(r.at))) r.at++;
    int whole = r.at - digitsFrom;
    if (whole < 1) return false;
    int first = whole;
    if (r.point(digitsFrom) == 0x30 && first > 1) return false;
    int separator = r.point(r.at);
    boolean grouped = false;
    if (first <= 3 && r.point(digitsFrom) != 0x30 && (separator == 0x2c || separator == 0x2e || separator == 0x20 || separator == 0xa0 || separator == 0x202f)) {
      while (r.point(r.at) == separator && r.three(r.at + 1)) {
        r.at += 4;
        whole += 3;
        grouped = true;
      }
    }
    if (whole > 9) return false;
    // The decimal part: a mark that isn't the grouping separator, then one or two digits
    int mark = r.point(r.at);
    if ((mark == 0x2e || mark == 0x2c) && !(grouped && mark == separator) && isAsciiDigit(r.point(r.at + 1))) {
      int decimals = isAsciiDigit(r.point(r.at + 2)) ? 2 : 1;
      if (isAsciiDigit(r.point(r.at + 1 + decimals))) return false;
      r.at += 1 + decimals;
    }
    // After the number: nothing, or a currency with at most one space before it
    boolean spaced = r.space();
    if (r.sign()) {
      currency = true;
    } else if (isAsciiLetter(r.point(r.at))) {
      if (!currencyWord(r.word())) return false;
      currency = true;
    } else if (spaced) {
      return false;
    }
    if (r.at != points.length) return false;
    // A long number is an amount only when something says so: a currency next to it, or commas between its thousands
    return whole < LONG_NUMBER_DIGITS || currency || (grouped && separator == 0x2c);
  }

  /**
   * Whether an app may put a value it got from Clikgate at delivery into a signed text. Such values aren't signed, so
   * only narrow shapes are let through; for anything else the app uses the signed fallback text. {@code goal_progress}
   * is made by the app itself and is never accepted from outside. Everything here is decided by the tables of
   * data.json: nothing asks the platform about Unicode.
   */
  public static boolean acceptPlaceholderValue(String name, @Nullable String value) {
    if (value == null) return false;
    if (name.equals("reward_amount")) return acceptAmount(value);
    if (name.equals("first_name_of_referrer") || name.equals("campaign_name") || name.equals("partner_display_name")) {
      return acceptName(value, data().valueShapes.get(name));
    }
    return false;
  }

  /**
   * Whether an app may show a verified message at this moment: not before its start, by the app's own clock. A paired
   * test phone may be shown a Test message outside its window; a preview follows its window like any other.
   */
  public static boolean mayShowNow(Documents.MessageDocument document, Trust trust, long nowSeconds, boolean paired) {
    if ("test".equals(trust.mode) && paired && !document.isPreview()) return true;
    Long notBefore = document.getNotBefore();
    return notBefore == null || nowSeconds >= notBefore;
  }
}
