package com.clikgate;

import com.clikgate.internal.Dates;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The changes of {@link ReferralCodes#update(String, UpdateReferralCodeParams)}. Only the fields you set are sent;
 * {@code validFrom(null)}, {@code validUntil(null)}, {@code maxUses(null)} and {@code label(null)} send null and clear
 * them. {@code code} and {@code programId} change only before the code's first use.
 *
 * <pre>{@code
 * UpdateReferralCodeParams.builder().maxUses(1000).validUntil(null).build();
 * }</pre>
 */
public final class UpdateReferralCodeParams {
  private final Map<String, @Nullable Object> body;

  private UpdateReferralCodeParams(Map<String, @Nullable Object> body) {
    this.body = body;
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, @Nullable Object> wire() {
    Map<String, @Nullable Object> m = new LinkedHashMap<>();
    for (Map.Entry<String, @Nullable Object> e : body.entrySet()) {
      Object v = e.getValue();
      m.put(e.getKey(), v instanceof ReferralCodeOwner ? ((ReferralCodeOwner) v).wire() : v);
    }
    return m;
  }

  @Override
  public String toString() {
    return "UpdateReferralCodeParams{…}";
  }

  /** Builder for {@link UpdateReferralCodeParams}. */
  public static final class Builder {
    private final Map<String, @Nullable Object> body = new LinkedHashMap<>();

    Builder() {}

    /** A new owner. */
    public Builder owner(ReferralCodeOwner owner) {
      body.put("owner", owner);
      return this;
    }

    /** When the code starts working; null clears it. */
    public Builder validFrom(@Nullable Instant validFrom) {
      body.put("valid_from", validFrom == null ? null : Dates.format(validFrom));
      return this;
    }

    /** When the code starts working, as an RFC 3339 string (sent unchanged); null clears it. */
    public Builder validFromRfc3339(@Nullable String validFrom) {
      body.put("valid_from", validFrom);
      return this;
    }

    /** When the code stops working; null clears it. */
    public Builder validUntil(@Nullable Instant validUntil) {
      body.put("valid_until", validUntil == null ? null : Dates.format(validUntil));
      return this;
    }

    /** When the code stops working, as an RFC 3339 string (sent unchanged); null clears it. */
    public Builder validUntilRfc3339(@Nullable String validUntil) {
      body.put("valid_until", validUntil);
      return this;
    }

    /** How many times the code can be used, 1 to 10,000,000; null removes the limit. */
    public Builder maxUses(@Nullable Integer maxUses) {
      body.put("max_uses", maxUses);
      return this;
    }

    /** {@code ios}, {@code android}, {@code web}; empty for every platform. */
    public Builder platforms(List<String> platforms) {
      body.put("platforms", new ArrayList<String>(platforms));
      return this;
    }

    /** {@code ios}, {@code android}, {@code web}; none for every platform. */
    public Builder platforms(String... platforms) {
      return platforms(Arrays.asList(platforms));
    }

    /** ISO 3166-1 alpha-2 country codes; empty for every country. */
    public Builder countries(List<String> countries) {
      body.put("countries", new ArrayList<String>(countries));
      return this;
    }

    /** ISO 3166-1 alpha-2 country codes; none for every country. */
    public Builder countries(String... countries) {
      return countries(Arrays.asList(countries));
    }

    /** Your own name for the code, up to 80 characters; null clears it. */
    public Builder label(@Nullable String label) {
      body.put("label", label);
      return this;
    }

    /** A new code (only before its first use). */
    public Builder code(String code) {
      body.put("code", code);
      return this;
    }

    /** Move the code to another programme (only before its first use; the owner must be in that programme too). */
    public Builder programId(String programId) {
      body.put("program_id", programId);
      return this;
    }

    public UpdateReferralCodeParams build() {
      return new UpdateReferralCodeParams(new LinkedHashMap<>(body));
    }
  }
}
