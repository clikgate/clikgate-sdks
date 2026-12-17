package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One category value of a website message A/B breakdown. */
public final class WebsiteBreakdownRow extends WireObject {
  public WebsiteBreakdownRow(@Nullable Map<String, ?> fields) {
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

  public List<WebsiteBreakdownPath> getPaths() {
    return objects("paths", WebsiteBreakdownPath::new);
  }
}
