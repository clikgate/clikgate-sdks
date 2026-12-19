package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** What Clikgate took of a list of {@code messages().reportOptOuts(…)} or {@code reportDelivery(…)}, and what it refused. */
public final class MessageReportResult extends WireObject {
  public MessageReportResult(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public long getAccepted() {
    return longOrZero("accepted");
  }

  public List<RejectedItem> getRejected() {
    return objects("rejected", RejectedItem::new);
  }

  /** An item that was refused. */
  public static final class RejectedItem extends WireObject {
    public RejectedItem(@Nullable Map<String, ?> fields) {
      super(fields);
    }

    /** Its place in the list you sent, from 0. */
    public long getIndex() {
      return longOrZero("index");
    }

    /** Why. A string: new values may be added. */
    public @Nullable String getCode() {
      return string("code");
    }
  }
}
