package com.clikgate.messages;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * One message to send: an {@link EmailMessage}, an {@link SmsMessage} or a {@link PushMessage}. {@code toString()} shows
 * its ID and channel only, so a message in a log line gives nothing away.
 */
public abstract class Message {
  private final SendRequest request;
  private final @Nullable Object contact;

  Message(SendRequest request, @Nullable Object contact) {
    this.request = request;
    this.contact = contact;
  }

  /**
   * The request's ID ({@code srq_…}). It never changes for one message: give it to a provider that takes an idempotency
   * key, and use it in {@link Messages#reportDelivery}.
   */
  public String getId() {
    return request.id;
  }

  public MessageChannel<?> getChannel() {
    return request.channel;
  }

  /** Your own ID of the customer. */
  public String getCustomerId() {
    return request.customerId;
  }

  /** False for a Test request. */
  public boolean isLivemode() {
    return request.livemode;
  }

  public @Nullable String getFlowId() {
    return request.flowId;
  }

  public @Nullable String getStepId() {
    return request.stepId;
  }

  /** {@code marketing} or {@code service}. */
  public @Nullable String getPurpose() {
    return request.purpose;
  }

  /** When the message is too late to send (RFC 3339). The SDK has looked at it already. */
  public String getExpiresAt() {
    return request.expiresAt;
  }

  /** What your {@link ContactFunction} returned (out of its {@code Optional}); null without one. */
  public @Nullable Object getContact() {
    return contact;
  }

  /** {@link #getContact()} when it is a text (an address, a phone number), else null. */
  public @Nullable String getContactText() {
    return contact instanceof CharSequence ? contact.toString() : null;
  }

  /** The content as the wire has it. */
  abstract Map<String, @Nullable Object> contentMap();

  @Override
  public final String toString() {
    return "Message{id=" + Text.shownId(request.id) + ", channel=" + request.channel + "}";
  }
}
