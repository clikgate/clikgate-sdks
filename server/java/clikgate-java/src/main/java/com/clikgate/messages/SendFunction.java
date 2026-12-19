package com.clikgate.messages;

import org.jspecify.annotations.Nullable;

/**
 * Sends one message through your provider. Return {@link SendOutcome#accepted()} (or null) when the provider took it,
 * and {@link SendOutcome#retry(String)} only when it is certain that nothing was sent. Throwing means {@code failed},
 * never a second try: the provider may have taken the message.
 *
 * <p>It runs on a thread of its own and may take {@code sendTimeout}; it can be called several times at once.
 *
 * @param <M> {@link EmailMessage}, {@link SmsMessage} or {@link PushMessage}
 */
@FunctionalInterface
public interface SendFunction<M extends Message> {
  @Nullable SendOutcome send(M message) throws Exception;
}
