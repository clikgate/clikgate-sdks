package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** Answers from people Clikgate doesn't know: totals only, never their words. */
public final class AnonymousQuestionResult extends WireObject {
  public AnonymousQuestionResult(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** Null when fewer than 10. */
  public @Nullable Long getResponses() {
    return longNumber("responses");
  }

  public @Nullable String getResponsesText() {
    return string("responses_text");
  }

  public boolean isResponsesWithheld() {
    return Boolean.TRUE.equals(bool("responses_withheld"));
  }

  /** Null when fewer than 10. */
  public @Nullable Long getSkipped() {
    return longNumber("skipped");
  }

  public List<OptionResult> getOptions() {
    return objects("options", OptionResult::new);
  }

  public List<OptionResult> getRatings() {
    return objects("ratings", OptionResult::new);
  }
}
