package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The fields of {@link Customers#list(ListCustomersParams)} and {@link Customers#listPage(ListCustomersParams)}. Only
 * the fields you set are sent, in the request body.
 *
 * <pre>{@code
 * ListCustomersParams.builder().filters(CustomerFilters.builder().status("repeat").build()).sort("-paid_minor").limit(50).build();
 * }</pre>
 */
public final class ListCustomersParams {
  private final Map<String, Object> body;

  private ListCustomersParams(Map<String, Object> body) {
    this.body = body;
  }

  public static Builder builder() {
    return new Builder();
  }

  /** No filters: every customer. */
  public static ListCustomersParams none() {
    return builder().build();
  }

  Map<String, Object> wire(@Nullable String cursor) {
    Map<String, Object> out = new LinkedHashMap<>(body);
    if (cursor != null) {
      out.put("cursor", cursor);
    }
    return out;
  }

  /** Builder for {@link ListCustomersParams}. */
  public static final class Builder {
    private final Map<String, Object> body = new LinkedHashMap<>();

    Builder() {}

    private Builder value(String key, @Nullable Object value) {
      if (value == null) {
        body.remove(key);
      } else {
        body.put(key, value);
      }
      return this;
    }

    /** One customer by your customer ID (an exact match; the only search). Sent in the body. */
    public Builder customerId(@Nullable String customerId) {
      return value("customer_id", customerId);
    }

    public Builder filters(@Nullable CustomerFilters filters) {
      return value("filters", filters == null ? null : filters.wire());
    }

    /** Start from a saved view ({@code ctv_…}). */
    public Builder viewId(@Nullable String viewId) {
      return value("view_id", viewId);
    }

    /**
     * {@code -last_activity_at} (the default), {@code last_activity_at}, {@code -first_seen_at}, {@code first_seen_at},
     * {@code -paid_minor}, {@code paid_minor}, {@code -payments_count} or {@code payments_count}.
     */
    public Builder sort(@Nullable String sort) {
      return value("sort", sort);
    }

    /** 1-100 per page (default 25). */
    public Builder limit(@Nullable Integer limit) {
      return value("limit", limit);
    }

    /** A page's {@code getNextCursor()}, for {@link Customers#listPage(ListCustomersParams)}. */
    public Builder cursor(@Nullable String cursor) {
      return value("cursor", cursor);
    }

    public ListCustomersParams build() {
      return new ListCustomersParams(new LinkedHashMap<>(body));
    }
  }
}
