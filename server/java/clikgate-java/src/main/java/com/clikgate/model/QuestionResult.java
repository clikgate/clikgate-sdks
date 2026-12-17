package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One question's results. Groups of 1 to 9 people are null ("Fewer than 10"). */
public final class QuestionResult extends WireObject {
  public QuestionResult(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getQuestionId() {
    return string("question_id");
  }

  /** People who answered (not skipped); null when fewer than 10. */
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

  /** Choice questions. */
  public List<OptionResult> getOptions() {
    return objects("options", OptionResult::new);
  }

  /** Rating questions, when 10 or more answered. */
  public @Nullable Double getAverageRating() {
    return doubleNumber("average_rating");
  }

  /** Rating questions: {@code option_id} {@code "1"} to {@code "5"}. */
  public List<OptionResult> getRatings() {
    return objects("ratings", OptionResult::new);
  }

  /** Short-text questions: answers with text; null when fewer than 10. */
  public @Nullable Long getTextAnswers() {
    return longNumber("text_answers");
  }

  public @Nullable AnonymousQuestionResult getAnonymous() {
    return object("anonymous", AnonymousQuestionResult::new);
  }
}
