package com.clikgate.signing;

/**
 * A signing key that can't be read. {@link #getCode()} is one of {@code not_a_key}, {@code secret_key_expected},
 * {@code public_key_expected}, {@code invalid_encoding}, {@code invalid_checksum}, {@code unknown_algorithm},
 * {@code invalid_length}, {@code invalid_key}. The message never contains the key or any part of it.
 */
public final class KeyException extends RuntimeException {
  private static final long serialVersionUID = 1L;

  private final String code;

  public KeyException(String code, String message) {
    super(message);
    this.code = code;
  }

  public String getCode() {
    return code;
  }
}
