package com.clikgate.http;

import java.time.Duration;
import java.util.Collections;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One HTTP attempt, as the SDK hands it to a {@link Transport}. */
public final class TransportRequest {
  private final String method;
  private final String url;
  private final Map<String, String> headers;
  private final byte @Nullable [] body;
  private final Duration timeout;
  private final boolean singleAttempt;

  public TransportRequest(String method, String url, Map<String, String> headers, byte @Nullable [] body, Duration timeout) {
    this(method, url, headers, body, timeout, false);
  }

  /** @param singleAttempt see {@link #isSingleAttempt()} */
  public TransportRequest(String method, String url, Map<String, String> headers, byte @Nullable [] body, Duration timeout, boolean singleAttempt) {
    this.method = method;
    this.url = url;
    this.headers = Collections.unmodifiableMap(headers);
    this.body = body;
    this.timeout = timeout;
    this.singleAttempt = singleAttempt;
  }

  public String getMethod() {
    return method;
  }

  public String getUrl() {
    return url;
  }

  /** Request headers (Authorization, User-Agent, Accept, Content-Type, Idempotency-Key). */
  public Map<String, String> getHeaders() {
    return headers;
  }

  /** The JSON body, or null. */
  public byte @Nullable [] getBody() {
    return body;
  }

  /** The per-attempt timeout, covering connect, send and receive. */
  public Duration getTimeout() {
    return timeout;
  }

  /**
   * True when the transport must not send this request again by itself, e.g. after a kept-open connection turned out to
   * be closed: the SDK counts each attempt. With an HTTP client that can't promise that, nothing is sent twice either:
   * a repeated attempt has the same body.
   */
  public boolean isSingleAttempt() {
    return singleAttempt;
  }
}
