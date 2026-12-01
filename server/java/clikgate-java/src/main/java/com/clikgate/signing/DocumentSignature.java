package com.clikgate.signing;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A signature as it travels: {@code {"kid": "<key ID>", "sig": "<64 bytes in base64url>"}}. */
public final class DocumentSignature {
  private final String kid;
  private final String sig;

  public DocumentSignature(String kid, String sig) {
    this.kid = kid;
    this.sig = sig;
  }

  public String getKid() {
    return kid;
  }

  public String getSig() {
    return sig;
  }

  /** {@code {"kid", "sig"}}. */
  public Map<String, @Nullable Object> toMap() {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("kid", kid);
    out.put("sig", sig);
    return out;
  }

  /** A signature from its JSON object, or null when it isn't one. */
  public static @Nullable DocumentSignature from(@Nullable Object value) {
    if (!(value instanceof Map)) return null;
    Map<String, @Nullable Object> map = Js.object(value);
    Object kid = map.get("kid");
    Object sig = map.get("sig");
    if (!(kid instanceof String) || !(sig instanceof String)) return null;
    return new DocumentSignature((String) kid, (String) sig);
  }

  @Override
  public boolean equals(@Nullable Object other) {
    return other instanceof DocumentSignature && ((DocumentSignature) other).kid.equals(kid) && ((DocumentSignature) other).sig.equals(sig);
  }

  @Override
  public int hashCode() {
    return kid.hashCode() * 31 + sig.hashCode();
  }

  @Override
  public String toString() {
    return "{kid=" + kid + ", sig=" + sig + "}";
  }
}
