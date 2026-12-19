package com.clikgate.messages;

import com.clikgate.Webhooks;
import com.clikgate.exception.SignatureVerificationException;
import com.clikgate.http.Clock;
import com.clikgate.internal.Json;
import com.clikgate.model.WebhookEvent;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.function.Supplier;
import org.jspecify.annotations.Nullable;

/**
 * The webhook route, for backends that can't keep a connection open: Clikgate posts the event
 * {@code send_request.created}, signed with the endpoint's secret, and the answer's body is what became of the message.
 * Framework-neutral: {@code ClikgateMessagesServlet} (javax or jakarta) and the Spring Boot starter call it. In another
 * framework, call {@link #beforeBody} before you read the body, then {@link #handle}.
 */
public final class MessagesRoute {
  /** The most bytes a body may have. */
  public static final int MAX_BODY_BYTES = 4_194_304;

  private final Supplier<List<String>> secrets;
  private final Clock clock;
  private final Function<WebhookEvent, Response> events;

  MessagesRoute(Supplier<List<String>> secrets, Clock clock, Function<WebhookEvent, Response> events) {
    this.secrets = secrets;
    this.clock = clock;
    this.events = events;
  }

  /** The answer: status, headers and a body, which can be empty. */
  public static final class Response {
    private final int status;
    private final Map<String, String> headers;
    private final String body;

    private Response(int status, Map<String, String> headers, String body) {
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

    /** JSON, or empty. */
    public String getBody() {
      return body;
    }
  }

  static Response json(int status, Map<String, ?> body) {
    Map<String, String> headers = new LinkedHashMap<>();
    headers.put("Content-Type", "application/json; charset=utf-8");
    headers.put("Cache-Control", "no-store");
    return new Response(status, headers, Json.stringify(body));
  }

  static Response empty(int status) {
    return new Response(status, Collections.singletonMap("Cache-Control", "no-store"), "");
  }

  static Response refuse(int status, String code, String message) {
    Map<String, Object> error = new LinkedHashMap<>();
    error.put("code", code);
    error.put("message", message);
    return json(status, Collections.singletonMap("error", error));
  }

  /** The answer to a body that is larger than {@link #MAX_BODY_BYTES}: 413. */
  public static Response tooLarge() {
    return refuse(413, "request_too_large", "The request is too large");
  }

  /** The answer when something has read the body before the route could: 400. */
  public static Response rawBodyRequired() {
    return refuse(400, "raw_body_required", "The messages route needs the raw request body: nothing may read or parse it before the route does");
  }

  private static Response broken() {
    return refuse(500, "internal_error", "The messages route could not answer");
  }

  private static String signature(Map<String, String> headers) {
    Map<String, String> named = new HashMap<>();
    for (Map.Entry<String, String> header : headers.entrySet()) named.put(Text.asciiLower(header.getKey()), header.getValue());
    String value = named.get("clikgate-signature");
    return value == null ? "" : value.trim();
  }

  /**
   * Everything that can be said without the body: the method, that a secret is set, that a signature was sent at all, and
   * the length the request says it has ({@code -1} when it doesn't say). Null to go on.
   *
   * @param headers header names in any case
   */
  public @Nullable Response beforeBody(String method, Map<String, String> headers, long declaredLength) {
    try {
      if (!Text.asciiLower(method).equals("post")) {
        Response refused = refuse(405, "method_not_allowed", "Use POST");
        Map<String, String> allow = new LinkedHashMap<>(refused.headers);
        allow.put("Allow", "POST");
        return new Response(refused.status, allow, refused.body);
      }
      if (secrets.get().isEmpty()) return refuse(503, "secret_not_set", "No webhook secret is set on this server");
      if (signature(headers).isEmpty()) return refuse(401, "missing_signature", "The request is not signed by Clikgate");
      return declaredLength > MAX_BODY_BYTES ? tooLarge() : null;
    } catch (RuntimeException e) {
      return broken();
    }
  }

  /**
   * Checks the signature, handles the request and answers. Never throws. It returns when the message was sent or not:
   * that can take as long as your send function does.
   *
   * @param headers header names in any case
   * @param body the exact bytes of the body
   */
  public Response handle(String method, Map<String, String> headers, byte[] body) {
    Response early = beforeBody(method, headers, body.length);
    if (early != null) return early;
    try {
      WebhookEvent event;
      try {
        event = Webhooks.verifyAny(body, signature(headers), secrets.get(), Webhooks.DEFAULT_TOLERANCE, clock.nowMillis() / 1000);
      } catch (SignatureVerificationException e) {
        return e.getCode().equals("invalid_payload") ? refuse(400, e.getCode(), "The body is not an event") : refuse(401, e.getCode(), "The request is not signed by Clikgate");
      }
      return events.apply(event);
    } catch (RuntimeException e) {
      return broken();
    }
  }
}
