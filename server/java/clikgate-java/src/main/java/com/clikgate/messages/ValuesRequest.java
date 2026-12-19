package com.clikgate.messages;

import java.util.List;

/** What a {@link ValuesFunction} gets: whose values, and which names the message uses. */
public final class ValuesRequest {
  private final String customerId;
  private final List<String> needed;
  private final MessageChannel<?> channel;

  ValuesRequest(String customerId, List<String> needed, MessageChannel<?> channel) {
    this.customerId = customerId;
    this.needed = needed;
    this.channel = channel;
  }

  /** Your own ID of the customer. */
  public String getCustomerId() {
    return customerId;
  }

  /** The names this message uses, read-only. */
  public List<String> getNeeded() {
    return needed;
  }

  public MessageChannel<?> getChannel() {
    return channel;
  }

  /** Without the customer ID: this is what ends up in a log. */
  @Override
  public String toString() {
    return "ValuesRequest{needed=" + needed + ", channel=" + channel + "}";
  }
}
