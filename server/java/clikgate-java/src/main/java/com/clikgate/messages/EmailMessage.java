package com.clikgate.messages;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** An email to send. */
public final class EmailMessage extends Message {
  private final EmailContent email;

  EmailMessage(SendRequest request, @Nullable Object contact, EmailContent email) {
    super(request, contact);
    this.email = email;
  }

  public EmailContent getEmail() {
    return email;
  }

  @Override
  Map<String, @Nullable Object> contentMap() {
    return email.toMap();
  }
}
