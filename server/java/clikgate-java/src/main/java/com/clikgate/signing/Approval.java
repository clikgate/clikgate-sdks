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
      return Js.isObject(value) && Js.same(Js.object(value).get("v"), 1L) ? Js.object(value) : null;
    } catch (CanonicalException e) {
      return null;
    }
  }

  /** The header an approval webhook can check: {@code t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>." + body)>}. */
  static String webhookSignature(String body, String secret, long timestamp) {
    return "t=" + timestamp + ",v1=" + Bytes.hexEncode(Bytes.hmacSha256(Bytes.utf8(secret), Bytes.utf8(timestamp + "." + body)));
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
    Function<String, @Nullable String> env;
    HttpFetch fetch;
    Warn warn;

    Context(
        SigningRequest request,
        String digest,
        List<SigningKey> keys,
        long nowSeconds,
        SigningRules rules,
        @Nullable ApprovalCallback callback,
        Function<String, @Nullable String> env,
        HttpFetch fetch,
        Warn warn) {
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
      HttpFetch.Response response = context.fetch.fetch("POST", String.valueOf(context.rules.webhookUrl), headers, Bytes.utf8(body), Duration.ofSeconds(10));
      if (response.getStatus() != 200) {
        context.warn.warn("approval_webhook_failed", "the approval webhook answered " + response.getStatus());
        return ApprovalAnswer.pending();
      }
      return ApprovalAnswer.of(Json.parse(response.text()));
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
    payload.put("documents_sha256", digest);
    payload.put("expires_at", nowSeconds + LINK_HOURS * 3600L);
    String token = makeToken(key, payload);
    return baseUrl + (baseUrl.contains("?") ? "&" : "?") + "token=" + encodeComponent(token);
  }

  private static boolean sendLinks(Context context) throws Exception {
    String url = reviewUrl(context.request, context.digest, context.keys.get(0), context.nowSeconds, String.valueOf(context.rules.linksBaseUrl));
    Object rawName = context.request.info.get("message_name");
    String name = rawName instanceof String ? (((String) rawName).length() > 120 ? ((String) rawName).substring(0, 120) : (String) rawName) : context.request.id;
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
        String text = "An in-app message is waiting for your approval before it is signed: \"" + name + "\" (" + context.request.mode + "), published in Clikgate by " + who + ". Review it: " + url;
        Map<String, @Nullable Object> payload = new LinkedHashMap<>();
        payload.put("text", text);
        HttpFetch.Response response = context.fetch.fetch("POST", hook, json(), Json.bytes(payload), Duration.ofSeconds(10));
        if (response.getStatus() < 200 || response.getStatus() >= 300) throw new IllegalStateException(String.valueOf(response.getStatus()));
      }
      String notify = context.rules.linksNotifyWebhook;
      if (notify != null) {
        Map<String, @Nullable Object> payload = new LinkedHashMap<>();
        payload.put("type", "clikgate.signing.approval_requested");
        payload.put("request", new ApprovalView(context.request, context.digest).toMap(false));
        payload.put("review_url", url);
        HttpFetch.Response response = context.fetch.fetch("POST", notify, json(), Json.bytes(payload), Duration.ofSeconds(10));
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

  private static boolean mine(@Nullable Map<String, @Nullable Object> token, String type, Context context) {
    return token != null && type.equals(token.get("type")) && context.request.id.equals(token.get("request_id")) && context.digest.equals(token.get("documents_sha256"));
  }

  /** One pass of the approval step for a request that passed the rules. */
  static Outcome step(Context context) throws Exception {
    List<SigningPublicKey> publicKeys = new ArrayList<>();
    for (SigningKey key : context.keys) publicKeys.add(key.publicKey());
    long heldSince = context.nowSeconds;
    boolean notified = false;
    Map<String, @Nullable Object> earlier = context.request.signerState == null ? null : readToken(context.request.signerState, publicKeys);
    if (mine(earlier, "approval_state", context) && Js.isNumber(earlier.get("held_since")) && Js.number(earlier.get("held_since")) <= context.nowSeconds) {
      heldSince = Js.whole(earlier.get("held_since"));
      notified = Boolean.TRUE.equals(earlier.get("notified"));
    }
    if (context.nowSeconds - heldSince > context.timeoutHours * 3600L) return new Outcome("timed_out", null, 0);

    // A decision made on the organisation's own review page, carried here by Clikgate
    for (String handed : context.request.approvals) {
      Map<String, @Nullable Object> token = readToken(handed, publicKeys);
      if (!mine(token, "approval", context) || !Js.isNumber(token.get("expires_at")) || Js.number(token.get("expires_at")) < context.nowSeconds) continue;
      if ("approved".equals(token.get("decision"))) return new Outcome("approved", null, 0);
      if ("refused".equals(token.get("decision"))) return new Outcome("refused", null, 0);
    }

    int retryAfter = 30;
    if (context.callback != null) {
      ApprovalAnswer answer;
      try {
        answer = ApprovalAnswer.of(context.callback.decide(new ApprovalView(context.request, context.digest)));
      } catch (Exception e) {
        context.warn.warn("approval_callback_failed", "the approval callback threw: the request stays on hold");
        answer = ApprovalAnswer.pending();
      }
      if (!answer.getDecision().equals("pending")) return new Outcome(answer.getDecision(), null, 0);
    } else if (context.rules.webhookUrl != null) {
      ApprovalAnswer answer = askWebhook(context);
      if (!answer.getDecision().equals("pending")) return new Outcome(answer.getDecision(), null, 0);
    } else if (context.rules.linksBaseUrl != null) {
      if (!notified) notified = sendLinks(context);
      // Clikgate offers the request again as soon as a decision is handed in; this is only the fallback
      retryAfter = notified ? 300 : 60;
    }
    Map<String, @Nullable Object> state = new LinkedHashMap<>();
    state.put("v", 1L);
    state.put("type", "approval_state");
    state.put("request_id", context.request.id);
    state.put("documents_sha256", context.digest);
    state.put("held_since", heldSince);
    state.put("notified", notified);
    return new Outcome("held", makeToken(context.keys.get(0), state), retryAfter);
  }

  /** A decision made on the review page, as a token for Clikgate to carry back to a signer. */
  static String decisionToken(SigningKey key, String requestId, String digest, String decision, String approver, long nowSeconds) throws Exception {
    StringBuilder clean = new StringBuilder();
    for (int i = 0; i < approver.length(); i++) {
      char c = approver.charAt(i);
      clean.append(c < 0x20 ? ' ' : c);
    }
    String name = clean.length() > 200 ? clean.substring(0, 200) : clean.toString();
    Map<String, @Nullable Object> payload = new LinkedHashMap<>();
    payload.put("v", 1L);
    payload.put("type", "approval");
    payload.put("request_id", requestId);
    payload.put("documents_sha256", digest);
    payload.put("decision", decision);
    payload.put("approver", name);
    payload.put("decided_at", nowSeconds);
    payload.put("expires_at", nowSeconds + 24 * 3600L);
    return makeToken(key, payload);
  }
}
