<?php

declare(strict_types=1);

namespace App\Payments;

use App\State;

/**
 * Which user each payment reference belongs to, and that its order was given. The sample has no orders, so the first
 * user to confirm a reference owns it. In your app: your `orders` table. Look the order up by the reference, check
 * that it is the signed-in user's and that the amount and currency the gateway confirms are the order's, and mark it
 * fulfilled in the same transaction (a unique key on the reference makes "once" hold when two requests race).
 */
final class PaidOrders
{
    public function __construct(private readonly State $state) {}

    /** `new` the first time, `given` when this user's order was already given, `not_yours` for another user's reference. */
    public function claim(string $reference, string $userId): string
    {
        $owner = $this->state->tables['paid_orders'][$reference] ?? null;
        if (null === $owner) {
            $this->state->tables['paid_orders'][$reference] = $userId;

            return 'new';
        }

        return $owner === $userId ? 'given' : 'not_yours';
    }
}
