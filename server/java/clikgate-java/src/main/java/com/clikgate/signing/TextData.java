package com.clikgate.signing;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.jspecify.annotations.Nullable;

/**
 * The fixed tables of the text and address rules, read from {@code data.json} and {@code fold.json} (the same files as
 * the conformance vectors'). Every port uses these same tables and never its runtime's own Unicode data, so one text
 * gets one answer in every language and on every version of every runtime. Ranges are inclusive pairs of code points,
 * sorted and not overlapping.
 */
final class TextData {
  /** The words of one language for the rule against requests for secrets. */
  static final class RequestWords {
    final List<String> requests;
    final List<String> after;
    final List<String> own;
    final List<String> secondPerson;
    final List<String> subordinators;
    final List<String> openers;
    final List<String> negations;
    final List<String> subjectNegations;
    final List<String> prepositions;
    final List<String> determiners;
    final List<String> pronouns;
    final List<String> auxiliaries;
    final List<String> linked;
    final List<String> particles;
    final List<String> conjunctions;
    final List<String> softeners;
    final List<String> emphasis;
    final List<String> voidBefore;
    final List<String> conditions;
    final List<String> ask;
    final List<String> objects;
    final List<String> to;
    final List<String> askingForms;
    final List<String> announcing;
    final List<String> hostile;
    final List<String> neutral;
    final List<String> warnings;
    final List<String> verdicts;
    final List<String> being;
    final List<String> articles;
    final List<String> refusals;
    final List<String> firstPerson;
    final List<String> cautions;
    final List<String> reaching;
    final List<String> posing;
    final List<String> thirdPerson;
    final List<String> demonstratives;
    final List<String> relatives;

    RequestWords(Map<String, @Nullable Object> raw) {
      requests = strings(raw.get("requests"));
      after = strings(raw.get("after"));
      own = strings(raw.get("own"));
      secondPerson = strings(raw.get("secondPerson"));
      subordinators = strings(raw.get("subordinators"));
      openers = strings(raw.get("openers"));
      negations = strings(raw.get("negations"));
      subjectNegations = strings(raw.get("subjectNegations"));
      prepositions = strings(raw.get("prepositions"));
      determiners = strings(raw.get("determiners"));
      pronouns = strings(raw.get("pronouns"));
      auxiliaries = strings(raw.get("auxiliaries"));
      linked = strings(raw.get("linked"));
      particles = strings(raw.get("particles"));
      conjunctions = strings(raw.get("conjunctions"));
      softeners = strings(raw.get("softeners"));
      emphasis = strings(raw.get("emphasis"));
      voidBefore = strings(raw.get("voidBefore"));
      conditions = strings(raw.get("conditions"));
      ask = strings(raw.get("ask"));
      objects = strings(raw.get("objects"));
      to = strings(raw.get("to"));
      askingForms = strings(raw.get("askingForms"));
      announcing = strings(raw.get("announcing"));
      hostile = strings(raw.get("hostile"));
      neutral = strings(raw.get("neutral"));
      warnings = strings(raw.get("warnings"));
      verdicts = strings(raw.get("verdicts"));
      being = strings(raw.get("being"));
      articles = strings(raw.get("articles"));
      refusals = strings(raw.get("refusals"));
      firstPerson = strings(raw.get("firstPerson"));
      cautions = strings(raw.get("cautions"));
      reaching = strings(raw.get("reaching"));
      posing = strings(raw.get("posing"));
      thirdPerson = strings(raw.get("thirdPerson"));
      demonstratives = strings(raw.get("demonstratives"));
      relatives = strings(raw.get("relatives"));
    }
  }

  /** The limits of one kind of value filled in on the phone. */
  static final class ValueShape {
    final int maxCharacters;
    final int maxWords;
    final int maxDigits;
    final boolean year;
    final boolean phrase;
    final Set<String> punctuation;

    ValueShape(Map<String, @Nullable Object> raw) {
      maxCharacters = (int) Js.whole(raw.get("max_characters"));
      maxWords = (int) Js.whole(raw.get("max_words"));
      maxDigits = (int) Js.whole(raw.get("max_digits"));
      year = Boolean.TRUE.equals(raw.get("year"));
      phrase = Boolean.TRUE.equals(raw.get("phrase"));
      punctuation = new LinkedHashSet<>(strings(raw.get("punctuation")));
    }
  }

  /** The letters of one script a value may hold, and what each is read as. */
  static final class ValueScript {
    final String name;
    final int[][] marks;
    final int[][] letters;
    /** For every letter of the script, what it is read as ("." for a letter with no Latin reading). */
    final Map<Integer, String> bases = new HashMap<>();

    ValueScript(Map<String, @Nullable Object> raw) {
      name = (String) raw.get("script");
      marks = ranges(raw.get("marks"));
      List<int[]> list = new ArrayList<>();
      for (Object item : Js.array(raw.get("ranges"))) {
        Map<String, @Nullable Object> range = Js.object(item);
        int from = (int) Js.whole(range.get("from"));
        int to = (int) Js.whole(range.get("to"));
        list.add(new int[] {from, to});
        Object b = range.get("bases");
        List<@Nullable Object> given = b == null ? null : Js.array(b);
        for (int point = from; point <= to; point++) bases.put(point, given == null ? "." : (String) given.get(point - from));
      }
      letters = list.toArray(new int[0][]);
    }
  }

  final String unicodeVersion;
  final long tableVersion;
  final String foldUnicodeVersion;
  final long foldTableVersion;
  final int[][] foldRemove;
  /** What a code point folds to, as the code points of the replacement. */
  final Map<Integer, int[]> foldMap = new HashMap<>();
  final int[][] marks;
  final int[][] separators;
  final int[][] rightToLeft;
  /** How a screen sets a code point from U+0080 up, by its bidirectional class: from the left (L), as a digit (EN), with what it stands on (NSM). */
  final int[][] leftToRight;
  final int[][] europeanNumbers;
  final int[][] nonspacingMarks;
  /** Capitals and small letters from U+0080 up, of every script that has the two. */
  final int[][] capitals;
  final int[][] smallLetters;
  /** Characters that part a line on some screens and not on others. */
  final Set<Integer> lineControls;
  /** A hyphen, the dashes, the bullets and the middle dot: they end a sentence part only at the start of a line. */
  final Set<String> pauses;
  /** Words that never end a sentence. */
  final List<String> openWords;
  final Set<String> quotes;
  final Set<String> wordJoiners;
  final Set<Integer> directionOverrides;
  final Set<Integer> directionMarks;
  final Set<Integer> rightToLeftMarks;
  final int leftToRightMark;
  final int joinedMiddle;
  final Set<String> lineEnds;
  final Set<String> numberJoiners;
  /** For each placeholder: whether its value may be any few words. */
  final Map<String, Boolean> placeholderWords;
  /** For each placeholder: how many digits its value may bring. */
  final Map<String, Integer> placeholderDigits;
  final Set<String> placeholderSigns;
  final Set<String> placeholderSoftSigns;
  final int maxShownTextCodePoints;
  final int[] valueYears;
  final List<String> valueAbbreviations;
  final List<String> valueRequestWords;
  final List<String> valueContactWords;
  final List<String> valueHeldWords;
  final int numberSigns;
  final Set<String> numberDashes;
  final Map<String, String> skeleton;
  final Set<String> innerSigns;
  final int[][] unspacedScripts;
  final Set<String> clauseEnds;
  final Set<String> questionMarks;
  final Set<String> commas;
  final Set<String> lineBreaks;
  final Set<String> spaces;
  final int[][] otherSpaces;
  final int requestReach;
  final int requestGap;
  final int reportReach;
  final int negationReach;
  final int conditionReach;
  final int warningReach;
  /** The secret words by list name ({@code all} and the languages), in the order of the file. */
  final Map<String, List<String>> secretWords;
  final Map<String, RequestWords> requestWords;
  final List<String> requestLanguages;
  final Set<String> currencySigns;
  final Set<String> currencyWords;
  final Set<String> currencyPrefixes;
  final Map<String, String> digitLetters;
  final List<String> topLevelDomains;
  final List<String> unicodeTopLevelDomains;
  final List<String> clikgateLinkDomains;
  final List<String> sharedSuffixes;
  final List<String> sharedSecondLevels;
  final List<String> unsafeSchemes;
  final List<String> placeholders;
  final List<String> utmParameters;
  final List<Long> schemaVersions;
  final Map<String, String> languageNames;
  final int maxTextCodePoints;
  final int maxDocumentTextCodePoints;
  final int maxTexts;
  final int maxActions;
  final Map<String, ValueShape> valueShapes;
  final int[][] valueMarks;
  final int valueMaxMarks;
  final List<ValueScript> valueScripts;
  final List<String> valueSecretWords;

  private static volatile @Nullable TextData instance;

  static TextData get() {
    TextData found = instance;
    if (found == null) {
      synchronized (TextData.class) {
        found = instance;
        if (found == null) {
          found = new TextData(Js.object(Json.parse(resource("data.json"))), Js.object(Json.parse(resource("fold.json"))));
          instance = found;
        }
      }
    }
    return found;
  }

  static byte[] resource(String name) {
    try (InputStream in = TextData.class.getResourceAsStream(name)) {
      if (in == null) throw new IllegalStateException("the signing tables (" + name + ") are missing from the Clikgate SDK jar");
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] chunk = new byte[8192];
      int n;
      while ((n = in.read(chunk)) > 0) out.write(chunk, 0, n);
      return out.toByteArray();
    } catch (IOException e) {
      throw new IllegalStateException("the signing tables (" + name + ") can't be read", e);
    }
  }

  private TextData(Map<String, @Nullable Object> d, Map<String, @Nullable Object> f) {
    unicodeVersion = (String) d.get("unicode_version");
    tableVersion = Js.whole(d.get("table_version"));
    foldUnicodeVersion = (String) f.get("unicode_version");
    foldTableVersion = Js.whole(f.get("table_version"));
    foldRemove = ranges(f.get("remove"));
    for (Map.Entry<String, @Nullable Object> e : Js.object(f.get("map")).entrySet()) {
      String[] parts = ((String) e.getValue()).split(" ");
      int[] to = new int[parts.length];
      for (int i = 0; i < parts.length; i++) to[i] = Integer.parseInt(parts[i], 16);
      foldMap.put(Integer.parseInt(e.getKey(), 16), to);
    }
    marks = ranges(d.get("marks"));
    separators = ranges(d.get("separators"));
    rightToLeft = ranges(d.get("right_to_left"));
    leftToRight = ranges(d.get("left_to_right"));
    europeanNumbers = ranges(d.get("european_numbers"));
    nonspacingMarks = ranges(d.get("nonspacing_marks"));
    capitals = ranges(d.get("capitals"));
    smallLetters = ranges(d.get("small_letters"));
    lineControls = ints(d.get("line_controls"));
    pauses = new LinkedHashSet<>(strings(d.get("pauses")));
    openWords = strings(d.get("open_words"));
    quotes = new LinkedHashSet<>(strings(d.get("quotes")));
    wordJoiners = new LinkedHashSet<>(strings(d.get("word_joiners")));
    directionOverrides = ints(d.get("direction_overrides"));
    directionMarks = ints(d.get("direction_marks"));
    rightToLeftMarks = ints(d.get("right_to_left_marks"));
    leftToRightMark = (int) Js.whole(d.get("left_to_right_mark"));
    joinedMiddle = (int) Js.whole(d.get("joined_middle"));
    lineEnds = new LinkedHashSet<>(strings(d.get("line_ends")));
    numberJoiners = new LinkedHashSet<>(strings(d.get("number_joiners")));
    Map<String, Boolean> words = new LinkedHashMap<>();
    Map<String, Integer> digits = new LinkedHashMap<>();
    for (Map.Entry<String, @Nullable Object> e : Js.object(d.get("placeholder_values")).entrySet()) {
      Map<String, @Nullable Object> v = Js.object(e.getValue());
      words.put(e.getKey(), Boolean.TRUE.equals(v.get("words")));
      digits.put(e.getKey(), (int) Js.whole(v.get("digits")));
    }
    placeholderWords = Collections.unmodifiableMap(words);
    placeholderDigits = Collections.unmodifiableMap(digits);
    placeholderSigns = new LinkedHashSet<>(strings(d.get("placeholder_signs")));
    placeholderSoftSigns = new LinkedHashSet<>(strings(d.get("placeholder_soft_signs")));
    maxShownTextCodePoints = (int) Js.whole(d.get("max_shown_text_code_points"));
    List<@Nullable Object> years = Js.array(d.get("value_years"));
    valueYears = new int[] {(int) Js.whole(years.get(0)), (int) Js.whole(years.get(1))};
    valueAbbreviations = strings(d.get("value_abbreviations"));
    valueRequestWords = strings(d.get("value_request_words"));
    valueContactWords = strings(d.get("value_contact_words"));
    valueHeldWords = strings(d.get("value_held_words"));
    numberSigns = (int) Js.whole(d.get("number_signs"));
    numberDashes = new LinkedHashSet<>(strings(d.get("number_dashes")));
    skeleton = stringMap(d.get("skeleton"));
    innerSigns = new LinkedHashSet<>(strings(d.get("inner_signs")));
    unspacedScripts = ranges(d.get("unspaced_scripts"));
    clauseEnds = new LinkedHashSet<>(strings(d.get("clause_ends")));
    questionMarks = new LinkedHashSet<>(strings(d.get("question_marks")));
    commas = new LinkedHashSet<>(strings(d.get("commas")));
    lineBreaks = new LinkedHashSet<>(strings(d.get("line_breaks")));
    spaces = new LinkedHashSet<>(strings(d.get("spaces")));
    otherSpaces = ranges(d.get("other_spaces"));
    requestReach = (int) Js.whole(d.get("request_reach"));
    requestGap = (int) Js.whole(d.get("request_gap"));
    reportReach = (int) Js.whole(d.get("report_reach"));
    negationReach = (int) Js.whole(d.get("negation_reach"));
    conditionReach = (int) Js.whole(d.get("condition_reach"));
    warningReach = (int) Js.whole(d.get("warning_reach"));
    Map<String, List<String>> secrets = new LinkedHashMap<>();
    for (Map.Entry<String, @Nullable Object> e : Js.object(d.get("secret_words")).entrySet()) secrets.put(e.getKey(), strings(e.getValue()));
    secretWords = Collections.unmodifiableMap(secrets);
    Map<String, RequestWords> requests = new LinkedHashMap<>();
    for (Map.Entry<String, @Nullable Object> e : Js.object(d.get("request_words")).entrySet()) requests.put(e.getKey(), new RequestWords(Js.object(e.getValue())));
    requestWords = Collections.unmodifiableMap(requests);
    requestLanguages = strings(d.get("request_languages"));
    currencySigns = new LinkedHashSet<>(strings(d.get("currency_signs")));
    currencyWords = new LinkedHashSet<>(strings(d.get("currency_words")));
    currencyPrefixes = new LinkedHashSet<>(strings(d.get("currency_prefixes")));
    digitLetters = stringMap(d.get("digit_letters"));
    topLevelDomains = strings(d.get("top_level_domains"));
    unicodeTopLevelDomains = strings(d.get("unicode_top_level_domains"));
    clikgateLinkDomains = strings(d.get("clikgate_link_domains"));
    sharedSuffixes = strings(d.get("shared_suffixes"));
    sharedSecondLevels = strings(d.get("shared_second_levels"));
    unsafeSchemes = strings(d.get("unsafe_schemes"));
    placeholders = strings(d.get("placeholders"));
    utmParameters = strings(d.get("utm_parameters"));
    List<Long> versions = new ArrayList<>();
    for (Object v : Js.array(d.get("schema_versions"))) versions.add(Js.whole(v));
    schemaVersions = Collections.unmodifiableList(versions);
    languageNames = stringMap(d.get("language_names"));
    maxTextCodePoints = (int) Js.whole(d.get("max_text_code_points"));
    maxDocumentTextCodePoints = (int) Js.whole(d.get("max_document_text_code_points"));
    maxTexts = (int) Js.whole(d.get("max_texts"));
    maxActions = (int) Js.whole(d.get("max_actions"));
    Map<String, ValueShape> shapes = new LinkedHashMap<>();
    for (Map.Entry<String, @Nullable Object> e : Js.object(d.get("value_shapes")).entrySet()) shapes.put(e.getKey(), new ValueShape(Js.object(e.getValue())));
    valueShapes = Collections.unmodifiableMap(shapes);
    valueMarks = ranges(d.get("value_marks"));
    valueMaxMarks = (int) Js.whole(d.get("value_max_marks"));
    List<ValueScript> scripts = new ArrayList<>();
    for (Object v : Js.array(d.get("value_letters"))) scripts.add(new ValueScript(Js.object(v)));
    valueScripts = Collections.unmodifiableList(scripts);
    valueSecretWords = strings(d.get("value_secret_words"));
  }

  private static List<String> strings(@Nullable Object value) {
    List<String> out = new ArrayList<>();
    if (value != null) {
      for (Object item : Js.array(value)) out.add((String) item);
    }
    return Collections.unmodifiableList(out);
  }

  private static Set<Integer> ints(@Nullable Object value) {
    Set<Integer> out = new LinkedHashSet<>();
    for (Object item : Js.array(value)) out.add((int) Js.whole(item));
    return Collections.unmodifiableSet(out);
  }

  private static Map<String, String> stringMap(@Nullable Object value) {
    Map<String, String> out = new LinkedHashMap<>();
    for (Map.Entry<String, @Nullable Object> e : Js.object(value).entrySet()) out.put(e.getKey(), (String) e.getValue());
    return Collections.unmodifiableMap(out);
  }

  static int[][] ranges(@Nullable Object value) {
    List<@Nullable Object> list = Js.array(value);
    int[][] out = new int[list.size()][];
    for (int i = 0; i < list.size(); i++) {
      List<@Nullable Object> pair = Js.array(list.get(i));
      out[i] = new int[] {(int) Js.whole(pair.get(0)), (int) Js.whole(pair.get(1))};
    }
    return out;
  }

  /** True when the code point is inside one of the sorted, non-overlapping ranges. */
  static boolean inRanges(int codePoint, int[][] ranges) {
    int low = 0;
    int high = ranges.length - 1;
    while (low <= high) {
      int middle = (low + high) >>> 1;
      int[] range = ranges[middle];
      if (codePoint < range[0]) high = middle - 1;
      else if (codePoint > range[1]) low = middle + 1;
      else return true;
    }
    return false;
  }
}
