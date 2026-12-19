package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The opt-outs of one customer ({@code object} {@code message_opt_out_status}): true where the person opted out. */
public final class MessageOptOutStatus extends WireObject {
  public MessageOptOutStatus(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public boolean isEmail() {
    return Boolean.TRUE.equals(bool("email"));
  }

  public boolean isSms() {
    return Boolean.TRUE.equals(bool("sms"));
  }

  public boolean isPush() {
    return Boolean.TRUE.equals(bool("push"));
  }
}
