<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** `segment.entered` / `segment.left`: a customer joined or left a segment. */
final class SegmentMembership extends Model
{
    /** Your customer ID; null after the customer was deleted. */
    public readonly ?string $customerId;
    /** `seg_…` */
    public readonly string $segmentId;
    public readonly string $occurredAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->customerId = self::str($data, 'customer_id');
        $this->segmentId = self::string($data, 'segment_id');
        $this->occurredAt = self::string($data, 'occurred_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
