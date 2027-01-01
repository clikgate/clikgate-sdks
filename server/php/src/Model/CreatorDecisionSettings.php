<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A creator programme's decision settings (`object` `partner_decision_settings`). */
final class CreatorDecisionSettings extends Model
{
    public readonly string $object;
    public readonly ?string $programId;
    /** `manual`, `automatic` or `business` (Business decides). */
    public readonly ?string $decisionMode;
    /** Business decides: days to decide (1 to 90). */
    public readonly ?int $decisionTimeoutDays;
    /** Without a decision in time: `keep_waiting`, `approve` or `reject`. */
    public readonly ?string $decisionTimeoutAction;
    /** Hours before an unconfirmed in-app reward shows as overdue (1 to 720). */
    public readonly ?int $deliveryOverdueHours;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->programId = self::str($data, 'program_id');
        $this->decisionMode = self::str($data, 'decision_mode');
        $this->decisionTimeoutDays = self::int($data, 'decision_timeout_days');
        $this->decisionTimeoutAction = self::str($data, 'decision_timeout_action');
        $this->deliveryOverdueHours = self::int($data, 'delivery_overdue_hours');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
