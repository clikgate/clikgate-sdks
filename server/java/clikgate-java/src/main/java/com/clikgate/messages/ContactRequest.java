package com.clikgate.messages;

/** What a {@link ContactFunction} gets. */
public final class ContactRequest {
  private final String customerId;
  private final MessageChannel<?> channel;

  ContactRequest(String customerId, MessageChannel<?> channel) {
    this.customerId = customerId;
    this.channel = channel;
  }

  /** Your own ID of the customer. */
  public String getCustomerId() {
    return customerId;
  }

  public MessageChannel<?> getChannel() {
    return channel;
  }

  /** Without the customer ID: this is what ends up in a log. */
  @Override
  public String toString() {
    return "ContactRequest{channel=" + channel + "}";
  }
}
