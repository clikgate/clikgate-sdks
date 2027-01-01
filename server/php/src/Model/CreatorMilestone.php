<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The `data.object` of a `partner_milestone.*` event (`object` `partner_milestone`): a creator reached a milestone. */
final class CreatorMilestone extends Model
{
    public readonly string $object;
    /** `pml_…` */
    public readonly ?string $milestoneId;
    public readonly ?string $programId;
    public readonly ?string $partnerId;
    public readonly ?string $trigger;
    /** Null means any goal. */
    public readonly ?string $goalKey;
    public readonly ?int $count;
    /** The milestone reward's earning, or null. */
    public readonly ?string $earningId;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->milestoneId = self::str($data, 'milestone_id');
        $this->programId = self::str($data, 'program_id');
        $this->partnerId = self::str($data, 'partner_id');
        $this->trigger = self::str($data, 'trigger');
        $this->goalKey = self::str($data, 'goal_key');
        $this->count = self::int($data, 'count');
        $this->earningId = self::str($data, 'earning_id');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
