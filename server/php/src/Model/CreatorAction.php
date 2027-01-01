<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** What the creator's customer did to earn the reward, or the milestone behind a milestone reward. */
final class CreatorAction extends Model
{
    /** `order`, `goal`, `install` or `milestone`. */
    public readonly ?string $kind;
    public readonly ?string $orderId;
    public readonly ?int $amountMinor;
    public readonly ?string $goalKey;
    public readonly ?string $goalEventId;
    public readonly ?string $installId;
    public readonly ?string $milestoneId;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->kind = self::str($data, 'kind');
        $this->orderId = self::str($data, 'order_id');
        $this->amountMinor = self::int($data, 'amount_minor');
        $this->goalKey = self::str($data, 'goal_key');
        $this->goalEventId = self::str($data, 'goal_event_id');
        $this->installId = self::str($data, 'install_id');
        $this->milestoneId = self::str($data, 'milestone_id');
    }
}
