package com.clikgate.model;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One page of {@code flows().listPage} ({@code object} {@code list}), with the period totals. */
public final class FlowPage extends WireObject {
  private final List<FlowListItem> data;

  public FlowPage(@Nullable Map<String, ?> fields) {
    super(fields);
    this.data = objects("data", FlowListItem::new);
  }

  public List<FlowListItem> getData() {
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

  public @Nullable Integer getLiveFlows() {
    return intNumber("live_flows");
  }

  /** Live flows the plan allows; null when agreed with you. */
  public @Nullable Integer getLiveFlowLimit() {
    return intNumber("live_flow_limit");
  }

  public boolean isStopped() {
    return Boolean.TRUE.equals(bool("stopped"));
  }

  public @Nullable LocalDate getPeriodFrom() {
    return localDate("period_from");
  }

  public @Nullable LocalDate getPeriodTo() {
    return localDate("period_to");
  }

  /** Null when 1 to 9 or hidden. */
  public @Nullable Integer getConversions() {
    return intNumber("conversions");
  }

  public @Nullable String getConversionsText() {
    return string("conversions_text");
  }

  /** Confirmed revenue in the period, in minor units. */
  public @Nullable Long getRevenue() {
    return longNumber("revenue");
  }

  public @Nullable String getCurrency() {
    return string("currency");
  }

  /** Each field that is null to protect small groups, with why: {@code fewer_than_10} or {@code withheld}; empty when nothing is hidden. */
  public Map<String, String> getHidden() {
    return hiddenFields("hidden");
  }
}
