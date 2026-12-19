package com.clikgate.signing;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.math.MathContext;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Plain JSON for what isn't signed: signing requests and answers, the outgoing connection and the approval webhook.
 * It reads and writes the way the reference does (a repeated key keeps its first place and its last value; numbers
 * with a fraction or an exponent are decimals), so a request means the same thing to every port. Documents are never
 * read with this: they go through {@link CanonicalJson}.
 */
public final class Json {
  private static final int MAX_DEPTH = 512;

  private Json() {}

  /** A text that isn't JSON. */
  public static final class JsonException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    JsonException(String message) {
      super(message);
    }
  }

  /** Reads a JSON text. Throws {@link JsonException}. */
  public static @Nullable Object parse(String text) {
    return parse(text, false);
  }

  /** {@link #parse(String)}; with {@code exactNumbers}, whole numbers and decimals are kept apart, as they were written. */
  static @Nullable Object parse(String text, boolean exactNumbers) {
    Reader reader = new Reader(text, exactNumbers);
    reader.space();
    Object value = reader.value(0);
    reader.space();
    if (reader.at != text.length()) throw new JsonException("unexpected text after the value");
    return value;
  }

  /** Reads UTF-8 JSON; invalid UTF-8 is an error, and so is a byte order mark before the value: it is not JSON. */
  public static @Nullable Object parse(byte[] bytes) {
    String text = Bytes.utf8Decode(bytes);
    if (text == null) throw new JsonException("not UTF-8");
    return parse(text);
  }

  /** Writes a JSON value: Maps (in JavaScript's key order), Lists, Strings, Numbers, Booleans and null. */
  public static String stringify(@Nullable Object value) {
    StringBuilder out = new StringBuilder();
    write(out, value);
    return out.toString();
  }

  public static byte[] bytes(@Nullable Object value) {
    return stringify(value).getBytes(StandardCharsets.UTF_8);
  }

  @SuppressWarnings("unchecked")
  private static void write(StringBuilder out, @Nullable Object value) {
    if (value == null) {
      out.append("null");
    } else if (value instanceof Boolean) {
      out.append(((Boolean) value) ? "true" : "false");
    } else if (value instanceof String) {
      quote(out, (String) value);
    } else if (value instanceof Number) {
      double d = ((Number) value).doubleValue();
      out.append(Double.isNaN(d) || Double.isInfinite(d) ? "null" : numberText((Number) value));
    } else if (value instanceof List) {
      out.append('[');
      List<?> list = (List<?>) value;
      for (int i = 0; i < list.size(); i++) {
        if (i > 0) out.append(',');
        write(out, list.get(i));
      }
      out.append(']');
    } else if (value instanceof Map) {
      out.append('{');
      boolean first = true;
      for (Map.Entry<String, @Nullable Object> entry : Js.entries((Map<String, @Nullable Object>) value)) {
        if (!first) out.append(',');
        first = false;
        quote(out, entry.getKey());
        out.append(':');
        write(out, entry.getValue());
      }
      out.append('}');
    } else {
      quote(out, value.toString());
    }
  }

  private static void quote(StringBuilder out, String text) {
    out.append('"');
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      switch (c) {
        case '"':
          out.append("\\\"");
          break;
        case '\\':
          out.append("\\\\");
          break;
        case '\b':
          out.append("\\b");
          break;
        case '\f':
          out.append("\\f");
          break;
        case '\n':
          out.append("\\n");
          break;
        case '\r':
          out.append("\\r");
          break;
        case '\t':
          out.append("\\t");
          break;
        default:
          boolean lone =
              (Character.isHighSurrogate(c) && !(i + 1 < text.length() && Character.isLowSurrogate(text.charAt(i + 1))))
                  || (Character.isLowSurrogate(c) && !(i > 0 && Character.isHighSurrogate(text.charAt(i - 1))));
          if (c < 0x20 || lone) {
            out.append(String.format("\\u%04x", (int) c));
          } else {
            out.append(c);
          }
      }
    }
    out.append('"');
  }

  /** A number as JavaScript writes it ({@code String(n)}). */
  static String numberText(Number value) {
    if (value instanceof Long || value instanceof Integer || value instanceof Short || value instanceof Byte) return String.valueOf(value.longValue());
    double d = value.doubleValue();
    if (Double.isNaN(d)) return "NaN";
    if (Double.isInfinite(d)) return d > 0 ? "Infinity" : "-Infinity";
    if (d == 0) return "0";
    BigDecimal exact = new BigDecimal(d);
    BigDecimal shortest = exact;
    for (int digits = 1; digits <= 17; digits++) {
      BigDecimal rounded = exact.round(new MathContext(digits, RoundingMode.HALF_EVEN));
      if (rounded.doubleValue() == d) {
        shortest = rounded.stripTrailingZeros();
        break;
      }
    }
    double size = Math.abs(d);
    if (size >= 1e-6 && size < 1e21) return shortest.toPlainString();
    String digits = shortest.unscaledValue().abs().toString();
    int exponent = digits.length() - 1 - shortest.scale();
    StringBuilder out = new StringBuilder();
    if (d < 0) out.append('-');
    out.append(digits.charAt(0));
    if (digits.length() > 1) out.append('.').append(digits, 1, digits.length());
    out.append('e').append(exponent >= 0 ? "+" : "-").append(Math.abs(exponent));
    return out.toString();
  }

  private static final class Reader {
    private final String text;
    private final boolean exactNumbers;
    private int at;

    Reader(String text, boolean exactNumbers) {
      this.text = text;
      this.exactNumbers = exactNumbers;
    }

    void space() {
      while (at < text.length()) {
        char c = text.charAt(at);
        if (c == ' ' || c == '\t' || c == '\n' || c == '\r') at++;
        else break;
      }
    }

    private char next() {
      if (at >= text.length()) throw new JsonException("unexpected end");
      return text.charAt(at);
    }

    @Nullable Object value(int depth) {
      if (depth > MAX_DEPTH) throw new JsonException("too deep");
      char c = next();
      if (c == '{') {
        at++;
        Map<String, @Nullable Object> out = new LinkedHashMap<>();
        space();
        if (next() == '}') {
          at++;
          return out;
        }
        for (; ; ) {
          space();
          if (next() != '"') throw new JsonException("expected a key");
          String key = string();
          space();
          if (next() != ':') throw new JsonException("expected :");
          at++;
          space();
          out.put(key, value(depth + 1));
          space();
          char after = next();
          at++;
          if (after == '}') return out;
          if (after != ',') throw new JsonException("expected , or }");
        }
      }
      if (c == '[') {
        at++;
        List<@Nullable Object> out = new ArrayList<>();
        space();
        if (next() == ']') {
          at++;
          return out;
        }
        for (; ; ) {
          space();
          out.add(value(depth + 1));
          space();
          char after = next();
          at++;
          if (after == ']') return out;
          if (after != ',') throw new JsonException("expected , or ]");
        }
      }
      if (c == '"') return string();
      if (text.startsWith("true", at)) {
        at += 4;
        return Boolean.TRUE;
      }
      if (text.startsWith("false", at)) {
        at += 5;
        return Boolean.FALSE;
      }
      if (text.startsWith("null", at)) {
        at += 4;
        return null;
      }
      if (c == '-' || (c >= '0' && c <= '9')) return number();
      throw new JsonException("unexpected character");
    }

    private Object number() {
      int start = at;
      if (text.charAt(at) == '-') at++;
      if (at < text.length() && text.charAt(at) == '0') {
        at++;
      } else {
        int digits = digits();
        if (digits == 0) throw new JsonException("bad number");
      }
      boolean whole = true;
      if (at < text.length() && text.charAt(at) == '.') {
        at++;
        if (digits() == 0) throw new JsonException("bad number");
        whole = false;
      }
      if (at < text.length() && (text.charAt(at) == 'e' || text.charAt(at) == 'E')) {
        at++;
        if (at < text.length() && (text.charAt(at) == '+' || text.charAt(at) == '-')) at++;
        if (digits() == 0) throw new JsonException("bad number");
        whole = false;
      }
      String literal = text.substring(start, at);
      if (whole && literal.length() <= 18) return Long.parseLong(literal);
      if (exactNumbers) {
        try {
          return whole ? (Object) new BigInteger(literal) : new BigDecimal(literal);
        } catch (NumberFormatException e) {
          throw new JsonException("bad number"); // an exponent that no number type holds
        }
      }
      double d = Double.parseDouble(literal);
      if (d == Math.rint(d) && Math.abs(d) <= CanonicalJson.MAX_INTEGER && !(d == 0 && literal.startsWith("-"))) return (long) d;
      return d;
    }

    private int digits() {
      int start = at;
      while (at < text.length() && text.charAt(at) >= '0' && text.charAt(at) <= '9') at++;
      return at - start;
    }

    private String string() {
      at++;
      StringBuilder out = new StringBuilder();
      for (; ; ) {
        char c = next();
        at++;
        if (c == '"') return out.toString();
        if (c < 0x20) throw new JsonException("control character in a string");
        if (c != '\\') {
          out.append(c);
          continue;
        }
        char e = next();
        at++;
        switch (e) {
          case '"':
          case '\\':
          case '/':
            out.append(e);
            break;
          case 'b':
            out.append('\b');
            break;
          case 'f':
            out.append('\f');
            break;
          case 'n':
            out.append('\n');
            break;
          case 'r':
            out.append('\r');
            break;
          case 't':
            out.append('\t');
            break;
          case 'u':
            if (at + 4 > text.length()) throw new JsonException("bad escape");
            int code = 0;
            for (int i = 0; i < 4; i++) {
              char h = text.charAt(at + i);
              int v = h >= '0' && h <= '9' ? h - '0' : h >= 'a' && h <= 'f' ? h - 'a' + 10 : h >= 'A' && h <= 'F' ? h - 'A' + 10 : -1;
              if (v < 0) throw new JsonException("bad escape");
              code = code * 16 + v;
            }
            at += 4;
            out.append((char) code);
            break;
          default:
            throw new JsonException("bad escape");
        }
      }
    }
  }
}
