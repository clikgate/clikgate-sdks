package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** What stands between a website message and publishing ({@code object} {@code website_message_checks}). */
public final class WebsiteMessageChecks extends WireObject {
  public WebsiteMessageChecks(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** True when nothing blocks publishing. */
  public boolean isReady() {
    return Boolean.TRUE.equals(bool("ready"));
  }

  public boolean isApprovalRequired() {
    return Boolean.TRUE.equals(bool("approval_required"));
  }

  public List<WebsiteMessageProblem> getProblems() {
    return objects("problems", WebsiteMessageProblem::new);
  }

  public @Nullable String getLanguageSummary() {
    return string("language_summary");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
