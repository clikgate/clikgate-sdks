package com.clikgate.messages;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Gives the values of the variables a message needs, by name. A value is a text or a whole number: write a decimal, a
 * date or an amount out yourself. A name that is missing (or null) takes the fallback your team wrote.
 *
 * <p>It runs on a thread of its own and may take {@code valuesTimeout}; it can be called several times at once.
 */
@FunctionalInterface
public interface ValuesFunction {
  @Nullable Map<String, ?> values(ValuesRequest request) throws Exception;
}
