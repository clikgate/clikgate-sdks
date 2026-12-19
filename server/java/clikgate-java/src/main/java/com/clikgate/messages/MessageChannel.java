package com.clikgate.messages;

import com.clikgate.internal.ErrorMapper;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import org.jspecify.annotations.Nullable;

/**
 * Where a message goes: {@link #EMAIL}, {@link #SMS} or {@link #PUSH}. The type says what a send function of the channel
 * gets.
 *
 * @param <M> the message of this channel
 */
public final class MessageChannel<M extends Message> {
  public static final MessageChannel<EmailMessage> EMAIL = new MessageChannel<>("email");
  public static final MessageChannel<SmsMessage> SMS = new MessageChannel<>("sms");
  public static final MessageChannel<PushMessage> PUSH = new MessageChannel<>("push");

  /** The channels, in the order they are named to Clikgate. */
  static final List<MessageChannel<?>> ALL = Collections.unmodifiableList(Arrays.<MessageChannel<?>>asList(EMAIL, SMS, PUSH));

  private final String value;

  private MessageChannel(String value) {
    this.value = value;
  }

  /** {@code email}, {@code sms} or {@code push}. */
  public String getValue() {
    return value;
  }

  static @Nullable MessageChannel<?> find(@Nullable Object value) {
    for (MessageChannel<?> channel : ALL) {
      if (channel.value.equals(value)) return channel;
    }
    return null;
  }

  /** {@code email}, {@code sms} or {@code push}. Throws {@code invalid_channel} for another text. */
  public static MessageChannel<?> of(@Nullable String value) {
    MessageChannel<?> channel = find(value);
    if (channel == null) throw unknown();
    return channel;
  }

  static com.clikgate.exception.InvalidRequestException unknown() {
    return ErrorMapper.local("invalid_channel", "The channel must be 'email', 'sms' or 'push'.", "channel");
  }

  @Override
  public String toString() {
    return value;
  }
}
