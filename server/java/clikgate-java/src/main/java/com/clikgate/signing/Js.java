package com.clikgate.signing;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Helpers for JSON values as the signing core holds them: {@code null}, {@link Boolean}, {@link Long} (whole numbers),
 * {@link Double} (decimals), {@link String}, {@link List} and {@link Map} (keys in the order read). The comparisons
 * and the key order follow the reference implementation exactly, so every port reports the same things in the same
 * order.
 */
final class Js {
  private Js() {}

  static boolean isObject(@Nullable Object value) {
    return value instanceof Map;
  }

  @SuppressWarnings("unchecked")
  static Map<String, @Nullable Object> object(@Nullable Object value) {
    return (Map<String, @Nullable Object>) value;
  }

  static boolean isArray(@Nullable Object value) {
    return value instanceof List;
  }

  @SuppressWarnings("unchecked")
  static List<@Nullable Object> array(@Nullable Object value) {
    return (List<@Nullable Object>) value;
  }

  static boolean isNumber(@Nullable Object value) {
    return value instanceof Number;
  }

  static boolean isString(@Nullable Object value) {
    return value instanceof String;
  }

  static boolean isBoolean(@Nullable Object value) {
    return value instanceof Boolean;
  }

  /** A JSON number with no fraction (as {@code Number.isInteger}). */
  static boolean isInteger(@Nullable Object value) {
    if (value instanceof Long || value instanceof Integer || value instanceof Short || value instanceof Byte || value instanceof BigInteger) return true;
    if (value instanceof Double || value instanceof Float) {
      double d = ((Number) value).doubleValue();
      return !Double.isInfinite(d) && !Double.isNaN(d) && d == Math.rint(d);
    }
    if (value instanceof BigDecimal) return ((BigDecimal) value).stripTrailingZeros().scale() <= 0;
    return false;
  }

  /** An integer from {@code low} to {@code high}. */
  static boolean isInteger(@Nullable Object value, double low, double high) {
    if (!isInteger(value)) return false;
    double d = ((Number) value).doubleValue();
    return d >= low && d <= high;
  }

  static double number(@Nullable Object value) {
    return ((Number) value).doubleValue();
  }

  static long whole(@Nullable Object value) {
    return (long) ((Number) value).doubleValue();
  }

  /** JavaScript's {@code ===} for JSON values that are not objects or arrays (those compare by identity). */
  static boolean same(@Nullable Object a, @Nullable Object b) {
    if (a == null || b == null) return a == b;
    if (a instanceof Number && b instanceof Number) return ((Number) a).doubleValue() == ((Number) b).doubleValue();
    if (a instanceof String || a instanceof Boolean) return a.equals(b);
    return a == b;
  }

  /** True when the key is an array index ({@code "0"} to {@code "4294967294"}), which JavaScript lists first. */
  private static boolean isIndex(String key) {
    int length = key.length();
    if (length == 0 || length > 10) return false;
    if (length > 1 && key.charAt(0) == '0') return false;
    for (int i = 0; i < length; i++) {
      char c = key.charAt(i);
      if (c < '0' || c > '9') return false;
    }
    return Long.parseLong(key) <= 4294967294L;
  }

  /**
   * The entries of an object in JavaScript's own order: array-index keys first, ascending by value, then the other
   * keys in the order they were added. The reference walks objects in this order, so its reasons come in it.
   */
  static List<Map.Entry<String, @Nullable Object>> entries(Map<String, @Nullable Object> object) {
    List<Map.Entry<String, @Nullable Object>> indexes = new ArrayList<>();
    List<Map.Entry<String, @Nullable Object>> others = new ArrayList<>();
    for (Map.Entry<String, @Nullable Object> entry : object.entrySet()) {
      if (isIndex(entry.getKey())) indexes.add(entry);
      else others.add(entry);
    }
    if (indexes.isEmpty()) return others;
    Collections.sort(indexes, (x, y) -> Long.compare(Long.parseLong(x.getKey()), Long.parseLong(y.getKey())));
    indexes.addAll(others);
    return indexes;
  }

  static List<String> keys(Map<String, @Nullable Object> object) {
    List<String> out = new ArrayList<>();
    for (Map.Entry<String, @Nullable Object> entry : entries(object)) out.add(entry.getKey());
    return out;
  }

  /** The number of code points (what {@code Array.from(text).length} counts). */
  static int codePoints(String text) {
    return text.codePointCount(0, text.length());
  }

  /** The code points of a text as strings of one or two UTF-16 units ({@code Array.from(text)}). */
  static List<String> chars(String text) {
    List<String> out = new ArrayList<>(text.length());
    for (int i = 0; i < text.length(); ) {
      int cp = text.codePointAt(i);
      int n = Character.charCount(cp);
      out.add(text.substring(i, i + n));
      i += n;
    }
    return out;
  }

  /** {@code String(value)} for a JSON scalar. */
  static String string(@Nullable Object value) {
    if (value == null) return "null";
    if (value instanceof Number) return Json.numberText((Number) value);
    if (value instanceof Map) return "[object Object]";
    if (value instanceof List) {
      StringBuilder out = new StringBuilder();
      List<@Nullable Object> list = array(value);
      for (int i = 0; i < list.size(); i++) {
        if (i > 0) out.append(',');
        Object item = list.get(i);
        if (item != null) out.append(string(item));
      }
      return out.toString();
    }
    return value.toString();
  }
}
