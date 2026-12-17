package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One page of question answers, newest first. */
public final class QuestionAnswerPage extends WireObject {
  private final List<QuestionAnswer> data;

  public QuestionAnswerPage(@Nullable Map<String, ?> fields) {
    super(fields);
    this.data = objects("data", QuestionAnswer::new);
  }

  public List<QuestionAnswer> getData() {
    return data;
  }

  public boolean hasMore() {
    return Boolean.TRUE.equals(bool("has_more"));
  }

  /** The next page's {@code startingAfter}; null on the last page. */
  public @Nullable String getNextCursor() {
    return string("next_cursor");
  }
}
