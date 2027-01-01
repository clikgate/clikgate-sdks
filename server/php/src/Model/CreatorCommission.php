<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The `data.object` of a `partner_earning.*` event (`object` `partner_commission`): an earning waiting for, or changed by, a decision. */
final class CreatorCommission extends Model
{
    public readonly string $object;
    /** The earning ID. */
    public readonly ?string $id;
    public readonly ?string $programId;
    public readonly ?string $partnerId;
    public readonly ?string $partnerReference;
    public readonly ?string $partnerDisplayName;
    public readonly ?string $kind;
    public readonly ?int $amountMinor;
    public readonly ?string $currency;
    public readonly ?string $status;
    public readonly ?string $reasonCode;
    /** Your own note; creators never see it. */
    public readonly ?string $decisionNote;
    public readonly ?string $goalKey;
    public readonly ?string $linkId;
    public readonly ?string $countedAt;
    public readonly ?string $holdUntil;
    public readonly ?string $decisionDueAt;
    public readonly ?string $approvedAt;
    public readonly ?string $paidAt;
    public readonly ?CreatorOrder $order;
    public readonly ?string $rewardType;
    public readonly ?string $rewardLabel;
    public readonly ?string $rewardKey;
    public readonly ?int $quantity;
    public readonly ?int $valueMinor;
    public readonly ?string $externalUserId;
    /** Only when no user is linked, else null. */
    public readonly ?CreatorContact $partner;
    public readonly ?CreatorAction $action;
    public readonly ?string $customerId;
    public readonly ?CreatorChecks $checks;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::str($data, 'id');
        $this->programId = self::str($data, 'program_id');
        $this->partnerId = self::str($data, 'partner_id');
        $this->partnerReference = self::str($data, 'partner_reference');
        $this->partnerDisplayName = self::str($data, 'partner_display_name');
        $this->kind = self::str($data, 'kind');
        $this->amountMinor = self::int($data, 'amount_minor');
        $this->currency = self::str($data, 'currency');
        $this->status = self::str($data, 'status');
        $this->reasonCode = self::str($data, 'reason_code');
        $this->decisionNote = self::str($data, 'decision_note');
        $this->goalKey = self::str($data, 'goal_key');
        $this->linkId = self::str($data, 'link_id');
        $this->countedAt = self::str($data, 'counted_at');
        $this->holdUntil = self::str($data, 'hold_until');
        $this->decisionDueAt = self::str($data, 'decision_due_at');
        $this->approvedAt = self::str($data, 'approved_at');
        $this->paidAt = self::str($data, 'paid_at');
        $order = self::map($data, 'order');
        $this->order = null === $order ? null : new CreatorOrder($order);
        $this->rewardType = self::str($data, 'reward_type');
        $this->rewardLabel = self::str($data, 'reward_label');
        $this->rewardKey = self::str($data, 'reward_key');
        $this->quantity = self::int($data, 'quantity');
        $this->valueMinor = self::int($data, 'value_minor');
        $this->externalUserId = self::str($data, 'external_user_id');
        $partner = self::map($data, 'partner');
        $this->partner = null === $partner ? null : new CreatorContact($partner);
        $action = self::map($data, 'action');
        $this->action = null === $action ? null : new CreatorAction($action);
        $this->customerId = self::str($data, 'customer_id');
        $checks = self::map($data, 'checks');
        $this->checks = null === $checks ? null : new CreatorChecks($checks);
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
