package com.clikgate;

import com.clikgate.http.RequestOptions;
import com.clikgate.model.DeliveryFailReason;
import com.clikgate.model.RejectReason;
import com.clikgate.model.WireObject;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The {@code creator_programme.*} calls of the conformance runner. */
final class CreatorProgrammeSteps {
  private CreatorProgrammeSteps() {}

  @SuppressWarnings("unchecked")
  private static Map<String, Object> map(@Nullable Object o) {
    return o instanceof Map ? (Map<String, Object>) o : new LinkedHashMap<String, Object>();
  }

  private static @Nullable String str(Map<String, Object> m, String key) {
    Object v = m.get(key);
    return v == null ? null : String.valueOf(v);
  }

  private static @Nullable Integer intOrNull(@Nullable Object o) {
    return o == null ? null : Integer.valueOf(((Number) o).intValue());
  }

  private static @Nullable Long longOrNull(@Nullable Object o) {
    return o == null ? null : Long.valueOf(((Number) o).longValue());
  }

  private static Map<String, Object> items(Iterable<? extends WireObject> it, @Nullable Object max) {
    List<Object> out = new ArrayList<>();
    for (WireObject w : it) {
      out.add(w.toMap());
      if (max != null && out.size() >= ((Number) max).intValue()) {
        break;
      }
    }
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("items", out);
    return m;
  }

  private static ListCreatorEarningsParams earnings(Map<String, Object> p) {
    return ListCreatorEarningsParams.builder()
        .status(str(p, "status"))
        .partnerId(str(p, "partner_id"))
        .rewardType(str(p, "reward_type"))
        .limit(intOrNull(p.get("limit")))
        .startingAfter(str(p, "starting_after"))
        .endingBefore(str(p, "ending_before"))
        .build();
  }

  private static ListCreatorsParams creators(Map<String, Object> p) {
    return ListCreatorsParams.builder()
        .status(str(p, "status"))
        .search(str(p, "search"))
        .groupId(str(p, "group_id"))
        .limit(intOrNull(p.get("limit")))
        .startingAfter(str(p, "starting_after"))
        .endingBefore(str(p, "ending_before"))
        .build();
  }

  private static @Nullable List<CreatorMilestoneInput> milestones(@Nullable Object o) {
    if (!(o instanceof List)) {
      return null;
    }
    List<CreatorMilestoneInput> out = new ArrayList<>();
    for (Object item : (List<?>) o) {
      Map<String, Object> m = map(item);
      Map<String, Object> r = map(m.get("reward"));
      CreatorMilestoneRewardInput reward = m.get("reward") == null
          ? null
          : CreatorMilestoneRewardInput.builder()
              .type(str(r, "type"))
              .label(str(r, "label"))
              .rewardKey(str(r, "reward_key"))
              .quantity(longOrNull(r.get("quantity")))
              .valueMinor(longOrNull(r.get("value_minor")))
              .delivery(str(r, "delivery"))
              .build();
      out.add(CreatorMilestoneInput.builder()
          .id(str(m, "id"))
          .trigger(str(m, "trigger"))
          .goalKey(str(m, "goal_key"))
          .count(longOrNull(m.get("count")))
          .amountMinor(longOrNull(m.get("amount_minor")))
          .reward(reward)
          .build());
    }
    return out;
  }

  @SuppressWarnings("unchecked")
  static @Nullable Object step(Clikgate client, String call, Map<String, Object> a, RequestOptions ro) {
    Map<String, Object> p = map(a.get("params"));
    String program = str(a, "program_id");
    String earning = str(a, "earning_id");
    String partner = str(a, "partner_id");
    CreatorProgramme cp = client.creatorProgramme();
    switch (call) {
      case "creator_programme.list_earnings":
        return items(cp.listEarnings(program, earnings(p), ro), a.get("max_items"));
      case "creator_programme.list_earnings_page":
        return cp.listEarningsPage(program, earnings(p), ro);
      case "creator_programme.list_creators":
        return items(cp.listCreators(program, creators(p), ro), a.get("max_items"));
      case "creator_programme.list_creators_page":
        return cp.listCreatorsPage(program, creators(p), ro);
      case "creator_programme.get_creator":
        return cp.getCreator(program, partner, ro);
      case "creator_programme.add_creator":
        return cp.addCreator(
            program,
            AddCreatorParams.builder()
                .displayName(str(p, "display_name"))
                .email(str(p, "email"))
                .handles(p.get("handles") == null ? null : (List<String>) p.get("handles"))
                .code(str(p, "code"))
                .sendInvitation((Boolean) p.get("send_invitation"))
                .groupId(str(p, "group_id"))
                .externalUserId(str(p, "external_user_id"))
                .build(),
            ro);
      case "creator_programme.approve":
        return cp.approve(program, earning, ro);
      case "creator_programme.reject":
        return cp.reject(program, earning, RejectEarningParams.builder().reasonCode(str(p, "reason_code")).note(str(p, "note")).build(), ro);
      case "creator_programme.hold":
        return cp.hold(
            program,
            earning,
            HoldEarningParams.builder().days(intOrNull(p.get("days"))).reasonCode(str(p, "reason_code")).note(str(p, "note")).build(),
            ro);
      case "creator_programme.reverse":
        return cp.reverse(program, earning, ReverseEarningParams.builder().reasonCode(str(p, "reason_code")).note(str(p, "note")).build(), ro);
      case "creator_programme.mark_delivered":
        return cp.markDelivered(program, earning, MarkDeliveredParams.builder().reference(str(p, "reference")).build(), ro);
      case "creator_programme.mark_delivery_failed":
        return cp.markDeliveryFailed(program, earning, MarkDeliveryFailedParams.builder().reason(str(p, "reason")).note(str(p, "note")).build(), ro);
      case "creator_programme.retry_delivery":
        return cp.retryDelivery(program, earning, ro);
      case "creator_programme.mark_given":
        return cp.markGiven(program, earning, MarkDeliveredParams.builder().reference(str(p, "reference")).build(), ro);
      case "creator_programme.link_user":
        return cp.linkUser(
            program, partner, LinkCreatorUserParams.builder().externalUserId(str(p, "external_user_id")).personId(str(p, "person_id")).build(), ro);
      case "creator_programme.unlink_user":
        return cp.unlinkUser(program, partner, ro);
      case "creator_programme.add_statement_adjustment":
        return cp.addStatementAdjustment(
            program,
            partner,
            AddStatementAdjustmentParams.builder().month(str(p, "month")).text(str(p, "text")).amountMinor(longOrNull(p.get("amount_minor"))).build(),
            ro);
      case "creator_programme.create_test_reward":
        return cp.createTestReward(program, ro);
      case "creator_programme.get_linked_user":
        return cp.getLinkedUser(program, partner, ro);
      case "creator_programme.list_statement_adjustments":
        return cp.listStatementAdjustments(program, partner, str(a, "month"), ro);
      case "creator_programme.get_decision_settings":
        return cp.getDecisionSettings(program, ro);
      case "creator_programme.update_decision_settings":
        return cp.updateDecisionSettings(
            program,
            UpdateDecisionSettingsParams.builder()
                .decisionMode(str(p, "decision_mode"))
                .decisionTimeoutDays(intOrNull(p.get("decision_timeout_days")))
                .decisionTimeoutAction(str(p, "decision_timeout_action"))
                .deliveryOverdueHours(intOrNull(p.get("delivery_overdue_hours")))
                .build(),
            ro);
      case "creator_programme.get_milestones":
        return cp.getMilestones(program, ro);
      case "creator_programme.update_milestones":
        return cp.updateMilestones(program, milestones(a.get("milestones")), ro);
      case "creator_programme.reason_codes":
        {
          Map<String, Object> m = new LinkedHashMap<>();
          m.put("reject", new ArrayList<>(RejectReason.all()));
          m.put("delivery_failed", new ArrayList<>(DeliveryFailReason.all()));
          return m;
        }
      default:
        throw new IllegalStateException("runner: unknown call " + call);
    }
  }
}
