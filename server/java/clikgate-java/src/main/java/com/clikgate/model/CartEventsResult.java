package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The answer of {@code carts().reportEvents(…)} ({@code object} {@code cart_events}). Cart events are never goals,
 * never charged and never on a meter.
 */
public final class CartEventsResult extends WireObject {
  public CartEventsResult(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** Events applied to the customer's cart and Customer Trail. */
  public long getAccepted() {
    return longOrZero("accepted");
  }

  /** Events already applied (the same event ID). */
  public long getDuplicates() {
    return longOrZero("duplicates");
  }

  /** Events not applied (too old, or missing what their type needs). */
  public long getDropped() {
    return longOrZero("dropped");
  }

  /**
   * Why nothing was stored ({@code cart_signals_off}, {@code no_person}, {@code unknown_person},
   * {@code consent_denied}), or null. A string: new values may be added.
   */
  public @Nullable String getNotStored() {
    return string("not_stored");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
