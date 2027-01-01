<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** An earning of a creator (`object` `partner_earning`): money, credit, a gift or an in-app reward, with its decision and delivery state. Amounts are in minor units; unknown fields are kept. */
final class CreatorEarning extends Model
{
    public readonly string $object;
    /** `pen_…` */
    public readonly ?string $id;
    public readonly ?string $programId;
    /** The creator (`prt_…`). */
    public readonly ?string $partnerId;
    /** `rule`, `bonus`, `deduction`, `clawback`, `milestone`, … */
    public readonly ?string $kind;
    /** `on_hold`, `earned`, `needs_decision`, `approved`, `paid`, `applied`, `removed`, `reversed`, … */
    public readonly ?string $status;
    /** `money`, `credit`, `gift` or `in_app`. */
    public readonly ?string $rewardType;
    public readonly ?int $amountMinor;
    public readonly ?string $currency;
    /** The in-app reward's label, e.g. "1 month Premium". */
    public readonly ?string $rewardLabel;
    /** The in-app reward's key in your app. */
    public readonly ?string $rewardKey;
    public readonly ?int $quantity;
    /** The value you entered, for reports only. */
    public readonly ?int $valueMinor;
    public readonly ?string $giftName;
    public readonly ?string $goalKey;
    public readonly ?string $goalEventId;
    public readonly ?string $linkId;
    public readonly ?string $reasonCode;
    /** Your own note; creators never see it. */
    public readonly ?string $decisionNote;
    public readonly ?string $holdUntil;
    /** Extra hold days so far (at most 90 in all). */
    public readonly ?int $holdExtendedDays;
    public readonly ?string $decisionDueAt;
    /** `server` or `manual`. */
    public readonly ?string $delivery;
    /** `requested`, `delivered`, `failed` or `overdue`; null for money and gifts. */
    public readonly ?string $deliveryStatus;
    public readonly ?string $deliveryRequestedAt;
    /** Your own voucher or grant ID. */
    public readonly ?string $deliveryReference;
    public readonly ?string $deliveryFailReason;
    public readonly ?string $deliveryOverdueAt;
    public readonly ?string $milestoneId;
    public readonly ?string $countedAt;
    public readonly ?string $approvedAt;
    public readonly ?string $paidAt;
    public readonly ?string $appliedAt;
    public readonly ?string $createdAt;
    /** The creator's name. */
    public readonly ?string $partnerDisplayName;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->id = self::str($data, 'id');
        $this->programId = self::str($data, 'program_id');
        $this->partnerId = self::str($data, 'partner_id');
        $this->kind = self::str($data, 'kind');
        $this->status = self::str($data, 'status');
        $this->rewardType = self::str($data, 'reward_type');
        $this->amountMinor = self::int($data, 'amount_minor');
        $this->currency = self::str($data, 'currency');
        $this->rewardLabel = self::str($data, 'reward_label');
        $this->rewardKey = self::str($data, 'reward_key');
        $this->quantity = self::int($data, 'quantity');
        $this->valueMinor = self::int($data, 'value_minor');
        $this->giftName = self::str($data, 'gift_name');
        $this->goalKey = self::str($data, 'goal_key');
        $this->goalEventId = self::str($data, 'goal_event_id');
        $this->linkId = self::str($data, 'link_id');
        $this->reasonCode = self::str($data, 'reason_code');
        $this->decisionNote = self::str($data, 'decision_note');
        $this->holdUntil = self::str($data, 'hold_until');
        $this->holdExtendedDays = self::int($data, 'hold_extended_days');
        $this->decisionDueAt = self::str($data, 'decision_due_at');
        $this->delivery = self::str($data, 'delivery');
        $this->deliveryStatus = self::str($data, 'delivery_status');
        $this->deliveryRequestedAt = self::str($data, 'delivery_requested_at');
        $this->deliveryReference = self::str($data, 'delivery_reference');
        $this->deliveryFailReason = self::str($data, 'delivery_fail_reason');
        $this->deliveryOverdueAt = self::str($data, 'delivery_overdue_at');
        $this->milestoneId = self::str($data, 'milestone_id');
        $this->countedAt = self::str($data, 'counted_at');
        $this->approvedAt = self::str($data, 'approved_at');
        $this->paidAt = self::str($data, 'paid_at');
        $this->appliedAt = self::str($data, 'applied_at');
        $this->createdAt = self::str($data, 'created_at');
        $this->partnerDisplayName = self::str($data, 'partner_display_name');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
