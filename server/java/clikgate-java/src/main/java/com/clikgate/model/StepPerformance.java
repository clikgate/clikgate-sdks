package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One step on the flow map. Counts are null when 1 to 9 or hidden. */
public final class StepPerformance extends WireObject {
  public StepPerformance(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getStepId() {
    return string("step_id");
  }

  public @Nullable String getStepType() {
    return string("step_type");
  }

  public @Nullable String getName() {
    return string("name");
  }

  public @Nullable Integer getReached() {
    return intNumber("reached");
  }

  public @Nullable Integer getMovedOn() {
    return intNumber("moved_on");
  }

  public @Nullable Integer getLeft() {
    return intNumber("left");
  }

  public @Nullable Integer getConverted() {
    return intNumber("converted");
  }

  public @Nullable Integer getWaitingNow() {
    return intNumber("waiting_now");
  }

  public @Nullable Integer getLate() {
    return intNumber("late");
  }

  public List<StepOutcomeCount> getOutcomes() {
    return objects("outcomes", StepOutcomeCount::new);
  }

  public @Nullable Double getMedianMinutesToNext() {
    return doubleNumber("median_minutes_to_next");
  }

  public @Nullable Integer getShown() {
    return intNumber("shown");
  }

  public @Nullable Integer getTapped() {
    return intNumber("tapped");
  }

  public boolean isInPresentVersion() {
    return Boolean.TRUE.equals(bool("in_present_version"));
  }

  /** Each field that is null to protect small groups, with why: {@code fewer_than_10} or {@code withheld}; empty when nothing is hidden. */
  public Map<String, String> getHidden() {
    return hiddenFields("hidden");
  }
}
