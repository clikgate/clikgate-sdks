package com.clikgate;

import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The period (and, for {@code results} and {@code performance}, the version) of a flow or website message report:
 * {@link Flows#results}, {@link Flows#performance}, {@link Flows#abTests}, {@link Flows#breakdown},
 * {@link Flows#export}, {@link WebsiteMessages#results} and {@link WebsiteMessages#abBreakdown}. Dates are days in your
 * organisation's time zone; the default period is the last 30 days. Only the fields you set are sent.
 *
 * <pre>{@code
 * FlowReportParams.builder().from(LocalDate.of(2026, 11, 17)).to(LocalDate.of(2026, 12, 16)).build();
 * FlowReportParams.builder().report("steps").build();   // flows().export
 * }</pre>
 */
public final class FlowReportParams {
  private final Map<String, Object> query;

  private FlowReportParams(Map<String, Object> query) {
    this.query = query;
  }

  public static Builder builder() {
    return new Builder();
  }

  /** The default period. */
  public static FlowReportParams none() {
    return builder().build();
  }

  Map<String, Object> query() {
    return new LinkedHashMap<>(query);
  }

  /** Builder for {@link FlowReportParams}. */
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

    /** One version ({@code flv_…}) instead of every version ({@code results} and {@code performance}). */
    public Builder versionId(@Nullable String versionId) {
      return value("version_id", versionId);
    }

    /** The period's first day. */
    public Builder from(@Nullable LocalDate from) {
      return value("from", from == null ? null : from.toString());
    }

    /** {@link #from(LocalDate)} as {@code YYYY-MM-DD}. */
    public Builder from(@Nullable String from) {
      return value("from", from);
    }

    /** The period's last day. */
    public Builder to(@Nullable LocalDate to) {
      return value("to", to == null ? null : to.toString());
    }

    /** {@link #to(LocalDate)} as {@code YYYY-MM-DD}. */
    public Builder to(@Nullable String to) {
      return value("to", to);
    }

    /** {@code flows().export} only: {@code results} (default), {@code steps} or {@code ab_tests}. */
    public Builder report(@Nullable String report) {
      return value("report", report);
    }

    public FlowReportParams build() {
      return new FlowReportParams(new LinkedHashMap<>(query));
    }
  }
}
