package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A flow in {@code flows().list}: {@code object} {@code flow}. Counts of people are null when 1 to 9 (see {@link #getHidden()}). */
public final class FlowListItem extends WireObject {
  public FlowListItem(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code flw_…} */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getName() {
    return string("name");
  }

  /** {@code draft}, {@code waiting_for_approval}, {@code live}, {@code paused} or {@code archived}. */
  public @Nullable String getStatus() {
    return string("status");
  }

  /** True when the flow was stopped (for example by the plan's limit). */
  public boolean isStopped() {
    return Boolean.TRUE.equals(bool("stopped"));
  }

  public @Nullable String getTriggerType() {
    return string("trigger_type");
  }

  /** The live version's number, or null. */
  public @Nullable Integer getLiveVersion() {
    return intNumber("live_version");
  }

  public boolean hasUnpublishedChanges() {
    return Boolean.TRUE.equals(bool("has_unpublished_changes"));
  }

  /** People in the flow now; null when 1 to 9 or hidden. */
  public @Nullable Integer getPeopleInFlow() {
    return intNumber("people_in_flow");
  }

  /** The words to show, e.g. {@code "1,204"} or {@code "Fewer than 10"}. */
  public @Nullable String getPeopleInFlowText() {
    return string("people_in_flow_text");
  }

  /** Conversions in the period; null when 1 to 9 or hidden. */
  public @Nullable Integer getConversions() {
    return intNumber("conversions");
  }

  public @Nullable Long getConfirmedRevenueMinor() {
    return longNumber("confirmed_revenue_minor");
  }

  public @Nullable String getCurrency() {
    return string("currency");
  }

  public @Nullable Instant getUpdatedAt() {
    return instant("updated_at");
  }

  /** Each field that is null to protect small groups, with why: {@code fewer_than_10} or {@code withheld}; empty when nothing is hidden. */
  public Map<String, String> getHidden() {
    return hiddenFields("hidden");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
