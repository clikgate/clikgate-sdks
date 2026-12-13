package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One page of {@code customers().listPage}: the customers, the columns this organisation has and {@code private_mode}. */
public final class CustomerPage extends WireObject {
  private final List<Customer> data;

  public CustomerPage(@Nullable Map<String, ?> fields) {
    super(fields);
    this.data = objects("data", Customer::new);
  }

  public List<Customer> getData() {
    return data;
  }

  public boolean hasMore() {
    return Boolean.TRUE.equals(bool("has_more"));
  }

  /** Pass it as the next page's cursor; null on the last page. */
  public @Nullable String getNextCursor() {
    return string("next_cursor");
  }

  /** The columns this organisation has (no app columns without an app). */
  public List<String> getColumns() {
    return strings("columns");
  }

  public boolean isPrivateMode() {
    return Boolean.TRUE.equals(bool("private_mode"));
  }
}
