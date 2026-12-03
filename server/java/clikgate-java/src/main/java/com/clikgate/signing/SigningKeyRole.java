package com.clikgate.signing;

import java.util.Locale;
import org.jspecify.annotations.Nullable;

/** What a signing key is for: {@code LIVE} and {@code BACKUP} sign Live messages, {@code TEST} signs Test messages. */
public enum SigningKeyRole {
  LIVE,
  BACKUP,
  TEST;

  /** {@code live}, {@code backup} or {@code test}, as written in key text and on the wire. */
  public String wire() {
    return name().toLowerCase(Locale.ROOT);
  }

  static @Nullable SigningKeyRole fromWire(@Nullable String text) {
    if ("live".equals(text)) return LIVE;
    if ("backup".equals(text)) return BACKUP;
    if ("test".equals(text)) return TEST;
    return null;
  }
}
