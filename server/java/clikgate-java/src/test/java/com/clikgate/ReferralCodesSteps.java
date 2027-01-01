package com.clikgate;

import com.clikgate.http.RequestOptions;
import com.clikgate.model.ReferralCode;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The {@code referral_codes.*} calls of the conformance runner. */
final class ReferralCodesSteps {
  private ReferralCodesSteps() {}

  @SuppressWarnings("unchecked")
  private static Map<String, Object> map(@Nullable Object o) {
    return o instanceof Map ? (Map<String, Object>) o : new LinkedHashMap<String, Object>();
  }

  private static @Nullable String str(Map<String, Object> m, String key) {
    Object v = m.get(key);
    return v == null ? null : String.valueOf(v);
  }

  private static List<String> strings(@Nullable Object o) {
    List<String> out = new ArrayList<>();
    if (o instanceof List) {
      for (Object x : (List<?>) o) {
        out.add(String.valueOf(x));
      }
    }
    return out;
  }

  private static @Nullable Integer intOrNull(@Nullable Object o) {
    return o == null ? null : Integer.valueOf(((Number) o).intValue());
  }

  static @Nullable ReferralCodeOwner owner(@Nullable Object raw) {
    if (raw == null) {
      return null;
    }
    Map<String, Object> o = map(raw);
    String type = str(o, "type");
    if (o.containsKey("customer_id")) {
      return ReferralCodeOwner.customer(str(o, "customer_id"), str(o, "display_name"));
    }
    if (o.get("partner_id") != null) {
      return ReferralCodeOwner.partner(str(o, "partner_id"));
    }
    if (o.get("name") != null) {
      return ReferralCodeOwner.campaign(str(o, "name"));
    }
    if ("campaign".equals(type)) {
      return ReferralCodeOwner.campaignReferrer(str(o, "referrer_id"));
    }
    return ReferralCodeOwner.referrer(str(o, "referrer_id"));
  }

  private static CreateReferralCodeParams create(Map<String, Object> p) {
    CreateReferralCodeParams.Builder b = CreateReferralCodeParams.builder();
    if (p.containsKey("program_id")) b.programId(str(p, "program_id"));
    ReferralCodeOwner owner = owner(p.get("owner"));
    if (owner != null) b.owner(owner);
    b.code(str(p, "code")).maxUses(intOrNull(p.get("max_uses"))).label(str(p, "label"));
    if (Boolean.TRUE.equals(p.get("generate"))) b.generate(true);
    Object from = p.get("valid_from");
    if (from instanceof Instant) b.validFrom((Instant) from); else b.validFromRfc3339(str(p, "valid_from"));
    Object until = p.get("valid_until");
    if (until instanceof Instant) b.validUntil((Instant) until); else b.validUntilRfc3339(str(p, "valid_until"));
    if (p.containsKey("platforms")) b.platforms(strings(p.get("platforms")));
    if (p.containsKey("countries")) b.countries(strings(p.get("countries")));
    return b.build();
  }

  private static UpdateReferralCodeParams update(Map<String, Object> p) {
    UpdateReferralCodeParams.Builder b = UpdateReferralCodeParams.builder();
    if (p.containsKey("owner")) b.owner(owner(p.get("owner")));
    if (p.containsKey("valid_from")) {
      Object v = p.get("valid_from");
      if (v instanceof Instant) b.validFrom((Instant) v); else b.validFromRfc3339(str(p, "valid_from"));
    }
    if (p.containsKey("valid_until")) {
      Object v = p.get("valid_until");
      if (v instanceof Instant) b.validUntil((Instant) v); else b.validUntilRfc3339(str(p, "valid_until"));
    }
    if (p.containsKey("max_uses")) b.maxUses(intOrNull(p.get("max_uses")));
    if (p.containsKey("platforms")) b.platforms(strings(p.get("platforms")));
    if (p.containsKey("countries")) b.countries(strings(p.get("countries")));
    if (p.containsKey("label")) b.label(str(p, "label"));
    if (p.containsKey("code")) b.code(str(p, "code"));
    if (p.containsKey("program_id")) b.programId(str(p, "program_id"));
    return b.build();
  }

  private static ListReferralCodesParams query(Map<String, Object> p) {
    return ListReferralCodesParams.builder()
        .programId(str(p, "program_id"))
        .origin(str(p, "origin"))
        .status(str(p, "status"))
        .ownerType(str(p, "owner_type"))
        .referrerId(str(p, "referrer_id"))
        .partnerId(str(p, "partner_id"))
        .q(str(p, "q"))
        .limit(intOrNull(p.get("limit")))
        .startingAfter(str(p, "starting_after"))
        .endingBefore(str(p, "ending_before"))
        .build();
  }

  static @Nullable Object step(Clikgate client, String call, Map<String, Object> a, RequestOptions ro) {
    Map<String, Object> p = map(a.get("params"));
    String codeId = str(a, "code_id");
    ReferralCodes codes = client.referralCodes();
    switch (call) {
      case "referral_codes.create":
        return codes.create(create(p), ro);
      case "referral_codes.list":
        {
          List<Object> items = new ArrayList<>();
          Object max = a.get("max_items");
          for (ReferralCode c : codes.list(query(p), ro)) {
            items.add(c.toMap());
            if (max != null && items.size() >= ((Number) max).intValue()) {
              break;
            }
          }
          return Collections.singletonMap("items", items);
        }
      case "referral_codes.list_page":
        return codes.listPage(query(p), ro);
      case "referral_codes.get":
        return codes.get(codeId, ro);
      case "referral_codes.update":
        return codes.update(codeId, update(p), ro);
      case "referral_codes.disable":
        return codes.disable(codeId, ro);
      case "referral_codes.enable":
        return codes.enable(codeId, ro);
      case "referral_codes.check":
        return codes.check(str(a, "code"), ro);
      case "referral_codes.suggest":
        return codes.suggest(ro);
      default:
        throw new IllegalStateException("runner: unknown call " + call);
    }
  }
}
