<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The `data.object` of a `partner_milestone.*` event (`object` `partner_milestone_award`): a creator reached a milestone once. */
final class CreatorMilestone extends Model
{
    public readonly string $object;
    /** `pma_…` */
    public readonly ?string $id;
    /** `pml_…` */
    public readonly ?string $milestoneId;
    public readonly ?string $programId;
    public readonly ?string $partnerId;
    public readonly ?int $count;
    /** The reward's earning. */
    public readonly ?string $earningId;
    public readonly ?string $reachedAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::str($data, 'id');
        $this->milestoneId = self::str($data, 'milestone_id');
        $this->programId = self::str($data, 'program_id');
        $this->partnerId = self::str($data, 'partner_id');
        $this->count = self::int($data, 'count');
        $this->earningId = self::str($data, 'earning_id');
        $this->reachedAt = self::str($data, 'reached_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
