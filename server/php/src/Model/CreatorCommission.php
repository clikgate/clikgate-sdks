<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The `data.object` of a `partner_earning.*` event: `partner_commission` on the decision events, `partner_earning` (with `id`, `kind` and `approved_at`) on `partner_earning.approved`. Every field is optional. */
final class CreatorCommission extends Model
{
    public readonly string $object;
    public readonly ?string $earningId;
    /** Give an in-app reward once per key: the same on every retry of one delivery request. */
    public readonly ?string $idempotencyKey;
    public readonly ?string $programId;
    public readonly ?string $partnerId;
    public readonly ?string $partnerReference;
    /** `money`, `in_app`, `gift` or `credit`. */
    public readonly ?string $rewardType;
    /** Money only, else null. */
    public readonly ?int $amountMinor;
    public readonly ?string $rewardLabel;
    public readonly ?string $rewardKey;
    /** Null for money. */
    public readonly ?int $quantity;
    /** The value you entered, for your cost reports only. */
    public readonly ?int $valueMinor;
    public readonly ?string $currency;
    public readonly ?string $status;
    public readonly ?string $trigger;
    /** The linked user of your app, or null. */
    public readonly ?string $externalUserId;
    /** Only when no user is linked, else null. */
    public readonly ?CreatorContact $partner;
    public readonly ?CreatorAction $action;
    /** Your customer ID when you sent one, else null. */
    public readonly ?string $customerId;
    public readonly ?CreatorChecks $checks;
    public readonly ?string $reasonCode;
    /** Your own note; creators never see it. */
    public readonly ?string $decisionNote;
    public readonly ?string $countedAt;
    public readonly ?string $holdUntil;
    public readonly ?string $decisionDueAt;
    public readonly ?string $deliveryStatus;
    public readonly ?string $deliveryFailReason;
    public readonly bool $livemode;
    /** The earning ID (`partner_earning.approved`). */
    public readonly ?string $id;
    public readonly ?string $partnerDisplayName;
    public readonly ?string $kind;
    public readonly ?string $goalKey;
    public readonly ?string $goalEventId;
    public readonly ?string $linkId;
    public readonly ?string $postTagId;
    public readonly ?string $approvedAt;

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
        $this->amountMinor = self::int($data, 'amount_minor');
        $this->rewardLabel = self::str($data, 'reward_label');
        $this->rewardKey = self::str($data, 'reward_key');
        $this->quantity = self::int($data, 'quantity');
        $this->valueMinor = self::int($data, 'value_minor');
        $this->currency = self::str($data, 'currency');
        $this->status = self::str($data, 'status');
        $this->trigger = self::str($data, 'trigger');
        $this->externalUserId = self::str($data, 'external_user_id');
        $partner = self::map($data, 'partner');
        $this->partner = null === $partner ? null : new CreatorContact($partner);
        $action = self::map($data, 'action');
        $this->action = null === $action ? null : new CreatorAction($action);
        $this->customerId = self::str($data, 'customer_id');
        $checks = self::map($data, 'checks');
        $this->checks = null === $checks ? null : new CreatorChecks($checks);
        $this->reasonCode = self::str($data, 'reason_code');
        $this->decisionNote = self::str($data, 'decision_note');
        $this->countedAt = self::str($data, 'counted_at');
        $this->holdUntil = self::str($data, 'hold_until');
        $this->decisionDueAt = self::str($data, 'decision_due_at');
        $this->deliveryStatus = self::str($data, 'delivery_status');
        $this->deliveryFailReason = self::str($data, 'delivery_fail_reason');
        $this->livemode = self::bool($data, 'livemode') ?? false;
        $this->id = self::str($data, 'id');
        $this->partnerDisplayName = self::str($data, 'partner_display_name');
        $this->kind = self::str($data, 'kind');
        $this->goalKey = self::str($data, 'goal_key');
        $this->goalEventId = self::str($data, 'goal_event_id');
        $this->linkId = self::str($data, 'link_id');
        $this->postTagId = self::str($data, 'post_tag_id');
        $this->approvedAt = self::str($data, 'approved_at');
    }
}
