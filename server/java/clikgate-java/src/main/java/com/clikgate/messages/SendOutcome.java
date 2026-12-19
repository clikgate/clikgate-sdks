package com.clikgate.messages;

import java.time.Duration;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * What became of one message: a fixed word and a fixed code. Nothing else ever goes to Clikgate. A send function (or a
 * {@link ContactFunction}) returns it.
 *
 * <pre>{@code
 * if (answer.status() == 429) return SendOutcome.retry(SendOutcome.RATE_LIMITED, 120);
 * if (answer.status() == 422) return SendOutcome.failed(SendOutcome.PROVIDER_REJECTED);
 * return SendOutcome.accepted();
 * }</pre>
 */
public final class SendOutcome {
  /** {@code skipped}: there is no such customer here. */
  public static final String CUSTOMER_NOT_FOUND = "customer_not_found";
  /** {@code skipped}: the customer has no address, number or device for this channel. */
  public static final String NO_CONTACT = "no_contact";
  /** {@code skipped}: the customer opted out. Clikgate records the opt-out too. */
  public static final String OPTED_OUT = "opted_out";
  /** {@code skipped}: a variable has no value and no fallback. */
  public static final String MISSING_VARIABLE = "missing_variable";
  /** {@code failed}: the content isn't one you send. */
  public static final String CONTENT_REFUSED = "content_refused";
  /** {@code failed}: the content has a link to a host you don't allow. */
  public static final String LINK_NOT_ALLOWED = "link_not_allowed";
  /** {@code failed}: the provider refused the message for good. */
  public static final String PROVIDER_REJECTED = "provider_rejected";
  /** {@code failed}: this server isn't set up to send it. */
  public static final String NOT_CONFIGURED = "not_configured";
  /** {@code failed} or {@code retry}: anything else. */
  public static final String INTERNAL = "internal";
  /** {@code retry}: the provider has had enough for now. */
  public static final String RATE_LIMITED = "rate_limited";
  /** {@code retry}: the provider can't be reached, or says that it can't take messages now. */
  public static final String PROVIDER_UNAVAILABLE = "provider_unavailable";
  /** {@code retry}: the values couldn't be read now. */
  public static final String VALUES_UNAVAILABLE = "values_unavailable";

  private static final long MIN_RETRY_AFTER = 30;
  private static final long MAX_RETRY_AFTER = 21_600;
  private static final Map<String, List<String>> CODES = codes();

  private static Map<String, List<String>> codes() {
    Map<String, List<String>> out = new LinkedHashMap<>();
    out.put("accepted", Collections.<String>emptyList());
    out.put("skipped", Arrays.asList(CUSTOMER_NOT_FOUND, NO_CONTACT, OPTED_OUT, MISSING_VARIABLE));
    out.put("failed", Arrays.asList(CONTENT_REFUSED, LINK_NOT_ALLOWED, PROVIDER_REJECTED, NOT_CONFIGURED, INTERNAL));
    out.put("retry", Arrays.asList(RATE_LIMITED, PROVIDER_UNAVAILABLE, VALUES_UNAVAILABLE, INTERNAL));
    return out;
  }

  static final SendOutcome FAILED_INTERNAL = failed(INTERNAL);
  static final SendOutcome RETRY_INTERNAL = retry(INTERNAL);

  private final String status;
  private final @Nullable String code;
  private final @Nullable Long retryAfterSeconds;

  private SendOutcome(String status, @Nullable String code, @Nullable Long retryAfterSeconds) {
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }

  /** The provider took the message. */
  public static SendOutcome accepted() {
    return new SendOutcome("accepted", null, null);
  }

  /**
   * This customer doesn't get the message.
   *
   * @param code {@link #CUSTOMER_NOT_FOUND}, {@link #NO_CONTACT}, {@link #OPTED_OUT} or {@link #MISSING_VARIABLE}
   */
  public static SendOutcome skipped(String code) {
    return new SendOutcome("skipped", code, null);
  }

  /**
   * It can't be sent, and another try won't help.
   *
   * @param code {@link #CONTENT_REFUSED}, {@link #LINK_NOT_ALLOWED}, {@link #PROVIDER_REJECTED},
   *     {@link #NOT_CONFIGURED} or {@link #INTERNAL}
   */
  public static SendOutcome failed(String code) {
    return new SendOutcome("failed", code, null);
  }

  /**
   * <b>Nothing was sent, for certain:</b> Clikgate offers the message again later.
   *
   * @param code {@link #RATE_LIMITED}, {@link #PROVIDER_UNAVAILABLE}, {@link #VALUES_UNAVAILABLE} or {@link #INTERNAL}
   */
  public static SendOutcome retry(String code) {
    return new SendOutcome("retry", code, null);
  }

  /** {@link #retry(String)} after so many seconds (held between 30 and 21,600). */
  public static SendOutcome retry(String code, long afterSeconds) {
    return new SendOutcome("retry", code, afterSeconds);
  }

  /** {@link #retry(String)} after this time (whole seconds, rounded up, held between 30 and 21,600). */
  public static SendOutcome retry(String code, Duration after) {
    long seconds = after.getSeconds();
    return new SendOutcome("retry", code, after.getNano() > 0 && seconds < Long.MAX_VALUE ? seconds + 1 : seconds);
  }

  /** {@code accepted}, {@code skipped}, {@code failed} or {@code retry}. */
  public String getStatus() {
    return status;
  }

  public @Nullable String getCode() {
    return code;
  }

  /** When to try again, as given; null when nothing was said. */
  public @Nullable Long getRetryAfterSeconds() {
    return retryAfterSeconds;
  }

  /** True when the code is one of its status. */
  boolean isKnown() {
    return status.equals("accepted") || CODES.get(status).contains(code);
  }

  boolean isRetry() {
    return status.equals("retry");
  }

  /** What goes to Clikgate. */
  Map<String, Object> wire() {
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("status", status);
    if (code != null) out.put("code", code);
    if (retryAfterSeconds != null) out.put("retry_after_seconds", Math.min(MAX_RETRY_AFTER, Math.max(MIN_RETRY_AFTER, retryAfterSeconds)));
    return out;
  }

  @Override
  public boolean equals(@Nullable Object o) {
    if (!(o instanceof SendOutcome)) return false;
    SendOutcome other = (SendOutcome) o;
    return status.equals(other.status) && java.util.Objects.equals(code, other.code) && java.util.Objects.equals(retryAfterSeconds, other.retryAfterSeconds);
  }

  @Override
  public int hashCode() {
    return java.util.Objects.hash(status, code, retryAfterSeconds);
  }

  /** A code that isn't one of the fixed words is left out: it could be anything. */
  @Override
  public String toString() {
    return code == null ? status : status + " (" + (isKnown() ? code : "unknown code") + ")";
  }
}
