package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One category value of an A/B test breakdown. */
public final class AbCategoryRow extends WireObject {
  public AbCategoryRow(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getValue() {
    return string("value");
  }

  public @Nullable String getLabel() {
    return string("label");
  }

  public @Nullable String getVerdict() {
    return string("verdict");
  }

  public List<AbCategoryPath> getPaths() {
    return objects("paths", AbCategoryPath::new);
  }
}
