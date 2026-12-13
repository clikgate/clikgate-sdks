package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The confirmation record of a customer deletion (it never holds the customer ID). */
public final class CustomerDeletion extends WireObject {
  public CustomerDeletion(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getId() {
    return string("id");
  }

  /** {@code pending} or {@code done}. */
  public @Nullable String getStatus() {
    return string("status");
  }

  public @Nullable Instant getRequestedAt() {
    return instant("requested_at");
  }

  public @Nullable Instant getDueBy() {
    return instant("due_by");
  }

  public @Nullable Instant getCompletedAt() {
    return instant("completed_at");
  }

  public @Nullable Instant getBackupsClearBy() {
    return instant("backups_clear_by");
  }

  /** What was removed, by kind. */
  public Map<String, @Nullable Object> getRemoved() {
    return mapOrEmpty("removed");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
