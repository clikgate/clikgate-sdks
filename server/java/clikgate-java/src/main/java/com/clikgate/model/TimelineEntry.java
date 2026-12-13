package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One entry of a customer's timeline. {@code type} is a plain string ({@code click}, {@code payment}, … or a newer one). */
public final class TimelineEntry extends WireObject {
  public TimelineEntry(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getType() {
    return string("type");
  }

  public @Nullable Instant getOccurredAt() {
    return instant("occurred_at");
  }

  /** The UTC day ({@code YYYY-MM-DD}), for grouping. */
  public @Nullable String getDay() {
    return string("day");
  }

  /** {@code app}, {@code web}, {@code server}, {@code payment_provider} or {@code clikgate}. */
  public @Nullable String getSource() {
    return string("source");
  }

  /** Anonymous activity that joined at sign-up. */
  public boolean isBeforeSignUp() {
    return Boolean.TRUE.equals(bool("before_sign_up"));
  }

  public boolean isAfterFirstPayment() {
    return Boolean.TRUE.equals(bool("after_first_payment"));
  }

  /** IDs only. */
  public Map<String, @Nullable Object> getDetails() {
    return mapOrEmpty("details");
  }
}
