package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A flow's approval state: who submitted it, who approved it, or why it was sent back. */
public final class FlowApproval extends WireObject {
  public FlowApproval(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public boolean isRequired() {
    return Boolean.TRUE.equals(bool("required"));
  }

  public @Nullable String getSubmittedBy() {
    return string("submitted_by");
  }

  public @Nullable Instant getSubmittedAt() {
    return instant("submitted_at");
  }

  public @Nullable String getApprovedBy() {
    return string("approved_by");
  }

  public @Nullable Instant getApprovedAt() {
    return instant("approved_at");
  }

  public @Nullable String getRejectionReason() {
    return string("rejection_reason");
  }
}
