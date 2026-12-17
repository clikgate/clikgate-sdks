package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The filters of {@link WebsiteMessages#list(ListWebsiteMessagesParams)} and
 * {@link WebsiteMessages#listPage(ListWebsiteMessagesParams)}. Only the fields you set are sent.
 *
 * <pre>{@code
 * ListWebsiteMessagesParams.builder().status("live").q("delivery").limit(50).build();
 * }</pre>
 */
public final class ListWebsiteMessagesParams {
  private final Map<String, Object> query;

  private ListWebsiteMessagesParams(Map<String, Object> query) {
    this.query = query;
  }

  public static Builder builder() {
    return new Builder();
  }

  /** Every website message, the default page size. */
  public static ListWebsiteMessagesParams none() {
    return builder().build();
  }

  Map<String, Object> query(@Nullable String startingAfter) {
    Map<String, Object> q = new LinkedHashMap<>(query);
    if (startingAfter != null) {
      q.put("starting_after", startingAfter);
    }
    return q;
  }

  /** Builder for {@link ListWebsiteMessagesParams}. */
  public static final class Builder {
    private final Map<String, Object> query = new LinkedHashMap<>();

    Builder() {}

    private Builder value(String key, @Nullable Object value) {
      if (value == null) {
        query.remove(key);
      } else {
        query.put(key, value);
      }
      return this;
    }

    /**
     * {@code draft}, {@code waiting_for_approval}, {@code scheduled}, {@code live}, {@code paused}, {@code ended} or
     * {@code archived}.
     */
    public Builder status(@Nullable String status) {
      return value("status", status);
    }

    /** Messages whose name contains this text, in any case (1 to 100 characters). */
    public Builder q(@Nullable String q) {
      return value("q", q);
    }

    /** Page size, 1-100 (default 25). */
    public Builder limit(@Nullable Integer limit) {
      return value("limit", limit);
    }

    /** A page's {@code getNextCursor()}: the page after it ({@code listPage} only). */
    public Builder startingAfter(@Nullable String startingAfter) {
      return value("starting_after", startingAfter);
    }

    /** The page before this cursor ({@code listPage} only). */
    public Builder endingBefore(@Nullable String endingBefore) {
      return value("ending_before", endingBefore);
    }

    public ListWebsiteMessagesParams build() {
      return new ListWebsiteMessagesParams(new LinkedHashMap<>(query));
    }
  }
}
