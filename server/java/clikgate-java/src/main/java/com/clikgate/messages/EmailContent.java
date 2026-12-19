package com.clikgate.messages;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The filled content of an email. */
public final class EmailContent {
  private final String subject;
  private final @Nullable String fromName;
  private final @Nullable String html;
  private final @Nullable String text;
  private final @Nullable String providerTemplateId;
  private final @Nullable Map<String, String> templateData;
  private final Map<String, String> headers;

  EmailContent(
      String subject, @Nullable String fromName, @Nullable String html, @Nullable String text, @Nullable String providerTemplateId, @Nullable Map<String, String> templateData, Map<String, String> headers) {
    this.subject = subject;
    this.fromName = fromName;
    this.html = html;
    this.text = text;
    this.providerTemplateId = providerTemplateId;
    this.templateData = templateData == null ? null : Collections.unmodifiableMap(templateData);
    this.headers = Collections.unmodifiableMap(headers);
  }

  public String getSubject() {
    return subject;
  }

  /** The sender's name your team wrote, or null; the address is your own. */
  public @Nullable String getFromName() {
    return fromName;
  }

  /** The filled HTML, its values escaped. */
  public @Nullable String getHtml() {
    return html;
  }

  public @Nullable String getText() {
    return text;
  }

  /** The ID of a template at your provider, instead of {@link #getHtml()}. */
  public @Nullable String getProviderTemplateId() {
    return providerTemplateId;
  }

  /** With a {@link #getProviderTemplateId()}: every variable by name, for the template, which must escape it. Else null. */
  public @Nullable Map<String, String> getTemplateData() {
    return templateData;
  }

  /** Headers to set on the email: {@code List-Unsubscribe}, when the message has an unsubscribe link. */
  public Map<String, String> getHeaders() {
    return headers;
  }

  Map<String, @Nullable Object> toMap() {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("subject", subject);
    out.put("from_name", fromName);
    out.put("html", html);
    out.put("text", text);
    out.put("provider_template_id", providerTemplateId);
    out.put("template_data", templateData);
    out.put("headers", headers);
    return out;
  }

  /** Nothing of the content: this is what ends up in a log. */
  @Override
  public String toString() {
    return "EmailContent{…}";
  }
}
