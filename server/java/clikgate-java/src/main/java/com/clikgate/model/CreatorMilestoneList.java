package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The result of {@code creatorProgramme().getMilestones(...)} ({@code object} {@code list}, not paged). */
public final class CreatorMilestoneList extends WireObject {
  public CreatorMilestoneList(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public List<CreatorMilestoneSetting> getData() {
    return objects("data", CreatorMilestoneSetting::new);
  }
}
