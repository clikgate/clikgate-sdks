package com.clikgate.messages;

import com.clikgate.exception.ConfigurationException;
import java.time.Duration;

/**
 * The options of {@code clikgate.messages()}. Every one is optional.
 *
 * <pre>{@code
 * Clikgate.builder().messages(m -> m.variableStyle(VariableStyle.PERCENT).sendTimeout(Duration.ofSeconds(30))).build();
 * }</pre>
 */
public final class MessagesOptions {
  private static final Duration MAX_VALUES_TIMEOUT = Duration.ofSeconds(30);
  private static final Duration MAX_SEND_TIMEOUT = Duration.ofSeconds(600);

  VariableStyle variableStyle = VariableStyle.DOUBLE_BRACES;
  Duration valuesTimeout = Duration.ofSeconds(2);
  Duration sendTimeout = Duration.ofSeconds(60);
  int concurrency = 5;

  public MessagesOptions() {}

  MessagesOptions(MessagesOptions other) {
    this.variableStyle = other.variableStyle;
    this.valuesTimeout = other.valuesTimeout;
    this.sendTimeout = other.sendTimeout;
    this.concurrency = other.concurrency;
  }

  /** How variables are written in the content your server gets (default {@code {{ }}}). */
  public MessagesOptions variableStyle(VariableStyle style) {
    if (style == null) throw invalid("messages.variableStyle must be set.");
    this.variableStyle = style;
    return this;
  }

  /** {@link #variableStyle(VariableStyle)} as a text: {@code {{ }}}, {@code { }}, {@code *| |*} or {@code % %}. */
  public MessagesOptions variableStyle(String style) {
    VariableStyle found = VariableStyle.find(style);
    if (found == null) throw invalid("messages.variableStyle must be '{{ }}', '{ }', '*| |*' or '% %'.");
    this.variableStyle = found;
    return this;
  }

  /** How long your {@link ValuesFunction} may take (default 2 s, at most 30 s). */
  public MessagesOptions valuesTimeout(Duration timeout) {
    this.valuesTimeout = timeout;
    return this;
  }

  /** How long a send function may take (default 60 s, at most 600 s). */
  public MessagesOptions sendTimeout(Duration timeout) {
    this.sendTimeout = timeout;
    return this;
  }

  /** How many requests are handled at the same time on the connection, 1 to 20 (default 5). */
  public MessagesOptions concurrency(int concurrency) {
    this.concurrency = concurrency;
    return this;
  }

  /** A checked copy. */
  MessagesOptions checked() {
    time("valuesTimeout", valuesTimeout, MAX_VALUES_TIMEOUT);
    time("sendTimeout", sendTimeout, MAX_SEND_TIMEOUT);
    if (concurrency < 1 || concurrency > 20) throw invalid("messages.concurrency must be a whole number from 1 to 20.");
    return new MessagesOptions(this);
  }

  private static void time(String name, Duration value, Duration max) {
    if (value == null || value.isNegative() || value.isZero() || value.compareTo(max) > 0) {
      throw invalid("messages." + name + " must be more than 0 and at most " + max.getSeconds() + " seconds.");
    }
  }

  static ConfigurationException invalid(String message) {
    return new ConfigurationException(message, "invalid_option", null, null, "messages", null, null);
  }
}
