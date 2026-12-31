package com.clikgate.messages;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * What a rich push carries for the app's rich push add-on, from {@link RichPush#data(Message)}. It holds your customer's
 * values: {@code toString()} shows none of it.
 */
public final class RichPushData {
  private final Map<String, String> data;
  private final boolean dataOnly;
  private final Map<String, Object> aps;
  private final Map<String, Object> cg;
  private final Map<String, Object> apns;
  private final String collapseId;
  private final @Nullable Long expiresAt;

  RichPushData(Map<String, String> data, boolean dataOnly, Map<String, Object> aps, Map<String, Object> cg, String collapseId, @Nullable Long expiresAt) {
    this.data = Collections.unmodifiableMap(data);
    this.dataOnly = dataOnly;
    this.aps = Collections.unmodifiableMap(aps);
    this.cg = Collections.unmodifiableMap(cg);
    Map<String, Object> both = new LinkedHashMap<>();
    both.put("aps", this.aps);
    both.put("cg", this.cg);
    this.apns = Collections.unmodifiableMap(both);
    this.collapseId = collapseId;
    this.expiresAt = expiresAt;
  }

  /** The add-on's data fields, every value a text: add them to the push's data (FCM, and Android's). */
  public Map<String, String> getData() {
    return data;
  }

  /**
   * True: send Android a data message (no notification), as every Android device of the person can draw the design.
   * False: send Android the plain alert.
   */
  public boolean isDataOnly() {
    return dataOnly;
  }

  /** The keys an APNs payload adds: {@code aps} (to merge into its {@code aps}) and {@code cg} (its {@code cg} object). */
  public Map<String, Object> getApns() {
    return apns;
  }

  /** The keys to add to an APNs payload's {@code aps}: {@code mutable-content}, {@code category} and {@code thread-id}. */
  public Map<String, Object> getAps() {
    return aps;
  }

  /** The APNs payload's {@code cg} object. */
  public Map<String, Object> getCg() {
    return cg;
  }

  /** The APNs collapse ID (the push's group): a later push of the same group replaces this one. */
  public String getCollapseId() {
    return collapseId;
  }

  /** When the phone no longer shows the design, in Unix seconds; null without one. */
  public @Nullable Long getExpiresAt() {
    return expiresAt;
  }

  /** Nothing of the data: this is what ends up in a log. */
  @Override
  public String toString() {
    return "RichPushData{…}";
  }
}
