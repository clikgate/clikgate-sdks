package com.clikgate;

import com.clikgate.internal.Dates;
import com.clikgate.internal.ErrorMapper;
import com.clikgate.internal.Requester;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The fields of {@link ReferralCodes#create(CreateReferralCodeParams)}: {@code programId} and {@code owner} are
 * required, and either a typed {@code code} or {@code generate(true)}. Only the fields you set are sent.
 *
 * <pre>{@code
 * CreateReferralCodeParams.builder().programId(programId).owner(ReferralCodeOwner.customer(user.getId())).code("LAGOSFAIR").maxUses(500).build();
 * }</pre>
 */
public final class CreateReferralCodeParams {
  private final @Nullable String programId;
  private final @Nullable ReferralCodeOwner owner;
  private final Map<String, Object> fields;

  private CreateReferralCodeParams(Builder b) {
    programId = b.programId;
    owner = b.owner;
    fields = new LinkedHashMap<>(b.fields);
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, Object> wire() {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("program_id", Requester.requireId(programId, "program_id"));
    ReferralCodeOwner o = owner;
    if (o == null) {
      throw ErrorMapper.local("invalid_argument", "owner is required.", "owner");
    }
    m.put("owner", o.wire());
    m.putAll(fields);
    return m;
  }

  @Override
  public String toString() {
    return "CreateReferralCodeParams{…}";
  }

  /** Builder for {@link CreateReferralCodeParams}. */
  public static final class Builder {
    private @Nullable String programId;
    private @Nullable ReferralCodeOwner owner;
    private final Map<String, Object> fields = new LinkedHashMap<>();

    Builder() {}

    private Builder put(String key, @Nullable Object value) {
      if (value == null) {
        fields.remove(key);
      } else {
        fields.put(key, value);
      }
      return this;
    }

    /** Required: the referral programme ({@code rpg_…}). */
    public Builder programId(String programId) {
      this.programId = programId;
      return this;
    }

    /** Required: who owns the code. */
    public Builder owner(ReferralCodeOwner owner) {
      this.owner = owner;
      return this;
    }

    /** The code: 4-20 letters and digits, any case (the API keeps it in upper case). */
    public Builder code(@Nullable String code) {
      return put("code", code);
    }

    /** True for an 8-character code made by Clikgate (instead of {@code code}). */
    public Builder generate(boolean generate) {
      return put("generate", generate ? Boolean.TRUE : null);
    }

    /** When the code starts working. */
    public Builder validFrom(@Nullable Instant validFrom) {
      return put("valid_from", validFrom == null ? null : Dates.format(validFrom));
    }

    /** When the code starts working, as an RFC 3339 string (sent unchanged). */
    public Builder validFromRfc3339(@Nullable String validFrom) {
      return put("valid_from", validFrom);
    }

    /** When the code stops working. */
    public Builder validUntil(@Nullable Instant validUntil) {
      return put("valid_until", validUntil == null ? null : Dates.format(validUntil));
    }

    /** When the code stops working, as an RFC 3339 string (sent unchanged). */
    public Builder validUntilRfc3339(@Nullable String validUntil) {
      return put("valid_until", validUntil);
    }

    /** How many times the code can be used, 1 to 10,000,000 (default: no limit). */
    public Builder maxUses(@Nullable Integer maxUses) {
      return put("max_uses", maxUses);
    }

    /** {@code ios}, {@code android}, {@code web}; empty for every platform. */
    public Builder platforms(@Nullable List<String> platforms) {
      return put("platforms", platforms == null ? null : new ArrayList<String>(platforms));
    }

    /** {@code ios}, {@code android}, {@code web}; none for every platform. */
    public Builder platforms(String... platforms) {
      return platforms(Arrays.asList(platforms));
    }

    /** ISO 3166-1 alpha-2 country codes; empty for every country. */
    public Builder countries(@Nullable List<String> countries) {
      return put("countries", countries == null ? null : new ArrayList<String>(countries));
    }

    /** ISO 3166-1 alpha-2 country codes; none for every country. */
    public Builder countries(String... countries) {
      return countries(Arrays.asList(countries));
    }

    /** Your own name for the code, up to 80 characters. */
    public Builder label(@Nullable String label) {
      return put("label", label);
    }

    public CreateReferralCodeParams build() {
      return new CreateReferralCodeParams(this);
    }
  }
}
