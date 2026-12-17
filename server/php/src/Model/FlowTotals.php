<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A flow's totals for the period. Counts of 1 to 9 people are null. */
final class FlowTotals extends Model
{
    public readonly ?int $entered;
    public readonly ?int $activeNow;
    public readonly ?int $completed;
    public readonly ?int $reachedGoal;
    public readonly ?int $leftEarly;
    public readonly ?int $control;
    public readonly ?int $converted;
    public readonly ?int $newPayingCustomers;
    public readonly ?int $confirmedRevenueMinor;
    public readonly ?string $currency;
    public readonly ?float $conversionRate;
    public readonly ?int $skippedByLimit;
    /** @var array<string, string> Why each null number is null: field name to `fewer_than_10` or `withheld`. */
    public readonly array $hidden;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->entered = self::int($data, 'entered');
        $this->activeNow = self::int($data, 'active_now');
        $this->completed = self::int($data, 'completed');
        $this->reachedGoal = self::int($data, 'reached_goal');
        $this->leftEarly = self::int($data, 'left_early');
        $this->control = self::int($data, 'control');
        $this->converted = self::int($data, 'converted');
        $this->newPayingCustomers = self::int($data, 'new_paying_customers');
        $this->confirmedRevenueMinor = self::int($data, 'confirmed_revenue_minor');
        $this->currency = self::str($data, 'currency');
        $this->conversionRate = self::float($data, 'conversion_rate');
        $this->skippedByLimit = self::int($data, 'skipped_by_limit');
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
