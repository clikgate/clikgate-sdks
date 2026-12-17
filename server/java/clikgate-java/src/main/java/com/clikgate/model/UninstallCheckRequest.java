package com.clikgate.model;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Installations for your server to check with its own silent push ({@code object} {@code uninstall_check_request}):
 * from the {@code installation.uninstall_check_requested} webhook ({@code event.asUninstallCheckRequest()}) or
 * {@code installations().getCheckRequest(…)}. Installation IDs only, never device tokens or customer IDs. Answer each
 * installation with {@link #getId()} as the check request ID before {@link #getRespondBy()}. Fields the webhook doesn't
 * carry ({@code status}, {@code reason}, {@code sent_at}, {@code installations_count}, {@code answered_count}) are null
 * there. {@code toString()} leaves the installation IDs out.
 */
public final class UninstallCheckRequest extends WireObject {
  private static final String[] NULLABLE = {"status", "reason", "sent_at", "installations_count", "answered_count"};

  public UninstallCheckRequest(@Nullable Map<String, ?> fields) {
    super(withNullables(fields));
  }

  /** Fields only {@code getCheckRequest} gives are always there: null when the payload leaves them out. */
  private static Map<String, @Nullable Object> withNullables(@Nullable Map<String, ?> fields) {
    Map<String, @Nullable Object> m = fields == null ? new LinkedHashMap<>() : new LinkedHashMap<String, @Nullable Object>(fields);
    for (String k : NULLABLE) {
      if (!m.containsKey(k)) {
        m.put(k, null);
      }
    }
    return m;
  }

  /** The request ID ({@code ucr_…}): send it as the check request ID with each answer. */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getAppId() {
    return string("app_id");
  }

  /** {@code ios} or {@code android}. */
  public @Nullable String getPlatform() {
    return string("platform");
  }

  /** Answer before this time (24 hours after it was sent). */
  public @Nullable Instant getRespondBy() {
    return instant("respond_by");
  }

  public List<UninstallCheckInstallation> getInstallations() {
    return objects("installations", UninstallCheckInstallation::new);
  }

  /** {@code open}, {@code answered}, {@code partly_answered} or {@code unanswered}; null on the webhook. */
  public @Nullable String getStatus() {
    return string("status");
  }

  /** {@code schedule} or {@code referral_hold}; null on the webhook. */
  public @Nullable String getReason() {
    return string("reason");
  }

  /** Null on the webhook. */
  public @Nullable Instant getSentAt() {
    return instant("sent_at");
  }

  /** Null on the webhook. */
  public @Nullable Integer getInstallationsCount() {
    return intNumber("installations_count");
  }

  /** Null on the webhook. */
  public @Nullable Integer getAnsweredCount() {
    return intNumber("answered_count");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }

  @Override
  public String toString() {
    Map<String, @Nullable Object> shown = new LinkedHashMap<>(toMap());
    if (shown.containsKey("installations")) {
      List<Object> installations = new ArrayList<>();
      for (UninstallCheckInstallation i : getInstallations()) {
        installations.add(PushResultOutcome.redacted(i.toMap()));
      }
      shown.put("installations", installations);
    }
    return "UninstallCheckRequest" + shown;
  }
}
