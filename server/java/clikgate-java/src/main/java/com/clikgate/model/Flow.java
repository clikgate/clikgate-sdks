package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A flow ({@code object} {@code flow}): a journey people move through (waits, messages, splits, actions). {@code definition} and {@code canvas} are maps, as the dashboard's flow editor builds them. */
public final class Flow extends WireObject {
  public Flow(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code flw_…} */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getName() {
    return string("name");
  }

  public @Nullable String getDescription() {
    return string("description");
  }

  /** {@code draft}, {@code waiting_for_approval}, {@code live}, {@code paused} or {@code archived}. */
  public @Nullable String getStatus() {
    return string("status");
  }

  public boolean isStopped() {
    return Boolean.TRUE.equals(bool("stopped"));
  }

  public @Nullable String getTriggerType() {
    return string("trigger_type");
  }

  public @Nullable String getLiveVersionId() {
    return string("live_version_id");
  }

  public @Nullable Integer getLiveVersion() {
    return intNumber("live_version");
  }

  public @Nullable String getDraftVersionId() {
    return string("draft_version_id");
  }

  public @Nullable Integer getDraftVersion() {
    return intNumber("draft_version");
  }

  public boolean hasUnpublishedChanges() {
    return Boolean.TRUE.equals(bool("has_unpublished_changes"));
  }

  /** The steps, as given; empty when absent. */
  public Map<String, @Nullable Object> getDefinition() {
    return mapOrEmpty("definition");
  }

  /** Step positions in the editor; empty when absent. */
  public Map<String, @Nullable Object> getCanvas() {
    return mapOrEmpty("canvas");
  }

  /** Null when 1 to 9 or hidden. */
  public @Nullable Integer getPeopleInFlow() {
    return intNumber("people_in_flow");
  }

  public @Nullable String getPeopleInFlowText() {
    return string("people_in_flow_text");
  }

  public @Nullable FlowApproval getApproval() {
    return object("approval", FlowApproval::new);
  }

  public @Nullable String getTemplateKey() {
    return string("template_key");
  }

  public @Nullable String getCreatedBy() {
    return string("created_by");
  }

  public @Nullable Instant getCreatedAt() {
    return instant("created_at");
  }

  public @Nullable Instant getUpdatedAt() {
    return instant("updated_at");
  }

  public @Nullable Instant getPublishedAt() {
    return instant("published_at");
  }

  public @Nullable Instant getPausedAt() {
    return instant("paused_at");
  }

  public @Nullable Instant getArchivedAt() {
    return instant("archived_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
