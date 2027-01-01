<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The `data.object` of a `partner_reward.*` event (`object` `partner_reward`): a reward to give or that changed. Store `idempotency_key` and give the reward once. */
final class CreatorReward extends Model
{
    public readonly string $object;
    public readonly ?string $earningId;
    /** The same on every retry of one delivery request. */
    public readonly ?string $idempotencyKey;
    public readonly ?string $programId;
    public readonly ?string $partnerId;
    public readonly ?string $partnerReference;
    public readonly ?string $rewardType;
    public readonly ?string $rewardLabel;
    public readonly ?string $rewardKey;
    public readonly ?int $quantity;
    public readonly ?int $valueMinor;
    public readonly ?int $amountMinor;
    public readonly ?string $currency;
    public readonly ?string $giftName;
    public readonly ?string $status;
    public readonly ?string $reasonCode;
    public readonly ?string $trigger;
    public readonly ?string $goalKey;
    public readonly ?string $goalEventId;
    /** The linked user of your app, or null. */
    public readonly ?string $externalUserId;
    /** Only when no user is linked, else null. */
    public readonly ?CreatorContact $partner;
    public readonly ?CreatorAction $action;
    /** Your customer ID when you sent one, else null. */
    public readonly ?string $customerId;
    public readonly ?CreatorChecks $checks;
    public readonly ?string $countedAt;
    public readonly ?string $holdUntil;
    public readonly ?string $decisionDueAt;
    public readonly ?string $deliveryStatus;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->earningId = self::str($data, 'earning_id');
        $this->idempotencyKey = self::str($data, 'idempotency_key');
        $this->programId = self::str($data, 'program_id');
        $this->partnerId = self::str($data, 'partner_id');
        $this->partnerReference = self::str($data, 'partner_reference');
        $this->rewardType = self::str($data, 'reward_type');
        $this->rewardLabel = self::str($data, 'reward_label');
        $this->rewardKey = self::str($data, 'reward_key');
        $this->quantity = self::int($data, 'quantity');
        $this->valueMinor = self::int($data, 'value_minor');
        $this->amountMinor = self::int($data, 'amount_minor');
        $this->currency = self::str($data, 'currency');
        $this->giftName = self::str($data, 'gift_name');
        $this->status = self::str($data, 'status');
        $this->reasonCode = self::str($data, 'reason_code');
        $this->trigger = self::str($data, 'trigger');
        $this->goalKey = self::str($data, 'goal_key');
        $this->goalEventId = self::str($data, 'goal_event_id');
        $this->externalUserId = self::str($data, 'external_user_id');
        $partner = self::map($data, 'partner');
        $this->partner = null === $partner ? null : new CreatorContact($partner);
        $action = self::map($data, 'action');
        $this->action = null === $action ? null : new CreatorAction($action);
        $this->customerId = self::str($data, 'customer_id');
        $checks = self::map($data, 'checks');
        $this->checks = null === $checks ? null : new CreatorChecks($checks);
        $this->countedAt = self::str($data, 'counted_at');
        $this->holdUntil = self::str($data, 'hold_until');
        $this->decisionDueAt = self::str($data, 'decision_due_at');
        $this->deliveryStatus = self::str($data, 'delivery_status');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
