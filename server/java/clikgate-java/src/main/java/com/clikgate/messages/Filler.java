package com.clikgate.messages;

import com.clikgate.signing.ContentChecks;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * Filling a message's variables. A pure function with one job that must not go wrong: a customer's text stays text
 * wherever it is put. One object holds one set of variables and values, for one or several contents; each value is read
 * and judged once. No error here holds the content or a value.
 */
final class Filler {
  /** How often the pieces of a content are read before its values are given up. */
  private static final int MAX_PASSES = 20;
  private static final int MAX_TEXT = 1000;
  private static final int MAX_LINK = 2048;
  private static final Pattern LINK = Pattern.compile("https://[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::[0-9]{1,5})?(?:[/?#][!-~]*)?");
  private static final Pattern LINK_REFUSED = Pattern.compile("[\"'<>\\\\`{}|^]");
  /** ASCII letters of either case only: that is what CASE_INSENSITIVE means without UNICODE_CASE. */
  private static final Pattern LINK_START = Pattern.compile("://|www\\.", Pattern.CASE_INSENSITIVE);
  private static final String OCTET = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])";
  /** {@code 192.0.2.7}, also with a port or a path. Not {@code 2.5}, {@code v1.2.3.4} or five groups. Read in a folded text. */
  private static final Pattern IPV4 = Pattern.compile("(?<![0-9a-z])(?<![0-9a-z]\\.)" + OCTET + "(?:\\." + OCTET + "){3}(?![0-9a-z]|\\.[0-9])");
  private static final Pattern DIRECTIONS = Pattern.compile("[\\u202a-\\u202e\\u2066-\\u2069]+");
  private static final Pattern CONTROLS = Pattern.compile("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+");
  private static final Pattern CONTROLS_BUT_TAB_AND_LF = Pattern.compile("[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u2028\\u2029]+");

  private final Pattern pattern;
  private final Map<String, FillVariable> variables = new LinkedHashMap<>();
  private final Map<String, ?> values;
  /** The usable value of each variable looked at so far; null for one that has none. */
  private final Map<String, @Nullable String> read = new HashMap<>();
  private final Set<String> missing = new LinkedHashSet<>();

  Filler(Collection<FillVariable> variables, @Nullable Map<String, ?> values, VariableStyle style) {
    this.pattern = style.pattern;
    this.values = values == null ? Collections.<String, Object>emptyMap() : values;
    for (FillVariable item : variables) this.variables.put(item.name, item);
  }

  /** A value as a text, however it is held: its plain text, taken once. Null when it is neither a text nor a whole number. */
  static @Nullable String plain(@Nullable Object value) {
    if (value instanceof CharSequence) return value.toString();
    if (value instanceof Long || value instanceof Integer || value instanceof Short || value instanceof Byte || value instanceof BigInteger) return value.toString();
    return null;
  }

  /** A value or fallback as it is written in {@code format}. */
  private static String written(String value, FillFormat format) {
    String plain = DIRECTIONS.matcher(value).replaceAll("");
    if (format == FillFormat.LINE) return Text.trimmed(CONTROLS.matcher(plain).replaceAll(" "));
    String lines = CONTROLS_BUT_TAB_AND_LF.matcher(plain.replace("\r\n", "\n").replace('\r', '\n')).replaceAll("");
    if (format == FillFormat.TEXT) return lines;
    return lines.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&#39;");
  }

  /**
   * The content's HTML right before a variable, so that the value can't finish what it began: a tag ("<", "</") or a
   * character reference ("&", "&#4"). By hand: a pattern would take quadratic time.
   */
  private static String shut(String html) {
    int at = html.endsWith("/") ? html.length() - 2 : html.length() - 1;
    if (at >= 0 && html.charAt(at) == '<') return html.substring(0, at) + "&lt;" + html.substring(at + 1);
    at = html.length() - 1;
    while (at >= 0 && isOfReference(html.charAt(at))) at--;
    return at >= 0 && html.charAt(at) == '&' ? html.substring(0, at) + "&amp;" + html.substring(at + 1) : html;
  }

  private static boolean isOfReference(char c) {
    return c == '#' || (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
  }

  /** A value that could end the comment it stands in, alone or with what is next to it: {@code -->}, {@code --!>}, {@code <!-->} or {@code <!--->}. */
  private static boolean endsComment(String value) {
    String text = written(value, FillFormat.TEXT);
    return text.startsWith("-") || text.startsWith("!") || text.contains("--") || text.endsWith("-");
  }

  private static boolean holdsLink(String text) {
    if (LINK_START.matcher(text).find()) return true;
    // What the cleaning takes away must not have hidden a link ("www", a direction mark, ".")
    if (LINK_START.matcher(CONTROLS.matcher(DIRECTIONS.matcher(text).replaceAll("")).replaceAll("")).find()) return true;
    if (hasWebAddress(text)) return true;
    String cleaned = written(text, FillFormat.TEXT);
    return !cleaned.equals(text) && hasWebAddress(cleaned);
  }

  /** True when a mail or phone program would make a link of a part of it, also with look-alike letters or another full stop. */
  private static boolean hasWebAddress(String text) {
    boolean possible = text.indexOf('.') >= 0;
    for (int i = 0; i < text.length() && !possible; i++) possible = text.charAt(i) > 0x7f;
    if (!possible) return false;
    // Many programs end a link where another script begins: "bad.com" in "bad.com\u0436"
    String latin = ContentChecks.onlyAscii(text);
    return IPV4.matcher(latin).find() || ContentChecks.holdsWebAddress(text) || (!latin.equals(text) && ContentChecks.holdsWebAddress(latin));
  }

  /** A value that can be used, trimmed; null when it counts as missing. */
  private static @Nullable String usable(@Nullable Object value, boolean link) {
    String given = plain(value);
    if (given == null) return null;
    String text = Text.trimmed(given);
    if (text.isEmpty()) return null;
    if (link) return text.length() > MAX_LINK || !LINK.matcher(text).matches() || LINK_REFUSED.matcher(text).find() ? null : text;
    return Text.longerThan(text, MAX_TEXT) || holdsLink(text) || written(text, FillFormat.LINE).isEmpty() ? null : text;
  }

  private @Nullable String value(FillVariable variable) {
    if (read.containsKey(variable.name)) return read.get(variable.name);
    String value = usable(variable.server ? values.get(variable.name) : variable.value, variable.link);
    read.put(variable.name, value);
    return value;
  }

  /** What is put in for a variable: its value, unless that is refused here, or its fallback; null when it has neither. */
  private @Nullable String chosen(FillVariable variable, Set<String> refused) {
    String value = refused.contains(variable.name) ? null : value(variable);
    return value != null ? value : variable.link ? null : variable.fallback;
  }

  private String put(FillVariable variable, FillFormat format, Set<String> refused) {
    String value = chosen(variable, refused);
    if (value == null) {
      missing.add(variable.name);
      return "";
    }
    return written(value, format);
  }

  /** The content with its variables filled. What is missing is noted, and left empty. */
  String fill(String content, FillFormat format) {
    // The variables of the content, and the texts before, between and after them
    List<FillVariable> used = new ArrayList<>();
    List<String> texts = new ArrayList<>();
    Matcher match = pattern.matcher(content);
    int at = 0;
    while (match.find()) {
      FillVariable variable = variables.get(match.group(1));
      if (variable == null) continue;
      String before = content.substring(at, match.start());
      texts.add(format == FillFormat.HTML ? shut(before) : before);
      used.add(variable);
      at = match.end();
    }
    String last = content.substring(at);
    Set<String> refused = refused(texts, used, last, format);
    StringBuilder out = new StringBuilder(content.length() + 64);
    // What is put in is never read again
    for (int i = 0; i < used.size(); i++) out.append(texts.get(i)).append(put(used.get(i), format, refused));
    return out.append(last).toString();
  }

  /** Every variable by name, each as one line. */
  Map<String, String> all() {
    Map<String, String> out = new LinkedHashMap<>();
    for (FillVariable variable : variables.values()) out.put(variable.name, put(variable, FillFormat.LINE, Collections.<String>emptySet()));
    return out;
  }

  /** One variable, as one line. */
  String value(String name) {
    return put(variables.get(name), FillFormat.LINE, Collections.<String>emptySet());
  }

  /** The names whose value is missing, in order of first use. */
  List<String> missing() {
    return new ArrayList<>(missing);
  }

  // VALUES THAT CAN'T BE USED IN A CONTENT, BECAUSE OF WHAT IS NEXT TO THEM OR WHERE THEY STAND

  /** A part of a content without a space in it: its texts, and the variables between them. */
  private static final class Piece {
    final List<Object> parts;
    /** Its {@code text} variables with a value. */
    final Set<String> given = new LinkedHashSet<>();
    /** To be looked at, because a value in it changed. */
    boolean due = true;

    Piece(List<Object> parts) {
      this.parts = parts;
    }
  }

  private boolean isGiven(FillVariable variable) {
    return !variable.link && value(variable) != null;
  }

  /**
   * The {@code text} variables whose values can't be used in this content: those that make a link, together or with the
   * text next to them ("bad" and ".com" in {@code {{a}}{{b}}}), and in HTML those that don't stand in text or in a quoted
   * {@code alt} or {@code title}, or could end a comment. Their fallbacks take their place in all of it.
   */
  private Set<String> refused(List<String> texts, List<FillVariable> used, String last, FillFormat format) {
    boolean any = false;
    for (FillVariable variable : used) any |= isGiven(variable);
    if (!any) return Collections.emptySet();
    StringBuilder marked = new StringBuilder();
    for (int i = 0; i < used.size(); i++) marked.append(unmarked(texts.get(i))).append(Marks.TEXT).append(i).append(Marks.TEXT);
    String shown = marked.append(unmarked(last)).toString();
    Set<String> refused = new HashSet<>();
    if (format == FillFormat.HTML) {
      HtmlTexts.Rest rest = new HtmlTexts.Rest();
      // An "alt" or "title" isn't looked at: each value was judged by itself
      shown = HtmlTexts.read(shown, rest).body;
      for (String text : rest.elsewhere) {
        for (Object part : parts(text, used)) {
          if (part instanceof FillVariable && isGiven((FillVariable) part)) refused.add(((FillVariable) part).name);
        }
      }
      for (String text : rest.comments) {
        for (Object part : parts(text, used)) {
          if (!(part instanceof FillVariable) || ((FillVariable) part).link) continue;
          String value = value((FillVariable) part);
          if (value != null && endsComment(value)) refused.add(((FillVariable) part).name);
        }
      }
    }
    refuseLinks(pieces(shown, used), used, refused);
    return refused;
  }

  private static String unmarked(String text) {
    return text.replace("\u0001", "");
  }

  /** Adds the variables whose values make a link in one of the pieces. */
  private void refuseLinks(List<Piece> pieces, List<FillVariable> used, Set<String> refused) {
    Map<String, List<Piece>> holding = new HashMap<>();
    for (Piece piece : pieces) {
      for (String name : piece.given) holding.computeIfAbsent(name, key -> new ArrayList<>()).add(piece);
    }
    // In order, then again from the first, until a pass changes nothing; a piece is read again only when a value in it changed
    boolean changed = true;
    for (int pass = 1; changed; pass++) {
      if (pass > MAX_PASSES) {
        // A chain this long is nobody's message: no value of the content is used, in an "alt" either
        for (FillVariable variable : used) {
          if (!variable.link) refused.add(variable.name);
        }
        break;
      }
      changed = false;
      for (Piece piece : pieces) {
        if (!piece.due) continue;
        piece.due = false;
        if (refused.containsAll(piece.given) || !holdsLink(filled(piece, refused))) continue;
        for (String name : piece.given) {
          if (!refused.add(name)) continue;
          for (Piece place : holding.get(name)) place.due = true;
        }
        changed = true;
      }
    }
  }

  private String filled(Piece piece, Set<String> refused) {
    StringBuilder out = new StringBuilder();
    for (Object part : piece.parts) {
      if (part instanceof String) {
        out.append((String) part);
        continue;
      }
      FillVariable variable = (FillVariable) part;
      String value = variable.link ? "https://" : chosen(variable, refused);
      if (value != null) out.append(variable.link ? value : written(value, FillFormat.TEXT));
    }
    return out.toString();
  }

  /** The pieces of the content, as a reader sees it, that have a {@code text} variable with a value in them. */
  private List<Piece> pieces(String shown, List<FillVariable> used) {
    List<Piece> out = new ArrayList<>();
    Set<List<Object>> seen = new HashSet<>();
    int from = 0;
    for (int i = 0; i <= shown.length(); i++) {
      if (i < shown.length() && !isCut(shown.charAt(i))) continue;
      int mark = shown.indexOf(Marks.TEXT, from);
      if (mark < 0) break; // no variable in what is left
      if (mark < i) {
        Piece piece = new Piece(parts(shown.substring(from, i), used));
        for (Object part : piece.parts) {
          if (part instanceof FillVariable && isGiven((FillVariable) part)) piece.given.add(((FillVariable) part).name);
        }
        if (!piece.given.isEmpty() && seen.add(piece.parts)) out.add(piece); // one that comes twice is read once
      }
      from = i + 1;
    }
    return out;
  }

  /** A marked text as its texts and, between them, its variables. */
  private static List<Object> parts(String text, List<FillVariable> used) {
    List<Object> out = new ArrayList<>();
    int at = 0;
    for (int mark = text.indexOf(Marks.TEXT); mark >= 0; mark = text.indexOf(Marks.TEXT, at)) {
      int end = text.indexOf(Marks.TEXT, mark + 1);
      out.add(text.substring(at, mark));
      out.add(used.get(Integer.parseInt(text.substring(mark + 1, end))));
      at = end + 1;
    }
    out.add(text.substring(at));
    return out;
  }

  private static boolean isCut(char c) {
    return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\u00a0' || c == '\u2028' || c == '\u2029';
  }
}
