package com.clikgate.messages;

import org.jspecify.annotations.Nullable;

/** A variable your server fills: its name, and what it is for your team in the flow editor. Never a value. */
public final class MessageVariable {
  final @Nullable String name;
  final @Nullable String description;

  private MessageVariable(@Nullable String name, @Nullable String description) {
    this.name = name;
    this.description = description;
  }

  /** @param name a letter, then up to 39 letters, digits or {@code _} */
  public static MessageVariable of(String name) {
    return new MessageVariable(name, null);
  }

  /**
   * @param name a letter, then up to 39 letters, digits or {@code _}
   * @param description what it is, at most 120 characters
   */
  public static MessageVariable of(String name, @Nullable String description) {
    return new MessageVariable(name, description);
  }

  public @Nullable String getName() {
    return name;
  }

  public @Nullable String getDescription() {
    return description;
  }

  @Override
  public String toString() {
    return "MessageVariable{name=" + name + "}";
  }
}
