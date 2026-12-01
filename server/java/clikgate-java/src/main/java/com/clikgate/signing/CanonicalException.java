package com.clikgate.signing;

/**
 * A text that isn't canonical JSON, or a value that has no canonical form. {@link #getCode()} is one of
 * {@code too_large}, {@code invalid_unicode}, {@code too_deep}, {@code unexpected_character}, {@code unexpected_end},
 * {@code invalid_number}, {@code invalid_string}, {@code invalid_key}, {@code duplicate_key}, {@code unsorted_keys},
 * {@code unsupported_value}.
 */
public final class CanonicalException extends RuntimeException {
  private static final long serialVersionUID = 1L;

  private final String code;
  private final int offset;

  public CanonicalException(String code, int offset) {
    super(offset >= 0 ? "not canonical JSON: " + code + " at " + offset : "not canonical JSON: " + code);
    this.code = code;
    this.offset = offset;
  }

  public String getCode() {
    return code;
  }

  /** Where in the text (UTF-16 units from the start), or -1 when the error isn't about a position. */
  public int getOffset() {
    return offset;
  }
}
