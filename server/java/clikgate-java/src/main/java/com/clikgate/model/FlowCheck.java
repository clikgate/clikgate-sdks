package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** What {@code flows().check} found before publishing ({@code object} {@code flow_check}). */
public final class FlowCheck extends WireObject {
  public FlowCheck(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** True when nothing blocks publishing. */
  public boolean isOk() {
    return Boolean.TRUE.equals(bool("ok"));
  }

  public boolean isNeedsApproval() {
    return Boolean.TRUE.equals(bool("needs_approval"));
  }

  public List<FlowProblem> getProblems() {
    return objects("problems", FlowProblem::new);
  }

  /** People waiting at steps the draft removes; null when 1 to 9 or none. */
  public @Nullable Integer getPeopleAtRemovedSteps() {
    return intNumber("people_at_removed_steps");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
