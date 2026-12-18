package com.clikgate;

import org.jspecify.annotations.Nullable;

/**
 * Options of {@link Push#updateSending}: only the settings you set change; at least one is required.
 *
 * <pre>{@code
 * clikgate.push().updateSending(appId, UpdatePushSendingParams.builder().clikgateSends(true).build());
 * }</pre>
 */
public final class UpdatePushSendingParams {
  final @Nullable Boolean clikgateSends;

  private UpdatePushSendingParams(Builder b) {
    this.clikgateSends = b.clikgateSends;
  }

  public static Builder builder() {
    return new Builder();
  }

  @Override
  public String toString() {
    return "UpdatePushSendingParams{clikgateSends=" + clikgateSends + "}";
  }

  /** Builder for {@link UpdatePushSendingParams}. */
  public static final class Builder {
    private @Nullable Boolean clikgateSends;

    Builder() {}

    /**
     * Clikgate sends the app's flow push messages with its uploaded push keys. Turning it on needs a stored key that
     * isn't marked invalid ({@code 400 push_credentials_missing} otherwise).
     */
    public Builder clikgateSends(@Nullable Boolean clikgateSends) {
      this.clikgateSends = clikgateSends;
      return this;
    }

    public UpdatePushSendingParams build() {
      return new UpdatePushSendingParams(this);
    }
  }
}
