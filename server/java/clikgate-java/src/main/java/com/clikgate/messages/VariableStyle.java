package com.clikgate.messages;

import com.clikgate.internal.ErrorMapper;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/** How a variable is written in the content your server gets. */
public enum VariableStyle {
  /** {@code {{first_name}}} (the default). */
  DOUBLE_BRACES("{{ }}", "\\{\\{[ \\t]*", "[ \\t]*\\}\\}"),
  /** {@code {first_name}} */
  BRACES("{ }", "\\{[ \\t]*", "[ \\t]*\\}"),
  /** {@code *|first_name|*} */
  STARS("*| |*", "\\*\\|[ \\t]*", "[ \\t]*\\|\\*"),
  /** {@code %first_name%} */
  PERCENT("% %", "%", "%");

  private final String wire;
  /** The variables of this style in a content: the name is group 1. ASCII only. */
  final Pattern pattern;

  VariableStyle(String wire, String open, String close) {
    this.wire = wire;
    this.pattern = Pattern.compile(open + "([A-Za-z][A-Za-z0-9_]{0,39})" + close);
  }

  /** {@code {{ }}}, {@code { }}, {@code *| |*} or {@code % %}. */
  public String getValue() {
    return wire;
  }

  static @Nullable VariableStyle find(@Nullable Object value) {
    for (VariableStyle style : values()) {
      if (style.wire.equals(value)) return style;
    }
    return null;
  }

  /** The style as it is written in the docs and the dashboard. Throws {@code invalid_argument} for another text. */
  public static VariableStyle of(String value) {
    VariableStyle style = find(value);
    if (style == null) throw ErrorMapper.local("invalid_argument", "The style must be '{{ }}', '{ }', '*| |*' or '% %'.", "style");
    return style;
  }

  @Override
  public String toString() {
    return wire;
  }
}
