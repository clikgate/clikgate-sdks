<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One variant's numbers in one row of a website message A/B breakdown. */
final class WebsiteBreakdownPath extends Model
{
    public readonly string $key;
    public readonly ?int $people;
    public readonly ?string $peopleText;
    public readonly ?int $conversions;
    public readonly ?float $rate;
    public readonly ?int $confirmedRevenueMinor;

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
    }
}
