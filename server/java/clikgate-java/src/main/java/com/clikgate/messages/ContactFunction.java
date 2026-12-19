package com.clikgate.messages;

import org.jspecify.annotations.Nullable;

/**
 * Finds where a message goes: the address, the number or the push tokens the send function gets as
 * {@link Message#getContact()}. Null, an empty text, an empty list and an empty {@code Optional} mean the customer has
 * none; a {@link SendOutcome} ({@code SendOutcome.skipped(SendOutcome.OPTED_OUT)}) ends the message with it.
 *
 * <p>It runs on a thread of its own and may take 10 seconds; it can be called several times at once.
 */
@FunctionalInterface
public interface ContactFunction {
  @Nullable Object contact(ContactRequest request) throws Exception;
}
