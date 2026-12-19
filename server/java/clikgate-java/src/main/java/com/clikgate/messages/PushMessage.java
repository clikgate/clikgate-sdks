package com.clikgate.messages;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A push notification to send. */
public final class PushMessage extends Message {
  private final PushContent push;

  PushMessage(SendRequest request, @Nullable Object contact, PushContent push) {
    super(request, contact);
    this.push = push;
  }

  public PushContent getPush() {
    return push;
  }

  @Override
  Map<String, @Nullable Object> contentMap() {
    return push.toMap();
  }
}
