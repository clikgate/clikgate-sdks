<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A milestone's reward beyond cash. */
final class CreatorMilestoneReward extends Model
{
    /** `in_app` or `gift`. */
    public readonly ?string $type;
    public readonly ?string $label;
    /** In-app: your key for it. */
    public readonly ?string $rewardKey;
    public readonly ?int $quantity;
    /** For your cost reports only. */
    public readonly ?int $valueMinor;
    /** `server` or `manual`. */
    public readonly ?string $delivery;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->type = self::str($data, 'type');
        $this->label = self::str($data, 'label');
        $this->rewardKey = self::str($data, 'reward_key');
        $this->quantity = self::int($data, 'quantity');
        $this->valueMinor = self::int($data, 'value_minor');
        $this->delivery = self::str($data, 'delivery');
    }
}
