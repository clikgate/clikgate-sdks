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
 * {@link #handle}. Made with no signer (signing is off: no keys), it answers every POST {@code 503 signing_off}, so the
 * route can be mounted whether or not keys are set.
 */
public final class SigningRoute {
  private static final String NOT_SIGNED = "The request is not signed with this organisation\u2019s request key";

  private final @Nullable Signer signer;

  public SigningRoute(@Nullable Signer signer) {
    this.signer = signer;
  }

  /** True when signing is on behind this route. */
  public boolean isOn() {
    return signer != null;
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
   * What the route can say before it has read a body: the method, whether signing is on, whether a request key is set,
   * the address list, that a signature was sent at all, and the length the request says it has ({@code -1} when it
   * doesn't say). A server runs this first, so that nobody without the key can make it read four megabytes. Null to go
   * on.
   */
  public @Nullable Response beforeBody(String method, Map<String, String> headers, @Nullable String remoteAddress, long declaredLength) {
    TreeMap<String, String> h = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
    h.putAll(headers);
    // ASCII only: a method is compared as the specification writes it, never through the runtime's case mapping
    if (!Js.asciiLower(method).equals("post")) return refuse(405, "method_not_allowed", "Use POST", "Allow", "POST");
    // The route exists wherever the application mounted it. With signing off it says so, to every caller
    Signer s = signer;
    if (s == null) return refuse(503, "signing_off", "Signing is off on this server: no signing keys are set", null, null);
    // Without a request key nobody can prove they are Clikgate, so nobody is answered
    if (!s.hasRequestKey()) return refuse(401, "request_key_not_set", "This signing route has no request key set", null, null);
    if (s.allowedRanges() != null) {
      String address = RouteChecks.clientAddress(remoteAddress, h.get("x-forwarded-for"), s.trustedProxies());
      if (!RouteChecks.addressAllowed(address, s.allowedRanges())) return refuse(403, "address_not_allowed", "Requests from this address are not accepted", null, null);
    }
    String signature = h.get("clikgate-signature");
    if (signature == null || Js.trimSpaces(signature).isEmpty()) return refuse(401, "missing_signature", NOT_SIGNED, null, null);
    return declaredLength > SigningRequest.MAX_REQUEST_BYTES ? tooLarge() : null;
  }

  /**
   * In order: only POST; signing is on ({@code 503 signing_off} otherwise); a request key is set; the address is on the
   * list (when there is one); a {@code Clikgate-Signature} header was sent; the body is at most 4 MiB; the header is the
   * request key's signature of the body, made within 5 minutes; the body is JSON. Then 200 with the signer's answer,
   * whether it signed, refused or is holding the request; {@code 503 signing_unavailable} when a key couldn't sign;
   * {@code 500 internal_error} for any other fault of this server. Never throws. The body is never echoed or logged.
   */
  public Response handle(Request request) {
    Response early = beforeBody(request.method, request.headers, request.remoteAddress, -1);
    Signer s = signer;
    if (early != null) return early;
    if (s == null) return refuse(503, "signing_off", "Signing is off on this server: no signing keys are set", null, null);
    if (request.body.length > SigningRequest.MAX_REQUEST_BYTES) return tooLarge();
    String problem = s.routeSignatureProblem(request.body, request.headers.get("clikgate-signature"));
    if (problem != null) return refuse(401, problem, NOT_SIGNED, null, null);
    Object value;
    try {
      value = Json.parse(request.body);
    } catch (RuntimeException e) {
      return refuse(400, "invalid_json", "The request body is not JSON", null, null);
    }
    // A text that isn't valid Unicode (an escape for half of a pair) is not JSON that every reader accepts
    if (!SigningRequest.isUnicodeJson(value, 0)) return refuse(400, "invalid_json", "The request body is not JSON", null, null);
    try {
      SigningResponse response = s.handle(value);
      return new Response(200, baseHeaders(), response.toJson());
    } catch (SigningUnavailableException e) {
      // The key couldn't sign (a key vault is down): say so, and Clikgate tries again
      return refuse(503, "signing_unavailable", "The signing service cannot sign right now", "Retry-After", "30");
    } catch (RuntimeException e) {
      // Anything else is a fault of this server, and is reported as one: nothing here is a reason to try for ever
      Object raw = value instanceof Map ? Js.object(value).get("id") : null;
      String id = raw instanceof String && Documents.ID.matcher((String) raw).matches() ? (String) raw : "";
      s.log("error", "signing_internal_error", "Clikgate signing: a request could not be decided because of an internal error" + (id.isEmpty() ? "" : " (" + id + ")"));
      return refuse(500, "internal_error", "The signing service could not answer", null, null);
    }
  }

  /** {@link #handle} for a body that was cut off because it was too large: always 413. */
  public static Response tooLarge() {
    return refuse(413, "request_too_large", "The request is too large", null, null);
  }
}
