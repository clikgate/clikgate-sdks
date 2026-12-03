package com.clikgate.signing;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * The checks a message goes through before it is signed. The structural checks always run; the organisation's rules
 * run unless the mode is {@code automatic}. A document is always walked in canonical key order, so every port finds the
 * same reasons in the same order.
 */
public final class MessageChecks {
  private static final Pattern ID = Documents.ID;
  private static final Pattern SHA256 = Pattern.compile("[0-9a-f]{64}");
  private static final Pattern TRANSLATION_KEY = Pattern.compile("[A-Za-z0-9_.-]{1,120}");
  /** A text that starts like an address: {@code scheme://}, {@code //host}, or a scheme that needs no slashes. ASCII letters only. */
  private static final Pattern ADDRESS_LIKE =
      Pattern.compile(
          "^([A-Za-z][A-Za-z0-9+.-]*://|//|([Jj][Aa][Vv][Aa][Ss][Cc][Rr][Ii][Pp][Tt]|[Dd][Aa][Tt][Aa]|[Vv][Bb][Ss][Cc][Rr][Ii][Pp][Tt]|[Ff][Ii][Ll][Ee]|[Bb][Ll][Oo][Bb]|[Aa][Bb][Oo][Uu][Tt]|[Ii][Nn][Tt][Ee][Nn][Tt]|[Tt][Ee][Ll]|[Ss][Mm][Ss]|[Ss][Mm][Ss][Tt][Oo]|[Mm][Aa][Ii][Ll][Tt][Oo]|[Gg][Ee][Oo]|[Mm][Aa][Rr][Kk][Ee][Tt]):)");
  private static final Pattern DATA_NAME = Pattern.compile("[A-Za-z0-9._~-]{1,100}");
  /** The largest image variant a document may list, in bytes. */
  public static final long MAX_ASSET_BYTES = 10_485_760L;
  /** The most code points a text an action hands the app may hold. */
  private static final int MAX_VALUE_LENGTH = 500;
  /** A folded text may be this many times as long as the limit for the text itself. */
  private static final int MAX_FOLDED_GROWTH = 2;

  private static final Map<String, List<String>> ACTION_FIELDS = new HashMap<>();

  static {
    ACTION_FIELDS.put("deep_link", Arrays.asList("type", "path", "fallback"));
    ACTION_FIELDS.put("clikgate_link", Arrays.asList("type", "link_id"));
    ACTION_FIELDS.put("web", Arrays.asList("type", "url", "open_in", "add_utm"));
    ACTION_FIELDS.put("message", Arrays.asList("type", "message_id"));
    ACTION_FIELDS.put("referral_invite", Arrays.asList("type", "program_id"));
    ACTION_FIELDS.put("custom", Arrays.asList("type", "key", "values"));
    ACTION_FIELDS.put("close", Collections.singletonList("type"));
  }

  private MessageChecks() {}

  /** What a phone fills placeholders with when it is given no value: the fallback texts and the languages they are looked up by. */
  static final class Fills {
    /** The fallback texts: placeholder, then language. */
    final Map<String, Map<String, String>> fallbacks = new LinkedHashMap<>();
    /** The language a phone takes a fallback text from when the text's own language has none. */
    @Nullable String defaultLanguage;
    /** The languages of the message's texts, in canonical order. */
    final List<String> languages = new ArrayList<>();
  }

  /** Reads the fallback texts of a message as a phone uses them. */
  static Fills fillsOf(Map<String, @Nullable Object> message) {
    Fills out = new Fills();
    Object given = message.get("placeholder_fallbacks");
    if (Js.isObject(given)) {
      for (Map.Entry<String, @Nullable Object> e : Js.entries(Js.object(given))) {
        if (!TextData.get().placeholders.contains(e.getKey()) || !Js.isObject(e.getValue())) continue;
        Map<String, String> byLanguage = new LinkedHashMap<>();
        for (Map.Entry<String, @Nullable Object> t : Js.entries(Js.object(e.getValue()))) {
          if (t.getValue() instanceof String) byLanguage.put(t.getKey(), (String) t.getValue());
        }
        out.fallbacks.put(e.getKey(), byLanguage);
      }
    }
    out.defaultLanguage = message.get("default_language") instanceof String ? (String) message.get("default_language") : null;
    if (Js.isObject(message.get("translations"))) {
      for (Map.Entry<String, @Nullable Object> e : Js.entries(Js.object(message.get("translations")))) {
        if (SigningRules.LANGUAGE.matcher(e.getKey()).matches()) out.languages.add(e.getKey());
      }
    }
    return out;
  }

  /**
   * The fallback text of each placeholder for a text in {@code language}: the one written for that language, else the
   * one written for the message's default language. A placeholder with neither isn't in the answer.
   */
  static Map<String, String> fallbacksFor(Fills fills, String language) {
    Map<String, String> out = new LinkedHashMap<>();
    for (String name : TextData.get().placeholders) {
      Map<String, String> texts = fills.fallbacks.get(name);
      if (texts == null) continue;
      String text = texts.get(language);
      if (text == null && fills.defaultLanguage != null) text = texts.get(fills.defaultLanguage);
      if (text != null) out.put(name, text);
    }
    return out;
  }

  /** Thrown inside a check to stop it once it has as many reasons as an answer carries. */
  private static final class Enough extends RuntimeException {
    private static final long serialVersionUID = 1L;

    Enough() {
      super(null, null, false, false);
    }
  }

  /** An image in use: its ID and where it is used. */
  private static final class Used {
    final String id;
    final String path;

    Used(String id, String path) {
      this.id = id;
      this.path = path;
    }
  }

  private static final class Check {
    final List<Reason> found = new ArrayList<>();
    private final SigningRules rules;
    private final int document;
    private final boolean enforce;
    private final List<String> linkHosts;
    private int texts;
    private int textCodePoints;
    private int shownCodePoints;
    private int actions;
    /** What a phone fills placeholders with when it has no value. */
    private Fills fills = new Fills();

    Check(SigningRules rules, int document, boolean enforce, List<String> linkHosts) {
      this.rules = rules;
      this.document = document;
      this.enforce = enforce;
      this.linkHosts = linkHosts;
    }

    private Reason.Where at(String path) {
      return new Reason.Where(document, path, null);
    }

    private Reason.Where at(String path, @Nullable String language) {
      return new Reason.Where(document, path, language);
    }

    /** Adds a reason. A document's check ends when it has as many as an answer carries. */
    private void add(Reason reason) {
      found.add(reason);
      if (found.size() >= Reason.MAX_REASONS) throw new Enough();
    }

    // TEXT

    /** Takes in what a phone fills placeholders with when it has no value: the fallback texts and their languages. */
    void filledBy(Map<String, @Nullable Object> message) {
      this.fills = fillsOf(message);
    }

    /**
     * A text as a phone shows it when placeholders have no value: once for every choice of its placeholders that have a
     * fallback text, with those replaced by it and the others left as they are. A text without a language (a value an
     * action hands the app) is filled in for every language of the message.
     */
    private List<String> shown(String value, @Nullable String language) {
      List<String> names = new ArrayList<>();
      for (String name : TextData.get().placeholders) {
        if (value.contains("{" + name + "}")) names.add(name);
      }
      List<String> out = new ArrayList<>();
      if (names.isEmpty()) return out;
      List<String> languages = new ArrayList<>();
      if (language != null) languages.add(language);
      else if (!fills.languages.isEmpty()) languages.addAll(fills.languages);
      else if (fills.defaultLanguage != null) languages.add(fills.defaultLanguage);
      for (String code : languages) {
        Map<String, String> fallbacks = fallbacksFor(fills, code);
        List<String[]> resolved = new ArrayList<>();
        for (String name : names) {
          String text = fallbacks.get(name);
          if (text != null) resolved.add(new String[] {name, text});
        }
        // Every choice but the empty one, counted up in binary with the first name as the lowest digit
        for (int mask = 1; mask < 1 << resolved.size(); mask++) {
          Map<String, String> chosen = new LinkedHashMap<>();
          for (int index = 0; index < resolved.size(); index++) {
            if ((mask & (1 << index)) != 0) chosen.put(resolved.get(index)[0], resolved.get(index)[1]);
          }
          String filled = TextRules.withFallbacks(value, chosen);
          if (!filled.equals(value) && !out.contains(filled)) out.add(filled);
        }
      }
      return out;
    }

    /**
     * Applies the text rules to one text. {@code found} holds what this text has been refused for already, so that the
     * same finding is reported once, however many of its filled-in forms hold it. Returns false when the text wasn't
     * looked at to the end.
     */
    private boolean read(String value, String path, @Nullable String language, boolean joins, Set<String> found, boolean filled) {
      Reason.Where where = at(path, language);
      TextRules.PreparedText prepared = TextRules.prepare(value);
      // (A filled-in form is as long as its fallback texts make it: those are bounded together, where they are made)
      if (!filled && prepared.foldedLength > TextData.get().maxTextCodePoints * MAX_FOLDED_GROWTH) {
        report(Reason.invalidDocument(at(path)), found, filled);
        return false;
      }
      // A text that hides the order it is read in isn't looked at any further: what the rules read is not what is shown
      if (prepared.direction.equals("refused")) {
        report(Reason.textDirection(where), found, filled);
        return false;
      }
      if (joins) {
        for (String name : TextRules.joinedPlaceholders(prepared.folded)) report(Reason.placeholderJoined(where, name), found, filled);
      }
      for (String words : TextRules.secretRequests(prepared, rules.requests, rules.words)) report(Reason.secretRequest(where, words), found, filled);
      for (String word : TextRules.blockedWords(prepared, rules.words)) report(Reason.blockedWord(where, word), found, filled);
      for (TextRules.ContactFinding item : TextRules.contactDetails(prepared, rules.contacts)) report(Reason.contactDetails(where, item.getKind(), item.getValue()), found, filled);
      return true;
    }

    private void report(Reason reason, Set<String> found, boolean filled) {
      String key = reason.getCode() + "\n" + (reason.getKind() == null ? "" : reason.getKind()) + "\n" + (reason.getValue() == null ? "" : reason.getValue());
      if (!found.add(key)) return;
      add(filled ? reason.asShown() : reason);
    }

    void text(String value, String path, @Nullable String language, boolean placeholders) {
      // What a text may cost is bounded before anything looks at it
      TextData data = TextData.get();
      texts++;
      int length = Js.codePoints(value);
      textCodePoints += length;
      if (texts > data.maxTexts || textCodePoints > data.maxDocumentTextCodePoints) {
        // The document as a whole holds more text than a signer looks at: that is its one reason, and its check ends
        found.add(Reason.invalidDocument(at(path)));
        throw new Enough();
      }
      if (length > data.maxTextCodePoints) {
        add(Reason.invalidDocument(at(path)));
        return;
      }
      if (!enforce) return;
      Reason.Where where = at(path, language);
      // What this text has been refused for: one text gives a reason once
      Set<String> seen = new java.util.HashSet<>();
      if (placeholders) {
        for (String name : TextRules.placeholdersIn(value)) {
          if (!rules.placeholders.contains(name)) report(Reason.placeholderNotAllowed(where, name), seen, false);
        }
      }
      // The text as it is written: a placeholder in it stands for whatever a phone may be given to put there
      if (!read(value, path, language, placeholders, seen, false) || !placeholders) return;
      // And as a phone shows it when it is given nothing: with the fallback texts in their places
      for (String filled : shown(value, language)) {
        shownCodePoints += Js.codePoints(filled);
        if (shownCodePoints > data.maxShownTextCodePoints) {
          // More than a signer reads: one reason, and the document's check ends
          found.add(Reason.invalidDocument(at(path)));
          throw new Enough();
        }
        read(filled, path, language, false, seen, true);
      }
    }

    private boolean languageAllowed(String code) {
      if (rules.languages == null) return true;
      String lower = Js.asciiLower(code);
      for (String item : rules.languages) {
        if (lower.equals(item) || lower.startsWith(item + "-")) return true;
      }
      return false;
    }

    /** {@code {language: {id: text}}} (translations) or {@code {name: {language: text}}} (placeholder fallbacks). */
    void textGroups(@Nullable Object value, String path, boolean languageFirst) {
      if (!Js.isObject(value)) {
        add(Reason.invalidDocument(at(path)));
        return;
      }
      for (Map.Entry<String, @Nullable Object> outer : Js.entries(Js.object(value))) {
        String groupPath = Documents.pointer(path, outer.getKey());
        if (!Js.isObject(outer.getValue()) || (languageFirst && !SigningRules.LANGUAGE.matcher(outer.getKey()).matches())) {
          add(Reason.invalidDocument(at(groupPath)));
          continue;
        }
        if (languageFirst && enforce && !languageAllowed(outer.getKey())) add(Reason.languageNotAllowed(at(groupPath, outer.getKey()), outer.getKey()));
        for (Map.Entry<String, @Nullable Object> inner : Js.entries(Js.object(outer.getValue()))) {
          String textPath = Documents.pointer(groupPath, inner.getKey());
          String language = languageFirst ? outer.getKey() : inner.getKey();
          if (!(inner.getValue() instanceof String) || !SigningRules.LANGUAGE.matcher(language).matches()) {
            add(Reason.invalidDocument(at(textPath)));
            continue;
          }
          // A fallback is shown as it is: it holds no placeholders of its own
          text((String) inner.getValue(), textPath, language, languageFirst);
        }
      }
    }

    // ADDRESSES

    private void placeholders(List<Addresses.Parameter> parameters, String path) {
      for (Addresses.Parameter parameter : parameters) {
        for (String name : TextRules.placeholdersIn(parameter.value)) {
          if (!rules.placeholders.contains(name)) add(Reason.placeholderNotAllowed(at(path), name));
        }
      }
    }

    /**
     * True for a host that Clikgate serves links on: one of Clikgate's own link domains, one the settings list under
     * {@code web.link_domains}, or one this request names.
     */
    private boolean linkHost(String host) {
      if (Addresses.isClikgateLinkHost(host)) return true;
      for (Addresses.DomainPattern pattern : rules.webLinkDomains) {
        if (Addresses.underDomain(host, pattern.host)) return true;
      }
      for (String item : linkHosts) {
        if (Addresses.underDomain(host, item)) return true;
      }
      return false;
    }

    /**
     * The host of an app link in its web form ({@code https://host/page}). A phone opens the page by its path and asks
     * nothing of the host, so the host only has to be one the organisation calls its own: one of {@code web.domains};
     * or one of its own link domains, for a page it listed under {@code app.paths}. Anything else on a domain that
     * Clikgate serves links on belongs in a Clikgate link button. Returns false after adding the reason.
     */
    private boolean appLinkHost(String host, List<String> segments, String path) {
      if (linkHost(host)) {
        boolean ownLinkDomain = false;
        for (Addresses.DomainPattern pattern : rules.webLinkDomains) ownLinkDomain |= Addresses.underDomain(host, pattern.host);
        if (ownLinkDomain && Addresses.pathParameters(segments, rules.appPaths) != null) return true;
        add(Reason.appLinkOnLinkDomain(at(path), host, "/" + String.join("/", segments)));
        return false;
      }
      if (!Addresses.domainAllowed(host, rules.webDomains)) {
        add(Reason.domainNotAllowed(at(path), host));
        return false;
      }
      return true;
    }

    /** The host of a web page must be one of the organisation's own. Returns false after adding the reason. */
    private boolean host(String host, String path) {
      if (linkHost(host)) {
        add(Reason.clikgateLinkRequired(at(path), host));
        return false;
      }
      if (!Addresses.domainAllowed(host, rules.webDomains)) {
        add(Reason.domainNotAllowed(at(path), host));
        return false;
      }
      return true;
    }

    void web(String address, String path) {
      Addresses.Read<Addresses.WebAddress> read = Addresses.readWebAddress(address);
      if (!read.ok()) {
        add(Reason.invalidWebAddress(at(path), address, read.problem));
        return;
      }
      Addresses.WebAddress web = read.value();
      if (!enforce || !host(web.host, path)) return;
      for (Addresses.Parameter parameter : web.parameters) {
        if (!TextData.get().utmParameters.contains(parameter.name) && !rules.webParameters.contains(parameter.name)) {
          add(Reason.webParameterNotAllowed(at(path), web.host, parameter.name));
        }
      }
      placeholders(web.parameters, path);
    }

    private void appPath(List<String> segments, List<Addresses.Parameter> parameters, String path) {
      if (!enforce) return;
      String written = "/" + String.join("/", segments);
      List<String> names = Addresses.pathParameters(segments, rules.appPaths);
      if (names == null) {
        if (rules.otherPaths.equals("refuse")) {
          add(Reason.pathNotAllowed(at(path), written));
          return;
        }
        // Not listed: allowed as a plain page, with nothing that looks like a phone or account number in it, counted
        // over the whole path so that a number can't be spread over its segments
        if (Addresses.digitCount(written) >= 7) add(Reason.pathNumberNotAllowed(at(path), written));
        for (Addresses.Parameter parameter : parameters) add(Reason.pathParameterNotAllowed(at(path), written, parameter.name));
        return;
      }
      if (!names.contains("*")) {
        for (Addresses.Parameter parameter : parameters) {
          if (!names.contains(parameter.name)) add(Reason.pathParameterNotAllowed(at(path), written, parameter.name));
        }
      }
      placeholders(parameters, path);
    }

    /**
     * A deep link: a page of the app, written as an app path, as an app link on the app's own scheme, or as an app link
     * in its web form ({@code https://host/page}). In all three the app is handed a path and its parameters, so those
     * follow the app path rules whichever way they are written.
     */
    void deepLink(String address, String path, List<Addresses.Parameter> extra) {
      Addresses.Read<Addresses.AppPath> read;
      // The host of an app link in its web form
      String linkHost = null;
      if (address.startsWith("/")) {
        read = Addresses.readAppPath(address);
      } else if (address.startsWith("https://")) {
        Addresses.Read<Addresses.WebAddress> web = Addresses.readWebAddress(address);
        if (!web.ok()) {
          add(Reason.invalidWebAddress(at(path), address, web.problem));
          return;
        }
        // A phone opens the page by the path and parameters of the address, and never asks anybody where the address
        // leads: so it must read as an app path, and it is checked as one
        Addresses.Read<Addresses.HttpsAppLink> link = Addresses.readHttpsAppLink(address);
        read = link.ok() ? Addresses.ok(link.value().app) : Addresses.<Addresses.AppPath>fail(String.valueOf(link.problem));
        linkHost = web.value().host;
      } else {
        String scheme = Addresses.schemeOf(address);
        if (scheme == null) {
          add(Reason.invalidAppAddress(at(path), address));
          return;
        }
        if (enforce && !rules.appSchemes.contains(scheme)) {
          add(Reason.schemeNotAllowed(at(path), scheme));
          return;
        }
        read = Addresses.readAppLink(address);
      }
      if (!read.ok()) {
        add(Reason.invalidAppAddress(at(path), address));
        return;
      }
      List<Addresses.Parameter> all = new ArrayList<>(read.value().parameters);
      for (Addresses.Parameter parameter : extra) {
        for (Addresses.Parameter p : all) {
          if (p.name.equals(parameter.name)) {
            add(Reason.invalidAppAddress(at(path), address));
            return;
          }
        }
        all.add(parameter);
      }
      if (linkHost != null && enforce && !appLinkHost(linkHost, read.value().segments, path)) return;
      appPath(read.value().segments, all, path);
    }

    // ACTIONS

    void action(@Nullable Object value, String path, @Nullable Map<String, @Nullable Object> links) {
      actions++;
      if (actions > TextData.get().maxActions) {
        // More actions than a signer looks at: one reason, and the document's check ends
        found.add(Reason.invalidDocument(at(path)));
        throw new Enough();
      }
      if (!Js.isObject(value)) {
        add(Reason.invalidAction(at(path)));
        return;
      }
      Map<String, @Nullable Object> action = Js.object(value);
      Object typeValue = action.get("type");
      if (!(typeValue instanceof String)) {
        add(Reason.invalidAction(at(path)));
        return;
      }
      String type = (String) typeValue;
      List<String> fields = ACTION_FIELDS.get(type);
      if (fields == null) {
        add(Reason.unknownAction(at(Documents.pointer(path, "type")), type));
        return;
      }
      for (String key : action.keySet()) {
        if (!fields.contains(key)) {
          add(Reason.invalidAction(at(path)));
          return;
        }
      }
      switch (type) {
        case "deep_link":
          {
            Object target = action.get("path");
            if (target instanceof String) deepLink((String) target, Documents.pointer(path, "path"), Collections.<Addresses.Parameter>emptyList());
            else add(Reason.invalidAction(at(Documents.pointer(path, "path"))));
            Object fallback = action.get("fallback");
            if (fallback != null) {
              String fallbackPath = Documents.pointer(path, "fallback");
              if (!Js.isObject(fallback) || Js.object(fallback).size() != 1) {
                add(Reason.invalidAction(at(fallbackPath)));
              } else if (Js.object(fallback).get("path") instanceof String) {
                deepLink((String) Js.object(fallback).get("path"), Documents.pointer(fallbackPath, "path"), Collections.<Addresses.Parameter>emptyList());
              } else if (Js.object(fallback).get("url") instanceof String) {
                web((String) Js.object(fallback).get("url"), Documents.pointer(fallbackPath, "url"));
              } else {
                add(Reason.invalidAction(at(fallbackPath)));
              }
            }
            break;
          }
        case "web":
          {
            Object address = action.get("url");
            if (address instanceof String) web((String) address, Documents.pointer(path, "url"));
            else add(Reason.invalidAction(at(Documents.pointer(path, "url"))));
            if (action.containsKey("open_in") && !"in_app".equals(action.get("open_in")) && !"browser".equals(action.get("open_in"))) {
              add(Reason.invalidAction(at(Documents.pointer(path, "open_in"))));
            }
            if (action.containsKey("add_utm") && !(action.get("add_utm") instanceof Boolean)) add(Reason.invalidAction(at(Documents.pointer(path, "add_utm"))));
            break;
          }
        case "clikgate_link":
          {
            Object id = action.get("link_id");
            if (!(id instanceof String) || !ID.matcher((String) id).matches()) add(Reason.invalidAction(at(Documents.pointer(path, "link_id"))));
            else if (links == null || !Js.isObject(links.get(id))) add(Reason.linkNotListed(at(Documents.pointer(path, "link_id")), (String) id));
            break;
          }
        case "message":
          {
            Object id = action.get("message_id");
            if (!(id instanceof String) || !ID.matcher((String) id).matches()) add(Reason.invalidAction(at(Documents.pointer(path, "message_id"))));
            break;
          }
        case "referral_invite":
          {
            Object program = action.get("program_id");
            if (program != null && (!(program instanceof String) || !ID.matcher((String) program).matches())) add(Reason.invalidAction(at(Documents.pointer(path, "program_id"))));
            break;
          }
        case "custom":
          custom(action, path);
          break;
        default:
          break;
      }
    }

    private void custom(Map<String, @Nullable Object> value, String path) {
      Object keyValue = value.get("key");
      if (!(keyValue instanceof String) || !Addresses.CUSTOM_ACTION_KEY.matcher((String) keyValue).matches()) {
        add(Reason.invalidAction(at(Documents.pointer(path, "key"))));
        return;
      }
      String key = (String) keyValue;
      Object values = value.get("values");
      if (values != null && !Js.isObject(values)) {
        add(Reason.invalidAction(at(Documents.pointer(path, "values"))));
        return;
      }
      Addresses.ActionPattern pattern = null;
      for (Addresses.ActionPattern item : rules.customActions) {
        if (item.key.equals(key)) {
          pattern = item;
          break;
        }
      }
      if (enforce && pattern == null) {
        add(Reason.customActionNotAllowed(at(Documents.pointer(path, "key")), key));
        return;
      }
      if (values == null) return;
      for (Map.Entry<String, @Nullable Object> entry : Js.entries(Js.object(values))) {
        String name = entry.getKey();
        Object item = entry.getValue();
        String valuePath = Documents.pointer(Documents.pointer(path, "values"), name);
        boolean scalar = item instanceof String || Js.isNumber(item) || item instanceof Boolean;
        if (!Addresses.CUSTOM_ACTION_KEY.matcher(name).matches() || !scalar || (item instanceof String && Js.codePoints((String) item) > MAX_VALUE_LENGTH)) {
          add(Reason.invalidAction(at(valuePath)));
          continue;
        }
        if (enforce && pattern != null && !pattern.values.contains("*") && !pattern.values.contains(name)) {
          add(Reason.customValueNotAllowed(at(valuePath), key, name));
          continue;
        }
        if (item instanceof String) value((String) item, valuePath);
      }
    }

    /** A text an action hands the app (a custom action's value, a Clikgate link's data): it follows the text rules. */
    private void value(String item, String path) {
      text(item, path, null, true);
    }

    private void translationKey(@Nullable Object item, String path) {
      if (!(item instanceof String) || !TRANSLATION_KEY.matcher((String) item).matches()) {
        add(Reason.invalidDocument(at(path)));
        return;
      }
      if (!enforce) return;
      String key = (String) item;
      // The app shows its own text for this key, which the signer never sees: only keys the organisation listed
      boolean listed = false;
      for (String entry : rules.translationKeys) {
        if (entry.endsWith("*") ? key.startsWith(entry.substring(0, entry.length() - 1)) : key.equals(entry)) listed = true;
      }
      if (!listed) add(Reason.translationKeyNotAllowed(at(path), key));
    }

    // THE REST OF THE MESSAGE

    /** Walks a part of the message: actions go to the action rules, any other text must not be an address. */
    void walk(@Nullable Object value, String path, @Nullable Map<String, @Nullable Object> links, @Nullable List<Used> assets) {
      if (value instanceof String) {
        if (ADDRESS_LIKE.matcher((String) value).find()) add(Reason.addressOutsideAction(at(path), (String) value));
        return;
      }
      if (Js.isArray(value)) {
        List<@Nullable Object> list = Js.array(value);
        for (int i = 0; i < list.size(); i++) walk(list.get(i), Documents.pointer(path, i), links, assets);
        return;
      }
      if (!Js.isObject(value)) return;
      for (Map.Entry<String, @Nullable Object> entry : Js.entries(Js.object(value))) {
        String itemPath = Documents.pointer(path, entry.getKey());
        String key = entry.getKey();
        if (key.equals("action") || key.equals("tap_action")) {
          if (entry.getValue() != null) action(entry.getValue(), itemPath, links);
          continue;
        }
        if (key.equals("translation_key")) {
          if (entry.getValue() != null) translationKey(entry.getValue(), itemPath);
          continue;
        }
        if (assets != null && (key.equals("asset_id") || key.equals("image")) && entry.getValue() instanceof String) assets.add(new Used((String) entry.getValue(), itemPath));
        walk(entry.getValue(), itemPath, links, assets);
      }
    }

    void assets(@Nullable Object value, boolean present, List<Used> used) {
      Map<String, @Nullable Object> listed = Js.isObject(value) ? Js.object(value) : null;
      if (present && listed == null) add(Reason.invalidDocument(at("/message/assets")));
      if (listed != null) {
        for (Map.Entry<String, @Nullable Object> entry : Js.entries(listed)) {
          String id = entry.getKey();
          String path = Documents.pointer("/message/assets", id);
          Object variants = Js.isObject(entry.getValue()) ? Js.object(entry.getValue()).get("variants") : null;
          if (!ID.matcher(id).matches() || !Js.isObject(variants) || Js.object(variants).isEmpty()) {
            add(Reason.invalidAsset(at(path), id));
            continue;
          }
          for (Map.Entry<String, @Nullable Object> v : Js.entries(Js.object(variants))) {
            boolean ok = false;
            if (Js.isObject(v.getValue())) {
              Map<String, @Nullable Object> variant = Js.object(v.getValue());
              Object sha = variant.get("sha256");
              ok = sha instanceof String && SHA256.matcher((String) sha).matches() && Js.isInteger(variant.get("bytes"), 1, MAX_ASSET_BYTES);
            }
            if (!ok) add(Reason.invalidAsset(at(Documents.pointer(Documents.pointer(path, "variants"), v.getKey())), id));
          }
        }
      }
      for (Used item : used) {
        if (listed == null || !ID.matcher(item.id).matches() || !Js.isObject(listed.get(item.id))) add(Reason.assetNotListed(at(item.path), item.id));
      }
    }

    @Nullable Map<String, @Nullable Object> links(@Nullable Object value, boolean present) {
      if (!present) return null;
      if (!Js.isObject(value)) {
        add(Reason.invalidDocument(at("/message/links")));
        return null;
      }
      for (Map.Entry<String, @Nullable Object> entry : Js.entries(Js.object(value))) {
        String id = entry.getKey();
        String path = Documents.pointer("/message/links", id);
        if (!ID.matcher(id).matches()
            || !Js.isObject(entry.getValue())
            || Js.object(entry.getValue()).size() != 2
            || !Js.object(entry.getValue()).containsKey("deep_link")
            || !Js.object(entry.getValue()).containsKey("web_url")) {
          add(Reason.invalidLink(at(path), id));
          continue;
        }
        Map<String, @Nullable Object> link = Js.object(entry.getValue());
        Object deep = link.get("deep_link");
        Object web = link.get("web_url");
        if (deep == null && web == null) {
          add(Reason.invalidLink(at(path), id));
          continue;
        }
        if (web != null) {
          if (web instanceof String) web((String) web, Documents.pointer(path, "web_url"));
          else add(Reason.invalidLink(at(Documents.pointer(path, "web_url")), id));
        }
        if (deep == null) continue;
        String deepPath = Documents.pointer(path, "deep_link");
        Object data = Js.isObject(deep) ? Js.object(deep).get("data") : null;
        if (!(Js.isObject(deep) && Js.object(deep).size() == 2 && Js.object(deep).get("path") instanceof String && Js.isObject(data))) {
          add(Reason.invalidLink(at(deepPath), id));
          continue;
        }
        // What the link hands the app besides the path counts as that path's parameters
        List<Addresses.Parameter> extra = new ArrayList<>();
        List<String[]> textsOf = new ArrayList<>();
        boolean fine = true;
        for (Map.Entry<String, @Nullable Object> d : Js.entries(Js.object(data))) {
          Object item = d.getValue();
          boolean scalar = item == null || Js.isNumber(item) || item instanceof Boolean || (item instanceof String && Js.codePoints((String) item) <= MAX_VALUE_LENGTH);
          if (!DATA_NAME.matcher(d.getKey()).matches() || !scalar) {
            fine = false;
          } else {
            extra.add(new Addresses.Parameter(d.getKey(), item instanceof String ? "" : Js.string(item)));
            if (item instanceof String) textsOf.add(new String[] {(String) item, Documents.pointer(Documents.pointer(deepPath, "data"), d.getKey())});
          }
        }
        if (!fine) {
          add(Reason.invalidLink(at(Documents.pointer(deepPath, "data")), id));
        } else {
          // What a Clikgate link opens in the app is a path of the app: never another link
          String page = (String) Js.object(deep).get("path");
          if (!page.startsWith("/")) add(Reason.invalidAppAddress(at(Documents.pointer(deepPath, "path")), page));
          else deepLink(page, Documents.pointer(deepPath, "path"), extra);
          // The texts among them are read by the app like a custom action's values
          for (String[] t : textsOf) value(t[0], t[1]);
        }
      }
      return Js.object(value);
    }
  }

  /**
   * Checks one message document. With {@code enforce} false (the {@code automatic} mode) only the structure is
   * checked: the layout version is known, addresses can be read, every image and every Clikgate link the message uses
   * is listed, and nothing is larger than a signer will look at. {@code linkDomains} are the organisation's Clikgate
   * link domains as the request names them; they can only add refusals. Returns the reasons found, in document order,
   * at most as many as an answer carries; an empty list means it may be signed.
   */
  public static List<Reason> check(Documents.MessageDocument document, SigningRules rules, int index, boolean enforce, @Nullable List<String> linkDomains) {
    List<String> hosts = new ArrayList<>();
    if (linkDomains != null) {
      for (String item : linkDomains) {
        if (item != null && Addresses.isHost(item)) hosts.add(item);
      }
    }
    Check check = new Check(rules, index, enforce, hosts);
    Map<String, @Nullable Object> message = document.getMessage();
    Object schema = message.get("schema_version");
    boolean known = false;
    for (Long version : TextData.get().schemaVersions) known |= Js.same(version, schema);
    if (!known) {
      List<Reason> out = new ArrayList<>();
      out.add(Reason.unsupportedSchemaVersion(Reason.Where.of(index, "/message/schema_version")));
      return out;
    }
    try {
      check.filledBy(message);
      Map<String, @Nullable Object> links = check.links(message.get("links"), message.containsKey("links"));
      List<Used> used = new ArrayList<>();
      for (Map.Entry<String, @Nullable Object> entry : Js.entries(message)) {
        String path = Documents.pointer("/message", entry.getKey());
        switch (entry.getKey()) {
          case "links":
          case "assets":
            continue;
          case "translations":
            check.textGroups(entry.getValue(), path, true);
            break;
          case "placeholder_fallbacks":
            check.textGroups(entry.getValue(), path, false);
            break;
          case "image_overrides":
            collectOverrides(entry.getValue(), path, used);
            break;
          default:
            check.walk(entry.getValue(), path, links, entry.getKey().equals("content") ? used : null);
            break;
        }
      }
      check.assets(message.get("assets"), message.containsKey("assets"), used);
    } catch (Enough e) {
      // as many reasons as an answer carries
    }
    return check.found;
  }

  /** {@code check(document, rules, index, enforce, null)}. */
  public static List<Reason> check(Documents.MessageDocument document, SigningRules rules, int index, boolean enforce) {
    return check(document, rules, index, enforce, null);
  }

  /** {@code {language: {block id: asset id}}}: every text at the leaves is an asset in use. */
  private static void collectOverrides(@Nullable Object value, String path, List<Used> used) {
    if (value instanceof String) {
      used.add(new Used((String) value, path));
    } else if (Js.isObject(value)) {
      for (Map.Entry<String, @Nullable Object> entry : Js.entries(Js.object(value))) collectOverrides(entry.getValue(), Documents.pointer(path, entry.getKey()), used);
    } else if (Js.isArray(value)) {
      List<@Nullable Object> list = Js.array(value);
      for (int i = 0; i < list.size(); i++) collectOverrides(list.get(i), Documents.pointer(path, i), used);
    }
  }
}
