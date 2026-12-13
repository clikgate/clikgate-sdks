<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** `customer.status_changed`: a customer's status changed by your status rules. */
final class CustomerStatusChange extends Model
{
    /** Your customer ID; null after the customer was deleted. */
    public readonly ?string $customerId;
    /** `new`, `first_time_buyer`, `repeat` or `inactive`. */
    public readonly string $status;
    public readonly ?string $previousStatus;
    public readonly string $occurredAt;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->customerId = self::str($data, 'customer_id');
        $this->status = self::string($data, 'status');
        $this->previousStatus = self::str($data, 'previous_status');
        $this->occurredAt = self::string($data, 'occurred_at');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
