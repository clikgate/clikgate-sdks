package com.clikgate.signing;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * The text rules: folding a text so look-alikes, case and digits of any script compare as one thing, then finding
 * requests for secrets, blocked words and contact details in it. Every step is spelt out and uses the fixed tables of
 * {@code data.json}, so every port gives the same answer for the same text.
 */
public final class TextRules {
  private TextRules() {}

  private static TextData data() {
    return TextData.get();
  }

  private static int digitValue(int codePoint) {
    int[] zeros = data().digitZeros;
    int low = 0;
    int high = zeros.length - 1;
    while (low <= high) {
      int middle = (low + high) >> 1;
      int zero = zeros[middle];
      if (codePoint < zero) high = middle - 1;
      else if (codePoint > zero + 9) low = middle + 1;
      else return codePoint - zero;
    }
    return -1;
  }

  private static String lookalikes(String text) {
    Map<String, String> table = data().lookalikes;
    StringBuilder out = new StringBuilder();
    for (String c : Js.chars(text)) {
      String replaced = table.get(c);
      out.append(replaced == null ? c : replaced);
    }
    return out.toString();
  }

  /**
   * Folds a text for matching: look-alike letters to the Latin letter they look like; Unicode NFKD; look-alikes again;
   * invisible characters removed; lowercase one code point at a time inside the listed blocks only; decimal digits of
   * any script to {@code 0}-{@code 9}.
   */
  public static String fold(String text) {
    String decomposed = lookalikes(Normalizer.normalize(lookalikes(text), Normalizer.Form.NFKD));
    StringBuilder out = new StringBuilder();
    for (String c : Js.chars(decomposed)) {
      int codePoint = c.codePointAt(0);
      if (TextData.inRanges(codePoint, data().ignorable)) continue;
      int digit = digitValue(codePoint);
      if (digit >= 0) {
        out.append(digit);
        continue;
      }
      if (TextData.inRanges(codePoint, data().lowercase)) {
        String lower = c.toLowerCase(Locale.ROOT);
        out.append(lower.length() == c.length() ? lower : c);
        continue;
      }
      out.append(c);
    }
    return out.toString();
  }

  private static boolean isAsciiWord(@Nullable String c) {
    if (c == null || c.length() != 1) return false;
    char ch = c.charAt(0);
    return (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
  }

  private static boolean isDigit(@Nullable String c) {
    return c != null && c.length() == 1 && c.charAt(0) >= '0' && c.charAt(0) <= '9';
  }

  private static boolean isLetter(@Nullable String c) {
    return c != null && c.length() == 1 && c.charAt(0) >= 'a' && c.charAt(0) <= 'z';
  }

  private static boolean isWordChar(String c) {
    int codePoint = c.codePointAt(0);
    if (codePoint < 0x80) return isAsciiWord(c);
    return !TextData.inRanges(codePoint, data().separators);
  }

  private static String stripMarks(String text) {
    StringBuilder out = new StringBuilder();
    for (String c : Js.chars(text)) {
      if (!TextData.inRanges(c.codePointAt(0), data().marks)) out.append(c);
    }
    return out.toString();
  }

  private static List<String> stripMarks(List<String> words) {
    List<String> out = new ArrayList<>();
    for (String word : words) out.add(stripMarks(word));
    return out;
  }

  private static final class Token {
    final String text;
    final int from;
    final int to;
    final boolean breakBefore;
    final boolean commaBefore;
    boolean question;

    Token(String text, int from, int to, boolean breakBefore, boolean commaBefore, boolean question) {
      this.text = text;
      this.from = from;
      this.to = to;
      this.breakBefore = breakBefore;
      this.commaBefore = commaBefore;
      this.question = question;
    }
  }

  private static @Nullable String at(List<String> chars, int index) {
    return index >= 0 && index < chars.size() ? chars.get(index) : null;
  }

  private static @Nullable Token tokenAt(List<Token> stream, int index) {
    return index >= 0 && index < stream.size() ? stream.get(index) : null;
  }

  /** The words of a folded text, with what stands between them. */
  private static List<Token> tokens(String folded) {
    List<String> chars = Js.chars(folded);
    List<Token> out = new ArrayList<>();
    StringBuilder current = new StringBuilder();
    boolean pendingBreak = false;
    boolean pendingComma = false;
    int clauseStart = 0;
    for (int i = 0; i <= chars.size(); i++) {
      boolean last = i == chars.size();
      String c = last ? "" : chars.get(i);
      if (!last) {
        if (isWordChar(c)) {
          current.append(c);
          continue;
        }
        if ((c.equals("@") || c.equals("$")) && isAsciiWord(at(chars, i - 1))) {
          int end = i;
          while ("@".equals(at(chars, end)) || "$".equals(at(chars, end))) end++;
          if (isAsciiWord(at(chars, end))) {
            for (int j = i; j < end; j++) current.append(chars.get(j));
            i = end - 1;
            continue;
          }
        }
      }
      // flush
      if (current.length() > 0) {
        if (pendingBreak) clauseStart = out.size();
        out.add(new Token(current.toString(), out.size(), out.size() + 1, pendingBreak, pendingComma, false));
        current.setLength(0);
        pendingBreak = false;
        pendingComma = false;
      }
      if (last) break;
      if (data().clauseEnds.contains(c) || (c.equals(".") && !(isDigit(at(chars, i - 1)) && isDigit(at(chars, i + 1))))) {
        pendingBreak = true;
        if (data().questionMarks.contains(c)) {
          for (int j = clauseStart; j < out.size(); j++) out.get(j).question = true;
        }
      } else if (data().commas.contains(c)) {
        pendingComma = true;
      }
    }
    return out;
  }

  /** The same words with every run of single-character words joined into one ({@code p i n}, {@code o.t.p}). */
  private static List<Token> joined(List<Token> plain) {
    List<Token> out = new ArrayList<>();
    List<Token> run = new ArrayList<>();
    for (Token token : plain) {
      if (Js.codePoints(token.text) == 1 && isAsciiWord(token.text)) {
        run.add(token);
      } else {
        flushRun(out, run);
        out.add(token);
      }
    }
    flushRun(out, run);
    return out;
  }

  private static void flushRun(List<Token> out, List<Token> run) {
    if (run.size() >= 2) {
      Token first = run.get(0);
      StringBuilder text = new StringBuilder();
      for (Token token : run) text.append(token.text);
      out.add(new Token(text.toString(), first.from, run.get(run.size() - 1).to, first.breakBefore, first.commaBefore, first.question));
    } else {
      out.addAll(run);
    }
    run.clear();
  }

  private static String leet(String word) {
    StringBuilder out = new StringBuilder();
    for (String c : Js.chars(word)) {
      String replaced = data().leet.get(c);
      out.append(replaced == null ? c : replaced);
    }
    return out.toString();
  }

  private static final Pattern PLAIN = Pattern.compile("[a-z0-9]+");

  private static boolean isPlain(String word) {
    return PLAIN.matcher(word).matches();
  }

  enum Kind {
    PLAIN,
    LOOSE,
    EXACT,
    UNSPACED
  }

  static final class Entry {
    final String written;
    final Kind kind;
    final List<String> words;
    final String run;

    Entry(String written, Kind kind, List<String> words, String run) {
      this.written = written;
      this.kind = kind;
      this.words = words;
      this.run = run;
    }
  }

  private static @Nullable Entry entry(String written) {
    boolean exact = written.startsWith("=");
    String shown = exact ? written.substring(1) : written;
    String folded = fold(shown);
    List<String> words = new ArrayList<>();
    for (Token token : tokens(folded)) words.add(token.text);
    if (words.isEmpty()) return null;
    if (exact) return new Entry(shown, Kind.EXACT, words, "");
    for (String c : Js.chars(folded)) {
      if (TextData.inRanges(c.codePointAt(0), data().unspacedScripts)) return new Entry(shown, Kind.UNSPACED, words, String.join("", words));
    }
    boolean plain = true;
    for (String word : words) plain &= isPlain(word);
    if (plain) return new Entry(shown, Kind.PLAIN, words, "");
    return new Entry(shown, Kind.LOOSE, stripMarks(words), "");
  }

  private static List<Entry> entries(List<String> items) {
    Set<String> seen = new HashSet<>();
    List<Entry> out = new ArrayList<>();
    for (String item : items) {
      Entry prepared = entry(item);
      if (prepared == null) continue;
      String key = prepared.kind + ":" + String.join(" ", prepared.words);
      if (seen.add(key)) out.add(prepared);
    }
    return out;
  }

  private static boolean sameWord(Kind kind, String textWord, String entryWord) {
    if (kind == Kind.LOOSE) return stripMarks(textWord).equals(entryWord);
    if (kind == Kind.EXACT) return textWord.equals(entryWord);
    // A plain entry matches only a plain word: Yoruba "pín" (share) keeps its tone mark and isn't "pin"
    return textWord.equals(entryWord) || leet(textWord).equals(entryWord);
  }

  private static boolean wordsAt(List<Token> stream, Kind kind, List<String> words, int at) {
    if (at < 0 || at + words.size() > stream.size()) return false;
    for (int j = 0; j < words.size(); j++) {
      Token token = stream.get(at + j);
      if ((j > 0 && token.breakBefore) || !sameWord(kind, token.text, words.get(j))) return false;
    }
    return true;
  }

  private static List<int[]> occurrences(List<Token> stream, Kind kind, List<String> words) {
    List<int[]> found = new ArrayList<>();
    for (int i = 0; i + words.size() <= stream.size(); i++) {
      if (wordsAt(stream, kind, words, i)) found.add(new int[] {stream.get(i).from, stream.get(i + words.size() - 1).to});
    }
    return found;
  }

  /** A prepared word list: the organisation's blocked words and allowed phrases, built once from the rules. */
  public static final class WordList {
    final List<Entry> blocked;
    final List<Entry> allowed;

    WordList(List<Entry> blocked, List<Entry> allowed) {
      this.blocked = blocked;
      this.allowed = allowed;
    }
  }

  public static WordList wordList(List<String> blocked, List<String> allowedPhrases) {
    List<Entry> allowed = new ArrayList<>();
    for (Entry item : entries(allowedPhrases)) {
      // Allowed phrases always match loosely: with or without accents, never through digits read as letters
      allowed.add(item.kind == Kind.UNSPACED ? item : new Entry(item.written, Kind.LOOSE, stripMarks(item.words), item.run));
    }
    return new WordList(entries(blocked), allowed);
  }

  private static List<int[]> allowedRanges(List<List<Token>> streams, WordList list) {
    List<int[]> covered = new ArrayList<>();
    for (Entry phrase : list.allowed) {
      if (phrase.kind == Kind.UNSPACED) continue;
      for (List<Token> stream : streams) covered.addAll(occurrences(stream, Kind.LOOSE, phrase.words));
    }
    return covered;
  }

  private static boolean inside(int from, int to, List<int[]> covered) {
    for (int[] range : covered) {
      if (from >= range[0] && to <= range[1]) return true;
    }
    return false;
  }

  /**
   * The blocked words in a text, as written in the list, in the list's order. An occurrence inside an allowed phrase
   * doesn't count; any other occurrence of the same word does.
   */
  public static List<String> blockedWords(String text, WordList list) {
    if (list.blocked.isEmpty()) return Collections.emptyList();
    List<Token> plain = tokens(fold(text));
    List<List<Token>> streams = new ArrayList<>();
    streams.add(plain);
    streams.add(joined(plain));
    List<int[]> covered = allowedRanges(streams, list);
    StringBuilder runText = new StringBuilder();
    for (Token token : plain) runText.append(token.text);
    String run = runText.toString();
    for (Entry phrase : list.allowed) {
      if (phrase.kind == Kind.UNSPACED) run = run.replace(phrase.run, " ");
    }
    List<String> out = new ArrayList<>();
    for (Entry item : list.blocked) {
      boolean hit = false;
      if (item.kind == Kind.UNSPACED) {
        hit = run.contains(item.run);
      } else {
        search:
        for (List<Token> stream : streams) {
          for (int[] range : occurrences(stream, item.kind, item.words)) {
            if (!inside(range[0], range[1], covered)) {
              hit = true;
              break search;
            }
          }
        }
      }
      if (hit) out.add(item.written);
    }
    return out;
  }

  // REQUESTS FOR SECRETS

  /** A request entry: one or more runs of words; {@code ...} between runs stands for a few other words. */
  private static final class RequestPattern {
    final String written;
    final Kind kind;
    final List<List<String>> parts;

    RequestPattern(String written, Kind kind, List<List<String>> parts) {
      this.written = written;
      this.kind = kind;
      this.parts = parts;
    }
  }

  private static final String JS_SPACE = "\t\n\u000b\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

  /** JavaScript's {@code trim()}: Unicode white space and line terminators. */
  static String jsTrim(String text) {
    int start = 0;
    int end = text.length();
    while (start < end && JS_SPACE.indexOf(text.charAt(start)) >= 0) start++;
    while (end > start && JS_SPACE.indexOf(text.charAt(end - 1)) >= 0) end--;
    return text.substring(start, end);
  }

  private static @Nullable RequestPattern pattern(String written) {
    boolean exact = written.startsWith("=");
    String body = exact ? written.substring(1) : written;
    String[] pieces = body.split(Pattern.quote("..."), -1);
    List<Entry> parts = new ArrayList<>();
    for (String piece : pieces) {
      Entry prepared = entry((exact ? "=" : "") + jsTrim(piece));
      if (prepared == null || prepared.kind == Kind.UNSPACED) return null;
      parts.add(prepared);
    }
    if (parts.isEmpty()) return null;
    boolean allPlain = true;
    for (Entry piece : parts) allPlain &= piece.kind == Kind.PLAIN;
    Kind kind = exact ? Kind.EXACT : allPlain ? Kind.PLAIN : Kind.LOOSE;
    List<List<String>> words = new ArrayList<>();
    for (Entry piece : parts) words.add(kind == Kind.LOOSE ? stripMarks(piece.words) : piece.words);
    return new RequestPattern(exact ? written.substring(1) : written, kind, words);
  }

  private static int patternEnd(List<Token> stream, RequestPattern item, int at) {
    int end = at;
    for (int index = 0; index < item.parts.size(); index++) {
      List<String> words = item.parts.get(index);
      int found = -1;
      for (int gap = 0; gap <= (index == 0 ? 0 : data().requestGap); gap++) {
        int start = end + gap;
        if (index > 0) {
          Token token = tokenAt(stream, start);
          if (token == null || token.breakBefore) break;
        }
        if (wordsAt(stream, item.kind, words, start)) {
          found = start + words.size();
          break;
        }
      }
      if (found < 0) return -1;
      end = found;
    }
    return end;
  }

  private static final class RequestWord {
    final Kind kind;
    final String word;

    RequestWord(Kind kind, String word) {
      this.kind = kind;
      this.word = word;
    }
  }

  private static final class RequestGroup {
    final List<RequestPattern> requests;
    final List<RequestWord> requestWords = new ArrayList<>();
    final List<Entry> after;
    final List<Entry> negations;
    final List<Entry> bridges;
    final List<Entry> voidBefore;
    final List<Entry> ask;
    final List<Entry> objects;
    final List<Entry> to;
    final List<Entry> thirdParty;
    final List<Entry> firstPerson;

    RequestGroup(List<RequestPattern> requests, TextData.RequestWords words) {
      this.requests = requests;
      for (RequestPattern item : requests) {
        for (List<String> part : item.parts) {
          for (String word : part) requestWords.add(new RequestWord(item.kind, word));
        }
      }
      after = entries(words.after);
      negations = entries(words.negations);
      bridges = entries(words.bridges);
      voidBefore = entries(words.voidBefore);
      ask = entries(words.ask);
      objects = entries(words.objects);
      to = entries(words.to);
      thirdParty = entries(words.thirdParty);
      firstPerson = entries(words.firstPerson);
    }
  }

  /** The prepared rule against requests for secrets: built once from the settings, used for every text. */
  public static final class SecretRequestRules {
    final List<RequestGroup> groups;
    final List<Entry> secrets;

    SecretRequestRules(List<RequestGroup> groups, List<Entry> secrets) {
      this.groups = groups;
      this.secrets = secrets;
    }
  }

  /**
   * Prepares the rule. {@code languages} choose the built-in lists; {@code extraSecrets} and {@code extraRequests} are
   * the organisation's own additions (request words are added to every chosen language). No language: the rule is off.
   */
  public static SecretRequestRules secretRequestRules(List<String> languages, List<String> extraSecrets, List<String> extraRequests) {
    List<RequestGroup> groups = new ArrayList<>();
    List<String> secretWords = new ArrayList<>();
    List<String> all = data().secretWords.get("all");
    if (all != null) secretWords.addAll(all);
    for (String language : languages) {
      TextData.RequestWords words = data().requestWords.get(language);
      if (words == null) continue;
      List<String> own = data().secretWords.get(language);
      if (own != null) secretWords.addAll(own);
      List<RequestPattern> requests = new ArrayList<>();
      List<String> written = new ArrayList<>(words.requests);
      written.addAll(extraRequests);
      for (String item : written) {
        RequestPattern prepared = pattern(item);
        if (prepared != null) requests.add(prepared);
      }
      groups.add(new RequestGroup(requests, words));
    }
    List<Entry> secrets = new ArrayList<>();
    if (!groups.isEmpty()) {
      List<String> everything = new ArrayList<>(secretWords);
      everything.addAll(extraSecrets);
      for (Entry item : entries(everything)) {
        if (item.kind != Kind.UNSPACED) secrets.add(item);
      }
    }
    return new SecretRequestRules(groups, secrets);
  }

  private static boolean isOne(List<Entry> list, @Nullable Token token) {
    if (token == null) return false;
    for (Entry item : list) {
      if (item.words.size() == 1 && sameWord(item.kind, token.text, item.words.get(0))) return true;
    }
    return false;
  }

  private static boolean isRequestWord(RequestGroup group, Token token) {
    for (RequestWord item : group.requestWords) {
      if (sameWord(item.kind, token.text, item.word)) return true;
    }
    return false;
  }

  private static boolean negated(RequestGroup group, List<Token> stream, int at) {
    for (int i = at - 1; i >= 0; i--) {
      Token next = stream.get(i + 1);
      Token current = stream.get(i);
      if (next.breakBefore) return false;
      if (next.commaBefore && !isRequestWord(group, current)) return false;
      for (Entry negation : group.negations) {
        int start = i - negation.words.size() + 1;
        if (!wordsAt(stream, negation.kind, negation.words, start)) continue;
        // "why not", "why don't you": a suggestion, not a negation
        boolean voided = start > 0 && !stream.get(start).breakBefore && isOne(group.voidBefore, tokenAt(stream, start - 1));
        if (!voided) return true;
      }
      if (!isOne(group.bridges, current) && !isRequestWord(group, current)) return false;
    }
    return false;
  }

  private static boolean skippable(RequestGroup group, @Nullable Token token) {
    return isOne(group.objects, token) || isOne(group.bridges, token);
  }

  private static boolean reported(RequestGroup group, List<Token> stream, int at) {
    if (group.to.isEmpty() || at < 2 || stream.get(at).breakBefore || !isOne(group.to, tokenAt(stream, at - 1))) return false;
    int i = at - 2;
    while (i >= 0 && !stream.get(i + 1).breakBefore && !isOne(group.ask, stream.get(i)) && skippable(group, stream.get(i))) i--;
    if (i < 0 || stream.get(i + 1).breakBefore || !isOne(group.ask, stream.get(i))) return false;
    for (int j = i + 1; j < at; j++) {
      if (isOne(group.firstPerson, stream.get(j))) return false;
    }
    for (int j = i - 1; j >= 0 && j >= i - data().reportReach; j--) {
      if (stream.get(j + 1).breakBefore || isOne(group.firstPerson, stream.get(j))) return false;
      if (isOne(group.thirdParty, stream.get(j))) return true;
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

    SecretAt(int end, String written) {
      this.end = end;
      this.written = written;
    }
  }

  /**
   * The requests for secrets in a text: a request word followed, within a few words and inside one sentence part, by a
   * secret word; unless the request is negated, is someone else's reported in a warning, or stands inside an allowed
   * phrase. Each is returned once, as {@code <request word> … <secret word>} in the lists' own spelling.
   */
  public static List<String> secretRequests(String text, SecretRequestRules rules, WordList list) {
    if (rules.groups.isEmpty()) return Collections.emptyList();
    List<Token> plain = tokens(fold(text));
    List<List<Token>> streams = new ArrayList<>();
    streams.add(plain);
    streams.add(joined(plain));
    List<int[]> covered = allowedRanges(streams, list);
    Map<String, Found> found = new LinkedHashMap<>();
    for (int index = 0; index < streams.size(); index++) {
      List<Token> stream = streams.get(index);
      Map<Integer, SecretAt> secretsAt = new LinkedHashMap<>();
      for (Entry secret : rules.secrets) {
        for (int i = 0; i + secret.words.size() <= stream.size(); i++) {
          if (!secretsAt.containsKey(i) && wordsAt(stream, secret.kind, secret.words, i)) secretsAt.put(i, new SecretAt(i + secret.words.size(), secret.written));
        }
      }
      if (secretsAt.isEmpty()) continue;
      for (RequestGroup group : rules.groups) {
        for (RequestPattern request : group.requests) {
          for (int at = 0; at < stream.size(); at++) {
            int end = patternEnd(stream, request, at);
            if (end < 0) continue;
            for (int start = end; start <= end + data().requestReach && start < stream.size(); start++) {
              if (stream.get(start).breakBefore) break;
              SecretAt secret = secretsAt.get(start);
              if (secret == null) continue;
              note(found, index + ":" + at + ":" + request.written, request.written + " … " + secret.written, excused(group, stream, covered, at, at, secret.end));
              break;
            }
          }
        }
        for (Entry word : group.after) {
          for (Map.Entry<Integer, SecretAt> item : secretsAt.entrySet()) {
            int start = item.getKey();
            SecretAt secret = item.getValue();
            for (int at = secret.end; at <= secret.end + data().requestGap && at < stream.size(); at++) {
              if (stream.get(at).breakBefore) break;
              if (!wordsAt(stream, word.kind, word.words, at)) continue;
              note(found, index + ":" + start + ":" + word.written + ":after", secret.written + " … " + word.written, excused(group, stream, covered, start, start, at + word.words.size()));
              break;
            }
          }
        }
      }
    }
    List<String> out = new ArrayList<>();
    for (Found item : found.values()) {
      if (!item.excused && !out.contains(item.value)) out.add(item.value);
    }
    return out;
  }

  private static void note(Map<String, Found> found, String key, String value, boolean excused) {
    Found earlier = found.get(key);
    if (earlier == null) found.put(key, new Found(value, excused));
    else if (excused) earlier.excused = true;
  }

  private static boolean excused(RequestGroup group, List<Token> stream, List<int[]> covered, int at, int from, int to) {
    return inside(stream.get(from).from, stream.get(to - 1).to, covered)
        || (!stream.get(at).question && negated(group, stream, at))
        || reported(group, stream, at);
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
    final List<String> entries;
    final List<String> domains;

    ContactAllowances(List<String> entries, List<String> domains) {
      this.entries = entries;
      this.domains = domains;
    }
  }

  public static ContactAllowances contactAllowances(List<String> contactDetails, List<String> domains) {
    List<String> entries = new ArrayList<>();
    for (String item : contactDetails) entries.add(jsTrim(fold(item)));
    List<String> lower = new ArrayList<>();
    for (String item : domains) lower.add(item.toLowerCase(Locale.ROOT));
    return new ContactAllowances(entries, lower);
  }

  private static String digitsOf(String text) {
    StringBuilder out = new StringBuilder();
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (c >= '0' && c <= '9') out.append(c);
    }
    return out.toString();
  }

  private static final Pattern DOMAIN_ENTRY = Pattern.compile("[a-z0-9-]+(\\.[a-z0-9-]+)+");
  private static final Pattern TWO_LETTERS = Pattern.compile("[a-z]{2,}");
  private static final Pattern A_LETTER = Pattern.compile("[a-z]");

  private static boolean hostAllowed(String host, ContactAllowances allow) {
    for (String pattern : allow.domains) {
      if (pattern.startsWith("*.") ? host.endsWith(pattern.substring(1)) : host.equals(pattern)) return true;
    }
    for (String item : allow.entries) {
      if (DOMAIN_ENTRY.matcher(item).matches() && (host.equals(item) || host.endsWith("." + item))) return true;
    }
    return false;
  }

  private static boolean inRange(String value, double low, double high) {
    double number = value.isEmpty() ? 0 : Double.parseDouble(value);
    return number >= low && number <= high;
  }

  private static boolean year(String value) {
    return value.length() == 4 && inRange(value, 1900, 2100);
  }

  private static boolean isDate(List<String> groups) {
    if (groups.size() == 2) return year(groups.get(0)) && year(groups.get(1));
    if (groups.size() != 3) return false;
    String a = groups.get(0);
    String b = groups.get(1);
    String c = groups.get(2);
    if (a.length() <= 2 && b.length() <= 2 && year(c)) return (inRange(a, 1, 31) && inRange(b, 1, 12)) || (inRange(a, 1, 12) && inRange(b, 1, 31));
    return year(a) && b.length() <= 2 && c.length() <= 2 && inRange(b, 1, 12) && inRange(c, 1, 31);
  }

  private static final String NUMBER_SEPARATORS = " -.()";
  private static final String SPACES = "\t\n\u000b\f\r \u0085\u1680\u2028\u2029";

  private static final class Host {
    final int end;
    final List<String> labels;

    Host(int end, List<String> labels) {
      this.end = end;
      this.labels = labels;
    }
  }

  private static boolean isLabel(@Nullable String c) {
    return isAsciiWord(c) || "-".equals(c);
  }

  private static boolean isLocal(@Nullable String c) {
    return isAsciiWord(c) || (c != null && c.length() == 1 && "._%+-".indexOf(c.charAt(0)) >= 0);
  }

  private static String slice(List<String> chars, int from, int to) {
    StringBuilder out = new StringBuilder();
    for (int i = Math.max(0, from); i < Math.min(to, chars.size()); i++) out.append(chars.get(i));
    return out.toString();
  }

  private static Host host(List<String> chars, int from) {
    List<String> labels = new ArrayList<>();
    int at = from;
    for (; ; ) {
      int start = at;
      while (isLabel(at(chars, at))) at++;
      if (at == start) break;
      labels.add(slice(chars, start, at));
      if (".".equals(at(chars, at)) && isLabel(at(chars, at + 1))) at++;
      else break;
    }
    return new Host(at, labels);
  }

  private static int untilSpace(List<String> chars, int from) {
    int at = from;
    while (at < chars.size() && at - from < 200 && !(chars.get(at).length() == 1 && SPACES.indexOf(chars.get(at).charAt(0)) >= 0)) at++;
    return at;
  }

  private static boolean contains(String set, @Nullable String c) {
    return c != null && c.length() == 1 && set.indexOf(c.charAt(0)) >= 0;
  }

  /**
   * The contact details in a text, in the order found, each kind and value once. The text is folded first, so digits
   * of any script and full-width forms count.
   */
  public static List<ContactFinding> contactDetails(String text, ContactAllowances allow) {
    List<String> chars = Js.chars(fold(text));
    int length = chars.size();
    List<ContactFinding> found = new ArrayList<>();
    boolean[] taken = new boolean[length];

    // Email addresses
    for (int i = 0; i < length; i++) {
      if (!"@".equals(chars.get(i))) continue;
      int start = i;
      while (isLocal(at(chars, start - 1))) start--;
      Host domain = host(chars, i + 1);
      String last = domain.labels.isEmpty() ? null : domain.labels.get(domain.labels.size() - 1);
      if (start == i || domain.labels.size() < 2 || last == null || !TWO_LETTERS.matcher(last).matches()) continue;
      String value = slice(chars, start, domain.end);
      for (int k = start; k < domain.end; k++) taken[k] = true;
      if (!allow.entries.contains(value)) add(found, "email_address", value);
    }

    // Web addresses: a scheme, "www.", or a host that ends in a known top-level domain
    for (int i = 0; i < length; i++) {
      if (taken[i]) continue;
      String before = at(chars, i - 1);
      if (":".equals(chars.get(i)) && "/".equals(at(chars, i + 1)) && "/".equals(at(chars, i + 2)) && isLetter(before)) {
        int start = i;
        while (isAsciiWord(at(chars, start - 1)) || "+".equals(at(chars, start - 1)) || ".".equals(at(chars, start - 1)) || "-".equals(at(chars, start - 1))) start--;
        int end = untilSpace(chars, i + 3);
        Host target = host(chars, i + 3);
        for (int k = start; k < end; k++) taken[k] = true;
        if (!(slice(chars, start, i).equals("https") && target.labels.size() >= 2 && hostAllowed(String.join(".", target.labels), allow))) {
          add(found, "web_address", slice(chars, start, end));
        }
        i = end;
        continue;
      }
      if (!isLabel(chars.get(i)) || isLabel(before) || ".".equals(before) || "@".equals(before)) continue;
      Host target = host(chars, i);
      String last = target.labels.get(target.labels.size() - 1);
      String name = String.join(".", target.labels);
      boolean path = "/".equals(at(chars, target.end));
      String second = target.labels.size() >= 2 ? target.labels.get(target.labels.size() - 2) : null;
      boolean isAddress =
          target.labels.size() >= 2
              && second != null
              && A_LETTER.matcher(second).find()
              && !isLabel(at(chars, target.end))
              && ((target.labels.get(0).equals("www") && target.labels.size() >= 2) || data().topLevelDomains.contains(last) || (path && data().wordLikeDomains.contains(last)));
      if (isAddress) {
        int end = path ? untilSpace(chars, target.end) : target.end;
        for (int k = i; k < end; k++) taken[k] = true;
        if (!hostAllowed(name, allow)) add(found, "web_address", slice(chars, i, end));
      }
      i = Math.max(i, target.end - 1);
    }

    // Handles: "@name" that isn't the middle of an email address
    for (int i = 0; i < length; i++) {
      if (!"@".equals(chars.get(i)) || taken[i] || isAsciiWord(at(chars, i - 1))) continue;
      int end = i + 1;
      while (isAsciiWord(at(chars, end)) || "_".equals(at(chars, end)) || ".".equals(at(chars, end))) end++;
      while (end > i + 1 && ".".equals(at(chars, end - 1))) end--;
      if (end - i - 1 < 3) continue;
      String value = slice(chars, i, end);
      if (!allow.entries.contains(value)) add(found, "social_handle", value);
    }

    // USSD codes: *123#, *123*4*5#
    for (int i = 0; i < length; i++) {
      if (!"*".equals(chars.get(i)) || !isDigit(at(chars, i + 1))) continue;
      int at = i;
      while ("*".equals(at(chars, at)) && isDigit(at(chars, at + 1))) {
        at++;
        while (isDigit(at(chars, at))) at++;
      }
      if (!"#".equals(at(chars, at))) continue;
      String value = slice(chars, i, at + 1);
      for (int k = i; k < at + 1; k++) taken[k] = true;
      if (!allow.entries.contains(value)) add(found, "ussd_code", value);
      i = at;
    }

    // Phone and account numbers: 7 or more digits, alone or in groups with up to three separators between them
    for (int i = 0; i < length; i++) {
      if (!isDigit(chars.get(i)) || isDigit(at(chars, i - 1))) continue;
      boolean plus = "+".equals(at(chars, i - 1));
      List<String> groups = new ArrayList<>();
      int at = i;
      int end;
      boolean brackets = false;
      for (; ; ) {
        int start = at;
        while (isDigit(at(chars, at))) at++;
        groups.add(slice(chars, start, at));
        end = at;
        int next = at;
        while (next - at < 3 && contains(NUMBER_SEPARATORS, at(chars, next))) next++;
        if (next == at || !isDigit(at(chars, next))) break;
        String between = slice(chars, at, next);
        if (between.contains("(") || between.contains(")")) brackets = true;
        at = next;
      }
      String digits = String.join("", groups);
      int from = plus ? i - 1 : i;
      String value = slice(chars, from, end);
      boolean wasTaken = false;
      for (int k = from; k < end; k++) wasTaken |= taken[k];
      i = end - 1;
      if (digits.length() < 7 || wasTaken) continue;
      if (!plus && !brackets && isDate(groups)) continue;
      if (!plus && !brackets && isAmount(chars, from, end)) continue;
      boolean listed = false;
      for (String item : allow.entries) {
        String own = digitsOf(item);
        listed |= own.length() >= 7 && own.equals(digits);
      }
      if (listed) continue;
      add(found, "phone_or_account_number", value);
    }
    return found;
  }

  private static void add(List<ContactFinding> found, String kind, String value) {
    for (ContactFinding item : found) {
      if (item.kind.equals(kind) && item.value.equals(value)) return;
    }
    found.add(new ContactFinding(kind, value));
  }

  private static boolean isAmount(List<String> chars, int from, int to) {
    TextData d = data();
    int before = from - 1;
    if (" ".equals(at(chars, before))) before--;
    String sign = at(chars, before);
    if (sign != null && d.currencySigns.contains(sign)) return true;
    if (isLetter(sign)) {
      int start = before;
      while (isLetter(at(chars, start - 1))) start--;
      if (!isDigit(at(chars, start - 1)) && d.currencyWords.contains(slice(chars, start, before + 1))) return true;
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
    Matcher match = PLACEHOLDER.matcher(text);
    while (match.find()) {
      if (!out.contains(match.group(1))) out.add(match.group(1));
    }
    return out;
  }
}
