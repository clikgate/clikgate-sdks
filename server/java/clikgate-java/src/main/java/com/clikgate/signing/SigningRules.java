package com.clikgate.signing;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * The settings file, {@code clikgate-signing.yaml}: a small, strict subset of YAML read by this parser and no other,
 * then checked against the one schema. A policy file has to mean the same thing to every SDK and to the standalone
 * service, so nothing here is left to a YAML library and nothing is guessed: an unknown setting or a construct outside
 * the subset stops the load, with the line.
 *
 * <p>Make the settings with {@link #parse(String)} (the file's text), {@link #fromMap(Map)} (the same shape in code)
 * or {@link #builtIn()}.
 */
public final class SigningRules {
  /** {@code rules}, {@code approval} or {@code automatic}. */
  final String mode;
  final @Nullable String organization;
  final List<Addresses.DomainPattern> webDomains;
  final List<String> webParameters;
  final List<String> appSchemes;
  final List<Addresses.PathPattern> appPaths;
  final String otherPaths;
  final List<Addresses.ActionPattern> customActions;
  final TextRules.SecretRequestRules requests;
  final TextRules.WordList words;
  final TextRules.ContactAllowances contacts;
  final List<String> placeholders;
  final @Nullable List<String> languages;
  final @Nullable List<String> emailDomains;
  final @Nullable List<String> roles;
  final boolean approvalTestMessages;
  final int approvalTimeoutHours;
  final @Nullable String webhookUrl;
  final @Nullable String webhookSecretEnv;
  final @Nullable String linksBaseUrl;
  final @Nullable String linksSlackWebhookEnv;
  final @Nullable String linksNotifyWebhook;
  final int requestsPerHour;
  final @Nullable Map<SigningKeyRole, List<String>> keys;
  final List<SigningPublicKey> publicKeys;
  final String source;
  // For a summary of the settings (the vectors compare it)
  private final Map<String, @Nullable Object> summary;

  /** A problem in the settings: what is wrong and on which line (0 when the settings came from code). */
  public static final class RulesException extends RuntimeException {
    private static final long serialVersionUID = 1L;
    private final int line;

    RulesException(String message, int line) {
      super(line > 0 ? "signing settings, line " + line + ": " + message : "signing settings: " + message);
      this.line = line;
    }

    RulesException(String message) {
      this(message, 0);
    }

    public int getLine() {
      return line;
    }
  }

  // THE YAML SUBSET

  private static final class Node {
    final String kind; // scalar, list, map
    final @Nullable String value;
    final List<Node> items;
    final Map<String, Node> entries;
    final int line;

    private Node(String kind, @Nullable String value, List<Node> items, Map<String, Node> entries, int line) {
      this.kind = kind;
      this.value = value;
      this.items = items;
      this.entries = entries;
      this.line = line;
    }

    static Node scalar(String value, int line) {
      return new Node("scalar", value, Collections.<Node>emptyList(), Collections.<String, Node>emptyMap(), line);
    }

    static Node list(List<Node> items, int line) {
      return new Node("list", null, items, Collections.<String, Node>emptyMap(), line);
    }

    static Node map(Map<String, Node> entries, int line) {
      return new Node("map", null, Collections.<Node>emptyList(), entries, line);
    }
  }

  private static final class Line {
    final int indent;
    final String text;
    final int number;

    Line(int indent, String text, int number) {
      this.indent = indent;
      this.text = text;
      this.number = number;
    }
  }

  private static final Pattern BEFORE_QUOTE = Pattern.compile("[:,\\[-]$");

  private static String trimEnd(String text) {
    int end = text.length();
    while (end > 0 && isJsSpace(text.charAt(end - 1))) end--;
    return text.substring(0, end);
  }

  private static boolean isJsSpace(char c) {
    return TextRules.jsTrim(String.valueOf(c)).isEmpty();
  }

  private static String withoutComment(String text, int number) {
    char quote = 0;
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (quote == '"') {
        if (c == '\\') i++;
        else if (c == '"') quote = 0;
      } else if (quote == '\'') {
        if (c == '\'') {
          if (i + 1 < text.length() && text.charAt(i + 1) == '\'') i++;
          else quote = 0;
        }
      } else if (c == '"' || c == '\'') {
        String before = trimEnd(text.substring(0, i));
        if (before.isEmpty() || BEFORE_QUOTE.matcher(before).find()) quote = c;
      } else if (c == '#' && (i == 0 || text.charAt(i - 1) == ' ')) {
        return text.substring(0, i);
      }
    }
    if (quote != 0) throw new RulesException("a quoted value has no closing quote", number);
    return text;
  }

  private static List<Line> lines(String source) {
    List<Line> out = new ArrayList<>();
    String text = source.startsWith("\ufeff") ? source.substring(1) : source;
    String[] raw = text.split("\n", -1);
    for (int i = 0; i < raw.length; i++) {
      int number = i + 1;
      String whole = raw[i].endsWith("\r") ? raw[i].substring(0, raw[i].length() - 1) : raw[i];
      int indent = 0;
      while (indent < whole.length() && isJsSpace(whole.charAt(indent))) indent++;
      if (whole.substring(0, indent).indexOf('\t') >= 0) throw new RulesException("indent with spaces, not tabs", number);
      String content = trimEnd(withoutComment(whole.substring(indent), number));
      if (content.isEmpty()) continue;
      if (content.equals("---")) {
        if (!out.isEmpty()) throw new RulesException("only one document per file", number);
        continue;
      }
      if (content.equals("...")) throw new RulesException("only one document per file", number);
      out.add(new Line(indent, content, number));
    }
    return out;
  }

  private static boolean isHexDigits(String text) {
    if (text.length() != 4) return false;
    for (int i = 0; i < 4; i++) {
      char c = text.charAt(i);
      if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'))) return false;
    }
    return true;
  }

  private static String quoted(String text, int number) {
    if (text.startsWith("'")) {
      int end = text.length() - 1;
      String body = end >= 1 ? text.substring(1, end) : "";
      if (text.charAt(end) != '\'' || end == 0 || body.replace("''", "").contains("'")) {
        throw new RulesException("a quoted value must end with its quote and nothing after it", number);
      }
      return body.replace("''", "'");
    }
    StringBuilder out = new StringBuilder();
    int i = 1;
    for (; i < text.length(); i++) {
      char c = text.charAt(i);
      if (c == '"') break;
      if (c != '\\') {
        out.append(c);
        continue;
      }
      char next = i + 1 < text.length() ? text.charAt(i + 1) : 0;
      if (next == '"' || next == '\\' || next == '/') out.append(next);
      else if (next == 'n') out.append('\n');
      else if (next == 't') out.append('\t');
      else if (next == 'u' && i + 6 <= text.length() && isHexDigits(text.substring(i + 2, i + 6))) {
        out.append((char) Integer.parseInt(text.substring(i + 2, i + 6), 16));
        i += 4;
      } else throw new RulesException("in double quotes use only \\\" \\\\ \\/ \\n \\t and \\uXXXX", number);
      i++;
    }
    if (i != text.length() - 1) throw new RulesException("a quoted value must end with its quote and nothing after it", number);
    return out.toString();
  }

  private static final Pattern INDICATOR = Pattern.compile("^[-?:]( |$)");
  private static final Pattern COLON_SPACE = Pattern.compile(": |:$");
  private static final Pattern FLOW_CHARACTERS = Pattern.compile("[\\[\\]{},]");

  private static Node scalar(String text, int number, boolean inFlow) {
    char first = text.charAt(0);
    if (first == '"' || first == '\'') return Node.scalar(quoted(text, number), number);
    if (first == '&' || first == '*' || first == '!') {
      throw new RulesException("anchors, aliases and tags aren't supported; put quotes around a value that starts with " + first, number);
    }
    if (first == '|' || first == '>') throw new RulesException("text over several lines isn't supported; write the value on one line", number);
    if (first == '{') throw new RulesException("mappings in braces aren't supported; use indented lines (or quotes, for a value that starts with {)", number);
    if ("[]},#%@`".indexOf(first) >= 0 || INDICATOR.matcher(text).find()) throw new RulesException("put quotes around a value that starts with " + first, number);
    if (COLON_SPACE.matcher(text).find()) throw new RulesException("put quotes around a value that has a colon followed by a space", number);
    if (inFlow && FLOW_CHARACTERS.matcher(text).find()) throw new RulesException("put quotes around a list value that has a comma or a bracket in it", number);
    return Node.scalar(text, number);
  }

  private static Node flowList(String text, int number) {
    if (!text.endsWith("]")) throw new RulesException("a list in brackets must close on the same line", number);
    String inner = TextRules.jsTrim(text.substring(1, text.length() - 1));
    List<Node> items = new ArrayList<>();
    if (inner.isEmpty()) return Node.list(items, number);
    int at = 0;
    while (at <= inner.length()) {
      while (at < inner.length() && inner.charAt(at) == ' ') at++;
      int end = at;
      char first = at < inner.length() ? inner.charAt(at) : 0;
      if (first == '"' || first == '\'') {
        end++;
        for (; end < inner.length(); end++) {
          if (first == '"' && inner.charAt(end) == '\\') end++;
          else if (end < inner.length() && inner.charAt(end) == first) {
            if (first == '\'' && end + 1 < inner.length() && inner.charAt(end + 1) == '\'') end++;
            else break;
          }
        }
        end++;
        int after = -1;
        for (int k = Math.min(end, inner.length()); k < inner.length(); k++) {
          if (inner.charAt(k) != ' ') {
            after = k - end;
            break;
          }
        }
        if (after >= 0 && inner.charAt(end + after) != ',') throw new RulesException("a quoted value must end with its quote and nothing after it", number);
        items.add(scalar(inner.substring(at, Math.min(end, inner.length())), number, true));
        end = after < 0 ? inner.length() : end + after;
      } else {
        end = inner.indexOf(',', at);
        if (end < 0) end = inner.length();
        String item = TextRules.jsTrim(inner.substring(at, end));
        if (item.isEmpty()) throw new RulesException("a list has an empty value", number);
        items.add(scalar(item, number, true));
      }
      if (end >= inner.length()) break;
      at = end + 1;
      if (TextRules.jsTrim(inner.substring(at)).isEmpty()) throw new RulesException("a list has an empty value", number);
    }
    return Node.list(items, number);
  }

  private static final Pattern KEY = Pattern.compile("([A-Za-z_][A-Za-z0-9_]*):(?: ([^\\n\\r\u2028\u2029]*))?");

  private static final class YamlParser {
    private final List<Line> all;
    private int at;

    YamlParser(List<Line> all) {
      this.all = all;
    }

    Node document() {
      if (all.isEmpty()) return Node.map(new LinkedHashMap<String, Node>(), 0);
      Line first = all.get(0);
      if (first.indent != 0) throw new RulesException("the first setting can't be indented", first.number);
      Node node = block(0);
      if (at < all.size()) throw new RulesException("this line is indented less than the lines above it allow", all.get(at).number);
      return node;
    }

    private static boolean isItem(Line line) {
      return line.text.equals("-") || line.text.startsWith("- ");
    }

    private Node block(int indent) {
      return isItem(all.get(at)) ? list(indent) : map(indent);
    }

    private Node list(int indent) {
      List<Node> items = new ArrayList<>();
      int start = all.get(at).number;
      while (at < all.size()) {
        Line line = all.get(at);
        if (line.indent < indent) break;
        if (line.indent > indent) throw new RulesException("this line is indented more than the list it is in", line.number);
        if (!isItem(line)) break;
        String value = TextRules.jsTrim(line.text.substring(1));
        if (value.isEmpty()) throw new RulesException("a list has an empty value", line.number);
        if (KEY.matcher(value).matches() || value.startsWith("- ") || value.startsWith("[")) throw new RulesException("lists hold plain values, one per line", line.number);
        items.add(scalar(value, line.number, false));
        at++;
      }
      return Node.list(items, start);
    }

    private Node map(int indent) {
      Map<String, Node> entries = new LinkedHashMap<>();
      int start = all.get(at).number;
      while (at < all.size()) {
        Line line = all.get(at);
        if (line.indent < indent) break;
        if (line.indent > indent) throw new RulesException("this line is indented more than the lines above it", line.number);
        Matcher match = KEY.matcher(line.text);
        if (!match.matches()) {
          if (isItem(line)) throw new RulesException("a list item where a setting was expected", line.number);
          throw new RulesException("expected \"name: value\"", line.number);
        }
        String key = match.group(1);
        if (entries.containsKey(key)) throw new RulesException("\"" + key + "\" is set twice", line.number);
        String value = TextRules.jsTrim(match.group(2) == null ? "" : match.group(2));
        at++;
        if (!value.isEmpty()) {
          entries.put(key, value.startsWith("[") ? flowList(value, line.number) : scalar(value, line.number, false));
          continue;
        }
        Line next = at < all.size() ? all.get(at) : null;
        if (next != null && next.indent > indent) entries.put(key, block(next.indent));
        else if (next != null && next.indent == indent && isItem(next)) entries.put(key, list(indent));
        else throw new RulesException("\"" + key + "\" has no value", line.number);
      }
      return Node.map(entries, start);
    }
  }

  /** Turns settings given in code (maps, lists, text, whole numbers, booleans) into the tree the file parser makes. */
  private static Node fromObject(@Nullable Object value, String path) {
    if (value instanceof String) return Node.scalar((String) value, 0);
    if (value instanceof Boolean) return Node.scalar(value.toString(), 0);
    if (value instanceof Number && Js.isInteger(value) && Math.abs(Js.number(value)) <= CanonicalJson.MAX_INTEGER) return Node.scalar(String.valueOf(Js.whole(value)), 0);
    if (value instanceof List) {
      List<Node> items = new ArrayList<>();
      List<?> list = (List<?>) value;
      for (int i = 0; i < list.size(); i++) items.add(fromObject(list.get(i), path + "[" + i + "]"));
      return Node.list(items, 0);
    }
    if (value instanceof Map) {
      Map<String, Node> entries = new LinkedHashMap<>();
      for (Map.Entry<?, ?> e : ((Map<?, ?>) value).entrySet()) {
        String key = String.valueOf(e.getKey());
        if (e.getValue() != null) entries.put(key, fromObject(e.getValue(), path.isEmpty() ? key : path + "." + key));
      }
      return Node.map(entries, 0);
    }
    throw new RulesException("\"" + path + "\" must be text, a whole number, true or false, a list or an object");
  }

  // THE SCHEMA

  private static final Pattern VAULT_REFERENCE = Pattern.compile("(gcp-kms|aws-kms|azure-kv)://\\S+");
  private static final List<String> UNSAFE_SCHEMES =
      Arrays.asList("http", "https", "javascript", "data", "file", "vbscript", "about", "blob", "content", "intent", "tel", "sms", "smsto", "mailto", "geo", "market", "itms", "itms-apps", "ws", "wss", "ftp");
  static final Pattern LANGUAGE = Pattern.compile("[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*");
  private static final Pattern PARAMETER = Pattern.compile("[A-Za-z0-9._~-]{1,100}");
  private static final Pattern ENV_NAME = Pattern.compile("[A-Z][A-Z0-9_]{0,99}");
  private static final Pattern ORGANIZATION = Pattern.compile("[A-Za-z0-9_-]{1,64}");
  private static final Pattern APP_SCHEME = Pattern.compile("[a-z][a-z0-9+.-]{0,31}");
  private static final Pattern ROLE = Pattern.compile("[a-z][a-z0-9_]{0,39}");
  private static final Pattern WHOLE = Pattern.compile("0|[1-9][0-9]{0,8}");

  private interface Each<T> {
    T read(String value, int line, String name);
  }

  private static final class Found {
    final String value;
    final int line;

    Found(String value, int line) {
      this.value = value;
      this.line = line;
    }
  }

  private static final class Reader {
    private final Node node;
    private final String where;

    private Reader(Node node, String where) {
      this.node = node;
      this.where = where;
    }

    private String name(String key) {
      return where.isEmpty() ? key : where + "." + key;
    }

    static Reader map(Node node, String where, List<String> known) {
      if (!node.kind.equals("map")) throw new RulesException("\"" + where + "\" must be a group of settings", node.line);
      for (Map.Entry<String, Node> e : node.entries.entrySet()) {
        String key = e.getKey();
        if (!known.contains(key)) {
          String near = null;
          String plain = key.replaceAll("[_-]", "").toLowerCase(Locale.ROOT);
          for (String item : known) {
            if (item.replace("_", "").equals(plain)) {
              near = item;
              break;
            }
          }
          int line = e.getValue().line != 0 ? e.getValue().line : node.line;
          throw new RulesException("unknown setting \"" + (where.isEmpty() ? key : where + "." + key) + "\"" + (near == null ? "" : " (did you mean \"" + near + "\"?)"), line);
        }
      }
      return new Reader(node, where);
    }

    @Nullable Node get(String key) {
      return node.kind.equals("map") ? node.entries.get(key) : null;
    }

    @Nullable Found text(String key) {
      Node found = get(key);
      if (found == null) return null;
      if (!found.kind.equals("scalar")) throw new RulesException("\"" + name(key) + "\" must be a single value", found.line);
      return new Found(found.value == null ? "" : found.value, found.line);
    }

    String oneOf(String key, List<String> values, String fallback) {
      Found found = text(key);
      if (found == null) return fallback;
      if (!values.contains(found.value)) throw new RulesException("\"" + name(key) + "\" must be one of: " + String.join(", ", values), found.line);
      return found.value;
    }

    boolean flag(String key, boolean fallback) {
      Found found = text(key);
      if (found == null) return fallback;
      if (!found.value.equals("true") && !found.value.equals("false")) throw new RulesException("\"" + name(key) + "\" must be true or false", found.line);
      return found.value.equals("true");
    }

    int whole(String key, int low, int high, int fallback) {
      Found found = text(key);
      if (found == null) return fallback;
      long value = WHOLE.matcher(found.value).matches() ? Long.parseLong(found.value) : -1;
      if (!(value >= low && value <= high)) throw new RulesException("\"" + name(key) + "\" must be a whole number from " + low + " to " + high, found.line);
      return (int) value;
    }

    <T> @Nullable List<T> list(String key, Each<T> each) {
      Node found = get(key);
      if (found == null) return null;
      List<Node> items;
      if (found.kind.equals("list")) items = found.items;
      else if (found.kind.equals("scalar")) items = Collections.singletonList(found);
      else throw new RulesException("\"" + name(key) + "\" must be a list", found.line);
      List<T> out = new ArrayList<>();
      for (Node item : items) {
        if (!item.kind.equals("scalar")) throw new RulesException("\"" + name(key) + "\" must be a list of plain values", item.line);
        out.add(each.read(item.value == null ? "" : item.value, item.line, name(key)));
      }
      return out;
    }

    @Nullable Reader group(String key, List<String> known) {
      Node found = get(key);
      return found == null ? null : Reader.map(found, name(key), known);
    }
  }

  private static String words(String value, int line, String name) {
    if (TextRules.jsTrim(value).isEmpty() || value.length() > 200) throw new RulesException("\"" + name + "\" entries are 1 to 200 characters", line);
    return value;
  }

  private static String httpsUrl(String value, int line, String name) {
    URI uri;
    try {
      uri = new URI(value);
    } catch (URISyntaxException e) {
      throw new RulesException("\"" + name + "\" must be an https address", line);
    }
    if (uri.getScheme() == null || (uri.getHost() == null && uri.getRawAuthority() == null)) throw new RulesException("\"" + name + "\" must be an https address", line);
    if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getRawUserInfo() != null) throw new RulesException("\"" + name + "\" must be an https address without a user name", line);
    return value;
  }

  private static <T> List<T> or(@Nullable List<T> value, List<T> fallback) {
    return value == null ? fallback : value;
  }

  private static Found required(Reader group, String key, String where) {
    Found found = group.text(key);
    if (found == null) throw new RulesException("\"" + where + "." + key + "\" is needed");
    return found;
  }

  private static String envName(Found found, String name) {
    if (!ENV_NAME.matcher(found.value).matches()) throw new RulesException("\"" + name + "\" must be the name of an environment variable (the secret itself never goes in this file)", found.line);
    return found.value;
  }

  private SigningRules(Node root, String source) {
    TextData data = TextData.get();
    Reader top = Reader.map(root, "", Arrays.asList("version", "mode", "organization", "web", "app", "custom_actions", "text", "languages", "publishers", "approval", "limits", "keys", "public_keys"));
    Found version = top.text("version");
    if (version != null && !version.value.equals("1")) throw new RulesException("\"version\" must be 1; a newer file needs a newer Clikgate SDK", version.line);
    this.mode = top.oneOf("mode", Arrays.asList("rules", "approval", "automatic"), "rules");
    Found org = top.text("organization");
    if (org != null && !ORGANIZATION.matcher(org.value).matches()) throw new RulesException("\"organization\" must be your organisation ID (org_…)", org.line);
    this.organization = org == null ? null : org.value;

    Reader web = top.group("web", Arrays.asList("domains", "parameters"));
    this.webDomains =
        web == null
            ? Collections.<Addresses.DomainPattern>emptyList()
            : or(
                web.list(
                    "domains",
                    (value, line, name) -> {
                      Addresses.DomainPattern pattern = Addresses.readDomainPattern(value);
                      if (pattern == null) throw new RulesException("\"" + value + "\" isn't a domain: write it in lowercase, like payease.com or \"*.payease.com\" (punycode for other scripts)", line);
                      return pattern;
                    }),
                Collections.<Addresses.DomainPattern>emptyList());
    this.webParameters =
        web == null
            ? Collections.<String>emptyList()
            : or(
                web.list(
                    "parameters",
                    (value, line, name) -> {
                      if (!PARAMETER.matcher(value).matches()) throw new RulesException("\"" + value + "\" isn't a parameter name", line);
                      return value;
                    }),
                Collections.<String>emptyList());

    Reader app = top.group("app", Arrays.asList("schemes", "paths", "other_paths"));
    this.appSchemes =
        app == null
            ? Collections.<String>emptyList()
            : or(
                app.list(
                    "schemes",
                    (value, line, name) -> {
                      if (!APP_SCHEME.matcher(value).matches()) throw new RulesException("\"" + value + "\" isn't an app link scheme: write it like payease", line);
                      if (UNSAFE_SCHEMES.contains(value)) throw new RulesException("\"" + value + "\" can't be listed as your app's scheme", line);
                      return value;
                    }),
                Collections.<String>emptyList());
    this.appPaths =
        app == null
            ? Collections.<Addresses.PathPattern>emptyList()
            : or(
                app.list(
                    "paths",
                    (value, line, name) -> {
                      Addresses.PathPattern pattern = Addresses.readPathPattern(value);
                      if (pattern == null) throw new RulesException("\"" + value + "\" isn't an app path: write it like /wallet/fund?amount= or /offers/*", line);
                      return pattern;
                    }),
                Collections.<Addresses.PathPattern>emptyList());
    this.otherPaths = app == null ? "allow" : app.oneOf("other_paths", Arrays.asList("allow", "refuse"), "allow");

    this.customActions =
        or(
            top.list(
                "custom_actions",
                (value, line, name) -> {
                  Addresses.ActionPattern pattern = Addresses.readActionPattern(value);
                  if (pattern == null) throw new RulesException("\"" + value + "\" isn't a custom action: write it like open_kyc or open_offer?offer_id=", line);
                  return pattern;
                }),
            Collections.<Addresses.ActionPattern>emptyList());

    Reader text = top.group("text", Arrays.asList("secret_requests", "blocked_words", "allowed_phrases", "contact_details", "placeholders"));
    Reader requestsGroup = text == null ? null : text.group("secret_requests", Arrays.asList("languages", "secret_words", "request_words"));
    List<String> requestLanguages =
        requestsGroup == null
            ? new ArrayList<>(data.requestLanguages)
            : or(
                requestsGroup.list(
                    "languages",
                    (value, line, name) -> {
                      if (!data.requestLanguages.contains(value)) {
                        throw new RulesException("there are no built-in lists for \"" + value + "\" (" + String.join(", ", data.requestLanguages) + "): use \"blocked_words\" for other languages", line);
                      }
                      return value;
                    }),
                new ArrayList<>(data.requestLanguages));
    List<String> secretWords = requestsGroup == null ? Collections.<String>emptyList() : or(requestsGroup.list("secret_words", SigningRules::words), Collections.<String>emptyList());
    List<String> requestWords = requestsGroup == null ? Collections.<String>emptyList() : or(requestsGroup.list("request_words", SigningRules::words), Collections.<String>emptyList());
    List<String> blockedList = text == null ? Collections.<String>emptyList() : or(text.list("blocked_words", SigningRules::words), Collections.<String>emptyList());
    List<String> allowedPhrases = text == null ? Collections.<String>emptyList() : or(text.list("allowed_phrases", SigningRules::words), Collections.<String>emptyList());
    List<String> contactList = text == null ? Collections.<String>emptyList() : or(text.list("contact_details", SigningRules::words), Collections.<String>emptyList());
    this.placeholders =
        text == null
            ? new ArrayList<>(data.placeholders)
            : or(
                text.list(
                    "placeholders",
                    (value, line, name) -> {
                      if (!data.placeholders.contains(value)) throw new RulesException("\"" + value + "\" isn't a placeholder (" + String.join(", ", data.placeholders) + ")", line);
                      return value;
                    }),
                new ArrayList<>(data.placeholders));

    this.languages =
        top.list(
            "languages",
            (value, line, name) -> {
              if (!LANGUAGE.matcher(value).matches()) throw new RulesException("\"" + value + "\" isn't a language code: write it like en, yo or en-NG", line);
              return value.toLowerCase(Locale.ROOT);
            });

    Reader publishers = top.group("publishers", Arrays.asList("email_domains", "roles"));
    this.emailDomains =
        publishers == null
            ? null
            : publishers.list(
                "email_domains",
                (value, line, name) -> {
                  if (!Addresses.isHost(value)) throw new RulesException("\"" + value + "\" isn't an email domain: write it in lowercase, like payease.com", line);
                  return value;
                });
    this.roles =
        publishers == null
            ? null
            : publishers.list(
                "roles",
                (value, line, name) -> {
                  if (!ROLE.matcher(value).matches()) throw new RulesException("\"" + value + "\" isn't a role name", line);
                  return value;
                });

    Reader approval = top.group("approval", Arrays.asList("test_messages", "timeout_hours", "webhook", "links"));
    Reader webhookGroup = approval == null ? null : approval.group("webhook", Arrays.asList("url", "secret_env"));
    Reader linksGroup = approval == null ? null : approval.group("links", Arrays.asList("base_url", "slack_webhook_env", "notify_webhook"));
    String hookUrl = null;
    String hookSecret = null;
    if (webhookGroup != null) {
      Found url = required(webhookGroup, "url", "approval.webhook");
      hookUrl = httpsUrl(url.value, url.line, "approval.webhook.url");
      hookSecret = envName(required(webhookGroup, "secret_env", "approval.webhook"), "approval.webhook.secret_env");
    }
    String base = null;
    String slackEnv = null;
    String notify = null;
    if (linksGroup != null) {
      Found baseFound = required(linksGroup, "base_url", "approval.links");
      Found slack = linksGroup.text("slack_webhook_env");
      Found notifyFound = linksGroup.text("notify_webhook");
      if (slack == null && notifyFound == null) throw new RulesException("\"approval.links\" needs \"slack_webhook_env\" or \"notify_webhook\": where the links are sent");
      base = httpsUrl(baseFound.value, baseFound.line, "approval.links.base_url");
      slackEnv = slack == null ? null : envName(slack, "approval.links.slack_webhook_env");
      notify = notifyFound == null ? null : httpsUrl(notifyFound.value, notifyFound.line, "approval.links.notify_webhook");
    }
    if (hookUrl != null && base != null) throw new RulesException("\"approval\" takes \"webhook\" or \"links\", not both");
    this.webhookUrl = hookUrl;
    this.webhookSecretEnv = hookSecret;
    this.linksBaseUrl = base;
    this.linksSlackWebhookEnv = slackEnv;
    this.linksNotifyWebhook = notify;

    Reader limits = top.group("limits", Collections.singletonList("requests_per_hour"));

    Reader keysGroup = top.group("keys", Arrays.asList("live", "backup", "test"));
    Each<String> reference =
        (value, line, name) -> {
          if (value.startsWith("cgsk_")) {
            throw new RulesException("\"" + name + "\" holds a secret key. Never put a secret key in this file: use the environment or your secrets manager, and replace this key", line);
          }
          if (!VAULT_REFERENCE.matcher(value).matches()) throw new RulesException("\"" + name + "\" must be a key vault reference (gcp-kms://, aws-kms:// or azure-kv://)", line);
          return value;
        };
    if (keysGroup == null) {
      this.keys = null;
    } else {
      Map<SigningKeyRole, List<String>> slots = new LinkedHashMap<>();
      slots.put(SigningKeyRole.LIVE, or(keysGroup.list("live", reference), Collections.<String>emptyList()));
      slots.put(SigningKeyRole.BACKUP, or(keysGroup.list("backup", reference), Collections.<String>emptyList()));
      slots.put(SigningKeyRole.TEST, or(keysGroup.list("test", reference), Collections.<String>emptyList()));
      this.keys = slots;
    }
    this.publicKeys =
        or(
            top.list(
                "public_keys",
                (value, line, name) -> {
                  try {
                    return SigningKeys.parsePublicKey(value);
                  } catch (KeyException e) {
                    throw new RulesException("\"public_keys\": " + e.getMessage(), line);
                  }
                }),
            Collections.<SigningPublicKey>emptyList());

    this.requests = TextRules.secretRequestRules(requestLanguages, secretWords, requestWords);
    this.words = TextRules.wordList(blockedList, allowedPhrases);
    List<String> domainTexts = new ArrayList<>();
    for (Addresses.DomainPattern pattern : webDomains) domainTexts.add(pattern.toString());
    this.contacts = TextRules.contactAllowances(contactList, domainTexts);
    this.approvalTestMessages = approval != null && approval.flag("test_messages", false);
    this.approvalTimeoutHours = approval == null ? 72 : approval.whole("timeout_hours", 1, 720, 72);
    this.requestsPerHour = limits == null ? 0 : limits.whole("requests_per_hour", 0, 1_000_000, 0);
    this.source = source;

    Map<String, @Nullable Object> s = new LinkedHashMap<>();
    s.put("mode", mode);
    s.put("organization", organization);
    Map<String, @Nullable Object> w = new LinkedHashMap<>();
    w.put("domains", new ArrayList<Object>(domainTexts));
    w.put("parameters", new ArrayList<Object>(webParameters));
    s.put("web", w);
    Map<String, @Nullable Object> a = new LinkedHashMap<>();
    a.put("schemes", new ArrayList<Object>(appSchemes));
    List<Object> pathTexts = new ArrayList<>();
    for (Addresses.PathPattern p : appPaths) {
      Map<String, @Nullable Object> one = new LinkedHashMap<>();
      one.put("segments", new ArrayList<Object>(p.segments));
      one.put("parameters", new ArrayList<Object>(p.parameters));
      pathTexts.add(one);
    }
    a.put("paths", pathTexts);
    a.put("other_paths", otherPaths);
    s.put("app", a);
    List<Object> actions = new ArrayList<>();
    for (Addresses.ActionPattern p : customActions) actions.add(p.toMap());
    s.put("custom_actions", actions);
    s.put("placeholders", new ArrayList<Object>(placeholders));
    s.put("languages", languages == null ? null : new ArrayList<Object>(languages));
    Map<String, @Nullable Object> pub = new LinkedHashMap<>();
    pub.put("email_domains", emailDomains == null ? null : new ArrayList<Object>(emailDomains));
    pub.put("roles", roles == null ? null : new ArrayList<Object>(roles));
    s.put("publishers", pub);
    Map<String, @Nullable Object> ap = new LinkedHashMap<>();
    ap.put("test_messages", approvalTestMessages);
    ap.put("timeout_hours", (long) approvalTimeoutHours);
    Map<String, @Nullable Object> hook = null;
    if (webhookUrl != null) {
      hook = new LinkedHashMap<>();
      hook.put("url", webhookUrl);
      hook.put("secret_env", webhookSecretEnv);
    }
    ap.put("webhook", hook);
    Map<String, @Nullable Object> links = null;
    if (linksBaseUrl != null) {
      links = new LinkedHashMap<>();
      links.put("base_url", linksBaseUrl);
      links.put("slack_webhook_env", linksSlackWebhookEnv);
      links.put("notify_webhook", linksNotifyWebhook);
    }
    ap.put("links", links);
    s.put("approval", ap);
    Map<String, @Nullable Object> lim = new LinkedHashMap<>();
    lim.put("requests_per_hour", (long) requestsPerHour);
    s.put("limits", lim);
    if (keys == null) {
      s.put("keys", null);
    } else {
      Map<String, @Nullable Object> k = new LinkedHashMap<>();
      for (Map.Entry<SigningKeyRole, List<String>> e : keys.entrySet()) k.put(e.getKey().wire(), new ArrayList<Object>(e.getValue()));
      s.put("keys", k);
    }
    List<Object> pks = new ArrayList<>();
    for (SigningPublicKey key : publicKeys) pks.add(key.getText());
    s.put("public_keys", pks);
    this.summary = s;
  }

  /** Parses the text of a settings file. Throws {@link RulesException} with the line of the first problem. */
  public static SigningRules parse(String yaml) {
    return new SigningRules(new YamlParser(lines(yaml)).document(), "sha256:" + Bytes.hexEncode(Bytes.sha256(Bytes.utf8(yaml))));
  }

  /** Settings given in code, in the shape of the file ({@code {"web": {"domains": [...]}, ...}}). */
  public static SigningRules fromMap(Map<String, ?> settings) {
    return new SigningRules(fromObject(settings, ""), "sha256:" + Bytes.hexEncode(Bytes.sha256(Bytes.utf8(Json.stringify(settings)))));
  }

  /** The built-in rules: what applies when no settings file is given. */
  public static SigningRules builtIn() {
    return new SigningRules(Node.map(new LinkedHashMap<String, Node>(), 0), "built-in");
  }

  /** {@code rules}, {@code approval} or {@code automatic}. */
  public String getMode() {
    return mode;
  }

  /** {@code built-in}, or {@code sha256:<hex>} of the settings as they were given. */
  public String getSource() {
    return source;
  }

  public @Nullable String getOrganization() {
    return organization;
  }

  /** The settings as plain data, in the shape of the file, with every default filled in. */
  public Map<String, @Nullable Object> summary() {
    return Collections.unmodifiableMap(summary);
  }

  boolean hasApprovalChannel() {
    return webhookUrl != null || linksBaseUrl != null;
  }
}
