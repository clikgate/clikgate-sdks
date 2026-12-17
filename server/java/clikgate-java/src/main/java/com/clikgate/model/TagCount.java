package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One tag in use and how many customers have it. */
public final class TagCount extends WireObject {
  public TagCount(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getTag() {
    return string("tag");
  }

  /** Customers with the tag; null when fewer than 10. */
  public @Nullable Long getCustomers() {
    return longNumber("customers");
  }

  /** {@code "1,204 customers"} or {@code "Fewer than 10"}. */
  public @Nullable String getCustomersText() {
    return string("customers_text");
  }
}
