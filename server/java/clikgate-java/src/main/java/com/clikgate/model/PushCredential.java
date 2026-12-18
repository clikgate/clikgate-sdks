package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * An app's stored push key: which key it is and whether it works, never the key itself ({@code push().setApnsCredentials},
 * {@code setFcmCredentials}, {@code listCredentials} and {@code event.asPushCredential()}).
 */
public final class PushCredential extends WireObject {
  public PushCredential(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getId() {
    return string("id");
  }

  /** {@code push_credential} */
  public @Nullable String getObject() {
    return string("object");
  }

  public @Nullable String getAppId() {
    return string("app_id");
  }

  /** {@code apns} or {@code fcm} ({@link PushProvider}). */
  public @Nullable String getProvider() {
    return string("provider");
  }

  /** {@code untested}, {@code valid} or {@code invalid}. */
  public @Nullable String getStatus() {
    return string("status");
  }

  public @Nullable String getApnsKeyId() {
    return string("apns_key_id");
  }

  public @Nullable String getApnsTeamId() {
    return string("apns_team_id");
  }

  /** The app's bundle ID. */
  public @Nullable String getApnsTopic() {
    return string("apns_topic");
  }

  /** {@code production} or {@code sandbox}. */
  public @Nullable String getApnsEnvironment() {
    return string("apns_environment");
  }

  public @Nullable String getFcmProjectId() {
    return string("fcm_project_id");
  }

  /** The service account's address (never a person's). */
  public @Nullable String getFcmClientEmail() {
    return string("fcm_client_email");
  }

  public @Nullable String getLastTestedAt() {
    return string("last_tested_at");
  }

  /** What Apple or Firebase answered the last time the key failed, or null. */
  public @Nullable String getLastError() {
    return string("last_error");
  }

  public @Nullable String getCreatedAt() {
    return string("created_at");
  }

  public @Nullable String getUpdatedAt() {
    return string("updated_at");
  }

  public boolean isLivemode() {
    return Boolean.TRUE.equals(bool("livemode"));
  }
}
