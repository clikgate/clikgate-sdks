package com.clikgate.model;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One answer to a question block of an in-app message. */
public final class QuestionAnswer extends WireObject {
  public QuestionAnswer(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code qan_…} */
  public @Nullable String getId() {
    return string("id");
  }

  /** The message ({@code iam_…}). */
  public @Nullable String getMessageId() {
    return string("message_id");
  }

  /** The question block's id inside the message. */
  public @Nullable String getQuestionId() {
    return string("question_id");
  }

  /** Chosen options (single or multiple choice); empty otherwise. */
  public List<String> getOptionIds() {
    return strings("option_ids");
  }

  /** 1 to 5 for a rating question, else null. */
  public @Nullable Integer getRating() {
    return intNumber("rating");
  }

  /** A short-text answer, masked ({@code [phone]}, {@code [email]}, {@code [number]}); null when not allowed. */
  public @Nullable String getText() {
    return string("text");
  }

  /** The person skipped this (optional) question. */
  public boolean isSkipped() {
    return Boolean.TRUE.equals(bool("skipped"));
  }

  /** {@code inapp} or {@code web}. */
  public @Nullable String getChannel() {
    return string("channel");
  }

  /** The Customer Trail id ({@code ctm_…}) when the person has one. */
  public @Nullable String getCustomer() {
    return string("customer");
  }

  /** Your customer ID; null for anonymous people and in private mode. */
  public @Nullable String getCustomerId() {
    return string("customer_id");
  }

  public @Nullable Instant getAnsweredAt() {
    return instant("answered_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
