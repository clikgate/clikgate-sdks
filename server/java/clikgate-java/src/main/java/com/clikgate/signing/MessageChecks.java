package com.clikgate.signing;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * The checks a message goes through before it is signed. The structural checks always run; the organisation's rules
 * run unless the mode is {@code automatic}.
 */
public final class MessageChecks {
  private static final Pattern ID = Documents.ID;
  private static final Pattern SHA256 = Pattern.compile("[0-9a-f]{64}");
  /** A text that starts like an address: {@code scheme://}, {@code //host}, or a scheme that needs no slashes. */
  private static final Pattern ADDRESS_LIKE =
      Pattern.compile("^([A-Za-z][A-Za-z0-9+.-]*://|//|(javascript|data|vbscript|file|blob|about|intent|tel|sms|smsto|mailto|geo|market):)", Pattern.CASE_INSENSITIVE);
  private static final Pattern DATA_NAME = Pattern.compile("[A-Za-z0-9._~-]{1,100}");
  /** The largest image variant a document may list, in bytes. */
  public static final long MAX_ASSET_BYTES = 10_485_760L;
  private static final int MAX_VALUE_LENGTH = 500;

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

  private static final class Check {
    final List<Reason> found = new ArrayList<>();
    private final SigningRules rules;
    private final int document;
    private final boolean enforce;

    Check(SigningRules rules, int document, boolean enforce) {
      this.rules = rules;
      this.document = document;
      this.enforce = enforce;
    }

    private Reason.Where at(String path) {
      return new Reason.Where(document, path, null);
    }

    private Reason.Where at(String path, @Nullable String language) {
      return new Reason.Where(document, path, language);
    }

    // TEXT

    void text(String value, String path, @Nullable String language, boolean placeholders) {
      if (!enforce) return;
      Reason.Where where = at(path, language);
      if (placeholders) {
        for (String name : TextRules.placeholdersIn(value)) {
          if (!rules.placeholders.contains(name)) found.add(Reason.placeholderNotAllowed(where, name));
        }
      }
      for (String words : TextRules.secretRequests(value, rules.requests, rules.words)) found.add(Reason.secretRequest(where, words));
      for (String word : TextRules.blockedWords(value, rules.words)) found.add(Reason.blockedWord(where, word));
      for (TextRules.ContactFinding item : TextRules.contactDetails(value, rules.contacts)) found.add(Reason.contactDetails(where, item.getKind(), item.getValue()));
    }

    private boolean languageAllowed(String code) {
      List<String> allowed = rules.languages;
      if (allowed == null) return true;
      String lower = code.toLowerCase(java.util.Locale.ROOT);
      for (String item : allowed) {
        if (lower.equals(item) || lower.startsWith(item + "-")) return true;
      }
      return false;
    }

    /** {@code {language: {id: text}}} (translations) or {@code {name: {language: text}}} (placeholder fallbacks). */
    void texts(@Nullable Object value, boolean present, String path, boolean languageFirst) {
      if (!present) return;
      if (!Js.isObject(value)) {
        found.add(Reason.invalidDocument(at(path)));
        return;
      }
      for (Map.Entry<String, @Nullable Object> outer : Js.entries(Js.object(value))) {
        String groupPath = Documents.pointer(path, outer.getKey());
        Object group = outer.getValue();
        if (!Js.isObject(group) || (languageFirst && !SigningRules.LANGUAGE.matcher(outer.getKey()).matches())) {
          found.add(Reason.invalidDocument(at(groupPath)));
          continue;
        }
        if (languageFirst && enforce && !languageAllowed(outer.getKey())) found.add(Reason.languageNotAllowed(at(groupPath, outer.getKey()), outer.getKey()));
        for (Map.Entry<String, @Nullable Object> inner : Js.entries(Js.object(group))) {
          String textPath = Documents.pointer(groupPath, inner.getKey());
          String language = languageFirst ? outer.getKey() : inner.getKey();
          if (!(inner.getValue() instanceof String) || !SigningRules.LANGUAGE.matcher(language).matches()) {
            found.add(Reason.invalidDocument(at(textPath)));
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
          if (!rules.placeholders.contains(name)) found.add(Reason.placeholderNotAllowed(at(path), name));
        }
      }
    }

    void web(String address, String path) {
      Addresses.Read<Addresses.WebAddress> read = Addresses.readWebAddress(address);
      if (!read.ok()) {
        found.add(Reason.invalidWebAddress(at(path), address, read.problem));
        return;
      }
      if (!enforce) return;
      Addresses.WebAddress web = read.value();
      if (!Addresses.domainAllowed(web.host, rules.webDomains)) {
        found.add(Reason.domainNotAllowed(at(path), web.host));
        return;
      }
      for (Addresses.Parameter parameter : web.parameters) {
        if (!TextData.get().utmParameters.contains(parameter.name) && !rules.webParameters.contains(parameter.name)) {
          found.add(Reason.webParameterNotAllowed(at(path), web.host, parameter.name));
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
          found.add(Reason.pathNotAllowed(at(path), written));
          return;
        }
        boolean number = false;
        for (String segment : segments) number |= Addresses.digitCount(segment) >= 7;
        if (number) found.add(Reason.pathNumberNotAllowed(at(path), written));
        for (Addresses.Parameter parameter : parameters) found.add(Reason.pathParameterNotAllowed(at(path), written, parameter.name));
        return;
      }
      if (!names.contains("*")) {
        for (Addresses.Parameter parameter : parameters) {
          if (!names.contains(parameter.name)) found.add(Reason.pathParameterNotAllowed(at(path), written, parameter.name));
        }
      }
      placeholders(parameters, path);
    }

    /** A deep link: an app path, an app link on the app's own scheme, or an https link on an allowed domain. */
    void deepLink(String address, String path, List<Addresses.Parameter> extra) {
      Addresses.Read<Addresses.AppPath> read;
      if (address.startsWith("/")) {
        read = Addresses.readAppPath(address);
      } else if (address.startsWith("https://")) {
        Addresses.Read<Addresses.WebAddress> web = Addresses.readWebAddress(address);
        if (!web.ok()) {
          found.add(Reason.invalidWebAddress(at(path), address, web.problem));
          return;
        }
        Addresses.WebAddress value = web.value();
        if (enforce && !Addresses.domainAllowed(value.host, rules.webDomains)) {
          found.add(Reason.domainNotAllowed(at(path), value.host));
          return;
        }
        // The phone hands the link to the app, so its path and parameters follow the app path rules too
        StringBuilder query = new StringBuilder();
        for (Addresses.Parameter item : value.parameters) {
          if (query.length() > 0) query.append('&');
          query.append(item.name).append('=').append(item.value);
        }
        if (value.fragment != null) {
          found.add(Reason.invalidAppAddress(at(path), address));
          return;
        }
        read = Addresses.readAppPath((value.path.isEmpty() ? "/" : value.path) + (query.length() == 0 ? "" : "?" + query));
      } else {
        String scheme = Addresses.schemeOf(address);
        if (scheme == null) {
          found.add(Reason.invalidAppAddress(at(path), address));
          return;
        }
        if (enforce && !rules.appSchemes.contains(scheme)) {
          found.add(Reason.schemeNotAllowed(at(path), scheme));
          return;
        }
        read = Addresses.readAppLink(address);
      }
      if (!read.ok()) {
        found.add(Reason.invalidAppAddress(at(path), address));
        return;
      }
      List<Addresses.Parameter> all = new ArrayList<>(read.value().parameters);
      for (Addresses.Parameter parameter : extra) {
        for (Addresses.Parameter item : all) {
          if (item.name.equals(parameter.name)) {
            found.add(Reason.invalidAppAddress(at(path), address));
            return;
          }
        }
        all.add(parameter);
      }
      appPath(read.value().segments, all, path);
    }

    // ACTIONS

    void action(@Nullable Object value, String path, @Nullable Map<String, @Nullable Object> links) {
      if (!Js.isObject(value)) {
        found.add(Reason.invalidAction(at(path)));
        return;
      }
      Map<String, @Nullable Object> action = Js.object(value);
      Object type = action.get("type");
      if (!(type instanceof String)) {
        found.add(Reason.invalidAction(at(path)));
        return;
      }
      List<String> fields = ACTION_FIELDS.get(type);
      if (fields == null) {
        found.add(Reason.unknownAction(at(Documents.pointer(path, "type")), (String) type));
        return;
      }
      for (String key : action.keySet()) {
        if (!fields.contains(key)) {
          found.add(Reason.invalidAction(at(path)));
          return;
        }
      }
      switch ((String) type) {
        case "deep_link":
          {
            Object target = action.get("path");
            if (!(target instanceof String)) found.add(Reason.invalidAction(at(Documents.pointer(path, "path"))));
            else deepLink((String) target, Documents.pointer(path, "path"), Collections.<Addresses.Parameter>emptyList());
            Object fallback = action.get("fallback");
            if (fallback != null) {
              String fallbackPath = Documents.pointer(path, "fallback");
              if (!Js.isObject(fallback) || Js.object(fallback).size() != 1) found.add(Reason.invalidAction(at(fallbackPath)));
              else if (Js.object(fallback).get("path") instanceof String) deepLink((String) Js.object(fallback).get("path"), Documents.pointer(fallbackPath, "path"), Collections.<Addresses.Parameter>emptyList());
              else if (Js.object(fallback).get("url") instanceof String) web((String) Js.object(fallback).get("url"), Documents.pointer(fallbackPath, "url"));
              else found.add(Reason.invalidAction(at(fallbackPath)));
            }
            break;
          }
        case "web":
          {
            Object url = action.get("url");
            if (!(url instanceof String)) found.add(Reason.invalidAction(at(Documents.pointer(path, "url"))));
            else web((String) url, Documents.pointer(path, "url"));
            if (action.containsKey("open_in") && !"in_app".equals(action.get("open_in")) && !"browser".equals(action.get("open_in"))) found.add(Reason.invalidAction(at(Documents.pointer(path, "open_in"))));
            if (action.containsKey("add_utm") && !Js.isBoolean(action.get("add_utm"))) found.add(Reason.invalidAction(at(Documents.pointer(path, "add_utm"))));
            break;
          }
        case "clikgate_link":
          {
            Object id = action.get("link_id");
            if (!(id instanceof String) || !ID.matcher((String) id).matches()) found.add(Reason.invalidAction(at(Documents.pointer(path, "link_id"))));
            else if (links == null || !Js.isObject(links.get(id))) found.add(Reason.linkNotListed(at(Documents.pointer(path, "link_id")), (String) id));
            break;
          }
        case "message":
          {
            Object id = action.get("message_id");
            if (!(id instanceof String) || !ID.matcher((String) id).matches()) found.add(Reason.invalidAction(at(Documents.pointer(path, "message_id"))));
            break;
          }
        case "referral_invite":
          {
            Object program = action.get("program_id");
            if (program != null && (!(program instanceof String) || !ID.matcher((String) program).matches())) found.add(Reason.invalidAction(at(Documents.pointer(path, "program_id"))));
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
      Object key = value.get("key");
      if (!(key instanceof String) || !Addresses.CUSTOM_ACTION_KEY.matcher((String) key).matches()) {
        found.add(Reason.invalidAction(at(Documents.pointer(path, "key"))));
        return;
      }
      Object values = value.get("values");
      if (values != null && !Js.isObject(values)) {
        found.add(Reason.invalidAction(at(Documents.pointer(path, "values"))));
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
        found.add(Reason.customActionNotAllowed(at(Documents.pointer(path, "key")), (String) key));
        return;
      }
      if (values == null) return;
      for (Map.Entry<String, @Nullable Object> entry : Js.entries(Js.object(values))) {
        String name = entry.getKey();
        Object item = entry.getValue();
        String valuePath = Documents.pointer(Documents.pointer(path, "values"), name);
        boolean scalar = item instanceof String || item instanceof Number || item instanceof Boolean;
        if (!Addresses.CUSTOM_ACTION_KEY.matcher(name).matches() || !scalar || (item instanceof String && ((String) item).length() > MAX_VALUE_LENGTH)) {
          found.add(Reason.invalidAction(at(valuePath)));
          continue;
        }
        if (enforce && pattern != null && !pattern.values.contains("*") && !pattern.values.contains(name)) {
          found.add(Reason.customValueNotAllowed(at(valuePath), (String) key, name));
          continue;
        }
        if (item instanceof String) text((String) item, valuePath, null, true);
      }
    }

    // THE REST OF THE MESSAGE

    /** Walks a part of the message: actions go to the action rules, any other text must not be an address. */
    void walk(@Nullable Object value, String path, @Nullable Map<String, @Nullable Object> links, @Nullable Set<String> assets) {
      if (value instanceof String) {
        if (ADDRESS_LIKE.matcher((String) value).find()) found.add(Reason.addressOutsideAction(at(path), (String) value));
        return;
      }
      if (Js.isArray(value)) {
        List<@Nullable Object> list = Js.array(value);
        for (int i = 0; i < list.size(); i++) walk(list.get(i), Documents.pointer(path, i), links, assets);
        return;
      }
      if (!Js.isObject(value)) return;
      for (Map.Entry<String, @Nullable Object> entry : Js.entries(Js.object(value))) {
        String key = entry.getKey();
        Object item = entry.getValue();
        String itemPath = Documents.pointer(path, key);
        if (key.equals("action") || key.equals("tap_action")) {
          if (item != null) action(item, itemPath, links);
          continue;
        }
        if (assets != null && (key.equals("asset_id") || key.equals("image")) && item instanceof String) assets.add(item + "\n" + itemPath);
        walk(item, itemPath, links, assets);
      }
    }

    void assets(@Nullable Object value, boolean present, Set<String> used) {
      Map<String, @Nullable Object> listed = Js.isObject(value) ? Js.object(value) : null;
      if (present && listed == null) found.add(Reason.invalidDocument(at("/message/assets")));
      if (listed != null) {
        for (Map.Entry<String, @Nullable Object> entry : Js.entries(listed)) {
          String id = entry.getKey();
          Object asset = entry.getValue();
          String path = Documents.pointer("/message/assets", id);
          Object variants = Js.isObject(asset) ? Js.object(asset).get("variants") : null;
          if (!ID.matcher(id).matches() || !Js.isObject(variants) || Js.object(variants).isEmpty()) {
            found.add(Reason.invalidAsset(at(path), id));
            continue;
          }
          for (Map.Entry<String, @Nullable Object> v : Js.entries(Js.object(variants))) {
            Object variant = v.getValue();
            boolean ok = false;
            if (Js.isObject(variant)) {
              Map<String, @Nullable Object> one = Js.object(variant);
              Object sha = one.get("sha256");
              Object bytes = one.get("bytes");
              ok = sha instanceof String && SHA256.matcher((String) sha).matches() && Js.isInteger(bytes, 1, MAX_ASSET_BYTES);
            }
            if (!ok) found.add(Reason.invalidAsset(at(Documents.pointer(Documents.pointer(path, "variants"), v.getKey())), id));
          }
        }
      }
      for (String entry : used) {
        int split = entry.indexOf('\n');
        String id = entry.substring(0, split);
        String path = entry.substring(split + 1);
        if (listed == null || !Js.isObject(listed.get(id))) found.add(Reason.assetNotListed(at(path), id));
      }
    }

    @Nullable Map<String, @Nullable Object> links(@Nullable Object value, boolean present) {
      if (!present) return null;
      if (!Js.isObject(value)) {
        found.add(Reason.invalidDocument(at("/message/links")));
        return null;
      }
      for (Map.Entry<String, @Nullable Object> entry : Js.entries(Js.object(value))) {
        String id = entry.getKey();
        Object item = entry.getValue();
        String path = Documents.pointer("/message/links", id);
        if (!ID.matcher(id).matches() || !Js.isObject(item) || Js.object(item).size() != 2 || !Js.object(item).containsKey("deep_link") || !Js.object(item).containsKey("web_url")) {
          found.add(Reason.invalidLink(at(path), id));
          continue;
        }
        Map<String, @Nullable Object> link = Js.object(item);
        Object deep = link.get("deep_link");
        Object web = link.get("web_url");
        if (deep == null && web == null) {
          found.add(Reason.invalidLink(at(path), id));
          continue;
        }
        if (web != null) {
          if (!(web instanceof String)) found.add(Reason.invalidLink(at(Documents.pointer(path, "web_url")), id));
          else web((String) web, Documents.pointer(path, "web_url"));
        }
        if (deep != null) {
          String deepPath = Documents.pointer(path, "deep_link");
          Object data = Js.isObject(deep) ? Js.object(deep).get("data") : null;
          boolean shape = Js.isObject(deep) && Js.object(deep).size() == 2 && Js.object(deep).get("path") instanceof String && Js.isObject(data);
          if (!shape) {
            found.add(Reason.invalidLink(at(deepPath), id));
            continue;
          }
          // What the link hands the app besides the path counts as that path's parameters
          List<Addresses.Parameter> extra = new ArrayList<>();
          boolean fine = true;
          for (Map.Entry<String, @Nullable Object> d : Js.entries(Js.object(data))) {
            Object v = d.getValue();
            boolean scalar = v == null || v instanceof Number || v instanceof Boolean || (v instanceof String && ((String) v).length() <= MAX_VALUE_LENGTH);
            if (!DATA_NAME.matcher(d.getKey()).matches() || !scalar) fine = false;
            else extra.add(new Addresses.Parameter(d.getKey(), v instanceof String ? "" : Js.string(v)));
          }
          if (!fine) found.add(Reason.invalidLink(at(Documents.pointer(deepPath, "data")), id));
          else deepLink((String) Js.object(deep).get("path"), Documents.pointer(deepPath, "path"), extra);
        }
      }
      return Js.object(value);
    }
  }

  /**
   * Checks one message document. With {@code enforce} false (the {@code automatic} mode) only the structure is
   * checked. Returns every reason found, in document order; an empty list means the document may be signed.
   */
  public static List<Reason> check(Documents.MessageDocument document, SigningRules rules, int index, boolean enforce) {
    Check check = new Check(rules, index, enforce);
    Map<String, @Nullable Object> message = document.getMessage();
    Object schema = message.get("schema_version");
    boolean known = false;
    for (Long version : TextData.get().schemaVersions) known |= Js.same(version, schema);
    if (!known) return Collections.singletonList(Reason.unsupportedSchemaVersion(Reason.Where.of(index, "/message/schema_version")));
    Map<String, @Nullable Object> links = check.links(message.get("links"), message.containsKey("links"));
    Set<String> used = new LinkedHashSet<>();
    for (Map.Entry<String, @Nullable Object> entry : Js.entries(message)) {
      String key = entry.getKey();
      String path = Documents.pointer("/message", key);
      if (key.equals("links") || key.equals("assets")) continue;
      if (key.equals("translations")) check.texts(entry.getValue(), true, path, true);
      else if (key.equals("placeholder_fallbacks")) check.texts(entry.getValue(), true, path, false);
      else check.walk(entry.getValue(), path, links, key.equals("content") || key.equals("image_overrides") ? used : null);
    }
    if (Js.isObject(message.get("image_overrides"))) collectOverrides(message.get("image_overrides"), "/message/image_overrides", used);
    check.assets(message.get("assets"), message.containsKey("assets"), used);
    return check.found;
  }

  private static void collectOverrides(@Nullable Object value, String path, Set<String> used) {
    if (value instanceof String) used.add(value + "\n" + path);
    else if (Js.isObject(value)) {
      for (Map.Entry<String, @Nullable Object> entry : Js.entries(Js.object(value))) collectOverrides(entry.getValue(), Documents.pointer(path, entry.getKey()), used);
    }
  }
}
