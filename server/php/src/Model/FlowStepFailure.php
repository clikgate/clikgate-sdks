<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** `flow.step_failed`: a flow step could not run for a person. */
final class FlowStepFailure extends Model
{
    public readonly string $object;
    public readonly string $flowId;
    public readonly ?string $versionId;
    public readonly string $entryId;
    public readonly string $stepId;
    public readonly ?string $stepType;
    public readonly ?string $reason;
    public readonly ?int $attempts;
    /** Your customer ID; null for people Clikgate doesn't know by customer ID, and in private mode. */
    public readonly ?string $customerId;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->flowId = self::string($data, 'flow_id');
        $this->versionId = self::str($data, 'version_id');
        $this->entryId = self::string($data, 'entry_id');
        $this->stepId = self::string($data, 'step_id');
        $this->stepType = self::str($data, 'step_type');
        $this->reason = self::str($data, 'reason');
        $this->attempts = self::int($data, 'attempts');
        $this->customerId = self::str($data, 'customer_id');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
