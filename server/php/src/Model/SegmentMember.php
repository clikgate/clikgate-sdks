<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A customer in a segment. */
final class SegmentMember extends Model
{
    /** The Customer Trail id (`ctm_…`). */
    public readonly string $customer;
    public readonly ?string $customerId;
    public readonly string $joinedAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->customer = self::string($data, 'customer');
        $this->customerId = self::str($data, 'customer_id');
        $this->joinedAt = self::string($data, 'joined_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
