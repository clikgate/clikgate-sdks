package com.clikgate.signing;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Collections;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiFunction;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.LongSupplier;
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
  /** The warning a start carries while any app page may be opened and none is listed. */
  public static final String OPEN_PATHS_WARNING =
      "Clikgate signing: your signing settings list no app pages, so a message may open any page of your app, with whatever its path holds. If a page of your app takes a value from its path (a recipient, an amount), list your pages under \"app.paths\" and set \"app.other_paths: refuse\".";

  /** The warning a start carries while a wildcard among the web domains may reach over a link domain nobody listed. */
  public static final String WILDCARD_WARNING =
      "Clikgate signing: \"web.domains\" allows every host under a domain, and \"web.link_domains\" lists none. If Clikgate serves links on a host of yours (go.example.com), list it under \"web.link_domains\": where such a link leads is decided when it is opened, and a web button on it would not be signed with its destination.";

  private final Map<SigningKeyRole, List<SigningKey>> slots;
  private final SigningRules rules;
  private final String keysFrom;
  private final String rulesName;
  private final @Nullable List<RouteChecks.AddressRange> allowedRanges;
  private final int trustedProxies;
  private final Set<String> revoked = ConcurrentHashMap.newKeySet();
  /** Request IDs counted against the hourly limit, with the second each was first seen, oldest first. */
  private final Map<String, Long> recent = new LinkedHashMap<>();
  /** The withdrawals counted in the last hour, kept apart from the requests. */
  private final Map<String, Long> recentWithdrawals = new LinkedHashMap<>();
  private final Approval.NotifiedMemory notified = new Approval.NotifiedMemory();
  /** When this process last said that a request waits for its link, by request and documents. */
  private final Map<String, Long> waitingForLink = new LinkedHashMap<>();

  // Only what deciding needs: never the options object, which may hold key text
  private final @Nullable SigningLogger logger;
  private final @Nullable LongSupplier now;
  private final String sdk;
  private final @Nullable ApprovalCallback approve;
  private final @Nullable Consumer<DecisionRecord> onDecision;
  private final @Nullable HttpFetch fetch;
  /** Reads secrets and addresses by name when they are needed; none is ever a field of this object. */
  private final transient Function<String, @Nullable String> secret;
  /** The request key is kept in a closure, never in a field that a debugger or a serialiser would show. */
  private final transient @Nullable BiFunction<byte[], @Nullable String, @Nullable String> checkRouteSignature;

  private Signer(
      Map<SigningKeyRole, List<SigningKey>> slots,
      SigningRules rules,
      String keysFrom,
      String rulesName,
      SigningOptions options,
      @Nullable List<RouteChecks.AddressRange> allowedRanges,
      @Nullable String requestKey,
      int trustedProxies) {
    this.slots = slots;
    this.rules = rules;
    this.keysFrom = keysFrom;
    this.rulesName = rulesName;
    this.allowedRanges = allowedRanges;
    this.trustedProxies = trustedProxies;
    this.logger = options.logger;
    this.now = options.now;
    this.sdk = options.sdk != null ? options.sdk : "clikgate-signing/" + CORE_VERSION;
    this.approve = options.approve;
    this.onDecision = options.onDecision;
    this.fetch = options.fetch;
    this.secret = env(options);
    this.checkRouteSignature = requestKey == null ? null : routeCheck(requestKey, this);
  }

  private static BiFunction<byte[], @Nullable String, @Nullable String> routeCheck(String requestKey, Signer signer) {
    return (body, header) -> RouteChecks.checkRequestSignature(body, header, requestKey, signer.nowSeconds());
  }

  private SigningLogger logger() {
    return logger != null ? logger : SigningLogger.NONE;
  }

  void log(String level, String code, String message) {
    if (level.equals("error")) logger().error(code, message);
    else if (level.equals("warn")) logger().warn(code, message);
    else if (level.equals("info")) logger().info(code, message);
    else logger().debug(code, message);
  }

  /** Seconds since 1970, from the clock the signer was given. */
  public long nowSeconds() {
    long millis = now != null ? now.getAsLong() : System.currentTimeMillis();
    return Math.floorDiv(millis, 1000L);
  }

  public SigningRules getRules() {
    return rules;
  }

  /** True when a request key is set, which turns the signing route on. */
  public boolean hasRequestKey() {
    return checkRouteSignature != null;
  }

  /**
   * Checks the {@code Clikgate-Signature} header of a request to the signing route against this signer's request key.
   * Null when it is good, else why not. The key itself never leaves the signer.
   */
  public @Nullable String routeSignatureProblem(byte[] body, @Nullable String header) {
    return checkRouteSignature == null ? "no_matching_signature" : checkRouteSignature.apply(body, header);
  }

  /** What a signer shows of itself: key IDs, the mode and the rules. Never a key. */
  @Override
  public String toString() {
    return "Signer(" + Json.stringify(status().toMap()) + ")";
  }

  /** The Unicode version and the version of the tables the text rules use: {@code 18.0.0-1}. */
  public static String tables() {
    return TextData.get().unicodeVersion + "-" + TextData.get().tableVersion;
  }

  int trustedProxies() {
    return trustedProxies;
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
    return new SigningStatus(keys, keysFrom, rules.mode, rulesName, rules.source, tables());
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

  /**
   * Logs the start-up line, and the warnings a set-up carries: automatic mode, and app pages left open. Called once per
   * process by whatever starts the signer, when the first way for requests to arrive starts.
   */
  public void announce(@Nullable String transport) {
    logger().info("signing_on", startupLine(transport));
    if (rules.mode.equals("automatic")) logger().warn("signing_automatic_mode", AUTOMATIC_WARNING);
    if (rules.mode.equals("automatic")) return;
    if (rules.appPaths.isEmpty() && rules.otherPaths.equals("allow")) logger().warn("signing_app_paths_open", OPEN_PATHS_WARNING);
    boolean wildcard = false;
    for (Addresses.DomainPattern domain : rules.webDomains) wildcard |= domain.subdomains;
    if (rules.webLinkDomains.isEmpty() && wildcard) logger().warn("signing_wildcard_without_link_domains", WILDCARD_WARNING);
  }

  private Map<String, @Nullable Object> info() {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("core", CORE_VERSION);
    out.put("sdk", sdk);
    out.put("mode", rules.mode);
    out.put("rules", rules.source);
    out.put("tables", tables());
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
    // A log line carries internal IDs only: the publisher's email goes to onDecision, not to the log
    logger().debug("signing_decision", "Clikgate signing: request " + record.getRequestId() + " " + record.getStatus());
    if (onDecision != null) {
      try {
        onDecision.accept(record);
      } catch (RuntimeException e) {
        logger().error("signing_on_decision_failed", "Clikgate signing: the onDecision callback threw");
      }
    }
  }

  private boolean publisherAllowed(SigningRequest request) {
    List<String> emailDomains = rules.emailDomains;
    List<String> roles = rules.roles;
    SigningRequest.Person publisher = request.publisher;
    // As soon as either list is set, an API key publishes only when the roles list api_key
    if (publisher.type.equals("api_key")) return roles == null ? emailDomains == null : roles.contains("api_key");
    // The word api_key among the roles lets API keys in, never a user whose role is called so
    if (roles != null && ("api_key".equals(publisher.role) || !roles.contains(publisher.role == null ? "" : publisher.role))) return false;
    if (emailDomains != null) {
      // The part after the "@", with A to Z as a to z and nothing else changed
      String email = Js.asciiLower(publisher.email == null ? "" : publisher.email);
      return emailDomains.contains(email.substring(email.lastIndexOf('@') + 1));
    }
    return true;
  }

  /**
   * The hourly limit counts requests, not offers: a request that was counted, or that comes back with this signer's
   * own state token because it is waiting for approval, is never counted again. Withdrawals that would be signed
   * have a count of their own, beside the count of all requests.
   */
  private synchronized boolean withinLimit(SigningRequest request, String digest, long nowSeconds, boolean waiting, boolean withdrawal) {
    int limit = withdrawal ? rules.withdrawalsPerHour : rules.requestsPerHour;
    Map<String, Long> recent = withdrawal ? recentWithdrawals : this.recent;
    if (limit == 0) return true;
    java.util.Iterator<Map.Entry<String, Long>> oldest = recent.entrySet().iterator();
    while (oldest.hasNext() && oldest.next().getValue() <= nowSeconds - 3600) oldest.remove();
    // A request is counted by its ID together with its documents: the same ID with other documents is another request
    String key = request.id + ":" + digest;
    if (waiting || recent.containsKey(key)) return true;
    if (recent.size() >= limit) return false;
    recent.put(key, nowSeconds);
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
    return handle(value, null);
  }

  /**
   * Decides one signing request, for a caller that takes requests for {@code modes} only (the outgoing connection
   * passes what its API key covers): a request for another mode is refused with {@code mode_not_served}.
   */
  public SigningResponse handle(@Nullable Object value, @Nullable List<String> modes) {
    SigningRequest.Read read = SigningRequest.read(value);
    if (read.request == null) {
      SigningResponse response = refused(read.id, read.reason == null ? Reason.invalidRequest() : read.reason);
      record(null, response);
      return response;
    }
    SigningResponse response = decide(read.request, modes);
    record(read.request, response);
    return response;
  }

  /**
   * The checks of a {@code settings} request: the one document, its organisation, mode and end, then the ceilings of
   * the settings file, which hold in every mode, and the web domains where rules run.
   */
  private void checkSettings(SigningRequest request, long now, boolean enforce, List<Reason> found) {
    Documents.Read<Documents.SettingsDocument> read = Documents.readSettings(request.documents.get(0));
    if (!read.isOk()) {
      found.add(problem(read.getProblem(), 0));
      return;
    }
    Documents.SettingsDocument d = read.getDocument();
    if (!d.getOrg().equals(request.organizationId)) {
      found.add(Reason.organizationMismatch(Reason.Where.of(0, "/org")));
    } else if (!d.getMode().equals(request.mode)) {
      found.add(Reason.modeMismatch(Reason.Where.of(0, "/mode")));
    } else if (d.getNotAfter() <= now) {
      found.add(Reason.alreadyEnded(Reason.Where.of(0, "/not_after")));
    } else if (enforce && d.getNotAfter() - now > rules.maxDays * 86_400L + Documents.CLOCK_SECONDS) {
      found.add(Reason.windowTooLong(Reason.Where.of(0, "/not_after"), rules.maxDays));
    } else {
      // The ceilings of the settings file hold in every mode, automatic included
      Documents.DeliveryLimits limits = d.getLimits();
      if (limits.getPerDay() > rules.maxPerDay) found.add(Reason.limitTooHigh(Reason.Where.of(0, "/settings/limits/per_day"), "per_day", rules.maxPerDay));
      if (limits.getPerWeek() > rules.maxPerWeek) found.add(Reason.limitTooHigh(Reason.Where.of(0, "/settings/limits/per_week"), "per_week", rules.maxPerWeek));
      if (limits.getOverlaysPerSession() > rules.maxOverlaysPerSession) {
        found.add(Reason.limitTooHigh(Reason.Where.of(0, "/settings/limits/overlays_per_session"), "overlays_per_session", rules.maxOverlaysPerSession));
      }
      if (!d.isQuietDefaults() && !rules.allowQuietDefaultsOff) found.add(Reason.quietDefaultsRequired(Reason.Where.of(0, "/settings/quiet/defaults")));
      // Where rules run and the file lists web domains, the signed list stays inside them
      List<String> hosts = d.getWebDomains();
      // Settings that name no domains allow every domain: not where the file lists the ones it allows
      if (enforce && !rules.webDomains.isEmpty() && hosts == null && found.size() < Reason.MAX_REASONS) found.add(Reason.anyDomainNotAllowed(Reason.Where.of(0, "/settings/web_domains")));
      if (enforce && !rules.webDomains.isEmpty() && hosts != null) {
        for (int i = 0; i < hosts.size() && found.size() < Reason.MAX_REASONS; i++) {
          if (!Addresses.domainAllowed(hosts.get(i), rules.webDomains)) found.add(Reason.domainNotAllowed(Reason.Where.of(0, "/settings/web_domains/" + i), hosts.get(i)));
        }
      }
    }
  }

  private SigningResponse decide(SigningRequest request, @Nullable List<String> modes) {
    long now = nowSeconds();
    boolean enforce = !rules.mode.equals("automatic");
    if (request.expiresAt < now) return refused(request.id, Reason.requestExpired());
    if (rules.organization != null && !request.organizationId.equals(rules.organization)) return refused(request.id, Reason.organizationMismatch(Reason.Where.NONE));
    if (modes != null && !modes.contains(request.mode)) return refused(request.id, Reason.modeNotServed(request.mode));
    if (enforce && !request.purpose.equals("setup_check") && !request.purpose.equals("withdraw") && !publisherAllowed(request)) return refused(request.id, Reason.publisherNotAllowed());
    List<SigningKey> keys = signingKeys(request.mode);
    String digest = Documents.documentsDigest(request.documents);
    boolean heldAlready = Approval.isHeldAlready(request, digest, keys);
    if (!withinLimit(request, digest, now, heldAlready, false)) return refused(request.id, Reason.rateLimited());
    Documents.@Nullable WithdrawalNotice withdrawn = null;

    List<Reason> found = new ArrayList<>();
    String purpose = request.purpose.equals("setup_check") ? "setup-check" : request.purpose.equals("settings") ? "inapp-settings" : request.purpose.equals("withdraw") ? "withdrawal" : "inapp-message";
    if (request.purpose.equals("setup_check")) {
      if (request.documents.size() != 1) return refused(request.id, Reason.invalidRequest());
      Documents.Read<Documents.SetupCheck> check = Documents.readSetupCheck(request.documents.get(0));
      if (!check.isOk()) found.add(problem(check.getProblem(), 0));
      else if (!check.getDocument().getOrg().equals(request.organizationId)) found.add(Reason.organizationMismatch(Reason.Where.of(0, "/org")));
      else if (!check.getDocument().getMode().equals(request.mode)) found.add(Reason.modeMismatch(Reason.Where.of(0, "/mode")));
    } else if (request.purpose.equals("settings")) {
      if (request.documents.size() != 1) return refused(request.id, Reason.invalidRequest());
      checkSettings(request, now, enforce, found);
    } else if (request.purpose.equals("withdraw")) {
      if (request.documents.size() != 1) return refused(request.id, Reason.invalidRequest());
      // No rule about content and no publisher stand in the way of taking a message away. What the request must
      // bring is looked at once the keys are known
      Documents.Read<Documents.WithdrawalNotice> notice = Documents.readWithdrawal(request.documents.get(0));
      if (!notice.isOk()) found.add(problem(notice.getProblem(), 0));
      else if (!notice.getDocument().getOrg().equals(request.organizationId)) found.add(Reason.organizationMismatch(Reason.Where.of(0, "/org")));
      else if (!notice.getDocument().getMode().equals(request.mode)) found.add(Reason.modeMismatch(Reason.Where.of(0, "/mode")));
      else withdrawn = notice.getDocument();
    } else {
      List<String> linkDomains = new ArrayList<>();
      Object given = request.info.get("link_domains");
      if (given instanceof List) {
        for (Object item : (List<?>) given) {
          if (item instanceof String) linkDomains.add((String) item);
        }
      }
      long maxSeconds = rules.maxDays * 86_400L + Documents.CLOCK_SECONDS;
      long maxStartSeconds = rules.maxStartDays * 86_400L + Documents.CLOCK_SECONDS;
      for (int index = 0; index < request.documents.size() && found.size() < Reason.MAX_REASONS; index++) {
        String text = request.documents.get(index);
        Documents.Read<Documents.MessageDocument> document = Documents.readMessage(text, true);
        if (!document.isOk()) {
          // A setup check where a message belongs is a request that doesn't hold together
          found.add("setup_check".equals(Documents.documentType(text)) ? Reason.invalidDocument(Reason.Where.of(index, "/type")) : problem(document.getProblem(), index));
          continue;
        }
        Documents.MessageDocument d = document.getDocument();
        Long notAfter = d.getNotAfter();
        Long notBefore = d.getNotBefore();
        // A published message is signed for a limited time, and not long before it starts; a preview has no window of
        // its own (the signer writes its end when it signs). Both limits leave room for clocks that differ
        boolean windowed = enforce && !d.isPreview();
        if (!d.getOrg().equals(request.organizationId)) found.add(Reason.organizationMismatch(Reason.Where.of(index, "/org")));
        else if (!d.getMode().equals(request.mode)) found.add(Reason.modeMismatch(Reason.Where.of(index, "/mode")));
        else if (d.isPreview() != request.purpose.equals("preview")) found.add(Reason.invalidDocument(Reason.Where.of(index, "/preview")));
        else if (notAfter != null && notAfter <= now) found.add(Reason.alreadyEnded(Reason.Where.of(index, "/not_after")));
        // A signature is good for a limited time: a message with no end, or a longer one, is asked for again
        else if (windowed && (notAfter == null || notAfter - Math.max(now, notBefore == null ? now : notBefore) > maxSeconds)) {
          found.add(Reason.windowTooLong(Reason.Where.of(index, "/not_after"), rules.maxDays));
        }
        // And it is not signed long before it starts: the rules that count are the ones in force near that time
        else if (windowed && notBefore != null && notBefore - now > maxStartSeconds) {
          found.add(Reason.startTooFar(Reason.Where.of(index, "/not_before"), rules.maxStartDays));
        } else found.addAll(MessageChecks.check(d, rules, index, enforce, linkDomains));
      }
    }
    if (!found.isEmpty()) return refused(request.id, found);

    if (keys.isEmpty()) {
      boolean wasRevoked = false;
      if (request.mode.equals("live")) {
        for (SigningKey key : slots.get(SigningKeyRole.LIVE)) wasRevoked |= revoked.contains(key.publicKey().getKeyId());
      }
      return refused(request.id, wasRevoked ? Reason.signingKeyRevoked() : Reason.noKeyForMode(request.mode));
    }

    if (request.purpose.equals("withdraw")) {
      // A notice is signed only for a message this signer signed, up to the version it signed: whoever sends the
      // requests can't take away a version that was never published, or the ones still to come. In every mode
      List<SigningPublicKey> own = new ArrayList<>();
      for (SigningKey key : keys) own.add(key.publicKey());
      if (withdrawn == null || !Approval.withdrawsWhatWasSigned(request, withdrawn, own)) return refused(request.id, Reason.withdrawalNotProven());
      // And only so many an hour
      if (!withinLimit(request, digest, now, heldAlready, true)) return refused(request.id, Reason.rateLimited());
    }

    // What waits for a person: Live messages and Live delivery settings; previews in a Live app unless the settings say
    // otherwise; Test messages and Test delivery settings only when the settings ask for it. A withdrawal waits only
    // where the settings ask for that
    boolean waits = request.mode.equals("test") ? rules.approvalTestMessages : !request.purpose.equals("preview") || rules.approvalLivePreviews;
    // A renewal of what this signer signed, with nothing changed but its end, was approved when it was first
    // signed: nobody is asked again, unless the settings want a person every time
    boolean renewal = false;
    if (rules.mode.equals("approval") && waits && rules.approvalRenewUnchanged) {
      List<SigningPublicKey> publicKeys = new ArrayList<>();
      for (SigningKey key : keys) publicKeys.add(key.publicKey());
      renewal = Approval.renewsWhatWasSigned(request, publicKeys, now);
    }
    if (renewal) {
      // The request's ID and nothing of its documents or of a key
      log("info", "signing_renewed_unchanged", "Clikgate signing: request " + request.id + " is a renewal of unchanged content and was signed without a second approval");
    }
    if (rules.mode.equals("approval") && !request.purpose.equals("setup_check") && (!request.purpose.equals("withdraw") || rules.approvalWithdrawals) && waits && !renewal) {
      Approval.Outcome outcome;
      try {
        Approval.Context context =
            new Approval.Context(
                request,
                digest,
                keys,
                now,
                rules,
                approve,
                secret,
                fetch(),
                (code, message) -> warnFor(request, digest, now, code, message),
                notified);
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

    // A preview is asked for without an end: the signer writes it, half an hour from now, and signs that text
    boolean preview = request.purpose.equals("preview");
    List<String> signedDocuments = request.documents;
    if (preview) {
      long previewEnd = nowSeconds() + Documents.PREVIEW_SECONDS;
      signedDocuments = new ArrayList<>();
      for (String text : request.documents) signedDocuments.add(Documents.previewWithEnd(text, previewEnd));
    }
    List<Object> signatures = new ArrayList<>();
    try {
      for (String text : signedDocuments) {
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
    if (preview) out.put("signed_documents", new ArrayList<Object>(signedDocuments));
    out.put("signer", info());
    return new SigningResponse(out);
  }

  /**
   * A warning of the approval step. That a request waits for its link is said once an hour for each request and its
   * documents, however often Clikgate offers it.
   */
  private void warnFor(SigningRequest request, String digest, long now, String code, String message) {
    if (code.equals("approval_links_limit")) {
      String key = request.id + ":" + digest;
      synchronized (waitingForLink) {
        Long told = waitingForLink.get(key);
        if (told != null && told > now - 3600) return;
        Approval.NotifiedMemory.forget(waitingForLink, now);
        waitingForLink.put(key, now);
      }
    }
    logger().warn(code, "Clikgate signing: " + message);
  }

  private SigningUnavailableException unavailable(SigningRequest request, Exception e) {
    // The key (a vault, usually) couldn't sign. That is not a refusal: the request stays open and is tried again
    String why = SigningRules.redact(e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
    logger().error("signing_failed", "Clikgate signing: request " + request.id + " could not be signed: " + why);
    return new SigningUnavailableException(why);
  }

  HttpFetch fetch() {
    return fetch != null ? fetch : TransportFetch.DEFAULT;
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

  /** The keys in one text: several may stand in it, separated by commas, spaces, tabs or line breaks, and nothing else. */
  public static List<String> splitKeyList(@Nullable String value) {
    List<String> out = new ArrayList<>();
    if (value == null) return out;
    StringBuilder item = new StringBuilder();
    for (int i = 0; i <= value.length(); i++) {
      char c = i < value.length() ? value.charAt(i) : ',';
      if (c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == ',') {
        if (item.length() > 0) out.add(item.toString());
        item.setLength(0);
      } else {
        item.append(c);
      }
    }
    return out;
  }

  private static List<Object> fromEnv(@Nullable String value) {
    return new ArrayList<Object>(splitKeyList(value));
  }

  /** A key option as given in code: texts may hold several keys; keys of one's own stand as they are. */
  private static List<Object> fromCode(@Nullable List<Object> given) {
    List<Object> out = new ArrayList<>();
    if (given == null) return out;
    for (Object item : given) {
      if (item instanceof String) out.addAll(splitKeyList((String) item));
      else if (item != null) out.add(item);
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
      SigningRules parsed;
      try {
        // The file's bytes, so that a file that isn't UTF-8 stops the load instead of being read with repairs
        if (options.readFile != null) parsed = SigningRules.parse(options.readFile.apply(path));
        else parsed = SigningRules.parse(Files.readAllBytes(Paths.get(path)));
      } catch (IOException | SigningRules.RulesException e) {
        if (e instanceof SigningRules.RulesException) throw (SigningRules.RulesException) e;
        throw new SigningConfigurationException("signing_rules_invalid", "The signing settings file can't be read: " + path);
      } catch (RuntimeException e) {
        throw new SigningConfigurationException("signing_rules_invalid", "The signing settings file can't be read: " + path);
      }
      // A path that was read is no secret: it is shown whole, with only a text in it that could be a key replaced
      return new Object[] {parsed, SigningRules.redactKeys(path)};
    } catch (SigningRules.RulesException e) {
      throw new SigningConfigurationException("signing_rules_invalid", e.getMessage());
    }
  }

  private static @Nullable Loaded load(SigningOptions options) {
    Object[] read = readRules(options);
    SigningRules rules = (SigningRules) read[0];
    Map<SigningKeyRole, List<Object>> slots = new EnumMap<>(SigningKeyRole.class);
    String keysFrom;
    // First match wins, and sources are never mixed: keys in code, then the settings file's, then the environment's
    List<Object> live = fromCode(options.key);
    List<Object> backupKeys = fromCode(options.backupKey);
    List<Object> test = fromCode(options.testKey);
    if (live.size() + backupKeys.size() + test.size() > 0) {
      slots.put(SigningKeyRole.LIVE, live);
      slots.put(SigningKeyRole.BACKUP, backupKeys);
      slots.put(SigningKeyRole.TEST, test);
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
      secret = SigningKeys.parseSecretKey(text);
    } catch (KeyException e) {
      // The key's own text never reaches the message
      throw new SigningConfigurationException("signing_key_invalid", "signing." + slotName(slot) + ": " + e.getMessage());
    }
    if (!slotRoles(slot).contains(secret.getRole())) {
      throw new SigningConfigurationException(
          "signing_key_wrong_slot", "signing." + slotName(slot) + " holds a " + secret.getRole().wire() + " key. It takes " + roleList(slot, false) + " keys");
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

  private static @Nullable String readRequestKey(SigningOptions options) {
    String key = options.requestKey != null ? options.requestKey : env(options).apply("CLIKGATE_SIGNING_REQUEST_KEY");
    if (key == null || key.isEmpty()) return null;
    if (!REQUEST_KEY.matcher(key).matches()) {
      throw new SigningConfigurationException("signing_request_key_invalid", "signing.request_key must be the request key from Settings › Signing (it starts with \"cgrk\" and an underscore)");
    }
    return key;
  }

  /** How many proxies of the organisation's own stand in front of the route: the option, else {@code CLIKGATE_SIGNING_TRUSTED_PROXIES}. */
  private static int readTrustedProxies(SigningOptions options) {
    if (options.trustedProxies != null) {
      int given = options.trustedProxies;
      return given >= 0 && given <= 9 ? given : 0;
    }
    String text = env(options).apply("CLIKGATE_SIGNING_TRUSTED_PROXIES");
    return text != null && text.length() == 1 && text.charAt(0) >= '0' && text.charAt(0) <= '9' ? text.charAt(0) - '0' : 0;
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
    readRequestKey(options);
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
    String requestKey = readRequestKey(options);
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
          // A listed key is listed with its role: a key listed as a test key can't be loaded as a live one
          for (SigningPublicKey item : listed) known |= item.getKeyId().equals(key.publicKey().getKeyId()) && item.getRole() == key.publicKey().getRole();
          if (!known) {
            throw new SigningConfigurationException(
                "signing_key_not_listed", "signing." + slotName(role) + ": key " + key.publicKey().getKeyId() + " isn't one of \"public_keys\" in the signing settings as a " + key.publicKey().getRole().wire() + " key");
          }
        }
        keys.add(key);
      }
      slots.put(role, Collections.unmodifiableList(keys));
    }
    return new Signer(slots, loaded.rules, loaded.keysFrom, loaded.rulesName, options, allowed, requestKey, readTrustedProxies(options));
  }
}
