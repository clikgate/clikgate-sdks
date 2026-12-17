<?php

declare(strict_types=1);

namespace Clikgate\Model;

/** A website message's totals for the period. Counts of 1 to 9 people are null. */
final class WebsiteResultTotals extends Model
{
    public readonly ?int $views;
    public readonly ?int $people;
    public readonly ?int $closes;
    public readonly ?int $clicks;
    public readonly ?float $clickRate;
    public readonly ?int $answers;
    public readonly ?int $anonymousAnswers;
    public readonly ?int $reveals;
    public readonly ?int $goals;
    public readonly ?int $newPayingCustomers;
    public readonly ?int $confirmedRevenueMinor;
    public readonly ?string $currency;
    public readonly ?int $notTrackedVisits;

    /** @param array<string, mixed> $data */
    public function __construct(array $data)
    {
        parent::__construct($data);
        $this->views = self::int($data, 'views');
        $this->people = self::int($data, 'people');
        $this->closes = self::int($data, 'closes');
        $this->clicks = self::int($data, 'clicks');
        $this->clickRate = self::float($data, 'click_rate');
        $this->answers = self::int($data, 'answers');
        $this->anonymousAnswers = self::int($data, 'anonymous_answers');
        $this->reveals = self::int($data, 'reveals');
        $this->goals = self::int($data, 'goals');
        $this->newPayingCustomers = self::int($data, 'new_paying_customers');
        $this->confirmedRevenueMinor = self::int($data, 'confirmed_revenue_minor');
        $this->currency = self::str($data, 'currency');
        $this->notTrackedVisits = self::int($data, 'not_tracked_visits');
    }
}
