<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** Push messages Clikgate sent for an app, by what happened to them (`PushSendingStatus->last7Days`). */
final class PushDeliveryCounts extends Model
{
    public readonly int $delivered;
    public readonly int $failed;
    public readonly int $pending;
    public readonly int $opened;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->delivered = self::int($data, 'delivered') ?? 0;
        $this->failed = self::int($data, 'failed') ?? 0;
        $this->pending = self::int($data, 'pending') ?? 0;
        $this->opened = self::int($data, 'opened') ?? 0;
    }
}
