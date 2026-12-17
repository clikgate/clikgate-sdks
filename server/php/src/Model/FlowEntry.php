<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** `flow.entered` / `flow.exited`: a person entered or left a flow. The other event's fields are null. */
final class FlowEntry extends Model
{
    public readonly string $object;
    public readonly string $flowId;
    public readonly ?string $versionId;
    /** `fle_…` */
    public readonly string $entryId;
    /** Your customer ID; null for people Clikgate doesn't know by customer ID, and in private mode. */
    public readonly ?string $customerId;
    public readonly ?string $enteredAt;
    /** `trigger`, `manual`, `api` or `csv`. */
    public readonly ?string $how;
    /** `flow.entered`: whether the person is in the control group. */
    public readonly ?bool $control;
    /** `flow.exited` */
    public readonly ?string $exitReason;
    /** `flow.exited` */
    public readonly ?string $endedAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->flowId = self::string($data, 'flow_id');
        $this->versionId = self::str($data, 'version_id');
        $this->entryId = self::string($data, 'entry_id');
        $this->customerId = self::str($data, 'customer_id');
        $this->enteredAt = self::str($data, 'entered_at');
        $this->how = self::str($data, 'how');
        $this->control = self::bool($data, 'control');
        $this->exitReason = self::str($data, 'exit_reason');
        $this->endedAt = self::str($data, 'ended_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
