<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** One variant or page of a website message's results. */
final class WebsiteResultRow extends Model
{
    public readonly string $key;
    public readonly ?int $views;
    public readonly ?int $people;
    public readonly ?int $clicks;
    public readonly ?float $clickRate;
    public readonly ?int $goals;
    public readonly ?int $newPayingCustomers;
    public readonly ?int $confirmedRevenueMinor;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->key = self::string($data, 'key');
        $this->views = self::int($data, 'views');
        $this->people = self::int($data, 'people');
        $this->clicks = self::int($data, 'clicks');
        $this->clickRate = self::float($data, 'click_rate');
        $this->goals = self::int($data, 'goals');
        $this->newPayingCustomers = self::int($data, 'new_paying_customers');
        $this->confirmedRevenueMinor = self::int($data, 'confirmed_revenue_minor');
    }
}
