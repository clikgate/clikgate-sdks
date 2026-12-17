package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** Every discount code list ({@code object} {@code list}; not paged). */
public final class DiscountCodeListList extends WireObject {
  private final List<DiscountCodeList> data;

  public DiscountCodeListList(@Nullable Map<String, ?> fields) {
    super(fields);
    this.data = objects("data", DiscountCodeList::new);
  }

  public List<DiscountCodeList> getData() {
    return data;
  }
}
