package com.clikgate.model;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * The reasons of {@link com.clikgate.CreatorProgramme#markDeliveryFailed}, as plain strings. The parameter stays a string, so a
 * reason added later is never an error.
 */
public final class DeliveryFailReason {
  public static final String USER_NOT_FOUND = "user_not_found";
  public static final String ACCOUNT_CLOSED = "account_closed";
  public static final String NOT_ELIGIBLE = "not_eligible";
  public static final String OTHER = "other";

  private static final List<String> ALL = Collections.unmodifiableList(Arrays.asList(USER_NOT_FOUND, ACCOUNT_CLOSED, NOT_ELIGIBLE, OTHER));

  private DeliveryFailReason() {}

  /** Every reason, in the documented order. */
  public static List<String> all() {
    return ALL;
  }
}
