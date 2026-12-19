package com.clikgate.messages;

import com.clikgate.signing.ContentChecks;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.Arrays;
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
  private static final int MAX_TEXT = 1000;
  private static final int MAX_LINK = 2048;
  private static final Pattern LINK = Pattern.compile("https://[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::[0-9]{1,5})?(?:[/?#][!-~]*)?");
  private static final Pattern LINK_REFUSED = Pattern.compile("[\"'<>\\\\`{}|^]");
  /** ASCII letters of either case only: that is what CASE_INSENSITIVE means without UNICODE_CASE. */
  private static final Pattern LINK_START = Pattern.compile("://|www\\.", Pattern.CASE_INSENSITIVE);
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

  private static boolean holdsLink(String text) {
    if (LINK_START.matcher(text).find()) return true;
    // What the cleaning takes away must not have hidden a link ("www", a direction mark, ".")
    if (LINK_START.matcher(CONTROLS.matcher(DIRECTIONS.matcher(text).replaceAll("")).replaceAll("")).find()) return true;
    if (ContentChecks.holdsWebAddress(text)) return true;
    String cleaned = written(text, FillFormat.TEXT);
    return !cleaned.equals(text) && ContentChecks.holdsWebAddress(cleaned);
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
    Set<String> refused = makingLinks(content, format);
    StringBuilder out = new StringBuilder(content.length() + 64);
    Matcher match = pattern.matcher(content);
    int at = 0;
    // One pass: what is put in is never read again, and nothing in it is read as a replacement pattern
    while (match.find()) {
      FillVariable variable = variables.get(match.group(1));
      if (variable == null) continue;
      out.append(content, at, match.start()).append(put(variable, format, refused));
      at = match.end();
    }
    return out.append(content, at, content.length()).toString();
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

  // LINKS THAT VALUES MAKE TOGETHER, OR WITH THE TEXT NEXT TO THEM

  /** A part of a content without a space in it: its texts, and the variables between them. */
  private static final class Piece {
    final List<Object> parts = new ArrayList<>();
    /** Its {@code text} variables with a value in place. */
    final Set<String> live = new LinkedHashSet<>();
  }

  /** The {@code text} variables whose value makes a link where it stands in this content: there it counts as missing. */
  private Set<String> makingLinks(String content, FillFormat format) {
    List<Piece> pieces = pieces(content, format);
    if (pieces.isEmpty()) return Collections.emptySet();
    Set<String> refused = new HashSet<>();
    List<Piece> open = pieces;
    while (!open.isEmpty()) {
      Set<String> found = new HashSet<>();
      for (Piece piece : open) {
        if (holdsLink(filled(piece, refused))) found.addAll(piece.live);
      }
      refused.addAll(found);
      // Again with the fallbacks in place: only what changed, and still has a value in it
      open = new ArrayList<>();
      for (Piece piece : pieces) {
        if (piece.live.removeAll(found) && !piece.live.isEmpty()) open.add(piece);
      }
    }
    return refused;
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
  private List<Piece> pieces(String content, FillFormat format) {
    List<FillVariable> listed = new ArrayList<>(variables.values());
    Map<String, Integer> index = new HashMap<>();
    boolean any = false;
    for (int i = 0; i < listed.size(); i++) {
      index.put(listed.get(i).name, i);
      any |= !listed.get(i).link;
    }
    if (!any) return Collections.emptyList();
    String marked = Marks.mark(content, pattern, index, Arrays.asList(new Boolean[listed.size()]));
    if (marked.indexOf(Marks.TEXT) < 0) return Collections.emptyList();
    String shown = format == FillFormat.HTML ? HtmlTexts.read(marked).body : marked;
    List<Piece> out = new ArrayList<>();
    int from = 0;
    for (int i = 0; i <= shown.length(); i++) {
      if (i < shown.length() && !isCut(shown.charAt(i))) continue;
      int mark = shown.indexOf(Marks.TEXT, from);
      if (mark < 0) break; // no variable in what is left
      if (mark < i) {
        Piece piece = piece(shown.substring(from, i), listed);
        if (!piece.live.isEmpty()) out.add(piece);
      }
      from = i + 1;
    }
    return out;
  }

  private Piece piece(String text, List<FillVariable> listed) {
    Piece piece = new Piece();
    int at = 0;
    for (int mark = text.indexOf(Marks.TEXT); mark >= 0; mark = text.indexOf(Marks.TEXT, at)) {
      int end = text.indexOf(Marks.TEXT, mark + 1);
      FillVariable variable = listed.get(Integer.parseInt(text.substring(mark + 1, end)));
      piece.parts.add(text.substring(at, mark));
      piece.parts.add(variable);
      if (!variable.link && value(variable) != null) piece.live.add(variable.name);
      at = end + 1;
    }
    piece.parts.add(text.substring(at));
    return piece;
  }

  private static boolean isCut(char c) {
    return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\u00a0' || c == '\u2028' || c == '\u2029';
  }
}
