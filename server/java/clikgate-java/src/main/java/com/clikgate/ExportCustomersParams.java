package com.clikgate;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The fields of {@link Customers#export(ExportCustomersParams)}: the list as the Customer Trail shows it. Only the
 * fields you set are sent, in the request body.
 *
 * <pre>{@code
 * ExportCustomersParams.builder().filters(CustomerFilters.builder().status("repeat").build()).columns("customer_id", "status", "paid_so_far_minor", "currency").build();
 * }</pre>
 */
public final class ExportCustomersParams {
  private final Map<String, Object> body;

  private ExportCustomersParams(Map<String, Object> body) {
    this.body = body;
  }

  public static Builder builder() {
    return new Builder();
  }

  /** The standard columns, every customer. */
  public static ExportCustomersParams none() {
    return builder().build();
  }

  Map<String, Object> wire() {
    return new LinkedHashMap<>(body);
  }

  /** Builder for {@link ExportCustomersParams}. */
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

    /** One customer by your customer ID (an exact match). Sent in the body. */
    public Builder customerId(@Nullable String customerId) {
      return value("customer_id", customerId);
    }

    /** On top of the saved view's filters. */
    public Builder filters(@Nullable CustomerFilters filters) {
      return value("filters", filters == null ? null : filters.wire());
    }

    /** Start from a saved view ({@code ctv_…}). */
    public Builder viewId(@Nullable String viewId) {
      return value("view_id", viewId);
    }

    /**
     * 1-30 columns, in order (default {@code customer_id}, {@code status}, {@code first_channel},
     * {@code confirmed_payments}, {@code paid_so_far_minor}, {@code currency}). Also {@code first_campaign_id},
     * {@code first_link_id}, {@code first_partner_id}, {@code referred}, {@code referrer_id}, {@code first_seen_at},
     * {@code identified_at}, {@code app_installed}, {@code app_platform}, {@code app_language}, {@code country},
     * {@code first_payment_at}, {@code last_payment_at}, {@code goals_reached} and {@code last_activity_at}.
     */
    public Builder columns(@Nullable List<String> columns) {
      return value("columns", columns == null ? null : new ArrayList<>(columns));
    }

    /** {@link #columns(List)} as arguments. */
    public Builder columns(String... columns) {
      return columns(Arrays.asList(columns));
    }

    public ExportCustomersParams build() {
      return new ExportCustomersParams(new LinkedHashMap<>(body));
    }
  }
}
