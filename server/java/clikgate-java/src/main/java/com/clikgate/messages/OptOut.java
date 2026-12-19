package com.clikgate.messages;

import com.clikgate.internal.Dates;
import com.clikgate.internal.Requester;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * One opt-out, or opt-in, of {@link Messages#reportOptOuts}.
 *
 * <pre>{@code
 * OptOut.builder().customerId(user.getId()).channel(MessageChannel.EMAIL).at(user.getUnsubscribedAt()).build();
 * }</pre>
 */
public final class OptOut {
  final @Nullable String customerId;
  final @Nullable MessageChannel<?> channel;
  final boolean optedOut;
  final @Nullable String at;

  private OptOut(Builder b) {
    this.customerId = b.customerId;
    this.channel = b.channel;
    this.optedOut = b.optedOut;
    this.at = b.at;
  }

  public static Builder builder() {
    return new Builder();
  }

  /** It always says when the choice was made: a retry that arrives late must not undo a newer one. */
  Map<String, Object> wire(String now) {
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("customer_id", Requester.requireId(customerId, "customer_id"));
    if (channel == null) throw MessageChannel.unknown();
    out.put("channel", channel.getValue());
    out.put("opted_out", optedOut);
    out.put("at", at != null ? at : now);
    return out;
  }

  /** Without the customer ID. */
  @Override
  public String toString() {
    return "OptOut{channel=" + channel + ", optedOut=" + optedOut + "}";
  }

  /** Builder for {@link OptOut}. */
  public static final class Builder {
    private @Nullable String customerId;
    private @Nullable MessageChannel<?> channel;
    private boolean optedOut = true;
    private @Nullable String at;

    Builder() {}

    /** Your own ID of the customer. */
    public Builder customerId(@Nullable String customerId) {
      this.customerId = customerId;
      return this;
    }

    public Builder channel(@Nullable MessageChannel<?> channel) {
      this.channel = channel;
      return this;
    }

    /** False for an opt-in: the customer wants messages on the channel again (default true). */
    public Builder optedOut(boolean optedOut) {
      this.optedOut = optedOut;
      return this;
    }

    /** When the person chose. Default: when you call the client with it. */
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

    public OptOut build() {
      return new OptOut(this);
    }
  }
}
