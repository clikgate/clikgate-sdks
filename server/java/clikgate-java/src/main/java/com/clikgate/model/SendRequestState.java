package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The answer of {@code messages().start(…)} and {@code messages().result(…)}. */
public final class SendRequestState extends WireObject {
  public SendRequestState(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getId() {
    return string("id");
  }

  /**
   * In the answer of {@code start(…)}: the attempt that has the message. Give it to {@code result(…)}. Null in the answer of
   * {@code result(…)}.
   */
  public @Nullable String getAttemptId() {
    return string("attempt_id");
  }

  /** A string: new values may be added. */
  public @Nullable String getStatus() {
    return string("status");
  }
}
