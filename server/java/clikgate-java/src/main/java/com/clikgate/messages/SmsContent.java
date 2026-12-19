package com.clikgate.messages;

import java.util.Collections;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The filled content of an SMS. */
public final class SmsContent {
  private final String text;

  SmsContent(String text) {
    this.text = text;
  }

  public String getText() {
    return text;
  }

  Map<String, @Nullable Object> toMap() {
    return Collections.<String, @Nullable Object>singletonMap("text", text);
  }

  /** Nothing of the content: this is what ends up in a log. */
  @Override
  public String toString() {
    return "SmsContent{…}";
  }
}
