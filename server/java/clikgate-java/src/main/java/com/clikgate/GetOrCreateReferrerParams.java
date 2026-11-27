package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The parameters of {@link Referrals#getOrCreateReferrer(String, GetOrCreateReferrerParams)} and
 * {@link Referrals#getOrCreateDefaultReferrer(GetOrCreateReferrerParams)}.
 *
 * <pre>{@code
 * GetOrCreateReferrerParams.builder().customerId(user.getId()).displayName("Ada").build();
 * }</pre>
 */
public final class GetOrCreateReferrerParams {
  final @Nullable String customerId;
  final @Nullable String displayName;
  final @Nullable String externalCode;
  final @Nullable String code;
  final @Nullable String appId;

  private GetOrCreateReferrerParams(Builder b) {
    customerId = b.customerId;
    displayName = b.displayName;
    externalCode = b.externalCode;
    code = b.code;
    appId = b.appId;
  }

  /** Only the customer ID. */
  public static GetOrCreateReferrerParams of(String customerId) {
    return builder().customerId(customerId).build();
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, Object> wire() {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("customer_user_id", com.clikgate.internal.Requester.requireId(customerId, "customer_id"));
    if (appId != null) {
      m.put("app_id", com.clikgate.internal.Requester.requireId(appId, "app_id"));
    }
    if (displayName != null) {
      m.put("display_name", displayName);
    }
    if (externalCode != null) {
      m.put("external_code", externalCode);
    }
    if (code != null) {
      m.put("code", code);
    }
    return m;
  }

  /** Builder for {@link GetOrCreateReferrerParams}. */
  public static final class Builder {
    private @Nullable String customerId;
    private @Nullable String displayName;
    private @Nullable String externalCode;
    private @Nullable String code;
    private @Nullable String appId;

    Builder() {}

    /**
     * The app the referrer's link opens (one of the programme's apps; {@code unknown_app} otherwise). With the default
     * programme, that app's own default programme is used when it has one.
     */
    public Builder appId(@Nullable String appId) {
      this.appId = appId;
      return this;
    }

    /** The referral code to give a new referrer (default: one Clikgate makes up). An existing referrer keeps theirs. */
    public Builder code(@Nullable String code) {
      this.code = code;
      return this;
    }

    /** Required: your signed-in user's ID (never a value read from the request). */
    public Builder customerId(String customerId) {
      this.customerId = customerId;
      return this;
    }

    /** The name shown to the people they refer. */
    public Builder displayName(@Nullable String displayName) {
      this.displayName = displayName;
      return this;
    }

    /** Your own code for this referrer. */
    public Builder externalCode(@Nullable String externalCode) {
      this.externalCode = externalCode;
      return this;
    }

    public GetOrCreateReferrerParams build() {
      return new GetOrCreateReferrerParams(this);
    }
  }
}
