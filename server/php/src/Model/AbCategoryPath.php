<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One path's numbers in one row of an A/B test breakdown. */
final class AbCategoryPath extends Model
{
    public readonly string $key;
    public readonly ?int $people;
    public readonly ?string $peopleText;
    public readonly ?int $conversions;
    public readonly ?float $rate;
    public readonly ?int $confirmedRevenueMinor;
    public readonly ?string $currency;
    /** @var array<string, string> Why each null number is null: field name to `fewer_than_10` or `withheld`. */
    public readonly array $hidden;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->key = self::string($data, 'key');
        $this->people = self::int($data, 'people');
        $this->peopleText = self::str($data, 'people_text');
        $this->conversions = self::int($data, 'conversions');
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
