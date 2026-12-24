package com.example.clikgate.payments;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.stereotype.Component;

/**
 * Which user each payment reference belongs to, and that its order was given. The sample has no orders, so the first
 * user to confirm a reference owns it. In your app: your {@code orders} table. Look the order up by the reference,
 * check that it is the signed-in user's and that the amount and currency the gateway confirms are the order's, and
 * mark it fulfilled in the same transaction (a unique key on the reference makes "once" hold when two requests race).
 */
@Component
public class PaidOrders {
  /** What {@link #claim} found. */
  public enum Claim { NEW, GIVEN, NOT_YOURS }

  private final Map<String, String> userByReference = new ConcurrentHashMap<>();

  /** NEW the first time, GIVEN when this user's order was already given, NOT_YOURS for another user's reference. */
  public Claim claim(String reference, String userId) {
    String owner = userByReference.putIfAbsent(reference, userId);
    if (owner == null) {
      return Claim.NEW;
    }
    return owner.equals(userId) ? Claim.GIVEN : Claim.NOT_YOURS;
  }
}
