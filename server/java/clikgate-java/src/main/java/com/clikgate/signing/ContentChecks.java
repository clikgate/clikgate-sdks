package com.clikgate.signing;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import org.jspecify.annotations.Nullable;

/**
 * Internal: the signer's text and link rules, for the messages your server sends ({@code com.clikgate.messages}). Not part
 * of the public API.
 */
public final class ContentChecks {
  private static final int MAX_DECLARED = 200;
  private static final TextRules.ContactAllowances EVERY_ADDRESS = TextRules.contactAllowances(Collections.<String>emptyList(), Collections.<String>emptyList());

  private final SigningRules rules;

  private ContentChecks(SigningRules rules) {
    this.rules = rules;
  }

  /** The rules this client signs with; null when signing is off or in {@code automatic} mode. */
  public static @Nullable ContentChecks of(ClikgateSigning signing) {
    return signing.isOn() ? of(signing.getSigner().getRules()) : null;
  }

  /** The checks of these rules; null in {@code automatic} mode. */
  public static @Nullable ContentChecks of(SigningRules rules) {
    return rules.mode.equals("automatic") ? null : new ContentChecks(rules);
  }

  /** True when the text holds a web address (signing SPEC 11.6), whoever's it is. Only the text as it stands is read. */
  public static boolean holdsWebAddress(String text) {
    return TextRules.holdsWebAddress(text);
  }

  /** The text folded (signing SPEC 11.1), without its marks, and with a space for every character that still isn't ASCII. */
  public static String onlyAscii(String text) {
    return TextRules.onlyAscii(text);
  }

  /** True when every text in a parsed JSON value is valid Unicode (no half of a surrogate pair). */
  public static boolean isUnicode(@Nullable Object json) {
    return SigningRequest.isUnicodeJson(json, 0);
  }

  private static List<String> texts(List<Addresses.DomainPattern> patterns) {
    List<String> out = new ArrayList<>();
    for (Addresses.DomainPattern pattern : patterns) {
      if (out.size() == MAX_DECLARED) break;
      out.add(pattern.toString());
    }
    return out;
  }

  /** {@code web.domains} of the settings. */
  public List<String> domains() {
    return texts(rules.webDomains);
  }

  /** {@code web.link_domains} of the settings. */
  public List<String> linkDomains() {
    return texts(rules.webLinkDomains);
  }

  /** True for a host a link in a message may lead to: the organisation's own, or one Clikgate serves links on. */
  public boolean hostAllowed(String host) {
    String name = host.toLowerCase(Locale.ROOT);
    if (Addresses.domainAllowed(name, rules.webDomains) || Addresses.isClikgateLinkHost(name)) return true;
    for (Addresses.DomainPattern item : rules.webLinkDomains) {
      if (Addresses.underDomain(name, item.host)) return true;
    }
    return false;
  }

  /** One text, read with the rules. */
  public final class Reading {
    private final String text;
    private final TextRules.PreparedText prepared;

    private Reading(String text) {
      this.text = text;
      this.prepared = TextRules.prepare(text);
    }

    /** Its direction is refused, it asks for a secret, or it holds a blocked word. */
    public boolean isRefused() {
      return prepared.direction.equals("refused")
          || !TextRules.secretRequests(prepared, rules.requests, rules.words).isEmpty()
          || !TextRules.blockedWords(prepared, rules.words).isEmpty();
    }

    /** It holds a web address that isn't {@code https} on an allowed host, or that only looks like one. */
    public boolean hasRefusedLink() {
      for (String host : hostsIn(prepared)) {
        if (host == null || !hostAllowed(host)) return true;
      }
      return hasLookAlikeHost(text);
    }
  }

  public Reading read(String text) {
    return new Reading(text);
  }

  /** The hosts of the web addresses in a text; null stands for one that can't be read as {@code https} on a plain host. */
  private static List<@Nullable String> hostsIn(TextRules.PreparedText text) {
    List<@Nullable String> out = new ArrayList<>();
    for (TextRules.ContactFinding found : TextRules.contactDetails(text, EVERY_ADDRESS)) {
      if (found.getKind().equals("web_address")) out.add(hostOf(found.getValue()));
    }
    return out;
  }

  /** The end of a host of two labels or more that starts at {@code from}; -1 when there is none. */
  private static int hostEnd(String text, int from) {
    int at = from;
    int labels = 0;
    for (; ; ) {
      int start = at;
      while (at < text.length() && isLabel(text.charAt(at))) at++;
      if (at == start) return labels >= 2 ? at - 1 : -1; // the dot before it isn't part of the host
      labels++;
      if (at >= text.length() || text.charAt(at) != '.') return labels >= 2 ? at : -1;
      at++;
    }
  }

  private static boolean isLabel(char c) {
    return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-';
  }

  private static @Nullable String hostOf(String address) {
    for (int sign = address.indexOf("://"); sign >= 0; sign = address.indexOf("://", sign + 1)) {
      int end = hostEnd(address, sign + 3);
      if (end >= 0) return sign == 5 && address.startsWith("https") && endsThere(address, end) ? address.substring(sign + 3, end) : null;
    }
    int end = hostEnd(address, 0);
    return end >= 0 && endsThere(address, end) ? address.substring(0, end) : null;
  }

  /** After the host there is nothing, a path, a query or a fragment, or the marks that end a sentence. */
  private static boolean endsThere(String address, int end) {
    if (end == address.length()) return true;
    char first = address.charAt(end);
    if (first == '/' || first == '?' || first == '#') return true;
    for (int i = end; i < address.length(); i++) {
      if (".,;:!?)]}'\"\u00bb\u201d\u2019".indexOf(address.charAt(i)) < 0) return false;
    }
    return true;
  }

  /**
   * True for a text with a host that only reads as it does because look-alike letters were taken for Latin ones: it looks
   * like the organisation's host and is another one.
   */
  private static boolean hasLookAlikeHost(String text) {
    int at = 0;
    while (at < text.length()) {
      while (at < text.length() && isGap(text.charAt(at))) at++;
      int from = at;
      StringBuilder plain = new StringBuilder();
      boolean ascii = true;
      for (; at < text.length() && !isGap(text.charAt(at)); at++) {
        char c = text.charAt(at);
        if (c > 0x7f) ascii = false;
        plain.append(c > 0x7f ? ' ' : c);
      }
      if (ascii) continue;
      String word = text.substring(from, at);
      if (TextRules.fold(word).indexOf('.') < 0) continue;
      Set<@Nullable String> written = new LinkedHashSet<>(hostsIn(TextRules.prepare(plain.toString())));
      for (String host : hostsIn(TextRules.prepare(word))) {
        if (!written.contains(host)) return true;
      }
    }
    return false;
  }

  private static boolean isGap(char c) {
    return c == ' ' || c == '\t' || c == '\r' || c == '\n';
  }
}
