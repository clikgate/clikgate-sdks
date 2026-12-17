<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** How much more the flow's people converted than the control group. */
final class FlowLift extends Model
{
    public readonly bool $available;
    public readonly ?int $flowPeople;
    public readonly ?int $controlPeople;
    public readonly ?float $flowRate;
    public readonly ?float $controlRate;
    public readonly ?int $extraConversions;
    public readonly ?int $extraRevenueMinor;
    /** `clear_difference`, `not_clear_yet`, `not_enough_people` or `fewer_than_10`. */
    public readonly ?string $verdict;
    /** @var array<string, string> Why each null number is null: field name to `fewer_than_10` or `withheld`. */
    public readonly array $hidden;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->available = self::bool($data, 'available') ?? false;
        $this->flowPeople = self::int($data, 'flow_people');
        $this->controlPeople = self::int($data, 'control_people');
        $this->flowRate = self::float($data, 'flow_rate');
        $this->controlRate = self::float($data, 'control_rate');
        $this->extraConversions = self::int($data, 'extra_conversions');
        $this->extraRevenueMinor = self::int($data, 'extra_revenue_minor');
        $this->verdict = self::str($data, 'verdict');
        $this->hidden = self::hiddenMap($data);
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if ([] === ($wire['hidden'] ?? null)) {
            $out['hidden'] = new \stdClass();
        }

        return $out;
    }
}
