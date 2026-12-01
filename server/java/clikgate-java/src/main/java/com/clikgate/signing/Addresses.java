package com.clikgate.signing;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * Addresses: one strict reader for web addresses, app paths and app links, and the patterns the rules file lists. Only
 * a narrow, unambiguous form is accepted, so the signer and every phone agree on what the host, the path and the
 * parameters of an address are. Anything else is refused, never repaired.
 */
public final class Addresses {
  public static final int MAX_LENGTH = 2000;

  private static final Pattern UNRESERVED = Pattern.compile("[A-Za-z0-9._~-]+");
  private static final Pattern PLACEHOLDER = Pattern.compile("^\\{[a-z_]{1,40}\\}");
  private static final Pattern LABEL = Pattern.compile("[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?");
  private static final Pattern LAST_LABEL = Pattern.compile("[a-z]([a-z0-9-]{0,61}[a-z0-9])?");
  private static final Pattern NAME = Pattern.compile("[A-Za-z0-9._~-]{1,100}");
  private static final Pattern WEB_PATH_CHAR = Pattern.compile("[A-Za-z0-9._~!$&'()*+,;=:@/-]");
  private static final Pattern WEB_VALUE_CHAR = Pattern.compile("[A-Za-z0-9._~!$'()*+,;:@/?-]");
  private static final Pattern APP_VALUE_CHAR = Pattern.compile("[A-Za-z0-9._~+-]");
  private static final Pattern SCHEME = Pattern.compile("^([a-z][a-z0-9+.-]{0,31})://");
  static final Pattern CUSTOM_ACTION_KEY = Pattern.compile("[a-z][a-z0-9_]{0,59}");

  private Addresses() {}

  /** A parameter of an address: {@code name=value}. */
  public static final class Parameter {
    final String name;
    final String value;

    Parameter(String name, String value) {
      this.name = name;
      this.value = value;
    }

    public String getName() {
      return name;
    }

    public String getValue() {
      return value;
    }

    Map<String, @Nullable Object> toMap() {
      Map<String, @Nullable Object> out = new LinkedHashMap<>();
      out.put("name", name);
      out.put("value", value);
      return out;
    }
  }

  /** A web address as read: host, path (with its leading {@code /}, or empty), parameters and fragment. */
  public static final class WebAddress {
    final String host;
    final String path;
    final List<Parameter> parameters;
    final @Nullable String fragment;

    WebAddress(String host, String path, List<Parameter> parameters, @Nullable String fragment) {
      this.host = host;
      this.path = path;
      this.parameters = parameters;
      this.fragment = fragment;
    }

    public String getHost() {
      return host;
    }

    Map<String, @Nullable Object> toMap() {
      Map<String, @Nullable Object> out = new LinkedHashMap<>();
      out.put("host", host);
      out.put("path", path);
      out.put("parameters", maps(parameters));
      out.put("fragment", fragment);
      return out;
    }
  }

  /** An app path as read: segments and parameters. */
  public static final class AppPath {
    final List<String> segments;
    final List<Parameter> parameters;

    AppPath(List<String> segments, List<Parameter> parameters) {
      this.segments = segments;
      this.parameters = parameters;
    }

    Map<String, @Nullable Object> toMap() {
      Map<String, @Nullable Object> out = new LinkedHashMap<>();
      out.put("segments", new ArrayList<Object>(segments));
      out.put("parameters", maps(parameters));
      return out;
    }
  }

  private static List<Object> maps(List<Parameter> parameters) {
    List<Object> out = new ArrayList<>();
    for (Parameter p : parameters) out.add(p.toMap());
    return out;
  }

  /** An address that was read, or why not: {@code too_long}, {@code characters}, {@code not_https}, … */
  public static final class Read<T> {
    final @Nullable T value;
    final @Nullable String problem;

    private Read(@Nullable T value, @Nullable String problem) {
      this.value = value;
      this.problem = problem;
    }

    boolean ok() {
      return problem == null;
    }

    T value() {
      return value;
    }

    public @Nullable String getProblem() {
      return problem;
    }
  }

  static <T> Read<T> fail(String problem) {
    return new Read<>(null, problem);
  }

  static <T> Read<T> ok(T value) {
    return new Read<>(value, null);
  }

  /** A host name: lowercase ASCII labels joined by dots, at least two, the last one not a number. No IP addresses. */
  public static boolean isHost(String host) {
    if (host.length() < 1 || host.length() > 253) return false;
    String[] labels = host.split("\\.", -1);
    if (labels.length < 2) return false;
    for (int i = 0; i < labels.length; i++) {
      Pattern pattern = i == labels.length - 1 ? LAST_LABEL : LABEL;
      if (!pattern.matcher(labels[i]).matches()) return false;
    }
    return true;
  }

  private static boolean isHex(char c) {
    return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
  }

  /** Checks a piece of an address one character at a time: the plain characters, percent-escapes and placeholders. */
  private static boolean component(String text, Pattern plain, boolean placeholders, String notEscaped) {
    List<Byte> bytes = new ArrayList<>();
    for (int i = 0; i < text.length(); ) {
      char c = text.charAt(i);
      if (c == '%') {
        if (i + 3 > text.length() || !isHex(text.charAt(i + 1)) || !isHex(text.charAt(i + 2))) return false;
        int value = Integer.parseInt(text.substring(i + 1, i + 3), 16);
        if (value < 0x20 || value == 0x7f || (value < 0x80 && notEscaped.indexOf((char) value) >= 0)) return false;
        bytes.add((byte) value);
        i += 3;
      } else if (c == '{' && placeholders) {
        Matcher match = PLACEHOLDER.matcher(text.substring(i));
        if (!match.find()) return false;
        bytes.add((byte) 0x78);
        i += match.group().length();
      } else if (plain.matcher(String.valueOf(c)).matches()) {
        bytes.add((byte) c);
        i += 1;
      } else {
        return false;
      }
    }
    byte[] raw = new byte[bytes.size()];
    for (int i = 0; i < raw.length; i++) raw[i] = bytes.get(i);
    return Bytes.utf8Decode(raw) != null;
  }

  /** {@code name=value&name=value}: each name once, names from the unreserved characters. */
  private static @Nullable List<Parameter> parameters(String query, Pattern plainValue, String notEscaped) {
    if (query.isEmpty()) return null;
    List<Parameter> out = new ArrayList<>();
    for (String pair : query.split("&", -1)) {
      int equals = pair.indexOf('=');
      String name = equals < 0 ? pair : pair.substring(0, equals);
      String value = equals < 0 ? "" : pair.substring(equals + 1);
      if (!NAME.matcher(name).matches()) return null;
      for (Parameter item : out) {
        if (item.name.equals(name)) return null;
      }
      if (!component(value, plainValue, true, notEscaped)) return null;
      out.add(new Parameter(name, value));
    }
    return out;
  }

  private static boolean printable(String text) {
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (c < 0x21 || c > 0x7e) return false;
    }
    return true;
  }

  /**
   * Reads a web address: {@code https://} + a host name + optional {@code /path}, {@code ?name=value&…} and
   * {@code #fragment}, at most 2,000 characters.
   */
  public static Read<WebAddress> readWebAddress(String text) {
    // Printable ASCII only. Checked before the length, so that the length is counted of ASCII characters
    if (!printable(text) || text.contains("\\")) return fail("characters");
    if (text.length() > MAX_LENGTH) return fail("too_long");
    if (!text.startsWith("https://")) return fail("not_https");
    String rest = text.substring(8);
    int hostEnd = -1;
    for (int i = 0; i < rest.length(); i++) {
      char c = rest.charAt(i);
      if (c == '/' || c == '?' || c == '#') {
        hostEnd = i;
        break;
      }
    }
    String authority = hostEnd < 0 ? rest : rest.substring(0, hostEnd);
    if (authority.contains("@")) return fail("user");
    if (authority.contains(":")) return fail("port");
    if (!isHost(authority)) return fail("host");
    String tail = hostEnd < 0 ? "" : rest.substring(hostEnd);
    String fragment = null;
    int hash = tail.indexOf('#');
    if (hash >= 0) {
      fragment = tail.substring(hash + 1);
      tail = tail.substring(0, hash);
      if (!fragment.isEmpty() && !UNRESERVED.matcher(fragment).matches()) return fail("fragment");
    }
    List<Parameter> list = new ArrayList<>();
    int question = tail.indexOf('?');
    if (question >= 0) {
      List<Parameter> parsed = parameters(tail.substring(question + 1), WEB_VALUE_CHAR, "");
      if (parsed == null) return fail("parameters");
      list = parsed;
      tail = tail.substring(0, question);
    }
    if (!tail.isEmpty()) {
      if (!component(tail, WEB_PATH_CHAR, false, "/\\.")) return fail("path");
      String[] segments = tail.split("/", -1);
      // No empty segment but a first or last one: "//host" at the start of a path is how an open redirect is written
      for (int i = 0; i < segments.length; i++) {
        String segment = segments[i];
        if (segment.equals(".") || segment.equals("..") || (segment.isEmpty() && i != 0 && i != segments.length - 1)) return fail("path");
      }
    }
    return ok(new WebAddress(authority, tail, list, fragment));
  }

  private static Read<AppPath> readPathAndQuery(String text) {
    int question = text.indexOf('?');
    String path = question < 0 ? text : text.substring(0, question);
    List<Parameter> list = new ArrayList<>();
    if (question >= 0) {
      List<Parameter> parsed = parameters(text.substring(question + 1), APP_VALUE_CHAR, "&=#?/%");
      if (parsed == null) return fail("parameters");
      list = parsed;
    }
    if (!path.startsWith("/")) return fail("path");
    List<String> segments = path.equals("/") ? Collections.<String>emptyList() : java.util.Arrays.asList(path.substring(1).split("/", -1));
    for (String segment : segments) {
      if (!UNRESERVED.matcher(segment).matches() || segment.equals(".") || segment.equals("..")) return fail("path");
    }
    return ok(new AppPath(segments, list));
  }

  /** Reads an app path: {@code /segment/segment?name=value&…}. */
  public static Read<AppPath> readAppPath(String text) {
    if (!printable(text) || text.contains("\\") || text.contains("#")) return fail("characters");
    if (text.length() > MAX_LENGTH) return fail("too_long");
    return readPathAndQuery(text);
  }

  /** The scheme of {@code scheme://…}, or null when the text doesn't start with one. */
  public static @Nullable String schemeOf(String text) {
    Matcher match = SCHEME.matcher(text);
    return match.find() ? match.group(1) : null;
  }

  /** Reads an app link {@code scheme://a/b?x=1} as the app path {@code /a/b?x=1}. The caller checks the scheme. */
  public static Read<AppPath> readAppLink(String text) {
    if (!printable(text) || text.contains("\\") || text.contains("#")) return fail("characters");
    if (text.length() > MAX_LENGTH) return fail("too_long");
    String scheme = schemeOf(text);
    if (scheme == null) return fail("scheme");
    String rest = text.substring(scheme.length() + 3);
    if (rest.isEmpty() || rest.startsWith("/") || rest.startsWith("?")) return fail("path");
    return readPathAndQuery("/" + rest);
  }

  /** {@code payease.com} (that host only) or {@code *.payease.com} (every host under it, not the name itself). */
  public static final class DomainPattern {
    final String host;
    final boolean subdomains;

    DomainPattern(String host, boolean subdomains) {
      this.host = host;
      this.subdomains = subdomains;
    }

    @Override
    public String toString() {
      return subdomains ? "*." + host : host;
    }
  }

  public static @Nullable DomainPattern readDomainPattern(String text) {
    boolean subdomains = text.startsWith("*.");
    String host = subdomains ? text.substring(2) : text;
    return isHost(host) ? new DomainPattern(host, subdomains) : null;
  }

  public static boolean domainAllowed(String host, List<DomainPattern> patterns) {
    for (DomainPattern pattern : patterns) {
      if (pattern.subdomains ? host.endsWith("." + pattern.host) : host.equals(pattern.host)) return true;
    }
    return false;
  }

  /** A listed app path: {@code /wallet/fund?amount=&source=}; {@code *} is one segment, a last {@code **} one or more. */
  public static final class PathPattern {
    final List<String> segments;
    final List<String> parameters;

    PathPattern(List<String> segments, List<String> parameters) {
      this.segments = segments;
      this.parameters = parameters;
    }
  }

  private static @Nullable List<String> readNames(String text) {
    if (text.equals("*")) return Collections.singletonList("*");
    List<String> names = new ArrayList<>();
    for (String part : text.split("&", -1)) {
      String name = part.endsWith("=") ? part.substring(0, part.length() - 1) : part;
      if (!NAME.matcher(name).matches() || names.contains(name)) return null;
      names.add(name);
    }
    return names;
  }

  public static @Nullable PathPattern readPathPattern(String text) {
    int question = text.indexOf('?');
    String path = question < 0 ? text : text.substring(0, question);
    List<String> names = question < 0 ? Collections.<String>emptyList() : readNames(text.substring(question + 1));
    if (names == null || !path.startsWith("/")) return null;
    List<String> segments = path.equals("/") ? Collections.<String>emptyList() : java.util.Arrays.asList(path.substring(1).split("/", -1));
    for (int i = 0; i < segments.size(); i++) {
      String segment = segments.get(i);
      if (segment.equals("**")) {
        if (i != segments.size() - 1) return null;
      } else if (!segment.equals("*") && (!UNRESERVED.matcher(segment).matches() || segment.equals(".") || segment.equals(".."))) {
        return null;
      }
    }
    return new PathPattern(segments, names);
  }

  private static boolean pathMatches(List<String> segments, PathPattern pattern) {
    String last = pattern.segments.isEmpty() ? null : pattern.segments.get(pattern.segments.size() - 1);
    if ("**".equals(last)) {
      if (segments.size() < pattern.segments.size()) return false;
    } else if (segments.size() != pattern.segments.size()) {
      return false;
    }
    for (int i = 0; i < pattern.segments.size(); i++) {
      String expected = pattern.segments.get(i);
      if (expected.equals("**")) return true;
      if (!expected.equals("*") && !expected.equals(segments.get(i))) return false;
    }
    return true;
  }

  /** The parameter names a path may carry, from every listed pattern it matches; null when it matches none. */
  public static @Nullable List<String> pathParameters(List<String> segments, List<PathPattern> patterns) {
    List<String> names = null;
    for (PathPattern pattern : patterns) {
      if (!pathMatches(segments, pattern)) continue;
      if (names == null) names = new ArrayList<>();
      for (String name : pattern.parameters) {
        if (!names.contains(name)) names.add(name);
      }
    }
    return names;
  }

  /** A listed custom action: {@code open_kyc}, or {@code open_offer?offer_id=} with the value names it may carry. */
  public static final class ActionPattern {
    final String key;
    final List<String> values;

    ActionPattern(String key, List<String> values) {
      this.key = key;
      this.values = values;
    }

    Map<String, @Nullable Object> toMap() {
      Map<String, @Nullable Object> out = new LinkedHashMap<>();
      out.put("key", key);
      out.put("values", new ArrayList<Object>(values));
      return out;
    }
  }

  public static @Nullable ActionPattern readActionPattern(String text) {
    int question = text.indexOf('?');
    String key = question < 0 ? text : text.substring(0, question);
    List<String> values = question < 0 ? Collections.<String>emptyList() : readNames(text.substring(question + 1));
    if (values == null || !CUSTOM_ACTION_KEY.matcher(key).matches()) return null;
    return new ActionPattern(key, values);
  }

  /** The number of digits in a text: seven or more looks like a phone or account number. */
  static int digitCount(String text) {
    int count = 0;
    for (int i = 0; i < text.length(); i++) {
      if (text.charAt(i) >= '0' && text.charAt(i) <= '9') count++;
    }
    return count;
  }

  /** An app link in its web form, as read: its host, the path the app is handed, and that path as an app path. */
  public static final class HttpsAppLink {
    final String host;
    final String path;
    final AppPath app;

    HttpsAppLink(String host, String path, AppPath app) {
      this.host = host;
      this.path = path;
      this.app = app;
    }
  }

  /**
   * Reads an app link in its web form, {@code https://host/a/b?x=1}: a page of the app, named by the path and
   * parameters of the address. What the app is handed is the address after its host, {@code /} when nothing stands
   * there, and {@code /} before the parameters when only parameters do. That path must read as an app path.
   */
  public static Read<HttpsAppLink> readHttpsAppLink(String text) {
    Read<WebAddress> web = readWebAddress(text);
    if (!web.ok()) return fail(web.problem);
    if (web.value().fragment != null) return fail("fragment");
    String rest = text.substring("https://".length() + web.value().host.length());
    String path = rest.isEmpty() ? "/" : rest.startsWith("?") ? "/" + rest : rest;
    Read<AppPath> app = readAppPath(path);
    if (!app.ok()) return fail(app.problem);
    return ok(new HttpsAppLink(web.value().host, path, app.value()));
  }

  /** True when {@code host} is {@code domain} or a host under it. */
  static boolean underDomain(String host, String domain) {
    return host.equals(domain) || host.endsWith("." + domain);
  }

  /**
   * True for a name under which anybody can get a host of their own: a hosting service's domain, or a second level
   * that a country hands out ({@code co.uk}, {@code com.ng}). A wildcard over one would allow every site there.
   */
  public static boolean isSharedSuffix(String host) {
    TextData data = TextData.get();
    if (data.sharedSuffixes.contains(host)) return true;
    String[] labels = host.split("\\.", -1);
    return labels.length == 2 && labels[1].length() == 2 && data.sharedSecondLevels.contains(labels[0]);
  }

  /** True for a host on one of the domains Clikgate itself serves links on. */
  public static boolean isClikgateLinkHost(String host) {
    for (String domain : TextData.get().clikgateLinkDomains) {
      if (underDomain(host, domain)) return true;
    }
    return false;
  }

  /** The address of a service the settings name: a web address with an optional port and no fragment. */
  public static final class ServiceAddress {
    final String host;
    final @Nullable Integer port;
    final String path;
    final List<Parameter> parameters;

    ServiceAddress(String host, @Nullable Integer port, String path, List<Parameter> parameters) {
      this.host = host;
      this.port = port;
      this.path = path;
      this.parameters = parameters;
    }
  }

  private static final Pattern SERVICE = Pattern.compile("(https://[^/?#:]*)(?::([0-9]{1,5}))?([/?#][\\s\\S]*)?");

  /**
   * Reads the address of a service the settings name (an approval webhook, the review page): {@code https://}, a host,
   * an optional port from 1 to 65535, then a path and parameters as in a web address. No user name, no fragment.
   */
  public static Read<ServiceAddress> readServiceAddress(String text) {
    Matcher match = SERVICE.matcher(text);
    if (!match.matches()) {
      Read<WebAddress> whole = readWebAddress(text);
      return fail(whole.ok() ? "host" : whole.problem);
    }
    Integer port = null;
    if (match.group(2) != null) {
      String digits = match.group(2);
      int number = Integer.parseInt(digits);
      if (number < 1 || number > 65535 || digits.startsWith("0")) return fail("port");
      port = number;
    }
    Read<WebAddress> read = readWebAddress(match.group(1) + (match.group(3) != null ? match.group(3) : ""));
    if (!read.ok()) return fail(read.problem);
    WebAddress value = read.value();
    if (value.fragment != null) return fail("fragment");
    return ok(new ServiceAddress(value.host, port, value.path, value.parameters));
  }
}
