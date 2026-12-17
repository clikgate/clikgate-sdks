<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A list of discount codes a flow step gives out, each once. */
final class DiscountCodeList extends Model
{
    public readonly string $object;
    /** `dcl_…` */
    public readonly string $id;
    public readonly string $name;
    public readonly int $total;
    public readonly int $available;
    public readonly int $assigned;
    public readonly ?int $lowCodesAlert;
    /** `active`, `low` or `empty`. */
    public readonly string $status;
    public readonly ?string $createdAt;
    public readonly ?string $updatedAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::string($data, 'id');
        $this->name = self::string($data, 'name');
        $this->total = self::int($data, 'total') ?? 0;
        $this->available = self::int($data, 'available') ?? 0;
        $this->assigned = self::int($data, 'assigned') ?? 0;
        $this->lowCodesAlert = self::int($data, 'low_codes_alert');
        $this->status = self::string($data, 'status');
        $this->createdAt = self::str($data, 'created_at');
        $this->updatedAt = self::str($data, 'updated_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
