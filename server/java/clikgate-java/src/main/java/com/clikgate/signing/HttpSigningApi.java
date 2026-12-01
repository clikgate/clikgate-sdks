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

  private Object[] call(String method, String path, @Nullable Object body, Duration timeout) throws Exception {
    HttpFetch.Response response = fetch.fetch(method, base + path, headers(body != null), body == null ? null : Json.bytes(body), timeout);
    Object json;
    try {
      String text = response.text();
      json = text.isEmpty() ? null : Json.parse(text);
    } catch (RuntimeException e) {
      json = null;
    }
    return new Object[] {response.getStatus(), json};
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
    // The call may wait as long as it asked to, and a little more for the network
    Object json = ok(call("POST", "/v1/signing/requests/lease", body, Duration.ofSeconds(wait + 10)));
    List<Leased> requests = new ArrayList<>();
    List<String> revoked = new ArrayList<>();
    if (Js.isObject(json)) {
      Object list = Js.object(json).get("requests");
      if (Js.isArray(list)) {
        for (Object item : Js.array(list)) {
          if (!Js.isObject(item) || !(Js.object(item).get("lease_id") instanceof String)) continue;
          Map<String, @Nullable Object> leased = Js.object(item);
          long seconds = leased.get("lease_seconds") instanceof Number ? ((Number) leased.get("lease_seconds")).longValue() : 30;
          requests.add(new Leased((String) leased.get("lease_id"), seconds, leased.get("request")));
        }
      }
      Object ids = Js.object(json).get("revoked_key_ids");
      if (Js.isArray(ids)) {
        for (Object id : Js.array(ids)) {
          if (id instanceof String) revoked.add((String) id);
        }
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
    return ok(call("GET", "/v1/signing/requests/" + Approval.encodeComponent(requestId), null, Duration.ofSeconds(10)));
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
