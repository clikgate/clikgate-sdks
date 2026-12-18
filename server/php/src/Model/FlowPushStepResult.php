<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** Delivery counts of one push step of a flow (`FlowPushResults->data`). */
final class FlowPushStepResult extends Model
{
    public readonly string $stepId;
    public readonly int $delivered;
    public readonly int $failed;
    public readonly int $pending;
    public readonly int $opened;
    /**
     * @var array<string, mixed> Failed pushes by reason (`unregistered`, `bad_token`, `credentials_rejected`,
     *      `provider_error`, `no_credentials`, …) to count. Reasons are strings: new ones may be added.
     */
    public readonly array $failedByReason;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->stepId = self::string($data, 'step_id');
        $this->delivered = self::int($data, 'delivered') ?? 0;
        $this->failed = self::int($data, 'failed') ?? 0;
        $this->pending = self::int($data, 'pending') ?? 0;
        $this->opened = self::int($data, 'opened') ?? 0;
        $this->failedByReason = self::map($data, 'failed_by_reason') ?? [];
    }

    protected function derived(): array
    {
        return [] === ($this->wireData()['failed_by_reason'] ?? null) ? ['failed_by_reason' => new \stdClass()] : [];
    }
}
