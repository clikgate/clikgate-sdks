package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** An app's push sending status ({@code push().getSendingStatus(…)}): both switches, the keys and the devices. */
public final class PushSendingStatus extends WireObject {
  public PushSendingStatus(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code push_sending_status} */
  public @Nullable String getObject() {
    return string("object");
  }

  public @Nullable String getAppId() {
    return string("app_id");
  }

  /** Clikgate sends the app's flow push messages. */
  public boolean isClikgateSends() {
    return Boolean.TRUE.equals(bool("clikgate_sends"));
  }

  /** Clikgate's uninstall checks use the same keys. */
  public boolean isUninstallChecks() {
    return Boolean.TRUE.equals(bool("uninstall_checks"));
  }

  /** The stored keys, status only (never the key). */
  public List<PushCredentialState> getCredentials() {
    return objects("credentials", PushCredentialState::new);
  }

  /** The app has a key for this mode that isn't marked invalid, so sending can be turned on. */
  public boolean canTurnOn() {
    return Boolean.TRUE.equals(bool("can_turn_on"));
  }

  public long getDevicesWithToken() {
    return longOrZero("devices_with_token");
  }

  /** When the stored device tokens are deleted (RFC 3339), or null while a switch is on. */
  public @Nullable String getTokensDeleteAt() {
    return string("tokens_delete_at");
  }

  /** Push messages of the last 7 days. */
  public PushDeliveryCounts getLast7Days() {
    return new PushDeliveryCounts(map("last_7_days"));
  }

  public boolean isLivemode() {
    return Boolean.TRUE.equals(bool("livemode"));
  }
}
