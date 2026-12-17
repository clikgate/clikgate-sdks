package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A website message's published versions ({@code object} {@code list}; not paged). */
public final class WebsiteMessageVersionList extends WireObject {
  private final List<WebsiteMessageVersion> data;

  public WebsiteMessageVersionList(@Nullable Map<String, ?> fields) {
    super(fields);
    this.data = objects("data", WebsiteMessageVersion::new);
  }

  public List<WebsiteMessageVersion> getData() {
    return data;
  }
}
