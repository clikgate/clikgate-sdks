<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A segment's page: size history, movement, sample members and where it is used. */
final class SegmentSummary extends Model
{
    public readonly Segment $segment;
    /** @var list<array<string, mixed>> one point per day (`day`, `size`; null under 10), oldest first */
    public readonly array $sizeHistory;
    /** @var array<string, mixed> `joined`, `left` (each null when 1 to 9, "Fewer than 10") */
    public readonly array $last7Days;
    /** @var array<string, mixed> `joined`, `left` (each null when 1 to 9, "Fewer than 10") */
    public readonly array $last30Days;
    /** @var list<array<string, mixed>> up to 10 members: `customer`, `customer_id`; empty when fewer than 10 */
    public readonly array $sample;
    /** @var array<string, mixed> `inapp_messages`, `segments`, `export_schedules`, `webhook_endpoints` */
    public readonly array $whereUsed;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->segment = new Segment(self::map($data, 'segment') ?? []);
        $this->sizeHistory = self::maps($data, 'size_history');
        $this->last7Days = self::map($data, 'last_7_days') ?? [];
        $this->last30Days = self::map($data, 'last_30_days') ?? [];
        $this->sample = self::maps($data, 'sample');
        $this->whereUsed = self::map($data, 'where_used') ?? [];
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
