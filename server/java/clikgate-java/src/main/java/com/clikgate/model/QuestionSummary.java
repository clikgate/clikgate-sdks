package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The results of a message's questions. */
public final class QuestionSummary extends WireObject {
  public QuestionSummary(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getMessageId() {
    return string("message_id");
  }

  /** People who answered at least one question; null when fewer than 10. */
  public @Nullable Long getPeople() {
    return longNumber("people");
  }

  public @Nullable String getPeopleText() {
    return string("people_text");
  }

  public List<QuestionResult> getQuestions() {
    return objects("questions", QuestionResult::new);
  }

  /** Reveals by people Clikgate doesn't know; null when 1 to 9. */
  public @Nullable Long getAnonymousReveals() {
    return longNumber("anonymous_reveals");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
