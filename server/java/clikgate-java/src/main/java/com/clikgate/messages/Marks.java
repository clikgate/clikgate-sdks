package com.clikgate.messages;

import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * What stands for a variable while a content is read: its number between two {@link #TEXT} marks, or one {@link #LINK}
 * mark. Both are controls, which the content itself is rid of first.
 */
final class Marks {
  static final char TEXT = '\u0001';
  static final char LINK = '\u0002';

  private Marks() {}

  /**
   * The content with a mark for each listed variable.
   *
   * @param index the number of each variable by name
   * @param links true at the number of a variable that gets the {@link #LINK} mark
   */
  static String mark(String content, Pattern pattern, Map<String, Integer> index, List<@Nullable Boolean> links) {
    String clean = content.replace("\u0001", "").replace("\u0002", "");
    StringBuilder out = new StringBuilder(clean.length());
    Matcher match = pattern.matcher(clean);
    int at = 0;
    while (match.find()) {
      Integer i = index.get(match.group(1));
      if (i == null) continue;
      out.append(clean, at, match.start());
      if (Boolean.TRUE.equals(links.get(i))) out.append(LINK);
      else out.append(TEXT).append(i.intValue()).append(TEXT);
      at = match.end();
    }
    return out.append(clean, at, clean.length()).toString();
  }
}
