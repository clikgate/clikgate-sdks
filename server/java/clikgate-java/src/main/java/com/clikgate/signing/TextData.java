package com.clikgate.signing;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.jspecify.annotations.Nullable;

/**
 * The fixed tables of the text and address rules, read from {@code data.json} (the same file as the conformance
 * vectors' {@code data.json}). Every port uses these same tables and never its runtime's own Unicode data, so one
 * text gets one answer in every language. Ranges are inclusive pairs of code points.
 */
final class TextData {
  /** The words of one language for the rule against requests for secrets. */
  static final class RequestWords {
    final List<String> requests;
    final List<String> after;
    final List<String> negations;
    final List<String> bridges;
    final List<String> voidBefore;
    final List<String> ask;
    final List<String> objects;
    final List<String> to;
    final List<String> thirdParty;
    final List<String> firstPerson;

    RequestWords(Map<String, @Nullable Object> raw) {
      requests = strings(raw.get("requests"));
      after = strings(raw.get("after"));
      negations = strings(raw.get("negations"));
      bridges = strings(raw.get("bridges"));
      voidBefore = strings(raw.get("voidBefore"));
      ask = strings(raw.get("ask"));
      objects = strings(raw.get("objects"));
      to = strings(raw.get("to"));
      thirdParty = strings(raw.get("thirdParty"));
      firstPerson = strings(raw.get("firstPerson"));
    }
  }

  final int[][] ignorable;
  final int[][] marks;
  final int[][] lowercase;
  final int[] digitZeros;
  final Map<String, String> lookalikes;
  final Map<String, String> leet;
  final int[][] separators;
  final int[][] unspacedScripts;
  final Set<String> clauseEnds;
  final Set<String> questionMarks;
  final Set<String> commas;
  final int requestReach;
  final int requestGap;
  final int reportReach;
  final Map<String, List<String>> secretWords;
  final Map<String, RequestWords> requestWords;
  final List<String> requestLanguages;
  final Set<String> currencySigns;
  final List<String> currencyWords;
  final List<String> topLevelDomains;
  final List<String> wordLikeDomains;
  final List<String> placeholders;
  final List<String> utmParameters;
  final List<Long> schemaVersions;
  final Map<String, String> languageNames;

  private static volatile @Nullable TextData instance;

  static TextData get() {
    TextData found = instance;
    if (found == null) {
      synchronized (TextData.class) {
        found = instance;
        if (found == null) {
          found = new TextData(load());
          instance = found;
        }
      }
    }
    return found;
  }

  static byte[] resource() {
    try (InputStream in = TextData.class.getResourceAsStream("data.json")) {
      if (in == null) throw new IllegalStateException("the signing tables (data.json) are missing from the Clikgate SDK jar");
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] chunk = new byte[8192];
      int n;
      while ((n = in.read(chunk)) > 0) out.write(chunk, 0, n);
      return out.toByteArray();
    } catch (IOException e) {
      throw new IllegalStateException("the signing tables (data.json) can't be read", e);
    }
  }

  private static Map<String, @Nullable Object> load() {
    return Js.object(Json.parse(resource()));
  }

  private TextData(Map<String, @Nullable Object> d) {
    ignorable = ranges(d.get("ignorable"));
    marks = ranges(d.get("marks"));
    lowercase = ranges(d.get("lowercase"));
    List<@Nullable Object> zeros = Js.array(d.get("digit_zeros"));
    digitZeros = new int[zeros.size()];
    for (int i = 0; i < zeros.size(); i++) digitZeros[i] = (int) Js.whole(zeros.get(i));
    lookalikes = stringMap(d.get("lookalikes"));
    leet = stringMap(d.get("leet"));
    separators = ranges(d.get("separators"));
    unspacedScripts = ranges(d.get("unspaced_scripts"));
    clauseEnds = new LinkedHashSet<>(strings(d.get("clause_ends")));
    questionMarks = new LinkedHashSet<>(strings(d.get("question_marks")));
    commas = new LinkedHashSet<>(strings(d.get("commas")));
    requestReach = (int) Js.whole(d.get("request_reach"));
    requestGap = (int) Js.whole(d.get("request_gap"));
    reportReach = (int) Js.whole(d.get("report_reach"));
    Map<String, List<String>> secrets = new LinkedHashMap<>();
    for (Map.Entry<String, @Nullable Object> e : Js.object(d.get("secret_words")).entrySet()) secrets.put(e.getKey(), strings(e.getValue()));
    secretWords = Collections.unmodifiableMap(secrets);
    Map<String, RequestWords> requests = new LinkedHashMap<>();
    for (Map.Entry<String, @Nullable Object> e : Js.object(d.get("request_words")).entrySet()) requests.put(e.getKey(), new RequestWords(Js.object(e.getValue())));
    requestWords = Collections.unmodifiableMap(requests);
    requestLanguages = strings(d.get("request_languages"));
    currencySigns = new LinkedHashSet<>(strings(d.get("currency_signs")));
    currencyWords = strings(d.get("currency_words"));
    topLevelDomains = strings(d.get("top_level_domains"));
    wordLikeDomains = strings(d.get("word_like_domains"));
    placeholders = strings(d.get("placeholders"));
    utmParameters = strings(d.get("utm_parameters"));
    List<Long> versions = new ArrayList<>();
    for (Object v : Js.array(d.get("schema_versions"))) versions.add(Js.whole(v));
    schemaVersions = Collections.unmodifiableList(versions);
    languageNames = stringMap(d.get("language_names"));
  }

  private static List<String> strings(@Nullable Object value) {
    List<String> out = new ArrayList<>();
    if (value != null) {
      for (Object item : Js.array(value)) out.add((String) item);
    }
    return Collections.unmodifiableList(out);
  }

  private static Map<String, String> stringMap(@Nullable Object value) {
    Map<String, String> out = new LinkedHashMap<>();
    for (Map.Entry<String, @Nullable Object> e : Js.object(value).entrySet()) out.put(e.getKey(), (String) e.getValue());
    return Collections.unmodifiableMap(out);
  }

  private static int[][] ranges(@Nullable Object value) {
    List<@Nullable Object> list = Js.array(value);
    int[][] out = new int[list.size()][];
    for (int i = 0; i < list.size(); i++) {
      List<@Nullable Object> pair = Js.array(list.get(i));
      out[i] = new int[] {(int) Js.whole(pair.get(0)), (int) Js.whole(pair.get(1))};
    }
    return out;
  }

  static boolean inRanges(int codePoint, int[][] ranges) {
    for (int[] range : ranges) {
      if (codePoint >= range[0] && codePoint <= range[1]) return true;
    }
    return false;
  }
}
