package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import java.util.function.Function;
import org.jspecify.annotations.Nullable;

/**
 * A webhook event: {@code id}, {@code type} (an {@link EventType} constant), {@code data}, ... Read {@code data.object}
 * typed with {@link #asReferral()}, {@link #asReferrer()}, {@link #asGoalEvent()}, {@link #asInstall()},
 * {@link #asPayment()}, {@link #asConversion()}, {@link #asDeviceChange()}, {@link #asAlreadyReferred()},
 * {@link #asCustomerStatusChange()}, {@link #asSegmentMembership()}, {@link #asFlowEntry()}, {@link #asFlowConversion()}
 * {@link #asFlowStepFailure()}, {@link #asFlowAction()}, {@link #asUninstallCheckRequest()},
 * {@link #asPushCredential()}, {@link #asSendRequestFailure()}, {@link #asCreatorReward()},
 * {@link #asCreatorCommission()}, {@link #asCreator()}, {@link #asCreatorUserLink()} or {@link #asCreatorMilestone()}.
 * Each one returns null when the event's type belongs to another family (or {@code data.object} isn't an object), never
 * a wrong object.
 *
 * <pre>{@code
 * WebhookEvent event = Webhooks.verify(body, signature, secret);
 * Referral referral = event.asReferral();   // null unless this is a referral.* event
 * if (EventType.REFERRAL_QUALIFIED.equals(event.getType()) && referral != null) { ... }
 * }</pre>
 */
public final class WebhookEvent extends WireObject {
  public WebhookEvent(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** The event ID ({@code evt_...}); dedupe on it, delivery is at-least-once. */
  public @Nullable String getId() {
    return string("id");
  }

  /** The event type, e.g. {@link EventType#REFERRAL_QUALIFIED}. */
  public @Nullable String getType() {
    return string("type");
  }

  /** The API version the payload is shaped for. */
  public @Nullable String getApiVersion() {
    return string("api_version");
  }

  public @Nullable Instant getCreatedAt() {
    return instant("created_at");
  }

  public @Nullable String getOrganizationId() {
    return string("organization_id");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }

  /** {@code object} and the event's extra keys (e.g. {@code from}, {@code to}, {@code actor} on {@code link.destination_changed}; {@code change}, {@code add_on_key} on {@code subscription.updated}). */
  public @Nullable Map<String, @Nullable Object> getData() {
    return map("data");
  }

  /**
   * The referral of a {@code referral.*} event. Null for any other event type.
   */
  public @Nullable Referral asReferral() {
    return typed("referral.", Referral::new);
  }

  /**
   * The referrer of a {@code referrer.*} event. Null for any other event type.
   */
  public @Nullable Referrer asReferrer() {
    return typed("referrer.", Referrer::new);
  }

  /**
   * The goal event of {@code goal.completed} or {@code goal.reversed} ({@code data.reversal} has the reversal). Null for any other event type.
   */
  public @Nullable GoalEvent asGoalEvent() {
    return typed("goal.", GoalEvent::new);
  }

  /**
   * The install of an {@code install.*} event. Null for any other event type.
   */
  public @Nullable Install asInstall() {
    return typed("install.", Install::new);
  }

  /**
   * The payment report of a {@code payment.*} event. Null for any other event type.
   */
  public @Nullable PaymentReport asPayment() {
    return typed("payment.", PaymentReport::new);
  }

  /**
   * The conversion of a {@code conversion.*} event. Null for any other event type.
   */
  public @Nullable Conversion asConversion() {
    return typed("conversion.", Conversion::new);
  }

  /**
   * The device change of a {@code person.device_changed} event. Null for any other event type.
   */
  public @Nullable DeviceChange asDeviceChange() {
    if (!EventType.PERSON_DEVICE_CHANGED.equals(getType())) {
      return null;
    }
    return typed("person.device_changed", DeviceChange::new);
  }

  /**
   * The attempt of a {@code referral.already_referred} event: its IDs and the referral and programme that got the
   * credit. Null for any other event type.
   */
  public @Nullable ReferralAlreadyReferred asAlreadyReferred() {
    if (!EventType.REFERRAL_ALREADY_REFERRED.equals(getType())) {
      return null;
    }
    return typed("referral.already_referred", ReferralAlreadyReferred::new);
  }

  /**
   * The status change of a {@code customer.status_changed} event: the customer ID (null after the customer was
   * deleted), the new and previous status and when. Null for any other event type.
   */
  public @Nullable CustomerStatusChange asCustomerStatusChange() {
    if (!EventType.CUSTOMER_STATUS_CHANGED.equals(getType())) {
      return null;
    }
    return typed(EventType.CUSTOMER_STATUS_CHANGED, CustomerStatusChange::new);
  }

  /**
   * The membership of a {@code segment.entered} or {@code segment.left} event: the customer ID, the segment ID and
   * when. Null for any other event type.
   */
  public @Nullable SegmentMembership asSegmentMembership() {
    String type = getType();
    if (!EventType.SEGMENT_ENTERED.equals(type) && !EventType.SEGMENT_LEFT.equals(type)) {
      return null;
    }
    return typed(type, SegmentMembership::new);
  }

  /**
   * The entry of a {@code flow.entered} or {@code flow.exited} event: the flow, version and entry IDs, your customer
   * ID (null when Clikgate doesn't know the person by customer ID, and in private mode), and when they entered or
   * left. Null for any other event type, including {@code flow.converted} and {@code flow.step_failed}.
   */
  public @Nullable FlowEntry asFlowEntry() {
    String type = getType();
    if (!EventType.FLOW_ENTERED.equals(type) && !EventType.FLOW_EXITED.equals(type)) {
      return null;
    }
    return typed(type, FlowEntry::new);
  }

  /**
   * The conversion of a {@code flow.converted} event: the entry, the conversion, the amount and when. Null for any
   * other event type.
   */
  public @Nullable FlowConversion asFlowConversion() {
    if (!EventType.FLOW_CONVERTED.equals(getType())) {
      return null;
    }
    return typed(EventType.FLOW_CONVERTED, FlowConversion::new);
  }

  /**
   * The failed step of a {@code flow.step_failed} event: the step, why it failed and how many attempts were made.
   * Null for any other event type.
   */
  public @Nullable FlowStepFailure asFlowStepFailure() {
    if (!EventType.FLOW_STEP_FAILED.equals(getType())) {
      return null;
    }
    return typed(EventType.FLOW_STEP_FAILED, FlowStepFailure::new);
  }

  /**
   * The request of a {@code flow.action} event (what a flow's "Tell your server" step sends): the step's event name,
   * the flow, step and entry IDs, the {@code details} the step sends, and whether it was sent from a test-mode flow.
   * Null for any other event type. Don't log {@code details} or the customer ID.
   */
  public @Nullable FlowAction asFlowAction() {
    if (!EventType.FLOW_ACTION.equals(getType())) {
      return null;
    }
    return typed(EventType.FLOW_ACTION, FlowAction::new);
  }

  /**
   * The request of an {@code installation.uninstall_check_requested} event: installations for your server to check
   * with its own silent push (installation IDs only, never device tokens or customer IDs). Answer each one with the
   * request's ID as the check request ID before {@code respond_by}. Null for any other event type.
   */
  public @Nullable UninstallCheckRequest asUninstallCheckRequest() {
    if (!EventType.INSTALLATION_UNINSTALL_CHECK_REQUESTED.equals(getType())) {
      return null;
    }
    return typed(EventType.INSTALLATION_UNINSTALL_CHECK_REQUESTED, UninstallCheckRequest::new);
  }

  /**
   * The app's push key of an {@code app.push_credentials_invalid} event: Apple or Firebase refused it ({@code status}
   * {@code invalid}, {@code last_error}; never the key). The event's {@code provider_reason} and {@code http_status}
   * stay in {@link #getData()}. Upload a new key with {@code push().setApnsCredentials} or {@code setFcmCredentials}.
   * Null for any other event type.
   */
  public @Nullable PushCredential asPushCredential() {
    if (!EventType.APP_PUSH_CREDENTIALS_INVALID.equals(getType())) {
      return null;
    }
    return typed(EventType.APP_PUSH_CREDENTIALS_INVALID, PushCredential::new);
  }

  /**
   * The message of a {@code send_request.failed} event: one for your own server that wasn't sent, and why. Null for any
   * other event type ({@code send_request.created} goes to {@code messages().handleEvent}).
   */
  public @Nullable SendRequestFailure asSendRequestFailure() {
    if (!EventType.SEND_REQUEST_FAILED.equals(getType())) {
      return null;
    }
    return typed(EventType.SEND_REQUEST_FAILED, SendRequestFailure::new);
  }

  /**
   * The reward of a {@code partner_reward.*} event ({@code delivery_requested}, {@code delivery_failed},
   * {@code delivery_overdue}, {@code approved}, {@code applied} (= delivered), {@code removed}, {@code reversed}).
   * Store {@link CreatorReward#getIdempotencyKey()} and give the reward once. Null for any other event type.
   */
  public @Nullable CreatorReward asCreatorReward() {
    return typed("partner_reward.", CreatorReward::new);
  }

  /**
   * The earning of a {@code partner_earning.*} event ({@code decision_needed}, {@code hold_extended},
   * {@code rejected}, …). Null for any other event type.
   */
  public @Nullable CreatorCommission asCreatorCommission() {
    return typed("partner_earning.", CreatorCommission::new);
  }

  /**
   * The creator of a {@code partner.*} event ({@code approved}, …), with the fields the event carries. Null on
   * {@code partner.user_linked} and {@code partner.user_unlinked} (see {@link #asCreatorUserLink()}). Never matches
   * {@code partner_reward.*} or {@code partner_earning.*}. Null for any other event type.
   */
  public @Nullable Creator asCreator() {
    return isUserLinkEvent() ? null : typed("partner.", Creator::new);
  }

  /**
   * The link of a {@code partner.user_linked} or {@code partner.user_unlinked} event
   * ({@link CreatorUserLink#getExternalUserId()} null on unlink). Null for any other event type.
   */
  public @Nullable CreatorUserLink asCreatorUserLink() {
    return isUserLinkEvent() ? typed("partner.", CreatorUserLink::new) : null;
  }

  private boolean isUserLinkEvent() {
    String type = getType();
    return EventType.PARTNER_USER_LINKED.equals(type) || EventType.PARTNER_USER_UNLINKED.equals(type);
  }

  /** The milestone of a {@code partner_milestone.*} event ({@code reached}). Null for any other event type. */
  public @Nullable CreatorMilestone asCreatorMilestone() {
    return typed("partner_milestone.", CreatorMilestone::new);
  }

  private <T> @Nullable T typed(String prefix, Function<Map<String, ?>, T> make) {
    String type = getType();
    if (type == null || !type.startsWith(prefix)) {
      return null;
    }
    Map<String, @Nullable Object> data = getData();
    Map<String, ?> object = data == null ? null : asMap(data.get("object"));
    if (object == null) {
      return null;
    }
    return make.apply(object);
  }
}
