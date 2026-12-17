package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The object of {@code flow.entered} and {@code flow.exited} ({@code object} {@code flow_entry}). The other event's fields are null. */
public final class FlowEntry extends WireObject {
  public FlowEntry(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getFlowId() {
    return string("flow_id");
  }

  public @Nullable String getVersionId() {
    return string("version_id");
  }

  /** {@code fle_…} */
  public @Nullable String getEntryId() {
    return string("entry_id");
  }

  /** Your customer ID; null for people Clikgate doesn't know by customer ID, and in private mode. */
  public @Nullable String getCustomerId() {
    return string("customer_id");
  }

  public @Nullable Instant getEnteredAt() {
    return instant("entered_at");
  }

  /** {@code trigger}, {@code manual}, {@code api} or {@code csv}. */
  public @Nullable String getHow() {
    return string("how");
  }

  /** In the control group ({@code flow.entered}); null on {@code flow.exited}. */
  public @Nullable Boolean getControl() {
    return bool("control");
  }

  /** Why they left ({@code flow.exited}); null on {@code flow.entered}. */
  public @Nullable String getExitReason() {
    return string("exit_reason");
  }

  /** {@code flow.exited} only. */
  public @Nullable Instant getEndedAt() {
    return instant("ended_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
