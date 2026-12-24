package com.clikgate.signing;

import java.io.UnsupportedEncodingException;
import java.net.URLEncoder;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import org.jspecify.annotations.Nullable;

/**
 * Approval: in approval mode a request waits until a person in the organisation's own system says yes. The signer
 * keeps nothing between requests: what it must remember travels in tokens that it signs with its own key, which
 * Clikgate stores and sends back but can't make or change.
 */
final class Approval {
  private static final int LINK_HOURS = 168;

  private Approval() {}

  /** {@code <base64url of canonical JSON>.<key ID>.<signature>}, signed for the purpose {@code approval}. */
  static String makeToken(SigningKey key, Map<String, @Nullable Object> payload) throws Exception {
    byte[] text = CanonicalJson.bytes(payload);
    DocumentSignature signature = Signatures.sign(key, "approval", text);
    return Bytes.base64UrlEncode(text) + "." + signature.getKid() + "." + signature.getSig();
  }

  /** The payload of a token, only when one of {@code keys} signed it for the purpose {@code approval}. Never throws. */
  static @Nullable Map<String, @Nullable Object> readToken(String token, List<SigningPublicKey> keys) {
    Signed signed = readSignedToken(token, keys);
    return signed == null ? null : signed.payload;
  }

  /** A token's payload and the key that signed it. */
  static final class Signed {
    final Map<String, @Nullable Object> payload;
    final String keyId;

    Signed(Map<String, @Nullable Object> payload, String keyId) {
      this.payload = payload;
      this.keyId = keyId;
    }
  }

  /** The payload of a token and the key that signed it, only when one of {@code keys} did, for the purpose {@code approval}. Never throws. */
  static @Nullable Signed readSignedToken(String token, List<SigningPublicKey> keys) {
    String[] parts = token.split("\\.", -1);
    if (parts.length != 3) return null;
    byte[] bytes = Bytes.base64UrlDecode(parts[0]);
    SigningPublicKey key = null;
    for (SigningPublicKey item : keys) {
      if (item.getKeyId().equals(parts[1])) {
        key = item;
        break;
      }
    }
    if (bytes == null || key == null) return null;
    if (!Signatures.verify(key, "approval", bytes, new DocumentSignature(parts[1], parts[2]))) return null;
    try {
      String text = Bytes.utf8Decode(bytes);
      Object value = CanonicalJson.read(text == null ? "" : text);
      return Js.isObject(value) && Js.same(Js.object(value).get("v"), 1L) ? new Signed(Js.object(value), key.getKeyId()) : null;
    } catch (CanonicalException e) {
      return null;
    }
  }

  /** The header an approval webhook can check: {@code t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>." + body)>}. */
  static String webhookSignature(String body, String secret, long timestamp) {
    return "t=" + timestamp + ",v1=" + Bytes.hexEncode(Bytes.hmacSha256(Bytes.utf8(secret), Bytes.utf8(timestamp + "." + body)));
  }

  /** What the signer remembers inside one process: which requests it already sent a link for, and when. */
  static final class NotifiedMemory {
    private static final int MAX_NOTIFIED = 10_000;
    private final Map<String, Long> sent = new LinkedHashMap<>();

    synchronized boolean has(String key) {
      return sent.containsKey(key);
    }

    synchronized void add(String key, long nowSeconds) {
      forget(sent, nowSeconds);
      sent.put(key, nowSeconds);
    }

    /** Makes room in a full memory: what is older than an hour goes first, then the oldest. The last hour is kept. */
    static void forget(Map<String, Long> memory, long nowSeconds) {
      if (memory.size() < MAX_NOTIFIED) return;
      memory.values().removeIf(at -> at <= nowSeconds - 3600);
      java.util.Iterator<String> oldest = memory.keySet().iterator();
      while (memory.size() >= MAX_NOTIFIED && oldest.hasNext()) {
        oldest.next();
        oldest.remove();
      }
    }

    /** How many links this process sent in the hour before {@code nowSeconds}. */
    synchronized int sentInTheLastHour(long nowSeconds) {
      int count = 0;
      for (long at : sent.values()) {
        if (at > nowSeconds - 3600) count++;
      }
      return count;
    }
  }

  /** The longest an approval tool may take to answer, and the most it may answer with. */
  private static final Duration WEBHOOK_TIMEOUT = Duration.ofSeconds(10);
  private static final long WEBHOOK_MAX_BYTES = 65_536;

  /** A call with a deadline for the whole call and a limit on the answer; an answer over the limit is an error. */
  static HttpFetch.Response bounded(HttpFetch fetch, String method, String url, Map<String, String> headers, byte @Nullable [] body, Duration timeout, long maxBytes) throws java.io.IOException {
    HttpFetch.Response response = fetch.fetch(method, url, headers, body, timeout);
    if (response.getBody().length > maxBytes) throw new java.io.IOException("the answer is too large");
    return response;
  }

  /** What the step needs. */
  static final class Context {
    SigningRequest request;
    String digest;
    List<SigningKey> keys;
    long nowSeconds;
    int timeoutHours;
    @Nullable ApprovalCallback callback;
    SigningRules rules;
    /** Reads a secret or an address from the environment, by the name the settings give. */
    Function<String, @Nullable String> env;
    HttpFetch fetch;
    Warn warn;
    @Nullable NotifiedMemory notified;

    Context(
        SigningRequest request,
        String digest,
        List<SigningKey> keys,
        long nowSeconds,
        SigningRules rules,
        @Nullable ApprovalCallback callback,
        Function<String, @Nullable String> env,
        HttpFetch fetch,
        Warn warn,
        @Nullable NotifiedMemory notified) {
      this.request = request;
      this.digest = digest;
      this.keys = keys;
      this.nowSeconds = nowSeconds;
      this.timeoutHours = rules.approvalTimeoutHours;
      this.rules = rules;
      this.callback = callback;
      this.env = env;
      this.fetch = fetch;
      this.warn = warn;
      this.notified = notified;
    }
  }

  interface Warn {
    void warn(String code, String message);
  }

  /** The outcome of one pass: approved, refused, timed out, or held with the state to carry. */
  static final class Outcome {
    final String outcome;
    final @Nullable String state;
    final int retryAfter;

    Outcome(String outcome, @Nullable String state, int retryAfter) {
      this.outcome = outcome;
      this.state = state;
      this.retryAfter = retryAfter;
    }
  }

  private static ApprovalAnswer askWebhook(Context context) {
    String secretEnv = context.rules.webhookSecretEnv;
    String secret = secretEnv == null ? null : context.env.apply(secretEnv);
    if (secret == null || secret.isEmpty()) {
      context.warn.warn("approval_webhook_secret_missing", "the approval webhook's secret (" + secretEnv + ") isn't set: nothing can be approved");
      return ApprovalAnswer.pending();
    }
    Map<String, @Nullable Object> payload = new LinkedHashMap<>();
    payload.put("type", "clikgate.signing.approval_request");
    payload.put("request", new ApprovalView(context.request, context.digest).toMap(true));
    String body = Json.stringify(payload);
    try {
      Map<String, String> headers = new LinkedHashMap<>();
      headers.put("Content-Type", "application/json");
      headers.put("Clikgate-Signing-Signature", webhookSignature(body, secret, context.nowSeconds));
      HttpFetch.Response response = bounded(context.fetch, "POST", String.valueOf(context.rules.webhookUrl), headers, Bytes.utf8(body), WEBHOOK_TIMEOUT, WEBHOOK_MAX_BYTES);
      if (response.getStatus() != 200) {
        context.warn.warn("approval_webhook_failed", "the approval webhook answered " + response.getStatus());
        return ApprovalAnswer.pending();
      }
      return ApprovalAnswer.of(Json.parse(response.text()), context.digest, context.warn);
    } catch (Exception e) {
      context.warn.warn("approval_webhook_failed", "the approval webhook couldn't be reached or didn't answer JSON");
      return ApprovalAnswer.pending();
    }
  }

  static String encodeComponent(String text) {
    try {
      return URLEncoder.encode(text, "UTF-8").replace("+", "%20").replace("%21", "!").replace("%27", "'").replace("%28", "(").replace("%29", ")").replace("%7E", "~");
    } catch (UnsupportedEncodingException e) {
      throw new IllegalStateException(e);
    }
  }

  /** The address of the review page for a request: the organisation's own address with a signed link token. */
  static String reviewUrl(SigningRequest request, String digest, SigningKey key, long nowSeconds, String baseUrl) throws Exception {
    Map<String, @Nullable Object> payload = new LinkedHashMap<>();
    payload.put("v", 1L);
    payload.put("type", "approval_link");
    payload.put("request_id", request.id);
    payload.put("mode", request.mode);
    payload.put("documents_sha256", digest);
    payload.put("expires_at", nowSeconds + LINK_HOURS * 3600L);
    String token = makeToken(key, payload);
    return baseUrl + (baseUrl.contains("?") ? "&" : "?") + "token=" + encodeComponent(token);
  }

  /**
   * Text from Clikgate for a chat message: no control characters, no backtick, and none of the three characters a chat
   * tool reads as markup. It is then shown as code, not as a message.
   */
  static String chatText(String value) {
    StringBuilder cleaned = new StringBuilder();
    if (Bytes.isWellFormed(value)) {
      for (int i = 0; i < value.length(); ) {
        int c = value.codePointAt(i);
        i += Character.charCount(c);
        // No invisible character: the remove ranges of the folding table hold the marks that turn a line around
        if (c >= 0x80 && TextData.inRanges(c, TextData.get().foldRemove)) continue;
        if (c < 0x20 || c == 0x7f || c == '`') cleaned.append(' ');
        else cleaned.appendCodePoint(c);
      }
    }
    String clean = Js.firstCodePoints(cleaned.toString(), 120);
    // Nothing but spaces is shown as a dash
    if (clean.replace(" ", "").isEmpty()) return "`-`";
    return "`" + clean.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;") + "`";
  }

  private static boolean sendLinks(Context context) throws Exception {
    String url = reviewUrl(context.request, context.digest, context.keys.get(0), context.nowSeconds, String.valueOf(context.rules.linksBaseUrl));
    Object rawName = context.request.info.get("message_name");
    String name = rawName instanceof String ? (String) rawName : context.request.id;
    SigningRequest.Person publisher = context.request.publisher;
    String who = publisher.email != null ? publisher.email : "API key " + (publisher.apiKeyPrefix == null ? "" : publisher.apiKeyPrefix);
    try {
      String slackEnv = context.rules.linksSlackWebhookEnv;
      if (slackEnv != null) {
        String hook = context.env.apply(slackEnv);
        if (hook == null || hook.isEmpty()) {
          context.warn.warn("approval_notify_failed", slackEnv + " isn't set: the approval link can't be sent");
          return false;
        }
        if (!Addresses.readServiceAddress(hook).ok()) {
          context.warn.warn("approval_notify_failed", slackEnv + " isn't an https address: the approval link can't be sent");
          return false;
        }
        String text =
            context.request.purpose.equals("withdraw")
                ? "Taking an in-app message away is waiting for your approval before it is signed: " + chatText(name) + " (" + context.request.mode + "), ended in Clikgate by " + chatText(who) + ". Review it: " + url
                : context.request.purpose.equals("settings")
                ? "The delivery settings of your in-app messages (" + context.request.mode + ") are waiting for your approval before they are signed. They were changed in Clikgate by " + chatText(who) + ". Review them: " + url
                : "An in-app message is waiting for your approval before it is signed: " + chatText(name) + " (" + context.request.mode + "), published in Clikgate by " + chatText(who) + ". Review it: " + url;
        Map<String, @Nullable Object> payload = new LinkedHashMap<>();
        payload.put("text", text);
        HttpFetch.Response response = bounded(context.fetch, "POST", hook, json(), Json.bytes(payload), WEBHOOK_TIMEOUT, WEBHOOK_MAX_BYTES);
        if (response.getStatus() < 200 || response.getStatus() >= 300) throw new IllegalStateException(String.valueOf(response.getStatus()));
      }
      String notify = context.rules.linksNotifyWebhook;
      if (notify != null) {
        String secretEnv = context.rules.linksNotifySecretEnv;
        String secret = secretEnv == null ? null : context.env.apply(secretEnv);
        if (secret == null || secret.isEmpty()) {
          context.warn.warn("approval_notify_failed", "the notify webhook's secret (" + (secretEnv == null ? "" : secretEnv) + ") isn't set: the approval link can't be sent");
          return false;
        }
        Map<String, @Nullable Object> payload = new LinkedHashMap<>();
        payload.put("type", "clikgate.signing.approval_requested");
        payload.put("request", new ApprovalView(context.request, context.digest).toMap(false));
        payload.put("review_url", url);
        String body = Json.stringify(payload);
        Map<String, String> headers = json();
        headers.put("Clikgate-Signing-Signature", webhookSignature(body, secret, context.nowSeconds));
        HttpFetch.Response response = bounded(context.fetch, "POST", notify, headers, Bytes.utf8(body), WEBHOOK_TIMEOUT, WEBHOOK_MAX_BYTES);
        if (response.getStatus() < 200 || response.getStatus() >= 300) throw new IllegalStateException(String.valueOf(response.getStatus()));
      }
      return true;
    } catch (Exception e) {
      context.warn.warn("approval_notify_failed", "the approval link couldn't be sent; it will be tried again");
      return false;
    }
  }

  private static Map<String, String> json() {
    Map<String, String> headers = new LinkedHashMap<>();
    headers.put("Content-Type", "application/json");
    return headers;
  }

  /** A token counts only for this request, this mode and these exact documents. */
  private static boolean mine(@Nullable Map<String, @Nullable Object> token, String type, SigningRequest request, String digest) {
    return token != null
        && type.equals(token.get("type"))
        && request.id.equals(token.get("request_id"))
        && request.mode.equals(token.get("mode"))
        && digest.equals(token.get("documents_sha256"));
  }

  /**
   * True when a request is a renewal of what this signer signed: for every document, {@code renews} holds a signed
   * document that is the same but for its end, which hasn't passed, and a signature of it by one of {@code keys}, the
   * keys this request would be signed with. Only {@code publish} and {@code settings} requests renew. Never throws;
   * anything that doesn't hold is false, and the request then waits like any other.
   */
  static boolean renewsWhatWasSigned(SigningRequest request, List<SigningPublicKey> keys, long nowSeconds) {
    SigningRequest.Renews renews = request.renews;
    if (renews == null || (!request.purpose.equals("publish") && !request.purpose.equals("settings"))) return false;
    int count = request.documents.size();
    if (renews.documents.size() != count || renews.signatures.size() != count) return false;
    boolean settings = request.purpose.equals("settings");
    String purpose = settings ? "inapp-settings" : "inapp-message";
    for (int index = 0; index < count; index++) {
      String text = request.documents.get(index);
      String previous = renews.documents.get(index);
      // Both read as documents of the kind this request signs, so both are canonical; a preview has no end to renew
      Long end;
      Long endBefore;
      if (settings) {
        Documents.Read<Documents.SettingsDocument> now = Documents.readSettings(text);
        Documents.Read<Documents.SettingsDocument> before = Documents.readSettings(previous);
        if (!now.isOk() || !before.isOk()) return false;
        end = now.getDocument().getNotAfter();
        endBefore = before.getDocument().getNotAfter();
      } else {
        Documents.Read<Documents.MessageDocument> now = Documents.readMessage(text, true);
        Documents.Read<Documents.MessageDocument> before = Documents.readMessage(previous, false);
        if (!now.isOk() || !before.isOk()) return false;
        if (now.getDocument().isPreview() || before.getDocument().isPreview()) return false;
        end = now.getDocument().getNotAfter();
        endBefore = before.getDocument().getNotAfter();
      }
      if (end == null || endBefore == null) return false;
      // A signature that has run out renews nothing, and a renewal ends later than what it renews
      if (endBefore <= nowSeconds || end <= endBefore) return false;
      // The same bytes but for the end: nothing added, nothing left out, nothing changed
      String same;
      try {
        Object value = CanonicalJson.read(previous);
        if (!Js.isObject(value)) return false;
        Map<String, @Nullable Object> copy = new LinkedHashMap<>(Js.object(value));
        copy.put("not_after", end);
        same = CanonicalJson.write(copy);
      } catch (RuntimeException e) {
        return false;
      }
      if (!same.equals(text)) return false;
      // Signed by a key this request would be signed with, for the purpose it would be signed for
      byte[] bytes = Bytes.utf8(previous);
      boolean signed = false;
      for (DocumentSignature signature : renews.signatures.get(index)) {
        for (SigningPublicKey key : keys) {
          if (key.getKeyId().equals(signature.getKid()) && Signatures.verify(key, purpose, bytes, signature)) signed = true;
        }
      }
      if (!signed) return false;
    }
    return true;
  }

  /**
   * True when a withdrawal brings what shows that this signer signed the message it takes away: one signed message
   * document that is not a preview, for the notice's organisation, mode and message, of a version not below the one
   * the notice names, with a signature of it by one of {@code keys}, the keys this request would be signed with.
   * Its end plays no part: a message that ended long ago can still be taken away. Never throws.
   */
  static boolean withdrawsWhatWasSigned(SigningRequest request, Documents.WithdrawalNotice notice, List<SigningPublicKey> keys) {
    SigningRequest.Renews withdraws = request.withdraws;
    if (!request.purpose.equals("withdraw") || withdraws == null || withdraws.documents.size() != 1 || withdraws.signatures.size() != 1) return false;
    String text = withdraws.documents.get(0);
    Documents.Read<Documents.MessageDocument> read = Documents.readMessage(text, false);
    if (!read.isOk()) return false;
    Documents.MessageDocument d = read.getDocument();
    if (d.isPreview() || !d.getOrg().equals(notice.getOrg()) || !d.getMode().equals(notice.getMode()) || !d.getMessageId().equals(notice.getMessageId())) return false;
    // Only versions this signer signed: a notice never reaches past them, so a later version can always be published
    if (notice.getThroughVersion() > d.getVersion()) return false;
    byte[] bytes = Bytes.utf8(text);
    for (DocumentSignature signature : withdraws.signatures.get(0)) {
      for (SigningPublicKey key : keys) {
        if (key.getKeyId().equals(signature.getKid()) && Signatures.verify(key, "inapp-message", bytes, signature)) return true;
      }
    }
    return false;
  }

  /** True when a state token of this signer says this request, with these documents, is already on hold. */
  static boolean isHeldAlready(SigningRequest request, String digest, List<SigningKey> keys) {
    if (request.signerState == null) return false;
    List<SigningPublicKey> publicKeys = new ArrayList<>();
    for (SigningKey key : keys) publicKeys.add(key.publicKey());
    return mine(readToken(request.signerState, publicKeys), "approval_state", request, digest);
  }

  /** One pass of the approval step for a request that passed the rules. */
  static Outcome step(Context context) throws Exception {
    List<SigningPublicKey> publicKeys = new ArrayList<>();
    for (SigningKey key : context.keys) publicKeys.add(key.publicKey());
    long heldSince = context.nowSeconds;
    boolean notified = false;
    Map<String, @Nullable Object> earlier = context.request.signerState == null ? null : readToken(context.request.signerState, publicKeys);
    if (mine(earlier, "approval_state", context.request, context.digest) && Js.isNumber(earlier.get("held_since")) && Js.number(earlier.get("held_since")) <= context.nowSeconds) {
      heldSince = Js.whole(earlier.get("held_since"));
      notified = Boolean.TRUE.equals(earlier.get("notified"));
    }
    if (context.nowSeconds - heldSince > context.timeoutHours * 3600L) return new Outcome("timed_out", null, 0);

    // A decision made on the organisation's own review page, carried here by Clikgate
    for (String handed : context.request.approvals) {
      Map<String, @Nullable Object> token = readToken(handed, publicKeys);
      if (!mine(token, "approval", context.request, context.digest) || !Js.isNumber(token.get("expires_at")) || Js.number(token.get("expires_at")) < context.nowSeconds) continue;
      if ("approved".equals(token.get("decision"))) return new Outcome("approved", null, 0);
      if ("refused".equals(token.get("decision"))) return new Outcome("refused", null, 0);
    }

    int retryAfter = 30;
    if (context.callback != null) {
      ApprovalAnswer answer;
      try {
        answer = ApprovalAnswer.of(context.callback.decide(new ApprovalView(context.request, context.digest)), context.digest, context.warn);
      } catch (Exception e) {
        context.warn.warn("approval_callback_failed", "the approval callback threw: the request stays on hold");
        answer = ApprovalAnswer.pending();
      }
      if (!answer.getDecision().equals("pending")) return new Outcome(answer.getDecision(), null, 0);
    } else if (context.rules.webhookUrl != null) {
      ApprovalAnswer answer = askWebhook(context);
      if (!answer.getDecision().equals("pending")) return new Outcome(answer.getDecision(), null, 0);
    } else if (context.rules.linksBaseUrl != null) {
      // One link per request and content from this process, however often Clikgate offers the request
      String key = context.request.id + ":" + context.digest;
      if (!notified && context.notified != null && context.notified.has(key)) notified = true;
      if (!notified) {
        // Whoever controls Clikgate can make up requests without end. The approvers' channel gets only so many links
        // an hour; a request over that waits, and gets its link when there is room
        if (context.notified != null && context.notified.sentInTheLastHour(context.nowSeconds) >= context.rules.linksMaxPerHour) {
          context.warn.warn("approval_links_limit", "more than " + context.rules.linksMaxPerHour + " approval links in an hour: this request waits for its link (approval.links.max_per_hour)");
        } else {
          notified = sendLinks(context);
          if (notified && context.notified != null) context.notified.add(key, context.nowSeconds);
        }
      }
      // Clikgate offers the request again as soon as a decision is handed in; this is only the fallback
      retryAfter = notified ? 300 : 60;
    }
    Map<String, @Nullable Object> state = new LinkedHashMap<>();
    state.put("v", 1L);
    state.put("type", "approval_state");
    state.put("request_id", context.request.id);
    state.put("mode", context.request.mode);
    state.put("documents_sha256", context.digest);
    state.put("held_since", heldSince);
    state.put("notified", notified);
    return new Outcome("held", makeToken(context.keys.get(0), state), retryAfter);
  }

  /** A decision made on the review page, as a token for Clikgate to carry back to a signer. */
  static String decisionToken(SigningKey key, String requestId, String mode, String digest, String decision, String approver, long nowSeconds) throws Exception {
    // A name typed into a form: control characters have no place in it
    String name = ApprovalAnswer.approverName(Bytes.isWellFormed(approver) ? approver : "");
    Map<String, @Nullable Object> payload = new LinkedHashMap<>();
    payload.put("v", 1L);
    payload.put("type", "approval");
    payload.put("request_id", requestId);
    payload.put("mode", mode);
    payload.put("documents_sha256", digest);
    payload.put("decision", decision);
    payload.put("approver", name);
    payload.put("decided_at", nowSeconds);
    payload.put("expires_at", nowSeconds + 24 * 3600L);
    return makeToken(key, payload);
  }
}
