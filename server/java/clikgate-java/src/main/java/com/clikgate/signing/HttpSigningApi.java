package com.clikgate.signing;

import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/** {@link SigningApi} over HTTPS with the server API key, through the SDK's own transport. */
public final class HttpSigningApi implements SigningApi {
  private static final List<String> RESULT_PROBLEMS = Arrays.asList("lease_expired", "already_completed", "signature_rejected", "key_revoked");
  private static final Pattern LOCAL = Pattern.compile("http://(localhost|127\\.0\\.0\\.1|\\[::1\\])(:[0-9]+)?");

  private final String apiKey;
  private final String mode;
  private final String base;
  private final HttpFetch fetch;
  private final String userAgent;

  /**
   * @param apiKey the server API key ({@code cg_live_…} or {@code cg_test_…})
   * @param baseUrl the API address; https, except for localhost
   */
  public HttpSigningApi(String apiKey, String baseUrl, HttpFetch fetch, String userAgent) {
    if (apiKey.startsWith("cg_live_")) mode = "live";
    else if (apiKey.startsWith("cg_test_")) mode = "test";
    else throw new IllegalArgumentException("The signing connection needs a server API key (it starts with cg_live_ or cg_test_)");
    String b = baseUrl;
    while (b.endsWith("/")) b = b.substring(0, b.length() - 1);
    if (!b.startsWith("https://") && !LOCAL.matcher(b).matches()) throw new IllegalArgumentException("The Clikgate API address must be https");
    this.apiKey = apiKey;
    this.base = b;
    this.fetch = fetch;
    this.userAgent = userAgent;
  }

  @Override
  public String mode() {
    return mode;
  }

  private Map<String, String> headers(boolean body) {
    Map<String, String> out = new LinkedHashMap<>();
    out.put("Authorization", "Bearer " + apiKey);
    out.put("User-Agent", userAgent);
    out.put("Accept", "application/json");
    if (body) out.put("Content-Type", "application/json");
    return out;
  }

  /** The most bytes an answer may hold when the call names no limit. */
  private static final long DEFAULT_MAX_BYTES = 1_048_576;

  private Object[] call(String method, String path, @Nullable Object body, Duration timeout) throws Exception {
    return call(method, path, body, timeout, DEFAULT_MAX_BYTES);
  }

  /** One call with a deadline and a bound on the answer: {@code [status, json, text]}. */
  private Object[] call(String method, String path, @Nullable Object body, Duration timeout, long maxBytes) throws Exception {
    HttpFetch.Response response = Approval.bounded(fetch, method, base + path, headers(body != null), body == null ? null : Json.bytes(body), timeout, maxBytes);
    String text = response.text();
    Object json;
    try {
      json = text.isEmpty() ? null : Json.parse(text);
    } catch (RuntimeException e) {
      json = null;
    }
    return new Object[] {response.getStatus(), json, text};
  }

  private static String code(@Nullable Object json, int status) {
    if (Js.isObject(json)) {
      Object error = Js.object(json).get("error");
      if (Js.isObject(error) && Js.object(error).get("code") instanceof String) return (String) Js.object(error).get("code");
    }
    return "http_" + status;
  }

  private static @Nullable Object ok(Object[] answer) throws ApiException {
    int status = (Integer) answer[0];
    if (status < 200 || status >= 300) throw new ApiException(status, code(answer[1], status));
    return answer[1];
  }

  @Override
  public LeaseAnswer lease(Map<String, @Nullable Object> body) throws Exception {
    long wait = body.get("wait_seconds") instanceof Number ? ((Number) body.get("wait_seconds")).longValue() : 25;
    int max = body.get("max_requests") instanceof Number ? ((Number) body.get("max_requests")).intValue() : 4;
    // The call may wait as long as it asked to, and a little more for the network. Its answer holds at most the
    // requests that were asked for, each at most as large as a request may be
    Object[] answer = call("POST", "/v1/signing/requests/lease", body, Duration.ofSeconds(wait + 10), (long) SigningRequest.MAX_REQUEST_BYTES * max + 65_536);
    ok(answer);
    LeaseAnswer read = readLeaseAnswer((String) answer[2], max);
    // An answer nobody can read is a failed poll, not an empty one: the worker waits longer before it asks again
    if (read == null) throw new ApiException((Integer) answer[0], "invalid_response");
    return read;
  }

  /**
   * Reads the body of a lease answer. Null when it isn't a JSON object that every JSON reader accepts (not JSON, not
   * an object, or an escape for half of a pair anywhere in it). {@code requests} holds the entries that are objects
   * with a text {@code lease_id}, at most {@code maxRequests} of them; {@code revoked_key_ids} the texts. Anything else
   * in either list is passed over, and a missing list is an empty one.
   */
  public static @Nullable LeaseAnswer readLeaseAnswer(String body, int maxRequests) {
    return readLeaseAnswer(body, maxRequests, false);
  }

  /**
   * {@link #readLeaseAnswer(String, int)}; with {@code exactNumbers}, a number stays what was written: a whole one is a
   * {@link Long} or a {@link java.math.BigInteger}, one with a fraction or an exponent a {@link java.math.BigDecimal}.
   */
  public static @Nullable LeaseAnswer readLeaseAnswer(String body, int maxRequests, boolean exactNumbers) {
    Object json;
    try {
      json = Json.parse(body, exactNumbers);
    } catch (RuntimeException e) {
      return null;
    }
    if (!Js.isObject(json) || !SigningRequest.isUnicodeJson(json, 0)) return null;
    Map<String, @Nullable Object> map = Js.object(json);
    List<Leased> requests = new ArrayList<>();
    Object list = map.get("requests");
    if (Js.isArray(list)) {
      for (Object item : Js.array(list)) {
        if (requests.size() == maxRequests) break;
        if (!Js.isObject(item) || !(Js.object(item).get("lease_id") instanceof String)) continue;
        Map<String, @Nullable Object> leased = Js.object(item);
        long seconds = leased.get("lease_seconds") instanceof Number ? Js.whole(leased.get("lease_seconds")) : 0;
        requests.add(new Leased((String) leased.get("lease_id"), seconds, leased.get("request"), leased.containsKey("request")));
      }
    }
    List<String> revoked = new ArrayList<>();
    Object ids = map.get("revoked_key_ids");
    if (Js.isArray(ids)) {
      for (Object id : Js.array(ids)) {
        if (id instanceof String) revoked.add((String) id);
      }
    }
    return new LeaseAnswer(requests, revoked);
  }

  @Override
  public String result(String requestId, String leaseId, SigningResponse response) throws Exception {
    Map<String, @Nullable Object> body = new LinkedHashMap<>();
    body.put("lease_id", leaseId);
    body.put("response", response.toMap());
    Object[] answer = call("POST", "/v1/signing/requests/" + Approval.encodeComponent(requestId) + "/result", body, Duration.ofSeconds(10));
    int status = (Integer) answer[0];
    if (status >= 200 && status < 300) return "accepted";
    String problem = code(answer[1], status);
    if (RESULT_PROBLEMS.contains(problem)) return problem;
    throw new ApiException(status, problem);
  }

  @Override
  public @Nullable Object getRequest(String requestId) throws Exception {
    return ok(call("GET", "/v1/signing/requests/" + Approval.encodeComponent(requestId), null, Duration.ofSeconds(10), SigningRequest.MAX_REQUEST_BYTES + 65_536L));
  }

  @Override
  public void submitApproval(String requestId, String token) throws Exception {
    Map<String, @Nullable Object> body = new LinkedHashMap<>();
    body.put("token", token);
    ok(call("POST", "/v1/signing/requests/" + Approval.encodeComponent(requestId) + "/approval", body, Duration.ofSeconds(10)));
  }

  @Override
  public void submitRevocation(Map<String, @Nullable Object> notice) throws Exception {
    ok(call("POST", "/v1/signing/revocations", notice, Duration.ofSeconds(10)));
  }
}
