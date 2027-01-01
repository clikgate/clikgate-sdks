<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** The order behind a commission event. */
final class CreatorOrder extends Model
{
    public readonly ?string $platformOrderId;
    public readonly ?int $amountMinor;
    public readonly ?string $currency;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->platformOrderId = self::str($data, 'platform_order_id');
        $this->amountMinor = self::int($data, 'amount_minor');
        $this->currency = self::str($data, 'currency');
    }
}
