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

  /**
   * The entries of an object in canonical key order (UTF-16 code unit order, as section 1 of the specification sorts
   * keys). Everything that walks an object walks it in this order, never in the order the keys were read in.
   */
  static List<Map.Entry<String, @Nullable Object>> entries(Map<String, @Nullable Object> object) {
    List<Map.Entry<String, @Nullable Object>> out = new ArrayList<>(object.entrySet());
    Collections.sort(out, (x, y) -> x.getKey().compareTo(y.getKey()));
    return out;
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

  /** The first {@code count} code points of a text. */
  static String firstCodePoints(String text, int count) {
    int length = 0;
    int i = 0;
    while (i < text.length() && length < count) {
      i += Character.charCount(text.codePointAt(i));
      length++;
    }
    return text.substring(0, i);
  }

  /** Compares texts with {@code A} to {@code Z} read as {@code a} to {@code z} and nothing else: how header names are compared. */
  static final java.util.Comparator<String> ASCII_CASE_INSENSITIVE = (a, b) -> asciiLower(a).compareTo(asciiLower(b));

  /** {@code A} to {@code Z} as {@code a} to {@code z}, and nothing else. */
  static String asciiLower(String text) {
    StringBuilder out = new StringBuilder(text.length());
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      out.append(c >= 'A' && c <= 'Z' ? (char) (c + 0x20) : c);
    }
    return out.toString();
  }

  /** Without the spaces (U+0020) and tabs (U+0009) at its ends: only these two. */
  static String trimSpaces(String text) {
    int start = 0;
    int end = text.length();
    while (start < end && (text.charAt(start) == ' ' || text.charAt(start) == '\t')) start++;
    while (end > start && (text.charAt(end - 1) == ' ' || text.charAt(end - 1) == '\t')) end--;
    return text.substring(start, end);
  }

  /** True when every character is an ASCII digit (and there is at least one). */
  static boolean allDigits(String text) {
    if (text.isEmpty()) return false;
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (c < '0' || c > '9') return false;
    }
    return true;
  }
}
