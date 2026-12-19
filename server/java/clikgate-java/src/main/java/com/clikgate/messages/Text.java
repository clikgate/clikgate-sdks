package com.clikgate.messages;

import java.util.regex.Pattern;

/** Small things with texts. What is a letter, a digit or a space is said here, never by the runtime's locale or tables. */
final class Text {
  private static final Pattern ID = Pattern.compile("[A-Za-z0-9_-]{1,64}");
  private static final Pattern SHOWN_CODE = Pattern.compile("[a-z0-9_]{1,60}");
  private static final Pattern SHOWN_CLASS = Pattern.compile("[A-Za-z0-9_$]{1,60}");

  private Text() {}

  /** True for a request's ID, which goes into the path of an API call and into logs. */
  static boolean isId(String id) {
    return ID.matcher(id).matches();
  }

  /** A request's ID as it may be logged: an ID, or nothing. */
  static String shownId(String id) {
    return isId(id) ? id : "(unreadable)";
  }

  /** A code of the API as it may be logged. */
  static String shownCode(Object code) {
    return code instanceof String && SHOWN_CODE.matcher((String) code).matches() ? (String) code : "refused";
  }

  /** The class of what an application threw: its message can hold an address. */
  static String className(Throwable error) {
    String name = error.getClass().getSimpleName();
    return SHOWN_CLASS.matcher(name).matches() ? name : "an exception";
  }

  /** The first {@code max} code points. */
  static String cut(String text, int max) {
    return text.length() <= max || text.codePointCount(0, text.length()) <= max ? text : text.substring(0, text.offsetByCodePoints(0, max));
  }

  static boolean longerThan(String text, int max) {
    return text.length() > max && text.codePointCount(0, text.length()) > max;
  }

  /** Without the spaces, tabs, CR and LF at its ends (by hand: a pattern would take quadratic time on long runs). */
  static String trimmed(String text) {
    int from = 0;
    int to = text.length();
    while (from < to && isSpace(text.charAt(from))) from++;
    while (to > from && isSpace(text.charAt(to - 1))) to--;
    return text.substring(from, to);
  }

  private static boolean isSpace(char c) {
    return c == ' ' || c == '\t' || c == '\n' || c == '\r';
  }

  /** A to Z as a to z, and nothing else changed. */
  static String asciiLower(String text) {
    StringBuilder out = null;
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (c >= 'A' && c <= 'Z') {
        if (out == null) out = new StringBuilder(text);
        out.setCharAt(i, (char) (c + 32));
      }
    }
    return out == null ? text : out.toString();
  }
}
