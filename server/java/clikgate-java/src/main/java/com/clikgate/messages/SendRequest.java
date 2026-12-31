package com.clikgate.messages;

import com.clikgate.signing.ContentChecks;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.time.DateTimeException;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/** A send request of this protocol, as read, and the message a send function gets out of it. */
final class SendRequest {
  /** Nine digits of a second are as many as a time holds; more are passed over. */
  private static final Pattern TIME = Pattern.compile("([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\\.[0-9]{1,9})?)[0-9]*(Z|[+-][0-9]{2}:[0-9]{2})");
  /** The content fields of each channel; true for one that must be a text. */
  private static final Map<MessageChannel<?>, Map<String, Boolean>> FIELDS = fields();

  final String id;
  final MessageChannel<?> channel;
  final String customerId;
  final boolean livemode;
  final @Nullable String flowId;
  final @Nullable String stepId;
  final @Nullable String purpose;
  final String expiresAt;
  final long expiresMillis;
  final VariableStyle style;
  final List<FillVariable> variables;
  private final Map<String, @Nullable String> content;
  /** A push's {@code rich} as it was sent; null without one. */
  private final @Nullable Object rich;

  private SendRequest(String id, MessageChannel<?> channel, VariableStyle style, Map<?, ?> given, long expiresMillis, List<FillVariable> variables, Map<String, @Nullable String> content, @Nullable Object rich) {
    this.id = id;
    this.channel = channel;
    this.customerId = (String) given.get("customer_id");
    this.livemode = (Boolean) given.get("livemode");
    this.flowId = textOrNull(given.get("flow_id"));
    this.stepId = textOrNull(given.get("step_id"));
    this.purpose = textOrNull(given.get("purpose"));
    this.expiresAt = (String) given.get("expires_at");
    this.expiresMillis = expiresMillis;
    this.style = style;
    this.variables = variables;
    this.content = content;
    this.rich = rich;
  }

  private static Map<MessageChannel<?>, Map<String, Boolean>> fields() {
    Map<String, Boolean> email = new LinkedHashMap<>();
    email.put("subject", true);
    email.put("from_name", false);
    email.put("html", false);
    email.put("text", false);
    email.put("provider_template_id", false);
    Map<String, Boolean> push = new LinkedHashMap<>();
    push.put("app_id", false);
    push.put("title", true);
    push.put("body", true);
    push.put("image_url", false);
    push.put("deep_link", false);
    Map<MessageChannel<?>, Map<String, Boolean>> out = new HashMap<>();
    out.put(MessageChannel.EMAIL, email);
    out.put(MessageChannel.SMS, Collections.singletonMap("text", true));
    out.put(MessageChannel.PUSH, push);
    return out;
  }

  private static @Nullable String textOrNull(@Nullable Object value) {
    return value instanceof String ? (String) value : null;
  }

  private static boolean isWhole(@Nullable Object value) {
    return value instanceof Integer || value instanceof Long || value instanceof BigInteger;
  }

  /** True for the number 1, however it is written. */
  private static boolean isProtocol(@Nullable Object value) {
    return isWhole(value) ? value.toString().equals("1") : value instanceof BigDecimal && ((BigDecimal) value).compareTo(BigDecimal.ONE) == 0;
  }

  /** The ID of a request, however unreadable the rest is; null for one without an ID, or with something else in its place. */
  static @Nullable String idOf(@Nullable Object value) {
    Object id = value instanceof Map ? ((Map<?, ?>) value).get("id") : null;
    return id instanceof String && Text.isId((String) id) ? (String) id : null;
  }

  private static @Nullable Long millis(@Nullable Object value) {
    if (!(value instanceof String)) return null;
    Matcher match = TIME.matcher((String) value);
    if (!match.matches()) return null;
    try {
      return OffsetDateTime.parse(match.group(1) + match.group(2)).toInstant().toEpochMilli();
    } catch (DateTimeException | ArithmeticException e) {
      return null;
    }
  }

  private static @Nullable List<FillVariable> readVariables(@Nullable Object value) {
    if (!(value instanceof List)) return null;
    List<FillVariable> out = new ArrayList<>();
    for (Object item : (List<?>) value) {
      if (!(item instanceof Map)) return null;
      Map<?, ?> given = (Map<?, ?>) item;
      Object name = given.get("name");
      Object fallback = given.get("fallback");
      boolean server = "server".equals(given.get("source"));
      boolean link = "link".equals(given.get("kind"));
      if (!(name instanceof String) || (fallback != null && !(fallback instanceof String))) return null;
      if ((!server && !"clikgate".equals(given.get("source"))) || (!link && !"text".equals(given.get("kind")))) return null;
      out.add(new FillVariable((String) name, link, server, (String) fallback, server ? null : Filler.plain(given.get("value"))));
    }
    return Collections.unmodifiableList(out);
  }

  /** Reads a request; null when something it needs is missing or unknown. */
  static @Nullable SendRequest read(@Nullable Object value) {
    String id = idOf(value);
    if (id == null) return null;
    Map<?, ?> given = (Map<?, ?>) value;
    MessageChannel<?> channel = MessageChannel.find(given.get("channel"));
    VariableStyle style = VariableStyle.find(given.get("variable_style"));
    if (!isProtocol(given.get("protocol")) || channel == null || style == null) return null;
    // Half of a surrogate pair is no character: what a provider makes of it is anyone's guess
    if (!ContentChecks.isUnicode(value)) return null;
    Object customerId = given.get("customer_id");
    if (!(given.get("livemode") instanceof Boolean) || !(customerId instanceof String) || ((String) customerId).isEmpty()) return null;
    Long expires = millis(given.get("expires_at"));
    List<FillVariable> variables = readVariables(given.get("variables"));
    Object part = given.get(channel.getValue());
    if (expires == null || variables == null || !(part instanceof Map)) return null;
    Map<String, @Nullable String> content = new HashMap<>();
    for (Map.Entry<String, Boolean> field : FIELDS.get(channel).entrySet()) {
      Object text = ((Map<?, ?>) part).get(field.getKey());
      if (text == null ? field.getValue() : !(text instanceof String)) return null;
      content.put(field.getKey(), (String) text);
    }
    return new SendRequest(id, channel, style, given, expires, variables, content, channel == MessageChannel.PUSH ? ((Map<?, ?>) part).get("rich") : null);
  }

  /** What the text rules read as texts. */
  List<@Nullable String> texts() {
    List<@Nullable String> out = new ArrayList<>();
    if (channel == MessageChannel.EMAIL) {
      out.add(content.get("subject"));
      out.add(content.get("from_name"));
      out.add(content.get("text"));
    } else if (channel == MessageChannel.SMS) {
      out.add(content.get("text"));
    } else {
      out.add(content.get("title"));
      out.add(content.get("body"));
    }
    return out;
  }

  @Nullable String html() {
    return content.get("html");
  }

  /** The address a push opens. */
  @Nullable String deepLink() {
    return content.get("deep_link");
  }

  /** The names that the application's values are asked for. */
  List<String> needed() {
    List<String> out = new ArrayList<>();
    for (FillVariable variable : variables) {
      if (variable.server) out.add(variable.name);
    }
    return Collections.unmodifiableList(out);
  }

  private @Nullable String one(Filler filler, String name, FillFormat format) {
    String text = content.get(name);
    return text == null ? null : filler.fill(text, format);
  }

  private String needed(Filler filler, String name, FillFormat format) {
    return filler.fill(String.valueOf(content.get(name)), format);
  }

  /** The channel's content with its variables filled; the filler notes what is missing. */
  Object fill(Filler filler) {
    if (channel == MessageChannel.SMS) return new SmsContent(needed(filler, "text", FillFormat.TEXT));
    if (channel == MessageChannel.PUSH) {
      String title = needed(filler, "title", FillFormat.LINE);
      String body = needed(filler, "body", FillFormat.TEXT);
      RichPush filledRich = RichPush.read(rich, template -> filler.fill(template, FillFormat.LINE));
      return new PushContent(content.get("app_id"), title, body, content.get("image_url"), content.get("deep_link"), filledRich);
    }
    String subject = needed(filler, "subject", FillFormat.LINE);
    String fromName = one(filler, "from_name", FillFormat.LINE);
    String html = one(filler, "html", FillFormat.HTML);
    String text = one(filler, "text", FillFormat.TEXT);
    Map<String, String> headers = new LinkedHashMap<>();
    for (FillVariable variable : variables) {
      if (!variable.link || !variable.name.equals("unsubscribe_url")) continue;
      String link = filler.value(variable.name);
      if (!link.isEmpty()) headers.put("List-Unsubscribe", "<" + link + ">");
    }
    String template = content.get("provider_template_id");
    return new EmailContent(subject, fromName, html, text, template, template == null ? null : filler.all(), headers);
  }

  Message message(@Nullable Object contact, Object filled) {
    if (channel == MessageChannel.SMS) return new SmsMessage(this, contact, (SmsContent) filled);
    if (channel == MessageChannel.PUSH) return new PushMessage(this, contact, (PushContent) filled);
    return new EmailMessage(this, contact, (EmailContent) filled);
  }
}
