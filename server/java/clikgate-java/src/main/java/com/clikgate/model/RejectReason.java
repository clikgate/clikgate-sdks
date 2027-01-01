package com.clikgate.model;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * The reason codes of {@link com.clikgate.CreatorProgramme#reject}, {@link com.clikgate.CreatorProgramme#hold} and
 * {@link com.clikgate.CreatorProgramme#reverse}, as plain strings. The parameter stays a string, so a code added later is never an
 * error.
 */
public final class RejectReason {
  public static final String DUPLICATE_CUSTOMER = "duplicate_customer";
  public static final String REFUNDED = "refunded";
  public static final String ACCOUNT_CLOSED = "account_closed";
  public static final String TERMS_BROKEN = "terms_broken";
  public static final String NOT_ELIGIBLE = "not_eligible";
  public static final String OTHER = "other";

  private static final List<String> ALL =
      Collections.unmodifiableList(Arrays.asList(DUPLICATE_CUSTOMER, REFUNDED, ACCOUNT_CLOSED, TERMS_BROKEN, NOT_ELIGIBLE, OTHER));

  private RejectReason() {}

  /** Every reason code, in the documented order. */
  public static List<String> all() {
    return ALL;
  }
}
