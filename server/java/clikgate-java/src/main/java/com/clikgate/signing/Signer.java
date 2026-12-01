package com.clikgate.signing;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * The signer: keys, rules and the one decision every request goes through, whichever way it arrived (the outgoing
 * connection, the signing route). Make it with {@link #create(SigningOptions)}.
 */
public final class Signer {
  /** The version of the signing core this port follows. */
  public static final String CORE_VERSION = "1.0.0";

  /** The warning every start in {@code automatic} mode carries. */
  public static final String AUTOMATIC_WARNING =
      "Clikgate signing is in automatic mode: every request from Clikgate is signed without being checked. That protects you from attacks on the network, not from misuse of a Clikgate account or of Clikgate itself.";

  private static final Pattern VAULT = Pattern.compile("^(gcp-kms|aws-kms|azure-kv)://");
  private static final Pattern REQUEST_KEY = Pattern.compile("cgrk_[a-z2-7]{52}");
  private static final Pattern ENV_SPLIT = Pattern.compile("[\\s,\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+");

  private final Map<SigningKeyRole, List<SigningKey>> slots;
  private final SigningRules rules;
  private final String keysFrom;
  private final String rulesName;
  private final SigningOptions options;
  private final @Nullable List<RouteChecks.AddressRange> allowedRanges;
  private final Set<String> revoked = ConcurrentHashMap.newKeySet();
  private final ArrayDeque<Long> recent = new ArrayDeque<>();

  private Signer(
      Map<SigningKeyRole, List<SigningKey>> slots,
      SigningRules rules,
      String keysFrom,
      String rulesName,
      SigningOptions options,
      @Nullable List<RouteChecks.AddressRange> allowedRanges) {
    this.slots = slots;
    this.rules = rules;
    this.keysFrom = keysFrom;
    this.rulesName = rulesName;
    this.options = options;
    this.allowedRanges = allowedRanges;
  }

  private SigningLogger logger() {
    return options.logger != null ? options.logger : SigningLogger.NONE;
  }

  private Function<String, @Nullable String> env() {
    return options.env != null ? options.env : System::getenv;
  }

  /** Seconds since 1970, from the clock the signer was given. */
  public long nowSeconds() {
    long millis = options.now != null ? options.now.getAsLong() : System.currentTimeMillis();
    return Math.floorDiv(millis, 1000L);
  }

  public SigningRules getRules() {
    return rules;
  }

  /** The request key of the signing route, or null when none is set. */
  public @Nullable String requestKey() {
    String key = options.requestKey != null ? options.requestKey : env().apply("CLIKGATE_SIGNING_REQUEST_KEY");
    return key == null || key.isEmpty() ? null : key;
  }

  int trustedProxies() {
    return options.trustedProxies != null ? options.trustedProxies : 0;
  }

  @Nullable List<RouteChecks.AddressRange> allowedRanges() {
    return allowedRanges;
  }

  /** Every key loaded, with its role. */
  public List<SigningPublicKey> publicKeys() {
    Set<String> seen = new LinkedHashSet<>();
    List<SigningPublicKey> out = new ArrayList<>();
    for (SigningKeyRole role : SigningKeyRole.values()) {
      for (SigningKey key : slots.get(role)) {
        if (seen.add(key.publicKey().getKeyId())) out.add(key.publicKey());
      }
    }
    return out;
  }

  /** The keys a document of this mode is signed with: every main key that isn't revoked, then the backup key if loaded. */
  public List<SigningKey> signingKeys(String mode) {
    if (mode.equals("test")) return new ArrayList<>(slots.get(SigningKeyRole.TEST));
    List<SigningKey> out = new ArrayList<>();
    List<SigningKey> candidates = new ArrayList<>(slots.get(SigningKeyRole.LIVE));
    candidates.addAll(slots.get(SigningKeyRole.BACKUP));
    for (SigningKey key : candidates) {
      if (revoked.contains(key.publicKey().getKeyId())) continue;
      boolean seen = false;
      for (SigningKey item : out) seen |= item.publicKey().getKeyId().equals(key.publicKey().getKeyId());
      if (!seen) out.add(key);
    }
    return out;
  }

  /**
   * Notes key IDs Clikgate says are revoked. Only this signer's own main keys are affected: it stops signing with them
   * and uses the backup key if it has one.
   */
  public void noteRevoked(List<String> keyIds) {
    for (String id : keyIds) {
      boolean mine = false;
      for (SigningKey key : slots.get(SigningKeyRole.LIVE)) mine |= key.publicKey().getKeyId().equals(id) && key.publicKey().getRole() == SigningKeyRole.LIVE;
      if (mine && revoked.add(id)) {
        boolean backup = !signingKeys("live").isEmpty();
        logger()
            .warn(
                "signing_key_revoked",
                backup
                    ? "Clikgate signing: key " + id + " is revoked; Live messages are now signed with the backup key"
                    : "Clikgate signing: key " + id + " is revoked and no other live key is loaded. Put the backup key in CLIKGATE_SIGNING_KEY (or signing.key) on this server");
      }
    }
  }

  /** Which keys are loaded (by key ID), where they came from and which rules apply. Never a key. */
  public SigningStatus status() {
    List<SigningStatus.Key> keys = new ArrayList<>();
    for (SigningKeyRole role : SigningKeyRole.values()) {
      for (SigningKey key : slots.get(role)) {
        SigningPublicKey p = key.publicKey();
        keys.add(new SigningStatus.Key(p.getKeyId(), p.getRole(), p.getAlgorithm().wire(), key.source(), revoked.contains(p.getKeyId())));
      }
    }
    return new SigningStatus(keys, keysFrom, rules.mode, rulesName, rules.source);
  }

  /**
   * The start-up line: signing is on, which keys (by key ID, never the key) and which rules. {@code transport} says how
   * requests arrive: {@code outgoing connection} or {@code signing route}; null leaves it out.
   */
  public String startupLine(@Nullable String transport) {
    String line =
        "Clikgate signing is on: "
            + part(SigningKeyRole.LIVE, "live")
            + ", "
            + part(SigningKeyRole.BACKUP, "backup")
            + ", "
            + part(SigningKeyRole.TEST, "test")
            + "; keys from "
            + keysFrom
            + "; rules "
            + rulesName
            + "; mode "
            + rules.mode;
    return transport == null ? line : line + "; " + transport;
  }

  private String part(SigningKeyRole role, String name) {
    List<SigningKey> keys = slots.get(role);
    if (keys.isEmpty()) return "no " + name + " key";
    List<String> out = new ArrayList<>();
    for (SigningKey key : keys) out.add(name + " key " + key.publicKey().getKeyId() + " (" + key.source() + ")");
    return String.join(", ", out);
  }

  /** Logs the start-up line once (and, in automatic mode, its warning). */
  public void announce(@Nullable String transport) {
    logger().info("signing_on", startupLine(transport));
    if (rules.mode.equals("automatic")) logger().warn("signing_automatic_mode", AUTOMATIC_WARNING);
  }

  private Map<String, @Nullable Object> info() {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("core", CORE_VERSION);
    out.put("sdk", options.sdk != null ? options.sdk : "clikgate-signing/" + CORE_VERSION);
    out.put("mode", rules.mode);
    out.put("rules", rules.source);
    return out;
  }

  private SigningResponse refused(String id, List<Reason> found) {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("protocol", 1L);
    out.put("id", id);
    out.put("status", "refused");
    List<Object> list = new ArrayList<>();
    for (int i = 0; i < found.size() && i < Reason.MAX_REASONS; i++) list.add(found.get(i).toMap());
    out.put("reasons", list);
    out.put("signer", info());
    return new SigningResponse(out);
  }

  private SigningResponse refused(String id, Reason reason) {
    return refused(id, Collections.singletonList(reason));
  }

  private void record(@Nullable SigningRequest request, SigningResponse response) {
    Map<String, @Nullable Object> body = response.toMap();
    List<String> codes = new ArrayList<>();
    List<String> kids = new ArrayList<>();
    if (response.getStatus().equals("refused")) {
      for (Object reason : Js.array(body.get("reasons"))) codes.add((String) Js.object(reason).get("code"));
    }
    if (response.getStatus().equals("signed")) {
      Set<String> seen = new LinkedHashSet<>();
      for (Object list : Js.array(body.get("signatures"))) {
        for (Object signature : Js.array(list)) seen.add((String) Js.object(signature).get("kid"));
      }
      kids.addAll(seen);
    }
    String publisher = "";
    if (request != null) {
      publisher = request.publisher.email != null ? request.publisher.email : "api_key:" + (request.publisher.apiKeyPrefix == null ? "" : request.publisher.apiKeyPrefix);
    }
    DecisionRecord record =
        new DecisionRecord(
            response.getId(),
            response.getStatus(),
            request == null ? "" : request.purpose,
            request == null ? "" : request.mode,
            request == null ? "" : request.organizationId,
            publisher,
            codes,
            kids,
            request == null ? 0 : request.documents.size());
    logger().debug("signing_decision", "Clikgate signing: request " + record.getRequestId() + " " + record.getStatus());
    if (options.onDecision != null) {
      try {
        options.onDecision.accept(record);
      } catch (RuntimeException e) {
        logger().error("signing_on_decision_failed", "Clikgate signing: the onDecision callback threw");
      }
    }
  }

  private boolean publisherAllowed(SigningRequest request) {
    List<String> emailDomains = rules.emailDomains;
    List<String> roles = rules.roles;
    SigningRequest.Person publisher = request.publisher;
    if (publisher.type.equals("api_key")) return roles == null || roles.contains("api_key");
    if (roles != null && !roles.contains(publisher.role == null ? "" : publisher.role)) return false;
    if (emailDomains != null) {
      String email = (publisher.email == null ? "" : publisher.email).toLowerCase(java.util.Locale.ROOT);
      return emailDomains.contains(email.substring(email.lastIndexOf('@') + 1));
    }
    return true;
  }

  private synchronized boolean withinLimit(long nowSeconds) {
    int limit = rules.requestsPerHour;
    if (limit == 0) return true;
    while (!recent.isEmpty() && recent.peekFirst() <= nowSeconds - 3600) recent.pollFirst();
    if (recent.size() >= limit) return false;
    recent.addLast(nowSeconds);
    return true;
  }

  private static Reason problem(Documents.Problem problem, int index) {
    Reason.Where where = new Reason.Where(index, problem.getPath(), null);
    if (problem.getCode().equals("not_canonical")) return Reason.notCanonical(where);
    if (problem.getCode().equals("unsupported_document")) return Reason.unsupportedDocument(where);
    return Reason.invalidDocument(where);
  }

  /**
   * Decides one signing request (parsed JSON): checks it, applies the rules and, in approval mode, the approval; then
   * signs every document with every key for its mode, or says why not. Never throws for anything in the request;
   * throws {@link SigningUnavailableException} only when a key couldn't sign.
   */
  public SigningResponse handle(@Nullable Object value) {
    SigningRequest.Read read = SigningRequest.read(value);
    if (read.request == null) {
      SigningResponse response = refused(read.id, read.reason == null ? Reason.invalidRequest() : read.reason);
      record(null, response);
      return response;
    }
    SigningResponse response = decide(read.request);
    record(read.request, response);
    return response;
  }

  private SigningResponse decide(SigningRequest request) {
    long now = nowSeconds();
    boolean enforce = !rules.mode.equals("automatic");
    if (request.expiresAt < now) return refused(request.id, Reason.requestExpired());
    if (rules.organization != null && !request.organizationId.equals(rules.organization)) return refused(request.id, Reason.organizationMismatch(Reason.Where.NONE));
    if (enforce && !request.purpose.equals("setup_check") && !publisherAllowed(request)) return refused(request.id, Reason.publisherNotAllowed());
    if (!withinLimit(now)) return refused(request.id, Reason.rateLimited());

    List<Reason> found = new ArrayList<>();
    String purpose = request.purpose.equals("setup_check") ? "setup-check" : "inapp-message";
    if (request.purpose.equals("setup_check")) {
      if (request.documents.size() != 1) return refused(request.id, Reason.invalidRequest());
      Documents.Read<Documents.SetupCheck> check = Documents.readSetupCheck(request.documents.get(0));
      if (!check.isOk()) found.add(problem(check.getProblem(), 0));
      else if (!check.getDocument().getOrg().equals(request.organizationId)) found.add(Reason.organizationMismatch(Reason.Where.of(0, "/org")));
      else if (!check.getDocument().getMode().equals(request.mode)) found.add(Reason.modeMismatch(Reason.Where.of(0, "/mode")));
    } else {
      for (int index = 0; index < request.documents.size(); index++) {
        String text = request.documents.get(index);
        Documents.Read<Documents.MessageDocument> document = Documents.readMessage(text);
        if (!document.isOk()) {
          // A setup check where a message belongs is a request that doesn't hold together
          found.add("setup_check".equals(Documents.documentType(text)) ? Reason.invalidDocument(Reason.Where.of(index, "/type")) : problem(document.getProblem(), index));
          continue;
        }
        Documents.MessageDocument d = document.getDocument();
        Long notAfter = d.getNotAfter();
        if (!d.getOrg().equals(request.organizationId)) found.add(Reason.organizationMismatch(Reason.Where.of(index, "/org")));
        else if (!d.getMode().equals(request.mode)) found.add(Reason.modeMismatch(Reason.Where.of(index, "/mode")));
        else if (d.isPreview() != request.purpose.equals("preview")) found.add(Reason.invalidDocument(Reason.Where.of(index, "/preview")));
        else if (notAfter != null && notAfter <= now) found.add(Reason.alreadyEnded(Reason.Where.of(index, "/not_after")));
        else found.addAll(MessageChecks.check(d, rules, index, enforce));
      }
    }
    if (!found.isEmpty()) return refused(request.id, found);

    List<SigningKey> keys = signingKeys(request.mode);
    if (keys.isEmpty()) {
      boolean wasRevoked = false;
      if (request.mode.equals("live")) {
        for (SigningKey key : slots.get(SigningKeyRole.LIVE)) wasRevoked |= revoked.contains(key.publicKey().getKeyId());
      }
      return refused(request.id, wasRevoked ? Reason.signingKeyRevoked() : Reason.noKeyForMode(request.mode));
    }

    if (rules.mode.equals("approval") && !request.purpose.equals("setup_check") && (request.mode.equals("live") || rules.approvalTestMessages)) {
      Approval.Outcome outcome;
      try {
        Approval.Context context =
            new Approval.Context(
                request,
                Documents.documentsDigest(request.documents),
                keys,
                now,
                rules,
                options.approve,
                env(),
                fetch(),
                (code, message) -> logger().warn(code, "Clikgate signing: " + message));
        outcome = Approval.step(context);
      } catch (Exception e) {
        // The key couldn't sign the approval state token: the request is offered again
        throw unavailable(request, e);
      }
      if (outcome.outcome.equals("refused")) return refused(request.id, Reason.refusedByApprover());
      if (outcome.outcome.equals("timed_out")) return refused(request.id, Reason.approvalTimedOut());
      if (outcome.outcome.equals("held")) {
        Map<String, @Nullable Object> out = new LinkedHashMap<>();
        out.put("protocol", 1L);
        out.put("id", request.id);
        out.put("status", "held");
        Map<String, @Nullable Object> hold = new LinkedHashMap<>();
        hold.put("code", "waiting_for_approval");
        hold.put("message", "Waiting for approval in your organisation's system");
        hold.put("retry_after", (long) outcome.retryAfter);
        out.put("hold", hold);
        out.put("signer_state", outcome.state);
        out.put("signer", info());
        return new SigningResponse(out);
      }
    }

    List<Object> signatures = new ArrayList<>();
    try {
      for (String text : request.documents) {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        List<Object> forDocument = new ArrayList<>();
        for (SigningKey key : keys) forDocument.add(Signatures.sign(key, purpose, bytes).toMap());
        signatures.add(forDocument);
      }
    } catch (Exception e) {
      throw unavailable(request, e);
    }
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("protocol", 1L);
    out.put("id", request.id);
    out.put("status", "signed");
    out.put("signatures", signatures);
    out.put("signer", info());
    return new SigningResponse(out);
  }

  private SigningUnavailableException unavailable(SigningRequest request, Exception e) {
    // The key (a vault, usually) couldn't sign. That is not a refusal: the request stays open and is tried again
    String why = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
    logger().error("signing_failed", "Clikgate signing: request " + request.id + " could not be signed: " + why);
    return new SigningUnavailableException(why);
  }

  HttpFetch fetch() {
    return options.fetch != null ? options.fetch : TransportFetch.DEFAULT;
  }

  /** A revocation notice: the canonical text, its signature by the backup key, and the revoked key's ID. */
  public static final class Revocation {
    private final String signed;
    private final List<DocumentSignature> signatures;
    private final String revokedKid;
    volatile boolean sent;

    Revocation(String signed, List<DocumentSignature> signatures, String revokedKid) {
      this.signed = signed;
      this.signatures = Collections.unmodifiableList(signatures);
      this.revokedKid = revokedKid;
    }

    public String getSigned() {
      return signed;
    }

    public List<DocumentSignature> getSignatures() {
      return signatures;
    }

    public String getRevokedKid() {
      return revokedKid;
    }

    /** True once Clikgate has the notice (the client sends it); otherwise send {@link #toMap()} yourself. */
    public boolean isSent() {
      return sent;
    }

    /** {@code {"signed", "signatures"}}: what goes to Clikgate. */
    public Map<String, @Nullable Object> toMap() {
      Map<String, @Nullable Object> out = new LinkedHashMap<>();
      out.put("signed", signed);
      List<Object> list = new ArrayList<>();
      for (DocumentSignature s : signatures) list.add(s.toMap());
      out.put("signatures", list);
      return out;
    }
  }

  /**
   * Revokes the main key: makes a revocation notice for it, signed with the backup key, and from then on signs Live
   * messages with the backup key in this process. The notice must reach Clikgate, and the other servers need the backup
   * key in their {@code key} slot. This can't be undone.
   *
   * @param organization your organisation ID, or null to use the settings file's {@code organization}
   */
  public Revocation revoke(SigningKeyRole which, @Nullable String organization) {
    if (which != SigningKeyRole.LIVE) throw new SigningConfigurationException("signing_key_invalid", "Only the main key can be revoked: revoke(SigningKeyRole.LIVE)");
    String org = organization != null ? organization : rules.organization;
    if (org == null) throw new SigningConfigurationException("signing_rules_invalid", "Give your organisation ID: revoke(SigningKeyRole.LIVE, \"org_…\"), or set \"organization\" in the signing settings");
    List<SigningKey> backups = slots.get(SigningKeyRole.BACKUP);
    if (backups.isEmpty()) throw new SigningConfigurationException("signing_no_keys", "Revoking needs the backup key: set CLIKGATE_SIGNING_BACKUP_KEY (or signing.backup_key) where you run this");
    SigningKey backup = backups.get(0);
    SigningKey target = null;
    for (SigningKey key : slots.get(SigningKeyRole.LIVE)) {
      if (key.publicKey().getRole() == SigningKeyRole.LIVE && !revoked.contains(key.publicKey().getKeyId())) {
        target = key;
        break;
      }
    }
    if (target == null) throw new SigningConfigurationException("signing_no_keys", "There is no main key loaded here to revoke");
    String signed = Documents.writeRevocation(org, target.publicKey().getKeyId(), nowSeconds());
    DocumentSignature signature;
    try {
      signature = Signatures.sign(backup, "revocation", signed.getBytes(StandardCharsets.UTF_8));
    } catch (Exception e) {
      throw new SigningUnavailableException("the backup key could not sign the revocation: " + e.getMessage());
    }
    revoked.add(target.publicKey().getKeyId());
    logger()
        .warn(
            "signing_key_revoked",
            "Clikgate signing: key "
                + target.publicKey().getKeyId()
                + " is revoked. Live messages are now signed with the backup key "
                + backup.publicKey().getKeyId()
                + ". On every signing server, put the backup key in CLIKGATE_SIGNING_KEY (or signing.key)");
    return new Revocation(signed, Collections.singletonList(signature), target.publicKey().getKeyId());
  }

  // MAKING ONE

  private static final class Loaded {
    final Map<SigningKeyRole, List<Object>> slots;
    final String keysFrom;
    final SigningRules rules;
    final String rulesName;

    Loaded(Map<SigningKeyRole, List<Object>> slots, String keysFrom, SigningRules rules, String rulesName) {
      this.slots = slots;
      this.keysFrom = keysFrom;
      this.rules = rules;
      this.rulesName = rulesName;
    }
  }

  private static List<Object> fromEnv(@Nullable String value) {
    List<Object> out = new ArrayList<>();
    if (value == null) return out;
    for (String item : ENV_SPLIT.split(value, -1)) {
      if (!item.isEmpty()) out.add(item);
    }
    return out;
  }

  private static Function<String, @Nullable String> env(SigningOptions options) {
    return options.env != null ? options.env : System::getenv;
  }

  @SuppressWarnings("unchecked")
  private static Object[] readRules(SigningOptions options) {
    Object given = options.rules;
    try {
      if (given instanceof SigningRules) {
        SigningRules rules = (SigningRules) given;
        return new Object[] {rules, rules.source.equals("built-in") ? "built-in" : "code"};
      }
      if (given instanceof Map) return new Object[] {SigningRules.fromMap((Map<String, ?>) given), "code"};
      String path = given instanceof String ? (String) given : env(options).apply("CLIKGATE_SIGNING_RULES");
      if (path == null || path.isEmpty()) return new Object[] {SigningRules.builtIn(), "built-in"};
      String text;
      try {
        text = options.readFile != null ? options.readFile.apply(path) : new String(Files.readAllBytes(Paths.get(path)), StandardCharsets.UTF_8);
      } catch (IOException | RuntimeException e) {
        throw new SigningConfigurationException("signing_rules_invalid", "The signing settings file can't be read: " + path);
      }
      return new Object[] {SigningRules.parse(text), path};
    } catch (SigningRules.RulesException e) {
      throw new SigningConfigurationException("signing_rules_invalid", e.getMessage());
    }
  }

  private static @Nullable Loaded load(SigningOptions options) {
    Object[] read = readRules(options);
    SigningRules rules = (SigningRules) read[0];
    Map<SigningKeyRole, List<Object>> slots = new EnumMap<>(SigningKeyRole.class);
    String keysFrom;
    if (options.key != null || options.backupKey != null || options.testKey != null) {
      slots.put(SigningKeyRole.LIVE, options.key == null ? new ArrayList<Object>() : new ArrayList<>(options.key));
      slots.put(SigningKeyRole.BACKUP, options.backupKey == null ? new ArrayList<Object>() : new ArrayList<>(options.backupKey));
      slots.put(SigningKeyRole.TEST, options.testKey == null ? new ArrayList<Object>() : new ArrayList<>(options.testKey));
      keysFrom = "code";
    } else if (rules.keys != null && rules.keys.get(SigningKeyRole.LIVE).size() + rules.keys.get(SigningKeyRole.BACKUP).size() + rules.keys.get(SigningKeyRole.TEST).size() > 0) {
      for (SigningKeyRole role : SigningKeyRole.values()) slots.put(role, new ArrayList<Object>(rules.keys.get(role)));
      keysFrom = "the settings file";
    } else {
      Function<String, @Nullable String> env = env(options);
      slots.put(SigningKeyRole.LIVE, fromEnv(env.apply("CLIKGATE_SIGNING_KEY")));
      slots.put(SigningKeyRole.BACKUP, fromEnv(env.apply("CLIKGATE_SIGNING_BACKUP_KEY")));
      slots.put(SigningKeyRole.TEST, fromEnv(env.apply("CLIKGATE_SIGNING_TEST_KEY")));
      keysFrom = "the environment";
    }
    if (slots.get(SigningKeyRole.LIVE).size() + slots.get(SigningKeyRole.BACKUP).size() + slots.get(SigningKeyRole.TEST).size() == 0) return null;
    return new Loaded(slots, keysFrom, rules, (String) read[1]);
  }

  private static String slotName(SigningKeyRole slot) {
    return slot == SigningKeyRole.LIVE ? "key" : slot == SigningKeyRole.BACKUP ? "backup_key" : "test_key";
  }

  private static List<SigningKeyRole> slotRoles(SigningKeyRole slot) {
    return slot == SigningKeyRole.LIVE ? java.util.Arrays.asList(SigningKeyRole.LIVE, SigningKeyRole.BACKUP) : Collections.singletonList(slot);
  }

  private static String roleList(SigningKeyRole slot, boolean prefixes) {
    List<String> out = new ArrayList<>();
    for (SigningKeyRole role : slotRoles(slot)) out.add(prefixes ? "cgsk_" + role.wire() + "_" : role.wire());
    return String.join(" or ", out);
  }

  /** A local key for a slot, or null for a key vault reference (resolved later). */
  private static @Nullable SigningKey localKey(Object input, SigningKeyRole slot) {
    if (input instanceof SigningKey) {
      SigningKey key = (SigningKey) input;
      if (!slotRoles(slot).contains(key.publicKey().getRole())) {
        throw new SigningConfigurationException("signing_key_wrong_slot", "signing." + slotName(slot) + " holds a " + key.publicKey().getRole().wire() + " key. It takes " + roleList(slot, false) + " keys");
      }
      return key;
    }
    String text = String.valueOf(input);
    if (VAULT.matcher(text).find()) return null;
    SigningSecretKey secret;
    try {
      secret = SigningKeys.parseSecretKey(TextRules.jsTrim(text));
    } catch (KeyException e) {
      // The key's own text never reaches the message
      throw new SigningConfigurationException("signing_key_invalid", "signing." + slotName(slot) + ": " + e.getMessage());
    }
    if (!slotRoles(slot).contains(secret.getRole())) {
      throw new SigningConfigurationException(
          "signing_key_wrong_slot", "signing." + slotName(slot) + " holds a " + secret.getRole().wire() + " key (cgsk_" + secret.getRole().wire() + "_). It takes " + roleList(slot, true) + " keys");
    }
    if (!SigningKeys.available(secret.getAlgorithm())) {
      throw new SigningConfigurationException(
          "signing_unavailable",
          secret.getAlgorithm() == KeyAlgorithm.ED25519 ? "signing." + slotName(slot) + ": " + Crypto.ED25519_MISSING : "signing." + slotName(slot) + ": this JVM has no ECDSA P-256 (SunEC) provider");
    }
    try {
      return SigningKeys.localSigningKey(secret);
    } catch (IllegalStateException e) {
      throw new SigningConfigurationException("signing_unavailable", "signing." + slotName(slot) + ": " + e.getMessage());
    }
  }

  private static @Nullable List<RouteChecks.AddressRange> ranges(SigningOptions options) {
    List<String> given;
    if (options.allowedIps != null) {
      given = options.allowedIps;
    } else {
      given = new ArrayList<>();
      for (Object item : fromEnv(env(options).apply("CLIKGATE_SIGNING_ALLOWED_IPS"))) given.add((String) item);
    }
    if (given.isEmpty()) return null;
    List<RouteChecks.AddressRange> out = new ArrayList<>();
    for (String item : given) {
      RouteChecks.AddressRange range = RouteChecks.readAddressRange(item);
      if (range == null) throw new SigningConfigurationException("signing_allowed_ips_invalid", "signing.allowed_ips: \"" + item + "\" isn't an address or a range such as 203.0.113.0/24");
      out.add(range);
    }
    return out;
  }

  private static void checkRequestKey(SigningOptions options) {
    String key = options.requestKey != null ? options.requestKey : env(options).apply("CLIKGATE_SIGNING_REQUEST_KEY");
    if (key != null && !key.isEmpty() && !REQUEST_KEY.matcher(key).matches()) {
      throw new SigningConfigurationException("signing_request_key_invalid", "signing.request_key must be the request key from Settings › Signing (it starts with cgrk_)");
    }
  }

  private static void approvalReady(SigningRules rules, SigningOptions options) {
    if (rules.mode.equals("approval") && options.approve == null && !rules.hasApprovalChannel()) {
      throw new SigningConfigurationException(
          "signing_approval_not_set_up",
          "Approval mode needs a way to ask your people: signing.approve in code, or \"approval.webhook\" or \"approval.links\" in the signing settings");
    }
  }

  /**
   * Checks everything about the signing set-up that can be checked without the network: key text and slots, the
   * settings file, the request key, the address list. Throws {@link SigningConfigurationException}. Returns false when
   * signing is off (no keys, or {@code enabled(false)}).
   */
  public static boolean check(SigningOptions options) {
    if (Boolean.FALSE.equals(options.enabled)) return false;
    Loaded loaded = load(options);
    if (loaded == null) return false;
    for (SigningKeyRole role : SigningKeyRole.values()) {
      for (Object input : loaded.slots.get(role)) localKey(input, role);
    }
    ranges(options);
    checkRequestKey(options);
    approvalReady(loaded.rules, options);
    return true;
  }

  /**
   * Makes the signer from the options, the settings file and the environment. Returns null when signing is off: no keys
   * anywhere, or {@code enabled(false)}. Throws {@link SigningConfigurationException} for a set-up that can't work.
   *
   * <p>Keys come from one place only, the first that has any: the options, the settings file's {@code keys}, the
   * environment ({@code CLIKGATE_SIGNING_KEY}, {@code CLIKGATE_SIGNING_BACKUP_KEY}, {@code CLIKGATE_SIGNING_TEST_KEY}).
   */
  public static @Nullable Signer create(SigningOptions given) {
    SigningOptions options = given.copy();
    if (Boolean.FALSE.equals(options.enabled)) return null;
    Loaded loaded = load(options);
    if (loaded == null) return null;
    List<RouteChecks.AddressRange> allowed = ranges(options);
    checkRequestKey(options);
    approvalReady(loaded.rules, options);
    Map<SigningKeyRole, List<SigningKey>> slots = new EnumMap<>(SigningKeyRole.class);
    VaultResolver resolver = null;
    for (SigningKeyRole role : SigningKeyRole.values()) {
      List<SigningKey> keys = new ArrayList<>();
      for (Object input : loaded.slots.get(role)) {
        SigningKey key = localKey(input, role);
        if (key == null) {
          if (resolver == null) resolver = options.vault != null ? options.vault : Vaults.resolver(options.fetch != null ? options.fetch : TransportFetch.DEFAULT, env(options), options.now, options.readFile);
          try {
            key = resolver.resolve(String.valueOf(input), role);
          } catch (SigningConfigurationException e) {
            throw e;
          } catch (Exception e) {
            throw new SigningConfigurationException("signing_vault_unavailable", "signing." + slotName(role) + ": the key vault key can't be used: " + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
          }
        }
        boolean seen = false;
        for (SigningKey item : keys) seen |= item.publicKey().getKeyId().equals(key.publicKey().getKeyId());
        if (seen) continue;
        List<SigningPublicKey> listed = loaded.rules.publicKeys;
        if (!listed.isEmpty()) {
          boolean known = false;
          for (SigningPublicKey item : listed) known |= item.getKeyId().equals(key.publicKey().getKeyId());
          if (!known) throw new SigningConfigurationException("signing_key_not_listed", "signing." + slotName(role) + ": key " + key.publicKey().getKeyId() + " isn't one of \"public_keys\" in the signing settings");
        }
        keys.add(key);
      }
      slots.put(role, Collections.unmodifiableList(keys));
    }
    return new Signer(slots, loaded.rules, loaded.keysFrom, loaded.rulesName, options, allowed);
  }
}
