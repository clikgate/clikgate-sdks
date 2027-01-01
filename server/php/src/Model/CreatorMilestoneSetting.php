<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A milestone of a creator programme's settings (`object` `partner_milestone`): after `count` approved actions of `trigger`, money or a reward beyond cash, once per creator. */
final class CreatorMilestoneSetting extends Model
{
    public readonly string $object;
    /** `pml_…` */
    public readonly ?string $id;
    public readonly ?string $programId;
    /** `paid_order`, `new_paying_customer`, `goal` or `install`. */
    public readonly ?string $trigger;
    public readonly ?string $goalKey;
    public readonly ?int $count;
    /** Money, else null. */
    public readonly ?int $amountMinor;
    /** A reward beyond cash, else null. */
    public readonly ?CreatorMilestoneReward $reward;
    public readonly ?string $createdAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::str($data, 'id');
        $this->programId = self::str($data, 'program_id');
        $this->trigger = self::str($data, 'trigger');
        $this->goalKey = self::str($data, 'goal_key');
        $this->count = self::int($data, 'count');
        $this->amountMinor = self::int($data, 'amount_minor');
        $reward = self::map($data, 'reward');
        $this->reward = null === $reward ? null : new CreatorMilestoneReward($reward);
        $this->createdAt = self::str($data, 'created_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
