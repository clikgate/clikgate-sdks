package com.clikgate.model;

/**
 * Push providers of {@code clikgate.push()}. Providers are plain strings on the wire, so a provider added later works
 * too.
 */
public final class PushProvider {
  /** Apple Push Notification service. */
  public static final String APNS = "apns";
  /** Firebase Cloud Messaging. */
  public static final String FCM = "fcm";

  private PushProvider() {}
}
