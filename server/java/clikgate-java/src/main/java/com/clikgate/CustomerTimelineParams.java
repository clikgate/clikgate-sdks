package com.clikgate;

import com.clikgate.internal.Dates;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Options of {@link Customers#timeline(String, CustomerTimelineParams)}.
 *
 * <pre>{@code
 * CustomerTimelineParams.builder().before(page.getNextCursor()).limit(50).build();
 * }</pre>
 */
public final class CustomerTimelineParams {
  private final Map<String, Object> body;

  private CustomerTimelineParams(Map<String, Object> body) {
    this.body = body;
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, Object> wire() {
    return new LinkedHashMap<>(body);
  }

  /** Builder for {@link CustomerTimelineParams}. */
  public static final class Builder {
    private final Map<String, Object> body = new LinkedHashMap<>();

    Builder() {}

    /** Entries before this time: the previous page's {@code getNextCursor()} (sent as given). */
    public Builder before(@Nullable String before) {
      if (before == null) {
        body.remove("before");
      } else {
        body.put("before", before);
      }
      return this;
    }

    public Builder before(@Nullable Instant before) {
      return before(before == null ? null : Dates.format(before));
    }

    public Builder before(@Nullable OffsetDateTime before) {
      return before(before == null ? null : Dates.format(before));
    }

    /** 1-500 (default 100). */
    public Builder limit(@Nullable Integer limit) {
      if (limit == null) {
        body.remove("limit");
      } else {
        body.put("limit", limit);
      }
      return this;
    }

    public CustomerTimelineParams build() {
      return new CustomerTimelineParams(new LinkedHashMap<>(body));
    }
  }
}
