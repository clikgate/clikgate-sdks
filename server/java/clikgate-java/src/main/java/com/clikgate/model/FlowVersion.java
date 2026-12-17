package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One version of a flow ({@code object} {@code flow_version}). */
public final class FlowVersion extends WireObject {
  public FlowVersion(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code flv_…} */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getFlowId() {
    return string("flow_id");
  }

  public @Nullable Integer getVersion() {
    return intNumber("version");
  }

  /** {@code draft}, {@code waiting_for_approval}, {@code live} or {@code retired}. */
  public @Nullable String getStatus() {
    return string("status");
  }

  public Map<String, @Nullable Object> getDefinition() {
    return mapOrEmpty("definition");
  }

  /** {@code stay} or {@code move_at_next_step}. */
  public @Nullable String getMovePolicy() {
    return string("move_policy");
  }

  public @Nullable String getNote() {
    return string("note");
  }

  /** Null when 1 to 9 or hidden. */
  public @Nullable Integer getPeopleOnVersion() {
    return intNumber("people_on_version");
  }

  public @Nullable String getCreatedBy() {
    return string("created_by");
  }

  public @Nullable Instant getCreatedAt() {
    return instant("created_at");
  }

  public @Nullable String getPublishedBy() {
    return string("published_by");
  }

  public @Nullable Instant getPublishedAt() {
    return instant("published_at");
  }

  public @Nullable String getApprovedBy() {
    return string("approved_by");
  }

  public @Nullable Instant getRetiredAt() {
    return instant("retired_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
