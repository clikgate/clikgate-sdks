package com.clikgate.signing;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Collections;
import java.util.Map;
import java.util.TreeMap;
import org.jspecify.annotations.Nullable;

/**
 * The one HTTP call the signing core makes (approval webhooks, key vaults): one request, no redirects, a timeout for
 * the whole call. The SDK passes its own transport, so there is no second HTTP stack.
 */
@FunctionalInterface
public interface HttpFetch {
  Response fetch(String method, String url, Map<String, String> headers, byte @Nullable [] body, Duration timeout) throws IOException;

  /** An answer: the status, the headers (names in any case) and the body. */
  final class Response {
    private final int status;
    private final Map<String, String> headers;
    private final byte[] body;

    public Response(int status, Map<String, String> headers, byte[] body) {
      this.status = status;
      TreeMap<String, String> h = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
      h.putAll(headers);
      this.headers = Collections.unmodifiableMap(h);
      this.body = body;
    }

    public int getStatus() {
      return status;
    }

    public Map<String, String> getHeaders() {
      return headers;
    }

    public byte[] getBody() {
      return body;
    }

    public String text() {
      return new String(body, StandardCharsets.UTF_8);
    }
  }
}
