package com.clikgate.model;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The object of {@code flow.action} ({@code object} {@code flow_action}): what a flow's "Tell your server" step sends.
 * Don't log {@link #getDetails()} or {@link #getCustomerId()}.
 */
public final class FlowAction extends WireObject {
  public FlowAction(@Nullable Map<String, ?> fields) {
    super(withNullables(fields));
  }

  /** {@code event_name} and {@code customer_id} are always there: null when the event leaves them out. */
  private static Map<String, @Nullable Object> withNullables(@Nullable Map<String, ?> fields) {
    Map<String, @Nullable Object> m = fields == null ? new LinkedHashMap<>() : new LinkedHashMap<String, @Nullable Object>(fields);
    if (!m.containsKey("event_name")) {
      m.put("event_name", null);
    }
    if (!m.containsKey("customer_id")) {
      m.put("customer_id", null);
    }
    return m;
  }

  /** The name the step gives the request, or null. */
  public @Nullable String getEventName() {
    return string("event_name");
  }

  public @Nullable String getFlowId() {
    return string("flow_id");
  }

  public @Nullable String getStepId() {
    return string("step_id");
  }

  public @Nullable String getEntryId() {
    return string("entry_id");
  }

  /** The values the step sends, as given. */
  public Map<String, @Nullable Object> getDetails() {
    return mapOrEmpty("details");
  }

  public @Nullable Boolean getInQuietHours() {
    return bool("in_quiet_hours");
  }

  /** True when sent from a test-mode flow. */
  public @Nullable Boolean getTest() {
    return bool("test");
  }

  /** Null when the person isn't an identified customer, and in private mode. */
  public @Nullable String getCustomerId() {
    return string("customer_id");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }

  /** Leaves out {@code details} and {@code customer_id}, so logging the object never shows them. */
  @Override
  public String toString() {
    Map<String, @Nullable Object> shown = new LinkedHashMap<>(toMap());
    if (shown.containsKey("details")) {
      shown.put("details", "[redacted]");
    }
    if (shown.containsKey("customer_id")) {
      shown.put("customer_id", "[redacted]");
    }
    return "FlowAction" + shown;
  }
}
