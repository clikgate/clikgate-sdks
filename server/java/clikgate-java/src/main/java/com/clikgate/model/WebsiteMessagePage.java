package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One page of {@code websiteMessages().listPage} ({@code object} {@code list}). */
public final class WebsiteMessagePage extends WireObject {
  private final List<WebsiteMessage> data;

  public WebsiteMessagePage(@Nullable Map<String, ?> fields) {
    super(fields);
    this.data = objects("data", WebsiteMessage::new);
  }

  public List<WebsiteMessage> getData() {
    return data;
  }

  /** True when another page follows. */
  public boolean hasMore() {
    return Boolean.TRUE.equals(bool("has_more"));
  }

  /** Pass it as {@code startingAfter} for the next page; null on the last page. */
  public @Nullable String getNextCursor() {
    return string("next_cursor");
  }

  public @Nullable Integer getLiveMessages() {
    return intNumber("live_messages");
  }

  /** Null when there is no limit. */
  public @Nullable Integer getLiveMessageLimit() {
    return intNumber("live_message_limit");
  }
}
