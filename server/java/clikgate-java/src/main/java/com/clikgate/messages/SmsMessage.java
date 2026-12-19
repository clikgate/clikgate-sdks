package com.clikgate.messages;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** An SMS to send. */
public final class SmsMessage extends Message {
  private final SmsContent sms;

  SmsMessage(SendRequest request, @Nullable Object contact, SmsContent sms) {
    super(request, contact);
    this.sms = sms;
  }

  public SmsContent getSms() {
    return sms;
  }

  @Override
  Map<String, @Nullable Object> contentMap() {
    return sms.toMap();
  }
}
