package com.clikgate.signing;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.math.MathContext;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * Canonical JSON: the one byte form of every signed document. Whoever makes a document writes it with
 * {@link #write}; a signer reads it with {@link #read}, which accepts exactly the text {@code write} can produce and
 * nothing else, so the text the rules checked is, byte for byte, the text that is signed and that the phone reads.
 *
 * <p>Values: {@code null}, {@link Boolean}, {@link Long} (integers), {@link Double} (decimals), {@link String},
 * {@link List} and {@link Map}. The form is a strict profile of RFC 8785 (JCS).
 */
public final class CanonicalJson {
  /** The largest canonical document, in UTF-8 bytes. */
  public static final int MAX_BYTES = 1_048_576;
  /** The deepest nesting of arrays and objects (the top-level value is level 1). */
  public static final int MAX_DEPTH = 32;
  /** The largest integer (and the smallest, negated): 2^53 - 1. */
  public static final long MAX_INTEGER = 9_007_199_254_740_991L;

  private static final Pattern NUMBER = Pattern.compile("-?(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?");

  private CanonicalJson() {}

  /**
   * True when {@code literal} is a canonical number: an integer from -(2^53 - 1) to 2^53 - 1, or a decimal with at most
   * 15 significant digits whose size is at least 0.000001.
   */
  public static boolean isCanonicalNumber(String literal) {
    if (!NUMBER.matcher(literal).matches()) return false;
    String unsigned = literal.startsWith("-") ? literal.substring(1) : literal;
    int point = unsigned.indexOf('.');
    if (point < 0) {
      if (unsigned.equals("0")) return !literal.startsWith("-");
      if (unsigned.length() > 16) return false;
      return unsigned.length() < 16 || unsigned.compareTo(String.valueOf(MAX_INTEGER)) <= 0;
    }
    String whole = unsigned.substring(0, point);
    String fraction = unsigned.substring(point + 1);
    if (whole.equals("0")) {
      int zeros = 0;
      while (zeros < fraction.length() && fraction.charAt(zeros) == '0') zeros++;
      if (zeros > 5) return false;
      return fraction.length() - zeros <= 15;
    }
    return whole.length() + fraction.length() <= 15;
  }

  /** The canonical text of a number, or null when it has none (NaN, infinities, -0, too large, too precise). */
  public static @Nullable String canonicalNumber(Number value) {
    String literal;
    if (value instanceof Long || value instanceof Integer || value instanceof Short || value instanceof Byte) {
      literal = String.valueOf(value.longValue());
    } else if (value instanceof BigInteger) {
      literal = value.toString();
    } else if (value instanceof BigDecimal) {
      BigDecimal d = ((BigDecimal) value).stripTrailingZeros();
      literal = d.signum() == 0 ? "0" : d.toPlainString();
    } else {
      double d = value.doubleValue();
      if (Double.isNaN(d) || Double.isInfinite(d)) return null;
      if (d == 0) {
        if (1 / d < 0) return null;
        return "0";
      }
      if (d == Math.rint(d) && Math.abs(d) < 1e21) {
        literal = new BigDecimal(d).toPlainString();
      } else {
        literal = shortest(d);
        if (literal == null) return null;
      }
    }
    return isCanonicalNumber(literal) ? literal : null;
  }

  /** The shortest decimal (at most 17 significant digits) that reads back as {@code d}, written without exponent. */
  static @Nullable String shortest(double d) {
    BigDecimal exact = new BigDecimal(d);
    for (int digits = 1; digits <= 17; digits++) {
      BigDecimal rounded = exact.round(new MathContext(digits, RoundingMode.HALF_EVEN));
      if (rounded.doubleValue() == d) return rounded.stripTrailingZeros().toPlainString();
    }
    return null;
  }

  private static void writeString(StringBuilder out, String text, boolean key) {
    out.append('"');
    for (int i = 0; i < text.length(); i++) {
      char unit = text.charAt(i);
      if (key && unit > 0xd7ff) throw new CanonicalException("invalid_key", -1);
      if (unit == 0x22) out.append("\\\"");
      else if (unit == 0x5c) out.append("\\\\");
      else if (unit == 0x0a) out.append("\\n");
      else if (unit == 0x0d) out.append("\\r");
      else if (unit == 0x09) out.append("\\t");
      else if (unit < 0x20) throw new CanonicalException("invalid_string", -1);
      else out.append(unit);
    }
    out.append('"');
  }

  private static void write(StringBuilder out, @Nullable Object value, int depth) {
    if (value == null) {
      out.append("null");
    } else if (value instanceof Boolean) {
      out.append(((Boolean) value) ? "true" : "false");
    } else if (value instanceof String) {
      String text = (String) value;
      if (!Bytes.isWellFormed(text)) throw new CanonicalException("invalid_unicode", -1);
      writeString(out, text, false);
    } else if (value instanceof Number) {
      String literal = canonicalNumber((Number) value);
      if (literal == null) throw new CanonicalException("invalid_number", -1);
      out.append(literal);
    } else if (value instanceof List || value instanceof Map) {
      if (depth >= MAX_DEPTH) throw new CanonicalException("too_deep", -1);
      if (value instanceof List) {
        out.append('[');
        List<?> list = (List<?>) value;
        for (int i = 0; i < list.size(); i++) {
          if (i > 0) out.append(',');
          write(out, list.get(i), depth + 1);
        }
        out.append(']');
      } else {
        Map<?, ?> map = (Map<?, ?>) value;
        List<String> keys = new ArrayList<>();
        for (Object key : map.keySet()) {
          if (!(key instanceof String)) throw new CanonicalException("unsupported_value", -1);
          keys.add((String) key);
        }
        // Keys hold no character above U+D7FF, so UTF-16 order, code point order and UTF-8 byte order agree
        Collections.sort(keys);
        out.append('{');
        for (int i = 0; i < keys.size(); i++) {
          String key = keys.get(i);
          if (!Bytes.isWellFormed(key)) throw new CanonicalException("invalid_unicode", -1);
          if (i > 0) out.append(',');
          writeString(out, key, true);
          out.append(':');
          write(out, map.get(key), depth + 1);
        }
        out.append('}');
      }
    } else {
      throw new CanonicalException("unsupported_value", -1);
    }
  }

  /**
   * The canonical text of a JSON value. Throws {@link CanonicalException} for anything with no canonical form: a
   * number outside the profile, a control character other than tab, line feed and carriage return, a key with a
   * character above U+D7FF, an unpaired surrogate, or nesting deeper than 32.
   */
  public static String write(@Nullable Object value) {
    StringBuilder out = new StringBuilder();
    write(out, value, 0);
    String text = out.toString();
    if (Bytes.utf8Length(text) > MAX_BYTES) throw new CanonicalException("too_large", -1);
    return text;
  }

  /** {@link #write}, as UTF-8 bytes: what is hashed and signed. */
  public static byte[] bytes(@Nullable Object value) {
    return Bytes.utf8(write(value));
  }

  /**
   * Reads canonical JSON, strictly: the value is returned only when {@code text} is exactly what {@link #write}
   * produces for it. Throws {@link CanonicalException}.
   */
  public static @Nullable Object read(String text) {
    if (Bytes.utf8Length(text) > MAX_BYTES) throw new CanonicalException("too_large", -1);
    if (!Bytes.isWellFormed(text)) throw new CanonicalException("invalid_unicode", -1);
    return new Parser(text).parse();
  }

  /** {@link #read} for bytes: decoded as strict UTF-8 first; a byte order mark is not accepted. */
  public static @Nullable Object read(byte[] bytes) {
    if (bytes.length > MAX_BYTES) throw new CanonicalException("too_large", -1);
    String text = Bytes.utf8Decode(bytes);
    if (text == null) throw new CanonicalException("invalid_unicode", -1);
    return new Parser(text).parse();
  }

  private static final class Parser {
    private final String text;
    private int at;

    Parser(String text) {
      this.text = text;
    }

    @Nullable Object parse() {
      Object value = value(1);
      if (at != text.length()) throw new CanonicalException("unexpected_character", at);
      return value;
    }

    private int charAt(int index) {
      return index < text.length() ? text.charAt(index) : -1;
    }

    private @Nullable Object value(int depth) {
      int c = charAt(at);
      if (c < 0) throw new CanonicalException("unexpected_end", at);
      if (c == '{') return object(depth);
      if (c == '[') return array(depth);
      if (c == '"') return string(false);
      if (c == 't') return literal("true", Boolean.TRUE);
      if (c == 'f') return literal("false", Boolean.FALSE);
      if (c == 'n') return literal("null", null);
      if (c == '-' || (c >= '0' && c <= '9')) return number();
      throw new CanonicalException("unexpected_character", at);
    }

    private @Nullable Object literal(String word, @Nullable Object value) {
      for (int i = 0; i < word.length(); i++) {
        int c = charAt(at + i);
        if (c < 0) throw new CanonicalException("unexpected_end", at + i);
        if (c != word.charAt(i)) throw new CanonicalException("unexpected_character", at + i);
      }
      at += word.length();
      return value;
    }

    private Object number() {
      int start = at;
      while (at < text.length()) {
        char c = text.charAt(at);
        if ((c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E') at++;
        else break;
      }
      String literal = text.substring(start, at);
      if (!isCanonicalNumber(literal)) throw new CanonicalException("invalid_number", start);
      if (literal.indexOf('.') < 0) return Long.parseLong(literal);
      return Double.parseDouble(literal);
    }

    private String string(boolean key) {
      int start = at;
      at++;
      StringBuilder out = new StringBuilder();
      int from = at;
      for (; ; ) {
        if (at >= text.length()) throw new CanonicalException("unexpected_end", at);
        char unit = text.charAt(at);
        if (unit == 0x22) break;
        if (key && unit > 0xd7ff) throw new CanonicalException("invalid_key", start);
        if (unit < 0x20) throw new CanonicalException("invalid_string", at);
        if (unit == 0x5c) {
          out.append(text, from, at);
          int escape = charAt(at + 1);
          if (escape < 0) throw new CanonicalException("unexpected_end", at + 1);
          if (escape == '"') out.append('"');
          else if (escape == '\\') out.append('\\');
          else if (escape == 'n') out.append('\n');
          else if (escape == 'r') out.append('\r');
          else if (escape == 't') out.append('\t');
          else throw new CanonicalException("invalid_string", at);
          at += 2;
          from = at;
        } else {
          at++;
        }
      }
      out.append(text, from, at);
      at++;
      return out.toString();
    }

    private List<@Nullable Object> array(int depth) {
      if (depth > MAX_DEPTH) throw new CanonicalException("too_deep", at);
      at++;
      List<@Nullable Object> out = new ArrayList<>();
      if (charAt(at) == ']') {
        at++;
        return out;
      }
      for (; ; ) {
        out.add(value(depth + 1));
        int c = charAt(at);
        if (c == ',') at++;
        else if (c == ']') {
          at++;
          return out;
        } else throw new CanonicalException(c < 0 ? "unexpected_end" : "unexpected_character", at);
      }
    }

    private Map<String, @Nullable Object> object(int depth) {
      if (depth > MAX_DEPTH) throw new CanonicalException("too_deep", at);
      at++;
      Map<String, @Nullable Object> out = new LinkedHashMap<>();
      if (charAt(at) == '}') {
        at++;
        return out;
      }
      String previous = null;
      for (; ; ) {
        int keyAt = at;
        int quote = charAt(at);
        if (quote < 0) throw new CanonicalException("unexpected_end", at);
        if (quote != '"') throw new CanonicalException("unexpected_character", at);
        String key = string(true);
        if (previous != null) {
          if (key.equals(previous)) throw new CanonicalException("duplicate_key", keyAt);
          if (key.compareTo(previous) < 0) throw new CanonicalException("unsorted_keys", keyAt);
        }
        previous = key;
        int colon = charAt(at);
        if (colon < 0) throw new CanonicalException("unexpected_end", at);
        if (colon != ':') throw new CanonicalException("unexpected_character", at);
        at++;
        out.put(key, value(depth + 1));
        int c = charAt(at);
        if (c == ',') at++;
        else if (c == '}') {
          at++;
          return out;
        } else throw new CanonicalException(c < 0 ? "unexpected_end" : "unexpected_character", at);
      }
    }
  }
}
