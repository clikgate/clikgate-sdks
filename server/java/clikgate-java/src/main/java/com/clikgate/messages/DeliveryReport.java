package com.clikgate.messages;

import com.clikgate.internal.Dates;
import com.clikgate.internal.Requester;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * What your provider said later about one message, for {@link Messages#reportDelivery}.
 *
 * <pre>{@code
 * DeliveryReport.builder().id(message.getId()).status(DeliveryReport.DELIVERED).at(Instant.now()).build();
 * }</pre>
 */
public final class DeliveryReport {
  public static final String SENT = "sent";
  public static final String DELIVERED = "delivered";
  public static final String OPENED = "opened";
  public static final String CLICKED = "clicked";
  public static final String BOUNCED = "bounced";
  public static final String FAILED = "failed";
  public static final String UNSUBSCRIBED = "unsubscribed";

  final @Nullable String id;
  final @Nullable String status;
  final @Nullable String at;

  private DeliveryReport(Builder b) {
    this.id = b.id;
    this.status = b.status;
    this.at = b.at;
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, Object> wire() {
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("id", Requester.requireId(id, "id"));
    out.put("status", Requester.requireId(status, "status"));
    if (at != null) out.put("at", at);
    return out;
  }

  @Override
  public String toString() {
    return "DeliveryReport{id=" + (id == null ? null : Text.shownId(id)) + ", status=" + status + "}";
  }

  /** Builder for {@link DeliveryReport}. */
  public static final class Builder {
    private @Nullable String id;
    private @Nullable String status;
    private @Nullable String at;

    Builder() {}

    /** The message's ID ({@code srq_…}, {@link Message#getId()}). */
    public Builder id(@Nullable String id) {
      this.id = id;
      return this;
    }

    /**
     * {@link #SENT}, {@link #DELIVERED}, {@link #OPENED}, {@link #CLICKED}, {@link #BOUNCED}, {@link #FAILED} or
     * {@link #UNSUBSCRIBED}.
     */
    public Builder status(@Nullable String status) {
      this.status = status;
      return this;
    }

    /** When it happened. Default: when Clikgate gets it. */
    public Builder at(@Nullable Instant at) {
      this.at = at == null ? null : Dates.format(at);
      return this;
    }

    /** {@link #at(Instant)} */
    public Builder at(@Nullable OffsetDateTime at) {
      this.at = at == null ? null : Dates.format(at);
      return this;
    }

    /** {@link #at(Instant)} as an RFC 3339 text. */
    public Builder at(@Nullable String at) {
      this.at = at;
      return this;
    }

    public DeliveryReport build() {
      return new DeliveryReport(this);
    }
  }
}
