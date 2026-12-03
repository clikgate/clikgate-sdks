package com.clikgate.signing;

import java.util.Collections;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The signer's answer to a request: signed, refused or held, as the JSON that goes back to Clikgate. */
public final class SigningResponse {
  private final Map<String, @Nullable Object> body;

  SigningResponse(Map<String, @Nullable Object> body) {
    this.body = body;
  }

  public String getId() {
    return (String) body.get("id");
  }

  /** {@code signed}, {@code refused} or {@code held}. */
  public String getStatus() {
    return (String) body.get("status");
  }

  /** The answer as JSON values. */
  public Map<String, @Nullable Object> toMap() {
    return Collections.unmodifiableMap(body);
  }

  public String toJson() {
    return Json.stringify(body);
  }

  @Override
  public String toString() {
    return toJson();
  }
}
