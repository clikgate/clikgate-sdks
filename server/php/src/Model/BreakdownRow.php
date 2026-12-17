<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One value of the category in a flow breakdown. */
final class BreakdownRow extends Model
{
    public readonly ?string $value;
    public readonly ?string $label;
    public readonly ?int $entered;
    public readonly ?int $converted;
    public readonly ?float $rate;
    public readonly ?int $confirmedRevenueMinor;
    public readonly ?string $currency;
    /** @var array<string, string> Why each null number is null: field name to `fewer_than_10` or `withheld`. */
    public readonly array $hidden;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->value = self::str($data, 'value');
        $this->label = self::str($data, 'label');
        $this->entered = self::int($data, 'entered');
        $this->converted = self::int($data, 'converted');
        $this->rate = self::float($data, 'rate');
        $this->confirmedRevenueMinor = self::int($data, 'confirmed_revenue_minor');
        $this->currency = self::str($data, 'currency');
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
