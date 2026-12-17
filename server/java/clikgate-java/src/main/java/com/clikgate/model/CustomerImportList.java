package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The 20 newest customer imports ({@code object} {@code list}; not paged). */
public final class CustomerImportList extends WireObject {
  private final List<CustomerImport> data;

  public CustomerImportList(@Nullable Map<String, ?> fields) {
    super(fields);
    this.data = objects("data", CustomerImport::new);
  }

  public List<CustomerImport> getData() {
    return data;
  }
}
