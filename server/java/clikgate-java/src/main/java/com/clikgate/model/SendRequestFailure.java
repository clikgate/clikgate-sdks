package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The object of {@code send_request.failed}: a message for your own server that wasn't sent, and won't be tried again.
 */
public final class SendRequestFailure extends WireObject {
  public SendRequestFailure(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** The message's ID ({@code srq_...}): the ID your send function got. */
  public @Nullable String getId() {
    return string("id");
  }

  /** {@code email}, {@code sms} or {@code push}. */
  public @Nullable String getChannel() {
    return string("channel");
  }

  /** {@code failed}. */
  public @Nullable String getStatus() {
    return string("status");
  }

  /** Why: {@code provider_rejected}, {@code missing_variable}, {@code no_contact}, ... */
  public @Nullable String getCode() {
    return string("code");
  }

  public @Nullable String getFlowId() {
    return string("flow_id");
  }

  public @Nullable String getStepId() {
    return string("step_id");
  }

  public @Nullable Instant getFailedAt() {
    return instant("failed_at");
  }

  /** Null for a person without a customer ID, and in private mode. Never log it. */
  public @Nullable String getCustomerId() {
    return string("customer_id");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
