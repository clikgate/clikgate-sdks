package com.clikgate.signing;

import com.clikgate.http.SocketTransport;
import com.clikgate.http.Transport;
import com.clikgate.http.TransportRequest;
import com.clikgate.http.TransportResponse;
import java.io.IOException;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** {@link HttpFetch} over the SDK's own {@link Transport}, so signing adds no second HTTP stack. */
public final class TransportFetch implements HttpFetch {
  /** The SDK's built-in transport with the JVM's proxy settings. */
  static final HttpFetch DEFAULT = new TransportFetch(SocketTransport.systemDefault());

  private final Transport transport;

  public TransportFetch(Transport transport) {
    this.transport = transport;
  }

  @Override
  public Response fetch(String method, String url, Map<String, String> headers, byte @Nullable [] body, Duration timeout) throws IOException {
    TransportResponse response = transport.send(new TransportRequest(method, url, new LinkedHashMap<>(headers), body, timeout));
    return new Response(response.getStatus(), response.getHeaders(), response.getBody());
  }
}
