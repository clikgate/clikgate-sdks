<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** Confirmed revenue from a referral code in one currency, in minor units as on the wire. */
final class ReferralCodeRevenue extends Model
{
    /** ISO 4217, e.g. `NGN`. */
    public readonly string $currency;
    public readonly int $amountMinor;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->currency = self::string($data, 'currency');
        $this->amountMinor = self::int($data, 'amount_minor') ?? 0;
    }
}
