package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One A/B test (a split or variants step) of a flow. */
public final class AbTestResult extends WireObject {
  public AbTestResult(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getStepId() {
    return string("step_id");
  }

  /** {@code split} or {@code variants}. */
  public @Nullable String getKind() {
    return string("kind");
  }

  public @Nullable String getMeasure() {
    return string("measure");
  }

  public @Nullable Integer getWindowDays() {
    return intNumber("window_days");
  }

  public @Nullable Integer getMinPeople() {
    return intNumber("min_people");
  }

  public @Nullable Integer getMinDays() {
    return intNumber("min_days");
  }

  public @Nullable Integer getDaysRunning() {
    return intNumber("days_running");
  }

  /** {@code clear_difference}, {@code not_clear_yet}, {@code not_enough_people} or {@code fewer_than_10}. */
  public @Nullable String getVerdict() {
    return string("verdict");
  }

  public @Nullable String getLeaderKey() {
    return string("leader_key");
  }

  public boolean isAutoWinner() {
    return Boolean.TRUE.equals(bool("auto_winner"));
  }

  public @Nullable String getWinnerKey() {
    return string("winner_key");
  }

  public List<AbPathResult> getPaths() {
    return objects("paths", AbPathResult::new);
  }
}
