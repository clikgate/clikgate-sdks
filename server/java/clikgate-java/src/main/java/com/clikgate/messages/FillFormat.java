package com.clikgate.messages;

import com.clikgate.internal.ErrorMapper;
import org.jspecify.annotations.Nullable;

/** Where a filled content goes. There is no default: a text put into HTML must be escaped. */
public enum FillFormat {
  /** Into HTML, as text or in a quoted attribute: every value is escaped. */
  HTML("html"),
  /** Plain text of any number of lines: an SMS, the text part of an email. */
  TEXT("text"),
  /** One line of plain text: a subject, a title, a name. */
  LINE("line");

  private final String wire;

  FillFormat(String wire) {
    this.wire = wire;
  }

  /** {@code html}, {@code text} or {@code line}. */
  public String getValue() {
    return wire;
  }

  /** {@code html}, {@code text} or {@code line}. Throws {@code invalid_argument} for another text. */
  public static FillFormat of(@Nullable String value) {
    for (FillFormat format : values()) {
      if (format.wire.equals(value)) return format;
    }
    throw ErrorMapper.local("invalid_argument", "Say where the content goes: format 'html', 'text' or 'line'.", "format");
  }

  @Override
  public String toString() {
    return wire;
  }
}
