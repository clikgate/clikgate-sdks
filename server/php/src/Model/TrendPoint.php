<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One day of a flow's trend. */
final class TrendPoint extends Model
{
    public readonly string $day;
    public readonly ?int $entered;
    public readonly ?int $converted;
    public readonly ?int $confirmedRevenueMinor;
    /** @var array<string, string> Why each null number is null: field name to `fewer_than_10` or `withheld`. */
    public readonly array $hidden;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->day = self::string($data, 'day');
        $this->entered = self::int($data, 'entered');
        $this->converted = self::int($data, 'converted');
        $this->confirmedRevenueMinor = self::int($data, 'confirmed_revenue_minor');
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
