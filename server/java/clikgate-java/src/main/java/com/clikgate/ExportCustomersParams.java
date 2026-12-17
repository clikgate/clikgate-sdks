package com.clikgate;

import com.clikgate.model.ExportColumn;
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
 * ExportCustomersParams.builder()
 *     .filters(CustomerFilters.builder().status("repeat").tag("vip").build())
 *     .columns(ExportColumn.CUSTOMER_ID, ExportColumn.STATUS, ExportColumn.PAID_SO_FAR_MINOR, ExportColumn.CURRENCY)
 *     .build();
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
     * 1-30 columns as wire strings, in order (default {@code customer_id}, {@code status}, {@code first_channel},
     * {@code confirmed_payments}, {@code paid_so_far_minor}, {@code currency}). {@link ExportColumn} lists every
     * column; prefer {@link #columns(ExportColumn...)}.
     */
    public Builder columns(@Nullable List<String> columns) {
      return value("columns", columns == null ? null : new ArrayList<>(columns));
    }

    /** {@link #columns(List)} as arguments. */
    public Builder columns(String... columns) {
      return columns(Arrays.asList(columns));
    }

    /** 1-30 columns, in order; each is sent as its wire value. */
    public Builder columns(ExportColumn... columns) {
      List<String> wire = new ArrayList<>();
      for (ExportColumn c : columns) {
        wire.add(c.getValue());
      }
      return columns(wire);
    }

    public ExportCustomersParams build() {
      return new ExportCustomersParams(new LinkedHashMap<>(body));
    }
  }
}
