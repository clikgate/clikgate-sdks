package com.clikgate.messages;

import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.UnaryOperator;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * The rich push design of a push (a countdown, a big picture, a progress bar, a carousel, buttons), for the app's rich
 * push add-on to draw: {@link PushContent#getRich()}, null for a plain push. Its values are your customer's own:
 * {@code toString()} shows none of it. {@link #data(Message)} gives what the push carries for the add-on.
 */
public final class RichPush {
  private static final Pattern DESIGN = Pattern.compile("iam_[0-9A-Za-z]{26}");
  private static final Pattern GROUP = Pattern.compile("pug_[0-9A-Za-z]{26}");
  private static final Pattern TEMPLATE = Pattern.compile("[a-z][a-z_]{0,39}");
  private static final Pattern VARIANT = Pattern.compile("[a-e]");
  private static final Pattern DIGITS = Pattern.compile("[0-9]{1,15}");
  private static final long LAST_SECOND = 253_402_300_799L;
  private static final long LARGEST = 9_007_199_254_740_991L;
  /** The values written as {@code cg_x} hold no more than this many bytes of UTF-8. */
  private static final int MAX_VALUES_BYTES = 512;

  private final String designId;
  private final long version;
  private final @Nullable String variant;
  private final String group;
  private final String template;
  private final boolean androidData;
  private final Map<String, Object> values;
  private final @Nullable Long expiresAt;

  RichPush(String designId, long version, @Nullable String variant, String group, String template, boolean androidData, Map<String, Object> values, @Nullable Long expiresAt) {
    this.designId = designId;
    this.version = version;
    this.variant = variant;
    this.group = group;
    this.template = template;
    this.androidData = androidData;
    this.values = Collections.unmodifiableMap(new TreeMap<String, Object>(values));
    this.expiresAt = expiresAt;
  }

  /** The design's ID ({@code iam_…}). */
  public String getDesignId() {
    return designId;
  }

  /** The design's version, 1 or more. */
  public long getVersion() {
    return version;
  }

  /** The A/B version this person gets ({@code a} to {@code e}), null without an A/B test. */
  public @Nullable String getVariant() {
    return variant;
  }

  /** The push's identity for a later clean-up ({@code pug_…}): the notification tag and the APNs collapse ID. */
  public String getGroup() {
    return group;
  }

  /** {@code big_image}, {@code countdown}, {@code progress} or {@code carousel}. */
  public String getTemplate() {
    return template;
  }

  /** True when every Android device of the person can draw it: then Android gets a data message. */
  public boolean isAndroidData() {
    return androidData;
  }

  /**
   * The values the design shows, filled and shaped, by name in ascending order: {@code ends_at} and {@code progress}
   * are {@link Long}, the others {@link String}. Empty when there are none.
   */
  public Map<String, Object> getValues() {
    return values;
  }

  /** When the phone no longer shows the design, in Unix seconds; null without one. */
  public @Nullable Long getExpiresAt() {
    return expiresAt;
  }

  /** Nothing of the design: this is what ends up in a log. */
  @Override
  public String toString() {
    return "RichPush{…}";
  }

  private static @Nullable Long whole(@Nullable Object value, long low, long high) {
    if (!(value instanceof Integer) && !(value instanceof Long)) return null;
    long number = ((Number) value).longValue();
    return number >= low && number <= high ? number : null;
  }

  private static @Nullable String shaped(Map<?, ?> given, String name, Pattern shape) {
    Object value = given.get(name);
    return value instanceof String && shape.matcher((String) value).matches() ? (String) value : null;
  }

  private static @Nullable Long range(String name, @Nullable Object value) {
    if ("ends_at".equals(name)) return whole(value, 0, LAST_SECOND);
    return "progress".equals(name) ? whole(value, 0, 100) : null;
  }

  private static boolean isText(String name) {
    return "reward_amount".equals(name) || "campaign_name".equals(name) || "first_name_of_referrer".equals(name) || "partner_display_name".equals(name);
  }

  /**
   * The rich part of a push send request, its values filled ({@code fill} fills one template, format line); null when
   * there is none or one field can't be read: the plain push is sent then, as by an SDK that doesn't know it.
   */
  static @Nullable RichPush read(@Nullable Object value, UnaryOperator<String> fill) {
    if (!(value instanceof Map)) return null;
    Map<?, ?> given = (Map<?, ?>) value;
    String designId = shaped(given, "design_id", DESIGN);
    String group = shaped(given, "group", GROUP);
    String template = shaped(given, "template", TEMPLATE);
    Long version = whole(given.get("version"), 1, LARGEST);
    Object androidData = given.get("android_data");
    Object variant = given.get("variant");
    Object expiresAt = given.get("expires_at");
    Object fixed = given.get("fixed_values");
    Object items = given.get("values");
    if (designId == null || group == null || template == null || version == null || !(androidData instanceof Boolean)) return null;
    if (variant != null && (!(variant instanceof String) || !VARIANT.matcher((String) variant).matches())) return null;
    Long expires = whole(expiresAt, 0, LAST_SECOND);
    if (expiresAt != null && expires == null) return null;
    if ((fixed != null && !(fixed instanceof Map)) || (items != null && !(items instanceof List))) return null;
    Map<String, Object> values = new TreeMap<>();
    for (String name : new String[] {"ends_at", "progress"}) {
      Long number = fixed == null ? null : range(name, ((Map<?, ?>) fixed).get(name));
      if (number != null) values.put(name, number);
    }
    for (Object item : items == null ? Collections.emptyList() : (List<?>) items) {
      if (!(item instanceof Map)) continue;
      Map<?, ?> one = (Map<?, ?>) item;
      Object name = one.get("name");
      Object kind = one.get("kind");
      Object text = one.get("template");
      if (!(name instanceof String) || ((String) name).isEmpty() || (!"number".equals(kind) && !"text".equals(kind)) || !(text instanceof String)) continue;
      String source = (String) text;
      if (source.isEmpty() || source.codePointCount(0, source.length()) > 200) continue;
      String filled = fill.apply(source);
      String known = (String) name;
      if ("ends_at".equals(known) || "progress".equals(known)) {
        Long number = DIGITS.matcher(filled).matches() ? range(known, Long.parseLong(filled)) : null;
        if (number != null) values.put(known, number);
      } else if (isText(known) && !filled.isEmpty()) {
        values.put(known, filled);
      }
    }
    if (valuesJson(values).getBytes(StandardCharsets.UTF_8).length > MAX_VALUES_BYTES) values.clear();
    return new RichPush(designId, version, (String) variant, group, template, (Boolean) androidData, values, expires);
  }

  private static String quoted(String text) {
    return "\"" + text.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
  }

  /**
   * {@code cg_x}: the names in ascending order, no spaces, a text with only {@code \} and {@code "} escaped. Not a JSON
   * library, which escapes other characters.
   */
  static String valuesJson(Map<String, ?> values) {
    StringBuilder out = new StringBuilder("{");
    for (Map.Entry<String, ?> entry : new TreeMap<String, Object>(values).entrySet()) {
      if (out.length() > 1) out.append(',');
      Object value = entry.getValue();
      out.append(quoted(entry.getKey())).append(':').append(value instanceof String ? quoted((String) value) : String.valueOf(value));
    }
    return out.append('}').toString();
  }

  /**
   * What a push of your own send function carries for the app's rich push add-on; null when the message isn't a rich
   * push.
   *
   * <pre>{@code
   * RichPushData rich = RichPush.data(message);
   * if (rich != null) data.putAll(rich.getData()); // send Android a data message only when rich.isDataOnly()
   * }</pre>
   */
  public static @Nullable RichPushData data(Message message) {
    if (!(message instanceof PushMessage)) return null;
    PushContent push = ((PushMessage) message).getPush();
    RichPush rich = push.getRich();
    if (rich == null) return null;
    Map<String, Object> cg = new LinkedHashMap<>();
    cg.put("t", "rp");
    cg.put("d", message.getId());
    cg.put("m", rich.designId);
    cg.put("v", rich.version);
    if (rich.variant != null && !rich.variant.isEmpty()) cg.put("a", rich.variant);
    cg.put("g", rich.group);
    String link = push.getDeepLink();
    if (link != null && !link.isEmpty()) cg.put("l", link);
    if (!rich.values.isEmpty()) cg.put("x", rich.values);
    if (rich.expiresAt != null && rich.expiresAt != 0) cg.put("e", rich.expiresAt);
    Map<String, String> data = new LinkedHashMap<>();
    for (Map.Entry<String, Object> entry : cg.entrySet()) {
      data.put("cg_" + entry.getKey(), "x".equals(entry.getKey()) ? valuesJson(rich.values) : String.valueOf(entry.getValue()));
    }
    data.put("cg_ft", push.getTitle());
    data.put("cg_fb", push.getBody());
    Map<String, Object> aps = new LinkedHashMap<>();
    aps.put("mutable-content", 1);
    aps.put("category", "cg_rp_" + rich.template);
    aps.put("thread-id", rich.group);
    return new RichPushData(data, rich.androidData, aps, cg, rich.group, rich.expiresAt);
  }

  /** The wire form ({@code message.push.rich}). */
  Map<String, @Nullable Object> toMap() {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("design_id", designId);
    out.put("version", version);
    out.put("variant", variant);
    out.put("group", group);
    out.put("template", template);
    out.put("android_data", androidData);
    out.put("values", values);
    out.put("expires_at", expiresAt);
    return out;
  }
}
