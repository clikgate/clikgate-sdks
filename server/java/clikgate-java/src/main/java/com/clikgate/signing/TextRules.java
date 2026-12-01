package com.clikgate.signing;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * The text rules: folding a text so that capitals, accents, look-alike letters and the digits of every script compare
 * as one thing, then finding requests for secrets, blocked words and contact details in it. Every step is spelt out
 * and uses only the fixed tables of {@code data.json} and {@code fold.json}: nothing here asks the runtime about
 * Unicode (no normalisation, no case mapping, no character classes), so every port gives the same answer for the
 * same text.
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

  /**
   * Folds a text for matching, one code point at a time, with the folding table and nothing else: {@code A} to
   * {@code Z} become {@code a} to {@code z}; a code point of the table's {@code remove} is dropped; a Hangul syllable
   * comes apart into its letters by arithmetic; any other code point is replaced by what the table's {@code map} gives
   * for it, or kept; then in every run of marks the marks are put in ascending order.
   */
  public static String fold(String text) {
    TextData d = data();
    int[] input = codePoints(text);
    int[] out = new int[Math.max(16, input.length * 2)];
    int n = 0;
    for (int codePoint : input) {
      if (n + 18 > out.length) out = Arrays.copyOf(out, out.length * 2 + 18);
      if (codePoint < 0x80) {
        out[n++] = codePoint >= 0x41 && codePoint <= 0x5a ? codePoint + 0x20 : codePoint;
      } else if (TextData.inRanges(codePoint, d.foldRemove)) {
        continue;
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
    StringBuilder result = new StringBuilder(n);
    for (int i = 0; i < n; i++) result.appendCodePoint(out[i]);
    return result.toString();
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

  /** A word with look-alike signs and digits read as letters. */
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
   * What a text does with the order it is read in: {@code refused} when it holds a direction override, or a direction
   * mark and no right-to-left letter; {@code mixed} when it holds direction marks next to right-to-left letters (its
   * words are then also read in reverse); {@code plain} otherwise.
   */
  public static String textDirection(String text) {
    TextData d = data();
    boolean marks = false;
    boolean rightToLeft = false;
    for (int codePoint : codePoints(text)) {
      if (codePoint < 0x590) continue;
      if (d.directionOverrides.contains(codePoint)) return "refused";
      if (d.directionMarks.contains(codePoint)) marks = true;
      else if (TextData.inRanges(codePoint, d.rightToLeft)) rightToLeft = true;
    }
    if (!marks) return "plain";
    return rightToLeft ? "mixed" : "refused";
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
    /** A comma stands between the word before and this one. */
    boolean commaBefore;
    /** The sentence part this word is in ends with a question mark. */
    boolean question;

    Token copy() {
      Token t = new Token();
      t.raw = raw;
      t.bare = bare;
      t.key = key;
      t.single = single;
      t.breakBefore = breakBefore;
      t.commaBefore = commaBefore;
      t.question = question;
      return t;
    }
  }

  private static @Nullable Token tokenAt(List<Token> stream, int index) {
    return index >= 0 && index < stream.size() ? stream.get(index) : null;
  }

  private static final class Tokenizer {
    final List<Token> output = new ArrayList<>();
    final StringBuilder current = new StringBuilder();
    boolean pendingBreak;
    boolean pendingComma;
    int clauseStart;

    void flush() {
      if (current.length() == 0) return;
      String raw = current.toString();
      String bare = withoutMarks(raw);
      if (!bare.isEmpty()) {
        if (pendingBreak) clauseStart = output.size();
        Token token = new Token();
        token.raw = raw;
        token.bare = bare;
        token.key = skeleton(bare);
        token.single = bare.length() == 1 && isAsciiWord(bare);
        token.breakBefore = pendingBreak && !output.isEmpty();
        token.commaBefore = pendingComma && !output.isEmpty();
        output.add(token);
        pendingBreak = false;
        pendingComma = false;
      }
      current.setLength(0);
    }
  }

  /**
   * The words of a folded text, with what stands between them. A word is a run of ASCII letters and digits and of
   * characters from U+0080 that aren't separators; with {@code keepSigns}, a run of {@code @ $ ! |} with an ASCII
   * letter or digit on both sides is part of the word. A sentence part ends at a clause end that doesn't have a word
   * character directly on both sides, and at a blank line. One line break is a space.
   */
  private static List<Token> tokens(String folded, boolean keepSigns) {
    TextData d = data();
    List<String> chars = Js.chars(folded);
    Tokenizer t = new Tokenizer();
    int lineBreaks = 0;
    for (int i = 0; i < chars.size(); i++) {
      String c = chars.get(i);
      if (isWordChar(c)) {
        t.current.append(c);
        lineBreaks = 0;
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
      if (d.lineBreaks.contains(c)) {
        // A carriage return and its line feed are one line break
        if (!(c.equals("\n") && "\r".equals(at(chars, i - 1)))) lineBreaks++;
        if (lineBreaks >= 2) t.pendingBreak = true;
        continue;
      }
      if (d.spaces.contains(c)) continue;
      lineBreaks = 0;
      if (d.clauseEnds.contains(c) && !(isWordChar(at(chars, i - 1)) && isWordChar(at(chars, i + 1)))) {
        t.pendingBreak = true;
        if (d.questionMarks.contains(c)) {
          for (int j = t.clauseStart; j < t.output.size(); j++) t.output.get(j).question = true;
        }
      } else if (d.commas.contains(c)) {
        t.pendingComma = true;
      }
    }
    t.flush();
    return t.output;
  }

  /** The same words with every run of two or more single-character words joined into one, or null when there is none. */
  private static @Nullable List<Token> joinedSingles(List<Token> plain) {
    List<Token> output = new ArrayList<>();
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
        first.raw = raw.toString();
        first.bare = bare.toString();
        first.key = skeleton(first.bare);
        first.single = false;
        output.add(first);
        joined = true;
      } else {
        output.addAll(run);
      }
      run = new ArrayList<>();
      if (token != null) output.add(token);
    }
    return joined ? output : null;
  }

  /** The same words in reverse order: how a line set from right to left shows them. */
  private static List<Token> reversed(List<Token> stream) {
    List<Token> output = new ArrayList<>(stream.size());
    for (int i = stream.size() - 1; i >= 0; i--) {
      Token copy = stream.get(i).copy();
      copy.breakBefore = i < stream.size() - 1 && stream.get(i + 1).breakBefore;
      copy.commaBefore = i < stream.size() - 1 && stream.get(i + 1).commaBefore;
      output.add(copy);
    }
    return output;
  }

  /** A text folded once, for the rules that look at it. */
  static final class PreparedText {
    final String value;
    final String folded;
    final String direction;
    /** The number of code points of the folded text. */
    final int foldedLength;

    @Nullable List<List<Token>> streams;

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
   * Every way a text's words are read: as they are; with {@code @ $ ! |} between letters as separators instead of
   * letters, when that differs; each of those with runs of single characters joined, when there are any; and, for a
   * text that mixes directions, all of these in reverse.
   */
  private static List<List<Token>> streamsOf(PreparedText prepared) {
    List<List<Token>> cached = prepared.streams;
    if (cached != null) return cached;
    List<Token> kept = tokens(prepared.folded, true);
    List<List<Token>> bases = new ArrayList<>();
    bases.add(kept);
    boolean signs = false;
    for (Token token : kept) {
      for (String sign : data().innerSigns) {
        if (token.raw.contains(sign)) signs = true;
      }
    }
    if (signs) bases.add(tokens(prepared.folded, false));
    List<List<Token>> streams = new ArrayList<>();
    for (List<Token> stream : bases) {
      streams.add(stream);
      List<Token> joined = joinedSingles(stream);
      if (joined != null) streams.add(joined);
    }
    if (prepared.direction.equals("mixed")) {
      for (List<Token> stream : new ArrayList<>(streams)) streams.add(reversed(stream));
    }
    prepared.streams = streams;
    return streams;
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
    String shown = exact ? written.substring(1) : written;
    String folded = fold(shown);
    List<Token> words = tokens(folded, true);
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
      String key = prepared.kind + ":" + String.join(" ", prepared.kind == Kind.EXACT ? prepared.raws : prepared.keys);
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

  private static boolean plural(String key, String want) {
    if (key.length() <= want.length() || !key.startsWith(want)) return false;
    if (key.length() == want.length() + 1) return key.endsWith("s");
    return key.length() == want.length() + 2 && key.endsWith("es");
  }

  /**
   * One past the last word when the words of an entry stand at {@code at}, inside one sentence part; else -1. A loose
   * word matches a text word with the same letters once marks are set aside and look-alikes are read as letters; it
   * may also be two neighbouring text words run together. With {@code noun}, a final {@code s} or {@code es} on the
   * text word is allowed. An exact word matches only itself, marks included.
   */
  private static int wordsEnd(List<Token> stream, int at, Kind kind, List<String> raws, List<String> keys, boolean noun, int index) {
    if (index == keys.size()) return at;
    Token token = tokenAt(stream, at);
    if (token == null || (index > 0 && token.breakBefore)) return -1;
    if (kind == Kind.EXACT) {
      return token.raw.equals(raws.get(index)) ? wordsEnd(stream, at + 1, kind, raws, keys, noun, index + 1) : -1;
    }
    String want = keys.get(index);
    if (token.key.equals(want) || (noun && plural(token.key, want))) {
      int end = wordsEnd(stream, at + 1, kind, raws, keys, noun, index + 1);
      if (end >= 0) return end;
    }
    Token next = tokenAt(stream, at + 1);
    if (next != null && !next.breakBefore && !next.commaBefore) {
      String key = token.key + next.key;
      if (key.equals(want) || (noun && plural(key, want))) return wordsEnd(stream, at + 2, kind, raws, keys, noun, index + 1);
    }
    return -1;
  }

  private static int wordsEnd(List<Token> stream, int at, Entry item, boolean noun) {
    return wordsEnd(stream, at, item.kind, item.raws, item.keys, noun, 0);
  }

  /** Entries by their first word, so a text is walked once whatever the length of the list. */
  private static final class Index<T> {
    private final Map<String, List<T>> loose = new HashMap<>();
    private final Map<String, List<T>> exact = new HashMap<>();
    private final Map<T, Integer> order = new HashMap<>();
    final int size;

    Index(List<T> items, Function<T, Kind> kind, Function<T, String> firstRaw, Function<T, String> firstKey) {
      size = items.size();
      for (T item : items) {
        order.put(item, order.size());
        boolean isExact = kind.apply(item) == Kind.EXACT;
        Map<String, List<T>> map = isExact ? exact : loose;
        String first = isExact ? firstRaw.apply(item) : firstKey.apply(item);
        map.computeIfAbsent(first, k -> new ArrayList<>()).add(item);
      }
    }

    private void add(List<T> output, String key, Map<String, List<T>> map) {
      List<T> list = map.get(key);
      if (list == null) return;
      for (T item : list) {
        if (!output.contains(item)) output.add(item);
      }
    }

    /** The entries that could start at {@code at}, in the order of the list. */
    List<T> candidates(List<Token> stream, int at, boolean noun) {
      Token token = stream.get(at);
      List<T> output = new ArrayList<>();
      add(output, token.raw, exact);
      List<String> keys = new ArrayList<>();
      keys.add(token.key);
      Token next = tokenAt(stream, at + 1);
      if (next != null && !next.breakBefore && !next.commaBefore) keys.add(token.key + next.key);
      for (String key : keys) {
        add(output, key, loose);
        if (noun && key.endsWith("s")) {
          add(output, key.substring(0, key.length() - 1), loose);
          if (key.endsWith("es")) add(output, key.substring(0, key.length() - 2), loose);
        }
      }
      if (output.size() >= 2) output.sort((a, b) -> Integer.compare(order.get(a), order.get(b)));
      return output;
    }
  }

  private static Index<Entry> entryIndex(List<Entry> items) {
    return new Index<>(items, e -> e.kind, e -> e.raws.get(0), e -> e.keys.get(0));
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
      return token != null && (bares.contains(token.bare) || raws.contains(token.raw));
    }
  }

  /** True when the words of a strictly compared entry stand at {@code at}, inside one sentence part. */
  private static boolean strictAt(List<Token> stream, int at, Entry item) {
    if (at < 0 || at + item.bares.size() > stream.size()) return false;
    for (int j = 0; j < item.bares.size(); j++) {
      Token token = stream.get(at + j);
      if (j > 0 && token.breakBefore) return false;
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

  /** The ranges of words that stand inside an allowed phrase. */
  private static List<int[]> allowedRanges(List<Token> stream, WordList list) {
    List<int[]> covered = new ArrayList<>();
    for (Entry phrase : list.allowed) {
      if (phrase.kind == Kind.UNSPACED) continue;
      for (int i = 0; i + phrase.bares.size() <= stream.size(); i++) {
        if (strictAt(stream, i, phrase)) covered.add(new int[] {i, i + phrase.bares.size()});
      }
    }
    return covered;
  }

  private static boolean inside(int from, int to, List<int[]> covered) {
    for (int[] c : covered) {
      if (from >= c[0] && to <= c[1]) return true;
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
    Set<Entry> hit = new HashSet<>();
    for (List<Token> stream : streams) {
      List<int[]> covered = allowedRanges(stream, list);
      for (int at = 0; at < stream.size(); at++) {
        for (Entry item : list.blocked.candidates(stream, at, true)) {
          if (hit.contains(item)) continue;
          int end = wordsEnd(stream, at, item, true);
          if (end >= 0 && !inside(at, end, covered)) hit.add(item);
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
    p.written = body;
    p.kind = parts.get(0).kind;
    p.raws = parts.get(0).raws;
    p.keys = parts.get(0).keys;
    p.parts = parts;
    for (Entry part : parts) p.words += part.keys.size();
    return p;
  }

  /** One past the last word of the pattern when it stands at {@code at}, else -1. */
  private static int patternEnd(List<Token> stream, RequestPattern item, int at) {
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
    final Set<String> requestKeys = new HashSet<>();
    final Set<String> requestRaws = new HashSet<>();
    final Index<Entry> after;
    final List<Entry> negations;
    final WordSet bridges;
    final WordSet voidBefore;
    final List<Entry> conditions;
    final WordSet ask;
    final WordSet objects;
    final WordSet to;
    final WordSet hostile;
    final WordSet neutral;
    final WordSet warnings;
    final WordSet voidAfter;
    final WordSet firstPerson;
    /** This language's own words that are written with a mark and would otherwise read as a secret word without it. */
    final Set<String> ownMarked = new HashSet<>();

    RequestGroup(TextData.RequestWords words, List<RequestPattern> patterns) {
      for (RequestPattern item : patterns) {
        for (Entry part : item.parts) {
          for (int i = 0; i < part.keys.size(); i++) {
            if (part.kind == Kind.EXACT) requestRaws.add(part.raws.get(i));
            else requestKeys.add(part.keys.get(i));
          }
        }
      }
      for (List<String> list : Arrays.asList(words.requests, words.after, words.negations, words.bridges, words.conditions)) {
        for (Entry item : entries(list)) {
          if (item.kind == Kind.EXACT && item.raws.size() == 1 && !item.raws.get(0).equals(item.bares.get(0))) ownMarked.add(item.raws.get(0));
        }
      }
      requests = new Index<>(patterns, p -> p.kind, p -> p.raws.get(0), p -> p.keys.get(0));
      after = entryIndex(notUnspaced(entries(words.after)));
      negations = notUnspaced(entries(words.negations));
      bridges = new WordSet(words.bridges);
      voidBefore = new WordSet(words.voidBefore);
      conditions = notUnspaced(entries(words.conditions));
      ask = new WordSet(words.ask);
      objects = new WordSet(words.objects);
      to = new WordSet(words.to);
      hostile = new WordSet(words.hostile);
      neutral = new WordSet(words.neutral);
      warnings = new WordSet(words.warnings);
      voidAfter = new WordSet(words.voidAfter);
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
    List<String> secretWords = new ArrayList<>(d.secretWords.getOrDefault("all", Collections.emptyList()));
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

  private static boolean isRequestWord(RequestGroup group, Token token) {
    return group.requestKeys.contains(token.key) || group.requestRaws.contains(token.raw);
  }

  /** Where a negation that reaches the word at {@code at} starts, or -1. */
  private static int negationBefore(RequestGroup group, List<Token> stream, int at) {
    for (int i = at - 1, steps = 0; i >= 0 && steps < data().negationReach; i--, steps++) {
      Token next = stream.get(i + 1);
      Token current = stream.get(i);
      if (next.breakBefore) return -1;
      if (next.commaBefore && !isRequestWord(group, current)) return -1;
      for (Entry negation : group.negations) {
        int start = i - negation.bares.size() + 1;
        if (!strictAt(stream, start, negation)) continue;
        // "why not", "why don't you": a suggestion, not a negation
        boolean voided = start > 0 && !stream.get(start).breakBefore && group.voidBefore.has(stream.get(start - 1));
        if (!voided) return start;
      }
      if (!group.bridges.has(current) && !isRequestWord(group, current)) return -1;
    }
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

  /** True when the word at {@code at} is negated, and the negation isn't part of a threat. */
  private static boolean negated(RequestGroup group, List<Token> stream, int at) {
    int start = negationBefore(group, stream, at);
    return start >= 0 && !conditionBefore(group, stream, start);
  }

  private static boolean negationEndingAt(RequestGroup group, List<Token> stream, int end) {
    for (Entry negation : group.negations) {
      if (strictAt(stream, end - negation.bares.size() + 1, negation)) return true;
    }
    return false;
  }

  /** True when a warning stands in the words {@code from} up to {@code to}. */
  private static boolean warningIn(RequestGroup group, List<Token> stream, int from, int to) {
    for (int i = Math.max(0, from); i < to && i < stream.size(); i++) {
      Token token = stream.get(i);
      if (group.warnings.has(token)) {
        boolean before = i > 0 && !token.breakBefore && negationEndingAt(group, stream, i - 1);
        if (!before) return true;
      }
      for (Entry negation : group.negations) {
        if (!strictAt(stream, i, negation)) continue;
        int end = i + negation.bares.size();
        Token one = tokenAt(stream, end);
        Token two = tokenAt(stream, end + 1);
        boolean voided = (one != null && !one.breakBefore && group.voidAfter.has(one))
            || (one != null && two != null && !one.breakBefore && !two.breakBefore && group.voidAfter.has(two));
        if (!voided) return true;
      }
    }
    return false;
  }

  /** True when the request at {@code at} is someone else's, reported in a warning. */
  private static boolean reported(RequestGroup group, List<Token> stream, int at, int secretEnd) {
    TextData d = data();
    if (at < 2 || stream.get(at).breakBefore || !group.to.has(stream.get(at - 1))) return false;
    int i = at - 2;
    while (i >= 0 && !stream.get(i + 1).breakBefore && !group.ask.has(stream.get(i)) && (group.objects.has(stream.get(i)) || group.bridges.has(stream.get(i)))) i--;
    if (i < 0 || stream.get(i + 1).breakBefore || !group.ask.has(stream.get(i))) return false;
    for (int j = i + 1; j < at; j++) {
      if (group.firstPerson.has(stream.get(j))) return false;
    }
    for (int j = i - 1; j >= 0 && j >= i - d.reportReach; j--) {
      if (stream.get(j + 1).breakBefore || group.firstPerson.has(stream.get(j))) return false;
      if (group.hostile.has(stream.get(j))) return true;
      if (!group.neutral.has(stream.get(j))) continue;
      // The start of the sentence part the subject is in
      int partStart = j;
      while (partStart > 0 && !stream.get(partStart).breakBefore) partStart--;
      if (warningIn(group, stream, Math.max(partStart, j - d.warningReach), j)) return true;
      int partEnd = secretEnd;
      while (partEnd < stream.size() && !stream.get(partEnd).breakBefore) partEnd++;
      return conditionBefore(group, stream, j) && warningIn(group, stream, secretEnd, Math.min(partEnd, secretEnd + d.warningReach));
    }
    return false;
  }

  private static final class Found {
    final String value;
    boolean excused;

    Found(String value, boolean excused) {
      this.value = value;
      this.excused = excused;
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
   * The requests for secrets in a text: a request word followed, within a few words and inside one sentence part, by
   * a secret word; unless the request is negated, is someone else's reported in a warning, or stands inside an allowed
   * phrase. Each is returned once, as {@code <request word> … <secret word>} in the lists' own spelling.
   */
  public static List<String> secretRequests(String text, SecretRequestRules rules, WordList list) {
    return secretRequests(prepare(text), rules, list);
  }

  static List<String> secretRequests(PreparedText prepared, SecretRequestRules rules, WordList list) {
    if (rules.groups.isEmpty()) return new ArrayList<>();
    TextData d = data();
    List<List<Token>> streams = streamsOf(prepared);
    Map<String, Found> found = new HashMap<>();
    List<Found> order = new ArrayList<>();
    for (int index = 0; index < streams.size(); index++) {
      List<Token> stream = streams.get(index);
      // Where each secret word starts, with where it ends: the first entry of the list that matches there
      TreeMap<Integer, SecretAt> secretsAt = new TreeMap<>();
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
      List<int[]> covered = allowedRanges(stream, list);
      for (RequestGroup group : rules.groups) {
        for (int at = 0; at < stream.size(); at++) {
          // The longest request entry that starts here
          RequestPattern best = null;
          int bestEnd = -1;
          for (RequestPattern request : group.requests.candidates(stream, at, false)) {
            int end = patternEnd(stream, request, at);
            if (end >= 0 && (best == null || request.words > best.words)) {
              best = request;
              bestEnd = end;
            }
          }
          if (best == null) continue;
          for (int start = bestEnd; start <= bestEnd + d.requestReach && start < stream.size(); start++) {
            if (start > at && stream.get(start).breakBefore) break;
            SecretAt secret = secretsAt.get(start);
            if (secret == null || (secret.marked != null && group.ownMarked.contains(secret.marked))) continue;
            note(found, order, index + ":" + at, best.written + " … " + secret.written, excused(group, stream, covered, at, at, secret.end));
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
            note(found, order, index + ":" + start + ":after", secret.written + " … " + matched.written, excused(group, stream, covered, start, start, end));
            break;
          }
        }
      }
    }
    List<String> output = new ArrayList<>();
    for (Found item : order) {
      if (!item.excused && !output.contains(item.value)) output.add(item.value);
    }
    return output;
  }

  private static void note(Map<String, Found> found, List<Found> order, String key, String written, boolean isExcused) {
    Found earlier = found.get(key);
    if (earlier == null) {
      Found made = new Found(written, isExcused);
      found.put(key, made);
      order.add(made);
    } else if (isExcused) {
      earlier.excused = true;
    }
  }

  private static boolean excused(RequestGroup group, List<Token> stream, List<int[]> covered, int at, int from, int to) {
    return inside(from, to, covered) || (!stream.get(at).question && negated(group, stream, at)) || reported(group, stream, at, to);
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

  private static boolean inRange(String value, long low, long high) {
    long number = Long.parseLong(value);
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

  private static boolean commaGrouped(List<String> groups, List<String> separators) {
    List<List<String>> whole = wholePart(groups, separators);
    return grouped(whole.get(0), whole.get(1), Collections.singletonList(","));
  }

  private static boolean looksLikeAmount(List<String> groups, List<String> separators) {
    List<List<String>> whole = wholePart(groups, separators);
    String first = whole.get(0).get(0);
    if (whole.get(0).size() == 1) return first.length() <= 9 && (first.equals("0") || !first.startsWith("0"));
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
    return data().spaces.contains(c) || data().lineBreaks.contains(c) || c.equals(" ");
  }

  private static int untilSpace(List<String> chars, int from) {
    int at = from;
    while (at < chars.size() && at - from < 200 && !isSpace(chars.get(at))) at++;
    return at;
  }

  private static boolean twoOrMoreLetters(String text) {
    if (text.length() < 2) return false;
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (c < 'a' || c > 'z') return false;
    }
    return true;
  }

  private static void add(List<ContactFinding> found, Set<String> seen, String kind, String item) {
    if (seen.add(kind + "\n" + item)) found.add(new ContactFinding(kind, item));
  }

  /**
   * The contact details in a text, in the order found, each kind and value once. The text is folded first and its
   * marks are set aside, so digits of any script, full-width forms and letters with accents count.
   */
  public static List<ContactFinding> contactDetails(String text, ContactAllowances allow) {
    return contactDetails(prepare(text), allow);
  }

  static List<ContactFinding> contactDetails(PreparedText prepared, ContactAllowances allow) {
    TextData d = data();
    List<String> chars = Js.chars(withoutMarks(prepared.folded));
    int length = chars.size();
    List<ContactFinding> found = new ArrayList<>();
    Set<String> seen = new HashSet<>();
    // Positions already explained as part of an email, a web address or a dial code
    boolean[] taken = new boolean[length];

    // Email addresses
    for (int i = 0; i < length; i++) {
      if (!chars.get(i).equals("@")) continue;
      int start = i;
      while (isLocal(at(chars, start - 1))) start--;
      Host domain = host(chars, i + 1);
      String last = domain.labels.isEmpty() ? null : domain.labels.get(domain.labels.size() - 1);
      if (start == i || domain.labels.size() < 2 || last == null || !(twoOrMoreLetters(last) || tlds().contains(last))) continue;
      String item = slice(chars, start, domain.end);
      take(taken, start, domain.end);
      if (!allow.entries.contains(item)) add(found, seen, "email_address", item);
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
        if (!(slice(chars, start, i).equals("https") && target.labels.size() >= 2 && hostAllowed(String.join(".", target.labels), allow))) {
          add(found, seen, "web_address", slice(chars, start, end));
        }
        i = end;
        continue;
      }
      if (!isLabel(chars.get(i)) || isLabel(before) || ".".equals(before) || "@".equals(before)) continue;
      Host h = host(chars, i);
      String lastLabel = h.labels.get(h.labels.size() - 1);
      String second = h.labels.size() >= 2 ? h.labels.get(h.labels.size() - 2) : null;
      boolean path = "/".equals(at(chars, h.end));
      boolean secondHasMore = false;
      if (second != null) {
        for (int k = 0; k < second.length(); k++) {
          char c = second.charAt(k);
          if (!((c >= '0' && c <= '9') || c == '-')) secondHasMore = true;
        }
      }
      boolean isAddress = h.labels.size() >= 2 && secondHasMore && !isLabel(at(chars, h.end)) && (h.labels.get(0).equals("www") || tlds().contains(lastLabel));
      if (isAddress) {
        int end = path ? untilSpace(chars, h.end) : h.end;
        take(taken, i, end);
        if (!hostAllowed(String.join(".", h.labels), allow)) add(found, seen, "web_address", slice(chars, i, end));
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
      if (!allow.entries.contains(item)) add(found, seen, "social_handle", item);
    }

    // Dial codes: *123#, *123*4*5#, #123#
    for (int i = 0; i < length; i++) {
      if ((!chars.get(i).equals("*") && !chars.get(i).equals("#")) || !isDigit(at(chars, i + 1))) continue;
      int at = i;
      while (("*".equals(at(chars, at)) || "#".equals(at(chars, at))) && isDigit(at(chars, at + 1))) {
        at++;
        while (isDigit(at(chars, at))) at++;
      }
      if (!"#".equals(at(chars, at))) continue;
      String item = slice(chars, i, at + 1);
      take(taken, i, at + 1);
      if (!allow.entries.contains(item)) add(found, seen, "ussd_code", item);
      i = at;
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

    // Phone and account numbers: 7 or more digits, alone or in groups
    for (int i = 0; i < length; i++) {
      if (!isDigit(digits.get(i)) || isDigit(at(digits, i - 1))) continue;
      boolean plus = "+".equals(at(chars, i - 1));
      List<String> groups = new ArrayList<>();
      List<Integer> starts = new ArrayList<>();
      List<Integer> ends = new ArrayList<>();
      List<String> separators = new ArrayList<>();
      List<Boolean> lineBreakAfter = new ArrayList<>();
      int at = i;
      boolean brackets = false;
      while (true) {
        int start = at;
        while (isDigit(at(digits, at))) at++;
        groups.add(slice(digits, start, at));
        starts.add(start);
        ends.add(at);
        // What may stand between two groups: any run of spaces, at most one line break and at most three other separators
        int next = at;
        int others = 0;
        int breaks = 0;
        for (; next < length; next++) {
          String c = chars.get(next);
          if (d.spaces.contains(c)) continue;
          if (d.lineBreaks.contains(c)) {
            if (!(c.equals("\n") && "\r".equals(at(chars, next - 1)))) breaks++;
            if (breaks > 1) break;
            continue;
          }
          if (!d.numberSeparators.contains(c) || others == 3) break;
          others++;
        }
        if (next == at || breaks > 1 || !isDigit(at(digits, next))) break;
        String between = slice(chars, at, next);
        if (between.indexOf('(') >= 0 || between.indexOf(')') >= 0) brackets = true;
        // One separator character is itself; a run of spaces and line breaks is a space; anything else is kept whole
        String separator;
        if (between.length() == 1 && !d.lineBreaks.contains(between)) {
          separator = between;
        } else {
          boolean blank = true;
          for (String item : Js.chars(between)) {
            if (!d.spaces.contains(item) && !d.lineBreaks.contains(item)) blank = false;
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
      int total = String.join("", groups).length();
      if (total >= 10 || !lineBreakAfter.contains(true)) {
        reportNumber(found, seen, chars, taken, allow, from, last, groups, separators, plus, brackets);
        continue;
      }
      // A number of fewer than ten digits doesn't run over a line break: each line's part is looked at by itself
      int first = 0;
      for (int j = 0; j <= separators.size(); j++) {
        if (j < separators.size() && !lineBreakAfter.get(j)) continue;
        reportNumber(found, seen, chars, taken, allow, first == 0 ? from : starts.get(first), ends.get(j),
            new ArrayList<>(groups.subList(first, j + 1)), new ArrayList<>(separators.subList(first, j)), plus && first == 0, brackets);
        first = j + 1;
      }
    }
    return found;
  }

  private static void take(boolean[] taken, int from, int to) {
    for (int j = Math.max(0, from); j < to && j < taken.length; j++) taken[j] = true;
  }

  private static void reportNumber(List<ContactFinding> found, Set<String> seen, List<String> chars, boolean[] taken, ContactAllowances allow,
      int from, int end, List<String> groups, List<String> separators, boolean plus, boolean brackets) {
    String all = String.join("", groups);
    if (all.length() < 7) return;
    for (int j = from; j < end; j++) {
      if (j >= 0 && j < taken.length && taken[j]) return;
    }
    if (!plus && !brackets) {
      if (commaGrouped(groups, separators) || isDate(groups)) return;
      if (looksLikeAmount(groups, separators) && isAmount(chars, from, end)) return;
    }
    for (String item : allow.entries) {
      String digits = digitsOf(item);
      if (digits.length() >= 7 && digits.equals(all)) return;
    }
    add(found, seen, "phone_or_account_number", slice(chars, from, end));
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

  /** The built-in secret words as a phone compares them: folded, without marks, look-alikes read as letters. */
  static List<String> valueSecretWords() {
    List<String> output = new ArrayList<>();
    for (List<String> list : data().secretWords.values()) {
      for (Entry item : entries(list)) {
        String words = String.join(" ", item.keys);
        boolean plain = !words.isEmpty();
        for (int i = 0; i < words.length(); i++) {
          char c = words.charAt(i);
          if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == ' ')) plain = false;
        }
        if (item.kind != Kind.UNSPACED && plain && !output.contains(words)) output.add(words);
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
