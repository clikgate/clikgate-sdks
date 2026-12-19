package com.clikgate.messages;

import org.jspecify.annotations.Nullable;

/**
 * A variable of {@link Messages#fill(String, java.util.Map, FillOptions)}.
 *
 * <pre>{@code
 * FillVariable.text("first_name").fallback("there");
 * FillVariable.link("unsubscribe_url");
 * FillVariable.text("coupon_code").clikgateValue("SAVE10");   // the value is here, not in the map
 * }</pre>
 */
public final class FillVariable {
  final String name;
  final boolean link;
  /** The value comes from the values your server gives; else it is {@link #value}. */
  final boolean server;
  final @Nullable String fallback;
  final @Nullable Object value;

  FillVariable(String name, boolean link, boolean server, @Nullable String fallback, @Nullable Object value) {
    this.name = name;
    this.link = link;
    this.server = server;
    this.fallback = fallback;
    this.value = value;
  }

  /** A text: a name, a date, an amount you have written out. */
  public static FillVariable text(String name) {
    return new FillVariable(name, false, true, null, null);
  }

  /** A web address ({@code https://…}). It never takes a fallback. */
  public static FillVariable link(String name) {
    return new FillVariable(name, true, true, null, null);
  }

  /** Used when the value is missing. Without one (null), the content can't be filled without a value. */
  public FillVariable fallback(@Nullable String fallback) {
    return new FillVariable(name, link, server, fallback, value);
  }

  /** The value itself, for a variable that Clikgate fills: the map of values isn't asked. */
  public FillVariable clikgateValue(@Nullable String value) {
    return new FillVariable(name, link, false, fallback, value);
  }

  public String getName() {
    return name;
  }

  @Override
  public String toString() {
    return "FillVariable{name=" + name + "}";
  }
}
