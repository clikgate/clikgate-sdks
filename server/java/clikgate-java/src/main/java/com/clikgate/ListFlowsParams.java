package com.clikgate;

import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The filters of {@link Flows#list(ListFlowsParams)} and {@link Flows#listPage(ListFlowsParams)}. Only the fields you
 * set are sent.
 *
 * <pre>{@code
 * ListFlowsParams.builder().status("live").q("welcome").from(LocalDate.of(2026, 11, 1)).limit(50).build();
 * }</pre>
 */
public final class ListFlowsParams {
  private final Map<String, Object> query;

  private ListFlowsParams(Map<String, Object> query) {
    this.query = query;
  }

  public static Builder builder() {
    return new Builder();
  }

  /** Every flow, the default page size and period. */
  public static ListFlowsParams none() {
    return builder().build();
  }

  Map<String, Object> query(@Nullable String startingAfter) {
    Map<String, Object> q = new LinkedHashMap<>(query);
    if (startingAfter != null) {
      q.put("starting_after", startingAfter);
    }
    return q;
  }

  /** Builder for {@link ListFlowsParams}. */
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

    /** {@code draft}, {@code waiting_for_approval}, {@code live}, {@code paused} or {@code archived}. */
    public Builder status(@Nullable String status) {
      return value("status", status);
    }

    /** Flows whose name contains this text, in any case (1 to 100 characters). */
    public Builder q(@Nullable String q) {
      return value("q", q);
    }

    /** The period's first day for the totals, in your organisation's time zone (default: 30 days ago). */
    public Builder from(@Nullable LocalDate from) {
      return value("from", from == null ? null : from.toString());
    }

    /** {@link #from(LocalDate)} as {@code YYYY-MM-DD}. */
    public Builder from(@Nullable String from) {
      return value("from", from);
    }

    /** The period's last day (default: today). */
    public Builder to(@Nullable LocalDate to) {
      return value("to", to == null ? null : to.toString());
    }

    /** {@link #to(LocalDate)} as {@code YYYY-MM-DD}. */
    public Builder to(@Nullable String to) {
      return value("to", to);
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

    public ListFlowsParams build() {
      return new ListFlowsParams(new LinkedHashMap<>(query));
    }
  }
}
