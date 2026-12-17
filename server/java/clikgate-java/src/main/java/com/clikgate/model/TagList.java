package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The tags in use, most used first (up to 200). */
public final class TagList extends WireObject {
  private final List<TagCount> data;

  public TagList(@Nullable Map<String, ?> fields) {
    super(fields);
    this.data = objects("data", TagCount::new);
  }

  public List<TagCount> getData() {
    return data;
  }
}
