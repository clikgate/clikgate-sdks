<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One path of an A/B test. */
final class AbPathResult extends Model
{
    public readonly string $key;
    public readonly ?string $name;
    public readonly bool $control;
    public readonly ?float $percent;
    public readonly ?int $people;
    public readonly ?string $peopleText;
    public readonly ?int $conversions;
    public readonly ?float $rate;
    public readonly ?int $confirmedRevenueMinor;
    public readonly ?string $currency;
    public readonly ?float $differenceVsControl;
    public readonly ?float $pValue;
    /** @var array<string, mixed>|null Other counts by name. */
    public readonly ?array $secondary;
    /** @var array<string, string> Why each null number is null: field name to `fewer_than_10` or `withheld`. */
    public readonly array $hidden;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->key = self::string($data, 'key');
        $this->name = self::str($data, 'name');
        $this->control = self::bool($data, 'control') ?? false;
        $this->percent = self::float($data, 'percent');
        $this->people = self::int($data, 'people');
        $this->peopleText = self::str($data, 'people_text');
        $this->conversions = self::int($data, 'conversions');
        $this->rate = self::float($data, 'rate');
        $this->confirmedRevenueMinor = self::int($data, 'confirmed_revenue_minor');
        $this->currency = self::str($data, 'currency');
        $this->differenceVsControl = self::float($data, 'difference_vs_control');
        $this->pValue = self::float($data, 'p_value');
        $this->secondary = self::map($data, 'secondary');
        $this->hidden = self::hiddenMap($data);
    }

    protected function derived(): array
    {
        $wire = $this->wireData();
        $out = [];
        if ([] === ($wire['secondary'] ?? null)) {
            $out['secondary'] = new \stdClass();
        }
        if ([] === ($wire['hidden'] ?? null)) {
            $out['hidden'] = new \stdClass();
        }

        return $out;
    }
}
