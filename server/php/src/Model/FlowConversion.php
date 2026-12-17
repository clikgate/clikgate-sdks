<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** `flow.converted`: a person in a flow converted. */
final class FlowConversion extends Model
{
    public readonly string $object;
    public readonly string $flowId;
    public readonly string $entryId;
    public readonly ?string $conversionId;
    public readonly ?string $measure;
    public readonly ?int $amountMinor;
    public readonly ?string $currency;
    public readonly ?string $convertedAt;
    /** Your customer ID; null for people Clikgate doesn't know by customer ID, and in private mode. */
    public readonly ?string $customerId;
    public readonly bool $livemode;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->object = self::string($data, 'object');
        $this->flowId = self::string($data, 'flow_id');
        $this->entryId = self::string($data, 'entry_id');
        $this->conversionId = self::str($data, 'conversion_id');
        $this->measure = self::str($data, 'measure');
        $this->amountMinor = self::int($data, 'amount_minor');
        $this->currency = self::str($data, 'currency');
        $this->convertedAt = self::str($data, 'converted_at');
        $this->customerId = self::str($data, 'customer_id');
        $this->livemode = self::bool($data, 'livemode') ?? false;
    }
}
