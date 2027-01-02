<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** What a referral code brought: uses, sign-ups, goals, new paying customers and confirmed revenue. */
final class ReferralCodeStats extends Model
{
    public readonly int $uses;
    public readonly int $signUps;
    public readonly int $goals;
    public readonly int $newPayingCustomers;
    /** @var list<ReferralCodeRevenue> confirmed payments only, one entry per currency */
    public readonly array $confirmedRevenue;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->uses = self::int($data, 'uses') ?? 0;
        $this->signUps = self::int($data, 'sign_ups') ?? 0;
        $this->goals = self::int($data, 'goals') ?? 0;
        $this->newPayingCustomers = self::int($data, 'new_paying_customers') ?? 0;
        $this->confirmedRevenue = \array_map(static fn(array $r): ReferralCodeRevenue => new ReferralCodeRevenue($r), self::maps($data, 'confirmed_revenue'));
    }
}
