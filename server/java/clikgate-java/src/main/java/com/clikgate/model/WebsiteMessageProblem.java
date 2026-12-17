package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * One problem {@code websiteMessages().checks} found: {@code severity} {@code error} blocks publishing,
 * {@code warning} doesn't.
 */
public final class WebsiteMessageProblem extends WireObject {
  public WebsiteMessageProblem(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** Where in the message the problem is. */
  public @Nullable String getPath() {
    return string("path");
  }

  public @Nullable String getCode() {
    return string("code");
  }

  public @Nullable String getMessage() {
    return string("message");
  }

  /** {@code error} or {@code warning}. */
  public @Nullable String getSeverity() {
    return string("severity");
  }
}
