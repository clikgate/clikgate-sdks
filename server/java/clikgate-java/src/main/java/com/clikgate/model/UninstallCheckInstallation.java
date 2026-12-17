package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * One installation of an {@link UninstallCheckRequest}. {@link #getAnswered()} and {@link #getResult()} come from
 * {@code installations().getCheckRequest(…)}; the webhook carries the installation ID only. {@code toString()} leaves
 * the installation ID out.
 */
public final class UninstallCheckInstallation extends WireObject {
  public UninstallCheckInstallation(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getInstallationId() {
    return string("installation_id");
  }

  /** Whether your server answered for this installation (null on the webhook). */
  public @Nullable Boolean getAnswered() {
    return bool("answered");
  }

  /**
   * {@code unregistered}, {@code still_installed}, {@code no_push_token} or {@code no_answer}; null while waiting (and on
   * the webhook). A string: new values may be added.
   */
  public @Nullable String getResult() {
    return string("result");
  }

  @Override
  public String toString() {
    return "UninstallCheckInstallation" + PushResultOutcome.redacted(toMap());
  }
}
