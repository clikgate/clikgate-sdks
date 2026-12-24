package com.clikgate.internal;

import org.jspecify.annotations.Nullable;

/**
 * Holds a secret (the API key, an identity secret) out of sight. Its text form says nothing, and the field is
 * {@code transient}, so Java serialisation and the serialisers that read fields (Jackson, Gson) leave it out.
 * {@link #reveal()} hands the value to the code that uses it.
 */
public final class Hidden<T> {
  private final transient @Nullable T value;

  public Hidden(@Nullable T value) {
    this.value = value;
  }

  public @Nullable T reveal() {
    return value;
  }

  @Override
  public String toString() {
    return "<hidden>";
  }
}
