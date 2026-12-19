package com.clikgate.messages;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The texts and the {@code href}s of an HTML document, read the way a browser splits it into tags and text. */
final class HtmlTexts {
  private static final Map<String, String> NAMED = named();
  private static final Pattern REFERENCE = Pattern.compile("&(?:#([0-9]{1,8});?|#[xX]([0-9A-Fa-f]{1,7});?|(amp|lt|gt|quot|apos|nbsp|shy|zwnj|zwj);)");
  private static final Set<String> INLINE =
      new HashSet<>(
          Arrays.asList(
              "a", "abbr", "b", "bdi", "bdo", "big", "code", "em", "font", "i", "mark", "s", "small", "span", "strong", "sub", "sup", "tt", "u", "wbr"));
  private static final Pattern STYLE_END = Pattern.compile("</style(?=[ \\t\\n\\f\\r/>])", Pattern.CASE_INSENSITIVE);
  private static final Pattern SCRIPT_END = Pattern.compile("</script(?=[ \\t\\n\\f\\r/>])", Pattern.CASE_INSENSITIVE);

  /** The text between the tags: an inline tag joins what is around it, any other is a line break. */
  final String body;
  /** Each {@code alt} and {@code title}. */
  final List<String> attributes;
  final List<String> hrefs;

  /** What a reader doesn't see. */
  static final class Rest {
    /** Every tag without its quoted {@code alt} and {@code title} (a closing tag whole), and what stands in a {@code style} or {@code script}. */
    final List<String> elsewhere = new ArrayList<>();
    final List<String> comments = new ArrayList<>();
  }

  private HtmlTexts(String body, List<String> attributes, List<String> hrefs) {
    this.body = body;
    this.attributes = attributes;
    this.hrefs = hrefs;
  }

  private static Map<String, String> named() {
    Map<String, String> out = new HashMap<>();
    out.put("amp", "&");
    out.put("lt", "<");
    out.put("gt", ">");
    out.put("quot", "\"");
    out.put("apos", "'");
    out.put("nbsp", "\u00a0");
    out.put("shy", "\u00ad");
    out.put("zwnj", "\u200c");
    out.put("zwj", "\u200d");
    return Collections.unmodifiableMap(out);
  }

  static String readReferences(String text) {
    if (text.indexOf('&') < 0) return text;
    StringBuilder out = new StringBuilder(text.length());
    Matcher match = REFERENCE.matcher(text);
    int at = 0;
    while (match.find()) {
      out.append(text, at, match.start());
      at = match.end();
      if (match.group(3) != null) {
        out.append(NAMED.get(match.group(3)));
        continue;
      }
      int point = match.group(1) != null ? Integer.parseInt(match.group(1)) : Integer.parseInt(match.group(2), 16);
      if (point == 9 || point == 10 || point == 13) out.append((char) point);
      else if (point < 0x20 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) out.append('\ufffd');
      else out.appendCodePoint(point);
    }
    return out.append(text, at, text.length()).toString();
  }

  private static boolean isLetter(String text, int at) {
    if (at >= text.length()) return false;
    char c = text.charAt(at);
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
  }

  static boolean isBlank(char c) {
    return c == ' ' || c == '\t' || c == '\n' || c == '\f' || c == '\r';
  }

  private static int find(String text, char what, int from) {
    int at = text.indexOf(what, from);
    return at < 0 ? text.length() : at;
  }

  private static boolean isAt(String text, int at, char what) {
    return at < text.length() && text.charAt(at) == what;
  }

  /** Where a comment that starts at {@code open} ends: {@code <!-->} and {@code <!--->} are whole ones, and {@code --!>} ends one too. */
  private static int commentEnd(String html, int open) {
    if (html.startsWith(">", open + 4)) return open + 5;
    if (html.startsWith("->", open + 4)) return open + 6;
    for (int at = html.indexOf("--", open + 4); at >= 0; at = html.indexOf("--", at + 1)) {
      if (isAt(html, at + 2, '>')) return at + 3;
      if (isAt(html, at + 2, '!') && isAt(html, at + 3, '>')) return at + 4;
    }
    return html.length();
  }

  static HtmlTexts read(String html) {
    return read(html, new Rest());
  }

  /** As {@link #read(String)}; {@code rest} gets what isn't in the result. */
  static HtmlTexts read(String html, Rest rest) {
    StringBuilder body = new StringBuilder(html.length());
    List<String> attributes = new ArrayList<>();
    List<String> hrefs = new ArrayList<>();
    int length = html.length();
    int at = 0;
    while (at < length) {
      int open = find(html, '<', at);
      if (open > at) body.append(readReferences(html.substring(at, open)));
      if (open >= length) break;
      if (html.startsWith("<!--", open)) {
        at = commentEnd(html, open);
        rest.comments.add(html.substring(open, at));
        continue;
      }
      boolean closing = isAt(html, open + 1, '/');
      if (isAt(html, open + 1, '!') || isAt(html, open + 1, '?') || (closing && !isLetter(html, open + 2))) {
        at = Math.min(find(html, '>', open + 1) + 1, length);
        rest.elsewhere.add(html.substring(open, at));
        continue;
      }
      if (!closing && !isLetter(html, open + 1)) {
        body.append('<');
        at = open + 1;
        continue;
      }
      int i = open + (closing ? 2 : 1);
      int nameFrom = i;
      while (i < length && !isBlank(html.charAt(i)) && html.charAt(i) != '/' && html.charAt(i) != '>') i++;
      String name = Text.asciiLower(html.substring(nameFrom, i));
      Set<String> seen = new HashSet<>();
      int tagFrom = open;
      for (; ; ) {
        while (i < length && (isBlank(html.charAt(i)) || html.charAt(i) == '/')) i++;
        if (i >= length || html.charAt(i) == '>') break;
        int from = i;
        i++; // a "=" in the first place belongs to the name
        while (i < length && !isBlank(html.charAt(i)) && html.charAt(i) != '/' && html.charAt(i) != '>' && html.charAt(i) != '=') i++;
        String attribute = Text.asciiLower(html.substring(from, i));
        while (i < length && isBlank(html.charAt(i))) i++;
        String value = "";
        if (isAt(html, i, '=')) {
          i++;
          while (i < length && isBlank(html.charAt(i))) i++;
          if (isAt(html, i, '"') || isAt(html, i, '\'')) {
            int end = find(html, html.charAt(i), i + 1);
            value = html.substring(i + 1, end);
            if (!closing && (attribute.equals("alt") || attribute.equals("title"))) {
              rest.elsewhere.add(html.substring(tagFrom, i));
              tagFrom = end;
            }
            i = end + 1;
          } else {
            int start = i;
            while (i < length && !isBlank(html.charAt(i)) && html.charAt(i) != '>') i++;
            value = html.substring(start, i);
          }
        }
        // Only the first of two attributes with one name counts
        if (closing || !seen.add(attribute)) continue;
        if (attribute.equals("href")) hrefs.add(readReferences(value));
        else if (attribute.equals("alt") || attribute.equals("title")) attributes.add(readReferences(value));
      }
      rest.elsewhere.add(html.substring(tagFrom, Math.min(i, length)));
      at = i + 1;
      if (!INLINE.contains(name)) body.append('\n');
      if (!closing && (name.equals("style") || name.equals("script")) && at < length) {
        Matcher end = (name.equals("style") ? STYLE_END : SCRIPT_END).matcher(html);
        int raw = at;
        at = end.find(raw) ? end.start() : length;
        rest.elsewhere.add(html.substring(raw, at));
      }
    }
    return new HtmlTexts(body.toString(), attributes, hrefs);
  }
}
