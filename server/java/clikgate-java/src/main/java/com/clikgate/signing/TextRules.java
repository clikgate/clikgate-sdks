package com.clikgate.signing;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * The text rules: folding a text so that capitals, accents, look-alike letters and the digits of every script compare
 * as one thing, then finding requests for secrets, blocked words and contact details in it, in every order a screen
 * may show it in. Every step is spelt out and uses only the fixed tables of {@code data.json} and {@code fold.json}:
 * nothing here asks the runtime about Unicode (no normalisation, no case mapping, no character classes), so every
 * port gives the same answer for the same text.
 */
public final class TextRules {
  private TextRules() {}

  private static TextData data() {
    return TextData.get();
  }

  // FOLDING

  private static boolean isMark(int codePoint) {
    return codePoint >= 0x300 && TextData.inRanges(codePoint, data().marks);
  }

  /** The code points of a text; a lone surrogate is a code point of its own. */
  static int[] codePoints(String text) {
    return text.codePoints().toArray();
  }

  private static String text(int[] points, int from, int to) {
    StringBuilder out = new StringBuilder(to - from);
    for (int i = from; i < to; i++) out.appendCodePoint(points[i]);
    return out.toString();
  }

  private static String text(List<Integer> points) {
    StringBuilder out = new StringBuilder(points.size());
    for (int point : points) out.appendCodePoint(point);
    return out.toString();
  }

  /**
   * Folds a text for matching, one code point at a time, with the folding table and nothing else: {@code A} to
   * {@code Z} become {@code a} to {@code z}; a code point of the table's {@code remove} is dropped; a Hangul syllable
   * comes apart into its letters by arithmetic; any other code point is replaced by what the table's {@code map} gives
   * for it, or kept; then in every run of marks the marks are put in ascending order.
   */
  public static String fold(String value) {
    return fold(value, false);
  }

  /**
   * Folds a text, as {@link #fold(String)}; with {@code apart}, a dropped code point that follows a word character
   * leaves a space: the reading in which two words that an invisible character holds together are two words.
   */
  static String fold(String value, boolean apart) {
    TextData d = data();
    int[] input = codePoints(value);
    int[] out = new int[Math.max(16, input.length * 2)];
    int n = 0;
    for (int codePoint : input) {
      if (n + 18 > out.length) out = Arrays.copyOf(out, out.length * 2 + 18);
      if (codePoint < 0x7f) {
        out[n++] = codePoint >= 0x41 && codePoint <= 0x5a ? codePoint + 0x20 : codePoint;
      } else if (codePoint == 0x7f || TextData.inRanges(codePoint, d.foldRemove)) {
        // U+007F and the remove ranges: the controls and invisible characters a screen draws nothing for
        if (apart && n > 0 && isWordPoint(out[n - 1])) out[n++] = 0x20;
      } else if (codePoint >= 0xac00 && codePoint <= 0xd7a3) {
        int index = codePoint - 0xac00;
        out[n++] = 0x1100 + index / 588;
        out[n++] = 0x1161 + index % 588 / 28;
        if (index % 28 != 0) out[n++] = 0x11a7 + index % 28;
      } else {
        int[] mapped = d.foldMap.get(codePoint);
        if (mapped == null) {
          out[n++] = codePoint;
        } else {
          if (n + mapped.length > out.length) out = Arrays.copyOf(out, out.length * 2 + mapped.length);
          for (int m : mapped) out[n++] = m;
        }
      }
    }
    for (int i = 0; i < n; ) {
      if (!isMark(out[i])) {
        i++;
        continue;
      }
      int end = i;
      while (end < n && isMark(out[end])) end++;
      if (end - i > 1) Arrays.sort(out, i, end);
      i = end;
    }
    return text(out, 0, n);
  }

  /** True for a code point that is part of a word in a folded text: {@code a} to {@code z}, a digit, or anything from U+0080 that isn't a separator. */
  private static boolean isWordPoint(int codePoint) {
    if (codePoint < 0x80) return (codePoint >= 0x61 && codePoint <= 0x7a) || (codePoint >= 0x30 && codePoint <= 0x39);
    return !TextData.inRanges(codePoint, data().separators);
  }

  private static boolean upper(int codePoint) {
    return codePoint < 0x80 ? codePoint >= 0x41 && codePoint <= 0x5a : TextData.inRanges(codePoint, data().capitals);
  }

  private static boolean lower(int codePoint) {
    return codePoint < 0x80 ? codePoint >= 0x61 && codePoint <= 0x7a : TextData.inRanges(codePoint, data().smallLetters);
  }

  /**
   * A text with its glued words set apart, before it is folded: a space where a small letter is followed by a
   * capital ("EnterYourPIN"), and on both sides of the last capital of a run of capitals that a small letter follows
   * ("PINcode"). A capital and a small letter are what the tables {@code capitals} and {@code small_letters} say.
   */
  static String capitalsApart(String value) {
    int[] points = codePoints(value);
    StringBuilder out = new StringBuilder(value.length() + 8);
    for (int i = 0; i < points.length; i++) {
      int c = points[i];
      boolean last = upper(c) && i > 0 && upper(points[i - 1]) && i + 1 < points.length && lower(points[i + 1]);
      if (upper(c) && ((i > 0 && lower(points[i - 1])) || last)) out.append(' ');
      out.appendCodePoint(c);
      if (last) out.append(' ');
    }
    return out.toString();
  }

  /** A folded text without its marks. */
  static String withoutMarks(String folded) {
    StringBuilder out = new StringBuilder(folded.length());
    for (int i = 0; i < folded.length(); ) {
      int cp = folded.codePointAt(i);
      int n = Character.charCount(cp);
      if (!isMark(cp)) out.append(folded, i, i + n);
      i += n;
    }
    return out.toString();
  }

  /** A text folded, without its marks, and with a space for every code point that still isn't ASCII. */
  static String onlyAscii(String value) {
    String folded = fold(value);
    StringBuilder out = new StringBuilder(folded.length());
    for (int i = 0; i < folded.length(); ) {
      int cp = folded.codePointAt(i);
      if (cp < 0x80) out.append((char) cp);
      else if (!isMark(cp)) out.append(' ');
      i += Character.charCount(cp);
    }
    return out.toString();
  }

  /** A word with look-alike signs and digits read as letters ({@code p1n}, {@code pln}, {@code p!n} are all {@code pin}). */
  private static String skeleton(String bare) {
    Map<String, String> table = data().skeleton;
    StringBuilder out = new StringBuilder(bare.length());
    for (String c : Js.chars(bare)) {
      String replaced = table.get(c);
      out.append(replaced != null ? replaced : c);
    }
    return out.toString();
  }

  /**
   * What a text does with the order it is shown in: {@code refused} when it holds an embedding, an override or an
   * isolate, or a direction mark and no right-to-left character; {@code mixed} when it holds a right-to-left character
   * (it is then also read in the orders a screen shows it in); {@code plain} otherwise.
   */
  public static String textDirection(String value) {
    TextData d = data();
    boolean marks = false;
    boolean rightToLeft = false;
    boolean controls = false;
    int[] points = codePoints(value);
    for (int i = 0; i < points.length; i++) {
      int codePoint = points[i];
      // A carriage return is a line end only with its line feed: by itself screens differ on it
      if (codePoint == 0x0d ? !(i + 1 < points.length && points[i + 1] == 0x0a) : d.lineControls.contains(codePoint)) controls = true;
      if (codePoint < 0x590) continue;
      if (d.directionOverrides.contains(codePoint)) return "refused";
      if (d.directionMarks.contains(codePoint)) marks = true;
      else if (TextData.inRanges(codePoint, d.rightToLeft)) rightToLeft = true;
    }
    if (rightToLeft) return controls ? "refused" : "mixed";
    return marks ? "refused" : "plain";
  }

  // THE ORDER A SCREEN SHOWS

  private static final int NEUTRAL = 0;
  private static final int LEFT = 1;
  private static final int RIGHT = 2;
  private static final int DIGIT = 3;

  private static final Map<Integer, Integer> KINDS = new ConcurrentHashMap<>();
  private static final Map<Integer, Boolean> DIGIT_LIKES = new ConcurrentHashMap<>();

  /** True when the code point is read as digits and nothing else ({@code 7}, a digit of any script, a circled digit). */
  private static boolean digitLike(int codePoint) {
    if (codePoint < 0x80) return codePoint >= 0x30 && codePoint <= 0x39;
    Boolean known = DIGIT_LIKES.get(codePoint);
    if (known != null) return known;
    String folded = fold(new String(Character.toChars(codePoint)));
    boolean digits = !folded.isEmpty();
    for (int i = 0; i < folded.length(); i++) {
      char c = folded.charAt(i);
      if (c < '0' || c > '9') digits = false;
    }
    DIGIT_LIKES.put(codePoint, digits);
    return digits;
  }

  /**
   * How a screen sets one code point: from the left (a letter, or anything that is read as one), from the right (the
   * right-to-left characters), as a digit (which follows what stands before it), or with whatever stands around it.
   */
  private static int kindOf(int codePoint) {
    if (codePoint < 0x80) {
      if ((codePoint >= 0x41 && codePoint <= 0x5a) || (codePoint >= 0x61 && codePoint <= 0x7a)) return LEFT;
      return codePoint >= 0x30 && codePoint <= 0x39 ? DIGIT : NEUTRAL;
    }
    Integer known = KINDS.get(codePoint);
    if (known != null) return known;
    TextData d = data();
    // By its bidirectional class and by nothing else: what a character is read as says nothing about where a screen
    // puts it
    int kind = NEUTRAL;
    if (d.rightToLeftMarks.contains(codePoint) || TextData.inRanges(codePoint, d.rightToLeft)) kind = RIGHT;
    else if (codePoint == d.leftToRightMark || TextData.inRanges(codePoint, d.leftToRight)) kind = LEFT;
    else if (TextData.inRanges(codePoint, d.europeanNumbers)) kind = DIGIT;
    KINDS.put(codePoint, kind);
    return kind;
  }

  /** One line cut into its parts: {@code [from, to, side]} each, with the first strong side and the number of parts. */
  private static final class Segments {
    final List<int[]> segments = new ArrayList<>();
    int first = NEUTRAL;
    int parts;
  }

  /**
   * One line cut into its parts. Every character has a side: a letter the left, a right-to-left character the right, a
   * digit the side of the last letter or right-to-left character before it (of the first one of the line when none
   * stands before it; the left when the line has none), and a mark the side of what it stands on. A part is a longest
   * run of characters of one side, with what stands between them. What stands between two parts, and at the ends of
   * the line, belongs to neither.
   */
  private static Segments segmentsOf(int[] line, int[] spans, int offset) {
    Segments out = new Segments();
    int[] sides = new int[line.length];
    for (int i = 0; i < line.length; i++) {
      // A placeholder takes no side: a phone puts something there as a piece of its own
      int kind = spans[offset + i] != 0 ? NEUTRAL : kindOf(line[i]);
      sides[i] = kind;
      if (out.first == NEUTRAL && (kind == LEFT || kind == RIGHT)) out.first = kind;
    }
    int last = out.first == NEUTRAL ? LEFT : out.first;
    for (int i = 0; i < line.length; i++) {
      int point = line[i];
      if (i > 0 && point >= 0x300 && TextData.inRanges(point, data().nonspacingMarks)) sides[i] = sides[i - 1];
      else if (sides[i] == DIGIT) sides[i] = last;
      else if (sides[i] != NEUTRAL) last = sides[i];
    }
    int at = 0;
    while (at < line.length) {
      if (sides[at] == NEUTRAL) {
        int end = at;
        while (end < line.length && sides[end] == NEUTRAL) end++;
        out.segments.add(new int[] {at, end, NEUTRAL});
        at = end;
        continue;
      }
      int side = sides[at];
      int end = at + 1;
      for (int next = end; next < line.length; next++) {
        if (sides[next] == NEUTRAL) continue;
        if (sides[next] != side) break;
        end = next + 1;
      }
      out.segments.add(new int[] {at, end, side});
      out.parts++;
      at = end;
    }
    return out;
  }

  /** A unit of a line: a placeholder whole, or one character with the marks and invisible characters after it. */
  private static final class Unit {
    final List<Integer> points = new ArrayList<>();
    final boolean placeholder;

    Unit(int point, boolean placeholder) {
      points.add(point);
      this.placeholder = placeholder;
    }
  }

  /**
   * A stretch of a line cut into units: a placeholder whole, and every other character with the marks and the
   * invisible characters that follow it. {@code spans} marks the placeholders of the stretch (1 for a {@code {}, 2
   * for what follows it).
   */
  private static List<Unit> unitsOf(int[] stretch, int[] spans, int offset) {
    TextData d = data();
    List<Unit> units = new ArrayList<>();
    for (int i = 0; i < stretch.length; i++) {
      int point = stretch[i];
      int span = spans[offset + i];
      Unit tail = units.isEmpty() ? null : units.get(units.size() - 1);
      if (span == 1) units.add(new Unit(point, true));
      else if (tail != null && (span == 2 || (point >= 0x80 && (isMark(point) || TextData.inRanges(point, d.foldRemove))))) tail.points.add(point);
      else units.add(new Unit(point, false));
    }
    return units;
  }

  /**
   * A right-to-left part as a screen sets it, read from the left: its units in reverse, with every number kept as it
   * is. A number is a run of digits, with any one of {@code + - , . / :} that has a digit directly on both sides.
   */
  private static List<Integer> mirrored(int[] part, int[] spans, int offset) {
    TextData d = data();
    List<Unit> units = unitsOf(part, spans, offset);
    int n = units.size();
    boolean[] digit = new boolean[n];
    boolean[] joiner = new boolean[n];
    for (int i = 0; i < n; i++) {
      Unit unit = units.get(i);
      int point = unit.points.get(0);
      digit[i] = !unit.placeholder && digitLike(point);
      joiner[i] = !unit.placeholder && point < 0x80 && d.numberJoiners.contains(String.valueOf((char) point));
    }
    List<List<Integer>> atoms = new ArrayList<>();
    for (int i = 0; i < n; i++) {
      boolean beforeDigit = i > 0 && digit[i - 1];
      boolean beforeJoiner = i > 0 && joiner[i - 1];
      boolean joins = (digit[i] && i > 0 && (beforeDigit || (beforeJoiner && i > 1 && digit[i - 2]))) || (joiner[i] && beforeDigit && i + 1 < n && digit[i + 1]);
      if (joins && !atoms.isEmpty()) atoms.get(atoms.size() - 1).addAll(units.get(i).points);
      else atoms.add(new ArrayList<>(units.get(i).points));
    }
    List<Integer> out = new ArrayList<>();
    for (int i = atoms.size() - 1; i >= 0; i--) out.addAll(atoms.get(i));
    return out;
  }

  /**
   * What stands between two parts of a line that is set from the other side: it runs the other way too, so its units
   * stand in reverse order.
   */
  private static List<Integer> turnedGap(int[] gap, int[] spans, int offset) {
    List<Unit> units = unitsOf(gap, spans, offset);
    List<Integer> out = new ArrayList<>();
    for (int i = units.size() - 1; i >= 0; i--) out.addAll(units.get(i).points);
    return out;
  }

  /** The orders a text with right-to-left characters is read in besides the one it was sent in. */
  static final class DisplayOrders {
    /** As an eye reads it from the left: each line from its first strong character, every line from the left, every line from the right. Those that differ. */
    final List<String> fromLeft;
    /** As an eye reads it from the right, where that differs from the order it was sent in. */
    final List<String> fromRight;

    DisplayOrders(List<String> fromLeft, List<String> fromRight) {
      this.fromLeft = fromLeft;
      this.fromRight = fromRight;
    }
  }

  private static void write(List<Integer> target, int[] line, int[] spans, int start, Segments s, boolean turn, boolean mirror) {
    // A line of one part has nothing to put in another order but what stands around the part. A screen sets a line
    // whose one part runs from the right from the right: what was sent before the part is shown after it
    boolean alone = false;
    if (s.parts == 1) {
      for (int[] segment : s.segments) alone |= segment[2] == RIGHT;
    }
    if (turn && (s.parts >= 2 || (mirror && alone))) {
      for (int i = s.segments.size() - 1; i >= 0; i--) piece(target, line, spans, start, s.segments.get(i), true, mirror);
    } else {
      for (int[] segment : s.segments) piece(target, line, spans, start, segment, false, mirror);
    }
  }

  private static void piece(List<Integer> target, int[] line, int[] spans, int start, int[] segment, boolean turn, boolean mirror) {
    int[] stretch = Arrays.copyOfRange(line, segment[0], segment[1]);
    int offset = start + segment[0];
    if (segment[2] == NEUTRAL) {
      if (turn) target.addAll(turnedGap(stretch, spans, offset));
      else for (int point : stretch) target.add(point);
    } else if (mirror && segment[2] == RIGHT) {
      target.addAll(mirrored(stretch, spans, offset));
    } else {
      for (int point : stretch) target.add(point);
    }
  }

  /**
   * The orders a screen shows a text in. A screen sets every line by itself. In a line set from the right, the parts
   * that run from the left stand in reverse order; in a line set from the left, an eye that reads from the right meets
   * the parts in reverse order.
   */
  static DisplayOrders displayOrders(String value) {
    TextData d = data();
    int[] points = codePoints(value);
    List<String> chars = Js.chars(value);
    // For each character: 0, or 1 for the "{" of a placeholder and 2 for the rest of it
    int[] spans = new int[points.length];
    for (int i = 0; i < chars.size(); i++) {
      Object[] found = chars.get(i).equals("{") ? placeholderAt(chars, i) : null;
      if (found == null) continue;
      int end = (Integer) found[0];
      spans[i] = 1;
      for (int j = i + 1; j < end; j++) spans[j] = 2;
      i = end - 1;
    }
    List<List<Integer>> out = new ArrayList<>();
    for (int i = 0; i < 5; i++) out.add(new ArrayList<Integer>());
    int start = 0;
    for (int at = 0; at <= points.length; at++) {
      boolean end = at == points.length || d.lineEnds.contains(new String(Character.toChars(points[at])));
      if (!end) continue;
      int[] line = Arrays.copyOfRange(points, start, at);
      Segments s = segmentsOf(line, spans, start);
      write(out.get(0), line, spans, start, s, s.first == RIGHT, true);
      write(out.get(1), line, spans, start, s, false, true);
      write(out.get(2), line, spans, start, s, true, true);
      write(out.get(3), line, spans, start, s, s.first == LEFT, false);
      write(out.get(4), line, spans, start, s, true, false);
      if (at < points.length) {
        for (List<Integer> target : out) target.add(points[at]);
      }
      start = at + 1;
    }
    List<String> fromLeft = new ArrayList<>();
    List<String> fromRight = new ArrayList<>();
    for (int i = 0; i < 5; i++) {
      String item = text(out.get(i));
      if (i < 3) {
        if (!fromLeft.contains(item)) fromLeft.add(item);
      } else if (!item.equals(value) && !fromRight.contains(item)) {
        fromRight.add(item);
      }
    }
    return new DisplayOrders(fromLeft, fromRight);
  }

  // WORDS

  private static @Nullable String at(List<String> chars, int index) {
    return index >= 0 && index < chars.size() ? chars.get(index) : null;
  }

  private static boolean isAsciiWord(@Nullable String c) {
    if (c == null || c.length() != 1) return false;
    char x = c.charAt(0);
    return (x >= 'a' && x <= 'z') || (x >= '0' && x <= '9');
  }

  private static boolean isDigit(@Nullable String c) {
    return c != null && c.length() == 1 && c.charAt(0) >= '0' && c.charAt(0) <= '9';
  }

  private static boolean isLetter(@Nullable String c) {
    return c != null && c.length() == 1 && c.charAt(0) >= 'a' && c.charAt(0) <= 'z';
  }

  private static boolean isWordChar(@Nullable String c) {
    if (c == null) return false;
    int codePoint = c.codePointAt(0);
    if (codePoint < 0x80) return isAsciiWord(c);
    return !TextData.inRanges(codePoint, data().separators);
  }

  /** True for a word character from U+0080 that isn't a mark: a letter or a digit that folding left in its own script. */
  private static boolean isForeign(String c) {
    int codePoint = c.codePointAt(0);
    return codePoint >= 0x80 && !TextData.inRanges(codePoint, data().separators) && !isMark(codePoint);
  }

  static final class Token {
    /** The word as folded, marks included. */
    String raw = "";
    /** The word without its marks. */
    String bare = "";
    /** {@link #bare} with look-alike signs and digits read as letters. */
    String key = "";
    /** One ASCII letter or digit. */
    boolean single;
    /** A sentence part ended between the word before and this one. */
    boolean breakBefore;
    /**
     * What stands between the word before and this one that ends a sentence part (ENDS_...): an end with nothing but
     * spaces and line breaks between that word and it, which ends nothing after a word that never ends a sentence, or
     * any other end; each with whether a question mark is among it. Kept so that a way that joins single letters into
     * a word can ask again which ends hold.
     */
    int ends;
    /** A comma stands between the word before and this one. */
    boolean commaBefore;
    /**
     * Something that parts what is said stands between the word before and this one, and is no comma and no sentence
     * end: a dash, a bullet, a colon, an ellipsis, a mark that ends nothing, a word that is left out. A request is
     * found across it. An excuse is not carried across it: for the excuses it is a comma.
     */
    boolean pauseBefore;
    /** The sentence part this word is in ends with a question mark. */
    boolean question;
    /** The name of the placeholder this word is: a place a phone fills in, and no word of the text. */
    @Nullable String placeholder;
    /** How many word characters of the text stand before this word (a placeholder counts as one). */
    int offset;
    /** How many word characters the word has (a placeholder: one). */
    int size;
    /** The first reading of the same order has no word that starts here with as many characters: this reading made it. */
    boolean cut;

    Token copy() {
      Token t = new Token();
      t.raw = raw;
      t.bare = bare;
      t.key = key;
      t.single = single;
      t.breakBefore = breakBefore;
      t.ends = ends;
      t.commaBefore = commaBefore;
      t.pauseBefore = pauseBefore;
      t.question = question;
      t.placeholder = placeholder;
      t.offset = offset;
      t.size = size;
      t.cut = cut;
      return t;
    }
  }

  private static @Nullable Token tokenAt(List<Token> stream, int index) {
    return index >= 0 && index < stream.size() ? stream.get(index) : null;
  }

  /** One past the {@code }} of the placeholder that starts at {@code at} ({@code {}, one of the five names, {@code }}), with its name; else null. */
  private static @Nullable Object[] placeholderAt(List<String> chars, int at) {
    if (!"{".equals(at(chars, at))) return null;
    for (String name : data().placeholders) {
      if (!"}".equals(at(chars, at + name.length() + 1))) continue;
      boolean same = true;
      for (int i = 0; i < name.length() && same; i++) same = String.valueOf(name.charAt(i)).equals(at(chars, at + 1 + i));
      if (same) return new Object[] {at + name.length() + 2, name};
    }
    return null;
  }

  /** The paragraph separator: a line break for the words of a text, and a sign between the groups of a number. */
  private static final String PARAGRAPH = "\u2029";

  // What ends a sentence part between two words: directly after the word before (nothing but spaces and line breaks
  // between), or after something else; and whether a question mark is among it
  private static final int ENDS_DIRECT = 1;
  private static final int ENDS_DIRECT_QUESTION = 2;
  private static final int ENDS_OTHER = 4;
  private static final int ENDS_OTHER_QUESTION = 8;

  /** The words of one way of reading a text, with what ends a sentence part after its last word. */
  private static final class Reading extends ArrayList<Token> {
    private static final long serialVersionUID = 1L;
    int tail;
  }

  private static boolean isOpenWord(@Nullable Token token) {
    return token != null && token.placeholder == null && data().openWords.contains(token.bare);
  }

  private static final class Tokenizer {
    final Reading output = new Reading();
    final StringBuilder current = new StringBuilder();
    final boolean latin;
    boolean foreign;
    boolean pendingBreak;
    boolean pendingComma;
    boolean pendingPause;
    int ends;
    int clauseStart;
    /** Whether the last character of the word being read that is no mark was a digit; null at a word's start. */
    @Nullable Boolean digit;
    /** True while nothing but spaces has been met since the last word. */
    boolean afterWord;
    /** The word characters met so far, and how many stood before the word being read. */
    int seen;
    int wordStart;

    Tokenizer(boolean latin) {
      this.latin = latin;
    }

    void flush() {
      if (current.length() == 0) return;
      String raw = current.toString();
      String bare = withoutMarks(raw);
      if (!bare.isEmpty() && !(latin && foreign && Js.codePoints(bare) == 1)) {
        if (pendingBreak) clauseStart = output.size();
        Token token = new Token();
        token.raw = raw;
        token.bare = bare;
        token.key = skeleton(bare);
        token.single = bare.length() == 1 && isAsciiWord(bare);
        token.breakBefore = pendingBreak && !output.isEmpty();
        token.commaBefore = pendingComma && !output.isEmpty();
        token.pauseBefore = pendingPause && !output.isEmpty();
        token.ends = output.isEmpty() ? 0 : ends;
        token.offset = wordStart;
        token.size = seen - wordStart;
        output.add(token);
        pendingBreak = false;
        pendingComma = false;
        pendingPause = false;
        ends = 0;
        afterWord = true;
      } else {
        // A word that is left out stands between its neighbours like a sign
        afterWord = false;
        pendingPause = true;
      }
      current.setLength(0);
      digit = null;
    }
  }

  /**
   * The words of a folded text, with what stands between them. A word is a run of ASCII letters and digits and of
   * characters from U+0080 that aren't separators; with {@code keepSigns}, a run of the inner signs with an ASCII
   * letter or digit on both sides is part of the word. A sentence part ends at a clause end that doesn't have a word
   * character directly on both sides, and at a blank line. One line break is a space. With {@code latin} (the Latin
   * reading) a word also ends where an ASCII letter or digit meets a letter of another script, and a word of one such
   * letter is no word. A placeholder is one word, which matches no entry.
   */
  private static List<Token> tokens(String folded, boolean keepSigns, boolean latin) {
    return tokens(folded, keepSigns, latin, false);
  }

  /**
   * With {@code digits}, a word also ends where a letter and a digit meet ({@code enter0your} is three words). A
   * pause (a hyphen, a dash, a bullet) ends a sentence part only as the first character of its line; a full stop next
   * to another is a pause too; and nothing ends a sentence part directly after an open word ("Enter your. PIN").
   */
  private static List<Token> tokens(String folded, boolean keepSigns, boolean latin, boolean digits) {
    TextData d = data();
    List<String> chars = Js.chars(folded);
    Tokenizer t = new Tokenizer(latin);
    int lineBreaks = 0;
    // True until the first character of a line that is no space
    boolean lineStart = true;
    for (int i = 0; i < chars.size(); i++) {
      String c = chars.get(i);
      Object[] filled = c.equals("{") ? placeholderAt(chars, i) : null;
      if (filled != null) {
        t.flush();
        String word = "{" + filled[1] + "}";
        if (t.pendingBreak) t.clauseStart = t.output.size();
        Token token = new Token();
        token.raw = word;
        token.bare = word;
        token.key = word;
        token.breakBefore = t.pendingBreak && !t.output.isEmpty();
        token.commaBefore = t.pendingComma && !t.output.isEmpty();
        token.pauseBefore = t.pendingPause && !t.output.isEmpty();
        token.ends = t.output.isEmpty() ? 0 : t.ends;
        token.placeholder = (String) filled[1];
        token.offset = t.seen;
        token.size = 1;
        t.seen++;
        t.output.add(token);
        t.pendingBreak = false;
        t.pendingComma = false;
        t.pendingPause = false;
        t.ends = 0;
        lineBreaks = 0;
        lineStart = false;
        t.afterWord = false;
        i = (Integer) filled[0] - 1;
        continue;
      }
      if (isWordChar(c)) {
        if (latin && !isMark(c.codePointAt(0))) {
          boolean other = isForeign(c);
          if (t.current.length() > 0 && other != t.foreign) t.flush();
          t.foreign = other;
        }
        if (digits && !isMark(c.codePointAt(0))) {
          // A letter after a digit, or a digit after a letter, starts a new word
          boolean now = isDigit(c);
          if (t.current.length() > 0 && t.digit != null && t.digit != now) t.flush();
          t.digit = now;
        }
        if (t.current.length() == 0) t.wordStart = t.seen;
        t.seen++;
        t.current.append(c);
        lineBreaks = 0;
        lineStart = false;
        continue;
      }
      if (keepSigns && d.innerSigns.contains(c) && isAsciiWord(at(chars, i - 1))) {
        int end = i;
        while (end < chars.size() && d.innerSigns.contains(chars.get(end))) end++;
        if (isAsciiWord(at(chars, end))) {
          for (int j = i; j < end; j++) t.current.append(chars.get(j));
          i = end - 1;
          continue;
        }
      }
      t.flush();
      // The last word is one that never ends a sentence, and nothing but spaces and line breaks came after it
      boolean direct = t.afterWord;
      boolean open = direct && isOpenWord(t.output.get(t.output.size() - 1));
      if (d.lineBreaks.contains(c)) {
        // A carriage return and its line feed are one line break
        if (!(c.equals("\n") && "\r".equals(at(chars, i - 1)))) lineBreaks++;
        if (lineBreaks >= 2) t.ends |= direct ? ENDS_DIRECT : ENDS_OTHER;
        if (lineBreaks >= 2 && !open) t.pendingBreak = true;
        // One line break is a space for a request ("Enter your", new line, "PIN"), and parts what is said for an excuse
        t.pendingPause = true;
        lineStart = true;
        continue;
      }
      if (d.spaces.contains(c)) continue;
      lineBreaks = 0;
      t.afterWord = false;
      boolean between = isWordChar(at(chars, i - 1)) && isWordChar(at(chars, i + 1));
      if (d.pauses.contains(c)) {
        // A hyphen, a dash or a bullet starts an item of a list at the start of a line, and is a pause anywhere else
        if (lineStart) t.ends |= direct ? ENDS_DIRECT : ENDS_OTHER;
        if (lineStart && !open) t.pendingBreak = true;
        // Between two words that it does not join ("re-enter"), it parts what is said
        if (!between) t.pendingPause = true;
        lineStart = false;
        continue;
      }
      lineStart = false;
      boolean ellipsis = c.equals(".") && (".".equals(at(chars, i - 1)) || ".".equals(at(chars, i + 1)));
      // Directly between two word characters a mark ends nothing ("3.5", "your.pin")
      boolean ending = d.clauseEnds.contains(c) && !between && !ellipsis;
      if (ending) {
        boolean asked = d.questionMarks.contains(c);
        t.ends |= (direct ? ENDS_DIRECT : ENDS_OTHER) | (asked ? (direct ? ENDS_DIRECT_QUESTION : ENDS_OTHER_QUESTION) : 0);
      }
      if (ending && !open) {
        t.pendingBreak = true;
        if (d.questionMarks.contains(c)) {
          for (int j = t.clauseStart; j < t.output.size(); j++) t.output.get(j).question = true;
        }
      } else if (d.commas.contains(c)) {
        t.pendingComma = true;
      } else if (!d.quotes.contains(c) && !(between && d.wordJoiners.contains(c))) {
        // Anything else that stands between two words parts what is said: a mark that ends nothing, a colon, a
        // bracket, a symbol. A request is read across it, an excuse is not. A quotation mark parts nothing, and
        // neither does a colon or a slash inside a word ("12:30", "and/or")
        t.pendingPause = true;
      }
    }
    t.flush();
    t.output.tail = t.ends;
    return t.output;
  }

  /**
   * Says again where the sentence parts of a way end, from what stands between its words: for a way whose words are
   * not the ones the text was cut into. The word before a sentence end is the word of the way that is read:
   * "y.o.u.r." joined of its letters is "your", after which nothing ends a sentence part.
   */
  private static void settle(List<Token> stream, int tail) {
    int start = 0;
    for (int i = 0; i < stream.size(); i++) {
      Token token = stream.get(i);
      token.question = false;
      if (i == 0) {
        token.breakBefore = false;
        continue;
      }
      boolean open = isOpenWord(stream.get(i - 1));
      // An end directly after a word that never ends a sentence ends nothing, and parts what is said
      if ((token.ends & ENDS_DIRECT) != 0 && open) token.pauseBefore = true;
      token.breakBefore = (token.ends & ENDS_OTHER) != 0 || ((token.ends & ENDS_DIRECT) != 0 && !open);
      if (!token.breakBefore) continue;
      if ((token.ends & ENDS_OTHER_QUESTION) != 0 || ((token.ends & ENDS_DIRECT_QUESTION) != 0 && !open)) asked(stream, start, i);
      start = i;
    }
    if ((tail & ENDS_OTHER_QUESTION) != 0 || ((tail & ENDS_DIRECT_QUESTION) != 0 && !stream.isEmpty() && !isOpenWord(stream.get(stream.size() - 1)))) asked(stream, start, stream.size());
  }

  /**
   * A line break between two groups of a number. A paragraph separator is a sign there like any other: a screen that
   * draws nothing for it shows the groups together.
   */
  private static boolean numberLineBreak(String c) {
    return !c.equals(PARAGRAPH) && data().lineBreaks.contains(c);
  }

  private static void asked(List<Token> stream, int from, int to) {
    for (int j = from; j < to; j++) stream.get(j).question = true;
  }

  /** The same words with every run of two or more single-character words joined into one, or null when there is none. */
  private static @Nullable List<Token> joinedSingles(List<Token> plain) {
    Reading output = new Reading();
    List<Token> run = new ArrayList<>();
    boolean joined = false;
    for (int i = 0; i <= plain.size(); i++) {
      Token token = i < plain.size() ? plain.get(i) : null;
      if (token != null && token.single) {
        run.add(token);
        continue;
      }
      if (run.size() >= 2) {
        StringBuilder raw = new StringBuilder();
        StringBuilder bare = new StringBuilder();
        for (Token r : run) {
          raw.append(r.raw);
          bare.append(r.bare);
        }
        Token first = run.get(0).copy();
        Token lastOfRun = run.get(run.size() - 1);
        first.size = lastOfRun.offset + lastOfRun.size - first.offset;
        first.raw = raw.toString();
        first.bare = bare.toString();
        first.key = skeleton(first.bare);
        first.single = false;
        output.add(first);
        joined = true;
      } else {
        for (Token r : run) output.add(r.copy());
      }
      run = new ArrayList<>();
      if (token != null) output.add(token.copy());
    }
    if (!joined) return null;
    // The words of this way are its own: which sentence ends hold is asked of them
    int tail = plain instanceof Reading ? ((Reading) plain).tail : 0;
    settle(output, tail);
    output.tail = tail;
    return output;
  }

  /** The readings of one folded text: with the signs inside words kept and as separators, each with single characters joined. */
  private static void readingsOf(String folded, boolean latin, List<List<Token>> into) {
    List<Token> kept = tokens(folded, true, latin);
    List<List<Token>> base = new ArrayList<>();
    base.add(kept);
    boolean signs = false;
    boolean lettersAndDigits = false;
    for (Token token : kept) {
      for (String sign : data().innerSigns) {
        if (token.raw.contains(sign)) signs = true;
      }
      if (token.placeholder == null && hasDigit(token.bare) && hasNonDigit(token.bare)) lettersAndDigits = true;
    }
    if (signs) base.add(tokens(folded, false, latin));
    // A word of letters and digits is also read with a word ending wherever the two meet ("enter0your")
    if (lettersAndDigits) base.add(tokens(folded, false, latin, true));
    for (List<Token> stream : base) {
      into.add(stream);
      List<Token> joined = joinedSingles(stream);
      if (joined != null) into.add(joined);
    }
  }

  private static boolean hasDigit(String text) {
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (c >= '0' && c <= '9') return true;
    }
    return false;
  }

  private static boolean hasNonDigit(String text) {
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (c < '0' || c > '9') return true;
    }
    return false;
  }

  /** True when a folded text holds a letter or a digit of a script other than the Latin one. */
  private static boolean hasForeign(String folded) {
    for (String c : Js.chars(folded)) {
      if (c.codePointAt(0) >= 0x80 && isForeign(c)) return true;
    }
    return false;
  }

  /** A text folded once, for the rules that look at it. */
  static final class PreparedText {
    final String value;
    final String folded;
    final String direction;
    /** The number of code points of the folded text. */
    final int foldedLength;

    @Nullable List<List<Token>> streams;
    /** Which order of the text each reading reads. */
    List<String> families = new ArrayList<>();
    /** The first reading of each order. */
    Map<String, Integer> firsts = new HashMap<>();
    @Nullable DisplayOrders orders;

    PreparedText(String value) {
      this.value = value;
      this.folded = fold(value);
      this.direction = textDirection(value);
      this.foldedLength = Js.codePoints(folded);
    }
  }

  static PreparedText prepare(String value) {
    return new PreparedText(value);
  }

  /**
   * Every way a text's words are read: as the text was sent (with the inner signs as letters, and as separators when
   * that differs; each with runs of single characters joined); the same in the Latin reading, for a text that holds a
   * letter of another script; and for a text with right-to-left characters, the same for every order a screen shows
   * it in: the orders an eye reads from the left in the Latin reading, the orders an eye reads from the right in full.
   */
  private static List<List<Token>> streamsOf(PreparedText prepared) {
    List<List<Token>> cached = prepared.streams;
    if (cached != null) return cached;
    List<List<Token>> streams = new ArrayList<>();
    List<String> families = new ArrayList<>();
    boolean mixed = prepared.direction.equals("mixed");
    List<String> folds = new ArrayList<>();
    List<@Nullable DisplayOrders> orders = new ArrayList<>();
    folds.add(prepared.folded);
    orders.add(mixed ? ordersOf(prepared) : null);
    // The same text with its glued words set apart: at a capital, and where an invisible character stands
    String apart = capitalsApart(prepared.value);
    String foldedApart = fold(apart, true);
    if (!foldedApart.equals(prepared.folded)) {
      folds.add(foldedApart);
      orders.add(mixed ? foldedOrders(apart, true) : null);
    }
    for (int t = 0; t < folds.size(); t++) {
      read(folds.get(t), false, "sent", streams, families);
      DisplayOrders order = orders.get(t);
      if (order != null) {
        for (int i = 0; i < order.fromLeft.size(); i++) read(order.fromLeft.get(i), true, "left " + i, streams, families);
        for (int i = 0; i < order.fromRight.size(); i++) read(order.fromRight.get(i), false, "right " + i, streams, families);
      } else if (hasForeign(folds.get(t))) {
        read(folds.get(t), true, "sent", streams, families);
      }
    }
    // The first reading of each order says which words a reader sees: a word of a later reading that it doesn't cut
    // the same way was made by that reading
    Map<String, Integer> firsts = new HashMap<>();
    Map<String, Set<String>> cuts = new HashMap<>();
    for (int index = 0; index < streams.size(); index++) {
      String family = families.get(index);
      Set<String> seen = cuts.get(family);
      if (seen == null) {
        seen = new HashSet<>();
        for (Token token : streams.get(index)) seen.add(token.offset + ":" + token.size);
        cuts.put(family, seen);
        firsts.put(family, index);
        continue;
      }
      for (Token token : streams.get(index)) {
        if (!seen.contains(token.offset + ":" + token.size)) token.cut = true;
      }
    }
    prepared.streams = streams;
    prepared.families = families;
    prepared.firsts = firsts;
    return streams;
  }

  private static void read(String folded, boolean latin, String family, List<List<Token>> streams, List<String> families) {
    readingsOf(folded, latin, streams);
    while (families.size() < streams.size()) families.add(family);
  }

  /** The orders a screen shows a text in, each folded. */
  private static DisplayOrders foldedOrders(String value, boolean apart) {
    DisplayOrders shown = displayOrders(value);
    List<String> left = new ArrayList<>();
    for (String item : shown.fromLeft) left.add(fold(item, apart));
    List<String> right = new ArrayList<>();
    for (String item : shown.fromRight) right.add(fold(item, apart));
    return new DisplayOrders(left, right);
  }

  /** The orders a screen shows a text in, each folded. Empty for a text without right-to-left characters. */
  private static DisplayOrders ordersOf(PreparedText prepared) {
    DisplayOrders orders = prepared.orders;
    if (orders == null) {
      if (!prepared.direction.equals("mixed")) {
        orders = new DisplayOrders(Collections.<String>emptyList(), Collections.<String>emptyList());
      } else {
        orders = foldedOrders(prepared.value, false);
      }
      prepared.orders = orders;
    }
    return orders;
  }

  // LIST ENTRIES

  enum Kind {
    LOOSE,
    EXACT,
    UNSPACED
  }

  static final class Entry {
    /** The entry as it was written (reported in refusals), without a leading {@code =}. */
    String written = "";
    Kind kind = Kind.LOOSE;
    /** The entry's words as folded, marks included. */
    List<String> raws = new ArrayList<>();
    /** The same without marks. */
    List<String> bares = new ArrayList<>();
    /** The same with look-alikes read as letters. */
    List<String> keys = new ArrayList<>();
    /** For unspaced entries: the entry's words run together, without marks. */
    String run = "";
  }

  /** Prepares a list entry: with a leading {@code =} it is exact; in a script written without spaces, unspaced; otherwise loose. */
  private static @Nullable Entry makeEntry(String written) {
    boolean exact = written.startsWith("=");
    String shown = Js.trimSpaces(exact ? written.substring(1) : written);
    String folded = fold(shown);
    List<Token> words = tokens(folded, true, false);
    if (words.isEmpty()) return null;
    Entry entry = new Entry();
    entry.written = shown;
    for (Token t : words) {
      entry.raws.add(t.raw);
      entry.bares.add(t.bare);
      entry.keys.add(t.key);
    }
    if (exact) {
      entry.kind = Kind.EXACT;
    } else {
      for (int cp : codePoints(folded)) {
        if (TextData.inRanges(cp, data().unspacedScripts)) {
          entry.kind = Kind.UNSPACED;
          entry.run = String.join("", entry.bares);
          break;
        }
      }
    }
    return entry;
  }

  private static List<Entry> entries(List<String> items) {
    Set<String> seen = new HashSet<>();
    List<Entry> output = new ArrayList<>();
    for (String item : items) {
      Entry prepared = makeEntry(item);
      if (prepared == null) continue;
      String key = prepared.kind.name().toLowerCase(java.util.Locale.ROOT) + ":" + String.join(" ", prepared.kind == Kind.EXACT ? prepared.raws : prepared.keys);
      if (seen.add(key)) output.add(prepared);
    }
    return output;
  }

  private static List<Entry> notUnspaced(List<Entry> items) {
    List<Entry> out = new ArrayList<>();
    for (Entry e : items) {
      if (e.kind != Kind.UNSPACED) out.add(e);
    }
    return out;
  }

  /** True for a placeholder whose value may be any few words (a name), as opposed to an amount or the app's own count. */
  private static boolean anyWords(Token token) {
    return token.placeholder != null && Boolean.TRUE.equals(data().placeholderWords.get(token.placeholder));
  }

  private static boolean plural(String key, String want) {
    if (key.length() <= want.length() || !key.startsWith(want)) return false;
    if (key.length() == want.length() + 1) return key.endsWith("s");
    return key.length() == want.length() + 2 && key.endsWith("es");
  }

  /** The parts of an entry {@link #wordsEnd} compares. */
  private interface Words {
    Kind kind();

    List<String> raws();

    List<String> keys();
  }

  private static Words words(final Entry e) {
    return new Words() {
      @Override
      public Kind kind() {
        return e.kind;
      }

      @Override
      public List<String> raws() {
        return e.raws;
      }

      @Override
      public List<String> keys() {
        return e.keys;
      }
    };
  }

  /**
   * One past the last word when the words of an entry stand at {@code at}, inside one sentence part; else -1. A loose
   * word matches a text word with the same letters once marks are set aside and look-alikes are read as letters; it may
   * also be two neighbouring text words run together, or three when the middle one is short. With {@code noun}, a final
   * {@code s} or {@code es} on the text word is allowed. An exact word matches only itself, marks included.
   */
  private static int wordsEnd(List<Token> stream, int at, Entry item, boolean noun, int index) {
    if (index == item.keys.size()) return at;
    Token token = tokenAt(stream, at);
    if (token == null || (index > 0 && token.breakBefore)) return -1;
    // A placeholder whose value may be any words stands for any one word of an entry of several words
    if (token.placeholder != null) return item.keys.size() >= 2 && anyWords(token) ? wordsEnd(stream, at + 1, item, noun, index + 1) : -1;
    if (item.kind == Kind.EXACT) return token.raw.equals(item.raws.get(index)) ? wordsEnd(stream, at + 1, item, noun, index + 1) : -1;
    String want = item.keys.get(index);
    if (token.key.equals(want) || (noun && plural(token.key, want))) {
      int end = wordsEnd(stream, at + 1, item, noun, index + 1);
      if (end >= 0) return end;
    }
    Token next = tokenAt(stream, at + 1);
    if (next != null && !next.breakBefore && !next.commaBefore && next.placeholder == null) {
      String key = token.key + next.key;
      if (key.equals(want) || (noun && plural(key, want))) {
        int end = wordsEnd(stream, at + 2, item, noun, index + 1);
        if (end >= 0) return end;
      }
      // Three neighbouring words, when the middle one is short: "pass wo rd"
      if (joinsThree(stream, at)) {
        String three = key + stream.get(at + 2).key;
        if (three.equals(want) || (noun && plural(three, want))) return wordsEnd(stream, at + 3, item, noun, index + 1);
      }
    }
    return -1;
  }

  private static int wordsEnd(List<Token> stream, int at, Entry item, boolean noun) {
    return wordsEnd(stream, at, item, noun, 0);
  }

  /** True when the words at {@code at}, {@code at + 1} and {@code at + 2} may be read as one. */
  private static boolean joinsThree(List<Token> stream, int at) {
    Token middle = tokenAt(stream, at + 1);
    Token last = tokenAt(stream, at + 2);
    if (middle == null || last == null || last.breakBefore || last.commaBefore || last.placeholder != null) return false;
    return Js.codePoints(middle.bare) <= data().joinedMiddle;
  }

  /** What an index holds: the entry's kind, its first raw word and its first key. */
  private interface Indexed {
    Kind kindOf();

    String firstRaw();

    String firstKey();

    int wordCount();
  }

  /** Entries by their first word, so a text is walked once whatever the length of the list. */
  private static final class Index<T> {
    private final Map<String, List<T>> loose = new HashMap<>();
    private final Map<String, List<T>> exact = new HashMap<>();
    private final Map<T, Integer> order = new HashMap<>();
    /** The entries of several words, in the order of the list: what a placeholder may be the first word of. */
    private final List<T> several = new ArrayList<>();
    final int size;

    Index(List<T> items, java.util.function.Function<T, Indexed> view) {
      size = items.size();
      for (T item : items) {
        Indexed v = view.apply(item);
        order.put(item, order.size());
        if (v.wordCount() >= 2) several.add(item);
        boolean isExact = v.kindOf() == Kind.EXACT;
        Map<String, List<T>> map = isExact ? exact : loose;
        map.computeIfAbsent(isExact ? v.firstRaw() : v.firstKey(), k -> new ArrayList<>()).add(item);
      }
    }

    private void add(List<T> output, @Nullable List<T> list) {
      if (list == null) return;
      for (T item : list) {
        if (!output.contains(item)) output.add(item);
      }
    }

    /** The entries that could start at {@code at}, in the order of the list. */
    List<T> candidates(List<Token> stream, int at, boolean noun) {
      Token token = stream.get(at);
      if (token.placeholder != null) return anyWords(token) ? several : Collections.<T>emptyList();
      List<T> output = new ArrayList<>();
      add(output, exact.get(token.raw));
      List<String> keys = new ArrayList<>();
      keys.add(token.key);
      Token next = tokenAt(stream, at + 1);
      if (next != null && !next.breakBefore && !next.commaBefore && next.placeholder == null) {
        keys.add(token.key + next.key);
        if (joinsThree(stream, at)) keys.add(token.key + next.key + stream.get(at + 2).key);
      }
      for (String key : keys) {
        add(output, loose.get(key));
        if (noun && key.endsWith("s")) {
          add(output, loose.get(key.substring(0, key.length() - 1)));
          if (key.endsWith("es")) add(output, loose.get(key.substring(0, key.length() - 2)));
        }
      }
      if (output.size() >= 2) output.sort((a, b) -> Integer.compare(order.get(a), order.get(b)));
      return output;
    }
  }

  private static Indexed viewOf(final Entry e) {
    return new Indexed() {
      @Override
      public Kind kindOf() {
        return e.kind;
      }

      @Override
      public String firstRaw() {
        return e.raws.get(0);
      }

      @Override
      public String firstKey() {
        return e.keys.get(0);
      }

      @Override
      public int wordCount() {
        return e.keys.size();
      }
    };
  }

  private static Index<Entry> entryIndex(List<Entry> items) {
    return new Index<>(items, TextRules::viewOf);
  }

  /** Single words compared strictly: a plain entry by the word without its marks, an exact one marks and all. */
  private static final class WordSet {
    private final Set<String> bares = new HashSet<>();
    private final Set<String> raws = new HashSet<>();

    WordSet(List<String> items) {
      for (Entry item : entries(items)) {
        if (item.kind == Kind.UNSPACED || item.bares.size() != 1) continue;
        if (item.kind == Kind.EXACT) raws.add(item.raws.get(0));
        else bares.add(item.bares.get(0));
      }
    }

    boolean has(@Nullable Token token) {
      return token != null && !token.cut && (bares.contains(token.bare) || raws.contains(token.raw));
    }
  }

  /** True when the words of a strictly compared entry stand at {@code at}, inside one sentence part. */
  private static boolean strictAt(List<Token> stream, int at, Entry item) {
    if (at < 0 || at + item.bares.size() > stream.size()) return false;
    for (int j = 0; j < item.bares.size(); j++) {
      Token token = stream.get(at + j);
      // A word that the reading made is none of them
      if (token.cut || (j > 0 && token.breakBefore)) return false;
      if (item.kind == Kind.EXACT ? !token.raw.equals(item.raws.get(j)) : !token.bare.equals(item.bares.get(j))) return false;
    }
    return true;
  }

  // BLOCKED WORDS AND ALLOWED PHRASES

  /** A prepared word list: built once from the rules, used for every text. */
  public static final class WordList {
    final List<Entry> blockedOrder;
    final Index<Entry> blocked;
    /** Allowed phrases are compared strictly: with or without accents, never through look-alikes. */
    final List<Entry> allowed;

    WordList(List<Entry> blocked, List<Entry> allowed) {
      this.blockedOrder = blocked;
      this.blocked = entryIndex(notUnspaced(blocked));
      this.allowed = allowed;
    }
  }

  /** Prepares blocked words and allowed phrases. */
  public static WordList wordList(List<String> blocked, List<String> allowedPhrases) {
    return new WordList(entries(blocked), entries(allowedPhrases));
  }

  /**
   * Where the allowed phrases stand in the first reading of an order: for each match, the place of its first character
   * and the place after its last. Allowed phrases are looked for in that reading and in no other.
   */
  private static List<int[]> allowedPlaces(List<Token> stream, WordList list) {
    List<int[]> covered = new ArrayList<>();
    for (Entry phrase : list.allowed) {
      if (phrase.kind == Kind.UNSPACED) continue;
      for (int i = 0; i + phrase.bares.size() <= stream.size(); i++) {
        if (!strictAt(stream, i, phrase)) continue;
        Token last = stream.get(i + phrase.bares.size() - 1);
        covered.add(new int[] {stream.get(i).offset, last.offset + last.size});
      }
    }
    return covered;
  }

  /** The allowed places of each order of a text, made when first asked for. */
  private static final class Places {
    private final PreparedText text;
    private final List<List<Token>> streams;
    private final WordList list;
    private final Map<String, List<int[]>> made = new HashMap<>();

    Places(PreparedText text, List<List<Token>> streams, WordList list) {
      this.text = text;
      this.streams = streams;
      this.list = list;
    }

    List<int[]> of(String family) {
      List<int[]> places = made.get(family);
      if (places == null) {
        places = allowedPlaces(streams.get(text.firsts.get(family)), list);
        made.put(family, places);
      }
      return places;
    }
  }

  /** True when the words from {@code from} up to {@code to} of a reading stand inside one match of an allowed phrase. */
  private static boolean inside(List<Token> stream, int from, int to, List<int[]> covered) {
    if (covered.isEmpty() || to <= from) return false;
    Token last = stream.get(to - 1);
    int low = stream.get(from).offset;
    int high = last.offset + last.size;
    for (int[] c : covered) {
      if (low >= c[0] && high <= c[1]) return true;
    }
    return false;
  }

  /**
   * The blocked words in a text, as they are written in the list, in the list's order. An occurrence inside an allowed
   * phrase doesn't count; any other occurrence of the same word still does.
   */
  public static List<String> blockedWords(String text, WordList list) {
    return blockedWords(prepare(text), list);
  }

  static List<String> blockedWords(PreparedText prepared, WordList list) {
    if (list.blockedOrder.isEmpty()) return new ArrayList<>();
    List<List<Token>> streams = streamsOf(prepared);
    // An occurrence counts unless its words stand inside an allowed phrase of the first reading of its order
    Places places = new Places(prepared, streams, list);
    Set<Entry> hit = new HashSet<>();
    for (int index = 0; index < streams.size(); index++) {
      List<Token> stream = streams.get(index);
      List<int[]> covered = places.of(prepared.families.get(index));
      for (int at = 0; at < stream.size(); at++) {
        for (Entry item : list.blocked.candidates(stream, at, true)) {
          if (hit.contains(item)) continue;
          int end = wordsEnd(stream, at, item, true);
          if (end >= 0 && !inside(stream, at, end, covered)) hit.add(item);
        }
      }
    }
    // For scripts written without spaces: the text's words run together, with allowed phrases cut out of it
    List<Entry> unspaced = new ArrayList<>();
    for (Entry e : list.blockedOrder) {
      if (e.kind == Kind.UNSPACED) unspaced.add(e);
    }
    if (!unspaced.isEmpty()) {
      StringBuilder joined = new StringBuilder();
      for (Token t : streams.get(0)) joined.append(t.bare);
      String run = joined.toString();
      for (Entry phrase : list.allowed) {
        if (phrase.kind == Kind.UNSPACED && !phrase.run.isEmpty()) run = String.join(" ", run.split(Pattern.quote(phrase.run), -1));
      }
      for (Entry item : unspaced) {
        if (run.contains(item.run)) hit.add(item);
      }
    }
    List<String> out = new ArrayList<>();
    for (Entry e : list.blockedOrder) {
      if (hit.contains(e)) out.add(e.written);
    }
    return out;
  }

  // REQUESTS FOR SECRETS

  /** A request entry: one or more runs of words; {@code ...} between runs stands for up to a few other words. */
  private static final class RequestPattern {
    String written = "";
    Kind kind = Kind.LOOSE;
    List<String> raws = new ArrayList<>();
    List<String> keys = new ArrayList<>();
    List<Entry> parts = new ArrayList<>();
    /** The number of words, for choosing the longest entry that starts at a word. */
    int words;
  }

  private static Indexed viewOf(final RequestPattern p) {
    return new Indexed() {
      @Override
      public Kind kindOf() {
        return p.kind;
      }

      @Override
      public String firstRaw() {
        return p.raws.get(0);
      }

      @Override
      public String firstKey() {
        return p.keys.get(0);
      }

      @Override
      public int wordCount() {
        return p.keys.size();
      }
    };
  }

  private static @Nullable RequestPattern makePattern(String written) {
    boolean exact = written.startsWith("=");
    String body = exact ? written.substring(1) : written;
    List<Entry> parts = new ArrayList<>();
    for (String piece : body.split(Pattern.quote("..."), -1)) {
      Entry part = makeEntry((exact ? "=" : "") + Js.trimSpaces(piece));
      if (part == null || part.kind == Kind.UNSPACED) return null;
      parts.add(part);
    }
    if (parts.isEmpty()) return null;
    RequestPattern p = new RequestPattern();
    p.written = Js.trimSpaces(body);
    p.kind = parts.get(0).kind;
    p.raws = parts.get(0).raws;
    p.keys = parts.get(0).keys;
    p.parts = parts;
    for (Entry part : parts) p.words += part.keys.size();
    return p;
  }

  /** One past the last word of the pattern when it stands at {@code at}, else -1. */
  private static int patternEnd(List<Token> stream, RequestPattern item, int at, List<int[]> pieces) {
    int end = at;
    for (int index = 0; index < item.parts.size(); index++) {
      Entry part = item.parts.get(index);
      int found = -1;
      for (int gap = 0; gap <= (index == 0 ? 0 : data().requestGap); gap++) {
        int start = end + gap;
        if (index > 0) {
          Token token = tokenAt(stream, start);
          if (token == null || token.breakBefore) break;
        }
        int partEnd = wordsEnd(stream, start, part, false);
        if (partEnd >= 0) {
          found = partEnd;
          pieces.add(new int[] {start, partEnd});
          break;
        }
      }
      if (found < 0) return -1;
      end = found;
    }
    return end;
  }

  private static final class RequestGroup {
    final Index<RequestPattern> requests;
    final Index<Entry> after;
    final WordSet own;
    final WordSet secondPerson;
    final WordSet subordinators;
    final WordSet openers;
    final List<Entry> negations;
    final List<Entry> subjectNegations;
    final WordSet prepositions;
    final WordSet determiners;
    final WordSet pronouns;
    final WordSet auxiliaries;
    final WordSet linked;
    final WordSet particles;
    final WordSet conjunctions;
    final WordSet softeners;
    final WordSet emphasis;
    final WordSet voidBefore;
    final List<Entry> conditions;
    final WordSet ask;
    final WordSet objects;
    final WordSet to;
    final WordSet askingForms;
    final WordSet announcing;
    final WordSet hostile;
    final WordSet neutral;
    final List<Entry> warnings;
    final WordSet cautions;
    final WordSet reaching;
    final List<Entry> posing;
    final WordSet thirdPerson;
    final WordSet demonstratives;
    final WordSet relatives;
    final WordSet verdicts;
    final WordSet being;
    final WordSet articles;
    final WordSet refusals;
    final WordSet firstPerson;
    /** This language's own words that are written with a mark and would otherwise read as a secret word without it. */
    final Set<String> ownMarked = new HashSet<>();

    RequestGroup(TextData.RequestWords words, List<RequestPattern> patterns) {
      for (List<String> list : Arrays.asList(words.requests, words.after, words.negations, words.auxiliaries, words.linked, words.conjunctions, words.softeners, words.conditions)) {
        for (Entry item : entries(list)) {
          if (item.kind == Kind.EXACT && item.raws.size() == 1 && !item.raws.get(0).equals(item.bares.get(0))) ownMarked.add(item.raws.get(0));
        }
      }
      requests = new Index<>(patterns, TextRules::viewOf);
      after = entryIndex(notUnspaced(entries(words.after)));
      own = new WordSet(words.own);
      secondPerson = new WordSet(words.secondPerson);
      subordinators = new WordSet(words.subordinators);
      openers = new WordSet(words.openers);
      negations = notUnspaced(entries(words.negations));
      subjectNegations = notUnspaced(entries(words.subjectNegations));
      prepositions = new WordSet(words.prepositions);
      determiners = new WordSet(words.determiners);
      pronouns = new WordSet(words.pronouns);
      auxiliaries = new WordSet(words.auxiliaries);
      linked = new WordSet(words.linked);
      particles = new WordSet(words.particles);
      conjunctions = new WordSet(words.conjunctions);
      softeners = new WordSet(words.softeners);
      emphasis = new WordSet(words.emphasis);
      voidBefore = new WordSet(words.voidBefore);
      conditions = notUnspaced(entries(words.conditions));
      ask = new WordSet(words.ask);
      objects = new WordSet(words.objects);
      to = new WordSet(words.to);
      askingForms = new WordSet(words.askingForms);
      announcing = new WordSet(words.announcing);
      hostile = new WordSet(words.hostile);
      neutral = new WordSet(words.neutral);
      warnings = notUnspaced(entries(words.warnings));
      cautions = new WordSet(words.cautions);
      reaching = new WordSet(words.reaching);
      posing = notUnspaced(entries(words.posing));
      thirdPerson = new WordSet(words.thirdPerson);
      demonstratives = new WordSet(words.demonstratives);
      relatives = new WordSet(words.relatives);
      verdicts = new WordSet(words.verdicts);
      being = new WordSet(words.being);
      articles = new WordSet(words.articles);
      refusals = new WordSet(words.refusals);
      firstPerson = new WordSet(words.firstPerson);
    }
  }

  /** The prepared rule against requests for secrets: built once from the settings, used for every text. */
  public static final class SecretRequestRules {
    final List<RequestGroup> groups;
    final Index<Entry> secrets;

    SecretRequestRules(List<RequestGroup> groups, Index<Entry> secrets) {
      this.groups = groups;
      this.secrets = secrets;
    }
  }

  /**
   * Prepares the rule. {@code languages} choose the built-in lists; {@code extraSecrets} and {@code extraRequests} are
   * the organisation's own additions (request words are added to every chosen language). No language: the rule is
   * off.
   */
  public static SecretRequestRules secretRequestRules(List<String> languages, List<String> extraSecrets, List<String> extraRequests) {
    TextData d = data();
    List<RequestGroup> groups = new ArrayList<>();
    List<String> secretWords = new ArrayList<>(d.secretWords.getOrDefault("all", Collections.<String>emptyList()));
    for (String language : languages) {
      TextData.RequestWords words = d.requestWords.get(language);
      if (words == null) continue;
      List<String> own = d.secretWords.get(language);
      if (own != null) secretWords.addAll(own);
      List<RequestPattern> patterns = new ArrayList<>();
      List<String> requestTexts = new ArrayList<>(words.requests);
      requestTexts.addAll(extraRequests);
      for (String text : requestTexts) {
        RequestPattern p = makePattern(text);
        if (p != null) patterns.add(p);
      }
      groups.add(new RequestGroup(words, patterns));
    }
    List<Entry> secrets = new ArrayList<>();
    if (!groups.isEmpty()) {
      List<String> all = new ArrayList<>(secretWords);
      all.addAll(extraSecrets);
      secrets = notUnspaced(entries(all));
    }
    return new SecretRequestRules(groups, entryIndex(secrets));
  }

  /** The request entries of one group as they stand in one reading. */
  private static final class Requests {
    /** For each word: one past the last word of the longest request entry that starts there (0: none). */
    final int[] ends;
    /** For each word that such an entry ends on: where the entry starts (-1: none). */
    final int[] startOf;
    final RequestPattern[] entries;
    /** For each word that an entry starts at: where the pieces of that entry stand. */
    final List<List<int[]>> pieces = new ArrayList<>();

    Requests(int size) {
      for (int i = 0; i < size; i++) pieces.add(null);
      ends = new int[size];
      startOf = new int[size];
      Arrays.fill(startOf, -1);
      entries = new RequestPattern[size];
    }
  }

  private static Requests requestsOf(RequestGroup group, List<Token> stream) {
    Requests out = new Requests(stream.size());
    for (int at = 0; at < stream.size(); at++) {
      RequestPattern best = null;
      int bestEnd = -1;
      List<int[]> bestPieces = new ArrayList<>();
      for (RequestPattern request : group.requests.candidates(stream, at, false)) {
        List<int[]> stands = new ArrayList<>();
        int end = patternEnd(stream, request, at, stands);
        if (end >= 0 && (best == null || request.words > best.words)) {
          best = request;
          bestEnd = end;
          bestPieces = stands;
        }
      }
      if (best == null) continue;
      out.ends[at] = bestEnd;
      out.entries[at] = best;
      out.pieces.set(at, bestPieces);
      if (out.startOf[bestEnd - 1] == -1) out.startOf[bestEnd - 1] = at;
    }
    return out;
  }

  /** Where a negation that ends on the word at {@code end} starts, or -1. A negation right after a word of {@code voidBefore} is none. */
  private static int negationEnding(RequestGroup group, List<Token> stream, int end) {
    for (Entry negation : group.negations) {
      int start = end - negation.bares.size() + 1;
      if (!strictAt(stream, start, negation)) continue;
      boolean voided = start > 0 && !stream.get(start).breakBefore && group.voidBefore.has(stream.get(start - 1));
      if (!voided) return start;
    }
    return -1;
  }

  /** True when the request entry that starts at {@code start} is not the last of a list. */
  private static boolean listed(RequestGroup group, List<Token> stream, int start, Requests requests) {
    int end = requests.ends[start];
    Token after = tokenAt(stream, end);
    if (end <= 0 || after == null || after.breakBefore) return false;
    if (group.conjunctions.has(after)) return end + 1 < stream.size() && !stream.get(end + 1).breakBefore && requests.ends[end + 1] > 0;
    return after.commaBefore && requests.ends[end] > 0;
  }

  /**
   * Where a negation that reaches the word at {@code at} starts, or -1. Going left from the word, inside its sentence
   * part, a negation must be reached through the words of one verb group.
   */
  private static int negationBefore(RequestGroup group, List<Token> stream, int at, Requests requests) {
    int i = at - 1;
    for (int steps = 0; i >= 0 && steps < data().negationReach; steps++) {
      Token next = stream.get(i + 1);
      Token current = stream.get(i);
      if (next.breakBefore) return -1;
      int start = negationEnding(group, stream, i);
      int entryStart = requests.startOf[i];
      // A comma after a request entry is crossed only into a list: the entry after the comma is itself followed by
      // a comma or a conjunction and one more entry ("never share, send or give")
      boolean coordinated = entryStart >= 0 && (next.commaBefore ? listed(group, stream, i + 1, requests) : group.conjunctions.has(next));
      // Two verbs of reaching somebody are one list too: "never call, text or email you to ask"
      boolean reaching = group.linked.has(current) && group.linked.has(next);
      if (next.commaBefore && !coordinated && !reaching && !(start >= 0 && group.emphasis.has(next))) return -1;
      if (start >= 0) return start;
      if (coordinated) {
        i = entryStart - 1;
        continue;
      }
      if (group.auxiliaries.has(current)) {
        i--;
        continue;
      }
      if (group.linked.has(current)) {
        int j = i + 1;
        // What follows it, up to and with the request's first word ("never ask you to request …")
        while (j < at && !stream.get(j).breakBefore && (group.linked.has(stream.get(j)) || group.particles.has(stream.get(j)))) j++;
        if (!stream.get(j).breakBefore && (group.to.has(stream.get(j)) || group.conjunctions.has(stream.get(j)))) {
          i--;
          continue;
        }
      }
      if (group.conjunctions.has(current) && (requests.ends[i + 1] > 0 || group.ask.has(next) || group.linked.has(next))) {
        i--;
        continue;
      }
      if (group.softeners.has(current) && i > 0 && !current.breakBefore && (negationEnding(group, stream, i - 1) >= 0 || group.auxiliaries.has(stream.get(i - 1)) || group.to.has(stream.get(i - 1)))) {
        i--;
        continue;
      }
      // The noun of a negation that is the one who acts, directly before the first auxiliary of the verb group
      if (!group.auxiliaries.has(next) || current.commaBefore) return -1;
      return subjectNegation(group, stream, i);
    }
    return -1;
  }

  private static int subjectEnding(RequestGroup group, List<Token> stream, int end) {
    if (end < 0 || stream.get(end + 1).breakBefore || stream.get(end + 1).commaBefore) return -1;
    for (Entry negation : group.subjectNegations) {
      int start = end - negation.bares.size() + 1;
      if (strictAt(stream, start, negation)) return start;
    }
    return -1;
  }

  /** Where the negation starts whose noun is the word at {@code noun}, or -1. */
  private static int subjectNegation(RequestGroup group, List<Token> stream, int noun) {
    // A pronoun is no noun: "no we will ask you" is "no", and then a sentence of its own
    if (group.pronouns.has(stream.get(noun)) || group.firstPerson.has(stream.get(noun))) return -1;
    int direct = subjectEnding(group, stream, noun - 1);
    if (direct >= 0) return direct;
    int before = noun - 1;
    if (before >= 1 && !stream.get(noun).breakBefore && !stream.get(noun).commaBefore && group.determiners.has(stream.get(before))) before--;
    if (before >= 1 && !stream.get(before + 1).breakBefore && !stream.get(before + 1).commaBefore && group.prepositions.has(stream.get(before))) return subjectEnding(group, stream, before - 1);
    return -1;
  }

  /** True when a condition word stands left of the word at {@code before}, in its sentence part, with no comma between. */
  private static boolean conditionBefore(RequestGroup group, List<Token> stream, int before) {
    for (int i = before - 1, steps = 0; i >= 0 && steps < data().conditionReach; i--, steps++) {
      Token next = stream.get(i + 1);
      if (next.breakBefore || next.commaBefore) return false;
      for (Entry condition : group.conditions) {
        if (strictAt(stream, i - condition.bares.size() + 1, condition)) return true;
      }
    }
    return false;
  }

  /** True when the word at {@code at} is negated, and no condition word makes the negation part of a threat. */
  private static boolean negated(RequestGroup group, List<Token> stream, int at, Requests requests) {
    int start = negationBefore(group, stream, at, requests);
    return start >= 0 && !conditionBefore(group, stream, start);
  }

  private static boolean open(List<Token> stream, int index) {
    return index < stream.size() && !stream.get(index).breakBefore && !stream.get(index).commaBefore;
  }

  /** One past the last word of the entry of {@code list} that stands at {@code at}, inside one sentence part and with no comma in it; else -1. */
  private static int entryAt(List<Token> stream, int at, List<Entry> list) {
    for (Entry item : list) {
      if (!strictAt(stream, at, item)) continue;
      boolean comma = false;
      for (int j = 1; j < item.bares.size(); j++) {
        if (stream.get(at + j).commaBefore) comma = true;
      }
      if (!comma) return at + item.bares.size();
    }
    return -1;
  }

  /** Where the entry of {@code list} that ends on the word at {@code end} starts, with no comma in it; else -1. */
  private static int entryEnding(List<Token> stream, int end, List<Entry> list) {
    for (Entry item : list) {
      int start = end - item.bares.size() + 1;
      if (start >= 0 && entryAt(stream, start, Collections.singletonList(item)) == end + 1) return start;
    }
    return -1;
  }

  /** True when the words {@code from} and {@code to} stand in one sentence part with no comma between them. */
  private static boolean together(List<Token> stream, int from, int to) {
    if (from < 0 || to >= stream.size()) return false;
    for (int j = from + 1; j <= to; j++) {
      if (stream.get(j).breakBefore || stream.get(j).commaBefore) return false;
    }
    return true;
  }

  /** True when a negation ends directly before the word at {@code at}, with at most two words of auxiliaries or softeners between. */
  private static boolean negationJustBefore(RequestGroup group, List<Token> stream, int at) {
    int i = at - 1;
    for (int passed = 0; passed <= 2 && i >= 0 && together(stream, i, at); passed++) {
      if (negationEnding(group, stream, i) >= 0) return true;
      if (!group.auxiliaries.has(stream.get(i)) && !group.softeners.has(stream.get(i))) return false;
      i--;
    }
    return false;
  }

  /**
   * Where a telling-off that ends on the word at {@code end} starts, or -1: an entry of {@code warnings} with no
   * negation before it, or a negation followed by a word of {@code refusals}.
   */
  private static int tellingEnding(RequestGroup group, List<Token> stream, int end) {
    int start = entryEnding(stream, end, group.warnings);
    if (start >= 0) return negationJustBefore(group, stream, start) ? -1 : start;
    if (group.refusals.has(tokenAt(stream, end)) && negationJustBefore(group, stream, end)) return end;
    return -1;
  }

  /** One past a verdict that starts at {@code at} ("is a scam", "is not us"), else -1. */
  private static int verdictAt(RequestGroup group, List<Token> stream, int at) {
    if (!group.being.has(tokenAt(stream, at))) return -1;
    int next = at + 1;
    if (!together(stream, at, next)) return -1;
    if (negationEnding(group, stream, next) == next) return together(stream, next, next + 1) && group.firstPerson.has(tokenAt(stream, next + 1)) ? next + 2 : -1;
    if (group.articles.has(tokenAt(stream, next))) next++;
    return together(stream, at, next) && group.verdicts.has(tokenAt(stream, next)) ? next + 1 : -1;
  }

  /** True when a warning stands before the one who asks, at {@code subject}, and is about it. */
  private static boolean warnedBefore(RequestGroup group, List<Token> stream, int subject) {
    int i = subject - 1;
    boolean article = i >= 0 && (group.articles.has(stream.get(i)) || group.determiners.has(stream.get(i)));
    // "… if a caller asks", "… when someone asks"
    int condition = entryEnding(stream, article ? i - 1 : i, group.conditions);
    if (condition >= 0 && together(stream, condition, subject)) {
      int before = condition - 1;
      if (before < 0 || !together(stream, before, condition)) return false;
      // "it is a scam if", "that's fraud when"
      for (int from = before - 2; from <= before; from++) {
        if (from >= 0 && verdictAt(group, stream, from) == before + 1) return true;
      }
      if (group.pronouns.has(stream.get(before)) || group.objects.has(stream.get(before))) before--;
      return before >= 0 && together(stream, before, condition) && tellingEnding(group, stream, before) >= 0;
    }
    for (int passed = 0; passed < 2 && i >= 0 && (group.determiners.has(stream.get(i)) || group.articles.has(stream.get(i)) || group.prepositions.has(stream.get(i))); passed++) i--;
    if (i < 0 || !together(stream, i, subject)) return false;
    return tellingEnding(group, stream, i) >= 0 || (group.cautions.has(stream.get(i)) && !negationJustBefore(group, stream, i));
  }

  /** True when a warning follows the request whose secret ends before {@code secretEnd}. */
  private static boolean warnedAfter(RequestGroup group, List<Token> stream, int secretEnd) {
    int size = stream.size();
    if (secretEnd < size && together(stream, secretEnd - 1, secretEnd) && verdictAt(group, stream, secretEnd) >= 0) return true;
    int at = secretEnd;
    int reach = data().warningReach;
    while (at < size && at < secretEnd + reach && !stream.get(at).commaBefore && !stream.get(at).breakBefore) at++;
    if (at >= size || at >= secretEnd + reach) return false;
    final int clause = at;
    java.util.function.IntPredicate inClause = index -> index < size && together(stream, clause, index);
    while (inClause.test(at + 1) && group.softeners.has(stream.get(at))) at++;
    // "it's a scam", "is fraud"
    if (verdictAt(group, stream, at) >= 0 || (group.pronouns.has(stream.get(at)) && inClause.test(at + 1) && verdictAt(group, stream, at + 1) >= 0)) return true;
    // "be careful.", "beware."
    int caution = group.being.has(stream.get(at)) && inClause.test(at + 1) ? at + 1 : at;
    if (group.cautions.has(stream.get(caution))) return caution + 1 == size || stream.get(caution + 1).breakBefore;
    // "report it", "do not respond", "hang up on them"
    int end = entryAt(stream, at, group.warnings);
    if (end < 0) {
      int start = at;
      if (inClause.test(start + 1) && group.secondPerson.has(stream.get(start))) start++;
      for (int passed = 0; passed < 2 && inClause.test(start + 1) && group.auxiliaries.has(stream.get(start)); passed++) start++;
      int negation = entryAt(stream, start, group.negations);
      if (negation < 0) return false;
      int next = negation;
      for (int passed = 0; passed < 2 && inClause.test(next) && !group.refusals.has(stream.get(next)) && (group.auxiliaries.has(stream.get(next)) || group.softeners.has(stream.get(next))); passed++) next++;
      if (!inClause.test(next) || !group.refusals.has(stream.get(next))) return false;
      // What follows the refusal in its clause is short: "it", "it with anyone", "to such calls"
      return !inClause.test(next + 4);
    }
    if (!inClause.test(end)) return true;
    if (group.prepositions.has(stream.get(end)) && inClause.test(end + 1)) end++;
    Token word = stream.get(end);
    if (group.pronouns.has(word) || group.objects.has(word) || group.conjunctions.has(word) || group.neutral.has(word) || group.firstPerson.has(word)) return true;
    // "ignore the call"; in French the pronoun is written like the article, and ends the clause ("signalez-le")
    return (group.determiners.has(word) || group.articles.has(word)) && (!inClause.test(end + 1) || group.neutral.has(stream.get(end + 1)));
  }

  /** True when the hostile word at {@code subject} is the one who asks with the word at {@code ask}. */
  private static boolean asksWith(RequestGroup group, List<Token> stream, int subject, int ask) {
    for (int k = subject + 1; k <= ask; k++) {
      if (stream.get(k).commaBefore) return false;
    }
    int k = subject + 1;
    while (k < ask && group.auxiliaries.has(stream.get(k))) k++;
    if (k == ask) return true;
    boolean posing = entryAt(stream, k, group.posing) >= 0;
    if (!posing && !group.reaching.has(stream.get(k)) && !group.neutral.has(stream.get(k))) return false;
    // The word that joins the asking word stands after the verb: in "a scammer whoever asks" the verb is that word
    // itself, and nothing joins
    boolean joined = ask - 1 > k && (group.conjunctions.has(stream.get(ask - 1)) || group.relatives.has(stream.get(ask - 1)));
    // Somebody who pretends is known for what he is, whatever word he asks with
    if (!joined && !posing && !group.askingForms.has(stream.get(ask))) return false;
    int until = joined ? ask - 1 : ask;
    if (until - (k + 1) > 6) return false;
    if (!posing) {
      for (int j = k + 1; j < until; j++) {
        if (group.firstPerson.has(stream.get(j))) return false;
      }
    }
    return true;
  }

  private static boolean skippable(RequestGroup group, @Nullable Token token) {
    return group.objects.has(token) || group.auxiliaries.has(token) || group.linked.has(token) || group.conjunctions.has(token) || group.softeners.has(token);
  }

  /** True when the request that starts at {@code at} and ends before {@code end} is someone else's, reported in a warning. */
  private static boolean reported(RequestGroup group, List<Token> stream, int at, List<int[]> words, int secretEnd) {
    TextData d = data();
    int ask = -1;
    for (int[] span : words) {
      for (int j = span[0]; j < span[1] && ask < 0; j++) {
        if (group.ask.has(stream.get(j))) ask = j;
      }
    }
    if (ask < 0) {
      if (at < 2 || stream.get(at).breakBefore || !group.to.has(stream.get(at - 1))) return false;
      int i = at - 2;
      while (i >= 0 && !stream.get(i + 1).breakBefore && !group.ask.has(stream.get(i)) && skippable(group, stream.get(i))) i--;
      if (i < 0 || stream.get(i + 1).breakBefore || !group.ask.has(stream.get(i))) return false;
      for (int j = i + 1; j < at; j++) {
        if (group.firstPerson.has(stream.get(j))) return false;
      }
      ask = i;
    }
    // The asking word itself may say that somebody will ask ("demandera")
    boolean announced = group.announcing.has(stream.get(ask));
    for (int j = ask - 1; j >= 0 && j >= ask - d.reportReach; j--) {
      Token token = stream.get(j);
      if (stream.get(j + 1).breakBefore) return false;
      if (group.firstPerson.has(token)) {
        // The sender, as the one somebody pretends to be: "pretend to be us", "claiming to be from our team"
        int k = j - 1;
        int start = -1;
        for (int passed = 0; passed <= 3 && k >= 0 && together(stream, k, j); passed++) {
          start = entryEnding(stream, k, group.posing);
          if (start >= 0 || !(group.to.has(stream.get(k)) || group.being.has(stream.get(k)) || group.prepositions.has(stream.get(k)))) break;
          k--;
        }
        if (start < 0) return false;
        j = start + 1;
        continue;
      }
      if (group.announcing.has(token)) announced = true;
      Token before = j > 0 && !token.breakBefore ? stream.get(j - 1) : null;
      // Somebody who pretends is a hostile one: "someone pretending to be from PayEase"
      boolean pretender = group.neutral.has(token) && together(stream, j, j + 1) && entryAt(stream, j + 1, group.posing) >= 0;
      if (group.hostile.has(token) || pretender) {
        if (asksWith(group, stream, j, ask)) return true;
        continue;
      }
      // "they", "it" directly after a condition are whoever it may be: "if they ask for your PIN, …"
      boolean whoever = group.thirdPerson.has(token) && before != null && !token.commaBefore && entryEnding(stream, j - 1, group.conditions) >= 0;
      if (!whoever) {
        if (!group.neutral.has(token)) continue;
        // Right after a verb of its own group, or after the hostile one, it is a verb, and who asks stands further
        // left. After a word of to it is what the verb is about ("reply to texts that ask")
        if (before != null && ((group.auxiliaries.has(before) && !group.to.has(before)) || group.hostile.has(before))) continue;
        // Right after a verb of reaching somebody it is what somebody sends, and who sends it stands further left
        if (before != null && group.reaching.has(before)) continue;
        // The sender's own: "our caller", "this message"
        if (before != null && (group.firstPerson.has(before) || group.demonstratives.has(before))) return false;
      }
      // Somebody will ask: an announcement, whatever is said around it
      if (announced) return false;
      if (!whoever && warnedBefore(group, stream, j)) return true;
      // A question about somebody's request speaks of whoever asks, like a condition
      boolean general = whoever || group.askingForms.has(stream.get(ask)) || group.relatives.has(tokenAt(stream, ask - 1)) || stream.get(ask).question || conditionBefore(group, stream, j);
      return general && warnedAfter(group, stream, secretEnd);
    }
    return false;
  }

  /** True when the request that starts at {@code at} and ends before {@code end} says what the reader needs, and so asks nothing. */
  private static boolean readersOwn(RequestGroup group, List<Token> stream, int at, List<int[]> words) {
    boolean own = false;
    for (int[] span : words) {
      for (int j = span[0]; j < span[1]; j++) {
        if (group.own.has(stream.get(j))) own = true;
      }
    }
    if (!own) return false;
    int i = at - 1;
    while (i >= 0 && !stream.get(i + 1).breakBefore && !stream.get(i + 1).commaBefore && group.auxiliaries.has(stream.get(i))) i--;
    if (i < 0 || stream.get(i + 1).breakBefore || stream.get(i + 1).commaBefore || !group.secondPerson.has(stream.get(i))) return false;
    // The reader must be the one who needs, not the one somebody calls: it starts its clause
    Token reader = stream.get(i);
    if (i == 0 || reader.breakBefore || reader.commaBefore) return true;
    Token before = stream.get(i - 1);
    if (group.subordinators.has(before)) return true;
    for (Entry condition : group.conditions) {
      if (strictAt(stream, i - condition.bares.size(), condition)) return true;
    }
    return (group.openers.has(before) || group.conjunctions.has(before)) && (i == 1 || before.breakBefore || before.commaBefore);
  }

  private static final class Found {
    final String value;
    boolean excused;
    /** The reading that found it first, which alone decides whether it is excused. */
    final int reading;

    Found(String value, boolean excused, int reading) {
      this.value = value;
      this.excused = excused;
      this.reading = reading;
    }
  }

  private static final class SecretAt {
    final int end;
    final String written;
    final @Nullable String marked;

    SecretAt(int end, String written, @Nullable String marked) {
      this.end = end;
      this.written = written;
      this.marked = marked;
    }
  }

  /**
   * The requests for secrets in a text: a request word followed, within a few words and inside one sentence part, by a
   * secret word; unless the request is negated, is someone else's reported in a warning, says what the reader needs, or
   * stands inside an allowed phrase. Each is returned once, as {@code <request word> … <secret word>} in the lists' own
   * spelling.
   */
  public static List<String> secretRequests(String text, SecretRequestRules rules, WordList list) {
    return secretRequests(prepare(text), rules, list);
  }

  static List<String> secretRequests(PreparedText prepared, SecretRequestRules rules, WordList list) {
    if (rules.groups.isEmpty()) return new ArrayList<>();
    TextData d = data();
    List<List<Token>> streams = streamsOf(prepared);
    // Each request found, by the order it is read in and where its words stand there. The first reading that finds a
    // request decides whether it is excused (for any language that has this request word there), and what a later
    // reading makes of it changes nothing
    Map<String, Found> found = new LinkedHashMap<>();
    Places places = new Places(prepared, streams, list);
    for (int index = 0; index < streams.size(); index++) {
      List<Token> stream = streams.get(index);
      String family = prepared.families.get(index);
      // Where each secret word starts, with where it ends: the first entry of the list that matches there
      Map<Integer, SecretAt> secretsAt = new LinkedHashMap<>();
      for (int at = 0; at < stream.size(); at++) {
        for (Entry secret : rules.secrets.candidates(stream, at, true)) {
          int end = wordsEnd(stream, at, secret, true);
          if (end < 0) continue;
          Token token = stream.get(at);
          secretsAt.put(at, new SecretAt(end, secret.written, end == at + 1 && !token.raw.equals(token.bare) ? token.raw : null));
          break;
        }
      }
      if (secretsAt.isEmpty()) continue;
      List<int[]> covered = places.of(family);
      // A value a phone fills in is not signed and may be any few words: it is read as a word that asks
      for (int at = 0; at < stream.size(); at++) {
        String name = stream.get(at).placeholder;
        if (name == null || !Boolean.TRUE.equals(d.placeholderWords.get(name))) continue;
        for (int start = at + 1; start <= at + 1 + d.requestReach && start < stream.size(); start++) {
          if (stream.get(start).breakBefore) break;
          SecretAt secret = secretsAt.get(start);
          if (secret == null) continue;
          note(found, family + ":" + stream.get(at).offset + ":value", "{" + name + "} … " + secret.written, inside(stream, at, secret.end, covered), index);
          break;
        }
      }
      // The words as the excuses read them: with a comma wherever a pause stands. A request is found across a dash, a
      // colon or an ellipsis ("Enter your - PIN"); an excuse is not carried across one ("We never will - enter your PIN")
      boolean paused = false;
      for (Token token : stream) paused |= token.pauseBefore && !token.commaBefore;
      List<Token> view = stream;
      if (paused) {
        view = new ArrayList<>(stream.size());
        for (Token token : stream) {
          Token copy = token;
          if (token.pauseBefore && !token.commaBefore) {
            copy = token.copy();
            copy.commaBefore = true;
          }
          view.add(copy);
        }
      }
      for (RequestGroup group : rules.groups) {
        Requests requests = requestsOf(group, stream);
        // The request entries that the excuses speak of, found in those words
        Context context = new Context(group, view, requests, paused);
        for (int at = 0; at < stream.size(); at++) {
          int bestEnd = requests.ends[at];
          RequestPattern best = requests.entries[at];
          if (best == null) continue;
          // An entry with a placeholder among its words is the same request as the placeholder's own, when that one is
          // reported; when an allowed phrase excused the placeholder's own, the entry counts like any other
          boolean known = false;
          for (int j = at; j < bestEnd && !known; j++) {
            Found value = found.get(family + ":" + stream.get(j).offset + ":value");
            known = stream.get(j).placeholder != null && value != null && !value.excused;
          }
          if (known) continue;
          for (int start = bestEnd; start <= bestEnd + d.requestReach && start < stream.size(); start++) {
            if (start > at && stream.get(start).breakBefore) break;
            SecretAt secret = secretsAt.get(start);
            if (secret == null || (secret.marked != null && group.ownMarked.contains(secret.marked))) continue;
            note(found, family + ":" + stream.get(at).offset + ":" + stream.get(start).offset, best.written + " … " + secret.written, excused(group, stream, covered, context, at, requests.pieces.get(at) != null ? requests.pieces.get(at) : Collections.singletonList(new int[] {at, bestEnd}), secret.end, true), index);
            break;
          }
        }
        if (group.after.size == 0) continue;
        for (Map.Entry<Integer, SecretAt> pair : secretsAt.entrySet()) {
          int start = pair.getKey();
          SecretAt secret = pair.getValue();
          if (secret.marked != null && group.ownMarked.contains(secret.marked)) continue;
          for (int at = secret.end; at <= secret.end + d.requestGap && at < stream.size(); at++) {
            if (stream.get(at).breakBefore) break;
            Entry matched = null;
            int end = -1;
            for (Entry word : group.after.candidates(stream, at, false)) {
              end = wordsEnd(stream, at, word, false);
              if (end >= 0) {
                matched = word;
                break;
              }
            }
            if (matched == null) continue;
            note(found, family + ":" + stream.get(start).offset + ":after", secret.written + " … " + matched.written, excused(group, stream, covered, context, start, Collections.singletonList(new int[] {start, secret.end}), end, false), index);
            break;
          }
        }
      }
    }
    List<String> output = new ArrayList<>();
    for (Found item : found.values()) {
      if (!item.excused && !output.contains(item.value)) output.add(item.value);
    }
    return output;
  }

  /** The words as the excuses read them, and the request entries found in them, looked for when first needed. */
  private static final class Context {
    final RequestGroup group;
    final List<Token> view;
    /** The request entries found in the words as they are read. */
    final Requests plain;
    /** A pause stands somewhere, so the view differs from the words as they are read. */
    final boolean paused;
    private @Nullable Requests found;

    Context(RequestGroup group, List<Token> view, Requests plain, boolean paused) {
      this.group = group;
      this.view = view;
      this.plain = plain;
      this.paused = paused;
      this.found = paused ? null : plain;
    }

    Requests requests() {
      Requests out = found;
      if (out == null) {
        out = requestsOf(group, view);
        found = out;
      }
      return out;
    }
  }

  private static void note(Map<String, Found> found, String key, String written, boolean isExcused, int reading) {
    Found earlier = found.get(key);
    if (earlier == null) found.put(key, new Found(written, isExcused, reading));
    else if (isExcused && earlier.reading == reading) earlier.excused = true;
  }

  /**
   * {@code at} is where the request starts, {@code words} the words of its entry (for a request that follows its
   * secret: of the secret, and the reader's own need is then no excuse), {@code to} the end of everything it is made of.
   */
  private static boolean excused(RequestGroup group, List<Token> stream, List<int[]> covered, Context context, int at, List<int[]> words, int to, boolean entry) {
    // An excuse holds only when it holds both ways: with a comma read at every pause, and with a space read there. So
    // a pause carries no excuse across it, and gives none either
    List<Token> view = context.view;
    boolean paused = context.paused;
    return inside(stream, at, to, covered)
        || (!stream.get(at).question && negated(group, view, at, context.requests()) && (!paused || negated(group, stream, at, context.plain)))
        || (reported(group, view, at, words, to) && (!paused || reported(group, stream, at, words, to)))
        || (entry && readersOwn(group, view, at, words) && (!paused || readersOwn(group, stream, at, words)));
  }

  // CONTACT DETAILS

  /** A contact detail found in a text: its kind and the part of the folded text that was found. */
  public static final class ContactFinding {
    private final String kind;
    private final String value;

    ContactFinding(String kind, String value) {
      this.kind = kind;
      this.value = value;
    }

    /**
     * {@code phone_or_account_number}, {@code ussd_code}, {@code email_address}, {@code web_address} or
     * {@code social_handle}.
     */
    public String getKind() {
      return kind;
    }

    public String getValue() {
      return value;
    }
  }

  /** What the organisation allows in text: contact details as written in the rules, and its web domains. */
  public static final class ContactAllowances {
    /** {@code text.contact_details}, folded, without marks, trimmed. */
    final List<String> entries;
    /** Hosts allowed as written ({@code payease.com}) or with every subdomain ({@code *.payease.com}). */
    final List<String> domains;

    ContactAllowances(List<String> entries, List<String> domains) {
      this.entries = entries;
      this.domains = domains;
    }
  }

  /** Prepares the allowances: entries are compared as a text is, folded, without marks and trimmed. */
  public static ContactAllowances contactAllowances(List<String> contactDetails, List<String> domains) {
    List<String> entries = new ArrayList<>();
    for (String item : contactDetails) entries.add(Js.trimSpaces(withoutMarks(fold(item))));
    return new ContactAllowances(entries, new ArrayList<>(domains));
  }

  private static String digitsOf(String text) {
    StringBuilder out = new StringBuilder();
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (c >= '0' && c <= '9') out.append(c);
    }
    return out.toString();
  }

  private static final Pattern DOMAIN_ENTRY = Pattern.compile("^[a-z0-9-]+(\\.[a-z0-9-]+)+$");
  private static final Pattern LETTERS = Pattern.compile("^[a-z]{2,}$");
  private static final Pattern HOUR = Pattern.compile("^[0-9]{1,2}$");

  private static boolean hostAllowed(String host, ContactAllowances allow) {
    for (String item : allow.domains) {
      if (item.startsWith("*.") ? host.endsWith(item.substring(1)) : host.equals(item)) return true;
    }
    for (String item : allow.entries) {
      if (DOMAIN_ENTRY.matcher(item).matches() && (host.equals(item) || host.endsWith("." + item))) return true;
    }
    return false;
  }

  private static volatile @Nullable Set<String> tlds;

  private static Set<String> tlds() {
    Set<String> found = tlds;
    if (found == null) {
      Set<String> output = new HashSet<>(data().topLevelDomains);
      // The domains of other scripts are looked for as a text would hold them once folded
      for (String item : data().unicodeTopLevelDomains) output.add(withoutMarks(fold(item)));
      found = Collections.unmodifiableSet(output);
      tlds = found;
    }
    return found;
  }

  /** The value of a run of ASCII digits, compared with a range; an empty run is 0, as a reader would take nothing. */
  private static boolean inRange(String value, long low, long high) {
    if (value.length() > 18) return false;
    long number = value.isEmpty() ? 0 : Long.parseLong(value);
    return number >= low && number <= high;
  }

  private static boolean year(String value) {
    return value.length() == 4 && inRange(value, 1900, 2100);
  }

  /** Dates and year ranges, not phone numbers. */
  private static boolean isDate(List<String> groups) {
    if (groups.size() == 2) return year(groups.get(0)) && year(groups.get(1));
    if (groups.size() != 3) return false;
    String a = groups.get(0);
    String b = groups.get(1);
    String c = groups.get(2);
    if (a.length() <= 2 && b.length() <= 2 && year(c)) {
      return (inRange(a, 1, 31) && inRange(b, 1, 12)) || (inRange(a, 1, 12) && inRange(b, 1, 31));
    }
    return year(a) && b.length() <= 2 && c.length() <= 2 && inRange(b, 1, 12) && inRange(c, 1, 31);
  }

  /** {@code 8:00}, {@code 23:59:59}: an hour of one or two digits, then minutes, then perhaps seconds, joined by colons. */
  private static boolean isTime(List<String> groups, List<String> separators) {
    if (groups.size() != 2 && groups.size() != 3) return false;
    String hour = groups.get(0);
    if (hour.length() > 2 || !inRange(hour, 0, 23)) return false;
    for (int i = 1; i < groups.size(); i++) {
      if (groups.get(i).length() != 2 || !inRange(groups.get(i), 0, 59)) return false;
    }
    for (String separator : separators) {
      if (!separator.equals(":")) return false;
    }
    return true;
  }

  private static boolean datePiece(List<String> groups, List<String> separators, int from, int to) {
    return isDate(groups.subList(from, to)) || isTime(groups.subList(from, to), separators.subList(from, to - 1));
  }

  /** A date, a time, or two of them side by side. */
  private static boolean isDatesAndTimes(List<String> groups, List<String> separators) {
    for (int first : new int[] {2, 3}) {
      if (first > groups.size() || !datePiece(groups, separators, 0, first)) continue;
      if (first == groups.size()) return true;
      int rest = groups.size() - first;
      if ((rest == 2 || rest == 3) && datePiece(groups, separators, first, groups.size())) return true;
    }
    return false;
  }

  /** The groups without a decimal part, as {@code [groups, separators]}. */
  private static List<List<String>> wholePart(List<String> groups, List<String> separators) {
    String last = separators.isEmpty() ? null : separators.get(separators.size() - 1);
    String tail = groups.get(groups.size() - 1);
    if (last != null && groups.size() >= 2 && (last.equals(".") || last.equals(",")) && tail.length() <= 2 && (groups.size() == 2 || !last.equals(separators.get(0)))) {
      return Arrays.asList(new ArrayList<>(groups.subList(0, groups.size() - 1)), new ArrayList<>(separators.subList(0, separators.size() - 1)));
    }
    return Arrays.asList(new ArrayList<>(groups), new ArrayList<>(separators));
  }

  /** Thousands written in threes after a first group of one to three digits, all with the same separator. */
  private static boolean grouped(List<String> groups, List<String> separators, List<String> by) {
    String first = groups.get(0);
    if (groups.size() < 2 || first.length() > 3 || first.startsWith("0")) return false;
    if (!by.contains(separators.get(0))) return false;
    for (String item : separators) {
      if (!item.equals(separators.get(0))) return false;
    }
    for (int i = 1; i < groups.size(); i++) {
      if (groups.get(i).length() != 3) return false;
    }
    return true;
  }

  /** The most digits a count or an amount holds before its decimal part. */
  private static final int MAX_AMOUNT_DIGITS = 9;

  private static boolean commaGrouped(List<String> groups, List<String> separators) {
    List<List<String>> whole = wholePart(groups, separators);
    return String.join("", whole.get(0)).length() <= MAX_AMOUNT_DIGITS && grouped(whole.get(0), whole.get(1), Collections.singletonList(","));
  }

  private static boolean looksLikeAmount(List<String> groups, List<String> separators) {
    List<List<String>> whole = wholePart(groups, separators);
    String first = whole.get(0).get(0);
    if (String.join("", whole.get(0)).length() > MAX_AMOUNT_DIGITS) return false;
    if (whole.get(0).size() == 1) return first.equals("0") || !first.startsWith("0");
    return grouped(whole.get(0), whole.get(1), Arrays.asList(",", ".", " "));
  }

  private static String slice(List<String> chars, int from, int to) {
    StringBuilder out = new StringBuilder();
    for (int i = Math.max(0, from); i < to && i < chars.size(); i++) out.append(chars.get(i));
    return out.toString();
  }

  private static boolean isLocal(@Nullable String c) {
    return isAsciiWord(c) || ".".equals(c) || "_".equals(c) || "%".equals(c) || "+".equals(c) || "-".equals(c);
  }

  /** A label of a host: ASCII letters, digits and hyphens, or letters of another script. */
  private static boolean isLabel(@Nullable String c) {
    return isAsciiWord(c) || "-".equals(c) || (c != null && c.codePointAt(0) >= 0x80 && isWordChar(c));
  }

  private static final class Host {
    final int end;
    final List<String> labels;

    Host(int end, List<String> labels) {
      this.end = end;
      this.labels = labels;
    }
  }

  private static Host host(List<String> chars, int from) {
    List<String> labels = new ArrayList<>();
    int at = from;
    while (true) {
      int start = at;
      while (isLabel(at(chars, at))) at++;
      if (at == start) break;
      labels.add(slice(chars, start, at));
      if (".".equals(at(chars, at)) && isLabel(at(chars, at + 1))) at++;
      else break;
    }
    return new Host(at, labels);
  }

  private static boolean isSpace(String c) {
    return data().spaces.contains(c) || data().lineBreaks.contains(c);
  }

  private static int untilSpace(List<String> chars, int from) {
    int at = from;
    while (at < chars.size() && at - from < 200 && !isSpace(chars.get(at))) at++;
    return at;
  }

  /** What one text's contact details are added to: each kind and value once, in the order found. */
  private static final class Findings {
    final List<ContactFinding> found = new ArrayList<>();
    final Set<String> seen = new HashSet<>();

    void add(String kind, String item) {
      if (seen.add(kind + "\n" + item)) found.add(new ContactFinding(kind, item));
    }
  }

  /**
   * The contact details in a text, in the order found, each kind and value once. The text is folded first and its
   * marks are set aside, so digits of any script, full-width forms and letters with accents count. It is read as it
   * was sent, then as a screen shows it to an eye that reads from the left.
   */
  public static List<ContactFinding> contactDetails(String text, ContactAllowances allow) {
    return contactDetails(prepare(text), allow);
  }

  static List<ContactFinding> contactDetails(PreparedText prepared, ContactAllowances allow) {
    Findings findings = new Findings();
    contactsIn(prepared.folded, allow, findings);
    for (String folded : ordersOf(prepared).fromLeft) contactsIn(folded, allow, findings);
    return findings.found;
  }

  private static final ContactAllowances NOTHING_ALLOWED = new ContactAllowances(Collections.<String>emptyList(), Collections.<String>emptyList());

  /** True when the text as it stands (not the other orders of a right-to-left text) holds a web address. */
  static boolean holdsWebAddress(String text) {
    if (text.isEmpty()) return false;
    Findings findings = new Findings();
    contactsIn(fold(text), NOTHING_ALLOWED, findings);
    for (ContactFinding found : findings.found) {
      if (found.kind.equals("web_address")) return true;
    }
    return false;
  }

  private static void take(boolean[] taken, int from, int to) {
    for (int j = Math.max(0, from); j < to && j < taken.length; j++) taken[j] = true;
  }

  private static int pastSpaces(List<String> chars, int from) {
    int at = from;
    while (at < chars.size() && data().spaces.contains(chars.get(at))) at++;
    return at;
  }

  /** The contact details of one folded text. */
  private static void contactsIn(String folded, ContactAllowances allow, Findings findings) {
    TextData d = data();
    List<String> chars = Js.chars(withoutMarks(folded));
    int length = chars.size();
    // Positions already explained as part of an email, a web address or a dial code
    boolean[] taken = new boolean[length];

    // Email addresses
    for (int i = 0; i < length; i++) {
      if (!chars.get(i).equals("@")) continue;
      int start = i;
      while (isLocal(at(chars, start - 1))) start--;
      Host domain = host(chars, i + 1);
      String last = domain.labels.isEmpty() ? null : domain.labels.get(domain.labels.size() - 1);
      if (start == i || domain.labels.size() < 2 || last == null || !(LETTERS.matcher(last).matches() || tlds().contains(last))) continue;
      String item = slice(chars, start, domain.end);
      take(taken, start, domain.end);
      if (!allow.entries.contains(item)) findings.add("email_address", item);
    }

    // Web addresses: a scheme, "www.", or a host that ends in a top-level domain
    for (int i = 0; i < length; i++) {
      if (taken[i]) continue;
      String before = at(chars, i - 1);
      if (chars.get(i).equals(":") && "/".equals(at(chars, i + 1)) && "/".equals(at(chars, i + 2)) && isLetter(before)) {
        int start = i;
        while (isAsciiWord(at(chars, start - 1)) || "+".equals(at(chars, start - 1)) || ".".equals(at(chars, start - 1)) || "-".equals(at(chars, start - 1))) start--;
        int end = untilSpace(chars, i + 3);
        Host target = host(chars, i + 3);
        take(taken, start, end);
        if (!(slice(chars, start, i).equals("https") && target.labels.size() >= 2 && hostAllowed(String.join(".", target.labels), allow))) findings.add("web_address", slice(chars, start, end));
        i = end;
        continue;
      }
      // A dot before it hides nothing: ".evil.com" is looked at like "evil.com"
      if (!isLabel(chars.get(i)) || isLabel(before) || "@".equals(before)) continue;
      Host h = host(chars, i);
      String lastLabel = h.labels.get(h.labels.size() - 1);
      String second = h.labels.size() >= 2 ? h.labels.get(h.labels.size() - 2) : null;
      boolean path = "/".equals(at(chars, h.end));
      // "5.am" and "10.pm" are times of day, and the only numbers before a top-level domain that are no address
      boolean hour = h.labels.size() == 2 && second != null && HOUR.matcher(second).matches() && (lastLabel.equals("am") || lastLabel.equals("pm"));
      boolean isAddress = h.labels.size() >= 2 && !hour && !isLabel(at(chars, h.end)) && (h.labels.get(0).equals("www") || tlds().contains(lastLabel));
      if (isAddress) {
        int end = path ? untilSpace(chars, h.end) : h.end;
        take(taken, i, end);
        if (!hostAllowed(String.join(".", h.labels), allow)) findings.add("web_address", slice(chars, i, end));
      }
      i = Math.max(i, h.end - 1);
    }

    // Handles: "@name" that isn't the middle of an email address
    for (int i = 0; i < length; i++) {
      if (!chars.get(i).equals("@") || taken[i] || isAsciiWord(at(chars, i - 1))) continue;
      int end = i + 1;
      while (isAsciiWord(at(chars, end)) || "_".equals(at(chars, end)) || ".".equals(at(chars, end))) end++;
      while (end > i + 1 && chars.get(end - 1).equals(".")) end--;
      if (end - i - 1 < 3) continue;
      String item = slice(chars, i, end);
      if (!allow.entries.contains(item)) findings.add("social_handle", item);
    }

    // Letters written for digits inside a run of digits: "O8O3 l23 4567"
    List<String> digits = new ArrayList<>(chars);
    for (int i = 0; i < length; ) {
      String c = chars.get(i);
      if (!isDigit(c) && !d.digitLetters.containsKey(c)) {
        i++;
        continue;
      }
      int end = i;
      int real = 0;
      while (end < length && (isDigit(chars.get(end)) || d.digitLetters.containsKey(chars.get(end)))) {
        if (isDigit(chars.get(end))) real++;
        end++;
      }
      if (end - i >= 3 && real >= 1 && real < end - i && !isAsciiWord(at(chars, i - 1)) && !isAsciiWord(at(chars, end))) {
        for (int j = i; j < end; j++) {
          String mapped = d.digitLetters.get(chars.get(j));
          digits.set(j, mapped != null ? mapped : chars.get(j));
        }
      }
      i = end;
    }

    // Dial codes: *123#, *123*4*5#, #123#, with spaces or without, and with letters read as digits
    for (int i = 0; i < length; i++) {
      if ((!chars.get(i).equals("*") && !chars.get(i).equals("#")) || taken[i]) continue;
      int at = i;
      boolean spaced = false;
      while (true) {
        int from = pastSpaces(chars, at + 1);
        int to = from;
        while (isDigit(at(digits, to))) to++;
        int sign = pastSpaces(chars, to);
        if (to == from || (!"*".equals(at(chars, sign)) && !"#".equals(at(chars, sign)))) break;
        if (from != at + 1 || sign != to) spaced = true;
        at = sign;
      }
      // A code ends with "#". Written with spaces, it is one only when no letter or digit follows it
      if (at == i || !"#".equals(at(chars, at)) || (spaced && isAsciiWord(at(chars, at + 1)))) continue;
      String item = slice(chars, i, at + 1);
      take(taken, i, at + 1);
      if (!allow.entries.contains(item)) findings.add("ussd_code", item);
      i = at;
    }

    // Where a placeholder starts, with its end and the digits its value can bring
    Map<Integer, int[]> filled = new HashMap<>();
    for (int i = 0; i < length; i++) {
      Object[] found = chars.get(i).equals("{") ? placeholderAt(chars, i) : null;
      if (found == null) continue;
      Integer brings = d.placeholderDigits.get((String) found[1]);
      if (brings != null && brings > 0) filled.put(i, new int[] {(Integer) found[0], brings});
      i = (Integer) found[0] - 1;
    }

    // Phone and account numbers: 7 or more digits, alone or in groups
    for (int i = 0; i < length; i++) {
      if (!filled.containsKey(i) && (!isDigit(digits.get(i)) || isDigit(at(digits, i - 1)))) continue;
      boolean plus = "+".equals(at(chars, i - 1));
      List<String> groups = new ArrayList<>();
      List<Integer> starts = new ArrayList<>();
      List<Integer> ends = new ArrayList<>();
      List<String> separators = new ArrayList<>();
      List<Boolean> lineBreakAfter = new ArrayList<>();
      List<Boolean> bracketAfter = new ArrayList<>();
      List<Integer> valuesOf = new ArrayList<>();
      int values = 0;
      int at = i;
      while (true) {
        int start = at;
        int[] value = filled.get(at);
        if (value != null) {
          at = value[0];
          groups.add("");
          valuesOf.add(value[1]);
          values += value[1];
        } else {
          while (isDigit(at(digits, at))) at++;
          groups.add(slice(digits, start, at));
          valuesOf.add(0);
        }
        starts.add(start);
        ends.add(at);
        // What may stand between two groups: any run of spaces, at most one line break, and at most
        // number_signs other characters that are no letters, no digits and no currency signs. A letter that is drawn
        // as a dash or a dot is a sign here
        int next = at;
        int others = 0;
        int breaks = 0;
        for (; next < length; next++) {
          String c = chars.get(next);
          if (d.spaces.contains(c)) continue;
          if (numberLineBreak(c)) {
            if (!(c.equals("\n") && "\r".equals(at(chars, next - 1)))) breaks++;
            if (breaks > 1) break;
            continue;
          }
          if ((isWordChar(c) && !d.numberDashes.contains(c)) || d.currencySigns.contains(c) || filled.containsKey(next) || others == d.numberSigns) break;
          others++;
        }
        // A placeholder stands for digits: it joins the group next to it with or without anything between them
        boolean touching = value != null || filled.containsKey(next);
        if ((next == at && !touching) || breaks > 1 || !(isDigit(at(digits, next)) || filled.containsKey(next))) break;
        String between = slice(chars, at, next);
        bracketAfter.add(between.indexOf('(') >= 0 || between.indexOf(')') >= 0);
        // One separator character is itself; a run of spaces and line breaks is a space; anything else is kept whole
        String separator;
        if (between.length() == 1 && !numberLineBreak(between)) {
          separator = between;
        } else {
          boolean blank = true;
          for (String item : Js.chars(between)) {
            if (!d.spaces.contains(item) && !numberLineBreak(item)) blank = false;
          }
          separator = blank ? " " : between;
        }
        separators.add(separator);
        lineBreakAfter.add(breaks > 0);
        at = next;
      }
      int from = plus ? i - 1 : i;
      int last = ends.get(ends.size() - 1);
      i = last - 1;
      int total = String.join("", groups).length() + values;
      if (total >= 10 || !lineBreakAfter.contains(true)) {
        reportNumber(findings, chars, taken, allow, from, last, groups, separators, plus, bracketAfter.contains(true), valuesOf);
        continue;
      }
      // A number of fewer than ten digits doesn't run over a line break: each line's part is looked at by itself, with
      // the brackets that stand between its own groups
      int first = 0;
      for (int j = 0; j <= separators.size(); j++) {
        if (j < separators.size() && !lineBreakAfter.get(j)) continue;
        // A "+" directly before a line's first group belongs to that line's part, as it does to a number
        int partStart = starts.get(first);
        boolean partPlus = first == 0 ? plus : "+".equals(at(chars, partStart - 1));
        reportNumber(
            findings,
            chars,
            taken,
            allow,
            partPlus ? partStart - 1 : partStart,
            ends.get(j),
            new ArrayList<>(groups.subList(first, j + 1)),
            new ArrayList<>(separators.subList(first, j)),
            partPlus,
            bracketAfter.subList(first, j).contains(true),
            new ArrayList<>(valuesOf.subList(first, j + 1)));
        first = j + 1;
      }
    }
  }

  private static void reportNumber(
      Findings findings, List<String> chars, boolean[] taken, ContactAllowances allow, int from, int end, List<String> groups, List<String> separators, boolean plus, boolean brackets, List<Integer> brought) {
    String all = String.join("", groups);
    int values = 0;
    for (int item : brought) values += item;
    if (all.length() + values < 7) return;
    for (int j = from; j < end; j++) {
      if (j >= 0 && j < taken.length && taken[j]) return;
    }
    if (values > 0) {
      // A number that a value is part of: the value may be any digits, so no shape excuses it. A placeholder by
      // itself is no number. Nor are two groups that are each a name or a year
      boolean pair = groups.size() == 2;
      for (int index = 0; index < groups.size() && pair; index++) {
        int b = brought.get(index);
        pair = b > 0 ? b <= 4 : groups.get(index).length() == 4 && inRange(groups.get(index), 1900, 2100);
      }
      if (groups.size() >= 2 && !pair) findings.add("phone_or_account_number", slice(chars, from, end));
      return;
    }
    if (!plus && !brackets) {
      if (commaGrouped(groups, separators) || isDatesAndTimes(groups, separators)) return;
      if (looksLikeAmount(groups, separators) && isAmount(chars, from, end)) return;
    }
    for (String item : allow.entries) {
      String digits = digitsOf(item);
      if (digits.length() >= 7 && digits.equals(all)) return;
    }
    findings.add("phone_or_account_number", slice(chars, from, end));
  }

  /**
   * True when the number from {@code from} to {@code to} stands right after or right before a currency sign or word,
   * with at most one space between. A currency prefix counts only straight before the digits.
   */
  private static boolean isAmount(List<String> chars, int from, int to) {
    TextData d = data();
    int before = from - 1;
    boolean spaced = " ".equals(at(chars, before));
    if (spaced) before--;
    String sign = at(chars, before);
    if (sign != null && d.currencySigns.contains(sign)) return true;
    if (isLetter(sign)) {
      int start = before;
      while (isLetter(at(chars, start - 1))) start--;
      if (!isDigit(at(chars, start - 1))) {
        String word = slice(chars, start, before + 1);
        if (d.currencyWords.contains(word) || (!spaced && d.currencyPrefixes.contains(word))) return true;
      }
    }
    int after = to;
    if (" ".equals(at(chars, after))) after++;
    String next = at(chars, after);
    if (next != null && d.currencySigns.contains(next)) return true;
    if (isLetter(next)) {
      int end = after;
      while (isLetter(at(chars, end))) end++;
      if (!isDigit(at(chars, end)) && d.currencyWords.contains(slice(chars, after, end))) return true;
    }
    return false;
  }

  // PLACEHOLDERS

  private static final Pattern PLACEHOLDER = Pattern.compile("\\{([^{}]*)\\}");

  /** The {@code {name}} tokens of a text: what it asks the phone to fill in. */
  public static List<String> placeholdersIn(String text) {
    List<String> out = new ArrayList<>();
    Matcher m = PLACEHOLDER.matcher(text);
    while (m.find()) {
      if (!out.contains(m.group(1))) out.add(m.group(1));
    }
    return out;
  }

  private static boolean currency(List<String> chars, int from, int to, boolean prefix) {
    String text = slice(chars, from, to);
    return data().currencyWords.contains(text) || (prefix && data().currencyPrefixes.contains(text));
  }

  /**
   * The placeholders of a folded text that are joined to what stands next to them, each once, in the order found. A
   * phone puts a value or a fallback text in a placeholder's place, so a placeholder must be a word of its own.
   */
  static List<String> joinedPlaceholders(String folded) {
    TextData d = data();
    List<String> chars = Js.chars(folded);
    List<String> out = new ArrayList<>();
    Set<Integer> ends = new HashSet<>();
    Map<Integer, Object[]> starts = new LinkedHashMap<>();
    for (int i = 0; i < chars.size(); i++) {
      Object[] found = chars.get(i).equals("{") ? placeholderAt(chars, i) : null;
      if (found == null) continue;
      starts.put(i, found);
      ends.add((Integer) found[0]);
      i = (Integer) found[0] - 1;
    }
    for (Map.Entry<Integer, Object[]> e : starts.entrySet()) {
      int start = e.getKey();
      int end = (Integer) e.getValue()[0];
      String name = (String) e.getValue()[1];
      boolean joined = false;
      if (word(chars, ends, starts, start - 1)) {
        // A currency word may stand directly before an amount: "NGN{reward_amount}"
        int from = start - 1;
        while (isLetter(at(chars, from - 1))) from--;
        joined = !(name.equals("reward_amount") && isLetter(at(chars, start - 1)) && !word(chars, ends, starts, from - 1) && currency(chars, from, start, true));
      } else if (sign(chars, start - 1)) {
        int from = start - 1;
        boolean hard = false;
        while (sign(chars, from)) {
          if (!d.placeholderSoftSigns.contains(chars.get(from))) hard = true;
          from--;
        }
        joined = hard || word(chars, ends, starts, from);
      }
      if (!joined && word(chars, ends, starts, end)) {
        int to = end;
        while (isLetter(at(chars, to))) to++;
        joined = !(name.equals("reward_amount") && isLetter(at(chars, end)) && !word(chars, ends, starts, to) && currency(chars, end, to, false));
      } else if (!joined && sign(chars, end)) {
        int to = end;
        boolean hard = false;
        while (sign(chars, to)) {
          if (!d.placeholderSoftSigns.contains(chars.get(to))) hard = true;
          to++;
        }
        joined = hard || word(chars, ends, starts, to);
      }
      if (joined && !out.contains(name)) out.add(name);
    }
    return out;
  }

  /** A letter, a digit or a mark of any script; or the brace of another placeholder. */
  private static boolean word(List<String> chars, Set<Integer> ends, Map<Integer, Object[]> starts, int at) {
    return isWordChar(at(chars, at)) || (at >= 0 && ends.contains(at + 1)) || starts.containsKey(at);
  }

  private static boolean sign(List<String> chars, int at) {
    String c = at(chars, at);
    return c != null && data().placeholderSigns.contains(c);
  }

  /**
   * A text as a phone shows it when some of its placeholders have no value: each {@code {name}} of {@code fallbacks}
   * replaced by its fallback text, in one pass, so that what is put in is never looked at for placeholders again.
   */
  static String withFallbacks(String value, Map<String, String> fallbacks) {
    List<String> chars = Js.chars(value);
    StringBuilder out = new StringBuilder();
    for (int i = 0; i < chars.size(); i++) {
      Object[] found = chars.get(i).equals("{") ? placeholderAt(chars, i) : null;
      String filled = found == null ? null : fallbacks.get((String) found[1]);
      if (found == null || filled == null) {
        out.append(chars.get(i));
      } else {
        out.append(filled);
        i = (Integer) found[0] - 1;
      }
    }
    return out.toString();
  }

  // WHAT A PHONE COMPARES A VALUE WITH

  private static final Pattern ASCII_WORD = Pattern.compile("^[a-z0-9]+$");
  private static final Pattern ASCII_WORDS = Pattern.compile("^[a-z0-9 ]+$");

  /** The built-in request words of one word as a phone compares them, in every language. */
  static List<String> valueRequestWords() {
    TextData d = data();
    List<String> out = new ArrayList<>();
    for (String language : d.requestLanguages) {
      TextData.RequestWords words = d.requestWords.get(language);
      if (words == null) continue;
      List<String> all = new ArrayList<>(words.requests);
      all.addAll(words.after);
      for (Entry item : entries(all)) {
        String word = item.keys.get(0);
        // A word that an app's tables don't hold yet is left out, by the word as it is written in its list
        if (item.kind == Kind.LOOSE && item.keys.size() == 1 && ASCII_WORD.matcher(word).matches() && !d.valueHeldWords.contains(item.bares.get(0)) && !out.contains(word)) out.add(word);
      }
    }
    return out;
  }

  /** The contact words as a phone compares them. */
  static List<String> valueContactWords() {
    List<String> out = new ArrayList<>();
    List<String> list = new ArrayList<>();
    // The contact words are the tables' own, kept as written there: read them back through the same folding
    for (String word : data().valueContactWords) list.add(word);
    for (Entry item : entries(list)) {
      String word = item.keys.get(0);
      if (item.keys.size() == 1 && !out.contains(word)) out.add(word);
    }
    return out;
  }

  /** The built-in secret words as a phone compares them: folded, without marks, look-alikes read as letters. */
  static List<String> valueSecretWords() {
    List<String> output = new ArrayList<>();
    for (List<String> list : data().secretWords.values()) {
      for (Entry item : entries(list)) {
        String words = String.join(" ", item.keys);
        if (item.kind != Kind.UNSPACED && ASCII_WORDS.matcher(words).matches() && !data().valueHeldWords.contains(String.join(" ", item.bares)) && !output.contains(words)) output.add(words);
      }
    }
    return output;
  }

  private static final String JS_SPACE = "\t\n\u000b\f\r                  　﻿";

  /**
   * JavaScript's {@code trim()}, for texts read from the environment and the local machine (vault sign-in files);
   * never for anything a rule decides.
   */
  static String jsTrim(String text) {
    int start = 0;
    int end = text.length();
    while (start < end && JS_SPACE.indexOf(text.charAt(start)) >= 0) start++;
    while (end > start && JS_SPACE.indexOf(text.charAt(end - 1)) >= 0) end--;
    return text.substring(start, end);
  }
}
