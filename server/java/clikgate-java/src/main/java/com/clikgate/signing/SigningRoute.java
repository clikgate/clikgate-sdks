package com.clikgate.signing;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.TreeMap;
import org.jspecify.annotations.Nullable;

/**
 * The signing route, for backends that can't keep an outgoing connection (serverless functions): Clikgate posts a
 * signing request and the route answers only when the request carries the organisation's request key signature (and,
 * when a list is set, comes from an allowed address). Framework-neutral: the servlet and Spring adapters call
 * {@link #handle}.
 */
public final class SigningRoute {
  private final Signer signer;

  public SigningRoute(Signer signer) {
    this.signer = signer;
  }

  /** A request to the route, whatever framework received it. */
  public static final class Request {
    final String method;
    final Map<String, String> headers;
    final byte[] body;
    final @Nullable String remoteAddress;

    /**
     * @param headers header names in any case
     * @param body the exact bytes of the body
     * @param remoteAddress the address of the connection
     */
    public Request(String method, Map<String, String> headers, byte[] body, @Nullable String remoteAddress) {
      this.method = method;
      TreeMap<String, String> h = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
      h.putAll(headers);
      this.headers = h;
      this.body = body;
      this.remoteAddress = remoteAddress;
    }
  }

  /** The answer: status, headers and a JSON body. */
  public static final class Response {
    private final int status;
    private final Map<String, String> headers;
    private final String body;

    Response(int status, Map<String, String> headers, String body) {
      this.status = status;
      this.headers = Collections.unmodifiableMap(headers);
      this.body = body;
    }

    public int getStatus() {
      return status;
    }

    public Map<String, String> getHeaders() {
      return headers;
    }

    public String getBody() {
      return body;
    }
  }

  private static Map<String, String> baseHeaders() {
    Map<String, String> out = new LinkedHashMap<>();
    out.put("Content-Type", "application/json; charset=utf-8");
    out.put("Cache-Control", "no-store");
    return out;
  }

  static Response refuse(int status, String code, String message, @Nullable String extraName, @Nullable String extraValue) {
    Map<String, String> headers = baseHeaders();
    if (extraName != null && extraValue != null) headers.put(extraName, extraValue);
    Map<String, @Nullable Object> error = new LinkedHashMap<>();
    error.put("code", code);
    error.put("message", message);
    Map<String, @Nullable Object> body = new LinkedHashMap<>();
    body.put("error", error);
    return new Response(status, headers, Json.stringify(body));
  }

  /**
   * In order: only POST; a request key must be set; the body is at most 4 MiB; the address is on the list (when there
   * is one); the {@code Clikgate-Signature} header is the request key's signature of the body, made within the last 5
   * minutes; the body is JSON. Then the signer decides, and the answer is 200 with its JSON, whether it signed, refused
   * or is holding the request. The body is never echoed or logged.
   */
  public Response handle(Request request) {
    if (!request.method.equalsIgnoreCase("POST")) return refuse(405, "method_not_allowed", "Use POST", "Allow", "POST");
    String key = signer.requestKey();
    // Without a request key nobody can prove they are Clikgate, so nobody is answered
    if (key == null) return refuse(401, "request_key_not_set", "This signing route has no request key set", null, null);
    if (request.body.length > SigningRequest.MAX_REQUEST_BYTES) return refuse(413, "request_too_large", "The request is too large", null, null);
    if (signer.allowedRanges() != null) {
      String address = RouteChecks.clientAddress(request.remoteAddress, request.headers.get("x-forwarded-for"), signer.trustedProxies());
      if (!RouteChecks.addressAllowed(address, signer.allowedRanges())) return refuse(403, "address_not_allowed", "Requests from this address are not accepted", null, null);
    }
    String problem = RouteChecks.checkRequestSignature(request.body, request.headers.get("clikgate-signature"), key, signer.nowSeconds());
    if (problem != null) return refuse(401, problem, "The request is not signed with this organisation’s request key", null, null);
    Object value;
    try {
      value = Json.parse(request.body);
    } catch (RuntimeException e) {
      return refuse(400, "invalid_json", "The request body is not JSON", null, null);
    }
    try {
      SigningResponse response = signer.handle(value);
      return new Response(200, baseHeaders(), response.toJson());
    } catch (RuntimeException e) {
      // The key couldn't sign (a key vault is down): say so, and Clikgate tries again
      return refuse(503, "signing_unavailable", "The signing service cannot sign right now", "Retry-After", "30");
    }
  }

  /** {@link #handle} for a body that was cut off because it was too large: always 413. */
  public static Response tooLarge() {
    return refuse(413, "request_too_large", "The request is too large", null, null);
  }
}
