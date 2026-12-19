package com.clikgate.messages;

import com.clikgate.signing.ContentChecks;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * The text rules on a message's content, before it is filled: with message signing on, a message that asks for a secret
 * or leads to a web address that isn't the organisation's isn't sent, whoever wrote it. The rules and their settings are
 * the signer's own.
 */
final class ContentRules {
  private static final Pattern ADDRESS = Pattern.compile("https://([A-Za-z0-9.-]+)(?:[/?#][^\\u0000-\\u0020\\u007f\\\\]*+)?", Pattern.CASE_INSENSITIVE);
  private static final Pattern CONTACT = Pattern.compile("(?:mailto|tel|sms):", Pattern.CASE_INSENSITIVE);
  private static final Pattern WEB = Pattern.compile("https?:", Pattern.CASE_INSENSITIVE);
  private static final Pattern MARKED_TEXT = Pattern.compile("\\u0001([0-9]+)\\u0001");

  private final ContentChecks checks;
  private final List<FillVariable> variables;

  private ContentRules(ContentChecks checks, List<FillVariable> variables) {
    this.checks = checks;
    this.variables = variables;
  }

  /** {@code content_refused}, {@code link_not_allowed}, or null when the rules have nothing against it. */
  static @Nullable String refused(ContentChecks checks, SendRequest request) {
    return new ContentRules(checks, request.variables).refused(request);
  }

  private @Nullable String refused(SendRequest request) {
    Map<String, Integer> index = new HashMap<>();
    List<@Nullable Boolean> links = new ArrayList<>();
    for (int i = 0; i < variables.size(); i++) {
      index.put(variables.get(i).name, i);
      links.add(variables.get(i).link);
    }
    List<String> texts = new ArrayList<>();
    for (String field : request.texts()) {
      if (field != null && !field.isEmpty()) texts.add(Marks.mark(field, request.style.pattern, index, links));
    }
    boolean badLink = false;
    String html = request.html();
    if (html != null && !html.isEmpty()) {
      HtmlTexts read = HtmlTexts.read(Marks.mark(html, request.style.pattern, index, links));
      texts.addAll(read.attributes);
      texts.add(read.body);
      for (String href : read.hrefs) badLink |= !addressAllowed(href);
    }
    String deepLink = request.deepLink();
    if (deepLink != null && WEB.matcher(deepLink).lookingAt()) badLink |= !addressAllowed(Marks.mark(deepLink, request.style.pattern, index, links));

    Set<String> readings = new LinkedHashSet<>();
    for (String text : texts) {
      badLink |= hasVariableInAddress(text);
      String plain = text.replace(Marks.LINK, ' ');
      readings.add(withVariables(plain, false));
      if (plain.indexOf(Marks.TEXT) >= 0) readings.add(withVariables(plain, true));
    }
    for (String text : readings) {
      ContentChecks.Reading reading = checks.read(text);
      if (reading.isRefused()) return SendOutcome.CONTENT_REFUSED;
      if (!badLink) badLink = reading.hasRefusedLink();
    }
    return badLink ? SendOutcome.LINK_NOT_ALLOWED : null;
  }

  /** The text with a space for each variable, or with the value or fallback that is known by now. */
  private String withVariables(String text, boolean known) {
    StringBuilder out = new StringBuilder(text.length());
    Matcher match = MARKED_TEXT.matcher(text);
    int at = 0;
    while (match.find()) {
      out.append(text, at, match.start());
      at = match.end();
      FillVariable variable = variables.get(Integer.parseInt(match.group(1)));
      Object value = known ? (variable.server || variable.value == null ? variable.fallback : variable.value) : null;
      out.append(value == null ? " " : value);
    }
    return out.append(text, at, text.length()).toString();
  }

  /** A variable in a run without spaces after {@code ://}. */
  private static boolean hasVariableInAddress(String text) {
    int at = text.indexOf("://");
    while (at >= 0) {
      int end = at + 3;
      for (; end < text.length(); end++) {
        char c = text.charAt(end);
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\u00a0' || c == '\u2028' || c == '\u2029') break;
        if (c == Marks.TEXT || c == Marks.LINK) return true;
      }
      at = text.indexOf("://", end);
    }
    return false;
  }

  private boolean addressAllowed(String value) {
    int from = 0;
    int to = value.length();
    while (from < to && HtmlTexts.isBlank(value.charAt(from))) from++;
    while (to > from && HtmlTexts.isBlank(value.charAt(to - 1))) to--;
    String address = value.substring(from, to);
    if (address.length() == 1 && address.charAt(0) == Marks.LINK) return true;
    if (address.indexOf(Marks.TEXT) >= 0 || address.indexOf(Marks.LINK) >= 0) return false;
    if (address.startsWith("#") || CONTACT.matcher(address).lookingAt()) return true;
    Matcher match = ADDRESS.matcher(address);
    return match.matches() && checks.hostAllowed(match.group(1));
  }
}
